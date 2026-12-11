import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { join, parse, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import { restoreCursorHelperSchema } from '../fixtures/upgrade/cursor-helper-schema.ts';
import { restoreProjectGrantsSchema } from '../fixtures/upgrade/project-grants-schema.ts';
import { webLedgerVersion } from '../../apps/adapter/src/runs/ledger.ts';
import { parseProjectFolder, projectDirectory, projectFileIndex, projectRootDirectory } from '../../apps/adapter/src/runs/assistant-project-folders.ts';
import { ProjectGit } from '../../apps/adapter/src/runs/project-repository.ts';
import { ProjectMemory } from '../../apps/adapter/src/runs/project-memory.ts';
import { sessionPermissions, allowedModelTool, writeFileTool, writeWorkbookTool } from '../../apps/adapter/src/opencode/permissions.ts';
import { folderWorkerError } from '../../apps/adapter/src/runs/project-folder-acl.ts';
import { Doctor } from '../../apps/adapter/src/runs/doctor.ts';
import { HttpError } from '../../apps/adapter/src/http/errors.ts';

const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const error = (code: string) => (issue: unknown) => issue instanceof HttpError && issue.detail.code === code;

function isNamedOverlap(issue: unknown, name: string) {
  return issue instanceof HttpError && issue.detail.code === 'project-folder-owned-overlap' && issue.detail.params?.project === name;
}

function scaffold() {
  const scratch = resolve('.phase0/tmp');
  mkdirSync(scratch, { recursive: true });
  const root = mkdtempSync(join(scratch, 'oep-assistant-project-contract-'));
  const data = join(root, 'data');
  mkdirSync(data);
  return { root, data, folder: join(root, 'Synthetic project'), file: join(data, 'web.sqlite') };
}

test('the default projects root stays absent until the owner creates a project', { skip: process.platform !== 'win32' }, (t) => {
  const { root, data } = scaffold();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, 'Documents', 'OEP Projects');
  assert.deepEqual(projectRootDirectory(path, data, true), { path, exists: false });
  assert.equal(existsSync(join(root, 'Documents')), false);
  assert.deepEqual(projectRootDirectory(path, data, true, true), { path, exists: true });
  assert.equal(existsSync(path), true);
});

test('default project memory leaves tracked owner history available to Git, helpers and proposals',
  { skip: process.platform !== 'win32' }, async t => {
    const { root, folder, file } = scaffold();
    const store = new WebStore(file);
    const settings = store.assistantProjects!;
    t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
    const ownerPath = 'docs/history/x.md';
    const content = 'Synthetic release notes\n';
    mkdirSync(join(folder, 'docs/history'), { recursive: true });
    writeFileSync(join(folder, ownerPath), content);
    const git = (...args: string[]) => execFileSync('git', ['-C', folder, ...args], { encoding: 'utf8', windowsHide: true });
    git('init', '-q');
    git('add', ownerPath);
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'Add synthetic release notes');
    const agent = 'bi';
    await settings.configure(agent, { path: folder, mode: 'review', classification: 'unclassified', confirm: true }, seal => {
      store.updateAgent(agent, store.agents().find(({ id }) => id === agent)!.revision, {}, 'available', false, seal);
    });
    const memory = new ProjectMemory(settings, text => text);
    const signal = new AbortController().signal;
    const exclude = join(folder, '.git/info/exclude');
    const initialExclude = readFileSync(exclude, 'utf8');
    const before = await memory.read(agent);
    assert.equal(before.issue, undefined);
    assert.equal(readFileSync(exclude, 'utf8'), initialExclude);
    // Install the usual private .oep exclusion before checking that settlement leaves it byte-for-byte intact.
    await memory.save(agent, 'HANDOFF', before.revision, '# Handoff\n\n## Goal and scope\n\nSynthetic project\n', signal);
    const installedExclude = readFileSync(exclude, 'utf8');
    assert.doesNotMatch(installedExclude, /docs\/history/i);
    const { capture } = (await memory.capture(agent, false))!;
    const at = Date.now();
    const update = await memory.record(agent, randomUUID(), { id: randomUUID(), mode: 'web-chat', state: 'verified',
      createdAt: at, finishedAt: at, workspace: '', retries: 0, errors: [],
      projectMemory: { ...capture, evidence: { applied: 0, staged: 0, commands: 0, tests: 1 } } }, signal);
    assert.equal(update?.changes.handoff, true);
    assert.equal(readFileSync(exclude, 'utf8'), installedExclude);
    writeFileSync(join(folder, 'docs/history/new.md'), 'Untracked owner notes\n');
    assert.match(git('status', '--short', '--untracked-files=all'), /\?\? docs\/history\/new\.md/);
    assert.equal(memory.canRead(agent, ownerPath), false);
    // A helper reads the folder in place (DECISIONS 2026-12-07): the owner's tracked history is in its file index.
    const input = await settings.helperInput(agent, randomUUID(), signal, () => false);
    assert.equal(input.root, folder);
    assert.equal(input.files.size, 0);
    assert.ok(projectFileIndex(folder, () => {}, settings.get(agent)!.documentRoots).files.includes(ownerPath));
    const proposal = await settings.stage(agent, randomUUID(), 'helper', 'local',
      [{ path: ownerPath, before: hash(content), after: Buffer.from('Updated synthetic notes\n') }]);
    assert.equal(proposal?.files[0].path, ownerPath);
  });

