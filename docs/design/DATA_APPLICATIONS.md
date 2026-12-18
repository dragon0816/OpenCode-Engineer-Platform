# Data Applications: core framework, SDK, template, Skill and four apps

Design · 2026-12-18 · revision 3 (after the Gemini review; updated after its re-check: C2 `origins`, C3 redaction and no timeout, A4 hints and names, A8 line) · first drafted on `t3/data-apps-design` (based on `6828c6d`); aligned on
`t3/apps-intake-design` with the Knowledge Telegram design and the owner decisions of 2026-12-18 · no product code.
Owner request of 2026-12-17 (four data apps, agent and bot writes, dogfooding, "OEP grows with the user").
The intake-routing and unattended-job interfaces it shares with Knowledge Telegram
([KNOWLEDGE_TELEGRAM_INTAKE](KNOWLEDGE_TELEGRAM_INTAKE.md)) are defined once in
[APP_INTAKE_AND_UNATTENDED_JOBS](APP_INTAKE_AND_UNATTENDED_JOBS.md) as I1–I7 and ship in OEP 1.0.67 (§3).
Revision 4 (owner decision 2026-12-18, branch `t3/ai-assistants-app-design`): a fifth app, 公司 AI 助理, joins 1.0.68
([AI_ASSISTANTS_APP](AI_ASSISTANTS_APP.md)); the schedules and connections core C1–C3 moves with it from 1.0.69 to
1.0.68, and A11 (repository-free tool jobs with connections) is added. 開發看板 and 官網資訊 stay in 1.0.69.
Updated after the Gemini review of `90e8696`: A12 (application tools on Telegram and outside the knowledge toggle),
the A11 slot, manifest and bridge-text details, the C3 error codes. After its re-check of `9d4e677`: the owner's A10
decision (data kept on uninstall unless a checkbox is ticked), `jobs.changed` for main-slot tool jobs, the exact A11
slot wiring, and `connections.list` for jobs.

## 0. Recommendation in one paragraph

Add **one generic core service, app records**: a core-owned SQLite store per Application with collections, change
history and undo. Page, worker, agent tools and dedicated bots all read and write through it. On top of it, add
**write-capable agent tools**, **dedicated bots declared by an app**, **intake routing to the app a bot belongs to**,
**unattended jobs** (intake, schedule, chained stages), **schedules** and **connections** (credentials that core injects
into requests, so the worker never sees the token). Every call is generic. None names an app. The SDK gets a
`data-app` template and page and worker helpers. The bundled `oep-plugin-developer` Skill is rewritten for it. Then the
four apps are built only through the SDK. 拜訪記錄 is built by OEP's own agent as the acceptance test.

Rejected: each app keeps its own SQLite file through `data.write`. Writes would then need a worker start per agent call,
there would be no generic undo, concurrent page, bot and schedule writes would conflict, and the 128 KiB `dataLimit` and
32-writes-per-job caps would apply. Also rejected: reusing the Knowledge `repo.*` Git repositories. Git commits per
record edit are too heavy, and records need field-level merges.

## 1. Core changes by OEP version

**1.0.67: the pending field fixes (`t3/1066-field-fixes`), the shared core interfaces I1–I7 (§3) and Knowledge
Telegram intake.** Nothing app-specific from this design ships yet, but the bot binding table, unattended jobs and
replies that the data apps need are in place.

**1.0.68: data framework (core A), agent hand-off, SDK, template and Skill, schedules and connections (core C, moved from 1.0.69), plus 名片 1.0.0, 拜訪記錄 1.0.0 and 公司 AI 助理 1.0.0**

