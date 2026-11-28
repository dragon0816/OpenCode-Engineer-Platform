$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '../../../scripts/windows/external-helper-setup.ps1')
Import-HelperNative

function Assert-That($Condition, $Message) {
    if (!$Condition) { throw $Message }
}

$state = @{ account = $false; password = $false; rotations = 0; denies = @{}; installed = $false; failure = $false }
$policy = @{ OwnerSid = 'owner'; Ready = 0; Roots = @('profile', 'default-data', 'custom-data') }
$platform = @{
    FindAccount = { if ($state.account) { 'synthetic-account' } }
    HasPassword = { $state.password }
    Begin = { param($target) $target.Ready = 0 }
    EnsureAccount = {
        param($target, $account, $rotate)
        Assert-That ($state.account -eq [bool]$account) 'An existing account must be retained.'
        if ($rotate) { $state.rotations++; $state.password = $true; $target.PasswordPending = 0 }
        $state.account = $true
        $target.HelperSid = 'helper'
        $target.HelperSid
    }
    PrivateRoot = {
        param($path, $sid, $install)
        Assert-That ($sid -eq 'helper') 'ACL operation must target the helper identity.'
        if ($install) { $state.denies[$path] = $sid }
        else { $state.denies.Remove($path) }
    }
    Install = {
        if ($state.failure) { throw 'Synthetic install failure' }
        $state.installed = $true
    }
    Complete = { param($target) $target.Ready = 1 }
    RemoveProfile = { Assert-That (!$policy.Ready) 'Disable launch before removing the profile.' }
    RemoveAccount = { $state.account = $false }
    RemovePassword = { $state.password = $false }
    RemoveInstall = { $state.installed = $false }
    Forget = { $policy.HelperSid = $null }
}
Invoke-HelperProvision $policy $platform
Assert-That ($state.account -and $state.password -and $state.installed -and $state.denies.Count -eq 3 -and $policy.Ready) 'Initial provision was incomplete.'
Invoke-HelperProvision $policy $platform
Assert-That ($state.rotations -eq 1 -and $state.denies.Count -eq 3 -and $policy.Ready) 'Repeat setup changed the password or duplicated ACL entries.'
$state.failure = $true
try { Invoke-HelperProvision $policy $platform; throw 'Expected a setup failure.' }
catch { Assert-That ($_.Exception.Message -eq 'Synthetic install failure') 'Setup returned the wrong error.' }
Assert-That (!$policy.Ready) 'Interrupted setup must remain unavailable.'
$state.failure = $false
Invoke-HelperProvision $policy $platform
Assert-That ($policy.Ready -and $state.rotations -eq 1) 'Repair must preserve valid provider credential storage.'
$policy.PasswordPending = 1
Invoke-HelperProvision $policy $platform
Assert-That ($policy.Ready -and $state.rotations -eq 2) 'An interrupted password change must be repaired.'
Invoke-HelperRemoval $policy $platform
Invoke-HelperRemoval $policy $platform
Assert-That (!$state.account -and !$state.password -and !$state.installed -and !$state.denies.Count -and !$policy.Ready) 'Removal left managed state.'

$probe = @{ stripped = $false; writes = 0; roots = @(); denial = $true; writeFailure = $false }
$strip = [Action] { $probe.stripped = $true }
$deny = [Func[string,bool]] {
    param($root)
    Assert-That $probe.stripped 'Traverse privilege must be stripped before access checks.'
    $probe.roots += $root
    $probe.denial
}
$write = [Action] {
    if ($probe.writeFailure) { throw 'Synthetic unwritable copy' }
    $probe.writes++
}
[OepHelperNative]::VerifyAccess('helper', 'helper', $false, [string[]]$policy.Roots, $strip, $deny, $write)
Assert-That (($probe.roots -join ',') -eq 'profile,default-data,custom-data' -and $probe.writes -eq 1) 'All private roots and copy access must be verified.'
foreach ($invalid in @(
    @{ sid = ''; admin = $false; deny = $true },
    @{ sid = 'other'; admin = $false; deny = $true },
    @{ sid = 'helper'; admin = $true; deny = $true },
    @{ sid = 'helper'; admin = $false; deny = $false },
    @{ sid = 'helper'; admin = $false; deny = $true; writeFailure = $true }
)) {
    $probe.denial = $invalid.deny
    $probe.writeFailure = $invalid.writeFailure
    $rejected = $false
    try { [OepHelperNative]::VerifyAccess('helper', $invalid.sid, $invalid.admin, [string[]]$policy.Roots, $strip, $deny, $write) }
    catch { $rejected = $true }
    Assert-That ($rejected -and $probe.writes -eq 1) 'An invalid identity, readable private folder, or unwritable copy passed verification.'
}
Write-Output 'Synthetic setup, repair, removal and verification passed.'

Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
function New-SyntheticCursorArchive([string[]]$Paths) {
    $stream = [IO.MemoryStream]::new()
    $zip = [IO.Compression.ZipArchive]::new($stream, [IO.Compression.ZipArchiveMode]::Create, $true)
    try {
        foreach ($path in $Paths) {
            $entry = $zip.CreateEntry($path).Open()
            try { $entry.WriteByte(42) } finally { $entry.Dispose() }
        }
    } finally { $zip.Dispose() }
    $stream.Position = 0
    $stream
}

