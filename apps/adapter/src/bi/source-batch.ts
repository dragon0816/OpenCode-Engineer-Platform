import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { extname, isAbsolute, relative, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { atRepo } from '../../../launcher/src/paths.ts';

// Converts every supported file the owner picked (files, or folders with their subfolders) one at a time through
// the BI Convert step. Each file becomes its own run, so it shows up in the source list like a single conversion.

export type PickedRoot = { path: string; kind: 'file' | 'folder' };
export type WalkEntry = { root: number; path: string; rel: string; size: number; skip: WalkSkip | null };
export type WalkSkip = 'hidden' | 'system' | 'link' | 'unreadable' | 'depth';
export type Walker = (roots: readonly PickedRoot[], signal: AbortSignal) => Promise<{ entries: WalkEntry[]; truncated: boolean }>;
export type SkipReason = WalkSkip | 'unsupported' | 'legacy-format' | 'empty' | 'too-large' | 'limit';
export type BatchItem = { name: string; state: 'waiting' | 'converting' | 'converted' | 'skipped' | 'failed'; reason?: string; run?: string };
export type BatchStatus = { id: string; state: 'listing' | 'running' | 'done' | 'cancelled' | 'failed'; total: number; done: number;
  converted: number; skipped: number; failed: number; current?: string; truncated: boolean; items: BatchItem[] };
type RunStatus = { id: string; state: string; issue?: string };
export type BatchConverter = {
  supported(name: string): boolean;
  busy(): boolean;
  start(input: { ref: string; bytes: Buffer }): RunStatus;
  status(id: string): RunStatus | undefined;
};

// Word 97-2003 and PowerPoint 97-2003 files need Office to convert; OEP has no Word or PowerPoint path for them.
export const legacyOfficeExtensions = new Set(['.doc', '.ppt']);
export const batchFileLimit = 2000;
const working = new Set(['converting', 'extracting', 'validating', 'testing']);

export const walkSources: Walker = (roots, signal) => new Promise((resolve, reject) => {
  const child = execFile(process.env.OEP_PYTHON || 'python', ['-I', '-B', atRepo('workers/files/walk_sources.py')], {
    windowsHide: true, timeout: 120_000, maxBuffer: 16 * 1024 * 1024, signal,
    env: { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, PATH: process.env.PATH },
  }, (error, output) => {
    if (error) { reject(new Error('Could not list the selected folders')); return; }
    try { resolve(JSON.parse(output)); }
    catch { reject(new Error('Could not list the selected folders')); }
  });
  child.stdin?.on('error', () => { /* The exit status reports the failure. */ });
  child.stdin?.end(JSON.stringify({ roots, limit: batchFileLimit, depth: 32 }));
});

const inside = (child: string, parent: string) => {
  const path = relative(parent, child);
  return path === '' || !path.startsWith('..' + sep) && path !== '..' && !isAbsolute(path);
};

export class SourceBatch {
  readonly id = randomUUID();
  private readonly stop = new AbortController();
  private readonly status: BatchStatus;
  private readonly roots: readonly PickedRoot[];
  private readonly converter: BatchConverter;
  private readonly fileLimit: number;
  readonly done: Promise<void>;

  constructor(roots: readonly PickedRoot[], converter: BatchConverter, fileLimit: number, signal: AbortSignal, walker: Walker = walkSources) {
    this.roots = roots;
    this.converter = converter;
    this.fileLimit = fileLimit;
    this.status = { id: this.id, state: 'listing', total: 0, done: 0, converted: 0, skipped: 0, failed: 0, truncated: false, items: [] };
    const stopped = AbortSignal.any([signal, this.stop.signal]);
    this.done = this.run(walker, stopped).catch(() => {
      if (this.status.state === 'listing' || this.status.state === 'running') this.status.state = stopped.aborted ? 'cancelled' : 'failed';
    }).finally(() => { this.status.current = undefined; });
  }

  view(): BatchStatus { return { ...this.status, items: this.status.items.map(item => ({ ...item })) }; }

  active() { return this.status.state === 'listing' || this.status.state === 'running'; }

  cancel() { this.stop.abort(); }

  private settle(item: BatchItem, state: 'converted' | 'skipped' | 'failed', reason?: string) {
    item.state = state;
    if (reason) item.reason = reason;
    this.status[state]++;
    this.status.done++;
  }

  private async run(walker: Walker, signal: AbortSignal) {
    const { entries, truncated } = await walker(this.roots, signal);
    signal.throwIfAborted();
    const folders = await Promise.all(this.roots.map(root => root.kind === 'folder' ? realpath(root.path) : undefined));
    const queue: { item: BatchItem; entry: WalkEntry }[] = [];
    const { status } = this;
    status.truncated = truncated;
    status.total = entries.length + (truncated ? 1 : 0);
    status.state = 'running';
    for (const entry of entries) {
      const name = this.roots.length > 1 && this.roots[entry.root].kind === 'folder'
        ? this.roots[entry.root].path.split(/[\\/]/).pop() + '/' + entry.rel : entry.rel;
      const item: BatchItem = { name, state: 'waiting' };
      status.items.push(item);
      const extension = extname(entry.rel).toLowerCase();
      if (entry.skip) this.settle(item, 'skipped', entry.skip);
      else if (legacyOfficeExtensions.has(extension)) this.settle(item, 'skipped', 'legacy-format');
      else if (!this.converter.supported(entry.rel)) this.settle(item, 'skipped', 'unsupported');
      else if (entry.size <= 0) this.settle(item, 'skipped', 'empty');
      else if (entry.size > this.fileLimit) this.settle(item, 'skipped', 'too-large');
      else queue.push({ item, entry });
    }
    if (truncated) {
      const item: BatchItem = { name: '…', state: 'waiting' };
      status.items.push(item);
      this.settle(item, 'skipped', 'limit');
    }
    for (const { item, entry } of queue) {
      signal.throwIfAborted();
      status.current = item.name;
      item.state = 'converting';
      try {
        // A folder entry must still be a regular file inside the picked folder when it is read.
        const info = await lstat(entry.path);
        const folder = folders[entry.root];
        if (info.isSymbolicLink() || !info.isFile() || folder && !inside(await realpath(entry.path), folder)) {
          this.settle(item, 'skipped', 'link');
          continue;
        }
        if (info.size <= 0 || info.size > this.fileLimit) {
          this.settle(item, 'skipped', info.size <= 0 ? 'empty' : 'too-large');
          continue;
        }
        const bytes = await readFile(entry.path);
        while (this.converter.busy()) await delay(250, undefined, { signal });
        const started = this.converter.start({ ref: item.name, bytes });
        item.run = started.id;
        let current: RunStatus | undefined = started;
        while (current && working.has(current.state)) {
          await delay(250, undefined, { signal });
          current = this.converter.status(started.id);
        }
        if (current && (current.state === 'failed' || current.state === 'needs-attention')) {
          this.settle(item, 'failed', current.issue ?? 'invalid');
        } else this.settle(item, 'converted');
      } catch (error) {
        if (signal.aborted) {
          item.state = 'waiting';
          throw error;
        }
        this.settle(item, 'failed', 'invalid');
      }
    }
    status.state = 'done';
  }
}