test('project permissions, writer reservation, explicit apply, remote staging and direct Git revert', {
  skip: process.platform !== 'win32',
}, async (t) => {
  const { root, data, folder, file } = scaffold();
  mkdirSync(folder);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = new WebStore(file);
  const settings = store.assistantProjects!;
  settings.git = new ProjectGit(join(root, 'project-git'));
  const consent = { path: folder, mode: 'review', classification: 'unclassified', confirm: true,
    defaultBranch: 'synthetic-dev' } as const;
  const writer = 'synthetic-writer';
  const recipient = 'synthetic-recipient';
  for (const id of [writer, recipient]) store.createAgent(store.agentCreation(id, { name: id }, () => {}));
  const configure = (id: string, selection: Parameters<typeof settings.configure>[1]) => {
    const revision = store.agents().find((agent) => agent.id === id)!.revision;
    return settings.configure(id, selection, seal => store.updateAgent(id, revision, {}, 'available', false, seal));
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
    await assert.rejects(() => configure('main', consent), error('project-main-binding'));
    assert.equal(settings.view('main'), null);
    assert.equal(dacl(), prior);
    assert.throws(() => parseProjectFolder({ ...consent, defaultBranch: 'refs/../bad' }), error('project-folder-invalid'));
    // The test command is no longer accepted. Coding Change keeps running unittest discovery in its staged copy.
    assert.throws(() => parseProjectFolder({ ...consent, testCommand: 'python -m unittest discover' }), error('project-folder-invalid'));
    assert.throws(() => parseProjectFolder({ ...consent, hostId: 'synthetic-remote' }), error('project-host-unavailable'));
    for (const url of ['file:///C:/synthetic/repo.git', 'ext::sh -c touch% /tmp/pwned', 'C:\\synthetic\\repo']) {
      assert.throws(() => parseProjectFolder({ ...consent, repository: { mode: 'clone', url } }), error('project-git-url-invalid'));
    }
    assert.throws(() => parseProjectFolder({ ...consent, repository: { mode: 'clone', url: 'git@example.invalid:team/repo.git',
      username: 'synthetic', token: 'synthetic-token' } }), error('project-git-credential-invalid'));
    assert.equal(parseProjectFolder(consent)?.hostId, 'local');
    await configure(writer, consent);
    assert.equal(settings.view(writer)?.hostId, 'local');
    // Migration 050: the computer the project was opened on is recorded with the binding.
    assert.equal(settings.computerName(writer), hostname());
    assert.equal(settings.view(writer)?.computerName, hostname());
    assert.equal(settings.view(writer)?.hostAvailable, true);
    assert.equal(settings.view(writer)?.repository, null);
    assert.equal(Object.hasOwn(settings.view(writer)!, 'testCommand'), false);
    // A value saved before 1.0.15 stays stored but unused.
    record.prepare("UPDATE assistant_project_folders SET test_command='python -m unittest discover' WHERE agent_id=?").run(writer);
    const grant = record.prepare('SELECT runtime_sid AS sid FROM assistant_project_grants').get()!;
    assert.ok(dacl().includes(String(grant.sid)));
    assert.equal(settings.view(writer)?.access, 'write');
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
    assert.equal(settings.hasLegacyHelperReads(), true);
    const beforeReview = dacl();
    const revision = store.agents().find(agent => agent.id === writer)!.revision;
    await assert.rejects(() => settings.configure(writer, consent, seal =>
      store.updateAgent(writer, revision, {}, 'available', false, () => {
        assert.notEqual(dacl(), beforeReview);
        seal();
        throw new Error('synthetic legacy transaction failure');
      })), /synthetic legacy transaction failure/);
    assert.equal(dacl(), beforeReview);
    assert.equal(settings.hasLegacyHelperReads(), true);
    assert.equal(record.prepare('SELECT COUNT(*) AS count FROM assistant_project_acl_pending').get()?.count, 0);
    await configure(writer, consent);
    assert.notEqual(dacl(), beforeReview);
    assert.equal(record.prepare('SELECT helper_access FROM assistant_project_grants').get()?.helper_access, 'deny');
    assert.equal(settings.hasLegacyHelperReads(), false);
    assert.equal(record.prepare('SELECT test_command FROM assistant_project_folders WHERE agent_id=?').get(writer)?.test_command,
      'python -m unittest discover');
    await configure('bi', { ...consent, path: folder.toUpperCase() });
    assert.equal(settings.view('bi')?.access, 'read');
    await assert.rejects(() => configure('bi', { ...consent, classification: 'confidential' }), error('project-folder-owned-overlap'));

    const stage = (id: string, origin: 'local' | 'remote', before: string, next: string, who = writer,
      source: 'workflow' | 'helper' = 'workflow') => settings.stage(who, id, source, origin,
      [{ path: 'example.txt', before: hash(before), after: Buffer.from(next) }]);
    const copied = randomUUID();
    assert.equal((await stage(copied, 'local', 'original', 'helper change', writer, 'helper'))!.state, 'pending');
    assert.equal(read(), 'original');
    const readOnly = randomUUID();
    await stage(readOnly, 'local', 'original', 'read-only change', 'bi');
    // Excel output is always on, but writing into folders still needs a write binding and owner apply.
    record.prepare("INSERT INTO agent_workbook_settings VALUES ('bi',0) ON CONFLICT(agent_id) DO UPDATE SET enabled=0").run();
    for (const id of ['bi', recipient]) {
      assert.equal(store.workbookEnabled(id), true);
      const rules = sessionPermissions({ origin: 'web', agentID: id, workbook: store.workbookEnabled(id) });
      assert.equal(allowedModelTool(rules, writeWorkbookTool), true);
      assert.equal(allowedModelTool(rules, writeFileTool), false);
    }
    await assert.rejects(() => settings.apply('bi', readOnly, 'apply'), error('project-folder-conflict'));
    await assert.rejects(() => stage(randomUUID(), 'local', 'original', 'unbound change', recipient), error('project-folder-conflict'));
    assert.equal(read(), 'original');
    // The second assistant names the same physical folder with different casing. While its writer owns the folder,
    // Apply by the first assistant must wait before touching the proposal or the project.
    const locked = Promise.withResolvers<void>();
    const releaseWriter = Promise.withResolvers<void>();
    const webWrite = settings.withWriter('bi', 'synthetic-web-writer', AbortSignal.timeout(20_000), async () => {
      locked.resolve();
      await releaseWriter.promise;
    });
    await locked.promise;
    assert.equal(settings.writers.holder(settings.get(writer)!.identity), 'synthetic-web-writer');
    const applyAfterWriter = settings.apply(writer, copied, 'apply');
    try {
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(settings.detail(writer, copied).state, 'pending');
      assert.equal(read(), 'original');
    } finally { releaseWriter.resolve(); }
    await webWrite;
    assert.equal((await applyAfterWriter).state, 'applied');
    assert.equal((await settings.apply(writer, copied, 'apply')).state, 'applied');
    assert.equal(read(), 'helper change');
    assert.equal((await settings.apply(writer, copied, 'revert')).state, 'reverted');
    assert.equal(read(), 'original');

    const direct = { ...consent, mode: 'direct', confirmDirect: true } as const;
    await assert.rejects(() => configure(writer, direct), error('project-folder-git-required'));
    assert.equal(spawnSync('git', ['init', '--quiet', folder], { windowsHide: true }).status, 0);
    const remoteUrl = new URL('https://example.invalid/team/synthetic.git');
    remoteUrl.username = 'synthetic';
    remoteUrl.password = 'synthetic-secret';
    assert.equal(spawnSync('git', ['-C', folder, 'remote', 'add', 'origin', remoteUrl.href], { windowsHide: true }).status, 0);
    await configure(writer, direct);
    // OEP records the existing checkout's remote without its credentials.
    assert.deepEqual(settings.view(writer)?.repository, { url: 'https://example.invalid/team/synthetic.git', origin: 'existing' });
    assert.ok(!JSON.stringify(record.prepare('SELECT * FROM assistant_project_locations').all()).includes('synthetic-secret'));
    const remote = randomUUID();
    assert.equal((await stage(remote, 'remote', 'original', 'remote proposal'))!.state, 'pending');
    assert.equal(read(), 'original');
    const auto = randomUUID();
    assert.equal((await stage(auto, 'local', 'original', 'direct change'))!.state, 'applied');
    assert.equal(read(), 'direct change');
    await assert.rejects(() => settings.apply(writer, remote, 'apply'), error('project-file-conflict'));
    assert.equal((await settings.apply(writer, auto, 'revert')).state, 'reverted');
    assert.equal(read(), 'original');
    assert.equal((await settings.apply(writer, remote, 'apply')).state, 'applied');
    assert.equal(read(), 'remote proposal');

    mkdirSync(join(folder, 'docs'));
    const tracker = join(folder, 'docs/TASKS.md');
    writeFileSync(tracker, 'owner task');
    const edit = { path: 'docs/TASKS.md', before: hash('owner task'), after: Buffer.from('old proposal') };
    const historical = randomUUID();
    assert.equal((await settings.stage(writer, historical, 'terminal', 'local', [edit]))?.state, 'applied');
    settings.setDocumentRoot(identity, 'docs');
    const mixed = await settings.stage(writer, randomUUID(), 'terminal', 'remote', [
      { ...edit, before: hash('old proposal') },
      { path: 'example.txt', before: hash('remote proposal'), after: Buffer.from('sandbox change') },
    ]);
    assert.deepEqual(mixed?.files.map(({ path }) => path), ['example.txt']);
    assert.equal(await settings.stage(writer, randomUUID(), 'terminal', 'remote', [edit]), null);
    assert.equal((await settings.apply(writer, historical, 'revert')).state, 'reverted');
    assert.equal(readFileSync(tracker, 'utf8'), 'owner task');
    settings.setDocumentRoot(identity, '.oep');
    assert.deepEqual(settings.documentRoots(identity), ['.oep', 'docs/history']);
    assert.equal(settings.reservedDocumentReference(join(folder, 'docs/history/x.md')), true);
    assert.equal((await settings.stage(writer, randomUUID(), 'terminal', 'remote', [edit]))?.files[0].path, 'docs/TASKS.md');

    // Model an existing main binding created before C9, with a verified grant and applied proposal.
    record.prepare('UPDATE assistant_project_folders SET agent_id=\'main\' WHERE agent_id=?').run(writer);
    record.prepare('UPDATE assistant_project_changes SET agent_id=\'main\' WHERE agent_id=?').run(writer);
    await assert.rejects(() => configure('bi', { ...consent, path: join(folder, 'docs') }), (issue: unknown) =>
      issue instanceof HttpError && isNamedOverlap(issue, 'main') && issue.detail.params?.mainProject === 1);
    const mainRevision = store.agents().find(({ id }) => id === 'main')!.revision;
    const oldDacl = dacl();
    const targetRevision = store.agents().find(({ id }) => id === recipient)!.revision;
    const move = () => settings.handover(recipient, targetRevision, seal =>
      store.updateAgent('main', mainRevision, {}, 'available', false, seal));
    record.prepare("UPDATE assistant_project_changes SET state='applying' WHERE id=?").run(remote);
    await assert.rejects(move, error('project-folder-busy'));
    settings.recover();
    assert.equal(settings.detail('main', remote).state, 'applied');
    await move();
    assert.equal(settings.view('main'), null);
    assert.equal(settings.view(recipient)?.access, 'write');
    assert.equal(record.prepare('SELECT test_command FROM assistant_project_folders WHERE agent_id=?').get(recipient)?.test_command,
      'python -m unittest discover');
    assert.equal(settings.view(recipient)?.defaultBranch, consent.defaultBranch);
    assert.equal(settings.view(recipient)?.hostId, 'local');
    assert.equal(settings.computerName(recipient), hostname());
    assert.equal(settings.computerName('main'), null);
    assert.equal(settings.view('bi')?.access, 'read');
    assert.equal(dacl(), oldDacl);
    assert.equal(record.prepare('SELECT target_agent_id FROM assistant_project_handovers').get()?.target_agent_id, recipient);
    assert.equal((await settings.apply(recipient, remote, 'revert')).state, 'reverted');
    assert.equal(read(), 'original');
    await configure(recipient, null);
    assert.equal(settings.location(recipient), undefined);
    assert.equal(settings.computerName(recipient), null);
    assert.ok(dacl().includes(String(grant.sid)), 'a shared reader keeps the ACL');
    await configure('bi', { ...consent, classification: 'confidential' });
    assert.equal(settings.classificationForPath(folder), 'confidential');
    assert.equal(settings.classificationForPath(content), 'confidential');
    assert.equal(settings.classificationForPath(data), undefined);
    await assert.rejects(() => stage(randomUUID(), 'local', 'remote proposal', 'prohibited', 'bi', 'helper'),
      error('project-folder-conflict'));
    await configure('bi', null);
    // The folder rules are released after the transaction (DECISIONS 2026-12-02 Project archive).
    await settings.releaseGrants();
    assert.equal(dacl(), prior);
    assert.equal(record.prepare('SELECT COUNT(*) AS count FROM assistant_project_grants').get()?.count, 0);
    assert.equal(read(), 'original');
  } finally { record.close(); store.close(); }
});

