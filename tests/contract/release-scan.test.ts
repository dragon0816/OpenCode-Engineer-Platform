import assert from 'node:assert/strict';
import { test } from 'node:test';
import { upstreamBlockingHits, upstreamPackageEntry, upstreamReleaseText } from '../../scripts/release/release-scan.mjs';

test('locked upstream payloads, including the sandbox data pack, use the upstream scan policy', () => {
  for (const path of ['node_modules/a/index.js', 'vendor/python/Lib/os.py', 'vendor/searxng/app.py',
    'vendor/python-data/site-packages/pandas/io/common.py', 'vendor/opencode/openapi.json']) {
    assert.equal(upstreamReleaseText(path), true, path);
  }
  for (const path of ['apps/adapter/src/main.ts', 'vendor/python-data-notes.md', 'docs/guide.md', 'vendor/pythonx/a.py']) {
    assert.equal(upstreamReleaseText(path), false, path);
  }
  assert.deepEqual(upstreamBlockingHits, ['runtime gateway value', 'credential token', 'private key']);
});

test('inside the first-party Application packages only the pdf.js vendor files use the upstream scan policy', () => {
  for (const path of ['payload/ui/vendor/pdf.mjs', 'payload/ui/vendor/pdf-worker.js']) assert.equal(upstreamPackageEntry(path), true, path);
  for (const path of ['payload/ui/main.js', 'payload/ui/vendor/../main.js', 'payload/ui/vendor/sub/pdf.mjs', 'manifest.json',
    'payload/convert.py', 'ui/vendor/pdf.mjs']) assert.equal(upstreamPackageEntry(path), false, path);
});

test('the unpacked payload copies of the first-party Applications use the upstream policy only for their pdf.js files', () => {
  for (const path of ['plugins/bi-knowledge/payload/ui/vendor/pdf-worker.js', 'plugins/kb-sources/payload/ui/vendor/pdf.mjs']) {
    assert.equal(upstreamReleaseText(path), true, path);
  }
  for (const path of ['plugins/bi-knowledge/payload/ui/main.js', 'plugins/other/payload/ui/vendor/pdf.mjs',
    'plugins/kb-sources/payload/ui/vendor/sub/pdf.mjs', 'plugins/kb-sources/payload/convert.py']) {
    assert.equal(upstreamReleaseText(path), false, path);
  }
});
