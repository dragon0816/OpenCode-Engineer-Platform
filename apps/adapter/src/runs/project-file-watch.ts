import { watch, type FSWatcher } from 'node:fs';
import { projectNoise } from './project-file-git.ts';

export function relevantProjectEvent(filename: string | null) {
  if (!filename) return true;
  const parts = filename.toLowerCase().split(/[\\/]/);
  // Ignore Git's object churn. Index/HEAD changes and branch ref updates change the comparison baseline.
  if (parts[0] === '.git') {
    return parts.length === 1 || /^\.git\/(?:head|index|packed-refs|info\/exclude|refs\/heads\/.+)$/.test(parts.join('/'));
  }
  return !parts.some(part => projectNoise.has(part));
}

export class ProjectFileWatch {
  private watcher?: FSWatcher;
  private quiet?: NodeJS.Timeout;
  private max?: NodeJS.Timeout;
  private readonly listeners = new Set<() => void>();
  private readonly changed: () => void;
  private readonly onEmpty: () => void;
  private readonly debounce: number;

  constructor(root: string, changed: () => void, onEmpty: () => void, debounce = 160, makeWatch = watch) {
    this.changed = changed;
    this.onEmpty = onEmpty;
    this.debounce = debounce;
    try {
      this.watcher = makeWatch(root, { recursive: true, persistent: false }, (_event, filename) => {
        if (relevantProjectEvent(filename)) this.schedule();
      });
      this.watcher.on('error', () => {
        this.watcher?.close();
        this.watcher = undefined;
        this.schedule();
      });
    } catch { /* Existing tool and Apply/Revert events can still refresh the panel. */ }
  }

  add(listener: () => void) {
    this.listeners.add(listener);
    return () => {
      if (!this.listeners.delete(listener) || this.listeners.size) return;
      this.close();
      this.onEmpty();
    };
  }

  private schedule() {
    if (!this.listeners.size) return;
    clearTimeout(this.quiet);
    this.quiet = setTimeout(() => this.flush(), this.debounce);
    this.max ??= setTimeout(() => this.flush(), this.debounce * 4);
  }

  private flush() {
    this.cancelTimers();
    this.changed();
    for (const listener of this.listeners) listener();
  }

  private cancelTimers() {
    clearTimeout(this.quiet);
    clearTimeout(this.max);
    this.quiet = this.max = undefined;
  }

  close() {
    this.watcher?.close();
    this.watcher = undefined;
    this.cancelTimers();
    this.listeners.clear();
  }
}
