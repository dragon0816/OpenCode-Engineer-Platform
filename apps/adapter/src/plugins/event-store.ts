import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { PluginEvent } from './package.ts';
import { PluginError, requirePlugin } from './zip.ts';

export const mailboxDefaults = { capacity: 20, eventsPerMinute: 10, dispatchesPerDay: 20 };
const settingBounds = { capacity: [1, 100], eventsPerMinute: [1, 60], dispatchesPerDay: [0, 100] } as const;
export type MailboxSettings = typeof mailboxDefaults;
type EventState = 'pending' | 'running' | 'handled' | 'failed' | 'dismissed';
type Failure = 'dispatch-failed' | 'declaration-changed' | 'outcome-unknown' | 'handler-unavailable';
export type EventAction = 'run' | 'retry' | 'acknowledge' | 'dismiss';
type StateRow = { state: EventState; ready: number; reason: Failure | null; declaration: string };
type EventRow = StateRow & { sequence: number; id: string; plugin: string; payload: string; createdAt: number };
const detailColumns = 'sequence,id,plugin_id AS plugin,payload,declaration,state,ready,reason,created_at AS createdAt';
const day = (time: number) => Math.floor(time / 86_400_000);
const pageSize = 20;

export class PluginEventStore {
  private readonly db: DatabaseSync;
  private readonly transaction: <T>(work: () => T) => T;

  constructor(db: DatabaseSync, transaction: <T>(work: () => T) => T) {
    this.db = db;
    this.transaction = transaction;
  }

  static verify(db: DatabaseSync) {
    db.prepare(`SELECT ${detailColumns} FROM plugin_events LIMIT 0`);
    db.prepare('SELECT plugin_id,capacity,events_per_minute,dispatches_per_day,skipped,dispatch_day,dispatch_count FROM plugin_mailbox_settings LIMIT 0');
    db.prepare('SELECT plugin_id,admitted_at FROM plugin_event_admissions LIMIT 0');
    for (const table of ['plugin_events', 'plugin_mailbox_settings', 'plugin_event_admissions']) {
      if (db.prepare(`PRAGMA foreign_key_check(${table})`).get()) throw new Error('Plugin mailbox relationships are invalid');
    }
  }

  private ensure(plugin: string) {
    this.db.prepare('INSERT OR IGNORE INTO plugin_mailbox_settings(plugin_id) VALUES (?)').run(plugin);
  }

  private settings(plugin: string) {
    return this.db.prepare(`SELECT capacity,events_per_minute AS eventsPerMinute,dispatches_per_day AS dispatchesPerDay,
      skipped,dispatch_day AS dispatchDay,dispatch_count AS dispatchCount FROM plugin_mailbox_settings WHERE plugin_id=?`)
      .get(plugin) as (MailboxSettings & { skipped: number; dispatchDay: number; dispatchCount: number }) | undefined;
  }

  private trim(plugin: string) {
    const capacity = this.settings(plugin)!.capacity;
    // Running work and important events that still need attention count toward the limit and survive trimming.
    const remove = this.db.prepare(`DELETE FROM plugin_events WHERE sequence IN (
      SELECT sequence FROM plugin_events WHERE plugin_id=? AND state<>'running'
        AND (importance='normal' OR state IN ('handled','dismissed'))
      ORDER BY sequence DESC LIMIT -1 OFFSET MAX(0,? - (
        SELECT COUNT(*) FROM plugin_events WHERE plugin_id=? AND
          (state='running' OR (importance='important' AND state IN ('pending','failed')))
      ))
    ) RETURNING importance`).all(plugin, capacity, plugin);
    const skipped = remove.filter(row => row.importance === 'normal').length;
    if (skipped) this.db.prepare('UPDATE plugin_mailbox_settings SET skipped=skipped+? WHERE plugin_id=?').run(skipped, plugin);
  }

