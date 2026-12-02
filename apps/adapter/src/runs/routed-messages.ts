import type { DatabaseSync } from 'node:sqlite';
import type { Turn } from '../http/chat.ts';
import type { DeliveryAttempt } from '../opencode/merged-messages.ts';

/**
 * Messages the owner sent while a turn of the same conversation was running (owner decision 2026-12-02). Each one is
 * either merged into the running turn or forked into a new conversation of the same assistant.
 *
 * Decisions: `merge` (插入目前工作: delivered to the running turn at its next step), `queue` (排在後面: runs as the
 * conversation's next turn after the running one) and `fork` (另開對話).
 *
 * - `pending`: merged and waiting for the running turn's next model step, or queued for after the turn. The owner can
 *   still edit or remove it.
 * - `removed`: the owner removed it before it was used.
 * - `consumed`: merged and delivered to the model. While `error` is `routed-delivery-unconfirmed` it is only claimed by a
 *   model request: without `delivery` nothing of that request has reached OpenCode yet. With `delivery` (one record per
 *   attempt to write a completion that carried it) a write began and its outcome is not known. Such a message is never
 *   sent again by OEP and never retired without proof: the owner sees it as unconfirmed and can copy it to the draft.
 * - `follow-up`: merged, but the turn ended before its next step; it runs as the next turn of the conversation (`runId`).
 * - `forked`: running in the new conversation `forkSession` (`runId`).
 * - `failed`: could not be started (`error` holds a fixed code).
 */
export type RoutedState = 'pending' | 'consumed' | 'follow-up' | 'forked' | 'failed' | 'removed';
export type RouteDecision = 'merge' | 'queue' | 'fork';
export type RoutedMessage = {
  queuePosition?: number; id: string; sessionId: string; targetRun: string; decision: RouteDecision; reason: string; note?: string;
  decidedBy: 'auto' | 'owner'; state: RoutedState; hash: string; input: Turn & { interruptedSubmission?: string };
  reply?: { id: string; text: string };
  forkSession?: string; runId?: string; consumedAt?: number; error?: string; delivery?: DeliveryAttempt[];
  latencyMs: number; createdAt: number; updatedAt: number;
};
type Row = Record<string, unknown>;

const columns = `id, session_id AS sessionId, target_run AS targetRun, decision, reason, note, decided_by AS decidedBy, state,
  request_hash AS hash, input, reply, fork_session AS forkSession, run_id AS runId, consumed_at AS consumedAt, error, delivery,
  latency_ms AS latencyMs, created_at AS createdAt, updated_at AS updatedAt, rowid AS queuePosition`;

function decode(row: Row): RoutedMessage {
  const value = Object.fromEntries(Object.entries(row).filter(([, entry]) => entry !== null)) as Row;
  return { ...value, input: JSON.parse(String(row.input)), ...(typeof row.reply === 'string' && { reply: JSON.parse(row.reply) }),
    ...(typeof row.delivery === 'string' && { delivery: [JSON.parse(row.delivery)].flat() }) } as RoutedMessage;
}

