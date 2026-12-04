import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { connect, createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { createInterface } from 'node:readline';
import { test, type TestContext } from 'node:test';
import {
  directRoute, NetworkError, openTunnel, parseProxyList, proxyBypassed, proxyPlan, routeFor, windowsSystemNetwork,
  type ProxyAuthenticator, type ProxyRoute, type SystemNetwork,
} from '../../apps/adapter/src/opencode/system-proxy.ts';
import { WebReadError, webReader, webReadIssue } from '../../apps/adapter/src/opencode/web-read.ts';
import { searchToolFailure, searchUnavailableAdvice } from '../../apps/adapter/src/opencode/web-search.ts';
import { pythonHelper } from '../../apps/launcher/src/paths.ts';
import { policyProxy } from '../../apps/launcher/src/web-edge.ts';

const loopback = [127, 0, 0, 1].join('.');
const publicIP = [8, 8, 8, 8].join('.');
const basicUser = 'synthetic-user';
const basicPassword = 'synthetic-pass';
const basicToken = Buffer.from(`${basicUser}:${basicPassword}`).toString('base64');

type Logged = { method: string; target: string; authorization?: string; connection: number };
type Upstream = { port: number; log: Logged[] };

/**
 * A synthetic corporate proxy. CONNECT tunnels go to local servers named in sites; absolute-form GETs are answered from
 * pages. auth 'basic' asks every request for Basic credentials; 'ntlm' runs a connection-bound three-step exchange
 * shaped like NTLM. refuse maps a target to the status the proxy answers instead.
 */
async function upstreamProxy(t: TestContext, options: { sites?: Record<string, number>; pages?: Record<string, string>;
  auth?: 'basic' | 'ntlm'; refuse?: Record<string, { status: number; headers?: Record<string, string> }> }): Promise<Upstream> {
  const log: Logged[] = [];
  let connections = 0;
  const server = createServer(socket => {
    const id = ++connections;
    let buffer = Buffer.alloc(0);
    let stage = 0;
    let authenticated = false;
    socket.on('error', () => {});
    const reply = (status: number, reason: string, headers: Record<string, string> = {}, body = '') => {
      socket.write(`HTTP/1.1 ${status} ${reason}\r\n${Object.entries({ 'Content-Length': String(Buffer.byteLength(body)), ...headers })
        .map(([name, value]) => `${name}: ${value}\r\n`).join('')}\r\n${body}`);
    };
    const data = (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (let end = buffer.indexOf('\r\n\r\n'); end >= 0; end = buffer.indexOf('\r\n\r\n')) {
        const [line, ...lines] = buffer.subarray(0, end).toString('latin1').split('\r\n');
        buffer = buffer.subarray(end + 4);
        const [method, target] = line.split(' ');
        const headers = Object.fromEntries(lines.map(entry => [entry.slice(0, entry.indexOf(':')).toLowerCase(),
          entry.slice(entry.indexOf(':') + 1).trim()]));
        const authorization = headers['proxy-authorization'];
        log.push({ method, target, ...(authorization && { authorization }), connection: id });
        if (options.auth === 'basic' && authorization !== 'Basic ' + basicToken) {
          reply(407, 'Proxy Authentication Required', { 'Proxy-Authenticate': 'Basic realm="synthetic"' });
          continue;
        }
        if (options.auth === 'ntlm' && !authenticated) {
          if (authorization === 'NTLM type1' && stage === 0) {
            stage = 1;
            reply(407, 'Proxy Authentication Required', { 'Proxy-Authenticate': `NTLM challenge${id}` });
          } else if (authorization === `NTLM type3-challenge${id}` && stage === 1) authenticated = true;
          else {
            stage = 0;
            reply(407, 'Proxy Authentication Required', { 'Proxy-Authenticate': 'NTLM' });
          }
          if (!authenticated) continue;
        }
        const refusal = options.refuse?.[target];
        if (refusal) { reply(refusal.status, 'Refused', refusal.headers); continue; }
        if (method === 'CONNECT') {
          const port = options.sites?.[target];
          if (!port) { reply(502, 'Bad Gateway'); continue; }
          socket.off('data', data);
          const site = connect({ host: loopback, port }, () => {
            socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
            if (buffer.length) site.write(buffer);
            socket.pipe(site);
            site.pipe(socket);
          });
          site.on('error', () => socket.destroy());
          return;
        }
        const page = options.pages?.[target];
        if (method === 'HEAD') reply(page === undefined ? 404 : 200, 'Synthetic', { 'Content-Type': 'text/html' });
        else if (page === undefined) reply(404, 'Not Found');
        else reply(200, 'OK', { 'Content-Type': 'text/html; charset=utf-8' }, page);
      }
    };
    socket.on('data', data);
  });
  server.listen(0, loopback);
  await once(server, 'listening');
  t.after(() => closeServer(server));
  return { port: (server.address() as AddressInfo).port, log };
}

async function closeServer(server: Server) {
  await new Promise<void>(resolve => server.close(() => resolve()));
}

async function echoServer(t: TestContext) {
  const sockets = new Set<Socket>();
  const server = createServer(socket => { sockets.add(socket); socket.on('error', () => {}); socket.pipe(socket); });
  server.listen(0, loopback);
  await once(server, 'listening');
  t.after(() => { for (const socket of sockets) socket.destroy(); return closeServer(server); });
  return (server.address() as AddressInfo).port;
}

/** A closed loopback port: nothing listens there. */
async function closedPort() {
  const server = createServer();
  server.listen(0, loopback);
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  await closeServer(server);
  return port;
}

const basicAuth: ProxyAuthenticator = {
  schemes: ['Basic'],
  begin: scheme => scheme === 'Basic' ? { step: async () => basicToken, close() {} } : undefined,
};
const fakeNtlm: ProxyAuthenticator = {
  schemes: ['Negotiate', 'NTLM'],
  begin: scheme => scheme === 'NTLM' ? { step: async challenge => challenge ? 'type3-' + challenge : 'type1', close() {} } : undefined,
};

/** A synthetic PAC script: names under .example.invalid go through the proxy, "direct." names and the rest go direct. */
function pacNetwork(port: number, auth?: ProxyAuthenticator): SystemNetwork & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked, ...(auth && { auth }),
    resolve: async url => {
      asked.push(url.origin);
      const answer = url.hostname.endsWith('.example.invalid') && !url.hostname.startsWith('direct.') ?
        `PROXY ${loopback}:${port}; DIRECT` : 'DIRECT';
      return routeFor(url, { auto: { detect: true } }, answer);
    },
  };
}

