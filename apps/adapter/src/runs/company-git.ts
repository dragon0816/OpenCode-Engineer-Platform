import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { companyConnectorError } from './company-connectors.ts';
import { canonicalWorkspaceDirectory } from './workspace.ts';

export type CompanyGit = (directory: string, args: string[], signal: AbortSignal) => Promise<string>;

export const runCompanyGit: CompanyGit = (directory, args, signal) => {
  signal.throwIfAborted();
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)));
  return new Promise((resolve, reject) => {
    execFile('git', ['-c', 'core.hooksPath=' + (process.platform === 'win32' ? 'NUL' : '/dev/null'),
      '-c', 'protocol.ext.allow=never', '-c', 'protocol.file.allow=never', '-c', 'http.followRedirects=false',
      '-c', 'core.fsmonitor=false', '-c', 'core.quotePath=false', ...args], {
      cwd: directory, signal, windowsHide: true, timeout: 60_000, maxBuffer: 512 * 1024,
      env: { ...env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
    }, (error, output) => {
      if (error) reject(signal.aborted ? signal.reason : companyConnectorError());
      else resolve(output);
    });
  });
};

const objectId = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/;
export const gitObjectId = (value: string) => {
  if (!objectId.test(value)) throw companyConnectorError();
  return value;
};

export async function inspectCheckout(git: CompanyGit, checkout: string, signal: AbortSignal) {
  canonicalWorkspaceDirectory(join(checkout, '.git'));
  const command = (args: string[]) => git(checkout, args, signal);
  const top = (await command(['rev-parse', '--show-toplevel'])).trim();
  const canonical = canonicalWorkspaceDirectory(top);
  if (process.platform === 'win32' ? canonical.toLowerCase() !== checkout.toLowerCase() : canonical !== checkout) {
    throw companyConnectorError();
  }
  const head = gitObjectId((await command(['rev-parse', '--verify', 'HEAD^{commit}'])).trim());
  const branch = (await command(['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
  const status = await command(['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames', '--ignore-submodules=none']);
  if (status && !status.endsWith('\0')) throw companyConnectorError();
  const changed = status ? status.slice(0, -1).split('\0').map(line => line.slice(3)).sort() : [];
  return { head, branch, changed, status };
}
