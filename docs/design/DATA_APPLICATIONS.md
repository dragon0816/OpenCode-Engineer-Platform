# Data Applications: core framework, SDK, template, Skill and four apps

Design · 2026-12-18 · revision 1 · branch `t3/data-apps-design` (based on `6828c6d`) · no product code.
Owner request of 2026-12-17 (four data apps, agent and bot writes, dogfooding, "OEP grows with the user").
Shares one intake-routing and unattended-job interface with the Knowledge Telegram design
(`t3/knowledge-telegram-design`, `docs/design/KNOWLEDGE_TELEGRAM_INTAKE.md`, not yet written when this was drafted; §3
is the proposal for both).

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

**1.0.67: nothing from this design.** It ships the planned 1.0.65 field fixes (`t3/1066-field-fixes`) so they are not
held back.

**1.0.68: data framework (cores A and B), SDK, template and Skill, plus 名片 1.0.0 and 拜訪記錄 1.0.0**

| # | Core change | Kind |
| --- | --- | --- |
| A1 | **App records store**: `plugin-data/<app>/records.sqlite`, owned and opened only by core. Tables: `records(collection, id, data JSON, person_fields JSON, created_at, updated_at, deleted_at)` and `revisions(rev, batch, collection, id, before JSON, after JSON, actor_kind, actor_id, at)`. Indexes on the fields that `dataSchemas` mark `x-oep-index`. The app id always comes from the grant or job, never from parameters | new |
| A2 | Calls (page and worker): `records.query { collection, where?, search?, orderBy?, cursor? }`, `records.get`, `records.aggregate { collection, groupBy, count\|sum, where? }`, `records.put { collection, data, match? }` (create, or merge into the record whose `uniqueKey` or `match` fields agree), `records.update { id, set }`, `records.delete { id }` (soft), `records.history { collection?, id?, batch?, cursor? }`, `records.undo { rev \| batch }`, `records.purge { id }` (page only). Page event `records.changed { collection, ids, actor }` on the existing bridge `on()` | new |
| A3 | **Person wins**: a field last written by a person (page edit) is never overwritten by an agent, bot, intake or schedule write. The skipped fields are returned as `kept`. The page can still change them, and so can an agent with `records.update { force: true }` when the user asked for it in conversation | new |
| A4 | **Write agent tools**. `components.agentTools[]` accept `records: { collection, action: query\|get\|put\|update\|delete\|history\|undo }`, and core answers them directly, without a worker. Worker-backed tools may declare `writes: true`, and their tool job may then call `records.*` (still no repository writes, network or Git). Every call is one `batch` with `actor_kind agent\|bot` and the agent id | extend |
| A5 | **Access grants**: migration `053_agent_app_access (agent_id, plugin_id, can_write)`, separate from `agent_app_reads`, which stays for repositories. On install, the main agent and the app's bound bots get read and write automatically. Other bots get access through the existing Agents page checkboxes (讀取 / 寫入). This is no new gate: it is the 1.0.66 grant model plus one column | extend |
| A6 | **Dedicated bots from an app**: `components.botTemplates[] { id, name, introduction, instructions, skill }`. Page call `bots.create { template }` creates an ordinary Gateway assistant through the existing agent-template path (`runs/agent-templates.ts`), with the app's Skill, read and write access, and an `app_bots(agent_id, plugin_id)` binding. `bots.list`, `bots.bind { agent }` and `bots.unbind` let the person reuse an existing bot. Linking Telegram uses the existing Telegram page | new |
| A7 | Remove `dataLimit` (128 KiB) and the 32-writes-per-job cap from `data.write`. Paging uses the 256 KiB frame | relax |
| B1–B5 | **Intake routing and unattended jobs, shared with Knowledge Telegram**: §3 | new/extend |

**1.0.69: schedules and connections (core C), plus 開發看板 1.0.0 and 官網資訊 1.0.0**

