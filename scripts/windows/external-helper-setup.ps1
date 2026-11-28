$helperRegistry = 'HKLM:\SOFTWARE\OEP\ExternalHelper'
$helperAccount = 'OEPExternalHelper'
$helperSentinel = '.oep-external-helper-sentinel'
$helperSentinelContent = 'OEP external helper access probe'

function Get-HelperDirectory([string]$Path) {
    $full = [IO.Path]::GetFullPath($Path).TrimEnd('\')
    if ($full -notmatch '^[a-zA-Z]:\\.+$') { throw 'A local directory is required.' }
    for ($part = $full; $part -and $part -notmatch '^[a-zA-Z]:\\$'; $part = [IO.Path]::GetDirectoryName($part)) {
        $attributes = [IO.File]::GetAttributes($part)
        if (!($attributes -band [IO.FileAttributes]::Directory) -or ($attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw 'A helper directory is missing or redirected.'
        }
    }
    $full
}

function Get-HelperFile([string]$Path) {
    $directory = Get-HelperDirectory ([IO.Path]::GetDirectoryName($Path))
    $file = Join-Path $directory ([IO.Path]::GetFileName($Path))
    $attributes = [IO.File]::GetAttributes($file)
    if ($attributes -band ([IO.FileAttributes]::Directory -bor [IO.FileAttributes]::ReparsePoint)) {
        throw 'A helper file is redirected or invalid.'
    }
    $file
}

function Get-HelperInstallRoot {
    Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) 'OEP-ExternalHelper'
}

function New-HelperMutex($OwnerSid) {
    [Threading.Mutex]::new($false, "Global\OEP.ExternalHelper.$OwnerSid")
}

function Enter-HelperMutex($Mutex) {
    try { $Mutex.WaitOne(0) }
    catch [Threading.AbandonedMutexException] { $true }
}

function Initialize-HelperMaintenance {
    if (![Environment]::Is64BitProcess) { throw 'Run 64-bit Windows PowerShell as the OEP owner.' }
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    try {
        if (!([Security.Principal.WindowsPrincipal]::new($identity)).IsInRole('Administrator')) {
            throw 'Run 64-bit Windows PowerShell as administrator using the OEP owner account.'
        }
        $identity.User.Value
    } finally { $identity.Dispose() }
}

function Get-HelperPolicy {
    if (Test-Path -LiteralPath $helperRegistry) { Get-ItemProperty -LiteralPath $helperRegistry }
}

function Assert-HelperOwner($Policy, $OwnerSid) {
    if ($Policy -and ($Policy.OwnerSid -ne $OwnerSid -or $Policy.InstallRoot -ne (Get-HelperInstallRoot))) {
        throw 'The helper installation belongs to a different Windows owner.'
    }
}

function Set-HelperPrivateRoot($Path, $Sid, [bool]$Install) {
    $directory = Get-HelperDirectory $Path
    $marker = Join-Path $directory $helperSentinel
    if ($Install) {
        if (![IO.File]::Exists($marker)) {
            $stream = [IO.File]::Open($marker, 'CreateNew', 'Write', 'None')
            try {
                $bytes = [Text.Encoding]::UTF8.GetBytes($helperSentinelContent)
                $stream.Write($bytes, 0, $bytes.Length)
            } finally { $stream.Dispose() }
        }
        if ([IO.File]::ReadAllText((Get-HelperFile $marker)) -cne $helperSentinelContent) {
            throw 'The reserved helper sentinel name is already in use.'
        }
    }
    $sidObject = [Security.Principal.SecurityIdentifier]::new($Sid)
    $deny = [Security.AccessControl.FileSystemAccessRule]::new($sidObject, 'FullControl', 'Deny')
    $acl = Get-Acl -LiteralPath $directory
    if ($Install) { $acl.SetAccessRule($deny) }
    else { $acl.RemoveAccessRuleSpecific($deny) }
    Set-Acl -LiteralPath $directory -AclObject $acl

    if ($Install) {
        # Give the sentinel a leaf-level read grant. Only an actual traversal denial can block this probe.
        $markerAcl = Get-Acl -LiteralPath $marker
        $markerAcl.SetAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sidObject, 'Read', 'Allow'))
        Set-Acl -LiteralPath $marker -AclObject $markerAcl
    } elseif ([IO.File]::Exists($marker) -and
        [IO.File]::ReadAllText((Get-HelperFile $marker)) -ceq $helperSentinelContent) {
        [IO.File]::Delete($marker)
    }
}

