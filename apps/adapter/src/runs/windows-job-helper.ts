// The Job helper: the native code behind every Windows Job operation (a command in the project folder, an interactive
// terminal, an external helper CLI, and the questions "which processes does this Job hold" and "end these").
//
// It is a Python script (scripts/windows/oep_job.py) that calls the Windows system library through ctypes, started on
// the Python OEP already carries. OEP ships and builds no program or library of its own for this:
// - Until 1.0.43 Windows PowerShell compiled C# with Add-Type for every operation, which took seconds per command.
// - 1.0.43 to 1.0.45 compiled or shipped a program, oep-job-helper.exe. Company antivirus quarantined that unsigned
//   file during setup and in the installed folder, and an upgrade then stopped on a missing file.
// The script is part of the installed release like every other source file, so there is no cache folder to protect and
// no build to verify. One start costs about 0.05 s on the development machine.
import { execFile } from 'node:child_process';
import { lstatSync, rmSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { isWindowsSecurityBlock, securityBlockReason } from '../../../../packages/contracts/src/windows-security-block.ts';
import { pythonHelper } from '../../../launcher/src/paths.ts';

const run = promisify(execFile);
/** What the helper prints for `probe` (PROBE_LINE in oep_job.py). */
const probeLine = 'OEP-JOB-HELPER 1';

/** The program to start and the arguments that come before the helper's own. */
export type JobHelper = { file: string; args: string[] };

let reported = false;
let checked: Promise<boolean> | undefined;
let status: 'ready' | 'unavailable' | 'unknown' = 'unknown';

export const jobHelperStatus = () => status;

/** The Job helper, or undefined where there are no Windows Jobs. Nothing is prepared, so this never waits. */
export const jobHelperNow = (): JobHelper | undefined => process.platform === 'win32' ? pythonHelper('oep_job.py') : undefined;

/** Kept asynchronous for its callers, which used to wait here for a program to be built and verified. */
export const jobHelper = (): Promise<JobHelper | undefined> => Promise.resolve(jobHelperNow());

/**
 * The helper could not be started or did not answer. One line goes to the log, without a path: the reason tells an
 * antivirus or policy block from any other failure. There is no other way to run a Job operation, so nothing is
 * switched off: the next operation tries again.
 */
export function jobHelperFailed(reason = 'start') {
  status = 'unavailable';
  if (!reported) console.error('OEP job helper did not answer: ' + reason + '.');
  reported = true;
}

/**
 * Starts the helper once and reads its answer, so a Python that cannot start here (blocked, removed or broken) is in
 * the log at the start of OEP and not only when the first command fails. True when it answered.
 */
export function checkJobHelper() {
  const helper = jobHelperNow();
  if (!helper) return Promise.resolve(true);
  return checked ??= run(helper.file, [...helper.args, 'probe'], { windowsHide: true, timeout: 30_000, maxBuffer: 4096 })
    .then(({ stdout }) => {
      if (stdout.trim() === probeLine) {
        status = 'ready';
        return true;
      }
      jobHelperFailed('probe');
      return false;
    }, (error: NodeJS.ErrnoException) => {
      jobHelperFailed(isWindowsSecurityBlock(error.message, error.errno) ? securityBlockReason : 'start');
      return false;
    });
}

/**
 * OEP 1.0.43 to 1.0.45 kept a compiled program in `<data folder>\job-helper`. It is unsigned, so antivirus goes on
 * finding it there, and nothing uses it any more: the folder is removed. Only a plain directory of exactly that name is
 * removed. A link in its place and the `job-helper.rejected-*` folders an earlier version set aside are left alone:
 * they may hold, or point to, something that is not OEP's. An older OEP that is started again builds its own cache.
 */
export function removeLegacyJobHelper(env: NodeJS.ProcessEnv = process.env) {
  const data = env.OEP_DATA_DIR || (env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'OEP'));
  if (process.platform !== 'win32' || !data || !isAbsolute(data)) return;
  const folder = join(data, 'job-helper');
  try {
    const entry = lstatSync(folder, { throwIfNoEntry: false });
    if (entry?.isDirectory() && !entry.isSymbolicLink()) rmSync(folder, { recursive: true, force: true });
  } catch { /* Held open or not removable: it is only a leftover, and the next start tries again. */ }
}

/** "-" stands for an argument that is not given (see `given` in oep_job.py). */
export const helperArgument = (value?: string) => value || '-';