test('large project permission grants yield to the adapter and publish only after inheritance', {
  skip: process.platform !== 'win32',
}, async (t) => {
  const { root, file, folder } = scaffold();
  const store = new WebStore(file);
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  using db = new DatabaseSync(file);
  const settings = store.assistantProjects!;
  const id = 'synthetic-large';
  const selection = { path: folder, mode: 'review', classification: 'unclassified', confirm: true } as const;
  let descendant = '';
  for (let directory = 0; directory < 100; directory++) {
    const nested = join(folder, 'group-' + Math.floor(directory / 10), 'sub-' + directory);
    mkdirSync(nested, { recursive: true });
    for (let entry = 0; entry < 240; entry++) {
      descendant = join(nested, 'fixture-' + entry + '.txt');
      writeFileSync(descendant, 'synthetic');
    }
  }
  const save = settings.configure(id, selection, seal => store.createAgent(store.agentCreation(id, { name: 'Synthetic' }, () => {}, seal)));
  assert.equal(settings.folderDiagnostics().values.folderPreparing, 1);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(store.agents().some(agent => agent.id === id), false);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM assistant_project_acl_pending').get()?.count, 1);
  await assert.rejects(() => settings.configure('bi', { ...selection, path: join(folder, 'group-0') }, () => {}),
    error('project-folder-preparing'));
  await save;
  assert.equal(settings.view(id)?.access, 'write');
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM assistant_project_acl_pending').get()?.count, 0);
  const sid = String(db.prepare('SELECT runtime_sid FROM assistant_project_grants').get()?.runtime_sid);
  const dacl = spawnSync('icacls.exe', [descendant], { encoding: 'utf8', windowsHide: true });
  assert.equal(dacl.status, 0);
  assert.ok(dacl.stdout.includes(sid), 'the deepest file inherited the runtime rules');
  const doctor = new Doctor();
  doctor.readFrom('settings', () => {
    const { failed, ...diagnostics } = settings.folderDiagnostics();
    return { status: failed ? 'degraded' : 'ok', ...diagnostics };
  });
  const overlap = settings.configure('bi', { ...selection, path: join(folder, 'group-0') }, () => assert.fail('unexpected commit'));
  await assert.rejects(overlap, (issue: unknown) => error('project-folder-owned-overlap')(issue) &&
    /重疊/.test((issue as HttpError).detail.text));
  const report = doctor.status('settings');
  assert.ok('values' in report);
  assert.equal(report.status, 'ok');
  assert.equal(report.values.folderIssue, undefined);
  await settings.configure(id, null, seal => store.updateAgent(id, 1, {}, 'available', false, seal));
  await settings.releaseGrants();
});

