$ErrorActionPreference = 'SilentlyContinue'
$processes = @(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'litellm-config\.yaml' } |
  ForEach-Object { @{ pid = [int]$_.ProcessId; parentPid = [int]$_.ParentProcessId; commandLine = [string]$_.CommandLine; executablePath = [string]$_.ExecutablePath } })
$listeners = @(Get-NetTCPConnection -State Listen | Where-Object { $_.LocalAddress -in @('127.0.0.1', '0.0.0.0', '::', '::1') } |
  ForEach-Object { @{ port = [int]$_.LocalPort; pid = [int]$_.OwningProcess } })
$tasks = @(Get-ScheduledTask | ForEach-Object { $_.Actions } | Where-Object { $_.Execute } |
  ForEach-Object { @{ execute = [string]$_.Execute; arguments = [string]$_.Arguments; workingDirectory = [string]$_.WorkingDirectory } })
@{ processes = $processes; listeners = $listeners; tasks = $tasks } | ConvertTo-Json -Depth 4 -Compress
