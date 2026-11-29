// Browser operation over raw CDP, modeled on dragon0816/agentic-engineering-platform's browser/operate@1.0.0
// (src/integrations/web_script.py, browser.py and network_barrier.py), used with the rights holder's permission.
// OEP differences: explicit origin and identity-provider allowlists, no page text in results or errors,
// JavaScript dialogs and popups fail fast, and the step deadline closes the browser.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { connect, connection } from '../../../launcher/src/edge-cdp.ts';

type Connection = ReturnType<typeof connection>;
export type BrowserTarget = { css: string } | { label: string; kind: 'field' | 'button' | 'link' | 'any' };
export type BrowserAction =
  | { do: 'open'; url: string }
  | { do: 'reload' }
  | { do: 'wait_for'; target: BrowserTarget; value?: string }
  | { do: 'ensure_visible'; target: BrowserTarget; trigger: BrowserTarget }
  | { do: 'click'; target: BrowserTarget }
  | { do: 'click_wait_network'; target: BrowserTarget }
  | { do: 'fill'; target: BrowserTarget; value: string }
  | { do: 'read_table'; table: string; header_table?: string; key_column: string; max_pages: number; max_rows: number;
    pagination?: { current: BrowserTarget; total: BrowserTarget; next: BrowserTarget }; save_as: string };
export type BrowserScript = { allowedOrigins: Set<string>; identityOrigins: Set<string>; headless: boolean; actionTimeoutMs: number;
  actions: BrowserAction[] };
export type TableRow = Record<string, string>;

export class BrowserOperateError extends Error {
  readonly code: string;
  readonly action?: number;
  readonly kind?: string;
  readonly field?: string;
  constructor(code: string, action?: number, kind?: string, field?: string) {
    super(code);
    this.code = code;
    this.action = action;
    this.kind = kind;
    this.field = field;
  }
}

const invalid = () => new BrowserOperateError('browser_script_invalid');
const record = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const only = (value: Record<string, unknown>, keys: string[]) => Object.keys(value).every(key => keys.includes(key));
const symbol = /^[a-z][a-z\d_]{0,63}$/;
const loopbackHosts = new Set(['127.0.0.1', 'localhost', '[::1]']);
const maxActions = 50;

function text(value: unknown, max: number) {
  if (typeof value !== 'string' || !value.isWellFormed() || !value.trim() || value.length > max || /[\p{Cc}]/u.test(value)) throw invalid();
  return value;
}

/** An exact origin. Plain HTTP is accepted only for loopback test sites; "*" is never accepted. */
export function parseOrigin(value: unknown) {
  const origin = text(value, 300);
  const url = URL.parse(origin);
  if (!url || url.origin !== origin.toLowerCase() || url.origin === 'null' ||
      !(url.protocol === 'https:' || url.protocol === 'http:' && loopbackHosts.has(url.hostname))) throw invalid();
  return url.origin;
}

function origins(value: unknown, required: boolean) {
  if (value === undefined && !required) return new Set<string>();
  if (!Array.isArray(value) || value.length > 16 || required && !value.length) throw invalid();
  const parsed = new Set(value.map(parseOrigin));
  if (parsed.size !== value.length) throw invalid();
  return parsed;
}

function target(value: unknown): BrowserTarget {
  const item = record(value);
  if (!item) throw invalid();
  if (item.css !== undefined && only(item, ['css'])) return { css: text(item.css, 1024) };
  const kind = item.kind ?? 'any';
  if (item.label === undefined || !only(item, ['label', 'kind']) || !['field', 'button', 'link', 'any'].includes(String(kind))) throw invalid();
  return { label: text(item.label, 80), kind: kind as 'field' | 'button' | 'link' | 'any' };
}

function action(value: unknown): BrowserAction {
  const item = record(value);
  const keys = (...names: string[]) => { if (!item || !only(item, ['do', ...names])) throw invalid(); };
  switch (item?.do) {
    case 'open': keys('url'); return { do: 'open', url: text(item.url, 4096) };
    case 'reload': keys(); return { do: 'reload' };
    case 'wait_for': keys('target', 'value');
      return { do: 'wait_for', target: target(item.target), ...(item.value !== undefined && { value: text(item.value, 2048) }) };
    case 'ensure_visible': keys('target', 'trigger'); return { do: 'ensure_visible', target: target(item.target), trigger: target(item.trigger) };
    case 'click': keys('target'); return { do: 'click', target: target(item.target) };
    case 'click_wait_network': keys('target'); return { do: 'click_wait_network', target: target(item.target) };
    case 'fill': keys('target', 'value');
      if (typeof item.value !== 'string' || item.value.length > 1024) throw invalid();
      return { do: 'fill', target: target(item.target), value: item.value };
    case 'read_table': {
      keys('table', 'header_table', 'key_column', 'max_pages', 'max_rows', 'pagination', 'save_as');
      const maxPages = item.max_pages ?? 200;
      const maxRows = item.max_rows ?? 2000;
      if (!Number.isSafeInteger(maxPages) || Number(maxPages) < 1 || Number(maxPages) > 200 ||
          !Number.isSafeInteger(maxRows) || Number(maxRows) < 1 || Number(maxRows) > 10_000 ||
          typeof item.save_as !== 'string' || !symbol.test(item.save_as)) throw invalid();
      const pages = item.pagination === undefined ? undefined : record(item.pagination);
      if (item.pagination !== undefined && (!pages || !only(pages, ['current', 'total', 'next']))) throw invalid();
      const pagination = pages && { current: target(pages.current), total: target(pages.total), next: target(pages.next) };
      if (pagination && JSON.stringify(pagination.current) === JSON.stringify(pagination.total)) throw invalid();
      return { do: 'read_table', table: text(item.table, 1024),
        ...(item.header_table !== undefined && { header_table: text(item.header_table, 1024) }),
        key_column: text(item.key_column, 120), max_pages: Number(maxPages), max_rows: Number(maxRows),
        ...(pagination && { pagination }), save_as: item.save_as };
    }
    default: throw invalid();
  }
}

