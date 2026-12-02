import { createHash } from 'node:crypto';

/**
 * Messages the owner sent while a turn was running and that OEP merged into it (owner decision 2026-12-02). The relay
 * adds them to the model request as additional user messages: a message is first delivered with the next model request
 * of the turn and then repeated at the same place in every later request of the turn, because OpenCode's own history
 * does not contain it.
 */
export type MergedMessage = { id: string; text: string; attachments?: readonly string[] };
type Message = { role?: string; content?: unknown; tool_call_id?: unknown };

export function mergedMessageText({ text, attachments = [] }: MergedMessage) {
  return ['[The owner sent this additional message while you were working on the current request. ' +
    'Take it into account from your next step on; it belongs to the same task.]', text,
    attachments.length ? `Session attachment IDs added with this message (read them with oep_file_read): ${attachments.join(', ')}` : '']
    .filter(Boolean).join('\n\n');
}

/**
 * Inserts the merged messages into `messages`. `current` is the index of the turn's own user message. `anchors` keeps,
 * per merged message, the tool call ID of the last tool result the model had seen when the message was first delivered
 * ('' when no tool had run yet), so that later requests repeat it at the same place. Returns the request messages and
 * the IDs delivered for the first time.
 */
export function injectMerged<T extends Message>(messages: readonly T[], current: number, merges: readonly MergedMessage[],
  anchors: Map<string, string>): { messages: T[]; fresh: string[] } {
  const fresh: string[] = [];
  for (const merge of merges) {
    if (anchors.has(merge.id)) continue;
    const lastTool = messages.slice(current + 1).findLast(message => message.role === 'tool' && typeof message.tool_call_id === 'string');
    anchors.set(merge.id, lastTool ? String(lastTool.tool_call_id) : '');
    fresh.push(merge.id);
  }
  const delivered = merges.filter(merge => anchors.has(merge.id));
  if (!delivered.length) return { messages: [...messages], fresh };
  const result: T[] = [...messages];
  const inserted = new Set<T>();
  for (const merge of delivered) {
    const anchor = anchors.get(merge.id)!;
    let index: number;
    if (!anchor) index = Math.min(current + 1, result.length);
    else {
      const tool = result.findIndex(message => message.role === 'tool' && message.tool_call_id === anchor);
      if (tool < 0) index = result.length;
      else {
        index = tool + 1;
        while (result[index]?.role === 'tool') index++;
      }
    }
    // Messages delivered at the same place keep the order the owner sent them in.
    while (index < result.length && inserted.has(result[index])) index++;
    const message = { role: 'user', content: mergedMessageText(merge) } as T;
    inserted.add(message);
    result.splice(index, 0, message);
  }
  return { messages: result, fresh };
}

/**
 * What OEP keeps of a completion that first carried merged messages, to settle later whether OpenCode received it.
 * `id` names the delivery. `calls` are the completion's tool call IDs and `text` the SHA-256 of its assistant text
 * (absent when it has none), both exactly as forwarded: OpenCode stores the tool calls and the text in its transcript.
 */
export type DeliveryReceipt = { id: string; calls: string[]; text?: string };
/** An assistant message as OpenCode holds it: its tool call IDs and its text. */
export type DeliveredReply = { calls: readonly string[]; text: string };

const textDigest = (text: string) => text.trim() ? createHash('sha256').update(text.trim()).digest('hex') : undefined;

type CompletionPayload = { content?: unknown; tool_calls?: { id?: unknown }[] };
type CompletionChoice = { index?: unknown; delta?: CompletionPayload; message?: CompletionPayload };

/** The receipt of a completion as it is forwarded, streamed (its frames) or whole. Only the first choice counts. */
export function deliveryReceipt(id: string, frames: readonly unknown[]): DeliveryReceipt {
  const calls = new Set<string>();
  let text = '';
  for (const frame of frames as { choices?: CompletionChoice[] }[]) {
    for (const choice of Array.isArray(frame?.choices) ? frame.choices : []) {
      if ((choice?.index ?? 0) !== 0) continue;
      const payload = choice.delta ?? choice.message;
      if (typeof payload?.content === 'string') text += payload.content;
      for (const call of Array.isArray(payload?.tool_calls) ? payload.tool_calls : []) {
        if (typeof call?.id === 'string' && call.id) calls.add(call.id);
      }
    }
  }
  const digest = textDigest(text);
  return { id, calls: [...calls], ...(digest && { text: digest }) };
}

/**
 * Whether OpenCode holds the completion of `receipt`, once the turn is over and OpenCode is done with every request of
 * it. `replies` are all assistant messages OpenCode holds after the turn's own message.
 *
 * - `present`: a reply carries one of the completion's tool calls, or is its text.
 * - `absent`: no reply does. Nothing the completion asked for was run, so its messages can be sent again.
 * - `unknown`: the completion had neither text nor tool calls, so there is nothing to look for. It is never sent again.
 */
export function deliveryEvidence(replies: readonly DeliveredReply[], receipt: DeliveryReceipt) {
  if (replies.some(reply => reply.calls.some(call => receipt.calls.includes(call)) ||
      receipt.text !== undefined && textDigest(reply.text) === receipt.text)) return 'present' as const;
  return receipt.text === undefined && !receipt.calls.length ? 'unknown' as const : 'absent' as const;
}
