import type { DatabaseSync, SQLInputValue } from 'node:sqlite';

export type PublisherRow = { vault: string; repositoryId: string; epoch: number; remoteUrl: string | null; credentialRef: string | null;
  windowDays: number; dateFields: Record<string, string>; updatedAt: number };
export type EditionState = 'committed' | 'queued' | 'published' | 'conflict' | 'failed' | 'superseded';
export type EditionRow = { vault: string; revision: string; commit: string; parent: string | null; manifestSha256: string;
  payloadSha256: string; preparedAt: string; state: EditionState; sequence: number | null; tag: string | null;
  publishedAt: string | null; error: string | null; updatedAt: number };
export type SubscriptionState = 'pending' | 'current' | 'offline' | 'blocked' | 'expired';
export type SubscriptionRow = { id: string; url: string; signerKey: string; credentialRef: string | null; repositoryId: string | null;
  epoch: number | null; vault: string | null; title: string | null; autoFollow: string[]; createdAt: number; checkedAt: number | null;
  verifiedAt: number | null; publishedAt: string | null; sequence: number | null; head: string | null; state: SubscriptionState;
  error: string | null };

export function verifyKnowledgeGit(db: DatabaseSync) {
  db.prepare('SELECT id, public_key, credential_ref FROM kb_git_signer LIMIT 0');
  db.prepare('SELECT vault, repository_id, epoch, remote_url, credential_ref, window_days, date_fields FROM kb_git_publishers LIMIT 0');
  db.prepare(`SELECT vault, revision, commit_oid, parent_oid, manifest_sha256, payload_sha256, prepared_at, state, sequence, tag_oid,
    published_at, error FROM kb_git_editions LIMIT 0`);
  db.prepare(`SELECT id, url, signer_key, credential_ref, repository_id, epoch, vault, title, auto_follow, checked_at, verified_at,
    published_at, sequence, head_oid, state, error FROM kb_git_subscriptions LIMIT 0`);
}

const publisher = (row: Record<string, SQLInputValue>): PublisherRow => ({ vault: String(row.vault), repositoryId: String(row.repository_id),
  epoch: Number(row.epoch), remoteUrl: row.remote_url === null ? null : String(row.remote_url),
  credentialRef: row.credential_ref === null ? null : String(row.credential_ref), windowDays: Number(row.window_days),
  dateFields: JSON.parse(String(row.date_fields)) as Record<string, string>, updatedAt: Number(row.updated_at) });

const edition = (row: Record<string, SQLInputValue>): EditionRow => ({ vault: String(row.vault), revision: String(row.revision),
  commit: String(row.commit_oid), parent: row.parent_oid === null ? null : String(row.parent_oid),
  manifestSha256: String(row.manifest_sha256), payloadSha256: String(row.payload_sha256), preparedAt: String(row.prepared_at),
  state: String(row.state) as EditionState, sequence: row.sequence === null ? null : Number(row.sequence),
  tag: row.tag_oid === null ? null : String(row.tag_oid), publishedAt: row.published_at === null ? null : String(row.published_at),
  error: row.error === null ? null : String(row.error), updatedAt: Number(row.updated_at) });

const nullable = (value: SQLInputValue) => value === null ? null : String(value);
const subscription = (row: Record<string, SQLInputValue>): SubscriptionRow => ({ id: String(row.id), url: String(row.url),
  signerKey: String(row.signer_key), credentialRef: nullable(row.credential_ref), repositoryId: nullable(row.repository_id),
  epoch: row.epoch === null ? null : Number(row.epoch), vault: nullable(row.vault), title: nullable(row.title),
  autoFollow: JSON.parse(String(row.auto_follow)) as string[], createdAt: Number(row.created_at),
  checkedAt: row.checked_at === null ? null : Number(row.checked_at), verifiedAt: row.verified_at === null ? null : Number(row.verified_at),
  publishedAt: nullable(row.published_at), sequence: row.sequence === null ? null : Number(row.sequence), head: nullable(row.head_oid),
  state: String(row.state) as SubscriptionState, error: nullable(row.error) });

const subscriptionColumns: Record<string, string> = { repositoryId: 'repository_id', epoch: 'epoch', vault: 'vault', title: 'title',
  checkedAt: 'checked_at', verifiedAt: 'verified_at', publishedAt: 'published_at', sequence: 'sequence', head: 'head_oid',
  state: 'state', error: 'error', credentialRef: 'credential_ref' };
const editionColumns: Record<string, string> = { state: 'state', sequence: 'sequence', tag: 'tag_oid', publishedAt: 'published_at',
  error: 'error' };

export class KnowledgeGitState {
  private readonly db: DatabaseSync;
  readonly transaction: <T>(work: () => T) => T;

  constructor(db: DatabaseSync, transaction: <T>(work: () => T) => T) {
    this.db = db;
    this.transaction = transaction;
  }

  signer() {
    const row = this.db.prepare('SELECT public_key, credential_ref FROM kb_git_signer WHERE id=1').get();
    return row ? { publicKey: String(row.public_key), credentialRef: String(row.credential_ref) } : undefined;
  }

  saveSigner(publicKey: string, credentialRef: string) {
    this.db.prepare(`INSERT INTO kb_git_signer VALUES (1,?,?,?) ON CONFLICT(id) DO UPDATE SET
      public_key=excluded.public_key, credential_ref=excluded.credential_ref, created_at=excluded.created_at`)
      .run(publicKey, credentialRef, Date.now());
  }

