import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { windowsArgument } from '../../../packages/contracts/src/windows-command-line.ts';
import { pythonHelper } from '../../launcher/src/paths.ts';

export const bundled = import.meta.filename.endsWith('kb-server.mjs');
export const entry = fileURLToPath(new URL(bundled ? './kb-server.mjs' : './main.ts', import.meta.url));
export const jobScript = fileURLToPath(new URL(bundled ? './oep_job.py' : '../../../scripts/windows/oep_job.py', import.meta.url));

function jobHelper() {
  const { file, args } = pythonHelper('oep_job.py');
  return { file, args: [...args.slice(0, -1), jobScript] };
}

function query(...args: string[]) {
  const helper = jobHelper();
  try {
    return execFileSync(helper.file, [...helper.args, ...args], {
      encoding: 'utf8', windowsHide: true, timeout: 15_000, stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch { throw new Error('Could not inspect the Windows KB process. Check the configured Python runtime.'); }
}

export function startTime(pid: number) {
  if (process.platform === 'win32') return query('identity', String(pid)) || undefined;
  try { process.kill(pid, 0); return 'running'; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
}

let creation: string | undefined;
export const ownStartTime = () => creation ??= startTime(process.pid) ?? String(Date.now());

function jobId(root: string) {
  const bytes = createHash('sha256').update('kb-server:' + realpathSync.native(root).toLowerCase()).digest('hex');
  return [bytes.slice(0, 8), bytes.slice(8, 12), bytes.slice(12, 16), bytes.slice(16, 20), bytes.slice(20, 32)].join('-');
}

export function drainForgeJob(root: string) {
  if (process.platform === 'win32') query('kb-drain', jobId(root));
}

export function forgeCommand(file: string, args: string[], root?: string) {
  if (process.platform !== 'win32') return { file, args };
  const helper = jobHelper();
  const command = Buffer.from([file, ...args].map(windowsArgument).join(' ')).toString('base64');
  return { file: helper.file, args: [...helper.args, 'kb', String(process.pid), ownStartTime(), root ? jobId(root) : '-', file, command] };
}
