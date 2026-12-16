import { agentKindSql } from './agent-kinds.ts';
import type { DatabaseSync } from 'node:sqlite';
import type { Destination } from '../channels/transport.ts';
import type { FileIdentity, RunRecord } from '../../../../packages/contracts/src/run.ts';
import type { DelegationInput } from '../opencode/delegation-tools.ts';
import type { WorkItems } from './work-items.ts';
import type { WorkItem, WorkLease, WorkOutcome } from './work-items.ts';
import type { Provider } from './external-ledger.ts';

export type Classification = 'public' | 'unclassified' | 'confidential';
export type DelegationParent = { store: 'web' | 'channel'; sessionId: string; runId: string; channel?: Destination };
export type DelegationFile = { fileId: string; name: string; bytes: number; sha256: string; mime: string };
/** A delegation that continues an earlier one in the same hidden helper conversation, with the path the owner allowed. */
export type DelegationFollowUp = { sessionId: string; grantPath: string; delegationId: string };
export type ProjectDelegation = { parentAgentId: string; parentRevision: number; agentId: string; revision: number;
  writable: boolean; provider?: Provider };
export type FileManifest = DelegationFile & { sourceId: string; classification: Classification; identity: FileIdentity;
  projection?: FileIdentity };
type Terminal = 'succeeded' | 'needs_input' | 'failed' | 'timed_out' | 'cancelled' | 'indeterminate';
export type DelegationResult = { delegationId: string; status: Terminal; summary?: string; reply?: string; files?: DelegationFile[];
  projectFiles?: string[];
  projectReviews?: RunRecord['delegationProjectReviews'];
  reviewRef?: { reviewId: string }; changes?: { count: number; manifestSha256: string }; reasonCode?: string;
  /** What an external helper itself reported when it failed, sanitized (see external-failure.ts). */
  reasonDetail?: string;
  /** What OEP kept of a failed helper run: exit code and sanitized output tails. */
  helperOutput?: { exit: number | null; stderr?: string; stdout?: string; frames?: string };
  /**
   * A helper asked to read a path outside the project and waits for the owner (status `needs_input`, reason
   * `external-path-request`). The owner answers on the delegation card in the orchestrator's chat (2026-12-09).
   */
  pathRequest?: { path: string; exposesData?: true; decision?: 'allowed' | 'denied' } };
type Metrics = { requests?: number; tools?: number; elapsedMs?: number; version?: string; settingsRevision?: number;
  sourceCount?: number; members?: number; orphans?: number };
type EventRow = { sequence: number; at: number; state: string; reasonCode: string | null; metrics: string | null };
type Row = { id: string; workId: string; parentStore: 'web' | 'channel'; parentSessionId: string; parentRunId: string;
  targetAgentId: string; childSessionId: string | null; childRunId: string | null; requestHash: string;
  status: 'queued' | 'running' | Terminal; reservedRequests: number; reservedTools: number; reservedMs: number;
  usedRequests: number; usedTools: number; elapsedMs: number; createdAt: number; finishedAt: number | null;
  destination: string; result: string | null };
const columns = `d.id, d.work_id AS workId, d.parent_store AS parentStore, d.parent_session_id AS parentSessionId,
  d.parent_run_id AS parentRunId, d.target_agent_id AS targetAgentId, d.child_session_id AS childSessionId, d.child_run_id AS childRunId,
  d.request_hash AS requestHash, d.status, d.reserved_requests AS reservedRequests, d.reserved_tools AS reservedTools,
  d.reserved_ms AS reservedMs, d.used_requests AS usedRequests, d.used_tools AS usedTools, d.elapsed_ms AS elapsedMs,
  d.created_at AS createdAt, d.finished_at AS finishedAt, d.destination, d.result`;

export const budgetFields = {
  delegationsPerMessage: { column: 'delegations_per_message', min: 1, max: 100 },
  executionMsPerDelegation: { column: 'execution_ms_per_delegation', min: 1, max: 600_000 },
  modelRequestsPerDelegation: { column: 'model_requests_per_delegation', min: 1, max: 100 },
  toolCallsPerDelegation: { column: 'tool_calls_per_delegation', min: 1, max: 100 },
  modelRequestsPerMessage: { column: 'model_requests_per_message', min: 1, max: 10_000 },
  toolCallsPerMessage: { column: 'tool_calls_per_message', min: 1, max: 10_000 },
  queueMs: { column: 'queue_ms', min: 1, max: 3_600_000 },
} as const;
const budgetEntries = Object.entries(budgetFields);
export type DelegationBudgets = Record<keyof typeof budgetFields, number>;

function preset(count: number, minutes: number, requests: number, queue: number): DelegationBudgets {
  return { delegationsPerMessage: count, executionMsPerDelegation: minutes * 60_000, modelRequestsPerDelegation: requests,
    toolCallsPerDelegation: requests * 3, modelRequestsPerMessage: requests * count, toolCallsPerMessage: requests * 3 * count,
    queueMs: queue * 60_000 };
}

export const delegationPresets = { lean: preset(2, 3, 6, 5), standard: preset(3, 5, 10, 10), relaxed: preset(5, 10, 20, 20) };
type BudgetChoice = keyof typeof delegationPresets | 'custom';
export function isDelegationPreset(value: unknown): value is keyof typeof delegationPresets {
  return typeof value === 'string' && Object.hasOwn(delegationPresets, value);
}

const budgetChoiceSchema = `CREATE TABLE delegation_budget_choice (
  id INTEGER PRIMARY KEY CHECK(id=1),
  choice TEXT NOT NULL CHECK(choice IN ('lean','standard','relaxed','custom'))
) STRICT`;

