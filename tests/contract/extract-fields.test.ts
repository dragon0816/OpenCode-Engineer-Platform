import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { HttpError } from '../../apps/adapter/src/http/errors.ts';
import { readWorkflow } from '../../apps/adapter/src/runs/capability-library.ts';
import { applyModel, extractFields, matchLabels, mergeReview, parseFieldDefinitions, reviewForm, typedValue }
  from '../../apps/adapter/src/runs/extract-fields.ts';
import { checkpointForm, checkWorkflow, targets } from '../../apps/adapter/src/runs/workflow-definition.ts';
import { WorkflowService } from '../../apps/adapter/src/runs/workflow-service.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import { sampleWorkflows } from '../../apps/adapter/src/runs/sample-workflows.ts';

const fixed = (value: unknown) => ({ source: 'fixed', value });
const step = (step_index: number, ...path: string[]) => ({ source: 'step', step_index, path });
const box = (index: number): [number, number, number, number] => [12, 30 * index + 8, 240, 22];
const page = (...texts: string[]) => ({ pages: [{ page: 1, status: 'local' as const, lines: texts.map((text, index) => ({ text, box: box(index) })) }] });
const questionnaire = page('Customer Survey', 'Respondent: Alice Example', 'Department: Quality', 'Date: 2026/11/30',
  'Satisfaction: 4', 'Email: alice at example.test', 'Comments', 'Faster delivery please');
const fields = [
  { name: 'respondent', label: 'Respondent', type: 'text', example: 'Alice Example', required: true },
  { name: 'department', label: 'Department', type: 'text', example: 'Quality' },
  { name: 'date', label: 'Date', type: 'date', example: '2026-11-30' },
  { name: 'satisfaction', label: 'Satisfaction', type: 'integer', example: '4' },
  { name: 'email', label: 'Email', type: 'email', example: 'alice@example.test' },
  { name: 'comments', label: 'Comments', type: 'text', example: 'Faster delivery' },
  { name: 'team_size', label: 'Team size', type: 'integer', example: '12' },
];
const workflow = (definition: Record<string, unknown>) => readWorkflow(Buffer.from(JSON.stringify(definition)));
const failureAt = (definition: Record<string, unknown>) => {
  try { checkWorkflow(workflow(definition)); } catch (error) { if (error instanceof HttpError) return error.detail.params?.at; throw error; }
  return 'accepted';
};

test('field definitions accept name, type and example and refuse unknown or duplicate entries', () => {
  assert.equal(parseFieldDefinitions(fields).length, 7);
  for (const bad of [[], [{ name: 'Bad Name', type: 'text' }], [{ name: 'a', type: 'colour' }], [{ name: 'a', type: 'text', extra: 1 }],
    [{ name: 'a', type: 'text' }, { name: 'a', type: 'text' }], [{ name: 'a', type: 'select' }], [{ name: 'a', type: 'text', options: ['x'] }],
    Array.from({ length: 21 }, (_, index) => ({ name: 'f' + index, type: 'text' }))]) {
    assert.throws(() => parseFieldDefinitions(bad), (error: HttpError) => error.detail.code === 'extract-fields-invalid');
  }
  assert.deepEqual(typedValue({ type: 'date' }, '2026/1/5'), { value: '2026-01-05', ok: true });
  assert.deepEqual(typedValue({ type: 'integer' }, '1,250'), { value: 1250, ok: true });
  assert.equal(typedValue({ type: 'email' }, 'alice at example.test').ok, false);
  assert.deepEqual(typedValue({ type: 'select', options: ['Yes', 'No'] }, 'yes'), { value: 'Yes', ok: true });
});

