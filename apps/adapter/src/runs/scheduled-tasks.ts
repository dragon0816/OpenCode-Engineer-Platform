import { createHash, randomUUID } from 'node:crypto';
import { HttpError } from '../http/errors.ts';
import type { ChatService } from '../http/chat.ts';
import { describeTurnError } from '../http/messages.ts';
import { objectRecord } from '../opencode/tool-transport.ts';
import type { AgentTaskRunner } from './agent-task.ts';
import type { Dispatcher } from './dispatcher.ts';
import { nextOccurrence, occurrences, recurrence, retryWindow, scheduleMinute } from './scheduled-recurrence.ts';
import type { Occurrence } from './scheduled-recurrence.ts';
import type { OccurrenceState, ScheduleDefinition, ScheduledTask, ScheduledTaskStore, TaskOccurrence } from './scheduled-task-store.ts';
import type { WebStore } from './web-store.ts';
import type { WorkLease, WorkOutcome } from './work-items.ts';
import type { WorkflowService } from './workflow-service.ts';

const kind = 'scheduled-agent-task';
const workKey = (id: string) => kind + ':' + id;
const invalid = () => new HttpError(422, 'scheduled-task-invalid');
const changed = () => new HttpError(409, 'scheduled-task-changed');
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

function executionFields(definition: ScheduleDefinition) {
  return definition.type === 'agent' ? [definition.type, definition.assistantId, definition.instruction] :
    [definition.type, definition.workflow, definition.legacyAssistantId ?? 'main',
      Object.entries(definition.input).sort(([a], [b]) => a.localeCompare(b))];
}

const runIdentity = (definition: ScheduleDefinition) => hash(executionFields(definition));

