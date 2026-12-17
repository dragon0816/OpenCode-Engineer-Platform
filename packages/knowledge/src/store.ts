import type { BenchmarkQuestion } from './benchmark.ts';
import { browseSnapshot } from './browse.ts';
import { reviewCardIds, selectReviewedCards, type CardDecision } from './card-review.ts';
import { randomUUID } from 'node:crypto';
import { key, materialize, materializeChange, reviewSchema, sourceUploadLimit } from './ingest.ts';
import type { Candidate, ChangeSet } from './ingest.ts';
import { biWorkingDeletionMigration, cardDecisionsMigration, ingestMigration, jobsMigration, knowledgeIntroductionMigration } from './ingest-migrations.ts';
import { DatabaseSync } from 'node:sqlite';
import type { Passage } from '../../contracts/src/evidence.ts';
import { cardIdentityMatcher, evidenceRanker, fieldLabel, indexedTerms, matchQuery, normalizedPassage, passageAnchor, searchText } from './retrieval.ts';
import { canonical, compareRepositoryPublications, digestPattern, string, sha256, validateSnapshot } from './snapshot.ts';
import type { Snapshot } from './snapshot.ts';
import { migrateBiOwnership, recoverBiTelegramSource, reviewProvenanceRow, verifyBiOwnership } from './bi/ownership.ts';
import type { BiProvenance } from './bi/ownership.ts';
import { cardDomains, domainList, unclassified, type DomainAssignment } from './bi/domains.ts';
import { biTemplate, type BiSchemaTemplate } from './bi/schema-template.ts';
import { editionDomains, packageClassification, PortableError, readPortable, writePortable } from './portable.ts';
import { knowledgeIntroduction, type KnowledgeIntroduction } from './introduction.ts';
import { windowEligible, windowPolicy, windowSnapshot, type WindowPolicy } from './git/edition.ts';
import { workflowCardEdition, workflowCardPublisher, workflowCardRevision, workflowSourceRef, type WorkflowCardWrite } from './workflow-cards.ts';
import { workflowSourceArchive } from './workflow-source.ts';

type RepositoryReview = { vault: Snapshot['vault']; repositorySnapshot: Snapshot; allowModel: boolean; parent: string | null };
type DomainOverrides = Record<string, DomainAssignment>;
type ReviewSchemaUse = 'current' | 'historical' | 'decision';
type ReviewDraft = (Candidate | ChangeSet | RepositoryReview) & { domainOverrides?: DomainOverrides };

const vaultClassificationsVersion = 2;
const biOwnershipVersion = 3;
export const importedKnowledgeVersion = 4;
export const cardReviewVersion = 5;
export const conversionReviewVersion = 6;
export const knowledgeIntroductionVersion = 7;
export const biWorkingDeletionVersion = 8;
export const gitEditionsVersion = 9;
export const conversionArtifactsVersion = 10;
export const liveSourceIndexVersion = 11;
export const liveBlobIndexVersion = 12;
export const knowledgeSchemaVersion = liveBlobIndexVersion;
const liveSourcePrefix = 'kb-live:';

type ConversionRevision = { revision: number; markdown: string | null; actor: string; at: string; artifact?: string | null };
type SourceRevision = { source: string; revision: number };
export type ConversionDependency = SourceRevision | SourceRevision[];
export type BiWorkingDeletion = { kind: 'run' | 'candidate' | 'card' | 'source'; id: string; name: string; fingerprint?: string };

export function verifyPublishedImports(db: DatabaseSync) {
  db.prepare('SELECT publication, source FROM published_imports LIMIT 0');
}

export function verifyCardDecisions(db: DatabaseSync) {
  db.prepare('SELECT review, edit, card, decision, at FROM review_card_decisions LIMIT 0');
}

export function verifyGitEditions(db: DatabaseSync) {
  db.prepare('SELECT publication,subscription,sequence,commit_oid,tag_oid,manifest_sha256,published_at,policy FROM git_editions LIMIT 0');
}

export type GitReceipt = { subscription: string; sequence: number; commit: string; tag: string; manifestSha256: string;
  publishedAt: string; policy: WindowPolicy };

export function verifyConversionReviews(db: DatabaseSync) {
  db.prepare('SELECT source,revision,markdown,actor,at FROM bi_conversion_revisions LIMIT 0');
  db.prepare('SELECT review FROM stale_bi_reviews LIMIT 0');
}

export function verifyConversionArtifacts(db: DatabaseSync) {
  db.prepare('SELECT artifact FROM bi_conversion_revisions LIMIT 0');
}

export function verifyLiveSourceIndex(db: DatabaseSync) {
  db.prepare('SELECT passage, indexed FROM live_passage_terms INDEXED BY live_passage_terms_index LIMIT 0');
}

export function verifyLiveBlobIndex(db: DatabaseSync) {
  db.prepare('SELECT hash FROM passages INDEXED BY passages_hash LIMIT 0');
  db.prepare('SELECT manifest_hash FROM publications INDEXED BY publications_manifest_hash LIMIT 0');
  db.prepare('SELECT input_hash FROM publications INDEXED BY publications_input_hash LIMIT 0');
  db.prepare('SELECT hash FROM workflow_source_blobs LIMIT 0');
}

// Legacy workflow editions keep their raw notes and photo hashes in content-addressed manifests.
export function* workflowSourceBlobHashes(db: DatabaseSync) {
  const versions = db.prepare("SELECT manifest_hash FROM publications WHERE revision GLOB 'workflow-*' AND vault NOT LIKE '%/%'");
  const blob = db.prepare('SELECT bytes FROM blobs WHERE hash=?');
  const json = (hash: string) => {
    const { bytes } = blob.get(hash) ?? {};
    if (!(bytes instanceof Uint8Array) || sha256(bytes) !== hash) throw new Error('Knowledge blob checksum mismatch');
    return JSON.parse(Buffer.from(bytes).toString('utf8'));
  };
  const manifests = new Set<string>();
  const hashes = new Set<string>();
  for (const { manifest_hash } of versions.iterate()) {
    const snapshot = validateSnapshot(json(String(manifest_hash)));
    if (snapshot.publication.publisher !== workflowCardPublisher) continue;
    for (const { id, ref, sha256: hash } of snapshot.sources) {
      if (!hash || manifests.has(hash) || ref !== workflowSourceRef(snapshot.vault.id, id)) continue;
      manifests.add(hash);
      const { photos } = json(hash) as { photos: { sha256: string }[] };
      for (const reference of [hash, ...photos.map(photo => photo.sha256)]) {
        if (hashes.has(reference)) continue;
        hashes.add(reference);
        yield reference;
      }
    }
  }
}

const benchmarksMigration = `
  CREATE TABLE IF NOT EXISTS benchmark_sets (
    vault TEXT NOT NULL, name TEXT NOT NULL, questions TEXT NOT NULL, PRIMARY KEY(vault, name)
  ) STRICT;
`;

const vaultClassificationsMigration = `
  CREATE TABLE vault_classifications (
    vault_id TEXT PRIMARY KEY REFERENCES vaults(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    classification TEXT NOT NULL DEFAULT 'unclassified' CHECK(classification IN ('unclassified', 'public', 'confidential')),
    updated_at INTEGER NOT NULL
  ) STRICT;
`;

const schema = `
  CREATE TABLE IF NOT EXISTS blobs (
    hash TEXT PRIMARY KEY, bytes BLOB NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS publications (
    id INTEGER PRIMARY KEY, vault TEXT NOT NULL, revision TEXT NOT NULL, title TEXT NOT NULL,
    kind TEXT NOT NULL, published_at INTEGER NOT NULL, schema_id TEXT NOT NULL, schema_version TEXT NOT NULL,
    manifest_hash TEXT NOT NULL REFERENCES blobs(hash), input_hash TEXT NOT NULL REFERENCES blobs(hash),
    allow_model INTEGER NOT NULL CHECK(allow_model IN (0, 1)), index_hash TEXT,
    UNIQUE(vault, revision)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS vaults (
    id TEXT PRIMARY KEY, publication INTEGER NOT NULL REFERENCES publications(id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS passages (
    id INTEGER PRIMARY KEY, publication INTEGER NOT NULL REFERENCES publications(id),
    passage TEXT NOT NULL, source TEXT NOT NULL, locator TEXT NOT NULL, hash TEXT NOT NULL REFERENCES blobs(hash),
    UNIQUE(publication, passage)
  ) STRICT;
  CREATE VIRTUAL TABLE IF NOT EXISTS passage_index USING fts5(
    parts, specs, words, singles, publication UNINDEXED, tokenize='unicode61 remove_diacritics 0'
  );
`;

type Publication = {
  id: number; vault: string; revision: string; title: string; kind: 'bi' | 'wiki'; published_at: number;
  schema_id: string; schema_version: string; manifest_hash: string; input_hash: string; allow_model: number;
  index_hash: string | null;
};
type Provenance = Omit<Passage, 'text'> & { sourceId: string; sourceVersion: string; sourceSha256?: string; cardId?: string };
type EvidenceContext = { title: string; key: string; field?: string; domains?: string[] };
export type Evidence = Provenance & { text: string; provenance: readonly Provenance[]; card?: EvidenceContext };

// UTF-8 byte ceiling for passage text, a conservative bound for byte-based model tokenizers.
const evidenceByteLimit = 20_000;
const evidenceCountLimit = 5;
const compareRevision = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true }) || (a < b ? -1 : Number(a > b));
const reviewVersion = `CASE WHEN r.publication IS NOT NULL THEN (SELECT count(*) FROM publications AS earlier
  WHERE earlier.vault=r.vault AND earlier.id<=(SELECT id FROM publications WHERE vault=r.vault AND revision=r.publication)) END`;

export function manifest(snapshot: Snapshot, inputHash: string) {
  return {
    vault: snapshot.vault.id, revision: snapshot.publication.revision, schema: snapshot.schema.sha256,
    snapshot: sha256(canonical(snapshot)), input: inputHash,
    sources: snapshot.sources.map(({ id, ref, version, sha256 }) => ({ id, ref, version, sha256 })),
    cards: snapshot.cards.map(({ id, type, key, version }) => ({ id, type, key, version })),
    relationships: snapshot.relationships,
    passages: snapshot.passages.map(({ id, sourceId, cardId, locator, sha256 }) => ({ id, sourceId, cardId, locator, sha256 })),
  };
}

export class KnowledgeStore {
  private db: DatabaseSync;
  private browser?: { hash: string; view: ReturnType<typeof browseSnapshot> };
  private editionListener?: (vault: string, revision: string) => void;
  private editionChanges?: Map<string, number | undefined>;
  private activeFilter: string;
  private readonly ownsBi: boolean;
  private readonly hasCardDecisions: boolean;
  private readonly hasGitEditions: boolean;
  private readonly hasLiveIndex: boolean;
  private readonly path: string;

