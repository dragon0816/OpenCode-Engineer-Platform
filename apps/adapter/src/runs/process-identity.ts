// Tells a process OEP started from an unrelated one that received the same PID later. OEP records the PID together
// with the creation time the operating system reports for that process. The system never changes that value while the
// process lives, and a later process with the same PID has another one, so the two are compared exactly: no clock of
// OEP's own and no tolerance is involved.
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** `created` is the token {@link processCreated} returned for the process when OEP started it. */
export type RecordedProcess = { pid: number; created?: string };
export type ProcessState = 'running' | 'gone' | 'unknown';
type Created = (pid: number) => Promise<string | undefined>;

const validPid = (pid: number) => Number.isSafeInteger(pid) && pid > 0;
const powershell = () => join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const powershellOptions = () => ({ windowsHide: true, timeout: 30_000, maxBuffer: 4096,
  env: { SystemRoot: process.env.SystemRoot || 'C:\\Windows', TEMP: process.env.TEMP, TMP: process.env.TMP } });

/**
 * The creation time the system reports for the process with this PID, as an opaque token that is only compared for
 * equality; undefined when there is no such process. Throws when it cannot be told.
 */
export async function processCreated(pid: number) {
  if (!validPid(pid)) throw new Error('Invalid process ID');
  if (process.platform === 'win32') {
    // A Windows file time: 100 ns steps, exactly as the kernel recorded it.
    const { stdout } = await run(powershell(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
      `$found = Get-Process -Id ${pid} -ErrorAction SilentlyContinue; if ($found) { $found.StartTime.ToFileTimeUtc() } else { 'none' }`],
    powershellOptions());
    const answer = stdout.trim();
    if (answer === 'none') return undefined;
    if (!/^\d{1,20}$/.test(answer)) throw new Error('Could not read the process creation time');
    return answer;
  }
  if (process.platform === 'linux') {
    // Field 22 of /proc/<pid>/stat: clock ticks between boot and creation. The command name (field 2) may contain spaces.
    let stat: string;
    try { stat = await readFile(`/proc/${pid}/stat`, 'utf8'); }
    catch (error) {
      if (['ENOENT', 'ESRCH'].includes((error as NodeJS.ErrnoException).code ?? '')) return undefined;
      throw error;
    }
    const ticks = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
    if (!/^\d+$/.test(ticks ?? '')) throw new Error('Could not read the process creation time');
    return ticks;
  }
  try {
    const { stdout } = await run('ps', ['-o', 'lstart=', '-p', String(pid)], { timeout: 20_000, maxBuffer: 4096, env: { LC_ALL: 'C', PATH: process.env.PATH } });
    const created = stdout.trim();
    if (!created) throw new Error('Could not read the process creation time');
    return created;
  } catch (error) {
    // `ps -p` exits 1 without output when there is no such process.
    if ((error as { code?: unknown }).code === 1 && !(error as { stdout?: string }).stdout?.trim()) return undefined;
    throw error;
  }
}

/**
 * `gone`: no such process, or the PID now belongs to another process. `unknown`: the PID answers but cannot be told apart
 * (no recorded creation time, or the system could not be asked).
 */
export async function recordedProcess({ pid, created }: RecordedProcess, read: Created = processCreated): Promise<ProcessState> {
  let actual: string | undefined;
  try { actual = await read(pid); }
  catch { return 'unknown'; }
  if (actual === undefined) return 'gone';
  if (created === undefined) return 'unknown';
  return actual === created ? 'running' : 'gone';
}

/**
 * Windows: identifies the process with this PID and, with `stop`, ends it, all through one process handle. The handle
 * is opened first. While it is open Windows cannot give the PID to another process, so the creation time read next and
 * the termination after it act on the process that was identified, never on one that took the PID in between. Only
 * built-in cmdlets and property reads are used; those also work where PowerShell runs in Constrained Language Mode.
 * `unknown`: a process answers on the PID but its handle could not be opened, so it was left alone.
 */
export async function windowsProcess(pid: number, created: string, stop: boolean): Promise<ProcessState> {
  if (!validPid(pid) || !/^\d{1,20}$/.test(created)) throw new Error('Invalid process identity');
  const script = [
    `$found = Get-Process -Id ${pid} -ErrorAction SilentlyContinue`,
    `if (-not $found) { 'gone'; exit 0 }`,
    `$handle = $null`,
    `try { $handle = $found.Handle } catch { }`,
    `if (-not $handle) { if (Get-Process -Id ${pid} -ErrorAction SilentlyContinue) { 'unknown' } else { 'gone' }; exit 0 }`,
    `if ($found.StartTime.ToFileTimeUtc() -ne ${created}) { 'gone'; exit 0 }`,
    ...(stop ? [
      `Stop-Process -InputObject $found -Force -ErrorAction SilentlyContinue`,
      `$null = Wait-Process -InputObject $found -Timeout 10 -ErrorAction SilentlyContinue`,
    ] : []),
    `if ($found.HasExited) { 'gone' } else { 'running' }`,
  ].join('; ');
  const { stdout } = await run(powershell(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], powershellOptions());
  const answer = stdout.trim();
  if (answer !== 'gone' && answer !== 'running' && answer !== 'unknown') throw new Error('Could not verify the process');
  return answer;
}

/**
 * Ends the recorded process only when it is verifiably the same one, and reports what is known afterwards. Windows
 * verifies and ends it through one handle. Elsewhere a process cannot be held between the check and the signal, so it
 * is never signalled by PID: the caller hears `running` and reports the process as still there. A PID without a
 * recorded creation time is never signalled on any system.
 */
export async function endRecordedProcess(recorded: RecordedProcess, read: Created = processCreated): Promise<ProcessState> {
  if (recorded.created === undefined || process.platform !== 'win32' || !/^\d{1,20}$/.test(recorded.created)) return recordedProcess(recorded, read);
  try { return await windowsProcess(recorded.pid, recorded.created, true); }
  catch { return 'unknown'; }
}
