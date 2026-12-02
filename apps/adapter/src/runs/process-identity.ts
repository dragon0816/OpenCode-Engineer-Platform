// Tells a process OEP started from an unrelated one that received the same PID later. OEP records the PID together
// with the time it started the process; a process that reuses the PID can only have started after that.
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const run = promisify(execFile);
// `ps` reports whole seconds; the recorded time is taken just after the process was created.
const toleranceMs = 2_000;

export type RecordedProcess = { pid: number; startedAt?: number };
type StartedAt = (pid: number) => Promise<number | undefined>;

/** When the process with this PID started (ms since the epoch); undefined when there is none. Throws when it cannot be told. */
export async function processStartedAt(pid: number) {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('Invalid process ID');
  if (process.platform === 'win32') {
    const system = process.env.SystemRoot || 'C:\\Windows';
    const { stdout } = await run(join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
        `$found = Get-Process -Id ${pid} -ErrorAction SilentlyContinue; if ($found) { $found.StartTime.ToFileTimeUtc() } else { 'none' }`],
      { windowsHide: true, timeout: 20_000, maxBuffer: 4096, env: { SystemRoot: system } });
    const answer = stdout.trim();
    if (answer === 'none') return undefined;
    if (!/^\d{1,20}$/.test(answer)) throw new Error('Could not read the process start time');
    // A Windows file time counts 100 ns steps from 1601-01-01.
    return Number(BigInt(answer) / 10_000n - 11_644_473_600_000n);
  }
  try {
    const { stdout } = await run('ps', ['-o', 'lstart=', '-p', String(pid)], { timeout: 20_000, maxBuffer: 4096, env: { LC_ALL: 'C', PATH: process.env.PATH } });
    const started = Date.parse(stdout.trim());
    if (Number.isNaN(started)) throw new Error('Could not read the process start time');
    return started;
  } catch (error) {
    // `ps -p` exits 1 without output when there is no such process.
    if ((error as { code?: unknown }).code === 1 && !(error as { stdout?: string }).stdout?.trim()) return undefined;
    throw error;
  }
}

/**
 * `gone`: no such process, or the PID now belongs to a process that started later. `unknown`: the PID answers but
 * cannot be told apart (no recorded start time, or the system could not be asked).
 */
export async function recordedProcess({ pid, startedAt }: RecordedProcess, started: StartedAt = processStartedAt) {
  let actual: number | undefined;
  try { actual = await started(pid); }
  catch { return 'unknown' as const; }
  if (actual === undefined) return 'gone' as const;
  if (startedAt === undefined) return 'unknown' as const;
  return actual <= startedAt + toleranceMs ? 'running' as const : 'gone' as const;
}

const answers = (pid: number) => {
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code !== 'ESRCH'; }
};

/** Ends the recorded process when it is verifiably the same one. A PID that cannot be identified is never signalled. */
export async function endRecordedProcess(recorded: RecordedProcess, started: StartedAt = processStartedAt) {
  const state = await recordedProcess(recorded, started);
  if (state !== 'running') return state;
  try { process.kill(recorded.pid, 'SIGKILL'); }
  catch { /* It ended meanwhile, or it cannot be ended; the loop below finds out which. */ }
  for (const deadline = Date.now() + 5_000; answers(recorded.pid) && Date.now() < deadline;) await delay(50);
  return answers(recorded.pid) ? 'running' as const : 'gone' as const;
}