  publisher(vault: string) {
    const row = this.db.prepare('SELECT * FROM kb_git_publishers WHERE vault=?').get(vault);
    return row ? publisher(row) : undefined;
  }

  publishers() {
    return this.db.prepare('SELECT * FROM kb_git_publishers ORDER BY vault').all().map(publisher);
  }

  savePublisher(row: Omit<PublisherRow, 'updatedAt'>) {
    this.db.prepare(`INSERT INTO kb_git_publishers VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(vault) DO UPDATE SET
      remote_url=excluded.remote_url, credential_ref=excluded.credential_ref, window_days=excluded.window_days,
      date_fields=excluded.date_fields, updated_at=excluded.updated_at`).run(row.vault, row.repositoryId, row.epoch, row.remoteUrl,
      row.credentialRef, row.windowDays, JSON.stringify(row.dateFields), Date.now());
  }

  removePublisher(vault: string) {
    this.db.prepare('DELETE FROM kb_git_publishers WHERE vault=?').run(vault);
  }

  editions(vault: string) {
    return this.db.prepare('SELECT * FROM kb_git_editions WHERE vault=? ORDER BY prepared_at DESC, rowid DESC').all(vault).map(edition);
  }

  edition(vault: string, revision: string) {
    const row = this.db.prepare('SELECT * FROM kb_git_editions WHERE vault=? AND revision=?').get(vault, revision);
    return row ? edition(row) : undefined;
  }

  lastPublished(vault: string) {
    const row = this.db.prepare(`SELECT * FROM kb_git_editions WHERE vault=? AND state='published' ORDER BY sequence DESC LIMIT 1`).get(vault);
    return row ? edition(row) : undefined;
  }

  saveEdition(row: Pick<EditionRow, 'vault' | 'revision' | 'commit' | 'parent' | 'manifestSha256' | 'payloadSha256' | 'preparedAt'>) {
    this.db.prepare(`UPDATE kb_git_editions SET state='superseded', updated_at=? WHERE vault=? AND state IN ('committed','failed','conflict')`)
      .run(Date.now(), row.vault);
    this.db.prepare(`INSERT INTO kb_git_editions(vault,revision,commit_oid,parent_oid,manifest_sha256,payload_sha256,prepared_at,state,updated_at)
      VALUES (?,?,?,?,?,?,?,'committed',?)`).run(row.vault, row.revision, row.commit, row.parent, row.manifestSha256, row.payloadSha256,
      row.preparedAt, Date.now());
  }

  updateEdition(vault: string, revision: string, patch: Partial<Pick<EditionRow, 'state' | 'sequence' | 'tag' | 'publishedAt' | 'error'>>) {
    const keys = Object.keys(patch).filter(key => Object.hasOwn(editionColumns, key));
    if (!keys.length) return;
    this.db.prepare(`UPDATE kb_git_editions SET ${keys.map(key => editionColumns[key] + '=?').join(',')}, updated_at=? WHERE vault=? AND revision=?`)
      .run(...keys.map(key => (patch as Record<string, SQLInputValue>)[key] ?? null), Date.now(), vault, revision);
  }

  subscriptions() {
    return this.db.prepare('SELECT * FROM kb_git_subscriptions ORDER BY created_at, id').all().map(subscription);
  }

  subscription(id: string) {
    const row = this.db.prepare('SELECT * FROM kb_git_subscriptions WHERE id=?').get(id);
    return row ? subscription(row) : undefined;
  }

  subscriptionByVault(vault: string) {
    const row = this.db.prepare('SELECT * FROM kb_git_subscriptions WHERE vault=?').get(vault);
    return row ? subscription(row) : undefined;
  }

  addSubscription(row: Pick<SubscriptionRow, 'id' | 'url' | 'signerKey' | 'credentialRef'>) {
    this.db.prepare('INSERT INTO kb_git_subscriptions(id,url,signer_key,credential_ref,created_at) VALUES (?,?,?,?,?)')
      .run(row.id, row.url, row.signerKey, row.credentialRef, Date.now());
  }

  updateSubscription(id: string, patch: Partial<Omit<SubscriptionRow, 'id' | 'url' | 'signerKey' | 'autoFollow' | 'createdAt'>>) {
    const keys = Object.keys(patch).filter(key => Object.hasOwn(subscriptionColumns, key));
    if (!keys.length) return;
    this.db.prepare(`UPDATE kb_git_subscriptions SET ${keys.map(key => subscriptionColumns[key] + '=?').join(',')} WHERE id=?`)
      .run(...keys.map(key => (patch as Record<string, SQLInputValue>)[key] ?? null), id);
  }

  setAutoFollow(id: string, agents: readonly string[]) {
    this.db.prepare('UPDATE kb_git_subscriptions SET auto_follow=? WHERE id=?').run(JSON.stringify([...new Set(agents)].sort()), id);
  }

  /** Active assistants that may read a vault; auto-follow must cover all of them. */
  readers(vault: string) {
    return this.db.prepare(`SELECT r.agent_id AS id FROM agent_knowledge_reads r JOIN agents a ON a.id=r.agent_id
      WHERE r.vault_id=? AND a.state='active' ORDER BY r.agent_id`).all(vault).map(({ id }) => String(id));
  }

  removeSubscription(id: string) {
    this.db.prepare('DELETE FROM kb_git_subscriptions WHERE id=?').run(id);
  }
}
