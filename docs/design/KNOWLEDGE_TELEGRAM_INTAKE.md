# Knowledge: Telegram intake (design)

Design note · 2026-12-18 · revision 3 (after the Gemini review; updated after its re-check, no time guards left) · first drafted on `t3/knowledge-telegram-design` from `main` `6828c6d` (OEP 1.0.66,
Knowledge 1.0.4); aligned on `t3/apps-intake-design` with the data-apps design and the owner decisions of 2026-12-18.
Owner request: files, URLs or text sent to OEP on Telegram land in a chosen knowledge base as raw data. They run
1 原始資料 → 2 擷取卡片 → 3 建立關聯資料庫 → 4 產出知識庫 → 5 測試 (when the KB has questions) without the page open. The background
run never pushes; the person reviews in the page and pushes there. This becomes a standing field test.

Ships in **OEP 1.0.67** (core) with the next free Knowledge version after 1.0.6 (expected **Knowledge 1.0.7**).

## 1. Recommendation (summary)

A dedicated Telegram bot, bound to Knowledge in 設定, feeds a generic intake rule. Each item gets a short receipt. Items
for the same knowledge base that arrive within 10 s of each other form **one** background run. The run drives the
worker's existing chain through stage 4, or stage 5 when the KB has questions, with the processor chosen for Telegram
runs in 設定: the Gateway model by default, or Claude Code, Codex or another supported helper (I7). A KB linked to the
knowledge service ends as 「待推送」; a local KB ends as 「已完成」. One Telegram message gives the result and links to the
page. This is **not app-only**: it needs the generic core interfaces I1–I7 of
[APP_INTAKE_AND_UNATTENDED_JOBS](APP_INTAKE_AND_UNATTENDED_JOBS.md) in OEP 1.0.67, shared with the data apps. None of
them names Knowledge.

## 2. Why OEP 1.0.66 cannot do it app-only

What an intake-triggered job can and cannot do today (`runtime.ts` `runIntake`, `call`; `intake.ts`):

| Need | 1.0.66 | Where |
| --- | --- | --- |
| Gateway model (`models.generate`) | **Yes**: any job of an app with `modelBroker: approved-gateway` | `call` job block |
| Write to a KB repository (`repo.read` / `repo.apply`) | **No**: an intake job is launched without staging, so it has no `job.repo` and no workspace | `runIntake` → `launch(…)` without staging |
| Chain the stage jobs | **No**: the `next` chain is followed by the page (`runs.js`); `jobs.start` exists only for page grants | `call` page block |
| Keep large files | **No**: `data.write` is limited to 128 KiB; an intake job has no `out/` folder | `dataLimit`, `launch` |
| Not lose items while the app is busy | **No**: the app has one job slot; a busy slot parks the receipt as `worker-busy`, and only `plugin-unavailable` receipts are resumed | `run`, `activated` |
| Run long enough | **No**: the Telegram item's 120 s budget aborts the intake run (and the 630 s intake timeout, the worker's manifest timeout and the wrapper's `OEP_PLUGIN_TIMEOUT` stand behind it); the chat is blocked meanwhile by the item's serial key | `poller.ts` `workDeadline`, `dispatch.ts`, `intake.ts` `run`, `runtime.ts` `launch` |
| Read the page's processor | **No**: the page keeps 預設處理方式 per computer in `viewer.json`; `kb.json` has no processor | `ui/state.js`, `kbapp/kbmeta.py` |
| A receiving assistant | **No usable one**: `bi` is reserved for `inboxApplications`, and its bot is routed to the legacy BiService, not to generic intake. `main` would take every file sent to the main chat. Assistants the owner creates have random ids (`agent-<uuid>`) that a manifest cannot name | `package.ts`, `router.ts`, `http/agents.ts` |

## 3. Core changes for OEP 1.0.67

Defined once in [APP_INTAKE_AND_UNATTENDED_JOBS](APP_INTAKE_AND_UNATTENDED_JOBS.md). What Knowledge uses:

