// End-to-end test for plugins (外掛) on Gateway agents, phase 3 of PROPOSAL_APPLICATIONS_AND_PLUGINS (E.2): synthetic-notes
// enabled on one agent only. A Gateway turn with a synthetic model sees the plugin's Skill and its MCP tool on that agent
// and nothing on another; the composer lists /synthetic-notes:hello for that agent only; OEP expands the command; turning
// the plugin off removes its parts on the next turn; hooks never run. Synthetic fixtures only.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { customMcpName } from '../../apps/adapter/src/runs/custom-mcp.ts';
import { startRuntime } from '../../apps/launcher/src/runtime.ts';
import { sse, until } from '../../scripts/phase0/probe-http.ts';
import { completion, toolCall, type WireRequest } from './synthetic-completion.ts';
import { dataDirectory } from './test-data.ts';
import { waitForFixtureBroker, webAPI } from './web-api.ts';

type Json = Record<string, any>;
const fixtures = fileURLToPath(new URL('../fixtures/agent-plugins/', import.meta.url));
const alias = 'synthetic-agent-plugins';
/** The plugin server's ID includes a random part per install, so the tool name is known once the plugin is installed. */
let echoTool = '';
const json = async (response: Response, status = 200) => {
  const body = await response.json() as Json;
  assert.equal(response.status, status, JSON.stringify(body));
  return body;
};
/** The executable check a real install records, without Windows signature lookups. */
const fingerprint = (path: string) => ({ sha256: createHash('sha256').update(readFileSync(path)).digest('hex'), signer: null, thumbprint: null,
  signatureStatus: 'NotSigned' });
/** An in-memory credential store: these tests never touch Windows Credential Manager. */
const secrets = new Map<string, string>();
const credentials = {
  readCredentials: (names: string[]) => Object.fromEntries(names.map(name => [name, secrets.get(name)])),
  writeCredential: (name: string, value: string | null) => { if (value === null) secrets.delete(name); else secrets.set(name, value); },
};

