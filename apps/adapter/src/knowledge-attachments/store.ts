// Local store of HTML attachments (DECISIONS 2026-12-08, "HTML attachments on Knowledge-Base cards and the Dashboard").
//
// Rows are keyed by knowledge base (core vault id), edition and target. The edition is `working` for the draft, `review:<id>`
// for the copy frozen when a draft is submitted for review, and a published revision for an edition that was published here
// or received from a Knowledge Service. A published revision of a local review resolves through the review's publication,
// the same mapping the benchmark score uses. Files are content-addressed and shared between rows.
//
// Each row records whether this computer made it (`edited = 1`) or copied it from a Knowledge Service or Git remote
// (`edited = 0`). Removals made here are kept in `attachment_removals`; the target `*` records an explicit "remove all".
// Publishing merges these changes over the remote's attachments, so a computer that never had them cannot drop them by
// accident (DECISIONS 2026-12-08, review follow-up).
//
// The store is its own SQLite file with additive `CREATE TABLE IF NOT EXISTS` tables, so an older OEP never opens it and
// a rollback keeps it untouched for the next upgrade. Upgrade and restore copy it like the other builder databases.
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { verifyKnowledgePath } from '../../../launcher/src/knowledge.ts';
import { attachmentEditionLimit, AttachmentError, attachmentName, attachmentTarget, attachmentText, type AttachmentItem }
  from '../../../../packages/knowledge/src/bi/attachments.ts';
import { identifier, sha256 } from '../../../../packages/knowledge/src/snapshot.ts';

export const attachmentStoreFile = 'knowledge-attachments.sqlite';
export type AttachmentImages = { localized: number; failed: number; kept: number };
export type AttachmentInfo = { target: string; name: string; sha256: string; bytes: number; images: AttachmentImages; at: string };
/** What this computer changed in one edition: attachments it added or replaced, targets it removed, and "remove all". */
export type AttachmentChanges = { edition: string; changed: AttachmentItem[]; removed: string[]; removedAll: boolean };
type ReviewPublication = (review: string) => unknown;

const allTargets = '*';
const noImages = JSON.stringify({ localized: 0, failed: 0, kept: 0 });

const editionName = (value: string) => {
  if (value !== 'working' && !(value.startsWith('review:') && identifier.test(value.slice(7))) && !identifier.test(value)) {
    throw new AttachmentError('attachment-invalid');
  }
  return value;
};

export class AttachmentStore {
  private db?: DatabaseSync;
  private readonly path: string;

  constructor(path: string) {
    this.path = path;
  }

  private database() {
    if (this.db) return this.db;
    verifyKnowledgePath(this.path);
    const db = new DatabaseSync(this.path);
    try {
      db.exec(`PRAGMA foreign_keys=ON;
        CREATE TABLE IF NOT EXISTS attachment_files (sha256 TEXT PRIMARY KEY, bytes BLOB NOT NULL) STRICT;
        CREATE TABLE IF NOT EXISTS attachments (vault TEXT NOT NULL, edition TEXT NOT NULL, target TEXT NOT NULL,
          name TEXT NOT NULL, sha256 TEXT NOT NULL REFERENCES attachment_files(sha256), images TEXT NOT NULL, at TEXT NOT NULL,
          edited INTEGER NOT NULL DEFAULT 1, PRIMARY KEY(vault, edition, target)) STRICT;
        CREATE TABLE IF NOT EXISTS attachment_removals (vault TEXT NOT NULL, edition TEXT NOT NULL, target TEXT NOT NULL,
          at TEXT NOT NULL, PRIMARY KEY(vault, edition, target)) STRICT;`);
      // Stores written before the review follow-up lack the column; all their rows were made on this computer.
      if (!db.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name=?').get('attachments', 'edited')) {
        db.exec('ALTER TABLE attachments ADD COLUMN edited INTEGER NOT NULL DEFAULT 1');
      }
    } catch (error) { db.close(); throw error; }
    return this.db = db;
  }

  close() {
    this.db?.close();
    this.db = undefined;
  }

