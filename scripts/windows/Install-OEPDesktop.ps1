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
    [int]$InstallerLanguage,
    [long]$ProgressWindow,
    [string]$InstallRoot = "$env:LOCALAPPDATA\Programs\OEP",
    [string]$DataRoot = $(if ($env:OEP_DATA_DIR) { $env:OEP_DATA_DIR } else { "$env:LOCALAPPDATA\OEP" })
)
# Bootstrap of the OEP desktop installer (setup.exe). It installs a first copy with
# Install-OEP.ps1, or upgrades an existing installation, including the browser flavor,
# with Upgrade-OEP.ps1, from an archive verified with the checksum embedded by the release build.
$ErrorActionPreference = 'Stop'
$utf8 = [Text.UTF8Encoding]::new($true)
$zh = if ($InstallerLanguage) { $InstallerLanguage -eq 1028 }
      else { [Globalization.CultureInfo]::CurrentUICulture.Name -like 'zh*' }
$progressCulture = [Globalization.CultureInfo]::GetCultureInfo($(if ($zh) { 'zh-TW' } else { 'en-US' }))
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
    'verify'        = @(1, 25, 25, 'Verify the release archive SHA-256', '核對發行壓縮檔的 SHA-256')
    'extract'       = @(2, 30, 30, 'Extract the verified release archive', '解開已核對的發行壓縮檔')
    'prepare'       = @(3, 50, 50, 'Check for an existing gateway', '檢查是否已有 Gateway')
    'gateway'       = @(3, 53, 53, 'Install or update the built-in LLM gateway', '安裝或更新內建 LLM Gateway')
    'inventory'     = @(4, 56, 63, 'Check the extracted file inventory and sizes', '核對解開的檔案清單及大小')
    'prepare-copy'  = @(4, 63, 63, 'Prepare the installation', '準備安裝')
    'installed'     = @(4, 63, 66, 'Check the file inventory and sizes of the previous version', '核對前一版的檔案清單及大小')
    'repair-check'  = @(4, 63, 67, 'Check installed files for repair', '檢查需要修復的已安裝檔案')
    'repair-copy'   = @(4, 67, 69, 'Stage files that need repair', '暫存需要修復的檔案')
    'backup'        = @(5, 69, 69, 'Back up data', '備份資料')
    'copy'          = @(5, 74, 84, 'Copy installation files', '複製安裝檔案')
    'stage'         = @(5, 84, 84, 'Move the release into place', '移入發行檔案')
    'staged'        = @(5, 84, 90, 'Check copied file inventory and sizes', '核對複製的檔案清單及大小')
    'publish'       = @(5, 91, 91, 'Publish the version folder', '發布版本目錄')
    'repair-apply'  = @(5, 91, 91, 'Replace files that need repair', '替換需要修復的檔案')
    'migrate'       = @(5, 92, 92, 'Migrate and reconcile data', '遷移並比對資料')
    'recover'       = @(5, 92, 92, 'Recover the previous version', '回復先前版本')
    'apply'         = @(6, 96, 96, 'Configure the gateway connection', '設定 Gateway 連線')
    'restart'       = @(6, 98, 98, 'Reopen OEP', '重新開啟 OEP')
    'complete'      = @(6, 99, 99, 'Installation complete', '安裝完成')
    'already-installed' = @(6, 100, 100, 'OEP is already installed, nothing to do.', '已安裝相同版本的 OEP，無須再安裝。')
}
$script:setupPosition = 0
function Write-SetupLog([string]$Text) { [IO.File]::AppendAllText($Log, $Text + [Environment]::NewLine, $utf8) }
function Write-SetupProgress([string]$Phase, [int]$Done = 0, [int]$Total = 0) {
    $step = $progressPhases[$Phase]
    if (!$step -or $Done -gt $Total) { return }
    $line = if ($zh) { "步驟 $($step[0])/6：$($step[4])" } else { "Step $($step[0])/6: $($step[3])" }
    $percent = 0
    if ($Total -gt 0) {
        $percent = if ($Done -eq $Total) { 100 } else { [Math]::Min(99, [Math]::Round(100.0 * $Done / $Total)) }
        $format = if ($zh) { ' {0:N0} / {1:N0}（{2}%）' } else { ' {0:N0} / {1:N0} ({2}%)' }
        $line += [string]::Format($progressCulture, $format, $Done, $Total, $percent)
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
function Quote-SetupOEP([string]$Value) { "'" + $Value.Replace("'", "''") + "'" }
function Invoke-SetupScript($Shell, $Script, [string[]]$Arguments) {
    $path = Join-Path $payload "scripts\windows\$Script"
    $call = '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); & ' + (Quote-SetupOEP $path) + ' ' +
        (($Arguments | ForEach-Object { if ($_ -like '-*') { $_ } else { Quote-SetupOEP $_ } }) -join ' ') + '; exit $LASTEXITCODE'
    $info = [Diagnostics.ProcessStartInfo]::new($Shell)
    $info.Arguments = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "' + $call.Replace('"', '\"') + '"'
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $info.StandardOutputEncoding = [Text.UTF8Encoding]::new($false)
    $info.StandardErrorEncoding = [Text.UTF8Encoding]::new($false)
    Write-SetupLog "> $Script"
    $process = [Diagnostics.Process]::Start($info)
    try {
        $errors = $process.StandardError.ReadToEndAsync()
        while ($null -ne ($line = $process.StandardOutput.ReadLine())) {
            if ($line -cmatch '^OEP-PROGRESS ([a-z-]+) ([0-9]{1,9}) ([0-9]{1,9})$') {
                Write-SetupProgress $Matches[1] $Matches[2] $Matches[3]
            } elseif ($line -ceq 'OEP-RESTART') {
                $script:restartRequested = $true
            } elseif ($line -cnotlike 'OEP-PROGRESS *') {
                Write-SetupLog $line
            }
        }
        $process.WaitForExit()
        $errorText = $errors.GetAwaiter().GetResult()
        if ($errorText) { Write-SetupLog $errorText.TrimEnd() }
        $process.ExitCode
    } finally { $process.Dispose() }
}
function Read-SetupJson($Path) { [IO.File]::ReadAllText($Path, [Text.Encoding]::UTF8) | ConvertFrom-Json }

function Test-SetupAlreadyInstalled {
    if ($Repair -or !$ReleaseVersion -or !$ManifestSha256 -or ![IO.File]::Exists($pointer)) { return $false }
    $current = Read-SetupJson $pointer
    if ($current.version -cne $ReleaseVersion -or $current.manifestSha256 -cne $ManifestSha256) { return $false }
    $journalPath = Join-Path $InstallRoot 'upgrade.journal.json'
    ![IO.File]::Exists($journalPath) -or (Read-SetupJson $journalPath).state -in @('committed','rolledBack')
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

function Invoke-GatewaySetup([string]$Root, [string]$Stage, [string[]]$Arguments, [string]$Fallback) {
    $allowed = @('detected', 'pack-absent', 'pack-invalid', 'pack-hash-mismatch', 'pack-extract-failed',
        'installer-missing', 'installer-ok', 'sign-in-pending', 'health-failed', 'copy-failed', 'port-busy',
        'installer-other', 'installer-timeout', 'handoff-missing', 'handoff-invalid', 'key-unavailable',
        'settings-failed', 'configured', 'select-model', 'models-failed', 'local-gateway-restarting', 'not-running', 'existing-kept',
        'builtin-installed', 'builtin-needs-upstream', 'builtin-sign-in-pending', 'builtin-lan-declined', 'builtin-lan-failed',
        'builtin-config-invalid', 'builtin-unavailable', 'builtin-failed',
        'builtin-current', 'builtin-refreshed', 'builtin-refresh-failed', 'builtin-not-ours')
    $result = $Fallback
    try {
        $tool = Join-Path $Root 'scripts\windows\gateway-handoff.ts'
        $output = @(Invoke-NodeOEP (Join-Path $Root 'OEP.exe') (@('--disable-warning=ExperimentalWarning', $tool, $Stage) + $Arguments) $Root |
            Where-Object { $_ -is [string] -and $allowed -ccontains $_ })
        if ($LASTEXITCODE -eq 0 -and $output.Count -eq 1) {
            $result = $output[0]
        }
    } catch { } # Gateway helpers report fixed codes only. Never relay their output or exceptions.
    Write-SetupLog "gateway $Stage $result"
    $result
}

# LAN access for the built-in gateway (DECISIONS 2026-11-30 "Optional LAN access for the built-in gateway"). Silent
# installs take allowLan from oep-gateway.json next to the setup file (default no); interactive installs ask once.
function Get-GatewayLanChoice([string]$Directory) {
    $preset = $false
    try {
        $path = Join-Path $Directory 'oep-gateway.json'
        if ([IO.File]::Exists($path)) {
            $value = (Read-SetupJson $path).allowLan
            if ($value -is [bool]) { $preset = $value }
        }
    } catch { }
    if ($Silent) { return $preset }
    try {
        Add-Type -AssemblyName System.Windows.Forms
        if ([Globalization.CultureInfo]::CurrentUICulture.Name -like 'zh*') {
            $title = 'OEP LLM Gateway'
            $text = "要讓同一個區域網路的其他電腦也能使用這台電腦的 LLM Gateway 嗎？`n`n" +
                "選「是」：Windows 會請你同意一次系統管理員權限，只對公司網域與私人網路上的同一子網路開放。其他電腦仍需要這台 Gateway 的金鑰。`n" +
                "選「否」：只有這台電腦可以使用（建議）。之後可以在 OEP 設定中更改。"
        } else {
            $title = 'OEP LLM gateway'
            $text = "Allow other computers on your local network to use this computer's LLM gateway?`n`n" +
                "Yes: Windows asks once for administrator approval, and only the same subnet on domain and private networks can connect. Other computers still need this gateway's key.`n" +
                "No: only this computer can use it (recommended). You can change this later in OEP Settings."
        }
        $owner = New-Object Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false }
        try {
            $default = if ($preset) { [Windows.Forms.MessageBoxDefaultButton]::Button1 } else { [Windows.Forms.MessageBoxDefaultButton]::Button2 }
            $answer = [Windows.Forms.MessageBox]::Show($owner, $text, $title, [Windows.Forms.MessageBoxButtons]::YesNo,
                [Windows.Forms.MessageBoxIcon]::Question, $default)
        } finally { $owner.Dispose() }
        return $answer -eq [Windows.Forms.DialogResult]::Yes
    } catch { return $preset }
}

$payload = $null
$writeSummary = !$LaunchInstalled
try {
    . "$PSScriptRoot/OEP-Maintenance.ps1"
    if (!$ExtractTo) {
        $InstallRoot = Root-OEP $InstallRoot
        $DataRoot = Root-OEP $DataRoot
        Guard-OEP $InstallRoot
        Guard-OEP $DataRoot
        Separate-OEP $InstallRoot $DataRoot
        $pointer = Join-Path $InstallRoot 'current.json'
        if ($LaunchInstalled) { Start-InstalledOEP; exit 0 }
        if (Test-SetupAlreadyInstalled) {
            Write-SetupProgress 'already-installed'
            Write-SetupLog 'exit 0'
            exit 0
        }
    }
    if ($CheckOnly) { $writeSummary = $false; exit 10 }
    Write-SetupLog "OEP desktop setup $([DateTime]::Now.ToString('s'))"
    $archive = Root-OEP $Source
    $payload = if ($ExtractTo) { Root-OEP $ExtractTo }
        else { Root-OEP (Join-Path ([IO.Path]::GetTempPath()) ('OEP-setup-' + [guid]::NewGuid().ToString('N'))) }
    Guard-OEP $payload
    Separate-OEP $archive $payload
    if ([IO.Directory]::Exists($payload)) { Fail-OEP '解壓縮目的地已存在。' $payload }
    $SetupProgress = !$ExtractTo
    $MaintenanceProgressHandler = ${function:Write-SetupProgress}
    Expand-Release $archive $payload $PackageSha256 -SetupPhase 'verify'
    $release = Read-ReleaseManifestOEP $payload
    $manifest = $release.manifest
    if ($manifest.variant -cne 'desktop' -or ($ReleaseVersion -and $ReleaseVersion -cne $manifest.version) -or
        ($ManifestSha256 -and $ManifestSha256 -cne $release.hash)) {
        Write-SetupLog '這不是 OEP 桌面版發行套件。'
        exit 2
    }
    if ($ExtractTo) { exit 0 }
    $ReleaseVersion = $manifest.version
    $ManifestSha256 = $release.hash
    if (Test-SetupAlreadyInstalled) {
        Write-SetupProgress 'already-installed'
        Write-SetupLog 'exit 0'
        exit 0
    }
    $common = @('-Source', $payload, '-InstallRoot', $InstallRoot, '-DataRoot', $DataRoot, '-SetupProgress', '-VerifiedPayload')
    if ([IO.File]::Exists($pointer)) {
        $current = Read-SetupJson $pointer
        if ([version]$current.version -gt [version]$manifest.version) {
            Write-SetupLog "已安裝較新的 OEP $($current.version)。若要回到舊版，請依同事指南執行回退。"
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
            Write-SetupLog '升級既有的 OEP 需要 PowerShell 7。請先安裝 PowerShell 7，再重新執行安裝程式。'
            exit 4
        }
        $arguments = $common
        if ($Repair) { $arguments += '-Repair' }
        $shell = $pwsh
        $script = 'Upgrade-OEP.ps1'
    } else {
        if ($Repair) { Fail-OEP '找不到可修復的 OEP。' 'current.json' }
        $arguments = $common
        if ($DesktopShortcut) { $arguments += '-DesktopShortcut' }
        $shell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
        $script = 'Install-OEP.ps1'
    }
    if ($SetupDirectory) {
        Write-SetupProgress 'prepare'
        $prepared = Invoke-GatewaySetup $payload 'prepare' @($SetupDirectory) 'installer-other'
    }
    # No gateway and no gateway pack: install OEP's built-in gateway when this release carries it.
    $builtin = $null
    if ($SetupDirectory -and $prepared -ceq 'pack-absent' -and
        [IO.File]::Exists((Join-Path $payload 'vendor\llm-gateway\wheels.json'))) {
        Write-SetupProgress 'gateway'
        $lan = if (Get-GatewayLanChoice $SetupDirectory) { 'yes' } else { 'no' }
        $builtin = Invoke-GatewaySetup $payload 'install-builtin' @($payload, $SetupDirectory, $lan, [string]$manifest.version) 'builtin-failed'
        if ($builtin -cne 'builtin-unavailable' -and $builtin -cne 'builtin-failed') { $prepared = 'installer-ok' }
    } elseif ($SetupDirectory -and $prepared -ceq 'detected' -and
        [IO.File]::Exists((Join-Path $payload 'vendor\llm-gateway\wheels.json'))) {
        # An upgrade keeps OEP's own gateway current; other gateways are left alone. Logged only.
        Write-SetupProgress 'gateway'
        [void](Invoke-GatewaySetup $payload 'refresh-builtin' @($payload) 'builtin-refresh-failed')
    }
    $code = Invoke-SetupScript $shell $script $arguments
    if ($code -eq 0 -and $SetupDirectory) {
        Write-SetupProgress 'apply'
        try {
            $current = Read-SetupJson $pointer
            if ($current.version -ceq $manifest.version) {
                $installed = Join-Path $InstallRoot $manifest.version
                $handoffStatus = Join-Path $DataRoot 'gateway-handoff.status'
                # A recorded attempt belongs to this data root. Later detection is an explicit workbench action.
                if ([IO.File]::Exists($handoffStatus)) {
                    Write-SetupLog 'gateway apply already-attempted'
                } else {
                    $stage = Invoke-GatewaySetup $installed 'apply' @($DataRoot, $prepared) 'settings-failed'
                    [IO.File]::WriteAllText($handoffStatus, $stage)
                }
                if ($builtin) { [IO.File]::WriteAllText((Join-Path $DataRoot 'gateway-builtin.status'), $builtin) }
            }
        } catch { Write-SetupLog 'gateway apply settings-failed' }
    }
    Clear-OEPArtifact $payload -Directory
    $payload = $null
    if ($restartRequested) {
        $journalPath = Join-Path $InstallRoot 'upgrade.journal.json'
        try {
            if (![IO.File]::Exists($journalPath) -or (Read-SetupJson $journalPath).state -in @('committed','rolledBack')) {
                Write-SetupProgress 'restart'
                Start-InstalledOEP
                Write-SetupLog 'restart requested through Explorer'
                if ($code -eq 0 -and $InstallerLanguage) { $code = 11 }
            }
        } catch { Write-SetupLog 'OEP could not reopen through Explorer.' }
    }
    if ($code -in @(0,11)) { Write-SetupProgress 'complete'; Write-SetupLog 'exit 0' }
    else { Write-SetupLog "exit $code" }
    exit $code
} catch {
    if ($LaunchInstalled) { $writeSummary = $true }
    if ($script:failure) { Write-SetupLog $script:failure }
    Write-SetupLog "安裝程式無法完成：$($_.Exception.GetType().Name)"
    exit 1
} finally {
    if (!$ExtractTo -and $payload) { Clear-OEPArtifact $payload -Directory }
    if ($writeSummary) {
        $line = if ($zh) { "安裝紀錄：$Log" } else { "Setup log: $Log" }
        Write-SetupLog $line
        [Console]::WriteLine($line)
    }
}