const notFound = () => Object.assign(new Error('not found'), { code: 'ENOTFOUND' });
/** The local DNS knows nothing about public names, as on a proxy-only company network, except two test names. */
const companyDNS = async (host: string) => {
  if (host === 'rebind.example.invalid') return [loopback];
  if (host === 'pinned.example.invalid') return [publicIP];
  throw notFound();
};

async function readHead(socket: Socket) {
  let buffer = '';
  for await (const chunk of socket) {
    buffer += chunk.toString('latin1');
    const end = buffer.indexOf('\r\n\r\n');
    if (end >= 0) return { status: Number(buffer.slice(9, 12)), rest: buffer.slice(end + 4) };
  }
  return { status: 0, rest: '' };
}

async function connectThrough(port: number, target: string) {
  const socket = connect({ host: loopback, port });
  await once(socket, 'connect');
  socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`);
  socket.pause();
  const iterator = socket[Symbol.asyncIterator]();
  let buffer = '';
  for (;;) {
    const { value, done } = await iterator.next();
    if (done) return { socket, status: 0 };
    buffer += value.toString('latin1');
    if (buffer.includes('\r\n\r\n')) return { socket, status: Number(buffer.slice(9, 12)), iterator };
  }
}

test('proxy lists, bypass rules and the Windows or Edge settings choose the route Edge would use', () => {
  assert.deepEqual(parseProxyList('proxy.example.invalid:8080', 'https'), [{ host: 'proxy.example.invalid', port: 8080 }]);
  assert.deepEqual(parseProxyList('PROXY a.example.invalid:3128; PROXY b.example.invalid:3128; DIRECT', 'http'),
    [{ host: 'a.example.invalid', port: 3128 }, { host: 'b.example.invalid', port: 3128 }]);
  assert.equal(parseProxyList('DIRECT', 'https'), 'direct');
  assert.equal(parseProxyList('', 'https'), 'direct');
  assert.deepEqual(parseProxyList('http=h.example.invalid:80;https=s.example.invalid:443', 'https'), [{ host: 's.example.invalid', port: 443 }]);
  assert.equal(parseProxyList('http=h.example.invalid:80', 'https'), 'direct');
  assert.deepEqual(parseProxyList('http://edge.example.invalid:8000', 'https'), [{ host: 'edge.example.invalid', port: 8000 }]);
  assert.equal(parseProxyList('SOCKS s.example.invalid:1080', 'https'), 'direct');

  assert.equal(proxyBypassed('intranet', '<local>'), true);
  assert.equal(proxyBypassed('www.example.invalid', '<local>'), false);
  assert.equal(proxyBypassed('wiki.corp.example.invalid', '*.corp.example.invalid;10.*'), true);
  assert.equal(proxyBypassed([10, 1, 2, 3].join('.'), '*.corp.example.invalid;10.*'), true);
  assert.equal(proxyBypassed('localhost', ''), true);
  assert.equal(proxyBypassed(loopback, ''), true);

  assert.deepEqual(proxyPlan({ autoDetect: true, autoConfigUrl: 'http://wpad.example.invalid/proxy.pac', proxy: 'p.example.invalid:80' }),
    { auto: { detect: true, pac: 'http://wpad.example.invalid/proxy.pac' }, fixed: { proxy: 'p.example.invalid:80' } });
  assert.deepEqual(proxyPlan({ proxy: 'p.example.invalid:80', edge: { mode: 'direct' } }), {});
  assert.deepEqual(proxyPlan({ edge: { settings: JSON.stringify({ ProxyMode: 'fixed_servers', ProxyServer: 'e.example.invalid:9',
    ProxyBypassList: '*.corp.example.invalid' }) } }), { fixed: { proxy: 'e.example.invalid:9', bypass: '*.corp.example.invalid' } });
  assert.deepEqual(proxyPlan({ edge: { mode: 'pac_script', pacUrl: 'http://pac.example.invalid/p.pac' } }),
    { auto: { pac: 'http://pac.example.invalid/p.pac', detect: false } });
  assert.deepEqual(proxyPlan({}), {});

  const plan = proxyPlan({ autoDetect: true, proxy: 'fixed.example.invalid:8080', bypass: '<local>' });
  const site = new URL('https://www.example.invalid/');
  assert.deepEqual(routeFor(site, plan, 'pac.example.invalid:3128'), { kind: 'proxy', servers: [{ host: 'pac.example.invalid', port: 3128 }] });
  assert.deepEqual(routeFor(site, plan, 'DIRECT'), directRoute);
  // When the PAC or WPAD step fails, the static proxy still applies, as in WinINet.
  assert.deepEqual(routeFor(site, plan), { kind: 'proxy', servers: [{ host: 'fixed.example.invalid', port: 8080 }] });
  assert.deepEqual(routeFor(new URL('http://intranet/'), plan), directRoute);
  // This computer is never sent to a proxy.
  assert.deepEqual(routeFor(new URL(`http://${loopback}:9/`), plan, 'pac.example.invalid:3128'), directRoute);
});