| # | Core change | Kind |
| --- | --- | --- |
| C1 | **Schedules**: `components.schedules[] { id, worker, every: 15m\|1h\|6h\|1d, label }`. Core runs each one as an unattended job (B2). Page calls `schedules.list`, `schedules.update { id, every?, paused? }` and `schedules.run { id }`. At most one run per schedule at a time: a tick that finds a run still going is skipped, not queued. A tick missed while OEP was closed runs once at start. This generic scheduler replaces nothing for now: the legacy `bi.inboxschedule` stays frozen | new |
| C2 | **Connections**: `components.connections[] { id, label, auth: none\|bearer\|header\|basic, header? }`. Page call `connections.set { id }` opens **OEP's own host-rendered secure dialog**, not the page, for the base URL plus token or user and password. The secret goes to Windows Credential Manager as `OEP/APP/<app>/<id>`, and the URL into core's record. `connections.list` returns `{ id, origin, configured }`, never the secret. `connections.clear { id }` | new |
| C3 | `network.request { connection, path, method?, query?, headers?, body? }`: core builds the URL on the connection's origin, adds the authorization header, follows redirects only within that origin (the header is dropped otherwise), and redacts the secret from the response. The worker never holds the token. The origin the person set is the allowed host, so `outboundHosts` is not needed. The 1.0.x `credentials.use` environment-variable path keeps working for existing apps, but the SDK and Skill no longer teach it | extend |

## 2. Security model

- **Scope.** Every `records.*`, `schedules.*`, `bots.*` and `connections.*` call acts on the calling app only. Core
  derives the app id from the page grant or the job. There is no cross-app call. An agent that needs two apps uses two
  apps' tools.
- **Who may write.** Agents with `can_write` (A5): the main agent and the app's bound bots by default, others by the
  owner's grant on the Agents page. Content is never validated or refused (owner policy): a schema only drives display,
  indexes and tool descriptions.
- **Undo instead of confirmation.** Every write, from a person, agent, bot, intake or schedule, is a revision in one
  batch per page save, tool call or job run. The page's 變更紀錄 lists the batches by actor and offers 撤銷 per batch or
  per record. Undo applies `before`. If the record changed again since, the page shows both versions and 仍要撤銷. Agent
  and bot deletes are soft. Only the page purges. History is kept without a limit.
- **Prompt injection** (an OCR text or a message that tells a bot to wipe data). The worst case is soft deletes and
  edits, all in history and undoable in one click. Person-edited fields (A3) are not overwritten. Bot writes show a
  「bot 變更」 badge on the page until the person opens them.
- **Credentials.** Tokens enter only through OEP's secure dialog (C2) and live in Credential Manager. They never appear
  in chat, the repo, delegate briefs, the page or the worker. Core adds them only on requests to the connection's own
  origin, and redacts them from responses and logs (the existing `markSecret`).
- **Telegram.** Unchanged: the existing account binding and allowlist decide who reaches a bot. The routing of §3 only
  decides which app gets what a bound bot receives.

## 3. Shared interface: intake routing and unattended jobs (gap b, with Knowledge Telegram)

Today an intake rule pins `assistant: <agent id>` at pack time, which an app author cannot know. Intake runs with a
630 s timeout and may ask a choice question in chat. The proposal for both designs:

| # | Core change |
| --- | --- |
| B1 | **Route by binding, not by name.** An intake source `{ type: 'telegram' }` without `assistant` means "the bots bound to this app" (A6 `app_bots`). A photo or file sent to a bound bot that matches exactly one rule of a bound app runs that rule without a question. Several matches keep today's choice buttons. Plain text goes to the bot's conversation, where the bot uses the app's write tools. The pinned-`assistant` form stays for existing packages |
| B2 | **Unattended job**: a worker job core starts without a page (intake, schedule, `jobs.enqueue`). Input `{ trigger: { kind: intake\|schedule\|stage\|tool, … }, settings }`. It may use every worker call (`records.*`, `repo.*`, `documents.ocr`, `models.generate`, `network.request`) and `helpers.run` (today page-only). It runs **without a time limit**: the 630 s intake timeout goes. Cancel and OEP shutdown still end it, and a parked or interrupted run resumes as today |
| B3 | `jobs.enqueue { worker, input, outputs? }` (worker → core): start the next stage as a new unattended job when this one ends successfully. This is how Knowledge drives convert → cards → index unattended |
| B4 | `intake.reply { text }` (worker → core): send one message back to the conversation the intake came from, for example 「已建立 王小明（範例科技）· 可在名片頁修改或撤銷」. Only that conversation. Unattended job progress is listed by page call `jobs.list { since? }` |
| B5 | Generic agent tool `oep_app_submit { app, attachment, rule? }`. The main agent (or any agent with write access) hands a conversation attachment to an app's intake, for example "存這張名片" in main chat. It needs no worker of its own |

