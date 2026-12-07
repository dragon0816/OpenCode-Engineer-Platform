import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { agentManagement } from '../../apps/adapter/src/http/agents.ts';
import { HttpError } from '../../apps/adapter/src/http/errors.ts';
import { Doctor } from '../../apps/adapter/src/runs/doctor.ts';
import { projectWorker } from '../../apps/adapter/src/runs/project-folder-acl.ts';
import { webLedgerVersion } from '../../apps/adapter/src/runs/ledger.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import { inspectWorkspaceDirectory } from '../../apps/adapter/src/runs/workspace.ts';
import { helperAdapterRuntime } from '../fixtures/external-helpers/memory-cli.ts';
import { restoreProjectGrantsSchema } from '../fixtures/upgrade/project-grants-schema.ts';

const windows = { skip: process.platform !== 'win32' };
const isCode = (code: string) => (error: unknown) => error instanceof HttpError && error.detail.code === code;
const icacls = (path: string, ...args: string[]) => execFileSync('icacls.exe', [path, ...args], { windowsHide: true, encoding: 'utf8' });

function fixture(t: TestContext, folderName = 'Synthetic project') {
  const scratch = resolve('.phase0/tmp');
  mkdirSync(scratch, { recursive: true });
  const root = mkdtempSync(join(scratch, 'oep-acl-review-'));
  const folder = join(root, folderName);
  const data = join(root, 'data');
  mkdirSync(folder);
  mkdirSync(data);
  const file = join(data, 'web.sqlite');
  const store = new WebStore(file);
  const db = new DatabaseSync(file);
  t.after(() => { db.close(); store.close(); rmSync(root, { recursive: true, force: true }); });
  const projects = store.assistantProjects!;
  const id = 'synthetic-review';
  store.createAgent(store.agentCreation(id, { name: 'Synthetic assistant' }, () => {}));
  const selection = { path: folder, mode: 'review', classification: 'unclassified', confirm: true } as const;
  const update = (revision: number) => (seal: () => void) => store.updateAgent(id, revision, {}, 'available', false, seal);
  return { data, folder, root, store, db, projects, id, selection, update };
}

function managementFixture(data: string, store: WebStore, options?: Parameters<typeof agentManagement>[5]) {
  const telegram = { channels: () => [], agentStatus: () => 'available' } as unknown as Parameters<typeof agentManagement>[3];
  const external = { status: () => ({ installation: 'missing', login: 'unknown' }) } as unknown as Parameters<typeof agentManagement>[4];
  return agentManagement(data, store, helperAdapterRuntime(data), telegram, external, options);
}

async function withoutPython<T>(root: string, operation: () => Promise<T>) {
  const python = process.env.OEP_PYTHON;
  process.env.OEP_PYTHON = join(root, 'missing-python.exe');
  try { return await operation(); }
  finally {
    if (python === undefined) delete process.env.OEP_PYTHON;
    else process.env.OEP_PYTHON = python;
  }
}

test('Doctor ignores project refusals and clears recovered ACL failures', windows, async t => {
  const { root, projects, id, selection, update } = fixture(t);
  const doctor = new Doctor();
  doctor.readFrom('settings', () => {
    const { failed, ...details } = projects.folderDiagnostics();
    return { status: failed ? 'degraded' : 'ok', ...details };
  });
  const status = () => {
    const result = doctor.status('settings');
    assert.ok('values' in result);
    return result;
  };
  await withoutPython(root, async () => {
    await assert.rejects(() => projects.configure(id, selection, update(1)), isCode('project-folder-python-missing'));
    assert.equal(status().status, 'degraded');
    assert.equal(status().values.folderIssue, 'python-missing');
    assert.throws(() => projects.validateDirectory('\\\\fixture.invalid\\share'), isCode('project-folder-not-ntfs'));
    assert.equal(status().values.folderIssue, 'python-missing');
  });
  await projects.configure(id, selection, update(1));
  assert.equal(status().status, 'ok');
  assert.equal(status().values.folderIssue, undefined);
  const child = join(selection.path, 'nested');
  mkdirSync(child);
  await assert.rejects(() => projects.configure('bi', { ...selection, path: child }, () => {}),
    isCode('project-folder-owned-overlap'));
  assert.equal(status().status, 'ok');
  assert.equal(status().values.folderIssue, undefined);
});

