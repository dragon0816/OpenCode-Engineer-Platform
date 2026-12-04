# Proposal: multi-provider orchestration

Status: proposal for the owner, 2026-12-04, with the owner's decisions of the same day on MCP servers for helpers (section 2).
Design only; nothing here is implemented on `t3/fix-1044-chat-delegation`.
Line numbers refer to that branch.

## The acceptance test and why it fails today

The owner's test: a project orchestrator gets agents on two or more providers to communicate and finish a small program.

Three rules stay as they are: the per-project writer lock, no new permission, approval or classification gates (and no
fixed limits), and Stop is always a way out.

| Gap | What happens | Where |
| --- | --- | --- |
| (a) The orchestrator cannot create agents | The model has two delegation tools, list and delegate. Agents are created only by the owner's page through `POST /api/agents`. | `apps/adapter/src/opencode/delegation-tools.ts:27-51`, `apps/adapter/src/http/agents.ts:305-320`, `apps/adapter/src/runs/web-store.ts:651-667` |
| (b) The orchestrator cannot read a delegated agent's files or hand them on | A result carries `fileIds`, but `oep_file_read` takes an attachment, artifact, output name, Skill resource, project path or local reference, never a delegation file. The delegate tool accepts only attachments of the owner's own message. The files are served to the page only. | `apps/adapter/src/runs/delegation-ledger.ts:248-262`, `apps/adapter/src/opencode/broker-mcp.ts:81-84`, `apps/adapter/src/runs/delegation.ts:331-332`, `apps/adapter/src/runs/delegation.ts:274-278` |
| (c) A delegated project assistant is read-only and has no terminal | A project specialist is listed as `readOnly`, its delegated turn is told to review read-only, its Skills are not projected, and the terminal is allowed for `web` turns only. | `apps/adapter/src/runs/delegation.ts:318`, `apps/adapter/src/http/chat.ts:2469-2472`, `apps/adapter/src/http/chat.ts:2383-2384`, `apps/adapter/src/opencode/permissions.ts:73` |
| (d) A helper only takes the owner's own words | A task for a helper-backed specialist must be a literal part of the owner's message, so the orchestrator cannot write the task. A project assistant on a helper cannot be delegated to at all. | `apps/adapter/src/runs/delegation.ts:338-343`, `apps/adapter/src/runs/delegation.ts:334-337` |
| (e) A result is a 2,000-character summary | The orchestrator gets the first 2,000 characters of the answer (500 in later turns' lists) and up to four exported files it cannot open. | `apps/adapter/src/http/chat.ts:3103-3109`, `apps/adapter/src/runs/delegation-ledger.ts:257` |

What already works and is reused below: the delegation ledger with budgets, cancellation and notices
(`apps/adapter/src/runs/delegation.ts:80-115`), helper runs in a staged copy of the project with verified changes
(`apps/adapter/src/runs/external-executor.ts:170`, `:214`), changes applied or staged for review under the project's
writer (`apps/adapter/src/runs/assistant-project-folders.ts:1124-1155`), the writer lock and its seat
(`apps/adapter/src/http/chat.ts:1796-1798`), and the per-turn brokered tool endpoint
(`apps/adapter/src/opencode/broker-mcp.ts:127-168`, `apps/adapter/src/opencode/tool-tickets.ts:94-138`).

## Smallest change set for the acceptance test

Five changes, all inside the existing delegation path. None adds a prompt to the owner.

1. **Orchestrator-written tasks for helpers (d).** Drop the "literal part of the owner's message" rule for a delegation
   the orchestrator makes in a project conversation. The rule exists so that only owner-selected text leaves OEP; in a
   project the owner has already bound the folder and chosen the helper as that assistant's model source. Secrets in the
   task are still stopped by the existing check (`apps/adapter/src/runs/external-sources.ts:22`).
2. **Write access for a delegated project assistant (c).** A delegation to a project assistant runs as a normal turn of
   that assistant in its project: Skills projected, terminal allowed when the assistant has it, edits through the
   existing writer (`withWriter`, `runInSeat`). The folder's own setting decides whether edits apply directly or are
   listed for review, exactly as in the owner's chat with that assistant. Concretely: remove the `projectRevision`
   read-only branch for assistants whose folder access is `write`, and allow the terminal for origin `delegation` when
   the delegating conversation belongs to the same project.
3. **Files flow by reference (b).** Give `oep_file_read` a `delegation` + `fileId` form for the orchestrator that made
   the delegation, and let `oep_delegate_to_specialist` take `delegationFileIds` next to `attachmentIds`. The handoff
   store already holds the bytes with hash and classification (`apps/adapter/src/runs/delegation-handoff.ts`).
4. **In a project, files are simply in the project.** When orchestrator and specialists share one project folder,
   specialist A's applied edits are what specialist B sees. No copy is needed; the writer lock serializes them. This is
   the main path of the acceptance test, and (3) covers agents without a shared project.
5. **A longer result.** Keep the 2,000-character summary for the card, and let the orchestrator read the whole answer
   through the same `oep_file_read` form (`delegation` + `"reply"`), sanitized as now.

With 1, 2, 4 and 5 the test passes with agents the owner created by hand. Gap (a) is convenience for that test and is
covered in the next section.

Risks: a delegated turn that writes takes the project's writer, so the orchestrator's own writing tool calls wait for
it (shown as waiting, as today). A helper task written by the model can carry more of the conversation than the owner
typed; the classification rule lives elsewhere and is not changed here. Stop of the orchestrator's turn already cancels
its delegations' waits; the delegations themselves stay cancellable from their cards.

## 1. A gateway orchestrator that creates helper sub-agents

The orchestrator is an internal agent on the LLM gateway. It should get work done by Claude Code, Codex or Cursor without
the owner creating each agent by hand.

Options:

- **A. Run-scoped sub-agents (recommended).** A new tool `oep_spawn_subagent { provider, role, instructions, project }`
  creates a sub-agent that belongs to the orchestrator's conversation. It is a row in `agents` with a parent run and an
  expiry, not shown in the sidebar as an assistant, shown in the conversation as a card like a delegation. It may only
  use providers the owner has enabled and that are signed in (`helperReady`,
  `apps/adapter/src/runs/external-cli.ts:31`), and only the project of its orchestrator.
- **B. Persistent agents through the existing proposal card.** The orchestrator prepares an agent like it prepares a
  project today (`apps/adapter/src/opencode/product-tools.ts:40`), and the owner's card creates it. This keeps one way
  to create agents, but it is a confirmation step in the middle of a run, which the test wants to avoid.
- **C. No creation: a pool of standing helper assistants.** OEP offers one specialist per enabled helper in every
  project (they exist already as `external-*` targets, `apps/adapter/src/runs/delegation-ledger.ts:145`). Nothing is
  created; the orchestrator only delegates. This is the smallest step and is what phase 1 does.

Recommendation: C first, then A. B stays what it is, for agents the owner wants to keep.

How A works:

- **Creation.** The tool validates provider and project, inserts the sub-agent with `parent_run_id`, model source and
  instructions, and returns its ID. No dialog: enabling the helper was the owner's decision.
- **Delegation.** The existing tool, with the orchestrator's own task text (change 1 above) and file references
  (change 3).
- **Work in the project.** The helper runs in the staged copy as today. Its changes come back verified
  (`collectHelperTurn`) and are applied or staged by the project's setting under the writer lock, one writer at a time
  (`apps/adapter/src/http/chat.ts:1796-1798`). Running tests is the helper's own shell in its copy for Codex and
  Cursor; Claude Code runs without a shell (`apps/adapter/src/runs/external-cli.ts:109-114`), so for it the
  orchestrator runs the tests with `oep_terminal` after the changes are applied.
- **Hand-back.** Result card, summary, changed files and the whole reply by reference; a failed run carries the reason
  code and the helper's own words (this branch).
- **Cleanup.** A sub-agent ends with its conversation or when the orchestrator closes it; its staged copies are removed
  by the existing cleanup (`external-copy-discarded`), and its helper chat session is dropped.

Risks: helper quota is spent without a per-run question (the owner enabled the helper; the conversation shows every
spawn; Stop cancels). Several sub-agents writing the same project queue on the writer lock, so a wide fan-out is slow
rather than unsafe.

## 2. What a helper may use, and what stays internal

Owner decisions of 2026-12-04 (the later one supersedes the earlier):

- **External helpers must be able to operate MCP tools themselves**, including instrument MCP servers such as the
  MXO AI MCP (a company-signed local stdio program that drives an oscilloscope). Directly, not only by an internal
  agent exporting files for them.
- **The owner's grant is the control.** If the owner grants an MCP server to a helper-backed assistant in
  能力 → MCP → 智能體與工作區授權, that helper can call it through the OEP-brokered per-run endpoint of section 3.
  There is no separate "instrument" or "helper-allowed" mark and no internal-only default for MCP servers. No extra
  gate.
- **Secrets never reach the helper.** The broker holds an MCP server's credentials and passes only tool inputs and
  outputs.
- **Tool outputs reach the helper's external model provider**, measurement data and instrument responses included. The
  owner accepted this by making the decision.

### The rule

| | Who | How it is enforced |
| --- | --- | --- |
| An MCP server granted to the assistant | Gateway agents and helpers alike | The bridge lists the server's tools for a run of that assistant; the grant is read where it is read today (`apps/adapter/src/runs/capability-library.ts:549`, used at `apps/adapter/src/http/chat.ts:2383`) |
| An MCP server's credentials, headers, OAuth tokens, command line and environment | OEP only | They stay in the broker and its credential store (`apps/adapter/src/runs/custom-mcp-credentials.ts`, `apps/adapter/src/runs/custom-mcp.ts:145`); a helper sees tool names, schemas, inputs and outputs |
| Direct use of company URLs, access tokens or credentials by the agent itself, outside a brokered tool | Internal gateway agents only | A helper is given no company credential and no company URL list; a task that needs them is the orchestrator's own work |
| The company gateway model | Internal gateway agents only | A helper uses its own provider; it is never given the gateway's address or key (OEP's variables are removed from a helper's environment, `apps/adapter/src/runs/external-cli.ts:68-74`) |
| Company-edition help topics | Internal gateway agents only | The help tools on the bridge serve the public edition's topics to a helper |

This is routing, not a gate: nothing blocks and nothing asks. A helper is offered what its assistant was granted, and
the three internal-only rows are things a helper is simply never handed. The orchestrator's part is deterministic too:
a step that needs one of the internal-only rows is its own (or another gateway agent's); every other step may go to a
helper, and the model chooses within that.

Options considered and dropped by the owner's decision: an owner-set "instrument, helper-allowed" mark per MCP server
with internal-only as the default, and deriving a route from manifest declarations (`credentials.use`, outbound hosts,
brokers; `apps/adapter/src/plugins/package.ts:83-87`, `:176-205`). Both add a second control next to the grant. The
manifest declarations stay what they are today, the package's own permissions; they are not used to route.

Open for the owner (the decision speaks of MCP): whether the same principle applies to the other brokered
capabilities, so that a Workflow or a knowledge base granted to a helper-backed assistant is callable through the
bridge. Recommended: yes, for the same reason, with OEP holding the Workflow's credentials as it does now.

### The instrument flow, with the helper driving the instrument

1. **Grant.** The owner grants the MXO MCP server to the project's helper-backed assistant on the 能力 page. That is
   the only step.
2. **Start of a run.** For the helper's run OEP starts the per-run bridge (section 3) and lists on it the MXO tools,
   minus the server's denied tools. The helper CLI is started with that one MCP server. It has no path to the MXO
   program itself: OEP owns the stdio process, its command line and its environment
   (`apps/adapter/src/opencode/remote-mcp-broker.ts`, `apps/launcher/src/custom-mcp-bridge.ts`).
3. **A call.** The helper calls `mxo_capture`. The bridge checks the run's token and the grant, takes the device lock
   (below), writes the audit line, forwards the call to the MXO program with the server's own timeout, and returns the
   result. The result passes OEP's removal of the secrets it knows, as tool results do now.
4. **Analysis and next step.** The helper analyses the capture, writes scripts and a report in its staged copy of the
   project, and calls the instrument again as it needs (a new setting, another capture). Its files come back as
   verified project changes under the project's writer lock.
5. **Stop.** The owner's Stop of the turn or of the delegation ends the helper process and its Job, as today. The
   run's bridge token is revoked in the same step, so no later call is accepted, and each call in flight is aborted:
   the broker already races every forwarded call against the turn's signal
   (`apps/adapter/src/opencode/broker-mcp.ts:134`, `:144-154`).

Work that needs an internal-only row stays with the orchestrator in the same job. A typical job: the orchestrator
fetches the test limits from a company service with its own credentials and writes them to a project file, the helper
drives the oscilloscope and analyses, and the orchestrator files the result.

### Safety

**One agent per device.** Two agents must not drive the same instrument at once. The project writer lock is the model
(`apps/adapter/src/runs/assistant-project-folders.ts:572`): a registry with one holder per device.

- What a device is: by default **each local stdio MCP server is one device**, because it is one program on this
  computer talking to one thing. This is a concurrency setting on the server, not an access mark: the owner can turn it
  off for a server that is safe to share, or give two servers the same device name when they drive the same
  instrument (`apps/adapter/src/runs/custom-mcp.ts:30-60` is where the server's settings are validated). Remote MCP
  servers are shared by default.
- Scope of a hold: recommended is **per run, from the run's first call to that device until the run ends or has made no
  call for a quiet time** (the terminal's rule: held while it runs something). A measurement is a sequence (set up,
  arm, capture, read), and another agent's call in between would change the set-up. A lock per call prevents
  overlapping commands but not that.
- A second run that calls the same device waits, and its turn shows 「等待儀器：MXO（另一個智能體正在使用）」 with
  Stop, exactly as a turn that waits for the project folder does. Nothing is refused and no limit is set.
- The lock is released only when OEP knows the holder is done: the run ended, or its calls have returned. A holder
  whose process is gone releases at once, as the writer lock does.
- Gateway agents take the same lock, so an internal agent and a helper cannot collide either.

**Stop reaches calls in flight.** Three levels:

1. Stop of the turn or delegation: the helper ends, the token is revoked, calls in flight are aborted (step 5 above).
2. An aborted call ends OEP's wait. Whether the instrument stops what it was doing depends on the MCP server. The
   proposal adds an optional `stopTool` setting on the server (for example `mxo_stop`) that OEP calls once, itself,
   after an aborted call, before it releases the lock. A server without one is released when the call has returned or
   its timeout has passed.
3. **Emergency stop** for the owner: 「停止這台儀器」 on the waiting status and on the MCP page. It revokes every run
   token that holds the device, aborts their calls, calls `stopTool` when there is one, and ends the MCP server process
   itself if a call still has not returned (OEP owns that process, so this always works). The server starts again on
   the next call. This is a way out, not a gate, and needs no confirmation.

**Audit.** Each brokered call is one line: time, run, assistant, provider, MCP server, tool, duration, outcome. No
arguments and no data, as for other tool calls.

**What a helper can do with a granted server.** Everything its tools allow. The grant per assistant and the server's
own denied-tools list are the controls; OEP adds no approval per call.

Risks: tool outputs, including measurement data, reach the helper's model provider (accepted by the owner's
decision). A hold per run lets an idle helper keep an instrument until its quiet time passes; the waiting status and
the emergency stop are the answer. An MCP server that ignores cancellation holds the lock for its timeout unless the
owner ends it. A granted MCP server whose tools return company data hands that data to the helper's provider like any
other output: the grant is the owner's decision about that server.

## 3. Skills and MCP for external helpers

Today a helper gets neither: Claude Code runs with `--disallowedTools mcp__*`, Codex with `mcp_servers={}` and plugins
off, Gemini with `--extensions none` (`apps/adapter/src/runs/external-cli.ts:50-54`, `:59`, `:109-114`).

The owner configures a helper-backed assistant on the same 能力 page as a gateway assistant; grants are read from the
same place (`apps/adapter/src/runs/capability-library.ts:549`, used at `apps/adapter/src/http/chat.ts:2383`).

**Skills.** Granted Skills are written into the helper's own Skill location inside the staged copy for
that run, read-only, and removed with the copy:

- Claude Code: `.claude/skills/<name>/SKILL.md` in the run folder.
- Codex: an `AGENTS.md` section per Skill (or its Skills folder where the installed version has one).
- Cursor: `.cursor/rules/<name>.mdc`.
- The projection already exists for gateway turns (`projectSkills`,
  `apps/adapter/src/runs/workspace-task-worker.ts:49`); it gets one writer per helper format. These files are excluded
  from the collected changes so they never reach the project.

**MCP: one OEP-owned bridge per helper run.** A helper never receives an MCP configuration, a URL of a real server or a
secret. For each run OEP starts (or reuses) one loopback MCP endpoint with a token that is valid for that run only, and
passes it as the helper's single MCP server (`--mcp-config` for Claude Code with `--allowedTools mcp__oep__*`,
`-c mcp_servers.oep=...` for Codex, `.cursor/mcp.json` in the copy for Cursor). The bridge lists exactly the tools of the MCP servers granted to
that assistant and forwards each call to the real server through the existing broker, so grants, audit, repeated
lookups and secret custody stay in OEP. This is the gateway turn's mechanism with a different client:
`startLoopbackMcp` with a bearer credential (`apps/adapter/src/opencode/loopback-mcp.ts:8-20`), the broker
(`apps/adapter/src/opencode/broker-mcp.ts:127-168`) and the per-turn scope (`apps/adapter/src/opencode/tool-tickets.ts:94`).
What the assistant was not granted is not listed; a call to a device takes its lock (section 2).

**One bridge with the help MCP.** The read-only help tools another agent is designing (`oep_help_search`,
`oep_help_read`, `oep_status`) are the first three tools on this bridge. For a helper they serve the public edition's
topics; company-edition help topics stay with gateway agents (section 2). The bridge is
built once with a tool registry; the help tools ship in phase 1 and granted MCP tools are added to the same endpoint
in phase 3. Two endpoints would mean two tokens, two audit paths and two places to get the scope wrong.

Risks: each CLI's MCP flags differ by version, which is what the new argument check in this branch is for; the bridge
must be added to that check. A helper that ignores the allowed-tools list can only call what the bridge lists, so the
bridge, not the CLI flag, is the boundary. Tool results pass through OEP and can be sanitized like summaries are now.

## 4. Phases and effort

Effort is for one engineer with review, in working days.

| Phase | Content | Effort | Acceptance |
| --- | --- | --- | --- |
| 1. Make the test pass | Changes 1, 2, 4, 5 above; standing helper specialists in a project (option C); result and reason codes from this branch | 4-6 | Orchestrator on the gateway, one helper specialist and one gateway specialist build and test a small program in one project |
| 2. Files by reference, sub-agents | Change 3; `oep_spawn_subagent` (option A) with cards and cleanup | 5-7 | The orchestrator creates the helper agents itself; agents without a shared project exchange files |
| 3. One bridge | Loopback bridge per helper run with the three help tools; Skill projection for the three CLIs; argument check extended | 6-8 | A helper uses a granted Skill and `oep_help_search` in a run |
| 4. Granted MCP servers and instruments | Tools of granted MCP servers on the bridge, with credentials held by the broker; the device lock with its waiting status; Stop, `stopTool` and the emergency stop; the audit line; public-edition help topics for helpers | 8-11 | A helper drives the MXO through the bridge, analyses the capture and writes the report, while a second agent that wants the same instrument waits; Stop ends the helper and its call in flight |

The owner's acceptance test needs phase 1 only. With agents created by hand it needs changes 1 and 2 at the least:
without 1 the orchestrator cannot give a helper a task, and without 2 no delegated agent can write or run anything.

## Decisions for the owner

1. Phase 1: may a task the orchestrator writes go to a helper in a project conversation (change 1)? Recommended: yes.
2. Phase 1: a delegated project assistant follows the folder's own apply-or-review setting (change 2). Recommended: yes.
3. Section 2: decided on 2026-12-04, a helper may call every MCP server granted to its assistant, through the bridge. Open: does the same hold for granted Workflows and knowledge bases? Recommended: yes.
4. Section 2: the hold on a device is per run with a quiet time (recommended) or per call; each local stdio MCP server is one device by default.
5. Section 2: the emergency stop may end the instrument's MCP server process when a call does not return. Recommended: yes.
6. Section 3: Claude Code has no shell in OEP. Keep that, and let the orchestrator run tests? Recommended: keep.
