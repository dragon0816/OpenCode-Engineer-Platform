// Reads and drives an Application page frame (docs/design/APPLICATION_SELF_CONTAINED_UI.md) from a Chromium test. The
// frame is sandboxed with an opaque origin, so Chromium usually runs it out of process: the test attaches to its frame
// target. `evaluate` runs in the frame's own page world (its CSP applies, as for the page's code); `dom` runs in an
// isolated world for reading and clicking.
import { until } from '../../scripts/phase0/probe-http.ts';
import type { chromium } from './chromium.ts';

type Browser = Awaited<ReturnType<typeof chromium>>;
export type AppFrame = {
  evaluate<T>(expression: string): Promise<T>;
  dom<T>(expression: string): Promise<T>;
  ready(expression: string, timeout?: number): Promise<unknown>;
  detach(): Promise<unknown>;
  /** A debugger command for the frame's own target (DOM.setFileInputFiles on a field inside the page, for example). */
  command<T>(method: string, params?: object): Promise<T>;
};

async function attach(browser: Browser, marker: string): Promise<AppFrame | undefined> {
  await browser.command('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
  const { targetInfos } = await browser.command<{ targetInfos: { targetId: string; type: string; url: string }[] }>('Target.getTargets');
  for (const { targetId, url } of targetInfos.filter(({ type, url }) => type === 'iframe' && url.includes(marker))) {
    void url;
    const { sessionId } = await browser.command<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true });
    const { executionContextId } = await browser.command<{ executionContextId: number }>('Page.createIsolatedWorld',
      { frameId: targetId, worldName: 'application-check' }, undefined, sessionId);
    const run = async <T>(expression: string, contextId?: number) => {
      const reply = await browser.command<{ result: { value: T }; exceptionDetails?: { exception?: { description?: string } } }>('Runtime.evaluate',
        { expression, awaitPromise: true, returnByValue: true, ...(contextId && { contextId }) }, undefined, sessionId);
      if (reply.exceptionDetails) throw new Error('Frame evaluation failed: ' + (reply.exceptionDetails.exception?.description ?? ''));
      return reply.result.value;
    };
    const frame: AppFrame = {
      evaluate: expression => run(expression),
      dom: expression => run(expression, executionContextId),
      ready: (expression, timeout = 20_000) => until(async () => {
        try { return await run<boolean>(expression, executionContextId) || undefined; } catch { return undefined; }
      }, timeout).catch(cause => { throw new Error('Frame condition timed out: ' + expression, { cause }); }),
      detach: () => browser.command('Target.detachFromTarget', { sessionId }),
      command: (method, params = {}) => browser.command(method, params, undefined, sessionId),
    };
    return frame;
  }
}

/** The live page frame of `application`, once its document is up. Attach again after the frame reloads. */
export function applicationFrame(browser: Browser, application: string, timeout = 30_000) {
  return frameAt(browser, `/api/applications/${application}/ui/`, timeout, application);
}

/** The live frame whose URL contains `marker` (the SDK preview serves pages under /ui/). */
export async function frameAt(browser: Browser, marker: string, timeout = 30_000, label = marker) {
  return until(async () => {
    const frame = await attach(browser, marker);
    if (!frame) return undefined;
    try {
      if (await frame.dom<boolean>('document.readyState === "complete"')) return frame;
    } catch { /* The frame was replaced while attaching. */ }
    await frame.detach().catch(() => {});
    return undefined;
  }, timeout).catch(cause => { throw new Error('Application frame for ' + label + ' not found', { cause }); });
}
