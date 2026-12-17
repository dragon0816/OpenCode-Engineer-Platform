# Knowledge-Base Application independent of the OEP core

Design · 2026-12-17 · branch `t3/kb-independence-design`, based on `21875fc` (head of `t3/compact-kb-builder-header`,
not merged to main; main is at `6d5cad5`, OEP 1.0.65) · no product code changes · target **OEP 1.0.66**, Knowledge-Base
**1.3.0**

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
  runtime OEP already ships, isolated like today's Python workers: AppContainer plus Job object, no network, file access
  only to its own data folder and the knowledge-base folders the owner bound). About 1 MB of Knowledge code moves into
  it almost unchanged; only its imports of core modules become interface calls.
- Core keeps a **service API 1.0** of 15 host calls (model, external helper, worker jobs, outbound HTTPS and Git with
  credentials held by core, folder pick, secrets, schedule, channel reply, notify, navigation, publish consent) and 8
  calls into the app (start, migrate, stop, page call relay, agent tool call, grant catalog, intake delivery, schedule fire). The
  page bridge gains one method, `service.call`, and loses the ~60 `bi.*` engine methods.
- The main assistant keeps answering with citations: the app **contributes agent tools** under the existing names
  (`oep_knowledge_ask`, `oep_bi_query`) and its guidance text through the manifest; core only routes the call and
  renders the citations it gets back in a fixed format.
- Existing data is **adopted by copy**: the app's first start under 1.3.0 copies its tables and files into its own
  data folder and leaves the originals untouched, so a rollback to OEP 1.0.65 still finds them.
- Frozen BI keeps working by **running its page against the app's service** (option C in §6, owner decision).
- Estimated **94 agent-hours** of work in 14 steps (§8); with parallel agents the critical path is about 60 hours.
- 9 owner decisions are listed in §9, each with a recommendation.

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
- **One process per enabled app**, started by core when OEP starts (the app has intake and schedules) and kept running
  while the app is enabled. No idle shutdown, so no new time limit.
- **Start.** Core stages the service bundle read-only, starts it in the sandbox (§2.6) with a pipe on stdin/stdout, and
  sends `app.start { apiVersion, appVersion, dataDir: <handle>, locale, oepVersion }`. The service answers with its
  `ready { api, methods }`. Core accepts calls for the app only after `ready`.
- **Update** (import of a newer `.oepapp`, same consent as today): stop the old service (`app.stop`, then the Job is
  closed), install, start the new one with `app.migrate { from, to }` before `ready`. A failed migrate leaves the app
  shown as "could not start: <reason>" with the existing 「回退應用程式」 action; the data the migrate touched is the
  app's own business (§5 rules apply).
- **Disable** stops the service; **uninstall** stops it and handles `plugin-data/<id>/` as today's uninstall does.
- **Rollback** (`POST /api/applications/<id>/rollback`) is the update path with the previous version.
- **Crash.** If the process exits without `app.stop`, pending calls fail with `service-restarted`, and core restarts
  it with a growing pause (1 s, 5 s, 30 s, then every 5 min), never giving up, and shows "Knowledge-Base is restarting
  (<n> times since <time>)" on the app page and in Applications. No crash count limit, so no new limit. Long work (a
  conversion run, an automatic run) is persisted by the app and resumed or marked failed by the app's own start-up
  recovery, as the adapter does today after a restart.
- **Python jobs started by the service** are owned by the service: when it dies, core cancels them (Job object close).

### 2.5 Channel and contract

- **Transport.** Length-prefixed JSON-RPC 2.0 frames over the service's stdin/stdout, both directions, the same framing
  and parser hardening as the worker RPC (null-prototype parse, forbidden keys refused, per-method schema).
- **Bytes.** Up to 16 MiB inline per frame (the existing bridge limit). Larger content (documents, attachments, Git
  packs) is passed as a **handle** to a file in a per-call exchange folder that core creates inside the app's data
  folder; no new size limit is introduced.
- **Concurrency.** The existing bridge figure: 64 calls in flight per direction.
- **Versioning.** The **service API** has its own SemVer, `1.0.0` in OEP 1.0.66. Added methods or optional fields ⇒
  MINOR; removal or meaning change ⇒ MAJOR, and core keeps the previous MAJOR for the rest of OEP 1.x. The manifest's
  `api` range is checked at preview, install and start, next to `oepCompatibility`; the service can feature-detect
  with `host.info().methods`. The page bridge keeps its own SemVer and goes to **1.1.0** (adds `service.call`).
- **One source of truth.** `packages/app-api/` (new) holds the JSON schemas of every method in both directions, the
  error codes and the version constants. Core's dispatcher and the app SDK's client are both generated from it. It is
  the only code the app shares with core at build time; the SDK bundles it.