Knowledge Telegram uses B1 to B4 with its own rules and stages. The data apps use B1, B2, B4 and B5. Neither design adds
an app-specific branch to core. The `bi` inbox and `inboxApplications` stay frozen as legacy.

## 4. SDK, template and Skill

- **SDK** (`apps/app-sdk`, bundled in OEP and mirrored to the external OEP-plugin repo after the owner approves the
  push): `oep-app new data-app`. `lib/oep-records.js` is the page client for `records.*` plus three plain components: an
  editable table (inline edit, filter, search), a history drawer with 撤銷, and KPI tiles and bar or line charts in the
  OEP tokens. `lib/oep_app.py` gives worker helpers for records, OCR, generate, `network.request` by connection, reply
  and enqueue. The `oep-app preview` fake host gains an in-memory `records.*`, schedules and connections stub, so a page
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

## 5. The four apps (only public SDK and core calls)

**(1) 名片 + 組織圖 `oep.cards` (1.0.68).** Collections: `companies { name, aliases[], domain }` and
`people { name, name_en, company_id, title, department, phones[], emails[], address, card_files[], reports_to,
rank, notes }`. The intake rule takes JPEG, PNG and HEIC from the cards bot (B1) or `oep_app_submit` (B5). The worker
runs `documents.ocr` and then `models.generate`, which returns the fields as JSON. It keeps the photo under `files/`
and calls `records.put` matched on email, then phone, then name plus company, so a second card of the same person
merges and person-edited fields stay (A3). It creates the company if it is missing. It guesses `rank` and
`reports_to` from the title only while they are empty, and ends with `intake.reply`. The page has three tabs:
- **名片**: a table, and a detail view with the photo, every field editable.
- **組織圖**: pick a company. The tree is drawn from `reports_to`. Drag a node to change its manager, edit a node in
  place, and see the unplaced people in a side list.
- **變更紀錄**.

