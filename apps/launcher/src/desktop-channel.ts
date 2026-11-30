// Private parent-child channel between the Electron shell and the Node service.
// The shell starts the service with an inherited IPC pipe, so the pairing URL never
// appears on a command line, in a file or in a log.
import type { DesktopUpdate } from '../../adapter/src/runs/attention.ts';
import type { StartupStatus } from '../../../packages/contracts/src/startup.ts';

export type ServiceMessage =
  | { type: 'ready'; url: string }
  | { type: 'pair'; id: number; url?: string }
  | { type: 'reopen' }
  | { type: 'busy' }
  | { type: 'failed'; message: string; startup?: StartupStatus }
  // The new-item count and generic alerts for the taskbar, tray and Windows notifications.
  | { type: 'attention'; update: DesktopUpdate };

export type ShellMessage = { type: 'stop' } | { type: 'pair'; id: number };

type Port = {
  send?: (message: ServiceMessage, callback: (error: Error | null) => void) => boolean;
  on(event: 'message', listener: (message: unknown) => void): unknown;
  on(event: 'disconnect', listener: () => void): unknown;
  removeListener(event: 'message' | 'disconnect', listener: (...args: any[]) => void): unknown;
  connected?: boolean;
  channel?: { unref(): void } | null;
};

export type DesktopChannel = ReturnType<typeof desktopChannel>;

export function shellMessage(value: unknown): ShellMessage | undefined {
  if (!value || typeof value !== 'object') return;
  const message = value as Record<string, unknown>;
  if (message.type === 'stop' && Object.keys(message).length === 1) return { type: 'stop' };
  if (message.type === 'pair' && Number.isSafeInteger(message.id) && Object.keys(message).length === 2) {
    return { type: 'pair', id: message.id as number };
  }
}

export function desktopChannel(port: Port = process as unknown as Port) {
  if (!port.send) throw new Error('The desktop service needs its IPC channel');
  // The channel must not keep a stopped service alive.
  port.channel?.unref();
  let stop: (() => void) | undefined;
  let pair: () => string | undefined = () => undefined;
  let stopped = false;
  const requestStop = () => {
    stopped = true;
    stop?.();
  };
  // Resolves once the message is written, so a failure report survives the process exit that follows.
  const post = (message: ServiceMessage) => new Promise<void>((resolve) => {
    if (port.connected === false) { resolve(); return; }
    try { port.send!(message, () => resolve()); }
    catch { resolve(); /* The shell has gone away; the disconnect handler stops the service. */ }
  });
  const onMessage = (value: unknown) => {
    const message = shellMessage(value);
    if (message?.type === 'stop') requestStop();
    else if (message?.type === 'pair') {
      const url = pair();
      void post(url ? { type: 'pair', id: message.id, url } : { type: 'pair', id: message.id });
    }
  };
  port.on('message', onMessage);
  // A shell that crashed or was killed closes the pipe; the service then stops by itself.
  port.on('disconnect', requestStop);
  return {
    ready: (url: string) => post({ type: 'ready', url }),
    reopen: () => post({ type: 'reopen' }),
    busy: () => post({ type: 'busy' }),
    failed: (message: string, startup?: StartupStatus) => post({ type: 'failed', message, ...(startup && { startup }) }),
    attention: (update: DesktopUpdate) => post({ type: 'attention', update }),
    attach(onStop: () => void, currentPair: () => string | undefined) {
      stop = onStop;
      pair = currentPair;
      if (stopped || port.connected === false) onStop();
    },
    close() {
      port.removeListener('message', onMessage);
      port.removeListener('disconnect', requestStop);
    },
  };
}
