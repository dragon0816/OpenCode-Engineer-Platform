// oep/ocr@1.0.0 on synthetic images: the Windows OCR path, a fake Gateway image model, and PDFs (B1-B).
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { ocrLanguages } from '../../apps/adapter/src/bi/windows-ocr.ts';
import { startGateway } from '../../apps/adapter/src/opencode/gateway.ts';
import { ModelSeat } from '../../apps/adapter/src/opencode/model-seat.ts';
import { ocrVision } from '../../apps/adapter/src/opencode/ocr-vision.ts';
import { ocrOptions, recognizeDocument } from '../../apps/adapter/src/runs/document-recognition.ts';
import { extractFields, parseFieldDefinitions } from '../../apps/adapter/src/runs/extract-fields.ts';
import { questionnaireWorkflow } from '../../apps/adapter/src/runs/sample-workflows.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { questionnaireImages } from '../fixtures/ocr/questionnaire.ts';
import { dataDirectory } from './test-data.ts';

const alias = 'gpt-5.4-synthetic';
const textAlias = 'text-synthetic';
const signal = () => AbortSignal.timeout(60_000);
const reply = (content: string) => Response.json({ choices: [{ finish_reason: 'stop', message: { content } }] });
const sampleFields = parseFieldDefinitions((questionnaireWorkflow.steps[1].inputs as { fields: { value: unknown } }).fields.value);
type Wire = { messages: { content: string | ({ type: string; image_url?: { url: string; detail: string } })[] }[] };

test('Windows OCR reads a synthetic questionnaire image and scanned PDF into lines with positions', { timeout: 90_000 }, async t => {
  if (!(await ocrLanguages(signal())).includes('en-US')) return t.skip('Windows.Media.Ocr en-US recognition language is unavailable');
  const files = questionnaireImages(dataDirectory());
  const noVision = { select: () => assert.fail('Local OCR never selects a model'), probeSupport: async () => assert.fail('no probe'),
    recognize: async () => assert.fail('no image upload') } as unknown as NonNullable<Runtime['knowledge']>['ocrVision'];
  const knowledge = { ocrVision: noVision } as Runtime['knowledge'];
  for (const [name, file, kind] of [['PNG', files.png, 'image'], ['scanned PDF', files.scanned, 'pdf']] as const) {
    // `engine: "local"` keeps OCR on the computer; since 2026-11-30 "auto" may use the image model for any assistant.
    const result = await recognizeDocument(readFileSync(file), ocrOptions('en-US', 'local'), knowledge, alias, signal());
    assert.equal(result.kind, kind, name);
    assert.equal(result.pages.length, 1);
    const [page] = result.pages;
    assert.equal(page.status, 'local');
    assert.equal(page.engine, 'Windows.Media.Ocr (en-US)');
    const line = page.lines.find(entry => entry.text.includes('Alice Example'));
    assert.ok(line, `${name}: ${result.text}`);
    const [x, y, w, h] = line.box!;
    assert.ok(x >= 0 && y >= 0 && w > 0 && h > 0 && x + w <= page.width! && y + h <= page.height!, name);
    // Field extraction finds the labelled answers and reports the line positions.
    const extracted = await extractFields(sampleFields, result, 0.8);
    const respondent = extracted.fields.find(field => field.name === 'respondent')!;
    assert.deepEqual([respondent.value, respondent.source, respondent.page], ['Alice Example', 'label', 1]);
    assert.ok(respondent.confidence >= 0.8 && respondent.box);
    assert.ok(extracted.review.includes('email'), name);
  }
  // A PDF with a text layer keeps its text without OCR.
  const layered = await recognizeDocument(readFileSync(files.text), ocrOptions('en-US', 'local'), knowledge, alias, signal());
  assert.equal(layered.pages[0].status, 'text-layer');
  assert.match(layered.text, /Respondent: Alice Example/);
});

test('the Gateway image model reads the image only for a Gateway assistant, after its probe passed', { timeout: 90_000 }, async () => {
  const files = questionnaireImages(dataDirectory());
  const image = readFileSync(files.png);
  const counts = { probes: 0, uploads: 0 };
  const relay = await startGateway({ url: 'http://example.invalid/v1', key: randomUUID(), alias: textAlias, aliases: [textAlias, alias],
    web: true, trace: () => {}, fetch: async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as Wire;
      const parts = body.messages[1].content;
      const part = Array.isArray(parts) ? parts.find(item => item.type === 'image_url') : undefined;
      assert.ok(part?.image_url);
      if (part.image_url.detail === 'low') { counts.probes++; return reply('red green blue yellow'); }
      counts.uploads++;
      assert.equal(part.image_url.url, 'data:image/png;base64,' + image.toString('base64'));
      return reply(JSON.stringify({ text: 'Customer Survey\nRespondent: Model Example\nEmail: model@example.test' }));
    } });
  try {
    const knowledge = { ocrVision: ocrVision(relay, new ModelSeat(), [textAlias, alias], () => textAlias) } as Runtime['knowledge'];
    // `engine: "local"` keeps the image on the computer; the model engine applies to every assistant since 2026-11-30.
    const local = await recognizeDocument(image, ocrOptions('en-US', 'local'), knowledge, textAlias, signal()).catch(error => error);
    assert.deepEqual(counts, { probes: 0, uploads: 0 }, 'Local OCR never sends the image');
    if (local instanceof Error) assert.equal((local as { detail?: { code: string } }).detail?.code, 'ocr-no-text');
    const result = await recognizeDocument(image, ocrOptions('en-US', 'model', false), knowledge, textAlias, signal());
    assert.deepEqual(counts, { probes: 1, uploads: 1 });
    assert.deepEqual(result.pages.map(({ status, engine }) => ({ status, engine })), [{ status: 'model', engine: alias }]);
    // The model returns text without positions.
    assert.deepEqual(result.pages[0].lines, [{ text: 'Customer Survey', box: null }, { text: 'Respondent: Model Example', box: null },
      { text: 'Email: model@example.test', box: null }]);
    const extracted = await extractFields(sampleFields, result, 0.8);
    const values = Object.fromEntries(extracted.fields.map(field => [field.name, [field.value, field.confidence]]));
    assert.deepEqual([values.respondent, values.email], [['Model Example', 0.95], ['model@example.test', 0.95]]);
  } finally { await relay.close(); }
});

test('OCR refuses files that are not PNG, JPEG or PDF', async () => {
  for (const bytes of [Buffer.from('GIF89a synthetic'), Buffer.alloc(0), Buffer.from('<html>synthetic</html>')]) {
    await assert.rejects(recognizeDocument(bytes, ocrOptions('auto', 'local', false), undefined, undefined, signal()),
      (error: { detail?: { code: string } }) => error.detail?.code === 'ocr-input-invalid');
  }
});
