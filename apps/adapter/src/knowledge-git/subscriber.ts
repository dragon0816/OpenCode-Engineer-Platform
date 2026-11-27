// Reader side of Git knowledge-base publishing (LAN pilot).
// Fetches only the publication branch and release tags into an isolated local repository, verifies
// the pinned publisher signature, the release chain, the commit ancestry and every file digest, and
// only then imports and activates the edition in one knowledge-database transaction.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { GitEditionError, publishedRef, reconstructEdition, verifyTag, type ReleaseAnnotation } from '../../../../packages/knowledge/src/git/edition.ts';
import { fingerprint, parsePublicKey } from '../../../../packages/knowledge/src/git/sshsig.ts';
import { PortableError } from '../../../../packages/knowledge/src/portable.ts';
import type { KnowledgeStore } from '../../../../packages/knowledge/src/store.ts';
import { GitError, remoteLocation, type GitRunner } from './git.ts';
import { credentialInput, KnowledgeGitError, readCredential, type Secrets } from './publisher.ts';
import type { KnowledgeGitState, SubscriptionRow } from './state.ts';
import { commitParents, isObjectId, readTree } from './tree.ts';

export const pollIntervalMs = 2 * 60 * 1000;
export const offlineLeaseMs = 7 * 24 * 60 * 60 * 1000;

/**
 * Share Platform catalog binding (not implemented in the LAN pilot). A later release resolves a
 * catalog entry to its approved origin, repository identity and platform-signed publisher registry,
 * then calls `subscribe` with those values. See docs/design/KB_GIT_PUBLISHING.md §4.1 and §5.
 */
export interface KnowledgeCatalogBinding {
  resolve(entryId: string): Promise<{ url: string; publicKey: string; repositoryId: string; epoch: number }>;
}

export const noCatalogBinding: KnowledgeCatalogBinding = {
  resolve: () => Promise.reject(new KnowledgeGitError('knowledge-git-catalog-unavailable')),
};

type Release = { tag: string; commit: string; annotation: ReleaseAnnotation };

export class KnowledgeSubscriber {
  private readonly running = new Map<string, Promise<unknown>>();

  private readonly git: GitRunner;
  private readonly root: string;
  private readonly state: KnowledgeGitState;
  private readonly knowledge: KnowledgeStore;
  private readonly secrets: Secrets;
  private readonly readers: (vault: string) => string[];
  private readonly clock: () => number;
  readonly catalog: KnowledgeCatalogBinding;

  constructor(git: GitRunner, root: string, state: KnowledgeGitState, knowledge: KnowledgeStore, secrets: Secrets,
    readers: (vault: string) => string[], clock: () => number = Date.now, catalog: KnowledgeCatalogBinding = noCatalogBinding) {
    this.git = git;
    this.root = root;
    this.state = state;
    this.knowledge = knowledge;
    this.secrets = secrets;
    this.readers = readers;
    this.clock = clock;
    this.catalog = catalog;
  }

  private repository(id: string) {
    // Short folder names keep Git object paths well inside the Windows path limit.
    return join(this.root, 'subs', id.slice(0, 16));
  }

  async subscribe(input: Record<string, unknown>) {
    const url = remoteLocation(input.url);
    if (!url) throw new KnowledgeGitError('knowledge-git-invalid-remote');
    let publicKey: string;
    try { publicKey = parsePublicKey(String(input.publicKey ?? '')).line; }
    catch { throw new KnowledgeGitError('knowledge-git-invalid-key'); }
    if (input.fingerprint !== undefined && input.fingerprint !== fingerprint(publicKey)) throw new KnowledgeGitError('knowledge-git-invalid-key');
    const credential = credentialInput(input.username, input.token);
    if (this.state.subscriptions().some(row => row.url === url && row.signerKey === publicKey)) throw new KnowledgeGitError('knowledge-git-duplicate');
    const id = randomBytes(16).toString('hex');
    let credentialRef: string | null = null;
    if (credential) {
      credentialRef = randomBytes(16).toString('hex');
      this.secrets.write(credentialRef, credential);
    }
    this.state.addSubscription({ id, url, signerKey: publicKey, credentialRef });
    await this.check(id);
    return this.view(id);
  }

  async unsubscribe(id: string) {
    const row = this.state.subscription(id);
    if (!row) throw new KnowledgeGitError('knowledge-git-not-found');
    await this.running.get(id)?.catch(() => undefined);
    const active = row.vault ? this.knowledge.gitEditions(id).find(edition => edition.active) : undefined;
    if (active) this.knowledge.removePublishedImport(active.vault, active.revision);
    if (row.credentialRef) this.secrets.write(row.credentialRef);
    this.state.removeSubscription(id);
    rmSync(this.repository(id), { recursive: true, force: true });
    return { removed: true };
  }

