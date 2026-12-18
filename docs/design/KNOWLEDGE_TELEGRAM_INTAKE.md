# Knowledge: Telegram intake (design)

Design note · 2026-12-18 · branch `t3/knowledge-telegram-design` from `main` `6828c6d` (OEP 1.0.66, Knowledge 1.0.4).
Owner request: files, URLs or text sent to OEP on Telegram land in a chosen knowledge base as raw data. They run
1 原始資料 → 2 擷取卡片 → 3 建立關聯資料庫 → 4 產出知識庫 → 5 測試 (when the KB has questions) without the page open. The run stops
before 6 推送; the person reviews in the page and presses 推送. This becomes a standing field test.

## 1. Recommendation (summary)

A dedicated Telegram bot, bound to an assistant the owner picks in Knowledge 設定, feeds a generic intake rule. Each item
gets a short receipt. Items that arrive together form **one** background run. The run drives the worker's existing
chain on the Gateway model through stage 5. It writes a 「待推送」 state that the page shows. It ends with one Telegram
message that gives the result and links to the page. This is **not app-only**: it needs four small, generic core
changes in OEP 1.0.67 (§3). None of them names Knowledge.

## 2. Why OEP 1.0.66 cannot do it app-only

What an intake-triggered job can and cannot do today (`runtime.ts` `runIntake`, `call`; `intake.ts`):

| Need | 1.0.66 | Where |
| --- | --- | --- |
| Gateway model (`models.generate`) | **Yes**: any job of an app with `modelBroker: approved-gateway` | `call` job block |
| Write to a KB repository (`repo.read` / `repo.apply`) | **No**: an intake job is launched without staging, so it has no `job.repo` and no workspace | `runIntake` → `launch(…)` without staging |
| Chain the stage jobs | **No**: the `next` chain is followed by the page (`runs.js`); `jobs.start` exists only for page grants | `call` page block |
| Helpers (Claude Code, Codex) | **No**: `helpers.run` is page-only and needs a viewer | `call` page block |
| Keep large files | **No**: `data.write` is limited to 128 KiB; an intake job has no `out/` folder | `dataLimit`, `launch` |
| Not lose items while the app is busy | **No**: the app has one job slot; a busy slot parks the receipt as `worker-busy`, and only `plugin-unavailable` receipts are resumed | `run`, `activated` |
| A receiving assistant | **No usable one**: `bi` is reserved for `inboxApplications`, and its bot is routed to the legacy BiService, not to generic intake. `main` would take every file sent to the main chat. Assistants the owner creates have random ids (`agent-<uuid>`) that a manifest cannot name | `package.ts`, `router.ts`, `http/agents.ts` |

## 3. Core changes for OEP 1.0.67 (generic, no Knowledge names)

- **G1. Owner-chosen receiving assistant and saved rule settings.**
  - Manifest: a `telegram` selector may say `{ "type": "telegram", "chosen": true }` instead of naming an assistant.
  - Two page calls let the owner set it from the app's own 設定:
    - `intake.assistants` lists the assistants that have an enabled chat bot, plus the current choice.
    - `intake.assign { rule, assistant | null, settings }` saves the choice and the rule's settings. The settings become
      the defaults of later receipts; the intake docs already describe "persisted owner settings".
  - A setting may declare `"kind": "repository"`. The host then checks that the value names one of the app's own
    repositories. If it does not (for example, the KB was deleted), the receipt parks as `settings` and Telegram asks
    the owner to choose again. Nothing is lost.
  - The `bi` assistant can never be chosen.
- **G2. Page-less runs follow the worker chain.**
  - An intake job gets an `out/` folder. Its handle is `$self`, as in the page chain.
  - If a page-less job returns `{ next: { input, repo?: { id, stage }, outputs?, key? } }`, the host starts the next job
    of the same worker. The checks are the same as for `jobs.start`: own repository only, and outputs of this run only.
    Repository staging gives these jobs `repo.read` and `repo.apply`.
  - The host stops at a result without `next`, or at a failure.
  - Each job keeps the worker's own timeout. There is no total time or turn limit, and `helpers.run` is not offered, so
    an unattended run uses the Gateway model.
  - The intake receipt's 630 s timer starts when its job starts, not while it waits. Intake waits for the app's slot
    the way agent tools already do (`slotChanged`), instead of parking as `worker-busy`.
- **G3. One run per key: batching.**
  - A `next` with a `key` waits in a durable host queue (a new table beside `plugin_intakes`).
  - When a second follow-up arrives with the same key while the first is still queued, the two merge. Their outputs are
    combined, and the newer input wins.
  - A queued run starts when no item has joined it for 10 s and the app's job slot is free.
  - If a job returns `{ next: …, defer: true }`, the run goes back to the queue unchanged; §5 uses this when a page run
    is in progress.
  - After a restart, a queued run stays queued. A run that was running is marked interrupted, and the next item for the
    same key picks up its outputs again. The worker's store step is idempotent by SHA-256.
