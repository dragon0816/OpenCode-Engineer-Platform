function Clear-InstalledPythonCache($InstallRoot, $Target, $Files) {
    # Bytecode caches appear when the bundled Python runs from the version folder (runtime and workers, e.g. a manual
    # gateway CLI run). They are never part of the release and must not block an upgrade.
    $roots = @('vendor/python', 'workers') | ForEach-Object { Root-OEP (Join-Path $Target $_) } | Where-Object { [IO.Directory]::Exists($_) }
    if (!$roots) { return }

    $listed = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    foreach ($entry in $Files) { [void]$listed.Add((Entry-OEP $Target $entry.path)) }
    # Enumerate before deleting anything so links fail closed. Directories are visited after their children.
    $items = @($roots | ForEach-Object { Tree-OEP $_ $Target -IncludeDirectories })
    $removed = 0
    foreach ($item in $items) {
        if ($item -is [IO.DirectoryInfo]) {
            if ($item.Name -ne '__pycache__' -or @(Get-ChildItem -LiteralPath $item.FullName -Force).Count) { continue }
            Check-OEP '無法移除空的 Python 快取目錄。' $item.FullName
            [IO.Directory]::Delete($item.FullName)
        } else {
            if ($listed.Contains($item.FullName) -or !(Test-PythonCacheFileOEP $Target $item)) { continue }
            Check-OEP '無法移除 Python 快取檔案。' $item.FullName
            [IO.File]::Delete($item.FullName)
        }
        $removed++
    }
    if ($removed) { Log-OEP $InstallRoot "PYTHON CACHE CLEANUP $(Relative-OEP $Target $InstallRoot) ($removed entries)" }
}

function Read-InstalledRelease($InstallRoot, $Pointer, [switch]$CleanPythonCache, [switch]$PreviewPythonCache, [switch]$MetadataOnly,
    [string]$SetupPhase) {
    [void](Version-OEP $Pointer.version)
    $target = Root-OEP (Join-Path $InstallRoot $Pointer.version)
    $release = Read-ReleaseManifestOEP $target
    if ($release.manifest.version -cne $Pointer.version -or
        ($Pointer.manifestSha256 -and $release.hash -cne $Pointer.manifestSha256)) {
        Fail-OEP '已安裝版本與發行清單不符。' (Join-Path $target 'config/release.manifest.json')
    }
    if ($CleanPythonCache) { Clear-InstalledPythonCache $InstallRoot $target $release.manifest.files }
    Verify-OEP $target $release.manifest.files 'config/release.manifest.json' -PreviewPythonCache:$PreviewPythonCache -MetadataOnly:$MetadataOnly -SetupPhase $SetupPhase
    $release
}

function Select-OEPVersion($InstallRoot, $DataRoot, $Pointer) {
    $DesktopShortcut = $false
    $AutoStart = $false
    if ($env:OEP_MAINTENANCE_TEST -ne '1') {
        Check-OEP '檢查 OEP 捷徑或登入排程失敗。' 'current.json'
        $DesktopShortcut = [IO.File]::Exists((@(Links-OEP))[1])
        $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
        $AutoStart = $null -ne (Get-ScheduledTask -TaskName "OEP-Logon-$sid" -ErrorAction SilentlyContinue)
    }
    $target = Root-OEP (Join-Path $InstallRoot $Pointer.version)
    Publish-OEPShortcuts $target $DataRoot
    Write-OEP (Root-OEP (Join-Path $InstallRoot 'current.json')) $Pointer
}

function Read-UpgradeJournal($Path, $DataRoot) {
    if (![IO.File]::Exists($Path)) { return }
    $record = Read-OEP $Path
    if ($record.format -ne 1 -or $record.id -cnotmatch '^[a-f0-9]{32}$' -or
        $record.dataRoot -ne $DataRoot -or $record.state -cnotin @('prepared','committed','restoring','rolledBack')) {
        Fail-OEP '升級紀錄不符。請確認資料目錄及升級紀錄。' $Path
    }
    $record
}

