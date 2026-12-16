[CmdletBinding()]
param(
    [string]$Source,
    [Parameter(Mandatory)][string]$Log,
    [string]$PackageSha256,
    [string]$ManifestSha256,
    [string]$ReleaseVersion,
    [string]$ExtractTo,
    [switch]$CheckOnly,
    [switch]$LaunchInstalled,
    [string]$SetupDirectory,
    [switch]$DesktopShortcut,
    [switch]$Silent,
    [switch]$Repair,
    [ValidateSet('local','lan','remote')][string]$GatewayMode,
    [string]$GatewayPortFile,
    [string]$GatewayFirewallPendingFile,
    [string]$SetupFailureFile,
    [switch]$NativeWizard,
    [int]$InstallerLanguage,
    [long]$ProgressWindow,
    [string]$InstallRoot = "$env:LOCALAPPDATA\Programs\OEP",
    [string]$DataRoot = $(if ($env:OEP_DATA_DIR) { $env:OEP_DATA_DIR } else { "$env:LOCALAPPDATA\OEP" }),
    [switch]$EmbeddedGatewayConfig
)
# Bootstrap of the OEP desktop installer (setup.exe). It installs a first copy with
# Install-OEP.ps1, or upgrades an existing installation, including the browser flavor,
# with Upgrade-OEP.ps1, from an archive verified with the checksum embedded by the release build.
$ErrorActionPreference = 'Stop'
$utf8 = [Text.UTF8Encoding]::new($true)
$zh = if ($InstallerLanguage) { $InstallerLanguage -eq 1028 }
      else { [Globalization.CultureInfo]::CurrentUICulture.Name -like 'zh*' }
$progressCulture = [Globalization.CultureInfo]::GetCultureInfo($(if ($zh) { 'zh-TW' } else { 'en-US' }))
$interaction = if ($Silent) { 'silent' } else { 'interactive' }
if ($NativeWizard) {
    # The wizard keeps these files beside this script in its private directory.
    $GatewayPortFile = Join-Path $PSScriptRoot 'gateway-port.txt'
    $GatewayFirewallPendingFile = Join-Path $PSScriptRoot 'gateway-firewall-pending.txt'
    $SetupFailureFile = Join-Path $PSScriptRoot 'setup-failure.txt'
}
$GatewaySetupResultFile = if ($GatewayPortFile) {
    Join-Path ([IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($GatewayPortFile))) 'gateway-setup-result.txt'
}
# The pinned Unicode nsExec detects UTF-16LE on its pipe. Other callers receive UTF-8.
[Console]::OutputEncoding = if ($InstallerLanguage) { [Text.Encoding]::Unicode } else { $utf8 }
if ($ProgressWindow) {
    try {
        Add-Type -Namespace OEP -Name SetupProgress -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode)]
public static extern bool PostMessage(IntPtr window, uint message, UIntPtr position, IntPtr unused);
'@
    } catch { $ProgressWindow = 0 } # The details list still works if native progress is unavailable.
}

