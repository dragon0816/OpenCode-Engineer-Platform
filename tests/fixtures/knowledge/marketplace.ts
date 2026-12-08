import { randomBytes } from 'node:crypto';
import { createServer as createHttpServer, type IncomingMessage, type RequestListener, type ServerResponse } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { loopback } from '../../../apps/kb-server/src/config.ts';
import { marketplaceAudience } from '../../../packages/contracts/src/kb-server.ts';
import { close, listen } from './kb-server.ts';

type Grant = { actor: string; secret: string; expires: number; revoked?: boolean };

/**
 * A synthetic Marketplace member API on loopback with the routes OEP and the KB server use. Like the real service,
 * disabling an account does not end its sessions, but `/v1/member/me`, password sign-in, session refresh, ticket issue
 * and ticket redeem refuse a disabled account with 403 `actor_disabled`.
 *
 * Identity tickets mirror the Marketplace contract (member_ticket.py): `POST /v1/member/tickets/identity` with a
 * session bearer and exactly `{audience}` returns `{ticket: "identity-<16 hex>:<secret>", expires_at}`, bound to the
 * normalized origin, single use, 60 seconds, at most 5 open per member (the oldest is dropped). A bad body or audience
 * is 400 `invalid_request`. `POST /v1/member/tickets/identity/redeem` with `{ticket, audience}` and no header returns
 * `{actor, role, groups}` once. Every refusal is 401 `authentication_failed` except a disabled actor (403
 * `actor_disabled`). A ticket whose secret matched is used up by the attempt, whatever its outcome.
 */
