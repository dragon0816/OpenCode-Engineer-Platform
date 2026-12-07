import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID, X509Certificate } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { join } from 'node:path';
import { test } from 'node:test';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import { fileURLToPath } from 'node:url';
import { ConnectCodeError, decodeConnectCode, encodeConnectCode, knowledgeServerOrigin, normalizeFingerprint,
  type ConnectCodeProblem } from '../../packages/contracts/src/kb-connect-code.ts';
import { classify } from '../../apps/adapter/src/knowledge-git/git.ts';
import { readConnectCode, serviceOrigin } from '../../apps/adapter/src/knowledge-sources/openlab-client.ts';
import { OpenLab } from '../../apps/adapter/src/knowledge-sources/openlab.ts';
import { sourceFailure } from '../../apps/adapter/src/knowledge-sources/service.ts';
import type { KnowledgeStore } from '../../packages/knowledge/src/store.ts';
import { loadConfig } from '../../apps/kb-server/src/config.ts';
import { connectLauncher, writeConnectLauncher } from '../../apps/kb-server/src/operations.ts';
import { close, listen } from '../fixtures/knowledge/kb-server.ts';
import { memoryCredentials } from '../fixtures/knowledge/openlab.ts';
import { requireTestDataDir } from '../test-data-guard.ts';

const token = 'c0ffee'.padEnd(40, '0');
const fingerprint = Array.from({ length: 32 }, (_, index) => index.toString(16).padStart(2, '0').toUpperCase()).join(':');
const sample = { origin: 'https://kb.example.test:3180', serviceId: randomUUID(), fingerprint, member: 'alex-chen', token };
const raw = (value: object) => 'oepkb1.' + Buffer.from(JSON.stringify(value)).toString('base64url');

function problem(expected: ConnectCodeProblem) {
  return (error: unknown) => {
    assert.ok(error instanceof ConnectCodeError);
    assert.equal(error.problem, expected);
    assert.doesNotMatch(error.message, new RegExp(token));
    return true;
  };
}

test('a connect code round-trips and tolerates what chat apps add around it', () => {
  const code = encodeConnectCode(sample);
  assert.match(code, /^oepkb1\.[A-Za-z0-9_-]+$/);
  assert.doesNotMatch(code, new RegExp(token), 'the token is encoded, not written as plain text');
  assert.deepEqual(decodeConnectCode(code), { v: 1, ...sample });
  const pasted = '「' + code.slice(0, 20) + '\n ' + code.slice(20) + ' 」';
  assert.deepEqual(decodeConnectCode(pasted), { v: 1, ...sample });
  const lower = encodeConnectCode({ ...sample, fingerprint: fingerprint.replaceAll(':', '').toLowerCase() });
  assert.equal(decodeConnectCode(lower).fingerprint, fingerprint);
  assert.equal(normalizeFingerprint(fingerprint.toLowerCase()), fingerprint);
  assert.equal(normalizeFingerprint('AB:CD'), undefined);
  assert.equal(normalizeFingerprint(fingerprint.replace(':', '::')), undefined);
});

test('connect code validation names the failing part without echoing the token', () => {
  const body = { v: 1, ...sample };
  const cases: [unknown, ConnectCodeProblem][] = [
    [undefined, 'format'], ['', 'format'], ['not a connect code', 'format'], [token, 'format'], ['oepkb1.%%%', 'format'],
    ['oepkb1.' + Buffer.from('not json').toString('base64url'), 'format'], [raw([1, 2]), 'format'],
    ['oepkb1.' + 'A'.repeat(5000), 'format'],
    ['oepkb2.' + raw(body).slice(7), 'version'], [raw({ ...body, v: 2 }), 'version'], [raw({ ...body, v: '1' }), 'version'],
    [raw({ ...body, origin: 'http://kb.example.test:3180' }), 'origin'], [raw({ ...body, origin: 'https://kb.example.test:3180/kb' }), 'origin'],
    [raw({ ...body, origin: 'https://alex@kb.example.test' }), 'origin'], [raw({ ...body, origin: 'kb.example.test' }), 'origin'],
    [raw({ ...body, serviceId: 'service' }), 'service'],
    [raw({ ...body, fingerprint: 'AB:CD' }), 'fingerprint'], [raw({ ...body, fingerprint: fingerprint.replace(/^00/, 'ZZ') }), 'fingerprint'],
    [raw({ ...body, member: 'Alex' }), 'member'],
    [raw({ ...body, token: token.slice(1) }), 'token'], [raw({ ...body, token: token + '0' }), 'token'], [raw({ ...body, token: 'g'.repeat(40) }), 'token'],
  ];
  for (const [value, expected] of cases) assert.throws(() => decodeConnectCode(value), problem(expected), String(value).slice(0, 40));
  assert.throws(() => encodeConnectCode({ ...sample, origin: 'http://kb.example.test' }), problem('origin'));
  assert.throws(() => encodeConnectCode({ ...sample, token: 'short' }), problem('token'));
  // The adapter turns every problem into a plain issue code that carries nothing from the code itself.
  assert.throws(() => readConnectCode(raw({ ...body, token: 'short' })), (error: unknown) =>
    assert.deepEqual(sourceFailure(error), { issue: 'service-code' }) ?? true);
  assert.throws(() => readConnectCode(raw({ ...body, v: 9 })), (error: unknown) =>
    assert.deepEqual(sourceFailure(error), { issue: 'service-code-version' }) ?? true);
});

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
});

