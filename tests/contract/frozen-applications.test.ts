import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { frozenBi, frozenBiPlugin } from '../../scripts/plugins/bi.mjs';
import { decodeText, detect } from '../../scripts/phase0/secret-scan.mjs';
import { upstreamBlockingHits } from '../../scripts/release/release-scan.mjs';

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

// The frozen package is committed gzip-compressed, so the tree scan cannot read inside it. This test scans it entry by
// entry with the public-repo rules; only the pdf.js entries whose digests the freeze record lists get the upstream
// policy the release scan uses (DECISIONS 2026-12-16).
test('the frozen BI Knowledge package passes the public-repo scan entry by entry', () => {
  const plugin = frozenBiPlugin();
  assert.equal(plugin.digest, frozenBi.sha256);
  assert.equal(plugin.manifest.id, 'oep.bi-knowledge');
  assert.equal(plugin.manifest.version, '1.9.8');
  // The source manifest stays at the frozen version; a new BI version would need an owner decision first.
  assert.equal(JSON.parse(readFileSync('plugins/bi-knowledge/manifest.json', 'utf8')).version, '1.9.8');
  let scanned = 0;
  for (const [entry, bytes] of plugin.payload) {
    const upstream = frozenBi.upstreamEntries[entry] === sha256(bytes);
    const hits = [...detect(entry), ...detect(decodeText(bytes))]
      .filter(hit => !upstream || upstreamBlockingHits.includes(hit));
    assert.deepEqual(hits, [], entry);
    scanned++;
  }
  assert.equal(scanned, plugin.payload.size);
  for (const entry of Object.keys(frozenBi.upstreamEntries)) assert.ok(plugin.payload.has(entry), entry);
});
