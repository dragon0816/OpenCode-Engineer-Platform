import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID, X509Certificate } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer } from 'node:https';
import { createServer as createTcpServer, type Socket } from 'node:net';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { marketplaceAuthPath } from '../../packages/contracts/src/kb-server.ts';
import { OpenLabClient, safeDetail, ServiceFailure } from '../../apps/adapter/src/knowledge-sources/openlab-client.ts';
import { OpenLab, type MarketplaceTickets } from '../../apps/adapter/src/knowledge-sources/openlab.ts';
import { reportSourceFailure, sourceFailure } from '../../apps/adapter/src/knowledge-sources/service.ts';
import type { KnowledgeStore } from '../../packages/knowledge/src/store.ts';
import { close, listen, reservePorts } from '../fixtures/knowledge/kb-server.ts';
import { memoryCredentials } from '../fixtures/knowledge/openlab.ts';
import { requireTestDataDir } from '../test-data-guard.ts';

// Every step from the certificate probe to /v1/me maps to its own code, with the address, port and step OEP tried
// (owner request 2026-12-11: a timeout showed only 「無法完成知識庫來源操作。」). Only loopback and documentation
// addresses are used.
const actor = 'Synthetic.Member';
const member = 'mp-synthetic-member-0a1b2c3d';

const openssl = (...args: string[]) => {
  const git = join(process.env.ProgramFiles ?? '', 'Git/usr/bin/openssl.exe');
  execFileSync(existsSync(git) ? git : 'openssl', args, { stdio: 'ignore' });
};

/** A self-signed leaf; `san` defaults to the loopback address the tests connect to. */
function selfSigned(root: string, name: string, san = 'IP:127.0.0.1', subject = '/CN=localhost') {
  const key = join(root, name + '.key');
  const cert = join(root, name + '.pem');
  openssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '2', '-subj', subject,
    '-addext', 'subjectAltName=' + san, '-addext', 'basicConstraints=critical,CA:FALSE');
  return { key: readFileSync(key), cert: readFileSync(cert, 'utf8') };
}

/** A synthetic KB server whose exchange and /v1/me replies can be set per test. */
async function fakeServer(t: TestContext, tls: { key: Buffer; cert: string }) {
  const serviceId = randomUUID();
  const tokens = new Set<string>();
  const state = { exchange: 200, exchangeError: 'synthetic refusal', me: 200, meError: undefined as string | undefined, infoHtml: false };
  const server = createServer(tls, async (req: IncomingMessage, res: ServerResponse) => {
    const json = (value: object, status = 200) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    for await (const _ of req) { /* drain */ }
    if (req.url === '/v1/info' && state.infoHtml) {
      res.writeHead(200, { 'Content-Type': 'text/html' }).end('<html>synthetic proxy page</html>');
    } else if (req.url === '/v1/info') {
      json({ serviceId, version: '0.1.0', giteaVersion: 'synthetic', features: { git: true, branches: true, events: true, maxPushBytes: 1000 } });
    } else if (req.url === marketplaceAuthPath) {
      if (state.exchange !== 200) { json({ error: state.exchangeError }, state.exchange); return; }
      const token = randomBytes(20).toString('hex');
      tokens.add(token);
      json({ actor, username: member, token, expiresAt: new Date(Date.now() + 3_600_000).toISOString() });
    } else if (req.url === '/v1/me') {
      if (state.me !== 200) { json({ error: state.meError ?? 'A valid member token is required.' }, state.me); return; }
      json({ username: member });
    } else res.writeHead(404).end();
  });
  const port = await listen(server);
  t.after(() => close(server));
  return { server, port, origin: 'https://127.0.0.1:' + port, state, tokens };
}

const signedIn: MarketplaceTickets = async () => ({ ticket: 'identity-' + randomBytes(8).toString('hex') + ':' + randomBytes(32).toString('base64url'), actor });

function openLab(t: TestContext, root: string, tickets: MarketplaceTickets | null = signedIn) {
  const lab = new OpenLab(root, {} as KnowledgeStore, memoryCredentials(), () => { throw new Error('unused'); }, sourceFailure);
  if (tickets) lab.useMarketplace(tickets);
  t.after(() => lab.stop());
  return lab;
}

/** Checks the page-facing failure: its code, the address and port tried, the step, and optionally the server's reply. */
function failure(issue: string, step: string, port: number, address = '127.0.0.1', detail?: string) {
  return (error: unknown) => {
    assert(error instanceof ServiceFailure, 'a ServiceFailure, not ' + String(error));
    const result = sourceFailure(error) as Record<string, unknown>;
    assert.equal(result.issue, issue);
    assert.equal(result.step, step);
    assert.equal(result.address, address);
    assert.equal(result.port, port);
    if (detail !== undefined) assert.equal(result.detail, detail);
    return true;
  };
}

const quickly = () => AbortSignal.timeout(20_000);

