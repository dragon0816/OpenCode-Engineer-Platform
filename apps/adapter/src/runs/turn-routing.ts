/**
 * Routing of a message the owner sends while a turn of the same conversation is still running (owner decision
 * 2026-12-02). A related message is merged into the running work; an unrelated one starts at once in a new conversation
 * of the same assistant. When OEP cannot tell, it forks: a separate conversation cannot corrupt the running work.
 */
export type RouteReason =
  | 'short-continuation' | 'answers-question' | 'attachments' | 'reply-to-running'
  | 'model-related' | 'model-unrelated' | 'model-uncertain' | 'check-timeout' | 'check-failed' | 'check-unavailable'
  | 'previous-unverified' | 'turn-ended-unverified' | 'owner-merge' | 'owner-queue' | 'owner-fork' | 'owner-edited' | 'owner-removed';
export type RouteVerdict = { decision: 'merge' | 'queue' | 'fork'; reason: RouteReason; note?: string; modelCall: boolean; latencyMs: number };
/** One fast model call: a system prompt and a JSON input; returns the reply text or a failure. */
export type RelatednessModel = (prompt: string, input: unknown, signal: AbortSignal) =>
  Promise<{ content?: string; failure?: string }>;

/** The relatedness check's whole budget: answer within about a second or fork. */
export const relatednessBudgetMs = 1200;
const contextChars = 600;

// Short replies that only continue the running work: 「好」, 「繼續」, "ok"…
const continuation = new RegExp('^(?:' + [
  '好', '好的', '好啊', '好喔', '好哦', '好呀', '嗯', '嗯嗯', '恩', '對', '對的', '是', '是的', '沒錯', '可以', '可', '行', '沒問題',
  '繼續', '继续', '請繼續', '继续吧', '繼續吧', '接著', '接著做', '照做', '就這樣', '就这样', '同意', '確認', '确认', '收到', '了解', '明白',
  '謝謝', '谢谢', 'ok', 'okay', 'k', 'yes', 'yep', 'yeah', 'y', 'sure', 'go', 'go on', 'go ahead', 'continue', 'proceed', 'agreed',
  'right', 'correct', 'fine', 'sounds good', 'please continue', 'keep going', 'thanks', 'thank you', 'got it',
].map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')[\\s,，.。!！~～…]*$', 'iu');

export function isShortContinuation(text: string) {
  return continuation.test(text.trim());
}

