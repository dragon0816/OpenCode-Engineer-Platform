import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, normalize, parse } from 'node:path';
import { defaultWindowDays, GitEditionError, projectEdition } from '../../../../packages/knowledge/src/git/edition.ts';
import { PortableError, readPortable } from '../../../../packages/knowledge/src/portable.ts';
import { identifier, sha256, type Snapshot } from '../../../../packages/knowledge/src/snapshot.ts';
import type { KnowledgeStore } from '../../../../packages/knowledge/src/store.ts';
import type { DocumentExtraction } from '../bi/document-extraction.ts';
import type { PortableContext } from '../http/knowledge-portable.ts';
import { GitError, GitRunner, type GitCredential } from '../knowledge-git/git.ts';
import { windowsCredentials } from '../runs/custom-mcp-credentials.ts';
import { projectCredential } from '../runs/project-repository.ts';
import { WorkspacePathError } from '../runs/workspace.ts';
import { editionAttachmentTargets } from '../knowledge-attachments/targets.ts';
import { observedFolder, readFolder, readPackage, SourceError, stageFolder } from './folder.ts';
import { AttachmentSecretError, gitBranch, SourceDivergence, SourceGit, sourceRemote, type CompanionBundle, type EditionFolder } from './git.ts';
import { projectAttachments, type AttachmentBinding } from '../../../../packages/knowledge/src/bi/attachments.ts';
import type { AttachmentStore } from '../knowledge-attachments/store.ts';
import { OpenLab, type CredentialStore, type ManagedSource } from './openlab.ts';
import type { ServiceConnection } from '../knowledge-service/connection.ts';
import { CertificateOffer, type Repository, ServiceFailure } from './openlab-client.ts';

export const kbSourcesPlugin = 'oep.kb-sources';
export const sourceVaultPrefix = 'kb-src-';
const bindingId = /^[a-f0-9-]{36}$/;

type FolderSource = { kind: 'local' | 'sharepoint'; path: string; library?: string };
type GitSource = { kind: 'git'; remote?: string; account?: string };
type Source = FolderSource | GitSource;
type Binding = (Source | ManagedSource) & { sourceId: string; kbId: string; vault: string; observed?: string };
type Receipt = Source & { sourceId: string; kbId: string; importedAt: string; digest: string; revision: string; branch?: string; commit?: string };
type Candidate = { portable: Buffer; snapshot: Snapshot; kbId: string; digest: string; branch?: string; commit?: string };

function inputString(value: unknown, max: number) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\x00-\x1f\x7f]/.test(value)) throw new SourceError('invalid-input');
  return value.trim();
}

function folderSource(input: Record<string, unknown>): FolderSource {
  const path = normalize(inputString(input.path, 2048));
  if (!isAbsolute(path) || path === parse(path).root || /^\\\\[?.]\\/.test(path)) throw new SourceError('invalid-input');
  return input.kind === 'sharepoint' ? { kind: 'sharepoint', path, library: inputString(input.library, 200) } : { kind: 'local', path };
}

const origin = (remote: string) => new URL(remote).origin;
const credentialName = (remote: string, account: string) => 'OEP_KB_GIT_' + sha256(origin(remote) + '\0' + account).toUpperCase();
export const credentialManager: CredentialStore = {
  read: (name) => windowsCredentials({ git: name }, false).readCredentials(['git']).git,
  write: (name, value) => windowsCredentials({ git: name }, false).writeCredential('git', value),
  delete: (name) => windowsCredentials({ git: name }, false).writeCredential('git', null),
};

type PublishStep = 'check' | 'save' | 'commit' | 'push';
/** Where an automatic save, commit and push stopped, with the branch and the commit made before it stopped. */
export class PublishStepError extends Error {
  readonly step: PublishStep;
  readonly branch?: string;
  readonly committed?: string;
  constructor(step: PublishStep, cause: unknown, branch?: string, committed?: string) {
    super('publish ' + step, { cause });
    this.step = step;
    this.branch = branch;
    this.committed = committed;
  }
}