/** Validates the owner's local browser script. Selectors and values stay data; no caller JavaScript is accepted. */
export function parseBrowserScript(value: unknown): BrowserScript {
  const item = record(value);
  if (!item || !only(item, ['allowedOrigins', 'identityOrigins', 'headless', 'actionTimeoutSeconds', 'actions'])) throw invalid();
  const allowedOrigins = origins(item.allowedOrigins, true);
  const identityOrigins = origins(item.identityOrigins, false);
  if ([...identityOrigins].some(origin => allowedOrigins.has(origin))) throw invalid();
  const seconds = item.actionTimeoutSeconds ?? 30;
  if (item.headless !== undefined && typeof item.headless !== 'boolean' ||
      !Number.isSafeInteger(seconds) || Number(seconds) < 5 || Number(seconds) > 300) throw invalid();
  if (!Array.isArray(item.actions) || !item.actions.length || item.actions.length > maxActions) throw invalid();
  const actions = item.actions.map(action);
  const saved = actions.flatMap(entry => entry.do === 'read_table' ? [entry.save_as] : []);
  if (actions[0].do !== 'open' || new Set(saved).size !== saved.length) throw invalid();
  return { allowedOrigins, identityOrigins, headless: item.headless !== false, actionTimeoutMs: Number(seconds) * 1000, actions };
}

/** The actions of a generated Workflow's browser step. Its origins come from the Workflow's declared allowlist. */
export function parseBrowserActions(value: unknown) {
  if (!Array.isArray(value) || !value.length || value.length > maxActions) throw invalid();
  const actions = value.map(action);
  const saved = actions.flatMap(entry => entry.do === 'read_table' ? [entry.save_as] : []);
  if (actions[0].do !== 'open' || new Set(saved).size !== saved.length) throw invalid();
  return actions;
}

const linkTarget = (target: BrowserTarget) => 'label' in target && target.kind === 'link';

/**
 * True for an action that can send data to a site: typing into a field, or clicking anything other than a labelled link
 * (a button, a CSS target or an unspecified control may submit a form). Reading, waiting, reloading, following links and
 * paging through a table do not count.
 */
export function submitsData(item: BrowserAction) {
  if (item.do === 'fill') return true;
  if (item.do === 'click' || item.do === 'click_wait_network') return !linkTarget(item.target);
  if (item.do === 'ensure_visible') return !linkTarget(item.trigger);
  return false;
}

export type OriginClass = 'allowed' | 'identity' | 'blank' | 'error' | 'denied';

export function classifyUrl(script: Pick<BrowserScript, 'allowedOrigins' | 'identityOrigins'>, value: string): OriginClass {
  if (value === 'about:blank') return 'blank';
  const url = URL.parse(value);
  if (!url) return 'denied';
  if (url.protocol === 'chrome-error:') return 'error';
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || !url.hostname) return 'denied';
  return script.allowedOrigins.has(url.origin) ? 'allowed' : script.identityOrigins.has(url.origin) ? 'identity' : 'denied';
}

const credentialName = /token|code|ticket|session|sid|saml|assert|sig|pass|pwd|secret|key|auth|nonce|state|cred/i;

/** Origin, path and query with credential-like query values replaced. The fragment is dropped. */
export function safeUrl(value: string) {
  const url = URL.parse(value);
  if (!url || url.protocol !== 'https:' && url.protocol !== 'http:') return '';
  const query = [...url.searchParams].map(([name, item]) =>
    encodeURIComponent(name) + '=' + (credentialName.test(name) ? 'REDACTED' : encodeURIComponent(item)));
  return url.origin + url.pathname + (query.length ? '?' + query.join('&') : '');
}

/** Replaces {name} placeholders. A regex pattern receives escaped values. */
export function substitute(template: string, values: Record<string, string>, pattern = false) {
  return template.replace(/\{([a-z][a-z\d_]{0,63})\}/g, (_, name: string) => {
    if (!Object.hasOwn(values, name)) throw new BrowserOperateError('browser_value_missing');
    return pattern ? values[name].replace(/[.*+?^${}()|[\]\\/]/g, '\\$&') : values[name];
  });
}

/** Full-match regex for wait_for. A leading (?s) or (?i) becomes a flag, as in AEP's Python patterns. */
export function waitPattern(value: string) {
  const inline = /^\(\?([is]{1,2})\)/.exec(value);
  const source = inline ? value.slice(inline[0].length) : value;
  const flags = [...new Set(inline?.[1] ?? '')].join('');
  try { new RegExp(source, flags); }
  catch { throw new BrowserOperateError('browser_pattern_invalid'); }
  return { source: `^(?:${source})$`, flags };
}

