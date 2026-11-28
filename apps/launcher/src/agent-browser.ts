import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { webReadMaxText, webURL, WebReadError } from '../../adapter/src/opencode/web-read.ts';
import { guardTab } from './rendered-read.ts';
import { handoffProbe, WebEdgeError, type EdgeLease, type EdgeTab, type HandoffKind, type WebEdge } from './web-edge.ts';

// General browsing for agents on OEP's dedicated Edge (agent-browser and web-test Skills, DECISIONS 2026-11-28).
// - No site allowlist, but model-driven browsing reaches only public addresses through the dedicated Edge's proxy.
// - Clicks are native mouse events at a hit-tested point, as in oep/browser-operate. Selectors and values are JSON data;
//   no caller JavaScript runs in the page.
// - A control that submits data to a site (a POST form, or a button labelled buy, post, send and similar) is never
//   pressed by click or Enter. The agent must use the submit action, which needs the owner's approval for that site and
//   control. CAPTCHAs and sign-in walls go to the owner.
// - Each action has a 15 s limit. Between actions the agent's tab may not load anything.

export type BrowserTarget = { ref: string } | { css: string } | { label: string; kind?: 'field' | 'button' | 'link' | 'any' };
export type BrowserCall = {
  action: 'open' | 'read' | 'snapshot' | 'click' | 'fill' | 'scroll' | 'press' | 'screenshot' | 'submit' | 'close';
  url?: string; ref?: string; css?: string; label?: string; kind?: 'field' | 'button' | 'link' | 'any'; value?: string;
  key?: string; direction?: 'up' | 'down'; approval?: string;
};
export type TestStep = { do: 'open' | 'click' | 'fill' | 'press' | 'scroll' | 'wait' | 'submit'; url?: string; ref?: string; css?: string;
  label?: string; kind?: 'field' | 'button' | 'link' | 'any'; value?: string; key?: string; direction?: 'up' | 'down'; ms?: number };
export type TestCheck = { text?: string; absent?: string; css?: string; label?: string; kind?: 'field' | 'button' | 'link' | 'any';
  visible?: boolean; url?: string; title?: string };
export type WebTestCall = { url: string; steps?: TestStep[]; expect?: TestCheck[]; screenshots?: 'end' | 'each' | 'none'; approval?: string };
/** A submit the owner approved, bound to one site and one control label. */
export type ApprovedSubmit = { origin: string; control: string };
export type Evidence = { path: string; bytes: number; sha256: string };

const actionMs = 15_000;
const testMs = 60_000;
const excerpt = 1_500;
const snapshotLimit = 250;
const kinds = ['field', 'button', 'link', 'any'];
const keys: Record<string, { code: string; keyCode: number; text?: string }> = {
  Enter: { code: 'Enter', keyCode: 13, text: '\r' }, Tab: { code: 'Tab', keyCode: 9 }, Escape: { code: 'Escape', keyCode: 27 },
  Backspace: { code: 'Backspace', keyCode: 8 }, ArrowDown: { code: 'ArrowDown', keyCode: 40 }, ArrowUp: { code: 'ArrowUp', keyCode: 38 },
  ArrowLeft: { code: 'ArrowLeft', keyCode: 37 }, ArrowRight: { code: 'ArrowRight', keyCode: 39 },
  PageDown: { code: 'PageDown', keyCode: 34 }, PageUp: { code: 'PageUp', keyCode: 33 },
};
const actions = new Set(['open', 'read', 'snapshot', 'click', 'fill', 'scroll', 'press', 'screenshot', 'submit', 'close']);
const stepKinds = new Set(['open', 'click', 'fill', 'press', 'scroll', 'wait', 'submit']);
const interesting = new Set(['link', 'button', 'textbox', 'searchbox', 'combobox', 'listbox', 'checkbox', 'radio', 'switch', 'tab',
  'menuitem', 'option', 'heading', 'slider', 'spinbutton']);

