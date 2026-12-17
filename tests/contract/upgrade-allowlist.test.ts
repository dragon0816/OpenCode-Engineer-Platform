import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import { agentPluginBindingsVersion, agentPluginInstallKeysVersion, agentPluginsVersion, antigravityCliVersion, modelPickerVersion, orchestrationChoicesVersion, projectAclPendingVersion, subagentRunsVersion, agentKindsVersion, projectComputersVersion, copilotCliVersion, agentAppReadsVersion, webLedgerVersion } from '../../apps/adapter/src/runs/ledger.ts';
import { thisComputerName } from '../../apps/adapter/src/runs/project-computers.ts';
import { legacyAgentRows, migrateAgentLedger } from '../../apps/adapter/src/runs/agent-ledger.ts';
import { migrateChannelAccounts } from '../../apps/adapter/src/channels/accounts.ts';
import { migrateDelegations } from '../../apps/adapter/src/runs/delegation-schema.ts';
import { historicalKnowledgeStore, knowledgeStorePath } from '../fixtures/upgrade/historical-knowledge.ts';
import { artifactPath, attachmentPath, fixtureMcpId, seedPhase3bFixture } from '../fixtures/upgrade/phase3b.ts';
import { TelegramInbox } from '../../apps/adapter/src/telegram/inbox.ts';
import { migrateAgentModelSources, migrateCursorAgent, migrateExternalHelpers, migrateGeminiCli } from '../../apps/adapter/src/runs/external-schema.ts';
import { migrateReferences, ReferenceLedger } from '../../apps/adapter/src/runs/reference-ledger.ts';
import { mcpOAuthCredentialName } from '../../apps/adapter/src/runs/custom-mcp-credentials.ts';
import { migratePlugins } from '../../apps/adapter/src/plugins/schema.ts';
import { legacyScheduledRows } from '../../apps/adapter/src/runs/scheduled-task-store.ts';
import { restoreCursorHelperSchema } from '../fixtures/upgrade/cursor-helper-schema.ts';
import { restoreProjectGrantsSchema } from '../fixtures/upgrade/project-grants-schema.ts';
import { gitSnapshot } from '../fixtures/knowledge/git.ts';
import { conversionArtifactsVersion, knowledgeSchemaVersion, KnowledgeStore } from '../../packages/knowledge/src/store.ts';

// Tables present before any upgrade-tracked addition; everything else must be allow-listed.
const original = new Set(['runs', 'run_events']);

function allowedEmptyTables(name: string) {
  const source = readFileSync('scripts/windows/data-snapshot.mjs', 'utf8');
  const body = source.match(new RegExp('const ' + name + ' = new Set\\(\\[([\\s\\S]*?)\\]\\);'));
  assert.ok(body, name + ' allowlist not found');
  return [...body[1].matchAll(/'([^']+)'/g)].map((match) => match[1]);
}

function run(file: string, args: string[], failure?: RegExp, release?: string) {
  const result = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', file, ...args],
    { encoding: 'utf8', timeout: 15_000, cwd: release,
      env: release ? { ...process.env, OEP_REPO_ROOT: release } : process.env });
  assert.ifError(result.error);
  assert.equal(result.status, failure ? 1 : 0, result.stderr);
  if (failure) assert.match(result.stderr, failure);
  return result.stdout;
}

const snapshot = 'scripts/windows/data-snapshot.mjs';
const migrate = (data: string, failure?: RegExp) => run('scripts/windows/migrate-data.ts', [data], failure);
const backup = (data: string, copy: string) => {
  run(snapshot, ['copy', data, copy]);
  run(snapshot, ['describe', copy, join(copy, 'backup.manifest.json')]);
};

test('fresh stores and the 1.0.14 upgrade converge on the current Web and knowledge schemas', (t) => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), 'schema-chain-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const data = join(root, 'data');
  const copy = join(root, 'backup');
  mkdirSync(data);
  const web = join(data, 'web.sqlite');
  const knowledge = join(data, 'knowledge.sqlite');
  new WebStore(web).close();
  new KnowledgeStore(knowledge).close();
  const historical = [
    { file: web, prior: 26, latest: webLedgerVersion,
      tables: [...[27, 28, 29, 30, 31, 33, 34, 35, 37, 38, 39, 40, 41, 44, 45, 46, 48, 49, 52].flatMap(version => allowedEmptyTables(`webV${version}Empty`)),
        'assistant_project_computers'] },
    { file: knowledge, prior: 6, latest: knowledgeSchemaVersion,
      tables: [7, 8, 9, 11].flatMap(version => allowedEmptyTables(`knowledgeV${version}Empty`)) },
  ];
  for (const { file, prior, latest, tables } of historical) {
    using db = new DatabaseSync(file);
    assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, latest);
    for (const table of [...tables].reverse()) {
      assert.equal(db.prepare(`SELECT count(*) AS total FROM ${table}`).get()?.total, 0);
      db.exec(`DROP TABLE ${table}`);
    }
    if (file === web) {
      restoreCursorHelperSchema(db, true);
      restoreProjectGrantsSchema(db);
    }
    else db.exec('ALTER TABLE bi_conversion_revisions DROP COLUMN artifact');
    db.exec(`PRAGMA user_version=${prior}`);
  }
  backup(data, copy);
  const result = JSON.parse(migrate(data));
  for (const { file, prior, latest, tables } of historical) {
    const { before, after } = result[file === web ? 'web.sqlite' : 'knowledge.sqlite'];
    assert.deepEqual([before.userVersion, after.userVersion], [prior, latest]);
    for (const table of tables) {
      assert.equal(before.counts[table], undefined);
      assert.equal(after.counts[table], 0);
    }
  }
  run(snapshot, ['reconcile-upgrade', data, copy]);
});

test('Web schemas 41, 42 and 43 converge to the current schema and reconcile with their rollback backups', (t) => {
  assert.deepEqual([projectAclPendingVersion, antigravityCliVersion, modelPickerVersion, orchestrationChoicesVersion, agentPluginsVersion,
    agentPluginBindingsVersion, agentPluginInstallKeysVersion, subagentRunsVersion, agentKindsVersion, projectComputersVersion, copilotCliVersion,
    agentAppReadsVersion, webLedgerVersion], [41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 52]);
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), 'schema-v41-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const pending = ['synthetic-project', join(root, 'synthetic-project'), '1:2:3', null, '{}'] as const;
  const pickerTables = ['web_conversation_models', 'web_assistant_helper_models', 'web_model_favorites'];
  for (const { version, fromPreview, legacyGrants } of [
    { version: 41, fromPreview: false, legacyGrants: true },
    { version: 41, fromPreview: true, legacyGrants: true },
    { version: 42, fromPreview: false, legacyGrants: true },
    { version: 42, fromPreview: false, legacyGrants: false },
    { version: 42, fromPreview: true, legacyGrants: true },
    { version: 43, fromPreview: false, legacyGrants: false },
  ]) {
    const label = (fromPreview ? 'preview' : legacyGrants ? 'legacy-grants' : 'acl') + version;
    const data = join(root, label);
    const copy = join(root, label + '-backup');
    const restored = join(root, label + '-restored');
    mkdirSync(data);
    const file = join(data, 'web.sqlite');
    const keepPicker = version === 43 || version === 42 && fromPreview;
    {
      const store = new WebStore(file);
      try {
        if (keepPicker) store.createSession({ id: 'synthetic-picker-session', upstreamID: 'synthetic-picker-upstream',
          agent: 'inspector', alias: 'synthetic', project: 'default', createdAt: 1 });
      } finally { store.close(); }
    }
    const source = fromPreview ? 'antigravity_cli' : 'gemini_cli';
    {
      using db = new DatabaseSync(file);
      db.prepare("INSERT INTO assistant_project_folders VALUES ('main', ?, ?, ?, 'public','review','write',1,NULL,NULL)")
        .run(pending[1], pending[0], pending[2]);
      db.prepare("INSERT INTO assistant_project_grants VALUES (?, 'synthetic-profile','S-1-15-2-1-2-3-4-5-6-7',NULL,NULL,?,?)")
        .run(pending[0], pending[1], pending[2]);
      if (legacyGrants) restoreProjectGrantsSchema(db, !fromPreview);
      if (!keepPicker) {
        for (const table of pickerTables) db.exec(`DROP TABLE ${table}`);
      } else {
        const selection = JSON.stringify({ provider: 'antigravity_cli', model: 'synthetic-model' });
        db.prepare("INSERT INTO web_conversation_models VALUES ('synthetic-picker-session',?)").run(selection);
        db.prepare("INSERT INTO web_assistant_helper_models VALUES ('main',?)").run(selection);
        db.exec("INSERT INTO web_model_favorites VALUES ('antigravity_cli','synthetic-model')");
      }
      if (!fromPreview) {
        if (version === 41) {
          restoreCursorHelperSchema(db, true);
          migrateGeminiCli(db);
          assert.throws(() => db.exec("INSERT INTO external_helper_settings VALUES ('antigravity_cli',0,0,0,1)"), /CHECK constraint failed/);
        }
        db.prepare('INSERT INTO assistant_project_acl_pending (path_key, path, identity, old_grant, new_grant) VALUES (?, ?, ?, ?, ?)').run(...pending);
      }
      db.prepare('INSERT INTO external_helper_settings VALUES (?,1,0,0,3)').run(source);
      db.prepare("INSERT INTO agent_model_sources VALUES ('main',?)").run(source);
      db.exec('DROP TABLE agent_orchestration_choices');
      for (const table of ['agent_plugin_settings', 'agent_plugin_skills', 'agent_plugin_components', 'agent_plugins']) db.exec(`DROP TABLE ${table}`);
      db.exec(`PRAGMA user_version=${version}`);
    }
    backup(data, copy);
    const { before, after } = JSON.parse(migrate(data))['web.sqlite'];
    assert.deepEqual([before.userVersion, after.userVersion], [version, webLedgerVersion], label);
    assert.equal(after.counts.agent_plugins, 0, label);
    assert.equal(after.counts.agent_orchestration_choices, 0, label);
    for (const table of pickerTables) assert.equal(after.counts[table], Number(keepPicker), label + ' ' + table);
    assert.equal(after.counts.assistant_project_acl_pending, fromPreview ? 0 : 1, label);
    run(snapshot, ['reconcile-upgrade', data, copy]);
    {
      using db = new DatabaseSync(file);
      const row = db.prepare('SELECT path_key, path, identity, old_grant, new_grant FROM assistant_project_acl_pending').get();
      assert.deepEqual(row && Object.values(row), fromPreview ? undefined : [...pending], label);
      const grant = db.prepare('SELECT path, identity FROM assistant_project_grants').get()!;
      assert.deepEqual(Object.values(grant), pending.slice(1, 3), label);
      assert.equal(db.prepare("SELECT source FROM agent_model_sources WHERE agent_id='main'").get()?.source, source);
      if (!fromPreview) db.exec("INSERT INTO external_helper_settings VALUES ('antigravity_cli',0,0,0,1)");
    }
    cpSync(copy, restored, { recursive: true });
    run(snapshot, ['reconcile-restore', restored, join(copy, 'backup.manifest.json')]);
    using db = new DatabaseSync(join(restored, 'web.sqlite'), { readOnly: true });
    assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, version, label);
    const acl = db.prepare("SELECT 1 FROM sqlite_schema WHERE name='assistant_project_acl_pending'").get();
    assert.equal(Boolean(acl), !fromPreview, label);
    const grantColumns = db.prepare("SELECT name FROM pragma_table_info('assistant_project_grants')").all().map(({ name }) => name);
    assert.equal(grantColumns.includes('path') && grantColumns.includes('identity'), !legacyGrants, label);
    if (!legacyGrants) {
      const grant = db.prepare('SELECT path, identity FROM assistant_project_grants').get()!;
      assert.deepEqual(Object.values(grant), pending.slice(1, 3), label);
    }
    if (keepPicker) for (const table of pickerTables) assert.equal(db.prepare(`SELECT count(*) AS count FROM ${table}`).get()?.count, 1, label);
  }
});

