import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { until, waitForExit } from '../../scripts/phase0/probe-http.ts';

export async function chromium(profile: string) {
  const binary = process.env.OEP_TEST_BROWSER || [
    join(process.env['ProgramFiles(x86)']!, 'Microsoft/Edge/Application/msedge.exe'),
    join(process.env.ProgramFiles!, 'Google/Chrome/Application/chrome.exe'),
  ].find(existsSync);
  if (!binary) throw new Error('Chromium browser unavailable');
  // Keep test downloads inside the disposable profile instead of the user's Downloads folder.
  const downloads = join(profile, 'downloads');
  mkdirSync(join(profile, 'Default'), { recursive: true });
  mkdirSync(downloads, { recursive: true });
  const preferences = join(profile, 'Default', 'Preferences');
  if (!existsSync(preferences)) {
    writeFileSync(preferences, JSON.stringify({ download: { default_directory: downloads, prompt_for_download: false, directory_upgrade: true },
      savefile: { default_directory: downloads } }));
  }
  const browser = spawn(binary, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
    '--no-first-run', '--disable-background-networking', '--window-size=1280,900', 'about:blank'],
  { windowsHide: true, stdio: 'ignore' });
  const exited = Promise.withResolvers<void>();
  browser.once('exit', () => exited.resolve());
  browser.once('error', () => exited.resolve());
  const sockets = new Set<WebSocket>();
  const close = async () => {
    for (const socket of sockets) socket.close();
    browser.kill();
    await waitForExit(exited.promise, 5_000);
  };
  try {
    const devtools = join(profile, 'DevToolsActivePort');
    const port = await until(async () => {
      try { return Number(readFileSync(devtools, 'utf8').split(/\r?\n/)[0]) || undefined; }
      catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        // Chromium can briefly lock the port file while publishing it on Windows.
        if (code !== 'ENOENT' && code !== 'EBUSY') throw error;
        return undefined;
      }
    });
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json() as
      { type: string; webSocketDebuggerUrl: string }[];
    const url = targets.find((target) => target.type === 'page')?.webSocketDebuggerUrl;
    if (!url) throw new Error('Chromium page unavailable');
    const socket = new WebSocket(url);
    sockets.add(socket);
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener('open', () => resolve(), { once: true });
      socket.addEventListener('error', () => reject(new Error('Chromium debugger connection failed')), { once: true });
    });
    const pending = new Map<number, ReturnType<typeof Promise.withResolvers<unknown>>>();
    let sequence = 0;
    socket.addEventListener('message', (event) => {
      const { id, result, error } = JSON.parse(String(event.data));
      const request = pending.get(id);
      if (!request) return;
      pending.delete(id);
      if (error) request.reject(new Error('Chromium command failed'));
      else request.resolve(result);
    });
    socket.addEventListener('close', () => {
      for (const request of pending.values()) request.reject(new Error('Chromium debugger closed'));
      pending.clear();
    });
    async function command<T>(method: string, params: object = {}, deadline?: AbortSignal, sessionId?: string) {
      deadline?.throwIfAborted();
      const id = ++sequence;
      const result = Promise.withResolvers<unknown>();
      pending.set(id, result);
      const timedOut = new Error(`Chromium command timed out: ${method}`);
      const abort = () => result.reject(deadline?.reason ?? timedOut);
      const timeout = deadline ? undefined : setTimeout(abort, 10_000);
      deadline?.addEventListener('abort', abort, { once: true });
      try {
        socket.send(JSON.stringify({ id, method, params, sessionId }));
        return await result.promise as T;
      } finally {
        pending.delete(id);
        clearTimeout(timeout);
        deadline?.removeEventListener('abort', abort);
      }
    }
    async function evaluate<T>(expression: string, deadline?: AbortSignal) {
      const { result, exceptionDetails } = await command<{ result: { value: T }; exceptionDetails?: unknown }>(
        'Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, deadline);
      if (exceptionDetails) throw new Error('Browser evaluation failed');
      return result.value;
    }
    return { command, evaluate, close: async () => {
      // Edge can hand the profile off to another process on Windows. Close the
      // browser that owns the debugging session before releasing our child.
      try { await command('Browser.close', {}); }
      catch { /* The browser may close the socket before acknowledging. */ }
      finally { await close(); }
    },
      ready: (expression: string, timeout = 12_000) => until(async (deadline) => {
        // A reload or navigation can destroy the execution context mid-evaluation; treat that as "not ready yet".
        try { return await evaluate<boolean>(expression, deadline) || undefined; }
        catch (error) {
          if (error instanceof Error && ['Chromium command failed', 'Browser evaluation failed'].includes(error.message)) return undefined;
          throw error;
        }
      }, timeout).catch((cause) => { throw new Error('Browser condition timed out: ' + expression, { cause }); }),
    };
  } catch (error) {
    await close();
    throw error;
  }
}