$scratch = Join-Path $env:OEP_DATA_DIR ('cursor-package-' + [Guid]::NewGuid().ToString('N'))
try {
    $null = [IO.Directory]::CreateDirectory($scratch)
    $extract = Join-Path $scratch 'extract'
    $package = New-SyntheticCursorArchive @('dist-package/node.exe', 'dist-package/index.js', 'dist-package/node_modules/mod/data')
    try { Expand-CursorPackage $package $extract } finally { $package.Dispose() }
    Assert-That ([IO.File]::Exists((Join-Path $extract 'node.exe')) -and
        [IO.File]::Exists((Join-Path $extract 'node_modules/mod/data'))) 'The package layout was not preserved.'
    foreach ($path in @('dist-package/../escaped', 'dist-package/index.js:stream', 'dist-package/CON.txt', 'elsewhere/file')) {
        $package = New-SyntheticCursorArchive @($path)
        $rejected = $false
        try { Expand-CursorPackage $package $extract } catch { $rejected = $true } finally { $package.Dispose() }
        Assert-That $rejected "Unsafe package path accepted: $path"
    }
    Assert-That (![IO.File]::Exists((Join-Path $scratch 'escaped'))) 'Archive escaped its destination.'
    Assert-That (Test-CursorVersion '2026.11.22-e9042b2') 'Cursor build pin was rejected.'
    Assert-That (!(Test-CursorVersion '2026.11.22')) 'Cursor version without a build identifier was accepted.'
} finally {
    if ([IO.Directory]::Exists($scratch)) { Remove-HelperTree (Get-HelperDirectory $scratch) }
}
Write-Output 'Synthetic Cursor package verification passed.'

function Write-SyntheticTarEntry($Stream, [string]$Name, [char]$Type, [byte[]]$Data, [string]$Prefix = '') {
    $header = [byte[]]::new(512)
    $put = {
        param([int]$Offset, [string]$Text)
        $bytes = [Text.Encoding]::UTF8.GetBytes($Text)
        [Array]::Copy($bytes, 0, $header, $Offset, $bytes.Length)
    }
    & $put 0 $Name
    & $put 100 '0000644'
    & $put 124 ([Convert]::ToString($Data.Length, 8).PadLeft(11, '0'))
    & $put 136 '00000000000'
    $header[156] = [byte]$Type
    & $put 257 'ustar'
    & $put 263 '00'
    & $put 345 $Prefix
    $Stream.Write($header, 0, 512)
    $Stream.Write($Data, 0, $Data.Length)
    $padding = (512 - ($Data.Length % 512)) % 512
    $Stream.Write([byte[]]::new($padding), 0, $padding)
}

