// The generic Application calls of the Knowledge pipeline design (§6.2): files.pick, jobs.start staging and output
// handles, the start timer after staging, repo.* through worker and page, the repo-file preview and the error codes the
// page sees. Synthetic Application and data only, in a temporary OEP_DATA_DIR folder.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { findGit } from '../../apps/adapter/src/knowledge-git/git.ts';
import { repoPreviewPolicy } from '../../apps/adapter/src/plugins/http.ts';
import { verifyPackage } from '../../apps/adapter/src/plugins/package.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { sampleID, samplePlugin } from '../fixtures/plugins/package.ts';
import { dataDirectory } from './test-data.ts';

const route = '/api/applications/' + sampleID;
const worker = sampleID + '.worker';
const workerSource = readFileSync(new URL('../fixtures/plugins/pipeline-worker.py', import.meta.url));

function runtimeStub(root: string) {
  return { root, version: '2.3.2', alias: 'synthetic-plugin', aliases: ['synthetic-plugin'], builtInAliases: ['synthetic-plugin'],
    aliasHealth: () => [], redact: (value: string) => value, knowledge: undefined,
    endpoint: { request: async () => new Response(null, { status: 503 }) } } as unknown as Runtime;
}

async function harness(options: { picks?: string[][]; startTimeoutMs?: number; git?: string | null } = {}) {
  const root = dataDirectory();
  const web = join(root, 'web');
  mkdirSync(web);
  const picks = [...(options.picks ?? [])];
  const opened: string[] = [];
  const app = await startAdapter(web, runtimeStub(root), () => {}, false, undefined, undefined, undefined, undefined,
    async () => picks.shift() ?? [], { dataRoot: root, version: '0.8.0', appRepositoryGit: options.git,
      openAppFolder: async path => { opened.push(path); }, pluginStartTimeoutMs: options.startTimeoutMs });
  const launch = new URL(app.pairURL());
  const origin = launch.origin;
  const paired = await fetch(origin + '/api/pair', { method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ ticket: launch.hash.slice(6) }) });
  const cookie = paired.headers.get('set-cookie')!.split(';')[0];
  const { csrf } = await paired.json();
  const request = (path: string, options: { data?: unknown; bytes?: Uint8Array; headers?: Record<string, string> } = {}) => {
    const post = options.data !== undefined || options.bytes !== undefined;
    return fetch(origin + path, { method: post ? 'POST' : 'GET',
      headers: { Cookie: cookie, Origin: origin, 'X-OEP-CSRF': csrf,
        ...(post ? { 'Content-Type': options.bytes ? 'application/octet-stream' : 'application/json' } : {}), ...options.headers },
      body: options.bytes ? Buffer.from(options.bytes) : post ? JSON.stringify(options.data) : undefined });
  };
  const json = async (response: Response, want = 200) => {
    const value = await response.json();
    assert.equal(response.status, want, JSON.stringify(value));
    return value;
  };
  const archive = samplePlugin({ runtime: true, timeoutMs: 60_000, workerSource });
  const { token } = await json(await request('/api/applications/preview', { bytes: archive }));
  await json(await request('/api/applications/install', { data: { token } }));
  const page = await json(await request(`${route}/pages/${sampleID}.page/${verifyPackage(archive).digest}`));
  const call = (method: string, params: Record<string, unknown> = {}) =>
    request(route + '/runtime', { data: { method, params }, headers: { 'X-OEP-Plugin': page.token } });
  const job = async (params: Record<string, unknown>) => {
    const started = await json(await call('jobs.start', { worker, ...params }));
    for (;;) {
      const update = await json(await call('jobs.status', { id: started.id }));
      if (update.state !== 'starting' && update.state !== 'running') return update;
      await delay(100);
    }
  };
  return { root, app, request, json, call, job, opened };
}

