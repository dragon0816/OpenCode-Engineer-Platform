import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes, randomUUID, X509Certificate } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer } from 'node:https';
import { connect as connectTcp, createServer as createTcpServer, type Socket } from 'node:net';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import { createServer as createTlsServer, getCACertificates, setDefaultCACertificates } from 'node:tls';
import { knowledgeServerOrigin, marketplaceAudience, marketplaceAuthPath, marketplaceGrant, marketplaceTicket, marketplaceTicketRoutes,
  normalizeFingerprint }
  from '../../packages/contracts/src/kb-server.ts';
import { classify } from '../../apps/adapter/src/knowledge-git/git.ts';
import { certificateFingerprint, portalRoutes, ShareTransport } from '../../apps/adapter/src/share-platform/transport.ts';
import { leafPin, serviceOrigin } from '../../apps/adapter/src/knowledge-sources/openlab-client.ts';
import { OpenLab, serviceKey, type MarketplaceTickets } from '../../apps/adapter/src/knowledge-sources/openlab.ts';
import { sourceFailure } from '../../apps/adapter/src/knowledge-sources/service.ts';
import type { KnowledgeStore } from '../../packages/knowledge/src/store.ts';
import { close, listen } from '../fixtures/knowledge/kb-server.ts';
import { syntheticMarketplace } from '../fixtures/knowledge/marketplace.ts';
import { memoryCredentials } from '../fixtures/knowledge/openlab.ts';
import { requireTestDataDir } from '../test-data-guard.ts';

const actor = 'Synthetic.Member';
const member = 'mp-synthetic-member-0a1b2c3d';
const fingerprintSample = Array.from({ length: 32 }, (_, index) => index.toString(16).padStart(2, '0').toUpperCase()).join(':');

test('a typed server address becomes an HTTPS origin on port 3180 unless a port is given', () => {
  const accepted: [string, string][] = [
    ['192.0.2.10', 'https://192.0.2.10:3180'], [' 192.0.2.10 ', 'https://192.0.2.10:3180'], ['192.0.2.10/', 'https://192.0.2.10:3180'],
    ['192.0.2.10:8443', 'https://192.0.2.10:8443'], ['kb.example.test', 'https://kb.example.test:3180'],
    ['KB.Example.Test:3180', 'https://kb.example.test:3180'], ['kb.example.test:443', 'https://kb.example.test'],
    ['https://kb.example.test:3180', 'https://kb.example.test:3180'], ['https://kb.example.test/', 'https://kb.example.test:3180'],
    ['https://kb.example.test:443', 'https://kb.example.test'], ['https://[2001:db8::10]', 'https://[2001:db8::10]:3180'],
    ['HTTPS://192.0.2.10:3180/', 'https://192.0.2.10:3180'], ['2001:db8::10', 'https://[2001:db8::10]:3180'], ['[2001:db8::10]:8443', 'https://[2001:db8::10]:8443'],
  ];
  for (const [typed, origin] of accepted) {
    assert.equal(knowledgeServerOrigin(typed), origin, typed);
    assert.equal(serviceOrigin(typed), origin, typed);
  }
  for (const rejected of ['', '   ', 'http://192.0.2.10', 'ftp://192.0.2.10', '192.0.2.10/kb', 'user@192.0.2.10', 'https://192.0.2.10/kb',
    'https://alex@192.0.2.10', '192.0.2.10?x=1', 'kb example', 'https://kb.example.test#x', 'a'.repeat(3000),
    '192.0.2.\u000010', 'kb.example\ttest', 'https://kb.example.test\u007f', 'kb.example.test\\share', 'HTTP://192.0.2.10:3180']) {
    assert.equal(knowledgeServerOrigin(rejected), undefined, rejected);
    assert.throws(() => serviceOrigin(rejected), (error: unknown) => assert.deepEqual(sourceFailure(error), { issue: 'service-url' }) ?? true);
  }
  assert.equal(normalizeFingerprint(fingerprintSample.toLowerCase()), fingerprintSample);
  assert.equal(normalizeFingerprint(fingerprintSample.replaceAll(':', '').toLowerCase()), fingerprintSample);
  assert.equal(normalizeFingerprint('AB:CD'), undefined);
  assert.equal(normalizeFingerprint(fingerprintSample.replace(':', '::')), undefined);
});

test('a ticket audience is the origin normalized as the Marketplace does', () => {
  const kb = 'https://kb.example.test';
  // The Marketplace's own cases (tests/test_identity_ticket.py at 6411d20b, with a documentation address for its private one), then ours.
  for (const [value, expected] of [['https://KB.example.TEST', kb], ['https://kb.example.test:443', kb], ['https://kb.example.test:0443', kb],
    ['https://kb.example.test:8443/', kb + ':8443'], ['https://kb.example.test.', kb], ['https://kb.example.test.:443/', kb],
    ['https://[::1]:8443', 'https://[::1]:8443'], ['https://[0:0:0:0:0:0:0:1]', 'https://[::1]'], ['https://[FE80::1]', 'https://[fe80::1]'],
    ['https://127.1', 'https://127.0.0.1'], ['https://0x7f.1', 'https://127.0.0.1'], ['https://0x7F.0.0.1:8443', 'https://127.0.0.1:8443'],
    ['https://2130706433', 'https://127.0.0.1'], ['https://0177.0.0.1', 'https://127.0.0.1'], ['https://192.0.2.5.', 'https://192.0.2.5'],
    ['http://127.0.0.1:4100', 'http://127.0.0.1:4100'], ['http://127.1:4100', 'http://127.0.0.1:4100'], ['http://LOCALHOST:80', 'http://localhost'],
    ['http://[::1]:4100', 'http://[::1]:4100'],
    ['https://KB.Example.Test:3180', 'https://kb.example.test:3180'], ['HTTPS://kb.example.test:443', kb],
    ['https://[2001:DB8::10]:3180/', 'https://[2001:db8::10]:3180'], ['https://[::ffff:1.2.3.4]', 'https://[::ffff:102:304]']] as const) {
    assert.equal(marketplaceAudience(value), expected, value);
  }
  for (const value of ['http://192.0.2.5', 'http://kb.example.test', 'https://[::1]x', 'https://[::1]x:443', 'https://[::1]:', 'https://[v1.x]',
    'https://[127.0.0.1]', 'https://[fe80::1%25eth0]', 'https://[::1', 'https://kb.example.test:0', 'https://kb.example.test:',
    'https://kb.example.test:65536', 'https://kb.example.test:+443', 'https://kb.example.test:1:2', 'https://-kb.example.test',
    'https://kb-.example.test', 'https://kb.-example.test', 'https://kb..example.test', 'https://.kb.example.test', 'https://kb.example.test..',
    'https://kb_x.example.test', 'https://256.0.0.1', 'https://1.2.3.4.5', 'https://0x100.1', 'https://09.0.0.1', 'https://4294967296',
    'https://user@kb.example.test', 'https://kb.example.test\\x', 'https://kb.example.test//', 'https:kb.example.test', 'https://', '',
    ['https://user', 'pw@kb.example.test'].join(':'), 'https://kb.example.test/path', 'https://kb.example.test?x=1', 'https://kb.example.test#frag',
    'ftp://kb.example.test', 'kb.example.test', ' https://kb.example.test', 'https://kb.example.test:99999',
    undefined, 'x'.repeat(3000), 'https://' + 'k'.repeat(250) + '.test']) {
    assert.equal(marketplaceAudience(value), undefined, String(value).slice(0, 40));
  }
});

