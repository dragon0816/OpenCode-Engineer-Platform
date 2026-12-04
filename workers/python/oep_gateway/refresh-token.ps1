param([Parameter(Mandatory = $true)][string]$Base, [Parameter(Mandatory = $true)][string]$SignIn)
# Compatibility sign-in with .NET and the Windows logon credentials. It follows the same redirect rule as
# negotiate.py: HTTPS only, no userinfo, the upstream host or hosts under the last two DNS labels of the
# upstream, IP literals only when they are the upstream itself, at most 10 redirects. A refused hop prints
# its class (never its URL) and exits 16.
$ErrorActionPreference = 'Stop'
function Get-CanonicalHost([string]$Name) {
    $name = $Name.ToLowerInvariant()
    if ($name.Contains('.')) { return $name }
    try {
        $canonical = [Net.Dns]::GetHostEntry($name).HostName.TrimEnd('.').ToLowerInvariant()
        if ($canonical.Contains('.')) { return $canonical }
    } catch { }
    return $name
}
function Test-IpHost([Uri]$Address) { return $Address.HostNameType -in @('IPv4', 'IPv6') }
function Get-RedirectSuffix([Uri]$Upstream) {
    if (Test-IpHost $Upstream) { return '' }
    $labels = (Get-CanonicalHost $Upstream.IdnHost).Split('.')
    if ($labels.Count -lt 2) { return '' }
    return ($labels[-2] + '.' + $labels[-1])
}
function Get-SignInRedirect([Uri]$Upstream, [string]$Suffix, [Uri]$Current, [string]$Location) {
    $next = $null
    if ($Location -match '[\x00-\x20\\]' -or -not [Uri]::TryCreate($Current, $Location, [ref]$next) -or -not $next.IsAbsoluteUri) {
        return @{ Refused = 'invalid' }
    }
    if ($next.Scheme -eq 'http') { return @{ Refused = 'http' } }
    if ($next.Scheme -ne 'https') { return @{ Refused = 'scheme' } }
    if ($next.UserInfo) { return @{ Refused = 'userinfo' } }
    $nextHost = $next.IdnHost.ToLowerInvariant()
    $upstreamHost = $Upstream.IdnHost.ToLowerInvariant()
    if (Test-IpHost $Upstream) {
        if ((Test-IpHost $next) -and $nextHost -eq $upstreamHost -and $next.Port -eq $Upstream.Port) { return @{ Uri = $next } }
        if (Test-IpHost $next) { return @{ Refused = 'ip-literal' } }
        return @{ Refused = 'outside-suffix' }
    }
    if (Test-IpHost $next) { return @{ Refused = 'ip-literal' } }
    if ($nextHost -eq $upstreamHost) { return @{ Uri = $next } }
    if (-not $Suffix) { return @{ Refused = 'outside-suffix' } }
    $name = Get-CanonicalHost $nextHost
    if ($name -eq $Suffix -or $name.EndsWith('.' + $Suffix, [StringComparison]::Ordinal)) { return @{ Uri = $next } }
    return @{ Refused = 'outside-suffix' }
}
function Exit-Refused([string]$Class) { [Console]::Out.WriteLine('OEP-REFUSED:' + $Class); exit 16 }
Add-Type -AssemblyName System.Net.Http
$jar = New-Object System.Net.CookieContainer
$handler = New-Object System.Net.Http.HttpClientHandler
$upstream = [Uri]$Base
if ($upstream.Scheme -ne 'https' -or $upstream.UserInfo) { exit 14 }
$suffix = Get-RedirectSuffix $upstream
# Requests go only to hosts the rule allows, so Windows credentials and cookies stay inside the suffix.
$handler.UseDefaultCredentials = $true
$defaultProxy = [Net.WebRequest]::DefaultWebProxy
if ($defaultProxy) {
    $defaultProxy.Credentials = [Net.CredentialCache]::DefaultCredentials
    $handler.Proxy = $defaultProxy
}
$handler.AllowAutoRedirect = $false
$handler.CookieContainer = $jar
$client = New-Object System.Net.Http.HttpClient($handler)
$client.Timeout = [TimeSpan]::FromSeconds(90)
$start = Get-SignInRedirect $upstream $suffix $upstream "$Base$SignIn"
if (-not $start.Uri -or $start.Uri.IdnHost -ne $upstream.IdnHost -or $start.Uri.Port -ne $upstream.Port) { exit 12 }
$url = $start.Uri.AbsoluteUri
$token = $null
try {
    for ($hop = 0; $hop -le 10; $hop++) {
        try { $response = $client.GetAsync($url).GetAwaiter().GetResult() }
        catch {
            for ($failure = $_.Exception; $failure; $failure = $failure.InnerException) {
                if ($failure -is [Security.Authentication.AuthenticationException] -or
                    ($failure -is [Net.WebException] -and $failure.Status -in @('TrustFailure', 'SecureChannelFailure'))) { exit 13 }
            }
            break
        }
        if ([int]$response.StatusCode -eq 407) { exit 15 }
        $found = $jar.GetCookies($upstream) | Where-Object { $_.Name -eq 'token' } |
            Select-Object -First 1
        if ($found) { $token = $found.Value; break }
        if ([int]$response.StatusCode -eq 401) {
            $schemes = @($response.Headers.WwwAuthenticate | ForEach-Object { $_.Scheme })
            if (-not ($schemes -contains 'Negotiate' -or $schemes -contains 'NTLM')) {
                [Console]::Error.WriteLine("Negotiate not offered at hop $hop"); exit 17
            }
            [Console]::Error.WriteLine("401 at hop $hop"); exit 11
        }
        if ([int]$response.StatusCode -lt 300 -or [int]$response.StatusCode -ge 400 -or -not $response.Headers.Location) { break }
        if ($hop -eq 10) { Exit-Refused 'hop-limit' }
        $next = Get-SignInRedirect $upstream $suffix ([Uri]$url) ($response.Headers.Location.OriginalString)
        if (-not $next.Uri) { Exit-Refused $next.Refused }
        $url = $next.Uri.AbsoluteUri
    }
} finally { $client.Dispose() }
if (-not $token) { [Console]::Error.WriteLine('no token cookie'); exit 12 }
[Console]::Out.WriteLine('OEP-TOKEN:' + $token)
exit 0
