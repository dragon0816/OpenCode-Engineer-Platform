[CmdletBinding()]
param([string]$GatewayAddress)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$os = Get-CimInstance -ClassName Win32_OperatingSystem
$arch = [Runtime.InteropServices.RuntimeInformation]::OSArchitecture
Write-Output "$($os.Caption) $($os.Version) (組建 $($os.BuildNumber), $arch)"
if ([int]$os.BuildNumber -lt 22000 -or $arch -ne 'X64') { Write-Output '需要 Windows 11 x64。' }
$principal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Write-Output '權限：系統管理員。請另以一般使用者權限驗證。'
} else { Write-Output '權限：一般使用者。' }

foreach ($drive in @($env:LOCALAPPDATA, [IO.Path]::GetTempPath()) | ForEach-Object { [IO.Path]::GetPathRoot($_) } | Select-Object -Unique) {
    $free = [IO.DriveInfo]::new($drive).AvailableFreeSpace / 1GB
    Write-Output ('可用空間 {0} {1:N1} GB' -f $drive, $free)
}

$edge = @(${env:ProgramFiles(x86)}, $env:ProgramFiles, $env:LOCALAPPDATA) | Where-Object {
    $_ -and [IO.File]::Exists((Join-Path $_ 'Microsoft/Edge/Application/msedge.exe'))
}
$webView = @('HKCU:\Software\Microsoft\EdgeUpdate\Clients', 'HKLM:\Software\Microsoft\EdgeUpdate\Clients',
    'HKLM:\Software\WOW6432Node\Microsoft\EdgeUpdate\Clients') | ForEach-Object {
    Get-ChildItem -LiteralPath $_ -ErrorAction SilentlyContinue | Get-ItemProperty | Where-Object {
        $_.name -like '*WebView2*' -and $_.pv -match '^\d+\.' -and $_.pv -ne '0.0.0.0'
    }
}
$available = '已找到'
$missing = '未找到'
Write-Output "Microsoft Edge：$(if ($edge) { $available } else { $missing })"
Write-Output "WebView2 Runtime：$(if ($webView) { $available } else { $missing })"

$powershell = Join-Path $env:SystemRoot 'System32/WindowsPowerShell/v1.0/powershell.exe'
try {
    $languageInfo = & $powershell -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File (Join-Path $PSScriptRoot 'bi-ocr.ps1') -Language probe |
        ConvertFrom-Json
    $languages = if ($languageInfo.languages) { $languageInfo.languages -join ', ' } else { '未找到' }
} catch { $languages = '無法查詢' }
Write-Output "Windows OCR 語言：$languages"

if (!$PSBoundParameters.ContainsKey('GatewayAddress')) {
    $GatewayAddress = Read-Host '請輸入公司 Gateway 網址（只需網址，不要輸入金鑰，按 Enter 可略過）'
}
if (!$GatewayAddress) {
    Write-Output 'Gateway：已略過。'
    exit 0
}
$uri = $null
if (![Uri]::TryCreate($GatewayAddress.Trim(), [UriKind]::Absolute, [ref]$uri) -or
    $uri.Scheme -notin @('http', 'https') -or !$uri.Host -or $uri.UserInfo -or $uri.Query -or $uri.Fragment) {
    Write-Output 'Gateway：請輸入完整的 HTTP 或 HTTPS 網址。'
    exit 1
}
$client = [Net.Sockets.TcpClient]::new()
try {
    $task = $client.ConnectAsync($uri.DnsSafeHost, $uri.Port)
    if (!$task.Wait(5000)) { throw 'Connection timed out' }
    Write-Output 'Gateway：主機連接埠可達。請在 OEP 內測試金鑰與模型存取。'
} catch {
    Write-Output 'Gateway：無法連到主機連接埠。請核對網址、公司網路及 VPN。'
    exit 1
} finally { $client.Dispose() }
