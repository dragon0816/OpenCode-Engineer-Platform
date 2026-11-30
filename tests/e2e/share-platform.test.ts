import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID, X509Certificate } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import type { RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { gzipSync, gunzipSync } from 'node:zlib';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { ShareTransport, certificateFingerprint, endpointOrigin, portalRoutes, bridgeRoutes } from '../../apps/adapter/src/share-platform/transport.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { KnowledgeStore } from '../../packages/knowledge/src/store.ts';
import { KnowledgeAsk } from '../../packages/knowledge/src/ask.ts';
import { canonical, sha256 as digest } from '../../packages/knowledge/src/snapshot.ts';
import { portableFixture } from '../fixtures/knowledge/portable.ts';
import { syntheticMcpCertificate } from '../fixtures/mcp/tls.ts';
import { chromium } from './chromium.ts';
import { inLocales, selectLocale } from './gui-locales.ts';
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

test('keeps connection drafts on error and confirms a shared certificate once in Chromium', { timeout: 90_000 }, async (t) => {
  const root = dataDirectory();
  const web = join(root, 'web');
  mkdirSync(web);
  const tls = certificate(root, 'setup-tls');
  const rotated = certificate(root, 'setup-rotated-tls');
  const session = 'setup-session:' + privateValue();
  const portal = await listen(tls, (req, res) => {
    if (req.url === portalRoutes.health) res.end(JSON.stringify({ ok: true }));
    else if (req.url === portalRoutes.session) res.end(JSON.stringify({ session, expires_at: future() }));
    else if (req.url === portalRoutes.me) res.end(JSON.stringify({ actor }));
    else res.writeHead(404).end();
  });
  t.after(portal.close);
  const bridge = await listen(tls, (req, res) => {
    if (req.url === bridgeRoutes.health) res.end(JSON.stringify({ ok: true }));
    else res.writeHead(404).end();
  });
  t.after(bridge.close);
  const runtime = { root, version: '2.3.2', alias: 'synthetic-share', aliases: ['synthetic-share'], builtInAliases: ['synthetic-share'],
    aliasHealth: () => [], redact: (value: string) => value,
    endpoint: { request: async () => new Response(null, { status: 503 }) } } as unknown as Runtime;
  const app = await startAdapter(web, runtime, () => {});
  t.after(() => app.close());
  const api = await webAPI(app.pairURL());
  const settings = async () => (await api.get(base)).json();
  const page = await chromium(join(root, 'setup-browser'));
  t.after(page.close);
  const input = (name: string) => 'document.querySelector("#share-settings input[name=' + name + ']")';
  const set = (name: string, value: string) => page.evaluate(`{
    const field = ${input(name)};
    field.value = ${JSON.stringify(value)};
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }`);
  const click = (selector: string) => page.evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const readyText = (selector: string, value: string) => page.ready(`document.querySelector(${JSON.stringify(selector)})
    ?.checkVisibility() && document.querySelector(${JSON.stringify(selector)}).textContent.includes(${JSON.stringify(value)})`);
  const check = '#share-check';
  const save = '#share-settings button[type=submit]';
  const draft = () => page.evaluate(`[${input('host')}.value, ${input('portal')}.value, ${input('bridge')}.value]`);
  const assertFieldError = async (name: string, text: string, values: string[]) => {
    await readyText('#share-' + name + '-error', text);
    assert.equal(await page.evaluate(`${input(name)}.getAttribute('aria-invalid')`), 'true');
    assert.deepEqual(await draft(), values);
  };

  // Pre-existing installations already store separate URL fields.
  const legacyBridge = bridge.origin.replace('127.0.0.1', 'localhost');
  assert.equal((await api.post(base + '/configure', { portal: portal.origin, bridge: legacyBridge })).status, 200);
  await page.command('Page.navigate', { url: app.pairURL() });
  await page.ready('document.querySelector("#connection")?.textContent === "已連線"');
  await click('#open-capabilities');
  await click('#capability-share');
  await page.ready(`${input('portal')}.value === ${JSON.stringify(portal.origin)}`);
  assert.deepEqual(await draft(), ['', portal.origin, legacyBridge]);
  assert.equal(await page.evaluate('document.querySelector("#share-advanced").open'), false);

  await set('host', '127.0.0.1');
  assert.deepEqual(await draft(), ['127.0.0.1', 'https://127.0.0.1:8776', 'https://127.0.0.1:8775']);
  await click('#share-advanced > summary');
  await set('portal', '');
  await set('bridge', bridge.origin);
  await click(save);
  await assertFieldError('portal', '請先設定會員入口網址。', ['127.0.0.1', '', bridge.origin]);

  await selectLocale(page, 'en');
  await set('portal', portal.origin);
  const invalidBridge = bridge.origin + '/unexpected-path';
  await set('bridge', invalidBridge);
  await click(check);
  await assertFieldError('bridge', 'Enter an HTTPS origin with only a host and optional port.', ['127.0.0.1', portal.origin, invalidBridge]);
  await set('host', 'https://127.0.0.1');
  await click(save);
  await assertFieldError('host', 'Enter a hostname or IP address without a URL or port.', ['https://127.0.0.1', portal.origin, invalidBridge]);
  await set('host', '127.0.0.1');
  await set('portal', portal.origin);
  await set('bridge', bridge.origin);
  await click(check);
  await readyText('#share-trust-options', 'Trust this certificate (both connections)');
  assert.equal((await settings()).bridge.origin, legacyBridge, 'Checking edited URLs does not save them');
  assert.deepEqual(await page.evaluate('[...document.querySelectorAll(".share-fingerprint code")].map((node) => node.textContent)'),
    [portal.pin, bridge.pin]);
  assert.equal(await page.evaluate('document.querySelectorAll("#share-trust-options button").length'), 1);

  const openTrust = async () => {
    await click('#share-trust-options button');
    assert.equal(await page.evaluate('document.querySelector("#share-detail").matches(":modal")'), true);
    assert.equal(await page.evaluate('document.querySelector("#share-trust input")'), null);
    assert.deepEqual(await page.evaluate('[...document.querySelectorAll("#share-certificate-info strong")].map(node => node.textContent)'),
      [portal.pin.slice(0, 4).toUpperCase(), portal.pin.slice(-4).toUpperCase()]);
    await readyText('#share-certificate-info', 'Expires');
  };
  await openTrust();
  bridge.server.setSecureContext(rotated);
  await click('#share-trust-submit');
  await readyText('#share-trust-error', 'The marketplace certificate fingerprint changed.');
  assert.equal((await settings()).portal.fingerprint, undefined, 'Both endpoints must pass before either is pinned');
  assert.equal((await settings()).bridge.origin, legacyBridge);
  assert.deepEqual(await draft(), ['127.0.0.1', portal.origin, bridge.origin]);
  await click('#share-trust-cancel');
  await click(check);
  await readyText('#share-trust-options', 'Trust this certificate (sync)');
  assert.deepEqual(await page.evaluate('[...document.querySelectorAll("#share-trust-options button")].map((node) => node.textContent)'),
    ['Trust this certificate (member portal)', 'Trust this certificate (sync)']);
  bridge.server.setSecureContext(tls);
  await click(check);
  await readyText('#share-trust-options', 'Trust this certificate (both connections)');
  await openTrust();
  await click('#share-trust-submit');
  await readyText('#share-saved', 'Saved');
  await readyText('#share-status', 'Sync (Bridge): Connected');
  await readyText('#share-status', 'Member portal: Connected');
  assert.equal((await settings()).portal.fingerprint, portal.pin);
  assert.equal((await settings()).bridge.fingerprint, bridge.pin);
  assert.equal(await page.evaluate('document.querySelectorAll("#share-trust-options button").length'), 0);

  const capture = process.env.OEP_SHARE_SETUP_CAPTURE;
  if (capture) {
    mkdirSync(capture, { recursive: true });
    await page.command('Emulation.setDeviceMetricsOverride', { width: 1280, height: 950, deviceScaleFactor: 1, mobile: false });
    await inLocales(page, async (locale) => {
      const { data } = await page.command<{ data: string }>('Page.captureScreenshot', { format: 'png' });
      writeFileSync(join(capture, 'connection-' + locale + '.png'), Buffer.from(data, 'base64'));
    });
  }

  await click(save);
  await readyText('#share-saved', 'Saved');
  assert.deepEqual(await draft(), ['127.0.0.1', portal.origin, bridge.origin]);
  await page.evaluate('window.__beforeReload = true; location.reload()');
  await page.ready('!window.__beforeReload && document.querySelector("#connection")?.textContent === "Connected"');
  await click('#open-capabilities');
  await click('#capability-share');
  await page.ready(`${input('host')}.value === "127.0.0.1"`);
  assert.deepEqual(await draft(), ['127.0.0.1', portal.origin, bridge.origin]);

  const code = 'synthetic-login:' + privateValue();
  assert.equal((await api.post(base + '/sign-in', { mode: 'code', code })).status, 200);
  await click('#share-navigation [role=tab][aria-controls=share-connection-pane]');
  await page.ready('document.querySelector("#share-sign-out").checkVisibility()');
  const changedPortal = portal.origin.replace('127.0.0.1', 'localhost');
  await set('portal', changedPortal);
  await click(save);
  await assertFieldError('portal', 'Sign out of the marketplace before changing the member portal URL.',
    ['127.0.0.1', changedPortal, bridge.origin]);
  await selectLocale(page, 'zh-TW');
  await click(check);
  await assertFieldError('portal', '請先登出市集，再變更會員入口網址。', ['127.0.0.1', changedPortal, bridge.origin]);
  assert.equal((await settings()).portal.origin, portal.origin);
});

test('reports both sign-in methods inline and keeps credentials available for retry in Chromium', { timeout: 90_000 }, async (t) => {
  const root = dataDirectory();
  const web = join(root, 'web');
  mkdirSync(web);
  const password = privateValue();
  const code = 'synthetic-login:' + privateValue();
  const session = 'synthetic-session:' + privateValue();
  const login = (id: string) => ({ login_id: id, login: id + ':' + privateValue(), expires_at: future() });
  const busyCheck = Promise.withResolvers<void>();
  const pendingSignIn = Promise.withResolvers<void>();
  let holdCheck = false;
  let holdSignIn = false;
  let attempts = 0;
  let refuseEnrollment = true;
  let bridgeID: string;
  const bridgeToken = login('synthetic-bridge');
  let refusal: { status: number; code: string } | undefined;
  const portal = await listen(certificate(root, 'sign-in-tls'), async (req, res) => {
    const reply = (status: number, data: object) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
    if (req.url === bridgeRoutes.health) return reply(200, { ok: true });
    if (req.url === portalRoutes.health) {
      if (holdCheck) await busyCheck.promise;
      return reply(200, { ok: true });
    }
    if (req.url === portalRoutes.password || req.url === portalRoutes.session) {
      attempts++;
      if (refusal) return reply(refusal.status, { code: refusal.code });
      if (req.url === portalRoutes.session) {
        return req.headers.authorization === 'Login ' + code ? reply(200, { session, expires_at: future() })
          : reply(401, { code: 'authentication_failed' });
      }
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (body.account !== actor || body.password !== password) return reply(401, { code: 'authentication_failed' });
      if (holdSignIn) await pendingSignIn.promise;
      return reply(200, { session, ...login('synthetic-browser') });
    }
    if (req.url === portalRoutes.me) return reply(200, { actor });
    if (req.url === portalRoutes.issue) return reply(200, login('synthetic-agent'));
    if (req.url === portalRoutes.revokeLogin) return reply(200, {});
    if (req.url === portalRoutes.enroll) {
      if (refuseEnrollment) return reply(423, { code: 'bridge_locked' });
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      bridgeID = JSON.parse(Buffer.concat(chunks).toString('utf8')).device.bridge_id;
      return reply(200, { bridge_id: bridgeID, token_id: bridgeToken.login_id, secret: bridgeToken.login.split(':')[1], expires_at: future() });
    }
    if (req.url === bridgeRoutes.probe) return reply(200, { identity: { actor, bridge_id: bridgeID, expires_at: future() } });
    if (req.url === portalRoutes.catalog) return reply(200, { bridge_id: bridgeID, entries: [] });
    return reply(404, {});
  });
  let portalClosed = false;
  t.after(async () => {
    busyCheck.resolve();
    pendingSignIn.resolve();
    if (!portalClosed) await portal.close();
  });
  const runtime = { root, version: '2.3.2', alias: 'synthetic-share', aliases: ['synthetic-share'], builtInAliases: ['synthetic-share'],
    aliasHealth: () => [], redact: (value: string) => value,
    endpoint: { request: async () => new Response(null, { status: 503 }) } } as unknown as Runtime;
  const app = await startAdapter(web, runtime, () => {});
  t.after(() => app.close());
  const api = await webAPI(app.pairURL());
  assert.equal((await api.post(base + '/configure', { portal: portal.origin, bridge: '' })).status, 200);
  const page = await chromium(join(root, 'sign-in-browser'));
  t.after(page.close);
  await page.command('Page.navigate', { url: app.pairURL() });
  await page.ready('document.querySelector("#connection")?.textContent === "已連線"');

  const el = (selector: string) => 'document.querySelector(' + JSON.stringify(selector) + ')';
  const click = (selector: string) => page.evaluate(el(selector) + '.click()');
  const readyText = (selector: string, text: string) => page.ready(
    `${el(selector)}?.checkVisibility() && ${el(selector)}.textContent.includes(${JSON.stringify(text)})`);
  const input = (name: string) => el('#share-connection-pane input[name=' + name + ']');
  const set = (name: string, value: string) => page.evaluate(`{
    const field = ${input(name)};
    field.value = ${JSON.stringify(value)};
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }`);
  const value = (name: string) => page.evaluate<string>(input(name) + '.value');
  const submit = (mode: string) => '#share-' + mode + ' button[type=submit]';
  const status = (mode: string) => '#share-' + mode + '-status';
  const disabled = (mode: string) => el(submit(mode)) + '.disabled';
  const capture = async (state: string, selector: string, labels: { 'zh-TW': string; en: string }) => {
    await inLocales(page, async (locale) => {
      await readyText(selector, labels[locale]);
      const directory = process.env.OEP_SHARE_SIGN_IN_CAPTURE;
      if (directory) {
        mkdirSync(directory, { recursive: true });
        await page.command('Emulation.setDeviceMetricsOverride', { width: 1280, height: 950, deviceScaleFactor: 1, mobile: false });
        await page.evaluate(el(selector) + '.scrollIntoView({ block: "nearest" })');
        const { data } = await page.command<{ data: string }>('Page.captureScreenshot', { format: 'png' });
        writeFileSync(join(directory, state + '-' + locale + '.png'), Buffer.from(data, 'base64'));
      }
    });
  };
  const showConnection = async () => {
    await click('#share-navigation [role=tab][aria-controls=share-connection-pane]');
    await page.ready('!' + disabled('password'));
  };
  const signOut = async () => {
    await page.evaluate('window.confirm = () => true');
    await click('#share-sign-out');
    await page.ready(el('#share-password') + '.checkVisibility() && !' + disabled('password'));
    assert.equal(await page.evaluate(el('#share-signed-in') + '.textContent'), '');
  };

  await click('#open-capabilities');
  await click('#capability-share');
  await page.ready(el('#share-password') + '.checkVisibility() && !' + disabled('password'));
  await click('#share-code-option > summary');
  await set('account', actor);
  await set('password', password);
  await set('code', code);
  for (const mode of ['password', 'code']) {
    await click(submit(mode));
    await readyText(status(mode), '會員入口憑證未受信任。請到「檢查連線」');
    assert.equal(await value(mode), mode === 'password' ? password : code);
  }
  assert.equal(await value('account'), actor);
  assert.equal(attempts, 0, 'Untrusted TLS never receives a credential');
  assert.equal((await api.post(base + '/trust', { endpoint: 'portal', origin: portal.origin, fingerprint: portal.pin })).status, 200);
  await showConnection();

  holdCheck = true;
  await click('#share-check');
  await page.ready(disabled('password') + ' && ' + disabled('code'));
  for (const mode of ['password', 'code']) {
    await click(submit(mode));
    await page.evaluate(el('#share-' + mode) + '.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))');
    await readyText(status(mode), '市集操作正在進行');
    assert.equal(await value(mode), mode === 'password' ? password : code);
  }
  assert.equal(await value('account'), actor);
  assert.equal(attempts, 0);
  busyCheck.resolve();
  await page.ready('!' + disabled('password') + ' && !' + disabled('code'));
  holdCheck = false;
  await showConnection();

  await click('#share-code-option > summary');
  await set('password', 'wrong password');
  await click(submit('password'));
  await capture('error', status('password'), {
    'zh-TW': '帳號或密碼不正確。', en: 'The account or password is incorrect.',
  });
  assert.equal(await value('account'), actor);
  assert.equal(await value('password'), '');
  assert.equal(await page.evaluate(el('#share-sign-out') + '.checkVisibility()'), false);
  await click('#share-code-option > summary');

  const refusals = [
    { mode: 'password', status: 403, code: 'actor_disabled', text: '此市集帳號已停用或鎖定', clear: true },
    { mode: 'password', status: 409, code: 'password_not_set', text: '此帳號尚未設定密碼', clear: true },
    { mode: 'password', status: 401, code: 'invitation_expired', text: '邀請已過期', clear: true },
    { mode: 'password', status: 500, code: 'internal_error', text: '會員入口暫時無法完成登入', clear: false },
    { mode: 'code', status: 401, code: 'session_expired', text: '個人 Agent 登入碼已過期', clear: true },
  ];
  for (const test of refusals) {
    refusal = test;
    const credential = test.mode === 'password' ? password : code;
    await set(test.mode, credential);
    await click(submit(test.mode));
    await readyText(status(test.mode), test.text);
    assert.equal(await value(test.mode), test.clear ? '' : credential);
    assert.equal(await value('account'), actor);
  }
  refusal = undefined;

  holdSignIn = true;
  await set('password', password);
  await click(submit('password'));
  await readyText(status('password'), '登入中…');
  await selectLocale(page, 'en');
  await readyText(status('password'), 'Signing in…');
  assert.equal(await value('account'), actor);
  assert.equal(await value('password'), password);
  assert.equal(await page.evaluate(disabled('password') + ' && ' + disabled('code')), true);
  pendingSignIn.resolve();
  await capture('success', '#share-signed-in', { 'zh-TW': '已登入：' + actor, en: 'Signed in as ' + actor });
  assert.equal(await value('account'), actor);
  assert.equal(await value('password'), '');
  await readyText('#share-connection-summary', 'Signed in ✓');
  await readyText('#share-enrollment-status', 'Set the Bridge API URL to link this device.');
  await readyText('#share-sign-out', 'Sign out');
  await click('#share-check');
  await page.ready('!' + disabled('password'));
  await readyText('#share-signed-in', 'Signed in as ' + actor);
  await readyText('#share-connection-summary', 'Signed in ✓');
  await signOut();

  await set('code', 'synthetic-login:incorrect');
  await click(submit('code'));
  await readyText(status('code'), 'The Personal Agent code is invalid.');
  assert.equal(await value('code'), '');
  assert.equal((await api.post(base + '/configure', { portal: portal.origin, bridge: portal.origin })).status, 200);
  assert.equal((await api.post(base + '/trust', { endpoint: 'bridge', origin: portal.origin, fingerprint: portal.pin })).status, 200);
  await set('code', code);
  await click(submit('code'));
  await readyText('#share-signed-in', 'Signed in as ' + actor);
  assert.equal(await value('code'), '');
  assert.equal(await value('account'), actor);
  await capture('enrollment-error', '#share-enrollment-status', {
    'zh-TW': '此裝置已停用或鎖定。', en: 'This device is disabled or locked.',
  });
  const signInAttempts = attempts;
  refuseEnrollment = false;
  await click('#share-enrollment-retry');
  await readyText('#share-connection-summary', 'Certificate ✓ · Signed in ✓ · Device linked ✓');
  assert.equal(attempts, signInAttempts, 'Retry links the device using the active member session');
  assert.equal(await page.evaluate(el('#share-enrollment-retry') + '.checkVisibility()'), false);
  await signOut();

  await portal.close();
  portalClosed = true;
  await set('password', password);
  await set('code', code);
  for (const mode of ['password', 'code']) {
    await click(submit(mode));
    await readyText(status(mode), 'OEP couldn’t reach the Member Portal.');
    assert.equal(await value(mode), mode === 'password' ? password : code);
  }
  assert.equal(await value('account'), actor);

  // A second window can remove the saved portal while this form is open.
  assert.equal((await api.post(base + '/configure', { portal: '', bridge: '' })).status, 200);
  await click(submit('password'));
  await readyText(status('password'), 'Configure the Member Portal URL first.');
  assert.equal(await value('account'), actor);
  assert.equal(await value('password'), password);
});

test('uses the synthetic Marketplace for installation, publishing and credential lifecycle', async (t) => {
  const root = dataDirectory();
  const web = join(root, 'web');
  mkdirSync(web);
  const cleanup: (() => void | Promise<void>)[] = [];
  t.after(async () => {
    const failures: unknown[] = [];
    for (const close of cleanup.reverse()) {
      try { await close(); }
      catch (error) { failures.push(error); }
    }
    if (failures.length) throw new AggregateError(failures, 'Share Platform fixture teardown failed');
  });
  const password = privateValue();
  const browserLogin = 'login-browser:' + privateValue();
  const agentLogin = 'login-agent:' + privateValue();
  const manualLogin = 'login-manual:' + privateValue();
  let bridgeToken = { token_id: 'bridge-token', secret: privateValue() };
  let session = 'session-stub:' + privateValue();
  const secrets = [password, browserLogin, agentLogin, manualLogin, bridgeToken.secret, session];
  const revoked: unknown[] = [];
  let bridgeID: unknown;
  let passwordPosts = 0;
  let exchanges = 0;
  let probes = 0;
  let tokenExpired = false;
  let enrollments = 0;
  let enrollmentRefusal: { status: number; code: string } | undefined;
  let testFault = false;
  const asset = { namespace: 'synthetic', name: 'sample', version: '1.2.0' };
  let detailRequest: unknown;
  const sha256 = 'a'.repeat(64);
  const item = (version: string) => ({
    kind: 'skill', display_name: 'Synthetic Calibration', description: 'Synthetic search term', metadata: {
      identity: { ...asset, version }, owner: { type: 'team', id: 'synthetic-team' },
      visibility: 'team', lifecycle: 'published', categories: ['calibration'],
      technical_policy: { required_permissions: ['read-samples'] },
      package: { artifact_ref: 'opaque-ref', sha256 },
    },
  });
  const packages = new Map<string, { wire: { kind: string }; bytes: Buffer }>();
  const selections = new Map<string, { asset: object; kind: string }>();
  let replacePosts = 0;
  let syncPosts = 0;
  let submitPosts = 0;
  let datasetPosts = 0;
  let datasetDownloads = 0;
  const datasetArtifacts = new Map<string, { wire: { kind: string }; bytes: Buffer }>();
  let dropSubmission = false;
  let syncFault: 'hash' | 'actor' | undefined;
  const reviews: { submission_id: string; status: string; [key: string]: unknown }[] = [];
  const pack = (name: string, version: string, kind: string, data: object) => {
    const identity = { namespace: 'synthetic', name, version };
    const metadata = { identity, owner: { type: 'team', id: 'synthetic-team' }, visibility: 'team', lifecycle: 'published' };
    const bytes = Buffer.from(JSON.stringify({ ...data, metadata }));
    const packageInfo = { artifact_ref: 'package-' + name + '-' + version, sha256: createHash('sha256').update(bytes).digest('hex') };
    const wire = { kind, metadata: { ...metadata, package: packageInfo }, description: 'Synthetic ' + name };
    const result = { identity, packageInfo, bytes, kind, wire };
    packages.set(packageInfo.artifact_ref, result);
    return result;
  };
  const v1 = pack('instructions', '1.0.0', 'skill', { alias: 'instructions', instructions: 'Use the synthetic example.' });
  const v2 = pack('instructions', '1.10.0', 'skill', { alias: 'instructions', instructions: 'Use the revised example.' });
  const wf = pack('workflow-sample', '1.0.0', 'workflow', { kind: 'workflow', description: 'Sample workflow',
    steps: [{ namespace: 'synthetic', name: 'preview', version: '1.0.0' }], parameters: [] });
  const agent = pack('unsupported-agent', '1.0.0', 'agent', {});
  const wikiPackage = (version: string, corrupt: boolean) => {
    const identity = { namespace: 'synthetic', name: 'portable-wiki', version };
    const metadata = { identity, owner: { type: 'team', id: 'synthetic-team' }, visibility: 'team', lifecycle: 'published',
      business_approval: { status: 'approved', reviewer: 'synthetic-reviewer', evidence: 'review-20260101' } };
    const files = new Map(Object.entries({ 'index.md': '# Index\n', 'log.md': '# Log\n', 'decisions.md': 'Reviewed.\n',
      'raw/source.md': 'Synthetic pressure tolerance is 2 pascals.\n',
      'wiki/guide.md': 'Synthetic pressure tolerance is 2 pascals. See [[source]].\n' }));
    const hash = (text: string) => createHash('sha256').update(text).digest('hex');
    const contentDigest = [...files.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([name, content]) => name + '\u0000' + content + '\u0000').join('');
    const bytes = Buffer.from(JSON.stringify({ schema_version: '1', identity,
      manifest: { metadata, kind: 'knowledge', vault_ref: 'package://vault', domain: 'synthetic-wiki',
        raw_sha256: hash('raw/source.md\u0000' + files.get('raw/source.md') + '\u0000'),
        decisions_sha256: hash(files.get('decisions.md')!), content_sha256: hash(contentDigest) },
      files: [...files.entries()].map(([path, content]) => ({
        path, sha256: corrupt && path === 'wiki/guide.md' ? hash('different content') : hash(content),
        content: Buffer.from(content).toString('base64'),
      })) }));
    const packageInfo = { artifact_ref: 'package-' + identity.name + '-' + version,
      sha256: createHash('sha256').update(bytes).digest('hex') };
    const wire = { kind: 'knowledge', metadata: { ...metadata, package: packageInfo }, description: 'Synthetic portable wiki' };
    const result = { identity, packageInfo, bytes, kind: 'knowledge', wire };
    packages.set(packageInfo.artifact_ref, result);
    return result;
  };
  const wiki = wikiPackage('1.0.0', false);
  const invalidWiki = wikiPackage('2.0.0', true);
  const key = (target: typeof asset) => 'package-' + target.name + '-' + target.version;
  const selection = (value: { asset: object; kind: string }, status = 'active') =>
    ({ bridge_id: bridgeID, actor: syncFault === 'actor' ? 'another-member' : actor, ...value, status, decided_at: future() });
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
        assert.equal(req.headers.authorization === 'Bearer ' + bridgeToken.token_id + ':' + bridgeToken.secret, true);
        if (path === bridgeRoutes.sync) {
          syncPosts++;
          assert.ok(Array.isArray(body.installed));
          const installed = new Set(body.installed.map((target: typeof asset) => key(target)));
          const pending = [...selections.values()].filter(({ asset }) => !installed.has(key(asset as typeof v1.identity)));
          const selectedPackages = pending.map(({ asset }) => packages.get(key(asset as typeof v1.identity))!);
          return reply(200, { authorization: { bridge_id: bridgeID, issued_at: future(),
            selections: [...selections.values()].map((value) => selection(value)) },
          plan: { bridge_id: bridgeID, actor, packages: selectedPackages.map(({ wire }) => wire) },
          artifacts: pending.map(({ asset }, index) => ({ artifact_ref: key(asset as typeof v1.identity),
            content: (syncFault === 'hash' ? Buffer.from('changed bytes') : selectedPackages[index].bytes).toString('base64') })) });
        }
        assert.equal(path, bridgeRoutes.probe);
        assert.deepEqual(body, {});
        probes++;
        if (tokenExpired) return reply(401, { code: 'bridge_token_expired' });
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
      if (path === portalRoutes.me) return reply(200, { actor, role: 'member', groups: ['synthetic-team'], session_expires_at: future(), unexpected: session });
      if (path === portalRoutes.issue) return reply(200, { login: agentLogin, login_id: 'login-agent', expires_at: future() });
      if (path === portalRoutes.revokeLogin) {
        revoked.push(body.login_id);
        return reply(200, { login_id: body.login_id, status: 'revoked' });
      }
      if (path === portalRoutes.enroll) {
        enrollments++;
        assert.equal(body.device.device_kind, 'company_workstation');
        assert.equal(body.device.registered_by, actor);
        assert.equal(body.advertisement.bridge_id, body.device.bridge_id);
        assert.deepEqual(body.advertisement.capabilities, []);
        assert.deepEqual(body.advertisement.installed_tasks, []);
        assert.deepEqual(body.advertisement.local_resources, []);
        bridgeID = body.device.bridge_id;
        if (enrollmentRefusal) return reply(enrollmentRefusal.status, { code: enrollmentRefusal.code });
        tokenExpired = false;
        bridgeToken = { token_id: 'bridge-token', secret: privateValue() };
        secrets.push(bridgeToken.secret);
        return reply(200, { bridge_id: bridgeID, ...bridgeToken, expires_at: future() });
      }
      if (path === portalRoutes.catalog) {
        assert.deepEqual(body, { bridge_id: bridgeID });
        return reply(200, { bridge_id: bridgeID, entries: [
          ...['1.2.0', '1.10.0', '1.10.0-rc.1'].map((version) => ({ package: item(version), selected: version === '1.2.0' })),
          ...[v1, v2, wf, wiki, invalidWiki, agent].map(({ wire, identity }) =>
            ({ package: wire, selected: key(selections.get(identity.name)?.asset as typeof asset ?? asset) === key(identity) })),
          ...[...datasetArtifacts.entries()].map(([reference, content]) => ({ package: content.wire,
            selected: [...selections.values()].some(({ asset }) => key(asset as typeof v1.identity) === reference) })),
        ] });
      }
      if (path === portalRoutes.manifest) {
        detailRequest = body;
        const target = body.asset as typeof asset;
        const chosen = packages.get(key(target));
        assert.ok(chosen || target.namespace === asset.namespace && target.name === asset.name);
        return reply(200, { package: chosen?.wire ?? item(target.version), owner: { id: 'synthetic-publisher' }, visibility: 'private',
          artifact_sha256: chosen ? undefined : sha256, artifact_size: 123,
          versions: chosen ? [v1.identity.version, v2.identity.version] : ['1.2.0', '1.10.0'],
          changelog: 'Synthetic release notes', manifest: { deliberatelyOmitted: session } });
      }
      if (path === portalRoutes.select || path === portalRoutes.replace || path === portalRoutes.revokeAsset) {
        assert.equal(body.bridge_id, bridgeID);
        if (path === portalRoutes.revokeAsset) {
          const prior = selections.get(body.asset.name)!;
          assert.deepEqual(prior?.asset, body.asset);
          selections.delete(body.asset.name);
          return reply(200, { selection: selection(prior, 'revoked') });
        }
        const target = body.replacement ?? body.asset;
        const prior = selections.get(target.name);
        const selected = packages.get(key(target));
        assert.ok(selected);
        const chosen = { asset: target, kind: selected.wire.kind };
        if (path === portalRoutes.replace) {
          replacePosts++;
          assert.deepEqual(prior?.asset, body.current);
        } else assert.equal(prior, undefined);
        selections.set(target.name, chosen);
        return reply(200, { previous: prior && selection(prior, 'revoked'), selection: selection(chosen) });
      }
      if (path === portalRoutes.datasetStatus) {
        const { namespace, name } = body.names[0];
        assert.equal(namespace, 'synthetic');
        assert.match(name, /^oep-kb-[a-f0-9]{40}$/);
        const published = datasetArtifacts.has(key({ namespace, name, version: '1.0.0' }));
        return reply(200, { datasets: [{ namespace, name, entitled: published, latest_version: published ? '1.0.0' : null }] });
      }
      if (path === portalRoutes.datasetPublish) {
        datasetPosts++;
        assert.equal(body.readers, 'team');
        assert.equal(body.team, 'synthetic-team');
        assert.equal(body.base_version, null);
        assert.equal(body.namespace, 'synthetic');
        const { digest: claimed, publication, ...content } = JSON.parse(gunzipSync(Buffer.from(body.snapshot, 'base64')).toString());
        assert.equal(publication, null);
        assert.equal(content.format, 'aep-bi-dataset-snapshot/1');
        assert.equal(content.classification, 'INTERNAL');
        assert.equal(content.schema.source, 'installed');
        assert.equal(claimed, digest(canonical(content)));
        assert.equal(content.imports.length, 0);
        const identity = { namespace: body.namespace, name: body.name, version: '1.0.0' };
        const stamp = { ...identity, published_by: actor, published_at: new Date().toISOString(), base_version: null, note: body.note };
        const bytes = gzipSync(canonical({ ...content, digest: claimed, publication: stamp }));
        const sha256 = digest(bytes);
        const reference = key(identity);
        const metadata = { identity, lifecycle: 'published', visibility: 'team', owner: { type: 'team', id: 'synthetic-team' },
          package: { artifact_ref: reference, sha256 } };
        const submission = { submission_id: 'dataset-' + datasetPosts, submitter: actor, submitted_at: stamp.published_at,
          status: 'pending', identity, kind: 'bi_dataset', sha256 };
        reviews.push(submission);
        packages.set(reference, { wire: { kind: 'bi_dataset', metadata, description: body.note } as { kind: string }, bytes });
        return reply(200, { status: 'pending_review', asset: identity, sha256, digest: claimed, size: bytes.length,
          submission_id: submission.submission_id });
      }
      if (path === portalRoutes.datasetDownload) {
        const published = datasetArtifacts.get(key(body.asset));
        if (!published) return reply(404, {});
        datasetDownloads++;
        return reply(200, { asset: body.asset, sha256: digest(published.bytes), size: published.bytes.length,
          snapshot: published.bytes.toString('base64') });
      }
      if (path === portalRoutes.nextVersion) {
        assert.equal(body.namespace, 'synthetic');
        return reply(200, { namespace: body.namespace, name: body.name, version: '1.0.0' });
      }
      if (path === portalRoutes.submit) {
        submitPosts++;
        assert.equal(body.visibility, 'private');
        assert.equal(body.manifest.metadata.visibility, 'private');
        assert.equal(body.manifest.metadata.lifecycle, 'draft');
        assert.deepEqual(body.manifest.metadata.owner, { type: 'user', id: actor });
        assert.equal(Object.hasOwn(body.manifest.metadata, 'package'), false);
        const submission = { submission_id: 'submission-' + submitPosts, submitter: actor, submitted_at: future(),
          status: 'pending', identity: { ...body.manifest.metadata.identity, version: '1.0.0' },
          kind: body.kind, sha256: createHash('sha256').update(JSON.stringify(body.manifest)).digest('hex'), note: session };
        reviews.push(submission);
        if (dropSubmission) { res.destroy(); return; }
        return reply(200, { submission });
      }
      if (path === portalRoutes.submissions) return reply(200, { submissions: reviews });
      if (path === portalRoutes.withdraw) {
        const entry = reviews.find(({ submission_id }) => submission_id === body.submission_id);
        if (!entry) return reply(404, {});
        if (entry.status !== 'pending') return reply(409, {});
        entry.status = 'withdrawn';
        return reply(200, { submission: entry });
      }
      return reply(404, {});
    } catch {
      testFault = true;
      res.destroy();
    }
  };
  const initialTLS = certificate(root, 'portal-tls');
  const portal = await listen(initialTLS, handle('portal'));
  let portalClosed = false;
  cleanup.push(() => portalClosed ? undefined : portal.close());
  const bridge = await listen(certificate(root, 'bridge-tls'), handle('bridge'));
  cleanup.push(bridge.close);
  const reviewStore = new KnowledgeStore(join(root, 'share-knowledge.sqlite'));
  cleanup.push(() => reviewStore.close());
  const ask = new KnowledgeAsk(reviewStore, async (_query, passages) => {
    assert.ok(passages.some(({ id }) => id === 'calibration'));
    return { content: JSON.stringify({ state: 'answer', citations: [{ passageID: 'calibration', quote: '±0.8 dB' }] }) };
  });
  const runtime = { root, version: '2.3.2', alias: 'synthetic-share', aliases: ['synthetic-share'], builtInAliases: ['synthetic-share'],
    aliasHealth: () => [], redact: (value: string) => value, knowledge: { reviewStore, overview: () => reviewStore.overview(), ask },
    endpoint: { request: async () => new Response(null, { status: 503 }) } } as unknown as Runtime;
  let app: Awaited<ReturnType<typeof startAdapter>> | undefined;
  const closeApp = async () => {
    const previous = app;
    app = undefined;
    await previous?.close();
  };
  cleanup.push(closeApp);
  const initialApp = await startAdapter(web, runtime, () => {});
  app = initialApp;
  let api = await webAPI(initialApp.pairURL());
  const clean = async (response: Promise<Response>, status = 200) => {
    const result = await response;
    const text = await result.text();
    assert.equal(secrets.some((value) => text.includes(value)), false, 'OEP response must omit marketplace secrets');
    assert.equal(result.status, status, text);
    return JSON.parse(text);
  };
  const post = (action: string, data: object = {}, status = 200) => clean(api.post(base + '/' + action, data), status);
  let enrolledBridgeID: string | undefined;
  await t.test('pins both endpoints, links the device and verifies catalog installations', { timeout: 120_000 }, async () => {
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
    assert.equal((await post('retry-enrollment', {}, 401)).errorDetail.code, 'share-sign-in-required');
    assert.equal((await post('enroll', {}, 404)).errorDetail.code, 'route-not-found');
    assert.equal(enrollments, 0);
    enrollmentRefusal = { status: 403, code: 'bridge_disabled' };
    const signedIn = await post('sign-in', signIn());
    assert.equal(signedIn.member.actor, actor);
    assert.equal(signedIn.enrollmentError, 'share-enroll-device-disabled');
    assert.equal(signedIn.device, undefined);
    assert.equal(signedIn.catalog, undefined);
    assert.equal(enrollments, 1);
    assert.deepEqual(revoked, ['login-browser']);
    assert.equal((await post('enroll', { confirmed: true }, 404)).errorDetail.code, 'route-not-found');
    assert.equal(enrollments, 1);
    assert.ok(typeof bridgeID === 'string');
    assert.match(bridgeID, /^oep-[a-f0-9]{32}$/);
    const initialBridgeID = bridgeID;
    for (const [status, code, expected] of [
      [403, 'actor_not_admitted', 'share-enroll-account-denied'],
      [409, 'bridge_conflict', 'share-enroll-conflict'],
      [401, 'bridge_token_expired', 'share-enroll-token-expired'],
    ] as const) {
      enrollmentRefusal = { status, code };
      const failed = await post('retry-enrollment');
      assert.equal(failed.enrollmentError, expected);
      assert.equal(failed.member.actor, actor);
      assert.equal(failed.device, undefined);
      assert.equal(failed.catalog, undefined);
      assert.equal(bridgeID, initialBridgeID);
    }
    enrollmentRefusal = undefined;
    const enrolled = await post('retry-enrollment');
    assert.equal(enrolled.device.id, bridgeID);
    assert.equal(enrolled.catalog.fresh, true);
    assert.equal(probes, 1);
    const catalog = enrolled.catalog;
    assert.equal(catalog.fresh, true);
    const samples = catalog.items.filter(({ asset }: { asset: { name: string } }) => asset.name === 'sample');
    assert.deepEqual(samples.map(({ asset }: { asset: { version: string } }) => asset.version), ['1.10.0', '1.10.0-rc.1', '1.2.0']);
    assert.equal(samples[2].selected, true);
    assert.equal(Object.hasOwn(catalog.items[0], 'artifact'), false);
    const detail = await post('detail', { asset });
    assert.deepEqual(detailRequest, { asset });
    assert.equal(detail.displayName, 'Synthetic Calibration');
    assert.equal(detail.changelog, 'Synthetic release notes');
    assert.equal(detail.publisher, 'synthetic-publisher');
    assert.equal(detail.visibility, 'private');
    assert.deepEqual(detail.permissions, ['read-samples']);
    assert.deepEqual(detail.categories, ['calibration']);
    assert.deepEqual(detail.versions, ['1.10.0', '1.2.0']);
    assert.equal(Object.hasOwn(detail, 'manifest'), false);
    const install = (target: typeof v1, status = 200) => post('install',
      { asset: target.identity, sha256: target.packageInfo.sha256, confirmed: true }, status);
    let skillId: string;
    const findSkill = async () => (await clean(api.get('/api/capabilities/skills'))).skills.find(({ name }: { name: string }) => name === skillId);
    const page = await chromium(join(root, 'share-browser'));
    try {
      await page.command('Page.navigate', { url: initialApp.pairURL() });
      await page.ready('document.querySelector("#connection")?.textContent === "已連線"');
      await page.evaluate('document.querySelector("#open-capabilities").click(); document.querySelector("#capability-share").click()');
      await page.ready('document.querySelector("#share-settings [name=portal]").value.startsWith("https:")');
      assert.equal(await page.evaluate('document.querySelector("#share-connection-summary").textContent'), '憑證 ✓ · 登入 ✓ · 本機已連結 ✓');
      assert.equal(await page.evaluate('document.querySelector("#share-enrollment-retry").checkVisibility()'), false);
      assert.equal(await page.evaluate('document.querySelector("#capability-share").textContent'), 'Marketplace（市集）');
      assert.equal(await page.evaluate('document.querySelector("#preview-features input[value=sharePlatform]")'), null);
      const key = async (name: string, windowsVirtualKeyCode: number) => {
        for (const type of ['keyDown', 'keyUp']) {
          await page.command('Input.dispatchKeyEvent', { type, key: name, code: name, windowsVirtualKeyCode });
        }
      };
      const navigation = () => page.evaluate(`(() => {
        const strip = document.querySelector('#share-navigation[role=tablist]');
        const tabs = [...strip.querySelectorAll('[role=tab]')];
        const active = strip.querySelector('[aria-selected=true]');
        const panel = document.getElementById(active.getAttribute('aria-controls'));
        return {
          orientation: strip.getAttribute('aria-orientation'),
          direction: getComputedStyle(strip).flexDirection,
          active: active.id,
          focused: document.activeElement === active,
          tabStops: tabs.filter(tab => tab.tabIndex === 0).length,
          visiblePanels: tabs.map(tab => document.getElementById(tab.getAttribute('aria-controls')))
            .filter(pane => !pane.hidden).map(pane => pane.id),
          panelLabel: panel.getAttribute('aria-labelledby'),
          besideContent: strip.getBoundingClientRect().right <= panel.getBoundingClientRect().left,
          aboveContent: strip.getBoundingClientRect().bottom <= panel.getBoundingClientRect().top,
          focusRing: getComputedStyle(active).outlineStyle === 'solid',
        };
      })()`);
      const catalogTab = { active: 'share-open-catalog', focused: true, tabStops: 1,
        visiblePanels: ['share-catalog-pane'], panelLabel: 'share-open-catalog', focusRing: true };
      await page.evaluate('document.querySelector("#share-open-connection").focus()');
      await key('ArrowDown', 40);
      const cards = "[...document.querySelectorAll('.share-catalog-card')]";
      const setFilter = (name: string, value: string) => page.evaluate(`{
        const control = document.getElementById('share-' + ${JSON.stringify(name)});
        control.value = ${JSON.stringify(value)};
        control.dispatchEvent(new Event(control.tagName === 'INPUT' ? 'input' : 'change', { bubbles: true }));
      }`);
      const card = (name: string) => `${cards}.find(node => node.querySelector('h3').textContent === ${JSON.stringify(name)})`;
      const clickCardAction = (name: string) => page.evaluate(`${card(name)}.querySelector('.share-card-action').click()`);
      await page.ready(`${card('Synthetic Calibration')}?.textContent.includes('v1.10.0')`);
      assert.deepEqual(await navigation(), { ...catalogTab, orientation: 'vertical', direction: 'column', besideContent: true, aboveContent: false });
      assert.equal(await page.evaluate(`${cards}.some((node, _, all) => node.offsetLeft !== all[0].offsetLeft)`), true);
      assert.match(await page.evaluate<string>('document.querySelector(".share-availability").innerText'), /外掛與 MCP 設定目前無法從市集安裝/);
      assert.equal(await page.evaluate('document.querySelectorAll("#share-catalog-items details").length'), 0);
      assert.match(await page.evaluate<string>(`${card('Synthetic Calibration')}.textContent`), /技能.*不相容.*Synthetic search term.*calibration.*v1\.10\.0.*synthetic-team/s);
      assert.match(await page.evaluate<string>(`${card('Instructions')}.textContent`), /技能.*未安裝/s);
      assert.match(await page.evaluate<string>(`${card('Unsupported Agent')}.textContent`), /智能體.*不相容/s);
      const capture = process.env.REVIEW_NAV_CAPTURE;
      if (capture) {
        mkdirSync(capture, { recursive: true });
        const { data } = await page.command<{ data: string }>('Page.captureScreenshot', { format: 'png' });
        writeFileSync(join(capture, 'zh-TW-marketplace-wide.png'), Buffer.from(data, 'base64'));
      }
      await page.command('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
      await page.ready('document.querySelector("#share-navigation").getAttribute("aria-orientation") === "horizontal"');
      assert.deepEqual(await navigation(), { ...catalogTab, orientation: 'horizontal', direction: 'row', besideContent: false, aboveContent: true });
      await selectLocale(page, 'en');
      assert.equal(await page.evaluate('document.querySelector("#capability-share").textContent'), 'Marketplace');
      assert.match(await page.evaluate<string>('document.querySelector(".share-availability").innerText'), /Plugins and MCP configurations cannot be installed/);
      assert.equal(await page.evaluate(`${cards}.every((node, _, all) => node.offsetLeft === all[0].offsetLeft)`), true);
      assert.equal(await page.evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
      await setFilter('kind', 'workflow');
      assert.equal(await page.evaluate(`${cards}.length`), 1);
      await setFilter('category', 'calibration');
      assert.equal(await page.evaluate('document.querySelector("#share-catalog-empty").textContent'), 'No items match these filters.');
      await setFilter('category', '');
      await setFilter('kind', '');
      await setFilter('filter-state', 'incompatible');
      assert.deepEqual(await page.evaluate(`${cards}.map(node => node.querySelector('h3').textContent)`), ['Unsupported Agent', 'Synthetic Calibration']);
      await setFilter('filter-state', '');
      await setFilter('search', 'Synthetic Calibration');
      assert.equal(await page.evaluate(`${cards}.length`), 1);
      await setFilter('search', 'Synthetic search term');
      assert.deepEqual(await page.evaluate(`${cards}.map(node => node.querySelector('h3').textContent)`), ['Synthetic Calibration']);
      await page.evaluate(`${card('Synthetic Calibration')}.querySelector('.share-card-detail').focus()`);
      assert.equal(await page.evaluate("document.activeElement.matches('.share-card-detail')"), true);
      await page.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
      await page.command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
      await page.ready('document.querySelector("#share-asset-detail")?.closest("[role=tabpanel]")?.checkVisibility() && document.querySelector("#share-asset-info").textContent.includes("synthetic-publisher")');
      assert.match(await page.evaluate<string>('document.querySelector("#share-asset-detail").innerText'), /read-samples.*Synthetic release notes/s);
      await page.evaluate("[...document.querySelectorAll('.share-asset-versions button')].find(node => node.textContent === '1.2.0').click()");
      await page.ready('document.querySelector(".share-asset-versions [aria-pressed=true]").textContent === "1.2.0" && !document.querySelector("#share-workspace").hasAttribute("aria-busy")');
      assert.match(await page.evaluate<string>('document.querySelector("#share-asset-detail").innerText'), /synthetic\/sample@1\.2\.0/);
      assert.equal(await page.evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
      await page.evaluate('document.querySelector("#close-files").click()');
      await page.ready(`document.activeElement === ${card('Synthetic Calibration')}.querySelector('.share-card-detail')`);
      await page.command('Emulation.clearDeviceMetricsOverride');
      await page.ready('document.querySelector("#share-navigation").getAttribute("aria-orientation") === "vertical"');
      await page.evaluate(`${card('Synthetic Calibration')}.querySelector('.share-card-detail').click()`);
      await page.ready('document.querySelector("#share-asset-detail")?.checkVisibility() && !document.querySelector("#share-workspace").hasAttribute("aria-busy")');
      await page.evaluate('document.querySelector("#share-open-catalog").focus()');
      await key('ArrowDown', 40);
      await page.ready('!document.querySelector("#share-workspace").hasAttribute("aria-busy")');
      assert.equal(await page.evaluate('document.activeElement.id'), 'share-open-publish');
      assert.equal(await page.evaluate('document.querySelector("#share-asset-detail")'), null);
      await key('ArrowUp', 38);
      await page.ready(`${card('Synthetic Calibration')}?.checkVisibility() && !document.querySelector("#share-workspace").hasAttribute("aria-busy")`);
      await setFilter('search', 'Instructions');
      // The Install click is the owner's request: no confirmation prompt (DECISIONS 2026-11-30, 1.0.23 gates).
      await page.evaluate('window.confirm = (message) => { window.__installPrompt = message; return false; }');

      assert.equal((await install(agent, 422)).errorDetail.code, 'share-format-unsupported');
      assert.equal(selections.has(agent.identity.name), false);
      syncFault = 'hash';
      assert.equal((await install(v1, 409)).errorDetail.code, 'share-hash-mismatch');
      assert.equal((await clean(api.get(base + '/catalog'))).installed.length, 0);
      assert.equal(selections.has(v1.identity.name), true);
      syncFault = 'actor';
      assert.equal((await install(v1, 502)).errorDetail.code, 'share-invalid-reply');
      syncFault = undefined;
      await page.evaluate(`${card('Instructions')}.querySelector('.share-card-detail').click()`);
      await page.ready('!document.querySelector("#share-workspace").hasAttribute("aria-busy")');
      await page.evaluate("[...document.querySelectorAll('.share-asset-versions button')].find(node => node.textContent === '1.0.0').click()");
      await page.ready('document.querySelector(".share-asset-versions [aria-pressed=true]").textContent === "1.0.0" && !document.querySelector("#share-workspace").hasAttribute("aria-busy")');
      await page.evaluate('document.querySelector("#share-asset-actions .button-primary").click()');
      await page.ready(`${card('Instructions')}.querySelector('.share-card-action').textContent === 'Update'`);
      assert.equal(await page.evaluate('window.__installPrompt'), undefined);
      await page.evaluate('window.confirm = () => true');
      const installedV1 = await clean(api.get(base + '/catalog'));
      skillId = installedV1.installed[0].localId;
      assert.deepEqual((await findSkill()).enabledFor, []);
      await clean(api.post('/api/capabilities/skills/enable', { name: skillId, assistant: 'main', enabled: true }));
      assert.deepEqual((await findSkill()).enabledFor, ['main']);
      assert.ok(installedV1.items.some(({ asset, update }: { asset: typeof v2.identity; update: boolean }) =>
        asset.name === v2.identity.name && asset.version === v2.identity.version && update));
      const beforeRetry = syncPosts;
      assert.equal((await install(v1)).installed[0].localId, skillId);
      assert.equal(syncPosts, beforeRetry);
      syncFault = 'hash';
      assert.equal((await install(v2, 409)).errorDetail.code, 'share-hash-mismatch');
      assert.deepEqual((await findSkill()).enabledFor, ['main']);
      assert.equal(replacePosts, 1);
      syncFault = undefined;
      await setFilter('filter-state', 'updates');
      assert.equal(await page.evaluate(`${cards}.length`), 1);
      await clickCardAction('Instructions');
      await page.ready('!document.querySelector("#share-workspace").hasAttribute("aria-busy")');
      await setFilter('filter-state', 'installed');
      assert.equal(await page.evaluate(`${card('Instructions')}.querySelector('.share-card-action').textContent`), 'Installed ✓');
      assert.equal((await clean(api.get(base + '/catalog'))).installed[0].asset.version, '1.10.0');
      assert.equal(replacePosts, 1);
      assert.deepEqual((await findSkill()).enabledFor, []);
    } finally { await page.close(); }
    await install(wf);
    const workflowId = 'synthetic/workflow-sample@1.0.0';
    assert.ok((await clean(api.get('/api/capabilities/workflows'))).some(({ id }: { id: string }) => id === workflowId));
    const workflow = (action: string) => api.post('/api/capabilities/workflows/' + action, { id: workflowId });
    const draft = await clean(workflow('inspect'));
    assert.equal(draft.published, true);
    assert.equal(draft.approved, false);
    assert.deepEqual(draft.history, []);
    assert.equal((await clean(workflow('check'), 422)).errorDetail.code, 'workflow-capability-unavailable');
    await post('revoke', { asset: wf.identity });
    assert.equal((await clean(api.get('/api/capabilities/workflows'))).length, 1);
    await post('remove', { asset: wf.identity });
    assert.equal((await clean(api.get('/api/capabilities/workflows'))).length, 0);
    assert.equal((await clean(workflow('inspect'), 404)).errorDetail.code, 'workflow-unavailable');
    await post('remove', { asset: v2.identity });
    assert.equal(await findSkill(), undefined);
    const wikiReceipt = (await install(wiki)).installed.find(({ kind }: { kind: string }) => kind === 'knowledge');
    assert.equal(wikiReceipt.modelEnabled, false);
    assert.equal(reviewStore.vaultClassification(wikiReceipt.localId)?.label, 'confidential');
    const retrieved = reviewStore.retrieve(wikiReceipt.localId, 'pressure tolerance');
    assert.ok(retrieved?.passages.some(({ text, locator }) => text.includes('2 pascals') && locator.includes('.md#chars=')));
    assert.equal((await install(invalidWiki, 409)).errorDetail.code, 'share-hash-mismatch');
    assert.equal(reviewStore.overview()[0].revision, '1.0.0');
    const consented = await post('install', { asset: wiki.identity, sha256: wiki.packageInfo.sha256, confirmed: true, allowModel: true });
    assert.equal(consented.installed.find(({ kind }: { kind: string }) => kind === 'knowledge').modelEnabled, true);
    await post('remove', { asset: wiki.identity });
    assert.deepEqual(reviewStore.overview(), []);
    assert.equal(reviewStore.snapshot(wikiReceipt.localId, '1.0.0')?.publication.publisher, 'synthetic-reviewer');
    enrolledBridgeID = initialBridgeID;
  });

  const saved = join(web, 'share-platform');
  const protectedDir = join(saved, 'credentials');
  let publishingVerified = false;
  await t.test('publishes packages and protects credentials across adapter restart', {
    timeout: 120_000, skip: !enrolledBridgeID && 'The device could not be linked and verified',
  }, async () => {
    const local = join(root, 'local-skill');
    mkdirSync(local);
    writeFileSync(join(local, 'SKILL.md'), '---\nname: local-review\ndescription: A synthetic local review Skill.\n---\nReview the synthetic records.\n');
    await clean(api.post('/api/capabilities/skills/folder', { folder: local }));
    const localWorkflow = { kind: 'workflow', description: 'Synthetic local Workflow', execution: { mode: 'local' },
      dependencies: { central_required: false }, input_contract: 'sample-input', output_contract: 'sample-output',
      metadata: { identity: { namespace: 'synthetic', name: 'local-flow', version: '1.0.0' } },
      steps: [{ namespace: 'synthetic', name: 'preview', version: '1.0.0' }] };
    const workflowBytes = new TextEncoder().encode(JSON.stringify(localWorkflow));
    await clean(api.bytes('/api/capabilities/workflows/import', 'local-flow.json', workflowBytes));
    const alone = await clean(api.get(base + '/submissions'));
    assert.deepEqual(alone.sources, [{ id: 'local-review', kind: 'skill' }, { id: 'synthetic/local-flow@1.0.0', kind: 'workflow' }]);
    const skillDraft = { kind: 'skill', id: 'local-review', namespace: 'synthetic', change: 'minor', note: 'Synthetic first review' };
    const workflowDraft = { kind: 'workflow', id: 'synthetic/local-flow@1.0.0', change: 'patch' };
    assert.equal((await post('publish-preview', { ...skillDraft, note: session }, 422)).errorDetail.code, 'share-publication-sensitive');
    // The owner's own notes may name intranet hosts, private addresses and local paths (DECISIONS 2026-11-30, 1.0.23 gates).
    const intranetNote = 'See http://' + [10, 0, 0, 1].join('.') + '/wiki and ' + ['C:', 'Shared', 'Notes'].join(String.fromCharCode(92));
    assert.equal((await post('publish-preview', { ...skillDraft, note: intranetNote })).nextVersion, '1.0.0');
    const preview = await post('publish-preview', skillDraft);
    assert.equal(preview.nextVersion, '1.0.0');
    assert.equal(preview.origin, portal.origin);
    assert.equal(preview.payload.manifest.instructions, 'Review the synthetic records.');
    assert.equal(submitPosts, 0);
    const submit = (draft: object, sha: string, status = 200) => post('submit',
      { ...draft, digest: sha, confirmed: true, authorized: true }, status);
    assert.equal((await submit({ ...skillDraft, note: 'edited' }, preview.digest, 409)).errorDetail.code, 'share-draft-changed');
    const first = await submit(skillDraft, preview.digest);
    assert.equal(first.status, 'pending');
    assert.equal((await submit(skillDraft, preview.digest)).id, first.id);
    assert.equal(submitPosts, 1);
    reviews[0].status = 'approved';
    assert.equal((await post('submissions')).submissions[0].status, 'approved');
    const otherPreview = await post('publish-preview', workflowDraft);
    const second = await submit(workflowDraft, otherPreview.digest);
    assert.equal(second.kind, 'workflow');
    assert.equal((await post('withdraw', { id: second.id })).status, 'withdrawn');
    dropSubmission = true;
    const ambiguousDraft = { ...workflowDraft, note: 'Synthetic interrupted workflow review' };
    const ambiguous = await post('publish-preview', ambiguousDraft);
    assert.equal((await submit(ambiguousDraft, ambiguous.digest, 409)).errorDetail.code, 'share-submission-unknown');
    assert.equal((await submit(ambiguousDraft, ambiguous.digest, 409)).errorDetail.code, 'share-submission-unknown');
    assert.equal(submitPosts, 3);
    assert.deepEqual((await clean(api.get(base + '/submissions'))).unresolved, ['synthetic/local-flow']);

    const protectedFiles = readdirSync(protectedDir);
    assert.equal(protectedFiles.length, 2);
    for (const name of [join(web, 'web.sqlite'), join(saved, 'settings.json'), join(saved, 'catalog.json'), join(saved, 'submissions.json'),
      ...protectedFiles.map((name) => join(protectedDir, name))]) {
      const bytes = readFileSync(name);
      assert.equal(secrets.some((value) => bytes.includes(value)), false, 'OEP files must omit plaintext marketplace secrets');
    }

    await closeApp();
    app = await startAdapter(web, runtime, () => {});
    api = await webAPI(app.pairURL());
    session = 'session-renewed:' + privateValue();
    secrets.push(session);
    assert.equal((await post('check')).member.actor, actor);
    assert.equal(exchanges, 1);
    assert.deepEqual((await clean(api.get(base + '/submissions'))).unresolved, ['synthetic/local-flow']);
    assert.equal((await post('reconcile-submission', { family: 'synthetic/local-flow', id: second.id, confirmed: true }, 409))
      .errorDetail.code, 'share-submission-unknown');
    const found = (await post('submissions')).submissions.find(({ id }: { id: string }) => id !== first.id && id !== second.id);
    assert.deepEqual((await post('reconcile-submission', { family: 'synthetic/local-flow', id: found.id, confirmed: true })).unresolved, []);
    assert.equal((await submit(ambiguousDraft, ambiguous.digest)).id, found.id);
    assert.equal(submitPosts, 3);
    const { snapshot } = portableFixture();
    reviewStore.import(snapshot, Buffer.from(canonical(snapshot)));
    const confidential = { ...snapshot, vault: { ...snapshot.vault, id: 'synthetic-locked-domain' },
      biEdition: { domains: [{ id: 'test', label: 'Synthetic test', classification: 'confidential' as const }] } };
    reviewStore.import(confidential, Buffer.from(canonical(confidential)));
    const dataset = { kind: 'bi_dataset', id: snapshot.vault.id, revision: snapshot.publication.revision,
      namespace: 'synthetic', team: 'synthetic-team', visibility: 'team', note: 'Synthetic calibration edition' };
    assert.equal((await post('publish-preview', { ...dataset, visibility: 'private' }, 422)).errorDetail.code,
      'share-knowledge-private-unavailable');
    // A confidential label no longer keeps knowledge off the marketplace (DECISIONS 2026-11-30, 1.0.23 gates).
    assert.equal((await post('publish-preview', { ...dataset, id: confidential.vault.id })).payload.classification, 'confidential');
    assert.equal(datasetPosts, 0);
    const datasetBrowser = await chromium(join(root, 'dataset-browser'));
    try {
      await datasetBrowser.command('Page.navigate', { url: app.pairURL() });
      await datasetBrowser.ready('!document.querySelector("#new-agent")?.disabled');
      await datasetBrowser.evaluate('document.querySelector("#open-capabilities").click(); document.querySelector("#capability-share").click()');
      await datasetBrowser.ready('document.querySelector("#share-settings [name=portal]").value.startsWith("https:")');
      await datasetBrowser.evaluate('document.querySelector("#share-navigation [role=tab][aria-controls=share-publish-pane]").click()');
      await datasetBrowser.ready('document.querySelector("#share-publish-source")?.textContent.includes("Synthetic portable knowledge")');
      await inLocales(datasetBrowser, async locale => {
        await datasetBrowser.evaluate(`(() => {
          const form = document.querySelector('#share-publish-form');
          const source = document.querySelector('#share-publish-source');
          source.value = [...source.options].find(option => option.value && JSON.parse(option.value).id === ${JSON.stringify(dataset.id)}).value;
          source.dispatchEvent(new Event('change', { bubbles: true }));
          form.elements.namespace.value = 'synthetic';
          form.elements.team.value = 'synthetic-team';
        })()`);
        assert.equal(await datasetBrowser.evaluate('document.querySelector("#share-publish-form").elements.visibility.value'), 'private');
        await datasetBrowser.evaluate(`(() => {
          const form = document.querySelector('#share-publish-form');
          form.elements.visibility.value = 'team';
          form.elements.visibility.dispatchEvent(new Event('input', { bubbles: true }));
          form.requestSubmit();
        })()`);
        try { await datasetBrowser.ready('document.querySelector("#share-publish-detail")?.checkVisibility()'); }
        catch (error) {
          const status = await datasetBrowser.evaluate<string>('document.querySelector("#share-status").textContent');
          throw new Error('Knowledge submission preview failed: ' + status, { cause: error });
        }
        assert.equal(await datasetBrowser.evaluate('document.querySelector("#share-publish-info dd:nth-of-type(3)").textContent'),
          locale === 'zh-TW' ? '團隊' : 'Team');
        // No classification checkbox: the authorization alone enables the submission.
        assert.equal(await datasetBrowser.evaluate('!!document.querySelector("#share-classification-confirm")'), false);
        await datasetBrowser.evaluate('document.querySelector("#share-publish-authorization").click()');
        assert.equal(await datasetBrowser.evaluate('document.querySelector("#share-submit").disabled'), false);
        await datasetBrowser.evaluate('document.querySelector("#share-publish-form").dispatchEvent(new Event("input", { bubbles: true }))');
      });
    } finally { await datasetBrowser.close(); }
    assert.equal(datasetPosts, 0);
    assert.ok((await clean(api.get(base + '/submissions'))).sources.some(({ kind, id }: { kind: string; id: string }) => kind === 'bi_dataset' && id === dataset.id));
    const datasetPreview = await post('publish-preview', dataset);
    assert.equal(datasetPreview.visibility, 'team');
    assert.equal(datasetPreview.payload.excerpts, snapshot.passages.length);
    assert.equal(Object.hasOwn(datasetPreview.payload, 'snapshot'), false);
    const datasetSubmit = { ...dataset, digest: datasetPreview.digest, exportedAt: datasetPreview.exportedAt,
      confirmed: true, authorized: true };
    assert.equal((await post('submit', { ...datasetSubmit, classificationConfirmed: 'yes' }, 400)).errorDetail.code, 'share-invalid-input');
    const pending = await post('submit', datasetSubmit);
    assert.equal(pending.status, 'pending');
    assert.equal((await post('submit', datasetSubmit)).id, pending.id);
    assert.equal(datasetPosts, 1);
    assert.equal((await post('withdraw', { id: pending.id })).status, 'withdrawn');
    const rejected = await post('submit', datasetSubmit);
    reviews.find(({ submission_id }) => submission_id === rejected.id)!.status = 'rejected';
    assert.ok((await post('submissions')).submissions.some(({ id, status }: { id: string; status: string }) => id === rejected.id && status === 'rejected'));
    const approved = await post('submit', datasetSubmit);
    reviews.find(({ submission_id }) => submission_id === approved.id)!.status = 'approved';
    const artifact = packages.get(key(approved.asset))!;
    datasetArtifacts.set(key(approved.asset), artifact);
    assert.ok((await post('submissions')).submissions.some(({ id, status }: { id: string; status: string }) => id === approved.id && status === 'approved'));
    const datasetCatalog = await post('catalog');
    const listed = datasetCatalog.items.find(({ kind }: { kind: string }) => kind === 'bi_dataset');
    assert.equal(listed.installable, true);
    const requestInstall = { asset: listed.asset, sha256: listed.sha256, confirmed: true };
    assert.equal((await post('install', { ...requestInstall, allowModel: true }, 422)).errorDetail.code, 'share-format-unsupported');
    const installed = (await post('install', requestInstall)).installed.find(({ kind }: { kind: string }) => kind === 'bi_dataset');
    assert.equal(installed.modelEnabled, false);
    assert.equal(datasetDownloads, 1);
    const askFixture = () => clean(api.post('/api/knowledge/ask', { vault: installed.localId, question: 'SYN-48B 零點校正容差是多少？' }));
    assert.equal((await askFixture()).reason, 'model-disabled');
    await clean(api.post('/api/knowledge/model-consent', { vault: installed.localId, revision: dataset.revision, enabled: true }));
    assert.equal((await askFixture()).citations[0].quote, '±0.8 dB');
    await post('remove', { asset: listed.asset });
    assert.equal((await askFixture()).reason, 'vault-unavailable');
    assert.ok(reviewStore.snapshot(installed.localId, dataset.revision));
    publishingVerified = true;
  });

  await t.test('rejects a changed pin, relinks after expiry and unlinks on sign-out', {
    timeout: 120_000, skip: !publishingVerified && 'The fixture did not finish publishing and restarting',
  }, async () => {
    const latestItems = (await clean(api.get(base + '/catalog'))).items;
    portal.server.setSecureContext(certificate(root, 'rotated-tls'));
    assert.equal((await post('check')).portal.health, 'share-certificate-changed');
    assert.equal((await post('catalog', {}, 502)).errorDetail.code, 'share-certificate-changed');
    const cached = await clean(api.get(base + '/catalog'));
    assert.equal(cached.fresh, false);
    assert.deepEqual(cached.items, latestItems);
    assert.equal(exchanges, 1);
    portal.server.setSecureContext(initialTLS);
    const signedOut = await post('sign-out');
    assert.equal(signedOut.revocationConfirmed, true);
    assert.equal(signedOut.deviceDetached, true);
    assert.equal(signedOut.device, undefined);
    assert.deepEqual(revoked, ['login-browser', 'login-agent']);
    assert.deepEqual(readdirSync(protectedDir), []);
    assert.deepEqual((await clean(api.get(base + '/catalog'))).items, []);
    const signInWithCode = () => post('sign-in', { mode: 'code', code: manualLogin });
    const linked = await signInWithCode();
    assert.equal(linked.member.actor, actor);
    assert.equal(linked.device.id, enrolledBridgeID);
    assert.equal(linked.catalog.fresh, true);
    const oldBridgeSecret = bridgeToken.secret;
    tokenExpired = true;
    const expired = await post('check');
    assert.equal(expired.device.needsEnrollment, true);
    assert.equal(expired.enrollmentError, 'share-enroll-token-expired');
    assert.equal((await clean(api.get(base + '/catalog'))).ready, false);
    const relinked = await signInWithCode();
    assert.equal(relinked.device.id, enrolledBridgeID);
    assert.equal(relinked.device.needsEnrollment, false);
    assert.equal(relinked.catalog.fresh, true);
    assert.notEqual(bridgeToken.secret, oldBridgeSecret);
    assert.equal(readdirSync(protectedDir).length, 2);

    await portal.close();
    portalClosed = true;
    assert.equal((await post('check')).portal.health, 'share-offline');
    assert.equal((await post('sign-out')).revocationConfirmed, false);
    assert.equal((await clean(api.get(base))).member, undefined);
    assert.deepEqual(readdirSync(protectedDir), []);
    await post('clear-trust', { endpoint: 'bridge' });
    assert.equal((await post('check')).bridge.health, 'share-certificate-untrusted');
    for (const directory of [root, web]) {
      for (const file of readdirSync(directory).filter((name) => /\.(?:log|jsonl)$/i.test(name))) {
        const bytes = readFileSync(join(directory, file));
        assert.equal(secrets.some((value) => bytes.includes(value)), false, 'OEP logs must omit marketplace secrets');
      }
    }
    assert.equal(testFault, false);
  });
});
