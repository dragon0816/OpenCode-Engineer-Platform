import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Config } from './config.ts';
import { bundled } from './processes.ts';

const system = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
const powershell = join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const icacls = join(system, 'icacls.exe');
const script = fileURLToPath(new URL(bundled ? './KB-DataAcl.ps1' : '../../../scripts/windows/KB-DataAcl.ps1', import.meta.url));

function access(path: string, account: string | undefined, mode: 'data' | 'install' | 'preflight' | 'secure') {
  return execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned', '-File', script], {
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

export function secureDataRoot(config: Config, offline: (apply: () => void) => void, run = access) {
  if (process.platform !== 'win32') throw new Error('KB data-root ACL changes require Windows.');
  let result;
  try { result = run(config.root, config.serviceAccount, 'preflight'); }
  catch { throw new Error('Could not check KB data-root permissions. Check OEP_KB_SERVICE_ACCOUNT.'); }
  if (result !== 'ready') {
    throw new Error('Run kb-server secure-data-root from an elevated PowerShell. 請以系統管理員身分開啟 PowerShell，再執行 kb-server secure-data-root。');
  }
  offline(() => {
    try {
      run(config.root, config.serviceAccount, 'secure');
      if (run(config.root, config.serviceAccount, 'data') === 'private') return;
    } catch { /* Report the operator action without exposing a child process command line. */ }
    throw new Error('Could not secure or verify the KB data root. Check its Windows permissions and OEP_KB_SERVICE_ACCOUNT.');
  });
}

export function verifyInstallDirectory(path: string, account?: string) {
  if (process.platform !== 'win32') throw new Error('KB deployment requires Windows.');
  let result;
  try {
    verify(path);
    result = access(path, account, 'install');
  } catch { /* Include an actionable message when the directory or its permissions could not be checked. */ }
  if (result === 'private') return;
  if (result === 'owner') {
    throw new Error('The KB install directory must be owned by BUILTIN\\Administrators. From an elevated PowerShell, run icacls <install-dir> /setowner "*S-1-5-32-544" and retry.');
  }
  if (result === 'parent') {
    throw new Error('A parent of the KB install directory is writable or replaceable by a non-administrator. Choose an install path with administrator-controlled parents up to the volume root.');
  }
  throw new Error('Create a protected KB install directory writable only by administrators and the service account, then retry.');
}
