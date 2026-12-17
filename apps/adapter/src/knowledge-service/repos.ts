// The knowledge service for an Application's own repositories (design KNOWLEDGE_PIPELINE_APP §3.5, §6.2
// `repo.service`, `repo.serviceList`, `repo.clone`, `repo.remote`). Core holds the connection and the member token; Git
// gets the token only through its child environment, and nothing of either reaches a page or a worker. Push and pull are
// manual; pull is fast-forward only; there is no merge and no automatic sync. Nothing here names an Application.
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { GitError, GitRunner } from '../knowledge-git/git.ts';
import { SourceError } from '../knowledge-sources/folder.ts';
import { repositoryId as serviceRepositoryId, ServiceFailure } from '../knowledge-sources/openlab-client.ts';
import { AppRepositories, repositoryId, type RepositoryRecord } from '../plugins/repositories.ts';
import { PluginError, requirePlugin } from '../plugins/zip.ts';
import type { Access, ServiceConnection } from './connection.ts';

type Failure = (error: unknown) => Record<string, unknown> & { issue: string };
/** Where a repository lives on the service, kept in core's record `repos/<id>.oep.json`. */
export type ServiceRemote = { serviceId: string; repositoryId: string; kbId: string };
const kbFormat = 'oep.kb/1';
const kbFileLimit = 64 * 1024;
const branch = 'main';
const headPattern = /^[a-f\d]{40,64}$/;
/** One Git request's size limit on the knowledge service (kb-server `gitBodyLimit`, S0), shown with a size refusal. */
export const servicePushLimit = 95_000_000;
const signedOutIssues = new Set(['service-connect', 'service-auth', 'git-auth', 'service-marketplace-sign-in']);
const unreachableIssues = new Set(['service-refused', 'service-timeout', 'service-dns', 'service-offline', 'git-offline',
  'service-marketplace-offline']);

/** A push or create the service refused, with the reason the page shows (`service-refused`). */
function refused(error: GitError & { diagnostic?: string }) {
  if (error.reason === 'too-large') return new PluginError('service-refused', { reason: 'too-large', limit: servicePushLimit });
  const text = error.diagnostic ?? '';
  if (/credential pattern/i.test(text)) return new PluginError('service-refused', { reason: 'secret' });
  if (/non-fast-forward|fetch first|\[rejected\]/i.test(text)) return new PluginError('service-refused', { reason: 'non-fast-forward' });
  return new PluginError('service-refused', { reason: 'refused' });
}

/** The fields of `kb.json` core copies into its record, or undefined when the file is not a valid `oep.kb/1`. */
function readKb(directory: string) {
  const path = join(directory, 'kb.json');
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info?.isFile() || info.size > kbFileLimit) return;
  let value: Record<string, unknown>;
  try { value = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>; } catch { return; }
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.format !== kbFormat) return;
  const { id, title, about = '' } = value;
  try { repositoryId(id); } catch { return; }
  if (typeof title !== 'string' || !title.trim() || title.length > 200 || typeof about !== 'string' || about.length > 500 ||
      /[\p{Cc}\p{Cf}\p{Cs}]/u.test(title + about)) return;
  return { id: id as string, title: title.trim(), about: about.trim() };
}

export class ServiceRepositories {
  readonly #connection: ServiceConnection;
  readonly #repositories: AppRepositories;
  readonly #git: GitRunner;
  readonly #failure: Failure;

  constructor(connection: ServiceConnection, repositories: AppRepositories, stateRoot: string, failure: Failure,
    options: { executable?: string } = {}) {
    this.#connection = connection;
    this.#repositories = repositories;
    this.#failure = failure;
    this.#git = new GitRunner(join(stateRoot, 'git'), options);
  }