test('Web schema 50 adds Copilot to the helper tables at 51, keeps their rows and reconciles with its rollback backup', (t) => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), 'schema-v51-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const data = join(root, 'data');
  const copy = join(root, 'backup');
  mkdirSync(data);
  const file = join(data, 'web.sqlite');
  new WebStore(file).close();
  const antigravity = readFileSync(new URL('../../apps/adapter/migrations/042_antigravity_cli.sql', import.meta.url), 'utf8')
    .split(';').map(sql => sql.trim()).filter(sql => sql.startsWith('CREATE '));
  {
    using db = new DatabaseSync(file);
    db.exec(`DROP TABLE external_helper_limits; DROP TABLE external_confirmations; DROP TABLE external_snapshots;
      DROP TABLE external_helper_settings; DROP TABLE agent_model_sources;`);
    db.exec(antigravity.join(';'));
    db.exec("INSERT INTO external_helper_settings VALUES ('antigravity_cli',1,0,0,3)");
    db.exec("INSERT INTO agent_model_sources VALUES ('main','antigravity_cli')");
    assert.throws(() => db.exec("INSERT INTO external_helper_settings VALUES ('copilot_cli',0,0,0,1)"), /CHECK constraint failed/);
    db.exec(`PRAGMA user_version=${projectComputersVersion}`);
  }
  backup(data, copy);
  const { before, after } = JSON.parse(migrate(data))['web.sqlite'];
  assert.deepEqual([before.userVersion, after.userVersion], [50, webLedgerVersion]);
  assert.deepEqual([after.counts.external_helper_settings, after.counts.agent_model_sources], [1, 1]);
  run(snapshot, ['reconcile-upgrade', data, copy]);
  using db = new DatabaseSync(file);
  assert.equal(db.prepare("SELECT source FROM agent_model_sources WHERE agent_id='main'").get()?.source, 'antigravity_cli');
  db.exec("INSERT INTO external_helper_settings VALUES ('copilot_cli',0,0,0,1)");
  db.exec("UPDATE agent_model_sources SET source='copilot_cli' WHERE agent_id='main'");
});

test('Web schema 51 gains the empty Application grant table at 52 and reconciles with its rollback backup', (t) => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), 'schema-v52-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const data = join(root, 'data');
  const copy = join(root, 'backup');
  mkdirSync(data);
  const file = join(data, 'web.sqlite');
  new WebStore(file).close();
  {
    using db = new DatabaseSync(file);
    db.exec('DROP TABLE agent_app_reads');
    db.exec(`PRAGMA user_version=${copilotCliVersion}`);
  }
  backup(data, copy);
  const { before, after } = JSON.parse(migrate(data))['web.sqlite'];
  assert.deepEqual([before.userVersion, after.userVersion], [51, webLedgerVersion]);
  assert.deepEqual([before.counts.agent_app_reads, after.counts.agent_app_reads], [undefined, 0]);
  run(snapshot, ['reconcile-upgrade', data, copy]);
  {
    using db = new DatabaseSync(file);
    db.exec("INSERT INTO agent_app_reads VALUES ('main', 'synthetic.app', 'synthetic-repo')");
  }
  // A 52 upgrade that wrote grants is not the empty addition the allowlist accepts.
  run(snapshot, ['reconcile-upgrade', data, copy], /agent_app_reads/);
});

test('Web schema 44 gains the empty plugin (外掛) tables at 45 and reconciles with its rollback backup', (t) => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), 'schema-v45-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const data = join(root, 'data');
  const copy = join(root, 'backup');
  mkdirSync(data);
  const file = join(data, 'web.sqlite');
  new WebStore(file).close();
  {
    using db = new DatabaseSync(file);
    for (const table of ['agent_plugin_settings', 'agent_plugin_skills', 'agent_plugin_components', 'agent_plugins']) db.exec(`DROP TABLE ${table}`);
    db.exec(`PRAGMA user_version=${orchestrationChoicesVersion}`);
  }
  backup(data, copy);
  const { before, after } = JSON.parse(migrate(data))['web.sqlite'];
  assert.deepEqual([before.userVersion, after.userVersion], [44, webLedgerVersion]);
  assert.deepEqual([before.counts.agent_plugins, after.counts.agent_plugins, after.counts.agent_plugin_components], [undefined, 0, 0]);
  run(snapshot, ['reconcile-upgrade', data, copy]);
});

test('Web schema 45 gains the empty plugin Skill and settings tables at 46 and reconciles with its rollback backup', (t) => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), 'schema-v46-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const data = join(root, 'data');
  const copy = join(root, 'backup');
  mkdirSync(data);
  const file = join(data, 'web.sqlite');
  new WebStore(file).close();
  {
    using db = new DatabaseSync(file);
    for (const table of ['agent_plugin_settings', 'agent_plugin_skills']) db.exec(`DROP TABLE ${table}`);
    db.exec('ALTER TABLE agent_plugins DROP COLUMN install_key');
    db.exec(`PRAGMA user_version=${agentPluginsVersion}`);
  }
  backup(data, copy);
  const { before, after } = JSON.parse(migrate(data))['web.sqlite'];
  assert.deepEqual([before.userVersion, after.userVersion], [45, webLedgerVersion]);
  assert.deepEqual([before.counts.agent_plugin_skills, after.counts.agent_plugin_skills, after.counts.agent_plugin_settings], [undefined, 0, 0]);
  run(snapshot, ['reconcile-upgrade', data, copy]);
});

test('Web schema 46 keeps its installed plugins at 47 with no install key, so their credential names stay as they are', (t) => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), 'schema-v47-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const data = join(root, 'data');
  const copy = join(root, 'backup');
  mkdirSync(data);
  const file = join(data, 'web.sqlite');
  new WebStore(file).close();
  {
    using db = new DatabaseSync(file);
    db.exec('ALTER TABLE agent_plugins DROP COLUMN install_key');
    db.prepare(`INSERT INTO agent_plugins VALUES ('synthetic-notes', '1.0.0', '1.0.0', ?, '[]', '{"kind":"zip","filename":"synthetic.zip"}', '{}',
      'ready', NULL, NULL, 1, 1)`).run('0'.repeat(64));
    db.exec(`PRAGMA user_version=${agentPluginBindingsVersion}`);
  }
  backup(data, copy);
  const { before, after } = JSON.parse(migrate(data))['web.sqlite'];
  assert.deepEqual([before.userVersion, after.userVersion], [46, webLedgerVersion]);
  assert.deepEqual([before.counts.agent_plugins, after.counts.agent_plugins], [1, 1]);
  {
    using db = new DatabaseSync(file);
    assert.deepEqual({ ...db.prepare('SELECT name, install_key FROM agent_plugins').get() }, { name: 'synthetic-notes', install_key: null });
  }
  run(snapshot, ['reconcile-upgrade', data, copy]);
});

test('Web schema 47 gains the empty sub-agent table at 48 and reconciles with its rollback backup', (t) => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), 'schema-v48-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const data = join(root, 'data');
  const copy = join(root, 'backup');
  mkdirSync(data);
  const file = join(data, 'web.sqlite');
  new WebStore(file).close();
  {
    using db = new DatabaseSync(file);
    db.exec('DROP TABLE subagent_runs');
    db.exec(`PRAGMA user_version=${agentPluginInstallKeysVersion}`);
  }
  backup(data, copy);
  const { before, after } = JSON.parse(migrate(data))['web.sqlite'];
  assert.deepEqual([before.userVersion, after.userVersion], [47, webLedgerVersion]);
  assert.deepEqual([before.counts.subagent_runs, after.counts.subagent_runs], [undefined, 0]);
  run(snapshot, ['reconcile-upgrade', data, copy]);
});

test('Web schema 48 with project bindings gains the empty agent kind table at 49, classifies by binding and rolls back', (t) => {
  // PROPOSAL_PROJECT_ORCHESTRATORS §3: the migration adds an empty table and changes no row; kinds are read from the
  // bindings. Synthetic folders only.
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), 'schema-v49-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const data = join(root, 'data');
  const copy = join(root, 'backup');
  const restored = join(root, 'restored');
  mkdirSync(data);
  const file = join(data, 'web.sqlite');
  const ids = ['synthetic-writer', 'synthetic-reader', 'synthetic-pair-a', 'synthetic-pair-b', 'synthetic-lone-reader', 'synthetic-bot'];
  {
    const store = new WebStore(file);
    try {
      for (const id of ids) store.createAgent(store.agentCreation(id, { name: id }, () => {}));
    } finally { store.close(); }
  }
  const bind = [
    ['synthetic-writer', 'alpha', 'write'], ['synthetic-reader', 'alpha', 'read'],
    ['synthetic-pair-a', 'beta', 'read'], ['synthetic-pair-b', 'beta', 'read'],
    ['synthetic-lone-reader', 'gamma', 'read'], ['main', 'delta', 'write'],
  ] as const;
  {
    using db = new DatabaseSync(file);
    const insert = db.prepare("INSERT INTO assistant_project_folders VALUES (?, ?, ?, ?, 'unclassified', 'review', ?, 1, NULL, NULL)");
    for (const [agent, folder, access] of bind) insert.run(agent, join(root, folder), folder, '1:2:' + folder, access);
    db.exec('DROP TABLE agent_kind_choices');
    db.exec(`PRAGMA user_version=${subagentRunsVersion}`);
  }
  backup(data, copy);
  const { before, after } = JSON.parse(migrate(data))['web.sqlite'];
  assert.deepEqual([before.userVersion, after.userVersion], [48, webLedgerVersion]);
  assert.deepEqual([before.counts.agent_kind_choices, after.counts.agent_kind_choices], [undefined, 0]);
  assert.deepEqual([before.counts.assistant_project_folders, after.counts.assistant_project_folders], [6, 6]);
  run(snapshot, ['reconcile-upgrade', data, copy]);
  {
    const store = new WebStore(file);
    try {
      const kinds = Object.fromEntries(store.agents().map(({ id, kind }) => [id, kind]));
      assert.deepEqual(kinds, { main: 'main', bi: 'bot', 'synthetic-writer': 'project', 'synthetic-reader': 'bot',
        'synthetic-pair-a': 'bot', 'synthetic-pair-b': 'bot', 'synthetic-lone-reader': 'project', 'synthetic-bot': 'bot' });
      assert.deepEqual(store.projectsWithoutOrchestrator(), [{ path: join(root, 'beta'), assistants: ['synthetic-pair-a', 'synthetic-pair-b'] }]);
    } finally { store.close(); }
  }
  cpSync(copy, restored, { recursive: true });
  run(snapshot, ['reconcile-restore', restored, join(copy, 'backup.manifest.json')]);
  using db = new DatabaseSync(join(restored, 'web.sqlite'), { readOnly: true });
  assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 48);
  assert.equal(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='agent_kind_choices'").get(), undefined);
  assert.equal(db.prepare('SELECT count(*) AS count FROM assistant_project_folders').get()?.count, 6);
});

test('reconciliation refuses a 49 upgrade that wrote agent kinds', (t) => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), 'schema-v49-rows-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const data = join(root, 'data');
  const copy = join(root, 'backup');
  mkdirSync(data);
  const file = join(data, 'web.sqlite');
  new WebStore(file).close();
  {
    using db = new DatabaseSync(file);
    db.exec('DROP TABLE agent_kind_choices');
    db.exec(`PRAGMA user_version=${subagentRunsVersion}`);
  }
  backup(data, copy);
  migrate(data);
  {
    using db = new DatabaseSync(file);
    db.exec("INSERT INTO agent_kind_choices VALUES ('main', 'bot', 1)");
  }
  run(snapshot, ['reconcile-upgrade', data, copy], /agent_kind_choices/);
});

