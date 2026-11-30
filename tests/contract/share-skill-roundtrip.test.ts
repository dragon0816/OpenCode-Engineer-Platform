import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { readPackage } from '../../apps/adapter/src/share-platform/catalog.ts';
import { libraryContent } from '../../apps/adapter/src/share-platform/install.ts';
import { skillSubmissionManifest } from '../../apps/adapter/src/share-platform/publish.ts';

const asset = { namespace: 'synthetic', name: 'synthetic-notes', version: '1.0.0' };
const source = { name: 'synthetic-notes', description: 'Synthetic one-line description', instructions: 'Use the synthetic example.' };

// The Skill as the marketplace serves it after approval: the submitted manifest with the
// marketplace's serialized defaults and published metadata (observed on the AEP Shared Platform).
function published(changes: Record<string, unknown> = {}) {
  const metadata = {
    identity: asset, owner: { type: 'user', id: 'synthetic-member' }, visibility: 'private', lifecycle: 'published',
    dependencies: [], technical_policy: { status: 'approved', required_permissions: [], risk: 'low' },
  };
  const manifest = {
    ...skillSubmissionManifest(source), commands: [], rules: [], default_command: null, script_tools: [],
    harness_guidance: null, procedure: {}, ...changes, metadata,
  };
  const bytes = Buffer.from(JSON.stringify(manifest));
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const item = readPackage({ kind: 'skill', description: source.description,
    metadata: { ...metadata, package: { artifact_ref: 'registry://synthetic/synthetic-notes/1.0.0', sha256 } } }, true);
  return { item, bytes };
}

const refused = (changes: Record<string, unknown>) => {
  const { item, bytes } = published(changes);
  assert.throws(() => libraryContent(item, bytes, 'synthetic-binding'),
    (error: { status?: number; detail?: { code?: string } }) => error.status === 422 && error.detail?.code === 'share-format-unsupported');
};

test('a Skill OEP submits installs back into OEP after marketplace approval', () => {
  const submitted = skillSubmissionManifest(source);
  assert.equal(submitted.selector_hint, source.description);
  const { item, bytes } = published();
  const content = libraryContent(item, bytes, 'synthetic-binding');
  assert.equal(content.kind, 'skill');
  if (content.kind !== 'skill') return;
  assert.match(content.name, /^share-synthetic-notes-[a-f0-9]{16}$/);
  const markdown = new TextDecoder().decode(content.files.get('SKILL.md'));
  assert.match(markdown, /^---\nname: share-synthetic-notes-[a-f0-9]{16}\ndescription: Synthetic one-line description\n---\nUse the synthetic example\.\n$/);
});

test('the selector hint is ignored but must stay a short description', () => {
  for (const selector_hint of [undefined, null, 'x'.repeat(240), '說明'.repeat(120)]) {
    const { item, bytes } = published({ selector_hint });
    assert.equal(libraryContent(item, bytes, 'synthetic-binding').kind, 'skill');
  }
  for (const selector_hint of ['', '   ', 'x'.repeat(241), 42, ['hint'], { text: 'hint' }]) refused({ selector_hint });
});

test('command and executable Skill content is still refused', () => {
  refused({ commands: [{ name: 'run', kind: 'workflow', target: asset }] });
  refused({ rules: [{ pattern: 'run', command: 'run' }] });
  refused({ default_command: 'run' });
  refused({ script_tools: [asset] });
  refused({ harness_guidance: { domains: ['coding'], fallback: 'stop' } });
  refused({ procedure: { steps: ['synthetic'] } });
  refused({ asset_bindings: [{ kind: 'workflow', ...asset, priority: 1 }] });
  refused({ memory_spaces: [{ name: 'synthetic' }] });
  refused({ unexpected_field: true });
});
