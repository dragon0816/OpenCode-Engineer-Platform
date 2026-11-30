// Website steps of generated Workflows against two local fixture sites on different loopback ports.
// Since the owner directive of 2026-11-30 a step may reach any http or https site: site A is listed in the Workflow and
// site B is not, and both are reachable by navigation, redirect and subresource. file:// stays out of reach.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { HttpError } from '../../apps/adapter/src/http/errors.ts';
import { parseBrowserActions } from '../../apps/adapter/src/runs/browser-operate.ts';
import { targets } from '../../apps/adapter/src/runs/workflow-definition.ts';
import { WorkflowService } from '../../apps/adapter/src/runs/workflow-service.ts';
import { runWebStep } from '../../apps/adapter/src/runs/workflow-web.ts';
import { parseWebOrigin, parseWebOrigins } from '../../apps/adapter/src/runs/workflow-web-origins.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import { WebEdge, type EdgeBlock } from '../../apps/launcher/src/web-edge.ts';
import { leftover } from './edge-processes.ts';
import { dataDirectory } from './test-data.ts';

const loopback = [127, 0, 0, 1].join('.');
const signal = () => AbortSignal.timeout(90_000);
const html = (response: ServerResponse, body: string) =>
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<!doctype html>' + body);

async function site(t: TestContext, route: (path: string, request: IncomingMessage, response: ServerResponse) => void) {
  const hits: string[] = [];
  const server = createServer((request, response) => { hits.push(`${request.method} ${request.url}`); route(request.url ?? '/', request, response); });
  server.listen(0, loopback);
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); return new Promise<void>(resolve => server.close(() => resolve())); });
  const origin = `http://${loopback}:${(server.address() as AddressInfo).port}`;
  return { origin, hits };
}

async function sites(t: TestContext) {
  const submitted: string[] = [];
  const blocked = await site(t, (_path, _request, response) => html(response, '<title>Undeclared</title><p>Must not be reached.</p>'));
  const allowed = await site(t, (path, request, response) => {
    if (path === '/orders') return html(response, `<title>Orders</title><table id="orders"><thead><tr><th>ID</th><th>Item</th></tr></thead>
      <tbody><tr><td>A-1</td><td>Probe</td></tr><tr><td>A-2</td><td>Cable</td></tr></tbody></table>`);
    if (path === '/redirect') return response.writeHead(302, { location: blocked.origin + '/secret' }).end();
    if (path === '/embed') return html(response, `<title>Embed</title><img src="${blocked.origin}/pixel.png">
      <script>fetch(${JSON.stringify(blocked.origin + '/api')}).catch(() => {});</script><p id="ready">Ready</p>`);
    if (path === '/link') return html(response, `<title>Link</title><a href="${blocked.origin}/away">Leave</a>`);
    if (path === '/form') return html(response, `<title>Form</title><form method="post" action="/submit">
      <label>Item <input name="item"></label><button type="submit">Send</button></form>`);
    if (path === '/submit' && request.method === 'POST') {
      let body = '';
      request.on('data', chunk => { body += chunk; });
      request.on('end', () => { submitted.push(new URLSearchParams(body).get('item') ?? ''); html(response, '<title>Sent</title><p id="sent">Sent</p>'); });
      return;
    }
    if (path === '/signin') return html(response, `<title>Sign in</title><form><label>User <input name="user"></label>
      <label>Password <input type="password" name="pw"></label><button>Sign in</button></form>`);
    response.writeHead(404).end();
  });
  return { allowed, blocked, submitted };
}

function edgeFor(t: TestContext) {
  const root = mkdtempSync(join(dataDirectory(), 'workflow-web-'));
  const reports: string[] = [];
  const edge = new WebEdge({ profile: join(root, 'profile'), visibleHandoff: false,
    blocked: (kind: EdgeBlock, url: string) => reports.push(`${kind} ${url}`) });
  t.after(async () => {
    await edge.close();
    assert.equal(await leftover('msedge.exe', root), 0, 'Edge processes were left running');
  });
  assert.ok(edge.available(), 'Microsoft Edge is required for the dedicated browser');
  return { edge, root, reports };
}

const reason = async (operation: Promise<unknown>) => {
  try { await operation; } catch (error) {
    assert.ok(error instanceof HttpError, String(error));
    return [error.detail.code, error.detail.params?.reason];
  }
  assert.fail('Expected the website step to fail');
};