test('a failed settings transaction restores ACL inheritance and removes the pending record', {
  skip: process.platform !== 'win32',
}, async (t) => {
  const { root, file, folder } = scaffold();
  const store = new WebStore(file);
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  using db = new DatabaseSync(file);
  const settings = store.assistantProjects!;
  const child = join(folder, 'nested', 'fixture.txt');
  mkdirSync(join(folder, 'nested'), { recursive: true });
  writeFileSync(child, 'synthetic');
  const rules = () => {
    const result = spawnSync('icacls.exe', [child], { encoding: 'utf8', windowsHide: true });
    assert.equal(result.status, 0);
    return result.stdout;
  };
  const before = rules();
  await assert.rejects(() => settings.configure('synthetic-rollback',
    { path: folder, mode: 'review', classification: 'unclassified', confirm: true },
    seal => store.createAgent(store.agentCreation('synthetic-rollback', { name: 'Synthetic' }, () => {}, () => {
      assert.notEqual(rules(), before);
      seal();
      throw new Error('synthetic transaction failure');
    }))), /synthetic transaction failure/);
  assert.equal(settings.view('synthetic-rollback'), null);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM assistant_project_grants').get()?.count, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM assistant_project_acl_pending').get()?.count, 0);
  assert.equal(rules(), before);
});

