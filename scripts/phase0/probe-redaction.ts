/**
 * How many leading characters of a key count as part of it: eight, or half of a key shorter than sixteen characters,
 * and never fewer than four. Fewer characters are ordinary text ("h", "1", "s", "sk-") and give nothing away.
 */
export const keyPrefixFloor = (key: string) => Math.max(4, Math.min(8, Math.ceil(key.length / 2)));

type Redact = (value: string) => string;

/**
 * `secrets` are replaced when a value contains one of them whole. `.text` is for text someone wrote (an answer, the
 * arguments of a tool call, a helper reply), whether it is complete or was cut off. It also withholds the end of the
 * text when that end is the start of a credential in `keys` and at least `keyPrefixFloor` characters long, because the
 * rest of the credential may have been cut away or may follow somewhere else. This is the only prefix rule: there is no
 * separate one for cut-off text. The plain form is for identifiers, names and other fixed values, which are never cut.
 */
export function redactFields(secrets: string[], keys: string[] = secrets): Redact & { text: Redact } {
  const fold = (values: string[]) => [...new Set(values.filter(Boolean))].map(value => value.toLowerCase());
  const lower = fold(secrets);
  const prefixes = fold(keys).map(key => ({ key, floor: keyPrefixFloor(key) })).filter(({ key, floor }) => key.length > floor);
  const longest = prefixes.reduce((length, { key }) => Math.max(length, key.length), 0);
  const shortest = prefixes.reduce((length, { floor }) => Math.min(length, floor), Infinity);
  /** The length of the longest key prefix `text` ends with, or 0 when it ends with none that counts. */
  const keyPrefixAtEnd = (text: string) => {
    for (let length = Math.min(text.length, longest); length >= shortest; length--) {
      const tail = text.slice(-length).toLowerCase();
      if (prefixes.some(({ key, floor }) => length >= floor && key.startsWith(tail))) return length;
    }
    return 0;
  };
  const redact = (value: string, written = false) => {
    let decoded = value;
    let safe = value;
    for (let layer = 0; layer < 8; layer++) {
      const folded = decoded.toLowerCase();
      if (lower.some(secret => folded.includes(secret))) return '[redacted]';
      if (written && prefixes.length) {
        // The text can also end inside an escape sequence of the credential ("%2", "\u00"): look in front of it. An
        // unfinished escape with no key prefix in front of it is ordinary text ("50%", "C:\") and stays.
        const escape = /(?:%[a-f\d]?|\\(?:u[a-f\d]{0,3})?)$/i.exec(decoded.slice(-5))?.[0].length ?? 0;
        const end = escape ? decoded.slice(0, -escape) : decoded;
        const length = keyPrefixAtEnd(end);
        if (length) safe = end.slice(0, -length);
      }
      const next = decoded.replace(/(?:%[a-f\d]{2})+/gi, (part) => {
        try { return decodeURIComponent(part); }
        catch (error) { if (error instanceof URIError) return part; throw error; }
      }).replace(/\\u([a-f\d]{4})|\\(["/\\])/gi, (_, code: string | undefined, escaped: string) =>
        code ? String.fromCharCode(Number.parseInt(code, 16)) : escaped);
      if (next === decoded) return safe;
      decoded = next;
    }
    return '[redacted]';
  };
  return Object.assign((value: string) => redact(value), { text: (value: string) => redact(value, true) });
}

export function redactJson(value: unknown, redact: Redact): unknown {
  if (typeof value === 'string') return redact(value);
  if (Array.isArray(value)) return value.map((item) => redactJson(item, redact));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [redact(key), redactJson(item, redact)]));
  return value;
}

/** Bounds a non-streamed upstream JSON body. */
export const upstreamByteLimit = 2 * 1024 * 1024;

export class UpstreamFormatError extends Error {}

export function upstreamJson(text: string): unknown {
  try { return JSON.parse(text); }
  catch (error) {
    if (error instanceof SyntaxError) throw new UpstreamFormatError('Invalid upstream JSON');
    throw error;
  }
}

