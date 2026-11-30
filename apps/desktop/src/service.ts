// Supervises the OEP Node service that the desktop shell starts on Electron's own Node.

import { isStartupStage, type StartupStatus } from '../../../packages/contracts/src/startup.ts';

export type ChildLike = {
  readonly pid?: number;
  readonly connected: boolean;
  exitCode: number | null;
  send(message: unknown): boolean;
  kill(): boolean;
  on(event: 'message', listener: (message: unknown) => void): unknown;
  on(event: 'exit', listener: (code: number | null) => void): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
};

export type ServiceEvents = {
  ready(url: string): void;
  reopen(): void;
  busy(): void;
  failed(message: string, startup?: StartupStatus): void;
  attention(update: unknown): void;
  exit(code: number | null, requested: boolean): void;
};

type Clock = { setTimeout: typeof setTimeout; clearTimeout: typeof clearTimeout };

export class ServiceProcess {
  #child: ChildLike;
  #events: ServiceEvents;
  #clock: Clock;
  #stopRequested = false;
  #exited = Promise.withResolvers<number | null>();
  #done = false;
  #pairs = new Map<number, (url: string | undefined) => void>();
  #nextPair = 0;

  constructor(child: ChildLike, events: ServiceEvents, clock: Clock = { setTimeout, clearTimeout }) {
    this.#child = child;
    this.#events = events;
    this.#clock = clock;
    child.on('message', (value) => this.#message(value));
    child.on('exit', (code) => this.#exit(code));
    child.on('error', () => this.#exit(null));
  }

  get running() { return !this.#done; }
  get finished() { return this.#exited.promise; }

  #message(value: unknown) {
    if (!value || typeof value !== 'object') return;
    const message = value as Record<string, unknown>;
    const text = (key: string) => typeof message[key] === 'string' ? message[key] as string : undefined;
    switch (message.type) {
      case 'ready': {
        const url = text('url');
        if (url) this.#events.ready(url);
        break;
      }
      case 'pair': {
        const resolve = this.#pairs.get(message.id as number);
        if (resolve) resolve(text('url'));
        break;
      }
      case 'reopen': this.#events.reopen(); break;
      case 'busy': this.#events.busy(); break;
      case 'failed': {
        const startup = message.startup as Partial<StartupStatus> | undefined;
        this.#events.failed(text('message') ?? '', isStartupStage(startup?.stage) ?
          { stage: startup.stage, ...(startup.executionPolicyBlocked === true && { executionPolicyBlocked: true }) } : undefined);
        break;
      }
      case 'attention': this.#events.attention(message.update); break;
    }
  }

  #exit(code: number | null) {
    if (this.#done) return;
    this.#done = true;
    for (const resolve of this.#pairs.values()) resolve(undefined);
    this.#pairs.clear();
    this.#exited.resolve(code);
    this.#events.exit(code, this.#stopRequested);
  }

  #send(message: unknown) {
    if (this.#done || !this.#child.connected) return false;
    try { return this.#child.send(message); }
    catch { return false; }
  }

  // Asks for a fresh one-time pairing URL, for example after the page process crashed.
  requestPair(timeoutMs = 10_000) {
    const id = ++this.#nextPair;
    return new Promise<string | undefined>((resolve) => {
      const timer = this.#clock.setTimeout(() => finish(undefined), timeoutMs);
      const finish = (url: string | undefined) => {
        this.#clock.clearTimeout(timer);
        this.#pairs.delete(id);
        resolve(url);
      };
      this.#pairs.set(id, finish);
      if (!this.#send({ type: 'pair', id })) finish(undefined);
    });
  }

  // Graceful stop: the service closes the adapter and its Windows Job. A service that does
  // not finish in time is terminated; its Job supervisor then ends OpenCode and the workers.
  async stop(timeoutMs = 60_000) {
    this.#stopRequested = true;
    if (this.#done) return this.#exited.promise;
    if (!this.#send({ type: 'stop' })) this.#child.kill();
    if (await this.#wait(timeoutMs)) return this.#exited.promise;
    this.#child.kill();
    return await this.#wait(10_000) ? this.#exited.promise : null;
  }

  async #wait(timeoutMs: number) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<false>((resolve) => { timer = this.#clock.setTimeout(() => resolve(false), timeoutMs); });
    try { return await Promise.race([this.#exited.promise.then(() => true), late]); }
    finally { this.#clock.clearTimeout(timer); }
  }
}