test('Web schema 49 with project bindings gains computer names for each binding at 50 and rolls back', (t) => {
  // Owner request 2026-12-11: the Projects list shows the computer each project was opened on. Every binding made
  // before 050 was made on this computer, so the migration seeds each one with this computer's name. Synthetic folders.
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), 'schema-v50-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const data = join(root, 'data');
  const copy = join(root, 'backup');
  const restored = join(root, 'restored');
  mkdirSync(data);
  const file = join(data, 'web.sqlite');
  const ids = ['synthetic-alpha', 'synthetic-beta', 'synthetic-archived', 'synthetic-bot'];
  {
    const store = new WebStore(file);
    try {
      for (const id of ids) store.createAgent(store.agentCreation(id, { name: id }, () => {}));
    } finally { store.close(); }
  }
  const bind = [['synthetic-alpha', 'alpha', 'write'], ['synthetic-beta', 'alpha', 'read'],
    ['synthetic-archived', 'gamma', 'write'], ['main', 'delta', 'write']] as const;
  {
    using db = new DatabaseSync(file);
    const insert = db.prepare("INSERT INTO assistant_project_folders VALUES (?, ?, ?, ?, 'unclassified', 'review', ?, 1, NULL, NULL)");
    for (const [agent, folder, access] of bind) insert.run(agent, join(root, folder), folder, '1:2:' + folder, access);
    db.exec("UPDATE agents SET state='archived' WHERE id='synthetic-archived'");
    db.exec('DROP TABLE assistant_project_computers');
    db.exec(`PRAGMA user_version=${agentKindsVersion}`);
  }
  backup(data, copy);
  const { before, after } = JSON.parse(migrate(data))['web.sqlite'];
  assert.deepEqual([before.userVersion, after.userVersion], [49, webLedgerVersion]);
  assert.deepEqual([before.counts.assistant_project_computers, after.counts.assistant_project_computers], [undefined, 4]);
  run(snapshot, ['reconcile-upgrade', data, copy]);
  const name = thisComputerName();
  assert.ok(name);
  const rows = () => {
    using db = new DatabaseSync(file, { readOnly: true });
    return db.prepare('SELECT agent_id, computer_name FROM assistant_project_computers ORDER BY agent_id').all()
      .map(row => [row.agent_id, row.computer_name]);
  };
  const seeded = rows();
  assert.deepEqual(seeded, ['main', 'synthetic-alpha', 'synthetic-archived', 'synthetic-beta'].map(id => [id, name]));
  // Opening the store again, or running the migration step again, changes nothing.
  new WebStore(file).close();
  assert.deepEqual(rows(), seeded);
  {
    using db = new DatabaseSync(file);
    db.exec(`PRAGMA user_version=${agentKindsVersion}`);
  }
  new WebStore(file).close();
  assert.deepEqual(rows(), seeded);
  cpSync(copy, restored, { recursive: true });
  run(snapshot, ['reconcile-restore', restored, join(copy, 'backup.manifest.json')]);
  using db = new DatabaseSync(join(restored, 'web.sqlite'), { readOnly: true });
  assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 49);
  assert.equal(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='assistant_project_computers'").get(), undefined);
  assert.equal(db.prepare('SELECT count(*) AS count FROM assistant_project_folders').get()?.count, 4);
});

test('reconciliation refuses a 50 upgrade whose seeded computer names differ from the bindings', (t) => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), 'schema-v50-rows-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const data = join(root, 'data');
  const copy = join(root, 'backup');
  mkdirSync(data);
  const file = join(data, 'web.sqlite');
  new WebStore(file).close();
  {
    using db = new DatabaseSync(file);
    db.prepare("INSERT INTO assistant_project_folders VALUES ('main', ?, 'delta', '1:2:delta', 'unclassified', 'review', 'write', 1, NULL, NULL)")
      .run(join(root, 'delta'));
    db.exec('DROP TABLE assistant_project_computers');
    db.exec(`PRAGMA user_version=${agentKindsVersion}`);
  }
  backup(data, copy);
  migrate(data);
  {
    using db = new DatabaseSync(file);
    db.exec("UPDATE assistant_project_computers SET computer_name='SYNTHETIC-OTHER-PC'");
  }
  run(snapshot, ['reconcile-upgrade', data, copy], /assistant_project_computers/);
});

test('Web schemas 40 and 43 keep their orchestration rows and turn folder-bound assistants into orchestrators at 44', (t) => {
  // Owner decision 2026-12-07: a folder-bound assistant orchestrates unless the owner turns it off. The 039 rows mixed
  // the wizard's default "off" with explicit choices, so they stay unchanged for rollback and are no longer read.
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), 'schema-v44-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const version of [40, 43]) {
    const data = join(root, 'v' + version);
    const copy = join(root, 'v' + version + '-backup');
    const restored = join(root, 'v' + version + '-restored');
    mkdirSync(data);
    const file = join(data, 'web.sqlite');
    {
      const store = new WebStore(file);
      try {
        for (const id of ['synthetic-default-off', 'synthetic-designated']) store.createAgent(store.agentCreation(id, { name: id }, () => {}));
      } finally { store.close(); }
    }
    {
      using db = new DatabaseSync(file);
      db.exec("INSERT INTO agent_orchestration_settings VALUES ('synthetic-default-off',0),('synthetic-designated',1)");
      db.exec('DROP TABLE agent_orchestration_choices');
      for (const table of ['agent_plugin_components', 'agent_plugins']) db.exec(`DROP TABLE ${table}`);
      if (version === 40) {
        for (const table of ['web_conversation_models', 'web_assistant_helper_models', 'web_model_favorites']) db.exec(`DROP TABLE ${table}`);
        restoreCursorHelperSchema(db, true);
        migrateGeminiCli(db);
        restoreProjectGrantsSchema(db);
      }
      db.exec(`PRAGMA user_version=${version}`);
    }
    backup(data, copy);
    const { before, after } = JSON.parse(migrate(data))['web.sqlite'];
    assert.deepEqual([before.userVersion, after.userVersion], [version, webLedgerVersion]);
    assert.equal(after.counts.agent_orchestration_settings, 2);
    assert.equal(after.counts.agent_orchestration_choices, 0);
    run(snapshot, ['reconcile-upgrade', data, copy]);
    {
      const store = new WebStore(file);
      try {
        for (const id of ['synthetic-default-off', 'synthetic-designated', 'main']) {
          assert.equal(store.agentBindings(id).orchestrationEnabled, true, `${version} ${id}`);
        }
        assert.equal(store.delegations.activeOrchestrator('synthetic-default-off'), true);
        // An "off" the owner saves now is kept and respected.
        const agent = store.agents().find(({ id }) => id === 'synthetic-default-off')!;
        store.updateAgent(agent.id, agent.revision, { orchestrationEnabled: false }, 'available', false);
        assert.equal(store.agentBindings(agent.id).orchestrationEnabled, false);
        assert.equal(store.delegations.activeOrchestrator(agent.id), false);
      } finally { store.close(); }
    }
    cpSync(copy, restored, { recursive: true });
    run(snapshot, ['reconcile-restore', restored, join(copy, 'backup.manifest.json')]);
    using db = new DatabaseSync(join(restored, 'web.sqlite'), { readOnly: true });
    assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, version);
    assert.equal(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='agent_orchestration_choices'").get(), undefined);
    assert.deepEqual(db.prepare('SELECT agent_id, enabled FROM agent_orchestration_settings ORDER BY agent_id').all()
      .map(({ agent_id, enabled }) => [agent_id, enabled]), [['synthetic-default-off', 0], ['synthetic-designated', 1]]);
  }
});

test('a 1.0.50 KnowledgeStore adds live indexes and preserves searchable editions and workflow attachments', (t) => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), 'kb-live-upgrade-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const data = join(root, 'data');
  const copy = join(root, 'backup');
  mkdirSync(data);
  const file = join(data, 'knowledge.sqlite');
  const edition = gitSnapshot();
  const original = new KnowledgeStore(file);
  original.import(edition, Buffer.from('synthetic published edition'));
  const oldEvidence = original.retrieve(edition.vault.id, 'tuner Bravo');
  assert(oldEvidence?.passages.length);
  const workflowVault = { id: 'synthetic-workflow', title: 'Synthetic notes', type: 'meeting-note' };
  const attachment = Buffer.from('Synthetic legacy attachment');
  const id = 'f'.repeat(64);
  original.upsertWorkflowCard({ vault: workflowVault, id, operation: 'synthetic-create', fields: {}, confidence: {}, provenance: {},
    raw: { text: 'Synthetic note', metadata: {}, photos: [{ bytes: attachment, mime: 'image/png', ocr: null }] } }, () => {});
  const oldArchive = original.workflowCardSource(workflowVault.id, id);
  assert(oldArchive);
  original.close();
  {
    using db = new DatabaseSync(file);
    db.exec(`DROP TABLE IF EXISTS workflow_source_blobs; DROP INDEX IF EXISTS passages_hash;
      DROP INDEX IF EXISTS publications_input_hash; DROP INDEX IF EXISTS publications_manifest_hash;
      DROP TABLE live_passage_terms; PRAGMA user_version=${conversionArtifactsVersion}`);
  }
  backup(data, copy);
  const result = JSON.parse(migrate(data))['knowledge.sqlite'];
  assert.deepEqual([result.before.userVersion, result.after.userVersion], [conversionArtifactsVersion, knowledgeSchemaVersion]);
  assert.equal(result.after.counts.live_passage_terms, 0);
  assert.equal(result.after.counts.workflow_source_blobs, 2);
  run(snapshot, ['reconcile-upgrade', data, copy]);
  const upgraded = new KnowledgeStore(file, true);
  try {
    assert.deepEqual(upgraded.retrieve(edition.vault.id, 'tuner Bravo'), oldEvidence);
    assert.deepEqual(upgraded.workflowCardSource(workflowVault.id, id), oldArchive);
  }
  finally { upgraded.close(); }
});

test('a 1.0.20 data folder gains host grants and terminal proposals without losing existing changes', (t) => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), 'v34-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const data = join(root, 'data');
  const copy = join(root, 'backup');
  const web = join(data, 'web');
  mkdirSync(web, { recursive: true });
  const file = join(web, 'web.sqlite');
  new WebStore(file).close();
  const projectChanges = readFileSync('apps/adapter/migrations/022_assistant_project_folders.sql', 'utf8');
  const oldProposals = projectChanges.slice(projectChanges.indexOf('CREATE TABLE assistant_project_changes'));
  const insert = "INSERT INTO assistant_project_changes VALUES (?, 'main', 1, 'synthetic', ?, ?, 'pending', '[]', 1, ?)";
  const proposals = [
    ['existing-workflow', 'workflow', 'local', null],
    ['existing-helper', 'helper', 'remote', '{"synthetic":true}'],
  ] as const;
  {
    using db = new DatabaseSync(file);
    restoreProjectGrantsSchema(db);
    db.exec(`DROP TABLE host_grant_uses; DROP TABLE host_grants; DROP TABLE assistant_project_changes;
      ${oldProposals}
      ALTER TABLE assistant_project_changes ADD COLUMN regeneration TEXT;
      PRAGMA user_version=34;`);
    const statement = db.prepare(insert);
    for (const proposal of proposals) statement.run(...proposal);
    assert.throws(() => statement.run('new-terminal', 'terminal', 'local', null), /CHECK constraint failed/);
  }
  backup(data, copy);
  const { before, after } = JSON.parse(migrate(data))['web/web.sqlite'];
  assert.deepEqual([before.userVersion, after.userVersion], [34, webLedgerVersion]);
  assert.equal(after.counts.host_grants, 0);
  assert.equal(after.counts.web_routed_messages, 0);
  assert.equal(after.counts.host_grant_uses, 0);
  run(snapshot, ['reconcile-upgrade', data, copy]);
  {
    using db = new DatabaseSync(file);
    const select = db.prepare('SELECT id, source, origin, regeneration FROM assistant_project_changes ORDER BY source DESC');
    assert.deepEqual(select.all().map(row => Object.values(row)), proposals);
    db.prepare(insert).run('new-terminal', 'terminal', 'local', null);
    assert.equal(db.prepare("SELECT source FROM assistant_project_changes WHERE id='new-terminal'").get()?.source, 'terminal');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  }
  const repeated = JSON.parse(migrate(data))['web/web.sqlite'];
  assert.deepEqual(repeated.before, repeated.after);
});

const v8Session = '11111111-1111-4111-8111-111111111111';
const v10Reference = { id: '22222222-2222-4222-8222-222222222222', revision: 'synthetic-revision',
  path: 'C:\\Synthetic-OEP\\sample.txt', name: 'sample.txt', directory: false, mime: 'text/plain',
  identity: { key: ['synthetic'], size: 0 }, hash: 'd'.repeat(64), classification: 'confidential' as const, createdAt: 1 };

