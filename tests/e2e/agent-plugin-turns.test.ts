// End-to-end test for plugins (外掛) on Gateway agents, phase 3 of PROPOSAL_APPLICATIONS_AND_PLUGINS (E.2): synthetic-notes
// enabled on one agent only. A Gateway turn with a synthetic model sees the plugin's Skill and its MCP tool on that agent
// and nothing on another; the composer lists /synthetic-notes:hello for that agent only; OEP expands the command; turning
// the plugin off removes its parts on the next turn; hooks never run. Isolation: the other agent cannot reach the plugin's
// Skill, MCP tool or Skill file by naming them; Telegram expands commands for the bound agent only; turning the plugin off
// mid-turn stops the turn before its tool runs and fails a queued command clearly; a pending runtime restart still keeps
// the parts away from the agent. Synthetic fixtures only.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { refusedToolNote } from '../../apps/adapter/src/opencode/scoped-completion.ts';
import { customMcpName } from '../../apps/adapter/src/runs/custom-mcp.ts';
import type { Update } from '../../apps/adapter/src/telegram/inbox.ts';
import { TelegramApi } from '../../apps/adapter/src/telegram/poller.ts';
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

/** A synthetic Telegram bot for the owner's private chat: the updates the test queues and the replies the bot sends. */
const owner = 4242;
const telegramToken = 'OEP_TELEGRAM_SAMPLE_BOT_TOKEN';
const updates: Update[] = [];
const deliveries: string[] = [];
class SyntheticTelegram extends TelegramApi {
  override async call<T>(method: string, payload: unknown): Promise<T> {
    if (method === 'getMe') return { id: 83, is_bot: true, username: 'SyntheticPluginBot' } as T;
    if (method === 'getUpdates') {
      const batch = updates.filter(({ update_id }) => update_id >= Number((payload as { offset?: number }).offset ?? 0));
      if (!batch.length) await delay(50);
      return batch as T;
    }
    if (method === 'sendMessage') deliveries.push((payload as { text: string }).text);
    if (method === 'sendMessage' || method === 'editMessageText') return { message_id: deliveries.length + 1 } as T;
    return true as T;
  }
}
const telegram = {
  readCredentials: (names: string[]) => Object.fromEntries(names.map((name) => [name, name === telegramToken ? '83:' + randomUUID() :
    name === 'OEP_TELEGRAM_ALLOWED_USER_ID' ? String(owner) : undefined])),
  createApi: (value: string) => new SyntheticTelegram(value),
};
const finalStates = ['verified', 'failed', 'indeterminate', 'cancelled'];

