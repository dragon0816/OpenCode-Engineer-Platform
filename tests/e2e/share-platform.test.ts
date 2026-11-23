import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID, X509Certificate } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import type { RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { ShareTransport, certificateFingerprint, endpointOrigin, portalRoutes, bridgeRoutes } from '../../apps/adapter/src/share-platform/transport.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { syntheticMcpCertificate } from '../fixtures/mcp/tls.ts';
import { dataDirectory } from './test-data.ts';
import { webAPI } from './web-api.ts';

const base = '/api/capabilities/share';
const actor = 'synthetic-member';
const privateValue = () => randomUUID();
const future = () => new Date(Date.now() + 3_600_000).toISOString();

function certificate(root: string, name: string) {
  const directory = join(root, name);
  mkdirSync(directory);
  return syntheticMcpCertificate(directory);
}

function signedCertificate(root: string) {
  const git = join(process.env.ProgramFiles ?? '', 'Git/usr/bin/openssl.exe');
  const openssl = existsSync(git) ? git : 'openssl';
  const run = (...args: string[]) => execFileSync(openssl, args, { cwd: root, stdio: 'ignore' });
  run('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'ca.key', '-out', 'ca.pem', '-days', '1',
    '-subj', '/CN=Synthetic CA', '-addext', 'basicConstraints=critical,CA:TRUE');
  run('req', '-new', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'server.key', '-out', 'server.csr',
    '-subj', '/CN=synthetic-marketplace');
  writeFileSync(join(root, 'server.ext'), 'subjectAltName=IP:127.0.0.1\nextendedKeyUsage=serverAuth\n');
  run('x509', '-req', '-in', 'server.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-out', 'server.pem',
    '-days', '1', '-extfile', 'server.ext');
  return { ca: readFileSync(join(root, 'ca.pem'), 'utf8'), key: readFileSync(join(root, 'server.key')),
    cert: readFileSync(join(root, 'server.pem'), 'utf8') };
}

async function listen(tls: ReturnType<typeof certificate>, handle: RequestListener) {
  const server = createServer(tls, handle);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, origin: 'https://127.0.0.1:' + (server.address() as AddressInfo).port,
    pin: certificateFingerprint(new X509Certificate(tls.cert).fingerprint256),
    close: () => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())) };
}

test('verifies system-style CA trust, checks a same-origin leaf pin, and never follows redirects', async (t) => {
  const root = dataDirectory();
  const tls = signedCertificate(root);
  const publicRequests: string[] = [];
  const other = await listen(tls, (req, res) => { publicRequests.push(req.url!); res.end('{}'); });
  t.after(other.close);
  const endpoint = await listen(tls, (req, res) => {
    if (req.url === '/') res.writeHead(302, { Location: other.origin }).end();
    else res.end(JSON.stringify({ ok: true }));
  });
  t.after(endpoint.close);
  const transport = new ShareTransport(tls.ca);
  assert.deepEqual(await transport.json(endpoint, portalRoutes.health), { ok: true });
  assert.equal((await transport.request(endpoint, portalRoutes.landing)).status, 302);
  assert.deepEqual(publicRequests, []);
  await assert.rejects(() => new ShareTransport().json({ origin: endpoint.origin }, portalRoutes.health), { detail: { code: 'share-certificate-untrusted', text: '無法驗證市集憑證。請檢查主機名稱、有效期限及指紋。' } });
  const hostnameMismatch = { origin: endpoint.origin.replace('127.0.0.1', 'localhost'), fingerprint: endpoint.pin };
  await assert.rejects(() => transport.json(hostnameMismatch, portalRoutes.health),
    (error: { detail?: { code?: string } }) => error.detail?.code === 'share-certificate-untrusted');
  for (const url of ['http://localhost', 'https://user@localhost', 'https://localhost/path', 'https://localhost/?q=1', 'https://localhost#x']) {
    assert.throws(() => endpointOrigin(url));
  }
});