/** Reads the whole upstream body within the byte limit. `received` runs for each chunk (relay progress). */
export async function boundedUpstreamText(response: Response, received?: () => void, byteLimit = upstreamByteLimit) {
  if (!response.body) throw new UpstreamFormatError('empty upstream body');
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const decode = (value?: Uint8Array, stream = false) => {
    try { return decoder.decode(value, { stream }); }
    catch (error) {
      if (error instanceof TypeError && 'code' in error && error.code === 'ERR_ENCODING_INVALID_ENCODED_DATA') throw new UpstreamFormatError('Invalid upstream UTF-8');
      throw error;
    }
  };
  let bytes = 0;
  let value = '';
  let cancel = true;
  try {
    for (;;) {
      cancel = false;
      const next = await reader.read();
      if (next.done) return value + decode();
      cancel = true;
      received?.();
      bytes += next.value.byteLength;
      if (bytes > byteLimit) throw new UpstreamFormatError('upstream body limit');
      value += decode(next.value, true);
    }
  } finally {
    try { if (cancel) await reader.cancel(); }
    finally { reader.releaseLock(); }
  }
}

type JsonObject = Record<string, unknown>;
type Piece = { object: JsonObject; field: string; text: string; assistantText: boolean };

// Bounds of one streamed completion. A long tool-call argument (a Workflow file) arrives as thousands of frames of a few
// hundred bytes each, most of it frame overhead: about 1.1 MB for a 12 KB Workflow, so the earlier 2 MB cap on the raw
// stream rejected real Workflow writes. The raw stream is now bounded generously, consecutive text and argument pieces
// are merged while reading, and the kept text and the kept frames are bounded separately.
export const upstreamStreamByteLimit = 64 * 1024 * 1024;
export const upstreamTextLimit = 16 * 1024 * 1024;
export const upstreamFrameLimit = 65_536;

/** Why a streamed completion could not be used. Fixed codes only: they reach run records, never upstream text. */
export type CompletionIssue = 'stream-limit' | 'text-limit' | 'frame-limit' | 'invalid-json' | 'invalid-utf8' | 'error-frame' |
  'invalid-frame' | 'incomplete';

export class CompletionFormatError extends UpstreamFormatError {
  readonly issue: CompletionIssue;
  constructor(issue: CompletionIssue) {
    super('Unusable upstream completion: ' + issue);
    this.issue = issue;
  }
}

async function* streamEvents(response: Response, received?: () => void) {
  if (!response.body) throw new CompletionFormatError('incomplete');
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const decode = (value?: Uint8Array) => {
    try { return decoder.decode(value, { stream: value !== undefined }); }
    catch (error) {
      if (error instanceof TypeError && 'code' in error && error.code === 'ERR_ENCODING_INVALID_ENCODED_DATA') {
        throw new CompletionFormatError('invalid-utf8');
      }
      throw error;
    }
  };
  let bytes = 0;
  let pending = '';
  let cancel = true;
  try {
    for (;;) {
      cancel = false;
      const next = await reader.read();
      cancel = !next.done;
      if (!next.done) {
        received?.();
        bytes += next.value.byteLength;
        if (bytes > upstreamStreamByteLimit) throw new CompletionFormatError('stream-limit');
      }
      pending += decode(next.done ? undefined : next.value) + (next.done ? '\n' : '');
      for (let line = pending.indexOf('\n'); line !== -1; line = pending.indexOf('\n')) {
        const content = pending.slice(0, line).trimEnd();
        pending = pending.slice(line + 1);
        // Only data lines carry frames; comments (": keep-alive"), event names and ids are ignored.
        if (content.startsWith('data:')) yield content.slice(5).trimStart();
      }
      if (pending.length > upstreamTextLimit) throw new CompletionFormatError('text-limit');
      if (next.done) return;
    }
  } finally {
    try { if (cancel) await reader.cancel(); }
    finally { reader.releaseLock(); }
  }
}