| # | Core change | Kind |
| --- | --- | --- |
| A1 | **App records store**: `plugin-data/<app>/records.sqlite`, owned and opened only by core. Tables: `records(collection, id, rev, data JSON, person_fields JSON, created_at, updated_at, deleted_at)` and `revisions(rev, batch, collection, id, before JSON, after JSON, actor_kind, actor_id, at)`. `before` and `after` are **whole-row snapshots** `{ data, person_fields, deleted_at }`, so undo also restores which fields a person owns and whether the record was deleted. Indexes on the fields that `dataSchemas` mark `x-oep-index`. The app id always comes from the grant or job, never from parameters | new |
| A2 | Calls (page and worker): `records.query { collection, where?, search?, orderBy?, cursor? }`, `records.get`, `records.aggregate { collection, groupBy, count\|sum, where? }`, `records.put { collection, data, match?, expectedRev? }` (create, or merge into the record whose `uniqueKey` or `match` fields agree; array fields marked `x-oep-merge: union` in `dataSchemas`, such as `card_files[]`, `phones[]`, `emails[]`, are merged as a set union instead of replaced; with `expectedRev` a stale write fails `record-changed`), `records.update { id, set, expectedRev? }`, `records.delete { id }` (soft), `records.history { collection?, id?, batch?, cursor? }`, `records.undo { rev \| batch }`, `records.purge { id }` (page only). Page event `records.changed { collection, ids, actor }` on the existing bridge `on()` | new |
| A3 | **Person wins**: a field last written by a person (page edit) is never overwritten by an agent, bot, intake or schedule write. The skipped fields are returned as `kept`. The page can still change them, and so can an agent with `records.update { force: true }` when the user asked for it in conversation. `force` and agent `records.delete` have no confirmation: they rely on the one-click 撤銷 of the batch (§2) | new |
| A4 | **Write agent tools**. `components.agentTools[]` accept `records: { collection, action: query\|get\|put\|update\|delete\|history\|undo }`, and core answers them directly, without a worker. Worker-backed tools may declare `writes: true`, and their tool job may then call `records.*` and `schedules.run` (still no repository writes, network or Git; network only per A11). Every call is one `batch` with `actor_kind agent\|bot` and the agent id. Code changes: `agentToolsFor` (`runtime.ts:589-593`) today offers an app's tools only to agents with a repository grant; it becomes "a repository grant **or** an `agent_app_access` row", and drops the write tools (`records` put/update/delete/undo and `writes: true`) when `can_write = 0`. Both MCP bridges stop calling every app tool read-only: the helper bridge (`help/helper-mcp.ts:20-21, 73`) and the agent broker (`opencode/broker-mcp.ts:99-101`, which sets `annotations: readOnly` on every app tool) give write tools `readOnlyHint: false, destructiveHint: true`, and the guidance text says which tools write. **Names.** Today the first enabled app (by id) wins a duplicate tool name (`runtime.ts:563-570`). First-party OEP tools now always win, and the SDK's `validate` and the packer require app tool names to start with `oep_<app suffix>_` (the last segment of the app id, e.g. `oep_cards_*` for `oep.cards`), so two apps cannot collide. The existing `oep.knowledge` tools (`oep_kb_find`, `oep_kb_list`, … in its manifest) are grandfathered: `validate` and `pack` accept `oep_kb_*` for `oep.knowledge` only. `app` is added to the reserved prefixes (`package.ts:425`, `permissions.ts:59-61`) because of the core tool `oep_app_submit` (A8) | extend |
| A5 | **Access grants**: migration `agent_app_access (agent_id, plugin_id, can_write)` (next free number), separate from `agent_app_reads`, which stays for repositories. On the **first** install of an app, the main agent gets read and write automatically (owner decision), and the app's bound bots get it when they are bound. Updates and re-enables never re-grant: an access the owner turned off stays off. The owner can turn any of these off, and give other bots access, with the existing Agents page checkboxes (讀取 / 寫入). This is no new gate: it is the 1.0.66 grant model plus one column | extend |
| A6 | **Bot templates**: `components.botTemplates[] { id, name, introduction, instructions, skill }`. Page call `bots.create { template }` creates an ordinary Gateway assistant through the existing agent-template path (`runs/agent-templates.ts`), with the app's Skill and read and write access, and binds it in the `app_bots` table of I1 (1.0.67). Reusing an existing bot is I1's `bots.bind`; one bot may be bound to several apps. Linking Telegram uses the existing Telegram page | new |
| A7 | Remove `dataLimit` (128 KiB) and the 32-writes-per-job cap from `data.write`. Paging uses the 256 KiB frame | relax |
| A8 | **Agent hand-off to intake** (was B5): generic agent tool `oep_app_submit { app, attachment, rule? }` hands a conversation attachment to an app's intake (I2 admission, I4 replies). **Attachments.** `attachment` is the id of a file already in the conversation's attachment store (`runs/attachments.ts`). Web chat already stores uploads there. On Telegram, `router.ts:260` sends a main-chat message to `chatMessage`, which reads only the text, so a photo with no intake match is dropped today; 1.0.68 stores such a photo or document as a conversation attachment and starts the turn with its id (caption as text), so the agent can pass it on. **Replies.** The admission receipt is the tool's result. The job's later `reply` goes to the source conversation: for Telegram through the spool (I4); for web chat it is appended to the chat session as an assistant notice (`oep_app_submit` stores the session id as the reply target) | new |
| A9 | **Retire the built-in 業務訪談 template** when 拜訪記錄 ships: it leaves the new-assistant list. Old Sales notes are not migrated (owner decision); assistants already made from it are left as they are | remove |
| A11 | **Repository-free tool jobs with connections** (revision 4, for 公司 AI 助理). `agentTools[].repository` and `agentTools[].stage` become optional (`package.ts:422,431-445`); `stage` without `repository` is rejected. `runTool` (`runtime.ts:611-630`) skips the grant, repository and head lookups for such a tool and launches with `staging` undefined; its input is `{ format, tool, args }`. A tool job of an app that declares `connections` may call `network.request` by connection (C3), `connections.list` and `data.read`/`data.write` on its own data folder (added to the tool-job allowlist that `runtime.ts:1403` enforces, beside `repo.read` and `progress.emit`); it stays a read tool (no `can_write`, `readOnlyHint: true`). Those tool jobs take the app's **main** slot like page jobs: today `runTool` passes `dashboardRead = true` both to its `slotFree` wait (`runtime.ts:638`) and to `launch` (`:643`, stored on the job at `:463` and re-checked at `:455`); for an app that declares `connections` it passes `undefined` to both, so a page job and a data-writing tool job of one app never overlap. The generic OCR choice (`:474`, today `!dashboardRead`) is additionally gated on `!tool`, so these tool jobs still get no generic OCR. Repository tools keep `true` (side slot). PluginRuntime emits `jobs.changed` on the app's event stream (I6) whenever **any** main-slot job of the app ends, tool jobs included (today a `runTool` job ending at `:638-650` emits nothing), so a page answered `runtime-busy` knows when to retry. Like unattended jobs, tool jobs arm no `worker.timeoutMs` and pass `OEP_PLUGIN_TIMEOUT=0`; the tool call's signal is the only bound. The helper bridge's guidance (`help/helper-mcp.ts:20-21`, "read-only … only from the repositories") is reworded: app tools answer from granted repositories or the app's own connected service, and write tools are named (A4). See [AI_ASSISTANTS_APP](AI_ASSISTANTS_APP.md) §4 | extend |
| A12 | **Application tools on Telegram and outside the knowledge toggle** (revision 4). `startTelegram` builds its own `ChatService` (`telegram/service.ts:48`) and only the web chat's gets `applicationTools` (`main.ts:824`, after `startTelegram` at `:523`), so Telegram turns are offered none (`http/chat.ts:868-870`). `main.ts` hands the same `applicationTools` object to the Telegram service too (main chat and bound bots). The conversation's knowledge toggle (`knowledgeDisabled`, `chat.ts:853,868-870,1366-1367`) today hides every application tool; it now hides only worker tools with a `repository` (knowledge-repository readers), not repository-free (A11) or records (A4) tools. For that, the `ApplicationTools` interface (`http/chat.ts:495`, built at `main.ts:824-828`), today `names(agent)` only, is extended with the repository-tool filter, backed by `agentToolsFor`. Agent tasks keep today's rule. See AI_ASSISTANTS_APP §5 | fix |
| A10 | **Uninstall cleanup.** `plugins.onUninstall` (`main.ts:819-822`) today revokes repository reads and clears job outputs. It also removes the app's `app_bots` rows, its `plugin_jobs` rows and their output handles (already covered by `jobOutputs.clear`), its `plugin_schedules`, its `agent_app_access` rows, and every `OEP/APP/<app>/*` credential in Credential Manager (always). **App data (owner decision 2026-12-18):** the data folder `plugin-data/<app>/` (records store, `data/`, files) is **kept** by default, as the registry does today (`registry.ts:64`, applications design §6.4), so a reinstall sees it. The uninstall dialog (`apps/web/src/plugins.js:886-889`) adds an **unchecked** checkbox 「同時刪除這個應用程式的資料」; only when it is checked does uninstall delete the folder. `applications.uninstall-help` stays truthful: data is kept unless the box is ticked. An app whose data refers to a connection must cope with a kept folder and no credential (AI_ASSISTANTS_APP §4). The dialog lists what goes (no new gate) | extend |

