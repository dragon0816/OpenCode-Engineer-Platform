// Owner request 2026-12-11: every card in the 專案 (Projects) sidebar shows the computer the project was opened on, below
// the assistant name, truncated with a tooltip, and the existing "selected computer is not available" state beside it
// when the host cannot be used. Set OEP_CAPTURE_PROJECT_COMPUTER=1 to save light and dark screenshots to
// docs/validation/project-computer. Synthetic fixtures only: the computer names are written into the test's own data
// folder, so no real computer name appears on screen.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { guardedFixtureDirectory } from '../project-test-directory.ts';
import { chromium } from './chromium.ts';
import { dataDirectory } from './test-data.ts';

const copy = {
  'zh-TW': { title: '執行電腦：', unavailable: '目前無法使用所選的執行電腦。' },
  en: { title: 'Run on: ', unavailable: 'The selected computer is not available.' },
} as const;
const shortName = 'OEP-SYNTH-01';
const longName = 'OEP-SYNTHETIC-ENGINEERING-WORKSTATION-WITH-A-VERY-LONG-NAME-0042';
const retiredName = 'OEP-SYNTH-LAB';

test('project cards show the computer name, truncate a long one and show an unavailable host', {
  timeout: 300_000, skip: process.platform !== 'win32',
}, async t => {
  const root = dataDirectory();
  const fixture = guardedFixtureDirectory('oep-project-computer-browser-');
  t.after(() => rm(fixture, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 }));
  const runtime = {
    root, version: '2.3.2', alias: 'synthetic-computer', gatewayCursor: () => 0, gatewaySince: () => [],
    aliases: ['synthetic-computer'], builtInAliases: ['synthetic-computer'], credentialsConfigured: true,
    aliasHealth: () => [{ alias: 'synthetic-computer', healthy: true }],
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
  const capture = process.env.OEP_CAPTURE_PROJECT_COMPUTER === '1';
  const shots = join('docs', 'validation', 'project-computer');
  const browser = await chromium(join(root, 'project-computer-browser'));
  try {
    const get = (selector: string) => 'document.querySelector(' + JSON.stringify(selector) + ')';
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
      assert.equal(created.status, 201, JSON.stringify(created.result));
      return created.result.agent.id;
    };
    const short = await create('Synthetic rpn assistant', join(fixture, 'synthetic-rpn'));
    const long = await create('Synthetic long assistant', join(fixture, 'synthetic-long'));
    const retired = await create('Synthetic retired assistant', join(fixture, 'synthetic-retired'));
    {
      using db = new DatabaseSync(join(root, 'web.sqlite'));
      const name = db.prepare('UPDATE assistant_project_computers SET computer_name=? WHERE agent_id=?');
      name.run(shortName, short);
      name.run(longName, long);
      name.run(retiredName, retired);
      // A host ID this OEP no longer knows reads as unavailable.
      db.prepare("UPDATE assistant_project_locations SET host_id='synthetic-retired-host' WHERE agent_id=?").run(retired);
    }
    const card = (id: string) => `#project-rail-list [data-project-agent="${id}"]`;
    const showSidebar = async (width: number) => {
      if (width > 900) return;
      await browser.evaluate(`(() => { if (document.querySelector('#session-sidebar').hidden) document.querySelector('#toggle-sidebar').click(); })()`);
      await browser.ready("!document.querySelector('#session-sidebar').hidden");
      await new Promise(resolve => setTimeout(resolve, 300));
    };
    for (const [locale, width, scheme] of [['zh-TW', 1440, 'light'], ['zh-TW', 1440, 'dark'], ['en', 390, 'light'], ['en', 390, 'dark'],
      ['zh-TW', 960, 'light']] as const) {
      await t.test(`${locale} at ${width} px, ${scheme}`, async () => {
        const words = copy[locale];
        await browser.command('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
        await browser.command('Emulation.setDeviceMetricsOverride', { width, height: 860, deviceScaleFactor: 1, mobile: false });
        await browser.evaluate(`localStorage.setItem('oep.locale', ${JSON.stringify(locale)}); location.reload()`);
        await browser.ready(`document.documentElement.lang === ${JSON.stringify(locale)} && !!${get(card(retired) + ' .project-rail-computer')}`);
        await showSidebar(width);
        const state = (id: string) => browser.evaluate<{
          lines: string[]; computer: string; title: string; unavailable: string | null; truncated: boolean; nameFits: boolean;
          visible: boolean; menuBeside: boolean; menuVisible: boolean;
        }>(`(() => {
          const row = ${get(card(id))};
          const open = row.querySelector('.project-rail-open');
          const line = open.querySelector('.project-rail-computer');
          const name = line.querySelector('.project-rail-computer-name');
          const menu = row.querySelector('summary').getBoundingClientRect();
          const button = open.getBoundingClientRect();
          return {
            lines: [...open.children].map(child => child.tagName),
            computer: name?.textContent ?? '',
            title: line.title,
            unavailable: line.querySelector('.project-rail-host-unavailable')?.textContent ?? null,
            truncated: name ? name.scrollWidth > name.clientWidth : false,
            nameFits: name ? name.getBoundingClientRect().right <= button.right : true,
            visible: line.checkVisibility(),
            menuBeside: menu.left >= button.right - 1 && menu.top < button.bottom && menu.bottom > button.top,
            menuVisible: menu.width > 0 && menu.right <= innerWidth,
          };
        })()`);
        const shortCard = await state(short);
        assert.deepEqual(shortCard.lines, ['STRONG', 'SMALL', 'SMALL'], 'folder, assistant, then the computer line');
        assert.equal(shortCard.computer, shortName);
        assert.equal(shortCard.title, words.title + shortName);
        assert.equal(shortCard.unavailable, null);
        assert.equal(shortCard.truncated, false);
        assert.equal(shortCard.visible, true);
        assert.equal(shortCard.menuBeside, true, 'the ⋯ menu stays beside the card');

        const longCard = await state(long);
        assert.equal(longCard.computer, longName);
        assert.equal(longCard.title, words.title + longName, 'the tooltip carries the full name');
        assert.equal(longCard.truncated, true, 'a long name is cut with an ellipsis');
        assert.equal(longCard.nameFits, true);
        assert.equal(longCard.menuBeside, true);
        assert.equal(longCard.menuVisible, true);

        const retiredCard = await state(retired);
        assert.equal(retiredCard.computer, retiredName);
        assert.equal(retiredCard.truncated, false, 'the unavailable state wraps below instead of cutting the name');
        assert.equal(retiredCard.unavailable, words.unavailable);
        assert.equal(retiredCard.title, words.title + retiredName + ' · ' + words.unavailable);
        assert.equal(await browser.evaluate<boolean>('document.documentElement.scrollWidth <= innerWidth'), true, 'no horizontal page scroll');
        assert.equal(await browser.evaluate<boolean>(`getComputedStyle(${get(card(long) + ' .project-rail-computer-name')}).textOverflow === 'ellipsis'`), true);
        if (capture && width !== 960) {
          await browser.evaluate(`${get('#rail-projects')}.scrollIntoView({ block: 'start' })`);
          await new Promise(resolve => setTimeout(resolve, 300));
          mkdirSync(shots, { recursive: true });
          const { data } = await browser.command<{ data: string }>('Page.captureScreenshot', { format: 'png', fromSurface: true });
          writeFileSync(join(shots, `${locale}-${width <= 900 ? 'narrow' : 'wide'}-${scheme}.png`), Buffer.from(data, 'base64'));
        }
      });
    }
  } finally {
    await browser.close();
    await adapter.close();
  }
});