- **G4. Notices to the source conversation.**
  - A job result may carry `notice: { "zh-TW", en }`, as plain text of at most 1,000 characters.
  - The intake job's notice replaces the generic 「應用程式已處理這筆資料。」 receipt.
  - The last job's notice goes once to every Telegram conversation whose items are in the run. Each message has an
    effect key, so it is sent at most once, and the host adds the workbench link.
  - If the host itself ends a run (crash, timeout, interrupted), it sends 「處理未完成，請開啟應用程式頁查看。」.

Optional **G5** (URLs): `match.fetch: true` makes the host read an owner-sent HTTPS URL at admission. It uses the
existing approved-link reader that `sources.url` already uses, and the fetched page becomes the source file. Without
G5, the worker stores a URL only as a `.url` note.

## 4. The Knowledge app (1.0.5)

- **Manifest.** One intake rule:
  - sources: `telegram` (`chosen: true`) and `web`;
  - kinds: `file`, `url` and `text`, with no extension, MIME or size narrowing beyond the host's 8 MiB;
  - handler: `oep.knowledge.worker`;
  - one setting: `kb` (`kind: repository`, required).

  Add `data.read` and `data.write`, and an owner event 「知識庫待推送」. These permission changes show in the normal
  update preview.
- **設定 tab, section 「接收 Telegram 資料」.**
  - One assistant selector: 「收件助理（Telegram bot）」, with 「不接收」 as an option.
  - One target selector: 「放入知識庫」.
  - A line on how to create a dedicated assistant and bot.
  - The page saves with `intake.assign`. The settings stay in 設定 only; no stage tab gains a setting.
- **Intake job (`op: intake`).**
  - Writes the bytes to `out/files/` under the original name. Text becomes `telegram-<date>-<n>.md`.
  - Returns a receipt notice, e.g. 「已收到《報價單.pdf》，10 秒內沒有新檔案就開始處理，放入「產品規格」。」.
  - Returns `next { key: "kb:<id>", input: { op: "run", kind: "telegram" }, repo: { id, stage: [kb.json, skill/] }, outputs: ["$self"] }`.
- **Chain `kind: telegram` (`chain.py`).**
  - It reuses the existing steps: store the raw files from the staged outputs (convert … → place_raw, stage 1);
    generate … → place (stage 2); verify → index (stage 3); summary (stage 4); `ask` for each question on the Gateway
    model (stage 5, only when `questions.json` has questions; a low score never fails the run).
  - Before each job, the worker writes `telegram/<kb>.json` in the app's data folder: stage states, file names, counts,
    error, and time. The page draws from this file.
  - The last job returns the final notice. It posts the owner event only when the KB is linked to the knowledge
    service.
  - Nothing is ever pushed. 跑完自動推送 does not apply to Telegram runs.
- **Page.**
  - On opening a KB, the page reads `telegram/<kb>.json`.
  - While a Telegram run is in progress, it shows 「Telegram 收件處理中…（3 個檔案，目前 2 擷取卡片）」 and disables 執行此階段 and
    全部自動執行.
  - After the run, the stage row shows the background run's marks. For a linked KB, stage 6 shows 「待推送」 with a notice:
    「Telegram 收到 3 個檔案，已處理到 5 測試，請檢查後按推送」. Pressing 推送 clears the notice.
  - A failure shows the stage and reason, with 重試 (a normal page run of the remaining stages).

## 5. Answers to the six questions

1. **App-only or core?** Core, in OEP 1.0.67: G1–G4, with G5 optional (§2, §3). An intake job can already call the
   Gateway model. It cannot write a repository, chain jobs or use helpers.
2. **Targeting.** Use an intake setting saved from the 設定 tab section 「接收 Telegram 資料」 (G1). This gives one target for
   each bot.
   - Rejected: a Telegram command (`/kb 名稱`). It is more to learn and to type on a phone, captions would need
     parsing, and a mistyped name would need a refusal path.
   - Rejected: a per-receipt choice. It asks the same question for every file.
   - Replies are the receipt per item (§4) and one final message per run:
     - Success: 「「產品規格」已處理 3 個檔案：新增 12 張卡片，退回 1 個（原因在頁面）。測試 8/10 題相符。待推送：請開啟頁面檢查後按「推送」。」 For an unlinked KB
       the end is 「已完成，可在頁面查看。」.
     - Failure: 「「產品規格」在「2 擷取卡片」停止：Gateway 模型無法使用。收到的檔案已放在「1 原始資料」。請開啟頁面重試。」
3. **The `bi` assistant.** Knowledge does not use it. The owner makes a dedicated assistant (for example 「知識庫收件」) with
   its own bot, using the existing new-assistant and Telegram flow, and picks it in 設定. Picking `main` works but is
   not recommended, because every file sent to the main chat would go to Knowledge.
   - The legacy inbox (KB 1.2.x / BI on the 「BI」 bot) keeps running unchanged while both are installed. The bots differ,
     so no message reaches both.
   - Good parts copied from it:
     - a durable spool and at-least-once delivery;
     - one reply per item, with an effect key;
     - items saved, never dropped, while the app is disabled, then resumed on enable;
     - the target chosen once, not per item.
   - Parts not copied: review, approval, schedules and `/supplement`.