test('pairs the owner, pins both listeners, stores only protected login data, enrolls, and signs out offline', async (t) => {
  const root = dataDirectory();
  const web = join(root, 'web');
  mkdirSync(web);
  const password = privateValue();
  const browserLogin = 'login-browser:' + privateValue();
  const agentLogin = 'login-agent:' + privateValue();
  const manualLogin = 'login-manual:' + privateValue();
  const bridgeToken = { token_id: 'bridge-token', secret: privateValue() };
  let session = 'session-stub:' + privateValue();
  const secrets = [password, browserLogin, agentLogin, manualLogin, bridgeToken.secret, session];
  const revoked: unknown[] = [];
  let bridgeID: unknown;
  let passwordPosts = 0;
  let exchanges = 0;
  let probes = 0;
  let testFault = false;
  const asset = { namespace: 'synthetic', name: 'sample', version: '1.2.0' };
  const sha256 = 'a'.repeat(64);
  const item = (version: string) => ({
    kind: 'skill', description: 'Synthetic search term', metadata: {
      identity: { ...asset, version }, owner: { type: 'team', id: 'synthetic-team' },
      visibility: 'team', lifecycle: 'published', categories: ['calibration'],
      technical_policy: { required_permissions: ['read-samples'] },
      package: { artifact_ref: 'opaque-ref', sha256 },
    },
  });
  const handle = (listener: 'portal' | 'bridge'): RequestListener => async (req, res) => {
    try {
      const reply = (status: number, data: object) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
      const path = req.url;
      if (req.method === 'GET') {
        assert.equal(req.headers.authorization, undefined);
        return reply(path === (listener === 'portal' ? portalRoutes.health : bridgeRoutes.health) ? 200 : 404, { ok: true });
      }
      assert.equal(req.method, 'POST');
      const chunks: Buffer[] = [];
      for await (const chunk of req as AsyncIterable<Buffer>) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (listener === 'bridge') {
        assert.equal(path, bridgeRoutes.probe);
        assert.equal(req.headers.authorization === 'Bearer ' + bridgeToken.token_id + ':' + bridgeToken.secret, true);
        assert.deepEqual(body, {});
        probes++;
        return reply(200, { identity: { actor, bridge_id: bridgeID, expires_at: future() }, platform_time: future() });
      }
      if (path === portalRoutes.password) {
        passwordPosts++;
        assert.equal(req.headers.authorization, undefined);
        if (body.account !== actor || body.password !== password) return reply(401, { code: 'test-rejected', detail: password });
        return reply(200, { session, login: browserLogin, expires_at: future() });
      }
      if (path === portalRoutes.session) {
        assert.deepEqual(body, {});
        if (req.headers.authorization !== 'Login ' + agentLogin && req.headers.authorization !== 'Login ' + manualLogin) return reply(401, {});
        exchanges++;
        return reply(200, { session, expires_at: future() });
      }
      if (req.headers.authorization !== 'Bearer ' + session) return reply(401, {});
      if (path === portalRoutes.me) return reply(200, { actor, role: 'member', groups: [], session_expires_at: future(), unexpected: session });
      if (path === portalRoutes.issue) return reply(200, { login: agentLogin, login_id: 'login-agent', expires_at: future() });
      if (path === portalRoutes.revokeLogin) {
        revoked.push(body.login_id);
        return reply(200, { login_id: body.login_id, status: 'revoked' });
      }
      if (path === portalRoutes.enroll) {
        assert.equal(body.device.device_kind, 'company_workstation');
        assert.equal(body.device.registered_by, actor);
        assert.equal(body.advertisement.bridge_id, body.device.bridge_id);
        assert.deepEqual(body.advertisement.capabilities, []);
        assert.deepEqual(body.advertisement.installed_tasks, []);
        assert.deepEqual(body.advertisement.local_resources, []);
        bridgeID = body.device.bridge_id;
        return reply(200, { bridge_id: bridgeID, ...bridgeToken, expires_at: future() });
      }
      if (path === portalRoutes.catalog) {
        assert.deepEqual(body, { bridge_id: bridgeID });
        return reply(200, { bridge_id: bridgeID, entries: ['1.2.0', '1.10.0', '1.10.0-rc.1'].map((version) =>
          ({ package: item(version), selected: version === '1.2.0' })) });
      }
      if (path === portalRoutes.manifest) {
        assert.deepEqual(body, { asset });
        return reply(200, { package: item(asset.version), owner: { id: 'synthetic-publisher' }, visibility: 'private',
          artifact_sha256: sha256, artifact_size: 123, versions: ['1.2.0', '1.10.0'], manifest: { deliberatelyOmitted: session } });
      }
      return reply(404, {});
    } catch {
      testFault = true;
      res.destroy();
    }
  };
  const initialTLS = certificate(root, 'portal-tls');
  const portal = await listen(initialTLS, handle('portal'));
  const bridge = await listen(certificate(root, 'bridge-tls'), handle('bridge'));
  const runtime = { root, version: '2.3.2', alias: 'synthetic-share', aliases: ['synthetic-share'], builtInAliases: ['synthetic-share'],
    aliasHealth: () => [], redact: (value: string) => value, endpoint: { request: async () => new Response(null, { status: 503 }) } } as unknown as Runtime;
  let app = await startAdapter(web, runtime, () => {});
  t.after(() => app.close());
  let portalClosed = false;
  t.after(() => portalClosed ? undefined : portal.close());
  t.after(bridge.close);
  let api = await webAPI(app.pairURL());
  const clean = async (response: Promise<Response>, status = 200) => {
    const result = await response;
    const text = await result.text();
    assert.equal(secrets.some((value) => text.includes(value)), false, 'OEP response must omit marketplace secrets');
    assert.equal(result.status, status, text);
    return JSON.parse(text);
  };
  const post = (action: string, data: object = {}, status = 200) => clean(api.post(base + '/' + action, data), status);
  const signIn = () => ({ mode: 'password', account: actor, password });
  assert.equal((await fetch(api.origin + base)).status, 401);
  assert.equal((await post('configure', { portal: portal.origin, bridge: bridge.origin })).portal.health, 'unchecked');
  assert.equal((await post('sign-in', signIn(), 502)).errorDetail.code, 'share-certificate-untrusted');
  assert.equal(passwordPosts, 0);
  for (const [name, endpoint, other] of [['portal', portal, bridge], ['bridge', bridge, portal]] as const) {
    const { origin, fingerprint } = await post('certificate', { endpoint: name });
    assert.equal(fingerprint, endpoint.pin);
    assert.equal(origin, endpoint.origin);
    assert.equal((await post('trust', { endpoint: name, origin, fingerprint: other.pin }, 502)).errorDetail.code, 'share-certificate-changed');
    await post('trust', { endpoint: name, origin, fingerprint });
  }
  assert.equal((await post('check')).bridge.health, 'online');
  assert.equal((await post('sign-in', { ...signIn(), password: 'bad' }, 401)).errorDetail.code, 'share-sign-in-required');
  assert.equal((await post('sign-in', signIn())).member.actor, actor);
  assert.deepEqual(revoked, ['login-browser']);
  assert.equal((await post('enroll', {}, 400)).errorDetail.code, 'share-invalid-input');
  const enrolled = await post('enroll', { confirmed: true });
  assert.equal(enrolled.device.id, bridgeID);
  assert.equal(probes, 1);
  const catalog = await post('catalog');
  assert.equal(catalog.fresh, true);
  assert.deepEqual(catalog.items.map(({ asset }: { asset: { version: string } }) => asset.version), ['1.10.0', '1.10.0-rc.1', '1.2.0']);
  assert.equal(catalog.items[2].selected, true);
  assert.equal(Object.hasOwn(catalog.items[0], 'artifact'), false);
  const detail = await post('detail', { asset });
  assert.equal(detail.publisher, 'synthetic-publisher');
  assert.equal(detail.visibility, 'private');
  assert.deepEqual(detail.permissions, ['read-samples']);
  assert.deepEqual(detail.categories, ['calibration']);
  assert.deepEqual(detail.versions, ['1.10.0', '1.2.0']);
  assert.equal(Object.hasOwn(detail, 'manifest'), false);

  const saved = join(web, 'share-platform');
  const protectedDir = join(saved, 'credentials');
  const protectedFiles = readdirSync(protectedDir);
  assert.equal(protectedFiles.length, 2);
  for (const name of [join(web, 'web.sqlite'), join(saved, 'settings.json'), join(saved, 'catalog.json'),
    ...protectedFiles.map((name) => join(protectedDir, name))]) {
    const bytes = readFileSync(name);
    assert.equal(secrets.some((value) => bytes.includes(value)), false, 'OEP files must omit plaintext marketplace secrets');
  }

  await app.close();
  app = await startAdapter(web, runtime, () => {});
  api = await webAPI(app.pairURL());
  session = 'session-renewed:' + privateValue();
  secrets.push(session);
  assert.equal((await post('check')).member.actor, actor);
  assert.equal(exchanges, 1);
  portal.server.setSecureContext(certificate(root, 'rotated-tls'));
  assert.equal((await post('check')).portal.health, 'share-certificate-changed');
  assert.equal((await post('catalog', {}, 502)).errorDetail.code, 'share-certificate-changed');
  const cached = await clean(api.get(base + '/catalog'));
  assert.equal(cached.fresh, false);
  assert.deepEqual(cached.items, catalog.items);
  assert.equal(exchanges, 1);
  portal.server.setSecureContext(initialTLS);
  assert.equal((await post('sign-out')).revocationConfirmed, true);
  assert.deepEqual(revoked, ['login-browser', 'login-agent']);
  assert.deepEqual(readdirSync(protectedDir), []);
  assert.deepEqual((await clean(api.get(base + '/catalog'))).items, []);
  assert.equal((await post('sign-in', { mode: 'code', code: manualLogin })).member.actor, actor);

  await portal.close();
  portalClosed = true;
  assert.equal((await post('check')).portal.health, 'share-offline');
  assert.equal((await post('sign-out')).revocationConfirmed, false);
  assert.equal((await clean(api.get(base))).member, undefined);
  assert.deepEqual(readdirSync(protectedDir), []);
  assert.equal(testFault, false);
});
