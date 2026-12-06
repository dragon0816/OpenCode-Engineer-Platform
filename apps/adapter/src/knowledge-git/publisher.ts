// Publisher side of Git knowledge-base publishing (LAN pilot).
// A locally published, human-reviewed edition is committed automatically to an OEP-managed local
// repository. Only an explicit Publish signs a release tag and pushes it atomically to the remote.
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { defaultWindowDays, GitEditionError, projectEdition, publishedRef, reconstructEdition, releaseAnnotation, releaseRef, signedTag, verifyTag,
  windowPolicy } from '../../../../packages/knowledge/src/git/edition.ts';
import { fingerprint, generateSigner, signerPublicKey } from '../../../../packages/knowledge/src/git/sshsig.ts';
import { PortableError } from '../../../../packages/knowledge/src/portable.ts';
import { identifier, sha256 } from '../../../../packages/knowledge/src/snapshot.ts';
import type { KnowledgeStore } from '../../../../packages/knowledge/src/store.ts';
import type { PortableContext } from '../http/knowledge-portable.ts';
import { GitError, localGitRemote, remoteLocation, type GitCredential, type GitRunner } from './git.ts';
import type { KnowledgeGitState } from './state.ts';
import { isObjectId, readTree } from './tree.ts';

export type Secrets = { read(ref: string): unknown; write(ref: string, value?: object): void };
export type PublishOutcome = 'published' | 'queued' | 'conflict' | 'failed';
type PublishOperation = { timeoutMs?: number; signal?: AbortSignal };
const publishRetryTimeoutMs = 30 * 60 * 1000;

export class KnowledgeGitError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

const tagger = 'OEP Publisher <publisher@oep.invalid>';
const newRef = () => randomBytes(16).toString('hex');
const imported = (vault: string) => /^(?:oepkb|share)\//.test(vault);

export function credentialInput(username: unknown, token: unknown): GitCredential | undefined {
  if ((username === undefined || username === '') && (token === undefined || token === '')) return;
  if (typeof username !== 'string' || typeof token !== 'string' || !username.trim() || !token || username.length > 200 ||
      token.length > 4096 || /[\u0000-\u001f:]/.test(username) || /[\u0000-\u001f]/.test(token)) {
    throw new KnowledgeGitError('knowledge-git-invalid-input');
  }
  return { username: username.trim(), token };
}

export function readCredential(secrets: Secrets, ref: string | null): GitCredential | undefined {
  if (!ref) return;
  const value = secrets.read(ref) as Partial<GitCredential> | undefined;
  return value && typeof value.username === 'string' && typeof value.token === 'string' ? { username: value.username, token: value.token } : undefined;
}

function dateFieldsInput(value: unknown) {
  if (value === undefined) return {};
  try { return windowPolicy({ version: 1, windowDays: 1, dateFields: value }).dateFields; }
  catch { throw new KnowledgeGitError('knowledge-git-invalid-input'); }
}

export class KnowledgePublisher {
  private readonly busy = new Set<string>();

  private readonly git: GitRunner;
  private readonly root: string;
  private readonly state: KnowledgeGitState;
  private readonly knowledge: KnowledgeStore;
  private readonly secrets: Secrets;
  private readonly context: PortableContext;
  private readonly clock: () => Date;

  constructor(git: GitRunner, root: string, state: KnowledgeGitState, knowledge: KnowledgeStore, secrets: Secrets,
    context: PortableContext, clock: () => Date = () => new Date()) {
    this.git = git;
    this.root = root;
    this.state = state;
    this.knowledge = knowledge;
    this.secrets = secrets;
    this.context = context;
    this.clock = clock;
  }

  private localEdition(vault: string, revision: string) {
    return Boolean(this.context.localEdition?.(vault, revision));
  }

  private repository(vault: string) {
    return join(this.root, 'pub', sha256(vault).slice(0, 16));
  }

  private async ensureRepository(vault: string) {
    const path = this.repository(vault);
    if (!existsSync(join(path, 'HEAD'))) {
      mkdirSync(join(this.root, 'pub'), { recursive: true });
      await this.git.run(['init', '--bare', '--quiet', '--template=', path]);
    }
    return path;
  }

  /** The device's publishing key. The private half stays in protected storage. */
  signer() {
    const current = this.state.signer();
    if (current) return { publicKey: current.publicKey, fingerprint: fingerprint(current.publicKey) };
    return this.regenerateSigner();
  }

