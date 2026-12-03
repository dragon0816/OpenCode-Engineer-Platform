import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ModelSeat } from '../../apps/adapter/src/opencode/model-seat.ts';
import { ocrVision } from '../../apps/adapter/src/opencode/ocr-vision.ts';
import { knowledgeCompletion } from '../../apps/adapter/src/opencode/knowledge-model.ts';
import { syntheticPng } from '../fixtures/office-preview.ts';

const relay = { baseURL: 'http://example.invalid/v1', key: 'synthetic-vision-key' };
const alias = 'gpt-5-synthetic';
const vision = () => ocrVision(relay, new ModelSeat(), [alias], () => alias);
const reply = () => Response.json({ choices: [{ message: { content: 'synthetic transcript' } }] });

test('workflow vision makes a smaller JPEG for a 1400px photo and leaves a small photo intact', { skip: process.platform !== 'win32' }, async t => {
  const large = syntheticPng(1050, 1400);
  const small = syntheticPng(280, 350);
  const original = Buffer.from(large);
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
  assert.deepEqual(large, original);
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
