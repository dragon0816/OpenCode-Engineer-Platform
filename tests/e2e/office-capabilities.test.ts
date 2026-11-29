import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { HttpError } from '../../apps/adapter/src/http/errors.ts';
import { OfficeCapabilities } from '../../apps/adapter/src/runs/office-capabilities.ts';
import { officeCall, officeTargets, type OfficeTarget } from '../../apps/adapter/src/runs/office-input.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import { checkWorkflow, targets } from '../../apps/adapter/src/runs/workflow-definition.ts';
import { WorkflowService } from '../../apps/adapter/src/runs/workflow-service.ts';
import { guardedFixtureDirectory } from '../project-test-directory.ts';
import { dataDirectory } from './test-data.ts';

const data = mkdtempSync(join(dataDirectory(), 'b1-office-'));
const files = guardedFixtureDirectory('oep-office-');
const pack = process.env.OEP_PYTHON_DATA_PACK ?? join(data, 'python-data');
const store = new WebStore(join(data, 'web.sqlite'));
const grants = store.hostGrants([data]);
const readOnly = grants.approve({ kind: 'folder', resource: files, mode: 'read' });
const writable = grants.approve({ kind: 'folder', resource: files, mode: 'read-write' });
const context = () => ({ signal: new AbortController().signal, current: () => {} });

after(() => {
  store.close();
  rmSync(files, { recursive: true, force: true });
});

function call(target: OfficeTarget, grant: string, request: object, attachmentGrants?: string[]) {
  const parsed = officeCall(target, { grant, request, attachmentGrants });
  assert.ok(parsed);
  return parsed;
}

function python(code: string, ...args: string[]) {
  return execFileSync(process.env.OEP_PYTHON || 'python.exe', ['-I', '-B', '-c', code, pack, ...args], { encoding: 'utf8' });
}

test('Excel reads and writes a synthetic range, keeping the original bytes and returning the new hash', async () => {
  if (!existsSync(join(pack, 'oep-data-pack.json'))) {
    execFileSync(process.execPath, ['scripts/release/python-data.mjs', pack], { stdio: 'inherit' });
  }
  const workbook = join(files, 'Synthetic.xlsx');
  python('import sys; sys.path.insert(0,sys.argv[1]); from openpyxl import Workbook; w=Workbook(); w.active.title="Input"; w.active.append([1,2]); w.save(sys.argv[2])', workbook);
  const before = readFileSync(workbook);
  const office = new OfficeCapabilities(grants, data, { dataPack: pack });
  const request = { path: 'Synthetic.xlsx', sheet: 'Input', range: 'A1:B1' };
  assert.deepEqual((await office.run(call(officeTargets.excelRead, readOnly.id, request), context())).result,
    { values: [[1, 2]], classification: 'confidential' });
  const values = [[40, '=1+1']];
  const write = { ...request, values };
  await assert.rejects(office.run(call(officeTargets.excelWrite, readOnly.id, write), { ...context(), confirmed: true }), HttpError);
  await assert.rejects(office.run(call(officeTargets.excelWrite, writable.id, write), context()), HttpError);
  assert.deepEqual(readFileSync(workbook), before);
  const receipt = (await office.run(call(officeTargets.excelWrite, writable.id, write), { ...context(), confirmed: true })).result;
  assert.equal(typeof receipt.backup, 'string');
  assert.deepEqual(readFileSync(join(files, String(receipt.backup))), before);
  assert.equal(receipt.sha256, createHash('sha256').update(readFileSync(workbook)).digest('hex'));
  assert.deepEqual((await office.run(call(officeTargets.excelRead, readOnly.id, request), context())).result.values, values);
});

test('Word fills a split placeholder and extracts text and tables from the filled document', async () => {
  const path = join(files, 'template.docx');
  python(['import sys', 'sys.path.insert(0,sys.argv[1])', 'from docx import Document', 'd=Document()',
    'p=d.add_paragraph("Hello ")', 'p.add_run("{{na").bold = True', 'p.add_run("me}}!")',
    'd.add_table(rows=1, cols=1).cell(0,0).text="{{total}}"', 'd.save(sys.argv[2])'].join('\n'), path);
  const before = readFileSync(path);
  const office = new OfficeCapabilities(grants, data, { dataPack: pack });
  const filled = await office.run(call(officeTargets.word, readOnly.id,
    { path: 'template.docx', fields: { name: 'Sample', total: '42' }, output: 'filled.docx' }), context());
  assert.ok(filled.file);
  assert.equal(filled.result.classification, 'confidential');
  assert.deepEqual(readFileSync(path), before);
  const published = office.publish(filled.file);
  assert.deepEqual(office.download(published.id, published.name, published.sha256).data, filled.file.data);
  writeFileSync(join(files, 'filled.docx'), filled.file.data, { flag: 'wx' });
  const extraction = await office.run(call(officeTargets.word, readOnly.id, { path: 'filled.docx' }), context());
  assert.deepEqual(extraction.result, { text: 'Hello Sample!', tables: [[['42']]], classification: 'confidential' });
});

