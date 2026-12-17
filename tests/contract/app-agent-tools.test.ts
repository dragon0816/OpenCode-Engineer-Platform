// The manifest's components.agentTools (Knowledge pipeline design §5, §6.2). Synthetic packages only.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { verifyPackage } from '../../apps/adapter/src/plugins/package.ts';
import { PluginError } from '../../apps/adapter/src/plugins/zip.ts';
import { sampleID, samplePlugin } from '../fixtures/plugins/package.ts';
import { pluginHttpError } from '../../apps/adapter/src/plugins/http.ts';
import { startBrokerMcp } from '../../apps/adapter/src/opencode/broker-mcp.ts';
import { applicationToolName, knowledgeTool, readFileTool, sessionPermissions } from '../../apps/adapter/src/opencode/permissions.ts';
import { discoverRemoteMcp } from '../../apps/adapter/src/opencode/remote-mcp-broker.ts';
import { ToolTickets } from '../../apps/adapter/src/opencode/tool-tickets.ts';

export const syntheticTools = [
  { name: 'oep_syn_find', description: 'Finds synthetic cards. It only retrieves.', worker: sampleID + '.worker',
    inputSchema: { type: 'object', properties: { kb: { type: 'string' }, title: { type: 'string' } }, required: ['kb'],
      additionalProperties: false },
    repository: { argument: 'kb' }, stage: ['.index/index.sqlite'] },
  { name: 'oep_syn_list', description: 'Lists granted synthetic repositories.', worker: sampleID + '.worker',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }, repository: { granted: true },
    stage: ['.index/summary.json'] },
];

const pack = (agentTools: unknown[], format: 'oep.app/v1' | 'oep.plugin/v1' = 'oep.app/v1') =>
  verifyPackage(samplePlugin({ runtime: true, format, agentTools }));
const invalid = (error: unknown) => error instanceof PluginError && error.code === 'invalid-package';

test('agentTools parse with an argument or granted repository scope and the paths to stage', () => {
  const tools = pack(syntheticTools).manifest.components.agentTools;
  assert.deepEqual(tools.map(({ name, repository, stage }) => ({ name, repository, stage })), [
    { name: 'oep_syn_find', repository: { argument: 'kb' }, stage: ['.index/index.sqlite'] },
    { name: 'oep_syn_list', repository: { granted: true }, stage: ['.index/summary.json'] },
  ]);
  assert.deepEqual(verifyPackage(samplePlugin({ runtime: true, format: 'oep.app/v1' })).manifest.components.agentTools, []);
});

test('agentTools refuse core names, unknown workers, a missing argument, .git paths and the old manifest format', () => {
  const [find] = syntheticTools;
  for (const bad of [
    { ...find, name: 'oep_help' }, { ...find, name: 'oep_knowledge_ask' }, { ...find, name: 'Bad-Name' }, { ...find, name: 'syn_find' }, { ...find, name: 'oep_custom_find' },
    { ...find, worker: sampleID + '.other' },
    { ...find, repository: { argument: 'missing' } },
    { ...find, inputSchema: { type: 'object', properties: { kb: { type: 'string' } } } },
    { ...find, repository: { granted: false } }, { ...find, repository: { argument: 'kb', granted: true } },
    { ...find, stage: ['.git/config'] }, { ...find, stage: ['../outside'] },
    { ...find, inputSchema: { type: 'array' } }, { ...find, extra: true },
  ]) assert.throws(() => pack([bad]), invalid, JSON.stringify(bad));
  assert.throws(() => pack([find, find]), invalid);
  assert.throws(() => pack(syntheticTools, 'oep.plugin/v1'), invalid);
});

test('Gateway turns are allowed only well-formed Application tool names, never core broker tools', () => {
  const allowed = (names: string[]) => sessionPermissions({ origin: 'web', agentID: 'main', applicationTools: names })
    .filter(({ effect }) => effect === 'allow').map(({ action }) => action);
  const base = allowed([]);
  const added = allowed(['oep_syn_find', 'oep_syn_list', 'oep_help_search', 'oep_knowledge_ask', 'oep_custom_x_y', readFileTool, 'Bad-Name'])
    .filter(action => !base.includes(action));
  assert.deepEqual(added, ['oep_syn_find', 'oep_syn_list']);
  assert.equal(applicationToolName(readFileTool), false);
  assert.equal(applicationToolName('oep_syn_find'), true);
});

test('the broker lists Application tools read-only, skips names OEP already serves and swaps the list', async () => {
  const tickets = new ToolTickets();
  const broker = await startBrokerMcp(tickets, await discoverRemoteMcp([], text => text));
  try {
    const { url, headers } = broker.config;
    const rpc = async (method: string, params?: unknown) => (await fetch(url, { method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json();
    const listed = async () => ((await rpc('tools/list')).result.tools as { name: string; annotations?: { readOnlyHint?: boolean } }[])
      .filter(({ name }) => name.startsWith('syn_') || name === 'knowledge_ask');
    const definition = (name: string) => ({ name, description: 'Synthetic', validate: () => true,
      inputSchema: { type: 'object', properties: {}, additionalProperties: false } });
    broker.setApplicationTools([definition('oep_syn_find'), definition('oep_syn_find'), definition(knowledgeTool)]);
    const first = await listed();
    assert.deepEqual(first.map(({ name }) => name).sort(), ['knowledge_ask', 'syn_find']);
    assert.equal(first.find(({ name }) => name === 'syn_find')?.annotations?.readOnlyHint, true);
    assert.ok(tickets.brokered('oep_syn_find') && tickets.brokered(knowledgeTool));
    broker.setApplicationTools([definition('oep_syn_list')]);
    assert.deepEqual((await listed()).map(({ name }) => name).sort(), ['knowledge_ask', 'syn_list']);
    assert.ok(!tickets.brokered('oep_syn_find') && tickets.brokered(knowledgeTool), 'a core tool is never removed by the swap');
    broker.setApplicationTools([]);
    assert.deepEqual((await listed()).map(({ name }) => name), ['knowledge_ask']);
  } finally { await broker.close(); }
});

test('a known Application error reaches the page with its code and params; an unknown one keeps no params', () => {
  const mapped = pluginHttpError(new PluginError('helper-failed', { helper: 'codex', failure: 'timeout', reason: 'synthetic' }));
  assert.equal(mapped?.status, 502);
  assert.deepEqual({ code: mapped?.detail.code, params: mapped?.detail.params },
    { code: 'plugin-helper-failed', params: { helper: 'codex', failure: 'timeout', reason: 'synthetic' } });
  assert.equal(pluginHttpError(new PluginError('repo-dirty'))?.detail.params, undefined);
  assert.equal(pluginHttpError(new PluginError('not-a-known-code', { x: 1 })), undefined);
});
