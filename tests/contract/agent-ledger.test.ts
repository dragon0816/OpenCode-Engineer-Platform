import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import { restoreCursorHelperSchema } from '../fixtures/upgrade/cursor-helper-schema.ts';
import { restoreProjectGrantsSchema } from '../fixtures/upgrade/project-grants-schema.ts';
import { webLedgerVersion } from '../../apps/adapter/src/runs/ledger.ts';
import { knowledgeSchemaVersion, KnowledgeStore } from '../../packages/knowledge/src/store.ts';
import { fixtureMcpId, seedPhase3bFixture } from '../fixtures/upgrade/phase3b.ts';

function directory(t: { after: (callback: () => void) => void }) {
  const root = mkdtempSync(join(tmpdir(), 'oep-agent-ledger-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test('Share workflows preserve verified drafts, revoke grants on removal, return to the default grant and retain run history', (t) => {
  const root = directory(t);
  const store = new WebStore(join(root, 'web.sqlite'));
  try {
    const library = store.capabilityLibrary();
    const workflows = store.workflowStore();
    const id = 'synthetic/share-fixture@1.0.0';
    const definition = { metadata: { identity: id }, description: 'Synthetic Share workflow',
      steps: [{ capability: 'oep/value@1.0.0', inputs: { value: { source: 'fixed', value: 'sample' } } }] };
    const bytes = Buffer.from(JSON.stringify(definition));
    const origin = { binding: 'synthetic', family: 'synthetic/share-fixture', identity: id, sha256: 'verified-fixture' };
    const install = () => library.installShare(origin, { kind: 'workflow', bytes });
    assert.equal(install(), id);
    const draft = library.workflow(id);
    assert.ok(draft);
    assert.equal(library.shareReceipts(origin.binding).length, 1);
    assert.equal(workflows.approved(draft), false);
    assert.throws(() => library.saveWorkflowDraft(Buffer.from(JSON.stringify({ ...definition, description: 'Edited' }))),
      { status: 409 });
    assert.throws(() => workflows.approve(draft, 'missing-preview'), { status: 409 });
    workflows.start('verified-preview', draft, 'preview', 'main', 'owner');
    assert.throws(() => library.removeShare(origin.binding, id), { status: 409 });
    workflows.finish('verified-preview', 'succeeded');
    workflows.approve(draft, 'verified-preview');
    workflows.enable('main', draft, true);
    assert.deepEqual(workflows.grants('main'), [id]);
    library.removeShare(origin.binding, id);
    assert.deepEqual(workflows.grants('main'), []);
    assert.deepEqual(library.shareReceipts(origin.binding), []);
    assert.deepEqual(library.workflows(), []);
    assert.equal(library.workflow(id), undefined);
    assert.equal(workflows.run('verified-preview')?.status, 'succeeded');
    assert.equal(install(), id);
    assert.deepEqual(library.workflow(id), draft);
    assert.equal(workflows.approved(draft), true);
    // Owner decision 2026-12-12: a reinstalled Workflow follows the Gateway default grant again; an explicit off holds.
    assert.deepEqual(workflows.grants('main'), [id]);
    workflows.enable('main', draft, false);
    assert.deepEqual(workflows.grants('main'), []);
  } finally { store.close(); }
});

const version = (db: DatabaseSync) => db.prepare('PRAGMA user_version').get()?.user_version;
const table = (db: DatabaseSync, name: string) =>
  db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name);
const values = (db: DatabaseSync, sql: string) => db.prepare(sql).all().map((row) => Object.values(row));