test('files.pick, staging, output handles, repo calls through worker and page, preview and error codes',
  { skip: !findGit() || process.platform !== 'win32', timeout: 240_000 }, async () => {
    const root = dataDirectory();
    const sources = join(root, 'sources');
    mkdirSync(join(sources, 'folder', 'nested'), { recursive: true });
    writeFileSync(join(sources, 'one.txt'), 'synthetic one');
    writeFileSync(join(sources, 'two.md'), 'synthetic two');
    writeFileSync(join(sources, 'folder', 'a.txt'), 'folder a');
    writeFileSync(join(sources, 'folder', 'nested', 'b.txt'), 'folder b');
    const outside = join(root, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'secret.txt'), 'never staged');
    symlinkSync(outside, join(sources, 'folder', 'linked'), 'junction');
    const { app, json, call, job, request, opened, root: dataRoot } = await harness({
      picks: [[join(sources, 'one.txt'), join(sources, 'two.md')], [join(sources, 'folder')], []] });
    try {
      const files = await json(await call('files.pick', { kind: 'file' }));
      assert.deepEqual({ kind: files.kind, count: files.count, names: files.names }, { kind: 'file', count: 2, names: ['one.txt', 'two.md'] });
      assert.ok(!JSON.stringify(files).includes(sources), 'the page never sees a path');
      const folder = await json(await call('files.pick', { kind: 'folder' }));
      assert.deepEqual(folder.names, ['folder']);
      assert.deepEqual(await json(await call('files.pick', { kind: 'folder' })), { cancelled: true });
      await json(await call('jobs.start', { worker, picks: ['00000000-0000-4000-8000-000000000000'] }), 403);

      // Git is found; create a repository and commit through a worker job.
      assert.deepEqual((await json(await call('repo.list'))).git, 'found');
      const created = await json(await call('repo.create', { id: 'example', title: 'Example', about: 'Synthetic' }));
      assert.equal(created.head, null);
      const duplicate = await json(await call('repo.create', { id: 'example', title: 'Again' }), 409);
      assert.equal(duplicate.errorDetail.code, 'plugin-repo-exists');

      const committed = await job({ picks: [files.handle, folder.handle], repo: { id: 'example' }, input: { op: 'commit', head: null,
        files: { '.gitignore': '.index/\n', 'cards/a.md': 'card a', 'page.html': '<script>alert(1)</script><p>x</p>' },
        message: 'Import\n\nRun: r1\nKind: import\n', index: '{"cards":1}' } });
      assert.equal(committed.state, 'succeeded', JSON.stringify(committed));
      const { staging, texts, apply, index } = committed.result;
      assert.deepEqual(texts, { [`picks/${files.handle}/one.txt`]: 'synthetic one', [`picks/${files.handle}/two.md`]: 'synthetic two',
        [`picks/${folder.handle}/a.txt`]: 'folder a', [`picks/${folder.handle}/nested/b.txt`]: 'folder b' });
      assert.deepEqual(staging.picks[folder.handle], { kind: 'folder', files: 2, skipped: ['linked'] });
      assert.deepEqual(staging.repo, { id: 'example', head: null, skipped: [] });
      assert.match(apply.head, /^[a-f\d]{40}$/);
      assert.deepEqual(index, { head: apply.head });
      const repoFolder = join(dataRoot, 'plugin-data', sampleID, 'repos', 'example');
      assert.equal(readFileSync(join(repoFolder, '.index', 'summary.json'), 'utf8'), '{"cards":1}');

      // Staging named repository paths, and repo.read from a worker; .git/ is refused there too.
      await json(await call('jobs.start', { worker, repo: { id: 'example', stage: ['cards/', '.git/config'] } }), 403);
      await json(await call('jobs.start', { worker, repo: { id: 'example', stage: ['../outside'] } }), 400);
      const read = await job({ repo: { id: 'example', stage: ['cards/', '.index/summary.json'] },
        input: { op: 'read', path: 'cards/a.md' } });
      assert.equal(read.state, 'succeeded');
      assert.deepEqual(read.result.files, ['repo/.index/summary.json', 'repo/cards/a.md', 'staging.json']);
      assert.equal(read.result.staging.repo.head, apply.head);
      assert.equal(Buffer.from(read.result.read.base64, 'base64').toString(), 'card a');
      const git = await job({ repo: { id: 'example' }, input: { op: 'read', path: '.git/config' } });
      assert.deepEqual(git.result.read, { error: 'runtime-forbidden' });
      // A job without a repository may not read or apply one.
      const unbound = await job({ outputs: [], input: { op: 'read', path: 'cards/a.md' } });
      assert.deepEqual(unbound.result.read, { error: 'runtime-forbidden' });
      // A stale HEAD and a .git/ write are refused for the worker.
      const stale = await job({ repo: { id: 'example' }, input: { op: 'commit', head: null, files: { 'b.md': 'b' }, message: 'x' } });
      assert.deepEqual(stale.result.apply, { error: 'repo-changed' });
      const escape = await job({ repo: { id: 'example' }, input: { op: 'commit', head: apply.head, files: { '.git/hooks/pre-commit': 'x' },
        message: 'x' } });
      assert.deepEqual(escape.result.apply, { error: 'runtime-forbidden' });
      assert.ok(!existsSync(join(repoFolder, '.git', 'hooks', 'pre-commit')));

      // out/files/ becomes an output handle a later job stages.
      const produced = await job({ outputs: [], input: { op: 'files', text: 'produced part' } });
      assert.match(produced.output, /^[a-f\d-]{36}$/);
      const consumer = await job({ outputs: [produced.output], input: {} });
      assert.deepEqual(consumer.result.texts, { [`outputs/${produced.output}/part-1.md`]: 'produced part' });
      await json(await call('jobs.start', { worker, outputs: ['00000000-0000-4000-8000-000000000000'] }), 403);

      // The page's undo and the error codes it sees.
      const stalePage = await json(await call('repo.revert', { id: 'example', expectedHead: '0'.repeat(40) }), 409);
      assert.equal(stalePage.errorDetail.code, 'plugin-repo-changed');
      writeFileSync(join(repoFolder, 'cards', 'a.md'), 'edited by hand');
      const dirty = await json(await call('repo.revert', { id: 'example', expectedHead: apply.head }), 409);
      assert.equal(dirty.errorDetail.code, 'plugin-repo-dirty');
      await json(await call('repo.discard', { id: 'example' }));
      const undone = await json(await call('repo.revert', { id: 'example', expectedHead: apply.head }));
      assert.match(undone.head, /^[a-f\d]{40}$/);
      const again = await json(await call('repo.revert', { id: 'example', expectedHead: undone.head }), 409);
      assert.equal(again.errorDetail.code, 'plugin-repo-undo-unavailable');

      // nav.open repo-file: a preview link for this workbench session, strict CSP for HTML, .git/ refused.
      const redo = await job({ repo: { id: 'example' }, input: { op: 'commit', head: undone.head,
        files: { 'page.html': '<script>alert(1)</script><p>x</p>', 'image.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>' },
        message: 'Again\n\nKind: import\n' } });
      assert.equal(redo.state, 'succeeded');
      const { url } = await json(await call('repo.preview', { id: 'example', path: 'page.html' }));
      const html = await request(url);
      assert.equal(html.status, 200);
      assert.equal(html.headers.get('content-security-policy'), repoPreviewPolicy);
      assert.equal(html.headers.get('x-content-type-options'), 'nosniff');
      assert.match(await html.text(), /<p>x<\/p>/);
      const svg = await request((await json(await call('repo.preview', { id: 'example', path: 'image.svg' }))).url);
      assert.equal(svg.headers.get('content-security-policy'), repoPreviewPolicy);
      await svg.arrayBuffer();
      await json(await call('repo.preview', { id: 'example', path: '.git/config' }), 403);
      await json(await call('repo.preview', { id: 'example', path: '../example.oep.json' }), 400);
      const missing = await json(await call('repo.preview', { id: 'example', path: 'nothing.md' }), 404);
      assert.equal(missing.errorDetail.code, 'plugin-file-not-found');
      assert.equal((await request(url.replace(/[a-f\d-]{36}$/, '00000000-0000-4000-8000-000000000000'))).status, 403);
      // nav.open repo-folder opens the repository folder in Explorer.
      await json(await call('repo.reveal', { id: 'example' }));
      assert.deepEqual(opened, [repoFolder]);

      await json(await call('repo.delete', { id: 'example' }));
      assert.ok(!existsSync(repoFolder));
    } finally { await app.close(); }
  });

