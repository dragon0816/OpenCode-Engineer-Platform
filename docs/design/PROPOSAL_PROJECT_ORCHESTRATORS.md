# Proposal: project orchestrators and sub-agents

Status: design proposal for owner review, 2026-12-09. No code changes. Implements the owner decision
[2026-12-09 · Project orchestrators leave the agent list and direct only sub-agents](../DECISIONS.md).

> **給擁有者的摘要（zh-TW）**
>
> - **資料怎麼存：** 專案協調者仍是一筆「智能體」資料（沿用既有的對話、能力、外掛、模型與資料夾綁定），但多一個「種類」標記，不顯示在助理清單。新增一張升級時是空的表記錄種類；沒有紀錄的舊助理依綁定推算：**可寫入綁定專案的助理 = 該專案的協調者**，其他都是 OEP bot。這樣升級不改任何舊資料，降版也安全。
> - **升級後你會看到：** 助理清單只剩主助理、BI 與你自己的 bot；每個專案在「專案」區只出現一次，點開就是該專案的協調者。原本同一個助理「既當 bot 又管專案」的，升級後歸到專案，並提示你可以一鍵「分開」：保留原本的 bot，另建一個專案協調者接手資料夾。
> - **介面：** 專案設定頁（基本、模型、能力、子智能體、Telegram、專案資料夾、記憶）取代助理詳情；建立專案時一定同時建立它的協調者。子智能體在對話中以卡片顯示（例如「子智能體 · Codex」），可停止、看變更。
> - **Telegram（建議）：** 在主助理的同一個 Telegram bot 裡用 `/project 專案名` 切換到專案協調者、`/main` 切回；每個專案在同一個聊天室有自己的對話。已經單獨綁定 bot 的專案照舊可用。遠端修改沿用現有保護：Telegram 來的變更一律先暫存，你回到電腦前在 OEP 套用；不新增任何核准關卡。
> - **委派限制：** 專案協調者只能開子智能體（Claude Code、Codex、Cursor、Gemini 等外部幫手，以及外掛子智能體），不能再委派給具名助理；主助理仍只委派給 OEP bot，不能委派給專案協調者。
> - **生命週期：** 解除綁定 = 封存專案（協調者、對話與子智能體紀錄保留可還原）；刪除專案 = 刪除協調者，對話保留在「已刪除」，專案資料夾與 `.oep/` 記憶檔永不刪除。
> - **工作量：** 約 5 個階段、22–31 個工作天。文末有 6 個待你決定的問題，每題都附建議答案。

## 1. How it works today

What the design must change, with sources.

- **One kind of assistant row.** `agents` has `role IN ('orchestrator','specialist')`; Main is the only orchestrator,
  BI is a built-in specialist, every other assistant is a specialist (`003_agent_ledger.sql`). The CHECK and the
  `agents_single_orchestrator` index mean a new role value needs a table rebuild.
- **A project is a folder binding, not an entity.** `assistant_project_folders` (migration 022, later columns in 026,
  031) is keyed by `agent_id` and records `path`, `path_key`, folder `identity`, `classification`, `mode`
  (review/direct), `access` (write/read) and a `revision`. At most one `write` binding per `path_key`
  (`assistant_project_folder_writer`); any number of read-only bindings. Project memory lives in the folder under
  `.oep/` (`project-document-paths.ts`) and is keyed by folder identity, not by assistant. Main can hold a binding
  and hand it to an assistant (`ProjectFolders.handover`, `assistant_project_handovers`).
- **Orchestration.** Main orchestrates by its delegation setting. A folder-bound assistant orchestrates by default unless
  the owner saved "off" in `agent_orchestration_choices` (migration 044; `DelegationLedger.activeOrchestrator`).
  `DelegationService.allows` admits a non-Main orchestrator only on **web** turns with a binding.
- **Who a project orchestrator can delegate to** (`DelegationService.projectDelegation`, `invoke`):
  - *standing helpers* — the built-in rows `external-codex-cli`, `external-claude-code`, `external-cursor-agent`,
    `external-gemini-cli`, `external-antigravity-cli`. They run under the folder's writer binding and write into the
    project (direct mode applies, review mode stages). No time limit (owner rule 2026-12-01).
  - *named assistants bound to the same folder* — Gateway specialists or "named helper-backed assistants" (an
    assistant whose model source is an external helper), each with its own binding.
  - Both go through `delegations` rows (migration 005), the async `oep_delegation_result`, the delegation card and Stop.
    Read-only helpers are not targets (F8). Delegated turns run commands only in the sandbox copy (F1/F2).
