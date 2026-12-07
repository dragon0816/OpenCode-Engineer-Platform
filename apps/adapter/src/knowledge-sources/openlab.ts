import { createHash, randomUUID, X509Certificate } from 'node:crypto';
import { addAbortListener } from 'node:events';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { GitError, type GitCredential } from '../knowledge-git/git.ts';
import type { KnowledgeStore } from '../../../../packages/knowledge/src/store.ts';
import { SourceError } from './folder.ts';
import { gitBranch, type SourceGit } from './git.ts';
import { CertificateOffer, discover, discoverPinned, memberToken, type LeafPin, OpenLabClient, readConnectCode, repositoryId, ServiceBusy, serviceOrigin,
  type Repository, type ServiceInfo } from './openlab-client.ts';

export type CredentialStore = { read(name: string): string | undefined; write(name: string, value: string): void };
export type ManagedSource = { kind: 'service'; serviceId: string; repositoryId: string; name: string; repositoryKind: Repository['kind'] };
// `pin` holds a system-trusted leaf named by a connect code. Every request that carries the token must reach it.
type Connection = ServiceInfo & { origin: string; username: string; certificate?: string; pin?: LeafPin };
type Discovered = { info: ServiceInfo; cert: string | undefined; pin?: LeafPin };
type Subscription = ManagedSource & { id: string; kbId: string; branch: string; cursor?: string; stopped?: boolean; authRequired?: boolean;
  diverged?: boolean; restart?: boolean; restartHead?: string; restore?: boolean };
export type LiveReceipt = { sourceId: string; kbId: string; commit: string; importedAt: string; revision: string };
type State = { current?: string; connections: Record<string, Connection>; subscriptions: Record<string, Subscription> };
type SubscriptionView = ManagedSource & { id: string; kbId: string; branch: string; stopped?: boolean; vault?: string } & Partial<LiveReceipt> & Status;
type Status = { state: 'live' | 'offline' | 'updating' | 'busy' | 'error'; issue?: string; reset?: boolean };
type Worker = { abort: AbortController; job?: Promise<void>; wake?: (id: string) => void };
type Access = { connection: Connection; client: OpenLabClient; credential: GitCredential };
type Checkout = (id: string, repo: Pick<Repository, 'kbId' | 'kind'>, signal: AbortSignal) => SourceGit;
type Failure = (error: unknown) => { issue: string };
const isBusy = (issue: string) => issue === 'git-busy' || issue === 'service-busy';
const offline = (issue: string) => issue === 'service-offline' || issue === 'git-offline';
const needsSignIn = (issue: string) => issue === 'service-auth' || issue === 'git-auth';
const jitter = (max: number) => Math.floor(Math.random() * max);
const metadataTimeout = 30_000;
const reconcileInterval = 120_000;
export async function waitForMetadata<T>(value: Promise<T>, signal: AbortSignal) {
  // A caller can stop waiting without cancelling the read shared by other subscriptions.
  const cancelled = Promise.withResolvers<never>();
  using listener = addAbortListener(signal, () => cancelled.reject(signal.reason));
  // Await inside the scope: returning the race directly would dispose the abort listener before it settles.
  return await Promise.race([value, cancelled.promise]);
}

function liveFetchTimeout() {
  const requested = Number(process.env.OEP_KB_LIVE_FETCH_TIMEOUT_MS);
  return Number.isSafeInteger(requested) && requested >= 1_000 && requested <= 1_800_000 ? requested : 120_000;
}

const serviceKey = (connection: Connection) => 'OEP_KB_SERVICE_' + createHash('sha256')
  .update(JSON.stringify([connection.serviceId, connection.origin, connection.username])).digest('hex').toUpperCase();

const details = (connection: Connection) => {
  const { certificate, pin, ...visible } = connection;
  return { ...visible, fingerprint: certificate ? new X509Certificate(certificate).fingerprint256 : pin?.fingerprint };
};

export class OpenLab {
  readonly #root: string;
  readonly #store: KnowledgeStore;
  readonly #credentials: CredentialStore;
  readonly #checkout: Checkout;
  readonly #failure: Failure;
  #state: State;
  readonly #tokens = new Map<string, string>();
  #clients = new WeakMap<Connection, OpenLabClient>();
  readonly #workers = new Map<string, Worker>();
  readonly #status = new Map<string, Status>();
  readonly #refreshes = new Map<string, AbortController>();
  #enabled = false;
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

