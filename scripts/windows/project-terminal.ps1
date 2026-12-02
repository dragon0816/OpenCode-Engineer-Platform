param(
    [Parameter(Mandatory=$true, ParameterSetName='Interactive')][string]$Node,
    [Parameter(Mandatory=$true, ParameterSetName='Command')][string]$Executable,
    [Parameter(Mandatory=$true, ParameterSetName='Command')][string]$CommandLine,
    [Parameter(Mandatory=$true)][int]$OwnerProcess,
    [Parameter(Mandatory=$true)][string]$StopFile
)
$ErrorActionPreference = 'Stop'
try {
    Add-Type -Path @((Join-Path $PSScriptRoot '../phase0/windows-job.cs'), (Join-Path $PSScriptRoot 'project-terminal-job.cs'))
    if ($PSCmdlet.ParameterSetName -eq 'Command') {
        $line = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($CommandLine))
        exit [PhaseZeroJob]::RunTerminalProcess($Executable, $line, $PWD.Path, $OwnerProcess, $StopFile)
    }
    exit [PhaseZeroJob]::RunTerminalWorker($Node, (Join-Path $PSScriptRoot 'project-terminal-worker.mjs'), $PWD.Path, $OwnerProcess, $StopFile)
} catch {
    exit 1
}