test('a CONNECT tunnel goes through the proxy, answers Basic and connection-bound challenges and classifies refusals', async t => {
  const echo = await echoServer(t);
  const sites = { 'echo.example.invalid:443': echo };
  const refuse = { 'blocked.example.invalid:443': { status: 403 }, 'down.example.invalid:443': { status: 504 },
    'nxdomain.example.invalid:443': { status: 503, headers: { 'X-Squid-Error': 'ERR_DNS_FAIL 0' } } };
  const open = await upstreamProxy(t, { sites, refuse });
  const basic = await upstreamProxy(t, { sites, auth: 'basic' });
  const ntlm = await upstreamProxy(t, { sites, auth: 'ntlm' });
  const signal = AbortSignal.timeout(20_000);
  const roundTrip = async (socket: Socket) => {
    // A tunnel comes back paused so that no byte is lost before its consumer attaches.
    socket.resume();
    socket.write('ping');
    const [reply] = await once(socket, 'data');
    socket.destroy();
    return String(reply);
  };
  const server = (port: number) => [{ host: loopback, port }];

  assert.equal(await roundTrip(await openTunnel(server(open.port), 'echo.example.invalid', 443, undefined, signal)), 'ping');
  assert.equal(await roundTrip(await openTunnel(server(basic.port), 'echo.example.invalid', 443, basicAuth, signal)), 'ping');
  assert.deepEqual(basic.log.map(entry => entry.authorization), [undefined, 'Basic ' + basicToken]);
  assert.equal(await roundTrip(await openTunnel(server(ntlm.port), 'echo.example.invalid', 443, fakeNtlm, signal)), 'ping');
  // NTLM authenticates the connection, so every step must stay on the same one.
  assert.deepEqual(ntlm.log.map(entry => [entry.authorization, entry.connection]),
    [[undefined, 1], ['NTLM type1', 1], ['NTLM type3-challenge1', 1]]);

  const issue = (promise: Promise<unknown>) => promise.then(() => 'connected', (error: unknown) =>
    error instanceof NetworkError ? error.issue : String(error));
  assert.equal(await issue(openTunnel(server(basic.port), 'echo.example.invalid', 443, undefined, signal)), 'proxy-auth');
  assert.equal(await issue(openTunnel(server(ntlm.port), 'echo.example.invalid', 443, basicAuth, signal)), 'proxy-auth');
  const wrong: ProxyAuthenticator = { schemes: ['Basic'], begin: () => ({ step: async () => 'd3Jvbmc6d3Jvbmc=', close() {} }) };
  assert.equal(await issue(openTunnel(server(basic.port), 'echo.example.invalid', 443, wrong, signal)), 'proxy-auth');
  assert.equal(await issue(openTunnel(server(open.port), 'blocked.example.invalid', 443, undefined, signal)), 'proxy-blocked');
  assert.equal(await issue(openTunnel(server(open.port), 'down.example.invalid', 443, undefined, signal)), 'proxy-upstream');
  assert.equal(await issue(openTunnel(server(open.port), 'nxdomain.example.invalid', 443, undefined, signal)), 'dns');
  const closed = await closedPort();
  assert.equal(await issue(openTunnel(server(closed), 'echo.example.invalid', 443, undefined, signal)), 'proxy-unreachable');
  // An unreachable proxy moves on to the next proxy of a PAC answer.
  assert.equal(await roundTrip(await openTunnel([...server(closed), ...server(open.port)], 'echo.example.invalid', 443, undefined, signal)), 'ping');
});

