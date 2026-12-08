import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { dataDirectory } from './test-data.ts';
import { webAPI } from './web-api.ts';

// The Applications rename (DECISIONS 2026-12-08) must not touch what an installed Application depends on.
// BI Knowledge and Knowledge-Base are installed by the last release before the rename, from that release's own
// source and packer. This build then opens them with no reinstall, and the older release opens them again
// after a rollback. OEP_PREVIOUS_REF overrides the older release (default: the 1.0.54 release record).
const previousRef = process.env.OEP_PREVIOUS_REF ?? '6be9370';

type Adapter = { close(): Promise<void> | void; pairURL(): string };
type Start = (...args: Parameters<typeof startAdapter>) => Promise<Adapter>;
type Listed = { id: string; version: string; digest: string; status: string; pages?: { id: string }[] };

function previousSource() {
  const target = resolve('dist', 'previous-source', previousRef);
  if (existsSync(join(target, 'package.json'))) return target;
  // Inside the checkout, so the older source resolves this checkout's node_modules.
  const staging = target + '.' + process.pid + '.tmp';
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { recursive: true });
  try {
    const archive = join(staging, 'source.tar');
    execFileSync('git', ['archive', '--format=tar', '-o', archive, previousRef], { stdio: 'pipe' });
    // A relative name: GNU tar reads "C:" in an absolute Windows path as a remote host.
    execFileSync('tar', ['-xf', 'source.tar'], { cwd: staging, stdio: 'pipe' });
    rmSync(archive);
    renameSync(staging, target);
  } finally { rmSync(staging, { recursive: true, force: true }); }
  return target;
}

const hasPreviousRef = () => {
  try { execFileSync('git', ['cat-file', '-e', previousRef + '^{commit}'], { stdio: 'pipe' }); return true; }
  catch { return false; }
};

test('installed BI Knowledge and Knowledge-Base survive the upgrade to Applications and the rollback', {
  timeout: 240_000, skip: hasPreviousRef() ? false : 'The older release ' + previousRef + ' is not in this clone (set OEP_PREVIOUS_REF)',
}, async () => {
  const source = previousSource();
  const older = await import(pathToFileURL(join(source, 'apps/adapter/src/main.ts')).href) as { startAdapter: Start };
  const packer = await import(pathToFileURL(join(source, 'scripts/plugins/bi.mjs')).href) as
    { packBiPlugin(): { bytes: Buffer }; packKbSourcesPlugin(): { bytes: Buffer } };

  const root = dataDirectory();
  const web = join(root, 'web');
  mkdirSync(web);
  const runtime = (version: string) => ({ root, version, alias: 'synthetic', aliases: ['synthetic'], builtInAliases: ['synthetic'],
    aliasHealth: () => [], redact: (value: string) => value,
    endpoint: { request: async () => new Response(null, { status: 503 }) } }) as unknown as Runtime;
  const open = async (start: Start, version: string) => {
    const app = await start(web, runtime(version), () => {}, false, undefined, undefined, undefined, undefined, undefined,
      { dataRoot: root, version });
    const api = await webAPI(app.pairURL());
    const json = async (path: string, init?: { body: unknown }) => {
      const response = init ? await api.post(path, init.body as object) : await api.get(path);
      const body = await response.json();
      assert.equal(response.status, 200, path + ' ' + JSON.stringify(body));
      return body;
    };
    return { app, api, json };
  };
  const summary = (list: Listed[]) => list.map(({ id, version, digest, status }) => ({ id, version, digest, status }));
  const openPages = async (json: (path: string) => Promise<{ token?: string }>, prefix: string, list: Listed[]) => {
    for (const { id, digest, pages } of list) {
      assert.ok(pages?.length, id + ' has pages');
      for (const page of pages) assert.ok((await json(`${prefix}/${id}/pages/${page.id}/${digest}`)).token, id + ' ' + page.id);
    }
  };

  // 1. The older release installs both packages from its own .oepplugin builds.
  let before: ReturnType<typeof summary>;
  {
    const { app, api, json } = await open(older.startAdapter, '1.0.54');
    try {
      for (const [name, pack] of [['BI-Knowledge.oepplugin', packer.packBiPlugin], ['Knowledge-Base.oepplugin', packer.packKbSourcesPlugin]] as const) {
        const response = await api.bytes('/api/plugins/preview', name, Uint8Array.from(pack().bytes));
        const preview = await response.json();
        assert.equal(response.status, 200, JSON.stringify(preview));
        await json('/api/plugins/install', { body: { token: preview.token } });
      }
      const list = await json('/api/plugins') as Listed[];
      before = summary(list);
      assert.deepEqual(before.map(({ id, status }) => [id, status]), [['oep.bi-knowledge', 'enabled'], ['oep.kb-sources', 'enabled']]);
      await openPages(json, '/api/plugins', list);
    } finally { await app.close(); }
  }
  // The installer backs up the data folder before an upgrade, and a rollback restores that backup before the older
  // release starts: this build adds tables (web schema 45), which the older release refuses to open.
  const backup = root + '-before-upgrade';
  cpSync(root, backup, { recursive: true });

  // 2. This build opens them as Applications, on both routes, with the same digests and no reinstall.
  {
    const { app, json } = await open(startAdapter as Start, '1.0.55');
    try {
      const list = await json('/api/applications') as Listed[];
      assert.deepEqual(summary(list), before);
      assert.deepEqual(summary(await json('/api/plugins') as Listed[]), before);
      await openPages(json, '/api/applications', list);
      await openPages(json, '/api/plugins', list);
    } finally { await app.close(); }
  }

  // 3. Rolling back (restoring the backup) to the older release still finds both packages intact.
  for (const name of readdirSync(root)) rmSync(join(root, name), { recursive: true, force: true });
  cpSync(backup, root, { recursive: true });
  rmSync(backup, { recursive: true, force: true });
  {
    const { app, json } = await open(older.startAdapter, '1.0.54');
    try {
      const list = await json('/api/plugins') as Listed[];
      assert.deepEqual(summary(list), before);
      await openPages(json, '/api/plugins', list);
    } finally { await app.close(); }
  }
});
