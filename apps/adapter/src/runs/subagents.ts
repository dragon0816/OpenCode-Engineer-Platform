// Run-scoped sub-agents (PROPOSAL_APPLICATIONS_AND_PLUGINS C.5, phase 3b). A sub-agent runs inside one tool call of a web
// turn on the parent's Gateway model: OEP opens a hidden delegated-origin conversation of the same agent (no sidebar entry), runs one
// turn there with the template's instructions and narrowed grants, and returns its reply as the tool result. It belongs to
// the parent conversation and turn: its card shows there, Stop on the card or on the parent turn ends it, and it never
// outlives the call. oep_run_plugin_agent is its first user; oep_spawn_subagent is meant to share this runner later.
//
// Limits: no nesting (a sub-agent gets neither this tool nor delegation), a 70-second run that always ends inside the
// broker's tool deadline (see subagentTimeoutMs), the owner's per-delegation tool and model-request budget (a template's
// maxTurns can only lower the latter), and a reply cap. It takes no write lease and gets none of OEP's file-writing tools
// (file and workbook writes, terminal, Python, project documents), so the writer lock and folder rules are unchanged.
// That is not "no file is ever written": OEP prepares the hidden conversation's model folder (projected Skills), and a
// plugin MCP tool its template allows runs in that plugin's own server process with whatever file access it has.
import { randomUUID } from 'node:crypto';
import type { AgentPluginBindings } from '../agent-plugins/bindings.ts';
import { narrowSubagentPermissions, type PluginAgentTemplate, subagentInstructions, templateSkills } from '../agent-plugins/subagent-template.ts';
import type { ChatService, DelegatedTurnLease, SubagentScope } from '../http/chat.ts';
import { brokerToolBudget } from '../opencode/broker-mcp.ts';
import type { Permission } from '../opencode/permissions.ts';
import type { SubagentLedger, SubagentStatus } from './subagent-ledger.ts';
import type { WebSession } from './web-store.ts';

/**
 * How long a sub-agent may run, counted from the start of the parent's tool call. The broker answers a tool call itself
 * `brokerToolBudget(timeout)` after receiving it: 79 s with OpenCode's 80 s MCP deadline (more only when a custom MCP
 * server has a longer execution timeout). A sub-agent is stopped at 70 s, or `subagentStopReserveMs` before that
 * budget if it is shorter, and its result returns at the latest `subagentReturnMarginMs` before it (77 s), so the parent
 * always gets the sub-agent's own reason, never the broker's generic timeout.
 */
export const subagentTimeoutMs = 70_000;
/** Time kept between stopping a sub-agent and the broker's deadline for its stop and cleanup. */
export const subagentStopReserveMs = 6_000;
/** The parent's tool result returns at least this long before the broker's deadline, unwound or not. */
export const subagentReturnMarginMs = 2_000;
/** The broker's tool budget when the runtime does not report one: OpenCode's 80 s floor less one second. */
export const defaultToolBudgetMs = brokerToolBudget(80_000);
export type SubagentLimits = { timeoutMs: number; stopReserveMs: number; returnMarginMs: number };
/** The longest reply a sub-agent returns to the parent; the card keeps the first 2,000 characters. */
export const subagentReplyLimit = 12_000;
export const subagentTaskLimit = 4_000;

