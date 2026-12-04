// The Job helper program: the native code behind every Windows Job operation (a command in the project folder, an
// interactive terminal, an external helper CLI, and the questions "which processes does this Job hold" and "end these").
//
// OEP used to start Windows PowerShell for each of those and let it compile the C# sources with Add-Type every time. On a
// company PC that took four to six seconds per start, and a command in the project folder needs two of them: one to run
// it and one to check that its Job is empty (field report on 1.0.43). The sources are now compiled once into a program
// that OEP keeps in its data folder and starts directly.
//
// - The program is kept under a name made from the SHA-256 of its sources, so another OEP version builds its own.
// - Its folder is private, and that is checked, not assumed. At every start the folder's owner and rules are set (the
//   owner, SYSTEM and Administrators with full control, nothing inherited, nothing else), and then the folder, every
//   entry below it and the program are read back: each must be owned by the current user or Administrators, hold
//   exactly those three rules and be no link. A folder that fails this (it existed before with other rules, another
//   owner, or as a junction) is moved aside under a new name, never deleted, and a new folder is made and checked.
// - Next to the program is a record of its own SHA-256. The program is used only when its bytes match that record and
//   the record names the current sources. Anything else is removed and built again. The record says nothing about who
//   wrote the files; the check of the folder above does. The bytes are compared again before every start.
// - A program that cannot be built, verified or started is not used. The PowerShell wrappers then do the same work as
//   before, from the same sources.
import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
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

/** A plain directory: it exists and is no junction or other link (lstat does not follow one). */
function plainDirectory(path: string) {
  const entry = lstatSync(path, { throwIfNoEntry: false });
  return Boolean(entry && entry.isDirectory() && !entry.isSymbolicLink());
}

/**
 * The program in `folder`, if the folder is a plain directory, its record names this build and the program's bytes are
 * the recorded ones. Returns the path and the SHA-256 that was compared.
 */
function verifiedBuild(folder: string, key: string) {
  try {
    if (!plainDirectory(folder)) return;
    const stored = JSON.parse(readFileSync(join(folder, record), 'utf8')) as { key?: unknown; sha256?: unknown };
    const path = join(folder, program);
    if (!lstatSync(path).isFile()) return;
    if (stored.key === key && typeof stored.sha256 === 'string' && stored.sha256 === digest(readFileSync(path))) {
      return { path, sha256: stored.sha256 };
    }
  } catch { /* Missing or unreadable: not verified. */ }
}

export const verifiedJobHelper = (folder: string, key: string) => verifiedBuild(folder, key)?.path;

/**
 * Makes the cache folder private and reads back that it is. Windows PowerShell with its own cmdlets and .NET classes,
 * no compiled code; one start per start of OEP, in the background.
 * - The folder's owner becomes the current user and its rules are replaced as a whole: the current user, SYSTEM and
 *   Administrators with full control for the folder and everything in it, nothing inherited from above. (`icacls
 *   /grant:r` only replaced the rules of those three, so a rule for another account that was already there stayed.)
 * - Then the folder and every entry below it are read: the owner must be the current user or Administrators, the rules
 *   exactly those three, all "allow" and "full control", and no entry may be a link (a link is not followed).
 * The script prints how many entries failed. An entry that disappears while it is read (another OEP's build in
 * progress) is not a failure. The script holds no double quote, so it passes as one argument unchanged.
 */
const protectScript = [
  "$ErrorActionPreference = 'Stop'",
  '$root = $env:OEP_JOB_HELPER_ROOT',
  '$sid = [Security.Principal.SecurityIdentifier]',
  '$me = [Security.Principal.WindowsIdentity]::GetCurrent().User',
  "$wanted = @($me.Value, 'S-1-5-18', 'S-1-5-32-544') | Sort-Object -Unique",
  "$owners = @($me.Value, 'S-1-5-32-544')",
  '$full = [Security.AccessControl.FileSystemRights]::FullControl',
  '$rules = New-Object Security.AccessControl.DirectorySecurity',
  '$rules.SetAccessRuleProtection($true, $false)',
  '$rules.SetOwner($me)',
  'foreach ($name in $wanted) {',
  "  $rules.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule((New-Object Security.Principal.SecurityIdentifier $name), $full, 'ContainerInherit,ObjectInherit', 'None', 'Allow')))",
  '}',
  // A folder that cannot be changed (another owner, no right to write its rules) fails the reading below.
  'try { [IO.Directory]::SetAccessControl($root, $rules) } catch { }',
  '$bad = 0',
  '$queue = New-Object Collections.Queue',
  '$queue.Enqueue((Get-Item -LiteralPath $root -Force))',
  'while ($queue.Count) {',
  '  $item = $queue.Dequeue()',
  '  $tries = 0',
  // A file that a compiler of another OEP process holds open for a moment is read again before it counts as failed.
  '  while ($true) {',
  '    try {',
  '      if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { $bad++; break }',
  '      $security = Get-Acl -LiteralPath $item.FullName',
  '      $found = @($security.GetAccessRules($true, $true, $sid))',
  '      $names = @($found | ForEach-Object { $_.IdentityReference.Value } | Sort-Object -Unique)',
  "      $other = @($found | Where-Object { $_.AccessControlType -ne 'Allow' -or $_.FileSystemRights -ne $full })",
  "      if ($owners -notcontains $security.GetOwner($sid).Value -or $other.Count -or ($names -join ' ') -ne ($wanted -join ' ')) { $bad++ }",
  '      elseif ($item.PSIsContainer) { foreach ($child in Get-ChildItem -LiteralPath $item.FullName -Force) { $queue.Enqueue($child) } }',
  '      break',
  '    } catch {',
  '      if (-not (Test-Path -LiteralPath $item.FullName)) { break }',
  '      if (++$tries -ge 8) { $bad++; break }',
  '      Start-Sleep -Milliseconds 250',
  '    }',
  '  }',
  '}',
  "[Console]::Out.Write('OEP-JOB-HELPER-ACL ' + $bad)",
].join('\n');

