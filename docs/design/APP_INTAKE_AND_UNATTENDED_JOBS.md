# Application intake and unattended jobs (design)

Design · 2026-12-18 · branch `t3/apps-intake-design` from `main` `6828c6d` · no product code.
This is the one place where the core interfaces shared by two designs are defined:
- [KNOWLEDGE_TELEGRAM_INTAKE](KNOWLEDGE_TELEGRAM_INTAKE.md): files, links and text sent to a bot become a background
  Knowledge run (it called these interfaces G1–G5);
- [DATA_APPLICATIONS](DATA_APPLICATIONS.md): records apps such as cards and visits, fed by their own bots (it called
  them B1–B5).

Both documents now point here and no longer define their own versions. Owner decisions of 2026-12-18 are recorded in
`docs/DECISIONS.md` (「Shared app intake and unattended jobs」).

Revision 2 (2026-12-18): adds I7, helper tasks without the page, replacing "Gateway only" for background runs.
Revision 3 (2026-12-18, after the Gemini review "Changes requested"): Telegram admission is decoupled from the app's job
slot; every time limit on the unattended path is listed and removed; the `next` contract is the one the Knowledge page
already uses (`ui/runs.js`); links use the HTML page reader; `key` merging only joins runs that have not started;
interrupted runs are retried instead of carried over; holds live on an app event stream, not on the page grant. The
review items and their resolutions are listed at the end (§ "Review of 2026-12-18").
Revision 4 (2026-12-18, after the Gemini re-check of `2a0f94d`): the owner removed every remaining time guard on these
paths (open question 4 is now a decision, I2); output handles survive early commits (I3); the run's processor is set by
core and persisted (I3, I7); see § "Re-check of 2026-12-18".

Policy for everything below: simplicity first; no new approval, permission or classification gate; no time or turn
limit on work or on the reads and start-up around it (owner decision 2026-12-18: the only owner-approved time limits in
OEP are the 2 s launcher force-exit and the 180 s Antigravity download stall guard); user content is never validated or
refused (a check may only park an item and ask, never drop it). Examples are synthetic.

## Shared core interfaces (OEP 1.0.67)

No interface names an application. The app id always comes from the page grant or the job, never from parameters.

### I1. App bots and intake routing

**Contract.**
- Core keeps one binding table, `app_bots(agent_id, plugin_id)` (new migration). A bot (an assistant with a chat bot)
  may be bound to several apps, and an app may have several bots.
- Page calls (calling app only):
  - `bots.list` → every assistant that has an enabled chat bot: `{ agent, name, bound }`.
  - `bots.bind { agent }` and `bots.unbind { agent }`.
  - `intake.settings { rule, settings? }` → reads, or with `settings` saves, the rule's persisted settings. Saved
    settings are the defaults of later receipts. Saving them **resumes** every receipt of that rule parked as
    `settings` (they run with the new values); `intake.settings` without `settings` also returns `parked: <count>` so
    the page can say 「有 2 筆資料等待設定」.
- Routing of a message to a bound bot (`telegram/router.ts`):
  - The bound-bot check runs **before** the `externalSource` check. Today `wantsIntake` returns false for any
    assistant whose model is an external helper (`router.ts:156`); a bot bound in `app_bots` is intake-eligible
    whatever its model source. Unbound helper assistants keep today's behaviour (`router.ts:255`).
  - A file, photo or link that matches the intake rules of the bot's bound apps runs the single best match without a
    question. Several equal matches keep today's choice buttons.
  - Plain text goes to an intake rule only when a bound app's rule accepts `kind: text`. Otherwise it goes to the bot's
    own conversation, where the bot uses the app's agent tools.
  - A message is a link (`kind: url`) only when the **whole trimmed text** is one `http(s)://` URL with no spaces;
    "see https://example.com/a for details" is text. (Today `webLink()` in `plugins/intake.ts:25` tests only the
    prefix.)
  - Messages that start with `/` always go to the bot's conversation.
- A setting may say `"kind": "repository"`. If its value no longer names one of the app's own repositories (for
  example the knowledge base was deleted), the receipt parks as `settings`, the reply asks the person to choose again in
  the app page, and it resumes when the setting is saved (above). Nothing is lost.

**Manifest.**
- An intake source `{ "type": "telegram" }` with no `assistant` means "the bots bound to this app". The old pinned form
  `{ "type": "telegram", "assistant": "<id>" }` keeps working for existing packages.
- `match.kinds` may include `text`. Rule `settings[]` may use `"kind": "repository"` and `"kind": "processor"` (a
  helper id or `gateway`; see I7).

**Security.**
- Who may reach a bot is unchanged: the existing account binding and allowlist. Binding only decides which app gets
  what an already-allowed bot receives.
- The legacy `bi` assistant cannot be bound (it stays with the frozen inbox).
- Binding is owner-only, done in the app page or (1.0.68) by `bots.create`; no new gate.
- Binding `main` is allowed but not recommended: every matching file sent to the main chat would go to the app.

**Used by.** Knowledge Telegram: 設定 「接收 Telegram 資料」 picks the bot with `bots.bind` and saves the knowledge base
and its processor with `intake.settings`; its rule accepts text, so the bound bot becomes intake-only. Data apps: the
cards bot routes photos to the cards rule; the visits bot has no intake rule, so its text stays a conversation that
writes through tools. In 1.0.68, `bots.create { template }` (data-apps A6) creates a bot and binds it through this
same table.

