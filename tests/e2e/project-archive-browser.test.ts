import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import { helperAdapterRuntime } from '../fixtures/external-helpers/memory-cli.ts';
import { guardedFixtureDirectory } from '../project-test-directory.ts';
import { chromium } from './chromium.ts';
import { dataDirectory } from './test-data.ts';

const copy = {
  'zh-TW': { archive: '封存', archiveProject: '封存專案', unarchive: '取消封存', section: '已封存的專案', archived: '已封存「', unarchived: '已取消封存「' },
  en: { archive: 'Archive', archiveProject: 'Archive project', unarchive: 'Unarchive', section: 'Archived projects', archived: 'Archived “',
    unarchived: 'Unarchived “' },
} as const;

// Owner report: the 專案 sidebar had no way to remove a project. The owner chose archiving, which deletes nothing
// (DECISIONS 2026-12-02 Project archive).
test('the project menu and project settings archive and unarchive a project without deleting anything', {
  skip: process.platform !== 'win32',
}, async t => {
  const root = dataDirectory();
  const fixture = guardedFixtureDirectory('oep-project-archive-browser-');
  t.after(() => rm(fixture, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 }));
  const runtime = {
    root, version: '2.3.2', alias: 'synthetic-archive', gatewayCursor: () => 0, gatewaySince: () => [],
    aliases: ['synthetic-archive'], builtInAliases: ['synthetic-archive'], credentialsConfigured: true,
    aliasHealth: () => [{ alias: 'synthetic-archive', healthy: true }],
    checkAliases: async () => true, setTurnBoundary: () => undefined, redact: (value: string) => value,
    endpoint: { request: async () => new Response(null, { status: 503 }) },
    client: {
      session: { create: async (profile: object) => ({ ...profile, id: randomUUID() }) },
      message: { list: async () => ({ data: [] }) },
    },
  } as unknown as Runtime;
  const secrets = new Map<string, string>();
  const projectSecretStore = { read: (target: string) => secrets.get(target), write: (target: string, value: string) => { secrets.set(target, value); },
    remove: (target: string) => { secrets.delete(target); }, list: (prefix: string) => [...secrets.keys()].filter(target => target.startsWith(prefix)) };
  const adapter = await startAdapter(root, runtime, () => {}, false, undefined, undefined, undefined, undefined, undefined, { projectSecretStore });
  const db = new DatabaseSync(join(root, 'web.sqlite'));
  try {
    const browser = await chromium(join(root, 'project-archive-browser'));
    try {
      const get = (selector: string) => 'document.querySelector(' + JSON.stringify(selector) + ')';
      const text = (selector: string) => browser.evaluate<string>(get(selector) + '?.textContent ?? ""');
      const click = (selector: string) => browser.evaluate(get(selector) + '.click()');
      const visible = (selector: string) => browser.ready(get(selector) + '?.checkVisibility()');
      const post = <T>(path: string, value: object) => browser.evaluate<{ status: number; result: T }>(`(async () => {
        const { csrf } = await (await fetch('/api/bootstrap')).json();
        const response = await fetch(${JSON.stringify(path)}, { method: 'POST',
          headers: { 'content-type': 'application/json', 'x-oep-csrf': csrf }, body: ${JSON.stringify(JSON.stringify(value))} });
        return { status: response.status, result: await response.json() };
      })()`);
      await browser.command('Page.navigate', { url: adapter.pairURL() });
      await browser.ready("!!document.querySelector('[data-agent=main]')");
      const create = async (name: string, folder: string) => {
        mkdirSync(folder, { recursive: true });
        writeFileSync(join(folder, 'source.py'), 'print("synthetic")\n');
        const { revision } = await browser.evaluate<{ revision: string }>("fetch('/api/bootstrap').then(r => r.json()).then(({ csrf }) => fetch('/api/agents',{headers:{'x-oep-csrf':csrf}})).then(r => r.json())");
        const created = await post<{ agent: { id: string } }>('/api/agents', { revision, name, projectFolder: { path: folder, confirm: true } });
        assert.equal(created.status, 201);
        return created.result.agent.id;
      };
      // Every record of the project, so the test can show that archiving deletes none of them.
      const records = (id: string) => JSON.stringify([
        db.prepare('SELECT * FROM assistant_project_folders WHERE agent_id=?').all(id),
        db.prepare('SELECT * FROM assistant_project_locations WHERE agent_id=?').all(id),
        db.prepare('SELECT g.* FROM assistant_project_grants g JOIN assistant_project_folders f ON f.path_key=g.path_key WHERE f.agent_id=?').all(id),
        db.prepare('SELECT session_id FROM session_ownership WHERE agent_id=? ORDER BY session_id').all(id),
      ]);
      const railRow = (id: string) => `#project-rail-list [data-project-agent="${id}"]`;
      const archivedRow = (id: string) => `#archived-project-list [data-archived-project="${id}"]`;
      const fits = () => browser.evaluate<boolean>('document.documentElement.scrollWidth <= innerWidth');
      const showSidebar = async (width: number) => {
        if (width >= 600) return;
        // Closing animates display, so a child can still report visible after the overlay has closed.
        await browser.evaluate(`(() => { if (document.querySelector('#session-sidebar').hidden) document.querySelector('#toggle-sidebar').click(); })()`);
        await browser.ready("!document.querySelector('#session-sidebar').hidden");
      };
      let round = 0;
      for (const [locale, width] of [['zh-TW', 390], ['en', 390], ['zh-TW', 1440]] as const) {
        await t.test(locale + ' at ' + width + ' px', async () => {
          const words = copy[locale];
          round++;
          const folder = join(fixture, 'project-' + round);
          const id = await create('Synthetic project ' + round, folder);
          assert.equal((await post(`/api/agents/${id}/workspaces/${id}/sessions`, {})).status, 201);
          const kept = records(id);
          await browser.command('Emulation.setDeviceMetricsOverride', { width, height: 860, deviceScaleFactor: 1, mobile: false });
          await browser.evaluate(`localStorage.setItem('oep.locale', ${JSON.stringify(locale)}); location.reload()`);
          await browser.ready(`document.documentElement.lang === ${JSON.stringify(locale)} && ${get(railRow(id))}`);
          await showSidebar(width);
          await visible(railRow(id) + ' summary');

          await click(railRow(id) + ' summary');
          await visible(railRow(id) + ' [data-archive-project]');
          assert.equal(await text(railRow(id) + ' [data-archive-project]'), words.archive);
          assert.equal(await browser.evaluate(`[...document.querySelectorAll(${JSON.stringify(railRow(id) + ' .menu-actions button')})]
            .some(button => /刪除|Delete/.test(button.textContent))`), false, 'the project menu offers no deletion');
          await click(railRow(id) + ' [data-archive-project]');
          await browser.ready(`!${get(railRow(id))} && ${get(archivedRow(id))}`);
          await browser.ready(`${get('#project-rail-status')}.textContent.startsWith(${JSON.stringify(words.archived + 'project-' + round)})`);
          assert.equal(await browser.evaluate(get('#archived-projects') + '.hidden'), false);
          assert.equal(await text('#archived-projects > summary'), words.section);
          assert.equal(await browser.evaluate(`!!${get(`#archived-agent-list [data-agent="${id}"]`)}`), false,
            'an archived project is not listed as a deleted assistant');
          assert.equal(await fits(), true);
          assert.equal(records(id), kept);
          assert.equal(readFileSync(join(folder, 'source.py'), 'utf8'), 'print("synthetic")\n');

          await showSidebar(width);
          await visible('#archived-projects > summary');
          await click('#archived-projects > summary');
          assert.equal(await browser.evaluate(get('#archived-projects') + '.open'), true);
          await visible(archivedRow(id) + ' [data-unarchive-project]');
          assert.equal(await text(archivedRow(id) + ' [data-unarchive-project]'), words.unarchive);
          assert.equal(await fits(), true);
          await click(archivedRow(id) + ' [data-unarchive-project]');
          await browser.ready(`${get(railRow(id))} && !${get(archivedRow(id))}`);
          await browser.ready(`${get('#project-rail-status')}.textContent.startsWith(${JSON.stringify(words.unarchived + 'project-' + round)})`);
          assert.equal(records(id), kept);
          await browser.evaluate(`document.querySelector('#archived-projects').open = false`);
        });
      }

      await t.test('project settings archive and unarchive the same way', async () => {
        const folder = join(fixture, 'settings-project');
        const id = await create('Synthetic settings project', folder);
        const kept = records(id);
        await browser.evaluate(`localStorage.setItem('oep.locale', 'en'); location.reload()`);
        await browser.ready(`document.documentElement.lang === 'en' && ${get(railRow(id))}`);
        await click(railRow(id) + ' summary');
        await browser.evaluate(`[...document.querySelectorAll(${JSON.stringify(railRow(id) + ' .menu-actions button')})].find(button => button.textContent === 'Settings').click()`);
        await visible('#archive-project');
        assert.equal(await text('#archive-project'), copy.en.archiveProject);
        assert.equal(await browser.evaluate(`!!${get('#delete-agent')}`), false);
        await click('#archive-project');
        await visible('#restore-agent');
        assert.equal(await text('#restore-agent'), copy.en.unarchive);
        await browser.ready(`${get('#settings-status')}.textContent.startsWith(${JSON.stringify(copy.en.archived + 'settings-project')})`);
        assert.equal(records(id), kept);
        await click('#restore-agent');
        await visible('#archive-project');
        await browser.ready(`${get(railRow(id))}`);
        assert.equal(records(id), kept);
      });
    } finally { await browser.close(); }
  } finally {
    db.close();
    await adapter.close();
  }
});

