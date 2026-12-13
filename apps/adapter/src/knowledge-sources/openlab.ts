import { createHash, randomUUID, X509Certificate } from 'node:crypto';
import { addAbortListener } from 'node:events';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { GitError, type GitCredential } from '../knowledge-git/git.ts';
import type { KnowledgeStore } from '../../../../packages/knowledge/src/store.ts';
import { SourceError } from './folder.ts';
import { knowledgeServerOrigin, marketplaceAudience } from '../../../../packages/contracts/src/kb-server.ts';
import { gitBranch, type SourceGit } from './git.ts';
import { GitEditionError } from '../../../../packages/knowledge/src/git/edition.ts';
import { AttachmentError, attachmentBranch, isAttachmentBranch, readAttachmentBundle } from '../../../../packages/knowledge/src/bi/attachments.ts';
import type { AttachmentStore } from '../knowledge-attachments/store.ts';
import { CertificateOffer, currentFingerprint, discover, memberToken, type LeafPin, OpenLabClient, repositoryId, ServiceBusy, serviceOrigin,
  type Branch, isTimeout, type Repository, ServiceFailure, type ServiceInfo, unreachableIssues } from './openlab-client.ts';

export type CredentialStore = { read(name: string): string | undefined; write(name: string, value: string): void; delete?(name: string): void };
export type ManagedSource = { kind: 'service'; serviceId: string; repositoryId: string; name: string; repositoryKind: Repository['kind'] };
/**
 * Issues a single-use Marketplace identity ticket for a KB origin (the audience) from OEP's own Marketplace sign-in. It throws when the
 * person is not signed in. The Marketplace session never leaves OEP.
 */
export type MarketplaceTickets = (audience: string) => Promise<{ ticket: string; actor: string }>;
// `pin` holds a system-trusted leaf an earlier connect code named. Every request that carries the token must reach it.
// `auth: 'marketplace'` marks a token from a Marketplace sign-in, which OEP renews before `tokenExpires` and on 401.
// A connection without `auth` keeps the operator token it was made with until that token stops working.
type Connection = ServiceInfo & { origin: string; username: string; certificate?: string; pin?: LeafPin;
  auth?: 'marketplace'; actor?: string; tokenExpires?: number };
type Discovered = { info: ServiceInfo; cert: string | undefined; pin?: LeafPin };
// `attachments` remembers the companion commit and edition whose attachments were last checked, so an unchanged pair is not
// fetched again; `invalid` keeps the note for a bundle that failed verification until the publisher replaces it.
type Subscription = ManagedSource & { id: string; kbId: string; branch: string; cursor?: string; stopped?: boolean; authRequired?: boolean;
  diverged?: boolean; restart?: boolean; restartHead?: string; restore?: boolean;
  attachments?: { commit: string; revision: string; invalid?: boolean } };
// Notes about attached pages. The edition itself was verified and imported, so the subscription stays healthy.
const attachmentNotes = new Set(['live-attachments-invalid', 'live-attachments-unavailable']);
const attachmentRetryLimit = 5 * 60_000;
type HandleResult = { connection?: ReturnType<typeof details>; repositories?: Repository[]; branches?: Branch[]; branch?: Branch;
  subscription?: string };
export type LiveReceipt = { sourceId: string; kbId: string; commit: string; importedAt: string; revision: string };
type State = { current?: string; connections: Record<string, Connection>; subscriptions: Record<string, Subscription> };
type SubscriptionView = ManagedSource & { id: string; kbId: string; branch: string; stopped?: boolean; vault?: string } & Partial<LiveReceipt> & Status;
type Status = { state: 'live' | 'offline' | 'updating' | 'busy' | 'error'; issue?: string; reset?: boolean };
type Worker = { abort: AbortController; job?: Promise<void>; wake?: (id: string) => void };
type Access = { connection: Connection; client: OpenLabClient; credential: GitCredential };
type Checkout = (id: string, repo: Pick<Repository, 'kbId' | 'kind'>, signal: AbortSignal) => SourceGit;
type Failure = (error: unknown) => { issue: string };
const isBusy = (issue: string) => issue === 'git-busy' || issue === 'service-busy';
const offline = (issue: string) => unreachableIssues.includes(issue) || issue === 'git-offline';
const needsSignIn = (issue: string) => issue === 'service-auth' || issue === 'git-auth';
// Renew a Marketplace token this long before it expires. A Git transfer takes at most 5 minutes on the server, so one
// that starts with the old token still finishes before that token expires.
const renewMarginMs = 15 * 60_000;
// After an early renewal fails, keep using the still-valid token and do not ask the Marketplace again for this long.
const renewBackoffMs = 2 * 60_000;
const marketplaceIssues = ['service-marketplace-sign-in', 'service-marketplace-account', 'service-marketplace-offline',
  'service-marketplace-unsupported', 'service-marketplace-refused', 'service-marketplace-session'];