test('label matching returns values, positions and confidence, and flags uncertain fields for review', async () => {
  const definitions = parseFieldDefinitions(fields);
  const result = await extractFields(definitions, questionnaire, 0.8);
  const byName = Object.fromEntries(result.fields.map(field => [field.name, field]));
  assert.deepEqual(byName.respondent, { name: 'respondent', label: 'Respondent', type: 'text', value: 'Alice Example', raw: 'Alice Example',
    confidence: 0.95, source: 'label', page: 1, line: 1, box: box(1) });
  assert.equal(byName.date.value, '2026-11-30');
  assert.equal(byName.satisfaction.value, 4);
  // A label on its own line is followed by its value; the value's position is reported.
  assert.deepEqual([byName.comments.value, byName.comments.confidence, byName.comments.box], ['Faster delivery please', 0.85, box(7)]);
  // Text that does not look like the field's type halves the confidence.
  assert.deepEqual([byName.email.value, byName.email.confidence], ['alice at example.test', 0.48]);
  assert.deepEqual([byName.team_size.value, byName.team_size.confidence, byName.team_size.source], ['', 0, 'none']);
  assert.deepEqual(result.review, ['email', 'team_size']);
  assert.equal(result.confirmed, false);
});

test('a model answer counts with high confidence only when its value is on the page', () => {
  const definitions = parseFieldDefinitions(fields);
  const current = matchLabels(definitions, questionnaire);
  const reply = JSON.stringify({ fields: { email: { value: 'alice at example.test', line: 6 }, team_size: { value: '12', line: 99 } } });
  const applied = Object.fromEntries(applyModel(definitions, current, questionnaire, reply).map(field => [field.name, field]));
  // The email value is on the page but is still not an email, so it stays uncertain.
  assert.equal(applied.email.confidence, 0.48);
  // "12" is nowhere on the page: an invented value never passes the threshold.
  assert.deepEqual([applied.team_size.value, applied.team_size.confidence, applied.team_size.box], [12, 0.4, null]);
  const verified = applyModel(definitions, current, page('Team members: 12'), JSON.stringify({ fields: { team_size: { value: '12', line: 1 } } }));
  assert.deepEqual(verified.find(field => field.name === 'team_size')!.confidence, 0.85);
  assert.deepEqual(applyModel(definitions, current, questionnaire, 'not json'), current);
});

test('uncertain fields produce a valid AEP checkpoint form, and confirmed answers become fully confident', async () => {
  const definitions = parseFieldDefinitions(fields);
  const result = await extractFields(definitions, questionnaire, 0.8);
  const form = reviewForm(definitions, result);
  const parsed = checkpointForm({ prompt: form.prompt, fields: form.fields });
  assert.deepEqual(parsed.fields.map(field => [field.name, field.kind, field.default]), [['email', 'text', 'alice at example.test'],
    ['team_size', 'integer', undefined]]);
  assert.match(String(parsed.fields[0].help), /信心 48%.*confidence 48%/);
  assert.equal(form.summary.confident.Respondent, 'Alice Example');
  const merged = mergeReview(result, { email: 'alice@example.test', team_size: 12 });
  assert.deepEqual(merged.review, []);
  assert.equal(merged.confirmed, true);
  assert.deepEqual(merged.fields.find(field => field.name === 'email'), { ...result.fields.find(field => field.name === 'email'),
    value: 'alice@example.test', confidence: 1, source: 'owner' });
  assert.equal(merged.csv.split('\r\n')[1], 'Alice Example,Quality,2026-11-30,4,alice@example.test,Faster delivery please,12');
  // A value from a scanned page never becomes a spreadsheet formula.
  assert.match(mergeReview(result, { email: '=HYPERLINK("x")' }).csv, /,"'=HYPERLINK\(""x""\)",/);
  const many = parseFieldDefinitions(Array.from({ length: 13 }, (_, index) => ({ name: 'f' + index, type: 'text' })));
  const uncertain = await extractFields(many, page('Unrelated text'), 0.8);
  assert.equal(uncertain.review.length, 13);
  assert.throws(() => reviewForm(many, uncertain), (error: HttpError) => error.detail.code === 'extract-fields-too-uncertain');
});

