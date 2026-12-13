[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Log,
    [Parameter(Mandatory)][string]$SetupDirectory,
    [string]$DataRoot = $(if ($env:OEP_DATA_DIR) { $env:OEP_DATA_DIR } else { "$env:LOCALAPPDATA\OEP" }),
    [switch]$EmbeddedGatewayConfig
)
# Read only the state displayed on the native setup page. The verified release reads it again before applying a choice.
$ErrorActionPreference = 'Stop'
$clock = [Diagnostics.Stopwatch]::StartNew()
. "$PSScriptRoot/OEP-Maintenance.ps1"
function Write-SetupLog([string]$Text) { Add-OEPLog $Log $Text }
function Publish-PreflightMode([string]$Name, [string]$Mode) {
    if (!$Mode) { return }
    $path = Join-Path $PSScriptRoot "gateway-$Name-mode.txt"
    [IO.File]::WriteAllText("$path.tmp", $Mode)
    if ([IO.File]::Exists($path)) { [IO.File]::Replace("$path.tmp", $path, [NullString]::Value) }
    else { [IO.File]::Move("$path.tmp", $path) }
}
function Invoke-PreflightPhase([string]$Name, [scriptblock]$Work) {
    $started = $clock.ElapsedMilliseconds
    # Setup checks existence only. It never opens a file that the worker is writing.
    [IO.File]::WriteAllText((Join-Path $PSScriptRoot "gateway-phase-$Name"), '')
    Write-SetupLog "gateway preflight $Name start"
    try { & $Work }
    finally { Write-SetupLog "gateway preflight $Name end: $($clock.ElapsedMilliseconds - $started) ms" }
}

function Read-PreflightJson([string]$Path) {
    try {
        $file = [IO.FileInfo]::new($Path)
        if ($file.Exists -and $file.Length -le 65536) { [IO.File]::ReadAllText($Path, [Text.Encoding]::UTF8) | ConvertFrom-Json }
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
    Invoke-PreflightPhase 'saved-address-helper' {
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

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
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
        if (!CredRead("OEP/Gateway/base-url", 1, 0, out pointer)) {
            if (Marshal.GetLastWin32Error() == 1168) return null; // ERROR_NOT_FOUND
            throw new InvalidOperationException("Could not read the saved gateway address.");
        }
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
            if (result != 0) throw new InvalidOperationException("Could not open the saved gateway settings.");
            // Same read-only test as prefersStoredGateway in gateway-handoff.ts.
            const string sql = "SELECT 1 FROM web_settings_audit WHERE section IN " +
                "('gateway-connection', 'gateway-handoff-configured', 'gateway-handoff-pending') OR section LIKE 'gateway-setup-locale:%' LIMIT 1";
            if (sqlite3_prepare_v2(db, sql, -1, out stmt, IntPtr.Zero) != 0)
                throw new InvalidOperationException("Could not read the saved gateway settings.");
            try {
                result = sqlite3_step(stmt);
                if (result == 100) return true; // SQLITE_ROW
                if (result == 101) return false; // SQLITE_DONE
                throw new InvalidOperationException("Could not read the saved gateway settings.");
            }
            finally { sqlite3_finalize(stmt); }
        } finally { if (db != IntPtr.Zero) sqlite3_close(db); }
    }
}
'@
    }
    return Invoke-PreflightPhase 'saved-address-lookup' {
        if ($address -and ![OepSetupGatewayAddress]::PrefersStored($database)) { return $address }
        $saved = [OepSetupGatewayAddress]::Read()
        if ($null -ne $saved) { return $saved }
        [Environment]::GetEnvironmentVariable('OEP_LITELLM_BASE_URL', 'User')
    }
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
        $healthy = Invoke-PreflightPhase 'loopback-probe' { Test-PreflightGatewayHealth $candidate }
        if ($healthy) { return $true }
    }
    $false
}

