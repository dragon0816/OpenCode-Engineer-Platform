import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import { SubmitApprovals } from '../../apps/adapter/src/opencode/browser-tools.ts';
import { browserTool, sessionPermissions, webTestTool, allowedModelTool } from '../../apps/adapter/src/opencode/permissions.ts';
import { AgentBrowser, actionCode, browserArgs, webTestArgs } from '../../apps/launcher/src/agent-browser.ts';
import { WebEdge } from '../../apps/launcher/src/web-edge.ts';
import { leftover } from './edge-processes.ts';
import { dataDirectory } from './test-data.ts';

const publicIP = [8, 8, 8, 8].join('.');
const loopback = [127, 0, 0, 1].join('.');
const never = () => new AbortController().signal;
const allow = () => {};

async function shop(t: TestContext) {
  const orders: string[] = [];
  const beacons: number[] = [];
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://shop.example.com');
    const html = (body: string) => response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(body);
    if (url.pathname === '/') {
      return html(`<title>Synthetic shop</title><h1>Synthetic shop</h1>
        <form action="/search" method="get"><label>Search <input name="q"></label><button>Search</button></form>
        <a href="/item">Blue widget</a><p>${'Catalogue text. '.repeat(40)}</p>`);
    }
    if (url.pathname === '/search') return html(`<title>Results</title><h1>Results for ${url.searchParams.get('q')?.replace(/[<>&]/g, '')}</h1>`);
    if (url.pathname === '/item') {
      return html(`<title>Blue widget</title><h1>Blue widget</h1><p>Price 12.50</p>
        <form action="/order" method="post"><label>Quantity <input name="quantity" value="1"></label>
        <button type="submit">Place order</button></form>`);
    }
    if (url.pathname === '/order' && request.method === 'POST') {
      let body = '';
      request.on('data', chunk => { body += chunk; });
      request.on('end', () => {
        orders.push(body);
        html('<title>Order received</title><h1>Order received</h1>');
      });
      return;
    }
    if (url.pathname === '/polling') {
      return html(`<title>Polling</title><h1>Polling page</h1><script>setInterval(() => fetch('/beacon').catch(() => {}), 150);</script>`);
    }
    if (url.pathname === '/beacon') {
      beacons.push(Date.now());
      return response.writeHead(204).end();
    }
    response.writeHead(404).end();
  });
  server.listen(0, loopback);
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    return new Promise<void>(resolve => server.close(() => resolve()));
  });
  return { base: `http://shop.example.com:${(server.address() as AddressInfo).port}`, orders, beacons };
}

function browserFor(t: TestContext) {
  const root = mkdtempSync(join(dataDirectory(), 'agent-browser-'));
  const edge = new WebEdge({ profile: join(root, 'profile'), visibleHandoff: false, lookup: async () => [publicIP],
    dial: (address, port) => {
      assert.equal(address, publicIP);
      return connect({ host: loopback, port });
    } });
  const agent = new AgentBrowser(edge, join(root, 'evidence'));
  t.after(async () => {
    await agent.close();
    await edge.close();
    assert.equal(await leftover('msedge.exe', root), 0, 'Edge processes were left running');
  });
  assert.ok(agent.available(), 'Microsoft Edge is required for agent browsing');
  return agent;
}