  summary(plugin: string) {
    const settings = this.settings(plugin);
    if (!settings) return;
    const { important, toReview } = this.db.prepare(`SELECT
      COUNT(*) FILTER (WHERE importance='important' AND state IN ('pending','running','failed')) AS important,
      COUNT(*) FILTER (WHERE (state='pending' AND ready=0) OR
        (importance='important' AND state IN ('pending','running','failed'))) AS toReview
      FROM plugin_events WHERE plugin_id=?`).get(plugin)! as { important: number; toReview: number };
    return { important, toReview, overCapacity: important > settings.capacity, skipped: settings.skipped };
  }

  doctorCounts(plugin: string) {
    return this.db.prepare(`SELECT COUNT(*) FILTER (WHERE state='running') AS running,
      COUNT(*) FILTER (WHERE state='failed') AS failed FROM plugin_events WHERE plugin_id=?`)
      .get(plugin) as { running: number; failed: number };
  }

  // Events that wait for the owner: unhandled owner events, open important events and failures.
  attention() {
    return this.db.prepare(`SELECT id, plugin_id AS plugin, declaration, importance, state, created_at AS createdAt
      FROM plugin_events WHERE state='failed' OR (state='pending' AND ready=0) OR (importance='important' AND state IN ('pending','running'))
      ORDER BY sequence DESC LIMIT 500`).all().map(({ declaration, ...row }) => ({
      ...row, description: (JSON.parse(String(declaration)) as PluginEvent).description,
    })) as { id: string; plugin: string; importance: 'normal' | 'important'; state: EventState; createdAt: number;
      description: PluginEvent['description'] }[];
  }

  list(plugin: string, now: number, before?: number) {
    const { capacity, eventsPerMinute, dispatchesPerDay, dispatchDay, dispatchCount } = this.settings(plugin) ??
      { ...mailboxDefaults, dispatchDay: 0, dispatchCount: 0 };
    const rows = this.db.prepare(`SELECT ${detailColumns} FROM plugin_events WHERE plugin_id=? AND sequence < ?
      ORDER BY sequence DESC LIMIT ?`).all(plugin, before ?? Number.MAX_SAFE_INTEGER, pageSize + 1) as EventRow[];
    return {
      settings: { capacity, eventsPerMinute, dispatchesPerDay },
      summary: this.summary(plugin) ?? { important: 0, toReview: 0, overCapacity: false, skipped: 0 },
      dispatchCount: dispatchDay === day(now) ? dispatchCount : 0,
      events: rows.slice(0, pageSize).map(({ sequence: _sequence, plugin: _plugin, declaration, payload, ready, ...row }) =>
        ({ ...row, event: JSON.parse(declaration) as PluginEvent, payload: JSON.parse(payload) as unknown, ready: ready === 1 })),
      next: rows.length > pageSize ? rows[pageSize - 1].sequence : undefined,
    };
  }

  configure(plugin: string, input: Record<string, unknown>) {
    requirePlugin(Object.keys(input).length === 3 && Object.entries(settingBounds).every(([key, [min, max]]) => {
      const value = input[key];
      return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
    }), 'event-input');
    const { capacity, eventsPerMinute, dispatchesPerDay } = input as MailboxSettings;
    this.transaction(() => {
      this.ensure(plugin);
      this.db.prepare('UPDATE plugin_mailbox_settings SET capacity=?,events_per_minute=?,dispatches_per_day=? WHERE plugin_id=?')
        .run(capacity, eventsPerMinute, dispatchesPerDay, plugin);
      this.trim(plugin);
    });
  }

