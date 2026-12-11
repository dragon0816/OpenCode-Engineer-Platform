# Marketplace contract v2: packages, large uploads and streamed downloads

2026-12-11 · Design only, not implemented · Replaces the server part of
[MARKETPLACE_PLUGIN_MCP_CONTRACT.md](MARKETPLACE_PLUGIN_MCP_CONTRACT.md) (v1) · Design note, file lists and order:
[MARKETPLACE_PACKAGES_DESIGN.md](MARKETPLACE_PACKAGES_DESIGN.md)

## 給擁有者的摘要

- OEP 之後可以把三種東西上傳到市集：**外掛**（Claude Code 格式，可以內含 MCP 伺服器、程式和資料）、**應用程式**（`.oepapp`）和 **MCP 設定**（只有啟動方式，不含程式）。Skill 和 Workflow 照舊可以送審，Skill 另外可以連同附檔一起上傳。
- 「連同程式一起分享 MCP」就是上傳一個外掛。OEP 會幫忙把 MCP 伺服器和它的資料夾打包成外掛，最大 512 MiB。
- 大檔案分成每塊 4 MiB 上傳。網路中斷後從斷掉的那一塊繼續，不必重來。每一塊和整個檔案都核對 SHA-256（一種檔案指紋）。
- 外掛和應用程式一定要市集管理員核准才會上架，就算市集允許自己核准其他項目也一樣。管理員會看到檔案清單、哪些是程式（標紅）、大小、指紋、MCP 會執行的指令，以及送審者寫的「會做什麼事」。核准後上架的就是送審的那份檔案，一個位元都不改。
- 同事安裝時，OEP 先下載、核對指紋，再顯示和本機安裝一樣的同意畫面。密鑰在安裝後的「外掛設定」輸入，存在 Windows 認證管理員，不會進入檔案或市集。
- 離線匯出的檔案和上傳到市集的檔案是同一種格式：同一個檔案可以直接交給同事匯入，也可以上傳市集（§2）。
- 目前的市集（AEP）還沒有任何一條這類路由。這份文件就是市集要新增的完整規格。舊版市集不支援時，OEP 會隱藏上傳按鈕並以白話說明，其他功能照常。

## 1. Scope and current state

- **Server today.** AEP at commit `6411d20b` has none of the v1 routes: no `marketplace/features`,
  `assets/download` or `assets/submit-package`; `assets/submit` accepts only `skill` and `workflow` and refuses unknown
  fields such as `team`; the server assigns versions; approval re-serialises the manifest, so published bytes differ from
  submitted bytes; every artifact is one BLOB in the registry SQLite file; the Member Portal takes at most 256 KiB per
  request, has no `GET` (except `/` and `health`), no `PUT`, no ranges and no read timeout after the TLS handshake.
- **This document is therefore the complete server contract**, including the v1 routes that released OEP clients
  already call (§3, §5.1, §6.1 inline form, §6.2 MCP). The v1 document stays as the record of the client's earlier
  behaviour.
- **Client today.** OEP implements v1 against a synthetic marketplace. v2 adds kinds, upload sessions and streamed
  download. A released OEP keeps working against a v2 server (§11).
- **Conventions.** Paths are relative to the Member Portal origin. Unless a section says otherwise a route is `POST`
  with a JSON body, `Authorization: Bearer <member session>` (`member-…:secret`), and answers JSON. Errors use the
  existing body `{"code": "<code>"}`, optionally with `"detail": {…}` holding machine-readable parameters only; the
  client never parses free text. New codes are added to AEP's `STATUS_FOR` table with the statuses given here. Request
  models are strict (`extra="forbid"`): a field not listed here is `400 invalid_request`.
- Two routes are not JSON: the chunk upload `PUT` (§4.3) and the package download `GET` (§5.3).
- Examples are synthetic (`synthetic` namespace, `synthetic-member`, `example.test`).

## 2. Package formats: one file for offline and Marketplace

Owner rule (2026-12-11): a file exported or imported offline uses the same package format that is uploaded to and
downloaded from the Marketplace. A file exported on one PC imports offline on another PC or uploads to the Marketplace
as it is. A file downloaded from the Marketplace is a file the offline import accepts.

### 2.1 Common rules

- **Package digest** = lowercase hex SHA-256 of the exact file bytes. It is `package.sha256` on submission,
  `metadata.package.sha256` in the catalog, the download `ETag` and the value in OEP receipts. Install consent binds to
  it.