### 2.6 Security

- **Isolation.** The service runs under the same wrapper as Python workers: AppContainer, Job object (kill on close),
  no network capability, no access to OEP's data root, the owner's profile or the credential store. This is **less
  privilege than today**: the same code now runs inside the adapter with the adapter's full rights.
- **File access** is granted by ACL to the AppContainer identity on exactly:
  - the app's data folder `plugin-data/oep.kb-sources/` (read/write);
  - the knowledge-base folders the owner bound (local folder sources, working repositories, Git checkouts), read/write;
  - its staged bundle (read).

  New folders come only from `folders.pick`, the host's native dialog, which is the owner's consent, as today's folder
  binding is. Folders bound before the upgrade are granted during adoption from the existing binding records (§5). This
  is the existing consent moved, not a new prompt. *Flag:* granting the ACL itself is new mechanics; it is not a new
  approval step.
- **No new secrets exposure.** Credential values never enter the service: network and Git calls name a credential and
  core attaches it (§3). The knowledge-server connect flow, which today receives a token in a response, uses
  `captureCredential` so core stores the token and strips it from the response.
- **Network** only through `net.request` and `git.remote`, to hosts declared in the manifest or to named endpoints the
  owner configured (the knowledge server, the Marketplace).
- **Privilege.** Today only the two first-party ids may call the builder engine (`biAccess`, owner decision
  2026-12-11). After the move there is no builder engine in core. The Knowledge-specific privileges that remain —
  contributing the tools named `oep_knowledge_ask`/`oep_bi_query` and running helpers on confidential text under the
  2026-12-16 exception — stay limited to the first-party id `oep.kb-sources`, so no access widens and no new gate is
  added. A declared permission for third-party apps comes later, as decided on 2026-12-11.
- **Gate and limit check.** This design adds no permission, approval or classification gate and no time or turn limit.
  Points the owner should look at because they are close to the rule:
  1. The new manifest components (`services`, `agentTools`, `help`, installed `skills`) appear in the existing install
     and update consent like any permission change (as `intakeSources` did in 1.2.9). No extra step.
  2. The ACL grant above (mechanics, not a prompt).
  3. Existing limits that move unchanged: helper run timeout (two minutes plus twenty seconds per item, at most ten
     minutes), helper input size and secret check, worker `timeoutMs`, bridge message sizes. Their values become part
     of the interface contract.
  4. The crash restart pause (§2.4) never stops trying, so it is not a limit.

## 3. Communication interface: what the app asks of OEP

Each call exists only because the app cannot do it itself inside the boundary: it needs a credential the app must not
see, the network the app does not have, a host UI the frame cannot draw, an OEP-owned runtime, or a shared OEP
resource. Calls marked *existing* already exist on the bridge or worker RPC and keep their permission checks.

### 3.1 Service → core (host calls)

| # | Call | Does | Why it must be core | Perm |
| --- | --- | --- | --- | --- |
| 1 | `host.info` | versions, locale, method list | versioning | none |
| 2 | `llm.complete` / `llm.models` | one Gateway completion (streamed), model aliases | Gateway credentials and the confidentiality rule are core; the app has no network | `modelBroker` *(existing, today job-only)* |
| 3 | `helpers.list` | external helpers with `ready` and `reason` (`disabled`, `missing`, `signed-out`, `checking`, `probe-failed`, `probe-timeout`, `unavailable`) and what they can run (`staged-json`); `{ recheck: true }` probes again (§3.4 R1) | helper CLIs, their sign-in and settings are core | `helpers.run` (new name for an existing capability, first-party) |
| 4 | `helpers.run` | one restricted helper run: task text, input files, expected output file and its size limit, timeout; fails with a typed `{ failure, reason }` (§3.4 R2), never a generic error | the helper profiles, staging, sandbox, secret check and input limit are core; the app must not start CLIs or see the owner's sign-in | same |
| 5 | `jobs.start` / `jobs.status` / `jobs.cancel` | run the app's own Python worker | the isolation wrapper is core | `worker.run` *(existing)* |
| 6 | `net.request` | HTTPS to a declared host or named endpoint (`kb-server:<id>`, `marketplace`), with `credential: <name>`, optional certificate pin of the endpoint, optional streaming (event streams for live knowledge-server updates), optional `captureCredential` | the app has no network; credentials stay in core | `outboundHosts` / `endpoints` *(existing `network.request`, extended)* |
| 7 | `git.remote` | `clone`, `fetch`, `push`, `ls-remote` for a repository in a granted folder, with a named credential and pin | network and credentials (the existing `GitRunner` environment: no credential helpers, header injection, pinned key) | `sourceBroker` *(existing)* |
| 8 | `secrets.status` / `secrets.request` / `secrets.clear` | ask the owner for a credential in the host dialog | values never reach the app | `credentialNames` *(existing)* |
| 9 | `folders.pick` | native folder/file dialog; grants the ACL; returns a handle | native dialog and ACLs are host | `sourceBroker` *(existing as `sources.pick`)* |
| 10 | `schedule.set` / `schedule.clear` | a schedule core fires (`schedule.fire`) and lists under 排程與工作 | one OEP scheduler with sleep/wake handling and one Schedules & Jobs page | `intakeSources: schedule` *(existing)* |
| 11 | `channel.reply` | reply or progress to a Telegram/delegation intake item | bot tokens and transports are core | `intakeSources` *(existing)* |
| 12 | `notify.post` | toast, attention item, job progress | host UI | *existing* (`notify.*`, `event.post`, `progress.emit`) |
| 13 | `nav.open` | open an app page, the review page, a chat, help | host UI | *existing* |
| 14 | `publish.consent` | the host's publish confirmation where it exists today | consent must be host UI | `publish.request` *(existing)* |
| 15 | `agents.grants` | which knowledge bases each agent may read (`agent_knowledge_reads`) | agent configuration is core (§4) | `agentTools` |

