import { existsSync, mkdirSync, readFileSync, rmSync, rmdirSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { decodeText, detect } from '../../../../scripts/phase0/secret-scan.mjs';
import { sensitiveKnowledgeText } from '../../../../packages/knowledge/src/portable.ts';
import { canonical, sha256 } from '../../../../packages/knowledge/src/snapshot.ts';
import { GitError, GitRunner, localGitRemote, remoteLocation, type GitCredential } from '../knowledge-git/git.ts';
import { isObjectId, readTree } from '../knowledge-git/tree.ts';
import { projectRepoUrl } from '../runs/project-repository.ts';
import { decodeFolder, readFolder, SourceError, writeEdition } from './folder.ts';
import { AttachmentError, attachmentBranch, attachmentTreeRules, isAttachmentBranch, readAnyAttachmentBundle, type AttachmentBinding,
  type AttachmentItem } from '../../../../packages/knowledge/src/bi/attachments.ts';
import { GitEditionError } from '../../../../packages/knowledge/src/git/edition.ts';
import { findAttachmentProblem, type AttachmentFinding } from '../knowledge-attachments/scan.ts';

export type EditionFolder = ReturnType<typeof decodeFolder>;
/** The attachments already on the remote: `binding` is absent when the remote bundle cannot be verified. */
export type RemoteAttachments = { binding?: AttachmentBinding; items: AttachmentItem[] };
/**
 * What to publish on the companion branch with an edition (DECISIONS 2026-12-08, review follow-up). `files` is absent when
 * the remote stays as it is; `send` lists the pages that would reach the remote for the first time, which are checked for
 * credentials before anything is pushed; `settle` records the result locally after the push.
 */
export type CompanionPlan = { files?: ReadonlyMap<string, Buffer>; send: readonly AttachmentItem[]; settle(): void };
export type CompanionBundle = (edition: EditionFolder, remote: RemoteAttachments | undefined) => CompanionPlan | undefined;

/** An attachment that would be pushed matches the credential check. It names the attachment and a masked excerpt. */
export class AttachmentSecretError extends SourceError {
  readonly attachment: { name: string; target: string } & AttachmentFinding;
  constructor(attachment: AttachmentSecretError['attachment']) {
    super('attachment-secret');
    this.attachment = attachment;
  }
}

export function sourceRemote(input: unknown) {
  return typeof input === 'string' && isAbsolute(input.trim()) ? remoteLocation(input) : projectRepoUrl(input);
}

/** A syntactically safe branch name, as listed by a Git remote or a Knowledge Service. */
export function gitBranchName(input: unknown) {
  if (typeof input !== 'string' || !input || input.length > 240 || !input.isWellFormed() || input.startsWith('-') ||
      /[\x00-\x20\x7f~^:?*\[\\]/.test(input) || input === '@' || input.includes('@{') ||
      input.includes('..') || input.split('/').some(part => !part || part.startsWith('.') || part.endsWith('.') || part.endsWith('.lock'))) {
    throw new SourceError('git-branch');
  }
  return input;
}

/** A branch an edition can live on. The companion attachment branches are reserved (DECISIONS 2026-12-08). */
export function gitBranch(input: unknown) {
  if (isAttachmentBranch(gitBranchName(input))) throw new SourceError('git-branch');
  return input as string;
}

const branchRef = (branch: string) => 'refs/heads/' + branch;
const fetched = 'refs/oep/remote';
const fetchedAttachments = 'refs/oep/attachments';
const author = ['-c', 'user.name=OEP', '-c', 'user.email=oep@example.invalid'];

export type GitComparison = { ahead: number; behind: number; local: string[]; remote: string[] };
export class SourceDivergence extends SourceError {
  readonly comparison: GitComparison;
  constructor(comparison: GitComparison) {
    super('git-diverged');
    this.comparison = comparison;
  }
}

export class SourceGit {
  readonly worktree: string;
  private readonly gitDir: string;

  private readonly git: GitRunner;
  private readonly secret: (text: string) => boolean;
  private readonly signal?: AbortSignal;
  private readonly managed?: { kbId: string; kind: 'bi' | 'document' };

  constructor(git: GitRunner, worktree: string, secret: (text: string) => boolean, signal?: AbortSignal,
    managed?: { kbId: string; kind: 'bi' | 'document' }) {
    this.git = git;
    this.secret = secret;
    this.worktree = worktree;
    this.gitDir = join(worktree, '.git');
    this.signal = signal;
    this.managed = managed;
  }

  private run(args: string[], options: Parameters<GitRunner['run']>[1] = {}) {
    return this.git.run(['--work-tree', this.worktree, '-C', this.worktree, ...args], { gitDir: this.gitDir, signal: this.signal, ...options });
  }

  private async text(args: string[], input?: string | Buffer) {
    return (await this.run(args, input === undefined ? {} : { input })).toString('utf8').trim();
  }

  async initialize(branch: string, remote?: string, credential?: GitCredential) {
    if (remote && await this.git.text(['ls-remote', '--refs', '--', remote], this.transport(remote, credential))) {
      throw new SourceError('git-remote-not-empty');
    }
    mkdirSync(this.worktree, { recursive: true });
    await this.git.run(['init', '--quiet', '--template=', '--initial-branch=' + branch, this.worktree], { signal: this.signal });
  }

  async clone(remote: string, branch?: string, credential?: GitCredential, materialize = true) {
    // Validate the selected commit tree before placing external data on disk.
    await this.git.run(['clone', '--no-local', '--no-checkout', '--no-tags', '--no-recurse-submodules', '--template=',
      ...(branch ? ['--branch', branch] : []), '--', remote, this.worktree], this.transport(remote, credential));
    const result = await this.readCommit('HEAD');
    if (materialize) await this.run(['reset', '--hard', result.commit]);
    const selected = result.edition && await this.text(['rev-parse', '--abbrev-ref', 'HEAD']);
    return result.edition && { ...result.edition, commit: result.commit, branch: selected === 'HEAD' ? undefined : gitBranch(selected) };
  }

  private async ref(name: string) {
    try {
      const value = await this.text(['rev-parse', '--verify', '--end-of-options', name]);
      if (isObjectId(value)) return value;
    } catch (error) {
      if (!(error instanceof GitError) || !/needed a single revision/i.test(String((error as GitError & { diagnostic?: string }).diagnostic))) throw error;
    }
  }

  private async tree(commit: string) {
    const files = await readTree(this.git, this.gitDir, commit, this.signal, Boolean(this.managed));
    if (this.managed && files.size === 2 && files.has('schemas/default.json')) {
      const { kbId, kind } = this.managed;
      const schema = Buffer.from(canonical({ id: 'default', version: 1, kind }) + '\n');
      const empty = { format: 'oep-kb-source/1', kbId, kind, schema: { id: 'default', version: 1 }, edition: null,
        entries: [{ path: 'schemas/default.json', bytes: schema.length, sha256: sha256(schema) }] };
      if (files.get('schemas/default.json')?.equals(schema) && files.get('manifest.json')?.equals(Buffer.from(canonical(empty) + '\n'))) {
        return { files, edition: undefined };
      }
    }
    const edition = decodeFolder(files);
    if (this.managed) {
      this.checkIdentity(edition, this.managed.kbId);
      if ((edition.snapshot.vault.kind === 'bi' ? 'bi' : 'document') !== this.managed.kind) throw new SourceError('identity-changed');
    }
    return { files, edition };
  }

  private async readCommit(ref: string) {
    const commit = await this.ref(ref);
    if (!commit) throw new SourceError('incomplete');
    return { ...await this.tree(commit), commit };
  }

  /** The branch HEAD is on, or undefined when HEAD is detached (a commit checked out directly). */
  private branch() {
    const head = readFileSync(join(this.gitDir, 'HEAD'), 'utf8').trim();
    return head.startsWith('ref: refs/heads/') ? gitBranch(head.slice('ref: refs/heads/'.length)) : undefined;
  }

  /**
   * The checkout's state. A detached HEAD is reported as `detached: true` without a branch, so the owner still sees the
   * checkout and can switch to (or create) a branch to recover.
   */
  async status(remote?: string) {
    const branch = this.branch();
    const [commit, files, branches] = await Promise.all([
      this.ref('HEAD'), this.run(['status', '--porcelain=v1', '-z', '--untracked-files=all']),
      this.text(['for-each-ref', '--format=%(refname:short)', 'refs/heads/']),
    ]);
    const merging = existsSync(join(this.gitDir, 'MERGE_HEAD'));
    return { branch, detached: !branch, commit, worktree: this.worktree, dirty: files.length > 0, merging,
      branches: branches ? branches.split(/\r?\n/) : branch ? [branch] : [],
      files: files.toString('utf8').split('\0').filter(Boolean), remote };
  }

  /**
   * The branch an automatic publish commits to and pushes. It refuses a merge in progress (`git-merging`) and a HEAD
   * that is not on a branch (`git-detached`), which need the owner's decision before anything is committed.
   */
  async publishableBranch() {
    if (existsSync(join(this.gitDir, 'MERGE_HEAD'))) throw new SourceError('git-merging');
    const branch = this.branch();
    if (!branch) throw new SourceError('git-detached');
    return branch;
  }

  private async clean() {
    const status = await this.status();
    if (status.dirty || status.merging) throw new SourceError('git-dirty');
    return status;
  }

  /** A clean checkout on a branch: pulling, merging and pushing name the remote branch after the local one. */
  private async cleanBranch() {
    const status = await this.clean();
    if (!status.branch) throw new SourceError('git-detached');
    return { ...status, branch: status.branch };
  }

  async stage(files: ReadonlyMap<string, Buffer>) {
    const { digest } = decodeFolder(files);
    const status = await this.status();
    if (status.merging) throw new SourceError('git-dirty');
    // Saved work on a HEAD that is not on a branch could only be committed off any branch.
    if (!status.branch) throw new SourceError('git-detached');
    if (status.dirty) {
      try {
        if (readFolder(this.worktree).digest === digest) return digest;
      } catch { /* A different or incomplete worktree needs the owner's changes resolved first. */ }
      throw new SourceError('git-dirty');
    }
    // Only the previously verified canonical tree may be replaced.
    if (status.commit) {
      const old = await this.tree(status.commit);
      if (old.edition?.digest === digest) return digest;
      for (const name of old.files.keys()) rmSync(join(this.worktree, name));
      if (old.files.has('schemas/default.json')) rmdirSync(join(this.worktree, 'schemas'));
    }
    writeEdition(this.worktree, files);
    return digest;
  }

  async commit(message: unknown, kbId: string) {
    if (typeof message !== 'string' || !message.trim() || message.length > 2000 || message.includes('\0')) throw new SourceError('git-message');
    const status = await this.status();
    if (!status.branch) throw new SourceError('git-detached');
    if (!status.dirty && !status.merging) throw new SourceError('git-no-changes');
    if (status.merging && await this.text(['diff', '--name-only', '--diff-filter=U'])) throw new SourceError('git-merge-conflict');
    await this.run(['add', '--all', '--', '.']);
    const tree = await this.text(['write-tree']);
    this.checkIdentity(decodeFolder(await readTree(this.git, this.gitDir, tree, this.signal)), kbId);
    await this.run([...author, 'commit', '--no-verify', '-m', message.trim()]);
  }

  private checkIdentity(edition: { kbId: string }, kbId: string) {
    if (edition.kbId !== kbId) throw new SourceError('identity-changed');
  }

  private transport(remote: string, credential?: GitCredential) {
    return { credential, signal: this.signal, localTransport: localGitRemote(remote) };
  }

  private async fetch(remote: string, branch: string, credential?: GitCredential, timeoutMs?: number) {
    await this.run(['fetch', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head', '--', remote, '+' + branchRef(branch) + ':' + fetched],
      { ...this.transport(remote, credential), timeoutMs });
    const commit = await this.ref(fetched);
    if (!commit) throw new SourceError('incomplete');
    await this.track(branch, commit);
    return commit;
  }

  /**
   * Keeps `refs/remotes/origin/<branch>` (made by `git clone`) at the commit just read from or confirmed on the remote.
   * OEP fetches into its own ref and pushes by address, so without this `git status` in the working copy kept saying
   * 「ahead 1」 after a successful push (1.0.63 field check). A checkout without an `origin` remote is left alone.
   */
  private async track(branch: string, commit: string) {
    const remotes = await this.text(['remote']);
    if (!remotes.split(/\r?\n/).includes('origin')) return;
    await this.run(['update-ref', '-m', 'oep: remote branch', 'refs/remotes/origin/' + branch, commit]);
  }

  async follow(remote: string, branch: string, previous: string | undefined, head: string, credential: GitCredential, timeoutMs: number) {
    if (!existsSync(this.gitDir)) await this.initialize(branch);
    const commit = await this.fetch(remote, branch, credential, timeoutMs);
    if (commit !== head) throw new SourceError('changed');
    if (previous) {
      const counts = await this.counts(previous, commit).catch(async error => {
        this.signal?.throwIfAborted();
        // A resubscription can select a head that was displaced before its first fetch.
        if (!(await this.ref(previous + '^{commit}'))) throw new SourceError('live-diverged');
        throw error;
      });
      if (counts.ahead) throw new SourceError('live-diverged');
    }
    return (await this.tree(commit)).edition;
  }

  private async counts(ours: string, theirs: string) {
    const [ahead, behind] = (await this.text(['rev-list', '--left-right', '--count', ours + '...' + theirs])).split(/\s+/).map(Number);
    return { ahead, behind };
  }

  private async compare(ours: string, theirs: string, counts: { ahead: number; behind: number }): Promise<never> {
    let base: string;
    try { base = await this.text(['merge-base', ours, theirs]); }
    catch (error) {
      if (this.signal?.aborted) throw error;
      throw new SourceError('git-diverged');
    }
    const files = async (commit: string) => (await this.text(['diff', '--name-status', '--no-renames', base, commit]))
      .split('\n').filter(Boolean);
    const [local, remote] = await Promise.all([files(ours), files(theirs)]);
    throw new SourceDivergence({ ...counts, local, remote });
  }

  async pull(remote: string, kbId: string, credential?: GitCredential) {
    const { branch, commit } = await this.cleanBranch();
    const remoteCommit = await this.fetch(remote, branch, credential);
    const { edition } = await this.tree(remoteCommit);
    if (edition) this.checkIdentity(edition, kbId);
    if (commit) {
      const { ahead, behind } = await this.counts(commit, remoteCommit);
      if (ahead && behind) await this.compare(commit, remoteCommit, { ahead, behind });
      if (ahead || !behind) return;
    }
    await this.run(['merge', '--ff-only', remoteCommit]);
  }

  async merge(remote: string, kbId: string, credential?: GitCredential) {
    const { branch } = await this.cleanBranch();
    const remoteCommit = await this.fetch(remote, branch, credential);
    const { edition } = await this.tree(remoteCommit);
    if (edition) this.checkIdentity(edition, kbId);
    try { await this.run([...author, 'merge', '--no-commit', '--no-ff', remoteCommit]); }
    catch (error) {
      if (this.signal?.aborted || !existsSync(join(this.gitDir, 'MERGE_HEAD'))) throw error;
    }
  }

  async abort() {
    if (!existsSync(join(this.gitDir, 'MERGE_HEAD'))) throw new SourceError('git-no-merge');
    await this.run(['merge', '--abort']);
  }

  async switch(branch: string, create: boolean, kbId: string) {
    const status = await this.clean();
    if (status.branch === branch && !create) return;
    if (!create) {
      const { edition } = await this.readCommit(branchRef(branch));
      if (edition) this.checkIdentity(edition, kbId);
    }
    if (create && !status.commit) throw new SourceError('git-no-commit');
    await this.run(['switch', ...(create ? ['--create', branch] : ['--', branch])]);
  }

  /** Refuses the push when a page that would be sent matches the same credential check as the edition's files. */
  private checkAttachments(items: readonly AttachmentItem[], credential?: GitCredential) {
    const known = credential && credential.token.length >= 4 ? [credential.token] : [];
    for (const { target, name, bytes } of items) {
      const finding = findAttachmentProblem(name, decodeText(bytes), this.secret, known);
      if (finding) throw new AttachmentSecretError({ name, target, ...finding });
    }
  }

  /** The companion bundle on the remote, read within the published limits, or undefined when there is none. */
  private async remoteCompanion(remote: string, branch: string, kbId: string, credential?: GitCredential) {
    const target = attachmentBranch(branch);
    const head = await this.remoteHead(remote, target, credential);
    if (!head) return;
    await this.run(['fetch', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head', '--', remote,
      '+' + branchRef(target) + ':' + fetchedAttachments], this.transport(remote, credential));
    const commit = await this.ref(fetchedAttachments);
    if (commit !== head) throw new SourceError('changed');
    try {
      const { binding, items } = readAnyAttachmentBundle(await readTree(this.git, this.gitDir, commit, this.signal, false, attachmentTreeRules), kbId);
      return { commit, attachments: { binding, items } satisfies RemoteAttachments };
    } catch (error) {
      if (!(error instanceof AttachmentError) && !(error instanceof GitEditionError)) throw error;
      // An unreadable bundle is replaced only when this computer has attachment changes to publish.
      return { commit, attachments: { items: [] } satisfies RemoteAttachments };
    }
  }

  /**
   * Writes the attachment bundle as its own commit on `oep-attachments/<branch>` with Git plumbing, outside the working tree,
   * on top of the remote commit it was merged with, and pushes it when its content differs.
   */
  private async pushCompanion(remote: string, branch: string, files: ReadonlyMap<string, Buffer>, parent: string | undefined,
    credential?: GitCredential) {
    const target = attachmentBranch(branch);
    const blob = async (data: Buffer) => this.text(['hash-object', '-w', '--stdin'], data);
    const rows: string[] = [];
    const nested: string[] = [];
    for (const [path, data] of [...files].sort(([a], [b]) => (a < b ? -1 : Number(a > b)))) {
      const oid = await blob(data);
      if (path.startsWith('files/')) nested.push(`100644 blob ${oid}\t${path.slice(6)}`);
      else rows.push(`100644 blob ${oid}\t${path}`);
    }
    if (nested.length) rows.push(`040000 tree ${await this.text(['mktree'], nested.join('\n') + '\n')}\tfiles`);
    const tree = await this.text(['mktree'], rows.join('\n') + '\n');
    if (parent && await this.text(['rev-parse', parent + '^{tree}']) === tree) return;
    const commit = await this.text([...author, 'commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', 'Attachments for ' + branch]);
    try {
      // A fast-forward from the merged commit only: another publisher's newer bundle is never overwritten.
      await this.run(['push', '--no-follow-tags', '--recurse-submodules=no', ...this.git.receivePack(remote), '--', remote,
        commit + ':' + branchRef(target)], this.transport(remote, credential));
    } catch (error) {
      if (this.signal?.aborted || error instanceof GitError && (error.reason === 'auth' || error.reason === 'too-large')) throw error;
      const actual = await this.remoteHead(remote, target, credential);
      if (actual === commit) return;
      throw actual !== parent ? new SourceError('changed') : error;
    }
  }

  /** Fetches and reads a subscriber's companion bundle at the exact commit the service listed. */
  async fetchCompanion(remote: string, branch: string, head: string, credential: GitCredential | undefined, timeoutMs?: number) {
    if (!existsSync(this.gitDir)) await this.initialize(branch);
    await this.run(['fetch', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head', '--', remote,
      '+' + branchRef(attachmentBranch(branch)) + ':' + fetchedAttachments], { ...this.transport(remote, credential), timeoutMs });
    const commit = await this.ref(fetchedAttachments);
    if (commit !== head) throw new SourceError('changed');
    // The listing is checked against the published limits before any blob is read.
    return readTree(this.git, this.gitDir, commit, this.signal, false, attachmentTreeRules);
  }

  private async remoteHead(remote: string, branch: string, credential?: GitCredential) {
    const ref = branchRef(branch);
    const result = await this.git.text(['ls-remote', '--refs', '--', remote, ref], this.transport(remote, credential));
    if (!result) return;
    const [commit, actual] = result.split('\t');
    if (!isObjectId(commit) || actual !== ref) throw new SourceError('git-failed');
    return commit;
  }

  private async scan(head: string, upstream: string | undefined, credential?: GitCredential) {
    const objects = new Map<string, { type: 'commit' | 'blob'; file?: string }>();
    const check = (data: Buffer, file?: string) => {
      const text = decodeText(data);
      if (this.secret(text) || sensitiveKnowledgeText(text) ||
          detect(text, credential && credential.token.length >= 4 ? [credential.token] : [], { network: false }).length) {
        throw new SourceError('git-secret', file);
      }
    };
    // Each candidate commit is checked, including intermediate versions of files deleted at the tip.
    const history = await this.text(['rev-list', head, ...(upstream ? ['^' + upstream] : [])]);
    for (const commit of history ? history.split(/\r?\n/) : []) {
      if (!isObjectId(commit)) throw new SourceError('git-failed');
      objects.set(commit, { type: 'commit' });
      const tree = (await this.run(['ls-tree', '-r', '-z', commit])).toString('utf8');
      for (const row of tree.split('\0').filter(Boolean)) {
        const entry = /^(100644|100755) blob ([a-f0-9]{40}(?:[a-f0-9]{24})?)\t(.+)$/su.exec(row);
        if (!entry) throw new SourceError('git-invalid-tree');
        const [, , oid, path] = entry;
        check(Buffer.from(path));
        if (!objects.has(oid)) objects.set(oid, { type: 'blob', file: path });
      }
    }
    if (!objects.size) return;
    const input = [...objects.keys()].join('\n') + '\n';
    const sizes = (await this.run(['cat-file', '--batch-check'], { input })).toString('utf8').trimEnd().split('\n');
    const batchLimit = 64 * 1024 * 1024;
    let batch: { oid: string; header: string; size: number }[] = [];
    let total = 0;
    const scanBatch = async () => {
      if (!batch.length) return;
      const bytes = await this.run(['cat-file', '--batch'], { input: batch.map(({ oid }) => oid).join('\n') + '\n' });
      let offset = 0;
      for (const { oid, header, size } of batch) {
        const start = offset + header.length + 1;
        if (bytes.subarray(offset, start).toString('ascii') !== header + '\n' || bytes[start + size] !== 10) {
          throw new SourceError('git-invalid-tree');
        }
        check(bytes.subarray(start, start + size), objects.get(oid)?.file);
        offset = start + size + 1;
      }
      if (offset !== bytes.length) throw new SourceError('git-invalid-tree');
      batch = [];
      total = 0;
    };
    if (sizes.length !== objects.size) throw new SourceError('git-invalid-tree');
    for (const header of sizes) {
      const [oid, type, raw] = header.split(' ');
      const size = Number(raw);
      const bytes = size + header.length + 2;
      if (!objects.has(oid) || type !== objects.get(oid)?.type || !Number.isSafeInteger(size) || size < 0 || bytes > batchLimit) {
        throw new SourceError('git-invalid-tree');
      }
      if (total + bytes > batchLimit) await scanBatch();
      batch.push({ oid, header, size });
      total += bytes;
    }
    await scanBatch();
  }

  /**
   * Pushes the edition, then its attachments. The attachments to publish are merged with the remote's and checked first,
   * so a page that fails the credential check stops the push before anything is sent, and a failed edition push never
   * leaves attachments bound to an edition the remote does not have.
   */
  async push(remote: string, kbId: string, credential?: GitCredential, companion?: CompanionBundle) {
    const { branch, commit } = await this.cleanBranch();
    if (!commit) throw new SourceError('git-no-commit');
    const { edition } = await this.tree(commit);
    if (!edition) throw new SourceError('edition-required');
    this.checkIdentity(edition, kbId);
    const current = companion && await this.remoteCompanion(remote, branch, kbId, credential);
    const plan = companion?.(edition, current?.attachments);
    if (plan) this.checkAttachments(plan.send, credential);
    await this.pushEdition(remote, branch, commit, kbId, credential);
    if (plan?.files) {
      try { await this.pushCompanion(remote, branch, plan.files, current?.commit, credential); }
      catch (error) {
        // The edition is on the remote; only the attachments met someone else's newer bundle. Pushing again merges with it.
        if (error instanceof SourceError && error.issue === 'changed') throw new SourceError('git-attachments-changed');
        throw error;
      }
    }
    plan?.settle();
  }

  private async pushEdition(remote: string, branch: string, commit: string, kbId: string, credential?: GitCredential) {
    const upstream = await this.remoteHead(remote, branch, credential);
    if (upstream === commit) return this.track(branch, commit);
    if (upstream) {
      if (await this.fetch(remote, branch, credential) !== upstream) throw new SourceError('changed');
      const { edition } = await this.tree(upstream);
      if (edition) this.checkIdentity(edition, kbId);
      const counts = await this.counts(commit, upstream);
      if (counts.behind) await this.compare(commit, upstream, counts);
    }
    await this.scan(commit, upstream, credential);
    if (await this.remoteHead(remote, branch, credential) !== upstream) throw new SourceError('changed');
    try {
      // Pin the source OID. Git's ordinary push rejects a non-fast-forward remote update.
      await this.run(['push', '--no-follow-tags', '--recurse-submodules=no', ...this.git.receivePack(remote), '--', remote,
        commit + ':' + branchRef(branch)], this.transport(remote, credential));
    } catch (error) {
      if (this.signal?.aborted) throw error;
      if (error instanceof GitError && (error.reason === 'auth' || error.reason === 'too-large')) throw error;
      let actual: string | undefined;
      try { actual = await this.remoteHead(remote, branch, credential); }
      catch (verificationError) {
        if (this.signal?.aborted) throw verificationError;
        throw new SourceError('git-push-unknown');
      }
      if (actual === commit) return this.track(branch, commit);
      // Someone else's push landed between the check above and this push: the same case as a remote already ahead.
      if (actual && actual !== upstream) await this.remoteAhead(remote, branch, commit, credential);
      throw error;
    }
    await this.track(branch, commit);
  }

  /** Reports a remote branch that moved past `commit` as `git-diverged`, with the comparison when it can be read. */
  private async remoteAhead(remote: string, branch: string, commit: string, credential?: GitCredential): Promise<never> {
    let theirs: string;
    let counts: { ahead: number; behind: number };
    try {
      theirs = await this.fetch(remote, branch, credential);
      counts = await this.counts(commit, theirs);
    } catch (error) {
      if (this.signal?.aborted) throw error;
      throw new SourceError('git-diverged');
    }
    if (counts.behind) await this.compare(commit, theirs, counts);
    throw new SourceError('git-diverged');
  }
}
