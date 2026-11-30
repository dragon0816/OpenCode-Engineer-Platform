import { allowedModelTool, delegateTool } from './permissions.ts';
import type { Permission } from './permissions.ts';
import { containsTransport, nonceMarker, objectRecord, transportField } from './tool-transport.ts';

export type RelayScope = { nonce: string; model: string; permissions: readonly Permission[]; live: () => boolean;
  rejectedSkills?: ReadonlySet<string>;
  brokered?: (name: string) => boolean;
  issue?: (tool: string, callID: string, args: unknown) => string };

export function matchesNonce(content: unknown, nonce: string): boolean {
  if (typeof content === 'string') return content.endsWith(nonceMarker(nonce));
  return Array.isArray(content) && content.some((part) => objectRecord(part)?.type === 'text' && matchesNonce(part.text, nonce));
}

export function hideRejectedSkills(text: string, rejected: ReadonlySet<string>) {
  // OpenCode can still advertise a cached entry after its directory is removed from discovery.
  return text.replace(/<available_skills>\r?\n[\s\S]*?\r?\n<\/available_skills>/g, catalog =>
    catalog.replace(/^  <skill>\r?\n    <id>([a-z0-9-]+)<\/id>[\s\S]*?^  <\/skill>\r?\n/gm,
      (entry, id: string) => rejected.has(id) ? '' : entry));
}

export function allowedToolDefinitions(input: unknown, scope: RelayScope) {
  const names = new Set<string>();
  if (input === undefined) return { tools: undefined, names };
  if (!Array.isArray(input)) throw new Error('Invalid tool definitions');
  const tools = input.flatMap((item) => {
    const tool = objectRecord(item);
    const definition = objectRecord(tool?.function);
    const name = definition?.name;
    if (typeof name !== 'string' || !allowedModelTool(scope.permissions, name)) return [];
    const schema = objectRecord(definition?.parameters);
    if (scope.brokered?.(name)) {
      if (!scope.issue || !schema || !Object.hasOwn(objectRecord(schema.properties) ?? {}, transportField) ||
          !Array.isArray(schema.required) || !schema.required.includes(transportField)) throw new Error('Invalid broker tool schema');
    }
    names.add(name);
    if (name === delegateTool && schema && Object.hasOwn(schema, 'oneOf')) {
      // The Gateway rejects top-level composition. The broker still enforces both input modes.
      const { oneOf: _oneOf, ...parameters } = schema;
      return [{ ...tool, function: { ...definition, parameters } }];
    }
    if (name === 'skill' && scope.rejectedSkills?.size && typeof definition?.description === 'string') {
      return [{ ...tool, function: { ...definition, description: hideRejectedSkills(definition.description, scope.rejectedSkills) } }];
    }
    return [item];
  });
  return { tools, names };
}

type Call = { name?: string; id?: string; pieces: Record<string, unknown>[] };

export const refusedToolNote = 'OEP did not run the requested tool: it is not available in this conversation or its ' +
  'arguments could not be read. Answer without it, or try again in other words.';

/**
 * A completion whose tool calls the turn cannot run, rewritten as a short assistant note. The calls are dropped, never
 * executed, and the turn ends normally instead of failing (owner directive 2026-11-30: no legitimate turn is rejected).
 */
export function withoutToolCalls(frames: Record<string, unknown>[], note = refusedToolNote) {
  const template = frames.find(frame => typeof frame.id === 'string') ?? {};
  const stripped = frames.map(frame => !Array.isArray(frame.choices) ? frame : {
    ...frame, choices: frame.choices.map(choice => {
      const record = objectRecord(choice) ?? {};
      const delta = objectRecord(record.delta);
      const { tool_calls: _calls, function_call: _function, ...rest } = delta ?? {};
      return { ...record, ...(delta && { delta: rest }), ...(record.finish_reason != null && { finish_reason: null }) };
    }),
  });
  const base = { id: template.id ?? 'oep-relay', object: 'chat.completion.chunk', created: template.created ?? 0,
    model: template.model };
  return [...stripped, { ...base, choices: [{ index: 0, delta: { content: note }, finish_reason: null }] },
    { ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }];
}

export function authorizeToolCalls(frames: Record<string, unknown>[], allowed: Set<string>, scope: RelayScope) {
  const calls = new Map<string, Call>();
  for (const frame of frames) {
    if (!Array.isArray(frame.choices)) throw new Error('Invalid tool completion');
    for (const choice of frame.choices) {
      const delta = objectRecord(choice.delta);
      if (choice.message !== undefined || delta?.function_call !== undefined) throw new Error('Invalid tool completion');
      const chunks = delta?.tool_calls;
      if (chunks === undefined) continue;
      if (!Array.isArray(chunks)) throw new Error('Invalid tool completion');
      for (const item of chunks) {
        const chunk = objectRecord(item);
        const fn = objectRecord(chunk?.function);
        if (!chunk || !fn || !Number.isSafeInteger(chunk.index) || (chunk.index as number) < 0 ||
            chunk.type !== undefined && chunk.type !== 'function') throw new Error('Invalid tool completion');
        const key = `${choice.index}:${chunk.index}`;
        const call = calls.get(key) ?? { pieces: [] };
        if (chunk.id !== undefined || fn.name !== undefined) {
          if (call.pieces.length || typeof chunk.id !== 'string' || !chunk.id || typeof fn.name !== 'string') {
            throw new Error('Invalid tool call identity');
          }
          call.id = chunk.id;
          call.name = fn.name;
        }
        if (fn.arguments !== undefined && typeof fn.arguments !== 'string') throw new Error('Invalid tool arguments');
        call.pieces.push(fn);
        calls.set(key, call);
      }
    }
  }
  const ids = new Set<string>();
  const brokerCalls: { call: Call; args: Record<string, unknown>; id: string }[] = [];
  for (const call of calls.values()) {
    if (!call.id || !call.name || ids.has(call.id) || !allowed.has(call.name)) throw new Error('Tool not authorized');
    ids.add(call.id);
    const args = objectRecord(JSON.parse(call.pieces.map((part) => part.arguments ?? '').join('')));
    if (!args || containsTransport(args)) throw new Error('Invalid tool arguments');
    if (call.name === 'skill' && (typeof args.id !== 'string' || Object.keys(args).length !== 1 ||
      !scope.permissions.some(({ action, resource, effect }) => action === 'skill' && resource === args.id && effect === 'allow'))) {
      throw new Error('Skill not authorized');
    }
    if (scope.brokered?.(call.name)) {
      if (!scope.issue) throw new Error('Invalid broker tool arguments');
      brokerCalls.push({ call, args, id: call.id });
    }
  }
  for (const { call, args, id } of brokerCalls) {
    call.pieces[0].arguments = JSON.stringify({ ...args, [transportField]: scope.issue!(call.name!, id, args) });
    for (const piece of call.pieces.slice(1)) piece.arguments = '';
  }
}
