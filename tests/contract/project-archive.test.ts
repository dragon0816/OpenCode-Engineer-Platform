import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { defaultTurnConcurrency, ModelSeat } from '../../apps/adapter/src/opencode/model-seat.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { until } from '../../scripts/phase0/probe-http.ts';
import { guardedFixtureDirectory } from '../project-test-directory.ts';

// Owner report (OEP 1.0.38 to 1.0.40): projects could not be removed. The owner then chose archiving, which deletes
// nothing (DECISIONS 2026-12-02 Project archive). Assistant deletion keeps the robustness fixes.
test('archiving a project stops its work and keeps every record; deleting an assistant no longer waits on its folder', {
  skip: process.platform !== 'win32',
}, async (t) => {
  mkdirSync('.phase0/tmp', { recursive: true });
  const root = mkdtempSync(join(process.cwd(), '.phase0/tmp', 'project-archive-'));
  const fixtures = guardedFixtureDirectory('oep-project-archive-');
  t.after(() => rm(fixtures, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 }));
  const runtime = {
    root, version: '2.3.2', alias: 'synthetic-archive', gatewayCursor: () => 0, gatewaySince: () => [],
    aliases: ['synthetic-archive'], builtInAliases: ['synthetic-archive'], credentialsConfigured: true,
    aliasHealth: () => [{ alias: 'synthetic-archive', healthy: true }], checkAliases: async () => true,
    setTurnBoundary: () => undefined, redact: (value: string) => value,
    endpoint: { request: async () => new Response(null, { status: 503 }) },
    modelSeat: new ModelSeat(defaultTurnConcurrency),
    client: {
      session: { create: async (input: object) => ({ ...input, id: randomUUID() }) },
      message: { list: async () => ({ data: [] }) },
    },
  } as unknown as Runtime;
  const secrets = new Map<string, string>();
  const projectSecretStore = { read: (target: string) => secrets.get(target), write: (target: string, value: string) => { secrets.set(target, value); },
    remove: (target: string) => { secrets.delete(target); }, list: (prefix: string) => [...secrets.keys()].filter(target => target.startsWith(prefix)) };
  const server = await startAdapter(root, runtime, () => {}, false, undefined, undefined, undefined, undefined, undefined, { projectSecretStore });
  const db = new DatabaseSync(join(root, 'web.sqlite'));
  try {
    const url = new URL(server.pairURL());
    const { origin } = url;
    const paired = await fetch(origin + '/api/pair', { method: 'POST', headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ ticket: new URLSearchParams(url.hash.slice(1)).get('pair') }) });
    const headers = { cookie: paired.headers.get('set-cookie')!.split(';')[0], origin, 'x-oep-csrf': (await paired.json()).csrf,
      'content-type': 'application/json' };
    const post = (path: string, data: object) => fetch(origin + path, { method: 'POST', headers, body: JSON.stringify(data) });
    const read = async (path: string) => (await fetch(origin + path, { headers })).json();
    const code = async (response: Response, status: number, expected: string) => {
      const body = await response.json();
      assert.equal(response.status, status, JSON.stringify(body));
      assert.equal(body.errorDetail.code, expected);
    };
    async function project(name: string, folder: string) {
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, 'source.py'), 'print("synthetic ' + name + '")\n');
      const { revision } = await read('/api/agents');
      const response = await post('/api/agents', { revision, name, projectFolder: { path: folder, confirm: true } });
      const body = await response.json();
      assert.equal(response.status, 201, JSON.stringify(body));
      return body.agent as { id: string; revision: number };
    }
    const agent = async (id: string) => (await read('/api/agents/' + id)).agent;
    const identity = (id: string) => String(db.prepare('SELECT identity FROM assistant_project_folders WHERE agent_id=?').get(id)?.identity);
    const change = (id: string, state: string) => {
      const row = randomUUID();
      db.prepare(`INSERT INTO assistant_project_changes (id,agent_id,binding_revision,binding_identity,source,origin,state,files,created_at)
        VALUES (?,?,1,?,'helper','local',?,'[]',?)`).run(row, id, identity(id), state, Date.now());
      return row;
    };
    const grants = () => Number(db.prepare('SELECT COUNT(*) AS count FROM assistant_project_grants').get()?.count);
    // Every record OEP keeps about a project, apart from the run states that stopping changes.
    const records = (id: string) => ({
      binding: db.prepare('SELECT * FROM assistant_project_folders WHERE agent_id=?').all(id),
      location: db.prepare('SELECT * FROM assistant_project_locations WHERE agent_id=?').all(id),
      grants: db.prepare('SELECT g.* FROM assistant_project_grants g JOIN assistant_project_folders f ON f.path_key=g.path_key WHERE f.agent_id=?').all(id),
      changes: db.prepare('SELECT * FROM assistant_project_changes WHERE agent_id=? ORDER BY id').all(id),
      sessions: db.prepare('SELECT session_id FROM session_ownership WHERE agent_id=? ORDER BY session_id').all(id),
      turns: db.prepare('SELECT t.* FROM web_turns t JOIN session_ownership o ON o.session_id=t.session_id WHERE o.agent_id=? ORDER BY t.run_id').all(id),
      workspaces: db.prepare('SELECT * FROM agent_workspaces WHERE agent_id=?').all(id),
      schedules: db.prepare('SELECT * FROM scheduled_agent_tasks ORDER BY id').all(),
    });

    await t.test('archive hides a busy project, stops its work and deletes nothing; unarchive restores it', async () => {
      const folder = join(fixtures, 'busy project');
      const entry = await project('Synthetic busy project', folder);
      const scope = `/api/agents/${entry.id}/workspaces/${entry.id}/sessions`;
      const session = await (await post(scope, {})).json();
      const helperSession = await (await post(scope, {})).json();
      runtime.modelSeat.setCapacity(1);
      const blocker = Promise.withResolvers<void>();
      void runtime.modelSeat.run(() => blocker.promise);
      t.after(() => blocker.resolve());
      const send = async (text: string, route?: 'queue' | 'fork') => {
        const response = await post(`${scope}/${session.id}/turns`, { id: randomUUID(), text, attachments: [], workbook: false, route });
        assert.equal(response.status, 202, await response.clone().text());
        return response.json();
      };
      const { id: accepted } = await send('Synthetic project turn');
      const { routed: queue } = await send('Synthetic queued reply', 'queue');
      assert.equal(queue.state, 'pending');
      const { routed: fork } = await send('Synthetic separate task', 'fork');
      assert.equal(fork.state, 'forked');
      assert.notEqual(fork.forkSession, session.id);
      const forked = db.prepare('SELECT run_id AS run FROM web_routed_messages WHERE id=?').get(fork.id)?.run as string;
      assert.equal(db.prepare('SELECT state FROM runs WHERE id=?').get(forked)?.state, 'accepted');
      // A helper turn whose stop stayed unverified still holds its lease.
      const helper = randomUUID();
      const record = (id: string, state: string, extra = {}) => JSON.stringify({ id, state, createdAt: Date.now(), workspace: '',
        mode: 'web-chat', retries: 0, errors: [], ...extra });
      db.prepare('INSERT INTO runs VALUES (?,?,?)').run(helper, 'indeterminate', record(helper, 'indeterminate',
        { external: { provider: 'codex_cli', issue: { code: 'external-stop-unverified' } } }));
      db.prepare('INSERT INTO web_turns VALUES (?,?,?)').run(helperSession.id, helper, 'synthetic');
      const work = randomUUID();
      db.prepare(`INSERT INTO agent_work_items (id,agent_id,source,source_key,effect_class,state,enqueued_at,ready_at,lease_id,lease_until,
        run_store,run_id,payload) VALUES (?,?,'direct',?,'write','indeterminate',?,?,?,?,'web',?,?)`).run(work, entry.id, 'synthetic-' + work,
        Date.now(), Date.now(), randomUUID(), Date.now() + 600_000, helper, JSON.stringify({ kind: 'web-turn' }));
      change(entry.id, 'pending');
      db.prepare('INSERT INTO scheduled_agent_tasks VALUES (?,?,?,?,?,?,?)').run('synthetic-project-schedule', 'Synthetic project check',
        JSON.stringify({ type: 'agent', assistantId: entry.id, instruction: 'Check the synthetic project.',
          recurrence: { kind: 'interval', hours: 24, zone: 'UTC' } }), 'active', Date.now() + 3_600_000, Date.now() + 3_600_000, 1);
      const terminal = await post(`/api/agents/${entry.id}/terminal/open`, { shell: 'powershell', cols: 80, rows: 24 });
      assert.equal(terminal.status, 201);
      const kept = records(entry.id);
      const view = (await agent(entry.id)).projectFolder;
      assert.equal((await agent(entry.id)).status, 'busy');

      const archived = await post('/api/agents/' + entry.id, { action: 'archive', revision: entry.revision });
      assert.equal(archived.status, 200, await archived.clone().text());
      const body = await archived.json();
      assert.equal(body.agent.state, 'archived');
      assert.deepEqual(body.agent.projectFolder, view, 'the project keeps its folder binding');
      const states = db.prepare('SELECT state FROM runs WHERE id IN (?,?,?)').all(accepted, helper, forked);
      assert.equal(states.length, 3);
      assert.ok(states.every(({ state }) => state === 'cancelled'), JSON.stringify(states));
      assert.deepEqual({ ...db.prepare('SELECT state,error,run_id AS run FROM web_routed_messages WHERE id=?').get(queue.id) },
        { state: 'failed', error: 'agent-inactive', run: null });
      for (let seat = 0; seat < runtime.modelSeat.size; seat++) runtime.modelSeat.release(`fixture-${seat}`);
      assert.deepEqual({ ...db.prepare('SELECT state,lease_id AS lease FROM agent_work_items WHERE id=?').get(work) },
        { state: 'cancelled', lease: null });
      assert.equal((await post(`/api/agents/${entry.id}/terminal/list`, {})).status, 404);
      assert.equal((await post(`/api/agents/${entry.id}/project-files`, { action: 'list', path: '', hideNoise: true,
        revision: view.revision })).status, 404);
      assert.deepEqual(records(entry.id), kept, 'archiving deletes no OEP record');
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.equal(grants(), 1, 'the folder access is kept for unarchiving');
      assert.equal(readFileSync(join(folder, 'source.py'), 'utf8'), 'print("synthetic Synthetic busy project")\n');
      assert.equal((await fetch(origin + `${scope}/${session.id}/state`, { headers })).status, 200);

      const restored = await post('/api/agents/' + entry.id, { action: 'restore', revision: body.agent.revision });
      assert.equal(restored.status, 200, await restored.clone().text());
      const back = (await restored.json()).agent;
      assert.equal(back.state, 'active');
      assert.deepEqual(back.projectFolder, view);
      assert.deepEqual(records(entry.id), kept);
      const reopened = await post(`/api/agents/${entry.id}/terminal/open`, { shell: 'powershell', cols: 80, rows: 24 });
      assert.equal(reopened.status, 201);
      await post(`/api/agents/${entry.id}/terminal/${(await reopened.json()).id}/close`, {});
      assert.equal((await post(scope, {})).status, 201);
      db.prepare("DELETE FROM scheduled_agent_tasks WHERE id='synthetic-project-schedule'").run();
    });

    await t.test('deleting an assistant whose project folder is gone no longer fails', async () => {
      const folder = join(fixtures, 'gone project');
      const entry = await project('Synthetic gone project', folder);
      const before = grants();
      rmSync(folder, { recursive: true, force: true });
      const deleted = await post('/api/agents/' + entry.id, { action: 'delete', revision: entry.revision });
      assert.equal(deleted.status, 200, await deleted.clone().text());
      assert.equal((await deleted.json()).agent.projectFolder, null);
      await until(async () => grants() === before - 1 || undefined);
    });

    await t.test('a change being applied gives a clear reason and keeps the assistant', async () => {
      const folder = join(fixtures, 'applying project');
      const entry = await project('Synthetic applying project', folder);
      const applying = change(entry.id, 'applying');
      await code(await post('/api/agents/' + entry.id, { action: 'delete', revision: entry.revision }), 409, 'project-change-busy');
      assert.equal((await agent(entry.id)).state, 'active');
      await code(await post('/api/agents/' + entry.id, { action: 'archive', revision: entry.revision, removeClonedFolder: true }),
        400, 'agent-settings-invalid');
      db.prepare("UPDATE assistant_project_changes SET state='interrupted' WHERE id=?").run(applying);
      assert.equal((await post('/api/agents/' + entry.id, { action: 'delete', revision: entry.revision })).status, 200);
      assert.ok(existsSync(join(folder, 'source.py')));
    });
  } finally {
    db.close();
    await server.close();
  }
});
