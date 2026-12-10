// Teams on the web through OEP's own Edge automation (owner decision 2026-12-11, docs/DECISIONS.md "Teams on the web").
// - A dedicated persistent Edge profile only for Teams (<data root>\teams-edge\profile), driven by the same WebEdge class
//   as the agent's web reading: same loopback proxy, hand-off window, crash restart, idle stop and Browser.close flush.
//   It is separate from the owner's own Edge, from the agent browsing profile (which has no site allowlist and must never
//   carry the Teams sign-in) and from the company browser-operate profile.
// - The owner signs in once in the visible hand-off window that Settings opens. The cookies stay in the profile; OEP never
//   reads, stores, logs or forwards a cookie or a token. Tool calls never open a window themselves.
// - All page knowledge (selectors, addresses, the reading program) is in teams-page.ts. This file waits, runs those
//   programs, presses Enter for a search and checks the results before they are used.
import { setTimeout as pause } from 'node:timers/promises';
import { edgeViewport, WebEdge, WebEdgeError, type EdgeLease, type EdgeTab, type WebEdgeOptions } from '../../../launcher/src/web-edge.ts';
import { teamsHosts, teamsPageScript, teamsSignedInProbe, teamsStartUrl, type ChatItem, type PageMessage, type PageResult,
  type ProbeResult, type TeamsOperation } from './teams-page.ts';
import { TeamsError, type TeamsDriver, type TeamsSignIn } from './teams-web.ts';

export type EdgeTeamsOptions = {
  profile: string;
  /** Tests point this at the fake Teams page. */
  startUrl?: string;
  network?: WebEdgeOptions['network'];
  /** Tests keep the sign-in window headless. */
  visibleHandoff?: boolean;
  binary?: string;
  /** How long Teams may take to show its app after opening (default 30 s). */
  shellMs?: number;
  /** How long one step (the chat list, an opened chat, search results) may take (default 12 s). */
  stepMs?: number;
  /** How long a sign-in page must stay before it counts as signed out (an SSO redirect passes through it; default 3 s). */
  signInSettleMs?: number;
  idleMs?: number;
};

const poll = 250;
// A Teams page loads a few dozen MB on its first start; later starts come from the profile's cache.
const teamsByteLimit = 256 * 1024 * 1024;
const scrollLimit = 12;

export class EdgeTeamsDriver implements TeamsDriver {
  readonly edge: WebEdge;
  private readonly startUrl: string;
  private readonly shellMs: number;
  private readonly stepMs: number;
  private readonly settleMs: number;
  private tabId?: string;
  private state: 'signed-in' | 'signed-out' | 'unknown' = 'unknown';

  constructor(options: EdgeTeamsOptions) {
    this.startUrl = options.startUrl ?? teamsStartUrl;
    const startHost = new URL(this.startUrl).hostname.toLowerCase();
    this.shellMs = options.shellMs ?? 30_000;
    this.stepMs = options.stepMs ?? 12_000;
    this.settleMs = options.signInSettleMs ?? 3_000;
    this.edge = new WebEdge({ profile: options.profile, network: options.network, visibleHandoff: options.visibleHandoff,
      binary: options.binary, idleMs: options.idleMs, byteLimit: teamsByteLimit, workers: true,
      handoffDoneProbe: teamsSignedInProbe(teamsHosts.includes(startHost) ? [] : [startHost]) });
  }

  status(): TeamsSignIn {
    const handoff = this.edge.handoff();
    return { available: this.edge.available(), signInOpen: Boolean(handoff), state: this.state };
  }

  /** Opens the visible sign-in window on Teams (the WebEdge hand-off). It closes by itself once Teams shows its app. */
  async signIn(signal: AbortSignal) {
    if (this.edge.handoff()) return this.status();
    await this.hold(signal, async lease => { lease.handOff('sign-in', this.startUrl); });
    return this.status();
  }

  async chats(signal: AbortSignal): Promise<ChatItem[]> {
    return this.session(signal, page => this.chatList(page));
  }