test('Outlook previews avoid COM and confirmed execution saves one draft through the fake COM seam', async () => {
  const outlook = grants.approve({ kind: 'outlook', mode: 'drafts-only' });
  const request = { recipients: ['sample@example.invalid'], subject: 'Synthetic draft', body: 'Synthetic plain text',
    attachments: [{ grant: readOnly.id, path: 'sample.txt' }] };
  writeFileSync(join(files, 'sample.txt'), 'Synthetic attachment file');
  const draft = call(officeTargets.outlook, outlook.id, request, [readOnly.id]);
  let calls = 0;
  const office = new OfficeCapabilities(grants, data, { com: async (plan, stage) => {
    calls++;
    assert.equal(readFileSync(join(stage, 'attachment-0', 'sample.txt'), 'utf8'), 'Synthetic attachment file');
    writeFileSync(join(stage, 'fake-plan.json'), JSON.stringify(plan));
    const result = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', 'tests/fixtures/workflows/fake-office.ps1', '-Stage', stage], { encoding: 'utf8', windowsHide: true }));
    assert.deepEqual(result, { entryId: 'synthetic-draft', created: 1, saved: 1, sent: 0,
      recipients: request.recipients, subject: request.subject, body: request.body, attachments: ['sample.txt'] });
    return result;
  } });
  assert.equal((await office.run(draft, { ...context(), preview: true })).result.planned, true);
  await assert.rejects(office.run(draft, context()), HttpError);
  assert.equal(calls, 0);
  assert.deepEqual((await office.run(draft, { ...context(), confirmed: true })).result,
    { entryId: 'synthetic-draft', classification: 'confidential' });
  grants.revoke(outlook.id);
  await assert.rejects(office.run(draft, { ...context(), confirmed: true }), HttpError);
  assert.equal(calls, 1);
});

test('Office effects need a checkpoint binding and unattended Workflow callers cannot write', async () => {
  const fixed = (value: unknown) => ({ source: 'fixed', value });
  const office = new OfficeCapabilities(grants, data, { com: async () => assert.fail('An unattended caller touched COM') });
  const workflows = new WorkflowService(store, data, data, { redact: text => text, knowledge: undefined },
    undefined, undefined, undefined, office);
  const definition = {
    metadata: { identity: 'synthetic/update-workbook@1.0.0' }, description: 'Update a synthetic workbook.',
    steps: [
      { capability: targets.checkpoint, inputs: { prompt: fixed('Apply the workbook update?'),
        fields: fixed([{ name: 'confirm', kind: 'boolean', required: true }]) } },
      { capability: officeTargets.excelWrite, inputs: { grant: fixed(writable.id),
        request: fixed({ path: 'Synthetic.xlsx', sheet: 'Input', range: 'A1', values: [[5]] }),
        consent: { source: 'step', step_index: 0, path: ['confirm'] } } },
    ],
  };
  const workflow = store.capabilityLibrary().saveWorkflowDraft(Buffer.from(JSON.stringify(definition)));
  assert.deepEqual(checkWorkflow(workflow).hostGrants, [{ id: writable.id, kind: 'folder', mode: 'read-write' }]);
  const malformed = structuredClone(workflow);
  (malformed.steps[1] as typeof definition.steps[1]).inputs.consent = fixed(true) as never;
  assert.throws(() => checkWorkflow(malformed), HttpError);
  const local = { assistant: 'main', model: 'synthetic-model', hostOwner: true };
  const preview = await workflows.start(workflow, 'preview', {}, undefined, local, 'owner').done;
  assert.equal(preview.status, 'awaiting-input');
  assert.ok(preview.checkpoint);
  assert.match(JSON.stringify(preview.checkpoint.summary), /Synthetic.xlsx/);
  assert.equal((await workflows.resume(preview.id, preview.checkpoint.id, { confirm: true }, () => true).done).status, 'succeeded');
  assert.throws(() => workflows.approve(workflow.id, preview.id, []), HttpError);
  workflows.approve(workflow.id, preview.id, [writable.id]);
  for (const [origin, flags] of [['owner', {}], ['owner', { channel: 'synthetic-channel' }],
    ['chat', { pluginEvent: true }], ['chat', { inTurn: true }]] as const) {
    assert.throws(() => workflows.start(workflow, 'run', {}, undefined,
      { assistant: 'main', model: 'synthetic-model', ...flags }, origin),
    (error: HttpError) => error.detail.code === 'office-confirmation-required');
  }
  const owner = await workflows.start(workflow, 'run', {}, undefined, local, 'owner').done;
  assert.equal(owner.status, 'awaiting-input');
  assert.ok(owner.checkpoint);
  const before = readFileSync(join(files, 'Synthetic.xlsx'));
  const declined = await workflows.resume(owner.id, owner.checkpoint.id, { confirm: false }, () => true).done;
  assert.equal(declined.status, 'succeeded');
  assert.equal(declined.log.at(-1)?.state, 'skipped');
  assert.deepEqual(readFileSync(join(files, 'Synthetic.xlsx')), before);
  await workflows.close();
});