/** Why a sub-agent did not return a reply, as the tool result and the card say it. */
export const subagentReasons: Readonly<Record<string, { 'zh-TW': string; en: string }>> = {
  'agent-plugin-agent-unknown': { 'zh-TW': '這個智能體沒有啟用此外掛智能體。', en: 'This agent has no such plugin agent enabled.' },
  'agent-plugin-agent-changed': { 'zh-TW': '外掛已停用、移除或更新，子智能體已停止。',
    en: 'The plugin was turned off, removed or updated, so the sub-agent stopped.' },
  'subagent-task-invalid': { 'zh-TW': '工作內容需為 1 到 4,000 個字元。', en: 'The task must be 1 to 4,000 characters.' },
  'subagent-timeout': { 'zh-TW': '子智能體未在 70 秒內完成，已停止。', en: 'The sub-agent did not finish within 70 seconds and was stopped.' },
  'subagent-tool-cap': { 'zh-TW': '子智能體達到工具呼叫次數上限，已停止。', en: 'The sub-agent reached its tool-call limit and was stopped.' },
  'subagent-model-cap': { 'zh-TW': '子智能體達到模型請求次數上限，已停止。', en: 'The sub-agent reached its model-request limit and was stopped.' },
  'subagent-cancelled': { 'zh-TW': '子智能體已停止。', en: 'The sub-agent was stopped.' },
  'subagent-failed': { 'zh-TW': '子智能體未能完成工作。', en: 'The sub-agent could not finish the task.' },
  'subagent-unavailable': { 'zh-TW': '目前無法啟動子智能體。', en: 'The sub-agent could not be started.' },
  'subagent-nested': { 'zh-TW': '子智能體不能再啟動子智能體。', en: 'A sub-agent cannot start sub-agents.' },
  'subagent-service-restarted': { 'zh-TW': 'OEP 重新啟動，子智能體已停止。', en: 'OEP restarted, so the sub-agent stopped.' },
  'subagent-gateway-only': { 'zh-TW': '子智能體只能在 Gateway 模型上執行，已拒絕。',
    en: 'A sub-agent runs only on a Gateway model, so it was refused.' },
};

/** What the runner uses of ChatService. */
export type SubagentChat = Pick<ChatService, 'create' | 'submit' | 'subagentRun' | 'settleSubagentRun'>;

export type SubagentRequest = {
  parent: WebSession; parentRunId: string; agentId: string; workspaceID: string;
  /** `plugin:agent` as the parent model passed it. */
  agent: unknown; task: unknown;
  /** The parent turn's tool-call signal. */
  signal: AbortSignal;
  /** Milliseconds the parent's tool call had left when it reached OEP (the broker's budget); defaultToolBudgetMs when unknown. */
  budgetMs?: number;
  /** The parent turn's grants now, or undefined once they are gone. Read at every sub-agent step. */
  parentGrants: () => { permissions: readonly Permission[]; skills: readonly string[] } | undefined;
};

/** Why a sub-agent's scope could not be derived or its turn was refused; it stops the sub-agent's turn. */
export class SubagentStop extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

const failure = (agent: string | undefined, code: string) => ({ isError: true, status: 'failed', ...(agent && { agent }), error: code,
  reason: subagentReasons[code] ?? subagentReasons['subagent-failed'] });

export class SubagentRunner {
  private readonly ledger: SubagentLedger;
  private readonly chat: SubagentChat;
  private readonly bindings: () => AgentPluginBindings | undefined;
  private readonly budget: () => { tools: number; requests: number };
  private readonly notify: (sessionId: string) => void;
  private readonly redact: (text: string) => string;
  private readonly limits: SubagentLimits;
  private readonly running = new Map<string, { stop: (code: string) => void; done: Promise<unknown> }>();

  constructor(options: { ledger: SubagentLedger; chat: SubagentChat; bindings: () => AgentPluginBindings | undefined;
    budget: () => { tools: number; requests: number }; notify: (sessionId: string) => void; redact: (text: string) => string;
    /** Tests only: shorter limits. The real ones are the constants above. */
    limits?: Partial<SubagentLimits> }) {
    this.redact = options.redact;
    this.limits = { timeoutMs: subagentTimeoutMs, stopReserveMs: subagentStopReserveMs, returnMarginMs: subagentReturnMarginMs,
      ...options.limits };
    this.ledger = options.ledger;
    this.chat = options.chat;
    this.bindings = options.bindings;
    this.budget = options.budget;
    this.notify = options.notify;
  }