/** The commit message of an automatic publish: the edition number and the knowledge base's name on the service. */
export function publishMessage(version: unknown, name: string, revision: string) {
  const title = name.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 200);
  const edition = Number.isSafeInteger(version) && (version as number) > 0 && (version as number) < 1e9 ? 'v' + version : revision.slice(0, 12);
  return 'Publish ' + edition + (title ? ' of ' + title : '');
}

export function sourceFailure(error: unknown): Record<string, unknown> & { issue: string } {
  if (error instanceof PublishStepError) {
    return { ...sourceFailure(error.cause), publishStep: error.step, ...(error.branch && { branch: error.branch }),
      ...(error.committed && { committed: error.committed }) };
  }
  if (error instanceof CertificateOffer) return { issue: error.issue, fingerprint: error.fingerprint,
    ...(error.previous !== undefined && { previous: error.previous }),
    ...(error.issuer !== undefined && { issuer: error.issuer }), ...(error.origin !== undefined && { origin: error.origin }) };
  if (error instanceof SourceDivergence) return { issue: error.issue, comparison: error.comparison };
  if (error instanceof AttachmentSecretError) return { issue: error.issue, attachment: error.attachment };
  // The address and port the person typed, the step and the server's own safe error text, so the message can name
  // what OEP tried and where it stopped. Nothing else of the request.
  if (error instanceof ServiceFailure) return { issue: error.issue, address: error.address, port: error.port, step: error.step,
    ...(error.status && { status: error.status }), ...(error.detail && { detail: error.detail }) };
  if (error instanceof SourceError) return { issue: error.issue, ...(error.file && { file: error.file }) };
  if (error instanceof PortableError) return { issue: error.code };
  if (error instanceof GitError) return { issue: error.reason === 'git-missing' ? error.reason : 'git-' + error.reason };
  if (error instanceof DOMException && error.name === 'AbortError') return { issue: 'git-cancelled' };
  // A time limit that ran out without an address attached; never the generic message (field report 2026-12-11).
  if (error instanceof DOMException && error.name === 'TimeoutError') return { issue: 'service-timeout' };
  if (error instanceof WorkspacePathError || error instanceof GitEditionError || error instanceof SyntaxError) return { issue: 'invalid-folder' };
  if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return { issue: 'incomplete' };
  return { issue: 'operation-failed' };
}

/**
 * `sourceFailure` for a request the person made, which also writes one line to the adapter log: the issue code and,
 * for a Knowledge Server, the step and the host:port tried; for an unexpected error its class and system code. Never
 * a token, ticket, path or message text.
 */
export function reportSourceFailure(reported: unknown) {
  const failure = sourceFailure(reported);
  const error = reported instanceof PublishStepError ? reported.cause : reported;
  let line = 'Knowledge source request failed: code=' + failure.issue +
    (reported instanceof PublishStepError ? ' publish-step=' + reported.step : '');
  if (error instanceof ServiceFailure) {
    line += ` step=${error.step} address=${error.address}:${error.port}` + (error.status ? ` status=${error.status}` : '');
  } else if (failure.issue === 'operation-failed') {
    const code = (error as { code?: unknown } | undefined)?.code;
    line += ' error=' + (error instanceof Error ? error.name : typeof error) +
      (typeof code === 'string' && /^[A-Z0-9_]{1,40}$/.test(code) ? ' system=' + code : '');
  }
  console.warn(line);
  return failure;
}

const sameBinding = (a: AttachmentBinding, b: AttachmentBinding) =>
  a.repositoryId === b.repositoryId && a.revision === b.revision && a.payloadSha256 === b.payloadSha256;

/** Attachment targets that exist in an edition: its cards, its categories and the whole-base Dashboard. */
function editionTargets({ snapshot, portable }: EditionFolder) {
  return editionAttachmentTargets(snapshot, readPortable(portable).domains);
}

export class KnowledgeSources {
  private readonly root: string;
  private readonly checkouts: string;
  private readonly git: GitRunner;
  private readonly active = new Set<string>();

  private readonly knowledge: KnowledgeStore;
  private readonly portable: PortableContext;
  private readonly credentials: CredentialStore;
  readonly openLab: OpenLab;
  #attachments?: AttachmentStore;