export function migrateBudgetChoice(db: DatabaseSync) { db.exec(budgetChoiceSchema); }

export function verifyBudgetChoice(db: DatabaseSync) {
  const sql = db.prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name='delegation_budget_choice'").get()?.sql;
  if (String(sql).replace(/\s+/g, ' ') !== budgetChoiceSchema.replace(/\s+/g, ' ')) {
    throw new Error('Delegation budget choice does not match the migration');
  }
}

export function parseDelegationBudgets(input: Record<string, unknown>) {
  if (Object.keys(input).length !== budgetEntries.length || budgetEntries.some(([key, { min, max }]) => {
    const value = input[key];
    return typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max;
  })) return;
  const budget = input as DelegationBudgets;
  if (budget.modelRequestsPerMessage < budget.modelRequestsPerDelegation || budget.toolCallsPerMessage < budget.toolCallsPerDelegation) return;
  return budget;
}

/** The reason of a delegation whose helper waits for the owner's answer to a path request. */
export const pathRequestReason = 'external-path-request';
/**
 * A project orchestrator's delegation that waits for the owner: a helper's path request without an answer. Such a
 * delegation keeps its turn's delegations open, so the orchestrator is not resumed before the owner answers.
 */
const awaitingOwner = `(d.status='needs_input' AND json_extract(d.result,'$.reasonCode')='${pathRequestReason}'
  AND json_extract(d.result,'$.pathRequest.decision') IS NULL)`;
/**
 * How a delegation the owner stopped settles: with its card's Stop while it ran, or while it still waited in the queue
 * (`cancel` closes a queued one before dispatch). Neither resumes the orchestrator on its own (2026-12-09).
 */
const ownerStops = new Set(['cancelled-by-owner', 'cancelled-before-dispatch']);
export const externalCopyUnsafe = 'external-copy-unsafe';

export class DelegationError extends Error {
  readonly code: string;
  readonly item?: string;
  /** A helper CLI's own sanitized error text, for the failures that carry one (see external-failure.ts). */
  readonly detail?: string;
  /** What OEP keeps of the failed helper run (exit code, sanitized output tails). */
  readonly diagnostics?: DelegationResult['helperOutput'];

  constructor(code: string, item?: string, detail?: string, diagnostics?: DelegationResult['helperOutput']) {
    super(code);
    this.code = code;
    this.item = item;
    this.detail = detail;
    this.diagnostics = diagnostics;
  }
}

export class DelegationLedger {
  private readonly db: DatabaseSync;
  private readonly work: WorkItems;

  constructor(db: DatabaseSync, work: WorkItems) {
    this.db = db;
    this.work = work;
  }

  projectLineage(agent: string, revision: number, redact: (value: string) => string) {
    const rows = this.db.prepare(`SELECT d.id, d.status, d.created_at AS createdAt, d.finished_at AS finishedAt,
      a.name, COALESCE(s.provider, json_extract(w.payload, '$.project.provider'), 'gateway') AS provider,
      CASE WHEN c.decision IS NULL AND c.delegation_id IS NOT NULL AND d.status='queued' THEN 1 ELSE 0 END AS awaiting,
      COALESCE(json_extract(w.payload, '$.task'), CAST(substr(s.content, 1, json_extract(s.manifest, '$.task.bytes')) AS TEXT)) AS task,
      (SELECT e.at FROM delegation_events e WHERE e.delegation_id=d.id AND e.state='running' ORDER BY e.sequence LIMIT 1) AS startedAt
      FROM delegations d JOIN agent_work_items w ON w.id=d.work_id JOIN agents a ON a.id=d.target_agent_id
      LEFT JOIN session_ownership o ON o.session_id=d.parent_session_id AND d.parent_store='web'
      LEFT JOIN external_confirmations c ON c.delegation_id=d.id LEFT JOIN external_snapshots s ON s.id=c.snapshot_id
      WHERE (o.agent_id=? AND json_extract(w.payload, '$.project.parentRevision')=?)
         OR (w.agent_id=? AND json_extract(w.payload, '$.projectRevision')=?)
      ORDER BY d.created_at DESC, d.id DESC`).all(agent, revision, agent, revision);
    return rows.map(({ awaiting, name, task, ...row }) => ({ ...row,
      status: awaiting ? 'awaiting_confirmation' : row.status,
      title: redact(String(task || name)).trim().split(/\r?\n/, 1)[0].slice(0, 160) }));
  }

  atomic<T>(callback: () => T) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = callback();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  budgets() {
    return this.db.prepare(`SELECT ${budgetEntries.map(([key, { column }]) => `${column} AS ${key}`).join(',')}
      FROM delegation_budget_settings WHERE id=1`).get() as DelegationBudgets;
  }

  budgetChoice(values: DelegationBudgets): BudgetChoice {
    const choice = this.db.prepare('SELECT choice FROM delegation_budget_choice WHERE id=1').get()?.choice ?? 'standard';
    return isDelegationPreset(choice) && Object.entries(delegationPresets[choice])
      .every(([key, value]) => values[key as keyof DelegationBudgets] === value) ? choice : 'custom';
  }

  saveBudgets(input: DelegationBudgets, choice: BudgetChoice = 'custom') {
    this.atomic(() => {
      this.db.prepare(`UPDATE delegation_budget_settings SET ${budgetEntries.map(([, { column }]) => column + '=?').join(',')}
        WHERE id=1`).run(...budgetEntries.map(([key]) => input[key as keyof DelegationBudgets]));
      this.db.prepare('INSERT INTO delegation_budget_choice VALUES (1,?) ON CONFLICT(id) DO UPDATE SET choice=excluded.choice').run(choice);
    });
  }