  regenerateSigner() {
    if (this.busy.size) throw new KnowledgeGitError('knowledge-git-busy');
    const previous = this.state.signer();
    const created = generateSigner();
    const ref = newRef();
    this.secrets.write(ref, { privateKey: created.privateKey });
    try { this.state.saveSigner(created.publicKey, ref); }
    catch (error) {
      try { this.secrets.write(ref); } catch { /* An unused key has no database reference. */ }
      throw error;
    }
    if (previous) {
      try { this.secrets.write(previous.credentialRef); } catch { /* The previous key is no longer referenced. */ }
    }
    return { publicKey: created.publicKey, fingerprint: created.fingerprint };
  }

  private privateKey() {
    const current = this.state.signer();
    const value = current && this.secrets.read(current.credentialRef) as { privateKey?: unknown } | undefined;
    if (!current || typeof value?.privateKey !== 'string' || signerPublicKey(value.privateKey) !== current.publicKey) {
      throw new KnowledgeGitError('knowledge-git-signing-key');
    }
    return value.privateKey;
  }

  private eligible(vault: string) {
    if (!identifier.test(vault) || imported(vault)) throw new KnowledgeGitError('knowledge-git-not-eligible');
    const snapshot = this.knowledge.snapshot(vault);
    if (!snapshot) throw new KnowledgeGitError('knowledge-git-not-eligible');
    return snapshot;
  }

  view(vault: string) {
    const snapshot = this.eligible(vault);
    const settings = this.state.publisher(vault);
    const revision = snapshot.publication.revision;
    const cardTypes = [...new Set(snapshot.cards.map(({ type }) => type))].sort();
    const fields = Object.fromEntries(cardTypes.map(type => [type, [...new Set(snapshot.cards.filter(card => card.type === type)
      .flatMap(card => Object.keys(card.fields)))].sort()]));
    return {
      available: this.git.available, revision, cardTypes, fields, localEdition: this.localEdition(vault, revision),
      signer: this.state.signer() ? { fingerprint: fingerprint(this.state.signer()!.publicKey), publicKey: this.state.signer()!.publicKey } : null,
      settings: settings ? { remoteUrl: settings.remoteUrl, hasCredential: Boolean(settings.credentialRef), windowDays: settings.windowDays,
        dateFields: settings.dateFields, repositoryId: settings.repositoryId } : null,
      editions: settings ? this.state.editions(vault).slice(0, 10).map(({ revision, commit, state, sequence, preparedAt, publishedAt, error }) =>
        ({ revision, commit, state, sequence, preparedAt, publishedAt, error })) : [],
    };
  }

  /**
   * Enables or updates Git publishing for a local knowledge base. A confidential label no longer refuses it (owner
   * directive, DECISIONS 2026-11-30; replaces D6): classification is enforced outside OEP.
   */
  configure(vault: string, input: Record<string, unknown>) {
    this.eligible(vault);
    const remoteUrl = input.remoteUrl === undefined || input.remoteUrl === '' ? null : remoteLocation(input.remoteUrl);
    if (remoteUrl === undefined) throw new KnowledgeGitError('knowledge-git-invalid-remote');
    const windowDays = input.windowDays === undefined ? defaultWindowDays : input.windowDays;
    if (typeof windowDays !== 'number' || !Number.isInteger(windowDays) || windowDays < 1 || windowDays > 365) {
      throw new KnowledgeGitError('knowledge-git-invalid-window');
    }
    const dateFields = dateFieldsInput(input.dateFields);
    const credential = credentialInput(input.username, input.token);
    const current = this.state.publisher(vault);
    let credentialRef = current?.credentialRef ?? null;
    if (credential || input.clearCredential === true) {
      if (credentialRef) this.secrets.write(credentialRef);
      credentialRef = null;
    }
    if (credential) {
      credentialRef = newRef();
      this.secrets.write(credentialRef, credential);
    }
    this.signer();
    this.state.savePublisher({ vault, repositoryId: current?.repositoryId ?? 'oep-kb-' + randomUUID(), epoch: current?.epoch ?? 1,
      remoteUrl, credentialRef, windowDays, dateFields });
    return this.view(vault);
  }

  disable(vault: string) {
    const current = this.state.publisher(vault);
    if (current?.credentialRef) this.secrets.write(current.credentialRef);
    this.state.removePublisher(vault);
    return { disabled: true };
  }

