import type { DatabaseSync } from 'node:sqlite';
import { HttpError } from '../http/errors.ts';
import type { CapabilityLibrary } from './capability-library.ts';
import { workflowDigest, type Workflow } from './workflow-definition.ts';
import { checkpointHash, type WorkflowContinuation, type WorkflowPrompt } from './workflow-checkpoint.ts';

export type WorkflowStatus = 'running' | 'awaiting-input' | 'succeeded' | 'failed' | 'cancelled' | 'timed-out' | 'interrupted';
export type WorkflowFile = { name: string; bytes: number; sha256: string; classification?: 'confidential' };
export type WorkflowLog = { step: number; target: string; state: 'running' | 'succeeded' | 'planned' | 'skipped' | 'failed';
  files?: WorkflowFile[]; reason?: string; action?: number;
  /** A failed browser action: what it did, its target (label or selector from the definition), the page path and its wait. */
  detail?: { do: string; target?: string; page?: string; timeoutSeconds?: number };
  /** The limit of the budget that ran out: seconds for time, bytes for data, or a count. */
  limit?: number };
export type WorkflowRun = { id: string; workflow_id: string; digest: string; status: WorkflowStatus; mode: 'preview' | 'run';
  assistant: string; origin: 'owner' | 'chat'; started_at: number; finished_at: number | null; error: string | null; log: WorkflowLog[];
  outputs?: unknown; checkpoint?: WorkflowPrompt };
type StoredRun = Omit<WorkflowRun, 'log' | 'outputs'> & { log: string; outputs: string | null };
const publicRun = ({ log, outputs, ...row }: StoredRun): WorkflowRun =>
  ({ ...row, log: JSON.parse(log), ...(outputs !== null && { outputs: JSON.parse(outputs) }) });

export class WorkflowStore {
  private readonly db: DatabaseSync;
  private readonly transaction: <T>(operation: () => T) => T;
  private readonly library: CapabilityLibrary;

  constructor(db: DatabaseSync, transaction: <T>(operation: () => T) => T, library: CapabilityLibrary) {
    this.db = db;
    this.transaction = transaction;
    this.library = library;
  }

  static verify(db: DatabaseSync) {
    db.prepare('SELECT id, workflow_id, digest, status, mode, assistant, origin, started_at, finished_at, error, log, outputs FROM workflow_runs LIMIT 0');
    db.prepare('SELECT workflow_id, digest, preview_id, approved_at FROM workflow_approvals LIMIT 0');
    db.prepare('SELECT workflow_key, values_json FROM workflow_settings LIMIT 0');
    db.prepare('SELECT run_id, prompt_id, sha256, continuation FROM workflow_inputs LIMIT 0');
    db.prepare('SELECT binding_key, state FROM workflow_channel_forms LIMIT 0');
    db.prepare('SELECT run_id, session_id FROM chat_workflow_previews LIMIT 0');
  }

  linkChatPreview(session: string, run: string) {
    this.db.prepare('INSERT INTO chat_workflow_previews (session_id, run_id) VALUES (?, ?)').run(session, run);
  }

  chatPreviewIds(session: string) {
    return this.db.prepare(`SELECT r.id FROM chat_workflow_previews p JOIN workflow_runs r ON r.id=p.run_id
      WHERE p.session_id=? ORDER BY r.started_at, r.rowid`).all(session).map(row => String(row.id));
  }

  hasChatPreview(session: string, run: string) {
    return Boolean(this.db.prepare('SELECT 1 FROM chat_workflow_previews WHERE session_id=? AND run_id=?').get(session, run));
  }

  settings(id: string) {
    const row = this.db.prepare('SELECT values_json FROM workflow_settings WHERE workflow_key=?').get(this.settingsKey(id));
    return row ? JSON.parse(String(row.values_json)) as Record<string, unknown> : {};
  }

  saveSettings(id: string, values: Record<string, unknown>) {
    this.db.prepare(`INSERT INTO workflow_settings VALUES(?,?)
      ON CONFLICT(workflow_key) DO UPDATE SET values_json=excluded.values_json`).run(this.settingsKey(id), JSON.stringify(values));
  }

  private settingsKey(id: string) {
    return this.library.workflowRevision(id) ? id : id.split('@')[0];
  }

  channelForm(key: string): unknown {
    const row = this.db.prepare('SELECT state FROM workflow_channel_forms WHERE binding_key=?').get(key);
    return row && JSON.parse(String(row.state));
  }

