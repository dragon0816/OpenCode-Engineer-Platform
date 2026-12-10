import type { ContextBlock, ContextManifest, ModelCall, RequestContext } from '../../../../packages/contracts/src/run.ts';
import { estimateTokens } from './prompt-size.ts';
import { type HistoryLimits, type HistoryWindow, isTurnUser } from './turn-limits.ts';

/**
 * The context manifest (owner decision 2026-12-10): what each model call of a Gateway turn received, so a report that an
 * assistant "forgot" the latest discussion can be checked against facts. It records counts, sizes, ordinals, run IDs and
 * the session ID. It never holds message text, file names or paths: everything here is computed from the messages, and
 * only numbers and OEP's own identifiers leave this file.
 */

type Message = { role?: string; content?: unknown; tool_calls?: unknown };

const runMarker = /\[OEP attachment and output instructions for ([0-9a-f-]{36})\]/;

function text(content: unknown) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map(part => typeof part?.text === 'string' ? part.text : '').join('\n');
}

/** The run ID of a turn's message, from OEP's turn marker (a UUID OEP made), or undefined. */
function runOf(message: Message) {
  return runMarker.exec(text(message.content))?.[1];
}

const toolMessage = (message: Message) => message.role === 'tool' ||
  (message.role === 'assistant' && Array.isArray(message.tool_calls) && message.tool_calls.length > 0);

/**
 * One request's history. `window` is the history window of the OpenCode messages, `current` the index of the turn's own
 * message in `window.messages` (before helper exchanges and merged messages are inserted).
 */
export function requestContext(window: HistoryWindow<Message>, current: number, merged: number,
  helper: { turns: number; chars: number } = { turns: 0, chars: 0 }): RequestContext {
  const earlier = window.messages.slice(0, Math.max(0, current)).filter(({ role }) => role !== 'system' && role !== 'developer');
  const owners = earlier.filter(isTurnUser);
  const runs = owners.map(runOf).filter((id): id is string => Boolean(id));
  const turns = owners.length;
  const base = window.droppedTurns;
  return {
    history: earlier.length, turns,
    ...(turns && { firstTurn: base + 1, lastTurn: base + turns }),
    currentTurn: base + turns + 1,
    ...(runs.length && { firstRun: runs[0], lastRun: runs.at(-1) }),
    droppedTurns: window.droppedTurns, droppedMessages: window.droppedMessages, ...(window.cap && { cap: window.cap }),
    toolMessages: earlier.filter(toolMessage).length,
    merged, helperTurns: helper.turns, helperChars: helper.chars,
  };
}

export function contextBlock(value: string): ContextBlock {
  return { chars: value.length, tokens: value ? estimateTokens(value) : 0 };
}

export type TurnBlocks = ContextManifest['blocks'];

/** The turn's manifest: its appended context by block, and each model call's history with its prompt estimate. */
export function contextManifest(session: string, run: string, limits: HistoryLimits, blocks: TurnBlocks,
  calls: readonly ModelCall[]): ContextManifest {
  return {
    version: 1, session, run, limits: { recentMessages: limits.recentMessages, historyBytes: limits.historyBytes }, blocks,
    calls: calls.map(({ request, prompt, context }) => ({ request, ...(prompt && { prompt }), ...context })),
  };
}