  /**
   * Saves the active reviewed edition as a local Git commit when publishing is enabled and it is not
   * committed yet. Called after a review is published locally and before Git views are shown.
   */
  async prepare(vault: string) {
    const settings = this.state.publisher(vault);
    const snapshot = settings && !imported(vault) && this.knowledge.snapshot(vault);
    if (!settings || !snapshot || this.busy.has(vault)) return;
    const revision = snapshot.publication.revision;
    const existing = this.state.edition(vault, revision);
    if (existing) return existing;
    // A local edition stays on this OEP until the owner publishes its review.
    if (this.localEdition(vault, revision)) return;
    this.busy.add(vault);
    try {
      const preparedAt = this.clock().toISOString();
      let portable: Buffer;
      try {
          portable = this.knowledge.exportPortable(vault, revision, { domains: this.context.domains(vault), exportedAt: preparedAt,
            secret: this.context.secret, benchmarkScore: this.context.benchmarkScore?.(vault, revision) });
      } catch (error) {
        if (error instanceof PortableError) throw new KnowledgeGitError(error.code);
        throw error;
      }
      const previous = this.state.lastPublished(vault);
      const projected = projectEdition(portable, { repositoryId: settings.repositoryId, epoch: settings.epoch,
        previousRevision: previous?.revision ?? null, review: null,
        policy: { version: 1, windowDays: settings.windowDays, dateFields: settings.dateFields } });
      const gitDir = await this.ensureRepository(vault);
      const ref = 'refs/oep/prepared/' + sha256(revision).slice(0, 32);
      const seconds = Math.floor(Date.parse(preparedAt) / 1000);
      const message = Buffer.from(`OEP knowledge edition\n\npayload: ${projected.manifest.payloadSha256}\n`);
      const chunks: Buffer[] = [Buffer.from(`reset ${ref}\ncommit ${ref}\nauthor ${tagger} ${seconds} +0000\ncommitter ${tagger} ${seconds} +0000\n` +
        `data ${message.length}\n`), message, Buffer.from(`\n${previous ? `from ${previous.commit}\n` : ''}deleteall\n`)];
      for (const [path, data] of [...projected.files].sort(([a], [b]) => (a < b ? -1 : Number(a > b)))) {
        chunks.push(Buffer.from(`M 100644 inline ${path}\ndata ${data.length}\n`), data, Buffer.from('\n'));
      }
      chunks.push(Buffer.from('done\n'));
      await this.git.run(['fast-import', '--quiet', '--done', '--force'], { gitDir, input: Buffer.concat(chunks) });
      const commit = await this.git.text(['rev-parse', '--verify', ref + '^{commit}'], { gitDir });
      // Read the committed tree back and verify it before reporting "Committed locally".
      reconstructEdition(await readTree(this.git, gitDir, commit), projected.manifestSha256);
      this.state.saveEdition({ vault, revision, commit, parent: previous?.commit ?? null, manifestSha256: projected.manifestSha256,
        payloadSha256: projected.manifest.payloadSha256, preparedAt });
      return this.state.edition(vault, revision);
    } finally { this.busy.delete(vault); }
  }

  private async remoteState(url: string, credential: GitCredential | undefined, gitDir: string, operation: PublishOperation) {
    const listing = await this.git.text(['ls-remote', '--', url, publishedRef, 'refs/tags/oep-release/*'],
      { gitDir, credential, localTransport: localGitRemote(url), ...operation });
    const refs = new Map(listing.split('\n').filter(Boolean).map(line => {
      const [oid, name] = line.split('\t');
      return [name, oid] as const;
    }));
    const sequences = [...refs.keys()].flatMap(name => /^refs\/tags\/oep-release\/([1-9]\d*)$/.exec(name)?.[1] ?? []).map(Number);
    return { head: refs.get(publishedRef) ?? null, sequence: sequences.length ? Math.max(...sequences) : 0, refs };
  }

