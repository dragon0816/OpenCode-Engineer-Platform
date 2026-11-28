import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import { requestPinned, webReader, WebReadError } from '../../apps/adapter/src/opencode/web-read.ts';
import { renderedReader } from '../../apps/launcher/src/rendered-read.ts';
import { WebEdge, type EdgeBlock } from '../../apps/launcher/src/web-edge.ts';
import { leftover } from './edge-processes.ts';
import { dataDirectory } from './test-data.ts';

const publicIP = [8, 8, 8, 8].join('.');
const loopback = [127, 0, 0, 1].join('.');
const filler = (text: string) => `<p>${text} ${'Synthetic paragraph text that makes the page long enough to read. '.repeat(10)}</p>`;
const never = () => new AbortController().signal;

async function fixture(t: TestContext, route: (path: string, request: IncomingMessage, response: ServerResponse) => void) {
  const server = createServer((request, response) => route(request.url ?? '/', request, response));
  server.listen(0, loopback);
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    return new Promise<void>(resolve => server.close(() => resolve()));
  });
  return (server.address() as AddressInfo).port;
}

function edgeFor(t: TestContext, options: Partial<ConstructorParameters<typeof WebEdge>[0]> = {}) {
  const root = mkdtempSync(join(dataDirectory(), 'web-edge-'));
  const blocked: string[] = [];
  const edge = new WebEdge({
    profile: join(root, 'profile'), visibleHandoff: false,
    // Only the socket is replaced. Edge, CDP interception and the proxy's public-address checks still run.
    lookup: async () => [publicIP],
    dial: (address, port) => {
      assert.equal(address, publicIP);
      return connect({ host: loopback, port });
    },
    blocked: (kind: EdgeBlock, url: string) => blocked.push(`${kind} ${url}`),
    ...options,
  });
  t.after(async () => {
    await edge.close();
    assert.equal(await leftover('msedge.exe', root), 0, 'Edge processes were left running');
  });
  assert.ok(edge.available(), 'Microsoft Edge is required for the dedicated browser');
  return { edge, root, blocked, profile: join(root, 'profile') };
}

test('the dedicated Edge keeps cookies and consent between reads and across restarts', { timeout: 120_000 }, async t => {
  const cookies: (string | undefined)[] = [];
  const port = await fixture(t, (path, request, response) => {
    if (path !== '/consent') return response.writeHead(404).end();
    cookies.push(request.headers.cookie);
    const returning = /(?:^|; )oep-consent=accepted(?:;|$)/.test(request.headers.cookie ?? '');
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8',
      ...(!returning && { 'set-cookie': 'oep-consent=accepted; Max-Age=86400; Path=/; SameSite=Lax' }) });
    response.end(`<title>Consent</title>${filler(returning ? 'Returning visitor with stored consent.' : 'First visit, consent stored.')}`);
  });
  const { edge, profile } = edgeFor(t);
  const url = new URL(`http://pages.example.com:${port}/consent`);
  const read = renderedReader({ edge });
  assert.match((await read(url, never(), () => {})).text, /First visit/);
  assert.match((await read(url, never(), () => {})).text, /Returning visitor/);
  // Browser.close flushes cookies to the profile, so a new Edge process on the same profile still has them.
  await edge.close();
  const again = new WebEdge({ profile, lookup: async () => [publicIP],
    dial: (_address, target) => connect({ host: loopback, port: target }) });
  try {
    assert.match((await renderedReader({ edge: again })(url, never(), () => {})).text, /Returning visitor/);
  } finally { await again.close(); }
  assert.equal(cookies[0], undefined);
  assert.equal(cookies.length, 3);
});

test('a CAPTCHA or sign-in wall hands the Edge window to the owner and reading resumes afterwards', { timeout: 120_000 }, async t => {
  let autoLoads = 0;
  const port = await fixture(t, (path, _request, response) => {
    const html = (body: string) => response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(body);
    // The first load keeps its check. After the hand-off reload the widget disappears, as if the owner had finished it.
    if (path.startsWith('/captcha-auto') && autoLoads++ > 0) {
      return html(`<title>Verify you are human</title><main id="app"><div class="g-recaptcha" data-sitekey="synthetic"></div>
        Please complete the check.</main><script>setTimeout(() => {
          document.title = 'Synthetic article'; document.querySelector('#app').innerHTML = ${JSON.stringify(filler('Article text.'))};
        }, 1200);</script>`);
    }
    if (path.startsWith('/captcha')) {
      return html('<title>Verify you are human</title><div class="g-recaptcha" data-sitekey="synthetic"></div>Please complete the check.');
    }
    if (path.startsWith('/sign-in')) {
      return html('<title>Sign in</title><form><label>User <input name="user"></label><label>Password <input type="password" name="pw"></label><button>Sign in</button></form>');
    }
    if (path === '/article') return html(`<title>Article</title>${filler('Regular article.')}`);
    response.writeHead(404).end();
  });
  const { edge } = edgeFor(t);
  const read = renderedReader({ edge });
  const base = `http://pages.example.com:${port}`;
  const handedOff = async (path: string, kind: string) => {
    let error: unknown;
    await read(new URL(base + path + '?token=secret'), never(), () => {}).catch(caught => { error = caught; });
    assert.ok(error instanceof WebReadError, String(error));
    assert.equal(error.message, 'web-read-handoff');
    // The notice carries the origin and path only, never query values.
    assert.deepEqual({ kind: error.handoff?.kind, url: error.handoff?.url }, { kind, url: base + path });
    assert.equal(edge.handoff()?.kind, kind);
    return error;
  };
  const captcha = await handedOff('/captcha', 'captcha');
  assert.match(captcha.handoff!.message['zh-TW'], /人機驗證/);
  assert.match(captcha.handoff!.message.en, /never solves/);
  // The profile reopens as a window on screen for the owner while the check is open.
  await edge.handoffOpened();
  assert.equal((await edge.windowBounds())?.left, 60);
  assert.equal(edge.visible, true);
  await assert.rejects(read(new URL(base + '/article'), never(), () => {}), /web-read-handoff-pending/);
  await edge.continueHandoff();
  assert.equal(edge.handoff(), undefined);
  // The window closes with Browser.close and the next read runs headless again.
  assert.equal(edge.running, false);
  assert.match((await read(new URL(base + '/article'), never(), () => {})).text, /Regular article/);

  await handedOff('/captcha-auto', 'captcha');
  // The page cleared the check, so OEP ends the hand-off by itself and hides the window again.
  await edge.handoffDone(AbortSignal.timeout(15_000));
  assert.equal(edge.handoff(), undefined);
  assert.equal(edge.visible, false);

  await handedOff('/sign-in', 'sign-in');
  await edge.continueHandoff();
  // A caller that must not involve the owner gets a plain failure.
  await assert.rejects(read(new URL(base + '/captcha'), never(), () => {}, undefined, { handoff: false }), /web-read-unavailable/);
  assert.equal(edge.handoff(), undefined);
});

