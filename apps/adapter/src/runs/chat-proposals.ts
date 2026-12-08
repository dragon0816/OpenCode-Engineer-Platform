import { randomUUID } from 'node:crypto';
import { objectRecord } from '../opencode/tool-transport.ts';
import { projectRepoUrl } from './project-repository.ts';
import { remoteLocation } from '../knowledge-git/git.ts';
import { identity } from '../share-platform/catalog.ts';
import type { Identity } from '../share-platform/catalog.ts';

export const proposalActions = ['project', 'skill', 'application', 'workflow', 'knowledge', 'mcp'] as const;
export type ProposalAction = typeof proposalActions[number];
export const proposalVariants = {
  project: ['new', 'existing', 'git'],
  skill: ['local', 'folder', 'download', 'marketplace'],
  application: ['local', 'download', 'marketplace'],
  workflow: ['local', 'download', 'marketplace'],
  knowledge: ['local', 'download', 'git', 'git-folder', 'marketplace'],
  mcp: ['local', 'download', 'remote', 'marketplace'],
} as const;
// Server-staged drafts from the capability builder (OEP_AGENT_CAPABILITY_BUILDER 3.1). They have no prepare tool:
// the builder stages them on `oep_build_submit` after its own checks and trials.
export const builderActions = ['builder-workflow', 'builder-skill', 'builder-skill-revision', 'builder-application'] as const;
export type BuilderAction = typeof builderActions[number];
/** Proposal actions by their name before the Applications rename, as receipts written by an older OEP record them. */
export const legacyProposalActions: Readonly<Record<string, ProposalAction | BuilderAction>> =
  { plugin: 'application', 'builder-plugin': 'builder-application' };
// Secret entry (DECISIONS 2026-11-29): a "request input" card. The owner types the value into a masked dialog that posts
// it straight to the adapter; the layer never holds the value, and the agent only learns saved, cancelled or expired.
export const secretAction = 'secret';
export const secretSourceTypes = ['mcp-credential', 'gateway-key', 'project-env'] as const;
export type SecretSourceType = typeof secretSourceTypes[number];
export const officeAction = 'office-operation';
export type AnyProposalAction = ProposalAction | BuilderAction | typeof secretAction | typeof officeAction;
type SourceType = typeof proposalVariants[ProposalAction][number] | 'build' | SecretSourceType | 'office';
const isBuilderAction = (action: unknown): action is BuilderAction => builderActions.includes(action as BuilderAction);
const knownSource = (action: AnyProposalAction, type: unknown) => isBuilderAction(action) ? type === 'build' :
  action === officeAction ? type === 'office' :
  action === secretAction ? secretSourceTypes.includes(type as SecretSourceType) :
  (proposalVariants[action] as readonly unknown[] | undefined)?.includes(type) ?? false;
export type ProposalSource = { name?: string; type: SourceType; url?: string; folder?: string; file?: string; asset?: Identity };
export const approvedHttps = (value: unknown) => {
  if (typeof value !== 'string' || value.length > 2048 || /[\\\s\p{Cc}]/u.test(value)) return;
  const url = URL.parse(value);
  if (url?.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash) return url;
};
const opaque = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
const exact = (record: Record<string, unknown>, fields: string[]) => Object.keys(record).every(key => fields.includes(key));

export function parseProposal(action: ProposalAction, input: unknown): ProposalSource | undefined {
  const record = objectRecord(input);
  if (!record || !exact(record, action === 'project' ? ['name', 'target'] : ['source'])) return;
  const source = objectRecord(action === 'project' ? record.target ?? { type: 'new' } : record.source);
  const name = typeof record.name === 'string' ? record.name.trim().replace(/\s+/gu, ' ') : undefined;
  if (!source || action === 'project' && (!name || name.length > 80 || /\p{Cc}/u.test(record.name as string))) return;
  const type = (proposalVariants[action] as readonly string[]).find(value => value === source.type) as SourceType | undefined;
  if (!type) return;
  if (type === 'new' && exact(source, ['type'])) return { type, name };
  if (type === 'local' && exact(source, ['type', 'file']) && opaque(source.file)) return { type, file: source.file };
  if ((type === 'folder' || type === 'existing' || type === 'git-folder') && exact(source, ['type', 'folder']) &&
      opaque(source.folder)) return { type, name, folder: source.folder };
  if (type === 'marketplace' && exact(source, ['type', 'namespace', 'name', 'version'])) {
    try { return { type, asset: identity(source) }; } catch { return; }
  }
  if (type === 'git' && action === 'project' && exact(source, ['type', 'url', 'folder']) &&
    (source.folder === undefined || opaque(source.folder))) {
    const url = projectRepoUrl(source.url);
    if (url) return { type, name, url, folder: source.folder };
  }
  if ((type === 'download' || type === 'remote' || type === 'git') && exact(source, ['type', 'url'])) {
    const url = type === 'git' ? remoteLocation(source.url) : approvedHttps(source.url)?.href;
    if (url && (type !== 'git' || approvedHttps(url))) return { type, url };
  }
}