test('OEP and the KB server compute the same audience for shorthand and trailing-dot addresses', () => {
  // OEP asks for a ticket for the origin it connects to; the KB server redeems for its configured origin.
  for (const [typed, configured] of [['KB.Example.Test', 'https://kb.example.test:3180'], ['kb.example.test.:3180', 'https://kb.example.test:3180'],
    ['https://kb.example.test.', 'https://kb.example.test:3180'], ['127.1:3180', 'https://127.0.0.1:3180'],
    ['https://0x7f.1:3180', 'https://127.0.0.1:3180'], ['https://2130706433:3180/', 'https://127.0.0.1:3180'],
    ['https://kb.example.test:443', 'https://kb.example.test.:443']] as const) {
    const client = marketplaceAudience(serviceOrigin(typed));
    assert(client, typed);
    assert.equal(client, marketplaceAudience(configured), typed + ' vs ' + configured);
  }
});

test('the synthetic Marketplace follows the identity ticket contract the KB server relies on', async t => {
  const market = await syntheticMarketplace();
  t.after(() => market.close());
  const audience = 'https://kb.example.test:3180';
  const post = (route: string, body: unknown, session?: string) => fetch(market.origin + route, { method: 'POST',
    headers: { 'content-type': 'application/json', ...session ? { authorization: 'Bearer ' + session } : {} }, body: JSON.stringify(body) });
  const issue = async (body: unknown, session = market.session('Contract_Member')) => {
    const reply = await post(marketplaceTicketRoutes.issue, body, session);
    return { status: reply.status, body: await reply.json() as Record<string, unknown> };
  };
  const redeem = async (ticket: unknown, to: unknown = audience) => {
    const reply = await post(marketplaceTicketRoutes.redeem, { ticket, audience: to });
    return { status: reply.status, body: await reply.json() as Record<string, unknown> };
  };
  const issued = await issue({ audience: 'HTTPS://KB.Example.Test:3180/' });
  assert.equal(issued.status, 200);
  assert.match(String(issued.body.ticket), marketplaceTicket);
  assert(Date.parse(String(issued.body.expires_at)) - Date.now() <= 60_000);
  assert.equal((await post(marketplaceTicketRoutes.issue, { audience })).status, 401, 'issue needs the session');
  for (const body of [{ audience, extra: 1 }, {}, { audience: 'http://kb.example.test' }, { audience: audience + '/v1' }]) {
    assert.deepEqual(await issue(body), { status: 400, body: { code: 'invalid_request' } }, JSON.stringify(body));
  }
  // Single use, for the bound audience only; a matched secret is used up even when the audience is wrong.
  assert.deepEqual(await redeem(issued.body.ticket), { status: 200, body: { actor: 'Contract_Member', role: 'member', groups: [] } });
  assert.deepEqual(await redeem(issued.body.ticket), { status: 401, body: { code: 'authentication_failed' } });
  const wrong = (await issue({ audience })).body.ticket;
  assert.equal((await redeem(wrong, 'https://kb-lookalike.example.test:3180')).status, 401);
  assert.equal((await redeem(wrong)).status, 401);
  for (const bad of [undefined, 42, 'identity-0000000000000000:x', 'garbage']) assert.equal((await redeem(bad)).status, 401);
  // At most five open tickets per member: the oldest goes.
  const session = market.session('Busy_Member');
  const six = [];
  for (let index = 0; index < 6; index++) six.push((await issue({ audience }, session)).body.ticket);
  assert.equal((await redeem(six[0])).status, 401);
  assert.equal((await redeem(six[5])).status, 200);
  // A disabled actor: its session is not ended, but /me, issue and redeem refuse it with 403 actor_disabled.
  const leaving = market.session('Leaving_Member');
  const pending = (await issue({ audience }, leaving)).body.ticket;
  market.disable('Leaving_Member');
  assert.deepEqual(await issue({ audience }, leaving), { status: 403, body: { code: 'actor_disabled' } });
  assert.deepEqual(await redeem(pending), { status: 403, body: { code: 'actor_disabled' } });
  assert.equal((await fetch(market.origin + '/v1/member/me', { method: 'POST', headers: { authorization: 'Bearer ' + leaving } })).status, 403);
});

test('a Marketplace grant is validated before it is used', () => {
  const grant = { actor, username: member, token: 'c0ffee'.padEnd(40, '0'), expiresAt: '2026-12-07T12:00:00.000Z' };
  assert.deepEqual(marketplaceGrant(grant), grant);
  assert.deepEqual(marketplaceGrant({ ...grant, expiresAt: '2026-12-07T12:00:00Z' }), grant);
  for (const broken of [undefined, null, [], 'grant', { ...grant, actor: 'bad actor' }, { ...grant, actor: '9starts-with-digit' },
    { ...grant, username: 'Upper' }, { ...grant, token: 'short' }, { ...grant, token: 'g'.repeat(40) }, { ...grant, expiresAt: 'soon' },
    { ...grant, expiresAt: 42 }, { ...grant, token: undefined }]) {
    assert.equal(marketplaceGrant(broken), undefined, JSON.stringify(broken));
  }
});

test('Git names a pinned public key mismatch as a certificate problem, not an offline server', () => {
  assert.equal(classify("fatal: unable to access 'https://kb.example.test:3180/kb/x.git/': SSL: public key does not match pinned public key"),
    'certificate');
  assert.equal(classify("fatal: unable to access 'https://kb.example.test:3180/kb/x.git/': Failed to connect to kb.example.test port 3180"),
    'offline');
});

