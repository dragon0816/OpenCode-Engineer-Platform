import { createHash, randomBytes } from 'node:crypto';
import { HttpError } from '../http/errors.ts';
import type { WebMessageCode } from '../http/messages.ts';
import type { EndpointName, Settings } from './storage.ts';
import { ShareStorage } from './storage.ts';
import type { Endpoint, Exchange, ExchangeOptions } from './transport.ts';
import { bridgeRoutes, certificateFingerprint, endpointOrigin, invalidReply, portalRoutes, ShareTransport } from './transport.ts';
import { marketplaceTicket } from '../../../../packages/contracts/src/kb-server.ts';

// AEP wire contract at dragon0816/agentic-engineering-platform@861d0c0,
// src/control_plane/member_http.py and src/common/member.py.
type PortalRoute = typeof portalRoutes[keyof typeof portalRoutes];
type Session = { value: string; expiresAt: string };
type Origins = Record<EndpointName, string | undefined>;
const endpointNames = ['portal', 'bridge'] as const;
const identifier = /^[a-zA-Z_][a-zA-Z0-9_.-]{0,127}$/;
const secret = /^[a-zA-Z0-9_-]{1,256}$/;
const ref = () => randomBytes(16).toString('hex');
const invalidInput = () => new HttpError(400, 'share-invalid-input');
const signInRequired = () => new HttpError(401, 'share-sign-in-required');
const bridgeRequired = () => new HttpError(409, 'share-bridge-required');
const tokenExpired = () => new HttpError(401, 'share-enroll-token-expired');
const expired = (expiresAt?: string) => Boolean(expiresAt && Date.parse(expiresAt) <= Date.now());
const rejected = (error: unknown) => error instanceof HttpError && error.detail.code === 'share-sign-in-required';
const reachable = (error: unknown) => error instanceof HttpError &&
  ['share-offline', 'share-certificate-untrusted', 'share-certificate-changed'].includes(error.detail.code) ? error.detail.code : 'share-platform-refused';

function symbol(value: unknown) {
  if (typeof value !== 'string' || !identifier.test(value)) throw invalidReply();
  return value;
}

function token(value: unknown) {
  if (typeof value !== 'string' || value.length > 385) throw invalidReply();
  const [id, proof, extra] = value.split(':');
  if (!identifier.test(id) || !secret.test(proof) || extra !== undefined) throw invalidReply();
  return value;
}

function expires(value: unknown) {
  if (typeof value !== 'string' || value.length > 48 || !Number.isFinite(Date.parse(value))) throw invalidReply();
  return new Date(value).toISOString();
}

function sessionFrom(reply: Record<string, unknown>): Session {
  return { value: token(reply.session), expiresAt: expires(reply.expires_at) };
}

export class ShareConnection {
  readonly storage: ShareStorage;
  private readonly transport: ShareTransport;
  private settings?: Settings;
  private session?: Session;
  private needsSignIn = false;
  private needsEnrollment = false;
  private enrollmentError?: WebMessageCode;
  private busy = false;
  private health: Partial<Record<EndpointName, string>> = {};

  constructor(storage: ShareStorage, transport = new ShareTransport()) {
    this.storage = storage;
    this.transport = transport;
  }

  private get current() { return this.settings ??= this.storage.readSettings(); }

  private save(settings: Settings) {
    this.storage.saveSettings(settings);
    this.settings = settings;
  }

  async operate<T>(operation: () => T | Promise<T>) {
    if (this.busy) throw new HttpError(409, 'share-busy');
    this.busy = true;
    try { return await operation(); }
    finally { this.busy = false; }
  }

  private endpoint(name: EndpointName) {
    const endpoint = this.current[name];
    if (!endpoint) throw name === 'bridge' ? bridgeRequired() : new HttpError(409, 'share-portal-required');
    return endpoint;
  }

  status() {
    const { portal, bridge, member, device } = this.current;
    const describe = (name: EndpointName) => {
      const endpoint = this.current[name];
      return endpoint && { ...endpoint, health: this.health[name] ?? 'unchecked' };
    };
    return {
      portal: portal && describe('portal'), bridge: bridge && describe('bridge'),
      member: member && { actor: member.actor, expiresAt: member.expiresAt, needsSignIn: this.needsSignIn },
      device: device && { id: device.id, expiresAt: device.expiresAt, needsEnrollment: this.needsEnrollment || expired(device.expiresAt) },
      enrollmentError: this.enrollmentError ?? (device && expired(device.expiresAt) ? 'share-enroll-token-expired' : undefined),
    };
  }

