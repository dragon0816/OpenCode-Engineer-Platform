import { createHash, randomUUID } from 'node:crypto';
import { HttpError } from '../http/errors.ts';
import type { ChatService } from '../http/chat.ts';
import { describeTurnError } from '../http/messages.ts';
import { objectRecord } from '../opencode/tool-transport.ts';
import { taskCapabilities } from './agent-task.ts';
import type { AgentTaskEffect, AgentTaskRequest, AgentTaskRunner } from './agent-task.ts';
import type { Dispatcher } from './dispatcher.ts';
import { nextOccurrence, occurrences, recurrence, retryWindow, scheduleMinute } from './scheduled-recurrence.ts';
import type { Occurrence } from './scheduled-recurrence.ts';
import type { OccurrenceState, ScheduleDefinition, ScheduledTask, ScheduledTaskStore, TaskOccurrence } from './scheduled-task-store.ts';
import type { WebStore } from './web-store.ts';
import type { WorkLease, WorkOutcome } from './work-items.ts';

type Review = { id: string; occurrence: string; effect: AgentTaskEffect; answer: (approved: boolean) => void };
const kind = 'scheduled-agent-task';
const workKey = (id: string) => kind + ':' + id;
const invalid = () => new HttpError(422, 'scheduled-task-invalid');
const changed = () => new HttpError(409, 'scheduled-task-changed');
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

function executionFields(definition: ScheduleDefinition) {
  const { assistantId, capabilities, workflow, instruction, input } = definition;
  return { assistantId, capabilities, workflow, instruction, input };
}

const runIdentity = (definition: ScheduleDefinition) => hash([executionFields(definition), definition.approvedEffects]);

function workflowOutcome(state: string): OccurrenceState {
  if (state === 'awaiting-input' || state === 'running') return 'awaiting_input';
  if (state === 'timed-out') return 'timed_out';
  if (state === 'succeeded' || state === 'cancelled') return state;
  return 'failed';
}

export class ScheduledTasks {
  private readonly web: WebStore;
  private readonly dispatcher: Dispatcher;
  private readonly runner: AgentTaskRunner;
  private readonly chat: ChatService;
  private readonly clock: () => number;
  private readonly store: ScheduledTaskStore;
  private readonly reviews = new Map<string, Review>();
  private timer?: NodeJS.Timeout;

  constructor(web: WebStore, dispatcher: Dispatcher, runner: AgentTaskRunner, chat: ChatService, clock = Date.now) {
    this.web = web;
    this.dispatcher = dispatcher;
    this.runner = runner;
    this.chat = chat;
    this.clock = clock;
    this.store = web.scheduledTasks();
    dispatcher.register(kind, {
      execute: (item, start, signal) => this.execute(item, start, signal),
      recover: item => this.recover(item),
      recoverBeforeStart: true,
      expireInTransaction: item => this.store.finish(item.id, 'expired', this.clock(), 'scheduled-missed-window'),
      canResolve: (item, outcome) => item.runId ? this.chat.canResolveTurn(item, outcome) : Promise.resolve(outcome !== 'succeeded'),
      resolve: (item, outcome) => this.dispatcher.items.resolve(item.id, item.leaseId, outcome),
      resolved: (item, outcome) => {
        this.chat.resolveTurn(item, outcome);
        if (this.store.run(item.id)?.state !== 'awaiting_input') {
          this.store.finish(item.id, outcome, this.clock(), outcome === 'succeeded' ? undefined : 'scheduled-interrupted');
        }
      },
    });
  }

  start() {
    this.tick();
    this.timer = setInterval(() => {
      try { this.tick(); }
      catch { console.error('OEP could not check scheduled assistant tasks'); }
    }, 1000).unref();
  }

  close() {
    clearInterval(this.timer);
    for (const review of this.reviews.values()) review.answer(false);
  }

  legacy() { return this.store.legacy(); }