  async read(chat: { key: string; title: string }, since: number, signal: AbortSignal) {
    return this.session(signal, async page => {
      await this.chatList(page);
      const opened = await page.run<{ found?: boolean; missing?: string }>('open-chat', chat);
      if (opened.missing) throw unrecognized(opened.missing);
      if (!opened.found) throw new TeamsError('teams-chat-not-found');
      // The pane must show the chat that was asked for before anything is read from it.
      const wanted = chat.title.toLowerCase();
      let view = await page.until<{ title?: string; messages: PageMessage[]; missing?: string }>('messages', value =>
        !value.missing && typeof value.title === 'string' && sameTitle(value.title, wanted), this.stepMs);
      if (!view) {
        const last = await page.run<{ title?: string; missing?: string }>('messages');
        throw unrecognized(last.missing ?? 'chat-title');
      }
      view = await this.settled(page, view);
      for (let step = 0; step < scrollLimit; step++) {
        const oldest = view.messages.map(message => Date.parse(message.at)).filter(Number.isFinite).sort((a, b) => a - b)[0];
        if (oldest !== undefined && oldest < since) break;
        const moved = await page.run<{ moved?: boolean; missing?: string }>('scroll-up');
        if (!moved.moved) break;
        const before = view.messages.length;
        const grown = await page.until<typeof view>('messages', value => !value.missing && value.messages.length > before, 3_000);
        if (!grown) break;
        view = await this.settled(page, grown);
      }
      checkRows(view.messages, 'message');
      return { title: view.title ?? chat.title, messages: view.messages };
    });
  }

  async search(query: string, signal: AbortSignal): Promise<PageResult[]> {
    return this.session(signal, async page => {
      const typed = await page.run<{ focused?: boolean; missing?: string }>('search', { query });
      if (typed.missing) throw unrecognized(typed.missing);
      await page.key('Enter');
      const found = await page.until<{ results?: PageResult[]; empty?: boolean; pending?: boolean; missing?: string }>('results',
        value => Boolean(value.missing) || Array.isArray(value.results), this.stepMs + 6_000);
      if (!found) {
        const probe = await page.run<ProbeResult>('probe');
        throw probe.loading ? new TeamsError('teams-slow', { step: 'search-results' }) : unrecognized('search-results');
      }
      if (found.missing) throw unrecognized(found.missing);
      const results = (await this.settledResults(page, found.results!)) ?? [];
      checkRows(results, 'search-result');
      return results;
    });
  }

  async close() { await this.edge.close(); }

  /** The chat list, opening the Chat app first when another view (search, calendar) is showing. */
  private async chatList(page: TeamsPage) {
    const listed = await page.until<{ items?: ChatItem[]; navigated?: boolean; missing?: string }>('chats',
      value => Boolean(value.missing) || Array.isArray(value.items) && value.items.length > 0, this.stepMs);
    if (!listed) {
      const last = await page.run<{ items?: ChatItem[]; missing?: string }>('chats');
      if (Array.isArray(last.items)) return last.items;
      throw unrecognized(last.missing ?? 'chat-list');
    }
    if (listed.missing) throw unrecognized(listed.missing);
    const items = listed.items!;
    // A list whose rows have no title element is not the chat list OEP knows (self-check, no guessing).
    if (!items.some(item => item.titled)) throw unrecognized('chat-item');
    return items.filter(item => item.title);
  }

  /** Waits until the message list stops growing (Teams renders a chat in batches). */
  private async settled(page: TeamsPage, view: { title?: string; messages: PageMessage[] }) {
    let current = view;
    for (let step = 0; step < 8; step++) {
      await pause(300);
      const next = await page.run<{ title?: string; messages: PageMessage[]; missing?: string }>('messages');
      if (next.missing) throw unrecognized(next.missing);
      if (next.messages.length === current.messages.length) return next;
      current = next;
    }
    return current;
  }

  private async settledResults(page: TeamsPage, results: PageResult[]) {
    let current = results;
    for (let step = 0; step < 6; step++) {
      await pause(300);
      const next = await page.run<{ results?: PageResult[] }>('results');
      if (!Array.isArray(next.results)) return current;
      if (next.results.length === current.length) return next.results;
      current = next.results;
    }
    return current;
  }

  /** One Teams operation: holds the Teams Edge, reuses the kept Teams tab, and makes sure Teams shows its app first. */
  private session<T>(signal: AbortSignal, work: (page: TeamsPage) => Promise<T>): Promise<T> {
    return this.hold(signal, async lease => {
      let tab = this.tabId ? this.edge.keptTab(this.tabId) : undefined;
      if (!tab) {
        tab = await lease.tab(true);
        this.tabId = tab.targetId;
        await tab.send('Emulation.setDeviceMetricsOverride', { width: edgeViewport.width, height: edgeViewport.height,
          deviceScaleFactor: 1, mobile: false, screenWidth: edgeViewport.screenWidth, screenHeight: edgeViewport.screenHeight });
      }
      const page = new TeamsPage(tab, signal);
      await this.open(page);
      return work(page);
    });
  }

