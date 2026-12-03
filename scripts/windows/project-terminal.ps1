param(
    [Parameter(Mandatory=$true, ParameterSetName='Interactive')][string]$Node,
    [Parameter(Mandatory=$true, ParameterSetName='Command')][string]$Executable,
    [Parameter(Mandatory=$true, ParameterSetName='Command')][string]$CommandLine,
    [Parameter(Mandatory=$true, ParameterSetName='Interactive')]
    [Parameter(Mandatory=$true, ParameterSetName='Command')][int]$OwnerProcess,
    [string]$StopFile,
    [string]$WriterJob,
    [string]$LaunchPermit,
    [Parameter(Mandatory=$true, ParameterSetName='Observe')][string]$JobId,
    [Parameter(ParameterSetName='Observe')][switch]$Terminate,
    [Parameter(ParameterSetName='Observe')][string]$EndProcesses
)
$ErrorActionPreference = 'Stop'
try {
    Add-Type -Path @((Join-Path $PSScriptRoot '../phase0/windows-job.cs'), (Join-Path $PSScriptRoot 'project-terminal-job.cs'))
    if ($PSCmdlet.ParameterSetName -eq 'Observe') {
        if ($EndProcesses) {
            [Console]::WriteLine([PhaseZeroJob]::EndWriterProcesses($JobId, $EndProcesses))
            exit 0
        }
        [Console]::WriteLine([PhaseZeroJob]::WriterMembers($JobId, $Terminate.IsPresent))
        exit 0
    }
    if ($PSCmdlet.ParameterSetName -eq 'Command') {
        $line = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($CommandLine))
        exit [PhaseZeroJob]::RunTerminalProcess($Executable, $line, $PWD.Path, $OwnerProcess, $StopFile, $WriterJob, $LaunchPermit)
    }
    exit [PhaseZeroJob]::RunTerminalWorker($Node, (Join-Path $PSScriptRoot 'project-terminal-worker.mjs'), $PWD.Path, $OwnerProcess, $StopFile, $WriterJob, $LaunchPermit)
} catch {
    exit 1
}