Not in the list on purpose: file system, SQLite, Git working-tree commands, Markdown, PDF and Office handling, retrieval,
validation, prompts, domain packs, review and approval logic, the inbox logic. The app does those itself.

### 3.2 Core → service (app calls)

| Call | When | Why |
| --- | --- | --- |
| `app.start`, `app.migrate`, `app.stop` | lifecycle (§2.4) | installation |
| `page.call { page, viewer, method, params }` | the app's own page called `service.call` | the page frame can only talk to core; core relays without interpreting |
| `tool.call { tool, args, context }` | an agent used an app tool (§4) | agents run in core |
| `grants.catalog` | Agents page lists grantable knowledge bases | the grant UI is core; the list is the app's |
| `intake.deliver { source, item }` | Telegram, web, schedule or delegation item matched the manifest's intake rule | transports are core |
| `schedule.fire { id }` | a schedule set by the app is due | scheduler is core |

### 3.3 Page bridge after the move

The page keeps the host methods it uses today (`viewer.*`, `session.*`, `nav.*`, `notify.*`, `secrets.*`, `sources.pick`
as `folders.pick`, `jobs.*`, `host.info`) and gains `service.call(method, params)`, relayed to the app's service as
`page.call`. The app chooses its internal method names freely (it can keep `bi.start`, `bi.convertoptions`, …), so the
page code barely changes. The ~60 `bi.*` methods, `knowledge.*`, `reviews.*` and `publish.request`'s engine part leave
`runtime.ts`.

### 3.4 Step 3 (extraction helpers) on the interface

Commits `f875e1e` (core), `16302f4` (page), `83bf261` (help) on `21875fc` added Knowledge code to the adapter. They are
not merged as they are; the migration reworks them:

| Step 3 piece | Today (on `21875fc`) | After the move |
| --- | --- | --- |
| Ready helpers only; unavailable ones with reason | `ExternalDelegations.biHelperReason()` and `biConversion().list/known/unavailable` | core `helpers.list` returns every active helper with `ready` and `reason`; the app filters and words them (Settings → LLM Provider fix text is app i18n) |
| Gemini CLI and Antigravity excluded | hard-coded in `biConversion()` | core reports what each helper can run (`staged-json`); those two do not |
| Copilot excluded (orchestrator decision 2026-12-17) | not in the list because the provider is not merged | **app policy**: the app's helper list leaves it out until the owner says otherwise; core needs no change |
| Extraction, conversion, benchmark, repair helper runs | `biHelperRun` with operations `bi-conversion`, `bi-extraction`, `bi-benchmark`, `bi-repair` | one `helpers.run { assistant, label, task, inputs[], output: { name, limit }, timeoutMs }`; `label` is free text for the run log, not an operation enum core knows |
| Timeouts | `biExtractionTimeout`, `biAnswerTimeout` in core | the formula moves to the app; core keeps only its existing ten-minute cap |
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
  failure (`failure: 'unavailable'` with the helper reason, as `knowledge.propose` does today); the app turns it into its
  own helper-specific message for repair and review, and into `benchmarkFailed` for the benchmark. No helper failure
  reaches the page as a generic error.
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

