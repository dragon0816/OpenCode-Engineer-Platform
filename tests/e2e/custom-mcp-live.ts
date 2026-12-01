// A custom MCP server the owner adds is trusted and usable at once: no trust step, no OEP restart, no re-pairing.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { customMcpName } from '../../apps/adapter/src/runs/custom-mcp.ts';
import { startRuntime } from '../../apps/launcher/src/runtime.ts';
import { until } from '../../scripts/phase0/probe-http.ts';
import { completion } from './synthetic-completion.ts';
import type { WireRequest } from './synthetic-completion.ts';
import { dataDirectory } from './test-data.ts';

const root = dataDirectory();
const audit = join(root, 'launch');
const profile = join(root, 'profile');
mkdirSync(audit);
mkdirSync(profile);
const requests = new Map<string, string[]>();
let restarts = 0;
const runtime = await startRuntime(audit, {
  url: 'http://example.invalid/v1', key: randomUUID(), alias: 'synthetic-mcp-live', isolatedJob: true,
  fetch: async (_target, init) => {
    const { model, messages, tools } = JSON.parse(String(init?.body)) as WireRequest;
    const text = JSON.stringify(messages.at(-1)?.content);
    const prompt = /SYNTHETIC-LIVE-\d/.exec(text)?.[0];
    if (prompt) requests.set(prompt, tools?.flatMap((tool) => tool.function?.name ?? []) ?? []);
    return completion(model, [{ role: 'assistant', content: 'Synthetic reply' }], 'stop');
  },
}, profile, []);
try {
  const adapter = await startAdapter(root, runtime, () => undefined, false, () => { restarts++; });
  try {
    const launch = new URL(adapter.pairURL());
    const origin = launch.origin;
    const paired = await fetch(origin + '/api/pair', { method: 'POST', headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ ticket: new URLSearchParams(launch.hash.slice(1)).get('pair') }) });
    assert.equal(paired.status, 200);
    const cookie = paired.headers.get('set-cookie')!.split(';')[0];
    const { csrf } = await paired.json();
    const post = async (path: string, data: object, status = 200) => {
      const response = await fetch(origin + path, { method: 'POST',
        headers: { cookie, origin, 'x-oep-csrf': csrf, 'content-type': 'application/json' }, body: JSON.stringify(data) });
      const body = await response.json();
      assert.equal(response.status, status, JSON.stringify(body));
      return body;
    };
    const turn = async (prompt: string) => {
      const { id } = await post('/api/projects/default/sessions', { agent: 'inspector' }, 201);
      await post(`/api/projects/default/sessions/${id}/turns`, { id: randomUUID(), text: prompt, attachments: [], workbook: false }, 202);
      return until(async () => requests.get(prompt), 30_000);
    };
    assert.deepEqual((await turn('SYNTHETIC-LIVE-1')).filter(name => name.startsWith('oep_custom_')), []);

    const created = await post('/api/settings/mcp/custom', {
      action: 'create', name: 'Synthetic live catalog', transport: 'stdio', enabled: true,
      command: [process.execPath, resolve('tests/fixtures/mcp/stdio.mjs')], cwd: root, environment: [],
      timeouts: { startup: 5000, catalog: 5000, execution: 5000 }, dataScope: 'Synthetic', appliesToProjects: ['default'],
    });
    const server = created.servers.find(({ id }: { id: string }) => id === created.changedId);
    // Adding the server is the owner's action: it is trusted, connected and needs no restart.
    assert.ok(server.trust?.sha256, 'the executable fingerprint is recorded');
    assert.equal(server.status, 'connected');
    assert.equal(created.restartRequired, false);
    const workspace = created.workspaces.find(({ assistantId }: { assistantId: string }) => assistantId === 'main').id;
    await post('/api/settings/mcp/custom', { action: 'grant', id: server.id, workspace, enabled: true });
    const tool = `${customMcpName(server.id)}_synthetic_catalog`;
    assert.ok((await turn('SYNTHETIC-LIVE-2')).includes(tool), 'the new tool reaches the model without a restart');

    const removed = await post('/api/settings/mcp/custom', { action: 'remove', id: server.id });
    assert.equal(removed.restartRequired, false);
    assert.equal((await turn('SYNTHETIC-LIVE-3')).includes(tool), false);
    assert.equal(restarts, 0, 'OEP did not restart');
    // The same pairing still works.
    assert.equal((await fetch(origin + '/api/settings/mcp/custom', { headers: { cookie } })).status, 200);
    console.log(JSON.stringify({ added: tool, restarts }));
  } finally { await adapter.close(); }
} finally {
  const cleanup = await runtime.stop();
  assert.equal(cleanup.orphans, 0);
}
