// Folder commands of one turn that may outlast one tool call (owner decision 2026-12-16: up to 300 s per command).
// OpenCode answers a broker tool call itself after its MCP deadline (80 s floor, unchanged: raising it broke delegation
// turns, DECISIONS "Capability builder B0"). So a call waits for its command only until shortly before that deadline and
// then answers `running` with the output so far; the same call again re-attaches to the same command and keeps waiting.
// This is the re-attach `oep_request_secret` already uses for its card. Commands are stopped when their turn ends.

/** Told to the assistant with a command that still runs when its tool call has to answer. */
export const terminalRunningNote = 'The command is still running. Call oep_terminal again with exactly the same arguments to ' +
  'keep waiting for it; OEP does not start it a second time. It stops at its timeoutSeconds.';

/** Output kept for a `running` answer: the end of each stream. */
const partialLimit = 4_000;
/**
 * Kept beyond the answer's own length, so a secret that ends inside the answer is still whole when the kept text is
 * redacted again as one piece: a secret split over two chunks is not caught by the reader's per-chunk redaction
 * (review fix 2026-12-17).
 */
const redactMargin = 1_024;

export type TerminalRunning = {
  status: 'running'; folder: true; elapsedSeconds: number; stdout: string; stderr: string; truncated: boolean; note: string;
};

type Entry = {
  settled: Promise<{ value: unknown } | { error: unknown }>; done: boolean; startedAt: number;
  stdout: string; stderr: string; truncated: boolean;
};

export type TerminalStart = (signal: AbortSignal, onOutput: (stream: 'stdout' | 'stderr', text: string) => void) => unknown;

export class TerminalRuns {
  private readonly controller = new AbortController();
  private readonly entries = new Map<string, Entry>();
  private readonly pending = new Set<Promise<unknown>>();
  private readonly now: () => number;
  private readonly clean: (text: string) => string;

  /** `clean` redacts the kept output again as a whole before it is given to the assistant. */
  constructor(clean: (text: string) => string = text => text, now: () => number = Date.now) {
    this.clean = clean;
    this.now = now;
  }

  /** Aborted when the turn ends: a command nobody waits for any more is stopped. */
  get signal() { return this.controller.signal; }

  /** Whether a command with this key has started and its result has not been given to the assistant yet. */
  has(key: string) { return this.entries.has(key); }

  /**
   * Starts the command under `key`, or re-attaches to the one with the same key that has not been reported yet. Waits up
   * to `waitMs` (or until `signal` aborts) and returns its result, or `running` with the output so far. A thrown failure
   * of the command is thrown here, once, to the call that reports it.
   */
  async call(key: string, start: TerminalStart, waitMs: number, signal: AbortSignal): Promise<unknown> {
    let entry = this.entries.get(key);
    if (!entry) {
      const created: Entry = { settled: Promise.resolve({ value: undefined }), done: false, startedAt: this.now(), stdout: '', stderr: '', truncated: false };
      const append = (stream: 'stdout' | 'stderr', text: string) => {
        const next = created[stream] + text;
        if (next.length > partialLimit) created.truncated = true;
        created[stream] = next.slice(-(partialLimit + redactMargin));
      };
      created.settled = Promise.resolve().then(() => start(this.controller.signal, append)).then(value => ({ value }), (error: unknown) => ({ error }))
        .finally(() => { created.done = true; });
      const settled = created.settled;
      this.pending.add(settled);
      void settled.finally(() => this.pending.delete(settled));
      this.entries.set(key, created);
      entry = created;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    let abort: (() => void) | undefined;
    const waited = await Promise.race([entry.settled, new Promise<undefined>(resolve => {
      if (Number.isFinite(waitMs)) timer = setTimeout(() => resolve(undefined), Math.max(0, waitMs));
      abort = () => resolve(undefined);
      signal.addEventListener('abort', abort, { once: true });
    })]).finally(() => {
      clearTimeout(timer);
      if (abort) signal.removeEventListener('abort', abort);
    });
    if (!waited) {
      signal.throwIfAborted();
      const tail = (text: string) => this.clean(text).slice(-partialLimit).toWellFormed();
      return { status: 'running', folder: true, elapsedSeconds: Math.round((this.now() - entry.startedAt) / 1000),
        stdout: tail(entry.stdout), stderr: tail(entry.stderr), truncated: entry.truncated, note: terminalRunningNote } satisfies TerminalRunning;
    }
    this.entries.delete(key);
    if ('error' in waited) throw waited.error;
    return waited.value;
  }

  /** Stops every command of the turn that still runs. */
  close() { this.controller.abort(); }

  /**
   * Stops every command that still runs and waits until each has ended, at most `limitMs` (review fix 2026-12-17). Main's
   * work folder has no folder lock, so the next turn must not start while a stopped command still changes files there.
   */
  async closed(limitMs = 15_000) {
    this.close();
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([Promise.allSettled([...this.pending]), new Promise(resolve => { timer = setTimeout(resolve, limitMs); })]);
    clearTimeout(timer);
  }
}

/** The key that re-attaches a repeated call to its running command: the same program, arguments, folder and limit. */
export function terminalRunKey(command: { program: string; args: readonly string[]; subfolder?: string; timeoutSeconds?: number }) {
  return JSON.stringify([command.program.toLowerCase().replace(/\.exe$/, ''), command.args, command.subfolder ?? '', command.timeoutSeconds ?? null]);
}
