// Teams on the web through OEP's own Edge automation (owner decision 2026-12-11, docs/DECISIONS.md "Teams on the web").
// - A dedicated persistent Edge profile only for Teams (<data root>\teams-edge\profile), driven by the same WebEdge class
//   as the agent's web reading: same loopback proxy, hand-off window, crash restart, idle stop and Browser.close flush.
//   It is separate from the owner's own Edge, from the agent browsing profile (which has no site allowlist and must never
//   carry the Teams sign-in) and from the company browser-operate profile.
// - The owner signs in once in the visible hand-off window that Settings opens. The cookies stay in the profile; OEP never
//   reads, stores, logs or forwards a cookie or a token. Tool calls never open a window themselves.
// - All page knowledge (selectors, addresses, the reading program) is in teams-page.ts. This file waits, runs those
//   programs, presses Enter for a search and checks the results before they are used.
// - Network: the 'public' policy, like the agents' web reading. Teams and everything it loads are public or intranet
//   hosts; content shown in a chat (images, link previews, cards) can never make Edge reach this computer's loopback or
//   link-local addresses. Only a test start page on loopback is trusted, by its exact origin (`trustedOrigins`).
// - One operation at a time on the one kept Teams tab, each within one deadline (teamsOperationMs) that leaves room in
//   the broker's tool budget: a read that runs out of time while scrolling back returns what it loaded, marked partial.
// - A landmark that is not there yet (the app bar, the chat list, a chat row, the search box) is waited for until the
//   step's deadline, and only then refused with the same `missing` (DECISIONS "Teams start-up, system rows and empty list
//   times": the live app bar is drawn seconds after the app shell). A row OEP does not know (structural) is refused at once.
import { isIP } from 'node:net';
import { setTimeout as pause } from 'node:timers/promises';
import { edgeViewport, WebEdge, WebEdgeError, type EdgeLease, type EdgeTab, type WebEdgeOptions } from '../../../launcher/src/web-edge.ts';
import { teamsHosts, teamsPageScript, teamsSignedInProbe, teamsStartUrl, type ChatItem, type PageMessage, type PageResult,
  type ProbeResult, type TeamsOperation } from './teams-page.ts';
import { TeamsError, teamsOperationMs, type TeamsDriver, type TeamsSignIn } from './teams-web.ts';
import { systemTimeZone } from './outlook-dates.ts';
import { parseShownTime } from './teams-time.ts';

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
  /** The whole operation, from waiting for the browser to the last scroll (default teamsOperationMs). */
  operationMs?: number;
  idleMs?: number;
};

const poll = 250;
// A Teams page loads a few dozen MB on its first start; later starts come from the profile's cache.
const teamsByteLimit = 256 * 1024 * 1024;
const scrollLimit = 12;
// A scroll step (scroll, wait for the next batch, let it settle) takes up to about 6 s; none starts with less time left.
const scrollReserveMs = 8_000;

/** The origin a test start page on this computer may reach under the 'public' policy; none for Teams itself. */
export function teamsTrustedOrigins(startUrl: string) {
  const url = new URL(startUrl);
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const loopback = host === 'localhost' || host === '::1' || isIP(host) === 4 && host.startsWith('127.');
  if (!loopback || !/^https?:$/.test(url.protocol)) return [];
  return [`${url.protocol}//${url.hostname.toLowerCase()}:${url.port || (url.protocol === 'https:' ? 443 : 80)}`];
}

export class EdgeTeamsDriver implements TeamsDriver {
  readonly edge: WebEdge;
  private readonly startUrl: string;
  private readonly shellMs: number;
  private readonly stepMs: number;
  private readonly settleMs: number;
  private readonly operationMs: number;
  /** A test start page's host, counted as a Teams host by the page programs. */
  private readonly extraHosts: string[];
  private tabId?: string;
  private state: 'signed-in' | 'signed-out' | 'unknown' = 'unknown';
  // Operations run one at a time: they share one tab, and the 'public' policy would otherwise let two hold Edge at once.
  private queue: Promise<unknown> = Promise.resolve();