test('Doctor clears an ACL failure after a successful restore or release', windows, async t => {
  const { root, projects, id, selection, db, update } = fixture(t);
  await projects.configure(id, selection, update(1));
  const binding = projects.get(id)!;
  const grant = db.prepare('SELECT profile,runtime_sid,helper_sid,helper_access FROM assistant_project_grants').get();
  db.prepare('INSERT INTO assistant_project_acl_pending VALUES (?,?,?,?,?)')
    .run(binding.path_key, binding.path, binding.identity, JSON.stringify(grant), JSON.stringify(grant));
  await withoutPython(root, () => projects.releaseGrants());
  assert.equal(projects.folderDiagnostics().values.folderStage, 'restore');
  assert.equal(projects.folderDiagnostics().failed, true);
  await projects.releaseGrants();
  assert.equal(projects.folderDiagnostics().failed, false);
  assert.equal(projects.view(id)?.access, 'write');

  await withoutPython(root, async () => {
    await projects.configure(id, null, update(2));
    await projects.releaseGrants();
    assert.equal(projects.folderDiagnostics().values.folderStage, 'release');
    assert.equal(projects.folderDiagnostics().failed, true);
  });
  await projects.releaseGrants();
  assert.equal(projects.folderDiagnostics().failed, false);
});

test('Doctor retains a failed restore when another project grant is removed or succeeds', windows, async t => {
  const { root, projects, id, selection, store, db, update } = fixture(t);
  const second = 'synthetic-second';
  const otherFolder = join(root, 'Other synthetic project');
  const other = { ...selection, path: otherFolder };
  const editOther = (revision: number) => (seal: () => void) => store.updateAgent(second, revision, {}, 'available', false, seal);
  mkdirSync(otherFolder);
  store.createAgent(store.agentCreation(second, { name: 'Synthetic second' }, () => {}));
  await projects.configure(id, selection, update(1));
  await projects.configure(second, other, editOther(1));
  const binding = projects.get(id)!;
  const grant = db.prepare('SELECT profile,runtime_sid,helper_sid,helper_access FROM assistant_project_grants WHERE path_key=?').get(binding.path_key);
  db.prepare('INSERT INTO assistant_project_acl_pending VALUES (?,?,?,?,?)')
    .run(binding.path_key, binding.path, binding.identity, JSON.stringify(grant), JSON.stringify(grant));

  await withoutPython(root, async () => {
    renameSync(otherFolder, otherFolder + ' renamed');
    db.prepare('DELETE FROM assistant_project_folders WHERE agent_id=?').run(second);
    await projects.releaseGrants();
    assert.equal(projects.folderDiagnostics().values.folderStage, 'restore');
    assert.equal(projects.folderDiagnostics().failed, true);
  });
  mkdirSync(otherFolder);
  await projects.configure(second, other, editOther(2));
  assert.equal(projects.folderDiagnostics().values.folderStage, 'restore');
  await projects.releaseGrants();
  assert.equal(projects.folderDiagnostics().failed, false);
});

test('Doctor treats ACL denial during folder validation as an input refusal', windows, async t => {
  const { folder, projects } = fixture(t);
  icacls(folder, '/deny', '*S-1-1-0:(X)');
  try {
    assert.throws(() => projects.validateDirectory(folder), isCode('project-folder-acl-denied'));
    assert.equal(projects.folderDiagnostics().failed, false);
  } finally { icacls(folder, '/remove:d', '*S-1-1-0'); }
});

test('Doctor clears validation by resolved location and bounds validation failures', windows, async t => {
  const { root, folder, projects } = fixture(t);
  const recent = Array.from({ length: 64 }, (_, index) => join(root, 'Validation ' + index));
  for (const path of recent) mkdirSync(path);
  await withoutPython(root, async () => {
    for (const path of [folder.toUpperCase(), ...recent]) {
      assert.throws(() => projects.validateDirectory(path), isCode('project-folder-python-missing'));
    }
  });
  assert.equal(projects.folderDiagnostics().values.folderStage, 'validate');
  for (const path of recent.slice(0, -1)) projects.validateDirectory(path);
  assert.equal(projects.folderDiagnostics().failed, true);
  projects.validateDirectory(recent.at(-1)!.toUpperCase());
  assert.equal(projects.folderDiagnostics().failed, false);
});

test('unbind still seals when a failed restore left a pending ACL record', windows, async t => {
  const { root, projects, id, selection, db, update } = fixture(t);
  await projects.configure(id, selection, update(1));
  const binding = projects.get(id)!;
  const grant = db.prepare('SELECT profile,runtime_sid,helper_sid,helper_access FROM assistant_project_grants').get();
  db.prepare('INSERT INTO assistant_project_acl_pending VALUES (?,?,?,?,?)')
    .run(binding.path_key, binding.path, binding.identity, JSON.stringify(grant), JSON.stringify(grant));
  await withoutPython(root, async () => {
    await projects.releaseGrants();
    assert.equal(projects.folderDiagnostics().values.folderStage, 'restore');
    await projects.configure(id, null, update(2));
    assert.equal(projects.view(id), null);
  });
  await projects.releaseGrants();
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM assistant_project_acl_pending').get()?.count, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM assistant_project_grants').get()?.count, 0);
});

