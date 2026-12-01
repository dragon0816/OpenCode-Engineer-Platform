// Browser action scripts and origin rules for oep/browser-operate, without any browser code, so Workflow definition
// checks can use them without loading the Edge launcher.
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
  /** Any http or https origin counts as allowed (Workflow website steps, owner directive 2026-11-30). */
  anyOrigin?: boolean;
  actions: BrowserAction[] };
export type TableRow = Record<string, string>;

export class BrowserOperateError extends Error {
  readonly code: string;
  readonly action?: number;
  readonly kind?: string;
  readonly field?: string;
  /** Origin and path of the page the action ran on (no query, no page text). */
  readonly page?: string;
  constructor(code: string, action?: number, kind?: string, field?: string, page?: string) {
    super(code);
    this.code = code;
    this.action = action;
    this.kind = kind;
    this.field = field;
    this.page = page;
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

const actionFields: Record<string, string> = {
  open: 'url', reload: '(no fields)', wait_for: 'target, value?', ensure_visible: 'target, trigger', click: 'target',
  click_wait_network: 'target', fill: 'target, value', read_table: 'table, key_column, save_as, header_table?, max_pages?, max_rows?, pagination?',
};

/** What is wrong with a Workflow browser step's actions, in words the capability builder can act on. */
export function browserActionsProblem(value: unknown) {
  if (!Array.isArray(value) || !value.length || value.length > maxActions) return `actions must be an array of 1 to ${maxActions} actions.`;
  for (const [index, item] of value.entries()) {
    try { action(item); }
    catch {
      const kind = record(item)?.do;
      const fields = typeof kind === 'string' ? actionFields[kind] : undefined;
      return `Action ${index} ${fields ? `(${String(kind)}) takes do and ${fields}. ` : `has an unknown do; use one of ${Object.keys(actionFields).join(', ')}. `}` +
        'A target is {"label":"...","kind":"field|button|link|any"} or {"css":"..."}; texts are non-empty without control characters; ' +
        'save_as is lowercase letters, digits and _; max_pages is 1-200 and max_rows 1-10000.';
    }
  }
  const actions = value.map(action);
  if (actions[0].do !== 'open') return 'The first action must be open with the start address.';
  return 'Each read_table needs its own save_as name.';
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

export function classifyUrl(script: Pick<BrowserScript, 'allowedOrigins' | 'identityOrigins' | 'anyOrigin'>, value: string): OriginClass {
  if (value === 'about:blank') return 'blank';
  const url = URL.parse(value);
  if (!url) return 'denied';
  if (url.protocol === 'chrome-error:') return 'error';
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || !url.hostname) return 'denied';
  // A sign-in page stays a sign-in page even when any site is allowed, so actions wait for the redirect back.
  if (script.identityOrigins.has(url.origin)) return 'identity';
  if (script.anyOrigin) return 'allowed';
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

/** Origin and path of a page address, for failure details: no query, fragment or credentials. */
export function pagePath(value: string) {
  const url = URL.parse(value);
  return url && (url.protocol === 'https:' || url.protocol === 'http:') ? (url.origin + url.pathname).slice(0, 300) : undefined;
}

/** The target of an action in words for a failure detail: its label and kind, or its CSS selector. */
export function actionTarget(item: BrowserAction, field?: string) {
  const target = item.do === 'read_table' ? (field && item.pagination ? item.pagination[field as 'next'] : undefined) ??
    { css: item.table } : 'target' in item ? field === 'trigger' && item.do === 'ensure_visible' ? item.trigger : item.target : undefined;
  if (!target) return item.do === 'open' ? substituteSafe(item.url) : undefined;
  return ('css' in target ? `css ${target.css}` : `${target.kind} "${target.label}"`).slice(0, 200);
}

/** What a failed browser action was doing, for the run log and the owner UI. It never holds page text. */
export type BrowserFailureDetail = { do: string; target?: string; page?: string; timeoutSeconds?: number };

export function browserFailureDetail(actions: readonly BrowserAction[], index: number | undefined, timeoutMs: number,
  field?: string, page?: string): BrowserFailureDetail | undefined {
  const item = index === undefined ? undefined : actions[index];
  if (!item) return undefined;
  const target = actionTarget(item, field);
  return { do: item.do, ...(target && { target }), ...(page && { page }), ...(timeoutMs > 0 && { timeoutSeconds: Math.round(timeoutMs / 1000) }) };
}

/** The detail as flat error parameters (`detailDo`, `detailTarget`, `detailPage`, `detailTimeoutSeconds`). */
export function detailParams(detail?: BrowserFailureDetail) {
  return detail ? { detailDo: detail.do, ...(detail.target && { detailTarget: detail.target }), ...(detail.page && { detailPage: detail.page }),
    ...(detail.timeoutSeconds !== undefined && { detailTimeoutSeconds: detail.timeoutSeconds }) } : {};
}

/** The detail back from flat error parameters, or undefined when there is none. */
export function paramsDetail(params?: Record<string, unknown>): BrowserFailureDetail | undefined {
  if (typeof params?.detailDo !== 'string') return undefined;
  return { do: params.detailDo, ...(typeof params.detailTarget === 'string' && { target: params.detailTarget }),
    ...(typeof params.detailPage === 'string' && { page: params.detailPage }),
    ...(typeof params.detailTimeoutSeconds === 'number' && { timeoutSeconds: params.detailTimeoutSeconds }) };
}

/**
 * How a Workflow browser step signs in, like the hand-built sales-orders Workflow: OEP's signed-in browser profile (the one
 * that keeps the company CRM sign-in), the identity-provider sites that may answer Windows sign-in, a visible or hidden
 * window, and the wait per action. Without it a step runs in OEP's dedicated website Edge.
 */
export type WebSession = { identityOrigins: string[]; headless: boolean; actionTimeoutSeconds: number };

export function parseWebSession(value: unknown): WebSession {
  const item = record(value);
  if (!item || !only(item, ['profile', 'identity_origins', 'headless', 'action_timeout_seconds']) || item.profile !== 'signed-in') throw invalid();
  const seconds = item.action_timeout_seconds ?? 60;
  if (item.headless !== undefined && typeof item.headless !== 'boolean' ||
      !Number.isSafeInteger(seconds) || Number(seconds) < 5 || Number(seconds) > 300) throw invalid();
  return { identityOrigins: [...origins(item.identity_origins, false)], headless: item.headless === true, actionTimeoutSeconds: Number(seconds) };
}

const substituteSafe = (url: string) => pagePath(url.replace(/\{[a-z][a-z\d_]{0,63}\}/g, 'x')) ?? url.slice(0, 200);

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