  constructor(options: EdgeTeamsOptions) {
    this.startUrl = options.startUrl ?? teamsStartUrl;
    const startHost = new URL(this.startUrl).hostname.toLowerCase();
    this.extraHosts = teamsHosts.includes(startHost) ? [] : [startHost];
    this.shellMs = options.shellMs ?? 30_000;
    this.stepMs = options.stepMs ?? 12_000;
    this.settleMs = options.signInSettleMs ?? 3_000;
    this.operationMs = options.operationMs ?? teamsOperationMs;
    this.edge = new WebEdge({ profile: options.profile, network: options.network, visibleHandoff: options.visibleHandoff,
      binary: options.binary, idleMs: options.idleMs, byteLimit: teamsByteLimit, workers: true,
      trustedOrigins: teamsTrustedOrigins(this.startUrl), handoffDoneProbe: teamsSignedInProbe(this.extraHosts) });
  }

  status(): TeamsSignIn {
    const handoff = this.edge.handoff();
    return { available: this.edge.available(), signInOpen: Boolean(handoff), state: this.state };
  }

  /** Opens the visible sign-in window on Teams (the WebEdge hand-off). It closes by itself once Teams shows its app. */
  async signIn(signal: AbortSignal) {
    if (this.edge.handoff()) return this.status();
    await this.hold(signal, signal, async lease => { lease.handOff('sign-in', this.startUrl); });
    return this.status();
  }

  async chats(signal: AbortSignal, deadline?: number): Promise<ChatItem[]> {
    return this.session(signal, deadline, page => this.chatList(page));
  }

  async read(chat: { key: string; title: string }, since: number, signal: AbortSignal, deadline?: number) {
    return this.session(signal, deadline, async page => {
      await this.chatList(page);
      // The chat list may be redrawn right after it was read: a list not there yet is waited for until the step's end.
      let lastOpen: { found?: boolean; missing?: string } | undefined;
      const opened = await page.until<{ found?: boolean; missing?: string }>('open-chat', value => {
        lastOpen = value;
        return !value.missing;
      }, this.stepMs, chat);
      if (!opened) throw unrecognized(lastOpen?.missing ?? 'chat-list');
      if (!opened.found) throw new TeamsError('teams-chat-not-found');
      // The pane must show exactly the chat that was asked for before anything is read from it. A row OEP does not know
      // (structural) in that chat is final: it is refused at once, not waited out. Such a row under another chat's title
      // (the previous chat, still showing while the pane switches) is not this chat's and is waited out.
      const asked = (value: MessageView) => typeof value.title === 'string' && sameTitle(value.title, chat.title);
      let view = await page.until<MessageView>('messages', value => asked(value) && (!value.missing || Boolean(value.structural)), this.stepMs);
      if (!view) {
        const last = await page.run<{ title?: string; missing?: string }>('messages');
        // The pane shows another chat (or a header OEP cannot read): nothing is read from it.
        throw unrecognized(last.missing ?? 'chat-pane-title');
      }
      if (view.missing) throw unrecognized(view.missing);
      view = await this.settled(page, view);
      let partial = false;
      for (let step = 0; step < scrollLimit; step++) {
        const oldest = view.messages.map(message => Date.parse(message.at)).filter(Number.isFinite).sort((a, b) => a - b)[0];
        if (oldest !== undefined && oldest < since) break;
        // Out of time: what is loaded is returned, marked partial, rather than nothing at the broker's deadline.
        if (page.left() < scrollReserveMs) { partial = true; break; }
        const moved = await page.run<{ moved?: boolean; missing?: string }>('scroll-up');
        // A pane OEP can no longer read is refused, not returned as if nothing older existed.
        if (moved.missing) throw unrecognized(moved.missing);
        if (!moved.moved) break;
        const before = view.messages.length;
        // An older batch with a row OEP does not know refuses the whole read, never returns only the newer messages.
        const grown = await page.until<MessageView>('messages',
          value => Boolean(value.structural) || !value.missing && value.messages.length > before, 3_000);
        if (grown?.missing) throw unrecognized(grown.missing);
        if (!grown) {
          // The wait ended at the operation deadline, not because the chat has nothing older: what is loaded is partial.
          if (page.signal.aborted || page.left() === 0) partial = true;
          break;
        }
        view = await this.settled(page, grown);
      }
      // A pane with a known "no messages yet" placeholder is an empty chat; other content without rows is unrecognized.
      // System events (meeting started, someone joined) carry no time and are not messages: only messages are checked, and
      // a pane that shows events alone is a chat OEP knows.
      const posts = view.messages.filter(message => message.kind !== 'event');
      checkRows(posts, 'message', view.content && !view.empty && posts.length === view.messages.length);
      return { title: view.title ?? chat.title, messages: view.messages, ...(partial && { partial: true }) };
    });
  }