function seedV8(data: string, names = ['web', 'telegram-chat', 'knowledge', 'telegram', 'runs']) {
  const web = join(data, 'web');
  mkdirSync(web, { recursive: true });
  for (const name of names) {
    using db = new DatabaseSync(join(web, name + '.sqlite'));
    db.exec(readFileSync(new URL('../fixtures/upgrade/oep-0.7.0-' + name + '.sql', import.meta.url), 'utf8'));
  }
  return join(web, 'web.sqlite');
}

function seedV090(data: string) {
  const web = join(data, 'web');
  mkdirSync(web, { recursive: true });
  for (const name of ['web', 'knowledge']) {
    using db = new DatabaseSync(join(web, name + '.sqlite'));
    db.exec(readFileSync(new URL('../fixtures/upgrade/oep-0.9.0-' + name + '.sql', import.meta.url), 'utf8'));
  }
  return { central: join(web, 'web.sqlite'), knowledge: join(web, 'knowledge.sqlite') };
}

test('0.9.0 and Web v13 reconcile Web and Knowledge with data intact and migrations idempotent', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'oep-010-upgrade-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const prior of [12, 13]) {
    const data = join(root, String(prior), 'data');
    const copy = join(root, String(prior), 'backup');
    const { central, knowledge } = seedV090(data);
    const modelNote = { mappedModel: 'synthetic-provider-model', note: 'Synthetic model owner note' };
    if (prior === 13) {
      using db = new DatabaseSync(central);
      const sql = readFileSync('apps/adapter/migrations/013_model_notes.sql', 'utf8');
      db.exec(sql);
      db.exec(sql);
      db.prepare('INSERT INTO web_model_notes VALUES (?, ?, ?)').run('integration-fixture', modelNote.mappedModel, modelNote.note);
      db.exec('PRAGMA user_version=13');
    }
    backup(data, copy);
    const first = JSON.parse(migrate(data));
    const second = JSON.parse(migrate(data));
    const web = first['web/web.sqlite'];
    const kb = first['web/knowledge.sqlite'];
    assert.deepEqual([web.before.userVersion, web.after.userVersion], [prior, webLedgerVersion]);
    assert.deepEqual([kb.before.userVersion, kb.after.userVersion], [3, knowledgeSchemaVersion]);
    assert.equal(Object.hasOwn(web.before.counts, 'web_model_notes'), prior === 13);
    assert.equal(web.after.counts.web_model_notes, Number(prior === 13));
    for (const table of [...allowedEmptyTables('webV14Empty'), ...allowedEmptyTables('webV15Empty'), ...allowedEmptyTables('webV16Empty'), ...allowedEmptyTables('webV17Empty'), ...allowedEmptyTables('webV18Empty'), ...allowedEmptyTables('webV19Empty')]) {
      assert.equal(Object.hasOwn(web.before.counts, table), false);
      assert.equal(web.after.counts[table], 0);
    }
    assert.equal(Object.hasOwn(kb.before.counts, 'published_imports'), false);
    assert.equal(kb.after.counts.published_imports, 0);
    assert.equal(Object.hasOwn(kb.before.counts, 'review_card_decisions'), false);
    assert.equal(kb.after.counts.review_card_decisions, 0);
    for (const table of ['bi_conversion_revisions', 'stale_bi_reviews', 'knowledge_introductions', 'bi_working_deletions', 'stale_bi_working_reviews']) {
      assert.equal(Object.hasOwn(kb.before.counts, table), false);
      assert.equal(kb.after.counts[table], 0);
    }
    assert.equal(kb.after.counts.publications, 1);
    assert.deepEqual(second, {
      'web/web.sqlite': { before: web.after, after: web.after },
      'web/knowledge.sqlite': { before: kb.after, after: kb.after },
    });
    run(snapshot, ['reconcile-upgrade', data, copy]);
    const store = new WebStore(central);
    try {
      assert.deepEqual(store.modelNotes(['integration-fixture']), prior === 13 ? { 'integration-fixture': modelNote } : {});
      assert.equal(store.annotations('09000000-0000-4000-8000-000000000001')[0].note, 'Synthetic 0.9.0 owner note');
    } finally { store.close(); }
    const reader = new KnowledgeStore(knowledge, true);
    try { assert.equal(reader.overview()[0].id, 'synthetic-bench'); }
    finally { reader.close(); }
  }
});

test('standalone Share v15 and Workflow v16 reconcile and preserve existing data', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'oep-preview-upgrade-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const prior of [15, 16]) {
    const data = join(root, String(prior), 'data');
    const copy = join(root, String(prior), 'backup');
    const { central } = seedV090(data);
    {
      using db = new DatabaseSync(central);
      const apply = (name: string) => db.exec(readFileSync('apps/adapter/migrations/' + name + '.sql', 'utf8'));
      apply('013_model_notes');
      apply('014_capabilities');
      if (prior === 15) {
        apply('017_share_installations');
        db.prepare('INSERT INTO share_installations VALUES (?,?,?,?,?,?,?,0)')
          .run('synthetic', 'synthetic/fixture', 'synthetic/fixture@1.0.0', 'workflow', 'source-digest', 'fixture', 'local-digest');
      } else {
        apply('015_workflow_runs');
        apply('016_workflow_forms');
        db.prepare('INSERT INTO workflow_settings VALUES (?,?)').run('synthetic/fixture', '{"limit":2}');
      }
      db.exec('PRAGMA user_version=' + prior);
    }
    backup(data, copy);
    const { before, after } = JSON.parse(migrate(data))['web/web.sqlite'];
    assert.deepEqual([before.userVersion, after.userVersion], [prior, webLedgerVersion]);
    const preserved = prior === 15 ? 'share_installations' : 'workflow_settings';
    assert.deepEqual([before.counts[preserved], after.counts[preserved]], [1, 1]);
    const additions = [...(prior === 15 ? [...allowedEmptyTables('webV15Empty'), ...allowedEmptyTables('webV16Empty')]
      : allowedEmptyTables('webV17Empty')), ...allowedEmptyTables('webV18Empty'), ...allowedEmptyTables('webV19Empty')];
    for (const table of additions) {
      assert.equal(Object.hasOwn(before.counts, table), false);
      assert.equal(after.counts[table], 0);
    }
    run(snapshot, ['reconcile-upgrade', data, copy]);
  }
});

test('mid-migration failures roll back the 0.10 schema changes and permit a clean retry', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'oep-010-rollback-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { central, knowledge } = seedV090(root);
  {
    using db = new DatabaseSync(central);
    db.exec('CREATE TABLE workspace_mcp_overrides (obstruction INTEGER)');
  }
  {
    using db = new DatabaseSync(knowledge);
    db.exec('ALTER TABLE review_provenance RENAME TO obstructed_review_provenance');
  }
  assert.throws(() => new WebStore(central), /workspace_mcp_overrides already exists/);
  assert.throws(() => new KnowledgeStore(knowledge), /no such table: review_provenance/);
  {
    using db = new DatabaseSync(central);
    assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 12);
    for (const table of [...allowedEmptyTables('webV13Empty'), ...allowedEmptyTables('webV14Empty'),
      ...allowedEmptyTables('webV15Empty'), ...allowedEmptyTables('webV16Empty'), ...allowedEmptyTables('webV17Empty'), ...allowedEmptyTables('webV18Empty'), ...allowedEmptyTables('webV19Empty')]) {
      assert.equal(Boolean(db.prepare('SELECT name FROM sqlite_schema WHERE name=?').get(table)), table === 'workspace_mcp_overrides');
    }
    assert.equal(db.prepare('SELECT note FROM web_message_annotations').get()?.note, 'Synthetic 0.9.0 owner note');
    db.exec('DROP TABLE workspace_mcp_overrides');
  }
  {
    using db = new DatabaseSync(knowledge);
    assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 3);
    assert.equal(db.prepare("SELECT name FROM sqlite_schema WHERE name='published_imports'").get(), undefined);
    assert.equal(db.prepare("SELECT name FROM sqlite_schema WHERE name='review_card_decisions'").get(), undefined);
    assert.equal(db.prepare('SELECT vault FROM publications').get()?.vault, 'synthetic-bench');
    db.exec('ALTER TABLE obstructed_review_provenance RENAME TO review_provenance');
  }
  const result = JSON.parse(migrate(root));
  assert.equal(result['web/web.sqlite'].after.userVersion, webLedgerVersion);
  assert.equal(result['web/knowledge.sqlite'].after.userVersion, knowledgeSchemaVersion);
});

test('0.7.0 and the intermediate ledgers reconcile and remain stable on the second run', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'oep-integration-upgrade-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [state, prior, model, references] of [
    ['base', 8, false, false], ['models', 9, true, false], ['references', 10, false, true], ['combined', 10, true, true],
    ['integrated', 11, true, true], ['plugins', 12, true, true],
  ] as const) {
    const data = join(root, state, 'data');
    const copy = join(root, state, 'backup');
    const file = seedV8(data);
    {
      using db = new DatabaseSync(file);
      if (model) {
        migrateAgentModelSources(db);
        migrateAgentModelSources(db);
        db.exec("INSERT INTO agent_model_sources VALUES ('main','codex_cli');");
      }
      if (references) {
        migrateReferences(db);
        migrateReferences(db);
        new ReferenceLedger(db, (work) => work()).add(v8Session, [v10Reference]);
      }
      if (prior === 12) migratePlugins(db);
      db.exec(`PRAGMA user_version=${prior}`);
    }
    backup(data, copy);
    const first = JSON.parse(migrate(data));
    const second = JSON.parse(migrate(data));
    const versions = { web: [prior, webLedgerVersion], 'telegram-chat': [3, 3], knowledge: [3, knowledgeSchemaVersion], telegram: [2, 3], runs: [1, 1] };
    for (const [store, expected] of Object.entries(versions)) {
      const name = `web/${store}.sqlite`;
      const { before, after } = first[name];
      assert.deepEqual([before.userVersion, after.userVersion], expected);
      assert.deepEqual(second[name], { before: after, after });
    }
    assert.equal(first['web/web.sqlite'].after.counts.agent_model_sources, Number(model));
    assert.equal(first['web/web.sqlite'].after.counts.local_references, Number(references));
    for (const introduced of [12, 13, 14, 15, 16, 17, 18, 19, 21, 22, 23, 24, 26, 27, 28, 29, 30, 31, 33, 34, 35]) {
      for (const table of allowedEmptyTables(`webV${introduced}Empty`)) {
        assert.equal(Object.hasOwn(first['web/web.sqlite'].before.counts, table), prior >= introduced);
        assert.equal(first['web/web.sqlite'].after.counts[table], 0);
      }
    }
    run(snapshot, ['reconcile-upgrade', data, copy]);
    const store = new WebStore(file);
    try {
      assert.equal(store.agentModelSource('main'), model ? 'codex_cli' : 'gateway');
      assert.equal(store.annotations(v8Session)[0].note, 'Synthetic owner note');
      assert.deepEqual(store.references?.get(v8Session, v10Reference.id), references ? v10Reference : undefined);
    } finally { store.close(); }
  }
});

