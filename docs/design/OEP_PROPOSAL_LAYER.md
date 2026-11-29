# Chat proposal layer (chat → consent card → existing form)

- Status: implemented in 1.0.18. One layer, `ChatProposals`, serves the OEP Doctor prepare tools and the capability builder
  (B0). The B0 `Proposals` class and its `/api/proposals` routes were removed at integration (DECISIONS 2026-11-29
  "One chat proposal layer for Doctor and the capability builder").
- Code: [chat-proposals.ts](../../apps/adapter/src/runs/chat-proposals.ts) (the layer),
  [chat-proposal-plans.ts](../../apps/adapter/src/http/chat-proposal-plans.ts) (Doctor plans),
  [builder.ts](../../apps/adapter/src/runs/builder/builder.ts) `Builder.submit` (builder staging), owner routes in
  [main.ts](../../apps/adapter/src/main.ts) (`/api/chat-proposals/<id>/…` and the `X-OEP-Chat-Proposal` claim on existing
  routes), owner UI in [chat-proposals.js](../../apps/web/src/chat-proposals.js) and
  [builder-review.js](../../apps/web/src/builder-review.js).
- Designs: [Capability builder 3.1](OEP_AGENT_CAPABILITY_BUILDER.md#31-製作流程草稿--靜態檢查--隔離試跑--擁有者審核--安裝),
  [OEP Doctor appendix B](OEP_DOCTOR_AND_SELF_SERVICE.md#b-prepare-tool-contracts).

## 白話說明

智能體在對話中只能「提出」變更。提出後，對話裡出現一張待確認卡片。卡片只出現在送出這則訊息的那個已配對 OEP 畫面。擁有者按「查看」，OEP 打開原本就有的畫面：建立專案、安裝 Skill、外掛安裝同意、Workflow 審核、Skill 版本審核等。只有擁有者在這個畫面按下原本的按鈕，變更才會發生。對話文字、模型的工具回覆都不能代替這一下。

卡片 15 分鐘內有效。OEP 重新啟動或取消配對時，所有未完成的卡片都會失效。智能體自己建的 Workflow、Skill 或外掛，送審後若再被修改，卡片就失效，需要重新送審。

## Two entry points

```ts
const proposals = new ChatProposals(plan, notify, audit, now?);

// 1. Doctor prepare tools (oep_prepare_project, oep_prepare_<kind>_install). The model input is parsed by
//    parseProposal; `plan` resolves it to the existing route and form data.
await proposals.prepare(action, input, { owner, conversation, current }, signal);

// 2. Capability builder (oep_build_submit). The builder has already checked and trialed the draft; it stages it.
proposals.stage('builder-workflow' | 'builder-skill' | 'builder-skill-revision' | 'builder-plugin',
  { owner, conversation, current },
  { digest,              // the build's draft hash (SHA-256)
    plan,                // route, label, prefill for the owner UI, optional artifact and check
    guard,               // () => boolean: the build still holds `digest` and is submitted
    settled?,            // () => 'applied' | 'owner_cancelled' | undefined: reconcile with the existing screen
    settle? });          // (applied) => void: record the outcome on the build

// Both return a card { requestId, action, sourceType, state: 'review_required', reviewTarget, expiresAt }
// or { state: 'error', code }. The model never receives the continuation.
proposals.state(requestId, conversation);        // model-facing, same conversation only
proposals.cards(owner, conversation);            // owner UI: cards of one conversation for that pairing
proposals.pending();                             // attention badge

// Owner UI (paired browser, owner auth + CSRF):
POST /api/chat-proposals/<id>/review   → { ...card, label, prefill, continuation, hasArtifact }  (fresh one-time continuation)
POST /api/chat-proposals/<id>/fetch    { continuation }  (Doctor downloads only)
POST /api/chat-proposals/<id>/plugin   { continuation }  → plugin install preview of the staged package
POST /api/chat-proposals/<id>/decline  { continuation }
// The existing operation claims the request with header X-OEP-Chat-Proposal: <continuation>, then calls finish().
```

`context` is the paired owner browser that sent the turn: `owner` is that pairing's identity and `current()` checks it is
still paired. `ChatService` records it per web turn (`pairedTurns`).

## Invariants

1. `prepare` and `stage` validate and stage only. No product change, download, Git operation or tool test happens there.
2. The model never receives the continuation and has no route to review, claim or decline. Builder and Doctor tool names
   and schemas contain no approve, consent, continuation or grant field.
3. Only the pairing that sent the turn sees the card. `review` issues a one-time continuation for that pairing. `claim`
   takes it atomically once, for the expected route; a replay, another pairing, a wrong route or a missing token fails
   with `consent_required`.
4. Requests expire 15 minutes after staging, when the pairing ends (unpairing) and on restart (entries live in memory).
   Terminal receipts are recovered from the audit for a week so cards and `oep_proposal_status` / `oep_build_status`
   still show the outcome.
5. Builder approval is bound to the draft hash. A repeated `stage` of the same hash in the same conversation reuses the
   outstanding request. `review` and `claim` fail with `target_changed` once `guard()` reports that the build changed.
6. Where the existing screen submits to its own route without claiming (Workflow preview and approval, Skill revision
   approval), `settled()` reconciles the card with product state whenever cards or state are read.
7. Audit rows in `chat-proposals.jsonl` (web data folder) carry schema version, opaque request and conversation IDs,
   action, source type, origin class, event, state and time. They never carry paths, URLs, prompt text, contents, hashes
   or tokens.
8. Chat shows a consent card only when the server lists the request for that conversation and pairing; model text alone
   never creates a card.

## Builder actions

| Action | Owner screen | How it completes |
| --- | --- | --- |
| `builder-workflow` | Capabilities → Workflow panel with the proof bundle. | The owner previews (only `origin='owner'` previews count; the agent's trial runs as `chat`) and approves, which binds the definition digest. `settled()` reports `applied` when the approved definition equals the submitted draft. |
| `builder-skill` | Skill review panel (instructions, files, proof). | Install calls the existing Skills → Import (ZIP) route with the claim; the staged package installs as `OEP builder · <name>.zip` and is granted to no assistant. |
| `builder-skill-revision` | The existing revision panel, revision already `checked`, with the proof bundle. | Approve or Discard there; `settled()` reports `applied` or `owner_cancelled`. |
| `builder-plugin` | The existing plugin install consent dialog, opened with the packed build. | The plugin install route claims the request with the preview token. |

Builder tools are granted only to paired web turns of an assistant with `oep-workflow-builder` or `oep-skill-creator`
enabled, never to delegated, scheduled, agent-task, plugin-event or channel (Telegram) turns. Channel turns keep sandbox
Python (`oep_python`) with `oep-log-analyzer` or `oep-workflow-builder`.

## Secret entry (request input)

白話：需要權杖、密碼或金鑰時，智能體不再請擁有者把它貼到對話裡，而是呼叫 `oep_request_secret`。對話中出現一張「需要輸入密鑰」卡片，寫明項目、原因和存放位置。擁有者按「輸入」，在遮罩的輸入框輸入或貼上，按「儲存」或「取消」。內容直接送到 OEP 存起來，智能體只知道「已儲存」「已取消」「已過期」。

This is the smallest extension of the layer for a card that collects input instead of opening an existing form
(DECISIONS 2026-11-29 "Secure secret entry: bounded waits and the request-input card").

```ts
// Model-facing (chat.ts, only when grantsSecretEntry(): a paired web turn, never Telegram, delegated, scheduled,
// agent-task or plugin-event turns). The destination is resolved first: unknown server, field or project → error code.
proposals.requestSecret({ owner, conversation, current }, 'mcp-credential' | 'gateway-key' | 'project-env',
  { key,            // destination key; a repeated request for the same destination reuses the open card
    label, reason,  // the agent's text, redacted, shown on the card
    destination,    // plain-words facts for the card (server and field name, or project and secret name)
    target });      // the parsed destination, handed back to the save route; never shown or audited
await proposals.waitSecret(requestId, signal, 70_000);  // 'saved' | 'cancelled' | 'expired' | 'waiting'

// Owner UI: POST /api/chat-proposals/<id>/review (continuation), then the masked dialog posts
POST /api/chat-proposals/<id>/secret   { continuation, value }   // 16 KiB body bound, no query
// → proposals.submitSecret(id, owner, continuation, target => saveSecret(target, value))
POST /api/chat-proposals/<id>/decline  { continuation }          // Cancel
```

- Destinations are a closed set (`apps/adapter/src/runs/secret-entry.ts`): a credential field of an existing custom MCP
  server (stored with `saveCustomMcpCredential`, same as Settings → MCP), the company Gateway key (Settings' Gateway test
  and save, applied after the usual restart), or a named project secret `^[A-Z][A-Z0-9_]{1,63}$` that is not reserved
  (PATH, SYSTEMROOT, COMSPEC, PSMODULEPATH, OEP_*, proxy variables and other names that change how shells and
  interpreters behave). Project secrets live in Windows Credential Manager under `OEP/PROJECT/<projectId>/<NAME>`;
  `projectSecretEnvironment(projectId)` returns the name → value map for that project's owner terminal sessions.
- The value passes through `submitSecret` only inside the save route's closure. The layer never stores, audits or returns
  it, and the route adds it to the runtime redaction markers before storing it. Values shorter than 8 characters are not
  added as markers, because they would mask unrelated text.
- A value the destination refuses (format, Gateway test) is a `SecretRetry`: the card stays open and the dialog shows the
  reason. Other failures end the card as `failed`.
- The tool waits at most 70 s per call, below the broker's 80 s MCP tool timeout, and each wait extends the turn limit
  (at most four per turn). While the card is still open it returns `waiting`; calling again with the same destination
  re-attaches to the same card. The card itself still ends after 15 minutes, on unpairing and on restart.
- Audit rows use action `secret` and source types `mcp-credential`, `gateway-key`, `project-env`. They carry no label,
  reason, names or value.
- Project secrets are listed by name in the project's settings (Assistants → the project → 專案資料夾 tab) with 「更換」
  (the same masked dialog, `POST /api/project-secrets { project, action: 'replace', name, value }`) and 「刪除」.

## Doctor actions

`project`, `skill`, `plugin`, `workflow`, `knowledge` and `mcp`, with the source variants in `proposalVariants`. See
[OEP Doctor appendix B](OEP_DOCTOR_AND_SELF_SERVICE.md#b-prepare-tool-contracts). Doctor tools are granted only to paired
web turns of Main in the default project.