`oep_knowledge_ask` and `oep_bi_query` are broker-MCP tools (`opencode/broker-mcp.ts`), allowed per turn by
`scope.knowledge`/`scope.biQuery` (`opencode/permissions.ts`), executed in `http/chat.ts` against the launcher's
knowledge runtime (`KnowledgeAsk`, `queryBi`, `KnowledgeStore`), with edition citation labels added by chat. The guidance
texts (`knowledge-first.ts`, `bi-query-skill.ts`) are added to the system part. Grants are `agent_knowledge_reads`.
External helpers get the same tools through the per-run helper MCP bridge. Telegram's router calls `ask` directly.

### 4.2 After the move

- **The app contributes the tools** through a new manifest component (installation contract):

  ```json
  "agentTools": [ { "name": "oep_knowledge_ask", "input": "tools/ask.schema.json", "description": { "en": "…", "zh-TW": "…" },
                    "guidance": "tools/knowledge-first.md", "grant": "knowledgeBases" },
                  { "name": "oep_bi_query", "input": "tools/bi-query.schema.json", "description": { … },
                    "guidance": "tools/bi-query.md", "grant": "knowledgeBases" } ]
  ```

  Names stay the same, so prompts, `permissions.ts`, the helper bridge, saved conversations and the prompt-budget
  baseline keep matching. Only `oep.kb-sources` may declare these names (first-party, §2.6).
- **Routing.** Core registers each declared tool on the broker MCP for agents with a grant. A call becomes
  `tool.call { tool, args, context }` with `context = { agentId, origin (chat, Telegram, delegated, scheduled,
  helper), grantedKnowledgeBases[], locale, conversationId }`. Core still decides whether the tool is offered on this
  turn (existing per-origin rules); the app answers only for the granted knowledge bases.
- **Result contract (versioned with the service API):**

  ```json
  { "status": "answered" | "no-evidence" | "unavailable",
    "answer": "…",
    "citations": [ { "knowledgeBase": "kb-src-example", "edition": "…", "label": "…", "source": "…",
                     "locator": "p. 3", "quote": "…", "open": { "page": "oep.kb-sources.browse", "args": { … } } } ] }
  ```

  Core renders citations from this shape (the chip and its link are core chat UI); clicking opens the app's browse
  page with `nav.open`. The verification (quotes match evidence) is the app's job, as it is the knowledge runtime's
  today.
- **Guidance text** is the declared `guidance` file, added to the system part only when the tool is offered. Prompt
  budget: the same text moves, so the baseline does not change; the `prompt-budget` test reads it from the installed
  app.
- **Grants.** Agents keep their knowledge-base grants in `agent_knowledge_reads` (core). The Agents page lists
  grantable knowledge bases from `grants.catalog`.
- **Telegram and delegated turns** use the same tool route; the router stops calling `ask` directly.
- **App missing or disabled.** The tools and guidance are not offered; an agent with grants shows "Knowledge-Base is
  not enabled" in its settings. Workflow-card vaults depend on Q2.
- **Skills.** `components.skills` is now installed: each Skill becomes an app-owned, read-only entry in the Skill
  library, reusing the agent-plugin path (DECISIONS 2026-12-08, phase 3) and granted per agent as plugin Skills are.
  The app's convert Skills stay payload files that only the app reads.

### 4.3 Workflow cards (Q2)

Workflows and the sales interview bot save cards into `knowledge.sqlite` as Workflow-card vaults (`sales-notes`,
publisher `oep-workflow`), and agents can ask them through `oep_knowledge_ask`. They are not Knowledge-Base features.

- **S1 (recommended).** Core keeps Workflow cards: their tables stay in core's `knowledge.sqlite`, core keeps the
  minimal store, ask and retrieval code for those vaults only (owned by Workflows), and `oep_knowledge_ask` routes by
  vault: Workflow-card vaults to core, Knowledge-Base vaults to the app. The built-in sales interview bot keeps working
  with no app installed. Cost: ~25 KB of ask/retrieval code exists in core and in the app and can drift; a contract
  test runs the same questions through both.
- **S2.** The app owns all vaults; Workflows save cards through an app-provided call. One store and one Q&A path, but
  the built-in bot and Workflow saving stop working without the app, and core depends on the app.

### 4.4 Review and the other Knowledge pages

The 審核 page (`review.js`, `card-review.js`, `bi-review-markdown.js`), the knowledge browser, Git, quality and export
views and the 能力 → 知識 tab become **app pages** (`oep.kb-sources.review`, `.browse`, …), with the review store in the
app. Core keeps the generic parts that already exist: the attention badge (`notify.post`), the Applications navigation
that shows app pages, and the publish confirmation (`publish.consent`). Where the workbench links to these places today
(chat citation, a Telegram notice, Jobs), it uses `nav.open` to the app page. **Owner** (Q4): the alternative is to keep a
core review page that renders app-supplied review items; recommended against, because review and approval are where most
Knowledge changes happen.

## 5. Data compatibility