**Also in 1.0.68 (moved from 1.0.69 in revision 4): schedules and connections (core C).** 公司 AI 助理 needs C2–C3;
C1 moves with them so the core C contract ships at once. Nothing in C1–C3 changes except the revision-4 C3 error
codes (`network-dns`; `network-unreachable`, including the OS's own connect `ETIMEDOUT`; `network-failed` as the
fallback; `connection-address-blocked`; `connection-tls-failed`, beside the existing `connection-certificate-untrusted`;
AI_ASSISTANTS_APP §2) and C2's `connections.list` being callable from jobs as well as the page (no secret in it).

| # | Core change | Kind |
| --- | --- | --- |
| C1 | **Schedules**: `components.schedules[] { id, worker, every: 15m\|1h\|6h\|1d, label }`. Core runs each one as an unattended job (I2, `trigger.kind: "schedule"`). Page calls `schedules.list`, `schedules.update { id, every?, paused? }` and `schedules.run { id }`. At most one run per schedule at a time: a tick that finds a run still going is skipped, not queued. A tick missed while OEP was closed runs once at start. This generic scheduler replaces nothing for now: the legacy `bi.inboxschedule` stays frozen | new |
| C2 | **Connections**: `components.connections[] { id, label, auth: none\|bearer\|header\|basic, header? }`. Declaring connections counts as a permission: `samePermissions` (`registry.ts:37-41`) compares `connections` too, so an update that adds one shows in the normal update preview, and a job of an app with connections gets the larger `networkFrameLimit` (`python.ts:295`, today only for `outboundHosts`). Page call `connections.set { id }` opens **OEP's own host-rendered secure dialog**, not the page, for the base URL plus token or user and password. The secret goes to Windows Credential Manager as `OEP/APP/<app>/<id>`, and the URL into core's record. `connections.list` returns `{ id, origin, origins?: string[], configured }`, never the secret; `origins` lists every base URL of an `auth: none` connection that holds several (`origin` is then the first). `connections.clear { id }`. A connection with `auth: none` holds no secret, so it may instead be set from the app's own 設定 with `connections.set { id, urls: [...] }` and may hold several base URLs (for a website app) | new |
| C3 | `network.request { connection, path \| url, method?, query?, headers?, body? }`: core builds the URL on the connection's base URL (origin plus any path prefix, such as a self-hosted Confluence context path; for a several-URL connection, `url` must be under one of them), adds the authorization header, and redacts the secret from the response. The worker never holds the token. **Redaction:** before core encodes `bodyBase64`, it replaces, in the raw response bytes and in the response headers, every occurrence of the connection's secret (and, for `basic`, of the user:password pair) in plain, standard base64, base64url and URL-encoded (percent-encoded) form with `[redacted]`, in addition to `markSecret`. Today's job redaction (`runtime.ts:674-683`) only catches a value that is wholly one base64 string, so a token echoed inside a JSON or HTML body, or encoded inside a URL, would pass. **No time limit** (owner decision 2026-12-18): today's 15 s total (`network.ts:39`) is removed, with no total timeout and no stall guard; a request ends with the response, a failure, or the calling job's signal (`jobs.cancel`, shutdown), so a server that never answers holds the app's job slot until cancelled. **Page jobs of an app that declares `connections`** likewise arm no `worker.timeoutMs` and pass `OEP_PLUGIN_TIMEOUT=0` (revision 4; today the manifest default is 120 s, `package.ts:322-327`, `runtime.ts:481`, `python.ts:266`), the same as I2 unattended jobs and A11 tool jobs; the page's 停止 (`jobs.cancel { id }`, `apps/web/src/plugins.js:558`), shutdown, disable and uninstall still abort them, and an app page must show 停止 while such a job runs. Page jobs of apps without connections keep their manifest timeout. The origin the person set is the allowed host, so `outboundHosts` is not needed. **Base-URL match** is by path segment: base `https://wiki.example.test/confluence` allows `/confluence` and `/confluence/rest/...`, not `/confluence-admin`; `..` and encoded slashes are normalized before the check. **Addresses** (today's `network.ts` allows no port and only public IPv4, `pinIpv4(…, false)`): a connection with `auth` other than `none` must be HTTPS and may use a port and an RFC 1918 address (10/8, 172.16/12, 192.168/16), because self-hosted GitLab and Confluence usually live on the company LAN; loopback 127/8, link-local 169.254/16 and the other special ranges stay blocked (tests inject a fake transport instead). A connection with `auth: none` (the website app) keeps today's rule: public IPv4 only, no port. **Redirects:** a redirect to another origin is refused (`connection-redirect`); a same-origin redirect is followed with the header kept, at most 5 hops, each hop re-checked against the base-URL match and address rules. **Response cap:** 8 MiB per response (today 512 KiB), inside the `networkFrameLimit` frame; a larger body fails `network-response-limit` and the app pages its request. The 1.0.x `credentials.use` environment-variable path keeps working for existing apps, but the SDK and Skill no longer teach it. **TLS:** requests run in the OEP service, which already starts with Node's `--use-system-ca` (`apps/desktop/src/main.ts`), so a self-hosted server with a company or private CA that Windows trusts works with no extra step. There is no per-connection certificate prompt or pinning (no new gate); an untrusted certificate fails with `connection-certificate-untrusted`, and the page says to have the company CA installed in Windows. **Error codes** (revision 4): today every transport failure is `network-failed` (`network.ts:49,74`); C3 returns `network-dns` (`ENOTFOUND`, `EAI_AGAIN`), `network-unreachable` (`ECONNREFUSED`, `EHOSTUNREACH`, `ENETUNREACH`, `ECONNRESET`, and the OS's own connect `ETIMEDOUT`; OEP arms no timer), `connection-address-blocked` (a blocked range), `connection-certificate-untrusted`, `connection-tls-failed` (other TLS failures) and `network-failed` for the rest | extend |

**1.0.69: 開發看板 1.0.0 and 官網資訊 1.0.0** on the core C that shipped in 1.0.68. No core change of its own.

## 2. Security model

- **Scope.** Every `records.*`, `schedules.*`, `bots.*` and `connections.*` call acts on the calling app only. Core
  derives the app id from the page grant or the job. There is no cross-app call. An agent that needs two apps uses two
  apps' tools.
- **Who may write.** Agents with `can_write` (A5): the main agent and the app's bound bots by default (the owner can turn
  either off on the Agents page), others by the owner's grant there. Content is never validated or refused (owner policy): a schema only drives display,
  indexes and tool descriptions.