// Fixed page program. Caller selectors and values arrive as JSON data in `op`; nothing else is evaluated.
const pageProgram = String.raw`(op) => {
  const kinds = {
    field: 'input:not([type=hidden]), select, textarea',
    button: 'button, input[type=submit], input[type=button], [role=button]',
    link: 'a[href]',
    any: 'a[href], button, input:not([type=hidden]), select, textarea, [role=button], [role=option]',
  };
  const clean = value => String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, '')
    .replace(/\s+/g, ' ').trim();
  const short = value => clean(value).slice(0, 80);
  const visible = element => element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden';
  const own = element => {
    let out = '';
    for (const node of element.childNodes) {
      if (node.nodeType === 3) out += node.textContent;
      else if (node.nodeType === 1 && node.tagName === 'IMG') out += ' ' + (node.getAttribute('alt') || '') + ' ';
      else if (node.nodeType === 1 && visible(node)) out += ' ' + own(node) + ' ';
    }
    return out;
  };
  const name = (element, depth = 0) => {
    const ids = element.getAttribute('aria-labelledby');
    if (ids && depth < 3) {
      const labelled = ids.split(/\s+/).map(id => document.getElementById(id)).filter(Boolean)
        .map(node => name(node, depth + 1) || clean(node.textContent)).join(' ');
      if (clean(labelled)) return short(labelled);
    }
    if (clean(element.getAttribute('aria-label'))) return short(element.getAttribute('aria-label'));
    if (element.labels && element.labels.length) {
      const labels = [...element.labels].map(label => label.innerText).join(' ');
      if (clean(labels)) return short(labels);
    }
    if (!element.matches('input, select, textarea') && clean(own(element))) return short(own(element));
    if (element.matches('input[type=button], input[type=submit], input[type=reset]') && clean(element.value || element.title)) {
      return short(element.value || element.title);
    }
    for (const attribute of ['alt', 'title', 'placeholder']) {
      if (clean(element.getAttribute(attribute))) return short(element.getAttribute(attribute));
    }
    return '';
  };
  const find = target => {
    let list;
    try {
      list = target.css ? [...document.querySelectorAll(target.css)]
        : [...document.querySelectorAll(kinds[target.kind])].filter(element => name(element) === short(target.label));
    } catch { return { status: 'invalid' }; }
    list = list.filter(visible);
    if (!list.length) return { status: 'missing' };
    if (list.length > 1) return { status: 'ambiguous' };
    return { status: 'ok', element: list[0] };
  };
  const value = element => (element.innerText || element.value || '').trim();
  const pageNumber = target => {
    const found = find(target);
    if (found.status !== 'ok') return found;
    const match = /^\s*\/?\s*(\d+)\s*$/.exec(value(found.element));
    return match ? { status: 'ok', element: found.element, number: Number(match[1]) } : { status: 'pages' };
  };
  switch (op.kind) {
    case 'ready': return { status: 'ok', ready: document.readyState };
    case 'presence': return { status: find(op.target).status };
    case 'match': {
      const found = find(op.target);
      if (found.status !== 'ok') return { status: found.status };
      return { status: 'ok', match: new RegExp(op.source, op.flags).test(value(found.element)) };
    }
    case 'hit': {
      const found = find(op.target);
      if (found.status !== 'ok') return { status: found.status };
      const element = found.element;
      if (element.disabled || element.getAttribute('aria-disabled') === 'true') return { status: 'disabled' };
      element.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      const box = element.getBoundingClientRect();
      if (box.width <= 0 || box.height <= 0) return { status: 'missing' };
      const x = box.left + box.width / 2;
      const y = box.top + box.height / 2;
      const top = document.elementFromPoint(x, y);
      if (!top || !(top === element || element.contains(top))) return { status: 'obscured' };
      return { status: 'ok', x, y };
    }
    case 'fill': {
      const found = find(op.target);
      if (found.status !== 'ok') return { status: found.status };
      const element = found.element;
      if (!element.matches('input, select, textarea')) return { status: 'not_field' };
      element.focus();
      const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype
        : element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
      if (setter) setter.call(element, op.value); else element.value = op.value;
      element.dispatchEvent(new Event('input', { bubbles: true }));
      element.dispatchEvent(new Event('change', { bubbles: true }));
      return { status: 'ok' };
    }
    case 'pages': {
      const current = pageNumber(op.current);
      if (current.status !== 'ok') return { status: current.status };
      const total = pageNumber(op.total);
      if (total.status !== 'ok') return { status: total.status };
      if (current.element === total.element) return { status: 'pages' };
      return { status: 'ok', current: current.number, total: total.number };
    }
    case 'table': {
      let header;
      let table;
      try {
        table = document.querySelector(op.table);
        header = op.header ? document.querySelector(op.header) : table;
      } catch { return { status: 'invalid' }; }
      if (!table || !header) return { status: 'missing' };
      let headers = [...header.querySelectorAll('thead th')].map(cell => clean(cell.innerText));
      const rows = [...table.querySelectorAll('tbody tr')].slice(0, op.limit + 1)
        .map(row => [...row.children].map(cell => clean(cell.innerText).slice(0, 32767)));
      if (!headers.length && rows.length) headers = rows.shift();
      return { status: 'ok', headers, rows };
    }
  }
  return { status: 'invalid' };
}`;

type PageResult = { status: string; ready?: string; match?: boolean; x?: number; y?: number; current?: number; total?: number;
  headers?: string[]; rows?: string[][] };
const statusCodes: Record<string, string> = {
  missing: 'browser_target_missing', ambiguous: 'browser_target_ambiguous', invalid: 'browser_selector_invalid',
  disabled: 'browser_target_disabled', obscured: 'browser_target_obscured', not_field: 'browser_target_not_field',
  pages: 'browser_pagination_invalid',
};
const settleMs = 300;
const poll = 100;
const launchMs = 20_000;
let queue: Promise<unknown> = Promise.resolve();

type Barrier = { frame: string; origin: string; since: number; requests: Map<string, { done: boolean }>;
  finished: number; last: number; failed?: string };
type RequestEvent = { requestId: string; frameId?: string; type?: string; timestamp: number; request: { url: string };
  redirectResponse?: unknown };