test('v25 migrates workbook history from both stores and keeps explicit revocation across reopen', (t) => {
  const root = directory(t);
  const file = join(root, 'web.sqlite');
  const channelFile = join(root, 'telegram-chat.sqlite');
  const old = new WebStore(file);
  const channel = new WebStore(channelFile);
  try {
    for (const id of ['web-writer', 'channel-writer', 'inspector-only']) {
      old.createAgent(old.agentCreation(id, { name: id }, () => {}));
    }
    old.createSession({ id: 'web-old', upstreamID: 'web-upstream', agent: 'workbook', alias: 'synthetic', createdAt: 1 },
      undefined, { agentId: 'web-writer', workspaceID: 'web-writer', origin: 'delegation' });
    old.hideSession('web-old');
    old.createSession({ id: 'inspector-old', upstreamID: 'inspector-upstream', agent: 'inspector', alias: 'synthetic', createdAt: 2 },
      undefined, { agentId: 'inspector-only', workspaceID: 'inspector-only' });
    channel.createSession({ id: 'channel-old', upstreamID: 'channel-upstream', agent: 'workbook', alias: 'synthetic', createdAt: 3 },
      { agentId: 'channel-writer', workspaceID: 'channel-writer', accountId: 'synthetic-chat', conversationKey: 'topic:1', bindingRevision: 1 });
  } finally { channel.close(); old.close(); }
  using fixture = new DatabaseSync(file);
  restoreCursorHelperSchema(fixture, false);
  restoreProjectGrantsSchema(fixture);
  fixture.exec(`DROP TABLE attention_seen; DROP TABLE attention_observed; DROP TABLE attention_preferences;
    DROP TABLE web_project_settings; DROP TABLE assistant_project_locations; DROP TABLE kb_git_editions; DROP TABLE kb_git_subscriptions; DROP TABLE kb_git_publishers; DROP TABLE kb_git_signer;
    DROP TABLE agent_task_conversations; DROP TABLE scheduled_agent_occurrences; DROP TABLE scheduled_agent_tasks;
    DROP TABLE plugin_events; DROP TABLE plugin_event_admissions; DROP TABLE plugin_mailbox_settings;
    DROP TABLE plugin_intakes; DROP TABLE assistant_project_handovers; ALTER TABLE assistant_project_folders DROP COLUMN test_command;
    ALTER TABLE assistant_project_folders DROP COLUMN default_branch; ALTER TABLE assistant_project_changes DROP COLUMN regeneration;
    DROP TABLE agent_workbook_settings; PRAGMA user_version=23`);

  const migrated = new WebStore(file);
  try {
    assert.equal(version(fixture), webLedgerVersion);
    assert.deepEqual(values(fixture, 'SELECT * FROM external_helper_limits'), []);
    assert.deepEqual(values(fixture, 'SELECT * FROM agent_workbook_settings ORDER BY agent_id'),
      [['channel-writer', 1], ['web-writer', 1]]);
    const oldSessions = migrated.sessions(true);
    assert.deepEqual(oldSessions.map(({ upstreamID, agent, alias }) => [upstreamID, agent, alias]),
      [['web-upstream', 'workbook', 'synthetic'], ['inspector-upstream', 'inspector', 'synthetic']]);
    assert.equal(migrated.workbookEnabled('main'), true);
    // Every assistant may produce Excel files. The migrated rows stay for rollback but are no longer read.
    assert.equal(migrated.workbookEnabled('inspector-only'), true);
    fixture.exec("UPDATE agent_workbook_settings SET enabled=0 WHERE agent_id='web-writer'");
  } finally { migrated.close(); }

  const reopened = new WebStore(file);
  try {
    assert.equal(reopened.workbookEnabled('web-writer'), true);
    assert.equal(reopened.workbookEnabled('channel-writer'), true);
    assert.deepEqual(values(fixture, 'SELECT * FROM agent_workbook_settings ORDER BY agent_id'),
      [['channel-writer', 1], ['web-writer', 0]]);
  } finally { reopened.close(); }
});

