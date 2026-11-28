import { appendFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { defaultVoiceModel, GatewayVoiceError, gatewayVoice, voiceModelName } from '../opencode/gateway-voice.ts';
import type { VoiceSettings } from '../runs/web-store.ts';
import { header } from './auth.ts';
import { HttpError } from './errors.ts';
import { webmDurationMs } from './voice-webm.ts';

export const maxVoiceBytes = 4 * 1024 * 1024;
const maxDurationMs = 120_000;
type VoiceGateway = ReturnType<typeof gatewayVoice>;

const errors = {
  'no-model': new HttpError(404, 'voice-no-model'),
  unreachable: new HttpError(502, 'voice-unreachable'),
  timeout: new HttpError(504, 'voice-timeout'),
  'too-long': new HttpError(413, 'voice-too-long'),
  failed: new HttpError(502, 'voice-failed'),
};

export function voiceSettingsInput(input: Record<string, unknown>, redact: (value: string) => string): VoiceSettings {
  const { source, model, language, enabled, ...extra } = input;
  if (Object.keys(extra).length || source !== undefined && source !== 'gateway' && source !== 'browser' ||
      language !== undefined && language !== 'locale' && language !== 'auto' || enabled !== undefined && typeof enabled !== 'boolean') {
    throw new HttpError(400, 'invalid-json');
  }
  if (model !== undefined && (!voiceModelName(model) || redact(model) !== model)) throw errors['no-model'];
  return { ...(source !== undefined && { source }), ...(model !== undefined && { model }), ...(language !== undefined && { language }),
    ...(enabled !== undefined && { enabled }) };
}

function silence() {
  const sampleRate = 16_000;
  const bytes = Buffer.alloc(44 + sampleRate * 2);
  bytes.write('RIFF', 0);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20); // PCM
  bytes.writeUInt16LE(1, 22); // Mono
  bytes.writeUInt32LE(sampleRate, 24);
  bytes.writeUInt32LE(sampleRate * 2, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(bytes.length - 44, 40);
  return new Blob([bytes], { type: 'audio/wav' });
}

export async function voiceStatus(gateway: VoiceGateway | undefined, input: Record<string, unknown>, client: AbortSignal) {
  const { model: requested, startup, ...extra } = input;
  if (Object.keys(extra).length || startup !== undefined && typeof startup !== 'boolean') throw new HttpError(400, 'invalid-json');
  if (requested !== undefined && !voiceModelName(requested)) throw errors['no-model'];
  const signal = AbortSignal.any([client, AbortSignal.timeout(10_000)]);
  const catalog = startup ? gateway?.catalog() : undefined;
  const models = (startup ? catalog?.transcriptionModels : await gateway?.models(signal)) ?? [];
  const model = requested ?? (models.includes(defaultVoiceModel) ? defaultVoiceModel : models[0] ?? defaultVoiceModel);
  try {
    if (!gateway || startup && !requested && !models.length && !catalog?.ids.includes(defaultVoiceModel)) {
      throw new GatewayVoiceError('no-model');
    }
    await gateway.transcribe(silence(), 'test.wav', model, 'zh', signal, 6_000);
    return { models, model, available: true };
  } catch (error) {
    const outcome = error instanceof GatewayVoiceError ? error.outcome : 'failed';
    return { models, model: gateway?.safeModel(model) ? model : defaultVoiceModel, available: false, issue: errors[outcome].detail };
  }
}

function audioBody(request: IncomingMessage, length: number, signal: AbortSignal) {
  return new Promise<Buffer<ArrayBuffer>>((resolve, reject) => {
    const chunks: Buffer<ArrayBuffer>[] = [];
    let size = 0;
    const finish = (error?: HttpError) => {
      request.off('data', data).off('end', end).off('error', invalid).off('close', invalid);
      signal.removeEventListener('abort', expired);
      if (error) reject(error);
      else resolve(Buffer.concat(chunks, size));
    };
    const data = (chunk: Buffer) => {
      size += chunk.length;
      if (size > length) finish(errors['too-long']);
      else chunks.push(Buffer.from(chunk));
    };
    const invalid = () => finish(new HttpError(400, 'voice-invalid'));
    const end = () => { if (size === length) finish(); else invalid(); };
    const expired = () => finish(new HttpError(408, 'voice-timeout'));
    if (signal.aborted) expired();
    else {
      request.on('data', data).once('end', end).once('error', invalid).once('close', invalid);
      signal.addEventListener('abort', expired, { once: true });
    }
  });
}

export async function transcribeVoice(gateway: VoiceGateway | undefined, request: IncomingMessage, client: AbortSignal, audit: string) {
  let model: string | null = null;
  let durationMs: number | null = null;
  let outcome = 'failed';
  try {
    const requested = header(request, 'x-oep-voice-model') || defaultVoiceModel;
    if (!gateway?.safeModel(requested)) throw errors['no-model'];
    model = requested;
    const duration = header(request, 'x-oep-voice-duration-ms');
    const length = header(request, 'content-length');
    const language = header(request, 'x-oep-voice-language') || 'zh';
    if (!/^\d{1,9}$/.test(duration) || Number(duration) === 0 || !/^\d{1,12}$/.test(length) || Number(length) === 0 ||
        header(request, 'transfer-encoding') || !['zh', 'en', 'auto'].includes(language)) throw new HttpError(400, 'voice-invalid');
    durationMs = Number(duration);
    if (durationMs > maxDurationMs || Number(length) > maxVoiceBytes) throw errors['too-long'];
    if (!/^audio\/webm(?:\s*;\s*codecs=\s*"?opus"?)?$/i.test(header(request, 'content-type')) ||
        header(request, 'content-encoding')) throw new HttpError(415, 'voice-invalid');
    const audio = await audioBody(request, Number(length), AbortSignal.any([client, AbortSignal.timeout(10_000)]));
    try { durationMs = Math.max(durationMs, webmDurationMs(audio)); }
    catch { throw new HttpError(400, 'voice-invalid'); }
    if (durationMs > maxDurationMs) throw errors['too-long'];
    const text = await gateway.transcribe(new Blob([audio], { type: 'audio/webm' }), 'dictation.webm', model,
      language as 'zh' | 'en' | 'auto', client);
    outcome = text ? 'ok' : 'empty';
    return { text };
  } catch (error) {
    const mapped = error instanceof GatewayVoiceError ? errors[error.outcome] : error;
    if (mapped instanceof HttpError) outcome = mapped.detail.code;
    if (client.aborted) outcome = 'cancelled';
    throw mapped;
  } finally {
    appendFileSync(audit, JSON.stringify({ durationMs, model, outcome }) + '\n');
  }
}
