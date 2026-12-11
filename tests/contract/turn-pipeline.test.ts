// Turn pipeline: phase timings, prompt size by part, on-demand tool groups, repeated lookups and permission reuse.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startGateway } from '../../apps/adapter/src/opencode/gateway.ts';
import type { GatewayTrace } from '../../apps/adapter/src/opencode/gateway.ts';
import { builderToolNames, delegateTool, delegationResultTool, knowledgeTool, listSpecialistsTool, pythonTool, samePermissions, statusTool, webSearchTool } from '../../apps/adapter/src/opencode/permissions.ts';
import { officeToolNames } from '../../apps/adapter/src/opencode/office-tools.ts';
import { outlookToolNames } from '../../apps/adapter/src/opencode/outlook-tools.ts';
import { teamsToolNames } from '../../apps/adapter/src/opencode/teams-tools.ts';
import { estimateTokens, promptParts } from '../../apps/adapter/src/opencode/prompt-size.ts';
import { compactSkillCatalog, toolUseGuidance, withheldGuidance, withheldTools } from '../../apps/adapter/src/opencode/tool-groups.ts';
import { historyLimitDefaults, turnMarker } from '../../apps/adapter/src/opencode/turn-limits.ts';
import { nonceMarker } from '../../apps/adapter/src/opencode/tool-transport.ts';
import { answerRepeats, repeatNote } from '../../apps/adapter/src/runs/tool-repeats.ts';
import { TurnClock } from '../../apps/adapter/src/runs/turn-timing.ts';

const skillCall = (id: string) => ({ role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'skill', arguments: JSON.stringify({ id }) } }] });

test('tool groups wait until the Skill is loaded, a group tool was used or the owner mentions the subject', () => {
  const plain = withheldTools([{ role: 'user', content: 'OK' }], 'OK');
  for (const name of [...builderToolNames, pythonTool, ...officeToolNames, 'oep_prepare_project']) assert.ok(plain.withheld.has(name), name);
  for (const name of [statusTool, 'oep_help_search', 'oep_help_read']) {
    assert.ok(plain.withheld.has(name));
    for (const question of ['How do I sign in?', 'MCP 要怎麼設定？', '模型錯誤', 'Marketplace']) {
      assert.ok(!withheldTools([], question).withheld.has(name), question);
    }
    const earlier = [{ role: 'assistant', tool_calls: [{ function: { name, arguments: '{}' } }] }];
    assert.ok(withheldTools(earlier, 'Thanks', new Set(['help'])).withheld.has(name));
  }
  assert.deepEqual(plain.groups.map(({ name }) => name), ['builder', 'python', 'office', 'outlook', 'teams', 'delegation', 'delegation-results', 'install', 'help']);
  // Outlook (owner decision 2026-12-10): offered when the owner's words are about mail or the calendar, never on a plain turn.
  for (const name of outlookToolNames) assert.ok(plain.withheld.has(name), name);
  for (const question of ['昨天誰寄信給我', '有沒有未讀的信件', '明天有什麼會議', 'Any unread e-mail from Alice?', 'My calendar tomorrow']) {
    assert.ok(!withheldTools([], question).withheld.has('oep_outlook_search'), question);
  }
  assert.ok(withheldTools([], 'Explain this function').withheld.has('oep_outlook_send'));
  // Teams (owner decision 2026-12-11): offered when the owner's words are about Teams chats, never on a plain turn.
  for (const name of teamsToolNames) assert.ok(plain.withheld.has(name), name);
  for (const question of ['Alice 昨天在 Teams 上說了什麼', '找會議聊天', 'What did Bob say on Teams?']) {
    assert.ok(!withheldTools([], question).withheld.has('oep_teams_read'), question);
  }
  assert.ok(withheldTools([], 'Explain this function').withheld.has('oep_teams_read'));
  // F7: listing specialists and delegating are offered when the owner's words are about delegation or other agents, or
  // when the chat service keeps the group (Main always, a project orchestrator once its conversation has delegations).
  for (const name of [listSpecialistsTool, delegateTool]) assert.ok(plain.withheld.has(name), name);
  // The colleague's request of 2026-12-07 and other sub-agent wordings count as well.
  for (const text of ['Delegate the tests to a specialist', 'Ask Claude Code to write the tests', 'Let the helpers split the work',
    '請交辦給其他智能體', '讓幫手寫測試', '你可以開一個codex sub agent把目前的程式轉成OEP可以用的plugin', 'Open a sub agent',
    'Start a subagent', '開一個子智能體', '委派這件工作']) {
    assert.ok(!withheldTools([], text).withheld.has(delegateTool), text);
  }
  assert.ok(withheldTools([], 'Explain this function').withheld.has(delegateTool));
  assert.ok(!withheldTools([{ role: 'user', content: 'OK' }], 'OK', new Set(['delegation'])).withheld.has(listSpecialistsTool));
  // Reading a delegation's result again is offered while the conversation has a finished delegation (the chat service
  // keeps the group then), after the tool was used, or when the owner's words are about a delegation. A plain turn
  // does not carry its definition.
  assert.ok(plain.withheld.has(delegationResultTool));
  assert.ok(!withheldTools([{ role: 'user', content: 'OK' }], 'OK', new Set(['delegation-results'])).withheld.has(delegationResultTool));
  assert.ok(!withheldTools([], '上次交辦的結果是什麼？').withheld.has(delegationResultTool));
  assert.ok(!withheldTools([{ role: 'assistant', tool_calls: [{ function: { name: delegationResultTool, arguments: '{}' } }] }], 'OK')
    .withheld.has(delegationResultTool));

  const building = withheldTools([], 'Build a Workflow from this SOP');
  assert.ok(!building.withheld.has('oep_build_write'), 'builder offered by the owner words');
  assert.ok(!building.withheld.has(pythonTool), 'sandbox Python comes with the builder group');
  assert.ok(building.withheld.has(officeToolNames[0]));

  const loaded = withheldTools([skillCall('oep-office-automation')], 'continue');
  assert.ok(!loaded.withheld.has(officeToolNames[0]), 'the loaded Skill offers its tools');
  const invoked = withheldTools([{ role: 'user', content: '<skill_content name="oep-log-analyzer">\n# Skill' }], 'go on');
  assert.ok(!invoked.withheld.has(pythonTool), 'a Skill the owner invoked directly offers its tools');
  const used = withheldTools([{ role: 'assistant', content: '', tool_calls: [{ function: { name: 'oep_build_check', arguments: '{"build":"x"}' } }] }], 'Thanks.');
  assert.ok(!used.withheld.has('oep_build_trial'), 'a group used earlier in the conversation stays offered');
  assert.ok(withheldTools([], '請幫我把這份 Excel 檔整理成表格').withheld.size < plain.withheld.size);
  assert.ok(plain.withheld.has('oep_prepare_application_install'));
  for (const request of ['幫我安裝這個應用程式', '幫我安裝這個外掛', 'Install Synthetic.oepapp']) {
    assert.ok(!withheldTools([], request).withheld.has('oep_prepare_application_install'), request);
  }
  assert.deepEqual(used.engaged, ['builder']);
  assert.deepEqual(building.engaged, [], 'words alone do not engage a group');
  const later = withheldTools([{ role: 'user', content: 'Trial the draft with my mapping.' }], 'Trial the draft with my mapping.', new Set(['builder']));
  assert.ok(!later.withheld.has('oep_build_trial'), 'a group engaged in an earlier turn stays offered after its calls left the history');

  const offered = new Set([...builderToolNames, pythonTool]);
  const hint = withheldGuidance(plain.groups, offered);
  assert.match(hint, /oep-workflow-builder or oep-skill-creator Skill/);
  assert.doesNotMatch(hint, /Office/, 'groups the assistant cannot use are not mentioned');
  assert.equal(withheldGuidance(plain.groups, new Set()), '');
});