| Interface | Knowledge use | Was |
| --- | --- | --- |
| I1 App bots and intake routing | 設定 binds the bot (`bots.bind`) and saves the target KB and processor (`intake.settings`); the rule accepts `text`, so plain text becomes a raw note and the bot is intake-only (`/` commands still reach it) | G1 |
| I2 Admission and unattended jobs | an item is admitted in seconds with core's receipt; intake and stage jobs then run without the page, with no time limit, and wait for the slot instead of parking | G2 |
| I3 Chain and queue | the intake job's `next { key: "kb:<id>", quiet: 10, repo, stage, input }` creates or joins a queued run; the stage jobs' `next` is the one `chain.py` already returns to the page | G2, G3 |
| I4 Replies | admission receipt per item and one final message per run and conversation | G4 |
| I5 Links fetched at intake | `match.fetch: true`: a link becomes the raw HTML file; an unreadable link is kept as a `.url` note | G5 |
| I6 Job list, retry and holds | the page shows background progress, offers 重試, and holds `kb:<id>` during its own runs | G3 `defer`, `telegram/<kb>.json` progress |
| I7 Helper tasks without the page | a Telegram processor set to Claude Code, Codex or another helper runs the same `next.helpers` the page runs | new (revision 1 had Gateway only) |

Changed from revision 1: no time limit at all (the 630 s timeout goes, per owner policy); `defer` and the page marker
file with its 15-minute staleness are replaced by page holds (I6); the assistant selection uses the shared binding table
instead of `intake.assistants` / `intake.assign`; G5 is in; background runs may use a helper, through the new I7
(owner decision, replacing "Gateway only"). Changed in revision 3: admission is separate from the work, the chain keeps
the page's `next` shape, the processor is a saved rule setting, and interrupted runs are retried, not carried over.

## 4. The Knowledge app (expected 1.0.7)

- **Manifest.** One intake rule:
  - sources: `telegram` (no `assistant`: the bots bound to Knowledge) and `web`;
  - kinds: `file`, `url` (with `fetch: true`) and `text`, with no extension, MIME or size narrowing beyond the host's
    8 MiB;
  - handler: `oep.knowledge.worker`;
  - settings: `kb` (`kind: repository`, required) and `processor` (`kind: processor`, default `gateway`).

  Add `data.read` and `data.write`, and an owner event 「知識庫待推送」. These permission changes show in the normal
  update preview.
- **設定 tab, section 「接收 Telegram 資料」.**
  - One bot selector: 「收件助理（Telegram bot）」 from `bots.list`, with 「不接收」 as an option (`bots.unbind`).
  - One target selector: 「放入知識庫」 and one processor selector 「背景處理方式」 (Gateway, or a helper from `helpers.list`),
    both saved with `intake.settings`. The processor defaults to the KB's 預設處理方式 on this computer when the section
    is first saved, and changing 預設處理方式 while this KB is the Telegram target offers to save it here too. This is
    needed because 預設處理方式 lives in the per-computer `viewer.json`, which background jobs cannot read.
  - A line: the chosen bot only receives (text becomes a note), so use a dedicated assistant and bot.
  - When `intake.settings` reports parked items (the KB was deleted), the section says 「有 2 筆資料等待選擇知識庫」; saving a
    KB runs them.
  - The settings stay in 設定 only; no stage tab gains a setting.
- **Intake job (`op: intake`).**
  - Writes the bytes to `out/files/` under the original name. A fetched link arrives as `<host>-<path>.html`; a failed
    fetch (`input.fetch: "failed"`) becomes a `.url` note. Text becomes `telegram-<date>-<n>.md`.
  - Returns no `reply`: core's admission receipt (「已收到《範例報價單.pdf》，交給「知識庫」處理。」) already answered.
  - Returns `next { key: "kb:<id>", quiet: 10, repo: <id>, stage: [kb.json, skill/], input: { op: "run", kind:
    "telegram", step: "raw" }, label: "1 原始資料" }`. Core appends the job's own output, so the run carries every
    item's `out/` handle; items that arrive while the run is queued join it.