# Fixed messages and integer counts are the only maintenance output shown in NSIS.
# Positions reserve the first 25% for extraction. Optional steps can be skipped.
$progressPhases = @{
    'verify'        = @(1, 25, 30, 'Verifying the installation package SHA-256…', '正在核對安裝套件的 SHA-256…')
    'extract'       = @(2, 30, 30, 'Extract the verified release archive', '解開已核對的發行壓縮檔')
    'prepare'       = @(3, 50, 50, 'Check for an existing gateway', '檢查是否已有 Gateway')
    'gateway'       = @(3, 53, 53, 'Install or update the built-in LLM gateway', '安裝或更新內建 LLM Gateway')
    'inventory'     = @(4, 56, 63, 'Check the extracted file inventory and sizes', '核對解開的檔案清單及大小')
    'prepare-copy'  = @(4, 63, 63, 'Prepare the installation', '準備安裝')
    'stage'         = @(4, 64, 64, 'Stage the new release', '暫存新版本')
    'copy'          = @(4, 64, 66, 'Copy installation files', '複製安裝檔案')
    'staged'        = @(4, 66, 67, 'Check copied file inventory and sizes', '核對複製的檔案清單及大小')
    'app-stopped'   = @(4, 67, 67, 'OEP is closed during the upgrade and will reopen.', '升級期間 OEP 已關閉，完成後會重新開啟。')
    'installed'     = @(4, 67, 69, 'Check the file inventory and sizes of the previous version', '核對前一版的檔案清單及大小')
    'repair-check'  = @(4, 67, 68, 'Check installed files for repair', '檢查需要修復的已安裝檔案')
    'repair-copy'   = @(4, 68, 69, 'Stage files that need repair', '暫存需要修復的檔案')
    'backup'        = @(5, 69, 69, 'Back up data', '備份資料')
    'publish'       = @(5, 91, 91, 'Publish the version folder', '發布版本目錄')
    'publish-copy'  = @(5, 91, 91, 'Copy the release into a new staging folder', '將發行檔案複製到新的暫存目錄')
    'publish-verify' = @(5, 91, 91, 'Check the new staging folder inventory and sizes', '核對新暫存目錄的檔案清單及大小')
    'repair-apply'  = @(5, 91, 91, 'Replace files that need repair', '替換需要修復的檔案')
    'migrate'       = @(5, 92, 92, 'Migrate and reconcile data', '遷移並比對資料')
    'recover'       = @(5, 92, 92, 'Recover the previous version', '回復先前版本')
    'apply'         = @(6, 96, 96, 'Configure the gateway connection', '設定 Gateway 連線')
    'restart'       = @(6, 98, 98, 'Reopen OEP', '重新開啟 OEP')
    'lan-declined'  = @(6, 99, 99, 'Windows administrator approval was declined. The gateway was set up for this computer only.', '未取得 Windows 系統管理員核准。Gateway 已設為僅供這台電腦使用。')
    'complete'      = @(6, 99, 99, 'Installation complete', '安裝完成')
    'already-installed' = @(6, 100, 100, 'OEP is already installed, nothing to do.', '已安裝相同版本的 OEP，無須再安裝。')
}
$script:setupPosition = 0
$setupClock = [Diagnostics.Stopwatch]::StartNew()
function Write-SetupLog([string]$Text) {
    if (Test-Path Function:Add-OEPLog) { Add-OEPLog $Log $Text; return }
    if ($script:fallbackLogDisabled) { return }
    try { [IO.File]::AppendAllText($Log, $Text + [Environment]::NewLine, $utf8) }
    catch { $script:fallbackLogDisabled = $true }
}
function Write-SetupTiming([string]$Phase, [long]$Started) {
    Write-SetupLog "setup timing $Phase`: $($setupClock.ElapsedMilliseconds - $Started) ms"
}
function Write-SetupProgress([string]$Phase, [int]$Done = 0, [int]$Total = 0) {
    $step = $progressPhases[$Phase]
    if (!$step -or $Done -gt $Total) { return }
    $line = if ($zh) { "步驟 $($step[0])/6：$($step[4])" } else { "Step $($step[0])/6: $($step[3])" }
    $percent = 0
    if ($Total -gt 0) {
        $percent = if ($Done -eq $Total) { 100 } else { [Math]::Min(99, [Math]::Round(100.0 * $Done / $Total)) }
        $format = if ($zh) { ' {0:N0} / {1:N0}（{2}%）' } else { ' {0:N0} / {1:N0} ({2}%)' }
        if ($Phase -eq 'verify') { $line += " $percent%" }
        else { $line += [string]::Format($progressCulture, $format, $Done, $Total, $percent) }
    }
    Write-SetupLog $line
    [Console]::WriteLine($line)
    # PBM_SETPOS. NSIS owns the 0–120000 range for the duration of setup.
    $position = [uint32]($step[1] * 1200 + ($step[2] - $step[1]) * 12 * $percent)
    if ($ProgressWindow -and $position -gt $script:setupPosition) {
        $script:setupPosition = $position
        try { [void][OEP.SetupProgress]::PostMessage([IntPtr]$ProgressWindow, 0x402, [UIntPtr]::new($position), [IntPtr]::Zero) }
        catch { $script:ProgressWindow = 0 }
    }
}
function Test-SetupSecurityBlock([string]$Message, $LaunchCode) {
    $status = [int64]$LaunchCode -band 0xffffffffL
    if (($status -band 0xffff0000L) -eq 0x80070000L) { $status = $status -band 0xffffL }
    $status -in @(5,225,226,577,1260,0xc0000022L,0xc0000428L,0xc0000906L,0xc0000907L) -or
        ($Message -replace '\s+', ' ') -match 'contains a virus|virus (?:was )?detected|potentially unwanted|blocked by (?:the )?anti.?virus|防毒軟體.*(?:封鎖|阻擋)'
}
function Test-SetupExecutionPolicy([string]$Message) {
    ($Message -replace '\s+', ' ') -match 'running scripts is disabled|is not digitally signed|指令碼執行已停用|禁止執行指令碼|未經數位簽署|未經數位簽章'
}
function Write-SetupExecutionPolicy {
    Write-SetupFailure $(if ($zh) { 'PowerShell 執行原則阻止了 OEP 安裝指令碼。請聯絡 IT 確認執行原則。' }
        else { 'PowerShell execution policy blocked an OEP setup script. Ask your IT team to review the policy.' })
}
function Write-SetupSecurityBlock($Stage) {
    Write-SetupLog "$Stage blocked-by-security-software"
    $help = if ($zh) { '公司防毒軟體阻擋了 OEP 的背景工作。請聯絡 IT 確認阻擋原因，或更新至新版 OEP。' }
        else { 'Security software blocked an OEP background task. Ask your IT team to review the block or update OEP.' }
    Write-SetupLog $help
}
function Invoke-SetupScript($Shell, $Script, [string[]]$Arguments) {
    $started = $setupClock.ElapsedMilliseconds
    $path = Join-Path $payload "scripts\windows\$Script"
    $info = [Diagnostics.ProcessStartInfo]::new($Shell)
    # Only setup constructs these arguments. Quote paths with spaces for Windows process parsing.
    $tokens = @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned', '-File', $path) + $Arguments
    $info.Arguments = ($tokens | ForEach-Object {
        if ($_ -match '[\s"]') { '"' + ($_ -creplace '(\\*)"', '$1$1\"' -creplace '(\\+)$', '$1$1') + '"' }
        else { $_ }
    }) -join ' '
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $info.StandardOutputEncoding = [Text.UTF8Encoding]::new($false)
    $info.StandardErrorEncoding = [Text.UTF8Encoding]::new($false)
    Write-SetupLog "> $Script"
    try { $process = [Diagnostics.Process]::Start($info) }
    catch {
        for ($failure = $_.Exception; $failure; $failure = $failure.InnerException) {
            if (Test-SetupSecurityBlock $failure.Message $failure.NativeErrorCode) {
                Write-SetupLog $failure.Message
                Write-SetupSecurityBlock 'maintenance-child'
                return 1
            }
        }
        throw
    }
    try {
        $errors = $process.StandardError.ReadToEndAsync()
        while ($null -ne ($line = $process.StandardOutput.ReadLine())) {
            if ($line -cmatch '^OEP-PROGRESS ([a-z-]+) ([0-9]{1,9}) ([0-9]{1,9})$') {
                Write-SetupProgress $Matches[1] $Matches[2] $Matches[3]
            } elseif ($line -cmatch '^OEP-TIMING (validate|stage|stop|previous-version|backup|publish|migration|verify-backup|reconcile-and-select) ([0-9]{1,12})$') {
                Write-SetupLog "upgrade timing $($Matches[1]): $($Matches[2]) ms"
            } elseif ($line -ceq 'OEP-RESTART') {
                $script:restartRequested = $true
                $script:appStoppedAt = $setupClock.ElapsedMilliseconds
                Write-SetupProgress 'app-stopped'
            } elseif ($line -cnotmatch '^OEP-(?:PROGRESS|TIMING) ') {
                Write-SetupLog $line
            }
        }
        $process.WaitForExit()
        $errorText = $errors.GetAwaiter().GetResult()
        if ($errorText) {
            Write-SetupLog $errorText.TrimEnd()
            if ($process.ExitCode) {
                if (Test-SetupExecutionPolicy $errorText) { Write-SetupExecutionPolicy }
                elseif (Test-SetupSecurityBlock $errorText) { Write-SetupSecurityBlock 'maintenance-child' }
                else {
                    $reason = ($errorText -split '\r?\n' | Where-Object { $_ -cmatch '^【[^\p{Cc}】]+】[^\p{Cc}]+$' } | Select-Object -First 1)
                    $operation = if ($Script -ceq 'Upgrade-OEP.ps1') { 'Upgrade' } else { 'Installation' }
                    Write-SetupFailure $reason $operation
                }
            }
        }
        $process.ExitCode
    } finally {
        $process.Dispose()
        Write-SetupTiming 'maintenance-child' $started
    }
}
function Write-SetupFailure([string]$Reason, [string]$Operation = 'Setup') {
    if (!$Reason -or $Reason -ceq $script:maintenanceFailureDefault) { return }
    Write-SetupLog $Reason
    $display = $Reason
    if (!$zh -and $Reason -cmatch '^【(?<path>[^】]+)】(?<reason>.+)$') {
        $path = $Matches.path
        $display = switch -Regex ($Matches.reason) {
            '^ZIP 的 SHA-256' { 'The installation archive failed SHA-256 verification.'; break }
            '^另一項 OEP 維護作業' { 'Another OEP maintenance operation is in progress.'; break }
            '缺少|找不到' { "${Operation} could not find a required file or directory ($path)."; break }
            '含有連結|不安全的路徑' { "${Operation} found an unsafe path ($path)."; break }
            '檔案大小|SHA-256|清單' { "${Operation} found a file inventory or integrity problem ($path)."; break }
            '無法列出目錄|無法讀取|讀取.*失敗' { "${Operation} could not read the required data ($path)."; break }
            '解壓縮' { 'Setup could not extract the installation archive.'; break }
            '捷徑' { 'Setup could not update the Windows shortcuts.'; break }
            '備份|回退' { "${Operation} could not complete the backup or recovery step ($path)."; break }
            '遷移|資料庫|SQLite' { "${Operation} could not complete the database step ($path)."; break }
            default { if ($path -ne '.') { "${Operation} failed while processing $path." } }
        }
    }
    if (!$display) { return }
    [Console]::WriteLine($display)
    if ($SetupFailureFile) {
        try { [IO.File]::WriteAllText($SetupFailureFile, ($display -split '\r?\n')[0], [Text.UnicodeEncoding]::new($false, $false)) } catch { }
    }
}
function Read-SetupJson($Path) { [IO.File]::ReadAllText($Path, [Text.Encoding]::UTF8) | ConvertFrom-Json }