test('a closed port is refused, a silent listener times out and an unknown name is a DNS failure, each with the address', async t => {
  const root = mkdtempSync(join(requireTestDataDir(), 'kb-err-'));
  const lab = openLab(t, join(root, 'client'));
  const [closed] = await reservePorts(1);
  await assert.rejects(lab.handle({ action: 'connect', url: '127.0.0.1:' + closed }, quickly()), failure('service-refused', 'info', closed));

  // A listener that accepts the connection and never answers, like a firewall that drops packets after the SYN.
  const sockets = new Set<Socket>();
  const silent = createTcpServer(socket => { sockets.add(socket); socket.on('error', () => {}); });
  const port = await listen(silent);
  t.after(() => { for (const socket of sockets) socket.destroy(); silent.close(); });
  const previous = process.env.OEP_KB_CONNECT_TIMEOUT_MS;
  const restore = () => { if (previous === undefined) delete process.env.OEP_KB_CONNECT_TIMEOUT_MS; else process.env.OEP_KB_CONNECT_TIMEOUT_MS = previous; };
  process.env.OEP_KB_CONNECT_TIMEOUT_MS = '300';
  t.after(restore);
  const started = Date.now();
  try {
    await assert.rejects(lab.handle({ action: 'connect', url: '127.0.0.1:' + port }, quickly()), failure('service-timeout', 'info', port));
  } finally { restore(); }
  assert(Date.now() - started < 10_000, 'the injected time limit applies');
  // The checks below use the normal limits, so a slow name lookup under load is not taken for a timeout.

  // The person's own Stop stays a cancellation, not a timeout.
  const stop = new AbortController();
  const cancelled = lab.handle({ action: 'connect', url: '127.0.0.1:' + port }, stop.signal);
  setTimeout(() => stop.abort(), 50);
  await assert.rejects(cancelled, (error: unknown) => assert.deepEqual(sourceFailure(error), { issue: 'git-cancelled' }) ?? true);
  // A time limit that ran out without an address attached is still a timeout, never the generic message.
  assert.deepEqual(sourceFailure(new DOMException('The operation was aborted due to timeout', 'TimeoutError')), { issue: 'service-timeout' });

  // .invalid never resolves (RFC 6761).
  await assert.rejects(lab.handle({ action: 'connect', url: 'kb-server.invalid' }, quickly()),
    failure('service-dns', 'info', 3180, 'kb-server.invalid'));
});

test('a certificate for another address and a changed pinned certificate have their own codes', async t => {
  const root = mkdtempSync(join(requireTestDataDir(), 'kb-err-'));
  // The certificate names a documentation address, but OEP connects to loopback.
  const other = await fakeServer(t, selfSigned(root, 'other', 'IP:192.0.2.10', '/CN=kb.example.test'));
  const lab = openLab(t, join(root, 'client'));
  await assert.rejects(lab.handle({ action: 'connect', url: other.origin }, quickly()), failure('service-certificate', 'connect', other.port));

  // A client pinned to the first leaf meets a second one.
  const first = selfSigned(root, 'first');
  const second = selfSigned(root, 'second');
  const pinned = await fakeServer(t, first);
  assert.equal((await new OpenLabClient(pinned.origin, '', first.cert).info(quickly())).version, '0.1.0');
  pinned.server.setSecureContext(second);
  await assert.rejects(new OpenLabClient(pinned.origin, '', first.cert).info(quickly()), failure('service-pin-changed', 'info', pinned.port));
  // A connection pinned by fingerprint only (a system-trusted leaf) that now meets an untrusted self-signed one is a
  // changed pin too, also for later requests that do not go through the connect flow.
  const fingerprint = new X509Certificate(first.cert).fingerprint256;
  await assert.rejects(new OpenLabClient(pinned.origin, '', undefined, fingerprint).info(quickly()), failure('service-pin-changed', 'info', pinned.port));
});

test('an answer that is not the expected JSON names the address and the step', async t => {
  const root = mkdtempSync(join(requireTestDataDir(), 'kb-err-'));
  const tls = selfSigned(root, 'leaf');
  const service = await fakeServer(t, tls);
  service.state.infoHtml = true;
  await assert.rejects(new OpenLabClient(service.origin, '', tls.cert).info(quickly()), failure('service-protocol', 'info', service.port));
});