- **Undo instead of confirmation.** Every write, from a person, agent, bot, intake or schedule, is a revision in one
  batch per page save, tool call or job run. The page's 變更紀錄 lists the batches by actor and offers 撤銷 per batch or
  per record. Undo applies `before`. If the record changed again since, the page shows both versions and 仍要撤銷. Agent
  and bot deletes are soft. Only the page purges. History is kept without a limit.
- **Prompt injection** (an OCR text or a message that tells a bot to wipe data). The worst case is soft deletes and
  edits, all in history and undoable in one click. Person-edited fields (A3) are not overwritten. Bot writes show a
  「bot 變更」 badge on the page until the person opens them.
- **Credentials.** Tokens enter only through OEP's secure dialog (C2) and live in Credential Manager. They never appear
  in chat, the repo, delegate briefs, the page or the worker. Core adds them only on requests under the connection's
  own base URL (never on a cross-origin redirect, which is refused), and redacts them from responses and logs (the
  existing `markSecret`). Uninstall deletes them (A10).
- **Telegram.** Unchanged: the existing account binding and allowlist decide who reaches a bot. The routing of §3 only
  decides which app gets what a bound bot receives.

## 3. Shared interface: intake routing and unattended jobs (with Knowledge Telegram)

Today an intake rule pins `assistant: <agent id>` at pack time, which an app author cannot know. Intake runs with a
630 s timeout and may ask a choice question in chat. Revision 1 proposed B1–B5 here; they are now merged with the
Knowledge Telegram design's G1–G5 into I1–I7 of [APP_INTAKE_AND_UNATTENDED_JOBS](APP_INTAKE_AND_UNATTENDED_JOBS.md),
which ship in **OEP 1.0.67**:

| Was | Now | What the data apps use it for |
| --- | --- | --- |
| B1 route by binding | I1 App bots and intake routing (`app_bots`, `bots.list/bind/unbind`, `intake.settings`) | The cards bot's photos go to the cards rule. The visits app has no intake rule, so text to its bot stays a conversation that writes through tools |
| B2 unattended job | I2 Unattended jobs (no time limit, slot wait, `out/`) | The cards worker; schedules in 1.0.68 (C1). Helpers run through I7 (a result step, same sandbox as the page); the data apps do not need them in 1.0.68 |
| B3 `jobs.enqueue` | I3 result `next` with a durable queue | **Dropped** as a call: chaining is the result's `next`, the same contract as the page chain |
| B4 `intake.reply` | I4 result field `reply`; `jobs.list` is I6 | 「已建立 範例人物（範例科技）· 可在名片頁修改或撤銷」 |
| B5 `oep_app_submit` | A8, in 1.0.68 | "存這張名片" in the main chat |
| — | I5 links fetched at intake | Not used in 1.0.68 |

Revision 3 (review of 2026-12-18): a Telegram item is now only admitted (receipt in seconds) and the job runs
separately with no time limit; replies after admission go through the outbound spool; see I2 and I4.

Neither design adds an app-specific branch to core. The `bi` inbox and `inboxApplications` stay frozen as legacy.

## 4. SDK, template and Skill

- **SDK** (`apps/app-sdk`, bundled in OEP and mirrored to the external OEP-plugin repo after the owner approves the
  push): `oep-app new data-app`. `lib/oep-records.js` is the page client for `records.*` plus three plain components: an
  editable table (inline edit, filter, search), a history drawer with 撤銷, and KPI tiles and bar or line charts in the
  OEP tokens. `lib/oep_app.py` gives worker helpers for records, OCR, generate, `network.request` by connection, and
  building a result with `reply` and `next`. The `oep-app preview` fake host gains an in-memory `records.*`, schedules and connections stub, so a page
  works before install. `validate` reports unknown collections in tools and missing workers. It does not judge content.
- **Template `data-app`**: one collection with a `dataSchemas` entry (`x-oep-index`, `x-oep-title`), a page with 表格,
  儀表板 and 變更紀錄 tabs, declarative read and write tools, one bot template with its Skill, one intake rule with a
  worker that turns a file into a record, one schedule, zh-TW and en strings, synthetic fixtures and worker tests.
  Unused parts are deleted, not configured.
- **Skill `oep-plugin-developer`** (repo `skills/`, bundled; the stale "Moved / OEP 1.0.14" copy is replaced). The new
  SKILL.md runs a short path: decide the collections, then `oep-app new data-app`, edit the schema, page strings,
  tools and bot Skill, then `validate`, `preview`, `pack`, install, and test with the bot. References are added:
  `data-app.md` (records, tools, bots, intake, schedules, connections, with one worked example, 拜訪記錄) and
  `connections.md`. The Skill tells OEP's Gateway agent to run the CLI through `oep_terminal`, and the Claude Code
  helper to have the person run it in the Terminal tab (a known limit). The mirror to OEP-plugin needs the owner's
  approval before any push.

## 5. The five apps (only public SDK and core calls)

**(1) 名片 + 組織圖 `oep.cards` (1.0.68).** Collections: `companies { name, aliases[], domain }` and
`people { name, name_en, company_id, title, department, phones[], emails[], address, card_files[], reports_to,
rank, notes }`. The intake rule takes any image or document from the cards bot (I1) or `oep_app_submit` (A8); Telegram photos arrive as JPEG. `documents.ocr` reads PNG and JPEG only (`bi/document-ocr.ts:42,47`) and HEIC is not an attachment image type (`runs/attachments.ts:40`); OEP adds no HEIC decoder. A HEIC or other unreadable file is not refused: the worker keeps it under `files/`, creates a record with the file and empty fields, and replies 「已保存照片，但無法讀取這種格式，請在名片頁填寫或改傳 JPEG」. One photo
gives one record (owner decision). The worker runs `documents.ocr` and then `models.generate`, which returns the
fields as JSON. It keeps the photo under `files/` and calls `records.put` matched on email, then phone, then name plus
company, so the back side, or a second card of the same person, merges automatically and person-edited fields stay
(A3). It creates the company if it is missing. It guesses `rank` and `reports_to` from the title only while they are
empty, and ends with a `reply` (I4). The page has three tabs:
- **名片**: a table, and a detail view with the photos, every field editable. **拆開** splits a wrong merge: the chosen
  photo and the fields read from it become a new record (one batch, undoable).
- **組織圖**: pick a company. The tree is drawn from `reports_to`. Drag a node to change its manager, edit a node in
  place, and see the unplaced people in a side list.
- **變更紀錄**.

