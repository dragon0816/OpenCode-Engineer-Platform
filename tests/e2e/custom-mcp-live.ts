// A custom MCP server the owner adds is trusted and usable at once: no trust step, no OEP restart, no re-pairing.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { customMcpName } from '../../apps/adapter/src/runs/custom-mcp.ts';
import { startRuntime } from '../../apps/launcher/src/runtime.ts';
import { until } from '../../scripts/phase0/probe-http.ts';
import { completion, toolCall } from './synthetic-completion.ts';
import type { WireRequest } from './synthetic-completion.ts';
import { dataDirectory } from './test-data.ts';

const root = dataDirectory();
const audit = join(root, 'launch');
const profile = join(root, 'profile');
mkdirSync(audit);
mkdirSync(profile);
const requests = new Map<string, string[]>();
const toolReplies = new Map<string, string>();
const modelSteps = new Map<string, { ready: boolean; release: PromiseWithResolvers<void> }>();
const mergedText = 'Keep going after the synthetic tool error.';
let restarts = 0;
const runtime = await startRuntime(audit, {
  url: 'http://example.invalid/v1', key: randomUUID(), alias: 'synthetic-mcp-live', isolatedJob: true,
  fetch: async (_target, init) => {
    const { model, messages, tools } = JSON.parse(String(init?.body)) as WireRequest;
    const text = JSON.stringify(messages.findLast(message => message.role === 'user' &&
      !JSON.stringify(message.content)?.includes(mergedText))?.content);
    const prompt = /SYNTHETIC-LIVE-\d/.exec(text)?.[0];
    if (prompt) requests.set(prompt, tools?.flatMap((tool) => tool.function?.name ?? []) ?? []);
    if (prompt === 'SYNTHETIC-LIVE-4' || prompt === 'SYNTHETIC-LIVE-5') {
      const result = messages.findLast(message => message.role === 'tool');
      if (!result) {
        const tool = tools?.find(tool => tool.function?.name?.endsWith('_synthetic_catalog'))?.function?.name;
        assert.ok(tool);
        const step = modelSteps.get(prompt)!;
        step.ready = true;
        await step.release.promise;
        return completion(model, [{ role: 'assistant', content: 'Synthetic partial answer.' },
          ...toolCall(0, 'call_synthetic_mcp', tool, { slow: prompt === 'SYNTHETIC-LIVE-5' })], 'tool_calls');
      }
      toolReplies.set(prompt, JSON.stringify(result.content));
      assert.match(JSON.stringify(messages[messages.indexOf(result) + 1]?.content), /Keep going after the synthetic tool error/);
      return completion(model, [{ role: 'assistant', content: 'Synthetic final answer after the tool error.' }], 'stop');
    }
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
    const ask = async (prompt: string) => {
      const { id } = await post('/api/projects/default/sessions', { agent: 'inspector' }, 201);
      const route = `/api/projects/default/sessions/${id}`;
      const run = randomUUID();
      await post(route + '/turns', { id: run, text: prompt, attachments: [], workbook: false }, 202);
      return { route, run };
    };
    const turn = async (prompt: string) => {
      await ask(prompt);
      return until(async () => requests.get(prompt), 30_000);
    };
    assert.deepEqual((await turn('SYNTHETIC-LIVE-1')).filter(name => name.startsWith('oep_custom_')), []);

    const cold = join(root, 'cold-server.mjs');
    const started = join(root, 'first-attempt');
    writeFileSync(cold, `
import { existsSync, writeFileSync } from 'node:fs';
import { setTimeout } from 'node:timers/promises';
if (!existsSync(${JSON.stringify(started)})) {
  writeFileSync(${JSON.stringify(started)}, '');
  await setTimeout(2500);
  process.exit(1);
}
await import(${JSON.stringify(new URL('../fixtures/mcp/stdio.mjs', import.meta.url).href)});
`);
    const created = await post('/api/settings/mcp/custom', {
      action: 'create', name: 'Synthetic live catalog', transport: 'stdio', enabled: true,
      command: [process.execPath, cold, '--tool-errors'], cwd: root, environment: [],
      timeouts: { startup: 5000, catalog: 5000, execution: 500 }, dataScope: 'Synthetic', appliesToProjects: ['default'],
    });
    const server = created.servers.find(({ id }: { id: string }) => id === created.changedId);
    // Adding the server is the owner's action: it is trusted, connected and needs no restart.
    assert.ok(server.trust?.sha256, 'the executable fingerprint is recorded');
    assert.equal(server.status, 'connecting');
    assert.equal(created.restartRequired, false);
    await until(async () => {
      const response = await fetch(origin + '/api/settings/mcp/status', { headers: { cookie } });
      assert.equal(response.status, 200);
      const status = (await response.json())[server.id];
      assert.ok(status === 'connecting' || status === 'connected', `unexpected status ${status}`);
      return status === 'connected' ? true : undefined;
    }, 35_000);
    assert.ok(existsSync(started), 'The failed cold launch ran before the successful retry');
    const workspace = created.workspaces.find(({ assistantId }: { assistantId: string }) => assistantId === 'main').id;
    await post('/api/settings/mcp/custom', { action: 'grant', id: server.id, workspace, enabled: true });
    const tool = `${customMcpName(server.id)}_synthetic_catalog`;
    assert.ok((await turn('SYNTHETIC-LIVE-2')).includes(tool), 'the new tool reaches the model without a restart');

    for (const [prompt, reason] of [['SYNTHETIC-LIVE-4', 'tool-execution-failed'], ['SYNTHETIC-LIVE-5', 'tool-execution-timeout']]) {
      const step = { ready: false, release: Promise.withResolvers<void>() };
      modelSteps.set(prompt, step);
      const { route, run } = await ask(prompt);
      await until(async () => step.ready || undefined, 30_000);
      const merged = await post(route + '/turns', { id: randomUUID(), text: mergedText, attachments: [], workbook: false, route: 'merge' }, 202);
      assert.equal(merged.routed.state, 'pending');
      step.release.resolve();
      const state = await until(async () => {
        const response = await fetch(origin + route + '/state', { headers: { cookie } });
        assert.equal(response.status, 200);
        const snapshot = await response.json();
        const record = snapshot.runs.find(({ id }: { id: string }) => id === run);
        if (record && ['verified', 'failed', 'indeterminate', 'cancelled'].includes(record.state)) return { snapshot, record };
      }, 30_000);
      assert.equal(state.record.state, 'verified', state.record.error);
      assert.ok(toolReplies.get(prompt)?.includes(reason), toolReplies.get(prompt));
      assert.ok(state.record.timing.tools.some((entry: { outcome: string }) => entry.outcome === 'error'));
      assert.ok(state.snapshot.messages.some((item: { text: string }) => item.text === 'Synthetic partial answer.'));
      assert.ok(state.snapshot.messages.some((item: { text: string }) => item.text === 'Synthetic final answer after the tool error.'));
    }

    const removed = await post('/api/settings/mcp/custom', { action: 'remove', id: server.id });
    assert.equal(removed.restartRequired, false);
    assert.equal((await turn('SYNTHETIC-LIVE-3')).includes(tool), false);
    assert.equal(restarts, 0, 'OEP did not restart');
    // The same pairing still works.
    assert.equal((await fetch(origin + '/api/settings/mcp/custom', { headers: { cookie } })).status, 200);
    console.log(JSON.stringify({ added: tool, coldStartRetried: true, failedToolTurnsVerified: toolReplies.size, restarts }));
  } finally {
    for (const { release } of modelSteps.values()) release.resolve();
    await adapter.close();
  }
} finally {
  const cleanup = await runtime.stop();
  assert.equal(cleanup.orphans, 0);
}