const text = (value: unknown, max: number) => typeof value === 'string' && value.length > 0 && value.length <= max && value.isWellFormed();
const only = (value: Record<string, unknown>, names: string[]) => Object.keys(value).every(name => names.includes(name));
const targetKeys = ['ref', 'css', 'label', 'kind'];

function targetValid(value: Record<string, unknown>, required: boolean) {
  const given = ['ref', 'css', 'label'].filter(name => value[name] !== undefined);
  if (given.length > 1 || required && !given.length) return false;
  return (value.ref === undefined || typeof value.ref === 'string' && /^e\d{1,12}$/.test(value.ref)) &&
    (value.css === undefined || text(value.css, 512)) && (value.label === undefined || text(value.label, 120)) &&
    (value.kind === undefined || value.label !== undefined && kinds.includes(String(value.kind)));
}

/** Validates an agent-browser call. Values stay data; nothing here is evaluated as code. */
export function browserArgs(args: Record<string, unknown>): args is Record<string, unknown> & BrowserCall {
  const action = String(args.action);
  if (!actions.has(action) || !only(args, ['action', 'url', 'value', 'key', 'direction', 'approval', ...targetKeys])) return false;
  const needsTarget = ['click', 'fill', 'submit'].includes(action);
  return targetValid(args, needsTarget) && (needsTarget || targetKeys.every(name => args[name] === undefined)) &&
    (action === 'open' ? text(args.url, 2048) : args.url === undefined) &&
    (action === 'fill' ? typeof args.value === 'string' && args.value.length <= 2_000 && args.value.isWellFormed() : args.value === undefined) &&
    (action === 'press' ? typeof args.key === 'string' && Object.hasOwn(keys, args.key) : args.key === undefined) &&
    (action === 'scroll' ? args.direction === undefined || args.direction === 'up' || args.direction === 'down' : args.direction === undefined) &&
    (args.approval === undefined || action === 'submit' && typeof args.approval === 'string' && /^[A-Z0-9]{6}$/.test(args.approval));
}

/** Validates a web-test call: an opening URL, up to 30 steps and up to 30 checks. */
export function webTestArgs(args: Record<string, unknown>): args is Record<string, unknown> & WebTestCall {
  if (!only(args, ['url', 'steps', 'expect', 'screenshots', 'approval']) || !text(args.url, 2048)) return false;
  const steps = args.steps ?? [];
  const checks = args.expect ?? [];
  if (!Array.isArray(steps) || steps.length > 30 || !Array.isArray(checks) || checks.length > 30 || !steps.length && !checks.length) return false;
  const stepsValid = steps.every(item => {
    const step = item && typeof item === 'object' && !Array.isArray(item) ? item as Record<string, unknown> : undefined;
    if (!step || !stepKinds.has(String(step.do)) || !only(step, ['do', 'url', 'value', 'key', 'direction', 'ms', ...targetKeys])) return false;
    const kind = String(step.do);
    const needsTarget = ['click', 'fill', 'submit'].includes(kind);
    return targetValid(step, needsTarget) && (needsTarget || targetKeys.every(name => step[name] === undefined)) &&
      (kind === 'open' ? text(step.url, 2048) : step.url === undefined) &&
      (kind === 'fill' ? typeof step.value === 'string' && step.value.length <= 2_000 : step.value === undefined) &&
      (kind === 'press' ? typeof step.key === 'string' && Object.hasOwn(keys, step.key) : step.key === undefined) &&
      (kind === 'scroll' ? step.direction === undefined || ['up', 'down'].includes(String(step.direction)) : step.direction === undefined) &&
      (kind === 'wait' ? Number.isInteger(step.ms) && Number(step.ms) >= 100 && Number(step.ms) <= 10_000 : step.ms === undefined);
  });
  const checksValid = checks.every(item => {
    const check = item && typeof item === 'object' && !Array.isArray(item) ? item as Record<string, unknown> : undefined;
    if (!check || !only(check, ['text', 'absent', 'css', 'label', 'kind', 'visible', 'url', 'title'])) return false;
    const given = ['text', 'absent', 'css', 'label', 'url', 'title'].filter(name => check[name] !== undefined);
    return given.length === 1 && ['text', 'absent', 'css', 'label', 'url', 'title'].every(name =>
      check[name] === undefined || text(check[name], 500)) &&
      (check.kind === undefined || check.label !== undefined && kinds.includes(String(check.kind))) &&
      (check.visible === undefined || typeof check.visible === 'boolean' && (check.css !== undefined || check.label !== undefined));
  });
  return stepsValid && checksValid && (args.screenshots === undefined || ['end', 'each', 'none'].includes(String(args.screenshots))) &&
    (args.approval === undefined || typeof args.approval === 'string' && /^[A-Z0-9]{6}$/.test(args.approval));
}