- **Run-scoped sub-agents** (phase 3b, `subagents.ts`, migration 048 `subagent_runs`): `oep_run_plugin_agent` runs a
  plugin agent template in a hidden delegated-origin conversation of the same agent, inside one tool call (70 s),
  no nesting, no write tools, web turns only (`chat.ts` refuses it on channel turns). `kind` CHECK allows only
  `'plugin-agent'`.
- **Main's delegation list** (`DelegationLedger.specialists`) lists every active specialist with delegation enabled,
  including folder-bound assistants (Main may delegate to a folder-bound Gateway assistant).
- **Agent list UI** (`apps/web/src/app.js`): `renderAgents` lists every active assistant, folder-bound ones included;
  `renderProjectRail` lists folder-bound specialists a second time under 「專案」 (folder name + assistant name). The
  assistant detail has seven tabs (`agents.js`: basic, model, knowledge, channel, trigger, ability, project); the
  orchestration toggle is in 「觸發」.
- **Telegram.** A Telegram bot account (`channel_accounts`, web store) is bound to exactly one `agent_id` with a
  `binding_revision`. Each chat is a `conversationKey`; `channel_conversations` maps (account, conversation key,
  binding revision) to one session in the channel store. A Telegram turn is not a *paired* web turn, so it gets no
  project file reads, no folder writes, no folder commands, no delegation for non-Main agents and no plugin
  sub-agents. A Telegram conversation whose assistant runs on an external helper can still change the project:
  the helper's changes are staged with origin `remote` and are never auto-applied, even in direct mode
  (`ProjectFolders.stage`: auto-apply only for `origin === 'local'`). This is the existing "remote runs stage, the
  local owner applies" protection from [ASSISTANT_PROJECT_FOLDER.md](ASSISTANT_PROJECT_FOLDER.md).
- **Confidential projects** refuse external helpers (`external-project-confidential`).
- **Upgrade safety.** `scripts/windows/data-snapshot.mjs` compares every existing row with the backup after an
  upgrade and requires each table a migration adds to exist and be empty (`webV44Empty`, `webV48Empty`, …). A
  migration therefore may add empty tables but may not insert or rewrite rows. The 044 precedent: a new empty
  "choices" table, with "no row" meaning the default rule.

## 2. Data model

### Recommendation: an agent row with a kind, stored as owner choices plus a derived default

A project orchestrator stays an `agents` row (`role='specialist'`, `builtin_key IS NULL`). Its kind lives in a new
table; nothing in `agents` changes.

```sql
-- Web migration 049_agent_kinds.sql (empty when created)
CREATE TABLE IF NOT EXISTS agent_kind_choices (
  agent_id TEXT PRIMARY KEY REFERENCES agents(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  kind TEXT NOT NULL CHECK(kind IN ('bot', 'project')),
  chosen_at INTEGER NOT NULL
) STRICT;
```

Effective kind (one function, `agentKind(id)`, in the central store, used by the server and sent to the UI):

1. Main and BI: `main` and `bot`.
2. A row in `agent_kind_choices`: that kind.
3. No row (assistants created before 049): `project` if the assistant holds the folder's **write** binding;
   `project` if it holds the **only** binding of a folder that has no writer; otherwise `bot`.
4. Every assistant created after 049 gets a row at creation (the project dialog writes `project`, the assistant
   wizard writes `bot`), so rule 3 only ever applies to legacy rows.

What belongs to the project orchestrator, all reused as they are:

| Concern | Where it lives | Change |
| --- | --- | --- |
| Workspace | `assistant_project_folders` write binding = the project folder; the managed `agent_workspaces` default stays for attachments and model files | none |
| Memory | `.oep/` project documents in the folder (identity-keyed) plus its conversations | none |
| Skills, Workflows, MCP, plugins | `agent_capabilities` (`skill`, `workflow`, `mcp`, `plugin`) | none |
| Model and provider | `default_model_id`, `agent_model_sources`, per-conversation model choice (043) | none |
| Sub-agent permission | `agent_orchestration_choices` (044) re-read as "may open sub-agents", default on | label only |
| Telegram | `channel_accounts.agent_id` (dedicated bot) or the new project focus (section 5) | new focus table |

A project has exactly one orchestrator: the writer binding is already unique per folder. Creating a second orchestrator
for a folder is refused with the existing writer-conflict error.

### Rejected alternatives

