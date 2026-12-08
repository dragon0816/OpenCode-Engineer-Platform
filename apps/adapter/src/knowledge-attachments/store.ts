// Local store of HTML attachments (DECISIONS 2026-12-08, "HTML attachments on Knowledge-Base cards and the Dashboard").
//
// Rows are keyed by knowledge base (core vault id), edition and target. The edition is `working` for the draft, `review:<id>`
// for the copy frozen when a draft is submitted for review, and a published revision for an edition that was published here
// or received from a Knowledge Service. A published revision of a local review resolves through the review's publication,
// the same mapping the benchmark score uses. Files are content-addressed and shared between rows.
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
type ReviewPublication = (review: string) => unknown;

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
          PRIMARY KEY(vault, edition, target)) STRICT;`);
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

  list(vault: string, edition: string): AttachmentInfo[] {
    if (!this.db && !this.exists()) return [];
    return this.database().prepare(`SELECT a.target, a.name, a.sha256, length(f.bytes) AS bytes, a.images, a.at
      FROM attachments a JOIN attachment_files f ON f.sha256=a.sha256 WHERE a.vault=? AND a.edition=? ORDER BY a.target`)
      .all(vault, editionName(edition)).map(row => ({ target: String(row.target), name: String(row.name), sha256: String(row.sha256),
        bytes: Number(row.bytes), images: JSON.parse(String(row.images)) as AttachmentImages, at: String(row.at) }));
  }

  private exists() { return existsSync(this.path); }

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
      db.prepare(`INSERT INTO attachments VALUES (?,?,?,?,?,?,?) ON CONFLICT(vault,edition,target) DO UPDATE SET
        name=excluded.name, sha256=excluded.sha256, images=excluded.images, at=excluded.at`)
        .run(vault, editionName(edition), attachmentTarget(target), attachmentName(name), digest, JSON.stringify(images), at);
      this.checkTotal(vault, edition);
      this.prune();
      return { target, name: attachmentName(name), sha256: digest, bytes: bytes.length, images, at } satisfies AttachmentInfo;
    });
  }

  remove(vault: string, edition: string, target: string) {
    return this.transaction(() => {
      const { changes } = this.database().prepare('DELETE FROM attachments WHERE vault=? AND edition=? AND target=?')
        .run(vault, editionName(edition), attachmentTarget(target));
      this.prune();
      return Number(changes) > 0;
    });
  }

  /** Copies an edition's rows to another edition (draft → review). The target edition is replaced as a whole. */
  copy(vault: string, from: string, to: string) {
    if (!this.db && !this.exists()) return;
    this.transaction(() => {
      const db = this.database();
      db.prepare('DELETE FROM attachments WHERE vault=? AND edition=?').run(vault, editionName(to));
      db.prepare(`INSERT INTO attachments SELECT vault, ?, target, name, sha256, images, at FROM attachments WHERE vault=? AND edition=?`)
        .run(editionName(to), vault, editionName(from));
      this.prune();
    });
  }

  /** Replaces a received edition's attachments with a verified companion bundle. */
  replace(vault: string, edition: string, items: readonly AttachmentItem[]) {
    const at = new Date().toISOString();
    this.transaction(() => {
      const db = this.database();
      db.prepare('DELETE FROM attachments WHERE vault=? AND edition=?').run(vault, editionName(edition));
      for (const { target, name, bytes } of items) {
        const digest = sha256(bytes);
        db.prepare('INSERT OR IGNORE INTO attachment_files VALUES (?,?)').run(digest, bytes);
        db.prepare('INSERT INTO attachments VALUES (?,?,?,?,?,?,?)').run(vault, editionName(edition), attachmentTarget(target), attachmentName(name),
          digest, JSON.stringify({ localized: 0, failed: 0, kept: 0 }), at);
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
    if (db.prepare('SELECT 1 FROM attachments WHERE vault=? AND edition=? LIMIT 1').get(vault, editionName(revision))) return revision;
    const reviews = db.prepare(`SELECT DISTINCT edition FROM attachments WHERE vault=? AND edition LIKE 'review:%'`).all(vault)
      .map(({ edition }) => String(edition));
    const review = reviews.find(edition => publicationOf(edition.slice(7)) === revision);
    if (review) this.copy(vault, review, revision);
    return revision;
  }

  /** Attachments of a published revision, for the companion bundle. */
  items(vault: string, revision: string, publicationOf: ReviewPublication): AttachmentItem[] {
    const edition = this.resolve(vault, revision, publicationOf);
    return this.list(vault, edition).flatMap(({ target }) => {
      const stored = this.read(vault, edition, target);
      return stored ? [{ target, name: stored.name, bytes: stored.bytes }] : [];
    });
  }
}
