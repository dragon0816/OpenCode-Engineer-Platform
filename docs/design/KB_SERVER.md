# OEP Knowledge Server

The server runs on Windows with Node 24 x64, Git for Windows and Python 3. It supervises a pinned Gitea process, provides discovery and branch APIs, and serves authenticated Git smart HTTP and ref-change notifications for managed repositories. It uses one private Gitea organization and one members team. All members can initialize, clone, fetch, push and create branches. The operator enrolls and revokes members on the server PC.

## Install and configure locally

Use a dedicated Windows service account and a short private NTFS data directory outside the OEP desktop, the source checkout and all public shares. Grant data access to the service account, SYSTEM and administrators. Give the separate install folder to `BUILTIN\Administrators` and restrict write access to the service account, SYSTEM and administrators. Each parent up to the volume root must have administrator-controlled ownership and permissions. Put Git for Windows on the service account's PATH and use trusted installations of Node, Git and Python. Restrict access to logs, credentials and backups.

From this repository, run `npm ci` and `npm run build`. Use the workspace command `npm exec -- kb-server` to prepare the deployment. After deploying, run `node <install-dir>\kb-server.mjs` for server operations.

| Setting | Default and purpose |
| --- | --- |
| `OEP_KB_ROOT` | Required absolute or working-directory-relative data root. Use an absolute path for services. |
| `OEP_KB_SERVICE_ACCOUNT` | Windows account such as `MACHINE\kb-service`. ACL checks use the current user when unset. |
| `OEP_PYTHON` | Absolute path to the trusted Python interpreter for the Windows Job helper. OEP also supports its bundled Python or Python on PATH. |
| `OEP_KB_GITEA` | `<root>\bin\gitea.exe`. Override with an absolute path if the binary is provisioned separately. |
| `OEP_KB_LAN_HOST`, `OEP_KB_LAN_PORT` | `127.0.0.1`, `3180`. Set the server's specific LAN IPv4 address to accept LAN clients. |
| `OEP_KB_LAN_ORIGIN` | HTTPS URL used to build LAN Git clone URLs. Defaults to the listener address and port. Choose a hostname covered by the TLS certificate when using LAN DNS. |
| `OEP_KB_GITEA_PORT` | `3181`, loopback Gitea SQLite backend and Git engine. |
| `OEP_KB_INTERNAL_PORT` | `3182`, loopback operator control and HMAC-verified webhook receiver. |
| `OEP_KB_TUNNEL_PORT`, `OEP_KB_TUNNEL_ORIGIN` | Optional `cloudflared` loopback HTTP listener and separate public HTTPS origin. Suggested port `3183`. |
| `OEP_KB_TLS_CERT`, `OEP_KB_TLS_KEY` | Both PEM paths, or leave both unset to generate a pair under `<root>\tls` on first start. Status shows the active public certificate path. |
| `OEP_KB_INSECURE_LOOPBACK` | Set to `1` only for local HTTP testing with the default loopback bind. |
| `OEP_KB_MARKETPLACE_ORIGIN` | HTTPS origin of the Marketplace member API, for example `https://market.example.test:8443`, with no path. Members sign in to the KB with their Marketplace account. Unset, `POST /v1/auth/marketplace` answers `501` and only operator tokens work. |
| `OEP_KB_MARKETPLACE_FINGERPRINT` | Optional SHA-256 fingerprint (`AA:BB:…`) of the Marketplace certificate, for one that Windows does not trust: self-signed or issued by an internal certificate authority (`NODE_EXTRA_CA_CERTS` with that authority also works). The KB server then checks that exact leaf, host name and validity before it redeems a ticket. Leave unset when the Marketplace certificate is trusted by Windows. |