const openssl = (...args: string[]) => {
  const git = join(process.env.ProgramFiles ?? '', 'Git/usr/bin/openssl.exe');
  execFileSync(existsSync(git) ? git : 'openssl', args, { stdio: 'ignore' });
};

function selfSigned(root: string, name: string) {
  const key = join(root, name + '.key');
  const cert = join(root, name + '.pem');
  openssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '2', '-subj', '/CN=localhost',
    '-addext', 'subjectAltName=IP:127.0.0.1', '-addext', 'basicConstraints=critical,CA:FALSE');
  return { key: readFileSync(key), cert: readFileSync(cert, 'utf8') };
}

/**
 * A leaf like the one `kb-server cert renew` writes: Gitea's `cert` command makes a self-signed, server-only leaf with
 * key usage digitalSignature and keyEncipherment (no keyCertSign), serverAuth, CA:FALSE and no key identifiers.
 */
function giteaLeaf(root: string, name: string) {
  const key = join(root, name + '.key');
  const cert = join(root, name + '.pem');
  openssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '2', '-subj', '/O=Acme Co/CN=Gitea',
    '-addext', 'subjectAltName=IP:127.0.0.1', '-addext', 'basicConstraints=critical,CA:FALSE',
    '-addext', 'keyUsage=critical,digitalSignature,keyEncipherment', '-addext', 'extendedKeyUsage=serverAuth',
    '-addext', 'subjectKeyIdentifier=none', '-addext', 'authorityKeyIdentifier=none');
  return { key: readFileSync(key), cert: readFileSync(cert, 'utf8') };
}

function caIssuedLeaves(root: string) {
  const caKey = join(root, 'ca.key');
  const caCert = join(root, 'ca.pem');
  openssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', caKey, '-out', caCert, '-days', '2', '-subj', '/CN=Synthetic KB Test CA',
    '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign');
  const extensions = join(root, 'leaf.ext');
  writeFileSync(extensions, ['basicConstraints=critical,CA:FALSE', 'keyUsage=critical,digitalSignature,keyEncipherment',
    'extendedKeyUsage=serverAuth', 'subjectAltName=IP:127.0.0.1', ''].join('\n'));
  const leaf = (name: string) => {
    const key = join(root, name + '.key');
    const request = join(root, name + '.csr');
    const cert = join(root, name + '.pem');
    openssl('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', request, '-subj', '/CN=localhost');
    openssl('x509', '-req', '-in', request, '-CA', caCert, '-CAkey', caKey, '-CAcreateserial', '-out', cert, '-days', '2', '-extfile', extensions);
    return { key: readFileSync(key), cert: readFileSync(cert, 'utf8') };
  };
  return { ca: readFileSync(caCert, 'utf8'), first: leaf('first'), second: leaf('second') };
}

/**
 * A synthetic KB server: service info, the Marketplace exchange, the member check and an empty KB list. The exchange
 * accepts only unused tickets the synthetic Marketplace below issued for this server's own origin, as the real KB
 * server's redeem does, and records every request that carried a credential (a token or a ticket).
 */
async function syntheticService(t: TestContext, tls: { key: Buffer; cert: string }) {
  const serviceId = randomUUID();
  const tokens = new Map<string, string>();
  const issued = new Map<string, string>();
  const credentialed: string[] = [];
  const state = { exchangeStatus: 200, lifetimeMs: 2 * 3_600_000, grantActor: undefined as string | undefined, malformed: false,
    refused: 0, exchangeDelayMs: 0, exchangeHeaders: [] as (string | undefined)[], claimed: [] as unknown[] };
  const server = createServer(tls, async (req: IncomingMessage, res: ServerResponse) => {
    const json = (value: object, status = 200) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    const authorization = req.headers.authorization ?? '';
    const exchange = req.url === marketplaceAuthPath && req.method === 'POST';
    if (authorization || exchange) credentialed.push(req.url ?? '');
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    if (req.url === '/v1/info') {
      json({ serviceId, version: '0.1.0', giteaVersion: 'synthetic', features: { git: true, branches: true, events: true, maxPushBytes: 1000 } });
      return;
    }
    if (exchange) {
      state.exchangeHeaders.push(req.headers.authorization);
      const { ticket, audience } = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      state.claimed.push(audience);
      if (state.exchangeDelayMs) await new Promise(resolve => setTimeout(resolve, state.exchangeDelayMs));
      if (state.exchangeStatus !== 200) { json({ error: 'synthetic refusal' }, state.exchangeStatus); return; }
      // Redeemed for this server's own origin, once.
      const bound = issued.get(ticket);
      issued.delete(ticket);
      if (bound !== origin) { json({ error: 'The Marketplace sign-in ticket is not valid.' }, 401); return; }
      if (state.malformed) { json({ actor }); return; }
      const token = randomBytes(20).toString('hex');
      tokens.set(token, member);
      json({ actor: state.grantActor ?? actor, username: member, token, expiresAt: new Date(Date.now() + state.lifetimeMs).toISOString() });
      return;
    }
    const username = tokens.get(authorization.replace(/^Bearer /, ''));
    if (!username) { state.refused += 1; res.writeHead(401).end(); return; }
    if (req.url === '/v1/me') json({ username });
    else if (req.url === '/v1/kbs') json({ kbs: [] });
    else res.writeHead(404).end();
  });
  // `front` lets a test put another listener in front of the server; tickets are then bound to that origin.
  let origin = 'https://127.0.0.1:' + await listen(server);
  t.after(() => close(server));

  // The synthetic Marketplace sign-in OEP uses: each call issues a single-use ticket for the audience OEP names.
  const market = { mode: 'signed-in' as 'signed-in' | 'signed-out' | 'disabled' | 'offline' | 'unsupported', calls: 0,
    issued: [] as string[], audiences: [] as string[] };
  const tickets: MarketplaceTickets = async audience => {
    market.calls += 1;
    market.audiences.push(audience);
    if (market.mode === 'signed-out') throw Object.assign(new Error('synthetic'), { detail: { code: 'share-sign-in-required' } });
    if (market.mode === 'disabled') throw Object.assign(new Error('synthetic'), { detail: { code: 'share-denied' } });
    if (market.mode === 'unsupported') throw Object.assign(new Error('synthetic'), { status: 404, detail: { code: 'share-platform-refused' } });
    if (market.mode === 'offline') throw new Error('synthetic Marketplace is unreachable');
    const ticket = 'identity-' + randomBytes(8).toString('hex') + ':' + randomBytes(32).toString('base64url');
    assert.match(ticket, marketplaceTicket);
    issued.set(ticket, new URL(audience).origin);
    market.issued.push(ticket);
    return { ticket, actor };
  };
  return { server, get origin() { return origin; }, front(value: string) { origin = value; }, serviceId, tokens, credentialed, state, market, tickets };
}