function New-HelperAccessRule($Sid, $Rights, $Inheritance = 'None', $Propagation = 'None') {
    [Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new($Sid),
        [Security.AccessControl.FileSystemRights]$Rights, [Security.AccessControl.InheritanceFlags]$Inheritance,
        [Security.AccessControl.PropagationFlags]$Propagation, [Security.AccessControl.AccessControlType]::Allow)
}

function Protect-HelperFolder($Path, $OwnerSid, $OwnerRights, $HelperSid, $HelperRights, $HelperInheritance = 'None') {
    $acl = [Security.AccessControl.DirectorySecurity]::new()
    $inherit = 'ContainerInherit, ObjectInherit'
    $acl.SetAccessRuleProtection($true, $false)
    $acl.SetOwner([Security.Principal.SecurityIdentifier]::new($OwnerSid))
    $acl.AddAccessRule((New-HelperAccessRule 'S-1-5-18' 'FullControl' $inherit))
    $acl.AddAccessRule((New-HelperAccessRule 'S-1-5-32-544' 'FullControl' $inherit))
    $acl.AddAccessRule((New-HelperAccessRule $OwnerSid $OwnerRights $inherit))
    if ($HelperRights) { $acl.AddAccessRule((New-HelperAccessRule $HelperSid $HelperRights $HelperInheritance)) }
    if ([IO.Directory]::Exists($Path)) { Set-Acl -LiteralPath (Get-HelperDirectory $Path) -AclObject $acl }
    else { $null = [IO.Directory]::CreateDirectory($Path, $acl) }
}

function Remove-HelperTree($Path) {
    # Delete only this entry when it is a reparse point. Never enumerate through one.
    $attributes = [IO.File]::GetAttributes($Path)
    if (!($attributes -band [IO.FileAttributes]::Directory)) { [IO.File]::Delete($Path); return }
    if (!($attributes -band [IO.FileAttributes]::ReparsePoint)) {
        foreach ($entry in [IO.Directory]::GetFileSystemEntries($Path)) { Remove-HelperTree $entry }
    }
    [IO.Directory]::Delete($Path)
}

function Get-HelperLocalUser($AccountTag, $RecordedSid) {
    $account = Get-LocalUser -Name $helperAccount -ErrorAction SilentlyContinue
    if ($account -and ($AccountTag -cnotmatch '^OEP helper [a-f0-9]{32}$' -or $account.Description -cne $AccountTag -or
        ($RecordedSid -and $account.SID.Value -ne $RecordedSid))) { throw 'The reserved local account already belongs to another installation.' }
    $account
}

function Assert-HelperGroups($Account) {
    $users = 'S-1-5-32-545'
    foreach ($group in Get-LocalGroup) {
        if ($group.SID.Value -eq $users) { continue }
        if (Get-LocalGroupMember -SID $group.SID | Where-Object { $_.SID.Value -eq $Account.SID.Value }) {
            throw 'The dedicated helper account must belong only to the local Users group.'
        }
    }
    if (!(Get-LocalGroupMember -SID $users | Where-Object { $_.SID.Value -eq $Account.SID.Value })) {
        Add-LocalGroupMember -SID $users -Member $Account
    }
}

function Invoke-HelperProvision($Policy, $Platform) {
    $account = & $Platform.FindAccount $Policy
    $rotate = !$account -or $Policy.PasswordPending -eq 1 -or !(& $Platform.HasPassword)
    & $Platform.Begin $Policy
    $sid = & $Platform.EnsureAccount $Policy $account $rotate
    foreach ($path in $Policy.Roots) { & $Platform.PrivateRoot $path $sid $true }
    & $Platform.Install $Policy $sid
    & $Platform.Complete $Policy
}

function Invoke-HelperRemoval($Policy, $Platform) {
    $account = & $Platform.FindAccount $Policy
    & $Platform.Begin $Policy
    if ($Policy.HelperSid) {
        foreach ($path in $Policy.Roots) { & $Platform.PrivateRoot $path $Policy.HelperSid $false }
        & $Platform.RemoveProfile $Policy
    }
    if ($account) { & $Platform.RemoveAccount $account }
    & $Platform.RemovePassword
    & $Platform.RemoveInstall $Policy
    & $Platform.Forget
}