### 5.1 What exists (knowledge bases built on OEP 1.0.61 to 1.0.65)

| Data | Where (`<DATA>` = OEP data root) | Owner after the move |
| --- | --- | --- |
| Vaults, passages, publications (published versions), blobs, benchmark sets, classifications, published imports, conversion revisions, Git editions, live passage terms, source ownership | `knowledge.sqlite` (+ WAL) | App for Knowledge vaults; core for Workflow-card vaults (Q2 S1) |
| Build runs, documents, originals, schemas, convert Skills and choices, authoring projects, benchmark reviews | `bi-documents.sqlite` (BI), `kb-sources-documents.sqlite` (Knowledge-Base) | App |
| Attachments | `knowledge-attachments.sqlite` | App |
| Local editions | `knowledge-local.json` | App |
| Publish repositories, legacy subscriptions | `knowledge-git/pub/*`, `knowledge-git/subs/*` | App |
| Stage settings, domains, question sets, assist audit, settings, viewer state, conversion originals | `plugin-data/<appId>/…` | App (already app-scoped) |
| Source bindings, Git checkouts, knowledge-server connection and pinned certificates | `plugin-data/oep.kb-sources/sources/…` | App; credential values stay in the OS credential store (core) |
| Inbox schedules and occurrences, spooled Telegram items | `telegram.sqlite` (`bi_schedules`, `bi_occurrences`, inbox rows) | App for schedules and Knowledge inbox state; the transport spool stays core |
| Knowledge grants | `web.sqlite` `agent_knowledge_reads` | Core |
| Working repositories and local folder sources | owner-chosen folders (`manifest.json`, `current.json`, `.oep-editions/`, `.oep-write`) | App (granted by ACL) |
| Published versions on the knowledge server and in Git remotes | remote | unchanged |
| Gateway audit | `knowledge-gateway.jsonl` | App writes its own from now on; the old file stays |

### 5.2 Adoption by copy (recommended)

1. KB 1.3.0's `app.migrate { from: "1.2.x", to: "1.3.0" }` runs once. Core passes read-only handles to the legacy
   files listed above (only those) and grants the ACLs for the bound folders found in the existing binding records.
2. The service copies each SQLite file with the SQLite backup API into `plugin-data/oep.kb-sources/service/`
   (knowledge.sqlite: only Knowledge vaults and the blobs they reference), copies the JSON and folder data, then checks
   row counts and content digests table by table, and writes `adopted.json` (source file digests, counts, time).
3. Core marks the Knowledge vaults in its own `knowledge.sqlite` as owned by the app (one row in a new
   `vault_owner` table) and stops reading them. It deletes nothing.
4. Before copying, the service checks free space (it needs about the size of the copied files) and stops with a clear
   message if there is not enough. Nothing is half-adopted: the copy goes to a staging folder that is renamed into place
   only after the checks.
5. **Schema versions.** The store's existing schema upgrades (`verify*` functions and `ingest-migrations.ts`) move with
   the store, so the app opens any schema written by 1.0.61–1.0.65. Test fixtures are produced by
   `scripts/windows/data-snapshot.mjs` from synthetic knowledge bases at each of those tags (§8 S9).
6. **Settings** (`plugin-data/<appId>/settings.json`, viewer state, stage settings) are already app-scoped and are read
   in place. Browser `localStorage` keys were already moved to `viewer.*` in 1.0.60.

Why copy and not move: a rollback to OEP 1.0.65 (with KB 1.2.x restored) finds the original files unchanged. What it
does not find is work done after the upgrade; the release notes say so, and re-upgrading offers 「再次匯入舊資料」 in the
app when the legacy files changed after `adopted.json` was written (app logic, not a core gate).

Rejected: moving the files (breaks rollback), letting the service open core's `knowledge.sqlite` in place (two
processes writing one file, and core keeps reading Knowledge rows), and leaving the data in core behind a data-access
interface (every store call becomes IPC, and core would keep Knowledge data logic).

## 6. Frozen BI Knowledge 1.9.8 (owner decision Q1)

BI 1.9.8's page is frozen bytes. It calls bridge 1.0 `bi.*` engine methods, which after the move no longer exist in
core. Its Python worker is its own frozen copy. Its knowledge bases sit in the same files (`bi-documents.sqlite`,
non-`kb-src-` vaults in `knowledge.sqlite`, `plugin-data/oep.bi-knowledge/`).