function client(t: TestContext, root: string) {
  const credentials = memoryCredentials();
  const openLab = new OpenLab(join(root, 'client'), {} as KnowledgeStore, credentials, () => { throw new Error('unused'); }, sourceFailure);
  t.after(() => openLab.stop());
  const saved = () => readFileSync(join(root, 'client', 'openlab.json'), 'utf8');
  return { openLab, credentials, saved };
}

const signal = () => AbortSignal.timeout(20_000);
const issue = (expected: string, ...secrets: string[]) => (error: unknown) => {
  // A Knowledge Server failure also names the address, port and step OEP tried (and the server's safe reply).
  const { address, port, step, status, detail, ...rest } = sourceFailure(error) as Record<string, unknown>;
  assert.deepEqual(rest, { issue: expected });
  if (address !== undefined) {
    assert.equal(address, '127.0.0.1');
    assert.equal(typeof port, 'number');
    assert.equal(typeof step, 'string');
  }
  for (const value of [status, detail]) assert(value === undefined || typeof value === 'number' || typeof value === 'string');
  for (const secret of secrets) assert(!String((error as Error).message).includes(secret));
  return true;
};
type Connected = { connection: { origin: string; serviceId: string; username: string; fingerprint?: string; auth?: string; actor?: string;
  trustedNow?: boolean; tokenExpires?: number } };

test('signs in with the Marketplace account, trusting and pinning the certificate of a new server on first use', async t => {
  const root = mkdtempSync(join(requireTestDataDir(), 'kb-mp-'));
  const tls = selfSigned(root, 'leaf');
  const service = await syntheticService(t, tls);
  const { openLab, credentials, saved } = client(t, root);
  const connect = (input: object = {}) => openLab.handle({ action: 'connect', url: service.origin, ...input }, signal());

  // Without OEP's Marketplace sign-in, or while signed out, OEP asks for that sign-in and sends nothing.
  await assert.rejects(connect(), issue('service-marketplace-sign-in'));
  openLab.useMarketplace(service.tickets);
  service.market.mode = 'signed-out';
  await assert.rejects(connect(), issue('service-marketplace-sign-in'));
  service.market.mode = 'disabled';
  await assert.rejects(connect(), issue('service-marketplace-account'));
  service.market.mode = 'offline';
  await assert.rejects(connect(), issue('service-marketplace-offline'));
  service.market.mode = 'unsupported';
  await assert.rejects(connect(), issue('service-marketplace-unsupported'));
  assert.deepEqual(service.credentialed, [], 'nothing is sent before a Marketplace ticket exists');

  // Each refusal of the exchange is named without echoing the session.
  service.market.mode = 'signed-in';
  for (const [status, expected] of [[401, 'service-marketplace-session'], [403, 'service-marketplace-account'],
    [404, 'service-marketplace-unconfigured'], [421, 'service-marketplace-address'], [501, 'service-marketplace-unconfigured'],
    [502, 'service-marketplace-offline']] as const) {
    service.state.exchangeStatus = status;
    await assert.rejects(connect(), (error: unknown) => issue(expected, ...service.market.issued)(error));
  }
  service.state.exchangeStatus = 200;
  service.state.malformed = true;
  await assert.rejects(connect(), issue('service-protocol'));
  service.state.malformed = false;
  service.state.grantActor = 'Someone_Else';
  await assert.rejects(connect(), issue('service-protocol'), 'a grant for another Marketplace account is not used');
  service.state.grantActor = undefined;
  assert.equal(credentials.map.size, 0);
  assert(!existsSync(join(root, 'client', 'openlab.json')) || !JSON.parse(saved()).connections[service.serviceId]);

  const fingerprint = new X509Certificate(tls.cert).fingerprint256;
  const calls = service.market.calls;
  const first = await connect() as Connected;
  assert.equal(service.market.calls, calls + 1, 'one fresh Marketplace session per sign-in');
  const { origin, serviceId, username, auth, actor: account, fingerprint: shown, trustedNow, tokenExpires } = first.connection;
  assert.deepEqual({ origin, serviceId, username, auth, account, shown, trustedNow, tokenExpires },
    { origin: service.origin, serviceId: service.serviceId, username: member, auth: 'marketplace', account: actor, shown: fingerprint,
      trustedNow: true, tokenExpires: undefined });
  const [token] = [...credentials.map.values()];
  assert.equal(credentials.map.size, 1);
  assert.equal(service.tokens.get(token), member);
  const persisted = JSON.parse(saved());
  const stored = persisted.connections[service.serviceId];
  assert.equal(new X509Certificate(stored.certificate).fingerprint256, fingerprint, 'the first certificate is pinned');
  assert(stored.tokenExpires > Date.now() + 1.9 * 3_600_000);
  for (const secret of [token, ...service.market.issued]) assert(!saved().includes(secret), 'no token or ticket is written to openlab.json');
  assert.deepEqual(service.credentialed.filter(route => route !== marketplaceAuthPath), ['/v1/me'], 'the KB token is checked once');
  // The ticket is requested for exactly the origin OEP connects to, and only the ticket is sent: no session or header.
  assert(service.market.audiences.every(audience => audience === service.origin));
  assert(service.state.claimed.every(audience => audience === service.origin));
  assert(service.state.exchangeHeaders.every(header => header === undefined), 'the exchange carries no Authorization header');

  const { connection } = await openLab.handle({ action: 'connection' }, signal()) as Connected;
  assert.equal(connection.trustedNow, undefined);
  assert.equal(connection.tokenExpires, undefined, 'the token expiry stays internal');
  assert.deepEqual(await openLab.handle({ action: 'repositories', serviceId: service.serviceId }, signal()), { repositories: [] });
  const again = await connect() as Connected;
  assert.equal(again.connection.trustedNow, undefined, 'a known certificate is not announced again');
  assert.equal(again.connection.fingerprint, fingerprint);
});