function Import-HelperNative {
    Add-Type -Path @((Join-Path $PSScriptRoot '../phase0/windows-job.cs'), (Join-Path $PSScriptRoot 'external-helper-native.cs'))
}

function Install-HelperBinary($Runtime, $Providers) {
    foreach ($provider in $Providers) {
        if (!$provider.Source) { continue }
        $source = [OepHelperNative]::Pin((Get-HelperFile ([IO.Path]::GetFullPath($provider.Source))), $provider.Hash)
        $temporary = Join-Path $Runtime ([Guid]::NewGuid().ToString('N') + '.exe')
        try {
            $source.Position = 0
            $destination = [IO.File]::Open($temporary, 'CreateNew', 'Write', 'None')
            try { $source.CopyTo($destination) } finally { $destination.Dispose() }
            Move-Item -LiteralPath $temporary -Destination (Join-Path $Runtime ($provider.Id + '.exe')) -Force
            Set-ItemProperty -LiteralPath $helperRegistry -Name ($provider.Id + 'Version') -Value $provider.Version
            Set-ItemProperty -LiteralPath $helperRegistry -Name ($provider.Id + 'Hash') -Value $provider.Hash
        } finally {
            $source.Dispose()
            [IO.File]::Delete($temporary)
        }
    }
}

function Test-CursorVersion($Version) {
    $Version -cmatch '^\d{4}\.\d{1,2}\.\d{1,2}(-\d{2}-\d{2}-\d{2})?-[a-f0-9]{7,40}$'
}