function service(t: TestContext) {
  const root = mkdtempSync(join(process.cwd(), '.phase0/tmp', 'fields-'));
  const store = new WebStore(join(root, 'web.sqlite'));
  const workflows = new WorkflowService(store, root, root, { redact: text => text, knowledge: undefined });
  t.after(async () => { await workflows.close(); store.close(); rmSync(root, { recursive: true, force: true }); });
  return { store, workflows };
}

const extractionWorkflow = {
  kind: 'workflow', metadata: { identity: 'oep/synthetic-fields@1.0.0', title: 'Synthetic fields' },
  description: 'Extract synthetic questionnaire fields and save them as CSV.', parameters: [],
  steps: [
    { capability: targets.value, inputs: { value: fixed(questionnaire) } },
    { capability: targets.fields, inputs: { ocr: step(0), fields: fixed(fields.slice(0, 6)), use_model: fixed(false) } },
    { capability: targets.write, inputs: { name: fixed('answers.csv'), content: step(1, 'csv') } },
  ],
  outputs: { values: step(1, 'values') },
};

test('a low-confidence field pauses the run at a generated form, and the answer continues it', { timeout: 60_000 }, async t => {
  const { store, workflows } = service(t);
  store.capabilityLibrary().importWorkflow(Buffer.from(JSON.stringify(extractionWorkflow)));
  const definition = workflows.get('oep/synthetic-fields@1.0.0');
  const started = workflows.start(definition, 'preview', {}, undefined, { assistant: 'main', model: 'synthetic' }, 'owner');
  const paused = await started.done;
  assert.equal(paused.status, 'awaiting-input');
  assert.equal(paused.checkpoint?.fields.length, 1);
  assert.deepEqual([paused.checkpoint?.fields[0].name, paused.checkpoint?.fields[0].default], ['email', 'alice at example.test']);
  assert.deepEqual(paused.checkpoint?.summary, { confident: { Respondent: 'Alice Example', Department: 'Quality', Date: '2026-11-30',
    Satisfaction: 4, Comments: 'Faster delivery please' }, threshold: 0.8 });
  assert.throws(() => workflows.resume(paused.id, paused.checkpoint!.id, { email: 'alice@example.test', extra: 1 }, () => true),
    (error: HttpError) => error.detail.code === 'workflow-parameters-invalid');
  const resumed = workflows.resume(paused.id, paused.checkpoint!.id, { email: 'alice@example.test' }, () => true);
  const finished = await resumed.done;
  assert.equal(finished.status, 'succeeded');
  assert.deepEqual(finished.outputs, { values: { respondent: 'Alice Example', department: 'Quality', date: '2026-11-30', satisfaction: 4,
    email: 'alice@example.test', comments: 'Faster delivery please' } });
  assert.deepEqual(finished.log.map(entry => [entry.target, entry.state]), [[targets.value, 'running'], [targets.value, 'succeeded'],
    [targets.fields, 'running'], [targets.fields, 'succeeded'], [targets.write, 'running'], [targets.write, 'planned']]);

  // A run that cannot show a form (from chat) fails with a fixed code instead of using unconfirmed values.
  const chat = await workflows.start(definition, 'preview', {}, undefined, { assistant: 'main', model: 'synthetic' }, 'chat').done;
  assert.deepEqual([chat.status, chat.error], ['failed', 'extract-fields-review-required']);
});

test('extract-fields is a checkpoint for the rule that forms come before the first write', () => {
  const definition = structuredClone(extractionWorkflow) as typeof extractionWorkflow & { steps: unknown[] };
  definition.steps = [definition.steps[0], definition.steps[2], definition.steps[1]];
  (definition.steps[1] as { inputs: Record<string, unknown> }).inputs.content = fixed('placeholder');
  assert.equal(failureAt(definition), 'checkpoint');
  for (const sample of sampleWorkflows) assert.deepEqual(checkWorkflow(workflow(sample)).plan.map(({ effect }) => effect), ['read', 'model', 'write']);
});