function selfSigned(root: string) {
  const git = join(process.env.ProgramFiles ?? '', 'Git/usr/bin/openssl.exe');
  const key = join(root, 'leaf.key');
  const cert = join(root, 'leaf.pem');
  execFileSync(existsSync(git) ? git : 'openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert,
    '-days', '2', '-subj', '/CN=localhost', '-addext', 'subjectAltName=IP:127.0.0.1', '-addext', 'basicConstraints=critical,CA:FALSE'],
  { stdio: 'ignore' });
  return { key: readFileSync(key), cert: readFileSync(cert, 'utf8') };
}

test('the adapter pins the certificate named in the code and refuses a mismatch before sending the token', async t => {
  const root = mkdtempSync(join(requireTestDataDir(), 'kb-code-'));
  const tls = selfSigned(root);
  const serviceId = randomUUID();
  const authorized: string[] = [];
  const server = createServer(tls, (req, res) => {
    const json = (value: object) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    if (req.url === '/v1/info') {
      json({ serviceId, version: '0.1.0', giteaVersion: 'synthetic', features: { git: true, branches: true, events: true, maxPushBytes: 1000 } });
      return;
    }
    if (req.headers.authorization) authorized.push(req.headers.authorization);
    if (req.headers.authorization !== 'Bearer ' + token) { res.writeHead(401).end(); return; }
    if (req.url === '/v1/me') json({ username: 'alex-chen' });
    else res.writeHead(404).end();
  });
  const origin = 'https://127.0.0.1:' + await listen(server);
  t.after(() => close(server));
  const actual = new X509Certificate(tls.cert).fingerprint256;
  const credentials = memoryCredentials();
  const openLab = new OpenLab(join(root, 'client'), {} as KnowledgeStore, credentials, () => { throw new Error('unused'); }, sourceFailure);
  t.after(() => openLab.stop());
  const connect = (code: string) => openLab.handle({ action: 'connect', code }, AbortSignal.timeout(20_000));
  const issue = (expected: string) => (error: unknown) => {
    assert.deepEqual(sourceFailure(error), { issue: expected });
    assert.doesNotMatch(String((error as Error).message), new RegExp(token));
    return true;
  };

  const wrong = actual.replace(/^../, actual.startsWith('00') ? '01' : '00');
  await assert.rejects(connect(encodeConnectCode({ origin, serviceId, fingerprint: wrong, member: 'alex-chen', token })), issue('service-fingerprint'));
  assert.deepEqual(authorized, [], 'no credential is sent to a server whose certificate does not match the code');
  assert.equal(credentials.map.size, 0);

  await assert.rejects(connect(encodeConnectCode({ origin, serviceId: randomUUID(), fingerprint: actual, member: 'alex-chen', token })),
    issue('service-code-service'));
  assert.deepEqual(authorized, []);
  const revoked = 'b'.repeat(40);
  await assert.rejects(connect(encodeConnectCode({ origin, serviceId, fingerprint: actual, member: 'alex-chen', token: revoked })), issue('service-auth'));
  assert.equal(credentials.map.size, 0);
  const closed = createServer(tls);
  const unreachable = 'https://127.0.0.1:' + await listen(closed);
  await close(closed);
  await assert.rejects(connect(encodeConnectCode({ origin: unreachable, serviceId, fingerprint: actual, member: 'alex-chen', token })),
    issue('service-offline'));
  await assert.rejects(connect('oepkb1.garbage'), issue('service-code'));
  await assert.rejects(connect(encodeConnectCode({ origin, serviceId, fingerprint: actual, member: 'other-member', token })),
    issue('service-code-member'));
  assert.equal(credentials.map.size, 0, 'a code for another member is not saved');

  const result = await connect(encodeConnectCode({ origin, serviceId, fingerprint: actual.toLowerCase(), member: 'alex-chen', token })) as
    { connection: { origin: string; serviceId: string; username: string; fingerprint: string } };
  assert.equal(result.connection.origin, origin);
  assert.equal(result.connection.serviceId, serviceId);
  assert.equal(result.connection.username, 'alex-chen');
  assert.equal(result.connection.fingerprint, actual);
  assert.deepEqual([...credentials.map.values()], [token], 'the token is kept only in the credential store');
  const saved = readFileSync(join(root, 'client', 'openlab.json'), 'utf8');
  assert.doesNotMatch(saved, new RegExp(token));
  assert.deepEqual(await openLab.handle({ action: 'connection' }, AbortSignal.timeout(5_000)), result);
});

