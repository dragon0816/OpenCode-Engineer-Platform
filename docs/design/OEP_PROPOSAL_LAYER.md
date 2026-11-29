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

## Doctor actions

`project`, `skill`, `plugin`, `workflow`, `knowledge` and `mcp`, with the source variants in `proposalVariants`. See
[OEP Doctor appendix B](OEP_DOCTOR_AND_SELF_SERVICE.md#b-prepare-tool-contracts). Doctor tools are granted only to paired
web turns of Main in the default project.