test('creating a project and switching model providers leaves untouched settings clean', {
  skip: process.platform !== 'win32',
}, async t => {
  const root = mkdtempSync(join(dataDirectory(), 'project-settings-'));
  const fixture = guardedFixtureDirectory('oep-project-settings-browser-');
  t.after(async () => {
    for (const path of [fixture, root]) await rm(path, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
  });
  const file = join(root, 'web.sqlite');
  new WebStore(file).close();
  // Model preferences from a profile with no selected Gateway model.
  {
    using db = new DatabaseSync(file);
    db.prepare("INSERT INTO web_model_selection (id,ids) VALUES (1,'[]')").run();
  }
  const runtime = { ...helperAdapterRuntime(root), gatewayCursor: () => 0, gatewaySince: () => [], setTurnBoundary: () => undefined };
  const adapter = await startAdapter(root, runtime, () => {}, false);
  try {
    const browser = await chromium(join(root, 'chromium'));
    try {
      const get = (selector: string) => 'document.querySelector(' + JSON.stringify(selector) + ')';
      const click = (selector: string) => browser.evaluate(get(selector) + '.click()');
      await browser.command('Page.navigate', { url: adapter.pairURL() });
      await browser.ready("!document.querySelector('#new-project')?.disabled && document.querySelector('#limit-turnConcurrency')");
      await browser.evaluate(`window.prompts = []; window.confirm = text => { window.prompts.push(text); return false; }`);
      const prepare = async (name: string, path: string, assistant?: string) => {
        await click('#new-project');
        await browser.ready("document.querySelector('#project-dialog').open && !document.querySelector('#project-create-fields').disabled");
        if (assistant) {
          await browser.evaluate(`(() => {
            const select = ${get('#project-create-assistant')};
            select.value = ${JSON.stringify(assistant)};
            select.dispatchEvent(new Event('change', { bubbles: true }));
          })()`);
        }
        await browser.evaluate(`(() => {
          for (const [selector, value] of Object.entries({
            '#project-create-project-name': ${JSON.stringify(name)},
            '#project-create-path': ${JSON.stringify(path)},
          })) {
            const input = ${get('#project-dialog')}.querySelector(selector);
            input.value = value;
            input.dispatchEvent(new Event('input', { bubbles: true }));
          }
        })()`);
        await browser.ready("!document.querySelector('#project-create-submit').disabled");
      };
      const checkPreparation = async (route: string, label: RegExp, notice?: RegExp) => {
        const handle = adapter.listener.handle!;
        const resume = Promise.withResolvers<void>();
        adapter.listener.handle = (request, response) => {
          if (request.method === 'POST' && request.url === route) {
            void resume.promise.then(() => handle(request, response));
          } else handle(request, response);
        };
        try {
          await click('#project-create-submit');
          const submit = get('#project-create-submit');
          assert.equal(await browser.evaluate(submit + '.disabled'), true);
          assert.equal(await browser.evaluate(submit + '.getAttribute("aria-busy")'), 'true');
          assert.match(await browser.evaluate<string>(submit + '.textContent'), label);
          if (notice) assert.match(await browser.evaluate<string>(get('#project-create-status') + '.textContent'), notice);
        } finally {
          adapter.listener.handle = handle;
          resume.resolve();
        }
      };
      await prepare('Synthetic navigation', fixture);
      await checkPreparation('/api/agents', /正在建立專案/);
      await browser.ready("!document.querySelector('#project-dialog').open && document.querySelector('#top-agent').textContent.includes('Synthetic navigation')");
      await click('#open-settings');
      await click('#settings-nav [data-section="model"]');
      assert.deepEqual(await browser.evaluate('window.prompts'), [], 'opening model settings should not ask to discard');
      await browser.ready(get('#provider-list [data-provider="claude_code"]') + '?.checkVisibility()');
      await click('#provider-list [data-provider="claude_code"]');
      assert.deepEqual(await browser.evaluate('window.prompts'), []);
      assert.equal(await browser.evaluate(get('#provider-list [data-provider="claude_code"]') + '.getAttribute("aria-current")'), 'page');
      await click('#provider-list [data-provider="gateway"]');
      await click('#model-health input.provider-toggle');
      await click('#settings-nav [data-section="appearance"]');
      assert.deepEqual(await browser.evaluate('window.prompts'), ['設定尚未儲存。要捨棄變更嗎？']);
      await browser.evaluate('window.confirm = () => true');
      await click('#close-settings');

      const nested = join(fixture, 'already-owned');
      mkdirSync(nested);
      await prepare('Synthetic overlap', nested);
      await click('#project-create-submit');
      await browser.ready(get('#project-create-status') + '.textContent.includes(' + JSON.stringify('Synthetic navigation Coding 智能體') + ')');
      assert.equal(await browser.evaluate(get('#project-dialog') + '.open'), true);
      assert.equal(await browser.evaluate(get('#project-create-submit') + '.disabled'), false);
      assert.equal(await browser.evaluate(get('#project-create-submit') + '.hasAttribute("aria-busy")'), false);
      await click('#project-create-cancel');

      // Sharing an active project's folder still gives the second assistant read access.
      const readerId = 'synthetic-reader';
      const store = new WebStore(file);
      try { store.createAgent(store.agentCreation(readerId, { name: 'Synthetic read-only' }, () => {})); }
      finally { store.close(); }
      await prepare('Synthetic read-only', fixture, readerId);
      await checkPreparation('/api/agents/' + readerId, /正在綁定專案資料夾/, /儲存此智能體的其他變更/);
      await browser.ready("!document.querySelector('#project-dialog').open && document.querySelector('#top-agent').textContent.includes('Synthetic read-only')");
      using db = new DatabaseSync(file);
      const reader = db.prepare("SELECT agent_id FROM assistant_project_folders WHERE access='read'").get();
      assert.ok(reader);
      const settings = `[data-agent="${String(reader.agent_id)}"] .agent-row-settings`;
      await browser.ready(get(settings) + '?.checkVisibility()');
      await click(settings);
      await browser.ready(get('#save-assistant') + '?.checkVisibility()');
      await browser.evaluate(`window.prompts = []; window.confirm = text => { window.prompts.push(text); return false; }`);
      await click('#open-settings');
      assert.deepEqual(await browser.evaluate('window.prompts'), []);
      assert.equal(await browser.evaluate(get('#settings-view') + '.hidden'), false);
    } finally { await browser.close(); }
  } finally { await adapter.close(); }
});