test('v25 preserves configured helper limits when upgrading a v24 store', (t) => {
  const file = join(directory(t), 'web.sqlite');
  new WebStore(file).close();
  using fixture = new DatabaseSync(file);
  restoreCursorHelperSchema(fixture, true);
  restoreProjectGrantsSchema(fixture);
  fixture.exec(`DROP TABLE attention_seen; DROP TABLE attention_observed; DROP TABLE attention_preferences;
    DROP TABLE web_project_settings; DROP TABLE assistant_project_locations; DROP TABLE kb_git_editions; DROP TABLE kb_git_subscriptions; DROP TABLE kb_git_publishers; DROP TABLE kb_git_signer;
    DROP TABLE agent_task_conversations; DROP TABLE scheduled_agent_occurrences; DROP TABLE scheduled_agent_tasks;
    DROP TABLE plugin_events; DROP TABLE plugin_event_admissions; DROP TABLE plugin_mailbox_settings;
    DROP TABLE plugin_intakes; DROP TABLE assistant_project_handovers; ALTER TABLE assistant_project_folders DROP COLUMN test_command;
    ALTER TABLE assistant_project_folders DROP COLUMN default_branch; ALTER TABLE assistant_project_changes DROP COLUMN regeneration;
    DROP TABLE agent_workbook_settings; PRAGMA user_version=24;
    INSERT INTO external_helper_settings VALUES ('claude_code', 1, 1, 1, 2);
    INSERT INTO external_helper_limits VALUES ('claude_code', 240, 12);`);
  new WebStore(file).close();
  assert.equal(version(fixture), webLedgerVersion);
  assert.deepEqual(values(fixture, 'SELECT * FROM external_helper_limits'), [['claude_code', 240, 12]]);
  assert.deepEqual(values(fixture, 'SELECT * FROM agent_workbook_settings'), []);
});

function migrate(root: string, failure?: RegExp) {
  const run = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/windows/migrate-data.ts', root],
    { encoding: 'utf8', timeout: 15_000 });
  assert.ifError(run.error);
  assert.equal(run.status, failure ? 1 : 0, run.stderr);
  if (failure) assert.match(run.stderr, failure);
  return run.stdout;
}