- **A new `projects` entity, with the orchestrator not an agent row.** Sessions, capabilities, plugin bindings,
  workspaces, project changes, delegations, `subagent_runs` and `channel_accounts` all reference `agents(id)`. A
  separate entity would duplicate all of them or need a polymorphic owner. Weeks of work for no visible gain.
- **A new role value (`role='project'`) in `agents`.** Needs a rebuild of `agents` (CHECK, triggers, the single
  orchestrator index). The reconciliation compares every row; a rebuilt table is risky, and an older OEP after rollback
  would refuse the new value.
- **A `kind` column added to `agents` and back-filled by the migration.** The back-fill rewrites existing rows
  (reconciliation and rollback concerns, as with 044) and freezes a guess the owner cannot tell apart from a choice.
- **Derive the kind from the binding only, with no choice table.** Cannot express "this bound assistant is a bot", which
  the split in section 3 needs, and makes the kind flip whenever a binding changes.

## 3. Migrating existing installs

All cases are handled by rule 3 above at read time; the migration only adds empty tables.

| Today | After upgrade | What the owner sees |
| --- | --- | --- |
| Assistant with a **write** binding | Project orchestrator of that folder | Gone from 「助理」, listed once under 「專案」 with the same name, conversations, Skills, plugins, Telegram bot |
| Assistant with a **read-only** binding, the folder has a writer | Bot; keeps read access to the folder as a reference | Stays in 「助理」; detail shows "reads project X"; the writer can no longer delegate to it |
| Several read-only bindings, no writer | All bots | One-time notice on the 「專案」 rail: "Project X has no orchestrator — choose one" |
| Single read-only binding, no writer | Project orchestrator (read-only project) | Listed under 「專案」; sub-agents that write are unavailable until the owner allows writing (existing F8 reason) |
| Main holds a binding | Unchanged; Main is not a project orchestrator | Banner on that project: 「建立專案協調者並移交資料夾」, using the existing handover |
| Folder-bound assistant also used as a standalone bot (non-project conversations, own Telegram bot) | Project orchestrator | Upgrade notice with **Split**: keep it as a bot and create a new orchestrator for the folder |
| Named helper-backed assistant bound read-only to a project | Bot running on its helper | Stays in 「助理」; owner can chat with it directly; no longer a delegation target |

**Split** (owner action, not migration): one settings transaction that creates a new assistant (copy of name +
" · 專案", instructions, model, Skills, plugins), moves the write binding to it with the same ACL path as
`handover` (generalised from Main to any source), writes `agent_kind_choices` rows (`bot` for the old, `project` for
the new) and leaves the old assistant's conversations with it. Project changes still pending move with the binding, as
`sealHandover` already does for Main.

**Upgrade and rollback safety.**

- 049 adds `agent_kind_choices` empty. `data-snapshot.mjs` gets `webV49Empty = new Set(['agent_kind_choices'])`,
  an `addAgentKinds` check and the entry in the empty-tables union, exactly like `webV44Empty`.
- No existing table is altered; no row is inserted, updated or deleted by the migration.
- Rollback to schema 48 restores the backup; an older OEP ignores the extra table if it is left in place and shows the
  pre-upgrade lists (orchestrators back in the agent list, delegation to named assistants back).
- Contract coverage: upgrade from 44 and 48 with the table empty; a write-bound, a read-only and a Main-bound
  assistant classify as in the table above; a split writes two rows and survives a rollback restore.
- The Telegram focus table (section 5) is a channel-store addition and gets the same empty-addition check for the
  channel database.

## 4. UI

**Sidebar.**

- 「助理 / Assistants」 lists Main, BI and bots only (`kind !== 'project'`). The row menu loses 「封存專案」 (only
  project rows have it).
- 「專案 / Projects」 lists one row per project: folder name, orchestrator name in small type, status, Telegram bot if
  any. Click opens the most recent project conversation (as today). Menu: 開啟、專案設定、專案記憶、繼續上次工作、變更審查、
  封存專案、解除綁定. Archived projects stay in their collapsed section.

**Creating a project.** 「＋ 新增專案」 keeps the existing dialog (folder, clone or existing checkout, mode, test command,
default branch) and always creates the project's orchestrator with it. The 「選用既有助理」 choice is removed; the
orchestrator's name defaults to 「{資料夾} 協調者」 / "{folder} orchestrator" and can be renamed. The assistant wizard
loses its project-folder step: new bots get no project binding.

**Project settings** (opens in the centre and from the composer gear, replacing the assistant detail for projects):

