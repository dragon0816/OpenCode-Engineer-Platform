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
    [string]$GatewayPortFile,
    [string]$GatewayFirewallPendingFile,
    [int]$InstallerLanguage,
    [long]$SetupWindow,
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
$interaction = if ($Silent) { 'silent' } else { 'interactive' }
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
    'lan-declined'  = @(6, 99, 99, 'Windows administrator approval was declined. The gateway was set up for this computer only.', '未取得 Windows 系統管理員核准。Gateway 已設為僅供這台電腦使用。')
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
        'builtin-firewall-removal-pending',
        'builtin-config-invalid', 'builtin-unavailable', 'builtin-failed', 'builtin-port-busy',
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

function Read-GatewayChoice {
    try {
        $tool = Join-Path $payload 'scripts\windows\gateway-handoff.ts'
        $result = @(Invoke-NodeOEP (Join-Path $payload 'OEP.exe') @(
            '--disable-warning=ExperimentalWarning', $tool, 'inspect', $SetupDirectory, $DataRoot, $interaction) $payload)
        if ($LASTEXITCODE -eq 0 -and $result.Count -eq 1 -and $result[0] -is [string]) {
            $choice = $result[0] | ConvertFrom-Json
            if ($choice.defaultMode -cin @('local', 'lan', 'remote')) { return $choice }
        }
    } catch { } # The inspection result is for this dialog only.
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

function Show-GatewayChoice($Choice) {
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -ReferencedAssemblies System.Windows.Forms -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Windows.Forms;
namespace OEP {
    public sealed class SetupOwner : IWin32Window {
        public SetupOwner(IntPtr handle) { Handle = handle; }
        public IntPtr Handle { get; private set; }
        [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr window);
        [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
    }
}
'@
    $owner = if ([OEP.SetupOwner]::IsWindow([IntPtr]$SetupWindow)) { [OEP.SetupOwner]::new([IntPtr]$SetupWindow) }
    $form = [Windows.Forms.Form]@{
        Text = $(if ($zh) { '選擇 LLM Gateway' } else { 'Choose an LLM gateway' })
        AutoSize = $true; AutoSizeMode = 'GrowAndShrink'; AutoScaleMode = 'Dpi'
        FormBorderStyle = 'FixedDialog'; MaximizeBox = $false; MinimizeBox = $false
        StartPosition = $(if ($owner) { 'CenterParent' } else { 'CenterScreen' })
        TopMost = $true; ShowInTaskbar = $true
    }
    $form.Add_Shown({ $this.Activate(); [void][OEP.SetupOwner]::SetForegroundWindow($this.Handle) })
    try {
        $layout = [Windows.Forms.FlowLayoutPanel]@{
            AutoSize = $true; AutoSizeMode = 'GrowAndShrink'; FlowDirection = 'TopDown'
            WrapContents = $false; Dock = 'Fill'; Padding = [Windows.Forms.Padding]::new(18)
        }
        $localText = if ($zh) { '安裝 OEP 內建的 LLM Gateway，僅供這台電腦使用' }
        else { 'Install the built-in OEP LLM gateway for this computer only' }
        $local = [Windows.Forms.RadioButton]@{ AutoSize = $true; Text = $localText }
        $layout.Controls.Add($local)
        $localDetail = [Windows.Forms.Label]@{
            AutoSize = $true; MaximumSize = [Drawing.Size]::new(490, 0)
            Margin = [Windows.Forms.Padding]::new(23, 0, 3, 12)
            Text = $(if ($Choice.currentLan -or $Choice.firewallOpen) {
                    if ($zh) { 'Gateway 會改為只在這台電腦上監聽。Windows 可能會要求系統管理員核准，以移除防火牆規則。' }
                    else { 'The gateway will listen on this computer only. Windows may ask for administrator approval to remove the firewall rule.' }
                } elseif ($zh) { '無須系統管理員權限，也不會變更防火牆。' }
                else { 'No firewall changes or administrator approval needed.' })
        }
        $layout.Controls.Add($localDetail)

        $lanText = if ($zh) { '安裝 OEP 內建的 LLM Gateway，並透過區域網路分享' }
        else { 'Install the built-in OEP LLM gateway and share it on the local network' }
        $lan = [Windows.Forms.RadioButton]@{ AutoSize = $true; Text = $lanText }
        $layout.Controls.Add($lan)
        $lanDetail = [Windows.Forms.Label]@{
            AutoSize = $true; MaximumSize = [Drawing.Size]::new(490, 0)
            Margin = [Windows.Forms.Padding]::new(23, 0, 3, 12)
            Text = $(if ($zh) { 'Windows 會要求一次系統管理員核准，以開放同一子網路的防火牆存取。其他電腦仍需要 Gateway 金鑰。若未核准，Gateway 僅供本機使用。' }
            else { 'Windows asks once for administrator approval to open the firewall for the same subnet. Other computers still need the gateway key. If approval is declined, the gateway is available on this computer only.' })
        }
        $layout.Controls.Add($lanDetail)

        $remoteText = if ($zh) { '不安裝 Gateway，使用現有的 Gateway（這台電腦上的，或由另一台電腦分享的）' }
        else { 'Do not install; use an existing gateway (on this computer or shared by another computer)' }
        $remote = [Windows.Forms.RadioButton]@{ AutoSize = $true; Text = $remoteText; UseMnemonic = $false }
        $layout.Controls.Add($remote)
        $remoteDetail = [Windows.Forms.Label]@{
            AutoSize = $true; MaximumSize = [Drawing.Size]::new(490, 0)
            Margin = [Windows.Forms.Padding]::new(23, 0, 3, 12)
            Text = $(if ($Choice.existingLocal) {
                if ($zh) { 'OEP 偵測到這台電腦上已有的 Gateway，會自動使用它。' }
                else { 'OEP found an existing gateway on this computer and will connect to it automatically.' }
            } elseif ($Choice.currentMode -ceq 'remote') {
                if ($zh) { 'OEP 會保留目前的遠端 Gateway 連線。' }
                else { 'OEP will keep your current remote gateway connection.' }
            } elseif ($zh) { '首次開啟 OEP 時，會自動開啟 Gateway 設定，讓你輸入網址。金鑰為選填。' }
            else { 'OEP opens Gateway settings on first start so you can enter the address and an optional key.' })
        }
        $layout.Controls.Add($remoteDetail)
        $buttons = [Windows.Forms.FlowLayoutPanel]@{
            AutoSize = $true; FlowDirection = 'RightToLeft'; Dock = 'Fill'; Margin = [Windows.Forms.Padding]::new(0, 12, 0, 0)
        }
        $next = [Windows.Forms.Button]@{
            AutoSize = $true; DialogResult = 'OK'; Text = $(if ($zh) { '繼續' } else { 'Continue' })
        }
        $cancel = [Windows.Forms.Button]@{
            AutoSize = $true; DialogResult = 'Cancel'; Text = $(if ($zh) { '取消' } else { 'Cancel' })
        }
        $buttons.Controls.Add($next)
        $buttons.Controls.Add($cancel)
        $layout.Controls.Add($buttons)
        $form.Controls.Add($layout)
        $form.AcceptButton = $next
        $form.CancelButton = $cancel
        switch ($Choice.defaultMode) {
            'remote' { $remote.Checked = $true; $form.ActiveControl = $remote }
            'lan' { $lan.Checked = $true; $form.ActiveControl = $lan }
            default { $local.Checked = $true; $form.ActiveControl = $local }
        }
        $result = if ($owner) { $form.ShowDialog($owner) } else { $form.ShowDialog() }
        if ($result -ne [Windows.Forms.DialogResult]::OK) { return }
        if ($remote.Checked) { 'remote' } elseif ($lan.Checked) { 'lan' } else { 'local' }
    } finally { $form.Dispose() }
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
    $choice = $null
    $mode = 'keep'
    $allowLan = 'keep'
    if ($SetupDirectory) {
        Write-SetupProgress 'prepare'
        $choice = Read-GatewayChoice
        if ($choice -and !$Silent) {
            try {
                $answer = Show-GatewayChoice $choice
                if (!$answer) { Write-SetupLog 'gateway choice cancelled'; exit 12 }
                $mode = $answer
            } catch {
                $choice = $null
                Write-SetupLog 'gateway choice unavailable'
            }
        } elseif ($choice.presetMode -cin @('local', 'lan', 'remote')) {
            $mode = $choice.presetMode
        }
        Write-SetupLog "gateway choice $mode"
    }

    $prepared = $null
    $target = $null
    $builtin = $null
    $builtinPort = $null
    $hasBuiltinPayload = [IO.File]::Exists((Join-Path $payload 'vendor\llm-gateway\wheels.json'))
    $localSelected = $mode -cin @('local', 'lan')
    if ($choice -and $localSelected) {
        $target = 'local'
        $prepared = 'pack-absent'
        $allowLan = if ($mode -ceq 'lan') { 'yes' } else { 'no' }
    } elseif ($choice -and $mode -ceq 'remote' -and $choice.existingLocal) {
        $target = 'existing'
        $prepared = 'detected'
    } elseif ($choice -and $mode -ceq 'keep' -and !$choice.currentMode) {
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
            $builtin = Invoke-GatewaySetup $payload 'refresh-builtin' @($payload, $allowLan, $start, $interaction, $SetupDirectory) 'builtin-refresh-failed'
        } else {
            $builtin = Invoke-GatewaySetup $payload 'install-builtin' @($payload, $SetupDirectory, $allowLan, [string]$manifest.version, $interaction) 'builtin-failed'
        }
        if ($builtin -cnotin @('builtin-unavailable', 'builtin-failed', 'builtin-port-busy')) {
            $prepared = 'installer-ok'
            $builtinPort = Read-BuiltinGatewayPort
        } elseif ($builtin -ceq 'builtin-port-busy') { $prepared = 'port-busy' }
    } elseif ($hasBuiltinPayload -and $choice.installed -and $mode -ceq 'keep' -and $choice.currentMode -ceq 'local') {
        Write-SetupProgress 'gateway'
        [void](Invoke-GatewaySetup $payload 'refresh-builtin' @($payload, 'keep', 'keep') 'builtin-refresh-failed')
    }

    $code = Invoke-SetupScript $shell $script $arguments
    if ($code -eq 0 -and $SetupDirectory) {
        try {
            $current = Read-SetupJson $pointer
            if ($current.version -ceq $manifest.version) {
                $installed = Join-Path $InstallRoot $manifest.version
                $handoffStatus = Join-Path $DataRoot 'gateway-handoff.status'
                $remoteSetup = Join-Path $DataRoot 'gateway-remote-setup.pending'
                $builtinSetup = Join-Path $DataRoot 'gateway-builtin-setup.pending'
                $stage = $null
                if ($prepared -and ($localSelected -or $mode -ceq 'remote' -or !$target -or $target -cne $choice.currentMode)) {
                    Write-SetupProgress 'apply'
                    # The handoff gets one attempt per data root. An explicit switch can select a verified local connection.
                    if ([IO.File]::Exists($handoffStatus)) {
                        Write-SetupLog 'gateway apply already-attempted'
                        if ($localSelected -or $target -ceq 'existing') {
                            $stage = Invoke-GatewaySetup $installed 'select-local' @($DataRoot, $target) 'settings-failed'
                        }
                    } else {
                        $applyArgs = @($DataRoot, $prepared)
                        if ($target) { $applyArgs += $target }
                        $stage = Invoke-GatewaySetup $installed 'apply' $applyArgs 'settings-failed'
                        [IO.File]::WriteAllText($handoffStatus, $stage)
                    }
                }
                $connected = $stage -cin @('configured', 'select-model', 'existing-kept')
                if ($mode -ceq 'remote' -and !$connected -and $choice.currentMode -cne 'remote') {
                    [IO.File]::WriteAllText($remoteSetup, 'remote')
                } elseif ($localSelected -or $mode -ceq 'remote') {
                    [IO.File]::Delete($remoteSetup)
                }
                if (($localSelected -or $target -ceq 'local') -and !$connected -and $builtin) {
                    [IO.File]::WriteAllText($builtinSetup, 'local')
                } elseif ($localSelected -or $mode -ceq 'remote') { [IO.File]::Delete($builtinSetup) }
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
    if ($code -in @(0,11)) {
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
        if ($builtin -ceq 'builtin-firewall-removal-pending' -and $GatewayFirewallPendingFile) {
            try { [IO.File]::WriteAllText($GatewayFirewallPendingFile, 'pending') } catch { }
        }
        Write-SetupProgress 'complete'
        Write-SetupLog 'exit 0'
    }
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
