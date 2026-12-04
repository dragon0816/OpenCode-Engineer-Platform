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

test('Chromium asks the Gateway assistant how to configure MCP and receives bundled help', { timeout: 240_000 }, async context => {
  const root = mkdtempSync(join(dataDirectory(), 'help-browser-'));
  const launch = join(root, 'launch');
  const profile = join(root, 'profile');
  mkdirSync(launch);
  mkdirSync(profile);
  const question = 'MCP 要怎麼設定？';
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
          assert.ok(messages.some(({ role, content }) => role === 'user' && JSON.stringify(content).includes(question)));
          schemas ??= tools.filter(tool => names.includes(tool.function?.name ?? ''));
          for (const name of names) assert.ok(tools.some(tool => tool.function?.name === name), name);
          const results = messages.filter(({ role }) => role === 'tool');
          const call = (name: string, args: object) => {
            calls.add(name);
            return completion(model, toolCall(0, 'synthetic_help_' + results.length, name, args), 'tool_calls');
          };
          if (!results.length) return call(helpSearchTool, { query: question, lang: 'zh-TW' });
          const result = JSON.parse(String(results.at(-1)!.content));
          if (results.length === 1) {
            assert.equal(result.release, '1.0.44');
            assert.equal(result.topics[0].id, 'mcp');
            return call(helpReadTool, { id: result.topics[0].id });
          }
          if (results.length === 2) {
            assert.match(result.body['zh-TW'], /能力 → MCP → 新增伺服器/);
            return call(statusTool, {});
          }
          assert.equal(result.version, '1.0.44');
          const topic = JSON.parse(String(results[1].content));
          return completion(model, [{ role: 'assistant', content: '請開啟「' + topic.paths['zh-TW'][0] + '」。' }], 'stop');
        } catch (error) {
          failures.push(error);
          return new Response(null, { status: 500 });
        }
      },
    }, profile);
    adapter = await startAdapter(root, runtime, () => {}, false, undefined, undefined, undefined, undefined, undefined,
      { help: buildHelp('1.0.44'), version: '1.0.44', builtinGateway: null });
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
    await page.ready("!document.querySelector('#prompt').disabled && !document.querySelector('#send').disabled");
    await submit(question);
    await page.ready("[...document.querySelectorAll('.message.assistant')].some(x => x.textContent.includes('能力 → MCP → 新增伺服器'))", 60_000)
      .catch(error => { assert.deepEqual(failures, []); throw error; });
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