  constructor(path: string, readOnly = false) {
    this.path = path;
    this.db = new DatabaseSync(path, { readOnly, timeout: 5000 });
    try {
      const version = this.version(readOnly);
      this.db.exec('PRAGMA foreign_keys=ON');
      if (!readOnly) {
        if (version === 0) this.db.exec('PRAGMA journal_mode=WAL');
        this.transaction(() => {
          const version = this.version(false);
          if (version === 0) this.db.exec(schema);
          this.db.exec(ingestMigration + jobsMigration + benchmarksMigration);
          if (version < vaultClassificationsVersion) {
            this.db.exec(vaultClassificationsMigration);
            if (this.db.prepare('PRAGMA foreign_key_check').get()) throw new Error('Knowledge foreign keys are invalid');
            this.db.exec(`PRAGMA user_version=${vaultClassificationsVersion}`);
          }
          if (version < biOwnershipVersion) {
            migrateBiOwnership(this.db, path);
            this.db.exec(`PRAGMA user_version=${biOwnershipVersion}`);
          }
          if (version < importedKnowledgeVersion) {
            this.db.exec(`CREATE TABLE published_imports (
              publication INTEGER PRIMARY KEY REFERENCES publications(id), source TEXT NOT NULL
            ) STRICT;`);
          }
          verifyBiOwnership(this.db);
          verifyPublishedImports(this.db);
          if (version < importedKnowledgeVersion) this.db.exec(`PRAGMA user_version=${importedKnowledgeVersion}`);
          if (version < cardReviewVersion) {
            this.db.exec(cardDecisionsMigration);
            this.db.exec(`PRAGMA user_version=${cardReviewVersion}`);
          }
          verifyCardDecisions(this.db);
          if (version < conversionReviewVersion) {
            this.db.exec(`CREATE TABLE bi_conversion_revisions (
              source TEXT NOT NULL, revision INTEGER NOT NULL, markdown TEXT, actor TEXT NOT NULL, at TEXT NOT NULL,
              PRIMARY KEY(source, revision)
            ) STRICT;
            CREATE TABLE stale_bi_reviews (
              review TEXT PRIMARY KEY REFERENCES reviews(id)
            ) STRICT;
            PRAGMA user_version=${conversionReviewVersion};`);
          }
          if (version < knowledgeIntroductionVersion) {
            this.db.exec(knowledgeIntroductionMigration);
            this.db.exec(`PRAGMA user_version=${knowledgeIntroductionVersion}`);
          }
          if (version < biWorkingDeletionVersion) {
            this.db.exec(biWorkingDeletionMigration);
            this.db.exec(`PRAGMA user_version=${biWorkingDeletionVersion}`);
          }
          if (version < gitEditionsVersion) {
            this.db.exec(`CREATE TABLE git_editions (
              publication INTEGER PRIMARY KEY REFERENCES publications(id), subscription TEXT NOT NULL,
              sequence INTEGER NOT NULL CHECK(sequence > 0), commit_oid TEXT NOT NULL, tag_oid TEXT NOT NULL,
              manifest_sha256 TEXT NOT NULL, published_at TEXT NOT NULL, policy TEXT NOT NULL,
              UNIQUE(subscription, sequence)
            ) STRICT;
            PRAGMA user_version=${gitEditionsVersion};`);
          }
          if (version < conversionArtifactsVersion) {
            this.db.exec(`ALTER TABLE bi_conversion_revisions ADD COLUMN artifact TEXT;
              PRAGMA user_version=${conversionArtifactsVersion};`);
          }
          if (version < liveSourceIndexVersion) {
            this.db.exec(`CREATE TABLE live_passage_terms (
                passage INTEGER PRIMARY KEY REFERENCES passages(id), indexed INTEGER NOT NULL REFERENCES passages(id)
              ) STRICT;
              CREATE INDEX live_passage_terms_index ON live_passage_terms(indexed);
              PRAGMA user_version=${liveSourceIndexVersion};`);
          }
          if (version < liveBlobIndexVersion) {
            this.db.exec(`CREATE INDEX IF NOT EXISTS passages_hash ON passages(hash);
              CREATE INDEX IF NOT EXISTS publications_manifest_hash ON publications(manifest_hash);
              CREATE INDEX IF NOT EXISTS publications_input_hash ON publications(input_hash);
              CREATE TABLE IF NOT EXISTS workflow_source_blobs (hash TEXT PRIMARY KEY REFERENCES blobs(hash)) STRICT;`);
            const keep = this.db.prepare('INSERT OR IGNORE INTO workflow_source_blobs VALUES (?)');
            for (const hash of workflowSourceBlobHashes(this.db)) keep.run(hash);
            this.db.exec(`PRAGMA user_version=${liveBlobIndexVersion}`);
          }
        });
      }
      if (readOnly && version >= importedKnowledgeVersion) verifyPublishedImports(this.db);
      if (readOnly && version >= cardReviewVersion) verifyCardDecisions(this.db);
      const currentVersion = this.version(readOnly);
      if (currentVersion >= conversionReviewVersion) verifyConversionReviews(this.db);
      if (currentVersion >= conversionArtifactsVersion) verifyConversionArtifacts(this.db);
      if (currentVersion >= knowledgeIntroductionVersion) {
        this.db.prepare('SELECT vault, introduction, owner_edited FROM knowledge_introductions LIMIT 0');
      }
      if (currentVersion >= biWorkingDeletionVersion) {
        this.db.prepare('SELECT vault,kind,item,name,actor,at,batch,fingerprint FROM bi_working_deletions LIMIT 0');
        this.db.prepare('SELECT review FROM stale_bi_working_reviews LIMIT 0');
      }
      if (currentVersion >= gitEditionsVersion) verifyGitEditions(this.db);
      this.hasLiveIndex = currentVersion >= liveSourceIndexVersion;
      if (this.hasLiveIndex) verifyLiveSourceIndex(this.db);
      if (currentVersion >= liveBlobIndexVersion) verifyLiveBlobIndex(this.db);
      this.hasGitEditions = currentVersion >= gitEditionsVersion;
      this.ownsBi = currentVersion >= biOwnershipVersion;
      this.hasCardDecisions = currentVersion >= cardReviewVersion;
      this.activeFilter = this.db.prepare("SELECT 1 FROM sqlite_master WHERE name='inactive_vaults'").get()
        ? 'NOT EXISTS (SELECT 1 FROM inactive_vaults WHERE vault=v.id)' : '1';
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  close() { this.db.close(); }

  onEditionActivation(listener: (vault: string, revision: string) => void) {
    this.editionListener = listener;
    return () => { if (this.editionListener === listener) this.editionListener = undefined; };
  }

  conversionRevision(source: string, revision?: number): ConversionRevision | undefined {
    const artifact = this.version(true) >= conversionArtifactsVersion ? ',artifact' : '';
    return (revision === undefined ?
      this.db.prepare(`SELECT revision,markdown,actor,at${artifact} FROM bi_conversion_revisions WHERE source=? ORDER BY revision DESC LIMIT 1`).get(source) :
      this.db.prepare(`SELECT revision,markdown,actor,at${artifact} FROM bi_conversion_revisions WHERE source=? AND revision=?`).get(source, revision)
    ) as ConversionRevision | undefined;
  }

  reviseConversion(source: string, expected: unknown, markdown: string | null, reviews: Iterable<string>, artifact?: string) {
    return this.transaction(() => {
      const current = this.conversionRevision(source);
      const revision = current?.revision ?? 0;
      if (expected !== revision) throw new Error('BI conversion changed');
      const nextArtifact = artifact ?? current?.artifact ?? null;
      if ((current?.markdown ?? null) === markdown && (current?.artifact ?? null) === nextArtifact) return current;
      const actor = 'local-owner';
      const at = new Date().toISOString();
      this.db.prepare('INSERT INTO bi_conversion_revisions (source,revision,markdown,actor,at,artifact) VALUES (?,?,?,?,?,?)')
        .run(source, revision + 1, markdown, actor, at, nextArtifact);
      const invalidate = this.db.prepare(`INSERT OR IGNORE INTO stale_bi_reviews
        SELECT id FROM reviews WHERE id=? AND publication IS NULL AND status IN ('pending','approved')`);
      const inherited = this.db.prepare(`INSERT OR IGNORE INTO stale_bi_reviews
        SELECT id FROM reviews AS r WHERE r.vault=(SELECT vault FROM reviews WHERE id=?)
        AND r.publication IS NULL AND r.status IN ('pending','approved')
        AND EXISTS (SELECT 1 FROM json_each(r.draft, '$.repositorySnapshot.passages') AS p
          WHERE substr(json_extract(p.value,'$.sourceId'),1,length(?))=?)`);
      for (const id of reviews) {
        const changed = invalidate.run(id).changes;
        if (changed) {
          const prefix = 'source-' + id + '-';
          inherited.run(id, prefix, prefix);
        }
      }
      return { revision: revision + 1, markdown, actor, at, artifact: nextArtifact };
    });
  }

  private currentReview(id: string) {
    if (this.db.prepare('SELECT 1 FROM stale_bi_reviews WHERE review=?').get(id)) {
      throw new Error('BI source changed; re-ingest before submitting a new review');
    }
    if (this.version(true) >= biWorkingDeletionVersion &&
        this.db.prepare('SELECT 1 FROM stale_bi_working_reviews WHERE review=?').get(id)) {
      throw new Error('BI working copy changed; submit a new review');
    }
  }

  private staleReviewQuery() {
    const version = this.version(true);
    return [
      version >= conversionReviewVersion && 'EXISTS (SELECT 1 FROM stale_bi_reviews WHERE review=r.id)',
      version >= biWorkingDeletionVersion && 'EXISTS (SELECT 1 FROM stale_bi_working_reviews WHERE review=r.id)',
    ].filter(Boolean).join(' OR ') || '0';
  }

  staleConversionSources(passages: Snapshot['passages']) {
    const stale = this.db.prepare('SELECT 1 FROM stale_bi_reviews WHERE review=?');
    return new Set([...new Set(passages.map(({ sourceId }) => sourceId))].filter(sourceId => {
      const match = /^source-(extract-[a-f0-9]{64})-\d+$/.exec(sourceId);
      return match && stale.get(match[1]);
    }));
  }

  private verifyConversionDependency(dependency?: ConversionDependency) {
    if (dependency && (Array.isArray(dependency) ? dependency : [dependency]).some(({ source, revision }) =>
      (this.conversionRevision(source)?.revision ?? 0) !== revision)) {
      throw new Error('BI source changed; re-ingest before submitting');
    }
  }

  private version(readOnly: boolean) {
    const { user_version: version } = this.db.prepare('PRAGMA user_version').get() as { user_version: number };
    if (version > knowledgeSchemaVersion) throw new Error('知識資料庫版本比程式新。請使用新版程式或先回退資料。');
    if (version < 0 || (version === 0 && readOnly)) throw new Error('知識資料庫版本無效。');
    return version;
  }

  private transaction<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    const listener = this.editionListener;
    const changes = listener ? new Map<string, number | undefined>() : undefined;
    this.editionChanges = changes;
    let value: T;
    try {
      value = work();
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    } finally {
      this.editionChanges = undefined;
    }
    if (listener && changes) for (const [vault, previous] of changes) {
      try {
        const active = this.publication(vault);
        if (active && active.id !== previous) listener(vault, active.revision);
      } catch { console.error('OEP could not notify plugins of a knowledge edition activation'); }
    }
    return value;
  }

  private putBlob(hash: string, value: Uint8Array) {
    this.db.prepare('INSERT OR IGNORE INTO blobs VALUES (?, ?)').run(hash, value);
  }

  private blob(hash: string) {
    const row = this.db.prepare('SELECT bytes FROM blobs WHERE hash=?').get(hash) as { bytes: Uint8Array } | undefined;
    if (!row || sha256(row.bytes) !== hash) throw new Error('Knowledge blob checksum mismatch');
    return Buffer.from(row.bytes);
  }

  private publication(vault: string, revision?: string) {
    return (revision === undefined
      ? this.db.prepare(`SELECT p.* FROM vaults v JOIN publications p ON p.id=v.publication WHERE v.id=? AND ${this.activeFilter}`).get(vault)
      : this.db.prepare('SELECT * FROM publications WHERE vault=? AND revision=?').get(vault, revision)) as Publication | undefined;
  }

  snapshot(vault: string, revision?: string) {
    const publication = this.publication(vault, revision);
    return publication && this.readSnapshot(publication);
  }

  workflowCardReceipt(vault: string, operation: string) {
    const revision = workflowCardRevision(operation);
    const snapshot = this.snapshot(vault, revision);
    if (snapshot?.publication.publisher === workflowCardPublisher) return snapshot.cards.find(card => card.version === revision);
  }

  upsertWorkflowCard(input: WorkflowCardWrite, markLocal: (vault: string, revision: string) => void) {
    return this.transaction(() => {
      const receipt = this.workflowCardReceipt(input.vault.id, input.operation);
      if (receipt) {
        if (receipt.id !== input.id) throw new Error('Workflow knowledge operation is already used');
        return receipt;
      }
      const current = this.publication(input.vault.id);
      if (this.managedVault(input.vault.id)) throw new Error('This vault requires a reviewed publication');
      const { snapshot, revision, card, rawData } = workflowCardEdition(input, current && this.readSnapshot(current),
        current?.published_at ?? 0, Date.now());
      if (rawData) {
        const keep = this.db.prepare('INSERT OR IGNORE INTO workflow_source_blobs VALUES (?)');
        this.putBlob(rawData.hash, rawData.manifest);
        keep.run(rawData.hash);
        for (const { bytes, sha256 } of rawData.attachments) {
          this.putBlob(sha256, bytes);
          keep.run(sha256);
        }
      }
      markLocal(input.vault.id, revision);
      this.writeSnapshot(snapshot, Buffer.from(canonical(snapshot)), false);
      return card;
    });
  }

  private workflowSource(vault: string, id: string) {
    const snapshot = this.snapshot(vault);
    if (snapshot?.publication.publisher !== workflowCardPublisher) return;
    const source = snapshot.sources.find(source => source.id === id);
    if (source?.sha256 && source.ref === workflowSourceRef(vault, id)) return this.blob(source.sha256);
  }

  workflowCardSource(vault: string, id: string) {
    const manifest = this.workflowSource(vault, id);
    if (manifest) return workflowSourceArchive(manifest, hash => this.blob(hash));
  }

  workflowCardSourceDetails(vault: string, id: string): { text: string; metadata: Record<string, unknown> } | undefined {
    const manifest = this.workflowSource(vault, id);
    if (manifest) return JSON.parse(manifest.toString('utf8'));
  }

  private readSnapshot(publication: Publication) {
    return validateSnapshot(JSON.parse(this.blob(publication.manifest_hash).toString('utf8')));
  }

  private index(publication: number, hash: string, snapshot: Snapshot, live = false, previous?: number) {
    const insertPassage = this.db.prepare('INSERT INTO passages(publication, passage, source, locator, hash) VALUES (?, ?, ?, ?, ?)');
    const insertIndex = this.db.prepare('INSERT INTO passage_index(rowid,parts,specs,words,singles,publication) VALUES (?, ?, ?, ?, ?, ?)');
    const link = live ? this.db.prepare('INSERT INTO live_passage_terms VALUES (?,?)') : undefined;
    const reusable = previous === undefined ? undefined : new Map(this.db.prepare(`SELECT p.passage, p.hash, terms.indexed
      FROM passages p JOIN live_passage_terms terms ON terms.passage=p.id WHERE p.publication=?`).all(previous)
      .map(row => [String(row.passage), { hash: row.hash, indexed: Number(row.indexed) }]));
    for (const passage of snapshot.passages) {
      const bytes = Buffer.from(passage.text);
      this.putBlob(passage.sha256, bytes);
      const { lastInsertRowid } = insertPassage.run(publication, passage.id, passage.sourceId, passage.locator, passage.sha256);
      const prior = reusable?.get(passage.id);
      const indexed = prior?.hash === passage.sha256 ? prior.indexed : lastInsertRowid;
      if (indexed === lastInsertRowid) insertIndex.run(lastInsertRowid, ...indexedTerms(passage.text), publication);
      link?.run(lastInsertRowid, indexed);
    }
    this.db.prepare('UPDATE publications SET index_hash=? WHERE id=?').run(hash, publication);
  }

  private activate(vault: string, publication: number) {
    if (this.editionChanges && !this.editionChanges.has(vault)) this.editionChanges.set(vault, this.publication(vault)?.id);
    this.db.prepare('INSERT INTO vaults VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET publication=excluded.publication').run(vault, publication);
    this.db.prepare('DELETE FROM inactive_vaults WHERE vault=?').run(vault);
  }

  /** Active snapshot bindings used for plugin edition reads. Recheck the binding for every page. */
  activeEditionBindings(vault?: string) {
    const rows = this.db.prepare(`SELECT p.vault, p.revision, p.manifest_hash AS hash
      FROM vaults v JOIN publications p ON p.id=v.publication WHERE ${this.activeFilter}
      AND p.index_hash=p.manifest_hash ${vault === undefined ? 'ORDER BY v.id' : 'AND v.id=?'}`)
      .all(...(vault === undefined ? [] : [vault]));
    return rows as { vault: string; revision: string; hash: string }[];
  }

  /** Offline files and published marketplace/Git editions all share the portable format. */
  isOfflineEdition(vault: string, revision: string) {
    return Boolean(this.db.prepare(`SELECT 1 FROM publications p JOIN published_imports i ON i.publication=p.id
      WHERE p.vault=? AND p.revision=? AND substr(i.source,1,6)='oepkb:'`).get(vault, revision));
  }

  private managedVault(vault: string) {
    return this.db.prepare(`SELECT 1 FROM review_schema_heads WHERE vault=?
      UNION ALL SELECT 1 FROM reviews WHERE vault=? AND publication IS NOT NULL LIMIT 1`).get(vault, vault);
  }

  restoreRepositoryGeneration(vault: string, revision: string) {
    return this.transaction(() => {
      if (this.managedVault(vault)) {
        throw new Error('Use review rollback for a managed vault');
      }
      const generation = this.publication(vault, revision);
      if (!generation || generation.index_hash !== generation.manifest_hash || !this.readSnapshot(generation).repository) {
        throw new Error('Repository generation is missing or its index is unavailable');
      }
      this.activate(vault, generation.id);
    });
  }

  import(snapshot: Snapshot, input: Uint8Array, allowModel = false, source?: string) {
    return this.transaction(() => {
      if (snapshot.portableImport || /^(?:oepkb|share)\//.test(snapshot.vault.id) || this.managedVault(snapshot.vault.id)) {
        throw new Error('This vault requires a reviewed publication');
      }
      const result = this.writeSnapshot(snapshot, input, allowModel);
      if (source !== undefined) {
        this.db.prepare(`INSERT OR IGNORE INTO published_imports
          SELECT id, ? FROM publications WHERE vault=? AND revision=?`).run(source, result.vault, result.revision);
        if (!this.publication(result.vault)) {
          const prior = this.db.prepare('SELECT publication FROM vaults WHERE id=?').get(result.vault);
          const imported = this.publication(result.vault, result.revision);
          if (imported && prior?.publication === imported.id && imported.index_hash === imported.manifest_hash) {
            this.activate(result.vault, imported.id);
          }
        }
      }
      return result;
    });
  }

  publishedImports() {
    return this.db.prepare(`SELECT v.id, p.title, p.revision,
      CASE WHEN substr(i.source,1,12)='marketplace:' THEN 'Share Platform · ' || substr(i.source,78)
           WHEN substr(i.source,1,6)='oepkb:' THEN substr(i.source,7) ELSE i.source END AS source,
      p.index_hash IS p.manifest_hash AS modelEnabled
      FROM vaults v JOIN publications p ON p.id=v.publication JOIN published_imports i ON i.publication=p.id
      WHERE ${this.activeFilter} AND NOT EXISTS (SELECT 1 FROM review_schema_heads WHERE vault=v.id)
      ORDER BY p.title,v.id`).all();
  }

  shareImports(prefix: string) {
    return this.db.prepare(`SELECT v.id, p.revision, p.input_hash AS sha256, i.source, p.index_hash IS p.manifest_hash AS modelEnabled
      FROM vaults v JOIN publications p ON p.id=v.publication JOIN published_imports i ON i.publication=p.id
      WHERE ${this.activeFilter} AND substr(i.source,1,length(?))=? ORDER BY v.id`).all(prefix, prefix) as
      { id: string; revision: string; sha256: string; source: string; modelEnabled: number }[];
  }

  shareImportDigest(source: string) {
    const row = this.db.prepare('SELECT p.input_hash AS hash FROM published_imports i JOIN publications p ON p.id=i.publication WHERE i.source=?')
      .get(source);
    return typeof row?.hash === 'string' ? row.hash : undefined;
  }

  sourceImports() {
    return this.shareImports('kb-source:').map(({ id, source }) => ({
      vault: id, receipt: source.slice(source.indexOf(':', 'kb-source:'.length) + 1),
    }));
  }

  liveSourceEditions(includeInactive = false) {
    return this.db.prepare(`SELECT v.id AS vault, i.source, ${this.activeFilter} AS active
      FROM vaults v JOIN published_imports i ON i.publication=v.publication
      WHERE substr(i.source,1,length(?))=? AND (${this.activeFilter} OR ?)`)
      .all(liveSourcePrefix, liveSourcePrefix, Number(includeInactive)).map(({ vault, source, active }) => ({
        vault: String(vault), receipt: String(source).slice(String(source).indexOf(':', liveSourcePrefix.length) + 1), active: Boolean(active),
      }));
  }

  portableEdition(vault: string, revision: string, extraDomains: Parameters<typeof editionDomains>[1] = []) {
    const publication = this.publication(vault);
    if (!publication || publication.revision !== revision) throw new PortableError('knowledge-import-changed');
    const indexed = this.readSnapshot(publication);
    const portable = indexed.portableImport ? readPortable(this.blob(indexed.portableImport.fileHash)) : undefined;
    const snapshot = portable?.snapshot ?? indexed;
    const domains = editionDomains(snapshot, [...portable?.domains ?? [], ...extraDomains]);
    const stored = this.vaultClassification(vault)?.label ?? 'unclassified';
    const classification = stored === 'unclassified' && portable ? portable.manifest.vaultClassification : stored;
    const cited = new Set(snapshot.passages.map(({ sourceId }) => sourceId));
    const uploaded = this.db.prepare('SELECT 1 FROM review_uploads WHERE hash=?');
    const originalHashes = [...new Set(snapshot.sources.flatMap(({ id, sha256 }) => sha256 && cited.has(id) ? [sha256] : []))]
      .filter(hash => portable?.originals.has(hash) || Boolean(uploaded.get(hash)));
    return { snapshot, portable, domains, classification, originalHashes };
  }

  exportPortable(vault: string, revision: string, options: {
    includeOriginals?: boolean; domains?: Parameters<typeof editionDomains>[1];
    pluginVersion?: string; exportedAt?: string; secret?: (value: string) => boolean; benchmarkScore?: number; vaultIdentity?: string;
  }) {
    const { snapshot, portable, classification, originalHashes, domains } = this.portableEdition(vault, revision, options.domains);
    const originals = new Map<string, Buffer>();
    if (options.includeOriginals) {
      for (const hash of originalHashes) originals.set(hash, portable?.originals.get(hash) ?? this.blob(hash));
    }
    const projected = options.vaultIdentity ? { ...snapshot, vault: { ...snapshot.vault, id: options.vaultIdentity } } : snapshot;
    return writePortable(projected, { ...options, domains, classification, originals, introduction: this.introduction(vault),
      benchmarkScore: snapshot.biEdition?.benchmarkScore ?? portable?.benchmarkScore ?? options.benchmarkScore,
      pluginVersion: portable ? portable.manifest.pluginVersion ?? undefined : options.pluginVersion,
      benchmarks: portable?.benchmarks.core ?? this.benchmarkSets(vault), biBenchmarks: portable?.benchmarks.bi });
  }

  importPortable(bytes: Buffer, name: string, marketplace?: { binding: string; namespace: string; source: string; artifact: Buffer }) {
    return this.transaction(() => this.importPortableEdition(bytes, name, marketplace));
  }

  importSourceEdition(bytes: Buffer, sourceId: string, receipt: string, relocated = false) {
    return this.transaction(() => {
      const result = this.importPortableEdition(bytes, receipt, undefined, undefined, sourceId);
      if (relocated) {
        this.db.prepare('UPDATE published_imports SET source=? WHERE publication=?')
          .run('kb-source:' + sourceId + ':' + receipt, this.publication(result.id, result.revision)!.id);
      }
      return result;
    });
  }

  importLiveSourceEdition(bytes: Buffer, sourceId: string, receipt: string, restore = false) {
    return this.transaction(() => {
      const prefix = liveSourcePrefix + sourceId + ':';
      if (!restore && this.db.prepare(`SELECT 1 FROM inactive_vaults i JOIN vaults v ON v.id=i.vault
        JOIN published_imports p ON p.publication=v.publication WHERE substr(p.source,1,length(?))=?`).get(prefix, prefix)) {
        throw new PortableError('knowledge-import-changed');
      }
      const result = this.importPortableEdition(bytes, receipt, undefined, undefined, sourceId, true);
      const active = this.publication(result.id, result.revision)!.id;
      this.db.prepare('UPDATE published_imports SET source=? WHERE publication=?').run(prefix + receipt, active);
      this.pruneLiveSourceHistory(result.id, active, result.previous);
      return { id: result.id, revision: result.revision, changed: result.changed };
    });
  }

  trimLiveSourceHistory(vault: string) {
    // A caught-up subscription may still have an unbounded cache from an earlier client.
    const active = this.publication(vault);
    if (active && this.livePublication(active.id) && this.db.prepare('SELECT 1 FROM publications WHERE vault=? LIMIT 1 OFFSET 3').get(vault)) {
      this.transaction(() => this.pruneLiveSourceHistory(vault, active.id));
    }
  }

  private pruneLiveSourceHistory(vault: string, active: number, previous?: number) {
    // Keep the immediately displaced edition and the newest other verified import.
    const expired = this.db.prepare(`SELECT id,manifest_hash,input_hash FROM publications WHERE vault=? AND id<>?
      ORDER BY (id=?) DESC, id DESC LIMIT -1 OFFSET 2`).all(vault, active, previous ?? active);
    if (!expired.length) return;
    const hashes = new Set<string>();
    const passages = this.db.prepare('SELECT hash FROM passages WHERE publication=?');
    const reanchor = this.db.prepare(`SELECT t.indexed, min(t.passage) AS replacement FROM live_passage_terms t
      JOIN passages old ON old.id=t.indexed WHERE old.publication=? GROUP BY t.indexed`);
    for (const { id, manifest_hash, input_hash } of expired) {
      hashes.add(String(manifest_hash));
      hashes.add(String(input_hash));
      for (const { hash } of passages.all(id)) hashes.add(String(hash));
      this.db.prepare('DELETE FROM live_passage_terms WHERE passage IN (SELECT id FROM passages WHERE publication=?)').run(id);
      for (const { indexed, replacement } of reanchor.all(id)) {
        this.db.prepare(`INSERT INTO passage_index(rowid,parts,specs,words,singles,publication)
          SELECT p.id,i.parts,i.specs,i.words,i.singles,p.publication FROM passage_index i CROSS JOIN passages p
          WHERE i.rowid=? AND p.id=?`).run(indexed, replacement);
        this.db.prepare('UPDATE live_passage_terms SET indexed=? WHERE indexed=?').run(replacement, indexed);
      }
      this.db.prepare('DELETE FROM passage_index WHERE rowid IN (SELECT id FROM passages WHERE publication=?)').run(id);
      this.db.prepare('DELETE FROM passages WHERE publication=?').run(id);
      this.db.prepare('DELETE FROM published_imports WHERE publication=?').run(id);
      this.db.prepare('DELETE FROM bi_publication_ownership WHERE publication_id=?').run(id);
      this.db.prepare('DELETE FROM publications WHERE id=?').run(id);
    }
    const remove = this.db.prepare(`DELETE FROM blobs WHERE hash=?
      AND NOT EXISTS (SELECT 1 FROM publications WHERE manifest_hash=blobs.hash)
      AND NOT EXISTS (SELECT 1 FROM publications WHERE input_hash=blobs.hash)
      AND NOT EXISTS (SELECT 1 FROM passages WHERE hash=blobs.hash)
      AND NOT EXISTS (SELECT 1 FROM review_uploads WHERE hash=blobs.hash)
      AND NOT EXISTS (SELECT 1 FROM workflow_source_blobs WHERE hash=blobs.hash)`);
    for (const hash of hashes) remove.run(hash);
  }

  /**
   * Imports a verified Git edition, records its receipt, and activates it in one transaction.
   * The live sequence orders activation; an older or replayed sequence is rejected.
   */
  importGitEdition(bytes: Buffer, name: string, receipt: GitReceipt) {
    if (!this.hasGitEditions) throw new Error('Knowledge database is read-only');
    const policy = windowPolicy(receipt.policy);
    return this.transaction(() => {
      const high = this.db.prepare('SELECT max(sequence) AS sequence FROM git_editions WHERE subscription=?').get(receipt.subscription);
      const known = this.db.prepare(`SELECT g.commit_oid AS commitOid FROM git_editions g
        WHERE g.subscription=? AND g.sequence=?`).get(receipt.subscription, receipt.sequence);
      if (known) {
        if (known.commitOid !== receipt.commit || Number(high?.sequence) !== receipt.sequence) throw new PortableError('knowledge-import-changed');
        return { ...this.importPortableEdition(bytes, name, undefined, receipt.subscription), sequence: receipt.sequence };
      }
      if (typeof high?.sequence === 'number' && receipt.sequence <= high.sequence) throw new PortableError('knowledge-import-changed');
      const result = this.importPortableEdition(bytes, name, undefined, receipt.subscription);
      const publication = this.publication(result.id, result.revision);
      if (!publication || publication.index_hash !== publication.manifest_hash) throw new Error('Publication index is unavailable');
      this.db.prepare('INSERT INTO git_editions VALUES (?,?,?,?,?,?,?,?)').run(publication.id, receipt.subscription, receipt.sequence,
        receipt.commit, receipt.tag, receipt.manifestSha256, receipt.publishedAt, canonical(policy));
      return { ...result, changed: true, sequence: receipt.sequence };
    });
  }

  /** Verified Git receipts for one subscription, newest first. */
  gitEditions(subscription: string) {
    if (!this.hasGitEditions) return [];
    return this.db.prepare(`SELECT p.vault, p.revision, g.sequence, g.commit_oid AS commitOid, g.published_at AS publishedAt,
      g.policy, p.index_hash IS p.manifest_hash AS modelEnabled,
      v.publication IS NOT NULL AND NOT EXISTS (SELECT 1 FROM inactive_vaults i WHERE i.vault=p.vault) AS active
      FROM git_editions g JOIN publications p ON p.id=g.publication LEFT JOIN vaults v ON v.id=p.vault AND v.publication=p.id
      WHERE g.subscription=? ORDER BY g.sequence DESC`).all(subscription).map(row => ({
      vault: String(row.vault), revision: String(row.revision), sequence: Number(row.sequence), commit: String(row.commitOid),
      publishedAt: String(row.publishedAt), policy: windowPolicy(JSON.parse(String(row.policy))),
      modelEnabled: Boolean(row.modelEnabled), active: Boolean(row.active) }));
  }

  /** Stops reads of a subscribed vault, e.g. when its offline lease expires. A later verified check reactivates it. */
  suspendGitVault(vault: string) {
    return this.transaction(() => {
      if (!this.hasGitEditions || !this.db.prepare(`SELECT 1 FROM git_editions g JOIN publications p ON p.id=g.publication
        WHERE p.vault=? LIMIT 1`).get(vault)) return false;
      return this.db.prepare('INSERT OR IGNORE INTO inactive_vaults VALUES (?)').run(vault).changes > 0;
    });
  }

  private windowPolicyFor(publication: Publication) {
    if (!this.hasGitEditions) return;
    const row = this.db.prepare('SELECT policy FROM git_editions WHERE publication=?').get(publication.id);
    return row ? windowPolicy(JSON.parse(String(row.policy))) : undefined;
  }

  /** Snapshot as assistants may see it: Git subscriptions are limited to their dated query window. */
  assistantSnapshot(vault: string, revision: string, asOf = new Date()) {
    const publication = this.publication(vault, revision);
    if (!publication) return;
    const snapshot = this.readSnapshot(publication);
    const policy = this.windowPolicyFor(publication);
    return policy ? windowSnapshot(snapshot, policy, asOf) : snapshot;
  }

  private importPortableEdition(bytes: Buffer, name: string, marketplace?: { binding: string; namespace: string; source: string; artifact: Buffer },
    gitSubscription?: string, sourceId?: string, live = false) {
    const { manifest, snapshot, editionHash, domains, benchmarks, introduction, benchmarkScore } = readPortable(bytes);
    const scope = marketplace ? ['marketplace', marketplace.binding, marketplace.namespace] : gitSubscription ? ['git', gitSubscription] :
      sourceId ? [live ? 'kb-live' : 'kb-source', sourceId] : ['file'];
    const id = 'oepkb/' + sha256(canonical([...scope, snapshot.vault.id]));
    const prefix = marketplace ? 'marketplace:' + marketplace.binding + ':' : gitSubscription ? 'git:' + gitSubscription + ':' :
      sourceId ? (live ? liveSourcePrefix : 'kb-source:') + sourceId + ':' : 'oepkb:';
    const source = marketplace?.source ?? prefix + name;
    const fileHash = sha256(bytes);
    const revision = snapshot.publication.revision;
    {
      const foreign = this.db.prepare(`SELECT 1 FROM publications p LEFT JOIN published_imports i ON p.id=i.publication
        WHERE p.vault=? AND (i.source IS NULL OR substr(i.source,1,length(?))<>?) LIMIT 1`).get(id, prefix, prefix);
      if (foreign || this.managedVault(id)) throw new PortableError('knowledge-import-changed');
      const current = this.publication(id);
      const last = current ?? this.db.prepare('SELECT p.* FROM vaults v JOIN publications p ON p.id=v.publication WHERE v.id=?')
        .get(id) as Publication | undefined;
      const known = this.publication(id, revision);
      if (known) {
        const recorded = this.readSnapshot(known).portableImport;
        if (recorded?.editionHash !== editionHash || marketplace && known.input_hash !== sha256(marketplace.artifact)) {
          throw new PortableError('knowledge-import-changed');
        }
        if (!live && !current && last?.id === known.id && known.index_hash === known.manifest_hash) this.activate(id, known.id);
      } else {
        const indexed: Snapshot = { ...snapshot, vault: { ...snapshot.vault, id },
          biEdition: { ...(manifest.pluginVersion && { pluginVersion: manifest.pluginVersion }), domains, biBenchmarks: benchmarks.bi,
            ...(benchmarkScore !== undefined && { benchmarkScore }) },
          portableImport: { fileHash, editionHash } };
        this.putBlob(fileHash, bytes);
        this.writeSnapshot(indexed, marketplace?.artifact ?? bytes, false, undefined, undefined, false, live);
        const stored = this.publication(id, revision)!;
        this.db.prepare('INSERT INTO published_imports VALUES (?,?)').run(stored.id, source);
        // Ordered Git sources activate after verification, independent of the author clock.
        const newer = !gitSubscription && !live && (!last || stored.published_at > last.published_at ||
          stored.published_at === last.published_at && compareRevision(revision, last.revision) > 0);
        if (newer) {
          this.activate(id, stored.id);
        }
      }
      if (manifest.classification === 'confidential') this.markConfidential(id);
      if (gitSubscription || live) {
        const stored = this.publication(id, revision);
        if (stored && stored.index_hash === stored.manifest_hash) this.activate(id, stored.id);
      }
      const active = this.publication(id);
      if (sourceId && active?.revision !== revision) throw new PortableError('knowledge-import-changed');
      if (introduction && active?.revision === revision) this.writeIntroduction(id, introduction, false);
      return { id, revision, changed: active?.id !== current?.id, ...(live && { previous: last?.id }) };
    }
  }

  private markConfidential(vault: string) {
    this.db.prepare("INSERT OR IGNORE INTO vault_classifications VALUES (?,'confidential',?)").run(vault, Date.now());
  }

  importShare(snapshot: Snapshot, input: Uint8Array, prefix: string, source: string) {
    return this.transaction(() => {
      const { vault, publication } = snapshot;
      const foreign = this.db.prepare(`SELECT 1 FROM publications p LEFT JOIN published_imports i ON i.publication=p.id
        WHERE p.vault=? AND (i.source IS NULL OR substr(i.source,1,length(?)) <> ?) LIMIT 1`).get(vault.id, prefix, prefix);
      if (foreign || this.managedVault(vault.id)) throw new Error('Conflicting published vault');
      const existing = this.publication(vault.id, publication.revision);
      if (existing && existing.input_hash !== sha256(input)) throw new Error('Conflicting published bytes');
      const result = this.writeSnapshot(snapshot, input, false);
      const imported = this.publication(vault.id, publication.revision);
      if (!imported || imported.index_hash !== imported.manifest_hash) throw new Error('Publication index is unavailable');
      this.db.prepare('INSERT OR IGNORE INTO published_imports VALUES (?,?)').run(imported.id, source);
      this.markConfidential(vault.id);
      this.activate(vault.id, imported.id);
      return result;
    });
  }

  private marketplacePublication(id: number) {
    return Boolean(this.db.prepare("SELECT 1 FROM published_imports WHERE publication=? AND substr(source,1,12)='marketplace:'").get(id));
  }

  private livePublication(id: number) {
    return this.hasLiveIndex && Boolean(this.db.prepare("SELECT 1 FROM published_imports WHERE publication=? AND substr(source,1,8)='kb-live:'").get(id));
  }

  private indexedMatches(publication: Publication, order: 'browse' | 'retrieve') {
    const live = this.livePublication(publication.id);
    const join = live ? 'JOIN live_passage_terms t ON t.indexed=passage_index.rowid CROSS JOIN passages p ON p.id=t.passage' :
      'CROSS JOIN passages p ON p.id=passage_index.rowid';
    return this.db.prepare(`SELECT p.passage, p.source, p.locator, p.hash, bm25(passage_index, 12, 8, 3, 1) AS score
      FROM passage_index ${join} WHERE passage_index MATCH ? AND p.publication=?
      ${!live && order === 'retrieve' ? 'AND passage_index.publication=p.publication' : ''}
      ${order === 'browse' ? 'ORDER BY score, p.passage LIMIT 25' : 'ORDER BY p.passage'}`);
  }

  removePublishedImport(vault: string, revision: string) {
    return this.transaction(() => {
      const publication = this.publication(vault);
      if (!publication || publication.revision !== revision || this.managedVault(vault) ||
          !this.db.prepare('SELECT 1 FROM published_imports WHERE publication=?').get(publication.id)) return false;
      this.db.prepare('INSERT INTO inactive_vaults VALUES (?)').run(vault);
      return true;
    });
  }

  private writeSnapshot(snapshot: Snapshot, input: Uint8Array, allowModel: boolean, reviewID?: string, midCommit?: () => void, activate = true, live = false) {
    validateSnapshot(snapshot);
    const bytes = Buffer.from(canonical(snapshot));
    const hash = sha256(bytes);
    const inputHash = sha256(input);
    const { vault, publication, schema } = snapshot;
    const current = this.publication(vault.id);
    const registered = this.db.prepare('SELECT p.kind FROM vaults v JOIN publications p ON p.id=v.publication WHERE v.id=?').get(vault.id);
    if (registered && registered.kind !== vault.kind) throw new Error('Published vault kind cannot change');
    let activateRepository = false;
    if (snapshot.repository) {
      const previous = current && this.readSnapshot(current).repository;
      const order = previous ? compareRepositoryPublications(snapshot.repository, previous) : 1;
      if (order === 0 && current?.revision !== publication.revision && !(reviewID && snapshot.repository.tag === 'working-copy')) {
        throw new Error('Repository publication conflicts with the active generation');
      }
      activateRepository = order >= 0;
    }
    const known = this.publication(vault.id, publication.revision);
    if (known) {
      if (known.manifest_hash !== hash || (snapshot.repository && known.input_hash !== inputHash)) {
        throw new Error('Published revision already exists with different content');
      }
      if (allowModel && !known.allow_model) this.db.prepare('UPDATE publications SET allow_model=1 WHERE id=?').run(known.id);
      if (activateRepository && known.id !== current?.id && known.index_hash === known.manifest_hash) this.activate(vault.id, known.id);
      return { state: 'existing', ...manifest(snapshot, known.input_hash) } as const;
    }
    const publishedAt = Date.parse(publication.publishedAt);
    this.putBlob(hash, bytes);
    this.putBlob(inputHash, input);
    const { lastInsertRowid } = this.db.prepare(`
      INSERT INTO publications(vault,revision,title,kind,published_at,schema_id,schema_version,manifest_hash,input_hash,allow_model)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(vault.id, publication.revision, vault.title, vault.kind, publishedAt, schema.id, schema.version, hash, inputHash, Number(allowModel));
    const id = Number(lastInsertRowid);
    if (this.ownsBi && vault.kind === 'bi') this.db.prepare("INSERT INTO bi_publication_ownership VALUES (?,'bi',?)")
      .run(id, reviewID ?? null);
    this.index(id, hash, snapshot, live, live ? current?.id : undefined);
    const revisionOrder = current ? compareRevision(publication.revision, current.revision) : 0;
    const newer = current && (publishedAt > current.published_at ||
      publishedAt === current.published_at && revisionOrder > 0);
    midCommit?.();
    if (activate && (reviewID || (snapshot.repository ? activateRepository : !current || newer))) {
      this.activate(vault.id, id);
      if (packageClassification('unclassified', editionDomains(snapshot)) === 'confidential') this.markConfidential(vault.id);
    }
    return { state: 'imported', ...manifest(snapshot, inputHash) } as const;
  }

  installReviewSchema(vault: string, id: unknown, version: unknown, fields: unknown, domains?: unknown, template?: BiSchemaTemplate) {
    if (/^(?:oepkb|share)\//.test(vault)) throw new Error('Imported knowledge is read-only');
    key(vault);
    const benchmarksMigration = `
  CREATE TABLE IF NOT EXISTS benchmark_sets (
    vault TEXT NOT NULL, name TEXT NOT NULL, questions TEXT NOT NULL, PRIMARY KEY(vault, name)
  ) STRICT;
`;

    const schema = reviewSchema(id, version, fields, domains, template);
    return this.transaction(() => {
      const body = canonical(schema);
      const previous = this.db.prepare('SELECT body FROM review_schemas WHERE vault=? AND version=?').get(vault, schema.version);
      if (previous) {
        const head = this.db.prepare('SELECT version FROM review_schema_heads WHERE vault=?').get(vault);
        if (previous.body !== body || (!template && head?.version !== schema.version)) throw new Error('Schema version already exists');
      } else this.db.prepare('INSERT INTO review_schemas VALUES (?, ?, ?)').run(vault, schema.version, body);
      this.db.prepare(`INSERT INTO review_schema_heads VALUES (?, ?)
        ON CONFLICT(vault) DO UPDATE SET version=excluded.version`).run(vault, schema.version);
      return schema;
    });
  }

  private reviewSchema(vault: string, base?: Snapshot): Snapshot['schema'] {
    const row = this.db.prepare(`SELECT s.body FROM review_schema_heads h
      JOIN review_schemas s USING (vault, version) WHERE h.vault=?`).get(vault);
    if (row) return JSON.parse(String(row.body));
    if (base?.vault.kind === 'bi') {
      if (Array.isArray(base.schema.document.fields)) {
        return reviewSchema('local-bi', 'derived', base.schema.document.fields, base.schema.document.domains, biTemplate(base.schema));
      }
      const fields = [...new Set(base.cards.flatMap((card) => Object.keys(card.fields)))].sort();
      return reviewSchema('local-bi', 'derived', fields, base.schema.document.domains);
    }
    throw new Error('Install a review schema first');
  }

  uploadReviewSource(hash: string, bytes: Uint8Array) {
    if (bytes.length > sourceUploadLimit || sha256(bytes) !== hash) throw new Error('Invalid source checksum or size');
    string(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes), 'source', sourceUploadLimit);
    return this.transaction(() => {
      this.putBlob(hash, bytes);
      this.db.prepare('INSERT OR IGNORE INTO review_uploads VALUES (?)').run(hash);
      return { sha256: hash };
    });
  }

  reviewSource(hash: string) {
    if (typeof hash !== 'string' || !digestPattern.test(hash) ||
        !this.db.prepare('SELECT 1 FROM review_uploads WHERE hash=?').get(hash)) throw new Error('Unknown uploaded source');
    return this.blob(hash).toString('utf8');
  }

  reviewBase(vault: string) {
    const base = this.snapshot(key(vault));
    const benchmarksMigration = `
  CREATE TABLE IF NOT EXISTS benchmark_sets (
    vault TEXT NOT NULL, name TEXT NOT NULL, questions TEXT NOT NULL, PRIMARY KEY(vault, name)
  ) STRICT;
`;

const schema = this.reviewSchema(vault, base);
    return { vault: base?.vault, parent: base?.publication.revision ?? null, schema, cards: base?.cards ?? [],
      allowModel: this.publication(vault)?.allow_model === 1 };
  }

  reviewTargets() {
    const titled = new Map(this.db.prepare(`
      SELECT p.vault, p.title FROM vaults v JOIN publications p ON p.id=v.publication
      WHERE ${this.activeFilter} AND p.kind='bi' ORDER BY p.title, p.vault
    `).all().map(({ vault, title }) => [String(vault), String(title)]));
    const heads = this.db.prepare(`SELECT h.vault FROM review_schema_heads h
      WHERE NOT EXISTS (SELECT 1 FROM vaults v WHERE v.id=h.vault) ORDER BY h.vault`).all();
    const targets = new Set([...titled.keys(), ...heads.map(({ vault }) => String(vault))]);
    return [...targets].flatMap((id) => {
      try {
        const base = this.reviewBase(id);
        return [{ vault: id, title: titled.get(id) ?? id, schema: base.schema }];
      } catch { return []; }
    });
  }

  reviewReceipt(id: string, includeSourceDomains = false):
    { parent: string | null; status: string; publication: string | null; sourceDomains?: string[] } | undefined {
    const columns = includeSourceDomains ? ", CASE WHEN json_type(draft,'$.domainOverrides')='object' THEN draft END AS sourceDraft" : '';
    const row = this.db.prepare(`SELECT parent,status,publication${columns} FROM reviews WHERE id=?`).get(key(id));
    if (!row) return;
    const { sourceDraft, ...receipt } = row as { parent: string | null; status: string; publication: string | null; sourceDraft?: string | null };
    if (!sourceDraft) return receipt;
    const draft = JSON.parse(sourceDraft) as ReviewDraft;
    const evidence = 'repositorySnapshot' in draft ? draft.repositorySnapshot.passages : draft.evidence;
    const prefix = 'source-' + id + '-';
    const domains = new Set<string>();
    for (const { sourceId, cardId } of evidence) {
      const assignment = cardId && draft.domainOverrides?.[cardId];
      if (assignment && sourceId.startsWith(prefix)) domains.add(assignment.id);
    }
    return { ...receipt, sourceDomains: [...domains] };
  }

  private reviewSnapshot(input: ReviewDraft, revision: string, parent?: string, use: ReviewSchemaUse = 'current') {
    const snapshot = this.materializeReview(input, revision, parent, use);
    if (!input.domainOverrides) return snapshot;
    const overrides = input.domainOverrides;
    const ids = new Set(snapshot.cards.map(({ id }) => id));
    if (snapshot.vault.kind !== 'bi' || Object.keys(overrides).some(id => !ids.has(id))) throw new Error('Invalid review domain changes');
    return validateSnapshot({ ...snapshot, cards: snapshot.cards.map(card => Object.hasOwn(overrides, card.id)
      ? { ...card, domainAssignment: overrides[card.id] } : card) });
  }

  private reviewDraftSchema(input: Candidate | ChangeSet, base: Snapshot | undefined, use: ReviewSchemaUse) {
    const current = this.reviewSchema(input.vault.id, base);
    if (current.sha256 === input.schema) return current;
    if (use !== 'current' && input.vault.kind === 'bi') {
      const saved = this.db.prepare(`SELECT s.body, EXISTS (
        SELECT 1 FROM review_schemas newer WHERE newer.vault=s.vault AND newer.rowid>s.rowid
        AND (json_extract(newer.body,'$.id')=json_extract(s.body,'$.id')
          OR json_type(newer.body,'$.document.template') IS NULL)
        ) AS superseded FROM review_schemas s WHERE s.vault=? AND json_extract(s.body,'$.sha256')=?`)
        .get(input.vault.id, input.schema);
      if (saved) {
        const schema = JSON.parse(String(saved.body)) as Snapshot['schema'];
        // Different imported card types have independent templates. A replacement for
        // this type or a vault-wide schema change still requires a fresh decision.
        if (use === 'historical' || (!saved.superseded && schema.id !== current.id && biTemplate(schema) && biTemplate(current))) {
          return schema;
        }
      }
    }
    throw new Error('Candidate schema is stale');
  }

  private materializeReview(input: ReviewDraft, revision: string, parent: string | undefined, use: ReviewSchemaUse) {
    if ('repositorySnapshot' in input) {
      if (input.parent !== (parent ?? null)) throw new Error('Published base has changed');
      return validateSnapshot({ ...input.repositorySnapshot, vault: input.vault,
        publication: { revision, publishedAt: new Date().toISOString(), publisher: 'local-owner', ...(parent && { parent }) } });
    }
    const base = parent && 'parent' in input ? this.snapshot(input.vault.id, parent) : undefined;
    const benchmarksMigration = `
  CREATE TABLE IF NOT EXISTS benchmark_sets (
    vault TEXT NOT NULL, name TEXT NOT NULL, questions TEXT NOT NULL, PRIMARY KEY(vault, name)
  ) STRICT;
`;

    const schema = this.reviewDraftSchema(input, base, use);
    return 'parent' in input
      ? materializeChange(input, base, schema, revision, (hash) => this.reviewSource(hash))
      : materialize(input, schema, revision, parent);
  }

  private stageCandidate(id: string, input: ReviewDraft, provenance: BiProvenance, repository = false) {
    if (('repositorySnapshot' in input) !== repository) throw new Error('Repository drafts require the local repository reader');
    const original = canonical(input);
    const existing = this.db.prepare('SELECT original FROM reviews WHERE id=?').get(key(id));
    if (existing) {
      if (existing.original !== original) throw new Error('Review key already exists with different input');
      if (this.ownsBi && (provenance.origin === 'telegram' || provenance.runId)) {
        const recorded = this.db.prepare('SELECT origin,source_key,run_id,delivery_destination FROM review_provenance WHERE review_id=?').get(id);
        const expected = reviewProvenanceRow(id, provenance);
        if (recorded?.origin !== expected[2] || recorded?.source_key !== expected[3] ||
            recorded?.run_id !== expected[4] || recorded?.delivery_destination !== expected[5]) {
          throw new Error('Review key belongs to another source');
        }
      }
      return;
    }
    const vault = key(input.vault.id);
    if (/^(?:oepkb|share)\//.test(vault)) throw new Error('Imported knowledge is read-only');
    const parent = this.publication(vault);
    if (parent && parent.kind !== input.vault.kind) throw new Error('Vault kind cannot change');
    this.reviewSnapshot(input, 'review-' + sha256(id), parent?.revision);
    this.db.prepare('INSERT INTO reviews(id,vault,parent,original,draft) VALUES (?,?,?,?,?)')
      .run(id, vault, parent?.revision ?? null, original, original);
    if (this.ownsBi && input.vault.kind === 'bi') this.db.prepare('INSERT INTO review_provenance VALUES (?,?,?,?,?,?)')
      .run(...reviewProvenanceRow(id, provenance));
  }

  stage(id: string, input: Candidate | ChangeSet, provenance: BiProvenance = { origin: 'owner' }, dependency?: ConversionDependency) {
    return this.transaction(() => {
      this.verifyConversionDependency(dependency);
      return this.stageCandidate(id, input, provenance);
    });
  }

  stageRepository(id: string, input: RepositoryReview, provenance: BiProvenance, dependency?: ConversionDependency) {
    if (input.vault.kind !== 'bi' || input.repositorySnapshot.vault.kind !== 'bi' || !input.repositorySnapshot.repository) {
      throw new Error('Expected a BI repository publication');
    }
    return this.stageBiWorkingSnapshot(id, input, provenance, dependency);
  }

  stageBiWorkingSnapshot(id: string, input: RepositoryReview, provenance: BiProvenance, dependency?: ConversionDependency) {
    if (input.vault.kind !== 'bi' || input.repositorySnapshot.vault.kind !== 'bi') throw new Error('Expected a BI working draft');
    return this.transaction(() => {
      this.verifyConversionDependency(dependency);
      if (this.staleConversionSources(input.repositorySnapshot.passages).size) throw new Error('The BI draft contains stale source evidence');
      return this.stageCandidate(id, input, provenance, true);
    });
  }

  biWorkingDeletions(vault: string) {
    const rows = this.db.prepare('SELECT rowid,kind,item AS id,fingerprint FROM bi_working_deletions WHERE vault=? ORDER BY rowid').all(vault);
    return { revision: Number(rows.at(-1)?.rowid ?? 0), items: rows as unknown as Omit<BiWorkingDeletion, 'name'>[] };
  }

  biWorkingReviewStale(id: string) {
    return Boolean(this.db.prepare('SELECT 1 FROM stale_bi_working_reviews WHERE review=?').get(id));
  }

  deleteBiWorking(vault: string, revision: number, items: BiWorkingDeletion[], invalidate: boolean) {
    return this.transaction(() => {
      if (this.biWorkingDeletions(vault).revision !== revision) throw new Error('BI working draft changed');
      const insert = this.db.prepare('INSERT INTO bi_working_deletions VALUES (?,?,?,?,?,?,?,?)');
      const batch = randomUUID();
      const at = new Date().toISOString();
      for (const { kind, id, name, fingerprint } of items) insert.run(vault, kind, id, name, 'local-owner', at, batch, fingerprint ?? '');
      if (invalidate) this.db.prepare(`INSERT OR IGNORE INTO stale_bi_working_reviews
        SELECT id FROM reviews WHERE vault=? AND publication IS NULL AND status IN ('pending','approved')`).run(vault);
      return this.biWorkingDeletions(vault).revision;
    });
  }

  enqueueBi(id: string, input: Candidate, origin: BiProvenance['origin'] = 'owner', workId?: string) {
    if (input.vault.kind !== 'bi') throw new Error('Expected a BI candidate');
    const payload = canonical(input);
    this.transaction(() => {
      const existing = this.db.prepare('SELECT payload FROM ingest_jobs WHERE id=?').get(key(id));
      if (!existing) materialize(input, this.reviewSchema(key(input.vault.id)), 'review-' + sha256(id));
      const insert = this.db.prepare('INSERT OR IGNORE INTO ingest_jobs(id,payload) VALUES (?,?)').run(id, payload);
      if (insert.changes && this.ownsBi) this.db.prepare("INSERT INTO bi_job_ownership VALUES (?,'bi',?,?)").run(id, workId ?? null, origin);
      if (this.db.prepare('SELECT payload FROM ingest_jobs WHERE id=?').get(id)?.payload !== payload) {
        throw new Error('Job key already exists with different input');
      }
    });
  }

  claimBi(id: string) {
    const lease = randomUUID();
    const now = Date.now();
    const claimed = this.db.prepare(`UPDATE ingest_jobs SET lease=?, expires=?
      WHERE id=? AND completed=0 AND expires<=?`).run(lease, now + 30_000, key(id), now);
    return claimed.changes ? lease : undefined;
  }

  completeBi(id: string, lease: string, source?: BiProvenance) {
    return this.transaction(() => {
      const row = this.db.prepare(`SELECT payload FROM ingest_jobs
        WHERE id=? AND lease=? AND completed=0 AND expires>?`).get(key(id), lease, Date.now());
      if (!row) throw new Error('Job lease is no longer active');
      const saved = this.ownsBi ? this.db.prepare('SELECT origin FROM bi_job_ownership WHERE job_id=?').get(id)?.origin : 'legacy';
      if (typeof saved !== 'string') throw new Error('BI job ownership is missing');
      const delegated = saved === 'owner' && source?.origin === 'owner' && source.runId &&
        source.sourceKey === id && id === 'delegation-' + source.runId;
      const provenance = saved === 'telegram' ? source ?? recoverBiTelegramSource(this.path, id) :
        delegated ? source : { origin: saved as BiProvenance['origin'] };
      if (!provenance || (saved === 'telegram' && (provenance.origin !== 'telegram' || provenance.sourceKey !== id))) {
        throw new Error('BI job source is unavailable');
      }
      this.stageCandidate(id, JSON.parse(String(row.payload)), provenance);
      this.db.prepare('INSERT INTO ingest_effects VALUES (?,?)').run(id, id);
      this.db.prepare('UPDATE ingest_jobs SET completed=1, lease=NULL, expires=0 WHERE id=?').run(id);
    });
  }

  runBi(id: string, source?: BiProvenance) {
    const lease = this.claimBi(id);
    if (lease) this.completeBi(id, lease, source);
  }

  biCompleted(id: string) {
    return this.db.prepare('SELECT completed FROM ingest_jobs WHERE id=?').get(key(id))?.completed === 1;
  }

  pendingBi(now = Date.now()) {
    return this.db.prepare(`SELECT j.id, j.expires, o.work_id AS workId FROM ingest_jobs j
      LEFT JOIN bi_job_ownership o ON o.job_id=j.id WHERE j.completed=0 AND j.expires<=? ORDER BY j.id`).all(now);
  }

  canRunBi(id: string, now = Date.now()) {
    return !this.db.prepare('SELECT 1 FROM ingest_jobs WHERE id=? AND completed=0 AND expires>?').get(key(id), now);
  }

  hasReview(id: string, vault: string, provenance?: BiProvenance) {
    if (!this.db.prepare('SELECT 1 FROM reviews WHERE id=? AND vault=?').get(key(id), key(vault))) return false;
    if (this.ownsBi && provenance?.origin === 'telegram') {
      const existing = this.db.prepare('SELECT source_key,delivery_destination FROM review_provenance WHERE review_id=?').get(id);
      const expected = reviewProvenanceRow(id, provenance);
      return existing?.source_key === expected[3] && existing?.delivery_destination === expected[5];
    }
    if (this.ownsBi && provenance?.sourceKey) {
      const owner = this.db.prepare('SELECT origin,source_key,run_id FROM review_provenance WHERE review_id=?').get(id);
      return owner?.origin === provenance.origin && owner.source_key === provenance.sourceKey && owner.run_id === (provenance.runId ?? null);
    }
    return true;
  }

  biStatus() {
    return this.db.prepare(`SELECT j.id,j.expires,j.completed,r.status AS review_status
      FROM ingest_jobs j LEFT JOIN ingest_effects e ON e.job=j.id
      LEFT JOIN reviews r ON r.id=e.review ORDER BY j.id`).all();
  }

  reconcileBi() {
    const due = this.db.prepare('SELECT id FROM ingest_jobs WHERE completed=0 AND expires<=? ORDER BY id').all(Date.now());
    for (const row of due) {
      try { this.runBi(String(row.id)); }
      catch { /* Retain the job and lease for inspection and retry. */ }
    }
  }

  reviews() {
    const provenance = this.ownsBi ? `LEFT JOIN review_provenance AS owner ON owner.review_id=r.id` : '';
    const source = this.ownsBi ? `,owner.agent_id AS agentId,owner.origin AS origin,
      CASE WHEN owner.origin='telegram' OR owner.run_id IS NOT NULL THEN 'BI 資料處理' END AS agentSource` : '';
    const stale = this.staleReviewQuery();
    return this.db.prepare(`SELECT r.id,r.vault,r.parent,r.edit,r.status,r.publication,r.draft,${stale} AS staleSource,
      ${reviewVersion} AS publicationVersion, r.parent IS NOT p.revision AS staleBase,
      p.revision=r.publication AND i.vault IS NULL AS active,
      p.revision=r.publication AND i.vault IS NOT NULL AS inactive ${source}
      FROM reviews r LEFT JOIN vaults v ON v.id=r.vault LEFT JOIN publications p ON p.id=v.publication
      LEFT JOIN inactive_vaults i ON i.vault=v.id ${provenance} ORDER BY r.rowid DESC`).all();
  }

  reconciliation() {
    return {
      jobs: this.db.prepare('SELECT id,expires,completed FROM ingest_jobs ORDER BY id').all(),
      effects: this.db.prepare('SELECT * FROM ingest_effects ORDER BY job').all(),
      intents: this.publicationIntents(),
    };
  }

  publicationIntents() {
    return this.db.prepare(this.ownsBi ? `SELECT n.*,p.delivery_destination AS destination,p.source_key AS sourceKey,p.origin
      FROM notification_intents n LEFT JOIN review_provenance p ON p.review_id=n.review ORDER BY n.review` :
      'SELECT * FROM notification_intents ORDER BY review').all();
  }

  publicationNotice(reviewId: string) {
    return this.db.prepare('SELECT review FROM notification_intents WHERE review=?').get(reviewId) !== undefined;
  }

  private review(id: string) {
    const review = this.db.prepare('SELECT * FROM reviews WHERE id=?').get(key(id));
    if (!review) throw new Error('Review does not exist');
    return review;
  }

  reviewCardEdit(id: string, edit: unknown, cardId: string, write = false) {
    const review = this.review(id);
    const draft = JSON.parse(String(review.draft)) as ReviewDraft;
    const parent = review.parent === null ? undefined : String(review.parent);
    const previous = parent ? this.snapshot(draft.vault.id, parent) : undefined;
    const revision = 'review-' + sha256(id);
    if (draft.vault.kind !== 'bi' || review.edit !== edit) throw new Error('Review has changed');
    if (write) {
      this.currentReview(id);
      if (review.status !== 'pending' || (this.publication(draft.vault.id)?.revision ?? undefined) !== parent) {
        throw new Error('Published review base has changed');
      }
    }
    const preview = () => this.reviewSnapshot(draft, revision, parent, write ? 'decision' : 'historical');
    const snapshot = preview();
    const card = snapshot.cards.find(({ id }) => id === cardId);
    if (!card || !reviewCardIds(previous, snapshot).has(cardId)) throw new Error('Unknown review card change');
    const original = JSON.parse(String(review.original)) as ReviewDraft;
    return { draft, snapshot, card, preview, original,
      editable: review.status === 'pending' && !review.publication &&
        !this.db.prepare(`SELECT 1 FROM reviews r WHERE id=? AND (${this.staleReviewQuery()})`).get(id) };
  }

  saveReviewCard(id: string, edit: unknown, card: string, draft: ReviewDraft) {
    return this.transaction(() => {
      const context = this.reviewCardEdit(id, edit, card, true);
      const parent = context.snapshot.publication.parent;
      this.reviewSnapshot(draft, 'review-' + sha256(id), parent, 'decision');
      const body = canonical(draft);
      if (body === canonical(context.draft)) return { edit };
      const next = Number(edit) + 1;
      this.recordCardDecisions(id, next, [...this.cardDecisions(id)].filter(([, value]) => value !== 'pending').map(([card]) => card), 'pending');
      this.db.prepare('INSERT INTO review_edits VALUES (?,?,?)').run(id, next, body);
      this.db.prepare('UPDATE reviews SET draft=?,edit=? WHERE id=?').run(body, next, id);
      return { edit: next };
    });
  }

  reviewStatus(id: string) {
    const row = this.db.prepare('SELECT id,vault,status,edit,publication FROM reviews WHERE id=?').get(key(id));
    return row && { id: row.id, vault: row.vault, status: row.status, edit: row.edit, publication: row.publication };
  }

  reviewProgress(id: string, knownEdit: unknown) {
    const stale = this.staleReviewQuery();
    const row = this.db.prepare(`SELECT r.edit,r.status,r.publication,${stale} AS staleSource,
      ${reviewVersion} AS publicationVersion, r.parent IS NOT p.revision AS staleBase
      FROM reviews r LEFT JOIN vaults v ON v.id=r.vault LEFT JOIN publications p ON p.id=v.publication
      WHERE r.id=? AND json_extract(r.draft,'$.vault.kind')='bi'`).get(key(id));
    if (!row) throw new Error('Review is unavailable');
    if (row.status !== 'pending' || row.staleSource || row.staleBase || row.edit === knownEdit) return row;
    const review = this.review(id);
    const previous = review.parent === null ? undefined : this.snapshot(String(review.vault), String(review.parent));
    const candidate = this.reviewSnapshot(JSON.parse(String(review.draft)), 'review-' + sha256(id), previous?.publication.revision, 'historical');
    const decisions = this.cardDecisions(id);
    const changes = reviewCardIds(previous, candidate);
    const decided = [...changes].filter(card => decisions.has(card) && decisions.get(card) !== 'pending').length;
    return { ...row, cards: { total: changes.size, decided } };
  }

  compareReview(id: string, includeDomains = false) {
    const review = this.review(id);
    const vault = String(review.vault);
    const previous = review.parent === null ? null : this.snapshot(vault, String(review.parent));
    const draft = JSON.parse(String(review.draft)) as ReviewDraft;
    const candidate = this.reviewSnapshot(draft, 'review-' + sha256(id), previous?.publication.revision, 'historical');
    const memberships = includeDomains && candidate.vault.kind === 'bi' ? new Map(candidate.cards.map(card =>
      [card.id, cardDomains(card, candidate.schema.document.domain)])) : undefined;
    return {
      previous: previous && { sources: previous.sources, cards: previous.cards, passages: previous.passages, relationships: previous.relationships },
      candidate: { sources: candidate.sources, cards: candidate.cards, passages: candidate.passages, relationships: candidate.relationships },
      ...(includeDomains && candidate.vault.kind === 'bi' && {
        changedCardIds: [...reviewCardIds(previous, candidate)],
        cardDecisions: Object.fromEntries(this.cardDecisions(id)),
        cardDecisionHistory: !this.hasCardDecisions ? [] : this.db.prepare(`SELECT edit, decision, at, count(*) AS count FROM review_card_decisions
          WHERE review=? GROUP BY edit, decision, at ORDER BY edit DESC, decision`).all(id),
        previousCardDomainIds: Object.fromEntries((previous?.cards ?? []).map(card =>
          [card.id, cardDomains(card, previous?.schema.document.domain).map(domain => domain.id)])),
      }),
      ...(memberships && {
        domains: domainList([...Array.from(memberships.values()).flat(), ...domainList(candidate.schema.document.domains),
          ...(previous?.cards.flatMap(card => cardDomains(card, previous.schema.document.domain)) ?? [])]),
        cardDomainIds: Object.fromEntries(Array.from(memberships, ([id, domains]) => [id, domains.map(domain => domain.id)])),
      }),
    };
  }

  private cardDecisions(id: string) {
    if (!this.hasCardDecisions) return new Map<string, CardDecision>();
    return new Map(this.db.prepare(`SELECT card, decision FROM review_card_decisions AS current
      WHERE review=? AND edit=(SELECT max(edit) FROM review_card_decisions WHERE review=current.review AND card=current.card)`)
      .all(id).map(({ card, decision }) => [String(card), decision as CardDecision]));
  }

  private recordCardDecisions(id: string, edit: number, cards: Iterable<string>, decision: CardDecision) {
    const insert = this.db.prepare('INSERT INTO review_card_decisions VALUES (?,?,?,?,?)');
    const at = Date.now();
    for (const card of cards) insert.run(id, edit, card, decision, at);
  }

  decideReviewCards(id: string, edit: number, input: unknown, decision: unknown) {
    if (!Array.isArray(input) || !input.length || input.length > 20_000 ||
        (decision !== 'accepted' && decision !== 'rejected' && decision !== 'pending')) throw new Error('Invalid card decision');
    const cards = new Set(input.map(key));
    if (cards.size !== input.length) throw new Error('Repeated card decision');
    return this.transaction(() => {
      const review = this.review(id);
      if (review.edit !== edit || review.status !== 'pending') throw new Error('Review has changed');
      this.currentReview(id);
      const draft = JSON.parse(String(review.draft)) as ReviewDraft;
      if (draft.vault.kind !== 'bi') throw new Error('Expected a card review');
      const previous = this.snapshot(draft.vault.id);
      if ((previous?.publication.revision ?? null) !== review.parent) throw new Error('Published base has changed');
      const candidate = this.reviewSnapshot(draft, 'review-' + sha256(id), previous?.publication.revision, 'decision');
      const changes = reviewCardIds(previous, candidate);
      if ([...cards].some(card => !changes.has(card))) throw new Error('Unknown card change');
      this.recordCardDecisions(id, edit + 1, cards, decision);
      this.db.prepare('UPDATE reviews SET edit=edit+1 WHERE id=?').run(id);
      return { edit: edit + 1 };
    });
  }

  editReview(id: string, edit: number, draft: Candidate | ChangeSet) {
    this.transaction(() => {
      const review = this.review(id);
      if (review.status !== 'pending' || review.edit !== edit) throw new Error('Review has changed');
      this.currentReview(id);
      const original = JSON.parse(String(review.original)) as ReviewDraft;
      if ('repositorySnapshot' in original || Object.hasOwn(draft, 'repositorySnapshot')) {
        throw new Error('Repository drafts are immutable');
      }
      if ('parent' in original !== ('parent' in draft)) throw new Error('Draft format cannot change');
      const sourceIdentity = (input: Candidate | ChangeSet) => 'parent' in input
        ? { parent: input.parent, sources: input.sources }
        : input.sources.map(({ id, ref, original, locator }) => ({ id, ref, original, ...(locator !== undefined && { locator }) }));
      if (canonical(draft.vault) !== canonical(original.vault) ||
          canonical(sourceIdentity(draft)) !== canonical(sourceIdentity(original))) {
        throw new Error('Original sources and vault cannot change');
      }
      const revision = 'review-' + sha256(id);
      const parent = review.parent === null ? undefined : String(review.parent);
      const candidate = this.reviewSnapshot(draft, revision, parent, original.schema === draft.schema ? 'historical' : 'current');
      if ('parent' in original && (original.biDashboard !== undefined || original.biEdition !== undefined)) {
        const submitted = this.reviewSnapshot(original, revision, parent, 'historical');
        if (canonical(candidate.biDashboard ?? null) !== canonical(submitted.biDashboard ?? null) ||
            canonical(candidate.biEdition ?? null) !== canonical(submitted.biEdition ?? null) ||
            canonical(candidate.passages) !== canonical(submitted.passages)) {
          throw new Error('Submit a new BI review to change its Dashboard or benchmarked evidence');
        }
      }
      const body = canonical(draft);
      if (body !== review.draft && draft.vault.kind === 'bi') {
        this.recordCardDecisions(id, edit + 1, [...this.cardDecisions(id)].filter(([, value]) => value !== 'pending').map(([card]) => card), 'pending');
      }
      this.db.prepare('INSERT INTO review_edits VALUES (?,?,?)').run(id, edit + 1, body);
      this.db.prepare('UPDATE reviews SET draft=?, edit=edit+1 WHERE id=?').run(body, id);
    });
  }

  setReviewDomain(id: string, edit: number, card: string, assignment: DomainAssignment) {
    this.transaction(() => {
      const review = this.review(id);
      if (review.status !== 'pending' || review.edit !== edit) throw new Error('Review has changed');
      this.currentReview(id);
      const draft = JSON.parse(String(review.draft)) as ReviewDraft;
      draft.domainOverrides = { ...draft.domainOverrides, [key(card)]: assignment };
      this.reviewSnapshot(draft, 'review-' + sha256(id), review.parent === null ? undefined : String(review.parent), 'historical');
      const body = canonical(draft);
      this.db.prepare('INSERT INTO review_edits VALUES (?,?,?)').run(id, edit + 1, body);
      this.db.prepare('UPDATE reviews SET draft=?, edit=edit+1 WHERE id=?').run(body, id);
    });
  }

  decideReview(id: string, edit: number, decision: 'approved' | 'rejected', requireCards = false) {
    if (decision !== 'approved' && decision !== 'rejected') throw new Error('Invalid decision');
    this.transaction(() => {
      const review = this.review(id);
      if (review.edit !== edit || review.status !== 'pending') throw new Error('Review has changed');
      if (decision === 'approved') this.currentReview(id);
      const vault = String(review.vault);
      const parent = this.publication(vault)?.revision ?? null;
      if (parent !== review.parent) throw new Error('Published base has changed');
      const draft = JSON.parse(String(review.draft)) as ReviewDraft;
      if (!('repositorySnapshot' in draft)) {
        this.reviewDraftSchema(draft, parent ? this.snapshot(vault, parent) : undefined, 'decision');
      }
      if (decision === 'approved' && draft.vault.kind === 'bi') {
        const decisions = this.cardDecisions(id);
        if (requireCards || decisions.size) {
          this.reviewPublication(draft, id, parent ?? undefined, decisions);
        }
      }
      this.db.prepare('UPDATE reviews SET status=? WHERE id=?').run(decision, id);
    });
  }

  discardWiki(id: string, edit: number) {
    this.transaction(() => {
      const review = this.review(id);
      const draft = JSON.parse(String(review.draft)) as Candidate;
      if (draft.vault.kind !== 'wiki' || review.status !== 'pending' || edit !== review.edit) {
        throw new Error('Wiki sandbox has changed');
      }
      this.db.prepare("UPDATE reviews SET status='discarded' WHERE id=?").run(id);
    });
  }

  private reviewPublication(draft: ReviewDraft, id: string, parent: string | undefined, decisions: Map<string, CardDecision>) {
    const candidate = this.reviewSnapshot(draft, 'review-' + sha256(id), parent, 'decision');
    const previous = parent ? this.snapshot(draft.vault.id, parent) : undefined;
    if (!decisions.size && !reviewCardIds(previous, candidate).size) return candidate;
    return selectReviewedCards(previous, candidate, new Set([...decisions].filter(([, decision]) => decision === 'accepted').map(([card]) => card)));
  }

  /**
   * The edition an approved, unpublished review publishes. `publishedAt` pins the publication time, so an offline
   * export made before the review is used or published has the same content as the later edition.
   */
  private approvedReviewEdition(review: Record<string, unknown>, id: string, publishedAt?: string) {
    if (review.status !== 'approved') throw new Error('Human approval is required');
    this.currentReview(id);
    const vault = String(review.vault);
    const parent = this.publication(vault)?.revision;
    if ((parent ?? null) !== review.parent) throw new Error('Published base has changed');
    const revision = 'review-' + sha256(id);
    if (this.publication(vault, revision)) throw new Error('Revision already exists');
    const draft = JSON.parse(String(review.draft)) as ReviewDraft;
    const decisions = draft.vault.kind === 'bi' ? this.cardDecisions(id) : new Map<string, CardDecision>();
    const snapshot = decisions.size ? this.reviewPublication(draft, id, parent, decisions) :
      this.reviewSnapshot(draft, revision, parent, 'decision');
    return { vault, revision, draft, snapshot: publishedAt === undefined ? snapshot :
      validateSnapshot({ ...snapshot, publication: { ...snapshot.publication, publishedAt } }) };
  }

  /**
   * Exports an approved review as an offline `.oepkb` without publishing it. A review that is already published
   * exports its edition while that edition is active.
   */
  exportReviewPortable(id: string, options: { publishedAt: string; domains?: Parameters<typeof editionDomains>[1];
    secret?: (value: string) => boolean; benchmarkScore?: number }) {
    const review = this.review(id);
    const vault = String(review.vault);
    const title = (JSON.parse(String(review.draft)) as ReviewDraft).vault.title;
    if (review.publication) {
      return { vault, title, revision: String(review.publication), published: true,
        data: this.exportPortable(vault, String(review.publication), options) };
    }
    const { revision, snapshot } = this.approvedReviewEdition(review, id, options.publishedAt);
    const domains = editionDomains(snapshot, options.domains);
    const classification = this.vaultClassification(vault)?.label ?? 'unclassified';
    const data = writePortable(snapshot, { domains, classification, introduction: this.introduction(vault),
      benchmarks: this.benchmarkSets(vault) ?? [], benchmarkScore: options.benchmarkScore, secret: options.secret });
    return { vault, title, revision, published: false, data };
  }

  publishReview(id: string, fault?: (point: 'before-blob' | 'mid-commit' | 'after-commit') => void, publishedAt?: string) {
    const result = this.transaction(() => {
      const review = this.review(id);
      if (review.publication) return { revision: String(review.publication), replay: true };
      const { vault, revision, draft, snapshot } = this.approvedReviewEdition(review, id, publishedAt);
      fault?.('before-blob');
      this.writeSnapshot(snapshot, Buffer.from(String(review.draft)), draft.allowModel === true,
        id, () => fault?.('mid-commit'));
      this.db.prepare('UPDATE reviews SET publication=? WHERE id=?').run(revision, id);
      this.db.prepare('INSERT INTO notification_intents VALUES (?,?,?)').run(id, vault, revision);
      return { revision, replay: false };
    });
    if (!result.replay) fault?.('after-commit');
    return result;
  }

  reactivateReview(id: string) {
    this.transaction(() => {
      const review = this.review(id);
      const vault = String(review.vault);
      const publication = this.db.prepare(`SELECT p.* FROM inactive_vaults i JOIN vaults v ON v.id=i.vault
        JOIN publications p ON p.id=v.publication WHERE v.id=?`).get(vault) as Publication | undefined;
      if (!publication || publication.revision !== review.publication || publication.index_hash !== publication.manifest_hash) {
        throw new Error('Review cannot be reactivated');
      }
      const snapshot = this.readSnapshot(publication);
      const draft = JSON.parse(String(review.draft)) as ReviewDraft;
      const schema = 'repositorySnapshot' in draft ? draft.repositorySnapshot.schema : this.reviewSchema(vault, snapshot);
      if (schema.sha256 !== snapshot.schema.sha256) throw new Error('Review cannot be reactivated');
      this.activate(vault, publication.id);
    });
  }

  rollbackReview(id: string, beforeCommit?: () => void) {
    return this.transaction(() => {
      const review = this.review(id);
      const vault = String(review.vault);
      if (!review.publication || this.publication(vault)?.revision !== review.publication) {
        throw new Error('Review publication is no longer active');
      }
      if (review.parent === null) {
        this.db.prepare('INSERT INTO inactive_vaults VALUES (?)').run(vault);
        beforeCommit?.();
        return;
      }
      const parent = this.publication(vault, String(review.parent));
      if (!parent || parent.index_hash !== parent.manifest_hash) throw new Error('Previous revision is unavailable');
      this.activate(vault, parent.id);
      beforeCommit?.();
    });
  }

  private introduction(vault: string): KnowledgeIntroduction | undefined {
    if (this.version(true) < knowledgeIntroductionVersion) return;
    const row = this.db.prepare('SELECT introduction FROM knowledge_introductions WHERE vault=?').get(vault);
    if (row) return knowledgeIntroduction(JSON.parse(String(row.introduction)));
  }

  private writeIntroduction(vault: string, introduction: KnowledgeIntroduction, owner: boolean) {
    this.db.prepare(`INSERT INTO knowledge_introductions VALUES (?,?,?)
      ON CONFLICT(vault) DO UPDATE SET introduction=excluded.introduction,owner_edited=excluded.owner_edited
      WHERE excluded.owner_edited=1 OR knowledge_introductions.owner_edited=0`)
      .run(vault, canonical(introduction), Number(owner));
  }

  setIntroduction(vault: string, revision: string, introduction: KnowledgeIntroduction) {
    return this.transaction(() => {
      if (this.publication(vault)?.revision !== revision) return false;
      this.writeIntroduction(vault, knowledgeIntroduction(introduction), true);
      return true;
    });
  }

  overview() {
    const publications = this.db.prepare(`
      SELECT p.* FROM vaults v JOIN publications p ON p.id=v.publication WHERE ${this.activeFilter} ORDER BY p.title, p.vault
    `).all() as unknown as Publication[];
    const imported = this.version(true) >= importedKnowledgeVersion;
    return publications.map((publication) => {
      const snapshot = this.readSnapshot(publication);
      return { id: publication.vault, kind: publication.kind, title: publication.title, revision: publication.revision,
        introduction: this.introduction(publication.vault), benchmarkScore: snapshot.biEdition?.benchmarkScore,
        schema: publication.schema_id, schemaVersion: publication.schema_version, publishedAt: snapshot.publication.publishedAt,
        cards: snapshot.cards.length, sources: snapshot.sources.length, passages: snapshot.passages.length,
        relationships: snapshot.relationships.length, modelEnabled: publication.index_hash === publication.manifest_hash,
        ...(imported && this.marketplacePublication(publication.id) && { marketplace: true }),
        ...(snapshot.portableImport && { portable: true }),
        ...(packageClassification(this.vaultClassification(publication.vault)?.label ?? 'unclassified', editionDomains(snapshot)) === 'confidential' &&
          { confidential: true }),
        ...(snapshot.repository && { tag: snapshot.repository.tag }),
        ready: publication.index_hash === publication.manifest_hash };
    });
  }

  biModelPublication(vault: string) {
    const current = this.publication(vault);
    if (current?.kind === 'bi' && current.index_hash === current.manifest_hash) {
      return { id: vault, title: current.title, revision: current.revision, hash: current.manifest_hash };
    }
  }

  vaultClassification(vault: string) {
    if (this.version(true) < vaultClassificationsVersion || !this.publication(vault)) return;
    const row = this.db.prepare('SELECT classification,updated_at AS revision FROM vault_classifications WHERE vault_id=?').get(vault);
    return { label: (row?.classification ?? 'unclassified') as 'public' | 'confidential' | 'unclassified', revision: Number(row?.revision ?? 0) };
  }

  classifyVault(vault: string, revision: string, label: 'public' | 'confidential' | 'unclassified') {
    return this.transaction(() => {
      if (this.publication(vault)?.revision !== revision) return 'changed';
      const current = this.vaultClassification(vault);
      if (current?.label !== label) this.db.prepare('INSERT OR REPLACE INTO vault_classifications VALUES (?,?,?)')
        .run(vault, label, Math.max(Date.now(), (current?.revision ?? 0) + 1));
      return 'saved';
    });
  }

  externalCitation(vault: string, revision: string, passageId: string) {
    const publication = this.publication(vault);
    if (!publication || !this.isCurrent(vault, revision, publication.manifest_hash)) return;
    const snapshot = this.readSnapshot(publication);
    const passage = snapshot.passages.find(({ id }) => id === passageId);
    const source = passage && snapshot.sources.find(({ id }) => id === passage.sourceId);
    if (!passage || !source?.sha256) return;
    const bytes = this.blob(passage.sha256);
    if (sha256(bytes) !== passage.sha256 || sha256(passage.text) !== passage.sha256) return;
    return { bytes, sha256: passage.sha256, publicationHash: publication.manifest_hash,
      sourceId: source.id, sourceVersion: source.version, sourceHash: source.sha256 };
  }

  benchmarkSets(vault: string) {
    const active = this.snapshot(vault);
    if (!active) return;
    if (active.portableImport) return readPortable(this.blob(active.portableImport.fileHash)).benchmarks.core
      .map(item => ({ ...item, builtIn: false }));
    return this.db.prepare('SELECT name, questions FROM benchmark_sets WHERE vault=? ORDER BY name').all(vault)
      .map(({ name, questions }) => ({ name: String(name), questions: JSON.parse(String(questions)) as BenchmarkQuestion[], builtIn: false }));
  }

  saveBenchmark(vault: string, name: string, questions: BenchmarkQuestion[] | null) {
    return this.transaction(() => {
      const snapshot = this.snapshot(vault);
      if (!snapshot || snapshot.portableImport) throw new Error('Vault unavailable or read-only');
      if (questions === null) this.db.prepare('DELETE FROM benchmark_sets WHERE vault=? AND name=?').run(vault, name);
      else this.db.prepare('INSERT OR REPLACE INTO benchmark_sets VALUES (?, ?, ?)').run(vault, name, JSON.stringify(questions));
    });
  }

  setDemo(snapshot: Snapshot, load: boolean) {
    return this.transaction(() => {
      const vault = snapshot.vault.id;
      const bytes = Buffer.from(canonical(snapshot));
      const registered = this.db.prepare('SELECT p.* FROM vaults v JOIN publications p ON p.id=v.publication WHERE v.id=?')
        .get(vault) as Publication | undefined;
      if (registered && registered.manifest_hash !== sha256(bytes)) throw new Error('Demo vault collision');
      if (load && registered) {
        this.activate(vault, registered.id);
      } else if (load) this.writeSnapshot(snapshot, bytes, false);
      else if (registered) this.db.prepare('INSERT OR IGNORE INTO inactive_vaults VALUES (?)').run(vault);
    });
  }

  browse(vault: string, input: Record<string, unknown>) {
    const publication = this.publication(vault);
    if (!publication) return undefined;
    if (this.browser?.hash !== publication.manifest_hash) {
      this.browser = { hash: publication.manifest_hash, view: browseSnapshot(this.readSnapshot(publication)) };
    }
    const { view } = this.browser;
    if (typeof input.card === 'string') {
      const detail = view.detail(input.card);
      if (!detail) return undefined;
      const revisions = this.db.prepare('SELECT revision, published_at FROM publications WHERE vault=? ORDER BY published_at DESC LIMIT 50').all(vault);
      return { ...detail, revisions };
    }
    if (typeof input.query === 'string') {
      const query = matchQuery(input.query);
      const ready = publication.index_hash === publication.manifest_hash;
      const matches = query && ready ? this.indexedMatches(publication, 'browse').all(query, publication.id) : [];
      return { ready, passages: matches.map(({ passage }) => view.describePassage(String(passage))) };
    }
    return view.list(input);
  }

  retrieve(vault: string, question: string, asOf = new Date()) {
    const publication = this.publication(vault);
    if (!publication || publication.index_hash !== publication.manifest_hash) return undefined;
    const snapshot = this.readSnapshot(publication);
    const { revision } = publication;
    const policy = this.windowPolicyFor(publication);
    const eligible = policy && windowEligible(snapshot, policy, asOf);
    const inWindow = (passage: Snapshot['passages'][number]) => !eligible || Boolean(passage.cardId && eligible.has(passage.cardId));
    const query = matchQuery(question);
    const passages: Evidence[] = [];
    if (query) {
      const sources = new Map(snapshot.sources.map((source) => [source.id, source]));
      const byId = new Map(snapshot.passages.map((passage) => [passage.id, passage]));
      const cards = new Map(snapshot.cards.map((card) => [card.id, card]));
      // A card named in the question brings its passages, in a repository and in any BI knowledge base: a table row's
      // passage is only the row, and its card's name carries the model (TP401555 field test of KB 1.2.17: 問答 about
      // "SX-900" found none of its rows).
      const byCard = Boolean(snapshot.repository) || snapshot.vault.kind === 'bi';
      const scopedCards = new Set(byCard ? snapshot.cards.filter(cardIdentityMatcher(question)).map(({ id }) => id) : []);
      const fields = new Map<string, string>();
      for (const row of snapshot.repository?.evidence ?? []) {
        if (typeof row.field !== 'string' || !Array.isArray(row.passageIds)) continue;
        for (const id of row.passageIds) if (typeof id === 'string') fields.set(id, fieldLabel(row.field));
      }
      const groups = new Map<string, Provenance[]>();
      const groupKey = (original: Snapshot['passages'][number]) => {
        const text = normalizedPassage(original.text);
        return original.cardId && scopedCards.has(original.cardId) ? JSON.stringify([original.cardId, fields.get(original.id), text]) : text;
      };
      for (const original of snapshot.passages) {
        const source = sources.get(original.sourceId)!;
        const key = groupKey(original);
        const group = groups.get(key) ?? [];
        group.push({ id: original.id, source: source.ref, locator: original.locator, sha256: original.sha256,
          sourceId: source.id, sourceVersion: source.version,
          ...(source.sha256 && { sourceSha256: source.sha256 }), ...(original.cardId && { cardId: original.cardId }) });
        groups.set(key, group);
      }
      const matches = this.indexedMatches(publication, 'retrieve').iterate(query, publication.id);
      const candidates = new Map<string, { id: string; anchored: boolean; rank: number }>();
      const rank = evidenceRanker(question);
      const anchors = snapshot.repository && passageAnchor(question);
      const normalizedQuestion = searchText(question);
      const consider = (original: Snapshot['passages'][number], score: number) => {
        const key = groupKey(original);
        const field = fields.get(original.id);
        const onCard = original.cardId && scopedCards.has(original.cardId);
        const fieldMatches = field && normalizedQuestion.includes(searchText(field));
        const candidateRank = rank(original.text, score) + (onCard ? fieldMatches ? 30 : 8 : 0);
        const existing = candidates.get(key);
        if (!existing || candidateRank > existing.rank || (candidateRank === existing.rank && original.id < existing.id)) {
          candidates.set(key, { id: original.id, anchored: Boolean(anchors && anchors(original.text)), rank: candidateRank });
        }
      };
      for (const row of matches) {
        const original = byId.get(String(row.passage));
        if (!original || row.hash !== original.sha256 ||
            row.locator !== original.locator || row.source !== original.sourceId) throw new Error('Indexed evidence does not match the publication');
        if (inWindow(original)) consider(original, Number(row.score));
      }
      // BI exports store short field excerpts separately from the entity name in the card.
      if (scopedCards.size) {
        for (const original of snapshot.passages) {
          if (original.cardId && scopedCards.has(original.cardId) && inWindow(original)) consider(original, 0);
        }
      }
      const ranked = [...candidates].map(([key, candidate]) => ({ key, ...candidate }))
        .sort((a, b) => Number(b.anchored) - Number(a.anchored) || b.rank - a.rank || (a.id < b.id ? -1 : Number(a.id > b.id)));
      let remaining = evidenceByteLimit;
      for (const { key, id } of ranked) {
        const provenance = groups.get(key)!;
        const primary = provenance.find((entry) => entry.id === id)!;
        const size = Buffer.byteLength(byId.get(id)!.text);
        if (size > remaining) continue;
        const card = primary.cardId && cards.get(primary.cardId);
        const field = fields.get(id);
        const domains = card ? cardDomains(card, snapshot.schema.document.domain)
          .filter(({ id }) => id !== unclassified.id).map(({ label }) => label) : [];
        passages.push({ ...primary, text: this.blob(primary.sha256).toString('utf8'), provenance,
          ...(card && (byCard || domains.length) &&
            { card: { title: card.title, key: card.key, ...(field && { field }), ...(domains.length && { domains }) } }) });
        remaining -= size;
        if (passages.length === evidenceCountLimit) break;
      }
    }
    return { revision, hash: publication.manifest_hash, passages };
  }

  isCurrent(vault: string, revision: string, hash: string) {
    const publication = this.publication(vault);
    return publication?.revision === revision && publication.manifest_hash === hash && publication.index_hash === hash;
  }

  rebuild() {
    return this.transaction(() => {
      const publications = this.db.prepare('SELECT * FROM publications ORDER BY id').all() as unknown as Publication[];
      if (this.hasLiveIndex) this.db.exec('DELETE FROM live_passage_terms');
      this.db.exec('DELETE FROM passage_index; DELETE FROM passages;');
      const previous = new Map<string, number>();
      for (const publication of publications) {
        this.blob(publication.input_hash);
        const live = this.livePublication(publication.id);
        this.index(publication.id, publication.manifest_hash, this.readSnapshot(publication), live, previous.get(publication.vault));
        if (live) previous.set(publication.vault, publication.id);
      }
      this.db.exec("INSERT INTO passage_index(passage_index) VALUES ('integrity-check')");
      return publications.length;
    });
  }

  backup(path: string) {
    this.db.prepare('VACUUM INTO ?').run(path);
  }
}
