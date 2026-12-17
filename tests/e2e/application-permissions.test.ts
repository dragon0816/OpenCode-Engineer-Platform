// The permission matrix of an Application page (docs/design/APPLICATION_SELF_CONTAINED_UI.md §6.2 "Permission
// escalation"): every method a page can name, for manifests with and without each permission, through OEP's own bridge
// host (app-bridge-host.js) forwarding to the real adapter runtime as the workbench frame does. The outcome must match
// the rules the SDK preview applies (apps/app-sdk/src/preview.ts), so a page behaves the same in both.
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { bridgeOverPort } from '../../apps/app-sdk/lib/app-bridge.js';
import { packPlugin } from '../../apps/app-sdk/src/pack.ts';
import { previewAllows, previewPageMethods } from '../../apps/app-sdk/src/preview.ts';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { serveBridge } from '../../apps/web/src/app-bridge-host.js';
import { dataDirectory } from './test-data.ts';
import { webAPI } from './web-api.ts';

const template = resolve('apps/app-sdk/templates/page-ui');
// Methods a page may name but never use: worker-only, host-only and first-party builder methods.
const neverAllowed = ['bi.start', 'bi.pick', 'network.request', 'event.post', 'progress.emit', 'models.complete',
  'reviews.propose', 'drafts.create', 'sources.read', 'bi.gitcredential', 'models.generate', 'documents.ocr', 'bi.ocr'];
const refusals = new Set(['bridge-forbidden', 'runtime-forbidden', 'plugin-runtime-forbidden']);

test('an Application page reaches exactly the runtime methods its manifest allows, as in the SDK preview', { timeout: 180_000 }, async context => {
  const root = dataDirectory();
  mkdirSync(join(root, 'web'), { recursive: true });
  const runtime = { root, version: '1.0.60', alias: 'synthetic-ui', aliases: ['synthetic-ui'], builtInAliases: ['synthetic-ui'],
    aliasHealth: () => [], redact: (value: string) => value,
    endpoint: { request: async () => new Response(null, { status: 503 }) } } as unknown as Runtime;
  const app = await startAdapter(join(root, 'web'), runtime, () => {}, false, undefined, undefined, undefined, undefined, undefined,
    { dataRoot: root, version: '1.0.60' });
  context.after(() => app.close());
  const api = await webAPI(app.pairURL());

  const variants: [string, Record<string, unknown>][] = [
    ['example.matrixnone', {}],
    ['example.matrixdata', { operations: ['worker.run', 'data.read', 'data.write'], dataScope: 'plugin-workspace' }],
    ['example.matrixsources', { sourceBroker: 'approved-sources' }],
  ];
  let checked = 0;
  const mismatches: string[] = [];
  for (const [id, permissions] of variants) {
    // The template under another ID: its manifest, fallback page and page code name the worker.
    const folder = join(root, id);
    cpSync(template, folder, { recursive: true });
    for (const file of ['manifest.json', 'payload/page.json', 'payload/ui/main.js']) {
      writeFileSync(join(folder, file), readFileSync(join(folder, file), 'utf8').replaceAll('example.pageui', id));
    }
    const packed = packPlugin(folder, {}, manifest => ({ ...manifest,
      permissions: { ...(manifest.permissions as object), ...permissions } }));
    const preview = await api.bytes('/api/applications/preview', id + '.oepapp', Uint8Array.from(packed.bytes));
    const consent = await preview.json();
    assert.equal(preview.status, 200, JSON.stringify(consent));
    assert.equal((await api.post('/api/applications/install', { token: consent.token })).status, 200);
    const page = await (await api.get(`/api/applications/${id}/pages/${id}.page/${packed.digest}`)).json() as { token: string };
    assert.ok(page.token, id);

    // The workbench side: OEP's bridge host, forwarding runtime methods with the page grant (app-frame.js pageAPI).
    const channel = new MessageChannel();
    const host = serveBridge(channel.port1, {
      handlers: {},
      forward: async (method: string, params: unknown) => {
        const response = await api.post(`/api/applications/${id}/runtime`, { method, params }, undefined, { 'X-OEP-Plugin': page.token });
        const body = await response.json();
        if (!response.ok) throw Object.assign(new Error(body.error ?? 'failed'), { detail: body.errorDetail });
        return body;
      },
    });
    const client = bridgeOverPort(channel.port2);
    try {
      const worker = id + '.greet';
      const cases: [string, Record<string, unknown>][] = [
        ...previewPageMethods.filter(method => !['jobs.start', 'sources.reference'].includes(method))
          .map(method => [method, {}] as [string, Record<string, unknown>]),
        // OEP checks a reference's digest together with the permission, so the call names one.
        ['sources.reference', { session: crypto.randomUUID(), source: crypto.randomUUID(), sha256: '0'.repeat(64) }],
        ['jobs.start', { worker, input: { name: 'Matrix' } }],
        ['jobs.start', { worker: 'example.elsewhere.greet' }],
        ['data.write', { path: 'note.txt', base64: Buffer.from('synthetic').toString('base64') }],
        ['data.read', { path: 'note.txt' }],
        ...neverAllowed.map(method => [method, {}] as [string, Record<string, unknown>]),
      ];
      for (const [method, params] of cases) {
        const outcome = await client.call(method, params).then(() => 'answered', (error: { code: string }) => error.code);
        const refused = refusals.has(outcome);
        // The preview refuses exactly what OEP refuses for lack of permission. OEP may still refuse an allowed method for
        // its input or a missing resource (another error code), which the preview answers from fixtures instead.
        if (refused !== !previewAllows(packed.manifest, method, params, id + '.page')) mismatches.push(`${id} ${method} ${JSON.stringify(params)} → ${outcome}`);
        checked++;
      }
    } finally {
      client.close();
      host.close();
    }
  }
  assert.deepEqual(mismatches, []);
  assert.ok(checked >= 3 * 30, 'matrix size ' + checked);
});