  saveChannelForm(key: string, state?: unknown) {
    if (state === undefined) this.db.prepare('DELETE FROM workflow_channel_forms WHERE binding_key=?').run(key);
    else this.db.prepare(`INSERT INTO workflow_channel_forms VALUES(?,?)
      ON CONFLICT(binding_key) DO UPDATE SET state=excluded.state`).run(key, JSON.stringify(state));
  }

  recover() {
    this.db.prepare(`UPDATE workflow_runs SET status='interrupted',finished_at=?,error=? WHERE status='running' AND
      NOT EXISTS (SELECT 1 FROM workflow_inputs WHERE run_id=workflow_runs.id)`)
      .run(Date.now(), 'workflow-interrupted');
  }

  approved(workflow: Workflow) {
    return Boolean(this.db.prepare('SELECT 1 FROM workflow_approvals WHERE workflow_id=? AND digest=?')
      .get(workflow.id, workflowDigest(workflow)));
  }

  /**
   * The latest successful preview of this exact draft: the owner's, or the assistant's own builder trial (origin 'chat';
   * builder trials are the only chat previews). Either lets the owner install without previewing again (owner decision
   * 2026-12-02, no extra gates).
   */
  latestSuccessfulPreview(workflow: Workflow) {
    return this.db.prepare(`SELECT id FROM workflow_runs WHERE workflow_id=? AND digest=?
      AND mode='preview' AND status='succeeded' ORDER BY started_at DESC,rowid DESC LIMIT 1`)
      .get(workflow.id, workflowDigest(workflow))?.id as string | undefined;
  }

  approve(workflow: Workflow, previewID: string) {
    this.transaction(() => {
      const current = this.library.workflow(workflow.id);
      if (!current || workflowDigest(current) !== workflowDigest(workflow)) throw new HttpError(409, 'workflow-preview-required');
      const preview = this.db.prepare(`SELECT digest FROM workflow_runs
        WHERE id=? AND workflow_id=? AND mode='preview' AND status='succeeded'`).get(previewID, workflow.id);
      if (preview?.digest !== workflowDigest(workflow)) throw new HttpError(409, 'workflow-preview-required');
      this.db.prepare('INSERT OR IGNORE INTO workflow_approvals VALUES (?,?,?,?)').run(workflow.id, preview.digest, previewID, Date.now());
    });
  }

  /**
   * The installed Workflows an assistant may run in chat. An assistant on the LLM Gateway may run every installed Workflow
   * unless the owner turned it off for that assistant (owner decision 2026-12-11); an assistant on an external CLI (Claude
   * Code, Codex, Cursor…) keeps the explicit grant. Installation (approval) is still required either way.
   */
  grants(assistant: string) {
    return this.db.prepare(`SELECT DISTINCT x.id FROM imported_workflows x JOIN workflow_approvals p ON p.workflow_id=x.id
      JOIN agents a ON a.id=? AND a.state='active'
      LEFT JOIN agent_capabilities c ON c.agent_id=a.id AND c.kind='workflow' AND c.capability_id=x.id
      WHERE (c.enabled=1 OR c.enabled IS NULL AND a.id NOT LIKE 'external-%'
        AND COALESCE((SELECT source FROM agent_model_sources WHERE agent_id=a.id),'gateway')='gateway'
        AND NOT EXISTS (SELECT 1 FROM share_installations s WHERE s.kind='workflow' AND s.local_id=x.id
          GROUP BY s.local_id HAVING MAX(s.active)=0)
        AND NOT EXISTS (SELECT 1 FROM workflow_revisions r WHERE r.workflow_id=x.id AND r.discarded=1))
      ORDER BY x.id LIMIT 200`)
      .all(assistant).map(({ id }) => String(id));
  }

  /** Whether the assistant gets installed Workflows by default (it runs on the LLM Gateway). */
  defaultGrant(assistant: string) {
    return !assistant.startsWith('external-') &&
      (this.db.prepare('SELECT source FROM agent_model_sources WHERE agent_id=?').get(assistant)?.source ?? 'gateway') === 'gateway';
  }