function Expand-CursorPackage($Source, $Destination) {
    Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
    $archive = [IO.Compression.ZipArchive]::new($Source, [IO.Compression.ZipArchiveMode]::Read, $true)
    try {
        $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
        $total = 0L
        if ($archive.Entries.Count -gt 10000) { throw 'Cursor package has too many entries.' }
        foreach ($entry in $archive.Entries) {
            $total += $entry.Length
            if ($total -gt 1GB -or !$entry.FullName.StartsWith('dist-package/', [StringComparison]::Ordinal)) {
                throw 'Invalid Cursor package entry.'
            }
            $path = $entry.FullName.Substring('dist-package/'.Length).TrimEnd('/')
            if (!$path -and $entry.FullName -ceq 'dist-package/') { continue }
            foreach ($part in $path.Split('/')) {
                if (!$part -or $part -match '[\\:\x00-\x1f<>|?*"]|[. ]$|^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(?:COM|LPT)[0-9\u00b9\u00b2\u00b3])(?:\.|$)') {
                    throw 'Unsafe Cursor package path.'
                }
            }
            if (!$seen.Add($path)) { throw 'Duplicate Cursor package path.' }
            $target = Join-Path $Destination $path.Replace('/', '\')
            if ($entry.FullName.EndsWith('/')) { $null = [IO.Directory]::CreateDirectory($target); continue }
            $null = [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($target))
            [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $target, $false)
        }
    } finally { $archive.Dispose() }
}

function Install-CursorPackage($Runtime, $Package, $Version, $Hash) {
    $source = [OepHelperNative]::Pin((Get-HelperFile $Package), $Hash)
    $temporary = Join-Path $Runtime ([Guid]::NewGuid().ToString('N'))
    $destination = Join-Path $Runtime 'cursor-package'
    try {
        $null = [IO.Directory]::CreateDirectory($temporary)
        $source.Position = 0
        Expand-CursorPackage $source $temporary
        $nodeHash = (Get-FileHash -LiteralPath (Get-HelperFile (Join-Path $temporary 'node.exe'))).Hash.ToLowerInvariant()
        $indexHash = (Get-FileHash -LiteralPath (Get-HelperFile (Join-Path $temporary 'index.js'))).Hash.ToLowerInvariant()
        if ([IO.Directory]::Exists($destination)) {
            $null = Get-HelperDirectory $destination
            Remove-HelperTree $destination
        }
        [IO.Directory]::Move($temporary, $destination)
        Set-ItemProperty -LiteralPath $helperRegistry -Name cursor_agentVersion -Value $Version
        Set-ItemProperty -LiteralPath $helperRegistry -Name cursor_agentHash -Value $Hash
        Set-ItemProperty -LiteralPath $helperRegistry -Name cursorNodeHash -Value $nodeHash
        Set-ItemProperty -LiteralPath $helperRegistry -Name cursorIndexHash -Value $indexHash
    } finally {
        $source.Dispose()
        if ([IO.Directory]::Exists($temporary)) { Remove-HelperTree $temporary }
    }
}

function Test-GeminiVersion($Version) {
    $Version -cmatch '^\d{1,5}\.\d{1,5}\.\d{1,5}$'
}

function Read-GeminiBlock($Stream, [byte[]]$Buffer, [int]$Count) {
    $offset = 0
    while ($offset -lt $Count) {
        $read = $Stream.Read($Buffer, $offset, $Count - $offset)
        if ($read -le 0) { throw 'The Gemini package ended early.' }
        $offset += $read
    }
}

function Get-GeminiField([byte[]]$Header, [int]$Offset, [int]$Length) {
    $end = [Array]::IndexOf($Header, [byte]0, $Offset, $Length)
    if ($end -lt 0) { $end = $Offset + $Length }
    [Text.Encoding]::UTF8.GetString($Header, $Offset, $end - $Offset)
}

# Read the npm registry tarball (gzip and POSIX ustar) without a tar tool. Only regular files and folders under
# package/ are accepted; links, devices and anything outside the package are rejected.
function Expand-GeminiPackage($Source, $Destination) {
    $gzip = [IO.Compression.GZipStream]::new($Source, [IO.Compression.CompressionMode]::Decompress, $true)
    try {
        $header = [byte[]]::new(512)
        $buffer = [byte[]]::new(65536)
        $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
        $total = 0L
        $count = 0
        $longPath = $null
        while ($true) {
            Read-GeminiBlock $gzip $header 512
            if ([Array]::FindIndex($header, [Predicate[byte]] { param($value) $value -ne 0 }) -lt 0) { break }
            if ((Get-GeminiField $header 257 6) -cne 'ustar') { throw 'Invalid Gemini package entry.' }
            $sizeText = (Get-GeminiField $header 124 12).Trim()
            if ($sizeText -cnotmatch '^[0-7]{1,11}$') { throw 'Invalid Gemini package entry.' }
            $size = [Convert]::ToInt64($sizeText, 8)
            $type = $header[156]
            $padding = [int]((512 - ($size % 512)) % 512)
            if ($type -eq 0x78 -or $type -eq 0x67) {
                # A pax header ('x') can carry a long path for the next entry; a global one ('g') is ignored.
                if ($size -gt 65536) { throw 'Invalid Gemini package entry.' }
                $data = [byte[]]::new($size + $padding)
                Read-GeminiBlock $gzip $data ($size + $padding)
                if ($type -eq 0x78) {
                    foreach ($record in [Text.Encoding]::UTF8.GetString($data, 0, $size).Split("`n")) {
                        if ($record -cmatch '^\d+ path=(.+)$') { $longPath = $Matches[1] }
                    }
                }
                continue
            }
            $name = Get-GeminiField $header 0 100
            $prefix = Get-GeminiField $header 345 155
            if ($prefix) { $name = "$prefix/$name" }
            if ($longPath) { $name = $longPath; $longPath = $null }
            $directory = $type -eq 0x35
            if (!$directory -and $type -ne 0x30 -and $type -ne 0) { throw 'Unsupported Gemini package entry.' }
            $count++
            $total += $size
            if ($count -gt 10000 -or $total -gt 1GB -or !$name.StartsWith('package/', [StringComparison]::Ordinal) -or
                ($directory -and $size -ne 0)) { throw 'Invalid Gemini package entry.' }
            $path = $name.Substring('package/'.Length).TrimEnd('/')
            if (!$path) {
                if ($directory) { continue }
                throw 'Invalid Gemini package entry.'
            }
            foreach ($part in $path.Split('/')) {
                if (!$part -or $part -match '[\\:\x00-\x1f<>|?*"]|[. ]$|^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(?:COM|LPT)[0-9\u00b9\u00b2\u00b3])(?:\.|$)') {
                    throw 'Unsafe Gemini package path.'
                }
            }
            if (!$seen.Add($path)) { throw 'Duplicate Gemini package path.' }
            $target = Join-Path $Destination $path.Replace('/', '\')
            if ($directory) { $null = [IO.Directory]::CreateDirectory($target); continue }
            $null = [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($target))
            $output = [IO.File]::Open($target, 'CreateNew', 'Write', 'None')
            try {
                $remaining = $size
                while ($remaining -gt 0) {
                    $chunk = [int][Math]::Min($remaining, $buffer.Length)
                    Read-GeminiBlock $gzip $buffer $chunk
                    $output.Write($buffer, 0, $chunk)
                    $remaining -= $chunk
                }
            } finally { $output.Dispose() }
            if ($padding) { Read-GeminiBlock $gzip $buffer $padding }
        }
    } finally { $gzip.Dispose() }
}

# Gemini CLI is the npm package @google/gemini-cli. Its bundle has no runtime dependencies but needs Node.js 20 or
# later, so the owner pins the registry tarball and a separate official node.exe. Both are copied from pinned open
# handles; nothing is downloaded.
function Install-GeminiPackage($Runtime, $Package, $Version, $Hash, $NodeExe, $NodeHash) {
    $source = [OepHelperNative]::Pin((Get-HelperFile $Package), $Hash)
    $node = $null
    $temporary = Join-Path $Runtime ([Guid]::NewGuid().ToString('N'))
    $destination = Join-Path $Runtime 'gemini-package'
    try {
        $node = [OepHelperNative]::Pin((Get-HelperFile $NodeExe), $NodeHash)
        $nodeVersion = [Diagnostics.FileVersionInfo]::GetVersionInfo($node.Name)
        if ($nodeVersion.ProductName -cne 'Node.js' -or $nodeVersion.FileMajorPart -lt 20) { throw 'Gemini CLI needs Node.js 20 or later.' }
        $null = [IO.Directory]::CreateDirectory($temporary)
        $source.Position = 0
        Expand-GeminiPackage $source $temporary
        $manifest = [IO.File]::ReadAllText((Get-HelperFile (Join-Path $temporary 'package.json'))) | ConvertFrom-Json
        if ($manifest.name -cne '@google/gemini-cli' -or $manifest.version -cne $Version -or $manifest.bin.gemini -cne 'bundle/gemini.js') {
            throw 'The Gemini package does not match the pinned version.'
        }
        $node.Position = 0
        $copy = [IO.File]::Open((Join-Path $temporary 'node.exe'), 'CreateNew', 'Write', 'None')
        try { $node.CopyTo($copy) } finally { $copy.Dispose() }
        Copy-Item -LiteralPath (Get-HelperFile (Join-Path $PSScriptRoot 'gemini-system-settings.json')) `
            -Destination (Join-Path $temporary 'oep-settings.json')
        $entryHash = (Get-FileHash -LiteralPath (Get-HelperFile (Join-Path $temporary 'bundle\gemini.js'))).Hash.ToLowerInvariant()
        $settingsHash = (Get-FileHash -LiteralPath (Get-HelperFile (Join-Path $temporary 'oep-settings.json'))).Hash.ToLowerInvariant()
        if ([IO.Directory]::Exists($destination)) {
            $null = Get-HelperDirectory $destination
            Remove-HelperTree $destination
        }
        [IO.Directory]::Move($temporary, $destination)
        Set-ItemProperty -LiteralPath $helperRegistry -Name gemini_cliVersion -Value $Version
        Set-ItemProperty -LiteralPath $helperRegistry -Name gemini_cliHash -Value $Hash
        Set-ItemProperty -LiteralPath $helperRegistry -Name geminiNodeHash -Value $NodeHash
        Set-ItemProperty -LiteralPath $helperRegistry -Name geminiEntryHash -Value $entryHash
        Set-ItemProperty -LiteralPath $helperRegistry -Name geminiSettingsHash -Value $settingsHash
    } finally {
        $source.Dispose()
        if ($node) { $node.Dispose() }
        if ([IO.Directory]::Exists($temporary)) { Remove-HelperTree $temporary }
    }
}
