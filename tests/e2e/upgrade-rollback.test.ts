import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import { webLedgerVersion } from '../../apps/adapter/src/runs/ledger.ts';
import { TelegramInbox } from '../../apps/adapter/src/telegram/inbox.ts';
import { KnowledgeStore, knowledgeSchemaVersion } from '../../packages/knowledge/src/store.ts';
import { canonical, sha256 } from '../../packages/knowledge/src/snapshot.ts';
import { goldFixture } from '../fixtures/knowledge/gold.ts';
import { historicalKnowledgeStore, knowledgeStorePath as storeFile } from '../fixtures/upgrade/historical-knowledge.ts';
import { seedPhase3bFixture } from '../fixtures/upgrade/phase3b.ts';
import { restoreCursorHelperSchema } from '../fixtures/upgrade/cursor-helper-schema.ts';
import { restoreProjectGrantsSchema } from '../fixtures/upgrade/project-grants-schema.ts';
import { maintenanceFixture } from './maintenance-fixture.ts';

const manifestName = 'config/release.manifest.json';
const read = (file: string) => JSON.parse(readFileSync(file, 'utf8'));

test('upgrade and rollback reconcile data and recover interrupted swaps', { skip: process.platform !== 'win32' }, async (t) => {
  const fixture = maintenanceFixture();
  try {
    const release = resolve(process.env.OEP_TEST_RELEASE ?? 'dist/OEP-0.0.0-windows-x64.zip');
    const files = unzipSync(readFileSync(release));
    const manifest = JSON.parse(strFromU8(files[manifestName]));
    const [major, minor, patch] = manifest.version.split('.').map(Number);
    const version = [major, minor, patch + 1].join('.');
    const oldStoreCode = historicalKnowledgeStore(strFromU8(files[storeFile]));
    function fixtureZip(release: string, changed: string, files: Record<string, Uint8Array>) {
      const metadata = { ...manifest, version: release, files: manifest.files.map((file: { path: string }) =>
        (file.path === changed || file.path === storeFile) ? { ...file, sha256: sha256(files[file.path]), size: files[file.path].length } : file) };
      const name = 'OEP-' + release + '-windows-x64.zip';
      const path = join(fixture.root, name);
      const zip = zipSync({ ...files, [manifestName]: strToU8(JSON.stringify(metadata)) }, { level: 0 });
      writeFileSync(path, zip);
      appendFileSync(join(fixture.root, 'SHA256SUMS'), sha256(zip) + '  ' + name + '\n');
      return { path, zip };
    }
    const { path: v2, zip } = fixtureZip(version, storeFile, files);
    const oldVersion = manifest.version;
    const { path: v1 } = fixtureZip(oldVersion, storeFile, { ...files, [storeFile]: strToU8(oldStoreCode) });

    fixture.run('Install-OEP', ['-Source', v1]);
    const { web } = seedPhase3bFixture(fixture.data);
    const profileFile = join(web, 'profile/synthetic.txt');
    const knowledge = join(web, 'knowledge.sqlite');
    const { snapshot } = goldFixture();
    // The seeded BI vault has review history and requires a reviewed publication.
    snapshot.vault.id = 'maintenance-extended';
    snapshot.publication.revision = 'maintenance-extended';
    for (let index = 0; index < 300; index++) {
      const id = 'fixture-card-' + index;
      const text = 'Synthetic observation ' + index;
      snapshot.cards.push({ id, type: 'fixture', key: id, title: id, version: '1', fields: {} });
      snapshot.passages.push({ id, sourceId: snapshot.sources[0].id, cardId: id,
        locator: 'section ' + index, text, sha256: sha256(text) });
      snapshot.relationships.push({ from: id, to: 'fixture-card-' + ((index + 1) % 300), kind: 'references' });
    }
    const oldStore = pathToFileURL(join(fixture.install, oldVersion, storeFile)).href;
    const { KnowledgeStore: HistoricalKnowledgeStore } = await import(oldStore) as
      typeof import('../../packages/knowledge/src/store.ts');
    const before = (() => {
      const store = new HistoricalKnowledgeStore(knowledge);
      try {
        store.import(snapshot, Buffer.from(canonical(snapshot)));
        return store.retrieve(snapshot.vault.id, 'SYN-48B');
      } finally { store.close(); }
    })();
    {
      using db = new DatabaseSync(knowledge);
      db.exec(`INSERT INTO reviews(id,vault,original,draft) VALUES ('review','synthetic','{}','{}');
        INSERT INTO notification_intents VALUES ('review','synthetic','revision');
        INSERT INTO ingest_jobs(id,payload) VALUES ('job','{}');`);
    }
    const webDatabase = join(fixture.data, 'web.sqlite');
    {
      using db = new DatabaseSync(webDatabase);
      db.exec(readFileSync(new URL('../fixtures/upgrade/web-before-model-selection.sql', import.meta.url), 'utf8'));
    }
    const telegram = join(web, 'telegram.sqlite');
    const pending = (id: string) => {
      const inbox = new TelegramInbox(telegram, false);
      try { inbox.notify('main', id, 0, 'synthetic'); }
      finally { inbox.db.close(); }
    };
    const newWebTables = ['workflow_runs', 'workflow_approvals', 'workflow_settings', 'workflow_inputs',
      'workflow_channel_forms', 'share_installations', 'business_card_people', 'business_card_proposals', 'business_card_history',
      'skill_revisions', 'workflow_revisions', 'agent_delegation_settings', 'assistant_project_folders',
      'assistant_project_grants', 'assistant_project_changes', 'external_helper_limits', 'assistant_project_handovers',
      'kb_git_signer', 'kb_git_publishers', 'kb_git_editions', 'kb_git_subscriptions', 'assistant_project_locations',
      'attention_seen', 'attention_observed', 'attention_preferences', 'web_project_settings', 'web_routed_messages', 'web_session_model_updates',
      'agent_orchestration_settings', 'chat_workflow_previews'];
    const pointer = join(fixture.install, 'current.json');
    const journalPath = join(fixture.install, 'upgrade.journal.json');
    const oldRoot = join(fixture.install, oldVersion);
    const cache = 'vendor/python/Lib/site-packages/defusedxml/__pycache__';
    const bytecode = cache + '/__init__.cpython-312.pyc';
    const emptyCache = 'vendor/python/Lib/site-packages/another-package/__pycache__';
    const putFile = (root: string, relative: string) => {
      const path = join(root, relative);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, 'synthetic');
      return path;
    };
    const upgrade = (...args: string[]) => fixture.run('Upgrade-OEP', ['-Source', v2, ...args]);
    const restoredBackup = () => {
      const journal = read(journalPath);
      assert.equal(journal.state, 'rolledBack');
      assert.equal(read(pointer).version, oldVersion);
      assert.equal(readFileSync(profileFile, 'utf8'), 'original profile');
      assert.equal(sha256(readFileSync(join(fixture.install, oldVersion, 'vendor/opencode/opencode.exe'))),
        sha256(files['vendor/opencode/opencode.exe']));
      const backup = read(join(journal.backup, 'backup.manifest.json'));
      for (const file of backup.inventory) assert.equal(sha256(readFileSync(join(fixture.data, file.path))), file.sha256);
    };
    const restored = () => {
      restoredBackup();
      const restoredStore = new KnowledgeStore(knowledge, true);
      try {
        assert.deepEqual(restoredStore.retrieve(snapshot.vault.id, 'SYN-48B'), before);
      } finally { restoredStore.close(); }
      using restoredWeb = new DatabaseSync(join(web, 'web.sqlite'), { readOnly: true });
      assert.equal(restoredWeb.prepare('PRAGMA user_version').get()?.user_version, 2);
      for (const table of newWebTables) {
        assert.equal(restoredWeb.prepare('SELECT 1 FROM sqlite_schema WHERE type = ? AND name = ?').get('table', table), undefined);
      }
      assert.equal(restoredWeb.prepare('SELECT 1 FROM sqlite_schema WHERE type = ? AND name = ?')
        .get('table', 'agent_workbook_settings'), undefined);
      using db = new DatabaseSync(telegram, { readOnly: true });
      assert.deepEqual(db.prepare("SELECT id FROM outbox WHERE bot='main'").all().map((row) => row.id), ['original']);
      assert.equal(db.prepare("SELECT state FROM outbox WHERE bot='bi' AND id='previous-bi'").get()?.state, 'indeterminate');
    };
    const cached = putFile(oldRoot, bytecode);
    mkdirSync(join(oldRoot, emptyCache), { recursive: true });
    upgrade('-WhatIf');
    assert.ok(existsSync(cached));
    assert.ok(existsSync(join(oldRoot, emptyCache)));
    assert.ok(!existsSync(journalPath));
    appendFileSync(v2, 'changed');
    fixture.run('Upgrade-OEP', ['-Source', v2], /ZIP 的 SHA-256/);
    writeFileSync(v2, zip);
    // Bytecode in a __pycache__ folder under vendor/python or workers is a cache (a manual gateway CLI run writes one
    // into workers); anything else unlisted still blocks the upgrade.
    for (const relative of ['workers/unexpected.pyc', cache + '/unexpected.txt', 'vendor/python/Lib/unexpected.pyc']) {
      const unexpected = putFile(oldRoot, relative);
      fixture.run('Upgrade-OEP', ['-Source', v2], /【.*\/unexpected\.(?:pyc|txt)】發現清單以外的檔案/);
      assert.equal(readFileSync(unexpected, 'utf8'), 'synthetic');
      assert.equal(read(pointer).version, oldVersion);
      unlinkSync(unexpected);
    }
    putFile(oldRoot, bytecode);
    const workerCache = 'workers/python/oep_gateway/__pycache__';
    putFile(oldRoot, workerCache + '/__init__.cpython-312.pyc');
    mkdirSync(join(oldRoot, emptyCache), { recursive: true });
    for (let cycle = 0; cycle < 2; cycle++) {
      let start = performance.now();
      assert.match(upgrade(), /資料比對通過/);
      assert.ok(!existsSync(join(oldRoot, cache)));
      assert.ok(!existsSync(join(oldRoot, emptyCache)));
      if (cycle === 0) assert.ok(!existsSync(join(oldRoot, workerCache)));
      assert.match(readFileSync(join(fixture.install, 'maintenance.log'), 'utf8'), /PYTHON CACHE CLEANUP/);
      t.diagnostic('本機升級時間 ' + Math.round(performance.now() - start) + ' ms');
      assert.equal(read(pointer).version, version);
      const knowledgeMigration = read(journalPath).migration['web/knowledge.sqlite'];
      assert.equal(knowledgeMigration.before.userVersion, 1);
      assert.equal(knowledgeMigration.after.userVersion, knowledgeSchemaVersion);
      assert.equal(Object.hasOwn(knowledgeMigration.before.counts, 'review_card_decisions'), false);
      assert.equal(knowledgeMigration.after.counts.review_card_decisions, 0);
      const webMigration = read(journalPath).migration['web.sqlite'];
      for (const table of ['web_model_catalog', 'web_model_selection']) {
        assert.equal(Object.hasOwn(webMigration.before.counts, table), false);
        assert.equal(webMigration.after.counts[table], 0);
      }
      for (const name of ['web/web.sqlite', 'web/telegram-chat.sqlite']) {
        const { before, after } = read(journalPath).migration[name];
        assert.equal(before.userVersion, 2);
        assert.equal(after.userVersion, name === 'web/web.sqlite' ? webLedgerVersion : 3);
        assert.equal(after.counts.session_ownership, 2);
        if (name === 'web/web.sqlite') {
          assert.equal(Object.hasOwn(before.counts, 'agent_work_items'), false);
          assert.equal(after.counts.agent_work_items, 0);
          for (const table of newWebTables) {
            assert.equal(Object.hasOwn(before.counts, table), false);
            assert.equal(after.counts[table], 0);
          }
          assert.equal(Object.hasOwn(before.counts, 'agent_workbook_settings'), false);
          assert.equal(after.counts.agent_workbook_settings, 1);
          for (const table of ['delegations', 'delegation_events', 'delegation_request_keys', 'delegation_files', 'delegation_notices']) {
            assert.equal(Object.hasOwn(before.counts, table), false);
            assert.equal(after.counts[table], 0);
          }
          for (const table of ['external_helper_settings', 'external_sources', 'external_snapshots', 'external_confirmations', 'agent_model_sources']) {
            assert.equal(Object.hasOwn(before.counts, table), false);
            assert.equal(after.counts[table], 0);
          }
        }
      }
      const old = spawnSync(process.execPath, ['--input-type=module', '-e',
        'const { KnowledgeStore } = await import(process.argv[1]); new KnowledgeStore(process.argv[2]).close();',
        oldStore, knowledge], { encoding: 'utf8', timeout: 30_000 });
      assert.ifError(old.error);
      assert.equal(old.status, 1);
      assert.match(old.stderr, /資料庫版本比程式新/);
      const idempotent = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning',
        join(fixture.install, version, 'scripts/windows/migrate-data.ts'), fixture.data], { encoding: 'utf8', timeout: 30_000 });
      assert.ifError(idempotent.error);
      assert.equal(idempotent.status, 0, idempotent.stderr);
      const repeated = JSON.parse(idempotent.stdout)['web/knowledge.sqlite'];
      assert.deepEqual(repeated.before, repeated.after);
      pending('after-upgrade');
      writeFileSync(profileFile, 'upgraded profile');
      const journal = read(journalPath);
      const backupManifest = join(journal.backup, 'backup.manifest.json');
      const original = readFileSync(backupManifest);
      appendFileSync(backupManifest, ' ');
      fixture.run('Rollback-OEP', [], /備份清單與升級紀錄不符/);
      writeFileSync(backupManifest, original);
      putFile(oldRoot, bytecode);
      fixture.run('Rollback-OEP', ['-WhatIf']);
      assert.ok(existsSync(cached));
      assert.equal(read(pointer).version, version);
      start = performance.now();
      fixture.run('Rollback-OEP', []);
      t.diagnostic('本機回退時間 ' + Math.round(performance.now() - start) + ' ms');
      restored();
      assert.ok(!existsSync(join(oldRoot, cache)));
      const safetyCopy = read(journalPath).safetyCopy;
      assert.equal(readFileSync(join(safetyCopy, 'web/profile/synthetic.txt'), 'utf8'), 'upgraded profile');
      using originalDb = new DatabaseSync(join(safetyCopy, 'web/telegram.sqlite'), { readOnly: true });
      assert.ok(originalDb.prepare("SELECT 1 FROM channel_outbound WHERE effect_key='after-upgrade' AND state='pending'").get());
      const { changes } = read(join(fixture.install, 'rollback-' + journal.id + '.json'));
      assert.equal(changes.length, 1);
      assert.equal(changes[0].table, 'channel_outbound');
      assert.equal(changes[0].addedOrChanged.length, 1);
      assert.match(fixture.run('Rollback-OEP', []), /無需再回退/);
    }

    function interrupt(script: string, point: string, args: string[]) {
      const result = spawnSync(fixture.powershell, ['-NoProfile', '-File', 'scripts/windows/' + script + '.ps1',
        '-InstallRoot', fixture.install, '-DataRoot', fixture.data, ...args],
      { encoding: 'utf8', timeout: 120_000, env: { ...fixture.env, OEP_TEST_INTERRUPT_UPGRADE: point } });
      assert.ifError(result.error);
      assert.equal(result.status, 88, result.stderr);
    }
    for (const point of ['backup', 'migration']) {
      interrupt('Upgrade-OEP', point, ['-Source', v2]);
      assert.equal(read(pointer).version, oldVersion);
      upgrade();
      restored();
    }
    upgrade();
    interrupt('Rollback-OEP', 'rollback', []);
    fixture.run('Rollback-OEP', []);
    restored();
    const currentLicense = join(fixture.install, oldVersion, 'LICENSE');
    const currentBytes = readFileSync(currentLicense);
    const pointerBytes = readFileSync(pointer);
    const previousTarget = join(fixture.install, version, 'LICENSE');
    const previousBytes = readFileSync(previousTarget);
    appendFileSync(previousTarget, 'stale build');
    const staleBytes = readFileSync(previousTarget);
    fixture.run('Upgrade-OEP', ['-Source', v2], new RegExp(
      '【' + version.replaceAll('.', '\\.') + '/LICENSE】檔案大小或 SHA-256 不符。.*非目前版本.*移出安裝根目錄'));
    assert.deepEqual(readFileSync(previousTarget), staleBytes);
    assert.deepEqual(readFileSync(currentLicense), currentBytes);
    assert.deepEqual(readFileSync(pointer), pointerBytes);
    writeFileSync(previousTarget, previousBytes);
    const targetCache = putFile(join(fixture.install, version), bytecode);
    fixture.run('Upgrade-OEP', ['-Source', v2], /發現清單以外的檔案。.*非目前版本/);
    assert.equal(readFileSync(targetCache, 'utf8'), 'synthetic');
    unlinkSync(targetCache);

    const migrationFile = 'scripts/windows/migrate-data.ts';
    const failedVersion = [major, minor, patch + 2].join('.');
    const failure = fixtureZip(failedVersion, migrationFile, {
      ...files,
      [migrationFile]: strToU8(`import { join } from 'node:path'; import { DatabaseSync } from 'node:sqlite';
        const db = new DatabaseSync(join(process.argv[2], 'web', 'telegram.sqlite'));
        db.exec('DELETE FROM outbox'); db.close(); process.exit(1);`),
    });
    assert.match(fixture.run('Upgrade-OEP', ['-Source', failure.path], /新版資料庫遷移失敗/), /已回退至/);
    restored();
    assert.equal(read(journalPath).createdVersion, true);
    assert.ok(!existsSync(join(fixture.install, failedVersion)));
    assert.deepEqual(readFileSync(currentLicense), currentBytes);
    assert.deepEqual(readFileSync(previousTarget), previousBytes);

    const wrongSchemaVersion = [major, minor, patch + 3].join('.');
    const wrongSchema = fixtureZip(wrongSchemaVersion, migrationFile, {
      ...files,
      [migrationFile]: strToU8(strFromU8(files[migrationFile]) + `
        const db = new DatabaseSync(join(process.argv[2], 'web', 'knowledge.sqlite'));
        db.exec('PRAGMA user_version=1'); db.close();`),
    });
    assert.match(fixture.run('Upgrade-OEP', ['-Source', wrongSchema.path],
      /【web\/knowledge.sqlite】.*SQLite user_version 與新版不符/), /已回退至/);
    restored();
    assert.equal(read(journalPath).migration['web/knowledge.sqlite'].after.userVersion, knowledgeSchemaVersion);
    assert.ok(!existsSync(join(fixture.install, wrongSchemaVersion)));

    const damaged = currentLicense;
    const alteredLicense = Buffer.from(readFileSync(damaged));
    alteredLicense[0] ^= 1; // Keep the size unchanged so repair has to use the installed file's hash.
    writeFileSync(damaged, alteredLicense);
    const missing = join(oldRoot, 'docs/OPERATIONS.md');
    const unchanged = join(oldRoot, 'package.json');
    const untouched = statSync(unchanged, { bigint: true });
    unlinkSync(missing);
    putFile(oldRoot, bytecode);
    const backupRoot = join(fixture.install, 'upgrade-backups');
    const backupsBefore = readdirSync(backupRoot);
    assert.match(fixture.run('Upgrade-OEP', ['-Source', v1, '-SetupProgress']), /already installed, nothing to do/);
    assert.deepEqual(readdirSync(backupRoot), backupsBefore);
    assert.deepEqual(readFileSync(damaged), alteredLicense);
    assert.ok(!existsSync(missing));
    const repair = fixture.run('Upgrade-OEP', ['-Source', v1, '-Repair', '-SetupProgress']);
    assert.match(repair, /OEP-PROGRESS repair-copy 2 2/);
    assert.equal(sha256(readFileSync(damaged)), sha256(files.LICENSE));
    assert.equal(sha256(readFileSync(missing)), sha256(files['docs/OPERATIONS.md']));
    assert.equal(statSync(unchanged, { bigint: true }).ino, untouched.ino);
    assert.equal(statSync(unchanged, { bigint: true }).mtimeNs, untouched.mtimeNs);
    assert.equal(read(pointer).version, oldVersion);
    const journal = read(journalPath);
    assert.equal(journal.state, 'committed');
    assert.equal(journal.repair, true);
    assert.ok(!existsSync(join(oldRoot, cache)));
    const repairOriginal = join(fixture.install, '.repair-original-' + journal.id);
    assert.ok(!existsSync(join(repairOriginal, cache)));
    assert.deepEqual(readdirSync(repairOriginal), ['LICENSE']);
    assert.deepEqual(readFileSync(join(repairOriginal, 'LICENSE')), alteredLicense);
    const repairedKnowledge = journal.migration['web/knowledge.sqlite'];
    assert.equal(repairedKnowledge.before.userVersion, 1);
    assert.deepEqual(repairedKnowledge.after, repairedKnowledge.before);

    for (const [release, prior] of [['1.0.11', 23], ['1.0.12', 25]] as const) {
      await t.test(`upgrade and rollback preserve the ${release} Web schema ${prior} snapshot`, () => {
        unlinkSync(webDatabase);
        const store = new WebStore(webDatabase);
        try {
          store.createAgent(store.agentCreation('synthetic-writer', { name: 'Synthetic writer' }, () => {}));
          store.createSession({ id: 'legacy-workbook', upstreamID: 'synthetic-upstream', agent: 'workbook',
            alias: 'synthetic', createdAt: 1 }, undefined, { agentId: 'synthetic-writer', workspaceID: 'synthetic-writer' });
          store.hideSession('legacy-workbook');
        } finally { store.close(); }
        {
          using db = new DatabaseSync(webDatabase);
          restoreCursorHelperSchema(db, prior >= 24);
          restoreProjectGrantsSchema(db);
          db.exec(`DROP TABLE chat_workflow_previews; DROP TABLE agent_orchestration_settings; DROP TABLE web_session_model_updates; DROP TABLE web_routed_messages; DROP TABLE attention_seen; DROP TABLE attention_observed; DROP TABLE attention_preferences; DROP TABLE web_project_settings;
            DROP TABLE assistant_project_locations; DROP TABLE kb_git_editions; DROP TABLE kb_git_subscriptions; DROP TABLE kb_git_publishers; DROP TABLE kb_git_signer;
            DROP TABLE agent_task_conversations; DROP TABLE scheduled_agent_occurrences; DROP TABLE scheduled_agent_tasks;
            DROP TABLE plugin_events; DROP TABLE plugin_event_admissions; DROP TABLE plugin_mailbox_settings;
            DROP TABLE plugin_intakes;
            DROP TABLE assistant_project_handovers;
            ALTER TABLE assistant_project_folders DROP COLUMN test_command;
            ALTER TABLE assistant_project_folders DROP COLUMN default_branch;
            ALTER TABLE assistant_project_changes DROP COLUMN regeneration;
            INSERT INTO assistant_project_folders VALUES ('synthetic-writer','synthetic','synthetic','1:2:3','public','review','write',1);
            INSERT INTO external_helper_settings VALUES ('claude_code', 1, 1, 1, 2);
            PRAGMA user_version=${prior};`);
          if (prior === 23) db.exec('DROP TABLE agent_workbook_settings;');
          else db.exec(`INSERT INTO agent_workbook_settings VALUES ('synthetic-writer',0);
            INSERT INTO external_helper_limits VALUES ('claude_code',240,12);`);
        }
        assert.match(upgrade(), /資料比對通過/);
        assert.equal(read(pointer).version, version);
        const { before, after } = read(journalPath).migration['web.sqlite'];
        assert.deepEqual([before.userVersion, after.userVersion], [prior, webLedgerVersion]);
        assert.equal(Object.hasOwn(before.counts, 'plugin_intakes'), false);
        assert.equal(after.counts.plugin_intakes, 0);
        for (const table of ['plugin_events', 'plugin_event_admissions', 'plugin_mailbox_settings']) {
          assert.equal(Object.hasOwn(before.counts, table), false);
          assert.equal(after.counts[table], 0);
        }
        assert.equal(Object.hasOwn(before.counts, 'assistant_project_handovers'), false);
        assert.equal(after.counts.assistant_project_handovers, 0);
        assert.equal(after.counts.assistant_project_folders, 1);
        assert.equal(Object.hasOwn(before.counts, 'external_helper_limits'), prior === 25);
        assert.equal(Object.hasOwn(before.counts, 'agent_workbook_settings'), prior === 25);
        assert.equal(after.counts.external_helper_limits, Number(prior === 25));
        assert.equal(after.counts.agent_workbook_settings, 1);
        {
          using db = new DatabaseSync(webDatabase, { readOnly: true });
          const rows = (sql: string) => db.prepare(sql).all().map(row => Object.values(row));
          assert.deepEqual(rows('SELECT * FROM agent_workbook_settings'), [['synthetic-writer', Number(prior === 23)]]);
          assert.deepEqual(rows('SELECT * FROM external_helper_settings'), [['claude_code', 1, 1, 1, 2]]);
          assert.deepEqual(rows('SELECT agent_id, identity, test_command, default_branch FROM assistant_project_folders'),
            [['synthetic-writer', '1:2:3', null, null]]);
          assert.deepEqual(rows('SELECT upstream_id, agent FROM web_sessions'), [['synthetic-upstream', 'workbook']]);
        }
        fixture.run('Rollback-OEP', []);
        restoredBackup();
        using db = new DatabaseSync(webDatabase, { readOnly: true });
        assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, prior);
        assert.deepEqual(db.prepare('SELECT name FROM sqlite_schema WHERE name IN (?, ?) ORDER BY name')
          .all('external_helper_limits', 'agent_workbook_settings').map(row => row.name),
          prior === 23 ? [] : ['agent_workbook_settings', 'external_helper_limits']);
        assert.equal(db.prepare("SELECT name FROM sqlite_schema WHERE name='assistant_project_handovers'").get(), undefined);
        assert.equal(db.prepare("SELECT name FROM sqlite_schema WHERE name='plugin_intakes'").get(), undefined);
        assert.deepEqual(db.prepare("SELECT name FROM pragma_table_info('assistant_project_folders') WHERE name IN ('test_command','default_branch')").all(), []);
        assert.equal(db.prepare("SELECT identity FROM assistant_project_folders WHERE agent_id='synthetic-writer'").get()?.identity, '1:2:3');
        assert.equal(db.prepare('SELECT upstream_id FROM web_sessions WHERE id=?').get('legacy-workbook')?.upstream_id, 'synthetic-upstream');
      });
    }
    for (const prior of [36, 37, 38]) {
      await t.test(`upgrade and rollback preserve populated Web schema ${prior}`, () => {
        unlinkSync(webDatabase);
        const store = new WebStore(webDatabase);
        const sessionId = 'synthetic-routing-session';
        const input = { id: 'routed-fixture', text: 'Synthetic queued message', attachments: ['synthetic-image'], workbook: true };
        try {
          store.createSession({ id: sessionId, upstreamID: 'synthetic-upstream', agent: 'inspector', alias: 'synthetic', createdAt: 1 });
          store.saveTurn(sessionId, { id: 'prior-run', state: 'accepted', createdAt: 2, mode: 'web-chat', workspace: '',
            retries: 0, errors: [] }, 'synthetic-request');
          store.change('prior-run', 'failed');
          if (prior >= 37) {
            store.routedMessages().insert({ id: input.id, sessionId, targetRun: 'prior-run', decision: 'queue', reason: 'default-queue',
              decidedBy: 'auto', state: 'pending', hash: 'synthetic-routing', input, reply: { id: 'quote', text: 'Synthetic quote' },
              latencyMs: 0, createdAt: 3 });
          }
        } finally { store.close(); }
        {
          using db = new DatabaseSync(webDatabase);
          db.exec('DROP TABLE chat_workflow_previews; DROP TABLE agent_orchestration_settings;');
          if (prior < 38) db.exec('DROP TABLE web_session_model_updates;');
          else db.prepare('INSERT INTO web_session_model_updates (session_id, revision, alias) VALUES (?, ?, ?)').run(sessionId, 1, 'pending-model');
          if (prior === 36) db.exec('DROP TABLE web_routed_messages;');
          db.exec('PRAGMA user_version=' + prior);
        }
        assert.match(upgrade(), /資料比對通過/);
        const { before, after } = read(journalPath).migration['web.sqlite'];
        assert.deepEqual([before.userVersion, after.userVersion], [prior, webLedgerVersion]);
        assert.equal(after.counts.web_session_model_updates, Number(prior === 38));
        assert.equal(after.counts.agent_orchestration_settings, 0);
        assert.equal(after.counts.chat_workflow_previews, 0);
        assert.equal(after.counts.web_routed_messages, Number(prior >= 37));
        {
          using db = new DatabaseSync(webDatabase, { readOnly: true });
          assert.equal(db.prepare("SELECT state FROM runs WHERE id='prior-run'").get()?.state, 'failed');
          const row = db.prepare("SELECT state,input,reply FROM web_routed_messages WHERE id='routed-fixture'").get();
          if (prior === 36) assert.equal(row, undefined);
          else assert.deepEqual({ ...row }, { state: 'pending', input: JSON.stringify(input),
            reply: '{"id":"quote","text":"Synthetic quote"}' });
          if (prior === 38) assert.equal(db.prepare('SELECT alias FROM web_session_model_updates WHERE session_id=?').get(sessionId)?.alias, 'pending-model');
        }
        fixture.run('Rollback-OEP', []);
        restoredBackup();
        using restored = new DatabaseSync(webDatabase, { readOnly: true });
        assert.equal(restored.prepare('PRAGMA user_version').get()?.user_version, prior);
        assert.equal(restored.prepare("SELECT name FROM sqlite_schema WHERE name='chat_workflow_previews'").get(), undefined);
        if (prior === 38) assert.equal(restored.prepare('SELECT alias FROM web_session_model_updates WHERE session_id=?').get(sessionId)?.alias, 'pending-model');
        if (prior === 36) assert.equal(restored.prepare("SELECT name FROM sqlite_schema WHERE name='web_routed_messages'").get(), undefined);
        else assert.equal(restored.prepare("SELECT input FROM web_routed_messages WHERE id='routed-fixture'").get()?.input, JSON.stringify(input));
      });
    }
  } finally { fixture.cleanup(); }
});