  enable(assistant: string, workflow: Workflow, enabled: boolean) {
    if (!this.approved(workflow)) throw new HttpError(409, 'workflow-not-approved');
    const result = this.db.prepare(`INSERT INTO agent_capabilities(agent_id,kind,capability_id,enabled)
      SELECT id,'workflow',?,? FROM agents WHERE id=? AND state='active'
      ON CONFLICT(agent_id,kind,capability_id) DO UPDATE SET enabled=excluded.enabled`).run(workflow.id, Number(enabled), assistant);
    if (!result.changes) throw new HttpError(404, 'workflow-unavailable');
  }

  /** Records a run. `approve` installs the draft with this owner run as its evidence (Run on a draft). */
  start(id: string, workflow: Workflow, mode: WorkflowRun['mode'], assistant: string, origin: WorkflowRun['origin'],
    admit?: (id: string) => void, approve = false) {
    const insert = () => this.db.prepare(`INSERT INTO workflow_runs(id,workflow_id,digest,status,mode,assistant,origin,started_at)
      VALUES(?,?,?,'running',?,?,?,?)`).run(id, workflow.id, workflowDigest(workflow), mode, assistant, origin, Date.now());
    if (!admit && !approve) { insert(); return; }
    this.transaction(() => {
      insert();
      admit?.(id);
      if (approve) {
        const current = this.library.workflow(workflow.id);
        if (!current || workflowDigest(current) !== workflowDigest(workflow)) throw new HttpError(404, 'workflow-unavailable');
        this.db.prepare('INSERT OR IGNORE INTO workflow_approvals VALUES (?,?,?,?)').run(workflow.id, workflowDigest(workflow), id, Date.now());
      }
    });
  }

  append(id: string, item: WorkflowLog) {
    this.db.prepare("UPDATE workflow_runs SET log=json_insert(log,'$[#]',json(?)) WHERE id=? AND status='running'")
      .run(JSON.stringify(item), id);
  }

  finish(id: string, status: Exclude<WorkflowStatus, 'running' | 'awaiting-input'>, error?: string, outputs?: unknown) {
    this.db.prepare("UPDATE workflow_runs SET status=?,finished_at=?,error=?,outputs=? WHERE id=? AND status='running'")
      .run(status, Date.now(), error ?? null, outputs === undefined ? null : JSON.stringify(outputs), id);
  }

  run(id: string) {
    const row = this.db.prepare('SELECT * FROM workflow_runs WHERE id=?').get(id) as StoredRun | undefined;
    if (!row) return;
    const current = publicRun(row);
    const waiting = row.status === 'running' && this.waiting(id);
    return waiting ? { ...current, status: 'awaiting-input' as const, checkpoint: waiting.prompt } : current;
  }

  pause(id: string, item: WorkflowContinuation) {
    const value = JSON.stringify(item);
    this.db.prepare('INSERT INTO workflow_inputs VALUES(?,?,?,?)').run(id, item.prompt.id, checkpointHash(value), value);
  }

  waiting(id: string) {
    const row = this.db.prepare('SELECT prompt_id,sha256,continuation FROM workflow_inputs WHERE run_id=?').get(id);
    if (!row) return;
    const value = String(row.continuation);
    const saved = JSON.parse(value) as WorkflowContinuation;
    if (checkpointHash(value) !== row.sha256 || saved.version !== 1 || saved.prompt.id !== row.prompt_id) {
      throw new Error('Invalid workflow checkpoint');
    }
    return saved;
  }

  waitingRuns() {
    return this.db.prepare(`SELECT r.id, r.workflow_id AS workflowId, r.started_at AS startedAt
      FROM workflow_runs r JOIN workflow_inputs w ON w.run_id=r.id WHERE r.status='running' ORDER BY r.started_at DESC LIMIT 100`)
      .all() as { id: string; workflowId: string; startedAt: number }[];
  }

  claim(id: string, key: string) {
    return Boolean(this.db.prepare('DELETE FROM workflow_inputs WHERE run_id=? AND prompt_id=?').run(id, key).changes);
  }

  history(workflow: string) {
    return this.db.prepare(`SELECT r.id,digest,CASE WHEN w.run_id IS NOT NULL THEN 'awaiting-input' ELSE r.status END AS status,
      mode,assistant,origin,started_at,finished_at,error
      FROM workflow_runs r LEFT JOIN workflow_inputs w ON w.run_id=r.id
      WHERE workflow_id=? ORDER BY started_at DESC,r.rowid DESC LIMIT 20`).all(workflow);
  }
}