Tools: `oep_cards_find`, `oep_cards_get`, `oep_cards_put`, `oep_cards_update` (declarative) and `oep_cards_org`
(a worker tool that returns one company's tree). The bot template is 名片助理.

**(2) 拜訪記錄 `oep.visits` (1.0.68, built by OEP's agent).** Collections: `customers { name, industry, contact,
stage: 接觸|需求|提案|報價|成交|暫停 }` and `visits { customer_id, date, attendees, purpose, summary, next_steps,
next_date, stage_after }`. It is fully declarative, with no worker. The bot template 拜訪記錄 bot asks for missing
fields one or two at a time and writes as soon as it has a customer and a date (no confirmation step, per the owner).
Later answers update the same visit. The page has:
- **儀表板**: visits per week, customers per stage, overdue next steps, and customers not visited in 30 days.
- **表格**: visits and customers, editable.
- **變更紀錄**.

**(3) 開發看板 `oep.devboard` (1.0.69).** Connections `gitlab` (`header: PRIVATE-TOKEN`) and `confluence` (`bearer`;
`basic` for a Cloud email plus token). A schedule, `1h` by default, fetches through C3 and upserts by external id.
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

**(4) 官網資訊 `oep.website` (1.0.69).** Connection `site` (`auth: none`; the person sets the site URL). A daily
schedule reads `sitemap.xml`, or the listed pages, and stores `pages { url, title, hash, text, changed_at }`. On a
change, `models.generate` updates `items { kind: news|product|event, title, date, url, summary }` and adds
`changes { url, at, summary }`. The page has a dashboard (latest news, product list, change timeline) and tables. It
has no bot of its own: the main agent queries it with the read tools.

## 6. Tests and acceptance (synthetic data only)

- **Core unit tests**: records CRUD, query and aggregate, `uniqueKey` merge, person wins, history, undo per revision
  and per batch, undo after a later change, soft delete and purge. Grants (a write tool without `can_write` is
  answered `runtime-forbidden`). The bot binding and B1 routing run on the fake Telegram transport, with one match, two
  matches and plain text. Unattended jobs run past 630 s on a fake clock, plus cancel and resume, `jobs.enqueue`
  chains and `intake.reply`. Schedules on a fake clock cover skip-while-running and missed-at-start. Connections use a
  fake token `tok-SYNTHETIC-0000`, which must never appear in worker env, frames, results, logs or the page, plus a
  redirect to another origin. Knowledge Telegram reuses the B tests.
- **SDK**: `new data-app`, then `validate`, then `pack` in CI. Preview-host fixtures. Template worker tests.
- **App tests**: about 12 synthetic card PNGs rendered by the test, with fake names on 範例科技 and example.com
  addresses. OCR is mocked in CI, plus one live OCR run on a synthetic card. Fake GitLab and Confluence HTTP servers
  serve fixture JSON, and a local static site with synthetic pages and a sitemap stands in for the website.
- **End to end**, in an isolated OEP profile with the fake Telegram transport, never the real bot:
  1. A card photo to the cards bot gives a record and a reply. A second card merges into it.
  2. Edit the org chart, send a new card, and check that the edit is kept.
  3. The main agent writes through `oep_cards_update`. Undo it on the page.
  4. A visit conversation with the visits bot. The dashboard updates.
  5. A devboard and website schedule run against the fakes.
- **Owner acceptance**: inside OEP, the main agent (Gateway) follows `oep-plugin-developer`. It runs
  `oep-app new data-app`, then builds 拜訪記錄, then runs `validate`, `pack` and install through the UI. It creates the
  bot, records two visits in conversation and shows the dashboard in zh-TW and en, and one 撤銷 works. This joins the
  standing Application acceptance. Record the provider, the package SHA-256 and every failure code.

## 7. Estimate (AI-agent time, no human buffers)

| Step | Time |
| --- | --- |
| A1–A3 records store, calls, history, undo, person wins, tests | 2.5 h |
| A4–A5 write tools in Gateway, helper MCP and broker, grants migration, Agents page column | 1.5 h |
| A6 bot templates and binding | 1 h |
| B1–B5 routing and unattended jobs (shared; cut in half if Knowledge Telegram builds it first) | 2 h |
| SDK: records client and components, Python helpers, preview host, `data-app` template | 2 h |
| Skill rewrite and references | 0.5 h |
| 名片 + 組織圖 app (OCR flow, merge, org-chart editor) | 3 h |
| 拜訪記錄 by OEP's agent (acceptance run plus fixes back into the SDK or Skill) | 1.5 h |
| Review round (Gemini) and fixes, 1.0.68 build | 1 h |
| C1–C3 schedules and connections, tests | 2 h |
| 開發看板 app with fake servers | 2 h |
| 官網資訊 app | 1.5 h |
| Review round and fixes, 1.0.69 build | 1 h |
| **Total** | **≈ 21.5 h** (1.0.68 ≈ 15 h, 1.0.69 ≈ 6.5 h) |

## 8. Open questions for the owner

1. **Default write access.** Should the main agent get read and write to every data app automatically on install
   (recommended, matches 「主智能體可查詢與寫入」), or only after a checkbox on the Agents page?
2. **業務訪談 built-in bot.** After 拜訪記錄 ships, should the built-in template be retired in favour of the app's
   bot? Recommended: yes. Old Sales notes stay where they are, with no migration.
3. **Where tokens are listed.** GitLab and Confluence as app connections (recommended; they also appear read-only on
   the 連接器 page), or as core connectors that agents can also use through MCP? Also: is Confluence Cloud (email plus
   API token) or Server/Data Center (personal access token)?
4. **Card photos.** One card per photo, with the back side merged by the email or phone match (recommended), or should
   the bot pair front and back photos explicitly?
5. **Website.** Which site URL or URLs, which information matters (news, products, events, job openings), and is daily
   refresh enough?
6. **Bots.** One bot per app (recommended, the owner's "domain specialist" model), with the option of binding one bot
   to several apps?
7. **Cross-app links.** Visits referring to people in 名片. Recommended: not in 1.0.x. Attendees stay free text, and
   the agent queries both apps.
8. **External OEP-plugin repo.** Approve pushing the SDK, template and Skill mirror there after 1.0.68 passes review.
9. **Release split.** Is 1.0.68 = framework plus 名片 plus 拜訪記錄, and 1.0.69 = schedules, connections and the two
   dashboards (recommended), acceptable, or should everything wait for one release?
