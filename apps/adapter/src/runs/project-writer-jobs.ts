import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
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
export type WriterJob = { id: string; permit: string; stop(): Promise<boolean> };
type ObserveJob = (id: string, stop: boolean) => Promise<number>;
type Entry = {
  record: Reservation; live?: AbortController; checking?: Promise<boolean>; stopping?: Promise<boolean>;
};

async function windowsMembers(id: string, stop: boolean) {
  const system = process.env.SystemRoot || 'C:\\Windows';
  const powershell = join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const { stdout } = await run(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', terminalScript, '-JobId', id, ...(stop ? ['-Terminate'] : [])], {
    windowsHide: true, timeout: 20_000, maxBuffer: 4096,
    env: { SystemRoot: system, TEMP: process.env.TEMP, TMP: process.env.TMP },
  });
  if (!/^\d+$/.test(stdout.trim())) throw new Error('Could not verify project writer membership');
  return Number(stdout.trim());
}

export const writerJobArgs = (job?: WriterJob) => job ? ['-WriterJob', job.id, '-LaunchPermit', job.permit] : [];

/** A persisted Job retains the folder after the in-memory reservation or the process wrapper goes away. */
export class ProjectWriterJobs {
  private readonly entries = new Map<string, Entry>();
  private readonly root: string;
  private readonly timer?: NodeJS.Timeout;
  private readonly locks: ProjectLocks;
  private readonly members?: ObserveJob;

  constructor(root: string, locks: ProjectLocks,
    members: ObserveJob | undefined = process.platform === 'win32' ? windowsMembers : undefined) {
    this.root = join(root, 'project-writer-jobs');
    this.locks = locks;
    this.members = members;
    if (!members) return;
    for (const file of existsSync(this.root) ? readdirSync(this.root) : []) {
      const id = file.slice(0, -5);
      if (!file.endsWith('.json') || !uuid.test(id)) continue;
      const record = JSON.parse(readFileSync(this.file(id), 'utf8')) as Reservation;
      if (record.id !== id || typeof record.folder !== 'string' || typeof record.project !== 'string' ||
          typeof record.owner !== 'string' || !kinds.includes(record.kind)) throw new Error('Invalid project writer reservation');
      rmSync(this.permit(id), { force: true });
      this.reserve(record);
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
  private lock(id: string) { return 'writer:' + id; }

  private reserve(record: Reservation, live?: AbortController) {
    const entry = { record, live };
    this.entries.set(record.id, entry);
    this.locks.recover(record.folder, this.lock(record.id));
    return entry;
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
      return await operation({ id, permit: this.permit(id), stop: () => this.stop(id) },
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
    entry.stopping = this.check(entry, true).finally(() => { entry.stopping = undefined; });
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
      rmSync(this.permit(id), { force: true });
      if (await this.members!(id, stop) !== 0) return false;
      rmSync(this.file(id), { force: true });
      this.entries.delete(id);
      this.locks.release(this.lock(id));
      return true;
    }).finally(() => { if (entry.checking === next) entry.checking = undefined; });
    entry.checking = next;
    return next;
  }

  close() { clearInterval(this.timer); }
}