  private origins(input: Record<string, unknown>): Origins {
    const portal = input.portal === '' ? undefined : endpointOrigin(input.portal, 'portal');
    const bridge = input.bridge === '' ? undefined : endpointOrigin(input.bridge, 'bridge');
    if (bridge && !portal) throw new HttpError(409, 'share-portal-required');
    if (portal !== this.current.portal?.origin && this.current.member) throw new HttpError(409, 'share-sign-out-first');
    return { portal, bridge };
  }

  private endpoints(origins: Origins) {
    const resolve = (name: EndpointName): Endpoint | undefined => {
      const saved = this.current[name];
      const origin = origins[name];
      return origin === saved?.origin ? saved : origin ? { origin } : undefined;
    };
    return { portal: resolve('portal'), bridge: resolve('bridge') };
  }

  private saveEndpoints(endpoints: Record<EndpointName, Endpoint | undefined>) {
    const previous = this.current;
    const bridgeChanged = endpoints.bridge?.origin !== previous.bridge?.origin;
    const next = { ...previous, ...endpoints, device: bridgeChanged ? undefined : previous.device };
    this.save(next);
    for (const name of endpointNames) {
      if (endpoints[name] !== previous[name]) delete this.health[name];
    }
    if (previous.device && !next.device) {
      this.storage.write('catalog.json');
      this.storage.saveCredential(previous.device.ref);
    }
    return this.status();
  }

  configure(input: Record<string, unknown>) {
    return this.saveEndpoints(this.endpoints(this.origins(input)));
  }

  async certificate(name: EndpointName) {
    const endpoint = this.endpoint(name);
    return { origin: endpoint.origin, ...await this.transport.certificate(endpoint) };
  }

  async trust(name: EndpointName, origin: unknown, fingerprint: unknown) {
    const endpoint = this.endpoint(name);
    if (origin !== endpoint.origin) throw invalidInput();
    const pin = certificateFingerprint(fingerprint);
    await this.transport.certificate(endpoint, pin);
    this.save({ ...this.current, [name]: { origin: endpoint.origin, fingerprint: pin } });
    this.session = undefined;
    delete this.health[name];
    return this.status();
  }

  async trustSetup(input: Record<string, unknown>) {
    const endpoints = this.endpoints(this.origins(input));
    const { names } = input;
    if (!Array.isArray(names) || !names.length || names.length > endpointNames.length ||
      new Set(names).size !== names.length) throw invalidInput();
    const pin = certificateFingerprint(input.fingerprint);
    await Promise.all(names.map(async (name: unknown) => {
      if (name !== 'portal' && name !== 'bridge') throw invalidInput();
      const endpoint = endpoints[name];
      if (!endpoint) throw invalidInput();
      await this.transport.certificate(endpoint, pin);
      endpoints[name] = { origin: endpoint.origin, fingerprint: pin };
    }));
    this.saveEndpoints(endpoints);
    this.session = undefined;
    return this.checkSetup(input);
  }

  clearTrust(name: EndpointName) {
    const { origin } = this.endpoint(name);
    this.save({ ...this.current, [name]: { origin, awaitingPin: true } });
    this.session = undefined;
    delete this.health[name];
    return this.status();
  }

  async check() {
    await Promise.all(endpointNames.map(async (name) => {
      const endpoint = this.current[name];
      if (endpoint) this.setHealth(name, await this.checkHealth(name, endpoint));
    }));
    if (this.current.member && this.health.portal === 'online') {
      try { await this.memberRequest(portalRoutes.me); }
      catch (error) { if (!rejected(error)) this.recordFailure('portal', error); }
    }
    const device = this.status().device;
    if (device && !device.needsEnrollment && !this.needsSignIn && this.health.bridge === 'online') {
      await this.bridgeIdentity().catch(() => undefined);
    }
    return this.status();
  }