function Record-UpgradeFailure($Path, $DataRoot, $Operation) {
    if ($WhatIfPreference -or !$Path -or ![IO.File]::Exists($Path)) { return }
    $message = $script:failure
    try {
        $record = Read-UpgradeJournal $Path $DataRoot
        $record.failures = @($record.failures | Where-Object { $_ }) + @{
            time = [DateTime]::UtcNow.ToString('o'); operation = $Operation; message = $message
        }
        Write-OEP $Path $record
    } catch { [Console]::Error.WriteLine('【upgrade.journal.json】無法寫入升級或回退的失敗紀錄。') }
    finally { $script:failure = $message }
}

function Interrupt-Upgrade($Point) {
    if ($env:OEP_MAINTENANCE_TEST -eq '1' -and $env:OEP_TEST_INTERRUPT_UPGRADE -ceq $Point) {
        [Environment]::Exit(88)
    }
}

function Test-UpgradeTarget($InstallRoot, $Release) {
    $target = Join-Path $InstallRoot $Release.manifest.version
    try {
        $target = Root-OEP $target
        if (!(Test-Path -LiteralPath $target)) { return $false }
        if (![IO.Directory]::Exists($target)) { Fail-OEP '目標版本路徑並非目錄。' $target }
        Verify-StagedRelease $Release $target
        return $true
    } catch {
        $script:failure += "既有的非目前版本 $($Release.manifest.version) 已保留。請使用相同的發行套件，或確認捷徑及排程後，將該版本目錄移出安裝根目錄再重試。"
        throw
    }
}

function Remove-FailedUpgradeVersion($InstallRoot, $Journal) {
    if ($Journal.createdVersion -isnot [bool] -or !$Journal.createdVersion -or $Journal.repair -or $Journal.rollbackOfCommitted) { return }
    if ($Journal.id -cnotmatch '^[a-f0-9]{32}$') { Fail-OEP '回退清理需要有效的升級識別碼。' 'upgrade.journal.json' }
    $nextVersion = Version-OEP $Journal.next.version 'upgrade.journal.json'
    $current = Read-OEP (Root-OEP (Join-Path $InstallRoot 'current.json'))
    if ($nextVersion -eq (Version-OEP $current.version) -or
        $nextVersion -eq (Version-OEP $Journal.previous.version 'upgrade.journal.json')) {
        Fail-OEP '回退清理已停止。不可移除目前版本或原版本目錄。' 'current.json'
    }
    $target = Root-OEP (Join-Path $InstallRoot $Journal.next.version)
    $discard = Root-OEP (Join-Path $InstallRoot ".failed-$($Journal.id)")
    if (Test-Path -LiteralPath $target) {
        if (Test-Path -LiteralPath $discard) { Fail-OEP '版本目錄與回退暫存目錄同時存在，無法確認目錄歸屬。' $target }
        if ($Journal.next.manifestSha256 -cnotmatch '^[a-f0-9]{64}$') {
            Fail-OEP '缺少失敗版本的發行清單雜湊，無法確認目錄歸屬。' 'upgrade.journal.json'
        }
        # Promotion from the staging directory is atomic. Only move a verified release out of its version path.
        [void](Read-InstalledRelease $InstallRoot $Journal.next)
        Check-OEP '將失敗版本移入回退暫存目錄失敗。' $target
        [IO.Directory]::Move($target, $discard)
    }
    if ([IO.Directory]::Exists($discard)) {
        [void]@(Tree-OEP $discard)
        Check-OEP '移除失敗升級的暫存目錄失敗。' $discard
        [IO.Directory]::Delete($discard, $true)
    }
}

function Read-RollbackBackup($Journal) {
    $backup = Root-OEP $Journal.backup
    if (![IO.Directory]::Exists($backup)) { Fail-OEP '找不到升級備份。請以 -Backup 指定原備份的位置。' $backup }
    $manifest = Read-Backup $backup
    $manifestPath = Join-Path $backup 'backup.manifest.json'
    if ((Hash-OEP $manifestPath $backup) -cne $Journal.backupHash -or $manifest.oepVersion -cne $Journal.previous.version) {
        Fail-OEP '備份清單與升級紀錄不符。' $manifestPath $backup
    }
    $manifest
}

