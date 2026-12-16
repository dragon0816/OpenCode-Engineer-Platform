// One source of truth for what needs the owner's attention: the 審核 page, approvals and
// checkpoints that wait on the owner, and plugin mailbox events. The web badges, the top bar
// list and the desktop notifications all read this summary.
import type { AttentionPreferences, AttentionStore } from './attention-store.ts';
import { pluginID } from '../plugins/package.ts';

export type LocalizedText = string | Readonly<Record<string, string>>;
export type AttentionGroup = 'review' | 'approvals' | 'plugins';
export type AttentionKind = 'knowledge-review' | 'business-card' | 'capability-draft' | 'scheduled-approval' |
  'workflow-checkpoint' | 'chat-proposal' | 'helper-path-request' | 'agent-path-request' | 'agent-command-request' | 'plugin-event' | 'plugin-important' | 'plugin-failed';
export type AttentionTarget =
  | { view: 'review' }
  | { view: 'capabilities'; tab: 'workflows'; workflow?: string }
  | { view: 'session'; session: string; assistant: string; workspace: string }
  | { view: 'plugin'; plugin: string };

// Items carry identifiers and short names only: never document text, event data or codes.
export type AttentionItem = {
  id: string; kind: AttentionKind; group: AttentionGroup; scope: string; important: boolean;
  at?: number; subject?: LocalizedText; plugin?: string; target: AttentionTarget;
};
type Observed = AttentionItem & { at: number; since: number; unseen: boolean };

export type AttentionSources = {
  knowledgeReviews?: () => { id: string; title: string }[];
  businessCards?: () => { id: string; createdAt: number }[];
  scheduled: () => { id: string; name?: string; state: string; at: number; workflowRunId: string | null }[];
  workflows: () => { checkpoints: { id: string; workflowId: string; title?: string; startedAt: number }[];
    drafts: { id: string; title?: string }[] };
  chatProposals?: () => { id: string; session: string; assistant: string; workspace: string; at: number }[];
  /** Delegations whose helper waits for the owner's answer to a path request, shown on the card in the parent chat. */
  helperRequests?: () => { id: string; sessionId: string; assistant: string; workspace: string; at: number }[];
  /** Gateway turns whose request to read or write outside the project waits for the owner's card (2026-12-10). */
  agentPathRequests?: () => { id: string; sessionId: string; assistant: string; workspace: string; at: number }[];
  agentCommandRequests?: () => { id: string; sessionId: string; assistant: string; workspace: string; at: number }[];
  pluginEvents: () => { id: string; plugin: string; importance: 'normal' | 'important'; state: string; createdAt: number;
    description: LocalizedText }[];
  plugins: () => { id: string; name: LocalizedText }[];
};

export type DesktopUpdate = { badges: boolean; total: number; important: number; alerts: DesktopAlert[] };
export type DesktopAlert =
  | { kind: 'plugin'; plugin: string; name: LocalizedText; important: number; failed: number; target: AttentionTarget }
  | { kind: 'approval'; count: number; target: AttentionTarget };

export function attentionScope(value: unknown) {
  if (typeof value !== 'string') return;
  const [kind, id, ...rest] = value.split(':');
  const valid = rest.length === 0 && (id === undefined ? kind === 'review' || kind === 'capabilities' :
    kind === 'plugin' ? pluginID.test(id) : kind === 'session' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id));
  return valid ? value : undefined;
}
const listSize = 20;

// Each source is read on its own, so one unavailable store cannot hide the others.
function read<T>(source: (() => T[]) | undefined) {
  try { return source?.() ?? []; }
  catch { return []; }
}