### I2. Admission and unattended jobs

**Admission is separate from work.** Today a Telegram intake runs inside the Telegram work item: the dispatcher gives it
a 120 s budget (`telegram/poller.ts:7` `workDeadline`, `dispatch.ts:64` `AbortSignal.timeout`), and the item holds the
conversation's `serialKey` (`dispatch.ts:175`) until the worker returns, so a long job also blocks the next message of
the same chat. In 1.0.67:
1. `intake.submit` only **admits**: it matches the rules, reads the bytes (file download or I5 fetch), stores the
   record in `plugin_intakes`, inserts a durable row in `plugin_jobs` (state `queued`) and returns at once.
2. The Telegram work item completes with the **admission receipt** written by core, e.g.
   「已收到《範例報價單.pdf》，交給「知識庫」處理。」. Choice buttons and `settings` parking also happen here, before any job
   exists. The 120 s budget and the serial key now cover only these seconds. A choice button press
   (`intake.ts` `choose()`, lines 237-247, which today calls `run()` inline) also only admits: it stores the choice and
   inserts the queued `plugin_jobs` row; it never runs the worker inside the Telegram item.
   - **Re-match after the read** (`intake.ts:180`, `matchesInput(rule, input, …)`): for a link fetched by I5 the item
     is now a file, so the re-match is done against the item **as sent** (`kind: url`), not as stored. A rule whose
     `match.kinds` omits `file` or sets `extensions` therefore never rejects a fetched page. The only effect of the
     re-match is narrowing the candidate tier; it never refuses an item that matched before the read (no candidate left
     parks the item as `choice` with the original tier).
3. Core's job runner (not the Telegram dispatcher) starts queued jobs when the app's slot is free. Every later message
   (the job's own `reply`, the final run reply, failures) goes out through the durable outbound spool
   (`inbox.enqueueOutbound`) with an effect key (I4).

**Contract.**
- An unattended job is a worker job that core starts without a page: an intake job, a follow-up from I3, a retry (I6),
  or (1.0.68) a schedule tick.
- Input: `{ trigger: { kind: "intake" | "stage" | "schedule", run, key? }, settings, …the job's own input }`.
- It has an `out/` folder (handle `$self`, as in the page chain).
- It may use every worker call that its permissions allow: `models.generate` (Gateway), `documents.ocr`,
  `data.read`/`data.write`, `repo.read`/`repo.apply` when staged (I3), and from 1.0.68 `records.*` and
  `network.request`.
- Helper tasks (Claude Code, Codex or any helper the app supports) run through I7, the same way the page runs them.
- **No busy parking.** If the app's single job slot is taken, the queued job waits for it (the way agent tools wait on
  `slotChanged`) instead of parking as `worker-busy`.
- **Restart.** A job that was running when OEP stopped is marked `interrupted`. Its run gets the generic failure reply
  (I4) and is retryable from `jobs.list` / the page (I6). Items that were only admitted (app disabled, not yet started)
  stay `queued` and start on enable.

**No time limit.** The host adds no total time, stall or turn limit to an unattended job, an I7 helper run, the page's
`helpers.run`, a worker start, or the reads at admission (owner decision 2026-12-18, which closes former open
question 4). A job ends when the worker returns, fails, is cancelled (I6 `jobs.cancel`, the page, or Telegram) or OEP
shuts down. Every limit on that path today, and what 1.0.67 (1.0.68 for `network.request`) does with it:

