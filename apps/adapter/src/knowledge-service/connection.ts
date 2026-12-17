// The knowledge-service connection (design KNOWLEDGE_PIPELINE_APP §3.5): the server address, the sign-in through OEP's
// Marketplace account, the member token and the trusted certificate. It belongs to core, not to an Application: the
// frozen Knowledge-Base app (its live subscriptions in `knowledge-sources/openlab.ts`) and the Knowledge app's
// `repo.service`/`repo.clone`/`repo.remote` read the one connection of this OEP through it. The code was moved here
// unchanged from OpenLab; the legacy app's own state (its subscriptions) stays in the same file, written by that app.
import { createHash, X509Certificate } from 'node:crypto';
import { addAbortListener } from 'node:events';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { GitError, type GitCredential } from '../knowledge-git/git.ts';
import { SourceError } from '../knowledge-sources/folder.ts';
import { knowledgeServerOrigin, marketplaceAudience } from '../../../../packages/contracts/src/kb-server.ts';
import { CertificateOffer, currentFingerprint, discover, memberToken, type LeafPin, OpenLabClient, ServiceFailure, serviceOrigin,
  isTimeout, type ServiceInfo } from '../knowledge-sources/openlab-client.ts';

export type CredentialStore = { read(name: string): string | undefined; write(name: string, value: string): void; delete?(name: string): void };
/**
 * Issues a single-use Marketplace identity ticket for a KB origin (the audience) from OEP's own Marketplace sign-in. It throws when the
 * person is not signed in. The Marketplace session never leaves OEP.
 */
export type MarketplaceTickets = (audience: string) => Promise<{ ticket: string; actor: string }>;
// `pin` holds a system-trusted leaf an earlier connect code named. Every request that carries the token must reach it.
// `auth: 'marketplace'` marks a token from a Marketplace sign-in, which OEP renews before `tokenExpires` and on 401.
// A connection without `auth` keeps the operator token it was made with until that token stops working.
export type Connection = ServiceInfo & { origin: string; username: string; certificate?: string; pin?: LeafPin;
  auth?: 'marketplace'; actor?: string; tokenExpires?: number };
type Discovered = { info: ServiceInfo; cert: string | undefined; pin?: LeafPin };
/** The saved state: the connections and the current one. Other keys belong to the legacy app and are kept as they are. */
export type ConnectionState = { current?: string; connections: Record<string, Connection>; [key: string]: unknown };
export type Access = { connection: Connection; client: OpenLabClient; credential: GitCredential };
type Failure = (error: unknown) => { issue: string };
/** What the legacy app adds to a token save (its subscriptions' sign-in state) and does after a sign-in (its worker). */
export type ConnectionHooks = {
  tokenSaved?: (serviceId: string, state: ConnectionState) => ConnectionState;
  tokenStored?: (serviceId: string) => void;
  signedIn?: (serviceId: string) => Promise<void>;
};
const needsSignIn = (issue: string) => issue === 'service-auth' || issue === 'git-auth';
// Renew a Marketplace token this long before it expires. A Git transfer takes at most 5 minutes on the server, so one
// that starts with the old token still finishes before that token expires.
const renewMarginMs = 15 * 60_000;
// After an early renewal fails, keep using the still-valid token and do not ask the Marketplace again for this long.
const renewBackoffMs = 2 * 60_000;
export const metadataTimeout = 30_000;
export const stateFile = 'openlab.json';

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

export async function waitForMetadata<T>(value: Promise<T>, signal: AbortSignal) {
  // A caller can stop waiting without cancelling the read shared by other subscriptions.
  const cancelled = Promise.withResolvers<never>();
  using listener = addAbortListener(signal, () => cancelled.reject(signal.reason));
  // Await inside the scope: returning the race directly would dispose the abort listener before it settles.
  return await Promise.race([value, cancelled.promise]);
}

export const serviceKey = (connection: Pick<Connection, 'serviceId' | 'origin' | 'username'>) => 'OEP_KB_SERVICE_' + createHash('sha256')
  .update(JSON.stringify([connection.serviceId, connection.origin, connection.username])).digest('hex').toUpperCase();

