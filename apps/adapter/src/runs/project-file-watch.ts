import { watch, type FSWatcher } from 'node:fs';
import { explorerNoise } from './project-file-git.ts';

export function relevantProjectEvent(filename: string | null, hideNoise: boolean) {
  if (!filename) return true;
  const parts = filename.toLowerCase().split(/[\\/]/);
  // Ignore Git's object churn. Index/HEAD changes and branch ref updates change the comparison baseline.
  if (parts[0] === '.git') {
    return parts.length === 1 || /^\.git\/(?:head|index|packed-refs|info\/exclude|refs\/heads\/.+)$/.test(parts.join('/'));
  }
  return !parts.includes('.git') && (!hideNoise || !parts.some(part => explorerNoise.has(part)));
}

export type ProjectFileListener = { hideNoise: boolean; changed: () => void; failed: () => void };

export class ProjectFileWatch {
  private watcher?: FSWatcher;
  private quiet?: NodeJS.Timeout;
  private max?: NodeJS.Timeout;
  private readonly listeners = new Set<ProjectFileListener>();
  private readonly pending = new Set<ProjectFileListener>();
  private readonly changed: () => void;
  private readonly onEmpty: () => void;
  private readonly quietMs: number;
  private readonly batchMs: number;

  constructor(root: string, changed: () => void, onEmpty: () => void,
    { quietMs = 350, batchMs = 2500, makeWatch = watch } = {}) {
    this.changed = changed;
    this.onEmpty = onEmpty;
    this.quietMs = quietMs;
    this.batchMs = batchMs;
    this.watcher = makeWatch(root, { recursive: true, persistent: false }, (_event, filename) => this.schedule(filename));
    this.watcher.on('error', () => {
      if (!this.watcher) return;
      const subscribers = [...this.listeners];
      this.close();
      this.onEmpty();
      for (const listener of subscribers) listener.failed();
    });
  }

  add(listener: ProjectFileListener) {
    this.listeners.add(listener);
    return () => {
      this.pending.delete(listener);
      if (!this.listeners.delete(listener) || this.listeners.size) return;
      this.close();
      this.onEmpty();
    };
  }

  private schedule(filename: string | null) {
    let relevant = false;
    for (const listener of this.listeners) {
      if (!relevantProjectEvent(filename, listener.hideNoise)) continue;
      this.pending.add(listener);
      relevant = true;
    }
    if (!relevant) return;
    clearTimeout(this.quiet);
    this.quiet = setTimeout(() => this.flush(), this.quietMs);
    this.max ??= setTimeout(() => this.flush(), this.batchMs);
  }

  private flush() {
    this.cancelTimers();
    if (!this.pending.size) return;
    const pending = [...this.pending];
    this.pending.clear();
    this.changed();
    for (const listener of pending) listener.changed();
  }

  private cancelTimers() {
    clearTimeout(this.quiet);
    clearTimeout(this.max);
    this.quiet = this.max = undefined;
  }

  close() {
    const watcher = this.watcher;
    this.watcher = undefined;
    watcher?.close();
    this.cancelTimers();
    this.pending.clear();
    this.listeners.clear();
  }
}