const site = 'http://127.0.0.1:43123';
const webWorkflow = (actions: unknown[], extra: Record<string, unknown> = {}, prefix: unknown[] = []) => ({
  kind: 'workflow', metadata: { identity: 'oep/synthetic-web@1.0.0', title: 'Synthetic web' }, description: 'Read a synthetic intranet table.',
  parameters: [{ name: 'item', label: 'Item', kind: 'text' }], web: { origins: [site] },
  steps: [...prefix, { capability: targets.web, inputs: { actions: fixed(actions), values: { source: 'run', path: [] }, ...extra } }],
  outputs: {},
});
const read = [{ do: 'open', url: site + '/orders' }, { do: 'read_table', table: '#orders', key_column: 'ID', save_as: 'orders' }];
const submit = [{ do: 'open', url: site + '/form' }, { do: 'fill', target: { label: 'Item', kind: 'field' }, value: '{item}' },
  { do: 'click', target: { label: 'Send', kind: 'button' } }];
const approval = { capability: targets.checkpoint, inputs: { prompt: fixed('Send this item?'),
  fields: fixed([{ name: 'approved', label: 'Send', kind: 'boolean', required: true }]) } };

test('website steps may open any http site; the web list is optional and only informs the review', () => {
  const checked = checkWorkflow(workflow(webWorkflow(read)));
  assert.deepEqual(checked.web?.origins.map(origin => origin.key), ['http://127.0.0.1:43123']);
  assert.deepEqual(checked.plan.map(({ effect }) => effect), ['external']);
  // Without a list, the review shows the sites of fixed addresses.
  assert.deepEqual(checkWorkflow(workflow({ ...webWorkflow(read), web: undefined })).web?.origins.map(origin => origin.key),
    ['http://127.0.0.1:43123']);
  // A list that is present must still be well formed.
  for (const origins of [['*'], ['https://*.example.test'], ['file:///C:/'], ['https://intranet.example/path'], ['ftp://intranet.example'],
    ['https://user@intranet.example'], [site, site + '/'], [], Array.from({ length: 17 }, (_, index) => `https://h${index}.example`)]) {
    assert.equal(failureAt({ ...webWorkflow(read), web: { origins } }), 'web', JSON.stringify(origins));
  }
  // Other ports, schemes and dynamic addresses are accepted; a site outside the list is added to the review.
  assert.deepEqual(checkWorkflow(workflow(webWorkflow([{ do: 'open', url: 'http://127.0.0.1:43124/orders' }]))).web?.origins
    .map(origin => origin.key), ['http://127.0.0.1:43123', 'http://127.0.0.1:43124']);
  assert.equal(failureAt(webWorkflow([{ do: 'open', url: 'https://127.0.0.1:43123/orders' }])), 'accepted');
  assert.equal(failureAt(webWorkflow([{ do: 'open', url: '{target}/orders' }])), 'accepted');
  assert.equal(failureAt({ ...extractionWorkflow, web: { origins: [site] } }), 'accepted');
});

test('a website step that submits data needs no checkpoint; an optional consent can still come from one', () => {
  assert.equal(failureAt(webWorkflow(submit)), 'accepted');
  assert.equal(failureAt(webWorkflow(submit, { consent: fixed(true) })), 'accepted');
  const checked = checkWorkflow(workflow(webWorkflow(submit, { consent: step(0, 'approved') }, [approval])));
  assert.deepEqual(checked.plan.map(({ effect }) => effect), ['read', 'write']);
  // Clicking a labelled link only navigates; clicking a button or a CSS target may submit a form and counts as a write.
  assert.deepEqual(checkWorkflow(workflow(webWorkflow([...read, { do: 'click', target: { label: 'Next page', kind: 'link' } }])))
    .plan.map(({ effect }) => effect), ['external']);
  assert.deepEqual(checkWorkflow(workflow(webWorkflow([...read, { do: 'click', target: { css: '#go' } }]))).plan.map(({ effect }) => effect),
    ['write']);
});