test('the Skill catalog drops repeated names and cuts very long descriptions at a sentence', () => {
  const long = 'Browse public websites in a dedicated browser. ' + 'Use when a page must be operated. '.repeat(8) + '中文說明。'.repeat(30);
  const catalog = `<available_skills>\n  <skill>\n    <id>agent-browser</id>\n    <name>agent-browser</name>\n    <description>${long}</description>\n  </skill>\n</available_skills>`;
  const compact = compactSkillCatalog('Intro <name>kept</name>\n' + catalog);
  assert.ok(compact.startsWith('Intro <name>kept</name>'), 'text outside the catalog is unchanged');
  assert.doesNotMatch(compact, /<name>agent-browser<\/name>/);
  const description = /<description>(.*)<\/description>/s.exec(compact)![1];
  assert.ok(description.length <= 300 && description.endsWith('.'), description);
  assert.ok(compact.length < catalog.length);
});

test('tool use guidance prefers granted knowledge before the web and sets no limit', () => {
  const both = toolUseGuidance({ knowledge: true, web: true });
  assert.match(both, /oep_knowledge_ask\) first/);
  assert.match(both, /together in one response/);
  assert.doesNotMatch(toolUseGuidance({ knowledge: false, web: true }), /knowledge/);
  assert.doesNotMatch(both, /\blimit|at most|maximum/i);
});

