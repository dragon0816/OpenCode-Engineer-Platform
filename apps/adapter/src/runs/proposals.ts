// Shared "propose from chat → consent card → existing form" layer.
// Used by the capability builder (docs/design/OEP_AGENT_CAPABILITY_BUILDER.md 3.1) and designed for the OEP Doctor
// prepare tools (docs/design/OEP_DOCTOR_AND_SELF_SERVICE.md, appendix B). Interface notes: docs/design/OEP_PROPOSAL_LAYER.md.
//
// Invariants:
// - Model tools can only call prepare() and status(). They never receive the continuation token or reach open/apply.
// - open/apply/decline are reachable only from the paired owner UI (owner auth + CSRF in the HTTP layer).
// - apply needs the one-time continuation issued by open() to the same owner, for the same request and staged digest.
// - Each request is claimed atomically once. Restart, unpairing or expiry ends every outstanding request.
// - Audit records carry enums and opaque IDs only: no paths, URLs, prompt text, contents or tokens.
import { randomBytes, randomUUID } from 'node:crypto';
import { HttpError } from '../http/errors.ts';

export type ProposalOrigin = { sessionID: string; agentID: string; runID: string; origin: 'web' | 'channel' };
// Allowlisted owner UI route keys. Doctor adds its own (for example 'project-wizard', 'mcp-editor').
export type ReviewTarget = 'workflow-review' | 'skill-revision' | 'skill-install' | 'plugin-install' | `doctor-${string}`;
export type ProposalState = 'review_required' | 'review_opened' | 'applied' | 'declined' | 'expired' | 'failed' | 'outcome_unknown';
export type ProposalSummary = Record<string, string | number | boolean | null>;
export type ProposalOutcome = 'pending' | 'applied' | 'declined';

export type ProposalHandler<T> = {
  /** Stable action name, for example 'builder.workflow' or 'doctor.skill-install'. */
  action: string;
  reviewTarget: ReviewTarget;
  /** Lifetime of an unapplied request. Doctor prepares use the 15 minute default. */
  ttlMs?: number;
  /** Data the existing form needs to show the reviewed item. Owner UI only. Must not change product state. */
  open(staged: T, owner: string): unknown | Promise<unknown>;
  /**
   * Applies through the existing operation service, revalidating the staged digest. Omit it when the existing form
   * submits to its own route (Workflow approval, Skill revision approval, plugin install consent).
   */
  apply?(staged: T, input: Record<string, unknown>, owner: string): unknown | Promise<unknown>;
  /** Reconciles with product state, for example when the owner approved the item through the existing route. */
  outcome?(staged: T): ProposalOutcome;
};

export type PrepareInput<T> = { sourceType: string; digest: string; summary: ProposalSummary; staged: T };
export type PrepareResult = { kind: 'proposal'; state: 'review_required'; requestId: string; action: string; sourceType: string;
  reviewTarget: ReviewTarget; expiresAt: number };
export type ProposalAuditEvent = { schema: 1; at: number; request: string; event: 'prepared' | 'review_opened' | 'owner_approved' |
  'owner_declined' | 'expired' | 'applied' | 'failed' | 'outcome_unknown'; action: string; sourceType: string; origin: 'agent-prepare' | 'owner-ui';
  code?: string };

type Request = { id: string; action: string; sourceType: string; digest: string; summary: ProposalSummary; staged: unknown;
  origin: ProposalOrigin; state: ProposalState; createdAt: number; expiresAt: number; continuation?: { token: string; owner: string };
  claimed: boolean; code?: string };

const requestPattern = /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/;
const terminal = new Set<ProposalState>(['applied', 'declined', 'expired', 'failed', 'outcome_unknown']);
const missing = () => new HttpError(404, 'proposal-missing');

export class Proposals {
  private readonly handlers = new Map<string, ProposalHandler<unknown>>();
  private readonly requests = new Map<string, Request>();
  private readonly audit: (event: ProposalAuditEvent) => void;
  private readonly now: () => number;
  private readonly listeners = new Set<(sessionID: string) => void>();

