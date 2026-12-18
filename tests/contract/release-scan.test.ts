import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { pdfVendorFiles } from '../../scripts/plugins/application-ui.mjs';
import { pdfjsBuildNames, pdfVendorNames, scanReleaseEntry, upstreamBlockingHits, upstreamPackageEntry, upstreamReleaseText } from '../../scripts/release/release-scan.mjs';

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

// Knowledge 1.0.6 (review B3): the Knowledge Application carries pdfjs-dist's build files as they are, in
// payload/ui/vendor/pdfjs/. They get the upstream policy only byte for byte; the packed .oepapp passes the release scan.
test('the Knowledge Application\'s unchanged pdfjs-dist files get the upstream policy, and its package passes the release scan', async () => {
  const { packKnowledgePlugin, pdfjsBuildFiles } = await import('../../scripts/plugins/knowledge.mjs');
  const { unzipSync } = await import('fflate');
  const { decodeText, detect } = await import('../../scripts/phase0/secret-scan.mjs');
  const files = pdfjsBuildFiles();
  assert.deepEqual(Object.keys(files).sort(), [...pdfjsBuildNames].sort());
  const digests = { ...Object.fromEntries(Object.entries(await pdfVendorFiles()).map(([name, bytes]) => [name, sha256(bytes)])),
    ...Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, sha256(bytes as Uint8Array)])) };
  for (const name of pdfjsBuildNames) {
    const bytes = files[name] as Buffer;
    assert.equal(upstreamPackageEntry('payload/ui/vendor/pdfjs/' + name, bytes, digests), true, name);
    assert.equal(upstreamPackageEntry('payload/ui/vendor/pdfjs/' + name, Buffer.concat([bytes, Buffer.from('\n// changed')]), digests), false, name + ' changed');
    assert.equal(upstreamPackageEntry('payload/ui/vendor/' + name, bytes, digests), false, name + ' outside pdfjs/');
    assert.equal(upstreamPackageEntry('payload/ui/vendor/pdfjs/' + name, bytes, undefined), false, name + ' without digests');
  }
  // Every entry of the packed package, as build-release.mjs scans it.
  const { bytes } = packKnowledgePlugin();
  const entries = unzipSync(bytes);
  assert.ok(entries['payload/ui/vendor/pdfjs/pdf.worker.min.mjs'], 'pdf.js is in the package');
  // Review N12: pdf.js's licence text travels with the standalone package, outside ui/.
  assert.match(decodeText(entries['payload/licenses/pdfjs-LICENSE.md']), /Apache License\s+Version 2\.0/);
  for (const [entry, data] of Object.entries(entries)) {
    assert.deepEqual(detect(entry, []), [], entry);
    const hits = detect(decodeText(data), []);
    const blocked = upstreamPackageEntry(entry, data, digests) ? hits.filter(hit => upstreamBlockingHits.includes(hit)) : hits;
    assert.deepEqual(blocked, [], entry);
  }
});

// Knowledge 1.0.6 second review (B3): build-release.mjs also unpacks the Knowledge payload under plugins/knowledge/,
// pdf.js included, and scans those copies with upstreamReleaseText. They pass byte for byte, never changed.
test('the release copies of the Knowledge pdf.js get the upstream policy only byte for byte, and the release-shaped tree passes', async () => {
  const { knowledgeArtifact, packKnowledgePlugin, pdfjsBuildFiles } = await import('../../scripts/plugins/knowledge.mjs');
  const files = pdfjsBuildFiles();
  const digests = { ...Object.fromEntries(Object.entries(await pdfVendorFiles()).map(([name, bytes]) => [name, sha256(bytes)])),
    ...Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, sha256(bytes as Uint8Array)])) };
  for (const name of pdfjsBuildNames) {
    const path = 'plugins/knowledge/payload/ui/vendor/pdfjs/' + name;
    const bytes = files[name] as Buffer;
    assert.equal(upstreamReleaseText(path, bytes, digests), true, path);
    assert.equal(upstreamReleaseText(path, Buffer.concat([bytes, Buffer.from('\n// changed')]), digests), false, path + ' changed');
    assert.equal(upstreamReleaseText(path, bytes, undefined), false, path + ' without digests');
    assert.equal(upstreamReleaseText('plugins/other/payload/ui/vendor/pdfjs/' + name, bytes, digests), false, name + ' in another folder');
    assert.equal(upstreamReleaseText('plugins/knowledge/payload/ui/vendor/' + name, bytes, digests), false, name + ' outside pdfjs/');
  }
  // The Knowledge part of the release tree, exactly as build-release.mjs lays it out and scans it.
  const knowledge = packKnowledgePlugin();
  const tree: Record<string, Uint8Array> = { [knowledgeArtifact]: knowledge.bytes };
  for (const [path, bytes] of knowledge.payload) if (path.startsWith('payload/')) tree['plugins/knowledge/' + path] = bytes;
  assert.ok(tree['plugins/knowledge/payload/ui/vendor/pdfjs/pdf.worker.min.mjs'], 'the release tree carries pdf.js');
  for (const [path, bytes] of Object.entries(tree)) scanReleaseEntry(path, bytes, { pdfDigests: digests, packages: [knowledgeArtifact] });
  // Without the digests the same pdf.js is read with the full rules, and the scan stops on it.
  assert.throws(() => scanReleaseEntry('plugins/knowledge/payload/ui/vendor/pdfjs/pdf.worker.min.mjs',
    tree['plugins/knowledge/payload/ui/vendor/pdfjs/pdf.worker.min.mjs'], { packages: [knowledgeArtifact] }), /pdf\.worker\.min\.mjs/);
});