test('model web reads go through the PAC-chosen proxy, keep the loopback block and name the network failure', async t => {
  const page = `<html><head><title>Proxied page</title></head><body><article><h1>Proxied page</h1><p>${
    'Synthetic page served only by the company proxy. '.repeat(20)}</p></article></body></html>`;
  const pages = { 'http://site.example.invalid/page': page, 'http://basic.example.invalid/page': page };
  const proxy = await upstreamProxy(t, { pages, refuse: {
    'http://squid-blocked.example.invalid/page': { status: 403, headers: { 'X-Squid-Error': 'ERR_ACCESS_DENIED 0' } } } });
  const network = pacNetwork(proxy.port);
  const read = webReader(companyDNS, async () => assert.fail('A proxied read must not connect directly'), undefined, companyDNS, network);
  const signal = AbortSignal.timeout(30_000);
  const authorize = () => {};

  const result = await read('http://site.example.invalid/page', signal, authorize);
  assert.equal(result.title, 'Proxied page');
  assert.match(result.text, /served only by the company proxy/);
  assert.deepEqual(proxy.log.map(entry => entry.target), ['http://site.example.invalid/page']);

  const failure = (value: string, reader = read) => reader(value, signal, authorize).then(() => 'read', (error: unknown) =>
    error instanceof WebReadError ? error.message : String(error));
  // A name whose local answer is this computer stays blocked, even though the proxy would resolve it.
  assert.equal(await failure('http://rebind.example.invalid/page'), 'web-read-public-url-required');
  assert.equal(await failure(`http://${loopback}:9/page`), 'web-read-public-url-required');
  assert.deepEqual(proxy.log.map(entry => entry.target), ['http://site.example.invalid/page']);
  assert.equal(await failure('http://squid-blocked.example.invalid/page'), 'web-read-proxy-blocked');

  // A proxy on this computer receives the checked address rather than the name.
  await read('http://pinned.example.invalid/page', signal, authorize).catch(() => {});
  assert.equal(proxy.log.at(-1)?.target, `http://${publicIP}/page`);

  const basic = await upstreamProxy(t, { pages, auth: 'basic' });
  assert.equal(await failure('http://basic.example.invalid/page', webReader(companyDNS, undefined, undefined, companyDNS,
    pacNetwork(basic.port))), 'web-read-proxy-auth');
  const authenticated = await webReader(companyDNS, undefined, undefined, companyDNS, pacNetwork(basic.port, basicAuth))(
    'http://basic.example.invalid/page', signal, authorize);
  assert.equal(authenticated.title, 'Proxied page');

  const closed = await closedPort();
  const unreachable = webReader(companyDNS, undefined, undefined, companyDNS, pacNetwork(closed));
  assert.equal(await failure('http://site.example.invalid/page', unreachable), 'web-read-proxy-unreachable');
  // Without a proxy for the name, a local DNS failure is reported as DNS.
  assert.equal(await failure('http://direct.example.invalid/page'), 'web-read-dns');
  assert.equal(webReadIssue(new WebReadError('web-read-proxy-auth')), 'proxy-auth');
  assert.equal(webReadIssue(new WebReadError('web-read-dns')), 'dns');
});