| Where | Limit today | 1.0.67 |
| --- | --- | --- |
| `plugins/intake.ts:196` | 630 s abort of an intake run | Removed: the run moves to the job runner |
| `telegram/poller.ts:7`, `dispatch.ts:64` | 120 s work budget of a Telegram item (`expiresAt`), for every non-chat item: plugin intake, knowledge `/ask`, BI intake, Workflows, and the wait before a message starts | Removed (owner 2026-12-18): `workDeadline`, `expiresAt` and the `budget` signal go; an item ends when its work returns, fails, is cancelled, or the binding changes (see below) |
| `dispatch.ts:175` `serialKey` | chat blocked until the worker returns | Released at admission |
| `plugins/runtime.ts:481` `worker.timeoutMs` | abort after the manifest timeout | Not armed for unattended jobs (`trigger` set); page jobs keep it. From 1.0.68 (DATA_APPLICATIONS C3, A11) also not armed for agent tool jobs and for page jobs of apps that declare `connections` |
| `plugins/package.ts:325-327` | manifest `timeoutMs` default 120 s, max 600 s | Unchanged for page jobs; ignored for unattended jobs and, from 1.0.68, for tool jobs and page jobs of apps with `connections` |
| `plugins/python.ts:266` → `scripts/windows/plugin-job.py:362,417` `OEP_PLUGIN_TIMEOUT` | wrapper kills the process | Unattended jobs pass `OEP_PLUGIN_TIMEOUT=0`; the wrapper treats 0 as "no limit" (owner death and the stop file still end it). From 1.0.68 the same for tool jobs and page jobs of apps with `connections` |
| `runs/external-delegations.ts:36,297,304-309` `appHelperTimeoutMs` | 600 s per helper run (its one caller is `helperRun`, `runtime.ts:1363`, used by the page's `helpers.run` and by I7) | Removed for every helper run, I7 and the page's `helpers.run` alike. `appHelperRun` arms no timer at all: the constant, the `appHelperTimeoutMs` option (`:27`) and the `options.appHelperTimeoutMs ?? appHelperTimeoutMs` fallback (`:304`) are deleted, so there is no `timeoutMs: undefined` that could fall back through `??`. The run's only bound is its caller's `signal`. The `timeout` failure code stays in the type for old receipts but is no longer produced |
| `plugins/runtime.ts:177,470,509` `startTimeoutMs` 30 s | worker must report ready within 30 s of launch (and of staging) | Removed for every job: neither timer is armed; `pluginStartTimeoutMs` (`main.ts:792`) goes |
| `plugins/intake.ts:175` `AbortSignal.timeout(30_000)` | 30 s to read a Telegram file at admission | Removed: the read runs under the admission signal and the intake service's stop signal only |
| `packages/knowledge/src/bi/link-intake.ts:71` `AbortSignal.timeout(8000)` | 8 s for the link reader (I5) | Removed for I5 reads (an option `deadline: false` of `readApprovedPage`, so the frozen legacy BI callers keep theirs) |
| `plugins/network.ts:39` `AbortSignal.timeout(15_000)` | 15 s total per `network.request` | 1.0.68 (DATA_APPLICATIONS C3): removed; no total timeout and no stall guard |

**Consequence, accepted by the owner.** A read or start that hangs (a Telegram download that never finishes, a site that
never answers, a sandbox that never reports ready, a helper that never returns) holds the app's single job slot, and
the queue behind it waits, until someone cancels it or OEP shuts down. Nothing times out by itself.

**Cancel reaches every wait.** Because cancel is the only way out, each of these waits takes an `AbortSignal` that
cancel aborts, and tests prove it (below):
- worker start and staging: the job's `controller` (already aborted by `jobs.cancel` and by the grant's `stop`,
  `runtime.ts:222,233,242`); `stageJob` already receives `signal`;
- I7 and page helper runs: `appHelperRun(…, signal)` with the run's signal (I6 `jobs.cancel`) or the page call's signal;
- admission reads (Telegram file, I5 link): the admission signal, which is aborted by the Telegram item's cancel and by
  intake shutdown (`this.stop`); the page's 取消 on a web-page intake aborts the same signal;
- `network.request` (1.0.68): the calling job's signal.
`jobs.cancel` on a run in admission (no job yet) aborts the admission signal; on a queued run it removes the row; on a
running run it aborts the job's controller, which ends whichever wait it is in.

**Telegram 120 s item budget: removed (owner, 2026-12-18).** The dispatcher's item budget (`telegram/poller.ts:7`
`workDeadline`, `dispatch.ts:64` `budget`) goes for every Telegram item, not only intake: admission reads (Telegram
file, I5 link), knowledge `/ask`, BI intake, Workflows, and the time a message waits behind a running turn in the same
conversation. The expiry today also drops messages whose binding changed while they waited; that protection stays
without a clock, because `connection()` (`dispatch.ts:25-27`) already refuses an item whose `bindingRevision` or agent
no longer matches the live account, and the serial key includes the binding revision (`dispatch.ts:175`). A hung
Telegram item is ended by the person (the existing 停止 / cancel command, which aborts the item's signal) or by OEP
shutdown; tests prove both, and that no item ends by itself on a fake clock. The "expired" reply text is no longer
produced. This changes existing behaviour outside the app work (DECISIONS 2026-12-01 Telegram chat-turn entry, which
kept the deadline for non-chat work), so it is listed in the 1.0.67 release notes.

**Manifest.** Nothing new. The app's existing worker, permissions and intake rules apply.

**Security.** Same scope as any worker job: own app data, own repositories when staged, no network beyond the app's
declared permissions, helpers only through I7, no repository push (push is not a worker call).

**Used by.** Both designs: Knowledge's intake and stage jobs; the cards worker; from 1.0.69 the schedules of the
development board and website apps, which stay in 1.0.69 and use the schedules (C1) that ship in 1.0.68.

### I3. Chained jobs and a durable queue

**Contract.** A job result may carry `next`. It is **exactly the shape the Knowledge page follows today**
(`plugins/knowledge/payload/ui/runs.js:39-69`, produced by `kbapp/chain.py:124-140` and `kbapp/bench.py:741-750`), so
the worker keeps one code path for page and background runs:

```
next {
  input,                     // the next job's input
  picks?,                    // true: stage the run's picks again (none in an unattended run)
  stage?: [paths],           // repository paths to stage for the next job
  outputs?: [handles],       // replaces the run's carried outputs; omitted = keep them
  helpers?: [{ label, prompt?, inputs: [{ output: "$self" | handle, path? } | { repo: path }] }],
  helperPrompt?,             // one prompt for every helper task without its own (keeps the result under 256 KiB)
  counts?, label?,           // progress for the page (I6)
  // unattended only:
  repo?: id,                 // the repository to stage; allowed only when the run has none yet (the intake job)
  key?, quiet?               // see "Queue" below
}
```

How core follows it, step for step as `runs.js` does:
1. `outputs = next.outputs ?? outputs`; then this job's own `out/` handle is appended (`$self`).
2. For each `helpers[i]` (I7), in order: inputs are built as `helperInputs()` builds them (`$self` = this job's
   handle; `{ repo: path }` = a path of the run's repository), the prompt is `task.prompt ?? next.helperPrompt`, the
   helper is the run's processor, and the helper's output handle is appended to `outputs`. No extra `helperRuns` field:
   the next job finds helper outputs as staged handles, as `chain.py:_marked()` already does.
3. The next job is launched with `{ input: next.input, picks: [], outputs, repo: { id, stage: next.stage ?? [] } }`.
   The repository id is fixed for the run: the run's `repo` (from the intake job's `next.repo`, checked as `jobs.start`
   checks it: own repository only).
4. The processor is put in the first job's input as `input.processor` (as `runs.js:40` does). For background runs it
   comes from the rule's persisted `processor` setting (I1), because the page's choice lives in its per-computer
   `viewer.json` (`ui/state.js:50-63`), which background workers cannot read; `kb.json` holds no processor
   (`kbapp/kbmeta.py:43`). Concretely: when core creates a queued run from an intake job's `next`, it resolves the
   rule's `processor` setting (saved value, else the setting's default, else `gateway`) and **persists it on the run's
   `plugin_jobs` row** (`processor` column). On the run's first job whose `input.op` is `"run"`, core sets
   `input.processor` to that value if `next.input` does not already carry one; later jobs of the run keep what the
   chain passes on. Without this, `chain.py:148` (`request.get("processor") or "gateway"`) would silently fall back to
   Gateway for a run whose owner chose a helper. I7 reads the helper from the row, not from the job input, so a retry
   (I6) uses the same processor.
