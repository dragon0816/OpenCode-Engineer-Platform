[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Source,
    [Parameter(Mandatory)][string]$Log,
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
        $code = Invoke-SetupScript $pwsh 'Upgrade-OEP.ps1' $arguments
    } else {
        $arguments = $common
        if ($DesktopShortcut) { $arguments += '-DesktopShortcut' }
        $code = Invoke-SetupScript (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe') 'Install-OEP.ps1' $arguments
    }
    Write-SetupLog "exit $code"
    exit $code
} catch {
    Write-SetupLog "安裝程式無法完成：$($_.Exception.Message)"
    exit 1
}