// The worker stops for these until the person acts: retrying would only spend tickets (and, for a refused fresh ticket,
// failed redeems that count against the KB server's address at the Marketplace).
const stopsForPerson = ['service-marketplace-sign-in', 'service-marketplace-account', 'service-marketplace-session'];

/** Maps a failure of OEP's Marketplace sign-in to a source issue without carrying anything from the session. */
function marketplaceIssue(error: unknown) {
  if (error instanceof SourceError) return error;
  const code = (error as { detail?: { code?: unknown } } | undefined)?.detail?.code;
  if (code === 'share-sign-in-required' || code === 'share-portal-required') return new SourceError('service-marketplace-sign-in');
  if (code === 'share-denied' || code === 'share-sign-in-account-disabled') return new SourceError('service-marketplace-account');
  if (code === 'share-platform-refused') {
    // 404 or 405: the Marketplace has no identity tickets yet. Anything else it refused is a plain refusal.
    const status = (error as { status?: unknown }).status;
    return new SourceError(status === 404 || status === 405 ? 'service-marketplace-unsupported' : 'service-marketplace-refused');
  }
  // Network errors, timeouts and Marketplace 5xx replies.
  return new SourceError('service-marketplace-offline');
}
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

export const serviceKey = (connection: Pick<Connection, 'serviceId' | 'origin' | 'username'>) => 'OEP_KB_SERVICE_' + createHash('sha256')
  .update(JSON.stringify([connection.serviceId, connection.origin, connection.username])).digest('hex').toUpperCase();

const details = (connection: Connection, trustedNow = false) => {
  const { certificate, pin, tokenExpires: _expires, ...visible } = connection;
  return { ...visible, fingerprint: certificate ? new X509Certificate(certificate).fingerprint256 : pin?.fingerprint,
    ...(trustedNow && { trustedNow }) };
};

/** The fingerprint a saved connection trusts: its self-signed leaf, or the pinned leaf of a system-trusted server. */
const trustedFingerprint = (connection: Connection) =>
  connection.certificate ? new X509Certificate(connection.certificate).fingerprint256 : connection.pin?.fingerprint;

/**
 * A certificate failure during a Marketplace sign-in, as an offer to trust the certificate the server presents now:
 * `service-pin-changed` with that fingerprint and, when known, the one OEP trusted until now. Nothing is trusted here;
 * only the person's explicit trust of the shown fingerprint does that. A system trust offer is passed on as it is, and
 * any other failure, including a server that cannot be probed, stays what it was.
 */
