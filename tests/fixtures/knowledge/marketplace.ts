import { randomBytes } from 'node:crypto';
import { createServer as createHttpServer, type IncomingMessage, type RequestListener, type ServerResponse } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { loopback } from '../../../apps/kb-server/src/config.ts';
import { close, listen } from './kb-server.ts';

type Grant = { actor: string; secret: string; expires: number; revoked?: boolean };

/**
 * A synthetic Marketplace member API on loopback with the routes OEP and the KB server use. Like the real service,
 * `/v1/member/me` checks the session and answers the actor without its active state, while sign-in and session
 * refresh refuse a disabled account. `disable` also ends the actor's sessions, as an administrator sign-out does;
 * `refuseDisabled` makes `/me` answer 403 `actor_disabled` instead, to cover that reply.
 */
export async function syntheticMarketplace(tls?: { key: Buffer | string; cert: Buffer | string }) {
  const accounts = new Map<string, { password: string; disabled?: boolean }>();
  const sessions = new Map<string, Grant>();
  const logins = new Map<string, Grant>();
  const disabled = new Set<string>();
  const seen: string[] = [];
  let meCalls = 0;
  let sessionCalls = 0;
  let failure: 'error' | 'drop' | undefined;
  let refuseDisabled = false;
  let sessionMinutes = 60;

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
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Record<string, unknown>; } catch { return {}; }
  }
  const json = (res: ServerResponse, status: number, value: object) =>
    res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
  const sessionReply = (actor: string) => {
    const { bearer, grant } = issue(sessions, 's', actor, sessionMinutes);
    return { session: bearer, expires_at: new Date(grant.expires).toISOString() };
  };

  const handler: RequestListener = async (req, res) => {
    const route = req.url ?? '';
    if (req.headers.authorization) seen.push(route);
    if (req.method === 'GET' && route === '/v1/member/health') { json(res, 200, { ok: true }); return; }
    const input = await body(req);
    if (route === '/v1/member/me') {
      meCalls++;
      if (failure === 'drop') { req.socket.destroy(); return; }
      if (failure === 'error') { json(res, 500, { code: 'internal_error' }); return; }
      const found = find(sessions, req.headers.authorization, 'Bearer');
      if (!found.grant) { json(res, 401, { code: found.code }); return; }
      if (refuseDisabled && disabled.has(found.grant.actor)) { json(res, 403, { code: 'actor_disabled' }); return; }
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
    if (route === '/v1/member/logins/issue-agent') {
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
    get sessionCalls() { return sessionCalls; },
    account(actor: string, password: string) { accounts.set(actor, { password }); },
    /** A session bearer as a member's own Marketplace sign-in would hold it. */
    session(actor: string, minutes = sessionMinutes) { return issue(sessions, 's', actor, minutes).bearer; },
    expire(bearer: string) { const grant = sessions.get(bearer.split(':')[0]); if (grant) grant.expires = 0; },
    disable(actor: string) {
      disabled.add(actor);
      for (const store of [sessions, logins]) for (const grant of store.values()) if (grant.actor === actor) grant.revoked = true;
    },
    enable(actor: string) { disabled.delete(actor); },
    refuseDisabledOnMe(value: boolean) { refuseDisabled = value; },
    sessionLifetime(minutes: number) { sessionMinutes = minutes; },
    fail(mode: 'error' | 'drop' | undefined) { failure = mode; },
    close: () => close(server),
  };
}
export type SyntheticMarketplace = Awaited<ReturnType<typeof syntheticMarketplace>>;