  async search(query: string, signal: AbortSignal, deadline?: number): Promise<PageResult[]> {
    return this.session(signal, deadline, async page => {
      // The search box is drawn after the app shell (like the app bar): it is waited for until the step's end.
      let lastTyped: { focused?: boolean; missing?: string } | undefined;
      const typed = await page.until<{ focused?: boolean; missing?: string }>('search', value => {
        lastTyped = value;
        return !value.missing;
      }, this.stepMs, { query });
      if (!typed) throw unrecognized(lastTyped?.missing ?? 'search-box');
      // Enter goes to the focused element: without the search box focused it would go somewhere else on the page.
      if (!typed.focused) throw unrecognized('search-box');
      // Right before Enter the program starts counting changes in the main area and remembers what it showed: only an
      // answer that came after Enter (and is not the earlier one drawn again) counts. The record and its observer are
      // removed when the search ends, however it ends.
      try {
        const armed = await page.run<{ armed?: boolean; missing?: string }>('arm', { query });
        if (!armed.armed) throw unrecognized(armed.missing ?? 'search-box');
        await page.key('Enter');
        let last: ResultsView | undefined;
        const stepEnd = Date.now() + Math.min(this.stepMs + 6_000, page.left());
        const found = await page.until<ResultsView>('results', value => {
          last = value;
          return Boolean(value.missing) || Array.isArray(value.results);
        }, this.stepMs + 6_000, { query });
        if (!found) {
          if (last?.unmatched) throw unrecognized('search-result');
          const probe = await page.run<ProbeResult>('probe');
          throw probe.loading ? new TeamsError('teams-slow', { step: 'search-results' }) : unrecognized('search-results');
        }
        if (found.missing) throw unrecognized(found.missing);
        const results = await this.settledResults(page, found.results!, query, stepEnd);
        checkRows(results, 'search-result');
        return results;
      } finally {
        await page.disarm();
      }
    });
  }

  async close() { await this.edge.close(); }

  /**
   * The chat list, opening the Chat app first when another view (search, calendar) is showing. Right after Teams starts the
   * app shell shows before its app bar has buttons and before the chat list is drawn (third probe: about 2.6 s): a missing
   * Chat button or list is not an answer until the step's deadline, when it is refused with the same `missing`.
   */
  private async chatList(page: TeamsPage) {
    type Listed = { items?: ChatItem[]; content?: boolean; collapsed?: boolean; navigated?: boolean; missing?: string };
    let listed = await page.until<Listed>('chats', value => Array.isArray(value.items) && value.items.length > 0, this.stepMs);
    const last = listed ? undefined : await page.run<Listed>('chats');
    // Rows drawn just after the deadline are still the list: the last look answers with them.
    if (last && Array.isArray(last.items) && last.items.length) listed = last;
    if (!listed) {
      if (!last) throw unrecognized('chat-list');
      // A list that shows something but no row OEP knows is a layout OEP does not know; only a truly empty list is empty.
      // Folders that are all collapsed hide the chats: that is said, never answered as "no chats".
      if (Array.isArray(last.items) && !last.items.length && last.collapsed && !last.content) throw unrecognized('chat-folders-collapsed');
      if (Array.isArray(last.items) && !last.items.length && !last.content) return [];
      throw unrecognized(last.missing ?? (Array.isArray(last.items) ? 'chat-item' : 'chat-list'));
    }
    const items = listed.items!;
    // Rows without a title element are never chats: untitled rows without a time are tree headers ("Pinned", "Recent") and
    // are skipped, so a list of headers alone is an empty list. Untitled rows that carry a time look like chats OEP cannot
    // read: when the list has such rows and not one titled chat, it is not the chat list OEP knows (self-check, no guessing).
    const titled = items.filter(item => item.titled && item.title);
    const unknown = items.filter(item => !(item.titled && item.title) && (item.at || item.shown));
    if (!titled.length && unknown.length) throw unrecognized('chat-item-title');
    return titled;
  }

