# Self-contained Applications: page UI and flow inside the `.oepapp`

Design · 2026-12-11 · branch `t3/application-self-contained-ui-design` at `4dc2a8c` · no product code changes ·
target release **1.0.60** (combined release; originally 1.0.61, see §8.1)

Owner decision (2026-12-11, DECISIONS 「Applications truly independent of the OEP core」): **選 A**. An Application
(`.oepapp`) ships its own page UI and its own logic. Updating the UI or the flow of an Application must only need
importing a new `.oepapp`, never a new OEP release.

## 給擁有者的摘要

- 應用程式的頁面改由應用程式自己帶著走：頁面程式放在 `.oepapp` 裡，OEP 用一個「隔離的框」（沙箱 iframe）顯示它。框裡的程式碰不到 OEP 的其他畫面、資料或網路，只能透過一條有版本號的「傳話通道」（bridge）請 OEP 幫忙做事，而且每一件事都先對照應用程式安裝時宣告的權限。
- 建立知識庫頁面（目前寫死在 OEP 的 `bi-builder.js`）搬進「知識庫（多來源）」與「BI Knowledge」兩個應用程式。之後改畫面、改步驟順序、改設定表單，只要匯入新的 `.oepapp`。
- 留在 OEP 核心的是「代理人」（broker）：知識庫儲存與版本、轉檔/擷取/審核/發布的引擎、Git 與知識伺服器連線、憑證保管、網路出口規則、模型呼叫。這些牽涉安全與共用資料，應用程式只能「請求」，不能自己做。
- 已有的知識庫、版本、設定都不動（資料本來就存在核心）。舊版應用程式在新 OEP 上照舊可用（OEP 暫時保留舊頁面兩個版本）；新版應用程式在舊 OEP 上會被安裝畫面擋下並說明要先升級 OEP。
- 第一階段先搬「知識庫（多來源）」的建立頁，通道只開這頁用得到的功能。估計 1.0.61 全部完成約需程式 17 個工作天、測試 14 個工作天（AI agent 執行，部分可平行）。
- 需要您決定的事有 6 項，列在 §8，每項附建議。

## 1. Today

### 1.1 What an Application ships

- `plugins/kb-sources` (`oep.kb-sources` 1.1.1) and `plugins/bi-knowledge` ship a manifest, one Python worker
  (`document.py`: convert, OCR, extract, dashboard; AppContainer-isolated, DECISIONS 2026-12-08/09) and one declarative
  page: [`payload/page.json`](../../plugins/kb-sources/payload/page.json) is `{ "format": "oep.plugin.page/v1",
  "paragraphs": [] }` plus en/zh-TW strings.