| Tab | zh-TW | en | Content |
| --- | --- | --- | --- |
| basic | 基本 | Basic | Name, introduction, instructions, avatar |
| model | 模型 | Model | Default model and source, per-conversation choice as today |
| ability | 能力 | Abilities | Skills, Workflows, MCP, plugins (same controls as bots) |
| subagents | 子智能體 | Sub-agents | 「允許開啟子智能體」 (the 044 toggle, moved from 觸發); which helpers are ready, with the existing `reason`/`fix` texts; plugin agents available |
| telegram | Telegram | Telegram | Dedicated bot (existing channel controls) and the `/project` name used from Main's bot |
| project | 專案資料夾 | Project folder | Folder, mode, access, classification, test command, branch, secrets, handover |
| memory | 記憶 | Memory | Opens `.oep/` project memory and 「繼續上次工作」 |

The 「知識庫」 tab stays for projects (knowledge reads are useful to project work). 「觸發」 is dropped for projects;
scheduled tasks for projects are out of scope.

**Chatting.** Unchanged: project conversations, terminal toggle, file tree, diff review. The header shows
「專案協調者 · {專案}」 / "Project orchestrator · {project}".

**Sub-agent cards.** One card style for all sub-agents, reusing the delegation card: title
「子智能體 · Codex」 / "Sub-agent · Codex" (or 「子智能體 · 外掛 {plugin}:{agent}」), the task's first line, status
(執行中 / 已完成 / 失敗 / 已停止), Stop, changed files, 「檢視變更」 for staged changes, and the full reply on demand.
Cards never appear in any agent list.

All new strings go into both `i18n` files in the same change (GUI_LAYOUT rule); `GUI_LAYOUT.md` and the help topic
「專案中的多智能體協作」 are rewritten for the new model.

## 5. Telegram

The goal: from a phone, the owner talks to a project's orchestrator, which can read the project and run sub-agents;
changes made remotely keep today's protection.

### Options

- **A. A dedicated Telegram bot per project.** Already works: `channel_accounts.agent_id` points at the orchestrator
  row. Pro: no new routing; clear separation. Con: one BotFather bot per project; a new project means a new bot and
  token; Telegram fills up with bots.
- **B. Switch project inside Main's bot (recommended).** In the chat bound to Main, `/project <name>` (or
  `/project` to get a numbered list with inline buttons) sets the chat's focus to that project's orchestrator;
  `/main` returns to Main; `/where` says which one is listening. Pro: one bot for everything; matches "Telegram reaches
  the project orchestrator". Con: new routing; risk of writing to the wrong project.
- **C. Main relays to the project orchestrator by delegation.** Rejected: the owner's rule is that Main delegates only
  to OEP bots, and an async one-shot delegation is a poor fit for an ongoing development conversation.
- **D. A shared "projects" bot with its own handler.** Like B but a second bot. Rejected as the default: B gives the
  same result without a second token; D can be added later if the owner wants Main's chat kept clean.

### Recommended design (B, with A kept)

- **Focus table** in the channel store: `channel_project_focus(account_id, conversation_key, agent_id, set_at)`,
  empty on upgrade. No row = Main. The router reads it before choosing the session.
- **Separate conversations.** A focused message uses the destination of the orchestrator: same `accountId` and
  chat, `agentId` = orchestrator, `conversationKey` = `<chat>#project:<agentId>`. `channel_conversations` then keeps
  one session per (chat, project), and the existing ownership checks (`owner.agentID === channel.agentId`,
  binding revision) hold without exceptions. The binding revision used is the account's; a change of the account
  binding or of the project's binding revision ends the focus (falls back to Main with a notice).
- **Every reply is labelled** 「[專案名]」 so the owner always sees who answered; `/main` and `/where` are command-lane
  messages and never reach a model.
- **Projects with a dedicated bot (A)** keep working; `/project` lists them too and says "this project also has its
  own bot".

### What a Telegram turn of a project orchestrator may do

| Ability | Today on Telegram | Proposed |
| --- | --- | --- |
| Chat, Skills, knowledge | yes | yes |
| Read project files and `.oep/` memory | no (needs a paired web turn) | yes, read-only, not for confidential projects |
| Run commands | no | sandbox copy only (`cwd: "project"`, no network), as delegated turns today; never `cwd: "folder"` |
| Edit project files | no | staged as `remote` proposals only, also in direct mode |
| Open sub-agents (external helpers) | no | yes; their changes are staged as `remote` proposals |
| Open plugin sub-agents | no | yes (read-only tools, as on web) |
| Apply staged changes | — | only in the local OEP web UI by the owner, as today |

