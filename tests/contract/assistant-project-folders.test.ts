import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, parse } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import { webLedgerVersion } from '../../apps/adapter/src/runs/ledger.ts';
import { projectDirectory } from '../../apps/adapter/src/runs/assistant-project-folders.ts';
import { HttpError } from '../../apps/adapter/src/http/errors.ts';

const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const error = (code: string) => (issue: unknown) => issue instanceof HttpError && issue.detail.code === code;

function scaffold() {
  const root = mkdtempSync(join(tmpdir(), 'oep-assistant-project-contract-'));
  const data = join(root, 'data');
  const folder = join(root, 'Synthetic project');
  mkdirSync(data);
  mkdirSync(folder);
  return { root, data, folder, file: join(data, 'web.sqlite') };
}

test('project permissions, writer reservation, explicit apply, remote staging and direct Git revert', {
  skip: process.platform !== 'win32',
}, async () => {
  const { data, folder, file } = scaffold();
  const store = new WebStore(file);
  const settings = store.assistantProjects!;
  const consent = { path: folder, mode: 'review', classification: 'unclassified', confirm: true } as const;
  const configure = (id: string, selection: Parameters<typeof settings.configure>[1]) => {
    const revision = store.agents().find((agent) => agent.id === id)!.revision;
    const undo: (() => void)[] = [];
    try { store.updateAgent(id, revision, {}, 'available', false, () => settings.configure(id, selection, undo)); }
    catch (cause) { for (const operation of undo.reverse()) operation(); throw cause; }
  };
  const record = new DatabaseSync(file);
  const content = join(folder, 'example.txt');
  const read = () => readFileSync(content, 'utf8');
  const dacl = () => {
    const script = '([IO.DirectoryInfo]::new($env:OEP_TEST_PROJECT_FOLDER).GetAccessControl()).GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]::Access)';
    const bin = join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe');
    const command = spawnSync(bin, ['-NoProfile', '-NonInteractive', '-Command', script], {
      env: { ...process.env, OEP_TEST_PROJECT_FOLDER: folder }, encoding: 'utf8', windowsHide: true,
    });
    assert.equal(command.status, 0, command.stderr);
    return command.stdout.trim();
  };
  try {
    for (const invalid of [data, homedir(), parse(data).root, process.env.SystemRoot!, process.env.ProgramFiles!]) {
      assert.throws(() => projectDirectory(invalid, data), error('project-folder-invalid'));
    }
    assert.throws(() => projectDirectory('\\\\invalid\\project', data), error('project-folder-invalid'));
    const prior = dacl();
    writeFileSync(content, 'original');
    configure('main', consent);
    const grant = record.prepare('SELECT runtime_sid AS sid FROM assistant_project_grants').get()!;
    assert.ok(dacl().includes(String(grant.sid)));
    assert.equal(settings.view('main')?.access, 'write');
    const currentGrant = record.prepare('SELECT * FROM assistant_project_grants').get()!;
    const legacy = { ...currentGrant, helper_sid: 'S-1-5-21-1234-5678-9012-3456', helper_access: 'read' };
    const identity = String(record.prepare('SELECT identity FROM assistant_project_folders').get()?.identity);
    const powershell = join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe');
    const fixture = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File',
      'scripts/windows/project-folder-acl.ps1', '-Operation', 'change', '-ProjectPath', folder, '-Identity', identity], {
      input: JSON.stringify({ old: currentGrant, next: legacy }), encoding: 'utf8', windowsHide: true,
    });
    assert.equal(fixture.status, 0, fixture.stderr);
    record.prepare("UPDATE assistant_project_grants SET helper_sid=?, helper_access='read'").run(legacy.helper_sid);
    assert.equal(settings.view('main')?.helperAccessReview, true);
    assert.equal(settings.hasLegacyHelperReads(), true);
    const beforeReview = dacl();
    configure('main', consent);
    assert.notEqual(dacl(), beforeReview);
    assert.equal(record.prepare('SELECT helper_access FROM assistant_project_grants').get()?.helper_access, 'deny');
    assert.equal(settings.hasLegacyHelperReads(), false);
    assert.equal(settings.view('main')?.helperAccessReview, undefined);
    configure('bi', consent);
    assert.equal(settings.view('bi')?.access, 'read');
    assert.throws(() => configure('bi', { ...consent, classification: 'confidential' }), error('project-folder-conflict'));

    const stage = (id: string, origin: 'local' | 'remote', before: string, next: string, who = 'main',
      source: 'workflow' | 'helper' = 'workflow') => settings.stage(who, id, source, origin,
      [{ path: 'example.txt', before: hash(before), after: Buffer.from(next) }]);
    const copied = randomUUID();
    assert.equal((await stage(copied, 'local', 'original', 'helper change', 'main', 'helper')).state, 'pending');
    assert.equal(read(), 'original');
    const readOnly = randomUUID();
    await stage(readOnly, 'local', 'original', 'read-only change', 'bi');
    await assert.rejects(() => settings.apply('bi', readOnly, 'apply'), error('project-folder-conflict'));
    assert.equal((await settings.apply('main', copied, 'apply')).state, 'applied');
    assert.equal((await settings.apply('main', copied, 'apply')).state, 'applied');
    assert.equal(read(), 'helper change');
    assert.equal((await settings.apply('main', copied, 'revert')).state, 'reverted');
    assert.equal(read(), 'original');

    const direct = { ...consent, mode: 'direct', confirmDirect: true } as const;
    assert.throws(() => configure('main', direct), error('project-folder-git-required'));
    assert.equal(spawnSync('git', ['init', '--quiet', folder], { windowsHide: true }).status, 0);
    configure('main', direct);
    const remote = randomUUID();
    assert.equal((await stage(remote, 'remote', 'original', 'remote proposal')).state, 'pending');
    assert.equal(read(), 'original');
    const auto = randomUUID();
    assert.equal((await stage(auto, 'local', 'original', 'direct change')).state, 'applied');
    assert.equal(read(), 'direct change');
    await assert.rejects(() => settings.apply('main', remote, 'apply'), error('project-file-conflict'));
    assert.equal((await settings.apply('main', auto, 'revert')).state, 'reverted');
    assert.equal(read(), 'original');
    assert.equal((await settings.apply('main', remote, 'apply')).state, 'applied');
    assert.equal(read(), 'remote proposal');

    configure('main', null);
    assert.ok(dacl().includes(String(grant.sid)), 'a shared reader keeps the ACL');
    configure('bi', { ...consent, classification: 'confidential' });
    assert.equal(settings.classificationForPath(folder), 'confidential');
    assert.equal(settings.classificationForPath(content), 'confidential');
    assert.equal(settings.classificationForPath(data), undefined);
    await assert.rejects(() => stage(randomUUID(), 'local', 'remote proposal', 'prohibited', 'bi', 'helper'),
      error('project-folder-conflict'));
    configure('bi', null);
    assert.equal(dacl(), prior);
    assert.equal(read(), 'remote proposal');
  } finally { record.close(); store.close(); }
});