| | A. Frozen compatibility layer in core for BI only | B. "Move to Knowledge-Base" now, remove BI | **C. BI page runs on the Knowledge-Base service** |
| --- | --- | --- | --- |
| What | keep today's `bi/*`, pk and `bi.*` dispatcher in core, frozen, used only by `oep.bi-knowledge` | KB 1.3.0 imports BI knowledge bases (vaults, build data, domain settings, schedules); BI leaves the release; the owner uninstalls BI | core relays BI's `bi.*` page calls to the KB service with `{ caller: "oep.bi-knowledge" }`; the service runs them in BI mode (`multiSource` false, the branches already exist); KB adopts BI's data too |
| Core stays Knowledge-free | **No** (~650 KB of Knowledge code stays) | Yes | Yes (one relay rule keyed to the BI id) |
| BI users | unchanged | must move; whether BI bases can be continued in KB is not verified (freeze decision 2026-12-15) | unchanged screens; need KB installed |
| BI's worker | its own | gone | the service starts BI's frozen worker for BI calls (one cross-app `jobs.start` allowed only for this pair) |
| Work | ~4 h to fence | ~8 h plus the verification the freeze asked for | ~5 h |
| Risk | Knowledge code in core drifts from the app; two stores of the same data | data or feature loss for BI bases if the check fails | BI behaviour now depends on KB service code; BI tests must stay green on every KB release |

**Recommendation: C for OEP 1.0.66**, then B as its own task once the verification shows BI bases continue in KB; BI
leaves releases only after that and the owner's OK (as recorded 2026-12-16). With C, BI installed but KB not installed
or disabled shows 「BI 知識庫需要啟用『知識庫（多來源）』才能繼續使用」 with an import button; BI data is untouched.

## 7. Compatibility matrix

| App | OEP ≤ 1.0.65 | OEP 1.0.66+ |
| --- | --- | --- |
| **KB 1.2.x** (no service, page uses `bi.*`) | works as today | **Defined refusal.** Registry marks it `needs-update: knowledge engine moved into the Application`; the page shows the existing 「需要更新應用程式」 with an import button; intake for its targets pauses with the existing paused notice (sources kept); its agent tools are not offered. Data untouched. OEP 1.0.66 offers the bundled KB 1.3.0 on first start (Q3) |
| **KB 1.3.x** (`services` with `api: "^1.0"`, `oepCompatibility ">=1.0.66 <2.0.0"`) | **Refused at preview and install**: the strict parser refuses the unknown `services`/`agentTools`/`help` keys, and `oepCompatibility` says it needs OEP 1.0.66 (existing message) | works |
| **KB 1.4+ needing service API 1.1** | refused | OEP 1.0.66 refuses at install by the `api` range ("needs a newer OEP"); feature-detected optional calls degrade inside the app |
| **BI 1.9.8** (frozen) | works as today | Q1 = C: works while KB 1.3.x is enabled; otherwise the notice above. Q1 = A: works. Q1 = B: refused with "moved to Knowledge-Base" |
| **OEP 1.0.66 → 1.0.65 rollback** with KB 1.3.x installed | KB 1.3.x shown as incompatible; the existing 「回退應用程式」 restores KB 1.2.x (the registry keeps the previous version), which reads the untouched legacy data (§5.2) | — |
| **KB 1.3.0 → 1.3.1** (UI or logic fix) | — | import only; same permissions ⇒ in-place replace; service restarts with `app.migrate` |

The `0.0.0 ||` prefix in today's `oepCompatibility` (for development cores, which report 0.0.0) stays in KB 1.3.x, so
tests on a development core keep working.

## 8. Migration plan

### 8.1 Steps

Estimates are agent-hours of coding and testing at AI-agent speed, without buffers. The real bottlenecks are named
instead: full suite runs (`npm test` is about 1,520 tests), the browser suites, and the owner's field test on a company
test PC.