test('fresh stores seed built-ins and enforce identity, default workspace, classification and STRICT contracts', (t) => {
  const root = directory(t);
  assert.deepEqual(JSON.parse(migrate(root)), {});
  const file = join(root, 'web.sqlite');
  new WebStore(file).close();
  const chatPath = join(root, 'telegram-chat.sqlite');
  const chat = new WebStore(chatPath);
  try {
    chat.createSession({ id: 'topic-session', upstreamID: 'topic-upstream', agent: 'inspector', alias: 'synthetic', createdAt: 1 }, 0);
  } finally { chat.close(); }
  const knowledgePath = join(root, 'knowledge.sqlite');
  new KnowledgeStore(knowledgePath).close();
  assert.equal(migrate(root), migrate(root));
  assert.ok(existsSync(join(root, 'web/agents/bi/sessions')));
  using db = new DatabaseSync(file);
  using telegram = new DatabaseSync(chatPath);
  using knowledge = new DatabaseSync(knowledgePath);
  assert.deepEqual([version(db), version(telegram), version(knowledge)], [webLedgerVersion, 3, knowledgeSchemaVersion]);
  assert.deepEqual(values(db, 'SELECT id, role, state, name, default_model_id, reply_locale FROM agents ORDER BY id'), [
    ['bi', 'specialist', 'active', 'BI 資料處理', null, 'zh-TW'],
    ['main', 'orchestrator', 'active', '', null, 'zh-TW'],
  ]);
  assert.deepEqual(values(db, 'SELECT * FROM delegation_budget_settings'), [[1, 3, 300_000, 10, 30, 30, 90, 600_000]]);
  assert.deepEqual(values(telegram, 'SELECT * FROM session_ownership'),
    [['topic-session', 'main', 'legacy-default', 'channel', 'telegram-main', 'topic:0', 1]]);
  for (const [store, names] of [
    [db, ['agents', 'agent_workspaces', 'workspace_read_folders', 'agent_knowledge_reads', 'agent_write_targets',
      'agent_capabilities', 'workspace_mcp_grants', 'agent_trigger_settings', 'session_ownership',
      'file_classifications', 'delegation_budget_settings', 'channel_accounts', 'telegram_account_settings', 'delegation_budget_choice']],
    [telegram, ['session_ownership']], [knowledge, ['vault_classifications', 'bi_job_ownership', 'review_provenance', 'bi_publication_ownership']],
  ] as const) {
    for (const name of names) {
      assert.equal(store.prepare('SELECT strict FROM pragma_table_list WHERE name=?').get(name)?.strict, 1, name);
    }
  }
  for (const id of ['main', 'bi']) {
    assert.throws(() => db.prepare('DELETE FROM agents WHERE id=?').run(id), /cannot be deleted/);
    assert.throws(() => db.prepare("UPDATE agents SET id='replacement' WHERE id=?").run(id), /identity is fixed/);
    assert.throws(() => db.prepare('UPDATE agents SET builtin_key=NULL WHERE id=?').run(id), /identity is fixed/);
    assert.throws(() => db.prepare("UPDATE agents SET state='archived' WHERE id=?").run(id), /CHECK constraint/);
    assert.throws(() => db.prepare('INSERT OR REPLACE INTO agents SELECT * FROM agents WHERE id=?').run(id), /cannot be replaced/);
  }
  const insertAgent = db.prepare("INSERT INTO agents VALUES (?, ?, ?, 'active', '', '', '', NULL, NULL, NULL, 'en', 1, 0, 0)");
  assert.throws(() => insertAgent.run('second-main', 'orchestrator', null), /CHECK constraint/);
  assert.throws(() => insertAgent.run('second-bi', 'specialist', 'bi'), /CHECK constraint/);
  assert.throws(() => db.exec("UPDATE agents SET role='orchestrator' WHERE id='bi'"), /identity is fixed/);
  assert.throws(() => db.exec("UPDATE agents SET config_revision='not an integer' WHERE id='main'"), /cannot store TEXT/);
  assert.throws(() => db.exec("UPDATE agents SET avatar=X'10' WHERE id='main'"), /CHECK constraint/);
  assert.throws(() => db.exec("UPDATE agents SET avatar=zeroblob(92161), avatar_mime='image/png' WHERE id='main'"), /CHECK constraint/);
  assert.throws(() => db.exec("UPDATE agents SET name=printf('%081d', 0) WHERE id='main'"), /CHECK constraint/);
  assert.throws(() => db.exec("UPDATE agents SET reply_locale='fr' WHERE id='main'"), /CHECK constraint/);
  assert.throws(() => db.exec("UPDATE agent_workspaces SET is_default=1 WHERE id='legacy-secondary'"), /UNIQUE constraint/);
  assert.throws(() => db.exec("UPDATE agent_workspaces SET classification='internal' WHERE id='bi'"), /CHECK constraint/);
  assert.throws(() => db.exec("INSERT INTO file_classifications VALUES ('run', 'file', 'bi', 'hash', 'public', 0)"), /CHECK constraint/);
  assert.throws(() => db.exec("INSERT INTO file_classifications VALUES ('artifact', 'file', 'bi', 'hash', 'private', 0)"), /CHECK constraint/);
  db.exec("INSERT INTO file_classifications(file_kind, file_id, workspace_id, sha256, updated_at) VALUES ('artifact', 'file', 'bi', 'hash', 0)");
  assert.deepEqual(values(db, 'SELECT classification FROM file_classifications'), [['unclassified']]);
  assert.throws(() => knowledge.exec("INSERT INTO vault_classifications VALUES ('missing', 'internal', 0)"), /CHECK constraint/);
  assert.throws(() => knowledge.exec("INSERT INTO vault_classifications VALUES ('missing', 'public', 0)"), /FOREIGN KEY constraint/);
  assert.throws(() => db.exec('UPDATE delegation_budget_settings SET queue_ms=0'), /CHECK constraint/);
  db.exec('UPDATE delegation_budget_settings SET queue_ms=123456');
  assert.equal(db.prepare('SELECT queue_ms FROM delegation_budget_settings').get()?.queue_ms, 123456);
  insertAgent.run('ordinary', 'specialist', null);
  db.exec(`
    INSERT INTO agent_workspaces(id, agent_id, layout, relative_root, is_default, created_at)
      VALUES ('ordinary-workspace', 'ordinary', 'managed', 'web/agents/ordinary', 1, 0);
    INSERT INTO web_sessions VALUES ('history', 'upstream', 'inspector', 'synthetic', 0);
    INSERT INTO session_ownership VALUES ('history', 'ordinary', 'ordinary-workspace', 'web', NULL, NULL, NULL);
    INSERT INTO runs VALUES ('ordinary-run', 'accepted', '{}');
    INSERT INTO web_turns VALUES ('history', 'ordinary-run', 'synthetic');
  `);
  assert.throws(() => db.exec("UPDATE agents SET state='archived' WHERE id='ordinary'"), /open runs/);
  db.exec(`
    UPDATE runs SET state='failed' WHERE id='ordinary-run';
    UPDATE agents SET state='archived' WHERE id='ordinary';
  `);
  assert.deepEqual(values(db, "SELECT state FROM agents WHERE id='ordinary'"), [['archived']]);
  assert.deepEqual(values(db, 'SELECT session_id FROM session_ownership'), [['history']]);
  assert.throws(() => db.exec("DELETE FROM agents WHERE id='ordinary'"), /FOREIGN KEY constraint/);
  assert.throws(() => db.exec("UPDATE session_ownership SET workspace_id='legacy-default'"), /FOREIGN KEY constraint/);
  assert.throws(() => db.exec("UPDATE session_ownership SET origin='channel'"), /CHECK constraint/);
  assert.throws(() => db.exec("UPDATE session_ownership SET binding_revision=1"), /CHECK constraint/);
});

