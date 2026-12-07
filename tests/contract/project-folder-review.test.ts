import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { agentManagement } from '../../apps/adapter/src/http/agents.ts';
import { HttpError } from '../../apps/adapter/src/http/errors.ts';
import { Doctor } from '../../apps/adapter/src/runs/doctor.ts';
import { changeProjectAcl, projectWorker, type Grant } from '../../apps/adapter/src/runs/project-folder-acl.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import { inspectWorkspaceDirectory } from '../../apps/adapter/src/runs/workspace.ts';
import { helperAdapterRuntime } from '../fixtures/external-helpers/memory-cli.ts';

const windows = { skip: process.platform !== 'win32' };
const isCode = (code: string) => (error: unknown) => error instanceof HttpError && error.detail.code === code;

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
  const { db, projects, id, selection } = fixture(t);
  await assert.rejects(() => projects.configure(id, selection, () => {}), isCode('project-folder-worker-failed'));
  assert.equal(projects.view(id), null);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM assistant_project_acl_pending').get()?.count, 0);
});

test('a release checks the same invariant Unicode profile as a grant inside the worker', windows, async t => {
  const { folder } = fixture(t, 'Synthetic Ü-ΑΣ');
  const { info: { dev, ino, birthtimeNs } } = inspectWorkspaceDirectory(folder);
  const identity = [dev, ino, birthtimeNs].join(':');
  const grant = JSON.parse(projectWorker('plan', [folder, identity], '{}')) as Grant;
  if (grant.helper_sid) grant.helper_access = 'deny';
  const signal = new AbortController().signal;
  const report = () => {};
  await changeProjectAcl('grant', folder, identity, { next: grant }, signal, report);
  const stale = { old: grant, expectedProfile: 'f'.repeat(32) };
  assert.equal(await changeProjectAcl('release', folder, identity, stale, signal, report), 'different');
  assert.equal(projectWorker('verify', [folder, identity], JSON.stringify({ old: grant })), '{}');
  const current = { old: grant, expectedProfile: grant.profile };
  assert.equal(await changeProjectAcl('release', folder, identity, current, signal, report), 'changed');
  assert.throws(() => projectWorker('verify', [folder, identity], JSON.stringify({ old: grant })), isCode('project-folder-conflict'));
});