| Step | Content | Code h | Test h | Tests that must stay green / are added |
| --- | --- | --- | --- | --- |
| S0 Spike | Node service under the worker wrapper: `node:sqlite` with WAL, stdio framing, ACL grant on a picked folder, local `git` inside the container, no network; record results in DECISIONS | 1.5 | 0.5 | new spike test in `tests/contract/app-service-isolation.test.ts` |
| S1 Interface package | `packages/app-api`: schemas, error codes, versions; host dispatcher and SDK client generated from it | 3 | 1 | new: schema round-trip and fuzz tests (oversized, nested, `__proto__`) |
| S2 Installation | manifest `services`, `agentTools`, `help`, installed `skills`; parser and SDK validator; service start/stop/migrate/crash restart; relay `service.call`; replace `biAccess`/`inboxApplications`/`builderPageVersions` hard-coding with declared components keyed to the first-party id | 6 | 2 | `test:plugins`, `application-*`, `frozen-applications`; new: lifecycle, crash restart, update with migrate, permission matrix (every call × with/without its permission) |
| S3 Host calls | `llm.complete`, `helpers.list/run` (generalized from `biHelperRun`), `net.request` with endpoints, credentials, pins, streams and credential capture, `git.remote`, `folders.pick`, `schedule.*`, `channel.reply`, `notify`, `nav`, `publish.consent`, `agents.grants` | 7 | 3 | `external-helpers`, `plugin-runtime`, `knowledge-git*` and the knowledge-server client tests port; new: one contract test per call |
| S4 Untangle Not-Knowledge code | core document reading gets its own worker copy (web read, rendered read, document recognition, Workflow authoring); `canonical`/`sha256`/`isLocalAbsoluteFolder`/`portableLimit` to a core utility module; `link-intake` into `plugins/network`; Workflow cards (Q2 S1); channel store for scheduled tasks; test fixture out of `main.ts` | 4 | 2 | web-read, document-recognition, Workflow and sales-interview suites, `workflow-knowledge-card` |
| S5 Move the backend | `bi/*`, pk Knowledge parts, `knowledge-sources`, `knowledge-git`, `knowledge-attachments`, `knowledge-local`, share-platform knowledge, launcher knowledge runtime, inbox (`BiService`, dispatch, scheduler, progress texts), Knowledge routes → `plugins/kb-sources/service/src`; core imports → interface calls; esbuild bundle | 10 | 4 | `test:knowledge`, `bi-*` contract tests, `kb-table-rows`, `bi-repair-passages`, run against the service in-process and as a process |
| S6 Move the UI | `plugins/shared-ui` stops importing `apps/web/src`; the bundled modules and the shell-only pages move into the app (build, review, browse, Git, quality, export, 知識 tab); ~1,400 keys per locale into app catalogs; shell keeps a few generic strings | 7 | 3 | `test:e2e:application-builders`, `application-ui`, `web-i18n`; new: static check that `apps/web/src` imports no Knowledge module |
| S7 Help, Skills, prompts | 7 help pages into the app (`components.help`, served by the help system from the package); guidance texts as `agentTools.guidance`; convert Skills read only by the app; plugin-developer Skill text | 2 | 1 | help anchor check (`build:help`) extended to app help |
| S8 Assistant integration | tool route, context, citation contract, Telegram router, helper MCP bridge, Agents grant list | 3.5 | 1.5 | `knowledge-use`, chat knowledge tests, prompt-budget; new: tool contract test with a fake app |
| S9 Data adoption | `app.migrate` copy with checks, `vault_owner`, free-space check; fixtures from 1.0.61–1.0.65 | 3.5 | 2.5 | `test:upgrade`, `backup-restore`; new: adoption from each fixture, rollback to 1.0.65 sees the original data, re-adoption |
| S10 BI (Q1 = C) | relay for `oep.bi-knowledge`, BI mode in the service, cross-app worker start for that pair, notice when KB is missing | 3 | 2 | `test:e2e:bi-plugin`, BI parts of `application-builders`, `test:bi-parity` |
| S11 Remove from core | delete moved code; static boundary check: core imports nothing under `plugins/kb-sources`, the app imports only `packages/app-api` | 2 | 1 | `lint`, `typecheck`, full `npm test` |
| S12 Test port | move Knowledge suites under `plugins/kb-sources/tests` with their own scripts; `kb-sources`, `kb-inbox`, `knowledge`, `bi-extraction`, `bi-ocr`, `bi-quality`, `kb-server` run against the packed app | 6 | 6 | everything above, plus the full browser chain |
| S13 Release and review | release script takes the app's built package; release notes; independent review round and fixes; DECISIONS/TASKS/HANDOFF | 3 | 3 | all release gates (§8.3) |
| **Total** | | **61.5** | **32.5** | **94 agent-hours** |

**Order and parallelism.** S0 → S1 → (S2 ∥ S3 ∥ S4) → S5 → (S6 ∥ S7 ∥ S8 ∥ S9 ∥ S10) → S11 → S12 → S13. With
parallel agents the critical path is about 60 agent-hours. S5 is the largest single step and should be split by module
group (build engine, sources and Git, inbox, Q&A) across agents after S1 fixes the interface.

### 8.2 Rollback plan

- **During development**: every step lands on the integration branch behind a passing gate; nothing reaches main until
  S13.
- **For users**: (1) OEP 1.0.66 → 1.0.65 with 「回退應用程式」 to KB 1.2.x; legacy data untouched (§5.2). (2) KB 1.3.1 →
  1.3.0 by the same action; the app's migrate must keep its own data readable by the previous 1.3.x (a rule for app
  releases, tested in S9).
- **If the move slips**: 1.0.66 does not ship half of it. The cut is all or nothing because the owner chose one move;
  the fallback is to release 1.0.66 without the move and keep KB 1.2.x rounds going on 1.0.65's core.

