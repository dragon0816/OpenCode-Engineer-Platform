import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { canonicalWorkspaceDirectory, checkDirectory, openWorkspaceFile } from '../../adapter/src/runs/workspace.ts';

const requestName = /^open-([a-f\d-]{36})\.request$/;
const pairLifetime = 120_000;

export async function acquireBrowserLauncher(data: string) {
  const name = createHash('sha256').update(data.toLowerCase()).digest('hex').slice(0, 32);
  const pipe = `\\\\.\\pipe\\OEP.Web.${name}`;
  const lock = createServer((socket) => socket.destroy());
  try {
    await new Promise<void>((resolve, reject) => {
      lock.once('error', reject);
      lock.listen(pipe, () => { lock.removeListener('error', reject); resolve(); });
    });
    return () => new Promise<void>((resolve) => lock.close(() => resolve()));
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'EADDRINUSE')) throw error;
    checkDirectory(data);
    writeFileSync(join(data, `open-${randomUUID()}.request`), '', { flag: 'wx' });
    return undefined;
  }
}

export function requestedReopen(data: string, pairURL: () => string) {
  const requests = readdirSync(data, { withFileTypes: true }).filter((item) => item.isFile() && requestName.test(item.name));
  if (!requests.length) return false;
  checkDirectory(data);
  let reopen = false;
  for (const request of requests) {
    try {
      const { data: bytes, identity } = openWorkspaceFile(data, request.name, 4096, undefined, true);
      if (!bytes.length) reopen = true;
      else if (Date.now() - Number(BigInt(identity.modified) / 1_000_000n) < pairLifetime) {
        const { pairUrlFile } = JSON.parse(bytes.toString('utf8'));
        const output = pairOutputPath(pairUrlFile, requestName.exec(request.name)![1]);
        void writePairURL(output, pairURL()).catch(reportPairFailure);
      }
    } catch { reportPairFailure(); }
    finally { rmSync(join(data, request.name), { force: true }); }
  }
  return reopen;
}

function reportPairFailure() { console.error('OEP could not process a browser pairing request'); }

function pairOutputPath(output: unknown, requestId: string) {
  const profilePath = process.env.USERPROFILE;
  const name = `oep-pair-${requestId}.txt`;
  if (!profilePath || !isAbsolute(profilePath) || typeof output !== 'string' || !isAbsolute(output) || basename(output) !== name) {
    throw new Error('Invalid browser pairing output path');
  }
  const profile = canonicalWorkspaceDirectory(profilePath);
  const temp = canonicalWorkspaceDirectory(tmpdir());
  const location = relative(profile, temp);
  if (!location || location === '..' || location.startsWith(`..${sep}`) || isAbsolute(location) ||
      relative(temp, canonicalWorkspaceDirectory(dirname(output)))) {
    throw new Error('Browser pairing requires a temporary directory inside the user profile');
  }
  return join(temp, name);
}

async function writePairURL(output: string, url: string) {
  const expires = Date.now() + pairLifetime;
  // Apply the DACL at creation, before there is any ticket data on disk.
  await browserPowerShell(`
    $ErrorActionPreference = 'Stop'
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $acl = [Security.AccessControl.FileSecurity]::new()
    $acl.SetAccessRuleProtection($true, $false)
    $acl.SetAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid, 'FullControl', 'Allow'))
    $file = [IO.FileStream]::new($env:OEP_PAIR_FILE, 'CreateNew', [Security.AccessControl.FileSystemRights]::Write, 'None', 4096, 'None', $acl)
    try {
      $bytes = [Text.Encoding]::ASCII.GetBytes($env:OEP_BROWSER_URL)
      $file.Write($bytes, 0, $bytes.Length)
    } finally { $file.Dispose() }
  `, { OEP_PAIR_FILE: output, OEP_BROWSER_URL: url });
  const identity = lstatSync(output, { bigint: true, throwIfNoEntry: false });
  if (!identity) return; // The reader may already have removed the file.
  setTimeout(() => {
    try {
      const current = lstatSync(output, { bigint: true, throwIfNoEntry: false });
      if (current && current.dev === identity.dev && current.ino === identity.ino && current.birthtimeNs === identity.birthtimeNs) {
        rmSync(output, { force: true });
      }
    } catch { console.error('OEP could not remove an expired browser pairing file'); }
  }, Math.max(0, expires - Date.now())).unref();
}

function browserPowerShell(command: string, variables: Record<string, string>) {
  return new Promise<void>((resolve, reject) => {
    const system = process.env.SystemRoot!;
    const { USERPROFILE, LOCALAPPDATA, APPDATA, TEMP, TMP } = process.env;
    execFile(join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), [
      '-NoProfile', '-NonInteractive', '-Command', command,
    ], { windowsHide: true, timeout: 10_000,
      env: { SystemRoot: system, WINDIR: system, USERPROFILE, LOCALAPPDATA, APPDATA, TEMP, TMP, ...variables } },
    (error) => error ? reject(new Error('OEP browser handoff failed')) : resolve());
  });
}

export function openBrowser(url: string) {
  return browserPowerShell('Start-Process -FilePath $env:OEP_BROWSER_URL -ErrorAction Stop', { OEP_BROWSER_URL: url });
}