  /**
   * A connection or service failure with its issue: `service-signed-out` when a sign-in is needed, `service-unreachable`
   * when the service cannot be reached, otherwise `service-unavailable`. Refusals and local codes pass through.
   */
  private unavailable(error: unknown): never {
    if (error instanceof PluginError) throw error;
    if (error instanceof GitError && (error.reason === 'too-large' || error.reason === 'rejected')) throw refused(error);
    if (error instanceof GitError && error.reason === 'git-missing') throw new PluginError('git-missing');
    if (error instanceof GitError && error.reason === 'cancelled') throw new PluginError('cancelled');
    const { issue } = this.#failure(error);
    throw new PluginError(signedOutIssues.has(issue) ? 'service-signed-out' : unreachableIssues.has(issue) ? 'service-unreachable' :
      'service-unavailable', { issue });
  }

  private async withService<T>(signal: AbortSignal, work: (access: Access) => Promise<T>) {
    try {
      return await this.#connection.withAccess(undefined, signal, async access => {
        await this.#connection.checkService(access, signal);
        return work(access);
      });
    } catch (error) { return this.unavailable(error); }
  }

  private run(directory: string, args: readonly string[], options: { signal?: AbortSignal; credential?: Access['credential'] } = {}) {
    return this.#git.run(['--work-tree', directory, '-c', 'core.quotePath=false', ...args], { gitDir: join(directory, '.git'), ...options });
  }

  private async text(directory: string, args: readonly string[], signal?: AbortSignal) {
    return (await this.run(directory, args, { signal })).toString('utf8').trim();
  }

  /** `repo.service`: the connection's state, a Marketplace sign-in (with the host's trust confirmation), or a sign-out. */
  async service(params: Record<string, unknown>, signal: AbortSignal) {
    const { action } = params;
    requirePlugin(action === 'status' || action === 'connect' || action === 'disconnect', 'runtime-input');
    if (action === 'status') {
      try { return { connection: this.#connection.current() ?? null }; }
      catch (error) { return this.unavailable(error); }
    }
    if (action === 'disconnect') {
      try { this.#connection.disconnect(); } catch (error) { return this.unavailable(error); }
      return { connection: null };
    }
    // Only the address comes from the page. The fingerprint and system trust come from OEP's own trust dialog, which
    // the host adds after the person confirmed (app-frame.js `repo.service`). Operator tokens are not taken here.
    requirePlugin(Object.keys(params).every(key => ['action', 'url', 'fingerprint', 'useSystemTrust'].includes(key)) &&
      typeof params.url === 'string' && params.url.length <= 2048 &&
      (params.fingerprint === undefined || typeof params.fingerprint === 'string') &&
      (params.useSystemTrust === undefined || typeof params.useSystemTrust === 'boolean'), 'runtime-input');
    try {
      return await this.#connection.connect({ action: 'connect', url: params.url, fingerprint: params.fingerprint,
        useSystemTrust: params.useSystemTrust }, signal);
    } catch (error) {
      if (error instanceof GitError && error.reason === 'cancelled' || signal.aborted) throw new PluginError('cancelled');
      // A certificate to confirm, or why the sign-in failed, as the legacy broker reports it: no secret in either.
      return { connection: null, ...this.#failure(error) };
    }
  }

  /** `repo.serviceList`: the member's `repo` KBs, each with the id of this Application's local copy, if any. */
  async list(plugin: string, signal: AbortSignal) {
    const records = (await this.#repositories.list(plugin)).repos;
    const local = new Map(records.flatMap(record => {
      const remote = record.remote as ServiceRemote | undefined;
      return remote?.repositoryId ? [[remote.repositoryId, record.id]] : [];
    }));
    return this.withService(signal, async ({ client }) => ({
      repositories: (await client.repoKinds(signal)).map(repo => ({ repositoryId: repo.id, kbId: repo.kbId, name: repo.name,
        local: local.get(repo.id) ?? null })),
    }));
  }

  /**
   * `repo.clone`: clones a `repo` KB into `repos/<id>`, where the id comes from its `kb.json`. A clone whose `kb.json` is
   * not `oep.kb/1` with a valid id is refused (`repo-invalid`) and its partial folder deleted; an id that already exists
   * here is refused with `repo-exists`.
   */
  async clone(plugin: string, params: Record<string, unknown>, signal: AbortSignal) {
    requirePlugin(Object.keys(params).every(key => key === 'repositoryId'), 'runtime-input');
    let id: string;
    try { id = serviceRepositoryId(params.repositoryId); } catch { throw new PluginError('runtime-input'); }
    requirePlugin(this.#repositories.gitFound && this.#git.available, 'git-missing');
    const folder = this.#repositories.folder(plugin);
    const temporary = join(folder, '.clone-' + randomUUID());
    try {
      const { repo, serviceId } = await this.withService(signal, async ({ client, connection, credential }) => {
        const repo = await client.getRepoKind(id, signal);
        await this.#git.run(['clone', '-q', '--no-tags', '--branch', branch, '--single-branch', '--', repo.remote, temporary],
          { credential, signal }).catch(error => {
          // A KB nobody pushed to yet has no `main`: there is nothing valid to clone.
          if (error instanceof GitError && error.reason === 'not-found') throw new PluginError('repo-invalid');
          throw error;
        });
        return { repo, serviceId: connection.serviceId };
      });
      const kb = readKb(temporary);
      requirePlugin(kb, 'repo-invalid');
      requirePlugin(await this.text(temporary, ['symbolic-ref', '-q', 'HEAD'], signal).catch(() => '') === 'refs/heads/' + branch,
        'repo-invalid');
      return await this.#repositories.serialize(plugin, kb.id, async () => {
        const target = join(folder, kb.id);
        requirePlugin(!existsSync(target) && !this.#repositories.record(plugin, kb.id), 'repo-exists');
        renameSync(temporary, target);
        const now = new Date().toISOString();
        const record: RepositoryRecord = { format: 'oep.repo/1', id: kb.id, title: kb.title, about: kb.about, created: now,
          updated: now, remote: { serviceId, repositoryId: repo.id, kbId: repo.kbId } satisfies ServiceRemote };
        this.#repositories.writeRecord(plugin, record);
        return this.#repositories.view(plugin, record);
      });
    } catch (error) {
      return this.unavailable(error);
    } finally {
      rmSync(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }

  /**
   * `repo.remote`: `create` makes an empty `repo` KB on the service, records it and pushes; `push` sends `main` as a
   * fast-forward; `pull` takes the service's `main` only as a fast-forward (`repo-diverged` otherwise) and copies
   * `title` and `about` from `kb.json` into the record. Every action names the HEAD it expects.
   */
  async remote(plugin: string, params: Record<string, unknown>, signal: AbortSignal) {
    requirePlugin(Object.keys(params).every(key => ['id', 'action', 'expectedHead'].includes(key)), 'runtime-input');
    const id = repositoryId(params.id);
    const { action, expectedHead } = params;
    requirePlugin(action === 'create' || action === 'push' || action === 'pull', 'runtime-input');
    requirePlugin(expectedHead === null || typeof expectedHead === 'string' && headPattern.test(expectedHead), 'runtime-input');
    requirePlugin(this.#repositories.gitFound && this.#git.available, 'git-missing');
    return this.#repositories.serialize(plugin, id, async () => {
      const record = this.#repositories.record(plugin, id);
      requirePlugin(record, 'runtime-forbidden');
      const directory = this.#repositories.directory(plugin, id);
      const current = await this.#repositories.head(directory);
      requirePlugin(current === expectedHead, 'repo-changed');
      const remote = record.remote as ServiceRemote | undefined;
      if (action === 'create') {
        requirePlugin(!remote?.repositoryId, 'repo-exists');
        // Nothing to push yet: the first import makes the root commit.
        requirePlugin(current, 'runtime-input');
        return this.create(plugin, record, directory, current, signal);
      }
      requirePlugin(remote?.repositoryId, 'runtime-input');
      if (action === 'push') {
        requirePlugin(current, 'runtime-input');
        return this.withService(signal, async access => {
          const repo = await this.serviceRepository(access, remote, signal);
          await this.push(directory, repo.remote, access, signal);
          return { head: current, pushed: true };
        });
      }
      requirePlugin((await this.#repositories.changes(directory)).length === 0, 'repo-dirty');
      return this.pull(plugin, record, directory, current, remote, signal);
    });
  }

  /** The service's copy of a recorded remote, checked to be the same KB (`identity-changed` otherwise). */
  private async serviceRepository({ client, connection }: Access, remote: ServiceRemote, signal: AbortSignal) {
    if (connection.serviceId !== remote.serviceId) throw new SourceError('identity-changed');
    const repo = await client.getRepoKind(remote.repositoryId, signal);
    if (repo.kbId !== remote.kbId) throw new SourceError('identity-changed');
    return repo;
  }

  private async push(directory: string, url: string, { credential }: Access, signal: AbortSignal) {
    // No force: the service takes only a fast-forward; its secret scan and size limit apply as for every push. The
    // service's remote comes after --, so it can never be read as a Git option.
    await this.run(directory, ['push', '--no-verify', '--', url, 'refs/heads/' + branch + ':refs/heads/' + branch],
      { credential, signal });
  }

  private async create(plugin: string, record: RepositoryRecord, directory: string, current: string, signal: AbortSignal) {
    // The same local repository always asks with the same key, so a retry after a failed push reuses the service KB.
    const key = 'oep-app-' + createHash('sha256').update([plugin, record.id, record.created].join('\0')).digest('hex').slice(0, 40);
    return this.withService(signal, async access => {
      let repo;
      try { repo = await access.client.createRepoKind(record.title, key, signal); }
      catch (error) {
        // A server from before `kind: "repo"` refuses the kind with 400 (design §6.5: 「知識服務版本太舊」).
        if (error instanceof ServiceFailure && error.status === 400) throw new PluginError('service-refused', { reason: 'service-outdated' });
        throw error;
      }
      const remote: ServiceRemote = { serviceId: access.connection.serviceId, repositoryId: repo.id, kbId: repo.kbId };
      this.#repositories.writeRecord(plugin, { ...record, remote, updated: new Date().toISOString() });
      await this.run(directory, ['remote', 'add', '--', 'origin', repo.remote], { signal }).catch(() =>
        this.run(directory, ['remote', 'set-url', '--', 'origin', repo.remote], { signal }));
      await this.push(directory, repo.remote, access, signal);
      return { head: current, remote: { repositoryId: repo.id, kbId: repo.kbId }, pushed: true };
    });
  }

  private async ancestor(directory: string, older: string, newer: string, signal: AbortSignal) {
    try {
      await this.run(directory, ['merge-base', '--is-ancestor', older, newer], { signal });
      return true;
    } catch (error) {
      if (error instanceof GitError && error.reason === 'failed') return false;
      throw error;
    }
  }

  private async pull(plugin: string, record: RepositoryRecord, directory: string, current: string | null, remote: ServiceRemote,
    signal: AbortSignal) {
    const fetched = await this.withService(signal, async access => {
      const repo = await this.serviceRepository(access, remote, signal);
      await this.run(directory, ['fetch', '-q', '--no-tags', '--', repo.remote, '+refs/heads/' + branch + ':refs/remotes/origin/' + branch],
        { credential: access.credential, signal });
      return this.text(directory, ['rev-parse', '--verify', '-q', 'refs/remotes/origin/' + branch + '^{commit}'], signal);
    });
    if (fetched === current) return { head: current, updated: false };
    if (current && await this.ancestor(directory, fetched, current, signal)) return { head: current, updated: false, ahead: true };
    requirePlugin(!current || await this.ancestor(directory, current, fetched, signal), 'repo-diverged');
    await this.run(directory, current ? ['merge', '--ff-only', '-q', fetched] : ['reset', '-q', '--hard', fetched], { signal })
      .catch(error => this.unavailable(error));
    // After a pull, core's record takes the KB's own title and about (§3.5).
    const kb = readKb(directory);
    if (kb && (kb.title !== record.title || kb.about !== record.about)) {
      this.#repositories.writeRecord(plugin, { ...record, ...(this.#repositories.record(plugin, record.id) ?? {}), title: kb.title,
        about: kb.about, updated: new Date().toISOString() });
    }
    return { head: await this.#repositories.head(directory), updated: true };
  }
}
