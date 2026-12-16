[CmdletBinding(SupportsShouldProcess)]
param(
    [Parameter(Mandatory)][string]$Source,
    [string]$InstallRoot = "$env:LOCALAPPDATA\Programs\OEP",
    [string]$DataRoot = $(if ($env:OEP_DATA_DIR) { $env:OEP_DATA_DIR } else { "$env:LOCALAPPDATA\OEP" }),
    [switch]$DesktopShortcut,
    [switch]$AutoStart,
    [switch]$AllowDowngrade,
    [switch]$VerifiedPayload,
    [switch]$SetupProgress
)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
. "$PSScriptRoot/OEP-Maintenance.ps1"
$mutex = $null
$scratch = $null
$stage = $null
$published = $false
try {
    $mutex = Lock-OEP
    $InstallRoot = Root-OEP $InstallRoot
    $DataRoot = Root-OEP $DataRoot
    Guard-OEP $InstallRoot
    Guard-OEP $DataRoot
    Separate-OEP $InstallRoot $DataRoot
    $script:failureLogRoot = $InstallRoot
    $sourcePath = Root-OEP $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Source)
    if ([IO.Directory]::Exists($sourcePath) -and !$VerifiedPayload) {
        # The portable ZIP's Install OEP.cmd uses the archive retained next to its extracted folder.
        $portable = Read-OEP (Root-OEP (Join-Path $sourcePath 'config/release.manifest.json'))
        [void](Version-OEP $portable.version)
        $suffix = if ($portable.variant -cin @('desktop','bundled')) { '-' + $portable.variant }
        $name = "OEP-$($portable.version)-windows-x64$suffix.zip"
        $candidate = Join-Path $sourcePath $name
        if (![IO.File]::Exists($candidate)) { $candidate = Join-Path (Split-Path $sourcePath) $name }
        $sourcePath = Root-OEP $candidate
    }
    Separate-OEP $sourcePath $InstallRoot
    Separate-OEP $sourcePath $DataRoot
    Stopped-OEP $InstallRoot
    $scratch = Join-Path ([IO.Path]::GetTempPath()) ("OEP-release-" + [guid]::NewGuid())
    $release = Read-ReleaseOEP $sourcePath $scratch -SetupPhase 'verify' -VerifiedPayload:$VerifiedPayload
    Check-Prerequisites $release
    $manifest = $release.manifest
    $manifestHash = $release.hash
    $version = $release.version
    $currentPath = Root-OEP (Join-Path $InstallRoot 'current.json')
    $reinstall = $false
    if (Test-Path -LiteralPath $currentPath) {
        $current = Read-OEP $currentPath
        # A version folder deleted or altered by hand, or a record without a valid version, is not an installation:
        # install again as the first time. Only a known newer version blocks a downgrade.
        $state = Get-InstalledStateOEP $InstallRoot $current
        if ($state -cne 'pointer' -and $version -lt (Version-OEP $current.version) -and !$AllowDowngrade) {
            Fail-OEP '已安裝較新版本。若確定要降版，請加上 -AllowDowngrade。' $currentPath
        }
        if ($state -cne 'intact') {
            $reinstall = $true
            Write-Output "$(Write-InstalledStateOEP $current.version $state); reinstalling $($manifest.version)."
        } elseif ($version -eq (Version-OEP $current.version) -and $manifestHash -ceq $current.manifestSha256) {
            Write-MaintenanceProgress 'already-installed'
            Write-Output 'OEP is already installed, nothing to do.'
            return
        }
    }
    if (!$SetupProgress -and (Get-ElevationOEP)) {
        # Setup asked in its own window already. Run directly, ask here, defaulting to cancel.
        Write-Warning (Get-ElevationWarningOEP)
        $interactive = ($env:OEP_MAINTENANCE_TEST -eq '1' -and $env:OEP_TEST_ELEVATED) -or
            ([Environment]::UserInteractive -and ![Console]::IsInputRedirected)
        if ($interactive) {
            [Console]::Out.Write('輸入 Y 仍要繼續，直接按 Enter 取消。Type Y to continue anyway, or press Enter to cancel: ')
            if ("$([Console]::In.ReadLine())".Trim() -cnotin @('Y', 'y')) {
                Write-Output '已取消安裝。Installation cancelled.'
                exit 2
            }
        }
    }
    $target = Root-OEP (Join-Path $InstallRoot $manifest.version)
    if (!$PSCmdlet.ShouldProcess($target, '安裝 OEP')) { return }
    # Only the version current.json names, found broken above, is replaced. Another folder of this version must match.
    $replaceBroken = $reinstall -and $state -cne 'pointer' -and $current.version -ceq $manifest.version
    if ([IO.Directory]::Exists($target) -and !$replaceBroken) { Verify-StagedRelease $release $target }
    if ($reinstall) {
        # Keep the desktop shortcut and logon start the broken installation had, as an upgrade does.
        Check-OEP '檢查 OEP 捷徑或登入排程失敗。' 'current.json'
        $links = @(Links-OEP)
        if ($links.Count -gt 1 -and [IO.File]::Exists($links[1])) { $DesktopShortcut = [switch]$true }
        if ($env:OEP_MAINTENANCE_TEST -ne '1') {
            $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
            if (Get-ScheduledTask -TaskName "OEP-Logon-$sid" -ErrorAction SilentlyContinue) { $AutoStart = [switch]$true }
        }
    }

    Write-MaintenanceProgress 'prepare-copy'
    # Windows PowerShell 5.1 includes the staging name in its file path limit.
    $candidate = Root-OEP (Join-Path $InstallRoot ('.i-' + [IO.Path]::GetRandomFileName()))
    if (Test-Path -LiteralPath $candidate) { Fail-OEP '暫存安裝目錄已存在。請重新執行。' $candidate }
    $stage = $candidate
    Stage-ReleaseOEP $release $target $stage
    $published = $true
    Check-OEP '建立資料根目錄失敗。' $DataRoot
    [void][IO.Directory]::CreateDirectory($DataRoot)
    Publish-OEPShortcuts $target $DataRoot
    Write-OEP $currentPath @{
        version = $manifest.version
        installedAt = [DateTime]::UtcNow.ToString('o')
        manifestSha256 = $manifestHash
    }
    Write-Output 'OEP 安裝完成。請從開始功能表開啟 OEP。'
} catch {
    Report-OEPFailure '安裝失敗'
    exit 1
} finally {
    Clear-OEPArtifact $scratch -Directory
    Clear-OEPArtifact $stage -Directory -BestEffort:$published
    Unlock-OEP $mutex
    if ($script:cleanupFailed) { exit 1 }
}
