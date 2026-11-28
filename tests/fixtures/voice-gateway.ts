import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export const voiceAlias = 'synthetic-dictation';
export const voiceText = { zh: '合成語音', en: 'synthetic speech', auto: 'automatic speech' };

const element = (id: string, content: Buffer) => Buffer.concat([Buffer.from(id, 'hex'), Buffer.from([0x80 + content.length]), content]);
export function sampleRecording(timestampMs = 0) {
  const track = element('ae', Buffer.concat([element('d7', Buffer.from([1])), element('86', Buffer.from('A_OPUS'))]));
  const timestamp = Buffer.alloc(4);
  timestamp.writeUInt32BE(timestampMs);
  const block = Buffer.from([0x81, 0, 0, 0x80, 0xf8, 0xff, 0xfe]);
  return Buffer.concat([element('1a45dfa3', element('4282', Buffer.from('webm'))), Buffer.from('18538067ff', 'hex'),
    element('1654ae6b', track), element('1f43b675', Buffer.concat([element('e7', timestamp), element('a3', block)]))]);
}

export function voiceGatewayFixture() {
  const calls: { model: FormDataEntryValue | null; language: FormDataEntryValue | null; format: FormDataEntryValue | null;
    filename: string; mime: string; size: number; authorization?: string }[] = [];
  let available = true;
  let metadata = true;
  const metadataRows = [{ model_name: 'synthetic-chat', model_info: { mode: 'chat' } },
    { model_name: voiceAlias, model_info: { mode: 'audio_transcription' } }];
  return {
    calls,
    available: (value: boolean) => { available = value; },
    metadata: (value: boolean) => { metadata = value; },
    async respond(request: IncomingMessage, response: ServerResponse, path: string, bytes: Buffer<ArrayBuffer>) {
      const json = (value: unknown) => response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(value));
      if (/^(?:\/v1)?\/model\/info$/.test(path)) return json({ data: metadata && available ? metadataRows : [] });
      if (!available) return response.writeHead(404).end();
      const form = await new Response(bytes, { headers: { 'content-type': request.headers['content-type'] ?? '' } }).formData();
      const file = form.get('file');
      if (!(file instanceof File)) return response.writeHead(422).end();
      const model = form.get('model');
      const language = form.get('language');
      const authorization = request.headers.authorization;
      calls.push({ model, language, format: form.get('response_format'), filename: file.name, mime: file.type, size: file.size, authorization });
      if (model === 'synthetic-busy') return response.writeHead(503).end(authorization);
      if (model === 'synthetic-slow') return response.writeHead(504).end(authorization);
      if (model === 'synthetic-redirect') return response.writeHead(302, { location: '/redirect-target' }).end();
      if (model === 'synthetic-echo') return json({ text: authorization });
      if (model !== voiceAlias && model !== 'speech-to-text') return response.writeHead(404).end(authorization);
      return json({ text: file.name === 'test.wav' ? '' : language === 'zh' ? voiceText.zh : language === 'en' ? voiceText.en : voiceText.auto });
    },
  };
}

export async function startVoiceGateway() {
  const fixture = voiceGatewayFixture();
  const paths: string[] = [];
  let redirects = 0;
  const server = createServer(async (request, response) => {
    const path = request.url ?? '';
    paths.push(path);
    if (path === '/redirect-target') { redirects++; response.writeHead(200).end(); return; }
    if (path === '/v1/models') { response.end(JSON.stringify({ object: 'list', data: [{ id: voiceAlias }] })); return; }
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      await fixture.respond(request, response, path, Buffer.concat(chunks));
    } catch { response.writeHead(400).end(); }
  });
  await new Promise<void>((done, fail) => server.once('error', fail).listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { ...fixture, url, paths, redirects: () => redirects,
    close: () => new Promise<void>(done => { server.close(() => done()); server.closeAllConnections(); }) };
}
