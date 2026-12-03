import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ModelSeat } from '../../apps/adapter/src/opencode/model-seat.ts';
import { ocrVision } from '../../apps/adapter/src/opencode/ocr-vision.ts';
import { knowledgeCompletion } from '../../apps/adapter/src/opencode/knowledge-model.ts';
import { prepareVisionPhoto, visionPhotoBudgetMs } from '../../apps/adapter/src/opencode/vision-photo.ts';
import { syntheticPng } from '../fixtures/office-preview.ts';

const relay = { baseURL: 'http://example.invalid/v1', key: 'synthetic-vision-key' };
const alias = 'gpt-5-synthetic';
const vision = () => ocrVision(relay, new ModelSeat(), [alias], () => alias);
const reply = () => Response.json({ choices: [{ message: { content: 'synthetic transcript' } }] });

test('workflow vision makes a smaller JPEG for a 1400px photo and leaves a small photo intact', { skip: process.platform !== 'win32' }, async t => {
  const large = syntheticPng(1050, 1400);
  const small = syntheticPng(280, 350);
  const original = Buffer.from(large);
  const warn = t.mock.method(console, 'warn', () => {});
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  const deadlines = t.mock.method(AbortSignal, 'timeout', (ms: number) => timeout(ms));
  const fetch = t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const [, first, second] = JSON.parse(String(init.body)).messages[1].content;
    assert.match(first.image_url.url, /^data:image\/jpeg;base64,/);
    const jpeg = Buffer.from(first.image_url.url.split(',')[1], 'base64');
    const sof = jpeg.indexOf(Buffer.from([0xff, 0xc0]));
    assert.ok(sof > 0);
    assert.equal(jpeg.readUInt16BE(sof + 5), 1280);
    assert.equal(jpeg.readUInt16BE(sof + 7), 960);
    assert.equal(second.image_url.url, 'data:image/png;base64,' + small.toString('base64'));
    return reply();
  });
  const result = await vision().complete('Read the photos', null, [large, small].map(bytes => ({ bytes, mime: 'image/png' })),
    new AbortController().signal, alias, false, () => {});
  assert.equal(result, 'synthetic transcript');
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(warn.mock.callCount(), 0);
  const budget = deadlines.mock.calls[0].arguments[0];
  assert.ok(budget < 75_000 && budget >= 75_000 - visionPhotoBudgetMs);
  assert.deepEqual(large, original);
});

test('vision photo fallback logs only its reason and keeps the original image', async t => {
  const warn = t.mock.method(console, 'warn', () => {});
  const signal = new AbortController().signal;
  assert.ok(visionPhotoBudgetMs >= 20_000 && visionPhotoBudgetMs <= 30_000);
  const unsupported = { bytes: Buffer.from('synthetic photo bytes'), mime: 'image/webp' };
  assert.equal(await prepareVisionPhoto(unsupported, signal, visionPhotoBudgetMs), unsupported);
  assert.deepEqual(warn.mock.calls.at(-1)?.arguments, ['vision-photo-fallback unsupported']);
  if (process.platform === 'win32') {
    const corrupt = { ...unsupported, mime: 'image/png' };
    assert.equal(await prepareVisionPhoto(corrupt, signal, visionPhotoBudgetMs), corrupt);
    assert.deepEqual(warn.mock.calls.at(-1)?.arguments, ['vision-photo-fallback error']);
    assert.equal(await prepareVisionPhoto(corrupt, signal, 1), corrupt);
    assert.deepEqual(warn.mock.calls.at(-1)?.arguments, ['vision-photo-fallback timeout']);
    const oversize = { bytes: syntheticPng(8001, 8000), mime: 'image/png' };
    assert.equal(await prepareVisionPhoto(oversize, signal, visionPhotoBudgetMs), oversize);
    assert.deepEqual(warn.mock.calls.at(-1)?.arguments, ['vision-photo-fallback oversize']);
  }
});

test('workflow vision gives the model 75 seconds and still honors its parent deadline', async t => {
  const timeout = t.mock.method(AbortSignal, 'timeout', (ms: number) => {
    const controller = new AbortController();
    // The synthetic model needs more than the old 37-second request budget.
    if (ms <= 37_000) controller.abort(new DOMException('Expired', 'TimeoutError'));
    return controller.signal;
  });
  const controller = new AbortController();
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    init.signal!.throwIfAborted();
    return reply();
  });
  const model = vision();
  const read = () => model.complete('Read the photo', null, [], controller.signal, alias, false, () => {});
  assert.equal(await read(), 'synthetic transcript');
  assert.deepEqual(await knowledgeCompletion(relay, alias, 'Text only', null, controller.signal), { failure: 'unavailable', retryable: true });
  assert.deepEqual(timeout.mock.calls.map(call => call.arguments), [[75_000], [37_000]]);
  controller.abort(new Error('Workflow ended'));
  await assert.rejects(read(), /Workflow ended/);
});
