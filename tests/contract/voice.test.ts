import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { resolve, join } from 'node:path';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { maxVoiceBytes } from '../../apps/adapter/src/http/voice.ts';
import { discoverGatewayModels, type GatewayModelCatalog } from '../../apps/adapter/src/opencode/gateway.ts';
import { gatewayVoice } from '../../apps/adapter/src/opencode/gateway-voice.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { sampleRecording, startVoiceGateway, voiceAlias, voiceText } from '../fixtures/voice-gateway.ts';

test('voice routes authorize requests and forward bounded audio with metadata-only audit', async (t) => {
  const data = resolve(process.env.OEP_DATA_DIR ?? '.phase0/tmp');
  mkdirSync(data, { recursive: true });
  const root = mkdtempSync(join(data, 'voice-contract-'));
  const gateway = await startVoiceGateway();
  let server: Awaited<ReturnType<typeof startAdapter>> | undefined;
  t.after(async () => {
    await server?.close();
    await gateway.close();
    rmSync(root, { recursive: true, force: true });
  });
  const key = randomUUID();
  const connection = { url: gateway.url + '/v1/', key };
  let catalog: GatewayModelCatalog | undefined;
  const runtime = {
    root, alias: 'synthetic-chat', aliases: ['synthetic-chat'], credentialsConfigured: true,
    endpoint: { request: async () => new Response(null, { status: 503 }) }, redact: (text: string) => text.replaceAll(key, '[redacted]'),
    voice: gatewayVoice(connection, () => catalog),
    client: { session: { create: async (input: object) => ({ ...input, id: randomUUID() }) } },
  } as unknown as Runtime;
  server = await startAdapter(root, runtime, () => {});
  const pair = new URL(server.pairURL());
  const origin = pair.origin;
  const pairing = await fetch(origin + '/api/pair', { method: 'POST', headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ ticket: new URLSearchParams(pair.hash.slice(1)).get('pair') }) });
  const { csrf } = await pairing.json();
  const headers = { origin, cookie: pairing.headers.get('set-cookie')!.split(';')[0], 'x-oep-csrf': csrf };
  const post = (path: string, input: object) => fetch(origin + path, {
    method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(input),
  });
  const audio = sampleRecording();
  const transcribe = (overrides: Record<string, string> = {}, bytes = audio) => fetch(origin + '/api/voice/transcribe', {
    method: 'POST', body: new Uint8Array(bytes), headers: { ...headers, 'content-type': 'audio/webm;codecs=opus',
      'x-oep-voice-duration-ms': '250', 'x-oep-voice-model': voiceAlias, ...overrides },
  });
  const failure = async (response: Response, status: number, code: string) => {
    assert.equal(response.status, status);
    const body = await response.text();
    assert.equal(JSON.parse(body).errorDetail.code, code);
    for (const marker of [key, gateway.url]) assert.ok(!body.includes(marker));
  };

  await failure(await transcribe({ cookie: '' }), 401, 'launch-required');
  await failure(await transcribe({ 'x-oep-csrf': '' }), 403, 'pairing-expired');
  await failure(await transcribe({ origin: 'https://example.invalid' }), 403, 'unexpected-origin');
  assert.equal(gateway.calls.length, 0);
  assert.equal((await (await post('/api/voice/status', { startup: true })).json()).available, false);
  assert.deepEqual(gateway.paths, [], 'launch without a configured model makes no Gateway requests');
  assert.deepEqual(await (await post('/api/voice/status', {})).json(), { models: [voiceAlias], model: voiceAlias, available: true });
  assert.deepEqual(gateway.calls[0], { model: voiceAlias, language: 'zh', format: 'json', filename: 'test.wav', mime: 'audio/wav',
    size: 32044, authorization: `Bearer ${key}` });
  gateway.metadata(false);
  assert.deepEqual(await (await post('/api/voice/status', {})).json(), { models: [], model: 'speech-to-text', available: true });
  assert.deepEqual(await (await post('/api/voice/settings', { source: 'gateway', model: voiceAlias, language: 'auto' })).json(),
    { source: 'gateway', model: voiceAlias, language: 'auto' });
  assert.deepEqual(await (await post('/api/voice/settings', { enabled: false })).json(),
    { source: 'gateway', model: voiceAlias, language: 'auto', enabled: false });
  await failure(await post('/api/voice/settings', { model: key }), 404, 'voice-no-model');
  assert.deepEqual(await (await fetch(origin + '/api/voice/settings', { headers })).json(),
    { source: 'gateway', model: voiceAlias, language: 'auto', enabled: false });

  const created = await post('/api/sessions', { agent: 'inspector' });
  assert.equal(created.status, 201);
  const session = await created.json();
  const policy = () => fetch(origin + '/api/sessions/' + session.id + '/voice-policy', { headers }).then(response => response.json());
  assert.deepEqual(await policy(), { browserSpeech: true });
  const store = new WebStore(join(root, 'web.sqlite'));
  try { store.markWebSessionConfidential(session.id); } finally { store.close(); }
  // A confidential mark from an earlier release no longer turns browser speech off (labels are informational).
  assert.deepEqual(await policy(), { browserSpeech: true });
  assert.deepEqual(await (await transcribe()).json(), { text: voiceText.zh });
  assert.deepEqual(await (await transcribe({ 'x-oep-voice-language': 'en' })).json(), { text: voiceText.en });
  assert.deepEqual(await (await transcribe({ 'x-oep-voice-language': 'auto' })).json(), { text: voiceText.auto });
  assert.deepEqual(gateway.calls.slice(2).map(call => [call.model, call.language, call.format, call.filename, call.mime, call.size]),
    ['zh', 'en', null].map(language => [voiceAlias, language, 'json', 'dictation.webm', 'audio/webm', audio.length]));

  const accepted = gateway.calls.length;
  await failure(await transcribe({ 'x-oep-voice-duration-ms': '120001' }), 413, 'voice-too-long');
  await failure(await transcribe({}, sampleRecording(120_000)), 413, 'voice-too-long');
  const tooLarge = await new Promise<Response>((resolve, reject) => {
    const requestBody = request(origin + '/api/voice/transcribe', { method: 'POST',
      headers: { ...headers, 'content-type': 'audio/webm', 'x-oep-voice-duration-ms': '250', 'content-length': maxVoiceBytes + 1 },
    }, async response => {
      try {
        const chunks: Buffer[] = [];
        for await (const chunk of response) chunks.push(chunk);
        resolve(new Response(Buffer.concat(chunks), { status: response.statusCode }));
      } catch (error) { reject(error); }
    });
    requestBody.once('error', reject);
    requestBody.end();
  });
  await failure(tooLarge, 413, 'voice-too-long');
  await failure(await transcribe({}, Buffer.from('bad audio')), 400, 'voice-invalid');
  await failure(await transcribe({ 'content-type': 'text/plain' }), 415, 'voice-invalid');
  await failure(await transcribe({ 'x-oep-voice-model': key }), 404, 'voice-no-model');
  assert.equal(gateway.calls.length, accepted);

  for (const [model, status, code] of [
    ['synthetic-unlisted', 404, 'voice-no-model'], ['synthetic-busy', 502, 'voice-unreachable'],
    ['synthetic-slow', 504, 'voice-timeout'], ['synthetic-redirect', 502, 'voice-unreachable'], ['synthetic-echo', 502, 'voice-failed'],
  ] as const) await failure(await transcribe({ 'x-oep-voice-model': model }), status, code);
  assert.equal(gateway.redirects(), 0);
  gateway.metadata(true);
  catalog = await discoverGatewayModels(connection);
  assert.deepEqual(catalog?.transcriptionModels, [voiceAlias]);
  const beforeStartup = gateway.paths.length;
  assert.deepEqual(await (await post('/api/voice/status', { startup: true })).json(),
    { models: [voiceAlias], model: voiceAlias, available: true });
  assert.deepEqual(gateway.paths.slice(beforeStartup), ['/v1/audio/transcriptions'], 'launch reuses catalog discovery');
  const audit = readFileSync(join(root, 'voice.jsonl'), 'utf8');
  const rows = audit.trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(rows.slice(0, 3), Array.from({ length: 3 }, () => ({ durationMs: 250, model: voiceAlias, outcome: 'ok' })));
  for (const row of rows) assert.deepEqual(Object.keys(row).sort(), ['durationMs', 'model', 'outcome']);
  for (const marker of [key, gateway.url, ...Object.values(voiceText), audio.toString('base64')]) assert.ok(!audit.includes(marker));
  assert.ok(readdirSync(root, { recursive: true }).every(name => !/\.(?:webm|wav)$/.test(name.toString())));
});

test('Chinese transcripts get full-width punctuation while English stays ASCII', async () => {
  const { chinesePunctuation } = await import('../../apps/adapter/src/opencode/gateway-voice.ts');
  assert.equal(chinesePunctuation('今天天氣很好,我們下午開會!'), '今天天氣很好，我們下午開會！');
  assert.equal(chinesePunctuation('你好. 明天見?'), '你好。明天見？');
  assert.equal(chinesePunctuation('The weather is nice today. See you at 3:30, OK?'), 'The weather is nice today. See you at 3:30, OK?');
  assert.equal(chinesePunctuation('版本 1.0.16 已發布'), '版本 1.0.16 已發布');
});
