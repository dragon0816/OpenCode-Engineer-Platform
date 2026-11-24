import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { HttpError } from '../../apps/adapter/src/http/errors.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';

const refusal = (code: string) => (error: unknown) => error instanceof HttpError && error.detail.code === code;
const bytes = (text: string) => new TextEncoder().encode(text);

function storeFor(test: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'oep-revisions-'));
  const store = new WebStore(join(directory, 'web.sqlite'));
  test.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  return store;
}

test('Skill revisions retain the installed instructions, grants, resources and previous version through approval', t => {
  const store = storeFor(t);
  const library = store.capabilityLibrary();
  const name = 'fixture-procedure';
  const original = `---\nname: ${name}\ndescription: Record inspection notes.\n---\n# Procedure\nWrite the original record.\n`;
  library.install(new Map([['SKILL.md', bytes(original)], ['reference.md', bytes('REFERENCE-17')]]), 'fixture.zip');
  library.enable('main', name, true);

  const draft = library.reviseSkill(name);
  assert.equal(draft.revision, 2);
  assert.deepEqual(library.reviseSkill(name), draft);
  assert.throws(() => library.editSkillRevision(name, 2, 'check', draft.digest, undefined), refusal('revision-unchanged'));
  assert.throws(() => library.editSkillRevision(name, 2, 'save', draft.digest, original.replace(name, 'different-name')),
    refusal('skill-frontmatter-invalid'));
  const edited = original.replace('original record', 'revised record');
  const saved = library.editSkillRevision(name, 2, 'save', draft.digest, edited)!;
  assert.equal(saved.state, 'draft');
  assert.throws(() => library.editSkillRevision(name, 2, 'approve', saved.digest, undefined), refusal('skill-revision-check-required'));
  assert.throws(() => library.editSkillRevision(name, 2, 'save', draft.digest, original), refusal('revision-conflict'));
  const checked = library.editSkillRevision(name, 2, 'check', saved.digest, undefined)!;
  assert.equal(checked.state, 'checked');
  assert.match(library.grants('main')[0].instructions, /original record/u);
  assert.equal(library.editSkillRevision(name, 2, 'approve', checked.digest, undefined)?.state, 'installed');
  assert.match(library.grants('main')[0].instructions, /revised record/u);
  assert.equal(library.readResource('main', name, 'reference.md')?.toString(), 'REFERENCE-17');
  assert.equal(library.skillRevision(name, 1).source, original);
  assert.equal(library.skillRevision(name, 1).state, 'previous');
  const next = library.reviseSkill(name);
  assert.equal(next.revision, 3);
  library.editSkillRevision(name, 3, 'discard', next.digest, undefined);
  assert.equal(library.reviseSkill(name).revision, 4);
});

test('Workflow revision settings and identity stay independent, and discarded versions leave the library', t => {
  const store = storeFor(t);
  const library = store.capabilityLibrary();
  const runs = store.workflowStore();
  const id = 'synthetic/fixture@1.0.0';
  const definition = { metadata: { identity: id }, description: 'Original inspection.',
    steps: [{ capability: 'oep/value@1.0.0', inputs: { value: { source: 'fixed', value: 'ORIGINAL' } } }] };
  library.importWorkflow(bytes(JSON.stringify(definition)));
  const original = library.workflow(id)!;
  const preview = randomUUID();
  runs.start(preview, original, 'preview', 'main', 'owner');
  runs.finish(preview, 'succeeded');
  runs.approve(original, preview);
  runs.saveSettings(id, { limit: 17 });

  const next = library.reviseWorkflow(original);
  assert.equal(next, 'synthetic/fixture@1.0.1');
  assert.equal(library.reviseWorkflow(original), next);
  assert.equal(library.workflowRevision(next)?.base, id);
  assert.equal(library.workflowRevisionChanged(library.workflow(next)!), false);
  assert.deepEqual(runs.settings(next), { limit: 17 });
  runs.saveSettings(next, { limit: 19 });
  assert.deepEqual(runs.settings(id), { limit: 17 });
  const revision = library.saveWorkflowDraft(bytes(JSON.stringify({
    ...definition, description: 'Revised inspection.', metadata: { identity: next },
  })));
  assert.equal(library.workflowRevisionChanged(revision), true);
  assert.deepEqual(library.workflow(id)?.definition, original.definition);
  assert.equal(runs.approved(original), true);
  assert.equal(runs.approved(revision), false);
  library.discardWorkflowRevision(next);
  assert.equal(library.workflow(next), undefined);
  assert.equal(library.workflows().some(item => item.id === next), false);
  assert.throws(() => library.saveWorkflowDraft(bytes(JSON.stringify(revision.definition))), refusal('workflow-already-imported'));
  assert.equal(library.reviseWorkflow(original), 'synthetic/fixture@1.0.2');
});
