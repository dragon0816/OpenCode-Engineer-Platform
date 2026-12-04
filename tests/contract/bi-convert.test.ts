import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { strToU8, zipSync } from 'fflate';
import { convertPolicy, importConvertSkill, validateConversion } from '../../apps/adapter/src/bi/convert-bundle.ts';
import { DocumentExtraction } from '../../apps/adapter/src/bi/document-extraction.ts';
import { documentWorker } from '../../apps/adapter/src/bi/document-worker.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { KnowledgeStore } from '../../packages/knowledge/src/store.ts';
import { sha256 } from '../../packages/knowledge/src/snapshot.ts';
import { until } from '../../scripts/phase0/probe-http.ts';
import { pdf, stream } from '../fixtures/knowledge/pdf.ts';

const skill = '---\nname: synthetic-converter\ndescription: A synthetic test conversion.\n---\nRetain evidence.\n';
const script = 'def convert(kind, data, projection):\n    return projection\n';
const packageBytes = zipSync({ 'SKILL.md': strToU8(skill), 'convert.py': strToU8(script) });
const bytes = Buffer.from('Synthetic measurements are 13 mm.');

function scratch(t: TestContext) {
  const parent = resolve('.phase0');
  mkdirSync(parent, { recursive: true });
  const root = mkdtempSync(join(parent, 'bi-contract-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test('BI imports identical Skill files from a folder and ZIP and rejects traversal or a missing entrypoint', t => {
  const root = scratch(t);
  writeFileSync(join(root, 'SKILL.md'), skill);
  writeFileSync(join(root, 'convert.py'), script);
  const folder = importConvertSkill(root);
  assert.equal(folder.name, 'synthetic-converter');
  assert.equal(importConvertSkill(packageBytes).id, folder.id);
  assert.equal(importConvertSkill(zipSync({ 'bundle/SKILL.md': strToU8(skill), 'bundle/convert.py': strToU8(script) })).id, folder.id);
  assert.throws(() => importConvertSkill(zipSync({ 'SKILL.md': strToU8(skill) })));
  assert.throws(() => importConvertSkill(zipSync({ 'SKILL.md': strToU8(skill), 'convert.py': strToU8(script), '../outside': strToU8('data') })));
});

test('BI conversion checks coverage, table dimensions, hyperlinks, media and embedded video references', () => {
  const source = [{ locator: 'slide:1', text: [
    '## Readings', '', '| Sensor | Value |', '| --- | --- |', '| Alpha | 13 |', '',
    '[Manual](https://example.invalid/manual) · [Readings](#readings) · ![Figure](assets/image-1.png)', '', 'video at original slide 1',
  ].join('\n') }];
  assert.deepEqual(validateConversion(source, ['slide:1'], new Set(['assets/image-1.png'])), []);
  const trial = [{ locator: 'slide:1', text: '| Sensor |\n| --- | --- |\n| Alpha | 13 |\n\n[Unresolved](missing.md)\n\n![Figure](assets/image-2.png)' }];
  assert.deepEqual(new Set(validateConversion(trial, ['slide:1', 'slide:2'], new Set(), source).map(({ code }) => code)),
    new Set(['table', 'link', 'asset', 'video', 'coverage']));
  assert.deepEqual(validateConversion([{ locator: 'page:1', text: ' ' }], ['page:1'], new Set()), [{ code: 'coverage', detail: 'page:1' }]);
});

test('BI resolves domain and source choices, retains trials and marks dependent reviews for re-extraction on adoption', async t => {
  const root = scratch(t);
  const store = new KnowledgeStore(join(root, 'knowledge.sqlite'));
  const knowledge = { reviewStore: store, benchmarks: new Map([['fake-conversion', {}]]) } as NonNullable<Runtime['knowledge']>;
  const path = join(root, 'bi-documents.sqlite');
  const extraction = new DocumentExtraction(path, knowledge, () => new Set());
  const stop = new AbortController();
  let projection = bytes.toString();
  const worker: typeof documentWorker = async <T>([operation]: string[], input: Buffer, _signal: AbortSignal, _ocr?: unknown,
    custom?: Parameters<typeof documentWorker>[4]) => {
    if (operation === 'convert-custom') {
      assert.equal(Buffer.from(custom!.files.get('convert.py')!).toString(), script);
      const { sections } = JSON.parse(custom!.projection.toString());
      return { sections } as T;
    }
    assert.equal(operation, 'convert-bundle');
    assert.deepEqual(input, bytes);
    return { sha256: sha256(input), title: '', pages: [], segments: [{ locator: 'paragraph:1', text: projection }] } as T;
  };
  const options = { worker, signal: stop.signal, bundles: true, mode: 'step' as const };
  try {
    const base = extraction.choices()[0];
    extraction.createWorkspace('Synthetic Measurements', base.id, false, ['Calibration']);
    const target = extraction.choices(true).find(choice => choice.title === 'Synthetic Measurements')!;
    const domain = target.domains.find(({ label }) => label === 'Calibration')!.id;
    const custom = extraction.importConverter(target.id, domain, packageBytes).id;
    extraction.configureConversion(target.id, undefined, { agent: 'gateway:fake-conversion' });
    extraction.configureConversion(target.id, domain, { skill: custom });
    assert.deepEqual(extraction.conversionOptions(target.id, domain).effective, { skill: custom, agent: 'gateway:fake-conversion' });
    const source = extraction.start({ ref: 'synthetic.md', bytes }, target.id, false, { ...options, domain, choices: { agent: 'local' } });
    const ready = async (id: string) => until(async () => {
      const run = extraction.status(id);
      return run && run.state !== 'converting' && !extraction.busy() ? run : undefined;
    });
    const first = await ready(source.id);
    assert.equal(first.state, 'converted');
    assert.deepEqual(first.convertPolicy, convertPolicy({ agent: 'local' }, { skill: custom }, { agent: 'gateway:fake-conversion' }));

    const review = 'dependent-draft';
    store.stage(review, { vault: { id: target.vault, kind: 'bi', title: target.title }, schema: store.installReviewSchema(
      target.vault, 'document-note', '1', ['content']).sha256,
      cards: [{ id: 'reading', type: 'record', key: 'reading', title: 'Synthetic reading', version: '1',
        fields: { content: bytes.toString() } }], relationships: [],
      sources: [{ id: 'source', ref: 'synthetic.md', original: bytes.toString(), markdown: bytes.toString() }],
      evidence: [{ sourceId: 'source', cardId: 'reading', field: 'content', start: 0, end: bytes.length }] });
    const runs = new DatabaseSync(path);
    try {
      runs.prepare("UPDATE runs SET status=json_set(status,'$.stage','ingest','$.state','awaiting-review','$.reviewId',?) WHERE id=?")
        .run(review, first.id);
    } finally { runs.close(); }

    projection = 'Replacement Markdown, from the retained synthetic source.';
    const trial = await ready(extraction.reconvert(first.id, undefined, options).id);
    assert.equal(trial.state, 'converted');
    assert.equal(extraction.status(first.id)?.activeTrial, trial.id);
    assert.equal(extraction.conversionMarkdown(first.id).markdown, bytes.toString());
    assert.equal(extraction.compareConversion(trial.id).sourceText, bytes.toString());
    const revision = join(root, 'bi-conversions', 'revisions', trial.id);
    assert.equal(readFileSync(join(revision, 'converted.md'), 'utf8'), projection);
    assert.equal(JSON.parse(readFileSync(join(revision, 'manifest.json'), 'utf8')).source, sha256(bytes));
    assert.throws(() => extraction.resume(trial.id, options), /Adopt/);
    const adopted = extraction.decideTrial(trial.id, 'adopt');
    assert.equal(adopted.conversion?.stale, true);
    assert.equal(adopted.staleReviewId, review);
    assert.equal(extraction.conversionMarkdown(first.id).markdown, projection);
    assert.throws(() => store.decideReview(review, 0, 'approved'), /re-ingest/);
    assert.throws(() => extraction.decideTrial(trial.id, 'discard'));
    assert.deepEqual(readFileSync(join(root, 'bi-conversions', 'originals', sha256(bytes))), bytes);

    const discarded = await ready(extraction.reconvert(first.id, undefined, options).id);
    extraction.decideTrial(discarded.id, 'discard');
    assert.equal(extraction.status(first.id)?.activeTrial, undefined);
    assert.equal(readFileSync(join(root, 'bi-conversions', 'revisions', discarded.id, 'converted.md'), 'utf8'), projection);
    assert.equal(extraction.conversionMarkdown(first.id).revision, 1);
  } finally { await extraction.close(); store.close(); }
});

test('BI registers project authoring and standalone repair without the settings chat', () => {
  const ui = readFileSync('apps/web/src/bi-builder.js', 'utf8');
  const runtime = readFileSync('apps/adapter/src/plugins/runtime.ts', 'utf8');
  assert.doesNotMatch(ui, /biAiAssist|bi\.assist/);
  assert.doesNotMatch(runtime, /case 'bi\.assist'/);
  assert.match(runtime, /case 'bi\.proposecandidate'/);
  assert.match(ui, /biConvert\.openProject/);
  assert.match(ui, /bi\.projectsettings/);
});

test('interactive conversion requires current model consent while unattended conversion uses its chosen provider', async t => {
  const root = scratch(t);
  const store = new KnowledgeStore(join(root, 'knowledge.sqlite'));
  const requests: string[] = [];
  const knowledge = { reviewStore: store, benchmarks: new Map([['fake', {}]]), propose: async () => {
    requests.push('gateway');
    return { content: JSON.stringify({ sections: [{ locator: 'paragraph:1', text: 'Reviewed synthetic measurement.' }] }) };
  } } as unknown as NonNullable<Runtime['knowledge']>;
  const extraction = new DocumentExtraction(join(root, 'bi-documents.sqlite'), knowledge, () => new Set());
  const worker: typeof documentWorker = async <T>(_args: string[], input: Buffer) =>
    ({ sha256: sha256(input), title: '', segments: [{ locator: 'paragraph:1', text: input.toString() }] }) as T;
  const options = { worker, signal: new AbortController().signal, bundles: true, mode: 'step' as const };
  try {
    const base = extraction.choices()[0];
    extraction.createWorkspace('Synthetic model preferences', base.id, true);
    const target = extraction.choices(true).find(choice => choice.title === 'Synthetic model preferences')!;
    extraction.configureConversion(target.id, undefined, { agent: 'gateway:fake' });
    const ready = (id: string) => until(async () => {
      const run = extraction.status(id);
      return run && run.state !== 'converting' && !extraction.busy() ? run : undefined;
    });
    const input = { ref: 'consent.txt', bytes };
    const initial = await ready(extraction.start(input, target.id, false, options).id);
    assert.equal(initial.state, 'converted');
    assert.deepEqual(requests, []);
    assert.equal(extraction.conversionMarkdown(initial.id).manifest?.issues[0].code, 'agent-skipped');
    const allowed = await ready(extraction.reconvert(initial.id, undefined, { ...options, conversionConsent: true }).id);
    assert.equal(allowed.state, 'converted');
    assert.deepEqual(requests, ['gateway']);
    extraction.decideTrial(allowed.id, 'adopt');
    const denied = await ready(extraction.reconvert(initial.id, undefined, options).id);
    assert.equal(denied.state, 'converted');
    assert.deepEqual(requests, ['gateway']);
    assert.equal(extraction.conversionMarkdown(denied.id).manifest?.issues[0].code, 'agent-skipped');
    for (const origin of ['telegram', 'schedule'] as const) {
      const run = await ready(extraction.start(input, target.id, false, { ...options, scheduled: { id: origin, provenance: { origin } } }).id);
      assert.equal(run.state, 'converted');
      assert.deepEqual(run.conversionIssues, []);
    }
    assert.deepEqual(requests, ['gateway', 'gateway', 'gateway']);
  } finally { await extraction.close(); store.close(); }
});

test('the Gateway converts a larger synthetic PDF from projected pages and accepts fenced Markdown JSON', async t => {
  const root = scratch(t);
  const store = new KnowledgeStore(join(root, 'knowledge.sqlite'));
  const source = pdf([stream('First measurement is 13 mm.') + '\n%' + ' '.repeat(70_000), stream('Second measurement is 20 mm.')]);
  const knowledge = { reviewStore: store, benchmarks: new Map([['fake', {}]]), propose: async (_prompt: string,
    input: { source: unknown; sections: { locator: string; text: string }[]; assets: unknown[] }, _signal: AbortSignal,
    alias: string, _check: unknown, _tokens: number, timeout: number) => {
    assert.equal(alias, 'fake');
    assert.ok(timeout >= 120_000);
    assert.deepEqual(input.source, { name: 'multipage.pdf', format: 'pdf', encoding: 'projection' });
    assert.deepEqual(input.sections.map(({ locator }) => locator), ['page:1', 'page:2']);
    assert.deepEqual(input.assets, []);
    const sections = input.sections.map(section => ({ ...section, text: '## Measured\n\n' + section.text }));
    return { content: ' \x60\x60\x60json\n' + JSON.stringify({ sections }) + '\n\x60\x60\x60 ' };
  } } as unknown as NonNullable<Runtime['knowledge']>;
  const extraction = new DocumentExtraction(join(root, 'bi-documents.sqlite'), knowledge, () => new Set());
  try {
    const target = extraction.choices()[0];
    const result = extraction.start({ ref: 'multipage.pdf', bytes: source }, target.id, true,
      { worker: documentWorker, signal: new AbortController().signal, bundles: true, mode: 'step', choices: { agent: 'gateway:fake' } });
    await until(async () => !extraction.busy() || undefined);
    assert.equal(extraction.status(result.id)?.state, 'converted');
    assert.match(extraction.conversionMarkdown(result.id).markdown, /## Measured\n\nFirst measurement/);
    assert.match(extraction.conversionMarkdown(result.id).markdown, /## Measured\n\nSecond measurement/);
  } finally { await extraction.close(); store.close(); }
});