  /**
   * Waits until the message list stops growing (Teams renders a chat in batches). A row OEP does not know is refused at
   * once; a pane that is briefly not there (redrawn) is polled again within the same steps, and refused if it is still
   * missing at the last one.
   */
  private async settled(page: TeamsPage, view: MessageView) {
    let current = view;
    let missing: string | undefined;
    for (let step = 0; step < 8; step++) {
      await pause(300, undefined, { signal: page.signal });
      const next = await page.run<MessageView>('messages');
      if (next.missing) {
        if (next.structural) throw unrecognized(next.missing);
        missing = next.missing;
        continue;
      }
      missing = undefined;
      if (next.messages.length === current.messages.length) return next;
      current = next;
    }
    if (missing) throw unrecognized(missing);
    return current;
  }

  /**
   * Waits until the results stop growing (Teams renders them in batches). A pending answer means more rows just arrived
   * (the area is not quiet yet) or the search is busy again: it is polled again until the search step's end (`until`), never
   * taken as settled with the earlier, partial batch.
   */
  private async settledResults(page: TeamsPage, results: PageResult[], query: string, until: number) {
    let current = results;
    for (let step = 0; step < 6;) {
      await pause(300, undefined, { signal: page.signal });
      const next = await page.run<ResultsView & { lost?: boolean }>('results', { query });
      if (next.missing || next.lost) return current;
      if (!Array.isArray(next.results)) {
        if (Date.now() >= until) return current;
        continue;
      }
      if (next.results.length === current.length) return next.results;
      current = next.results;
      step++;
    }
    return current;
  }