test('owned SQLite stores refuse future schemas without mutating files', () => {
  const fixture = maintenanceFixture();
  try {
    for (const open of [WebStore, KnowledgeStore, TelegramInbox]) {
      const path = join(fixture.data, open.name + '.sqlite');
      const db = new DatabaseSync(path);
      db.exec('PRAGMA user_version=99');
      db.close();
      const prior = readFileSync(path);
      assert.throws(() => new open(path), open === TelegramInbox ?
        { message: 'Telegram資料庫版本比程式新。' } : /資料庫版本比程式新/);
      assert.deepEqual(readFileSync(path), prior);
      assert.ok(!existsSync(path + '-wal'));
      assert.ok(!existsSync(path + '-shm'));
    }
  } finally { fixture.cleanup(); }
});

test('Telegram refuses a future schema committed only in a crash-left WAL without mutating files', () => {
  const fixture = maintenanceFixture();
  try {
    const path = join(fixture.data, 'telegram.sqlite');
    const child = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', `
      import { DatabaseSync } from 'node:sqlite';
      const db = new DatabaseSync(process.argv[1]);
      db.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; PRAGMA user_version=99');
      process.exit(79);
    `, path], { encoding: 'utf8', timeout: 30_000 });
    assert.ifError(child.error);
    assert.equal(child.status, 79, child.stderr);
    const files = [path, path + '-wal', path + '-shm'];
    const prior = files.map((file) => readFileSync(file));
    assert.equal(prior[0].readInt32BE(60), 0);
    assert.throws(() => new TelegramInbox(path), { message: 'Telegram資料庫版本比程式新。' });
    assert.deepEqual(files.map((file) => readFileSync(file)), prior);
  } finally { fixture.cleanup(); }
});