test('a changed certificate is refused until the person trusts the new fingerprint', async t => {
  const root = mkdtempSync(join(requireTestDataDir(), 'kb-mp-pin-'));
  const firstTls = selfSigned(root, 'first');
  const secondTls = selfSigned(root, 'second');
  const service = await syntheticService(t, firstTls);
  const { openLab } = client(t, root);
  openLab.useMarketplace(service.tickets);
  const connect = (input: object = {}) => openLab.handle({ action: 'connect', url: service.origin, ...input }, signal());
  const repositories = () => openLab.handle({ action: 'repositories', serviceId: service.serviceId }, signal());
  const firstPrint = new X509Certificate(firstTls.cert).fingerprint256;
  const secondPrint = new X509Certificate(secondTls.cert).fingerprint256;
  await connect();
  const sent = service.credentialed.length;
  const calls = service.market.calls;

  service.server.setSecureContext(secondTls);
  await assert.rejects(repositories(), issue('service-pin-changed'));
  await assert.rejects(connect(), (error: unknown) =>
    assert.deepEqual(sourceFailure(error), { issue: 'service-pin-changed', fingerprint: secondPrint, previous: firstPrint, origin: service.origin }) ?? true);
  await assert.rejects(openLab.handle({ action: 'reconnect', serviceId: service.serviceId }, signal()), (error: unknown) =>
    assert.deepEqual(sourceFailure(error), { issue: 'service-pin-changed', fingerprint: secondPrint, previous: firstPrint, origin: service.origin }) ?? true);
  await assert.rejects(connect({ fingerprint: fingerprintSample }));
  assert.equal(service.credentialed.length, sent, 'no token or session reaches a changed certificate');
  assert.equal(service.market.calls, calls, 'no Marketplace session is requested for a changed certificate');

  // The person trusts the new fingerprint that OEP showed.
  const trusted = await connect({ fingerprint: secondPrint.toLowerCase() }) as Connected;
  assert.equal(trusted.connection.fingerprint, secondPrint);
  assert.equal(trusted.connection.trustedNow, true);
  assert.deepEqual(await repositories(), { repositories: [] });
  // The old certificate is no longer trusted.
  service.server.setSecureContext(firstTls);
  await assert.rejects(repositories(), issue('service-pin-changed'));
  await assert.rejects(connect(), (error: unknown) =>
    assert.deepEqual(sourceFailure(error), { issue: 'service-pin-changed', fingerprint: firstPrint, previous: secondPrint, origin: service.origin }) ?? true);
  // The subscription row's sign-in offers the same trust step for the saved connection.
  const reconnect = (input: object = {}) => openLab.handle({ action: 'reconnect', serviceId: service.serviceId, ...input }, signal());
  await assert.rejects(reconnect(), (error: unknown) =>
    assert.deepEqual(sourceFailure(error), { issue: 'service-pin-changed', fingerprint: firstPrint, previous: secondPrint, origin: service.origin }) ?? true);
  const again = await reconnect({ fingerprint: firstPrint }) as Connected;
  assert.equal(again.connection.fingerprint, firstPrint);
  assert.deepEqual(await repositories(), { repositories: [] });
});

test('a renewed kb-server certificate shows the new and the previously trusted fingerprint, and trusting it reconnects', async t => {
  // Field report 2026-12-13: after `kb-server cert renew` OEP said the certificate changed but showed no fingerprint.
  const root = mkdtempSync(join(requireTestDataDir(), 'kb-mp-renew-'));
  const firstTls = giteaLeaf(root, 'first');
  const renewedTls = giteaLeaf(root, 'renewed');
  const service = await syntheticService(t, firstTls);
  const { openLab, saved } = client(t, root);
  openLab.useMarketplace(service.tickets);
  const connect = (input: object = {}) => openLab.handle({ action: 'connect', url: service.origin, ...input }, signal());
  const firstPrint = new X509Certificate(firstTls.cert).fingerprint256;
  const renewedPrint = new X509Certificate(renewedTls.cert).fingerprint256;

  const first = await connect() as Connected;
  assert.equal(first.connection.fingerprint, firstPrint);
  assert.equal(first.connection.trustedNow, true, 'a new address is trusted on first use and its fingerprint is shown');
  const sent = service.credentialed.length;
  const calls = service.market.calls;

  service.server.setSecureContext(renewedTls);
  const offer = { issue: 'service-pin-changed', fingerprint: renewedPrint, previous: firstPrint, origin: service.origin };
  await assert.rejects(connect(), (error: unknown) => assert.deepEqual(sourceFailure(error), offer) ?? true);
  await assert.rejects(openLab.handle({ action: 'reconnect', serviceId: service.serviceId }, signal()),
    (error: unknown) => assert.deepEqual(sourceFailure(error), offer) ?? true);
  assert.equal(service.credentialed.length, sent, 'nothing that carries a credential reaches the renewed certificate before it is trusted');
  assert.equal(service.market.calls, calls, 'no Marketplace ticket is asked for before the person trusts it');
  assert.equal(new X509Certificate(JSON.parse(saved()).connections[service.serviceId].certificate).fingerprint256, firstPrint,
    'the old pin stays until the person trusts the new one');

  const trusted = await connect({ fingerprint: renewedPrint }) as Connected;
  assert.equal(trusted.connection.fingerprint, renewedPrint);
  assert.equal(trusted.connection.trustedNow, true);
  assert.deepEqual(await openLab.handle({ action: 'repositories', serviceId: service.serviceId }, signal()), { repositories: [] });
});