test('the browser proxy checks the target first, then tunnels through the system proxy and records why a connection failed', async t => {
  const echo = await echoServer(t);
  const page = '<title>Plain HTTP through the proxy</title>';
  const upstream = await upstreamProxy(t, { sites: { 'echo.example.invalid:443': echo },
    refuse: { 'blocked.example.invalid:443': { status: 403 }, 'down.example.invalid:443': { status: 502 } } });
  const ntlm = await upstreamProxy(t, { sites: { 'echo.example.invalid:443': echo }, auth: 'ntlm' });
  const basic = await upstreamProxy(t, { pages: { 'http://site.example.invalid/page': page }, auth: 'basic' });
  const blocked: string[] = [];
  const direct = (address: string, port: number) => connect({ host: address, port });
  const start = async (network: SystemNetwork) => {
    const proxy = policyProxy(companyDNS, direct, direct, url => blocked.push(url), network);
    const port = await proxy.listen();
    proxy.begin('public');
    t.after(() => proxy.close());
    return { proxy, port };
  };
  const { proxy, port } = await start(pacNetwork(upstream.port));

  const tunnel = await connectThrough(port, 'echo.example.invalid:443');
  assert.equal(tunnel.status, 200);
  tunnel.socket.write('ping');
  assert.equal(String((await tunnel.iterator!.next()).value), 'ping');
  tunnel.socket.destroy();
  assert.deepEqual(upstream.log.map(entry => entry.target), ['echo.example.invalid:443']);

  // This computer stays out of reach, by address and by a name that resolves to it, and the proxy is not asked.
  for (const target of [`${loopback}:${echo}`, 'rebind.example.invalid:443', 'localhost:443']) {
    const refused = await connectThrough(port, target);
    assert.equal(refused.status, 403, target);
    refused.socket.destroy();
  }
  assert.equal(blocked.length, 3);
  assert.deepEqual(upstream.log.map(entry => entry.target), ['echo.example.invalid:443']);

  for (const [host, issue] of [['blocked.example.invalid', 'proxy-blocked'], ['down.example.invalid', 'proxy-upstream']] as const) {
    const failed = await connectThrough(port, host + ':443');
    assert.equal(failed.status, 502);
    failed.socket.destroy();
    assert.equal(proxy.issue(host), issue);
  }
  // Without a proxy for the name, a name the local DNS cannot resolve is a DNS failure.
  const missing = await connectThrough(port, 'direct.example.invalid:443');
  assert.equal(missing.status, 502);
  missing.socket.destroy();
  assert.equal(proxy.issue('direct.example.invalid'), 'dns');
  assert.equal(blocked.length, 3);

  const signed = await start(pacNetwork(ntlm.port, fakeNtlm));
  const authenticated = await connectThrough(signed.port, 'echo.example.invalid:443');
  assert.equal(authenticated.status, 200);
  authenticated.socket.destroy();
  assert.deepEqual(ntlm.log.map(entry => entry.authorization), [undefined, 'NTLM type1', 'NTLM type3-challenge1']);

  // Plain HTTP goes in absolute form. A proxy that asks for credentials gets an authenticated connection on the retry.
  const plain = await start(pacNetwork(basic.port, basicAuth));
  const body = await new Promise<{ status?: number; text: string }>((resolve, reject) => {
    const request = httpRequest({ host: loopback, port: plain.port, path: 'http://site.example.invalid/page',
      headers: { host: 'site.example.invalid' } }, async response => {
      let text = '';
      for await (const chunk of response) text += chunk;
      resolve({ status: response.statusCode, text });
    });
    request.once('error', reject);
    request.end();
  });
  assert.deepEqual(body, { status: 200, text: page });
  assert.deepEqual(basic.log.map(entry => [entry.method, entry.authorization]), [
    ['GET', undefined], ['HEAD', undefined], ['HEAD', 'Basic ' + basicToken], ['GET', 'Basic ' + basicToken]]);
});

