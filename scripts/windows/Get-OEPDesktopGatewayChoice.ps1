# Read only the state that the native setup page displays. The verified release's
# gateway-handoff tool does the full discovery again if setup proceeds.
function Read-PreflightJson([string]$Path) {
    try {
        $file = [IO.FileInfo]::new($Path)
        if ($file.Exists -and $file.Length -le 65536) { Read-SetupJson $Path }
    } catch { }
}

function ConvertTo-PreflightGatewayUri([string]$Value) {
    if (!$Value -or $Value.Length -gt 2048) { return }
    $Value = $Value.Trim()
    $uri = $null
    if ($Value -match '^https?://' -and $Value -notmatch '[\x00-\x20\x7f\\?#]' -and
        [Uri]::TryCreate($Value, [UriKind]::Absolute, [ref]$uri) -and !$uri.UserInfo) { $uri }
}

function Test-PreflightLoopback([Uri]$Uri) {
    $Uri -and ($Uri.IsLoopback -or $Uri.Host -eq 'localhost.')
}

function Read-PreflightGatewayAddress {
    $address = $env:OEP_LITELLM_BASE_URL
    # Synthetic installs inject the address without reading this Windows account's settings.
    if ($env:OEP_TEST_ISOLATED_INSTALL -eq '1') { return $address }
    $database = Join-Path $DataRoot 'web\web.sqlite'
    $hasDatabase = [IO.File]::Exists($database)
    if ($address -and !$hasDatabase) { return $address }
    try {
        Write-SetupLog 'gateway preflight saved address helper: starting'
        $helperClock = [Diagnostics.Stopwatch]::StartNew()
        Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class OepSetupGatewayAddress {
    [StructLayout(LayoutKind.Sequential)]
    private struct Credential {
        public uint Flags, Type;
        public IntPtr Target, Comment;
        public System.Runtime.InteropServices.ComTypes.FILETIME Written;
        public uint Size;
        public IntPtr Blob;
    }

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode)]
    private static extern bool CredRead(string target, uint type, uint flags, out IntPtr pointer);
    [DllImport("advapi32.dll")]
    private static extern void CredFree(IntPtr pointer);
    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    private static extern int sqlite3_open_v2(byte[] path, out IntPtr db, int flags, IntPtr vfs);
    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    private static extern int sqlite3_prepare_v2(IntPtr db, string sql, int length, out IntPtr stmt, IntPtr tail);
    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    private static extern int sqlite3_step(IntPtr stmt);
    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    private static extern int sqlite3_finalize(IntPtr stmt);
    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    private static extern int sqlite3_close(IntPtr db);

    public static string Read() {
        IntPtr pointer;
        if (!CredRead("OEP/Gateway/base-url", 1, 0, out pointer)) return null;
        try {
            var credential = (Credential)Marshal.PtrToStructure(pointer, typeof(Credential));
            var bytes = new byte[credential.Size];
            if (bytes.Length > 0) Marshal.Copy(credential.Blob, bytes, 0, bytes.Length);
            return Encoding.UTF8.GetString(bytes);
        } finally { CredFree(pointer); }
    }

    public static bool PrefersStored(string path) {
        IntPtr db, stmt;
        var result = sqlite3_open_v2(Encoding.UTF8.GetBytes(path + "\0"), out db, 1, IntPtr.Zero);
        try {
            if (result != 0) return false;
            // Same read-only test as prefersStoredGateway in gateway-handoff.ts.
            const string sql = "SELECT 1 FROM web_settings_audit WHERE section IN " +
                "('gateway-connection', 'gateway-handoff-configured', 'gateway-handoff-pending') OR section LIKE 'gateway-setup-locale:%' LIMIT 1";
            if (sqlite3_prepare_v2(db, sql, -1, out stmt, IntPtr.Zero) != 0) return false;
            try { return sqlite3_step(stmt) == 100; } // SQLITE_ROW
            finally { sqlite3_finalize(stmt); }
        } finally { if (db != IntPtr.Zero) sqlite3_close(db); }
    }
}
'@
        Write-SetupLog "gateway preflight saved address helper: $($helperClock.ElapsedMilliseconds) ms"
        $helperClock.Restart()
        if ($address -and ![OepSetupGatewayAddress]::PrefersStored($database)) { return $address }
        $saved = [OepSetupGatewayAddress]::Read()
        if ($null -ne $saved) { return $saved }
    } catch { if ($address) { return $address } }
    finally {
        if ($helperClock) { Write-SetupLog "gateway preflight saved address lookup: $($helperClock.ElapsedMilliseconds) ms" }
    }
    [Environment]::GetEnvironmentVariable('OEP_LITELLM_BASE_URL', 'User')
}

