# Generates an OEP Knowledge Server connect code for one member and copies it to the clipboard.
# `kb-server deploy` places this file next to kb-server.mjs with 產生連線碼.cmd and kb-connect.json.
# The member token exists only inside the code. This script never prints the code or the token.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$script = $MyInvocation.MyCommand.Path
$here = Split-Path -Parent $script

$principal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  # The KB data root is readable only by administrators and the service account.
  $powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
  Start-Process -FilePath $powershell -Verb RunAs -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'RemoteSigned', '-File', ('"' + $script + '"'))
  return
}

function Wait-Close {
  [void](Read-Host '按 Enter 關閉 / Press Enter to close')
}

try {
  $settings = Get-Content -LiteralPath (Join-Path $here 'kb-connect.json') -Raw -Encoding UTF8 | ConvertFrom-Json
  # Use exactly the deployed configuration, not stray OEP_KB_* values from this account.
  Get-ChildItem Env: | Where-Object { $_.Name -like 'OEP_KB_*' } | ForEach-Object { Remove-Item -LiteralPath ('Env:' + $_.Name) }
  foreach ($setting in $settings.env.PSObject.Properties) { Set-Item -LiteralPath ('Env:' + $setting.Name) -Value ([string]$setting.Value) }

  Write-Host 'OEP 知識庫服務：產生成員連線碼 / OEP Knowledge Server: create a member connect code'
  Write-Host '成員代號使用小寫英文字母、數字與連字號，例如 alex-chen。 / Use lowercase letters, digits and hyphens, for example alex-chen.'
  $name = (Read-Host '成員代號 / Member name').Trim().ToLowerInvariant()
  if ($name -notmatch '^[a-z][a-z0-9-]{1,38}$') {
    throw '成員代號格式不正確。 / The member name is not valid.'
  }

  $output = & $settings.node '--disable-warning=ExperimentalWarning' (Join-Path $here 'kb-server.mjs') member connect-code $name
  if ($LASTEXITCODE -ne 0) {
    throw '無法產生連線碼。請確認知識庫服務正在執行。 / Could not create the connect code. Check that the Knowledge Server is running.'
  }
  $result = ($output -join "`n") | ConvertFrom-Json
  $output = $null
  if (-not ([string]$result.code).StartsWith('oepkb1.')) { throw '知識庫服務傳回無效的回應。 / The Knowledge Server returned an invalid response.' }
  Set-Clipboard -Value $result.code
  $result = $result | Select-Object member, origin, expiresAt
  Write-Host ''
  Write-Host ('連線碼已複製，請私下傳給 ' + $name + '，貼到 OEP 知識庫的『連線碼』欄。') -ForegroundColor Green
  Write-Host ('The connect code is on the clipboard. Send it privately to ' + $name + ' and have them paste it into the Connect code field in OEP Knowledge.') -ForegroundColor Green
  Write-Host ('服務位址 / Address: ' + $result.origin + '    到期 / Expires: ' + $result.expiresAt)
  Write-Host '此成員先前的權杖（若有）已失效。 / Any earlier token for this member no longer works.'
} catch {
  Write-Host ''
  Write-Host $_.Exception.Message -ForegroundColor Red
} finally {
  Wait-Close
}
