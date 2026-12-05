import { createHash, randomUUID, X509Certificate } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { GitError, type GitCredential } from '../knowledge-git/git.ts';
import type { KnowledgeStore } from '../../../../packages/knowledge/src/store.ts';
import { SourceError } from './folder.ts';
import { gitBranch, type SourceGit } from './git.ts';
import { discover, memberToken, OpenLabClient, repositoryId, serviceOrigin, type Repository, type ServiceInfo } from './openlab-client.ts';

export type CredentialStore = { read(name: string): string | undefined; write(name: string, value: string): void };
export type ManagedSource = { kind: 'service'; serviceId: string; repositoryId: string; name: string; repositoryKind: Repository['kind'] };
type Connection = ServiceInfo & { origin: string; username: string; certificate?: string };
type Subscription = ManagedSource & { id: string; kbId: string; branch: string; cursor?: string; stopped?: boolean; authRequired?: boolean };
export type LiveReceipt = { sourceId: string; kbId: string; commit: string; importedAt: string; revision: string };
type State = { current?: string; connections: Record<string, Connection>; subscriptions: Record<string, Subscription> };
type Status = { state: 'live' | 'offline' | 'updating' | 'error'; issue?: string; reset?: boolean };
type Worker = { abort: AbortController; job: Promise<void> };
type Access = { connection: Connection; client: OpenLabClient; credential: GitCredential };
type Checkout = (id: string, repo: Pick<Repository, 'kbId' | 'kind'>, signal: AbortSignal) => SourceGit;
type Failure = (error: unknown) => { issue: string };

const serviceKey = (connection: Connection) => 'OEP_KB_SERVICE_' + createHash('sha256')
  .update(JSON.stringify([connection.serviceId, connection.origin, connection.username])).digest('hex').toUpperCase();

const details = (connection: Connection) => {
  const { certificate, ...visible } = connection;
  return { ...visible, fingerprint: certificate && new X509Certificate(certificate).fingerprint256 };
};

export class OpenLab {
  readonly #root: string;
  readonly #store: KnowledgeStore;
  readonly #credentials: CredentialStore;
  readonly #checkout: Checkout;
  readonly #failure: Failure;
  #state: State;
  readonly #tokens = new Map<string, string>();
  readonly #workers = new Map<string, Worker>();
  readonly #status = new Map<string, Status>();
  #closed = false;
  #stateUnreadable = false;

