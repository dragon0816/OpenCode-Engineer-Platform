# Marketplace contract for plugins and MCP servers

2026-11-27 · Client implemented in OEP 1.0.14 · Server changes pending in the Share Platform (AEP Shared Capability Marketplace)

> **2026-12-11:** the server part is superseded by [MARKETPLACE_PACKAGES_V2_CONTRACT.md](MARKETPLACE_PACKAGES_V2_CONTRACT.md),
> which restates these routes as a complete server specification and adds agent plugins, Skill packages, resumable
> uploads and streamed downloads. AEP at `6411d20b` implements none of the routes below. This document remains the record
> of the OEP client's v1 behaviour.

## 給擁有者的摘要

- OEP 現在可以把外掛（`.oepplugin`）和 MCP 設定送到市集審核，也可以從市集安裝。流程和知識庫一樣：送出 → 待審 → 核准、退回或撤回。
- 市集核准不等於本機同意。從市集安裝外掛時，OEP 會出現和本機安裝一樣的同意畫面：核對檔案雜湊、列出權限（以及外掛有宣告時的收件與事件設定）。畫面會另外顯示發布者和「市集已審核」。
- MCP 設定只送「怎麼啟動、需要哪些密鑰名稱、提供哪些工具、會做什麼事」，**不送密鑰的值**。安裝時 OEP 會請您選擇本機程式並輸入密鑰，密鑰存在 Windows 認證管理員。新安裝的 MCP 預設停用，本機程式還要在「能力 → MCP」按「信任」後才能使用。
- 目前的市集還不支援這兩種項目。OEP 會先詢問市集支援哪些項目，不支援時把相關按鈕停用並以白話說明；知識庫、Skill、Workflow 照常運作。
- 市集端需要新增的功能列在第 3 節。實機測試由技術負責人在整合後用測試帳號執行，清單在第 6 節。

## 1. Scope and evidence

- This contract extends the Share Platform contract described in [PHASE3F_SHARE_PLATFORM_DESIGN.md](PHASE3F_SHARE_PLATFORM_DESIGN.md) §2 and the knowledge publishing contract in [KB_EXPORT_SHARE.md](KB_EXPORT_SHARE.md). Route names below are relative to the Member Portal origin unless they start with the Bridge listener.
- The current server (AEP 861d0c0, as recorded in the 3F design) has no plugin or MCP item type, no package upload route for members, and no feature advertisement. `assets/submit` accepts Skill and Workflow manifests only. Member `select` accepts installable add-ons only. Bridge `sync` delivers `skill`, `workflow`, `knowledge` and `agent`.
- The OEP client in this repository implements every client-side requirement below against a synthetic HTTPS marketplace (`tests/e2e/share-platform-items.test.ts`). Nothing in this document was verified against the real deployment.

## 2. What the client needs

| Need | Current server | Required change |
| --- | --- | --- |
| Know whether plugin or MCP items are supported | Not available | `POST /v1/member/marketplace/features` (§3.1). A 404 means "not supported". |
| List plugin and MCP items | Catalog entries carry any `kind`, but none are produced for these kinds | Catalog and `assets/manifest` return `kind: "plugin"` and `kind: "mcp"` packages (§3.2). |
| Select an item for this device | `select`, `replace` and `revoke` accept installable add-ons only | Accept `plugin` and `mcp` in the same routes, with the same semantics. |
| Download the exact artifact | Bridge `sync` (16 MiB response) | `POST /v1/member/assets/download` (§3.3). Bridge `sync` keeps excluding these kinds. |
| Submit an MCP descriptor | `assets/submit` accepts Skill and Workflow | `assets/submit` accepts `kind: "mcp"` with an `oep.mcp/v1` descriptor (§3.4). |
| Submit a plugin package | No member package upload | `POST /v1/member/assets/submit-package` (§3.5). |
| Track review | `assets/submissions` and `withdraw` for Skill, Workflow and BI | Same routes and states for `plugin` and `mcp`. |

Review states do not change: `pending`, `approved`, `rejected`, `withdrawn`. Admin review (`admin/submissions/*`) handles the new kinds with the same queue. Self-approval stays a deployment setting; acceptance uses a second reviewer.

## 3. Server contract

All routes are JSON `POST` with `Authorization: Bearer <member session>`. Errors use the existing `{code}` body. The client treats any other 4xx as "the marketplace refused" and shows the plain-language message; it never parses free text.

### 3.1 Feature advertisement