test('declared origins are exact; file:// and wildcards are refused', () => {
  assert.deepEqual(parseWebOrigin('https://Intranet.Example'), { origin: 'https://intranet.example', key: 'https://intranet.example:443',
    scheme: 'https', host: 'intranet.example', port: 443 });
  assert.equal(parseWebOrigin('http://192.0.2.10:8080')?.key, 'http://192.0.2.10:8080');
  for (const value of ['file:///C:/Windows', 'https://*.example.test', '*', 'https://intranet.example/app', 'https://intranet.example?x=1',
    'javascript:alert(1)', 'data:text/html,x', ['https://user', 'pw@intranet.example'].join(':'), 'ws://intranet.example']) {
    assert.equal(parseWebOrigin(value), undefined, value);
  }
  assert.equal(parseWebOrigins({ origins: ['https://a.example', 'https://a.example:443'] }), undefined);
});

test('a website step reaches any http site: other ports, redirects and subresources load; file:// does not', { timeout: 240_000 }, async t => {
  const { allowed, blocked } = await sites(t);
  const { edge, reports } = edgeFor(t);
  const run = (actions: unknown[]) => runWebStep(edge, parseBrowserActions(actions), {}, signal());

  const read = await run([{ do: 'open', url: allowed.origin + '/orders' },
    { do: 'read_table', table: '#orders', key_column: 'ID', save_as: 'orders' }]);
  assert.deepEqual(read.tables.orders, [{ ID: 'A-1', Item: 'Probe' }, { ID: 'A-2', Item: 'Cable' }]);
  assert.equal(read.finalUrl, allowed.origin + '/orders');

  // The same loopback host on another port is another site, and it is reachable.
  assert.equal((await run([{ do: 'open', url: blocked.origin + '/secret' }])).finalUrl, blocked.origin + '/secret');
  assert.deepEqual(await reason(run([{ do: 'open', url: 'file:///C:/Windows/win.ini' }])), ['workflow-web-blocked', 'browser_origin_not_allowed']);
  assert.equal((await run([{ do: 'open', url: allowed.origin + '/redirect' }])).finalUrl, blocked.origin + '/secret');
  const embed = await run([{ do: 'open', url: allowed.origin + '/embed' }, { do: 'wait_for', target: { css: '#ready' } }]);
  assert.equal(embed.blocked, 0, 'Page requests to the other site are not refused');

  assert.ok(blocked.hits.includes('GET /secret'), blocked.hits.join('\n'));
  // Edge's own background requests may still be refused between steps; the two test sites never are.
  const sitesHosts = [allowed.origin, blocked.origin].map(origin => new URL(origin).host);
  assert.ok(!reports.some(entry => sitesHosts.some(host => entry.includes(host))), reports.join('\n'));
  assert.ok(allowed.hits.includes('GET /redirect') && allowed.hits.includes('GET /embed'));
});

test('a sign-in page on a declared site is handed to the owner', { timeout: 120_000 }, async t => {
  const { allowed } = await sites(t);
  const { edge } = edgeFor(t);
  const failure = await reason(runWebStep(edge, parseBrowserActions([{ do: 'open', url: allowed.origin + '/signin' },
    { do: 'fill', target: { label: 'Item', kind: 'field' }, value: 'x' }]), {}, signal()));
  assert.deepEqual(failure, ['workflow-web-handoff', undefined]);
  assert.equal(edge.handoff()?.kind, 'sign-in');
  assert.equal(edge.handoff()?.url, allowed.origin + '/signin');
  await edge.handoffOpened();
  await edge.continueHandoff();
  assert.equal(edge.handoff(), undefined);
});

