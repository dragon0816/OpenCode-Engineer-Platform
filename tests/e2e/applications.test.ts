import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { verifyPackage } from '../../apps/adapter/src/plugins/package.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { sampleID, samplePage, samplePlugin } from '../fixtures/plugins/package.ts';
import { dataDirectory } from './test-data.ts';
import { webAPI } from './web-api.ts';

// The Applications rename (DECISIONS 2026-12-08): /api/applications is canonical and /api/plugins answers through the
// same handler. Both manifest families and both file names install, and the package digest does not depend on either.
test('Applications answer at /api/applications and the older /api/plugins with both file names and formats', async (t) => {
  const root = dataDirectory();
  const web = join(root, 'web');
  mkdirSync(web);
  const runtime = { root, version: '2.3.2', alias: 'synthetic', aliases: ['synthetic'], builtInAliases: ['synthetic'],
    aliasHealth: () => [], redact: (value: string) => value,
    endpoint: { request: async () => new Response(null, { status: 503 }) } } as unknown as Runtime;
  const app = await startAdapter(web, runtime, () => {}, false, undefined, undefined, undefined, undefined, undefined,
    { dataRoot: root, version: '1.0.55' });
  t.after(() => app.close());
  const api = await webAPI(app.pairURL());
  const json = async (response: Response, expected = 200) => {
    const body = await response.json();
    assert.equal(response.status, expected, JSON.stringify(body));
    return body;
  };
  const list = async () => {
    const current = await json(await api.get('/api/applications'));
    assert.deepEqual(await json(await api.get('/api/plugins')), current);
    return current as { id: string; version: string; previousVersion?: string; digest: string; status: string }[];
  };
  assert.deepEqual(await list(), []);

  // An older oep.plugin/v1 package under its older file name, previewed on the old route and installed on the new one.
  const legacy = samplePlugin({ range: '>=1.0.0' });
  const legacyPreview = await json(await api.bytes('/api/plugins/preview', 'synthetic.oepplugin', Uint8Array.from(legacy)));
  assert.equal(legacyPreview.id, sampleID);
  await json(await api.post('/api/applications/install', { token: legacyPreview.token }));
  const [installed] = await list();
  assert.deepEqual([installed.id, installed.version, installed.status], [sampleID, '1.0.0', 'enabled']);
  assert.equal(installed.digest, verifyPackage(legacy).digest);

  // The same Application in oep.app/v1 under the new file name, previewed on the new route and installed on the old one.
  const current = samplePlugin({ range: '>=1.0.0', version: '1.1.0', format: 'oep.app/v1' });
  const preview = await json(await api.bytes('/api/applications/preview', 'Synthetic.oepapp', Uint8Array.from(current)));
  assert.equal(preview.currentVersion, '1.0.0');
  await json(await api.post('/api/plugins/install', { token: preview.token }));
  const [updated] = await list();
  assert.deepEqual([updated.version, updated.previousVersion, updated.status], ['1.1.0', '1.0.0', 'enabled']);
  assert.equal(updated.digest, verifyPackage(current).digest);

  // Pages, lifecycle actions and errors are the same handler under both prefixes.
  const pagePath = `/${sampleID}/pages/${samplePage}/${updated.digest}`;
  const page = await json(await api.get('/api/applications' + pagePath));
  const { token: _token, ...view } = page;
  const { token: _alias, ...aliasView } = await json(await api.get('/api/plugins' + pagePath));
  assert.deepEqual(aliasView, view);
  await json(await api.post(`/api/plugins/${sampleID}/disable`, {}));
  assert.equal((await list())[0].status, 'disabled');
  await json(await api.post(`/api/applications/${sampleID}/enable`, {}));
  assert.equal((await list())[0].status, 'enabled');
  for (const prefix of ['/api/applications', '/api/plugins']) {
    assert.equal((await json(await api.get(prefix + '/example.missing/pages/example.missing.page/' + 'a'.repeat(64)), 404))
      .errorDetail.code, 'plugin-not-installed');
  }
  // Only these two prefixes are Application routes. /api/agent-plugins belongs to the Claude Code-format plugins and
  // never lists Applications.
  for (const path of ['/api/applicationsx', '/api/pluginsx']) {
    assert.equal((await api.get(path)).status, 404, path);
  }
  const agentPlugins = await api.get('/api/agent-plugins');
  assert.ok(!JSON.stringify(await agentPlugins.json()).includes(sampleID), 'Applications are not agent plugins');
  await json(await api.post(`/api/applications/${sampleID}/rollback`, {}));
  assert.equal((await list())[0].version, '1.0.0');
});
