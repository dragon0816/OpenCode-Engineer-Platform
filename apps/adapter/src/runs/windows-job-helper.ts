// The Job helper program: the native code behind every Windows Job operation (a command in the project folder, an
// interactive terminal, an external helper CLI, and the questions "which processes does this Job hold" and "end these").
//
// OEP used to start Windows PowerShell for each of those and let it compile the C# sources with Add-Type every time. On a
// company PC that took four to six seconds per start, and a command in the project folder needs two of them: one to run
// it and one to check that its Job is empty (field report on 1.0.43). The sources are now compiled once into a program
// that OEP keeps in its data folder and starts directly.
//
// - The program is kept under a name made from the SHA-256 of its sources, so another OEP version builds its own.
// - Its folder is given to the owner, SYSTEM and Administrators only, without inherited rules, before anything is written
//   to it. Whatever the data folder is, no other user can replace the program.
// - Next to the program is a record of its own SHA-256. The program is used only when its bytes match that record and
//   the record names the current sources. Anything else is removed and built again.
// - A program that cannot be built, verified or started is not used. The PowerShell wrappers then do the same work as
//   before, from the same sources.
import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { atRepo } from '../../../launcher/src/paths.ts';

const run = promisify(execFile);
/** Compiled in this order. The last one holds the entry point. */
const sources = ['scripts/phase0/windows-job.cs', 'scripts/windows/project-terminal-job.cs', 'scripts/windows/helper-process-job.cs'];
const program = 'oep-job-helper.exe';
const record = 'manifest.json';
/** What the program prints for `probe` (ProbeLine in helper-process-job.cs). */
const probeLine = 'OEP-JOB-HELPER 1';
/** A slow computer compiles for several seconds. The build runs once and nothing waits for longer than `readyWaitMs`. */
const buildTimeoutMs = 120_000;
const readyWaitMs = 20_000;

const digest = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex');
const isFile = (path: string) => statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
const systemRoot = (env: NodeJS.ProcessEnv) => env.SystemRoot || process.env.SystemRoot || 'C:\\Windows';

/** The name of a build: the format of this cache and every byte of the sources. */
export function jobHelperKey(read: (path: string) => Uint8Array = path => readFileSync(atRepo(path))) {
  const hash = createHash('sha256').update('oep-job-helper/1\0');
  for (const source of sources) hash.update(source + '\0').update(digest(read(source)) + '\0');
  return hash.digest('hex');
}

/**
 * The folder of a build. Short, because the compiler's temporary files below it must stay within the Windows path
 * limit; the record inside holds the whole key and is what is compared.
 */
const folderName = (key: string) => key.slice(0, 16);

/** The program in `folder`, if its record names this build and its bytes are the recorded ones. */
export function verifiedJobHelper(folder: string, key: string) {
  try {
    const stored = JSON.parse(readFileSync(join(folder, record), 'utf8')) as { key?: unknown; sha256?: unknown };
    const path = join(folder, program);
    if (stored.key === key && typeof stored.sha256 === 'string' && stored.sha256 === digest(readFileSync(path))) return path;
  } catch { /* Missing or unreadable: not verified. */ }
}

/** Gives the folder to the owner, SYSTEM and Administrators only. Inherited rules are removed. */
async function protect(folder: string, env: NodeJS.ProcessEnv) {
  const system = join(systemRoot(env), 'System32');
  const options = { windowsHide: true, timeout: 20_000, env: { SystemRoot: systemRoot(env) } } as const;
  const { stdout } = await run(join(system, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], options);
  const owner = /"(S-1-\d+(?:-\d+)+)"\s*$/.exec(stdout.trim())?.[1];
  if (!owner) throw new Error('owner');
  await run(join(system, 'icacls.exe'), [folder, '/inheritance:r', '/grant:r', `*${owner}:(OI)(CI)F`,
    '*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F'], options);
}

/** Compiles the sources into a new folder and moves that folder into place. The move publishes the build as a whole. */
async function build(root: string, key: string, env: NodeJS.ProcessEnv) {
  const name = folderName(key);
  const windows = systemRoot(env);
  const compiler = ['Framework64', 'Framework'].map(kind => join(windows, 'Microsoft.NET', kind, 'v4.0.30319', 'csc.exe')).find(isFile);
  if (!compiler) return;
  const staging = join(root, name + '.' + randomUUID().slice(0, 8) + '.tmp');
  mkdirSync(staging);
  try {
    const target = join(staging, program);
    const child = spawn(compiler, ['/nologo', '/optimize+', '/target:exe', '/main:HelperProcessJob', '/out:' + target,
      ...sources.map(source => atRepo(source))], {
      cwd: staging, env: { SystemRoot: windows, TEMP: staging, TMP: staging }, stdio: 'ignore', windowsHide: true,
      signal: AbortSignal.timeout(buildTimeoutMs),
    });
    const exit = await new Promise<number | null>(resolve => {
      child.once('error', () => resolve(null));
      child.once('close', resolve);
    });
    if (exit !== 0 || !isFile(target)) return;
    // The compiler leaves nothing else behind that is needed; only the program and its record are published.
    for (const name of readdirSync(staging)) if (name !== program) rmSync(join(staging, name), { recursive: true, force: true });
    writeFileSync(join(staging, record), JSON.stringify({ key, sha256: digest(readFileSync(target)) }), { flush: true });
    try { renameSync(staging, join(root, name)); }
    catch { /* Another OEP process published the same build first. */ }
  } finally {
    try { rmSync(staging, { recursive: true, force: true }); }
    catch { /* Removed at a later start. */ }
  }
}

