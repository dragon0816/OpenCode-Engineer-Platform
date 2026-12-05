# OEP Knowledge Server

The server runs on Windows with Node 24 x64 and Git for Windows. It supervises a pinned Gitea process, provides discovery and branch APIs, and serves authenticated Git smart HTTP and push notifications for managed repositories. It uses one private Gitea organization and one members team. All members can initialize, clone, fetch, push and create branches. The operator enrolls and revokes members on the server PC.

## Install and configure locally

Use a dedicated Windows service account and a short private NTFS directory outside the OEP desktop, the source checkout and all public shares. Give the account **Modify** access to the data root and **Read & execute** access to the server source, Node, Git and any external TLS files. Restrict log, credential and backup access to the service account and designated operators. Grant administrators recovery access. Put Git for Windows on the service account's PATH.

From this repository, install its workspace dependencies with `npm ci`. Commands below use the workspace's local `kb-server` executable. You can substitute `node apps/kb-server/src/main.ts` for `npm exec -- kb-server`.

| Setting | Default and purpose |
| --- | --- |
| `OEP_KB_ROOT` | Required absolute or working-directory-relative data root. Use an absolute path for services. |
| `OEP_KB_GITEA` | `<root>\bin\gitea.exe`. Override with an absolute path if the binary is provisioned separately. |
| `OEP_KB_LAN_HOST`, `OEP_KB_LAN_PORT` | `127.0.0.1`, `3180`. Set the server's specific LAN IPv4 address to accept LAN clients. |
| `OEP_KB_LAN_ORIGIN` | HTTPS URL used to build LAN Git clone URLs. Defaults to the listener address and port. Choose a hostname covered by the TLS certificate when using LAN DNS. |
| `OEP_KB_GITEA_PORT` | `3181`, loopback Gitea SQLite backend and Git engine. |
| `OEP_KB_INTERNAL_PORT` | `3182`, loopback operator control and HMAC-verified webhook receiver. |
| `OEP_KB_TUNNEL_PORT`, `OEP_KB_TUNNEL_ORIGIN` | Optional `cloudflared` loopback HTTP listener and separate public HTTPS origin. Suggested port `3183`. |
| `OEP_KB_TLS_CERT`, `OEP_KB_TLS_KEY` | Both PEM paths, or leave both unset to generate `<root>\tls\certificate.pem` and `private.key` on first start. |
| `OEP_KB_INSECURE_LOOPBACK` | Set to `1` only for local HTTP testing with the default loopback bind. |