  /**
   * Named assistants and helpers a delegation may go to. For Main (`forMain`) project orchestrators are left out: Main
   * delegates to OEP bots only (owner decision 2026-12-09). Delegation inside a project is unchanged until phase 2 of
   * PROPOSAL_PROJECT_ORCHESTRATORS, which limits project orchestrators to sub-agents.
   */
  specialists(includeExternal = false, forMain = true) {
    return this.db.prepare(`SELECT a.id,a.name,a.introduction,CASE
      WHEN a.state<>'active' THEN 'paused'
      WHEN EXISTS(SELECT 1 FROM agent_work_items w WHERE w.agent_id=a.id AND w.lease_id IS NOT NULL) THEN 'busy'
      WHEN EXISTS(SELECT 1 FROM agent_work_items w WHERE w.agent_id=a.id AND w.state='queued') THEN 'queued'
      ELSE 'available' END AS status
      FROM agents a WHERE a.role='specialist' AND (? = 0 OR ${agentKindSql('a')}<>'project') AND COALESCE((SELECT enabled FROM agent_delegation_settings WHERE agent_id=a.id),1)=1 AND (? OR a.id NOT IN ('external-codex-cli','external-claude-code','external-cursor-agent','external-gemini-cli','external-antigravity-cli','external-copilot-cli'))
      ORDER BY a.created_at,a.id`).all(Number(forMain), Number(includeExternal));
  }

  /**
   * Active OEP bots Main can name: every active specialist that is not a project orchestrator or a standing helper, and
   * whether a delegation may go to it. An assistant whose delegation setting is off (the built-in 業務訪談 assistant by
   * default) works only in its own conversation; Main points the owner there (2026-12-13).
   */
  namedAssistants() {
    return (this.db.prepare(`SELECT a.id,a.name,COALESCE((SELECT enabled FROM agent_delegation_settings WHERE agent_id=a.id),1) AS delegable
      FROM agents a WHERE a.role='specialist' AND a.state='active' AND ${agentKindSql('a')}<>'project'
      AND a.id NOT IN ('external-codex-cli','external-claude-code','external-cursor-agent','external-gemini-cli','external-antigravity-cli','external-copilot-cli')
      ORDER BY a.created_at,a.id`).all() as { id: string; name: string; delegable: number }[])
      .map(({ id, name, delegable }) => ({ id, name: String(name), delegable: delegable === 1 }));
  }

  /** `forMain`: a delegation Main started, which may not go to a project orchestrator (see specialists). */
  checkTarget(id: string, external = false, forMain = true) {
    if (!this.db.prepare(`SELECT 1 FROM agents WHERE id=? AND role='specialist' AND state='active' AND (? = 0 OR ${agentKindSql('agents')}<>'project')
      AND COALESCE((SELECT enabled FROM agent_delegation_settings WHERE agent_id=agents.id),1)=1
      AND (? OR id NOT IN ('external-codex-cli','external-claude-code','external-cursor-agent','external-gemini-cli','external-antigravity-cli','external-copilot-cli'))`)
      .get(id, Number(forMain), Number(external))) {
      throw new DelegationError('DELEGATION_TARGET_UNAVAILABLE');
    }
  }

  /**
   * Who may orchestrate: Main while its delegation setting is on, and a project assistant unless the owner turned its
   * orchestration off (default on, owner decision 2026-12-07; the folder binding is checked by the delegation service).
   * The delegation setting of a specialist means only that it can be delegated to (Tech Lead decision 2026-12-04).
   */
  activeOrchestrator(agent = 'main') {
    return Boolean(this.db.prepare(`SELECT 1 FROM agents WHERE id=? AND state='active' AND (
      role='orchestrator' AND COALESCE((SELECT enabled FROM agent_delegation_settings WHERE agent_id=agents.id),1)=1 OR
      role='specialist' AND builtin_key IS NULL AND COALESCE((SELECT enabled FROM agent_orchestration_choices WHERE agent_id=agents.id),1)=1)`)
      .get(agent));
  }

  attachmentClassification(workspace: string, id: string, hash: string) {
    return this.db.prepare(`SELECT CASE
      WHEN w.classification='confidential' OR f.classification='confidential' THEN 'confidential'
      WHEN w.classification='public' AND f.classification='public' THEN 'public'
      ELSE 'unclassified' END AS classification
      FROM agent_workspaces w LEFT JOIN file_classifications f
        ON f.workspace_id=w.id AND f.file_kind='attachment' AND f.file_id=? AND f.sha256=? WHERE w.id=?`)
      .get(id, hash, workspace)?.classification as Classification | undefined ?? 'unclassified';
  }

  get(id: string) {
    return this.db.prepare(`SELECT ${columns} FROM delegations d WHERE d.id=?`).get(id) as Row | undefined;
  }

  hasFiles(id: string) {
    return Boolean(this.db.prepare('SELECT 1 FROM delegation_files WHERE delegation_id=? LIMIT 1').get(id));
  }

  receipt(row: Row) {
    if (!row.result) return { delegationId: row.id, status: row.status as 'queued' | 'running', noticeCode: 'DELEGATION_ACCEPTED' };
    const result = JSON.parse(row.result) as DelegationResult;
    delete result.reply;
    return result;
  }