test('a plugin enabled on one Gateway agent gives only that agent its Skill, MCP tool and commands; hooks never run', { timeout: 240_000 }, async () => {
  const root = mkdtempSync(join(dataDirectory(), 'agent-plugin-turns-'));
  const profile = join(root, 'profile');
  mkdirSync(profile);
  const seen = new Set<string>();
  const synthetic: typeof fetch = async (target, init) => {
    try { return await respond(target, init); }
    catch (error) {
      console.error('Synthetic plugin request failed:', (error as Error).message);
      throw error;
    }
  };
  const respond: typeof fetch = async (target, init) => {
    if (String(target).endsWith('/models')) return Response.json({ data: [{ id: alias }] });
    if (String(init?.body).includes('Reply with exactly OEP-READY.')) {
      return Response.json({ choices: [{ message: { content: 'OEP-READY' }, finish_reason: 'stop' }] });
    }
    const { model, messages, tools } = JSON.parse(String(init?.body)) as WireRequest;
    const names = tools?.map(({ function: fn }) => fn?.name) ?? [];
    const instructions = JSON.stringify(messages.filter(({ role }) => role === 'system'));
    const user = JSON.stringify(messages.findLast(({ role }) => role === 'user')?.content);
    const latest = messages.at(-1);
    const answer = (content: string) => completion(model, [{ role: 'assistant', content }], 'stop');
    if (user.includes('PLUGIN-ENABLED')) {
      assert.ok(names.includes(echoTool), `The plugin MCP tool is offered: ${names.join(', ')}`);
      assert.ok(names.includes('skill'));
      assert.match(instructions, /synthetic-notes-hello/);
      const result = JSON.stringify(latest?.content);
      if (latest?.role !== 'tool') return completion(model, toolCall(0, 'call_plugin_echo', echoTool, { text: 'SYNTHETIC-ECHO-7' }), 'tool_calls');
      if (result.includes('SYNTHETIC-ECHO-7')) {
        return completion(model, toolCall(1, 'call_plugin_resource', 'oep_file_read', { skill: 'synthetic-notes-hello', resource: 'reference.md' }), 'tool_calls');
      }
      assert.match(result, /Hello from the synthetic notes plugin/);
      seen.add('enabled');
      return answer('Synthetic plugin verified');
    }
    if (user.includes('PLUGIN-ABSENT')) {
      assert.ok(!names.includes(echoTool), 'No plugin MCP tool without the plugin');
      assert.doesNotMatch(instructions, /synthetic-notes-/);
      seen.add('absent');
      return answer('Synthetic plugin absent');
    }
    if (user.includes('執行外掛指令 /synthetic-notes:hello')) {
      assert.match(user, /Say hello to Ada using the hello Skill\./);
      seen.add('command');
      return answer('Synthetic command expanded');
    }
    if (user.includes('/synthetic-notes:hello')) {
      seen.add('unexpanded');
      return answer('Synthetic command not expanded');
    }
    return answer('Synthetic default');
  };
  const runtime = await startRuntime(root, { url: 'http://example.invalid/v1', alias, key: randomUUID(), fetch: synthetic,
    isolatedJob: true, mcpFingerprint: fingerprint }, profile);
  try {
    const app = await startAdapter(root, runtime, () => {}, false, undefined, undefined, undefined, credentials, undefined,
      { agentPluginDailyChecks: false });
    try {
      const api = await webAPI(app.pairURL());
      const agents = '/api/agents';
      const create = async (name: string) => (await json(await api.post(agents, { revision: (await json(await api.get(agents))).revision, name }), 201)).agent;
      const writer = await create('Synthetic plugin writer');
      const reader = await create('Synthetic plugin reader');

      // Install with 「同時啟用於」 the opening agent only (§F 6).
      const preview = await json(await api.post('/api/agent-plugins/preview', { source: { kind: 'folder', path: join(fixtures, 'synthetic-notes') } }));
      const listed = await json(await api.get('/api/agent-plugins'));
      assert.ok(listed.agents.some(({ id }: Json) => id === writer.id) && listed.agents.some(({ id }: Json) => id === reader.id));
      const installed = await json(await api.post('/api/agent-plugins/install', { token: preview.token, enableFor: [writer.id] }));
      assert.deepEqual(installed.plugins[0].enabledOn, [writer.id]);
      const detail = await json(await api.get(`${agents}/${writer.id}`));
      assert.deepEqual(detail.agent.plugins, ['synthetic-notes']);
      assert.deepEqual((await json(await api.get(`${agents}/${reader.id}`))).agent.plugins, []);
      assert.ok(detail.plugins.some(({ id, summary }: Json) => id === 'synthetic-notes' && summary.mcp === 1 && summary.skills === 2));
      // Plugin agents are listed as stored, not run (phase 3b).
      const pluginDetail = await json(await api.get('/api/agent-plugins/synthetic-notes'));
      assert.deepEqual(pluginDetail.components.filter(({ kind }: Json) => kind === 'agent').map(({ name }: Json) => name), ['reviewer']);
      assert.deepEqual(pluginDetail.settings, []);
      const serverId = pluginDetail.components.find(({ kind, name }: Json) => kind === 'mcp' && name === 'echo').derivedId as string;
      assert.match(serverId, /^[0-9a-f]{32}$/);
      echoTool = customMcpName(serverId) + '_echo';

      // The composer lists the plugin's commands for the enabled agent only.
      const commands = async (id: string) => (await json(await api.get('/api/agent-plugins/-/commands/' + id))).commands.map(({ name }: Json) => name);
      assert.deepEqual(await commands(writer.id), ['/synthetic-notes:hello', '/synthetic-notes:summarize']);
      assert.deepEqual(await commands(reader.id), []);

      // The plugin server follows the plugin and is reachable once an agent has it.
      await until(async () => {
        const server = (await json(await api.get('/api/settings/mcp/custom'))).servers.find(({ id }: Json) => id === serverId);
        return server?.enabled && server.status === 'connected' ? true : undefined;
      }, 120_000);
      const blocked = await json(await api.post('/api/settings/mcp/custom', { action: 'remove', id: serverId }), 409);
      assert.equal(blocked.errorDetail.code, 'agent-plugin-managed');

      const session = async (agent: Json) => {
        const workspace = agent.workspaces.find(({ isDefault }: Json) => isDefault).id;
        const route = `${agents}/${agent.id}/workspaces/${workspace}/sessions`;
        const { id } = await json(await api.post(route, {}), 201);
        await waitForFixtureBroker(runtime.client, join(runtime.root, 'agents', agent.id, 'model-work', id));
        return `${route}/${id}`;
      };
      const turn = async (route: string, text: string, expected: string) => {
        const events = new AbortController();
        try {
          const response = await api.get(route + '/events', events.signal);
          assert.equal(response.status, 200);
          const id = randomUUID();
          await json(await api.post(route + '/turns', { id, text, attachments: [], workbook: false }), 202);
          const deadline = AbortSignal.any([events.signal, AbortSignal.timeout(60_000)]);
          for await (const frame of sse(response.body!, deadline)) {
            if (JSON.parse(frame).kind !== 'refresh') continue;
            const state = await json(await api.get(route + '/state', deadline));
            const run = state.runs.at(-1);
            if (run?.id !== id || !['verified', 'failed', 'indeterminate', 'cancelled'].includes(run.state)) continue;
            assert.equal(run.state, 'verified', JSON.stringify(run));
            assert.ok(state.messages.some(({ text: reply }: Json) => reply?.includes(expected)), JSON.stringify(state.messages));
            return state;
          }
          assert.fail('Session events ended before the turn finished');
        } finally { events.abort(); }
      };
      const writing = await session(writer);
      await turn(writing, 'PLUGIN-ENABLED: use the synthetic plugin', 'Synthetic plugin verified');
      const reading = await session(reader);
      await turn(reading, 'PLUGIN-ABSENT: no plugin here', 'Synthetic plugin absent');

      // /plugin:command: OEP expands it for the enabled agent; for the other agent it stays an ordinary message.
      const expanded = await turn(writing, '/synthetic-notes:hello Ada', 'Synthetic command expanded');
      assert.ok(expanded.messages.some(({ text }: Json) => text?.startsWith('執行外掛指令 /synthetic-notes:hello')));
      await turn(reading, '/synthetic-notes:hello Ada', 'Synthetic command not expanded');

      // Turning the plugin off removes exactly its parts on the next turn.
      const current = (await json(await api.get(`${agents}/${writer.id}`))).agent;
      await json(await api.post(`${agents}/${writer.id}`, { action: 'edit', revision: current.revision, plugins: [] }));
      assert.deepEqual(await commands(writer.id), []);
      await turn(writing, 'PLUGIN-ABSENT: plugin turned off', 'Synthetic plugin absent');
      assert.deepEqual([...seen].sort(), ['absent', 'command', 'enabled', 'unexpanded']);
    } finally { await app.close(); }
  } finally { await runtime.stop(); }
  // No hook ever ran: the synthetic hook script would leave this marker in the plugin data or copy.
  const markers = ['agent-plugins', 'agent-plugins-data'].map(folder => join(root, folder)).filter(existsSync)
    .flatMap(folder => readdirSync(folder, { recursive: true, encoding: 'utf8' }).filter(path => path.endsWith('hook-ran.marker')));
  assert.deepEqual(markers, []);
});