function Test-SetupJournalSettled {
    $journalPath = Join-Path $InstallRoot 'upgrade.journal.json'
    ![IO.File]::Exists($journalPath) -or (Read-SetupJson $journalPath).state -in @('committed','rolledBack')
}

# True when current.json names a version whose folder is missing or fails verification. Setup then installs
# as the first time: the version folder, current.json and the shortcuts. An interrupted upgrade is left to
# Upgrade-OEP.ps1, which recovers it from its journal.
function Test-SetupBrokenInstall {
    if ($null -ne $script:brokenInstall) { return $script:brokenInstall }
    $script:brokenInstall = $false
    if (![IO.File]::Exists($pointer) -or !(Test-SetupJournalSettled)) { return $false }
    $current = Read-SetupJson $pointer
    $started = $setupClock.ElapsedMilliseconds
    $state = Get-InstalledStateOEP $InstallRoot $current
    Write-SetupTiming 'installed-check' $started
    if ($state -cne 'intact') {
        $script:brokenInstall = $true
        Write-SetupLog "$(Write-InstalledStateOEP $current.version $state); reinstalling"
    }
    $script:brokenInstall
}

function Test-SetupAlreadyInstalled {
    if ($Repair -or !$ReleaseVersion -or !$ManifestSha256 -or ![IO.File]::Exists($pointer)) { return $false }
    $current = Read-SetupJson $pointer
    if ($current.version -cne $ReleaseVersion -or $current.manifestSha256 -cne $ManifestSha256) { return $false }
    (Test-SetupJournalSettled) -and !(Test-SetupBrokenInstall)
}

