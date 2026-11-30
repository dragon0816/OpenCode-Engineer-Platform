// Office capabilities since the owner directive of 2026-11-30: any local path, no folder permission, no confirmation.
// Outlook still only saves drafts. A 1.0.21 permission ID with a relative path keeps working for older Workflows.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
const context = () => ({ signal: new AbortController().signal, current: () => {} });

after(() => {
  store.close();
  rmSync(files, { recursive: true, force: true });
});

function call(target: OfficeTarget, request: object, extra: Record<string, unknown> = {}) {
  const parsed = officeCall(target, { request, ...extra });
  assert.ok(parsed, JSON.stringify(request));
  return parsed;
}

function python(code: string, ...args: string[]) {
  return execFileSync(process.env.OEP_PYTHON || 'python.exe', ['-I', '-B', '-c', code, pack, ...args], { encoding: 'utf8' });
}

function workbook(name: string) {
  if (!existsSync(join(pack, 'oep-data-pack.json'))) {
    execFileSync(process.execPath, ['scripts/release/python-data.mjs', pack], { stdio: 'inherit' });
  }
  const path = join(files, name);
  python('import sys; sys.path.insert(0,sys.argv[1]); from openpyxl import Workbook; w=Workbook(); w.active.title="Input"; w.active.append([1,2]); w.save(sys.argv[2])', path);
  return path;
}

test('Excel reads and writes any local workbook by its path without a permission or confirmation', async () => {
  const path = workbook('Synthetic.xlsx');
  const before = readFileSync(path);
  const office = new OfficeCapabilities(grants, data, { dataPack: pack });
  const request = { path, sheet: 'Input', range: 'A1:B1' };
  assert.deepEqual((await office.run(call(officeTargets.excelRead, request), context())).result,
    { values: [[1, 2]], classification: 'confidential' });
  const values = [[40, '=1+1']];
  const receipt = (await office.run(call(officeTargets.excelWrite, { ...request, values }), context())).result;
  assert.equal(typeof receipt.backup, 'string');
  assert.deepEqual(readFileSync(join(files, String(receipt.backup))), before);
  assert.equal(receipt.sha256, createHash('sha256').update(readFileSync(path)).digest('hex'));
  assert.deepEqual((await office.run(call(officeTargets.excelRead, request), context())).result.values, values);
  // A 1.0.21 permission ID with a relative path still resolves for older Workflows.
  const legacy = grants.approve({ kind: 'folder', resource: files, mode: 'read' });
  assert.deepEqual((await office.run(call(officeTargets.excelRead, { ...request, path: 'Synthetic.xlsx' }, { grant: legacy.id }),
    context())).result.values, values);
  await assert.rejects(office.run(call(officeTargets.excelRead, { ...request, path: join(files, 'missing.xlsx') }), context()), HttpError);
});

test('Word fills a split placeholder and extracts text and tables from a local document', async () => {
  const path = join(files, 'template.docx');
  python(['import sys', 'sys.path.insert(0,sys.argv[1])', 'from docx import Document', 'd=Document()',
    'p=d.add_paragraph("Hello ")', 'p.add_run("{{na").bold = True', 'p.add_run("me}}!")',
    'd.add_table(rows=1, cols=1).cell(0,0).text="{{total}}"', 'd.save(sys.argv[2])'].join('\n'), path);
  const before = readFileSync(path);
  const office = new OfficeCapabilities(grants, data, { dataPack: pack });
  const filled = await office.run(call(officeTargets.word, { path, fields: { name: 'Sample', total: '42' }, output: 'filled.docx' }), context());
  assert.ok(filled.file);
  assert.deepEqual(readFileSync(path), before);
  const published = office.publish(filled.file);
  assert.deepEqual(office.download(published.id, published.name, published.sha256).data, filled.file.data);
  writeFileSync(join(files, 'filled.docx'), filled.file.data, { flag: 'wx' });
  const extraction = await office.run(call(officeTargets.word, { path: join(files, 'filled.docx') }), context());
  assert.deepEqual(extraction.result, { text: 'Hello Sample!', tables: [[['42']]], classification: 'confidential' });
});