/**
 * What the check of a cache folder found (see protectScript).
 * - `private`: a plain directory that is private now, with everything in it.
 * - `exposed`: the check ran and found an entry with another owner, another rule or a link, or the folder is a link.
 * - `unknown`: the check itself could not run or did not finish (PowerShell failed to start, was ended, or printed
 *   something else). That says nothing about the folder, so nothing is done to it.
 */
type Privacy = 'private' | 'exposed' | 'unknown';

async function protect(folder: string, env: NodeJS.ProcessEnv): Promise<Privacy> {
  const entry = lstatSync(folder, { throwIfNoEntry: false });
  if (!entry) return 'unknown';
  if (!entry.isDirectory() || entry.isSymbolicLink()) return 'exposed';
  const windows = systemRoot(env);
  try {
    const { stdout } = await run(join(windows, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', protectScript],
      { windowsHide: true, timeout: 60_000, maxBuffer: 4096, env: { SystemRoot: windows, TEMP: env.TEMP, TMP: env.TMP, OEP_JOB_HELPER_ROOT: folder } });
    const failed = /^OEP-JOB-HELPER-ACL (\d+)$/.exec(stdout.trim())?.[1];
    return failed === undefined ? 'unknown' : failed === '0' ? 'private' : 'exposed';
  } catch { return 'unknown'; }
}

/**
 * Moves a cache folder that failed the check out of the way, under a new name next to it. Nothing in it is read, run
 * or deleted: it may belong to someone else, and a junction is renamed as the link it is, so its target is untouched.
 */
function setAside(folder: string) {
  renameSync(folder, join(dirname(folder), 'job-helper.rejected-' + randomUUID().slice(0, 8)));
  console.error('OEP job helper: a cache folder that was not private was set aside as job-helper.rejected-* in the data folder.');
}

/**
 * A private, plain cache folder at `root`. A folder that is there and was found exposed is set aside and a new one is
 * made. Setting a folder aside takes it away from every OEP process that uses it at that moment, so it is done only on
 * a finding, never because the check could not run, and only when a second check a moment later finds the same (a
 * file that another process had open for a moment reads as a failure once). False when the folder cannot be shown to
 * be private; the program is then not used.
 */
async function privateFolder(root: string, env: NodeJS.ProcessEnv) {
  if (lstatSync(root, { throwIfNoEntry: false })) {
    let found = await protect(root, env);
    if (found === 'exposed' && plainDirectory(root)) {
      await delay(500, undefined, { ref: false });
      found = await protect(root, env);
    }
    if (found !== 'exposed') return found === 'private';
    setAside(root);
  }
  mkdirSync(root, { recursive: true });
  return await protect(root, env) === 'private';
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

/**
 * Removes builds of other sources and what an interrupted build left. A program that is running stays until a later
 * start. Only entries of the checked folder are removed, and a link among them is removed as a link.
 */
function prune(root: string, key: string) {
  for (const name of readdirSync(root)) {
    if (name === folderName(key)) continue;
    const path = join(root, name);
    const stale = !name.endsWith('.tmp') || Date.now() - (lstatSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0) > 15 * 60_000;
    if (!stale) continue;
    try { rmSync(path, { recursive: true, force: true }); }
    catch { /* In use. */ }
  }
}

type Prepared = { path?: string; sha256?: string; reason?: string };

/**
 * Builds, or finds and verifies, the program for the current sources. Without a path, `reason` says why it is not
 * used, as one word for the log: no path, name or message.
 */
export async function prepareJobHelper(data: string, env: NodeJS.ProcessEnv = process.env): Promise<Prepared> {
  const key = jobHelperKey();
  const root = join(data, 'job-helper');
  mkdirSync(data, { recursive: true });
  let secured = false;
  try { secured = await privateFolder(root, env); }
  catch { /* It could be neither made private nor set aside. */ }
  if (!secured) return { reason: 'protect' };
  const folder = join(root, folderName(key));
  let found: ReturnType<typeof verifiedBuild>;
  // Twice: another OEP process may publish or replace the same build at the same moment.
  for (let attempt = 0; attempt < 2 && !found; attempt++) {
    found = verifiedBuild(folder, key);
    if (found) break;
    // What is there is not the recorded program for these sources: it is removed and built again.
    try { if (lstatSync(folder, { throwIfNoEntry: false })) rmSync(folder, { recursive: true, force: true }); }
    catch { /* In use by another process; the build below cannot replace it. */ }
    await build(root, key, env);
    found = verifiedBuild(folder, key);
  }
  if (!found) return { reason: 'build' };
  if (!await starts(found.path, env)) return { reason: 'start' };
  try { prune(root, key); }
  catch { /* Leftovers are harmless. */ }
  return found;
}

/**
 * What one process knows about the program: prepared once, in the background.
 * - A caller waits for a preparation that is still running, but only the first time and not for longer than a build
 *   normally takes. When that wait ran out (a compiler that hangs behind antivirus), every later caller gets "not
 *   available" at once and uses PowerShell, until the preparation has settled. Each Job operation used to wait the
 *   full time again.
 * - A preparation that failed is not tried again in this process: the next start of OEP tries again.
 * - The program's bytes are compared with the verified SHA-256 before every start. The program is started by its path,
 *   so a file that was replaced or damaged since must not run. A few kilobytes are read; that costs a fraction of a
 *   millisecond.
 */
export function helperState(prepare: () => Promise<Prepared>, waitMs = readyWaitMs, log: (line: string) => void = line => console.error(line)) {
  let prepared: Promise<string | undefined> | undefined;
  let settled: { path: string; sha256: string } | undefined;
  let done = false;
  let waitedOut = false;
  let reported = false;

  const unavailable = (reason: string) => {
    if (!reported) log('OEP job helper is not used: ' + reason + '. Windows PowerShell runs the Job operations instead.');
    reported = true;
    return undefined;
  };
  const failed = (reason = 'start') => {
    settled = undefined;
    done = true;
    prepared = Promise.resolve(unavailable(reason));
  };
  const current = () => {
    if (!settled) return;
    try { if (digest(readFileSync(settled.path)) === settled.sha256) return settled.path; }
    catch { /* Removed since. */ }
    failed('changed');
  };
  const get = (): Promise<string | undefined> => {
    if (done) return Promise.resolve(current());
    prepared ??= prepare().then(({ path, sha256, reason }) => {
      // `failed` may have settled this state meanwhile; then its word stands.
      if (done) return current();
      done = true;
      if (!path || !sha256) return unavailable(reason ?? 'build');
      settled = { path, sha256 };
      return path;
    }, () => {
      if (done) return current();
      done = true;
      return unavailable('error');
    });
    if (waitedOut) return Promise.resolve(undefined);
    return Promise.race([prepared, delay(waitMs, undefined, { ref: false }).then(() => {
      if (!done) waitedOut = true;
      return undefined;
    })]);
  };
  const status = () => settled ? 'ready' as const : done || waitedOut ? 'fallback' as const : 'unknown' as const;
  return { get, now: current, failed, status };
}

let state: ReturnType<typeof helperState> | undefined;

/**
 * The path of the verified program, or undefined when the PowerShell wrappers have to do the work: not on Windows,
 * switched off with OEP_JOB_HELPER=off, no data folder, a preparation that failed, or one that is taking too long
 * (see helperState).
 */
export function jobHelper(env: NodeJS.ProcessEnv = process.env): Promise<string | undefined> {
  if (process.platform !== 'win32' || env.OEP_JOB_HELPER === 'off') return Promise.resolve(undefined);
  state ??= helperState(async () => {
    const data = env.OEP_DATA_DIR || (env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'OEP'));
    if (!data || !isAbsolute(data)) return { reason: 'data' };
    return prepareJobHelper(data, env);
  });
  return state.get();
}

/**
 * The program could not be started although it was verified (removed, blocked or changed since). This process stops
 * using it, so the next operation goes through PowerShell instead of failing the same way.
 */
export function jobHelperFailed(reason = 'start') {
  state?.failed(reason);
}

/**
 * The program if it is ready now, without waiting. For a caller that must start its process in the same step, after
 * something earlier on its way has waited for `jobHelper()`.
 */
export const jobHelperNow = () => state?.now();
export const jobHelperStatus = () => state?.status() ?? 'unknown';

/** "-" stands for an argument that is not given (see the entry point in helper-process-job.cs). */
export const helperArgument = (value?: string) => value || '-';