export function testSubmits(call: WebTestCall) {
  return (call.steps ?? []).some(step => step.do === 'submit');
}

// Shared page helpers. They run in the page with caller values passed as JSON arguments.
const naming = String.raw`
  const clean = value => String(value ?? '').replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
  const short = value => clean(value).slice(0, 120);
  const visible = element => element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden';
  const name = element => {
    const ids = element.getAttribute('aria-labelledby');
    if (ids) {
      const labelled = ids.split(/\s+/).map(id => document.getElementById(id)).filter(Boolean).map(node => node.innerText).join(' ');
      if (clean(labelled)) return short(labelled);
    }
    if (clean(element.getAttribute('aria-label'))) return short(element.getAttribute('aria-label'));
    if (element.labels && element.labels.length) {
      const labels = [...element.labels].map(label => label.innerText).join(' ');
      if (clean(labels)) return short(labels);
    }
    if (element.matches('input[type=button], input[type=submit], input[type=reset]') && clean(element.value)) return short(element.value);
    if (!element.matches('input, select, textarea') && clean(element.innerText)) return short(element.innerText);
    for (const attribute of ['alt', 'title', 'placeholder', 'name']) {
      if (clean(element.getAttribute(attribute))) return short(element.getAttribute(attribute));
    }
    return '';
  };`;