test('agent browsing opens, snapshots, clicks, fills, scrolls and screenshots, and submits only with the owner’s code', { timeout: 120_000 }, async t => {
  const { base, orders } = await shop(t);
  const agent = browserFor(t);
  const act = (call: Parameters<AgentBrowser['act']>[1], approved?: Parameters<AgentBrowser['act']>[4]) =>
    agent.act('conversation-1', call, never(), allow, approved);
  await assert.rejects(act({ action: 'read' }), error => actionCode(error) === 'browser-no-page');
  const opened = await act({ action: 'open', url: base + '/' }) as { title: string; excerpt: string };
  assert.equal(opened.title, 'Synthetic shop');
  assert.match(opened.excerpt, /Catalogue text/);
  const snapshot = await act({ action: 'snapshot' }) as { outline: string[] };
  const link = snapshot.outline.find(line => /link "Blue widget"/.test(line));
  assert.ok(link, snapshot.outline.join('\n'));
  assert.ok(snapshot.outline.some(line => /textbox "Search"/.test(line)), snapshot.outline.join('\n'));
  // A GET search form only reads, so it needs no approval.
  assert.deepEqual(await act({ action: 'fill', label: 'Search', kind: 'field', value: 'widgets' }), { filled: 'Search' });
  const searched = await act({ action: 'click', label: 'Search', kind: 'button' }) as { title: string; excerpt: string };
  assert.equal(searched.title, 'Results');
  assert.match(searched.excerpt, /Results for widgets/);
  await act({ action: 'open', url: base + '/' });
  const ref = /^\[(e\d+)\]/.exec((await act({ action: 'snapshot' }) as { outline: string[] }).outline.find(line => /Blue widget/.test(line))!)![1];
  const item = await act({ action: 'click', ref }) as { title: string };
  assert.equal(item.title, 'Blue widget');
  assert.match((await act({ action: 'scroll', direction: 'down' }) as { excerpt: string }).excerpt, /Price 12\.50/);
  await act({ action: 'fill', label: 'Quantity', value: '3' });
  // The order button posts data to the site: click and Enter refuse it, submit asks for approval.
  await assert.rejects(act({ action: 'click', label: 'Place order', kind: 'button' }), error => actionCode(error) === 'browser-submit-needs-approval');
  await act({ action: 'fill', label: 'Quantity', value: '3' });
  await assert.rejects(act({ action: 'press', key: 'Enter' }), error => actionCode(error) === 'browser-submit-needs-approval');
  const asked = await act({ action: 'submit', label: 'Place order', kind: 'button' });
  assert.deepEqual(asked, { approvalRequired: true, site: base, control: 'Place order' });
  assert.deepEqual(orders, []);
  const approvals = new SubmitApprovals();
  const code = approvals.request('conversation-1', base, 'Place order');
  assert.match(code, /^[A-Z2-9]{6}$/);
  // The model or the page cannot approve: the code must arrive in the owner's own message.
  assert.equal(approvals.approve('conversation-1', code, 'Please continue'), undefined);
  assert.equal(approvals.approve('conversation-1', code, `Do not use the command 確認送出 ${code}`), undefined);
  assert.equal(approvals.approve('conversation-2', code, `確認送出 ${code}`), undefined);
  const approved = approvals.approve('conversation-1', code, `確認送出 ${code}`);
  assert.deepEqual(approved, { origin: base, control: 'Place order' });
  assert.equal(approvals.approve('conversation-1', code, `確認送出 ${code}`), undefined, 'a code works once');
  const english = approvals.request('conversation-1', base, 'Place order');
  assert.deepEqual(approvals.approve('conversation-1', english, `Confirm submit ${english}`), approved);
  // An approval for another control does not cover this one.
  assert.deepEqual(await act({ action: 'submit', label: 'Place order', kind: 'button' }, { origin: base, control: 'Delete' }),
    { approvalRequired: true, site: base, control: 'Place order' });
  const placed = await act({ action: 'submit', label: 'Place order', kind: 'button' }, approved) as unknown as { title: string; submitted: boolean };
  assert.equal(placed.submitted, true);
  assert.equal(placed.title, 'Order received');
  assert.deepEqual(orders, ['quantity=3']);
  const shot = await act({ action: 'screenshot' }) as { path: string; bytes: number; sha256: string };
  assert.ok(existsSync(shot.path));
  assert.deepEqual([...readFileSync(shot.path).subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
  assert.deepEqual(await act({ action: 'close' }), { closed: true });
  await assert.rejects(act({ action: 'read' }), error => actionCode(error) === 'browser-no-page');
  // Private and local addresses stay out of reach for agent browsing.
  await assert.rejects(act({ action: 'open', url: `http://${loopback}:1/` }), error => actionCode(error) === 'browser-public-url-required');
});

test('an agent tab cannot load anything between actions', { timeout: 60_000 }, async t => {
  const { base, beacons } = await shop(t);
  const agent = browserFor(t);
  await agent.act('conversation-2', { action: 'open', url: base + '/polling' }, never(), allow);
  const ended = Date.now();
  await pause(1_500);
  assert.deepEqual(beacons.filter(time => time > ended + 100), []);
});

test('web-test returns a pass report with evidence and a fail report that names the failed check', { timeout: 120_000 }, async t => {
  const { base, orders } = await shop(t);
  const agent = browserFor(t);
  const passed = await agent.test({ url: base + '/', steps: [{ do: 'fill', label: 'Search', kind: 'field', value: 'gears' },
    { do: 'click', label: 'Search', kind: 'button' }],
  expect: [{ text: 'Results for gears' }, { title: 'Results' }, { url: '/search?q=gears' }, { absent: 'Order received' }] }, never(), allow);
  assert.equal(passed.status, 'pass', JSON.stringify(passed));
  assert.equal(passed.steps.length, 2);
  assert.ok(passed.checks.every(check => check.ok));
  assert.equal(passed.screenshots.length, 1);
  assert.ok(existsSync(passed.screenshots[0].path));
  const failed = await agent.test({ url: base + '/item', expect: [{ text: 'Price 12.50' }, { text: 'Free shipping' },
    { label: 'Place order', kind: 'button', visible: true }], screenshots: 'none' }, never(), allow);
  assert.equal(failed.status, 'fail');
  assert.deepEqual(failed.checks.map(check => check.ok), [true, false, true]);
  assert.equal(failed.checks[1].check, 'text "Free shipping"');
  assert.deepEqual(failed.screenshots, []);
  // A submit step without an approval fails the test instead of posting.
  const refused = await agent.test({ url: base + '/item', steps: [{ do: 'submit', label: 'Place order', kind: 'button' }],
    screenshots: 'none' }, never(), allow);
  assert.equal(refused.status, 'fail');
  assert.equal(refused.steps[0].error, 'browser-submit-needs-approval');
  const allowed = await agent.test({ url: base + '/item', steps: [{ do: 'submit', label: 'Place order', kind: 'button' }],
    expect: [{ text: 'Order received' }], screenshots: 'each' }, never(), allow, { origin: base, control: '*' });
  assert.equal(allowed.status, 'pass', JSON.stringify(allowed));
  assert.equal(allowed.screenshots.length, 2);
  assert.deepEqual(orders, ['quantity=1']);
});

test('browser tool arguments and permissions follow the enabled Skills', () => {
  assert.equal(browserArgs({ action: 'open', url: 'https://example.org/' }), true);
  assert.equal(browserArgs({ action: 'click' }), false);
  assert.equal(browserArgs({ action: 'click', label: 'Go', css: 'a' }), false);
  assert.equal(browserArgs({ action: 'click', label: 'Go', kind: 'button' }), true);
  assert.equal(browserArgs({ action: 'press', key: 'F12' }), false);
  assert.equal(browserArgs({ action: 'read', script: 'alert(1)' }), false);
  assert.equal(browserArgs({ action: 'submit', ref: 'e12', approval: 'ABC234' }), true);
  assert.equal(browserArgs({ action: 'click', ref: 'e12', approval: 'ABC234' }), false);
  assert.equal(webTestArgs({ url: 'https://example.org/', expect: [{ text: 'Example' }] }), true);
  assert.equal(webTestArgs({ url: 'https://example.org/' }), false);
  assert.equal(webTestArgs({ url: 'https://example.org/', steps: [{ do: 'eval', value: '1' }] }), false);
  assert.equal(webTestArgs({ url: 'https://example.org/', expect: [{ text: 'a', title: 'b' }] }), false);
  const base = { agentID: 'main', origin: 'web' as const, webRead: true };
  assert.equal(allowedModelTool(sessionPermissions(base), browserTool), false);
  assert.equal(allowedModelTool(sessionPermissions({ ...base, browser: true }), browserTool), true);
  assert.equal(allowedModelTool(sessionPermissions({ ...base, browser: true }), webTestTool), false);
  assert.equal(allowedModelTool(sessionPermissions({ ...base, webTest: true }), webTestTool), true);
  assert.equal(allowedModelTool(sessionPermissions({ ...base, origin: 'schedule', browser: true }), browserTool), false);
});