  post(plugin: string, event: PluginEvent, payload: string, now: number, host = false) {
    const id = randomUUID();
    return this.transaction(() => {
      this.ensure(plugin);
      if (!host) {
        this.db.prepare('DELETE FROM plugin_event_admissions WHERE admitted_at<=?').run(now - 60_000);
        const admitted = Number(this.db.prepare('SELECT COUNT(*) AS total FROM plugin_event_admissions WHERE plugin_id=?').get(plugin)?.total);
        requirePlugin(admitted < this.settings(plugin)!.eventsPerMinute, 'event-rate');
        this.db.prepare('INSERT INTO plugin_event_admissions VALUES (?,?)').run(plugin, now);
      }
      const ready = event.importance === 'normal' && event.handler.kind !== 'owner';
      this.db.prepare(`INSERT INTO plugin_events(id,plugin_id,declaration,importance,payload,state,ready,created_at)
        VALUES (?,?,?,?,?,'pending',?,?)`).run(id, plugin, JSON.stringify(event), event.importance, payload, Number(ready), now);
      this.trim(plugin);
      const retained = this.db.prepare('SELECT 1 FROM plugin_events WHERE id=?').get(id);
      return { id, state: retained ? 'pending' : 'skipped' };
    });
  }

  act(plugin: string, id: string, action: EventAction) {
    this.transaction(() => {
      const row = this.db.prepare('SELECT state,ready,reason,declaration FROM plugin_events WHERE plugin_id=? AND id=?')
        .get(plugin, id) as StateRow | undefined;
      requirePlugin(row, 'event-not-found');
      const { handler } = JSON.parse(row.declaration) as PluginEvent;
      const awaitingOwner = row.state === 'pending' && row.ready === 0;
      const change = {
        run: awaitingOwner && handler.kind !== 'owner',
        retry: row.state === 'failed' && row.reason !== 'declaration-changed',
        acknowledge: awaitingOwner && handler.kind === 'owner',
        dismiss: row.state !== 'running' && row.state !== 'dismissed',
      };
      requirePlugin(change[action], 'event-state');
      const state = action === 'dismiss' ? 'dismissed' : action === 'acknowledge' ? 'handled' : 'pending';
      this.db.prepare('UPDATE plugin_events SET state=?,ready=?,reason=NULL WHERE plugin_id=? AND id=?')
        .run(state, Number(state === 'pending'), plugin, id);
      this.trim(plugin);
    });
  }

  claim(now: number) {
    return this.transaction(() => {
      const today = day(now);
      const row = this.db.prepare(`SELECT e.sequence,e.id,e.plugin_id AS plugin,e.payload,e.declaration,e.state,e.ready,e.reason,e.created_at AS createdAt
        FROM plugin_events e JOIN plugin_installations i USING (plugin_id) JOIN plugin_mailbox_settings s USING (plugin_id)
        WHERE e.state='pending' AND e.ready=1 AND i.state='enabled'
          AND (CASE WHEN s.dispatch_day=? THEN s.dispatch_count ELSE 0 END) < s.dispatches_per_day
        ORDER BY e.sequence LIMIT 1`).get(today) as EventRow | undefined;
      if (!row) return;
      this.db.prepare(`UPDATE plugin_mailbox_settings SET
        dispatch_count=CASE WHEN dispatch_day=? THEN dispatch_count+1 ELSE 1 END,dispatch_day=? WHERE plugin_id=?`)
        .run(today, today, row.plugin);
      this.db.prepare("UPDATE plugin_events SET state='running',ready=0 WHERE sequence=?").run(row.sequence);
      return { plugin: row.plugin, id: row.id, declaration: row.declaration, payload: row.payload };
    });
  }

  finish(plugin: string, id: string, reason?: Failure) {
    this.transaction(() => {
      const result = this.db.prepare("UPDATE plugin_events SET state=?,reason=? WHERE plugin_id=? AND id=? AND state='running'")
        .run(reason ? 'failed' : 'handled', reason ?? null, plugin, id);
      if (result.changes) this.trim(plugin);
    });
  }

  recover() {
    this.transaction(() => {
      const interrupted = this.db.prepare(`UPDATE plugin_events SET state='failed',reason='outcome-unknown'
        WHERE state='running' RETURNING plugin_id`).all();
      for (const plugin of new Set(interrupted.map(row => String(row.plugin_id)))) this.trim(plugin);
    });
  }
}
