# Gemini CLI external helper

Gemini CLI is the fourth external helper (外部幫手), next to Codex CLI, Claude Code and Cursor Agent. It uses the same model: an administrator pins the CLI and its runtime, every operation runs as the dedicated non-admin helper account in a kill-on-close Job, runs work on copies, sign-in goes through OEP's login relay, and each run has the owner's time limit. Decision: [DECISIONS 2026-11-29 Gemini CLI runs from a pinned npm tarball on a pinned node.exe](../DECISIONS.md#2026-11-29-gemini-cli-runs-from-a-pinned-npm-tarball-on-a-pinned-nodeexe).

All automated tests use fake Gemini CLIs and a synthetic npm tarball. No real Gemini CLI, Google account or network was used. The steps below are the owner verification on a real PC, which is still open.

## Administrator setup (once per PC, and again for each Gemini CLI update)

Do this on the owner's PC, signed in as the OEP owner, in **64-bit Windows PowerShell started as administrator**. Nothing is downloaded at run time; you bring both files.

1. Get the Gemini CLI npm tarball for the version you reviewed. On any computer with npm: `npm pack @google/gemini-cli@<version>`. This writes `google-gemini-cli-<version>.tgz`, the exact file the npm registry serves. Check it against the registry: `npm view @google/gemini-cli@<version> dist.integrity` (SHA-512).
2. Get the official Node.js for Windows x64, version 20 or later: the `node.exe` from the `node-v<version>-win-x64.zip` on nodejs.org. Check the ZIP against the release's `SHASUMS256.txt`, then take `node.exe` out of it.
3. Compute both SHA-256 values (lowercase):

   ```powershell
   (Get-FileHash .\google-gemini-cli-<version>.tgz).Hash.ToLowerInvariant()
   (Get-FileHash .\node.exe).Hash.ToLowerInvariant()
   ```

4. Run the helper setup with the paths, the exact Gemini CLI version and both hashes. Add the Codex, Claude or Cursor parameters too if those are pinned on this PC, because each run installs the providers it is given.

   ```powershell
   .\scripts\windows\Setup-OEPExternalHelper.ps1 `
     -GeminiPackage C:\Pins\google-gemini-cli-<version>.tgz -GeminiVersion <version> -GeminiSha256 <tgz-sha256> `
     -GeminiNodeExe C:\Pins\node-v<node>\node.exe -GeminiNodeSha256 <node-sha256>
   ```

   The script verifies both hashes on open files, checks that `node.exe` is Node.js 20 or later, unpacks only regular files under `package/` (no links, no paths outside the package), checks that `package.json` is `@google/gemini-cli` at the given version, and installs the package with the pinned `node.exe` and OEP's Gemini settings under `C:\ProgramData\OEP-ExternalHelper\runtime\gemini-package`.

## Owner verification on a real PC (open)

1. In OEP, turn on the **External coding agents** preview. In 設定 → 模型提供者, choose 「全部重新檢查」. Gemini CLI must show Windows isolation verified, the pinned version, and 尚未登入.
2. Open 「管理登入」 for Gemini CLI and choose 「使用 Google 帳號登入」. Open the displayed Google page **in a browser on this PC** (the sign-in returns to `http://127.0.0.1:<port>/oauth2callback` on this PC). Finish the Google sign-in and confirm OEP shows 已登入 with the Google account.
   - Gemini CLI also tries to open the page itself, as the helper account. That attempt cannot reach your desktop and the Job ends anything it starts. Check that nothing appears on your screen and that no helper process is left after the sign-in (Task Manager → Details, user `OEPExternalHelper`).
   - Gemini CLI asks "Do you want to continue? [Y/n]" before its browser sign-in. The launcher answers it; if a new Gemini CLI version asks something else, the sign-in will time out after about three minutes. Record the version and report it.
3. Sign out, then try 「進階」 → 「Gemini API 金鑰」 with a key from Google AI Studio. Confirm 已登入. Sign out again. The key stays only in the helper account's Windows Credential Manager (`OEP/ExternalHelper/GeminiApiKey`).
4. Accept and enable Gemini CLI, select it for a test assistant, and send a synthetic read-and-edit task. Check the reply, the changed file in the copy, and that the original file is unchanged. Try cancel, and a short time limit (15 seconds) with a long task, and confirm the run stops.
5. In the helper's run, confirm that shell, web fetch, web search and memory tools are not offered (the reply should say it cannot run commands), and that no `.gemini` folder, `GEMINI.md` or `.env` from the project is copied.

## Implementation notes

- Launch: the helper launcher runs `gemini-package\node.exe gemini-package\bundle\gemini.js` with the run flags `--output-format json --approval-mode auto_edit --skip-trust --extensions none --exclude-tools run_shell_command,web_fetch,google_web_search,save_memory`. The task is piped on standard input.
- Environment: `GEMINI_CLI_HOME` is the helper profile (state in `.gemini` there), `GEMINI_CLI_SYSTEM_SETTINGS_PATH` points to the pinned `oep-settings.json` (highest precedence in Gemini CLI), `GEMINI_CLI_NO_RELAUNCH=true` keeps one Node process, and `NO_BROWSER=true` for every operation except the Google sign-in, so a run can never start a sign-in.
- Pins checked by the supervisor for every operation: the registry version and tarball SHA-256, and open locked handles on `node.exe`, `bundle\gemini.js` and `oep-settings.json` against the hashes recorded at setup. The other package files are protected by the runtime folder's ACL (administrators and SYSTEM write, owner and helper read), the same as Cursor's package.
- Sign-in: Gemini CLI has no login, status or logout command. The Google sign-in runs `--list-models --output-format json` with `GOOGLE_GENAI_USE_GCA=true`, which needs an account and ends without a model turn. The launcher answers status itself: API key in Credential Manager → `gemini-api-key`; `.gemini\oauth_creds.json` in the helper profile → `oauth-personal` (with the address from `google_accounts.json` when it is a plain address); otherwise `none`. Sign-out deletes the key and those two files. A Google sign-in counts only when `oauth_creds.json` exists afterwards, because Gemini CLI also ends successfully when the browser sign-in did not finish.
- Known limits: the status does not contact Google, so an expired or revoked Google sign-in shows as signed in until a run fails. OEP's Gemini settings file uses the settings names of Gemini CLI 0.71.1; an older or much newer version may ignore some of them, which is why each update needs the owner verification above.