  inspect(id: string) {
    const row = this.get(id);
    if (!row) return;
    const events = (this.db.prepare(`SELECT sequence,at,state,reason_code AS reasonCode,metrics FROM delegation_events
      WHERE delegation_id=? ORDER BY sequence`).all(id) as EventRow[]).map(({ metrics, ...event }) =>
      ({ ...event, ...(typeof metrics === 'string' && { metrics: JSON.parse(metrics) as Metrics }) }));
    return { receipt: { delegationId: row.id, status: row.status, noticeCode: 'DELEGATION_ACCEPTED' },
      result: row.result && JSON.parse(row.result) as DelegationResult, events,
      childSessionId: row.childSessionId, childRunId: row.childRunId };
  }

  cards(sessionId: string) {
    const rows = this.db.prepare(`SELECT ${columns},a.name AS specialistName,
      EXISTS (SELECT 1 FROM delegation_notices n WHERE n.delegation_id=d.id AND n.seen_at IS NULL
        AND n.kind IN ('completion','correction')) AS unread,
      EXISTS (SELECT 1 FROM delegation_events e WHERE e.delegation_id=d.id
        AND e.reason_code IN ('completed-during-cancellation','outcome-already-recorded')
        AND d.status IN ('succeeded','needs_input')) AS completedDuringCancellation
      FROM delegations d JOIN agents a ON a.id=d.target_agent_id
      WHERE d.parent_store='web' AND d.parent_session_id=? ORDER BY d.created_at,d.rowid`)
      .all(sessionId) as (Row & { specialistName: string; unread: number; completedDuringCancellation: number })[];
    return rows.map((row) => ({ ...this.receipt(row), parentRunId: row.parentRunId, targetAgentId: row.targetAgentId,
      specialistName: row.specialistName, unread: Boolean(row.unread),
      completedDuringCancellation: Boolean(row.completedDuringCancellation) }));
  }

  markSeen(sessionId: string, id: string) {
    return Boolean(this.db.prepare(`UPDATE delegation_notices SET seen_at=?
      WHERE delegation_id=? AND kind IN ('completion','correction') AND seen_at IS NULL AND EXISTS (
        SELECT 1 FROM delegations WHERE id=? AND parent_store='web' AND parent_session_id=?)`)
      .run(Date.now(), id, id, sessionId).changes);
  }

  channelNotices() {
    return this.db.prepare(`SELECT ${columns},a.name AS specialistName,n.kind,n.effect_key AS effectKey,
      EXISTS(SELECT 1 FROM delegation_notices c WHERE c.delegation_id=d.id AND c.kind='correction') AS corrected
      FROM delegation_notices n JOIN delegations d ON n.delegation_id=d.id JOIN agents a ON a.id=d.target_agent_id
      WHERE d.parent_store='channel' AND n.state='pending' ORDER BY n.rowid`).all() as
      (Row & { specialistName: string; kind: 'acceptance' | 'completion' | 'correction'; effectKey: string; corrected: number })[];
  }

  markOutboxed(effectKey: string) {
    this.db.prepare("UPDATE delegation_notices SET state='outboxed' WHERE effect_key=? AND state='pending'").run(effectKey);
  }

  publicationParent(reviewId: string) {
    if (!reviewId.startsWith('delegation-')) return;
    const row = this.db.prepare(`SELECT ${columns} FROM delegations d WHERE child_run_id=? AND target_agent_id='bi'
      AND status='succeeded' AND json_extract(result,'$.reviewRef.reviewId')=?`)
      .get(reviewId.slice('delegation-'.length), reviewId) as Row | undefined;
    if (!row) return;
    const completionOutboxed = Boolean(this.db.prepare(`SELECT 1 FROM delegation_notices
      WHERE delegation_id=? AND kind IN ('completion','correction') AND state='outboxed'
      AND NOT EXISTS(SELECT 1 FROM delegation_notices WHERE delegation_id=? AND state='pending')`).get(row.id, row.id));
    return { ...row, completionOutboxed };
  }

  /** Queued and running delegations that a parent turn started, for the owner's Stop of that turn. */
  openForParent(store: DelegationParent['store'], runId: string) {
    return this.db.prepare(`SELECT id FROM delegations WHERE parent_store=? AND parent_run_id=? AND status IN ('queued','running')
      ORDER BY rowid`).all(store, runId).map(({ id }) => String(id));
  }

  /**
   * Queued and running delegations of the web conversations an assistant owns, for archiving or deleting it. A
   * delegation can outlive its parent turn, and its child run may belong to another assistant (a standing helper runs
   * under the project's writer), so the assistant's own open turns do not find it.
   */
  openForAgent(agentId: string) {
    return this.db.prepare(`SELECT d.id FROM delegations d JOIN session_ownership o ON o.session_id=d.parent_session_id
      WHERE d.parent_store='web' AND o.agent_id=? AND d.status IN ('queued','running') ORDER BY d.rowid`)
      .all(agentId).map(({ id }) => String(id));
  }

  /** Whether a conversation has any delegation, so its turns keep the tools that list specialists and delegate. */
  hasAny(store: DelegationParent['store'], sessionId: string) {
    return Boolean(this.db.prepare('SELECT 1 FROM delegations WHERE parent_store=? AND parent_session_id=? LIMIT 1').get(store, sessionId));
  }

  /** Whether a conversation has a finished delegation, so its turns are offered the tool that reads a result again. */
  hasFinished(store: DelegationParent['store'], sessionId: string) {
    return Boolean(this.db.prepare('SELECT 1 FROM delegations WHERE parent_store=? AND parent_session_id=? AND finished_at IS NOT NULL LIMIT 1')
      .get(store, sessionId));
  }

