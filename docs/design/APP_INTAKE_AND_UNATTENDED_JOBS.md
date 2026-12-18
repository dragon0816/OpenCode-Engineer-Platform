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

Policy for everything below: simplicity first; no new approval or permission gate; no time or turn limit on work; user
content is never validated or refused (a check may only park an item and ask, never drop it). Examples are synthetic.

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
    settings are the defaults of later receipts (the intake docs already describe "persisted owner settings").
- Routing of a message to a bound bot:
  - A file, photo or link that matches the intake rules of the bot's bound apps runs the single best match without a
    question. Several equal matches keep today's choice buttons.
  - Plain text goes to an intake rule only when a bound app's rule accepts `kind: text`. Otherwise it goes to the bot's
    own conversation, where the bot uses the app's agent tools.
  - Messages that start with `/` always go to the bot's conversation.
- A setting may say `"kind": "repository"`. If its value no longer names one of the app's own repositories (for
  example the knowledge base was deleted), the receipt parks as `settings`, the reply asks the person to choose again in
  the app page, and nothing is lost.

**Manifest.**
- An intake source `{ "type": "telegram" }` with no `assistant` means "the bots bound to this app". The old pinned form
  `{ "type": "telegram", "assistant": "<id>" }` keeps working for existing packages.
- `match.kinds` may include `text`. Rule `settings[]` may use `"kind": "repository"`.

**Security.**
- Who may reach a bot is unchanged: the existing account binding and allowlist. Binding only decides which app gets
  what an already-allowed bot receives.
- The legacy `bi` assistant cannot be bound (it stays with the frozen inbox).
- Binding is owner-only, done in the app page or (1.0.68) by `bots.create`; no new gate.
- Binding `main` is allowed but not recommended: every matching file sent to the main chat would go to the app.

**Used by.** Knowledge Telegram: 設定 「接收 Telegram 資料」 picks the bot with `bots.bind` and the knowledge base with
`intake.settings`; its rule accepts text, so the bound bot becomes intake-only. Data apps: the cards bot routes photos to
the cards rule; the visits bot has no intake rule, so its text stays a conversation that writes through tools. In
1.0.68, `bots.create { template }` (data-apps A6) creates a bot and binds it through this same table.

### I2. Unattended jobs

**Contract.**
- An unattended job is a worker job that core starts without a page: an intake job, a follow-up from I3, or (1.0.69)
  a schedule tick.
- Input: `{ trigger: { kind: "intake" | "stage" | "schedule", run, key? }, settings, …the job's own input }`.
- It has an `out/` folder (handle `$self`, as in the page chain).
- It may use every worker call that its permissions allow: `models.generate` (Gateway), `documents.ocr`,
  `data.read`/`data.write`, `repo.read`/`repo.apply` when staged (I3), and from 1.0.68 `records.*`, from 1.0.69
  `network.request`.
- Helper tasks (Claude Code, Codex or any helper the app supports) run through I7, the same way the page runs them.
  The Gateway model stays the default; which processor a run uses is the app's own setting.
- **No time limit.** The 630 s intake timeout is removed, and the host adds no total time or turn limit. A job ends when
  the worker returns, fails, is cancelled (I6 `jobs.cancel`) or OEP shuts down.
- **No busy parking.** If the app's single job slot is taken, the job waits for it (the way agent tools already wait on
  `slotChanged`) instead of parking as `worker-busy`.
- **Restart.** A job that was running when OEP stopped is marked `interrupted`; its run gets the generic failure reply
  (I4), and its outputs are carried into the next run with the same key (I3). Items that were only saved (app disabled,
  not yet started) resume on enable, as today.

**Manifest.** Nothing new. The app's existing worker, permissions and intake rules apply.

**Security.** Same scope as any worker job: own app data, own repositories when staged, no network beyond the app's
declared permissions, helpers only through I7, no repository push (push is not a worker call).

**Used by.** Both designs: Knowledge's intake and stage jobs; the cards worker; in 1.0.69 the schedules of the
development board and website apps.