test('a certificate that changes during the first connection is offered with its fingerprint, never as a bare failure', async t => {
  const root = mkdtempSync(join(requireTestDataDir(), 'kb-mp-race-'));
  const firstTls = giteaLeaf(root, 'first');
  const secondTls = giteaLeaf(root, 'second');
  const service = await syntheticService(t, secondTls);
  // A front that answers the first two TCP connections with the first leaf (OEP's system-trust attempt and its
  // certificate probe) and every later one with the server's second leaf: the leaf changes while trust on first use
  // pins what the probe saw. Before the fix this ended as an offer the page ignored or a bare "changed" failure.
  const early = createTlsServer(firstTls, socket => socket.end());
  const earlyPort = await listen(early);
  let connections = 0;
  const sockets = new Set<Socket>();
  const front = createTcpServer(socket => {
    connections += 1;
    const upstream = connectTcp(connections <= 2 ? earlyPort : Number(new URL(serverOrigin).port), '127.0.0.1');
    for (const end of [socket, upstream]) { sockets.add(end); end.on('error', () => {}).on('close', () => sockets.delete(end)); }
    socket.pipe(upstream).pipe(socket);
  });
  const serverOrigin = service.origin;
  service.front('https://127.0.0.1:' + await listen(front));
  t.after(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise(finish => front.close(finish));
    await new Promise(finish => early.close(finish));
  });
  const { openLab } = client(t, root);
  openLab.useMarketplace(service.tickets);
  const connect = (input: object = {}) => openLab.handle({ action: 'connect', url: service.origin, ...input }, signal());
  const secondPrint = new X509Certificate(secondTls.cert).fingerprint256;

  await assert.rejects(connect(), (error: unknown) =>
    assert.deepEqual(sourceFailure(error), { issue: 'service-pin-changed', fingerprint: secondPrint, origin: service.origin }) ?? true);
  assert.equal(connections >= 3, true);
  assert.deepEqual(service.credentialed, [], 'no ticket or token is sent to a certificate nobody trusted');
  assert.equal(service.market.calls, 0);
  const trusted = await connect({ fingerprint: secondPrint }) as Connected;
  assert.equal(trusted.connection.fingerprint, secondPrint);
});

