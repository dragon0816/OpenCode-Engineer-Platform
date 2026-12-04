# Runs one external helper CLI directly as the owner, inside a Windows Job that is only used for cleanup: when the CLI
# ends, every process it left behind is ended too, and when OEP ends this wrapper, the Job ends the whole tree. The CLI
# uses this process's standard handles, so OEP reads and writes the CLI directly.
# Exit codes: the CLI's own exit code (at most 249), 250 if processes the CLI started could not be ended, 251 if the
# CLI could not be started.
param(
    [Parameter(Mandatory=$true)][string]$Executable,
    [Parameter(Mandatory=$true)][string]$CommandLine,
    [Parameter(Mandatory=$true)][string]$Directory,
    [int]$OwnerProcess,
    [string]$WriterJob,
    [string]$LaunchPermit
)
$ErrorActionPreference = 'Stop'
$job = $null
$code = 251
try {
    if ($env:OEP_JOB_ASSEMBLY) { [void][Reflection.Assembly]::LoadFrom($env:OEP_JOB_ASSEMBLY) }
    else {
        Add-Type -Path @((Join-Path $PSScriptRoot '../phase0/windows-job.cs'), (Join-Path $PSScriptRoot 'project-terminal-job.cs'),
            (Join-Path $PSScriptRoot 'helper-process-job.cs'))
    }
    $line = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($CommandLine))
    if ($WriterJob) {
        $exit = [PhaseZeroJob]::RunTerminalProcess($Executable, $line, $Directory, $OwnerProcess, $null, $WriterJob, $LaunchPermit)
        $code = if ($exit -lt 0) { 249 } else { [int][Math]::Min($exit, 249) }
    } else {
        $job = [PhaseZeroJob]::new()
        $exit = [long]$job.RunInherited($Executable, $line, $Directory)
        $state = $job.TerminateAndWait(10000)
        $code = if ($state.Item2 -ne 0) { 250 } else { [int][Math]::Min($exit, 249) }
    }
} catch {
    $code = 251
} finally {
    if ($job) { $job.Dispose() }
}
exit $code