test('a failed ACL compensation is recovered on the next adapter start', {
  skip: process.platform !== 'win32',
}, async (t) => {
  const { root, file, folder } = scaffold();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(folder);
  const store = new WebStore(file);
  const python = process.env.OEP_PYTHON;
  try {
    await assert.rejects(() => store.assistantProjects!.configure('synthetic-recovery',
      { path: folder, mode: 'review', classification: 'unclassified', confirm: true }, () => {
        process.env.OEP_PYTHON = join(root, 'missing-python.exe');
        throw new Error('synthetic commit failure');
      }), /synthetic commit failure/);
    const settings = store.assistantProjects!;
    assert.equal(settings.folderDiagnostics().values.folderIssue, 'python-missing');
    await assert.rejects(() => settings.configure('bi', { path: folder, mode: 'review', classification: 'unclassified', confirm: true },
      () => assert.fail('unexpected commit')), error('project-folder-python-missing'));
    assert.equal(settings.folderDiagnostics().values.folderStage, 'validate');
  } finally {
    if (python === undefined) delete process.env.OEP_PYTHON;
    else process.env.OEP_PYTHON = python;
    store.close();
  }

  using db = new DatabaseSync(file);
  const pending = db.prepare('SELECT new_grant FROM assistant_project_acl_pending').get();
  assert.ok(pending);
  const sid = JSON.parse(String(pending.new_grant)).runtime_sid;
  const rules = () => spawnSync('icacls.exe', [folder], { encoding: 'utf8', windowsHide: true }).stdout;
  assert.ok(rules().includes(sid));
  const reopened = new WebStore(file);
  try { await reopened.assistantProjects!.releaseGrants(); }
  finally { reopened.close(); }
  assert.ok(!rules().includes(sid));
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM assistant_project_acl_pending').get()?.count, 0);
});

