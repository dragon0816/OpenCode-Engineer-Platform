# Generates an OEP Knowledge Server connect code for one member and copies it to the clipboard.
# `kb-server deploy` places this file next to kb-server.mjs with 產生連線碼.cmd and kb-connect.json.
# The member token exists only inside the code. This script never prints the code or the token.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$script = $MyInvocation.MyCommand.Path
$here = Split-Path -Parent $script

function Wait-Close {
  [void](Read-Host '按 Enter 關閉 / Press Enter to close')
}

$principal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  # The KB data root is readable only by administrators and the service account.
  try {
    $powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    Start-Process -FilePath $powershell -Verb RunAs -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'RemoteSigned', '-File', ('"' + $script + '"'))
  } catch {
    Write-Host '未取得系統管理員權限，未產生連線碼。需要時請再按兩下「產生連線碼」並選「是」。' -ForegroundColor Yellow
    Write-Host 'Administrator permission was not granted, so no connect code was created. Double-click the launcher again and choose Yes.' -ForegroundColor Yellow
    Wait-Close
  }
  return
}

function Invoke-KbServer([string[]] $Arguments) {
  # Standard output stays in memory. Errors from kb-server describe the failure and never contain a token.
  $output = & $settings.node '--disable-warning=ExperimentalWarning' (Join-Path $here 'kb-server.mjs') @Arguments
  if ($LASTEXITCODE -ne 0) {
    throw '知識庫服務沒有完成這個操作。請確認服務正在執行。 / The Knowledge Server did not complete this step. Check that it is running.'
  }
  try { return ($output -join "`n") | ConvertFrom-Json }
  catch { throw '知識庫服務傳回無效的回應。 / The Knowledge Server returned an invalid response.' }
}

function Set-PrivateClipboard([string] $Text) {
  # Keep the code out of clipboard history, cloud clipboard sync and clipboard monitors.
  try {
    Add-Type -AssemblyName System.Windows.Forms
    $data = New-Object System.Windows.Forms.DataObject
    $data.SetText($Text, [System.Windows.Forms.TextDataFormat]::UnicodeText)
    $exclude = { param($value) New-Object System.IO.MemoryStream (, [byte[]]@($value, 0, 0, 0)) }
    $data.SetData('ExcludeClipboardContentFromMonitorProcessing', $false, (& $exclude 1))
    $data.SetData('CanIncludeInClipboardHistory', $false, (& $exclude 0))
    $data.SetData('CanUploadToCloudClipboard', $false, (& $exclude 0))
    [System.Windows.Forms.Clipboard]::SetDataObject($data, $true)
    return $true
  } catch {
    Set-Clipboard -Value $Text
    return $false
  }
}

try {
  $settings = Get-Content -LiteralPath (Join-Path $here 'kb-connect.json') -Raw -Encoding UTF8 | ConvertFrom-Json
  # Use exactly the deployed configuration, not stray OEP_KB_* values from this account.
  Get-ChildItem Env: | Where-Object { $_.Name -like 'OEP_KB_*' } | ForEach-Object { Remove-Item -LiteralPath ('Env:' + $_.Name) }
  foreach ($setting in $settings.env.PSObject.Properties) {
    if ($setting.Name -cmatch '^OEP_KB_[A-Z_]+$') { Set-Item -LiteralPath ('Env:' + $setting.Name) -Value ([string]$setting.Value) }
  }

  Write-Host 'OEP 知識庫服務：產生成員連線碼 / OEP Knowledge Server: create a member connect code'
  Write-Host '成員代號使用小寫英文字母、數字與連字號，例如 alex-chen。 / Use lowercase letters, digits and hyphens, for example alex-chen.'
  $name = (Read-Host '成員代號 / Member name').Trim().ToLowerInvariant()
  if ($name -notmatch '^[a-z][a-z0-9-]{1,38}$') {
    throw '成員代號格式不正確。 / The member name is not valid.'
  }

  # Information only: the operator already chose this member.
  $existing = @(Invoke-KbServer @('member', 'list')) | Where-Object { $_.username -eq $name } | Select-Object -First 1
  $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  if (-not $existing) {
    Write-Host '這是新成員。 / This is a new member.'
  } elseif ($existing.active -and $existing.expires -gt $now) {
    Write-Host ('這會取代 ' + $name + ' 目前的權杖，對方需改用新連線碼。 / This replaces the current token of ' + $name + '. They must use the new connect code.') -ForegroundColor Yellow
  } else {
    Write-Host ($name + ' 目前沒有有效的權杖，將重新啟用。 / ' + $name + ' has no valid token and will be re-enabled.')
  }

  $result = Invoke-KbServer @('member', 'connect-code', $name)
  if (-not ([string]$result.code).StartsWith('oepkb1.')) { throw '知識庫服務傳回無效的回應。 / The Knowledge Server returned an invalid response.' }
  $isPrivate = Set-PrivateClipboard ([string]$result.code)
  $result = $result | Select-Object member, origin, expiresAt
  Write-Host ''
  Write-Host ('連線碼已複製，請私下傳給 ' + $name + '，貼到 OEP 知識庫的『連線碼』欄。') -ForegroundColor Green
  Write-Host ('The connect code is on the clipboard. Send it privately to ' + $name + ' and have them paste it into the Connect code field in OEP Knowledge.') -ForegroundColor Green
  Write-Host ('服務位址 / Address: ' + $result.origin + '    到期 / Expires: ' + $result.expiresAt)
  if (-not $isPrivate) {
    Write-Host '注意：這台電腦若開啟剪貼簿記錄或雲端同步，連線碼可能被保留。貼上後請清除剪貼簿記錄。 / Note: clipboard history or cloud sync may keep this code. Clear the clipboard history after pasting.' -ForegroundColor Yellow
  }
} catch {
  Write-Host ''
  Write-Host $_.Exception.Message -ForegroundColor Red
} finally {
  Wait-Close
}