/** Runs one owner-approved browser script in the dedicated profile. Calls are serialized per OEP process. */
export function operateBrowser(options: { binary: string; profile: string; script: BrowserScript; values: Record<string, string>;
  signal: AbortSignal; extraArguments?: string[] }) {
  const run = queue.then(() => operate(options));
  queue = run.catch(() => {});
  return run;
}

/**
 * Runs actions in a tab of OEP's dedicated Edge, which the caller already holds and guards. `afterAction` runs after each
 * action, for example to hand a sign-in page to the owner.
 */
export async function operateInTab(options: { browser: Connection; tab: { targetId: string; sessionId: string }; script: BrowserScript;
  values: Record<string, string>; signal: AbortSignal; afterAction?: (index: number, action: BrowserAction) => Promise<void> }) {
  const fault = new AbortController();
  const session = new Session(options.browser, options.script, options.values, options.signal, fault, options.tab, options.afterAction);
  try { return await session.run(); }
  finally { session.dispose(); }
}

async function releaseProfile(profile: string, signal: AbortSignal) {
  const lock = join(profile, 'lockfile');
  const free = () => {
    try { rmSync(lock, { force: true }); return true; }
    catch (error) { if (!['EBUSY', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error; return false; }
  };
  if (free()) {
    rmSync(join(profile, 'DevToolsActivePort'), { force: true });
    return;
  }
  // A previous OEP run left its browser open. Ask it to close so its cookies are flushed, then wait for the lock.
  try {
    const socket = await connect(profile, AbortSignal.any([signal, AbortSignal.timeout(2_000)]));
    socket.send(JSON.stringify({ id: 1, method: 'Browser.close' }));
    setTimeout(() => socket.close(), 1_000).unref();
  } catch { /* An unrelated process may hold the lock. */ }
  for (const started = Date.now(); Date.now() - started < 10_000;) {
    await pause(200, undefined, { signal });
    if (free()) {
      rmSync(join(profile, 'DevToolsActivePort'), { force: true });
      return;
    }
  }
  throw new BrowserOperateError('browser_profile_in_use');
}

function launchArguments(script: BrowserScript, profile: string, extra: string[]) {
  // Integrated sign-in may answer only the listed hosts.
  const hosts = [...script.identityOrigins, ...script.allowedOrigins].map(origin => new URL(origin).hostname).join(',');
  return ['--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
    '--disable-background-networking', '--disable-extensions', '--disable-component-update', '--disable-sync',
    '--disable-features=Translate,MediaRouter', `--auth-server-allowlist=${hosts}`, '--window-size=1440,900',
    ...script.headless ? ['--headless=new', '--disable-gpu'] : [], ...extra, 'about:blank'];
}

async function closeBrowser(browser: Connection | undefined, socket: WebSocket | undefined, child: ChildProcess) {
  const exited = child.exitCode !== null || child.signalCode !== null ? Promise.resolve() :
    new Promise<void>(resolve => child.once('exit', () => resolve()));
  let closed = false;
  if (browser && socket?.readyState === WebSocket.OPEN) {
    const gone = new Promise<void>(resolve => socket.addEventListener('close', () => resolve(), { once: true }));
    // Browser.close lets Edge flush the profile's cookies so the company sign-in survives.
    void browser.command('Browser.close', {}, undefined, AbortSignal.timeout(5_000)).catch(() => {});
    closed = await Promise.race([gone.then(() => true), pause(5_000, false, { ref: false })]);
    socket.close();
  }
  if (!closed || !await Promise.race([exited.then(() => true), pause(3_000, false, { ref: false })])) {
    if (child.pid) spawnSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true, stdio: 'ignore' });
    child.kill();
  }
}

async function operate({ binary, profile, script, values, signal, extraArguments = [] }: Parameters<typeof operateBrowser>[0]) {
  signal.throwIfAborted();
  mkdirSync(profile, { recursive: true });
  await releaseProfile(profile, signal);
  const env = Object.fromEntries(['SystemRoot', 'WINDIR', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'ProgramFiles',
    'ProgramFiles(x86)', 'ProgramData', 'TEMP', 'TMP', 'USERDOMAIN', 'USERNAME', 'COMPUTERNAME', 'LOGONSERVER']
    .map(name => [name, process.env[name]]));
  const child = spawn(binary, launchArguments(script, profile, extraArguments), { windowsHide: true, stdio: 'ignore', env });
  const fault = new AbortController();
  child.once('error', () => fault.abort(new BrowserOperateError('browser_unavailable')));
  let socket: WebSocket | undefined;
  let browser: Connection | undefined;
  try {
    try { socket = await connect(profile, AbortSignal.any([signal, fault.signal, AbortSignal.timeout(launchMs)])); }
    catch (error) {
      signal.throwIfAborted();
      if (error instanceof BrowserOperateError) throw error;
      throw new BrowserOperateError('browser_unavailable');
    }
    browser = connection(socket, AbortSignal.any([signal, fault.signal]));
    socket.addEventListener('close', () => fault.abort(new BrowserOperateError('browser_page_closed')), { once: true });
    return await new Session(browser, script, values, signal, fault).run();
  } finally {
    await closeBrowser(browser, socket, child);
  }
}

class Session {
  private readonly browser: Connection;
  private readonly script: BrowserScript;
  private readonly values: Record<string, string>;
  private readonly signal: AbortSignal;
  private readonly fault: AbortController;
  private session = '';
  private tab = '';
  private barrier?: Barrier;
  private last: OriginClass = 'blank';
  private finalUrl = '';
  private mainFrame = '';
  private loading = false;
  /** A tab of the dedicated Edge that this session drives, instead of the first page of its own browser. */
  private readonly attached?: { targetId: string; sessionId: string };
  private readonly afterAction?: (index: number, action: BrowserAction) => Promise<void>;
  private readonly disposers: (() => void)[] = [];

