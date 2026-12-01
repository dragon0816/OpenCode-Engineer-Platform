import { boundedUpstreamText, redactFields, upstreamJson } from '../../../../scripts/phase0/probe-redaction.ts';
import { gatewayAuthHeaders, gatewayDiscoveryJson, gatewayEndpoint, maxDiscoveredModels, type GatewayConnection, type GatewayModelCatalog } from './gateway.ts';

export const defaultVoiceModel = 'speech-to-text';
export type VoiceLanguage = 'zh' | 'en' | 'auto';
export const voiceModelName = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-z\d_][a-z\d_.:/@+~-]{0,159}$/i.test(value) && !value.includes('://');

const cjk = '\u3400-\u9fff\uf900-\ufaff';
const fullWidth: Record<string, string> = { ',': '，', '.': '。', '!': '！', '?': '？', ':': '：', ';': '；' };
// Whisper often emits ASCII punctuation in Chinese text. Convert it when it follows a CJK character.
export function chinesePunctuation(text: string) {
  return text.replace(new RegExp(`([${cjk}])\\s*([,.!?:;])(?=\\s|[${cjk}]|$)`, 'gu'), (_, char: string, mark: string) => char + fullWidth[mark])
    .replace(new RegExp(`([，。！？：；])\\s+(?=[${cjk}])`, 'gu'), '$1');
}

type VoiceFailure = 'no-model' | 'unreachable' | 'timeout' | 'too-long' | 'failed';
export class GatewayVoiceError extends Error {
  readonly outcome: VoiceFailure;
  constructor(outcome: VoiceFailure) {
    super(outcome);
    this.outcome = outcome;
  }
}

export function gatewayVoice(options: GatewayConnection, catalog = (): GatewayModelCatalog | undefined => undefined) {
  const { target, markers } = gatewayEndpoint(options, 'audio/transcriptions');
  const redact = redactFields(markers);
  const safeModel = (id: unknown): id is string => voiceModelName(id) && redact(id) === id;
  return {
    safeModel,
    catalog,
    async models(parent: AbortSignal) {
      const signal = AbortSignal.any([parent, AbortSignal.timeout(4_000)]);
      for (const [endpoint, versioned] of [['models', true], ['model/info', true], ['model/info', false]] as const) {
        if (signal.aborted) break;
        try {
          const { target } = gatewayEndpoint(options, endpoint, versioned);
          const value = await gatewayDiscoveryJson(target, options, signal) as { data?: unknown } | undefined;
          if (!Array.isArray(value?.data)) continue;
          const ids = new Set<string>();
          for (const row of value.data) {
            const id = versioned && endpoint === 'models' ? row?.id : row?.model_name;
            const mode = row?.model_info?.mode ?? row?.mode;
            if (mode === 'audio_transcription' && safeModel(id)) ids.add(id);
            if (ids.size === maxDiscoveredModels) break;
          }
          if (ids.size) return [...ids];
        } catch { /* Mode metadata is optional. Never expose upstream bodies. */ }
      }
      return [];
    },
    async transcribe(file: Blob, filename: string, model: string, language: VoiceLanguage, parent: AbortSignal, timeoutMs = 45_000) {
      if (!safeModel(model)) throw new GatewayVoiceError('no-model');
      const form = new FormData();
      form.set('file', file, filename);
      form.set('model', model);
      if (language !== 'auto') form.set('language', language);
      form.set('response_format', 'json');
      const timeout = AbortSignal.timeout(timeoutMs);
      const signal = AbortSignal.any([parent, timeout]);
      let response: Response | undefined;
      try {
        response = await (options.fetch ?? fetch)(target, { method: 'POST', body: form, redirect: 'manual', signal,
          headers: gatewayAuthHeaders(options) });
        if (!response.ok) {
          await response.body?.cancel();
          const { status } = response;
          if ([400, 403, 404, 422].includes(status)) throw new GatewayVoiceError('no-model');
          if (status === 413) throw new GatewayVoiceError('too-long');
          if ([408, 504].includes(status)) throw new GatewayVoiceError('timeout');
          throw new GatewayVoiceError('unreachable');
        }
        const value = upstreamJson(await boundedUpstreamText(response)) as { text?: unknown } | null;
        signal.throwIfAborted();
        if (typeof value?.text !== 'string' || redact(value.text) !== value.text) throw new GatewayVoiceError('failed');
        return chinesePunctuation(value.text.trim());
      } catch (error) {
        if (error instanceof GatewayVoiceError) throw error;
        throw new GatewayVoiceError(timeout.aborted ? 'timeout' : response?.ok ? 'failed' : 'unreachable');
      }
    },
  };
}