### I3. Chained jobs and a durable queue

**Contract.**
- A job result may carry `next { input, repo?, outputs?, key?, quiet?, label? }`. This is the same `next` the page chain
  already uses. Without a page, core follows it:
  - `repo: { id, stage: [paths] }` stages one of the app's own repositories, which gives the follow-up `repo.read` and
    `repo.apply` (with `expectedHead`). The check is the one `jobs.start` already makes: own repository only.
  - `outputs: ["$self", …]` passes outputs of this run only.
  - `label` is a short progress text for the page (I6), for example 「2 擷取卡片」.
  - The run ends at a result without `next`, or at a failure.
- `next` with a `key` goes into a durable queue (new table `plugin_jobs`, beside `plugin_intakes`):
  - A new follow-up with the same key while one is still queued **merges** with it: outputs are combined, the newer
    input wins, and the source conversations are combined (for I4).
  - A queued run starts when nothing has joined it for `quiet` seconds (default 0) **and** no page hold (I6) is set on
    its key **and** the app's slot is free.
  - A run that is already running never takes new items; they form the next run.
  - Queued runs survive a restart.

**Manifest.** Nothing new.

**Security.** A worker can only chain to its own worker, its own repositories and this run's outputs. Core never adds
another app's data.

**Used by.** Knowledge Telegram: the intake job returns `next { key: "kb:<id>", quiet: 10, repo: …, outputs: ["$self"] }`
and the chain runs stages 1–5. Data apps do not chain in 1.0.68 (the cards worker is one job), but the template shows it.

### I4. Replies to the source conversation

**Contract.**
- A job result may carry `reply`: plain text, or `{ "zh-TW": …, "en": … }` (core picks the OEP language).
- An intake job's `reply` replaces the generic 「應用程式已處理這筆資料。」 receipt for that item.
- The last job's `reply` of a run goes once to every conversation whose items are in the run, with the workbench link
  added by core.
- If core itself ends a run (crash, interrupted), it sends 「處理未完成，請開啟應用程式頁查看。」.
- Text over Telegram's limit is cut, not refused. A web-page source shows the reply in the page's receipt list.

**Manifest.** Nothing new.

**Security.** A reply can only go to the conversations the run's items came from. There is no address parameter, so a
worker cannot message anyone else. Each message has an effect key (`reply:<job>:<conversation>`), so a retry never sends
it twice.

**Used by.** Knowledge: the per-item receipt and one final message per run. Cards: 「已建立 範例人物（範例科技）· 可在名片頁修改或撤銷」.

### I5. Links fetched at intake

**Contract.**
- A rule whose `match` says `"fetch": true` gets each HTTPS link that an owner sent (Telegram from a bound bot, or the
  app page) as a file: core reads it with the reader `sources.url` already uses (`readApprovedLink`), and the page
  becomes the item's file (`<host>-<path>.html`), with the original URL kept in `input.url`.
- If the read fails, the item is still admitted as the link text with `input.fetch: "failed"`. Nothing is refused.

**Manifest.** `match.fetch: true` on a rule whose kinds include `url`.

**Security.** Only owner-sent links, as `approvedLink` already allows for owner-selected sources. The reader's existing
rules apply unchanged (HTTPS, its own size and time bounds, no cookies or credentials). No worker network permission is
needed or granted.

**Used by.** Knowledge Telegram (a link becomes a raw file). The data apps do not use it in 1.0.68.

### I6. Job list, cancel and page holds

**Contract.** Page calls (calling app only):
- `jobs.list { since? }` → queued, running, interrupted, failed and recent succeeded runs:
  `{ run, key, trigger, state, label, items, startedAt, endedAt, reply }`. Page event `jobs.changed` on the existing
  bridge `on()`.
- `jobs.cancel { run }` ends a queued or running run (the worker is stopped as on shutdown).
- `jobs.hold { key }` / `jobs.release { key }`: while a hold is set, queued runs with that key do not start. A hold ends
  automatically when the page that set it closes or reloads, so no stale timer is needed.