/** The paired browser that sent the turn. Only that pairing can review or claim, and unpairing ends the request. */
export type ProposalContext = { owner: string; conversation: string; current: () => boolean };
type ProposalState = 'review_required' | 'review_opened' | 'applying' | 'applied' | 'failed' |
  'owner_cancelled' | 'workflow_imported_pending_approval' | 'mcp_saved_disabled' | 'outcome_unknown';
export type ProposalPlan = {
  route: string; label: string; prefill: Record<string, unknown>;
  artifact?: { name: string; bytes: Buffer; digest: string };
  check?: (input: Record<string, unknown>) => boolean | Promise<boolean>;
  outcome?: ProposalState;
  next?: ProposalPlan;
  cancel?: () => Promise<void>;
  apply?: (signal: AbortSignal) => Promise<unknown>;
};
type Settled = 'applied' | 'owner_cancelled';
/** Builder staging: the draft hash, a guard that the draft still has it, and reconciliation with the existing owner screen. */
export type StagedDraft = {
  digest: string; plan: ProposalPlan; guard: () => boolean; settled?: () => Settled | undefined; settle?: (applied: boolean) => void;
};
/**
 * What the owner sees on a secret card: the agent's label and reason, and the destination in plain words. `target` is the
 * parsed destination handed back to the save route; it is never shown or audited. The value itself never enters the layer.
 */
export type SecretRequest = { key: string; label: string; reason: string; destination: Record<string, string>; target: unknown };
export type SecretWait = 'saved' | 'cancelled' | 'expired' | 'waiting';
type Entry = { action: AnyProposalAction; source: ProposalSource; id: string; expires: number; state: ProposalState;
  context: ProposalContext; plan: ProposalPlan; continuation?: string; fetching?: boolean; secret?: SecretRequest } &
  Partial<Omit<StagedDraft, 'plan'>>;
type Plan = (action: ProposalAction, source: ProposalSource, context: ProposalContext, signal: AbortSignal) => Promise<ProposalPlan>;
type Receipt = { schemaVersion: 1; requestId: string; conversation: string; action: AnyProposalAction; sourceType: SourceType;
  origin: 'owner-chat'; event: string; state: ProposalState; at: number };
type Audit = (entry: Receipt) => void;
const terminal = new Set(['applied', 'failed', 'owner_cancelled', 'workflow_imported_pending_approval', 'mcp_saved_disabled', 'outcome_unknown']);
const idPattern = /^[a-f0-9-]{36}$/;
const ttl = 15 * 60_000;
const closed = (): ProposalPlan => ({ route: '', label: '', prefill: {} });

export class ProposalFault extends Error {}
/** A secret the destination refused (format, Gateway test). The card stays open so the owner can correct it. */
export class SecretRetry extends Error {
  readonly reason: unknown;
  constructor(reason: unknown) { super('secret_retry'); this.reason = reason; }
}

/**
 * The one proposal layer for chat: Doctor prepare tools and capability builder submissions. A prepare or stage emits a
 * public card. Only the paired UI that sent the turn can review, fetch, or atomically claim the continuation, within
 * 15 minutes; unpairing or a restart ends every outstanding request. Audit rows carry enums and opaque IDs only.
 * Interface notes: docs/design/OEP_PROPOSAL_LAYER.md.
 */
