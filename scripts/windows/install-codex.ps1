# Installs the Codex CLI for the current user from the official Windows build on the openai/codex GitHub releases page,
# when the computer has no npm. No administrator rights are needed: the files go to a folder in the user's profile that
# OEP's helper discovery already searches. OEP runs this script only when the owner turns a missing Codex helper on.
# Exit codes: 0 installed, 1 failed (the reason is written to standard error).
param(
    [Parameter(Mandatory=$true)][string]$Destination,
    [string]$ReleaseUrl = 'https://api.github.com/repos/openai/codex/releases/latest'
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$work = $null
try {
    try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch {}
    $arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64' -or $env:PROCESSOR_ARCHITEW6432 -eq 'ARM64') { 'aarch64' } else { 'x86_64' }
    Write-Output "Reading the latest Codex release"
    $release = Invoke-RestMethod -UseBasicParsing -Uri $ReleaseUrl -Headers @{ 'User-Agent' = 'OEP-helper-install'; 'Accept' = 'application/vnd.github+json' }
    # The Windows build has been published as codex-<arch>-pc-windows-msvc.exe.zip and as codex-package-<arch>-pc-windows-msvc.zip.
    $pattern = '^codex(?:-package)?-' + $arch + '-pc-windows-msvc(?:\.exe)?\.zip$'
    $asset = @($release.assets | Where-Object { $_.name -match $pattern }) | Select-Object -First 1
    if (-not $asset) { throw "The latest Codex release has no Windows $arch build." }
    $work = Join-Path ([IO.Path]::GetTempPath()) ('oep-codex-' + [Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $work | Out-Null
    $zip = Join-Path $work 'codex.zip'
    Write-Output "Downloading $($asset.name)"
    Invoke-WebRequest -UseBasicParsing -Uri $asset.browser_download_url -OutFile $zip -Headers @{ 'User-Agent' = 'OEP-helper-install' }
    if ($asset.digest -match '^sha256:([0-9a-fA-F]{64})$') {
        if ((Get-FileHash -Algorithm SHA256 -Path $zip).Hash -ne $Matches[1].ToUpperInvariant()) { throw 'The downloaded Codex build does not match its published SHA-256.' }
    }
    $expanded = Join-Path $work 'files'
    Expand-Archive -Path $zip -DestinationPath $expanded
    $main = Get-ChildItem -Path $expanded -Recurse -File | Where-Object { $_.Name -in @('codex.exe', "codex-$arch-pc-windows-msvc.exe") } |
        Sort-Object { $_.Name -ne 'codex.exe' } | Select-Object -First 1
    if (-not $main) { throw 'The Codex download does not contain codex.exe.' }
    New-Item -ItemType Directory -Force -Path $Destination | Out-Null
    # Copy the program with the files next to it (newer builds ship helper programs beside codex.exe).
    foreach ($file in Get-ChildItem -Path $main.DirectoryName -File) {
        $name = if ($file.FullName -eq $main.FullName) { 'codex.exe' } else { $file.Name }
        Copy-Item -Force -LiteralPath $file.FullName -Destination (Join-Path $Destination $name)
    }
    Write-Output "Installed Codex $($release.tag_name)"
    exit 0
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
} finally {
    if ($work) { Remove-Item -Recurse -Force -LiteralPath $work -ErrorAction SilentlyContinue }
}