test('a failed search tells the model to answer without searching again in this turn', () => {
  const failure = searchToolFailure('proxy-unreachable');
  assert.equal(failure.searchIssue, 'proxy-unreachable');
  assert.ok(failure.message.endsWith(searchUnavailableAdvice));
  assert.match(failure.message, /proxy/);
  assert.ok(!searchToolFailure('no-results').message.includes(searchUnavailableAdvice));
});

test('the Windows proxy client lazily resolves and caches the helper’s PAC route', async t => {
  let starts = 0;
  const network = windowsSystemNetwork(() => {
    starts++;
    return spawn(process.execPath, ['-e', `
      const lines = require('node:readline').createInterface({ input: process.stdin });
      console.log(JSON.stringify({ ready: true }));
      lines.on('line', line => {
        const { id, op, url } = JSON.parse(line);
        if (op === 'config') console.log(JSON.stringify({ id, autoDetect: true }));
        if (op === 'auto' && url === 'https://www.example.invalid/') {
          console.log(JSON.stringify({ id, list: 'PROXY proxy.example.invalid:8080' }));
        }
      });
    `], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  });
  t.after(() => network.close());
  const signal = AbortSignal.timeout(5000);
  assert.deepEqual(await network.resolve(new URL(`http://${loopback}:9/`), signal), directRoute);
  assert.equal(starts, 0);
  const route: ProxyRoute = { kind: 'proxy', servers: [{ host: 'proxy.example.invalid', port: 8080 }] };
  assert.deepEqual(await network.resolve(new URL('https://www.example.invalid/'), signal), route);
  assert.deepEqual(await network.resolve(new URL('https://www.example.invalid/elsewhere'), signal), route);
  assert.equal(starts, 1);
});

test('Windows signs proxy challenges with the current account', { skip: process.platform !== 'win32' }, async t => {
  const network = windowsSystemNetwork();
  t.after(() => network.close());
  const signal = AbortSignal.timeout(30_000);
  const session = network.auth!.begin('NTLM', { host: 'proxy.example.invalid', port: 8080 });
  assert.ok(session);
  const token = await session.step('', signal);
  session.close();
  // The first NTLM message: the signature and message type 1.
  assert.equal(Buffer.from(token, 'base64').subarray(0, 12).toString('latin1'), 'NTLMSSP\0\x01\0\0\0');
  assert.equal(network.auth!.begin('Basic', { host: 'proxy.example.invalid', port: 8080 }), undefined);
});

// OEP 1.0.45 shipped a program of its own for this (oep-system-proxy.exe), and Windows PowerShell compiled the same C#
// where it was missing. Company antivirus quarantined the first and flagged the second. The helper is now a script on
// the Python OEP carries, which calls WinHTTP and SSPI directly.
test('the Windows proxy helper answers from WinHTTP on OEP’s Python, without a program or a compiler of its own', { skip: process.platform !== 'win32' }, async t => {
  const helper = pythonHelper('system-proxy-helper.py');
  assert.match(helper.file, /python(?:\.exe)?$/i);
  // It starts no other program: no compiler, no shell.
  assert.doesNotMatch(readFileSync(helper.args.at(-1)!, 'utf8'), /^(?:import|from) (?:subprocess|os)|Popen|CreateProcess/m);
  const child = spawn(helper.file, helper.args, { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
  t.after(() => { child.kill(); });
  const lines = createInterface({ input: child.stdout });
  const replies = lines[Symbol.asyncIterator]();
  const ask = async (request: string) => {
    child.stdin.write(request + '\n');
    return JSON.parse((await replies.next()).value as string);
  };
  assert.deepEqual(JSON.parse((await replies.next()).value as string), { ready: true });
  const config = await ask(JSON.stringify({ id: 7, op: 'config' }));
  assert.deepEqual(Object.keys(config).sort(), ['autoConfigUrl', 'autoDetect', 'bypass', 'edge', 'id', 'proxy', 'read']);
  assert.deepEqual([config.id, typeof config.read, typeof config.autoDetect], [7, 'boolean', 'boolean']);
  assert.deepEqual(Object.keys(config.edge).sort(), ['bypass', 'mode', 'pacUrl', 'server', 'settings']);
  // The settings Windows reports are what proxyPlan reads; a plan can always be made from them.
  assert.ok(proxyPlan(config));
  // Neither a PAC address nor detection: WinHTTP refuses the question (error 87) and the helper says so.
  assert.deepEqual(await ask(JSON.stringify({ id: 8, op: 'auto', url: 'https://www.example.invalid/', pac: '', detect: false })),
    { id: 8, error: 'winhttp-87' });
  assert.deepEqual(await ask(JSON.stringify({ id: 9, op: 'auto', url: 'https://www.example.invalid/', pac: '', detect: 'yes' })), { id: 9, error: 'helper' });
  assert.deepEqual(await ask(JSON.stringify({ id: 10, op: 'auth', ctx: 'c', package: 'Basic', target: 'HTTP/proxy.example.invalid', challenge: '' })),
    { id: 10, error: 'package' });
  assert.deepEqual(await ask(JSON.stringify({ id: 11, op: 'auth', ctx: 'c', package: 'NTLM', target: 'HTTP/proxy.example.invalid', challenge: '!' })),
    { id: 11, error: 'challenge' });
  assert.deepEqual(await ask(JSON.stringify({ id: 12, op: 'free', ctx: 'c' })), { id: 12, freed: true });
  assert.deepEqual(await ask(JSON.stringify({ id: 13, op: 'other' })), { id: 13, error: 'op' });
  assert.deepEqual(await ask('not JSON'), { id: 0, error: 'helper' });
  // The helper ends when its input closes, as it does when OEP ends.
  child.stdin.end();
  assert.equal((await once(child, 'exit'))[0], 0);
});

test('a proxy helper that ended is started again for the next question', async t => {
  let starts = 0;
  const network = windowsSystemNetwork(() => {
    starts++;
    // Answers one question and ends, as a helper that crashed or was ended by antivirus would.
    return spawn(process.execPath, ['-e', `
      const lines = require('node:readline').createInterface({ input: process.stdin });
      console.log(JSON.stringify({ ready: true }));
      lines.on('line', line => {
        const { id, op } = JSON.parse(line);
        if (op === 'config') console.log(JSON.stringify({ id, proxy: 'proxy.example.invalid:8080' }));
        process.exitCode = 3;
        lines.close();
      });
    `], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  });
  t.after(() => network.close());
  const signal = AbortSignal.timeout(10_000);
  const route: ProxyRoute = { kind: 'proxy', servers: [{ host: 'proxy.example.invalid', port: 8080 }] };
  assert.deepEqual(await network.resolve(new URL('https://one.example.invalid/'), signal), route);
  assert.equal(starts, 1);
  // The settings are cached; the next origin still asks through them, and a later read starts the helper again.
  assert.deepEqual(await network.resolve(new URL('https://two.example.invalid/'), signal), route);
  assert.equal(starts, 1);
});