test('pending grant refuses unbind, archive and delete before stopping work', windows, async t => {
  const { data, folder, store, db, projects, id, selection, update } = fixture(t);
  const ready = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const beforeReview = icacls(folder);
  const operations: string[] = [];
  const management = managementFixture(data, store, {
    withStoppedAgentWork: async () => { operations.push('stop'); throw new Error('unexpected stop'); },
    closeProjectTerminals: async () => { operations.push('close'); },
  });
  const pending = projects.configure(id, selection, async seal => {
    ready.resolve();
    await resume.promise;
    update(1)(seal);
  });
  try {
    await Promise.race([ready.promise, pending]);
    await assert.rejects(() => projects.configure(id, null, update(1)), isCode('project-folder-preparing'));
    for (const action of ['delete', 'archive']) {
      await assert.rejects(() => management.update(id, { action, revision: 1 }), isCode('project-folder-preparing'));
    }
    assert.deepEqual(operations, []);
    assert.equal(projects.view(id), null);
    // Metadata edits can proceed. Their new revision wins and the pending ACL must be compensated.
    store.updateAgent(id, 1, { name: 'Synthetic edit' }, 'available');
  } finally {
    resume.resolve();
    await Promise.allSettled([pending]);
  }
  await assert.rejects(pending, isCode('agent-revision-conflict'));
  assert.equal(projects.view(id), null);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM assistant_project_acl_pending').get()?.count, 0);
  assert.equal(icacls(folder), beforeReview);
  assert.equal(inspectWorkspaceDirectory(folder).path, folder);
});

test('project edits reject stale and inactive assistants before starting permission work', windows, async t => {
  const { data, root, store, db, id, selection, projects } = fixture(t);
  const management = managementFixture(data, store);
  store.updateAgent(id, 1, null, 'available');
  await withoutPython(root, async () => {
    const edit = (revision: number) => management.update(id, { action: 'edit', revision, projectFolder: selection });
    await assert.rejects(() => edit(1), isCode('agent-revision-conflict'));
    await assert.rejects(() => edit(2), isCode('agent-inactive'));
    assert.equal(projects.folderDiagnostics().failed, false);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM assistant_project_acl_pending').get()?.count, 0);
  });
});

test('a caller that omits the transaction seal leaves no permission or journal', windows, async t => {
  const { db, projects, id, selection, update } = fixture(t);
  await assert.rejects(() => projects.configure(id, selection, () => {}), isCode('project-folder-worker-failed'));
  assert.equal(projects.view(id), null);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM assistant_project_acl_pending').get()?.count, 0);
  await projects.configure(id, selection, update(1));
  const binding = projects.view(id);
  const noSeal = () => assert.equal(db.prepare('SELECT COUNT(*) AS count FROM assistant_project_acl_pending').get()?.count, 0);
  await assert.rejects(() => projects.configure(id, null, noSeal), isCode('project-folder-worker-failed'));
  await assert.rejects(() => projects.configure(id, { ...selection, defaultBranch: 'synthetic' }, noSeal),
    isCode('project-folder-worker-failed'));
  assert.deepEqual(projects.view(id), binding);
  db.prepare("UPDATE assistant_project_folders SET agent_id='main' WHERE agent_id=?").run(id);
  await assert.rejects(() => projects.handover(id, 2, noSeal), isCode('project-folder-worker-failed'));
  assert.deepEqual(projects.view('main'), binding);
  assert.equal(projects.view(id), null);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM assistant_project_handovers').get()?.count, 0);
});

for (const [label, name] of [['final sigma', 'Synthetic Ü-ΑΣ'], ['decomposed Unicode', 'Synthetic cafe\u0301'],
  ['invariant casing and compatibility characters', 'Synthetic İ-ẞ-K-Ω-Å']] as const) {
  test(`release reopens the original NTFS name with ${label}`, windows, async t => {
    const { folder, db, projects, selection, id, update } = fixture(t, name);
    const child = join(folder, 'synthetic descendant');
    mkdirSync(child);
    const before = [icacls(folder), icacls(child)];
    await projects.configure(id, selection, update(1));
    const { identity } = projects.get(id)!;
    const grant = db.prepare('SELECT profile,runtime_sid,helper_sid,helper_access FROM assistant_project_grants').get();
    assert.equal(projectWorker('verify', [folder, identity], JSON.stringify({ old: grant })), '{}');
    await projects.configure(id, null, update(2));
    await projects.releaseGrants();
    assert.deepEqual([icacls(folder), icacls(child)], before);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM assistant_project_grants').get()?.count, 0);
    await projects.configure(id, selection, update(3));
    assert.equal(projects.get(id)?.identity, identity);
  });
}

