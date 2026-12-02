/**
 * Prompt size of one model request, split by part, in estimated tokens. Only sizes are kept, never content.
 * The estimate counts about four ASCII characters per token and one token per other character (CJK text), which is
 * close enough to compare requests; the provider's own usage count, when it reports one, stays the exact figure.
 */
export type PromptParts = {
  /** System prompt (OpenCode's agent prompt, Skill catalog and OEP guidance). */
  system: number;
  /** Tool definitions offered with the request. */
  tools: number;
  toolCount: number;
  /** Messages of earlier turns. */
  history: number;
  /** The current turn: its user message and the assistant and tool messages of its loop so far. */
  turn: number;
  /** Images and files sent inline (any message). */
  attachments: number;
  total: number;
};

type Message = { role?: unknown; content?: unknown; tool_calls?: unknown };

export function estimateTokens(text: string) {
  let ascii = 0;
  let other = 0;
  for (const character of text) {
    if (character.charCodeAt(0) < 128) ascii++;
    else other++;
  }
  return Math.ceil(ascii / 4 + other);
}

function messageSize(message: Message) {
  let text = 0;
  let attachments = 0;
  const add = (value: unknown) => {
    if (typeof value === 'string') { text += estimateTokens(value); return; }
    if (!Array.isArray(value)) { if (value !== undefined && value !== null) text += estimateTokens(JSON.stringify(value)); return; }
    for (const part of value) {
      const record = part && typeof part === 'object' ? part as Record<string, unknown> : undefined;
      if (record?.type === 'text' && typeof record.text === 'string') text += estimateTokens(record.text);
      else if (record) attachments += estimateTokens(JSON.stringify(record));
    }
  };
  add(message.content);
  if (message.tool_calls !== undefined) add(JSON.stringify(message.tool_calls));
  return { text, attachments };
}

export function promptParts(body: { messages?: unknown; tools?: unknown }): PromptParts {
  const messages = Array.isArray(body.messages) ? body.messages as Message[] : [];
  const current = messages.findLastIndex(message => message?.role === 'user');
  const parts: PromptParts = { system: 0, tools: 0, toolCount: 0, history: 0, turn: 0, attachments: 0, total: 0 };
  messages.forEach((message, index) => {
    const { text, attachments } = messageSize(message ?? {});
    parts.attachments += attachments;
    if (message?.role === 'system') parts.system += text;
    else if (current >= 0 && index >= current) parts.turn += text;
    else parts.history += text;
  });
  if (Array.isArray(body.tools)) {
    parts.toolCount = body.tools.length;
    parts.tools = estimateTokens(JSON.stringify(body.tools));
  }
  parts.total = parts.system + parts.tools + parts.history + parts.turn + parts.attachments;
  return parts;
}