test('ACL timeout and script policy failures use bounded diagnostic codes', () => {
  const timeout = folderWorkerError('grant', 'oep-acl:timeout:1', 1);
  assert.equal(timeout.detail.code, 'project-folder-timeout');
  assert.equal(timeout.mayHaveChanged, true);
  assert.equal(folderWorkerError('grant', '', 'ETIMEDOUT').kind, 'timeout');
  assert.equal(folderWorkerError('grant', 'oep-acl:execution-policy:0', 1).detail.code, 'project-folder-execution-policy');
  assert.equal(folderWorkerError('validate', 'synthetic raw stderr', 'ENOENT').detail.code, 'project-folder-python-missing');
  assert.equal(folderWorkerError('grant', 'oep-acl:synthetic raw stderr:1', 1).detail.code, 'project-folder-worker-failed');
});

test('archived projects retain exclusive folder ownership and identify how to free it', {
  skip: process.platform !== 'win32',
}, async t => {
  const { root, file } = scaffold();
  const store = new WebStore(file);
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  const projects = store.assistantProjects!;
  const parent = join(root, 'parent');
  const folder = join(parent, 'Archived fixture');
  const child = join(folder, 'child');
  mkdirSync(child, { recursive: true });
  const selection = { path: folder, mode: 'review', classification: 'unclassified', confirm: true } as const;
  const id = 'synthetic-archive';
  await projects.configure(id, selection, seal => store.createAgent(store.agentCreation(id, { name: 'Synthetic' }, () => {}, seal)));
  store.updateAgent(id, 1, null, 'available');
  for (const path of [parent, folder, child]) {
    await assert.rejects(() => projects.configure('bi', { ...selection, path }, () => assert.fail('unexpected commit'), undefined, name => 'Displayed ' + name),
      (error: unknown) => {
        assert.ok(error instanceof HttpError);
        assert.equal(error.detail.code, 'project-folder-archived-overlap');
        assert.deepEqual(error.detail.params, { project: 'Displayed Synthetic' });
        assert.match(error.detail.text, /取消封存.*解除綁定/);
        assert.ok(!error.detail.text.includes(folder));
        return true;
      });
  }
  store.restoreAgent(id, 2);
  await projects.configure(id, null, seal => store.updateAgent(id, 3, {}, 'available', false, seal));
  await projects.releaseGrants();
  const biRevision = store.agents().find(({ id }) => id === 'bi')!.revision;
  await projects.configure('bi', selection, seal => store.updateAgent('bi', biRevision, {}, 'available', false, seal));
  assert.equal(projects.view('bi')?.access, 'write');
});

test('a recreated project folder needs a fresh grant and cannot be assigned over another binding', {
  skip: process.platform !== 'win32',
}, async t => {
  const { root, file, folder } = scaffold();
  const store = new WebStore(file);
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  const projects = store.assistantProjects!;
  const selection = { path: folder, mode: 'review', classification: 'unclassified', confirm: true } as const;
  const id = 'synthetic-recreated';
  mkdirSync(folder);
  await projects.configure(id, selection, seal => store.createAgent(store.agentCreation(id, { name: 'Synthetic' }, () => {}, seal)));
  const original = projects.get(id)!;
  rmSync(folder, { recursive: true });
  mkdirSync(folder);
  await assert.rejects(() => projects.configure('bi', selection, () => assert.fail('unexpected commit')),
    error('project-folder-recreated-overlap'));
  assert.equal(projects.get(id)?.identity, original.identity);
  await projects.configure(id, selection, seal => store.updateAgent(id, 1, {}, 'available', false, seal));
  const rebuilt = projects.get(id)!;
  assert.notEqual(rebuilt.identity, original.identity);
  assert.equal(projects.terminalDirectory(id, rebuilt.revision), folder);
});