  /** `connection` is core's knowledge-service connection (design KNOWLEDGE_PIPELINE_APP §3.5), shared with the Knowledge app. */
  constructor(dataRoot: string, knowledge: KnowledgeStore, portable: PortableContext, credentials: CredentialStore = credentialManager,
    connection?: ServiceConnection) {
    this.knowledge = knowledge;
    this.portable = portable;
    this.credentials = credentials;
    this.root = join(dataRoot, 'plugin-data', kbSourcesPlugin, 'sources');
    this.checkouts = join(this.root, 'c');
    this.git = new GitRunner(this.root, { authoring: true, checkouts: this.checkouts });
    this.openLab = new OpenLab(this.root, knowledge, credentials, (id, repo, signal) => this.checkout(id, signal, repo), sourceFailure,
      connection);
  }

  /** HTML attachments travel with Git and Knowledge Service publishing as a companion branch (DECISIONS 2026-12-08). */
  set attachments(store: AttachmentStore | undefined) {
    this.#attachments = store;
    this.openLab.attachments = store;
  }

  /**
   * The companion bundle to publish with an edition: the remote's attachments with this computer's changes on top
   * (DECISIONS 2026-12-08, review follow-up). A computer without attachment data for the edition, for example another
   * author or a reinstalled OEP, keeps the remote's attachments and carries them to the new edition. Only an explicit
   * "remove all" publishes an empty bundle over attachments the remote has.
   */
  private companion(vault: string): CompanionBundle | undefined {
    const store = this.#attachments;
    if (!store) return;
    return (edition, remote) => {
      const { manifest } = edition;
      const binding: AttachmentBinding = { repositoryId: manifest.repositoryId, revision: manifest.revision, payloadSha256: manifest.payloadSha256 };
      const local = store.changes(vault, manifest.revision, review => this.knowledge.reviewStatus(review)?.publication);
      const owned = local.changed.length > 0 || local.removed.length > 0 || local.removedAll;
      const merged = new Map(local.removedAll ? [] : (remote?.items ?? []).map(item => [item.target, item]));
      for (const target of local.removed) merged.delete(target);
      for (const item of local.changed) merged.set(item.target, item);
      const live = editionTargets(edition);
      const items = [...merged.values()].filter(({ target }) => live(target));
      const settle = () => store.settle(vault, local, items);
      // Nothing changed here: leave the remote as it is (absent, unreadable, or already this edition's bundle).
      if (!owned && (!remote?.binding || sameBinding(remote.binding, binding))) return remote?.binding ? { send: [], settle } : undefined;
      if (!remote && !items.length) return { send: [], settle };
      const sent = new Set((remote?.items ?? []).map(item => item.name + '\0' + sha256(item.bytes)));
      return { files: projectAttachments(binding, items), send: items.filter(item => !sent.has(item.name + '\0' + sha256(item.bytes))), settle };
    };
  }

  private checkout(id: string, signal?: AbortSignal, repo?: Pick<Repository, 'kbId' | 'kind'>) {
    mkdirSync(this.checkouts, { recursive: true });
    return new SourceGit(this.git, join(this.checkouts, id.slice(0, 16)), this.portable.secret, signal, repo);
  }

  private bindingPath(vault: string) {
    if (!vault.startsWith(sourceVaultPrefix) || !bindingId.test(vault.slice(sourceVaultPrefix.length))) throw new SourceError('invalid-input');
    return join(this.root, vault + '.json');
  }

  binding(vault: string): Binding | undefined {
    if (!vault.startsWith(sourceVaultPrefix) || !bindingId.test(vault.slice(sourceVaultPrefix.length))) return;
    const path = this.bindingPath(vault);
    return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as Binding : undefined;
  }

  private save(binding: Binding) {
    mkdirSync(this.root, { recursive: true });
    const path = this.bindingPath(binding.vault);
    const temp = path + '.' + randomUUID() + '.tmp';
    try {
      writeFileSync(temp, JSON.stringify(binding), { flag: 'wx' });
      renameSync(temp, path);
    } finally { rmSync(temp, { force: true }); }
  }

  private authorEdition(vault: string) {
    const revision = this.knowledge.snapshot(vault)?.publication.revision;
    return revision && !this.portable.localEdition?.(vault, revision) ? revision : undefined;
  }