  status() {
    const now = this.clock();
    return this.store.list().map(({ id, name, state, revision, anchor, definition }) => ({
      id, name, state, revision, definition, type: 'agent',
      next: state === 'active' ? nextOccurrence(definition.recurrence, anchor, now)?.at : undefined,
      pending: this.store.history(id, true)[0]?.id,
    }));
  }

  history(task?: string, pending = false) {
    if (task && !uuid.test(task)) throw invalid();
    return this.store.history(task, pending).map(run => {
      const review = this.reviews.get(run.id);
      const reason = run.reason ? describeTurnError(run.reason) : undefined;
      const session = run.sessionId ? this.web.taskSessionScope(run.sessionId) : undefined;
      const verification = run.state === 'indeterminate' ? this.dispatcher.items.get(run.id) : undefined;
      return { ...run, assistantId: session?.agentId, workspaceId: session?.workspaceId, reason, taskName: this.store.get(run.taskId)?.name,
        workflow: run.workflowRunId ? this.web.workflowStore().run(run.workflowRunId)?.workflow_id : undefined,
        verification: verification?.state === 'indeterminate' ? verification.leaseId : undefined,
        review: review && { id: review.id, effect: review.effect } };
    });
  }

  options(assistant?: string) {
    return assistant ? this.runner.options(assistant) : { assistants: this.runner.assistants() };
  }

  review(input: Record<string, unknown>) {
    const { id, decision } = input;
    if (typeof id !== 'string' || typeof decision !== 'boolean') throw invalid();
    const review = [...this.reviews.values()].find(item => item.id === id);
    if (!review) throw changed();
    this.reviews.delete(review.occurrence);
    review.answer(decision);
  }

  private draft(input: Record<string, unknown>): ScheduleDefinition {
    const { assistantId, instruction, workflow } = input;
    if (typeof assistantId !== 'string') throw invalid();
    const capabilities = taskCapabilities(input.capabilities);
    let rule;
    try { rule = recurrence(input.recurrence); }
    catch { throw invalid(); }
    const base = { assistantId, capabilities, recurrence: rule, approvedEffects: [] };
    if (typeof workflow === 'string' && input.instruction === undefined) {
      const args = input.input === undefined ? {} : objectRecord(input.input);
      if (!args) throw invalid();
      return { ...base, workflow, input: Object.fromEntries(Object.entries(args).sort(([a], [b]) => a.localeCompare(b))) };
    }
    if (typeof instruction === 'string' && input.workflow === undefined && input.input === undefined) {
      return { ...base, instruction: instruction.trim() };
    }
    throw invalid();
  }

  private previous(id: unknown, revision: unknown) {
    if (id === undefined) return;
    if (typeof id !== 'string' || !uuid.test(id)) throw invalid();
    const previous = this.store.get(id);
    if (!previous || previous.state === 'removed' || previous.revision !== revision) throw changed();
    return previous;
  }

  private plan(definition: ScheduleDefinition, previous?: ScheduledTask) {
    const selected = executionFields(definition);
    const effects = this.runner.effects(selected);
    const required = !previous || hash(executionFields(previous.definition)) !== hash(selected) ||
      previous.definition.approvedEffects.some(effect => !effects.some(({ id }) => id === effect));
    return { required, effects, token: hash([selected, effects.map(({ id }) => id)]) };
  }

  preview(input: Record<string, unknown>) {
    return this.plan(this.draft(input), this.previous(input.id, input.revision));
  }

