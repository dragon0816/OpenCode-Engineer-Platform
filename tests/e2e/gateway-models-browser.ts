import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { startRuntime } from '../../apps/launcher/src/runtime.ts';
import { jsonInput, listen, send, until } from '../../scripts/phase0/probe-http.ts';
import { chromium } from './chromium.ts';
import { assertWorkbenchFits, selectLocale } from './gui-locales.ts';
import { completion } from './synthetic-completion.ts';
import type { WireRequest } from './synthetic-completion.ts';
import { waitForFixtureBroker } from './web-api.ts';

export async function verifyGatewayModelsInBrowser(root: string, capture: boolean) {
  const profile = join(root, 'profile');
  mkdirSync(profile, { recursive: true });
  const [a, b, c, d] = ['synthetic-model-a', 'synthetic-model-b', 'synthetic-model-c', 'synthetic-model-d'];
  const key = randomUUID();
  const upstreamKey = randomUUID();
  const apiBase = 'https://synthetic-upstream.invalid/v1';
  let mappedModel = 'gpt-5.5';
  let ids = [a, b, c];
  let failDiscovery = false;
  let discoveries = 0;
  let versionedModelInfo = true;
  let modelInfoFallbacks = 0;
  const pinged: string[] = [];
  const routed = new Map<string, string>();
  const busyTurn = 'Synthetic restart busy turn';
  const fallbackTurn = 'Synthetic fallback turn';
  const busySeat = 'synthetic-deferred-restart';
  const releaseBusy = Promise.withResolvers<void>();
  const gateway = await listen(async (request, response) => {
    assert.equal(request.headers.authorization, `Bearer ${key}`);
    if (request.method === 'GET' && request.url === '/v1/search/tools') {
      return send(response, 200, { object: 'list', data: [] });
    }
    if (request.method === 'GET' && request.url === '/v1/models') {
      discoveries++;
      if (failDiscovery) send(response, 503, { detail: key });
      else send(response, 200, { object: 'list', data: ids.map((id) => ({ object: 'model', id })) });
      return;
    }
    if (request.method === 'GET' && (request.url === '/v1/model/info' || request.url === '/model/info')) {
      if (request.url === '/v1/model/info' && !versionedModelInfo) return send(response, 404);
      if (request.url === '/model/info') modelInfoFallbacks++;
      send(response, 200, { data: [
        { model_name: a, litellm_params: { model: 'hosted_vllm/' + mappedModel, api_base: apiBase, api_key: upstreamKey } },
        { model_name: b, litellm_params: { model: 'openai/' + b, api_base: apiBase, api_key: upstreamKey } },
      ] });
      return;
    }
    assert.equal(request.method, 'POST');
    assert.equal(request.url, '/v1/chat/completions');
    const { model, messages, stream } = await jsonInput<WireRequest & { stream: boolean }>(request);
    if (!stream) {
      pinged.push(model);
      send(response, 200, { choices: [{ message: { role: 'assistant', content: 'OEP-READY' }, finish_reason: 'stop' }] });
      return;
    }
    const text = JSON.stringify(messages.findLast((message) => message.role === 'user')?.content);
    for (const prompt of [busyTurn, fallbackTurn]) {
      if (!text.includes(prompt)) continue;
      routed.set(prompt, model);
      if (prompt === busyTurn) await releaseBusy.promise;
    }
    const body = await completion(model, [{ role: 'assistant', content: 'Synthetic model reply' }], 'stop').text();
    response.writeHead(200, { 'content-type': 'text/event-stream' }).end(body);
  });
  let runtime: Awaited<ReturnType<typeof startRuntime>> | undefined;
  let web: Awaited<ReturnType<typeof startAdapter>> | undefined;
  let page: Awaited<ReturnType<typeof chromium>> | undefined;
  let restart = Promise.withResolvers<void>();
  async function closeRuntime() {
    try { await web?.close(); }
    finally {
      web = undefined;
      if (runtime) {
        const result = await runtime.stop();
        runtime = undefined;
        assert.deepEqual({ supervisorExit: result.supervisorExit, childExit: result.childExit, orphans: result.orphans },
          { supervisorExit: 0, childExit: 0, orphans: 0 });
      }
    }
  }
  async function openRuntime() {
    restart = Promise.withResolvers<void>();
    runtime = await startRuntime(mkdtempSync(join(root, 'launch-')),
      { url: gateway.url, key, alias: a, aliases: [a, b], isolatedJob: true }, profile);
    web = await startAdapter(root, runtime, () => undefined, false, () => restart.resolve());
    const url = web.pairURL();
    await page!.command('Page.navigate', { url });
    await page!.ready(`location.origin === ${JSON.stringify(new URL(url).origin)} &&
      document.querySelector('#connection')?.textContent === '已連線' && document.querySelector('#refresh-models')?.disabled === false`);
  }
  try {
    const browser = page = await chromium(join(root, 'chromium'));
    const { evaluate, ready, command } = browser;
    const click = (selector: string) => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
    const choice = (id: string) => `#model-health input[value="${id}"]`;
    const settings = async () => {
      await click('#open-settings');
      await click('#settings-nav [data-section="model"]');
      await ready("!document.querySelector('#settings-model').hidden");
    };
    const values = (selector: string) => evaluate<string[]>(
      `[...document.querySelectorAll(${JSON.stringify(selector)})].map(element => element.value)`);
    const noteField = `#model-health li:has(input[value="${a}"]) .model-note`;
    const setValue = (selector: string, value: string) => evaluate(`{
      const field = document.querySelector(${JSON.stringify(selector)});
      field.value = ${JSON.stringify(value)};
      field.dispatchEvent(new Event('input', { bubbles: true }));
    }`);
    const visible = (selector: string) => ready(`document.querySelector(${JSON.stringify(selector)})?.checkVisibility()`);
    async function assertPicker(selector: string, annotation: string) {
      await visible(selector);
      const shown = await evaluate(`(() => {
        const picker = document.querySelector(${JSON.stringify(selector)});
        const option = [...picker.options].find(option => option.value === ${JSON.stringify(a)});
        const hint = option.querySelector('.model-annotation');
        return { name: option.textContent.includes(${JSON.stringify(a)}), note: hint?.textContent.trim(),
          muted: Boolean(hint && getComputedStyle(hint).color !== getComputedStyle(option).color),
          appearance: getComputedStyle(picker).appearance,
          identity: picker.querySelector('option[value="${b}"] .model-annotation') === null };
      })()`);
      assert.deepEqual(shown, { name: true, note: annotation, muted: true, appearance: 'base-select', identity: true });
    }
    async function checkPickers(annotation: string, prefill: string) {
      for (const locale of ['zh-TW', 'en'] as const) {
        const label = locale === 'zh-TW' ? '模型備註' : 'Model note';
        await selectLocale(browser, locale);
        await settings();
        assert.deepEqual(await evaluate(`(() => {
          const note = document.querySelector(${JSON.stringify(noteField)});
          return { value: note.value, placeholder: note.placeholder, label: note.getAttribute('aria-label'),
            model: document.getElementById(note.getAttribute('aria-describedby')).textContent };
        })()`), { value: prefill, placeholder: label, label, model: a });
        await assertPicker('#default-alias', annotation);
        await click('#open-chat');
        await click('#open-model-picker');
        const modelRow = `[data-model-choice="${a}"]`;
        await visible(modelRow);
        assert.ok((await evaluate<string>(`document.querySelector(${JSON.stringify(modelRow + ' .model-annotation')}).textContent`)).includes(annotation));
        await evaluate("document.querySelector('#model-picker').hidePopover()");
        await click('[data-agent="main"] .agent-row-open');
        await visible('#agent-tab-model');
        await click('#agent-tab-model');
        await assertPicker('#agent-model', annotation);
        await click('#close-agent');
        await click('#new-agent');
        await visible('#assistant-name');
        await setValue('#assistant-name', 'Synthetic model note assistant');
        await click('#agent-next');
        await assertPicker('#agent-model', annotation);
        await click('#close-agent');
        await ready("document.querySelector('#agent-view').hidden");
      }
      await selectLocale(browser, 'zh-TW');
    }
    const composerModels = async (aliases: string[]) => {
      const restoreSettings = await evaluate("!document.querySelector('#settings-view').hidden");
      if (restoreSettings) await click('#open-chat');
      await click('#open-model-picker');
      await visible('[data-model-choice]');
      assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('[data-model-choice]'), item => item.dataset.modelChoice)"), aliases);
      assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('[data-model-provider]'), item => item.dataset.modelProvider)"),
        ['favorites', 'gateway']);
      await evaluate("document.querySelector('#model-picker').hidePopover()");
      if (restoreSettings) await settings();
    };
    const status = (match: string) => ready(`document.querySelector('#model-settings-status').textContent.includes(${JSON.stringify(match)})`);
    const turn = (text: string) => evaluate(`{
      document.querySelector('#prompt').value = ${JSON.stringify(text)};
      document.querySelector('#composer').requestSubmit();
    }`);
    const sessionAlias = (session: string) => evaluate<string>(`fetch('/api/sessions/' + ${JSON.stringify(session)} + '/state')
      .then(response => response.json()).then(value => value.session.alias)`);
    await openRuntime();
    assert.equal(discoveries, 1);
    assert.deepEqual(await values('#model-health input[type=checkbox]'), [a, b, c]);
    assert.deepEqual(await values('#model-health input:checked'), [a, b]);
    await settings();
    const modelRow = (id: string) => `#model-health [data-alias="${id}"]`;
    const visibleChoices = () => values('#model-health li:not([hidden]) input[type=checkbox]');
    const ordered = () => values('#model-health input:checked');
    await setValue('#model-filter', ' GPT-5.5 ');
    assert.deepEqual(await visibleChoices(), [a]);
    assert.equal(await evaluate("document.querySelector('#model-count').textContent"), '顯示 1 個模型，共 3 個');
    await selectLocale(browser, 'en');
    assert.equal(await evaluate("document.querySelector('#settings-model-title').textContent"), 'LLM Provider');
    assert.equal(await evaluate("document.querySelector('#model-count').textContent"), 'Showing 1 of 3 models');
    await click('#disable-models');
    assert.deepEqual(await ordered(), []);
    assert.equal(await evaluate("document.querySelector('#save-model').disabled && document.querySelector('#model-minimum').checkVisibility()"), true);
    await setValue('#model-filter', '');
    await click(choice(a));
    await click(choice(b));
    await click(modelRow(b) + ' .model-favorite');
    assert.equal(await evaluate(`document.querySelector('${modelRow(b)} .model-favorite').getAttribute('aria-pressed')`), 'true');
    assert.equal(await evaluate("document.querySelector('#default-alias').value"), b);
    await evaluate(`{
      window.modelFilterSubmissions = 0;
      document.querySelector('#model-settings').addEventListener('submit', () => window.modelFilterSubmissions++);
      document.querySelector('#model-filter').focus();
    }`);
    await command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    assert.equal(await evaluate('window.modelFilterSubmissions'), 0);
    await click(modelRow(a) + ' .model-favorite');
    await click(modelRow(b) + ' .model-up');
    assert.deepEqual(await ordered(), [b, a]);
    await click('#save-model');
    await status('Saved');
    assert.equal(await evaluate("document.querySelector('#model-restart-bar').hidden"), true);
    assert.deepEqual(await evaluate("fetch('/api/settings/model').then(response => response.json()).then(models => models.selected)"), [b, a]);
    await command('Page.reload');
    await ready("document.querySelector('#refresh-models')?.disabled === false");
    await settings();
    assert.deepEqual(await ordered(), [b, a]);
    await composerModels([b, a]);
    await click(modelRow(b) + ' .model-down');
    await click('#save-model');
    await status('Saved');
    assert.deepEqual(await ordered(), [a, b]);
    await click('#recheck-providers');
    await ready("document.querySelector('#providers-checked').textContent === 'Just checked'");
    assert.ok(await evaluate("document.querySelector('#providers-checked').title.length > 0"));
    await click('#open-chat');
    await click('#new-session');
    await ready("!document.querySelector('#open-model-picker').disabled");
    await checkPickers('→ gpt-5.5', 'gpt-5.5');
    const oldSession = await evaluate<string>("localStorage.getItem('oep.activeSession.default')");
    assert.equal(await sessionAlias(oldSession), a);
    await click('#open-model-picker');
    await click(`[data-model-choice="${b}"]`);
    await ready("document.querySelector('#session-model-status').textContent === '模型已切換'");
    await settings();
    ids = [a, b, c, d];
    const previousFallbacks = modelInfoFallbacks;
    versionedModelInfo = false;
    await click('#refresh-models');
    await status('已重新整理模型清單');
    versionedModelInfo = true;
    assert.equal(discoveries, 2);
    assert.equal(modelInfoFallbacks, previousFallbacks + 1);
    failDiscovery = true;
    await click('#refresh-models');
    await status('已保留目前的清單');
    assert.deepEqual(await values('#model-health input[type=checkbox]'), ids);
    assert.equal(discoveries, 3);
    await click(modelRow(c) + ' .model-row-diagnostics button');
    await ready(`document.querySelector(${JSON.stringify(choice(c))}).closest('li').querySelector('small').textContent === '可用'`);
    assert.equal(pinged.at(-1), c);

    const unsaved = '有尚未儲存的變更';
    const deferred = '目前有對話或工作進行中，完成後會自動套用';
    const confirmText = '設定尚未儲存。要捨棄變更嗎？';
    const selectDefault = (id: string) => evaluate(`{
      const select = document.querySelector('#default-alias');
      select.value = ${JSON.stringify(id)};
      select.dispatchEvent(new Event('change'));
    }`);
    const draftStatus = (dirty: boolean) => ready(`document.querySelector('#model-unsaved').textContent === ${JSON.stringify(dirty ? unsaved : '')} &&
      document.querySelector('#save-model').disabled === ${!dirty}`);
    await draftStatus(false);
    const ownerNote = 'Owner alias note';
    await setValue(noteField, ownerNote);
    await draftStatus(true);
    await click('#save-model');
    await status('已儲存');
    await draftStatus(false);
    assert.equal(await evaluate("document.querySelector('#model-restart-bar').hidden"), true);
    failDiscovery = false;
    mappedModel = 'gpt-5.4';
    await selectDefault(b);
    await draftStatus(true);
    await selectDefault(a);
    await draftStatus(false);
    await click(choice(c));
    await draftStatus(true);
    assert.ok(await evaluate(`(() => {
      const save = document.querySelector('#save-model');
      const actions = save.parentElement;
      return actions.previousElementSibling.matches('.model-choices') && getComputedStyle(actions).position === 'sticky' &&
        getComputedStyle(save).backgroundColor !== getComputedStyle(document.querySelector('#refresh-models')).backgroundColor;
    })()`));
    await evaluate(`{
      window.__modelConfirm = [];
      window.confirm = (text) => { window.__modelConfirm.push(text); return window.__discardModel === true; };
    }`);
    await click('#settings-nav [data-section="assistant"]');
    await ready("!document.querySelector('#settings-model').hidden");
    await click('#open-chat');
    await ready("!document.querySelector('#settings-view').hidden");
    await draftStatus(true);
    assert.deepEqual(await evaluate('window.__modelConfirm'), [confirmText, confirmText]);
    await evaluate('window.__discardModel = true');
    await click('#settings-nav [data-section="assistant"]');
    await ready("!document.querySelector('#settings-assistant').hidden");
    await settings();
    await draftStatus(false);
    assert.deepEqual(await values('#model-health input:checked'), [a, b]);
    await click(choice(c));
    await click('#open-chat');
    await ready("document.querySelector('#settings-view').hidden && !document.querySelector('#send').disabled");
    assert.deepEqual(await evaluate('window.__modelConfirm'), [confirmText, confirmText, confirmText, confirmText]);

    // Exercise the reload and retry checks with a durably accepted turn waiting for the model seat.
    // The live Gateway request starts only when the test can release it.
    await waitForFixtureBroker(runtime!.client, join(root, 'model-work', oldSession));
    // Every turn seat is taken, so the accepted turn waits (three seats by default since 2026-12-02).
    for (let seat = 0; seat < runtime!.modelSeat.size; seat++) runtime!.modelSeat.hold(busySeat + seat);
    await turn(busyTurn);
    const busyRun = () => {
      using db = new DatabaseSync(join(root, 'web.sqlite'), { readOnly: true });
      return db.prepare(`SELECT r.id, r.state FROM web_turns t JOIN runs r ON r.id=t.run_id
        WHERE t.session_id=? ORDER BY t.rowid DESC LIMIT 1`).get(oldSession);
    };
    const accepted = await until(async () => busyRun());
    assert.equal(accepted.state, 'accepted');
    assert.equal(routed.has(busyTurn), false);
    await settings();
    await evaluate(`{
      const fetchRequest = window.fetch;
      window.__modelRestartRequests = 0;
      window.fetch = (path, options) => {
        if (path === '/api/settings/model/restart') window.__modelRestartRequests++;
        return fetchRequest(path, options);
      };
    }`);
    await click(choice(b));
    await click(choice(c));
    await selectDefault(c);
    await click('#save-model');
    await status(deferred);
    await ready("!document.querySelector('#model-restart-bar').hidden && !document.querySelector('#model-restart').disabled");
    await draftStatus(false);
    assert.deepEqual(await evaluate("fetch('/api/settings/model').then(response => response.json()).then(value => value.aliases.map(({ alias }) => alias))"), [a, b]);
    await ready('window.__modelRestartRequests >= 2');
    await click('#settings-nav [data-section="assistant"]');
    await ready("!document.querySelector('#settings-assistant').hidden");
    const requestsBeforeLeaving = await evaluate('window.__modelRestartRequests');
    await delay(2_300);
    assert.equal(await evaluate('window.__modelRestartRequests'), requestsBeforeLeaving);

    await evaluate('window.__beforeReload = true');
    await command('Page.reload');
    await ready("window.__beforeReload !== true && document.querySelector('#connection')?.textContent === '已連線' && !document.querySelector('#refresh-models')?.disabled");
    await settings();
    assert.deepEqual(await values('#model-health input:checked'), [a, c]);
    assert.equal(await evaluate("document.querySelector('#default-alias').value"), c);
    assert.equal(await evaluate("document.querySelector('#model-restart-bar').hidden"), false);
    await click('#model-restart');
    await status(deferred);
    const { csrf } = await evaluate<{ csrf: string }>("fetch('/api/bootstrap').then(response => response.json())");
    for (let seat = 0; seat < runtime!.modelSeat.size; seat++) runtime!.modelSeat.release(busySeat + seat);
    await until(async () => routed.get(busyTurn));
    assert.equal(routed.get(busyTurn), b);
    assert.deepEqual({ ...busyRun() }, { ...accepted, state: 'running' });
    assert.equal(await evaluate(`fetch('/api/settings/model/restart', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-OEP-CSRF': ${JSON.stringify(csrf)} },
      body: '{}',
    }).then(response => response.status)`), 409);
    releaseBusy.resolve();
    await status('正在重新啟動');
    await restart.promise;
    assert.deepEqual({ ...busyRun() }, { ...accepted, state: 'verified' });
    await closeRuntime();
    await openRuntime();
    // The old origin can begin restarting as soon as the busy turn is verified.
    await ready(`(async () => {
      const response = await fetch('/api/sessions/' + ${JSON.stringify(oldSession)} + '/state');
      if (!response.ok) return false;
      const session = await response.json();
      return session.runs.at(-1)?.state === 'verified';
    })()`);
    await ready("document.querySelector('#session-model-status').textContent === '已套用'");
    assert.equal(discoveries, 4);
    assert.deepEqual(runtime!.aliases, [a, c]);
    assert.deepEqual([...runtime!.knowledge!.benchmarks.keys()], [a, c]);
    await ready("document.querySelector('#messages').textContent.includes('Synthetic model reply') && !document.querySelector('#send').disabled");
    await checkPickers('· ' + ownerNote, ownerNote);
    await composerModels([a, c]);
    assert.equal(await evaluate<string>("document.querySelector('#composer-model-name').textContent"), c);
    assert.match(await evaluate<string>("document.querySelector('#session-model-help').textContent"), /下一則訊息/);
    assert.match(await evaluate<string>("document.querySelector('#session-model-fallback').textContent"), /下一則訊息將使用預設模型 synthetic-model-c/);
    assert.equal(await sessionAlias(oldSession), b);
    const rejected = await evaluate<{ status: number; code: string }>(`(async () => {
      const { csrf } = await fetch('/api/bootstrap').then(response => response.json());
      const response = await fetch('/api/sessions/' + ${JSON.stringify(oldSession)} + '/model', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-OEP-CSRF': csrf },
        body: JSON.stringify({ alias: ${JSON.stringify(b)} }),
      });
      return { status: response.status, code: (await response.json()).errorDetail.code };
    })()`);
    assert.deepEqual(rejected, { status: 400, code: 'unapproved-model' });
    await turn(fallbackTurn);
    await ready("document.querySelector('#session-model-fallback').textContent.includes('已改用預設模型 synthetic-model-c')");
    await ready("[...document.querySelectorAll('#messages .assistant')].length === 2 && !document.querySelector('#send').disabled");
    assert.equal(routed.get(fallbackTurn), c);
    assert.equal(await sessionAlias(oldSession), c);
    await click('#new-session');
    await ready(`localStorage.getItem('oep.activeSession.default') !== ${JSON.stringify(oldSession)} && !document.querySelector('#send').disabled`);
    assert.equal(await sessionAlias(await evaluate<string>("localStorage.getItem('oep.activeSession.default')")), c);
    await settings();
    assert.equal(await evaluate("document.querySelector('#model-restart-bar').hidden"), true);
    await status('已套用');
    assert.deepEqual(await values('#model-health input:checked'), [a, c]);
    const publicData = await evaluate<string>(`Promise.all(['/api/settings/model', '/api/agents'].map(path =>
      fetch(path).then(response => response.text()))).then(data => data.join('') + document.documentElement.outerHTML)`);
    assert.ok(!publicData.includes(key) && !publicData.includes(gateway.url));
    using db = new DatabaseSync(join(root, 'web.sqlite'), { readOnly: true });
    const notes = db.prepare('SELECT alias, mapped_model, note FROM web_model_notes ORDER BY alias').all();
    assert.deepEqual(notes.map(({ alias, mapped_model, note }) => ({ alias, mapped_model, note })),
      [{ alias: a, mapped_model: mappedModel, note: ownerNote }]);
    for (const marker of [apiBase, new URL(apiBase).hostname, upstreamKey, 'api_base', 'api_key']) {
      assert.equal(publicData.includes(marker) || JSON.stringify(notes).includes(marker), false);
    }
    await click(choice(d));
    await draftStatus(true);
    assert.equal(await evaluate("document.querySelector('#model-settings-status').textContent"), '');
    for (const [width, height, layout] of [[1440, 900, 'wide'], [390, 844, 'narrow']] as const) {
      await command('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
      await ready(`innerWidth === ${width}`);
      for (const theme of ['light', 'dark']) {
        await evaluate(`{
          document.querySelector('#appearance-status').textContent = '';
          document.querySelector('#theme').value = ${JSON.stringify(theme)};
          document.querySelector('#appearance-settings').requestSubmit();
        }`);
        await ready("document.querySelector('#appearance-status').textContent === '已儲存'");
        await assertWorkbenchFits(browser, `model settings ${theme} ${layout}`);
        if (!capture) continue;
        for (const locale of ['zh-TW', 'en'] as const) {
          await selectLocale(browser, locale);
          const image = await command<{ data: string }>('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
          const suffix = locale === 'en' ? '-en' : '';
          writeFileSync(join('docs', 'validation', 'gui', `settings-model-${theme}-${layout}${suffix}.png`), Buffer.from(image.data, 'base64'));
        }
        await selectLocale(browser, 'zh-TW');
      }
    }
    await click(choice(d));
    await click(choice(a));
    await click('#save-model');
    await status('正在重新啟動');
    await restart.promise;
    await closeRuntime();
    await openRuntime();
    await ready("document.querySelector('#session-model-status').textContent === '已套用' && !document.querySelector('#open-model-picker').disabled");
    await composerModels([c]);
    await ready("document.querySelector('#choose-more-models').checkVisibility() && document.querySelector('#choose-more-models').textContent === '到設定選擇更多模型'");
    await click('#choose-more-models');
    await ready("!document.querySelector('#settings-view').hidden && !document.querySelector('#settings-model').hidden");
    assert.deepEqual(await values('#model-health input:checked'), [c]);
    console.log('Chromium verified model discovery, private metadata omission, alias notes in four pickers in zh-TW and en, unsaved edits and confirmation, automatic and deferred apply, reload, composer hint, default and session fallback.');
  } finally {
    for (let seat = 0; seat < (runtime?.modelSeat.size ?? 0); seat++) runtime?.modelSeat.release(busySeat + seat);
    releaseBusy.resolve();
    try { await page?.close(); }
    finally {
      try { await closeRuntime(); }
      finally { await gateway.close(); }
    }
  }
}
