$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
. (Join-Path $PSScriptRoot 'external-helper-setup.ps1')
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false, $true)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false, $true)

function Grant-HelperWork($Work, $Scratch, $Inputs, $Policy) {
    $inherit = 'ContainerInherit, ObjectInherit'
    if ($Inputs) {
        Protect-HelperFolder $Inputs $Policy.OwnerSid 'FullControl' $Policy.HelperSid 'ReadAndExecute' $inherit
    }
    foreach ($folder in @($Work, $Scratch)) {
        $acl = Get-Acl -LiteralPath $folder
        $acl.AddAccessRule((New-HelperAccessRule $Policy.HelperSid 'ReadAndExecute, Write'))
        $acl.AddAccessRule((New-HelperAccessRule $Policy.HelperSid 'Modify' $inherit 'InheritOnly'))
        Set-Acl -LiteralPath $folder -AclObject $acl
    }
}

function Set-HelperRunTraverse($Run, $Policy, [bool]$Grant) {
    $folder = Get-HelperDirectory $Run
    $rule = New-HelperAccessRule $Policy.HelperSid 'Traverse'
    $acl = Get-Acl -LiteralPath $folder
    if ($Grant) { $acl.SetAccessRule($rule) }
    else { $acl.RemoveAccessRuleSpecific($rule) }
    Set-Acl -LiteralPath $folder -AclObject $acl
}

function Get-HelperEnvironment($Policy, $Runtime, $Work, $Scratch, $Provider, $Operation) {
    $windows = [Environment]::GetFolderPath('Windows')
    $profile = $Policy.HelperProfile
    $paths = [ordered]@{
        APPDATA = Join-Path $profile 'AppData\Roaming'
        LOCALAPPDATA = Join-Path $profile 'AppData\Local'
        OEP_HELPER_WORK = $Work
        PATH = "$Runtime;$(Join-Path $windows 'System32')"
        SystemRoot = $windows
        TEMP = $Scratch
        TMP = $Scratch
        USERPROFILE = $profile
        WINDIR = $windows
    }
    if ($Provider -eq 'codex_cli') { $paths.CODEX_HOME = Join-Path $profile '.codex' }
    if ($Provider -eq 'claude_code') {
        $paths.CLAUDE_CONFIG_DIR = Join-Path $profile '.claude'
        $paths.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1'
    }
    if ($Provider -eq 'cursor_agent') {
        $paths.CURSOR_CONFIG_DIR = Join-Path $profile '.cursor'
        if ($Operation -eq 'run') { $paths.CURSOR_DATA_DIR = $Scratch }
        $paths.CURSOR_INVOKED_AS = 'cursor-agent'
        $paths.NO_OPEN_BROWSER = '1'
    }
    if ($Provider -eq 'gemini_cli') {
        # Gemini keeps its state in GEMINI_CLI_HOME\.gemini and reads the pinned system settings with the highest
        # precedence. Only the Google sign-in may start the loopback browser flow.
        $paths.GEMINI_CLI_HOME = $profile
        $paths.GEMINI_CLI_SYSTEM_SETTINGS_PATH = Join-Path $Runtime 'gemini-package\oep-settings.json'
        $paths.GEMINI_CLI_NO_RELAUNCH = 'true'
        if ($Operation -ne 'cli') { $paths.NO_BROWSER = 'true' }
    }
    foreach ($value in $paths.Values) {
        if ($value -match '[\x00-\x1f]' -or ($value.Contains(';') -and $value -ne $paths.PATH)) {
            throw 'Invalid helper environment.'
        }
    }
    (($paths.GetEnumerator() | Sort-Object Key | ForEach-Object { "$($_.Key)=$($_.Value)" }) -join "`0") + "`0`0"
}

function Clear-HelperRun($Runs, $Marker, $Policy) {
    if (![IO.File]::Exists($Marker)) { return }
    $id = [IO.File]::ReadAllText((Get-HelperFile $Marker))
    if ($id -cnotmatch '^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$') { throw 'Invalid active helper copy.' }
    $run = Join-Path $Runs $id
    if ([IO.Directory]::Exists($run)) { Set-HelperRunTraverse $run $Policy $false }
    [IO.File]::Delete($Marker)
}