export class ChatProposals {
  private readonly entries = new Map<string, Entry>();
  private readonly receipts = new Map<string, Receipt>();
  private readonly secretOutcomes = new Map<string, Exclude<SecretWait, 'waiting'>>();
  private readonly plan: Plan;
  private readonly notify: (conversation: string) => void;
  private readonly audit: Audit;
  private readonly time: () => number;

  constructor(plan: Plan, notify: (conversation: string) => void, audit: Audit, time = Date.now) {
    this.plan = plan;
    this.notify = notify;
    this.audit = audit;
    this.time = time;
  }

  private event(entry: Entry, event: string) {
    const receipt: Receipt = { schemaVersion: 1, requestId: entry.id, conversation: entry.context.conversation,
      action: entry.action, sourceType: entry.source.type, origin: 'owner-chat', event, state: entry.state, at: this.time() };
    this.audit(receipt);
    if (terminal.has(receipt.state)) this.rememberReceipt(receipt);
    if (entry.action === secretAction && (terminal.has(receipt.state) || event === 'expired')) {
      this.secretOutcomes.set(entry.id, receipt.state === 'applied' ? 'saved' : receipt.state === 'owner_cancelled' ? 'cancelled' : 'expired');
      if (this.secretOutcomes.size > 200) this.secretOutcomes.delete(this.secretOutcomes.keys().next().value!);
    }
    this.notify(entry.context.conversation);
  }

  private rememberReceipt(receipt: Receipt) {
    this.receipts.set(receipt.requestId, receipt);
    if (this.receipts.size > 200) this.receipts.delete(this.receipts.keys().next().value!);
  }

  recover(lines: readonly string[]) {
    const latest = new Map<string, Receipt>();
    for (const line of lines) {
      let row: Receipt;
      try { row = JSON.parse(line); } catch { continue; }
      if (typeof row?.action === 'string' && Object.hasOwn(legacyProposalActions, row.action)) {
        row = { ...row, action: legacyProposalActions[row.action] };
      }
      if (row?.schemaVersion !== 1 || row.origin !== 'owner-chat' || !idPattern.test(row.requestId) ||
          !idPattern.test(row.conversation) || !(proposalActions.includes(row.action as ProposalAction) || isBuilderAction(row.action) || row.action === officeAction ||
            row.action === secretAction) ||
          !knownSource(row.action, row.sourceType) ||
          !Number.isSafeInteger(row.at) || row.at < this.time() - 7 * 24 * 3600_000 || row.at > this.time()) continue;
      latest.set(row.requestId, row);
    }
    for (const row of latest.values()) {
      if (terminal.has(row.state)) this.rememberReceipt(row);
      else if (row.state === 'applying' || row.event === 'source_verified' && row.sourceType === 'marketplace') {
        this.rememberReceipt({ ...row, state: 'outcome_unknown' });
      }
    }
  }

  /** Ends a request with a terminal state and tells the builder, which records it on the draft. */
  private close(entry: Entry, state: ProposalState, event: string) {
    this.entries.delete(entry.id);
    entry.state = state;
    entry.plan = closed();
    entry.continuation = undefined;
    this.event(entry, event);
    if (state === 'applied' || state === 'owner_cancelled') this.settle(entry, state === 'applied');
  }

  private settle(entry: Entry, applied: boolean) {
    try { entry.settle?.(applied); } catch { /* The draft record is informational; the outcome stands. */ }
  }

  private reconcile(entry: Entry) {
    if (!entry.settled || entry.state !== 'review_required' && entry.state !== 'review_opened') return false;
    let settled: Settled | undefined;
    try { settled = entry.settled(); } catch { return false; }
    if (settled) this.close(entry, settled, settled === 'applied' ? 'applied' : 'owner_declined');
    return Boolean(settled);
  }

  private expire() {
    for (const [id, entry] of this.entries) {
      // The owner may have acted in the existing screen (Workflow approval, Skill revision) since the last look.
      if (this.reconcile(entry)) continue;
      if (entry.expires > this.time() && entry.context.current()) continue;
      this.entries.delete(id);
      if (entry.state === 'review_required' || entry.state === 'review_opened') {
        if (entry.plan.cancel) entry.state = 'outcome_unknown';
        this.event(entry, entry.plan.cancel ? 'outcome_unknown' : 'expired');
      }
    }
  }

