import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import { TelegramApi } from '../../apps/adapter/src/telegram/poller.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';

test('paired agent management validates revisions and grants and keeps session owners separate', async () => {
  const parent = process.env.OEP_DATA_DIR ?? join(process.cwd(), '.phase0');
  mkdirSync(parent, { recursive: true });
  const root = mkdtempSync(join(parent, 'agent-api-'));
  const remote = '1'.repeat(32);
  const paused = '2'.repeat(32);
  const runtime = {
    root, version: '2.3.2', alias: 'synthetic-main', aliases: ['synthetic-main', 'synthetic-specialist'],
    builtInAliases: ['synthetic-main', 'synthetic-specialist'],
    endpoint: { request: async () => new Response(null, { status: 503 }) }, redact: (value: string) => value,
    client: {
      session: { create: async (input: object) => ({ ...input, id: randomUUID() }) },
      message: { list: async () => ({ data: [] }) },
    },
  } as unknown as Runtime;
  const reference = 'OEP_TELEGRAM_SAMPLE_BOT_TOKEN';
  const verifying = Promise.withResolvers<void>();
  const verified = Promise.withResolvers<void>();
  class SyntheticTelegram extends TelegramApi {
    override async call<T>(method: string): Promise<T> {
      if (method === 'getMe') {
        verifying.resolve();
        await verified.promise;
        return { id: 83, is_bot: true, username: 'SampleDataBot' } as T;
      }
      if (method === 'getUpdates') return [] as T;
      throw new Error('Unexpected synthetic Telegram request');
    }
  }
  const server = await startAdapter(root, runtime, () => {}, true, undefined, {
    readCredentials: (names) => Object.fromEntries(names.map((name) => [name, name === reference ? '83:' + randomUUID() :
      name === 'OEP_TELEGRAM_ALLOWED_USER_ID' ? '17' : undefined])),
    createApi: (value) => new SyntheticTelegram(value),
  });
  const store = new WebStore(join(root, 'web.sqlite'));
  try {
    for (const id of [remote, paused]) store.saveCustomMcp({ id, enabled: true, name: 'Synthetic external tool', transport: 'remote',
      url: 'https://example.invalid/mcp', localService: id === paused, timeouts: { startup: 1000, catalog: 1000, execution: 1000 },
      appliesToProjects: ['default'], dataScope: '', environment: [], deniedTools: [] });
    const launch = new URL(server.pairURL());
    const { origin } = launch;
    const json = { origin, 'content-type': 'application/json' };
    const pair = await fetch(origin + '/api/pair', { method: 'POST', headers: json,
      body: JSON.stringify({ ticket: new URLSearchParams(launch.hash.slice(1)).get('pair') }) });
    const cookie = pair.headers.get('set-cookie')!.split(';')[0];
    const { csrf } = await pair.json();
    const headers = { ...json, cookie, 'x-oep-csrf': csrf };
    const read = (path: string, auth = headers) => fetch(origin + path, { headers: auth });
    const write = (path: string, data: object, auth = headers) => fetch(origin + path, {
      method: 'POST', headers: auth, body: JSON.stringify(data),
    });
    const expect = async (response: Response, status: number, code: string) => {
      assert.equal(response.status, status);
      assert.equal((await response.json()).errorDetail.code, code);
    };
    const main = '/api/agents/main';
    const mainSessions = main + '/workspaces/legacy-default/sessions';
    for (const path of ['/api/agents', main, mainSessions]) {
      await expect(await read(path, { ...headers, cookie: '' }), 401, 'launch-required');
      await expect(await read(path, { ...headers, 'x-oep-csrf': '' }), 403, 'pairing-expired');
      await expect(await write(path, {}, { ...headers, 'x-oep-csrf': '' }), 403, 'pairing-expired');
    }
    await expect(await read(main, { ...headers, origin: 'https://example.invalid' }), 403, 'unexpected-origin');
    const list = await (await read('/api/agents')).json();
    assert.deepEqual(list.agents.map(({ id }: { id: string }) => id), ['main', 'bi']);
    // Agent kinds (migration 049): Main orchestrates, BI is a bot; the page splits its lists by this field.
    assert.deepEqual(list.agents.map(({ kind }: { kind: string }) => kind), ['main', 'bot']);
    assert.deepEqual(list.projectsWithoutOrchestrator, []);
    // Excel output is always available, so the settings no longer carry a workbook toggle.
    assert.ok(list.agents.every((agent: object) => !Object.hasOwn(agent, 'workbookWrite')));
    assert.ok(list.hosts.some(({ id, kind, orchestratorHere }: { id: string; kind: string; orchestratorHere: boolean }) =>
      id === 'local' && kind === 'local' && orchestratorHere));
    assert.equal(list.tools.find(({ id }: { id: string }) => id === paused).paused, true);
    for (const agent of list.agents) await expect(await write('/api/agents/' + agent.id, { action: 'archive', revision: agent.revision }),
      409, 'agent-builtin');
    for (const agent of list.agents) await expect(await write('/api/agents/' + agent.id, { action: 'delete', revision: agent.revision }),
      409, 'agent-builtin');
    const mainRevision = list.agents[0].revision;
    const skills = list.skills.map(({ id }: { id: string }) => id);
    const library = store.capabilityLibrary();
    const workflow = 'synthetic/assistant-settings@1.0.0';
    library.importWorkflows([{ metadata: { identity: workflow }, description: 'Synthetic workflow',
      steps: [{ capability: 'oep/value@1.0.0', inputs: { value: { source: 'fixed', value: 'sample' } } }] }]);
    const flow = library.workflow(workflow)!;
    const workflows = store.workflowStore();
    workflows.start('settings-preview', flow, 'preview', 'main', 'owner');
    workflows.finish('settings-preview', 'succeeded');
    workflows.approve(flow, 'settings-preview');
    const updated = await write(main, { action: 'edit', revision: mainRevision, name: 'Main test profile',
      introduction: 'Synthetic introduction', instructions: 'Use synthetic data', defaultModel: 'synthetic-specialist',
      replyLocale: 'en', modelSource: 'gateway', skills, workflows: [workflow], messageTrigger: false, delegationEnabled: false,
      mcpGrants: [remote], knowledgeReads: [], avatar: null });
    assert.equal(updated.status, 200);
    const changed = (await updated.json()).agent;
    assert.equal(changed.role, 'orchestrator');
    assert.equal(changed.revision, mainRevision + 1);
    assert.deepEqual(changed.skills, skills);
    assert.deepEqual(changed.workflows, [workflow]);
    assert.deepEqual(changed.mcpGrants, [remote]);
    assert.equal(changed.instructions, 'Use synthetic data');
    assert.equal(changed.introduction, 'Synthetic introduction');
    assert.equal(changed.defaultModel, 'synthetic-specialist');
    assert.equal(changed.replyLocale, 'en');
    assert.equal(changed.modelSource, 'gateway');
    assert.equal(changed.messageTrigger, false);
    assert.equal(changed.delegationEnabled, false);
    assert.equal(store.delegations.activeOrchestrator(), false);
    using audit = new DatabaseSync(join(root, 'web.sqlite'));
    assert.match(String(audit.prepare("SELECT section FROM web_settings_audit WHERE section LIKE 'assistant-edited:%' ORDER BY id DESC").get()?.section),
      /^assistant-edited:main:.*delegationEnabled.*messageTrigger.*workflows$/);
    await expect(await write(main, { action: 'edit', revision: mainRevision + 1, role: 'specialist' }), 400, 'agent-settings-invalid');
    await expect(await write(main, { action: 'edit', revision: mainRevision, name: 'Stale profile' }), 409, 'agent-revision-conflict');
    assert.equal((await (await read('/api/settings')).json()).name, 'Main test profile');
    const draft = { name: 'Synthetic specialist', revision: list.revision };
    await expect(await write('/api/agents', draft), 409, 'agent-revision-conflict');
    draft.revision = (await (await read('/api/agents')).json()).revision;
    await expect(await write('/api/agents', { ...draft, knowledgeReads: ['unpublished'] }), 400, 'agent-knowledge-invalid');
    await expect(await write('/api/agents', { ...draft, mcpGrants: [paused] }), 400, 'agent-mcp-invalid');
    await expect(await write('/api/agents', { ...draft, defaultModel: 'unselected' }), 400, 'unapproved-model');
    await expect(await write('/api/agents', { ...draft, channel: { accountId: 'telegram-main', bindingRevision: 1 } }),
      409, 'channel-binding-stale');
    const staleWizard = write('/api/agents', { ...draft, channel: { credentialRef: reference } });
    await verifying.promise;
    assert.equal((await write(main, { action: 'edit', revision: mainRevision + 1, replyLocale: 'en' })).status, 200);
    verified.resolve();
    await expect(await staleWizard, 409, 'agent-revision-conflict');
    assert.equal((await (await read('/api/settings/channels')).json()).accounts.length, 2);
    assert.deepEqual(readdirSync(join(root, 'agents')), ['bi']);
    draft.revision = (await (await read('/api/agents')).json()).revision;
    const response = await write('/api/agents', { ...draft, defaultModel: 'synthetic-specialist', replyLocale: 'en',
      mcpGrants: [remote], channel: { credentialRef: reference } });
    assert.equal(response.status, 201);
    const { agent } = await response.json();
    const scope = `/api/agents/${agent.id}/workspaces/${agent.workspaces[0].id}/sessions`;
    assert.ok(existsSync(join(root, 'agents', agent.id, 'sessions')));
    assert.deepEqual(agent.mcpGrants, [remote]);
    assert.equal(agent.channels[0].botName, '@SampleDataBot');
    assert.equal(agent.replyLocale, 'en');
    assert.equal(Object.hasOwn(agent, 'workbookWrite'), false);
    const specialistEdit = { action: 'edit', revision: agent.revision, introduction: 'Updated specialist',
      messageTrigger: false, delegationEnabled: false, skills, workflows: [workflow] };
    await expect(await write('/api/agents/' + agent.id, { ...specialistEdit, workbookWrite: true }), 400, 'agent-settings-invalid');
    assert.equal((await write('/api/agents/' + agent.id, specialistEdit)).status, 200);
    assert.equal(store.workbookEnabled(agent.id), true);
    await expect(await write('/api/agents/' + agent.id, specialistEdit), 409, 'agent-revision-conflict');
    assert.equal(store.delegations.specialists().some(({ id }) => id === agent.id), false);
    agent.revision++;
    await expect(await read(`/api/agents/${agent.id}/workspaces/legacy-default/sessions`), 404, 'agent-workspace-not-found');
    const specialist = await (await write(scope, {})).json();
    assert.equal(specialist.alias, 'synthetic-specialist');
    const legacy = await (await write('/api/projects/default/sessions', { agent: 'workbook' })).json();
    assert.deepEqual((await (await read(scope)).json()).map(({ id }: { id: string }) => id), [specialist.id]);
    assert.deepEqual(await (await read(mainSessions)).json(), [legacy]);
    await expect(await read(`${scope}/${legacy.id}/state`), 404, 'session-route-not-found');
    await expect(await read(`/api/sessions/${specialist.id}/state`), 404, 'session-route-not-found');
    assert.equal((await read(`${scope}/${specialist.id}/state`)).status, 200);
    using fixture = new DatabaseSync(join(root, 'web.sqlite'));
    const archive = { action: 'archive', revision: agent.revision };
    await expect(await write('/api/agents/' + agent.id, archive), 409, 'agent-channel-bound');
    const bound = (await (await read('/api/settings/channels')).json()).accounts.find(({ agentId }: { agentId: string }) => agentId === agent.id);
    const telegramHistory = `/api/agents/${agent.id}/telegram-history`;
    await expect(await read(telegramHistory), 404, 'session-not-found');
    const telegramSession = randomUUID();
    const channelStore = new WebStore(join(root, 'telegram-chat.sqlite'));
    try {
      channelStore.createSession({ id: telegramSession, upstreamID: randomUUID(), agent: 'inspector', alias: 'synthetic-specialist', createdAt: Date.now() },
        { accountId: bound.accountId, bindingRevision: bound.bindingRevision, agentId: agent.id, workspaceID: agent.workspaces[0].id,
          conversationKey: 'chat:17:topic:0' });
    } finally { channelStore.close(); }
    assert.equal((await write('/api/settings/channels', { action: 'unbind', confirmed: true, accountId: bound.accountId,
      bindingRevision: bound.bindingRevision })).status, 200);
    const run = randomUUID();
    const record = { id: run, state: 'accepted', createdAt: Date.now(), workspace: '', mode: 'synthetic', retries: 0, errors: [] };
    fixture.prepare('INSERT INTO runs VALUES (?,?,?)').run(run, record.state, JSON.stringify(record));
    fixture.prepare('INSERT INTO web_turns VALUES (?,?,?)').run(specialist.id, run, 'synthetic');
    // Archiving and deleting stop the assistant's own turns (tests/contract/project-archive.test.ts), but a stale request
    // stops nothing.
    for (const action of ['archive', 'delete']) {
      await expect(await write('/api/agents/' + agent.id, { action, revision: agent.revision - 1 }), 409, 'agent-revision-conflict');
    }
    assert.equal(fixture.prepare('SELECT state FROM runs WHERE id=?').get(run)?.state, 'accepted');
    fixture.prepare('DELETE FROM web_turns WHERE run_id=?').run(run);
    fixture.prepare('DELETE FROM runs WHERE id=?').run(run);
    const removed = await write('/api/agents/' + agent.id, archive);
    assert.equal(removed.status, 200);
    assert.equal((await removed.json()).agent.state, 'archived');
    await expect(await write(scope, {}), 409, 'agent-inactive');
    assert.equal((await read(`${scope}/${specialist.id}/state`)).status, 200);
    await expect(await write(`${scope}/${specialist.id}/rename`, { title: 'Archived title' }), 409, 'agent-inactive');
    await expect(await read(telegramHistory, { ...headers, 'x-oep-csrf': '' }), 403, 'pairing-expired');
    assert.deepEqual((await (await read(telegramHistory)).json()).sessions.map(({ id }: { id: string }) => id), [telegramSession]);
    assert.deepEqual(await (await read(`${telegramHistory}/${telegramSession}`)).json(), { messages: [] });
    await expect(await read(`${telegramHistory}/${specialist.id}`), 404, 'session-not-found');
    await expect(await write(`${telegramHistory}/${telegramSession}`, {}), 404, 'session-not-found');
    await expect(await write('/api/agents/' + agent.id, { action: 'edit', revision: agent.revision + 1, name: 'Archived' }),
      409, 'agent-inactive');
    const restored = await write('/api/agents/' + agent.id, { action: 'restore', revision: agent.revision + 1 });
    assert.equal(restored.status, 200);
    const restoredAgent = (await restored.json()).agent;
    assert.equal(restoredAgent.state, 'active');
    await expect(await read(telegramHistory), 404, 'session-not-found');
    assert.equal((await write('/api/settings/channels', { action: 'bind', confirmed: true, accountId: bound.accountId,
      bindingRevision: bound.bindingRevision + 1, agentId: agent.id })).status, 200);
    const deleted = await write('/api/agents/' + agent.id, { action: 'delete', revision: restoredAgent.revision });
    assert.equal(deleted.status, 200);
    assert.equal((await deleted.json()).agent.state, 'archived');
    assert.deepEqual(fixture.prepare('SELECT state,binding_revision AS revision FROM channel_accounts WHERE id=?').get(bound.accountId),
      Object.assign(Object.create(null), { state: 'disabled', revision: bound.bindingRevision + 3 }));
  } finally {
    verified.resolve();
    store.close();
    await server.close();
  }
});