const finder = String.raw`(target) => {${naming}
  const kinds = {
    field: 'input:not([type=hidden]), select, textarea, [contenteditable=true]',
    button: 'button, input[type=submit], input[type=button], input[type=image], [role=button]',
    link: 'a[href]',
    any: 'a[href], button, input:not([type=hidden]), select, textarea, [role=button], [role=link], [role=option], [role=tab], [role=menuitem]',
  };
  let list;
  try {
    list = target.css ? [...document.querySelectorAll(target.css)]
      : [...document.querySelectorAll(kinds[target.kind || 'any'])].filter(element => name(element).toLowerCase() === short(target.label).toLowerCase());
  } catch { return 'invalid'; }
  list = list.filter(visible);
  if (!list.length) return 'missing';
  if (list.length > 1) return 'ambiguous';
  return list[0];
}`;
// Called on the element. Finds a clickable point and whether pressing it would send data to the site.
const inspect = String.raw`function () {${naming}
  const element = this;
  if (!(element instanceof Element)) return { status: 'missing' };
  if (element.disabled || element.getAttribute('aria-disabled') === 'true') return { status: 'disabled' };
  element.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
  const box = element.getBoundingClientRect();
  if (box.width <= 0 || box.height <= 0) return { status: 'missing' };
  const x = box.left + box.width / 2;
  const y = box.top + box.height / 2;
  const top = document.elementFromPoint(x, y);
  const label = name(element);
  const form = element.form || element.closest('form');
  const type = (element.getAttribute('type') || '').toLowerCase();
  const submitControl = element.tagName === 'BUTTON' && (type === '' || type === 'submit') && Boolean(form) ||
    element.tagName === 'INPUT' && (type === 'submit' || type === 'image');
  const method = form ? (form.getAttribute('method') || 'get').toLowerCase() : 'get';
  const words = /\b(?:submit|send|post|publish|buy|purchase|order|checkout|check out|pay|place order|confirm|sign up|register|delete|remove|transfer|reply|comment|tweet|subscribe|book|reserve)\b|送出|提交|發布|發表|張貼|購買|結帳|付款|下單|確認|註冊|刪除|移除|轉帳|回覆|留言|傳送|訂閱|預訂|預約/i;
  const submits = submitControl && method !== 'get' || words.test(label);
  return { status: top && (top === element || element.contains(top)) ? 'ok' : 'obscured', x, y, label, submits,
    field: element.matches('input, select, textarea, [contenteditable=true]') };
}`;
const fill = String.raw`function (value) {
  const element = this;
  element.focus();
  if (element.isContentEditable) { element.textContent = value; element.dispatchEvent(new Event('input', { bubbles: true })); return 'ok'; }
  if (!element.matches('input, select, textarea')) return 'not_field';
  const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype
    : element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
  if (setter) setter.call(element, value); else element.value = value;
  element.dispatchEvent(new Event('input', { bubbles: true }));
  element.dispatchEvent(new Event('change', { bubbles: true }));
  return 'ok';
}`;
const enterSubmits = String.raw`(() => {
  const element = document.activeElement;
  const form = element && (element.form || element.closest && element.closest('form'));
  if (!form || element.tagName === 'TEXTAREA') return false;
  return (form.getAttribute('method') || 'get').toLowerCase() !== 'get';
})()`;
const pageText = String.raw`(() => ({ title: document.title || '', url: location.href,
  text: document.body ? document.body.innerText.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, 200000) : '',
  ready: document.readyState }))()`;
const checkProgram = String.raw`(check) => {${naming}
  const body = document.body ? document.body.innerText : '';
  if (check.text !== undefined) return { ok: body.toLowerCase().includes(check.text.toLowerCase()) };
  if (check.absent !== undefined) return { ok: !body.toLowerCase().includes(check.absent.toLowerCase()) };
  if (check.url !== undefined) return { ok: location.href.includes(check.url), detail: location.origin + location.pathname };
  if (check.title !== undefined) return { ok: document.title.toLowerCase().includes(check.title.toLowerCase()), detail: document.title.slice(0, 120) };
  const found = (${finder})(check.label !== undefined ? { label: check.label, kind: check.kind } : { css: check.css });
  const shown = typeof found !== 'string';
  if (found === 'invalid') return { ok: false, detail: 'invalid selector' };
  if (found === 'ambiguous') return { ok: check.visible !== false, detail: 'several matches' };
  return { ok: check.visible === false ? !shown : shown, detail: shown ? 'visible' : 'not visible' };
}`;

class ActionError extends Error {}
type Handed = { handoff: { kind: HandoffKind; url: string }; message: string };
type Session = { tab: EdgeTab; authorize: () => void; frame: string; loaded: Set<string> };

/** Agent browsing sessions in the dedicated Edge, one kept tab per conversation. */
export class AgentBrowser {
  private readonly edge: WebEdge;
  private readonly evidence: string;
  private readonly sessions = new Map<string, Session>();

  constructor(edge: WebEdge, evidence: string) {
    this.edge = edge;
    this.evidence = evidence;
  }

  available() { return this.edge.available(); }