  private card(entry: Entry) {
    const { id: requestId, action, source, expires, state } = entry;
    const secret = entry.secret && { label: entry.secret.label, reason: entry.secret.reason, destination: entry.secret.destination };
    return { requestId, action, sourceType: source.type, expiresAt: new Date(expires).toISOString(), state, reviewTarget: action,
      ...(secret && { secret }) };
  }

  async prepare(action: ProposalAction, input: unknown, context: ProposalContext, signal: AbortSignal) {
    this.expire();
    if (!context.current()) return { state: 'error', code: 'owner_ui_required' };
    const source = parseProposal(action, input);
    if (!source) return { state: 'error', code: 'invalid_input' };
    if (this.entries.size >= 32) return { state: 'error', code: 'conflict' };
    try {
      const plan = await this.plan(action, source, context, signal);
      signal.throwIfAborted();
      if (!context.current() || this.entries.size >= 32) return { state: 'error', code: 'owner_ui_required' };
      if (!this.canStage(plan)) return { state: 'error', code: 'item_too_large' };
      const id = randomUUID();
      const entry: Entry = { action, source, id, context, plan, expires: this.time() + ttl, state: 'review_required' };
      this.entries.set(id, entry);
      this.event(entry, 'prepared');
      return this.card(entry);
    } catch (error) {
      return { state: 'error', code: error instanceof ProposalFault ? error.message : 'invalid_input' };
    }
  }

  /**
   * Builder-facing. Stages a checked and trialed draft for owner review. Never changes product state. The request is bound
   * to the draft hash: a repeated stage of the same hash in the same conversation reuses the outstanding request, and
   * review or claim fails once the guard reports that the draft changed.
   */
  stage(action: BuilderAction | typeof officeAction, context: ProposalContext, draft: StagedDraft) {
    this.expire();
    if (!context.current()) return { state: 'error' as const, code: 'owner_ui_required' };
    if (!isBuilderAction(action) && action !== officeAction || !/^[a-f\d]{64}$/.test(draft.digest)) return { state: 'error' as const, code: 'invalid_input' };
    for (const entry of this.entries.values()) {
      if (entry.action === action && entry.digest === draft.digest && entry.context.owner === context.owner &&
          entry.context.conversation === context.conversation && (entry.state === 'review_required' || entry.state === 'review_opened')) {
        return this.card(entry);
      }
    }
    if (this.entries.size >= 32) return { state: 'error' as const, code: 'conflict' };
    if (!this.canStage(draft.plan)) return { state: 'error' as const, code: 'item_too_large' };
    const { plan, ...binding } = draft;
    const entry: Entry = { action, source: { type: action === officeAction ? 'office' : 'build' }, id: randomUUID(), context, plan, expires: this.time() + ttl,
      state: 'review_required', ...binding };
    this.entries.set(entry.id, entry);
    this.event(entry, 'prepared');
    return this.card(entry);
  }

  /**
   * Model-facing. Shows a "request input" card to the paired browser that sent the turn. A repeated request for the same
   * destination in the same conversation reuses the outstanding card, so the agent can keep waiting after `waiting`.
   */
  requestSecret(context: ProposalContext, sourceType: SecretSourceType, secret: SecretRequest) {
    this.expire();
    if (!context.current()) return { state: 'error' as const, code: 'owner_ui_required' };
    if (!secretSourceTypes.includes(sourceType)) return { state: 'error' as const, code: 'invalid_input' };
    for (const entry of this.entries.values()) {
      if (entry.action === secretAction && entry.secret?.key === secret.key && entry.context.owner === context.owner &&
          entry.context.conversation === context.conversation && (entry.state === 'review_required' || entry.state === 'review_opened')) {
        return this.card(entry);
      }
    }
    if (this.entries.size >= 32) return { state: 'error' as const, code: 'conflict' };
    const entry: Entry = { action: secretAction, source: { type: sourceType }, id: randomUUID(), context, plan: closed(),
      expires: this.time() + ttl, state: 'review_required', secret };
    this.entries.set(entry.id, entry);
    this.event(entry, 'prepared');
    return this.card(entry);
  }

