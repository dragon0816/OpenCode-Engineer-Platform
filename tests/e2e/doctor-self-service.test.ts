import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { strFromU8, unzipSync } from 'fflate';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { proposalTools } from '../../apps/adapter/src/opencode/product-tools.ts';
import { startRuntime } from '../../apps/launcher/src/runtime.ts';
import { until } from '../../scripts/phase0/probe-http.ts';
import { chromium } from './chromium.ts';
import { completion, toolCall, type WireRequest } from './synthetic-completion.ts';
import { dataDirectory } from './test-data.ts';

test('paired Main chat renders all proposals as owner consent cards and Doctor exports its exact preview', { timeout: 180_000 }, async () => {
  const isolated = dataDirectory();
  const root = join(isolated, 'data');
  const projects = join(isolated, 'projects');
  const audit = join(root, 'runtime');
  mkdirSync(audit, { recursive: true });
  mkdirSync(projects);
  const inputs = [
    { name: 'Synthetic project' },
    { source: { type: 'download', url: 'https://example.invalid/synthetic.zip' } },
    { source: { type: 'download', url: 'https://example.invalid/synthetic.oepplugin' } },
    { source: { type: 'download', url: 'https://example.invalid/synthetic.json' } },
    { source: { type: 'git', url: 'https://example.invalid/synthetic.git' } },
    { source: { type: 'remote', url: 'https://example.invalid/mcp' } },
  ];
  const upstream: typeof fetch = async (_target, init) => {
    if (init?.method === 'GET') return Response.json({ data: [{ id: 'synthetic' }] });
    const { model, messages, tools } = JSON.parse(String(init?.body)) as WireRequest;
    if (messages.some(message => message.role === 'tool')) return completion(model,
      [{ role: 'assistant', content: 'Review the six requests in OEP.' }], 'stop');
    for (const tool of proposalTools) assert.ok(tools?.some(entry => entry.function?.name === tool.name), tool.name);
    assert.ok(!tools?.some(entry => entry.function?.name?.includes('approve')));
    return completion(model, proposalTools.flatMap(({ name }, index) =>
      toolCall(index, 'call_synthetic_' + index, name, inputs[index])), 'tool_calls');
  };
  const runtime = await startRuntime(audit, { alias: 'synthetic', key: randomUUID(),
    url: 'http://gateway.example.invalid/v1', fetch: upstream, isolatedJob: true }, join(root, 'profile'));
  try {
    const adapter = await startAdapter(root, runtime, () => {});
    try {
      const browser = await chromium(join(root, 'browser'));
      try {
        async function click(selector: string) {
          const point = await browser.evaluate<{ x: number; y: number }>(`(() => {
            const target = document.querySelector(${JSON.stringify(selector)});
            target.scrollIntoView({ block: 'center' });
            const { left, top, width, height } = target.getBoundingClientRect();
            return { x: left + width / 2, y: top + height / 2 };
          })()`);
          for (const type of ['mousePressed', 'mouseReleased']) {
            await browser.command('Input.dispatchMouseEvent', { ...point, type, button: 'left', clickCount: 1 });
          }
        }
        await browser.command('Page.navigate', { url: adapter.pairURL() });
        await browser.ready("document.querySelector('#connection').textContent === '已連線'");
        const post = async <T>(path: string, data: object) => browser.evaluate<T>(`(async () => {
          const { csrf } = await (await fetch('/api/bootstrap')).json();
          const response = await fetch(${JSON.stringify(path)}, { method: 'POST',
            headers: { 'content-type': 'application/json', 'x-oep-csrf': csrf }, body: ${JSON.stringify(JSON.stringify(data))} });
          return { status: response.status, data: await response.json() };
        })()`);
        assert.equal((await post<{ status: number }>('/api/settings/projects/root', { path: projects })).status, 200);
        const chat = await post<{ status: number; data: { id: string } }>('/api/projects/default/sessions', { agent: 'inspector' });
        assert.equal(chat.status, 201);
        const sessionPath = '/api/sessions/' + chat.data.id;
        const run = await post<{ status: number }>(sessionPath + '/turns', {
          id: randomUUID(), text: 'Prepare synthetic install requests', attachments: [], workbook: false,
        });
        assert.equal(run.status, 202);
        const proposalLog = join(root, 'chat-proposals.jsonl');
        await until(async () => {
          const turnLog = join(audit, 'web-turns.jsonl');
          if (existsSync(turnLog)) {
            const turn = readFileSync(turnLog, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)).at(-1);
            assert.ok(!turn || turn.state === 'verified', 'The synthetic turn must complete successfully');
          }
          if (!existsSync(proposalLog)) return;
          return readFileSync(proposalLog, 'utf8').split('\n')
            .filter(line => line && JSON.parse(line).event === 'prepared').length === 6 ? true : undefined;
        }, 60_000);
        await browser.evaluate('location.reload()');
        await browser.ready(`!!document.querySelector('[data-session="${chat.data.id}"]')`);
        await browser.evaluate(`document.querySelector('[data-session="${chat.data.id}"]').click()`);
        await browser.ready("document.querySelectorAll('[data-proposal] button').length === 6");
        await browser.evaluate("document.querySelector('[data-proposal] button').click()");
        assert.equal(await browser.evaluate("document.querySelector('#project-dialog').open"), false);
        assert.equal(existsSync(join(projects, 'Synthetic project')), false);
        const cards = await browser.evaluate<{ requestId: string; action: string; state: string }[]>(
          `fetch('${sessionPath}/state').then(response => response.json()).then(state => state.proposals)`);
        // Plugins were renamed to Applications (owner decision 2026-12-08, 7800b51); a proposal's kind is application.
        assert.deepEqual(cards.map(card => card.action).sort(), ['application', 'knowledge', 'mcp', 'project', 'skill', 'workflow']);
        assert.ok(cards.every(card => card.state === 'review_required'));
        const project = cards.find(card => card.action === 'project')!;
        const other = await fetch(new URL('/api/chat-proposals/' + project.requestId + '/review', adapter.pairURL()),
          { method: 'POST', body: '{}' });
        assert.equal(other.status, 403);
        await click(`[data-proposal="${project.requestId}"] button`);
        await browser.ready("document.querySelector('#project-dialog').open && !document.querySelector('#project-create-submit').disabled");
        assert.equal(await browser.evaluate("document.querySelector('#project-create-project-name').value"), 'Synthetic project');
        assert.equal(existsSync(join(projects, 'Synthetic project')), false);
        await click('#project-create-submit');
        // The folder is made during the request; the proposal is recorded as applied when the request finishes.
        const applied = () => readFileSync(proposalLog, 'utf8').trim().split('\n')
          .filter(line => JSON.parse(line).event === 'applied').map(line => JSON.parse(line).action);
        await until(async () => existsSync(join(projects, 'Synthetic project')) && applied().length ? true : undefined, 15_000);
        const report = await post<{ status: number; data: { reportId: string; files: Record<string, string> } }>(
          '/api/doctor/v1/report', { areas: ['gateway', 'versions', 'mcp'] });
        assert.equal(report.status, 200);
        const bytes = await browser.evaluate<number[]>(`(async () => {
          const { csrf } = await (await fetch('/api/bootstrap')).json();
          const response = await fetch('/api/doctor/v1/report', { method: 'POST',
            headers: { 'content-type': 'application/json', 'x-oep-csrf': csrf },
            body: JSON.stringify({ reportId: ${JSON.stringify(report.data.reportId)} }) });
          if (!response.ok) throw Error(response.status);
          return Array.from(new Uint8Array(await response.arrayBuffer()));
        })()`);
        assert.deepEqual(Object.fromEntries(Object.entries(unzipSync(Uint8Array.from(bytes)))
          .map(([name, data]) => [name, strFromU8(data)])), report.data.files);
        const entries = readFileSync(proposalLog, 'utf8').trim().split('\n');
        assert.equal(entries.filter(line => JSON.parse(line).event === 'prepared').length, 6);
        assert.deepEqual(applied(), ['project']);
        await until(async () => (await browser.evaluate<boolean>("!!document.querySelector('#open-doctor')")) ? true : undefined, 1000);
        // Request paths never carry a query, so Doctor status must arrive in the body and render for every area.
        const versions = await post<{ status: number; data: { status?: unknown } }>('/api/doctor/v1/status', { area: 'versions' });
        assert.equal(versions.status, 200, JSON.stringify(versions.data));
        assert.equal(typeof versions.data.status, 'string');
        assert.equal(await browser.evaluate<number>("fetch('/api/doctor/v1/status?area=versions').then(response => response.status)"), 400);
        await browser.evaluate("document.querySelector('#open-doctor').click()");
        await browser.ready("document.querySelector('#doctor-panel').open && document.querySelector('#doctor-status').textContent === '' && " +
          "document.querySelectorAll('#doctor-areas > details dl').length === 11");
        assert.equal(await browser.evaluate<boolean>("document.querySelector('#doctor-areas').textContent.includes('要求路徑無效')"), false);
      } finally { await browser.close(); }
    } finally { await adapter.close(); }
  } finally { await runtime.stop(); }
});
