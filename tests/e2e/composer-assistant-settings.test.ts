import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { startRuntime } from '../../apps/launcher/src/runtime.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { until } from '../../scripts/phase0/probe-http.ts';
import { memoryHelper } from '../fixtures/external-helpers/memory-cli.ts';
import { guardedFixtureDirectory } from '../project-test-directory.ts';
import { chromium } from './chromium.ts';
import { dataDirectory } from './test-data.ts';
import { completion, type WireRequest } from './synthetic-completion.ts';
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
      // Without a session the composer belongs to Main: sending starts a Main session (DECISIONS 2026-12-07 「Keep the
      // workbench usable without the Gateway」), so the gear opens Main's settings.
      assert.equal(await page.evaluate(`${get(gear)}.disabled`), false, 'The gear is enabled without a session');
      assert.equal(await page.evaluate(`${get('#prompt')}.disabled`), false, 'The prompt accepts typing without a session');
      await click(gear);
      await page.ready(`${get(panel + ' #agent-title')}?.textContent === ${JSON.stringify(names.main)}`);
      await press('Escape', 27);
      await page.ready(closed);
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

test('saving a project assistant keeps the existing chat on Claude Code; its own model choice switches to m1 and back', { timeout: 150_000 }, async t => {
  const root = dataDirectory();
  const workspace = guardedFixtureDirectory('oep-model-settings-');
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  mkdirSync(join(root, 'runtime'));
  const aliases = ['m0', 'm1'];
  const gatewayTurns: string[] = [];
  const runtime = await startRuntime(join(root, 'runtime'), {
    url: 'http://gateway.example.invalid/v1', key: randomUUID(), alias: aliases[0], aliases, isolatedJob: true, fetch: async (target, init) => {
      const path = new URL(String(target)).pathname;
      if (path === '/v1/models') return Response.json({ object: 'list', data: aliases.map(id => ({ id })) });
      if (path.endsWith('/model/info')) return new Response(null, { status: 404 });
      const { model, stream } = JSON.parse(String(init?.body)) as WireRequest & { stream?: boolean };
      if (!stream) return Response.json({ choices: [{ message: { content: 'OEP-READY' } }] });
      gatewayTurns.push(model);
      return completion(model, [{ role: 'assistant', content: 'Synthetic gateway reply' }], 'stop');
    },
  }, join(root, 'profile'));
  const helper = memoryHelper(root);
  try {
    const app = await startAdapter(root, runtime, () => {}, false, undefined, undefined, {
      executor: helper.executor, intakeFixture: () => ({ installation: 'detected', login: 'signedIn', version: '1.2.3' }),
    });
    try {
      const api = await webAPI(app.pairURL());
      const json = async (response: Response, status = 200) => {
        const result = await response.json();
        assert.equal(response.status, status, JSON.stringify(result));
        return result;
      };
      const settings = '/api/settings/external-helpers';
      const provider = 'claude_code';
      const helpers = await json(await api.get(settings));
      const { revision } = helpers.find((entry: { provider: string }) => entry.provider === provider);
      await json(await api.post(settings, { provider, revision, enabled: true }));
      await json(await api.post(settings + '/recheck', { provider }));
      const choices = await json(await api.get('/api/agents'));
      const { agent } = await json(await api.post('/api/agents', { revision: choices.revision, name: 'Synthetic git143',
        modelSource: provider, projectFolder: { path: workspace, classification: 'unclassified', confirm: true } }), 201);
      const agentRoute = '/api/agents/' + agent.id;
      const page = await chromium(join(root, 'browser'));
      try {
        const project = `[data-project-agent="${agent.id}"] .project-rail-open`;
        const active = "document.querySelector('[aria-current=true][data-session]')?.dataset.session";
        const select = "document.querySelector('#agent-model')";
        const click = (selector: string) => page.evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
        await page.command('Page.navigate', { url: app.pairURL() });
        await page.ready(`document.querySelector(${JSON.stringify(project)}) && !location.hash`);
        await click(project);
        await page.ready(`${active} && !document.querySelector('#composer-agent-settings').disabled`, 30_000);
        const session = await page.evaluate<string>(active);
        const route = agentRoute + '/workspaces/' + agent.workspaces.find((entry: { isDefault: boolean }) => entry.isDefault).id +
          '/sessions/' + session;
        await click('#composer-agent-settings');
        await page.ready(select);
        await click('#agent-tab-model');
        assert.equal(await page.evaluate(select + '.value'), 'external:claude_code');
        const save = async (value: string, source: string) => {
          await page.evaluate(`(() => { const select = ${select}; select.value = ${JSON.stringify(value)};
            select.dispatchEvent(new Event('change', { bubbles: true })); })()`);
          await click('#save-assistant');
          await page.ready(`!document.querySelector('#save-assistant')?.disabled && ${select}?.value === ${JSON.stringify(value)}`);
          await until(async () => {
            const detail = await json(await api.get(agentRoute));
            return detail.agent.modelSource === source && detail.agent.defaultModel === 'm1' || undefined;
          }, 12_000);
        };
        const send = async (text: string) => {
          const id = randomUUID();
          await json(await api.post(route + '/turns', { id, text, attachments: [], workbook: false }), 202);
          return await until(async () => {
            const state = await json(await api.get(route + '/state'));
            const run = state.runs.find((entry: { id: string }) => entry.id === id);
            return run && ['failed', 'cancelled', 'verified', 'indeterminate'].includes(run.state) ? run : undefined;
          }, 30_000);
        };

        // Saving the assistant changes the default of later conversations; this conversation keeps the source it was
        // created with (DECISIONS 2026-12-07 「Store picker choices with the conversation」).
        await save('m1', 'gateway');
        assert.equal((await send('Synthetic message kept on Claude Code')).state, 'verified');
        assert.deepEqual(gatewayTurns, []);
        assert.equal(helper.launched.length, 1);
        // The conversation's own model choice switches it to m1 and back to Claude Code.
        await json(await api.post(route + '/model', { selection: { provider: 'gateway', model: 'm1' } }));
        assert.equal((await send('Synthetic message for Gateway')).state, 'verified');
        assert.deepEqual(gatewayTurns, ['m1']);
        assert.equal(helper.launched.length, 1);
        await save('external:claude_code', provider);
        await json(await api.post(route + '/model', { selection: { provider, model: null } }));
        assert.equal((await send('Synthetic message for Claude Code')).state, 'verified');
        assert.deepEqual(gatewayTurns, ['m1']);
        assert.equal(helper.launched.length, 2);
        assert.equal(await page.evaluate(active), session);
      } finally { await page.close(); }
    } finally { await app.close(); }
  } finally { await runtime.stop(); }
});