test('migration 041 backfills exact bind paths and keeps an unidentifiable legacy grant for recovery', windows, async t => {
  const { data, root, folder, store, db, projects, id, selection, update } = fixture(t, 'Synthetic cafe\u0301-ΑΣ');
  const legacy = 'synthetic-legacy-orphan';
  const legacyParent = join(root, 'Synthetic legacy container');
  const legacyFolder = join(legacyParent, 'Synthetic orphan cafe\u0301');
  const other = { ...selection, path: legacyFolder };
  const editLegacy = (revision: number) => (seal: () => void) => store.updateAgent(legacy, revision, {}, 'available', false, seal);
  mkdirSync(legacyFolder, { recursive: true });
  store.createAgent(store.agentCreation(legacy, { name: 'Synthetic legacy orphan' }, () => {}));
  await projects.configure(id, selection, update(1));
  await projects.configure(legacy, other, editLegacy(1));
  const binding = projects.get(id)!;
  const orphan = projects.get(legacy)!;
  db.prepare('DELETE FROM assistant_project_folders WHERE agent_id=?').run(legacy);
  restoreProjectGrantsSchema(db);
  db.exec('PRAGMA user_version=40');
  const migrated = new WebStore(join(data, 'web.sqlite'));
  try {
    const settings = migrated.assistantProjects!;
    const target = (key: string) => ({ ...db.prepare('SELECT path,identity FROM assistant_project_grants WHERE path_key=?').get(key) });
    assert.deepEqual(target(binding.path_key), { path: folder, identity: binding.identity });
    assert.deepEqual(target(orphan.path_key), { path: null, identity: null });
    await settings.releaseGrants();
    assert.deepEqual(target(orphan.path_key), { path: null, identity: null });
    assert.equal(settings.folderDiagnostics().failed, false);
    assert.equal(settings.folderDiagnostics().values.folderLegacyGrants, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM web_settings_audit WHERE section LIKE 'project-folder-release-failed:%'").get()?.count, 0);
    const edit = (agent: string, revision: number) => (seal: () => void) => migrated.updateAgent(agent, revision, {}, 'available', false, seal);
    const neighbor = 'synthetic-neighbor';
    migrated.createAgent(migrated.agentCreation(neighbor, { name: 'Synthetic neighbor' }, () => {}));
    const child = join(legacyFolder, 'Synthetic child');
    mkdirSync(child);
    for (const [revision, path] of [[1, legacyParent], [3, child]] as const) {
      await settings.configure(neighbor, { ...other, path }, edit(neighbor, revision));
      await settings.configure(neighbor, null, edit(neighbor, revision + 1));
      await settings.releaseGrants();
    }
    assert.equal(settings.folderDiagnostics().values.folderLegacyGrants, 1);
    assert.equal(settings.folderDiagnostics().failed, false);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM web_settings_audit WHERE section LIKE 'project-folder-release-failed:%'").get()?.count, 0);
    await settings.configure(legacy, other, edit(legacy, 2));
    assert.deepEqual(target(orphan.path_key), { path: legacyFolder, identity: orphan.identity });
    assert.equal(settings.folderDiagnostics().failed, false);
    assert.equal(settings.folderDiagnostics().values.folderLegacyGrants, 0);
    await settings.configure(id, null, edit(id, 2));
    await settings.configure(legacy, null, edit(legacy, 3));
    await settings.releaseGrants();
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM assistant_project_grants').get()?.count, 0);
  } finally { migrated.close(); }
});

test('old migration 041 stores open at the current version and preserve the pending ACL journal', t => {
  const { data, db, folder, id } = fixture(t);
  const pathKey = folder.toLowerCase();
  using old = new DatabaseSync(join(data, 'web.sqlite'));
  old.prepare('INSERT INTO assistant_project_folders VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run(id, folder, pathKey, '1:2:3', 'public', 'review', 'write', 1, null, null);
  restoreProjectGrantsSchema(old);
  const script = readFileSync(new URL('../../apps/adapter/migrations/041_project_acl_pending.sql', import.meta.url), 'utf8');
  old.exec(script.slice(0, script.indexOf(';') + 1));
  old.prepare('INSERT INTO assistant_project_grants VALUES (?,?,?,?,?)').run(pathKey, 'synthetic', 'synthetic-runtime', null, null);
  old.prepare('INSERT INTO assistant_project_acl_pending VALUES (?,?,?,?,?)').run(pathKey, folder, '1:2:3', null, '{}');
  for (const version of [41, webLedgerVersion]) {
    old.exec(`PRAGMA user_version=${version}`);
    new WebStore(join(data, 'web.sqlite')).close();
    assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, webLedgerVersion);
    assert.deepEqual({ ...db.prepare('SELECT path, identity FROM assistant_project_grants WHERE path_key=?').get(pathKey) },
      { path: folder, identity: '1:2:3' });
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM assistant_project_acl_pending').get()?.count, 1);
    if (version === 41) {
      using previous = new DatabaseSync(join(data, 'web.sqlite'));
      previous.exec('ALTER TABLE assistant_project_grants DROP COLUMN path; ALTER TABLE assistant_project_grants DROP COLUMN identity');
    }
  }
});

for (const name of ['Synthetic ASCII orphan', 'Synthetic café orphan']) {
  test(`release recovers a legacy grant with a safe reopening name (${name})`, windows, async t => {
    const { root, folder, db, projects, selection, id, update } = fixture(t, name);
    const before = icacls(folder);
    await projects.configure(id, selection, update(1));
    const missing = join(root, 'Missing synthetic orphan').toLowerCase();
    db.prepare('INSERT INTO assistant_project_grants (path_key,profile,runtime_sid) VALUES (?,?,?)')
      .run(missing, 'synthetic-missing', 'synthetic-runtime');
    db.exec('UPDATE assistant_project_grants SET path=NULL, identity=NULL');
    await projects.configure(id, null, update(2));
    await projects.releaseGrants();
    assert.equal(icacls(folder), before);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM assistant_project_grants').get()?.count, 0);
    assert.equal(projects.folderDiagnostics().values.folderReleaseUnverified, true);
    assert.equal(projects.folderDiagnostics().failed, false);
  });
}

test('a case-only folder rename retains the identity and allows the original grant to be revoked', windows, async t => {
  const { folder, db, projects, selection, id, update } = fixture(t);
  await projects.configure(id, selection, update(1));
  const grant = db.prepare('SELECT runtime_sid FROM assistant_project_grants').get()!;
  const renamed = folder.replace(/[^\\]+$/, name => name.toUpperCase());
  renameSync(folder, folder + ' temporary');
  renameSync(folder + ' temporary', renamed);
  assert.ok(icacls(renamed).includes(String(grant.runtime_sid)));
  await projects.configure(id, null, update(2));
  await projects.releaseGrants();
  assert.equal(icacls(renamed).includes(String(grant.runtime_sid)), false);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM assistant_project_grants').get()?.count, 0);
  assert.equal(projects.folderDiagnostics().values.folderReleaseUnverified, false);
});

test('release retains an orphan keyed by an alias while another binding uses its directory identity', windows, async t => {
  const { root, folder, db, projects, selection, id, update } = fixture(t);
  await projects.configure(id, selection, update(1));
  const binding = projects.get(id)!;
  const before = icacls(folder);
  const aliasKey = join(root, 'synthetic alias').toLowerCase();
  db.prepare(`INSERT INTO assistant_project_grants
      SELECT ?,profile,runtime_sid,helper_sid,helper_access,path,identity FROM assistant_project_grants WHERE path_key=?`)
    .run(aliasKey, binding.path_key);
  await projects.releaseGrants();
  assert.equal(icacls(folder), before);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM assistant_project_grants').get()?.count, 2);
  await projects.configure(id, null, update(2));
  await projects.releaseGrants();
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM assistant_project_grants').get()?.count, 0);
});

test('release of a replaced project folder leaves the replacement ACL alone', windows, async t => {
  const { folder, db, projects, selection, id, update } = fixture(t);
  const previous = folder + ' renamed';
  await projects.configure(id, selection, update(1));
  const grant = db.prepare('SELECT profile,runtime_sid,helper_sid,helper_access FROM assistant_project_grants').get();
  const { identity } = projects.get(id)!;
  renameSync(folder, previous);
  mkdirSync(folder);
  const before = icacls(folder);
  await projects.configure(id, null, update(2));
  await projects.releaseGrants();
  assert.equal(icacls(folder), before);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM assistant_project_grants').get()?.count, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM web_settings_audit WHERE section LIKE 'project-folder-released:%:missing'").get()?.count, 1);
  assert.equal(projects.folderDiagnostics().values.folderReleaseUnverified, true);
  assert.equal(projectWorker('verify', [previous, identity], JSON.stringify({ old: grant })), '{}');
});
