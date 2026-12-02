import assert from 'node:assert/strict';
import { test } from 'node:test';
import { delegationTools } from '../../apps/adapter/src/opencode/delegation-tools.ts';
import { brokerMcpName, delegateTool, knowledgeTool, sessionPermissions, statusTool } from '../../apps/adapter/src/opencode/permissions.ts';
import { rejectedToolResult, startBrokerMcp } from '../../apps/adapter/src/opencode/broker-mcp.ts';
import { discoverRemoteMcp } from '../../apps/adapter/src/opencode/remote-mcp-broker.ts';
import { allowedToolDefinitions, authorizeToolCalls, refusedToolNote, withoutToolCalls } from '../../apps/adapter/src/opencode/scoped-completion.ts';
import { builderTools } from '../../apps/adapter/src/runs/builder/build-tools.ts';
import { ToolTickets } from '../../apps/adapter/src/opencode/tool-tickets.ts';
import { nonceMarker, stripTransport, transportField } from '../../apps/adapter/src/opencode/tool-transport.ts';

const initial = { agentID: 'agent-a', workspaceID: 'workspace-a', origin: 'web', revision: 4,
  model: 'synthetic-model', name: 'Synthetic agent', workspaceName: 'Synthetic workspace',
  permissions: sessionPermissions({ agentID: 'agent-a', origin: 'web', status: true }) };
const identity = { sessionID: 'session-a', runID: 'run-a', scope: initial };

test('the broker returns a normal tool error for a throwing or unresponsive tool', { timeout: 5_000 }, async () => {
  const tickets = new ToolTickets();
  const remote = await discoverRemoteMcp([], text => text);
  const broker = await startBrokerMcp(tickets, { ...remote, timeout: 300 });
  const scope = { ...initial, permissions: sessionPermissions({ agentID: 'agent-a', origin: 'web', knowledge: true }) };
  const signal = new AbortController().signal;
  let stopped = false;
  const attempt = tickets.begin({ ...identity, scope }, signal, () => scope, async (_name, args, active) => {
    if (args.question === 'Throw') throw new Error('Synthetic exception details must stay local');
    active.addEventListener('abort', () => { stopped = true; });
    return new Promise(() => {});
  });
  try {
    for (const [question, code] of [['Throw', 'tool-execution-failed'], ['Wait', 'tool-execution-timeout']]) {
      const args = { question, vault: 'synthetic-vault' };
      const token = attempt.issue(knowledgeTool, 'call-' + question, args);
      const response = await fetch(broker.config.url, { method: 'POST', signal: AbortSignal.timeout(2_000),
        headers: { ...broker.config.headers, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1,
          method: 'tools/call', params: { name: knowledgeTool.slice(brokerMcpName.length + 1), arguments: { ...args, [transportField]: token } } }) });
      const body = await response.json();
      assert.equal(response.status, 200);
      assert.equal(body.result.isError, true);
      assert.equal(JSON.parse(body.result.content[0].text).error, code);
      assert.doesNotMatch(JSON.stringify(body), /Synthetic exception details|oep-ticket/);
    }
    assert.equal(stopped, true);
  } finally { attempt.close(); tickets.close(); await broker.close(); }
});

test('status tickets bind the launch, session, run, tool, call and arguments, and are consumed once', () => {
  const tickets = new ToolTickets();
  const attempt = tickets.begin(identity, new AbortController().signal, () => initial);
  const token = attempt.issue(statusTool, 'call-a', {});
  const args = { [transportField]: token };
  assert.throws(() => tickets.consume(statusTool, { [transportField]: 'oep-ticket-' + '0'.repeat(64) }));
  assert.throws(() => tickets.consume('oep_hidden', args));
  assert.throws(() => attempt.issue(statusTool, 'call-a', {}));
  for (const field of ['role', 'root', 'workspaceRoot', 'context', 'sessionId', 'agent_id', 'credential', 'apiKey', transportField]) {
    assert.throws(() => attempt.issue(statusTool, 'malformed-call', { [field]: 'synthetic' }));
    if (field !== transportField) assert.throws(() => tickets.consume(statusTool, { ...args, [field]: { nested: true } }));
  }
  const grant = tickets.consume(statusTool, args);
  assert.deepEqual(grant.args, {});
  assert.equal(grant.scope.name, initial.name);
  assert.equal(grant.scope.workspaceName, initial.workspaceName);
  assert.throws(() => tickets.consume(statusTool, args));
  const late = { [transportField]: attempt.issue(statusTool, 'late-call', {}) };
  attempt.close();
  assert.throws(() => tickets.consume(statusTool, late));
  assert.throws(() => attempt.issue(statusTool, 'after-end', {}));
  const next = tickets.begin({ ...identity, sessionID: 'session-b', runID: 'run-b' }, new AbortController().signal, () => initial);
  assert.ok(next.nonce !== attempt.nonce);
  assert.throws(() => tickets.consume(statusTool, late));
  next.close();
});

