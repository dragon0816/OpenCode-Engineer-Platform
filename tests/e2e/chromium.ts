import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { until, waitForExit } from '../../scripts/phase0/probe-http.ts';
import type { DebuggerRequest, DebuggerResponse } from './chromium-cdp.ts';

export async function chromium(profile: string, extraArgs: string[] = []) {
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
    '--no-first-run', '--disable-background-networking', '--window-size=1280,900', ...extraArgs, 'about:blank'],
  { windowsHide: true, stdio: 'ignore' });
  const exited = Promise.withResolvers<void>();
  browser.once('exit', () => exited.resolve());
  browser.once('error', () => exited.resolve());
  let debuggerWorker: Worker | undefined;
  const close = async () => {
    await debuggerWorker?.terminate();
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
    // The in-process adapter runs synchronous Windows checks after some browser actions.
    // Keep CDP replies and their command timers on an event loop those checks cannot block.
    const worker = new Worker(new URL('./chromium-cdp.ts', import.meta.url), { workerData: url, execArgv: [] });
    debuggerWorker = worker;
    const opened = Promise.withResolvers<void>();
    const pending = new Map<number, { result: ReturnType<typeof Promise.withResolvers<unknown>>; timedOut: Error }>();
    let disconnected: Error | undefined;
    let sequence = 0;
    const disconnect = (error: Error) => {
      disconnected ??= error;
      opened.reject(error);
      for (const { result } of pending.values()) result.reject(error);
      pending.clear();
    };
    worker.on('error', (cause) => disconnect(new Error('Chromium debugger connection failed', { cause })));
    worker.on('exit', () => disconnect(new Error('Chromium debugger closed')));
    worker.on('message', (message: DebuggerResponse) => {
      if (message.type !== 'reply') {
        if (message.type === 'open') opened.resolve();
        else disconnect(new Error(message.type === 'error' ? 'Chromium debugger connection failed' : 'Chromium debugger closed'));
        return;
      }
      const request = pending.get(message.id);
      if (!request) return;
      if (message.failure === 'timeout') request.result.reject(request.timedOut);
      else if (message.failure) request.result.reject(new Error('Chromium command failed'));
      else request.result.resolve(message.result);
    });
    await opened.promise;
    const post = (message: DebuggerRequest) => worker.postMessage(message);
    async function command<T>(method: string, params: object = {}, deadline?: AbortSignal, sessionId?: string) {
      deadline?.throwIfAborted();
      if (disconnected) throw disconnected;
      const id = ++sequence;
      const result = Promise.withResolvers<unknown>();
      const timedOut = new Error(`Chromium command timed out: ${method}`);
      pending.set(id, { result, timedOut });
      const abort = () => {
        post({ cancel: id });
        result.reject(deadline!.reason);
      };
      deadline?.addEventListener('abort', abort, { once: true });
      try {
        post({ id, payload: JSON.stringify({ id, method, params, sessionId }), timeoutMs: deadline ? undefined : 10_000 });
        return await result.promise as T;
      } finally {
        pending.delete(id);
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