  /**
   * One delegation of this conversation for the orchestrator that reads it again: the whole summary that was kept, the
   * files it exported and, when it did not succeed, why. Nothing for a delegation of another conversation.
   */
  resultFor(store: DelegationParent['store'], sessionId: string, id: string) {
    const row = this.db.prepare(`SELECT d.status,d.result,a.name FROM delegations d JOIN agents a ON a.id=d.target_agent_id
      WHERE d.id=? AND d.parent_store=? AND d.parent_session_id=?`).get(id, store, sessionId);
    if (!row) return;
    const { status, name } = row;
    if (!row.result) return { delegationId: id, specialist: name, status };
    const { summary, reply, files, projectFiles, projectReviews, reviewRef, reasonCode, reasonDetail, helperOutput, changes, pathRequest } =
      JSON.parse(String(row.result)) as DelegationResult;
    return { delegationId: id, specialist: name, status, ...(summary && { summary }), ...(reply && { reply }),
      ...(files?.length && { files: files.map(({ fileId, name: file, bytes, mime }) => ({ fileId, name: file, bytes, mime })) }),
      ...(projectFiles?.length && { projectFiles }),
      ...(projectReviews && { projectReviews }),
      ...(reviewRef && { reviewId: reviewRef.reviewId }), ...(changes && { changedFiles: changes.count }),
      ...(status !== 'succeeded' && reasonCode && { reasonCode, ...(reasonDetail && { reasonDetail }), ...(helperOutput && { helperOutput }) }),
      ...(pathRequest && { pathRequest }) };
  }

  /**
   * The finished delegations of a conversation for its next turn. One that finished after `since` (the start of the
   * conversation's previous turn that the model answered) has not been given to a turn yet and comes with its summary.
   * An earlier one was given then and is listed compactly (`earlier`): who, outcome, ID and when it finished, without
   * its summary. Repeating old summaries with every turn kept old results next to the owner's latest message and pulled
   * the orchestrator back to them after the owner changed direction (field report 2026-12-10). The orchestrator reads
   * a whole earlier result with `oep_delegation_result` when it needs it.
   */
  context(parent: DelegationParent, before: number, since = 0) {
    // Every result the orchestrator has not had yet is given in full, however many there are: a continuation marks all
    // the results it resumes for as delivered (`markContinued`), so a result left out here would never reach the model
    // (review follow-up 2026-12-09). Earlier results fill the list up to six, newest first.
    const select = `SELECT d.id,d.status,d.result,d.finished_at AS finishedAt,a.name FROM delegations d
      JOIN agents a ON a.id=d.target_agent_id
      WHERE d.parent_store=? AND d.parent_session_id=? AND d.parent_run_id<>? AND d.finished_at<=?`;
    const arrived = this.db.prepare(`${select} AND d.finished_at>? ORDER BY d.finished_at DESC,d.rowid DESC`)
      .all(parent.store, parent.sessionId, parent.runId, before, since);
    const listed = arrived.length >= 6 ? [] : this.db.prepare(`${select} AND d.finished_at<=? ORDER BY d.finished_at DESC,d.rowid DESC
      LIMIT ?`).all(parent.store, parent.sessionId, parent.runId, before, since, 6 - arrived.length);
    const rows = [...arrived, ...listed];
    return rows.map(({ id, status, result, name, finishedAt }) => {
      const { summary, files, reviewRef, reasonCode, reasonDetail, pathRequest } = JSON.parse(String(result)) as DelegationResult;
      const earlier = Number(finishedAt) <= since;
      // A delegation that did not succeed tells the orchestrator why, so it can tell a used-up plan from a sign-in.
      return { delegationId: id, specialist: name, status,
        ...(earlier ? { finishedAt: new Date(Number(finishedAt)).toISOString() } : { summary: summary?.slice(0, 500).toWellFormed() }),
        fileIds: files?.map((file) => file.fileId), reviewId: reviewRef?.reviewId, earlier,
        ...(status !== 'succeeded' && reasonCode && { reasonCode, ...(!earlier && reasonDetail && { reasonDetail }) }),
        // What the owner answered to the helper's path request, or that the answer is still awaited.
        ...(!earlier && pathRequest && { pathRequest: { path: pathRequest.path, decision: pathRequest.decision ?? 'awaiting-owner' } }) };
    });
  }

  /**
   * The orchestrator read this finished result with `oep_delegation_result`, so its turn already has it. Recorded once,
   * as an event; it decides only whether OEP resumes the orchestrator for this result (continuation rules, 2026-12-09).
   */
  markRead(id: string) {
    const row = this.get(id);
    if (!row?.finishedAt || this.db.prepare("SELECT 1 FROM delegation_events WHERE delegation_id=? AND reason_code='result-read'")
      .get(id)) return;
    this.event(id, row.status, 'result-read');
  }