  start() {
    if (this.#closed) return;
    this.#enabled = true;
    for (const serviceId of Object.keys(this.#state.connections)) this.startService(serviceId);
  }

  pause() {
    this.#enabled = false;
    for (const worker of this.#workers.values()) worker.abort.abort();
    for (const [id, status] of this.#status) this.#status.set(id, { ...status, state: 'offline', issue: undefined, reset: undefined });
  }

  async stop() {
    this.#closed = true;
    this.pause();
    await Promise.allSettled([...this.#workers.values()].map(worker => worker.job));
    this.#tokens.clear();
    this.#clients = new WeakMap();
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
      this.#clients.delete(connection);
    }
    let client = this.#clients.get(connection);
    if (!client) {
      client = new OpenLabClient(connection.origin, token, connection.certificate, connection.pin?.fingerprint);
      this.#clients.set(connection, client);
    }
    const tls = connection.certificate ? this.certificateFile(connection.certificate) :
      connection.pin ? { publicKey: connection.pin.publicKey } : undefined;
    return { client, connection, credential: { username: connection.username, token, tls } };
  }

  private async checkService({ connection }: Access, signal: AbortSignal) {
    const info = await new OpenLabClient(connection.origin, '', connection.certificate, connection.pin?.fingerprint).info(signal);
    if (info.serviceId !== connection.serviceId) throw new SourceError('identity-changed');
    return info;
  }

  private async connect(input: Record<string, unknown>, signal: AbortSignal) {
    if (input.code !== undefined) {
      const code = readConnectCode(input.code);
      const discovered = await discoverPinned(code.origin, code.fingerprint, signal);
      if (discovered.info.serviceId !== code.serviceId) throw new SourceError('service-code-service');
      try { return await this.signIn(code.origin, code.token, discovered, signal, code.member); }
      catch (error) {
        // The leaf changed between the identity check and sign-in. The token was not sent.
        if (error instanceof SourceError && ['service-certificate', 'service-pin-changed'].includes(error.issue)) {
          throw new SourceError('service-fingerprint');
        }
        throw error;
      }
    }
    const origin = serviceOrigin(input.url);
    const token = typeof input.token === 'string' ? input.token.trim() : undefined;
    if (!memberToken(token)) throw new SourceError('service-auth');
    const known = Object.values(this.#state.connections).find(item => item.origin === origin);
    if (known?.pin) return this.signInPinned(known, known.pin, token, signal);
    const discovered = await discover(origin, known?.certificate, input.fingerprint, signal, input.useSystemTrust === true);
    if (known && discovered.info.serviceId !== known.serviceId) throw new SourceError('identity-changed');
    // A manually confirmed system-trusted leaf is checked for this sign-in only. Later requests use system trust.
    return this.signIn(origin, token, { ...discovered, pin: undefined }, signal, undefined, discovered.pin?.fingerprint);
  }

  /**
   * A connection made with a connect code keeps its system-trusted leaf pin when the member signs in again by hand.
   * Another leaf is refused before the token is sent; the member needs a new code from the administrator.
   */
  private async signInPinned(known: Connection, pin: LeafPin, token: string, signal: AbortSignal) {
    const changed = (error: unknown): never => {
      if (error instanceof CertificateOffer || error instanceof SourceError && error.issue === 'service-certificate') {
        throw new SourceError('service-pin-changed');
      }
      throw error;
    };
    const discovered = await discover(known.origin, undefined, pin.fingerprint, signal, true).catch(changed);
    if (discovered.info.serviceId !== known.serviceId) throw new SourceError('identity-changed');
    return this.signIn(known.origin, token, discovered, signal).catch(changed);
  }

  private async signIn(origin: string, token: string, { info, cert, pin }: Discovered, signal: AbortSignal, member?: string,
    confirmed = pin?.fingerprint) {
    const username = await new OpenLabClient(origin, token, cert, confirmed).member(signal);
    if (member !== undefined && username !== member) throw new SourceError('service-code-member');
    signal.throwIfAborted();
    if (this.#closed) throw new GitError('cancelled');
    const connection: Connection = { ...info, origin, username, certificate: cert, ...(pin && { pin }) };
    const key = serviceKey(connection);
    try { this.#credentials.write(key, token); }
    catch { throw new SourceError('service-credentials'); }
    const affected = Object.values(this.#state.subscriptions).filter(item => item.serviceId === info.serviceId);
    const subscriptions = { ...this.#state.subscriptions };
    for (const item of affected) subscriptions[item.id] = { ...item, authRequired: undefined };
    this.persist({ current: info.serviceId, connections: { ...this.#state.connections, [info.serviceId]: connection }, subscriptions });
    this.#tokens.set(key, token);
    const worker = this.#workers.get(info.serviceId);
    worker?.abort.abort();
    await worker?.job;
    this.startService(info.serviceId);
    return { connection: details(connection) };
  }

  private receipts() {
    return new Map(this.#store.liveSourceEditions(true).map(({ vault, receipt, active }) => {
      const parsed = JSON.parse(receipt) as LiveReceipt;
      return [parsed.sourceId, { ...parsed, vault, active }];
    }));
  }

  subscriptions(): SubscriptionView[] {
    const receipts = this.receipts();
    return Object.values(this.#state.subscriptions).map(item => {
      const { cursor: _cursor, authRequired, diverged, restart: _restart, restartHead: _restartHead, restore, ...source } = item;
      const receipt = receipts.get(item.id);
      const removed = receipt && !receipt.active && !restore;
      const status = this.#status.get(item.id) ?? (authRequired ? { state: 'error', issue: 'service-auth' } :
        diverged ? { state: 'error', issue: 'live-diverged' } : { state: 'offline' });
      if (removed) return { ...source, stopped: true, state: 'offline' };
      const { active, ...edition } = receipt ?? {};
      return { ...source, ...status, ...(active && edition) };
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
      this.#refreshes.get(id)?.abort();
      this.#status.set(id, { state: 'offline' });
      if (!this.activeSubscriptions(item.serviceId).length) this.#workers.get(item.serviceId)?.abort.abort();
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
    const existing = () => Object.values(this.#state.subscriptions)
      .find(item => item.serviceId === info.serviceId && item.repositoryId === id && item.branch === branch);
    const before = existing();
    if (before?.diverged || before?.restart) client.invalidateBranches(id);
    const [repo, branches] = await waitForMetadata(Promise.all([client.liveRepository(id), client.liveBranches(id, branch)]), signal);
    signal.throwIfAborted();
    const head = branches.find(entry => entry.name === branch);
    if (!head) throw new SourceError('live-branch-missing');
    const previous = existing();
    if (previous && previous.kbId !== repo.kbId) throw new SourceError('identity-changed');
    const idToUse = previous?.id ?? randomUUID();
    const installed = this.receipts().get(idToUse);
    const restart = previous?.restart || previous?.diverged;
    const subscription = { ...previous, ...this.source(info.serviceId, repo), id: idToUse, kbId: repo.kbId, branch,
      stopped: undefined, authRequired: undefined, diverged: undefined, restart: undefined,
      ...(restart && { cursor: undefined, restartHead: head.oid }), restore: installed && !installed.active || undefined };
    this.saveSubscription(subscription);
    this.#refreshes.get(subscription.id)?.abort();
    if (this.#enabled) this.#status.set(subscription.id, { state: 'updating' });
    this.startService(info.serviceId);
    this.#workers.get(info.serviceId)?.wake?.(subscription.id);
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

  private activeSubscriptions(serviceId: string) {
    const receipts = this.receipts();
    return Object.values(this.#state.subscriptions).filter(item => {
      const installed = receipts.get(item.id);
      return item.serviceId === serviceId && !item.stopped && !item.authRequired && (!installed || installed.active || item.restore);
    });
  }

  private startService(serviceId: string) {
    if (!this.#enabled || this.#workers.has(serviceId) || !this.activeSubscriptions(serviceId).length) return;
    const worker: Worker = { abort: new AbortController() };
    this.#workers.set(serviceId, worker);
    worker.job = this.watch(serviceId, worker).catch(error => {
      if (worker.abort.signal.aborted) return;
      for (const item of this.activeSubscriptions(serviceId)) {
        this.#status.set(item.id, { state: 'error', ...this.#failure(error) });
      }
    }).finally(() => {
      this.#workers.delete(serviceId);
      if (worker.abort.signal.aborted) this.startService(serviceId);
    });
  }

  private async watch(serviceId: string, worker: Worker) {
    const { signal } = worker.abort;
    let backoff = 500;
    while (!signal.aborted) {
      const started = Date.now();
      let retryAt = 0;
      try {
        const access = this.access(serviceId);
        const info = await this.checkService(access, AbortSignal.any([signal, AbortSignal.timeout(metadataTimeout)]));
        if (!info.events) throw new SourceError('live-unavailable');
        await this.stream(serviceId, access, info.serviceEvents, worker);
        throw new SourceError('service-offline');
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof ServiceBusy) retryAt = error.retryAt;
        const { issue } = this.#failure(error instanceof DOMException && error.name === 'TimeoutError' ? new SourceError('service-offline') : error);
        const items = this.activeSubscriptions(serviceId);
        for (const item of items) this.#status.set(item.id, { ...this.#status.get(item.id),
          state: isBusy(issue) ? 'busy' : offline(issue) ? 'offline' : 'error', issue });
        if (needsSignIn(issue)) {
          this.#tokens.delete(serviceKey(this.connection(serviceId)));
          const subscriptions = { ...this.#state.subscriptions };
          for (const item of items) subscriptions[item.id] = { ...item, authRequired: true };
          this.persist({ ...this.#state, subscriptions });
          return;
        }
        if (!items.length) return;
      }
      if (Date.now() - started > 20_000) backoff = 500;
      await delay(Math.min(2_147_483_647, Math.max(backoff + jitter(backoff / 4), retryAt - Date.now())),
        undefined, { signal, ref: false }).catch(() => {});
      backoff = Math.min(backoff * 2, 30_000);
    }
  }

  private async stream(serviceId: string, access: Access, shared: boolean, worker: Worker) {
    const first = this.activeSubscriptions(serviceId)[0];
    if (!first) return;
    const abort = new AbortController();
    const signal = AbortSignal.any([worker.abort.signal, abort.signal]);
    const due = new Map<string, number>();
    const retry = new Map<string, number>();
    let cursor = first.cursor;
    let ready = false;
    let job: Promise<void> | undefined;
    let fatal: unknown;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let branchQueries: Map<string, ReturnType<OpenLabClient['liveBranches']>> | undefined;

    const schedule = () => {
      clearTimeout(timer);
      if (!ready || signal.aborted || job || !due.size) return;
      timer = setTimeout(run, Math.min(2_147_483_647, Math.max(0, Math.min(...due.values()) - Date.now())));
      timer.unref();
    };
    const queue = (id: string, wait = 0) => {
      const when = Date.now() + wait;
      // A push must not bypass an outstanding rate-limit backoff.
      if (!retry.has(id) || !due.has(id)) due.set(id, Math.min(due.get(id) ?? when, when));
      schedule();
    };
    const enqueueAll = () => {
      access.client.invalidateBranches();
      branchQueries?.clear();
      const items = this.activeSubscriptions(serviceId);
      if (!items.length) worker.abort.abort();
      for (const item of items) queue(item.id);
    };

    const run = () => {
      const queries = new Map<string, ReturnType<OpenLabClient['liveBranches']>>();
      branchQueries = queries;
      job = (async () => {
        for (const [id, when] of due) {
          if (signal.aborted || when > Date.now()) continue;
          due.delete(id);
          const item = this.activeSubscriptions(serviceId).find(candidate => candidate.id === id);
          if (!item) continue;
          const checked = cursor;
          const refresh = new AbortController();
          this.#refreshes.set(id, refresh);
          const refreshSignal = AbortSignal.any([signal, refresh.signal]);
          try {
            let branches = queries.get(item.repositoryId);
            if (!branches) {
              branches = access.client.liveBranches(item.repositoryId);
              queries.set(item.repositoryId, branches);
            }
            const issue = await this.refresh(item, access, branches, refreshSignal);
            refreshSignal.throwIfAborted();
            retry.delete(id);
            const current = this.#state.subscriptions[id];
            if (checked !== current.cursor || current.diverged || current.restartHead || current.restore) {
              this.saveSubscription({ ...current, cursor: checked, ...(!issue && { diverged: undefined, restartHead: undefined, restore: undefined }) });
            }
            this.#status.set(id, { state: 'live', issue });
          } catch (error) {
            if (refreshSignal.aborted) continue;
            const { issue } = this.#failure(error);
            if (needsSignIn(issue) || offline(issue) || ['service-certificate', 'service-pin-changed', 'git-certificate'].includes(issue)) {
              fatal = error;
              abort.abort();
              return;
            }
            if (issue === 'live-diverged' && !item.diverged) this.saveSubscription({ ...this.#state.subscriptions[id], diverged: true });
            const busy = isBusy(issue);
            this.#status.set(id, { ...this.#status.get(id), state: busy ? 'busy' : 'error',
              issue: ['invalid-folder', 'knowledge-package-invalid'].includes(issue) ? 'knowledge-package-invalid' :
                issue === 'git-timeout' ? 'live-fetch-timeout' : issue });
            if (issue === 'changed') {
              queries.delete(item.repositoryId);
              access.client.invalidateBranches(item.repositoryId);
            }
            if (busy || issue === 'git-timeout' || issue === 'changed') {
              const backoff = Math.min((retry.get(id) ?? 500) * 2, 30_000);
              retry.set(id, backoff);
              const retryAt = error instanceof ServiceBusy ? error.retryAt : 0;
              due.set(id, Math.max(retryAt, Date.now() + backoff) + jitter(backoff));
            } else retry.delete(id);
          } finally { this.#refreshes.delete(id); }
        }
      })().catch(error => { fatal = error; abort.abort(); }).finally(() => { branchQueries = undefined; job = undefined; schedule(); });
    };

    worker.wake = id => queue(id, jitter(750));
    const reconcile = setInterval(enqueueAll, shared ? reconcileInterval : 30_000);
    reconcile.unref();
    try {
      const target = shared ? undefined : { kb: first.repositoryId, branch: first.branch };
      for await (const event of access.client.events(target, cursor, signal)) {
        cursor = event.cursor;
        if (event.kind === 'reset') {
          for (const item of this.activeSubscriptions(serviceId)) {
            this.#status.set(item.id, { ...this.#status.get(item.id) ?? { state: 'updating' }, reset: true });
          }
        } else if (event.kind === 'ready') {
          ready = true;
          enqueueAll();
        } else if ('target' in event) {
          access.client.invalidateBranches(event.target.kb);
          branchQueries?.delete(event.target.kb);
          const items = this.activeSubscriptions(serviceId);
          if (!items.length) worker.abort.abort();
          for (const item of items) {
            if (item.repositoryId === event.target.kb && item.branch === event.target.branch) queue(item.id, jitter(750));
          }
        }
      }
    } catch (error) {
      throw fatal ?? error;
    } finally {
      worker.wake = undefined;
      clearInterval(reconcile);
      clearTimeout(timer);
      abort.abort();
      await job;
      if (fatal) throw fatal;
    }
  }

  private async refresh(item: Subscription, { client, credential }: Access, heads: ReturnType<OpenLabClient['liveBranches']>, signal: AbortSignal) {
    const previous = this.receipts().get(item.id);
    if (previous && !previous.active && !item.restore) return;
    const [repo, branches] = await waitForMetadata(Promise.all([client.liveRepository(item.repositoryId), heads]), signal);
    signal.throwIfAborted();
    if (repo.kbId !== item.kbId || repo.kind !== item.repositoryKind) throw new SourceError('identity-changed');
    const branch = branches.find(row => row.name === item.branch);
    if (!branch) throw new SourceError('live-branch-missing');
    if (branch.oid === previous?.commit && !item.restart && !item.restartHead && !item.restore) {
      this.#store.trimLiveSourceHistory(previous.vault);
      return;
    }
    const restartHead = item.restart ? branch.oid : item.restartHead;
    if (item.restart) this.saveSubscription({ ...item, restart: undefined, restartHead });
    const fetchTimeout = liveFetchTimeout();
    this.#status.set(item.id, { ...this.#status.get(item.id), state: 'updating' });
    const deadline = AbortSignal.timeout(fetchTimeout + 60_000);
    const git = this.#checkout(item.id, repo, AbortSignal.any([signal, deadline]));
    const base = restartHead ?? previous?.commit;
    const candidate = await git.follow(repo.remote, item.branch, base === branch.oid ? undefined : base, branch.oid, credential,
      fetchTimeout).catch(error => { throw deadline.aborted ? new GitError('timeout') : error; });
    signal.throwIfAborted();
    if (!candidate) {
      if (previous) throw new SourceError('incomplete');
      return 'live-unpublished';
    }
    const receipt: LiveReceipt = { sourceId: item.id, kbId: item.kbId, commit: branch.oid, importedAt: new Date().toISOString(),
      revision: candidate.snapshot.publication.revision };
    this.#store.importLiveSourceEdition(candidate.portable, item.id, JSON.stringify(receipt), item.restore);
  }
}
