import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { CompanyWorkflowService } from '../../apps/adapter/src/runs/company-workflow-service.ts';
import { companyIds, companyWorkflows } from '../../apps/adapter/src/runs/company-workflows.ts';
import { bindWorkflowParameters, documentsDefault, targets, workflowFields } from '../../apps/adapter/src/runs/workflow-definition.ts';
import { WorkflowService } from '../../apps/adapter/src/runs/workflow-service.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import { SyntheticCompanyConnectors } from '../fixtures/workflows/company.ts';

// A synthetic Workflow with the shape of the owner's weekly report: a connector profile setting, an optional week whose
// help documents the current-week default, a repository URL and a preview-only switch.
const identity = 'synthetic/weekly-shape@1.0.0';
const weeklyShape = {
  kind: 'workflow', metadata: { identity, title: 'Synthetic weekly shape' }, description: 'Synthetic weekly report shape.',
  parameters: [
    { name: 'profile', label: 'Connector profile', kind: 'text', scope: 'static', required: true, min_length: 1 },
    { name: 'week', label: 'Report week (YYYY_WW)', kind: 'text', required: true, min_length: 1,
      description: 'Defaults to the current week when left empty.' },
    { name: 'github_repo', label: 'GitHub repository', kind: 'text', required: true, min_length: 1 },
    { name: 'max_rows', label: 'Maximum rows', kind: 'integer', required: true, default: 10, minimum: 1, maximum: 50 },
    { name: 'dry_run', label: 'Execution mode', kind: 'boolean', default: true },
  ],
  steps: [{ capability: targets.value, inputs: { value: { source: 'run', path: ['github_repo'] } } }],
};

function fixture() {
  mkdirSync(join(process.cwd(), '.phase0/tmp'), { recursive: true });
  const root = mkdtempSync(join(process.cwd(), '.phase0/tmp', 'run-panel-'));
  const store = new WebStore(join(root, 'web.sqlite'));
  store.capabilityLibrary().seed();
  return { root, store, close: () => { store.close(); rmSync(root, { recursive: true, force: true }); } };
}

test('a field with a default, or whose help documents an empty value, is not required', () => {
  assert.ok(documentsDefault('Defaults to the current week when left empty.'));
  assert.ok(documentsDefault('留空時使用本週'));
  assert.ok(!documentsDefault('The repository to report on.'));
  const { store, close } = fixture();
  try {
    store.capabilityLibrary().importWorkflow(Buffer.from(JSON.stringify(weeklyShape)));
    const fields = workflowFields(store.capabilityLibrary().workflow(identity)!);
    const required = Object.fromEntries(fields.map(field => [field.name, field.required]));
    assert.deepEqual(required, { profile: true, week: false, github_repo: true, max_rows: false, dry_run: false });
    // An empty week is left out so the Workflow applies its own default; a declared default is filled in.
    assert.deepEqual(bindWorkflowParameters(fields, { github_repo: 'https://github.com/sample/repository' }, 4096, { profile: 'sample' }),
      { profile: 'sample', github_repo: 'https://github.com/sample/repository', max_rows: 10, dry_run: true });
    assert.throws(() => bindWorkflowParameters(fields, {}, 4096, { profile: 'sample' }));
  } finally { close(); }
});

test('the company weekly report v2 runs with an empty week, which defaults to the current week', async () => {
  const { root, store, close } = fixture();
  const workflows = new WorkflowService(store, root, root, { redact: (text: string) => text, knowledge: undefined } as never, undefined,
    new CompanyWorkflowService(new SyntheticCompanyConnectors(), () => ({})));
  try {
    store.capabilityLibrary().importWorkflows([companyWorkflows.weeklyV2]);
    const workflow = workflows.get(companyIds.weeklyV2);
    const week = workflowFields(workflow).find(field => field.name === 'week')!;
    assert.equal(week.required, false);
    assert.match(String(week.help), /current week/);
    store.workflowStore().saveSettings(workflow.id, { profile: 'synthetic' });
    const job = workflows.startOwner(workflow, 'preview', { github_repo: 'sample/repository' }, undefined,
      { assistant: 'main', defaultModel: 'synthetic-model' });
    const done = await job.done;
    assert.equal(done.status, 'succeeded', JSON.stringify(done));
  } finally { await workflows.close(); close(); }
});

test('saving a Gateway assistant keeps a Workflow the owner unchecked turned off', async () => {
  const { root, store, close } = fixture();
  const workflows = new WorkflowService(store, root, root, { redact: (text: string) => text, knowledge: undefined } as never);
  try {
    store.capabilityLibrary().importWorkflow(Buffer.from(JSON.stringify(weeklyShape)));
    store.createAgent(store.agentCreation('helper', { name: 'Synthetic helper' }, () => {}));
    const workflow = workflows.get(identity);
    store.workflowStore().saveSettings(identity, { profile: 'sample' });
    const job = workflows.startOwner(workflow, 'preview', { github_repo: 'sample/repository' }, undefined,
      { assistant: 'main', defaultModel: 'synthetic-model' });
    store.workflowStore().approve(workflow, (await job.done).id);
    // Every Gateway assistant has it by default, not only the one that ran or drafted it.
    assert.deepEqual(store.workflowStore().grants('main'), [identity]);
    assert.deepEqual(store.workflowStore().grants('helper'), [identity]);
    const { revision } = store.agents().find(({ id }) => id === 'helper')!;
    store.updateAgent('helper', revision, { workflows: [] }, 'available');
    assert.deepEqual(store.workflowStore().grants('helper'), []);
    assert.deepEqual(store.agentBindings('helper').workflows, []);
    assert.deepEqual(store.workflowStore().grants('main'), [identity]);
  } finally { await workflows.close(); close(); }
});