### 8.3 Release gates

- `test:plugins` gains the service lifecycle, permission matrix and crash tests; it runs the packed KB 1.3.0 and a
  synthetic minimal service app.
- New `test:app-api` (contract tests of every call in both directions against a fake app and a fake host).
- **Knowledge-server and Marketplace** checks (`kb-marketplace`, `kb-server`, the knowledge-server client tests, `kb-connection-errors`)
  move with the app but stay in the OEP release gate, run against the packed app.
- **Upgrade tests** (`test:upgrade`, `application-upgrade`): adoption from 1.0.61–1.0.65 fixtures, KB 1.2.x refusal on
  1.0.66, KB 1.3.x refusal on 1.0.65, rollback both ways, BI per Q1.
- The import-only proof (`application-builders-browser`: a synthetic patch build of the app changes UI, flow **and a
  service method**, imported with no OEP rebuild or adapter restart) becomes the acceptance test of the owner's goal.
- `npm run scan` 0 hits, `lint`, `typecheck` and the full `npm test` as today.

## 9. Owner decisions, risks and open questions

Each has a recommendation; all are open until the owner answers.

1. **Q1 — Frozen BI 1.9.8.** A frozen core layer, B migrate and remove now, or C BI page on the KB service.
   *Recommended: C* for 1.0.66, then B as a separate task after the verification and the owner's OK (§6).
2. **Q2 — Workflow cards and the sales interview bot** use the knowledge store but are not Knowledge-Base.
   *Recommended: S1*, core keeps Workflow-card vaults and their minimal Q&A; the tool routes by vault (§4.3).
3. **Q3 — Upgrade users lose Knowledge until they import KB 1.3.0.** OEP has no automatic install of bundled
   Applications. *Recommended:* on first start of 1.0.66, show the existing update preview for the bundled KB 1.3.0
   (one click, same consent; not an automatic install, so no new gate).
4. **Q4 — The review (審核) page** moves into the app or stays a core page fed by the app. *Recommended: into the app*;
   core keeps the attention badge and the publish confirmation (§4.4).
5. **Q5 — Knowledge server and Git credentials.** The client protocol, connect flow and pin trust UI move into the app;
   the credential values, the authenticated request and Git network operations stay core (`net.request`, `git.remote`,
   `captureCredential`). *Recommended: as described*; the alternative (the app holds its own credentials) would expose
   secrets to app code.
6. **Q6 — The knowledge server program** (`apps/kb-server`). *Recommended:* move it under the app's source tree with its
   own build and release artifact; split `packages/contracts/src/kb-server.ts` into the Marketplace sign-in part (core)
   and the rest (app). Not shipped inside the `.oepapp`.
7. **Q7 — Main assistant tool names.** *Recommended:* keep `oep_knowledge_ask` and `oep_bi_query`, declared by the app
   and reserved for the first-party id (§4.2). Renaming them would change prompts, saved conversations and helper
   bridges for no gain.
8. **Q8 — Document reading used by core features** (web reader, rendered read, document recognition, Workflow
   authoring) runs through BI's Python today. *Recommended:* core keeps its own copy of the reader it needs (Not
   Knowledge); the app keeps its own. Accept that the two copies can diverge.
9. **Q9 — The step-3 commits** (`f875e1e`, `16302f4`, `83bf261`) are on `t3/compact-kb-builder-header`, not on main.
   *Recommended:* do not merge them into core; S3 and S5 rebuild them on the interface (§3.4) and must meet the Gemini
   review requirements R1–R4 listed there. KB rounds on 1.0.65 keep
   shipping from that branch until the move lands.

**Risks.**

- **Size of the move in one release** (~1.4 MB of code plus ~1,400 strings per locale): mitigated by the interface
  first (S1), the in-process run of the service in tests before it runs as a process, and the all-or-nothing cut in §8.2.
- **Node in an AppContainer** is not proven here (S0). If the spike fails, the fallback is a Job object with a
  restricted token and a low integrity level, without AppContainer; weaker, and the owner decides.
- **ACL grants on owner folders** can fail on network shares or folders the owner does not own; the app then shows
  「無法授權此資料夾」 with the reason and the folder stays bound but read-only. Tested in S0 and S9.
- **Duplicate code by design** (Workflow cards, document reading, utilities): independence means copies. Contract tests
  keep the shared formats aligned.
- **BI behaviour coupled to the KB service** (Q1 = C): BI's frozen page can be broken by a KB release; the BI suites
  become part of every KB release gate.
- **Performance**: page and agent calls cross one more process. Most are small JSON; documents go by handle. The S12
  browser suites measure a full build run against today's timings and report the difference.
