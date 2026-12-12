import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { pdfVendorFiles } from '../../scripts/plugins/application-ui.mjs';
import { pdfVendorNames, upstreamBlockingHits, upstreamPackageEntry, upstreamReleaseText } from '../../scripts/release/release-scan.mjs';

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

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

test('only the exact pdf.js files built from pdfjs-dist get the upstream policy inside the first-party Application packages', async () => {
  const files = await pdfVendorFiles();
  assert.deepEqual(Object.keys(files).sort(), [...pdfVendorNames].sort());
  const digests = Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, sha256(bytes)]));
  for (const name of pdfVendorNames) {
    assert.equal(upstreamPackageEntry('payload/ui/vendor/' + name, files[name], digests), true, name);
    // A changed copy, or one checked without the pdfjs-dist digests, is scanned with the full rules.
    const changed = Buffer.concat([files[name], Buffer.from('\n// changed')]);
    assert.equal(upstreamPackageEntry('payload/ui/vendor/' + name, changed, digests), false, name + ' changed');
    assert.equal(upstreamPackageEntry('payload/ui/vendor/' + name, files[name], undefined), false, name + ' without digests');
  }
  // Any other file in vendor/, even with the bytes of pdf.js, is not upstream.
  for (const path of ['payload/ui/vendor/other.js', 'payload/ui/vendor/pdf.min.mjs', 'payload/ui/vendor/pdf.mjs.map',
    'payload/ui/main.js', 'payload/ui/vendor/../main.js', 'payload/ui/vendor/sub/pdf.mjs', 'manifest.json', 'payload/convert.py',
    'ui/vendor/pdf.mjs']) assert.equal(upstreamPackageEntry(path, files['pdf.mjs'], digests), false, path);
});

test('the unpacked payload copies of the first-party Applications use the upstream policy only for their unchanged pdf.js files', async () => {
  const files = await pdfVendorFiles();
  const digests = Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, sha256(bytes)]));
  for (const [path, name] of [['plugins/bi-knowledge/payload/ui/vendor/pdf-worker.js', 'pdf-worker.js'],
    ['plugins/kb-sources/payload/ui/vendor/pdf.mjs', 'pdf.mjs']] as const) {
    assert.equal(upstreamReleaseText(path, files[name], digests), true, path);
    assert.equal(upstreamReleaseText(path, Buffer.from('export const value = 1;'), digests), false, path + ' changed');
  }
  for (const path of ['plugins/bi-knowledge/payload/ui/main.js', 'plugins/other/payload/ui/vendor/pdf.mjs',
    'plugins/kb-sources/payload/ui/vendor/sub/pdf.mjs', 'plugins/kb-sources/payload/convert.py',
    'plugins/kb-sources/payload/ui/vendor/helper.js']) {
    assert.equal(upstreamReleaseText(path, files['pdf.mjs'], digests), false, path);
  }
});