# The wizard asked before installing. Here the log records it, for silent installs too.
function Write-SetupElevation {
    $elevation = Get-ElevationOEP
    if (!$elevation) { return }
    $account = switch ($elevation) {
        'same' { 'the same account as the desktop' }
        'other' { 'another account than the desktop; OEP is installed in that account''s profile' }
        default { 'an account that could not be compared with the desktop' }
    }
    Write-SetupLog "warning: setup is running elevated (as administrator) for $account. OEP only needs normal user rights."
}

function Start-InstalledOEP {
    $current = Read-SetupJson $pointer
    [void](Version-OEP $current.version)
    $target = Root-OEP (Join-Path $InstallRoot $current.version)
    $launch = Get-OEPLaunch $target $DataRoot
    # Explorer's desktop view runs in Explorer's process. A new app then belongs to Explorer's process tree.
    $shell = New-Object -ComObject Shell.Application
    $handle = 0
    $desktop = $shell.Windows().FindWindowSW(0, 0, 8, [ref]$handle, 1)
    $desktop.Document.Application.ShellExecute($launch.executable, $launch.arguments, $target, 'open', 1)
}

function Restart-SetupOEP {
    if (!$script:restartRequested) { return $false }
    $script:restartRequested = $false
    try {
        $journalPath = Join-Path $InstallRoot 'upgrade.journal.json'
        if ([IO.File]::Exists($journalPath) -and (Read-SetupJson $journalPath).state -notin @('committed','rolledBack')) {
            return $false
        }
        Write-SetupProgress 'restart'
        Start-InstalledOEP
        Write-SetupTiming 'app-stopped-to-reopen-request' $script:appStoppedAt
        Write-SetupLog 'restart requested through Explorer'
        return $true
    } catch {
        Write-SetupLog 'OEP could not reopen through Explorer.'
        return $false
    }
}

function Invoke-GatewaySetup([string]$Root, [string]$Stage, [string[]]$Arguments, [string]$Fallback) {
    $started = $setupClock.ElapsedMilliseconds
    $allowed = @('detected', 'pack-absent', 'pack-invalid', 'pack-hash-mismatch', 'pack-extract-failed',
        'installer-missing', 'installer-ok', 'sign-in-pending', 'health-failed', 'copy-failed', 'port-busy',
        'installer-other', 'installer-timeout', 'handoff-missing', 'handoff-invalid', 'key-unavailable',
        'settings-failed', 'configured', 'select-model', 'models-failed', 'local-gateway-restarting', 'not-running', 'existing-kept',
        'builtin-installed', 'builtin-needs-upstream', 'builtin-sign-in-pending', 'builtin-lan-declined', 'builtin-lan-failed',
        'builtin-firewall-removal-pending',
        'builtin-config-invalid', 'builtin-unavailable', 'builtin-failed', 'builtin-port-busy',
        'builtin-render-failed', 'builtin-start-failed', 'builtin-models-failed',
        'builtin-current', 'builtin-refreshed', 'builtin-refresh-failed', 'builtin-not-ours',
        'connectors-saved', 'connectors-absent', 'connectors-invalid')
    $result = $Fallback
    try {
        $tool = Join-Path $Root 'scripts\windows\gateway-handoff.ts'
        $lines = @(Invoke-NodeOEP (Join-Path $Root 'OEP.exe') (@('--disable-warning=ExperimentalWarning', $tool, $Stage) + $Arguments) $Root)
        $output = @($lines | Where-Object { $_ -is [string] -and $allowed -ccontains $_ })
        foreach ($line in $lines) {
            if ($line -is [string] -and $line -cmatch '^firewall-removal-(removed|declined|failed|skipped|not-needed)(?: (rule-absent|rule-query-unavailable|silent-setup|defer-to-settings|uac-cancelled|command-unavailable|spawn-failed|blocked-by-security-software|timeout|helper-query-failed|helper-remove-failed|elevation-launch-failed|elevation-error-[0-9]{1,5}|helper-exit--?[0-9]{1,10}|verification-query-unavailable|rule-still-present))?$') {
                Write-SetupLog "gateway $line"
                if ($line -ceq 'firewall-removal-failed rule-query-unavailable') { $script:firewallQueryUnavailable = $true }
            } elseif ($line -is [string] -and $line -cmatch '^gateway-runtime-failure (wheel-list|python|wheel|package|helper|swap) (E[A-Z]{2,15}|sha256|path-too-long|layout|integrity|failed) ([A-Za-z0-9][A-Za-z0-9._+/-]{0,239}|-)$' -and
                $Matches[3] -notmatch '(^|/)\.\.(/|$)') {
                Write-SetupLog $line
                if ($Matches[2] -cmatch '^(EPERM|EACCES|EBUSY|ENOENT|integrity)$') {
                    Write-SetupLog $(if ($zh) { '安全軟體可能隔離、鎖定或修改了 Gateway 執行環境的檔案。請洽 IT 檢查此檔案的封鎖紀錄。' }
                        else { 'Security software may have quarantined, locked or changed a gateway runtime file. Ask your IT team to review blocks for this file.' })
                }
            } elseif ($line -is [string] -and $line -cmatch '^gateway-step (runtime|stop|port|settings|render|autostart|sign-in|start|models) (ok|failed|missing|invalid)(?: ([0-9]{4,5}) ([0-9]{1,2})| (readiness-timeout|port-in-use|wrong-port|not-owned|process-stopped|status-unavailable|blocked-by-security-software|no_kerberos_ticket|kerberos_rejected|no_token_issued|sign_in_tls_failed|sign_in_https_required|sign_in_proxy_failed|redirect_blocked|negotiate_not_offered|script_failed|unreadable_token|expired_token|not_windows|no_upstream|not_managed))?$') {
                $script:gatewayProgress = $true
                Write-SetupLog $line
                if ($Matches[1] -ceq 'sign-in') {
                    $script:gatewaySignInNeedsTicket = $Matches[2] -ceq 'failed' -and $Matches[5] -ceq 'no_kerberos_ticket'
                    $script:gatewaySignInBlocked = $Matches[2] -ceq 'failed' -and $Matches[5] -ceq 'blocked-by-security-software'
                    if ($script:gatewaySignInNeedsTicket) {
                        $help = if ($zh) { 'Windows 目前沒有公司網域登入憑證。請連上公司網路或 VPN，按 Win+L 鎖定電腦，重新登入 Windows 後，再在 OEP 的「模型提供者」按「登入並啟動」。' }
                            else { 'Windows has no company domain sign-in credentials. Connect to the company network or VPN, press Win+L to lock the PC, sign back in to Windows, then select Sign in and start in OEP LLM Provider settings.' }
                        Write-SetupLog $help
                    }
                }
                if ($script:gatewaySignInBlocked -and $Matches[1] -ceq 'sign-in') { Write-SetupSecurityBlock 'gateway sign-in' }
                if ($Matches[2] -cne 'ok' -and $Matches[1] -cne 'autostart') {
                    $script:gatewaySetupFailure = "$($Matches[1])-$($Matches[2])"
                } elseif ($Matches[1] -ceq 'models' -and $Matches[3] -and $Matches[4]) {
                    $port = [int]$Matches[3]
                    $count = [int]$Matches[4]
                    if ($port -ge 1024 -and $port -le 65535 -and $count -ge 1 -and $count -le 64) {
                        $script:gatewaySetupReady = @('ready', [string]$port, [string]$count)
                    }
                }
            }
        }
        if ($LASTEXITCODE -eq 0 -and $output.Count -eq 1) {
            $result = $output[0]
        }
    } catch { } # Gateway helpers report fixed codes only. Never relay their output or exceptions.
    Write-SetupLog "gateway $Stage $result"
    Write-SetupTiming "gateway-$Stage" $started
    $result
}