  private gitSource(input: Record<string, unknown>, requireRemote = true): GitSource {
    const remote = input.remote ? sourceRemote(input.remote) : undefined;
    if (!remote && (requireRemote || input.remote)) throw new SourceError('git-remote');
    if (input.username || input.token) {
      if (!remote?.startsWith('https://')) throw new SourceError('git-credentials');
      const account = inputString(input.username, 200);
      if (account.includes(':')) throw new SourceError('git-credentials');
      if (input.token) {
        const credential = projectCredential(account, input.token);
        if (!credential || Buffer.byteLength(credential.token) > 2560) throw new SourceError('git-credentials');
        this.credentials.write(credentialName(remote, account), credential.token);
      }
      return { kind: 'git', remote, account };
    }
    return { kind: 'git', remote };
  }

  /**
   * The Git token of a source, kept under the credential name gitSource() uses. A page with its own code never sees the
   * value: OEP's secret entry stores it here and the page learns only whether one is set (§3.2).
   */
  gitCredential(action: 'status' | 'store' | 'clear', input: Record<string, unknown>) {
    const remote = sourceRemote(input.remote);
    if (!remote?.startsWith('https://')) throw new SourceError('git-credentials');
    const account = inputString(input.username, 200);
    if (account.includes(':')) throw new SourceError('git-credentials');
    const name = credentialName(remote, account);
    if (action === 'status') return Boolean(this.credentials.read(name));
    if (action === 'clear') {
      if (!this.credentials.delete) throw new SourceError('git-credentials');
      this.credentials.delete(name);
      return false;
    }
    const credential = projectCredential(account, input.token);
    if (!credential || Buffer.byteLength(credential.token) > 2560) throw new SourceError('git-credentials');
    this.credentials.write(name, credential.token);
    return true;
  }

  private credential({ remote, account }: GitSource): GitCredential | undefined {
    if (!account || !remote) return;
    const token = this.credentials.read(credentialName(remote, account));
    if (!token) throw new SourceError('git-credentials');
    return { username: account, token };
  }

  async create(input: Record<string, unknown>, build: (id: string, snapshot?: Snapshot, sourceTitle?: string) => ReturnType<DocumentExtraction['createWorkspace']>,
    signal = new AbortController().signal, title?: string) {
    if (input.kind !== 'local' && input.kind !== 'sharepoint' && input.kind !== 'git' && input.kind !== 'service') throw new SourceError('invalid-input');
    if (input.kind === 'sharepoint') return { imported: await this.import(input, signal) };
    const managed = input.kind === 'service' ? await this.openLab.authorSource(input, title, signal) : undefined;
    const source = managed?.source ?? (input.kind === 'git' ? this.gitSource(input, input.mode === 'clone') : folderSource(input));
    const sourceId = randomUUID();
    const vault = sourceVaultPrefix + sourceId;
    let candidate: Candidate | undefined;
    let observed: string | undefined;
    const git = source.kind === 'git' || source.kind === 'service' ? this.checkout(sourceId, signal, managed?.repo) : undefined;
    try {
      if (managed) {
        candidate = await git!.clone(managed.repo.remote, managed.branch, managed.credential);
      } else if (source.kind === 'git') {
        const credential = this.credential(source);
        if (input.mode === 'clone' && source.remote) {
          candidate = await git!.clone(source.remote, input.branch ? gitBranch(input.branch) : undefined, credential);
        } else if (input.mode === 'init') {
          await git!.initialize(gitBranch(input.branch || 'main'), source.remote, credential);
        } else throw new SourceError('invalid-input');
      } else if (source.kind === 'local') {
        observed = observedFolder(source.path);
        if (observed) candidate = readFolder(source.path);
      }
      if (signal?.aborted) throw new GitError('cancelled');
      if (candidate && candidate.snapshot.vault.kind !== 'bi') throw new SourceError('invalid-folder');
      const edition = candidate && readPortable(candidate.portable);
      const snapshot = edition && { ...edition.snapshot, biEdition: {
        domains: edition.domains, biBenchmarks: edition.benchmarks.bi,
        ...(edition.manifest.pluginVersion && { pluginVersion: edition.manifest.pluginVersion }),
        ...(edition.benchmarkScore !== undefined && { benchmarkScore: edition.benchmarkScore }),
      } };
      const binding = { ...source, vault, sourceId, kbId: managed?.repo.kbId ?? candidate?.kbId ?? 'kb-' + randomUUID(), observed };
      this.save(binding);
      try { return { workspace: build(vault, snapshot, managed?.repo.name.slice(0, 100)), binding }; }
      catch (error) { rmSync(this.bindingPath(vault), { force: true }); throw error; }
    } catch (error) {
      if (git) rmSync(git.worktree, { recursive: true, force: true });
      throw error;
    }
  }

