import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { HttpError } from '../../apps/adapter/src/http/errors.ts';
import { targets } from '../../apps/adapter/src/runs/workflow-definition.ts';
import { WorkflowService } from '../../apps/adapter/src/runs/workflow-service.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';

const refusal = (code: string) => (error: unknown) => error instanceof HttpError && error.detail.code === code;
const fixed = (value: unknown) => ({ source: 'fixed', value });
const definition = (identity: string) => ({
  kind: 'workflow', metadata: { identity, title: 'Synthetic record' }, description: 'Record a synthetic inspection value.',
  parameters: [{ name: 'value', label: 'Value', kind: 'text', required: true }],
  steps: [
    { capability: targets.value, inputs: { value: { source: 'run', path: ['value'] } } },
    { capability: targets.write, inputs: { name: fixed('record.txt'), content: { source: 'step', step_index: 0 } } },
  ],
  outputs: { value: { source: 'step', step_index: 0 } },
});

test('the owner\'s Run click runs a Workflow draft without a preview or approval and installs it', async () => {
  mkdirSync(join(process.cwd(), '.phase0/tmp'), { recursive: true });
  const root = mkdtempSync(join(process.cwd(), '.phase0/tmp', 'workflow-draft-'));
  const store = new WebStore(join(root, 'web.sqlite'));
  store.capabilityLibrary().seed();
  const workflows = new WorkflowService(store, root, root, { redact: text => text, knowledge: undefined });
  try {
    const library = store.capabilityLibrary();
    const id = 'synthetic/draft-record@1.0.0';
    library.importWorkflow(new TextEncoder().encode(JSON.stringify(definition(id))));
    const draft = workflows.get(id);
    const owner = { assistant: 'main', defaultModel: 'synthetic-model' };
    assert.equal(store.workflowStore().approved(draft), false);
    // Only the owner's click in the Workflow page runs a draft; chat and scheduled runs still need an installed one.
    assert.throws(() => workflows.startOwner(draft, 'run', { value: 'ALDER-17' }, undefined, owner), refusal('workflow-not-approved'));
    assert.throws(() => workflows.startOwner(draft, 'run', { value: 'ALDER-17' }, undefined, { ...owner, fromChat: true, ownerClick: true }),
      refusal('workflow-unavailable'));
    const job = workflows.startOwner(draft, 'run', { value: 'ALDER-17' }, undefined, { ...owner, ownerClick: true });
    const { status } = await job.done;
    assert.equal(status, 'succeeded');
    assert.equal(readFileSync(join(root, 'workflow-output', job.id, 'record.txt'), 'utf8'), 'ALDER-17');
    // That run installed the draft: it can now be enabled for an assistant and run from a schedule or chat.
    assert.equal(store.workflowStore().approved(draft), true);
    assert.equal((workflows.libraryEntries() as unknown as { id: string; state: string }[]).find(entry => entry.id === id)?.state, 'installed');
    store.workflowStore().enable('main', draft, true);
    assert.deepEqual(store.workflowStore().grants('main'), [id]);
    // An unchanged revision is not a new version to install.
    const revision = workflows.get(library.reviseWorkflow(draft));
    assert.throws(() => workflows.startOwner(revision, 'run', { value: 'ALDER-17' }, undefined, { ...owner, ownerClick: true }),
      refusal('revision-unchanged'));
    assert.equal(store.workflowStore().approved(revision), false);
  } finally {
    await workflows.close();
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});
