import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { HttpError } from '../../apps/adapter/src/http/errors.ts';
import { checkProjectPreview } from '../../apps/adapter/src/runs/assistant-project-folders.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import { changeProjectAcl, projectWorkerEnv, type Grant } from '../../apps/adapter/src/runs/project-folder-acl.ts';
import { inspectWorkspaceDirectory } from '../../apps/adapter/src/runs/workspace.ts';
import { atRepo, oepPython } from '../../apps/launcher/src/paths.ts';

const agent = 'synthetic-explorer';
const windows = { skip: process.platform !== 'win32' };
const conflict = (error: unknown) => error instanceof HttpError && error.detail.code === 'project-folder-conflict';

function fixture(t: TestContext) {
  const scratch = resolve('.phase0/tmp');
  mkdirSync(scratch, { recursive: true });
  const root = mkdtempSync(join(scratch, 'oep-project-navigation-'));
  const folder = join(root, 'Synthetic project');
  const data = join(root, 'data');
  mkdirSync(folder);
  mkdirSync(data);
  const file = join(data, 'web.sqlite');
  const store = new WebStore(file);
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  const projects = store.assistantProjects!;
  const bind = async () => {
    await projects.configure(agent, { path: folder, mode: 'review', classification: 'unclassified', confirm: true }, seal =>
      store.createAgent(store.agentCreation(agent, { name: 'Synthetic explorer' }, () => {}, seal)));
    return projects.get(agent)!;
  };
  return { root, folder, data, file, projects, bind };
}

test('the navigation worker reads multiple requests and rechecks ACLs, identity and ancestry', windows, async t => {
  const { root, folder, file, projects, bind } = fixture(t);
  const sibling = join(root, 'outside');
  mkdirSync(sibling);
  writeFileSync(join(folder, 'sample.txt'), 'synthetic');
  const { path, identity, path_key, revision } = await bind();
  symlinkSync(sibling, join(folder, 'linked'), 'junction');
  using db = new DatabaseSync(file);
  const grant = db.prepare('SELECT profile, runtime_sid, helper_sid, helper_access FROM assistant_project_grants WHERE path_key=?')
    .get(path_key) as Grant;
  const child = spawn(oepPython(), ['-I', '-B', atRepo('workers/files/windows_project.py'), 'navigation'], {
    env: projectWorkerEnv(), windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], signal: AbortSignal.timeout(30_000),
  });
  child.on('error', () => {});
  const closed = new Promise<number | null>(resolve => child.once('close', resolve));
  const reader = createInterface({ input: child.stdout });
  const lines = reader[Symbol.asyncIterator]();
  let sequence = 0;
  const send = async (request: object | string) => {
    const id = typeof request === 'string' ? null : ++sequence;
    await new Promise<void>((resolve, reject) => child.stdin.write((typeof request === 'string' ? request : JSON.stringify({ id, request })) + '\n',
      error => error ? reject(error) : resolve()));
    const { value, done } = await lines.next();
    assert.equal(done, false);
    const reply = JSON.parse(value);
    assert.equal(reply.id, id);
    return reply.result;
  };
  const verify = { operation: 'verify', path, identity, grant };
  const explore = { ...verify, operation: 'explore', relative: '' };
  const list = () => projects.explore(agent, revision, { path: '', hideNoise: true }, AbortSignal.timeout(10_000));
  const acl = (stage: 'grant' | 'release', rules: { old?: Grant; next?: Grant }, target = identity) =>
    changeProjectAcl(stage, path, target, rules, AbortSignal.timeout(10_000), issue => assert.fail(JSON.stringify(issue)));
  try {
    assert.deepEqual(await send('{'), { issue: 'request' });
    assert.deepEqual(await send({ operation: 'write', path }), { issue: 'request' });
    assert.deepEqual(await send({ operation: 'expand', path }), { path });
    assert.deepEqual(await send({ operation: 'attributes', path: join(folder, 'linked') }), { issue: 'path' });
    assert.deepEqual(await send(verify), { verified: true });
    const listing = await send(explore);
    assert.equal(listing.truncated, false);
    assert.deepEqual(listing.entries.map((entry: { name: string }) => entry.name), ['sample.txt']);
    for (const relative of ['../outside', 'linked']) assert.equal((await send({ ...explore, relative })).issue, 'entry');
    assert.equal((await list()).entries[0].name, 'sample.txt');
    await acl('release', { old: grant });
    assert.equal((await send(verify)).issue, 'acl');
    await assert.rejects(list, conflict);
    await acl('grant', { next: grant });
    assert.deepEqual(await send(verify), { verified: true });
    renameSync(folder, join(root, 'previous project'));
    mkdirSync(folder);
    const { info: { dev, ino, birthtimeNs } } = inspectWorkspaceDirectory(folder);
    assert.notEqual(String(ino), identity.split(':')[1]);
    const replacement = [dev, ino, birthtimeNs].join(':');
    await acl('grant', { next: grant }, replacement);
    assert.deepEqual(await send({ operation: 'expand', path }), { path });
    assert.deepEqual(await send({ ...verify, identity: replacement }), { verified: true });
    assert.equal((await send(verify)).issue, 'acl');
    assert.equal((await send(explore)).issue, 'acl');
    await assert.rejects(list, conflict);
  } finally {
    child.stdin.end();
    await closed;
    reader.close();
  }
  assert.equal(await closed, 0);
});

test('navigation reports unavailable Python before reading the folder', windows, async t => {
  const { root, data, file, bind } = fixture(t);
  const binding = await bind();
  using db = new DatabaseSync(file);
  const grant = db.prepare('SELECT profile,runtime_sid,helper_sid,helper_access FROM assistant_project_grants').get() as Grant;
  const previous = process.env.OEP_PYTHON;
  const missing = join(root, 'synthetic-missing-python.exe');
  process.env.OEP_PYTHON = missing;
  try {
    if (oepPython() !== missing) { t.skip('The checkout has bundled Python'); return; }
    await assert.rejects(() => checkProjectPreview(binding, data, grant, '', new Int32Array(new SharedArrayBuffer(4)), () => {}),
      (error: unknown) => error instanceof HttpError && error.detail.code === 'project-folder-python-missing');
  } finally {
    if (previous === undefined) delete process.env.OEP_PYTHON;
    else process.env.OEP_PYTHON = previous;
  }
});

test('reopening the Explorer for 5,000 files stays within the warm CI budget', windows, async t => {
  const { folder, projects, bind } = fixture(t);
  for (let group = 0; group < 10; group++) {
    const directory = join(folder, 'group-' + group, 'nested');
    mkdirSync(directory, { recursive: true });
    for (let file = 0; file < 500; file++) writeFileSync(join(directory, 'file-' + file + '.txt'), 'synthetic');
  }
  const { revision } = await bind();
  const open = async () => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
    const listening = projects.watchFiles(agent, revision, signal, { hideNoise: true, changed() {}, failed() {} });
    try {
      const [listing] = await Promise.all([projects.explore(agent, revision, { path: '', hideNoise: true }, signal), listening]);
      assert.equal(listing.entries.length, 10);
    } finally {
      controller.abort();
      const stop = await listening.catch(() => undefined);
      stop?.();
    }
  };
  await open();
  const start = performance.now();
  for (let attempt = 0; attempt < 8; attempt++) await open();
  const elapsed = performance.now() - start;
  assert.ok(elapsed < 2200, `Eight warm Explorer openings took ${Math.round(elapsed)} ms`);
});
