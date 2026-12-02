import type { ModelSeatLease } from '../opencode/model-seat.ts';

export const busyInputModes = ['merge', 'queue', 'fork', 'interrupt'] as const;
export type BusyInputMode = (typeof busyInputModes)[number];
export const defaultBusyInputMode: BusyInputMode = 'merge';
export const isBusyInputMode = (value: unknown): value is BusyInputMode => busyInputModes.some(mode => mode === value);

export type RouteReason = 'default-steer' | 'default-queue' | 'default-fork' | 'default-interrupt' | 'input-needs-follow-up' | 'helper-needs-follow-up' |
  'turn-ended' | 'owner-copied' | 'previous-unverified' | 'owner-merge' | 'owner-queue' | 'owner-fork' |
  'owner-interrupt' | 'owner-edited' | 'owner-removed' | 'owner-recalled';

export type WriterSeat = { seat: ModelSeatLease; signal: AbortSignal; waiting: (queued: boolean) => void };

/**
 * One writer per project folder: turns that may change an assistant's project files take its lock and others wait
 * (in order). Read-only turns never take it.
 */
export class ProjectLocks {
  private readonly held = new Map<string, { owners: Set<string>; waiting: {
    owner: string; resolve: () => void; notify: () => void;
  }[] }>();

  holder(key: string) { return this.held.get(key)?.owners.values().next().value; }

  /** Restores ownership before admitting work after restart. Previously launched jobs may overlap. */
  recover(key: string, owner: string) {
    const entry = this.held.get(key);
    if (entry) {
      entry.owners.add(owner);
      for (const waiter of entry.waiting) waiter.notify();
    } else this.held.set(key, { owners: new Set([owner]), waiting: [] });
  }

  /** Resolves once `owner` holds the lock of `key`; `queued` is told while it waits. Re-entrant for the same owner. */
  async acquire(key: string, owner: string, signal: AbortSignal, queued?: (waiting: boolean) => void) {
    signal.throwIfAborted();
    const entry = this.held.get(key);
    if (!entry) { this.recover(key, owner); return; }
    if (entry.owners.has(owner)) return;
    queued?.(true);
    try {
      await new Promise<void>((resolve, reject) => {
        const waiter = { owner, resolve: () => { signal.removeEventListener('abort', abort); resolve(); }, notify: () => queued?.(true) };
        const abort = () => {
          const index = entry.waiting.indexOf(waiter);
          if (index >= 0) entry.waiting.splice(index, 1);
          reject(signal.reason);
        };
        entry.waiting.push(waiter);
        signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) abort();
      });
    } finally { queued?.(false); }
  }

  async run<T>(key: string, owner: string, signal: AbortSignal, operation: () => T | Promise<T>, queued?: (waiting: boolean) => void) {
    const alreadyHeld = this.holder(key) === owner;
    await this.acquire(key, owner, signal, queued);
    try {
      signal.throwIfAborted();
      return await operation();
    } finally {
      if (!alreadyHeld) this.release(owner);
    }
  }

  /** Admit a Gateway tool with both resources without waiting while it holds either resource. */
  async runWithSeat<T>(key: string, owner: string, signal: AbortSignal, operation: () => T | Promise<T>,
    queued: ((waiting: boolean) => void) | undefined, admission: WriterSeat) {
    const { seat } = admission;
    const resume = () => seat.resume(admission.signal, admission.waiting);
    try {
      for (;;) {
        signal.throwIfAborted();
        const holder = this.holder(key);
        if (holder && holder !== owner) seat.suspend();
        await this.acquire(key, owner, signal, queued);
        try {
          signal.throwIfAborted();
          if (seat.tryResume()) return await operation();
        } finally { this.release(owner); }
        await resume();
      }
    } finally {
      if (!admission.signal.aborted) await resume();
    }
  }

  /** Releases every lock `owner` holds; the next waiter takes it. */
  release(owner: string) {
    for (const [key, entry] of this.held) {
      if (!entry.owners.delete(owner)) continue;
      if (!entry.owners.size) {
        const next = entry.waiting.shift();
        if (!next) { this.held.delete(key); continue; }
        entry.owners.add(next.owner);
        next.resolve();
      }
      for (const waiter of entry.waiting) waiter.notify();
    }
  }
}
