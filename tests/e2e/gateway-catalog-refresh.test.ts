// Colleague report (built-in gateway serving gpt-5.4-mini, gpt-5.5 and gpt-5.4): OEP started before the gateway answered
// /v1/models, kept the built-in stand-in list (Settings: 「目前使用內建清單」) and sent claude-haiku-4-5-20251001, which the
// gateway refused with 400 "Invalid model name". With the pinned OpenCode and a synthetic gateway:
// - the gateway's list cannot be read at start: the built-ins stand in, and the 400 for the unserved one is noticed;
// - as soon as the gateway answers /v1/models, OEP reads it without a restart: Settings offers only the served models, this
//   run's models drop the unserved built-in, and later health checks never send it again;
// - when the gateway later says a model in use is not served, OEP reads the list again instead of retrying that model.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { startRuntime } from '../../apps/launcher/src/runtime.ts';
import { helperAdapterRuntime } from '../fixtures/external-helpers/memory-cli.ts';
import { chromium } from './chromium.ts';
import { selectLocale } from './gui-locales.ts';
import { dataDirectory } from './test-data.ts';
import { webAPI } from './web-api.ts';

const builtIns = ['gpt-5.4-mini', 'claude-haiku-4-5-20251001'];

test('the built-in model list only stands in until the gateway answers /v1/models, which OEP reads as soon as it can',
  { timeout: 240_000 }, async () => {
    const root = mkdtempSync(join(dataDirectory(), 'catalog-refresh-'));
    const profile = join(root, 'profile');
    mkdirSync(profile);
    let served = ['gpt-5.4-mini', 'gpt-5.5', 'gpt-5.4'];
    let listing = false;
    let listings = 0;
    let healthFailure: 'rate-limit' | 'transport' | undefined;
    const asked: string[] = [];
    const synthetic: typeof fetch = async (target, init) => {
      const path = new URL(String(target)).pathname;
      if (path.endsWith('/models')) {
        listings++;
        return listing ? Response.json({ object: 'list', data: served.map(id => ({ object: 'model', id })) }) : new Response(null, { status: 503 });
      }
      if (path.endsWith('/model/info')) return new Response(null, { status: 404 });
      const body = JSON.parse(String(init?.body)) as { model: string; stream?: boolean };
      asked.push(body.model);
      if (healthFailure === 'rate-limit') return new Response(null, { status: 429 });
      if (healthFailure === 'transport') throw new TypeError('Synthetic connection refused');
      if (!served.includes(body.model)) {
        return Response.json({ error: { message: `Invalid model name passed in model=${body.model}` } }, { status: 400 });
      }
      const text = String(init?.body).includes('Reply with exactly OEP-READY.') ? 'OEP-READY' : 'Synthetic reply';
      return Response.json({ choices: [{ message: { role: 'assistant', content: text }, finish_reason: 'stop' }] });
    };
    const runtime = await startRuntime(root, { url: 'http://example.invalid/v1', alias: builtIns[0], aliases: builtIns, key: randomUUID(),
      isolatedJob: true, fetch: synthetic }, profile);
    try {
      assert.deepEqual(runtime.aliases, builtIns, 'no gateway list yet: the built-ins stand in');
      assert.ok(asked.includes('claude-haiku-4-5-20251001'), 'the start-up health check met the unserved built-in');
      assert.equal(runtime.modelsCurrent, false);
      const app = await startAdapter(root, runtime, () => {}, false, undefined, undefined, undefined, undefined, undefined,
        { catalogRefreshMs: 100 });
      try {
        const api = await webAPI(app.pairURL());
        type Settings = { discoveredAt: number | null; choices: string[]; selected: string[]; configuredDefaultAlias: string;
          restartRequired: boolean; gatewayAvailable?: boolean };
        const settings = async () => await (await api.get('/api/settings/model')).json() as Settings;
        const until = async (check: (value: Settings) => boolean) => {
          const deadline = Date.now() + 20_000;
          for (;;) {
            const value = await settings();
            if (check(value)) return value;
            if (Date.now() > deadline) assert.fail('Settings did not change: ' + JSON.stringify(value));
            await new Promise(resolve => setTimeout(resolve, 100));
          }
        };
        const before = await settings();
        assert.equal(before.discoveredAt, null, 'Settings says the built-in list is in use');
        assert.deepEqual(before.choices, builtIns);

        // The gateway becomes reachable: OEP reads its list on its own, without a restart.
        listing = true;
        const after = await until(value => value.discoveredAt !== null);
        assert.deepEqual(after.choices, served, 'only the served models are offered');
        assert.deepEqual([after.selected, after.configuredDefaultAlias], [['gpt-5.4-mini'], 'gpt-5.4-mini']);
        assert.equal(after.restartRequired, false, 'this run already uses only served models');
        assert.deepEqual(runtime.aliases, ['gpt-5.4-mini']);
        assert.equal(runtime.alias, 'gpt-5.4-mini');
        assert.equal(runtime.modelsCurrent, true);

        // A settled catalog does not cause recurring /v1/models probes.
        assert.equal(after.gatewayAvailable, true);
        const lastListing = listings;
        await new Promise(resolve => setTimeout(resolve, 350));
        assert.equal(listings, lastListing);

        const testModel = async (healthy: boolean) => {
          const tested = await api.post('/api/settings/model/test', { alias: 'gpt-5.4-mini' });
          assert.equal(tested.status, 200);
          assert.deepEqual(await tested.json(), { healthy });
          assert.equal((await settings()).gatewayAvailable, true, 'testing one alias keeps the Gateway available');
        };
        healthFailure = 'rate-limit';
        await testModel(false);
        healthFailure = undefined;
        await testModel(true);
        healthFailure = 'transport';
        await testModel(false);
        await testModel(false);
        assert.equal(listings, lastListing);
        healthFailure = undefined;
        await testModel(true);

        const mark = asked.length;
        assert.equal((await api.post('/api/settings/model/recheck', {})).status, 200);
        assert.deepEqual(asked.slice(mark), ['gpt-5.4-mini'], 'health checks no longer send the unserved built-in');

        // Later the gateway stops serving the model in use: a 400 for it makes OEP read the list again, not retry it.
        served = ['gpt-5.5', 'gpt-5.4'];
        assert.equal((await api.post('/api/settings/model/test', { alias: 'gpt-5.4-mini' })).status, 200);
        const changed = await until(value => value.choices.length === 2);
        assert.deepEqual([changed.choices, changed.selected], [served, ['gpt-5.5']]);
        assert.equal(changed.restartRequired, true, 'a newly served model reaches OpenCode after the restart Settings offers');
      } finally { await app.close(); }
    } finally { await runtime.stop(); }
  });

