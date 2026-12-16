import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { unzipSync, zipSync } from 'fflate';
import { buildHelp, mergeHelp, publicHelp, readHelpTopics } from '../../scripts/help/build-help.mjs';
import { companyHelpZip } from '../../scripts/release/company-help.mjs';
import { helpPath } from '../../apps/adapter/src/help/format.ts';
import { cursorHelpCommands } from '../../apps/adapter/src/help/cursor-profile.ts';
import { searchHelp } from '../../apps/adapter/src/help/index.ts';
import { helpGatewayProbe, helpStatus } from '../../apps/adapter/src/help/status.ts';
import { helpGuidance, helpReadTool, helpSearchTool, helpTools, OepHelp } from '../../apps/adapter/src/help/tools.ts';
import { startHelperHelp } from '../../apps/adapter/src/help/helper-mcp.ts';
import { cliArgs } from '../../apps/adapter/src/runs/external-cli.ts';
import { Doctor } from '../../apps/adapter/src/runs/doctor.ts';
import { knowledgeTool, sessionPermissions } from '../../apps/adapter/src/opencode/permissions.ts';
import { startGateway } from '../../apps/adapter/src/opencode/gateway.ts';
import { knowledgeFirst } from '../../apps/adapter/src/opencode/knowledge-first.ts';
import { historyLimitDefaults, turnMarker } from '../../apps/adapter/src/opencode/turn-limits.ts';
import { toolUseGuidance } from '../../apps/adapter/src/opencode/tool-groups.ts';
import { webGuidance } from '../../apps/adapter/src/opencode/web-tools.ts';

const build = () => buildHelp('1.0.48');
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