# Entries are @{ Name; Type; Text; Prefix; Pax }. A Pax value adds a pax header that carries the long path.
function New-SyntheticGeminiArchive([object[]]$Entries, [int]$Truncate = 0) {
    $tar = [IO.MemoryStream]::new()
    foreach ($entry in $Entries) {
        if ($entry.Pax) {
            $body = ' path=' + $entry.Pax + "`n"
            $length = $body.Length + 1
            while (($length.ToString().Length + $body.Length) -ne $length) { $length = $length.ToString().Length + $body.Length }
            Write-SyntheticTarEntry $tar 'PaxHeader/long' 'x' ([Text.Encoding]::UTF8.GetBytes("$length$body"))
        }
        $type = if ($entry.Type) { $entry.Type } else { '0' }
        Write-SyntheticTarEntry $tar $entry.Name $type ([Text.Encoding]::UTF8.GetBytes([string]$entry.Text)) ([string]$entry.Prefix)
    }
    $tar.Write([byte[]]::new(1024), 0, 1024)
    $bytes = $tar.ToArray()
    if ($Truncate) { $bytes = $bytes[0..($Truncate - 1)] }
    $archive = [IO.MemoryStream]::new()
    $gzip = [IO.Compression.GZipStream]::new($archive, [IO.Compression.CompressionMode]::Compress, $true)
    try { $gzip.Write($bytes, 0, $bytes.Length) } finally { $gzip.Dispose() }
    $archive.Position = 0
    $archive
}