**Manifest.** Nothing new.

**Security.** Own app only. Holds only delay; they never drop a run.

**Used by.** Knowledge: the page sets a hold on `kb:<id>` during 執行此階段 or 全部自動執行, and disables its run buttons while
`jobs.list` shows a run for that key. Data apps: the 變更紀錄 tab can show background runs; the records store's
person-wins rule and undo handle concurrent writes, so they set no hold.

### I7. Helper tasks without the page

**Contract.**
- Today the page runs helper tasks: a worker job writes the prompt and input parts to `out/`, the page calls
  `helpers.run` once per part, and passes the helpers' output handles to the next job. I7 lets core play the page's part
  in an unattended run.
- `next` may carry `helpers: [{ helper, prompt, inputs }]`, where each entry has exactly the parameters of the page call
  `helpers.run` (`inputs.repo` of the app's own repositories, `inputs.outputs` of this run's outputs).
- Core runs the entries one after another through the same host path as the page call (`appHelperRun`), then starts
  the `next` job. That job gets `input.helperRuns: [{ index, output, files } | { index, code, params }]`, and every
  helper output handle is staged for it like `outputs`.
- A single task that ends `helper-failed` is reported in `helperRuns`; the app decides what that means, as the page does
  today.
- **Missing or signed out.** If the chosen helper is `helper-missing` or `helper-signed-out`, core stops the whole run
  at once: the run ends `failed` with that code in `jobs.list` (the page shows a notice), and core sends a plain reply
  to the run's conversations, for example 「無法使用 Claude Code（未登入），處理已停止。請在 OEP 登入後，到應用程式頁重試。」. Core
  never falls back to another processor and never keeps the run waiting for a sign-in. Items that arrive later start a
  new run as usual.
- No time or turn limit, as in I2.

**Manifest.** Nothing new: an app that may call `helpers.run` from its page may ask for helpers in `next`.

**Security.** The same sandbox and credentials model as page-driven helper runs: the helper runs under the person's own
signed-in helper account, in a run folder that holds only a copy of the staged inputs; it gets no repository, no app
data and no OEP credentials; its files come back as a new output handle. No new approval gate; using a helper is the
person's own processor choice in the app's settings.

**Used by.** Knowledge Telegram: a KB whose 預設處理方式 is Claude Code or Codex runs 2 擷取卡片 (and 5 測試, when its
answers use a helper) through I7. The data apps do not use it in 1.0.68.

### How a page in progress and a background run interact

1. The app's single job slot means a page job and a background job never run at the same moment (existing).
2. Page first: while the page holds a key (I6), the background run for it waits in the queue; it starts `quiet`
   seconds after the hold ends.
3. Background first: the page sees the run in `jobs.list`, shows its progress (`label`) and disables the run buttons for
   that key until it ends.
4. `expectedHead` on `repo.apply` stays the last guard; a page that sees `repo-changed` reloads.
5. Records apps (1.0.68): every write is a revision, person-edited fields are never overwritten by background writes,
   and every batch can be undone.

## Later interfaces (not in 1.0.67)

- **1.0.68 · Agent hand-off to intake.** Generic agent tool `oep_app_submit { app, attachment, rule? }`: an agent with
  write access to the app hands a conversation attachment to that app's intake, which then runs as I2 with I4 replies to
  that conversation. Example: "存這張名片" in the main chat.
- **1.0.68 · Bot templates.** `components.botTemplates[]` and `bots.create { template }` create a Gateway assistant with
  the app's Skill and bind it in `app_bots` (I1).
- **1.0.69 · Schedules** start I2 jobs with `trigger.kind: "schedule"`; **connections** add `network.request` with token
  injection. See DATA_APPLICATIONS §1.

## Conflicts between the two proposals, resolved