test('Project settings reconcile from Web v23 and v25 and restore the original snapshot', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'oep-project-upgrade-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const prior of [23, 25]) {
    const data = join(root, `v${prior}`);
    const copy = join(root, `backup-v${prior}`);
    const restored = join(root, `restored-v${prior}`);
    mkdirSync(data);
    const file = join(data, 'web.sqlite');
    new WebStore(file).close();
    {
      using db = new DatabaseSync(file);
      restoreCursorHelperSchema(db, prior >= 24);
      restoreProjectGrantsSchema(db);
      db.exec(`DROP TABLE attention_seen; DROP TABLE attention_observed; DROP TABLE attention_preferences; DROP TABLE web_project_settings;
        DROP TABLE assistant_project_locations; DROP TABLE kb_git_editions; DROP TABLE kb_git_subscriptions; DROP TABLE kb_git_publishers; DROP TABLE kb_git_signer;
        DROP TABLE agent_task_conversations; DROP TABLE scheduled_agent_occurrences; DROP TABLE scheduled_agent_tasks;
        DROP TABLE plugin_events; DROP TABLE plugin_event_admissions; DROP TABLE plugin_mailbox_settings;
        DROP TABLE plugin_intakes; DROP TABLE assistant_project_handovers;
        ALTER TABLE assistant_project_folders DROP COLUMN test_command;
        ALTER TABLE assistant_project_folders DROP COLUMN default_branch;
        ALTER TABLE assistant_project_changes DROP COLUMN regeneration;
        INSERT INTO assistant_project_folders VALUES ('main','synthetic','synthetic','1:2:3','public','review','write',1);
        INSERT INTO assistant_project_grants VALUES ('synthetic','synthetic-profile','S-1-15-2-1-2-3-4-5-6-7',NULL,NULL);
        INSERT INTO external_helper_settings VALUES ('claude_code',1,1,1,2);
        PRAGMA user_version=${prior};`);
      if (prior === 23) db.exec('DROP TABLE agent_workbook_settings');
      else db.exec(`INSERT INTO agent_workbook_settings VALUES ('main',0);
        INSERT INTO external_helper_limits VALUES ('claude_code',240,12)`);
    }
    backup(data, copy);
    const { before, after } = JSON.parse(migrate(data))['web.sqlite'];
    assert.deepEqual([before.userVersion, after.userVersion], [prior, webLedgerVersion]);
    assert.equal(after.counts.assistant_project_folders, 1);
    assert.equal(after.counts.assistant_project_handovers, 0);
    run(snapshot, ['reconcile-upgrade', data, copy]);
    {
      using db = new DatabaseSync(file, { readOnly: true });
      const binding = db.prepare('SELECT agent_id, identity, test_command, default_branch FROM assistant_project_folders').get()!;
      assert.deepEqual(Object.values(binding), ['main', '1:2:3', null, null]);
      const grant = db.prepare('SELECT path, identity FROM assistant_project_grants').get()!;
      assert.deepEqual(Object.values(grant), ['synthetic', '1:2:3']);
      assert.equal(db.prepare("SELECT enabled FROM agent_workbook_settings WHERE agent_id='main'").get()?.enabled,
        prior === 25 ? 0 : undefined);
      assert.equal(db.prepare("SELECT timeout_seconds FROM external_helper_limits WHERE provider='claude_code'").get()?.timeout_seconds,
        prior === 25 ? 240 : undefined);
    }
    cpSync(copy, restored, { recursive: true });
    run(snapshot, ['reconcile-restore', restored, join(copy, 'backup.manifest.json')]);
    const restoredFile = join(restored, 'web.sqlite');
    assert.deepEqual(readFileSync(restoredFile), readFileSync(join(copy, 'web.sqlite')));
    using db = new DatabaseSync(restoredFile, { readOnly: true });
    assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, prior);
    assert.equal(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='assistant_project_handovers'").get(), undefined);
  }
});

test('Web v18 rolls back partial card table creation and upgrades cleanly from the preceding version', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'oep-card-rollback-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const data = join(root, 'data');
  const copy = join(root, 'backup');
  const file = seedV8(data);
  migrate(data);
  {
    using db = new DatabaseSync(file);
    db.exec(`DROP TABLE attention_seen; DROP TABLE attention_observed; DROP TABLE attention_preferences; DROP TABLE web_project_settings;
      DROP TABLE assistant_project_locations; DROP TABLE kb_git_editions; DROP TABLE kb_git_subscriptions; DROP TABLE kb_git_publishers; DROP TABLE kb_git_signer;
      DROP TABLE agent_task_conversations; DROP TABLE scheduled_agent_occurrences; DROP TABLE scheduled_agent_tasks;
      DROP TABLE plugin_events; DROP TABLE plugin_event_admissions; DROP TABLE plugin_mailbox_settings;
      DROP TABLE plugin_intakes; DROP TABLE agent_workbook_settings; DROP TABLE external_helper_limits; DROP TABLE assistant_project_handovers;
      DROP TABLE web_confidential_sessions; DROP TABLE web_tool_audit; DROP TABLE gateway_search_settings; DROP TABLE agent_web_settings;
      DROP TABLE assistant_project_changes; DROP TABLE assistant_project_grants; DROP TABLE assistant_project_folders;
      DROP TABLE agent_delegation_settings; DROP TABLE skill_revisions; DROP TABLE workflow_revisions;
      DROP TABLE business_card_history; DROP TABLE business_card_proposals; DROP TABLE business_card_people;
      DROP TABLE external_confirmations; DROP TABLE external_snapshots; DROP TABLE external_sources;
      DROP TABLE external_helper_settings; DROP TABLE agent_model_sources;
      PRAGMA user_version=17; CREATE TABLE business_card_history (obstruction INTEGER);`);
    migrateExternalHelpers(db);
    migrateAgentModelSources(db);
  }
  assert.throws(() => new WebStore(file), /business_card_history already exists/);
  {
    using db = new DatabaseSync(file);
    assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 17);
    for (const table of [...allowedEmptyTables('webV18Empty'), ...allowedEmptyTables('webV19Empty')]) {
      assert.equal(Boolean(db.prepare('SELECT name FROM sqlite_schema WHERE name=?').get(table)), table === 'business_card_history');
    }
    assert.equal(db.prepare('SELECT note FROM web_message_annotations').get()?.note, 'Synthetic owner note');
    db.exec('DROP TABLE business_card_history');
  }
  backup(data, copy);
  const result = JSON.parse(migrate(data))['web/web.sqlite'];
  assert.deepEqual([result.before.userVersion, result.after.userVersion], [17, webLedgerVersion]);
  for (const table of [...allowedEmptyTables('webV18Empty'), ...allowedEmptyTables('webV19Empty')]) assert.equal(result.after.counts[table], 0);
  run(snapshot, ['reconcile-upgrade', data, copy]);
});

test('Web v31 helper settings, limits, snapshots and Cursor sources move to the Gemini CLI schema intact', (t) => {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), 'oep-gemini-upgrade-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const data = join(root, 'data');
  const copy = join(root, 'backup');
  mkdirSync(data);
  const file = join(data, 'web.sqlite');
  const session = '09000000-0000-4000-8000-000000000032';
  const fresh = new WebStore(file);
  fresh.createSession({ project: 'default', id: session, upstreamID: 'synthetic', createdAt: 1, agent: 'inspector', alias: 'synthetic' });
  fresh.close();
  {
    using db = new DatabaseSync(file);
    // Web v31 has the Cursor Agent tables (020) and the helper limits (024).
    db.exec(`DROP TABLE attention_seen; DROP TABLE attention_observed; DROP TABLE attention_preferences; DROP TABLE web_project_settings;`);
    restoreCursorHelperSchema(db, true);
    restoreProjectGrantsSchema(db);
    db.exec(`INSERT INTO external_helper_settings VALUES ('cursor_agent',1,1,0,4);
      INSERT INTO external_helper_settings VALUES ('claude_code',1,0,1,3);
      INSERT INTO external_helper_limits VALUES ('cursor_agent',300,NULL);
      INSERT INTO external_helper_limits VALUES ('claude_code',240,12);
      INSERT INTO agent_model_sources VALUES ('main','cursor_agent');
      INSERT INTO external_snapshots VALUES ('cursor-snapshot','${session}','cursor-parent','cursor_agent',4,printf('%064d',0),'{}',X'AB',1);
      PRAGMA user_version=31;`);
    assert.throws(() => db.exec("INSERT INTO external_helper_settings VALUES ('gemini_cli',0,0,0,1)"), /CHECK constraint failed/);
  }
  backup(data, copy);
  const { before, after } = JSON.parse(migrate(data))['web.sqlite'];
  assert.deepEqual([before.userVersion, after.userVersion], [31, webLedgerVersion]);
  for (const table of [...allowedEmptyTables('webV33Empty'), ...allowedEmptyTables('webV34Empty')]) {
    assert.equal(Object.hasOwn(before.counts, table), false);
    assert.equal(after.counts[table], 0);
  }
  for (const [table, count] of Object.entries({ external_helper_settings: 2, external_helper_limits: 2, external_snapshots: 1,
    agent_model_sources: 1 })) {
    assert.deepEqual([before.counts[table], after.counts[table]], [count, count], table);
  }
  run(snapshot, ['reconcile-upgrade', data, copy]);
  const store = new WebStore(file);
  try {
    assert.equal(store.agentModelSource('main'), 'cursor_agent');
    assert.deepEqual([store.external.settings('cursor_agent').revision, store.external.settings('cursor_agent').timeoutSeconds], [4, 300]);
    assert.equal(store.external.settings('claude_code').maxTurns, 12);
    const gemini = store.external.saveSettings({ ...store.external.settings('gemini_cli'), enabled: true, timeoutSeconds: 60 });
    assert.deepEqual([gemini.enabled, gemini.timeoutSeconds, gemini.maxTurns], [true, 60, undefined]);
  } finally { store.close(); }
  using db = new DatabaseSync(file);
  db.exec("INSERT INTO agent_model_sources VALUES ('bi','gemini_cli')");
  db.exec(`INSERT INTO external_snapshots VALUES ('gemini-snapshot','${session}','gemini-parent','gemini_cli',2,printf('%064d',0),'{}',X'CD',2)`);
  assert.throws(() => db.exec("INSERT INTO external_helper_limits VALUES ('gemini_cli',60,5) ON CONFLICT(provider) DO UPDATE SET max_turns=5"),
    /CHECK constraint failed/);
  assert.equal(db.prepare("SELECT hex(content) AS content FROM external_snapshots WHERE id='cursor-snapshot'").get()?.content, 'AB');
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  assert.equal(db.prepare("SELECT count(*) AS total FROM sqlite_schema WHERE name LIKE 'old_%'").get()?.total, 0);
  db.exec("DELETE FROM external_snapshots WHERE id='gemini-snapshot'; DELETE FROM agent_model_sources WHERE agent_id='bi'");
  db.close();
  const repeated = JSON.parse(migrate(data))['web.sqlite'];
  assert.equal(repeated.after.userVersion, webLedgerVersion);
  assert.deepEqual(repeated.before, repeated.after);
});