$manifest = '{"name":"@google/gemini-cli","version":"1.2.3","bin":{"gemini":"bundle/gemini.js"}}'
$deep = 'package/bundle/docs/' + ('d' * 30)
$long = 'package/bundle/' + ('l' * 60) + '.js'
$valid = @(
    @{ Name = 'package/package.json'; Text = $manifest },
    @{ Name = 'package/bundle/'; Type = '5' },
    @{ Name = 'package/bundle/gemini.js'; Text = 'synthetic gemini entry' },
    @{ Name = 'guide.md'; Prefix = $deep; Text = 'synthetic deep file' },
    @{ Name = 'package/bundle/truncated-name'; Pax = $long; Text = 'synthetic long path' }
)
$scratch = Join-Path $env:OEP_DATA_DIR ('gem-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
try {
    $null = [IO.Directory]::CreateDirectory($scratch)
    $extract = Join-Path $scratch 'extract'
    $package = New-SyntheticGeminiArchive $valid
    try { Expand-GeminiPackage $package $extract } finally { $package.Dispose() }
    Assert-That ([IO.File]::ReadAllText((Join-Path $extract 'bundle\gemini.js')) -ceq 'synthetic gemini entry' -and
        [IO.File]::ReadAllText((Join-Path $extract ($deep.Substring(8) + '\guide.md'))) -ceq 'synthetic deep file' -and
        [IO.File]::ReadAllText((Join-Path $extract $long.Substring(8))) -ceq 'synthetic long path') 'The npm package layout was not preserved.'
    Assert-That (![IO.File]::Exists((Join-Path $extract 'bundle\truncated-name'))) 'A pax path was not applied.'
    $unsafe = @(
        @(@{ Name = 'package/link'; Type = '2' }),
        @(@{ Name = 'package/hard'; Type = '1' }),
        @(@{ Name = 'package/../escaped'; Text = 'x' }),
        @(@{ Name = 'elsewhere/file'; Text = 'x' }),
        @(@{ Name = 'package/CON.txt'; Text = 'x' }),
        @(@{ Name = 'package/bundle/gemini.js:stream'; Text = 'x' }),
        @(@{ Name = 'package/a.js'; Text = 'x' }, @{ Name = 'package/A.js'; Text = 'y' }),
        @(@{ Name = 'package/bundle'; Type = '5'; Text = 'x' }),
        @(@{ Name = 'other'; Pax = 'package/../escaped'; Text = 'x' })
    )
    foreach ($entries in $unsafe) {
        $target = Join-Path $scratch ([Guid]::NewGuid().ToString('N'))
        $package = New-SyntheticGeminiArchive $entries
        $rejected = $false
        try { Expand-GeminiPackage $package $target } catch { $rejected = $true } finally { $package.Dispose() }
        Assert-That $rejected "Unsafe npm package entry accepted: $($entries[-1].Name)"
    }
    $package = New-SyntheticGeminiArchive $valid 1200
    $rejected = $false
    try { Expand-GeminiPackage $package (Join-Path $scratch 'truncated') } catch { $rejected = $_.Exception.Message -match 'ended early' }
    finally { $package.Dispose() }
    Assert-That $rejected 'A truncated npm package was accepted.'
    Assert-That (![IO.File]::Exists((Join-Path $scratch 'escaped'))) 'The npm package escaped its destination.'
    Assert-That ((Test-GeminiVersion '0.71.1') -and !(Test-GeminiVersion '0.71') -and !(Test-GeminiVersion '0.71.1-nightly')) 'Gemini version pin check failed.'

    # Install from pinned files into a synthetic runtime. Registry writes are recorded instead of applied.
    $recorded = @{}
    function Set-ItemProperty($LiteralPath, $Name, $Value) {
        Assert-That ($LiteralPath -ceq $helperRegistry) 'A registry value went elsewhere.'
        $recorded[$Name] = $Value
    }
    $runtime = Join-Path $scratch 'runtime'
    $null = [IO.Directory]::CreateDirectory($runtime)
    $tgz = Join-Path $scratch 'gemini-cli-1.2.3.tgz'
    $package = New-SyntheticGeminiArchive $valid
    try { [IO.File]::WriteAllBytes($tgz, $package.ToArray()) } finally { $package.Dispose() }
    $tgzHash = (Get-FileHash -LiteralPath $tgz).Hash.ToLowerInvariant()
    $node = $env:OEP_TEST_NODE
    $nodeHash = (Get-FileHash -LiteralPath $node).Hash.ToLowerInvariant()
    foreach ($attempt in @(
        @{ Version = '1.2.4'; Hash = $tgzHash; Node = $node; NodeHash = $nodeHash; Error = 'does not match the pinned version' },
        @{ Version = '1.2.3'; Hash = '0' * 64; Node = $node; NodeHash = $nodeHash; Error = 'helper binary changed' },
        @{ Version = '1.2.3'; Hash = $tgzHash; Node = $node; NodeHash = '0' * 64; Error = 'helper binary changed' },
        @{ Version = '1.2.3'; Hash = $tgzHash; Node = $tgz; NodeHash = $tgzHash; Error = 'needs Node.js 20' }
    )) {
        $message = ''
        try { Install-GeminiPackage $runtime $tgz $attempt.Version $attempt.Hash $attempt.Node $attempt.NodeHash }
        catch { $message = $_.Exception.Message }
        Assert-That ($message -match $attempt.Error) "Gemini install did not refuse: $($attempt.Error) ($message)"
        Assert-That (@([IO.Directory]::GetFileSystemEntries($runtime)).Count -eq 0 -and $recorded.Count -eq 0) 'A refused install left files or registry values.'
    }
    Install-GeminiPackage $runtime $tgz '1.2.3' $tgzHash $node $nodeHash
    $installed = Join-Path $runtime 'gemini-package'
    Assert-That (@([IO.Directory]::GetFileSystemEntries($runtime)).Count -eq 1) 'The install left temporary folders.'
    Assert-That ((Get-FileHash -LiteralPath (Join-Path $installed 'node.exe')).Hash.ToLowerInvariant() -ceq $nodeHash) 'node.exe was not copied from the pinned file.'
    $settings = [IO.File]::ReadAllText((Join-Path $installed 'oep-settings.json')) | ConvertFrom-Json
    Assert-That (($settings.tools.exclude -join ',') -ceq 'run_shell_command,web_fetch,google_web_search,save_memory' -and
        $settings.advanced.ignoreLocalEnv -eq $true -and $settings.telemetry.enabled -eq $false) 'The pinned Gemini settings were not installed.'
    Assert-That ($recorded.gemini_cliVersion -ceq '1.2.3' -and $recorded.gemini_cliHash -ceq $tgzHash -and $recorded.geminiNodeHash -ceq $nodeHash -and
        $recorded.geminiEntryHash -ceq (Get-FileHash -LiteralPath (Join-Path $installed 'bundle\gemini.js')).Hash.ToLowerInvariant() -and
        $recorded.geminiSettingsHash -ceq (Get-FileHash -LiteralPath (Join-Path $installed 'oep-settings.json')).Hash.ToLowerInvariant()) 'Gemini pins were not recorded.'
    # A repeated setup replaces the package.
    [IO.File]::WriteAllText((Join-Path $installed 'stale.js'), 'stale')
    Install-GeminiPackage $runtime $tgz '1.2.3' $tgzHash $node $nodeHash
    Assert-That (![IO.File]::Exists((Join-Path $installed 'stale.js'))) 'A repeated setup kept files from the old package.'
    Remove-Item Function:\Set-ItemProperty
} finally {
    if ([IO.Directory]::Exists($scratch)) { Remove-HelperTree (Get-HelperDirectory $scratch) }
}
Write-Output 'Synthetic Gemini package verification passed.'
