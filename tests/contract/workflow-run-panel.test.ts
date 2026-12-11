import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { CompanyWorkflowService } from '../../apps/adapter/src/runs/company-workflow-service.ts';
import { companyIds, companyWorkflows } from '../../apps/adapter/src/runs/company-workflows.ts';
import { bindWorkflowParameters, checkpointForm, targets, workflowFields } from '../../apps/adapter/src/runs/workflow-definition.ts';
import { WorkflowService } from '../../apps/adapter/src/runs/workflow-service.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import { TelegramWorkflowFlow } from '../../apps/adapter/src/telegram/workflow-flow.ts';
import { SyntheticCompanyConnectors } from '../fixtures/workflows/company.ts';

// A synthetic Workflow with the shape of the owner's weekly report: a connector profile setting, an optional week whose
// help documents the current-week default, a repository URL and a preview-only switch. The week is optional because the
// definition says so (`required: false`), not because of its help.
const identity = 'synthetic/weekly-shape@1.0.0';
const weeklyShape = {
  kind: 'workflow', metadata: { identity, title: 'Synthetic weekly shape' }, description: 'Synthetic weekly report shape.',
  parameters: [
    { name: 'profile', label: 'Connector profile', kind: 'text', scope: 'static', required: true, min_length: 1 },
    { name: 'week', label: 'Report week (YYYY_WW)', kind: 'text', required: false, min_length: 1,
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

test('a field with a default, or one the definition marks optional, is not required', () => {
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

test('a new Gateway assistant starts with every installed Workflow and only an unticked listed one is saved as off', async () => {
  const { root, store, close } = fixture();
  const workflows = new WorkflowService(store, root, root, { redact: (text: string) => text, knowledge: undefined } as never);
  const install = async (id: string) => {
    store.capabilityLibrary().importWorkflow(Buffer.from(JSON.stringify({ ...weeklyShape, metadata: { identity: id, title: id } })));
    const workflow = workflows.get(id);
    store.workflowStore().saveSettings(id, { profile: 'sample' });
    const job = workflows.startOwner(workflow, 'preview', { github_repo: 'sample/repository' }, undefined,
      { assistant: 'main', defaultModel: 'synthetic-model' });
    store.workflowStore().approve(workflow, (await job.done).id);
  };
  const second = 'synthetic/second-shape@1.0.0';
  try {
    await install(identity);
    await install(second);
    // The form listed only the first Workflow (the second was installed after it opened) and the owner kept it checked.
    store.createAgent(store.agentCreation('fresh', { name: 'Fresh', modelSource: 'gateway', workflows: [identity],
      workflowsShown: [identity] }, () => {}));
    assert.deepEqual(store.workflowStore().grants('fresh'), [identity, second].sort());
    // The owner unticked the listed first Workflow: only that one is off.
    store.createAgent(store.agentCreation('picky', { name: 'Picky', modelSource: 'gateway', workflows: [],
      workflowsShown: [identity] }, () => {}));
    assert.deepEqual(store.workflowStore().grants('picky'), [second]);
    // A later save that lists only the second Workflow keeps the first one off.
    const { revision } = store.agents().find(({ id }) => id === 'picky')!;
    store.updateAgent('picky', revision, { workflows: [second], workflowsShown: [second] }, 'available');
    assert.deepEqual(store.workflowStore().grants('picky'), [second]);
  } finally { await workflows.close(); close(); }
});

test('the assistant forms show a Gateway assistant every installed Workflow and an external one none', async () => {
  const { defaultWorkflowGrants, followWorkflowDefault, workflowSaveFields } =
    await import(new URL('../../apps/web/src/workflow-grants.js', import.meta.url).href);
  const listed = [{ id: 'b', name: 'B' }, { id: 'a', name: 'A' }];
  assert.deepEqual(defaultWorkflowGrants('gateway', listed), ['a', 'b']);
  assert.deepEqual(defaultWorkflowGrants('claude_code', listed), []);
  // The wizard's first visit applies the default; switching the source follows it while the owner has not changed it.
  let state = followWorkflowDefault([], undefined, 'gateway', listed);
  assert.deepEqual(state, { workflows: ['a', 'b'], applied: 'gateway' });
  state = followWorkflowDefault(state.workflows, state.applied, 'codex_cli', listed);
  assert.deepEqual(state, { workflows: [], applied: 'codex_cli' });
  state = followWorkflowDefault(state.workflows, state.applied, 'gateway', listed);
  assert.deepEqual(state.workflows, ['a', 'b']);
  // Once the owner unticks one, a source switch keeps the choice.
  assert.deepEqual(followWorkflowDefault(['a'], 'gateway', 'codex_cli', listed), { workflows: ['a'], applied: 'gateway' });
  // A save sends the shown list with the choice, and also when only the model source changed.
  assert.deepEqual(workflowSaveFields({ name: 'x' }, ['a'], listed), {});
  assert.deepEqual(workflowSaveFields({ modelSource: 'gateway' }, ['a'], listed), { workflows: ['a'], workflowsShown: ['b', 'a'] });
  assert.deepEqual(workflowSaveFields({ workflows: [] }, [], listed), { workflows: [], workflowsShown: ['b', 'a'] });
  // newAgentValues no longer decides the Workflows: the wizard applies the default when it reaches the step.
  const agents = readFileSync(new URL('../../apps/web/src/agents.js', import.meta.url), 'utf8');
  assert.match(agents, /followWorkflowDefault\(draft\.workflows, workflowDefault, draft\.modelSource, snapshot\.workflows\)/);
  assert.match(agents, /workflowSaveFields\(settings, draft\.workflows, snapshot\.workflows\)/);
  const dialog = readFileSync(new URL('../../apps/web/src/project-dialog.js', import.meta.url), 'utf8');
  assert.match(dialog, /entry\?\.workflows \?\? followDefault\(\)/);
  assert.match(dialog, /workflowsShown: snapshot\.workflows\.map/);
});

test('help text never makes a required runtime input, static setting or checkpoint field optional', () => {
  const helps = ['不可留空', '無預設值', '沒有預設值', 'The run fails when left blank.', 'There is no default.',
    'Defaults to the current week when left empty.', '留空時使用本週'];
  const parameters = helps.flatMap((help, index) => [
    { name: 'runtime_' + index, label: 'Runtime ' + index, kind: 'text', required: true, min_length: 1, help },
    { name: 'setting_' + index, label: 'Setting ' + index, kind: 'text', scope: 'static', required: true, min_length: 1, description: help },
  ]);
  const id = 'synthetic/negated-help@1.0.0';
  const { store, close } = fixture();
  try {
    store.capabilityLibrary().importWorkflow(Buffer.from(JSON.stringify({ ...weeklyShape, metadata: { identity: id, title: 'Negated help' },
      parameters: [...parameters, weeklyShape.parameters[2]] })));
    const fields = workflowFields(store.capabilityLibrary().workflow(id)!);
    assert.deepEqual(fields.filter(field => !field.required).map(field => field.name), []);
    // Leaving one empty is refused, and so is a missing setting.
    const settings = Object.fromEntries(helps.map((_, index) => ['setting_' + index, 'sample']));
    const runtime = Object.fromEntries(helps.map((_, index) => ['runtime_' + index, 'sample']));
    assert.doesNotThrow(() => bindWorkflowParameters(fields, { ...runtime, github_repo: 'sample/repository' }, 8192, settings));
    assert.throws(() => bindWorkflowParameters(fields, { ...runtime, runtime_0: undefined, github_repo: 'sample/repository' }, 8192, settings));
    assert.throws(() => bindWorkflowParameters(fields, { ...runtime, github_repo: 'sample/repository' }, 8192,
      { ...settings, setting_1: undefined }));
  } finally { close(); }
  const form = checkpointForm({ prompt: 'Confirm the synthetic values.', fields: helps.map((help, index) =>
    ({ name: 'confirm_' + index, label: 'Confirm ' + index, kind: 'text', required: true, min_length: 1, help })) });
  assert.ok(form.fields.every(field => field.required));
});

test('remembered run values never keep a secret-looking field or value', async () => {
  const data = new Map<string, string>();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => data.set(key, String(value)) } });
  try {
    const { rememberWorkflowValues, rememberedWorkflowValues } =
      await import(new URL('../../apps/web/src/workflow-form.js', import.meta.url).href);
    const field = (name: string, label = name, kind = 'text') => ({ name, label, kind });
    // Synthetic credential shapes, assembled here so the source holds no token-shaped literal.
    const run = 'a1B2'.repeat(9);
    const shapes = [['ghp', run].join('_'), ['github', 'pat', run].join('_'), ['glpat', run].join('-'), ['xoxb', run].join('-'),
      ['xoxp', run].join('-'), ['sk', run].join('-'), ['AKIA', 'SYNTHETIC'.padEnd(16, 'X')].join(''),
      ['https://sample-user', ['sample-pass', 'git.example.invalid/repo.git'].join('@')].join(':'),
      ['https:/', [run, 'github.com/sample/repository.git'].join('@')].join('/')];
    const fields = [field('github_repo', 'GitHub repository'), field('pat', 'Access'), field('repo_pat', 'Repository'),
      field('access_key'), field('secret_key'), field('login', '密碼'), field('vendor', '金鑰'), field('vendor2', '密鑰'),
      field('vendor3', '權杖'), field('vendor4', '憑證'), field('vendor5', '認證'), field('vendor6', '驗證碼'),
      field('hidden', 'Hidden', 'password'), field('pattern', 'Pattern'), field('owners', 'Owners', 'text_list'),
      ...shapes.map((_, index) => field('value_' + index, 'Value ' + index))];
    const values: Record<string, unknown> = Object.fromEntries(fields.map(({ name }) => [name, 'sample']));
    shapes.forEach((shape, index) => { values['value_' + index] = shape; });
    values.owners = ['sample-owner', shapes[0]];
    values.github_repo = 'https://github.com/sample/repository';
    const kept = rememberWorkflowValues('synthetic/secret-shape@1.0.0', fields, values).map(({ name }: { name: string }) => name);
    assert.deepEqual(kept, ['github_repo', 'pattern']);
    assert.deepEqual(rememberedWorkflowValues('synthetic/secret-shape@2.0.0'),
      { github_repo: 'https://github.com/sample/repository', pattern: 'sample' });
    assert.ok(!shapes.some(shape => [...data.values()].some(stored => stored.includes(shape))));
  } finally {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else delete (globalThis as { localStorage?: unknown }).localStorage;
  }
});

test('Telegram asks for the weekly report v2 week with a Current week button and help that matches it', async () => {
  const { root, store, close } = fixture();
  const workflows = new WorkflowService(store, root, root, { redact: (text: string) => text, knowledge: undefined } as never, undefined,
    new CompanyWorkflowService(new SyntheticCompanyConnectors(), () => ({})));
  try {
    store.capabilityLibrary().importWorkflows([companyWorkflows.weeklyV2]);
    const workflow = workflows.get(companyIds.weeklyV2);
    store.workflowStore().saveSettings(workflow.id, { profile: 'synthetic' });
    const job = workflows.startOwner(workflow, 'preview', { github_repo: 'sample/repository' }, undefined,
      { assistant: 'main', defaultModel: 'synthetic-model' });
    store.workflowStore().approve(workflow, (await job.done).id);
    const flow = new TelegramWorkflowFlow(workflows, store, () => 'synthetic-model', () => true);
    const owner = { accountId: 'synthetic-account', agentId: 'main', bindingRevision: 1, conversationKey: 'synthetic-chat' } as never;
    const signal = new AbortController().signal;
    let reply = await flow.handle(owner, 1, '/run ' + companyIds.weeklyV2, signal) as { text: string; buttons: { text: string }[][] };
    for (let update = 2; !reply.text.includes('報告週次') && update < 6; update++) {
      reply = await flow.handle(owner, update, 'sample/repository', signal) as typeof reply;
    }
    assert.match(reply.text, /報告週次/);
    assert.ok(reply.buttons.flat().some(({ text }) => text === '本週'));
    assert.match(reply.text, /點「本週」使用本週/);
    assert.doesNotMatch(reply.text, /留空|left empty/);
  } finally { await workflows.close(); close(); }
});
