import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { boundedUpstreamText, upstreamJson } from '../../../../scripts/phase0/probe-redaction.ts';
import { startGateway } from './gateway.ts';
import type { ModelSeat } from './model-seat.ts';

/**
 * `models.generate` for Application workers (design KNOWLEDGE_PIPELINE_APP §6.2, owner Q1): the model's own limits.
 * No `max_tokens`, no call count, no size cap and no own timeout: the job's timeout and cancel (the `signal`) apply.
 * It imports nothing from packages/knowledge, so the legacy removal can leave it in place.
 */
export type GenerateResult = { content: string; finish: 'stop' | 'length' };
export type GenerateFailure = 'context-too-long' | 'model-unavailable';

export class GenerateError extends Error {
  readonly code: GenerateFailure;
  constructor(code: GenerateFailure) {
    super(code);
    this.code = code;
  }
}

/** One completion through an unscoped relay. Throws GenerateError with a fixed code, never upstream text. */
export async function generateCompletion(relay: { baseURL: string; key: string }, alias: string, system: string, user: string,
  signal: AbortSignal, beforeRequest?: () => void): Promise<GenerateResult> {
  signal.throwIfAborted();
  beforeRequest?.();
  let response: Response;
  try {
    response = await fetch(`${relay.baseURL}/chat/completions`, {
      method: 'POST', redirect: 'error', signal,
      headers: { authorization: `Bearer ${relay.key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: alias, stream: false, messages: [
        { role: 'system', content: system }, { role: 'user', content: user }] }),
    });
  } catch {
    signal.throwIfAborted();
    throw new GenerateError('model-unavailable');
  }
  if (!response.ok) {
    // The relay replaces upstream text with a fixed message and adds `code: 'context-too-long'` for context refusals.
    let code: unknown;
    try { code = (upstreamJson(await boundedUpstreamText(response, undefined, 64 * 1024)) as { error?: { code?: unknown } } | null)?.error?.code; }
    catch { /* An unreadable error body is an unavailable model. */ }
    throw new GenerateError(code === 'context-too-long' ? 'context-too-long' : 'model-unavailable');
  }
  let reply: { choices?: { message?: { content?: unknown }; finish_reason?: unknown }[] } | null;
  try { reply = upstreamJson(await boundedUpstreamText(response)) as typeof reply; }
  catch {
    signal.throwIfAborted();
    throw new GenerateError('model-unavailable');
  }
  const choice = reply?.choices?.[0];
  const content = choice?.message?.content;
  if (typeof content !== 'string') throw new GenerateError('model-unavailable');
  return { content, finish: choice?.finish_reason === 'length' ? 'length' : 'stop' };
}

type RelayOptions = Pick<Parameters<typeof startGateway>[0], 'url' | 'key' | 'alias' | 'fetch' | 'upstream' | 'additionalAlias' |
  'invalidModel'> & { aliases: readonly string[] };

/**
 * The Applications' own unscoped relay, started by the launcher beside the main (turn-scoped) relay, as the knowledge
 * relay is (`launcher/knowledge.ts`). It shares the model seats with conversation turns.
 */
export async function startAppModels(audit: string, options: RelayOptions, defaultAlias: () => string, modelSeat: ModelSeat) {
  const relay = await startGateway({ ...options, web: true,
    trace: (row) => appendFileSync(join(audit, 'app-models-gateway.jsonl'), JSON.stringify(row) + '\n') });
  return {
    generate: (system: string, user: string, signal: AbortSignal, beforeRequest?: () => void) =>
      modelSeat.run(() => generateCompletion(relay, defaultAlias(), system, user, signal, beforeRequest), signal),
    protectUpstream: relay.protectUpstream,
    close: relay.close,
  };
}
