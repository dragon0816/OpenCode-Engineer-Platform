import { createHash, randomBytes } from 'node:crypto';
import { allowedModelTool, statusTool } from './permissions.ts';
import type { Permission } from './permissions.ts';
import { containsTransport, objectRecord, ticketPattern, transportField } from './tool-transport.ts';

export type ToolScope = { agentID: string; workspaceID: string; origin: string; revision: number; model: string;
  name: string; workspaceName: string; permissions: readonly Permission[] };
type Identity = { sessionID: string; runID: string; scope: ToolScope };
type Args = Record<string, unknown>;
export type RunTools = (name: string, args: Args, signal: AbortSignal) => unknown | Promise<unknown>;
export type ToolValidator = (args: Args) => boolean;
/** A short, model-facing reason why arguments do not fit a tool, or undefined when there is nothing specific to say. */
export type ToolExplainer = (args: Args) => string | undefined;
/**
 * A call OEP answers with an error instead of running it: the arguments could not be read (not JSON, or cut off at the
 * model's output limit) or did not fit the tool. The model receives the reason as the tool result and can try again.
 */
export type RejectedCall = { issue: 'arguments-unreadable' | 'arguments-truncated' | 'arguments-invalid'; detail?: string;
  /** Bytes of argument text that arrived before a call was cut off. */
  bytes?: number;
  /** How many calls of this tool were cut off in this turn so far, this one included. */
  repeat?: number };
type Ticket = { launch: string; sessionID: string; runID: string; tool: string; callID: string; argsHash: string; expires: number;
  rejected?: RejectedCall };
type Active = { identity: Identity; signal: AbortSignal; current: () => ToolScope | undefined; fingerprint: string; invoke?: RunTools;
  beforeInvoke?: () => void;
  onAbort: () => void; calls: Set<string>; tickets: Map<string, Ticket>;
  /** Calls cut off at the model's output limit in this turn, per tool. */
  truncated: Map<string, number> };

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  const record = objectRecord(value);
  if (!record) return value;
  return Object.fromEntries(Object.keys(record).sort().map((key) => [key, canonical(record[key])]));
}

export class ToolTickets {
  private readonly launch = randomBytes(32).toString('hex');
  // One attempt per running turn; turns of different conversations run at the same time (owner decision 2026-12-02).
  private readonly active = new Set<Active>();
  private closed = false;
  private readonly now: () => number;
  private readonly ttl: number;
  private readonly validators = new Map<string, ToolValidator>([[statusTool, (args) => !Object.keys(args).length]]);
  private readonly explainers = new Map<string, ToolExplainer>();

  constructor(now = () => performance.now(), ttl = 15_000) {
    this.now = now;
    this.ttl = ttl;
  }

  register(name: string, validate: ToolValidator, explain?: ToolExplainer) {
    if (this.active.size || this.validators.has(name)) throw new Error('Duplicate broker tool');
    this.validators.set(name, validate);
    if (explain) this.explainers.set(name, explain);
  }

  /** Swaps the custom MCP tools after the owner changes a server; OEP's own tools are never replaced here. */
  replaceCustom(previous: readonly string[], next: readonly { name: string; validate: ToolValidator }[]) {
    for (const name of previous) this.validators.delete(name);
    for (const { name, validate } of next) {
      if (this.validators.has(name)) throw new Error('Duplicate broker tool');
      this.validators.set(name, validate);
    }
  }

  brokered = (name: string) => this.validators.has(name);

  private hash(tool: string, args: unknown, validate = true) {
    const record = objectRecord(args);
    if (!record || containsTransport(record) || validate && !this.validators.get(tool)?.(record)) throw new Error('Invalid tool arguments');
    return createHash('sha256').update(JSON.stringify(canonical(record))).digest('hex');
  }

  private explain(tool: string, args: unknown) {
    const record = objectRecord(args);
    try { return record ? this.explainers.get(tool)?.(record)?.slice(0, 600) : undefined; }
    catch { return undefined; }
  }

  private current(attempt: Active) {
    if (!this.active.has(attempt) || attempt.signal.aborted) throw new Error('Tool authorization unavailable');
    let scope: ToolScope | undefined;
    try { scope = attempt.current(); }
    catch { /* Scope resolution failure invalidates the attempt. */ }
    if (!scope || JSON.stringify(scope) !== attempt.fingerprint) {
      this.revoke(attempt);
      throw new Error('Tool authorization changed');
    }
    return scope;
  }