5. The run ends at a result with `summary`, or with neither `next` nor `summary`, or at a failure. A top-level `reply`
   of the last result is the run's final reply (I4).

**Queue.** `plugin_jobs` (new table, beside `plugin_intakes`) holds one row per run: state, key, the pending `next`
spec, carried output handles, source conversations and timestamps.
- `key` and `quiet` apply only when a result **creates a new run**: an intake job (or a schedule tick) whose `next`
  carries a `key`. If a run with that key is `queued` and has not started, the new work **joins** it: outputs are
  combined, the newer `input` wins, and the source conversations are combined (for I4). Otherwise a new queued run is
  created.
- A `next` returned by a job **inside** a run always continues that same run. Its `key` and `quiet` are ignored, and it
  never merges into a waiting run with the same key.
- A queued run starts when nothing has joined it for `quiet` seconds (default 0) **and** no hold (I6) is set on its key
  **and** the app's slot is free.
- A run that is already running never takes new items; they form the next run.
- Queued runs survive a restart.
- `JobOutputs.prune()` (`plugins/job-staging.ts:85-96`, 7-day sweep at start) skips every handle referenced by a
  `plugin_jobs` row that is queued, running, interrupted or failed (retryable). Those handles are released when the run
  succeeds, is cancelled or is dismissed in the page.
- **Commits do not release a run's outputs.** Today `repo.apply` releases the job's staged outputs when it commits
  (`runtime.ts:1506-1510`, `dashboard.outputs?.release(grant.id, job.stagedOutputs)`). That breaks the Knowledge
  `kind: telegram` chain, which commits stage 1 early and then stages the same outputs for stages 2–5, and it breaks
  `jobs.retry` after a later stage fails: `stageJob` then fails on a released handle (`job-staging.ts:64`,
  `runtime-forbidden`). For a job that belongs to a `plugin_jobs` run, `repo.apply` therefore **does not release** any
  output handle. Core releases a run's handles only when `next.outputs` replaces them (the replaced handles that are no
  longer carried) or when the run ends as `succeeded`, `cancelled` or dismissed (`jobs.dismiss`). Page jobs keep
  today's release on commit.

**Frame.** The `next` spec comes from one worker result, so it already fits the 256 KiB frame; core stores it in the
run's row as received and adds only handles.

**Manifest.** Nothing new.

**Security.** A worker can only chain to its own worker, its own repositories and this run's outputs. Core never adds
another app's data.

**Used by.** Knowledge Telegram: the intake job returns `next { key: "kb:<id>", quiet: 10, repo: <id>, stage: [kb.json,
skill/], input: { op: "run", kind: "telegram" } }` and the chain runs stages 1–5. Data apps do not chain in 1.0.68
(the cards worker is one job), but the template shows it.

### I4. Replies to the source conversation

**Contract.**
- Admission: core sends the admission receipt (I2) as the Telegram item's own reply.
- A job result may carry `reply`: plain text, or `{ "zh-TW": …, "en": … }` (core picks the OEP language). An intake
  job's `reply` is sent as a second message for that item (the cards app uses it); a job that returns none sends none
  (Knowledge's intake job sends none; the run's final reply covers it).
- The last job's `reply` of a run goes once to every conversation whose items are in the run, with the workbench link
  added by core.
- If core itself ends a run (crash, interrupted, helper missing), it sends 「處理未完成，請開啟應用程式頁查看。」 or the I7 text.
- Text over Telegram's limit is cut, not refused. A web-page source shows the reply in the page's receipt list.