  /**
   * The finished delegations of a web conversation that OEP resumes its project orchestrator for (2026-12-09):
   * - the turn that started them was answered (a stopped or failed turn is not resumed: Stop is the way out);
   * - every delegation that turn started has settled, and none waits for the owner's answer to a path request;
   * - the orchestrator has not had the result: it finished after the conversation's latest answered turn started
   *   (`since`; that turn's appended results end there), it did not read it with `oep_delegation_result`, and no
   *   earlier continuation was started for it (one continuation per result, also when that continuation failed);
   * - at least one of them is not a delegation the owner stopped (card Stop while it ran, `cancelled-by-owner`, or
   *   while it still waited in the queue, `cancelled-before-dispatch`): when the owner stopped all there is to report,
   *   the owner took over.
   * An `indeterminate` delegation (its outcome could not be confirmed) counts as settled and is reported as such: the
   * owner resolves it on its card, and that correction reaches the orchestrator as a notice, not as another
   * continuation. Waiting for it would leave the orchestrator idle for as long as nobody resolves it.
   */
  continuable(sessionId: string, since: number) {
    const rows = this.db.prepare(`SELECT d.id,d.status,json_extract(d.result,'$.reasonCode') AS reason FROM delegations d
      JOIN runs r ON r.id=d.parent_run_id AND r.state='verified'
      WHERE d.parent_store='web' AND d.parent_session_id=? AND d.finished_at IS NOT NULL AND d.finished_at>?
        AND d.status NOT IN ('queued','running') AND NOT ${awaitingOwner}
        AND NOT EXISTS (SELECT 1 FROM delegation_events e WHERE e.delegation_id=d.id
          AND e.reason_code IN ('result-read','continuation-started'))
        AND NOT EXISTS (SELECT 1 FROM delegations o WHERE o.parent_store='web' AND o.parent_run_id=d.parent_run_id
          AND (o.status IN ('queued','running') OR ${awaitingOwner.replaceAll('d.', 'o.')}))
      ORDER BY d.finished_at,d.rowid`).all(sessionId, since) as { id: string; status: string; reason: string | null }[];
    return rows.some(({ status, reason }) => !(status === 'cancelled' && ownerStops.has(reason ?? '')))
      ? rows.map(({ id }) => id) : [];
  }

  /**
   * The web conversations that may have a result to resume their orchestrator for, checked once when OEP starts: a
   * settled delegation of an answered turn that no continuation started for, that the turn did not read, and that no
   * later answered turn of the conversation was given. `continuable` decides; this only narrows the conversations.
   */
  continuationCandidates() {
    return (this.db.prepare(`SELECT DISTINCT d.parent_session_id AS id FROM delegations d
      JOIN runs r ON r.id=d.parent_run_id AND r.state='verified'
      WHERE d.parent_store='web' AND d.finished_at IS NOT NULL AND d.status NOT IN ('queued','running')
        AND NOT EXISTS (SELECT 1 FROM delegation_events e WHERE e.delegation_id=d.id
          AND e.reason_code IN ('result-read','continuation-started'))
        AND NOT EXISTS (SELECT 1 FROM web_turns t JOIN runs l ON l.id=t.run_id WHERE t.session_id=d.parent_session_id
          AND l.state='verified' AND json_extract(l.record,'$.external') IS NULL
          AND json_extract(l.record,'$.createdAt')>=d.finished_at)`).all() as { id: string }[]).map(({ id }) => id);
  }

  /** Records that the continuation turn `runId` was started for these results, in the transaction that saves it. */
  markContinued(ids: readonly string[], runId: string) {
    for (const id of ids) {
      const row = this.get(id);
      if (row) this.event(id, row.status, 'continuation-started');
    }
    return runId;
  }

  /**
   * The delegations of a web conversation whose helper waits for the owner's answer to a path request, for the
   * attention badge and the desktop notification. Identifiers only.
   */
  pathRequests() {
    return this.db.prepare(`SELECT d.id,d.parent_session_id AS sessionId,d.finished_at AS at FROM delegations d
      WHERE d.parent_store='web' AND ${awaitingOwner} ORDER BY d.finished_at`).all() as { id: string; sessionId: string; at: number }[];
  }

  /** Records the owner's answer to a delegation's path request; false when it was answered already or never asked. */
  decidePath(id: string, decision: 'allowed' | 'denied') {
    const row = this.get(id);
    if (!row?.result || row.status !== 'needs_input') return false;
    const result = JSON.parse(row.result) as DelegationResult;
    if (result.reasonCode !== pathRequestReason || !result.pathRequest || result.pathRequest.decision) return false;
    result.pathRequest = { ...result.pathRequest, decision };
    this.db.prepare('UPDATE delegations SET result=? WHERE id=?').run(JSON.stringify(result), id);
    this.event(id, row.status, decision === 'allowed' ? 'path-allowed' : 'path-denied');
    return true;
  }

  claim(item: WorkLease) {
    this.atomic(() => {
      const { sourceKey: id } = item;
      if (!this.db.prepare("UPDATE delegations SET status='running' WHERE id=? AND work_id=? AND status='queued'")
        .run(id, item.id).changes) throw new DelegationError('DELEGATION_LEASE_UNAVAILABLE');
      this.event(id, 'running', 'claimed');
    });
  }

  bindChild(id: string, sessionId: string, runId?: string) {
    if (!this.db.prepare(`UPDATE delegations SET child_session_id=?,child_run_id=? WHERE id=? AND status='running'
      AND (child_session_id IS NULL OR child_session_id=?) AND child_run_id IS NULL
      AND EXISTS (SELECT 1 FROM session_ownership o JOIN agent_work_items w ON w.id=work_id AND w.agent_id=o.agent_id
        WHERE o.session_id=? AND o.origin='delegation')
      AND (? IS NULL OR EXISTS (SELECT 1 FROM agent_work_items w WHERE w.id=work_id AND w.run_id=? AND w.run_store='web'))`)
      .run(sessionId, runId ?? null, id, sessionId, sessionId, runId ?? null, runId ?? null).changes) {
      throw new DelegationError('DELEGATION_CHILD_UNAVAILABLE');
    }
  }

  prepareExports(id: string, files: FileManifest[]) {
    this.atomic(() => this.addFiles(id, 'outbound', files));
  }

  classifyImport(workspaceId: string, id: string, hash: string, classification: Classification) {
    this.db.prepare(`INSERT INTO file_classifications VALUES ('attachment',?,?,?,?,?)`)
      .run(id, workspaceId, hash, classification, Date.now());
  }

  workspaceClassification(workspaceId: string) {
    return this.db.prepare('SELECT classification FROM agent_workspaces WHERE id=?').get(workspaceId)?.classification as Classification;
  }