**Security.** No new approval or confirmation gate is added. The existing protections are kept: remote changes never
write the folder until the owner applies them locally (`origin = 'remote'`); folder commands stay refused off a paired
web turn; confidential projects refuse external helpers and remote file reads; the Telegram allowlist, binding revision
and secret check apply as today; Stop (`/stop` and the web card) cascades to sub-agents. Completed sub-agents send the
existing delegation notice to the chat, with the number of staged files and a link to the review page.

## 6. Delegation limits

- **A project orchestrator directs only sub-agents.** `projectDelegation` stops returning named assistants;
  `oep_list_specialists` for a project orchestrator lists only standing helpers (ready or with `reason`/`fix`) and its
  plugin agents. `oep_delegate_to_specialist` to a named assistant from a project orchestrator returns
  `DELEGATION_TARGET_UNAVAILABLE` with a plain reason ("projects use sub-agents; chat with that bot directly").
- **One tool name for the model.** Replace the two on-demand tools for project orchestrators with
  `oep_spawn_subagent { provider, task, files? }` (provider: `codex`, `claude_code`, `cursor`, `gemini`,
  `antigravity`, or `plugin:<plugin>:<agent>`) plus `oep_subagent_result`. Backends stay as they are:
  - external helpers run on the existing delegation path (`delegations` rows, standing helper rows, writer binding,
    no time limit, async result, sandbox-only commands, F8). These rows are shown and named as sub-agents; no data
    moves to `subagent_runs`.
  - plugin agents run on the `subagents.ts` runner (70 s, read-only).
  Keeping two backends avoids a schema change and keeps "no time limit" for helpers; the model and the owner see one
  concept.
- **A Gateway sub-agent** (a run-scoped helper on a Gateway model) is deferred to phase 5: it needs `kind='gateway'`
  in `subagent_runs`, whose CHECK cannot be widened in place; the phase adds a companion table rather than rebuilding
  048.
- **What replaces the named helper-backed assistant.** Its value was a reusable role (name, instructions, provider) for
  project work. Replacement, in order of effort:
  1. The orchestrator writes the role into the task (works on day one).
  2. Plugin agents (Claude Code-format `agents/*.md`) enabled on the orchestrator, already supported.
  3. Optional later: project sub-agent presets (name, provider, model, instructions) kept on the project settings
     「子智能體」 tab. Not in this proposal's phases unless the owner asks (open question 5).
- **Main** keeps delegating to OEP bots only: `specialists()` and `checkTarget` exclude `kind='project'`. Main can no
  longer delegate to a folder-bound assistant (today it can, for Gateway ones).
- **Bots** still do not delegate (unchanged); a sub-agent cannot open sub-agents (unchanged).

## 7. Lifecycle

| Event | Orchestrator | Conversations | Project memory (`.oep/`) and folder | Sub-agent records | Telegram |
| --- | --- | --- | --- | --- | --- |
| **Archive project** | Archived with the binding kept (as today) | Kept, read-only, under 「已封存的專案」 | Untouched | Kept with their conversations | Dedicated bot is unassigned (the archive trigger forbids enabled channels); focus rows for it are removed; `/project` no longer lists it |
| **Restore** | Active again; binding re-checked (grants not restored implicitly, existing rule) | Back | Untouched | Kept | Owner reassigns a bot if wanted |
| **Unbind folder** | Becomes **archive project** (a project orchestrator without a project has no purpose); owner may instead choose Split/convert to bot first | Kept | Untouched; ACL grants released as today | Kept | As archive |
| **Delete project** | Agent deleted (existing delete) | Kept in 「已刪除」 history, as for deleted assistants | **Never deleted** — the folder is the owner's; OEP releases its grants only | Kept (FKs are RESTRICT; history stays readable) | As archive |
| **Project folder missing or moved** | Stays; project shows the existing folder diagnostics | Kept | — | Kept | Focus stays; turns report the folder problem |

Open work at archive/delete ends through the existing `stopAgentWork` (delegations and sub-agents of its conversations,
staged changes stay for review).

## 8. Effects on existing features

- **BI routing.** Unchanged: BI is a bot; Main's delegation to BI and the Telegram BI intake stay. Project
  orchestrators already could not target BI.
- **Project documents and handoff.** Unchanged (identity-keyed `.oep/`). Main's folder handover becomes "create project
  orchestrator and hand over"; `sealHandover` is generalised for Split.
