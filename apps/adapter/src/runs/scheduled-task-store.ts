import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { openBiChannelStore } from '../../../../packages/knowledge/src/bi/ownership.ts';
import { atRepo } from '../../../launcher/src/paths.ts';
import type { Recurrence } from './scheduled-recurrence.ts';

export type ScheduleAction = { type: 'agent'; assistantId: string; instruction: string } |
  { type: 'workflow'; workflow: string; input: Record<string, unknown>; legacyAssistantId?: string };
export type ScheduleDefinition = ScheduleAction & { recurrence: Recurrence };
type TaskState = 'active' | 'paused' | 'removed';
type StoredTask = { id: string; name: string; definition: string; state: TaskState; anchor: number; nextCheck: number; revision: number };
export type ScheduledTask = Omit<StoredTask, 'definition'> & { definition: ScheduleDefinition };
export type OccurrenceState = 'queued' | 'running' | 'awaiting_approval' | 'awaiting_input' | 'succeeded' | 'failed' | 'cancelled' |
  'timed_out' | 'indeterminate' | 'missed' | 'expired';
export type TaskOccurrence = { id: string; taskId: string; dueAt: number; state: OccurrenceState; startedAt: number | null;
  finishedAt: number | null; sessionId: string | null; workflowRunId: string | null; reason: string | null };

const taskColumns = 'id,name,definition,state,anchor,next_check AS nextCheck,revision';
const runColumns = `id,task_id AS taskId,due_at AS dueAt,state,started_at AS startedAt,finished_at AS finishedAt,
  session_id AS sessionId,workflow_run_id AS workflowRunId,reason`;
const occupied = "'queued','running','awaiting_approval','awaiting_input','indeterminate'";
function decode(row: StoredTask): ScheduledTask {
  // A pre-existing Workflow may use the saved assistant's model or bound project.
  const { assistantId, legacyAssistantId = assistantId, instruction, workflow, input, recurrence } = JSON.parse(row.definition);
  const definition: ScheduleDefinition = typeof workflow === 'string'
    ? { type: 'workflow', workflow, input: input ?? {}, recurrence, ...(typeof legacyAssistantId === 'string' && { legacyAssistantId }) }
    : { type: 'agent', assistantId, instruction, recurrence };
  return { ...row, definition };
}

export function legacyScheduledRows(directory: string) {
  using source = openBiChannelStore(directory);
  source?.exec('BEGIN');
  const read = (table: string, columns: string) =>
    source?.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table)
      ? source.prepare(`SELECT ${columns} FROM ${table}`).all().map(Object.values) : [];
  return {
    scheduled_bi_legacy: read('bi_schedules', 'id,zone,time,state,since,payload'),
    scheduled_bi_legacy_occurrences: read('bi_occurrences', 'schedule,wall,zone,utc,job,state'),
  };
}

export function migrateScheduledTasks(db: DatabaseSync, webFile: string) {
  db.exec(readFileSync(atRepo('apps/adapter/migrations/029_scheduled_tasks.sql'), 'utf8'));
  for (const [table, rows] of Object.entries(legacyScheduledRows(dirname(webFile)))) {
    const insert = db.prepare(`INSERT INTO ${table} VALUES (?,?,?,?,?,?) ON CONFLICT DO NOTHING`);
    for (const row of rows) insert.run(...row);
  }
}

export class ScheduledTaskStore {
  private readonly db: DatabaseSync;
  readonly transaction: <T>(operation: () => T) => T;

  constructor(db: DatabaseSync, transaction: ScheduledTaskStore['transaction']) {
    this.db = db;
    this.transaction = transaction;
  }

  static verify(db: DatabaseSync) {
    db.prepare('SELECT ' + taskColumns + ' FROM scheduled_agent_tasks LIMIT 0');
    db.prepare('SELECT ' + runColumns + ' FROM scheduled_agent_occurrences LIMIT 0');
    db.prepare('SELECT session_id,task_origin,workflow_id,input,run_id FROM agent_task_conversations LIMIT 0');
    db.prepare('SELECT id,zone,time,state,since,payload FROM scheduled_bi_legacy LIMIT 0');
    db.prepare('SELECT schedule,wall,zone,utc,job,state FROM scheduled_bi_legacy_occurrences LIMIT 0');
  }

