$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$sidType = [System.Security.Principal.SecurityIdentifier]
$account = $env:OEP_KB_ACL_ACCOUNT
$service = if ($account) {
  if ($account.StartsWith('.\')) { $account = $env:COMPUTERNAME + $account.Substring(1) }
  ([System.Security.Principal.NTAccount]::new($account)).Translate($sidType).Value
} else { [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value }
$trusted = @('S-1-5-18', 'S-1-5-32-544', $service) | Select-Object -Unique
$root = Get-Item -LiteralPath $env:OEP_KB_ACL_PATH -Force
if (-not $root.PSIsContainer) { throw 'Expected a directory.' }
$pending = [System.Collections.Generic.Stack[System.IO.FileSystemInfo]]::new()
$pending.Push($root)
$items = [System.Collections.Generic.List[System.IO.FileSystemInfo]]::new()
while ($pending.Count) {
  $item = $pending.Pop()
  if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unexpected reparse point.' }
  $items.Add($item)
  if ($item.PSIsContainer) {
    Get-ChildItem -LiteralPath $item.FullName -Force | ForEach-Object { $pending.Push($_) }
  }
}
if ($env:OEP_KB_ACL_MODE -eq 'secure') {
  foreach ($item in $items) {
    $acl = $item.GetAccessControl()
    $acl.SetAccessRuleProtection($true, $false)
    foreach ($rule in $acl.GetAccessRules($true, $false, $sidType)) { $acl.RemoveAccessRuleSpecific($rule) }
    $inherit = if ($item.PSIsContainer) { 'ContainerInherit, ObjectInherit' } else { 'None' }
    foreach ($sid in $trusted) {
      $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
        [System.Security.Principal.SecurityIdentifier]::new($sid), 'FullControl', $inherit, 'None', 'Allow'))
    }
    $item.SetAccessControl($acl)
  }
} else {
  # Include generic write/all rights, deletion and ACL changes for executable code.
  $mask = if ($env:OEP_KB_ACL_MODE -eq 'install') { 0x500D0156 } else { 0xD01F01FF }
  foreach ($item in $items) {
    $acl = $item.GetAccessControl()
    if ($acl.GetOwner($sidType).Value -notin $trusted) { Write-Output 'exposed'; return }
    foreach ($rule in $acl.GetAccessRules($true, $true, $sidType)) {
      if ($rule.AccessControlType -eq 'Allow' -and ($rule.FileSystemRights -band $mask) -and
          $rule.IdentityReference.Value -notin $trusted) { Write-Output 'exposed'; return }
    }
  }
  Write-Output 'private'
}