  constructor(browser: Connection, script: BrowserScript, values: Record<string, string>, signal: AbortSignal, fault: AbortController,
    attached?: { targetId: string; sessionId: string }, afterAction?: (index: number, action: BrowserAction) => Promise<void>) {
    this.browser = browser;
    this.script = script;
    this.values = values;
    this.signal = signal;
    this.fault = fault;
    this.attached = attached;
    this.afterAction = afterAction;
  }

  /** A shared browser outlives this session, so its listeners are removable there. */
  private subscribe<T>(sessionId: string, method: string, handle: (params: T) => void) {
    if (this.attached) this.disposers.push(this.browser.listen<T>(sessionId, method, handle));
    else this.browser.on<T>(sessionId, method, handle);
  }

  dispose() {
    for (const dispose of this.disposers.splice(0)) dispose();
  }

  private failFast(code: string) {
    if (!this.fault.signal.aborted) this.fault.abort(new BrowserOperateError(code));
  }

  private send<T>(method: string, params: object, deadline: AbortSignal) {
    return this.browser.command<T>(method, params, this.session, deadline);
  }

  private async attach() {
    const setup = AbortSignal.any([this.signal, this.fault.signal, AbortSignal.timeout(launchMs)]);
    const { targetInfos } = await this.browser.command<{ targetInfos: { type: string; targetId: string }[] }>(
      'Target.getTargets', {}, undefined, setup);
    const page = this.attached ?? targetInfos.find(item => item.type === 'page');
    if (!page) throw new BrowserOperateError('browser_unavailable');
    this.tab = page.targetId;
    const known = new Set(targetInfos.map(item => item.targetId));
    this.subscribe<{ targetInfo: { targetId: string; type: string; openerId?: string } }>('', 'Target.targetCreated', ({ targetInfo }) => {
      if (known.has(targetInfo.targetId) || targetInfo.type !== 'page') return;
      this.failFast('browser_popup_opened');
      void this.browser.command('Target.closeTarget', { targetId: targetInfo.targetId }, undefined, AbortSignal.timeout(2_000)).catch(() => {});
    });
    this.subscribe<{ targetId?: string }>('', 'Target.detachedFromTarget', event => {
      if (!event.targetId || event.targetId === this.tab) this.failFast('browser_page_closed');
    });
    if (!this.attached) await this.browser.command('Target.setDiscoverTargets', { discover: true }, undefined, setup);
    const { sessionId } = this.attached ?? await this.browser.command<{ sessionId: string }>('Target.attachToTarget',
      { targetId: this.tab, flatten: true }, undefined, setup);
    this.session = sessionId;
    this.subscribe(sessionId, 'Page.javascriptDialogOpening', () => {
      this.failFast('browser_dialog_opened');
      void this.send('Page.handleJavaScriptDialog', { accept: false }, AbortSignal.timeout(2_000)).catch(() => {});
    });
    this.subscribe(sessionId, 'Page.windowOpen', () => this.failFast('browser_popup_opened'));
    // A click can start a navigation that commits later. Settling waits until the main frame stops loading.
    this.subscribe<{ frameId: string }>(sessionId, 'Page.frameStartedLoading', ({ frameId }) => {
      if (frameId === this.mainFrame) this.loading = true;
    });
    this.subscribe<{ frameId: string }>(sessionId, 'Page.frameStoppedLoading', ({ frameId }) => {
      if (frameId === this.mainFrame) this.loading = false;
    });
    this.subscribe(sessionId, 'Inspector.targetCrashed', () => this.failFast('browser_page_closed'));
    this.subscribe<RequestEvent>(sessionId, 'Network.requestWillBeSent', event => this.requestStarted(event));
    this.subscribe<{ requestId: string; response: { status: number } }>(sessionId, 'Network.responseReceived', event => {
      const barrier = this.barrier;
      if (barrier?.requests.has(event.requestId) && (event.response.status < 200 || event.response.status >= 400)) {
        barrier.failed = 'browser_network_request_failed';
      }
    });
    this.subscribe<{ requestId: string }>(sessionId, 'Network.loadingFinished', ({ requestId }) => {
      const request = this.barrier?.requests.get(requestId);
      if (!request || request.done) return;
      request.done = true;
      this.barrier!.finished++;
      this.barrier!.last = performance.now();
    });
    this.subscribe<{ requestId: string }>(sessionId, 'Network.loadingFailed', ({ requestId }) => {
      if (this.barrier?.requests.has(requestId)) this.barrier.failed = 'browser_network_request_failed';
    });
    for (const [method, params] of [['Page.enable', {}], ['Runtime.enable', {}], ['Network.enable', {}], ['Performance.enable', {}],
      ['Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }]] as const) {
      await this.send(method, params, setup);
    }
    // The dedicated Edge already denies downloads and reports them; changing it here would drop that report.
    if (!this.attached) await this.browser.command('Browser.setDownloadBehavior', { behavior: 'deny' }, undefined, setup);
    this.mainFrame = (await this.send<{ frameTree: { frame: { id: string } } }>('Page.getFrameTree', {}, setup)).frameTree.frame.id;
  }

  private requestStarted(event: RequestEvent) {
    const barrier = this.barrier;
    if (!barrier) return;
    const origin = URL.parse(event.request.url)?.origin;
    if (event.redirectResponse !== undefined && barrier.requests.has(event.requestId)) {
      if (origin !== barrier.origin || event.frameId !== barrier.frame) barrier.failed = 'browser_network_request_failed';
      return;
    }
    if (event.frameId !== barrier.frame || !['XHR', 'Fetch'].includes(event.type ?? '') || origin !== barrier.origin ||
        event.timestamp < barrier.since) return;
    barrier.requests.set(event.requestId, { done: false });
    barrier.last = performance.now();
  }

  async run() {
    await this.attach();
    const tables: Record<string, TableRow[]> = {};
    const pages: Record<string, number> = {};
    for (const [index, item] of this.script.actions.entries()) {
      const timer = AbortSignal.timeout(this.script.actionTimeoutMs);
      const deadline = AbortSignal.any([this.signal, this.fault.signal, timer]);
      try {
        if (item.do === 'read_table') {
          const read = await this.readTable(item, deadline);
          tables[item.save_as] = read.rows;
          pages[item.save_as] = read.pages;
        } else await this.perform(item, deadline);
        await this.afterAction?.(index, item);
      } catch (error) {
        this.signal.throwIfAborted();
        const reason = this.fault.signal.aborted ? this.fault.signal.reason : error;
        const code = reason instanceof BrowserOperateError ? reason.code : timer.aborted ? 'browser_wait_timeout' : 'browser_action_failed';
        throw new BrowserOperateError(code, index, item.do, reason instanceof BrowserOperateError ? reason.field : undefined);
      }
    }
    // The script must also end on an allowed origin.
    const last = this.script.actions.length - 1;
    try { await this.location(AbortSignal.any([this.signal, this.fault.signal, AbortSignal.timeout(5_000)])); }
    catch (error) {
      this.signal.throwIfAborted();
      const reason = this.fault.signal.aborted ? this.fault.signal.reason : error;
      throw new BrowserOperateError(reason instanceof BrowserOperateError ? reason.code : 'browser_action_failed', last,
        this.script.actions[last].do);
    }
    return { tables, pages, finalUrl: this.finalUrl };
  }

  private async page(op: Record<string, unknown>, deadline: AbortSignal) {
    const { result, exceptionDetails } = await this.send<{ result: { value?: PageResult }; exceptionDetails?: unknown }>(
      'Runtime.evaluate', { expression: `(${pageProgram})(${JSON.stringify(op)})`, returnByValue: true, timeout: 5_000 }, deadline);
    if (exceptionDetails || !result.value || typeof result.value.status !== 'string') throw new BrowserOperateError('browser_action_failed');
    return result.value;
  }

  /** Polls a probe until it returns a value. Transient evaluation errors during navigation count as "not yet". */
  private async until<T>(deadline: AbortSignal, probe: () => Promise<T | undefined>, timeoutCode: () => string) {
    for (;;) {
      try {
        const value = await probe();
        if (value !== undefined) return value;
      } catch (error) {
        if (error instanceof BrowserOperateError || deadline.aborted) throw this.reason(deadline, error, timeoutCode);
      }
      try { await pause(poll, undefined, { signal: deadline }); }
      catch (error) { throw this.reason(deadline, error, timeoutCode); }
    }
  }

  private reason(deadline: AbortSignal, error: unknown, timeoutCode: () => string) {
    if (this.signal.aborted) return this.signal.reason;
    if (this.fault.signal.aborted) return this.fault.signal.reason;
    if (error instanceof BrowserOperateError) return error;
    return deadline.aborted ? new BrowserOperateError(timeoutCode()) : error;
  }

  private async location(deadline: AbortSignal) {
    const { frameTree } = await this.send<{ frameTree: { frame: { id: string; url: string; loaderId: string } } }>(
      'Page.getFrameTree', {}, deadline);
    const kind = classifyUrl(this.script, frameTree.frame.url);
    this.last = kind;
    if (kind === 'allowed') this.finalUrl = safeUrl(frameTree.frame.url);
    if (kind === 'denied') throw new BrowserOperateError('browser_origin_not_allowed');
    return { ...frameTree.frame, kind };
  }

  private waitCode(fallback: string) {
    return () => this.last === 'identity' ? 'browser_sign_in_required' : this.last === 'error' ? 'browser_navigation_failed' : fallback;
  }

  /** Actions only run on an allowed origin. Identity-provider pages are tolerated while a sign-in redirect settles. */
  private async interactive(deadline: AbortSignal) {
    return this.until(deadline, async () => {
      const where = await this.location(deadline);
      return where.kind === 'allowed' ? where : undefined;
    }, this.waitCode('browser_page_did_not_load'));
  }

  private async settle(deadline: AbortSignal, stableMs: number, timeoutCode = 'browser_page_did_not_load') {
    let since = 0;
    let seen = '';
    await this.until(deadline, async () => {
      const where = await this.location(deadline);
      const ready = where.kind === 'allowed' && !this.loading && (await this.page({ kind: 'ready' }, deadline)).ready === 'complete';
      const key = ready ? where.url + '\n' + where.loaderId : '';
      if (!ready) { since = 0; seen = ''; return undefined; }
      if (key !== seen) { seen = key; since = performance.now(); }
      return performance.now() - since >= stableMs ? true : undefined;
    }, this.waitCode(timeoutCode));
  }

  private async presence(item: BrowserTarget, deadline: AbortSignal) {
    const where = await this.location(deadline);
    if (where.kind !== 'allowed') return 'missing';
    const { status } = await this.page({ kind: 'presence', target: item }, deadline);
    if (status !== 'ok' && status !== 'missing') throw new BrowserOperateError(statusCodes[status] ?? 'browser_action_failed');
    return status;
  }

  private async pointer(type: string, x: number, y: number, deadline: AbortSignal) {
    await this.send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left',
      buttons: type === 'mousePressed' ? 1 : 0, clickCount: type === 'mouseMoved' ? 0 : 1 }, deadline);
  }

