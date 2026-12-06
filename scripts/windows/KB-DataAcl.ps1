$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$sidType = [System.Security.Principal.SecurityIdentifier]
$administrators = 'S-1-5-32-544'
$system = 'S-1-5-18'
$identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
$mode = $env:OEP_KB_ACL_MODE
if ($mode -in @('preflight', 'secure')) {
  $principal = [System.Security.Principal.WindowsPrincipal]::new($identity)
  if (-not $principal.IsInRole([System.Security.Principal.WindowsBuiltInRole]::Administrator)) {
    if ($mode -eq 'preflight') { Write-Output 'elevation'; return }
    throw 'An elevated PowerShell is required.'
  }
}
$account = $env:OEP_KB_ACL_ACCOUNT
$service = if ($account) {
  if ($account.StartsWith('.\')) { $account = $env:COMPUTERNAME + $account.Substring(1) }
  ([System.Security.Principal.NTAccount]::new($account)).Translate($sidType).Value
} else { $identity.User.Value }
if ($mode -eq 'preflight') { Write-Output 'ready'; return }
$trusted = @($system, $administrators, $service) | Select-Object -Unique
$root = Get-Item -LiteralPath $env:OEP_KB_ACL_PATH -Force
if (-not $root.PSIsContainer) { throw 'Expected a directory.' }

function Test-Exposed($acl, $allowed, $mask) {
  if ($acl.GetOwner($sidType).Value -notin $allowed) { return $true }
  $descriptor = [Security.AccessControl.RawSecurityDescriptor]::new($acl.GetSecurityDescriptorBinaryForm(), 0)
  if ($null -eq $descriptor.DiscretionaryAcl) { return $true }
  foreach ($rule in $acl.GetAccessRules($true, $true, $sidType)) {
    if ($rule.AccessControlType -eq 'Allow' -and
        -not ($rule.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly) -and
        ($rule.FileSystemRights -band $mask) -and $rule.IdentityReference.Value -notin $allowed) { return $true }
  }
  return $false
}

# Include generic write/all, delete, delete-child, and changes to ownership or permissions.
$writeMask = 0x500D0156
$parentTrusted = @($system, $administrators, 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464')
function Test-InstallParentAcl($acl) {
  # Creating a sibling cannot replace an existing pinned directory. Inheritable
  # rights that reach the install tree are checked separately on that tree.
  return -not (Test-Exposed $acl $parentTrusted ($writeMask -band (-bnot 0x6)))
}

function Test-InstallParents($parent) {
  for (; $null -ne $parent; $parent = $parent.Parent) {
    if (($parent.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        -not (Test-InstallParentAcl ($parent.GetAccessControl()))) { return $false }
  }
  return $true
}

if ($mode -eq 'parents') {
  if (Test-InstallParents $root) { Write-Output 'private' } else { Write-Output 'parent' }
  return
}

if ($mode -eq 'install') {
  if ($root.GetAccessControl().GetOwner($sidType).Value -ne $administrators) { Write-Output 'owner'; return }
  if (-not (Test-InstallParents $root.Parent)) { Write-Output 'parent'; return }
}

$mask = if ($mode -eq 'install') { $writeMask } else { 0xD01F01FF }
$pending = [System.Collections.Generic.Stack[System.IO.FileSystemInfo]]::new()
$pending.Push($root)
$changes = [System.Collections.Generic.List[object]]::new()
while ($pending.Count) {
  $item = $pending.Pop()
  if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unexpected reparse point.' }
  $acl = $item.GetAccessControl()
  if ($mode -eq 'secure') {
    $acl.SetOwner([System.Security.Principal.SecurityIdentifier]::new($administrators))
    $acl.SetAccessRuleProtection($true, $false)
    foreach ($rule in $acl.GetAccessRules($true, $false, $sidType)) { $acl.RemoveAccessRuleSpecific($rule) }
    $inherit = if ($item.PSIsContainer) { 'ContainerInherit, ObjectInherit' } else { 'None' }
    foreach ($sid in $trusted) {
      $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
        [System.Security.Principal.SecurityIdentifier]::new($sid), 'FullControl', $inherit, 'None', 'Allow'))
    }
    $changes.Add(@{ Item = $item; Acl = $acl })
  } elseif (Test-Exposed $acl $trusted $mask) { Write-Output 'exposed'; return }
  if ($item.PSIsContainer) {
    Get-ChildItem -LiteralPath $item.FullName -Force | ForEach-Object { $pending.Push($_) }
  }
}
# Prepare all descriptors before writing. Applying the parent last avoids propagating changes into unchecked children.
for ($index = $changes.Count - 1; $index -ge 0; $index--) {
  $change = $changes[$index]
  $change.Item.SetAccessControl($change.Acl)
}
Write-Output 'private'
