// The record of run-scoped sub-agents (migration 048). A sub-agent runs inside one tool call of a parent turn, so a row
// is `running` only while that call lasts; the runner settles it when the call returns, and a row OEP finds running at
// start (the service stopped mid-call) is closed as cancelled. Cards use the delegation card's shape so the page shows
// them with the same component, Stop and run view.
import { readFileSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { atRepo } from '../../../launcher/src/paths.ts';

export type SubagentStatus = 'running' | 'succeeded' | 'failed' | 'timed_out' | 'cancelled';
export type SubagentTemplateRef = { plugin: string; agent: string; digest: string };
export type SubagentResult = { summary?: string; reasonCode?: string; truncated?: boolean };
type Row = { id: string; parentSessionId: string; parentRunId: string; agentId: string; kind: 'plugin-agent'; template: string;
  task: string; childSessionId: string | null; childRunId: string | null; status: SubagentStatus; reasonCode: string | null;
  result: string | null; createdAt: number; finishedAt: number | null };
const columns = `id, parent_session_id AS parentSessionId, parent_run_id AS parentRunId, agent_id AS agentId, kind, template, task,
  child_session_id AS childSessionId, child_run_id AS childRunId, status, reason_code AS reasonCode, result, created_at AS createdAt,
  finished_at AS finishedAt`;
const definitions = () => readFileSync(atRepo('apps/adapter/migrations/048_subagent_runs.sql'), 'utf8');

export function migrateSubagentRuns(db: DatabaseSync) {
  db.exec(definitions());
}

export function verifySubagentRuns(db: DatabaseSync) {
  db.prepare(`SELECT ${columns} FROM subagent_runs LIMIT 0`);
}

export class SubagentLedger {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  start(row: { id: string; parentSessionId: string; parentRunId: string; agentId: string; template: SubagentTemplateRef; task: string }) {
    this.db.prepare(`INSERT INTO subagent_runs (id, parent_session_id, parent_run_id, agent_id, kind, template, task, status, created_at)
      VALUES (?, ?, ?, ?, 'plugin-agent', ?, ?, 'running', ?)`).run(row.id, row.parentSessionId, row.parentRunId, row.agentId,
      JSON.stringify(row.template), row.task, Date.now());
  }

  bindChild(id: string, sessionId: string, runId?: string) {
    if (!this.db.prepare(`UPDATE subagent_runs SET child_session_id = ?, child_run_id = ? WHERE id = ? AND status = 'running'
      AND (child_session_id IS NULL OR child_session_id = ?) AND child_run_id IS NULL`).run(sessionId, runId ?? null, id, sessionId).changes) {
      throw new Error('Sub-agent is no longer running');
    }
  }

  /** Records how a running sub-agent ended; false when it already ended. */
  finish(id: string, status: Exclude<SubagentStatus, 'running'>, reasonCode: string | undefined, result: SubagentResult) {
    return Boolean(this.db.prepare(`UPDATE subagent_runs SET status = ?, reason_code = ?, result = ?, finished_at = ?
      WHERE id = ? AND status = 'running'`).run(status, reasonCode ?? null, JSON.stringify(result), Date.now(), id).changes);
  }

  get(id: string) {
    return this.db.prepare(`SELECT ${columns} FROM subagent_runs WHERE id = ?`).get(id) as Row | undefined;
  }

  /** Running sub-agents a parent turn started, for the owner's Stop of that turn. */
  openForParent(runId: string) {
    return (this.db.prepare(`SELECT id FROM subagent_runs WHERE parent_run_id = ? AND status = 'running' ORDER BY rowid`).all(runId) as
      { id: string }[]).map(({ id }) => id);
  }

  /** Running sub-agents of an agent's conversations, for archiving or deleting it. */
  openForAgent(agentId: string) {
    return (this.db.prepare(`SELECT id FROM subagent_runs WHERE agent_id = ? AND status = 'running' ORDER BY rowid`).all(agentId) as
      { id: string }[]).map(({ id }) => id);
  }

  /** At start no tool call is open, so no sub-agent can still be running: rows left running are closed as cancelled. */
  closeInterrupted() {
    const rows = this.db.prepare(`UPDATE subagent_runs SET status = 'cancelled', reason_code = 'subagent-service-restarted',
      result = '{"reasonCode":"subagent-service-restarted"}', finished_at = ? WHERE status = 'running' RETURNING child_run_id AS childRunId`)
      .all(Date.now()) as { childRunId: string | null }[];
    return rows.flatMap(({ childRunId }) => childRunId ? [childRunId] : []);
  }

  /** The conversation's sub-agent cards, in the delegation card's shape (`subagent` names the plugin agent). */
  cards(sessionId: string) {
    return (this.db.prepare(`SELECT ${columns} FROM subagent_runs WHERE parent_session_id = ? ORDER BY created_at, rowid`).all(sessionId) as Row[])
      .map(row => {
        const template = JSON.parse(row.template) as SubagentTemplateRef;
        const result = row.result ? JSON.parse(row.result) as SubagentResult : undefined;
        return { delegationId: row.id, status: row.status, parentRunId: row.parentRunId, targetAgentId: row.agentId,
          specialistName: `${template.plugin}:${template.agent}`, subagent: { kind: row.kind, plugin: template.plugin, agent: template.agent },
          unread: false, completedDuringCancellation: false, createdAt: row.createdAt,
          ...(result?.summary && { summary: result.summary }), ...(row.reasonCode && row.status !== 'succeeded' && { reasonCode: row.reasonCode }) };
      });
  }

  /** What the card's run view reads, in the shape of a delegation's detail. The task and the reply summary pass `redact`. */
  inspect(id: string, redact: (text: string) => string) {
    const row = this.get(id);
    if (!row) return;
    const template = JSON.parse(row.template) as SubagentTemplateRef;
    const stored = row.result ? JSON.parse(row.result) as SubagentResult : undefined;
    const result = stored && { ...stored, ...(stored.summary !== undefined && { summary: redact(stored.summary) }) };
    const events = [{ sequence: 1, at: row.createdAt, state: 'running', reasonCode: 'subagent-started' },
      ...row.finishedAt ? [{ sequence: 2, at: row.finishedAt, state: row.status, reasonCode: row.reasonCode ?? row.status }] : []];
    return { receipt: { delegationId: row.id, status: row.status }, result: result && { delegationId: row.id, status: row.status, ...result },
      events, childSessionId: row.childSessionId, childRunId: row.childRunId, task: redact(row.task), agentId: row.agentId,
      subagent: { kind: row.kind, plugin: template.plugin, agent: template.agent } };
  }
}