export class RoutedMessages {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) { this.db = db; }

  static verify(db: DatabaseSync) {
    db.prepare(`SELECT ${columns} FROM web_routed_messages LIMIT 0`);
  }

  insert(record: Omit<RoutedMessage, 'updatedAt'>) {
    this.db.prepare(`INSERT INTO web_routed_messages (id, session_id, target_run, decision, reason, note, decided_by, state,
      request_hash, input, reply, fork_session, run_id, consumed_at, error, latency_ms, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(record.id, record.sessionId, record.targetRun, record.decision,
      record.reason, record.note ?? null, record.decidedBy, record.state, record.hash, JSON.stringify(record.input),
      record.reply ? JSON.stringify(record.reply) : null, record.forkSession ?? null, record.runId ?? null,
      record.consumedAt ?? null, record.error ?? null, Math.round(record.latencyMs), record.createdAt, record.createdAt);
  }

  get(id: string) {
    const row = this.db.prepare(`SELECT ${columns} FROM web_routed_messages WHERE id=?`).get(id) as Row | undefined;
    return row && decode(row);
  }

  forSession(sessionId: string) {
    return (this.db.prepare(`SELECT ${columns} FROM web_routed_messages WHERE session_id=? ORDER BY created_at, rowid`)
      .all(sessionId) as Row[]).map(decode);
  }

  /**
   * Messages the running turn sees: merged and still waiting, already delivered to its model, or carried by a completion
   * whose arrival is not settled yet (the turn keeps seeing those too).
   */
  merges(targetRun: string) {
    return (this.db.prepare(`SELECT ${columns} FROM web_routed_messages WHERE target_run=?
      AND ((decision='merge' AND state='pending') OR consumed_at IS NOT NULL OR (state='consumed' AND delivery IS NOT NULL))
      ORDER BY created_at, rowid`)
      .all(targetRun) as Row[]).map(decode);
  }

  /** Merged messages the turn has not used yet and messages queued for after it, in the order the owner sent them. */
  pending(targetRun: string) {
    return (this.db.prepare(`SELECT ${columns} FROM web_routed_messages WHERE target_run=? AND decision IN ('merge', 'queue')
      AND state='pending' ORDER BY CASE WHEN reason IN ('owner-interrupt','default-interrupt') THEN 0 ELSE 1 END,
      rowid`).all(targetRun) as Row[]).map(decode);
  }

  hasInterrupt(targetRun: string, submission: string | undefined) {
    return this.pending(targetRun).some(({ reason, input }) => (reason === 'owner-interrupt' || reason === 'default-interrupt') &&
      (input.interruptedSubmission === undefined || input.interruptedSubmission === submission));
  }

  /** Swaps adjacent queue positions while preserving timestamps and IDs. Runs inside a WebStore transaction. */
  move(sessionId: string, id: string, offset: -1 | 1, revision: number) {
    const record = this.get(id);
    if (record?.sessionId !== sessionId || record.updatedAt !== revision || record.state !== 'pending' || record.decision !== 'queue' ||
        record.reason.endsWith('-interrupt')) return false;
    const queue = this.pending(record.targetRun).filter(item => item.decision === 'queue' && !item.reason.endsWith('-interrupt'));
    const adjacent = queue[queue.findIndex(item => item.id === id) + offset];
    if (!adjacent) return false;
    const swap = this.db.prepare('UPDATE web_routed_messages SET rowid=? WHERE id=?');
    swap.run(-record.queuePosition!, id);
    swap.run(record.queuePosition!, adjacent.id);
    swap.run(adjacent.queuePosition!, id);
    this.db.prepare('UPDATE web_routed_messages SET updated_at=MAX(updated_at+1,?) WHERE id IN (?,?)')
      .run(Date.now(), id, adjacent.id);
    return true;
  }

  recoverFollowUps() {
    this.db.exec(`UPDATE web_routed_messages SET state='pending', run_id=NULL, updated_at=updated_at+1
      WHERE state='follow-up' AND NOT EXISTS (SELECT 1 FROM web_turns WHERE run_id=web_routed_messages.run_id)`);
  }

  unfinishedForks(sessionId: string) {
    return (this.db.prepare(`SELECT ${columns} FROM web_routed_messages WHERE session_id=? AND state='forked'
      AND (run_id IS NULL OR NOT EXISTS (SELECT 1 FROM web_turns WHERE run_id=web_routed_messages.run_id))
      ORDER BY created_at, rowid`).all(sessionId) as Row[]).map(decode);
  }

  /**
   * A model request is about to carry these revisions. While it is in flight they cannot be edited, removed or started
   * as a new turn. The request then either confirms them (`consume`) or returns them (`unclaim`).
   */
  claim(ids: readonly string[], now = Date.now()) {
    const update = this.db.prepare(`UPDATE web_routed_messages SET state='consumed', error='routed-delivery-unconfirmed',
      updated_at=MAX(updated_at+1,?) WHERE id=? AND decision='merge' AND state='pending'`);
    return ids.filter(id => update.run(now, id).changes > 0);
  }

  /**
   * The relay is about to write a completion whose request carried these claims. The attempt is stored before the write,
   * so a claim with a record may have reached OpenCode and one without any cannot have.
   */
  forwarding(ids: readonly string[], attempt: DeliveryAttempt, now = Date.now()) {
    const update = this.db.prepare(`UPDATE web_routed_messages SET delivery=json_insert(COALESCE(delivery, '[]'), '$[#]', json(?)),
      updated_at=MAX(updated_at+1,?) WHERE id=? AND state='consumed' AND error='routed-delivery-unconfirmed'`);
    return ids.filter(id => update.run(JSON.stringify(attempt), now, id).changes > 0);
  }

  /**
   * Not one byte of this attempt was written, so it did not happen: its record is dropped. A claim that no other attempt
   * carried is then back where it was before any write and returns to its queue. Returns the IDs that did.
   */
  unwritten(ids: readonly string[], attempt: string, now = Date.now()) {
    const keep = this.db.prepare(`UPDATE web_routed_messages SET delivery=?, updated_at=MAX(updated_at+1,?)
      WHERE id=? AND state='consumed' AND error='routed-delivery-unconfirmed'`);
    return ids.filter(id => {
      const record = this.get(id);
      if (record?.state !== 'consumed' || record.error !== 'routed-delivery-unconfirmed' || !record.delivery) return false;
      const others = record.delivery.filter(entry => entry.id !== attempt);
      if (others.length === record.delivery.length) return false;
      keep.run(others.length ? JSON.stringify(others) : null, now, id);
      return !others.length && this.unclaim([id], now).length > 0;
    });
  }

  /**
   * Returns claimed revisions to their queue, but only claims without any attempt on record: nothing of their request
   * reached OpenCode, so sending the message again repeats nothing. A claim with an attempt on record never returns here.
   */
  unclaim(ids: readonly string[], now = Date.now()) {
    const update = this.db.prepare(`UPDATE web_routed_messages SET state='pending', error=NULL, updated_at=MAX(updated_at+1,?)
      WHERE id=? AND state='consumed' AND error='routed-delivery-unconfirmed' AND delivery IS NULL`);
    return ids.filter(id => update.run(now, id).changes > 0);
  }

  /** Claims no request confirmed, for one run or (after a restart, when no request is in flight) for all of them. */
  unconfirmed(targetRun?: string) {
    return (this.db.prepare(`SELECT id FROM web_routed_messages WHERE state='consumed' AND error='routed-delivery-unconfirmed'
      AND (?1 IS NULL OR target_run=?1)`).all(targetRun ?? null) as { id: string }[]).map(({ id }) => id);
  }

  /** Unconfirmed claims with at least one attempt to write a completion that carried them. */
  forwarded(targetRun: string) {
    return (this.db.prepare(`SELECT ${columns} FROM web_routed_messages WHERE state='consumed' AND error='routed-delivery-unconfirmed'
      AND delivery IS NOT NULL AND target_run=? ORDER BY created_at, rowid`).all(targetRun) as Row[]).map(decode);
  }

  pendingForAgent(agentId: string) {
    return this.db.prepare(`SELECT id, session_id AS sessionId, target_run AS targetRun FROM web_routed_messages
      WHERE state='pending' AND session_id IN (SELECT session_id FROM session_ownership WHERE agent_id=?)`)
      .all(agentId) as { id: string; sessionId: string; targetRun: string }[];
  }

  stopPending(agentId: string, now = Date.now()) {
    this.db.prepare(`UPDATE web_routed_messages SET state='failed', error='agent-inactive', updated_at=MAX(updated_at+1,?)
      WHERE state='pending' AND session_id IN (SELECT session_id FROM session_ownership WHERE agent_id=?)`).run(now, agentId);
  }

  /** The routed message a forked conversation started from. */
  forkOrigin(sessionId: string) {
    const row = this.db.prepare(`SELECT ${columns} FROM web_routed_messages WHERE fork_session=? AND state='forked'
      ORDER BY updated_at DESC LIMIT 1`).get(sessionId) as Row | undefined;
    return row && decode(row);
  }

  /**
   * Changes the text of a message that is still waiting (not yet delivered to the model), or removes it. Returns false
   * when it was used or moved meanwhile.
   */
  revise(id: string, text: string | null, revision: number, now = Date.now()) {
    if (!Number.isSafeInteger(revision)) return false;
    if (text === null) {
      return this.db.prepare(`UPDATE web_routed_messages SET state='removed', updated_at=MAX(updated_at+1,?) WHERE id=? AND state='pending'
        AND updated_at=? AND decision IN ('merge', 'queue')`).run(now, id, revision).changes > 0;
    }
    const record = this.get(id);
    if (!record) return false;
    return this.db.prepare(`UPDATE web_routed_messages SET input=?, updated_at=MAX(updated_at+1,?) WHERE id=? AND state='pending'
      AND updated_at=? AND decision IN ('merge', 'queue')`).run(JSON.stringify({ ...record.input, text }), now, id, revision).changes > 0;
  }

  recall(id: string, revision: number, token: string, now = Date.now()) {
    return this.db.prepare(`UPDATE web_routed_messages SET state='removed', reason='owner-recalled', note=?,
      updated_at=MAX(updated_at+1,?) WHERE id=? AND updated_at=? AND state='pending' AND decision='queue'`)
      .run(token, now, id, revision).changes > 0;
  }

  /** Marks merged messages as delivered to the model; returns the IDs that changed. */
  consume(ids: readonly string[], now = Date.now()) {
    const update = this.db.prepare(`UPDATE web_routed_messages SET consumed_at=?, error=NULL, updated_at=MAX(updated_at+1,?)
      WHERE id=? AND state='consumed' AND error='routed-delivery-unconfirmed'`);
    return ids.filter(id => update.run(now, now, id).changes > 0);
  }

  update(id: string, change: Partial<Pick<RoutedMessage, 'decision' | 'reason' | 'note' | 'decidedBy' | 'state' | 'forkSession' |
    'runId' | 'error' | 'targetRun'>>, now = Date.now()) {
    const fields = { decision: 'decision', reason: 'reason', note: 'note', decidedBy: 'decided_by', state: 'state',
      forkSession: 'fork_session', runId: 'run_id', error: 'error', targetRun: 'target_run' } as const;
    const entries = Object.entries(change).filter(([key]) => key in fields) as [keyof typeof fields, unknown][];
    if (!entries.length) return false;
    const sql = entries.map(([key]) => `${fields[key]}=?`).join(', ');
    return this.db.prepare(`UPDATE web_routed_messages SET ${sql}, updated_at=MAX(updated_at+1,?) WHERE id=?`)
      .run(...entries.map(([, value]) => (value ?? null) as string | number | null), now, id).changes > 0;
  }
}