function Stage-RepairOEP($Release, $Target, $Ready) {
    $manifestName = 'config/release.manifest.json'
    $changes = @(Verify-OEP $Target $Release.manifest.files $manifestName -Repair -PreviewPythonCache -SetupPhase 'repair-check')
    $manifestPath = Root-OEP (Entry-OEP $Target $manifestName)
    if (![IO.File]::Exists($manifestPath) -or (Hash-OEP $manifestPath $Target) -cne $Release.hash) {
        $changes += @{ path = $manifestName; size = $Release.manifestSize }
    }
    $progress = Start-MaintenanceProgress 'repair-copy' $changes.Count
    $done = 0
    foreach ($file in $changes) {
        if ((Test-OptionalHelperOEP $file.path) -and ![IO.File]::Exists((Entry-OEP $Release.root $file.path))) {
            Write-HelperMissingOEP $file.path
            continue
        }
        $destination = Entry-OEP $Ready $file.path
        Check-OEP '複製修復檔案失敗。' $file.path
        [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($destination))
        [IO.File]::Copy((Entry-OEP $Release.root $file.path), $destination)
        if ([IO.FileInfo]::new($destination).Length -ne $file.size) { Fail-OEP '已複製的修復檔案大小不符。' $file.path }
        if ($progress) { Update-MaintenanceProgress $progress 'repair-copy' (++$done) $changes.Count }
        @{ path = $file.path; size = $file.size }
    }
}
function Complete-Repair($InstallRoot, $Journal) {
    if (!$Journal.repair) { return }
    [void](Version-OEP $Journal.previous.version)
    $target = Root-OEP (Join-Path $InstallRoot $Journal.previous.version)
    $ready = Root-OEP (Join-Path $InstallRoot ".repair-ready-$($Journal.id)")
    $original = Root-OEP (Join-Path $InstallRoot ".repair-original-$($Journal.id)")
    if (!$Journal.Contains('repairFiles')) {
        # Existing journals from before selective repair carry a full replacement tree.
        if (![IO.Directory]::Exists($ready)) { return }
        $replacement = Read-ReleaseManifestOEP $ready
        if ($replacement.hash -cne $Journal.previous.manifestSha256) {
            Fail-OEP '同版本修復的發行清單不符。' (Join-Path $ready 'config/release.manifest.json')
        }
        Verify-OEP $ready $replacement.manifest.files 'config/release.manifest.json'
        if ([IO.Directory]::Exists($target)) {
            Clear-InstalledPythonCache $InstallRoot $target $replacement.manifest.files
        }
        Move-RestoreStage $ready $target $original
        return
    }
    Write-MaintenanceProgress 'repair-apply'
    foreach ($file in $Journal.repairFiles) {
        $source = Root-OEP (Entry-OEP $ready $file.path)
        $destination = Root-OEP (Entry-OEP $target $file.path)
        Check-OEP '套用修復檔案失敗。' $file.path
        if ([IO.File]::Exists($source)) {
            if ([IO.FileInfo]::new($source).Length -ne $file.size) { throw 'Maintenance failed' }
            if ([IO.File]::Exists($destination)) {
                $saved = Root-OEP (Entry-OEP $original $file.path)
                [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($saved))
                [IO.File]::Replace($source, $destination, $saved)
            } else {
                [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($destination))
                [IO.File]::Move($source, $destination)
            }
        } elseif (![IO.File]::Exists($destination) -or [IO.FileInfo]::new($destination).Length -ne $file.size) {
            throw 'Maintenance failed'
        }
    }
    $release = Read-ReleaseManifestOEP $target
    if ($release.hash -cne $Journal.previous.manifestSha256) { Fail-OEP '同版本修復的發行清單不符。' 'config/release.manifest.json' }
    Clear-InstalledPythonCache $InstallRoot $target $release.manifest.files
    Clear-OEPArtifact $ready -Directory
}

