import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID, X509Certificate } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer } from 'node:https';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import { knowledgeServerOrigin, marketplaceAuthPath, marketplaceGrant, normalizeFingerprint }
  from '../../packages/contracts/src/kb-server.ts';
import { classify } from '../../apps/adapter/src/knowledge-git/git.ts';
import { leafPin, serviceOrigin } from '../../apps/adapter/src/knowledge-sources/openlab-client.ts';
import { OpenLab, serviceKey, type MarketplaceSessions } from '../../apps/adapter/src/knowledge-sources/openlab.ts';
import { sourceFailure } from '../../apps/adapter/src/knowledge-sources/service.ts';
import type { KnowledgeStore } from '../../packages/knowledge/src/store.ts';
import { close, listen } from '../fixtures/knowledge/kb-server.ts';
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
 * accepts only sessions the synthetic Marketplace below issued and records every request that carried a credential.
 */
async function syntheticService(t: TestContext, tls: { key: Buffer; cert: string }) {
  const serviceId = randomUUID();
  const tokens = new Map<string, string>();
  const bearers = new Set<string>();
  const credentialed: string[] = [];
  const state = { exchangeStatus: 200, lifetimeMs: 12 * 3_600_000, grantActor: undefined as string | undefined, malformed: false,
    refused: 0 };
  const server = createServer(tls, (req: IncomingMessage, res: ServerResponse) => {
    const json = (value: object, status = 200) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    const authorization = req.headers.authorization ?? '';
    if (authorization) credentialed.push(req.url ?? '');
    req.resume();
    if (req.url === '/v1/info') {
      json({ serviceId, version: '0.1.0', giteaVersion: 'synthetic', features: { git: true, branches: true, events: true, maxPushBytes: 1000 } });
      return;
    }
    if (req.url === marketplaceAuthPath && req.method === 'POST') {
      const bearer = authorization.replace(/^Bearer /, '');
      if (state.exchangeStatus !== 200) { json({ error: 'synthetic refusal' }, state.exchangeStatus); return; }
      if (!bearers.delete(bearer)) { json({ error: 'Marketplace sign-in is not valid.' }, 401); return; }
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
  const origin = 'https://127.0.0.1:' + await listen(server);
  t.after(() => close(server));

  // The synthetic Marketplace sign-in OEP uses: each call is a fresh session for the signed-in actor.
  const market = { mode: 'signed-in' as 'signed-in' | 'signed-out' | 'disabled' | 'offline', calls: 0, issued: [] as string[] };
  const sessions: MarketplaceSessions = async () => {
    market.calls += 1;
    if (market.mode === 'signed-out') throw Object.assign(new Error('synthetic'), { detail: { code: 'share-sign-in-required' } });
    if (market.mode === 'disabled') throw Object.assign(new Error('synthetic'), { detail: { code: 'share-sign-in-account-disabled' } });
    if (market.mode === 'offline') throw new Error('synthetic Marketplace is unreachable');
    const bearer = 's' + randomBytes(8).toString('hex') + ':' + randomBytes(24).toString('base64url');
    bearers.add(bearer);
    market.issued.push(bearer);
    return { bearer, actor };
  };
  return { server, origin, serviceId, tokens, credentialed, state, market, sessions };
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
  assert.deepEqual(sourceFailure(error), { issue: expected });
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
  openLab.useMarketplace(service.sessions);
  service.market.mode = 'signed-out';
  await assert.rejects(connect(), issue('service-marketplace-sign-in'));
  service.market.mode = 'disabled';
  await assert.rejects(connect(), issue('service-marketplace-account'));
  service.market.mode = 'offline';
  await assert.rejects(connect(), issue('service-marketplace-offline'));
  assert.deepEqual(service.credentialed, [], 'nothing is sent before a Marketplace session exists');

  // Each refusal of the exchange is named without echoing the session.
  service.market.mode = 'signed-in';
  for (const [status, expected] of [[401, 'service-marketplace-session'], [403, 'service-marketplace-account'],
    [404, 'service-marketplace-unconfigured'], [501, 'service-marketplace-unconfigured'], [502, 'service-marketplace-offline']] as const) {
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
  assert(stored.tokenExpires > Date.now() + 11 * 3_600_000);
  for (const secret of [token, ...service.market.issued]) assert(!saved().includes(secret), 'no token or session is written to openlab.json');
  assert.deepEqual(service.credentialed.filter(route => route !== marketplaceAuthPath), ['/v1/me'],
    'the session goes only to the exchange; the KB token is checked once');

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
  openLab.useMarketplace(service.sessions);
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
    assert.deepEqual(sourceFailure(error), { issue: 'service-pin-changed', fingerprint: secondPrint }) ?? true);
  await assert.rejects(openLab.handle({ action: 'reconnect', serviceId: service.serviceId }, signal()), (error: unknown) =>
    assert.deepEqual(sourceFailure(error), { issue: 'service-pin-changed', fingerprint: secondPrint }) ?? true);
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
    assert.deepEqual(sourceFailure(error), { issue: 'service-pin-changed', fingerprint: firstPrint }) ?? true);
});

test('renews the Marketplace token after a 401 and before it expires', async t => {
  const root = mkdtempSync(join(requireTestDataDir(), 'kb-mp-renew-'));
  const service = await syntheticService(t, selfSigned(root, 'leaf'));
  const { openLab, credentials, saved } = client(t, root);
  openLab.useMarketplace(service.sessions);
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
  service.state.lifetimeMs = 12 * 3_600_000;
  const refused = service.state.refused;
  await repositories();
  assert.equal(exchanges(), 4, 'renewed early');
  assert.equal(service.state.refused, refused, 'without waiting for a refusal');
  assert(JSON.parse(saved()).connections[service.serviceId].tokenExpires > Date.now() + 11 * 3_600_000);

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
  openLab.useMarketplace(service.sessions);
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
  openLab.useMarketplace(service.sessions);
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
    { issue: 'service-use-system-trust', fingerprint: otherPrint, issuer: 'CN=Synthetic KB Test CA' }) ?? true);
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
