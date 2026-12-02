/** Turns that may run at the same time across conversations unless the owner sets another number (owner decision 2026-12-02). */
export const defaultTurnConcurrency = 0;

/** `returning` marks work that already had a seat and gave it up; it waits ahead of work that never had one. */
type Waiter = { start: () => void; abort: () => void; returning: boolean };
export type ModelSeatLease = {
  suspend(): void;
  tryResume(): boolean;
  resume(signal?: AbortSignal, queued?: (waiting: boolean) => void): Promise<void>;
};

/**
 * A FIFO pool of model seats. Work runs at once while fewer than `capacity` seats are taken and waits in order otherwise.
 * A capacity of zero admits every turn. Indeterminate work is tracked separately from active work. Work that suspends its
 * seat (to wait for a project folder) and resumes waits at the front, so later arrivals cannot push it back.
 */
export class ModelSeat {
  private capacity: number;
  private active = 0;
  private readonly holds = new Set<string>();
  private readonly queue: Waiter[] = [];

  constructor(capacity = defaultTurnConcurrency) {
    this.capacity = ModelSeat.clamp(capacity);
  }

  private static clamp(value: number) {
    return Number.isSafeInteger(value) && value > 0 ? value : 0;
  }

  /** Changes the number of seats; waiting work starts at once when seats were added. */
  setCapacity(value: number) {
    this.capacity = ModelSeat.clamp(value);
    this.pump();
  }

  get size() { return this.capacity; }
  /** Seats taken by running work and holds. */
  get taken() { return this.active + this.holds.size; }
  get waiting() { return this.queue.length; }

  /** Takes an immediately available seat. Callers with another lock can retry without waiting while holding it. */
  tryRun<T>(work: (seat: ModelSeatLease) => Promise<T>): Promise<T> | undefined {
    if (this.tryTake()) return this.execute(work);
  }

  private tryTake() {
    if (this.queue.length || this.capacity && this.active >= this.capacity) return false;
    this.active++;
    return true;
  }

  private async execute<T>(work: (seat: ModelSeatLease) => Promise<T>) {
    let owned = true;
    let closed = false;
    let resuming: Promise<void> | undefined;
    const suspend = () => {
      if (!owned) return;
      owned = false;
      this.active--;
      this.pump();
    };
    const tryResume = () => {
      if (closed) throw new DOMException('Model seat has closed', 'AbortError');
      return owned ||= !resuming && this.tryTake();
    };
    const resume: ModelSeatLease['resume'] = async (signal, queued) => {
      signal?.throwIfAborted();
      if (resuming) return resuming;
      if (tryResume()) return;
      resuming = this.wait(signal, queued, true).then(() => {
        owned = true;
        if (closed || signal?.aborted) {
          suspend();
          signal?.throwIfAborted();
          throw new DOMException('Model seat has closed', 'AbortError');
        }
      }).finally(() => { resuming = undefined; });
      return resuming;
    };
    try { return await work({ suspend, tryResume, resume }); }
    finally { closed = true; suspend(); }
  }

  /**
   * Runs `work` in a seat. `queued` is told when the work has to wait (true) and when it gets its seat after waiting
   * (false), so a turn can show 「排隊中」.
   */
  run<T>(work: (seat: ModelSeatLease) => Promise<T>, signal?: AbortSignal, queued?: (waiting: boolean) => void): Promise<T> {
    if (signal?.aborted) return Promise.reject(signal.reason);
    const immediate = this.tryRun(work);
    if (immediate) return immediate;
    return this.wait(signal, queued).then(() => this.execute(seat => {
      signal?.throwIfAborted();
      return work(seat);
    }));
  }

  private wait(signal?: AbortSignal, queued?: (waiting: boolean) => void, returning = false): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const waiter: Waiter = {
        returning,
        start: () => {
          signal?.removeEventListener('abort', waiter.abort);
          queued?.(false);
          resolve();
        },
        abort: () => {
          const index = this.queue.indexOf(waiter);
          if (index >= 0) this.queue.splice(index, 1);
          queued?.(false);
          reject(signal?.reason);
        },
      };
      // Returning work keeps its place: it goes behind other returning work and ahead of everything that arrived later.
      const behind = returning ? this.queue.findIndex(entry => !entry.returning) : -1;
      this.queue.splice(behind < 0 ? this.queue.length : behind, 0, waiter);
      signal?.addEventListener('abort', waiter.abort, { once: true });
      queued?.(true);
      if (signal?.aborted && this.queue.includes(waiter)) waiter.abort();
    });
  }

  hold(id: string) {
    this.holds.add(id);
  }

  release(id: string) {
    if (this.holds.delete(id)) this.pump();
  }

  private pump() {
    while (this.queue.length && (!this.capacity || this.active < this.capacity)) {
      this.active++;
      this.queue.shift()!.start();
    }
  }
}