  meter(id: string, kind: 'requests' | 'tools', cap: number) {
    return this.atomic(() => {
      const used = kind === 'requests' ? 'used_requests' : 'used_tools';
      const reserved = kind === 'requests' ? 'reserved_requests' : 'reserved_tools';
      const result = this.db.prepare(`UPDATE delegations SET ${used}=${used}+1
        WHERE id=? AND status='running' AND ${used}<MIN(${reserved},?) RETURNING ${used} AS count`).get(id, cap);
      if (!result) return false;
      this.event(id, 'running', kind, { [kind]: Number(result.count) });
      return true;
    });
  }

  chargeExternal(id: string) {
    const row = this.db.prepare(`UPDATE delegations SET used_requests=reserved_requests,used_tools=reserved_tools
      WHERE id=? AND status='running' AND used_requests=0 AND used_tools=0 AND reserved_requests>0 AND reserved_tools>0
      RETURNING used_requests AS requests,used_tools AS tools`).get(id);
    if (!row) throw new DelegationError('external-budget-unavailable');
    this.event(id, 'running', 'external-budget-charged', { requests: Number(row.requests), tools: Number(row.tools) });
  }

  elapsed(id: string) {
    const start = this.db.prepare("SELECT at FROM delegation_events WHERE delegation_id=? AND state='running' AND reason_code='claimed'")
      .get(id)?.at;
    return typeof start === 'number' ? Math.max(0, Date.now() - start) : 0;
  }

  finish(item: WorkLease, state: WorkOutcome, reason?: string, landed?: Omit<DelegationResult, 'delegationId'>,
    failure?: { detail?: string; output?: DelegationResult['helperOutput'] }) {
    return this.atomic(() => {
      if (!this.work.finish(item, state, reason)) return false;
      if (landed && this.db.prepare("SELECT 1 FROM delegation_events WHERE delegation_id=? AND reason_code='cancellation-requested'")
        .get(item.sourceKey)) this.event(item.sourceKey, 'running', 'completed-during-cancellation');
      this.settle(item.sourceKey, landed ?? { status: state, reasonCode: reason, ...(failure?.detail && { reasonDetail: failure.detail }),
        ...(failure?.output && { helperOutput: failure.output }) });
      return true;
    });
  }

  resolve(item: WorkLease, state: 'succeeded' | 'failed' | 'cancelled', landed?: Omit<DelegationResult, 'delegationId'>) {
    return this.atomic(() => {
      if (!this.work.resolve(item.id, item.leaseId, state)) return false;
      this.settle(item.sourceKey, landed ?? { status: state, reasonCode: 'owner-resolved' }, true);
      return true;
    });
  }

  expire(item: WorkItem) {
    this.settle(item.sourceKey, { status: 'timed_out', reasonCode: 'queue-expired' });
  }

  cancel(id: string) {
    return this.atomic(() => {
      const row = this.get(id);
      if (!row) return;
      if (row.status === 'queued' && this.work.cancel(row.workId)) {
        this.settle(id, { status: 'cancelled', reasonCode: 'cancelled-before-dispatch' });
      } else {
        const reason = row.status === 'running' || row.status === 'queued' ? 'cancellation-requested' : 'outcome-already-recorded';
        this.event(id, row.status, reason);
      }
      return this.get(id);
    });
  }

  private settle(id: string, result: Omit<DelegationResult, 'delegationId'>, resolving = false) {
    const row = this.get(id);
    if (!row || !(resolving ? row.status === 'indeterminate' : row.status === 'queued' || row.status === 'running')) {
      throw new DelegationError('DELEGATION_LEASE_UNAVAILABLE');
    }
    // An external helper delegation reserves 0 ms: it has no deadline, so its whole elapsed time is recorded.
    const elapsedMs = resolving ? row.elapsedMs : row.reservedMs > 0 ? Math.min(row.reservedMs, this.elapsed(id)) : this.elapsed(id);
    const { status, reasonCode } = result;
    const response = { ...result, delegationId: id };
    this.db.prepare('UPDATE delegations SET status=?,elapsed_ms=?,finished_at=?,result=? WHERE id=?')
      .run(status, elapsedMs, Date.now(), JSON.stringify(response), id);
    this.event(id, status, reasonCode, { requests: row.usedRequests, tools: row.usedTools, elapsedMs });
    const kind = resolving ? 'correction' : 'completion';
    this.db.prepare("INSERT INTO delegation_notices (delegation_id,kind,state,effect_key,created_at) VALUES (?,?,'pending',?,?)")
      .run(id, kind, `delegation:${id}:${kind}`, Date.now());
    this.event(id, status, 'notice-pending');
  }

  event(id: string, state: string, reason?: string, metrics?: Metrics) {
    this.db.prepare(`INSERT INTO delegation_events(delegation_id,sequence,at,state,reason_code,metrics)
      SELECT ?,COALESCE(MAX(sequence),0)+1,?,?,?,? FROM delegation_events WHERE delegation_id=?`)
      .run(id, Date.now(), state, reason ?? null, metrics ? JSON.stringify(metrics) : null, id);
  }

