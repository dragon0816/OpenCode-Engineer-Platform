// Private parent-child channel between the Electron shell and the Node service.
// The shell starts the service with an inherited IPC pipe, so the pairing URL never
// appears on a command line, in a file or in a log.
import type { DesktopUpdate } from '../../adapter/src/runs/attention.ts';
import type { StartupStatus } from '../../../packages/contracts/src/startup.ts';
import type { PickerPurpose, ReferencePicker } from '../../adapter/src/runs/reference-picker.ts';
import { HttpError } from '../../adapter/src/http/errors.ts';

export type ServiceMessage =
  | { type: 'ready'; url: string }
  | { type: 'pair'; id: number; url?: string }
  | { type: 'pick-folder'; id: number; locale: 'en' | 'zh-TW'; purpose?: PickerPurpose }
  | { type: 'reopen' }
  | { type: 'busy' }
  | { type: 'failed'; message: string; startup?: StartupStatus }
  // The new-item count and generic alerts for the taskbar, tray and Windows notifications.
  | { type: 'attention'; update: DesktopUpdate };

export type ShellMessage = { type: 'stop' } | { type: 'pair'; id: number } | { type: 'picked-folder'; id: number; paths: string[] | null };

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
  if (message.type === 'picked-folder' && Number.isSafeInteger(message.id) && Object.keys(message).length === 3 &&
      (message.paths === null || Array.isArray(message.paths) && message.paths.length <= 1 &&
        message.paths.every(path => typeof path === 'string'))) {
    return { type: 'picked-folder', id: message.id as number, paths: message.paths as string[] | null };
  }
}

export function desktopChannel(port: Port = process as unknown as Port) {
  if (!port.send) throw new Error('The desktop service needs its IPC channel');
  // The channel must not keep a stopped service alive.
  port.channel?.unref();
  let stop: (() => void) | undefined;
  let pair: () => string | undefined = () => undefined;
  let stopped = false;
  let nextPick = 0;
  const picks = new Map<number, (paths?: string[]) => void>();
  const endPicks = () => { for (const finish of picks.values()) finish(); };
  const requestStop = () => {
    stopped = true;
    endPicks();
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
    } else if (message?.type === 'picked-folder') picks.get(message.id)?.(message.paths ?? undefined);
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
    pickFolder(locale: Parameters<ReferencePicker>[1], signal: AbortSignal, purpose?: PickerPurpose) {
      return new Promise<string[]>((resolve, reject) => {
        signal.throwIfAborted();
        const id = ++nextPick;
        const abort = () => finish();
        const finish = (paths?: string[]) => {
          picks.delete(id);
          clearTimeout(timer);
          signal.removeEventListener('abort', abort);
          if (paths) resolve(paths);
          else reject(new HttpError(503, 'reference-picker-unavailable'));
        };
        if (stopped || port.connected === false) { reject(new HttpError(503, 'reference-picker-unavailable')); return; }
        const timer = setTimeout(finish, 120_000);
        picks.set(id, finish);
        signal.addEventListener('abort', abort, { once: true });
        void post({ type: 'pick-folder', id, locale, ...(purpose && { purpose }) });
      });
    },
    attach(onStop: () => void, currentPair: () => string | undefined) {
      stop = onStop;
      pair = currentPair;
      if (stopped || port.connected === false) onStop();
    },
    close() {
      stopped = true;
      endPicks();
      port.removeListener('message', onMessage);
      port.removeListener('disconnect', requestStop);
    },
  };
}
