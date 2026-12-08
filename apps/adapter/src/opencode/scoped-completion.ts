import { allowedModelTool, delegateTool, runPluginAgentTool } from './permissions.ts';
import { pluginAgentDescription } from './subagent-tools.ts';
import type { Permission } from './permissions.ts';
import type { RejectedCall } from './tool-tickets.ts';
import { containsTransport, nonceMarker, objectRecord, transportField } from './tool-transport.ts';

export type RelayScope = { nonce: string; model: string; permissions: readonly Permission[]; live: () => boolean;
  rejectedSkills?: ReadonlySet<string>;
  /** The plugin agents oep_run_plugin_agent can run for this turn, read at every request. */
  pluginAgents?: () => readonly { id: string; description: string }[] | undefined;
  brokered?: (name: string) => boolean;
  issue?: (tool: string, callID: string, args: unknown) => string;
  reject?: (tool: string, callID: string, issue: RejectedCall['issue'], args: unknown, sent: Record<string, unknown>, bytes?: number) => string };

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
  const schemas = new Map<string, Record<string, unknown>>();
  if (input === undefined) return { tools: undefined, names, schemas };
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
    if (schema) schemas.set(name, schema);
    if (name === delegateTool && schema && Object.hasOwn(schema, 'oneOf')) {
      // The Gateway rejects top-level composition. The broker still enforces both input modes.
      const { oneOf: _oneOf, ...parameters } = schema;
      return [{ ...tool, function: { ...definition, parameters } }];
    }
    if (name === runPluginAgentTool && schema) {
      // Each agent runs only its own plugins' agents: list them, and accept only their names.
      const agents = scope.pluginAgents?.() ?? [];
      if (!agents.length) return [];
      const properties = objectRecord(schema.properties) ?? {};
      return [{ ...tool, function: { ...definition, description: pluginAgentDescription(agents),
        parameters: { ...schema, properties: { ...properties, agent: { ...objectRecord(properties.agent), enum: agents.map(({ id }) => id) } } } } }];
    }
    if (name === 'skill' && scope.rejectedSkills?.size && typeof definition?.description === 'string') {
      return [{ ...tool, function: { ...definition, description: hideRejectedSkills(definition.description, scope.rejectedSkills) } }];
    }
    return [item];
  });
  return { tools, names, schemas };
}

/**
 * Arguments that pass OpenCode's schema check for a call whose own arguments could not be read: the required fields with
 * empty values of their type. The call then reaches the broker, which answers with the reason and runs nothing.
 */
export function standInArguments(schema: Record<string, unknown> | undefined) {
  const properties = objectRecord(schema?.properties) ?? {};
  const required = Array.isArray(schema?.required) ? schema.required.filter(name => typeof name === 'string' && name !== transportField) : [];
  return Object.fromEntries(required.map(name => {
    const property = objectRecord(properties[name]) ?? {};
    const value = Array.isArray(property.enum) && property.enum.length ? property.enum[0]
      : property.type === 'boolean' ? false : property.type === 'integer' || property.type === 'number' ? Math.max(0, Number(property.minimum ?? 0))
      : property.type === 'object' ? {} : property.type === 'array' ? [] : 'x'.repeat(Math.max(0, Number(property.minLength ?? 0)));
    return [name, value];
  }));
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

/**
 * Checks the tool calls of a buffered completion before OpenCode sees them, and binds each OEP tool call to a ticket.
 * A call of an offered OEP tool whose arguments cannot be used (not JSON, cut off at the output limit, or not fitting the
 * tool) is kept with a rejection ticket: the broker answers it with the reason and runs nothing, so the model can correct
 * the call in the same turn. Anything else that is not allowed throws, and the relay drops the calls (withoutToolCalls).
 * Returns the number of rejected calls.
 */
export function authorizeToolCalls(frames: Record<string, unknown>[], allowed: Set<string>, scope: RelayScope,
  schemas: ReadonlyMap<string, Record<string, unknown>> = new Map()) {
  const calls = new Map<string, Call>();
  let truncated = false;
  for (const frame of frames) {
    if (!Array.isArray(frame.choices)) throw new Error('Invalid tool completion');
    for (const choice of frame.choices) {
      const delta = objectRecord(choice.delta);
      if (choice.message !== undefined || delta?.function_call !== undefined) throw new Error('Invalid tool completion');
      if (choice.finish_reason === 'length') truncated = true;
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
  const rejected: { call: Call; id: string; issue: RejectedCall['issue']; args?: unknown; bytes?: number }[] = [];
  for (const call of calls.values()) {
    if (!call.id || !call.name || ids.has(call.id) || !allowed.has(call.name)) throw new Error('Tool not authorized');
    ids.add(call.id);
    const brokered = scope.brokered?.(call.name) === true;
    const text = call.pieces.map((part) => part.arguments ?? '').join('');
    let parsed: unknown;
    let readable = true;
    // A tool without inputs may stream no argument text at all.
    try { parsed = text.trim() ? JSON.parse(text) : {}; }
    catch { readable = false; }
    const args = readable ? objectRecord(parsed) : undefined;
    if (args && containsTransport(args)) throw new Error('Invalid tool arguments');
    if (!args) {
      if (!brokered || !scope.reject) throw new Error('Invalid tool arguments');
      rejected.push({ call, id: call.id, issue: readable ? 'arguments-invalid' : truncated ? 'arguments-truncated' : 'arguments-unreadable',
        bytes: Buffer.byteLength(text) });
      continue;
    }
    if (call.name === 'skill' && (typeof args.id !== 'string' || Object.keys(args).length !== 1 ||
      !scope.permissions.some(({ action, resource, effect }) => action === 'skill' && resource === args.id && effect === 'allow'))) {
      throw new Error('Skill not authorized');
    }
    if (brokered) {
      if (!scope.issue) throw new Error('Invalid broker tool arguments');
      brokerCalls.push({ call, args, id: call.id });
    } else if (!text.trim()) call.pieces[0].arguments = '{}';
  }
  for (const { call, args, id } of brokerCalls) {
    let token: string;
    try { token = scope.issue!(call.name!, id, args); }
    catch (error) {
      // The arguments do not fit the tool (its own validation). Answer with the reason instead of dropping the turn.
      if (!scope.reject) throw error;
      rejected.push({ call, id, issue: 'arguments-invalid', args });
      continue;
    }
    call.pieces[0].arguments = JSON.stringify({ ...args, [transportField]: token });
    for (const piece of call.pieces.slice(1)) piece.arguments = '';
  }
  for (const { call, id, issue, args, bytes } of rejected) {
    // The model's own arguments when they are an object (OpenCode's schema check may answer first, which is also a
    // readable error), otherwise stand-in values so the call reaches the broker and its reason.
    const sent = objectRecord(args) ?? standInArguments(schemas.get(call.name!));
    call.pieces[0].arguments = JSON.stringify({ ...sent, [transportField]: scope.reject!(call.name!, id, issue, args, sent, bytes) });
    for (const piece of call.pieces.slice(1)) piece.arguments = '';
  }
  // A call cut off at the output limit is answered like any other call, so the turn goes on to the next model request.
  if (rejected.length && truncated) {
    for (const frame of frames) for (const choice of frame.choices as Record<string, unknown>[]) {
      if (choice.finish_reason === 'length') choice.finish_reason = 'tool_calls';
    }
  }
  return rejected.length;
}