function caIssuedLeaves(root: string) {
  const git = join(process.env.ProgramFiles ?? '', 'Git/usr/bin/openssl.exe');
  const openssl = (...args: string[]) => execFileSync(existsSync(git) ? git : 'openssl', args, { stdio: 'ignore' });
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

test('a system-trusted leaf named by a code is pinned on every request that carries the token', async t => {
  const root = mkdtempSync(join(requireTestDataDir(), 'kb-pin-'));
  const { ca, first, second } = caIssuedLeaves(root);
  const roots = getCACertificates('default');
  setDefaultCACertificates([...roots, ca]);
  t.after(() => setDefaultCACertificates(roots));
  const serviceId = randomUUID();
  const authorized: string[] = [];
  let swapAfterInfo = false;
  const server = createServer(first, (req, res) => {
    const json = (value: object) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    if (req.url === '/v1/info') {
      json({ serviceId, version: '0.1.0', giteaVersion: 'synthetic', features: { git: true, branches: true, events: true, maxPushBytes: 1000 } });
      // Another certificate the system also trusts, such as a TLS-inspecting proxy, answers the next connection.
      if (swapAfterInfo) server.setSecureContext(second);
      return;
    }
    if (req.headers.authorization) authorized.push(req.url ?? '');
    if (req.headers.authorization !== 'Bearer ' + token) { res.writeHead(401).end(); return; }
    if (req.url === '/v1/me') json({ username: 'alex-chen' });
    else if (req.url === '/v1/kbs') json({ kbs: [] });
    else res.writeHead(404).end();
  });
  const origin = 'https://127.0.0.1:' + await listen(server);
  t.after(() => close(server));
  const expected = new X509Certificate(first.cert).fingerprint256;
  const code = encodeConnectCode({ origin, serviceId, fingerprint: expected, member: 'alex-chen', token });
  const credentials = memoryCredentials();
  const openLab = new OpenLab(join(root, 'client'), {} as KnowledgeStore, credentials, () => { throw new Error('unused'); }, sourceFailure);
  t.after(() => openLab.stop());
  const signal = () => AbortSignal.timeout(20_000);

  swapAfterInfo = true;
  await assert.rejects(openLab.handle({ action: 'connect', code }, signal()), (error: unknown) =>
    assert.deepEqual(sourceFailure(error), { issue: 'service-fingerprint' }) ?? true);
  assert.deepEqual(authorized, [], 'the token never reaches a different system-trusted leaf');
  assert.equal(credentials.map.size, 0);

  swapAfterInfo = false;
  server.setSecureContext(first);
  const { connection } = await openLab.handle({ action: 'connect', code }, signal()) as { connection: { fingerprint: string } };
  assert.equal(connection.fingerprint, expected);
  assert.match(readFileSync(join(root, 'client', 'openlab.json'), 'utf8'), new RegExp(expected));
  assert.deepEqual(await openLab.handle({ action: 'repositories', serviceId }, signal()), { repositories: [] });
  assert.deepEqual(authorized, ['/v1/me', '/v1/kbs']);

  const pinChanged = (error: unknown) => assert.deepEqual(sourceFailure(error), { issue: 'service-pin-changed' }) ?? true;
  swapAfterInfo = true;
  await assert.rejects(openLab.handle({ action: 'repositories', serviceId }, signal()), pinChanged);
  assert.deepEqual(authorized, ['/v1/me', '/v1/kbs'], 'later requests keep the pin from the code');
  await assert.rejects(openLab.handle({ action: 'repositories', serviceId }, signal()), pinChanged);
  assert.deepEqual(authorized, ['/v1/me', '/v1/kbs']);

  // Signing in again by hand keeps the pin: the other trusted leaf is refused, even when its fingerprint is confirmed.
  const pinned = () => JSON.parse(readFileSync(join(root, 'client', 'openlab.json'), 'utf8')).connections[serviceId].pin;
  const pin = pinned();
  assert.equal(pin.fingerprint, expected);
  const other = new X509Certificate(second.cert).fingerprint256;
  await assert.rejects(openLab.handle({ action: 'connect', url: origin, token }, signal()), pinChanged);
  await assert.rejects(openLab.handle({ action: 'connect', url: origin, token, fingerprint: other, useSystemTrust: true }, signal()),
    pinChanged);
  assert.deepEqual(authorized, ['/v1/me', '/v1/kbs'], 'a manual sign-in never sends the token to another leaf');
  assert.deepEqual(pinned(), pin);

  swapAfterInfo = false;
  server.setSecureContext(first);
  const again = await openLab.handle({ action: 'connect', url: origin, token }, signal()) as { connection: { fingerprint: string } };
  assert.equal(again.connection.fingerprint, expected);
  assert.deepEqual(pinned(), pin, 'the pinned leaf stays pinned after a manual sign-in');
  assert.deepEqual(authorized, ['/v1/me', '/v1/kbs', '/v1/me']);
  swapAfterInfo = true;
  await assert.rejects(openLab.handle({ action: 'repositories', serviceId }, signal()), pinChanged);
  assert.deepEqual(authorized, ['/v1/me', '/v1/kbs', '/v1/me']);
});

test('Git names a pinned public key mismatch as a certificate problem, not an offline server', () => {
  assert.equal(classify("fatal: unable to access 'https://kb.example.test:3180/kb/x.git/': SSL: public key does not match pinned public key"),
    'certificate');
  assert.equal(classify("fatal: unable to access 'https://kb.example.test:3180/kb/x.git/': Failed to connect to kb.example.test port 3180"),
    'offline');
});

test('deploy writes a double-click launcher with the deployed configuration and a script that never prints the code', () => {
  const root = mkdtempSync(join(requireTestDataDir(), 'kb-launch-'));
  const config = loadConfig({ OEP_KB_ROOT: join(root, 'data'), OEP_KB_LAN_HOST: '192.0.2.10', OEP_KB_LAN_PORT: '3190', OEP_KB_INTERNAL_PORT: '3192' });
  writeConnectLauncher(config, root, 'C:\\Synthetic\\node.exe');
  const launcher = readFileSync(join(root, connectLauncher), 'utf8');
  assert.equal(connectLauncher, '產生連線碼.cmd');
  assert.equal(launcher, '@echo off\r\n"%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoProfile -ExecutionPolicy RemoteSigned ' +
    '-File "%~dp0KB-ConnectCode.ps1"\r\n');
  assert.ok(/^[\x20-\x7e\r\n]+$/.test(launcher), 'cmd.exe reads the launcher in the console code page');
  assert.deepEqual(JSON.parse(readFileSync(join(root, 'kb-connect.json'), 'utf8')), { node: 'C:\\Synthetic\\node.exe', env: {
    OEP_KB_ROOT: config.root, OEP_KB_LAN_HOST: '192.0.2.10', OEP_KB_LAN_PORT: '3190', OEP_KB_LAN_ORIGIN: 'https://192.0.2.10:3190',
    OEP_KB_GITEA_PORT: '3181', OEP_KB_INTERNAL_PORT: '3192' } });
  const script = fileURLToPath(new URL('../../scripts/windows/KB-ConnectCode.ps1', import.meta.url));
  const bytes = readFileSync(script);
  assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'Windows PowerShell 5.1 needs a BOM to read the zh-TW text');
  const text = bytes.toString('utf8');
  assert.match(text, /-Verb RunAs/);
  assert.match(text, /@\('member', 'connect-code', \$name\)/);
  assert.match(text, /Set-PrivateClipboard \(\[string\]\$result\.code\)/);
  for (const format of ['ExcludeClipboardContentFromMonitorProcessing', 'CanIncludeInClipboardHistory', 'CanUploadToCloudClipboard']) {
    assert.ok(text.includes("'" + format + "'"), format);
  }
  // Information before issuing, not a confirmation: the script never waits for input between these lines.
  assert.match(text, /'這是新成員。/);
  assert.match(text, /'這會取代 ' \+ \$name \+ ' 目前的權杖，對方需改用新連線碼。/);
  assert.match(text, /\$setting\.Name -cmatch '\^OEP_KB_\[A-Z_\]\+\$'/);
  assert.match(text, /catch \{\s+Write-Host '未取得系統管理員權限/);
  assert.match(text, /catch \{ throw '知識庫服務傳回無效的回應。/, 'a JSON parse error never echoes the server output');
  assert.match(text, /連線碼已複製，請私下傳給 ' \+ \$name \+ '，貼到 OEP 知識庫的『連線碼』欄/);
  for (const line of text.split('\n').filter(line => /Write-(?:Host|Output)|Out-|Tee-/.test(line))) {
    assert.doesNotMatch(line, /\$output|\.code|\$\w*token/i, line);
  }
  const parsed = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "$e = $null; [void][System.Management.Automation.Language.Parser]::ParseFile('" + script + "', [ref]$null, [ref]$e); $e.Count"],
  { encoding: 'utf8', windowsHide: true });
  assert.equal(parsed.trim(), '0');
});
