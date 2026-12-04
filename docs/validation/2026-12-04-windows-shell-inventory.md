# Windows shell launch inventory, 2026-12-04

Compared with `da99aa2`. The inventory covers OEP-owned launches, indirect shell entry points, and repository build and development tools. It excludes test fixtures, vendored dependencies and arbitrary commands supplied to an interactive terminal. The terminal entries record where those commands enter a shell.

**Updated the same day for 1.0.46 (branch `t3/no-unsigned-helpers`).** Company antivirus quarantined the packaged Job helper, so OEP no longer ships or builds a program of its own, and the wrappers that loaded or compiled OEP's C# are gone. Their rows below now name a Python script: it runs on the Python OEP carries, started as `python.exe -I -S -B <script>`, hidden, and calls the Windows system libraries through `ctypes`. Those rows start no shell at all. See [DECISIONS](../DECISIONS.md), "No programs or libraries of OEP's own".

In the table, **N** means `-NoProfile -NonInteractive`, **L** adds `-NoLogo`, **B** means `-ExecutionPolicy Bypass`, **R** means `-ExecutionPolicy RemoteSigned`, and **hidden** means a hidden or windowless process. The C# column reports runtime compilation. Loading an existing framework assembly via `Add-Type -AssemblyName` does not compile C#.

## PowerShell

| Launch site | Trigger | Before | After | Runtime C# |
| --- | --- | --- | --- | --- |
| Gateway `token_refresh.py` | Logon, periodic renewal, setup, sign-in | N B encoded, hidden | Python SSPI and absolute Windows `klist.exe`. N R File, hidden, only when pywin32 is missing | No |
| Gateway `control.py` logon registration | Setup or Autostart setting | N B Command, hidden | N R File, hidden. Registered action is Python | No |
| `system-proxy.ts` | Warmed at OEP start, used by web tools | L N B encoded, hidden | No shell: `system-proxy-helper.py` on Python, started on first use and again after it ends | No |
| Gateway `lan.ts` firewall change | Explicit LAN choice or removal | N B encoded and elevated N B File, hidden | N R File invokes the same shipped script with RunAs and plain arguments, hidden | No |
| Gateway `lan.ts` firewall query | Gateway Settings open, status polling and setup | N B Command, hidden | N R File with Query action, hidden | No |
| Gateway `detect.ts` | Gateway discovery during startup, setup or Detect | N B Command, hidden | N R File, hidden | No |
| Gateway `control.ts` clipboard | Copy key button | N B Command, hidden | N R File, hidden. Key stays on stdin | No |
| Gateway `install.ts` process cleanup | Setup or repair | N Command, hidden | N R File, hidden | No |
| Launcher `job-object.ts` | Runtime startup or MCP connection probe | N B File, hidden | No shell: `runtime-job.py` on Python | No |
| `windows-job-helper.ts` | Once at adapter start | L N B Command for ACL, hidden, then direct legacy `csc.exe` on cache miss | No shell and no cache: `oep_job.py probe` on Python, to log a Python that cannot start | No |
| `process-identity.ts` | Observe and stop recorded children during runtime and shutdown | L N Command, hidden | L N R File, hidden | No |
| `Start-OEP.vbs`, `Start-Bundled-OEP.vbs`, `OEP-Maintenance.ps1` launcher registration | Browser application startup or logon | N B File, hidden | N R File, hidden | No |
| `Start-OEP.ps1` | First development startup with missing pins | N B File via `pwsh.exe` | N R File | No |
| `Register-BackupTask.ps1` | Scheduled backup | N B File, hidden | N R File, hidden | No |
| `browser.ts` | Browser startup, focus and pairing file | N Command, hidden | N R File, hidden | No |
| `plugins/python.ts` | Plugin job, including periodic work | L N B File, hidden | No shell: `plugin-job.py` on Python. It starts Windows' own `icacls.exe` for the integrity labels | No |
| `external-direct.ts` Job wrapper | Helper probe or run | L N B File, hidden | No shell: `oep_job.py helper` on Python | No |
| `external-direct.ts` vendor shim | Helper probe or run when a third-party installation supplies a `.ps1` shim | N B File | N R File | Vendor-defined |
| `project-writer-jobs.ts` wrappers and observer | User or scheduled project work, status and cleanup | L N B File, hidden | No shell: `oep_job.py command`, `terminal`, `members` and `end` on Python | No |
| `mcp-trust.ts` | Local MCP trust and verification | N B File, hidden | N R File, hidden | No |
| `custom-mcp-credentials.ts`, `secret-entry.ts` | Configuration or credentials used by MCP and project operations | N Command, hidden, stdin JSON | Credential Manager: no shell, `oep_credentials.py` on Python, stdin JSON. DPAPI and the user environment: N R File, hidden, stdin JSON | No |
| `windows_project.py` | Project folder access check or grant | N B File, hidden | The plan is made in Python. Grant and check: N R File, hidden | No |
| `office-capabilities.ts`, `company-office.ts`, `office-preview.ts` | Office capability, workflow or preview | N or L N B File, hidden | N or L N R File, hidden | No |
| `windows-ocr.ts`, `vision-photo.ts`, `business-card-chart.ts` | OCR, image processing or workflow | N or L N B File, hidden | N or L N R File, hidden | No |
| `reference-picker.ts` | Pick a local reference | N STA B File, hidden | N STA R File, hidden | Yes |
| `desktop-installer.nsi` | User-started setup, preflight, extract or launch | N B File via Sysnative | N R File via Sysnative | Installer progress and preflight can compile |
| `Install-OEPDesktop.ps1` maintenance child | User-started setup install or upgrade | N B Command, hidden | N R File, hidden | Maintenance may compile its archive reader |
| `gateway-handoff.ts` | Explicit installation of a supplied Gateway pack | N B File, hidden | N R File, hidden | Pack-defined |
| `Install OEP.cmd` | User-started portable install | N B File | N R File | Install may compile archive reader |
| `Check-OEP-Prereqs.ps1` | User-started prerequisite check | N B File | N R File | No |
| `OEP-Maintenance.ps1` uninstall entries | User chooses uninstall | NoProfile NoExit R Command | Same | Maintenance may compile archive reader |
| `external-install.ts` | User explicitly installs a vendor CLI | NoProfile B Command for vendor bootstrap, N B File for Codex fallback | NoProfile B Command for vendor bootstrap, N R File for Codex fallback | Vendor-defined |
| `build-release.mjs` | Release build scanner | N Command reads named local environment values | Same | No |
| `phase0/windows-native-probe.ts`, `phase0/windows-job.ps1` | Explicit development probe | N B File | N R File | Yes |
| `phase0/isolation-benchmark.ts` | Explicit development benchmark | N Command | Same | No |