test('builds deterministic help and detects missing UI labels in either translation', () => {
  const first = build();
  assert.equal(JSON.stringify(first), JSON.stringify(build()));
  assert.equal(first.edition, 'public');
  const mcp = first.topics.find(topic => topic.id === 'mcp')!;
  assert.ok(mcp.paths['zh-TW'][0].startsWith('能力 → MCP → 新增伺服器'));
  assert.ok(mcp.paths.en[0].startsWith('Capabilities → MCP → '));
  const folder = mkdtempSync(join(resolve(process.env.OEP_DATA_DIR!), 'help-drift-'));
  try {
    cpSync(publicHelp, folder, { recursive: true });
    const file = join(folder, 'usage', 'mcp.md');
    writeFileSync(file, readFileSync(file, 'utf8').replace('ui.add-server', 'ui.missing-drift-fixture'));
    assert.throws(() => buildHelp('1.0.44', folder), /Unknown or parameterized en UI label/);
    writeFileSync(file, readFileSync(file, 'utf8').replace('ui.missing-drift-fixture', 'server.proposal.request_expired'));
    assert.throws(() => buildHelp('1.0.44', folder), /UI label is not used in apps\/web/);
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

test('every GUI layout anchor maps to a bilingual public help topic', () => {
  const layout = readFileSync(new URL('../../docs/GUI_LAYOUT.md', import.meta.url), 'utf8');
  const anchors = new Set(Array.from(layout.matchAll(/<!--\s*(ui:[a-z0-9-]+)\s*-->/g), ([, anchor]) => anchor));
  assert.ok(anchors.size > 0);
  const covered = new Set(build().topics.flatMap(topic => topic.anchors ?? []));
  assert.deepEqual([...anchors].filter(anchor => !covered.has(anchor)), [], 'GUI anchors missing public help');
  assert.deepEqual([...covered].filter(anchor => !anchors.has(anchor)), [], 'help references unknown GUI anchors');
});

for (const { agentID, origin, question, path, lang } of [
  { agentID: 'main', origin: 'web', question: '在設定中的整合是幹嘛用的，為什麼跟atlas有關', path: '設定 → 整合', lang: 'zh-TW' },
  { agentID: 'project-specialist', origin: 'delegation', question: 'What are Integrations for, and what does Atlas have to do with it?',
    path: 'Settings → Integrations', lang: 'en' },
] as const) {
  test(`${agentID} sends the ${lang} Integrations question to OEP help before domain knowledge`, async () => {
    const help = new OepHelp(build(), async () => ({}));
    const marker = turnMarker(agentID);
    const permissions = sessionPermissions({ agentID, origin, help: true, knowledge: true, webSearch: true });
    const guidance = knowledgeFirst([{ id: 'synthetic-vault', title: 'Synthetic product knowledge' }], true);
    const calls: string[] = [];
    const relay = await startGateway({ url: 'https://example.invalid/v1', key: 'synthetic-help-relay', alias: 'synthetic', trace: () => {},
      fetch: async (_url, init) => {
        const { messages, tools } = JSON.parse(String(init?.body));
        const system = messages[0].content;
        assert.ok(system.includes(helpGuidance));
        assert.ok(system.includes(`OEP UI label match: ${path} (help topic settings-integrations)`));
        assert.match(system, /For domain questions, ask the granted knowledge base/);
        assert.ok(messages[1].content.includes(guidance));
        assert.ok(tools.some(({ function: tool }: { function: { name: string } }) => tool.name === knowledgeTool));
        const result = messages.find(({ role }: { role: string }) => role === 'tool');
        if (result) return Response.json({ choices: [{ message: { content: JSON.parse(result.content).topics[0].paths[lang][0] } }] });
        const first = helpSearchTool;
        assert.ok(tools.some(({ function: tool }: { function: { name: string } }) => tool.name === first));
        return Response.json({ choices: [{ message: { tool_calls: [{ id: 'help', type: 'function',
          function: { name: first, arguments: JSON.stringify({ query: question }) } }] } }] });
      } });
    try {
      relay.setTurnBoundary({ marker, limits: historyLimitDefaults, signal: new AbortController().signal,
        helpForText: text => help.uiGuidance(text), toolGuidance: toolUseGuidance({ knowledge: true, web: true }),
        webGuidance: webGuidance(true, true, true, false, true),
        scope: { nonce: 'synthetic', model: 'synthetic', permissions, live: () => true } });
      const tools = [helpSearchTool, helpReadTool, knowledgeTool].map(name => ({ type: 'function', function: { name } }));
      const messages: object[] = [{ role: 'system', content: 'Assistant.' }, { role: 'user', content: question + marker + guidance }];
      const submit = async () => {
        const response = await fetch(relay.baseURL + '/chat/completions', { method: 'POST',
          headers: { authorization: 'Bearer ' + relay.key }, body: JSON.stringify({ model: 'synthetic', tools, messages }) });
        assert.equal(response.status, 200);
        return (await response.json()).choices[0].message;
      };
      const first = await submit();
      const { id, function: call } = first.tool_calls[0];
      calls.push(call.name);
      // The domain tool would abstain for the OEP UI question, as in the owner report.
      const result = call.name === knowledgeTool ? { state: 'abstain', reason: 'no-evidence' }
        : await help.invoke(call.name, JSON.parse(call.arguments));
      assert.deepEqual(calls, [helpSearchTool]);
      const search = result as ReturnType<typeof searchHelp>;
      assert.equal(search.topics?.[0].id, 'settings-integrations');
      assert.match(search.topics[0].snippet, /Atlas/);
      messages.push({ role: 'assistant', ...first }, { role: 'tool', tool_call_id: id, content: JSON.stringify(result) });
      assert.equal((await submit()).content, path);
    } finally { await relay.close(); }
  });
}

test('a help search with no matching topic reports what it searched', () => {
  const bundle = build();
  const query = 'quuxzzzzx';
  assert.deepEqual(searchHelp(bundle, query, 'en'), { release: bundle.release, edition: 'public',
    searched: { source: 'OEP help', query, lang: 'en' }, topics: [] });
  const help = new OepHelp(bundle, async () => ({}));
  assert.equal(help.uiGuidance('How does reintegrationsomething work?'), '');
  assert.match(help.uiGuidance('Atlas URL'), /settings-integrations/);
  assert.match(help.uiGuidance('What is the Knowledge Base for?'), /more than one help topic/);
});

test('questions in the old plugin words still find the renamed Application topics', () => {
  const bundle = build();
  for (const [id, zh, en] of [
    ['applications', '外掛有什麼用？要怎麼安裝？', 'What do plugins do and how do I install them?'],
    ['application-development', '如何開發外掛？', 'How do I develop a plugin?'],
  ]) {
    for (const [query, lang] of [[zh, 'zh-TW'], [en, 'en']] as const) {
      const result = searchHelp(bundle, query, lang);
      assert.ok(result.topics?.some(topic => topic.id === id && topic.snippet), query);
    }
  }
});

test('top three help results include the target for all eight owner questions in both languages', () => {
  const bundle = build();
  const questions = [
    ['diagnose-oep', 'OEP 無法通過檢查，怎麼診斷？', 'How do I diagnose why OEP cannot pass the check?'],
    ['mcp', 'MCP 要怎麼設定本機 exe 工具？', 'How do I set up MCP for a local exe tool?'],
    ['multiple-agents', '怎麼開啟專案讓多個智能體用不同模型一起完成小程式？', 'How do I open a project and have multiple agents with different models finish a small program?'],
    ['applications', '應用程式有什麼用？要怎麼安裝？', 'What do Applications do and how do I install them?'],
    ['application-development', '如何開發應用程式？', 'How do I develop an Application?'],
    ['marketplace-login', '怎麼登入市集？', 'How do I log in to Marketplace?'],
    ['marketplace-publish', '怎麼在市集發布？', 'How do I publish something to Marketplace?'],
    ['marketplace-install', '怎麼從市集安裝？', 'How do I install from Marketplace?'],
  ];
  for (const [id, zh, en] of questions) {
    for (const [query, lang] of [[zh, 'zh-TW'], [en, 'en']] as const) {
      const result = searchHelp(bundle, query, lang);
      assert.ok(result.topics?.some(topic => topic.id === id && topic.snippet), query);
    }
  }
});

test('a company installer payload alone merges private topics and updates integrity records', () => {
  const bundle = build();
  const fixture = readHelpTopics(resolve('tests/fixtures/company-help'), 'company');
  const bytes = Buffer.from(JSON.stringify(bundle));
  const marker = 'OEP-HELP-EDITION-FIXTURE';
  const manifestPath = 'config/release.manifest.json';
  const manifest = { version: bundle.release, files: [{ path: helpPath, sha256: sha(bytes), size: bytes.length }] };
  const zip = zipSync({ [helpPath]: bytes, [manifestPath]: Buffer.from(JSON.stringify(manifest)) });
  const original = zip.slice();
  const company = companyHelpZip(zip, fixture);
  assert.deepEqual(zip, original);
  assert.doesNotMatch(Buffer.from(unzipSync(zip)[helpPath]).toString(), new RegExp(marker));
  const files = unzipSync(company.zip);
  const help = JSON.parse(Buffer.from(files[helpPath]).toString());
  assert.equal(help.edition, 'company');
  assert.equal(help.topics.find(({ id }: { id: string }) => id === fixture[0].id).edition, 'company');
  assert.match(Buffer.from(files[helpPath]).toString(), new RegExp(marker));
  assert.equal(help.topics.length, bundle.topics.length + 1);
  assert.equal(sha(files[manifestPath]), company.manifestSha256);
  assert.deepEqual(JSON.parse(Buffer.from(files[manifestPath]).toString()).files[0],
    { path: helpPath, sha256: sha(files[helpPath]), size: files[helpPath].length });
  assert.throws(() => companyHelpZip(zip, [{ ...fixture[0], id: bundle.topics[0].id }]), /Duplicate/);
});

test('status observes gateway changes and only returns allowlisted health data', async () => {
  const privateValue = 'https://private.example.invalid/api/token-fixture';
  const doctor = new Doctor();
  doctor.observe('gateway', { status: 'ok', values: { builtinState: 'serving' } });
  doctor.observe('versions', { status: 'ok', values: { oep: '1.0.18' } });
  doctor.setItem('helpers', 'claude', () => ({ values: { provider: 'claude_code', active: true,
    installation: 'detected', login: 'signedIn', account: privateValue, key: privateValue } }));
  doctor.setItem('helpers', 'codex', () => ({ values: { provider: 'codex_cli', installation: privateValue, login: privateValue } }));
  let serving = false;
  const gateway = { installed: () => true, quickStatus: async () => ({
    raw: { ok: true, token: privateValue }, operation: 1,
    view: { state: serving ? 'serving' as const : 'stopped' as const, installed: true, ours: true, managed: true, configured: true,
      upstreamConfigured: true, port: 4000, tokenDays: 2, tokenExpired: false, tokenPresent: true, allowLan: false, autostart: false,
      firewallRule: 'unknown' as const, lastTest: null, refreshError: serving ? privateValue : 'no_kerberos_ticket',
      issue: serving ? null : { code: 'not-running' as const }, upstream: privateValue },
  }) };
  let now = 0;
  const inputs = { doctor, probe: helpGatewayProbe(gateway, () => now), selected: true, configured: true, projects: 2, version: '1.0.44',
    recent: [privateValue, 'turn-not-sent', 'project-file-denied'], jobHelper: 'unavailable' as const };
  const stopped = await helpStatus(inputs);
  assert.equal(stopped.gateway.state, 'stopped');
  assert.equal(stopped.gateway.issueCode, 'not-running');
  assert.equal(stopped.jobHelper, 'unavailable');
  assert.deepEqual(stopped.recentErrorCodes, ['no_kerberos_ticket', 'not-running', 'turn-not-sent', 'project-file-denied']);
  assert.deepEqual(stopped.helpers, [
    { provider: 'claude_code', installation: 'detected', enabled: true, signIn: 'signedIn' },
    { provider: 'codex_cli', installation: 'unknown', enabled: false, signIn: 'unknown' },
  ]);
  serving = true;
  assert.equal((await helpStatus(inputs)).gateway.state, 'stopped');
  now += 20_000;
  const ready = await helpStatus(inputs);
  assert.equal(ready.gateway.state, 'serving');
  assert.equal(ready.gateway.signedIn, true);
  for (const state of [stopped, ready]) {
    assert.doesNotMatch(JSON.stringify(state), /private\.example|token-fixture|account|4000/);
    assert.equal(state.version, '1.0.44');
    assert.equal(state.projects, 2);
  }
});

test('Gateway help shares probes and skips unselected or uninstalled gateways', async () => {
  let installed = false;
  let calls = 0;
  let now = 0;
  const inFlight = Promise.withResolvers<never>();
  const probe = helpGatewayProbe({ installed: () => installed, quickStatus: () => (++calls, inFlight.promise) }, () => now);
  assert.equal(await probe(true), undefined);
  installed = true;
  assert.equal(await probe(false), undefined);
  assert.equal(calls, 0);
  const requests = [probe(true), probe(true)];
  await probe(false);
  requests.push(probe(true));
  assert.equal(calls, 1);
  inFlight.reject(new Error('Synthetic probe failed'));
  assert.deepEqual(await Promise.all(requests), [undefined, undefined, undefined]);
  await probe(true);
  assert.equal(calls, 1);
  now += 20_000;
  await probe(true);
  assert.equal(calls, 2);
  await probe(false);
  await probe(true);
  assert.equal(calls, 3);
});

test('baseline lookups are granted to new assistants', () => {
  for (const origin of ['web', 'channel', 'delegation', 'schedule'] as const) {
    const permissions = sessionPermissions({ origin, agentID: 'new-assistant', help: true });
    assert.deepEqual(permissions.filter(({ effect }) => effect === 'allow').slice(0, 3).map(({ action }) => action),
      helpTools.map(({ name }) => name));
  }
});

test('Gemini, Antigravity and Copilot receive public OEP help through the prompt with MCP disabled', async () => {
  const bundle = mergeHelp(build(), readHelpTopics(resolve('tests/fixtures/company-help'), 'company'));
  const help = new OepHelp(bundle, async () => ({ gateway: { source: 'unconfigured', issueCode: 'unconfigured' } }));
  const signal = new AbortController().signal;
  const root = resolve(process.env.OEP_DATA_DIR!);
  for (const provider of ['gemini_cli', 'antigravity_cli', 'copilot_cli'] as const) {
    const session = await startHelperHelp(help, provider, root, signal, undefined, 'Where is Settings Integrations?');
    assert.deepEqual(session?.args, []);
    assert.deepEqual(session?.environment, {});
    assert.equal(session?.prepare, undefined);
    assert.match(session?.prompt ?? '', /Settings → Integrations/);
    assert.doesNotMatch(session?.prompt ?? '', /synthetic-company-help|OEP-HELP-EDITION-FIXTURE|"edition":"company"|"issueCode"/);
    const diagnostic = await startHelperHelp(help, provider, root, signal, undefined, 'Diagnose the OEP Gateway');
    assert.match(diagnostic?.prompt ?? '', /"issueCode":"unconfigured"/);
    assert.equal(await startHelperHelp(help, provider, root, signal, undefined, 'Hello there.'), undefined);
  }
});

for (const provider of ['claude_code', 'codex_cli', 'cursor_agent'] as const) {
  test(provider + ' wiring exposes only authenticated help MCP tools for the helper lifetime', async () => {
    const bundle = mergeHelp(build(), readHelpTopics(resolve('tests/fixtures/company-help'), 'company'));
    const root = mkdtempSync(join(resolve(process.env.OEP_DATA_DIR!), 'help-helper-'));
    const work = join(root, 'work');
    mkdirSync(work);
    const help = new OepHelp(bundle, async () => ({ version: bundle.release }));
    const ownerQuestion = '在設定中的整合是幹嘛用的，為什麼跟atlas有關';
    const session = await startHelperHelp(help, provider, root, new AbortController().signal, work, ownerQuestion);
    assert.ok(session);
    assert.match(session.prompt ?? '', /設定 → 整合.*settings-integrations/);
    let url = '';
    try {
      const args = cliArgs(provider, 'run', undefined, undefined, undefined, session.args);
      const claude = provider === 'claude_code';
      let headers: Record<string, string>;
      if (provider === 'codex_cli') {
        const config = args.find(arg => arg.startsWith('mcp_servers={ oep_help='))!;
        assert.ok(args.includes('--ignore-user-config'));
        assert.ok(!args.includes('developer_instructions=""'));
        url = /url="([^"]+)"/.exec(config)![1];
        const envName = /bearer_token_env_var="([^"]+)"/.exec(config)![1];
        assert.equal(envName, 'OEP_HELP_MCP_TOKEN');
        assert.deepEqual(Object.keys(session.environment), [envName]);
        assert.ok(args.includes('shell_environment_policy.exclude=["OEP_HELP_MCP_TOKEN"]'));
        headers = { Authorization: 'Bearer ' + session.environment[envName] };
      } else {
        const file = claude ? args[args.indexOf('--mcp-config') + 1] : join(work, '.cursor', 'mcp.json');
        const config = JSON.parse(readFileSync(file, 'utf8')).mcpServers;
        const [server] = Object.keys(config);
        assert.equal(Object.keys(config).length, 1);
        ({ url, headers } = config[server]);
        if (claude) {
          assert.equal(server, 'oep_help');
          assert.ok(args.includes('--restricted') && args.includes('--strict-mcp-config'));
          assert.ok(args[args.indexOf('--allowedTools') + 1].includes('mcp__oep_help__oep_status'));
          assert.ok(!args.includes('mcp__*'));
        } else {
          assert.match(server, /^oep_help_[a-f\d]{12}$/);
          assert.deepEqual(session.prepare, ['mcp', 'enable', server]);
          assert.deepEqual(Object.keys(session.environment), ['CURSOR_DATA_DIR']);
          assert.ok(!args.includes('--approve-mcps') && !args.includes('--sandbox'));
          const owner = join(root, 'owner');
          mkdirSync(join(owner, '.cursor'), { recursive: true });
          assert.deepEqual(cursorHelpCommands(owner, session.prepare!), [session.prepare]);
          const ownerConfig = join(owner, '.cursor', 'mcp.json');
          const config = '{ /* Owner MCPs */ "mcpServers": { "synthetic-other": { "url": "http://127.0.0.1:1" }, }, }';
          writeFileSync(ownerConfig, config);
          assert.deepEqual(cursorHelpCommands(owner, session.prepare!), [['mcp', 'disable', '--', 'synthetic-other'], session.prepare]);
          assert.equal(readFileSync(ownerConfig, 'utf8'), config);
        }
      }
      assert.equal(new URL(url).hostname, '127.0.0.1');
      const rpc = async (method: string, params?: unknown) => (await fetch(url, { method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json();
      const denied = await fetch(url, { method: 'POST' });
      assert.equal(denied.status, 403);
      assert.equal((await rpc('initialize')).result.instructions, helpGuidance);
      const list = (await rpc('tools/list')).result.tools;
      assert.deepEqual(list.map(({ name }: { name: string }) => name), helpTools.map(({ name }) => name));
      assert.ok(list.every(({ annotations }: { annotations: { readOnlyHint: boolean } }) => annotations.readOnlyHint));
      const call = async (name: string, args: object) => {
        const reply = await rpc('tools/call', { name, arguments: args });
        return JSON.parse(reply.result.content[0].text);
      };
      const internalID = 'synthetic-company-help';
      const query = { query: 'Synthetic internal installation exercise' };
      assert.match(JSON.stringify(await help.invoke('oep_help_read', { id: internalID })), /OEP-HELP-EDITION-FIXTURE/);
      assert.match(JSON.stringify(await help.invoke('oep_help_search', query)), /synthetic-company-help/);
      assert.deepEqual(await call('oep_help_read', { id: internalID }), { state: 'error', code: 'help-topic-not-found' });
      assert.doesNotMatch(JSON.stringify(await call('oep_help_search', query)), /synthetic-company-help|OEP-HELP-EDITION-FIXTURE|"edition":"company"/);
      assert.equal((await call('oep_help_search', { query: 'MCP 要怎麼設定？' })).topics[0].id, 'mcp');
      assert.match((await call('oep_help_read', { id: 'mcp' })).body['zh-TW'], /能力 → MCP/);
      assert.equal((await call('oep_help_search', { query: ownerQuestion })).topics[0].id, 'settings-integrations');
      assert.equal((await call('oep_status', {})).version, bundle.release);
      assert.equal((await rpc('tools/call', { name: 'oep_terminal_run' })).error.code, -32602);
    } finally {
      await session.close();
      assert.ok(!existsSync(join(work, '.cursor')) && !existsSync(join(work, '.git')));
      rmSync(root, { recursive: true, force: true });
    }
    await assert.rejects(fetch(url));
  });
}