  /** Holds the Teams Edge alone (any host the Teams page needs) and turns browser failures into Teams codes. */
  private async hold<T>(signal: AbortSignal, work: (lease: EdgeLease) => Promise<T>): Promise<T> {
    try {
      return await this.edge.use('open', signal, work);
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof TeamsError) throw error;
      if (error instanceof WebEdgeError) {
        if (error.message === 'web-edge-handoff-pending') throw new TeamsError('teams-sign-in-open');
        throw new TeamsError('teams-browser-unavailable', error.message === 'web-edge-profile-in-use' ? { reason: 'profile-in-use' } : undefined);
      }
      throw new TeamsError('teams-failed');
    }
  }

  /** Opens Teams when the tab does not show it, then waits for the app, a sign-in page or a refusal. */
  private async open(page: TeamsPage) {
    const current = await page.run<ProbeResult>('probe').catch(() => undefined);
    if (current?.shell) return;
    await page.navigate(this.startUrl);
    const deadline = Date.now() + this.shellMs;
    let signInSince: number | undefined;
    let last: ProbeResult | undefined;
    while (Date.now() < deadline) {
      last = await page.run<ProbeResult>('probe').catch(() => undefined);
      if (last?.shell) { this.state = 'signed-in'; return; }
      if (last?.blocked) throw new TeamsError('teams-web-blocked');
      // A single sign-on redirect passes through the sign-in host; only a sign-in page that stays counts.
      if (last?.signIn && last.ready === 'complete') {
        signInSince ??= Date.now();
        if (Date.now() - signInSince >= this.settleMs) { this.state = 'signed-out'; throw new TeamsError('teams-not-signed-in'); }
      } else signInSince = undefined;
      await pause(poll, undefined, { signal: page.signal });
    }
    if (last?.signIn) { this.state = 'signed-out'; throw new TeamsError('teams-not-signed-in'); }
    // Still loading (or the page never answered) is slow; a finished Teams page without the app is a layout OEP does not know.
    if (!last || last.loading || last.ready !== 'complete') throw new TeamsError('teams-slow', { step: 'start' });
    throw unrecognized('app-shell');
  }
}

/** The Teams tab: runs teams-page.ts programs and waits for their results. */
class TeamsPage {
  readonly signal: AbortSignal;
  private readonly tab: EdgeTab;
  constructor(tab: EdgeTab, signal: AbortSignal) {
    this.tab = tab;
    this.signal = signal;
  }

  async navigate(url: string) {
    this.signal.throwIfAborted();
    await this.tab.send('Page.navigate', { url });
  }

  async run<T>(op: TeamsOperation, args: Record<string, unknown> = {}): Promise<T> {
    this.signal.throwIfAborted();
    const answer = await this.tab.send<{ result?: { value?: unknown }; exceptionDetails?: unknown }>('Runtime.evaluate',
      { expression: teamsPageScript(op, args), returnByValue: true, timeout: 5_000 });
    if (answer.exceptionDetails || !answer.result || typeof answer.result.value !== 'object' || answer.result.value === null) {
      // A page that throws inside the program (for example while it navigates) answers like a missing landmark.
      return { missing: 'page-script' } as T;
    }
    return answer.result.value as T;
  }

  /** Runs `op` until `done` accepts its result, or returns undefined after `ms`. */
  async until<T>(op: TeamsOperation, done: (value: T) => boolean, ms: number): Promise<T | undefined> {
    const deadline = Date.now() + ms;
    for (;;) {
      const value = await this.run<T>(op).catch(() => undefined);
      if (value !== undefined && done(value)) return value;
      if (Date.now() >= deadline) return;
      await pause(poll, undefined, { signal: this.signal });
    }
  }

  async key(key: 'Enter') {
    const event = { key, code: key, windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
    await this.tab.send('Input.dispatchKeyEvent', { type: 'keyDown', ...event, text: '\r' });
    await this.tab.send('Input.dispatchKeyEvent', { type: 'keyUp', ...event });
  }
}

const unrecognized = (missing: string) => new TeamsError('teams-layout-unrecognized', { missing });
const sameTitle = (shown: string, wanted: string) => {
  const title = shown.toLowerCase();
  return title.length > 0 && (title.includes(wanted) || wanted.includes(title));
};

/** Rows must carry a time and a body; when most do not, the page is not the one OEP knows and nothing is returned. */
function checkRows(rows: { at: string; bodied: boolean }[], landmark: string) {
  if (!rows.length) return;
  const good = rows.filter(row => Number.isFinite(Date.parse(row.at)) && row.bodied).length;
  if (good * 2 < rows.length) throw unrecognized(landmark);
}
