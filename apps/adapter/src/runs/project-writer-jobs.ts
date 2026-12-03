import { execFile, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { atRepo } from '../../../launcher/src/paths.ts';
import { windowsProcess } from './process-identity.ts';
import type { ProjectLocks } from './turn-routing.ts';
import { helperArgument, jobHelper, jobHelperFailed } from './windows-job-helper.ts';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const kinds = ['helper', 'terminal', 'command'] as const;
const terminalScript = atRepo('scripts/windows/project-terminal.ps1');
const run = promisify(execFile);
const revokedSuffix = '.permit.revoked';
/** The forms a launch permit takes on disk (unconsumed, consumed, revoked), and a record that was never completed. */
const permitForms = ['.permit', '.launch', revokedSuffix, '.json.tmp', '.end', '.end.tmp'];
/** The longest request a terminal's wrapper takes to end programs of its Job, in characters. The wrapper has the same number. */
export const endRequestLimit = 4096;

type Writer = { kind: typeof kinds[number]; project: string; session?: string };
type Reservation = Writer & { id: string; folder: string; owner: string };
export type ProjectWriterBlocker = {
  kind: Writer['kind']; project: string; jobId: string; session?: string;
  /** The programs that keep the folder taken, by file name only. Present for a terminal that reports them. */
  programs?: string[];
  /**
   * A terminal keeps the folder without a program of its own in its Job: the shell itself is at work (a loop that
   * prints, a long built-in command). The stop action then interrupts the shell's command, as Ctrl+C does.
   */
  shell?: true;
};
/** What a standby writer knows about the programs in its Job that are not the writer itself. */
export type WriterPrograms = {
  /** Their file names, without folders. */
  names(): string[];
  /** Ends them and keeps the writer. True once none is left. */
  stop(): Promise<boolean>;
  /** Interrupts what the writer's shell itself is doing and keeps the writer. True once it has given the folder back. */
  interrupt(): Promise<boolean>;
};
export type WriterJob = {
  id: string; permit: string;
  /** Asks the writer to end. True only on proof that it is gone and its folder released; false keeps the reservation. */
  stop(): Promise<boolean>;
  /** Names the wrapper process that owns the Job, so Stop can end it when Windows cannot be asked about the Job. */
  wrapper(child: ChildProcess): void;
  /**
   * Whether the wrapper has consumed the launch permit: it has started, loaded its code and is starting the writer's
   * program now. A command's time limit runs from here, so the wrapper's own start is not taken from it.
   */
  launched(): boolean;
  /** Lets the writer say which programs hold the folder, and end only those (see ProjectWriterJobs.stopPrograms). */
  programs(programs: WriterPrograms): void;
  /**
   * Ends single processes of this Job, each named as "PID:creation time". A process that is not that one, or not a
   * member of this Job, is left alone.
   */
  endProcesses(processes: string[]): Promise<void>;
};
/**
 * How a standby writer (an interactive terminal) takes its folder and gives it back while its Job lives. The terminal
 * decides when: it sees the processes in its Job (see ProjectTerminals).
 */
export type FolderHold = {
  /** Takes the folder now if no other writer holds it. */
  tryTake(): boolean;
  /** Resolves once this writer holds the folder. `waiting` is told while another writer holds it. */
  take(signal: AbortSignal, waiting?: (waiting: boolean) => void): Promise<void>;
  /**
   * Records this writer next to the one that holds the folder: a program started in the terminal while another writer
   * was at work. The folder then stays taken until both are done.
   */
  join(): void;
  /** Gives the folder back. */
  release(): void;
  /** The other writer that holds the folder now: its Job when it has one, an empty object otherwise. */
  other(): { blocker?: ProjectWriterBlocker } | undefined;
};
/** Counts the Job's processes, ending them first when `stop` is set. Throws when Windows cannot be asked. */
type ObserveJob = (id: string, stop: boolean) => Promise<number>;
/** Whether the process with this PID and start time is gone, ending its tree first when `stop` is set. */
type WrapperGone = (pid: number, started: string, stop: boolean) => Promise<boolean>;
/** Ends the listed processes ("PID:creation time") if they are members of the Job. */
type EndProcesses = (id: string, processes: string[]) => Promise<void>;
type Entry = {
  record: Reservation; live?: AbortController; checking?: Promise<boolean>; stopping?: Promise<boolean>;
  /** The wrapper process of a writer this adapter started; restored reservations have no process handle. */
  wrapper?: ChildProcess;
  programs?: WriterPrograms;
};

const powershell = () => join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const powershellEnv = () => ({ SystemRoot: process.env.SystemRoot || 'C:\\Windows', TEMP: process.env.TEMP, TMP: process.env.TMP });

/** Starts a program and returns what it printed; rejects as `execFile` does. */
type StartProgram = (file: string, args: string[], options: object) => Promise<{ stdout: string }>;

/**
 * Asks the native code about a named Job: through the Job helper program, which starts in a fraction of a second, or
 * through Windows PowerShell where that program is not available (it compiles the same code first, which takes seconds).
 *
 * The program has two answers: exit code 0 with its output, and exit code 1 for "cannot tell". Exit code 1 and a
 * question that ran into its time limit stay unanswered, so the folder stays reserved. Everything else is not an answer
 * of the program at all: it could not be started, Windows or antivirus ended it after its start (an NTSTATUS code such
 * as 0xC0000005, which arrives as a number above 0xC0000000 or as a negative one), or it left with a code it never
 * returns. The program is then given up for this process and the same question is asked through PowerShell. Both
 * questions are safe to ask twice, and when PowerShell cannot answer either, the question stays unanswered.
 */
export async function askJob(helper: string | undefined, helperArgs: string[], scriptArgs: string[],
  start: StartProgram = run, failed: () => void = jobHelperFailed) {
  const options = { windowsHide: true, timeout: 20_000, maxBuffer: 4096, env: powershellEnv() } as const;
  if (helper) {
    try { return (await start(helper, helperArgs, options)).stdout; }
    catch (error) {
      const { code, killed } = error as { code?: unknown; killed?: boolean };
      if (code === 1 || killed) throw error;
      failed();
    }
  }
  return (await start(powershell(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', terminalScript, ...scriptArgs], options)).stdout;
}

const observe = async (helperArgs: string[], scriptArgs: string[]) => askJob(await jobHelper(), helperArgs, scriptArgs);

export async function windowsMembers(id: string, stop: boolean) {
  const stdout = await observe(['members', id, ...(stop ? ['terminate'] : [])], ['-JobId', id, ...(stop ? ['-Terminate'] : [])]);
  if (!/^\d+$/.test(stdout.trim())) throw new Error('Could not verify project writer membership');
  return Number(stdout.trim());
}

/**
 * Ends single processes of a named Job. The native code identifies each one through the handle it ends it with and
 * asks Windows whether it is a member of the Job (see EndWriterProcesses in project-terminal-job.cs).
 */
export async function endJobProcesses(id: string, processes: string[]) {
  const listed = processes.filter(process => /^\d{1,10}:[1-9]\d{0,19}$/.test(process));
  if (!listed.length) return;
  await observe(['end', id, listed.join(',')], ['-JobId', id, '-EndProcesses', listed.join(',')]);
}

/**
 * The fallback for a machine where the Job observer cannot run (it compiles native code with Add-Type). The wrapper is
 * identified by the creation time it wrote when it consumed its permit, and identified and ended through one process
 * handle (see windowsProcess), so a process that received its PID later is never touched. Ending the wrapper ends its
 * tree: everything it started is in its kill-on-close Job, and the wrapper holds that Job's only handle. True when the
 * wrapper is gone. Throws when it cannot be verified.
 */
export async function windowsWrapperGone(pid: number, started: string, stop: boolean) {
  const state = await windowsProcess(pid, started, stop);
  if (state === 'unknown') throw new Error('Could not verify the project writer wrapper');
  return state === 'gone';
}

/** A writer Job was asked for by a caller that does not hold the project folder. Named so that the log says so. */
export class WriterUnreserved extends Error {
  constructor() {
    super('Project writer has no folder reservation');
    this.name = 'WriterUnreserved';
  }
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

const powershellArgs = ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', terminalScript];

/**
 * How to start the wrapper that runs one command in a Job in the current directory: the Job helper program when
 * `helper` names it, Windows PowerShell with the wrapper script otherwise. Both run the same native code.
 */
export function commandWrapper(helper: string | undefined, env: NodeJS.ProcessEnv, executable: string, line: string, stopFile?: string, job?: WriterJob) {
  const encoded = Buffer.from(line).toString('base64');
  if (helper) return { file: helper, args: ['command', executable, encoded, String(process.pid), helperArgument(stopFile),
    helperArgument(job?.id), helperArgument(job?.permit)] };
  return { file: join(env.SystemRoot || process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    args: [...powershellArgs, '-Executable', executable, '-CommandLine', encoded, '-OwnerProcess', String(process.pid),
      ...(stopFile ? ['-StopFile', stopFile] : []), ...writerJobArgs(job)] };
}

/** The same for the wrapper of an interactive terminal, which starts `node` with the terminal's worker script. */
export function terminalWrapper(helper: string | undefined, env: NodeJS.ProcessEnv, node: string, stopFile?: string, job?: WriterJob) {
  if (helper) return { file: helper, args: ['terminal', node, atRepo('scripts/windows/project-terminal-worker.mjs'), String(process.pid),
    helperArgument(job ? undefined : stopFile), helperArgument(job?.id), helperArgument(job?.permit)] };
  return { file: join(env.SystemRoot || process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    args: [...powershellArgs, '-Node', node, '-OwnerProcess', String(process.pid), ...(job ? writerJobArgs(job) : stopFile ? ['-StopFile', stopFile] : [])] };
}

/**
 * A persisted Job retains the folder after the in-memory reservation or the process wrapper goes away.
 *
 * One rule decides every release: a folder is released only on proof that its writer is gone. There are three proofs.
 * 1. The launch permit was never consumed. The wrapper consumes it (an atomic rename) under the launch gate before it
 *    starts anything, and the adapter revokes it the same way, so whichever rename comes first decides. A revoked permit
 *    proves nothing was launched and nothing can be.
 * 2. The permit was consumed, so nothing more can start, and Windows reports that the named Job has no processes.
 * 3. The wrapper is gone. It holds the only handle of a kill-on-close Job, so the Job ends with it. A wrapper this adapter
 *    started is known by its process handle, a wrapper from before a restart by the PID and creation time it wrote when
 *    it consumed the permit. This proof serves when Windows cannot be asked about the Job, and it never overrides a Job
 *    that Windows reports as having live processes.
 * Everything else keeps the journal and the reservation: live processes, a permit that cannot be taken away, a query that
 * fails or times out, a wrapper that cannot be identified, and any other "cannot tell". The owner's Stop asks for the
 * writer to be ended first and then applies the same rule. It never releases a folder by itself. While the reservation
 * stands, the next writer's status names this writer and offers the stop action, which can be repeated; passive checks
 * repeat every second as well. That is the way out.
 *
 * An interactive terminal is the one writer whose Job does not hold the folder for as long as it exists (see standby).
 */
export class ProjectWriterJobs {
  private readonly entries = new Map<string, Entry>();
  private readonly root: string;
  private readonly timer?: NodeJS.Timeout;
  private readonly locks: ProjectLocks;
  private readonly members?: ObserveJob;
  private readonly wrapperGone: WrapperGone;
  private readonly endProcesses: EndProcesses;

  constructor(root: string, locks: ProjectLocks,
    members: ObserveJob | undefined = process.platform === 'win32' ? windowsMembers : undefined,
    wrapperGone: WrapperGone = windowsWrapperGone, endProcesses: EndProcesses = endJobProcesses) {
    this.root = join(root, 'project-writer-jobs');
    this.locks = locks;
    this.members = members;
    this.wrapperGone = wrapperGone;
    this.endProcesses = endProcesses;
    if (!members) return;
    // Built or verified now, in the background, so the first command does not wait for it.
    if (members === windowsMembers) void jobHelper();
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
    // Only a record restores a reservation. A permit in any form whose record does not exist has nothing left to say:
    // its reservation was released on proof, or OEP stopped before the record was written and nobody received the permit.
    for (const file of existsSync(this.root) ? readdirSync(this.root) : []) {
      const id = file.slice(0, 36);
      if (uuid.test(id) && permitForms.includes(file.slice(36)) && !existsSync(this.file(id))) this.remove(join(this.root, file));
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
  /** The revoked permit: durable proof that this reservation's wrapper launched nothing and never can. */
  private revoked(id: string) { return join(this.root, id + revokedSuffix); }
  /** A request to the Job's own wrapper to end single programs (see EndRequested in project-terminal-job.cs). */
  private endRequest(id: string) { return join(this.root, id + '.end'); }
  private lock(id: string) { return 'writer:' + id; }

  private reserve(record: Reservation, live?: AbortController) {
    const entry: Entry = { record, live };
    this.entries.set(record.id, entry);
    this.locks.recover(record.folder, this.lock(record.id));
    return entry;
  }

  /**
   * Takes the launch permit away. True when it was still there, now or in an earlier attempt: its wrapper launched
   * nothing and never will. False when the wrapper consumed it. Undefined when the file could not be moved (for example
   * while antivirus holds it): the permit may still be usable. The revoked permit stays on disk until the reservation
   * record is removed (see forget), so a crash between the two leaves the proof for the next start.
   */
  private revoke(id: string) {
    try { renameSync(this.permit(id), this.revoked(id)); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return undefined;
      // No permit is left. Either an earlier revocation took it and its proof is still here, or the wrapper consumed it.
      try { return statSync(this.revoked(id)).isFile(); }
      catch { return false; }
    }
    return true;
  }

  private remove(path: string) {
    try { rmSync(path, { force: true }); }
    catch { /* A leftover file is harmless: only a reservation record restores a reservation, and that is removed first. */ }
  }

  /** Removes the reservation record. Only this record restores a reservation after a restart. */
  protected removeRecord(id: string) { rmSync(this.file(id), { force: true }); }

  /** The record goes first. Proof of a revoked permit goes after it, so a crash in between cannot restore the lock. */
  private forget(id: string) {
    this.removeRecord(id);
    for (const path of [this.permit(id), this.launch(id), this.revoked(id), this.endRequest(id), this.endRequest(id) + '.tmp']) this.remove(path);
  }

  has(id: string) { return this.entries.has(id); }

  blocker(owner: string): ProjectWriterBlocker | undefined {
    const entry = (owner.startsWith('writer:') ? this.entries.get(owner.slice('writer:'.length)) : undefined) ??
      [...this.entries.values()].find(entry => entry.record.owner === owner);
    if (!entry) return;
    const { record: writer } = entry;
    const programs = entry.programs?.names() ?? [];
    return { kind: writer.kind, project: writer.project, jobId: writer.id, session: writer.session,
      ...(programs.length ? { programs } : entry.programs && { shell: true as const }) };
  }

  /** Writes the launch permit and the reservation record of a new Job. */
  private journal(record: Reservation) {
    const { id } = record;
    const pending = this.file(id) + '.tmp';
    mkdirSync(this.root, { recursive: true });
    // The permit is written before the record, so a record always has its permit in one of three forms: unconsumed,
    // revoked or consumed. If OEP stops in between, the permit has no record, nobody received it, and the next start
    // removes it.
    try {
      writeFileSync(this.permit(id), '', { flag: 'wx', flush: true });
      writeFileSync(pending, JSON.stringify(record), { flag: 'wx', flush: true });
      renameSync(pending, this.file(id));
    } catch (error) {
      for (const path of [pending, this.permit(id)]) this.remove(path);
      throw error;
    }
  }

  /**
   * Runs the Job of an interactive terminal. The Job lives as long as the terminal, but an idle shell is not a writer:
   * the folder is held only between a take (or join) and a release of `hold`, which the terminal calls as programs
   * start and end in its Job. The record and its launch permit exist for the whole run. So after a restart of OEP the
   * folder is reserved until Windows reports the Job empty, whatever the terminal was doing, and the stop action of a
   * waiting writer ends this Job like any other. When the operation is over, the folder is reserved until the same
   * proof as for every Job (see the class comment): nothing watches the Job's processes any more.
   */
  async standby<T>(folder: string, owner: string, writer: Writer, signal: AbortSignal,
    operation: (job: WriterJob | undefined, hold: FolderHold, active: AbortSignal) => T | Promise<T>) {
    signal.throwIfAborted();
    const hold = (name: string): FolderHold => ({
      tryTake: () => this.locks.tryAcquire(folder, name),
      take: (active, waiting) => this.locks.acquire(folder, name, active, waiting),
      join: () => this.locks.recover(folder, name),
      release: () => this.locks.release(name),
      other: () => {
        const holder = this.locks.holder(folder, name);
        return holder === undefined ? undefined : { blocker: this.blocker(holder) };
      },
    });
    // Without Jobs nothing can be observed: the caller holds the folder under its own name for the whole run.
    if (!this.members) {
      try { return await operation(undefined, hold(owner), signal); }
      finally { this.locks.release(owner); }
    }
    const id = randomUUID();
    const record: Reservation = { ...writer, id, folder, owner };
    this.journal(record);
    const controller = new AbortController();
    const entry: Entry = { record, live: controller };
    this.entries.set(id, entry);
    const stop = () => { void this.stop(id).catch(() => {}); };
    signal.addEventListener('abort', stop, { once: true });
    try {
      signal.throwIfAborted();
      return await operation(this.job(entry), hold(this.lock(id)), AbortSignal.any([signal, controller.signal]));
    } finally {
      signal.removeEventListener('abort', stop);
      entry.live = undefined;
      entry.programs = undefined;
      // From here on the reservation follows the rule for every Job. It is taken before the check, so a Job that still
      // has processes never leaves the folder free in between.
      if (this.entries.has(id)) this.locks.recover(folder, this.lock(id));
      await this.check(entry, false).catch(() => false);
    }
  }

  private job(entry: Entry): WriterJob {
    const { id } = entry.record;
    return { id, permit: this.permit(id), stop: () => this.stop(id), wrapper: child => { entry.wrapper = child; },
      launched: () => existsSync(this.launch(id)),
      programs: programs => { entry.programs = programs; }, endProcesses: processes => this.endInJob(entry, processes) };
  }

  /**
   * Ends single programs of a Job. The Job's own wrapper is asked first: it already runs the native code and looks for
   * a request ten times a second, so the programs end within a fraction of a second. Where it does not take the
   * request (a wrapper that hangs), a new PowerShell process does the same, which takes seconds because it compiles the
   * native code first. Both verify each process the same way: it is the reported one and a member of this Job.
   */
  private async endInJob(entry: Entry, processes: string[]) {
    const { id } = entry.record;
    const listed = processes.filter(process => /^\d{1,10}:[1-9]\d{0,19}$/.test(process));
    if (!listed.length) return;
    // A list the wrapper would not take (see EndRequestLimit in project-terminal-job.cs) goes the other way at once.
    if (entry.wrapper && running(entry.wrapper) && listed.join(',').length <= endRequestLimit && await this.requestEnd(id, listed)) return;
    await this.endProcesses(id, listed);
  }

  /** True once the wrapper took the request away. False when it did not, with the request withdrawn. */
  private async requestEnd(id: string, listed: string[]) {
    const request = this.endRequest(id);
    try {
      // Written whole and then renamed, so the wrapper never reads half a list.
      writeFileSync(request + '.tmp', listed.join(','), { flush: true });
      renameSync(request + '.tmp', request);
    } catch {
      this.remove(request + '.tmp');
      return false;
    }
    for (const asked = Date.now(); Date.now() - asked < 1_500;) {
      if (!existsSync(request)) return true;
      await delay(25, undefined, { ref: false });
    }
    try { rmSync(request); }
    catch { return !existsSync(request); }
    return false;
  }

  async run<T>(folder: string, owner: string, writer: Writer, signal: AbortSignal,
    operation: (job: WriterJob | undefined, active: AbortSignal) => T | Promise<T>) {
    signal.throwIfAborted();
    // The caller must hold the folder. It need not be the first of its owners: a terminal whose program started by
    // itself is recorded next to the writer that was already at work (see FolderHold.join).
    if (!this.locks.holds(folder, owner)) throw new WriterUnreserved();
    if (!this.members) return operation(undefined, signal);
    const id = randomUUID();
    const record: Reservation = { ...writer, id, folder, owner };
    this.journal(record);
    const controller = new AbortController();
    const entry: Entry = this.reserve(record, controller);
    const stop = () => { void this.stop(id).catch(() => {}); };
    signal.addEventListener('abort', stop, { once: true });
    try {
      signal.throwIfAborted();
      return await operation(this.job(entry), AbortSignal.any([signal, controller.signal]));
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

  /**
   * Ends only the programs a standby writer reports and keeps the writer: a terminal's programs, without its shell.
   * True once none is left; the writer then gives the folder back by its own rule. False when this writer reports no
   * programs or they could not be ended, so the caller can stop the whole writer instead.
   */
  async stopPrograms(id: string, project?: string) {
    const entry = this.entries.get(id);
    if (!entry) return true;
    if (project !== undefined && project !== entry.record.project || !entry.programs) return false;
    return entry.programs.stop().catch(() => false);
  }

  /**
   * Interrupts the command a standby writer's shell is running by itself and keeps the writer: Ctrl+C in a terminal
   * whose loop keeps printing. True once the writer has given the folder back. False when this writer cannot be
   * interrupted or went on, so the caller can stop the whole writer instead.
   */
  async interruptWriter(id: string, project?: string) {
    const entry = this.entries.get(id);
    if (!entry) return true;
    if (project !== undefined && project !== entry.record.project || !entry.programs) return false;
    return entry.programs.interrupt().catch(() => false);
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

  /**
   * Whether there is proof that this writer is gone (see the class comment). With `stop` the writer is asked to end
   * first. An error, a timeout and "cannot tell" all answer false: the reservation stays and the check can be repeated.
   */
  private async free(entry: Entry, stop: boolean) {
    const { id } = entry.record;
    const revoked = this.revoke(id);
    // Proof 1: the permit was never consumed, and now it cannot be.
    if (revoked) return true;
    let members: number | undefined;
    try { members = await this.members!(id, stop); }
    catch { /* Windows cannot be asked about the Job. */ }
    // Windows reports live processes in the Job: the writer is there, whatever became of its wrapper.
    if (members) return false;
    // Proof 2: the Job is empty and its permit is consumed. With a permit that is still there and could not be taken away
    // (revoked is undefined) an empty Job proves nothing, because that permit can still start a writer.
    if (members === 0 && revoked === false) return true;
    // Proof 3: the wrapper is gone.
    return this.wrapperIsGone(entry, stop);
  }

  /** True only when the wrapper is verifiably gone. A wrapper that cannot be identified or asked about is not gone. */
  private async wrapperIsGone(entry: Entry, stop: boolean) {
    const child = entry.wrapper;
    if (child) {
      // Known by its process handle.
      if (stop) await endProcess(child);
      return !running(child);
    }
    const identity = /^(\d{1,10}) (\d{1,20})$/.exec(this.launchIdentity(entry.record.id));
    if (!identity) return false;
    try { return await this.wrapperGone(Number(identity[1]), identity[2], stop); }
    catch { return false; }
  }

  private launchIdentity(id: string) {
    try { return readFileSync(this.launch(id), 'utf8').trim(); }
    catch { return ''; }
  }

  close() { clearInterval(this.timer); }
}
