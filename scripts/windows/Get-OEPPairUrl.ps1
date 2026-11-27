param([string]$DataRoot = $(if ($env:OEP_DATA_DIR) { $env:OEP_DATA_DIR } else { Join-Path $env:LOCALAPPDATA 'OEP' }))
$ErrorActionPreference = 'Stop'

$web = Join-Path $DataRoot 'web'
if (![IO.Directory]::Exists($web)) { throw 'Start OEP as this Windows user before requesting a pairing URL.' }

$id = [Guid]::NewGuid().ToString()
$request = Join-Path $web "open-$id.request"
$staging = "$request.tmp"
$temp = if ($env:TEMP) { $env:TEMP } elseif ($env:TMP) { $env:TMP } else { [IO.Path]::GetTempPath() }
$output = Join-Path $temp "oep-pair-$id.txt"
try {
    [IO.File]::WriteAllText($staging, (@{ pairUrlFile = $output } | ConvertTo-Json -Compress))
    [IO.File]::Move($staging, $request)
    $wait = [Diagnostics.Stopwatch]::StartNew()
    while ($wait.Elapsed.TotalSeconds -lt 15) {
        try { $url = [IO.File]::ReadAllText($output) }
        catch [IO.IOException] { Start-Sleep -Milliseconds 100; continue }
        if ($url -cnotmatch '\Ahttp://127\.0\.0\.1:[0-9]+/#pair=[a-f0-9]{64}\z') { throw 'OEP returned an invalid pairing URL.' }
        Write-Output $url
        return
    }
    throw 'OEP did not return a pairing URL. Check that it is running as this Windows user with the same data root and profile-local TEMP directory.'
} finally {
    [IO.File]::Delete($staging)
    [IO.File]::Delete($request)
    [IO.File]::Delete($output)
}