**Delivery.** All replies after admission go through the outbound spool with one effect-key scheme:
`plugin-intake:<intake>:receipt`, `plugin-intake:<intake>:reply`, `plugin-run:<run>:final:<conversation>`. This
replaces the two schemes of today (the inbound `update-<row>` key used by `dispatch.ts` `finish`, and
`'plugin-intake:' + id + ':' + state` in `telegram/service.ts:183-189`), so a resumed or retried receipt is never sent
twice. The text sent is stored on the `plugin_intakes` row (`reply`) so the page and a retry show the same words. A
burst of items from one conversation in one run gets **one** final message (deduplicated per conversation per run).

**Manifest.** Nothing new.

**Security.** A reply can only go to the conversations the run's items came from. There is no address parameter, so a
worker cannot message anyone else.

**Used by.** Knowledge: the admission receipt per item and one final message per run. Cards: 「已建立 範例人物（範例科技）·
可在名片頁修改或撤銷」.

### I5. Links fetched at intake

**Contract.**
- A rule whose `match` says `"fetch": true` gets each link that an owner sent (Telegram from a bound bot, or the app
  page) as a file. Core reads it at admission with `readApprovedPage` (`packages/knowledge/src/bi/link-intake.ts:52`:
  HTML and XHTML up to 2 MiB, text up to 500 KB), not `readApprovedLink` (plain text and Markdown only, 100 KB). The
  owner-sent link's own origin is passed as the approved set, because the reader's inner `approvedLink` call does not
  get `ownerSelected`. The page becomes the item's file (`<host>-<path>.html`), with the original URL in `input.url`.
- **Nothing is refused.** Today `intake.ts:169-171` throws `runtime-forbidden` when `approvedLink` rejects a URL
  (`http:`, a port, an IP address, credentials). In 1.0.67 that rejection, and any read failure (status, type, size,
  time), admits the item as the link text with `input.fetch: "failed"` and the reason; the worker keeps it as a `.url`
  note.
- **No read deadline.** The reader's 8 s deadline (`link-intake.ts:71`) is not armed for I5 reads (owner decision,
  I2); the read ends with the page, a failure, or the admission signal (cancel, shutdown).

**Manifest.** `match.fetch: true` on a rule whose kinds include `url`.

**Security.** Unchanged reader rules: HTTPS only, IPv4 pinned to a public address (`pinIpv4(…, false)`), no
redirects, no cookies or credentials, bounded body. Links that fail these rules are not fetched; they are stored as
text. No worker network permission is needed or granted.

**Used by.** Knowledge Telegram (a link becomes a raw file). The data apps do not use it in 1.0.68.

### I6. Job list, cancel, retry and holds

**App event stream.** Each open app page holds one server-sent event stream to core at
`/api/applications/<app>/runtime/events` (opened by the bridge, not by app code). This is the existing route family:
today the bridge opens `/api/applications/<app>/runtime/events/<job>` per job (`apps/web/src/plugins.js:131,167`,
served by `plugins/http.ts:221`); the app stream is the same route without a job id. It carries `jobs.changed` (1.0.67) and `records.changed` (1.0.68) to the page's
existing `on()`, and it is what keeps holds alive. From 1.0.68 (DATA_APPLICATIONS A11) `jobs.changed` is also sent
whenever **any** job in the app's main slot ends, including agent tool jobs of apps with connections, which carry no
run row; the event then has no arguments or results, only that the slot is free, so a page answered `runtime-busy`
retries.

**Contract.** Page calls (calling app only):
- `jobs.list { since? }` → queued, running, interrupted, failed and recent succeeded runs:
  `{ run, key, trigger, state, label, counts, items, startedAt, endedAt, reply, code? }`.
- `jobs.cancel { run }` ends a queued or running run (the worker is stopped as on shutdown). Core checks that the run's
  `plugin_id` is the caller's app.
- `jobs.retry { run }` restarts an interrupted or failed run from the `next` spec of the job that did not finish, with
  its carried outputs. `jobs.dismiss { run }` drops a failed run and releases its outputs.
- `jobs.hold { key }` / `jobs.release { key }`: while a hold is set, queued runs with that key do not start. A hold is
  stored as `(plugin_id, key, stream)`. It ends on `jobs.release`, or when its event stream disconnects and is not
  re-established within 30 s (heartbeat every 10 s). It is **not** tied to the page grant, whose 30-minute sliding
  expiry (`runtime.ts:240-258, 317-326`) would keep a closed page's hold alive.

**Manifest.** Nothing new.

**Security.** Own app only. Holds only delay; they never drop a run.

**Used by.** Knowledge: the page holds `kb:<id>` during 執行此階段 or 全部自動執行, disables its run buttons while
`jobs.list` shows a run for that key, and offers 重試 for a failed or interrupted run. Data apps: the 變更紀錄 tab can show
background runs; the records store's person-wins rule and undo handle concurrent writes, so they set no hold.

### I7. Helper tasks without the page

**Contract.**
- Today the page runs helper tasks: a worker job returns `next.helpers`, the page calls `helpers.run` once per task,
  and the helpers' output handles are carried to the next job (`runs.js:57-66`). I7 is core doing the same in an
  unattended run (I3 step 2), through the same host path (`helperRun` → `appHelperRun`), one task after another.