4. **Unattended runs.**
   - Progress goes to the page through `telegram/<kb>.json`. It does not go to Telegram: no chatter between the
     receipt and the end.
   - Failures go to both. The worker's notice names the stage and reason. A host-level failure has its own generic
     notice.
   - Handoff to push: the 「待推送」 state on stage 6, the page notice, the owner event in OEP, and the final Telegram
     message with the page link.
5. **Concurrency.**
   - The page wins. While a page run or 全部自動執行 is in progress (the page writes `run/<kb>.json`, removes it at the end
     and on `pagehide`, and treats it as stale after 15 min), the background run's first job returns `defer` (G3) and
     waits.
   - While a background run is in progress, the page disables its run buttons and shows its progress.
   - Bursts form one run per KB (G3: same key, merged while queued, started after 10 s of quiet). Items that arrive
     during a run form the next run.
   - The app's single job slot already keeps the two from writing at the same time. `expectedHead` catches anything
     left over (`repo-changed`, then reload).
6. **Tests.** See §6.

## 6. Test plan

**Automated** (synthetic data only, never the real bot):
- **Core.** Extend the existing fake Telegram HTTP server in `tests/e2e/plugins.test.ts` with a synthetic app. Cover:
  - **G1:** the chosen assistant routes and other assistants do not; `bi` is refused; a missing repository parks the
    receipt as `settings`.
  - **G2:** the follow-up stages the repository and `$self`; `repo.apply` works from the background; a failure stops the
    chain.
  - **G3:** a burst of 5 items gives 1 run (fake clock); an item during a run gives a second run; `defer` re-queues the
    run; queued and running rows behave as specified after a restart.
  - **G4:** one final notice per conversation, no duplicates, and the generic notice on a crash.
  - **G5:** a fetched URL becomes the source file.
- **App.** Python tests on `fakecore`:
  - The `kind: telegram` chain: 3 synthetic files → raw commit, cards, index, questions answered by a fake Gateway,
    and `telegram/<kb>.json` = 待推送.
  - A failure in stage 2 keeps the raw files and names the stage.
  - The `defer` path and a text item becoming a `.md` file.
- **E2E.** `tests/e2e/knowledge-telegram.test.ts`: real core, real worker, fake Telegram and a fake Gateway. Three
  documents arrive in one burst. Expect 3 receipts and 1 final message. The page-browser test sees stages 1–5 done and
  6 待推送, then pushes to a fake service.

**Field test (owner, company test PC, own bot).** Add this to the standing integration list.
1. Install OEP 1.0.67 and Knowledge 1.0.5.
2. 助理 → 新增助理 「知識庫收件」 → add a Telegram bot (paste its token in OEP's secure field).
3. 知識庫 → create 「Telegram 測試」 (or open one) → 5 測試: add 2 questions. Optional: link it to the knowledge service.
4. 設定 → 接收 Telegram 資料: choose 「知識庫收件」 and 「Telegram 測試」.
5. From the phone, send one PDF, one DOCX and one HTTPS link together.

   Expect 3 receipts within seconds, then one final message within a few minutes.
6. Open the page. Expect stages 1–5 marked, 6 「待推送」 and the notice. Press 推送.
7. Start 全部自動執行 in the page and send another file during it. Expect the file to wait, then run after the page run.
8. Disable Knowledge and send a file. Expect 「已保存」. Enable Knowledge. Expect it to be processed.
9. Record the times and screenshots in the release's field-test notes.

## 7. Estimate (AI-agent time)

| Part | Time |
| --- | --- |
| Core G1 | 1.5 h |
| Core G2 | 2 h |
| Core G3 | 1.5 h |
| Core G4 | 0.5 h |
| Core G5 | 0.5 h |
| Core tests | 1.5 h |
| App worker chain | 1.5 h |
| App 設定, banner and 待推送 | 1.5 h |
| App tests | 1 h |
| E2E | 1 h |
| One review round | 1 h |

Total: **about 13.5 h of agent time**. Core and app can run in parallel after G2's contract is fixed, about 7 h of wall
clock. Without G5: 12.5 h.

## 8. Open questions for the owner

1. **Processor.** Unattended runs use the Gateway model only (recommended; helpers need a viewer). Should a background
   run be able to use Claude Code or Codex? That is another core change, about 2 h.
2. **Text messages.** Should plain text be saved as a raw note (recommended)? The chosen bot then no longer chats; `/`
   commands still reach it. The alternative is files and URLs only.
3. **URLs.** Fetch the page at admission (G5, recommended), or keep only the link?
4. **Unlinked KB.** It has no stage 6. Should its run simply end with 「已完成」 (recommended)?
5. **Quiet time.** Is 10 s right for a burst?
