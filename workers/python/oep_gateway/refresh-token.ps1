param([Parameter(Mandatory = $true)][string]$Base, [Parameter(Mandatory = $true)][string]$SignIn)
$ErrorActionPreference = 'Stop'
function Get-SignInRedirect([Uri]$Upstream, [Uri]$Current, [string]$Location) {
    $next = $null
    if ([Uri]::TryCreate($Current, $Location, [ref]$next) -and $next.Scheme -eq 'https' -and
        $next.IdnHost -eq $Upstream.IdnHost -and $next.Port -eq $Upstream.Port -and -not $next.UserInfo) { return $next }
}
Add-Type -AssemblyName System.Net.Http
$jar = New-Object System.Net.CookieContainer
$handler = New-Object System.Net.Http.HttpClientHandler
$upstream = [Uri]$Base
if ($upstream.Scheme -ne 'https' -or $upstream.UserInfo) { exit 12 }
$handler.UseDefaultCredentials = $true
$handler.AllowAutoRedirect = $false
$handler.CookieContainer = $jar
$client = New-Object System.Net.Http.HttpClient($handler)
$client.Timeout = [TimeSpan]::FromSeconds(90)
$url = "$Base$SignIn"
if (-not (Get-SignInRedirect $upstream $upstream $url)) { exit 12 }
$token = $null
try {
    for ($hop = 1; $hop -le 10; $hop++) {
        try { $response = $client.GetAsync($url).GetAwaiter().GetResult() } catch { break }
        $found = $jar.GetCookies([Uri]$Base) | Where-Object { $_.Name -eq 'token' } |
            Select-Object -First 1
        if ($found) { $token = $found.Value; break }
        if ([int]$response.StatusCode -eq 401) {
            [Console]::Error.WriteLine("401 at hop $hop"); exit 11
        }
        if ([int]$response.StatusCode -lt 300 -or [int]$response.StatusCode -ge 400 -or -not $response.Headers.Location) { break }
        $next = Get-SignInRedirect $upstream ([Uri]$url) ($response.Headers.Location.ToString())
        if (-not $next) { break }
        $url = $next.AbsoluteUri
    }
} finally { $client.Dispose() }
if (-not $token) { [Console]::Error.WriteLine('no token cookie'); exit 12 }
[Console]::Out.WriteLine('OEP-TOKEN:' + $token)
exit 0
