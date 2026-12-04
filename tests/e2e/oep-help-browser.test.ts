import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { helpGuidance, helpReadTool, helpSearchTool, statusTool } from '../../apps/adapter/src/help/tools.ts';
import { promptParts } from '../../apps/adapter/src/opencode/prompt-size.ts';
import { startRuntime } from '../../apps/launcher/src/runtime.ts';
import { buildHelp } from '../../scripts/help/build-help.mjs';
import { chromium } from './chromium.ts';
import { selectLocale } from './gui-locales.ts';
import { completion, toolCall, type WireRequest } from './synthetic-completion.ts';
import { dataDirectory } from './test-data.ts';

test('Chromium receives bundled help for MCP and Settings → Integrations', { timeout: 240_000 }, async context => {
  const root = mkdtempSync(join(dataDirectory(), 'help-browser-'));
  const launch = join(root, 'launch');
  const profile = join(root, 'profile');
  mkdirSync(launch);
  mkdirSync(profile);
  const questions = [
    { text: 'MCP 要怎麼設定？', topic: 'mcp', path: '能力 → MCP → 新增伺服器' },
    { text: '在設定中的整合是幹嘛用的，為什麼跟atlas有關', topic: 'settings-integrations', path: '設定 → 整合' },
  ];
  const release = '1.0.48';
  const alias = 'synthetic-help';
  const calls = new Set<string>();
  const failures: unknown[] = [];
  const names: readonly string[] = [helpSearchTool, helpReadTool, statusTool];
  let plainRequest: WireRequest | undefined;
  let schemas: WireRequest['tools'];
  let runtime: Awaited<ReturnType<typeof startRuntime>> | undefined;
  let adapter: Awaited<ReturnType<typeof startAdapter>> | undefined;
  let page: Awaited<ReturnType<typeof chromium>> | undefined;
  try {
    runtime = await startRuntime(launch, { url: 'http://gateway.example.invalid', key: randomUUID(), alias, aliases: [alias], isolatedJob: true,
      async fetch(input, init) {
        const { pathname } = new URL(String(input));
        if (pathname === '/v1/models') return Response.json({ object: 'list', data: [{ id: alias }] });
        if (pathname !== '/v1/chat/completions' || !init?.body) return new Response(null, { status: 404 });
        const request = JSON.parse(String(init.body)) as WireRequest & { stream?: boolean };
        if (!request.stream) return Response.json({ choices: [{ message: { content: 'Synthetic ready' } }] });
        try {
          const { messages, model, tools = [] } = request;
          const guidesHelp = messages.some(({ role, content }) => role === 'system' && JSON.stringify(content).includes(helpGuidance));
          if (JSON.stringify(messages.findLast(({ role }) => role === 'user')?.content).includes('Hello there.')) {
            assert.equal(guidesHelp, false);
            assert.ok(tools.every(tool => !names.includes(tool.function?.name ?? '')));
            plainRequest = request;
            return completion(model, [{ role: 'assistant', content: 'Hello from OEP.' }], 'stop');
          }
          assert.equal(guidesHelp, true);
          const current = messages.findLastIndex(({ role }) => role === 'user');
          const question = questions.find(({ text }) => JSON.stringify(messages[current]?.content).includes(text));
          assert.ok(question);
          if (question.topic === 'settings-integrations') {
            assert.ok(messages.some(({ role, content }) => role === 'system' && String(content)
              .includes('OEP UI label match: 設定 → 整合 (help topic settings-integrations)')));
          }
          schemas ??= tools.filter(tool => names.includes(tool.function?.name ?? ''));
          for (const name of names) assert.ok(tools.some(tool => tool.function?.name === name), name);
          const results = messages.slice(current + 1).filter(({ role }) => role === 'tool');
          const call = (name: string, args: object) => {
            calls.add(name);
            return completion(model, toolCall(0, 'synthetic_help_' + results.length, name, args), 'tool_calls');
          };
          if (!results.length) return call(helpSearchTool, { query: question.text, lang: 'zh-TW' });
          const result = JSON.parse(String(results.at(-1)!.content));
          if (results.length === 1) {
            assert.equal(result.release, release);
            assert.equal(result.topics[0].id, question.topic);
            return call(helpReadTool, { id: result.topics[0].id });
          }
          if (results.length === 2) {
            assert.ok(result.body['zh-TW'].includes(question.path));
            if (question.topic === 'settings-integrations') {
              assert.match(result.body['zh-TW'], /外部網站.*網址/);
              return completion(model, [{ role: 'assistant', content: `在「${question.path}」設定 Atlas 網址。Atlas 是在新分頁開啟的選用外部網站捷徑。` }], 'stop');
            }
            return call(statusTool, {});
          }
          assert.equal(result.version, release);
          const topic = JSON.parse(String(results[1].content));
          return completion(model, [{ role: 'assistant', content: '請開啟「' + topic.paths['zh-TW'][0] + '」。' }], 'stop');
        } catch (error) {
          failures.push(error);
          return new Response(null, { status: 500 });
        }
      },
    }, profile);
    adapter = await startAdapter(root, runtime, () => {}, false, undefined, undefined, undefined, undefined, undefined,
      { help: buildHelp(release), version: release, builtinGateway: null });
    page = await chromium(join(root, 'chromium'));
    await page.command('Page.navigate', { url: adapter.pairURL() });
    await page.ready("document.querySelector('#new-session')?.disabled === false && location.hash === ''");
    await selectLocale(page, 'zh-TW');
    await page.ready("!document.querySelector('#prompt').disabled && !document.querySelector('#send').disabled");
    const submit = (text: string) => page!.evaluate(`document.querySelector('#prompt').value = ${JSON.stringify(text)};
      document.querySelector('#prompt').dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('#composer').requestSubmit();`);
    await submit('Hello there.');
    await page.ready("[...document.querySelectorAll('.message.assistant')].some(x => x.textContent.includes('Hello from OEP.'))")
      .catch(error => { assert.deepEqual(failures, []); throw error; });
    for (const question of questions) {
      await page.ready("!document.querySelector('#prompt').disabled && !document.querySelector('#send').disabled");
      await submit(question.text);
      await page.ready(`Array.from(document.querySelectorAll('.message.assistant')).some(x => x.textContent.includes(${JSON.stringify(question.path)}))`, 60_000)
        .catch(error => { assert.deepEqual(failures, []); throw error; });
    }
    assert.deepEqual(failures, []);
    assert.deepEqual(calls, new Set(names));
    assert.ok(plainRequest && schemas);
    const after = promptParts(plainRequest);
    const before = promptParts({ ...plainRequest, tools: [...plainRequest.tools ?? [], ...schemas] });
    assert.equal(before.toolCount - after.toolCount, 3);
    assert.ok(before.tools > after.tools);
    context.diagnostic(`Plain Gateway turn estimated tokens before/after: ${before.total}/${after.total} total, ${before.tools}/${after.tools} tool schemas.`);
  } finally {
    await page?.close();
    await adapter?.close();
    await runtime?.stop();
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
});