Tools: `oep_cards_find`, `oep_cards_get`, `oep_cards_put`, `oep_cards_update` (declarative) and `oep_cards_org`
(a worker tool that returns one company's tree). The bot template is 名片助理.

**(2) 拜訪記錄 `oep.visits` (1.0.68, built by OEP's agent).** Collections: `customers { name, industry, contact,
stage: 接觸|需求|提案|報價|成交|暫停 }` and `visits { customer_id, date, attendees, purpose, summary, next_steps,
next_date, stage_after }`. Attendees stay free text: there are no links to 名片 records in 1.0.x (owner decision); the
agent queries both apps when asked. It is fully declarative, with no worker. Its bot replaces the built-in 業務訪談 bot
(A9). The bot template 拜訪記錄 bot asks for missing
fields one or two at a time and writes as soon as it has a customer and a date (no confirmation step, per the owner).
Later answers update the same visit. The page has:
- **儀表板**: visits per week, customers per stage, overdue next steps, and customers not visited in 30 days.
- **表格**: visits and customers, editable.
- **變更紀錄**.

**(3) 開發看板 `oep.devboard` (1.0.69).** Connections `gitlab` (`header: PRIVATE-TOKEN`) and `confluence`
(`bearer`, a personal access token). Confluence is self-hosted Server/Data Center (owner decision): the person enters
its base URL, which may include a context path such as `https://wiki.example.test/confluence`, and the app calls the
Server REST API (`/rest/api/content`, `/rest/api/space`) under it. A private CA is handled by C3's TLS rule. A schedule, `1h` by default, fetches through C3 and upserts by external id.
Collections:
- `projects { name, url, open_mrs, open_issues, last_pipeline }`
- `merge_requests { project, title, author, state, updated_at, url }`
- `pipelines { project, ref, status, finished_at }`
- `pages { space, title, updated_by, updated_at, url }`
- `snapshots { at, counts }`, for trends

The page has a dashboard (KPI tiles, failing pipelines, stale MRs, recently updated pages, trend) and tables. A
settings card has 設定 GitLab / 設定 Confluence (the secure dialog) and the projects and spaces to follow. The 看板 bot
answers questions and has the worker tool `oep_devboard_refresh`, which calls `schedules.run`. The owner enters the
tokens only in the secure dialog when this app is built.

**(4) 官網資訊 `oep.website` (1.0.69).** Product information only, refreshed daily (owner decision).
- **Settings.** The person enters the site address or addresses in the app's 設定 (connection `site`, `auth: none`,
  several base URLs, C2). No address is built in; the repo is public, so tests use a synthetic site.
- **Refresh.** A daily schedule (`1d`, C1; 立即更新 runs it now) reads each address's `sitemap.xml`, or follows links
  under the address when there is none, and fetches the pages through C3. A page whose text hash is unchanged is
  skipped. For a new or changed page, `models.generate` says whether it is a product page and returns the product
  fields as JSON.
- **Collections.**
  - `products { url, name, category, summary, specs, image_url, hash, first_seen, last_changed, removed_at }`: one
    record per product page, upserted by `url`. Person-edited fields stay (A3).
  - `refreshes { at, added[], changed[], removed[], pages_read, errors }`: one record per refresh. A product page that
    is gone (404, or no longer in the sitemap) gets `removed_at` and is listed as removed; it is not deleted.
  - Field-level changes come from the records history (A2 `records.history`).
- **Page.** A dashboard with new, changed and removed products since the last refresh (from the latest `refreshes`
  record, each with its field changes), the product list with a filter by category, and a refresh timeline; a table;
  變更紀錄; and 設定 for the addresses.
- It has no bot of its own: the main agent queries it with the read tools.

**(5) 公司 AI 助理 `oep.aiassist` (1.0.68, revision 4).** Lets the main agent, and Telegram users through it, ask the
company's self-hosted Onyx assistants. One `bearer` connection (base URL and Personal Access Token in the secure
dialog, C2), requests through C3. A settings page shows the connection status, lists the platform's assistants with
search, a 開放給 OEP checkbox per assistant (default none) and an optional default model, refreshes the list, and
clears the platform sessions OEP created. Read tools `oep_aiassist_list` and `oep_aiassist_ask { assistant, question,
model?, conversation? }` (answer, citations as title and link, model used, follow-up handle; at most 20 platform
sessions kept, least recently used deleted first). Platform and network errors map to plain Traditional Chinese
messages. It has no records collections and no bot of its own (an optional Skill-only bot is proposed for later).
Full design, error table, tests and estimate: [AI_ASSISTANTS_APP](AI_ASSISTANTS_APP.md).

## 6. Tests and acceptance (synthetic data only)

