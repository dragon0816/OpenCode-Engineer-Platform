import type { DatabaseSync } from 'node:sqlite';
import { HttpError } from '../http/errors.ts';
import type { CapabilityLibrary } from './capability-library.ts';
import { workflowDigest, type Workflow } from './workflow-definition.ts';

export type WorkflowStatus = 'running' | 'succeeded' | 'failed' | 'cancelled' | 'timed-out' | 'interrupted';
export type WorkflowFile = { name: string; bytes: number; sha256: string };
export type WorkflowLog = { step: number; target: string; state: 'running' | 'succeeded' | 'planned' | 'skipped' | 'failed';
  files?: WorkflowFile[] };
export type WorkflowRun = { id: string; workflow_id: string; digest: string; status: WorkflowStatus; mode: 'preview' | 'run';
  assistant: string; origin: 'owner' | 'chat'; started_at: number; finished_at: number | null; error: string | null; log: WorkflowLog[];
  outputs?: unknown };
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
  }

  recover() {
    this.db.prepare("UPDATE workflow_runs SET status='interrupted',finished_at=?,error=? WHERE status='running'")
      .run(Date.now(), 'workflow-interrupted');
  }

  approved(workflow: Workflow) {
    return Boolean(this.db.prepare('SELECT 1 FROM workflow_approvals WHERE workflow_id=? AND digest=?')
      .get(workflow.id, workflowDigest(workflow)));
  }

  approve(workflow: Workflow, previewID: string) {
    this.transaction(() => {
      const current = this.library.workflow(workflow.id);
      if (!current || workflowDigest(current) !== workflowDigest(workflow)) throw new HttpError(409, 'workflow-preview-required');
      const preview = this.db.prepare(`SELECT digest FROM workflow_runs
        WHERE id=? AND workflow_id=? AND mode='preview' AND origin='owner' AND status='succeeded'`).get(previewID, workflow.id);
      if (preview?.digest !== workflowDigest(workflow)) throw new HttpError(409, 'workflow-preview-required');
      this.db.prepare('INSERT OR IGNORE INTO workflow_approvals VALUES (?,?,?,?)').run(workflow.id, preview.digest, previewID, Date.now());
    });
  }

  grants(assistant: string) {
    return this.db.prepare(`SELECT x.id FROM imported_workflows x JOIN workflow_approvals p ON p.workflow_id=x.id
      JOIN agent_capabilities c ON c.capability_id=x.id
      JOIN agents a ON a.id=c.agent_id
      WHERE c.kind='workflow' AND c.enabled=1 AND a.id=? AND a.state='active' ORDER BY x.id LIMIT 50`)
      .all(assistant).map(({ id }) => String(id));
  }

  enable(assistant: string, workflow: Workflow, enabled: boolean) {
    if (!this.approved(workflow)) throw new HttpError(409, 'workflow-not-approved');
    const result = this.db.prepare(`INSERT INTO agent_capabilities(agent_id,kind,capability_id,enabled)
      SELECT id,'workflow',?,? FROM agents WHERE id=? AND state='active'
      ON CONFLICT(agent_id,kind,capability_id) DO UPDATE SET enabled=excluded.enabled`).run(workflow.id, Number(enabled), assistant);
    if (!result.changes) throw new HttpError(404, 'workflow-unavailable');
  }

  start(id: string, workflow: Workflow, mode: WorkflowRun['mode'], assistant: string, origin: WorkflowRun['origin']) {
    this.db.prepare(`INSERT INTO workflow_runs(id,workflow_id,digest,status,mode,assistant,origin,started_at)
      VALUES(?,?,?,'running',?,?,?,?)`).run(id, workflow.id, workflowDigest(workflow), mode, assistant, origin, Date.now());
  }

  append(id: string, item: WorkflowLog) {
    this.db.prepare("UPDATE workflow_runs SET log=json_insert(log,'$[#]',json(?)) WHERE id=? AND status='running'")
      .run(JSON.stringify(item), id);
  }

  finish(id: string, status: Exclude<WorkflowStatus, 'running'>, error?: string, outputs?: unknown) {
    this.db.prepare("UPDATE workflow_runs SET status=?,finished_at=?,error=?,outputs=? WHERE id=? AND status='running'")
      .run(status, Date.now(), error ?? null, outputs === undefined ? null : JSON.stringify(outputs), id);
  }

  run(id: string) {
    const row = this.db.prepare('SELECT * FROM workflow_runs WHERE id=?').get(id) as StoredRun | undefined;
    return row && publicRun(row);
  }

  history(workflow: string) {
    return this.db.prepare(`SELECT id,digest,status,mode,assistant,origin,started_at,finished_at,error
      FROM workflow_runs WHERE workflow_id=? ORDER BY started_at DESC,rowid DESC LIMIT 20`).all(workflow);
  }
}