  constructor(root: string, store: KnowledgeStore, credentials: CredentialStore, checkout: Checkout, failure: Failure) {
    this.#root = root;
    this.#store = store;
    this.#credentials = credentials;
    this.#checkout = checkout;
    this.#failure = failure;
    const path = join(root, 'openlab.json');
    this.#state = { connections: {}, subscriptions: {} };
    if (existsSync(path)) {
      try {
        const saved = JSON.parse(readFileSync(path, 'utf8')) as State;
        if (!saved.connections || !saved.subscriptions || Array.isArray(saved.connections) || Array.isArray(saved.subscriptions)) {
          throw new SourceError('service-state');
        }
        this.#state = saved;
      } catch { this.#stateUnreadable = true; }
    }
  }

  private persist(state: State) {
    mkdirSync(this.#root, { recursive: true });
    const path = join(this.#root, 'openlab.json');
    const temp = path + '.tmp';
    try {
      writeFileSync(temp, JSON.stringify(state), { flush: true });
      renameSync(temp, path);
      this.#state = state;
      this.#stateUnreadable = false;
    } finally { rmSync(temp, { force: true }); }
  }

  private saveSubscription(subscription: Subscription) {
    this.persist({ ...this.#state, subscriptions: { ...this.#state.subscriptions, [subscription.id]: subscription } });
  }

  start() { for (const id of Object.keys(this.#state.subscriptions)) this.startOne(id); }

  async stop() {
    this.#closed = true;
    const active = [...this.#workers.values()];
    for (const worker of active) worker.abort.abort();
    await Promise.allSettled(active.map(worker => worker.job));
    this.#tokens.clear();
  }

  private connection(id: unknown = this.#state.current) {
    const connection = typeof id === 'string' && Object.hasOwn(this.#state.connections, id) ? this.#state.connections[id] : undefined;
    if (!connection) throw new SourceError('service-connect');
    return connection;
  }

  private certificateFile(certificate: string) {
    const cert = new X509Certificate(certificate);
    const path = join(this.#root, cert.fingerprint256.replaceAll(':', '').toLowerCase() + '.pem');
    mkdirSync(this.#root, { recursive: true });
    try { writeFileSync(path, certificate, { flag: 'wx' }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    if (!cert.raw.equals(new X509Certificate(readFileSync(path)).raw)) throw new SourceError('service-certificate');
    const publicKey = 'sha256//' + createHash('sha256').update(cert.publicKey.export({ type: 'spki', format: 'der' })).digest('base64');
    return { certificate: path, publicKey };
  }

  private access(id: unknown): Access {
    const connection = this.connection(id);
    const key = serviceKey(connection);
    let token = this.#tokens.get(key);
    if (!token) {
      try { token = this.#credentials.read(key); }
      catch { throw new SourceError('service-credentials'); }
      if (!memberToken(token)) throw new SourceError('service-auth');
      this.#tokens.set(key, token);
    }
    const client = new OpenLabClient(connection.origin, token, connection.certificate);
    const tls = connection.certificate && this.certificateFile(connection.certificate) || undefined;
    return { client, connection, credential: { username: connection.username, token, tls } };
  }

  private async checkService({ connection }: Access, signal: AbortSignal) {
    const info = await new OpenLabClient(connection.origin, '', connection.certificate).info(signal);
    if (info.serviceId !== connection.serviceId) throw new SourceError('identity-changed');
    return info;
  }

  private async connect(input: Record<string, unknown>, signal: AbortSignal) {
    const origin = serviceOrigin(input.url);
    const token = typeof input.token === 'string' ? input.token.trim() : undefined;
    if (!memberToken(token)) throw new SourceError('service-auth');
    const known = Object.values(this.#state.connections).find(item => item.origin === origin)?.certificate;
    const { cert, info } = await discover(origin, known, input.fingerprint, signal);
    const username = await new OpenLabClient(origin, token, cert).member(signal);
    signal.throwIfAborted();
    if (this.#closed) throw new GitError('cancelled');
    const connection = { ...info, origin, username, certificate: cert };
    const key = serviceKey(connection);
    try { this.#credentials.write(key, token); }
    catch { throw new SourceError('service-credentials'); }
    const affected = Object.values(this.#state.subscriptions).filter(item => item.serviceId === info.serviceId);
    const subscriptions = { ...this.#state.subscriptions };
    for (const item of affected) subscriptions[item.id] = { ...item, authRequired: undefined };
    this.persist({ current: info.serviceId, connections: { ...this.#state.connections, [info.serviceId]: connection }, subscriptions });
    this.#tokens.set(key, token);
    await Promise.allSettled(affected.map(item => this.stopOne(item.id)));
    for (const item of affected) this.startOne(item.id);
    return { connection: details(connection) };
  }

  private receipts() {
    return new Map(this.#store.liveSourceEditions().map(({ vault, receipt }) => {
      const parsed = JSON.parse(receipt) as LiveReceipt;
      return [parsed.sourceId, { ...parsed, vault }];
    }));
  }

  subscriptions() {
    const receipts = this.receipts();
    return Object.values(this.#state.subscriptions).map(item => {
      const { cursor: _cursor, authRequired, ...source } = item;
      const status = this.#status.get(item.id) ?? (authRequired ? { state: 'error', issue: 'service-auth' } : { state: 'offline' });
      return { ...source, ...status, ...receipts.get(item.id) };
    });
  }

  async handle(input: Record<string, unknown>, signal: AbortSignal) {
    if (input.action === 'connect') return this.connect(input, signal);
    if (input.action === 'connection') {
      if (this.#stateUnreadable) throw new SourceError('service-state');
      const connection = this.#state.current && this.#state.connections[this.#state.current];
      return { connection: connection ? details(connection) : undefined };
    }
    if (input.action === 'live-stop') {
      const id = repositoryId(input.subscription);
      const item = this.#state.subscriptions[id];
      if (!item) throw new SourceError('invalid-input');
      this.saveSubscription({ ...item, stopped: true });
      await this.stopOne(id);
      if (this.#state.subscriptions[id].stopped) this.#status.set(id, { state: 'offline' });
      return {};
    }
    const access = this.access(input.serviceId);
    const info = await this.checkService(access, signal);
    const { client } = access;
    if (input.action === 'repositories') return { repositories: await client.repositories(signal) };
    const id = repositoryId(input.repositoryId);
    if (input.action === 'branches') return { branches: await client.branches(id, signal) };
    if (input.action === 'create-branch') return { branch: await client.createBranch(id, gitBranch(input.branch), gitBranch(input.from), signal) };
    if (input.action !== 'subscribe') throw new SourceError('invalid-input');
    if (!info.events) throw new SourceError('live-unavailable');
    const branch = gitBranch(input.branch);
    const repo = await client.get(id, signal);
    if (!(await client.branches(id, signal)).some(entry => entry.name === branch)) throw new SourceError('live-branch-missing');
    signal.throwIfAborted();
    const previous = Object.values(this.#state.subscriptions).find(item => item.serviceId === info.serviceId && item.repositoryId === id && item.branch === branch);
    if (previous && previous.kbId !== repo.kbId) throw new SourceError('identity-changed');
    const subscription = { ...previous, ...this.source(info.serviceId, repo), id: previous?.id ?? randomUUID(), kbId: repo.kbId,
      branch, stopped: undefined, authRequired: undefined };
    this.saveSubscription(subscription);
    const current = this.#workers.get(subscription.id);
    if (current?.abort.signal.aborted || previous?.authRequired) await current?.job;
    this.startOne(subscription.id);
    return { subscription: subscription.id };
  }

  private source(serviceId: string, repo: Repository): ManagedSource {
    return { kind: 'service', serviceId, repositoryId: repo.id, name: repo.name, repositoryKind: repo.kind };
  }

  async authorSource(input: Record<string, unknown>, title: string | undefined, signal: AbortSignal) {
    const access = this.access(input.serviceId);
    const info = await this.checkService(access, signal);
    const { client, credential } = access;
    const mode = input.mode;
    let repo: Repository;
    if (mode === 'init' && title?.trim()) {
      repo = await client.initialize(title.trim(), repositoryId(input.requestId), signal);
    } else if (mode === 'clone') repo = await client.get(repositoryId(input.repositoryId), signal);
    else throw new SourceError('invalid-input');
    if (repo.kind !== 'bi') throw new SourceError('service-bi-only');
    return { source: this.source(info.serviceId, repo), repo, credential, branch: mode === 'clone' ? gitBranch(input.branch) : repo.defaultBranch };
  }

  async authorAccess(source: ManagedSource & { kbId: string }, signal: AbortSignal) {
    const access = this.access(source.serviceId);
    await this.checkService(access, signal);
    const repo = await access.client.get(source.repositoryId, signal);
    if (repo.kbId !== source.kbId || repo.kind !== source.repositoryKind) throw new SourceError('identity-changed');
    return { repo, credential: access.credential };
  }

  origin(source: ManagedSource) { return this.#state.connections[source.serviceId]?.origin; }

  private startOne(id: string) {
    const item = this.#state.subscriptions[id];
    if (this.#closed || this.#workers.has(id) || item.stopped || item.authRequired) return;
    const abort = new AbortController();
    this.#status.set(id, { state: 'updating' });
    const job = this.watch(id, abort.signal).catch(error => {
      if (!abort.signal.aborted) this.#status.set(id, { state: 'error', ...this.#failure(error) });
    }).finally(() => this.#workers.delete(id));
    this.#workers.set(id, { abort, job });
  }

  private async stopOne(id: string) {
    const worker = this.#workers.get(id);
    worker?.abort.abort();
    await worker?.job;
  }

  private async watch(id: string, signal: AbortSignal) {
    let backoff = 500;
    while (!signal.aborted) {
      const started = Date.now();
      try {
        const access = this.access(this.#state.subscriptions[id].serviceId);
        const info = await this.checkService(access, AbortSignal.any([signal, AbortSignal.timeout(30_000)]));
        if (!info.events) throw new SourceError('live-unavailable');
        await this.stream(id, access, signal);
        throw new SourceError('service-offline');
      } catch (error) {
        if (signal.aborted) return;
        const issue = this.#failure(error).issue;
        const offline = ['service-offline', 'service-busy', 'git-offline'].includes(issue) || error instanceof DOMException && error.name === 'TimeoutError';
        this.#status.set(id, { ...this.#status.get(id), state: offline ? 'offline' : 'error', issue: offline && issue === 'operation-failed' ? 'service-offline' : issue });
        if (issue === 'service-auth' || issue === 'git-auth') {
          this.#tokens.delete(serviceKey(this.connection(this.#state.subscriptions[id].serviceId)));
          this.saveSubscription({ ...this.#state.subscriptions[id], authRequired: true });
          return;
        }
      }
      if (Date.now() - started > 20_000) backoff = 500;
      await delay(backoff + Math.floor(Math.random() * backoff / 4), undefined, { signal, ref: false }).catch(() => {});
      backoff = Math.min(backoff * 2, 30_000);
    }
  }

  private async stream(id: string, access: Access, signal: AbortSignal) {
    const abort = new AbortController();
    const streamSignal = AbortSignal.any([signal, abort.signal]);
    const item = this.#state.subscriptions[id];
    let cursor = item.cursor;
    let ready = false;
    let dirty = false;
    let job: Promise<void> | undefined;
    let fatal: unknown;
    const enqueue = () => {
      dirty = true;
      if (job || !ready || streamSignal.aborted) return;
      job = (async () => {
        while (dirty && !streamSignal.aborted) {
          dirty = false;
          const checked = cursor;
          try {
            const issue = await this.refresh(item, access, AbortSignal.any([streamSignal, AbortSignal.timeout(90_000)]));
            streamSignal.throwIfAborted();
            const current = this.#state.subscriptions[id];
            if (checked !== current.cursor) this.saveSubscription({ ...current, cursor: checked });
            this.#status.set(id, { ...this.#status.get(id), state: 'live', issue });
          } catch (error) {
            if (streamSignal.aborted) return;
            const { issue } = this.#failure(error);
            if (['service-auth', 'service-busy', 'service-offline', 'git-auth', 'git-offline', 'service-certificate'].includes(issue)) {
              fatal = error;
              abort.abort();
              return;
            }
            this.#status.set(id, { ...this.#status.get(id), state: 'error',
              issue: ['invalid-folder', 'knowledge-package-invalid'].includes(issue) ? 'knowledge-package-invalid' : issue });
          }
        }
      })().finally(() => { job = undefined; if (dirty) enqueue(); });
    };
    const timer = setInterval(enqueue, 30_000);
    timer.unref();
    try {
      for await (const event of access.client.events(item.repositoryId, item.branch, cursor, streamSignal)) {
        cursor = event.cursor;
        if (event.kind === 'reset') this.#status.set(id, { ...this.#status.get(id) ?? { state: 'updating' }, reset: true });
        if (event.kind === 'ready') ready = true;
        enqueue();
      }
    } finally {
      clearInterval(timer);
      abort.abort();
      await job;
      if (fatal) throw fatal;
    }
  }

  private async refresh(item: Subscription, { client, credential }: Access, signal: AbortSignal) {
    const previous = this.receipts().get(item.id);
    const repo = await client.get(item.repositoryId, signal);
    if (repo.kbId !== item.kbId || repo.kind !== item.repositoryKind) throw new SourceError('identity-changed');
    const branch = (await client.branches(item.repositoryId, signal)).find(row => row.name === item.branch);
    if (!branch) throw new SourceError('live-branch-missing');
    if (branch.oid === previous?.commit) return;
    this.#status.set(item.id, { ...this.#status.get(item.id), state: 'updating' });
    const git = this.#checkout(item.id, repo, signal);
    const candidate = await git.follow(repo.remote, item.branch, previous?.commit, branch.oid, credential);
    signal.throwIfAborted();
    if (!candidate) {
      if (previous) throw new SourceError('incomplete');
      return 'live-unpublished';
    }
    const receipt: LiveReceipt = { sourceId: item.id, kbId: item.kbId, commit: branch.oid, importedAt: new Date().toISOString(),
      revision: candidate.snapshot.publication.revision };
    this.#store.importLiveSourceEdition(candidate.portable, item.id, JSON.stringify(receipt));
  }
}