function Get-HelperProvider($Request, $Policy, $Runtime) {
    $provider = $Request.provider
    if ($provider -cnotin @('codex_cli', 'claude_code', 'cursor_agent', 'gemini_cli')) { throw 'Invalid helper provider.' }
    $version = $Policy.("${provider}Version")
    $hash = $Policy.("${provider}Hash")
    if (!$version -and !$hash) { return @{ installation = 'missing' } }
    $valid = if ($provider -eq 'cursor_agent') { Test-CursorVersion $version } else { $version -cmatch '^\d{1,5}\.\d{1,5}\.\d{1,5}$' }
    if (!$valid -or $hash -cnotmatch '^[a-f0-9]{64}$') {
        return @{ installation = 'unsupported' }
    }
    $handles = [Collections.Generic.List[IO.FileStream]]::new()
    try {
        if ($provider -eq 'cursor_agent') {
            $package = Get-HelperDirectory (Join-Path $Runtime 'cursor-package')
            $handles.Add([OepHelperNative]::Pin((Get-HelperFile (Join-Path $package 'node.exe')), $Policy.cursorNodeHash))
            $handles.Add([OepHelperNative]::Pin((Get-HelperFile (Join-Path $package 'index.js')), $Policy.cursorIndexHash))
        } elseif ($provider -eq 'gemini_cli') {
            $package = Get-HelperDirectory (Join-Path $Runtime 'gemini-package')
            $handles.Add([OepHelperNative]::Pin((Get-HelperFile (Join-Path $package 'node.exe')), $Policy.geminiNodeHash))
            $handles.Add([OepHelperNative]::Pin((Get-HelperFile (Join-Path $package 'bundle\gemini.js')), $Policy.geminiEntryHash))
            $handles.Add([OepHelperNative]::Pin((Get-HelperFile (Join-Path $package 'oep-settings.json')), $Policy.geminiSettingsHash))
        } else {
            $handles.Add([OepHelperNative]::Pin((Get-HelperFile (Join-Path $Runtime "$provider.exe")), $hash))
        }
        return @{ pin = @{ version = $version; sha256 = $hash }; handles = $handles }
    } catch {
        foreach ($handle in $handles) { $handle.Dispose() }
        return @{ installation = 'unsupported' }
    }
}