/** A connection as a page may see it: no certificate body, pin key or token expiry. */
export const connectionDetails = (connection: Connection, trustedNow = false) => {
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

export class ServiceConnection {
  readonly #root: string;
  readonly #credentials: CredentialStore;
  readonly #failure: Failure;
  #state: ConnectionState;
  readonly #tokens = new Map<string, string>();
  #clients = new WeakMap<Connection, OpenLabClient>();
  readonly #renewals = new Map<string, Promise<void>>();
  readonly #renewFailed = new Map<string, number>();
  #marketplace?: MarketplaceTickets;
  #closed = false;
  #stateUnreadable = false;
  hooks: ConnectionHooks = {};

  /**
   * `adopt` names the state file of an older OEP (the legacy app's `openlab.json`). When this connection has no state
   * yet, that file is copied once, so an upgrade keeps its connection, sign-in and the legacy app's subscriptions. The
   * old file stays where it was.
   */
  constructor(root: string, credentials: CredentialStore, failure: Failure, adopt?: string) {
    this.#root = root;
    this.#credentials = credentials;
    this.#failure = failure;
    const path = join(root, stateFile);
    if (adopt && !existsSync(path) && existsSync(adopt)) {
      mkdirSync(root, { recursive: true });
      copyFileSync(adopt, path);
    }
    this.#state = { connections: {}, subscriptions: {} };
    if (existsSync(path)) {
      try {
        const saved = JSON.parse(readFileSync(path, 'utf8')) as ConnectionState;
        if (!saved.connections || Array.isArray(saved.connections) || typeof saved.connections !== 'object' ||
            saved.subscriptions !== undefined && (!saved.subscriptions || Array.isArray(saved.subscriptions) ||
              typeof saved.subscriptions !== 'object')) throw new SourceError('service-state');
        this.#state = saved;
      } catch { this.#stateUnreadable = true; }
    }
  }

  get state() { return this.#state; }
  get stateUnreadable() { return this.#stateUnreadable; }
  get closed() { return this.#closed; }

  persist(state: ConnectionState) {
    mkdirSync(this.#root, { recursive: true });
    const path = join(this.#root, stateFile);
    const temp = path + '.tmp';
    try {
      writeFileSync(temp, JSON.stringify(state), { flush: true });
      renameSync(temp, path);
      this.#state = state;
      this.#stateUnreadable = false;
    } finally { rmSync(temp, { force: true }); }
  }

  /** Connects OEP's Marketplace sign-in, which issues the identity tickets exchanged for KB tokens. */
  useMarketplace(tickets: MarketplaceTickets) { this.#marketplace = tickets; }

  /** Ends the connection's work: renewals and sign-ins stop, and the tokens held in memory are dropped. */
  close() {
    this.#closed = true;
    this.#tokens.clear();
    this.#clients = new WeakMap();
  }

  connection(id: unknown = this.#state.current) {
    const connection = typeof id === 'string' && Object.hasOwn(this.#state.connections, id) ? this.#state.connections[id] : undefined;
    if (!connection) throw new SourceError('service-connect');
    return connection;
  }

  /** The current connection as a page may see it, or undefined. */
  current() {
    if (this.#stateUnreadable) throw new SourceError('service-state');
    const connection = this.#state.current && this.#state.connections[this.#state.current];
    return connection ? connectionDetails(connection) : undefined;
  }

  origin(serviceId: string) { return this.#state.connections[serviceId]?.origin; }

  /** Forgets the token held in memory, so the next access reads the stored one again. */
  dropToken(serviceId: string) {
    const connection = this.#state.connections[serviceId];
    if (connection) this.#tokens.delete(serviceKey(connection));
  }

  /**
   * Signs out of the current connection: its stored token is deleted, and the address and trusted certificate stay,
   * so the next sign-in to the same server needs no new trust confirmation.
   */
  disconnect() {
    const id = this.#state.current;
    const connection = id ? this.#state.connections[id] : undefined;
    if (!connection) return;
    const key = serviceKey(connection);
    this.#tokens.delete(key);
    this.#clients.delete(connection);
    try { this.#credentials.delete?.(key); }
    catch { throw new SourceError('service-credentials'); }
    this.persist({ ...this.#state, current: undefined });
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

  access(id: unknown): Access {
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
  async accessFor(id: unknown, signal: AbortSignal) {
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
  async withAccess<T>(id: unknown, signal: AbortSignal, work: (access: Access) => Promise<T>) {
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
  renew(serviceId: string, signal: AbortSignal) {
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

  /** Stores a token in the credential store and its connection; the legacy app clears its sign-in state in the hooks. */
  private saveToken(connection: Connection, token: string) {
    const key = serviceKey(connection);
    try { this.#credentials.write(key, token); }
    catch { throw new SourceError('service-credentials'); }
    const next = { ...this.#state, connections: { ...this.#state.connections, [connection.serviceId]: connection } };
    this.persist(this.hooks.tokenSaved?.(connection.serviceId, next) ?? next);
    this.#tokens.set(key, token);
    this.hooks.tokenStored?.(connection.serviceId);
  }

  async checkService({ connection }: Access, signal: AbortSignal) {
    const info = await new OpenLabClient(connection.origin, '', connection.certificate, connection.pin?.fingerprint).info(signal);
    if (info.serviceId !== connection.serviceId) throw new SourceError('identity-changed');
    return info;
  }

  /**
   * Connects or reconnects. A failure that is not one of the known source issues (a local file or credential error,
   * a bug) still names the address and the step, so the page never shows only the generic message.
   */
  async connect(input: Record<string, unknown>, signal: AbortSignal) {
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
    await this.hooks.signedIn?.(info.serviceId);
    return { connection: connectionDetails(connection, trustedNow) };
  }
}
