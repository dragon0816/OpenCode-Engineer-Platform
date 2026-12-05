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

function access(path: string, account: string | undefined, mode: 'data' | 'install' | 'secure') {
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