  setAutoFollow(id: string, agents: unknown) {
    if (!this.state.subscription(id)) throw new KnowledgeGitError('knowledge-git-not-found');
    if (!Array.isArray(agents) || agents.length > 100 || agents.some(agent => typeof agent !== 'string' || !/^[\w.-]{1,128}$/.test(agent))) {
      throw new KnowledgeGitError('knowledge-git-invalid-input');
    }
    this.state.setAutoFollow(id, agents as string[]);
    return this.view(id);
  }

  view(id: string) {
    const row = this.state.subscription(id);
    if (!row) throw new KnowledgeGitError('knowledge-git-not-found');
    const current = this.knowledge.gitEditions(id)[0];
    const leaseExpiresAt = row.verifiedAt === null ? null : row.verifiedAt + offlineLeaseMs;
    return { id: row.id, url: row.url, fingerprint: fingerprint(row.signerKey), title: row.title, vault: row.vault,
      state: row.state, error: row.error, checkedAt: row.checkedAt, verifiedAt: row.verifiedAt, publishedAt: row.publishedAt,
      sequence: row.sequence, offline: row.state === 'offline' || row.state === 'expired', leaseExpiresAt,
      autoFollow: row.autoFollow, revision: current?.revision ?? null, modelEnabled: current?.modelEnabled ?? false,
      active: current?.active ?? false, windowDays: current?.policy.windowDays ?? null, hasCredential: Boolean(row.credentialRef) };
  }

  list() {
    return this.state.subscriptions().map(row => this.view(row.id));
  }

  /** Checks one subscription. Concurrent checks of the same subscription share one run. */
  check(id: string) {
    const existing = this.running.get(id);
    if (existing) return existing;
    const run = this.checkOnce(id).finally(() => this.running.delete(id));
    this.running.set(id, run);
    return run;
  }

  async checkAll() {
    for (const row of this.state.subscriptions()) {
      try { await this.check(row.id); } catch { /* recorded on the subscription */ }
    }
  }

  private async checkOnce(id: string) {
    const row = this.state.subscription(id);
    if (!row) throw new KnowledgeGitError('knowledge-git-not-found');
    const now = this.clock();
    const gitDir = this.repository(id);
    try {
      if (!existsSync(join(gitDir, 'HEAD'))) {
        mkdirSync(join(this.root, 'subs'), { recursive: true });
        await this.git.run(['init', '--bare', '--quiet', '--template=', gitDir]);
      }
      // Fetch only the publication branch and release tags into a private namespace.
      await this.git.run(['fetch', '--no-tags', '--force', '--prune', '--no-write-fetch-head', '--', row.url,
        `+${publishedRef}:refs/oep/head`, '+refs/tags/oep-release/*:refs/oep/tags/*'],
      { gitDir, credential: readCredential(this.secrets, row.credentialRef) });
    } catch (error) {
      const reason = error instanceof GitError ? error.reason : 'failed';
      const state = reason === 'auth' ? 'blocked' : reason === 'not-found' && row.sequence === null ? 'pending' : 'offline';
      this.state.updateSubscription(id, { checkedAt: now, state, error: reason });
      this.enforceLease(id, now);
      return this.view(id);
    }
    try {
      await this.verifyAndImport(row, gitDir, now);
    } catch (error) {
      const code = error instanceof GitEditionError || error instanceof KnowledgeGitError ? error.code :
        error instanceof PortableError ? (error.code === 'knowledge-import-changed' ? 'knowledge-git-rollback' : error.code) :
          error instanceof GitError ? 'knowledge-git-invalid' : 'knowledge-git-invalid';
      // Keep the previously verified edition; the offline lease keeps counting from the last verification.
      this.state.updateSubscription(id, { checkedAt: now, state: 'blocked', error: code });
      this.enforceLease(id, now);
    }
    return this.view(id);
  }

  private enforceLease(id: string, now: number) {
    const row = this.state.subscription(id);
    if (!row?.vault || row.verifiedAt === null || now - row.verifiedAt <= offlineLeaseMs) return;
    this.knowledge.suspendGitVault(row.vault);
    this.state.updateSubscription(id, { state: 'expired' });
  }