Run `npm exec -- kb-server download` to fetch and SHA-256 verify Gitea. The server verifies the binary again before starting it. The pinned Windows AMD64 release is **28.4.0**, MIT, SHA-256 `f67cfc9179dbcf43d730622df5006ee2fa64f626422c734cea89af50f7ad7cc3`. [Upstream asset](https://dl.gitea.com/gitea/28.4.0/) · [Source and license](https://github.com/go-gitea/gitea/blob/v28.4.0/LICENSE)

Run `npm exec -- kb-server serve` from a terminal for the first launch, then check `GET /v1/info` on the configured origin. The server creates its SQLite state and Gitea config, generates bootstrap credentials, and starts the private forge. It restarts Gitea after a process crash with backoff. `npm exec -- kb-server stop` drains the HTTP server and asks Gitea to shut down. The Gitea log is at `<root>\g\forge.log`. Keep it private.

For self-signed LAN TLS, distribute **only** `certificate.pem` through a trusted internal channel. Verify its SHA-256 fingerprint with the operator before importing it into the Windows current-user **Trusted Root Certification Authorities** store. Git for Windows can use the Windows store with `git config --global http.sslBackend schannel`. For Node clients using a separate trust store, set `NODE_EXTRA_CA_CERTS` to the verified public certificate before launching Node. The DNS name or address in the URL must match the certificate. Restart the KB server after replacing the LAN certificate.

### Enroll members

```powershell
npm exec -- kb-server member add editor-one
npm exec -- kb-server member list
npm exec -- kb-server member revoke editor-one
```

The first command displays a token once. The operator delivers it to the named user through a private channel. Tokens last 90 days. An expired or revoked member can receive a fresh token using `member add`. Revocation closes their streams and blocks their bearer and Git credentials on both routes. Existing client clones remain on the client. Credentials are never included in a clone URL or accepted from a URL query.

For Git, enable Git Credential Manager for Windows if Git for Windows did not already configure it. Use `git config --global credential.helper manager` and `git config --global credential.credentialStore wincredman`, then clone using the returned URL. Supply the assigned member name and its token when Git asks for a password. Save the token only through Git Credential Manager. Git commits retain the author's local name. The push audit uses the authenticated member who actually pushed. [Git Credential Manager credentials stores](https://github.com/git-ecosystem/git-credential-manager/blob/release/docs/credstores.md)

## Inside and outside access

The same token works against two origins. LAN clients use the configured LAN URL and its certificate. Off-LAN clients use a dedicated HTTPS hostname on a named Cloudflare Tunnel. The tunnel opens an outbound connection and sends traffic only to the KB service's loopback HTTP listener. The public installer share keeps its own hostname, ingress and origin. Do not add its hostname, catch-all rule, or directories to the KB tunnel. Leave the Gitea and operator ports on loopback.

On the dedicated loopback tunnel listener, the server checks the external host and HTTPS protocol, and takes the connection address from Cloudflare's `CF-Connecting-IP` when present and valid. It ignores `X-Forwarded-For` and `X-Forwarded-Host` for audit and routing. The LAN listener uses the socket address and configured LAN origin. The machine and its local processes are inside the trust boundary. Cloudflare's headers supply network metadata. OEP authenticates every member operation with its own token on both routes. [Cloudflare origin request headers](https://developers.cloudflare.com/fundamentals/reference/http-headers/)

The service limits a Git push HTTP body to **95,000,000 bytes** on both routes. Cloudflare's Free plan limit is **100 MB per request** and a zone can lower it. Keep the zone limit at least as high as the service limit. If Gitea's origin receives an oversized push, it returns `413` before accepting any refs. Split large histories into smaller sequential pushes or remove oversized objects before retrying. Git object inspection also enforces a 64 MiB per-object limit, 256 MiB expanded data and 50,000 new objects per push. LFS is disabled. The tunnel must pass Git smart HTTP POSTs and SSE directly. Set a cache bypass rule on the dedicated hostname and avoid response buffering or rewriting. SSE sends a comment every 20 seconds and supports durable reconnect. [Cloudflare maximum upload request size](https://developers.cloudflare.com/support/troubleshooting/http-status-codes/4xx-client-error/error-413/) · [Cloudflare real-time streaming](https://developers.cloudflare.com/network/http2/)

### Named Cloudflare Tunnel

After the owner approves the host, dedicated hostname, and service registration, place an upstream copy of `cloudflared.exe` in its own protected tools directory. Sign into the owner's Cloudflare account and select the zone for the KB hostname. Create a separate tunnel and route its DNS.

```powershell
.\cloudflared.exe tunnel login
.\cloudflared.exe tunnel create oep-knowledge
$TunnelId = '<UUID printed by tunnel create>'
$KbHost = '<dedicated KB hostname in the approved zone>'
.\cloudflared.exe tunnel route dns $TunnelId $KbHost
$env:OEP_KB_TUNNEL_PORT = '3183'
$env:OEP_KB_TUNNEL_ORIGIN = "https://$KbHost"
$TunnelCredential = Join-Path $env:USERPROFILE ".cloudflared\$TunnelId.json"
npm exec -- kb-server tunnel config $TunnelId $TunnelCredential |
    Set-Content -Encoding utf8 kb-tunnel.yml
.\cloudflared.exe tunnel --config kb-tunnel.yml ingress validate
.\cloudflared.exe tunnel --config kb-tunnel.yml run $TunnelId
```

Check `GET /v1/info`, a small Git push, and SSE catch-up from off-LAN with a dedicated test member. After owner approval to install the tunnel service, stop the foreground tunnel. Use an elevated PowerShell window and write the config and tunnel-specific credential to the Windows service profile. Keep the account-wide login certificate in the owner's profile.

```powershell
$ProfileDir = Join-Path $env:windir 'System32\config\systemprofile\.cloudflared'
New-Item -ItemType Directory -Force $ProfileDir
$ServiceCredential = Join-Path $ProfileDir "$TunnelId.json"
Copy-Item -LiteralPath $TunnelCredential -Destination $ServiceCredential
npm exec -- kb-server tunnel config $TunnelId $ServiceCredential |
    Set-Content -Encoding utf8 (Join-Path $ProfileDir 'config.yml')
.\cloudflared.exe service install
Start-Service cloudflared
Get-Service cloudflared
```

The generated YAML contains one hostname and a fallback `404`. The KB server process must also have `OEP_KB_TUNNEL_PORT` and `OEP_KB_TUNNEL_ORIGIN` configured. If `Get-Service cloudflared` reports an existing service, use a separate wrapper for the KB tunnel. Keep the KB config and tunnel credential in the protected KB tools directory. Copy WinSW alongside them as `OepKnowledgeTunnel.exe` and save `OepKnowledgeTunnel.xml` there with this template. Substitute the absolute paths and actual UUID.

```xml
<service>
  <id>OepKnowledgeTunnel</id>
  <name>OEP Knowledge Tunnel</name>
  <executable>C:\OepKnowledge\tunnel\cloudflared.exe</executable>
  <arguments>tunnel --config "C:\OepKnowledge\tunnel\kb-tunnel.yml" run TUNNEL-UUID</arguments>
  <startmode>Automatic</startmode>
  <onfailure action="restart" delay="10 sec"/>
</service>
```

From elevated PowerShell, run `.\OepKnowledgeTunnel.exe install`. In **Services → OEP Knowledge Tunnel → Log On**, select the dedicated connector account with access to that config and credential, then run `.\OepKnowledgeTunnel.exe start`. The installer share config and credentials belong to its existing service. [Create a locally managed tunnel](https://developers.cloudflare.com/tunnel/features/locally-managed-tunnels/create-local-tunnel/) · [Cloudflare Windows service](https://developers.cloudflare.com/tunnel/features/locally-managed-tunnels/as-a-service/windows/) · [WinSW service wrapper](https://github.com/winsw/winsw)

### Temporary Quick Tunnel

Set `OEP_KB_TUNNEL_PORT=3183` and `OEP_KB_QUICK_TUNNEL=1` with the named origin unset. Start the KB server, run `npm exec -- kb-server tunnel quick`, and run the printed `cloudflared` command from the binary's directory. The displayed hostname changes on restart. Quick Tunnel supports temporary Git and REST checks with synthetic data. Cloudflare Quick Tunnels do not carry SSE. Use a named tunnel to validate live delivery. [Quick Tunnel limits](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/)

## API v1

Use `Authorization: Bearer <member-token>` for metadata and streams. Git uses HTTP Basic with the member name and the same token. Use the clone URL returned by the API for the origin that client contacted. Operator endpoints are accessible only through the local CLI and its protected credential.

| Method and route | Response or request contract |
| --- | --- |
| `GET /v1/info` | Public discovery. Returns `serviceId`, `version`, `giteaVersion` and `features`. |
| `GET /v1/me` | Authenticated member ID, username and expiry. |
| `POST /v1/kbs` | Initialize with JSON `{name, kind?, kbId?}`. `kind` is `document` (default) or `bi`. Supply a UUID `kbId` to keep an existing logical identity. Use `Idempotency-Key` for safe retries. The same member and key with different data get `409`. |
| `GET /v1/kbs`, `GET /v1/kbs/:id` | List or read repository IDs, manifest KB IDs, name, kind, default branch and clone instructions. |
| `GET /v1/kbs/:id/branches` | Authoritative branch names and commit OIDs. |
| `POST /v1/kbs/:id/branches` | JSON `{name, from?}`. Source defaults to `main`. Use a branch name, `refs/heads/…` or a reachable commit OID. Repeat with the same target OID to get the same result. An occupied name with a different head gets `409`. |
| `GET /v1/events?kb=<id>&branch=<name>&after=<cursor>` | SSE for one managed repository and branch. `Last-Event-ID` takes precedence over `after`. |
| `/git/:id.git` | Git smart HTTP discovery, upload-pack and receive-pack. Update branches with native Git. |

The initial `main` tree has a canonical UTF-8 `manifest.json` and a hashed `schemas/default.json` entry. The manifest has format `oep-kb-source/1`, stable `kbId`, `kind`, schema metadata, `edition: null` and a file inventory. Records later populate the proposal's `cards/`, `sources/`, `evidence/`, `relationships/` and `meta/` directories. Git creates directories when they contain records. The initial tree is an authoring source with no published edition.

SSE emits `ready`, `push` and `reset`. Each push carries `kb`, `branch`, `oldOid`, `newOid`, `pusher` and UTC server receipt `time`. A zero OID marks branch creation or deletion. The cursor is an opaque epoch and sequence. Keep it separately from the last imported OID. Delivery order is receiver order. Retry duplicates with the same Gitea delivery ID are ignored. An old event or a missing delivery cannot determine the current head. Open the stream and compare the authoritative ref on `ready`, on every matching event, after `reset`, and periodically while connected. Buffer events during the initial check. If a head moved backwards, diverged, or no longer exists, keep the last valid installed edition and report the condition. See the [managed subscription proposal](PROPOSAL_KNOWLEDGE_SOURCES.md#managed-live-subscription).

Replay covers the most recent 10,000 sequence positions. An expired or foreign cursor returns `reset` with a fresh cursor. A new stream starts with `ready`. A client must still read the current branch head. Generic Git, OneDrive and file snapshots have no live updates through this service. Legacy Git subscription freezing and OneDrive snapshot import are desktop migration work.

## Operations and security

- Gitea listens on loopback with registrations, SSH, user-defined Git hooks, packages, Actions and LFS disabled. The facade serves only the managed Git and KB routes. Gitea's webhook posts to loopback with a shared HMAC secret. Protect the machine, service account and data directory as the administrative boundary.
- The pre-receive hook scans newly reachable commits, trees and blobs, including intermediate revisions, using the portable knowledge checks and repository credential patterns. It rejects a suspected credential without echoing content. Compressed or encrypted application documents need separate review before adding them. The service accepts branch refs including force updates and relies on subscribers to validate the candidate edition. Client local Git author attribution is distinct from the authenticated pusher.
- Metadata is limited to 60 requests per minute per token, shared between ingress routes, and a 64 KiB request body. Git permits 120 requests per minute and two concurrent transfers per token, with eight transfers total. Repeated invalid authentication is limited per source. Push transport audit records the authenticated member, KB, source address, route and HTTP status. Push delivery audit records accepted ref changes and pusher. An HTTP `200` Git transport result can contain a Git-level rejection. Audit databases contain metadata only. Restrict access and monitor growth.
- Before backup, stop the KB server and wait for it to exit. Run `npm exec -- kb-server backup <new-backup-directory>`. It copies the repositories, both SQLite databases, forge data, generated configuration, credentials and default TLS material. Protect and encrypt an off-host copy. Keep external TLS keys and the Cloudflare tunnel credential in their respective independent backups. Pilot retention is 14 daily and four weekly copies.
- To restore, set `OEP_KB_ROOT` to a new directory, then run `npm exec -- kb-server restore <backup-directory>`. Run `npm exec -- kb-server download` to place the verified binary under the restored root if using the default location. Verify the restored repositories with `git fsck`, inspect the branch heads, and compare a sample edition digest before exposing the restored server. Check any member revocations made after the backup. Restore preserves service, repository and KB IDs and rotates the replay epoch so clients compare refs again. Keep the old root available until recovery has been confirmed.
- After owner approval, run `npm exec -- kb-server install-service` with the intended environment. Save the printed XML as `OepKnowledge.xml` next to the upstream WinSW executable named `OepKnowledge.exe`. Use elevated PowerShell to run `.\OepKnowledge.exe install`. In **Services → OEP Knowledge Server → Log On**, select the dedicated Windows account. Start with `.\OepKnowledge.exe start` and verify TLS, Git and SSE. The CLI prints these instructions without changing Windows service settings. Permit inbound traffic only to the LAN HTTPS port from the approved subnet and only after owner approval. The Cloudflare connector uses its outbound connection. [WinSW service wrapper](https://github.com/winsw/winsw)

## 繁中快速開始

1. 先核准主機、專用資料夾、Windows 服務帳號、區網 HTTPS 位址與獨立的 Cloudflare 網域。資料夾權限只給服務帳號與指定管理人員。
2. 在程式目錄執行 `npm ci`，設定 `OEP_KB_ROOT`、`OEP_KB_LAN_HOST`、`OEP_KB_LAN_ORIGIN`，再執行 `npm exec -- kb-server download` 與 `npm exec -- kb-server serve`。用瀏覽器或 HTTP 用戶端開啟區網的 `/v1/info`。若使用自簽憑證，先核對指紋，再將公開憑證匯入用戶端的 Windows 信任根目錄。
3. 執行 `npm exec -- kb-server member add 使用者代號`，代號使用小寫英數及連字號。私下交付代號與權杖。使用者從 API 取得 clone URL，使用 Git Credential Manager 保存權杖。撤銷時執行 `npm exec -- kb-server member revoke 使用者代號`。
4. **公司內外連線**共用同一組權杖。區網使用原本的 HTTPS 位址。外部先依上方步驟登入 Cloudflare、建立命名通道、設定專用 DNS 與設定檔，再驗證 Git 推送及 SSE 續接。安裝程式分享使用自己的路由。Quick Tunnel 網址會變動，適合臨時測 Git 和 API，SSE 驗證使用命名通道。
5. 正式註冊服務、防火牆設定和 Cloudflare 帳號操作需擁有者另行核准。備份前先正常停止服務，以 `backup` 產生備份。以 `restore` 還原至新資料夾後，核對分支、成員狀態與憑證。

## Verification

`npm run test:kb-server` starts the hash-verified Windows Gitea binary and uses only synthetic fixtures. Set `OEP_DATA_DIR` to a short directory under `.phase0/` first. A local proxy simulates the Cloudflare hostname, HTTPS and visitor headers, upload cap, Git and streaming hop. The named Cloudflare account, DNS and public edge require the operator's deployment check.