  /** Finds a clickable point with a hit test and hovers it. After the first hover a failure is final. */
  private async aim(item: BrowserTarget, deadline: AbortSignal, field?: string) {
    let status = 'missing';
    const fail = (code: string) => new BrowserOperateError(code, undefined, undefined, field);
    let point = await this.until(deadline, async () => {
      const hit = await this.page({ kind: 'hit', target: item }, deadline);
      status = hit.status;
      if (hit.status === 'ok') return { x: hit.x!, y: hit.y! };
      if (hit.status === 'ambiguous' || hit.status === 'invalid') throw fail(statusCodes[hit.status]);
      return undefined;
    }, () => statusCodes[status] ?? 'browser_target_missing');
    for (let attempt = 0; attempt < 3; attempt++) {
      await this.pointer('mouseMoved', point.x, point.y, deadline);
      const hit = await this.page({ kind: 'hit', target: item }, deadline);
      if (hit.status !== 'ok') throw fail(statusCodes[hit.status] ?? 'browser_action_failed');
      if (Math.abs(hit.x! - point.x) < 1 && Math.abs(hit.y! - point.y) < 1) return point;
      point = { x: hit.x!, y: hit.y! };
    }
    throw fail('browser_target_changed');
  }

  private async press(point: { x: number; y: number }, deadline: AbortSignal) {
    await this.pointer('mousePressed', point.x, point.y, deadline);
    await this.pointer('mouseReleased', point.x, point.y, deadline);
  }