test('v20 assistant settings migration preserves legacy ownership and rolls back an incomplete upgrade', () => {
  const { file } = scaffold();
  new WebStore(file).close();
  const fixture = new DatabaseSync(file);
  fixture.exec(`
    DROP TABLE plugin_intakes;
    DROP TABLE external_helper_limits;
    DROP TABLE agent_workbook_settings;
    DROP TABLE web_confidential_sessions;
    DROP TABLE web_tool_audit;
    DROP TABLE gateway_search_settings;
    DROP TABLE agent_web_settings;
    DROP TABLE assistant_project_changes;
    DROP TABLE assistant_project_grants;
    DROP TABLE assistant_project_folders;
    DROP TABLE agent_delegation_settings;
    CREATE TABLE assistant_project_folders (obstruction INTEGER);
    PRAGMA user_version=20;
  `);
  const existing = fixture.prepare('SELECT * FROM agent_workspaces ORDER BY id').all();
  assert.throws(() => new WebStore(file), /already exists/);
  assert.equal(fixture.prepare('PRAGMA user_version').get()?.user_version, 20);
  assert.equal(fixture.prepare("SELECT 1 FROM sqlite_schema WHERE name='agent_delegation_settings'").get(), undefined);
  fixture.exec('DROP TABLE assistant_project_folders;');
  new WebStore(file).close();
  assert.equal(fixture.prepare('PRAGMA user_version').get()?.user_version, webLedgerVersion);
  assert.deepEqual(fixture.prepare('SELECT * FROM agent_workspaces ORDER BY id').all(), existing);
  assert.equal(fixture.prepare('SELECT COUNT(*) AS count FROM assistant_project_folders').get()?.count, 0);
  fixture.close();
});