  begin(identity: Identity, signal: AbortSignal, current: () => ToolScope | undefined, invoke?: RunTools, beforeInvoke?: () => void) {
    if (this.closed || signal.aborted || [...this.active].some(({ identity: { sessionID, runID } }) =>
      sessionID === identity.sessionID || runID === identity.runID)) throw new Error('Tool authorization unavailable');
    const close = () => {
      if (this.active.has(attempt)) this.revoke(attempt);
    };
    const attempt: Active = { identity, signal, current, invoke, beforeInvoke, onAbort: close, fingerprint: JSON.stringify(identity.scope),
      calls: new Set(), tickets: new Map(), truncated: new Map() };
    this.active.add(attempt);
    signal.addEventListener('abort', close, { once: true });
    const ticket = (tool: string, callID: string, argsHash: () => string, rejected?: RejectedCall) => {
      const scope = this.current(attempt);
      if (!this.validators.has(tool) || !allowedModelTool(scope.permissions, tool) || !callID || attempt.calls.has(callID)) {
        throw new Error('Tool call unavailable');
      }
      const hash = argsHash();
      const token = `oep-ticket-${randomBytes(32).toString('hex')}`;
      const { sessionID, runID } = attempt.identity;
      attempt.calls.add(callID);
      attempt.tickets.set(token, { launch: this.launch, sessionID, runID, tool, callID, argsHash: hash, expires: this.now() + this.ttl,
        ...(rejected && { rejected }) });
      return token;
    };
    return {
      nonce: randomBytes(32).toString('hex'), close,
      issue: (tool: string, callID: string, args: unknown) => ticket(tool, callID, () => this.hash(tool, args)),
      /**
       * A ticket for a call of an offered OEP tool whose arguments cannot be used. The broker answers it with the reason
       * and never runs the tool, so the turn continues instead of ending at a dropped call. `sent` are the arguments the
       * call carries to OpenCode with the ticket: the model's own when they are an object, otherwise stand-in values that
       * pass OpenCode's schema check so the call reaches the broker.
       */
      reject: (tool: string, callID: string, issue: RejectedCall['issue'], args?: unknown, sent: Args = {}, bytes?: number) => {
        const detail = issue === 'arguments-invalid' ? this.explain(tool, args) : undefined;
        // A model that keeps resending the same oversized call is told exactly what to do instead (a loop guard by instruction;
        // the turn goes on).
        const repeat = issue === 'arguments-truncated' ? (attempt.truncated.get(tool) ?? 0) + 1 : undefined;
        if (repeat) attempt.truncated.set(tool, repeat);
        return ticket(tool, callID, () => this.hash(tool, sent, false), { issue, ...(detail && { detail }),
          ...(bytes !== undefined && { bytes }), ...(repeat && { repeat }) });
      },
    };
  }

  consume(tool: string, input: unknown) {
    const args = objectRecord(input);
    const token = args?.[transportField];
    if (!args || typeof token !== 'string' || !ticketPattern.test(token)) throw new Error('Invalid tool ticket');
    const attempt = [...this.active].find(({ tickets }) => tickets.has(token));
    if (!attempt) throw new Error('Invalid tool ticket');
    const ticket = attempt.tickets.get(token);
    const { sessionID, runID } = attempt.identity;
    if (!ticket || ticket.launch !== this.launch || ticket.sessionID !== sessionID || ticket.runID !== runID ||
        ticket.tool !== tool || !attempt.calls.has(ticket.callID)) throw new Error('Invalid tool ticket');
    if (ticket.expires <= this.now()) {
      attempt.tickets.delete(token);
      throw new Error('Tool ticket expired');
    }
    const scope = this.current(attempt);
    if (!allowedModelTool(scope.permissions, tool)) throw new Error('Tool authorization unavailable');
    const { [transportField]: _token, ...params } = args;
    if (ticket.argsHash !== this.hash(tool, params, !ticket.rejected)) throw new Error('Invalid tool arguments');
    attempt.tickets.delete(token);
    attempt.beforeInvoke?.();
    return { args: params, scope, signal: attempt.signal, invoke: attempt.invoke, ...(ticket.rejected && { rejected: ticket.rejected }),
      assertCurrent: () => { this.current(attempt); } };
  }

  private revoke(attempt: Active) {
    attempt.signal.removeEventListener('abort', attempt.onAbort);
    attempt.tickets.clear();
    this.active.delete(attempt);
  }

  close() {
    this.closed = true;
    for (const attempt of [...this.active]) this.revoke(attempt);
  }
}
