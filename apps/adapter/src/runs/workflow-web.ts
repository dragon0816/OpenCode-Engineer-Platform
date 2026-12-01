// Website steps of generated Workflows (`oep/browser-operate@1.1.0`).
// - Since the owner directive of 2026-11-30 a step may open any http or https site, intranet and private hosts included.
//   A Workflow may still list the sites it uses in `web.origins`; the list is shown in the install review for reference.
// - The step runs the browser-operate action engine in a tab of OEP's dedicated Edge under the 'open' policy. The tab's
//   request guard refuses only non-HTTP schemes such as file://, URLs with credentials and service workers.
// - A sign-in or human check is handed to the owner through the dedicated Edge's existing hand-off; the step then fails
//   with a fixed code and the owner runs the Workflow again after signing in.
// - Steps that send data run in a real run; a preview only plans them. An optional `consent` answer of false skips them.
import type { EdgeLease, EdgeTab, HandoffKind, WebEdge } from '../../../launcher/src/web-edge.ts';
import { handoffProbe, WebEdgeError } from '../../../launcher/src/web-edge.ts';
import { HttpError } from '../http/errors.ts';
import { BrowserOperateError, operateInTab, type ActionProgress, type BrowserAction, type BrowserScript } from './browser-operate.ts';
import { browserFailureDetail, detailParams, type BrowserFailureDetail } from './browser-actions.ts';

export type WebStepResult = { tables: Record<string, Record<string, string>[]>; pages: Record<string, number>; finalUrl: string;
  blocked: number };

export const webActionTimeoutMs = 30_000;
const handoffActions = new Set<BrowserAction['do']>(['open', 'click', 'click_wait_network', 'reload']);
export const webBlocked = (reason: string, action?: number, detail?: BrowserFailureDetail) =>
  new HttpError(422, 'workflow-web-blocked', { reason, ...(action !== undefined && { action }), ...detailParams(detail) });

/** The step failure for a browser error: its code, the action and what that action was doing (target, page, wait). */
export function webStepFailure(error: unknown, actions: readonly BrowserAction[], timeoutMs: number) {
  if (!(error instanceof BrowserOperateError)) return webBlocked('browser_action_failed');
  return webBlocked(error.code, error.action, browserFailureDetail(actions, error.action, timeoutMs, error.field, error.page));
}

/** Refuses non-HTTP schemes, credentials in URLs and service workers. Returns a counter of refused requests (never their URLs). */
async function guard(tab: EdgeTab, lease: EdgeLease, edge: WebEdge) {
  const blocked = { count: 0 };
  tab.listen<{ requestId: string; request: { url: string; headers: Record<string, string> } }>('Fetch.requestPaused', event => {
    const url = URL.parse(event.request.url);
    const deny = (kind: 'scheme' | 'address' | 'resource') => {
      blocked.count++;
      edge.report(kind, event.request.url.slice(0, 300));
      void tab.send('Fetch.failRequest', { requestId: event.requestId, errorReason: 'BlockedByClient' }).catch(() => {});
    };
    if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) return deny('scheme');
    if (event.request.headers['Service-Worker'] || event.request.headers['service-worker']) return deny('resource');
    void tab.send('Fetch.continueRequest', { requestId: event.requestId }).catch(() => {});
  });
  await tab.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
  lease.signal.throwIfAborted();
  return blocked;
}

/** Looks for a sign-in wall or human check on the page. When found, the owner gets the dedicated Edge window. */
async function handOffIfNeeded(tab: EdgeTab, lease: EdgeLease) {
  try {
    const { result } = await tab.send<{ result: { value?: { kind: string } } }>('Runtime.evaluate',
      { expression: handoffProbe, returnByValue: true, timeout: 2_000 });
    const kind = result.value?.kind;
    if (kind !== 'captcha' && kind !== 'sign-in') return false;
    const { frameTree } = await tab.send<{ frameTree: { frame: { url: string } } }>('Page.getFrameTree');
    lease.handOff(kind as HandoffKind, frameTree.frame.url);
    return true;
  } catch { return false; }
}

/** Runs one website step. */
export async function runWebStep(edge: WebEdge | undefined, actions: BrowserAction[],
  values: Record<string, string>, signal: AbortSignal, progress?: ActionProgress): Promise<WebStepResult> {
  if (!edge?.available()) throw new HttpError(503, 'workflow-web-unavailable');
  const script: BrowserScript = { allowedOrigins: new Set(), identityOrigins: new Set(), anyOrigin: true,
    headless: true, actionTimeoutMs: webActionTimeoutMs, actions };
  try {
    return await edge.use('open', signal, async lease => {
      const tab = await lease.tab();
      const blocked = await guard(tab, lease, edge);
      let handedOff = false;
      try {
        const result = await operateInTab({ browser: lease.browser, tab, script, values, signal, progress,
          afterAction: async (_index, action) => {
            if (handoffActions.has(action.do) && await handOffIfNeeded(tab, lease)) {
              handedOff = true;
              throw new BrowserOperateError('browser_sign_in_required');
            }
          } });
        return { ...result, blocked: blocked.count };
      } catch (error) {
        signal.throwIfAborted();
        if (!handedOff && error instanceof BrowserOperateError && await handOffIfNeeded(tab, lease)) handedOff = true;
        if (handedOff) throw new HttpError(409, 'workflow-web-handoff');
        throw webStepFailure(error, actions, webActionTimeoutMs);
      }
    });
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof WebEdgeError) {
      throw error.message === 'web-edge-handoff-pending' ? new HttpError(409, 'workflow-web-handoff') : new HttpError(503, 'workflow-web-unavailable');
    }
    throw error;
  }
}