test('an identical repeated lookup is answered from its first result; actions always run again', async () => {
  const ran: string[] = [];
  const run = answerRepeats(async (name: string, args: Record<string, unknown>) => { ran.push(name); return { name, args }; });
  const signal = new AbortController().signal;
  const first = await run(webSearchTool, { query: 'weather', max_results: 5 }, signal);
  const again = await run(webSearchTool, { max_results: 5, query: 'weather' }, signal) as Record<string, unknown>;
  assert.equal(again.repeated, repeatNote);
  assert.deepEqual({ ...again, repeated: undefined }, { ...first, repeated: undefined });
  await run(webSearchTool, { query: 'other' }, signal);
  await Promise.all([run(knowledgeTool, { question: 'q' }, signal), run(knowledgeTool, { question: 'q' }, signal)]);
  await run('oep_browser', { action: 'snapshot' }, signal);
  await run('oep_browser', { action: 'snapshot' }, signal);
  assert.deepEqual(ran, [webSearchTool, webSearchTool, knowledgeTool, 'oep_browser', 'oep_browser']);

  // A delegation changes what the specialist listing reports: the listing after it runs again.
  ran.length = 0;
  await run(listSpecialistsTool, {}, signal);
  assert.equal((await run(listSpecialistsTool, {}, signal) as Record<string, unknown>).repeated, repeatNote);
  await run(delegateTool, { specialistId: 'synthetic', task: 'x', requestKey: 'k' }, signal);
  assert.equal((await run(listSpecialistsTool, {}, signal) as Record<string, unknown>).repeated, undefined);
  assert.deepEqual(ran, [listSpecialistsTool, delegateTool, listSpecialistsTool]);

  let attempts = 0;
  const flaky = answerRepeats(async () => { if (attempts++ === 0) throw new Error('synthetic failure'); return { ok: true }; });
  await assert.rejects(flaky(webSearchTool, { query: 'x' }, signal));
  assert.deepEqual(await flaky(webSearchTool, { query: 'x' }, signal), { ok: true }, 'a failed lookup may be tried again');
});

test('the turn clock records phases, tool outcomes and overhead outside model and tool time', async () => {
  const clock = new TurnClock(Date.now() - 50);
  clock.mark('prepare');
  const run = clock.time(answerRepeats(async (name: string) => {
    await new Promise(resolve => setTimeout(resolve, 20));
    return name === 'oep_fail' ? { isError: true } : { ok: true };
  }));
  const signal = new AbortController().signal;
  await run(webSearchTool, {}, signal);
  await run(webSearchTool, {}, signal);
  await run('oep_fail', {}, signal);
  clock.mark('loop');
  const calls: GatewayTrace[] = [{ request: 1, status: 200, upstreamStatus: 200, elapsedMs: 30, firstByteMs: 10,
    prompt: { system: 1, tools: 2, toolCount: 1, history: 0, turn: 1, attachments: 0, total: 4 } }];
  const timing = clock.summary(calls);
  assert.ok(timing.queueMs >= 50);
  assert.deepEqual(Object.keys(timing.phases), ['prepare', 'loop']);
  assert.deepEqual(timing.tools.map(({ name, outcome }) => [name, outcome]),
    [[webSearchTool, 'ok'], [webSearchTool, 'repeated'], ['oep_fail', 'error']]);
  assert.equal(timing.modelCalls, 1);
  assert.equal(timing.firstTokenMs, 10);
  assert.equal(timing.prompt?.total, 4);
  assert.equal(timing.overheadMs, Math.max(0, timing.totalMs - timing.modelMs - timing.toolMs));
  assert.equal(JSON.stringify(timing).includes('weather'), false);
});

test('prompt size is split by part without keeping content', () => {
  const parts = promptParts({
    tools: [{ type: 'function', function: { name: 'a', description: 'x'.repeat(400) } }],
    messages: [{ role: 'system', content: 's'.repeat(400) }, { role: 'user', content: 'earlier' }, { role: 'assistant', content: 'reply' },
      { role: 'user', content: [{ type: 'text', text: '目前' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }] },
      { role: 'tool', content: 'result' }],
  });
  assert.equal(parts.toolCount, 1);
  assert.equal(parts.system, 100);
  assert.ok(parts.tools > 100);
  assert.equal(parts.history, estimateTokens('earlier') + estimateTokens('reply'));
  assert.equal(parts.turn, estimateTokens('目前') + estimateTokens('result'));
  assert.ok(parts.attachments > 0);
  assert.equal(parts.total, parts.system + parts.tools + parts.history + parts.turn + parts.attachments);
});

test('the permission update is skipped only for the identical rule set', () => {
  const rules = [{ action: '*', resource: '*', effect: 'deny' }, { action: statusTool, resource: '*', effect: 'allow' }] as const;
  assert.equal(samePermissions(rules.map(rule => ({ ...rule })), rules), true);
  assert.equal(samePermissions([...rules].reverse(), rules), false);
  assert.equal(samePermissions(rules.slice(0, 1), rules), false);
  assert.equal(samePermissions(undefined, rules), false);
  assert.equal(samePermissions([rules[0], { ...rules[1], effect: 'deny' }], rules), false);
});