  async author(vault: string, action: string, input: Record<string, unknown>, signal = new AbortController().signal) {
    const binding = this.binding(vault);
    if (!binding) return action === 'status' ? null : Promise.reject(new SourceError('invalid-input'));
    const remote = binding.kind === 'service' ? this.openLab.origin(binding) : binding.kind === 'git' ? binding.remote : undefined;
    const isGit = binding.kind === 'git' || binding.kind === 'service';
    const busyKey = isGit ? binding.sourceId : binding.path.toLowerCase();
    if (this.active.has(busyKey)) throw new SourceError('busy');
    this.active.add(busyKey);
    try {
      const git = isGit ? this.checkout(binding.sourceId, signal, binding.kind === 'service' ? { kbId: binding.kbId, kind: binding.repositoryKind } : undefined) : undefined;
      if (action === 'status') return { binding, revision: this.authorEdition(vault),
        git: git && await git.status(remote) };
      if (action === 'push-edition') {
        if (binding.kind !== 'service' || !git) throw new SourceError('invalid-input');
        const published = await this.pushEdition(vault, binding, git, input, signal);
        return { binding, revision: this.authorEdition(vault), git: await git.status(remote), published };
      }
      if (action === 'save') {
        if (binding.kind === 'sharepoint') throw new SourceError('invalid-input');
        await this.saveEdition(vault, binding, git, input.revision);
      } else {
        if (!isGit || !git) throw new SourceError('invalid-input');
        const { kbId } = binding;
        switch (action) {
          case 'commit': await git.commit(input.message, kbId); break;
          case 'abort': await git.abort(); break;
          case 'branch': await git.switch(gitBranch(input.branch), input.create === true, kbId); break;
          case 'pull':
          case 'push':
          case 'merge':
            if (binding.kind === 'service') {
              const { repo, credential } = await this.openLab.authorAccess(binding, signal);
              if (action === 'push') await git.push(repo.remote, kbId, credential, this.companion(vault));
              else await git[action](repo.remote, kbId, credential);
            } else {
              if (!remote) throw new SourceError('git-remote');
              if (action === 'push') await git.push(remote, kbId, this.credential(binding), this.companion(vault));
              else await git[action](remote, kbId, this.credential(binding));
            }
            break;
          default: throw new SourceError('invalid-input');
        }
      }
      return { binding, revision: this.authorEdition(vault), git: git && await git.status(remote) };
    } finally { this.active.delete(busyKey); }
  }

  /** Writes a published edition into the source: the Git working tree (not committed) or a new folder generation. */
  private async saveEdition(vault: string, binding: Binding, git: SourceGit | undefined, input: unknown) {
    const revision = inputString(input, 192);
    if (!identifier.test(revision) || this.portable.localEdition?.(vault, revision)) throw new SourceError('edition-required');
    const { snapshot } = this.knowledge.portableEdition(vault, revision);
    const bytes = this.knowledge.exportPortable(vault, revision, { vaultIdentity: binding.kbId,
      exportedAt: new Date(snapshot.publication.publishedAt).toISOString(),
      domains: this.portable.domains(vault), benchmarkScore: this.portable.benchmarkScore?.(vault, revision),
      secret: this.portable.secret });
    const { files } = projectEdition(bytes, { repositoryId: binding.kbId, epoch: 1, previousRevision: null,
      policy: { version: 1, windowDays: defaultWindowDays, dateFields: {} } });
    const digest = git ? await git.stage(files) : await stageFolder((binding as FolderSource).path, files, binding.observed);
    this.save({ ...binding, observed: digest });
  }