  /** Runs one agent-browser action. A submit without a matching approval returns approvalRequired instead. */
  async act(conversation: string, call: BrowserCall, parent: AbortSignal, authorize: () => void, approved?: ApprovedSubmit) {
    if (call.action === 'close') {
      const session = this.sessions.get(conversation);
      this.sessions.delete(conversation);
      if (session) await this.edge.closeKept(session.tab.targetId);
      return { closed: true };
    }
    const signal = AbortSignal.any([parent, AbortSignal.timeout(actionMs)]);
    authorize();
    return this.run(signal, async lease => {
      let session = this.sessions.get(conversation);
      if (session && !this.edge.keptTab(session.tab.targetId)) session = undefined;
      if (!session) {
        if (call.action !== 'open') throw new ActionError('browser-no-page');
        session = await this.session(lease);
        this.sessions.set(conversation, session);
      }
      session.authorize = authorize;
      try { return await this.perform(lease, session, call, signal, approved); }
      finally {
        // Between actions the agent's tab may not load anything.
        session.authorize = () => { throw new WebReadError('web-unavailable'); };
      }
    });
  }

  /** Opens a page in a fresh tab, performs the steps and evaluates the checks. Returns a pass or fail report. */
  async test(call: WebTestCall, parent: AbortSignal, authorize: () => void, approved?: ApprovedSubmit) {
    const started = performance.now();
    const signal = AbortSignal.any([parent, AbortSignal.timeout(testMs)]);
    authorize();
    return this.run(signal, async lease => {
      const session = await this.session(lease, false);
      session.authorize = authorize;
      const steps: { index: number; do: string; ok: boolean; error?: string }[] = [];
      const checks: { index: number; check: string; ok: boolean; detail?: string }[] = [];
      const screenshots: (Evidence & { after: string })[] = [];
      const shoot = async (after: string) => screenshots.push({ ...await this.screenshot(session.tab), after });
      let handoff: Handed | undefined;
      const open = await this.perform(lease, session, { action: 'open', url: call.url }, signal);
      handoff = 'handoff' in open ? open : undefined;
      if (call.screenshots === 'each' && !handoff) await shoot('open');
      for (const [index, step] of (call.steps ?? []).entries()) {
        if (handoff) break;
        const stepSignal = AbortSignal.any([signal, AbortSignal.timeout(actionMs)]);
        try {
          if (step.do === 'wait') await delay(step.ms!, undefined, { signal: stepSignal });
          else {
            const { do: kind, ...rest } = step;
            const result = await this.perform(lease, session, { ...rest, action: kind } as BrowserCall, stepSignal, approved);
            if ('approvalRequired' in result) throw new ActionError('browser-submit-needs-approval');
            if ('handoff' in result) handoff = result;
          }
          steps.push({ index, do: step.do, ok: true });
        } catch (error) {
          steps.push({ index, do: step.do, ok: false, error: actionCode(error) });
          break;
        }
        if (call.screenshots === 'each' && !handoff) await shoot(`step ${index + 1}`);
      }
      if (!handoff && steps.every(step => step.ok)) {
        for (const [index, check] of (call.expect ?? []).entries()) {
          const { result } = await session.tab.send<{ result: { value?: { ok: boolean; detail?: string } } }>('Runtime.evaluate',
            { expression: `(${checkProgram})(${JSON.stringify(check)})`, returnByValue: true, timeout: 2_000 });
          checks.push({ index, check: describeCheck(check), ok: Boolean(result.value?.ok),
            ...(result.value?.detail && { detail: result.value.detail }) });
        }
      }
      if (call.screenshots !== 'none' && call.screenshots !== 'each' && !handoff) await shoot('end');
      const page = await this.page(session.tab);
      const passed = !handoff && steps.length === (call.steps ?? []).length && steps.every(step => step.ok) && checks.every(check => check.ok);
      return { status: passed ? 'pass' as const : 'fail' as const, url: call.url, finalUrl: page.url, title: page.title,
        durationMs: Math.round(performance.now() - started), steps, checks, screenshots,
        ...(handoff && { handoff: handoff.handoff, message: handoff.message }) };
    });
  }

  async close() {
    for (const session of this.sessions.values()) await this.edge.closeKept(session.tab.targetId);
    this.sessions.clear();
  }

