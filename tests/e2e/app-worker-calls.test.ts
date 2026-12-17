// documents.ocr and models.generate from the normal jobs of a non-legacy Application (design KNOWLEDGE_PIPELINE_APP
// §6.2, owner C2 and Q1), through the real sandboxed worker and the paired page routes.
import assert from 'node:assert/strict';
import { readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { GenerateError } from '../../apps/adapter/src/opencode/app-models.ts';
import { verifyPackage } from '../../apps/adapter/src/plugins/package.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { KnowledgeStore } from '../../packages/knowledge/src/store.ts';
import { samplePlugin } from '../fixtures/plugins/package.ts';
import { dataDirectory } from './test-data.ts';

const workerSource = readFileSync('tests/fixtures/plugins/app-calls/worker.py');
type Outcome = { ok?: Record<string, unknown> & { status?: string; warning?: string }; error?: string };
type Result = Record<string, Outcome> & { frameBytes?: number };

test('a non-legacy Application job reads images with documents.ocr and calls models.generate', { timeout: 240_000,
  skip: process.platform !== 'win32' }, async () => {
  const root = dataDirectory();
  const web = join(root, 'web');
  mkdirSync(web);
  const knowledge = new KnowledgeStore(join(root, 'knowledge.sqlite'));
  const vision = { selected: [] as (string | undefined)[], images: 0 };
  const ocrVision = {
    select: (preferred?: string) => { vision.selected.push(preferred); return 'synthetic-vision'; },
    probeSupport: async () => 'supported',
    recognize: async (_alias: string, image: Buffer) => { vision.images++; return { text: `Synthetic model reading of ${image.length} bytes` }; },
  };
  const generated: { system: string; user: string }[] = [];
  const runtime = { root, version: '2.3.2', alias: 'synthetic-plugin', aliases: ['synthetic-plugin'], builtInAliases: ['synthetic-plugin'],
    aliasHealth: () => [], redact: (value: string) => value,
    knowledge: { reviewStore: knowledge, propose: async () => ({ content: 'legacy' }), ocrVision },
    appModels: { generate: async (system: string, user: string) => {
      generated.push({ system, user });
      if (user === 'too long') throw new GenerateError('context-too-long');
      return { content: 'Generated card', finish: 'length' };
    } },
    endpoint: { request: async () => new Response(null, { status: 503 }) } } as unknown as Runtime;
  const app = await startAdapter(web, runtime, () => {}, false, undefined, undefined, undefined, undefined, undefined,
    { dataRoot: root, version: '0.8.0' });
  try {
    const launch = new URL(app.pairURL());
    const origin = launch.origin;
    const paired = await fetch(origin + '/api/pair', { method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ ticket: launch.hash.slice(6) }) });
    const cookie = paired.headers.get('set-cookie')!.split(';')[0];
    const { csrf } = await paired.json();
    const request = (path: string, options: { data?: unknown; bytes?: Uint8Array; headers?: Record<string, string> } = {}) => {
      const post = options.data !== undefined || options.bytes !== undefined;
      return fetch(origin + path, { method: post ? 'POST' : 'GET',
        headers: { Cookie: cookie, Origin: origin, 'X-OEP-CSRF': csrf,
          ...(post ? { 'Content-Type': options.bytes ? 'application/octet-stream' : 'application/json' } : {}), ...options.headers },
        body: options.bytes ? Buffer.from(options.bytes) : post ? JSON.stringify(options.data) : undefined });
    };
    const json = async (response: Response, want = 200) => {
      const value = await response.json();
      assert.equal(response.status, want, JSON.stringify(value));
      return value;
    };
    async function installed(namespace: string, permissions: Record<string, unknown>) {
      const archive = samplePlugin({ runtime: true, timeoutMs: 120_000, namespace, workerSource,
        permissions: permissions as never });
      const { token } = await json(await request('/api/plugins/preview', { bytes: archive }));
      await json(await request('/api/plugins/install', { data: { token, consent: true } }));
      const page = await json(await request(`/api/plugins/${namespace}/pages/${namespace}.page/${verifyPackage(archive).digest}`));
      const call = (method: string, params: unknown, want = 200) => request(`/api/plugins/${namespace}/runtime`,
        { data: { method, params }, headers: { 'X-OEP-Plugin': page.token } }).then(response => json(response, want));
      const run = async (input: Record<string, unknown>, extra: Record<string, unknown> = {}): Promise<Result> => {
        const job = await call('jobs.start', { worker: namespace + '.worker', input, ...extra });
        const response = await request(`/api/plugins/${namespace}/runtime/events/${job.id}`, { headers: { 'X-OEP-Plugin': page.token } });
        const frames = (await response.text()).split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)));
        const last = frames.at(-1);
        assert.equal(last.state, 'succeeded', JSON.stringify(last));
        return last.result;
      };
      return { call, run };
    }

    const gateway = await installed('example.ocrgateway', {});
    // A page cannot call the worker-only methods.
    for (const method of ['documents.ocr', 'bi.ocr', 'models.generate']) {
      await gateway.call(method, { page: 1, mime: 'image/png', base64: '', system: 's', user: 'u' }, 403);
    }
    // Options are parsed by the existing parseOcr.
    await gateway.call('jobs.start', { worker: 'example.ocrgateway.worker', input: {}, ocr: { language: 'fr-FR', mode: 'auto' } }, 400);

    const read = await gateway.run({ mode: 'ocr' }, { ocr: { language: 'en-US', mode: 'model' } });
    // An image frame larger than the 256 KiB worker frame passes: the job gets the existing OCR frame size.
    assert.ok(Number(read.frameBytes) > 256 * 1024, String(read.frameBytes));
    assert.equal(read.first.ok?.status, 'model', JSON.stringify(read.first));
    assert.deepEqual(read.first.ok?.ocr, { provenance: 'OCR', engine: 'synthetic-vision' });
    assert.equal(vision.images, 1);
    // bi.ocr stays the frozen apps' alias only.
    assert.deepEqual(read.alias, { error: 'runtime-forbidden' });
    // Today's bounds, unchanged: pages count up, at most 120, PNG or JPEG only.
    for (const name of ['repeat', 'tooFar', 'wrongType']) assert.deepEqual(read[name], { error: 'operation-failed' }, name);

    const generate = await gateway.run({ mode: 'generate', user: 'Synthetic raw text' });
    assert.deepEqual(generate.answer, { ok: { content: 'Generated card', finish: 'length' } });
    assert.deepEqual(generate.tooLong, { error: 'context-too-long' });
    assert.deepEqual(generated.map(({ user }) => user), ['Synthetic raw text', 'too long']);

    // Without modelBroker: Windows OCR only, never the image model, and no models.generate.
    const local = await installed('example.ocrlocal', { modelBroker: 'none' });
    const before = vision.images;
    const localRead = await local.run({ mode: 'ocr' });
    assert.notEqual(localRead.first.ok?.status, 'model', JSON.stringify(localRead.first));
    assert.equal(vision.images, before);
    assert.ok(['vision-no-model', 'local-unavailable', 'local-low-text'].includes(String(localRead.first.ok?.warning)) ||
      localRead.first.ok?.status === 'local', JSON.stringify(localRead.first));
    assert.deepEqual((await local.run({ mode: 'generate' })).answer, { error: 'runtime-forbidden' });
  } finally {
    await app.close();
    knowledge.close();
  }
});