- **Chain `kind: telegram` (`chain.py`).**
  - It reuses the existing steps and the `_next()` helper of `chain.py`: store the raw files from the staged outputs
    (convert … → place_raw, stage 1, **committed at once**, so received files are in the KB even if a later stage
    fails); generate … → place (stage 2); verify → index (stage 3); summary (stage 4); `ask` for each question
    (stage 5, only when `questions.json` has questions; a low score never fails the run). Each `next` carries the stage
    `label` and `counts`.
  - The processor arrives as `input.processor` (core puts the rule's `processor` setting there, as `runs.js` does with
    the page's choice). Gateway: the jobs call `models.generate` as today. A helper: the existing `prepare` step returns
    the same `next { helpers: [{ label, inputs: [{ output: "$self", path }] }], helperPrompt, input: { step: "place" } }`
    it returns to the page (`chain.py:214-221`), core runs the tasks (I7), and `place` finds the helper outputs as
    unmarked staged handles (`_marked()`), exactly as after a page run. No second code path and no `helperRuns`.
  - Stage 5 today ends each question with `summary`, and the page starts one run per question. For `kind: telegram`
    `bench.py` gets a `queue` of the remaining question indexes in its input: while the queue is not empty, the result
    is `next` to the following question (same step names `answered` / `judged`, same `answerOutputs` trick to stay
    under 256 KiB) instead of `summary`, and the scores are written to `out/bench.json`. The page path, without a
    `queue`, is unchanged.
  - The worker also writes `telegram/<kb>.json` in the app's data folder with the stage marks, file names, counts and
    error, so the page can draw the stage row after the run. Live state comes from `jobs.list`.
  - The last job returns the final `reply` (core sends it once per conversation). For a linked KB it also posts the
    owner event.
  - **Nothing is ever pushed from the background.** 跑完自動推送 does not apply to Telegram runs.
- **Page.**
  - While 執行此階段 or 全部自動執行 runs, the page holds `kb:<id>` (`jobs.hold`); Telegram items for that KB wait and run
    after it.
  - While `jobs.list` shows a run for the open KB, the page shows 「Telegram 收件處理中…（3 個檔案，目前 2 擷取卡片）」 and
    disables 執行此階段 and 全部自動執行.
  - After the run, the stage row shows the background run's marks.
    - **Linked KB:** stage 6 shows 「待推送」 with the notice 「Telegram 收到 3 個檔案，已處理到 5 測試，請檢查後按推送」. Pressing
      推送 clears it.
    - **Local KB:** the run ends at stage 4 or 5 and says 已完成. Stage 6 looks as Knowledge 1.0.6 always shows it, with
      its 放到知識服務 offer; the background run adds no push stage and no 待推送.
  - A failure shows the stage and reason, with 重試 (`jobs.retry`: the background run continues from the step that did
    not finish) and 改在頁面執行 (a normal page run of the remaining stages). An interrupted run (OEP closed) shows the same.

## 5. Answers to the six questions

1. **App-only or core?** Core, in OEP 1.0.67: the shared I1–I7 (§3). An intake job can already call the Gateway model.
   It cannot write a repository, chain jobs, run helpers, run longer than the Telegram item's 120 s, free the chat
   while it works, or wait for the slot.
2. **Targeting.** One target KB per bound bot, saved in 設定 「接收 Telegram 資料」 (I1).
   - Rejected: a Telegram command (`/kb 名稱`). It is more to learn and to type on a phone, captions would need
     parsing, and a mistyped name would need a refusal path.
   - Rejected: a per-receipt choice. It asks the same question for every file.
   - Replies are core's admission receipt per item and one final message per run and conversation (I4):
     - Linked KB: 「「範例知識庫」已處理 3 個檔案：新增 12 張卡片，退回 1 個（原因在頁面）。測試 8/10 題相符。待推送：請開啟頁面檢查後按「推送」。」
     - Local KB: 「「範例知識庫」已處理 3 個檔案：新增 12 張卡片。已完成，可在頁面查看。」
     - Failure: 「「範例知識庫」在「2 擷取卡片」停止：Gateway 模型無法使用。收到的檔案已放在「1 原始資料」。請開啟頁面重試。」
     - Helper missing or signed out (sent by core, I7): 「無法使用 Codex（未登入），處理已停止。收到的檔案已放在「1 原始資料」。請在 OEP 登入後，到頁面重試。」
       The page shows the same notice with its existing helper fix action. There is no fallback to the Gateway model and
       no waiting for a sign-in.
3. **The `bi` assistant.** Knowledge does not use it, and I1 never binds it. The owner makes a dedicated assistant (for
   example 「知識庫收件」) with its own bot, using the existing new-assistant and Telegram flow, and picks it in 設定.
   - The legacy inbox (KB 1.2.x / BI on the 「BI」 bot) keeps running unchanged while both are installed. The bots differ,
     so no message reaches both.
   - Good parts copied from it: a durable spool and at-least-once delivery; one reply per item, with an effect key;
     items saved, never dropped, while the app is disabled, then resumed on enable; the target chosen once, not per
     item.
   - Parts not copied: review, approval, schedules and `/supplement`.
4. **Unattended runs.** The processor saved in 「接收 Telegram 資料」: Gateway by default, or a helper through I7. Progress goes to the page (`jobs.list`, stage marks), not to Telegram: no
   chatter between the receipt and the end. Failures go to both. Handoff to push (linked KB only): 「待推送」 on stage 6,
   the page notice, the owner event and the final Telegram message with the page link.
5. **Concurrency.** See the shared rules in APP_INTAKE_AND_UNATTENDED_JOBS, "How a page in progress and a background run
   interact": the page's hold wins; a background run that started first disables the page's run buttons; bursts form one
   run per KB after 10 s of quiet; items during a run form the next run; `expectedHead` catches anything left over.
6. **Tests.** See §6.

## 6. Test plan

**Automated** (synthetic data only, never the real bot):
- **Core.** The shared I1–I7 tests (APP_INTAKE_AND_UNATTENDED_JOBS), on the fake Telegram HTTP server in
  `tests/e2e/plugins.test.ts` with a synthetic app: routing to bound bots only (also a bound helper-model assistant),
  `bi` not bindable, text to a text rule vs. to the conversation, "text with https://example.com/a inside" stays text,
  a missing repository parks as `settings` and resumes when `intake.settings` is saved; the Telegram item completes
  with the receipt while the job is still running, and a second message in the same chat is answered meanwhile; a job
  that runs past 120 s, 630 s and its manifest `timeoutMs` on a fake clock is not aborted, and the wrapper gets
  `OEP_PLUGIN_TIMEOUT=0`; on a fake clock no timeout fires for a worker that never reports ready, a Telegram file
  read or link read that never answers, or a helper run (I7 or the page's `helpers.run`) that never returns, and
  `jobs.cancel` aborts each of those waits and frees the slot; a run that commits stage 1 and then fails stage 2 is
  retried with the same staged handles; the saved helper processor reaches `input.processor` of the first `op: "run"`
  job; a follow-up stages the repository and carries outputs as `runs.js` does (omitted
  `next.outputs` keeps them); a burst of 5 items gives 1 run; a `next` inside a running run never joins a queued run
  with the same key; a hold delays a run and ends 30 s after its event stream drops; restart marks a run interrupted,
  `jobs.retry` finishes it, and `prune()` keeps its handles; `jobs.cancel` of another app's run is refused; one final
  reply per conversation, no duplicates across a resume, the generic reply on a crash; a fetched HTML link becomes a
  file, and `http:`, port, IP and failed links are admitted as text with `fetch: "failed"`; I7 runs fake helpers in
  order and hands their outputs on, awaits a `checking` probe, maps a disabled helper to `helper-missing`, and a
  missing or signed-out helper ends the run with the reply and no fallback.
- **App.** Python tests on `fakecore`:
  - The `kind: telegram` chain: 3 synthetic files → raw commit, cards, index, questions answered by a fake Gateway;
    linked KB → 待推送, local KB → 已完成 with no 待推送.
  - A failure in stage 2 keeps the raw files and names the stage.
  - A text item becomes a `.md` file; a failed fetch becomes a `.url` note.
  - A run with `processor` set to a helper: `prepare` returns the same `next.helpers` as for the page, and `place`
    accepts fake helper outputs staged as handles.
  - Stage 5 with a `queue` of 3 questions chains three times and writes `out/bench.json`; without `queue` it still
    returns `summary`.
- **E2E.** `tests/e2e/knowledge-telegram.test.ts`: real core, real worker, fake Telegram and a fake Gateway. Three
  documents arrive in one burst. Expect 3 receipts and 1 final message. The page-browser test sees stages 1–5 done and
  6 待推送, then pushes to a fake service; a second run on a local KB ends 已完成; a third run on a KB set to a fake helper
  goes through I7, and a fourth with the helper signed out stops with the reply.

**Field test (owner, company test PC, own bot).** Add this to the standing integration list.
1. Install OEP 1.0.67 and the matching Knowledge.
2. 助理 → 新增助理 「知識庫收件」 → add a Telegram bot (paste its token in OEP's secure field).
3. 知識庫 → create 「Telegram 測試」 (or open one) → 5 測試: add 2 questions. Optional: link it to the knowledge service.
4. 設定 → 接收 Telegram 資料: choose 「知識庫收件」 and 「Telegram 測試」.
5. From the phone, send one PDF, one DOCX, one HTTPS link and one line of text together.

   Expect 4 receipts within seconds, then one final message within a few minutes.
6. Open the page. Expect stages 1–5 marked; a linked KB shows 6 「待推送」 and the notice (press 推送); a local KB shows 已完成.
7. Start 全部自動執行 in the page and send another file during it. Expect the file to wait, then run after the page run.
8. Disable Knowledge and send a file. Expect 「已保存」. Enable Knowledge. Expect it to be processed.
9. Close OEP during a run, start it again. Expect 「處理未完成」 on Telegram and 重試 in the page; 重試 finishes the run.
10. Record the times and screenshots in the release's field-test notes.

## 7. Estimate (AI-agent time)

| Part | Time |
| --- | --- |
| Shared core I1–I7 with tests (APP_INTAKE_AND_UNATTENDED_JOBS) | 14.5 h |
| App worker chain `kind: telegram` (early raw commit, `input.processor`, stage 5 `queue` in `bench.py`) | 2.5 h |
| App 設定 (bot, KB, processor, parked count), banner, holds, 重試, 待推送 / 已完成 | 1.5 h |
| App tests | 1 h |
| E2E | 1 h |

Total: **about 20.5 h of agent time** (core 14.5 h + app 6 h). Revision 3 added about 5.5 h: the admission split and the
time-limit removal (3.5 h), retry and event-stream holds (1 h) and the stage-5 queue (0.5 h), plus tests. The re-check
of 2026-12-18 added 0.5 h (removing the remaining guards, with cancel tests). Core and app
run in parallel after the I3 and I7 contracts are fixed, about 11 h of wall clock. The 1.0.67 release total (with the pending field fixes, review and build) is in
DATA_APPLICATIONS §7.

## 8. Owner decisions (2026-12-18) and open questions

Decided (see `docs/DECISIONS.md`): background runs use the processor saved for Telegram runs in 設定 (Gateway by
default, or Claude Code, Codex or another supported helper; this replaces the earlier "Gateway only"; the page's
per-computer 預設處理方式 only pre-fills it), and a missing or signed-out helper stops the
run with a plain reply and a page notice; plain text is stored as a raw note and
the bot is intake-only (`/` commands still reach it); links are fetched at intake; the quiet time is 10 s; a local KB
ends 已完成 with no push stage; nothing is pushed from the background. Every remaining time guard on this path is
removed (the 30 s worker start, the 30 s Telegram file read, the 8 s link read and the page's 600 s `helpers.run` cap):
a hung read, start or helper holds Knowledge's job slot, and the Telegram items behind it wait, until someone cancels
the run (page 取消 / `jobs.cancel`) or OEP shuts down; every one of those waits takes the cancel signal
(APP_INTAKE_AND_UNATTENDED_JOBS I2, closing its open question 4). The early stage-1 commit no longer releases the run's
staged files, so stages 2–5 and 重試 still find them (I3), and core puts the saved processor in `input.processor` (I3).

Open: the Knowledge version number for this release (expected 1.0.7, after 1.0.5 and 1.0.6, which are in progress);
whether the Telegram dispatcher's 120 s item budget, which still bounds the admission read, stays
(APP_INTAKE_AND_UNATTENDED_JOBS, open question 5).
