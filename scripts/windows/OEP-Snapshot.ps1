function BaseCredentialNames-OEP {
    'OEP_LITELLM_BASE_URL'
    'OEP_LITELLM_API_KEY'
    'OEP_TELEGRAM_MAIN_BOT_TOKEN'
    'OEP_TELEGRAM_BI_BOT_TOKEN'
    'OEP_TELEGRAM_ALLOWED_USER_ID'
}
function CredentialNames-OEP($Path) {
    BaseCredentialNames-OEP
    $report = Join-Path ([IO.Path]::GetTempPath()) ("OEP-credentials-" + [guid]::NewGuid() + '.json')
    try {
        Invoke-Snapshot 'credentials' $Path $report
        Read-OEP $report
    } finally { Clear-OEPArtifact $report }
}
function Snapshot-ToolOEP { Join-Path (Maintenance-Root) 'scripts/windows/data-snapshot.mjs' }
function CredentialStatus-OEP($Names) {
    $gateway = Invoke-OEPDataTool (Maintenance-Node) (Snapshot-ToolOEP) @('gateway-credential-status') '讀取 Gateway 認證狀態失敗。' 'web/web.sqlite'
    $gateway = $gateway | ConvertFrom-Json
    Check-OEP '讀取使用者認證狀態失敗。' 'web/web.sqlite'
    foreach ($name in $Names) {
        $configured = if ($gateway.PSObject.Properties[$name]) { $gateway.$name }
            else { ![string]::IsNullOrWhiteSpace([Environment]::GetEnvironmentVariable($name, 'User')) }
        $status = if ($configured) { '已設定' } else { '未設定' }
        Write-Output "$name $status"
    }
}
function Invoke-Snapshot($Mode, $Source, $Destination) {
    [void](Invoke-OEPDataTool (Maintenance-Node) (Snapshot-ToolOEP) @($Mode, $Source, $Destination) 'SQLite 快照或資料比對失敗。' 'scripts/windows/data-snapshot.mjs')
}
function Invoke-OEPDataTool($Node, $Program, $Arguments, $Fallback, $Path) {
    Check-OEP $Fallback $Path
    $PSNativeCommandUseErrorActionPreference = $false
    # The data tools read their SQL definitions from the release that holds them (OEP_REPO_ROOT, else the
    # working directory). Maintenance can start anywhere, for example in the desktop installer's temporary
    # folder, so run each tool from its own release root: scripts/windows/<tool> three levels down.
    $release = Split-Path (Split-Path (Split-Path $Program))
    $previousRepo = $env:OEP_REPO_ROOT
    $env:OEP_REPO_ROOT = $release
    Push-Location -LiteralPath $release
    try {
        $output = if (DesktopNode-OEP $Node) {
            @(Invoke-NodeOEP $Node (@('--disable-warning=ExperimentalWarning', $Program) + $Arguments) $release)
        } else { @(& $Node --disable-warning=ExperimentalWarning $Program @Arguments 2>&1) }
    } finally {
        Pop-Location
        $env:OEP_REPO_ROOT = $previousRepo
    }
    if ($LASTEXITCODE) {
        foreach ($line in $output) {
            if ($line -is [Management.Automation.ErrorRecord] -and
                $line.ToString() -cmatch '^【(?<path>[^:\\\x00-\x1f】]+)】(?<check>[^\x00-\x1f]+。)$' -and
                $Matches.path -notmatch '^/|(?:^|/)\.\.(?:/|$)') {
                Fail-OEP $Matches.check $Matches.path
            }
        }
        Fail-OEP $Fallback $Path
    }
    $output | Where-Object { $_ -is [string] }
}
function Read-Backup($Path) {
    $manifestPath = Root-OEP (Join-Path $Path 'backup.manifest.json')
    $manifest = Read-OEP $manifestPath $Path
    if ($manifest.format -ne 1 -or $manifest.tool -cne 'OEP.Backup' -or !$manifest.Contains('inventory') -or
        $manifest.databases -isnot [Collections.IDictionary]) {
        Fail-OEP '備份清單格式錯誤。' $manifestPath $Path
    }
    Verify-OEP $Path $manifest.inventory 'backup.manifest.json'
    if (($manifest.credentials -join '|') -cne ((CredentialNames-OEP $Path) -join '|')) {
        Fail-OEP '備份憑證名稱與資料庫不符。' 'web/web.sqlite'
    }
    $manifest
}
function Reconcile-Snapshot($Path, $Backup) {
    Invoke-Snapshot 'reconcile-restore' $Path (Join-Path $Backup 'backup.manifest.json')
}
function New-Backup($Source, $Destination, $Version) {
    Check-OEP '建立備份目錄失敗。' $Destination
    [void][IO.Directory]::CreateDirectory($Destination)
    $id = [guid]::NewGuid().ToString('N')
    $stage = Join-Path $Destination ".oep-backup-$id"
    $name = 'OEP-backup-' + [DateTime]::UtcNow.ToString('yyyyMMddTHHmmssfffffffZ') + "-$id"
    $target = Join-Path $Destination $name
    Check-OEP '建立暫存備份目錄失敗。' $stage $Destination
    [void][IO.Directory]::CreateDirectory($stage)
    try {
        $tool = Snapshot-ToolOEP
        $result = Invoke-OEPDataTool (Maintenance-Node) $tool @('backup', $Source, $stage) '建立資料備份失敗。' 'scripts/windows/data-snapshot.mjs'
        Check-OEP '讀取備份檔案清單失敗。' 'backup.manifest.json'
        $manifest = $result | ConvertFrom-Json -AsHashtable
        $manifest.format = 1
        $manifest.tool = 'OEP.Backup'
        $manifest.backupId = $name
        $manifest.createdAt = [DateTime]::UtcNow.ToString('o')
        $manifest.oepVersion = $Version
        $manifest.credentials = @(BaseCredentialNames-OEP) + @($manifest.credentialRefs)
        $manifest.Remove('credentialRefs')
        $manifest.credentialNotice = '備份未讀取使用者環境變數的值。請重新設定下列名稱。'
        Write-OEP (Join-Path $stage 'backup.manifest.json') $manifest
        Check-OEP '發布已完成的備份目錄失敗。' $target $Destination
        [IO.Directory]::Move($stage, $target)
        $target
    } finally { Clear-OEPArtifact $stage -Directory }
}
function Installed-Version($Root) {
    $pointer = Root-OEP (Join-Path $Root 'current.json')
    if ([IO.File]::Exists($pointer)) { return (Version-OEP (Read-OEP $pointer).version).ToString() }
    $release = Join-Path $PSScriptRoot '../../config/release.manifest.json'
    if ([IO.File]::Exists($release)) { return (Version-OEP (Read-OEP $release).version).ToString() }
    $package = Join-Path $PSScriptRoot '../../package.json'
    (Version-OEP (Read-OEP $package).version).ToString()
}
function Copy-RestoreStage($Backup, $Manifest, $Stage) {
    Check-OEP '建立暫存回復目錄失敗。' '.'
    [void][IO.Directory]::CreateDirectory($Stage)
    foreach ($entry in $Manifest.inventory) {
        $path = Entry-OEP $Stage $entry.path
        Check-OEP '從備份複製檔案失敗。' $entry.path
        [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($path))
        [IO.File]::Copy((Entry-OEP $Backup $entry.path), $path)
    }
    Verify-OEP $Stage $Manifest.inventory 'backup.manifest.json'
    Reconcile-Snapshot $Stage $Backup
}

function Move-RestoreStage($Stage, $DataRoot, $Original, [scriptblock]$BeforeSwap) {
    Check-OEP '重新命名原目錄或移入已驗證的還原目錄失敗。' $DataRoot
    if ([IO.Directory]::Exists($DataRoot)) { [IO.Directory]::Move($DataRoot, $Original) }
    try {
        if ($BeforeSwap) { & $BeforeSwap }
        [IO.Directory]::Move($Stage, $DataRoot)
    }
    catch {
        if ([IO.Directory]::Exists($Original) -and ![IO.Directory]::Exists($DataRoot)) {
            [IO.Directory]::Move($Original, $DataRoot)
        }
        throw
    }
}
