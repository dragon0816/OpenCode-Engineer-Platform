import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

export const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');
export const replayLimit = 10_000;
export const tokenDays = 90;

export type Member = {
  username: string; forgeId: number; tokenName: string | null; hash: string | null; expires: number; active: number;
};
export type KB = {
  id: string; kbId: string; name: string; kind: 'bi' | 'document'; createdAt: string;
  owner: string; requestKey: string | null; requestHash: string; ready: number;
};
export type Push = { kb: string; branch: string; oldOid: string; newOid: string; pusher: string; time: string };
type RecordedPush = Push & { seq: number };

export class State {
  readonly db: DatabaseSync;
  readonly serviceId: string;
  readonly epoch: string;

  constructor(file: string) {
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS members (
        username TEXT PRIMARY KEY, forgeId INTEGER NOT NULL, tokenName TEXT,
        hash TEXT UNIQUE, expires INTEGER NOT NULL, active INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS kbs (
        id TEXT PRIMARY KEY, kbId TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL,
        createdAt TEXT NOT NULL, owner TEXT NOT NULL, requestKey TEXT, requestHash TEXT NOT NULL,
        ready INTEGER NOT NULL DEFAULT 0, UNIQUE(owner, requestKey)
      );
      CREATE TABLE IF NOT EXISTS git_audit (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, kb TEXT NOT NULL, actor TEXT NOT NULL, route TEXT NOT NULL,
        source TEXT NOT NULL, receivedAt TEXT NOT NULL, status INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS push_audit (
        seq INTEGER PRIMARY KEY, delivery TEXT UNIQUE NOT NULL, kb TEXT NOT NULL,
        branch TEXT NOT NULL, oldOid TEXT NOT NULL, newOid TEXT NOT NULL, pusher TEXT NOT NULL, time TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS push_audit_binding ON push_audit(kb, branch, seq);
    `);
    this.serviceId = this.#identity('serviceId');
    this.epoch = this.#identity('epoch');
  }

  #identity(key: string) {
    this.db.prepare('INSERT OR IGNORE INTO metadata VALUES (?, ?)').run(key, randomUUID());
    return (this.db.prepare('SELECT value FROM metadata WHERE key = ?').get(key) as { value: string }).value;
  }

  close() { this.db.close(); }

  member(name: string) {
    return this.db.prepare('SELECT * FROM members WHERE username = ?').get(name) as Member | undefined;
  }

  memberForToken(hash: string) {
    return this.db.prepare('SELECT * FROM members WHERE hash = ? AND active = 1 AND expires > ?')
      .get(hash, Date.now()) as Member | undefined;
  }

  members() {
    return this.db.prepare('SELECT username, expires, active FROM members ORDER BY username').all();
  }

  saveMember(name: string, id: number) {
    this.db.prepare('INSERT OR IGNORE INTO members VALUES (?, ?, NULL, NULL, 0, 0)').run(name, id);
  }

  setToken(name: string, tokenName: string, token: string) {
    const expires = Date.now() + tokenDays * 86_400_000;
    this.db.prepare('UPDATE members SET tokenName = ?, hash = ?, expires = ?, active = 1 WHERE username = ?')
      .run(tokenName, tokenHash(token), expires, name);
    return expires;
  }

  revoke(name: string) {
    this.db.prepare('UPDATE members SET active = 0 WHERE username = ?').run(name);
  }

  kb(id: string, includePending = false) {
    return this.db.prepare('SELECT * FROM kbs WHERE id = ? AND (ready = 1 OR ? = 1)').get(id, Number(includePending)) as KB | undefined;
  }

  kbs() {
    return this.db.prepare('SELECT * FROM kbs WHERE ready = 1 ORDER BY createdAt, id').all() as KB[];
  }

  request(owner: string, key: string) {
    return this.db.prepare('SELECT * FROM kbs WHERE owner = ? AND requestKey = ?').get(owner, key) as KB | undefined;
  }

  reserve(kb: Omit<KB, 'ready'>) {
    this.db.prepare('INSERT INTO kbs (id, kbId, name, kind, createdAt, owner, requestKey, requestHash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(kb.id, kb.kbId, kb.name, kb.kind, kb.createdAt, kb.owner, kb.requestKey, kb.requestHash);
  }

  finish(id: string) {
    this.db.prepare('UPDATE kbs SET ready = 1 WHERE id = ?').run(id);
  }

  transport(kb: string, actor: string, route: string, source: string, status: number) {
    this.db.prepare('INSERT INTO git_audit (kb, actor, route, source, receivedAt, status) VALUES (?, ?, ?, ?, ?, ?)')
      .run(kb, actor, route, source, new Date().toISOString(), status);
  }

  record(delivery: string, push: Push) {
    const result = this.db.prepare(
      'INSERT OR IGNORE INTO push_audit (delivery, kb, branch, oldOid, newOid, pusher, time) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(delivery, push.kb, push.branch, push.oldOid, push.newOid, push.pusher, push.time);
    return result.changes ? { ...push, seq: Number(result.lastInsertRowid) } : undefined;
  }

  latest() {
    return (this.db.prepare('SELECT coalesce(max(seq), 0) AS seq FROM push_audit').get() as { seq: number }).seq;
  }

  replay(kb: string, branch: string, after: number, through = Number.MAX_SAFE_INTEGER, limit = replayLimit) {
    return this.db.prepare('SELECT seq, kb, branch, oldOid, newOid, pusher, time FROM push_audit ' +
      'WHERE kb = ? AND branch = ? AND seq > ? AND seq <= ? ORDER BY seq LIMIT ?')
      .all(kb, branch, after, through, limit) as RecordedPush[];
  }

  cursor(seq: number) { return this.epoch + ':' + seq; }

  parseCursor(value: string, latest: number) {
    const [epoch, digits, extra] = value.split(':');
    if (epoch !== this.epoch || extra !== undefined || !/^\d{1,16}$/.test(digits ?? '')) return;
    const seq = Number(digits);
    if (!Number.isSafeInteger(seq) || seq > latest || seq < Math.max(0, latest - replayLimit)) return;
    return seq;
  }
}