  /** Runs `agent` for the parent turn and returns the tool result: the reply, or a reason code in zh-TW and English. */
  async run(request: SubagentRequest): Promise<Record<string, unknown>> {
    const startedAt = performance.now();
    const name = typeof request.agent === 'string' ? request.agent.trim().slice(0, 200) : '';
    const task = typeof request.task === 'string' ? request.task.trim() : '';
    const bindings = this.bindings();
    const template = bindings && name ? bindings.pluginAgentTemplate(request.agentId, name) : undefined;
    if (!bindings || !template) return failure(name || undefined, 'agent-plugin-agent-unknown');
    if (!task || task.length > subagentTaskLimit) return failure(template.id, 'subagent-task-invalid');
    const id = randomUUID();
    this.ledger.start({ id, parentSessionId: request.parent.id, parentRunId: request.parentRunId, agentId: request.agentId,
      template: { plugin: template.plugin, agent: template.agent, digest: template.digest }, task });
    this.notify(request.parent.id);
    const stopped = new AbortController();
    let reason: string | undefined;
    const stop = (code: string) => {
      reason ??= code;
      stopped.abort();
    };
    const current = () => bindings.pluginAgentCurrent(request.agentId, template);
    // Every limit counts from the start of the parent's tool call (slot waits and creating the child included). The child
    // is stopped at the cap or `stopReserveMs` before the broker's deadline, whichever comes first, and the result returns
    // at the latest `returnMarginMs` before that deadline, also when the child has not finished unwinding by then.
    const { timeoutMs, stopReserveMs, returnMarginMs } = this.limits;
    const budget = (request.budgetMs ?? defaultToolBudgetMs) - (performance.now() - startedAt);
    const timer = setTimeout(() => stop('subagent-timeout'), Math.max(0, Math.min(timeoutMs, budget - stopReserveMs)));
    const late = Promise.withResolvers<'late'>();
    const lateTimer = setTimeout(() => late.resolve('late'), Math.max(0, budget - returnMarginMs));
    // Turning the plugin off, removing or updating it stops a running sub-agent at once (the phase 3 rule).
    const watch = setInterval(() => { if (!current()) stop('agent-plugin-agent-changed'); }, 250);
    const signal = AbortSignal.any([request.signal, stopped.signal]);
    const done = Promise.withResolvers<void>();
    this.running.set(id, { stop, done: done.promise });
    // Set by the child's work below; read once it has ended or the result is returned late.
    let status = 'failed' as Exclude<SubagentStatus, 'running'>;
    let reply: string | undefined;
    let truncated = false as boolean;
    let childRunId: string | undefined;
    const work = (async () => {
      try {
        const { tools: toolCap, requests } = this.budget();
        const requestCap = template.maxTurns ? Math.min(requests, template.maxTurns) : requests;
        let usedTools = 0;
        let usedRequests = 0;
        const check = () => {
          if (!current()) stop('agent-plugin-agent-changed');
          signal.throwIfAborted();
        };
        check();
        // The child runs on the parent turn's Gateway model, never on the agent's default: an agent whose default is an
        // external helper can have a conversation switched to Gateway, and a helper would ignore the narrowed scope.
        const session = await this.chat.create('inspector', request.parent.project, request.parent.alias, undefined,
          { agentId: request.agentId, workspaceID: request.workspaceID, origin: 'delegation' }, signal, undefined, undefined,
          { provider: 'gateway', model: request.parent.alias });
        this.ledger.bindChild(id, session.id);
        this.notify(request.parent.id);
        check();
        const scope: SubagentScope = {
          name: template.id, description: template.description,
          narrow: (candidate) => {
            if (!current()) throw new SubagentStop('agent-plugin-agent-changed');
            const parent = request.parentGrants();
            if (!parent) throw new SubagentStop('subagent-unavailable');
            const held = candidate.skills.map(({ name }) => name).filter(skill => parent.skills.includes(skill));
            const { allowed, preloaded } = templateSkills(template, held);
            const permissions = narrowSubagentPermissions(candidate.permissions, parent.permissions, template, allowed);
            return { permissions, skills: candidate.skills.filter(({ name }) => allowed.includes(name)),
              instructions: subagentInstructions(template, candidate.skills.filter(({ name }) => preloaded.includes(name))) };
          },
        };
        const lease: DelegatedTurnLease = {
          id: `subagent:${id}`, start: check, signal, delegation: {
            id, toolCap, subagent: scope,
            beforeTool: () => {
              check();
              if (++usedTools > toolCap) stop('subagent-tool-cap');
              signal.throwIfAborted();
            },
            beforeRequest: () => {
              check();
              if (++usedRequests > requestCap) stop('subagent-model-cap');
              signal.throwIfAborted();
            },
            result: () => check(),
          },
        };
        const input = { id: randomUUID(), text: task, attachments: [], workbook: false };
        await this.chat.submit(session, input, undefined, undefined, lease, signal, undefined, run => {
          childRunId = run.id;
          this.ledger.bindChild(id, session.id, run.id);
        });
        const run = this.chat.subagentRun(input.id);
        if (run?.state === 'verified' && run.delegationReply) {
          status = 'succeeded';
          truncated = run.delegationReply.length > subagentReplyLimit;
          reply = run.delegationReply.slice(0, subagentReplyLimit).toWellFormed();
        } else if (run?.state === 'cancelled' && !reason && !request.signal.aborted) {
          // The turn stopped itself: the tool-call limit of a delegated turn, or a permission change.
          reason = /工具呼叫次數上限/.test(run.errors.at(-1) ?? '') ? 'subagent-tool-cap' : current() ? 'subagent-failed' : 'agent-plugin-agent-changed';
        }
      } catch (error) {
        if (!reason && error instanceof SubagentStop) reason = error.code;
        else if (!reason && !signal.aborted) console.error('OEP could not run a sub-agent:', (error as Error)?.message);
      } finally {
        clearTimeout(timer);
        clearInterval(watch);
        if (childRunId) this.chat.settleSubagentRun(childRunId);
      }
    })();
    const outcome = await Promise.race([work.then(() => 'done' as const, () => 'done' as const), late.promise]);
    clearTimeout(lateTimer);
    if (outcome === 'late') {
      stop('subagent-timeout');
      status = 'failed' as typeof status;
      reply = undefined;
    }
    if (status !== 'succeeded') {
      if (!current()) reason = 'agent-plugin-agent-changed';
      reason ??= request.signal.aborted ? 'subagent-cancelled' : 'subagent-failed';
      status = reason === 'subagent-timeout' ? 'timed_out' : reason === 'subagent-cancelled' ? 'cancelled' : 'failed';
    }
    this.ledger.finish(id, status, status === 'succeeded' ? undefined : reason,
      status === 'succeeded' ? { summary: reply!.slice(0, 2000).toWellFormed(), ...(truncated && { truncated }) } : { reasonCode: reason });
    this.notify(request.parent.id);
    // After a late return the child's stop and cleanup go on; the card's Stop and the parent's Stop wait for them (`done`).
    void work.catch(() => {}).then(() => {
      this.running.delete(id);
      done.resolve();
      this.notify(request.parent.id);
    });
    if (status === 'succeeded') return { status: 'succeeded', agent: template.id, reply, ...(truncated && { truncated }) };
    return failure(template.id, reason!);
  }

  /** The card's Stop. Waits until the sub-agent's turn has ended. */
  async cancel(id: string) {
    const active = this.running.get(id);
    if (active) {
      active.stop('subagent-cancelled');
      await active.done;
    }
    return this.ledger.inspect(id, this.redact);
  }

  /** The owner's Stop of a parent turn ends what it started. Never throws. */
  async cancelForParent(runId: string) {
    await this.cancelAll(() => this.ledger.openForParent(runId));
  }

  /** Archiving or deleting an agent ends its sub-agents. Never throws. */
  async cancelForAgent(agentId: string) {
    await this.cancelAll(() => this.ledger.openForAgent(agentId));
  }

  private async cancelAll(open: () => readonly string[]) {
    let ids: readonly string[];
    try { ids = open(); }
    catch {
      console.error('OEP could not list the sub-agents of a stopped turn');
      return;
    }
    await Promise.allSettled(ids.map(id => this.cancel(id)));
  }

  /** Whether a sub-agent of this runner is running now (rows of an earlier process are closed at start). */
  has(id: string) { return this.running.has(id); }
}