- **Core unit tests**: records CRUD, query and aggregate, `uniqueKey` merge, person wins, history, undo per revision
  and per batch, undo after a later change, soft delete and purge. Grants (a write tool without `can_write` is
  answered `runtime-forbidden`). The shared I1–I7 tests (1.0.67, see APP_INTAKE_AND_UNATTENDED_JOBS) cover bot binding,
  routing, admission split from work, unattended jobs past every former time limit, chains, retry, replies and holds; 1.0.68 adds `bots.create`, `oep_app_submit`, the
  default main-agent grant and turning it off, and a split of a merged card. Schedules on a fake clock cover skip-while-running and missed-at-start. Connections use a
  fake token `tok-SYNTHETIC-0000`, which must never appear in worker env, frames, results, logs or the page; a redirect
  to another origin is refused with `connection-redirect` and the token is never sent there; a same-origin redirect is
  followed (at most 5 hops); `/confluence-admin` is outside base `/confluence`; an authenticated connection to a
  synthetic RFC 1918 address with a port works over a fake transport, `auth: none` to the same address is refused, and
  127.0.0.1 and 169.254.0.1 are refused for both; a 9 MiB body fails `network-response-limit`; a fake server that
  echoes `tok-SYNTHETIC-0000` inside a JSON body, in base64 inside HTML and percent-encoded inside a URL returns
  `[redacted]` in all three places; on a fake clock advanced by 24 h a request to a server that never answers is not
  aborted, and `jobs.cancel` aborts it at once. Records: undo restores
  `person_fields` and `deleted_at`; two card photos of one person merge `card_files[]` without losing either; a stale
  `expectedRev` fails `record-changed`. Tools: a bot with `can_write = 0` is not offered write tools; an update or
  re-enable does not re-grant a revoked main-agent access; an app tool named like a first-party tool is not offered;
  write tools carry `readOnlyHint: false, destructiveHint: true` in both the broker and the helper bridge; `pack`
  refuses an `oep_app_*` tool name and still accepts `oep_kb_*` for `oep.knowledge`.
  Uninstall removes bindings, jobs, schedules, access rows and the app's credentials. With the data checkbox
  unchecked, `plugin-data/<app>/` (records included) stays and a reinstall sees it; with it checked, the folder is
  deleted; the credentials are deleted in both cases. A11: a page job answered `runtime-busy` while a main-slot tool
  job runs receives `jobs.changed` when it ends. A8: a Telegram photo
  to the main chat with no intake match reaches the agent as an attachment, and a web-chat `oep_app_submit` gets the
  cards reply in the chat.
- **SDK**: `new data-app`, then `validate`, then `pack` in CI. Preview-host fixtures. Template worker tests.
- **App tests**: about 12 synthetic card PNGs rendered by the test, with fake names on 範例科技 and example.com
  addresses. OCR is mocked in CI, plus one live OCR run on a synthetic card. Fake GitLab and Confluence Server HTTP servers
  serve fixture JSON (Confluence under a context path, one of them over HTTPS with a test CA to check both the trusted
  path and the `connection-certificate-untrusted` error). A local static site with synthetic product pages and a
  sitemap stands in for the website; a second refresh after adding, editing and removing pages must list exactly those
  as new, changed and removed.
- **End to end**, in an isolated OEP profile with the fake Telegram transport, never the real bot:
  1. A card photo to the cards bot gives a record and a reply. A second card merges into it.
  2. Edit the org chart, send a new card, and check that the edit is kept.
  3. The main agent writes through `oep_cards_update`. Undo it on the page.
  4. A visit conversation with the visits bot. The dashboard updates.
  5. A devboard and website schedule run against the fakes.
  6. 公司 AI 助理 against a fake Onyx server: list, ask with citations, model override, follow-up, 403, a platform
     error, cancel, session cleanup and secret redaction (AI_ASSISTANTS_APP §8).
- **Owner acceptance**: inside OEP, the main agent (Gateway) follows `oep-plugin-developer`. It runs
  `oep-app new data-app`, then builds 拜訪記錄, then runs `validate`, `pack` and install through the UI. It creates the
  bot, records two visits in conversation and shows the dashboard in zh-TW and en, and one 撤銷 works. This joins the
  standing Application acceptance. Record the provider, the package SHA-256 and every failure code.

## 7. Estimate (AI-agent time, no human buffers)

Per release, all three designs together. 1.0.67 is the shared core of APP_INTAKE_AND_UNATTENDED_JOBS plus Knowledge
Telegram; this design's earlier B1–B5 line (2 h) is now inside it.

**OEP 1.0.67**

| Step | Time |
| --- | --- |
| Pending field fixes (`t3/1066-field-fixes`): merge and gates | 0.5 h |
| Shared core I1–I7 with tests: admission split and time limits 4 h, I1 1.5 h, I3 2 h, I4 1 h, I5 0.5 h, I6 1.5 h, I7 1.5 h, preview stubs 0.5 h, tests 2 h | 14.5 h |
| Knowledge Telegram app (worker chain incl. the helper path and stage-5 queue, 設定 with processor, page, app tests, E2E) | 6 h |
| Review round (Gemini) and fixes, 1.0.67 build | 1.5 h |
| **1.0.67 total** | **≈ 22.5 h** (about 12 h wall clock: core and app in parallel after the I3 and I7 contracts) |

**OEP 1.0.68**

