import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { launch } from '../../apps/launcher/src/web.ts';
import { gatewayCredentialNames } from '../../apps/adapter/src/opencode/gateway.ts';
import { until } from '../../scripts/phase0/probe-http.ts';
import { chromium } from './chromium.ts';

export async function verifyColleaguePreviewInBrowser(root: string) {
  const credentialValues = new Map<string, string>();
  const key = randomUUID();
  const url = 'http://gateway.example/v1';
  const aliases = ['synthetic-preview-a', 'synthetic-preview-b'];
  const tabs: string[] = [];
  const page = await chromium(join(root, 'chromium'));
  let launchError: unknown;
  let done = false;
  const opened = launch({
    dataRoot: join(root, 'oep'),
    credentials: {
      readCredentials: (names) => Object.fromEntries(names.map((name) => [name, credentialValues.get(name)])),
      writeCredential: (name, value) => { if (value === null) credentialValues.delete(name); else credentialValues.set(name, value); },
    },
    handoff: async (target) => { tabs.push(target); },
    async fetchGateway(input, init) {
      const target = new URL(String(input));
      if (target.hostname === 'offline.example') throw new TypeError('Synthetic network failure');
      if (target.hostname === 'tls.example') throw new TypeError('Synthetic TLS failure', { cause: { code: 'ERR_SSL_WRONG_VERSION_NUMBER' } });
      assert.equal(target.host, new URL(url).host);
      if (new Headers(init?.headers).get('authorization') !== 'Bearer ' + key) return new Response(null, { status: 401 });
      if (target.pathname === '/v1/models') return Response.json({ object: 'list', data: aliases.map((id) => ({ id })) });
      if (target.pathname === '/v1/chat/completions') return Response.json({ choices: [{ message: { content: 'OEP-READY' } }] });
      return new Response(null, { status: 404 });
    },
  }).catch((error) => { launchError = error; }).finally(() => { done = true; });

  const click = (selector: string) => page.evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const shown = (selector: string) =>
    `Boolean(document.querySelector(${JSON.stringify(selector)})?.getClientRects().length)`;
  const helperProviders = '#provider-list [data-helper-row]:not([hidden])';
  const value = (selector: string, input: string) => page.evaluate(`{
    const element = document.querySelector(${JSON.stringify(selector)});
    element.value = ${JSON.stringify(input)};
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  }`);
  const status = (text: string) => page.ready(`document.querySelector('#gateway-status').textContent.includes(${JSON.stringify(text)})`);
  const tab = (index: number) => until(async () => {
    if (done) throw launchError ?? new Error('OEP stopped before handing off to the browser');
    return tabs[index];
  }, 45_000);

  let navigated = false;
  try {
    const first = await tab(0);
    await page.command('Page.navigate', { url: first });
    navigated = true;
    await page.ready(shown('#session-gateway-status'));
    assert.equal(await page.evaluate(shown('#gateway-setup[open]')), false);
    await click('#open-settings');
    await click('#settings-nav [data-section=model]');
    await click('#open-gateway-settings');
    await page.ready(shown('#gateway-setup[open]'));
    assert.equal(await page.evaluate("document.querySelector('#gateway-setup-title').textContent"), '設定公司 Gateway');
    assert.equal(await page.evaluate("document.querySelector('#gateway-key').type"), 'password');
    await value('#gateway-url', 'ftp://gateway.example/v1');
    await value('#gateway-key', randomUUID());
    await click('#gateway-test');
    await status('包含 http:// 或 https://');
    // The company gateway runs over plain HTTP on the internal network, so setup must accept it.
    await value('#gateway-url', 'http://gateway.example/v1');
    await value('#gateway-key', randomUUID());
    await click('#gateway-test');
    await status('Gateway 拒絕連線');
    await value('#gateway-url', url);
    await click('#gateway-test');
    await status('Gateway 拒絕連線');
    assert.equal(credentialValues.size, 0);

    await value('#gateway-language', 'en');
    assert.equal(await page.evaluate("document.querySelector('#gateway-setup-title').textContent"), 'Set up your company gateway');
    await value('#gateway-url', 'https://offline.example');
    await click('#gateway-test');
    await status('Could not reach the gateway');
    await value('#gateway-url', 'https://tls.example');
    await click('#gateway-test');
    await status('Could not establish a secure connection');
    await click('#gateway-skip');
    await page.ready('!' + shown('#gateway-setup[open]'));
    assert.equal(credentialValues.size, 0);
    assert.equal(await page.evaluate("document.querySelector('#gateway-key').value.length"), 0);

    await page.ready("!document.querySelector('#new-agent').disabled");
    await click('#open-capabilities');
    await page.ready(shown('#capability-plugins'));
    assert.equal(await page.evaluate(shown('#capability-workflows')), true);
    assert.equal(await page.evaluate(shown('#capability-share')), true);
    const capabilityStatus = (section: string) => page.evaluate(`fetch('/api/capabilities/${section}').then(response => response.status)`);
    const cardReviewStatus = () => page.evaluate("fetch('/api/business-cards/reviews').then(response => response.status)");
    const hiddenCardReviews = () => page.evaluate("document.querySelectorAll('[data-workflow-review][hidden]').length");
    assert.equal(await capabilityStatus('share'), 200);
    assert.equal(await capabilityStatus('workflows'), 200);
    assert.equal(await cardReviewStatus(), 200);
    for (const name of ['skills', 'knowledge', 'mcp']) assert.equal(await page.evaluate(shown('#capability-' + name)), true);
    await click('#capability-workflows');
    await page.ready(shown('#import-aep-cards'));
    assert.equal(await page.evaluate(shown('#import-aep-engineering')), true);
    await click('#open-review');
    await page.ready(shown('#review-view'));
    assert.equal(await hiddenCardReviews(), 0);
    await click('#open-settings');
    await page.ready(shown('[data-section=about]'));
    await click('[data-section=model]');
    await page.ready(shown('#provider-list'));
    await page.ready(shown(helperProviders));
    assert.equal(await page.evaluate(shown('[data-section=channels]')), true);
    await click('[data-section=about]');
    assert.equal(await page.evaluate("document.querySelector('#preview-features input[value=sharePlatform]') === null"), true);
    assert.equal(await page.evaluate(shown('#preview-self-growth')), false);
    const checkedFeatures = () => page.evaluate("[...document.querySelectorAll('#preview-features input:checked')].map(input => input.value)");
    assert.deepEqual(await checkedFeatures(), ['workflows']);
    assert.equal(await page.evaluate("document.querySelector('#preview-features input[value=externalAgents]') === null"), true);
    await click('#preview-features input[value=selfGrowth]');
    await click('#preview-features button');
    await page.ready("document.querySelector('#preview-status').textContent === 'Saved'");
    assert.equal(await page.evaluate("document.querySelector('#preview-share-platform') === null"), true);
    assert.equal(await page.evaluate(shown('#preview-self-growth')), true);
    await click('[data-section=model]');
    await page.ready(shown(helperProviders));
    await click('#open-capabilities');
    await page.ready(shown('#capability-workflows'));
    await page.ready(shown('#capability-share'));
    await click('#capability-share');
    await page.ready(shown('#share-connection-pane'));
    assert.equal(await capabilityStatus('share'), 200);
    assert.equal(await capabilityStatus('workflows'), 200);
    assert.equal(await cardReviewStatus(), 200);
    assert.equal(await hiddenCardReviews(), 0);
    await click('#open-settings');
    await click('[data-section=model]');
    await click('#open-gateway-settings');
    await page.ready('!document.querySelector("#gateway-editor-test").disabled');
    await click('#gateway-editor-replace');
    assert.equal(await page.evaluate("document.querySelector('#gateway-editor-key').value.length"), 0);
    await value('#gateway-editor-url', url);
    await value('#gateway-editor-key', key);
    await click('#gateway-editor-test');
    await page.ready(shown('#gateway-editor-default-choice'));
    assert.equal(await page.evaluate("document.querySelectorAll('#gateway-editor-default option').length"), aliases.length + 1);
    await value('#gateway-editor-default', aliases[1]);
    assert.equal(credentialValues.size, 0);
    const bootstrap = "fetch('/api/bootstrap').then(response => response.json())";
    const beforeSetup = await page.evaluate<{ instance: string; csrf: string }>(bootstrap);
    await page.evaluate('window.beforeGatewaySetup = true');
    await click('#gateway-editor-save');
    await page.ready("!window.beforeGatewaySetup && document.querySelector('#new-agent')?.disabled === false", 120_000);
    assert.ok(credentialValues.get(gatewayCredentialNames[1]) === key);
    assert.ok(credentialValues.get(gatewayCredentialNames[0]) === url);

    const afterSetup = await page.evaluate<{ instance: string; csrf: string }>(bootstrap);
    assert.notEqual(afterSetup.instance, beforeSetup.instance);
    assert.equal(afterSetup.csrf, beforeSetup.csrf);
    assert.equal(await page.evaluate('location.origin'), new URL(first).origin);
    assert.equal(tabs.length, 1);
    assert.equal(await page.evaluate(shown('#gateway-setup[open]')), false);
    await click('#open-settings');
    await click('[data-section=about]');
    assert.deepEqual(await checkedFeatures(), ['workflows', 'selfGrowth']);
    await click('#preview-features input[value=workflows]');
    await click('#preview-features button');
    await page.ready("document.querySelector('#preview-status').textContent === 'Saved'");
    assert.equal(await page.evaluate('document.documentElement.lang'), 'en');
    await click('#open-capabilities');
    assert.equal(await page.evaluate(shown('#capability-workflows')), false);
    assert.equal(await page.evaluate(shown('#capability-share')), true);
    assert.equal(await cardReviewStatus(), 404);
    assert.equal(await hiddenCardReviews(), 2);
    await click('#open-settings');
    await click('[data-section=model]');
    // External helpers stay listed: they are no longer a preview the owner can switch off.
    await page.ready(shown(helperProviders));
    await page.ready(`document.querySelector('#default-alias').value === ${JSON.stringify(aliases[1])}`);
    await click('#open-gateway-settings');
    await page.ready(shown('#chat-files #gateway-editor'));
    await page.ready("document.querySelector('#gateway-editor-key-status').textContent.includes('Key set')");
    assert.ok(await page.evaluate('document.querySelector("#gateway-editor-url").value === ' + JSON.stringify(url)));
    await click('#gateway-editor-cancel');
    await page.ready('!' + shown('#gateway-editor'));
    assert.equal(await page.evaluate(`document.body.innerText.includes(${JSON.stringify(key)})`), false);
    await page.evaluate('window.__beforeReload = true');
    await page.command('Page.reload');
    await page.ready("window.__beforeReload !== true && document.querySelector('#connection')?.textContent === 'Connected'");
    await click('#open-settings');
    await click('[data-section=about]');
    assert.deepEqual(await checkedFeatures(), ['selfGrowth']);
    assert.equal(await capabilityStatus('workflows'), 404);
    assert.equal(await cardReviewStatus(), 404);
    console.log('Colleague Chromium setup, default helpers and Workflows, model selection, and persisted previews passed in zh-TW and en.');
  } finally {
    if (navigated && !done) {
      // Stop the test service from the paired tab.
      await page.evaluate("document.querySelector('#open-settings').click(); document.querySelector('[data-section=runtime]').click(); document.querySelector('#stop').click(); document.querySelector('#stop-confirm').click()").catch(() => {});
    }
    if (!done) {
      const stopped = await Promise.race([opened.then(() => true), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 3000).unref())]);
      if (!stopped) process.emit('SIGTERM');
    }
    await Promise.all([page.close(), opened]);
  }
  if (launchError) throw launchError;
}
