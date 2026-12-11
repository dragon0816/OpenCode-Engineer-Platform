# Marketplace package uploads and installs: design note

2026-12-11 · Design only · Wire contract: [MARKETPLACE_PACKAGES_V2_CONTRACT.md](MARKETPLACE_PACKAGES_V2_CONTRACT.md) ·
Decision: [DECISIONS 2026-12-11 · Marketplace uploads for agent plugins, Applications and MCP servers](../DECISIONS.md)

## 給擁有者的摘要

- **要做什麼。** OEP 可以把外掛、應用程式和 MCP 設定上傳到市集，同事一鍵安裝。含程式和資料的 MCP 以「外掛」上傳，最大 512 MiB。
- **市集要改。** 目前的市集（AEP）沒有任何上傳或下載套件的路由，核准時也會改寫內容，所以 AEP 要新增：功能清單、分塊上傳、檔案式套件庫、自動檢查、管理員審核畫面、串流下載。這些都在一個 AEP 分支上做，用測試市集（不是正式的 8776）測完，再由您自己部署。
- **OEP 要改。** 每個已安裝的外掛、應用程式和 MCP 伺服器多一個「上傳到市集」按鈕；市集的「送審」頁可以選檔案上傳；顯示上傳進度、審核狀態，可撤回或下架；安裝時沿用現有的同意畫面。
- **同一個檔案兩邊通用。** 五種能力（Skill、Workflow、MCP 設定、外掛、應用程式）離線匯出的檔案，就是上傳到市集的檔案（合約 §2）。
- **估計工時。** AEP：寫程式約 9.5 天、測試約 5 天。OEP：寫程式約 11 天、測試約 7 天。兩邊可以同時進行，最後一起整合約 2 天。
- **需要您決定的事** 在 §8，每題都附建議。

## 1. Answers to the design questions

### 1.1 Kinds on the wire

- **Recommendation:** five wire kinds, one per capability family.
  - `agent_plugin` is new: a Claude Code-format plugin ZIP, which may contain MCP servers, programs and data.
  - `application` is new on the server: `.oepapp`, also accepting `oep.plugin/v1` inside.
  - `mcp` keeps the v1 `oep.mcp/v1` descriptor unchanged.
  - `skill_package` is new: a Skill ZIP with its resource files.
  - `workflow` is unchanged.
  - The server needs no legacy `plugin` kind. Released OEP clients switch to `application` as soon as it is advertised.
- **"Upload an MCP with its executables" means publishing an agent plugin.** The descriptor kind stays for a program everyone already has, or for a remote URL. One kind that carries executables keeps one review path, one integrity model and one consent dialog. It is also the format the large-plugin work of 2026-12-10 already streams up to 512 MiB.
- **Kind name.** `agent_plugin`, not `claude_plugin` as the proposal (PROPOSAL_APPLICATIONS_AND_PLUGINS §C) suggested. The same package also serves Codex and Gateway agents, and AEP kinds use underscores (`bi_dataset`). See owner question Q1.
- **How the UI explains it.** On an MCP server's 「上傳到市集」, OEP asks one question:
  - 「只分享設定」 (share settings only): each colleague installs the program themselves. This produces an `mcp` descriptor.
  - 「連同程式和資料一起分享」 (share with program and data): OEP packs the server into a plugin. This produces an `agent_plugin`.
  - The second choice is offered only for stdio servers, with a size estimate before anything is packed.
  - Everywhere else the item's own type decides: an installed plugin uploads as a plugin, an Application as an Application.

### 1.2 Large uploads and downloads

- **Upload.**
  - Upload sessions with 4 MiB chunks.
  - SHA-256 is checked for each chunk (`X-OEP-Chunk-SHA256`) and for the whole file (declared when the session is created and checked at assembly).
  - Resume by asking the server for the stored chunks, or by recreating the session with the same digest, which returns the existing session (contract §4.2).
  - Temporary area on the server, with a sweep every 15 minutes and 24 h expiry.
  - Per-member quota: 2 open uploads and 1 GiB. Server cap: 8 GiB.
  - Asynchronous verification (`202` then status polling), so no request waits on a 512 MiB check.
  - Production reaches the Marketplace directly over LAN TLS. The 4 MiB chunk size also fits Cloudflare's limits (100 MB request body, 30 s write timeout, 125 s read timeout), so the same client works behind the Cloudflare ingress used for the KB server (DECISIONS 2026-12-05).