  private async run<T>(signal: AbortSignal, work: (lease: EdgeLease) => Promise<T>) {
    try { return await this.edge.use('public', signal, work); }
    catch (error) {
      if (error instanceof WebEdgeError) throw new ActionError(error.message === 'web-edge-handoff-pending' ? 'browser-handoff-pending' : 'browser-unavailable');
      throw error;
    }
  }

  private async session(lease: EdgeLease, keep = true): Promise<Session> {
    const tab = await lease.tab(keep);
    const session: Session = { tab, authorize: () => {}, frame: '', loaded: new Set() };
    const failed = (error: unknown) => { void error; };
    // Agent pages load images and fonts so screenshots look right. Address checks and authorization still apply.
    const guard = await guardTab(lease, tab, { mode: 'read' }, () => session.authorize(), (kind, url) => this.edge.report(kind, url),
      failed, false);
    session.frame = guard.mainFrame;
    tab.listen<{ frameId: string; name: string; loaderId: string }>('Page.lifecycleEvent', event => {
      if (event.frameId === session.frame) session.loaded.add(event.loaderId + ':' + event.name);
    });
    return session;
  }

  private async perform(lease: EdgeLease, session: Session, call: BrowserCall, signal: AbortSignal, approved?: ApprovedSubmit) {
    const { tab } = session;
    switch (call.action) {
      case 'open': {
        const url = webURL(call.url ?? '');
        if (!url) throw new ActionError('browser-public-url-required');
        session.authorize();
        const navigation = await tab.send<{ errorText?: string; loaderId?: string }>('Page.navigate', { url: url.href });
        if (navigation.errorText) throw new ActionError('browser-navigation-failed');
        await this.settle(session, signal, navigation.loaderId);
        return await this.detect(lease, tab) ?? await this.summary(tab);
      }
      case 'read': {
        const page = await this.page(tab);
        return { title: page.title, url: page.url, text: page.text.slice(0, webReadMaxText).toWellFormed(),
          truncated: page.text.length > webReadMaxText };
      }
      case 'snapshot': return this.snapshot(tab);
      case 'screenshot': return this.screenshot(tab);
      case 'scroll': {
        await tab.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 720, y: 450, deltaX: 0,
          deltaY: call.direction === 'up' ? -700 : 700 });
        await delay(400, undefined, { signal });
        return this.summary(tab);
      }
      case 'fill': {
        const { objectId, info } = await this.locate(tab, call);
        if (!info.field) throw new ActionError('browser-target-not-field');
        const { result } = await tab.send<{ result: { value?: string } }>('Runtime.callFunctionOn',
          { objectId, functionDeclaration: fill, arguments: [{ value: call.value ?? '' }], returnByValue: true });
        if (result.value !== 'ok') throw new ActionError('browser-target-not-field');
        return { filled: info.label || true };
      }
      case 'press': {
        if (call.key === 'Enter') {
          const { result } = await tab.send<{ result: { value?: boolean } }>('Runtime.evaluate', { expression: enterSubmits, returnByValue: true });
          // Enter in a form that sends data is a submit.
          if (result.value) throw new ActionError('browser-submit-needs-approval');
        }
        const key = keys[call.key!];
        for (const type of ['keyDown', 'keyUp']) {
          await tab.send('Input.dispatchKeyEvent', { type, key: call.key, code: key.code, windowsVirtualKeyCode: key.keyCode,
            nativeVirtualKeyCode: key.keyCode, ...(type === 'keyDown' && key.text && { text: key.text }) });
        }
        await this.settleAfterInput(session, signal);
        return await this.detect(lease, tab) ?? await this.summary(tab);
      }
      case 'click':
      case 'submit': {
        const { info } = await this.locate(tab, call);
        if (call.action === 'click' && info.submits) throw new ActionError('browser-submit-needs-approval');
        if (call.action === 'submit') {
          const { origin } = new URL((await this.page(tab)).url);
          // A web-test approval covers the submit steps on its own site; an agent approval covers one control.
          if (!approved || approved.origin !== origin || approved.control !== '*' && approved.control !== info.label) {
            return { approvalRequired: true as const, site: origin, control: info.label };
          }
        }
        for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
          await tab.send('Input.dispatchMouseEvent', { type, x: info.x, y: info.y, button: type === 'mouseMoved' ? 'none' : 'left',
            buttons: type === 'mousePressed' ? 1 : 0, clickCount: type === 'mouseMoved' ? 0 : 1 });
        }
        await this.settleAfterInput(session, signal);
        return await this.detect(lease, tab) ?? { ...await this.summary(tab), ...(call.action === 'submit' && { submitted: true }) };
      }
    }
    throw new ActionError('browser-action-invalid');
  }

  private async locate(tab: EdgeTab, call: Pick<BrowserCall, 'ref' | 'css' | 'label' | 'kind'>) {
    let objectId: string | undefined;
    if (call.ref) {
      try {
        ({ object: { objectId } } = await tab.send<{ object: { objectId: string } }>('DOM.resolveNode',
          { backendNodeId: Number(call.ref.slice(1)) }));
      } catch { throw new ActionError('browser-target-missing'); }
    } else {
      const target = call.css ? { css: call.css } : { label: call.label, kind: call.kind };
      const { result } = await tab.send<{ result: { objectId?: string; value?: string } }>('Runtime.evaluate',
        { expression: `(${finder})(${JSON.stringify(target)})`, returnByValue: false });
      if (!result.objectId) throw new ActionError(`browser-target-${result.value ?? 'missing'}`);
      objectId = result.objectId;
    }
    const { result } = await tab.send<{ result: { value?: { status: string; x: number; y: number; label: string; submits: boolean;
      field: boolean } } }>('Runtime.callFunctionOn', { objectId, functionDeclaration: inspect, returnByValue: true });
    const info = result.value;
    if (!info) throw new ActionError('browser-target-missing');
    if (info.status !== 'ok') throw new ActionError(`browser-target-${info.status}`);
    return { objectId: objectId!, info };
  }

  /** A CAPTCHA, human check or sign-in wall goes to the owner. */
  private async detect(lease: EdgeLease, tab: EdgeTab): Promise<Handed | undefined> {
    const { result } = await tab.send<{ result: { value?: { kind: string } } }>('Runtime.evaluate',
      { expression: handoffProbe, returnByValue: true, timeout: 1_000 });
    const kind = result.value?.kind as HandoffKind | '';
    if (!kind) return;
    const page = await this.page(tab);
    const handoff = lease.handOff(kind, page.url);
    return { handoff: { kind: handoff.kind, url: handoff.url }, message: handoff.message.en + ' / ' + handoff.message['zh-TW'] };
  }

  private async page(tab: EdgeTab) {
    const { result } = await tab.send<{ result: { value?: { title: string; url: string; text: string; ready: string } } }>('Runtime.evaluate',
      { expression: pageText, returnByValue: true, timeout: 2_000 });
    if (!result.value) throw new ActionError('browser-page-unavailable');
    return result.value;
  }

  private async summary(tab: EdgeTab) {
    const page = await this.page(tab);
    const url = URL.parse(page.url);
    return { title: page.title.slice(0, 300), url: url ? url.origin + url.pathname + url.search : '',
      excerpt: page.text.slice(0, excerpt).toWellFormed() };
  }

  private async snapshot(tab: EdgeTab) {
    const page = await this.page(tab);
    const { nodes } = await tab.send<{ nodes: { ignored?: boolean; role?: { value?: string }; name?: { value?: string };
      value?: { value?: unknown }; backendDOMNodeId?: number; properties?: { name: string; value: { value?: unknown } }[] }[] }>(
      'Accessibility.getFullAXTree');
    const outline: string[] = [];
    for (const node of nodes) {
      const role = String(node.role?.value ?? '');
      if (node.ignored || !interesting.has(role) || !node.backendDOMNodeId) continue;
      const name = String(node.name?.value ?? '').replace(/\s+/g, ' ').trim().slice(0, 100);
      if (!name && role !== 'textbox' && role !== 'searchbox' && role !== 'combobox') continue;
      const level = node.properties?.find(property => property.name === 'level')?.value.value;
      const value = typeof node.value?.value === 'string' && node.value.value ? ` = "${node.value.value.slice(0, 60)}"` : '';
      outline.push(`[e${node.backendDOMNodeId}] ${role}${level ? ' ' + level : ''} "${name}"${value}`);
      if (outline.length >= snapshotLimit) break;
    }
    return { title: page.title.slice(0, 300), url: page.url, outline, text: page.text.slice(0, 4_000).toWellFormed(),
      truncated: outline.length >= snapshotLimit || page.text.length > 4_000 };
  }

  private async screenshot(tab: EdgeTab): Promise<Evidence> {
    const { data } = await tab.send<{ data: string }>('Page.captureScreenshot', { format: 'png' });
    const bytes = Buffer.from(data, 'base64');
    const folder = join(this.evidence, new Date().toISOString().slice(0, 10));
    mkdirSync(folder, { recursive: true });
    const path = join(folder, randomUUID() + '.png');
    writeFileSync(path, bytes, { flag: 'wx' });
    prune(this.evidence);
    return { path, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
  }

  private async settle(session: Session, signal: AbortSignal, loader?: string) {
    // Wait for the document to load or the network to calm down, then a short pause for script-rendered content.
    const until = performance.now() + actionMs - 1_000;
    while (performance.now() < until) {
      if (loader && (session.loaded.has(loader + ':load') || session.loaded.has(loader + ':networkAlmostIdle'))) break;
      if (!loader && (await this.page(session.tab).catch(() => undefined))?.ready === 'complete') break;
      await delay(150, undefined, { signal });
    }
    await delay(400, undefined, { signal });
  }

  private async settleAfterInput(session: Session, signal: AbortSignal) {
    await delay(300, undefined, { signal });
    for (let attempt = 0; attempt < 40; attempt++) {
      const page = await this.page(session.tab).catch(() => undefined);
      if (page?.ready === 'complete') break;
      await delay(150, undefined, { signal });
    }
    await delay(300, undefined, { signal });
  }
}