  /**
   * After 發布 of a knowledge base kept on an OEP knowledge service (owner decision 2026-12-14): the steps of
   * 「將已審核版本儲存至來源」, 「提交」 and 「推送」 in one call, with the same checks. Every step can be repeated, so
   * 「重試推送」 calls this again and continues where it stopped: a saved edition is not written twice, a clean tree
   * is not committed again and a branch already at the commit is not pushed again. It stops before saving when a
   * merge is in progress or HEAD is not on a branch, and before committing when the tree holds other changes.
   */
  private async pushEdition(vault: string, binding: Binding & ManagedSource, git: SourceGit, input: Record<string, unknown>,
    signal: AbortSignal) {
    let step: PublishStep = 'check';
    let branch: string | undefined;
    let committed: string | undefined;
    try {
      branch = await git.publishableBranch();
      step = 'save';
      await this.saveEdition(vault, binding, git, input.revision);
      step = 'commit';
      const before = await git.status();
      if (before.dirty) {
        await git.commit(publishMessage(input.version, binding.name, String(input.revision)), binding.kbId);
        committed = (await git.status()).commit;
      }
      step = 'push';
      const { repo, credential } = await this.openLab.authorAccess(binding, signal);
      await git.push(repo.remote, binding.kbId, credential, this.companion(vault));
      const { commit } = await git.status();
      return { branch, commit, committed: Boolean(committed) };
    } catch (error) { throw new PublishStepError(step, error, branch, committed); }
  }

  imports() {
    return this.knowledge.sourceImports().map(({ vault, receipt }) => ({ vault, ...JSON.parse(receipt) as Receipt }));
  }

  private async candidate(source: Source, branch?: string, signal?: AbortSignal): Promise<Candidate> {
    if (source.kind !== 'git') {
      const synced = source.kind === 'sharepoint';
      if (/\.oepkb$/i.test(source.path)) return readPackage(source.path, synced);
      return readFolder(source.path, synced);
    }
    if (!source.remote) throw new SourceError('git-remote');
    const git = this.checkout(randomUUID(), signal);
    try {
      const candidate = await git.clone(source.remote, branch, this.credential(source), false);
      if (!candidate) throw new SourceError('incomplete');
      return candidate;
    }
    finally { rmSync(git.worktree, { recursive: true, force: true }); }
  }

  async import(input: Record<string, unknown>, signal?: AbortSignal) {
    const previous = typeof input.vault === 'string' ? this.imports().find(({ vault }) => vault === input.vault) : undefined;
    if (input.vault !== undefined && !previous) throw new SourceError('invalid-input');
    if (!previous && input.kind !== 'local' && input.kind !== 'sharepoint' && input.kind !== 'git') throw new SourceError('invalid-input');
    const relocated = Boolean(previous && previous.kind !== 'git' && input.path !== undefined);
    const source = previous ? previous.kind === 'git' ? { kind: previous.kind, remote: previous.remote, account: previous.account } :
      folderSource({ kind: previous.kind, path: relocated ? input.path : previous.path, library: previous.library }) :
      input.kind === 'git' ? this.gitSource(input) : folderSource(input);
    const branch = previous?.branch ?? (source.kind === 'git' && input.branch ? gitBranch(input.branch) : undefined);
    const candidate = await this.candidate(source, branch, signal);
    if (signal?.aborted) throw new GitError('cancelled');
    const revision = candidate.snapshot.publication.revision;
    const matching = previous ?? (input.separate === true ? undefined : this.imports().find(receipt => receipt.kind === source.kind && (source.kind === 'git' ?
      receipt.kind === 'git' && receipt.remote === source.remote && receipt.branch === candidate.branch :
      receipt.kind !== 'git' && receipt.path === source.path)));
    if (matching && matching.kbId !== candidate.kbId) throw new SourceError('identity-changed');
    const receipt: Receipt = { ...source, kbId: candidate.kbId, sourceId: matching?.sourceId ?? randomUUID(),
      importedAt: matching?.revision === revision ? matching.importedAt : new Date().toISOString(),
      digest: candidate.digest, revision, branch: candidate.branch, commit: candidate.commit };
    const result = this.knowledge.importSourceEdition(candidate.portable, receipt.sourceId, JSON.stringify(receipt), relocated);
    return { ...result, provenance: matching?.revision === revision && !relocated ? matching : receipt };
  }
}