test('expiration, live scope changes, abort and restart invalidate unspent tickets', () => {
  let now = 0;
  const tickets = new ToolTickets(() => now, 10);
  const signal = new AbortController();
  let live = { ...initial };
  const attempt = tickets.begin(identity, signal.signal, () => live);
  const expired = { [transportField]: attempt.issue(statusTool, 'expiring', {}) };
  now = 10;
  assert.throws(() => tickets.consume(statusTool, expired), /expired/);
  const switched = { [transportField]: attempt.issue(statusTool, 'switching', {}) };
  live = { ...initial, workspaceID: 'workspace-b', revision: initial.revision + 1 };
  assert.throws(() => tickets.consume(statusTool, switched), /changed/);
  live = { ...initial };
  assert.throws(() => tickets.consume(statusTool, switched));
  const aborted = tickets.begin(identity, signal.signal, () => live);
  const prior = { [transportField]: aborted.issue(statusTool, 'aborting', {}) };
  signal.abort();
  assert.throws(() => tickets.consume(statusTool, prior));

  const restart = tickets.begin(identity, new AbortController().signal, () => live);
  const beforeRestart = { [transportField]: restart.issue(statusTool, 'restarting', {}) };
  tickets.close();
  assert.throws(() => tickets.consume(statusTool, beforeRestart));
  const relaunched = new ToolTickets();
  const relaunchedAttempt = relaunched.begin(identity, new AbortController().signal, () => live);
  assert.throws(() => relaunched.consume(statusTool, beforeRestart));
  relaunchedAttempt.close();
});

test('transport stripping removes the nonce, schema field, and structured tool arguments', () => {
  const nonce = 'f'.repeat(64);
  const token = 'oep-ticket-' + 'a'.repeat(64);
  assert.deepEqual(stripTransport({ text: 'Synthetic' + nonceMarker(nonce), arguments: JSON.stringify({ [transportField]: token, sample: 1 }),
    parameters: { properties: { [transportField]: {} }, required: [transportField] }, receipt: `Opaque ${token}` }), {
    text: 'Synthetic', arguments: '{"sample":1}', parameters: { properties: {}, required: [] }, receipt: 'Opaque [redacted]',
  });
});

test('Advertise a Gateway-compatible delegation schema and enforce both input modes locally', () => {
  const delegation = delegationTools[1];
  const permissions = sessionPermissions({ agentID: 'main', origin: 'web', delegation: true });
  const tickets = new ToolTickets();
  tickets.register(delegateTool, delegation.validate);
  const scope = { ...initial, agentID: 'main', permissions };
  const attempt = tickets.begin({ ...identity, scope }, new AbortController().signal, () => scope);
  try {
    const parameters = { type: 'object', properties: { ...delegation.properties, [transportField]: { type: 'string' } },
      required: [...delegation.required, transportField], additionalProperties: false, oneOf: delegation.oneOf };
    const definition = { type: 'function', function: { name: delegateTool, parameters } };
    const advertised = allowedToolDefinitions([definition], { nonce: attempt.nonce, model: scope.model, permissions,
      live: () => true, brokered: name => name === delegateTool, issue: attempt.issue });
    assert.deepEqual(advertised.tools, [{ type: 'function', function: { name: delegateTool, parameters: {
      type: 'object', properties: parameters.properties, required: parameters.required, additionalProperties: false,
    } } }]);
    assert.deepEqual(parameters.oneOf, [
      { required: ['task'], not: { required: ['publicInputId'] } },
      { required: ['publicInputId'], not: { anyOf: [{ required: ['task'] }, { required: ['attachmentIds'] }] } },
    ]);
    const native = { specialistId: 'synthetic-worker', task: 'Synthetic review', requestKey: 'native' };
    const external = { specialistId: 'external-codex-cli', publicInputId: '60d10cb8-4215-4c4a-9904-a9ed91c85432', requestKey: 'external' };
    assert.ok(attempt.issue(delegateTool, 'native-call', native));
    assert.ok(attempt.issue(delegateTool, 'external-call', external));
    assert.throws(() => attempt.issue(delegateTool, 'mixed-call', { ...external, task: native.task }));
  } finally { tickets.close(); }
});