test('each sign-in step names where it stopped: Marketplace ticket, token exchange and /v1/me', async t => {
  const root = mkdtempSync(join(requireTestDataDir(), 'kb-err-'));
  const service = await fakeServer(t, selfSigned(root, 'leaf'));
  const connect = (lab: OpenLab) => lab.handle({ action: 'connect', url: service.origin }, quickly());

  // OEP is not signed in to the Marketplace, or the Marketplace cannot be reached: the KB server itself was reachable.
  await assert.rejects(connect(openLab(t, join(root, 'none'), null)), failure('service-marketplace-sign-in', 'marketplace-ticket', service.port));
  const signedOut = openLab(t, join(root, 'out'), async () => { throw Object.assign(new Error('synthetic'), { detail: { code: 'share-sign-in-required' } }); });
  await assert.rejects(connect(signedOut), failure('service-marketplace-sign-in', 'marketplace-ticket', service.port));
  const unreachable = openLab(t, join(root, 'offline'), async () => { throw new Error('synthetic Marketplace is unreachable'); });
  await assert.rejects(connect(unreachable), failure('service-marketplace-offline', 'marketplace-ticket', service.port));

  // The KB server refuses the Marketplace sign-in; its own short error text comes along.
  const lab = openLab(t, join(root, 'client'));
  for (const [status, issue] of [[401, 'service-marketplace-session'], [403, 'service-marketplace-account'],
    [421, 'service-marketplace-address'], [501, 'service-marketplace-unconfigured']] as const) {
    service.state.exchange = status;
    service.state.exchangeError = status === 421 ? 'This KB server signs in at its configured address https://192.0.2.10:3180. Connect with that address.' :
      'synthetic refusal';
    await assert.rejects(connect(lab), failure(issue, 'marketplace-exchange', service.port, '127.0.0.1', service.state.exchangeError));
  }
  // Other server errors carry the server's text when it is safe, and never a token-like value.
  service.state.exchange = 503;
  service.state.exchangeError = 'Gitea is restarting. Retry shortly.';
  await assert.rejects(connect(lab), failure('service-offline', 'marketplace-exchange', service.port, '127.0.0.1', 'Gitea is restarting. Retry shortly.'));
  service.state.exchangeError = 'token ' + randomBytes(20).toString('hex') + ' is wrong';
  await assert.rejects(connect(lab), (error: unknown) => failure('service-offline', 'marketplace-exchange', service.port)(error) &&
    !('detail' in sourceFailure(error)));
  service.state.exchange = 200;

  // The token from the exchange is refused at /v1/me: the sign-in was refused or has expired.
  for (const status of [401, 403]) {
    service.state.me = status;
    await assert.rejects(connect(lab), failure('service-auth', 'member', service.port, '127.0.0.1', 'A valid member token is required.'));
  }
  service.state.me = 200;
  const connected = await connect(lab) as { connection: { username: string } };
  assert.equal(connected.connection.username, member);
});

test('an unexpected local error still names the address and step, and each failure writes one log line without secrets', async t => {
  const root = mkdtempSync(join(requireTestDataDir(), 'kb-err-'));
  const service = await fakeServer(t, selfSigned(root, 'leaf'));
  // The saved-connection folder is a file, so saving the connection fails with an ordinary file-system error.
  const blocked = join(root, 'blocked');
  writeFileSync(blocked, 'not a folder');
  const lab = openLab(t, blocked);
  await assert.rejects(lab.handle({ action: 'connect', url: service.origin }, quickly()), (error: unknown) =>
    failure('service-failed', 'request', service.port)(error) && typeof (sourceFailure(error) as Record<string, unknown>).detail === 'string');

  const lines: string[] = [];
  const warn = console.warn;
  console.warn = (...args: unknown[]) => { lines.push(args.join(' ')); };
  try {
    const [closed] = await reservePorts(1);
    const result = await openLab(t, join(root, 'log')).handle({ action: 'connect', url: '127.0.0.1:' + closed }, quickly()).catch(reportSourceFailure);
    assert.equal((result as { issue: string }).issue, 'service-refused');
    reportSourceFailure(new TypeError('secret-looking message 0123456789abcdef0123456789abcdef01234567'));
  } finally { console.warn = warn; }
  assert.equal(lines.length, 2, 'one line per failed request');
  assert.match(lines[0], /^Knowledge source request failed: code=service-refused step=info address=127\.0\.0\.1:\d+$/);
  assert.equal(lines[1], 'Knowledge source request failed: code=operation-failed error=TypeError');
  for (const token of service.tokens) assert(!lines.join('\n').includes(token));
});

test('only short, printable server errors without credential-like values are shown', () => {
  assert.equal(safeDetail(JSON.stringify({ error: 'Gitea is restarting. Retry shortly.' })), 'Gitea is restarting. Retry shortly.');
  assert.equal(safeDetail(JSON.stringify({ error: '  Too   many\nattempts. ' })), 'Too many attempts.');
  for (const unsafe of [JSON.stringify({ error: 'x'.repeat(301) }), JSON.stringify({ error: 'key ' + 'A1b2'.repeat(10) }),
    JSON.stringify({ error: 'path %2e%2e' }), JSON.stringify({ error: '中文' }), JSON.stringify({ error: 42 }), JSON.stringify({}),
    'not json', JSON.stringify(null), JSON.stringify({ error: '' })]) assert.equal(safeDetail(unsafe), undefined, unsafe);
});