export function attentionItems(sources: AttentionSources): AttentionItem[] {
  const items: AttentionItem[] = [];
  for (const review of read(sources.knowledgeReviews)) items.push({ id: 'review:' + review.id, kind: 'knowledge-review',
    group: 'review', scope: 'review', important: false, subject: review.title, target: { view: 'review' } });
  for (const card of read(sources.businessCards)) items.push({ id: 'card:' + card.id, kind: 'business-card', group: 'review',
    scope: 'review', important: false, at: card.createdAt, target: { view: 'review' } });
  const scheduled = read(sources.scheduled);
  for (const run of scheduled) items.push({ id: 'scheduled:' + run.id + ':' + run.state, kind: 'scheduled-approval', group: 'approvals',
    scope: 'review', important: true, at: run.at, subject: run.name, target: { view: 'review' } });
  // A scheduled Workflow that pauses at a checkpoint is listed once, under its scheduled task.
  const scheduledRuns = new Set(scheduled.map(run => run.workflowRunId).filter(Boolean));
  const workflows = (() => {
    try { return sources.workflows(); }
    catch { return { checkpoints: [], drafts: [] }; }
  })();
  for (const run of workflows.checkpoints) {
    if (scheduledRuns.has(run.id)) continue;
    items.push({ id: 'checkpoint:' + run.id, kind: 'workflow-checkpoint', group: 'approvals', scope: 'capabilities', important: true,
      at: run.startedAt, subject: run.title ?? run.workflowId, target: { view: 'capabilities', tab: 'workflows', workflow: run.workflowId } });
  }
  for (const draft of workflows.drafts) items.push({ id: 'draft:' + draft.id, kind: 'capability-draft', group: 'review',
    scope: 'capabilities', important: false, subject: draft.title ?? draft.id, target: { view: 'capabilities', tab: 'workflows', workflow: draft.id } });
  for (const proposal of read(sources.chatProposals)) items.push({ id: 'proposal:' + proposal.id, kind: 'chat-proposal',
    group: 'approvals', scope: 'session:' + proposal.session, important: true, at: proposal.at,
    target: { view: 'session', session: proposal.session, assistant: proposal.assistant, workspace: proposal.workspace } });
  for (const request of read(sources.helperRequests)) items.push({ id: 'helper-path:' + request.id, kind: 'helper-path-request',
    group: 'approvals', scope: 'session:' + request.sessionId, important: true, at: request.at,
    target: { view: 'session', session: request.sessionId, assistant: request.assistant, workspace: request.workspace } });
  for (const request of read(sources.agentPathRequests)) items.push({ id: 'agent-path:' + request.id, kind: 'agent-path-request',
    group: 'approvals', scope: 'session:' + request.sessionId, important: true, at: request.at,
    target: { view: 'session', session: request.sessionId, assistant: request.assistant, workspace: request.workspace } });
  for (const request of read(sources.agentCommandRequests)) items.push({ id: 'agent-command:' + request.id, kind: 'agent-command-request',
    group: 'approvals', scope: 'session:' + request.sessionId, important: true, at: request.at,
    target: { view: 'session', session: request.sessionId, assistant: request.assistant, workspace: request.workspace } });
  const names = new Map(read(sources.plugins).map(plugin => [plugin.id, plugin.name]));
  for (const event of read(sources.pluginEvents)) {
    if (!names.has(event.plugin)) continue;
    const failed = event.state === 'failed';
    // A failure gets its own identifier, so an event that fails after the owner looked becomes new again.
    items.push({ id: (failed ? 'plugin-failed:' : 'plugin-event:') + event.id, plugin: event.plugin,
      kind: failed ? 'plugin-failed' : event.importance === 'important' ? 'plugin-important' : 'plugin-event', group: 'plugins',
      scope: 'plugin:' + event.plugin, important: failed || event.importance === 'important', at: failed ? undefined : event.createdAt,
      subject: event.description, target: { view: 'plugin', plugin: event.plugin } });
  }
  return items;
}

type Count = { count: number; unseen: number; important: number; latestAt: number | null };
const emptyCount = (): Count => ({ count: 0, unseen: 0, important: 0, latestAt: null });
function add(count: Count, item: Observed) {
  count.count++;
  if (item.unseen) count.unseen++;
  if (item.unseen && item.important) count.important++;
  count.latestAt = Math.max(count.latestAt ?? 0, item.at);
}