function Invoke-HelperJob($Request, $Policy) {
    $root = Get-HelperDirectory $Policy.InstallRoot
    $runtime = Get-HelperDirectory (Join-Path $root 'runtime')
    $runs = Get-HelperDirectory (Join-Path $root 'runs')
    $script:failure = 13
    foreach ($path in (@($Policy.OwnerProfile, $Policy.DefaultRoot, $Policy.DataRoot) | Select-Object -Unique)) {
        if ([IO.File]::ReadAllText((Get-HelperFile (Join-Path $path $helperSentinel))) -cne $helperSentinelContent) {
            throw 'Missing helper access probe.'
        }
    }
    $script:failure = 1
    $null = Get-HelperDirectory $Policy.HelperProfile
    $marker = Join-Path $runs 'active-copy'
    Clear-HelperRun $runs $marker $Policy
    $bootstrap = Get-HelperFile (Join-Path $runtime 'helper.exe')
    $timeout = 8000
    $mode = 'headless'
    $provider = Get-HelperProvider $Request $Policy $runtime
    try {
        if ($Request.operation -eq 'inspect') {
            $id = [Guid]::NewGuid().ToString()
            $argsForChild = @('verify')
        } else {
            if (!$provider.pin -or $provider.pin.version -cne $Request.pin.version -or $provider.pin.sha256 -cne $Request.pin.sha256) {
                throw 'Helper executable pin changed.'
            }
            switch -CaseSensitive ($Request.operation) {
                'run' {
                    if (($Request.timeoutMs -isnot [int] -and $Request.timeoutMs -isnot [long]) -or
                        $Request.timeoutMs -lt 1 -or $Request.timeoutMs -gt 1800000) { throw 'Invalid helper deadline.' }
                    $timeout = [int]$Request.timeoutMs
                }
                'cli' {
                    if ($Request.provider -cin @('cursor_agent', 'gemini_cli') -and $Request.relay -ne $true) { throw 'This sign-in requires browser relay.' }
                    $timeout = 170000
                    $mode = if ($Request.relay -eq $true) { 'relay' } else { 'interactive' }
                }
                'device' {
                    if ($Request.provider -ne 'codex_cli' -or $Request.relay -ne $true) { throw 'Invalid device sign-in.' }
                    $timeout = 170000
                    $mode = 'relay'
                }
                'key' { }
                'logout' { }
                'status' { }
                'version' { }
                default { throw 'Invalid helper operation.' }
            }
            $id = if ($Request.operation -eq 'run') { $Request.runId } else { [Guid]::NewGuid().ToString() }
            $argsForChild = @($mode, $Request.provider, $Request.operation) + @($Request.arguments)
        }
        if ($id -cnotmatch '^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$') { throw 'Invalid helper copy identifier.' }
        $run = Join-Path $runs $id
        $work = Join-Path $run 'work'
        $scratch = Join-Path $run 'scratch'
        $inputs = $null
        $temporary = $Request.operation -ne 'run'
        if ($temporary) {
            $null = New-Item -ItemType Directory -Path $run
            $null = New-Item -ItemType Directory -Path $work, $scratch
        } else {
            $inputs = Get-HelperDirectory (Join-Path $work 'oep-inputs')
        }
        try {
            $work = Get-HelperDirectory $work
            $scratch = Get-HelperDirectory $scratch
            Grant-HelperWork $work $scratch $inputs $Policy
            [IO.File]::WriteAllText($marker, $id, [Text.UTF8Encoding]::new($false))
            Set-HelperRunTraverse $run $Policy $true
            $environment = Get-HelperEnvironment $Policy $runtime $work $scratch $Request.provider $Request.operation
            $result = [OepHelperNative]::Run($bootstrap, [string[]]$argsForChild, $runtime, $environment, [string]$Request.input,
                ($mode -eq 'interactive'), ($Request.operation -eq 'run'), [int]$Request.owner, $timeout)
        } finally {
            Clear-HelperRun $runs $marker $Policy
            if ($temporary -and [IO.Directory]::Exists($run)) { Remove-HelperTree (Get-HelperDirectory $run) }
        }
        if ($Request.operation -eq 'inspect') {
            if ($result.exit -ne 0 -or $result.orphans -ne 0 -or $result.reason) {
                $script:failure = 13
                throw 'Helper access probe failed.'
            }
            if ($provider.pin) { return @{ isolation = 'verified'; pin = $provider.pin; copyRoot = $runs } }
            return @{ isolation = 'verified'; installation = $provider.installation }
        }
        $result
    } finally { foreach ($handle in $provider.handles) { $handle.Dispose() } }
}

# Exit codes OEP can name without output: 10 another helper operation holds the boundary, 11 the administrator
# setup is missing or unfinished, 12 it belongs to another owner or data folder, 13 the access probe failed.
$failure = 1
$held = $false
$mutex = $null
try {
    $request = [Console]::ReadLine() | ConvertFrom-Json
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $mutex = New-HelperMutex $sid
    $held = Enter-HelperMutex $mutex
    if (!$held) { exit 10 }
    $policy = Get-HelperPolicy
    if (!$policy -or $policy.Ready -ne 1) { exit 11 }
    $failure = 12
    Assert-HelperOwner $policy $sid
    if ($policy.DataRoot -ne (Get-HelperDirectory $request.dataRoot)) { exit 12 }
    $failure = 1
    Import-HelperNative
    $result = Invoke-HelperJob $request $policy
    [Console]::WriteLine(($result | ConvertTo-Json -Depth 5 -Compress))
} catch {
    # Do not emit PowerShell error records, request fields, inherited environment, or provider output.
    exit $failure
} finally {
    if ($held) { $mutex.ReleaseMutex() }
    if ($mutex) { $mutex.Dispose() }
}
