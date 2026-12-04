$ErrorActionPreference = 'Stop'
$control = $env:OEP_JOB_CONTROL
$node = $env:OEP_JOB_NODE
$owner = Get-Process -Id ([int]$env:OEP_JOB_OWNER)
$null = $owner.Handle
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$scope = $env:OEP_JOB_TEST_SCOPE
if ($scope -and $scope -cnotmatch '^[a-f0-9]{32}$') { throw 'Invalid test job scope' }
$mutexName = if ($scope) { "Global\OEP.Runtime.Test.$sid.$scope" } else { "Global\OEP.Runtime.$sid" }
$mutex = [Threading.Mutex]::new($false, $mutexName)
$job = $null
$locked = $false
$worker = $null

function Write-Record($Name, $Values) {
    $temporary = Join-Path $control "$Name.tmp"
    [IO.File]::WriteAllText($temporary, (ConvertTo-Json -InputObject $Values -Compress))
    Move-Item -LiteralPath $temporary -Destination (Join-Path $control "$Name.json")
}

try {
    try { $locked = $mutex.WaitOne(0) }
    catch [Threading.AbandonedMutexException] { $locked = $true }
    if (!$locked) { exit 23 }
    $mcpProbe = $env:OEP_JOB_MCP_PROBE
    $connectionTest = $mcpProbe -eq '1'
    if (!$mcpProbe) { Write-Record 'supervisor' @{ pid=$PID } }
    if ($env:OEP_JOB_ASSEMBLY) { [void][Reflection.Assembly]::LoadFrom($env:OEP_JOB_ASSEMBLY) }
    else { Add-Type -Path (Join-Path $PSScriptRoot '../phase0/windows-job.cs') }
    $job = [PhaseZeroJob]::new()
    $workerId = $job.Start($node, (Join-Path $PSScriptRoot 'runtime-worker.mjs'), $PWD.Path, $true)
    $worker = Get-Process -Id $workerId
    $null = $worker.Handle
    if (!$mcpProbe) { Write-Record 'worker' @{ pid=$workerId } }
    $childRecord = Join-Path $control 'child.json'
    $stopFile = Join-Path $control 'stop'
    $watch = [Diagnostics.Stopwatch]::StartNew()
    $startupLimit = if ($connectionTest) { 30000 } else { 12000 }
    while (!(Test-Path -LiteralPath $childRecord)) {
        if ($owner.HasExited -or $worker.WaitForExit(50) -or ($mcpProbe -and $watch.ElapsedMilliseconds -ge $startupLimit)) {
            throw 'OpenCode process did not start.'
        }
    }
    $childId = (Get-Content -Raw -LiteralPath $childRecord | ConvertFrom-Json).pid
    $members = @($job.Members())
    if ($childId -notin $members -or $workerId -notin $members) { throw 'OpenCode Job membership failed.' }
    Write-Record 'job' @{ pid=$childId; members=$members.Count; memberPIDs=$members; supervisorPID=$PID }
    # The connection test only needs its published result. End its dedicated job even if a server holds pipes open.
    while (!$worker.WaitForExit(100) -and !($connectionTest -and (Test-Path -LiteralPath $stopFile))) {
        if ($owner.HasExited) { throw 'OEP launcher exited.' }
    }
    $cleanTest = $connectionTest -and (Test-Path -LiteralPath $stopFile)
    $code = if ($worker.HasExited) { $worker.ExitCode } else { $null }
    $cleanupLimit = if ($connectionTest) { 20000 } else { 3000 }
    $stopped = $job.TerminateAndWait($cleanupLimit)
    $job.Dispose()
    $job = $null
    Write-Record 'stopped' @{ members=$stopped.Item1; orphans=$stopped.Item2 }
    if ((!$cleanTest -and ($null -eq $code -or $code -ne 0)) -or $stopped.Item2) { exit 1 }
} finally {
    if ($job) { $job.Dispose() }
    if ($worker) { $worker.Dispose() }
    if ($locked) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
    $owner.Dispose()
}