  /**
   * One Teams operation: holds the Teams Edge, reuses the kept Teams tab, and makes sure Teams shows its app first. It ends
   * at the operation deadline or at the tool call's own `until` (shared by every operation of the call), whichever is first.
   */
  private session<T>(signal: AbortSignal, until: number | undefined, work: (page: TeamsPage) => Promise<T>): Promise<T> {
    const deadline = Math.min(Date.now() + this.operationMs, until ?? Infinity);
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(Math.max(0, deadline - Date.now()))]);
    return this.hold(signal, bounded, async lease => {
      let tab = this.tabId ? this.edge.keptTab(this.tabId) : undefined;
      // A kept tab that crashed or was closed no longer answers: it is closed and replaced at once, not used until idle.
      if (tab && !await alive(tab, bounded)) {
        await this.edge.closeKept(tab.targetId);
        this.tabId = undefined;
        tab = undefined;
      }
      if (!tab) {
        tab = await lease.tab(true);
        this.tabId = tab.targetId;
        await tab.send('Emulation.setDeviceMetricsOverride', { width: edgeViewport.width, height: edgeViewport.height,
          deviceScaleFactor: 1, mobile: false, screenWidth: edgeViewport.screenWidth, screenHeight: edgeViewport.screenHeight }, bounded);
      }
      const page = new TeamsPage(tab, bounded, deadline, this.extraHosts);
      await this.open(page);
      return work(page);
    });
  }

  /**
   * Holds the Teams Edge (one Teams operation at a time) under the 'public' policy and turns browser failures into Teams
   * codes. `bounded` is `signal` with the operation deadline: running out of it is teams-slow.
   */
  private hold<T>(signal: AbortSignal, bounded: AbortSignal, work: (lease: EdgeLease) => Promise<T>): Promise<T> {
    const run = this.queue.then(() => this.holdNow(signal, bounded, work));
    this.queue = run.catch(() => {});
    return run;
  }

  private async holdNow<T>(signal: AbortSignal, bounded: AbortSignal, work: (lease: EdgeLease) => Promise<T>): Promise<T> {
    try {
      bounded.throwIfAborted();
      return await this.edge.use('public', bounded, work);
    } catch (error) {
      signal.throwIfAborted();
      if (bounded.aborted) throw new TeamsError('teams-slow', { step: 'deadline' });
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
    const deadline = Date.now() + Math.min(this.shellMs, page.left());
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
  private readonly deadline: number;
  private readonly hosts: readonly string[];
  constructor(tab: EdgeTab, signal: AbortSignal, deadline: number, hosts: readonly string[]) {
    this.tab = tab;
    this.signal = signal;
    this.deadline = deadline;
    this.hosts = hosts;
  }

  /** Milliseconds left of the operation deadline. */
  left() { return Math.max(0, this.deadline - Date.now()); }

  async navigate(url: string) {
    this.signal.throwIfAborted();
    await this.tab.send('Page.navigate', { url }, this.signal);
  }

  async run<T>(op: TeamsOperation, args: Record<string, unknown> = {}): Promise<T> {
    this.signal.throwIfAborted();
    const answer = await this.tab.send<{ result?: { value?: unknown }; exceptionDetails?: unknown }>('Runtime.evaluate',
      { expression: teamsPageScript(op, args, this.hosts), returnByValue: true, timeout: 5_000 }, this.signal);
    if (answer.exceptionDetails || !answer.result || typeof answer.result.value !== 'object' || answer.result.value === null) {
      // A page that throws inside the program (for example while it navigates) answers like a missing landmark.
      return { missing: 'page-script' } as T;
    }
    return answer.result.value as T;
  }

  /** Runs `op` until `done` accepts its result, or returns undefined after `ms`. */
  async until<T>(op: TeamsOperation, done: (value: T) => boolean, ms: number, args: Record<string, unknown> = {}): Promise<T | undefined> {
    const deadline = Date.now() + Math.min(ms, this.left());
    for (;;) {
      const value = await this.run<T>(op, args).catch(() => undefined);
      if (value !== undefined && done(value)) return value;
      if (Date.now() >= deadline) return;
      await pause(poll, undefined, { signal: this.signal });
    }
  }

  /**
   * Removes the search record and its observer from the page. Never throws and never outlasts the operation: when the
   * operation signal has already ended, the command is sent with a short signal of its own and not waited for.
   */
  async disarm() {
    const send = (signal: AbortSignal) => this.tab.send('Runtime.evaluate',
      { expression: teamsPageScript('disarm', {}, this.hosts), returnByValue: true, timeout: 1_000 }, signal).catch(() => undefined);
    if (this.signal.aborted) { void send(AbortSignal.timeout(1_000)); return; }
    await send(this.signal);
  }

  async key(key: 'Enter') {
    const event = { key, code: key, windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
    await this.tab.send('Input.dispatchKeyEvent', { type: 'keyDown', ...event, text: '\r' }, this.signal);
    await this.tab.send('Input.dispatchKeyEvent', { type: 'keyUp', ...event }, this.signal);
  }
}

/** `structural`: `missing` names a row the pane shows that OEP does not know (final, unlike a pane still loading). */
type MessageView = { title?: string; messages: PageMessage[]; content?: boolean; empty?: boolean; missing?: string; structural?: boolean };
type ResultsView = { results?: PageResult[]; empty?: boolean; pending?: boolean; unmatched?: boolean; missing?: string };

const unrecognized = (missing: string) => new TeamsError('teams-layout-unrecognized', { missing });
const normalTitle = (title: string) => title.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();
/** The open pane shows exactly the wanted chat: an open "Alice" is not "Alice Synthetic". */
const sameTitle = (shown: string, wanted: string) => normalTitle(shown).length > 0 && normalTitle(shown) === normalTitle(wanted);

/** A kept tab still answers (it can be gone after a renderer crash or when something closed it). */
async function alive(tab: EdgeTab, signal: AbortSignal) {
  const stop = new AbortController();
  const timer = pause(3_000, false, { signal: stop.signal }).catch(() => false);
  const answer = tab.send('Runtime.evaluate', { expression: '1', returnByValue: true }, signal).then(() => true, () => false);
  try { return await Promise.race([answer, timer]); }
  finally { stop.abort(); }
}

/**
 * Rows must carry a time and a body; when most do not, the page is not the one OEP knows and nothing is returned. The error
 * names the part the rows lack (`<landmark>-time`, `<landmark>-body`). No rows in a container that shows something is the
 * landmark itself.
 */
function checkRows(rows: { at: string; shown?: string; bodied: boolean }[], landmark: string, content = false) {
  if (!rows.length) {
    if (content) throw unrecognized(landmark);
    return;
  }
  // A datetime, or a shown date text Teams uses (the live search results show only text).
  const now = Date.now(), zone = systemTimeZone();
  const timed = (row: { at: string; shown?: string }) => Number.isFinite(Date.parse(row.at)) || Boolean(row.shown && parseShownTime(row.shown, now, zone));
  const good = rows.filter(row => timed(row) && row.bodied).length;
  if (good * 2 >= rows.length) return;
  const untimed = rows.filter(row => !timed(row)).length;
  const unbodied = rows.filter(row => !row.bodied).length;
  throw unrecognized(untimed >= unbodied ? `${landmark}-time` : `${landmark}-body`);
}
