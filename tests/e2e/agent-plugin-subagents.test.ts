// End-to-end test for plugin agents run as sub-agents on Gateway agents, phase 3b of PROPOSAL_APPLICATIONS_AND_PLUGINS
// (C.5), with a synthetic Gateway model: synthetic-notes enabled on one agent. The parent turn calls oep_run_plugin_agent;
// the reviewer sub-agent runs with its template instructions and only the file reader (its `tools: Read, Grep`); the card
// shows under the turn and the reply returns as the tool result; the sub-agent has no sidebar entry. Stop on the card and
// the parent's Stop end it; the agent without the plugin has no such tool and cannot call it; turning the plugin off
// mid-run stops it. An agent whose default is an external helper runs its sub-agent on the Gateway model of a conversation
// switched to Gateway; the run view and Stop answer with the top-level task (redaction itself is checked in the contract
// test: the gateway already removes its key in transit); a sub-agent left running when OEP stopped is closed with its
// child turn at the next start. Synthetic fixtures only.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { refusedToolNote } from '../../apps/adapter/src/opencode/scoped-completion.ts';
import { startRuntime } from '../../apps/launcher/src/runtime.ts';
import { sse, until } from '../../scripts/phase0/probe-http.ts';
import { completion, toolCall, type WireRequest } from './synthetic-completion.ts';
import { dataDirectory } from './test-data.ts';
import { waitForFixtureBroker, webAPI } from './web-api.ts';

type Json = Record<string, any>;
const fixtures = fileURLToPath(new URL('../fixtures/agent-plugins/', import.meta.url));
const alias = 'synthetic-plugin-subagents';
const tool = 'oep_run_plugin_agent';
const reviewer = 'synthetic-notes:reviewer';
const json = async (response: Response, status = 200) => {
  const body = await response.json() as Json;
  assert.equal(response.status, status, JSON.stringify(body));
  return body;
};
const fingerprint = (path: string) => ({ sha256: createHash('sha256').update(readFileSync(path)).digest('hex'), signer: null, thumbprint: null,
  signatureStatus: 'NotSigned' });
const secrets = new Map<string, string>();
const credentials = {
  readCredentials: (names: string[]) => Object.fromEntries(names.map(name => [name, secrets.get(name)])),
  writeCredential: (name: string, value: string | null) => { if (value === null) secrets.delete(name); else secrets.set(name, value); },
};
const finalStates = ['verified', 'failed', 'indeterminate', 'cancelled'];
type Hold = { reached: PromiseWithResolvers<void>; ended: PromiseWithResolvers<void> };
const hold = (): Hold => ({ reached: Promise.withResolvers(), ended: Promise.withResolvers() });