function workflowOutcome(state: string): WorkOutcome | 'awaiting_input' {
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
  private readonly workflows: WorkflowService;
  private readonly defaultModel: () => string;
  private readonly redact: (value: string) => string;
  private readonly clock: () => number;
  private readonly store: ScheduledTaskStore;
  private timer?: NodeJS.Timeout;

  constructor(web: WebStore, dispatcher: Dispatcher, runner: AgentTaskRunner, chat: ChatService, workflows: WorkflowService,
    defaultModel: () => string, redact: (value: string) => string, clock = Date.now) {
    this.web = web;
    this.dispatcher = dispatcher;
    this.runner = runner;
    this.chat = chat;
    this.workflows = workflows;
    this.defaultModel = defaultModel;
    this.redact = redact;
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
      catch { console.error('OEP could not check scheduled tasks'); }
    }, 1000).unref();
  }

  close() {
    clearInterval(this.timer);
  }

  legacy() { return this.store.legacy(); }

  status() {
    const now = this.clock();
    return this.store.list().map(({ id, name, state, revision, anchor, definition }) => ({
      id, name, state, revision, definition, type: definition.type,
      next: state === 'active' ? nextOccurrence(definition.recurrence, anchor, now)?.at : undefined,
      pending: this.store.history(id, true)[0]?.id,
    }));
  }

  history(task?: string, pending = false) {
    if (task && !uuid.test(task)) throw invalid();
    return this.store.history(task, pending).map(run => {
      const reason = run.reason ? describeTurnError(run.reason) : undefined;
      const session = run.sessionId ? this.web.taskSessionScope(run.sessionId) : undefined;
      const workflow = run.workflowRunId ? this.web.workflowStore().run(run.workflowRunId) : undefined;
      const verification = run.state === 'indeterminate' ? this.dispatcher.items.get(run.id) : undefined;
      return { ...run, assistantId: session?.agentId ?? workflow?.assistant, workspaceId: session?.workspaceId, reason,
        taskName: this.store.get(run.taskId)?.name, workflow: workflow?.workflow_id,
        verification: verification?.state === 'indeterminate' ? verification.leaseId : undefined };
    });
  }

  options() {
    const workflows = this.workflows.libraryEntries().filter(entry => 'state' in entry && entry.state === 'installed')
      .map(({ id, title }) => ({ id, name: title ?? id }));
    return { assistants: this.runner.assistants(), workflows };
  }

  private draft(input: Record<string, unknown>): ScheduleDefinition {
    const { assistantId, instruction, workflow, type = typeof workflow === 'string' ? 'workflow' : 'agent' } = input;
    let rule;
    try { rule = recurrence(input.recurrence); }
    catch { throw invalid(); }
    if (type === 'workflow' && typeof workflow === 'string' && instruction === undefined) {
      const args = input.input === undefined ? {} : objectRecord(input.input);
      if (!args) throw invalid();
      const serialized = JSON.stringify(args);
      if (Buffer.byteLength(serialized) > 128_000 || this.redact(serialized) !== serialized) throw invalid();
      this.workflows.validateScheduledInputs(workflow, args);
      return { type, workflow, input: args, recurrence: rule };
    }
    if (type === 'agent' && typeof assistantId === 'string' && typeof instruction === 'string' && workflow === undefined && input.input === undefined) {
      this.runner.validateScheduledInstruction(assistantId, instruction.trim());
      return { type, assistantId, instruction: instruction.trim(), recurrence: rule };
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

  save(input: Record<string, unknown>) {
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (!name || name.length > 160 || !name.isWellFormed()) throw invalid();
    const definition = this.draft(input);
    const now = this.clock();
    return this.store.transaction(() => {
      const previous = this.previous(input.id, input.revision);
      const saved = previous?.definition;
      if (definition.type === 'workflow' && saved?.type === 'workflow' && definition.workflow === saved.workflow && saved.legacyAssistantId) {
        definition.legacyAssistantId = saved.legacyAssistantId;
      }
      const timingChanged = !previous || hash(previous.definition.recurrence) !== hash(definition.recurrence);
      const taskChanged = !previous || runIdentity(previous.definition) !== runIdentity(definition);
      if (timingChanged && definition.recurrence.kind === 'once' && !nextOccurrence(definition.recurrence, now, now - 1)) throw invalid();
      const id = previous?.id ?? randomUUID();
      this.store.save({ id, name, definition, state: previous?.state ?? 'active',
        anchor: timingChanged ? now : previous.anchor, nextCheck: timingChanged ? now : previous.nextCheck,
        revision: taskChanged || timingChanged ? (previous?.revision ?? 0) + 1 : previous.revision });
      return { id };
    });
  }

  state(input: Record<string, unknown>) {
    const { id, state } = input;
    if (typeof id !== 'string' || !uuid.test(id) || !this.store.get(id) ||
        state !== 'active' && state !== 'paused' && state !== 'removed') throw invalid();
    this.store.setState(id, state, this.clock());
  }

  private queue(task: ScheduledTask, occurrence: Occurrence, state: OccurrenceState, now: number, reason?: string) {
    const id = randomUUID();
    if (!this.store.admit(id, task.id, occurrence.key, occurrence.at, state, now, reason) || state !== 'queued') return;
    const { definition } = task;
    const agent = definition.type === 'agent';
    this.dispatcher.items.enqueue({
      id, agentId: agent ? definition.assistantId : definition.legacyAssistantId ?? 'main',
      source: 'schedule', sourceKey: workKey(id), effectClass: 'write',
      scheduleRef: workKey(task.id), expiresAt: occurrence.at + retryWindow + scheduleMinute,
      ...(agent && { run: { store: 'web', id } }),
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
      const archived = new Set(this.web.agents().filter(({ state }) => state === 'archived').map(({ id }) => id));
      for (const task of this.store.due(end)) {
        const { definition } = task;
        // An archived project or assistant pauses its schedules without changing them. Restoring resumes from the
        // next occurrence, so no missed run fires (DECISIONS 2026-12-02 Project archive).
        if (archived.has(definition.type === 'agent' ? definition.assistantId : definition.legacyAssistantId ?? 'main')) {
          this.store.checked(task.id, end + scheduleMinute);
          continue;
        }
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
    const definition = task.definition;
    let started = false;
    const markStarted = () => { start(); this.store.start(item.id, this.clock()); started = true; };
    try {
      if (definition.type === 'workflow') {
        this.workflows.validateScheduledInputs(definition.workflow, definition.input);
        const job = this.workflows.startOwner(this.workflows.get(definition.workflow), 'run', definition.input, undefined, {
          assistant: definition.legacyAssistantId ?? 'main', defaultModel: this.defaultModel(), current, signal,
          admit: id => { markStarted(); this.store.workflow(item.id, id); },
        });
        const result = await job.done;
        const state = workflowOutcome(result.status);
        this.store.finish(item.id, state, this.clock(), result.error ?? undefined);
        return { state: state === 'awaiting_input' ? 'succeeded' : state };
      }
      const { state, reason } = await this.runner.runScheduledInstruction(definition.assistantId, definition.instruction, {
        id: item.id, signal, current, start: markStarted,
        conversation: session => this.store.conversation(item.id, session.id),
      });
      this.store.finish(item.id, state, this.clock(), reason);
      return { state };
    } catch (error) {
      const state = signal.aborted && started ? 'indeterminate' : 'failed';
      const reason = error instanceof HttpError ? error.detail.code : 'scheduled-interrupted';
      this.store.finish(item.id, state, this.clock(), reason);
      return { state, reason };
    }
  }

  private async recover(item: WorkLease): Promise<{ state: WorkOutcome; reason?: string } | 'never-started'> {
    const run = this.store.run(item.id);
    if (run?.state === 'queued' && !run.sessionId && item.reasonCode === null) return 'never-started';
    const workflow = run?.workflowRunId && this.web.workflowStore().run(run.workflowRunId);
    const chat = !item.runId || item.reasonCode === null ? undefined : await this.chat.recoverTurn(item);
    const status = workflow ? workflowOutcome(workflow.status) : chat?.state;
    const state = status ?? (item.reasonCode === null ? 'failed' : 'indeterminate');
    if (item.reasonCode === null) this.chat.resolveTurn(item, 'failed');
    const chatReason = item.runId && this.web.hasTurn(item.runId) ? this.web.get(item.runId).errors.at(-1) : undefined;
    this.store.finish(item.id, state, this.clock(), status ? workflow ? workflow.error ?? undefined : chatReason : 'scheduled-interrupted');
    return { state: state === 'awaiting_input' ? 'succeeded' : state };
  }
}
