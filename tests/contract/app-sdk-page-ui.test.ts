// The SDK's page-UI pieces stay in step with OEP (docs/design/APPLICATION_SELF_CONTAINED_UI.md §2.4, §5): the design
// tokens, the copies the page-ui template ships, and the fake host's permission rules in `oep-app preview`.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { previewAllows, previewPageMethods } from '../../apps/app-sdk/src/preview.ts';
import { packPlugin } from '../../apps/app-sdk/src/pack.ts';
import { tokensCss, tokensFile } from '../../scripts/plugins/sdk-styles.mjs';

const read = (path: string) => readFileSync(path, 'utf8').replaceAll('\r\n', '\n');

test('oep-tokens.css carries the workbench tokens (run node scripts/plugins/sdk-styles.mjs after a palette change)', () => {
  assert.equal(read(tokensFile), tokensCss());
});

test('the page-ui template ships the SDK library files unchanged', () => {
  for (const name of ['app-bridge.js', 'oep-tokens.css', 'oep-base.css']) {
    assert.equal(read('apps/app-sdk/templates/page-ui/payload/ui/' + name), read('apps/app-sdk/lib/' + name), name);
  }
});

test('the preview offers the runtime methods an OEP page can call, with the manifest rules of runtime.ts', () => {
  // app-frame.js lists the runtime methods a page may call; viewer.* the preview answers itself.
  const frame = read('apps/web/src/app-frame.js');
  const list = /const runtimeMethods = \[([^\]]+)\]/.exec(frame)?.[1] ?? '';
  const runtime = [...list.matchAll(/'([a-z.]+)'/gi)].map(([, name]) => name).filter(name => !name.startsWith('viewer.'));
  assert.deepEqual([...previewPageMethods].sort(), runtime.sort());

  const { manifest } = packPlugin('apps/app-sdk/templates/page-ui');
  assert.equal(previewAllows(manifest, 'jobs.start', { worker: 'example.pageui.greet' }), true);
  assert.equal(previewAllows(manifest, 'jobs.start', { worker: 'another.worker' }), false);
  for (const method of ['data.read', 'data.write', 'sources.list', 'reviews.status', 'publish.request', 'knowledge.cards.list',
    'bi.start', 'reviews.action', 'secrets.request', 'network.request']) assert.equal(previewAllows(manifest, method), false, method);
  const wider = { ...manifest, permissions: { ...manifest.permissions, operations: ['worker.run', 'data.read', 'knowledge.read'],
    sourceBroker: 'approved-sources' } } as typeof manifest;
  for (const method of ['data.read', 'knowledge.cards.list', 'sources.list']) assert.equal(previewAllows(wider, method), true, method);
  assert.equal(previewAllows(wider, 'data.write'), false);
});