test('rebinding waits for an active release and can replace recorded rules after a failed release', {
  skip: process.platform !== 'win32',
}, async t => {
  const { root, file, folder } = scaffold();
  const store = new WebStore(file);
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  const projects = store.assistantProjects!;
  const id = 'synthetic-release';
  const selection = { path: folder, mode: 'review', classification: 'unclassified', confirm: true } as const;
  mkdirSync(folder);
  await projects.configure(id, selection, seal => store.createAgent(store.agentCreation(id, { name: 'Synthetic' }, () => {}, seal)));
  const update = (revision: number) => (seal: () => void) => store.updateAgent(id, revision, {}, 'available', false, seal);
  await projects.configure(id, null, update(1));
  const release = projects.releaseGrants();
  await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(() => projects.configure(id, selection, update(2)), error('project-folder-releasing'));
  await release;
  await projects.configure(id, selection, update(2));
  await projects.configure(id, null, update(3));
  const python = process.env.OEP_PYTHON;
  process.env.OEP_PYTHON = join(root, 'missing-python.exe');
  try { await projects.releaseGrants(); }
  finally {
    if (python === undefined) delete process.env.OEP_PYTHON;
    else process.env.OEP_PYTHON = python;
  }
  using db = new DatabaseSync(file);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM assistant_project_grants').get()?.count, 1);
  await projects.configure(id, selection, update(4));
  assert.equal(projects.terminalDirectory(id, projects.get(id)!.revision), folder);
});

test('removing a project never waits on its folder: missing, moved and failed releases', {
  skip: process.platform !== 'win32',
}, async (t) => {
  const { root, file } = scaffold();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = new WebStore(file);
  const settings = store.assistantProjects!;
  const record = new DatabaseSync(file);
  const sddl = (folder: string) => {
    const script = '([IO.DirectoryInfo]::new($env:OEP_TEST_PROJECT_FOLDER).GetAccessControl()).GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]::Access)';
    const bin = join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe');
    const command = spawnSync(bin, ['-NoProfile', '-NonInteractive', '-Command', script], {
      env: { ...process.env, OEP_TEST_PROJECT_FOLDER: folder }, encoding: 'utf8', windowsHide: true,
    });
    assert.equal(command.status, 0, command.stderr);
    return command.stdout.trim();
  };
  const grants = () => Number(record.prepare('SELECT COUNT(*) AS count FROM assistant_project_grants').get()?.count);
  const audit = (prefix: string) => record.prepare('SELECT section FROM web_settings_audit WHERE section LIKE ? ORDER BY id')
    .all(prefix + '%').map(({ section }) => String(section));
  const bind = async (id: string, folder: string) => {
    mkdirSync(folder);
    writeFileSync(join(folder, 'source.txt'), 'synthetic source ' + id);
    store.createAgent(store.agentCreation(id, { name: id }, () => {}));
    await settings.configure(id, { path: folder, mode: 'review', classification: 'unclassified', confirm: true },
      seal => store.updateAgent(id, 1, {}, 'available', false, seal));
    return String(record.prepare('SELECT g.runtime_sid AS sid FROM assistant_project_grants g JOIN assistant_project_folders f ON f.path_key=g.path_key WHERE f.agent_id=?')
      .get(id)?.sid);
  };
  const remove = (id: string) => {
    const revision = store.agents().find((agent) => agent.id === id)!.revision;
    return settings.withAgentRemoval(id, async detach => { store.updateAgent(id, revision, null, 'available', false, detach); });
  };
  try {
    const missing = join(root, 'Missing project');
    await bind('synthetic-missing', missing);
    rmSync(missing, { recursive: true, force: true });
    const moved = join(root, 'Moved project');
    const movedSid = await bind('synthetic-moved', moved);
    renameSync(moved, moved + ' renamed');
    const failing = join(root, 'Failing project');
    const failingSid = await bind('synthetic-failing', failing);
    assert.ok(sddl(failing).includes(failingSid));
    // Before this change each removal ran the ACL worker inside the request and failed with project-folder-conflict.
    const python = process.env.OEP_PYTHON;
    process.env.OEP_PYTHON = join(root, 'missing-python.exe');
    try {
      for (const id of ['synthetic-missing', 'synthetic-moved', 'synthetic-failing']) await remove(id);
      assert.deepEqual(store.agents().filter(({ id }) => id.startsWith('synthetic-')).map(({ state }) => state), ['archived', 'archived', 'archived']);
      assert.equal(grants(), 3);
      await settings.releaseGrants();
    } finally {
      if (python === undefined) delete process.env.OEP_PYTHON;
      else process.env.OEP_PYTHON = python;
    }
    // The missing and moved folders no longer hold the rules at their path; the failed release keeps its record.
    assert.equal(grants(), 1);
    assert.deepEqual(audit('project-folder-release-failed:'), ['project-folder-release-failed:' +
      String(record.prepare('SELECT profile FROM assistant_project_grants').get()?.profile)]);
    assert.equal(audit('project-folder-released:').length, 2);
    assert.ok(audit('project-folder-released:').every((event) => event.endsWith(':missing')));
    assert.ok(sddl(failing).includes(failingSid));
    await settings.releaseGrants();
    assert.equal(grants(), 0);
    assert.equal(sddl(failing).includes(failingSid), false);
    assert.equal(readFileSync(join(failing, 'source.txt'), 'utf8'), 'synthetic source synthetic-failing');
    // A renamed folder keeps OEP's inert rules; the owner's files are never touched.
    assert.ok(sddl(moved + ' renamed').includes(movedSid));
    assert.equal(readFileSync(join(moved + ' renamed', 'source.txt'), 'utf8'), 'synthetic source synthetic-moved');
  } finally { record.close(); store.close(); }
});