  private async click(item: BrowserTarget, deadline: AbortSignal, field?: string) {
    await this.interactive(deadline);
    await this.press(await this.aim(item, deadline, field), deadline);
    await pause(settleMs, undefined, { signal: deadline });
    await this.settle(deadline, 0);
  }

  private async perform(item: Exclude<BrowserAction, { do: 'read_table' }>, deadline: AbortSignal) {
    switch (item.do) {
      case 'open': {
        const url = substitute(item.url, this.values);
        if (classifyUrl(this.script, url) !== 'allowed') throw new BrowserOperateError('browser_origin_not_allowed');
        const navigation = await this.send<{ errorText?: string }>('Page.navigate', { url }, deadline);
        if (navigation.errorText) throw new BrowserOperateError('browser_navigation_failed');
        return this.settle(deadline, 1_000);
      }
      case 'reload': {
        const before = await this.interactive(deadline);
        await this.send('Page.reload', {}, deadline);
        let previous = '';
        return void await this.until(deadline, async () => {
          const where = await this.location(deadline);
          const fresh = where.kind === 'allowed' && where.loaderId !== before.loaderId &&
            (await this.page({ kind: 'ready' }, deadline)).ready === 'complete';
          const confirmed = fresh && previous === where.loaderId;
          previous = fresh ? where.loaderId : '';
          return confirmed ? true : undefined;
        }, this.waitCode('browser_reload_timeout'));
      }
      case 'wait_for': {
        const pattern = item.value === undefined ? undefined : waitPattern(substitute(item.value, this.values, true));
        return void await this.until(deadline, async () => {
          const where = await this.location(deadline);
          if (where.kind !== 'allowed') return undefined;
          const found = await this.page(pattern ? { kind: 'match', target: item.target, ...pattern } : { kind: 'presence', target: item.target },
            deadline);
          if (found.status === 'missing') return undefined;
          if (found.status !== 'ok') throw new BrowserOperateError(statusCodes[found.status] ?? 'browser_action_failed');
          return !pattern || found.match ? true : undefined;
        }, this.waitCode('browser_wait_timeout'));
      }
      case 'ensure_visible': {
        if (await this.presence(item.target, deadline) === 'ok') return;
        await this.click(item.trigger, deadline, 'trigger');
        return void await this.until(deadline, async () => await this.presence(item.target, deadline) === 'ok' ? true : undefined,
          () => 'browser_wait_timeout');
      }
      case 'click': return this.click(item.target, deadline);
      case 'click_wait_network': return this.clickWaitNetwork(item.target, deadline);
      case 'fill': {
        const value = substitute(item.value, this.values);
        await this.interactive(deadline);
        return void await this.until(deadline, async () => {
          const filled = await this.page({ kind: 'fill', target: item.target, value }, deadline);
          if (filled.status === 'missing') return undefined;
          if (filled.status !== 'ok') throw new BrowserOperateError(statusCodes[filled.status] ?? 'browser_action_failed');
          return true;
        }, () => 'browser_target_missing');
      }
    }
  }

  /** Clicks and waits for at least one fresh same-origin XHR or fetch in the main frame to finish successfully. */
  private async clickWaitNetwork(item: BrowserTarget, deadline: AbortSignal) {
    const where = await this.interactive(deadline);
    const point = await this.aim(item, deadline);
    const { metrics } = await this.send<{ metrics: { name: string; value: number }[] }>('Performance.getMetrics', {}, deadline);
    const since = metrics.find(metric => metric.name === 'Timestamp')?.value;
    const again = await this.page({ kind: 'hit', target: item }, deadline);
    const now = await this.location(deadline);
    if (since === undefined || now.id !== where.id || now.kind !== 'allowed') throw new BrowserOperateError('browser_network_observation_lost');
    if (again.status !== 'ok' || Math.abs(again.x! - point.x) >= 1 || Math.abs(again.y! - point.y) >= 1) {
      throw new BrowserOperateError('browser_target_changed');
    }
    const barrier: Barrier = { frame: now.id, origin: new URL(now.url).origin, since, requests: new Map(), finished: 0, last: performance.now() };
    this.barrier = barrier;
    try {
      await this.press(point, deadline);
      await this.until(deadline, async () => {
        if (barrier.failed) throw new BrowserOperateError(barrier.failed);
        const pending = [...barrier.requests.values()].some(request => !request.done);
        return barrier.finished > 0 && !pending && performance.now() - barrier.last >= settleMs ? true : undefined;
      }, () => barrier.requests.size ? 'browser_wait_timeout' : 'browser_network_no_fresh_request');
    } finally { this.barrier = undefined; }
    await this.interactive(deadline);
  }