`POST /v1/member/marketplace/features` with body `{}` returns:

```json
{
  "schema_version": "1",
  "item_types": [
    { "kind": "plugin", "install": true, "submit": true, "max_artifact_bytes": 16777216 },
    { "kind": "mcp", "install": true, "submit": true }
  ]
}
```

- `install` means catalog entries of that kind can be selected and downloaded. `submit` means the member may submit that kind.
- Unknown kinds and unknown fields are ignored. A missing kind is unsupported. `max_artifact_bytes` is optional; the client also enforces its own limits (16 MiB per plugin, 64 KiB per MCP descriptor).
- A 404 means the deployment predates this contract. The client then hides plugin and MCP install and publish options with a note, and keeps every other flow.
- The answer can differ per member (for example, only some groups may submit). The client asks again after each catalog refresh and before each submission.

### 3.2 Catalog entries

Plugin and MCP entries are ordinary `PublishedAssetPackage` records:

- `kind` is `plugin` or `mcp`. `metadata.lifecycle` is `published`. `metadata.package` has `artifact_ref` and `sha256` of the exact artifact bytes.
- `metadata.identity` is `namespace/name@version`. For a plugin, `name` is the plugin ID with dots replaced by hyphens (`oep.synthetic` → `oep-synthetic`) and `version` equals the package manifest version.
- `metadata.owner.id` is the publishing member. OEP shows it as the publisher next to the publisher name declared inside the package.
- Optional `metadata.review = { "status": "approved", "reviewed_at": "<ISO 8601>" }`. Published entries are approved by definition; the field lets the UI show the review date.
- Optional `metadata.technical_policy.required_permissions` and `risk` keep their current meaning. They are display hints only: OEP shows the permissions it reads from the downloaded package, after the digest check.

### 3.3 Download

`POST /v1/member/assets/download` with `{ "asset": AssetIdentity }` returns:

```json
{ "asset": { "namespace": "…", "name": "…", "version": "…" }, "kind": "plugin", "sha256": "…", "size": 12345, "content": "<strict base64>" }
```

- The member must currently be entitled to the asset and must hold an active selection of that exact version on one of their own Bridges. Otherwise return 404 (not visible) or 409 (`selection_missing`).
- `content` is the exact published artifact. The server must not re-serialize or re-stamp it at download time. `sha256` and `size` must equal the catalog values.
- Response size: up to 22 MiB of base64 for a 16 MiB plugin. The client reads at most 28 MiB.
- Record a platform audit event for each download, as `bi-datasets/download` does.
- Bridge `/v1/sync` must keep excluding `plugin` and `mcp`, so a selected plugin never inflates the sync envelope.

### 3.4 MCP descriptor and submission

An MCP descriptor is UTF-8 JSON, at most 64 KiB, with no duplicate keys:

```json
{
  "format": "oep.mcp/v1",
  "name": "Synthetic search",
  "description": "Searches a synthetic index.",
  "transport": "stdio",
  "command": { "program": "synthetic-mcp.exe", "args": ["--stdio"] },
  "env": [ { "name": "SYNTHETIC_API_KEY", "description": "Key issued by the index owner" } ],
  "tools": [ { "name": "search", "description": "Search the index", "effect": "read" } ],
  "side_effects": "Reads the index over the network. Does not change local files.",
  "data_scope": "Search terms typed by the assistant.",
  "timeouts": { "startup": 10000, "catalog": 10000, "execution": 60000 },
  "metadata": { "identity": {}, "owner": {}, "lifecycle": "draft", "visibility": "private" }
}
```

- `transport` is `stdio` or `remote`.
  - `stdio`: `command.program` is a bare Windows file name ending in `.exe`, with no folder. `command.args` holds at most 50 strings, none of which may contain an absolute path, a drive letter or a UNC path. OEP never downloads or runs an executable from the marketplace: the person installing it picks the program already present on their computer.
  - `remote`: `url` is an `https` URL with no user info, query or fragment. `env` then lists secret HTTP header names.
- `env` lists names only. A descriptor with any `value`, `default` or `secret` field, or any credential-looking text, must be rejected (`secret_detected`). OEP checks the same before sending.
- `tools[].effect` is `read` (only reads), `write` (changes data) or `send` (sends data or messages elsewhere). `side_effects` and `data_scope` are plain-language text of at most 500 and 2000 characters.
- Submission uses the existing route: `POST /v1/member/assets/submit` with `{ "kind": "mcp", "change": "patch|minor|major", "visibility": "private|team", "team"?: string, "note"?: string, "manifest": <descriptor> }` → `{ "submission": { submission_id, submitter, kind: "mcp", status: "pending", identity, submitted_at, sha256 } }`. Version assignment, ownership checks, metadata rewriting and the 192 KiB manifest limit work as for Skill and Workflow. `assets/next-version` works for `mcp` names.