From an elevated PowerShell, run `npm exec -- kb-server download` to fetch and SHA-256 verify Gitea. The server verifies the binary again before starting it. The pinned Windows AMD64 release is **28.4.0**, MIT, SHA-256 `f67cfc9179dbcf43d730622df5006ee2fa64f626422c734cea89af50f7ad7cc3`. [Upstream asset](https://dl.gitea.com/gitea/28.4.0/) · [Source and license](https://github.com/go-gitea/gitea/blob/v28.4.0/LICENSE)

From an elevated PowerShell, run `npm exec -- kb-server deploy <install-dir>` against the protected install folder. If it has an individual owner, set its owner with `icacls <install-dir> /setowner "*S-1-5-32-544"`. Deploy copies the built server and Windows Job helper and verifies the MIT-licensed WinSW 2.14.2 x64 release before placing it in the folder. The deployed server writes its own absolute bundle path into the managed Git hooks. WinSW uses that same bundle. Deploy removes the retired connect-code files `產生連線碼.cmd`, `KB-ConnectCode.ps1` and `kb-connect.json` that earlier versions wrote, and warns when `OEP_KB_MARKETPLACE_ORIGIN` is unset. Run deploy again after changing `OEP_KB_ROOT`, a port or `OEP_KB_LAN_ORIGIN`. [WinSW release and SHA-256](https://github.com/winsw/winsw/releases/tag/v2.14.2)

With the server stopped, run `kb-server secure-data-root` from an elevated PowerShell. It makes `BUILTIN\Administrators` the owner throughout the data tree and grants full control to the service account, SYSTEM and administrators. Startup and `kb-server status` check the full tree for exposed or unverifiable permissions. Run the deployed `serve` command for the first launch and check `GET /v1/info` over the configured HTTPS origin. The server creates its SQLite state, generates bootstrap credentials and starts the private forge. It restarts Gitea with backoff after a forge crash. If the KB server process ends unexpectedly, its Windows Job shuts down Gitea and its child processes. On restart, the PID and creation time in `server.lock` let the new process recover the stale lock and drain the previous Job. Stop an older checkout-based server before upgrading. If an older lock contains only a PID and Windows has reused it, confirm the legacy server is stopped before removing `server.lock`. The `stop` command closes public ingress, stops Gitea, then closes the webhook listener. Keep `<root>\g\forge.log` and the server log private.

To trust this server certificate, obtain the public `certificate.pem` shown in `tls.certificatePath` in `kb-server status` through a trusted channel and compare its SHA-256 fingerprint. The generated self-signed leaf has `CA:FALSE`, the server authentication EKU, and SANs for the configured HTTPS hostname and listener IP. Git for Windows can use Schannel with a verified certificate file scoped to the KB HTTPS URL. Node clients can set `NODE_EXTRA_CA_CERTS` to the exact verified public certificate before launch. Keep `private.key` on the server. [Git TLS configuration](https://git-scm.com/docs/git-config#Documentation/git-config.txt-httpschannelUseSSLCAInfo)

```powershell
$LanOrigin = '<configured KB HTTPS origin>'
$Cert = '<absolute path to the verified certificate.pem>'
git config --global "http.$LanOrigin.sslBackend" schannel
git config --global "http.$LanOrigin.schannelUseSSLCAInfo" true
git config --global "http.$LanOrigin.sslCAInfo" $Cert
```

The status command and server log warn when 30 days or fewer remain. For a generated certificate, stop the server and run `kb-server cert renew` from an elevated PowerShell. Renewal switches both files together. Distribute the new public certificate and fingerprint, update client trust and start the server. When migrating from the earlier CA certificate, remove its old trust entry from clients and use the new leaf. For externally managed PEM files, replace the files using the issuer's renewal process.

### Members sign in with their Marketplace account

People connect from OEP with the Marketplace account they already use. In the OEP Knowledge Service source they type only the server address and choose **Connect with my Marketplace account**. If OEP is not signed in to the Marketplace yet, it opens that sign-in and then continues. Nobody issues or pastes a token or code.

OEP never sends the Marketplace session to the KB server. It asks the Marketplace for a single-use identity ticket bound to the address it connects to (`POST /v1/member/tickets/identity` with its session, body `{audience}`, where the audience is the KB origin normalised as the Marketplace does: lowercase scheme and host, one trailing dot of the host dropped, IPv4 shorthand such as `127.1` written as a dotted quad, IPv6 compressed, no default port; plain `http` only on loopback). The Marketplace answers `{ticket: "identity-<16 hex>:<secret>", expires_at}`; the ticket lasts 60 seconds, works once, and a member has at most 5 open tickets (the oldest is dropped). OEP sends only the ticket to `POST /v1/auth/marketplace` as `{ticket, audience}`. The KB server redeems it with one server-to-server call, without any credential of its own, to `<OEP_KB_MARKETPLACE_ORIGIN>/v1/member/tickets/identity/redeem` with `{ticket, audience}`; the Marketplace answers `{actor, role, groups}`, `401 authentication_failed` for any refusal, or `403 actor_disabled`. The KB server refuses a malformed ticket itself and never retries a refused one, because the Marketplace refuses non-matching tickets from a caller address for 15 minutes after 50 failed redeems (valid tickets still redeem); OEP gets a fresh ticket instead. The audience in that call comes from the KB server's own configuration: `OEP_KB_LAN_ORIGIN` for a request on the LAN listener, `OEP_KB_TUNNEL_ORIGIN` for one through the named tunnel. The audience OEP sends is only compared, so a mistyped address gets a clear `421`. A ticket OEP requested for a different address, such as a look-alike server at another name that forwards it here, is refused by the Marketplace. This binds the ticket to an address, not to a certificate: see the first-connection risk below. Tickets are never stored or logged. Then the server:

- maps the Marketplace actor to a KB member named `mp-<actor in lowercase letters, digits and hyphens>-<8 hex digits of SHA-256(actor)>`, within `^[a-z][a-z0-9-]{1,38}$`. If another member already uses that name, it takes the 16-digit form. The actor is stored with the member, so the mapping stays stable;
- adds the member on the first sign-in and enables it again if it was revoked or inactive after a restore;
- issues a KB token for 2 hours that works for the API and for Git. Each sign-in, such as another device, gets its own token, up to 8 per member. Surplus and inactive members' tokens are retired from Gitea; an expired token is refused by the KB at once and retired from Gitea 10 minutes later, so a Git transfer already under way can finish;
- records `marketplace-sign-in` in `member_audit` with the actor `marketplace:<Marketplace actor>`.

OEP renews the token about 15 minutes before it expires and when the server answers `401`, each time with a new ticket. If an early renewal fails, OEP keeps using the valid token and does not ask the Marketplace again for 2 minutes. If the KB server refuses a fresh ticket, OEP does not retry: the subscription stops with a message that the KB server and OEP may be using different Marketplaces (check `OEP_KB_MARKETPLACE_ORIGIN`) until the person signs in again. A Marketplace that is unreachable or answers `5xx` is reported as offline; only `404` or `405` on the ticket route means it does not offer tickets yet. On startup the KB server refuses an `OEP_KB_LAN_ORIGIN` or `OEP_KB_TUNNEL_ORIGIN` that cannot serve as a ticket audience, and it checks that Gitea is ready before it redeems a ticket, so a `503` does not use the ticket up. Long jobs, such as a day of processing, keep working across renewals: each request and Git operation uses the current token, a Git transfer that started with a valid token finishes (within the 5-minute Git limit) even if the token expires meanwhile, and a live stream that ends at expiry reconnects with the renewed token. The reply statuses are `401` (the ticket is not valid, was already used or has expired), `403` (the Marketplace refused the account), `421` (the address OEP used is not this server's configured address), `501` (Marketplace sign-in is not configured, or the request came through a Quick Tunnel, which has no fixed address), `502` (the Marketplace could not be reached or answered unexpectedly) and `429` (more than 20 attempts a minute from one address).

Any active Marketplace account may use the KB. When an account is disabled in the Marketplace, the Marketplace issues no new ticket and refuses any ticket not yet redeemed. KB tokens already issued keep working until they expire, so access ends within about 2 hours plus the 60-second ticket lifetime; live streams close within 20 seconds of that expiry. To stop access at once, disable the account in the Marketplace and run `kb-server member revoke <member>`: revoke ends the current tokens and closes streams and transfers immediately, and the disabled account cannot sign in again. Revoke alone is not enough, because the next Marketplace sign-in enables the member again.

The Marketplace certificate must be trusted by Windows, or `OEP_KB_MARKETPLACE_FINGERPRINT` must pin it. This applies to a self-signed certificate and also to one issued by an internal certificate authority that Windows does not trust; for the latter, `NODE_EXTRA_CA_CERTS` pointing at that authority also works. Nothing is sent to the Marketplace before the certificate check passes.

### Operator tokens

```powershell
npm exec -- kb-server member add editor-one
npm exec -- kb-server member list
npm exec -- kb-server member revoke editor-one
npm exec -- kb-server member history
```

Operator tokens remain for service accounts and checks. The first command displays a token once. Tokens last 90 days. Expiry and revocation close streams, block bearer and Git credentials, and retire the corresponding token in Gitea. Use `member enable <name>` to issue a fresh token to a returning member. Existing client clones remain on the client. Credentials are never included in a clone URL or accepted from a URL query. `member list` shows each member's Marketplace actor and number of Marketplace tokens. `member history` lists the latest 500 member operations (`add`, `enable`, `revoke`, `marketplace-sign-in`) with the Windows account that ran the CLI or the Marketplace actor, the member and the UTC time. The `member_audit` table in `oep.sqlite` never stores a token, token hash or session. Operations sent without an account, such as direct control calls, record `unknown`.

### Certificate trust in OEP

The first connection to a new address trusts the certificate the server presents and pins it (trust on first use). OEP shows the SHA-256 fingerprint in plain words, so the person can compare it with the one from `kb-server status`. If the certificate later changes, OEP stops before sending a ticket or token, shows the new fingerprint and offers **Trust the new certificate**. A certificate issued by an authority that Windows trusts needs no pin. A connection made with an earlier connect code keeps the leaf it pinned; when another system-trusted leaf answers, OEP shows its issuer and fingerprint and offers to use system trust instead.

**Accepted risk: the first connection.** Trust on first use cannot tell a real server from an attacker who sits between OEP and the real address on the very first connection to a self-signed server. Such an attacker presents its own certificate, which OEP pins, and receives a ticket for the real address. It can relay that ticket to the real server, obtain a 2-hour KB token as that person, and renew it while it stays in the path. It cannot obtain the Marketplace session, and a later connection without the attacker fails on the pinned certificate. Comparing the fingerprint OEP shows with the one from `kb-server status`, or using a certificate that Windows trusts, removes the risk. The owner accepted this risk without a confirmation step (2026-12-08).

Connections made with an operator token or an earlier connect code keep working until the server refuses the token. OEP then shows **Sign in with your Marketplace account**, which signs in again in one step and keeps the subscriptions, their cursors and the stored data.

## Inside and outside access

The same token works against two origins. LAN clients use the configured LAN URL and its certificate. Off-LAN clients use a dedicated HTTPS hostname on a named Cloudflare Tunnel. The tunnel opens an outbound connection and sends traffic only to the KB service's loopback HTTP listener. The public installer share keeps its own hostname, ingress and origin. Do not add its hostname, catch-all rule, or directories to the KB tunnel. Leave the Gitea and operator ports on loopback.

On the dedicated loopback tunnel listener, the server checks the external host and HTTPS protocol, and takes the connection address from Cloudflare's `CF-Connecting-IP` when present and valid. It ignores `X-Forwarded-For` and `X-Forwarded-Host` for audit and routing. The LAN listener uses the socket address and configured LAN origin. The machine and its local processes are inside the trust boundary. Cloudflare's headers supply network metadata. OEP authenticates every member operation with its own token on both routes. [Cloudflare origin request headers](https://developers.cloudflare.com/fundamentals/reference/http-headers/)

The service limits a Git push HTTP body to **95,000,000 bytes** on both routes. Cloudflare's Free plan limit is **100 MB per request** and a zone can lower it. Keep the zone limit at least as high as the service limit. Oversized requests receive `413` before refs are accepted. Git object inspection allows 45 seconds total, 64 MiB per object, 256 MiB expanded data and 50,000 new objects per push. LFS is disabled. Split large histories into sequential pushes or remove oversized objects before retrying. [Cloudflare maximum upload request size](https://developers.cloudflare.com/support/troubleshooting/http-status-codes/4xx-client-error/error-413/)

Budget roughly 100 seconds for large pushes through the public edge. Cloudflare currently documents a 125-second proxy read timeout and a 30-second proxy write timeout. Upload time, Git unpacking and the inspection budget all affect whether a request completes. Use the LAN route when a large push approaches the edge timeouts. The LAN route shares the 95,000,000-byte body limit and inspection limits. Configure cache bypass on the dedicated hostname and allow Git smart HTTP and SSE through without buffering or rewriting. SSE sends a comment every 20 seconds. [Cloudflare connection limits](https://developers.cloudflare.com/fundamentals/reference/connection-limits/)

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

The generated YAML contains one hostname and a fallback `404`. The KB server process must also have `OEP_KB_TUNNEL_PORT` and `OEP_KB_TUNNEL_ORIGIN` configured. If `Get-Service cloudflared` reports an existing service, use a separate wrapper for the KB tunnel. Keep the KB config and tunnel credential in the protected KB tools directory. Copy the verified WinSW from the KB deployment alongside them as `OepKnowledgeTunnel.exe` and save `OepKnowledgeTunnel.xml` there with this template. Substitute the absolute paths and actual UUID.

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

Use `Authorization: Bearer <member-token>` for metadata and streams. `POST /v1/auth/marketplace` takes no authorization header; its body carries a single-use Marketplace identity ticket. Git uses HTTP Basic with the member name and the same token. Use the clone URL returned by the API for the origin that client contacted. Operator endpoints are accessible only through the local CLI and its protected credential.

| Method and route | Response or request contract |
| --- | --- |
| `GET /v1/info` | Public discovery. Returns `serviceId`, `version`, `giteaVersion` and `features`. |
| `POST /v1/auth/marketplace` | Exchanges `{ticket, audience?}`, a single-use Marketplace identity ticket for this server's configured origin, for a KB token. Returns `{actor, username, token, expiresAt}`. See [Members sign in with their Marketplace account](#members-sign-in-with-their-marketplace-account). |
| `GET /v1/me` | Authenticated member ID, username and expiry. |
| `POST /v1/kbs` | Initialize with JSON `{name, kind?, kbId?}`. `kind` is `document` (default) or `bi`. Supply a UUID `kbId` to keep an existing logical identity. Use `Idempotency-Key` for safe retries. The same member and key with different data get `409`. |
| `GET /v1/kbs`, `GET /v1/kbs/:id` | List or read repository IDs, manifest KB IDs, name, kind, default branch and clone instructions. |
| `GET /v1/kbs/:id/branches` | Authoritative branch names and commit OIDs. |
| `POST /v1/kbs/:id/branches` | JSON `{name, from?}`. Source defaults to `main`. Use a branch name, `refs/heads/…` or a reachable commit OID. Branch creation uses an authenticated push through Gitea and emits the same audit and SSE records. Repeat with the same target OID to get the same result. An occupied name with a different head gets `409`. |
| `GET /v1/events?kb=<id>&branch=<name>&after=<cursor>` | SSE for one managed repository and branch. `Last-Event-ID` takes precedence over `after`. |
| `GET /v1/events?scope=service&after=<cursor>` | Shared SSE for all managed repositories. `features.serviceEvents` advertises support. Push and reconcile events identify the repository and branch. |
| `/git/:id.git` | Git smart HTTP discovery, upload-pack and receive-pack. Update branches with native Git. |

The initial `main` tree has a canonical UTF-8 `manifest.json` and a hashed `schemas/default.json` entry. The manifest has format `oep-kb-source/1`, stable `kbId`, `kind`, schema metadata, `edition: null` and a file inventory. Records later populate the proposal's `cards/`, `sources/`, `evidence/`, `relationships/` and `meta/` directories. Git creates directories when they contain records. The initial tree is an authoring source with no published edition.

SSE emits `ready`, `push`, `reconcile` and `reset`. The first start after upgrading records each repository's current branch tips as its baseline without emitting events. A Git post-receive hook commits accepted changes to the SQLite journal. A signed webhook can wake connected streams and a poll also delivers journaled entries. A periodic ref sweep records `reconcile` when it observes a change absent from the journal. `push` and `reconcile` carry `kb`, `branch`, `oldOid`, `newOid`, `pusher` and UTC `time`. A reconciliation uses `pusher: "reconcile"` because the sweep observes the ref without pusher attribution. A zero OID marks branch creation or deletion. The cursor is an opaque epoch and sequence. Store it separately from the last imported OID. Open the stream and compare the authoritative ref on `ready`, `push`, `reconcile` and `reset`, and periodically while connected. Buffer events during the initial check. If a head moved backwards, diverged or disappeared, keep the last valid installed edition and report the condition. [Managed subscription proposal](PROPOSAL_KNOWLEDGE_SOURCES.md#managed-live-subscription)

HTML attachments of an edition travel on a companion branch `oep-attachments/<branch>` in the same repository (format `oep-kb-attachments/1`, DECISIONS 2026-12-08). The server stores, lists and serves it like any other branch and needs no change. OEP pushes it before the edition branch and hides it from its branch pickers. Older OEP never fetches it.

Replay covers the most recent 10,000 sequence positions. An expired or foreign cursor returns `reset` with a fresh cursor. A new stream starts with `ready`. A client must still read the current branch head. Generic Git, OneDrive and file snapshots have no live updates through this service. Legacy Git subscription freezing and OneDrive snapshot import are desktop migration work.

## Operations and security

- Gitea listens on loopback with registrations, SSH, user-defined Git hooks, packages, Actions and LFS disabled. The facade serves only the managed Git and KB routes. Gitea's webhook posts to loopback with a shared HMAC secret. Protect the machine, service account and data directory as the administrative boundary.
- The pre-receive hook scans newly reachable commits, trees and blobs, including intermediate revisions, using the portable knowledge checks and repository credential patterns. It rejects a suspected credential without echoing content. Compressed or encrypted application documents need separate review before adding them. The service accepts branch refs including force updates and relies on subscribers to validate the candidate edition. Client local Git author attribution is distinct from the authenticated pusher.
- Metadata is limited to 60 requests per minute per token, shared between ingress routes, and a 64 KiB request body. Git fetch requests allow up to 4 MiB and forward the exact `gzip` content encoding for Git negotiation. Git permits 120 requests per minute and two concurrent transfers per token, with eight transfers total. Repeated invalid authentication is limited per source. Push transport audit records the authenticated member, KB, source address, route and HTTP status. The ref journal records accepted changes and the pusher where known. An HTTP `200` Git transport result can contain a Git-level rejection. Restrict access to the audit databases and monitor growth.
- Use `kb-server refs history <repository-UUID>` to inspect the journal, including force updates and branch deletions. Git keeps reflogs with `core.logAllRefUpdates=always`. The server retains the old tips from non-fast-forward updates and deletions under private `refs/oep-history/` and packs refs hourly. An operator with access to the bare repository can push the old OID to a recovery branch through the KB facade using a named member token. Retained refs and the journal are included in backups.
- Before backup, stop the KB server and wait for it to exit. Run `npm exec -- kb-server backup <new-backup-directory>`. It copies the repositories, both SQLite databases, forge data, generated configuration, credentials and default TLS material. Protect and encrypt an off-host copy. Keep external TLS keys and the Cloudflare tunnel credential in their respective independent backups. Pilot retention is 14 daily and four weekly copies.
- To restore, set `OEP_KB_ROOT` to a new directory and run `kb-server restore <backup-directory>`. From an elevated PowerShell, run `kb-server secure-data-root` and provision the verified Gitea binary if using the default location. Verify the restored repositories with `git fsck`, inspect branch heads, and compare a sample edition digest before exposing the restored server. Restore preserves service, repository and KB IDs, rotates the replay epoch and leaves every member inactive. Marketplace members are enabled again by their next sign-in. For operator-token members, start the server and run `kb-server member enable <name>` to issue a new token. Keep the old root available until recovery has been confirmed.
- After owner approval, run `npm exec -- kb-server install-service <install-dir>` with the intended environment. Save the XML as `OepKnowledge.xml` next to the deployed and verified `OepKnowledge.exe`. Use elevated PowerShell to run `.\OepKnowledge.exe install`. In **Services → OEP Knowledge Server → Log On**, select the dedicated Windows account. Start with `.\OepKnowledge.exe start` and verify TLS, Git and SSE. Permit inbound traffic only to the LAN HTTPS port from the approved subnet and only after owner approval. The Cloudflare connector uses its outbound connection. [WinSW service wrapper](https://github.com/winsw/winsw)

## 繁中快速開始

1. 準備主機、專用資料夾、Windows 服務帳號、區網 HTTPS 位址與獨立的 Cloudflare 網域。另建安裝目錄，僅管理員及服務帳號可寫入。設定 `OEP_KB_SERVICE_ACCOUNT` 和 `OEP_PYTHON`。
2. 在程式目錄執行 `npm ci` 和 `npm run build`。以系統管理員身分開啟 PowerShell，設定 `OEP_KB_ROOT`、`OEP_KB_LAN_HOST`、`OEP_KB_LAN_ORIGIN`，再執行 `npm exec -- kb-server secure-data-root`、`npm exec -- kb-server download` 和 `npm exec -- kb-server deploy <安裝目錄>`。安裝目錄須由 `BUILTIN\Administrators` 擁有，上層目錄直到磁碟區根目錄皆須由管理員控管。用 `node <安裝目錄>\kb-server.mjs serve` 啟動，並查詢區網的 `/v1/info`。
3. 使用自簽憑證時，以 `kb-server status` 查詢 `tls.certificatePath` 並核對 SHA-256 指紋，再將該公開憑證設為該區網網址信任的伺服器憑證。Git for Windows 可依上方指令設定 Schannel，Node 用戶端可設定 `NODE_EXTRA_CA_CERTS`。到期前 30 天會出現警告。先停止伺服器，再以系統管理員身分開啟 PowerShell 執行 `kb-server cert renew`，更新用戶端信任後重新啟動。
4. 成員登入：在服務設定加入 `OEP_KB_MARKETPLACE_ORIGIN`（市集會員 API 的 HTTPS 位址，例如 `https://market.example.test:8443`）；市集憑證不受 Windows 信任時（自簽或由公司內部憑證機構簽發），另設 `OEP_KB_MARKETPLACE_FINGERPRINT` 為其 SHA-256 指紋，或以 `NODE_EXTRA_CA_CERTS` 指向該內部憑證機構。成員連線用的位址必須是 `OEP_KB_LAN_ORIGIN` 或 `OEP_KB_TUNNEL_ORIGIN`（Quick Tunnel 不支援市集登入）。重新部署並重啟服務。之後成員在 OEP「OEP 知識庫服務」來源只需輸入伺服器位址並按「以我的市集帳號連線」；尚未登入市集時 OEP 會先開啟市集登入，完成後自動繼續。OEP 只向知識庫送出市集發的一次性登入票（60 秒內有效、只綁定該伺服器位址），不送出市集工作階段。知識庫權杖有效 2 小時，OEP 在到期前約 15 分鐘自動更新，長時間作業不中斷。任何啟用中的市集帳號都能使用；市集停用帳號後，最遲約 2 小時又 60 秒失去存取。要立即停止：先在市集停用帳號，再執行 `kb-server member revoke <成員>`（只 revoke 不夠，下次市集登入會再啟用）。不需發權杖或連線碼。第一次連線時 OEP 會信任並記住伺服器憑證、顯示指紋；憑證日後更換時 OEP 會停下並顯示新指紋，由使用者按「信任新憑證」。`kb-server member add` 發的操作員權杖仍保留給服務帳號使用。
5. 區網和 Cloudflare 命名通道共用同一組權杖。依上方步驟設定專用 DNS 與通道，再驗證 Git 推送及 SSE 續接。安裝程式分享使用自己的路由。大型推送接近 Cloudflare 時限時改走區網，並遵守兩條路徑共用的大小與掃描限制。
6. 正式註冊服務、防火牆設定和 Cloudflare 帳號操作需擁有者另行核准。備份前先停止服務。用 `restore` 還原至新資料夾後，核對分支與憑證。成員一律停用；市集成員下次登入時自動恢復，操作員權杖成員則逐一執行 `member enable 使用者代號` 發新權杖。可用 `refs history <儲存庫 UUID>` 查詢分支歷程。

## Verification

`npm run test:kb-server` starts the hash-verified Windows Gitea binary and uses only synthetic fixtures. Set `OEP_DATA_DIR` to a short directory under `.phase0/` first. A local proxy simulates the Cloudflare hostname, HTTPS and visitor headers, upload cap, Git and streaming hop. The named Cloudflare account, DNS and public edge require the operator's deployment check.

On the Windows test host, a 100 MiB update with 86 MiB of high-entropy data completed through the simulated tunnel hop in 18–30 seconds across runs. A 100 MiB incompressible pack received `413` in 8.1–8.4 seconds, including client pack preparation. The local proxy test measures client and server processing over loopback. Production WAN upload and edge timing depend on the connection and zone.
