$ErrorActionPreference = 'Stop'
$root = $env:OEP_JOB_HELPER_ROOT
$sid = [Security.Principal.SecurityIdentifier]
$me = [Security.Principal.WindowsIdentity]::GetCurrent().User
$wanted = @($me.Value, 'S-1-5-18', 'S-1-5-32-544') | Sort-Object -Unique
$owners = @($me.Value, 'S-1-5-32-544')
$full = [Security.AccessControl.FileSystemRights]::FullControl
$rules = New-Object Security.AccessControl.DirectorySecurity
$rules.SetAccessRuleProtection($true, $false)
$rules.SetOwner($me)
foreach ($name in $wanted) {
  $rules.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule((New-Object Security.Principal.SecurityIdentifier $name), $full, 'ContainerInherit,ObjectInherit', 'None', 'Allow')))
}
try { [IO.Directory]::SetAccessControl($root, $rules) } catch { }
$bad = 0
$queue = New-Object Collections.Queue
$queue.Enqueue((Get-Item -LiteralPath $root -Force))
while ($queue.Count) {
  $item = $queue.Dequeue()
  $tries = 0
  while ($true) {
    try {
      if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { $bad++; break }
      $security = Get-Acl -LiteralPath $item.FullName
      $found = @($security.GetAccessRules($true, $true, $sid))
      $names = @($found | ForEach-Object { $_.IdentityReference.Value } | Sort-Object -Unique)
      $other = @($found | Where-Object { $_.AccessControlType -ne 'Allow' -or $_.FileSystemRights -ne $full })
      if ($owners -notcontains $security.GetOwner($sid).Value -or $other.Count -or ($names -join ' ') -ne ($wanted -join ' ')) { $bad++ }
      elseif ($item.PSIsContainer) { foreach ($child in Get-ChildItem -LiteralPath $item.FullName -Force) { $queue.Enqueue($child) } }
      break
    } catch {
      if (-not (Test-Path -LiteralPath $item.FullName)) { break }
      if (++$tries -ge 8) { $bad++; break }
      Start-Sleep -Milliseconds 250
    }
  }
}
[Console]::Out.Write('OEP-JOB-HELPER-ACL ' + $bad)