function Test-PreflightCompanyConfig($Config) {
    # Match the setup-config.ts company contract before the release is available to load it.
    if ($Config -isnot [PSCustomObject] -or ($Config.formatVersion -isnot [long] -and $Config.formatVersion -isnot [int]) -or
        $Config.formatVersion -ne 1 -or $Config.authentication -cne 'windows-integrated') { return $false }
    $keys = $Config.PSObject.Properties.Name
    if ($keys | Where-Object { $_ -cnotin @('formatVersion', 'authentication', 'upstreamUrl', 'models', 'defaultModel', 'port', 'allowLan', 'mode', 'connectors') }) { return $false }
    # Connectors (setup-config.ts validates the values): only the Google client and the GitHub OAuth App.
    if ('connectors' -cin $keys -and ($Config.connectors -isnot [PSCustomObject] -or
        ($Config.connectors.PSObject.Properties.Name | Where-Object { $_ -cnotin @('google', 'github') }))) { return $false }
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

try {
    $companyMode = Invoke-PreflightPhase 'company-config' {
        $configPath = Join-Path $SetupDirectory 'oep-gateway.json'
        if ($EmbeddedGatewayConfig -and ![IO.File]::Exists($configPath)) { $configPath = Join-Path $PSScriptRoot 'oep-gateway.json' }
        $config = Read-PreflightJson $configPath
        if (Test-PreflightCompanyConfig $config) { $config.mode }
    }
    Publish-PreflightMode 'company' $companyMode
    $builtin = Invoke-PreflightPhase 'builtin-settings' {
        $customHome = ([string]$env:OEP_GATEWAY_HOME).Trim()
        $homePath = if ($customHome -and $env:OEP_TEST_ISOLATED_INSTALL -ne '1') { $customHome }
            else { Join-Path $env:LOCALAPPDATA 'oep-gateway' }
        $settings = Read-PreflightJson (Join-Path $homePath 'gateway.json')
        $installed = $settings -and [IO.File]::Exists((Join-Path $homePath 'runtime\runtime.json'))
        @{
            home = $homePath
            port = $(if ($settings) { Get-PreflightGatewayPort $settings })
            installed = $installed
            allowLan = $installed -and $settings.allow_lan -is [bool] -and $settings.allow_lan
        }
    }
    $current = Invoke-PreflightPhase 'saved-address' {
        $address = ConvertTo-PreflightGatewayUri (Read-PreflightGatewayAddress)
        if ($address) {
            if (!(Test-PreflightLoopback $address)) { 'remote' }
            elseif ($builtin.installed -and $address.Scheme -eq 'http' -and $address.Port -eq $builtin.port) { 'local' }
            else { 'existing' }
        }
    }
    $savedMode = if ($current -eq 'remote') { 'remote' } elseif ($builtin.allowLan) { 'lan' }
    $defaultMode = if ($savedMode) { $savedMode } elseif ($companyMode) { $companyMode } else { 'local' }
    # Publishing the resolved default also marks the saved-mode lookup complete when nothing was saved.
    Publish-PreflightMode 'default' $defaultMode
    $existing = Invoke-PreflightPhase 'loopback-health' {
        $current -eq 'existing' -or ($current -ne 'remote' -and (Find-PreflightLocalGateway $builtin.home $builtin.port))
    }
    # The rules collection can block in Windows policy providers. Setup queries it with a deadline only when applying local mode.
    $localDetail = if ($env:OEP_TEST_ISOLATED_INSTALL -eq '1') { 'local' } else { 'deferred' }
    $remoteDetail = if ($existing) { 'existing' } elseif ($current -eq 'remote') { 'remote' } else { 'new' }
    Invoke-PreflightPhase 'write-choice' {
        [IO.File]::WriteAllLines((Join-Path $PSScriptRoot 'gateway-choice.txt'),
            [string[]]@($defaultMode, $localDetail, $remoteDetail), [Text.Encoding]::ASCII)
    }
} catch {
    Write-SetupLog 'gateway preflight worker failed'
    exit 1
}
