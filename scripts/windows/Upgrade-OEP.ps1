#requires -Version 7.0
[CmdletBinding(SupportsShouldProcess)]
param(
    [Parameter(Mandatory)][string]$Source,
    [string]$InstallRoot = "$env:LOCALAPPDATA\Programs\OEP",
    [string]$DataRoot = $(if ($env:OEP_DATA_DIR) { $env:OEP_DATA_DIR } else { "$env:LOCALAPPDATA\OEP" }),
    [Alias('AllowSameVersion')][switch]$Repair,
    [switch]$VerifiedPayload,
    [switch]$SetupProgress
)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
. "$PSScriptRoot/OEP-Maintenance.ps1"
. "$PSScriptRoot/OEP-Snapshot.ps1"
. "$PSScriptRoot/OEP-Upgrade.ps1"

$mutex = $null
$marker = $null
$scratch = $null
$stage = $null
$published = $false
$repairReady = $null
$recover = $false
$phaseClock = [Diagnostics.Stopwatch]::StartNew()
function Write-UpgradeTiming([string]$Phase) {
    if ($SetupProgress) { [Console]::WriteLine("OEP-TIMING $Phase $($phaseClock.ElapsedMilliseconds)") }
    $phaseClock.Restart()
}
try {
    $mutex = Lock-OEP
    $InstallRoot = Root-OEP $InstallRoot
    $DataRoot = Root-OEP $DataRoot
    Guard-OEP $InstallRoot
    Guard-OEP $DataRoot
    Separate-OEP $InstallRoot $DataRoot
    $script:failureLogRoot = $InstallRoot
    $journalPath = Root-OEP (Join-Path $InstallRoot 'upgrade.journal.json')
    $journal = Read-UpgradeJournal $journalPath $DataRoot
    if ($journal.state -in @('prepared','restoring')) {
        if ($PSCmdlet.ShouldProcess($InstallRoot, '回退中斷的升級')) {
            $marker = Root-OEP (Join-Path $InstallRoot 'upgrade.active')
            Check-OEP '寫入升級執行標記失敗。' $marker
            [IO.File]::WriteAllText($marker, '')
            Stopped-OEP $InstallRoot
            Write-MaintenanceProgress 'recover'
            Restore-Upgrade $InstallRoot $DataRoot $journalPath $journal
        }
        return
    }
    # A missing data folder (first run never finished, or removed by hand) is created empty: the upgrade then starts fresh data.
    if (![IO.Directory]::Exists($DataRoot)) { Check-OEP '建立 OEP 資料目錄失敗。' $DataRoot; [void][IO.Directory]::CreateDirectory($DataRoot) }
    $sourcePath = Root-OEP $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Source)
    Separate-OEP $sourcePath $InstallRoot
    Separate-OEP $sourcePath $DataRoot
    if ([IO.File]::Exists($sourcePath) -and ![IO.File]::Exists((Root-OEP (Join-Path (Split-Path $sourcePath) 'SHA256SUMS')))) {
        Fail-OEP '升級 ZIP 旁缺少 SHA256SUMS。' 'SHA256SUMS'
    }
    $scratch = Join-Path ([IO.Path]::GetTempPath()) ('OEP-release-' + [guid]::NewGuid())
    $release = Read-ReleaseOEP $sourcePath $scratch -SetupPhase 'verify' -VerifiedPayload:$VerifiedPayload
    $currentPath = Root-OEP (Join-Path $InstallRoot 'current.json')
    if (![IO.File]::Exists($currentPath)) { Fail-OEP '找不到已安裝的 OEP 版本。' $currentPath }
    $current = Read-OEP $currentPath
    $version = Version-OEP $current.version
    $sameVersion = $release.version -eq $version
    if ($release.version -lt $version -or ($sameVersion -and $release.hash -cne $current.manifestSha256) -or
        ($Repair -and !$sameVersion)) {
        Fail-OEP '升級需要較新版本。同版本修復須指定 -Repair 且發行清單相同。' $currentPath
    }
    # Backup, migration and rollback need the installed version. A folder deleted or replaced by hand is reinstalled
    # instead (setup or Install-OEP.ps1, data kept). Altered files are left to the verification below, which names
    # the file and the security-software hint, and a same-version repair still replaces them.
    $installedState = Get-InstalledStateOEP $InstallRoot $current
    if ($installedState -cin @('missing', 'manifest')) {
        [Console]::Out.WriteLine("$(Write-InstalledStateOEP $current.version $installedState).")
        Fail-OEP '目前版本的目錄遺失或損毀，無法備份與回退。請重新執行安裝程式，或改用 Install-OEP.ps1 重新安裝；資料會保留。' $currentPath
    }
    if ($sameVersion -and !$Repair) {
        Write-MaintenanceProgress 'already-installed'
        Write-Output 'OEP is already installed, nothing to do.'
        return
    }
    Check-Prerequisites $release
    $targetExists = $true
    if (!$Repair) {
        if ($WhatIfPreference) { [void](Read-InstalledRelease $InstallRoot $current -PreviewPythonCache -MetadataOnly) }
        $targetExists = Test-UpgradeTarget $InstallRoot $release
    }
    $target = Root-OEP (Join-Path $InstallRoot $release.manifest.version)
    $migration = 'scripts/windows/migrate-data.ts'
    if (![IO.File]::Exists((Entry-OEP $release.root $migration))) { Fail-OEP '新版缺少離線資料庫遷移程式。' $migration }
    if (!$PSCmdlet.ShouldProcess($target, '備份、遷移與升級 OEP')) { return }
    Write-UpgradeTiming 'validate'
    $id = [guid]::NewGuid().ToString('N')
    $stage = Root-OEP (Join-Path $InstallRoot ".install-$id")
    if (!$Repair) { Prepare-StagedReleaseOEP $release $stage }
    Write-UpgradeTiming 'stage'
    $marker = Root-OEP (Join-Path $InstallRoot 'upgrade.active')
    Check-OEP '寫入升級執行標記失敗。' $marker
    [IO.File]::WriteAllText($marker, '')
    Stop-UpgradeLauncher $InstallRoot $current
    Write-UpgradeTiming 'stop'
    if (!$Repair) {
        Write-MaintenanceProgress 'installed'
        [void](Read-InstalledRelease $InstallRoot $current -CleanPythonCache -MetadataOnly -SetupPhase 'installed')
    }
    $backupRoot = Root-OEP (Join-Path $InstallRoot 'upgrade-backups')
    if ($Repair) {
        $repairReady = Root-OEP (Join-Path $InstallRoot ".repair-ready-$id")
        $repairFiles = @(Stage-RepairOEP $release $target $repairReady)
    }
    Write-UpgradeTiming 'previous-version'
    Write-MaintenanceProgress 'backup'
    $backup = New-Backup $DataRoot $backupRoot $current.version
    $journal = @{
        format = 1; id = $id; state = 'prepared'; repair = [bool]$Repair; createdVersion = !$targetExists
        previous = $current; dataRoot = $DataRoot
        backup = $backup; backupHash = Hash-OEP (Join-Path $backup 'backup.manifest.json')
        next = @{ version = $release.manifest.version; manifestSha256 = $release.hash; installedAt = [DateTime]::UtcNow.ToString('o') }
    }
    if ($Repair) { $journal.repairFiles = $repairFiles }
    Write-UpgradeTiming 'backup'
    [void](Read-RollbackBackup $journal)
    Write-UpgradeTiming 'verify-backup'
    Write-OEP $journalPath $journal
    $recover = $true
    Interrupt-Upgrade 'backup'
    if ($Repair) { Complete-Repair $InstallRoot $journal }
    else {
        Publish-StagedReleaseOEP $release $target $stage
        $published = $true
    }
    Write-UpgradeTiming 'publish'
    Write-MaintenanceProgress 'migrate'
    $result = Invoke-OEPDataTool (Node-OEP $target) (Entry-OEP $target $migration) @($DataRoot) '新版資料庫遷移失敗。' $migration
    Check-OEP '解析遷移結果 JSON 失敗。' $migration
    $journal.migration = $result | ConvertFrom-Json -AsHashtable
    Write-OEP $journalPath $journal
    Write-UpgradeTiming 'migration'
    Interrupt-Upgrade 'migration'
    $reconciliation = 'scripts/windows/data-snapshot.mjs'
    [void](Invoke-OEPDataTool (Node-OEP $target) (Entry-OEP $target $reconciliation) @('reconcile-upgrade', $DataRoot, $backup) '升級比對失敗。' $reconciliation)
    Select-OEPVersion $InstallRoot $DataRoot $journal.next
    Write-UpgradeTiming 'reconcile-and-select'
    Log-OEP $InstallRoot 'UPGRADE OK'
    Check-OEP '移除升級執行標記失敗。' $marker
    [IO.File]::Delete($marker)
    $journal.state = 'committed'
    Write-OEP $journalPath $journal
    Write-Output "已升級至 $($journal.next.version)。資料比對通過。紀錄：$journalPath"
} catch {
    Report-OEPFailure '升級失敗'
    if ($journal) { Record-UpgradeFailure $journalPath $DataRoot '升級失敗' }
    if ($recover) {
        Write-MaintenanceProgress 'recover'
        [Console]::Error.WriteLine('【upgrade.journal.json】升級未完成，開始自動回退。')
        try {
            $journal = Read-UpgradeJournal $journalPath $DataRoot
            Restore-Upgrade $InstallRoot $DataRoot $journalPath $journal
        }
        catch {
            Report-OEPFailure '自動回退失敗'
            Record-UpgradeFailure $journalPath $DataRoot '自動回退失敗'
            [Console]::Error.WriteLine('【upgrade.journal.json】自動回退未完成。請重新執行回退。')
        }
    }
    exit 1
} finally {
    if (!$recover) { Clear-OEPArtifact $repairReady -Directory }
    Clear-OEPArtifact $scratch -Directory
    Clear-OEPArtifact $stage -Directory -BestEffort:$published
    Clear-OEPArtifact $marker
    Unlock-OEP $mutex
    if ($script:cleanupFailed) { exit 1 }
}