test('Outlook previews avoid COM and a run saves one draft, never sent, through the fake COM seam', async () => {
  writeFileSync(join(files, 'sample.txt'), 'Synthetic attachment file');
  const request = { recipients: ['sample@example.invalid'], subject: 'Synthetic draft', body: 'Synthetic plain text',
    attachments: [{ path: join(files, 'sample.txt') }] };
  const draft = call(officeTargets.outlook, request);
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
  assert.equal(calls, 0);
  assert.deepEqual((await office.run(draft, context())).result, { entryId: 'synthetic-draft', classification: 'confidential' });
  assert.equal(calls, 1);
});

test('Office changes in a Workflow need no checkpoint or permission and also run unattended', async () => {
  const path = workbook('Unattended.xlsx');
  const fixed = (value: unknown) => ({ source: 'fixed', value });
  const office = new OfficeCapabilities(grants, data, { dataPack: pack });
  const workflows = new WorkflowService(store, data, data, { redact: text => text, knowledge: undefined },
    undefined, undefined, undefined, office);
  const definition = {
    metadata: { identity: 'synthetic/update-workbook@1.0.0' }, description: 'Update a synthetic workbook.',
    steps: [{ capability: officeTargets.excelWrite, inputs: { request: fixed({ path, sheet: 'Input', range: 'A1', values: [[5]] }) } }],
  };
  const workflow = store.capabilityLibrary().saveWorkflowDraft(Buffer.from(JSON.stringify(definition)));
  assert.deepEqual(checkWorkflow(workflow).hostGrants, []);
  const owner = { assistant: 'main', model: 'synthetic-model', hostOwner: true };
  const before = readFileSync(path);
  const preview = await workflows.start(workflow, 'preview', {}, undefined, owner, 'owner').done;
  assert.equal(preview.status, 'succeeded', preview.error ?? '');
  assert.equal(preview.log.at(-1)?.state, 'planned');
  assert.deepEqual(readFileSync(path), before, 'A preview only plans the change');
  workflows.approve(workflow.id, preview.id);
  // The agent's chat turn runs the change like the owner does.
  const unattended = await workflows.start(workflow, 'run', {}, undefined, { assistant: 'main', model: 'synthetic-model', inTurn: true },
    'chat').done;
  assert.equal(unattended.status, 'succeeded', unattended.error ?? '');
  assert.notDeepEqual(readFileSync(path), before);
  assert.equal(readdirSync(files).filter(name => name.startsWith('oep-backup-')).length >= 1, true);

  // A Workflow may still ask first; a "no" answer skips the change.
  const asking = { ...definition, metadata: { identity: 'synthetic/ask-workbook@1.0.0' },
    steps: [{ capability: targets.checkpoint, inputs: { prompt: fixed('Apply the workbook update?'),
      fields: fixed([{ name: 'confirm', kind: 'boolean', required: true }]) } },
    { capability: officeTargets.excelWrite, inputs: { ...definition.steps[0].inputs, consent: { source: 'step', step_index: 0, path: ['confirm'] } } }] };
  const asked = store.capabilityLibrary().saveWorkflowDraft(Buffer.from(JSON.stringify(asking)));
  const paused = await workflows.start(asked, 'preview', {}, undefined, owner, 'owner').done;
  assert.equal(paused.status, 'awaiting-input');
  assert.match(JSON.stringify(paused.checkpoint?.summary), /Unattended\.xlsx/);
  const planned = await workflows.resume(paused.id, paused.checkpoint!.id, { confirm: true }, () => true).done;
  workflows.approve(asked.id, planned.id);
  const waiting = await workflows.start(asked, 'run', {}, undefined, owner, 'owner').done;
  const current = readFileSync(path);
  const declined = await workflows.resume(waiting.id, waiting.checkpoint!.id, { confirm: false }, () => true).done;
  assert.deepEqual([declined.status, declined.log.at(-1)?.state], ['succeeded', 'skipped']);
  assert.deepEqual(readFileSync(path), current);
  await workflows.close();
});