/** Keeps the evidence folder small: screenshots older than 14 days are removed. */
function prune(root: string) {
  const cutoff = new Date(Date.now() - 14 * 86_400_000).toISOString().slice(0, 10);
  try {
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (entry.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(entry.name) && entry.name < cutoff) {
        rmSync(join(root, entry.name), { recursive: true, force: true });
      }
    }
  } catch { /* Pruning is best effort. */ }
}

function describeCheck(check: TestCheck) {
  if (check.text !== undefined) return `text "${check.text.slice(0, 80)}"`;
  if (check.absent !== undefined) return `no text "${check.absent.slice(0, 80)}"`;
  if (check.url !== undefined) return `url contains "${check.url.slice(0, 80)}"`;
  if (check.title !== undefined) return `title contains "${check.title.slice(0, 80)}"`;
  const target = check.label !== undefined ? `${check.kind ?? 'element'} "${check.label}"` : `css ${check.css}`;
  return `${target} ${check.visible === false ? 'hidden' : 'visible'}`;
}

/** A short stable reason code for a failed action. */
export function actionCode(error: unknown) {
  if (error instanceof ActionError) return error.message;
  if (error instanceof WebReadError) return error.message;
  if ((error as Error)?.name === 'TimeoutError' || (error as Error)?.name === 'AbortError') return 'browser-timeout';
  return 'browser-action-failed';
}

export function isActionError(error: unknown) {
  return error instanceof ActionError;
}
