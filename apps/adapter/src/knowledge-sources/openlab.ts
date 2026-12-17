import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { GitError, type GitCredential } from '../knowledge-git/git.ts';
import type { KnowledgeStore } from '../../../../packages/knowledge/src/store.ts';
import { SourceError } from './folder.ts';
import { gitBranch, type SourceGit } from './git.ts';
import { GitEditionError } from '../../../../packages/knowledge/src/git/edition.ts';
import { AttachmentError, attachmentBranch, isAttachmentBranch, readAttachmentBundle } from '../../../../packages/knowledge/src/bi/attachments.ts';
import type { AttachmentStore } from '../knowledge-attachments/store.ts';
import { OpenLabClient, repositoryId, ServiceBusy, type Branch, type Repository, unreachableIssues } from './openlab-client.ts';
import { type Access, type ConnectionState, type CredentialStore, type MarketplaceTickets, metadataTimeout, ServiceConnection,
  waitForMetadata } from '../knowledge-service/connection.ts';

// The connection itself (address, Marketplace sign-in, token, trusted certificate) lives in core's neutral
// knowledge-service module, shared with the Knowledge app. This file keeps the frozen app's live subscriptions.
export { serviceKey, waitForMetadata, type CredentialStore, type MarketplaceTickets } from '../knowledge-service/connection.ts';
export type ManagedSource = { kind: 'service'; serviceId: string; repositoryId: string; name: string; repositoryKind: Repository['kind'] };
// `attachments` remembers the companion commit and edition whose attachments were last checked, so an unchanged pair is not
// fetched again; `invalid` keeps the note for a bundle that failed verification until the publisher replaces it.
type Subscription = ManagedSource & { id: string; kbId: string; branch: string; cursor?: string; stopped?: boolean; authRequired?: boolean;
  diverged?: boolean; restart?: boolean; restartHead?: string; restore?: boolean;
  attachments?: { commit: string; revision: string; invalid?: boolean } };
// Notes about attached pages. The edition itself was verified and imported, so the subscription stays healthy.
const attachmentNotes = new Set(['live-attachments-invalid', 'live-attachments-unavailable']);
const attachmentRetryLimit = 5 * 60_000;
type HandleResult = { connection?: ReturnType<ServiceConnection['current']>; repositories?: Repository[]; branches?: Branch[]; branch?: Branch;
  subscription?: string };
export type LiveReceipt = { sourceId: string; kbId: string; commit: string; importedAt: string; revision: string };
type State = ConnectionState & { subscriptions: Record<string, Subscription> };
type SubscriptionView = ManagedSource & { id: string; kbId: string; branch: string; stopped?: boolean; vault?: string } & Partial<LiveReceipt> & Status;
type Status = { state: 'live' | 'offline' | 'updating' | 'busy' | 'error'; issue?: string; reset?: boolean };
type Worker = { abort: AbortController; job?: Promise<void>; wake?: (id: string) => void };
type Checkout = (id: string, repo: Pick<Repository, 'kbId' | 'kind'>, signal: AbortSignal) => SourceGit;
type Failure = (error: unknown) => { issue: string };
const isBusy = (issue: string) => issue === 'git-busy' || issue === 'service-busy';
const offline = (issue: string) => unreachableIssues.includes(issue) || issue === 'git-offline';
const needsSignIn = (issue: string) => issue === 'service-auth' || issue === 'git-auth';
const marketplaceIssues = ['service-marketplace-sign-in', 'service-marketplace-account', 'service-marketplace-offline',
  'service-marketplace-unsupported', 'service-marketplace-refused', 'service-marketplace-session'];
// The worker stops for these until the person acts: retrying would only spend tickets (and, for a refused fresh ticket,
// failed redeems that count against the KB server's address at the Marketplace).
const stopsForPerson = ['service-marketplace-sign-in', 'service-marketplace-account', 'service-marketplace-session'];

const jitter = (max: number) => Math.floor(Math.random() * max);
const reconcileInterval = 120_000;

function liveFetchTimeout() {
  const requested = Number(process.env.OEP_KB_LIVE_FETCH_TIMEOUT_MS);
  return Number.isSafeInteger(requested) && requested >= 1_000 && requested <= 1_800_000 ? requested : 120_000;
}

export class OpenLab {
  readonly #store: KnowledgeStore;
  readonly #checkout: Checkout;
  readonly #failure: Failure;
  readonly #shared: ServiceConnection;
  readonly #ownsConnection: boolean;
  readonly #workers = new Map<string, Worker>();
  readonly #status = new Map<string, Status>();
  readonly #refreshes = new Map<string, AbortController>();
  attachments?: AttachmentStore;
  #enabled = false;
  #closed = false;

