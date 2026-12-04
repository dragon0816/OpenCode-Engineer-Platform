import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { readFileTool } from '../../apps/adapter/src/opencode/permissions.ts';
import { terminalTool } from '../../apps/adapter/src/opencode/terminal-tools.ts';
import { projectDocumentsTool } from '../../apps/adapter/src/runs/project-memory-format.ts';
import { startRuntime } from '../../apps/launcher/src/runtime.ts';
import { until } from '../../scripts/phase0/probe-http.ts';
import { chromium } from './chromium.ts';
import { completion, toolCall, type WireRequest } from './synthetic-completion.ts';
import { dataDirectory } from './test-data.ts';
import { waitForFixtureBroker, webAPI } from './web-api.ts';

const json = async <T>(response: Response, status = 200): Promise<T> => {
  const body = await response.json();
  assert.equal(response.status, status, JSON.stringify(body));
  return body as T;
};

test('project documents settle, compare, preserve a conflicted draft and continue from an open task in both locales',
  { skip: process.platform !== 'win32', timeout: 300_000 }, async t => {
    const data = mkdtempSync(join(dataDirectory(), 'pdoc-'));
    const folder = mkdtempSync(join(process.cwd(), '.phase0/tmp/pdoc-'));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    const alias = 'synthetic-project-docs';
    const key = randomUUID();
    const seen: string[] = [];
    const synthetic: typeof fetch = async (target, init) => {
      if (String(target).endsWith('/models')) return Response.json({ data: [{ id: alias }] });
      const body = String(init?.body);
      if (body.includes('Reply with exactly OEP-READY.')) return Response.json({ choices: [{ message: { content: 'OEP-READY' }, finish_reason: 'stop' }] });
      const { model, messages, tools } = JSON.parse(body) as WireRequest;
      const user = messages.findLastIndex(message => message.role === 'user');
      const request = JSON.stringify(messages[user]?.content) ?? '';
      const results = messages.slice(user + 1).filter(message => message.role === 'tool');
      seen.push(request);
      const names = tools?.map(tool => tool.function?.name) ?? [];
      if (request.includes('Finish synthetic part one')) {
        if (!names.includes(projectDocumentsTool) || !names.includes(readFileTool) || !names.includes(terminalTool)) {
          return completion(model, [{ role: 'assistant', content: `Fixture tool catalog: ${names.join(', ')}` }], 'stop');
        }
        const status = results.length;
        const revision = JSON.stringify(results[0]?.content)?.match(/\b[a-f\d]{64}\b/)?.[0];
        const calls: [string, object][] = [
          [readFileTool, { projectPath: '.oep/TASKS.md' }],
          [terminalTool, { cwd: 'folder', program: 'powershell.exe', args: ['-NoProfile', '-Command', "Set-Content -LiteralPath result.txt -Value 'completed'"] }],
          [projectDocumentsTool, { action: 'task', revision, id: 'finished', status: 'done', text: 'Finish synthetic part one' }],
          [projectDocumentsTool, { action: 'task', revision, id: 'next', status: 'todo', text: 'Continue synthetic part two' }],
        ];
        if (status < calls.length) {
          const [name, args] = calls[status];
          return completion(model, toolCall(0, 'memory-' + status, name, args), 'tool_calls');
        }
        return completion(model, [{ role: 'assistant', content: 'Synthetic part one finished.' }], 'stop');
      }
      if (request.includes('Continue synthetic part two') && !results.length) {
        return completion(model, toolCall(0, 'archive-search', readFileTool, { projectPath: '.oep/history', historyQuery: 'Verified file changes' }), 'tool_calls');
      }
      return completion(model, [{ role: 'assistant', content: 'Synthetic continuation answer.' }], 'stop');
    };
    const runtime = await startRuntime(data, { url: 'http://example.invalid/v1', alias, isolatedJob: true, key, fetch: synthetic }, join(data, 'profile'));
    try {
      const app = await startAdapter(data, runtime, () => {});
      try {
        const api = await webAPI(app.pairURL());
        for (const [locale, width] of [['en', 1440], ['zh-TW', 390]] as const) await t.test(locale, async () => {
          const project = join(folder, locale);
          mkdirSync(project);
          execFileSync('git', ['init', '-q', project], { windowsHide: true, stdio: 'ignore' });
          const { revision } = await json<{ revision: number }>(await api.get('/api/agents'));
          const { agent } = await json<{ agent: { id: string; workspaces: { id: string; isDefault: boolean }[] } }>(await api.post('/api/agents', { revision,
            name: 'Synthetic document project ' + locale, projectFolder: { path: project, classification: 'unclassified', confirm: true } }), 201);
          const path = `/api/agents/${agent.id}/project-documents`;
          const sessions = `/api/agents/${agent.id}/workspaces/${agent.workspaces.find(workspace => workspace.isDefault)!.id}/sessions`;
          const waitForBroker = (session: string) => waitForFixtureBroker(runtime.client, join(data, 'agents', agent.id, 'model-work', session));
          const page = await chromium(join(data, locale));
          try {
            const [name, ...cookie] = api.cookie.split('=');
            await page.command('Network.setCookie', { name, value: cookie.join('='), url: api.origin + '/', httpOnly: true });
            await page.command('Page.navigate', { url: api.origin + '/' });
            await page.ready("document.querySelector('[data-agent=main]')");
            await page.command('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
            await page.evaluate(`localStorage.setItem('oep.locale', ${JSON.stringify(locale)}); location.reload()`);
            const row = `[data-project-agent="${agent.id}"]`;
            const query = (selector: string) => `document.querySelector(${JSON.stringify(selector)})`;
            const click = (selector: string) => page.evaluate(query(selector) + '.click()');
            const action = (selector: string, value: string) => page.evaluate(
              `[...document.querySelectorAll(${JSON.stringify(selector)})].find(el => el.textContent.trim() === ${JSON.stringify(value)}).click()`);
            const ready = (selector: string) => page.ready(`${query(selector)}?.checkVisibility()`, 15_000);
            const fill = (selector: string, value: string) => page.evaluate(`(() => { const el = ${query(selector)}; el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
            await page.ready(`document.documentElement.lang === ${JSON.stringify(locale)} && ${query(row)}`);
            if (width === 390) await click('#toggle-sidebar');
            await click(row + ' .project-rail-open');
            await page.ready("!document.querySelector('#prompt')?.disabled && localStorage.getItem('oep.activeSession')");
            const origin = await page.evaluate<string>("localStorage.getItem('oep.activeSession')");
            await waitForBroker(origin);
            await fill('#prompt', 'Finish synthetic part one and leave part two open.');
            await page.ready("document.querySelector('#send')?.disabled === false");
            await page.evaluate("document.querySelector('#composer').requestSubmit(document.querySelector('#send'))");
            await until(async signal => {
              const state = await json<{ runs: { id: string; state: string }[];
                projectMemoryUpdates: { run: string; changes: { tasks?: number } }[] }>(await api.get(`${sessions}/${origin}/state`, signal));
              const update = state.projectMemoryUpdates?.find(update => state.runs.some(run => run.id === update.run && run.state === 'verified'));
              if (update) return update;
            }, 55_000).catch(async cause => {
              const transcript = await page.evaluate<string>("document.querySelector('#messages')?.textContent ?? ''");
              throw new Error('The verified turn did not settle its project documents: ' + transcript, { cause });
            });
            await ready('[data-project-memory-update]');
            const notice = await page.evaluate<string>(query('[data-project-memory-update]') + '.textContent');
            assert.match(notice, locale === 'en' ? /Project documents updated: Tasks 2/ : /已更新專案文件：任務 2/);
            assert.match(readFileSync(join(project, '.oep/TASKS.md'), 'utf8'), /\[finished\] \[done\]/);
            await click('[data-project-memory-update] button');
            await ready('.project-unified-diff');
            assert.match(await page.evaluate<string>("document.querySelector('.project-unified-diff').textContent"), /TASKS\.md/);
            await action('.feature-preview button', locale === 'en' ? 'Open project documents' : '開啟專案文件');
            await click('[data-project-document=PLAN]');
            const planPane = `#project-doc-pane-${agent.id}-PLAN`;
            const editor = planPane + ' .project-memory-editor';
            await ready(editor);
            await fill(editor, '# Plan\n\nOwner retained draft\n');
            const plan = await json<{ revision: string }>(await api.get(path + '/PLAN'));
            await json(await api.post(path + '/PLAN', { revision: plan.revision, markdown: `# Plan\n\nConcurrent edit\n${key}\n` }));
            await action(planPane + ' button', locale === 'en' ? 'Save document' : '儲存文件');
            await page.ready(query(planPane + ' .project-unified-diff') + ' !== null');
            assert.match(await page.evaluate<string>(query(editor) + '.value'), /Owner retained draft/);
            await action(planPane + ' button', locale === 'en' ? 'Save document' : '儲存文件');
            await page.ready(`${query(planPane + ' [role=status]')}.textContent.includes(${JSON.stringify(locale === 'en' ? 'saved' : '已儲存')})`);
            await click('[data-project-document=TASKS]');
            await ready('[data-memory-item=next]');
            const next = '[data-memory-item=next] button';
            await action(next, locale === 'en' ? 'Continue unfinished work' : '繼續未完成工作');
            await page.ready(`${query('#prompt')}?.value.startsWith('Continue synthetic part two') && ${query('#prompt')}?.value.includes(${JSON.stringify(origin)})`);
            const continued = await page.evaluate<string>("localStorage.getItem('oep.activeSession')");
            assert.notEqual(continued, origin);
            await waitForBroker(continued);
            await page.ready("document.querySelector('#send')?.disabled === false");
            await page.evaluate("document.querySelector('#composer').requestSubmit(document.querySelector('#send'))");
            await page.ready("document.querySelector('#messages')?.textContent.includes('Synthetic continuation answer.')", 55_000);
            assert.ok(seen.some(text => text.includes('Continue synthetic part two') && text.includes('historical reference data')));
            assert.ok(seen.every(text => !text.includes(key)));
            if (width === 390) await click('#toggle-sidebar');
            await click(row + ' summary');
            await action(row + ' .menu-actions button', locale === 'en' ? 'Continue unfinished work' : '繼續未完成工作');
            await ready('[data-memory-item=next]');
            await action(next, locale === 'en' ? 'Reopen source conversation' : '重開原會話');
            await page.ready(`localStorage.getItem('oep.activeSession') === ${JSON.stringify(origin)} && document.querySelector('#messages')?.textContent.includes('Synthetic part one finished.')`);
          } finally { await page.close(); }
        });
      } finally { await app.close(); }
    } finally { await runtime.stop(); }
  });