function Read-GatewayChoice {
    try {
        $tool = Join-Path $payload 'scripts\windows\gateway-handoff.ts'
        $result = @(Invoke-NodeOEP (Join-Path $payload 'OEP.exe') @(
            '--disable-warning=ExperimentalWarning', $tool, 'inspect', $gatewayConfigDirectory, $DataRoot, $interaction) $payload)
        if ($LASTEXITCODE -eq 0 -and $result.Count -eq 1 -and $result[0] -is [string]) {
            $choice = $result[0] | ConvertFrom-Json
            if ($choice.defaultMode -cin @('local', 'lan', 'remote')) { return $choice }
        }
    } catch { } # Setup can still use the default choice if inspection is unavailable.
}

function Read-BuiltinGatewayPort {
    try {
        $tool = Join-Path $payload 'scripts\windows\gateway-handoff.ts'
        $output = @(Invoke-NodeOEP (Join-Path $payload 'OEP.exe') @(
            '--disable-warning=ExperimentalWarning', $tool, 'builtin-port') $payload)
        if ($LASTEXITCODE -eq 0 -and $output.Count -eq 1 -and $output[0] -cmatch '^[0-9]{4,5}$') {
            $port = [int]$output[0]
            if ($port -ge 1024 -and $port -le 65535) { return $port }
        }
    } catch { } # Only a validated port number can leave the gateway helper.
}