  /** Waits for the owner, at most `ms`. Returns `waiting` while the card is still open, so the tool call stays bounded. */
  async waitSecret(id: string, signal: AbortSignal, ms: number, poll = 250): Promise<SecretWait> {
    const deadline = Date.now() + ms;
    for (;;) {
      this.expire();
      const outcome = this.secretOutcomes.get(id);
      if (outcome) return outcome;
      const entry = this.entries.get(id);
      if (!entry || entry.action !== secretAction) return 'expired';
      if (Date.now() >= deadline) return 'waiting';
      signal.throwIfAborted();
      await new Promise<void>((resolve, reject) => {
        const stop = () => { clearTimeout(timer); reject(signal.reason); };
        const timer = setTimeout(() => { signal.removeEventListener('abort', stop); resolve(); }, poll);
        signal.addEventListener('abort', stop, { once: true });
      });
    }
  }

  /**
   * Owner-facing. Runs `apply` (the destination's existing storage path) once the review continuation matches. The value
   * stays in the caller's closure: the layer never stores, audits or returns it. A SecretRetry keeps the card open.
   */
  async submitSecret(id: string, owner: string, token: unknown, apply: (target: unknown) => Promise<void> | void) {
    const entry = this.entry(id, owner);
    if (entry.action !== secretAction || entry.state !== 'review_opened' || !entry.continuation || entry.continuation !== token ||
        !entry.context.current() || entry.expires <= this.time()) throw new ProposalFault('consent_required');
    entry.state = 'applying';
    try { await apply(entry.secret?.target); }
    catch (error) {
      const retry = error instanceof SecretRetry;
      if (this.entries.get(id) === entry && entry.state === 'applying') {
        if (retry) entry.state = 'review_opened';
        else this.close(entry, 'failed', 'failed');
      }
      throw retry ? error.reason : error;
    }
    if (this.entries.get(id) === entry) this.close(entry, 'applied', 'applied');
  }

  /** Model-facing sanitized state, only within the conversation that prepared the request. */
  state(id: unknown, conversation: string) {
    this.expire();
    const entry = typeof id === 'string' ? this.entries.get(id) : undefined;
    if (entry) return entry.context.conversation === conversation ? this.card(entry) : { state: 'request_expired' as const };
    const receipt = typeof id === 'string' ? this.receipts.get(id) : undefined;
    if (!receipt || receipt.conversation !== conversation) return { state: 'request_expired' as const };
    const { requestId, action, state, sourceType, at } = receipt;
    return { requestId, action, state, sourceType, reviewTarget: action, expiresAt: new Date(at).toISOString() };
  }

  cards(owner: string, conversation: string) {
    this.expire();
    const cards = [...this.entries.values()].filter(entry => entry.context.owner === owner && entry.context.conversation === conversation)
      .map(entry => this.card(entry));
    for (const receipt of this.receipts.values()) {
      if (receipt.conversation !== conversation || this.entries.has(receipt.requestId)) continue;
      const { requestId, action, state, sourceType, at } = receipt;
      cards.push({ requestId, action, state, sourceType, reviewTarget: action, expiresAt: new Date(at).toISOString() });
    }
    return cards;
  }

  pending() {
    this.expire();
    return [...this.entries.values()].filter(entry => entry.state === 'review_required' || entry.state === 'review_opened')
      .map(entry => ({ id: entry.id, session: entry.context.conversation, at: entry.expires - ttl }));
  }

  private entry(id: string, owner: string) {
    this.expire();
    const entry = this.entries.get(id);
    if (!entry || entry.context.owner !== owner ||
      entry.state !== 'review_required' && entry.state !== 'review_opened') throw new ProposalFault('request_expired');
    if (!this.unchanged(entry)) {
      this.close(entry, 'failed', 'failed');
      throw new ProposalFault('target_changed');
    }
    return entry;
  }

  private unchanged(entry: Entry) {
    try { return !entry.guard || entry.guard(); } catch { return false; }
  }

  private canStage(plan: ProposalPlan) {
    const bytes = [...this.entries.values()].reduce((sum, entry) => sum + (entry.plan.artifact?.bytes.length ?? 0), 0);
    return !plan.artifact || bytes + plan.artifact.bytes.length <= 96 * 1024 * 1024;
  }

  review(id: string, owner: string) {
    const entry = this.entry(id, owner);
    if (entry.state === 'review_required') {
      entry.state = 'review_opened';
      this.event(entry, 'review_opened');
    }
    entry.continuation ??= randomUUID();
    return { ...this.card(entry), label: entry.plan.label, continuation: entry.continuation,
      prefill: entry.plan.prefill, hasArtifact: Boolean(entry.plan.artifact) };
  }

