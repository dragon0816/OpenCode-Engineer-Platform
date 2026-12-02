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