async function starts(path: string, env: NodeJS.ProcessEnv) {
  try {
    const { stdout } = await run(path, ['probe'], { windowsHide: true, timeout: 20_000, maxBuffer: 4096, env: { SystemRoot: systemRoot(env) } });
    return stdout.trim() === probeLine;
  } catch { return false; }
}

/** Removes builds of other sources and what an interrupted build left. A program that is running stays until a later start. */
function prune(root: string, key: string) {
  for (const name of readdirSync(root)) {
    if (name === folderName(key)) continue;
    const path = join(root, name);
    const stale = !name.endsWith('.tmp') || Date.now() - (statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0) > 15 * 60_000;
    if (!stale) continue;
    try { rmSync(path, { recursive: true, force: true }); }
    catch { /* In use. */ }
  }
}

/**
 * Builds, or finds and verifies, the program for the current sources. Undefined says why it is not used, as one word for
 * the log: no path, name or message.
 */
export async function prepareJobHelper(data: string, env: NodeJS.ProcessEnv = process.env): Promise<{ path?: string; reason?: string }> {
  const key = jobHelperKey();
  const root = join(data, 'job-helper');
  mkdirSync(root, { recursive: true });
  try { await protect(root, env); }
  catch { return { reason: 'protect' }; }
  const folder = join(root, folderName(key));
  let path: string | undefined;
  // Twice: another OEP process may publish or replace the same build at the same moment.
  for (let attempt = 0; attempt < 2 && !path; attempt++) {
    path = verifiedJobHelper(folder, key);
    if (path) break;
    // What is there is not the recorded program for these sources: it is removed and built again.
    try { if (existsSync(folder)) rmSync(folder, { recursive: true, force: true }); }
    catch { /* In use by another process; the build below cannot replace it. */ }
    await build(root, key, env);
    path = verifiedJobHelper(folder, key);
  }
  if (!path) return { reason: 'build' };
  if (!await starts(path, env)) return { reason: 'start' };
  try { prune(root, key); }
  catch { /* Leftovers are harmless. */ }
  return { path };
}

let prepared: Promise<string | undefined> | undefined;
let settled: string | undefined;
let done = false;
let reported = false;

function unavailable(reason: string) {
  if (!reported) console.error('OEP job helper is not used: ' + reason + '. Windows PowerShell runs the Job operations instead.');
  reported = true;
  return undefined;
}

/**
 * The path of the verified program, or undefined when the PowerShell wrappers have to do the work: not on Windows,
 * switched off with OEP_JOB_HELPER=off, no data folder, or a build that failed. Prepared once per process. A caller
 * waits for a build that is still running, but not for longer than a build normally takes.
 */
export function jobHelper(env: NodeJS.ProcessEnv = process.env): Promise<string | undefined> {
  if (process.platform !== 'win32' || env.OEP_JOB_HELPER === 'off') return Promise.resolve(undefined);
  if (done) return Promise.resolve(settled);
  prepared ??= (async () => {
    const data = env.OEP_DATA_DIR || (env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'OEP'));
    if (!data || !isAbsolute(data)) return unavailable('data');
    const { path, reason } = await prepareJobHelper(data, env);
    return path ?? unavailable(reason ?? 'build');
  })().catch(() => unavailable('error')).then(path => {
    done = true;
    return settled = path;
  });
  return Promise.race([prepared, delay(readyWaitMs, undefined, { ref: false })]);
}

/**
 * The program could not be started although it was verified (removed or blocked since). This process stops using it,
 * so the next operation goes through PowerShell instead of failing the same way.
 */
export function jobHelperFailed() {
  settled = undefined;
  done = true;
  prepared = Promise.resolve(unavailable('start'));
}

/**
 * The program if it is ready now, without waiting. For a caller that must start its process in the same step, after
 * something earlier on its way has waited for `jobHelper()`.
 */
export const jobHelperNow = () => settled;

/** "-" stands for an argument that is not given (see the entry point in helper-process-job.cs). */
export const helperArgument = (value?: string) => value || '-';