  save(input: Record<string, unknown>) {
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (!name || name.length > 160 || !name.isWellFormed()) throw invalid();
    const definition = this.draft(input);
    const now = this.clock();
    const saved = this.store.transaction(() => {
      const previous = this.previous(input.id, input.revision);
      const plan = this.plan(definition, previous);
      // Saving the schedule is the owner's request and approves every action it lists (owner directive, DECISIONS
      // 2026-11-30, 1.0.23 gates). An explicit, narrower approvedEffects list from the API is still honoured; actions left
      // out of it wait for the owner during the run. The preview token is accepted and no longer required.
      if (input.approvedEffects !== undefined) {
        if (!Array.isArray(input.approvedEffects) ||
            !input.approvedEffects.every(effect => plan.effects.some(({ id }) => id === effect))) throw invalid();
        definition.approvedEffects = [...new Set<string>(input.approvedEffects)].sort();
      } else {
        definition.approvedEffects = plan.effects.map(({ id }) => id).sort();
      }
      const timingChanged = !previous || hash(previous.definition.recurrence) !== hash(definition.recurrence);
      const taskChanged = !previous || runIdentity(previous.definition) !== runIdentity(definition);
      if (timingChanged && definition.recurrence.kind === 'once' && !nextOccurrence(definition.recurrence, now, now - 1)) throw invalid();
      const id = previous?.id ?? randomUUID();
      this.store.save({ id, name, definition, state: previous?.state ?? 'active',
        anchor: timingChanged ? now : previous.anchor, nextCheck: timingChanged ? now : previous.nextCheck,
        revision: taskChanged || timingChanged ? (previous?.revision ?? 0) + 1 : previous.revision });
      return { id, taskChanged };
    });
    if (saved.taskChanged) this.declinePending(saved.id);
    return { id: saved.id };
  }

  state(input: Record<string, unknown>) {
    const { id, state } = input;
    if (typeof id !== 'string' || !uuid.test(id) || !this.store.get(id) ||
        state !== 'active' && state !== 'paused' && state !== 'removed') throw invalid();
    this.store.setState(id, state, this.clock());
    if (state === 'removed') this.declinePending(id);
  }

  private declinePending(taskId: string) {
    for (const review of this.reviews.values()) {
      if (this.store.run(review.occurrence)?.taskId === taskId) review.answer(false);
    }
  }

  private queue(task: ScheduledTask, occurrence: Occurrence, state: OccurrenceState, now: number, reason?: string) {
    const id = randomUUID();
    if (!this.store.admit(id, task.id, occurrence.key, occurrence.at, state, now, reason) || state !== 'queued') return;
    this.dispatcher.items.enqueue({
      id, agentId: task.definition.assistantId, source: 'schedule', sourceKey: workKey(id), effectClass: 'write',
      scheduleRef: workKey(task.id), expiresAt: occurrence.at + retryWindow + scheduleMinute,
      ...(task.definition.instruction && { run: { store: 'web', id } }),
      payload: { kind, serialKey: workKey(task.id), task: task.id, revision: task.revision },
    }, now);
  }

  tick() {
    const now = this.clock();
    const end = Math.floor(now / scheduleMinute) * scheduleMinute;
    this.store.transaction(() => {
      for (const run of this.store.waitingWorkflows()) {
        const workflow = run.workflowRunId && this.web.workflowStore().run(run.workflowRunId);
        if (!workflow || workflowOutcome(workflow.status) === 'awaiting_input') continue;
        this.store.finish(run.id, workflowOutcome(workflow.status), workflow.finished_at ?? now, workflow.error ?? undefined);
      }
      for (const task of this.store.due(end)) {
        const rule = task.definition.recurrence;
        const expired = occurrences(rule, task.anchor, task.nextCheck, end - retryWindow - 1).next().value;
        if (expired) this.queue(task, expired, 'expired', now, 'scheduled-missed-window');
        const due = [...occurrences(rule, task.anchor, Math.max(task.nextCheck, end - retryWindow), end)];
        const occupied = this.store.occupied(task.id);
        for (const [index, occurrence] of due.entries()) {
          const latest = index === due.length - 1;
          const missed = occupied || !latest;
          this.queue(task, occurrence, missed ? 'missed' : 'queued', now,
            missed ? occupied ? 'scheduled-run-occupied' : 'scheduled-newer-run' : undefined);
        }
        this.store.checked(task.id, end + scheduleMinute);
      }
    });
    this.dispatcher.kick();
  }