  async checkSetup(input: Record<string, unknown>) {
    const origins = this.origins(input);
    if (!origins.portal) throw new HttpError(409, 'share-portal-required');
    const endpoints = this.endpoints(origins);
    const saved = endpointNames.every((name) => endpoints[name] === this.current[name]);
    const [state, checked] = await Promise.all([
      saved ? this.check() : this.status(),
      Promise.all(endpointNames.flatMap((name) => {
        const endpoint = endpoints[name];
        if (!endpoint) return [];
        return [Promise.all([
          saved ? undefined : this.checkHealth(name, endpoint),
          this.transport.certificate(endpoint).catch(() => undefined),
        ]).then(([health, certificate]) => ({ name, ...endpoint, health, certificate }))];
      })),
    ]);
    return { ...state, checked: checked.map((item) => ({ ...item, health: item.health ?? state[item.name]?.health })) };
  }

  private async checkHealth(name: EndpointName, endpoint: Endpoint) {
    try {
      const reply = await this.transport.json(endpoint, name === 'portal' ? portalRoutes.health : bridgeRoutes.health);
      if (reply.ok !== true) throw invalidReply();
      return 'online';
    } catch (error) {
      return reachable(error);
    }
  }

  private recordFailure(name: EndpointName, error: unknown) {
    this.setHealth(name, reachable(error));
  }

  private setHealth(name: EndpointName, status: string) {
    if (status === 'share-certificate-untrusted' || status === 'share-certificate-changed') this.session = undefined;
    this.health[name] = status;
  }

  private async portal(route: PortalRoute, body: object, authorization?: string, readSignInRefusal = false) {
    const endpoint = this.endpoint('portal');
    try {
      const limit = route === portalRoutes.datasetDownload || route === portalRoutes.download ? 28 * 1024 * 1024 : undefined;
      const result = await this.transport.json(endpoint, route, body, authorization, limit, readSignInRefusal);
      this.health.portal = 'online';
      return result;
    } catch (error) {
      if (error instanceof HttpError && error.status >= 500) this.recordFailure('portal', error);
      throw error;
    }
  }

  private async memberIdentity(session: Session) {
    return symbol((await this.portal(portalRoutes.me, {}, 'Bearer ' + session.value)).actor);
  }

  async signIn(input: Record<string, unknown>) {
    const state = this.status();
    if (state.member && !state.member.needsSignIn && state.enrollmentError !== 'share-enroll-token-expired') {
      throw new HttpError(409, 'share-sign-out-first');
    }
    let login: string;
    let expiresAt: string | undefined;
    let session: Session;
    let actor: string;
    let issued = false;
    if (input.mode === 'code') {
      try { login = token(typeof input.code === 'string' ? input.code.trim() : undefined); }
      catch { throw invalidInput(); }
      session = sessionFrom(await this.portal(portalRoutes.session, {}, 'Login ' + login, true));
      actor = await this.memberIdentity(session);
    } else {
      const { account, password } = input;
      if (input.mode !== 'password' || typeof account !== 'string' || !account.trim() || account.length > 256 ||
          typeof password !== 'string' || !password.length || password.length > 4096) throw invalidInput();
      const response = await this.portal(portalRoutes.password, { account: account.trim(), password }, undefined, true);
      session = sessionFrom(response);
      const browser = token(response.login);
      try {
        actor = await this.memberIdentity(session);
        const agent = await this.portal(portalRoutes.issue, {}, 'Bearer ' + session.value);
        login = token(agent.login);
        expiresAt = expires(agent.expires_at);
        if (symbol(agent.login_id) !== login.split(':')[0]) throw invalidReply();
        issued = true;
      } finally {
        await this.revokeLogin(browser, session).catch(() => undefined);
      }
    }
    const previous = this.current;
    const binding = { actor, ref: ref(), expiresAt };
    const device = previous.member?.actor === actor ? previous.device : undefined;
    try {
      this.storage.saveCredential(binding.ref, { login });
      this.save({ ...previous, member: binding, device });
    } catch (error) {
      if (issued) await this.revokeLogin(login, session).catch(() => undefined);
      this.storage.saveCredential(binding.ref);
      throw error;
    }
    this.session = session;
    this.needsSignIn = false;
    this.needsEnrollment = true;
    this.enrollmentError = undefined;
    if (previous.member) this.storage.saveCredential(previous.member.ref);
    if (!device) {
      this.storage.write('catalog.json');
      if (previous.device) this.storage.saveCredential(previous.device.ref);
    }
    return this.status();
  }