export class Attention {
  readonly #store: AttentionStore;
  readonly #sources: AttentionSources;
  readonly #clock: () => number;

  constructor(store: AttentionStore, sources: AttentionSources, clock: () => number = Date.now) {
    this.#store = store;
    this.#sources = sources;
    this.#clock = clock;
  }

  // Newness compares when OEP first noticed an item with when the owner last opened its page.
  #observe() {
    const now = this.#clock();
    const items = attentionItems(this.#sources);
    const observed = this.#store.observe(items.map(item => item.id), now);
    const seen = this.#store.seen();
    return items.map((item): Observed => {
      const since = observed.get(item.id) ?? now;
      return { ...item, at: item.at ?? since, since, unseen: since > (seen.get(item.scope) ?? 0) };
    });
  }

  summary() { return this.#summarize(this.#observe()); }

  #summarize(items: Observed[]) {
    const settings: AttentionPreferences = (({ badges, desktop }) => ({ badges, desktop }))(this.#store.preferences());
    const groups = { review: emptyCount(), approvals: emptyCount(), plugins: emptyCount() };
    const scopes: Record<string, Count> = {};
    const plugins: Record<string, Count & { failed: number; name: LocalizedText }> = {};
    const names = new Map(read(this.#sources.plugins).map(plugin => [plugin.id, plugin.name]));
    const total = emptyCount();
    for (const item of items) {
      add(total, item);
      add(groups[item.group], item);
      add(scopes[item.scope] ??= emptyCount(), item);
      if (item.plugin) {
        const plugin = plugins[item.plugin] ??= { ...emptyCount(), failed: 0, name: names.get(item.plugin) ?? item.plugin };
        add(plugin, item);
        if (item.kind === 'plugin-failed') plugin.failed++;
      }
    }
    const latest = items.toSorted((left, right) => Number(right.unseen) - Number(left.unseen) || right.since - left.since).slice(0, listSize)
      .map(({ since: _since, ...item }) => item);
    return { settings, total: total.unseen, important: total.important, count: total.count, latestAt: total.latestAt,
      groups, scopes, plugins, items: latest };
  }

  markSeen(scope: string) {
    // Record what is on the page now first, so items the owner is about to see are not new afterwards.
    this.#observe();
    this.#store.markSeen(scope, this.#clock());
    return this.summary();
  }

  savePreferences(preferences: AttentionPreferences) {
    this.#store.savePreferences(preferences);
    return this.summary();
  }

  // The desktop shell shows the count and notifies once per new important item. The first call
  // after installation only records a starting point, so existing items do not flood the owner.
  desktop(): DesktopUpdate {
    const items = this.#observe();
    const summary = this.#summarize(items);
    const { desktop, notifiedAt } = this.#store.preferences();
    const fresh = notifiedAt === null ? [] : items.filter(item => item.important && item.unseen && item.since > notifiedAt);
    const newest = Math.max(notifiedAt ?? this.#clock(), ...fresh.map(item => item.since));
    if (notifiedAt === null || fresh.length) this.#store.markNotified(newest);
    const alerts: DesktopAlert[] = [];
    if (desktop) {
      const names = new Map(read(this.#sources.plugins).map(plugin => [plugin.id, plugin.name]));
      const byPlugin = Map.groupBy(fresh.filter(item => item.plugin), item => item.plugin!);
      for (const [plugin, events] of byPlugin) alerts.push({ kind: 'plugin', plugin, name: names.get(plugin) ?? plugin,
        important: events.filter(item => item.kind !== 'plugin-failed').length,
        failed: events.filter(item => item.kind === 'plugin-failed').length, target: { view: 'plugin', plugin } });
      const approvals = fresh.filter(item => item.group === 'approvals');
      if (approvals.length) alerts.push({ kind: 'approval', count: approvals.length, target: approvals[0].target });
    }
    return { badges: summary.settings.badges, total: summary.total, important: summary.important, alerts };
  }
}