### 3.5 Plugin package submission

`POST /v1/member/assets/submit-package` with:

```json
{
  "kind": "plugin",
  "namespace": "synthetic",
  "name": "oep-synthetic",
  "version": "1.2.0",
  "visibility": "private",
  "team": "synthetic-team",
  "note": "First release",
  "package": { "media_type": "application/vnd.oep.plugin+zip", "sha256": "…", "size": 12345, "content": "<strict base64>" }
}
```

returns `{ "submission": { …same shape as assets/submit…, "kind": "plugin", "sha256": "<package sha256>" } }`.

- The route needs its own request limit (24 MiB), like `bi-datasets/publish`.
- Validate: strict base64, size and SHA-256 match; the ZIP has `manifest.json` with `format: "oep.plugin/v1"`, an ID matching `name` (dots → hyphens) and a version equal to `version`; every manifest file entry matches its size and SHA-256; the server's secret scan passes. Return 422 `package_invalid` or `secret_detected` otherwise.
- The identity version is the package version. The server must not reassign it. If that version is already published or pending, return 409 `version_exists`.
- **Approval publishes the exact submitted bytes.** Review metadata lives beside the artifact, never inside it. This keeps the catalog digest equal to the package digest, which OEP's install consent binds to.
- `visibility` is `private` (publisher and reviewers only) or `team` (requires `team`). OEP does not offer `organization` or `public`.

### 3.6 Error codes the client distinguishes

| HTTP | Meaning in OEP |
| --- | --- |
| 401 | Sign-in required; renew once, then ask the person to sign in. |
| 403 | No permission for this item type or namespace. |
| 404 on `marketplace/features` | Contract not available: hide plugin and MCP options. |
| 404 / 409 / 413 elsewhere | Marketplace refused (not visible, version exists, selection missing, too large). |
| 400 / 422 on submission routes | Marketplace refused the content (invalid package, secret detected). |
| 5xx or lost connection after a submission | Result unknown: OEP keeps a journal and reconciles against `assets/submissions` before allowing a resend. |

## 4. OEP client behavior

### 4.1 Feature detection

- Each catalog refresh and each publishing list call asks `marketplace/features`. The result is cached with the catalog for offline display.
- If plugin or MCP is not advertised, the catalog shows those entries as "not supported by this marketplace", the publish source list omits them, and a plain-language note explains why. Knowledge base, Skill and Workflow flows are unchanged.

### 4.2 Installing a plugin

1. The person presses Install. OEP refreshes the catalog and checks that the digest, kind and listed permissions are unchanged.
2. OEP selects the exact version (or `replace`s the previous one) and calls `assets/download`.
3. OEP checks the strict base64, size and SHA-256 against the catalog entry, then passes the bytes to the **existing plugin preview** (`PluginRegistry.preview`). That verifies the ZIP, manifest, file digests and compatibility, and returns the same consent preview a local file produces.
4. The consent dialog is the local install dialog: plugin name, version, current version, permissions (new permissions highlighted), compatibility override, and the intake rules and event list when the package declares them. A marketplace section adds the marketplace publisher, the publisher declared in the package, the review status and date, and the artifact SHA-256.
5. Confirming calls `/api/capabilities/share/install-plugin`, which calls `PluginRegistry.install` with the same token, consent and compatibility flags. The registry installs only the bytes that produced the preview. OEP records a marketplace receipt only after the registry reports the same plugin ID, version and digest.
6. A receipt counts as installed only while the Plugins registry still holds that plugin at that digest. Uninstalling in the Plugins tab therefore also removes the marketplace "installed" state.

### 4.3 Installing an MCP server

1. Install selects the version, downloads the descriptor and checks size and SHA-256.
2. OEP validates the descriptor (§3.4) and shows the transport, command or URL, required secret names, tools with effects, side effects and data scope, plus the publisher and review status.
3. For `stdio`, the person picks the local program (its file name must equal `command.program`) and a working folder. The person confirms that the program will run on this computer.
4. OEP creates the MCP server through the same validators as the MCP settings form. It is saved **disabled**. A `stdio` server is untrusted until the person presses Trust in Capabilities → MCP, which records the program fingerprint.
5. OEP asks for each secret in password fields and stores each one through the existing MCP credential action (Windows Credential Manager). Secret values never pass through the marketplace module, the catalog cache, logs or the descriptor.