const present = (value: unknown) => value !== undefined && value !== null;
const liveKeys = (value: JsonObject) => Object.keys(value).filter(key => present(value[key]));
const objectOf = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : undefined;
const completionTextFields = ['content', 'reasoning_content', 'refusal'];

/** Validate the wire fields before forwarding them or treating the completion as successful. */
function completionMessage(value: unknown) {
  const message = objectOf(value);
  if (!message || [...completionTextFields, 'role'].some(field =>
    present(message[field]) && typeof message[field] !== 'string') ||
    present(message.tool_calls) && !Array.isArray(message.tool_calls) ||
    present(message.function_call) && !objectOf(message.function_call)) throw new CompletionFormatError('invalid-frame');
  return message;
}

/** The argument strings of a message's tool calls, each with the object that holds it. */
function argumentHolders(message: JsonObject) {
  const calls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
  return [...calls.map(call => objectOf(objectOf(call)?.function)), objectOf(message.function_call)]
    .filter((holder): holder is JsonObject => typeof holder?.arguments === 'string');
}

/**
 * Cleans the arguments of one tool call with `redact`. Valid JSON keeps its shape and has every string in it cleaned.
 * A secret that only shows across the JSON structure replaces the arguments as a whole. Arguments that are not valid
 * JSON (cut off, or garbled) are cleaned as the text they are.
 */
function cleanArguments(joined: string, redact: Redact) {
  const clean = redact(joined);
  let parsed: unknown;
  try { parsed = JSON.parse(joined); }
  catch { return clean; }
  const normalized = JSON.stringify(parsed);
  const sanitized = JSON.stringify(redactJson(parsed, redact));
  return sanitized === normalized ? (clean === joined ? joined : JSON.stringify('[redacted]')) : sanitized;
}

/**
 * Checks a whole (not streamed) completion and cleans what the model wrote in it: its text with `redactText` and its
 * tool-call arguments with `redactArguments`. Every choice is treated alike, whatever its finish reason.
 */
export function validateCompletion(value: unknown, redactText: Redact, redactArguments: Redact = redactText) {
  const completion = objectOf(value);
  if (!completion || present(completion.error) || !Array.isArray(completion.choices) ||
      !completion.choices.length) throw new CompletionFormatError('invalid-frame');
  for (const entry of completion.choices) {
    const choice = objectOf(entry);
    if (!choice || present(choice.index) && !Number.isSafeInteger(choice.index) ||
        present(choice.finish_reason) && typeof choice.finish_reason !== 'string') throw new CompletionFormatError('invalid-frame');
    const message = completionMessage(choice.message);
    for (const field of completionTextFields) {
      const text = message[field];
      if (typeof text === 'string') message[field] = redactText(text);
    }
    for (const holder of argumentHolders(message)) holder.arguments = cleanArguments(holder.arguments as string, redactArguments);
  }
  return completion;
}

type CallState = { calls: Map<number, { id?: unknown; name?: unknown }>; last: number };

/**
 * Brings the tool-call chunks of one choice into the shape OpenAI streams and OpenCode reads: the identity (id, type,
 * name) only on the first chunk of a call, and an index on every chunk. Gateways differ here: some send nulls, some
 * repeat the identity on every chunk, some omit the index.
 */
function normalizeToolCalls(delta: JsonObject, state: CallState) {
  for (const key of ['tool_calls', 'function_call'] as const) if (delta[key] === null) delete delta[key];
  if (!Array.isArray(delta.tool_calls)) return;
  for (const item of delta.tool_calls) {
    const chunk = objectOf(item);
    if (!chunk) continue;
    const fn = objectOf(chunk.function);
    for (const key of ['id', 'type'] as const) if (chunk[key] === null) delete chunk[key];
    if (fn) for (const key of ['name', 'arguments'] as const) if (fn[key] === null) delete fn[key];
    if (chunk.index === undefined || chunk.index === null) {
      const previous = state.calls.get(state.last);
      chunk.index = typeof chunk.id === 'string' && chunk.id && (!previous || previous.id !== chunk.id)
        ? (state.calls.size ? Math.max(...state.calls.keys()) + 1 : 0) : Math.max(state.last, 0);
    }
    if (!Number.isSafeInteger(chunk.index)) continue;
    const index = chunk.index as number;
    state.last = index;
    const known = state.calls.get(index);
    if (!known) { state.calls.set(index, { id: chunk.id, name: fn?.name }); continue; }
    if (chunk.id !== undefined && chunk.id === known.id) delete chunk.id;
    if (chunk.type === 'function') delete chunk.type;
    if (fn && fn.name !== undefined && (fn.name === known.name || fn.name === '')) delete fn.name;
  }
}

