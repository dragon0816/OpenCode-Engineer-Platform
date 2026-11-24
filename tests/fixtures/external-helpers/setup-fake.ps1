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