test('a plugin enabled on one Gateway agent gives only that agent its Skill, MCP tool and commands; hooks never run', { timeout: 300_000 }, async () => {
  const root = mkdtempSync(join(dataDirectory(), 'agent-plugin-turns-'));
  const profile = join(root, 'profile');
  mkdirSync(profile);
  const seen = new Set<string>();
  /** Tool results the agent without the plugin got when it named the plugin's parts itself. */
  const forged: string[] = [];
  const midTurn = { reached: Promise.withResolvers<void>(), release: Promise.withResolvers<void>() };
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
    const result = JSON.stringify(latest?.content);
    const step = latest?.role === 'tool' ? latest.tool_call_id : undefined;
    if (user.includes('PLUGIN-ENABLED')) {
      assert.ok(names.includes(echoTool), `The plugin MCP tool is offered: ${names.join(', ')}`);
      assert.ok(names.includes('skill'));
      assert.match(instructions, /synthetic-notes-hello/);
      // The same calls the other agent makes below work here, so their refusal there is the plugin's isolation.
      if (!step) return completion(model, toolCall(0, 'call_plugin_skill', 'skill', { id: 'synthetic-notes-hello' }), 'tool_calls');
      if (step === 'call_plugin_skill') {
        assert.match(result, /reply with its greeting line/);
        return completion(model, toolCall(0, 'call_plugin_echo', echoTool, { text: 'SYNTHETIC-ECHO-7' }), 'tool_calls');
      }
      if (step === 'call_plugin_echo') {
        assert.ok(result.includes('SYNTHETIC-ECHO-7'), result);
        return completion(model, toolCall(1, 'call_plugin_resource', 'oep_file_read', { skill: 'synthetic-notes-hello', resource: 'reference.md' }), 'tool_calls');
      }
      assert.match(result, /Hello from the synthetic notes plugin/);
      seen.add('enabled');
      return answer('Synthetic plugin verified');
    }
    if (user.includes('PLUGIN-FORGED')) {
      // The agent without the plugin names the plugin's Skill, MCP tool or Skill file itself: each one is refused.
      assert.ok(!names.includes(echoTool), 'No plugin MCP tool without the plugin');
      assert.doesNotMatch(instructions, /synthetic-notes-/);
      if (step) {
        forged.push(result);
        seen.add('forged');
        return answer('Synthetic plugin refused');
      }
      if (user.includes('PLUGIN-FORGED-SKILL')) return completion(model, toolCall(0, 'call_forged_skill', 'skill', { id: 'synthetic-notes-hello' }), 'tool_calls');
      if (user.includes('PLUGIN-FORGED-TOOL')) return completion(model, toolCall(0, 'call_forged_echo', echoTool, { text: 'SYNTHETIC-FORGED-ECHO' }), 'tool_calls');
      return completion(model, toolCall(0, 'call_forged_resource', 'oep_file_read', { skill: 'synthetic-notes-hello', resource: 'reference.md' }), 'tool_calls');
    }
    if (user.includes('PLUGIN-MIDTURN')) {
      // The model is still answering when the owner turns the plugin off; it then asks for the plugin's tool.
      if (!step) {
        midTurn.reached.resolve();
        await midTurn.release.promise;
        return completion(model, toolCall(0, 'call_midturn_echo', echoTool, { text: 'SYNTHETIC-MIDTURN-ECHO' }), 'tool_calls');
      }
      if (result.includes('SYNTHETIC-MIDTURN-ECHO')) seen.add('midturn-echo');
      return answer('Synthetic mid-turn finished');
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
  const reload = runtime.reloadCustomMcp;
  try {
    const app = await startAdapter(root, runtime, () => {}, true, undefined, telegram, undefined, credentials, undefined,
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
      // Plugin agents are listed as stored; agent-plugin-subagents.test.ts runs them as sub-agents (phase 3b).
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
      const runs = async (route: string) => (await json(await api.get(route + '/state'))).runs as Json[];
      const settled = (route: string, find: (runs: Json[]) => Json | undefined) => until(async () => {
        const run = find(await runs(route));
        return run && finalStates.includes(run.state) ? run : undefined;
      }, 60_000);
      const setPlugins = async (agent: Json, plugins: string[]) => {
        const current = (await json(await api.get(`${agents}/${agent.id}`))).agent;
        return json(await api.post(`${agents}/${agent.id}`, { action: 'edit', revision: current.revision, plugins }));
      };
      const connected = () => until(async () => {
        const server = (await json(await api.get('/api/settings/mcp/custom'))).servers.find(({ id }: Json) => id === serverId);
        return server?.enabled && server.status === 'connected' ? true : undefined;
      }, 120_000);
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

      // The agent without the plugin cannot reach its Skill, MCP tool or Skill file by naming them. The Skill and MCP tool
      // calls are dropped unrun (the model never gets a result); the Skill file read answers that the file is unavailable.
      await turn(reading, 'PLUGIN-FORGED-SKILL: load the plugin Skill directly', refusedToolNote);
      await turn(reading, 'PLUGIN-FORGED-TOOL: call the plugin MCP tool directly', refusedToolNote);
      assert.deepEqual(forged, []);
      await turn(reading, 'PLUGIN-FORGED-FILE: read the plugin Skill file directly', 'Synthetic plugin refused');
      assert.equal(forged.length, 1);
      assert.doesNotMatch(forged[0], /Hello from the synthetic notes plugin/);
      assert.match(forged[0], /This Skill resource is unavailable/);

      // 能力 → MCP keeps a plugin server's allowed projects editable; everything else stays with the plugin.
      const projects = await json(await api.post('/api/settings/mcp/custom', { action: 'projects', id: serverId, appliesToProjects: ['default'] }));
      assert.equal(projects.changedId, serverId);
      const listedServer = projects.servers.find(({ id }: Json) => id === serverId);
      assert.deepEqual(listedServer.appliesToProjects, ['default']);
      const renamed = await json(await api.post('/api/settings/mcp/custom', { ...listedServer, action: 'update', name: 'Renamed' }), 409);
      assert.equal(renamed.errorDetail.code, 'agent-plugin-managed');

      // Telegram: the bot's bound agent decides whether /plugin:command is expanded.
      let updateId = 1;
      const telegramTurn = async (text: string, expected: string) => {
        updates.push({ update_id: updateId, message: { message_id: updateId, date: Math.floor(Date.now() / 1000), chat: { id: owner, type: 'private' },
          from: { id: owner }, text } });
        updateId += 1;
        await until(async () => deliveries.some(reply => reply.includes(expected)) || undefined, 60_000);
      };
      const bound = (await json(await api.post('/api/settings/channels', { action: 'bind', confirmed: true, credentialRef: telegramToken,
        agentId: writer.id }))).accounts.find(({ agentId }: Json) => agentId === writer.id);
      assert.ok(bound, 'The synthetic bot is bound to the agent with the plugin');
      await telegramTurn('/synthetic-notes:hello Ada', 'Synthetic command expanded');
      const before = seen.has('unexpanded');
      seen.delete('unexpanded');
      await until(async () => {
        const response = await api.post('/api/settings/channels', { action: 'rebind', confirmed: true, accountId: bound.accountId,
          bindingRevision: bound.bindingRevision, agentId: reader.id });
        if (response.status === 409) return undefined;
        await json(response);
        return true;
      }, 60_000);
      await telegramTurn('/synthetic-notes:hello Bea', 'Synthetic command not expanded');
      assert.ok(before && seen.has('unexpanded'));

      // Turning the plugin off mid-turn stops the turn before the plugin tool runs, and a /plugin:command that waited in
      // the queue fails clearly when its turn starts. Sending the same message again is answered, not refused.
      const earlier = new Set((await runs(writing)).map(({ id }) => id));
      const held = randomUUID();
      await json(await api.post(writing + '/turns', { id: held, text: 'PLUGIN-MIDTURN: wait for the owner', attachments: [], workbook: false }), 202);
      await midTurn.reached.promise;
      const queued = { id: randomUUID(), text: '/synthetic-notes:hello Ada', attachments: [], workbook: false, route: 'queue' };
      const routed = await api.post(writing + '/turns', queued);
      assert.ok([200, 202].includes(routed.status), String(routed.status));
      const disabling = setPlugins(writer, []);
      await until(async () => (await json(await api.get(`${agents}/${writer.id}`))).agent.plugins.length === 0 || undefined, 30_000);
      midTurn.release.resolve();
      const stopped = await settled(writing, list => list.find(({ id }) => id === held));
      assert.notEqual(stopped.state, 'verified', JSON.stringify(stopped));
      assert.ok(!seen.has('midturn-echo'), 'The plugin tool did not run after the plugin was turned off');
      await disabling;
      const commandRun = await settled(writing, list => list.find(({ id }) => !earlier.has(id) && id !== held));
      assert.equal(commandRun.state, 'failed', JSON.stringify(commandRun));
      assert.equal(commandRun.errorDetail?.code, 'agent-plugin-command-changed', JSON.stringify(commandRun));
      await setPlugins(writer, ['synthetic-notes']);
      await connected();
      const again = await api.post(writing + '/turns', queued);
      assert.notEqual(again.status, 409, JSON.stringify(await again.clone().json()));
      await again.body?.cancel();

      // Turning the plugin off removes exactly its parts on the next turn.
      await setPlugins(writer, []);
      assert.deepEqual(await commands(writer.id), []);
      await turn(writing, 'PLUGIN-ABSENT: plugin turned off', 'Synthetic plugin absent');
      await setPlugins(writer, ['synthetic-notes']);
      await connected();

      // While a runtime restart is pending, the agent the plugin was turned off for no longer gets its parts.
      runtime.reloadCustomMcp = async () => { throw new Error('Synthetic restart pending'); };
      const pending = await setPlugins(writer, []);
      assert.equal(pending.restartRequired, true);
      assert.deepEqual(await commands(writer.id), []);
      await turn(writing, 'PLUGIN-ABSENT: plugin turned off, restart pending', 'Synthetic plugin absent');
      runtime.reloadCustomMcp = reload;
      assert.deepEqual([...seen].sort(), ['absent', 'command', 'enabled', 'forged', 'unexpanded']);
    } finally { await app.close(); }
  } finally {
    runtime.reloadCustomMcp = reload;
    await runtime.stop();
  }
  // No hook ever ran: the synthetic hook script would leave this marker in the plugin data or copy.
  const markers = ['agent-plugins', 'agent-plugins-data'].map(folder => join(root, folder)).filter(existsSync)
    .flatMap(folder => readdirSync(folder, { recursive: true, encoding: 'utf8' }).filter(path => path.endsWith('hook-ran.marker')));
  assert.deepEqual(markers, []);
});