  constructor(audit: (event: ProposalAuditEvent) => void = () => {}, now = Date.now) {
    this.audit = audit;
    this.now = now;
  }

  register<T>(handler: ProposalHandler<T>) {
    if (this.handlers.has(handler.action)) throw new Error('Duplicate proposal action');
    this.handlers.set(handler.action, handler as ProposalHandler<unknown>);
  }

  /** Notifies the owner UI (chat cards and attention) when a request changes. */
  onChange(listener: (sessionID: string) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private record(request: Request, event: ProposalAuditEvent['event'], origin: ProposalAuditEvent['origin'], code?: string) {
    try {
      this.audit({ schema: 1, at: this.now(), request: request.id, event, action: request.action, sourceType: request.sourceType, origin,
        ...(code && { code }) });
    } catch { /* Audit failures never change the request outcome. */ }
  }

  private changed(request: Request) {
    for (const listener of this.listeners) {
      try { listener(request.origin.sessionID); } catch { /* A UI listener cannot block the request. */ }
    }
  }

  private handler(action: string) {
    const handler = this.handlers.get(action);
    if (!handler) throw new Error('Unknown proposal action');
    return handler;
  }

  /** Model-facing. Stages a request for owner review. Never changes product state. */
  prepare<T>(action: string, origin: ProposalOrigin, input: PrepareInput<T>): PrepareResult {
    const handler = this.handler(action);
    if (!/^[a-z][a-z\d.-]{0,63}$/.test(input.sourceType) || !/^[a-f\d]{64}$/.test(input.digest)) throw new Error('Invalid proposal');
    this.sweep();
    // A repeated prepare for the same staged digest in the same conversation reuses the outstanding request.
    for (const existing of this.requests.values()) {
      if (existing.action === action && existing.digest === input.digest && existing.origin.sessionID === origin.sessionID &&
          !terminal.has(existing.state)) {
        existing.staged = input.staged;
        return this.result(existing, handler);
      }
    }
    const createdAt = this.now();
    const request: Request = { id: randomUUID(), action, sourceType: input.sourceType, digest: input.digest, summary: input.summary,
      staged: input.staged, origin, state: 'review_required', createdAt, expiresAt: createdAt + (handler.ttlMs ?? 15 * 60_000), claimed: false };
    this.requests.set(request.id, request);
    this.record(request, 'prepared', 'agent-prepare');
    this.changed(request);
    return this.result(request, handler);
  }

  private result(request: Request, handler: ProposalHandler<unknown>): PrepareResult {
    return { kind: 'proposal', state: 'review_required', requestId: request.id, action: request.action, sourceType: request.sourceType,
      reviewTarget: handler.reviewTarget, expiresAt: request.expiresAt };
  }

  private sweep() {
    const now = this.now();
    for (const request of this.requests.values()) {
      if (!terminal.has(request.state)) {
        const outcome = this.handler(request.action).outcome?.(request.staged);
        if (outcome === 'applied' || outcome === 'declined') {
          request.state = outcome;
          request.continuation = undefined;
          this.record(request, outcome === 'applied' ? 'applied' : 'owner_declined', 'owner-ui');
          this.changed(request);
        } else if (request.expiresAt <= now) {
          request.state = 'expired';
          request.continuation = undefined;
          this.record(request, 'expired', 'owner-ui');
          this.changed(request);
        }
      }
      // Keep terminal receipts for a day so the conversation can still show the outcome.
      if (terminal.has(request.state) && request.createdAt + 24 * 60 * 60_000 <= now) this.requests.delete(request.id);
    }
  }

  private find(id: unknown) {
    this.sweep();
    const request = typeof id === 'string' && requestPattern.test(id) ? this.requests.get(id) : undefined;
    if (!request) throw missing();
    return request;
  }

  /** Model-facing sanitized state, only within the conversation that prepared the request. */
  status(id: unknown, sessionID: string) {
    let request: Request;
    try { request = this.find(id); }
    catch { return { state: 'request_expired' as const }; }
    if (request.origin.sessionID !== sessionID) return { state: 'request_expired' as const };
    return { requestId: request.id, action: request.action, state: request.state, expiresAt: request.expiresAt,
      ...(request.code && { code: request.code }) };
  }

  /** Owner UI: cards for one conversation. */
  cards(sessionID: string) {
    this.sweep();
    return [...this.requests.values()].filter(request => request.origin.sessionID === sessionID)
      .map(request => this.card(request));
  }

  /** Owner UI: requests still waiting for the owner, for the attention badge. */
  pending() {
    this.sweep();
    return [...this.requests.values()].filter(request => !terminal.has(request.state)).map(request => this.card(request));
  }

  private card(request: Request) {
    return { requestId: request.id, action: request.action, reviewTarget: this.handler(request.action).reviewTarget,
      sourceType: request.sourceType, state: request.state, summary: request.summary, createdAt: request.createdAt,
      expiresAt: request.expiresAt, sessionId: request.origin.sessionID };
  }

  /** Owner UI: opens the existing form. Issues a fresh continuation bound to this owner and request. */
  async open(id: unknown, owner: string) {
    const request = this.find(id);
    if (terminal.has(request.state)) throw new HttpError(409, 'proposal-missing');
    const handler = this.handler(request.action);
    const form = await handler.open(request.staged, owner);
    request.state = 'review_opened';
    request.continuation = { token: randomBytes(32).toString('hex'), owner };
    this.record(request, 'review_opened', 'owner-ui');
    this.changed(request);
    return { requestId: request.id, reviewTarget: handler.reviewTarget, action: request.action, summary: request.summary,
      form, continuation: request.continuation.token, expiresAt: request.expiresAt, applies: Boolean(handler.apply) };
  }

  private claim(id: unknown, owner: string, continuation: unknown) {
    const request = this.find(id);
    if (terminal.has(request.state)) throw new HttpError(409, 'proposal-missing');
    if (request.claimed || !request.continuation || typeof continuation !== 'string' ||
        request.continuation.token !== continuation || request.continuation.owner !== owner) {
      throw new HttpError(409, 'proposal-consent-required');
    }
    request.claimed = true;
    request.continuation = undefined;
    return request;
  }

  /** Owner UI: applies through the handler's existing operation. Claimed once; a replay or a stale token fails. */
  async apply(id: unknown, owner: string, continuation: unknown, input: Record<string, unknown> = {}) {
    const request = this.find(id);
    const handler = this.handler(request.action);
    if (!handler.apply) throw new HttpError(409, 'proposal-consent-required');
    this.claim(id, owner, continuation);
    this.record(request, 'owner_approved', 'owner-ui');
    try {
      const result = await handler.apply(request.staged, input, owner);
      request.state = 'applied';
      this.record(request, 'applied', 'owner-ui');
      return result;
    } catch (error) {
      request.state = 'failed';
      request.code = error instanceof HttpError ? error.detail.code : 'failed';
      this.record(request, 'failed', 'owner-ui', request.code);
      throw error;
    } finally { this.changed(request); }
  }

  decline(id: unknown, owner: string, continuation: unknown) {
    const request = this.claim(id, owner, continuation);
    request.state = 'declined';
    this.record(request, 'owner_declined', 'owner-ui');
    this.changed(request);
    return this.card(request);
  }

  /** Ends every outstanding request, for example when the browser is unpaired. Restart starts with none. */
  expireAll() {
    for (const request of this.requests.values()) {
      if (terminal.has(request.state)) continue;
      request.state = 'expired';
      request.continuation = undefined;
      this.record(request, 'expired', 'owner-ui');
      this.changed(request);
    }
  }
}