### 4.4 Publishing

- Plugin sources: an installed plugin (its stored package bytes, re-verified) or a packed `.oepplugin` file chosen in the publish form. The preview lists ID, version, publisher, permissions, file count, size and SHA-256. Text files in the package are scanned for credentials and marketplace session values before submission.
- MCP sources: a configured MCP server. OEP builds the descriptor from its saved definition: program file name only (never the folder), arguments (rejected if they contain local paths or credential-looking text), secret names only, plus tools, effects, side effects and data scope entered in the form. Plain headers and OAuth settings are not published.
- Both kinds use the knowledge-base publishing pattern: preview, digest-bound confirmation, redistribution-rights confirmation, a durable journal, "result unknown" reconciliation, withdrawal of pending submissions, and the review list with `pending`, `approved`, `rejected` and `withdrawn`.

## 5. Security notes

- Marketplace approval never grants local execution. Plugin consent, MCP trust, MCP enablement and assistant grants remain local decisions.
- OEP never follows URLs in catalog data and never downloads executables for MCP servers.
- The publisher shown in the package is self-declared. The marketplace owner ID is the authenticated account that submitted it. OEP shows both.
- The package digest is unkeyed SHA-256. Signature support stays reserved (`manifest.sig`), as in the plugin design.

## 6. Live test checklist (tech lead, test account, after integration)

Use only synthetic items in a test namespace and a second reviewer account.

1. Before the server change: connect and sign in. Confirm Catalog and Publish show the "not supported by this marketplace" note for plugins and MCP, and that a Skill install and a knowledge-base install still work.
2. After the server change: confirm `marketplace/features` lists both kinds and the note disappears.
3. Publish a synthetic plugin from a packed `.oepplugin` with Private visibility. Confirm it shows as pending in OEP and in the Portal review queue.
4. Reject it from the reviewer account. Confirm OEP shows Rejected. Submit again, withdraw it, confirm Withdrawn.
5. Submit again and approve. Confirm the catalog entry's SHA-256 equals the local package SHA-256.
6. On a second OEP profile, install it. Confirm the local consent dialog shows the permissions, the marketplace publisher and the review status, and that cancelling installs nothing. Install, then confirm the Plugins tab lists it and the Marketplace card shows Installed.
7. Uninstall it in the Plugins tab. Confirm the Marketplace card returns to Install.
8. Publish an MCP descriptor from a synthetic `stdio` server with one secret name. Inspect the submitted manifest in the Portal: no secret values, no local folders.
9. Approve it, install it on the second profile, pick a local program, enter a dummy secret. Confirm the server is disabled and untrusted in Capabilities → MCP and that the secret is not in any OEP file.
10. Try to submit a plugin version that already exists: expect a refusal, no duplicate.
11. Interrupt the network during a plugin submission: expect "result unknown", then reconcile.
12. Clean up: withdraw or deprecate test items, revoke selections, sign out, delete the test profiles.

## 7. Offline files (2026-12-11)

Owner rule: a file exported or imported offline is the same package the Marketplace uploads and serves. The formats,
default file names, media types, digests and reproducibility rules are in
`MARKETPLACE_PACKAGES_V2_CONTRACT.md` §2 (branch `t3/marketplace-package-uploads`) and in code in
`apps/adapter/src/share-platform/package-formats.ts`:

- Skill `<name>.zip` (`skill_package`), Workflow `<name>-<version>.oepflow.json`, MCP `<name>.oepmcp.json` (the §3.4
  descriptor without `metadata`), agent plugin `<name>-<version>.zip`, Application `<id>-<version>.oepapp`
  (`.oepplugin` for `oep.plugin/v1`).
- Import decides the kind from the content and goes through each kind's local path: Skill install, unapproved Workflow
  draft, the §4 MCP consent dialog with the descriptor marked as a file (disabled, untrusted, secrets entered in the
  dialog), the Application preview and consent, the agent plugin ZIP install.
- Routes: `POST /api/capabilities/files/{skill,workflow,mcp,application}/export`, `POST /api/capabilities/files/mcp/preview`
  and `/install`; Skill and Workflow imports use `skills/file` and `workflows/import`; agent plugins use their own
  export on `t3/stream-large-mcp-plugin-export`.
