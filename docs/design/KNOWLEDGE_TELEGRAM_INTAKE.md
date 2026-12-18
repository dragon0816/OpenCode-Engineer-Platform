# Knowledge: Telegram intake (design)

Design note · 2026-12-18 · revision 2 · first drafted on `t3/knowledge-telegram-design` from `main` `6828c6d` (OEP 1.0.66,
Knowledge 1.0.4); aligned on `t3/apps-intake-design` with the data-apps design and the owner decisions of 2026-12-18.
Owner request: files, URLs or text sent to OEP on Telegram land in a chosen knowledge base as raw data. They run
1 原始資料 → 2 擷取卡片 → 3 建立關聯資料庫 → 4 產出知識庫 → 5 測試 (when the KB has questions) without the page open. The background
run never pushes; the person reviews in the page and pushes there. This becomes a standing field test.

Ships in **OEP 1.0.67** (core) with the next free Knowledge version after 1.0.6 (expected **Knowledge 1.0.7**).

## 1. Recommendation (summary)

A dedicated Telegram bot, bound to Knowledge in 設定, feeds a generic intake rule. Each item gets a short receipt. Items
for the same knowledge base that arrive within 10 s of each other form **one** background run. The run drives the
worker's existing chain through stage 4, or stage 5 when the KB has questions, with the KB's own 預設處理方式: the
Gateway model by default, or Claude Code, Codex or another supported helper (I7). A KB linked to the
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
| Run long enough | **No**: an intake run is aborted after 630 s | `intake.ts` `run` |
| A receiving assistant | **No usable one**: `bi` is reserved for `inboxApplications`, and its bot is routed to the legacy BiService, not to generic intake. `main` would take every file sent to the main chat. Assistants the owner creates have random ids (`agent-<uuid>`) that a manifest cannot name | `package.ts`, `router.ts`, `http/agents.ts` |

## 3. Core changes for OEP 1.0.67

Defined once in [APP_INTAKE_AND_UNATTENDED_JOBS](APP_INTAKE_AND_UNATTENDED_JOBS.md). What Knowledge uses:

| Interface | Knowledge use | Was |
| --- | --- | --- |
| I1 App bots and intake routing | 設定 binds the bot (`bots.bind`) and saves the target KB (`intake.settings`); the rule accepts `text`, so plain text becomes a raw note and the bot is intake-only (`/` commands still reach it) | G1 |
| I2 Unattended jobs | intake and stage jobs run without the page, with no time limit; they wait for the slot instead of parking | G2 |
| I3 Chain and queue | `next { key: "kb:<id>", quiet: 10, repo, outputs: ["$self"], label }`; items merge while queued | G2, G3 |
| I4 Replies | per-item receipt and one final message per run | G4 |
| I5 Links fetched at intake | `match.fetch: true`: a link becomes the raw file | G5 |
| I6 Job list and holds | the page shows background progress and holds `kb:<id>` during its own runs | G3 `defer`, `telegram/<kb>.json` progress |
| I7 Helper tasks without the page | a KB set to Claude Code, Codex or another helper runs its helper steps in the background, as the page does | new (revision 1 had Gateway only) |

Changed from revision 1: no time limit at all (the 630 s timeout goes, per owner policy); `defer` and the page marker
file with its 15-minute staleness are replaced by page holds (I6); the assistant selection uses the shared binding table
instead of `intake.assistants` / `intake.assign`; G5 is in; background runs use the KB's 預設處理方式, so helpers run
through the new I7 (owner decision, replacing "Gateway only").

## 4. The Knowledge app (expected 1.0.7)

- **Manifest.** One intake rule:
  - sources: `telegram` (no `assistant`: the bots bound to Knowledge) and `web`;
  - kinds: `file`, `url` (with `fetch: true`) and `text`, with no extension, MIME or size narrowing beyond the host's
    8 MiB;
  - handler: `oep.knowledge.worker`;
  - one setting: `kb` (`kind: repository`, required).

  Add `data.read` and `data.write`, and an owner event 「知識庫待推送」. These permission changes show in the normal
  update preview.
- **設定 tab, section 「接收 Telegram 資料」.**
  - One bot selector: 「收件助理（Telegram bot）」 from `bots.list`, with 「不接收」 as an option (`bots.unbind`).
  - One target selector: 「放入知識庫」 (`intake.settings`).
  - A line: the chosen bot only receives (text becomes a note), so use a dedicated assistant and bot.
  - The settings stay in 設定 only; no stage tab gains a setting.
- **Intake job (`op: intake`).**
  - Writes the bytes to `out/files/` under the original name. A fetched link arrives as `<host>-<path>.html`; a failed
    fetch becomes a `.url` note. Text becomes `telegram-<date>-<n>.md`.
  - Returns `reply`, e.g. 「已收到《範例報價單.pdf》，10 秒內沒有新檔案就開始處理，放入「範例知識庫」。」.
  - Returns `next { key: "kb:<id>", quiet: 10, input: { op: "run", kind: "telegram" }, repo: { id, stage: [kb.json, skill/] }, outputs: ["$self"], label: "1 原始資料" }`.
