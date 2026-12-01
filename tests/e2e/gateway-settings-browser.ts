import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gatewayAliases, gatewayCredentialNames } from '../../apps/adapter/src/opencode/gateway.ts';
import { launch } from '../../apps/launcher/src/web.ts';
import { until } from '../../scripts/phase0/probe-http.ts';
import { chromium } from './chromium.ts';
import { selectLocale } from './gui-locales.ts';
import { dataDirectory } from './test-data.ts';

export async function verifyGatewaySettingsInBrowser(root: string, capture: boolean) {
  const oldUrl = 'http://gateway.example/v1';
  const newUrl = 'https://updated-gateway.example/v1';
  const recoveredUrl = 'https://recovering-gateway.example/v1';
  const oldKey = randomUUID();
  const newKey = randomUUID();
  const [urlName, keyName] = gatewayCredentialNames;
  const values = new Map<string, string>([[urlName, oldUrl], [keyName, oldKey]]);
  const [originalDefault, otherDefault] = gatewayAliases;
  const discovered = 'synthetic-reloaded-model';
  const requests: { host: string; currentKey: boolean; path: string; model?: string }[] = [];
  const tabs: string[] = [];
  const page = await chromium(join(root, 'chromium'));
  let recover = false;
  let done = false;
  let launchError: unknown;
  const opened = launch({
    dataRoot: join(root, 'oep'),
    credentials: {
      readCredentials: (names) => Object.fromEntries(names.map((name) => [name, values.get(name)])),
      writeCredential: (name, value) => { if (value === null) values.delete(name); else values.set(name, value); },
    },
    handoff: async (url) => { tabs.push(url); },
    async fetchGateway(input, init) {
      const target = new URL(String(input));
      if (target.hostname === 'offline.example' || target.hostname === 'recovering-gateway.example' && !recover) {
        throw new TypeError('Synthetic network failure');
      }
      if (target.hostname === 'tls.example') throw new TypeError('Synthetic TLS failure', { cause: { code: 'ERR_SSL_WRONG_VERSION_NUMBER' } });
      const expected = target.hostname === 'gateway.example' ? oldKey : newKey;
      const currentKey = new Headers(init?.headers).get('authorization') === 'Bearer ' + expected;
      const { model } = init?.body ? JSON.parse(String(init.body)) : {};
      requests.push({ host: target.hostname, currentKey, path: target.pathname, model });
      if (!currentKey) return new Response(null, { status: 401 });
      if (target.pathname === '/v1/models') {
        const ids = target.hostname === 'gateway.example' ? [originalDefault, otherDefault] :
          target.hostname === 'updated-gateway.example' ? [originalDefault, discovered] : [otherDefault, discovered];
        return Response.json({ object: 'list', data: ids.map((id) => ({ id })) });
      }
      if (target.pathname === '/v1/chat/completions') return Response.json({ choices: [{ message: { content: 'OEP-READY' } }] });
      return new Response(null, { status: 404 });
    },
  }).catch((error) => { launchError = error; }).finally(() => { done = true; });

  const click = (selector: string) => page.evaluate('document.querySelector(' + JSON.stringify(selector) + ').click()');
  const shown = (selector: string) => 'Boolean(document.querySelector(' + JSON.stringify(selector) + ')?.checkVisibility())';
  const set = (id: string, value: string) => page.evaluate('(() => { const field = document.getElementById(' + JSON.stringify(id) +
    '); field.value = ' + JSON.stringify(value) + '; field.dispatchEvent(new Event("input", { bubbles: true })); })()');
  const status = (text: string) => page.ready('document.querySelector("#gateway-editor-status").textContent.includes(' + JSON.stringify(text) + ')');
  const disabled = (id: string) => page.evaluate<boolean>('document.getElementById(' + JSON.stringify(id) + ').disabled');
  const navigate = async (index: number) => {
    const url = await until(async () => {
      if (done) throw launchError ?? new Error('OEP stopped before handing off to Chromium');
      return tabs[index];
    }, 45_000);
    if (index) assert.notEqual(new URL(url).origin, new URL(tabs[index - 1]).origin);
    await page.command('Page.navigate', { url });
    await page.ready('document.querySelector("#new-agent")?.disabled === false && document.querySelector("#default-alias")?.disabled === false');
  };
  const pairedRestart = async (selector: string) => {
    const bootstrap = "fetch('/api/bootstrap').then(response => response.json())";
    const previous = await page.evaluate<{ instance: string; csrf: string }>(bootstrap);
    const origin = await page.evaluate('location.origin');
    await page.evaluate('window.beforeGatewayRestart = true');
    await click(selector);
    await page.ready('!window.beforeGatewayRestart && ' + shown('#settings-model') +
      ' && document.querySelector("#default-alias")?.disabled === false', 120_000);
    const current = await page.evaluate<{ instance: string; csrf: string }>(bootstrap);
    assert.notEqual(current.instance, previous.instance);
    assert.equal(current.csrf, previous.csrf);
    assert.equal(await page.evaluate('location.origin'), origin);
    assert.equal(tabs.length, 1);
  };
  const openEditor = async () => {
    await click('#open-gateway-settings');
    await page.ready(shown('#chat-files #gateway-editor'));
    await page.ready('document.querySelector("#gateway-editor-test").disabled === false');
  };
  const assertField = async (id: string, value: string) => assert.ok(await page.evaluate(
    'document.getElementById(' + JSON.stringify(id) + ').value === ' + JSON.stringify(value)));
  async function screenshot(name: string) {
    if (!capture) return;
    const dir = join('docs', 'reviews', 'gateway-settings-editable');
    mkdirSync(dir, { recursive: true });
    const { data } = await page.command<{ data: string }>('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(dir, name + '.png'), Buffer.from(data, 'base64'));
  }
  try {
    await navigate(0);
    assert.equal(await page.evaluate(shown('#gateway-setup[open]')), false);
    await click('#open-settings');
    await click('#settings-nav [data-section=model]');
    await openEditor();
    assert.equal(await page.evaluate('document.querySelector("#model-gateway-title").textContent'), 'Gateway 連線');
    await assertField('gateway-editor-url', oldUrl);
    assert.equal(await page.evaluate('document.querySelector("#gateway-editor-key-status").textContent'), '已設定金鑰 · ••••••••');
    assert.equal(await page.evaluate('document.querySelector("#gateway-editor-key").type'), 'password');
    await assertField('gateway-editor-key', '');
    await screenshot('connection');

    await click('#gateway-editor-replace');
    const unsavedKey = randomUUID();
    await set('gateway-editor-key', unsavedKey);
    await click('#gateway-editor-test');
    await status('Gateway 拒絕連線');
    assert.equal(await disabled('gateway-editor-save'), false);
    await page.command('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
    await page.ready('document.querySelector("#chat-files").getAttribute("aria-modal") === "true"');
    await screenshot('failed-test-mobile');
    await page.command('Emulation.clearDeviceMetricsOverride');
    await click('#gateway-editor-cancel');
    await page.ready('!' + shown('#gateway-editor'));
    assert.ok(values.get(urlName) === oldUrl && values.get(keyName) === oldKey);

    await selectLocale(page, 'en');
    await openEditor();
    assert.equal(await page.evaluate('document.querySelector("#model-gateway-title").textContent'), 'Gateway connection');
    await assertField('gateway-editor-key', unsavedKey);
    await set('gateway-editor-key', '');
    await set('gateway-editor-url', 'https://offline.example');
    await click('#gateway-editor-test');
    await status('Could not reach the gateway');
    await set('gateway-editor-url', 'https://tls.example');
    await click('#gateway-editor-test');
    await status('Could not establish a secure connection');
    await selectLocale(page, 'zh-TW');
    await set('gateway-editor-url', newUrl);
    await click('#gateway-editor-replace');
    await set('gateway-editor-key', newKey);
    await click('#gateway-editor-test');
    await status('連線測試成功');
    assert.equal(await disabled('gateway-editor-save'), false);
    assert.equal(await page.evaluate(shown('#gateway-editor-default-choice')), false);
    assert.ok(values.get(urlName) === oldUrl && values.get(keyName) === oldKey);
    assert.ok(requests.some(({ host, path, model, currentKey }) =>
      host === 'updated-gateway.example' && path === '/v1/chat/completions' && model === originalDefault && currentKey));
    await pairedRestart('#gateway-editor-save');
    await page.ready('document.querySelector("#gateway-saved-check").textContent.includes("Gateway 測試成功")');
    assert.ok(values.get(urlName) === newUrl && values.get(keyName) === newKey);
    assert.ok(requests.filter(({ host, path, currentKey }) => host === 'updated-gateway.example' && path === '/v1/models' && currentKey).length >= 2);
    await page.ready(shown('#settings-model'));
    await assertField('default-alias', originalDefault);
    await page.ready('Boolean(document.querySelector("#model-health input[value=synthetic-reloaded-model]"))');
    await openEditor();
    await assertField('gateway-editor-url', newUrl);
    await assertField('gateway-editor-key', '');

    await set('gateway-editor-url', recoveredUrl);
    assert.equal(await disabled('gateway-editor-save'), false);
    await pairedRestart('#gateway-editor-save');
    await page.ready('document.querySelector("#gateway-saved-check").textContent.includes("目前連不到 Gateway")');
    assert.ok(values.get(urlName) === recoveredUrl && values.get(keyName) === newKey);
    await page.ready(shown('#settings-model'));
    await assertField('default-alias', originalDefault);
    recover = true;
    await click('#refresh-models');
    await page.ready(shown('#gateway-default-review'));
    await assertField('default-alias', otherDefault);
    await screenshot('confirm-default');
    await click('#gateway-confirm-default');
    await navigate(1);
    await click('#open-settings');
    await click('#settings-nav [data-section=model]');
    await page.ready('!' + shown('#gateway-default-review'));
    await assertField('default-alias', otherDefault);
    assert.equal(await page.evaluate('document.body.innerText.includes(' + JSON.stringify(newKey) + ')'), false);
    console.log('Gateway settings Chromium editing, draft retention, background tests, restart and model defaults passed in zh-TW and en.');
  } finally {
    if (!done) await page.evaluate('document.querySelector("#open-settings").click(); document.querySelector("[data-section=runtime]").click(); document.querySelector("#stop").click(); document.querySelector("#stop-confirm").click()').catch(() => {});
    if (!done) {
      const stopped = await Promise.race([opened.then(() => true), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 3_000).unref())]);
      if (!stopped) process.emit('SIGTERM');
    }
    await Promise.all([page.close(), opened]);
  }
  if (launchError) throw launchError;
}

if (import.meta.main) {
  await verifyGatewaySettingsInBrowser(join(dataDirectory(), 'gateway-settings'), process.env.OEP_CAPTURE_GATEWAY_SETTINGS === '1');
}