test('a tool call the turn cannot run is dropped and the turn ends with a note instead of failing', () => {
  const frames = [
    { id: 'chunk', object: 'chat.completion.chunk', created: 1, model: 'synthetic', choices: [{ index: 0,
      delta: { role: 'assistant', content: 'Working on it.', tool_calls: [{ index: 0, id: 'call-1', type: 'function',
        function: { name: 'bash', arguments: '{"command":"whoami"}' } }] }, finish_reason: null }] },
    { id: 'chunk', object: 'chat.completion.chunk', created: 1, model: 'synthetic', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
  ];
  const rewritten = withoutToolCalls(frames);
  assert.doesNotMatch(JSON.stringify(rewritten), /tool_calls|whoami/);
  assert.equal(rewritten.flatMap(frame => (frame.choices as { delta?: { content?: string } }[]).map(choice => choice.delta?.content ?? ''))
    .join(''), 'Working on it.' + refusedToolNote);
  assert.deepEqual(rewritten.at(-1)?.choices, [{ index: 0, delta: {}, finish_reason: 'stop' }]);
  assert.equal(rewritten.filter(frame => (frame.choices as { finish_reason?: string }[]).some(choice => choice.finish_reason)).length, 1);
});

// Live acceptance A4 (1.0.32): a builder call whose arguments failed the tool's own validation was dropped and the turn ended
// with "OEP did not run the requested tool ... its arguments could not be read". Such a call now reaches the broker with a
// rejection ticket, the broker answers with the reason, and the model corrects the call in the same turn.
test('a call of an offered OEP tool with unusable arguments is answered with the reason instead of ending the turn', () => {
  const writeTool = builderTools.find(tool => tool.name === 'oep_build_write')!;
  const permissions = sessionPermissions({ agentID: 'main', origin: 'web', builder: true, status: true });
  const scope = { ...initial, agentID: 'main', permissions };
  const tickets = new ToolTickets();
  tickets.register(writeTool.name, writeTool.validate, writeTool.explain);
  const attempt = tickets.begin({ ...identity, scope }, new AbortController().signal, () => scope);
  const relay = { nonce: attempt.nonce, model: scope.model, permissions, live: () => true,
    brokered: (name: string) => tickets.brokered(name), issue: attempt.issue, reject: attempt.reject };
  const allowed = new Set([writeTool.name, statusTool, 'skill']);
  const schemas = new Map([[writeTool.name, { type: 'object', properties: { path: { type: 'string' }, append: { type: 'boolean' },
    [transportField]: { type: 'string' } }, required: ['path', transportField] }]]);
  const frames = (calls: { id: string; name: string; args: string }[], finish = 'tool_calls') => [
    { id: 'chunk', choices: [{ index: 0, delta: { role: 'assistant', content: '', tool_calls: calls.map((call, index) =>
      ({ index, id: call.id, type: 'function', function: { name: call.name, arguments: call.args.slice(0, 7) } })) }, finish_reason: null }] },
    ...calls.map((call, index) => ({ id: 'chunk', choices: [{ index: 0, delta: { tool_calls: [{ index, function: { arguments: call.args.slice(7) } }] },
      finish_reason: null }] })),
    { id: 'chunk', choices: [{ index: 0, delta: {}, finish_reason: finish }] },
  ] as Record<string, unknown>[];
  const sent = (rewritten: Record<string, unknown>[]) => {
    const calls = new Map<number, string>();
    for (const frame of rewritten) for (const choice of frame.choices as { delta?: { tool_calls?: { index: number; function: { arguments?: string } }[] } }[]) {
      for (const chunk of choice.delta?.tool_calls ?? []) calls.set(chunk.index, (calls.get(chunk.index) ?? '') + (chunk.function.arguments ?? ''));
    }
    return [...calls.values()].map(text => JSON.parse(text) as Record<string, unknown>);
  };
  try {
    // A builder write that passes kind together with build (the tool's own validation refuses it), next to a valid status call.
    const original = { build: '0d6c1c8e-6a52-4d6e-9f39-9a1b6e1d2c3f', kind: 'workflow', path: 'workflow.json', content: 'x' };
    const invalid = frames([{ id: 'call-write', name: writeTool.name, args: JSON.stringify(original) },
      { id: 'call-status', name: statusTool, args: '' }]);
    assert.equal(authorizeToolCalls(invalid, allowed, relay, schemas), 1);
    const [rejected, status] = sent(invalid);
    // The model's own arguments travel on, so OpenCode's schema check passes and the broker gives the reason.
    assert.deepEqual(Object.keys(rejected), [...Object.keys(original), transportField]);
    assert.deepEqual(Object.keys(status), [transportField]);
    assert.throws(() => tickets.consume(writeTool.name, { ...rejected, path: 'other.json' }), 'The ticket binds the arguments sent');
    const answer = tickets.consume(writeTool.name, rejected);
    assert.equal(answer.rejected?.issue, 'arguments-invalid');
    assert.match(answer.rejected?.detail ?? '', /leave out kind, name and revise/);
    assert.deepEqual(tickets.consume(statusTool, status).rejected, undefined);
    const result = rejectedToolResult(writeTool.name, answer.rejected!, { properties: { build: {}, path: {}, [transportField]: {} },
      required: ['path', transportField] });
    assert.equal(result.isError, true);
    assert.match(result.message, /^OEP did not run oep_build_write\. The arguments do not fit this tool\. To change an existing draft/);
    assert.match(result.message, /Fields: build, path\. Required: path\./);
    assert.doesNotMatch(result.message, new RegExp(transportField));

    // Arguments cut off at the output limit: answered as truncated, and the turn goes on to the next request.
    const cut = frames([{ id: 'call-cut', name: writeTool.name, args: '{"build":"0d6c1c8e-6a52-4d6e-9f39-9a1b6e1d2c3f","path":"workflow.json","content":"{\\"kind' }],
      'length');
    assert.equal(authorizeToolCalls(cut, allowed, relay, schemas), 1);
    // Unreadable arguments are replaced by stand-in values of the required fields, so OpenCode's schema check passes.
    assert.deepEqual(Object.keys(sent(cut)[0]), ['path', transportField]);
    assert.equal(sent(cut)[0].path, '');
    assert.equal(tickets.consume(writeTool.name, sent(cut)[0]).rejected?.issue, 'arguments-truncated');
    assert.equal((cut.at(-1)!.choices as { finish_reason: string }[])[0].finish_reason, 'tool_calls');
    assert.match(rejectedToolResult(writeTool.name, { issue: 'arguments-truncated' }).message, /append: true/);

    const unreadable = frames([{ id: 'call-garbled', name: writeTool.name, args: '{"path": workflow.json}' }]);
    assert.equal(authorizeToolCalls(unreadable, allowed, relay, schemas), 1);
    assert.equal(tickets.consume(writeTool.name, sent(unreadable)[0]).rejected?.issue, 'arguments-unreadable');

    // A tool the turn does not offer, a disallowed Skill and smuggled transport fields are still dropped.
    assert.throws(() => authorizeToolCalls(frames([{ id: 'call-bash', name: 'bash', args: '{"command":"whoami"}' }]), allowed, relay));
    assert.throws(() => authorizeToolCalls(frames([{ id: 'call-skill', name: 'skill', args: '{"id":"not-enabled"}' }]), allowed, relay));
    assert.throws(() => authorizeToolCalls(frames([{ id: 'call-smuggle', name: writeTool.name,
      args: JSON.stringify({ path: 'a.md', content: 'x', [transportField]: 'oep-ticket-' + '0'.repeat(64) }) }]), allowed, relay));
    // Without a reject hook (older callers) unusable arguments still drop the calls.
    assert.throws(() => authorizeToolCalls(frames([{ id: 'call-old', name: writeTool.name, args: '{"path": 1}' }]), allowed,
      { ...relay, reject: undefined }));
  } finally { tickets.close(); }
});

// Live A4 on 1.0.34: the model resent one oversized oep_build_write 51 times after the first cut-off answer.
test('the second cut-off call of a tool in a turn is answered with the exact size and the template or 8 KB parts', () => {
  const writeTool = builderTools.find(tool => tool.name === 'oep_build_write')!;
  const permissions = sessionPermissions({ agentID: 'main', origin: 'web', builder: true, status: true });
  const scope = { ...initial, agentID: 'main', permissions };
  const tickets = new ToolTickets();
  tickets.register(writeTool.name, writeTool.validate, writeTool.explain);
  const begin = () => {
    const attempt = tickets.begin({ ...identity, scope }, new AbortController().signal, () => scope);
    return { nonce: attempt.nonce, model: scope.model, permissions, live: () => true, close: attempt.close,
      brokered: (name: string) => tickets.brokered(name), issue: attempt.issue, reject: attempt.reject };
  };
  const allowed = new Set([writeTool.name, statusTool]);
  const schemas = new Map([[writeTool.name, { type: 'object', properties: { path: { type: 'string' }, [transportField]: { type: 'string' } },
    required: ['path', transportField] }]]);
  const args = '{"build":"0d6c1c8e-6a52-4d6e-9f39-9a1b6e1d2c3f","path":"workflow.json","content":"{\\"kind\\":\\"workflow\\",\\"steps\\":[';
  const cut = (id: string) => [
    { id: 'chunk', choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, id, type: 'function',
      function: { name: writeTool.name, arguments: args } }] }, finish_reason: null }] },
    { id: 'chunk', choices: [{ index: 0, delta: {}, finish_reason: 'length' }] },
  ] as Record<string, unknown>[];
  const answer = (relay: ReturnType<typeof begin>, id: string) => {
    const frames = cut(id);
    assert.equal(authorizeToolCalls(frames, allowed, relay, schemas), 1);
    const call = ((frames[0].choices as { delta: { tool_calls: { function: { arguments: string } }[] } }[])[0].delta.tool_calls[0]).function.arguments;
    const rejected = tickets.consume(writeTool.name, JSON.parse(call)).rejected!;
    return rejectedToolResult(writeTool.name, rejected);
  };
  try {
    const relay = begin();
    const bytes = Buffer.byteLength(args);
    const first = answer(relay, 'cut-1');
    assert.ok(first.message.includes(`cut off at the model output limit after ${bytes} bytes`), first.message);
    assert.match(first.message, /append: true[\s\S]*oep_build_from_template/);
    const second = answer(relay, 'cut-2');
    assert.equal(second.message, `OEP did not run oep_build_write: your call was cut at ${bytes} bytes; use oep_build_from_template or append parts ≤ 8 KB`);
    assert.equal(answer(relay, 'cut-3').message, second.message, 'every further repeat gets the same instruction');
    relay.close();
    // A new turn starts counting again.
    const next = begin();
    assert.doesNotMatch(answer(next, 'cut-4').message, /your call was cut at/);
    next.close();
    // Other tools get the same size, with a smaller call as the way out.
    assert.equal(rejectedToolResult('oep_file_write', { issue: 'arguments-truncated', bytes: 9000, repeat: 2 }).message,
      'OEP did not run oep_file_write: your call was cut at 9000 bytes; send a smaller call');
  } finally { tickets.close(); }
});