  replay(parent: DelegationParent, key: string, hash: string) {
    const existing = this.db.prepare(`SELECT ${columns} FROM delegation_request_keys k JOIN delegations d ON d.id=k.delegation_id
      WHERE k.parent_store=? AND k.parent_run_id=? AND k.request_key=?`).get(parent.store, parent.runId, key) as Row | undefined;
    if (existing) {
      if (existing.requestHash !== hash) throw new DelegationError('DELEGATION_KEY_CONFLICT');
      this.event(existing.id, 'deduplicated', 'same-key');
      return this.receipt(existing);
    }
    const identical = this.db.prepare(`SELECT ${columns} FROM delegations d
      WHERE d.parent_store=? AND d.parent_run_id=? AND d.request_hash=?`).get(parent.store, parent.runId, hash) as Row | undefined;
    if (identical) {
      this.addKey(parent, key, identical.id);
      this.event(identical.id, 'deduplicated', 'same-content');
      return this.receipt(identical);
    }
  }

  private addKey(parent: DelegationParent, key: string, id: string) {
    this.db.prepare('INSERT INTO delegation_request_keys VALUES (?,?,?,?)').run(parent.store, parent.runId, key, id);
  }

  checkBudget(parent: DelegationParent, external = false) {
    const budget = this.budgets();
    const totals = this.db.prepare(`SELECT COUNT(*) AS count,
      COALESCE(SUM(CASE WHEN status IN ('queued','running') THEN reserved_requests ELSE used_requests END),0) AS requests,
      COALESCE(SUM(CASE WHEN status IN ('queued','running') THEN reserved_tools ELSE used_tools END),0) AS tools,
      COALESCE(SUM(CASE WHEN c.delegation_id IS NOT NULL OR d.reserved_ms=0 THEN 0
        WHEN d.status IN ('queued','running') THEN d.reserved_ms ELSE d.elapsed_ms END),0) AS ms
      FROM delegations d LEFT JOIN external_confirmations c ON c.delegation_id=d.id
      WHERE d.parent_store=? AND d.parent_run_id=?`).get(parent.store, parent.runId)!;
    if (Number(totals.count) >= budget.delegationsPerMessage ||
        Number(totals.requests) + budget.modelRequestsPerDelegation > budget.modelRequestsPerMessage ||
        Number(totals.tools) + budget.toolCallsPerDelegation > budget.toolCallsPerMessage ||
        !external && Number(totals.ms) + budget.executionMsPerDelegation > budget.delegationsPerMessage * budget.executionMsPerDelegation) {
      throw new DelegationError('DELEGATION_BUDGET_EXCEEDED');
    }
    return budget;
  }

  admit(id: string, childRunId: string, parent: DelegationParent, input: DelegationInput, hash: string, files: FileManifest[],
    external?: { wait: boolean; executionMs: number }, projectRevision?: number, project?: ProjectDelegation,
    followUp?: DelegationFollowUp) {
    const helper = Boolean(external || project?.provider);
    this.checkTarget(input.specialistId, helper, !project);
    // A follow-up continues a delegation the owner let through (a path request answered with Allow): it is the same task,
    // so it is not counted as new work of the parent turn.
    const budget = followUp ? this.budgets() : this.checkBudget(parent, helper);
    const now = Date.now();
    const expiresAt = now + budget.queueMs;
    const { item } = this.work.enqueue({ agentId: project?.agentId ?? input.specialistId, source: 'delegation', sourceKey: id,
      effectClass: projectRevision === undefined || project?.writable ? 'write' : 'verified_read',
      run: { store: 'web', id: childRunId }, expiresAt, readyAt: external?.wait ? expiresAt : now,
      payload: external ? { kind: 'external-delegation' } : { kind: 'delegation', task: input.task, projectRevision, project,
        ...(followUp && { followUp }) } }, now);
    this.db.prepare(`INSERT INTO delegations(id,work_id,parent_store,parent_session_id,parent_run_id,target_agent_id,request_key,
      request_hash,status,reserved_requests,reserved_tools,reserved_ms,created_at,destination)
      VALUES(?,?,?,?,?,?,?,?,'queued',?,?,?,?,?)`).run(id, item.id, parent.store, parent.sessionId, parent.runId, input.specialistId,
      input.requestKey, hash, budget.modelRequestsPerDelegation, budget.toolCallsPerDelegation,
      // A helper delegation reserves 0 ms: OEP sets no time limit on helper work (owner decision 2026-12-01). The way
      // out is Stop: the card's Stop, and the parent turn's Stop, which cancels its delegations.
      project?.provider ? 0 : external?.executionMs ?? budget.executionMsPerDelegation, now,
      JSON.stringify(parent.channel ?? { sessionId: parent.sessionId }));
    this.addKey(parent, input.requestKey, id);
    this.addFiles(id, 'inbound', files);
    this.event(id, 'queued', 'accepted');
    if (parent.channel) this.db.prepare(`INSERT INTO delegation_notices (delegation_id,kind,state,effect_key,created_at)
      VALUES (?,'acceptance','pending',?,?)`).run(id, `delegation:${id}:acceptance`, now);
    return this.receipt(this.get(id)!);
  }

  private addFiles(id: string, direction: 'inbound' | 'outbound', files: FileManifest[]) {
    const insert = this.db.prepare('INSERT INTO delegation_files VALUES (?,?,?,?,?,?,?,?,?)');
    for (const file of files) insert.run(id, file.fileId, direction, file.sourceId, file.name, file.bytes, file.sha256, file.classification,
      JSON.stringify({ sourceId: file.sourceId, sha256: file.sha256, mime: file.mime, identity: file.identity, projection: file.projection }));
  }

  files(id: string, direction: 'inbound' | 'outbound') {
    return this.db.prepare(`SELECT file_id AS fileId,source_file_id AS sourceId,name,bytes,sha256,classification,provenance
      FROM delegation_files WHERE delegation_id=? AND direction=? ORDER BY rowid`).all(id, direction)
      .map(({ provenance, ...file }) => ({ ...JSON.parse(String(provenance)), ...file } as FileManifest));
  }
}
