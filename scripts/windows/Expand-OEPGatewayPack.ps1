[CmdletBinding()]
param(
    [Parameter(Mandatory, Position=0)][string]$Archive,
    [Parameter(Mandatory, Position=1)][string]$Sha256,
    [Parameter(Mandatory, Position=2)][string]$Destination
)
. "$PSScriptRoot/OEP-Maintenance.ps1"
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

# Hash and extract from the same open file. The read share prevents changing
# or replacing the archive between verification and extraction on Windows.
$file = [IO.File]::OpenRead($Archive)
try {
    $sha = [Security.Cryptography.SHA256]::Create()
    try { $actual = [BitConverter]::ToString($sha.ComputeHash($file)).Replace('-', '') }
    finally { $sha.Dispose() }
    if ($actual -ne $Sha256) { exit 11 }
    $file.Position = 0
    $zip = [IO.Compression.ZipArchive]::new($file, [IO.Compression.ZipArchiveMode]::Read, $true)
    try {
        $entries = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
        $scripts = [Collections.Generic.List[string]]::new()
        foreach ($entry in $zip.Entries) {
            $name = $entry.FullName.Replace('\', '/')
            $directory = $name.EndsWith('/')
            if ($directory) { $name = $name.Substring(0, $name.Length - 1) }
            Assert-EntryOEP 'Gateway ZIP' $name
            $path = Join-Path $Destination $name
            $mode = ($entry.ExternalAttributes -shr 16) -band 0xf000
            $expected = if ($directory) { 0x4000 } else { 0x8000 }
            if (!$entries.Add($path) -or ($mode -ne 0 -and $mode -ne $expected) -or ($entry.ExternalAttributes -band 0x440)) {
                throw 'Invalid Gateway ZIP entry'
            }
            if ($directory) {
                [void][IO.Directory]::CreateDirectory($path)
            } else {
                [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($path))
                [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $path)
                if ([IO.Path]::GetExtension($path) -in '.ps1', '.psm1', '.psd1') { $scripts.Add($path) }
            }
        }
        # The legacy pack is an explicit companion artifact supplied by the trusted distributor.
        # Unblock only the PowerShell files created by this verified extraction.
        foreach ($script in $scripts) { Unblock-File -LiteralPath $script -ErrorAction Stop }
    } finally { $zip.Dispose() }
} finally { $file.Dispose() }
