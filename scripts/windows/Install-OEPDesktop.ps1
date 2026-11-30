[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Source,
    [Parameter(Mandatory)][string]$Log,
    [string]$SetupDirectory,
    [switch]$DesktopShortcut,
    [string]$InstallRoot = "$env:LOCALAPPDATA\Programs\OEP",
    [string]$DataRoot = $(if ($env:OEP_DATA_DIR) { $env:OEP_DATA_DIR } else { "$env:LOCALAPPDATA\OEP" })
)
# Bootstrap of the OEP desktop installer (setup.exe). It installs a first copy with
# Install-OEP.ps1, or upgrades an existing installation, including the browser flavor,
# with Upgrade-OEP.ps1, from the release files that setup.exe extracted. Both scripts keep
# their own verification, backup, migration and rollback. Output goes to a UTF-8 log.
$ErrorActionPreference = 'Stop'
$utf8 = [Text.UTF8Encoding]::new($true)
function Write-SetupLog([string]$Text) { [IO.File]::AppendAllText($Log, $Text + [Environment]::NewLine, $utf8) }
function Quote-SetupOEP([string]$Value) { "'" + $Value.Replace("'", "''") + "'" }
function Invoke-SetupScript($Shell, $Script, [string[]]$Arguments) {
    $path = Join-Path $Source "scripts\windows\$Script"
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
        $output = $process.StandardOutput.ReadToEnd()
        $process.WaitForExit()
        if ($output) { Write-SetupLog $output.TrimEnd() }
        $errorText = $errors.GetAwaiter().GetResult()
        if ($errorText) { Write-SetupLog $errorText.TrimEnd() }
        $process.ExitCode
    } finally { $process.Dispose() }
}
function Read-SetupJson($Path) { [IO.File]::ReadAllText($Path, [Text.Encoding]::UTF8) | ConvertFrom-Json }

function Invoke-GatewaySetup([string]$Root, [string]$Stage, [string[]]$Arguments, [string]$Fallback) {
    $allowed = @('detected', 'pack-absent', 'pack-invalid', 'pack-hash-mismatch', 'pack-extract-failed',
        'installer-missing', 'installer-ok', 'sign-in-pending', 'health-failed', 'copy-failed', 'port-busy',
        'installer-other', 'installer-timeout', 'handoff-missing', 'handoff-invalid', 'key-unavailable',
        'settings-failed', 'configured', 'select-model', 'models-failed', 'local-gateway-restarting')
    $result = $Fallback
    try {
        . "$PSScriptRoot/OEP-Maintenance.ps1"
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

try {
    Write-SetupLog "OEP desktop setup $([DateTime]::Now.ToString('s'))"
    $manifest = Read-SetupJson (Join-Path $Source 'config\release.manifest.json')
    if ($manifest.variant -cne 'desktop') {
        Write-SetupLog '這不是 OEP 桌面版發行套件。'
        exit 2
    }
    $common = @('-Source', $Source, '-InstallRoot', $InstallRoot, '-DataRoot', $DataRoot)
    $pointer = Join-Path $InstallRoot 'current.json'
    if ([IO.File]::Exists($pointer)) {
        $current = Read-SetupJson $pointer
        if ([version]$current.version -gt [version]$manifest.version) {
            Write-SetupLog "已安裝較新的 OEP $($current.version)。若要回到舊版，請依同事指南執行回退。"
            exit 3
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
        if ([version]$current.version -eq [version]$manifest.version) { $arguments += '-AllowSameVersion' }
        $shell = $pwsh
        $script = 'Upgrade-OEP.ps1'
    } else {
        $arguments = $common
        if ($DesktopShortcut) { $arguments += '-DesktopShortcut' }
        $shell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
        $script = 'Install-OEP.ps1'
    }
    if ($SetupDirectory) { $prepared = Invoke-GatewaySetup $Source 'prepare' @($SetupDirectory) 'installer-other' }
    $code = Invoke-SetupScript $shell $script $arguments
    if ($code -eq 0 -and $SetupDirectory) {
        try {
            $current = Read-SetupJson $pointer
            if ($current.version -ceq $manifest.version) {
                $installed = Join-Path $InstallRoot $manifest.version
                $stage = Invoke-GatewaySetup $installed 'apply' @($DataRoot, $prepared) 'settings-failed'
                [IO.File]::WriteAllText((Join-Path $DataRoot 'gateway-handoff.status'), $stage)
            }
        } catch { Write-SetupLog 'gateway apply settings-failed' }
    }
    Write-SetupLog "exit $code"
    exit $code
} catch {
    Write-SetupLog "安裝程式無法完成：$($_.Exception.Message)"
    exit 1
}