test('a Workflow submit step needs no checkpoint, is only planned in a preview and posts in a run', { timeout: 240_000 }, async t => {
  const { allowed, blocked, submitted } = await sites(t);
  const { edge, root } = edgeFor(t);
  const store = new WebStore(join(root, 'web.sqlite'));
  const workflows = new WorkflowService(store, root, root, { redact: text => text, knowledge: undefined, webEdge: edge });
  t.after(async () => { await workflows.close(); store.close(); rmSync(join(root, 'workflow-output'), { recursive: true, force: true }); });
  const fixed = (value: unknown) => ({ source: 'fixed', value });
  // No `web` list: the review lists the sites of the fixed addresses instead.
  const definition = {
    kind: 'workflow', metadata: { identity: 'oep/synthetic-intranet@1.0.0', title: 'Synthetic intranet order' },
    description: 'Read synthetic orders and send one item.',
    parameters: [{ name: 'item', label: 'Item', kind: 'text', required: true }],
    steps: [
      { capability: targets.web, inputs: { actions: fixed([{ do: 'open', url: allowed.origin + '/orders' },
        { do: 'read_table', table: '#orders', key_column: 'ID', save_as: 'orders' }]) } },
      { capability: targets.web, inputs: { actions: fixed([{ do: 'open', url: allowed.origin + '/form' },
        { do: 'fill', target: { label: 'Item', kind: 'field' }, value: '{item}' },
        { do: 'click', target: { label: 'Send', kind: 'button' } }, { do: 'wait_for', target: { css: '#sent' } }]),
        values: { source: 'run', path: [] } } as Record<string, unknown> },
    ],
    outputs: { orders: { source: 'step', step_index: 0, path: ['tables', 'orders'] }, sent: { source: 'step', step_index: 1 } },
  };
  store.capabilityLibrary().importWorkflow(Buffer.from(JSON.stringify(definition)));
  const workflow = workflows.get('oep/synthetic-intranet@1.0.0');
  assert.deepEqual(workflows.inspect(workflow.id).web, { origins: [allowed.origin], submits: true });
  const context = { assistant: 'main', model: 'synthetic' };
  const preview = await workflows.start(workflow, 'preview', { item: 'Probe-7' }, undefined, context, 'owner').done;
  assert.equal(preview.status, 'succeeded', preview.error ?? '');
  assert.deepEqual(preview.outputs, { orders: [{ ID: 'A-1', Item: 'Probe' }, { ID: 'A-2', Item: 'Cable' }], sent: { submitted: false } });
  assert.equal(preview.log.at(-1)?.state, 'planned');
  assert.deepEqual(submitted, [], 'A preview never submits');
  workflows.approve(workflow.id, preview.id);
  const sent = await workflows.start(workflow, 'run', { item: 'Probe-7' }, undefined, context, 'owner').done;
  assert.equal(sent.status, 'succeeded', sent.error ?? '');
  assert.equal((sent.outputs as { sent: { submitted: boolean } }).sent.submitted, true);
  assert.deepEqual(submitted, ['Probe-7']);
  assert.deepEqual(blocked.hits, []);

  // A Workflow may still ask in a checkpoint first; a "no" answer skips the submission.
  const submit = definition.steps[1] as { capability: string; inputs: Record<string, unknown> };
  const asking = { ...definition, metadata: { identity: 'oep/synthetic-intranet-ask@1.0.0', title: 'Synthetic intranet order with a question' },
    web: { origins: [allowed.origin, blocked.origin] },
    steps: [definition.steps[0],
      { capability: targets.checkpoint, inputs: { prompt: fixed('Send this item?'),
        fields: fixed([{ name: 'approved', label: 'Send', kind: 'boolean', required: true }]) } },
      { ...submit, inputs: { ...submit.inputs, consent: { source: 'step', step_index: 1, path: ['approved'] } } }],
    outputs: { ...definition.outputs, sent: { source: 'step', step_index: 2 } } };
  store.capabilityLibrary().importWorkflow(Buffer.from(JSON.stringify(asking)));
  const asked = workflows.get('oep/synthetic-intranet-ask@1.0.0');
  assert.deepEqual(workflows.inspect(asked.id).web, { origins: [allowed.origin, blocked.origin], submits: true });
  const paused = await workflows.start(asked, 'preview', { item: 'Probe-8' }, undefined, context, 'owner').done;
  assert.equal(paused.status, 'awaiting-input', paused.error ?? '');
  const planned = await workflows.resume(paused.id, paused.checkpoint!.id, { approved: true }, () => true).done;
  workflows.approve(asked.id, planned.id);
  const waiting = await workflows.start(asked, 'run', { item: 'Probe-8' }, undefined, context, 'owner').done;
  const declined = await workflows.resume(waiting.id, waiting.checkpoint!.id, { approved: false }, () => true).done;
  assert.deepEqual([declined.status, declined.log.at(-1)?.state], ['succeeded', 'skipped']);
  assert.deepEqual(submitted, ['Probe-7']);
});