test('a pinned kb-server leaf is accepted by the TLS library OEP ships (Electron), set OEP_TEST_ELECTRON to run', {
  skip: !process.env.OEP_TEST_ELECTRON && 'OEP_TEST_ELECTRON names no electron.exe' }, async t => {
  // Electron's BoringSSL refused Gitea's self-signed leaf as its own trust anchor (UNABLE_TO_VERIFY_LEAF_SIGNATURE),
  // so every request to a trusted kb-server failed in the desktop app while Node's OpenSSL accepted it.
  const root = mkdtempSync(join(requireTestDataDir(), 'kb-electron-'));
  const tls = giteaLeaf(root, 'leaf');
  const other = giteaLeaf(root, 'other');
  const service = await syntheticService(t, tls);
  const client = new URL('../../apps/adapter/src/knowledge-sources/openlab-client.ts', import.meta.url).href;
  const script = `const { OpenLabClient } = await import(${JSON.stringify(client)});
    const info = await new OpenLabClient(process.env.KB_ORIGIN, process.env.KB_TOKEN ?? '', process.env.KB_CERT).info(AbortSignal.timeout(10000))
      .catch(error => ({ issue: error.issue, step: error.step }));
    process.stdout.write(JSON.stringify(info));`;
  const file = join(root, 'electron-client.mjs');
  writeFileSync(file, script);
  const run = async (cert: string, token = '') => {
    const child = spawn(String(process.env.OEP_TEST_ELECTRON), [file], { stdio: ['ignore', 'pipe', 'inherit'],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', KB_ORIGIN: service.origin, KB_CERT: cert, KB_TOKEN: token } });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; });
    const code = await new Promise<number | null>((finish, fail) => { child.once('error', fail); child.once('close', finish); });
    assert.equal(code, 0, `the Electron client exited with ${code}: ${output}`);
    return JSON.parse(output) as { serviceId?: string; issue?: string; step?: string };
  };
  assert.equal((await run(tls.cert)).serviceId, service.serviceId);
  // A different trusted leaf is still refused under BoringSSL, before anything is sent: a synthetic token would be
  // recorded by the service if the request had been written.
  assert.deepEqual(await run(other.cert, 'synthetic-token'), { issue: 'service-pin-changed', step: 'info' });
  assert.deepEqual(service.credentialed, []);
});

test('renews the Marketplace token after a 401 and before it expires', async t => {
  const root = mkdtempSync(join(requireTestDataDir(), 'kb-mp-renew-'));
  const service = await syntheticService(t, selfSigned(root, 'leaf'));
  const { openLab, credentials, saved } = client(t, root);
  openLab.useMarketplace(service.tickets);
  const repositories = () => openLab.handle({ action: 'repositories', serviceId: service.serviceId }, signal());
  await openLab.handle({ action: 'connect', url: service.origin }, signal());
  const exchanges = () => service.credentialed.filter(route => route === marketplaceAuthPath).length;
  const tokenNow = () => credentials.map.get(serviceKey({ serviceId: service.serviceId, origin: service.origin, username: member }));
  assert.equal(exchanges(), 1);

  // The server refuses the token (expired or revoked): OEP renews once and repeats the request.
  const before = tokenNow();
  service.tokens.clear();
  assert.deepEqual(await repositories(), { repositories: [] });
  assert.equal(exchanges(), 2);
  assert.notEqual(tokenNow(), before);
  assert.equal(service.tokens.get(tokenNow()!), member);

  // A token close to its expiry is renewed before it is used.
  service.state.lifetimeMs = 10 * 60_000;
  service.tokens.clear();
  await repositories();
  assert.equal(exchanges(), 3);
  service.state.lifetimeMs = 2 * 3_600_000;
  const refused = service.state.refused;
  await repositories();
  assert.equal(exchanges(), 4, 'renewed early');
  assert.equal(service.state.refused, refused, 'without waiting for a refusal');
  assert(JSON.parse(saved()).connections[service.serviceId].tokenExpires > Date.now() + 1.9 * 3_600_000);
  // A 2-hour token is used as it is until about 15 minutes before it expires.
  for (let round = 0; round < 3; round++) await repositories();
  assert.equal(exchanges(), 4, 'no renewal while the token has more than 15 minutes left');
  service.state.lifetimeMs = 16 * 60_000;
  service.tokens.clear();
  await repositories();
  assert.equal(exchanges(), 5);
  await repositories();
  assert.equal(exchanges(), 5, '16 minutes left is still outside the renewal margin');
  service.state.lifetimeMs = 2 * 3_600_000;

  // A long job keeps working while its tokens expire again and again: each refused token is renewed and the work continues.
  for (let round = 0; round < 5; round++) {
    service.tokens.clear();
    assert.deepEqual(await repositories(), { repositories: [] });
  }
  assert.equal(exchanges(), 10);

  // One caller that stops waiting does not cancel the renewal the other callers share.
  service.tokens.clear();
  service.state.exchangeDelayMs = 400;
  const impatient = new AbortController();
  const waiting = openLab.handle({ action: 'repositories', serviceId: service.serviceId }, impatient.signal);
  const patient = repositories();
  setTimeout(() => impatient.abort(), 100);
  await assert.rejects(waiting);
  assert.deepEqual(await patient, { repositories: [] });
  service.state.exchangeDelayMs = 0;
  assert.equal(exchanges(), 11, 'the two callers shared one renewal');

  // A still-valid token keeps working while the Marketplace cannot be reached for an early renewal.
  service.state.lifetimeMs = 10 * 60_000;
  service.tokens.clear();
  await repositories();
  service.market.mode = 'offline';
  const calls = service.market.calls;
  assert.deepEqual(await repositories(), { repositories: [] });
  assert.equal(service.market.calls, calls + 1);

  // A refused token that cannot be renewed asks for what is missing.
  service.tokens.clear();
  await assert.rejects(repositories(), issue('service-marketplace-offline'));
  service.market.mode = 'signed-out';
  await assert.rejects(repositories(), issue('service-marketplace-sign-in'));
  service.market.mode = 'disabled';
  await assert.rejects(repositories(), issue('service-marketplace-account'));
  service.market.mode = 'signed-in';
  assert.deepEqual(await repositories(), { repositories: [] });
  for (const secret of service.market.issued) assert(!saved().includes(secret));
});

test('an operator-token connection keeps working until refused, then moves to Marketplace sign-in without losing data', async t => {
  const root = mkdtempSync(join(requireTestDataDir(), 'kb-mp-migrate-'));
  const tls = selfSigned(root, 'leaf');
  const service = await syntheticService(t, tls);
  const legacy = { serviceId: service.serviceId, version: '0.1.0', giteaVersion: 'synthetic',
    features: { git: true, branches: true, events: true, maxPushBytes: 1000 }, origin: service.origin, username: 'legacy-member',
    certificate: tls.cert };
  const subscription = { id: 'synthetic-subscription', serviceId: service.serviceId, kbId: 'synthetic-kb', branch: 'main',
    authRequired: true, cursor: 'synthetic-cursor' };
  mkdirSync(join(root, 'client'), { recursive: true });
  writeFileSync(join(root, 'client', 'openlab.json'), JSON.stringify({ current: service.serviceId,
    connections: { [service.serviceId]: legacy }, subscriptions: { [subscription.id]: subscription } }));
  const operatorToken = randomBytes(20).toString('hex');
  service.tokens.set(operatorToken, 'legacy-member');
  const { openLab, credentials, saved } = client(t, root);
  credentials.write(serviceKey(legacy), operatorToken);
  openLab.useMarketplace(service.tickets);
  const repositories = () => openLab.handle({ action: 'repositories', serviceId: service.serviceId }, signal());

  assert.deepEqual(await repositories(), { repositories: [] }, 'the old token keeps working');
  assert.equal(service.market.calls, 0, 'an operator token is not renewed through the Marketplace');
  service.tokens.delete(operatorToken);
  await assert.rejects(repositories(), issue('service-auth'));
  assert.equal(service.market.calls, 0);

  // The one-step "sign in with your Marketplace account".
  const moved = await openLab.handle({ action: 'reconnect', serviceId: service.serviceId }, signal()) as Connected;
  assert.equal(moved.connection.serviceId, service.serviceId);
  assert.equal(moved.connection.username, member);
  assert.equal(moved.connection.auth, 'marketplace');
  assert.equal(moved.connection.trustedNow, undefined, 'the certificate trusted before stays trusted');
  const state = JSON.parse(saved());
  assert.equal(state.connections[service.serviceId].certificate, tls.cert);
  const { authRequired: _cleared, ...kept } = subscription;
  assert.deepEqual(state.subscriptions[subscription.id], kept, 'the subscription and its cursor stay, and its sign-in state is cleared');
  assert.equal(credentials.map.get(serviceKey(legacy)), operatorToken, 'the old stored token is not deleted silently');
  assert.deepEqual(await repositories(), { repositories: [] });
});

test('a system-trusted leaf pinned by an earlier connect code stays pinned for Marketplace sign-in', async t => {
  const root = mkdtempSync(join(requireTestDataDir(), 'kb-mp-leaf-'));
  const { ca, first, second } = caIssuedLeaves(root);
  const roots = getCACertificates('default');
  setDefaultCACertificates([...roots, ca]);
  t.after(() => setDefaultCACertificates(roots));
  const service = await syntheticService(t, first);
  const pin = leafPin(new X509Certificate(first.cert));
  const legacy = { serviceId: service.serviceId, version: '0.1.0', giteaVersion: 'synthetic',
    features: { git: true, branches: true, events: true, maxPushBytes: 1000 }, origin: service.origin, username: 'alex-chen', pin };
  mkdirSync(join(root, 'client'), { recursive: true });
  writeFileSync(join(root, 'client', 'openlab.json'), JSON.stringify({ current: service.serviceId,
    connections: { [service.serviceId]: legacy }, subscriptions: {} }));
  const operatorToken = randomBytes(20).toString('hex');
  service.tokens.set(operatorToken, 'alex-chen');
  const { openLab, credentials, saved } = client(t, root);
  credentials.write(serviceKey(legacy), operatorToken);
  openLab.useMarketplace(service.tickets);
  const repositories = () => openLab.handle({ action: 'repositories', serviceId: service.serviceId }, signal());
  const connect = (input: object = {}) => openLab.handle({ action: 'connect', url: service.origin, ...input }, signal());
  const otherPrint = new X509Certificate(second.cert).fingerprint256;

  assert.deepEqual(await repositories(), { repositories: [] });
  // Another certificate the system also trusts, such as a TLS-inspecting proxy, answers.
  service.server.setSecureContext(second);
  const sent = service.credentialed.length;
  await assert.rejects(repositories(), issue('service-pin-changed'));
  // OEP shows the other leaf and its issuer, and offers to rely on system trust instead of the pin.
  await assert.rejects(connect(), (error: unknown) => assert.deepEqual(sourceFailure(error),
    { issue: 'service-use-system-trust', fingerprint: otherPrint, issuer: 'CN=Synthetic KB Test CA', origin: service.origin }) ?? true);
  assert.equal(service.credentialed.length, sent, 'no token or session reaches the other leaf');
  assert.equal(service.market.calls, 0);

  // Signing in with the Marketplace account on the pinned leaf keeps the pin.
  service.server.setSecureContext(first);
  const signedIn = await connect() as Connected;
  assert.equal(signedIn.connection.auth, 'marketplace');
  assert.deepEqual(JSON.parse(saved()).connections[service.serviceId].pin, pin);
  service.server.setSecureContext(second);
  await assert.rejects(repositories(), issue('service-pin-changed'));

  // The person chooses to rely on system trust for the new leaf: the pin is removed and later requests use system trust.
  const trusted = await connect({ fingerprint: otherPrint, useSystemTrust: true }) as Connected;
  assert.equal(trusted.connection.fingerprint, undefined);
  assert.equal(JSON.parse(saved()).connections[service.serviceId].pin, undefined);
  assert.deepEqual(await repositories(), { repositories: [] });
  service.server.setSecureContext(first);
  assert.deepEqual(await repositories(), { repositories: [] }, 'both system-trusted leaves are accepted without a pin');
});

test('the Marketplace ticket route reports an outage as offline and only a missing route as unsupported', async t => {
  const root = mkdtempSync(join(requireTestDataDir(), 'kb-mp-ticket-route-'));
  const tls = selfSigned(root, 'market');
  let reply = 500;
  const market = createServer(tls, (req: IncomingMessage, res: ServerResponse) => {
    req.resume();
    if (!reply) { req.socket.destroy(); return; }
    res.writeHead(reply, { 'Content-Type': 'application/json' }).end(JSON.stringify({ code: 'synthetic' }));
  });
  const endpoint = { origin: 'https://127.0.0.1:' + await listen(market),
    fingerprint: certificateFingerprint(new X509Certificate(tls.cert).fingerprint256) };
  t.after(() => close(market));
  const transport = new ShareTransport(undefined, 5_000);
  const service = await syntheticService(t, selfSigned(root, 'leaf'));
  const { openLab } = client(t, root);
  openLab.useMarketplace(async audience => {
    const issued = await transport.json(endpoint, portalRoutes.identityTicket, { audience }, 'Bearer synthetic-session');
    return { ticket: String(issued.ticket), actor };
  });
  for (const [status, expected] of [[500, 'service-marketplace-offline'], [502, 'service-marketplace-offline'],
    [503, 'service-marketplace-offline'], [0, 'service-marketplace-offline'], [404, 'service-marketplace-unsupported'],
    [405, 'service-marketplace-unsupported'], [400, 'service-marketplace-refused'], [409, 'service-marketplace-refused']] as const) {
    reply = status;
    await assert.rejects(openLab.handle({ action: 'connect', url: service.origin }, signal()), issue(expected), String(status));
  }
  assert.deepEqual(service.credentialed, [], 'nothing reaches the KB server without a ticket');
});

test('a KB server that refuses fresh tickets stops the subscription with a clear state instead of retrying', async t => {
  const root = mkdtempSync(join(requireTestDataDir(), 'kb-mp-mismatch-'));
  const service = await syntheticService(t, selfSigned(root, 'leaf'));
  const credentials = memoryCredentials();
  const store = { liveSourceEditions: () => [] } as unknown as KnowledgeStore;
  const make = () => new OpenLab(join(root, 'client'), store, credentials, () => { throw new Error('unused'); }, sourceFailure);
  const first = make();
  first.useMarketplace(service.tickets);
  await first.handle({ action: 'connect', url: service.origin }, signal());
  await first.stop();
  const path = join(root, 'client', 'openlab.json');
  const saved = () => JSON.parse(readFileSync(path, 'utf8'));
  const id = 'synthetic-live';
  writeFileSync(path, JSON.stringify({ ...saved(), subscriptions: { [id]: { id, kind: 'service', serviceId: service.serviceId,
    repositoryId: randomUUID(), name: 'Synthetic', repositoryKind: 'document', kbId: 'synthetic-kb', branch: 'main' } } }));
  const openLab = make();
  t.after(() => openLab.stop());
  openLab.useMarketplace(service.tickets);
  // The KB server now redeems at another Marketplace: its token is refused and so is every fresh ticket.
  service.tokens.clear();
  service.state.exchangeStatus = 401;
  const exchanges = () => service.credentialed.filter(route => route === marketplaceAuthPath).length;
  const [before, calls] = [exchanges(), service.market.calls];
  openLab.start();
  const current = () => openLab.subscriptions()[0];
  for (let waited = 0; current().issue !== 'service-marketplace-session' && waited < 15_000; waited += 100) await delay(100);
  assert.deepEqual([current().state, current().issue], ['error', 'service-marketplace-session']);
  assert.equal(saved().subscriptions[id].authRequired, true, 'the worker waits for the person');
  await delay(3_000);
  assert.equal(exchanges() - before, 1, 'one refused exchange, then no retry loop');
  assert.equal(service.market.calls - calls, 1, 'no further tickets are spent');
  // Fixed on the server, the person signs in again from the row; the subscription is released.
  service.state.exchangeStatus = 200;
  await openLab.handle({ action: 'reconnect', serviceId: service.serviceId }, signal());
  assert.equal(saved().subscriptions[id].authRequired, undefined);
  assert.notEqual(current().issue, 'service-marketplace-session');
});

test('after an early renewal fails, OEP keeps the valid token and waits two minutes before asking the Marketplace again', async t => {
  const root = mkdtempSync(join(requireTestDataDir(), 'kb-mp-backoff-'));
  const service = await syntheticService(t, selfSigned(root, 'leaf'));
  const { openLab } = client(t, root);
  openLab.useMarketplace(service.tickets);
  const repositories = () => openLab.handle({ action: 'repositories', serviceId: service.serviceId }, signal());
  const exchanges = () => service.credentialed.filter(route => route === marketplaceAuthPath).length;
  service.state.lifetimeMs = 10 * 60_000;
  await openLab.handle({ action: 'connect', url: service.origin }, signal());
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  service.market.mode = 'offline';
  const calls = service.market.calls;
  assert.deepEqual(await repositories(), { repositories: [] }, 'the valid token keeps working');
  assert.equal(service.market.calls, calls + 1, 'one early renewal attempt');
  service.market.mode = 'signed-in';
  for (let round = 0; round < 3; round++) await repositories();
  t.mock.timers.tick(60_000);
  assert.deepEqual(await repositories(), { repositories: [] });
  assert.equal(service.market.calls, calls + 1, 'no new attempt within two minutes');
  const exchanged = exchanges();
  service.state.lifetimeMs = 2 * 3_600_000;
  t.mock.timers.tick(61_000);
  await repositories();
  assert.equal(service.market.calls, calls + 2);
  assert.equal(exchanges(), exchanged + 1, 'renewed once the back-off has passed');
  await repositories();
  assert.equal(exchanges(), exchanged + 1, 'the renewed 2-hour token is used as it is');
});