test('legacy settings and sessions continue to write through the same APIs', (t) => {
  const root = directory(t);
  const { web } = seedPhase3bFixture(root);
  const path = join(web, 'web.sqlite');
  const store = new WebStore(path);
  try {
    assert.deepEqual(store.sessions().map((session) => [session.id, session.project]), [['visible', 'default']]);
    store.createSession({ id: 'new-secondary', upstreamID: 'new-upstream', agent: 'inspector', alias: 'synthetic', createdAt: 9, project: 'secondary' });
    store.savePreferences('Updated', 'Introduction', 'Instructions');
    store.saveAppearance('system', 'comfortable', null);
    store.addProjectFolder('secondary', join(root, 'added'));
    assert.ok(store.removeProjectFolder('default', join(root, 'external-default')));
    assert.ok(store.removeCustomMcp(fixtureMcpId));
    assert.equal(store.removeCustomMcp(fixtureMcpId), false);
  } finally { store.close(); }
  using db = new DatabaseSync(path, { readOnly: true });
  assert.deepEqual(values(db, "SELECT name, avatar, config_revision FROM agents WHERE id='main'"), [['Updated', null, 3]]);
  assert.deepEqual(values(db, 'SELECT * FROM workspace_read_folders ORDER BY folder'),
    [['legacy-secondary', join(root, 'added')], ['legacy-secondary', join(root, 'external-secondary')]]);
  assert.deepEqual(values(db, 'SELECT * FROM agent_capabilities'), []);
  assert.deepEqual(values(db, 'SELECT * FROM workspace_mcp_grants'), []);
  assert.deepEqual(values(db, "SELECT workspace_id FROM session_ownership WHERE session_id='new-secondary'"), [['legacy-secondary']]);
});

test('migration skips inactive knowledge and a configured BI target without an active publication', (t) => {
  const root = directory(t);
  const { web } = seedPhase3bFixture(root);
  {
    using knowledge = new DatabaseSync(join(web, 'knowledge.sqlite'));
    knowledge.exec("INSERT INTO inactive_vaults VALUES ('synthetic-bench')");
  }
  migrate(root);
  using db = new DatabaseSync(join(web, 'web.sqlite'), { readOnly: true });
  assert.deepEqual(values(db, 'SELECT * FROM agent_knowledge_reads'), []);
  assert.deepEqual(values(db, 'SELECT * FROM agent_write_targets'), []);
});