/** Appends `next` to `previous` when both carry one kind of streamed text for the same choice. Returns the added length. */
function merge(previous: JsonObject | undefined, next: JsonObject) {
  if (!previous || present(next.usage) || present(previous.usage) || !Array.isArray(previous.choices) ||
      !Array.isArray(next.choices) || previous.choices.length !== 1 || next.choices.length !== 1) return 0;
  const before = previous.choices[0] as JsonObject;
  const after = next.choices[0] as JsonObject;
  if (before.index !== after.index || present(before.finish_reason) || present(after.finish_reason) || present(before.logprobs) ||
      !liveKeys(after).every(key => key === 'index' || key === 'delta')) return 0;
  const a = objectOf(before.delta);
  const b = objectOf(after.delta);
  if (!a || !b) return 0;
  const keys = liveKeys(b);
  if (keys.length !== 1) return 0;
  const [key] = keys;
  if ((key === 'content' || key === 'reasoning_content') && typeof b[key] === 'string' && typeof a[key] === 'string' &&
      !present(a.tool_calls)) {
    a[key] += b[key] as string;
    return (b[key] as string).length || 1;
  }
  if (key !== 'tool_calls' || !Array.isArray(b.tool_calls) || b.tool_calls.length !== 1 || !Array.isArray(a.tool_calls)) return 0;
  const chunk = objectOf(b.tool_calls[0]);
  const target = objectOf(a.tool_calls.at(-1));
  const fn = objectOf(chunk?.function);
  const targetFn = objectOf(target?.function);
  if (!chunk || !fn || !target || !targetFn || liveKeys(chunk).some(name => name !== 'index' && name !== 'function') ||
      liveKeys(fn).some(name => name !== 'arguments') || typeof fn.arguments !== 'string' || target.index !== chunk.index ||
      !(typeof targetFn.arguments === 'string' || targetFn.arguments === undefined)) return 0;
  targetFn.arguments = (targetFn.arguments ?? '') + fn.arguments;
  return fn.arguments.length || 1;
}

/**
 * Reads a streamed chat completion into frames and redacts secrets across frame boundaries. Consecutive text and
 * tool-argument pieces are merged, so a long tool call takes few frames. Tool-call arguments that are not valid JSON stay
 * text (redacted as text): the scoped relay answers such a call with an error the model can act on. What the model wrote
 * is cleaned as a whole per choice, whatever its finish reason: its text with `redactText` and its tool-call arguments
 * with `redactArguments`. Everything else (identifiers, names, roles) goes through `redact`. A stream without any
 * choice is no completion.
 */
