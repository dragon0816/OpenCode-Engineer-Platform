$ErrorActionPreference = 'Stop'
$script:maintenanceFailureDefault = '【.】維護作業失敗。請檢查權限、剩餘空間及使用中的檔案。'
$script:failure = $script:maintenanceFailureDefault
function FullPath-OEP([string]$Path) {
    $Path -notmatch '^[\\/]{2}[?.][\\/]' -and $Path -match '^[a-z]:[\\/]|^[\\/]{2}[^\\/]+[\\/][^\\/]+'
}
function Relative-OEP([string]$Path, [string]$Base) {
    if (!$Path) { return '.' }
    if (FullPath-OEP $Path) {
        $scope = $null
        foreach ($root in @($InstallRoot, $DataRoot, $Base)) {
            if ($root -and (FullPath-OEP $root) -and (Within-OEP $Path $root)) {
                $scope = $root
                break
            }
        }
        $Path = if ($scope -eq $Path) { '.' } elseif ($scope) { $Path.Substring($scope.Length + 1) }
            else { [IO.Path]::GetFileName($Path) }
    }
    ($Path -replace '\\', '/' -replace '[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]', '�').Replace('】', '］')
}
function Check-OEP($Message, $Path = '.', $Base) {
    $script:failure = "【$(Relative-OEP $Path $Base)】$Message"
}
function Fail-OEP($Message, $Path = '.', $Base) {
    Check-OEP $Message $Path $Base
    throw 'Maintenance failed'
}
function Report-OEPFailure($Operation, [switch]$Warning) {
    $message = $script:failure
    if ($Warning) { Write-Warning $message } else { [Console]::Error.WriteLine($message) }
    if ($script:failureLogRoot -and !$WhatIfPreference -and [IO.Directory]::Exists($script:failureLogRoot)) {
        try { Log-OEP $script:failureLogRoot "$Operation $message" }
        catch { [Console]::Error.WriteLine('【maintenance.log】無法寫入維護失敗紀錄。') }
        finally { $script:failure = $message }
    }
}
function Clear-OEPArtifact($Path, [switch]$Directory, [switch]$BestEffort) {
    if (!$Path) { return }
    $message = $script:failure
    try {
        if ($Directory -and ![IO.Directory]::Exists($Path)) { return }
        if (!$Directory -and ![IO.File]::Exists($Path)) { return }
        $target = Root-OEP $Path
        Check-OEP '清除維護暫存項目失敗。' $target
        if ($Directory) { [IO.Directory]::Delete($target, $true) }
        else { [IO.File]::Delete($target) }
    } catch {
        if (!$BestEffort) { $script:cleanupFailed = $true }
        Report-OEPFailure '清除維護暫存失敗' -Warning
    }
    finally { $script:failure = $message }
}
function Root-OEP([string]$Path) {
    if (!(FullPath-OEP $Path)) { Fail-OEP '請指定完整路徑。' }
    $full = [IO.Path]::GetFullPath($Path).TrimEnd('\')
    if ($full -eq [IO.Path]::GetPathRoot($full + '\').TrimEnd('\')) { Fail-OEP '請勿指定磁碟根目錄。' }
    for ($at = $full; $at; $at = [IO.Path]::GetDirectoryName($at)) {
        $item = Get-Item -LiteralPath $at -Force -ErrorAction SilentlyContinue
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { Fail-OEP '路徑含有連結。' $at }
    }
    $full
}
function Within-OEP($Path, $Root) {
    $Path -eq $Root -or $Path.StartsWith($Root + '\', [StringComparison]::OrdinalIgnoreCase)
}
function Separate-OEP($A, $B) {
    if ((Within-OEP $A $B) -or (Within-OEP $B $A)) { Fail-OEP '來源與目的地不可重疊。' }
}
function Guard-OEP($Path) {
    if ($env:OEP_MAINTENANCE_TEST -eq '1') {
        Separate-OEP $Path "$env:LOCALAPPDATA\OEP"
        Separate-OEP $Path "$env:LOCALAPPDATA\Programs\OEP"
    }
}
function Tree-OEP($Root, $Base = $Root, [switch]$IncludeDirectories) {
    Check-OEP '無法列出目錄。請檢查目錄是否存在及其權限。' $Root $Base
    if (Initialize-FileTreeOEP) {
        try { $items = [OEP.FileTree]::Walk($Root, [bool]$IncludeDirectories) }
        catch {
            $problem = $_.Exception.GetBaseException()
            if ($problem -is [OEP.FileTreeException]) {
                if ($problem.Link) { Fail-OEP '發現檔案或目錄連結。' $problem.Path $Base }
                Fail-OEP '無法列出目錄。請檢查目錄是否存在及其權限。' $problem.Path $Base
            }
            throw
        }
        return $items
    }
    Tree-ProviderOEP $Root $Base -IncludeDirectories:$IncludeDirectories
}
# The original walk through the FileSystem provider, used when the helper cannot be compiled (for example under an
# application control policy). Windows PowerShell 5.1 reads each file's LinkType by opening it for reading, which lets
# security software scan every file: slow, but the same result.
function Tree-ProviderOEP($Root, $Base = $Root, [switch]$IncludeDirectories) {
    Check-OEP '無法列出目錄。請檢查目錄是否存在及其權限。' $Root $Base
    foreach ($item in Get-ChildItem -LiteralPath $Root -Force) {
        if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.LinkType -eq 'HardLink') {
            Fail-OEP '發現檔案或目錄連結。' $item.FullName $Base
        }
        if ($item.PSIsContainer) {
            Tree-ProviderOEP $item.FullName $Base -IncludeDirectories:$IncludeDirectories
            if ($IncludeDirectories) { $item }
        } else { $item }
    }
}
# Compiles a C# helper once per session. NSIS puts a native plugin named System.dll next to setup's scripts, so the
# compiler runs from the framework directory. Returns $false when compilation is blocked.
function Add-TypeOEP([string]$Source, [string[]]$Assemblies = @()) {
    $framework = [Runtime.InteropServices.RuntimeEnvironment]::GetRuntimeDirectory()
    $workingDirectory = [IO.Directory]::GetCurrentDirectory()
    $references = @{}
    if ($PSVersionTable.PSEdition -eq 'Desktop' -and $Assemblies) {
        $references.ReferencedAssemblies = $Assemblies | ForEach-Object { [IO.Path]::Combine($framework, $_) }
    }
    $failure = $script:failure
    Push-Location -LiteralPath $framework
    try {
        [IO.Directory]::SetCurrentDirectory($framework)
        Add-Type @references -TypeDefinition $Source
    } finally {
        [IO.Directory]::SetCurrentDirectory($workingDirectory)
        Pop-Location
        $script:failure = $failure
    }
}
function Initialize-FileTreeOEP {
    # Set when compilation failed; tests also set it to compare with the provider walk.
    if ($script:fileTreeUnavailable) { return $false }
    if ('OEP.FileTree' -as [type]) { return $true }
    try {
        Add-TypeOEP @'
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

namespace OEP {
    public sealed class FileTreeException : Exception {
        public readonly string Path;
        public readonly bool Link;
        public FileTreeException(string path, bool link, Exception inner) : base(link ? "link" : "list", inner) { Path = path; Link = link; }
    }

    // One walk of a release or data tree with the results of Tree-ProviderOEP: directories before files in each
    // folder, in the file system's order, depth first, a directory after its children. Any reparse point or file with
    // more than one hard link fails. The link count comes from a handle opened for attributes only, so security
    // software has no file content to scan.
    public static class FileTree {
        [StructLayout(LayoutKind.Sequential, Pack = 4)]
        struct FileInformation {
            public uint Attributes;
            public long Created, Accessed, Written;
            public uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern SafeFileHandle CreateFileW(string name, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);

        [DllImport("kernel32.dll", SetLastError = true)]
        static extern bool GetFileInformationByHandle(SafeFileHandle file, out FileInformation information);

        static string Native(string path) {
            if (path.Length < 260 || path.StartsWith(@"\\?\")) return path;
            return path.StartsWith(@"\\") ? @"\\?\UNC\" + path.Substring(2) : @"\\?\" + path;
        }

        // Like PowerShell's LinkType, a file that cannot be opened counts as having a single link.
        static bool HardLinked(string path) {
            using (var handle = CreateFileW(Native(path), 0x80, 7, IntPtr.Zero, 3, 0x02200000, IntPtr.Zero)) {
                FileInformation information;
                return !handle.IsInvalid && GetFileInformationByHandle(handle, out information) && information.Links > 1;
            }
        }

        public static List<FileSystemInfo> Walk(string root, bool includeDirectories) {
            var items = new List<FileSystemInfo>();
            Visit(new DirectoryInfo(root), includeDirectories, items);
            return items;
        }

        static void Visit(DirectoryInfo directory, bool includeDirectories, List<FileSystemInfo> items) {
            var directories = new List<DirectoryInfo>();
            var files = new List<FileInfo>();
            try {
                foreach (var entry in directory.EnumerateFileSystemInfos()) {
                    var folder = entry as DirectoryInfo;
                    if (folder != null) directories.Add(folder); else files.Add((FileInfo)entry);
                }
            } catch (Exception error) {
                if (error is FileTreeException) throw;
                throw new FileTreeException(directory.FullName, false, error);
            }
            foreach (var folder in directories) {
                if ((folder.Attributes & FileAttributes.ReparsePoint) != 0) throw new FileTreeException(folder.FullName, true, null);
                Visit(folder, includeDirectories, items);
                if (includeDirectories) items.Add(folder);
            }
            foreach (var file in files) {
                if ((file.Attributes & FileAttributes.ReparsePoint) != 0 || HardLinked(file.FullName)) {
                    throw new FileTreeException(file.FullName, true, null);
                }
                items.Add(file);
            }
        }
    }
}
'@
        return $true
    } catch {
        $script:fileTreeUnavailable = $true
        return $false
    }
}
# Each part of a manifest or ZIP path must be a plain Windows name. The rules are compiled once (with -match's
# IgnoreCase) because Verify-OEP applies them inline to every manifest entry.
$script:entryPartOEP = [regex]::new('^[^\\/:*?"<>|\x00-\x1f]+$', 'IgnoreCase')
$script:entryReservedOEP = [regex]::new('[ .]$|^(CON|CONIN\$|CONOUT\$|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(\.|$)', 'IgnoreCase')
function Assert-EntryOEP($Root, [string]$Relative) {
    foreach ($part in $Relative.Split('/')) {
        if (!$script:entryPartOEP.IsMatch($part) -or $script:entryReservedOEP.IsMatch($part)) {
            Fail-OEP '清單或壓縮檔含有不安全的路徑。' $Root
        }
    }
}
function Entry-OEP($Root, [string]$Relative) {
    Assert-EntryOEP $Root $Relative
    # Manifest paths are validated above and all callers supply filesystem roots.
    [IO.Path]::Combine($Root, $Relative.Replace('/', '\'))
}
function Hash-OEP($Path, $Base, [string]$ProgressPhase) {
    Check-OEP '讀取檔案以計算 SHA-256 失敗。' $Path $Base
    $stream = [IO.File]::OpenRead($Path)
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        $hash = if (!$ProgressPhase -or !$stream.Length) { $sha.ComputeHash($stream) }
        else {
            $buffer = [byte[]]::new(1MB)
            $lastPercent = 0
            Write-MaintenanceProgress $ProgressPhase 0 100
            while (($count = $stream.Read($buffer, 0, $buffer.Length)) -gt 0) {
                [void]$sha.TransformBlock($buffer, 0, $count, $buffer, 0)
                $percent = [int]([Math]::Floor(10.0 * $stream.Position / $stream.Length) * 10)
                if ($percent -gt $lastPercent -and $percent -lt 100) {
                    Write-MaintenanceProgress $ProgressPhase $percent 100
                    $lastPercent = $percent
                }
            }
            [void]$sha.TransformFinalBlock($buffer, 0, 0)
            Write-MaintenanceProgress $ProgressPhase 100 100
            $sha.Hash
        }
        [BitConverter]::ToString($hash).Replace('-', '').ToLowerInvariant()
    }
    finally { $sha.Dispose(); $stream.Dispose() }
}
function Read-OEP($Path, $Base) {
    Check-OEP '讀取檔案或解析 JSON 失敗。' $Path $Base
    $json = [IO.File]::ReadAllText($Path)
    if ($PSVersionTable.PSEdition -eq 'Desktop') { ConvertFrom-Json -InputObject $json }
    else { ConvertFrom-Json -InputObject $json -AsHashtable }
}
function Write-OEP($Path, $Value) {
    Check-OEP '原子寫入 JSON 檔案失敗。' $Path
    $scratch = "$Path.$([guid]::NewGuid()).tmp"
    try {
        [IO.File]::WriteAllText($scratch, (ConvertTo-Json -InputObject $Value -Depth 30))
        if ([IO.File]::Exists($Path)) { [IO.File]::Replace($scratch, $Path, [NullString]::Value) }
        else { [IO.File]::Move($scratch, $Path) }
    } finally { Clear-OEPArtifact $scratch }
}
function Add-OEPLog([string]$Path, [string]$Text) {
    if (!$script:disabledOepLogs) { $script:disabledOepLogs = @{} }
    if ($script:disabledOepLogs[$Path]) { return }
    for ($attempt = 0; $attempt -lt 3; $attempt++) {
        try {
            $bytes = [Text.Encoding]::UTF8.GetBytes($Text + [Environment]::NewLine)
            $stream = [IO.File]::Open($Path, [IO.FileMode]::Append, [IO.FileAccess]::Write,
                ([IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete))
            try { $stream.Write($bytes, 0, $bytes.Length) }
            finally { $stream.Dispose() }
            return
        } catch {
            if ($_.Exception.GetBaseException() -isnot [IO.IOException]) { break }
            if ($attempt -lt 2) { Start-Sleep -Milliseconds 50 }
        }
    }
    $script:disabledOepLogs[$Path] = $true
}
function Log-OEP($Root, $Operation) {
    $failure = $script:failure
    try {
        $path = Root-OEP (Join-Path $Root 'maintenance.log')
        Add-OEPLog $path "$([DateTime]::UtcNow.ToString('o')) $Operation"
    } catch { }
    finally { $script:failure = $failure }
}
function Lock-OEP {
    Check-OEP '無法取得維護作業鎖。' 'maintenance.log'
    $mutex = [Threading.Mutex]::new($false, 'Local\OEP.Maintenance')
    try {
        try { $entered = $mutex.WaitOne(0) }
        catch [Threading.AbandonedMutexException] { $entered = $true }
        if (!$entered) { Fail-OEP '另一項 OEP 維護作業正在執行。' 'maintenance.log' }
        $mutex
    } catch { $mutex.Dispose(); throw }
}
function Test-IsolatedMaintenanceOEP([string]$InstallRoot) {
    $env:OEP_MAINTENANCE_TEST -eq '1' -and $env:OEP_TEST_ISOLATED_INSTALL -eq '1' -and
        $env:OEP_DATA_DIR -and (Within-OEP $InstallRoot (Root-OEP $env:OEP_DATA_DIR)) -and
        (Within-OEP $DataRoot (Root-OEP $env:OEP_DATA_DIR))
}
function Find-OEPLeftovers([string]$InstallRoot, [string]$DataRoot) {
    # A starter of one of this installation's versions: <install root>\<version>\scripts\windows\<starter>,
    # however the command line quotes it, including \" inside a nested command. Other installations and look-alike
    # paths never match.
    $starter = if ($InstallRoot) { '(?i)(?:^|[\s"])' + [regex]::Escape($InstallRoot) +
        '\\[^\\"]+\\scripts\\windows\\(?:Start-OEP\.ps1|runtime-job\.ps1|runtime-job\.py|Start-Bundled-OEP\.vbs|Start-OEP\.vbs)(?=\\?"|\s|$)' }
    # The web reading Edge and the Teams Edge (teams-edge\profile, DECISIONS 2026-12-11).
    $edgeProfile = if ($DataRoot) { '(?i)--user-data-dir="?(?:' + [regex]::Escape((Join-Path $DataRoot 'web-edge\profile')) + '|' +
        [regex]::Escape((Join-Path $DataRoot 'teams-edge\profile')) + ')\\?(?:"|\s|$)' }
    # Since 1.0.46 the runtime supervisor is runtime-job.py on the bundled Python; earlier versions ran runtime-job.ps1.
    @(Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe' OR Name = 'pwsh.exe' OR Name = 'python.exe' OR Name = 'wscript.exe' OR Name = 'msedge.exe'" |
        Where-Object {
            # Shortcuts name the browser flavor's starter with forward slashes.
            $line = "$($_.CommandLine)".Replace('/', '\')
            if ($_.ProcessId -eq $PID) { $false }
            elseif ($_.Name -eq 'msedge.exe') { $edgeProfile -and $line -match $edgeProfile }
            else { $starter -and $line -match $starter }
        })
}
# The browser flavor runs its service from wscript.exe and Windows PowerShell starters (Start-OEP.ps1), every flavor
# runs the runtime supervisor (runtime-job.py, runtime-job.ps1 before 1.0.46), and both flavors read web pages in a
# dedicated Edge profile under the data root.
# They end with the service, but after a crash or a forced stop they can stay behind, keep the runtime lock or
# change data files during a backup. Only this installation's starters and this data root's Edge are ended.
function Stop-OEPLeftovers([string]$InstallRoot, [string]$DataRoot) {
    if ($WhatIfPreference -or (!$InstallRoot -and !$DataRoot)) { return }
    Check-OEP '無法結束舊版 OEP 留下的背景程序。請重新開機後再試。' 'current.json'
    $watch = [Diagnostics.Stopwatch]::StartNew()
    # Starters exit on their own right after the service stops; give them that moment first.
    while (($left = Find-OEPLeftovers $InstallRoot $DataRoot).Count -and $watch.ElapsedMilliseconds -lt 5000) {
        Start-Sleep -Milliseconds 250
    }
    if (!$left.Count) { return }
    # The starter host first, so its "could not start" message never appears; Edge last.
    $order = @{ 'wscript.exe' = 0; 'powershell.exe' = 1; 'pwsh.exe' = 1; 'python.exe' = 1; 'msedge.exe' = 2 }
    foreach ($process in $left | Sort-Object { $order[$_.Name] }) {
        Stop-Process -Id $process.ProcessId -Force -ErrorAction SilentlyContinue
    }
    $watch.Restart()
    while ((Find-OEPLeftovers $InstallRoot $DataRoot).Count) {
        if ($watch.ElapsedMilliseconds -ge 10000) { throw 'Maintenance failed' }
        Start-Sleep -Milliseconds 250
    }
    $names = ($left | Group-Object Name | Sort-Object Name | ForEach-Object { "$($_.Name)=$($_.Count)" }) -join ', '
    if ($InstallRoot -and [IO.Directory]::Exists($InstallRoot)) { Log-OEP $InstallRoot "STOPPED LEFTOVER PROCESSES $names" }
}
function Stopped-OEP([string]$InstallRoot) {
    Check-OEP '無法檢查 OEP 執行程序或取得執行鎖。' 'current.json'
    $isolated = Test-IsolatedMaintenanceOEP $InstallRoot
    foreach ($process in Get-CimInstance Win32_Process -Filter "Name = 'node.exe' OR Name = 'opencode.exe' OR Name = 'OEP.exe'") {
        # The desktop window, its browser processes and its service all run as OEP.exe.
        if ($process.Name -eq 'OEP.exe' -and $InstallRoot -and $process.ExecutablePath -and (Within-OEP $process.ExecutablePath $InstallRoot)) {
            Fail-OEP '這套 OEP 正在執行。請先在系統匣的 OEP 圖示上按右鍵，選「停止服務並結束」。' 'current.json'
        }
        if ($process.Name -eq 'opencode.exe' -or $process.CommandLine -match '(?i)apps[/\\]+launcher[/\\]+src[/\\]+(?:web|main)\.ts|scripts[/\\]+windows[/\\]+runtime-worker\.mjs') {
            if ($InstallRoot -and $process.ExecutablePath -and (Within-OEP $process.ExecutablePath $InstallRoot)) {
                Fail-OEP '這套 OEP 正在執行。請先從網頁停止服務。' 'current.json'
            }
            if (!$isolated) { Fail-OEP '偵測到正在執行的 OEP 或 OpenCode。請先停止服務。' 'current.json' }
        }
    }
    # No service of this installation runs, so whatever it left behind is ended before the lock check.
    Stop-OEPLeftovers $InstallRoot $DataRoot
    Check-OEP '無法檢查 OEP 執行程序或取得執行鎖。' 'current.json'
    if ($isolated) { return }
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $script:runtimeMutex = [Threading.Mutex]::new($false, "Global\OEP.Runtime.$sid")
    try { $script:runtimeHeld = $script:runtimeMutex.WaitOne(0) }
    catch [Threading.AbandonedMutexException] { $script:runtimeHeld = $true }
    if (!$script:runtimeHeld) { Fail-OEP 'OEP 正在啟動或執行。請先停止服務。' 'current.json' }
}
function Unlock-OEP($MaintenanceMutex) {
    if ($script:runtimeMutex) {
        if ($script:runtimeHeld) { $script:runtimeMutex.ReleaseMutex() }
        $script:runtimeMutex.Dispose()
    }
    if ($MaintenanceMutex) { $MaintenanceMutex.ReleaseMutex(); $MaintenanceMutex.Dispose() }
}
function Test-PythonCacheFileOEP($Root, $File) {
    $File.Extension -eq '.pyc' -and $File.Directory.Name -eq '__pycache__' -and
        ((Within-OEP $File.FullName (Join-Path $Root 'vendor\python')) -or (Within-OEP $File.FullName (Join-Path $Root 'workers')))
}
function Write-MaintenanceProgress($Phase, [int]$Done = 0, [int]$Total = 0) {
    if ($SetupProgress) {
        if ($MaintenanceProgressHandler) { & $MaintenanceProgressHandler $Phase $Done $Total }
        else { [Console]::WriteLine("OEP-PROGRESS $Phase $Done $Total") }
    }
}
function Start-MaintenanceProgress($Phase, [int]$Total) {
    if (!$SetupProgress -or !$Phase) { return }
    Write-MaintenanceProgress $Phase 0 $Total
    @{
        next = [Math]::Ceiling($Total / 25.0)
        interval = [Math]::Ceiling($Total / 25.0)
        clock = [Diagnostics.Stopwatch]::StartNew()
    }
}
function Update-MaintenanceProgress($State, $Phase, [int]$Done, [int]$Total) {
    if ($Done -eq $Total -or $Done -ge $State.next -or $State.clock.ElapsedMilliseconds -ge 2000) {
        Write-MaintenanceProgress $Phase $Done $Total
        $State.next = $Done + $State.interval
        $State.clock.Restart()
    }
}
# Packaged helper executables OEP can run without: the application uses the shipped source when one is missing
# (windows-release-helper.ts). Security software can quarantine them right after extraction, so a missing helper is
# logged and skipped. A helper that is present but altered still fails verification.
function Test-OptionalHelperOEP([string]$Relative) {
    ($Relative -replace '\\', '/') -cin @('vendor/oep/oep-job-helper.exe', 'vendor/oep/oep-system-proxy.exe')
}
function Write-HelperMissingOEP([string]$Relative) {
    $line = "helper-missing-after-extract (possibly quarantined by security software): $($Relative -replace '\\', '/')"
    if (Get-Command Write-SetupLog -ErrorAction SilentlyContinue) { Write-SetupLog $line } else { [Console]::Out.WriteLine($line) }
}
function Get-AlteredFileMessageOEP($Relative) {
    # Extraction checks every CRC, so a release binary that changes afterwards was most likely changed by security software.
    if ((Test-OptionalHelperOEP $Relative) -or $Relative -match '\.(?:exe|dll|pyd)$') {
        '檔案大小或 SHA-256 不符，安全軟體可能已修改或隔離此檔案。請洽 IT 檢查防毒軟體的紀錄後重新執行安裝。' +
            ' Size or SHA-256 mismatch: security software may have changed or quarantined this file. Ask your IT team to review the security software log, then run setup again.'
    } else { '檔案大小或 SHA-256 不符。' }
}
function Verify-OEP($Root, $Files, $Manifest, [switch]$PreviewPythonCache, [string]$SetupPhase,
    [switch]$MetadataOnly, [switch]$Repair) {
    $total = $Files.Count
    $done = 0
    $progress = Start-MaintenanceProgress $SetupPhase $total
    $expected = [Collections.Generic.Dictionary[string,object]]::new([StringComparer]::OrdinalIgnoreCase)
    $manifestPath = Entry-OEP $Root $Manifest
    $partRule = $script:entryPartOEP
    $reservedRule = $script:entryReservedOEP
    foreach ($entry in $Files) {
        # Entry-OEP, inlined: Windows PowerShell 5.1 spends most of a release check on two function calls per entry.
        $relative = [string]$entry.path
        foreach ($part in $relative.Split('/')) {
            if (!$partRule.IsMatch($part) -or $reservedRule.IsMatch($part)) { Fail-OEP '清單或壓縮檔含有不安全的路徑。' $Root }
        }
        $path = [IO.Path]::Combine($Root, $relative.Replace('/', '\'))
        if ($path -eq $manifestPath -or $expected.ContainsKey($path) -or
            $entry.sha256 -cnotmatch '^[a-f0-9]{64}$' -or $entry.size -notmatch '^\d+$') {
            Fail-OEP '檔案清單格式錯誤或含有重複項目。' $path $Root
        }
        $expected.Add($path, $entry)
    }
    $present = if ([IO.Directory]::Exists($Root)) { @(Tree-OEP $Root) }
    foreach ($file in $present) {
        if ($file.FullName -eq $manifestPath) { continue }
        $entry = $null
        if (!$expected.TryGetValue($file.FullName, [ref]$entry)) {
            if ($PreviewPythonCache -and (Test-PythonCacheFileOEP $Root $file)) { continue }
            Fail-OEP '發現清單以外的檔案。' $file.FullName $Root
        }
        [void]$expected.Remove($file.FullName)
        if ($file.Length -ne $entry.size -or (!$MetadataOnly -and (Hash-OEP $file.FullName $Root) -cne $entry.sha256)) {
            if (!$Repair) { Fail-OEP (Get-AlteredFileMessageOEP $entry.path) $file.FullName $Root }
            $entry
        }
        if ($progress -and (((++$done) -band 15) -eq 0 -or $done -eq $total)) {
            Update-MaintenanceProgress $progress $SetupPhase $done $total
        }
    }
    if ($Repair) {
        $expected.Values
        if ($progress -and $expected.Count) { Update-MaintenanceProgress $progress $SetupPhase $total $total }
    } elseif ($expected.Count) {
        $required = @($expected.Keys | Where-Object { !(Test-OptionalHelperOEP $expected[$_].path) } | Sort-Object)
        if ($required.Count) { Fail-OEP '缺少清單列出的檔案。' $required[0] $Root }
        foreach ($entry in @($expected.Values)) { Write-HelperMissingOEP $entry.path }
    }
}
function Version-OEP($Value, $Path = 'current.json') {
    if ($Value -cnotmatch '^\d+\.\d+\.\d+$') { Fail-OEP '版本格式錯誤。' $Path }
    Check-OEP '解析版本失敗。' $Path
    [version]$Value
}
function Test-ShortcutRootOEP {
    if ($env:OEP_MAINTENANCE_TEST -ne '1' -or !$env:OEP_TEST_SHORTCUTS) { return }
    $path = Root-OEP $env:OEP_TEST_SHORTCUTS
    Guard-OEP $path
    if (!(Within-OEP $path (Root-OEP $env:OEP_DATA_DIR))) { Fail-OEP '捷徑測試目錄必須在暫存資料根下。' }
    $path
}
function Links-OEP {
    $testRoot = Test-ShortcutRootOEP
    if ($testRoot) {
        Join-Path $testRoot 'start/OEP.lnk'
        Join-Path $testRoot 'desktop/OEP.lnk'
    } elseif ($env:OEP_MAINTENANCE_TEST -ne '1') {
        Join-Path ([Environment]::GetFolderPath('Programs')) 'OEP.lnk'
        Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'OEP.lnk'
    }
}
function UninstallLink-OEP {
    $testRoot = Test-ShortcutRootOEP
    if ($testRoot) { Join-Path $testRoot 'start/Uninstall OEP.lnk' }
    elseif ($env:OEP_MAINTENANCE_TEST -ne '1') {
        Join-Path ([Environment]::GetFolderPath('Programs')) 'Uninstall OEP.lnk'
    }
}
function WindowsPowerShell-OEP {
    Join-Path $env:SystemRoot 'System32/WindowsPowerShell/v1.0/powershell.exe'
}
function Publish-OEPUninstallShortcut($Target, $InstallRoot, $DataRoot) {
    $link = UninstallLink-OEP
    if (!$link) { return }
    $link = Root-OEP $link
    Check-OEP '建立解除安裝捷徑失敗。' 'Uninstall OEP.lnk'
    if (![IO.File]::Exists((Join-Path $Target 'scripts/windows/Check-OEP-Prereqs.ps1'))) {
        [IO.File]::Delete($link)
        return
    }
    $shell = New-Object -ComObject WScript.Shell
    $shortcut = $shell.CreateShortcut($link)
    $shortcut.TargetPath = WindowsPowerShell-OEP
    $script = Join-Path $Target 'scripts/windows/Uninstall-OEP.ps1'
    $arguments = foreach ($value in @($script, $InstallRoot, $DataRoot)) { "'" + $value.Replace("'", "''") + "'" }
    $shortcut.Arguments = "-NoProfile -NoExit -ExecutionPolicy RemoteSigned -Command ""& $($arguments[0]) -All -InstallRoot $($arguments[1]) -DataRoot $($arguments[2])"""
    $shortcut.WorkingDirectory = $InstallRoot
    $shortcut.Save()
}
function UninstallKey-OEP { 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\OEP' }
# The desktop flavor appears in Windows Settings > Apps, where Uninstall runs the same script as the Start menu entry.
function Publish-OEPUninstallEntry($Target, $InstallRoot, $DataRoot) {
    if ($env:OEP_MAINTENANCE_TEST -eq '1') { return }
    $key = UninstallKey-OEP
    $exe = Join-Path $Target 'OEP.exe'
    Check-OEP '更新 Windows 應用程式清單失敗。' 'current.json'
    if (![IO.File]::Exists($exe)) {
        if (Test-Path -LiteralPath $key) { Remove-Item -LiteralPath $key -Recurse -Force }
        return
    }
    $script = Join-Path $Target 'scripts/windows/Uninstall-OEP.ps1'
    $arguments = foreach ($value in @($script, $InstallRoot, $DataRoot)) { "'" + $value.Replace("'", "''") + "'" }
    $uninstall = """$(WindowsPowerShell-OEP)"" -NoProfile -NoExit -ExecutionPolicy RemoteSigned -Command ""& $($arguments[0]) -All -InstallRoot $($arguments[1]) -DataRoot $($arguments[2])"""
    $size = [int](((Get-ChildItem -LiteralPath $Target -Recurse -File -Force | Measure-Object Length -Sum).Sum) / 1KB)
    [void](New-Item -Path $key -Force)
    $values = @{
        DisplayName = 'OEP'; DisplayVersion = [IO.Path]::GetFileName($Target); Publisher = 'OpenCode-Engineer-Platform'
        DisplayIcon = "$exe,0"; InstallLocation = $InstallRoot; UninstallString = $uninstall
    }
    foreach ($name in $values.Keys) { Set-ItemProperty -LiteralPath $key -Name $name -Value $values[$name] -Type String }
    foreach ($name in @('NoModify', 'NoRepair')) { Set-ItemProperty -LiteralPath $key -Name $name -Value 1 -Type DWord }
    Set-ItemProperty -LiteralPath $key -Name 'EstimatedSize' -Value $size -Type DWord
}
function Get-OEPLaunch($Target, $DataRoot) {
    $start = Join-Path $Target 'scripts/windows/Start-OEP.ps1'
    $arguments = "-NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -WindowStyle Hidden -File ""$start"" -DataRoot ""$DataRoot"""
    $launcher = WindowsPowerShell-OEP
    $taskArguments = $null
    $desktop = Join-Path $Target 'OEP.exe'
    if ([IO.File]::Exists($desktop)) {
        # The desktop flavor opens its own window. A logon start waits in the notification area.
        $launcher = $desktop
        $arguments = """--data-root=$DataRoot"""
        $taskArguments = "$arguments --background"
    } elseif ([IO.File]::Exists((Join-Path $Target 'vendor/node/node.exe'))) {
        $launcher = Join-Path $env:SystemRoot 'System32/wscript.exe'
        $start = Join-Path $Target 'scripts/windows/Start-Bundled-OEP.vbs'
        $arguments = """$start"" ""$DataRoot"""
    }
    if (!$taskArguments) { $taskArguments = $arguments }
    @{ executable = $launcher; arguments = $arguments; taskArguments = $taskArguments }
}
function Publish-OEPShortcuts($Target, $DataRoot) {
    $links = @(Links-OEP)
    if (!$links.Count) { return }
    $launch = Get-OEPLaunch $Target $DataRoot
    Check-OEP '建立捷徑管理物件失敗。' 'OEP.lnk'
    $shell = New-Object -ComObject WScript.Shell
    foreach ($link in $links) {
        $link = Root-OEP $link
        Check-OEP '更新 OEP 捷徑失敗。' 'OEP.lnk'
        if ($link -eq $links[1] -and !$DesktopShortcut) { [IO.File]::Delete($link); continue }
        $shortcut = $shell.CreateShortcut($link)
        $shortcut.TargetPath = $launch.executable
        $shortcut.Arguments = $launch.arguments
        $shortcut.WorkingDirectory = $Target
        $shortcut.Save()
    }
    Publish-OEPUninstallShortcut $Target (Split-Path $Target -Parent) $DataRoot
    if ($env:OEP_MAINTENANCE_TEST -eq '1') { return }
    Publish-OEPUninstallEntry $Target (Split-Path $Target -Parent) $DataRoot
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $name = "OEP-Logon-$sid"
    Check-OEP '更新 OEP 登入排程失敗。' 'current.json'
    if ($AutoStart) {
        $action = New-ScheduledTaskAction -Execute $launch.executable -Argument $launch.taskArguments
        $trigger = New-ScheduledTaskTrigger -AtLogOn -User $sid
        $principal = New-ScheduledTaskPrincipal -UserId $sid -LogonType Interactive -RunLevel Limited
        $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
        Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
    } elseif (Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue) {
        Unregister-ScheduledTask -TaskName $name -Confirm:$false
    }
}

function Node-OEP($Root) {
    if ($Root) {
        # The desktop flavor ships no separate Node.js; its Electron executable runs Node scripts.
        $desktop = Join-Path $Root 'OEP.exe'
        if ([IO.File]::Exists($desktop)) { return $desktop }
        $bundledNode = Join-Path $Root 'vendor/node/node.exe'
        if ([IO.File]::Exists($bundledNode)) { return $bundledNode }
    }
    (Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source
}
function DesktopNode-OEP($Node) {
    $Node -and [IO.Path]::GetFileName($Node) -ieq 'OEP.exe'
}
function Quote-ArgumentOEP([string]$Value) {
    if ($Value -and $Value -notmatch '[\s"]') { return $Value }
    # Windows command-line quoting: double the backslashes before a quote or the closing quote.
    '"' + ($Value -replace '(\\*)"', '$1$1\"' -replace '(\\+)$', '$1$1') + '"'
}
# OEP.exe is a Windows GUI program, so PowerShell's call operator neither waits for it nor
# captures its output. Run it as Node through redirected pipes instead. Standard error lines
# come back as error records, like the 2>&1 form used for node.exe.
function Invoke-NodeOEP($Node, [string[]]$Arguments, [string]$WorkingDirectory) {
    $info = [Diagnostics.ProcessStartInfo]::new($Node, (($Arguments | ForEach-Object { Quote-ArgumentOEP $_ }) -join ' '))
    # A started process does not follow PowerShell's location, so pass the folder explicitly.
    if ($WorkingDirectory) { $info.WorkingDirectory = $WorkingDirectory }
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $info.StandardOutputEncoding = [Text.UTF8Encoding]::new($false)
    $info.StandardErrorEncoding = [Text.UTF8Encoding]::new($false)
    $info.EnvironmentVariables['ELECTRON_RUN_AS_NODE'] = '1'
    $process = [Diagnostics.Process]::Start($info)
    try {
        $errors = $process.StandardError.ReadToEndAsync()
        $output = $process.StandardOutput.ReadToEnd()
        $process.WaitForExit()
        $global:LASTEXITCODE = $process.ExitCode
        foreach ($line in $output -split '\r?\n') { if ($line) { $line } }
        foreach ($line in $errors.GetAwaiter().GetResult() -split '\r?\n') {
            if ($line) { [Management.Automation.ErrorRecord]::new([Exception]::new($line), 'NativeCommandError', 'NotSpecified', $null) }
        }
    } finally { $process.Dispose() }
}
function Maintenance-Root {
    if ($script:maintenanceRoot) { $script:maintenanceRoot }
    else { Split-Path (Split-Path $PSScriptRoot) }
}
function Maintenance-Node {
    $root = Maintenance-Root
    $node = Node-OEP $root
    if ($node -and (Within-OEP $node $root)) { return $node }
    if ($InstallRoot) {
        $pointer = Join-Path $InstallRoot 'current.json'
        if ([IO.File]::Exists($pointer)) {
            $current = Read-OEP $pointer
            [void](Version-OEP $current.version)
            return (Node-OEP (Join-Path $InstallRoot $current.version))
        }
    }
    Node-OEP $null
}
function Check-Prerequisites($Release) {
    if ($env:OS -ne 'Windows_NT' -or [Runtime.InteropServices.RuntimeInformation]::OSArchitecture -ne 'X64') {
        Fail-OEP '需要 Windows x64。'
    }
    # The desktop flavor bundles Python like the bundled flavor and runs Node on OEP.exe.
    $desktop = $Release.manifest.variant -ceq 'desktop'
    $bundled = $desktop -or $Release.manifest.variant -ceq 'bundled'
    $node = if ($desktop) { Entry-OEP $Release.root 'OEP.exe' } elseif ($bundled) { Entry-OEP $Release.root 'vendor/node/node.exe' } else { Node-OEP $null }
    $nodePath = if ($desktop) { 'OEP.exe' } else { 'vendor/node/node.exe' }
    Check-OEP '執行 Node.js 版本檢查失敗。' $nodePath
    $check = "process.versions.node.split('.')[0]+'/'+process.arch"
    $found = if (!$node -or ![IO.File]::Exists($node)) { $null }
        elseif ($desktop) { Invoke-NodeOEP $node @('-p', $check) | Where-Object { $_ -is [string] } | Select-Object -First 1 }
        else { & $node -p $check 2>$null }
    if ($found -ne '24/x64') {
        if ($desktop) { Fail-OEP '發行套件內的 OEP 桌面程式無法執行 Node.js 檢查。' 'OEP.exe' }
        if ($bundled) { Fail-OEP '發行套件內的 Node.js 執行環境無法使用。' 'vendor/node/node.exe' }
        Fail-OEP '需要 Node.js 24 x64。請安裝後重新執行。' 'node.exe'
    }
    $python = if ($env:OEP_PYTHON) { $env:OEP_PYTHON } else { 'python.exe' }
    Check-OEP '需要 Python 3.12 和 openpyxl、defusedxml。請依操作文件安裝。' 'python.exe'
    if ($bundled) {
        $python = Entry-OEP $Release.root 'vendor/python/python.exe'
        Check-OEP '發行套件內的 Python 執行環境無法使用。' 'vendor/python/python.exe'
        if (![IO.File]::Exists($python)) { throw 'Maintenance failed' }
    }
    $imports = if ($bundled) { 'import pypdf,pypdfium2; ' } else { '' }
    & $python -I -B -c "${imports}import sys,openpyxl,defusedxml; sys.exit(sys.version_info[:2] != (3,12))" 2>$null
    if ($LASTEXITCODE) { throw 'Maintenance failed' }
}
function Expand-Release($Archive, $Destination, [string]$PackageSha256, [string]$SetupPhase) {
    if (!$PackageSha256) {
        $sums = Root-OEP (Join-Path (Split-Path $Archive) 'SHA256SUMS')
        if (![IO.File]::Exists($sums)) { Fail-OEP 'ZIP 旁缺少 SHA256SUMS。' 'SHA256SUMS' }
        Check-OEP '讀取 ZIP 雜湊清單失敗。' $sums
        $pattern = '^([a-fA-F0-9]{64})  ' + [regex]::Escape([IO.Path]::GetFileName($Archive)) + '$'
        $matchesForZip = @(Get-Content -LiteralPath $sums | Where-Object { $_ -cmatch $pattern })
        if ($matchesForZip.Count -ne 1) { Fail-OEP 'ZIP 的 SHA-256 與 SHA256SUMS 不符。' $Archive }
        $PackageSha256 = $matchesForZip[0].Substring(0,64)
    }
    # Hold the file open with read sharing from verification until the extractor finishes.
    Check-OEP '開啟 ZIP 失敗。' $Archive
    $locked = [IO.File]::OpenRead($Archive)
    try {
        $clock = if (Get-Command Write-SetupLog -ErrorAction SilentlyContinue) { [Diagnostics.Stopwatch]::StartNew() }
        $hashProgress = $SetupProgress -and $MaintenanceProgressHandler -and $SetupPhase -eq 'verify'
        try {
            if ($hashProgress) { $actual = Hash-OEP $Archive -ProgressPhase $SetupPhase }
            else {
                Write-MaintenanceProgress $SetupPhase
                $actual = Hash-OEP $Archive
            }
            if ($PackageSha256 -ne $actual) { Fail-OEP 'ZIP 的 SHA-256 與 SHA256SUMS 不符。' $Archive }
        } finally { if ($clock) { Write-SetupLog "package verify: $($clock.ElapsedMilliseconds) ms" } }
        if ($clock) { $clock.Restart() }
        Write-MaintenanceProgress 'extract'
        try { Expand-VerifiedRelease $Archive $Destination }
        finally { if ($clock) { Write-SetupLog "package extract: $($clock.ElapsedMilliseconds) ms" } }
    } finally { $locked.Dispose() }
}
function Write-ExtractionNoteOEP([string]$Message) {
    if (Get-Command Write-SetupLog -ErrorAction SilentlyContinue) { Write-SetupLog $Message }
    else { Write-Warning $Message }
}
function Invoke-ReleaseTarOEP($Tar, $Archive, $Destination) {
    # Use a Windows working directory and pass ZIP names through libarchive as UTF-8.
    # NSIS puts release.zip beside the extraction directory. Keep the user profile out of tar's argv on that path.
    $archiveArgument = if ([string]::Equals([IO.Path]::GetDirectoryName($Archive), [IO.Path]::GetDirectoryName($Destination),
            [StringComparison]::Ordinal)) {
        '..\' + [IO.Path]::GetFileName($Archive)
    } else { $Archive }
    $info = [Diagnostics.ProcessStartInfo]::new($Tar, ('--options zip:hdrcharset=UTF-8 -xmf ' + (Quote-ArgumentOEP $archiveArgument)))
    $info.WorkingDirectory = $Destination
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardError = $true
    $info.StandardErrorEncoding = [Text.Encoding]::UTF8
    try {
        $process = [Diagnostics.Process]::Start($info)
        try {
            # Windows PowerShell can turn a native stderr line into a terminating error when using 2>&1.
            $errors = $process.StandardError.ReadToEnd()
            $process.WaitForExit()
            $exitCode = $process.ExitCode
        } finally { $process.Dispose() }
    } catch {
        Write-ExtractionNoteOEP ('tar: launch or wait failed: ' + $_.Exception.GetBaseException().Message)
        return $false
    }
    if ($exitCode -eq 0) { return $true }
    $tail = ($errors.TrimEnd() -split '\r?\n' | Select-Object -Last 3) -join ' | '
    Write-ExtractionNoteOEP "tar: exit code $exitCode | stderr: $tail"
    return $false
}
function Initialize-ZipExtractorOEP {
    if ('OEP.ZipExtractor' -as [type]) { return }
    Add-TypeOEP -Assemblies @('System.dll', 'System.Core.dll', 'System.IO.Compression.dll') -Source @'
using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Threading;
using System.Threading.Tasks;

namespace OEP {
    public static class ZipExtractor {
        static readonly PropertyInfo CrcProperty = typeof(ZipArchiveEntry).GetProperty("Crc32");
        static readonly FieldInfo CrcField = typeof(ZipArchiveEntry).GetField("_crc32", BindingFlags.NonPublic | BindingFlags.Instance);
        static readonly uint[] CrcTable = BuildTable();

        static uint[] BuildTable() {
            var table = new uint[256];
            for (uint i = 0; i < 256; i++) {
                uint value = i;
                for (int bit = 0; bit < 8; bit++)
                    value = (value & 1) != 0 ? 0xEDB88320u ^ (value >> 1) : value >> 1;
                table[i] = value;
            }
            return table;
        }

        public static void Extract(string archive, string destination, int count) {
            // ZipArchive streams share a seek position. Give each worker its own reader and buffer.
            int workers = Math.Min(Math.Min(Environment.ProcessorCount, 4), Math.Max(1, (count + 63) / 64));
            int next = -1;
            Parallel.For(0, workers, (worker, state) => {
                var directories = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                var buffer = new byte[256 * 1024];
                using (var stream = File.OpenRead(archive))
                using (var zip = new ZipArchive(stream, ZipArchiveMode.Read, true)) {
                    var entries = zip.Entries;
                    while (!state.IsExceptional) {
                        int index = Interlocked.Increment(ref next);
                        if (index >= count) break;
                        var entry = entries[index];
                        try {
                            string path = Path.Combine(destination, entry.FullName.Replace('/', '\\'));
                            string parent = Path.GetDirectoryName(path);
                            if (directories.Add(parent)) Directory.CreateDirectory(parent);
                            CopyEntry(entry, path, buffer);
                        } catch (Exception error) {
                            throw new IOException("entry " + entry.FullName + ": " + error.Message, error);
                        }
                    }
                }
            });
        }

        static void CopyEntry(ZipArchiveEntry entry, string path, byte[] buffer) {
            using (var source = entry.Open())
            using (var target = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None)) {
                uint crc = 0xFFFFFFFFu;
                int read;
                while ((read = source.Read(buffer, 0, buffer.Length)) > 0) {
                    for (int i = 0; i < read; i++) crc = CrcTable[(crc ^ buffer[i]) & 0xFF] ^ (crc >> 8);
                    target.Write(buffer, 0, read);
                }
                if (target.Position != entry.Length) throw new InvalidDataException("size mismatch");
                object expected = CrcProperty != null ? CrcProperty.GetValue(entry, null) :
                    CrcField != null ? CrcField.GetValue(entry) : null;
                if (expected != null && (crc ^ 0xFFFFFFFFu) != Convert.ToUInt32(expected))
                    throw new InvalidDataException("CRC mismatch");
            }
        }
    }
}
'@
}
function Expand-VerifiedRelease($Archive, $Destination) {
    Check-OEP '開啟 ZIP 失敗。' $Archive
    if ($PSVersionTable.PSEdition -eq 'Desktop') {
        Add-Type -AssemblyName System.IO.Compression.FileSystem
    }
    $zip = [IO.Compression.ZipFile]::OpenRead($Archive)
    try {
        $entries = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
        foreach ($entry in $zip.Entries) {
            Assert-EntryOEP $Archive $entry.FullName
            $mode = ($entry.ExternalAttributes -shr 16) -band 0xf000
            if (!$entries.Add($entry.FullName) -or ($mode -ne 0 -and $mode -ne 0x8000) -or ($entry.ExternalAttributes -band 0x450)) {
                Fail-OEP '壓縮檔含有連結、目錄或重複項目。' $entry.FullName
            }
        }
    } finally { $zip.Dispose() }
    # Both extractors read the ZIP held open by Expand-Release after its SHA-256 check.
    Check-OEP '解壓縮 ZIP 或核對 CRC 失敗。' $Archive
    [void][IO.Directory]::CreateDirectory($Destination)
    $tar = Join-Path $env:SystemRoot 'System32/tar.exe'
    if ([IO.File]::Exists($tar)) {
        if (Invoke-ReleaseTarOEP $tar $Archive $Destination) { return }
    } else { Write-ExtractionNoteOEP 'tar: executable unavailable' }

    Write-ExtractionNoteOEP 'extract: using .NET ZIP extraction'
    # Windows PowerShell's .NET Framework can hit MAX_PATH when tar left deep files behind.
    $zipDestination = if ($PSVersionTable.PSEdition -ne 'Desktop') { $Destination }
        elseif ($Destination.StartsWith('\\')) { '\\?\UNC\' + $Destination.Substring(2) }
        else { '\\?\' + $Destination }
    # Antivirus can hold files that tar just wrote; retry the cleanup briefly.
    for ($attempt = 1; [IO.Directory]::Exists($zipDestination); $attempt++) {
        try { [IO.Directory]::Delete($zipDestination, $true) }
        catch {
            if ($attempt -ge 10) { Write-ExtractionNoteOEP ('extract: cleanup failed: ' + $_.Exception.Message); throw }
            Start-Sleep -Milliseconds 500
        }
    }
    [void][IO.Directory]::CreateDirectory($zipDestination)
    try { Initialize-ZipExtractorOEP }
    catch { Write-ExtractionNoteOEP ('extract: CRC helper unavailable, relying on the verified archive SHA-256: ' + $_.Exception.Message) }
    try {
        if ('OEP.ZipExtractor' -as [type]) {
            [OEP.ZipExtractor]::Extract($Archive, $zipDestination, $entries.Count)
        } else {
            # Compilation can be blocked by policy. The verified archive and file sizes still protect this path.
            $zip = [IO.Compression.ZipFile]::OpenRead($Archive)
            try {
                $directories = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
                $buffer = [byte[]]::new(256KB)
                foreach ($entry in $zip.Entries) {
                    $path = [IO.Path]::Combine($zipDestination, $entry.FullName.Replace('/', '\'))
                    $parent = [IO.Path]::GetDirectoryName($path)
                    if ($directories.Add($parent)) { [void][IO.Directory]::CreateDirectory($parent) }
                    $source = $entry.Open()
                    try {
                        $target = [IO.File]::Open($path, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
                        try {
                            while (($read = $source.Read($buffer, 0, $buffer.Length)) -gt 0) { $target.Write($buffer, 0, $read) }
                            if ($target.Position -ne $entry.Length) { throw 'size mismatch' }
                        } finally { $target.Dispose() }
                    } finally { $source.Dispose() }
                }
            } finally { $zip.Dispose() }
        }
    } catch {
        Write-ExtractionNoteOEP ('extract: failed: ' + $_.Exception.GetBaseException().Message)
        throw 'Maintenance failed'
    }
}
function Read-ReleaseOEP($sourcePath, $scratch, [string]$SetupPhase, [switch]$VerifiedPayload) {
    if ($VerifiedPayload) {
        if (!(Within-OEP $PSScriptRoot $sourcePath)) { Fail-OEP '安裝程式的來源目錄不符。' $sourcePath }
        $script:maintenanceRoot = $sourcePath
    } else {
        if (![IO.File]::Exists($sourcePath)) { Fail-OEP '請指定 ZIP 檔及同一目錄下的 SHA256SUMS。' $sourcePath }
        Expand-Release $sourcePath $scratch -SetupPhase $SetupPhase
        $sourcePath = $scratch
    }
    $release = Read-ReleaseManifestOEP $sourcePath
    Verify-OEP $sourcePath $release.manifest.files 'config/release.manifest.json' -MetadataOnly -SetupPhase 'inventory'
    $release
}
function Read-ReleaseManifestOEP($sourcePath) {
    $manifestName = 'config/release.manifest.json'
    $manifestPath = Root-OEP (Join-Path $sourcePath $manifestName)
    if ((Get-Item -LiteralPath $manifestPath -Force -ErrorAction SilentlyContinue).LinkType -eq 'HardLink') {
        Fail-OEP '發現檔案或目錄連結。' $manifestPath $sourcePath
    }
    $manifest = Read-OEP $manifestPath $sourcePath
    if ($manifest.format -ne 1 -or $manifest.platform -cne 'windows-x64' -or !$manifest.files) {
        Fail-OEP '發行清單格式不符。' $manifestPath $sourcePath
    }
    $version = Version-OEP $manifest.version (Relative-OEP $manifestPath $sourcePath)
    $manifestHash = Hash-OEP $manifestPath $sourcePath
    @{ root = $sourcePath; manifest = $manifest; version = $version; hash = $manifestHash
        manifestSize = [IO.FileInfo]::new($manifestPath).Length }
}
function Copy-ReleaseOEP($Release, $Source, $Destination, $CopyPhase, $VerifyPhase) {
    $manifestName = 'config/release.manifest.json'
    $paths = @($Release.manifest.files.path) + $manifestName
    $total = $paths.Count
    $done = 0
    $progress = Start-MaintenanceProgress $CopyPhase $total
    foreach ($relative in $paths) {
        $file = Entry-OEP $Destination $relative
        if ((Test-OptionalHelperOEP $relative) -and ![IO.File]::Exists((Entry-OEP $Source $relative))) {
            Write-HelperMissingOEP $relative
            continue
        }
        Check-OEP '複製或解除封鎖發行檔案失敗。' $file
        [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($file))
        [IO.File]::Copy((Entry-OEP $Source $relative), $file)
        # Drop the download mark so the desktop executable starts from its shortcut without a security prompt.
        if ($relative -match '\.(?:ps1|vbs|exe|dll)$') { Unblock-File -LiteralPath $file }
        if ($progress -and (((++$done) -band 15) -eq 0 -or $done -eq $total)) {
            Update-MaintenanceProgress $progress $CopyPhase $done $total
        }
    }
    Verify-OEP $Destination $Release.manifest.files $manifestName -MetadataOnly -SetupPhase $VerifyPhase
    if ([IO.FileInfo]::new((Entry-OEP $Destination $manifestName)).Length -ne $Release.manifestSize) {
        Fail-OEP '已複製的發行清單大小不符。' $manifestName
    }
}

function Move-ReleaseDirectoryOEP($Source, $Destination, [switch]$AllowCopy) {
    foreach ($delay in @(1, 2, 4, 8, 15, 30, 0)) {
        try {
            [IO.Directory]::Move($Source, $Destination)
            return $true
        } catch [IO.IOException], [UnauthorizedAccessException] {
            $message = $_.Exception.GetBaseException().Message -replace '[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]', ' '
            Write-Warning "Release directory rename failed: $message"
            if (![IO.Directory]::Exists($Source) -or (Test-Path -LiteralPath $Destination)) { throw }
            if (!$delay) {
                if ($AllowCopy) { return $false }
                throw
            }
            Start-Sleep -Seconds $delay
        }
    }
}

function Prepare-StagedReleaseOEP($Release, $stage) {
    $sourcePath = $Release.root
    Check-OEP '建立發行版本的安裝目錄失敗。' $stage
    [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($stage))
    $moved = $false
    if ([IO.Path]::GetPathRoot($sourcePath) -eq [IO.Path]::GetPathRoot($stage)) {
        Write-MaintenanceProgress 'stage'
        Check-OEP '將已驗證的檔案移入暫存目錄失敗。' $stage
        try {
            [IO.Directory]::Move($sourcePath, $stage)
            $moved = $true
            if ($script:maintenanceRoot -eq $sourcePath) { $script:maintenanceRoot = $stage }
        } catch [IO.IOException], [UnauthorizedAccessException] {
            # A scanner can temporarily hold the extracted directory open. Copy into an empty stage instead.
            if (![IO.Directory]::Exists($sourcePath) -or [IO.Directory]::Exists($stage)) { throw }
        }
    }
    if (!$moved) { Copy-ReleaseOEP $Release $sourcePath $stage 'copy' 'staged' }
}

function Publish-StagedReleaseOEP($Release, $target, $stage) {
    Write-MaintenanceProgress 'publish'
    $original = Root-OEP ($stage + '-original')
    $copy = $null
    Check-OEP '將暫存目錄移入發行版本目錄失敗。' $target
    if ([IO.Directory]::Exists($target)) { [void](Move-ReleaseDirectoryOEP $target $original) }
    try {
        if (!(Move-ReleaseDirectoryOEP $stage $target -AllowCopy)) {
            # A locked stage can still be readable. Verify a fresh copy before publishing it
            # so recovery never finds a partially copied release in the version directory.
            $copyPath = Root-OEP ($stage + '-copy')
            if (Test-Path -LiteralPath $copyPath) { Fail-OEP '複製用暫存目錄已存在。' $copyPath }
            $copy = $copyPath
            Copy-ReleaseOEP $Release $stage $copy 'publish-copy' 'publish-verify'
            Check-OEP '將複製的暫存目錄移入發行版本目錄失敗。' $target
            [void](Move-ReleaseDirectoryOEP $copy $target)
            Clear-OEPArtifact $stage -Directory -BestEffort
        }
    } catch {
        if ([IO.Directory]::Exists($original)) { [void](Move-ReleaseDirectoryOEP $original $target) }
        throw
    } finally { Clear-OEPArtifact $copy -Directory }
    if ($script:maintenanceRoot -eq $stage) { $script:maintenanceRoot = $target }
    Clear-OEPArtifact $original -Directory
}
function Stage-ReleaseOEP($Release, $target, $stage) {
    Prepare-StagedReleaseOEP $Release $stage
    Publish-StagedReleaseOEP $Release $target $stage
}
# The version folder that current.json names must hold that verified release. A folder deleted, renamed or
# altered by hand is a broken installation that setup reinstalls, never "already installed".
# Returns intact, pointer (current.json names no valid version), missing (no folder), manifest (absent or a different
# release) or files (inventory differs).
# Files the runtime adds to __pycache__ do not count, as in the upgrade check.
# A version current.json may name: one string of three ASCII numbers that [version] accepts. Arrays, other digits,
# surrounding whitespace and out-of-range parts are not a version.
function Test-VersionTextOEP($Value) {
    $parsed = $null
    $Value -is [string] -and $Value -cmatch '\A[0-9]+\.[0-9]+\.[0-9]+\z' -and [version]::TryParse($Value, [ref]$parsed)
}
function Get-InstalledStateOEP($InstallRoot, $Pointer) {
    $failure = $script:failure
    # A failure the checks expect becomes a state. Anything else, such as a version folder that is a link
    # (Root-OEP), propagates with its own reason instead of the earlier one.
    $state = & {
        if (!(Test-VersionTextOEP $Pointer.version)) { return 'pointer' }
        $target = Root-OEP (Join-Path $InstallRoot $Pointer.version)
        if (!(Test-Path -LiteralPath $target)) { return 'missing' }
        if (![IO.Directory]::Exists($target)) { return 'manifest' }
        try { $release = Read-ReleaseManifestOEP $target } catch { return 'manifest' }
        if ($release.manifest.version -cne $Pointer.version -or
            ($Pointer.manifestSha256 -and $release.hash -cne $Pointer.manifestSha256)) { return 'manifest' }
        try { Verify-OEP $target $release.manifest.files 'config/release.manifest.json' -MetadataOnly -PreviewPythonCache }
        catch { return 'files' }
        'intact'
    }
    $script:failure = $failure
    $state
}
function Write-InstalledStateOEP([string]$Version, [string]$State) {
    if ($State -ceq 'pointer') { 'current.json names no valid version' }
    elseif ($State -ceq 'missing') { "current.json names $Version but its folder is missing" }
    else { "current.json names $Version but its folder failed verification ($State)" }
}
# OEP is per-user and needs no administrator rights. A setup that runs elevated still works for the same account,
# but anything it starts (the built-in gateway) keeps running elevated, and for another administrator account
# %LOCALAPPDATA% is that account's profile. Tests stub the check with OEP_TEST_ELEVATED (same or other).
function Get-ElevationOEP {
    if ($env:OEP_MAINTENANCE_TEST -eq '1' -and $env:OEP_TEST_ELEVATED) { return $env:OEP_TEST_ELEVATED }
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    if (!([Security.Principal.WindowsPrincipal]::new($identity)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        return $null
    }
    # Compare with the account that owns this session's desktop (Explorer). Only the comparison is logged.
    try {
        $session = [Diagnostics.Process]::GetCurrentProcess().SessionId
        $shell = Get-CimInstance Win32_Process -Filter "Name = 'explorer.exe' AND SessionId = $session" | Select-Object -First 1
        $owner = if ($shell) { (Invoke-CimMethod -InputObject $shell -MethodName GetOwnerSid).Sid }
        if (!$owner) { return 'unknown' }
        if ($owner -ceq $identity.User.Value) { 'same' } else { 'other' }
    } catch { 'unknown' }
}
function Get-ElevationWarningOEP {
    "OEP 只需一般權限安裝。以系統管理員身分執行可能讓 OEP 無法開啟。請關閉後直接雙擊安裝檔重新執行。`n" +
        'OEP only needs normal user rights to install. Running setup as administrator can stop OEP from opening. ' +
        'Close setup and double-click the installer to run it again.'
}
function Verify-StagedRelease($Release, $Target) {
    $manifestName = 'config/release.manifest.json'
    Verify-OEP $Target $Release.manifest.files $manifestName -MetadataOnly
    $path = Join-Path $Target $manifestName
    if ((Hash-OEP $path $Target) -cne $Release.hash) { Fail-OEP '相同版本的發行清單不同。' $path $Target }
}
