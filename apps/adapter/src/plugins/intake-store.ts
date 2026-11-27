import type { DatabaseSync } from 'node:sqlite';
import type { Destination } from '../channels/transport.ts';
import type { IntakeKind } from './package.ts';

export type IntakeContext =
  | { type: 'telegram'; destination: Destination }
  | { type: 'web'; plugin: string; page: string }
  | { type: 'schedule'; plugin: string }
  | { type: 'delegation'; assistant: string };

export type IntakeInput = { kind: IntakeKind; size?: number; name?: string; mime?: string; confidential: boolean };
export type IntakeCandidate = { plugin: string; rule: string; declaration: string };
export type IntakeState = 'choice' | 'settings' | 'parked' | 'running' | 'succeeded' | 'failed' | 'interrupted';
export type IntakeRecord = {
  id: string; context: IntakeContext; input: IntakeInput; bytes?: Buffer; candidates: IntakeCandidate[];
  selected?: IntakeCandidate; settings: Record<string, string>; state: IntakeState; reason?: string; progress: number; createdAt: number;
};

export class IntakeStore {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) { this.db = db; }

  static verify(db: DatabaseSync) {
    db.prepare('SELECT id,event_key,context,input,bytes,candidates,selected,settings,state,reason,progress,created_at FROM plugin_intakes LIMIT 0');
  }

  recover() {
    // A worker may have committed an effect before shutdown. Its inputs cannot be replayed safely.
    this.db.prepare("UPDATE plugin_intakes SET state='interrupted',reason='outcome-unverified',bytes=NULL WHERE state='running'").run();
  }

  get(id: string) { return this.read('id', id); }
  event(key: string) { return this.read('event_key', key); }

  bytes(id: string) {
    const bytes = this.db.prepare('SELECT bytes FROM plugin_intakes WHERE id=?').get(id)?.bytes;
    return bytes instanceof Uint8Array ? Buffer.from(bytes) : undefined;
  }

  private read(column: 'id' | 'event_key', value: string) {
    const row = this.db.prepare(`SELECT id,context,input,candidates,selected,settings,state,reason,progress,created_at
      FROM plugin_intakes WHERE ${column}=?`).get(value);
    if (!row) return;
    return {
      id: String(row.id), context: JSON.parse(String(row.context)), input: JSON.parse(String(row.input)),
      candidates: JSON.parse(String(row.candidates)),
      selected: row.selected ? JSON.parse(String(row.selected)) : undefined, settings: JSON.parse(String(row.settings)),
      state: row.state, reason: row.reason ?? undefined, progress: row.progress, createdAt: row.created_at,
    } as IntakeRecord;
  }

  add(row: IntakeRecord, key: string) {
    const { id, context, input, bytes, candidates, selected, state } = row;
    return Boolean(this.db.prepare(`INSERT INTO plugin_intakes(id,event_key,context,input,bytes,candidates,selected,state,created_at)
      SELECT ?,?,?,?,?,?,?,?,? WHERE
        (SELECT COUNT(*) FROM plugin_intakes WHERE bytes IS NOT NULL) < 48 AND
        (SELECT COALESCE(SUM(length(bytes)),0) FROM plugin_intakes WHERE bytes IS NOT NULL) + ? <= 64 * 1024 * 1024
      ON CONFLICT(event_key) DO NOTHING`).run(id, key, JSON.stringify(context), JSON.stringify(input), bytes ?? null, JSON.stringify(candidates),
        selected ? JSON.stringify(selected) : null, state, row.createdAt, bytes?.length ?? 0).changes);
  }

  update(id: string, expected: IntakeState, state: IntakeState, selected?: IntakeCandidate, settings?: Record<string, string>, reason?: string) {
    return Boolean(this.db.prepare(`UPDATE plugin_intakes SET state=?,selected=COALESCE(?,selected),settings=COALESCE(?,settings),
      reason=?,bytes=CASE WHEN ? IN ('succeeded','failed','interrupted') THEN NULL ELSE bytes END,
      progress=CASE WHEN ?='succeeded' THEN 100 ELSE progress END WHERE id=? AND state=?`)
      .run(state, selected ? JSON.stringify(selected) : null, settings ? JSON.stringify(settings) : null,
        reason ?? null, state, state, id, expected).changes);
  }

  progress(id: string, percent: number) {
    this.db.prepare("UPDATE plugin_intakes SET progress=? WHERE id=? AND state='running'").run(percent, id);
  }

  ids(plugin: string, parkedOnly = false) {
    const sql = parkedOnly ?
      "state='parked' AND reason='plugin-unavailable' AND json_extract(selected,'$.plugin')=?" :
      "EXISTS (SELECT 1 FROM json_each(candidates) WHERE json_extract(value,'$.plugin')=?)";
    return this.db.prepare(`SELECT id FROM plugin_intakes WHERE ${sql} ORDER BY created_at DESC LIMIT 48`)
      .all(plugin).map(row => String(row.id));
  }
}