test('per-viewer state refuses prototype keys and any write the next read could not load', { timeout: 300_000 }, async context => {
  const root = dataDirectory();
  mkdirSync(join(root, 'web'), { recursive: true });
  const runtime = { root, version: '1.0.60', alias: 'synthetic-ui', aliases: ['synthetic-ui'], builtInAliases: ['synthetic-ui'],
    aliasHealth: () => [], redact: (value: string) => value,
    endpoint: { request: async () => new Response(null, { status: 503 }) } } as unknown as Runtime;
  const app = await startAdapter(join(root, 'web'), runtime, () => {}, false, undefined, undefined, undefined, undefined, undefined,
    { dataRoot: root, version: '1.0.60' });
  context.after(() => app.close());
  const api = await webAPI(app.pairURL());
  const id = 'example.viewerlimits';
  const folder = join(root, id);
  cpSync(template, folder, { recursive: true });
  for (const file of ['manifest.json', 'payload/page.json', 'payload/ui/main.js']) {
    writeFileSync(join(folder, file), readFileSync(join(folder, file), 'utf8').replaceAll('example.pageui', id));
  }
  const packed = packPlugin(folder, {});
  const consent = await (await api.bytes('/api/applications/preview', id + '.oepapp', Uint8Array.from(packed.bytes))).json();
  assert.equal((await api.post('/api/applications/install', { token: consent.token })).status, 200);
  const page = await (await api.get(`/api/applications/${id}/pages/${id}.page/${packed.digest}`)).json() as { token: string };
  const call = async (method: string, params: Record<string, unknown>) => {
    const response = await api.post(`/api/applications/${id}/runtime`, { method, params }, undefined, { 'X-OEP-Plugin': page.token });
    const body = await response.json();
    return response.ok ? body : { error: String(body.errorDetail?.code ?? body.error) };
  };

  for (const key of ['constructor', 'prototype', '__proto__']) {
    assert.match((await call('viewer.set', { key, value: 'x' })).error ?? '', /runtime-input/, key);
  }
  // Control characters are escaped six times larger in the stored file. Values that fit the per-value limit can
  // still add up past what OEP reads back; that write is refused, and the earlier values stay readable.
  const escaped = '\u0001'.repeat(4096);
  let refused = 0;
  let stored = 0;
  for (let index = 0; index < 64; index++) {
    const result = await call('viewer.set', { key: 'wide-' + index, value: escaped });
    if (result.error) {
      assert.match(result.error, /runtime-busy/);
      refused++;
      break;
    } else stored++;
  }
  assert.ok(refused > 0 && stored > 0, `stored ${stored}, refused ${refused}`);
  const list = await call('viewer.list', {});
  assert.equal(list.error, undefined, 'viewer.list still reads the stored values');
  assert.equal(Object.keys(list.values).length, stored);
  // Ordinary values fill all 64 keys: the stored file then passes the data limit of other plugin files (128 KiB) and
  // must still accept writes.
  for (let index = 0; index < stored; index++) await call('viewer.delete', { key: 'wide-' + index });
  const plain = 'v'.repeat(4096);
  for (let index = 0; index < 64; index++) {
    assert.deepEqual(await call('viewer.set', { key: 'plain-' + index, value: plain }), { ok: true }, 'plain-' + index);
  }
  assert.equal(Object.keys((await call('viewer.list', {})).values).length, 64);
  assert.match((await call('viewer.set', { key: 'one-more', value: 'x' })).error ?? '', /runtime-busy/);
});
