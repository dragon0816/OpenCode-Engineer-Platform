import { spawn } from 'node:child_process';
import { setTimeout as pause } from 'node:timers/promises';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

const loopback = [127, 0, 0, 1].join('.');
const prefix = 'oep-search-edge-';

export function edgeExecutable() {
  if (process.platform !== 'win32') return;
  return [process.env['ProgramFiles(x86)'], process.env.ProgramFiles].flatMap(directory =>
    directory ? [join(directory, 'Microsoft', 'Edge', 'Application', 'msedge.exe')] : []).find(existsSync);
}

type Message = { id?: number; error?: object; result?: unknown; method?: string; params?: unknown; sessionId?: string };

export function connection(socket: WebSocket, signal: AbortSignal) {
  let sequence = 0;
  const pending = new Map<number, ReturnType<typeof Promise.withResolvers<unknown>>>();
  const events = new Map<string, (params: unknown) => void>();
  const received = (event: MessageEvent) => {
    const { id, error, result, method, params, sessionId } = JSON.parse(String(event.data)) as Message;
    if (id !== undefined) {
      const reply = pending.get(id);
      if (error) reply?.reject(new Error('Edge command failed'));
      else reply?.resolve(result);
    }
    if (method) events.get((sessionId ?? '') + method)?.(params);
  };
  socket.addEventListener('message', received);
  const disconnected = () => {
    for (const reply of pending.values()) reply.reject(new Error('Edge disconnected'));
  };
  socket.addEventListener('close', disconnected, { once: true });
  async function command<T>(method: string, params: object = {}, sessionId?: string, deadline = signal) {
    deadline.throwIfAborted();
    const id = ++sequence;
    const reply = Promise.withResolvers<unknown>();
    const abort = () => reply.reject(deadline.reason);
    deadline.addEventListener('abort', abort, { once: true });
    pending.set(id, reply);
    try {
      socket.send(JSON.stringify({ id, method, params, sessionId }));
      return await reply.promise as T;
    } finally {
      deadline.removeEventListener('abort', abort);
      pending.delete(id);
    }
  }
  return { command,
    on<T>(sessionId: string, method: string, handle: (params: T) => void) {
      events.set(sessionId + method, handle as (params: unknown) => void);
    },
    async close() {
      events.clear();
      socket.removeEventListener('message', received);
      const closed = Promise.withResolvers<void>();
      socket.addEventListener('close', () => closed.resolve(), { once: true });
      if (socket.readyState !== WebSocket.OPEN) return;
      // Edge may relaunch under another PID on Windows. Close the browser via its CDP socket.
      socket.send(JSON.stringify({ id: ++sequence, method: 'Browser.close' }));
      await Promise.race([closed.promise, pause(1_500, undefined, { ref: false })]);
      socket.close();
    },
  };
}

export async function connect(profile: string, signal: AbortSignal) {
  for (;;) {
    signal.throwIfAborted();
    try {
      const [port, endpoint] = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).trim().split(/\r?\n/);
      if (/^\d{1,5}$/.test(port) && Number(port) > 0 && Number(port) < 65_536 &&
          /^\/devtools\/browser\/[a-f\d-]{36}$/.test(endpoint)) {
        const socket = new WebSocket(`ws://${loopback}:${port}${endpoint}`);
        const opened = Promise.withResolvers<WebSocket>();
        const abort = () => opened.reject(signal.reason);
        signal.addEventListener('abort', abort, { once: true });
        socket.addEventListener('open', () => opened.resolve(socket), { once: true });
        socket.addEventListener('error', () => opened.reject(new Error('Edge could not start CDP')), { once: true });
        try { return await opened.promise; }
        catch (error) { socket.close(); throw error; }
        finally { signal.removeEventListener('abort', abort); }
      }
    } catch (error) {
      if (!['ENOENT', 'EBUSY'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
    }
    await pause(50, undefined, { signal });
  }
}

export async function withEdge<T>(binary: string, network: string[], signal: AbortSignal,
  use: (browser: ReturnType<typeof connection>) => Promise<T>) {
  signal.throwIfAborted();
  const directory = await realpath(tmpdir());
  const profile = await mkdtemp(join(directory, prefix));
  const env = Object.fromEntries(['SystemRoot', 'WINDIR', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA',
    'ProgramFiles', 'ProgramFiles(x86)', 'ProgramData', 'TEMP', 'TMP'].map(name => [name, process.env[name]]));
  const child = spawn(binary, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-extensions',
    '--disable-component-update', '--disable-sync', '--disable-quic', '--dns-prefetch-disable', '--auth-server-allowlist=',
    // Client hints can restart the same navigation before CDP receives the results response.
    '--disable-features=AcceptCHFrame,CriticalClientHint',
    ...network, 'about:blank'], { windowsHide: true, stdio: 'ignore', env });
  const failed = new AbortController();
  child.once('error', () => failed.abort(new Error('Edge could not launch')));
  child.once('exit', code => { if (code) failed.abort(new Error('Edge could not launch')); });
  const deadline = AbortSignal.any([signal, failed.signal]);
  let browser: ReturnType<typeof connection> | undefined;
  try {
    browser = connection(await connect(profile, deadline), deadline);
    return await use(browser);
  } finally {
    try {
      if (!browser && !failed.signal.aborted) {
        // A turn can end before Edge has published its socket.
        const cleanup = AbortSignal.timeout(1_500);
        browser = connection(await connect(profile, cleanup), cleanup);
      }
      await browser?.close();
    } catch { /* The socket can close while Edge is stopping. */ }
    finally {
      child.kill();
      if (dirname(profile) === directory && basename(profile).startsWith(prefix)) {
        await rm(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 }).catch(() => {});
      }
    }
  }
}
