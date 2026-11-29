import type { DatabaseSync } from 'node:sqlite';

export type AttentionPreferences = { badges: boolean; desktop: boolean };

// The workbench has one local owner. The column keeps markers per owner should that change.
export const localOwner = 'local';

export class AttentionStore {
  readonly #db: DatabaseSync;
  readonly #transaction: <T>(work: () => T) => T;

  constructor(db: DatabaseSync, transaction: <T>(work: () => T) => T) {
    this.#db = db;
    this.#transaction = transaction;
  }

  static verify(db: DatabaseSync) {
    db.prepare('SELECT owner, scope, seen_at FROM attention_seen LIMIT 0');
    db.prepare('SELECT item, observed_at FROM attention_observed LIMIT 0');
    db.prepare('SELECT owner, badges, desktop, notified_at FROM attention_preferences LIMIT 0');
  }

  seen(owner = localOwner) {
    const rows = this.#db.prepare('SELECT scope, seen_at AS seenAt FROM attention_seen WHERE owner=?').all(owner) as
      { scope: string; seenAt: number }[];
    return new Map(rows.map(({ scope, seenAt }) => [scope, seenAt]));
  }

  markSeen(scope: string, at: number, owner = localOwner) {
    // A marker never moves back, so a delayed request cannot bring old items back as new.
    this.#db.prepare(`INSERT INTO attention_seen VALUES (?,?,?)
      ON CONFLICT(owner, scope) DO UPDATE SET seen_at=MAX(seen_at, excluded.seen_at)`).run(owner, scope, at);
  }

  // Returns when each current item was first noticed, recording new ones at `now` and forgetting
  // items that no longer need attention.
  observe(items: readonly string[], now: number) {
    return this.#transaction(() => {
      const insert = this.#db.prepare('INSERT OR IGNORE INTO attention_observed VALUES (?,?)');
      for (const item of items) insert.run(item, now);
      const current = new Set(items);
      const rows = this.#db.prepare('SELECT item, observed_at AS observedAt FROM attention_observed').all() as
        { item: string; observedAt: number }[];
      const remove = this.#db.prepare('DELETE FROM attention_observed WHERE item=?');
      const observed = new Map<string, number>();
      for (const { item, observedAt } of rows) {
        if (current.has(item)) observed.set(item, observedAt);
        else remove.run(item);
      }
      return observed;
    });
  }

  preferences(owner = localOwner): AttentionPreferences & { notifiedAt: number | null } {
    const row = this.#db.prepare('SELECT badges, desktop, notified_at AS notifiedAt FROM attention_preferences WHERE owner=?').get(owner) as
      { badges: number; desktop: number; notifiedAt: number | null } | undefined;
    return { badges: row?.badges !== 0, desktop: row?.desktop !== 0, notifiedAt: row?.notifiedAt ?? null };
  }

  savePreferences({ badges, desktop }: AttentionPreferences, owner = localOwner) {
    this.#db.prepare(`INSERT INTO attention_preferences (owner, badges, desktop) VALUES (?,?,?)
      ON CONFLICT(owner) DO UPDATE SET badges=excluded.badges, desktop=excluded.desktop`).run(owner, Number(badges), Number(desktop));
  }

  markNotified(at: number, owner = localOwner) {
    this.#db.prepare(`INSERT INTO attention_preferences (owner, notified_at) VALUES (?,?)
      ON CONFLICT(owner) DO UPDATE SET notified_at=MAX(COALESCE(notified_at, 0), excluded.notified_at)`).run(owner, at);
  }
}
