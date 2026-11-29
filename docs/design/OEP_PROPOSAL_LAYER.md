# Shared proposal layer (chat → consent card → existing form)

- Status: implemented in 1.0.18 phase B0 of the capability builder. The OEP Doctor prepare tools should use it.
- Code: [proposals.ts](../../apps/adapter/src/runs/proposals.ts), owner routes in [builder.ts](../../apps/adapter/src/http/builder.ts),
  owner UI in [builder-review.js](../../apps/web/src/builder-review.js), chat card wiring in `ChatService.toolExtras`
  ([chat.ts](../../apps/adapter/src/http/chat.ts)).
- Designs: [Capability builder 3.1](OEP_AGENT_CAPABILITY_BUILDER.md#31-製作流程草稿--靜態檢查--隔離試跑--擁有者審核--安裝),
  [OEP Doctor appendix B](OEP_DOCTOR_AND_SELF_SERVICE.md#b-prepare-tool-contracts).

## 白話說明

智能體在對話中只能「提出」變更。提出後，對話裡出現一張待確認卡片。擁有者按「查看並審核」，OEP 打開原本就有的畫面（Workflow 審核、Skill 版本審核、外掛安裝同意、Skill 匯入）。只有擁有者在這台電腦的 OEP 畫面按下原本的按鈕，變更才會發生。對話文字、模型的工具回覆都不能代替這一下。

## Interface

```ts
const proposals = new Proposals(auditSink, now?);

proposals.register<Staged>({
  action: 'doctor.skill-install',          // stable action name
  reviewTarget: 'doctor-skill-import',      // allowlisted UI route key ('workflow-review' | 'skill-revision' |
                                            // 'skill-install' | 'plugin-install' | `doctor-${string}`)
  ttlMs: 15 * 60_000,                       // optional; default 15 minutes (Doctor rule)
  open(staged, owner) { return formData; }, // owner UI only, read-only: what the existing form needs
  apply(staged, input, owner) { ... },      // optional: run the existing operation, revalidating the staged digest
  outcome(staged) { return 'pending' | 'applied' | 'declined'; }, // optional: reconcile with product state
});

// Model-facing (inside a broker tool):
proposals.prepare(action, { sessionID, agentID, runID, origin: 'web' | 'channel' },
  { sourceType: 'builder-skill', digest: sha256Hex, summary: { name: 'x' }, staged });
// → { kind: 'proposal', state: 'review_required', requestId, action, sourceType, reviewTarget, expiresAt }
proposals.status(requestId, sessionID); // sanitized state for the same conversation only

// Owner UI (paired browser, owner auth + CSRF, via HTTP):
GET  /api/proposals                      → pending cards (attention)
GET  /api/proposals/session/<sessionId>  → cards of one conversation
POST /api/proposals/<id>/open            → { reviewTarget, form, continuation, applies }
POST /api/proposals/<id>/apply           { continuation, ...input } → handler.apply result
POST /api/proposals/<id>/decline         { continuation }
```

## Invariants

1. `prepare` validates and stages only. No product change, download, Git operation or tool test happens there.
2. The model never receives the continuation token and has no route to `open`, `apply` or `decline`.
3. `open` issues a fresh one-time continuation bound to the owner identity and request. `apply` claims the request atomically
   once. A replay, another owner, a stale or missing token fails with `proposal-consent-required`.
4. Requests expire after `ttlMs`, on `expireAll()` (unpairing) and on restart (the store is in memory). Terminal receipts stay
   readable for a day.
5. A repeated `prepare` for the same staged digest in the same conversation reuses the outstanding request.
6. Where the existing form submits to its own route (Workflow preview and approval, Skill revision approval, plugin install
   consent), omit `apply` and implement `outcome` so the card shows `applied` after the owner acts there.
7. Audit events (`prepared`, `review_opened`, `owner_approved`, `owner_declined`, `expired`, `applied`, `failed`,
   `outcome_unknown`) carry schema version, time, opaque request ID, action, source type, origin class and a code. They never
   carry paths, URLs, prompt text, contents or tokens. The adapter writes them to `proposals.jsonl` in the runtime folder.
8. Chat tool cards show a consent card only when the server finds the request for that conversation; model text alone never
   creates a card.

## Builder actions registered in B0

| Action | Review target | Existing owner step |
| --- | --- | --- |
| `builder.workflow` | `workflow-review` | Capabilities → Workflow panel: owner preview, then Approve (binds the definition digest). |
| `builder.skill-install` | `skill-install` | Review panel with the staged package and proof; Install calls the same `CapabilityLibrary.install` as Skills → Import. |
| `builder.skill-revision` | `skill-revision` | The existing revision panel, revision already `checked`; owner presses Approve. |
| `builder.plugin-install` | `plugin-install` | The existing plugin install consent dialog, opened with the packed build (`registry.preview`). |

## Notes for the Doctor track

- Register one handler per prepare tool (`oep_prepare_project`, `oep_prepare_skill_install`, ...) with a `doctor-*` review target
  and a matching case in `bindBuilderReview().openProposal` (or a sibling opener) that opens the existing form.
- Keep downloads and Marketplace selection in the owner's `open`/`apply` path, never in `prepare`.
- If the Doctor track lands its own layer first, keep this interface and adapt the four builder handlers at integration.
