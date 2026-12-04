import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { buildProductDocs, searchProductDocs } from '../../apps/adapter/src/runs/product-docs.ts';
import { docsTool, docsToolDefinition } from '../../apps/adapter/src/opencode/product-tools.ts';
import { allowedModelTool, sessionPermissions } from '../../apps/adapter/src/opencode/permissions.ts';

test('versioned offline docs rebuild deterministically and citations resolve to hashed sections', () => {
  const build = () => buildProductDocs(process.cwd(), '1.0.18', 'a'.repeat(40));
  const docs = build();
  assert.deepEqual(docs, build());
  for (const query of ['Where is the default project root folder?', '新專案存在哪裡？']) {
    const result = searchProductDocs(docs, query);
    assert.equal(result.release, '1.0.18');
    assert.equal(result.corpusCommit, 'a'.repeat(40));
    assert.equal(result.matches?.[0].href, '/#oep-doc=1.0.18/settings/projects');
    for (const match of result.matches ?? []) {
      const source = docs.sections.find(section => section.docId === match.docId && section.sectionId === match.sectionId)!;
      assert.equal(source.heading, match.heading);
      assert.equal(source.sha256, createHash('sha256').update(source.content).digest('hex'));
      assert.ok(source.content.startsWith(match.excerpt));
    }
  }
  assert.equal(searchProductDocs(docs, 'nonexistentxyz').state, 'no_match');
  assert.equal(searchProductDocs(undefined, 'OEP').state, 'docs_unavailable');
});

test('docs search requires Main and accepts only its closed query fields', () => {
  assert.ok(docsToolDefinition.validate({ query: 'project', locale: 'en', limit: 8 }));
  assert.ok(!docsToolDefinition.validate({ query: 'project', file: 'secret' }));
  assert.ok(allowedModelTool(sessionPermissions({ agentID: 'main', origin: 'web', productDocs: true }), docsTool));
  assert.ok(!allowedModelTool(sessionPermissions({ agentID: 'other', origin: 'web', productDocs: true }), docsTool));
});

test('the help explains project orchestration and its staged-change limit', () => {
  // F4: a later delegation in review mode does not see an earlier delegation's staged changes; the help says so.
  const docs = buildProductDocs(process.cwd(), '1.0.18', 'a'.repeat(40));
  for (const query of ['How do I let an assistant orchestrate delegation in a project?', '交辦的工作在沙箱執行嗎？']) {
    assert.equal(searchProductDocs(docs, query).matches?.[0].href, '/#oep-doc=1.0.18/settings/orchestration', query);
  }
  const section = docs.sections.find(({ docId, sectionId }) => docId === 'settings' && sectionId === 'orchestration')!;
  assert.match(section.content, /看不到前一件交辦留下、還沒套用的變更/);
});