$payload = $null
$writeSummary = !$LaunchInstalled
$maintenanceLoaded = $false
try {
    . "$PSScriptRoot/OEP-Maintenance.ps1"
    $maintenanceLoaded = $true
    if (!$ExtractTo) {
        $InstallRoot = Root-OEP $InstallRoot
        $DataRoot = Root-OEP $DataRoot
        Guard-OEP $InstallRoot
        Guard-OEP $DataRoot
        Separate-OEP $InstallRoot $DataRoot
        $pointer = Join-Path $InstallRoot 'current.json'
        if ($LaunchInstalled) { Start-InstalledOEP; exit 0 }
        Write-SetupElevation
        $alreadyInstalled = Test-SetupAlreadyInstalled
        if ($alreadyInstalled -and !$SetupDirectory) {
            Write-SetupProgress 'already-installed'
            Write-SetupLog 'exit 0'
            exit 0
        }
    }
    $gatewayConfigDirectory = $SetupDirectory
    if ($EmbeddedGatewayConfig -and $SetupDirectory -and ![IO.File]::Exists((Join-Path $SetupDirectory 'oep-gateway.json'))) {
        $gatewayConfigDirectory = $PSScriptRoot
    }
    if ($CheckOnly) { $writeSummary = $false; exit 10 }
    Write-SetupLog "OEP desktop setup $([DateTime]::Now.ToString('s'))"
    $archive = Root-OEP $Source
    $destination = if ($ExtractTo) { Root-OEP $ExtractTo }
        elseif ($archive -eq (Join-Path $PSScriptRoot 'release.zip')) { Root-OEP (Join-Path $PSScriptRoot 'payload') }
        else { Root-OEP (Join-Path ([IO.Path]::GetTempPath()) ('OEP-setup-' + [guid]::NewGuid().ToString('N'))) }
    Guard-OEP $destination
    Separate-OEP $archive $destination
    if ([IO.Directory]::Exists($destination)) { Fail-OEP '解壓縮目的地已存在。' $destination }
    $payload = $destination
    $SetupProgress = !$ExtractTo
    $MaintenanceProgressHandler = ${function:Write-SetupProgress}
    Expand-Release $archive $payload $PackageSha256 -SetupPhase 'verify'
    $release = Read-ReleaseManifestOEP $payload
    $manifest = $release.manifest
    if ($manifest.variant -cne 'desktop' -or ($ReleaseVersion -and $ReleaseVersion -cne $manifest.version) -or
        ($ManifestSha256 -and $ManifestSha256 -cne $release.hash)) {
        Write-SetupFailure $(if ($zh) { '這不是預期的 OEP 桌面版發行套件。' } else { 'The package does not match the expected OEP desktop release.' })
        exit 2
    }
    if ($ExtractTo) { exit 0 }
    $ReleaseVersion = $manifest.version
    $ManifestSha256 = $release.hash
    $alreadyInstalled = Test-SetupAlreadyInstalled
    if ($alreadyInstalled -and !$SetupDirectory) {
        Write-SetupProgress 'already-installed'
        Write-SetupLog 'exit 0'
        exit 0
    }
    $common = @('-Source', $payload, '-InstallRoot', $InstallRoot, '-DataRoot', $DataRoot, '-SetupProgress', '-VerifiedPayload')
    $broken = Test-SetupBrokenInstall
    if ($alreadyInstalled) {
        Write-SetupLog 'Matching OEP release. Reusing its installation during gateway setup.'
    } elseif ([IO.File]::Exists($pointer) -and !$broken) {
        $current = Read-SetupJson $pointer
        if ([version]$current.version -gt [version]$manifest.version) {
            Write-SetupFailure $(if ($zh) { "已安裝較新的 OEP $($current.version)。請使用回退工具回到舊版。" }
                else { "OEP $($current.version) is already installed. Use rollback to return to an older version." })
            exit 3
        }
        if (($current.version -ceq $manifest.version -and $current.manifestSha256 -cne $release.hash) -or
            ($Repair -and $current.version -cne $manifest.version)) {
            Fail-OEP '同版本修復須使用原版發行套件。' 'current.json'
        }
        # Upgrades back up, migrate and verify data with PowerShell 7, like a manual upgrade.
        $pwsh = Join-Path $env:ProgramFiles 'PowerShell\7\pwsh.exe'
        if (![IO.File]::Exists($pwsh)) {
            $pwsh = (Get-Command pwsh.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source
        }
        if (!$pwsh) {
            Write-SetupFailure $(if ($zh) { '升級需要 PowerShell 7。請先安裝 PowerShell 7，再執行安裝程式。' }
                else { 'An upgrade requires PowerShell 7. Install it and run setup again.' })
            exit 4
        }
        $arguments = $common
        if ($Repair) { $arguments += '-Repair' }
        $shell = $pwsh
        $script = 'Upgrade-OEP.ps1'
    } else {
        if ($broken) {
            # The same guards as an upgrade: never a downgrade, and a repair only of the version it names.
            $current = Read-SetupJson $pointer
            if ("$($current.version)" -cmatch '^\d+\.\d+\.\d+$' -and [version]$current.version -gt [version]$manifest.version) {
                Write-SetupFailure $(if ($zh) { "已安裝較新的 OEP $($current.version)。請使用回退工具回到舊版。" }
                    else { "OEP $($current.version) is already installed. Use rollback to return to an older version." })
                exit 3
            }
            $named = "$($current.version)" -cmatch '^\d+\.\d+\.\d+$'
            if ($Repair -and $named -and $current.version -cne $manifest.version) { Fail-OEP '同版本修復須使用原版發行套件。' 'current.json' }
            Write-SetupLog "Installing $($manifest.version) as a first installation, with its shortcuts."
        } elseif ($Repair) { Fail-OEP '找不到可修復的 OEP。' 'current.json' }
        $arguments = $common
        if ($DesktopShortcut) { $arguments += '-DesktopShortcut' }
        $shell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
        $script = 'Install-OEP.ps1'
    }
    $choice = $null
    $mode = 'keep'
    $allowLan = 'keep'
    $keepGateway = $false
    if ($SetupDirectory) {
        Write-SetupProgress 'prepare'
        $started = $setupClock.ElapsedMilliseconds
        $choice = Read-GatewayChoice
        Write-SetupTiming 'gateway-inspect' $started
        if (!$Silent -and $GatewayMode) {
            if (!$choice) { $choice = @{ defaultMode = 'local' } }
            $mode = $GatewayMode
        } elseif (!$Silent -and ([IO.File]::Exists($pointer) -or $choice.currentMode -or $choice.currentLan -or
            [IO.File]::Exists((Join-Path $DataRoot 'gateway-remote-setup.pending')))) {
            # Install can be confirmed before the wizard knows which mode to offer on this upgrade.
            $keepGateway = $true
        } elseif ($choice.presetMode -cin @('local', 'lan', 'remote')) {
            $mode = $choice.presetMode
        } elseif ($Silent -and $choice.hasSetupConfig -and (!$choice.currentMode -or $choice.currentMode -ceq 'local')) {
            $mode = if ($choice.currentLan) { 'lan' } else { 'local' }
        }
        Write-SetupLog "gateway choice $mode"
    }

    $prepared = $null
    $target = $null
    $builtin = $null
    $builtinPort = $null
    $builtinStatusPath = Join-Path $DataRoot 'gateway-builtin.status'
    $priorFirewallPending = $false
    if ($GatewayFirewallPendingFile -and [IO.File]::Exists($builtinStatusPath)) {
        try { $priorFirewallPending = ([IO.File]::ReadAllText($builtinStatusPath).Trim() -ceq 'builtin-firewall-removal-pending') } catch { }
    }
    $hasBuiltinPayload = [IO.File]::Exists((Join-Path $payload 'vendor\llm-gateway\wheels.json'))
    $localSelected = $mode -cin @('local', 'lan')
    if ($choice -and $localSelected) {
        $target = 'local'
        $prepared = 'pack-absent'
        $allowLan = if ($mode -ceq 'lan') { 'yes' } else { 'no' }
    } elseif ($choice -and $mode -ceq 'remote' -and $choice.currentMode -cne 'remote' -and $choice.existingLocal) {
        $target = 'existing'
        $prepared = 'detected'
    } elseif ($choice -and $mode -ceq 'keep' -and !$choice.currentMode -and !$keepGateway) {
        # Preserve the legacy sidecar-pack deployment when there is no active OEP connection or explicit preset.
        $prepared = Invoke-GatewaySetup $payload 'prepare' @($SetupDirectory) 'installer-other'
        if ($prepared -ceq 'pack-absent' -or ($prepared -ceq 'detected' -and $choice.installed -and !$choice.existingLocal)) {
            $target = 'local'
            if ($prepared -ceq 'pack-absent' -and $choice.legacyLanPreset) { $allowLan = 'yes' }
        }
    }

    if ($hasBuiltinPayload -and $target -ceq 'local') {
        Write-SetupProgress 'gateway'
        if ($choice.installed) {
            $start = if ($localSelected) { 'start' } else { 'keep' }
            $builtin = Invoke-GatewaySetup $payload 'refresh-builtin' @($payload, $allowLan, $start, $interaction, $gatewayConfigDirectory) 'builtin-refresh-failed'
        } else {
            $builtin = Invoke-GatewaySetup $payload 'install-builtin' @($payload, $gatewayConfigDirectory, $allowLan, [string]$manifest.version, $interaction) 'builtin-failed'
        }
        if ($builtin -cnotin @('builtin-unavailable', 'builtin-failed', 'builtin-port-busy')) {
            $prepared = 'installer-ok'
            $builtinPort = Read-BuiltinGatewayPort
        } elseif ($builtin -ceq 'builtin-port-busy') { $prepared = 'port-busy' }
    } elseif ($hasBuiltinPayload -and $choice.installed -and $mode -ceq 'keep' -and $choice.currentMode -ceq 'local') {
        Write-SetupProgress 'gateway'
        [void](Invoke-GatewaySetup $payload 'refresh-builtin' @($payload, 'keep', 'keep') 'builtin-refresh-failed')
    }

    $code = if ($alreadyInstalled) { 0 } else { Invoke-SetupScript $shell $script $arguments }
    if ($code -eq 0 -and $SetupDirectory) {
        try {
            $current = Read-SetupJson $pointer
            if ($current.version -ceq $manifest.version) {
                $installed = Join-Path $InstallRoot $manifest.version
                # Connectors: keep the company Google OAuth client of oep-gateway.json in the data folder.
                if ($gatewayConfigDirectory -and [IO.File]::Exists((Join-Path $gatewayConfigDirectory 'oep-gateway.json'))) {
                    $connectors = Invoke-GatewaySetup $installed 'save-connectors' @($gatewayConfigDirectory, $DataRoot) 'connectors-invalid'
                    Write-SetupLog "company connectors $connectors"
                }
                $handoffStatus = Join-Path $DataRoot 'gateway-handoff.status'
                $remoteSetup = Join-Path $DataRoot 'gateway-remote-setup.pending'
                $builtinSetup = Join-Path $DataRoot 'gateway-builtin-setup.pending'
                $stage = $null
                $readyToApply = !$script:gatewayProgress -or $script:gatewaySetupReady
                if ($readyToApply -and $prepared -and ($localSelected -or $mode -ceq 'remote' -or !$target -or $target -cne $choice.currentMode)) {
                    Write-SetupProgress 'apply'
                    # The handoff gets one attempt per data root. An explicit switch can select a verified local connection.
                    if ([IO.File]::Exists($handoffStatus)) {
                        Write-SetupLog 'gateway apply already-attempted'
                        if ($localSelected -or $target -ceq 'existing') {
                            $stage = Invoke-GatewaySetup $installed 'select-local' @($DataRoot, $target) 'settings-failed'
                            Write-SetupLog "gateway apply $stage"
                        }
                    } else {
                        $applyArgs = @($DataRoot, $prepared)
                        if ($target) { $applyArgs += $target }
                        $stage = Invoke-GatewaySetup $installed 'apply' $applyArgs 'settings-failed'
                    }
                } elseif ($prepared -and $script:gatewaySetupFailure) {
                    $stage = if ($script:gatewaySetupFailure -ceq 'sign-in-failed') { 'sign-in-pending' } else { 'not-running' }
                    Write-SetupLog "gateway apply $stage"
                }
                if ($stage) { [IO.File]::WriteAllText($handoffStatus, $stage) }
                $connected = $stage -cin @('configured', 'select-model', 'existing-kept')
                if ($script:gatewaySetupReady) {
                    Write-SetupLog $(if ($connected) { 'gateway-step apply ok' } else { 'gateway-step apply failed' })
                    if (!$connected) { $script:gatewaySetupFailure = 'apply-failed' }
                }
                if ($mode -ceq 'remote' -and !$connected -and $choice.currentMode -cne 'remote') {
                    [IO.File]::WriteAllText($remoteSetup, 'remote')
                } elseif ($localSelected -or $mode -ceq 'remote') {
                    [IO.File]::Delete($remoteSetup)
                }
                if (($localSelected -or $target -ceq 'local') -and $builtin) {
                    # The first launch verifies and adopts this explicit choice even if credential persistence failed in setup.
                    [IO.File]::WriteAllText($builtinSetup, 'local')
                } elseif ($localSelected -or $mode -ceq 'remote') { [IO.File]::Delete($builtinSetup) }
                if ($builtin) { [IO.File]::WriteAllText($builtinStatusPath, $builtin) }
            }
        } catch {
            Write-SetupLog 'gateway apply settings-failed'
            if ($script:gatewaySetupReady) { $script:gatewaySetupFailure = 'apply-failed' }
        }
    }
    if ((Restart-SetupOEP) -and $code -eq 0 -and $InstallerLanguage) { $code = 11 }
    $started = $setupClock.ElapsedMilliseconds
    Clear-OEPArtifact $payload -Directory
    $payload = $null
    Write-SetupTiming 'payload-cleanup' $started
    if ($code -in @(0,11)) {
        if ($GatewaySetupResultFile -and ($script:gatewaySetupFailure -or $script:gatewaySetupReady)) {
            $result = if ($script:gatewaySetupFailure -ceq 'sign-in-failed' -and $script:gatewaySignInNeedsTicket) { @('sign-in-no-ticket') }
                elseif ($script:gatewaySetupFailure -ceq 'sign-in-failed' -and $script:gatewaySignInBlocked) { @('sign-in-security-blocked') }
                elseif ($script:gatewaySetupFailure) { @($script:gatewaySetupFailure) } else { $script:gatewaySetupReady }
            try { [IO.File]::WriteAllLines($GatewaySetupResultFile, [string[]]$result, [Text.Encoding]::ASCII) } catch { }
        }
        if ($builtinPort -and $builtinPort -ne 4000) {
            $line = if ($zh) { "內建 LLM Gateway 連接埠 $builtinPort" } else { "Built-in LLM gateway port $builtinPort" }
            Write-SetupLog $line
            [Console]::WriteLine($line)
            if ($GatewayPortFile) { try { [IO.File]::WriteAllText($GatewayPortFile, [string]$builtinPort) } catch { } }
        }
        if ($builtin -ceq 'builtin-lan-declined') {
            Write-SetupProgress 'lan-declined'
            if ($InstallerLanguage -and !$Silent) { $code = if ($code -eq 11) { 14 } else { 13 } }
        }
        if ($GatewayFirewallPendingFile) {
            $firewallNotice = if ($builtin -ceq 'builtin-firewall-removal-pending') { 'pending' }
                elseif ($script:firewallQueryUnavailable -and ($choice.currentLan -or $choice.previouslySharedLan -or $priorFirewallPending -or $mode -ceq 'lan')) { 'unknown' }
            if ($firewallNotice) { try { [IO.File]::WriteAllText($GatewayFirewallPendingFile, $firewallNotice) } catch { } }
        }
        Write-SetupProgress 'complete'
        Write-SetupLog 'exit 0'
    }
    else { Write-SetupLog "exit $code" }
    exit $code
} catch {
    if ($LaunchInstalled) { $writeSummary = $true }
    Write-SetupLog $_.Exception.Message
    if (Test-SetupExecutionPolicy $_.Exception.Message) { Write-SetupExecutionPolicy }
    elseif (!$maintenanceLoaded) {
        Write-SetupFailure $(if ($zh) { '安裝程式無法載入 OEP 維護指令碼。' } else { 'Setup could not load the OEP maintenance script.' })
    } else { Write-SetupFailure $script:failure }
    Write-SetupLog "安裝程式無法完成：$($_.Exception.GetType().Name)"
    exit 1
} finally {
    if (!$ExtractTo -and $payload) { Clear-OEPArtifact $payload -Directory }
    [void](Restart-SetupOEP)
    if ($writeSummary) {
        $line = if ($zh) { "安裝紀錄：$Log" } else { "Setup log: $Log" }
        Write-SetupLog $line
        [Console]::WriteLine($line)
    }
    if ($SetupFailureFile -and ($script:fallbackLogDisabled -or ($script:disabledOepLogs -and $script:disabledOepLogs[$Log]))) {
        try { [IO.File]::WriteAllText("$SetupFailureFile.no-log", '') } catch { }
    }
}
