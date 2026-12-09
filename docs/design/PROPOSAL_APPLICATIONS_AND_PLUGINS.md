# Applications and Claude Code-style plugins

Design proposal · 2026-12-08 · baseline `t3/design-applications-plugins-proposal` at `51431f0` · no product code changes

The owner decided on 2026-12-08 ([`docs/DECISIONS.md:3973–3986`](../DECISIONS.md#L3973-L3986)):

- Today's OEP "plugin" becomes an **Application / 應用程式** everywhere.
- A new **plugin / 外掛** is a bundle of Skills, MCP servers, scripts, commands and subagents in the Claude Code plugin format. It is installed once and enabled per agent (智能體). External helpers follow their agent's choice.
- Hooks are not supported in v1. A plugin with hooks still installs, and its hooks are marked as not yet supported.

This proposal covers the rename and its compatibility layer, the plugin format, how each plugin component maps onto Gateway agents and each external helper, the install UI, the phases and tests, and the questions left for the owner.

**Summary.**

- The rename changes what people and developers see:
  - UI and help text;
  - the SDK name and CLI;
  - the manifest `format` value and the `.oepapp` extension;
  - the HTTP routes;
  - code identifiers.
- The rename keeps every stored or wire value an existing install depends on: database tables, the data folder, package IDs, digests, credential names, worker module and environment names, and the Marketplace wire kind until the server supports a new one.
- A plugin is stored as an OEP-owned, read-only copy, unchanged from its source. OEP reads it into components:
  - Skills and commands become per-agent Skills and slash commands;
  - MCP servers become plugin-owned custom MCP servers and go through the existing MCP layer and broker;
  - subagents run on Gateway agents, the Claude Code helper and the Codex helper (owner, 2026-12-08; C.5).
- The Claude Code helper loads the plugin natively with `--plugin-dir`, using a staged view without hooks and MCP entries. Its MCP servers reach the helper through OEP's per-run bridge under their native tool names. The other helpers get the Skills and the bridge in their own formats.
- No new permission, approval or classification step is added. The install preview is the existing install consent. Existing folder rules, the 機密專案 rule and the MCP broker apply unchanged.

## A. Rename inventory and migration

### A.1 Where "plugin" means Application today

A search of the baseline finds "plugin" in 72 adapter files (1,553 hits), 18 web files (903), `apps/web/index.html` (38), 13 script files (207), 77 test files (932), 10 help topics (53) and the two first-party packages. Not every hit means Application (see A.4). The places that do:

| Area | Where | What it holds |
| --- | --- | --- |
| Package format | [`apps/adapter/src/plugins/package.ts:6`](../../apps/adapter/src/plugins/package.ts#L6) · [`:108`](../../apps/adapter/src/plugins/package.ts#L108) · [`:253`](../../apps/adapter/src/plugins/package.ts#L253) · [`:335`](../../apps/adapter/src/plugins/package.ts#L335) · [`:367`](../../apps/adapter/src/plugins/package.ts#L367) | ID pattern; `format: "oep.plugin/v1"`; intake rule `oep.plugin.intake/v1`; page file `oep.plugin.page/v1`; the ZIP member `manifest.json` |
| Registry and storage | [`apps/adapter/src/plugins/registry.ts:18–19`](../../apps/adapter/src/plugins/registry.ts#L18-L19) · [`:66–68`](../../apps/adapter/src/plugins/registry.ts#L66-L68) · [`:99`](../../apps/adapter/src/plugins/registry.ts#L99) | Tables `plugin_packages`, `plugin_installations`, `plugin_operations`; data folder `<data>/plugins/{packages,staging}`; stored artifact `<id>/<version>/<artifact>.oepplugin` |
| Migrations | [`apps/adapter/migrations/012_plugins.sql`](../../apps/adapter/migrations/012_plugins.sql) · [`027_plugin_intake.sql`](../../apps/adapter/migrations/027_plugin_intake.sql) · [`028_plugin_events.sql`](../../apps/adapter/migrations/028_plugin_events.sql) | `plugin_*`, `plugin_intakes`, `plugin_mailbox_settings`, `plugin_events`, `plugin_event_admissions` |
| HTTP | [`apps/adapter/src/plugins/http.ts:62–75`](../../apps/adapter/src/plugins/http.ts#L62-L75) · [`:80`](../../apps/adapter/src/plugins/http.ts#L80) · [`:99`](../../apps/adapter/src/plugins/http.ts#L99) · [`apps/adapter/src/main.ts:1411–1412`](../../apps/adapter/src/main.ts#L1411-L1412) | `/api/plugins`, `/api/plugins/preview`, `/api/plugins/install`, `/api/plugins/<id>/{mailbox,pages,runtime,enable,…}`; page header `X-OEP-Plugin`; error codes `plugin-*` |
| Runtime | [`apps/adapter/src/plugins/runtime.ts:323`](../../apps/adapter/src/plugins/runtime.ts#L323) · [`:380`](../../apps/adapter/src/plugins/runtime.ts#L380) · [`apps/adapter/src/plugins/python.ts:112`](../../apps/adapter/src/plugins/python.ts#L112) · [`:252–257`](../../apps/adapter/src/plugins/python.ts#L252-L257) · [`workers/plugins/bootstrap.py:118–129`](../../workers/plugins/bootstrap.py#L118-L129) · [`scripts/windows/plugin-job.py:1`](../../scripts/windows/plugin-job.py#L1) | Credential target `OEP/PLUGIN/<name>`; worker input `oep.plugin.intake.work/v1`; `OEP_PLUGIN_*` job variables; the Python module `oep_plugin` that workers import; the AppContainer job runner |
| Chat and builder | [`apps/adapter/src/http/chat-proposal-plans.ts:18`](../../apps/adapter/src/http/chat-proposal-plans.ts#L18) · [`apps/adapter/src/runs/chat-proposals.ts:8`](../../apps/adapter/src/runs/chat-proposals.ts#L8) · [`apps/adapter/src/runs/builder/build-store.ts:10`](../../apps/adapter/src/runs/builder/build-store.ts#L10) · [`apps/adapter/src/runs/builder/build-tools.ts:27`](../../apps/adapter/src/runs/builder/build-tools.ts#L27) · [`:100`](../../apps/adapter/src/runs/builder/build-tools.ts#L100) · [`apps/adapter/src/runs/builder/formats/plugin.md`](../../apps/adapter/src/runs/builder/formats/plugin.md) · [`apps/adapter/src/opencode/tool-groups.ts:30`](../../apps/adapter/src/opencode/tool-groups.ts#L30) | Proposal action `plugin` (`.oepplugin` attachments); builder kind `plugin` in the stored build and in the model tool's enum; the builder's format guide; tool-group trigger words (`plugin`, `.oepplugin`, `外掛`) |
| Marketplace | [`apps/adapter/src/share-platform/features.ts:8`](../../apps/adapter/src/share-platform/features.ts#L8) · [`apps/adapter/src/share-platform/items.ts:32`](../../apps/adapter/src/share-platform/items.ts#L32) · [`apps/adapter/src/share-platform/publish.ts:23`](../../apps/adapter/src/share-platform/publish.ts#L23) · [`:245`](../../apps/adapter/src/share-platform/publish.ts#L245) · [`docs/design/MARKETPLACE_PLUGIN_MCP_CONTRACT.md:45`](MARKETPLACE_PLUGIN_MCP_CONTRACT.md#L45) · [`:61`](MARKETPLACE_PLUGIN_MCP_CONTRACT.md#L61) · [`:127`](MARKETPLACE_PLUGIN_MCP_CONTRACT.md#L127) | Item kind `plugin`; asset name = ID with dots replaced by hyphens; media type `application/vnd.oep.plugin+zip`; the server validates `format: "oep.plugin/v1"` |
| Desktop | [`apps/desktop/src/attention.ts:10–12`](../../apps/desktop/src/attention.ts#L10-L12) · [`:38`](../../apps/desktop/src/attention.ts#L38) | Attention target `{view:'plugin', plugin}` and alert kind `plugin` exchanged between the web page and the desktop shell |
| Web UI | [`apps/web/src/plugins.js`](../../apps/web/src/plugins.js) · [`:847`](../../apps/web/src/plugins.js#L847) · [`apps/web/src/api.js:56`](../../apps/web/src/api.js#L56) · [`apps/web/src/capabilities.js:112`](../../apps/web/src/capabilities.js#L112) · [`:822–829`](../../apps/web/src/capabilities.js#L822-L829) · [`apps/web/src/app.js:4127`](../../apps/web/src/app.js#L4127) · [`:4982`](../../apps/web/src/app.js#L4982) · [`apps/web/index.html:77–79`](../../apps/web/index.html#L77-L79) · [`:935`](../../apps/web/index.html#L935) · [`:945`](../../apps/web/index.html#L945) · [`:1294`](../../apps/web/index.html#L1294) | Applications tab and list; rail section `#rail-plugins`; tab `#capability-plugins`; file pickers `accept=".oepplugin"`; drag-and-drop filter; the `X-OEP-Plugin` header |
| i18n | [`apps/web/src/i18n/zh-TW.js:953`](../../apps/web/src/i18n/zh-TW.js#L953) · [`:1877–1947`](../../apps/web/src/i18n/zh-TW.js#L1877-L1947) · [`:3478`](../../apps/web/src/i18n/zh-TW.js#L3478) · [`:273`](../../apps/web/src/i18n/zh-TW.js#L273) · [`:760–815`](../../apps/web/src/i18n/zh-TW.js#L760-L815) · [`apps/web/src/i18n/en.js:953`](../../apps/web/src/i18n/en.js#L953) · [`:3478`](../../apps/web/src/i18n/en.js#L3478) | 60 zh-TW strings use 外掛 for an Application (`capabilities.plugins`, `plugins.*`, `share.*plugin*`, `chatProposal.plugin`); 58 en lines say "plugin" |
| Build | [`package.json:22–25`](../../package.json#L22-L25) · [`:70–74`](../../package.json#L70-L74) · [`scripts/plugins/bi.mjs:8`](../../scripts/plugins/bi.mjs#L8) · [`:11`](../../scripts/plugins/bi.mjs#L11) · [`scripts/plugins/package.mjs:47–61`](../../scripts/plugins/package.mjs#L47-L61) · [`scripts/release/build-release.mjs:192–197`](../../scripts/release/build-release.mjs#L192-L197) | `build:plugin:bi`, `build:plugin:kb-sources`, `plugin:validate`, `plugin:pack`, `skill:pack:plugin-developer`, `test:plugins`, `test:e2e:bi-plugin`; artifacts `plugins/BI-Knowledge.oepplugin`, `plugins/Knowledge-Base.oepplugin` |
| First-party packages | [`plugins/bi-knowledge/manifest.json:2–3`](../../plugins/bi-knowledge/manifest.json#L2-L3) · [`plugins/kb-sources/manifest.json:2–3`](../../plugins/kb-sources/manifest.json#L2-L3) | Folder `plugins/`; IDs `oep.bi-knowledge`, `oep.kb-sources` |
| Authoring copies in this repo | `templates/oep-plugin-hello/` (moved to [`apps/app-sdk/templates/hello/`](../../apps/app-sdk/templates/hello/) on 2026-12-09) · [`skills/oep-plugin-developer/SKILL.md`](../../skills/oep-plugin-developer/SKILL.md) · `dist/skills/oep-plugin-developer.zip` | The template and developer Skill that [`docs/TASKS.md:1383`](../TASKS.md#L1383) already asks to point at OEP-plugin or remove |
| Help | [`docs/help/usage/plugins.md`](../help/usage/plugins.md) · [`plugin-development.md`](../help/usage/plugin-development.md) · [`capabilities.md`](../help/usage/capabilities.md) · [`marketplace-install.md`](../help/usage/marketplace-install.md) · [`marketplace-publish.md`](../help/usage/marketplace-publish.md) · [`knowledge-build.md`](../help/usage/knowledge-build.md) · [`docs/help/design/architecture.md`](../help/design/architecture.md) | Topic IDs `plugins`, `plugin-development`; UI anchor `ui:capabilities-plugins`; tags `外掛`, `插件` |
| Tests | [`tests/contract/plugins.test.ts`](../../tests/contract/plugins.test.ts) · [`plugin-events.test.ts`](../../tests/contract/plugin-events.test.ts) · [`plugin-sdk.test.ts`](../../tests/contract/plugin-sdk.test.ts) · [`tests/e2e/plugins.test.ts`](../../tests/e2e/plugins.test.ts) · [`plugin-runtime.test.ts`](../../tests/e2e/plugin-runtime.test.ts) · [`plugin-knowledge.test.ts`](../../tests/e2e/plugin-knowledge.test.ts) · [`bi-plugin.test.ts`](../../tests/e2e/bi-plugin.test.ts) · `tests/fixtures/plugins/` · `tests/fixtures/plugin-sdk/` | Package parser and SDK parity fixtures (with archive digests and a host-rule fingerprint), runtime, events, knowledge and BI end-to-end |
| SDK (separate OEP-plugin repository, read-only here) | `sdk/package.json:2–12` · `sdk/src/cli.ts:2–17` · `sdk/src/limits.ts:1` · `sdk/python/oep_plugin_testing.py` · `templates/hello`, `templates/knowledge` · `plugins/knowledge-dashboard`, `plugins/supply-chain-map` · `skills/oep-plugin-developer` · `docs/manifest-reference.md`, `docs/install-in-oep.md` | Package `@oep/plugin-sdk` 0.2.0; CLI `oep-plugin validate, pack, info`; default output `dist/<id>-<version>-unsigned-dev.oepplugin`; the Python fake host that installs `oep_plugin`; the authoring docs |

### A.2 New names

| Today | After the rename | Notes |
| --- | --- | --- |
| 外掛 / Plugin (product noun) | **應用程式 / Application** | zh-TW plural and singular are the same. en uses "Application" in headings and "app" only in file and CLI names. |
| 能力 → 外掛 tab, rail 外掛 | 能力 → **應用程式** tab, rail **應用程式** | A new 能力 → **外掛** tab is added for the new plugins (D.3). |
| `.oepplugin` | **`.oepapp`** for new packages | `.oepplugin` still installs, everywhere a file is accepted. |
| `format: "oep.plugin/v1"`, `oep.plugin.page/v1`, `oep.plugin.intake/v1` | `oep.app/v1`, `oep.app.page/v1`, `oep.app.intake/v1` | The parser accepts both spellings for the same rules. A package may not mix the two families. |
| `@oep/plugin-sdk`, CLI `oep-plugin` | `@oep/app-sdk`, CLI **`oep-app`** | `oep-plugin` stays as a CLI alias for 1.x. `pack` writes `.oepapp` by default. |
| Python `import oep_plugin` | `import oep_app` | Bootstrap registers both names for the same module object. The fake host does the same. |
| `/api/plugins/*` | `/api/applications/*` | `/api/plugins/*` stays as an alias that answers the same handler (A.3). |
| Code: `PluginRegistry`, `PluginRuntime`, `apps/adapter/src/plugins/`, `apps/web/src/plugins.js` | `ApplicationRegistry`, `ApplicationRuntime`, `apps/adapter/src/applications/`, `apps/web/src/applications.js` | A mechanical move. It frees `plugin` in code for the new concept. |
| i18n keys `plugins.*`, `capabilities.plugins` | `applications.*`, `capabilities.applications` | The new plugin strings take `plugins.*` only after the old keys are gone, so no key changes meaning within one release. |
| Help topics `plugins`, `plugin-development` | `applications`, `application-development` | The old topic IDs move to the new plugin topics. `applications` carries the tags `外掛` and `plugin` for one release so old search words still find it. |
| Scripts `build:plugin:*`, `plugin:validate`, `plugin:pack`, `test:plugins`, `test:e2e:bi-plugin` | `build:app:*`, `app:validate`, `app:pack`, `test:apps`, `test:e2e:bi-app` | The release script imports the new names. Old script names are not kept: nobody outside the repo calls them. |
| Artifacts `BI-Knowledge.oepplugin`, `Knowledge-Base.oepplugin` | `BI-Knowledge.oepapp`, `Knowledge-Base.oepapp` | See A.3 for the release that switches the manifest `format`. |
| Folder `plugins/` (first-party sources) | `applications/` | Source only. |
| Builder kind `plugin`, proposal action `plugin` | `application` | The model tool enum says `application`. Stored builds and proposals with `plugin` are read as `application`. |
| Marketplace kind `plugin`, media type `application/vnd.oep.plugin+zip` | `application`, `application/vnd.oep.app+zip` once the server advertises them | Until then OEP keeps sending `plugin` (A.3). |

### A.3 Compatibility layer

**Packages.**

- **Two extensions.** Every file picker, drop zone and chat attachment rule accepts `.oepapp` and `.oepplugin`:
  - [`apps/web/index.html:945`](../../apps/web/index.html#L945) and [`:1294`](../../apps/web/index.html#L1294);
  - [`apps/web/src/plugins.js:847`](../../apps/web/src/plugins.js#L847);
  - [`apps/adapter/src/http/chat-proposal-plans.ts:18`](../../apps/adapter/src/http/chat-proposal-plans.ts#L18).
- **The extension is only a hint.** The ZIP content decides.
- **Two manifest families.** `parseManifest` accepts `format` `oep.app/v1` or `oep.plugin/v1`, with identical rules. A package's page and intake files must use the same family as its manifest. `verifyPackage` is otherwise unchanged, so a package's SHA-256 digest is unchanged.
- **Contract version.** Accepting a new `format` value is a MINOR contract change under the bump rules ([`docs/DECISIONS.md:2523–2530`](../DECISIONS.md#L2523-L2530)). Contract 1.2.0 sets the `hostCompatibility` lower bound to the rename release. The SDK writes `oep.app/v1` only when the target host range allows it. Otherwise it writes `oep.plugin/v1`, so a developer can still target older OEP.
- **The worker module.** `workers/plugins/bootstrap.py` registers the module as both `oep_app` and `oep_plugin`. Existing BI and Knowledge-Base workers keep `from oep_plugin import …`.

**Existing installs.**

- No DB rows change. Installed `oep.bi-knowledge` and `oep.kb-sources` keep:
  - their ID, version and digest;
  - their stored `.oepplugin` artifact;
  - their mailbox, intakes and events.
- At startup the registry re-verifies each stored package as it does today ([`apps/adapter/src/plugins/registry.ts:103–116`](../../apps/adapter/src/plugins/registry.ts#L103-L116)). Nothing is reinstalled.
- The registry keeps writing new stored artifacts with the internal extension `.oepplugin` ([`:99`](../../apps/adapter/src/plugins/registry.ts#L99)). The name is never shown. Keeping it means one path rule for old and new rows, and a rollback to an older OEP still finds every file.

**URL and API aliases.**

- `/api/applications/*` is the canonical prefix. `/api/plugins/*` answers through the same handler, with the same body limits ([`apps/adapter/src/main.ts:1411–1412`](../../apps/adapter/src/main.ts#L1411-L1412)), for:
  - an old web page cached in an open browser tab during an upgrade;
  - the desktop shell talking to a newer adapter;
  - chat proposals stored with the old route.
- The alias stays for all of 1.x.
- The new plugin API uses `/api/agent-plugins/*` (D.6), so the two prefixes never collide.
- Application pages keep the `X-OEP-Plugin` header ([`apps/web/src/api.js:56`](../../apps/web/src/api.js#L56)). It is internal between the OEP shell and the adapter, and Application code never sets it.

**Stored values.**

- **Builder kind and proposal action.** Read `plugin` as `application`. Write `application`.
- **Desktop attention target.** `apps/desktop/src/attention.ts` accepts both `plugin` and `application` for one release, because shell and adapter can briefly run different versions during an update.

**Marketplace.**

- OEP reads both kinds, `plugin` and `application`, as an Application.
- OEP submits `kind:"plugin"` with `application/vnd.oep.plugin+zip` until `POST /v1/member/marketplace/features` lists `application` ([`docs/design/MARKETPLACE_PLUGIN_MCP_CONTRACT.md:45–53`](MARKETPLACE_PLUGIN_MCP_CONTRACT.md#L45-L53)).
- The server validates `oep.plugin/v1` ([`:127`](MARKETPLACE_PLUGIN_MCP_CONTRACT.md#L127)). So until the server is updated, OEP publishes only packages whose manifest uses `oep.plugin/v1`, and the publish form says so for an `oep.app/v1` package.
- The asset identity (`name` = ID with hyphens) does not change, so receipts in `items.json` keep matching.

**First-party packages and releases.**

- In the rename release, `BI-Knowledge` and `Knowledge-Base` are published under `.oepapp` names.
- Their manifests keep `oep.plugin/v1` for one release, so an older OEP that downloads the new file name still recognizes it when the user renames it.
- The next release switches them to `oep.app/v1` and moves `oepCompatibility` to the rename release.

**Upgrade migration.**

- No SQL migration is needed for the rename. The adapter's only one-time step clears the old help topic cache, because the help topic IDs change.
- The upgrade and rollback e2e must show that:
  - BI and Knowledge-Base work after the upgrade without a reinstall;
  - a rollback to the previous release still finds the stored artifact.

**Transitional notice.**

- For two releases, the 應用程式 tab shows: 「原本的「外掛」已改名為「應用程式」。新的「外掛」是 Skill、MCP 與指令的組合包，在「能力 → 外掛」安裝。」
- en: "What OEP used to call plugins are now Applications. The new Plugins tab installs bundles of Skills, MCP servers and commands."

### A.4 What must not be renamed

| Keep | Why |
| --- | --- |
| DB tables `plugin_packages`, `plugin_installations`, `plugin_operations`, `plugin_intakes`, `plugin_mailbox_settings`, `plugin_events`, `plugin_event_admissions` | Renaming means a migration that an older release cannot roll back, and an upgrade fixture rewrite ([`tests/fixtures/upgrade/oep-0.9.0-web.sql:388–405`](../../tests/fixtures/upgrade/oep-0.9.0-web.sql#L388-L405)). Document them as "Application tables (legacy names)" in the schema comments. |
| Data folder `<data>/plugins/` and the stored `.oepplugin` artifacts | Same rollback reason. The path is never shown. |
| Application IDs (`oep.bi-knowledge`, `oep.kb-sources`, third-party IDs) | They key DB rows, intakes, the mailbox, Marketplace asset names and receipts. None contains the word "plugin". |
| Package digests and `manifest.json` as the ZIP member name | The install consent, the integrity check and Marketplace receipts are bound to the exact bytes. |
| Credential target `OEP/PLUGIN/<name>` ([`runtime.ts:323`](../../apps/adapter/src/plugins/runtime.ts#L323)) and the worker variable `OEP_CREDENTIAL_<NAME>` | Owners already created these entries in Windows Credential Manager. A second name would mean two places to look. |
| `OEP_PLUGIN_*` job variables, `oep_plugin_worker` run name, `plugin-job.py`, `oep.plugin.intake.work/v1` | Host-to-worker plumbing that installed workers may check. Not visible to users. |
| The `oep_plugin` Python module | Kept as an alias next to `oep_app`. Installed workers import it. |
| `pluginVersion` in knowledge editions and `.oepkb` exports ([`packages/knowledge/src/portable.ts:21`](../../packages/knowledge/src/portable.ts#L21) · [`:278`](../../packages/knowledge/src/portable.ts#L278) · [`packages/knowledge/src/git/edition.ts:26`](../../packages/knowledge/src/git/edition.ts#L26)) | Part of the edition hash and of files already published and shared. |
| `X-OEP-Plugin` header, `plugin-*` HTTP error codes | Internal. Changing them adds risk and helps nobody. Help text never shows the codes. |
| Marketplace wire kind `plugin` until the server advertises `application` | The server is a separate deployment. |
| OpenCode's own "plugin" concept, Codex `features.plugins`, Claude Code `CLAUDE_CODE_PLUGIN_*` handling ([`apps/adapter/src/runs/external-cli.ts:62`](../../apps/adapter/src/runs/external-cli.ts#L62) · [`apps/adapter/src/runs/external-direct.ts:650`](../../apps/adapter/src/runs/external-direct.ts#L650)) | These are other products' plugins, closer to the new meaning. |
| Source attribution comments that cite AEP's `feature_plugins/` path ([`packages/knowledge/src/bi/domains.ts:1`](../../packages/knowledge/src/bi/domains.ts#L1)) | They cite a path in another repository. |

## B. Plugin format support

### B.1 Claude Code plugin format (the native format)

**Source.**

- The official Claude Code documentation at code.claude.com, read on 2026-12-08:
  - `/docs/en/plugins` (the old `/plugins-reference` now serves `/plugins/manifest-reference`);
  - `/plugins/components`, `/plugins/marketplace-reference`, `/plugins/cli-reference`, `/plugins/loading`, `/plugins/create`, `/plugins/security`;
  - `/skills`, `/sub-agents`, `/hooks`, `/mcp`, `/cli-reference`, `/headless`, `/changelog`.
- The pages carry no "last updated" date. The changelog's newest release was **Claude Code 2.1.339 (2026-12-07)**.
- The CLI installed on the development computer is 2.1.337. Its `--help` text was checked for the flags below.

**Manifest** `.claude-plugin/plugin.json`:

- The manifest is optional. Without it, the name comes from the marketplace entry or the folder name. `name` is the only required field.
  - It is non-empty, kebab-case, with no spaces, `@`, `:`, path separators or control characters.
  - `claude plugin validate` refuses reserved prefixes such as `claude-` and `anthropic-`.
- Metadata fields:
  - `displayName`, `version` (any string), `description`;
  - `author{name,email,url}`, `homepage`, `repository`, `license`, `keywords`;
  - `engines{"claude-code": <semver range>}`;
  - `dependencies`, `network{hosts}` (informational only), `userConfig`, `defaultEnabled`.
- An unknown top-level key is dropped with a warning.
- Component keys:
  - `skills` adds to the default folder;
  - `commands`, `agents`, `outputStyles` and `workflows` replace the default folder;
  - `hooks`, `mcpServers` and `lspServers` merge with the default file;
  - `experimental.{themes,monitors,evals}`.
- Paths start with `./`. A path that escapes the plugin root, by `..` or a symlink, is refused.
- `userConfig.<key>` has `type` (`string|number|boolean|directory|file`), `title`, `description`, `required`, `default`, `sensitive` and similar fields. It is referenced as `${user_config.KEY}`. Sensitive values go to the OS credential store.

**Default layout:**

- `skills/<name>/SKILL.md` (a root `SKILL.md` alone is one skill);
- `commands/*.md` (legacy; subfolders become `:` segments);
- `agents/*.md`;
- `hooks/hooks.json`;
- `.mcp.json` (a bare server map);
- `.lsp.json`, `output-styles/`, `workflows/*.js`, `themes/`, `monitors/monitors.json`;
- `bin/`, which is added to the Bash tool's PATH.

`scripts/` is a convention only. A root `CLAUDE.md` is not loaded.

**Namespacing:**

- Skill or command: `/plugin:skill`.
- Agent: `plugin:agent`.
- MCP server: `plugin:<plugin>:<server>`. Its tools are `mcp__plugin_<plugin>_<server>__<tool>`.

**Frontmatter:**

- **SKILL.md** (Agent Skills standard plus Claude Code extensions):
  - `name`, `description`, `when_to_use`;
  - `argument-hint`, `arguments`;
  - `disable-model-invocation`, `user-invocable`;
  - `allowed-tools`, `disallowed-tools`;
  - `model`, `effort`, `context: fork`, `agent`, `paths`, `shell`, `hooks`.
- **Substitutions:** `$ARGUMENTS`, `$N`, `${CLAUDE_SKILL_DIR}`, `${CLAUDE_PLUGIN_ROOT}`, `${CLAUDE_PLUGIN_DATA}`, `${CLAUDE_PROJECT_DIR}`. A `` !`cmd` `` line, or a ```` ```! ```` block, runs a shell command before the model sees the skill.
- **Commands** take the same fields except `name` and `paths`.
- **Agents:**
  - `name`, `description`, `tools`, `disallowedTools`, `model`;
  - `maxTurns`, `skills`, `memory`, `effort`, `isolation`, `color`.
  - Plugin agents ignore `permissionMode`, `hooks`, `mcpServers` and `initialPrompt`.

**Variables.**

- `${CLAUDE_PLUGIN_ROOT}` is the installed version's folder, which changes on every update.
- `${CLAUDE_PLUGIN_DATA}` is a per-plugin data folder that survives updates.
- Both are substituted in:
  - hook commands;
  - MCP stdio `command`/`args`/`env`;
  - MCP remote `url`/`headers`;
  - Markdown bodies.
- They are exported to hook, MCP and LSP processes, but not to Claude's own Bash tool calls.
- The documentation does not state the working folder of a stdio MCP server.

**Hooks.**

- `hooks/hooks.json` has the shape `{"hooks": {"<Event>": [{"matcher": "…", "hooks": [{"type": "command|http|mcp_tool|prompt|agent", …}]}]}}`.
- There are 34 events, among them `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `Stop` and `SessionEnd`.

**Marketplaces.**

- `.claude-plugin/marketplace.json` has `name`, `owner{name}` and `plugins[]`.
- Each plugin entry has `name` and `source`, plus optional metadata and `strict` (default true).
- Source types:
  - a relative path;
  - `{source:"github",repo,ref?,sha?}`;
  - `{source:"url",url,ref?,sha?}` (a git URL);
  - `git-subdir`;
  - `npm`;
  - `archive` (an HTTPS zip with an optional `sha256`);
  - `command`.
- With `strict:false` the entry itself is the manifest.
- Claude Code caches a plugin under `~/.claude/plugins/cache/<marketplace>/<plugin>/<version>/` and enables it with `enabledPlugins: {"name@marketplace": true}`.

**CLI.**

- `--plugin-dir <dir|.zip>` loads a plugin for one session and can be repeated. The plugin loads as `<name>@inline`.
- Print mode (`-p`) loads plugins like an interactive session. `--strict-mcp-config` skips plugin MCP servers as well.
- From the installed 2.1.337 help:
  - `--safe-mode` starts "with all customizations (CLAUDE.md, skills, installed plugins, hooks, MCP servers, custom commands and agents …) disabled";
  - `--restricted` removes the tools that run commands or code, ignores user, project and local settings files (`--settings` still applies), starts no plugin language servers and confines file tools to the working folders.

**Security wording in the docs.** "A Claude Code plugin you install can execute arbitrary code on your machine with your user privileges." Hooks and MCP servers run outside any sandbox.

### B.2 Codex plugin format and conversion

**Sources, read 2026-12-08.**

- The Codex docs: `developers.openai.com/plugins/build/plugins`, and the build-skills, config-reference, subagents, custom-prompts and MCP pages, which now redirect to `learn.chatgpt.com/docs/*`.
- The `openai/codex` source at `rust-v0.174.0` (2026-12-04):
  - `codex-rs/core-plugins/src/{manifest.rs,loader.rs,command_migration/plugin.rs}`;
  - `codex-rs/utils/plugins/src/plugin_namespace.rs`;
  - `codex-rs/ext/skills/src/host_roots.rs`.
- The installed Codex on the development computer is 0.174.0.

**Manifest.** Codex looks for a plugin manifest in this order:

1. a root `plugin.json` whose `$schema` is the cross-vendor Agent Plugins 1.0.0 schema;
2. `.codex-plugin/plugin.json`;
3. `.claude-plugin/plugin.json`;
4. `.cursor-plugin/plugin.json`.

So Codex reads a Claude Code plugin as one of its own.

**`.codex-plugin/plugin.json` fields:**

- `name`, `version`, `description`, `author`, `homepage`, `repository`, `license`, `keywords`;
- the component keys `skills`, `mcpServers`, `apps`, `hooks` and `commands`;
- `interface{displayName, shortDescription, longDescription, developerName, category, capabilities, defaultPrompt, brandColor, logo, …}`.

The portable form puts the OpenAI-only parts under `extensions."com.openai"`. Paths start with `./`.

**Layout:**

- `skills/`, `.mcp.json` (the portable form uses `mcp.json` with a `type` per server), `.app.json` (ChatGPT apps) and `hooks/hooks.json`;
- `commands/*.md`, which Codex migrates into Skills (a `description` is required, at most 4,000 bytes each);
- no `agents/` component. Codex subagents are separate TOML files in `.codex/agents/`.

**Variables.** `PLUGIN_ROOT` and `PLUGIN_DATA`. Codex also sets `CLAUDE_PLUGIN_ROOT`/`CLAUDE_PLUGIN_DATA` for compatibility.

**Marketplaces and enabling:**

- marketplace files: `.agents/plugins/marketplace.json`, `.claude-plugin/marketplace.json` or `~/.agents/plugins/marketplace.json`;
- sources: `local`, `url`, `git-subdir`, `npm`;
- cache: `~/.codex/plugins/cache/<marketplace>/<plugin>/<version>/`;
- enabling: `[plugins."name@marketplace"] enabled = true`.

**Conversion into OEP's stored form (Claude Code layout).** This runs automatically at install (F.8).

| Codex part | Converted to | Lost or listed as unsupported |
| --- | --- | --- |
| `.codex-plugin/plugin.json` or portable `plugin.json` | `.claude-plugin/plugin.json` with name, version, description, author, homepage, repository, license and keywords; `interface.displayName` → `displayName` | the rest of `interface`, `extensions."com.openai"` |
| `skills/<n>/SKILL.md` | unchanged | `agents/openai.yaml` policy and UI metadata |
| `commands/*.md` | unchanged (`commands/`) | — |
| `.mcp.json` / `mcp.json` | `.mcp.json`, with `type: "streamable-http"` → `type: "http"` and `PLUGIN_ROOT` → `${CLAUDE_PLUGIN_ROOT}` | OAuth extension fields (the owner signs in through OEP's remote MCP OAuth instead) |
| `hooks/hooks.json` | kept and shown as unsupported | `PreModelRequest`, `PostModelRequest`, `Interrupt` events |
| `.app.json` | — | ChatGPT apps are listed as unsupported |

**The other direction.** OEP does not need to convert Claude Code to Codex. Codex reads the Claude Code layout, and OEP gives the Codex helper mapped parts (C.4.1) rather than a plugin.

The same conversion accepts a root `plugin.json` that declares the Agent Plugins 1.0.0 schema. Phase 6 verifies it against a synthetic fixture.

### B.3 What OEP reads at install

OEP parses a plugin folder (from any source in D.1) into one install record:

1. **Locate the root:**
   - a folder with `.claude-plugin/plugin.json`;
   - or a folder whose name, or marketplace entry, supplies the name and which has at least one default component folder;
   - or a Codex plugin, which is converted first (B.2).
2. **Read the manifest** with Claude Code's rules (B.1):
   - unknown top-level keys are kept in the stored copy and ignored;
   - a path outside the root, a symlink or junction leaving it, or a name Claude Code would refuse is an install error with the same reason text `claude plugin validate` gives.
3. **List the components** with their status (C.1):
   - Skills, commands, agents and MCP servers;
   - hooks (events listed), LSP servers, output styles, workflows, monitors and themes;
   - `bin/` and other files.
4. **Store an exact copy** under `<data>/agent-plugins/<name>/<version>/`, read-only, with a SHA-256 per file and one digest for the set. This mirrors the Application integrity rule: a changed file disables the plugin until **信任目前版本** (the existing flow at [`registry.ts:103–116`](../../apps/adapter/src/plugins/registry.ts#L103-L116)).
5. **Derive OEP objects:**
   - Skills, as plugin-owned Skills;
   - slash commands;
   - plugin-owned custom MCP server definitions;
   - a Claude Code helper view, which is the same files with `hooks`, `mcpServers`, `lspServers`, `monitors` and `bin/` left out of a rewritten `plugin.json`.

Limits are file-system safety limits, not gates:

- at most 64 MiB and 5,000 files per plugin;
- each Markdown file at most 1 MiB;
- the existing ZIP path rules ([`apps/adapter/src/plugins/zip.ts`](../../apps/adapter/src/plugins/zip.ts)).

## C. Mapping onto OEP

### C.1 Component matrix

Legend: **native** = the runtime loads the plugin file itself; **mapped** = OEP translates it; **bridge** = OEP's per-run MCP endpoint; **—** = not available in v1 (shown as such in the UI).

| Component | Gateway / OpenCode agents | Claude Code helper | Codex helper | Gemini CLI / Antigravity | Cursor helper |
| --- | --- | --- | --- | --- | --- |
| Skills | mapped: OEP Skill library and per-turn `skill` permission | native via `--plugin-dir` | mapped: `.agents/skills` in the edit area | mapped: inlined in the task | native via `--plugin-dir` (to verify), else mapped into the staged workspace |
| Commands | mapped: composer `/plugin:command`, expanded by OEP | native: `/plugin:command` passed through | mapped: expanded by OEP | mapped: expanded by OEP | native with `--plugin-dir` (to verify), else expanded by OEP |
| Subagents (`agents/`) | mapped: run-scoped sub-agent from the plugin agent template (C.5) | native (`Agent` tool) | mapped: Codex agent role via `-c agents.*` (to verify), else the agent as a Skill (C.5) | — | — in v1 |
| MCP servers | mapped: plugin-owned custom MCP server, OpenCode config | bridge, native tool names | bridge (`-c mcp_servers`) | — in v1 | bridge (staged `mcp.json`) |
| Scripts referenced by Skills | mapped: `oep_terminal` where the agent already has it (C.6) | — (`--restricted` removes Bash) | sandboxed shell in its edit area (C.6) | — | — |
| `bin/` | — | — | — | — | — |
| `` !`cmd` `` preprocessing | — (shown literally) | — | — | — | — |
| Hooks | — (marked unsupported) | — (`disableAllHooks`) | — (`features.hooks=false`) | — | — |
| LSP, output styles, workflows, monitors, themes | — | — | — | — | — |
| `userConfig` | mapped: plugin settings; sensitive values through OEP secure entry | mapped: substituted into the staged view | mapped | mapped | mapped |

### C.2 Per-agent enabling

**Storage.**

- Enabling is stored in `agent_capabilities` with `kind='plugin'` and `capability_id` = the plugin name.
- The table's CHECK already allows `'plugin'` ([`apps/adapter/migrations/003_agent_ledger.sql:74–80`](../../apps/adapter/migrations/003_agent_ledger.sql#L74-L80)), and no code or fixture writes it today, so no table rebuild is needed.
- The install record itself is new: tables `agent_plugins` (name, version, source, digest, state) and `agent_plugin_components` (kind, name, status, derived object ID), added in the next free migration.

**Effective grants are computed, not copied.** For a turn:

- **Skills** = the agent's explicit Skill grants ([`apps/adapter/src/runs/capability-library.ts:562–565`](../../apps/adapter/src/runs/capability-library.ts#L562-L565)) plus the Skills of its enabled plugins.
- **MCP** = its explicit MCP grants ([`apps/adapter/src/runs/web-store.ts:652`](../../apps/adapter/src/runs/web-store.ts#L652)) plus the MCP servers of its enabled plugins.
- **Why computed.** Turning a plugin off, updating it or uninstalling it changes all of its parts at once. The agent's own Skill and MCP choices are never rewritten.
- **Where they land.** `agentBindings` ([`web-store.ts:640–655`](../../apps/adapter/src/runs/web-store.ts#L640-L655)) gains `plugins: string[]` and `saveAgentBindings` ([`:659–700`](../../apps/adapter/src/runs/web-store.ts#L659-L700)) saves it next to `skills` and `workflows`.

**External helpers follow their agent.** A helper-backed agent's run reads the same effective grants. There is no separate helper plugin list, matching the multi-provider proposal's rule that helper grants come from the same place ([`docs/design/PROPOSAL_MULTI_PROVIDER_ORCHESTRATION.md:213–214`](PROPOSAL_MULTI_PROVIDER_ORCHESTRATION.md#L213-L214)).

### C.3 Gateway / OpenCode agents

**Skills.**

- Each plugin Skill is stored as a plugin-owned row in the Skill library and projected by the existing `projectSkills` into `<workspace>/oep-skill-library/<name>/SKILL.md` ([`capability-library.ts:23`](../../apps/adapter/src/runs/capability-library.ts#L23) · [`:720–760`](../../apps/adapter/src/runs/capability-library.ts#L720-L760)). It is allowed per turn by the existing rule ([`apps/adapter/src/opencode/permissions.ts:68`](../../apps/adapter/src/opencode/permissions.ts#L68)).
- **Names.** OEP Skill names are kebab-case without `:` ([`capability-library.ts:21`](../../apps/adapter/src/runs/capability-library.ts#L21)). The projected name is `<plugin>-<skill>`, shortened with a 6-character hash when it is over 64 characters. The UI shows `plugin:skill`.
- **The Skill text.** `parseSkill` already rebuilds the frontmatter so imported settings cannot steer OpenCode discovery ([`:42–64`](../../apps/adapter/src/runs/capability-library.ts#L42-L64)). For a plugin Skill it also:
  - substitutes `${CLAUDE_PLUGIN_ROOT}`, `${CLAUDE_SKILL_DIR}` and `${CLAUDE_PLUGIN_DATA}` with the installed copy's paths;
  - keeps `description` and `when_to_use` (joined) as the description;
  - drops `allowed-tools`, `model`, `context`, `agent` and `hooks`, since OEP's per-turn permissions decide the tools.
- **Resources.** Text resources stay readable through `oep_file_read` with the existing limits (text types, 64 KiB, 20 listed: [`:35`](../../apps/adapter/src/runs/capability-library.ts#L35) · [`:57–60`](../../apps/adapter/src/runs/capability-library.ts#L57-L60)).
- **A plugin Skill is not editable** in the Skill editor. Its row says 「來自外掛 <name>」 and links to the plugin.

**Commands.**

- The composer's `/` list ([`apps/web/src/commands.js:2–11`](../../apps/web/src/commands.js#L2-L11)) adds `/plugin:command` entries for the current agent's enabled plugins, with `argument-hint` and `description`. User-invocable plugin Skills (no `user-invocable: false`) are listed too, as in Claude Code.
- Choosing one sends a normal turn: OEP substitutes `$ARGUMENTS`/`$N` and the plugin variables into the command body and sends it as the user's message, with a header line 「執行外掛指令 /plugin:command」.
- `model` and `allowed-tools` in a command are ignored, and the agent's own model and tools apply.
- Telegram and channel turns accept the same `/plugin:command` text.

**MCP servers.**

- Each entry in `.mcp.json` / `mcpServers` becomes a plugin-owned custom MCP server.
- It is created through the existing validators ([`apps/adapter/src/runs/custom-mcp.ts:60–90`](../../apps/adapter/src/runs/custom-mcp.ts#L60-L90) and the remote validator), named `oep_custom_<id>` ([`:17`](../../apps/adapter/src/runs/custom-mcp.ts#L17)).
- It is included in OpenCode's configuration at runtime start, like every custom server ([`docs/DECISIONS.md:344–352`](../DECISIONS.md#L344-L352)).
- Turning a plugin with MCP servers on or off therefore shows the existing 「重新啟動執行環境」 prompt.

**stdio servers.**

- `command` is resolved to an absolute `.exe` at install, because the validator accepts only that ([`custom-mcp.ts:68–72`](../../apps/adapter/src/runs/custom-mcp.ts#L68-L72)):
  - a bare `node`, `python`, `uv`, `uvx` or `bun` is resolved on `PATH`;
  - a `.cmd` shim (for example `npx.cmd`) is resolved to the program it runs (`node.exe` plus npm's `npx-cli.js`);
  - `${CLAUDE_PLUGIN_ROOT}/bin/x.exe` resolves inside the copy.
- If nothing resolves, the server is listed as 「找不到程式 <name>」 and the rest of the plugin installs.
- **Working folder:** the plugin's installed copy. The documentation leaves it unspecified, so OEP picks a deterministic one.
- **Environment:**
  - `CLAUDE_PLUGIN_ROOT` and `CLAUDE_PLUGIN_DATA`;
  - the server's literal `env` values;
  - `${VAR}` and `${user_config.KEY}` references, resolved from OEP's existing credential store (`OEP_MCP_<ID>_<NAME>`, [`custom-mcp.ts:78–87`](../../apps/adapter/src/runs/custom-mcp.ts#L78-L87)). Values are entered in the install dialog's secure fields.

**Trust.**

- The existing local-MCP trust records the executable's signer and hash ([`docs/DECISIONS.md:502–510`](../DECISIONS.md#L502-L510)). Today the owner gives it per server in 能力 → MCP.
- For a plugin server, the plugin install confirmation records that same trust. The install dialog lists each server's resolved command line, so the click covers it.
- The plugin's own files are covered by the plugin digest (B.3). A changed executable still disables the server, as today.

**Remote servers.**

- HTTP/SSE servers map to the existing remote MCP, OAuth included.
- `headersHelper` is not supported, because it runs a command.

**Tools and audit.**

- Per-tool off switches, appliesToProjects and the audit work as for any custom server.
- Plugin servers appear in 能力 → MCP under a 「來自外掛 <name>」 group, read-only except for per-tool switches and credentials.

### C.4 External helpers

The helper Skill projection and the per-run MCP bridge are phases 3 and 4 of the multi-provider orchestration proposal, and both are still open ([`docs/TASKS.md:1738–1740`](../TASKS.md#L1738-L1740) · [`PROPOSAL_MULTI_PROVIDER_ORCHESTRATION.md:208–244`](PROPOSAL_MULTI_PROVIDER_ORCHESTRATION.md#L208-L244)). Plugins reuse that design instead of adding a second path.

**Skills.**

- The plugin Skills are projected the same way as granted Skills: one writer per helper format, in the run's helper directory, read-only, removed with the run.
- The projected files never count as helper edits.

**MCP.**

- MCP goes through one OEP-owned loopback endpoint per run. It lists only the tools of the agent's effective MCP grants and forwards each call through the existing broker.
- The helper never receives a server's command line, URL or credential ([`docs/DECISIONS.md:3366–3372`](../DECISIONS.md#L3366-L3372)).
- The help tools already use this transport for Claude Code, Codex and Cursor ([`apps/adapter/src/help/helper-mcp.ts:14–22`](../../apps/adapter/src/help/helper-mcp.ts#L14-L22) · [`:45–99`](../../apps/adapter/src/help/helper-mcp.ts#L45-L99)).

**Claude Code (native).**

- **Today's profiles.** Project turns run with `--safe-mode --restricted`, `--tools Read,Glob,Grep,Edit,Write,Agent,WebSearch,WebFetch` and `--disallowedTools mcp__* Bash PowerShell …` ([`apps/adapter/src/runs/external-cli.ts:53–54`](../../apps/adapter/src/runs/external-cli.ts#L53-L54) · [`:285–297`](../../apps/adapter/src/runs/external-cli.ts#L285-L297)).
  - `--safe-mode` disables installed plugins and skills, so a plugin cannot load under it.
  - Help turns already use the alternative: no `--safe-mode`; a disposable `CLAUDE_CONFIG_DIR` with only the owner's credential linked in; `CLAUDE_CODE_DISABLE_CLAUDE_MDS=1`; `--settings` with `disableAllHooks`, `disableClaudeAiConnectors` and no auto memory; `--strict-mcp-config --mcp-config <file>` ([`helper-mcp.ts:20–22`](../../apps/adapter/src/help/helper-mcp.ts#L20-L22) · [`:78–88`](../../apps/adapter/src/help/helper-mcp.ts#L78-L88) · [`apps/adapter/src/help/claude-profile.ts:5–19`](../../apps/adapter/src/help/claude-profile.ts#L5-L19)).
  - The code comment records that under this profile `--add-dir` loads none of the project folder's own CLAUDE.md, skills, hooks or settings (checked with 2.1.337, [`external-cli.ts:163–166`](../../apps/adapter/src/runs/external-cli.ts#L163-L166)).
- **Proposal.** A run whose agent has an enabled plugin, or a granted MCP server once the bridge lands, uses the help-style profile instead of `--safe-mode`, and adds:
  - one `--plugin-dir <run>/plugins/<name>` per enabled plugin. Each is a copy of that plugin's **helper view** (B.3 step 5), with `userConfig` values substituted. With `hooks` and `mcpServers` removed from the copy, `disableAllHooks` and `--strict-mcp-config` act as a second guard, not the only one;
  - one `--mcp-config` entry per plugin MCP server, named `plugin_<plugin>_<server>`. Each points at the run's bridge, at a path for that server. Claude Code then names the tools `mcp__plugin_<plugin>_<server>__<tool>`, the same names a native install gives, so a Skill's references to its tools still match;
  - `--allowedTools` adds `mcp__plugin_<plugin>_*` for the enabled plugins only, and `--disallowedTools` drops the blanket `mcp__*` in favour of that list;
  - `--restricted`, `--tools`, the Bash/PowerShell denials, the web denials and the folder rules all stay;
  - the existing removal of the owner's `CLAUDE_CODE_PLUGIN_DIRS`/cache variables stays ([`external-direct.ts:645–651`](../../apps/adapter/src/runs/external-direct.ts#L645-L651)). The run sees exactly the agent's plugins and none of the owner's own.
- **File access.** Each staged plugin folder is added with `--add-dir` and a `Read(<folder>/**)` rule, with an `Edit` deny, the same way a granted folder is added ([`external-cli.ts:178–189`](../../apps/adapter/src/runs/external-cli.ts#L178-L189)). That lets the model read `${CLAUDE_SKILL_DIR}` references.
- **Commands** are passed to the CLI as `/plugin:command args` in the prompt, and Claude expands them.
- **Subagents** work through the `Agent` tool already in the list.
- **To verify before merge.** On the minimum supported Claude Code, a live `-p` run must show that:
  - `--plugin-dir` loads under `--restricted` with a disposable `CLAUDE_CONFIG_DIR`, and `system/init` lists the plugin and its Skills;
  - `--strict-mcp-config` keeps any `.mcp.json` the view still has from connecting;
  - `--add-dir` still loads no project customization.
  - The argument check gains `--plugin-dir` ([`external-cli.ts:314–336`](../../apps/adapter/src/runs/external-cli.ts#L314-L336)). A CLI that lacks it gets the mapped path: the Skills projected as `.claude/skills/<plugin>-<skill>/SKILL.md` in the run folder.

#### C.4.1 Codex, Gemini CLI / Antigravity, Cursor

**Codex** (installed 0.174.0).

- **Today's run.** OEP runs `codex exec` with these settings ([`external-cli.ts:61–64`](../../apps/adapter/src/runs/external-cli.ts#L61-L64) · [`:275–283`](../../apps/adapter/src/runs/external-cli.ts#L275-L283)):
  - `--ignore-user-config` and `--ignore-rules`;
  - `features.plugins=false`, `features.hooks=false`, `mcp_servers={}`;
  - `workspace-write` in its edit area.
- **No native plugin path.** Enabling Codex's own plugin feature would mean installing into a Codex cache and marketplace under `CODEX_HOME`. That moves the owner's sign-in and loads the owner's other plugins. OEP keeps plugins off and maps the parts instead.
- **Skills.**
  - `codex exec` has no flag for an extra Skill folder.
  - Codex finds `.agents/skills` from its working folder up to the repository root ([`host_roots.rs`](https://github.com/openai/codex/blob/rust-v0.174.0/codex-rs/ext/skills/src/host_roots.rs)).
  - OEP writes the enabled plugin Skills to `<edit area>/.agents/skills/<plugin>-<skill>/` with their resources, read-only. These files are excluded from collected edits and from `oep-inputs/project-files.txt`.
  - To verify: that a project file named `.agents/skills` above the edit area cannot be picked up. The edit area lies under OEP's data folder, not under the project.
- **Commands.** Plugin commands are expanded by OEP into the prompt. Codex itself migrates `commands/*.md` into Skills, but only when it loads a plugin, which OEP does not do.
- **MCP.**
  - The bridge is registered with one `-c mcp_servers={ … }` table. It has one entry per plugin server, named `plugin_<plugin>_<server>`, each with `url` and `bearer_token_env_var`. This is the pattern the help tools use ([`helper-mcp.ts:14–18`](../../apps/adapter/src/help/helper-mcp.ts#L14-L18)).
  - The token variable is excluded from the shell environment by `shell_environment_policy.exclude`.
- **Subagents** (`.codex/agents/*.toml`). Not in v1: a project-level Codex config applies only to trusted projects, and OEP runs with `--ignore-user-config`.

**Gemini CLI** (installed 0.71.1).

- **Today.** OEP runs Gemini with `--extensions none` ([`external-cli.ts:70`](../../apps/adapter/src/runs/external-cli.ts#L70)), and its help path is prompt-only ([`helper-mcp.ts:38–44`](../../apps/adapter/src/help/helper-mcp.ts#L38-L44)).
- **Why not an extension.** Gemini extensions (`gemini-extension.json` with `mcpServers`, `contextFileName`, `commands/*.toml`, `skills/`) load only from `~/.gemini/extensions`, which is the owner's profile.
- **v1.**
  - The enabled plugin Skills are inlined into the task under a 「外掛 Skill」 section: name, description and body, within the existing prompt budget. Skills that do not fit are named, with a note.
  - Commands are expanded by OEP.
  - MCP is not offered, the same as the help tools, until a Gemini MCP transport passes the helper tests.
- **Context.** Gemini CLI's personal sign-in has been discontinued, and its successor, Antigravity CLI, is the direction the owner chose.

**Antigravity** (installed `agy` 1.5.25).

- Helper execution is unavailable pending validation ([`docs/DECISIONS.md:3669`](../DECISIONS.md#L3669)).
- Antigravity has a native plugin format:
  - `.antigravity-plugin/plugin.json` or a root `plugin.json`;
  - `skills/`, `agents/`, `rules/`, `mcp_config.json`, `hooks.json`;
  - `${PLUGIN_ROOT}`;
  - `agy plugin validate|install|enable`.
- Its docs do not say it reads `.claude-plugin/plugin.json`.
- When Antigravity execution opens, the preferred path is a run-local Antigravity plugin converted from the helper view. Until then it gets the Gemini treatment.

**Cursor Agent** (installed `cursor-agent` 2026.11.22).

- **What its help lists:**
  - `--plugin-dir <path>` ("Load a local plugin directory, can be specified multiple times");
  - `plugin` and `mcp` subcommands;
  - `--approve-mcps`.
- **What Cursor's plugin docs say.** Its format is `.cursor-plugin/plugin.json` (`rules/`, `skills/`, `agents/`, `commands/`, `hooks/hooks.json`, `mcp.json`), and it also expands `${CLAUDE_PLUGIN_ROOT}`.
- **Proposal.**
  - Pass the helper view with `--plugin-dir`, after a converted `.cursor-plugin/plugin.json` is added to it. Verify live that Cursor loads its Skills and commands in `--print` mode. If it does not, fall back to writing the Skills into the staged workspace, as the help path stages `.cursor/mcp.json` ([`helper-mcp.ts:89–96`](../../apps/adapter/src/help/helper-mcp.ts#L89-L96)).
  - MCP uses the same staged `mcp.json` plus `mcp enable` pattern, pointed at the bridge.
  - Project turns stay in `--mode ask` ([`docs/DECISIONS.md:3894`](../DECISIONS.md#L3894)).
- **Reported rename.** Docs fetched on 2026-12-08 report that Cursor's agent product has been renamed (CLI `grok`), with the old docs redirecting. The installed CLI is still `cursor-agent`, and OEP looks for `cursor-agent`/`agent` ([`external-direct.ts:37`](../../apps/adapter/src/runs/external-direct.ts#L37)). Tracking a CLI rename is outside this proposal. The phase 5 live check must run against whatever CLI is current then.

### C.5 Subagents

The owner decided on 2026-12-08 that plugin subagents work in v1 on Gateway agents, Codex and Claude Code. Gemini/Antigravity and Cursor stay without them in v1.

- **Claude Code helper: native.** Plugin agents load with `--plugin-dir` and run through the `Agent` tool. Claude Code already ignores their `permissionMode`, `hooks` and `mcpServers`.
- **Gateway agents: run-scoped sub-agents.**
  - OEP still does not use OpenCode's built-in subagents ([`docs/DECISIONS.md` 2026-11-22 multi-agent decision](../DECISIONS.md#L366-L370)).
  - This brings forward the core of orchestration phase 2: a run-scoped sub-agent belonging to the parent conversation, shown as a card like a delegation, removed when the run ends.
  - For each enabled plugin agent, the parent agent gets one entry in a `oep_run_plugin_agent { agent, task }` tool. It uses the same runner as `oep_spawn_subagent`.
  - The plugin agent's body becomes the sub-agent's instructions. Its `model` is ignored: the sub-agent uses the parent's model source. Its `tools` and `skills` can only narrow the parent agent's grants.
  - The sub-agent cannot start further sub-agents. Its result returns to the parent turn as the tool result.
- **Codex helper: Codex agent roles.**
  - Codex reads custom agents from `.codex/agents/*.toml` only in trusted projects, and OEP runs with `--ignore-user-config`.
  - Proposal: convert each plugin agent to a Codex agent file in the run's staging folder and register it with `-c agents.<name>.description=…` and `-c agents.<name>.config_file=…`.
  - To verify live on the installed Codex: that `-c` overrides register agent roles with `--ignore-user-config`, and that the role keeps the run's sandbox and approval settings.
  - Fallback if not: write each plugin agent as a read-only Skill in `.agents/skills` (「以 Skill 方式提供」). Codex then follows it in the main thread instead of a separate sub-agent. The UI says so. When the helper bridge lands, Codex can call `oep_run_plugin_agent` through it instead.
- **Gemini/Antigravity and Cursor.** Not in v1, shown as 「尚未支援」.
### C.6 Scripts, working folder and environment

Plugin scripts run only where an existing OEP tool already runs programs. No new runner is added.

- **Gateway agents.**
  - A Skill that tells the model to run `${CLAUDE_PLUGIN_ROOT}/scripts/x.py` can be followed with the existing `oep_terminal`. In `folder` mode it runs a normal program in the bound project folder as the owner, only on the owner's own paired turn ([`apps/adapter/src/opencode/terminal-tools.ts:21–29`](../../apps/adapter/src/opencode/terminal-tools.ts#L21-L29)). In `project` mode it runs Python in the isolated copy.
  - Working folder: the bound project folder (`folder`) or the isolated copy (`project`), as today.
  - The environment gains `CLAUDE_PLUGIN_ROOT`, `CLAUDE_PLUGIN_DATA` and `CLAUDE_PROJECT_DIR` for commands whose program or first argument lies inside an enabled plugin's copy.
  - An agent without `oep_terminal` sees the script paths but cannot run them. The Skill text gets one line saying so.
- **MCP server processes** run as plugin-owned custom MCP servers (C.3), with the plugin copy as their working folder and the variables above.
- **Claude Code helper.** `--restricted` removes Bash, so scripts and `bin/` do not run. This is the existing helper rule, unchanged.
- **Codex helper.** Its `workspace-write` sandbox runs commands in its edit area, with network off. A script under the staged plugin folder is readable, so Codex can run it there. Nothing else changes.
- **Data folder.** `CLAUDE_PLUGIN_DATA` = `<data>/agent-plugins-data/<name>/`. It survives updates and is removed on uninstall (D.2).

### C.7 Policies that already apply

No new permission, approval or classification gate is added (owner rule). These existing rules apply unchanged:

- **Install consent.** The plugin install preview is the consent, as for Applications ([`docs/DECISIONS.md:1102–1106`](../DECISIONS.md#L1102-L1106)). It covers the plugin's MCP server trust (C.3). Marketplace approval never installs anything by itself.
- **Integrity.** A changed plugin file disables the plugin until 信任目前版本.
- **Helper folder rules.** The helper reads the bound project folder in place, edits only its edit area, and asks once per outside path ([`docs/DECISIONS.md:3872–3895`](../DECISIONS.md#L3872-L3895)). Plugin views are OEP-staged inside the run folder, so they need no card.
- **機密專案.** An external helper is refused on a confidential project ([`docs/DECISIONS.md:3883`](../DECISIONS.md#L3883)). Plugins do not change that. On such a project the Gateway agent still gets its plugins.
- **MCP broker.** Helpers reach plugin MCP servers only through the bridge, which holds the credentials and writes the audit line.
- **Per-agent grants.** A plugin that is not enabled on an agent gives that agent nothing.
- **Existing per-origin rules.** Delegated, scheduled, channel and Application-event turns keep their tool limits ([`permissions.ts:56–95`](../../apps/adapter/src/opencode/permissions.ts#L56-L95)). A plugin Skill or MCP tool is offered only where the origin already allows Skills and custom MCP tools.

## D. Install sources and UI

### D.1 Install sources

All sources end in the same preview (B.3) and the same 安裝 click.

| Source | How | Version shown |
| --- | --- | --- |
| Local folder | 「選擇資料夾」. OEP copies it, so later edits to the folder need **更新**. A developer can choose 「從資料夾重新載入」 on the plugin row. | `version` or `0.0.0-local+<digest8>` |
| Zip | File picker or drop zone, `.zip` (also `.plugin` from Claude's directory). The root is the folder that holds `.claude-plugin/`, or the only top-level folder. | as above |
| Git URL | 「從 Git 安裝」: HTTPS URL plus optional ref. OEP uses the bundled Git ([`docs/DECISIONS.md:3217`](../DECISIONS.md#L3217)), shallow, without submodules and without running anything. Private repositories use the owner's existing Git sign-in. | `version` or commit (12 characters) |
| Claude Code `marketplace.json` | 「新增外掛來源」: a git URL, a GitHub `owner/repo`, or a direct URL of a `marketplace.json`. OEP lists its plugins and installs one entry by its `source`: relative path, `github`, `url`, `git-subdir` and `archive` (with `sha256` checked). `npm` and `command` sources are listed as 「不支援的來源」, because `command` runs a program. `strict:false` entries use the entry as the manifest. | entry or manifest `version`, else commit |
| OEP Marketplace | A new item kind `claude_plugin`, with the plugin zip as the artifact, uses the existing `select`/`assets/download`/digest route and the same consent flow as Applications ([`MARKETPLACE_PLUGIN_MCP_CONTRACT.md:150–157`](MARKETPLACE_PLUGIN_MCP_CONTRACT.md#L150-L157)). It needs a server change and feature advertisement. Until then the catalog shows no plugin entries. | catalog version |

### D.2 Updates and uninstall

- **Updates.**
  - **更新** re-reads the source: folder, zip choice, git fetch, marketplace refresh or Marketplace catalog.
  - It shows the same preview with what changed: added or removed Skills, commands and MCP servers; changed MCP command lines; new hooks.
  - Confirming swaps the copy and the derived objects in one transaction. The previous version stays for **回退**, as Applications do.
  - There are no automatic updates in v1 (F.6). The plugin row shows 「有新版本」 when a check finds one: on demand, and once a day for git and marketplace sources.
- **Uninstall.** **移除外掛** removes, in this order, after confirmation:
  - the per-agent enables;
  - the derived Skills and commands;
  - the plugin-owned MCP servers (their Windows credentials are kept, as for removed MCP servers today: [`docs/DECISIONS.md:354–356`](../DECISIONS.md#L354-L356));
  - the copies;
  - the data folder, unless 「保留外掛資料」 is checked in the same confirmation.
- A running turn keeps the snapshot it started with. The change applies from the next turn.

### D.3 Screens

- **能力 → 外掛 (new tab).**
  - The installed list shows name, version, source, and counts for Skills, commands, agents and MCP servers.
  - Each row shows the agents it is enabled on, and **更新**, **回退** and **移除外掛**.
  - Buttons: 「安裝外掛」 (folder, zip, Git) and 「外掛來源」 (marketplaces).
- **Plugin detail.**
  - One section per component kind.
  - Each entry has a status chip: 可用 / 僅 Claude Code / 尚未支援 / 找不到程式.
  - Hooks have their own section (D.4).
- **Agent settings (智能體設定).**
  - A 「外掛」 checklist next to the existing Skill and MCP lists ([`apps/web/src/agents.js:471–479`](../../apps/web/src/agents.js#L471-L479)).
  - Each item shows what the plugin adds for this agent's runtime, for example 「3 個 Skill、1 個 MCP、2 個指令」. A helper-backed agent shows 「Claude Code 原生載入」 or 「以對應方式提供」.
  - Enabling a plugin whose MCP servers need credentials opens the existing secure entry.
  - If enabling would take the agent over the Skill warning count ([`docs/DECISIONS.md:418–420`](../DECISIONS.md#L418-L420)), the same warning appears. It is not a block.
- **Install preview.**
  - Name, version, author, source and digest;
  - the components and their status;
  - each MCP server's resolved command line or URL, with secure fields for its credentials;
  - hooks marked unsupported;
  - 「同時啟用於：」 with agent checkboxes. The agent whose settings opened the dialog is preselected. Choosing agents here is a selection, not an extra approval.

### D.4 How hooks are shown

- In the preview and the detail page: 「Hook（尚未支援）」 lists each event and matcher, for example `PreToolUse · Bash`, with: 「這個版本的 OEP 不會執行外掛的 Hook。其他部分照常使用。」
- en: "Hooks (not supported yet). This version of OEP does not run plugin hooks. Everything else in the plugin works."
- Hooks are never run on any runtime:
  - Gateway: OEP has no hook runner;
  - Claude Code: removed from the view, plus `disableAllHooks`;
  - Codex: `features.hooks=false` ([`external-cli.ts:62`](../../apps/adapter/src/runs/external-cli.ts#L62));
  - other helpers: not staged.
- Skill-level `hooks` frontmatter is dropped the same way and listed under the same section.

### D.5 Wording

| Concept | zh-TW | en |
| --- | --- | --- |
| Old OEP plugin | 應用程式 | Application |
| Install an Application | 安裝應用程式 | Install Application |
| Application file | 應用程式檔（.oepapp，也可用舊的 .oepplugin） | Application file (.oepapp, or the older .oepplugin) |
| New plugin | 外掛 | Plugin |
| Install a plugin | 安裝外掛 | Install plugin |
| Plugin source (marketplace.json) | 外掛來源 | Plugin source |
| Plugin command | 外掛指令 `/plugin:command` | Plugin command |
| Plugin agent | 智能體範本 | Agent template |
| Enabled on agents | 已啟用於 N 個智能體 | Enabled on N agents |
| Not yet supported | 尚未支援 | Not supported yet |
| Claude Code only | 僅 Claude Code 可用 | Claude Code only |

**Wording rules.**

- 應用程式 and 外掛 are never used for each other.
- 插件 is not used in the UI. It stays a search tag for both help topics.
- 智能體 (not 助理) follows the current UI noun.

### D.6 API

| Route | Purpose |
| --- | --- |
| `GET /api/agent-plugins` | Installed plugins with components and enables |
| `POST /api/agent-plugins/preview` | Body: `{source:{kind: folder, zip, git, marketplace-entry or share, …}}`. Returns a token and the preview. |
| `POST /api/agent-plugins/install` | `{token, enableFor?: string[], secrets?: secure-entry refs}` |
| `POST /api/agent-plugins/<name>/{update-check,update,rollback,uninstall,trust-current,reload-folder}` | Lifecycle |
| `GET/POST /api/agent-plugins/sources` | Claude Code marketplaces: add, refresh, remove |
| Agent settings | `plugins: string[]` in the existing agent settings body |

## E. Phasing, tests and acceptance

### E.1 Phases

Each phase is one mergeable branch with its gates (lint, typecheck, scan, build, both Applications, contracts, the affected e2e).

| Phase | Content | Rough size | Depends on |
| --- | --- | --- | --- |
| 1. Rename, user-visible | UI, i18n, help topics, rail and tabs; file pickers accept both extensions; parser accepts `oep.app/v1` (contract 1.2.0, fixtures and fingerprint refreshed); `/api/applications` with the `/api/plugins` alias; `oep_app` module alias; builder and proposal `application` with `plugin` read; artifacts `.oepapp`; the transitional notice; upgrade and rollback e2e | 3–5 days | — |
| 1b. Code move | `apps/adapter/src/plugins` → `applications`, type names, scripts, test file names; no behaviour change | 1–2 days | 1 |
| 1c. SDK (OEP-plugin repository, by its maintainer) | `@oep/app-sdk`, CLI `oep-app` with the `oep-plugin` alias, `.oepapp`, `oep.app/v1` behind the host range, fake host `oep_app`, docs and developer Skill renamed | 2–3 days | 1 |
| 2. Plugin install core | Parser and validator for the Claude Code format; folder, zip and Git sources; copy, digest and integrity; tables `agent_plugins`, `agent_plugin_components`; 能力 → 外掛 list, detail, preview and hooks display; update, rollback and uninstall | 5–7 days | Can start with 1; merges after 1, which frees the 外掛 keys |
| 3. Gateway agents | Per-agent enable (`agent_capabilities` kind `plugin`) and agent-settings UI; Skill projection with names and variables; composer and channel commands; plugin-owned MCP servers with command resolution, environment, trust from install and runtime restart prompt; `oep_terminal` variables | 5–7 days | 2 |
| 3b. Gateway plugin subagents | Run-scoped sub-agent runner (the core of orchestration phase 2, shared with `oep_spawn_subagent`); `oep_run_plugin_agent`; template mapping with narrowed grants; card, Stop and cleanup | 6–9 days | 3 |
| 4. Claude Code helper | Plugin profile instead of `--safe-mode`; staged helper views; `--plugin-dir`; per-server bridge names; argument check; mapped fallback | 3–4 days, plus the bridge if orchestration phases 3–4 have not landed (6–8 and 8–11 days there) | 3; the orchestration bridge |
| 5. Codex, Cursor, Gemini/Antigravity | Skill writers per format, commands expanded, bridge registration where the CLI supports it; Codex agent roles from plugin agents, or the Skill fallback (C.5) | 5–8 days | 4 |
| 6. Sources | Claude Code `marketplace.json` sources; Codex plugin conversion at install; OEP Marketplace `claude_plugin` kind (after the server supports it) and `application` kind | 3–5 days client; server separate | 2 |
| Later | Hooks mapped onto OEP's run lifecycle; plugin agents on Gemini/Antigravity and Cursor; LSP and output styles if wanted | — | — |

**Order.** Phase 1 first, because it is small and frees the word. Phase 2 can be built in parallel on its own files and rebased after phase 1, since only i18n keys and the 能力 tab strip overlap.

### E.2 Tests (synthetic fixtures only)

- **Fixtures.** `tests/fixtures/agent-plugins/` holds synthetic plugins only:
  - `synthetic-notes`: 2 Skills (one with `${CLAUDE_PLUGIN_ROOT}` and a text resource), 1 command, 1 agent, 1 stdio MCP server (a Node script that echoes), a `hooks/hooks.json` with two events, a `bin/` file and an unknown manifest key;
  - `synthetic-remote`: one remote MCP server with a `${user_config.token}` header;
  - `synthetic-codex`: a Codex-format plugin for conversion;
  - a `marketplace.json` covering relative, `git-subdir`, `archive` (with `sha256`), `npm` and `command` sources;
  - bad cases: path escape, symlink or junction, duplicate names, a reserved name, oversize.
- **Contract tests:**
  - The parser follows the B.1 rules. Each bad fixture gives its reason.
  - Merge or replace behaviour of each component key; strict and non-strict entries.
  - Name projection with collisions and the 64-character limit.
  - The helper view has no `hooks`, `mcpServers`, `lspServers`, `monitors` or `bin/`.
  - `agent_capabilities` kind `plugin` round trip; effective grants as a union; disabling a plugin removes exactly its parts.
  - The Claude Code argument builder: `--plugin-dir` per enabled plugin; no `--safe-mode` on the plugin profile; MCP entries named `plugin_<p>_<s>`; `--allowedTools` lists only enabled plugins.
  - Codex conversion output.
  - Rename: both extensions and both `format` families install with the same digest. `/api/plugins` and `/api/applications` answer the same handler. `oep_plugin` and `oep_app` resolve to the same module. Stored `plugin` builder kinds read as `application`.
- **e2e:**
  - Install `synthetic-notes` from a folder, a zip and a local bare Git repository.
  - Enable it on one agent only. Check that a Gateway turn (synthetic model) sees the Skill and the MCP tool and another agent does not.
  - The composer lists `/synthetic-notes:hello` for that agent only.
  - Hooks are shown as unsupported and never run: the fixture hook would write a marker file, which must stay absent.
  - Update, rollback and uninstall clean up; 保留外掛資料 keeps the data folder.
  - The packaged upgrade and rollback e2e keeps BI and Knowledge-Base working with no reinstall.
- **Live checks that cannot be synthetic** (TASKS items, not CI):
  - the Claude Code `--plugin-dir` profile on the minimum supported version;
  - the Codex and Cursor registration flags.

### E.3 Owner acceptance scenario

On the installed OEP:

1. 能力 → 外掛 → 安裝外掛 → 從 Git 安裝. Install a real public Claude Code plugin that has at least one Skill and one stdio MCP server that needs no account. Take it from a public plugin marketplace's GitHub repository, chosen at acceptance time from these criteria. The preview lists the Skill, the MCP server's command line and, if the plugin has hooks, 「Hook（尚未支援）」.
2. Enable it on exactly one agent, A, in the same dialog. Agent B stays without it.
3. Gateway: in a chat with agent A (Gateway model), ask for the Skill's task. The answer follows the Skill, and the MCP tool shows in the turn's tool list. The same request to agent B has neither.
4. Claude Code helper: switch agent A to the Claude Code helper (or delegate to a Claude Code specialist with the plugin enabled) and repeat. The run's `system/init` lists the plugin. The MCP call goes through the OEP bridge and appears in the audit.
5. Type `/` in agent A's composer and run the plugin's command once on each runtime.
6. Turn the plugin off on agent A. The next turn has neither the Skill nor the tool.
7. Remove the plugin. Its MCP server is gone from 能力 → MCP, and BI and the Knowledge Base still open.

## F. Owner questions

All decided on 2026-12-08: question 3 as changed by the owner, the others as recommended.

| # | Question | Recommended default |
| --- | --- | --- |
| 1 | Marketplace kinds: Applications move to kind `application` once the server supports it, and plugins get a new kind `claude_plugin`. Agree? | **Yes.** Keep sending `plugin` for Applications until the server advertises `application`. `claude_plugin` avoids reusing `plugin` on the wire with a different meaning. |
| 2 | Rename the SDK repository too, or only the package and CLI? | **Package and CLI now** (`@oep/app-sdk`, `oep-app`, with the `oep-plugin` alias). Rename the repository to an Application name in a separate step; GitHub redirects the old URL. |
| 3 | Plugin subagents on Gateway agents in v1? | **Decided by the owner (2026-12-08): yes, on Gateway agents, Codex and Claude Code** (C.5, phase 3b). The original recommendation was Claude Code only. |
| 4 | Plugin scripts on Gateway agents through the existing `oep_terminal` (owner's own turns, project folder)? | **Yes.** No new runner and no new gate. Agents without the terminal see the scripts as not runnable. |
| 5 | MCP servers started with `npx`/`uvx`, which download a package on first start, as Claude Code allows? | **Allow.** The install preview shows the exact command line, and the install click is the consent. |
| 6 | After install, enable the plugin on which agents? | **None by default**, except the agent whose settings opened the install, which is preselected in the dialog. |
| 7 | Automatic updates for Git and marketplace sources? | **No in v1.** A daily check shows 「有新版本」; the owner presses 更新 and sees what changed. |
| 8 | Codex plugins: convert automatically at install, or need a separate convert step? | **Automatically.** OEP detects the Codex manifest, converts it and lists what did not convert in the preview. |
| 9 | Enable a whole plugin per agent, or single components? | **Whole plugin**, as decided. Per-tool MCP switches stay available in 能力 → MCP. |
| 10 | Uninstall: delete the plugin data folder by default? | **Delete by default**, with 「保留外掛資料」 in the same confirmation. |
| 11 | Show the 「原本的外掛已改名為應用程式」 notice for how long? | **Two releases.** |
| 12 | Order: rename first, or rename and plugin install in parallel? | **Rename first (phase 1), with plugin install (phase 2) built in parallel** and merged after phase 1. |
