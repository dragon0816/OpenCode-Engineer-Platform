/** Turns that may run at the same time across conversations unless the owner sets another number (owner decision 2026-12-02). */
export const defaultTurnConcurrency = 0;

type Waiter = { start: () => void; abort: () => void };

/**
 * A FIFO pool of model seats. Work runs at once while fewer than `capacity` seats are taken and waits in order otherwise.
 * A capacity of zero admits every turn. Indeterminate work is tracked separately from active work.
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
  tryRun<T>(work: () => Promise<T>): Promise<T> | undefined {
    if (this.queue.length || this.capacity && this.active >= this.capacity) return;
    this.active++;
    return this.execute(work);
  }

  private async execute<T>(work: () => Promise<T>) {
    try { return await work(); }
    finally { this.active--; this.pump(); }
  }

  /**
   * Runs `work` in a seat. `queued` is told when the work has to wait (true) and when it gets its seat after waiting
   * (false), so a turn can show 「排隊中」.
   */
  run<T>(work: () => Promise<T>, signal?: AbortSignal, queued?: (waiting: boolean) => void): Promise<T> {
    if (signal?.aborted) return Promise.reject(signal.reason);
    const immediate = this.tryRun(work);
    if (immediate) return immediate;
    return new Promise<T>((resolve, reject) => {
      const waiter: Waiter = {
        start: () => {
          signal?.removeEventListener('abort', waiter.abort);
          queued?.(false);
          this.execute(work).then(resolve, reject);
        },
        abort: () => {
          const index = this.queue.indexOf(waiter);
          if (index >= 0) this.queue.splice(index, 1);
          queued?.(false);
          reject(signal?.reason);
        },
      };
      this.queue.push(waiter);
      signal?.addEventListener('abort', waiter.abort, { once: true });
      queued?.(true);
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