test('an empty Main conversation uses the Gateway default when its selected alias disappears', { timeout: 90_000 }, async () => {
  const root = mkdtempSync(join(dataDirectory(), 'draft-model-'));
  const initial = 'synthetic-default';
  const alternate = 'synthetic-alternate';
  const aliases = [initial, alternate];
  const runtime = Object.assign(helperAdapterRuntime(root, initial), {
    aliases, builtInAliases: [...aliases], gatewayReachable: true,
    aliasHealth: () => aliases.map(alias => ({ alias, healthy: true })),
  });
  const app = await startAdapter(root, runtime, () => {}, true);
  let page: Awaited<ReturnType<typeof chromium>> | undefined;
  try {
    const api = await webAPI(app.pairURL());
    page = await chromium(join(root, 'c'));
    const element = (selector: string) => `document.querySelector(${JSON.stringify(selector)})`;
    const click = async (selector: string) => {
      await page!.ready(`${element(selector)}?.checkVisibility() && !${element(selector)}.disabled`, 25_000);
      await page!.evaluate(`${element(selector)}.click()`);
    };
    const modelName = element('#composer-model-name');
    const notice = element('#session-model-fallback');
    await page.command('Page.navigate', { url: app.pairURL() });
    await page.ready(`${modelName}?.textContent === ${JSON.stringify(initial)}`, 25_000);
    await selectLocale(page, 'en');
    await click('#open-model-picker');
    await click(`[data-model-choice="${alternate}"]`);
    await page.ready(`${modelName}.textContent === ${JSON.stringify(alternate)}`);
    assert.equal(await page.evaluate('localStorage.getItem("oep.activeSession")'), null);
    aliases.pop();
    await page.ready(`${modelName}.textContent === ${JSON.stringify(initial)} && ${notice}.textContent.includes('The previous model was removed.')`, 25_000);
    await click('#new-session');
    await page.ready('Boolean(localStorage.getItem("oep.activeSession"))', 25_000);
    assert.match(await page.evaluate(`${notice}.textContent`) as string, /This session now uses the default model synthetic-default/);
    const { agents } = await (await api.get('/api/agents')).json();
    const workspace = agents.find((agent: { id: string }) => agent.id === 'main').workspaces[0].id;
    const created = await (await api.get(`/api/agents/main/workspaces/${workspace}/sessions`)).json();
    assert.equal(created.length, 1);
    assert.deepEqual(created[0].modelSelection, { provider: 'gateway', model: initial });
  } finally {
    await page?.close();
    await app.close();
  }
});