- The helper is the run's processor, as persisted on its `plugin_jobs` row (I3 step 4; the same value core put in
  `input.processor`). A `next.helpers` on a run whose processor is `gateway` ends the run `run-invalid`, as
  `runs.js:61` does.
- A task that fails ends the run with its code, as a failing `helpers.run` ends the page's run today. The app's
  existing 重試 path handles it.
- **Readiness.** Before the first task, core asks for the helper's readiness:
  - `checking` (a probe is queued or running): core **awaits that probe** and uses its result, instead of failing
    (today `helperReadiness` returns `checking` and `helperRun` maps it to `helper-failed`,
    `external-delegations.ts:267-281`, `runtime.ts:1366-1368`).
  - `disabled`, a deleted assistant, or `missing`: `helper-missing`, with the text 「找不到或已停用 Codex 助理」.
  - `signed-out`: `helper-signed-out`.
  - The same mapping is applied to the page's `helpers.run`, so both paths show the same codes.
- **Missing or signed out.** Core stops the whole run at once: the run ends `failed` with that code in `jobs.list`
  (the page shows a notice and 重試), and core sends a plain reply to the run's conversations, for example
  「無法使用 Claude Code（未登入），處理已停止。請在 OEP 登入後，到應用程式頁重試。」. Core never falls back to another processor
  and never keeps the run waiting for a sign-in. Items that arrive later start a new run as usual.
- No time or turn limit (I2 table). `jobs.cancel` aborts the running task through `appHelperRun`'s `signal`.

**Manifest.** Nothing new: an app that may call `helpers.run` from its page may ask for helpers in `next`.

**Security.** The same sandbox and credentials model as page-driven helper runs: the helper runs under the person's own
signed-in helper account, in a run folder that holds only a copy of the staged inputs; it gets no repository, no app
data and no OEP credentials; its files come back as a new output handle. No new approval gate; using a helper is the
person's own processor choice in the app's settings.

**Used by.** Knowledge Telegram: a KB whose background processor is Claude Code or Codex runs 2 擷取卡片 (and 5 測試, when its
answers use a helper) through I7. The data apps do not use it in 1.0.68.

### Core tests added in revision 4

- **No timeout fires** (fake clock advanced by 24 h, fake transports that never answer): a worker that never reports
  ready, a staged worker that never reports ready, a Telegram file read, an I5 link read, an I7 helper run, a page
  `helpers.run`, and (1.0.68) a `network.request` all stay pending; no `timed-out` or `timeout` code and no aborted
  state appears. `appHelperRun` is called with no timeout option at all.
- **Cancel aborts each wait**: for each of the same seven waits, `jobs.cancel` (or the page's 取消, or the Telegram
  item's cancel for admission reads) aborts the wait within one tick, the run ends `cancelled`, the slot is free and the
  next queued run starts.
- **Outputs survive an early commit**: a run commits in its first job, a later job fails, and `jobs.retry` stages the
  same handles successfully; the handles are released only after the run succeeds, is cancelled or dismissed, or when
  `next.outputs` replaces them. A page job still releases on commit.
- **Processor**: a rule saved with a helper processor gives `input.processor` on the first `op: "run"` job and the
  `plugin_jobs` row; a `next.input` that carries its own `processor` is not overwritten; `jobs.retry` uses the row's
  value.
- **Choice and re-match**: pressing a choice button only queues a job (the Telegram item completes at once); a fetched
  link reaches a rule whose `match.kinds` is `[url]` with `fetch: true` and no `file`.

### SDK preview host (1.0.67)

`apps/app-sdk/preview/host.js` gains stubs for `bots.list/bind/unbind`, `intake.settings`, `jobs.list/cancel/retry/
dismiss/hold/release` and a fake `jobs.changed` event, so a page that uses them works in `oep-app preview`.

### How a page in progress and a background run interact

1. The app's single job slot means a page job and a background job never run at the same moment (existing).
2. Page first: while the page holds a key (I6), the background run for it waits in the queue; it starts `quiet`
   seconds after the hold ends.
3. Background first: the page sees the run in `jobs.list`, shows its progress (`label`, `counts`) and disables the run
   buttons for that key until it ends.
4. `expectedHead` on `repo.apply` stays the last guard; a page that sees `repo-changed` reloads.
5. Records apps (1.0.68): every write is a revision, person-edited fields are never overwritten by background writes,
   and every batch can be undone.

## Later interfaces (not in 1.0.67)

- **1.0.68 · Agent hand-off to intake.** Generic agent tool `oep_app_submit { app, attachment, rule? }`: an agent with
  write access to the app hands a conversation attachment to that app's intake (I2 admission), with I4 replies to that
  conversation. See DATA_APPLICATIONS A8 for how attachments reach it from Telegram and web chat. Because this core tool
  is `oep_app_submit`, `app` joins OEP's reserved tool prefixes in both checks (`plugins/package.ts:425` and
  `opencode/permissions.ts:59-61`, which today differ: the packer reserves `custom|knowledge|help|file|web|browser|build|
  capability`, the broker only `custom|knowledge|help`; both get `app`). No installed app uses an `oep_app_*` name.
- **1.0.68 · Bot templates.** `components.botTemplates[]` and `bots.create { template }` create a Gateway assistant with
  the app's Skill and bind it in `app_bots` (I1).