  /**
   * `shared` is core's knowledge-service connection. Without it (tests of this app alone), this app keeps its own
   * connection in `root`, the place it always used.
   */
  constructor(root: string, store: KnowledgeStore, credentials: CredentialStore, checkout: Checkout, failure: Failure,
    shared?: ServiceConnection) {
    this.#store = store;
    this.#checkout = checkout;
    this.#failure = failure;
    this.#shared = shared ?? new ServiceConnection(root, credentials, failure);
    this.#ownsConnection = !shared;
    this.#shared.hooks = {
      // A new token clears the sign-in state of this service's subscriptions in the same save.
      tokenSaved: (serviceId, state) => {
        const subscriptions = { ...(state.subscriptions ?? {}) } as Record<string, Subscription>;
        for (const item of Object.values(subscriptions)) {
          if (item.serviceId === serviceId && item.authRequired) subscriptions[item.id] = { ...item, authRequired: undefined };
        }
        return { ...state, subscriptions };
      },
      tokenStored: serviceId => {
        const { subscriptions } = this.#state;
        for (const [id, status] of this.#status) {
          if (subscriptions[id]?.serviceId === serviceId && status.issue && (needsSignIn(status.issue) ||
              marketplaceIssues.includes(status.issue))) this.#status.delete(id);
        }
      },
      signedIn: async serviceId => {
        const worker = this.#workers.get(serviceId);
        worker?.abort.abort();
        await worker?.job;
        this.startService(serviceId);
      },
    };
  }

  get #state(): State {
    const state = this.#shared.state;
    return (state.subscriptions ? state : { ...state, subscriptions: {} }) as State;
  }

  private persist(state: State) { this.#shared.persist(state); }

  private saveSubscription(subscription: Subscription) {
    this.persist({ ...this.#state, subscriptions: { ...this.#state.subscriptions, [subscription.id]: subscription } });
  }

  /** Connects OEP's Marketplace sign-in, which issues the identity tickets exchanged for KB tokens. */
  useMarketplace(tickets: MarketplaceTickets) { this.#shared.useMarketplace(tickets); }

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
    if (this.#ownsConnection) this.#shared.close();
  }

  private connection(id: unknown = this.#state.current) { return this.#shared.connection(id); }
  private accessFor(id: unknown, signal: AbortSignal) { return this.#shared.accessFor(id, signal); }
  private withAccess<T>(id: unknown, signal: AbortSignal, work: (access: Access) => Promise<T>) {
    return this.#shared.withAccess(id, signal, work);
  }
  private checkService(access: Access, signal: AbortSignal) { return this.#shared.checkService(access, signal); }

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

  async handle(input: Record<string, unknown>, signal: AbortSignal): Promise<HandleResult> {
    if (input.action === 'connect' || input.action === 'reconnect') return this.#shared.connect(input, signal);
    if (input.action === 'connection') return { connection: this.#shared.current() };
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
    if (input.action === 'repositories') {
      return this.withAccess(input.serviceId, signal, async access => {
        await this.checkService(access, signal);
        return { repositories: await access.client.repositories(signal) };
      });
    }
    const id = repositoryId(input.repositoryId);
    if (input.action === 'branches') {
      return this.withAccess(input.serviceId, signal, async access => {
        await this.checkService(access, signal);
        // Companion attachment branches are not editions, so they are never offered for subscription.
        return { branches: (await access.client.branches(id, signal)).filter(({ name }) => !isAttachmentBranch(name)) };
      });
    }
    if (input.action === 'create-branch') {
      return this.withAccess(input.serviceId, signal, async access => {
        await this.checkService(access, signal);
        return { branch: await access.client.createBranch(id, gitBranch(input.branch), gitBranch(input.from), signal) };
      });
    }
    if (input.action !== 'subscribe') throw new SourceError('invalid-input');
    return this.withAccess(input.serviceId, signal, access => this.subscribe(access, id, input, signal));
  }

  private async subscribe(access: Access, id: string, input: Record<string, unknown>, signal: AbortSignal) {
    const info = await this.checkService(access, signal);
    const { client } = access;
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
    return this.withAccess(input.serviceId, signal, async access => {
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
    });
  }

  async authorAccess(source: ManagedSource & { kbId: string }, signal: AbortSignal) {
    return this.withAccess(source.serviceId, signal, async access => {
      await this.checkService(access, signal);
      const repo = await access.client.get(source.repositoryId, signal);
      if (repo.kbId !== source.kbId || repo.kind !== source.repositoryKind) throw new SourceError('identity-changed');
      return { repo, credential: access.credential };
    });
  }

  origin(source: ManagedSource) { return this.#shared.origin(source.serviceId); }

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
        const access = await this.accessFor(serviceId, AbortSignal.any([signal, AbortSignal.timeout(metadataTimeout)]));
        const info = await this.checkService(access, AbortSignal.any([signal, AbortSignal.timeout(metadataTimeout)]));
        if (!info.events) throw new SourceError('live-unavailable');
        await this.stream(serviceId, access, info.serviceEvents, worker);
        throw new SourceError('service-offline');
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof ServiceBusy) retryAt = error.retryAt;
        let { issue } = this.#failure(error instanceof DOMException && error.name === 'TimeoutError' ? new SourceError('service-offline') : error);
        let renewed = false;
        if (needsSignIn(issue) && this.connection(serviceId).auth === 'marketplace') {
          // A refused Marketplace token is renewed with a fresh identity ticket; the stream reopens after the backoff.
          this.#shared.dropToken(serviceId);
          const failed = await this.#shared.renew(serviceId, AbortSignal.any([signal, AbortSignal.timeout(metadataTimeout)]))
            .then(() => undefined, (failure: unknown) => this.#failure(failure).issue);
          if (signal.aborted) return;
          renewed = !failed;
          if (failed) issue = failed;
        }
        const items = this.activeSubscriptions(serviceId);
        if (!renewed) {
          for (const item of items) this.#status.set(item.id, { ...this.#status.get(item.id),
            state: isBusy(issue) ? 'busy' : offline(issue) || issue === 'service-marketplace-offline' ? 'offline' : 'error', issue });
        }
        if (!renewed && (needsSignIn(issue) || stopsForPerson.includes(issue))) {
          this.#shared.dropToken(serviceId);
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
    // Attached pages that could not be downloaded are tried again later without delaying edition updates.
    const attachmentRetry = new Map<string, number>();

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
            // A broken or unavailable attachment bundle is only a note: the edition itself was verified and imported.
            const issue = await this.refresh(item, access, branches, refreshSignal);
            refreshSignal.throwIfAborted();
            retry.delete(id);
            const current = this.#state.subscriptions[id];
            if (checked !== current.cursor || current.diverged || current.restartHead || current.restore) {
              this.saveSubscription({ ...current, cursor: checked, ...((!issue || attachmentNotes.has(issue)) && { diverged: undefined, restartHead: undefined, restore: undefined }) });
            }
            this.#status.set(id, { state: 'live', issue });
            if (issue === 'live-attachments-unavailable') {
              const wait = Math.min((attachmentRetry.get(id) ?? 2_500) * 2, attachmentRetryLimit);
              attachmentRetry.set(id, wait);
              const when = Date.now() + wait + jitter(wait);
              due.set(id, Math.min(due.get(id) ?? when, when));
            } else attachmentRetry.delete(id);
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
            if (item.repositoryId === event.target.kb && (item.branch === event.target.branch ||
                attachmentBranch(item.branch) === event.target.branch)) queue(item.id, jitter(750));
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
    const companion = branches.find(row => row.name === attachmentBranch(item.branch));
    if (branch.oid === previous?.commit && !item.restart && !item.restartHead && !item.restore) {
      this.#store.trimLiveSourceHistory(previous.vault);
      return this.syncAttachments(item, repo, credential, companion, previous, signal);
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
    const imported = this.receipts().get(item.id);
    return imported && this.syncAttachments(this.#state.subscriptions[item.id] ?? item, repo, credential, companion, imported, signal);
  }

  /**
   * Stores the attachments of the edition this subscription just verified. Older OEP versions never fetch the companion
   * branch. A bundle bound to another edition is skipped until its edition arrives; a broken one never blocks the edition.
   */
  private async syncAttachments(item: Subscription, repo: Repository, credential: GitCredential, companion: Branch | undefined,
    edition: { vault: string; revision: string }, signal: AbortSignal) {
    const store = this.attachments;
    if (!store || !companion) return;
    if (item.attachments?.commit === companion.oid && item.attachments.revision === edition.revision) {
      return item.attachments.invalid ? 'live-attachments-invalid' : undefined;
    }
    const payloadSha256 = this.#store.snapshot(edition.vault)?.portableImport?.editionHash;
    if (!payloadSha256) return;
    const remember = (invalid?: boolean) => this.saveSubscription({ ...this.#state.subscriptions[item.id],
      attachments: { commit: companion.oid, revision: edition.revision, ...(invalid && { invalid }) } });
    let items;
    try {
      const git = this.#checkout(item.id, repo, signal);
      // The tree listing is checked against the published limits before any blob is read.
      const files = await git.fetchCompanion(repo.remote, item.branch, companion.oid, credential, liveFetchTimeout());
      items = readAttachmentBundle(files, { repositoryId: item.kbId, revision: edition.revision, payloadSha256 });
    } catch (error) {
      if (signal.aborted) throw error;
      if (error instanceof AttachmentError || error instanceof GitEditionError) {
        remember(true);
        return 'live-attachments-invalid';
      }
      // A timeout, a branch that moved, a network or sign-in failure: the edition is current, the pages are tried again.
      return 'live-attachments-unavailable';
    }
    if (items) store.replace(edition.vault, edition.revision, items);
    remember();
  }
}