- **Content digest** (ZIP kinds) = SHA-256 over the sorted lines `"<file sha256>  <path>\n"` of every file, paths
  relative to the package root, `/` separators (OEP's existing `setDigest`). OEP shows it and stores it locally; the
  server records it beside the artifact. It never replaces the package digest.
- **Reproducible export.** Exporting the same installed item twice yields the same bytes. ZIP exports use the writer
  of the 2026-12-10 plugin export: entries sorted by path, all under one `<name>/` folder, fixed time 1980-01-01 00:00,
  UTF-8 names, no extra fields or comments, stored (0) or deflate (8) only, no ZIP64, no encryption, no directory
  entries. JSON exports are UTF-8 without BOM, `\n` line ends, two-space indentation, a final newline, keys in the order
  the format lists them.
- **No values.** No setting values, secret values, credential references, install keys, OEP database records or local
  absolute paths are ever inside a package. Names of required secrets are allowed.
- **Kind detection.** Offline import and the server decide the kind from the content, not the extension. The extension
  sets only the file-picker filter and the default save name. Content that is a different kind than the declared
  `kind`/`media_type` is refused (`media_type_mismatch`).

### 2.2 The five kinds

| Kind (UI) | Wire kind | Default file name | Media type | Manifest | Max |
| --- | --- | --- | --- | --- | --- |
| Skill | `skill_package` (v1 manifest: `skill`) | `<name>.zip` (import also accepts `.skill`) | `application/vnd.oep.skill+zip` | `SKILL.md` frontmatter | 16 MiB |
| Workflow | `workflow` | `<name>-<version>.oepflow.json` | `application/vnd.oep.workflow+json` | the Workflow manifest | 192 KiB |
| MCP 設定 | `mcp` | `<name>.oepmcp.json` | `application/vnd.oep.mcp+json` | `format: "oep.mcp/v1"` | 64 KiB |
| 外掛 (agent plugin) | `agent_plugin` | `<name>-<version>.zip` | `application/vnd.oep.agent-plugin+zip` | `.claude-plugin/plugin.json` | 512 MiB |
| 應用程式 (Application) | `application` | `<id>-<version>.oepapp` (import also accepts `.oepplugin`) | `application/vnd.oep.app+zip` (also `application/vnd.oep.plugin+zip`) | `manifest.json`, `oep.app/v1` or `oep.plugin/v1` | 16 MiB |

In file names, characters outside `[A-Za-z0-9._-]` become `-`. Asset names must match AEP's `Slug`
(`^[a-z0-9]+(?:-[a-z0-9]+)*$`, ≤ 128) and versions full SemVer 2.0.0 without build metadata.

#### Skill (`skill_package`)

- ZIP with `SKILL.md` at the root or under exactly one top folder (`<name>/SKILL.md`), as OEP's `readSkillZip`
  accepts. Export writes the `<name>/` form.
- `SKILL.md` starts with YAML frontmatter with `name` (the asset name) and `description` (1–240 characters). The rest
  of the files are resources.
- Limits (OEP's reader): 16 MiB archive, 32 MiB expanded, 8 MiB per file, 300 files, no symlinks.
- Identity: `name` from frontmatter, `version` chosen at submission (`change` → next version, as for Skills today),
  because `SKILL.md` has no version field.
- The v1 Skill manifest (`kind: "skill"` on `assets/submit`) stays for AEP Hosts and older OEP clients. A name keeps
  its kind: a name published as `skill` cannot be submitted as `skill_package` and back (`409 kind_mismatch`).
  Design note Q4 covers whether AEP Hosts should read Skill packages.

#### Workflow (`workflow`)

- The file **is** the Workflow manifest that `assets/submit` already carries and OEP's `readWorkflow` imports: a UTF-8
  JSON object, no duplicate keys, ≤ 192 KiB, `kind: "workflow"`, `description`, `steps`, `parameters`, `execution`,
  `dependencies`, `input_contract`, `output_contract`, `metadata.identity = {namespace, name, version}`.
- Export removes `metadata.package`, `metadata.replacement`, `metadata.deprecation_reason` and `metadata.owner`, and
  sets `metadata.lifecycle: "draft"` and `metadata.visibility: "private"`, as publishing does today.
- Marketplace route unchanged (`assets/submit`, `manifest` = the file's object). The server rewrites `metadata` and
  the version as today; the downloaded file differs from the uploaded one only there. Both are valid files.
- Digest: package digest only.

#### MCP settings (`mcp`)

- The v1 `oep.mcp/v1` descriptor (v1 §3.4), unchanged, as a file. `metadata` is absent offline and set by the server.
- No program travels with it. It suits a program every colleague already has (from IT) or a remote URL. A server that
  must travel **with** its program and data is an agent plugin.

#### Agent plugin (`agent_plugin`)

- Claude Code plugin layout as OEP installs and exports it (DECISIONS 2026-12-08 phase 2, 2026-12-10): optional
  `.claude-plugin/plugin.json`, `skills/`, `commands/`, `agents/`, `.mcp.json`, `hooks/` (listed, never run), `bin/`,
  data files. MCP programs and data use `${CLAUDE_PLUGIN_ROOT}`; secrets use `${user_config.KEY}` with
  `userConfig.KEY.sensitive: true`, or `${NAME}` credential variables.
- For the Marketplace, `plugin.json` is **required** with `name` (`^[a-z0-9][a-z0-9_-]{0,63}$`), `version` (SemVer)
  and `description` (1–500 characters). Offline import also accepts a plugin without it.
- Limits (OEP's reader): 512 MiB archive and expanded, 5,000 files, path 1,024, depth 32, Markdown 1 MiB each and
  64 MiB total, ratio over 200× refused above 1 MiB, no ZIP64, no symlinks, methods 0/8.
- Identity: `name` = plugin name with `_` → `-` (must then be a Slug), `version` = `plugin.json` `version`.

#### Application (`application`)

- `.oepapp` per the Application SDK (`oep.app/v1`, `manifest.json` with per-file `size` and `sha256`); `.oepplugin`
  with `oep.plugin/v1` stays accepted under the same kind and either media type. Limit 16 MiB (design note Q6).
- Identity: `name` = Application ID with `.` → `-`, `version` = manifest version.
- Naming clash: AEP's existing `applications` route lists external products (`ApplicationProjection`). It is unrelated
  and unchanged; the new asset kind `application` lives in the registry with the other asset kinds.
- No legacy `plugin` kind on the server: released OEP clients submit `application` as soon as it is advertised
  (`applicationWireKind`) and read catalog kind `application` as an Application.

## 3. Feature advertisement

`POST /v1/member/marketplace/features`, body `{}`:

```json
{
  "schema_version": "1",
  "item_types": [
    { "kind": "agent_plugin", "install": true, "submit": true, "max_artifact_bytes": 536870912,
      "media_types": ["application/vnd.oep.agent-plugin+zip"], "review": "administrator" },
    { "kind": "application", "install": true, "submit": true, "max_artifact_bytes": 16777216,
      "media_types": ["application/vnd.oep.app+zip", "application/vnd.oep.plugin+zip"], "review": "administrator" },
    { "kind": "mcp", "install": true, "submit": true, "max_artifact_bytes": 65536 },
    { "kind": "skill_package", "install": true, "submit": true, "max_artifact_bytes": 16777216,
      "media_types": ["application/vnd.oep.skill+zip"] }
  ],
  "uploads": { "max_bytes": 536870912, "chunk_bytes": 4194304, "max_open": 2,
               "quota_bytes": 1073741824, "ttl_seconds": 86400 },
  "downloads": { "stream": true }
}
```

- `schema_version` stays `"1"`: released OEP requires it and ignores unknown kinds and fields, so one answer serves
  both. Released OEP sees `application` and `mcp`; v2 OEP also sees the rest.
- `uploads` present ⇒ §4 routes exist. `downloads.stream` ⇒ §5.2–5.3 exist. Without them OEP offers only packages
  ≤ 16 MiB inline and says why for larger ones.
- `review: "administrator"` tells the UI that publication waits for an administrator (§7.1).
- Kinds and objects appear only when the server can serve them: package kinds need a durable registry and a package
  store (§7.4). A member who may not submit a kind gets `submit: false`.
- Errors: `401`; a deployment without this route answers `404 invalid_request` (AEP's unknown-route reply), which
  OEP reads as "not supported".

## 4. Upload sessions

Every `agent_plugin`, and any package over 16 MiB, goes through an upload session. Smaller `application` and
`skill_package` files may also use one (v2 OEP always does when `uploads` is advertised).

### 4.1 States

```
open ──complete──▶ verifying ──▶ ready ──submit-package──▶ submitted
  │                    │
  └──abort / expire──▶ aborted     └──▶ rejected (error code)
```

`ready` and `rejected` are set by the server alone. `submitted` and `aborted` are final; temporary data is deleted at
once (for `submitted`, after the file moved into the package store).

### 4.2 Create or resume

`POST /v1/member/uploads`

```json
{ "kind": "agent_plugin", "media_type": "application/vnd.oep.agent-plugin+zip",
  "size": 104857600, "sha256": "<64 hex>", "file_name": "synthetic-search-1.0.0.zip" }
```

- `size` from 1 to `uploads.max_bytes` and the kind's `max_artifact_bytes`. `file_name` ≤ 255 characters without
  `\ / :` or control characters; shown to the reviewer only.
- If this member already has an `open`, `verifying` or `ready` upload with the same `kind`, `size` and `sha256`, the
  server returns it with `200`. That is how OEP resumes after a restart even if it lost the `upload_id`.
- Otherwise `201`:

```json
{ "upload": { "upload_id": "up-0123456789abcdef0123456789abcdef", "state": "open", "kind": "agent_plugin",
  "media_type": "application/vnd.oep.agent-plugin+zip", "size": 104857600, "sha256": "<64 hex>",
  "chunk_bytes": 4194304, "chunk_count": 25, "received": [], "expires_at": "2026-12-12T09:00:00Z" } }
```

`upload_id` is `up-` plus 32 lowercase hex characters. `chunk_count = ceil(size / chunk_bytes)` (≤ 1,024). Every
chunk is exactly `chunk_bytes` except the last.

| Status | Code | When |
| --- | --- | --- |
| 400 | `invalid_request` | Missing, malformed or extra field |
| 403 | `kind_not_allowed` | Member may not submit this kind |
| 413 | `package_too_large` | `size` over a limit; `detail.limit` (bytes) |
| 415 | `media_type_unsupported` | Media type not listed for the kind |
| 429 | `upload_limit` | `detail.reason`: `sessions` (max open) or `bytes` (quota) |
| 507 | `storage_unavailable` | Temporary area full or unavailable |

### 4.3 Send a chunk

`PUT /v1/member/uploads/{upload_id}/chunks/{index}`, body = the raw bytes.

Headers: `Authorization: Bearer …`, `Content-Type: application/octet-stream`, `Content-Length: <exact length>`,
`X-OEP-Chunk-SHA256: <64 hex>`. No `Content-Encoding`, no `Transfer-Encoding` (AEP already refuses it).

- `index` is 0-based. The route is exempt from the 256 KiB body cap; its own cap is `chunk_bytes`.
- The server streams the body to `<upload>/<index>.part`, hashing as it writes, then renames it to `<index>.chunk`
  only when length and digest match. A half-written chunk is never counted. The member's session is checked from the
  header before the body is read.
- A chunk already stored with the same digest answers `200` without rewriting (safe retries).
- `200` → `{ "index": 3, "received": 4, "expires_at": "…" }` (`received` = chunks stored). Each stored chunk moves
  `expires_at` to now + `ttl_seconds`.

| Status | Code | When |
| --- | --- | --- |
| 400 | `chunk_size` | `Content-Length` not the expected length, or the body ended early |
| 404 | `upload_not_found` | Unknown, expired, aborted, or another member's upload |
| 409 | `upload_state` | Upload not `open` |
| 409 | `chunk_conflict` | Chunk stored with a different digest |
| 416 | `chunk_index` | Index out of range |
| 422 | `chunk_digest_mismatch` | Body differs from `X-OEP-Chunk-SHA256` (discarded; resend) |
| 507 | `storage_unavailable` | Disk full |

### 4.4 Status

`POST /v1/member/uploads/status`, `{ "upload_id": "…" }` → `200 { "upload": <upload object> }`.

- `received`: sorted stored indexes (while `open`).
- `verifying`: `"progress": { "phase": "assemble" | "inspect" | "scan", "done_bytes": n }`.
- `ready`: `"content_digest"` and `"inspection": <§7.2 summary>`.
- `rejected`: `"error": { "code": "<§7.3 code>", "detail": { … } }`.
- `404 upload_not_found`.

### 4.5 Complete

`POST /v1/member/uploads/complete`, `{ "upload_id": "…" }`.

- Missing chunks ⇒ `409 upload_incomplete`, `detail.missing` (at most 64 indexes).
- Otherwise `202 { "upload": { …, "state": "verifying" } }` at once. Assembly, hashing and inspection run on a
  bounded background worker (default 2 at a time), never under the submission lock and never inside the request, so no
  request waits on a 512 MiB check (Cloudflare's read timeout is 125 s).
- Repeating `complete` in `verifying`, `ready` or `rejected` answers `200` with the current object.
- Assembled size or SHA-256 different from the declared values ⇒ `rejected` with `package_digest_mismatch`.

### 4.6 Abort

`POST /v1/member/uploads/abort`, `{ "upload_id": "…" }` → `200 { "upload": { …, "state": "aborted" } }`. Allowed in
`open`, `verifying` (the job is cancelled) and `ready`. Temporary data is deleted at once.

### 4.7 Temporary area, cleanup, quotas, timeouts

- Location `<package store>/uploads/<upload_id>/`, on the same volume as the package store so the final move is a
  rename. Never served.
- Expiry: `open` sessions `ttl_seconds` (default 24 h) after the last stored chunk; `ready` and `rejected` 24 h after
  reaching that state. A sweep runs every 15 minutes and at start-up, deletes expired sessions and any folder under
  `uploads/` without a session row.
- Quotas: per member `max_open` (default 2) non-final sessions and `quota_bytes` (default 1 GiB) of declared sizes;
  server-wide cap on the temporary area (default 8 GiB) ⇒ `507 storage_unavailable`.
- Socket timeouts on `PUT` and `GET` package routes: 60 s without bytes, 300 s per chunk request. (AEP has no read
  timeout after the handshake today; these routes set one.)

### 4.8 Client timing and retries (normative for OEP)

- One chunk in flight. Per-chunk timeout 120 s.
- Network error, timeout, `5xx` or `422 chunk_digest_mismatch`: resend the same chunk after 1, 2, 4, 8, 16, 30, 30,
  30 s. After 8 failures pause as "network interrupted"; resume automatically when the Marketplace answers again or
  when the person presses 繼續. Before resuming call `uploads/status` and send only missing indexes.
- `401`: renew the session once (existing `freshSession`) and resend; a second `401` pauses with "sign in again".
  Uploads belong to the member, not to a session.
- After `complete`: poll `uploads/status` every 2 s for 30 s, then every 5 s, for at most 30 minutes.

## 5. Download

The member must be entitled to the asset and hold an active selection of that exact version on one of their own
Bridges (`select`/`replace` accept the new kinds with their current semantics). Bridge `/v1/sync` never delivers
`mcp`, `application`, `agent_plugin` or `skill_package` (they are "download-only" kinds), so packages never enter the
sync envelope and older AEP Hosts never receive a format they cannot read.

### 5.1 Inline download (v1, ≤ 16 MiB)

`POST /v1/member/assets/download`, `{ "asset": { "namespace", "name", "version" } }` →

```json
{ "asset": { "namespace": "synthetic", "name": "synthetic-app", "version": "1.2.0" }, "kind": "application",
  "sha256": "<64 hex>", "size": 12345, "content": "<strict base64>" }
```

- For `mcp`, `application` and `skill_package` up to 16 MiB. A larger package answers `413 artifact_too_large`
  (use §5.2).
- `404 asset_not_published` when not visible; `409 selection_missing` without an active selection.
- `content` is the stored artifact; `sha256` and `size` equal the catalog values. An audit event is recorded
  (`asset-download`, as `bi-datasets/download`).

### 5.2 Download link

`POST /v1/member/assets/download-link`, `{ "asset": AssetIdentity }` →

```json
{ "download": { "download_id": "dl-0123456789abcdef0123456789abcdef", "asset": { "namespace": "synthetic",
  "name": "synthetic-search", "version": "1.0.0" }, "kind": "agent_plugin",
  "media_type": "application/vnd.oep.agent-plugin+zip", "sha256": "<64 hex>", "size": 104857600,
  "expires_at": "2026-12-11T10:15:00Z" } }
```

- Same checks, codes and audit as §5.1, for every download-only kind.
- A link lets requests **start** for 15 minutes; a transfer in progress is not cut at expiry. To resume later OEP asks
  for a new link (the entitlement check runs again).

### 5.3 Package bytes

`GET /v1/member/assets/downloads/{download_id}` with `Authorization: Bearer …` of the same member.

- Optional `Range: bytes=<first>-` (one open-ended range; OEP sends no other form) and
  `If-Range: "sha256:<64 hex>"`.
- `200` whole package; `206` from `<first>` with `Content-Range: bytes <first>-<size-1>/<size>`; `416` with
  `Content-Range: bytes */<size>` when `<first>` ≥ size. A multi-range request may get `200` with the whole body.
- Headers on 200/206: `Content-Type: <media_type>`, `Content-Length`, `ETag: "sha256:<64 hex>"`,
  `Accept-Ranges: bytes`, `X-OEP-Package-SHA256: <64 hex>`, `Cache-Control: no-store, private`,
  `Content-Disposition: attachment; filename="<default file name>"`, plus AEP's usual security headers.
- `404 download_not_found` (unknown, expired before start, other member). Errors are JSON; success bodies are bytes.
- The bytes are the stored blob, never re-serialised or re-stamped. Cloudflare enforces no response size limit on
  uncached responses; `no-store` keeps it uncached.

### 5.4 Client rules (normative for OEP)

- Write to `<OEP data>/share-platform/downloads/<sha256>.part`, hashing while writing. Resume with `Range` from the
  partial length and `If-Range`; re-hash the existing part first.
- After the last byte, size and SHA-256 must equal the catalog entry; otherwise delete the part and report
  `share-hash-mismatch`. Only a verified file reaches the local preview and consent. Parts older than 24 h are deleted
  at start-up.
- Idle timeout 60 s per request; retries as §4.8.

## 6. Submission

### 6.1 `assets/submit-package`

`POST /v1/member/assets/submit-package`

```json
{
  "kind": "agent_plugin",
  "namespace": "synthetic",
  "name": "synthetic-search",
  "version": "1.0.0",
  "visibility": "team",
  "team": "synthetic-team",
  "note": "First release",
  "declaration": {
    "side_effects": "Starts a bundled search program. Reads the bundled index. Changes no files outside its folder.",
    "data_scope": "Search terms typed by the assistant."
  },
  "package": { "upload_id": "up-0123456789abcdef0123456789abcdef",
               "media_type": "application/vnd.oep.agent-plugin+zip", "sha256": "<64 hex>", "size": 104857600 }
}
```

- `kind`: `agent_plugin`, `application` or `skill_package`.
- `package` has either `upload_id` (v2) or `content` (strict base64, v1 inline form, ≤ 16 MiB decoded). Exactly one.
  `agent_plugin` requires `upload_id`. The inline form has its own request limit of 24 MiB (as `bi-datasets/publish`
  has its own), answering `413 artifact_too_large` above it; inline content is validated synchronously with the same
  checks as §7.3, returning their codes as `422`.
- With `upload_id` the upload must be this member's, `ready`, with equal `media_type`, `sha256` and `size`; otherwise
  `409 upload_state` or `409 upload_mismatch`. On success the upload becomes `submitted` and the file moves into the
  package store.
- `declaration` is required for `agent_plugin` and `application` and optional for `skill_package`; `side_effects`
  1–500 and `data_scope` 1–2000 characters of plain text. Released OEP clients send no declaration for `application`;
  the server then stores `"declaration": null` and the admin UI says "not provided". It lives beside the artifact and
  is never written into the package.
- `version`: for `agent_plugin` and `application` it must equal the package's version; for `skill_package` the client
  sends `"change": "patch|minor|major"` instead of `version` and the server assigns it as for Skills. The server never
  rewrites a package's own version. `name` must equal the name read from the package. Mismatch ⇒
  `422 package_invalid`, `detail.reason: "identity_mismatch"`.
- Same version pending or published in the family ⇒ `409 version_exists` with `detail.sha256` of the existing one (OEP
  tells "already submitted" from a conflict). Lower than the newest published ⇒ `409 version_not_newer`. A name of
  another kind ⇒ `409 kind_mismatch`.
- `visibility` is `private` or `team` from OEP (the model also accepts AEP's `organization` and `public`). AEP's
  meaning applies: `private` = the owner only (plus anyone added through `assets/access/update`); `team` = the owning
  group. With `visibility: "team"` the `team` field names that group and the submitter must belong to it
  (`403 publisher_not_authorized` otherwise); the asset is then owned by that group, so its members can install it.
- Reply, the `AssetSubmission` shape plus optional package fields:

```json
{ "submission": { "submission_id": "sub-0123456789abcdef", "submitter": "synthetic-member", "kind": "agent_plugin",
  "status": "pending", "identity": { "namespace": "synthetic", "name": "synthetic-search", "version": "1.0.0" },
  "submitted_at": "2026-12-11T09:30:00Z", "sha256": "<64 hex>", "content_digest": "<64 hex>", "size": 104857600,
  "visibility": "team", "owner": { "type": "team", "id": "synthetic-team" } } }
```

### 6.2 MCP descriptors on `assets/submit`

- `AssetSubmitRequest.kind` gains `mcp`, and the model gains an optional `team` (same rule as §6.1).
- The manifest is validated as an `oep.mcp/v1` descriptor (v1 §3.4, mirrored in AEP: `stdio` program a bare `.exe`
  name, no local paths in arguments, `https` remote URL, `env` names only, tool effects, text limits), plus the
  existing secret scan (`secret_detected`, 422). Version assignment and metadata rewriting work as for Workflows, so
  the published descriptor is a valid `.oepmcp.json` file.

### 6.3 Listing, withdrawal, deprecation, new versions

- `assets/submissions` lists the new kinds with the same states. Rows gain optional `size`, `content_digest` and
  `reason` (already present: the reviewer's rejection text), which OEP shows.
- `assets/submissions/withdraw`: unchanged, pending only.
- Stopping new installs of a published version uses the existing `assets/deprecate`
  (`{namespace, name, version, reason, replacement?}`, owner, owning team or administrator). Deprecated versions leave
  the catalog and new `select` calls get `409 asset_deprecated`. For download-only kinds a member who **already** has
  an active selection can still download it (to repair a PC); installed copies are never touched.
- A new version is a new submission with a higher version; approving it does not deprecate older versions.

### 6.4 Catalog entries

Ordinary `PublishedAssetPackage` records (v1 §3.2) with:

- `kind`: `agent_plugin`, `application`, `skill_package` or `mcp`.
- `metadata.package = { "artifact_ref": "blob://sha256/<64 hex>", "sha256", "size", "media_type",
  "content_digest"? }`. `size` and `media_type` are new optional fields.
- `metadata.review = { "status": "approved", "reviewed_at", "reviewer"? }`.
- Optional display hints: `metadata.declaration` and `metadata.inspection_summary` (§7.2 `summary`). OEP treats only
  what it reads from the downloaded, verified package as authoritative.
- `assets/manifest` for a package kind returns `manifest: null` plus `artifact_sha256`/`artifact_size` from the
  package record (it never loads a 512 MiB file to answer).

## 7. Review

### 7.1 Who approves

- `agent_plugin` and `application` need an administrator other than the submitter, whatever `allow_self_review` says
  (`403 self_review_refused`). `skill_package` and `mcp` follow `allow_self_review` like Skills and Workflows.
- The queue is the existing `admin/submissions/list|get|approve|reject`. `get` returns, for package kinds,
  `manifest` = the inspection report (§7.2) and `previous_manifest` = the previous version's report, so the admin UI
  can show what changed.
- New `GET /v1/member/admin/submissions/{submission_id}/package` (administrator session) returns the exact submitted
  bytes with the §5.3 headers (ranges allowed), for manual inspection.

### 7.2 Inspection report

Built once per package while `verifying` (or synchronously for inline content) and stored beside the blob
(`oep.inspection/v1`, JSON). `summary` is what members see.

```json
{
  "format": "oep.inspection/v1",
  "kind": "agent_plugin", "sha256": "<64 hex>", "content_digest": "<64 hex>", "size": 104857600,
  "manifest": { "name": "synthetic-search", "version": "1.0.0", "description": "Searches a bundled synthetic index." },
  "files": [
    { "path": "bin/synthetic-search.exe", "size": 2097152, "sha256": "<64 hex>", "executable": "pe" },
    { "path": "data/index.bin", "size": 100663296, "sha256": "<64 hex>", "executable": null }
  ],
  "mcp_servers": [ { "name": "synthetic-search", "command": "${CLAUDE_PLUGIN_ROOT}/bin/synthetic-search.exe",
                     "args": ["--stdio"], "env_names": ["SYNTHETIC_API_KEY"], "program_in_package": true } ],
  "components": { "skills": ["search-help"], "commands": [], "agents": [], "hooks": [],
                  "user_config": [ { "key": "SYNTHETIC_API_KEY", "sensitive": true } ], "permissions": [] },
  "declaration": { "side_effects": "…", "data_scope": "…" },
  "checks": { "archive": "pass", "manifest": "pass", "secrets": "pass", "forbidden_paths": "pass",
              "antivirus": "not_configured" },
  "warnings": [ { "code": "hooks_not_run", "path": "hooks/hooks.json" } ],
  "summary": { "files": 2, "bytes": 102760448, "executables": 1, "mcp_servers": 1, "hooks": 0,
               "antivirus": "not_configured", "warnings": 1 }
}
```

- `files`: every file. `executable` is `pe` (starts with `MZ`), `elf`, `macho`, `script` (starts with `#!`, or ends in
  `.bat .cmd .ps1 .psm1 .vbs .js .mjs .cjs .py .sh`), `installer` (`.msi .msix`) or `null`. The admin UI lists
  executables first, in a warning colour, with size and SHA-256, then the rest as a collapsible tree.
- `mcp_servers` comes from `.mcp.json` and `plugin.json` `mcpServers` as written; the server does not expand
  variables. `program_in_package` says whether the command resolves inside the package.
- For `application`, `files` comes from `manifest.json` and is cross-checked against the archive; `components.permissions`
  lists the manifest permissions; `mcp_servers` is empty. For `skill_package`, `components.skills` holds the Skill name.
- Warnings never block: `hooks_not_run`, `program_outside_package`, `large_file` (over 64 MiB), `declaration_missing`.

### 7.3 Automatic checks

Run while `verifying`; a failure sets the upload to `rejected` with the code (no submission is created). For inline
content the same codes come back from `submit-package` as `422`.

| Code | Check |
| --- | --- |
| `package_digest_mismatch` | Assembled size or SHA-256 differ from the declared values |
| `archive_invalid` | Not a ZIP; ZIP64; encryption; method other than 0/8; CRC mismatch; inconsistent counts or sizes; `detail.reason` |
| `archive_unsafe` | Absolute path, drive letter, `..`, backslash, NUL or control character, Windows device name, case-colliding names, symlink mode, path over 1,024 or depth over 32; `detail.path` |
| `archive_too_large` | Over the kind's file count, expanded size, per-file size, or ratio over 200× above 1 MiB |
| `manifest_invalid` | Kind's manifest missing or invalid (§2.2); `detail.reason` |
| `media_type_mismatch` | Content is another kind than declared |
| `forbidden_path` | `.git/`, `.env`, `.env.*`, `*.pem`, `*.key`, `*.pfx`, `*.p12`, `id_rsa*`, `id_ed25519*`, `.npmrc`, `.pypirc`, `credentials.json`, `.claude/settings.local.json`; `detail.path` |
| `secret_detected` | The server's secret scan (`reject_embedded_secrets` patterns) matched a UTF-8 text file ≤ 1 MiB; `detail.path` |
| `malware_detected` | Antivirus hook reported a threat; `detail.path` when known |

Antivirus hook: server settings `antivirus_command` (argument list with `{path}`, for example Microsoft Defender's
command-line scanner) and `antivirus_threat_exit_codes`. Exit 0 = `pass`; a listed code = `fail` (rejected); anything
else or a 10-minute timeout = `error` (upload still `ready`, admin sees the error). Not configured = `not_configured`,
shown to the admin in a warning colour.

### 7.4 Package store and exact bytes

- Blobs live in a package store folder (new setting `package_store_path`, default `<registry folder>/packages`), not
  in SQLite: `blobs/sha256/<2 hex>/<2 hex>/<64 hex>`, written once (temporary name, fsync, rename), read-only after.
  `artifact_ref` is `blob://sha256/<64 hex>`. v1 manifests (Skill, Workflow, MCP) stay in the `artifacts` table.
- **Approval changes only metadata for package kinds**: business approval, technical policy, reviewer and evidence go
  into the `PublishedAssetPackage` record, never into the blob. The catalog `sha256` is the blob name, equal to the
  submission `sha256`. The server re-hashes the blob at approval and refuses if it changed (`409 blob_integrity`).
- A weekly scrub re-hashes every blob and logs an audit error for a mismatch; downloads of a failed blob answer
  `409 blob_integrity`.
- Blobs referenced by no submission or package are deleted by the sweep 7 days after their last reference ended
  (rejected or withdrawn submissions).

## 8. Identity and authentication

- Every member route here uses the member session bearer, as today. Uploads and download links are bound to the member
  actor, not the session, so a renewed session continues them.
- Identity tickets (`/v1/member/tickets/identity`) are not involved: they serve third-party audiences such as the KB
  server; here the Marketplace is the audience.
- A disabled account fails at its next request (`403 actor_disabled`); its open uploads expire through the sweep and
  its links stop at the next request.
- Admin routes use the existing `platform_admin` check (`403 not_administrator`).

## 9. Error summary for the client

| HTTP | Codes | OEP behaviour |
| --- | --- | --- |
| 401 | `authentication_failed`, `session_expired` | Renew once, then "sign in again" |
| 403 | `kind_not_allowed`, `publisher_not_authorized`, `self_review_refused`, `actor_disabled` | Plain refusal naming the reason |
| 404 | `upload_not_found`, `download_not_found`, `asset_not_published` | Upload: resume by digest (§4.2) or start again. Download: new link or refresh catalog |
| 409 | `upload_state`, `upload_incomplete`, `chunk_conflict`, `upload_mismatch`, `version_exists`, `version_not_newer`, `kind_mismatch`, `selection_missing`, `asset_deprecated`, `blob_integrity` | The recovery in §4–§6, else plain refusal |
| 413 | `package_too_large`, `artifact_too_large` | Refuse before upload when the size is known; name the limit |
| 415 | `media_type_unsupported` | "This Marketplace does not accept this kind yet" |
| 416 | `chunk_index`, range | Restart the session or the download from 0 |
| 422 | `chunk_digest_mismatch` | Resend the chunk |
| 422 | `package_invalid`, `secret_detected`, §7.3 codes | Refusal with the plain-language reason |
| 429 | `upload_limit` | "Finish or cancel another upload first" |
| 507 | `storage_unavailable` | "The Marketplace is out of space; try later or contact the administrator" |
| 5xx / lost connection | — | Retry per §4.8; after `submit-package`, "result unknown" and reconcile through `assets/submissions` |

## 10. Limits

| Item | Value |
| --- | --- |
| Agent plugin | 512 MiB (536,870,912 bytes) |
| Application, Skill package | 16 MiB |
| MCP descriptor / Workflow manifest | 64 KiB / 192 KiB |
| Chunk | 4 MiB (server may advertise 1–32 MiB; OEP accepts that range) |
| Chunks per upload | ≤ 1,024 |
| Open uploads / bytes per member | 2 / 1 GiB |
| Temporary area (server) | 8 GiB |
| Upload session lifetime | 24 h after last chunk; 24 h after ready or rejected |
| Download link start window | 15 min |
| Inline `submit-package` request / inline `assets/download` content | 24 MiB / 16 MiB decoded |

Why 4 MiB: the production Marketplace is reached directly over LAN TLS, but OEP also runs behind Cloudflare elsewhere
(DECISIONS 2026-12-05), so the design fits Cloudflare's limits: request bodies 100 MB on Free/Pro plans, proxy write
timeout 30 s, read timeout 125 s. A 4 MiB chunk is far below the body limit and crosses a 2 Mbit/s uplink in about
17 s; a failure costs at most 4 MiB.

## 11. Compatibility

| Server ↓ / OEP → | Released OEP (v1 client) | OEP with v2 |
| --- | --- | --- |
| Today's AEP (no features route) | Application/MCP hidden with note | All package buttons hidden with note; Skill/Workflow/KB unchanged |
| v2 AEP | Sees `application` and `mcp`: inline Application ≤ 16 MiB (no declaration), MCP descriptors, inline download | Everything here |

- Released OEP sends `team`; the v2 request models accept it.
- Released OEP treats `400`/`422` on submit routes as a refusal and `409`/`413` as "refused", so the new codes degrade
  to plain refusals there.