  private login(member: NonNullable<Settings['member']>) {
    const value = this.storage.credential(member.ref) as { login?: unknown } | undefined;
    if (!value) throw signInRequired();
    return token(value.login);
  }

  credentialCheck() {
    const { member, device } = this.current;
    const known = [this.session?.value, member && this.login(member), device && this.bridgeBearer(device)]
      .flatMap(credential => credential ? [credential.split(':')[1]] : []);
    return (value: string) => known.some(secret => secret && value.includes(secret));
  }

  hasCredentialText(value: string) { return this.credentialCheck()(value); }

  private async memberSession() {
    const member = this.current.member;
    if (!member || this.needsSignIn) throw signInRequired();
    if (this.session && Date.parse(this.session.expiresAt) > Date.now() + 30_000) return this.session;
    try {
      const session = sessionFrom(await this.portal(portalRoutes.session, {}, 'Login ' + this.login(member)));
      if (await this.memberIdentity(session) !== member.actor) throw signInRequired();
      return this.session = session;
    } catch (error) {
      if (rejected(error)) this.needsSignIn = true;
      throw error;
    }
  }

  /**
   * A single-use Marketplace identity ticket for the OEP Knowledge Service at `audience` (its normalized origin). Only
   * the ticket leaves OEP; the Marketplace session stays here. The Marketplace refuses a disabled account.
   */
  async identityTicket(audience: string) {
    const member = this.current.member;
    if (!member || this.needsSignIn) throw signInRequired();
    const reply = await this.memberRequest(portalRoutes.identityTicket, { audience });
    if (typeof reply.ticket !== 'string' || !marketplaceTicket.test(reply.ticket)) throw invalidReply();
    return { ticket: reply.ticket, actor: member.actor };
  }

  async memberRequest(route: PortalRoute, body: object = {}) {
    const session = await this.memberSession();
    try { return await this.portal(route, body, 'Bearer ' + session.value); }
    catch (error) {
      if (!rejected(error)) throw error;
      this.session = undefined;
    }
    const renewed = await this.memberSession();
    return this.portal(route, body, 'Bearer ' + renewed.value);
  }

  /**
   * A package-route request with the member session (contract v2 §4.8): a `401` renews the session once and repeats the
   * request; a second `401` asks the person to sign in again. Uploads and links belong to the member, not the session.
   */
  async memberExchange(options: Omit<ExchangeOptions, 'authorization'>): Promise<Exchange> {
    const send = async (session: Session) => {
      try {
        const reply = await this.transport.exchange(this.endpoint('portal'), { ...options, authorization: 'Bearer ' + session.value });
        this.health.portal = 'online';
        return reply;
      } catch (error) {
        if (error instanceof HttpError && error.status >= 500) this.recordFailure('portal', error);
        throw error;
      }
    };
    const first = await send(await this.memberSession());
    if (first.status !== 401) return first;
    this.session = undefined;
    const second = await send(await this.memberSession());
    if (second.status === 401) throw signInRequired();
    return second;
  }

  private revokeLogin(login: string, session: Session) {
    return this.portal(portalRoutes.revokeLogin, { login_id: login.split(':')[0] }, 'Bearer ' + session.value);
  }

  async signOut() {
    const { member, device } = this.current;
    let revocationConfirmed = !member;
    if (member) {
      try {
        const login = this.login(member);
        if (!this.needsSignIn) {
          const reply = await this.memberRequest(portalRoutes.revokeLogin, { login_id: login.split(':')[0] });
          revocationConfirmed = reply.login_id === login.split(':')[0] && reply.status === 'revoked';
        }
      } catch { /* Local sign-out also works offline. */ }
    }
    this.storage.write('catalog.json');
    this.save({ ...this.current, member: undefined, device: undefined });
    this.session = undefined;
    this.needsSignIn = this.needsEnrollment = false;
    this.enrollmentError = undefined;
    if (member) this.storage.saveCredential(member.ref);
    if (device) this.storage.saveCredential(device.ref);
    return { ...this.status(), revocationConfirmed, deviceDetached: Boolean(device) };
  }

