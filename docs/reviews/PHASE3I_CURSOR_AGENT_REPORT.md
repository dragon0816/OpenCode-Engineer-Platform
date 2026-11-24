# Phase 3I Cursor Agent

The 2026-11-24 owner decision adds Cursor Agent as an independently enabled external coding helper. The **External coding agents** preview switch (`externalAgents`) controls visibility. In **Settings → External Helpers**, Cursor Agent is disabled on a fresh or upgraded profile. The owner can enable it after OEP verifies the Windows helper installation and the owner accepts the provider warning. A verified sign-in is required to send a turn. In **Assistant details → Model**, select **Cursor Agent** for an individual assistant. [Owner decision](../DECISIONS.md#2026-11-24-外部幫手加入-cursor-agent)

## Owner verification on a disposable Windows host

1. Obtain the official native Windows Cursor CLI ZIP for the reviewed build and machine architecture. Cursor's installer script identifies the release build and architecture-specific ZIP. Record the release's exact build string and review the ZIP and its SHA-256. The OEP setup accepts the ZIP because Cursor's Windows shims resolve a version directory containing Node, JavaScript and native modules. [Cursor installation](https://cursor.com/docs/cli/installation) · [Cursor Windows installer source](https://cursor.com/install?win32=true)
2. From the review build, in 64-bit Windows PowerShell elevated as the owner, provision the Cursor pin using the existing helper setup script. Use a disposable OEP review data root. The command below shows placeholders for the values reviewed on that host. [Windows helper setup and removal](PHASE3I_MODEL_SOURCES_REPORT.md#owner-setup-and-removal)

   ```powershell
   .\scripts\windows\Setup-OEPExternalHelper.ps1 -DataRoot $reviewDataRoot `
     -CursorPackage $reviewedZip -CursorVersion $reviewedBuild -CursorSha256 $reviewedZipSha256
   ```

3. Enable **External coding agents** in the preview settings. Choose **Recheck status** for Cursor Agent and verify the displayed version and Windows isolation. Open **Manage sign-in**, choose **Sign in with a Cursor subscription**, then open the displayed Cursor page. If there is a matching code, compare it with the browser's code. Complete the approval in the browser and confirm **Signed in**. **Advanced** contains the optional Cursor API key. Sign out and recheck after exercising each method. [Cursor CLI authentication](https://cursor.com/docs/cli/reference/authentication)
4. Individually accept and enable Cursor Agent. Select it for a review assistant, submit a synthetic read-and-edit task and verify the reply and downloaded changed file. Check that the original file remains intact. Repeat with an unclassified file and with a separate file marked **機密**. The default policy accepts the first and blocks the second. The existing optional strict mode also blocks unclassified data. Try cancellation and an execution deadline and verify the Job has no live members.

Windows 驗收時，請先在測試機上固定原生 Cursor CLI 套件版本，再到「設定 → 外部幫手」重新檢查狀態。使用「使用 Cursor 訂閱登入」開啟登入頁面，有顯示比對碼時請與瀏覽器核對。通過個別驗收後，在助理的「模型」設定選擇 Cursor Agent。「進階」提供 Cursor API 金鑰。

## Implementation and vendor contract

- OEP reuses the dedicated non-admin Windows identity, owner/private-root ACL checks, protected runtime directory, per-run work and scratch copies, and kill-on-close Job Object. Administrator setup verifies the ZIP digest, rejects unsafe archive paths, and installs the reviewed tree under the existing runtime ACL. The supervisor checks its registry pin and locks the digest-verified `node.exe` and `index.js` for each operation. It invokes the bundled Node and entry script directly using the same layout as Cursor's Windows launcher. An update needs an explicit new reviewed package pin. [Cursor Windows installer source](https://cursor.com/install?win32=true) · [Cursor CLI primary command and alias](https://cursor.com/changelog/cli-jan-08-2026)
- The pinned Cursor build reports a date and build hash with `--version`. Cursor documents `login`, `status`, `logout` and `NO_OPEN_BROWSER=1`. Static inspection of Windows build `2026.11.22-e9042b2` confirmed the version shape and `status --format json` behavior. The status command can exit zero for both signed-in and signed-out states. OEP checks the typed status fields and drops account metadata and raw diagnostics. A status response is a local authentication-state signal. A successful request confirms service access. [Cursor CLI installation](https://cursor.com/docs/cli/installation) · [Cursor CLI authentication](https://cursor.com/docs/cli/reference/authentication) · [Official Windows archive inspected](https://downloads.cursor.com/lab/2026.11.22-e9042b2/windows/x64/agent-cli-package.zip)
- The paired login exchange relays the exact Cursor HTTPS login endpoint, its expected challenge parameters and the optional six-digit matching code. The CLI polls and stores the subscription credential under the helper profile. OEP's login exchange is owner-bound and memory-only. `CURSOR_API_KEY` is an advanced option delivered to headless runs from the helper account's Windows Credential Manager. A stored key can report signed-in status before its first request. A successful subscription sign-in clears that advanced key. [Cursor CLI authentication](https://cursor.com/docs/cli/reference/authentication)
- OEP uses `--print --output-format json --sandbox disabled`, sends the approved task through UTF-8 stdin and uses the dedicated CLI's selected model. Static inspection of the Windows archive confirmed that the headless CLI reads piped stdin without a positional prompt and trims its outer whitespace. Cursor documents `--model`, `--list-models`, `text`, `json`, and `stream-json`. OEP requires exit zero and a JSON terminal success object, then verifies the copy and exports changed files through the existing delegation and assistant paths. Any nonzero code fails the run. The CLI can edit workspace files in print mode. Sandbox-disabled mode selects Cursor's shell allowlist mode. OEP leaves force and MCP auto-approval flags unset, rejects staged Cursor startup configuration and uses the Windows boundary for isolation. [Cursor CLI parameters](https://cursor.com/docs/cli/reference/parameters) · [Headless mode](https://cursor.com/docs/cli/headless) · [Output formats](https://cursor.com/docs/cli/reference/output-format) · [CLI permissions](https://cursor.com/docs/cli/reference/permissions)
- Web migration 019 expands the three provider constraints and preserves existing helper settings, snapshots, linked confirmations and assistant model sources. It runs in the Web ledger's migration transaction. Upgrade reconciliation still compares old row contents and checks the new schema and foreign keys.

## UNVERIFIED on a real review host

- Native launch of the approved Cursor build through alternate Windows logon, including Windows application-control policies, compatible native modules, and the writable working copy under the actual helper account.
- Browser sign-in, matching-code behavior, provider status and logout on the chosen build, including token expiry, remote revocation, API key validity and team policy. Exact vendor failure exit codes beyond success versus nonzero have no OEP-specific mapping.
- Headless Unicode stdin, model and team availability, effective approvals and any team-managed policies, update behavior under the runtime ACL and the real CLI's output on cancellation or failure. Verify temporary run history and authentication remain in their intended directories.

## Automated verification

All provider behavior in the gates uses synthetic fixtures. The official Windows package was inspected as archive data. Verification creates no Windows helper account and applies ACL labels only to temporary sandbox folders used by the repository's existing restricted-token tests. The installed OEP and its data directories were outside this work.

- The paired API tests exercise Cursor's signed-out, signed-in and reauthentication states, owner-bound browser prompts, disallowed prompt URLs, logout and advanced key inputs. The assistant choice persists on restart. Chromium covers the provider option and the Cursor install and sign-in controls in en and zh-TW.
- The restricted-token fixture checks the Cursor argv and scrubbed environment, staged reference denials, successful and failed output, reply and file export, owner cancellation and the run deadline. The direct path verifies the named confidential attachment refusal. The Web v18 fixture retains legacy settings, model selections, a snapshot BLOB and its linked confirmation through v19 and upgrade reconciliation.
- Existing assertions now expect Web v19 and three independent providers. The restricted-token suite's wall-clock allowance grew from 180 to 240 seconds for the added process cases. After its first run reached that ceiling, the fixture changed to compile its native test assembly once per run. The scenario deadlines and Job cleanup assertions stayed in place. The download assertion uses the fixture's exportable `added.txt` and separately checks the uppercase workspace filename in the change manifest.

Windows x64 with Node 24.14.1. `npm ci` installed 17 packages with zero reported vulnerabilities. Phase 0 assets and sources came from the designated checkout. The hook installer required selecting the current worktree's checked-in hooks because the inherited snapshot belonged to another checkout. Each gate used a fresh `OEP_DATA_DIR` and the verification venv first on PATH. `OEP_PYTHON` was set for test processes.

The initial contract run found a leftover v18 assertion and a shared authentication test that exceeded its aggregate timeout after the Cursor cases were added. The v19 assertion now checks the expanded ledger, and Cursor's subscription scenario runs in its own fixture. The first delegation probe timed out waiting for a Telegram notice and passed unchanged on retry. Chromium intermittently reported a rejected XLSX tool completion before the Cursor settings scenario. The workbook assertions stayed in place. The assistant picker now checks the exact three disabled provider IDs. The sign-in test waits for the exchange and settings refresh to finish before checking focus on the replacement control.

| Gate | Exit | Result | Seconds |
| --- | ---: | --- | ---: |
| `npm run lint` | 0 | 463 source and configuration files checked | 2.16 |
| `npm run typecheck` | 0 | TypeScript check passed | 7.03 |
| `npm test` | 0 | 138 passed | 60.23 |
| `npm run test:e2e:external-helpers` | 0 | 12 passed, including verified export and Job cleanup | 126.26 |
| `npm run test:e2e:delegation` | 0 | 4 passed, 0 OpenCode orphans | 117.81 |
| `npm run test:contract:native:isolation` | 0 | 5 passed, 0 OpenCode orphans | 54.57 |
| `npm run test:e2e:browser` | 0 | Chromium passed the helper and colleague-preview flows in zh-TW and en | 356.78 |
| `npm run test:compliance` | 0 | 2 passed | 0.72 |
| `npm run build:release` | 0 | Windows x64 ZIP built and scanned | 27.64 |
| `npm run scan` | 0 | 0 hits | 2.09 |

The release archive `OEP-0.0.0-windows-x64.zip` had SHA-256 `dcb1657d3ba516f076bb53f1d37127d99aee9815ff2da4c7e5f434235db3c6b0`. Ten changed integration files matched the archive byte for byte, including the migration, CLI protocol handling, Windows scripts and both catalogs.
