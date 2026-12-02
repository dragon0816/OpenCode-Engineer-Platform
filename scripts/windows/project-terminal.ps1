param(
    [Parameter(Mandatory=$true)][string]$Node,
    [Parameter(Mandatory=$true)][int]$OwnerProcess,
    [Parameter(Mandatory=$true)][string]$StopFile
)
$ErrorActionPreference = 'Stop'
try {
    Add-Type -Path @((Join-Path $PSScriptRoot '../phase0/windows-job.cs'), (Join-Path $PSScriptRoot 'project-terminal-job.cs'))
    exit [PhaseZeroJob]::RunTerminalWorker($Node, (Join-Path $PSScriptRoot 'project-terminal-worker.mjs'), $PWD.Path, $OwnerProcess, $StopFile)
} catch {
    exit 1
}