  private async readTable(item: Extract<BrowserAction, { do: 'read_table' }>, firstDeadline: AbortSignal) {
    await this.interactive(firstDeadline);
    const snapshot = async (deadline: AbortSignal) => {
      const where = await this.location(deadline);
      if (where.kind !== 'allowed') return undefined;
      const read = await this.page({ kind: 'table', table: item.table, header: item.header_table, limit: item.max_rows }, deadline);
      if (read.status === 'missing') return undefined;
      if (read.status !== 'ok') throw new BrowserOperateError(statusCodes[read.status] ?? 'browser_action_failed');
      if (read.rows!.length > item.max_rows) throw new BrowserOperateError('browser_table_limit_exceeded');
      return { headers: read.headers!, rows: read.rows! };
    };
    const numbers = async (deadline: AbortSignal) => {
      const read = await this.page({ kind: 'pages', current: item.pagination!.current, total: item.pagination!.total }, deadline);
      // A missing paginator fails at once; only the table itself is waited for.
      if (read.status !== 'ok') throw new BrowserOperateError(statusCodes[read.status] ?? 'browser_action_failed');
      return { current: read.current!, total: read.total! };
    };
    const keys = (headers: string[], rows: string[][], waiting = false) => {
      const column = headers.indexOf(item.key_column);
      if (column < 0) throw new BrowserOperateError('browser_column_missing');
      const values = rows.map(row => row[column] ?? '');
      if (values.some(value => !value)) {
        if (waiting) return undefined;
        throw new BrowserOperateError('browser_key_missing');
      }
      return values;
    };
    const stable = async (deadline: AbortSignal, read: () => Promise<string | undefined>, timeoutCode: string) => {
      let seen = '';
      let since = 0;
      await this.until(deadline, async () => {
        const value = await read();
        if (value === undefined) { seen = ''; return undefined; }
        if (value !== seen) { seen = value; since = performance.now(); }
        return performance.now() - since >= settleMs ? true : undefined;
      }, () => timeoutCode);
    };
    let first: { headers: string[]; rows: string[][] } | undefined;
    let total = 1;
    await this.until(firstDeadline, () => snapshot(firstDeadline), () => 'browser_table_missing');
    await stable(firstDeadline, async () => {
      const before = item.pagination && await numbers(firstDeadline);
      const read = await snapshot(firstDeadline);
      const after = item.pagination && await numbers(firstDeadline);
      if (!read || JSON.stringify(before) !== JSON.stringify(after)) return undefined;
      if (before && before.current !== 1) throw new BrowserOperateError('browser_pagination_not_at_start');
      if (before && before.total > item.max_pages) throw new BrowserOperateError('browser_pagination_limit_exceeded');
      first = read;
      total = before?.total ?? 1;
      return JSON.stringify([before, read]);
    }, 'browser_wait_timeout');
    const headers = first!.headers;
    const firstKeys = keys(headers, first!.rows)!;
    if (new Set(firstKeys).size !== firstKeys.length) throw new BrowserOperateError('browser_duplicate_keys');
    const seen = new Set(firstKeys);
    const rows = [...first!.rows];
    let previous = first!.rows;
    for (let page = 2; page <= total; page++) {
      const timer = AbortSignal.timeout(this.script.actionTimeoutMs);
      const deadline = AbortSignal.any([this.signal, this.fault.signal, timer]);
      await this.interactive(deadline);
      await this.press(await this.aim(item.pagination!.next, deadline, 'next'), deadline);
      let accepted: string[][] | undefined;
      await stable(deadline, async () => {
        const position = await numbers(deadline);
        if (position.total !== total) throw new BrowserOperateError('browser_pagination_changed');
        const read = await snapshot(deadline);
        if (position.current !== page || !read || !read.rows.length || JSON.stringify(read.headers) !== JSON.stringify(headers) ||
            JSON.stringify(read.rows) === JSON.stringify(previous)) return undefined;
        const values = keys(headers, read.rows, true);
        if (!values) return undefined;
        // Overlapping keys mean the page has not finished advancing; never drop them as duplicates.
        if (values.some(value => seen.has(value))) return undefined;
        accepted = new Set(values).size === values.length ? read.rows : undefined;
        return JSON.stringify(read.rows) + (accepted ? '' : '\nduplicate');
      }, 'browser_pagination_did_not_advance');
      if (!accepted) throw new BrowserOperateError('browser_duplicate_keys');
      for (const value of keys(headers, accepted)!) seen.add(value);
      rows.push(...accepted);
      if (rows.length > item.max_rows) throw new BrowserOperateError('browser_table_limit_exceeded');
      previous = accepted;
    }
    return { pages: total, rows: rows.map(cells => {
      const row: TableRow = {};
      headers.forEach((header, index) => { if (header) row[header] = cells[index] ?? ''; });
      return row;
    }) };
  }
}