  legacy() {
    return {
      schedules: this.db.prepare('SELECT * FROM scheduled_bi_legacy ORDER BY id').all(),
      occurrences: this.db.prepare('SELECT * FROM scheduled_bi_legacy_occurrences ORDER BY utc DESC LIMIT 200').all(),
    };
  }

  get(id: string) {
    const row = this.db.prepare('SELECT ' + taskColumns + ' FROM scheduled_agent_tasks WHERE id=?').get(id) as StoredTask | undefined;
    return row && decode(row);
  }

  list() {
    return (this.db.prepare(`SELECT ${taskColumns} FROM scheduled_agent_tasks WHERE state<>'removed' ORDER BY name,id`).all() as StoredTask[])
      .map(decode);
  }

  due(now: number) {
    return (this.db.prepare(`SELECT ${taskColumns} FROM scheduled_agent_tasks WHERE state='active' AND next_check<=?`).all(now) as StoredTask[])
      .map(decode);
  }

  save(task: ScheduledTask) {
    this.db.prepare(`INSERT INTO scheduled_agent_tasks VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name,definition=excluded.definition,anchor=excluded.anchor,
      next_check=excluded.next_check,revision=excluded.revision`)
      .run(task.id, task.name, JSON.stringify(task.definition), task.state, task.anchor, task.nextCheck, task.revision);
  }

  setState(id: string, state: TaskState, now: number) {
    this.db.prepare("UPDATE scheduled_agent_tasks SET state=?,next_check=? WHERE id=? AND state<>'removed' AND state<>?")
      .run(state, now, id, state);
  }

  checked(id: string, at: number) {
    this.db.prepare('UPDATE scheduled_agent_tasks SET next_check=? WHERE id=?').run(at, id);
  }

  occupied(id: string) {
    return !!this.db.prepare(`SELECT 1 FROM scheduled_agent_occurrences WHERE task_id=? AND state IN (${occupied})`).get(id);
  }

  admit(id: string, task: string, key: string, at: number, state: OccurrenceState, now: number, reason?: string) {
    return !!this.db.prepare(`INSERT INTO scheduled_agent_occurrences(id,task_id,occurrence_key,due_at,state,finished_at,reason)
      VALUES(?,?,?,?,?,?,?) ON CONFLICT(task_id,occurrence_key) DO NOTHING`)
      .run(id, task, key, at, state, state === 'queued' ? null : now, reason ?? null).changes;
  }

  run(id: string) {
    return this.db.prepare('SELECT ' + runColumns + ' FROM scheduled_agent_occurrences WHERE id=?').get(id) as TaskOccurrence | undefined;
  }

  history(task?: string, pending = false) {
    return this.db.prepare(`SELECT ${runColumns} FROM scheduled_agent_occurrences WHERE (? IS NULL OR task_id=?)
      AND (NOT ? OR state IN ('awaiting_approval','awaiting_input','indeterminate'))
      ORDER BY due_at DESC,id LIMIT 200`).all(task ?? null, task ?? null, Number(pending)) as TaskOccurrence[];
  }

  waitingWorkflows() {
    return this.db.prepare(`SELECT ${runColumns} FROM scheduled_agent_occurrences WHERE state='awaiting_input'`).all() as TaskOccurrence[];
  }

  start(id: string, now: number) {
    this.db.prepare("UPDATE scheduled_agent_occurrences SET state='running',started_at=? WHERE id=? AND state='queued'").run(now, id);
  }

  conversation(id: string, session: string) {
    this.db.prepare('UPDATE scheduled_agent_occurrences SET session_id=? WHERE id=?').run(session, id);
  }

  workflow(id: string, run: string) {
    this.db.prepare('UPDATE scheduled_agent_occurrences SET workflow_run_id=? WHERE id=?').run(run, id);
  }

  finish(id: string, state: OccurrenceState, now: number, reason?: string) {
    this.db.prepare(`UPDATE scheduled_agent_occurrences SET state=?,
      finished_at=CASE WHEN ? IN (${occupied}) THEN NULL ELSE ? END,reason=? WHERE id=?`)
      .run(state, state, now, reason ?? null, id);
  }
}
