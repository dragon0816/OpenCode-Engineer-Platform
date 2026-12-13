import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import { dataDirectory } from '../e2e/test-data.ts';

// Agent kinds, phase 1 of PROPOSAL_PROJECT_ORCHESTRATORS (§2 rule 3 and the §3 migration table). Synthetic folders only.

type Binding = [agent: string, folder: string, access: 'write' | 'read'];

function fixture(t: { after: (fn: () => void) => void }, agents: string[], bindings: Binding[]) {
  const root = dataDirectory();
  const file = join(root, 'web.sqlite');
  const store = new WebStore(file);
  t.after(() => store.close());
  for (const id of agents) store.createAgent(store.agentCreation(id, { name: id }, () => {}));
  const db = new DatabaseSync(file);
  t.after(() => db.close());
  const insert = db.prepare("INSERT INTO assistant_project_folders VALUES (?, ?, ?, ?, 'unclassified', 'review', ?, 1, NULL, NULL)");
  for (const [agent, folder, access] of bindings) insert.run(agent, join(root, folder), folder, '1:2:' + folder, access);
  const kinds = () => Object.fromEntries(store.agents().map(({ id, kind }) => [id, kind]));
  return { root, store, db, kinds };
}

test('the assistant holding a folder write binding is its project orchestrator; read-only holders beside it are bots', (t) => {
  const { store, kinds } = fixture(t, ['synthetic-writer', 'synthetic-reader', 'synthetic-bot'],
    [['synthetic-writer', 'alpha', 'write'], ['synthetic-reader', 'alpha', 'read']]);
  assert.deepEqual(kinds(), { main: 'main', bi: 'bot', 'synthetic-writer': 'project', 'synthetic-reader': 'bot', 'synthetic-bot': 'bot' });
  assert.equal(store.agentKind('synthetic-writer'), 'project');
  assert.equal(store.agentKind('synthetic-reader'), 'bot');
  assert.equal(store.agentKind('main'), 'main');
  assert.equal(store.agentKind('missing'), undefined);
  assert.deepEqual(store.projectsWithoutOrchestrator(), []);
});

test('several read-only holders of a folder without a writer are bots, and the folder has no orchestrator', (t) => {
  const { root, store, kinds } = fixture(t, ['synthetic-pair-a', 'synthetic-pair-b', 'synthetic-lone-reader'],
    [['synthetic-pair-a', 'beta', 'read'], ['synthetic-pair-b', 'beta', 'read'], ['synthetic-lone-reader', 'gamma', 'read']]);
  const result = kinds();
  assert.deepEqual([result['synthetic-pair-a'], result['synthetic-pair-b']], ['bot', 'bot']);
  // The only binding of a folder without a writer makes a read-only project orchestrator.
  assert.equal(result['synthetic-lone-reader'], 'project');
  assert.deepEqual(store.projectsWithoutOrchestrator(), [{ path: join(root, 'beta'), assistants: ['synthetic-pair-a', 'synthetic-pair-b'] }]);
});

test('Main keeps its kind with a binding, and its binding counts as one of the folder', (t) => {
  const { store, kinds } = fixture(t, ['synthetic-beside-main', 'synthetic-reads-main-folder'],
    [['main', 'delta', 'write'], ['synthetic-reads-main-folder', 'delta', 'read'], ['synthetic-beside-main', 'epsilon', 'write']]);
  const result = kinds();
  assert.equal(result.main, 'main');
  assert.equal(result['synthetic-reads-main-folder'], 'bot');
  assert.equal(result['synthetic-beside-main'], 'project');
  // Main's project is not reported as missing an orchestrator; Main's own handover comes with the project settings phase.
  assert.deepEqual(store.projectsWithoutOrchestrator(), []);
});