  private async execute(item: WorkLease, start: () => void, signal: AbortSignal): Promise<{ state: WorkOutcome; reason?: string }> {
    const task = this.store.get(String(item.payload.task));
    const identity = task && runIdentity(task.definition);
    const current = () => {
      const latest = task && this.store.get(task.id);
      return !!latest && latest.state !== 'removed' && runIdentity(latest.definition) === identity;
    };
    if (!task || task.state !== 'active' || task.revision !== item.payload.revision) {
      this.store.finish(item.id, 'cancelled', this.clock(), 'scheduled-task-changed');
      return { state: 'cancelled' };
    }
    const { recurrence: _recurrence, ...definition } = task.definition;
    const request: AgentTaskRequest = { ...definition, origin: { kind: 'schedule', id: task.id } };
    let refused = false;
    let started = false;
    try {
      const result = await this.runner.runAgentTask(request, {
        id: item.id, signal, current,
        start: () => { start(); started = true; this.store.start(item.id, this.clock()); },
        conversation: session => this.store.conversation(item.id, session.id),
        workflowRun: run => this.store.workflow(item.id, run),
        review: async (effect, stop) => {
          const allowed = await this.waitForReview(item.id, effect, stop);
          refused ||= !allowed;
          return allowed;
        },
        waiting: () => this.reviews.has(item.id),
      });
      const state = result.workflowRunId ? workflowOutcome(result.state) : result.state as WorkOutcome;
      const end = refused && state === 'succeeded' ? 'failed' : state;
      const reason = refused ? 'scheduled-effect-not-approved' : result.reason;
      this.store.finish(item.id, end, this.clock(), reason);
      return { state: end === 'awaiting_input' ? 'succeeded' : end as WorkOutcome };
    } catch (error) {
      const state = signal.aborted && started ? 'indeterminate' : 'failed';
      const reason = error instanceof HttpError ? error.detail.code : 'scheduled-interrupted';
      this.store.finish(item.id, state, this.clock(), reason);
      return { state, reason };
    }
  }

  private async waitForReview(occurrence: string, effect: AgentTaskEffect, signal: AbortSignal) {
    signal.throwIfAborted();
    if (this.reviews.has(occurrence)) return false;
    const reply = Promise.withResolvers<boolean>();
    const review: Review = { id: randomUUID(), occurrence, effect, answer: reply.resolve };
    this.store.finish(occurrence, 'awaiting_approval', this.clock());
    const abort = () => review.answer(false);
    signal.addEventListener('abort', abort, { once: true });
    this.reviews.set(occurrence, review);
    try { return await reply.promise; }
    finally {
      signal.removeEventListener('abort', abort);
      this.reviews.delete(occurrence);
      const run = this.store.run(occurrence);
      this.store.finish(occurrence, run?.startedAt ? 'running' : 'queued', this.clock());
    }
  }

  private async recover(item: WorkLease): Promise<{ state: WorkOutcome; reason?: string } | 'never-started'> {
    const run = this.store.run(item.id);
    if (run?.state === 'queued' && !run.sessionId && item.reasonCode === null) return 'never-started';
    const workflow = run?.workflowRunId && this.web.workflowStore().run(run.workflowRunId);
    const chat = item.reasonCode === null ? undefined : await this.chat.recoverTurn(item);
    const status = workflow ? workflowOutcome(workflow.status) : chat?.state;
    const state = status ?? (item.reasonCode === null ? 'failed' : 'indeterminate');
    if (item.reasonCode === null) this.chat.resolveTurn(item, 'failed');
    const chatReason = item.runId && this.web.hasTurn(item.runId) ? this.web.get(item.runId).errors.at(-1) : undefined;
    this.store.finish(item.id, state, this.clock(), status ? workflow ? workflow.error ?? undefined : chatReason : 'scheduled-interrupted');
    return { state: state === 'awaiting_input' ? 'succeeded' : state as WorkOutcome };
  }
}