| Step | Time |
| --- | --- |
| A1–A3 records store, calls, whole-row revisions, undo, person wins, array union and `expectedRev`, tests | 3 h |
| A4–A5 write tools (`agentToolsFor`, write filter, helper MCP hints, name rule), grants migration, first-install default, Agents page column | 2 h |
| A6 bot templates (binding already in 1.0.67) | 0.5 h |
| A8 `oep_app_submit` with Telegram main-chat attachments and web-chat replies | 1.5 h |
| A9 retire 業務訪談, A10 uninstall cleanup | 0.5 h |
| SDK: records client and components, Python helpers, preview host, `data-app` template | 2 h |
| Skill rewrite and references | 0.5 h |
| 名片 + 組織圖 app (OCR flow, unreadable formats kept, merge and split, org-chart editor) | 3 h |
| 拜訪記錄 by OEP's agent (acceptance run plus fixes back into the SDK or Skill) | 1.5 h |
| C1 schedules (fake clock, skip-while-running, missed-at-start), moved from 1.0.69 | 1 h |
| C2–C3 connections: secure dialog, Credential Manager, LAN and port rules, redirects, segment match, 8 MiB cap, frame limit, `samePermissions`, TLS error, tests (moved from 1.0.69, 3 h) plus the revision-4 error codes (0.5 h) | 3.5 h |
| A11 repository-free tool jobs with `network.request` and `data.*`, main slot, no tool-job timeout, tests | 1 h |
| A12 application tools on Telegram, knowledge toggle limited to repository tools, tests | 0.5 h |
| 公司 AI 助理 app: worker (client, session ledger and cleanup, error mapping) 1 h, settings page 1 h, fake Onyx server and app tests 1 h, end to end 0.5 h | 3.5 h |
| Review round (Gemini) and fixes, 1.0.68 build (1.5 h, plus 0.5 h for the added app and core C) | 2 h |
| **1.0.68 total** | **≈ 26 h** (revision 3: 16 h) |

**OEP 1.0.69**

| Step | Time |
| --- | --- |
| 開發看板 app with fake servers | 2 h |
| 官網資訊 app | 1.5 h |
| Review round and fixes, 1.0.69 build | 1.5 h |
| **1.0.69 total** | **≈ 5 h** (revision 3: 9 h; C1–C3 moved to 1.0.68) |

**All three releases: ≈ 53.5 h of agent time** (revision 3 said 47.5 h; revision 4 adds 6 h: 公司 AI 助理 3.5 h, A11
1 h, A12 0.5 h, the C3 error codes 0.5 h and 0.5 h of review; moving C1–C3 by itself changes no total. Revision 2 said
36.5 h; the review added the admission split, the time-limit removal, retry, the connection address rules and the
data-framework fixes; the re-check of 2026-12-18 added 0.5 h for removing the remaining time guards in 1.0.67; its C3
redaction and no-timeout changes fit in the C2–C3 line). No bound bot for 公司 AI 助理 in 1.0.68 (owner).

## 8. Owner decisions (2026-12-18) and open questions

Decided (see `docs/DECISIONS.md`):
- Release split: 1.0.67 = field fixes, shared core I1–I7, Knowledge Telegram; 1.0.68 = records store, write tools,
  bot templates, SDK, template, Skill, 名片 1.0.0, 拜訪記錄 1.0.0; 1.0.69 = schedules, connections, 開發看板, 官網資訊.
  **Revised later on 2026-12-18 (owner):** 公司 AI 助理 1.0.0 joins 1.0.68, and schedules and connections (C1–C3) move
  with it to 1.0.68 (plus A11); 1.0.69 = 開發看板 and 官網資訊 only.
- The main agent gets read and write to every data app on install; it can be turned off on the Agents page.
- The 拜訪記錄 bot replaces the built-in 業務訪談 bot; old Sales notes are not migrated.
- Card photos: one record per photo, the back side merged automatically by email or phone, a wrong merge split in the
  page.
- One bot per app, with the option of binding one bot to several apps.
- No cross-app links in 1.0.x.
- Pushing the SDK, template and Skill to the external OEP-plugin repo needs a separate owner approval later.
- Confluence is self-hosted Server/Data Center: a personal access token (Bearer) against a base URL the person enters;
  a private CA works through the Windows trust store OEP already uses, with no new gate.
- 官網資訊 collects product information only, refreshed daily, from addresses the person enters in 設定; one product
  record per product page plus a per-refresh change list (new, changed, removed).
- No time guards on app paths: `network.request` (C3) has no total timeout and no stall guard, like the 1.0.67 paths
  (APP_INTAKE_AND_UNATTENDED_JOBS I2); cancel and shutdown end a hung request.
- 公司 AI 助理 (later on 2026-12-18): a 1.0.68 app that asks the company's self-hosted Onyx assistants with the
  owner's Personal Access Token through an app connection, using only the chat endpoints that work with it. Not one
  OEP agent per assistant, no import of answers into Knowledge, no use of the platform's OpenAI-compatible gateway.
  Owner answers the same day: no assistant exposed by default (bulk-expose button), 20 platform sessions kept, app id
  `oep.aiassist`, no dedicated bot in 1.0.68, owner identity accepted with a notice only (no new gate), and the agent
  bridges' ~79 s tool budget kept in 1.0.68 (removed later as a separate core change).
- Uninstall and app data (A10, later on 2026-12-18): `plugin-data/<app>/` is kept by default; an unchecked checkbox
  「同時刪除這個應用程式的資料」 in the uninstall dialog deletes it; the app's connection credentials are always deleted.

Open:
1. **Where tokens are listed** (owner, confirm): app connections (C2, also read-only on the 連接器 page), as the 1.0.69
   (now 1.0.68) plan "connections with token injection" implies, rather than core connectors.
2. **業務訪談 assistants already made** (owner, confirm): A9 only removes the template; existing assistants and notes
   stay untouched.