  /** Signs and pushes one committed edition after an explicit owner action. */
  async publish(vault: string, revision: string, operation: PublishOperation = {}): Promise<{ outcome: PublishOutcome; sequence?: number; error?: string }> {
    const settings = this.state.publisher(vault);
    const edition = settings && this.state.edition(vault, revision);
    if (!settings || !edition || edition.state === 'superseded' || edition.state === 'published') {
      throw new KnowledgeGitError('knowledge-git-not-ready');
    }
    if (!settings.remoteUrl) throw new KnowledgeGitError('knowledge-git-no-remote');
    if (this.knowledge.snapshot(vault)?.publication.revision !== revision) throw new KnowledgeGitError('knowledge-git-stale');
    if (this.busy.has(vault)) throw new KnowledgeGitError('knowledge-git-busy');
    this.busy.add(vault);
    try {
      const gitDir = await this.ensureRepository(vault);
      const credential = readCredential(this.secrets, settings.credentialRef);
      const previous = this.state.lastPublished(vault);
      let remote;
      try { remote = await this.remoteState(settings.remoteUrl, credential, gitDir, operation); }
      catch (error) { return this.failed(vault, revision, error); }
      const expectedSequence = previous?.sequence ?? 0;
      if (remote.head !== edition.parent || remote.sequence !== expectedSequence) {
        // A lost acknowledgement of this exact release is success.
        if (edition.tag && edition.sequence && remote.head === edition.commit && remote.refs.get(releaseRef(edition.sequence)) === edition.tag) {
          return this.accepted(vault, revision, edition.sequence, gitDir, edition.commit);
        }
        this.state.updateEdition(vault, revision, { state: 'conflict', error: 'remote-changed' });
        return { outcome: 'conflict', error: 'remote-changed' };
      }
      const sequence = expectedSequence + 1;
      let tag = edition.sequence === sequence ? edition.tag : null;
      if (tag) {
        const signer = this.state.signer();
        if (!signer) throw new KnowledgeGitError('knowledge-git-signing-key');
        const raw = await this.git.run(['cat-file', 'tag', tag], { gitDir });
        try { verifyTag(raw, signer.publicKey); }
        catch (error) {
          if (!(error instanceof GitEditionError) || error.code !== 'knowledge-git-signature') throw error;
          // Re-sign a queued release after rotation, once the remote checks rule out an earlier successful push.
          tag = null;
        }
      }
      if (!tag) {
        const signedAt = new Date(Math.floor(this.clock().getTime() / 1000) * 1000).toISOString();
        const privateKey = this.privateKey();
        const annotation = releaseAnnotation({ repositoryId: settings.repositoryId, epoch: settings.epoch, sequence,
          previousHead: edition.parent, revision, manifestSha256: edition.manifestSha256, payloadSha256: edition.payloadSha256,
          signingKey: fingerprint(signerPublicKey(privateKey)), signedAt });
        tag = await this.git.text(['mktag'], { gitDir, input: signedTag(edition.commit, annotation, privateKey) });
        if (!isObjectId(tag)) throw new GitEditionError('knowledge-git-invalid', 'tag');
        await this.git.run(['update-ref', releaseRef(sequence), tag], { gitDir });
        // Persist the pinned signed release before sending it.
        this.state.updateEdition(vault, revision, { state: 'queued', sequence, tag, publishedAt: signedAt, error: null });
      }
      try {
        await this.git.run(['push', '--atomic', '--porcelain', '--no-verify', ...this.git.receivePack(settings.remoteUrl),
          `--force-with-lease=${publishedRef}:${edition.parent ?? ''}`,
          '--', settings.remoteUrl, `${edition.commit}:${publishedRef}`, `${releaseRef(sequence)}:${releaseRef(sequence)}`],
        { gitDir, credential, localTransport: localGitRemote(settings.remoteUrl), ...operation });
      } catch (error) {
        if (operation.signal?.aborted) return this.failed(vault, revision, error);
        try {
          const after = await this.remoteState(settings.remoteUrl, credential, gitDir, operation);
          if (after.head === edition.commit && after.refs.get(releaseRef(sequence)) === tag) {
            return this.accepted(vault, revision, sequence, gitDir, edition.commit);
          }
        } catch { /* keep the push failure */ }
        return this.failed(vault, revision, error);
      }
      return this.accepted(vault, revision, sequence, gitDir, edition.commit);
    } finally { this.busy.delete(vault); }
  }

  private async accepted(vault: string, revision: string, sequence: number, gitDir: string, commit: string) {
    await this.git.run(['update-ref', publishedRef, commit], { gitDir });
    this.state.updateEdition(vault, revision, { state: 'published', sequence, error: null });
    return { outcome: 'published' as const, sequence };
  }

  private failed(vault: string, revision: string, error: unknown) {
    const reason = error instanceof GitError ? error.reason : 'failed';
    if (reason === 'rejected') {
      this.state.updateEdition(vault, revision, { state: 'conflict', error: 'remote-changed' });
      return { outcome: 'conflict' as const, error: 'remote-changed' };
    }
    // Offline and transient failures stay queued with the same signed release and retry automatically.
    const queued = reason === 'offline' || reason === 'busy';
    this.state.updateEdition(vault, revision, { state: queued ? 'queued' : 'failed', error: reason });
    return { outcome: queued ? 'queued' as const : 'failed' as const, error: reason };
  }

  /** Retries queued pushes, e.g. after the device comes back online. */
  async retryQueued() {
    for (const settings of this.state.publishers()) {
      const queued = this.state.editions(settings.vault).find(({ state, error }) => state === 'queued' && (error === 'offline' || error === 'busy'));
      if (!queued) continue;
      try { await this.publish(settings.vault, queued.revision, { timeoutMs: publishRetryTimeoutMs }); } catch { /* reported in the view */ }
    }
  }
}