  async fetch(id: string, owner: string, token: unknown, download: (action: ProposalAction, url: string, plan: ProposalPlan) => Promise<ProposalPlan>) {
    const entry = this.entry(id, owner);
    if (isBuilderAction(entry.action) || entry.source.type !== 'download' || !entry.source.url || entry.continuation !== token ||
        !entry.continuation || entry.fetching || entry.plan.artifact) throw new ProposalFault('consent_required');
    entry.fetching = true;
    this.event(entry, 'fetch_authorized');
    try {
      const plan = await download(entry.action as ProposalAction, entry.source.url, entry.plan);
      if (this.entry(id, owner) !== entry || entry.continuation !== token) throw new ProposalFault('request_expired');
      if (!this.canStage(plan)) throw new ProposalFault('item_too_large');
      entry.plan = plan;
      this.event(entry, 'source_verified');
      return this.review(id, owner);
    } finally { entry.fetching = false; }
  }

  artifact(id: string, owner: string, token: unknown) {
    const entry = this.entry(id, owner);
    if (entry.continuation !== token || !entry.continuation || !entry.plan.artifact) throw new ProposalFault('consent_required');
    return entry.plan.artifact;
  }

  bindInstall(id: string, owner: string, token: unknown, next: ProposalPlan) {
    const entry = this.entry(id, owner);
    if (entry.continuation !== token || !entry.continuation) throw new ProposalFault('consent_required');
    entry.plan = next;
  }

  async decline(id: string, owner: string, token: unknown) {
    const entry = this.entry(id, owner);
    if (entry.continuation !== token || !entry.continuation) throw new ProposalFault('consent_required');
    entry.state = 'applying';
    const cancel = entry.plan.cancel;
    entry.plan = { route: '', label: '', prefill: {} };
    try {
      await cancel?.();
      entry.state = 'owner_cancelled';
      this.event(entry, 'owner_declined');
      this.settle(entry, false);
    } catch {
      entry.state = 'outcome_unknown';
      this.event(entry, 'outcome_unknown');
      throw new ProposalFault('outcome_unknown');
    }
  }

  async claim(token: string, owner: string, route: string, input?: Record<string, unknown>) {
    this.expire();
    const entry = [...this.entries.values()].find(candidate => candidate.continuation === token && candidate.context.owner === owner);
    if (!entry || entry.state !== 'review_opened' || entry.plan.route !== route || entry.fetching ||
        entry.source.type === 'download' && !entry.plan.artifact && !entry.plan.check) throw new ProposalFault('consent_required');
    entry.state = 'applying';
    try {
      if (entry.plan.check && (!input || !await entry.plan.check(input))) throw new ProposalFault('target_changed');
      if (!this.unchanged(entry)) throw new ProposalFault('target_changed');
      if (!entry.context.current() || entry.expires <= this.time()) throw new ProposalFault('request_expired');
      this.event(entry, 'owner_approved');
    } catch (error) {
      let uncertain = false;
      try { await entry.plan.cancel?.(); } catch { uncertain = true; }
      entry.state = uncertain ? 'outcome_unknown' : 'failed';
      entry.plan = { route: '', label: '', prefill: {} };
      this.event(entry, entry.state);
      throw uncertain ? new ProposalFault('outcome_unknown') : error;
    }
    return {
      artifact: entry.plan.artifact,
      cancel: entry.plan.cancel,
      apply: entry.plan.apply,
      finish: (applied: boolean, next = entry.plan.next, uncertain = false) => {
        if (entry.state !== 'applying') return;
        if (applied && next) {
          entry.plan = next;
          entry.continuation = randomUUID();
          entry.state = 'review_opened';
          this.event(entry, 'source_verified');
          return entry.continuation;
        }
        entry.state = uncertain ? 'outcome_unknown' : applied ? entry.plan.outcome ?? 'applied' : 'failed';
        entry.plan = closed();
        this.event(entry, uncertain ? 'outcome_unknown' : applied ? 'applied' : 'failed');
        if (applied && !uncertain) this.settle(entry, true);
      },
    };
  }
}
