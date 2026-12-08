import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { emptyOid } from './config.ts';
import { marketplaceTokenHours } from '../../../packages/contracts/src/kb-server.ts';

export const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');
export const replayLimit = 10_000;
export const tokenDays = 90;
/** A member keeps at most this many Marketplace sign-in tokens, for example one per OEP device. */
export const marketplaceTokenLimit = 8;
const expiredTokenGraceMs = 10 * 60_000;
export type MemberAction = 'add' | 'enable' | 'revoke' | 'marketplace-sign-in';

export type Member = {
  username: string; forgeId: number; tokenName: string | null; hash: string | null; expires: number; active: number;
  marketplaceActor?: string | null;
};
export type MarketplaceToken = { id: number; username: string; tokenName: string; hash: string | null; expires: number };
export type KB = {
  id: string; kbId: string; name: string; kind: 'bi' | 'document'; createdAt: string;
  owner: string; requestKey: string | null; requestHash: string; ready: number;
};
export type Push = { kb: string; branch: string; oldOid: string; newOid: string; pusher: string; time: string };
type ChangeKind = 'push' | 'reconcile';
type RecordedPush = Push & { seq: number; kind: ChangeKind };

export class State {
  readonly db: DatabaseSync;
  readonly serviceId: string;
  readonly epoch: string;

