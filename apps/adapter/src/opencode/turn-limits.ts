import type { RelayScope } from './scoped-completion.ts';
import type { DeliveryAttempt, MergedMessage } from './merged-messages.ts';
import type { HelperExchange } from '../runs/helper-handoff.ts';

// OEP does not limit how long a turn runs or how many tools it calls (owner decision 2026-12-01): OpenCode, the model
// provider or the external helper decides when to give up, and the owner can stop a turn. These settings only bound the
// conversation history the relay sends with each model request.
export const historyLimitFields = {
  recentMessages: { min: 0, max: 100, initial: 40 },
  historyBytes: { min: 0, max: 1_048_576, initial: 262_144 },
};

export type HistoryLimits = Record<keyof typeof historyLimitFields, number>;
export const historyLimitDefaults = Object.fromEntries(
  Object.entries(historyLimitFields).map(([key, field]) => [key, field.initial]),
) as HistoryLimits;

const valid = (value: unknown, { min, max }: { min: number; max: number }) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;

/**
 * Reads a saved settings row. Rows saved by 1.0.25 and earlier also carry a turn time limit, a tool call limit and a
 * format number; those are dropped silently and each valid history value is kept.
 */
export function savedHistoryLimits(row: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(historyLimitFields).map(([key, field]) =>
    [key, valid(row[key], field) ? row[key] : field.initial])) as HistoryLimits;
}

/** Parses the settings form. Older pages also send toolCalls and timeoutSeconds; those are accepted and ignored. */
export function parseHistoryLimits(input: Record<string, unknown>) {
  const { toolCalls: _toolCalls, timeoutSeconds: _timeoutSeconds, ...values } = input;
  const fields = Object.entries(historyLimitFields);
  if (Object.keys(values).length !== fields.length || fields.some(([key, field]) => !valid(values[key], field))) return;
  return values as HistoryLimits;
}

export const turnMarker = (id: string) => `\n\n[OEP attachment and output instructions for ${id}]\n`;
type Message = { role?: string; content?: unknown };

/**
 * Starts the part of a turn's appended context that OEP sends again, in its current form, with every later turn: the
 * assistant's name and instructions, the standing guidance for its tools, the Workflows it may run, the files attached
 * earlier and the list of earlier delegations. What belongs to one turn only (its attachments, its quote, the
 * delegation results that arrived for it) comes before this marker.
 */
export const standingMarker = '\n\n[OEP standing context]\n';

/** A turn's appended context: what belongs to this turn, then what is sent again with every turn. */
export function turnContext(own: readonly unknown[], standing: readonly unknown[]) {
  const text = (parts: readonly unknown[]) => parts.filter((part): part is string => typeof part === 'string' && part !== '').join('\n\n');
  const again = text(standing);
  return text(own) + (again ? standingMarker + again : '');
}

const turnMarkerPattern = /\n\n\[OEP attachment and output instructions for [0-9a-f-]{36}\]\n/;
const noncePattern = /\n\[OEP policy_nonce: [a-f0-9]{64}\]/;

function withoutStanding(text: string) {
  const turn = turnMarkerPattern.exec(text);
  // The owner's own words come before the turn marker and are never cut.
  const start = turn ? text.indexOf(standingMarker, turn.index + turn[0].length - 1) : -1;
  if (start < 0) return text;
  const nonce = noncePattern.exec(text.slice(start));
  return text.slice(0, start) + (nonce ? text.slice(start + nonce.index) : '');
}

/**
 * The messages of a request with the standing context removed from the earlier turns' messages. The current turn (from
 * `current` on) carries the current standing context, so the copies in the history only repeat it: without this, every
 * earlier turn added its own copy of the guidance, the Workflow list and the delegation list to each later request.
 * A message is changed the same way in every later request, so what a provider cached of the history stays valid.
 */
export function withoutStandingContext<T extends Message>(messages: readonly T[], current: number): T[] {
  return messages.map((message, index) => {
    if (index >= current || message.role !== 'user') return message;
    if (typeof message.content === 'string') {
      const content = withoutStanding(message.content);
      return content === message.content ? message : { ...message, content };
    }
    if (!Array.isArray(message.content)) return message;
    let changed = false;
    const content = message.content.map((part: { type?: unknown; text?: unknown }) => {
      if (part?.type !== 'text' || typeof part.text !== 'string') return part;
      const text = withoutStanding(part.text);
      if (text === part.text) return part;
      changed = true;
      return { ...part, text };
    });
    return changed ? { ...message, content } : message;
  });
}

// OpenCode 2.3.2 projects its output-limit continuation as a user-role message after the original turn.
const outputContinuation = 'Your last response hit the output token limit (stop reason: length). Do not apologize, recap, or repeat yourself. Break the remaining work into smaller pieces.';

/** An owner turn's message: a user message that is not OpenCode's output-limit continuation. */
export function isTurnUser({ role, content }: Message) {
  return role === 'user' && content !== outputContinuation &&
    !(Array.isArray(content) && content.length === 1 && content[0]?.type === 'text' && content[0].text === outputContinuation);
}

export function latestTurnUser(messages: Message[]) {
  return messages.findLastIndex(isTurnUser);
}

function hasMarker(message: Message, marker: string): boolean {
  if (typeof message.content === 'string') return message.content.includes(marker.trim());
  return Array.isArray(message.content) && message.content.some((part) =>
    typeof part?.text === 'string' && part.text.includes(marker.trim()));
}