test('owner-initiated reads reach private and loopback hosts while model reads to the same host are refused', { timeout: 120_000 }, async t => {
  const visits: string[] = [];
  const marker = 'Intranet dashboard rendered by script: 42 open items.';
  const port = await fixture(t, (path, _request, response) => {
    visits.push(path);
    if (path === '/dashboard') {
      return response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(`<title>Dashboard</title><main id="app">Loading</main>
        <script>fetch('/data.json').then(reply => reply.json()).then(data => {
          document.querySelector('#app').innerHTML = ${JSON.stringify(filler(''))}.replace('<p>', '<p>' + data.text); });</script>`);
    }
    if (path === '/data.json') return response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ text: marker }));
    response.writeHead(404).end();
  });
  const { edge, blocked } = edgeFor(t, { lookup: undefined, dial: undefined });
  const render = renderedReader({ edge });
  const read = webReader(undefined, requestPinned, render);
  for (const host of [loopback, 'localhost']) {
    const url = `http://${host}:${port}/dashboard`;
    await assert.rejects(read(url, never(), () => {}), /web-read-public-url-required/);
    const page = await read(url, never(), () => {}, { ownerInitiated: true });
    assert.equal(page.rendered, true);
    assert.ok(page.text.includes(marker), page.text.slice(0, 200));
    assert.equal(page.url, url);
  }
  // The browser itself refuses the same loopback page for a model read.
  visits.length = blocked.length = 0;
  await assert.rejects(render(new URL(`http://${loopback}:${port}/dashboard`), never(), () => {}), /web-read-unavailable/);
  assert.deepEqual(visits, []);
  assert.ok(blocked.some(entry => entry.startsWith(`address http://${loopback}:${port}/dashboard`)), blocked.join('\n'));
  // Non-web schemes stay refused even for the owner.
  for (const value of ['file:///C:/Windows/win.ini', 'javascript:alert(1)', `http://${['owner', 'synthetic'].join(':')}@${loopback}:${port}/dashboard`]) {
    await assert.rejects(read(value, never(), () => {}, { ownerInitiated: true }), /web-read-public-url-required/);
  }
});

test('the dedicated Edge serializes work, restarts after a crash and stops when idle', { timeout: 120_000 }, async t => {
  const port = await fixture(t, (path, _request, response) => {
    if (path.startsWith('/page')) {
      return response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(`<title>Page</title>${filler('Page ' + path)}`);
    }
    response.writeHead(404).end();
  });
  const { edge, profile } = edgeFor(t, { idleMs: 2_000 });
  const read = renderedReader({ edge });
  const url = (index: number) => new URL(`http://pages.example.com:${port}/page-${index}`);
  const pages = await Promise.all([1, 2, 3, 4].map(index => read(url(index), never(), () => {})));
  pages.forEach((page, index) => assert.match(page.text, new RegExp(`Page /page-${index + 1}`)));
  // Kill the browser process as a crash would. The next read starts a fresh Edge on the same profile.
  const escaped = profile.replaceAll("'", "''");
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `Get-CimInstance Win32_Process -Filter "name='msedge.exe'" | Where-Object { $_.CommandLine.Contains('${escaped}') -and $_.CommandLine -notmatch '--type=' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`],
  { windowsHide: true });
  for (const until = Date.now() + 10_000; edge.running && Date.now() < until;) await pause(200);
  assert.equal(edge.running, false);
  assert.match((await read(url(5), never(), () => {})).text, /Page \/page-5/);
  assert.equal(edge.running, true);
  for (const until = Date.now() + 15_000; edge.running && Date.now() < until;) await pause(250);
  assert.equal(edge.running, false, 'Edge should stop after the idle period');
  assert.equal(await leftover('msedge.exe', profile), 0);
});