- **Workbook.** Per conversation; unchanged.
- **Workflows.** Granted per agent; an orchestrator keeps its grants. Sub-agents get none (as today).
- **Plugins per agent.** An orchestrator's enabled plugins load into its Gateway turns, its Claude Code/Codex/Cursor
  helper runs (phases 4–5) and its plugin sub-agents, as today. Standing-helper sub-agents run under the writer
  binding, which is now always the orchestrator, so they load the orchestrator's plugins.
- **Prompt budget.** Project orchestrators lose named assistants from the specialist list. `oep_spawn_subagent` and
  `oep_subagent_result` replace the two on-demand tools at about the same size (~300 tokens) and stay on demand. The
  budget e2e baseline for "folder-bound orchestrator, plain turn" must not grow; the pending plain-Main-turn overrun
  noted on 2026-12-07 is separate.
- **Telegram turn routing.** New command lane commands `/project`, `/main`, `/where`; existing `/ask`, `/status`,
  `/stop` unchanged.
- **Help.** Bundled help topics for projects, multi-agent work and Telegram are rewritten in both languages.

**Tests to update or add.**

- Contract: `project-delegation.test.ts` (named targets refused, standing helpers and plugin agents allowed),
  `delegation-guidance.test.ts` (new reason text), `channel-delegation.test.ts` (project focus turns; Main still
  delegates to BI), `agent-api.test.ts` and `agent-ledger.test.ts` (kind in the API, `specialists()` excludes
  projects), `assistant-project-folders.test.ts` (Split, unbind = archive), `project-archive.test.ts`,
  `agent-plugin-subagents.test.ts` (Telegram allowed), `telegram-setup.test.ts`, `data-snapshot.test.ts` (049 and
  channel focus empty additions, rollback), `project-navigation.test.ts` and `project-panel.test.ts` (one project
  row, no duplicate assistant row), new `agent-kinds.test.ts` (rule 3 classification table).
- E2E: `project-orchestration.test.ts` (sub-agent tool, no named delegation), `delegation.test.ts`,
  `prompt-budget.test.ts`, `project-archive-browser.test.ts`, `assistant-project-browser.test.ts`, and a new
  Telegram project-focus e2e (focus, label, staged remote change, apply on web).
- Integration list: the owner's plugin SDK acceptance check keeps running through a project orchestrator's sub-agent.

## 9. Phased plan

| Phase | Content | Rough effort |
| --- | --- | --- |
| 1. Kinds and lists | Migration 049, `agentKind`, API field, snapshot check, agent list split, Main's list excludes projects, upgrade notice (no Split yet) | 4–5 days |
| 2. Sub-agents only | Refuse named targets, `oep_spawn_subagent` / `oep_subagent_result` over both backends, card relabel, guidance and help text, prompt budget | 5–6 days |
| 3. Project UI | Project settings page, create dialog always creates the orchestrator, wizard without folder step, Split, Main handover banner, unbind = archive, i18n, GUI_LAYOUT | 5–7 days |
| 4. Telegram | Focus table, `/project` `/main` `/where`, per-project conversation keys, remote orchestrator abilities (reads, sandbox commands, sub-agents, remote staging), notices, e2e | 6–8 days |
| 5. Optional | Gateway sub-agents (companion table), sub-agent presets | 2–5 days |

Each phase ends with typecheck, lint, scan, contracts and the affected e2e suites, a DECISIONS entry and a TASKS update.
Phases 1–3 can ship together as one release; phase 4 can follow separately because Telegram option A keeps working.

## 10. Open questions for the owner

1. **A folder-bound assistant that is also used as a standalone bot: where does it go on upgrade?**
   Recommended: it becomes the project orchestrator (its folder work is the main use), with a one-click Split to keep a
   bot of the same name.
2. **Telegram: switch projects inside Main's bot (`/project`), or one bot per project?**
   Recommended: `/project` in Main's bot as the default; existing per-project bots keep working.
3. **Remote changes from Telegram: keep "staged until applied on the computer", even in direct mode?**
   Recommended: yes — it is the existing protection, and no new gate is added.
4. **Confidential projects over Telegram: allow chat only (no file content, no external helpers)?**
   Recommended: yes, matching today's confidential rule for external helpers.
5. **Replace named helper-backed assistants with saved sub-agent presets on the project?**
   Recommended: not now; use the task text and plugin agents first, add presets if you miss them.
6. **Unbinding a project's folder: archive the project, or turn the orchestrator into a bot?**
   Recommended: archive (restorable); converting to a bot stays available through Split.