function Get-PreflightGatewayPort($Settings) {
    if ($null -eq $Settings.port) { return 4000 }
    if (($Settings.port -is [int] -or $Settings.port -is [long]) -and $Settings.port -ge 1024 -and $Settings.port -le 65535) {
        return [int]$Settings.port
    }
}

function Test-PreflightGatewayHealth([Uri]$Health) {
    try {
        $request = [Net.HttpWebRequest][Net.WebRequest]::Create($Health)
        $request.Proxy = $null
        $request.AllowAutoRedirect = $false
        $request.Timeout = 350
        $response = $request.GetResponse()
        try { $response.StatusCode -eq [Net.HttpStatusCode]::OK }
        finally { $response.Dispose() }
    } catch { $false }
}

function Find-PreflightLocalGateway([string]$OepHome, [int]$BuiltinPort) {
    $candidates = @()
    $handoff = Read-PreflightJson (Join-Path $OepHome 'handoff.json')
    if ($handoff.formatVersion -eq 1 -and $handoff.installDir -and $handoff.version) {
        $base = ConvertTo-PreflightGatewayUri $handoff.baseUrl
        $health = ConvertTo-PreflightGatewayUri $handoff.healthUrl
        if ((Test-PreflightLoopback $health) -and $base.Authority -eq $health.Authority -and $base.Scheme -eq $health.Scheme) {
            $candidates += $health
        }
    }
    $aepHome = Join-Path $env:LOCALAPPDATA 'AgenticEngineeringPlatform\gateway'
    $aep = Read-PreflightJson (Join-Path $aepHome 'gateway.json')
    $aepPort = Get-PreflightGatewayPort $aep
    $aepKeyFile = if ($aep.secrets_file -match '^[a-z]:[\\/]') { $aep.secrets_file } else { Join-Path $aepHome 'gateway.env' }
    if ($aepPort -and [IO.File]::Exists($aepKeyFile)) {
        $candidates += [Uri]"http://127.0.0.1:$aepPort/health/liveliness"
    }
    if ($env:OEP_TEST_ISOLATED_INSTALL -ne '1') {
        $candidates += [Uri]'http://127.0.0.1:4000/health/liveliness'
    }
    foreach ($candidate in ($candidates | Select-Object -Unique)) {
        if ($candidate.Scheme -eq 'http' -and $candidate.Port -eq $BuiltinPort) { continue }
        $probeClock = [Diagnostics.Stopwatch]::StartNew()
        $healthy = Test-PreflightGatewayHealth $candidate
        Write-SetupLog "gateway preflight loopback probe: $($probeClock.ElapsedMilliseconds) ms"
        if ($healthy) { return $true }
    }
    $false
}

function Test-PreflightCompanyConfig($Config) {
    # Match the setup-config.ts company contract before the release is available to load it.
    if ($Config -isnot [PSCustomObject] -or ($Config.formatVersion -isnot [long] -and $Config.formatVersion -isnot [int]) -or
        $Config.formatVersion -ne 1 -or $Config.authentication -cne 'windows-integrated') { return $false }
    $keys = $Config.PSObject.Properties.Name
    if ($keys | Where-Object { $_ -cnotin @('formatVersion', 'authentication', 'upstreamUrl', 'models', 'defaultModel', 'port', 'allowLan', 'mode') }) { return $false }
    if ('mode' -cin $keys -and $Config.mode -cnotin @('local', 'lan', 'remote')) { return $false }
    if ('port' -cin $keys -and ($null -eq $Config.port -or !(Get-PreflightGatewayPort $Config))) { return $false }
    if ('allowLan' -cin $keys -and $Config.allowLan -isnot [bool]) { return $false }
    $url = ConvertTo-PreflightGatewayUri $Config.upstreamUrl
    if (!$url -or $Config.upstreamUrl -match '[\s"'']' -or ($url.Scheme -ne 'https' -and
        ($url.Host -notin @('127.0.0.1', 'localhost') -or $url.IsDefaultPort))) { return $false }
    if ($Config.models -isnot [array] -or !$Config.models.Count -or $Config.models.Count -gt 64) { return $false }
    $names = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    $pattern = '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}\z'
    foreach ($model in $Config.models) {
        $name = $model
        if ($model -is [PSCustomObject]) {
            if ($model.PSObject.Properties.Name | Where-Object { $_ -cnotin @('name', 'upstream') }) { return $false }
            $name = $model.name
            if ($model.PSObject.Properties['upstream'] -and ($model.upstream -isnot [string] -or $model.upstream -cnotmatch $pattern)) { return $false }
        }
        if ($name -isnot [string] -or $name -cnotmatch $pattern -or !$names.Add($name)) { return $false }
    }
    'defaultModel' -cnotin $keys -or ($Config.defaultModel -is [string] -and $names.Contains($Config.defaultModel))
}

