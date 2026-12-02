import { execFile, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { atRepo } from '../../../launcher/src/paths.ts';
import type { ProjectLocks } from './turn-routing.ts';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const kinds = ['helper', 'terminal', 'command'] as const;
const terminalScript = atRepo('scripts/windows/project-terminal.ps1');
const run = promisify(execFile);

type Writer = { kind: typeof kinds[number]; project: string; session?: string };
type Reservation = Writer & { id: string; folder: string; owner: string };
export type ProjectWriterBlocker = { kind: Writer['kind']; project: string; jobId: string; session?: string };
export type WriterJob = {
  id: string; permit: string; stop(): Promise<boolean>;
  /** Names the wrapper process that owns the Job, so Stop can end it when Windows cannot be asked about the Job. */
  wrapper(child: ChildProcess): void;
};
/** Counts the Job's processes, ending them first when `stop` is set. Throws when Windows cannot be asked. */
type ObserveJob = (id: string, stop: boolean) => Promise<number>;
/** Whether the process with this PID and start time is gone, ending its tree first when `stop` is set. */
type WrapperGone = (pid: number, started: string, stop: boolean) => Promise<boolean>;
type Entry = {
  record: Reservation; live?: AbortController; checking?: Promise<boolean>; stopping?: Promise<boolean>;
  /** Set for a writer this adapter started; restored reservations have no process handle. */
  owned?: boolean; wrapper?: ChildProcess;
};

const powershell = () => join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const powershellEnv = () => ({ SystemRoot: process.env.SystemRoot || 'C:\\Windows', TEMP: process.env.TEMP, TMP: process.env.TMP });

async function windowsMembers(id: string, stop: boolean) {
  const { stdout } = await run(powershell(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', terminalScript, '-JobId', id, ...(stop ? ['-Terminate'] : [])], {
    windowsHide: true, timeout: 20_000, maxBuffer: 4096, env: powershellEnv(),
  });
  if (!/^\d+$/.test(stdout.trim())) throw new Error('Could not verify project writer membership');
  return Number(stdout.trim());
}

/**
 * The fallback for a machine where the Job observer cannot run (it compiles native code with Add-Type). It uses only
 * built-in cmdlets, which also work where PowerShell is restricted to Constrained Language Mode. The start time tells the
 * wrapper from an unrelated process that received its PID later. Ending the wrapper ends its tree: everything it started
 * is in its kill-on-close Job, and the wrapper holds that Job's only handle.
 */
export async function windowsWrapperGone(pid: number, started: string, stop: boolean) {
  if (!Number.isSafeInteger(pid) || pid <= 0 || !/^\d{1,20}$/.test(started)) throw new Error('Invalid wrapper identity');
  const present = `$wrapper = Get-Process -Id ${pid} -ErrorAction SilentlyContinue; ` +
    `if (-not $wrapper -or $wrapper.StartTime.ToFileTimeUtc() -ne ${started}) { 'gone'; exit 0 }`;
  const script = [
    present,
    ...(stop ? [
      `Stop-Process -Id ${pid} -Force -ErrorAction SilentlyContinue`,
      `Wait-Process -Id ${pid} -Timeout 10 -ErrorAction SilentlyContinue`,
      present,
    ] : []),
    `'alive'`,
  ].join('; ');
  const { stdout } = await run(powershell(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
    windowsHide: true, timeout: 30_000, maxBuffer: 4096, env: powershellEnv(),
  });
  const answer = stdout.trim();
  if (answer !== 'gone' && answer !== 'alive') throw new Error('Could not verify the project writer wrapper');
  return answer === 'gone';
}

const running = (child: ChildProcess) => child.exitCode === null && child.signalCode === null;

/** Ends a process this adapter started. Its handle identifies it, so a reused PID cannot be hit. */
async function endProcess(child: ChildProcess) {
  if (!running(child)) return;
  const exited = once(child, 'exit').catch(() => {});
  child.kill();
  await Promise.race([exited, delay(10_000, undefined, { ref: false })]);
}

export const writerJobArgs = (job?: WriterJob) => job ? ['-WriterJob', job.id, '-LaunchPermit', job.permit] : [];

/**
 * A persisted Job retains the folder after the in-memory reservation or the process wrapper goes away.
 *
 * Evidence that a reservation can be released, strongest first:
 * 1. The launch permit was never consumed. The wrapper consumes it (an atomic rename) under the launch gate before it
 *    starts anything, and the adapter revokes it the same way, so whichever rename comes first decides. A revoked permit
 *    proves nothing was launched and nothing can be.
 * 2. Windows reports that the named Job has no processes (the observer).
 * 3. The observer cannot run (Add-Type or csc blocked, TEMP unwritable, antivirus). The wrapper holds the only handle of
 *    a kill-on-close Job, so the Job ends with the wrapper: a wrapper this adapter started is known by its process handle,
 *    a wrapper from before a restart by the PID and start time it wrote when it consumed the permit.
 * An explicit Stop always ends with the folder free unless Windows itself reports live processes in the Job.
 */
export class ProjectWriterJobs {
  private readonly entries = new Map<string, Entry>();
  private readonly root: string;
  private readonly timer?: NodeJS.Timeout;
  private readonly locks: ProjectLocks;
  private readonly members?: ObserveJob;
  private readonly wrapperGone: WrapperGone;

  constructor(root: string, locks: ProjectLocks,
    members: ObserveJob | undefined = process.platform === 'win32' ? windowsMembers : undefined,
    wrapperGone: WrapperGone = windowsWrapperGone) {
    this.root = join(root, 'project-writer-jobs');
    this.locks = locks;
    this.members = members;
    this.wrapperGone = wrapperGone;
    if (!members) return;
    for (const file of existsSync(this.root) ? readdirSync(this.root) : []) {
      const id = file.slice(0, -5);
      if (!file.endsWith('.json') || !uuid.test(id)) continue;
      const record = JSON.parse(readFileSync(this.file(id), 'utf8')) as Reservation;
      if (record.id !== id || typeof record.folder !== 'string' || typeof record.project !== 'string' ||
          typeof record.owner !== 'string' || !kinds.includes(record.kind)) throw new Error('Invalid project writer reservation');
      // An unconsumed permit: that wrapper never launched anything, and now it cannot.
      if (this.revoke(id)) this.forget(id);
      else this.reserve(record);
    }
    this.timer = setInterval(() => {
      for (const entry of this.entries.values()) {
        if (!entry.live && !entry.checking) void this.check(entry, false).catch(() => {});
      }
    }, 1000);
    this.timer.unref();
  }

  private file(id: string) { return join(this.root, id + '.json'); }
  private permit(id: string) { return join(this.root, id + '.permit'); }
  /** The consumed permit. The wrapper writes its PID and start time (a Windows file time) into it. */
  private launch(id: string) { return join(this.root, id + '.launch'); }
  private lock(id: string) { return 'writer:' + id; }

  private reserve(record: Reservation, live?: AbortController) {
    const entry: Entry = { record, live, owned: Boolean(live) };
    this.entries.set(record.id, entry);
    this.locks.recover(record.folder, this.lock(record.id));
    return entry;
  }

  /**
   * Takes the launch permit away. True when it was still there: its wrapper launched nothing and never will. False when
   * the wrapper consumed it. Undefined when the file could not be moved (for example while antivirus holds it): the
   * permit may still be usable.
   */
  private revoke(id: string) {
    const revoked = this.permit(id) + '.revoked';
    try { renameSync(this.permit(id), revoked); }
    catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT' ? false : undefined; }
    this.remove(revoked);
    return true;
  }

  private remove(path: string) {
    try { rmSync(path, { force: true }); }
    catch { /* A leftover file is harmless: only a reservation record restores a reservation, and that is removed first. */ }
  }

  private forget(id: string) {
    rmSync(this.file(id), { force: true });
    for (const path of [this.permit(id), this.launch(id)]) this.remove(path);
  }

  has(id: string) { return this.entries.has(id); }

  blocker(owner: string) {
    const writer = (owner.startsWith('writer:') ? this.entries.get(owner.slice('writer:'.length))?.record : undefined) ??
      [...this.entries.values()].find(entry => entry.record.owner === owner)?.record;
    if (writer) return { kind: writer.kind, project: writer.project, jobId: writer.id, session: writer.session } satisfies ProjectWriterBlocker;
  }

  async run<T>(folder: string, owner: string, writer: Writer, signal: AbortSignal,
    operation: (job: WriterJob | undefined, active: AbortSignal) => T | Promise<T>) {
    signal.throwIfAborted();
    if (this.locks.holder(folder) !== owner) throw new Error('Project writer has no folder reservation');
    if (!this.members) return operation(undefined, signal);
    const id = randomUUID();
    const record: Reservation = { ...writer, id, folder, owner };
    const pending = this.file(id) + '.tmp';
    mkdirSync(this.root, { recursive: true });
    writeFileSync(pending, JSON.stringify(record), { flag: 'wx', flush: true });
    renameSync(pending, this.file(id));
    const controller = new AbortController();
    const entry: Entry = this.reserve(record, controller);
    const stop = () => { void this.stop(id).catch(() => {}); };
    signal.addEventListener('abort', stop, { once: true });
    try {
      writeFileSync(this.permit(id), '', { flag: 'wx', flush: true });
      signal.throwIfAborted();
      return await operation({ id, permit: this.permit(id), stop: () => this.stop(id), wrapper: child => { entry.wrapper = child; } },
        AbortSignal.any([signal, controller.signal]));
    } finally {
      signal.removeEventListener('abort', stop);
      entry.live = undefined;
      await this.check(entry, false).catch(() => false);
    }
  }

  stop(id: string, project?: string): Promise<boolean> {
    const entry = this.entries.get(id);
    if (!entry) return Promise.resolve(true);
    if (project !== undefined && project !== entry.record.project) return Promise.resolve(false);
    if (entry.stopping) return entry.stopping;
    // Last resort: a wrapper that is still there after its Job was dealt with (for example one that hangs before it
    // creates the Job) must not keep its turn or terminal waiting.
    entry.stopping = this.check(entry, true).finally(async () => {
      entry.stopping = undefined;
      if (entry.wrapper) await endProcess(entry.wrapper);
    });
    entry.live?.abort();
    return entry.stopping;
  }

  async stopProject(project: string) {
    const stopped = await Promise.all([...this.entries.values()].filter(({ record }) => record.project === project)
      .map(({ record }) => this.stop(record.id)));
    return stopped.every(Boolean);
  }

  private check(entry: Entry, stop: boolean) {
    const { id } = entry.record;
    const next = (entry.checking ?? Promise.resolve()).catch(() => {}).then(async () => {
      if (!this.entries.has(id)) return true;
      if (!await this.free(entry, stop)) return false;
      this.forget(id);
      this.entries.delete(id);
      this.locks.release(this.lock(id));
      return true;
    }).finally(() => { if (entry.checking === next) entry.checking = undefined; });
    entry.checking = next;
    return next;
  }

  private async free(entry: Entry, stop: boolean) {
    const { id } = entry.record;
    const revoked = this.revoke(id);
    if (revoked) return true;
    // A permit that could not be taken away can still start a writer, so only the owner's Stop goes on without it.
    if (revoked === undefined && !stop) return false;
    let members: number;
    try { members = await this.members!(id, stop); }
    catch { return this.freeWithoutObserver(entry, stop); }
    return members === 0;
  }

  /** Windows cannot be asked about the Job: go by its wrapper, whose exit closes the Job and ends what it started. */
  private async freeWithoutObserver(entry: Entry, stop: boolean) {
    if (entry.owned) {
      const child = entry.wrapper;
      if (child && running(child)) {
        if (!stop) return false;
        await endProcess(child);
      }
      // Without a wrapper process nothing holds the Job. A wrapper that would not end is the owner's to override.
      return true;
    }
    const identity = /^(\d{1,10}) (\d{1,20})$/.exec(this.launchIdentity(entry.record.id));
    try {
      if (identity) return await this.wrapperGone(Number(identity[1]), identity[2], stop) || stop;
    } catch { /* Not verifiable either; only the owner's Stop frees the folder then. */ }
    return stop;
  }

  private launchIdentity(id: string) {
    try { return readFileSync(this.launch(id), 'utf8').trim(); }
    catch { return ''; }
  }

  close() { clearInterval(this.timer); }
}