test('a failed slice migration rolls back each owned DB and resumes earlier commits on retry', (t) => {
  const root = directory(t);
  const { web } = seedPhase3bFixture(root);
  const open = (name: string) => new DatabaseSync(join(web, name + '.sqlite'));
  {
    using db = open('web');
    db.exec('CREATE TABLE delegation_budget_settings (id INTEGER)');
    migrate(root, /【web\/web.sqlite】.*套用 SQLite 結構遷移失敗/);
    assert.equal(version(db), 2);
    assert.equal(table(db, 'agents'), undefined);
    assert.equal(db.prepare('SELECT count(*) AS total FROM web_sessions').get()?.total, 2);
    db.exec('DROP TABLE delegation_budget_settings');
  }
  {
    using db = open('telegram-chat');
    db.exec("INSERT INTO web_session_project VALUES ('telegram-session', 'unknown')");
    migrate(root, /【web\/telegram-chat.sqlite】.*套用 SQLite 結構遷移失敗/);
    assert.equal(version(db), 2);
    assert.equal(table(db, 'session_ownership'), undefined);
    using central = open('web');
    assert.equal(version(central), webLedgerVersion);
    assert.deepEqual(values(central, 'SELECT id FROM agents ORDER BY id'), [['bi'], ['main']]);
    db.exec("DELETE FROM web_session_project WHERE id='telegram-session'");
  }
  {
    using db = open('knowledge');
    db.exec('DROP TABLE benchmark_sets; CREATE TABLE vault_classifications (id INTEGER)');
    migrate(root, /【web\/knowledge.sqlite】.*套用 SQLite 結構遷移失敗/);
    assert.equal(version(db), 1);
    assert.equal(table(db, 'benchmark_sets'), undefined);
    assert.deepEqual(values(db, "SELECT status FROM reviews WHERE id='pending-bi'"), [['pending']]);
    assert.deepEqual(values(db, "SELECT status FROM reviews WHERE id='manual-bi'"), [['approved']]);
    using telegram = open('telegram-chat');
    assert.equal(version(telegram), 3);
    db.exec('DROP TABLE vault_classifications');
  }
  {
    using db = open('knowledge');
    db.exec('CREATE TABLE review_provenance (id INTEGER)');
    migrate(root, /【web\/knowledge.sqlite】.*套用 SQLite 結構遷移失敗/);
    assert.equal(version(db), 1);
    assert.equal(table(db, 'bi_job_ownership'), undefined);
    assert.equal(table(db, 'vault_classifications'), undefined);
    db.exec('DROP TABLE review_provenance');
  }
  migrate(root);
  using db = open('knowledge');
  assert.equal(version(db), knowledgeSchemaVersion);
  assert.ok(table(db, 'review_card_decisions'));
  assert.ok(table(db, 'benchmark_sets'));
  assert.ok(table(db, 'vault_classifications'));
  const paths = ['web', 'telegram-chat', 'knowledge', 'telegram'];
  assert.deepEqual(paths.map((name) => {
    using db = open(name);
    return version(db);
  }), [webLedgerVersion, 3, knowledgeSchemaVersion, 3]);
});

test('opening a current session ledger rejects absent owners and invalid central references', (t) => {
  const root = directory(t);
  const { web } = seedPhase3bFixture(root);
  migrate(root);
  const file = join(web, 'telegram-chat.sqlite');
  {
    using chat = new DatabaseSync(file);
    chat.exec("UPDATE session_ownership SET workspace_id='bi' WHERE session_id='telegram-session'");
  }
  assert.throws(() => new WebStore(file), /Telegram session workspace ownership is invalid/);
  const central = join(web, 'web.sqlite');
  {
    using db = new DatabaseSync(central);
    db.exec("DELETE FROM session_ownership WHERE session_id='hidden'");
  }
  assert.throws(() => new WebStore(central), /Session ownership is missing/);
});
