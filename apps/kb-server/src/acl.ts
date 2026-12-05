import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Config } from './config.ts';

const system = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
const powershell = join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const icacls = join(system, 'icacls.exe');

const inspect = String.raw`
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
`;

function access(path: string, account: string | undefined, mode: 'data' | 'install' | 'secure') {
  return execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(inspect, 'utf16le').toString('base64')], {
    encoding: 'utf8', windowsHide: true, timeout: 45_000, stdio: ['ignore', 'pipe', 'ignore'],
    env: { ...process.env, OEP_KB_ACL_PATH: path, OEP_KB_ACL_ACCOUNT: account ?? '', OEP_KB_ACL_MODE: mode },
  }).trim();
}

function verify(path: string) {
  execFileSync(icacls, [path, '/verify', '/L', '/Q'], { windowsHide: true, timeout: 5_000, stdio: 'ignore' });
}

export function dataAclStatus(config: Config) {
  if (process.platform !== 'win32') return { state: 'unavailable' };
  if (!existsSync(config.root)) return { state: 'missing', warning: 'The KB data root does not exist.' };
  try {
    verify(config.root);
    if (access(config.root, config.serviceAccount, 'data') === 'private') return { state: 'private' };
    return { state: 'exposed', warning: 'Other Windows users may be able to read or control the KB data root. Run kb-server secure-data-root.' };
  } catch {
    return { state: 'unverified', warning: 'Could not verify the KB data root ACL with icacls and Windows security descriptors.' };
  }
}

export function secureDataRoot(config: Config) {
  if (process.platform !== 'win32') throw new Error('KB data-root ACL changes require Windows.');
  try { access(config.root, config.serviceAccount, 'secure'); }
  catch { throw new Error('Could not secure the KB data root. Run as its owner or an administrator and check OEP_KB_SERVICE_ACCOUNT.'); }
  const status = dataAclStatus(config);
  if (status.state !== 'private') throw new Error(status.warning);
}

export function verifyInstallDirectory(path: string, account?: string) {
  if (process.platform !== 'win32') throw new Error('KB deployment requires Windows.');
  try {
    verify(path);
    if (access(path, account, 'install') === 'private') return;
  } catch { /* Include an actionable message when the directory or its permissions could not be checked. */ }
  throw new Error('Create a protected KB install directory writable only by administrators and the service account, then retry.');
}