- **Chain `kind: telegram` (`chain.py`).**
  - It reuses the existing steps: store the raw files from the staged outputs (convert … → place_raw, stage 1);
    generate … → place (stage 2); verify → index (stage 3); summary (stage 4); `ask` for each question (stage 5, only
    when `questions.json` has questions; a low score never fails the run). Each `next` carries the stage `label`.
  - The processor is the KB's 預設處理方式 from 設定 (staged `kb.json`), the same one the page uses. Gateway: the jobs call
    `models.generate` as today. A helper: the existing `helper-prepare` job returns `next { helpers: [one entry per
    part], input: { op: "place", … } }` (I7), and the placing job reads `helperRuns` as the page's run would hand them
    over.
  - The worker also writes `telegram/<kb>.json` in the app's data folder with the stage marks, file names, counts and
    error, so the page can draw the stage row after the run. Live state comes from `jobs.list`.
  - The last job returns the final `reply`. For a linked KB it also posts the owner event.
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
  - A failure shows the stage and reason, with 重試 (a normal page run of the remaining stages).

## 5. Answers to the six questions

1. **App-only or core?** Core, in OEP 1.0.67: the shared I1–I7 (§3). An intake job can already call the Gateway model.
   It cannot write a repository, chain jobs, run helpers, run long or wait for the slot.
2. **Targeting.** One target KB per bound bot, saved in 設定 「接收 Telegram 資料」 (I1).
   - Rejected: a Telegram command (`/kb 名稱`). It is more to learn and to type on a phone, captions would need
     parsing, and a mistyped name would need a refusal path.
   - Rejected: a per-receipt choice. It asks the same question for every file.
   - Replies are the receipt per item and one final message per run (I4):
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
4. **Unattended runs.** The KB's 預設處理方式: Gateway by default, or a helper through I7. Progress goes to the page (`jobs.list`, stage marks), not to Telegram: no
   chatter between the receipt and the end. Failures go to both. Handoff to push (linked KB only): 「待推送」 on stage 6,
   the page notice, the owner event and the final Telegram message with the page link.
5. **Concurrency.** See the shared rules in APP_INTAKE_AND_UNATTENDED_JOBS, "How a page in progress and a background run
   interact": the page's hold wins; a background run that started first disables the page's run buttons; bursts form one
   run per KB after 10 s of quiet; items during a run form the next run; `expectedHead` catches anything left over.
6. **Tests.** See §6.

## 6. Test plan

**Automated** (synthetic data only, never the real bot):
- **Core.** The shared I1–I7 tests (APP_INTAKE_AND_UNATTENDED_JOBS), on the fake Telegram HTTP server in
  `tests/e2e/plugins.test.ts` with a synthetic app: routing to bound bots only, `bi` not bindable, text to a text rule
  vs. to the conversation, a missing repository parks as `settings`; a follow-up stages the repository and `$self`;
  a job past 630 s on a fake clock; a burst of 5 items gives 1 run; a hold delays a run and ends on page close; restart
  behaviour; one final reply per conversation, no duplicates, the generic reply on a crash; a fetched link becomes a
  file and a failed fetch stays a link; I7 runs fake helpers in order and hands their outputs on, and a missing or
  signed-out helper ends the run with the reply and no fallback.
- **App.** Python tests on `fakecore`:
  - The `kind: telegram` chain: 3 synthetic files → raw commit, cards, index, questions answered by a fake Gateway;
    linked KB → 待推送, local KB → 已完成 with no 待推送.
  - A failure in stage 2 keeps the raw files and names the stage.
  - A text item becomes a `.md` file; a failed fetch becomes a `.url` note.
  - A KB set to a helper: `helper-prepare` returns `next.helpers`, and the placing job accepts the fake `helperRuns`.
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
9. Record the times and screenshots in the release's field-test notes.

## 7. Estimate (AI-agent time)

| Part | Time |
| --- | --- |
| Shared core I1–I7 with tests (APP_INTAKE_AND_UNATTENDED_JOBS) | 9 h |
| App worker chain (incl. the helper path through I7) | 2 h |
| App 設定, banner, holds, 待推送 / 已完成 | 1.5 h |
| App tests | 1 h |
| E2E | 1 h |

Total: **about 14.5 h of agent time** (core 9 h + app 5.5 h); helpers in the background added about 2 h. Core and app
run in parallel after the I3 and I7 contracts are fixed, about 8 h of wall clock. The 1.0.67 release total (with the pending field fixes, review and build) is in
DATA_APPLICATIONS §7.

## 8. Owner decisions (2026-12-18) and open questions

Decided (see `docs/DECISIONS.md`): background runs use the KB's 預設處理方式 (Gateway by default, or Claude Code, Codex
or another supported helper; this replaces the earlier "Gateway only"), and a missing or signed-out helper stops the
run with a plain reply and a page notice; plain text is stored as a raw note and
the bot is intake-only (`/` commands still reach it); links are fetched at intake; the quiet time is 10 s; a local KB
ends 已完成 with no push stage; nothing is pushed from the background.

Open: the Knowledge version number for this release (expected 1.0.7, after 1.0.5 and 1.0.6, which are in progress).