test('the relay sends only the needed tool groups and records prompt size and first-byte time', async () => {
  const forwarded: { tools?: { function: { name: string } }[]; messages: { role: string; content: string }[] }[] = [];
  const traces: GatewayTrace[] = [];
  const relay = await startGateway({ url: 'http://example.invalid/v1', key: 'synthetic-relay-groups', alias: 'synthetic-model', trace: trace => traces.push(trace),
    fetch: async (_url, init) => {
      forwarded.push(JSON.parse(String(init?.body)));
      return Response.json({ choices: [{ message: { content: 'Synthetic answer' } }] });
    } });
  try {
    const marker = turnMarker('synthetic-groups');
    relay.setTurnBoundary({ marker, limits: historyLimitDefaults, signal: new AbortController().signal, toolGuidance: 'Synthetic tool guidance.',
      scope: { nonce: 'n', model: 'synthetic-model', permissions: [{ action: '*', resource: '*', effect: 'allow' }], live: () => true } });
    const tool = (name: string) => ({ type: 'function', function: { name, parameters: { type: 'object', properties: {} } } });
    const tools = [statusTool, 'skill', 'oep_build_write', pythonTool, officeToolNames[0], 'oep_prepare_project'].map(tool);
    const system = { role: 'system', content: 'Agent.\n<available_skills>\n  <skill>\n    <id>oep-workflow-builder</id>\n    <name>oep-workflow-builder</name>\n    <description>Build.</description>\n  </skill>\n</available_skills>' };
    const submit = (text: string, history: object[] = []) => fetch(relay.baseURL + '/chat/completions', {
      method: 'POST', headers: { authorization: 'Bearer ' + relay.key },
      // OEP's appended context mentions Workflows on every turn; only the owner's words before the marker count.
      body: JSON.stringify({ model: 'synthetic-model', tools, messages: [system, ...history, { role: 'user', content: text + marker + 'Workflows authorized for this assistant' }] }),
    });
    assert.equal((await submit('OK')).status, 200);
    assert.deepEqual(forwarded[0].tools?.map(({ function: fn }) => fn.name), ['skill']);
    assert.match(forwarded[0].messages[0].content, /Synthetic tool guidance\./);
    assert.match(forwarded[0].messages[0].content, /load the oep-workflow-builder or oep-skill-creator Skill/);
    assert.doesNotMatch(forwarded[0].messages[0].content, /<name>oep-workflow-builder<\/name>/);
    assert.equal((await submit('Build a Workflow for this')).status, 200);
    assert.deepEqual(forwarded[1].tools?.map(({ function: fn }) => fn.name), ['skill', 'oep_build_write', pythonTool, 'oep_prepare_project']);
    assert.equal((await submit('continue', [{ role: 'user', content: 'earlier' }, skillCall('oep-office-automation'),
      { role: 'tool', tool_call_id: 'c1', content: 'loaded' }, { role: 'assistant', content: 'Ready.' }])).status, 200);
    assert.ok(forwarded[2].tools?.some(({ function: fn }) => fn.name === officeToolNames[0]));
    assert.equal(traces.length, 3);
    assert.equal(traces[0].prompt?.toolCount, 1);
    assert.ok(traces[0].prompt!.system > 0 && traces[0].prompt!.turn > 0);
    assert.ok(traces[0].prompt!.tools < traces[1].prompt!.tools, 'the first request is smaller');
    assert.equal(typeof traces[0].firstByteMs, 'number');
  } finally { await relay.close(); }
});

test('a genuine user message after the scoped prompt still requires its own turn boundary', async () => {
  const trace: GatewayTrace[] = [];
  const relay = await startGateway({ url: 'http://example.invalid/v1', key: 'synthetic-relay', alias: 'synthetic-model', scoped: true,
    trace: call => trace.push(call), fetch: async () => assert.fail('unscoped prompt reached the model') });
  try {
    const marker = turnMarker('first');
    const nonce = 'synthetic-nonce';
    relay.setTurnBoundary({ marker, limits: historyLimitDefaults, signal: new AbortController().signal,
      scope: { nonce, model: 'synthetic-model', permissions: [], live: () => true } });
    const result = await fetch(relay.baseURL + '/chat/completions', {
      method: 'POST', headers: { authorization: 'Bearer ' + relay.key },
      body: JSON.stringify({ model: 'synthetic-model', stream: true, messages: [
        { role: 'user', content: 'First prompt' + marker + nonceMarker(nonce) },
        { role: 'user', content: 'A separate prompt' },
      ] }),
    });
    assert.equal(result.status, 409);
    assert.equal(trace[0].issue, 'scope-nonce');
  } finally { await relay.close(); }
});