test('a Gateway agent runs its plugin agent as a run-scoped sub-agent with narrowed tools; Stop and turning the plugin off end it',
  { timeout: 420_000 }, async () => {
  const root = mkdtempSync(join(dataDirectory(), 'agent-plugin-subagents-'));
  const profile = join(root, 'profile');
  mkdirSync(profile);
  const seen = new Set<string>();
  const results = new Map<string, string>();
  const holds = { card: hold(), parent: hold(), disable: hold() };
  const synthetic: typeof fetch = async (target, init) => {
    try { return await respond(target, init); }
    catch (error) {
      if ((error as Error).name !== 'AbortError') console.error('Synthetic sub-agent request failed:', (error as Error).message);
      throw error;
    }
  };
  const respond: typeof fetch = async (target, init) => {
    if (String(target).endsWith('/models')) return Response.json({ data: [{ id: alias }] });
    if (String(init?.body).includes('Reply with exactly OEP-READY.')) {
      return Response.json({ choices: [{ message: { content: 'OEP-READY' }, finish_reason: 'stop' }] });
    }
    const { model, messages, tools } = JSON.parse(String(init?.body)) as WireRequest & { tools?: Json[] };
    const names = tools?.map(({ function: fn }) => fn?.name) ?? [];
    const all = JSON.stringify(messages);
    const user = JSON.stringify(messages.findLast(({ role }) => role === 'user')?.content);
    const latest = messages.at(-1);
    const step = latest?.role === 'tool' ? latest.tool_call_id : undefined;
    const answer = (content: string) => completion(model, [{ role: 'assistant', content }], 'stop');
    const run = (id: string, task: string) => completion(model, toolCall(0, id, tool, { agent: reviewer, task }), 'tool_calls');

    // The sub-agent: the template body is its instructions, and its tools are only what `tools: Read, Grep` allows.
    if (user.includes('SUBAGENT-TASK')) {
      assert.match(all, /You review synthetic notes\. Reply with one sentence about their clarity\./);
      assert.match(all, /synthetic-notes:reviewer/);
      assert.match(all, /cannot start sub-agents/);
      assert.doesNotMatch(all, /model: sonnet/, 'The frontmatter never reaches the model');
      assert.deepEqual(names, ['oep_file_read'], `Narrowed tools: ${names.join(', ')}`);
      const held = user.includes('SUBAGENT-TASK-CARD') ? holds.card : user.includes('SUBAGENT-TASK-PARENT') ? holds.parent :
        user.includes('SUBAGENT-TASK-DISABLE') ? holds.disable : undefined;
      if (held) {
        // The sub-agent is still thinking when the owner stops it or turns the plugin off: its request is abandoned.
        held.reached.resolve();
        await new Promise<void>(resolve => {
          if (init?.signal?.aborted) resolve();
          init?.signal?.addEventListener('abort', () => resolve(), { once: true });
          setTimeout(resolve, 80_000).unref();
        });
        held.ended.resolve();
        throw new DOMException('The synthetic sub-agent request was abandoned', 'AbortError');
      }
      seen.add(user.includes('SUBAGENT-TASK-HELPER') ? 'helper-subagent' : 'subagent');
      return answer('SUBAGENT-REPLY: The note is clear.');
    }
    if (user.includes('SUBAGENT-')) {
      // The parent: its tool lists only its own plugin agents.
      assert.ok(names.includes(tool), `The parent has ${tool}: ${names.join(', ')}`);
      const definition = (tools as Json[]).find(({ function: fn }) => fn?.name === tool)!.function as Json;
      assert.match(definition.description, /synthetic-notes:reviewer: Reviews a synthetic note for clarity\./);
      assert.deepEqual(definition.parameters.properties.agent.enum, [reviewer]);
      const scenario = user.includes('SUBAGENT-RUN') ? 'run' : user.includes('SUBAGENT-CARD') ? 'card' : user.includes('SUBAGENT-PARENT') ? 'parent'
        : user.includes('SUBAGENT-HELPER') ? 'helper' : 'disable';
      if (!step) return run('call_' + scenario, `SUBAGENT-TASK-${scenario.toUpperCase()}: Review this note: The sky is blue.`);
      results.set(scenario, JSON.stringify(latest?.content));
      return answer(`Parent finished ${scenario}`);
    }
    if (user.includes('ABSENT-TOOL')) {
      assert.ok(!names.includes(tool), 'The agent without the plugin has no plugin-agent tool');
      seen.add('absent');
      return answer('No plugin agents here');
    }
    if (user.includes('FORGED-TOOL')) {
      if (step) return answer('Forged call answered');
      return run('call_forged', 'SUBAGENT-TASK-FORGED: Review this note.');
    }
    return answer('Synthetic default');
  };
  const runtime = await startRuntime(root, { url: 'http://example.invalid/v1', alias, key: randomUUID(), fetch: synthetic,
    isolatedJob: true, mcpFingerprint: fingerprint }, profile);
  try {
    const start = () => startAdapter(root, runtime, () => {}, true, undefined, undefined, undefined, credentials, undefined,
      { agentPluginDailyChecks: false });
    let app = await start();
    try {
      const api = await webAPI(app.pairURL());
      const agents = '/api/agents';
      const create = async (name: string) => (await json(await api.post(agents, { revision: (await json(await api.get(agents))).revision, name }), 201)).agent;
      const writer = await create('Synthetic sub-agent writer');
      const reader = await create('Synthetic sub-agent reader');
      const preview = await json(await api.post('/api/agent-plugins/preview', { source: { kind: 'folder', path: join(fixtures, 'synthetic-notes') } }));
      await json(await api.post('/api/agent-plugins/install', { token: preview.token, enableFor: [writer.id] }));
      const serverId = (await json(await api.get('/api/agent-plugins/synthetic-notes'))).components
        .find(({ kind, name }: Json) => kind === 'mcp' && name === 'echo').derivedId as string;
      const connected = () => until(async () => {
        const server = (await json(await api.get('/api/settings/mcp/custom'))).servers.find(({ id }: Json) => id === serverId);
        return server?.enabled && server.status === 'connected' ? true : undefined;
      }, 120_000);
      await connected();
      const setPlugins = async (agent: Json, plugins: string[]) => {
        const current = (await json(await api.get(`${agents}/${agent.id}`))).agent;
        return json(await api.post(`${agents}/${agent.id}`, { action: 'edit', revision: current.revision, plugins }));
      };
      const sessions = (agent: Json) => `${agents}/${agent.id}/workspaces/${agent.workspaces.find(({ isDefault }: Json) => isDefault).id}/sessions`;
      const session = async (agent: Json) => {
        const { id } = await json(await api.post(sessions(agent), {}), 201);
        await waitForFixtureBroker(runtime.client, join(runtime.root, 'agents', agent.id, 'model-work', id));
        return `${sessions(agent)}/${id}`;
      };
      const send = async (route: string, text: string) => {
        const id = randomUUID();
        await json(await api.post(route + '/turns', { id, text, attachments: [], workbook: false }), 202);
        return id;
      };
      const settled = (route: string, id: string) => until(async () => {
        const run = (await json(await api.get(route + '/state'))).runs.find((item: Json) => item.id === id);
        return run && finalStates.includes(run.state) ? run : undefined;
      }, 120_000);
      const card = async (route: string, parentRunId: string) => (await json(await api.get(route + '/state'))).delegations
        .find((item: Json) => item.subagent && item.parentRunId === parentRunId) as Json | undefined;
      const turn = async (route: string, text: string, expected: string) => {
        const events = new AbortController();
        try {
          const response = await api.get(route + '/events', events.signal);
          assert.equal(response.status, 200);
          const id = await send(route, text);
          const deadline = AbortSignal.any([events.signal, AbortSignal.timeout(120_000)]);
          for await (const frame of sse(response.body!, deadline)) {
            if (JSON.parse(frame).kind !== 'refresh') continue;
            const current = await json(await api.get(route + '/state', deadline));
            const run = current.runs.at(-1);
            if (run?.id !== id || !finalStates.includes(run.state)) continue;
            assert.equal(run.state, 'verified', JSON.stringify(run));
            assert.ok(current.messages.some(({ text: reply }: Json) => reply?.includes(expected)), JSON.stringify(current.messages));
            return { id, state: current };
          }
          assert.fail('Session events ended before the turn finished');
        } finally { events.abort(); }
      };
      /** The tool result the parent model got, as OEP returned it. */
      const toolResult = (key: string) => {
        let value: unknown = JSON.parse(results.get(key) ?? 'null');
        for (let depth = 0; depth < 3; depth++) {
          if (Array.isArray(value)) value = value.map(part => (part as Json)?.text ?? '').join('');
          if (typeof value !== 'string') break;
          try { value = JSON.parse(value); } catch { break; }
        }
        // A failed tool result reaches the model as OpenCode's tool error, with OEP's result as its message.
        const failed = (value as Json)?.error;
        if (typeof failed?.message === 'string') value = JSON.parse(failed.message);
        assert.ok(value && typeof value === 'object', String(results.get(key)));
        return value as Json;
      };

      // 1. The parent calls the tool; the sub-agent's reply returns as the tool result and its card shows under the turn.
      const writing = await session(writer);
      const first = await turn(writing, 'SUBAGENT-RUN: ask the reviewer', 'Parent finished run');
      assert.ok(seen.has('subagent'), results.get('run'));
      const returned = toolResult('run');
      assert.equal(returned.status, 'succeeded', JSON.stringify(returned));
      assert.equal(returned.agent, reviewer);
      assert.match(returned.reply, /SUBAGENT-REPLY: The note is clear\./);
      const done = first.state.delegations.find((item: Json) => item.subagent && item.parentRunId === first.id);
      assert.ok(done, JSON.stringify(first.state.delegations));
      assert.deepEqual(done.subagent, { kind: 'plugin-agent', plugin: 'synthetic-notes', agent: 'reviewer' });
      assert.equal(done.specialistName, reviewer);
      assert.equal(done.status, 'succeeded');
      assert.match(done.summary, /SUBAGENT-REPLY/);
      const detail = await json(await api.get('/api/delegations/' + done.delegationId));
      assert.equal(detail.receipt.status, 'succeeded');
      assert.match(detail.run.task, /SUBAGENT-TASK-RUN/);
      assert.match(detail.task, /SUBAGENT-TASK-RUN/);
      assert.match(detail.result.summary, /SUBAGENT-REPLY/);
      assert.ok(detail.run.messages.some(({ text }: Json) => text?.includes('SUBAGENT-REPLY')), JSON.stringify(detail.run.messages));
      // The sub-agent's conversation is hidden: the agent's sidebar lists only the owner's own conversation.
      assert.equal((await json(await api.get(sessions(writer)))).length, 1);

      // 2. Stop on the card ends the sub-agent; the parent gets the reason and finishes its turn.
      const carded = await send(writing, 'SUBAGENT-CARD: ask the reviewer, then stop it');
      await holds.card.reached.promise;
      const running = await until(async () => {
        const item = await card(writing, carded);
        return item?.status === 'running' ? item : undefined;
      }, 30_000);
      const cancelled = await json(await api.post(`/api/delegations/${running.delegationId}/cancel`, {}));
      assert.equal(cancelled.receipt.status, 'cancelled');
      assert.match(cancelled.task, /SUBAGENT-TASK-CARD/);
      await holds.card.ended.promise;
      assert.equal((await settled(writing, carded)).state, 'verified');
      const stoppedCard = await card(writing, carded);
      assert.equal(stoppedCard?.status, 'cancelled');
      assert.equal(stoppedCard?.reasonCode, 'subagent-cancelled');
      const reported = toolResult('card');
      assert.equal(reported.error, 'subagent-cancelled');
      assert.equal(reported.reason.en, 'The sub-agent was stopped.');
      assert.equal(reported.reason['zh-TW'], '子智能體已停止。');

      // 3. The owner's Stop of the parent turn ends its sub-agent too.
      const parented = await send(writing, 'SUBAGENT-PARENT: ask the reviewer, then stop the turn');
      await holds.parent.reached.promise;
      await until(async () => (await card(writing, parented))?.status === 'running' || undefined, 30_000);
      await json(await api.post(writing + '/cancel-turn', { id: parented }));
      await holds.parent.ended.promise;
      assert.equal((await settled(writing, parented)).state, 'cancelled');
      const parentStopped = await until(async () => {
        const item = await card(writing, parented);
        return item && item.status !== 'running' ? item : undefined;
      }, 30_000);
      assert.equal(parentStopped.status, 'cancelled');
      assert.equal(parentStopped.reasonCode, 'subagent-cancelled');

      // 4. The agent without the plugin has no such tool, and naming it runs nothing.
      const reading = await session(reader);
      await turn(reading, 'ABSENT-TOOL: list your tools', 'No plugin agents here');
      assert.ok(seen.has('absent'));
      await turn(reading, 'FORGED-TOOL: run the reviewer anyway', refusedToolNote);
      assert.equal((await json(await api.get(reading + '/state'))).delegations.length, 0);

      // 5. Turning the plugin off mid-run stops the sub-agent; the card says why.
      const disabled = await send(writing, 'SUBAGENT-DISABLE: ask the reviewer, then lose the plugin');
      await holds.disable.reached.promise;
      await until(async () => (await card(writing, disabled))?.status === 'running' || undefined, 30_000);
      await setPlugins(writer, []);
      await holds.disable.ended.promise;
      await settled(writing, disabled);
      const lost = await until(async () => {
        const item = await card(writing, disabled);
        return item && item.status !== 'running' ? item : undefined;
      }, 30_000);
      assert.equal(lost.status, 'failed');
      assert.equal(lost.reasonCode, 'agent-plugin-agent-changed');
      // And the next turn has no plugin-agent tool.
      await turn(writing, 'ABSENT-TOOL: the plugin is off', 'No plugin agents here');
      await setPlugins(writer, ['synthetic-notes']);
      await connected();
      assert.equal((await json(await api.get(sessions(writer)))).length, 1, 'Sub-agents never add sidebar conversations');

      // 6. The writer's default turns to an external helper (Claude Code) while this conversation is switched to Gateway:
      // the sub-agent runs on the conversation's Gateway model with its narrowed tools (checked by the synthetic model),
      // not on the helper, which would ignore them.
      {
        using db = new DatabaseSync(join(root, 'web.sqlite'));
        db.prepare(`INSERT INTO agent_model_sources (agent_id, source) VALUES (?, 'claude_code')
          ON CONFLICT(agent_id) DO UPDATE SET source = excluded.source`).run(writer.id);
      }
      assert.equal((await json(await api.get(`${agents}/${writer.id}`))).agent.modelSource, 'claude_code');
      const helperDefault = await session(writer);
      await json(await api.post(helperDefault + '/model', { selection: { provider: 'gateway', model: alias } }));
      const helped = await turn(helperDefault, 'SUBAGENT-HELPER: ask the reviewer', 'Parent finished helper');
      assert.ok(seen.has('helper-subagent'), results.get('helper'));
      assert.equal(toolResult('helper').status, 'succeeded', JSON.stringify(toolResult('helper')));
      const helperCard = helped.state.delegations.find((item: Json) => item.subagent && item.parentRunId === helped.id);
      assert.equal(helperCard?.status, 'succeeded', JSON.stringify(helped.state.delegations));
      const helperDetail = await json(await api.get('/api/delegations/' + helperCard.delegationId));
      assert.equal(helperDetail.run.model, alias, 'The child turn ran on the Gateway model');

      // 7. A sub-agent OEP finds running at start (the service stopped mid-call) is closed as cancelled, with its child turn.
      await app.close();
      {
        using db = new DatabaseSync(join(root, 'web.sqlite'));
        db.prepare(`UPDATE subagent_runs SET status = 'running', reason_code = NULL, result = NULL, finished_at = NULL WHERE id = ?`)
          .run(helperCard.delegationId);
        const child = db.prepare('SELECT child_run_id AS id FROM subagent_runs WHERE id = ?').get(helperCard.delegationId) as { id: string };
        const record = JSON.parse(String((db.prepare('SELECT record FROM runs WHERE id = ?').get(child.id) as Json).record)) as Json;
        delete record.finishedAt;
        db.prepare(`UPDATE runs SET state = 'running', record = ? WHERE id = ?`).run(JSON.stringify({ ...record, state: 'running' }), child.id);
      }
      app = await start();
      const restarted = await webAPI(app.pairURL());
      const closed = await json(await restarted.get('/api/delegations/' + helperCard.delegationId));
      assert.equal(closed.receipt.status, 'cancelled');
      assert.equal(closed.result.reasonCode, 'subagent-service-restarted');
      {
        using db = new DatabaseSync(join(root, 'web.sqlite'), { readOnly: true });
        const child = db.prepare('SELECT child_run_id AS id FROM subagent_runs WHERE id = ?').get(helperCard.delegationId) as { id: string };
        const row = db.prepare('SELECT state, record FROM runs WHERE id = ?').get(child.id) as { state: string; record: string };
        assert.equal(row.state, 'cancelled', 'The child turn is closed with its sub-agent');
        assert.match(row.record, /subagent-service-restarted/);
      }
    } finally { await app.close(); }
  } finally { await runtime.stop(); }
});