function Restore-Upgrade($InstallRoot, $DataRoot, $JournalPath, $Journal) {
    $backup = Root-OEP $Journal.backup
    Separate-OEP $backup $DataRoot
    $manifest = Read-RollbackBackup $Journal
    if (!$Journal.repair -and $Journal.createdVersion -eq $false) {
        [void](Version-OEP $Journal.next.version)
        $target = Root-OEP (Join-Path $InstallRoot $Journal.next.version)
        $originalVersion = Root-OEP (Join-Path $InstallRoot ".install-$($Journal.id)-original")
        if ([IO.Directory]::Exists($originalVersion)) {
            if (![IO.Directory]::Exists($target)) { [IO.Directory]::Move($originalVersion, $target) }
            else { Clear-OEPArtifact $originalVersion -Directory }
        }
    }
    Complete-Repair $InstallRoot $Journal
    [void](Read-InstalledRelease $InstallRoot $Journal.previous -CleanPythonCache)
    $stage = Root-OEP "$DataRoot.oep-restore-staging-$($Journal.id)"
    $original = Root-OEP "$DataRoot.oep-restore-original-$($Journal.id)"
    Guard-OEP $stage
    Guard-OEP $original

    $report = Root-OEP (Join-Path $InstallRoot "rollback-$($Journal.id).json")
    if ($Journal.state -eq 'committed') { $Journal.rollbackOfCommitted = $true }
    $Journal.state = 'restoring'
    Write-OEP $JournalPath $Journal
    if (![IO.Directory]::Exists($original) -or ![IO.Directory]::Exists($DataRoot)) {
        if ([IO.Directory]::Exists($stage)) {
            [void]@(Tree-OEP $stage)
            Check-OEP '移除前次回退的暫存目錄失敗。' $stage
            [IO.Directory]::Delete($stage, $true)
        }
        Copy-RestoreStage $backup $manifest $stage
        if ([IO.Directory]::Exists($DataRoot)) {
            try {
                [void](Invoke-OEPDataTool (Maintenance-Node) (Snapshot-ToolOEP) @('intent-diff', $DataRoot, $backup, $report) '無法比對待處理工作。' (Relative-OEP $report))
            } catch {
                Report-OEPFailure '待處理工作比對失敗' -Warning
                $Journal.failures = @($Journal.failures | Where-Object { $_ }) + @{
                    time = [DateTime]::UtcNow.ToString('o'); operation = '待處理工作比對失敗'; message = $script:failure
                }
                Write-OEP $JournalPath $Journal
                Write-OEP $report @{ status = 'unavailable'; changes = @(); reason = $Journal.failures[-1].message }
            }
        }
        if (![IO.File]::Exists($report)) { Write-OEP $report @{ changes = @() } }
        Move-RestoreStage $stage $DataRoot $original { Interrupt-Upgrade 'rollback' }
    }
    Reconcile-Snapshot $DataRoot $backup
    Verify-OEP $DataRoot $manifest.inventory 'backup.manifest.json'
    Select-OEPVersion $InstallRoot $DataRoot $Journal.previous
    Remove-FailedUpgradeVersion $InstallRoot $Journal
    if (!$Journal.repair) {
        $versionStage = Root-OEP (Join-Path $InstallRoot ".install-$($Journal.id)")
        Clear-OEPArtifact $versionStage -Directory -BestEffort
        Clear-OEPArtifact (Root-OEP "$versionStage-copy") -Directory -BestEffort
    }
    Log-OEP $InstallRoot 'ROLLBACK OK'
    Check-OEP '移除升級執行標記失敗。' 'upgrade.active'
    [IO.File]::Delete((Root-OEP (Join-Path $InstallRoot 'upgrade.active')))
    $Journal.state = 'rolledBack'
    $Journal.safetyCopy = if ([IO.Directory]::Exists($original)) { $original }
    Write-OEP $JournalPath $Journal
    Write-Output "已回退至 $($Journal.previous.version)。資料比對通過。"
    if ($Journal.safetyCopy) { Write-Output "保留的原資料目錄：$original" }
    Write-Output "工作比對報告：$report"
}
function Stop-UpgradeLauncher($InstallRoot, $Pointer) {
    [void](Version-OEP $Pointer.version)
    $target = Root-OEP (Join-Path $InstallRoot $Pointer.version)
    $launcher = Join-Path $target 'apps\launcher\src\web.ts'
    $worker = Join-Path $target 'scripts\windows\runtime-worker.mjs'
    $binary = Join-Path $target 'vendor\opencode\opencode.exe'
    $nodeImage = Node-OEP $target
    Check-OEP '無法檢查 OEP 執行程序。' $launcher
    $isolated = Test-IsolatedMaintenanceOEP $InstallRoot
    $launchers = @()
    foreach ($process in Get-CimInstance Win32_Process -Filter "Name = 'node.exe' OR Name = 'opencode.exe' OR Name = 'OEP.exe'") {
        $entry = $null
        if ($process.Name -eq 'OEP.exe' -and $process.CommandLine -notmatch '(?i)apps[/\\]+launcher[/\\]+src[/\\]+(?:web|main)\.ts|scripts[/\\]+windows[/\\]+runtime-worker\.mjs') {
            # The desktop window and its browser processes close when their service stops.
            continue
        }
        if ($process.Name -ne 'opencode.exe') {
            if ($process.CommandLine -match '(?i)apps[/\\]+launcher[/\\]+src[/\\]+(?:web|main)\.ts|scripts[/\\]+windows[/\\]+runtime-worker\.mjs') {
                if ($process.ExecutablePath -eq $nodeImage) {
                    foreach ($candidate in @($launcher,$worker)) {
                        if ($process.CommandLine -match ('(?:^|\s)(?:' + [regex]::Escape($candidate) + '|"' + [regex]::Escape($candidate) + '")(?:\s|$)')) {
                            $entry = $candidate
                        }
                    }
                }
                if (!$entry -and !$isolated) { Fail-OEP '偵測到其他 OEP 啟動程式。請先停止該服務。' $launcher }
                if ($entry -eq $launcher) { $launchers += $process }
            }
        } elseif (!$isolated -and $process.ExecutablePath -ne $binary) {
            Fail-OEP '偵測到其他 OpenCode。請先停止該服務。' $binary
        }
    }
    if (!$launchers) {
        # A supervisor left without its launcher still holds the runtime lock and its OpenCode job.
        Stop-OEPLeftovers $InstallRoot $DataRoot
        Stopped-OEP $InstallRoot
        return
    }
    if ($launchers.Count -ne 1) { Fail-OEP '無法確認唯一的 OEP 啟動程式。請從網頁停止服務。' $launcher }
    $launcherProcess = Get-Process -Id $launchers[0].ProcessId -ErrorAction SilentlyContinue
    if ($launcherProcess) {
        $request = Root-OEP (Join-Path $InstallRoot "stop-$($launcherProcess.Id).request")
        try {
            Check-OEP '寫入 OEP 停止要求失敗。' $request
            [IO.File]::WriteAllText($request, '')
            Check-OEP '等候 OEP 停止失敗。' $request
            if (!$launcherProcess.WaitForExit((Get-LauncherStopWaitOEP)) -and
                !(Stop-LingeringLauncherOEP $InstallRoot $DataRoot $launchers[0] $launcherProcess $request)) {
                Fail-OEP 'OEP 未在 30 秒內停止。請從網頁停止服務後重試。' $request
            }
        } finally { Clear-OEPArtifact $request; $launcherProcess.Dispose() }
        if ($SetupProgress) { [Console]::WriteLine('OEP-RESTART') }
    }
    Wait-DesktopShellOEP $target
    Stop-OEPLeftovers $InstallRoot $DataRoot
    Stopped-OEP $InstallRoot
}
function Get-LauncherStopWaitOEP {
    # Tests shorten the wait; installations always wait 30 seconds.
    if ($env:OEP_MAINTENANCE_TEST -eq '1' -and $env:OEP_TEST_LAUNCHER_STOP_MS -match '^\d{1,6}$') { return [int]$env:OEP_TEST_LAUNCHER_STOP_MS }
    30000
}
function Write-UpgradeNoteOEP([string]$Line) {
    if (Get-Command Write-SetupLog -ErrorAction SilentlyContinue) { Write-SetupLog $Line } else { [Console]::Out.WriteLine($Line) }
}
# The runtime records of the launcher's last start: <data root>\web\launch-*\lifecycle.jsonl ends with a clean stop
# event, and every OpenCode server in it exited on request without orphans. Only folders created after the launcher
# started count, so records of an earlier launcher (or of a reused process ID) never do.
function Test-LauncherStoppedOEP($DataRoot, [DateTime]$Started) {
    $web = Join-Path $DataRoot 'web'
    if (![IO.Directory]::Exists($web)) { return $false }
    $launch = Get-ChildItem -LiteralPath $web -Directory -Force -Filter 'launch-*' -ErrorAction SilentlyContinue |
        Where-Object { $_.CreationTimeUtc -ge $Started -and !($_.Attributes -band [IO.FileAttributes]::ReparsePoint) } |
        Sort-Object CreationTimeUtc | Select-Object -Last 1
    if (!$launch) { return $false }
    try {
        $lifecycle = Join-Path $launch.FullName 'lifecycle.jsonl'
        $last = @([IO.File]::ReadAllLines($lifecycle) | Where-Object { $_.Trim() }) | Select-Object -Last 1
        $stop = ConvertFrom-Json -InputObject $last
        if ($stop.event -cne 'stop' -or $stop.supervisorExit -ne 0 -or $stop.childExit -ne 0 -or $stop.orphans -ne 0) { return $false }
        $servers = @(Get-ChildItem -LiteralPath $launch.FullName -Directory -Force -Filter 'server-*')
        if (!$servers.Count) { return $false }
        foreach ($server in $servers) {
            $exit = ConvertFrom-Json -InputObject ([IO.File]::ReadAllText((Join-Path $server.FullName 'exit.json')))
            $stopped = ConvertFrom-Json -InputObject ([IO.File]::ReadAllText((Join-Path $server.FullName 'stopped.json')))
            if ($exit.requested -ne $true -or $stopped.orphans -ne 0) { return $false }
        }
        $true
    } catch { $false }
}
# OEP 1.0.64 and 1.0.65 honour the stop request, stop OpenCode and close their web server, but the launcher process can
# stay alive with its project file workers. When the launcher recorded a clean stop and listens on nothing, end
# exactly that launcher and the processes it started, after checking that the process ID still names it. Returns
# $false (the caller keeps its failure) for anything less certain.
# The built-in gateway always runs as `<python> ... oep_gateway_run.py ...` (workers/python/oep_gateway/control.py,
# BOOTSTRAP). Only that script name as its own argument counts, never the installation path.
function Test-GatewayProcessOEP($Process) {
    "$($Process.CommandLine)" -match '(?i)(?:^|[\\/"\s])oep_gateway_run\.py(?:"|\s|$)'
}
function Stop-LingeringLauncherOEP($InstallRoot, $DataRoot, $Recorded, $Process, $Request) {
    $failure = $script:failure
    # Anything unexpected below fails with the usual stop message about this request.
    Check-OEP 'OEP 未在 30 秒內停止。請從網頁停止服務後重試。' $Request
    $stuck = $script:failure
    $id = [int]$Recorded.ProcessId
    $refuse = {
        param($Reason)
        Log-OEP $InstallRoot "LAUNCHER $id STILL RUNNING; NOT ENDED ($Reason)"
        $script:failure = $failure
        $false
    }
    $current = Get-CimInstance Win32_Process -Filter "ProcessId = $id" -ErrorAction SilentlyContinue
    if (!$current) {
        if ($Process.WaitForExit(0)) { $script:failure = $failure; return $true }
        return (& $refuse 'process unreadable')
    }
    # Identity: the same executable inside this installation, started at the same moment as the launcher found earlier.
    if (!$current.ExecutablePath -or !(Within-OEP $current.ExecutablePath $InstallRoot) -or !$current.CreationDate -or
        !$Recorded.CreationDate -or $current.ExecutablePath -ne $Recorded.ExecutablePath -or
        $current.CreationDate -ne $Recorded.CreationDate) {
        return (& $refuse 'identity')
    }
    if (!(Test-LauncherStoppedOEP $DataRoot $current.CreationDate.ToUniversalTime())) { return (& $refuse 'no clean stop recorded') }
    $script:failure = $stuck
    try { $listening = @(Get-NetTCPConnection -State Listen -ErrorAction Stop | Where-Object { $_.OwningProcess -eq $id }) }
    catch { return (& $refuse 'listeners unknown') }
    if ($listening.Count) { return (& $refuse 'still listening') }

    # Its own descendants: a child must have started after its parent, so a reused parent ID never adopts an older
    # process. The built-in gateway runs on its own and is never ended, nor anything it started.
    $all = @(Get-CimInstance Win32_Process)
    $children = @{}
    foreach ($entry in $all) {
        $parent = [int]$entry.ParentProcessId
        if (!$children.ContainsKey($parent)) { $children[$parent] = [Collections.Generic.List[object]]::new() }
        $children[$parent].Add($entry)
    }
    $tree = [Collections.Generic.List[object]]::new()
    $visited = [Collections.Generic.HashSet[int]]::new()
    [void]$visited.Add($id)
    $queue = [Collections.Generic.Queue[object]]::new()
    $queue.Enqueue(@($current, 0))
    while ($queue.Count) {
        $parent, $depth = $queue.Dequeue()
        foreach ($child in @($children[[int]$parent.ProcessId])) {
            if (!$child -or !$child.CreationDate -or $child.ProcessId -eq $PID -or $child.CreationDate -lt $parent.CreationDate -or
                (Test-GatewayProcessOEP $child) -or !$visited.Add([int]$child.ProcessId)) { continue }
            $tree.Add([pscustomobject]@{ Process = $child; Depth = $depth + 1 })
            $queue.Enqueue(@($child, $depth + 1))
        }
    }
    $script:failure = $stuck
    $ended = [Collections.Generic.List[string]]::new()
    foreach ($item in @($tree | Sort-Object Depth -Descending) + [pscustomobject]@{ Process = $current; Depth = 0 }) {
        $member = $item.Process
        # Check the identity again right before ending it.
        $now = Get-CimInstance Win32_Process -Filter "ProcessId = $($member.ProcessId)" -ErrorAction SilentlyContinue
        if (!$now -or $now.CreationDate -ne $member.CreationDate) { continue }
        Stop-Process -Id $member.ProcessId -Force -ErrorAction SilentlyContinue
        $ended.Add("$($member.Name) $($member.ProcessId)")
    }
    if (!$Process.WaitForExit(10000)) { throw 'Maintenance failed' }
    $watch = [Diagnostics.Stopwatch]::StartNew()
    while (@($tree | Where-Object {
            $left = Get-CimInstance Win32_Process -Filter "ProcessId = $($_.Process.ProcessId)" -ErrorAction SilentlyContinue
            $left -and $left.CreationDate -eq $_.Process.CreationDate }).Count) {
        if ($watch.ElapsedMilliseconds -ge 10000) { throw 'Maintenance failed' }
        Start-Sleep -Milliseconds 250
    }
    $line = "ENDED LINGERING OEP LAUNCHER $id AFTER ITS CLEAN STOP: $($ended -join ', ')"
    Log-OEP $InstallRoot $line
    Write-UpgradeNoteOEP $line
    $script:failure = $failure
    $true
}
function Wait-DesktopShellOEP($Target) {
    Check-OEP 'OEP 桌面視窗未在 15 秒內結束。請在系統匣的 OEP 圖示上按右鍵，選「停止服務並結束」後重試。' 'OEP.exe'
    $watch = [Diagnostics.Stopwatch]::StartNew()
    while (@(Get-CimInstance Win32_Process -Filter "Name = 'OEP.exe'" | Where-Object {
        $_.ExecutablePath -and (Within-OEP $_.ExecutablePath $Target) }).Count) {
        if ($watch.ElapsedMilliseconds -ge 15000) { throw 'Maintenance failed' }
        Start-Sleep -Milliseconds 250
    }
}