- A declarative page may hold at most 16 paragraphs, 8 worker actions and an optional settings form
  ([`apps/adapter/src/plugins/package.ts:333`](../../apps/adapter/src/plugins/package.ts#L333) `readViews`). There is no
  way to ship page code.

### 1.2 Where the builder page actually lives

- [`apps/adapter/src/plugins/runtime.ts:181`](../../apps/adapter/src/plugins/runtime.ts#L181) `page()` mints a page
  grant (token, 16 at most, expiring) and adds `biBuilder: true` (and `knowledgeSources: true`) **when the Application
  ID is `oep.bi-knowledge` or `oep.kb-sources`** (`:197–199`).
- [`apps/web/src/plugins.js:217`](../../apps/web/src/plugins.js#L217) then calls `openBiBuilder(...)` from
  [`apps/web/src/bi-builder.js`](../../apps/web/src/bi-builder.js) (3,136 lines), switched by `multiSource`. It imports
  ten `bi-*.js` helpers (about 2,200 lines), [`knowledge-sources.js`](../../apps/web/src/knowledge-sources.js) (753
  lines: source-kind picker, Git/server author panel, the Git token field), `document-preview.js`, `pdf-preview.js`,
  `knowledge-export.js` and 543 `biBuilder.*`/`kbSources.*` strings in `apps/web/src/i18n/*.js`.
- The page talks to the adapter through `POST /api/applications/<id>/runtime` with the `X-OEP-Plugin` grant token
  ([`apps/adapter/src/plugins/http.ts:109–150`](../../apps/adapter/src/plugins/http.ts#L109-L150)). The runtime
  dispatcher `call(grant, method, params)` ([`runtime.ts:870`](../../apps/adapter/src/plugins/runtime.ts#L870)) offers
  about 25 generic methods (`jobs.*`, `sources.*`, `data.*`, `settings.*`, `reviews.*`, `knowledge.*`,
  `publish.request`, …) and about 70 `bi.*` builder methods (`runtime.ts:471` `build`), each checked against the
  manifest permissions. `bi.*` is additionally gated by `biAccess` (`runtime.ts:400`) on the two first-party IDs.
- Source connectors are core: [`apps/adapter/src/knowledge-sources/`](../../apps/adapter/src/knowledge-sources/)
  (`service.ts` kinds `local`, `sharepoint`, `git`, `service`; `git.ts`; `openlab-client.ts` for the knowledge server;
  Git credentials in Windows Credential Manager), behind the manifest permission `sourceBroker: approved-sources`.
- The model goes through `modelBroker: approved-gateway`; the outbound network of workers goes through
  [`network.ts`](../../apps/adapter/src/plugins/network.ts) (declared `outboundHosts`, pinned IPv4, TLS verified, no
  redirects, 512 KiB responses).
- The whole extraction pipeline, including 自動執行 (`bi.start` mode `automatic`, `runtime.ts:686`), runs in the
  adapter (`packages/knowledge`).

**Consequence.** Every change to the 建立知識庫 page since 2026-12-08 (top row, stage pages, collapsible row, stage 2
file list) needed an OEP build; the Application version did not even change for most of them (DECISIONS 2026-12-09
「Versions … no bump」). That is what the owner rejected.

### 1.3 What "UI and flow" means in this design

| Layer | Example | After this design |
| --- | --- | --- |
| Page UI | the top row, stage bar, side panels, labels, layout, keyboard | **Application** |
| Client-side flow | which stage opens next, what a button does, which settings form shows, what is remembered per viewer, which source kinds are offered and in which order | **Application** |
| Source-kind specific logic | SharePoint library form, Git remote form, validation messages, a new source kind fetched over HTTPS | **Application** (forms) / Application worker (new kinds, §3.3) |
| Engine operations | convert, OCR, extract a chunk, verify a candidate, create an edition, submit a review, publish | **Core broker**, stable versioned API |
| Pipeline orchestration | the fixed order inside `bi.start automatic` | Core in 1.0.61 (owner question Q4) |
| Capabilities | files on disk, Git, the knowledge server, credentials, egress, model | **Core broker** |

## 2. The Application UI model

### 2.1 Options

| | A. Sandboxed iframe, opaque origin | B. Electron `<webview>` with its own partition | C. Web Components in the main page |
| --- | --- | --- | --- |
| Isolation from the workbench | Origin boundary: no DOM, cookie, storage or `fetch` access to the workbench; only `postMessage` | Separate guest page and session; strongest process separation | **None**: same origin, same cookies, full adapter API |
| Works in the plain-browser workbench | Yes | **No** (desktop only); two code paths | Yes |
| Current hardening | Fits: desktop already `sandbox: true`, `webviewTag: false` ([`apps/desktop/src/main.ts:78`](../../apps/desktop/src/main.ts#L78)) | Needs `webviewTag: true`, which Electron's security guide discourages | Relies on code review of every Application |
| Theming / a11y | Tokens passed over the bridge; frame is a normal document for screen readers | Same, plus focus crossing a guest boundary | Native |
| Cost | Moderate | High | Low |

**Recommendation: A.** Security first: C gives a third-party Application the owner's whole session and was never an
option for the Marketplace. B is stronger in theory but breaks the browser workbench, re-enables a tag the desktop
deliberately disables, and doubles the host. A gives the right boundary (no ambient authority: the frame can do
nothing except send messages the host chooses to answer) in both shells. Renderer-exploit isolation comes from
Chromium's renderer sandbox, which the desktop already turns on; same-site opaque frames are not guaranteed their own
process, and we do not depend on that.

### 2.2 How the page is loaded

- **Manifest.** A page gains an optional `ui` entry (format `oep.app/v1` only; contract 1.3.0):

  ```json
  { "id": "oep.kb-sources.build", "version": "2.0.0", "entry": "page.json", "titleKey": "page.title",
    "strings": { "en": "en.json", "zh-TW": "zh-TW.json" },
    "ui": { "entry": "ui/index.html", "bridge": "^1.0", "minHeight": 480 } }
  ```

  `page.json` stays (title, fallback paragraphs shown while the frame loads or when it fails). `ui.entry` names an HTML
  file in the payload; every file under `ui/` is listed in `manifest.files` with size and SHA-256 like any payload
  file, so the package digest and install consent cover the UI bytes.
- **Asset route.** `GET /api/applications/<id>/ui/<grant>/<path>` serves only files under the page's `ui/` folder of
  the verified, active package (looked up in the registry's verified payload, never from disk paths). `<grant>` is the
  page grant token from `page()`: the opaque-origin frame sends no SameSite cookies on subresource requests, so the
  capability travels in the path. It is valid only for that Application, digest and owner and expires with the grant.
  Allowed types: `.html .js .mjs .css .json .svg .png .webp .woff2 .wasm`, served with exact `Content-Type`,
  `nosniff`, `Cache-Control: no-store`.
- **Headers on every UI response:**

  ```text
  Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:;
    font-src 'self'; worker-src blob:; connect-src 'none'; frame-src blob:; form-action 'none'; base-uri 'none';
    object-src 'none'; frame-ancestors <workbench origin>; sandbox allow-scripts allow-forms allow-downloads
  Cross-Origin-Resource-Policy: same-site
  Referrer-Policy: no-referrer
  Permissions-Policy: camera=(), microphone=(), geolocation=(), usb=(), serial=(), hid=(), clipboard-read=(), payment=()
  ```

  No `'unsafe-inline'`, no `'unsafe-eval'`; `'self'` resolves to the asset route because the frame's base URL is that
  route. `frame-ancestors` names the workbench origin explicitly (the `secureHeaders` default `DENY` is replaced for
  this route only).
- **The frame element.** `<iframe sandbox="allow-scripts allow-forms allow-downloads" allow="" referrerpolicy="no-referrer"
  src="…/ui/<grant>/index.html">`. Without `allow-same-origin` the document gets an **opaque origin**; without
  `allow-popups`, `allow-top-navigation*` and `allow-modals` it cannot open windows, navigate OEP or show
  `alert()`. `srcdoc` and `blob:` documents are not used for the top frame because they inherit the workbench's CSP
  container.
- **Navigation lock.** A frame may still navigate itself. The workbench CSP `frame-src` governs child navigations; the
  host adds the UI route prefix and keeps today's Google embed hosts. On the desktop, `will-frame-navigate`
  (main process, `apps/desktop/src/main.ts`) refuses any sub-frame navigation outside `…/ui/<grant>/`. The host
  revokes the grant and shows the fallback on any second `load` event of the frame. In the browser workbench the
  residual risk is a navigation to the Google embed hosts (§6.4).

### 2.3 The bridge

- **Handshake.** After the frame's first `load`, the host creates a `MessageChannel` and posts
  `{ type: "oep.bridge", version: "1.0.0", port }` to that frame's `contentWindow` (target `*`, required for an opaque
  origin; safe because the host posts to the window it created, once, before any other script could navigate it, and
  checks the second-load rule above). All further traffic uses the port, never `window.postMessage`, so other frames
  and extensions cannot inject messages.
- **Messages.** JSON-RPC-like: `{ id, method, params }` → `{ id, result }` or `{ id, error: { code, message } }`;
  events `{ event, data }`. Bytes travel as transferred `ArrayBuffer`s (files in, PDF pages and attachments out).
  Limits per message: 256 KiB JSON, 16 MiB bytes (same as `addSource`), 64 calls in flight, 32 subscriptions.
- **Parsing.** The host parses with a schema per method into fresh null-prototype objects (no spreading of untrusted
  objects, `__proto__`/`constructor`/`prototype` keys refused), then calls the existing runtime dispatcher. The client
  library does the same with results.
- **Lifecycle.** Grant revoked (page closed, Application disabled or replaced, OEP shutting down) ⇒ port closed,
  `oep.bridge.closed` event, pending calls fail with `bridge-closed`.
- **Client library.** `@oep/app-bridge` (bundled into the Application by the SDK, ~6 KB): `oep.call`, `oep.on`,
  `oep.host` (version, locale, theme, granted permissions), helpers for each namespace in §2.5, typed (`.d.ts`).

### 2.4 Theming, i18n, accessibility, keyboard

- **Shared look.** The SDK ships `oep-tokens.css`, generated at build time from the `:root` tokens of
  [`apps/web/src/style.css`](../../apps/web/src/style.css) (spacing, type scale, radius, colours for light and dark),
  plus `oep-base.css` (form controls, buttons, fieldsets, focus rings) that reproduces the workbench's components. The
  Application bundles both, so it renders correctly offline and in preview. At run time the host sends
  `host.theme` = `{ scheme: "light"|"dark", tokens: {…} }` on connect and on change, and the client library writes the
  values as CSS custom properties on `:root`, so a later OEP palette change reaches old Applications without a repack.
- **i18n.** `host.locale` (`zh-TW` or `en`) on connect and `locale.changed` on switch. Strings live in the
  Application (`ui/i18n/*.json`); the SDK offers the same `message(key, vars)` helper semantics as `apps/web/src/i18n.js`.
  `page.json` strings stay for the title shown in the rail and the fallback.
- **Accessibility.** The frame gets `title` = the page title; the host keeps the page heading outside the frame and
  moves focus into the frame on open. Inside, standard semantics apply; screen readers read iframes in document order.
  The SDK's base CSS keeps the workbench focus ring. `prefers-reduced-motion` and forced colours work as in any
  document.
- **Keyboard.** Keys go to the frame while it has focus. Global shortcuts the workbench owns (rail switching, command
  palette, `Esc` to close a side panel the host opened) are forwarded: the client library listens for a fixed set and
  sends `ui.key`; the host decides. `F6` / `Shift+F6` move focus between the frame and the workbench regions. Tab order
  leaving the last element of the frame returns to the host (`ui.focusExit`).
- **Size.** The frame fills the page area; `ui.resize` is only used for embedded panels later.

### 2.5 Host API surface (bridge 1.0)

Bridge method names are the existing runtime method names wherever one exists, so the permission checks in
`runtime.call` stay the single source of truth. New methods go into the same dispatcher with the same `allow(...)`
pattern. "Perm" is the manifest permission checked on every call.

| Area | Methods | Perm | Notes |
| --- | --- | --- | --- |
| Host | `host.info`, `ui.ready`, `ui.title`, `ui.key`, `ui.focusExit` | none | versions, locale, theme, granted permissions |
| Workers | `jobs.start`, `jobs.status`, `jobs.cancel`, events `job.*` | `worker.run` + `workers[]` | existing; AppContainer unchanged |
| Model | `models.complete` (page-side), streamed | `modelBroker: approved-gateway` | today job-only; page-side added in phase 3 with the same size limits and the knowledge base's confidentiality rule |
| Sources | `sources.kinds`, `sources.pick`, `sources.connect`, `sources.list`, `sources.read`, `sources.add`, `sources.reference`, `sources.url`, `sources.sync`, `sources.push` | `sourceBroker: approved-sources` | `pick` opens the host's native folder/file dialog; the frame never sees an absolute path, only a handle and a display name |
| Files | `sources.add` (bytes from a file input or drop in the frame), `bi.attach*`, `bi.conversionasset`, the original-PDF runtime route | `sourceBroker` / builder | bytes by transfer |
| Builder engine | the ~70 `bi.*` methods, unchanged names and parameters | builder grant (Q1) | the 建立知識庫 page needs these; they stay core |
| Knowledge | `knowledge.editions.list`, `knowledge.cards.list` | `knowledge.read` + `knowledgeBases` | existing |
| Review / publish | `reviews.propose`, `reviews.status`, `bi.submit`, `publish.request` | `review.submit`, `publish.request` | publishing still opens the host's consent where it does today |
| App data | `data.read`, `data.write`, `settings.read`, `settings.write` | `data.*` + `plugin-workspace` | existing per-Application store |
| Per-viewer state | `viewer.get`, `viewer.set`, `viewer.delete` | none | new: per Application and owner, 64 keys × 4 KiB, replaces `localStorage` (opaque origins have none) |
| Session state | `session.get`, `session.set` | none | new: in memory per window, replaces today's `sourceDraft`/`biDraft` objects that survive page switches |
| Secrets | `secrets.status(name)`, `secrets.request(name)`, `secrets.clear(name)` | `credentials.use` + `credentialNames`; Git/server source credentials via `sourceBroker` | the host opens OEP's secret entry ([`apps/web/src/secret-entry.js`](../../apps/web/src/secret-entry.js)); the frame gets `{ set: true|false }`, never a value |
| Navigation | `nav.open({ target: "knowledge"\|"review"\|"project"\|"panel"\|"page"\|"help", … })`, `nav.external(url)` | none / host confirm | external links go through `openBrowserLink`'s existing rules |
| Notifications | `notify.toast`, `event.post`, `progress.emit` | `progress.emit` for progress | attention uses the existing `plugin-*` kinds |
| Previews | `preview.document({ handle })` | builder / `sourceBroker` | opens the host's reader for a source the grant can read (Office, HTML saved copy) |

**Versioning and compatibility.**

- The bridge has its own SemVer (`1.0.0` in 1.0.61). New methods or optional fields ⇒ MINOR; removal or meaning change
  ⇒ MAJOR, and the host keeps the previous MAJOR for the rest of OEP 1.x.
- `ui.bridge` in the manifest is a range checked at install (next to `oepCompatibility`) and at page open. An
  Application can feature-detect with `host.info().methods`.
- `oepCompatibility` stays the install gate. A package with a `ui` entry must declare a lower bound ≥ 1.0.61; the
  parser refuses otherwise, so the consent screen never offers a package OEP cannot show.
- Old OEP and a new package: the strict manifest parser (`package.ts:35` `object()` refuses unknown keys) and the
  `oepCompatibility` check both refuse, with the existing "needs a newer OEP" message.

## 3. Source connectors

### 3.1 Split

| Stays in core as a broker | Moves into the Application |
| --- | --- |
| Folder access under OEP's folder grants and Windows ACLs (`folder.ts`); native pick dialogs | The source-kind picker, its order and labels (`knowledge-sources.js`) |
| Git: system git, clone/fetch/push, credential storage in Windows Credential Manager (`git.ts`, `service.ts`) | Git and server forms, field validation, error wording, author panel layout |
| Knowledge server: identity tickets, TLS, account binding, publish (`openlab-client.ts`, `openlab.ts`) | Which server actions a page offers and when |
| Network egress: declared `outboundHosts`, pinned IPv4, TLS, no redirects, size caps (`network.ts`) | New source kinds as Python workers that fetch through `network.request` (§3.3) |
| Credential values, never shown | Asking for a credential at the right step (`secrets.request`) |
| Model calls (`approved-gateway`), confidentiality rules | Prompt texts and which step calls the model, where the engine allows |

### 3.2 Behaviour change: the Git token field

Today the Git token is typed into `knowledge-sources.js` and posted with the source (`apps/web/src/knowledge-sources.js:368`).
Inside a sandbox the Application would see the value. After the move the form shows a 「設定權杖」 button that calls
`secrets.request`, the host's secret entry stores it under the same credential name `service.ts` uses today, and
`sources.connect` refers to it by name. Existing stored Git credentials keep working unchanged.

### 3.3 Connectors shipped inside an Application

- **Python workers: yes, already possible.** A worker with `outboundHosts` and `credentials.use` fetches over
  `network.request` (host-mediated egress, `OEP/PLUGIN/<name>` credentials) and hands files back as sources. A wiki or
  a REST document store becomes a worker plus a form in the Application. The egress rules do not change: hosts are
  declared in the manifest, shown at install and enforced by the host.
- **JS in the page: no network.** `connect-src 'none'`. A page that wants data asks a worker or a broker. This keeps one
  audited egress path.
- **Not in the Application:** anything needing system git, the Windows credential store directly, folder grants or the
  knowledge server's identity tickets. Those stay brokers, extended by kind when needed.

**Recommendation:** the split above, with source *kinds* registered by core (`local`, `sharepoint`, `git`, `service`)
plus Application worker kinds declared in the manifest (new `components.sourceKinds: [{ id, worker, labelKey }]`,
phase 5, after 1.0.61 unless the owner wants it sooner — Q5).

## 4. Migration plan

### 4.1 Code move

1. Create `plugins/shared-ui/` (source only): the builder modules moved from `apps/web/src/` (`bi-builder.js`,
   `bi-*.js`, `knowledge-sources.js` UI half, the needed parts of `bi-convert.js`/`document-preview.js`), with every
   import of a workbench module replaced by a bridge call:
   - `request`/`api.call` → `oep.call`;
   - `openReview`, `openKnowledge`, `openProject`, `openPanel` → `nav.open`;
   - `openBrowserLink`/`openReader` → `nav.external`/`preview.document`;
   - `localStorage` → `viewer.*`; `sourceDraft`/`biDraft` → `session.*`;
   - `message()` keys → the Application's own catalogs (the 543 strings move, keys unchanged);
   - `pdf-preview.js` → pdf.js (Apache-2.0, already shipped by OEP) bundled into the Application, worker started from
     a `blob:` URL.
2. `plugins/kb-sources/ui/` and `plugins/bi-knowledge/ui/` are built from `shared-ui` by `scripts/plugins/bi.mjs`
   (esbuild, one ES module per Application, `multiSource` becomes a build-time constant). A contract test checks the
   two builds come from the same shared sources, like today's byte-identical Python payload check.
3. Versions: Knowledge-Base **1.2.0**, BI Knowledge **1.9.0**, page component **2.0.0**, `format: "oep.app/v1"`,
   `oepCompatibility: ">=1.0.61 <2.0.0"`, `ui.bridge: "^1.0"`. Worker and Python payload unchanged.
4. Core keeps `bi-builder.js` frozen as the **legacy builder** for packages without `ui` (Q2), then deletes it.

### 4.2 User data

- Knowledge bases, editions, builds, reviews, conversion Skills, domain settings, attachments, source bindings and
  receipts are stored by core (`packages/knowledge`, knowledge-sources store) and keyed by knowledge base, not by page
  code. The engine API does not change, so nothing is migrated.
- Per-viewer browser keys (`oep.kb-sources.topRowCollapsed`, `oep.kb-sources.domainScope.<vault>` and BI's scope keys)
  are read once by the host from the workbench `localStorage` on the first open of a `ui` page and written to
  `viewer.*`; the old keys are left in place for a rollback.
- Application settings (`settings.*`, `data.*`) and the install row (ID, digest, mailbox, events) are unchanged.

### 4.3 Upgrade and rollback matrix

| Case | Result |
| --- | --- |
| Old Application (KB 1.1.1, BI 1.8.x) on OEP 1.0.61 | Works with the legacy builder; the page shows 「有新版應用程式，匯入後可取得最新的頁面。」 |
| New Application (KB 1.2.0) on OEP ≤ 1.0.60 | Refused at preview/install: needs OEP 1.0.61 or later (existing message) |
| OEP 1.0.61 → 1.0.60 rollback with KB 1.2.0 installed | The registry marks it incompatible; the existing 「回退應用程式」 action (`POST /api/applications/<id>/rollback`, `registry.ts:156` previous version) restores 1.1.1, which the older OEP shows with its built-in builder. Data unchanged |
| KB 1.2.0 → 1.2.1 (UI fix only) | Import the `.oepapp`; same permissions ⇒ the existing in-place replace; open pages reload on the new digest |
| KB 1.2.0 → 1.1.1 on OEP 1.0.61 | Allowed (previous version); legacy builder shows it |

### 4.4 Proof that an import alone is enough

An e2e test installs KB 1.2.0, then a synthetic **1.2.1 built in the test** that only changes a label, a stage order
and a settings field in `ui/`, imports it through `/api/applications/install`, and asserts the new UI and flow with the
same OEP binary and no adapter restart. A static check fails the build if `apps/web/src` imports any builder module
after phase 6.

## 5. App SDK changes

- **Template** `oep-app new page-ui <folder>`: manifest with a `ui` page, `ui/index.html`, `ui/main.js` using
  `@oep/app-bridge`, `oep-tokens.css`, `oep-base.css`, en/zh-TW catalogs, a worker call and a `viewer.*` example.
- **Validation of UI assets** (in the shared parser, so install and SDK agree):
  - only the allowed extensions; no `.html` other than declared entries; total UI ≤ 8 MiB inside the 16 MiB package;
  - HTML: no inline `<script>` bodies, no `on*=` attributes, no `javascript:` URLs, no `<base>`, no external
    `http(s):` references (they would fail under CSP anyway; the check gives a readable error);
  - JS: no `eval`/`new Function` string (warning, CSP blocks it), no absolute `http(s)` imports;
  - every UI file listed in `manifest.files` (already required for all payload files).
- **Pack.** `oep-app pack` bundles UI files as-is; `oep-app build` (optional) runs the bundled esbuild on `ui/src` and
  writes `ui/`.
- **Preview.** `oep-app preview <folder>` starts a loopback server that serves `ui/` with the exact production CSP
  inside a host page with a **fake host**: fixture responses per method from `preview/fixtures/*.json`, a permission
  check identical to the manifest's, locale and theme switches. Real workers can be run through the existing Python
  fake host from the OEP-plugin repository later.
- **Live in OEP.** `oep-app install --dev <folder>` is **not** added: a developer packs and imports, so the consent and
  digest rules stay one path (Q6).
- **Tests.** Parser fixtures for valid/invalid UI packages; SDK parity (pack digest equals install digest);
  `@oep/app-bridge` unit tests against a fake port; the bundled-SDK e2e (`tests/e2e/app-sdk-bundled.test.ts`) extended
  with `new page-ui`, `validate`, `pack`, install, open the page and receive `ui.ready`.
- **Help.** `application-development` (en, zh-TW) gains "Page UI", the bridge reference, CSP rules, preview.

## 6. Security review

### 6.1 Threat model

An Application UI is untrusted code: first-party today, third-party from the Marketplace or a colleague's file later.
It must not reach anything its manifest did not declare and the owner did not consent to, and it must not be able to
spoof OEP's own UI for consent or secrets.

### 6.2 Findings and controls

| Risk | Control | Test |
| --- | --- | --- |
| XSS into the workbench | The Application never runs in the workbench origin; host renders bridge strings with `textContent` only (titles, toasts) | toast/title with markup renders as text |
| XSS inside the Application | Its own problem, bounded by the sandbox; SDK base helpers build DOM without `innerHTML`; CSP has no inline script | validator fixtures |
| Bridge abuse (forged calls, other frames) | MessagePort only, created per grant; unknown methods refused; schema per method; 64 in flight; per-method rate limits on `jobs.start`, `models.complete`, `secrets.request` | fuzz: random/oversized/nested messages, wrong types, after revoke |
| Prototype pollution | Null-prototype parse, forbidden keys, no object spread of input on host or client | `__proto__`/`constructor.prototype` payloads leave `Object.prototype` unchanged |
| Permission escalation | All checks stay in `runtime.call` against the verified manifest; an update with different permissions needs fresh consent (`registry.ts:200` `samePermissions`); builder methods need the builder grant (Q1) | matrix test: every method × with/without its permission |
| Grant theft | Token only in the frame's URL path and host memory; bound to ID, digest, owner, expiry; revoked on second load; `Referrer-Policy: no-referrer` | token from another Application or digest refused |
| Data exfiltration from the frame | `connect-src 'none'`, `img-src 'self' blob: data:`, `form-action 'none'`, no popups, no top navigation; desktop `will-frame-navigate` lock; workbench `frame-src` limits browser-mode navigations | navigation, `fetch`, `<img src=https://…>`, form post, `window.open`, beacon all blocked |
| Known CSP gap: WebRTC | CSP does not cover `RTCPeerConnection`. Desktop: set `webRTCIPHandlingPolicy: 'disable_non_proxied_udp'` and block in the permission handler where possible; measure in the phase 0 spike. Browser mode: residual | spike result recorded in DECISIONS |
| UI spoofing of consent or secrets | Consent, secret entry and publish confirmation are host dialogs outside the frame; the frame cannot draw over the host (no popups, bounded box) | screenshot test: secret dialog is host DOM |
| Clickjacking of the UI route | `frame-ancestors <workbench origin>` | frame from another origin refused |
| Supply chain (third-party Applications) | Package digest + install consent showing permissions, outbound hosts and "contains page code"; Marketplace v2 admin review with the inspection report; SDK validator; no remote code (CSP `'self'` only, `connect-src 'none'`) | install preview lists UI file count and size |
| Supply chain (npm in first-party UI) | First-party UI bundles only libraries OEP already ships (pdf.js); no new package without the license/maintenance check | release check lists bundled libraries |

### 6.3 Signing and the Marketplace

- `manifest.sig` is reserved and has no effect in v1 (`package.ts` `verifyPackage`). **Recommendation: no signing
  requirement in 1.0.61.** Integrity comes from the package digest bound to consent; provenance from the Marketplace.
- Marketplace v2 (`docs/design/MARKETPLACE_PACKAGES_V2_CONTRACT.md` on branch `t3/marketplace-package-uploads`,
  §2.2, §7): `application` packages always need an administrator other than the submitter; approval publishes the exact
  bytes; the inspection report lists every file with its kind. For Applications with a `ui` entry the report should add
  `components.ui = { pages, files, bytes, bridge }` and mark `ui/**/*.js` as `script` (the report already treats `.js`
  as `script`), so the reviewer sees page code. One additive field for that contract, recorded as a follow-up there.
- Offline `.oepapp` files from colleagues keep today's consent; the preview adds 「此應用程式包含自己的頁面程式（在隔離框中執行）」.
- First-party packages could later be signed with an OEP key so `biAccess`-style privileges follow the publisher
  rather than the ID (Q1).

### 6.4 Residual risks (accepted, stated plainly)

- WebRTC and navigation to the Google embed hosts in the **browser** workbench can carry data out of a malicious frame.
  The data a frame holds is what its permissions let it read; the desktop closes the navigation path.
- A renderer exploit is out of scope (same as today's workbench).

## 7. Phases and estimates

Estimates are AI-agent working days (coding / testing), including one independent review round per phase. Phases 2
and 4 can run in parallel with 3 after phase 1.

| Phase | Content | Coding | Testing |
| --- | --- | --- | --- |
| 0 · Spike | Opaque iframe in desktop and browser; asset route with path grant; CSP; `will-frame-navigate`; WebRTC measurement; pdf.js `blob:` worker; CDP access to the frame in `tests/e2e/chromium.ts` | 1.5 | 0.5 |
| 1 · Bridge core (minimal) | Manifest `ui` entry + contract 1.3.0; asset route; `apps/web/src/app-frame.js` host; `@oep/app-bridge`; forwarding to `runtime.call`; byte transfer; `viewer.*`, `session.*`, theme, locale, `nav.*`, `notify.*`, `secrets.status/request`; only the methods the KB page uses | 3 | 2 |
| 2 · **KB builder into `oep.kb-sources` 1.2.0 (first value)** | `plugins/shared-ui`, KB build, strings, Git token via `secrets.request`, localStorage seeding, legacy fallback for ≤ 1.1.x, update notice; port `tests/e2e/kb-sources.test.ts` (1,343 lines) into the frame; the import-only update test (§4.4) | 5 | 4 |
| 3 · BI Knowledge into `oep.bi-knowledge` 1.9.0 | Same for BI; port `tests/e2e/bi-plugin.test.ts` builder parts (3,664 lines); page-side `models.complete` if BI needs it | 3 | 3 |
| 4 · SDK | `page-ui` template, UI validation, `build`, `preview` with fake host, help topic, bundled-SDK e2e | 2 | 1.5 |
| 5 · Security hardening | Fuzz and permission-matrix tests, exfiltration tests, Marketplace inspection follow-up, independent security review | 1.5 | 2 |
| Release integration | Release notes, upgrade/rollback e2e (`tests/e2e/application-upgrade.test.ts` extended), screenshots | 1 | 1 |
| **Total for 1.0.61** | | **17** | **14** |
| 6 · After 1.0.61 | Remove the legacy builder after the deprecation window (Q2); Application source kinds (§3.3, Q5); pipeline steps as Application flow (Q4) | 1 + later | 1 + later |

With phases 3 and 4 in parallel, the critical path is about 22 working days. If that does not fit 1.0.61, the minimal
cut is phases 0, 1, 2 and the security tests of 5 for the KB builder only (about 17 days); BI Knowledge keeps the
legacy builder until 1.0.62 (Q3).

## 8. Open questions for the owner

1. **Who may use the builder engine (`bi.*`)?** Today only the two first-party IDs (`biAccess`).
   *Recommendation:* keep the ID gate in 1.0.61 (the page moves, the privilege does not widen). A later release adds a
   declared `knowledgeBuilder` permission available to Marketplace-approved Applications.
2. **How long does OEP keep the legacy builder for old packages?**
   *Recommendation:* two releases (1.0.61 and 1.0.62), with the update notice; removed in 1.0.63. Old packages then
   show 「需要更新應用程式」 with an import button.
3. **Must BI Knowledge move in 1.0.61, or may it follow in 1.0.62?**
   *Recommendation:* both in 1.0.61 (shared code, one test port), with BI allowed to slip to 1.0.62 if the critical
   path runs over; the KB builder is the first-value deliverable either way.
4. **Pipeline orchestration (`bi.start automatic` order) — stay in core?**
   *Recommendation:* stay in core for 1.0.61. The page already drives the step mode one step at a time, so most "flow"
   changes the owner has asked for are page-side. Moving the automatic pipeline into the Application is a separate
   design.
5. **New source kinds shipped inside an Application (worker connectors, §3.3) — in 1.0.61?**
   *Recommendation:* after 1.0.61. Workers can already fetch through `network.request`; the manifest `sourceKinds`
   registration is not needed to deliver the owner's requirement.
6. **Developer live-reload into a running OEP (`install --dev`)?**
   *Recommendation:* no; `preview` with the fake host plus pack-and-import keeps a single consent and digest path.

### 8.1 Owner answers (2026-12-11)

The owner accepted all six recommendations above. The same day the owner also decided that this work ships in the
combined OEP **1.0.60** together with the Teams fixes and the other 1.0.60 features (DECISIONS 2026-12-11 「Never
rebuild a shipped version number」), so every release number in this document moves one release earlier: 1.0.61 reads
1.0.60, 1.0.62 reads 1.0.61 and 1.0.63 reads 1.0.62. The other sections keep their original wording; this list is the
version that applies.

1. The builder engine keeps the first-party ID gate (`biAccess`) in 1.0.60; a declared `knowledgeBuilder` permission
   comes in a later release.
2. The legacy builder stays for old packages in 1.0.60 and 1.0.61, with the update notice, and is removed in 1.0.62.
3. KB (multi-source) and BI Knowledge both move in 1.0.60; BI may slip to 1.0.61 if the critical path runs over.
4. Pipeline orchestration (`bi.start automatic` order) stays in core for 1.0.60.
5. Application source kinds (§3.3) come after 1.0.60.
6. No developer live-reload (`install --dev`); `preview` with the fake host plus pack-and-import.

Consequences for the rest of the document: a package with a `ui` entry declares `oepCompatibility` ≥ 1.0.60 (§2.5,
§4.1); the bridge is `1.0.0` in 1.0.60; the upgrade and rollback matrix (§4.3) reads "OEP 1.0.60" for the new OEP and
"OEP ≤ 1.0.59" for the old one; the 17 + 14 day estimate (§7) is now for 1.0.60.
