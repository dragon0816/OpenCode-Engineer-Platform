import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { guardedFixtureDirectory } from '../project-test-directory.ts';
import { chromium } from './chromium.ts';
import { dataDirectory } from './test-data.ts';

const copy = {
  'zh-TW': { moved: '「智能體」清單現在只列主智能體、BI 與你的 bot。', orphan: '專案「beta」沒有協調者：Synthetic pair A、Synthetic pair B 都只能讀取這個資料夾',
    dismiss: '知道了', remove: '刪除智能體' },
  en: { moved: 'The Assistant list now shows only the main assistant, BI and your bots.',
    orphan: 'Project "beta" has no orchestrator: Synthetic pair A, Synthetic pair B can only read its folder', dismiss: 'Got it', remove: 'Delete assistant' },
} as const;

// Phase 1 of PROPOSAL_PROJECT_ORCHESTRATORS: the Assistant list shows Main, BI and bots; each project orchestrator shows
// once under Projects; a folder left with only read-only assistants is reported once. Synthetic folders only.
test('project orchestrators leave the Assistant list and appear once under Projects, in both languages', {
  skip: process.platform !== 'win32',
}, async t => {
  const root = dataDirectory();
  const fixture = guardedFixtureDirectory('oep-project-orchestrator-list-');
  t.after(() => rm(fixture, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 }));
  const runtime = {
    root, version: '2.3.2', alias: 'synthetic-kinds', gatewayCursor: () => 0, gatewaySince: () => [],
    aliases: ['synthetic-kinds'], builtInAliases: ['synthetic-kinds'], credentialsConfigured: true,
    aliasHealth: () => [{ alias: 'synthetic-kinds', healthy: true }],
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
  try {
    const browser = await chromium(join(root, 'project-orchestrator-list-browser'));
    try {
      const get = (selector: string) => 'document.querySelector(' + JSON.stringify(selector) + ')';
      const text = (selector: string) => browser.evaluate<string>(get(selector) + '?.textContent ?? ""');
      const click = (selector: string) => browser.evaluate(get(selector) + '.click()');
      const visible = (selector: string) => browser.ready(get(selector) + '?.checkVisibility()');
      const post = async <T>(path: string, value: object) => browser.evaluate<{ status: number; result: T }>(`(async () => {
        const { csrf } = await (await fetch('/api/bootstrap')).json();
        const response = await fetch(${JSON.stringify(path)}, { method: 'POST',
          headers: { 'content-type': 'application/json', 'x-oep-csrf': csrf }, body: ${JSON.stringify(JSON.stringify(value))} });
        return { status: response.status, result: await response.json() };
      })()`);
      const listRevision = () => browser.evaluate<string>(`fetch('/api/bootstrap').then(r => r.json()).then(({ csrf }) =>
        fetch('/api/agents', { headers: { 'x-oep-csrf': csrf } })).then(r => r.json()).then(({ revision }) => revision)`);
      await browser.command('Page.navigate', { url: adapter.pairURL() });
      await browser.ready("!!document.querySelector('[data-agent=main]')");

      const folder = (name: string) => {
        const path = join(fixture, name);
        mkdirSync(path, { recursive: true });
        writeFileSync(join(path, 'source.py'), 'print("synthetic")\n');
        return path;
      };
      const create = async (name: string) => {
        const created = await post<{ agent: { id: string; revision: number } }>('/api/agents', { revision: await listRevision(), name });
        assert.equal(created.status, 201, JSON.stringify(created.result));
        return created.result.agent;
      };
      const bind = async (agent: { id: string; revision: number }, path: string | null) => {
        const saved = await post<{ agent: { revision: number; projectFolder?: { access: string } } }>('/api/agents/' + agent.id,
          { action: 'edit', revision: agent.revision, projectFolder: path && { path, confirm: true } });
        assert.equal(saved.status, 200, JSON.stringify(saved.result));
        agent.revision = saved.result.agent.revision;
        return saved.result.agent.projectFolder?.access;
      };
      const alpha = folder('alpha');
      const beta = folder('beta');
      const writer = await create('Synthetic writer');
      assert.equal(await bind(writer, alpha), 'write');
      const reader = await create('Synthetic reader');
      assert.equal(await bind(reader, alpha), 'read');
      // beta keeps two read-only assistants once its writer lets go of the folder.
      const former = await create('Synthetic former writer');
      assert.equal(await bind(former, beta), 'write');
      const pairA = await create('Synthetic pair A');
      const pairB = await create('Synthetic pair B');
      assert.equal(await bind(pairA, beta), 'read');
      assert.equal(await bind(pairB, beta), 'read');
      assert.equal(await bind(former, null), undefined);
      const plain = await create('Synthetic bot');

      const listed = await browser.evaluate<{ agents: { id: string; kind: string }[]; projectsWithoutOrchestrator: { path: string; assistants: string[] }[] }>(
        `fetch('/api/bootstrap').then(r => r.json()).then(({ csrf }) => fetch('/api/agents', { headers: { 'x-oep-csrf': csrf } })).then(r => r.json())`);
      assert.deepEqual(Object.fromEntries(listed.agents.map(({ id, kind }) => [id, kind])), { main: 'main', bi: 'bot', [writer.id]: 'project',
        [reader.id]: 'bot', [former.id]: 'bot', [pairA.id]: 'bot', [pairB.id]: 'bot', [plain.id]: 'bot' });
      assert.deepEqual(listed.projectsWithoutOrchestrator, [{ path: beta, assistants: ['Synthetic pair A', 'Synthetic pair B'] }]);

      const bots = ['main', 'bi', reader.id, former.id, pairA.id, pairB.id, plain.id];
      const showSidebar = async (width: number) => {
        if (width >= 600) return;
        await browser.evaluate(`(() => { if (document.querySelector('#session-sidebar').hidden) document.querySelector('#toggle-sidebar').click(); })()`);
        await browser.ready("!document.querySelector('#session-sidebar').hidden");
      };
      for (const [locale, width] of [['zh-TW', 390], ['en', 1440]] as const) {
        await t.test(locale + ' at ' + width + ' px', async () => {
          const words = copy[locale];
          await browser.command('Emulation.setDeviceMetricsOverride', { width, height: 860, deviceScaleFactor: 1, mobile: false });
          await browser.evaluate(`localStorage.removeItem('oep.notice.project-orchestrators'); localStorage.setItem('oep.locale', ${JSON.stringify(locale)}); location.reload()`);
          await browser.ready(`document.documentElement.lang === ${JSON.stringify(locale)} && ${get(`#project-rail-list [data-project-agent="${writer.id}"]`)}`);
          await showSidebar(width);

          const agentRows = await browser.evaluate<string[]>(`[...document.querySelectorAll('#agent-list [data-agent]')].map(row => row.dataset.agent)`);
          assert.deepEqual(agentRows, bots, 'the Assistant list shows Main, BI and the bots only');
          assert.equal(await text('#assistant-count'), String(bots.length));
          const projectRows = await browser.evaluate<string[]>(`[...document.querySelectorAll('#project-rail-list [data-project-agent]')].map(row => row.dataset.projectAgent)`);
          assert.deepEqual(projectRows, [writer.id], 'each project shows once, by its orchestrator');
          assert.equal(await text(`#project-rail-list [data-project-agent="${writer.id}"] .project-rail-open strong`), 'alpha');

          // A bot that reads a project folder is deleted like any bot; archiving belongs to project rows.
          const readerMenu = `#agent-list [data-agent="${reader.id}"] .menu-actions`;
          assert.equal(await browser.evaluate(`!!${get(readerMenu + ' [data-archive-project]')}`), false);
          assert.equal(await text(readerMenu + ' [data-delete-agent]'), words.remove);

          await visible('#project-orchestrator-notice');
          const notice = await text('#project-orchestrator-notice');
          assert.ok(notice.includes(words.moved), notice);
          assert.ok(notice.includes(words.orphan), notice);
          assert.equal(await browser.evaluate(`${get('#project-orchestrator-notice [data-project-without-orchestrator]')}.title`), beta);
          assert.equal(await browser.evaluate<boolean>('document.documentElement.scrollWidth <= innerWidth'), true);
          assert.equal(await text('#project-orchestrator-notice .project-notice-dismiss'), words.dismiss);
          await click('#project-orchestrator-notice .project-notice-dismiss');
          await browser.ready(`${get('#project-orchestrator-notice')}.hidden`);

          // Told once: the notice stays away after a reload.
          await browser.evaluate('location.reload()');
          await browser.ready(get(`#project-rail-list [data-project-agent="${writer.id}"]`));
          assert.equal(await browser.evaluate(`${get('#project-orchestrator-notice')}.hidden`), true);
        });
      }
    } finally { await browser.close(); }
  } finally { await adapter.close(); }
});
