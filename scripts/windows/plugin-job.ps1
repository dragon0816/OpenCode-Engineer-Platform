$ErrorActionPreference = 'Stop'
$job = $null
$owner = $null
$name = $null
$profileCreated = $false
$profileMutex = $null
$profileLocked = $false
$verifiedStop = $false
$clean = $env:OEP_PLUGIN_CLEAN
try {
    if ($env:OEP_PLUGIN_INSTANCE -cnotmatch '^[a-f0-9]{32}$') { throw 'Invalid plugin worker instance' }
    $name = 'OEP.Plugin.' + $env:OEP_PLUGIN_INSTANCE
    if ($env:OEP_PLUGIN_PROJECT) {
        if ($env:OEP_PLUGIN_PROJECT -cnotmatch '^[a-f0-9]{32}$') { throw 'Invalid project profile' }
        $name = 'OEP.Project.' + $env:OEP_PLUGIN_PROJECT
        $ownerSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
        $profileMutex = [Threading.Mutex]::new($false, "Global\$name.$ownerSid")
        try { $profileLocked = $profileMutex.WaitOne(0) }
        catch [Threading.AbandonedMutexException] { $profileLocked = $true }
        if (!$profileLocked) { exit 2 }
    }
    if ($env:OEP_JOB_ASSEMBLY) { [void][Reflection.Assembly]::LoadFrom($env:OEP_JOB_ASSEMBLY) }
    else { Add-Type -Path (Join-Path $PSScriptRoot '../phase0/windows-job.cs') }
    if ($env:OEP_PLUGIN_RECOVER -eq '1') {
        $result = [PhaseZeroJob]::DeleteAppContainerProfile($name)
        if ($result -ne 0 -and $result -ne -2147024894 -and $result -ne -2147023728) { exit 2 }
        exit 0
    }
    $owner = Get-Process -Id ([int]$env:OEP_PLUGIN_OWNER)
    $null = $owner.Handle
    if (@(Get-Service BFE, MpsSvc | Where-Object Status -ne Running).Count) { throw 'Network isolation unavailable' }
    $profile = ''
    $identity = [PhaseZeroJob]::CreatePluginProfile($name, [ref]$profile)
    $profileCreated = $true
    $sid = [Security.Principal.SecurityIdentifier]::new($identity)
    $profileDirectory = [IO.DirectoryInfo]::new($profile).Parent
    if ($profileDirectory.Name -ine $name -or $profileDirectory.Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw 'Unexpected plugin profile location'
    }
    $deny = [Security.AccessControl.FileSystemAccessRule]::new(
        $sid, 'Write,Delete,DeleteSubdirectoriesAndFiles,ChangePermissions,TakeOwnership',
        'ContainerInherit,ObjectInherit', 'None', 'Deny')
    foreach ($folder in @($profileDirectory) + @($profileDirectory.GetDirectories('*', 'AllDirectories'))) {
        if ($folder.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unsafe plugin profile' }
        $permissions = $folder.GetAccessControl()
        $permissions.AddAccessRule($deny)
        $folder.SetAccessControl($permissions)
    }
    & (Join-Path $env:SystemRoot 'System32/icacls.exe') $profileDirectory.FullName /setintegritylevel '(OI)(CI)M' /T | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Could not raise plugin profile integrity level' }
    $stage = $env:OEP_PLUGIN_STAGE
    $terminal = $env:OEP_PLUGIN_TERMINAL
    $git = $env:OEP_PLUGIN_GIT
    $directory = [IO.DirectoryInfo]::new($stage)
    $acl = $directory.GetAccessControl()
    $rule = [Security.AccessControl.FileSystemAccessRule]::new(
        $sid, 'ReadAndExecute', 'ContainerInherit,ObjectInherit', 'None', 'Allow')
    $acl.AddAccessRule($rule)
    $directory.SetAccessControl($acl)
    if ($env:OEP_PLUGIN_WORKSPACE -eq '1') {
        $outputPath = if ($terminal -eq 'write') { 'workspace/project' } elseif ($terminal) { 'workspace/project/output' } else { 'workspace/output' }
        $output = [IO.DirectoryInfo]::new((Join-Path $stage $outputPath))
        if (!$output.Exists -or $output.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unsafe worker output path' }
        $outputAcl = $output.GetAccessControl()
        $writeRule = [Security.AccessControl.FileSystemAccessRule]::new(
            $sid, 'Modify', 'ContainerInherit,ObjectInherit', 'None', 'Allow')
        $outputAcl.AddAccessRule($writeRule)
        $output.SetAccessControl($outputAcl)
        & (Join-Path $env:SystemRoot 'System32/icacls.exe') $output.FullName /setintegritylevel '(OI)(CI)L' | Out-Null
        if ($LASTEXITCODE -ne 0) { throw 'Could not set worker output integrity level' }
    }
    $stop = $env:OEP_PLUGIN_STOP
    $timeout = [int]$env:OEP_PLUGIN_TIMEOUT
    $sandbox = $null
    if ($env:OEP_PLUGIN_SANDBOX) {
        # Builder sandbox limits: process memory bytes, CPU milliseconds and CPU rate percent.
        if ($env:OEP_PLUGIN_SANDBOX -cnotmatch '^(\d{8,11}),(\d{3,7}),(\d{1,3})$') { throw 'Invalid sandbox limits' }
        $sandboxMemory = [uint64]$Matches[1]
        $sandboxCpu = [int64]$Matches[2] * 10000
        $sandboxRate = [uint32]$Matches[3]
        $sandbox = $true
    }
    foreach ($variable in @(Get-ChildItem Env:OEP_PLUGIN_*)) {
        [Environment]::SetEnvironmentVariable($variable.Name, $null, 'Process')
    }
    if ($owner.HasExited -or [IO.File]::Exists($stop)) { exit 2 }
    $job = [PhaseZeroJob]::new($true)
    if ($sandbox) { $job.LimitSandbox($sandboxMemory, $sandboxCpu, $sandboxRate) }
    if ($git) {
        $gitArgs = [string[]]([IO.File]::ReadAllText((Join-Path $stage 'git-args.json')) | ConvertFrom-Json)
        $env:GIT_CONFIG_NOSYSTEM = '1'
        $env:GIT_CONFIG_GLOBAL = 'NUL'
        $env:GIT_OPTIONAL_LOCKS = '0'
        $env:GIT_TERMINAL_PROMPT = '0'
        $env:GIT_ALLOW_PROTOCOL = ''
        $env:GIT_NO_REPLACE_OBJECTS = '1'
        $env:GIT_NO_LAZY_FETCH = '1'
        $env:GIT_ATTR_NOSYSTEM = '1'
        $env:GIT_CEILING_DIRECTORIES = Join-Path $stage 'workspace'
        $env:LC_ALL = 'C'
        $null = $job.StartPluginCommand($git, $gitArgs, (Join-Path $stage 'workspace/project'), $name)
    } else {
        $null = $job.StartPlugin((Join-Path $stage 'python.exe'), (Join-Path $stage 'bootstrap.py'), $stage, $name)
    }
    $elapsed = [Diagnostics.Stopwatch]::StartNew()
    while (!$job.PluginExited(100)) {
        if ($owner.HasExited -or [IO.File]::Exists($stop) -or $elapsed.ElapsedMilliseconds -ge $timeout) { exit 2 }
    }
    $code = $job.PluginExitCode()
    $receipt = $job.TerminateAndWait(3000)
    if ($receipt.Item1 -ne 1 -or $receipt.Item2 -ne 0) { exit 2 }
    $verifiedStop = $true
    if ($git) { [IO.File]::WriteAllText((Join-Path (Split-Path $stage) 'exit-code'), [string]$code) }
    elseif ($code -ne 0) { exit 3 }
} catch {
    [Console]::Error.WriteLine('Plugin worker isolation failed')
    exit 2
} finally {
    if ($job) {
        try {
            if (!$verifiedStop) {
                $receipt = $job.TerminateAndWait(3000)
                if ($receipt.Item2 -ne 0) { throw 'Plugin Job did not empty' }
            }
        } finally { $job.Dispose() }
    }
    if ($owner) { $owner.Dispose() }
    if ($profileCreated) {
        $deleted = [PhaseZeroJob]::DeleteAppContainerProfile($name)
        if ($deleted -ne 0) { exit 2 }
    }
    if ($profileLocked) { $profileMutex.ReleaseMutex() }
    if ($profileMutex) { $profileMutex.Dispose() }
    if ($clean) { [IO.File]::WriteAllText($clean, '') }
}