| Topic | Telegram design | Data-apps design | Resolution |
| --- | --- | --- | --- |
| Choosing the bot | G1: `intake.assistants` / `intake.assign` in the app page | B1 + A6: route to bots bound in `app_bots`; bot templates | One binding table in 1.0.67 (I1) with `bots.list/bind/unbind`; rule settings via `intake.settings`. Templates (`bots.create`) come in 1.0.68 on the same table. One bot may bind to several apps. |
| Plain text | Stored as a raw note; bot becomes intake-only | Goes to the bot's conversation | Per rule: text goes to an intake rule only if a bound app's rule accepts `text`; otherwise to the conversation. `/` commands always reach the bot. |
| Time limit | Keep each job's timeout; 630 s starts at job start | No time limit; remove 630 s | No time limit (owner policy). Cancel and shutdown end a job. |
| Helpers | Not offered | `helpers.run` offered | Offered through I7 (owner decision, revised 2026-12-18): Gateway by default, the app's chosen helper otherwise; same sandbox as the page; a missing or signed-out helper stops the run with a reply, no fallback. As a result step in `next`, not a worker call, so the existing page split (prepare job → helper runs → next job) is reused. |
| Chaining | Result `next` followed by core | `jobs.enqueue` call | Result `next` only (I3): it is the existing page-chain contract, runs only after success, and needs no second API. `jobs.enqueue` is dropped. |
| Queue | Durable queue, key, merge, 10 s quiet, `defer` | None (enqueue starts at once) | Durable queue with `key` and `quiet` (I3); Knowledge uses 10 s. `defer` is replaced by page holds (I6). |
| Repo access | Staged by `next.repo`, own repos only | Every worker call incl. `repo.*` | Staged by `next.repo` with the `jobs.start` check (I3); no push from workers. |
| Reply | Result `notice`, final message to all conversations, effect keys | `intake.reply { text }` call | Result field `reply` (I4) with the Telegram design's delivery rules; no call, so no mid-run chatter and safe retries. |
| URL | G5 `match.fetch` at admission | Not covered | I5 as G5; failure falls back to the link text. |
| Progress | App file `telegram/<kb>.json` | `jobs.list` | `jobs.list` + `jobs.changed` for state and label (I6); an app may still keep its own detail file (Knowledge keeps stage marks). |
| Page vs background | Page marker file, 15 min stale, `defer` | Not covered | Page holds that end when the page closes (I6), plus the rules above. |
| Agent hand-off | — | B5 `oep_app_submit` | Kept, but in 1.0.68 with the data framework. |

## Estimate for the shared core (AI-agent time)

| Part | Time |
| --- | --- |
| I1 binding table, routing, `bots.*`, `intake.settings` | 1.5 h |
| I2 unattended jobs (no timeout, slot wait, `out/`, restart) | 1.5 h |
| I3 chain without page, durable queue, merge, quiet | 1.5 h |
| I4 replies | 0.5 h |
| I5 link fetch | 0.5 h |
| I6 `jobs.list/cancel/hold`, event | 0.5 h |
| I7 helper tasks without the page, with tests | 1.5 h |
| Core tests (fake Telegram transport, fake clock, synthetic app) | 1.5 h |
| **Total** | **9 h** |

Release totals are in [DATA_APPLICATIONS §7](DATA_APPLICATIONS.md#7-estimate-ai-agent-time-no-human-buffers) and
[KNOWLEDGE_TELEGRAM_INTAKE §7](KNOWLEDGE_TELEGRAM_INTAKE.md#7-estimate-ai-agent-time).

## Open questions

Answered later on 2026-12-18 (see DATA_APPLICATIONS §5 and §8): Confluence is self-hosted Server/Data Center with a
personal access token; the website app collects product information only, daily, from addresses the person enters.

1. **Where tokens live** (owner, confirm): the version plan puts "connections with token injection" in 1.0.69, read here
   as app connections (also listed read-only on the 連接器 page), not core connectors.
2. **Retiring 業務訪談** (owner, confirm): the design removes the built-in template from the new-assistant list in 1.0.68
   and leaves assistants already made from it, and their notes, untouched.
3. **Knowledge version** (release owner): Knowledge 1.0.5 and 1.0.6 are in progress, so Telegram intake ships as the
   next free number, expected 1.0.7.