async function certificateChanged(error: unknown, origin: string, signal: AbortSignal, previous?: string): Promise<never> {
  if (error instanceof CertificateOffer && error.issue === 'service-use-system-trust') throw error;
  const offered = error instanceof CertificateOffer ? error.fingerprint :
    error instanceof SourceError && ['service-certificate', 'service-pin-changed'].includes(error.issue) ?
      await currentFingerprint(origin, signal) : undefined;
  if (offered === undefined) throw error;
  throw new CertificateOffer(offered, undefined, 'service-pin-changed', previous);
}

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
  readonly #renewals = new Map<string, Promise<void>>();
  readonly #renewFailed = new Map<string, number>();
  #marketplace?: MarketplaceTickets;
  attachments?: AttachmentStore;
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

  /** Connects OEP's Marketplace sign-in, which issues the identity tickets exchanged for KB tokens. */
  useMarketplace(tickets: MarketplaceTickets) { this.#marketplace = tickets; }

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

  /**
   * Access with a usable token. A Marketplace token is renewed first when it is missing or close to its expiry.
   * An operator token is used as it is until the server refuses it.
   */
  private async accessFor(id: unknown, signal: AbortSignal) {
    const connection = this.connection(id);
    if (connection.auth === 'marketplace') {
      let stored = this.#tokens.get(serviceKey(connection));
      if (!stored) {
        try { stored = this.#credentials.read(serviceKey(connection)); }
        catch { throw new SourceError('service-credentials'); }
      }
      const usable = memberToken(stored) && (connection.tokenExpires ?? 0) > Date.now() + 60_000;
      const early = usable && (connection.tokenExpires ?? 0) - Date.now() < renewMarginMs;
      // A token that is still valid keeps working when an early renewal fails, and the Marketplace is not asked again
      // for renewBackoffMs. Without a usable token the renewal must succeed.
      if (!usable || early && Date.now() - (this.#renewFailed.get(connection.serviceId) ?? 0) >= renewBackoffMs) {
        await this.renew(connection.serviceId, signal).then(() => { this.#renewFailed.delete(connection.serviceId); }, error => {
          if (!usable) throw error;
          this.#renewFailed.set(connection.serviceId, Date.now());
        });
      }
    }
    return this.access(connection.serviceId);
  }

  /** Runs work once, and once more after renewing a Marketplace token the server refused. */
  private async withAccess<T>(id: unknown, signal: AbortSignal, work: (access: Access) => Promise<T>) {
    const access = await this.accessFor(id, signal);
    try { return await work(access); }
    catch (error) {
      if (access.connection.auth !== 'marketplace' || !needsSignIn(this.#failure(error).issue)) throw error;
      this.#tokens.delete(serviceKey(access.connection));
      await this.renew(access.connection.serviceId, signal);
      return work(this.access(access.connection.serviceId));
    }
  }

  /** A single-use identity ticket for the KB origin OEP is about to send it to, and the signed-in actor. */
  private async marketplaceTicket(origin: string) {
    if (!this.#marketplace) throw new ServiceFailure('service-marketplace-sign-in', origin, 'marketplace-ticket');
    const audience = marketplaceAudience(origin);
    if (!audience) throw new SourceError('service-url');
    try { return { audience, ...await this.#marketplace(audience) }; }
    catch (error) { throw new ServiceFailure(marketplaceIssue(error).issue, origin, 'marketplace-ticket'); }
  }

  /**
   * Exchanges a new identity ticket for a new KB token on a saved connection. The saved certificate or pin must still
   * match; a changed certificate stops here with `service-pin-changed`. One renewal runs per service, with its own
   * time limit, so a caller that stops waiting does not cancel it for the others.
   */
  private renew(serviceId: string, signal: AbortSignal) {
    let renewal = this.#renewals.get(serviceId);
    if (!renewal) {
      const own = AbortSignal.timeout(metadataTimeout);
      renewal = (async () => {
        const connection = this.connection(serviceId);
        // The renewal's time limit covers the Marketplace ticket request too.
        const { ticket, audience, actor } = await waitForMetadata(this.marketplaceTicket(connection.origin), own)
          .catch(error => { throw own.aborted ? new ServiceFailure('service-marketplace-offline', connection.origin, 'marketplace-ticket') : error; });
        own.throwIfAborted();
        const client = new OpenLabClient(connection.origin, '', connection.certificate, connection.pin?.fingerprint);
        const grant = await client.exchangeMarketplace(ticket, audience, own);
        if (grant.actor !== actor) throw new ServiceFailure('service-protocol', connection.origin, 'marketplace-exchange');
        const username = await new OpenLabClient(connection.origin, grant.token, connection.certificate, connection.pin?.fingerprint).member(own);
        if (username !== grant.username) throw new ServiceFailure('service-protocol', connection.origin, 'member');
        if (this.#closed) throw new GitError('cancelled');
        this.saveToken({ ...this.connection(serviceId), username, auth: 'marketplace', actor: grant.actor,
          tokenExpires: Date.parse(grant.expiresAt) }, grant.token);
      })().finally(() => { this.#renewals.delete(serviceId); });
      this.#renewals.set(serviceId, renewal);
    }
    return waitForMetadata(renewal, signal);
  }

  /** Stores a token in the credential store and its connection, and clears the sign-in state of its subscriptions. */
  private saveToken(connection: Connection, token: string) {
    const key = serviceKey(connection);
    try { this.#credentials.write(key, token); }
    catch { throw new SourceError('service-credentials'); }
    const subscriptions = { ...this.#state.subscriptions };
    for (const item of Object.values(subscriptions)) {
      if (item.serviceId === connection.serviceId && item.authRequired) subscriptions[item.id] = { ...item, authRequired: undefined };
    }
    this.persist({ ...this.#state, connections: { ...this.#state.connections, [connection.serviceId]: connection }, subscriptions });
    this.#tokens.set(key, token);
    for (const [id, status] of this.#status) {
      if (subscriptions[id]?.serviceId === connection.serviceId && status.issue && (needsSignIn(status.issue) ||
          marketplaceIssues.includes(status.issue))) this.#status.delete(id);
    }
  }

  private async checkService({ connection }: Access, signal: AbortSignal) {
    const info = await new OpenLabClient(connection.origin, '', connection.certificate, connection.pin?.fingerprint).info(signal);
    if (info.serviceId !== connection.serviceId) throw new SourceError('identity-changed');
    return info;
  }

  /**
   * Connects or reconnects. A failure that is not one of the known source issues (a local file or credential error,
   * a bug) still names the address and the step, so the page never shows only the generic message.
   */
  private async connect(input: Record<string, unknown>, signal: AbortSignal) {
    try { return await this.connectOnce(input, signal); }
    catch (error) {
      const origin = input.action === 'reconnect' ? this.#state.connections[String(input.serviceId)]?.origin :
        knowledgeServerOrigin(input.url);
      if (error instanceof CertificateOffer) error.origin ??= origin;
      // Someone pressed Stop: that is not a failure of the server.
      if (error instanceof SourceError || error instanceof GitError || signal.aborted && !isTimeout(signal.reason) || this.#closed) throw error;
      if (!origin) throw error;
      // A time limit that ran out anywhere in the steps is a timeout of this address.
      if (isTimeout(error)) throw new ServiceFailure('service-timeout', origin, 'request');
      throw new ServiceFailure('service-failed', origin, 'request', { detail: error instanceof Error ? error.name : undefined });
    }
  }

  private async connectOnce(input: Record<string, unknown>, signal: AbortSignal) {
    if (input.action === 'reconnect') {
      const connection = this.connection(input.serviceId);
      // A changed certificate is trusted here only with the fingerprint OEP showed the person.
      return this.connectMarketplace(connection.origin, input.fingerprint, input.useSystemTrust === true, signal);
    }
    const origin = serviceOrigin(input.url);
    // People sign in with their Marketplace account. An operator token is still accepted here for service use.
    if (input.token === undefined) return this.connectMarketplace(origin, input.fingerprint, input.useSystemTrust === true, signal);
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
   * Certificate trust for a Marketplace sign-in. The first connection to a new address trusts the certificate it
   * meets and pins it (trust on first use). A known address must present the trusted certificate; a different one is
   * refused with `service-pin-changed` and its new fingerprint, until the person explicitly trusts that fingerprint.
   * An externally issued certificate that the system trusts needs no pin. No credential is sent before these checks.
   */
  private async trustedService(origin: string, fingerprint: unknown, useSystemTrust: boolean, signal: AbortSignal) {
    const known = Object.values(this.#state.connections).find(item => item.origin === origin);
    const changed = (error: unknown) => certificateChanged(error, origin, signal, known && trustedFingerprint(known));
    let discovered: Discovered & { trustedNow?: boolean };
    let confirmed: string | undefined;
    if (known?.pin && fingerprint === undefined) {
      // A leaf pin from an earlier connect code stays in force.
      discovered = await discover(origin, undefined, known.pin.fingerprint, signal, true).catch(changed);
    } else if (fingerprint !== undefined) {
      // The person chose to trust this fingerprint after OEP showed it. If the server shows another certificate by
      // now, that one is offered instead, with its fingerprint.
      discovered = await discover(origin, known?.certificate, fingerprint, signal, useSystemTrust).catch(changed);
      confirmed = discovered.pin?.fingerprint;
      discovered = { ...discovered, pin: undefined, trustedNow: true };
    } else {
      try { discovered = await discover(origin, known?.certificate, undefined, signal); }
      catch (error) {
        if (known || !(error instanceof CertificateOffer) || error.issue !== 'service-trust') return changed(error);
        // Trust on first use: pin the certificate this new address presents and show its fingerprint. A failure here
        // still names the certificate the server presents, so the person can trust it explicitly.
        discovered = { ...await discover(origin, undefined, error.fingerprint, signal).catch(changed), trustedNow: true };
      }
    }
    if (known && discovered.info.serviceId !== known.serviceId) throw new SourceError('identity-changed');
    return { discovered, confirmed: confirmed ?? discovered.pin?.fingerprint };
  }

  /** Signs in to the KB server with OEP's Marketplace sign-in. Nothing is typed besides the server address. */
  private async connectMarketplace(origin: string, fingerprint: unknown, useSystemTrust: boolean, signal: AbortSignal) {
    const { discovered, confirmed } = await this.trustedService(origin, fingerprint, useSystemTrust, signal);
    const { ticket, audience, actor } = await this.marketplaceTicket(origin);
    signal.throwIfAborted();
    // The leaf changed after the identity check. Neither the ticket nor a token was sent to it; the certificate it
    // presents now is offered for an explicit trust, next to the one OEP checked.
    const pinChanged = (error: unknown) =>
      certificateChanged(error, origin, signal, confirmed ?? (discovered.cert && new X509Certificate(discovered.cert).fingerprint256));
    const grant = await new OpenLabClient(origin, '', discovered.cert, confirmed).exchangeMarketplace(ticket, audience, signal).catch(pinChanged);
    if (grant.actor !== actor) throw new ServiceFailure('service-protocol', origin, 'marketplace-exchange');
    return this.signIn(origin, grant.token, discovered, signal, grant.username, confirmed,
      { auth: 'marketplace', actor: grant.actor, tokenExpires: Date.parse(grant.expiresAt) }).catch(pinChanged);
  }

  /**
   * A connection made with a connect code keeps its system-trusted leaf pin when the member signs in again by hand.
   * Another leaf is refused before the token is sent.
   */
  private async signInPinned(known: Connection, pin: LeafPin, token: string, signal: AbortSignal) {
    const changed = (error: unknown): never => {
      if (error instanceof CertificateOffer || error instanceof SourceError && error.issue === 'service-certificate') {
        throw new ServiceFailure('service-pin-changed', known.origin, error instanceof ServiceFailure ? error.step : 'connect');
      }
      throw error;
    };
    const discovered = await discover(known.origin, undefined, pin.fingerprint, signal, true).catch(changed);
    if (discovered.info.serviceId !== known.serviceId) throw new SourceError('identity-changed');
    return this.signIn(known.origin, token, discovered, signal).catch(changed);
  }

  private async signIn(origin: string, token: string, { info, cert, pin, trustedNow }: Discovered & { trustedNow?: boolean },
    signal: AbortSignal, member?: string, confirmed = pin?.fingerprint, marketplace?: Pick<Connection, 'auth' | 'actor' | 'tokenExpires'>) {
    const username = await new OpenLabClient(origin, token, cert, confirmed).member(signal);
    if (member !== undefined && username !== member) throw new ServiceFailure('service-protocol', origin, 'member');
    signal.throwIfAborted();
    if (this.#closed) throw new GitError('cancelled');
    const connection: Connection = { ...info, origin, username, certificate: cert, ...(pin && { pin }), ...marketplace };
    this.saveToken(connection, token);
    this.persist({ ...this.#state, current: info.serviceId });
    const worker = this.#workers.get(info.serviceId);
    worker?.abort.abort();
    await worker?.job;
    this.startService(info.serviceId);
    return { connection: details(connection, trustedNow) };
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

  async handle(input: Record<string, unknown>, signal: AbortSignal): Promise<HandleResult> {
    if (input.action === 'connect' || input.action === 'reconnect') return this.connect(input, signal);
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
          this.#tokens.delete(serviceKey(this.connection(serviceId)));
          const failed = await this.renew(serviceId, AbortSignal.any([signal, AbortSignal.timeout(metadataTimeout)]))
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