  private async probe(bearer: string, actor: string, id: string) {
    const reply = await this.transport.json(this.endpoint('bridge'), bridgeRoutes.probe, {}, 'Bearer ' + bearer);
    const identity = reply.identity as Record<string, unknown> | undefined;
    if (identity?.actor !== actor || identity.bridge_id !== id) throw invalidReply();
    if (expired(expires(identity.expires_at))) throw tokenExpired();
  }

  private recordDeviceFailure(error: unknown) {
    if (error instanceof HttpError) {
      const { code } = error.detail;
      if (rejected(error) || code === 'share-enroll-token-expired' || code === 'share-enroll-device-disabled' ||
          code === 'share-enroll-account-denied' || code === 'share-invalid-reply') {
        this.needsEnrollment = true;
        this.enrollmentError = rejected(error) ? 'share-enroll-token-expired' : code;
      }
    }
    this.recordFailure('bridge', error);
  }

  async bridgeIdentity() {
    const { member, device } = this.current;
    if (!member) throw signInRequired();
    if (device && expired(device.expiresAt)) throw tokenExpired();
    if (!device || this.needsEnrollment) throw bridgeRequired();
    try {
      await this.probe(this.bridgeBearer(device), member.actor, device.id);
      this.health.bridge = 'online';
      return { id: device.id, actor: member.actor };
    } catch (error) {
      this.recordDeviceFailure(error);
      throw error;
    }
  }

  private bridgeBearer(device: NonNullable<Settings['device']>) {
    const value = this.storage.credential(device.ref) as { bearer?: unknown } | undefined;
    if (!value) throw signInRequired();
    return token(value.bearer);
  }

  async sync(installed: readonly object[]) {
    const device = this.current.device;
    if (device && expired(device.expiresAt)) throw tokenExpired();
    if (!device || this.needsEnrollment) throw bridgeRequired();
    try {
      return await this.transport.json(this.endpoint('bridge'), bridgeRoutes.sync, { installed },
        'Bearer ' + this.bridgeBearer(device), 16 * 1024 * 1024);
    } catch (error) {
      this.recordDeviceFailure(error);
      throw error;
    }
  }

  async enroll() {
    const state = this.status();
    if (!state.member) throw signInRequired();
    if (state.device && !state.device.needsEnrollment) throw new HttpError(409, 'share-already-enrolled');
    try {
      await this.enrollDevice();
      this.needsEnrollment = false;
      this.enrollmentError = undefined;
    } catch (error) {
      this.needsEnrollment = true;
      this.enrollmentError = error instanceof HttpError ? error.detail.code : 'share-storage';
    }
    return this.status();
  }

  private async enrollDevice() {
    const bridge = this.endpoint('bridge');
    const { member, device, profile } = this.current;
    if (!member) throw signInRequired();
    try {
      const health = await this.transport.json(bridge, bridgeRoutes.health);
      if (health.ok !== true) throw invalidReply();
    } catch (error) { this.recordFailure('bridge', error); throw error; }
    const id = 'oep-' + createHash('sha256').update(JSON.stringify([profile, this.endpoint('portal').origin, member.actor])).digest('hex').slice(0, 32);
    const reply = await this.memberRequest(portalRoutes.enroll, {
      schema_version: '1',
      device: { bridge_id: id, registered_by: member.actor, device_kind: 'company_workstation',
        windows_account_mode: 'dedicated_user', resource_scope: 'corporate_internal', local_isolation: 'single_user' },
      advertisement: { bridge_id: id, owner_id: member.actor,
        trace: { trace_id: 't-' + ref(), request_id: 'r-' + ref(), span_id: 's-' + ref() },
        capabilities: [], installed_tasks: [], local_resources: [] },
    });
    if (reply.bridge_id !== id) throw invalidReply();
    if (typeof reply.secret !== 'string') throw invalidReply();
    const bearer = token(symbol(reply.token_id) + ':' + reply.secret);
    const binding = { id, ref: ref(), expiresAt: expires(reply.expires_at) };
    if (expired(binding.expiresAt)) throw tokenExpired();
    try {
      await this.probe(bearer, member.actor, id);
      this.storage.saveCredential(binding.ref, { bearer });
      this.save({ ...this.current, device: binding });
    } catch (error) {
      this.storage.saveCredential(binding.ref);
      this.recordFailure('bridge', error);
      throw error;
    }
    if (device) this.storage.saveCredential(device.ref);
    this.health.bridge = 'online';
  }
}
