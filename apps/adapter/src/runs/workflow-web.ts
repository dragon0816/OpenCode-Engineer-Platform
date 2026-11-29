// Website steps of generated Workflows (design D6, `oep/browser-operate@1.1.0`).
// - The Workflow declares an origin allowlist (exact scheme, host and port) that the owner approves at install review.
// - The step runs the browser-operate action engine in a tab of OEP's dedicated Edge under the 'allowlist' policy:
//   the Edge proxy reaches only the declared origins, and the tab's request guard refuses every request, redirect and
//   navigation to another origin or to a non-HTTP scheme such as file://. Private and loopback hosts work only when declared.
// - A sign-in or human check is handed to the owner through the dedicated Edge's existing hand-off; the step then fails
//   with a fixed code and the owner runs the Workflow again after signing in.
// - Steps that can send data need a checkpoint consent (checked in checkWorkflow) and are only planned in a preview.
import type { EdgeLease, EdgeTab, HandoffKind, WebEdge } from '../../../launcher/src/web-edge.ts';
import { edgeOriginKey, handoffProbe, WebEdgeError } from '../../../launcher/src/web-edge.ts';
import { HttpError } from '../http/errors.ts';
import { BrowserOperateError, operateInTab, type BrowserAction, type BrowserScript } from './browser-operate.ts';
import type { WebOrigin } from './workflow-web-origins.ts';

export type WebStepResult = { tables: Record<string, Record<string, string>[]>; pages: Record<string, number>; finalUrl: string;
  blocked: number };

const actionTimeoutMs = 30_000;
const handoffActions = new Set<BrowserAction['do']>(['open', 'click', 'click_wait_network', 'reload']);
export const webBlocked = (reason: string, action?: number) =>
  new HttpError(422, 'workflow-web-blocked', { reason, ...(action !== undefined && { action }) });

/** Refuses every request of the tab outside the allowlist. Returns a counter of refused requests (never their URLs). */
async function guard(tab: EdgeTab, lease: EdgeLease, edge: WebEdge, keys: ReadonlySet<string>) {
  const blocked = { count: 0 };
  tab.listen<{ requestId: string; request: { url: string; headers: Record<string, string> } }>('Fetch.requestPaused', event => {
    const url = URL.parse(event.request.url);
    const deny = (kind: 'scheme' | 'address' | 'resource') => {
      blocked.count++;
      edge.report(kind, event.request.url.slice(0, 300));
      void tab.send('Fetch.failRequest', { requestId: event.requestId, errorReason: 'BlockedByClient' }).catch(() => {});
    };
    if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) return deny('scheme');
    if (!keys.has(edgeOriginKey(url))) return deny('address');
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

/** Runs one website step. `submit` is true when the step can send data; the caller checks the consent first. */
export async function runWebStep(edge: WebEdge | undefined, origins: readonly WebOrigin[], actions: BrowserAction[],
  values: Record<string, string>, signal: AbortSignal): Promise<WebStepResult> {
  if (!edge?.available()) throw new HttpError(503, 'workflow-web-unavailable');
  const keys = new Set(origins.map(origin => origin.key));
  // The engine's own checks compare page origins; the guard and proxy compare scheme, host and port exactly.
  const script: BrowserScript = { allowedOrigins: new Set(origins.map(origin => origin.origin)), identityOrigins: new Set(),
    headless: true, actionTimeoutMs, actions };
  try {
    return await edge.use('allowlist', signal, async lease => {
      const tab = await lease.tab();
      const blocked = await guard(tab, lease, edge, keys);
      let handedOff = false;
      try {
        const result = await operateInTab({ browser: lease.browser, tab, script, values, signal,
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
        if (error instanceof BrowserOperateError) throw webBlocked(error.code, error.action);
        throw webBlocked('browser_action_failed');
      }
    }, keys);
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof WebEdgeError) {
      throw error.message === 'web-edge-handoff-pending' ? new HttpError(409, 'workflow-web-handoff') : new HttpError(503, 'workflow-web-unavailable');
    }
    throw error;
  }
}