export async function syntheticMarketplace(tls?: { key: Buffer | string; cert: Buffer | string }) {
  const accounts = new Map<string, { password: string; disabled?: boolean }>();
  const sessions = new Map<string, Grant>();
  const logins = new Map<string, Grant>();
  const disabled = new Set<string>();
  const tickets = new Map<string, { actor: string; audience: string; secret: string; expires: number; used?: boolean }>();
  const seen: string[] = [];
  const redeemed: { audience: unknown; status: number }[] = [];
  let meCalls = 0;
  let sessionCalls = 0;
  let failure: 'error' | 'drop' | undefined;
  let sessionMinutes = 60;
  let ticketSeconds = 60;
  let ticketsOffered = true;

  const id = (prefix: string) => prefix + randomBytes(8).toString('hex');
  const secret = () => randomBytes(24).toString('base64url');
  function issue(store: Map<string, Grant>, prefix: string, actor: string, minutes: number) {
    const key = id(prefix);
    const grant = { actor, secret: secret(), expires: Date.now() + minutes * 60_000 };
    store.set(key, grant);
    return { bearer: key + ':' + grant.secret, key, grant };
  }
  function find(store: Map<string, Grant>, header: string | undefined, scheme: string) {
    if (!header?.startsWith(scheme + ' ')) return { code: 'authentication_failed' as const };
    const [key, proof] = header.slice(scheme.length + 1).split(':');
    const grant = store.get(key);
    if (!grant || grant.secret !== proof) return { code: 'authentication_failed' as const };
    if (grant.revoked || grant.expires <= Date.now()) return { code: 'session_expired' as const };
    return { grant, key };
  }
  async function body(req: IncomingMessage) {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    try {
      const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      return (value && typeof value === 'object' && !Array.isArray(value) ? value : { invalid: true }) as Record<string, unknown>;
    } catch { return { invalid: true } as Record<string, unknown>; }
  }
  const json = (res: ServerResponse, status: number, value: object) =>
    res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
  const sessionReply = (actor: string) => {
    const { bearer, grant } = issue(sessions, 's', actor, sessionMinutes);
    return { session: bearer, expires_at: new Date(grant.expires).toISOString() };
  };

  /** The Marketplace's `identity_audience`, ported once to the shared contract and checked against its own cases. */
  const audienceOf = marketplaceAudience;
  const open = (actor: string) => [...tickets].filter(([, item]) => item.actor === actor && !item.used && item.expires > Date.now());
  function issueTicket(actor: string, audience: string) {
    for (const [old] of open(actor).slice(0, Math.max(0, open(actor).length - 4))) tickets.delete(old);
    const ticketId = 'identity-' + randomBytes(8).toString('hex');
    const grant = { actor, audience, secret: randomBytes(32).toString('base64url'), expires: Date.now() + ticketSeconds * 1000 };
    tickets.set(ticketId, grant);
    return ticketId + ':' + grant.secret;
  }
  /** Redeems as the Marketplace does; the status and the actor on success. */
  function redeem(bearer: unknown, audience: unknown): { status: 200 | 401 | 403; actor?: string } {
    if (typeof bearer !== 'string') return { status: 401 };
    const [ticketId, proof] = [bearer.slice(0, bearer.indexOf(':')), bearer.slice(bearer.indexOf(':') + 1)];
    const grant = bearer.includes(':') && proof ? tickets.get(ticketId) : undefined;
    if (!grant || grant.secret !== proof || grant.used) return { status: 401 };
    grant.used = true;
    if (grant.expires <= Date.now() || audienceOf(audience) !== grant.audience) return { status: 401 };
    return disabled.has(grant.actor) ? { status: 403 } : { status: 200, actor: grant.actor };
  }

  const handler: RequestListener = async (req, res) => {
    const route = req.url ?? '';
    if (req.headers.authorization || route === '/v1/member/tickets/identity/redeem') seen.push(route);
    if (req.method === 'GET' && route === '/v1/member/health') { json(res, 200, { ok: true }); return; }
    const input = await body(req);
    if (route === '/v1/member/tickets/identity/redeem') {
      if (failure === 'drop') { req.socket.destroy(); return; }
      if (failure === 'error') { json(res, 500, { code: 'internal_error' }); return; }
      const { status, actor } = redeem(input.ticket, input.audience);
      redeemed.push({ audience: input.audience, status });
      if (status === 401) json(res, 401, { code: 'authentication_failed' });
      else if (status === 403) json(res, 403, { code: 'actor_disabled' });
      else json(res, 200, { actor, role: 'member', groups: [] });
      return;
    }
    if (route === '/v1/member/me') {
      meCalls++;
      const found = find(sessions, req.headers.authorization, 'Bearer');
      if (!found.grant) { json(res, 401, { code: found.code }); return; }
      if (disabled.has(found.grant.actor)) { json(res, 403, { code: 'actor_disabled' }); return; }
      json(res, 200, { actor: found.grant.actor, role: 'member', groups: [], session_expires_at: new Date(found.grant.expires).toISOString() });
      return;
    }
    if (route === '/v1/member/sign-in/password') {
      const account = accounts.get(String(input.account));
      if (!account || account.password !== input.password) { json(res, 401, { code: 'authentication_failed' }); return; }
      if (disabled.has(String(input.account))) { json(res, 403, { code: 'actor_disabled' }); return; }
      const { bearer: login } = issue(logins, 'l', String(input.account), 60 * 24);
      json(res, 200, { ...sessionReply(String(input.account)), login });
      return;
    }
    if (route === '/v1/member/session') {
      sessionCalls++;
      const found = find(logins, req.headers.authorization, 'Login');
      if (!found.grant) { json(res, 401, { code: found.code }); return; }
      if (disabled.has(found.grant.actor)) { json(res, 403, { code: 'actor_disabled' }); return; }
      json(res, 200, sessionReply(found.grant.actor));
      return;
    }
    const found = find(sessions, req.headers.authorization, 'Bearer');
    if (!found.grant) { json(res, 401, { code: found.code }); return; }
    if (route === '/v1/member/tickets/identity' && ticketsOffered) {
      if (disabled.has(found.grant.actor)) { json(res, 403, { code: 'actor_disabled' }); return; }
      const audience = Object.keys(input).join() === 'audience' ? audienceOf(input.audience) : undefined;
      if (!audience) { json(res, 400, { code: 'invalid_request' }); return; }
      const ticket = issueTicket(found.grant.actor, audience);
      json(res, 200, { ticket, expires_at: new Date(tickets.get(ticket.split(':')[0])!.expires).toISOString() });
    } else if (route === '/v1/member/logins/issue-agent') {
      const { bearer: login, key, grant } = issue(logins, 'l', found.grant.actor, 60 * 24 * 30);
      json(res, 200, { login, login_id: key, expires_at: new Date(grant.expires).toISOString() });
    } else if (route === '/v1/member/logins/revoke') {
      const key = String(input.login_id);
      const login = logins.get(key);
      if (login) login.revoked = true;
      json(res, 200, { login_id: key, status: 'revoked' });
    } else json(res, 404, { code: 'invalid_request' });
  };

  const server = tls ? createHttpsServer(tls, handler) : createHttpServer(handler);
  const port = await listen(server);
  const origin = (tls ? 'https://' : 'http://') + loopback + ':' + port;
  return {
    origin,
    /** Requests that carried a credential, by route. */
    seen,
    get meCalls() { return meCalls; },
    /** Redeem attempts with the audience the KB server sent and the reply status. */
    redeemed,
    /** A ticket as the Marketplace would issue it to `actor`'s OEP for `audience`. */
    ticket(actor: string, audience: string) { return issueTicket(actor, audienceOf(audience) ?? new URL(audience).origin); },
    /** The Marketplace's audience normalization, for checks. */
    audience: audienceOf,
    ticketLifetime(seconds: number) { ticketSeconds = seconds; },
    offerTickets(value: boolean) { ticketsOffered = value; },
    get sessionCalls() { return sessionCalls; },
    account(actor: string, password: string) { accounts.set(actor, { password }); },
    /** A session bearer as a member's own Marketplace sign-in would hold it. */
    session(actor: string, minutes = sessionMinutes) { return issue(sessions, 's', actor, minutes).bearer; },
    expire(bearer: string) { const grant = sessions.get(bearer.split(':')[0]); if (grant) grant.expires = 0; },
    /** Disables the account. Like the real Marketplace, its sessions are not ended, but every member call refuses it. */
    disable(actor: string) { disabled.add(actor); },
    enable(actor: string) { disabled.delete(actor); },
    sessionLifetime(minutes: number) { sessionMinutes = minutes; },
    fail(mode: 'error' | 'drop' | undefined) { failure = mode; },
    close: () => close(server),
  };
}
export type SyntheticMarketplace = Awaited<ReturnType<typeof syntheticMarketplace>>;