test('Web v22 preserves legacy helper rows from release schemas and the capability revisions schema', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'oep-cursor-upgrade-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const migrations = ['013_model_notes', '014_capabilities', '015_workflow_runs', '016_workflow_forms',
    '017_share_installations', '018_business_cards', '019_capability_revisions'];
  const workflow = 'fixture/inspection@1.0.0';
  const revision = 'fixture/inspection@1.0.1';
  const definition = (id: string) => {
    const description = 'Synthetic inspection.';
    const steps = [{ capability: 'oep/value@1.0.0', inputs: { value: { source: 'fixed', value: 'INSPECTION-17' } } }];
    return JSON.stringify({ id, description, steps, parameters: [], definition: { metadata: { identity: id }, description, steps } });
  };
  for (const prior of [12, 14, 18, 19]) {
    const data = join(root, String(prior), 'data');
    const copy = join(root, String(prior), 'backup');
    const { central } = seedV090(data);
    {
      using db = new DatabaseSync(central);
      for (const migration of migrations.slice(0, prior - 12)) {
        db.exec(readFileSync('apps/adapter/migrations/' + migration + '.sql', 'utf8'));
      }
      if (prior >= 14) db.prepare('INSERT INTO imported_workflows VALUES (?,?)').run(workflow, definition(workflow));
      if (prior === 19) {
        db.prepare('INSERT INTO imported_workflows VALUES (?,?)').run(revision, definition(revision));
        db.prepare('INSERT INTO workflow_revisions VALUES (?,?,0)').run(revision, workflow);
      }
      db.exec(`PRAGMA user_version=${prior};
        INSERT INTO external_helper_settings VALUES ('codex_cli',1,1,0,7);
        INSERT INTO external_helper_settings VALUES ('claude_code',1,0,1,5);
        INSERT INTO agent_model_sources VALUES ('main','claude_code');
        INSERT INTO agent_work_items (id,agent_id,source,source_key,effect_class,state,enqueued_at,ready_at,payload)
          VALUES ('cursor-upgrade-work','bi','delegation','cursor-upgrade-delegation','write','queued',1,1,'{}');
        INSERT INTO delegations (id,work_id,parent_store,parent_session_id,parent_run_id,target_agent_id,
          request_key,request_hash,status,reserved_requests,reserved_tools,reserved_ms,created_at,destination)
          VALUES ('cursor-upgrade-delegation','cursor-upgrade-work','web','09000000-0000-4000-8000-000000000001',
            'old-parent','bi','old-request',printf('%064d',0),'queued',1,1,1000,1,'{}');
        INSERT INTO external_snapshots VALUES ('old-snapshot','09000000-0000-4000-8000-000000000001',
          'old-parent','claude_code',5,printf('%064d',0),'{}',X'AB',1);
        INSERT INTO external_confirmations VALUES ('cursor-upgrade-delegation','old-snapshot',1000,
          '11111111-1111-4111-8111-111111111111','confirmed',2);`);
    }
    if (prior === 19) {
      {
        using db = new DatabaseSync(central);
        db.exec('CREATE TABLE old_external_snapshots (obstruction INTEGER)');
      }
      assert.throws(() => new WebStore(central), /already another table or index with this name: old_external_snapshots/);
      {
        using db = new DatabaseSync(central);
        assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 19);
        assert.equal(db.prepare("SELECT revision FROM external_helper_settings WHERE provider='codex_cli'").get()?.revision, 7);
        assert.equal(db.prepare('SELECT snapshot_id FROM external_confirmations').get()?.snapshot_id, 'old-snapshot');
        assert.equal(db.prepare('SELECT base_id FROM workflow_revisions').get()?.base_id, workflow);
        assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
        db.exec('DROP TABLE old_external_snapshots');
      }
    }
    backup(data, copy);
    const { before, after } = JSON.parse(migrate(data))['web/web.sqlite'];
    assert.deepEqual([before.userVersion, after.userVersion], [prior, webLedgerVersion]);
    for (const [table, count] of Object.entries({ external_helper_settings: 2, external_snapshots: 1,
      external_confirmations: 1, agent_model_sources: 1 })) {
      assert.deepEqual([before.counts[table], after.counts[table]], [count, count]);
    }
    assert.equal(before.counts.imported_workflows, prior === 19 ? 2 : prior >= 14 ? 1 : undefined);
    assert.equal(after.counts.imported_workflows, prior === 19 ? 2 : Number(prior >= 14));
    assert.deepEqual([before.counts.skill_revisions, after.counts.skill_revisions], [prior === 19 ? 0 : undefined, 0]);
    assert.deepEqual([before.counts.workflow_revisions, after.counts.workflow_revisions], [prior === 19 ? 1 : undefined, Number(prior === 19)]);
    run(snapshot, ['reconcile-upgrade', data, copy]);
    const store = new WebStore(central);
    try {
      assert.equal(store.agentModelSource('main'), 'claude_code');
      assert.equal(store.external.settings('codex_cli').revision, 7);
      assert.equal(store.external.settings('cursor_agent').enabled, false);
    } finally { store.close(); }
    using db = new DatabaseSync(central);
    // The legacy terms column is carried over unchanged, though OEP no longer reads it.
    assert.equal(db.prepare("SELECT terms_confirmed FROM external_helper_settings WHERE provider='claude_code'").get()?.terms_confirmed, 1);
    assert.equal(db.prepare('SELECT hex(content) FROM external_snapshots').get()?.['hex(content)'], 'AB');
    assert.equal(db.prepare('SELECT snapshot_id FROM external_confirmations').get()?.snapshot_id, 'old-snapshot');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    const repeated = JSON.parse(migrate(data))['web/web.sqlite'];
    assert.deepEqual(repeated, { before: after, after });
    if (prior === 19) {
      db.exec("UPDATE external_snapshots SET content=X'CD' WHERE id='old-snapshot'");
      run(snapshot, ['reconcile-upgrade', data, copy], /external_snapshots.*既有欄位、資料列或工作狀態不符/);
    }
  }
});

test('1.0.1 through 1.0.5 migrate and restore exact Web and Knowledge schemas', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'oep-release-schema-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const migrations = ['013_model_notes', '014_capabilities', '015_workflow_runs', '016_workflow_forms',
    '017_share_installations', '018_business_cards'];
  const newWebTables = ['agent_delegation_settings', 'assistant_project_folders',
    'assistant_project_grants', 'assistant_project_changes'];
  for (const [release, priorWeb] of [['1.0.1', 18], ['1.0.2', 20], ['1.0.3', 20], ['1.0.4', 20], ['1.0.5', 20]] as const) {
    const data = join(root, release, 'data');
    const copy = join(root, release, 'backup');
    const { central, knowledge } = seedV090(data);
    {
      using db = new DatabaseSync(central);
      for (const migration of migrations) {
        db.exec(readFileSync('apps/adapter/migrations/' + migration + '.sql', 'utf8'));
      }
      if (priorWeb === 20) {
        db.exec(readFileSync('apps/adapter/migrations/019_capability_revisions.sql', 'utf8'));
        migrateCursorAgent(db);
      }
      db.exec('PRAGMA user_version=' + priorWeb);
    }
    {
      using db = new DatabaseSync(knowledge);
      db.exec(`CREATE TABLE published_imports (
        publication INTEGER PRIMARY KEY REFERENCES publications(id), source TEXT NOT NULL
      ) STRICT;
      INSERT INTO published_imports SELECT id, 'synthetic-release-import' FROM publications;
      PRAGMA user_version=4;`);
    }
    backup(data, copy);
    const name = 'web/web.sqlite';
    const knowledgeName = 'web/knowledge.sqlite';
    const first = JSON.parse(migrate(data));
    const web = first[name];
    const kb = first[knowledgeName];
    assert.deepEqual([web.before.userVersion, web.after.userVersion], [priorWeb, webLedgerVersion], release);
    assert.deepEqual([kb.before.userVersion, kb.after.userVersion], [4, knowledgeSchemaVersion], release);
    for (const table of newWebTables) {
      assert.equal(Object.hasOwn(web.before.counts, table), false, release);
      assert.equal(web.after.counts[table], 0, release);
    }
    assert.equal(Object.hasOwn(kb.before.counts, 'review_card_decisions'), false, release);
    assert.equal(kb.after.counts.review_card_decisions, 0, release);
    assert.deepEqual([kb.before.counts.published_imports, kb.after.counts.published_imports], [1, 1], release);
    assert.deepEqual(JSON.parse(migrate(data)), {
      [name]: { before: web.after, after: web.after },
      [knowledgeName]: { before: kb.after, after: kb.after },
    });
    run(snapshot, ['reconcile-upgrade', data, copy]);

    run(snapshot, ['reconcile-restore', data, join(copy, 'backup.manifest.json')], /回復比對失敗/);
    cpSync(join(copy, 'web'), join(data, 'web'), { recursive: true });
    run(snapshot, ['reconcile-restore', data, join(copy, 'backup.manifest.json')]);
    assert.deepEqual(JSON.parse(migrate(data)), first, release);
  }
});

test('OAuth credential references and protected token files follow the snapshot rules during migration', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'oep-oauth-snapshot-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const data = join(root, 'data');
  const copy = join(root, 'backup');
  const names = join(root, 'names.json');
  const file = seedV8(data, ['web']);
  const dynamicId = 'ab'.repeat(16);
  {
    using db = new DatabaseSync(file);
    const save = db.prepare('INSERT INTO mcp_servers VALUES (?,?,1,1)');
    for (const [id, client] of [[fixtureMcpId, 'static'], [dynamicId, 'dynamic']]) {
      save.run(id, JSON.stringify({ id, transport: 'remote', environment: [], oauth: { client, scopes: [] } }));
    }
  }
  const tokenPath = join('web', 'mcp-oauth', `${fixtureMcpId}.dpapi`);
  mkdirSync(join(data, 'web', 'mcp-oauth'));
  writeFileSync(join(data, tokenPath), 'Synthetic opaque OAuth state');
  run(snapshot, ['credentials', data, names]);
  assert.deepEqual(JSON.parse(readFileSync(names, 'utf8')), [mcpOAuthCredentialName(fixtureMcpId)]);
  backup(data, copy);
  assert.equal(existsSync(join(copy, tokenPath)), false);
  assert.equal(JSON.parse(migrate(data))['web/web.sqlite'].after.counts.mcp_servers, 2);
  run(snapshot, ['reconcile-upgrade', data, copy]);
  assert.equal(readFileSync(join(data, tokenPath), 'utf8'), 'Synthetic opaque OAuth state');
});

test('a failure in reference DDL rolls back both new Web steps and permits a clean retry', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'oep-integration-rollback-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = seedV8(root, ['web']);
  {
    using db = new DatabaseSync(file);
    db.exec('CREATE TABLE local_reference_audit (incompatible INTEGER)');
  }
  assert.throws(() => new WebStore(file), /no such column: reference_id/);
  {
    using db = new DatabaseSync(file);
    assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 8);
    assert.deepEqual(db.prepare(`SELECT name FROM sqlite_schema WHERE name='agent_model_sources' OR name LIKE 'local_reference%'
      ORDER BY name`).all().map(({ name }) => name), ['local_reference_audit']);
    assert.equal(db.prepare('SELECT note FROM web_message_annotations').get()?.note, 'Synthetic owner note');
    db.exec('DROP TABLE local_reference_audit');
  }
  assert.equal(JSON.parse(migrate(root))['web/web.sqlite'].after.userVersion, webLedgerVersion);
});