- **1.0.68 (moved from 1.0.69 on 2026-12-18, DATA_APPLICATIONS revision 4) · Schedules** start I2 jobs with `trigger.kind: "schedule"`; **connections** add `network.request` with token
  injection. See DATA_APPLICATIONS §1.

## Conflicts between the two proposals, resolved

| Topic | Telegram design | Data-apps design | Resolution |
| --- | --- | --- | --- |
| Choosing the bot | G1: `intake.assistants` / `intake.assign` in the app page | B1 + A6: route to bots bound in `app_bots`; bot templates | One binding table in 1.0.67 (I1) with `bots.list/bind/unbind`; rule settings via `intake.settings`. Templates (`bots.create`) come in 1.0.68 on the same table. One bot may bind to several apps. |
| Plain text | Stored as a raw note; bot becomes intake-only | Goes to the bot's conversation | Per rule: text goes to an intake rule only if a bound app's rule accepts `text`; otherwise to the conversation. `/` commands always reach the bot. |
| Time limit | Keep each job's timeout; 630 s starts at job start | No time limit; remove 630 s | No time limit (owner policy); every limit on the path is listed in I2. Cancel and shutdown end a job. |
| Helpers | Not offered | `helpers.run` offered | Offered through I7: the rule's processor setting, Gateway by default; same sandbox as the page; a missing or signed-out helper stops the run with a reply, no fallback. As `next.helpers`, the shape the page already follows. |
| Chaining | Result `next` followed by core | `jobs.enqueue` call | Result `next` only (I3), in the page's `runs.js` shape. `jobs.enqueue` is dropped. |
| Queue | Durable queue, key, merge, 10 s quiet, `defer` | None (enqueue starts at once) | Durable queue with `key` and `quiet` for new runs only (I3); Knowledge uses 10 s. `defer` is replaced by holds (I6). |
| Repo access | Staged by `next.repo`, own repos only | Every worker call incl. `repo.*` | Staged by `next.repo` / `next.stage` with the `jobs.start` check (I3); no push from workers. |
| Reply | Result `notice`, final message to all conversations, effect keys | `intake.reply { text }` call | Admission receipt by core plus result field `reply` (I4), sent through the spool with one effect-key scheme. |
| URL | G5 `match.fetch` at admission | Not covered | I5 with the HTML page reader; failure stores the link text. |
| Progress | App file `telegram/<kb>.json` | `jobs.list` | `jobs.list` + `jobs.changed` for state and label (I6); an app may still keep its own detail file (Knowledge keeps stage marks). |
| Page vs background | Page marker file, 15 min stale, `defer` | Not covered | Holds on the app event stream (I6), plus the rules above. |
| Agent hand-off | — | B5 `oep_app_submit` | Kept, but in 1.0.68 with the data framework. |

## Estimate for the shared core (AI-agent time)

| Part | Time |
| --- | --- |
| I1 binding table, routing (bound bot before `externalSource`, whole-text links), `bots.*`, `intake.settings` with resume | 1.5 h |
| I2 admission split from work, `plugin_jobs`, job runner with slot wait, restart | 2.5 h |
| Time limits removed (runtime, wrapper `OEP_PLUGIN_TIMEOUT=0`, all helper runs, worker start, admission reads), cancel wired into each wait, with fake-clock and cancel tests | 1.5 h |
| I3 `next` in the `runs.js` shape, queue with key/quiet for new runs only, prune guard | 2 h |
| I4 admission receipt, spool replies, one effect-key scheme, stored reply, per-conversation dedupe | 1 h |
| I5 `readApprovedPage`, failed fetch admitted as text | 0.5 h |
| I6 app event stream, `jobs.list/cancel/retry/dismiss`, holds with heartbeat | 1.5 h |
| I7 helper tasks in core, readiness (await `checking`, `helper-missing` mapping) | 1.5 h |
| SDK preview host stubs | 0.5 h |
| Core tests (fake Telegram transport, fake clock, synthetic app, fake helpers) | 2 h |
| **Total** | **14.5 h** |

Revision 4 adds 0.5 h (the wider guard removal and the cancel tests); the output-release, processor, choice and
re-match changes fit inside the I2 and I3 lines.