/** The running work ended its latest output with a question to the owner. */
export function asksQuestion(text: string | undefined) {
  return Boolean(text && /[?？]\s*[)）」』"'*_`]*\s*$/u.test(text.trim()));
}

/**
 * Rules that decide without a model call. A short continuation, a short reply to a question the assistant just asked,
 * files added to the task and a quote of the running turn are related.
 */
export function quickRoute(message: { text: string; attachments: readonly string[]; replyTo?: string },
  running: { progress?: string; messageIds?: readonly string[] }): RouteReason | undefined {
  const text = message.text.trim();
  if (isShortContinuation(text)) return 'short-continuation';
  if (message.attachments.length) return 'attachments';
  if (message.replyTo && running.messageIds?.includes(message.replyTo)) return 'reply-to-running';
  if (asksQuestion(running.progress) && [...text].length <= 80 && !text.includes('\n')) return 'answers-question';
}

const prompt = [
  'You route chat messages. An assistant is still working on the request in "running" (its progress so far is in "progress").',
  'The owner then sent "message". Decide whether "message" belongs to the running work (a correction, an addition, a detail,',
  'an answer or an instruction for that same task) or is a separate request that should be handled on its own.',
  'Reply with JSON only: {"related": true|false|null, "reason": "<at most 12 words>"}. Use null when you are not sure.',
].join(' ');

/** Reads the model's verdict; anything else is uncertain. */
export function parseVerdict(content: string | undefined): { related?: boolean; reason?: string } {
  if (!content) return {};
  const json = content.match(/\{[\s\S]*\}/)?.[0];
  if (!json) return {};
  try {
    const value = JSON.parse(json) as { related?: unknown; reason?: unknown };
    return { ...(typeof value.related === 'boolean' && { related: value.related }),
      ...(typeof value.reason === 'string' && { reason: value.reason.replace(/\s+/g, ' ').trim().slice(0, 120) }) };
  } catch { return {}; }
}

const clip = (text: string | undefined) => {
  const value = (text ?? '').trim();
  return value.length > contextChars ? value.slice(0, contextChars) + '…' : value;
};

/**
 * Decides where a message goes. Rules decide first; otherwise one fast model call within `budgetMs`. A failed,
 * late or uncertain check forks.
 */
export async function routeMessage(message: { text: string; attachments: readonly string[]; replyTo?: string },
  running: { request: string; progress?: string; messageIds?: readonly string[] }, model: RelatednessModel | undefined,
  budgetMs = relatednessBudgetMs, now = () => performance.now()): Promise<RouteVerdict> {
  const started = now();
  const quick = quickRoute(message, running);
  if (quick) return { decision: 'merge', reason: quick, modelCall: false, latencyMs: now() - started };
  if (!model) return { decision: 'fork', reason: 'check-unavailable', modelCall: false, latencyMs: now() - started };
  const deadline = AbortSignal.timeout(budgetMs);
  const late = new Promise<'late'>(resolve => deadline.addEventListener('abort', () => resolve('late'), { once: true }));
  let reply: Awaited<ReturnType<RelatednessModel>> | 'late';
  try {
    reply = await Promise.race([model(prompt, { running: clip(running.request), progress: clip(running.progress),
      message: clip(message.text) }, deadline), late]);
  } catch { reply = { failure: 'error' }; }
  const latencyMs = now() - started;
  if (reply === 'late' || deadline.aborted) return { decision: 'fork', reason: 'check-timeout', modelCall: true, latencyMs };
  if (!reply.content) return { decision: 'fork', reason: 'check-failed', modelCall: true, latencyMs };
  const verdict = parseVerdict(reply.content);
  if (verdict.related === undefined) return { decision: 'fork', reason: 'model-uncertain', note: verdict.reason, modelCall: true, latencyMs };
  return { decision: verdict.related ? 'merge' : 'fork', reason: verdict.related ? 'model-related' : 'model-unrelated',
    note: verdict.reason, modelCall: true, latencyMs };
}

/** The gateway's small model for the check when one is approved (by its name), otherwise the default model. */
export function relatednessAlias(aliases: readonly string[], defaultAlias: string) {
  return aliases.find(alias => /(?:^|[-_./:])(?:mini|small|haiku|flash|lite|nano|tiny)(?:$|[-_./:\d])/i.test(alias)) ?? defaultAlias;
}

/**
 * One writer per project folder: turns that may change an assistant's project files take its lock and others wait
 * (in order). Read-only turns never take it.
 */
export class ProjectLocks {
  private readonly held = new Map<string, { owner: string; waiting: { owner: string; resolve: () => void; reject: (reason: unknown) => void }[] }>();

  holder(key: string) { return this.held.get(key)?.owner; }

  /** Resolves once `owner` holds the lock of `key`; `queued` is told while it waits. Re-entrant for the same owner. */
  async acquire(key: string, owner: string, signal: AbortSignal, queued?: (waiting: boolean) => void) {
    signal.throwIfAborted();
    const entry = this.held.get(key);
    if (!entry) { this.held.set(key, { owner, waiting: [] }); return; }
    if (entry.owner === owner) return;
    queued?.(true);
    try {
      await new Promise<void>((resolve, reject) => {
        const waiter = { owner, resolve: () => { signal.removeEventListener('abort', abort); resolve(); }, reject };
        const abort = () => {
          const index = entry.waiting.indexOf(waiter);
          if (index >= 0) entry.waiting.splice(index, 1);
          reject(signal.reason);
        };
        entry.waiting.push(waiter);
        signal.addEventListener('abort', abort, { once: true });
      });
    } finally { queued?.(false); }
  }

  /** Releases every lock `owner` holds; the next waiter takes it. */
  release(owner: string) {
    for (const [key, entry] of this.held) {
      if (entry.owner !== owner) continue;
      const next = entry.waiting.shift();
      if (!next) { this.held.delete(key); continue; }
      entry.owner = next.owner;
      next.resolve();
    }
  }
}