function Write-PreflightGatewayChoice([Diagnostics.Stopwatch]$Clock) {
    $phaseFile = Join-Path $PSScriptRoot 'gateway-phase.txt'
    [IO.File]::WriteAllText($phaseFile, 'company-config')
    $companyMode = $null
    if ($gatewayConfigDirectory) {
        $config = Read-PreflightJson (Join-Path $gatewayConfigDirectory 'oep-gateway.json')
        if (Test-PreflightCompanyConfig $config) { $companyMode = $config.mode }
    }
    Write-SetupLog "gateway preflight company config: $($Clock.ElapsedMilliseconds) ms"
    $Clock.Restart()
    [IO.File]::WriteAllText($phaseFile, 'saved-address')
    $address = ConvertTo-PreflightGatewayUri (Read-PreflightGatewayAddress)
    Write-SetupLog "gateway preflight saved address: $($Clock.ElapsedMilliseconds) ms"
    $Clock.Restart()
    [IO.File]::WriteAllText($phaseFile, 'builtin-settings')
    $customHome = ([string]$env:OEP_GATEWAY_HOME).Trim()
    $homePath = if ($customHome -and $env:OEP_TEST_ISOLATED_INSTALL -ne '1') { $customHome }
        else { Join-Path $env:LOCALAPPDATA 'oep-gateway' }
    $builtin = Read-PreflightJson (Join-Path $homePath 'gateway.json')
    $builtinPort = if ($builtin) { Get-PreflightGatewayPort $builtin }
    $installed = $builtin -and [IO.File]::Exists((Join-Path $homePath 'runtime\runtime.json'))
    $current = if ($address) {
        if (!(Test-PreflightLoopback $address)) { 'remote' }
        elseif ($installed -and $address.Scheme -eq 'http' -and $address.Port -eq $builtinPort) { 'local' }
        else { 'existing' }
    }
    $currentLan = $installed -and $builtin.allow_lan -is [bool] -and $builtin.allow_lan
    $savedMode = if ($current -eq 'remote') { 'remote' } elseif ($currentLan) { 'lan' }
    $defaultMode = if ($savedMode) { $savedMode } elseif ($companyMode) { $companyMode } else { 'local' }
    if ($savedMode) { [IO.File]::WriteAllText((Join-Path $PSScriptRoot 'gateway-saved-mode.txt'), $savedMode) }
    Write-SetupLog "gateway preflight built-in settings: $($Clock.ElapsedMilliseconds) ms"
    $Clock.Restart()
    [IO.File]::WriteAllText($phaseFile, 'loopback-health')
    $existing = $current -eq 'existing' -or (Find-PreflightLocalGateway $homePath $builtinPort)
    Write-SetupLog "gateway preflight loopback health: $($Clock.ElapsedMilliseconds) ms"
    # The rules collection can block in Windows policy providers. Setup queries it with a deadline only when applying local mode.
    $localDetail = if ($currentLan) { 'firewall' } elseif ($env:OEP_TEST_ISOLATED_INSTALL -eq '1') { 'local' } else { 'deferred' }
    $remoteDetail = if ($existing) { 'existing' } elseif ($current -eq 'remote') { 'remote' } else { 'new' }
    [IO.File]::WriteAllLines((Join-Path $PSScriptRoot 'gateway-choice.txt'),
        [string[]]@($defaultMode, $localDetail, $remoteDetail), [Text.Encoding]::ASCII)
    Write-SetupLog 'gateway preflight firewall: deferred to local setup'
}