  private transaction<T>(work: () => T) {
    const db = this.database();
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  private checkTotal(vault: string, edition: string) {
    const row = this.database().prepare(`SELECT coalesce(sum(length(f.bytes)),0) AS total FROM attachment_files f
      WHERE f.sha256 IN (SELECT sha256 FROM attachments WHERE vault=? AND edition=?)`).get(vault, edition);
    if (Number(row?.total) > attachmentEditionLimit) throw new AttachmentError('attachment-edition-limit');
  }

  private prune() {
    this.database().exec('DELETE FROM attachment_files WHERE sha256 NOT IN (SELECT sha256 FROM attachments)');
  }

  private exists() { return existsSync(this.path); }

  list(vault: string, edition: string): AttachmentInfo[] {
    if (!this.db && !this.exists()) return [];
    return this.database().prepare(`SELECT a.target, a.name, a.sha256, length(f.bytes) AS bytes, a.images, a.at
      FROM attachments a JOIN attachment_files f ON f.sha256=a.sha256 WHERE a.vault=? AND a.edition=? ORDER BY a.target`)
      .all(vault, editionName(edition)).map(row => ({ target: String(row.target), name: String(row.name), sha256: String(row.sha256),
        bytes: Number(row.bytes), images: JSON.parse(String(row.images)) as AttachmentImages, at: String(row.at) }));
  }

  read(vault: string, edition: string, target: string) {
    if (!this.db && !this.exists()) return;
    const row = this.database().prepare(`SELECT a.name, f.bytes, a.sha256 FROM attachments a JOIN attachment_files f ON f.sha256=a.sha256
      WHERE a.vault=? AND a.edition=? AND a.target=?`).get(vault, editionName(edition), attachmentTarget(target));
    if (!row || !(row.bytes instanceof Uint8Array) || sha256(row.bytes) !== row.sha256) return;
    return { name: String(row.name), bytes: Buffer.from(row.bytes) };
  }

  put(vault: string, edition: string, target: string, name: string, bytes: Buffer, images: AttachmentImages) {
    attachmentText(bytes);
    const digest = sha256(bytes);
    const at = new Date().toISOString();
    return this.transaction(() => {
      const db = this.database();
      db.prepare('INSERT OR IGNORE INTO attachment_files VALUES (?,?)').run(digest, bytes);
      db.prepare(`INSERT INTO attachments VALUES (?,?,?,?,?,?,?,1) ON CONFLICT(vault,edition,target) DO UPDATE SET
        name=excluded.name, sha256=excluded.sha256, images=excluded.images, at=excluded.at, edited=1`)
        .run(vault, editionName(edition), attachmentTarget(target), attachmentName(name), digest, JSON.stringify(images), at);
      db.prepare('DELETE FROM attachment_removals WHERE vault=? AND edition=? AND target=?').run(vault, edition, target);
      this.checkTotal(vault, edition);
      this.prune();
      return { target, name: attachmentName(name), sha256: digest, bytes: bytes.length, images, at } satisfies AttachmentInfo;
    });
  }

  /** Removes one attachment. The removal is remembered, so publishing removes it from the remote as well. */
  remove(vault: string, edition: string, target: string) {
    return this.transaction(() => {
      const db = this.database();
      const { changes } = db.prepare('DELETE FROM attachments WHERE vault=? AND edition=? AND target=?')
        .run(vault, editionName(edition), attachmentTarget(target));
      if (Number(changes) > 0) {
        db.prepare('INSERT OR REPLACE INTO attachment_removals VALUES (?,?,?,?)').run(vault, edition, target, new Date().toISOString());
      }
      this.prune();
      return Number(changes) > 0;
    });
  }

  /**
   * Explicitly removes every attachment of an edition, including those only the remote has. It is the only way a publish
   * removes all of the remote's attachments. Pages attached afterwards are kept.
   */
  clear(vault: string, edition: string) {
    this.transaction(() => {
      const db = this.database();
      db.prepare('DELETE FROM attachments WHERE vault=? AND edition=?').run(vault, editionName(edition));
      db.prepare('DELETE FROM attachment_removals WHERE vault=? AND edition=?').run(vault, edition);
      db.prepare('INSERT INTO attachment_removals VALUES (?,?,?,?)').run(vault, edition, allTargets, new Date().toISOString());
      this.prune();
    });
  }

  /** Whether an edition has an explicit "remove all" that is not published yet. */
  removedAll(vault: string, edition: string) {
    if (!this.db && !this.exists()) return false;
    return Boolean(this.database().prepare('SELECT 1 FROM attachment_removals WHERE vault=? AND edition=? AND target=?')
      .get(vault, editionName(edition), allTargets));
  }

  /**
   * Copies an edition's rows and removals to another edition (draft → review). The target edition is replaced as a whole.
   * `keep` drops attachments of cards and categories that do not exist in the copied edition.
   */
  copy(vault: string, from: string, to: string, keep: (target: string) => boolean = () => true) {
    if (!this.db && !this.exists()) return;
    this.transaction(() => {
      const db = this.database();
      db.prepare('DELETE FROM attachments WHERE vault=? AND edition=?').run(vault, editionName(to));
      db.prepare('DELETE FROM attachment_removals WHERE vault=? AND edition=?').run(vault, to);
      for (const { target } of db.prepare('SELECT target FROM attachments WHERE vault=? AND edition=?').all(vault, editionName(from))) {
        if (!keep(String(target))) continue;
        db.prepare(`INSERT INTO attachments SELECT vault, ?, target, name, sha256, images, at, edited FROM attachments
          WHERE vault=? AND edition=? AND target=?`).run(to, vault, from, String(target));
      }
      db.prepare('INSERT INTO attachment_removals SELECT vault, ?, target, at FROM attachment_removals WHERE vault=? AND edition=?')
        .run(to, vault, from);
      this.prune();
    });
  }

  /** Replaces a received edition's attachments with a verified companion bundle. */
  replace(vault: string, edition: string, items: readonly AttachmentItem[]) {
    const at = new Date().toISOString();
    this.transaction(() => {
      const db = this.database();
      db.prepare('DELETE FROM attachments WHERE vault=? AND edition=?').run(vault, editionName(edition));
      db.prepare('DELETE FROM attachment_removals WHERE vault=? AND edition=?').run(vault, edition);
      for (const { target, name, bytes } of items) {
        const digest = sha256(bytes);
        db.prepare('INSERT OR IGNORE INTO attachment_files VALUES (?,?)').run(digest, bytes);
        db.prepare('INSERT INTO attachments VALUES (?,?,?,?,?,?,?,0)').run(vault, editionName(edition), attachmentTarget(target),
          attachmentName(name), digest, noImages, at);
      }
      this.checkTotal(vault, edition);
      this.prune();
    });
  }

  /**
   * The edition key holding a published revision's attachments: the revision itself when it was received or already
   * resolved, otherwise the frozen review that published it here (then copied to the revision key once).
   */
  resolve(vault: string, revision: string, publicationOf: ReviewPublication) {
    if (!this.db && !this.exists()) return revision;
    const db = this.database();
    const known = 'SELECT edition FROM attachments WHERE vault=?1 UNION SELECT edition FROM attachment_removals WHERE vault=?1';
    if (db.prepare(`SELECT 1 FROM (${known}) WHERE edition=?2 LIMIT 1`).get(vault, editionName(revision))) return revision;
    const reviews = db.prepare(`SELECT DISTINCT edition FROM (${known}) WHERE edition LIKE 'review:%'`).all(vault)
      .map(({ edition }) => String(edition));
    const review = reviews.find(edition => publicationOf(edition.slice(7)) === revision);
    if (review) this.copy(vault, review, revision);
    return revision;
  }

  /** The changes this computer made to a published revision, merged over the remote's attachments when publishing. */
  changes(vault: string, revision: string, publicationOf: ReviewPublication): AttachmentChanges {
    const edition = this.resolve(vault, revision, publicationOf);
    if (!this.db && !this.exists()) return { edition, changed: [], removed: [], removedAll: false };
    const db = this.database();
    const changed = db.prepare(`SELECT a.target, a.name, a.sha256, f.bytes FROM attachments a JOIN attachment_files f ON f.sha256=a.sha256
      WHERE a.vault=? AND a.edition=? AND a.edited=1 ORDER BY a.target`).all(vault, edition).flatMap(row =>
      row.bytes instanceof Uint8Array && sha256(row.bytes) === row.sha256 ?
        [{ target: String(row.target), name: String(row.name), bytes: Buffer.from(row.bytes) }] : []);
    const removals = db.prepare('SELECT target FROM attachment_removals WHERE vault=? AND edition=? ORDER BY target').all(vault, edition)
      .map(({ target }) => String(target));
    return { edition, changed, removed: removals.filter(target => target !== allTargets), removedAll: removals.includes(allTargets) };
  }

  /**
   * Records what a publish left on the remote. The published edition then holds exactly those attachments, as copies.
   * In the draft, changes that were published become copies too, and remote attachments the draft has not changed are
   * added, so the builder shows what subscribers see. Changes made after the review was submitted stay local.
   */
  settle(vault: string, published: AttachmentChanges, items: readonly AttachmentItem[]) {
    const { edition } = published;
    this.transaction(() => {
      const db = this.database();
      const at = new Date().toISOString();
      const copyOf = (key: string, item: AttachmentItem, images = noImages) => {
        const digest = sha256(item.bytes);
        db.prepare('INSERT OR IGNORE INTO attachment_files VALUES (?,?)').run(digest, item.bytes);
        db.prepare(`INSERT INTO attachments VALUES (?,?,?,?,?,?,?,0) ON CONFLICT(vault,edition,target) DO UPDATE SET
          name=excluded.name, sha256=excluded.sha256, images=excluded.images, at=excluded.at, edited=0`)
          .run(vault, editionName(key), attachmentTarget(item.target), attachmentName(item.name), digest, images, at);
      };
      // Pages attached here keep the image counts their author saw.
      const counts = (key: string) => new Map(db.prepare('SELECT target, sha256, images FROM attachments WHERE vault=? AND edition=?')
        .all(vault, key).map(row => [String(row.target) + '\0' + String(row.sha256), String(row.images)]));
      const seen = new Map([...counts('working'), ...counts(edition)]);
      const imagesOf = (item: AttachmentItem) => seen.get(item.target + '\0' + sha256(item.bytes));
      db.prepare('DELETE FROM attachments WHERE vault=? AND edition=?').run(vault, editionName(edition));
      db.prepare('DELETE FROM attachment_removals WHERE vault=? AND edition=?').run(vault, edition);
      for (const item of items) copyOf(edition, item, imagesOf(item));

      const working = new Map(db.prepare('SELECT target, sha256, edited FROM attachments WHERE vault=? AND edition=?').all(vault, 'working')
        .map(row => [String(row.target), { sha256: String(row.sha256), edited: Number(row.edited) === 1 }]));
      const removals = new Set(db.prepare('SELECT target FROM attachment_removals WHERE vault=? AND edition=?').all(vault, 'working')
        .map(({ target }) => String(target)));
      const remote = new Map(items.map(item => [item.target, item]));
      const unmark = (target: string) => {
        db.prepare('DELETE FROM attachment_removals WHERE vault=? AND edition=? AND target=?').run(vault, 'working', target);
        removals.delete(target);
      };
      for (const target of published.removed) if (!remote.has(target) && removals.has(target)) unmark(target);
      if (published.removedAll && removals.has(allTargets)) unmark(allTargets);
      for (const [target, row] of working) {
        const item = remote.get(target);
        if (row.edited) {
          if (item && sha256(item.bytes) === row.sha256) {
            db.prepare('UPDATE attachments SET edited=0 WHERE vault=? AND edition=? AND target=?').run(vault, 'working', target);
          }
        } else if (item) copyOf('working', item, imagesOf(item));
        // Someone else removed a copy this draft never changed.
        else db.prepare('DELETE FROM attachments WHERE vault=? AND edition=? AND target=?').run(vault, 'working', target);
      }
      if (!removals.has(allTargets)) {
        for (const item of items) if (!working.has(item.target) && !removals.has(item.target)) copyOf('working', item, imagesOf(item));
      }
      // The published set is within 16 MiB. With later draft changes the draft may exceed it; attaching more then reports
      // the limit and the next publish refuses, rather than this record of a finished publish failing.
      this.prune();
    });
  }
}