export async function bufferedCompletion(response: Response, redact: Redact, received?: () => void, textDelta?: (text: string) => void,
  redactText = redact, redactArguments = redact) {
  const frames: JsonObject[] = [];
  const states = new Map<unknown, CallState>();
  /** The choices the stream carried. */
  const choices = new Set<unknown>();
  let done = false;
  let finished = false;
  let text = 0;
  for await (const data of streamEvents(response, received)) {
    // Frames after [DONE] are never forwarded.
    if (done || !data) continue;
    if (data === '[DONE]') { done = true; continue; }
    let frame: JsonObject | undefined;
    try { frame = objectOf(JSON.parse(data)); }
    catch { throw new CompletionFormatError('invalid-json'); }
    if (!frame) throw new CompletionFormatError('invalid-frame');
    if (present(frame.error)) throw new CompletionFormatError('error-frame');
    // Metadata and usage frames may come without choices.
    if (!present(frame.choices)) frame.choices = [];
    if (!Array.isArray(frame.choices)) throw new CompletionFormatError('invalid-frame');
    for (const value of frame.choices) {
      const choice = objectOf(value);
      if (!choice) throw new CompletionFormatError('invalid-frame');
      if (!present(choice.index) && frame.choices.length === 1) choice.index = 0;
      if (!Number.isSafeInteger(choice.index)) throw new CompletionFormatError('invalid-frame');
      if (choice.message === null) delete choice.message;
      choices.add(choice.index);
      if (present(choice.finish_reason)) {
        if (typeof choice.finish_reason !== 'string') throw new CompletionFormatError('invalid-frame');
        finished = true;
      }
      if (present(choice.message)) completionMessage(choice.message);
      if (present(choice.delta)) {
        const delta = completionMessage(choice.delta);
        const state = states.get(choice.index) ?? { calls: new Map(), last: -1 };
        states.set(choice.index, state);
        normalizeToolCalls(delta, state);
      }
    }
    const added = merge(frames.at(-1), frame);
    text += added || data.length;
    if (text > upstreamTextLimit) throw new CompletionFormatError('text-limit');
    if (!added && frames.length >= upstreamFrameLimit) throw new CompletionFormatError('frame-limit');
    if (textDelta) for (const value of frame.choices) {
      const choice = value as JsonObject;
      const content = objectOf(choice.delta)?.content;
      if (choice.index === 0 && typeof content === 'string' && content) textDelta(content);
    }
    if (added) continue;
    frames.push(frame);
  }
  // Some gateways end the stream without [DONE]; a finish reason still marks a complete answer. A stream that carried
  // no choice at all (only usage or metadata frames) answered nothing, whatever its status and its [DONE].
  if (!frames.length || !choices.size || !done && !finished) throw new CompletionFormatError('incomplete');
  const groups = new Map<string, Piece[]>();
  const group = (value: unknown, path: string, field: string, parent: JsonObject, assistantText = false) => {
    if (typeof value === 'string') {
      const key = JSON.stringify([path, field]);
      const pieces = groups.get(key) ?? [];
      pieces.push({ object: parent, field, text: value, assistantText });
      groups.set(key, pieces);
    } else if (Array.isArray(value)) {
      for (const [index, item] of value.entries()) {
        const semanticIndex = item && typeof item === 'object' && Number.isSafeInteger((item as JsonObject).index)
          ? (item as JsonObject).index : index;
        if (typeof item === 'string') group(item, `${path}/${field}`, String(index), value as unknown as JsonObject);
        else if (item && typeof item === 'object') for (const [key, child] of Object.entries(item)) {
          group(child, `${path}/${field}/${semanticIndex}`, key, item as JsonObject);
        }
      }
    } else if (value && typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) group(child, `${path}/${field}`, key, value as JsonObject);
    }
  };
  for (const frame of frames) {
    for (const choice of frame.choices as JsonObject[]) {
      for (const kind of ['delta', 'message']) {
        const message = objectOf(choice[kind]);
        if (!message) continue;
        for (const [field, value] of Object.entries(message)) {
          group(value, `choice/${choice.index}/${kind}`, field, message, completionTextFields.includes(field));
        }
      }
    }
  }
  for (const pieces of groups.values()) {
    const joined = pieces.map((piece) => piece.text).join('');
    const first = pieces[0];
    // What the model wrote can end inside a credential: its text where it stops or turns to a tool, and its arguments.
    const clean = first.assistantText ? redactText(joined)
      : first.field === 'arguments' ? cleanArguments(joined, redactArguments) : redact(joined);
    if (clean !== joined) {
      first.object[first.field] = clean;
      for (const piece of pieces.slice(1)) piece.object[piece.field] = '';
    }
  }
  return frames.map((frame) => redactJson(frame, redact) as JsonObject);
}
