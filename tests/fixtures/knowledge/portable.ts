import { sha256, type Snapshot } from '../../../packages/knowledge/src/snapshot.ts';
import { goldFixture } from './gold.ts';

export function portableFixture(revision = 'portable-1', publishedAt = '2026-11-20T12:00:00Z') {
  const { snapshot } = goldFixture();
  const source = snapshot.sources.find(({ id }) => id === snapshot.passages[0].sourceId)!;
  const original = Buffer.from('Synthetic annotations omitted from the excerpt.\n' + snapshot.passages
    .filter(passage => passage.sourceId === source.id).map(({ text }) => text).join('\n'));
  source.sha256 = sha256(original);
  source.ref = 'C:/synthetic-owner/drafts/calibration.md';
  const scoped: Snapshot = { ...snapshot, vault: { ...snapshot.vault, id: 'synthetic-portable', title: 'Synthetic portable knowledge' },
    publication: { revision, publishedAt, publisher: 'synthetic-owner' },
    biEdition: { pluginVersion: '1.5.0', domains: [{ id: 'calibration', label: 'Calibration' }],
      biBenchmarks: [{ name: 'Verification', threshold: 100, evidenceChecks: true,
        questions: [{ question: 'Does the calibration have evidence?', expect: null, check: 'coverage' }] }] } };
  return { snapshot: scoped, original, sourceHash: source.sha256 };
}
