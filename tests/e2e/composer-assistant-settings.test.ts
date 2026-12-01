import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { guardedFixtureDirectory } from '../project-test-directory.ts';
import { chromium } from './chromium.ts';
import { dataDirectory } from './test-data.ts';
import { webAPI } from './web-api.ts';

test('the composer gear opens settings for the current session assistant in both locales and layouts', async t => {
  const root = join(dataDirectory(), 'gear');
  mkdirSync(root, { recursive: true });
  const workspace = guardedFixtureDirectory('oep-gear-');
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  const alias = 'synthetic-gear';
  const runtime = {
    root, version: '2.3.2', alias, gatewayCursor: () => 0, gatewaySince: () => [],
    aliases: [alias], builtInAliases: [alias], credentialsConfigured: true,
    aliasHealth: () => [{ alias, healthy: true }],
    checkAliases: async () => true, setTurnBoundary: () => undefined, redact: (value: string) => value,
    endpoint: { request: async () => new Response(null, { status: 503 }) },
    client: {
      session: { create: async (profile: object) => ({ ...profile, id: randomUUID() }) },
      message: { list: async () => ({ data: [] }) },
    },
  } as unknown as Runtime;
  const projectSecretStore = { read: () => undefined, write: () => {}, remove: () => {}, list: () => [] };
  const adapter = await startAdapter(root, runtime, () => {}, false, undefined, undefined, undefined, undefined, undefined,
    { projectSecretStore });
  try {
    const api = await webAPI(adapter.pairURL());
    const json = async (response: Response, status = 200) => {
      const result = await response.json();
      assert.equal(response.status, status, JSON.stringify(result));
      return result;
    };
    const names = { main: 'Synthetic main assistant', project: 'Synthetic project assistant' };
    const { agent: main } = await json(await api.get('/api/agents/main'));
    await json(await api.post('/api/agents/main', { action: 'edit', revision: main.revision, name: names.main }));
    const { revision } = await json(await api.get('/api/agents'));
    const { agent: project } = await json(await api.post('/api/agents', { revision, name: names.project,
      projectFolder: { path: workspace, classification: 'unclassified', confirm: true } }), 201);

    const page = await chromium(join(root, 'br'));
    try {
      const gear = '#composer-agent-settings';
      const get = (selector: string) => 'document.querySelector(' + JSON.stringify(selector) + ')';
      const click = (selector: string) => page.evaluate(get(selector) + '.click()');
      const press = async (key: string, windowsVirtualKeyCode: number, text?: string) => {
        const event = { key, code: key, windowsVirtualKeyCode };
        await page.command('Input.dispatchKeyEvent', { type: 'keyDown', text, ...event });
        await page.command('Input.dispatchKeyEvent', { type: 'keyUp', ...event });
      };
      const panel = '#chat-files #agent-view';
      const closed = `!${get(panel + ' #agent-title')}`;
      await page.command('Emulation.setFocusEmulationEnabled', { enabled: true });
      await page.command('Page.navigate', { url: adapter.pairURL() });
      await page.ready("!!document.querySelector('[data-agent=main]') && location.hash === ''");
      assert.equal(await page.evaluate(`${get(gear)}.disabled`), true, 'The gear is disabled without a session');
      assert.equal(await page.evaluate(`${get('#prompt')}.disabled`), false, 'The prompt accepts typing without a session');
      const mainSession = await page.evaluate<string>(`(async () => {
        const { csrf } = await (await fetch('/api/bootstrap')).json();
        const response = await fetch('/api/projects/default/sessions', { method: 'POST',
          headers: { 'content-type': 'application/json', 'x-oep-csrf': csrf }, body: JSON.stringify({ agent: 'inspector' }) });
        return (await response.json()).id;
      })()`);
      const sessions = [
        { name: names.main, open: `[data-session="${mainSession}"]` },
        { name: names.project, open: `[data-project-agent="${project.id}"] .project-rail-open` },
      ];

      for (const locale of ['zh-TW', 'en'] as const) {
        const label = locale === 'zh-TW' ? '智能體設定' : 'Assistant settings';
        const save = locale === 'zh-TW' ? '儲存智能體設定' : 'Save assistant settings';
        for (const width of [390, 1440]) {
          const where = `${locale} ${width}px`;
          await page.command('Emulation.setDeviceMetricsOverride', { width, height: 890, deviceScaleFactor: 1, mobile: false });
          await page.evaluate(`document.documentElement.dataset.stale = 'true';
            localStorage.setItem('oep.locale', ${JSON.stringify(locale)}); location.reload()`);
          for (const { name, open } of sessions) {
            await page.ready(`!document.documentElement.dataset.stale && document.documentElement.lang === '${locale}' &&
              !!${get(open)}`);
            await click(open);
            await page.ready(`${get('#top-agent')}.textContent === ${JSON.stringify(name)} && !${get(gear)}.disabled`);
            assert.deepEqual(await page.evaluate(`(() => {
              const button = ${get(gear)};
              return [button.previousElementSibling.id, button.getAttribute('aria-label'), button.title, button.type,
                button.querySelector('svg').getAttribute('aria-hidden'), button.textContent.trim()];
            })()`), ['microphone', label, label, 'button', 'true', ''], where);

            // Dictation is off here. Show its button for one measurement to check the order and wrapping beside it.
            const layout = await page.evaluate<{ fits: boolean; inside: boolean; after: boolean; width: number;
              height: number; send: number }>(`(() => {
              const button = ${get(gear)};
              const microphone = ${get('#microphone')};
              microphone.hidden = false;
              const box = button.getBoundingClientRect();
              const before = microphone.getBoundingClientRect();
              microphone.hidden = true;
              return { fits: document.documentElement.scrollWidth <= innerWidth,
                inside: box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight,
                after: box.left >= before.right && box.top < before.bottom && box.bottom > before.top,
                width: box.width, height: box.height, send: ${get('#send')}.getBoundingClientRect().height };
            })()`);
            assert.deepEqual([layout.fits, layout.inside, layout.after], [true, true, true], where);
            assert.ok(Math.abs(layout.height - layout.send) < 1.5, `${where}: gear ${layout.height}, send ${layout.send}`);
            assert.ok(Math.abs(layout.width - layout.height) < 1.5, `${where}: gear is not square`);
            if (width === 390) assert.ok(layout.width >= 40 && layout.height >= 40, where + ': touch target');

            await page.evaluate(`${get('#prompt')}.focus()`);
            for (let step = 0; step < 8 && await page.evaluate('document.activeElement.id') !== gear.slice(1); step++) {
              await press('Tab', 9);
            }
            assert.deepEqual(await page.evaluate(`[document.activeElement.id,
              getComputedStyle(document.activeElement).outlineStyle, getComputedStyle(document.activeElement).outlineWidth]`),
            [gear.slice(1), 'solid', '2px'], where + ': keyboard focus is visible');
            await press('Enter', 13, '\r');
            await page.ready(`${get(panel + ' #agent-title')}?.textContent === ${JSON.stringify(name)} &&
              ${get(panel + ' #save-assistant')}?.checkVisibility()`);
            assert.deepEqual(await page.evaluate(`[${get('#save-assistant')}.textContent,
              document.querySelectorAll('#agent-tabs [role=tab]').length,
              document.querySelector('#agent-tabs [role=tab]').getAttribute('aria-selected'),
              document.documentElement.scrollWidth <= innerWidth]`), [save, 7, 'true', true], where);
            await press('Escape', 27);
            await page.ready(closed);
            assert.equal(await page.evaluate('document.activeElement.id'), gear.slice(1), where + ': focus returns');

            const colors = [];
            for (const scheme of ['light', 'dark']) {
              await page.command('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
              colors.push(await page.evaluate<string[]>(`(() => {
                const style = getComputedStyle(${get(gear)});
                return [style.color, style.backgroundColor, getComputedStyle(${get(gear + ' svg')}).stroke,
                  getComputedStyle(document.body).color];
              })()`));
            }
            for (const [color, , stroke, text] of colors) assert.deepEqual([stroke, color], [color, text], where);
            assert.notEqual(colors[0][0], colors[1][0], where + ': the icon follows the theme');
            assert.notEqual(colors[0][1], colors[1][1], where + ': the surface follows the theme');
          }
        }
      }
    } finally { await page.close(); }
  } finally { await adapter.close(); }
});