  private async release(gitDir: string, tags: Map<number, { tag: string; peeled: string }>, sequence: number, publicKey: string): Promise<Release> {
    const entry = tags.get(sequence);
    if (!entry) throw new GitEditionError('knowledge-git-signature', 'missing release');
    const raw = await this.git.run(['cat-file', 'tag', entry.tag], { gitDir });
    const verified = verifyTag(raw, publicKey);
    if (verified.commit !== entry.peeled || verified.annotation.sequence !== sequence) throw new GitEditionError('knowledge-git-invalid', 'release binding');
    const parents = await commitParents(this.git, gitDir, verified.commit);
    if (parents.length !== (verified.annotation.previousHead ? 1 : 0) || parents[0] !== (verified.annotation.previousHead ?? undefined)) {
      throw new GitEditionError('knowledge-git-invalid', 'ancestry');
    }
    return { tag: entry.tag, ...verified };
  }

  private async verifyAndImport(row: SubscriptionRow, gitDir: string, now: number) {
    const head = await this.git.text(['rev-parse', '--verify', 'refs/oep/head^{commit}'], { gitDir });
    if (!isObjectId(head)) throw new GitEditionError('knowledge-git-invalid', 'head');
    const listing = await this.git.text(['for-each-ref', '--format=%(refname) %(objecttype) %(objectname) %(*objectname)', 'refs/oep/tags/'], { gitDir });
    const tags = new Map<number, { tag: string; peeled: string }>();
    for (const line of listing.split('\n').filter(Boolean)) {
      const match = /^refs\/oep\/tags\/([1-9]\d{0,15}) tag ([a-f0-9]{40,64}) ([a-f0-9]{40,64})$/.exec(line);
      // Lightweight or malformed release tags are ignored; the head must be covered by a signed tag.
      if (match) tags.set(Number(match[1]), { tag: match[2], peeled: match[3] });
    }
    const headRelease = [...tags].filter(([, entry]) => entry.peeled === head).map(([sequence]) => sequence);
    if (headRelease.length !== 1) throw new GitEditionError('knowledge-git-signature', 'unsigned head');
    const latest = await this.release(gitDir, tags, headRelease[0], row.signerKey);
    const { annotation } = latest;
    if (row.repositoryId !== null && (annotation.repositoryId !== row.repositoryId || annotation.epoch !== row.epoch)) {
      throw new GitEditionError('knowledge-git-invalid', 'repository identity');
    }
    const known = this.knowledge.gitEditions(row.id)[0];
    if (known && annotation.sequence < known.sequence) throw new KnowledgeGitError('knowledge-git-rollback');
    if (known && annotation.sequence === known.sequence && head !== known.commit) throw new KnowledgeGitError('knowledge-git-rollback');
    if (known && annotation.sequence > known.sequence) {
      // Verify every intervening release back to the last verified one.
      let current = latest;
      while (current.annotation.sequence > known.sequence + 1) {
        const previous = await this.release(gitDir, tags, current.annotation.sequence - 1, row.signerKey);
        if (previous.commit !== current.annotation.previousHead || previous.annotation.repositoryId !== annotation.repositoryId ||
            previous.annotation.epoch !== annotation.epoch) throw new GitEditionError('knowledge-git-invalid', 'release chain');
        current = previous;
      }
      if (current.annotation.previousHead !== known.commit) throw new GitEditionError('knowledge-git-invalid', 'release chain');
    }
    const { manifest, portable, snapshot } = reconstructEdition(await readTree(this.git, gitDir, head), annotation.manifestSha256);
    if (manifest.repositoryId !== annotation.repositoryId || manifest.epoch !== annotation.epoch ||
        manifest.revision !== annotation.revision || manifest.payloadSha256 !== annotation.payloadSha256) {
      throw new GitEditionError('knowledge-git-invalid', 'manifest binding');
    }
    const readers = row.vault ? this.readers(row.vault) : [];
    // D7: every new edition needs model consent again unless the owner enabled auto-follow for every assistant that reads it.
    const modelConsent = row.autoFollow.length > 0 && readers.length > 0 && readers.every(agent => row.autoFollow.includes(agent));
    const result = this.knowledge.importGitEdition(portable, `${annotation.repositoryId}#${annotation.sequence}`, {
      subscription: row.id, sequence: annotation.sequence, commit: head, tag: latest.tag, manifestSha256: annotation.manifestSha256,
      publishedAt: annotation.signedAt, policy: manifest.policy, modelConsent });
    this.state.updateSubscription(row.id, { repositoryId: annotation.repositoryId, epoch: annotation.epoch, vault: result.id,
      title: snapshot.vault.title, sequence: annotation.sequence, head, publishedAt: annotation.signedAt, verifiedAt: now,
      checkedAt: now, state: 'current', error: null });
  }
}