Release totals are in [DATA_APPLICATIONS §7](DATA_APPLICATIONS.md#7-estimate-ai-agent-time-no-human-buffers) and
[KNOWLEDGE_TELEGRAM_INTAKE §7](KNOWLEDGE_TELEGRAM_INTAKE.md#7-estimate-ai-agent-time).

## Review of 2026-12-18 (Gemini, "Changes requested")

Each claim was checked against the code at `99e2434` before the design changed.

| # | Review item | Checked | Resolution |
| --- | --- | --- | --- |
| 1 | Removing 630 s is not enough; Telegram 120 s, serial key, worker, wrapper and helper timeouts also bound the run | Confirmed; in fact the 120 s Telegram budget ends an intake run long before 630 s | I2: admission split from work; table of every limit and what happens to it |
| 2 | I7/`next` must match the Knowledge page chain; processor is in `viewer.json` | Confirmed (`runs.js`, `chain.py`, `bench.py`, `state.js`, `kbmeta.py`) | I3 adopts the `runs.js` shape; I7 adds no `helperRuns`; processor saved as a rule setting |
| 3 | Use `readApprovedPage`; do not throw for http/port/IP; whole-text URL only | Confirmed; also found that the reader's inner `approvedLink` call ignores `ownerSelected` | I5 and I1 |
| 4 | Connections vs `network.ts` | Confirmed (no port, public IPv4 only, no redirects, 512 KiB cap, frame limit only with `outboundHosts`) | DATA_APPLICATIONS C2/C3 |
| 5 | Key merge only for new runs; no carry-over; prune must spare queued handles | Confirmed (`job-staging.ts:85-96`) | I3 queue rules, I2 restart, I6 retry |
| 6 | Holds must not use the grant lifecycle | Confirmed (sliding 30 min) | I6 event stream and heartbeat; `jobs.cancel` checks `plugin_id` |
| 7 | Routing order, parked settings, effect keys | Partly: `handle()` already tries intake before the `externalSource` branch, but `wantsIntake()` itself excludes external-source assistants, so the effect is as reported | I1, I4 |
| 8 | Helper readiness `checking` and disabled helper | Confirmed (`runtime.ts:1366-1368`; the review's line numbers were off) | I7 readiness |
| 9 | Data framework items | Confirmed | DATA_APPLICATIONS A1–A9 |
| Nits | Tool-name shadowing, `samePermissions`, preview stubs, `runIntake` staging | Confirmed (`runtime.ts:563-570`, `registry.ts:37-41`, `runtime.ts:715`) | DATA_APPLICATIONS A4/C2, SDK preview host above; `runIntake` is replaced by the job runner, which always passes staging `{ picks: [], outputs: [...] }` |

## Re-check of 2026-12-18 (Gemini, approved `2a0f94d` with fixes)

Each item was checked against the code before the design changed.

| # | Item | Checked | Resolution |
| --- | --- | --- | --- |
| A | Owner: remove every remaining time guard | Confirmed in code: `runtime.ts:177,470,509` (30 s start), `intake.ts:175` (30 s read), `link-intake.ts:71` (8 s), `network.ts:39` (15 s), `external-delegations.ts:36,304` (600 s) | I2 table and cancel wiring; I5; open question 4 closed; DATA_APPLICATIONS C3; tests above. The Telegram 120 s item budget is not on the list and is flagged (I2) |
| B | `repo.apply` releases outputs on commit | Confirmed (`runtime.ts:1506-1510`, `job-staging.ts:64`) | I3: no release inside a `plugin_jobs` run |
| C | Processor missing falls back to Gateway | Confirmed (`chain.py:148`) | I3 step 4, I7: core sets `input.processor`, persists it on the row |
| D | Secret redaction misses embedded encodings | Confirmed (`runtime.ts:674-683` only decodes a value that is wholly base64) | DATA_APPLICATIONS C3 |
| E1 | Broker also marks app tools read-only | Confirmed (`opencode/broker-mcp.ts:99-101`, `annotations: readOnly`) | DATA_APPLICATIONS A4 |
| E2 | Reserve `app` prefix; grandfather `oep_kb_*` | Confirmed (`package.ts:425`, `permissions.ts:59-61`; Knowledge's manifest uses `oep_kb_find`, `oep_kb_list`, …) | Later interfaces above; DATA_APPLICATIONS A4 |
| E3 | `choose()` runs inline; re-match may reject a fetched URL | Confirmed (`intake.ts:167-182, 237-247`) | I2 step 2 |
| E4 | `timeoutMs: undefined` falls back via `??` | Confirmed (`external-delegations.ts:304`) | I2 table: no timer and no option at all |
| E5 | Event path; `origins` for multi-URL connections | Confirmed (`plugins.js:131,167`; the route is `plugins/http.ts:221`, not the top-level `http.ts`) | I6; DATA_APPLICATIONS C2 |
| E6 | Main-chat line in `router.ts` | Confirmed: `chatMessage` for `main` is line 260 | DATA_APPLICATIONS A8 |

## Open questions

Answered later on 2026-12-18 (see DATA_APPLICATIONS §5 and §8): Confluence is self-hosted Server/Data Center with a
personal access token; the website app collects product information only, daily, from addresses the person enters.

1. **Where tokens live** (owner, confirm): the version plan puts "connections with token injection" in 1.0.69 (moved to 1.0.68 on 2026-12-18 with 公司 AI 助理), read here
   as app connections (also listed read-only on the 連接器 page), not core connectors.
2. **Retiring 業務訪談** (owner, confirm): the design removes the built-in template from the new-assistant list in 1.0.68
   and leaves assistants already made from it, and their notes, untouched.
3. **Knowledge version** (release owner): Knowledge 1.0.5 and 1.0.6 are in progress, so Telegram intake ships as the
   next free number, expected 1.0.7.
4. ~~Remaining time guards~~ **Decided 2026-12-18 (owner): remove them all.** The 30 s worker start guard, the 30 s
   Telegram file read, the 8 s link read, the (1.0.68) 15 s `network.request` guard (no total timeout and no stall
   guard) and the page's 600 s `helpers.run` cap all go. A hung read or start holds the app's job slot until someone
   cancels it; cancel and shutdown are the way out, and each wait takes the cancel signal (I2).
5. ~~Telegram 120 s item budget~~ **Decided 2026-12-18 (owner): removed for every Telegram item** (I2). Binding
   changes are still caught by the binding-revision check, not by a clock.