test('every web store table is accepted by the upgrade reconciliation allowlist', () => {
  mkdirSync('.phase0/tmp', { recursive: true });
  const root = mkdtempSync(join(process.cwd(), '.phase0/tmp', 'upgrade-allowlist-'));
  try {
    const file = join(root, 'web.sqlite');
    new WebStore(file).close();
    const db = new DatabaseSync(file, { readOnly: true });
    let tables: string[];
    try {
      tables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[])
        .map((row) => row.name);
    } finally { db.close(); }
    const allowed = new Set([...allowedEmptyTables('webAdditions'), ...allowedEmptyTables('webV3Empty'), ...allowedEmptyTables('webV5Empty'),
      ...allowedEmptyTables('webV6Empty'), ...allowedEmptyTables('webV7Empty'), ...allowedEmptyTables('webV8Empty'),
      ...allowedEmptyTables('webV9Empty'), ...allowedEmptyTables('webV10Empty'), ...allowedEmptyTables('webV12Empty'),
      ...allowedEmptyTables('webV13Empty'), ...allowedEmptyTables('webV14Empty'), ...allowedEmptyTables('webV15Empty'),
      ...allowedEmptyTables('webV16Empty'),
      ...allowedEmptyTables('webV17Empty'), ...allowedEmptyTables('webV18Empty'), ...allowedEmptyTables('webV19Empty'),
      ...allowedEmptyTables('webV21Empty'), ...allowedEmptyTables('webV22Empty'), ...allowedEmptyTables('webV23Empty'), ...allowedEmptyTables('webV24Empty'), ...allowedEmptyTables('webV26Empty'),
      ...allowedEmptyTables('webV27Empty'), ...allowedEmptyTables('webV28Empty'), ...allowedEmptyTables('webV29Empty'), ...allowedEmptyTables('webV30Empty'),
      ...allowedEmptyTables('webV31Empty'), ...allowedEmptyTables('webV33Empty'), ...allowedEmptyTables('webV34Empty'), ...allowedEmptyTables('webV35Empty'),
      ...allowedEmptyTables('webV37Empty'), ...allowedEmptyTables('webV38Empty'), ...allowedEmptyTables('webV39Empty'), ...allowedEmptyTables('webV40Empty'),
      ...allowedEmptyTables('webV41Empty'), ...allowedEmptyTables('webV43Empty'), ...allowedEmptyTables('webV44Empty'), ...allowedEmptyTables('webV45Empty'), ...allowedEmptyTables('webV46Empty'),
      ...allowedEmptyTables('webV48Empty'), ...allowedEmptyTables('webV49Empty'), 'assistant_project_computers', ...allowedEmptyTables('webV52Empty'),
      'channel_accounts', 'agent_workbook_settings', ...Object.keys(legacyAgentRows(undefined, root, false)), ...Object.keys(legacyScheduledRows(root))]);
    const missing = tables.filter((name) => !original.has(name) && !allowed.has(name));
    assert.deepEqual(missing, [], 'Register new Web tables for empty-table or seeded-data reconciliation');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('pre-model WebStore schema migrates from an actual old snapshot and reconciles', () => {
  const root = mkdtempSync(join(tmpdir(), 'oep-previous-schema-'));
  try {
    const data = join(root, 'data');
    const copy = join(root, 'backup');
    const file = join(data, 'web', 'web.sqlite');
    mkdirSync(join(data, 'web'), { recursive: true });
    {
      using db = new DatabaseSync(file);
      db.exec(readFileSync(new URL('../fixtures/upgrade/web-before-model-selection.sql', import.meta.url), 'utf8'));
    }
    backup(data, copy);
    const migration = JSON.parse(migrate(data))['web/web.sqlite'];
    for (const table of ['web_model_catalog', 'web_model_selection']) {
      assert.equal(Object.hasOwn(migration.before.counts, table), false);
      assert.equal(migration.after.counts[table], 0);
    }
    for (const table of [...allowedEmptyTables('webV12Empty'), ...allowedEmptyTables('webV13Empty'),
      ...allowedEmptyTables('webV14Empty'), ...allowedEmptyTables('webV15Empty'), ...allowedEmptyTables('webV16Empty'), ...allowedEmptyTables('webV17Empty'), ...allowedEmptyTables('webV18Empty'), ...allowedEmptyTables('webV19Empty')]) {
      assert.equal(Object.hasOwn(migration.before.counts, table), false);
      assert.equal(migration.after.counts[table], 0);
    }
    assert.equal(migration.before.counts.runs, 1);
    assert.equal(migration.before.counts.run_events, 1);
    assert.equal(migration.before.counts.web_sessions, 1);
    run(snapshot, ['reconcile-upgrade', data, copy]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('upgrade reconciliation compares plugin archive bytes and rejects unexpected plugin paths', () => {
  const root = mkdtempSync(join(tmpdir(), 'oep-plugin-upgrade-'));
  try {
    const data = join(root, 'data');
    const copy = join(root, 'backup');
    const packages = join(data, 'plugins', 'packages', 'oep.synthetic', '1.0.0');
    mkdirSync(packages, { recursive: true });
    const archive = join(packages, 'fixture.oepplugin');
    writeFileSync(archive, 'original archive bytes');
    backup(data, copy);
    run(snapshot, ['reconcile-upgrade', data, copy]);
    writeFileSync(archive, 'modified archive bytes');
    run(snapshot, ['reconcile-upgrade', data, copy], /fixture\.oepplugin.*SHA-256/);
    writeFileSync(archive, 'original archive bytes');
    writeFileSync(join(packages, 'unexpected.oepplugin'), 'extra archive bytes');
    run(snapshot, ['reconcile-upgrade', data, copy], /unexpected\.oepplugin.*未預期/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the slice 3b central fixture upgrades from v4 without changing accounts or admitting work', () => {
  const root = mkdtempSync(join(tmpdir(), 'oep-dispatcher-upgrade-'));
  try {
    const data = join(root, 'data');
    const copy = join(root, 'backup');
    const { web } = seedPhase3bFixture(data);
    const file = join(web, 'web.sqlite');
    {
      using db = new DatabaseSync(file);
      db.exec('PRAGMA foreign_keys=ON; BEGIN IMMEDIATE');
      migrateAgentLedger(db, file, false);
      migrateChannelAccounts(db);
      db.exec(`UPDATE channel_accounts SET state='disabled' WHERE id='telegram-main';
        PRAGMA user_version=4; COMMIT`);
    }
    backup(data, copy);
    const result = JSON.parse(migrate(data))['web/web.sqlite'];
    assert.equal(result.before.userVersion, 4);
    assert.equal(Object.hasOwn(result.before.counts, 'agent_work_items'), false);
    assert.equal(result.after.userVersion, webLedgerVersion);
    assert.equal(result.after.counts.agent_work_items, 0);
    run(snapshot, ['reconcile-upgrade', data, copy]);
    using db = new DatabaseSync(file);
    assert.equal(db.prepare("SELECT state FROM channel_accounts WHERE id='telegram-main'").get()?.state, 'disabled');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the v5 dispatcher fixture keeps historical work and owner budgets when adding delegation tables', () => {
  const root = mkdtempSync(join(tmpdir(), 'oep-delegation-upgrade-'));
  try {
    const data = join(root, 'data');
    const copy = join(root, 'backup');
    const { web } = seedPhase3bFixture(data);
    const file = join(web, 'web.sqlite');
    {
      using db = new DatabaseSync(file);
      db.exec('PRAGMA foreign_keys=ON; BEGIN IMMEDIATE');
      migrateAgentLedger(db, file, false);
      migrateChannelAccounts(db);
      db.exec(readFileSync(new URL('../fixtures/upgrade/phase3b-web-v5.sql', import.meta.url), 'utf8'));
      db.exec('COMMIT');
    }
    backup(data, copy);
    const result = JSON.parse(migrate(data))['web/web.sqlite'];
    assert.deepEqual([result.before.userVersion, result.after.userVersion], [5, webLedgerVersion]);
    assert.deepEqual([result.before.counts.agent_work_items, result.after.counts.agent_work_items], [1, 1]);
    for (const table of allowedEmptyTables('webV6Empty')) {
      assert.equal(Object.hasOwn(result.before.counts, table), false);
      assert.equal(result.after.counts[table], 0);
    }
    run(snapshot, ['reconcile-upgrade', data, copy]);
    using db = new DatabaseSync(file);
    assert.equal(db.prepare('SELECT queue_ms FROM delegation_budget_settings').get()?.queue_ms, 720000);
    db.exec('DROP INDEX delegations_parent_session');
    run(snapshot, ['reconcile-upgrade', data, copy], /【web\/web.sqlite】.*無法讀取 SQLite/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the v6 delegation fixture preserves internal receipts and starts external helpers unclassified and disabled', () => {
  const root = mkdtempSync(join(tmpdir(), 'oep-external-upgrade-'));
  try {
    const data = join(root, 'data');
    const copy = join(root, 'backup');
    const { web } = seedPhase3bFixture(data);
    const file = join(web, 'web.sqlite');
    {
      using db = new DatabaseSync(file);
      db.exec('PRAGMA foreign_keys=ON; BEGIN IMMEDIATE');
      migrateAgentLedger(db, file, false);
      migrateChannelAccounts(db);
      db.exec(readFileSync(new URL('../fixtures/upgrade/phase3b-web-v5.sql', import.meta.url), 'utf8'));
      migrateDelegations(db);
      db.exec(readFileSync(new URL('../fixtures/upgrade/phase3i-web-v6.sql', import.meta.url), 'utf8'));
      db.exec('COMMIT');
    }
    backup(data, copy);
    const { before, after } = JSON.parse(migrate(data))['web/web.sqlite'];
    assert.deepEqual([before.userVersion, after.userVersion], [6, webLedgerVersion]);
    assert.deepEqual([before.counts.delegations, after.counts.delegations], [1, 1]);
    for (const table of allowedEmptyTables('webV7Empty')) {
      assert.equal(Object.hasOwn(before.counts, table), false);
      assert.equal(after.counts[table], 0);
    }
    for (const table of allowedEmptyTables('webV8Empty')) {
      assert.equal(Object.hasOwn(before.counts, table), false);
      assert.equal(after.counts[table], 0);
    }
    for (const table of [...allowedEmptyTables('webV9Empty'), ...allowedEmptyTables('webV10Empty')]) {
      assert.equal(Object.hasOwn(before.counts, table), false);
      assert.equal(after.counts[table], 0);
    }
    run(snapshot, ['reconcile-upgrade', data, copy]);
    const store = new WebStore(file);
    try {
      assert.equal(store.external.settings('codex_cli').enabled, false);
      assert.equal(store.external.settings('claude_code').enabled, false);
      assert.deepEqual(store.agents().map(({ modelSource }) => modelSource), ['gateway', 'gateway']);
      assert.equal(store.external.workspace('legacy-default'), 'unclassified');
      assert.equal(store.delegations.get('synthetic-delegation')?.status, 'succeeded');
      const budget = store.delegations.budgets();
      assert.equal(budget.queueMs, 720_000);
      assert.equal(store.delegations.budgetChoice(budget), 'custom');
    } finally { store.close(); }
    using db = new DatabaseSync(file);
    db.exec('DROP INDEX external_snapshots_parent');
    run(snapshot, ['reconcile-upgrade', data, copy], /【web\/web.sqlite】.*無法讀取 SQLite/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('Phase 3B reconciles all pre-slice ledgers twice and rejects changed data', () => {
  const root = mkdtempSync(join(tmpdir(), 'oep-phase3b-upgrade-'));
  try {
    const data = join(root, 'data');
    const copy = join(root, 'backup');
    const { web, avatar, original, projection, artifact } = seedPhase3bFixture(data);
    backup(data, copy);
    const result = JSON.parse(migrate(data));
    const reconcile = (failure?: RegExp) => run(snapshot, ['reconcile-upgrade', data, copy], failure);
    const expectedVersions = { web: [2, webLedgerVersion], 'telegram-chat': [2, 3], knowledge: [1, knowledgeSchemaVersion], telegram: [1, 3] };
    for (const [name, versions] of Object.entries(expectedVersions)) {
      const { before, after } = result['web/' + name + '.sqlite'];
      assert.deepEqual([before.userVersion, after.userVersion], versions);
    }
    assert.ok(existsSync(join(web, 'agents/bi/model-work')));
    reconcile();
    {
      using db = new DatabaseSync(join(web, 'knowledge.sqlite'));
      db.exec('PRAGMA user_version=1');
      reconcile(/【web\/knowledge.sqlite】.*SQLite user_version 與新版不符/);
      db.exec(`PRAGMA user_version=${knowledgeSchemaVersion}`);
    }
    const repeat = JSON.parse(migrate(data));
    for (const { before, after } of Object.values(repeat) as { before: unknown; after: unknown }[]) {
      assert.deepEqual(after, before);
    }
    reconcile();

    using sessions = new DatabaseSync(join(web, 'web.sqlite'));
    const query = (sql: string) => sessions.prepare(sql).all().map((row) => Object.values(row));
    const assistant = query(`SELECT name, introduction, instructions, avatar, avatar_mime, default_model_id, reply_locale
      FROM agents WHERE id='main'`)[0];
    assert.deepEqual(assistant, ['Synthetic assistant', 'Synthetic introduction', 'Synthetic instructions',
      Uint8Array.from(avatar), 'image/png', null, 'zh-TW']);
    assert.deepEqual(query('SELECT alias FROM web_model_settings'), [['synthetic-secondary']]);
    assert.deepEqual(query('SELECT id, agent_id, relative_root, is_default FROM agent_workspaces ORDER BY id'),
      [['bi', 'bi', 'web/agents/bi', 1], ['legacy-default', 'main', 'web', 1], ['legacy-secondary', 'main', 'web/secondary', 0]]);
    assert.deepEqual(query('SELECT session_id, agent_id, workspace_id, origin FROM session_ownership ORDER BY session_id'),
      [['hidden', 'main', 'legacy-secondary', 'web'], ['visible', 'main', 'legacy-default', 'web']]);
    assert.deepEqual(query('SELECT * FROM agent_knowledge_reads ORDER BY agent_id'), [['bi', 'synthetic-bench'], ['main', 'synthetic-bench']]);
    assert.deepEqual(query('SELECT * FROM agent_write_targets'), [['bi', 'knowledge', 'synthetic-bench', 'proposal_only']]);
    assert.deepEqual(query('SELECT * FROM workspace_read_folders ORDER BY workspace_id'),
      [['legacy-default', join(data, 'external-default')], ['legacy-secondary', join(data, 'external-secondary')]]);
    assert.deepEqual(query('SELECT * FROM workspace_mcp_grants ORDER BY workspace_id'),
      [['legacy-default', fixtureMcpId], ['legacy-secondary', fixtureMcpId]]);
    assert.deepEqual(query('SELECT * FROM agent_capabilities'), [['main', 'mcp', fixtureMcpId, 0]]);
    assert.deepEqual(query('SELECT * FROM agent_trigger_settings ORDER BY agent_id'), [['bi', 1], ['main', 1]]);
    assert.deepEqual(query('SELECT * FROM file_classifications'), []);
    assert.deepEqual(query('SELECT * FROM agent_work_items'), []);
    sessions.exec('DROP INDEX agent_work_items_write_lease');
    reconcile(/【web\/web.sqlite】.*無法讀取 SQLite/);
    sessions.exec(`CREATE UNIQUE INDEX agent_work_items_write_lease ON agent_work_items(agent_id)
      WHERE effect_class = 'write' AND lease_id IS NOT NULL`);
    assert.deepEqual(query('SELECT id,agent_id,state,binding_revision FROM channel_accounts ORDER BY id'),
      [['telegram-bi', 'bi', 'unverified', 1], ['telegram-main', 'main', 'unverified', 1]]);
    sessions.exec("UPDATE channel_accounts SET agent_id='bi' WHERE id='telegram-main'");
    reconcile(/【web\/web.sqlite】.*channel_accounts/);
    sessions.exec("UPDATE channel_accounts SET agent_id='main' WHERE id='telegram-main'");
    const attachment = JSON.parse(String(query('SELECT record FROM attachments')[0][0]));
    assert.deepEqual(attachment.original, original);
    assert.deepEqual(attachment.projection, projection);
    assert.equal(JSON.parse(String(query("SELECT record FROM runs WHERE id='hidden-run'")[0][0])).artifacts[0].sha256, artifact.sha256);
    {
      using db = new DatabaseSync(join(web, 'telegram-chat.sqlite'), { readOnly: true });
      assert.deepEqual(db.prepare('SELECT * FROM session_ownership ORDER BY session_id').all().map((row) => Object.values(row)), [
        ['telegram-session', 'main', 'legacy-default', 'channel', 'telegram-main', 'topic:17', 1],
        ['unbound-session', 'main', 'legacy-default', 'channel', 'telegram-main', 'legacy-session:unbound-session', 1],
      ]);
    }
    {
      using db = new DatabaseSync(join(web, 'knowledge.sqlite'));
      assert.equal(db.prepare("SELECT status FROM reviews WHERE id='pending-bi'").get()?.status, 'pending');
      assert.equal(db.prepare('SELECT revision FROM publications').get()?.revision, 'gold.v2');
      assert.deepEqual(db.prepare('SELECT review_id,origin,source_key FROM review_provenance ORDER BY review_id').all()
        .map((row) => Object.values(row)), [['manual-bi', 'legacy', null], ['pending-bi', 'telegram', 'telegram-bi-10']]);
      assert.equal(db.prepare('SELECT review_id FROM bi_publication_ownership').get()?.review_id, 'manual-bi');
      assert.equal(db.prepare("SELECT origin FROM bi_job_ownership WHERE job_id='telegram-bi-10'").get()?.origin, 'telegram');
      db.exec("UPDATE review_provenance SET source_key='telegram-bi-11' WHERE review_id='pending-bi'");
      reconcile(/【web\/knowledge.sqlite】.*review_provenance/);
      migrate(data, /【web\/telegram.sqlite】.*BI 來源及審核歸屬檢查失敗/);
      db.exec("UPDATE review_provenance SET source_key='telegram-bi-10' WHERE review_id='pending-bi'");
    }
    {
      using spool = new DatabaseSync(join(web, 'telegram.sqlite'));
      const rows = (sql: string) => spool.prepare(sql).all().map((row) => Object.values(row));
      assert.deepEqual(rows('SELECT account_id,checkpoint FROM channel_cursors ORDER BY account_id'),
        [['telegram-bi', '11'], ['telegram-main', '8']]);
      assert.deepEqual(rows(`SELECT event_key,conversation_key,status,received_at,first_attempt_at,attempts,due_at
        FROM channel_inbound WHERE account_id='telegram-bi' ORDER BY rowid`),
      [['9', 'topic:2', 'failed', 100, 200, 20, 120200], ['10', 'topic:3', 'handled', 100, 200, 2, 6000],
        ['11', 'topic:3', 'pending', 300, 400, 3, 6400]]);
      assert.deepEqual(rows('SELECT effect_key,state FROM channel_outbound ORDER BY rowid'), [
        ['original', 'pending'], ['previous-bi', 'indeterminate'], ['interrupted-bi', 'sending'], ['already-sent-bi', 'sent'],
      ]);
      assert.deepEqual(rows('SELECT source_id,origin,conversation_key,review_id FROM bi_source_ownership ORDER BY source_id'),
        [[10, 'telegram', 'topic:3', 'pending-bi'], [11, 'telegram', 'topic:3', null]]);
      spool.exec("UPDATE bi_source_ownership SET agent_id='main' WHERE source_id=11");
      reconcile(/【web\/telegram.sqlite】.*bi_source_ownership/);
      spool.exec("UPDATE bi_source_ownership SET agent_id='bi' WHERE source_id=11");
      spool.exec("UPDATE channel_inbound SET agent_id='main' WHERE account_id='telegram-bi' AND event_key='11'");
      reconcile(/【web\/telegram.sqlite】.*channel_inbound/);
      spool.exec("UPDATE channel_inbound SET agent_id='bi' WHERE account_id='telegram-bi' AND event_key='11'");
      spool.exec('DELETE FROM channel_conversations');
      reconcile(/【web\/telegram.sqlite】.*channel_conversations/);
      spool.exec("INSERT INTO channel_conversations VALUES ('telegram-main','topic:17',1,'bi','telegram-session')");
      reconcile(/【web\/telegram.sqlite】.*channel_conversations/);
      migrate(data, /【web\/telegram.sqlite】.*通道會話歸屬檢查失敗/);
      spool.exec("UPDATE channel_conversations SET agent_id='main'");
    }
    sessions.exec("DELETE FROM session_ownership WHERE session_id='hidden'");
    reconcile(/【web\/web.sqlite】.*session_ownership/);
    sessions.exec("INSERT INTO session_ownership VALUES ('hidden','main','legacy-default','web',NULL,NULL,NULL)");
    reconcile(/【web\/web.sqlite】.*session_ownership/);
    sessions.exec("UPDATE session_ownership SET workspace_id='legacy-secondary' WHERE session_id='hidden'");
    {
      using chat = new DatabaseSync(join(web, 'telegram-chat.sqlite'));
      chat.exec("UPDATE session_ownership SET agent_id='bi', workspace_id='bi' WHERE session_id='telegram-session'");
      reconcile(/【web\/telegram-chat.sqlite】.*session_ownership/);
      chat.exec("UPDATE session_ownership SET agent_id='main', workspace_id='legacy-default' WHERE session_id='telegram-session'");
    }
    sessions.exec('CREATE TABLE rogue (id INTEGER); INSERT INTO rogue VALUES (1)');
    reconcile(/【web\/web.sqlite】.*未列入允許清單/);
    sessions.exec('DROP TABLE rogue');
    const path = join(data, attachmentPath);
    const bytes = readFileSync(path);
    const changed = Buffer.from(bytes);
    changed[0] ^= 1;
    writeFileSync(path, changed);
    reconcile(/【web\/secondary\/sessions\/hidden\/attachments\/synthetic.txt】.*SHA-256/);
    writeFileSync(path, bytes);
    assert.deepEqual(readFileSync(join(data, artifactPath)), readFileSync(join(copy, artifactPath)));
    reconcile();
    const difference = join(root, 'intent-diff.json');
    run(snapshot, ['intent-diff', data, copy, difference]);
    assert.deepEqual(JSON.parse(readFileSync(difference, 'utf8')).changes, []);
    const inbox = new TelegramInbox(join(web, 'telegram.sqlite'));
    try {
      assert.equal(inbox.db.prepare("SELECT state FROM channel_outbound WHERE effect_key='interrupted-bi'").get()?.state, 'indeterminate');
      assert.equal(inbox.db.prepare("SELECT state FROM outbox WHERE id='interrupted-bi'").get()?.state, 'sending');
      run(snapshot, ['intent-diff', data, copy, difference]);
      const { changes } = JSON.parse(readFileSync(difference, 'utf8'));
      assert.equal(changes.length, 1);
      assert.equal(changes[0].table, 'channel_outbound');
      assert.equal(changes[0].addedOrChanged.length, 1);
    } finally { inbox.db.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('Telegram spool migration rolls back all additions on a bad row and resumes on retry', () => {
  const root = mkdtempSync(join(tmpdir(), 'oep-channel-rollback-'));
  try {
    const { web } = seedPhase3bFixture(root);
    using db = new DatabaseSync(join(web, 'telegram.sqlite'));
    db.exec("UPDATE inbox SET payload='invalid JSON' WHERE bot='bi' AND id=9");
    migrate(root, /【web\/telegram.sqlite】.*套用 SQLite 結構遷移失敗/);
    assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 1);
    assert.deepEqual(db.prepare("SELECT name FROM sqlite_schema WHERE name LIKE 'channel_%'").all(), []);
    assert.equal(db.prepare("SELECT payload FROM inbox WHERE bot='bi' AND id=9").get()?.payload, 'invalid JSON');
    {
      using sessions = new DatabaseSync(join(web, 'telegram-chat.sqlite'), { readOnly: true });
      assert.equal(sessions.prepare('PRAGMA user_version').get()?.user_version, 3);
    }
    db.exec("UPDATE inbox SET payload='{}' WHERE bot='bi' AND id=9");
    migrate(root);
    assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 3);
    assert.equal(db.prepare('SELECT count(*) AS total FROM telegram_progress').get()?.total, 0);
    assert.equal(db.prepare('SELECT count(*) AS total FROM channel_inbound').get()?.total, 4);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('same-version repair reconciles the historical candidate schema and rejects a wrong version', () => {
  const root = mkdtempSync(join(tmpdir(), 'oep-phase3b-repair-'));
  try {
    const data = join(root, 'data');
    const copy = join(root, 'backup');
    const release = join(root, 'candidate');
    for (const path of ['package.json', 'apps/adapter', 'apps/launcher/src/paths.ts', 'apps/web/src/i18n', 'packages', 'scripts/windows', 'scripts/phase0',
      'node_modules/semver', 'node_modules/fflate', 'node_modules/yaml']) {
      cpSync(path, join(release, path), { recursive: true });
    }
    const store = join(release, knowledgeStorePath);
    writeFileSync(store, historicalKnowledgeStore(readFileSync(store, 'utf8')));
    const { web } = seedPhase3bFixture(data);
    backup(data, copy);
    const migration = JSON.parse(run('scripts/windows/migrate-data.ts', [data], undefined, release));
    const knowledge = migration['web/knowledge.sqlite'];
    assert.equal(knowledge.before.userVersion, 1);
    assert.deepEqual(knowledge.after, knowledge.before);
    const reconcile = (failure?: RegExp) => run(snapshot, ['reconcile-upgrade', data, copy], failure, release);
    reconcile();

    using db = new DatabaseSync(join(web, 'knowledge.sqlite'));
    db.exec('PRAGMA user_version=2');
    reconcile(/【web\/knowledge.sqlite】.*SQLite user_version 與新版不符/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('reconciliation accepts only the expected central database when the old Web DB was missing', () => {
  const root = mkdtempSync(join(tmpdir(), 'oep-phase3b-missing-web-'));
  try {
    const data = join(root, 'data');
    const copy = join(root, 'backup');
    const { web } = seedPhase3bFixture(data);
    rmSync(join(web, 'web.sqlite'));
    backup(data, copy);
    assert.equal(JSON.parse(migrate(data))['web/web.sqlite'].before, null);
    run(snapshot, ['reconcile-upgrade', data, copy]);
    new WebStore(join(data, 'web.sqlite')).close();
    run(snapshot, ['reconcile-upgrade', data, copy], /【web.sqlite】.*未預期的受管資料庫/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