test('v20 assistant settings migration preserves legacy ownership and rolls back an incomplete upgrade', () => {
  const { file } = scaffold();
  new WebStore(file).close();
  const fixture = new DatabaseSync(file);
  restoreCursorHelperSchema(fixture, false);
  fixture.exec(`
    DROP TABLE plugin_events;
    DROP TABLE plugin_event_admissions;
    DROP TABLE plugin_mailbox_settings;
    DROP TABLE plugin_intakes;
    DROP TABLE attention_seen; DROP TABLE attention_observed; DROP TABLE attention_preferences;
    DROP TABLE agent_workbook_settings;
    DROP TABLE web_project_settings; DROP TABLE assistant_project_locations; DROP TABLE kb_git_editions; DROP TABLE kb_git_subscriptions; DROP TABLE kb_git_publishers; DROP TABLE kb_git_signer; DROP TABLE assistant_project_handovers;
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

test('v23 project settings migrate existing bindings with empty metadata and handover history', (t) => {
  const { root, file, folder } = scaffold();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  new WebStore(file).close();
  {
    using db = new DatabaseSync(file);
    restoreCursorHelperSchema(db, false);
    restoreProjectGrantsSchema(db);
    db.exec(`
      DROP TABLE web_project_settings; DROP TABLE assistant_project_locations; DROP TABLE kb_git_editions; DROP TABLE kb_git_subscriptions; DROP TABLE kb_git_publishers; DROP TABLE kb_git_signer;
      DROP TABLE agent_task_conversations; DROP TABLE scheduled_agent_occurrences; DROP TABLE scheduled_agent_tasks;
      DROP TABLE plugin_events;
      DROP TABLE plugin_event_admissions;
      DROP TABLE plugin_mailbox_settings;
      DROP TABLE plugin_intakes;
      DROP TABLE assistant_project_handovers;
      ALTER TABLE assistant_project_folders DROP COLUMN test_command;
      ALTER TABLE assistant_project_folders DROP COLUMN default_branch;
      ALTER TABLE assistant_project_changes DROP COLUMN regeneration;
      DROP TABLE agent_workbook_settings;
      DROP TABLE attention_seen; DROP TABLE attention_observed; DROP TABLE attention_preferences;
      PRAGMA user_version=23;
    `);
    db.prepare('INSERT INTO assistant_project_folders VALUES (?,?,?,?,?,?,?,?)')
      .run('main', folder, folder.toLowerCase(), '1:2:3', 'public', 'review', 'write', 1);
  }
  const migrated = new WebStore(file);
  try {
    assert.deepEqual(migrated.assistantProjects!.view('main'), {
      path: folder, classification: 'public', mode: 'review', access: 'write', revision: 1,
      defaultBranch: null, hostId: 'local', computerName: hostname(), hostAvailable: true, repository: null,
    });
  } finally { migrated.close(); }
  using db = new DatabaseSync(file);
  assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, webLedgerVersion);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM assistant_project_handovers').get()?.count, 0);
});