- **Download.**
  - A download link (re-checks entitlement and selection) plus `GET` with an open-ended `Range` and `If-Range` bound to the catalog digest.
  - OEP writes a `.part` file, re-hashes it on resume and compares size and SHA-256 with the catalog before any preview.
  - Consent therefore binds to the exact bytes that were reviewed.
  - Packages ≤ 16 MiB can still use the inline v1 route.

### 1.3 Review and approval for packages with executables

- **What the admin sees:** the inspection report (contract §7.2).
  - Every file with size and SHA-256. Executables are listed first, in a warning colour, and typed (PE/ELF/Mach-O/script/installer).
  - The `.mcp.json` commands, arguments and environment names, exactly as written.
  - Skills, commands, agents, hooks (marked "not run by OEP") and settings, with sensitive ones flagged.
  - The submitter's declared side effects and data scope, and the automatic check results, including antivirus.
  - The previous version's report next to it, and a button to download the exact bytes.
- **Automatic checks:** ZIP safety (the same rules as OEP's reader), size, manifest, identity, forbidden paths, the existing secret scan on text files, and an optional antivirus hook. Any failure rejects the upload before a submission exists (contract §7.3).
- **Exact bytes.** Approval publishes exactly the submitted bytes. Blobs are content-addressed and immutable, review data lives in the package record, and the server re-hashes the blob at approval. AEP today re-serialises manifests at approval; package kinds skip that step.
- **Who approves.** `agent_plugin` and `application` always need an administrator other than the submitter, even where `allow_self_review` is on (Q3).
- **Withdrawal and versions.**
  - Pending submissions use the existing withdraw.
  - Published versions use the existing `assets/deprecate`: no new installs, while members with a selection can still re-download it (Q8).
  - A new version is a new submission with a higher version.
- **Visibility.** Private or Team, as OEP offers today. With Team, the asset is owned by that group so its members can install it; AEP's rule is that a user-owned `team` asset stays with its owner. Private assets can be shared with named people through `assets/access/update`, which already exists (Q5).

### 1.4 Secrets and settings

- Packages carry names, never values (contract §2.1). The 2026-12-10 export already omits setting values, credential references and install keys.
- For agent plugins the existing flow covers secrets, but in two steps:
  - Sensitive `userConfig` settings are saved through 外掛設定 to Windows Credential Manager (`bindings.ts` `saveSettings`).
  - `${NAME}` credential variables in an MCP server are entered as MCP credentials.
  - Today the install dialog does not show the settings form; it is opened from the plugin card after install.
- **Change:** after a Marketplace install (and, for consistency, after any plugin install), OEP opens the settings form at once when the plugin declares settings or credential variables. It uses the same form and the same storage. No new secret path (Q7).
- MCP descriptors keep the v1 flow: secret fields in the install dialog, saved through the MCP credential action.

### 1.5 Install path

1. Refresh the catalog and check that kind, digest and size are unchanged.
2. `select` (or `replace`) the exact version.
3. Download: inline for ≤ 16 MiB, otherwise a link and a streamed `GET` to a `.part` file.
4. Verify size and SHA-256 against the catalog.
5. Run the existing preview for the kind:
   - Agent plugin: `AgentPluginRegistry.previewZipFile(file, …)` from the large-plugin branch, which streams and stages it.
   - Application: `PluginRegistry.preview`.
   - Skill package: `readSkillZip`, then the capability library install.
   - MCP: the descriptor dialog.
6. Show the consent dialog with a Marketplace section: publisher, publisher named in the package, review date, package SHA-256, declared side effects.
7. Install with the same token. For an agent plugin, then open its settings form.
8. Record a receipt in `items.json`:
   - kind `agent_plugin`, `localId` = plugin name, `sha256` = package digest, plus `contentDigest` = the plugin's set digest.
   - "Installed" is true while the registry holds that plugin with the same content digest, because OEP keeps the files, not the ZIP.

- **Old `oep.plugin/v1` path:** still installs and still publishes, as kind `application` with either media type. No `plugin` kind on the server.
- **Backward compatibility:** feature detection (contract §3, §11). Against today's AEP, which answers `404` on features, OEP hides every upload and package-install button and shows a plain-language note. Against a server without `uploads`, OEP offers only packages ≤ 16 MiB and names the limit.

### 1.6 Identity and auth

- The existing member session bearer is used everywhere, including the chunk `PUT` and the download `GET`.
- Uploads and links are bound to the member actor, so renewing the session mid-upload loses nothing.
- Identity tickets are not used; they exist for third-party audiences (contract §8).

## 2. Package formats for offline import and export

The owner's 2026-12-11 rule is in contract §2. The table below is what the offline import/export engineer and this track share.

| Kind | Offline file today | Change |
| --- | --- | --- |
| Skill | none (import takes a Skill ZIP; no export) | Export `<name>.zip` with the plugin ZIP writer (reproducible); the Marketplace `skill_package` uses the same file |
| Workflow | none (import reads manifest bytes; no export) | **New:** `.oepflow.json` = the Workflow manifest, canonical JSON (contract §2.2) |
| MCP settings | none | **New:** `.oepmcp.json` = the `oep.mcp/v1` descriptor, without `metadata` |
| Agent plugin | `<name>-<version>.zip` (2026-12-10 export) | Unchanged; for the Marketplace `plugin.json` must have name, version and description |
| Application | `.oepapp` / `.oepplugin` (SDK `pack`) | Unchanged |

- **One shared module.** Both tracks use `apps/adapter/src/share-platform/package-formats.ts`. It covers kind detection by content, default file names, media types, the canonical JSON writer and the per-kind readers that wrap the existing parsers.
- Whoever lands first creates it, and the other track reuses it. Two parallel format layers must not exist.

## 3. Files to change

### 3.1 AEP (`agentic-ai-team-platform`, branch `oep-marketplace-packages` from `6411d20b`)

| Area | Files |
| --- | --- |
| Kinds | `src/common/distribution.py` (`AssetKind` + `mcp`, `agent_plugin`, `application`, `skill_package`); `src/common/authorization.py` (new `DOWNLOAD_ONLY_KINDS`; `select` accepts them; `installable()` used by sync excludes them); `src/control_plane/overview.py` (`OVERVIEW_KINDS`) |
| Wire models | `src/common/member.py`: `ManifestKind` + `mcp`, `SubmissionKind` + the three package kinds, `AssetSubmitRequest.team`, `MemberCatalogEntry.installable_add_on`, new models: features reply, upload create/status/complete/abort, chunk reply, submit-package request (inline or `upload_id`, `declaration`, `change` for Skill packages), download and download-link replies |
| Metadata | `src/common/assets.py`: `PackageMetadata` optional `size`, `media_type`, `content_digest`; `artifact_ref` accepts `blob://sha256/<hex>` |
| Package store, uploads | **new** `src/control_plane/packages.py`: package store (content-addressed, write once), upload sessions, chunk writes, assembly, sweep, quotas, bounded verification worker |
| Inspection | **new** `src/control_plane/package_inspection.py`: ZIP central-directory checks on top of `zipfile` (ZIP64, encryption, methods, CRC, names, symlink modes, ratio), readers for `plugin.json`/`.mcp.json`, `manifest.json` (`oep.app/v1`, `oep.plugin/v1` with per-file digests) and `SKILL.md`, executable typing, forbidden paths, secret scan with `reject_embedded_secrets` patterns, antivirus hook, `oep.inspection/v1` report. Reuse the safety ideas of `src/host_runtime/attachments.py` `_unzip` |
| MCP | **new** `src/control_plane/mcp_descriptor.py`: `oep.mcp/v1` validation, ported from OEP `apps/adapter/src/share-platform/mcp-descriptor.ts` |
| Submissions | `src/control_plane/submissions.py`: `submit_package`; package approval skips `_reviewed_manifest` and writes review data to the package record; administrator-only approval for `agent_plugin`/`application`; version rules (`version_exists` with digest, `version_not_newer`, `kind_mismatch`); hashing and file moves outside `self._lock`; `admin/submissions/get` returns the inspection report |
| Registry | `src/control_plane/registry_sqlite.py`: tables `package_blobs`, `upload_sessions`, `submission_packages`, `package_inspections` (`CREATE TABLE IF NOT EXISTS`, `schema_version` stays `"1"`); `_publish` checks blob refs against `package_blobs` instead of reading content; `distribution.py` in-memory registry: package kinds are not advertised without a durable registry |
| Member service | `src/control_plane/member.py`: features, catalog (line ~460), select (~502), inline download, download link, deprecated-but-selected download rule, audit `asset-download` (pattern of `bi_datasets.py`) |
| HTTP | `src/control_plane/member_http.py`: route allowlist (~350–404), per-route body limits (inline `submit-package` 24 MiB, chunk `PUT` = chunk size), `do_PUT`, `GET` for downloads and the admin package route with `Range`/`If-Range`, socket timeouts on those routes, `STATUS_FOR` entries for every new code |
| Config | `src/control_plane/app.py` `SharedPlatformConfiguration`: `package_store_path`, `max_package_bytes` (512 MiB), `upload_chunk_bytes` (4 MiB), `upload_ttl_seconds`, `upload_quota_bytes`, `upload_temp_cap_bytes`, `antivirus_command`, `antivirus_threat_exit_codes`; start the sweep and the worker |
| Sync | `src/control_plane/service.py` (~208): exclude download-only kinds |
| Admin UI | `src/control_plane/member_page.py`: review card shows the inspection report (executables first and highlighted, MCP commands, settings, declaration, checks, previous version), a 「下載送審檔案」 button, approve/reject with note; Marketplace and My submissions tabs label the new kinds and show sizes |
| Docs | `docs/CONTRACTS.md` (new routes), `docs/DECISIONS.md`, new `docs/phases/MARKETPLACE_PACKAGES.md`, `deploy/shared-platform-preview/START-HERE.md` (package store folder, disk space, antivirus setting, backup before upgrade) |

### 3.2 OEP (this repo)

Prerequisite: merge `t3/stream-large-mcp-plugin-export`. It provides the 512 MiB limits, the streamed ZIP preview from a file and the reproducible export.

| Area | Files |
| --- | --- |
| Formats | **new** `apps/adapter/src/share-platform/package-formats.ts` (shared with offline import/export, §2) |
| Features | `share-platform/features.ts`: kinds `agent_plugin`, `skill_package`; `uploads`, `downloads`, `media_types`, `max_artifact_bytes`, `review` |
| Transport | `share-platform/transport.ts`: routes; streaming `PUT` of a file range and streaming `GET` to a file with `Range`, each with its own timeouts (the JSON client keeps 8 s); read `{code}` bodies on the new routes |
| Uploads | **new** `share-platform/uploads.ts`: sessions, a journal in the share state folder (`uploads.json`: digest, upload ID, source), resume by digest, retries per contract §4.8, pause/resume/cancel, progress |
| Downloads | **new** `share-platform/downloads.ts`: `.part` files, resume, digest check, start-up cleanup |
| Publishing | `share-platform/publish.ts`: agent plugin source (the registry `exportZip` file), Application through upload when advertised, Skill package, `declaration` fields, journal and "result unknown" for package submissions, `assets/deprecate` |
| MCP bundle | **new** `apps/adapter/src/agent-plugins/mcp-bundle.ts`: wraps a stdio MCP server and a chosen folder into a plugin. It writes `plugin.json`, writes `.mcp.json` with `${CLAUDE_PLUGIN_ROOT}/…` paths and secrets as `${user_config.*}` (sensitive), and produces the ZIP with the existing writer. Also offered as 「另存為外掛 ZIP」 for offline use |
| Install | `share-platform/install.ts` (route by kind and size to inline or streamed download), `share-platform/items.ts` (agent plugin consent through `previewZipFile`, receipts with `contentDigest`, Skill package install), `share-platform/catalog.ts` (new kinds, `size`, `media_type`, `content_digest`, declaration and inspection summary) |
| HTTP | `apps/adapter/src/http/share-platform.ts` and `main.ts`: `/upload-start`, `/upload-status`, `/upload-pause`, `/upload-resume`, `/upload-cancel`, `/install-agent-plugin`, `/deprecate`, `/mcp-bundle-preview` |
| Web | `apps/web/src/share-platform.js` (publish form, file chooser, progress, review list, withdraw, deprecate); `agent-plugins.js` (card button, consent Marketplace section, settings after install); `plugins.js` (Application card button); `mcp-settings.js` (row button, choice dialog, bundle preview); `index.html`, `style.css`, `i18n/en.js`, `i18n/zh-TW.js` |
| Help | `docs/help/usage/marketplace-publish.md`, `marketplace-install.md`, `agent-plugins.md`, `mcp.md`, `applications.md` |

No Web migration: receipts and the upload journal live in the Share Platform state folder, as in 2026-11-27.

## 4. OEP UI

### 4.1 Where the buttons go

- **能力 → 外掛**, each plugin card: 「上傳到市集」 next to 「匯出」. Hidden with the note when unsupported; disabled for a plugin whose integrity check failed.
- **能力 → 應用程式**, each card: 「上傳到市集」 (and 「匯出」 from the offline track).
- **能力 → MCP**, each server row: 「上傳到市集」 opens the choice described in §1.1. For a remote server or OAuth there is no choice: settings only, and OAuth servers are not publishable (v1).
- **市集 → 送審**:
  - The source list adds plugins and Skill packages.
  - 「選擇檔案」 accepts `.zip,.skill,.oepapp,.oepplugin,.oepmcp.json,.oepflow.json` and detects the kind from the content.
  - The form shows the summary, namespace, visibility, note, and for plugins and Applications the two declaration fields.
- **Progress** appears in the dialog, and in the 送審 list for uploads that continue after the dialog closes.
- **Review list:** state, reason when rejected, and 「撤回」 (pending) or 「停止提供」 (approved, deprecate).

### 4.2 Wording (zh-TW / en)

| Key (proposed) | zh-TW | en |
| --- | --- | --- |
| `share.upload-button` | 上傳到市集 | Upload to Marketplace |
| `share.upload-unsupported` | 這個市集尚未支援上傳{kind}。請聯絡市集管理員更新市集。你仍可以按「匯出」把檔案直接交給同事。 | This Marketplace does not accept {kind} uploads yet. Ask the Marketplace administrator to update it. You can still use Export and give the file to a colleague. |
| `share.upload-too-large-here` | 這個檔案有 {size}，超過這個市集一次可收的 {limit}。請市集管理員更新市集以支援大型檔案。 | This file is {size}, more than the {limit} this Marketplace accepts. Ask the Marketplace administrator to enable large uploads. |
| `share.mcp-share-choice` | 要怎麼分享這個 MCP 伺服器？ | How do you want to share this MCP server? |
| `share.mcp-share-settings` | 只分享設定：同事自己準備程式 | Settings only: colleagues install the program themselves |
| `share.mcp-share-bundle` | 連同程式和資料一起分享（打包成外掛，最大 512 MiB） | With its program and data (packed as a plugin, up to 512 MiB) |
| `share.mcp-bundle-folder` | 要一起打包的資料夾（程式所在的資料夾） | Folder to include (the program's folder) |
| `share.mcp-bundle-summary` | 將打包 {files} 個檔案，共 {size}，其中 {programs} 個是程式。 | {files} files, {size} in total, {programs} of them programs, will be packed. |
| `share.declaration-side-effects` | 它會做什麼事（例如會啟動哪些程式、會改哪些檔案） | What it does (for example which programs it starts and which files it changes) |
| `share.declaration-data-scope` | 它會用到哪些資料 | What data it uses |
| `share.review-required` | 含程式的項目需要市集管理員核准後才會上架。 | Items with programs are listed only after a Marketplace administrator approves them. |
| `share.upload-progress` | 正在上傳 {percent}%（{done} / {total}），約剩 {eta} | Uploading {percent}% ({done} of {total}), about {eta} left |
| `share.upload-paused-network` | 網路中斷，已上傳 {percent}%。連線恢復後會自動繼續。 | Connection lost at {percent}%. The upload continues when the connection is back. |
| `share.upload-resume` | 繼續 | Resume |
| `share.upload-cancel` | 取消上傳 | Cancel upload |
| `share.upload-verifying` | 市集正在檢查檔案… | The Marketplace is checking the file… |
| `share.upload-submitted` | 已送審，等待市集管理員核准。 | Submitted. Waiting for a Marketplace administrator. |
| `share.upload-sign-in` | 市集要求重新登入。登入後上傳會從中斷處繼續。 | The Marketplace asks you to sign in again. The upload continues where it stopped. |
| `share.state-pending` | 待審核 | Pending review |
| `share.state-approved` | 已上架 | Published |
| `share.state-rejected` | 已退回：{reason} | Rejected: {reason} |
| `share.state-withdrawn` | 已撤回 | Withdrawn |
| `share.state-deprecated` | 已停止提供 | No longer offered |
| `share.deprecate` | 停止提供 | Stop offering |
| `share.deprecate-confirm` | 停止提供 {asset}？已安裝的同事不受影響，但新的人無法再安裝。 | Stop offering {asset}? Colleagues who installed it keep it; no one new can install it. |
| `share.rejected-archive` | 市集拒收：壓縮檔格式不安全或損壞（{path}）。 | Refused by the Marketplace: the archive is unsafe or damaged ({path}). |
| `share.rejected-secret` | 市集拒收：檔案 {path} 裡看起來有密鑰或密碼。請移除後重新打包。 | Refused by the Marketplace: {path} looks like it contains a key or password. Remove it and pack again. |
| `share.rejected-forbidden` | 市集拒收：不能包含 {path} 這類檔案（可能含有登入資訊）。 | Refused by the Marketplace: files like {path} are not allowed (they may hold sign-in data). |
| `share.rejected-malware` | 市集的防毒檢查發現問題，已拒收。 | The Marketplace's antivirus check found a problem and refused the file. |
| `share.version-exists` | 版本 {version} 已經在市集上。請先提高外掛的版本號碼再上傳。 | Version {version} is already on the Marketplace. Raise the version number first. |
| `share.version-already-sent` | 這個版本已經送過了，不必重送。 | This version was already submitted; no need to send it again. |
| `share.storage-full` | 市集空間不足，請稍後再試或聯絡市集管理員。 | The Marketplace is out of space. Try later or contact the administrator. |
| `share.upload-limit` | 你已經有 {count} 個上傳還沒完成。請先完成或取消其中一個。 | You already have {count} unfinished uploads. Finish or cancel one first. |
| `share.download-progress` | 正在下載 {percent}%（{done} / {total}） | Downloading {percent}% ({done} of {total}) |
| `share.download-mismatch` | 下載的檔案和市集登記的指紋不同，已刪除，沒有安裝任何東西。 | The downloaded file does not match the Marketplace fingerprint. It was deleted and nothing was installed. |
| `share.marketplace-declared` | 發布者說明：{text} | Publisher's description: {text} |
| `share.settings-after-install` | 這個外掛需要設定才能使用，請現在填寫。密鑰只存在 Windows 認證管理員。 | This plugin needs settings before it can work. Fill them in now. Keys are kept only in Windows Credential Manager. |

The rendered-UI rule of phase 1 stays: 外掛 means agent plugin, and Applications are 應用程式.

## 5. Test plan

### 5.1 OEP

- **Synthetic marketplace v2.** Move the inline HTTPS marketplace out of `tests/e2e/share-platform-items.test.ts` into `tests/fixtures/marketplace/synthetic-marketplace.ts`.
  - It implements contract §3–§7.
  - It has modes `none` (404 on features), `v1` (no `uploads`/`downloads`) and `v2`.
  - Fault knobs: drop the connection after N bytes of a chunk, fail chunk k with a given status, a `401` once, a slow link, an expired session, rejection with each §7.3 code, a tampered byte at a download offset, `version_exists` with the same or a different digest.
  - Admin helpers approve and reject.
- **Contract tests** (`tests/contract/`):
  - `share-upload-session.test.ts`: chunking, last-chunk length, digests, resume by status and by digest, retries, 401 renewal, quota.
  - `share-download-stream.test.ts`: Range resume, If-Range, tamper → mismatch with nothing installed, part cleanup.
  - `package-formats.test.ts`: for each of the five kinds, export → offline import → upload → download gives a file the offline import accepts, and the ZIP kinds' content digests match.
- **E2E** `tests/e2e/share-platform-packages.test.ts`:
  - Publish a synthetic 100 MiB plugin (small `.exe` stand-in plus data) with Team visibility.
  - Interrupt and resume; approve in the fixture; install on a second profile.
  - Check the consent dialog, the settings form after install and receipts; uninstall clears the installed state.
  - The MCP bundle flow; an Application through upload; `none` and `v1` modes hide or limit the buttons with the note.
  - Withdraw and deprecate.
- **Browser** `tests/e2e/share-packages-browser.test.ts`:
  - zh-TW and en, 1440/960/390 px, light and dark.
  - Screenshots of the buttons, the choice dialog, progress, the paused state, the review list and the consent section, in `docs/validation/marketplace-packages/`.
- **Regression:** `npm run test:e2e:agent-plugins`, `test:plugins`, the existing share-platform tests, `npm run scan`, and the docs/help tests for the changed help pages.

### 5.2 AEP

- **New pytest files:**
  - `test_marketplace_features.py`
  - `test_package_uploads.py`: lifecycle, idempotent chunks, conflicts, digest mismatch, quotas, expiry sweep, orphan cleanup, abort during verification, socket timeout.
  - `test_package_inspection.py`: a ZIP corpus with zip-slip, absolute paths, device names, case collisions, symlink mode, ZIP64, encryption, a bomb, CRC mismatch, forbidden paths, secrets, executables typed, an antivirus stub that passes, fails and errors.
  - `test_package_submit_review.py`: inline and upload forms, identity and version rules, `kind_mismatch`, administrator-only approval, approval publishes the same SHA-256, `blob_integrity`, Team ownership.
  - `test_package_download.py`: inline, link, 200/206/416, If-Range, entitlement and selection, deprecated-but-selected, audit.
  - `test_mcp_descriptor_submit.py`
  - `test_sync_excludes_packages.py`
  - `test_member_portal_review_packages.py`: the page renders the report, highlights executables, has the download button.
- **Extend:** `test_member_publish.py` and `test_registry_sqlite.py` (both registries through `REGISTRIES`; restart survival with blobs and sessions).
- **Run:** `.venv\Scripts\python.exe -m pytest`, then ruff check, ruff format check and mypy strict as CI does (`.github/workflows/verify.yml`).

### 5.3 Integration against a local test AEP (never port 8776)

1. Generate a self-signed loopback certificate for the test server. OEP requires HTTPS.
2. Write a test config with `listen_host: "127.0.0.1"`, `control_port: 18775`, `member_port: 18776`, `registry_path` and `package_store_path` in a temp folder, the TLS paths, and an admin invitation.
3. Run `.venv\Scripts\python.exe -m control_plane.cli serve --config <cfg> --invitation-output <new file>`, and read the fingerprint with `certificate-fingerprint --config <cfg>`.
4. In an OEP test profile (separate data folder, not `%LOCALAPPDATA%\OEP`), connect to `https://127.0.0.1:18776`, trust the fingerprint and sign in with the invitation.
5. Use a second member and the admin account for review.
6. Run the v1 live checklist (v1 contract §6), plus: a 100 MiB plugin with a pulled network cable mid-upload, the MCP bundle, deprecate, and a released OEP build against the same server (compatibility).

## 6. Implementation order and effort

The tracks run in parallel against the contract. Effort is in working days for one engineer; coding and testing are listed separately.

**AEP track**

| Step | Content | Code | Test |
| --- | --- | --- | --- |
| A1 | Kinds, features, select, sync exclusion, config fields | 1.0 | 0.5 |
| A2 | MCP descriptor on `assets/submit` (+`team`), inline download. **Released OEP clients work after this step** | 1.0 | 0.5 |
| A3 | Package store, inline `submit-package` for `application`/`skill_package`, approval of exact bytes, administrator-only rule | 1.5 | 1.0 |
| A4 | Upload sessions, sweep, quotas, worker, `PUT` route and timeouts | 2.0 | 1.0 |
| A5 | Inspection, checks, antivirus hook | 2.0 | 1.0 |
| A6 | Download link, `GET` with Range, admin package route, deprecated rule, audit | 1.0 | 0.5 |
| A7 | Admin UI | 1.0 | 0.5 |
| | **Total** | **9.5** | **5.0** |

Docs and deploy notes are part of each step.

**OEP track**

| Step | Content | Code | Test |
| --- | --- | --- | --- |
| O0 | Merge `t3/stream-large-mcp-plugin-export` (already reviewed on its branch) | 0.5 | 0.5 |
| O1 | `package-formats.ts` with the offline engineer; `.oepmcp.json`, `.oepflow.json`, Skill ZIP export | 1.0 | 0.5 |
| O2 | Features, streaming transport | 1.0 | 0.5 |
| O3 | Upload manager | 2.0 | 1.0 |
| O4 | Publish sources: plugin, Application, Skill package, MCP bundle, declaration, deprecate | 2.5 | 1.0 |
| O5 | Download manager, install, consent section, receipts, settings after install | 2.0 | 1.0 |
| O6 | UI, i18n, help | 2.0 | 1.5 |
| O7 | Synthetic marketplace v2 and e2e. Built alongside O3–O6; its time is counted in their testing | — | 1.0 |
| | **Total** | **11.0** | **7.0** |

**Joint.** Integration against the local test AEP (§5.3), about 2 days, after A4 and O3. Then O5/A6 and the UI steps. The owner deploys AEP, and OEP's release follows the deployment or ships with the buttons hidden until the features reply lists the kinds.

## 7. Risks

- **AEP rollback.** Older AEP code cannot parse packages of the new kinds (strict `Literal` kinds). Back up the registry file and the package store before upgrading. A rollback after a package was published needs that backup, or a script that removes the new-kind rows. Write this into `START-HERE.md`.
- **Disk growth.** Published versions are immutable and kept. Ten 100 MiB plugin versions use 1 GiB. Sizing is owner question Q9; the sweep removes only unreferenced blobs.
- **Executables reach colleagues' PCs.** Mitigations:
  - Administrator review with the inspection report.
  - The antivirus hook.
  - OEP's install consent.
  - The plugin integrity check, which checks MCP programs at start-up.
  - The MCP program trust of phase 3.
  - None of these proves a program is safe; the consent text says the program will run on this PC. Code signing stays out of scope (`manifest.sig` reserved).
- **AEP concurrency.** One global lock per service, unbounded daemon threads and no read timeout today. Hashing and moves must stay outside the lock. The new routes need socket timeouts, and verification runs on a bounded worker. A slow uploader must not hold a lock.
- **Cloudflare Tunnel.** The documentation does not say whether Tunnel traffic gets the same body limit. 4 MiB chunks stay far below every published limit.
- **Unmerged prerequisite.** The OEP streaming install and export are on `t3/stream-large-mcp-plugin-export`; its owner confirmations are still open in TASKS.
- **Two engineers, one format.** The offline import/export work and this track must share `package-formats.ts` (§2); otherwise the formats drift.
- **Released OEP and Applications.** It submits `application` without a declaration; the admin UI shows "not provided".
- **Naming.** AEP already has an unrelated `applications` route (external products). The new kind shares the word, so docs and UI must keep them apart.
- **Python `zipfile`.** It does not refuse symlink modes, case collisions or ZIP64 by itself. The inspection reads the central directory explicitly and mirrors OEP's reader rules, with a shared corpus of bad ZIPs in both test suites.

## 8. Owner questions (with recommendations)

1. **Kind name for plugins on the wire.** `agent_plugin` or `claude_plugin`? Recommended: `agent_plugin`, because the same package serves Codex and Gateway agents.
2. **Antivirus on the server.** Recommended: configure Microsoft Defender's command-line scan on the production Marketplace. Where it is not configured, uploads are not blocked, but the reviewer sees a warning-colour "antivirus not configured".
3. **Self-approval.** Should plugins and Applications always need a second administrator, even where self-approval is on for Skills and Workflows? Recommended: yes. MCP descriptors and Skill packages follow the existing setting.
4. **Skill packages and AEP Hosts.** Recommended: Skill packages (with resource files) are download-only and OEP-only for now. AEP Hosts keep the v1 Skill manifest, and teaching AEP Hosts to read Skill ZIPs is a later AEP task. Alternative: keep Skills manifest-only, so Skill resource files cannot be shared and the offline file differs from the Marketplace one.
5. **Visibility.** Keep Private and Team only, as decided? AEP's own default for Skills and Workflows is Organization. Recommended: keep Private/Team for packages with programs, and add 「全公司」 (Organization) for Skills, Workflows and MCP descriptors only if you want it.
6. **Application size.** Recommended: keep 16 MiB this release. The Application parser is in-memory; raising it means porting the plugin streaming work.
7. **Settings right after install.** Should OEP open the plugin settings form right after a plugin install, from the Marketplace or a file, when the plugin needs settings? Recommended: yes.
8. **Deprecated versions.** Should a member who already selected a deprecated version still be able to re-download it, for example to repair a PC? Recommended: yes.
9. **Disk budget and retention on the Marketplace server.** Recommended: plan 50 GiB for the package store, keep all published versions, and delete rejected or withdrawn uploads after 7 days. Please confirm the server has that space.
10. **Who may submit plugins.** Every member, or a group? Recommended: every active member may submit, since review gates publication. The features reply can narrow it per member later without a client change.