test('a recorded kind wins over the binding, both ways', (t) => {
  const { store, db, kinds } = fixture(t, ['synthetic-writer', 'synthetic-unbound', 'synthetic-pair-a', 'synthetic-pair-b'],
    [['synthetic-writer', 'alpha', 'write'], ['synthetic-pair-a', 'beta', 'read'], ['synthetic-pair-b', 'beta', 'read']]);
  db.exec(`INSERT INTO agent_kind_choices VALUES ('synthetic-writer', 'bot', 1), ('synthetic-unbound', 'project', 1),
    ('synthetic-pair-b', 'project', 1)`);
  const result = kinds();
  assert.equal(result['synthetic-writer'], 'bot');
  assert.equal(result['synthetic-unbound'], 'project');
  assert.equal(result['synthetic-pair-a'], 'bot');
  assert.equal(result['synthetic-pair-b'], 'project');
  // A recorded project orchestrator settles the folder; the writer recorded as a bot leaves alpha without one.
  assert.deepEqual(store.projectsWithoutOrchestrator().map(({ assistants }) => assistants), [['synthetic-writer']]);
  // Built-in rows never take a recorded kind.
  db.exec("INSERT INTO agent_kind_choices VALUES ('main', 'bot', 1), ('bi', 'project', 1)");
  assert.deepEqual([store.agentKind('main'), store.agentKind('bi')], ['main', 'bot']);
});

test('an archived project orchestrator keeps its kind, so it stays with the archived projects', (t) => {
  const { store, db, kinds } = fixture(t, ['synthetic-writer'], [['synthetic-writer', 'alpha', 'write']]);
  db.exec("UPDATE agents SET state='archived' WHERE id='synthetic-writer'");
  assert.equal(store.agents().find(({ id }) => id === 'synthetic-writer')?.state, 'archived');
  assert.equal(kinds()['synthetic-writer'], 'project');
});

test("Main's delegation list and target check leave out project orchestrators and keep bots", (t) => {
  const { store } = fixture(t, ['synthetic-writer', 'synthetic-reader', 'synthetic-bot'],
    [['synthetic-writer', 'alpha', 'write'], ['synthetic-reader', 'alpha', 'read']]);
  const listed = store.delegations.specialists().map(({ id }) => id);
  assert.ok(!listed.includes('synthetic-writer'), 'a project orchestrator is not an OEP bot');
  for (const id of ['bi', 'synthetic-reader', 'synthetic-bot']) assert.ok(listed.includes(id), id);
  assert.throws(() => store.delegations.checkTarget('synthetic-writer'), { message: 'DELEGATION_TARGET_UNAVAILABLE' });
  assert.doesNotThrow(() => store.delegations.checkTarget('synthetic-reader'));
  assert.doesNotThrow(() => store.delegations.checkTarget('synthetic-bot'));
  // Delegation inside a project is unchanged in phase 1; phase 2 limits project orchestrators to sub-agents.
  assert.ok(store.delegations.specialists(false, false).some(({ id }) => id === 'synthetic-writer'));
  assert.doesNotThrow(() => store.delegations.checkTarget('synthetic-writer', false, false));
});

test('Main can name every active OEP bot, with whether a delegation may go to it (2026-12-13)', (t) => {
  const { store, db } = fixture(t, ['synthetic-writer', 'synthetic-interview', 'synthetic-bot', 'synthetic-gone'],
    [['synthetic-writer', 'alpha', 'write']]);
  // The 業務訪談 template saves its delegation setting off; an archived bot is not named.
  db.exec("INSERT INTO agent_delegation_settings VALUES ('synthetic-interview', 0)");
  db.exec("UPDATE agents SET state='archived' WHERE id='synthetic-gone'");
  const named = Object.fromEntries(store.delegations.namedAssistants().map(({ id, delegable }) => [id, delegable]));
  assert.deepEqual(named, { bi: true, 'synthetic-interview': false, 'synthetic-bot': true });
  // It is still not a delegation target or in the delegation list.
  assert.ok(!store.delegations.specialists().some(({ id }) => id === 'synthetic-interview'));
  assert.throws(() => store.delegations.checkTarget('synthetic-interview'), { message: 'DELEGATION_TARGET_UNAVAILABLE' });
});
