# Knowledge-Base Application independent of the OEP core

> **Status: superseded** (2026-12-17) by [KNOWLEDGE_PIPELINE_APP](KNOWLEDGE_PIPELINE_APP.md) after the owner re-scoped Knowledge to a minimal pipeline; kept as background and as the checklist for removing the legacy code.

Design · 2026-12-17 · branch `t3/kb-independence-design`, based on `21875fc` (head of `t3/compact-kb-builder-header`,
not merged to main; main is at `6d5cad5`, OEP 1.0.65) · no product code changes · target **OEP 1.0.66**, Knowledge-Base
**1.3.0** · revision 2 after the Gemini design review (§10)

## 0. Decision, boundary and summary

**Owner decision (2026-12-17).** Knowledge must be completely independent of OEP, including the Skills it uses
(「Knowledge的東西應要完全獨立於OEP包含裡面使用到的skill」). Everything moves in one go before OEP 1.0.66, not
incrementally.

**Boundary (owner clarification, same day).** 「knowledge application 的東西只有跟OEP溝通介面和安裝有關其他都要獨立」.
The Knowledge-Base Application shares exactly two things with OEP:

1. **The communication interface.** The versioned API between the Application and OEP. In this document it has two
   transports: the existing **page bridge** (MessagePort between the Application's page frame and the workbench) and a
   new **service channel** (pipe between the Application's backend process and OEP).
2. **Installation.** The `.oepapp` package, install, update, rollback and uninstall, the manifest, its permissions and
   the compatibility checks (`oepCompatibility`, the interface version range).

Everything else lives in the Application: logic, UI, help, Skills, prompts, i18n strings, data handling, tests and
build scripts. The earlier idea of growing a broad set of generic core services is dropped. Every place where the app
needs OEP is one narrow interface call, justified in §3.

**Terms used below.**

- **Core**: OEP itself (`apps/adapter`, `apps/web`, `apps/launcher`, `apps/desktop`, `packages/*`, `workers/*`).
- **App**: the Knowledge-Base Application `oep.kb-sources` (source in `plugins/kb-sources`, shipped as
  `Knowledge-Base.oepapp`).
- **Service**: the app's backend process (new). It runs the code that today runs inside the adapter.
- **Worker**: the app's existing Python document worker (`document.py`), run per job in an isolated sandbox.
- **BI**: the frozen BI Knowledge Application 1.9.8 (`oep.bi-knowledge`), shipped as vendored bytes.
- **I/I**: "interface or installation", the only things core keeps for Knowledge.

**Summary of the recommended architecture.**

- The app gains a **Node/TypeScript service** (one long-lived process per enabled app, started by core with the Node
  runtime OEP already ships, in a new **service mode** of the worker sandbox: a persistent AppContainer profile, a Job
  object that lets it run `git.exe`, no network, file access only to its own data folder and the knowledge-base
  folders the owner bound, granted through an asynchronous ACL ledger). About 1 MB of Knowledge code moves into it
  almost unchanged; only its imports of core modules become interface calls.
- Core keeps a **service API 1.0** of 19 host calls (model with turn metering, external helpers, worker jobs, outbound
  HTTPS and Git with credentials kept by core, Git signing, secrets, folder pick, schedule, channel reply and notices,
  notify, navigation, publish consent, agent grants, the edition event, page push, file handles) and 10 calls into the
  app (start, migrate, stop, page call relay, tool guidance, tool call, grant catalog, knowledge provider, intake
  delivery, schedule fire). The page bridge 1.1 gains `service.call`, pushed events and binary handles, and loses the
  ~60 `bi.*` engine methods. The App SDK's knowledge methods for other Applications stay, answered by the app (Q10).
- The main assistant keeps answering with citations: the app **contributes agent tools** under the existing names
  (`oep_knowledge_ask`, `oep_bi_query`) with today's result shapes, and writes the per-turn guidance (granted bases,
  web-search branch, whether the BI query is offered); core routes calls with the turn's model and metering.
- Existing data is **adopted by core-side extraction**: core checkpoints its databases, copies only the Knowledge tables
  and rows into a staging folder, and the app imports from there; core's originals stay untouched for rollback.
- Frozen BI keeps working by **running its page against the app's service** (option C in §6, owner decision).
- Estimated **162.5 agent-hours** of work in 14 steps (§8); with parallel agents the critical path is about 95 hours.
- 12 owner decisions are listed in §9, each with a recommendation.

## 1. Inventory

All sizes are bytes at `21875fc` (`wc -c`). "pk" is `packages/knowledge/src`. Classes:

- **App**: Knowledge logic, UI, text or data. Moves into the app.
- **I/I**: interface or installation. Stays in core, reshaped to the narrow contract.
- **Not Knowledge**: a core feature that only lives in Knowledge files today (for example Workflow cards or the web
  reader's document conversion). It is untangled and stays with its real owner. It is listed so the move does not
  break it; it does not grow core.
- **Owner**: cannot sit cleanly on either side without an owner choice; see §9.

### 1.1 Backend: `apps/adapter/src/bi/*` (23 files, 427,088 B)

| Module | Size | Purpose | Callers | Depends on | Class |
| --- | --- | --- | --- | --- | --- |
| `document-extraction.ts` | 211,869 | The whole build: convert, extract, review, benchmark, repair, workspaces, convert Skills, authoring projects; owns `bi-documents.sqlite` and `kb-sources-documents.sqlite` | main, bi/*, `knowledge-sources/service`, `plugins/runtime`, `runs/workflow-authoring` (one constant), `telegram/progress` (type) | pk store/ingest/ask/snapshot/bi, launcher paths and knowledge runtime, `http/review`, `knowledge-attachments`, `runs/{attachments,workspace,workspace-write,assistant-project-folders,delegation-ledger}` | App |
| `service.ts` | 31,319 | `BiService`: Telegram/delegation inbox, intake reasons, paused notices | main, `bi/dispatch`, `telegram/{router,service}`, `runs/delegation` | channels, `http/{messages,review}`, `plugins/intake`, pk | App |
| `convert-bundle.ts` | 27,891 | Chunks converted documents into bundles and markers | bi/*, `telegram/progress` | `runs/{attachments,capability-library,workspace}` | App |
| `document-validation.ts` | 18,469 | Validates candidates and evidence quotes | bi/* | `contracts/evidence`, pk bi | App |
| `workspaces.ts` | 15,298 | Stage settings, domains, question sets, assist audit (`plugin-data/<app>/workspaces.sqlite`) | bi/* | launcher knowledge, `runs/{workspace,delegation-ledger}` | App |
| `working-repository.ts` | 13,038 | Reads a working-repository export | bi/*, `plugins/runtime` | pk repository | App |
| `domain-packs.ts` | 12,516 | Domain packs, Skills and analyses | bi/* | pk bi | App |
| `dispatch.ts` | 11,717 | Queues inbox jobs | `telegram/service` | `runs/{dispatcher,work-items}`, pk scheduler | App |
| `source-batch.ts` | 9,215 | Converts a picked folder file by file (spawns `workers/files/walk_sources.py`) | `plugins/runtime` | launcher paths | App |
| `card-markdown.ts`, `review-card-markdown.ts`, `conversion-markdown.ts` | 8,434 / 7,492 / 2,560 | Card and review Markdown | bi/*, main | pk | App |
| `pipeline-benchmark.ts` | 8,313 | Benchmark, including the batch helper path (step 3) | bi/* | pk ask/retrieval, `opencode/knowledge-model` | App |
| `assist.ts`, `assist-types.ts` | 7,255 / 1,390 | 「請 AI 幫我修」 and classification | bi/* | pk ask | App |
| `repair-passages.ts` | 7,156 | Passages for the repair step | bi/* | pk retrieval | App |
| `pipeline-settings.ts`, `domain-dashboard.ts`, `working-deletions.ts`, `source-ownership.ts` | 6,033 / 4,980 / 3,113 / 3,794 | Settings, dashboard, pending deletions, `bi_source_ownership` | bi/*, telegram | pk | App |
| `document-worker.ts` | 8,338 | Spawns `workers/bi/worker.py` (which imports `plugins/bi-knowledge/payload`) | bi/*, **`opencode/web-read`, `launcher/rendered-read`, `runs/{document-recognition,workflow-authoring}`** | launcher, `runs/external-sources` | **Not Knowledge** (core document reading); the app keeps its own conversion in its worker |
| `document-ocr.ts`, `windows-ocr.ts` | 4,092 / 2,806 | OCR options and the Windows OCR helper | bi/*, `plugins/python` (worker RPC), `runs/{business-card-read,document-recognition,python-sandbox,builder}`, `http/capabilities` | launcher | **I/I** for the worker's existing `ocr.*` RPC methods; otherwise Not Knowledge |

### 1.2 Backend: other adapter modules

| Module | Size | Purpose | Class |
| --- | --- | --- | --- |
| `knowledge-sources/{service,git,folder}.ts` | 26,557 / 28,429 / 13,791 | Source bindings, Git and folder sources (`sourceVaultPrefix 'kb-src-'`) | App |
| `knowledge-sources/` knowledge-server client and connection (2 files) | 49,164 / 30,134 | Knowledge-server connections, live updates, certificate pinning, Marketplace tickets, credential `OEP_KB_SERVICE_<hash>` | App (protocol, UI flow) + **I/I** (`net.request` with credential and pin, §3) |
| `knowledge-git/{publisher,subscriber,git,state,tree}.ts` | 58,934 | Publish to Git, legacy subscriptions, `GitRunner` | App (local Git, state) + **I/I** (`git.remote` for network operations with credentials) |
| `knowledge-attachments/*` | 40,430 | `knowledge-attachments.sqlite`, images, scan | App |
| `knowledge-local.ts` | 4,000 | Local editions (`knowledge-local.json`) | App |
| `http/{bi-documents,knowledge-local,knowledge-portable,knowledge-git,review}.ts` | 1,332 / 4,934 / 2,849 / 6,738 / 7,331 | Knowledge HTTP helpers; about 25 `/api/knowledge/*`, `/api/capabilities/knowledge/*`, `/api/settings/knowledge`, `/api/classification/vault` routes are inline in `main.ts` (261,721) | App (become service methods behind `page.call`) |
| `share-platform/knowledge.ts`, `share-platform/portable-dataset.ts` | 5,173 / 5,301 | Knowledge packages (`.oepkb`) on the share platform | App (format, flow) + **I/I** (`net.request` with the Marketplace credential) |
| `runs/external-delegations.ts` (29,637) — `biConversion()`, `biHelperRun()`, `biHelperReason()`, `biExtractionTimeout`, `biAnswerTimeout`, `BiHelperOperation`, `BiHelperReason` | ~6,000 of it | Staged helper run for Knowledge stages (step 3) | **I/I**: generalized as `helpers.list` / `helpers.run` (§3.4); prompts, timeouts formula and operation names move to the app |
| `opencode/knowledge-first.ts`, `bi-query-skill.ts`, `knowledge-mcp.ts` | 2,237 / 1,897 / 170 | Guidance prompts and the tool server name | App (text) + **I/I** (tool name) |
| `opencode/knowledge-model.ts` | 3,936 | Grounded-answer model call; also used by `opencode/ocr-vision` | App copy for Knowledge; the `ocr-vision` use is Not Knowledge |
| `opencode/broker-mcp.ts` (17,176), `opencode/permissions.ts` (10,066), `http/chat.ts` (297,441), `tool-groups.ts`, `web-tools.ts` | — | Register `oep_knowledge_ask` / `oep_bi_query`, execute them, add edition citation labels, mention them in tool guidance | **I/I** (agent tool contribution, §4); the Knowledge parts of `chat.ts` (~3,800–3,900) move |
| `apps/launcher/src/knowledge.ts` | 7,370 | Knowledge runtime: `KnowledgeAsk`, `queryBi`, `knowledge-gateway.jsonl` audit | App (uses `llm.complete`) |
| `plugins/package.ts` (`inboxApplications`, `knowledgeEditionActivated`), `plugins/runtime.ts` (`biAccess`, `biPlugin`, `builderPageVersions`, inbox owner/status, ~60 `bi.*` methods), `plugins/knowledge.ts` (8,764) | — | Hard-coded Knowledge app ids and the builder engine on the bridge | **I/I**: replaced by declared manifest components and `service.call`; the `bi.*` methods leave core (except under BI option A) |
| `plugins/{registry,python,http,network,intake,intake-store,events,event-store,zip,schema}.ts` | — | Application host | **I/I** |
| `telegram/{service,router,inbox,channel-migration,progress}.ts`, `channels/{accounts,catalog}.ts`, `runs/delegation.ts` (`targetAgentId === 'bi'`), `runs/scheduled-task-store.ts` | — | Bot transport and accounts (`telegram-bi`), the `bi` lane, delegation to the `bi` assistant | **I/I** for transport and routing by manifest (`intake.deliver`, `channel.reply`); the `bi` lane logic, `/supplement`, `/status`, progress texts and paused notices are App |
| `main.ts` import of `tests/fixtures/knowledge/gold.ts` | — | A test fixture in production (demo/benchmark route) | App (removed from core) |

### 1.3 `packages/knowledge/src` (27 files, 281,695 B)

Nothing imports it as a package; about 60 adapter files, the launcher, the knowledge server, 6 scripts and about 70
test files use relative paths.

| Module | Size | Class and note |
| --- | --- | --- |
| `store.ts` | 103,674 | App for Knowledge vaults. **Not Knowledge** for the Workflow-card vaults it also stores (`workflow_source_blobs`, `sales-notes`). **Owner** (Q2) |
| `ask.ts`, `retrieval.ts`, `browse.ts`, `benchmark.ts`, `card-review.ts`, `introduction.ts`, `ingest.ts`, `ingest-migrations.ts`, `convert-aep.ts`, `repository*.ts`, `jobs/scheduler.ts`, `git/edition.ts`, `git/sshsig.ts`, `bi/{attachments,dashboard,domains,query,schema-template,ownership}.ts` | ~150,000 | App. Exceptions inside them: `ingest_jobs` / `notification_intents` tables used by Telegram, the channel store in `bi/ownership.ts` used by scheduled tasks, `isLocalAbsoluteFolder` in `repository-files.ts` used by capabilities and project folders, `sourceUploadLimit` used by `plugins/runtime` — Not Knowledge, they stay in core files |
| `snapshot.ts` | 9,333 | Snapshot schema: App. `canonical`, `sha256`, `identifier`, `digestPattern`: Not Knowledge (used by external helpers, Workflows, the knowledge server); they move to a core utility module, the app keeps its own copy |
| `portable.ts` | 17,051 | `.oepkb` format: App. `portableLimit` and the sensitivity scan (imports `scripts/phase0/secret-scan.mjs`) are also used by capabilities and the share platform: Not Knowledge |
| `bi/link-intake.ts` | 5,870 | SSRF-safe fetch (`pinIpv4`, `readApprovedLink`); used by MCP OAuth discovery, custom MCP and the plugin network: **I/I** (it is the engine behind `net.request`); moves to `plugins/network` |
| `workflow-cards.ts`, `workflow-source.ts` | 3,741 / 1,474 | Workflow cards (sales interview bot, Workflows): **Not Knowledge** (Q2) |

### 1.4 Web UI (`apps/web/src`)

- **Already bundled into the app page** by `scripts/plugins/application-ui.mjs` from `plugins/shared-ui`, but the
  sources still live in core and the shell loads them too (every file ships twice): `bi-builder.js` 211,877,
  `knowledge-sources.js` 80,645, `bi-markdown-editor.js` 28,614, `bi-candidate.js` 20,663, `bi-inspection.js` 17,298,
  `bi-convert.js` 9,855, `bi-source-passage.js` 8,009, `bi-documents.js` 7,954, `knowledge-attachment.js` 7,793,
  `conversion-markers.js` 3,655, `bi-publication.js` 3,029, `bi-candidate-discard.js` 2,960,
  `bi-benchmark-review.js` 1,511, `bi-candidate-counts.js` 788 — together 404,651 B. **App.**
- **Shell-only Knowledge UI**, not in any app bundle: `knowledge.js` 21,965 (能力 → 知識 tab), `review.js` 36,629,
  `card-review.js` 22,497, `bi-review-markdown.js` 3,922, `knowledge-browser.js` 16,234, `knowledge-git.js` 18,773,
  `knowledge-quality.js` 15,262, `knowledge-export.js` 3,176 — 138,458 B. **App** (new app pages, §4.4). The Knowledge
  flows inside `share-platform.js` (58,927, otherwise share/Marketplace) are App; the rest stays.
- **Shared, stays**: `i18n.js`, `markdown.js`, `pdf-preview.js` (also chat media and Office preview),
  `document-preview.js`. The app bundles its own copies (pdf.js already is).
- **Not Knowledge despite the name**: `builder-review.js` (Skill/Workflow builder), `office-preview.js`,
  `document-preview-page.js`.
- **I/I**: `app-frame.js`, `app-bridge-host.js` (the page host), `plugins.js` (minus `openBiBuilder`, the legacy builder
  for packages without page code, which the 2026-12-11 decision scheduled for removal in 1.0.62).

### 1.5 Skills and prompts

- `apps/adapter/default-skills`: none of the 40 entries is Knowledge-specific (`hermes-grounded-citations` is about
  citations in general). Nothing moves.
- Already in the app: `payload/convert-skill/SKILL.md`, `payload/convert-template/SKILL.md`. But core reads them from the
  plugin source tree (`bi/document-extraction.ts` reads `plugins/bi-knowledge/payload/convert-skill/SKILL.md` and
  `plugins/kb-sources/payload/convert-template/*`; `runs/workflow-authoring.ts` reads converter files from
  `plugins/bi-knowledge/payload`). After the move only the app reads its own payload; Workflow authoring gets its own
  copy (Not Knowledge).
- Prompts that move into the app: knowledge-first guidance, BI query instructions, the grounded-answer and verification
  prompts (`ask.ts`, `knowledge-model.ts`), the extraction, benchmark (`benchmarkInstructions`,
  `benchmarkBatchInstructions`) and repair prompts, the helper task texts in `external-delegations.ts`, the domain-pack
  analyses.
- `skills/oep-plugin-developer` says `bi.*` is reserved for the bundled BI app: its text changes (I/I documentation).

### 1.6 Help, i18n, tests, build

- **Help** (`docs/help/usage/`): `knowledge-build.md` 32,548, `knowledge-browse.md` 4,723,
  `knowledge-extraction-helpers.md` 3,784, `knowledge-review.md` 3,323, `knowledge-quality.md` 1,648,
  `knowledge-answers.md` 1,478, `telegram-intake.md` 3,869 — 51,373 B. **App.** Pages that only mention Knowledge
  (`applications`, `assistants`, `capabilities`, `sales-interview`, `schedules-jobs`, …) stay and link to the app's help.
- **i18n**: about 1,190 keys per locale in Knowledge namespaces (`biBuilder.` 368, `kbSources.` 283, `knowledge.` 140,
  `review.` 129, `biDocument.` 56, `biConvert.` 54, `biMarkdown.` 36, `quality.` 36, `cards.` 31, `biOcr.` 26,
  `attachments.` 20, `biSource.` 11) plus about 220 Knowledge keys inside shared namespaces (`server.*`, `preview.`,
  `share.`, `chat.`, `jobs.`). **App**, except the few the shell keeps for generic messages (for example "the knowledge
  base Application cannot run").
- **Tests**: 39 of 183 contract files, 28 of 154 e2e files, 5 integration files and 1 quality file touch Knowledge;
  fixtures in `tests/fixtures/knowledge/` (~35 files), `fixtures/plugin-sdk/knowledge/`, `fixtures/upgrade/*knowledge*`.
  **App**, except the tests of the host and interface (`plugins`, `plugin-runtime`, `application-*`, `frozen-applications`,
  `upgrade-rollback`), which stay and gain contract tests (§8).
- **Build**: `scripts/plugins/{bi,application-ui}.mjs`, `scripts/knowledge/*` (benchmark, inspect, migrate,
  verify-aep-bi), `workers/bi/worker.py`, `workers/files/walk_sources.py`. **App** (the app gets its own build that
  produces the `.oepapp`; core's release script only takes the built package and the frozen BI bytes).

### 1.7 Knowledge server program (`apps/kb-server`, 130,279 B) and its contract

A separate program installed on a server machine (Git hosting, accounts, push scanning, certificates). It is not part of
the OEP desktop process. It uses `snapshot.canonical/sha256`, `bi/attachments` and `portable` from pk, and shares
`packages/contracts/src/kb-server.ts` (9,600) with the share-platform connection. **Owner** (Q6): recommended App
(moved under the app's source tree with its own build and release), with the contract file split into the part core's
Marketplace sign-in needs and the part only the app uses.

### 1.8 Totals

| Area | Bytes moving to the app |
| --- | --- |
| Adapter `bi/*` (minus document reading) | ~412,000 |
| Other adapter Knowledge modules | ~265,000 |
| `packages/knowledge` (minus utilities and Workflow cards) | ~255,000 |
| Web UI | ~543,000 |
| Help | 51,373 |
| i18n | ~1,400 keys × 2 locales |
| Knowledge server (if Q6 = move) | 130,279 |

### 1.9 Core callers and contracts added in revision 2

| Item | What touches Knowledge | Class |
| --- | --- | --- |
| `apps/app-sdk` (`src/{cli,pack,preview}.ts`, `lib/app-bridge.js`, templates) and the published SDK contract (`tests/fixtures/plugin-sdk/contract.json`, `manifest.schema.json`, `skills/oep-plugin-developer/references`) | offers third-party Applications `knowledge.editions.list`, `knowledge.cards.list`, `drafts.create`, `reviews.propose` (edition + cards), `reviews.status`, `publish.request` and the event `knowledge.edition.activated` (`plugins/runtime.ts` around 1080–1225, `events.ts:94–120`, `package.ts:143–150`, `preview.ts:36–68`) | **I/I** (a published contract): names and checks stay in core, answers come from the app through `provider.call` (§3.2, Q10) |
| `runs/external-sources.ts:263–279` | helper input citations read `vaultClassification` and `externalCitation` from the store | I/I: `provider.call { op: "citation" }` |
| `http/chat-proposal-plans.ts:20–164`, `apps/web/src/chat-proposals.js` | chat proposals offer `.oepkb` import and Git subscribe routes of the Knowledge capabilities | I/I: proposals stay, their target becomes `nav.open` to the app page |
| `runs/workflow-service.ts:121–146` | Workflow cards use `reviewStore.upsertWorkflowCard` and `LocalKnowledgeEditions.markLocal` | Not Knowledge (Q2) |
| `knowledge-git/git.ts` utilities (`findGit`, `classify`, `redact`, `remoteLocation`, `GitCredential`) | imported by `runs/{chat-proposals,git-references,project-panel-git,project-repository}.ts` and `agent-plugins/git.ts` | Not Knowledge: extracted to a core Git module in S4; the app keeps its own copy |
| `runs/doctor.ts` (knowledge checks), `http/pdf-assets.ts`, 42 `bi-*`/`knowledge-*`/`review-*` codes in `http/messages.ts` | Knowledge diagnostics, original-PDF assets, error texts | App (doctor checks become an app-reported health item; texts move to app i18n) |
| `/api/settings/knowledge` (`web_knowledge_settings`: `toolbox`, `atlas_url`), `apps/web/src/app.js` settings, `chat.ts` Knowledge button | `toolbox` switches the chat's knowledge tools | `toolbox` I/I (Q12); `atlas_url` App |
| `web.sqlite` `kb_git_*` tables (`030_kb_git.sql`), `scheduled_bi_legacy*`; `telegram.sqlite` `bi_sources`, `bi_source_ownership`, `bi_config`, `bi_schedules`, `bi_occurrences` | Knowledge data in core databases | App data, adopted by core extraction (§5) |
| `scripts/windows/data-migrations.ts` (`knowledge.sqlite` schema), `scripts/help/build-help.mjs` (validates help `ui-paths` against `apps/web` and its catalogs) | build and upgrade scripts | scoped in S4, S7 and S9 |

## 2. App backend runtime

### 2.1 How an `.oepapp` runs backend code today

- **Package and manifest.** A zip with `manifest.json` (`format: "oep.app/v1"`), payload files listed with size and
  SHA-256, verified by `plugins/package.ts` (`parseManifest`, `verifyPackage`; strict: unknown keys are refused).
  `oepCompatibility` is a SemVer range checked at preview, install and start (`registry.ts`). Components:
  `pythonWorkers`, `pages` (with optional `ui` page code, bridge range `^1.0`), `intake`, and `skills`, `workflows`,
  `dataSchemas`, `panels`, `reviewTypes`, `collections`. **`skills` and `workflows` are only validated as files today;
  nothing installs them into agents.**
- **Permissions.** `operations` (for example `worker.run`, `review.submit`, `publish.request`), `workers`,
  `modelBroker: approved-gateway`, `sourceBroker: approved-sources`, `intakeSources`, `credentialNames`,
  `outboundHosts`, `knowledgeBases`, `dataScope`. Shown in the install and update consent; a permission change needs
  fresh consent (`samePermissions`).
- **Python workers.** One process per job (`plugins/python.ts` `runPythonJob`): an embeddable Python 3.12 staged with
  the payload and declared dependencies, started through `scripts/windows/plugin-job.py` in an AppContainer with a Job
  object (memory and CPU limits, kill on close), no network, a private scratch folder, the manifest's `timeoutMs`.
  It talks to core over stdin/stdout JSON-RPC frames: `ocr.*`, `convertAsset`, `network.request` (declared
  `outboundHosts`, pinned IPv4, TLS, no redirects, size caps).
- **Page.** `ui/index.html` in a sandboxed iframe with an opaque origin and a strict CSP, talking to core only through
  the page bridge 1.0.0 (MessagePort, JSON-RPC-like, per-method schema, 256 KiB JSON and 16 MiB bytes per message, 64
  calls in flight). Bridge methods are runtime methods checked against the manifest in `runtime.call`.
- **What is not in the app.** The engine: the ~60 `bi.*` bridge methods run `DocumentExtraction`, `KnowledgeSources`,
  the store, review, publish, Git, the knowledge server, the inbox, the scheduler and the main assistant's Q&A inside
  the adapter process, with the adapter's full rights. `biAccess` lets only the two first-party ids call them.

### 2.2 What is missing to host the moved backend

| Gap | Today | Needed |
| --- | --- | --- |
| Long-lived backend | Python jobs only, one process per job | A service process that owns stores, runs pipelines, serves page calls, agent tools and intake |
| Language | Python worker | The moved code is ~1 MB of TypeScript (§2.3) |
| Calls from core into the app | none (core calls its own engine) | page relay, agent tools, intake, schedules, lifecycle |
| Contributions to agents | none (`skills` unused) | agent tools, guidance text, Skills |
| Help pages from the app | none | help topics in the package |
| Interface version for backend code | bridge `^1.0` for pages only | service API range in the manifest |
| Data migration on update | none for app data | a migrate step before the new version serves calls |

### 2.3 Options for the backend language

| | **N. Node/TypeScript service** (recommended) | P. Python service | W. No service; everything as Python jobs plus page logic |
| --- | --- | --- | --- |
| Port effort | Mostly moving files and replacing core imports with interface calls; stores keep `node:sqlite` | Rewrite ~1 MB of TypeScript and its tests | Rewrite, plus state that must survive between jobs has nowhere to live |
| Runtime shipped | The Node runtime OEP already runs the adapter with (Electron with `ELECTRON_RUN_AS_NODE=1`) | The embeddable Python 3.12 already staged for workers | same |
| Risk | Low: same code, same tests | High: behaviour drift in extraction, validation, benchmark | Highest |
| Long tasks, inbox, schedules | Natural | Natural | Not possible without core doing it, which breaks the boundary |

**Recommendation: N.** Python workers stay for what they do today (convert, OCR, extract a chunk). The service starts
them through `jobs.start`, as the page does now.

### 2.4 Process model and lifecycle

- **Manifest** (installation contract):

  ```json
  "components": { "services": [ { "id": "oep.kb-sources.service", "version": "1.0.0", "runtime": "node",
    "entry": "service/main.mjs", "api": "^1.0" } ] }
  ```

  One service per app. `entry` is a single bundled ES module (esbuild; no `node_modules` at run time) listed in
  `manifest.files` like every payload file, so the package digest and install consent cover it.
- **A service mode of the job wrapper.** Today's `scripts/windows/plugin-job.py` is built for one short job: a
  disposable AppContainer profile created and deleted per run, LPAC (`ALL_APPLICATION_PACKAGES_POLICY_ATTRIBUTE=1`),
  the profile folder denied for writing (`DENY_WRITE` on `AC` and `AC\Temp`), and `ActiveLimit = 1` in the Job (no
  child processes). A long-lived service that runs `git.exe` and keeps folder ACLs across restarts does not fit, so the
  wrapper gets a second mode, `service`:

  | | Job mode (workers, unchanged) | Service mode (new) |
  | --- | --- | --- |
  | AppContainer profile | created and deleted per run | **one persistent profile per app** (`oep.app.<first 16 hex of sha256(id)>`), created on first start, deleted on uninstall; its SID is stable, so ACLs on bound folders survive restarts and updates |
  | Child processes | `ActiveLimit = 1` | no `ActiveLimit`; breakaway forbidden, kill on Job close, so `git.exe` runs inside the Job and dies with the service. This removes a limit; it adds none |
  | `TEMP`, `TMP`, `LOCALAPPDATA` | profile `AC\Temp`, denied for writing | `plugin-data/oep.kb-sources/service/tmp` (read/write for the app SID only), used by `node:sqlite` and Git |
  | LPAC | yes | **open: Q11.** Under LPAC the service cannot read the Node runtime (OEP's install folder) or Git's install folder unless each is granted to its SID; Git under `Program Files` cannot be granted by a per-user OEP. Recommended: a regular (non-LPAC) AppContainer, which reads only what Windows grants to all app packages (system folders, `Program Files`), plus an explicit read grant on OEP's install folder made by the installer. S0 measures both |
  | Network | none | none |

- **One process per enabled app**, started by core when OEP starts (the app has intake and schedules) and kept running
  while the app is enabled. No idle shutdown, so no new time limit.
- **Start.** Core stages the service bundle read-only, starts it in service mode with a pipe on stdin/stdout, and
  sends `app.start { apiVersion, appVersion, dataDir: <handle>, locale, oepVersion }`. The service answers with its
  `ready { api, methods }`. Core accepts calls for the app only after `ready`.
- **Update** (import of a newer `.oepapp`, same consent as today): stop the old service (`app.stop`, then the Job is
  closed), install, start the new one with `app.migrate { from, to }` before `ready`. Rules for the app's migrate:
  schemas within one MAJOR.MINOR of the app are additive only, and a migrate from a **newer** patch of the same
  MAJOR.MINOR (`from: "1.3.1", to: "1.3.0"` after a rollback) is a no-op that must succeed. The app refuses to start
  only on data written by a newer MAJOR.MINOR, and says which version to import.
- **Disable** stops the service. **Uninstall** stops it, revokes its folder grants (§2.6), deletes the persistent
  profile and handles `plugin-data/<id>/` as today's uninstall does.
- **Rollback** (`POST /api/applications/<id>/rollback`) is the update path with the previous version.
- **Crash.** If the process exits without `app.stop`, pending calls fail with `service-restarted`, and core restarts
  it with a growing pause (1 s, 5 s, 30 s, then every 5 min), never giving up, and shows "Knowledge-Base is restarting
  (<n> times since <time>)" on the app page and in Applications. No crash count limit. Long work (a conversion run, an
  automatic run) is persisted by the app and resumed or marked failed by the app's own start-up recovery, as the
  adapter does today after a restart.
- **Python jobs started by the service** keep using job mode; core cancels them when the service dies.

### 2.5 Channel and contract

- **Transport.** Length-prefixed JSON-RPC 2.0 frames over the service's stdin/stdout, both directions, the same framing
  and parser hardening as the worker RPC (null-prototype parse, forbidden keys refused, per-method schema).
- **Bytes.** Up to 16 MiB inline per frame (the existing bridge figure). Larger content (documents, Office files up to
  the existing 500 MiB attachment limit, `.oepkb` packages up to `portableLimit`, Git packs, original PDFs) travels as
  a **handle**: a file in a per-call exchange folder that core creates inside the app's data folder. Each method keeps
  the size limit the same operation has today; the channel adds none.
- **Concurrency.** The existing bridge figure: 64 calls in flight per direction.
- **Versioning.** The **service API** has its own SemVer, `1.0.0` in OEP 1.0.66. Added methods or optional fields ⇒
  MINOR; removal or meaning change ⇒ MAJOR, and core keeps the previous MAJOR for the rest of OEP 1.x. The manifest's
  `api` range is checked at preview, install and start, next to `oepCompatibility`; the service can feature-detect
  with `host.info().methods`. The page bridge keeps its own SemVer and goes to **1.1.0** (§3.3).
- **One source of truth.** `packages/app-api/` (new) holds the JSON schemas of every method in both directions, the
  result shapes of the contributed agent tools (§4.2), the error codes and the version constants. Core's dispatcher and
  the app SDK's client are both generated from it. It is the only code the app shares with core at build time; the SDK
  (`apps/app-sdk`) bundles it.

### 2.6 Security

- **Isolation.** Service mode (§2.4): AppContainer, Job object (kill on close, no breakaway), no network capability, no
  access to OEP's data root, the owner's profile or the credential store. This is **less privilege than today**: the
  same code now runs inside the adapter with the adapter's full rights.
- **File access** by ACL for the app's SID on exactly: its data folder `plugin-data/oep.kb-sources/` (read/write), its
  staged bundle (read), and the knowledge-base folders the owner bound (local folder sources, working repositories, Git
  checkouts; read/write).
- **Grant ledger.** Recursive ACL changes on large trees are slow: DECISIONS 2026-12-02 (Project archive) records more
  than 8 s on folders with about 100,000 files, which made in-request ACL release fail. So folder grants reuse the
  project-folder machinery that decision introduced, instead of a new path:
  - a ledger row is written before any change (`app_folder_grants`: app id, folder, folder identity, state `pending`,
    `granted`, `failed` or `revoking`);
  - an asynchronous worker applies the grant after a bind (from `folders.pick` or adoption) and revokes it after an
    unbind, the knowledge base's removal or the app's uninstall; it is the existing release worker with its existing
    limit, so no new time limit;
  - at OEP start, orphans (grants whose binding or app no longer exists) are queued for revoke;
  - while a grant is `pending`, the app's calls into that folder fail with `folder-pending` and the page shows
    「正在授權資料夾…」.
- **A failed grant.** Inside an AppContainer a folder without the grant is unreadable, not read-only. The binding is
  marked `access-failed` with the Windows reason and a 「重試授權」 action; the knowledge base on that folder is
  unavailable until it succeeds, others keep working. Folders the owner does not control (some network shares) fail
  here; the help page says so.
- **New folders** come only from `folders.pick`, the host's native dialog, which is the owner's consent as today's
  folder binding is. Folders bound before the upgrade are granted during adoption from the existing binding records
  (§5). The ACL is new mechanics, not a new approval step.
- **No new secrets exposure.** Credential values never enter the service (§3.1: `net.request`, `git.remote` with
  credentials by name or taken from an endpoint's response inside core, `sign.ssh` for the Knowledge Git signing key).
- **Network** only through `net.request` and `git.remote`, to hosts declared in the manifest or to named endpoints the
  owner configured (knowledge servers, the Marketplace).
- **Privilege.** Today only the two first-party ids may call the builder engine (`biAccess`, owner decision
  2026-12-11). After the move there is no builder engine in core. The Knowledge-specific privileges that remain —
  contributing `oep_knowledge_ask`/`oep_bi_query`, serving the SDK's knowledge methods to other Applications (Q10),
  publishing `knowledge.edition.activated`, the Knowledge Git signing key, and running helpers on confidential text
  under the 2026-12-16 exception — are limited to the first-party id `oep.kb-sources`. No access widens and no new
  gate is added. A declared permission for third-party apps comes later, as decided on 2026-12-11.
- **Gate and limit check.** This design adds no permission, approval or classification gate and no time or turn limit.
  Points close to the rule, for the owner to check:
  1. The new manifest components (`services`, `agentTools`, `help`, installed `skills`) appear in the existing install
     and update consent like any permission change (as `intakeSources` did in 1.2.9). No extra step.
  2. The ACL grant ledger (mechanics, not a prompt; existing worker and limit).
  3. Existing limits that move unchanged and become part of the contract: helper run timeouts and the ten-minute cap,
     helper input size and secret check, worker `timeoutMs`, bridge message sizes, the knowledge-server client's
     current request behaviour, per-operation size limits (10 MiB documents, 500 MiB Office attachments,
     `portableLimit` packages). `net.request` does **not** apply the worker egress limits of `plugins/network.ts`
     (no custom port, 512 KiB, 15 s, no event streams) to knowledge-server and Marketplace traffic, because that would
     be a new limit for them (§3.1).
  4. The crash restart pause (§2.4) never stops trying, so it is not a limit.
  5. Removing `ActiveLimit = 1` in service mode removes a limit.

## 3. Communication interface: what the app asks of OEP

Each call exists only because the app cannot do it itself inside the boundary: it needs a credential the app must not
see, the network the app does not have, a host UI the frame cannot draw, an OEP-owned runtime, or a shared OEP
resource. Calls marked *existing* already exist on the bridge or worker RPC and keep their permission checks.

### 3.1 Service → core (host calls)

| # | Call | Does | Why it must be core | Perm |
| --- | --- | --- | --- | --- |
| 1 | `host.info` | versions, locale, method list | versioning | none |
| 2 | `llm.complete` / `llm.models` | one Gateway completion (streamed), model aliases. With `turn: <token>` from a `tool.call` context, core runs it under that turn's model alias, `ModelSeat` and `beforeRequest` metering, as `scopedAsk` does today | Gateway credentials, the confidentiality rule and turn metering are core; the app has no network | `modelBroker` *(existing, today job-only)* |
| 3 | `helpers.list` | external helpers with `ready` and `reason` (`disabled`, `missing`, `signed-out`, `checking`, `probe-failed`, `probe-timeout`, `unavailable`) and what they can run (`staged-json`); `{ recheck: true }` probes again (§3.4 R1) | helper CLIs, their sign-in and settings are core | `helpers.run` (new name for an existing capability, first-party) |
| 4 | `helpers.run` | one restricted helper run: task text, input files (handles), expected output file and its size limit, timeout. Serialized per helper by the existing writer lock (`folders.writers.run`, as `biHelperRun` does). Fails only with a typed `{ failure, reason }`: `unavailable` (+ helper reason), `secret` (`external-secret`), `input-limit` (`external-input-limit`), `stop-unverified` (`external-stop-unverified`), `timeout`, `output-missing`, `output-invalid`, `cancelled` | the helper profiles, staging, sandbox, secret check and input limit are core; the app must not start CLIs or see the owner's sign-in | same |
| 5 | `jobs.start` / `jobs.status` / `jobs.cancel` | run the app's own Python worker (job mode) | the isolation wrapper is core | `worker.run` *(existing)* |
| 6 | `net.request` | HTTPS to a declared host or a named endpoint (`kb-server:<id>`, `marketplace`). Options: `credential: <name>`; `marketplaceTicket: <audience>` (core mints the single-use identity ticket from OEP's Marketplace sign-in and attaches it, as `MarketplaceTickets` does today); the endpoint's certificate pin; `stream` (event streams for live knowledge-server updates); `captureCredential: { name, path }` (core stores a token from the response and removes it before the app sees the response); bodies by handle. For named endpoints the knowledge-server client's current behaviour moves with it (any port the endpoint has, its sizes and timeouts); the worker egress limits of `plugins/network.ts` stay only for manifest hosts | the app has no network; credentials and the Marketplace session stay in core | `outboundHosts` / `endpoints` *(existing `network.request`, extended)* |
| 7 | `git.remote` | `clone`, `fetch`, `push`, `ls-remote` for a repository in a granted folder, with either `credential: <name>` or `credentialFrom: { endpoint, request }`: core makes the knowledge server's author-access request itself (`authorAccess`) and uses the short-lived Git credential it returns for this one operation without passing it to the app | network and credentials (the existing `GitRunner` environment: no credential helpers, header injection, pinned key) | `sourceBroker` *(existing)* |
| 8 | `sign.ssh` / `sign.key` | sign bytes (a Git tag or commit payload, namespace `git`) with the Knowledge Git Ed25519 key; read the public key and fingerprint, or regenerate the key (`regenerateSigner`) | the private key lives in the OS credential store (`sshsig.ts`, `publisher.ts`); handing it to the app would expose a secret | first-party |
| 9 | `secrets.status` / `secrets.request` / `secrets.clear` | ask the owner for a credential in the host dialog | values never reach the app | `credentialNames` *(existing)* |
| 10 | `folders.pick` | native folder/file dialog; queues the ACL grant (§2.6); returns a handle | native dialog and ACLs are host | `sourceBroker` *(existing as `sources.pick`)* |
| 11 | `schedule.set` / `schedule.clear` | a schedule core fires (`schedule.fire`) and lists under 排程與工作 | one OEP scheduler with sleep/wake handling and one Schedules & Jobs page | `intakeSources: schedule` *(existing)* |
| 12 | `channel.reply` / `channel.notify` | reply or progress to an intake item; and unsolicited messages: review notices to the inbox bot account (`telegram-bi`, today `inbox.notifyReviews`) and delegation receipts (`delegationReceipt`) | bot tokens, transports and the delegation ledger are core | `intakeSources` *(existing)* |
| 13 | `notify.post` | toast, attention item, job progress | host UI | *existing* (`notify.*`, `event.post`, `progress.emit`) |
| 14 | `nav.open` | open an app page, a chat, help, the reader | host UI | *existing* |
| 15 | `publish.consent` | the host's publish confirmation where it exists today | consent must be host UI | `publish.request` *(existing)* |
| 16 | `agents.grants` | read which knowledge bases each agent may read (`agent_knowledge_reads`), and **grant or revoke** one (today `.oepkb` import grants and removal revokes, `http/capabilities.ts:257–268`) | agent configuration is core (§4) | `agentTools` |
| 17 | `events.publish` | publish `knowledge.edition.activated` to Applications that declared it (existing mailbox delivery) | delivery to other Applications is core | first-party, that event only |
| 18 | `page.push` | push an event to the app's own open page frames (live source updates that today use the `/api/knowledge/sources/live` event stream, run progress) | the page frame can only hear core | none (own pages only) |
| 19 | `files.handle` | turn a file in the exchange folder into a handle a page or another call can use (original PDF stream to the page, `.oepkb` download) | the page frame cannot read the app's folder | none |

Not in the list on purpose: file system, SQLite, Git working-tree commands, Markdown, PDF and Office handling, retrieval,
validation, prompts, domain packs, review and approval logic, the inbox logic. The app does those itself.

### 3.2 Core → service (app calls)

| Call | When | Why |
| --- | --- | --- |
| `app.start`, `app.migrate`, `app.stop` | lifecycle (§2.4), adoption (§5) | installation |
| `page.call { page, viewer, method, params }` | the app's own page called `service.call` | the page frame can only talk to core; core relays without interpreting |
| `tool.guidance { context }` | before a turn of an agent with knowledge grants | the guidance text and which tools to offer depend on the granted bases (§4.2) |
| `tool.call { tool, args, context }` | an agent, Telegram `/ask` or an external helper used an app tool (§4) | agents run in core |
| `grants.catalog` | Agents page and `.oepkb` import list grantable knowledge bases | the grant UI is core; the list is the app's |
| `provider.call { op, params, caller }` | another Application's page or job used an SDK knowledge method (Q10), or core needs a knowledge citation for an external helper (`citation`) | those callers are in core; the data is the app's |
| `intake.deliver { source, item }` | Telegram, web, schedule or delegation item matched the manifest's intake rule | transports are core |
| `schedule.fire { id }` | a schedule set by the app is due | scheduler is core |

`provider.call` ops: `editions.list`, `cards.list`, `evidence` (edition + card ids for `reviews.propose`),
`drafts.create`, `reviews.propose`, `reviews.status`, `citation` (vault, revision, passage → bytes, sha256, label,
classification, for `runs/external-sources.ts` citation descriptors).

### 3.3 Page bridge after the move (1.1.0)

- The page keeps the host methods it uses today (`viewer.*`, `session.*`, `nav.*`, `notify.*`, `secrets.*`,
  `sources.pick` as `folders.pick`, `jobs.*`, `host.info`).
- **Added:** `service.call(method, params)`, relayed to the app's service as `page.call`; the `service.event` push
  (`page.push`); **binary handles** in both directions: `files.upload` streams bytes from a file input or drop in chunks
  of at most 16 MiB (the existing per-message figure) into an exchange file and returns a handle, and `files.read`
  streams a handle out (original PDF, `.oepkb` export). The total size is checked by the app method that receives the
  handle, with today's limit for that operation; the 8 MiB `sources.add` cap stays only for `sources.add`.
- The app chooses its internal method names freely (it can keep `bi.start`, `bi.convertoptions`, …), so the page code
  barely changes.
- **Leaves `runtime.ts`:** the ~60 `bi.*` methods, the builder routes the shim maps (`reviews.action`,
  `knowledge.cardpreview`, `knowledge.passage`, `sources.service`, `bi.originalpdf`).
- **Stays as an SDK contract for other Applications (Q10):** `knowledge.editions.list`, `knowledge.cards.list`,
  `drafts.create`, `reviews.propose` (with `editionId` + `cardIds`), `reviews.status`, `publish.request` and the event
  `knowledge.edition.activated` (`plugins/runtime.ts` around 1080–1225, `events.ts`, `package.ts`,
  `apps/app-sdk/src/preview.ts`, `tests/fixtures/plugin-sdk/contract.json`). Core keeps their names, schemas and
  permission checks and answers them through `provider.call` to the Knowledge-Base service; without it they fail with
  `knowledge-unavailable`.

### 3.4 Step 3 (extraction helpers) on the interface

Commits `f875e1e` (core), `16302f4` (page), `83bf261` (help) on `21875fc` added Knowledge code to the adapter. They are
not merged as they are; the migration reworks them:

| Step 3 piece | Today (on `21875fc`) | After the move |
| --- | --- | --- |
| Ready helpers only; unavailable ones with reason | `ExternalDelegations.biHelperReason()` and `biConversion().list/known/unavailable` | core `helpers.list` returns every active helper with `ready` and `reason`; the app filters and words them (Settings → LLM Provider fix text is app i18n) |
| Gemini CLI and Antigravity excluded | hard-coded in `biConversion()` | core reports what each helper can run (`staged-json`); those two do not |
| Copilot excluded (orchestrator decision 2026-12-17) | not in the list because the provider is not merged | **app policy**: the app's helper list leaves it out until the owner says otherwise; core needs no change |
| Extraction, conversion, benchmark, repair helper runs | `biHelperRun` with operations `bi-conversion`, `bi-extraction`, `bi-benchmark`, `bi-repair`, serialized by the writer lock | one `helpers.run { assistant, label, task, inputs[], output: { name, limit }, timeoutMs }`, same lock; `label` is free text for the run log, not an operation enum core knows; typed failures (row 4) |
| Timeouts | `biExtractionTimeout`, `biAnswerTimeout`, the conversion formula, in core | the formulas move to the app; core keeps only its existing ten-minute cap |
| Batch benchmark (`benchmarkBatchInstructions`, `BatchCompletion`) and repair prompt, quote checks, audit `provider` | `pipeline-benchmark.ts`, `assist.ts`, `document-extraction.ts` | app code, unchanged logic |
| Confidential text may go to the helper (owner 2026-12-16, Knowledge only) | core path does not check labels for these operations | the same: core's `helpers.run` for `oep.kb-sources` keeps the secret check and input limit and does not apply the confidential block; labels are app data |
| Page and help text (`16302f4`, `83bf261`) | `apps/web/src/bi-builder.js`, i18n, `docs/help/usage/knowledge-extraction-helpers.md` | app page, app i18n, app help |

The test changes in `tests/contract/{bi-convert,external-helpers}.test.ts` split the same way: helper readiness and the
staged run stay as core contract tests of `helpers.list`/`helpers.run`; the benchmark batch and repair tests move to the
app.

**Requirements for the reworked version (Gemini review of the step-3 commits on `21875fc`, 2026-12-17).** The verdict
was "fix first": three should-fix findings and one nit. They are not fixed on the old branch; the reworked step 3 must
meet them, each with a test that fails without it. The review passed sandboxing and isolation, the Copilot exclusion,
no new gates or limits, the 1.0.64/1.0.65 degradation, the BI freeze, i18n, and 65 of 65 contract tests.

- **R1 — Readiness states after a failed probe (core, `helpers.list`).** On `21875fc`
  (`external-delegations.ts:247–255`, `external-executor.ts:280–283` and `380–393`):
  - a start-up `--version` probe that times out or throws leaves the helper in `checking` for good, because
    `biConversion` never calls `checkUnknown`;
  - a login probe that times out or fails is reported as `signed-out`.

  Required: distinct reasons `probe-timeout` and `probe-failed`, never `checking` or `signed-out` for them; and a
  re-check path (`helpers.list { recheck: true }`, offered by the app as 「重新檢查」 next to an unavailable helper).
  `checking` only while a probe is actually running.
- **R2 — Typed failure when a helper becomes unavailable mid-run (core `helpers.run` + app).** On `21875fc`, AI repair
  (`proposeCandidateRepair` → `BiAssist.repairCandidate`) and review card Markdown let `DelegationError` escape, so the
  person sees a generic HTTP 422 `plugin-runtime-failed` or `review-failed`. Required: `helpers.run` returns a typed
  failure (`failure: 'unavailable'` with the helper reason, as `knowledge.propose` does today, and the other typed
  failures of §3.1 row 4); the app turns it into its own helper-specific message for repair and review, and into
  `benchmarkFailed` for the benchmark. No helper failure reaches the page as a generic error.
- **R3 — The helper issue on the run (app).** On `21875fc` (`document-extraction.ts:3300–3316`,
  `bi-builder.js:2636–2644`):
  - `status.helperIssue` is not cleared when the benchmark runs again, so a validated run still shows the old error;
  - the helper-fix guidance shows only when `stage === 'ingest'`, not when the helper failed during the benchmark.

  Required: a new benchmark run (and any successful helper stage) clears the issue it supersedes; the guidance shows
  for the stage where the helper failed (ingest, benchmark or repair).
- **R4 (nit) — Wording and the conversion list (app).** Saving extraction settings with a saved helper that is not
  ready must say `helper-not-ready`, not `helper-unavailable` (that one stays for a helper that no longer exists). The
  conversion-assistant dropdown (`bi-convert.js:61–68`) must render `unavailableAgents` as disabled entries with their
  reason, as 擷取方法 does, instead of leaving the select empty.

## 4. Main assistant integration

### 4.1 Today

- `oep_knowledge_ask` and `oep_bi_query` are broker-MCP tools (`opencode/broker-mcp.ts`), allowed per turn by
  `scope.knowledge`/`scope.biQuery` (`opencode/permissions.ts`), executed in `http/chat.ts` (around 3815–3830) through
  the launcher's knowledge runtime: `scopedAsk` picks the turn's model alias and runs the model under `ModelSeat` with
  the delegation's `beforeRequest` metering (`launcher/knowledge.ts:84–99`).
- The guidance is **dynamic**: `knowledgeFirst(vaults, webSearch)` lists up to 30 granted bases (id, title, kind,
  about, a 「本機・未發布」 marker for local editions) and branches on whether web search is on; `bi-query-skill.ts` adds
  BI query instructions. `oep_bi_query` is offered only when `biBindings(vaults)` finds a BI base among the grants
  (`chat.ts` around 877). Core also mentions `oep_knowledge_ask` in its own tool-order texts (`tool-groups.ts:182`,
  `web-tools.ts:102`).
- **Results.** The ask result (state, answer, citations with `sourceId`, `sourceVersion`, `passageID`, quote, plus
  `vault` and `revision`) and the BI query result (cards and relations) are JSON the model reads. Chat derives the
  「本機・未發布」 label from `vault` + `revision` through `useKnowledgeEditions` (`chat.ts:530–540`), and the web shows it
  on the tool card (`app.js:520–531`). There are no clickable citation chips today.
- Telegram `/ask` (`telegram/router.ts:240–255`) calls `askKnowledge` and formats each citation as
  `sourceId · sourceVersion · passageID` itself.
- External helpers get the tools through the per-run helper MCP bridge; helper input citations
  (`runs/external-sources.ts:263–279`) read `vaultClassification` and `externalCitation` from the store.
- Grants are `agent_knowledge_reads`; the chat Knowledge button follows `web_knowledge_settings.toolbox`.

### 4.2 After the move

- **Static declaration** (installation contract), only allowed for `oep.kb-sources`:

  ```json
  "agentTools": [ { "name": "oep_knowledge_ask", "input": "tools/ask.schema.json", "result": "ask-result/v1",
                    "description": { "en": "…", "zh-TW": "…" } },
                  { "name": "oep_bi_query", "input": "tools/bi-query.schema.json", "result": "bi-query-result/v1",
                    "description": { … } } ]
  ```

  Names stay, so prompts, `permissions.ts`, the helper bridge and saved conversations keep matching.
- **Dynamic guidance and offering.** Before a turn of an agent with knowledge grants, core calls
  `tool.guidance { agentId, origin, grantedKnowledgeBases[], webSearch, locale, confidential }`. The app answers
  `{ guidance, offer: ["oep_knowledge_ask", "oep_bi_query"?] }`: it builds the granted-base list (title, kind, about,
  local marker, revision) from its own data, writes the knowledge-first text including the web-search branch, adds
  the BI query text, and offers `oep_bi_query` only when a BI base is granted, as `biBindings` decides today. Core
  adds the returned text to the system part and offers only the listed tools, within the existing per-origin rules.
  Core's own mentions in `tool-groups.ts:182` and `web-tools.ts:102` are removed; the same sentences come from the app
  (it gets `webSearch`), so the prompt-budget baseline does not change. `tool.guidance` is a local pipe call; if the
  service is not ready, the turn runs without knowledge tools and says so in the tool list.
- **Calls.** `tool.call { tool, args, context }` with `context = { agentId, origin (chat, Telegram, delegated,
  scheduled, helper), grantedKnowledgeBases[], model (the turn's alias), turn (token), locale, conversationId }`.
  The app's `llm.complete { turn }` runs under that turn's alias, `ModelSeat` and `beforeRequest` metering, so
  budgets and metering behave as today.
- **Results keep today's shapes.** `ask-result/v1` and `bi-query-result/v1` are today's JSON, fixed as schemas in
  `packages/app-api`; core passes the content to the model unchanged. A small envelope `meta: { vault, revision,
  editionKind? }` gives core what it needs for the 「本機・未發布」 label (the edition registry moves to the app, so the
  app sets `editionKind`). No new citation UI.
- **Telegram `/ask`** calls `tool.call` (origin Telegram) and keeps formatting `sourceId · sourceVersion · passageID`
  from `ask-result/v1`.
- **External helper citations** use `provider.call { op: "citation" }` instead of the store.
- **Grants** stay in `agent_knowledge_reads`; the Agents page lists grantable bases from `grants.catalog`; the app
  grants and revokes through `agents.grants` (`.oepkb` import and removal).
- **The Knowledge toolbox switch** (`web_knowledge_settings.toolbox`, the chat Knowledge button) decides whether core
  offers contributed knowledge tools at all, so it stays core (Q12). `atlas_url` in the same settings is app data.
- **App missing or disabled.** No guidance, no tools; an agent with grants shows "Knowledge-Base is not enabled".
- **Skills.** `components.skills` is now installed: each Skill becomes an app-owned, read-only entry in the Skill
  library, reusing the agent-plugin path (DECISIONS 2026-12-08, phase 3). The app's convert Skills stay payload files
  that only the app reads.

### 4.3 Workflow cards (Q2)

Workflows and the sales interview bot save cards into `knowledge.sqlite` as Workflow-card vaults (`sales-notes`,
publisher `oep-workflow`) through `reviewStore.upsertWorkflowCard`, and mark their editions local with
`LocalKnowledgeEditions.markLocal` (`runs/workflow-service.ts:121–146`). Agents can ask them through `oep_knowledge_ask`.

- **S1 (recommended).** Core keeps Workflow cards: their tables stay in core's `knowledge.sqlite`; core keeps the
  minimal store, ask and retrieval code for those vaults and its own local-edition record for them (owned by
  Workflows); `oep_knowledge_ask` routes by vault: Workflow-card vaults to core, Knowledge-Base vaults to the app, and
  `tool.guidance` lists both. The built-in sales interview bot keeps working with no app installed. Cost: ~25 KB of
  ask/retrieval code exists in core and in the app; a contract test runs the same questions through both.
- **S2.** The app owns all vaults; Workflows save cards through an app call. One store, but the built-in bot and
  Workflow saving stop working without the app, and core depends on the app.

### 4.4 Review and the other Knowledge pages

The 審核 page (`review.js`, `card-review.js`, `bi-review-markdown.js`), the knowledge browser, Git, quality and export
views and the 能力 → 知識 tab become **app pages** (`oep.kb-sources.review`, `.browse`, …), with the review store in the
app. The review page also shows the drafts other Applications create through the SDK (`drafts.create`,
`reviews.propose`, Q10), as it does today. Core keeps the attention badge (`notify.post`), the Applications navigation
and the publish confirmation (`publish.consent`). Workbench links to these places (chat, Telegram notices, Jobs, the
Capabilities `.oepkb` and Git subscribe routes of `http/chat-proposal-plans.ts` and `chat-proposals.js`) become
`nav.open` to the app page. **Owner** (Q4).

## 5. Data compatibility

### 5.1 What exists (knowledge bases built on OEP 1.0.61 to 1.0.65)

`<DATA>` is OEP's data root.

| File | Knowledge tables and data (to the app) | Stays core |
| --- | --- | --- |
| `knowledge.sqlite` (WAL) | Knowledge vaults and their passages, publications (published versions), referenced blobs; `benchmark_sets`, `vault_classifications`, `published_imports`, `bi_conversion_revisions`, `stale_bi_reviews`, `git_editions`, `live_passage_terms`; review tables (`ingest_jobs` Knowledge rows, `reviews*`, `review_card_decisions`, `knowledge_introductions`); `bi_job_ownership`, `review_provenance`, `bi_publication_ownership` | Workflow-card vaults and `workflow_source_blobs` (Q2 S1); `notification_intents` |
| `bi-documents.sqlite`, `kb-sources-documents.sqlite` | whole file (build runs, documents, originals, schemas, convert Skills and choices, authoring projects, benchmark reviews) | — |
| `knowledge-attachments.sqlite` | whole file | — |
| `web.sqlite` | `kb_git_signer` (public key and the credential reference name; the private key stays in the OS store), `kb_git_publishers`, `kb_git_editions`, `kb_git_subscriptions` (migration `030_kb_git.sql`); `scheduled_bi_legacy`, `scheduled_bi_legacy_occurrences` (`runs/scheduled-task-store.ts`); `web_knowledge_settings.atlas_url` | `agent_knowledge_reads`, `web_knowledge_settings.toolbox`, everything else |
| `telegram.sqlite` (WAL) | `bi_sources`, `bi_source_ownership`, `bi_config`, `bi_schedules`, `bi_occurrences` | the message spool, accounts, conversations |
| `knowledge-local.json` | Knowledge editions | Workflow-card entries (Q2 S1) |
| `knowledge-git/pub/*`, `knowledge-git/subs/*` | whole folders | — |
| `plugin-data/<appId>/…` (stage settings, domains, question sets, assist audit, settings, viewer state, conversion originals, source bindings, Git checkouts, knowledge-server connections and pins) | already app-scoped, read in place | credential values (OS store) |
| Owner-chosen folders (working repositories, local folder sources) | used in place, granted by ACL | — |
| Knowledge server and Git remotes | unchanged | — |
| `knowledge-gateway.jsonl` | the app writes its own from now on; the old file stays | old file |

### 5.2 Adoption by core extraction (recommended)

The app never gets handles to core databases. Read-only handles from inside an AppContainer do not work on WAL
databases (opening fails with `SQLITE_CANTOPEN` because the `-shm` file cannot be created, and `immutable=1` silently
misses frames still in the WAL), the backup API copies whole databases and cannot filter, and a handle to `web.sqlite`
or `telegram.sqlite` would show the app the main assistant's Telegram messages, MCP configurations and settings.

1. **Core extracts.** On KB 1.3.0's first `app.migrate { from: "1.2.x" }`, core (with its normal rights, before the
   service starts):
   - checks free space for the extract and stops with a clear message if it is short;
   - runs `PRAGMA wal_checkpoint(TRUNCATE)` on each source database through its own connection;
   - in one read transaction per source (a consistent snapshot), copies only the tables and rows of §5.1 into new
     SQLite files under `plugin-data/oep.kb-sources/adoption/<run id>/` with `ATTACH` and `INSERT … SELECT` (rows
     filtered by Knowledge vault for `knowledge.sqlite` and `knowledge-local.json`);
   - copies the three Knowledge-only database files whole with the backup API, and the `knowledge-git` folders;
   - writes `adoption.json` (tables, row counts, SHA-256 of every staged file) and queues the ACL grants for the
     folders in the existing binding records.
2. **The app imports** from the staging folder into its own data folder, checks counts and digests, and writes
   `adopted.json`. Core deletes the staging folder after the next successful start.
3. **Core marks ownership** of the adopted Knowledge vaults (`vault_owner` table) and stops reading them. It deletes
   nothing from its files.
4. **Schema versions.** The store's schema upgrades (`verify*` functions, `ingest-migrations.ts`) move with the store,
   so the app reads any schema written by 1.0.61–1.0.65. The extraction table list is tested against fixtures made
   by `scripts/windows/data-snapshot.mjs` from synthetic knowledge bases at each of those releases (S9).
   `scripts/windows/data-migrations.ts` keeps migrating core's `knowledge.sqlite` (Workflow cards and the untouched
   legacy rows); the app's files get their own migration code inside the app.
5. **Settings** under `plugin-data/<appId>/` are read in place; browser `localStorage` keys were already moved to
   `viewer.*` in 1.0.60.

**Why copy:** a rollback to OEP 1.0.65 with KB 1.2.x restored finds the original files unchanged (§7). It does not find
work done after the upgrade; the release notes say so.

**Re-import after rollback, edit and re-upgrade.** If the legacy data changed after `adopted.json` was written (the
owner rolled back, worked on 1.0.65, then upgraded again), the app offers 「再次匯入舊資料」. Before anything is replaced
it says which knowledge bases changed on each side, warns that edits made under 1.3.x to those bases will be replaced,
and backs up its current data folder (`service/backup-<time>/`); the owner can also keep the current data. This is the
app's own flow, not a core gate.

Rejected: moving files (breaks rollback), handles to core databases (WAL and exposure above), leaving the data in core
behind a data-access interface (every store call becomes IPC and core keeps Knowledge data logic).

## 6. Frozen BI Knowledge 1.9.8 (owner decision Q1)

BI 1.9.8's page is frozen bytes. Besides the `bi.*` engine methods it calls `reviews.action`, `knowledge.cardpreview`,
`knowledge.passage`, `sources.service`, `bi.originalpdf` (binary), and `nav.open` with targets `review` (listening for
`nav.closed`), `knowledge`, `project`, `export` and the reader (`plugins/shared-ui/src/shims/api.js:27–31`,
`host.js`, `main.js:30–44`, `apps/web/src/app-frame.js`). Its Python worker is its own frozen copy. Its data sits in
the same files (`bi-documents.sqlite`, non-`kb-src-` vaults in `knowledge.sqlite`, `plugin-data/oep.bi-knowledge/`).
None of this can change.

| | A. Frozen compatibility layer in core for BI only | B. "Move to Knowledge-Base" now, remove BI | **C. BI page runs on the Knowledge-Base service** |
| --- | --- | --- | --- |
| What | keep today's `bi/*`, pk and the builder dispatcher in core, frozen, used only by `oep.bi-knowledge` | KB 1.3.0 imports BI knowledge bases; BI leaves the release | core relays every method the BI page calls, except host methods, to the KB service with `{ caller: "oep.bi-knowledge" }`; the service runs them in BI mode (`multiSource` false, the branches already exist); KB adopts BI's data too |
| Core stays Knowledge-free | **No** (~650 KB of Knowledge code stays) | Yes | Yes (one relay rule keyed to the BI id, plus the `nav.open` target mapping below) |
| BI users | unchanged | must move; whether BI bases continue in KB is not verified (freeze decision 2026-12-15) | unchanged screens; need KB installed and enabled |
| BI's worker | its own | gone | the service starts BI's frozen worker for BI calls (a cross-app `jobs.start` allowed only for this pair) |
| Work | ~5 h | ~12 h plus the verification the freeze asked for | ~10 h |
| Risk | Knowledge code in core drifts from the app; two stores of the same data | data or feature loss if the check fails | BI behaviour depends on KB service code; the BI suites become a KB release gate |

**Option C details.**

- **Relayed methods:** `bi.*`, `reviews.action`, `knowledge.cardpreview`, `knowledge.passage`, `sources.service`,
  `bi.originalpdf` (served through `files.read`, which BI's frozen page does not know: core keeps the old binary
  route for the BI grant and fills it from a `files.handle` the service returns).
- **Navigation:** `nav.open { target: "review" }` from the BI page opens the KB app's review page with the same handle
  semantics, and core still sends `nav.closed` when it closes; `knowledge` and `export` map to the KB app's pages;
  `project` and the reader stay core.
- **Intake precedence.** Both manifests declare the inbox with `default: true`. The 2026-12-16 rules stay and are
  applied inside the KB service: a source or schedule with a target belongs to the builder that lists that knowledge
  base (KB for its own, BI for every other); untargeted intake goes to Knowledge-Base when it is enabled. Core routes
  every inbox item to the KB service; BI's own intake rule is inert while KB is enabled, and items for BI targets wait
  (`pending_plugin`, as today) while KB is disabled.
- **KB missing or disabled:** the BI page shows 「BI 知識庫需要啟用『知識庫（多來源）』才能繼續使用」 with an import button;
  BI data is untouched.

**Recommendation: C for OEP 1.0.66**, then B as its own task once the verification shows BI bases continue in KB; BI
leaves releases only after that and the owner's OK (as recorded 2026-12-16).

## 7. Compatibility matrix

| Case | Result |
| --- | --- |
| **KB 1.2.x** (no service, page uses `bi.*`) on OEP 1.0.66 | Defined refusal through a **new** registry state `needs-update` (added in S2, with the new message 「需要更新應用程式」 and an import button on the page): no engine in core serves it. Intake for its targets pauses with the existing paused notice (sources kept); its agent tools are not offered; data untouched. OEP 1.0.66 offers the bundled KB 1.3.0 on first start (Q3) |
| **KB 1.3.x** offered to OEP ≤ 1.0.65 (preview, import) | Refused: the strict parser refuses the unknown `services`/`agentTools`/`help` keys, and `oepCompatibility >=1.0.66` says it needs OEP 1.0.66 |
| **KB 1.4+ needing service API 1.1** on OEP 1.0.66 | Refused at install by the `api` range ("needs a newer OEP"); optional calls are feature-detected inside the app |
| **BI 1.9.8** on OEP 1.0.66 | Q1 = C: works while KB 1.3.x is enabled, otherwise the notice in §6. Q1 = A: works. Q1 = B: refused with "moved to Knowledge-Base" |
| **OEP 1.0.66 → 1.0.65 with `Rollback-OEP.ps1`** | The script restores the data backup taken at the upgrade (`Restore-Upgrade`), so the registry comes back with KB 1.2.x enabled and all legacy data; work done on 1.0.66 is lost, as for any OEP rollback |
| **OEP 1.0.66 → 1.0.65 by reinstalling 1.0.65 without the data restore** | 1.0.65's `recover()` reads KB 1.3.x strictly, fails on the unknown keys and marks it `integrity-failed` (not incompatible; `registry.ts:116–124`). If the registry still has KB 1.2.x as `previous_version`, 「回退應用程式」 restores it **disabled** (`registry.ts:310`), and the owner enables it. If the owner had already updated 1.3.0 → 1.3.1, `previous_version` is 1.3.0 and 1.2.x is gone: the owner imports the Knowledge-Base package that ships with the 1.0.65 release. In both cases the legacy data is untouched (§5.2). The 1.0.66 release notes and the rollback help page give these steps; 1.0.65 cannot be changed |
| **KB 1.3.0 → 1.3.1** | import only; same permissions ⇒ in-place replace; the service restarts with `app.migrate { from: "1.3.0", to: "1.3.1" }` |
| **KB 1.3.1 → 1.3.0** (「回退應用程式」) | `app.migrate { from: "1.3.1", to: "1.3.0" }` is a no-op that succeeds (additive schemas within 1.3, §2.4) |

The `0.0.0 ||` prefix in today's `oepCompatibility` (for development cores, which report 0.0.0) stays in KB 1.3.x, so
tests on a development core keep working.

## 8. Migration plan

### 8.1 Steps

Estimates are agent-hours of coding and testing at AI-agent speed, sized from the actual work, without buffer
percentages. They grew from 94 to 162.5 hours after the review: the sandbox redesign, six more interface calls, the SDK
knowledge methods, the dynamic assistant contract, core-side extraction and the test port were undersized or missing.
The real bottlenecks are full suite runs (`npm test` is about 1,520 tests), the browser suites, and the owner's field
test on a company test PC.

| Step | Content | Code h | Test h | Tests that must stay green / are added |
| --- | --- | --- | --- | --- |
| S0 Spike | service mode of `plugin-job.py` (persistent profile, no `ActiveLimit`, writable temp); Node with `node:sqlite` WAL and `git.exe` inside it, LPAC versus regular AppContainer (Q11); async ACL grant on a 100,000-file synthetic tree; record results in DECISIONS | 4 | 2 | new `tests/contract/app-service-isolation.test.ts` |
| S1 Interface package | `packages/app-api`: schemas of 19 host calls and 10 app calls, the tool result shapes, error codes, versions; host dispatcher and SDK client generated from it | 4 | 2 | new: schema round-trip and fuzz tests |
| S2 Installation | manifest `services`, `agentTools`, `help`, installed `skills`; parser and SDK validator; service lifecycle, crash restart, update and rollback migrate rules; the grant ledger on the project-folder machinery; `needs-update` state and its page; relay `service.call`; replace `biAccess`/`inboxApplications`/`builderPageVersions` with declared components keyed to the first-party id | 10 | 5 | `test:plugins`, `application-*`, `frozen-applications`; new: lifecycle, crash, migrate both directions, ledger apply/revoke/orphan, permission matrix |
| S3 Host calls | the 19 calls of §3.1 with typed failures (R1, R2), `net.request` endpoints (ports, sizes, streams, tickets, credential capture), `git.remote` with `credentialFrom`, `sign.ssh`, page push and binary handles, `agents.grants` write, `channel.notify` | 12 | 6 | `external-helpers`, `plugin-runtime`, `knowledge-git*`, knowledge-server client tests ported to the calls; new: one contract test per call |
| S4 Untangle Not-Knowledge code | core document reading gets its own worker copy; the Git utilities in `knowledge-git/git.ts` (`findGit`, `classify`, `redact`, `remoteLocation`, `GitCredential`) move to a core module for `runs/{chat-proposals,git-references,project-panel-git,project-repository}.ts` and `agent-plugins/git.ts`; `canonical`/`sha256`/`isLocalAbsoluteFolder`/`portableLimit`; `link-intake` into `plugins/network`; Workflow cards and their local-edition record (Q2); channel store for scheduled tasks; `runs/external-sources.ts` citations to `provider.call`; `http/chat-proposal-plans.ts` and `chat-proposals.js` routes to `nav.open`; `runs/doctor.ts` checks, `http/pdf-assets.ts`, the 42 `bi-*`/`knowledge-*`/`review-*` codes in `http/messages.ts`; `scripts/windows/data-migrations.ts` scope; the test fixture out of `main.ts` | 7 | 4 | web read, document recognition, project Git, agent-plugin Git, Workflow and sales-interview suites, `workflow-knowledge-card`, doctor tests |
| S5 Move the backend | `bi/*`, pk Knowledge parts, `knowledge-sources`, `knowledge-git`, `knowledge-attachments`, `knowledge-local`, share-platform knowledge, the launcher knowledge runtime, the inbox (`BiService`, dispatch, scheduler, progress texts), the Knowledge routes → `plugins/kb-sources/service/src`; core imports → interface calls; esbuild bundle. Split by module group across four agents | 16 | 6 | `test:knowledge`, `bi-*` contract tests, `kb-table-rows`, `bi-repair-passages`, run in process and as a process |
| S6 Move the UI | `plugins/shared-ui` stops importing `apps/web/src`; the bundled modules and the shell-only pages (build, review incl. other Applications' drafts, browse, Git, quality, export, 知識 tab, share-platform Knowledge flows) move into the app; binary uploads and pushed events in the page; ~1,400 keys per locale into app catalogs | 12 | 6 | `test:e2e:application-builders`, `application-ui`, `web-i18n`; new: static check that `apps/web/src` imports no Knowledge module |
| S7 Help, Skills, prompts | 7 help pages into the app (`components.help`); `scripts/help/build-help.mjs` validates `ui-paths`/anchors against the app's UI and catalogs as well as `apps/web`; guidance texts into the app; plugin-developer Skill text | 3 | 1.5 | `build:help` |
| S8 Assistant integration | `tool.guidance`, offering, `tool.call` context with model and turn metering, result schemas and `meta`, Telegram `/ask`, helper bridge, `provider.call` for the SDK methods and citations, `events.publish`, the toolbox switch | 6 | 3 | `knowledge-use`, chat knowledge tests, prompt-budget, `plugin-knowledge`, `plugin-runtime`, `app-bridge*`, `app-sdk-page-ui`; new: tool and provider contract tests with a fake app |
| S9 Data adoption | core extraction (§5.2) for five databases and two folders, staging, app import, `vault_owner`; synthetic fixtures for 1.0.61–1.0.65; both rollback paths; re-import with backup | 6 | 5 | `test:upgrade`, `backup-restore`; new: adoption from each fixture, rollback paths of §7, re-import |
| S10 BI (Q1 = C) | relay of the methods in §6, BI mode, binary route, navigation mapping, intake precedence inside the service, cross-app worker start, notice without KB | 5 | 5 | `test:e2e:bi-plugin` (3,664 lines), BI parts of `application-builders`, `test:bi-parity`, `kb-inbox` |
| S11 Remove from core | delete moved code; static boundary check: core imports nothing under `plugins/kb-sources`, the app imports only `packages/app-api` | 2 | 1 | `lint`, `typecheck`, full `npm test` |
| S12 Test port | Knowledge suites move under `plugins/kb-sources/tests` with their own scripts: 39 contract, 28 e2e, 5 integration and 1 quality file; 29 of them construct `KnowledgeStore` or `DocumentExtraction` directly and about 70 import the package, so each is rewired to the service or its modules; run against the packed app | 12 | 10 | everything above, plus the full browser chain |
| S13 Release and review | release script takes the app's built package; release notes and rollback help; independent review round and fixes; DECISIONS/TASKS/HANDOFF | 3 | 4 | all release gates (§8.3) |
| **Total** | | **102** | **60.5** | **162.5 agent-hours** |

**Order and parallelism.** S0 → S1 → (S2 ∥ S3 ∥ S4) → S5 → (S6 ∥ S7 ∥ S8 ∥ S9 ∥ S10) → S11 → S12 → S13; S12 starts
per module group as soon as S5 moves it. With parallel agents the critical path is about 95 agent-hours
(S0 6 + S1 6 + S3 18 + S5 22 + S6 18 + S11 3 + the rest of S12 about 15 + S13 7).

### 8.2 Rollback plan

- **During development**: every step lands on the integration branch behind a passing gate; nothing reaches main until
  S13.
- **For users**: the OEP rollback paths and the KB 1.3.x patch rollback of §7; legacy data untouched (§5.2). App
  releases within 1.3 keep additive schemas so 「回退應用程式」 between 1.3.x patches always works (tested in S9).
- **If the move slips**: 1.0.66 does not ship half of it. The cut is all or nothing because the owner chose one move;
  the fallback is to release 1.0.66 without the move and keep KB 1.2.x rounds going on 1.0.65's core.

### 8.3 Release gates

- `test:plugins` gains the service lifecycle, ledger, permission matrix and crash tests and keeps the SDK knowledge
  methods (`plugin-knowledge`, `plugin-runtime`) green against the KB service; it runs the packed KB 1.3.0 and a
  synthetic minimal service app.
- New `test:app-api` (contract tests of every call in both directions against a fake app and a fake host).
- **Knowledge-server and Marketplace** checks (`kb-marketplace`, `kb-server`, the knowledge-server client tests,
  `kb-connection-errors`) move with the app but stay in the OEP release gate, run against the packed app.
- **Upgrade tests** (`test:upgrade`, `application-upgrade`): adoption from 1.0.61–1.0.65 fixtures, KB 1.2.x
  `needs-update` on 1.0.66, KB 1.3.x refused on 1.0.65, every row of §7, BI per Q1.
- The import-only proof (`application-builders-browser`: a synthetic patch build of the app changes UI, flow **and a
  service method**, imported with no OEP rebuild or adapter restart) becomes the acceptance test of the owner's goal.
- `npm run scan` 0 hits, `lint`, `typecheck` and the full `npm test` as today.

## 9. Owner decisions, risks and open questions

Each has a recommendation; all are open until the owner answers.

1. **Q1 — Frozen BI 1.9.8.** A frozen core layer, B migrate and remove now, or C BI page on the KB service.
   *Recommended: C* for 1.0.66 (§6), then B as a separate task after the verification and the owner's OK.
2. **Q2 — Workflow cards and the sales interview bot** use the knowledge store and the local-edition record but are
   not Knowledge-Base. *Recommended: S1*, core keeps Workflow-card vaults, their local-edition record and their minimal
   Q&A; the tool routes by vault (§4.3).
3. **Q3 — Upgrade users lose Knowledge until they import KB 1.3.0.** *Recommended:* on first start of 1.0.66, show
   the existing update preview for the bundled KB 1.3.0 (one click, same consent; not an automatic install).
4. **Q4 — The review (審核) page**, including other Applications' drafts, moves into the app or stays a core page fed by
   the app. *Recommended: into the app*; core keeps the attention badge and the publish confirmation (§4.4).
5. **Q5 — Knowledge server, Git and signing credentials.** The client protocol, connect flow and pin trust UI move into
   the app; credential values stay core: tokens by name or captured from a response (`captureCredential`), Marketplace
   identity tickets minted by core (`marketplaceTicket`), short-lived Git credentials from author access used inside
   core (`git.remote credentialFrom`), and the Knowledge Git signing key used inside core (`sign.ssh`).
   *Recommended: as described.* The alternatives (the app holds its own credentials and key, or an explicit owner
   exception for the signing key) would expose secrets to app code.
6. **Q6 — The knowledge server program** (`apps/kb-server`). *Recommended:* move it under the app's source tree with its
   own build and release artifact; split `packages/contracts/src/kb-server.ts` into the Marketplace sign-in part (core)
   and the rest (app). Not shipped inside the `.oepapp`.
7. **Q7 — Main assistant tool names.** *Recommended:* keep `oep_knowledge_ask` and `oep_bi_query`, declared by the app,
   reserved for the first-party id, with today's result shapes as `ask-result/v1` and `bi-query-result/v1` (§4.2).
8. **Q8 — Document reading used by core features** (web reader, rendered read, document recognition, Workflow
   authoring) runs through BI's Python today. *Recommended:* core keeps its own copy of the reader it needs; the app
   keeps its own. Accept that the two copies can diverge.
9. **Q9 — The step-3 commits** (`f875e1e`, `16302f4`, `83bf261`). *Recommended:* do not merge them into core; S3 and S5
   rebuild them on the interface (§3.4) and must meet the review requirements R1–R4 listed there. KB rounds on 1.0.65
   keep shipping from that branch until the move lands.
10. **Q10 — The App SDK's knowledge methods for other Applications** (`knowledge.editions.list`, `knowledge.cards.list`,
    `drafts.create`, `reviews.propose` with edition and cards, `reviews.status`, `publish.request`, the event
    `knowledge.edition.activated`). Options: (a) keep them unchanged in bridge 1.x and answer them through
    `provider.call` to the KB service, so they work while KB is enabled and fail with `knowledge-unavailable`
    otherwise; (b) deprecate them now and remove them in a bridge 2.0. *Recommended: (a)*; removing them inside bridge
    1.x would break the published contract (`tests/fixtures/plugin-sdk/contract.json`) and `test:plugins`. The SDK
    documentation marks them "provided by Knowledge-Base".
11. **Q11 — Sandbox profile of the service.** Regular AppContainer (reads what Windows grants to all app packages, plus
    an explicit read grant on OEP's install folder) or LPAC like the workers (needs explicit grants on the Node and Git
    folders; Git under `Program Files` cannot be granted by a per-user OEP, so OEP would have to ship its own Git).
    *Recommended:* regular AppContainer, confirmed by the S0 spike; LPAC only if S0 shows it works with the system Git.
12. **Q12 — The Knowledge toolbox switch** (`web_knowledge_settings.toolbox`, the chat Knowledge button).
    *Recommended:* stays core, because it decides whether core offers contributed knowledge tools at all; the
    knowledge-server URL setting (`atlas_url`) moves to the app.

**Risks.**

- **Size of the move in one release** (~1.4 MB of code, ~1,400 strings per locale, 73 test files): mitigated by the
  interface first (S1), running the service in process in tests before it runs as a process, and the all-or-nothing cut
  in §8.2.
- **Node and Git in an AppContainer** are not proven (S0, Q11). If neither profile works, the fallback is a Job object
  with a restricted token and low integrity level, without AppContainer; weaker, and the owner decides.
- **ACL grants** on large trees are slow and can fail on folders the owner does not control; handled by the ledger and
  `access-failed` (§2.6), tested in S0 and S9.
- **Duplicate code by design** (Workflow cards, document reading, utilities): independence means copies. Contract tests
  keep the shared formats aligned.
- **BI behaviour coupled to the KB service** (Q1 = C): the BI suites become part of every KB release gate.
- **Other Applications depend on the KB service** for the SDK knowledge methods (Q10 a).
- **Performance**: page and agent calls cross one more process, and each turn with knowledge grants makes one
  `tool.guidance` call. Most traffic is small JSON; documents go by handle. The S12 browser suites measure a full build
  run and a knowledge question against today's timings and report the difference.

## 10. Review record

Gemini reviewed revision 1 of this design (`90d9762`): revise first, 5 blockers, 7 should-fix, nits. Every item was
checked against the code at `21875fc` and resolved in this revision:

- **B1** SDK knowledge methods: confirmed; §3.2 `provider.call`, §3.3, Q10.
- **B2** wrapper: confirmed (`ActiveLimit = 1`, LPAC, disposable profile, `DENY_WRITE`); §2.4 service mode, §2.6 grant
  ledger and `access-failed`, S0, Q11.
- **B3** adoption: confirmed (WAL in `knowledge.sqlite` and `telegram.sqlite`; the missing tables); §5 core extraction.
  `bi_source_ownership` exists in `telegram.sqlite` (`telegram/channel-migration.ts`), as the review said.
- **B4** core callers: confirmed, plus one more the review did not list (`agent-plugins/git.ts` also imports
  `knowledge-git/git.ts`); §4.1–4.4, S4.
- **B5** assistant contract: confirmed; §4.1–4.2 rewritten. Revision 1's "clickable citation chips" did not exist and
  are dropped; today's tool card and label stay.
- **S1–S6**: confirmed; §3.1 rows 6–8, 12, 16–19, §3.3, §6, §7, §4.2, S4, S7, S9.
- **S7** estimate: resized per step (94 → 162.5 hours). One correction to the review: 29 test files construct
  `KnowledgeStore` or `DocumentExtraction` directly (about 70 import the package), not about 73.
- **Nits**: `needs-update` and its message are new in S2 (§7); doctor, PDF assets and message codes in S4; re-import
  backup (§5.2); writer lock and failure mapping (§3.1 row 4, §3.4).