/** The index of the turn's own user message (the last one carrying the turn marker), or -1. */
export function markerIndex(messages: Message[], marker: string) {
  return messages.findLastIndex((message) => message.role === 'user' && hasMarker(message, marker));
}

/** Why the history window stopped adding earlier turns: the message count or the byte size (none: all fitted). */
export type HistoryCap = 'messages' | 'bytes';
export type HistoryWindow<T extends Message> = {
  messages: T[];
  /** Index of the first earlier message kept (the turn's own message when none was kept). */
  start: number;
  /** Earlier turns (owner messages) and messages the window left out. */
  droppedTurns: number;
  droppedMessages: number;
  cap?: HistoryCap;
};

/**
 * The messages of a request within the owner's history limits, whole turns at a time, newest first, and what was left
 * out. Counts and the reason only, never content (context manifest, 2026-12-10).
 */
export function windowHistory<T extends Message>(messages: T[], marker: string, limits: HistoryLimits,
  current = markerIndex(messages, marker)): HistoryWindow<T> | undefined {
  if (current < 0 || !hasMarker(messages[current], marker)) return;
  let start = current;
  let bytes = 0;
  let cap: HistoryCap | undefined;
  while (start > 0) {
    let prior = start - 1;
    while (prior >= 0 && messages[prior].role !== 'user') prior--;
    if (prior < 0) break;
    const group = messages.slice(prior, start);
    bytes += Buffer.byteLength(JSON.stringify(group));
    if (current - prior > limits.recentMessages) { cap = 'messages'; break; }
    if (bytes > limits.historyBytes) { cap = 'bytes'; break; }
    start = prior;
  }
  const kept = (message: T, index: number) => index >= start || message.role === 'system' || message.role === 'developer';
  let droppedTurns = 0;
  let droppedMessages = 0;
  messages.forEach((message, index) => {
    if (kept(message, index)) return;
    droppedMessages++;
    if (isTurnUser(message)) droppedTurns++;
  });
  return { messages: messages.filter(kept), start, droppedTurns, droppedMessages, ...(cap && { cap }) };
}

export function limitHistory(messages: Message[], marker: string, limits: HistoryLimits,
  current = markerIndex(messages, marker)) {
  return windowHistory(messages, marker, limits, current)?.messages;
}

export function countModelTools(frames: unknown[]) {
  const calls = new Set<string>();
  type Call = { index?: number };
  type Choice = { index?: number; delta?: { tool_calls?: Call[] }; message?: { tool_calls?: Call[] } };
  for (const value of frames) {
    const frame = value as { choices?: Choice[] };
    for (const [choiceIndex, choice] of (frame.choices ?? []).entries()) {
      const tools = (choice.delta ?? choice.message)?.tool_calls ?? [];
      for (const [toolIndex, tool] of tools.entries()) calls.add(`${choice.index ?? choiceIndex}:${tool.index ?? toolIndex}`);
    }
  }
  return calls.size;
}

export type TurnBoundary = {
  /** The run ID; model calls of this turn are recorded with it, so concurrent turns keep their own calls. */
  id?: string;
  marker: string;
  limits: HistoryLimits;
  signal: AbortSignal;
  /** Delegated turns only: counts model tool calls against the delegation's tool budget. */
  addTools?: (count: number) => void;
  beforeRequest?: () => void;
  interruptedText?: (text: string) => void;
  modelReady?: () => Promise<void>;
  modelBusy?: (waiting: boolean) => void;
  webEvidence?: (content: unknown, current: boolean) => unknown;
  webGuidance?: string;
  /** How to keep the turn to the tool calls it needs (added to the system prompt). */
  toolGuidance?: string;
  helpForText?: (text: string) => string;
  /** Tool groups this conversation engaged in earlier turns (see tool-groups.ts); they stay offered. */
  keepGroups?: ReadonlySet<string>;
  /** Receives the tool groups a request engaged (Skill loaded or a group tool used). */
  engagedGroups?: (groups: readonly string[]) => void;
  pluginEventData?: string;
  scope?: RelayScope;
  /**
   * Turns external helpers answered in this conversation, as messages placed before the Gateway turn each preceded
   * (helper-handoff.ts). OpenCode's own session only holds Gateway turns.
   */
  helperTurns?: () => readonly HelperExchange[];
  /** Messages merged into this running turn (see merged-messages.ts), in the order the owner sent them. */
  merges?: () => readonly MergedMessage[];
  /** Claims the merged messages a model request is about to carry; returns the IDs it may send. */
  claimMerges?: (ids: readonly string[]) => readonly string[];
  /** OpenCode received a completion whose request carried these messages: they are delivered. */
  consumed?: (ids: readonly string[]) => void;
  /**
   * The relay is about to write a completion whose request carried these messages, for the first time or again while an
   * earlier attempt is unsettled. Every such attempt is saved before its first byte is written.
   */
  forwarding?: (ids: readonly string[], attempt: DeliveryAttempt) => void;
  /** The request never came to write a completion: nothing of it reached OpenCode, and its claims go back to their queue. */
  returnMerges?: (ids: readonly string[]) => void;
  /**
   * Not one byte of this attempt was written. Its record is dropped, and a message that no other attempt carried goes
   * back to its queue.
   */
  unwritten?: (ids: readonly string[], attempt: string) => void;
  /** The request that claimed these messages is over, whatever its outcome. */
  mergeAttemptEnded?: (ids: readonly string[]) => void;
};