test('the worker start timer begins after staging', { skip: process.platform !== 'win32', timeout: 240_000 }, async () => {
  const root = dataDirectory();
  const many = join(root, 'many');
  mkdirSync(many);
  // Enough files that copying them takes longer than the shortened start timer.
  for (let index = 0; index < 6000; index++) writeFileSync(join(many, `file-${index}.txt`), 'x');
  const { app, json, call, job } = await harness({ picks: [[many]], startTimeoutMs: 3_000 });
  try {
    const pick = await json(await call('files.pick', { kind: 'folder' }));
    const started = Date.now();
    const done = await job({ picks: [pick.handle], input: { quiet: true } });
    assert.equal(done.state, 'succeeded', JSON.stringify(done));
    assert.ok(Date.now() - started > 3_000, 'staging took longer than the start timer');
    assert.equal(done.result.staging.picks[pick.handle].files, 6000);
  } finally { await app.close(); }
});

test('Git missing is reported to the page', { skip: process.platform !== 'win32', timeout: 120_000 }, async () => {
  const { app, json, call } = await harness({ git: null });
  try {
    assert.deepEqual(await json(await call('repo.list')), { git: 'missing', repositories: [] });
    const refused = await json(await call('repo.create', { id: 'example', title: 'Example' }), 424);
    assert.equal(refused.errorDetail.code, 'plugin-git-missing');
  } finally { await app.close(); }
});