Since 1.0.46 no background path compiles C#. The scripts that still do are started by the owner: setup (`Install-OEPDesktop.ps1` for its progress bar, `Get-OEPDesktopGatewayChoice.ps1` for the saved gateway address, `OEP-Maintenance.ps1` for the checked archive reader, also during upgrade and rollback) and the folder dialog (`Pick-OEPLocalReference.ps1`). `tests/contract/no-unsigned-code.test.ts` holds that list and fails when a fifth script compiles.

## cmd.exe and indirect shell use

| Launch site | Trigger | Before and after | Runtime C# |
| --- | --- | --- | --- |
| `external-direct.ts`, including npm and vendor helper installs via `external-install.ts` | Helper probe, run or explicit install | `/d /s /c` for batch shims, hidden | No in cmd. Optional Job wrapper described above |
| `terminal-folder.ts` | User, agent or scheduled project command | `/d /s /c` for batch shims. Direct cmd leaves requested flags in place and adds `/s` when needed for `/c` or `/k`. Hidden | No in cmd |
| `project-terminal.ts`, `project-terminal-worker.mjs` | User opens an interactive project shell | ConPTY launches cmd with `/D` or PowerShell with `-NoLogo` | No in shell. Optional Job wrapper described above |
| `Start-OEP.ps1` | Development bootstrap when dependencies are missing | PowerShell invokes `npm.cmd ci --cache .phase0/npm-cache` | No |
| `Install OEP.cmd` | User double-clicks the portable installer | Windows opens the batch entry point. It calls the PowerShell installer above | No in cmd |
| `scripts/release/desktop.mjs` | Opt-in Authenticode signing on the build machine | Node's stock Windows shell wraps the configured signing command using `/d /s /c` | No |

The launcher supervisor, MCP bridge, MCP probe, and git and secret helpers also carry or filter `ComSpec` for children. Those references by themselves start no shell. PowerShell and cmd restrictions in `terminal-tools.ts` validate requested programs and flags. The Windows launch contract checks the first-party source for encoded arguments and limits process-level Bypass to the documented explicit entries.

## Release helpers

1.0.45 built two helper programs with a pinned compiler and shipped them in `vendor/oep`. On the company PCs Symantec Endpoint Protection flagged `oep-job-helper.exe` in the setup's temporary folder and quarantined it in the installed folder, which stopped an upgrade. An unsigned program that the endpoint product has never seen is judged by reputation whatever its source, so 1.0.46 ships none: the release build lists every program and library in the archive and fails on any that is not a pinned third-party file (`scripts/release/binary-allowlist.mjs`; the list is in DECISIONS). `OEP.exe`, which is Electron's executable with OEP's name and fuses written into it, and the setup program stay unsigned until OEP has a certificate; the Authenticode build hook is unchanged.

The isolated tests use synthetic sign-in, proxy and firewall fixtures. A monitored rollout on an affected workstation is still needed to confirm the endpoint product's verdict and domain sign-in.