  constructor(file: string) {
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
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
      CREATE INDEX IF NOT EXISTS push_audit_kb ON push_audit(kb, seq);
      CREATE TABLE IF NOT EXISTS member_audit (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, actor TEXT NOT NULL, member TEXT NOT NULL, action TEXT NOT NULL, time TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS ref_state (
        kb TEXT NOT NULL, branch TEXT NOT NULL, oid TEXT NOT NULL, PRIMARY KEY (kb, branch)
      );
      CREATE TABLE IF NOT EXISTS marketplace_tokens (
        id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL, tokenName TEXT UNIQUE NOT NULL,
        hash TEXT UNIQUE, expires INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS marketplace_tokens_member ON marketplace_tokens(username, id);
    `);
    if (!this.db.prepare('PRAGMA table_info(members)').all().some(column => column.name === 'marketplaceActor')) {
      this.db.exec(`BEGIN IMMEDIATE;
        ALTER TABLE members ADD COLUMN marketplaceActor TEXT;
        CREATE UNIQUE INDEX IF NOT EXISTS members_marketplace ON members(marketplaceActor) WHERE marketplaceActor IS NOT NULL;
        COMMIT;`);
    }
    if (!this.db.prepare('PRAGMA table_info(push_audit)').all().some(column => column.name === 'kind')) {
      this.db.exec(`BEGIN IMMEDIATE;
        ALTER TABLE push_audit ADD COLUMN kind TEXT NOT NULL DEFAULT 'push';
        COMMIT;`);
    }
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

  /** An operator-issued token, or a Marketplace sign-in token of an active member. `expires` is the token's own. */
  /** The active member a token belongs to, if the token was valid at `now`. Revoking a member or retiring a token ends it. */
  memberForToken(hash: string, now = Date.now()) {
    return (this.db.prepare('SELECT * FROM members WHERE hash = ? AND active = 1 AND expires > ?').get(hash, now) ??
      this.db.prepare(`SELECT m.username, m.forgeId, t.tokenName, t.hash, t.expires, m.active, m.marketplaceActor
        FROM marketplace_tokens t JOIN members m ON m.username = t.username
        WHERE t.hash = ? AND m.active = 1 AND t.expires > ?`).get(hash, now)) as Member | undefined;
  }

  memberForActor(actor: string) {
    return this.db.prepare('SELECT * FROM members WHERE marketplaceActor = ?').get(actor) as Member | undefined;
  }

  /** Member changes by the operator CLI and Marketplace sign-ins. Never store a token or its hash here. */
  auditMember(actor: string, member: string, action: MemberAction) {
    this.db.prepare('INSERT INTO member_audit (actor, member, action, time) VALUES (?, ?, ?, ?)')
      .run(actor, member, action, new Date().toISOString());
  }

  memberAudit() {
    return this.db.prepare('SELECT seq, actor, member, action, time FROM member_audit ORDER BY seq DESC LIMIT 500').all();
  }

  members() {
    return this.db.prepare(`SELECT m.username, m.expires, m.active, m.marketplaceActor,
      (SELECT count(*) FROM marketplace_tokens t WHERE t.username = m.username AND t.hash IS NOT NULL AND t.expires > ?) AS marketplaceTokens
      FROM members m ORDER BY m.username`).all(Date.now());
  }

  saveMember(name: string, id: number) {
    this.db.prepare(`INSERT OR IGNORE INTO members (username, forgeId, tokenName, hash, expires, active)
      VALUES (?, ?, NULL, NULL, 0, 0)`).run(name, id);
  }

  /** Links a new or existing member to a Marketplace actor and enables it. */
  linkMarketplace(name: string, id: number, actor: string) {
    this.#transaction(() => {
      this.saveMember(name, id);
      this.db.prepare('UPDATE members SET marketplaceActor = ?, active = 1 WHERE username = ?').run(actor, name);
    });
  }

  reserveMarketplaceToken(name: string, tokenName: string) {
    // Until the token is set, the row expires now so a crash leaves only a row the sweep retires.
    return Number(this.db.prepare('INSERT INTO marketplace_tokens (username, tokenName, hash, expires) VALUES (?, ?, NULL, ?)')
      .run(name, tokenName, Date.now()).lastInsertRowid);
  }

  setMarketplaceToken(id: number, token: string) {
    const expires = Date.now() + marketplaceTokenHours * 3_600_000;
    this.db.prepare('UPDATE marketplace_tokens SET hash = ?, expires = ? WHERE id = ?').run(tokenHash(token), expires, id);
    return expires;
  }

  marketplaceTokens(name: string) {
    return this.db.prepare('SELECT * FROM marketplace_tokens WHERE username = ? ORDER BY id DESC').all(name) as MarketplaceToken[];
  }

  /** Tokens past their expiry, beyond the per-member limit, or of an inactive member. */
  /**
   * Marketplace tokens to delete from Gitea: those of inactive members, those beyond the newest 8, and expired ones
   * after a grace period. The facade refuses an expired token at once; the grace only lets a Git transfer that started
   * before the expiry reach Gitea with it.
   */
  retiredMarketplaceTokens() {
    return this.db.prepare(`SELECT t.* FROM marketplace_tokens t JOIN members m ON m.username = t.username
      WHERE t.expires <= ? OR m.active = 0 OR t.id NOT IN
        (SELECT id FROM marketplace_tokens k WHERE k.username = t.username ORDER BY id DESC LIMIT ?)`)
      .all(Date.now() - expiredTokenGraceMs, marketplaceTokenLimit) as MarketplaceToken[];
  }

  deleteMarketplaceToken(id: number) {
    this.db.prepare('DELETE FROM marketplace_tokens WHERE id = ?').run(id);
  }

  setToken(name: string, tokenName: string, token: string) {
    const expires = Date.now() + tokenDays * 86_400_000;
    this.db.prepare('UPDATE members SET tokenName = ?, hash = ?, expires = ?, active = 1 WHERE username = ?')
      .run(tokenName, tokenHash(token), expires, name);
    return expires;
  }

  reserveToken(name: string, tokenName: string) {
    this.db.prepare('UPDATE members SET tokenName = ?, hash = NULL, expires = 0, active = 0 WHERE username = ?')
      .run(tokenName, name);
  }

  revoke(name: string) {
    this.db.prepare('UPDATE members SET active = 0 WHERE username = ?').run(name);
  }

  retiredTokens() {
    return this.db.prepare('SELECT username FROM members WHERE tokenName IS NOT NULL AND (active = 0 OR expires <= ?)')
      .all(Date.now()) as { username: string }[];
  }

  clearToken(name: string) {
    // A Marketplace member stays enabled when its operator token ends; its sign-in tokens carry its access.
    this.db.prepare(`UPDATE members SET tokenName = NULL, hash = NULL,
      active = CASE WHEN marketplaceActor IS NULL THEN 0 ELSE active END WHERE username = ?`).run(name);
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

  record(delivery: string, push: Push, kind: ChangeKind = 'push') {
    const result = this.db.prepare(
      'INSERT OR IGNORE INTO push_audit (delivery, kb, branch, oldOid, newOid, pusher, time, kind) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(delivery, push.kb, push.branch, push.oldOid, push.newOid, push.pusher, push.time, kind);
    return result.changes ? { ...push, kind, seq: Number(result.lastInsertRowid) } : undefined;
  }

  #transaction(work: () => void) {
    this.db.exec('BEGIN IMMEDIATE');
    try { work(); this.db.exec('COMMIT'); }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  #setRef(kb: string, name: string, oid: string) {
    this.db.prepare('INSERT INTO ref_state VALUES (?, ?, ?) ON CONFLICT (kb, branch) DO UPDATE SET oid = excluded.oid')
      .run(kb, name, oid);
  }

  hasRefBaseline(kb: string) {
    return Boolean(this.db.prepare('SELECT 1 FROM metadata WHERE key = ?').get('refBaseline:' + kb));
  }

  seedRefs(kb: string, refs: { name: string; oid: string }[]) {
    this.#transaction(() => {
      if (this.hasRefBaseline(kb)) return;
      this.db.prepare('DELETE FROM ref_state WHERE kb = ?').run(kb);
      for (const ref of refs) this.#setRef(kb, ref.name, ref.oid);
      this.db.prepare('INSERT INTO metadata VALUES (?, ?)').run('refBaseline:' + kb, '1');
    });
  }

  recordPushes(pushes: Push[]) {
    this.#transaction(() => {
      for (const push of pushes) {
        this.record(randomUUID(), push);
        const previous = this.db.prepare('SELECT oid FROM ref_state WHERE kb = ? AND branch = ?').get(push.kb, push.branch);
        // Concurrent post-receive hooks can arrive in a different order than ref updates.
        if (!previous || previous.oid === push.oldOid) this.#setRef(push.kb, push.branch, push.newOid);
      }
    });
  }

  lastChange(kb: string) {
    return Number(this.db.prepare('SELECT coalesce(max(seq), 0) AS seq FROM push_audit WHERE kb = ?').get(kb)?.seq);
  }

  reconcile(kb: string, refs: { name: string; oid: string }[], observedAt: number, retain: (pushes: Push[]) => void) {
    this.#transaction(() => {
      if (this.lastChange(kb) !== observedAt) return;
      const current = new Map(refs.map(ref => [ref.name, ref.oid]));
      const previous = this.db.prepare('SELECT branch, oid FROM ref_state WHERE kb = ?').all(kb) as { branch: string; oid: string }[];
      const branchNames = new Set([...current.keys(), ...previous.map(ref => ref.branch)]);
      const oldRefs = new Map(previous.map(ref => [ref.branch, ref.oid]));
      const time = new Date().toISOString();
      const changes: Push[] = [];
      for (const branch of branchNames) {
        const oldOid = oldRefs.get(branch) ?? emptyOid;
        const newOid = current.get(branch) ?? emptyOid;
        if (oldOid === newOid) continue;
        changes.push({ kb, branch, oldOid, newOid, pusher: 'reconcile', time });
      }
      retain(changes);
      for (const change of changes) {
        this.record(randomUUID(), change, 'reconcile');
        this.#setRef(kb, change.branch, change.newOid);
      }
    });
  }

  refHistory(kb: string) {
    return this.db.prepare('SELECT seq, branch, oldOid, newOid, pusher, time, kind FROM push_audit WHERE kb = ? ORDER BY seq DESC').all(kb);
  }

  latest() {
    return (this.db.prepare('SELECT coalesce(max(seq), 0) AS seq FROM push_audit').get() as { seq: number }).seq;
  }

  replay(target: { kb: string; branch: string } | undefined, after: number, through = Number.MAX_SAFE_INTEGER, limit = replayLimit) {
    return this.db.prepare(`SELECT seq, kb, branch, oldOid, newOid, pusher, time, kind FROM push_audit
      WHERE seq > ? AND seq <= ? ${target ? 'AND kb = ? AND branch = ?' : ''} ORDER BY seq LIMIT ?`)
      .all(after, through, ...(target ? [target.kb, target.branch] : []), limit) as RecordedPush[];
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
