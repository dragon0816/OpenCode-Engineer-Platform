import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { BuiltinGateway } from '../../apps/adapter/src/llm-gateway/control.ts';
import type { GatewayCli } from '../../apps/adapter/src/llm-gateway/control.ts';
import { gatewayAliases, gatewayCredentialNames, savedRemoteGatewayNames } from '../../apps/adapter/src/opencode/gateway.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import { startRuntime } from '../../apps/launcher/src/runtime.ts';
import { launch } from '../../apps/launcher/src/web.ts';
import { gatewayBuiltinSetupFile, gatewayHandoffStatusFile } from '../../packages/contracts/src/gateway-handoff.ts';
import { until } from '../../scripts/phase0/probe-http.ts';
import { helperAdapterRuntime } from '../fixtures/external-helpers/memory-cli.ts';
import { chromium } from './chromium.ts';
import { assertUiText } from './forbidden-shell-text.ts';
import { selectLocale } from './gui-locales.ts';
import { completion } from './synthetic-completion.ts';
import { dataDirectory } from './test-data.ts';
import { webAPI } from './web-api.ts';

test('company installer staged settings and restart are offered without blocking the workbench', { timeout: 120_000 }, async () => {
  const root = dataDirectory();
  const address = 'https://staged.example.test/v1';
  const alias = 'synthetic-staged-model';
  const runtime = helperAdapterRuntime(root, alias);
  const store = new WebStore(join(root, 'web.sqlite'));
  store.saveGatewayHandoff(undefined, [alias]);
  store.close();
  const adapter = await startAdapter(root, runtime, () => {}, true, undefined, undefined, undefined, undefined, undefined, {
    dataRoot: root, builtinGateway: null, gatewayCurrent: { url: address, key: 'synthetic-install-credential' },
    gatewayCredentials: { readCredentials: () => ({}), writeCredential: () => {} },
    fetchGateway: async () => Response.json({ object: 'list', data: [{ id: alias }] }),
  });
  let page: Awaited<ReturnType<typeof chromium>> | undefined;
  try {
    const api = await webAPI(adapter.pairURL());
    page = await chromium(join(root, 'c'));
    const navigate = () => page!.command('Page.navigate', { url: adapter.pairURL() });
    const offered = "document.querySelector('#gateway-setup').open && !document.querySelector('#gateway-setup').matches(':modal')";
    await navigate();
    await page.ready(offered + " && document.querySelector('#gateway-url').value === " + JSON.stringify(address));
    assert.equal(await page.evaluate("document.querySelector('#open-settings').closest('[inert]') === null"), true);
    await page.evaluate("document.querySelector('#gateway-dismiss').click()");
    await page.ready("!document.querySelector('#gateway-setup').open && !document.querySelector('#stop').disabled");
    assert.equal((await api.post('/api/settings/gateway/test', { url: address })).status, 200);
    assert.equal((await api.post('/api/settings/gateway/save', { url: address, selected: [alias], alias, locale: 'en' })).status, 200);
    assert.equal((await (await api.get('/api/bootstrap')).json()).gatewaySetup, 'saved');
    await page.command('Page.reload');
    await page.ready(offered + " && document.querySelector('#gateway-restart').checkVisibility()");
    await page.evaluate("document.querySelector('#gateway-dismiss').click()");
    await page.ready("!document.querySelector('#gateway-setup').open && !document.querySelector('#stop').disabled");
  } finally {
    await page?.close();
    await adapter.close();
  }
});

// Settings > Models > Built-in LLM gateway in both languages, with a fake gateway, firewall and clipboard: no real
// gateway, scheduled task, firewall rule or clipboard is touched.
test('the built-in LLM gateway card shows status, copies the key without showing it and keeps loopback on a declined prompt',
  { timeout: 180_000 }, async () => {
    const isolated = dataDirectory();
    const root = join(isolated, 'data');
    const home = join(isolated, 'gateway');
    mkdirSync(join(root, 'runtime'), { recursive: true });
    mkdirSync(home);
    writeFileSync(join(home, 'gateway.json'), '{}');
    const key = ['sk', 'oep', randomBytes(16).toString('hex')].join('-');
    writeFileSync(join(home, 'gateway.env'), ['LITELLM_MASTER_KEY', key].join('=') + '\n');
    const facts = { state: 'serving', ours: true, allow_lan: false };
    const calls: string[][] = [];
    const cli: GatewayCli = async (args) => {
      calls.push(args);
      if (args[0] === 'status') {
        return { code: 0, json: { ok: true, ...facts, port: 4000, managed: true, configured: true,
          token: { present: true, days_left: 21.4, expired: false }, autostart: { on: true } } };
      }
      if (args[0] === 'stop') facts.state = 'stopped';
      if (args[0] === 'stop') facts.ours = false;
      if (args[0] === 'set' && args[1] === '--allow-lan') facts.allow_lan = args[2] === 'on';
      return { code: 0, json: { ok: true } };
    };
    const copied: string[] = [];
    let firewallOpen = true;
    let allowRemoval = false;
    let allowAdd = false;
    const builtinGateway = new BuiltinGateway({ home, cli, platform: 'win32', helper: 'helper.ps1',
      firewall: async (argv) => {
        if (!argv.includes('-RequestElevation')) return { code: 0, stdout: firewallOpen ? 'present' : 'absent' };
        const command = argv.join(' ');
        if (allowRemoval && command.includes('-Action Remove')) {
          firewallOpen = false;
          return { code: 0, stdout: '' };
        }
        if (allowAdd && command.includes('-Action Add')) {
          firewallOpen = true;
          return { code: 0, stdout: '' };
        }
        return { code: 1223, stdout: '' };
      },
      clipboard: async (value) => { copied.push(value); return true; } });
    const runtime = await startRuntime(join(root, 'runtime'), { alias: 'synthetic', key: randomUUID(),
      url: 'http://gateway.example.invalid/v1', fetch: async () => Response.json({ data: [{ id: 'synthetic' }] }), isolatedJob: true },
    join(root, 'profile'));
    try {
      const adapter = await startAdapter(root, runtime, () => {}, false, undefined, undefined, undefined, undefined, undefined,
        { builtinGateway });
      try {
        const page = await chromium(join(root, 'browser'));
        try {
          const click = (selector: string) => page.evaluate('document.querySelector(' + JSON.stringify(selector) + ').click()');
          const text = (selector: string) => page.evaluate<string>('document.querySelector(' + JSON.stringify(selector) + ').textContent');
          const shown = (selector: string) => 'Boolean(document.querySelector(' + JSON.stringify(selector) + ')?.checkVisibility())';
          await page.command('Page.navigate', { url: adapter.pairURL() });
          await page.ready("document.querySelector('#connection').textContent === '已連線'");
          await click('#open-settings');
          await click('#settings-nav [data-section=model]');
          await page.ready(shown('#llm-gateway-card') + " && document.querySelector('#llm-gateway-state').textContent !== ''");
          assert.equal(await text('#provider-gateway-required'), '必要');
          assert.equal(await page.evaluate("document.querySelector('#provider-gateway-required').title"), '公司 Gateway 為必要連線');
          assert.equal(await page.evaluate("document.querySelector('#provider-gateway').closest('.provider-row').querySelector('[role=switch]')"), null);
          assert.equal(await text('#llm-gateway-title'), '內建 LLM Gateway');
          assert.equal(await text('#llm-gateway-state'), '運作中（連接埠 4000）');
          assert.equal(await text('#llm-gateway-token'), '公司登入憑證還有 21 天到期。');
          assert.equal(await text('#llm-gateway-lan'), 'Gateway 只在這台電腦上監聽。');
          assert.equal(await text('#llm-gateway-firewall'), 'Gateway 的 Windows 防火牆規則仍對同一子網路開放。');
          for (const id of ['stop', 'test', 'refresh']) assert.ok(await page.evaluate(shown('#llm-gateway-' + id)), id);
          assert.equal(await page.evaluate(shown('#llm-gateway-copy-key')), false);
          assert.equal(await page.evaluate(shown('#llm-gateway-start')), false);
          assert.equal(await page.evaluate(shown('#llm-gateway-upstream')), false);

          await click('#llm-gateway-lan-toggle');
          await page.ready("document.querySelector('#llm-gateway-message').textContent.startsWith('你沒有同意系統管理員權限')");
          assert.equal(await page.evaluate<boolean>('document.querySelector("#llm-gateway-lan-toggle").checked'), false);
          assert.ok(!calls.some(args => args[0] === 'set'), 'a declined prompt keeps the gateway on loopback');
          await click('#llm-gateway-firewall-remove');
          await page.ready("document.querySelector('#llm-gateway-message').textContent.includes('防火牆設定沒有移除')");
          assert.ok(await page.evaluate(shown('#llm-gateway-firewall-remove')));
          allowRemoval = true;
          await click('#llm-gateway-firewall-remove');
          await page.ready("document.querySelector('#llm-gateway-firewall').textContent.includes('沒有對區域網路開放')");
          assert.equal(await page.evaluate(shown('#llm-gateway-firewall-remove')), false);

          allowAdd = true;
          await click('#llm-gateway-lan-toggle');
          await page.ready(shown('#llm-gateway-copy-key'));
          await click('#llm-gateway-copy-key');
          await page.ready("document.querySelector('#llm-gateway-message').textContent.startsWith('金鑰已複製')");
          assert.equal(copied.length, 1);
          assert.ok(copied[0] === key);
          assert.equal(await page.evaluate<boolean>('document.documentElement.outerHTML.includes(' + JSON.stringify(key) + ')'), false);

          const card = await page.evaluate<string>('document.querySelector("#llm-gateway-card").innerText');
          assertUiText(card, 'llm gateway zh-TW');
          assert.doesNotMatch(card, /LiteLLM|Kerberos|SPNEGO|YAML|venv|pid\b|token file|handoff/i);

          await selectLocale(page, 'en');
          await click('#open-settings');
          await click('#settings-nav [data-section=model]');
          await page.ready("document.querySelector('#llm-gateway-title').textContent === 'Built-in LLM gateway'");
          await page.ready("document.querySelector('#llm-gateway-state').textContent === 'Running (port 4000)'");
          assert.equal(await text('#llm-gateway-token'), 'The company sign-in expires in 21 days.');
          assert.equal(await text('#provider-gateway-required'), 'Required');
          assert.equal(await page.evaluate("document.querySelector('#provider-gateway-required').title"), 'Company Gateway is required');
          assert.equal(await text('#llm-gateway-copy-key'), 'Copy key for another computer');
          await click('#llm-gateway-stop');
          await page.ready("document.querySelector('#llm-gateway-state').textContent === 'Stopped (port 4000)'");
          assert.ok(await page.evaluate(shown('#llm-gateway-start')));
          assert.equal(await page.evaluate(shown('#llm-gateway-stop')), false);
          const english = await page.evaluate<string>('document.querySelector("#llm-gateway-card").innerText');
          assertUiText(english, 'llm gateway en');
          assert.doesNotMatch(english, /LiteLLM|Kerberos|SPNEGO|YAML|venv|pid\b|token file|handoff/i);
          await selectLocale(page, 'zh-TW');
        } finally { await page.close(); }
      } finally { await adapter.close(); }
    } finally { await runtime.stop(); }
  });

test('saving a Gateway connection reloads the paired browser tab', { timeout: 120_000 }, async (context) => {
  const root = dataDirectory();
  mkdirSync(join(root, 'run'));
  const alias = 'synthetic-restart';
  const previous = 'http://before.example.invalid/v1/';
  const next = 'http://after.example.invalid/v1';
  const values: Record<string, string> = { [gatewayCredentialNames[0]]: previous, [gatewayCredentialNames[1]]: randomUUID() };
  const fetchGateway: typeof fetch = async (target, init) => {
    if (String(target).startsWith(next) && !new Headers(init?.headers).has('authorization')) return new Response(null, { status: 401 });
    return String(target).endsWith('/models') ? Response.json({ object: 'list', data: [{ id: alias }] })
      : Response.json({ choices: [{ message: { content: 'OEP-READY' } }] });
  };
  const runtime = await startRuntime(join(root, 'run'), { url: previous, key: values[gatewayCredentialNames[1]], alias,
    fetch: fetchGateway, isolatedJob: true }, join(root, 'profile'));
  context.after(() => runtime.stop());
  const restart = Promise.withResolvers<boolean>();
  const start = (listener?: Awaited<ReturnType<typeof startAdapter>>['listener']) =>
    startAdapter(root, runtime, () => {}, false, restart.resolve, undefined, undefined, undefined, undefined,
      { listener, builtinGateway: null, fetchGateway, gatewayCredentials: { readCredentials: () => ({ ...values }),
        writeCredential: (name, value) => { if (value === null) delete values[name]; else values[name] = value; } } });
  let adapter = await start();
  context.after(() => adapter.close());
  const page = await chromium(join(root, 'br'));
  context.after(() => page.close());
  const click = (selector: string) => page.evaluate('document.querySelector(' + JSON.stringify(selector) + ').click()');
  await page.command('Page.navigate', { url: adapter.pairURL() });
  await page.ready("document.querySelector('#connection').textContent === '已連線'");
  const origin = await page.evaluate('location.origin');
  const before = await page.evaluate("fetch('/api/bootstrap').then(res => res.json()).then(value => value.csrf)");
  await click('#open-settings');
  await click('#settings-nav [data-section=model]');
  await click('#open-gateway-settings');
  await page.ready('document.querySelector("#gateway-editor-test")?.disabled === false');
  await page.evaluate(`(() => {
    const url = document.querySelector('#gateway-editor-url');
    url.value = ${JSON.stringify('after.example.invalid\\v1')};
    url.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await click('#gateway-editor-replace');
  await click('#gateway-editor-test');
  await page.ready("document.querySelector('#gateway-editor-status').textContent.includes('這個 Gateway 需要金鑰')");
  assert.equal(await page.evaluate('document.activeElement.id'), 'gateway-editor-key');
  await page.evaluate(`(() => {
    const key = document.querySelector('#gateway-editor-key');
    key.value = ${JSON.stringify(values[gatewayCredentialNames[1]])};
    key.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await click('#gateway-editor-cancel');
  await click('#open-gateway-settings');
  await page.ready('document.querySelector("#gateway-editor-save")?.disabled === false');
  assert.equal(await page.evaluate('document.querySelector("#gateway-editor-url").value'), 'after.example.invalid\\v1');
  assert.ok(await page.evaluate('document.querySelector("#gateway-editor-key").value === ' + JSON.stringify(values[gatewayCredentialNames[1]])));
  await click('#gateway-editor-save');
  assert.equal(await restart.promise, true);
  const { listener } = adapter;
  await adapter.close(true);
  adapter = await start(listener);
  await page.ready('document.querySelector("#gateway-saved-check")?.textContent.includes("Gateway 測試成功")');
  assert.equal(await page.evaluate('location.origin'), origin);
  assert.equal(await page.evaluate('location.hash'), '');
  assert.equal(await page.evaluate("fetch('/api/bootstrap').then(res => res.json()).then(value => value.csrf)"), before);
  assert.equal(values[gatewayCredentialNames[0]], next);
});

test('option 1 verifies sign-in and shows actionable gateway diagnoses in Settings and chat', { timeout: 120_000 }, async () => {
  const root = dataDirectory();
  const dataRoot = join(root, 'data');
  const home = join(root, 'gateway');
  mkdirSync(dataRoot);
  mkdirSync(home);
  const key = randomUUID();
  const [urlName, keyName] = gatewayCredentialNames;
  const values = new Map<string, string>();
  writeFileSync(join(home, 'gateway.json'), '{"port":4105}');
  writeFileSync(join(home, 'gateway.env'), 'LITELLM_MASTER_KEY=' + key);
  writeFileSync(join(dataRoot, gatewayBuiltinSetupFile), 'local');
  writeFileSync(join(dataRoot, gatewayHandoffStatusFile), 'not-running');
  let configured = false;
  let serving = false;
  let tokenPresent = false;
  let expired = false;
  let stale = false;
  let issue: Record<string, unknown> | null = null;
  let refreshError: string | null = null;
  let listed = 0;
  const listedModels: string[] = [...gatewayAliases];
  const calls: string[][] = [];
  const signIn = Promise.withResolvers<void>();
  const builtinGateway = new BuiltinGateway({ home, platform: 'linux', homes: {}, cli: async (args) => {
    calls.push(args);
    if (args[0] === 'set') { configured = true; issue = null; }
    if (args[0] === 'sync') stale = false;
    if (args[0] === 'refresh-token') {
      if (!configured) return { code: 1, json: { ok: false, code: 'no_upstream' } };
      if (refreshError && !args.includes('--restart')) return { code: 1, json: { ok: false, code: refreshError } };
      await signIn.promise;
      tokenPresent = true;
      expired = false;
      refreshError = null;
      if (args.includes('--restart')) serving = true;
      issue = null;
      return { code: 0, json: { ok: true, code: 'renewed' } };
    }
    if (args[0] === 'start' || args[0] === 'restart') { serving = true; issue = null; }
    return { code: 0, json: { ok: true, configured, port: 4105, state: serving ? 'serving' : 'stopped', ours: serving,
      issue: issue ?? (!configured ? { code: 'upstream-missing' } : !tokenPresent ? { code: 'token-missing' } : null),
      config_stale: stale, last_refresh_error: refreshError,
      token: { present: tokenPresent, expired, ...(tokenPresent && { days_left: 21 }) } } };
  } });
  const page = await chromium(join(root, 'browser'));
  const handoff = Promise.withResolvers<string>();
  let done = false;
  const opened = launch({ dataRoot, builtinGateway, credentials: {
    readCredentials: names => Object.fromEntries(names.map(name => [name, values.get(name)])),
    writeCredential: (name, value) => { if (value === null) values.delete(name); else values.set(name, value); },
  }, handoff: async url => { handoff.resolve(url); }, async fetchGateway(input, init) {
    if (!serving) return new Response(null, { status: 503 });
    const url = new URL(String(input));
    if (url.origin === 'http://127.0.0.1:4105' && url.pathname === '/health/liveliness') return new Response(null);
    if (url.origin !== 'http://127.0.0.1:4105' || new Headers(init?.headers).has('authorization')) {
      return new Response(null, { status: 401 });
    }
    if (url.pathname === '/v1/models') {
      listed++;
      return Response.json({ object: 'list', data: listedModels.map(id => ({ id })) });
    }
    if (url.pathname === '/v1/chat/completions') {
      return Response.json({ choices: [{ message: { content: 'OEP-READY' } }] });
    }
    return new Response(null, { status: 404 });
  } }).finally(() => { done = true; });
  const click = (selector: string) => page.evaluate('document.querySelector(' + JSON.stringify(selector) + ').click()');
  const shown = (selector: string) => 'Boolean(document.querySelector(' + JSON.stringify(selector) + ')?.checkVisibility())';
  const textIs = (selector: string, value: string) => `document.querySelector(${JSON.stringify(selector)})?.textContent === ${JSON.stringify(value)}`;
  const chat = '#chat-gateway-sign-in';
  const settings = '#settings-gateway-sign-in';
  try {
    await page.command('Page.navigate', { url: await Promise.race([handoff.promise, opened.then(() => { throw new Error('The test launcher closed'); })]) });
    const bootstrapInstance = "fetch('/api/bootstrap').then(res => res.json()).then(value => value.instance)";
    await page.ready(shown(chat) + ' && ' + textIs(chat + ' p', '設定上游服務網址與模型名稱，以啟動內建 LLM Gateway。'));
    const initialInstance = await page.evaluate(bootstrapInstance);
    assert.equal(await page.evaluate(shown('#gateway-setup[open]')), false);
    assert.equal(values.size, 0);
    await click('#open-settings');
    await click('#settings-nav [data-section=model]');
    await page.ready(shown(settings) + ' && ' + textIs(settings + ' p', '設定上游服務網址與模型名稱，以啟動內建 LLM Gateway。'));
    await click('#open-gateway-settings');
    await page.ready(shown('#gateway-editor-test') + ' && document.querySelector("#gateway-editor-test").disabled === false');
    await click('#gateway-editor-test');
    await page.ready(textIs('#gateway-editor-status', '設定上游服務網址與模型名稱，以啟動內建 LLM Gateway。'));
    await click('#gateway-editor-cancel');
    await click('#open-chat');
    await click(chat + ' button');
    await page.ready(shown(settings) + ' && ' + textIs(settings + ' button', '設定上游'));
    await page.ready(shown('#llm-gateway-upstream'));
    await selectLocale(page, 'en');
    await page.evaluate(`document.querySelector('#llm-gateway-upstream-url').value = 'https://upstream.example.invalid';
      document.querySelector('#llm-gateway-upstream-models').value = ${JSON.stringify(gatewayAliases.join(','))};
      document.querySelector('#llm-gateway-upstream').requestSubmit()`);
    await page.ready(shown(settings) + ' && ' + textIs(settings + ' button', 'Sign in and start'));
    await page.ready('!' + shown('#llm-gateway-upstream'));
    assert.equal(await page.evaluate(textIs(settings + ' p', 'The built-in LLM gateway needs an upstream sign-in.')), true);
    await page.ready(textIs('#provider-gateway-status', 'Not signed in to the company service'));
    await selectLocale(page, 'zh-TW');
    await page.ready(textIs('#provider-gateway-status', '尚未登入公司服務') + ' && ' + textIs(settings + ' button', '登入並啟動'));
    await selectLocale(page, 'en');
    assert.equal(await page.evaluate("Array.from(document.querySelector('#provider-gateway-detail .model-gateway .settings-actions').children, item => item.textContent.trim()).join()"), 'Edit connection');
    await click('#open-gateway-settings');
    await page.ready(shown('#gateway-editor-url'));
    assert.equal(await page.evaluate('document.querySelector("#gateway-editor-url").value'), '');
    await click('#gateway-editor-cancel');
    await click(settings + ' button');
    await page.ready(textIs(settings + ' p', 'Signing in with Windows and starting the LLM Gateway…'));
    signIn.resolve();
    await page.ready("fetch('/api/bootstrap').then(res => res.json()).then(value => value.gatewayBuiltinActive === true)", 30_000);
    assert.equal(await page.evaluate(bootstrapInstance), initialInstance);
    await page.ready('!' + shown(chat + ' button'));
    assert.ok(listed > 0);
    assert.equal(values.get(urlName), 'http://127.0.0.1:4105/v1');
    assert.equal(values.get(keyName), '');
    await click('#open-settings');
    await click('#settings-nav [data-section=model]');
    await page.ready(shown('#open-gateway-settings'));
    await click('#open-gateway-settings');
    await page.ready(shown('#gateway-editor-url') + ' && document.querySelector("#gateway-editor-test")?.disabled === false');
    assert.equal(await page.evaluate(shown('#gateway-editor-key')), false);
    await click('#gateway-editor-cancel');
    assert.equal(await page.evaluate(shown(settings + ' button')), false);
    assert.deepEqual(calls.filter(args => args[0] === 'refresh-token'), [
      ['refresh-token', '--force', '--restart'],
    ]);
    assert.ok(!calls.some(args => args[0] === 'start'));
    assert.ok(await page.evaluate('!document.documentElement.outerHTML.includes(' + JSON.stringify(key) + ')'));

    serving = false;
    const expectRecovery = async (text: string, button: string) => {
      // Opening Model Providers uses the same status as the chat banner.
      await click('#settings-nav [data-section=runtime]');
      await click('#settings-nav [data-section=model]');
      await page.ready(shown(settings) + ' && ' + textIs(settings + ' p', text));
      assert.ok(await page.evaluate(textIs(settings + ' button', button)));
      assert.ok(await page.evaluate(textIs(chat + ' p', text) + ' && ' + textIs(chat + ' button', button)));
      assert.equal(await page.evaluate(shown('#model-credentials')), false);
    };
    issue = { code: 'config-invalid', line: 3, column: 1 };
    await expectRecovery('gateway.json has invalid JSON at line 3, column 1.', 'Configure upstream');
    await click('#open-gateway-settings');
    await page.ready(shown('#gateway-editor-test') + ' && document.querySelector("#gateway-editor-test").disabled === false');
    await click('#gateway-editor-test');
    await page.ready(textIs('#gateway-editor-status', 'gateway.json has invalid JSON at line 3, column 1.'));
    await click('#gateway-editor-cancel');

    issue = { code: 'models-invalid' };
    await expectRecovery('gateway.json contains invalid model entries.', 'Configure upstream');
    await click(settings + ' button');
    await page.ready(shown('#llm-gateway-upstream'));
    issue = { code: 'port-in-use' };
    await expectRecovery('Another process is using the gateway’s port 4105.', 'Restart Gateway');
    issue = { code: 'crashed', summary: 'runtime-import', raw: key };
    await expectRecovery('The built-in LLM gateway stopped unexpectedly. The gateway runtime could not load a required component.', 'Restart Gateway');
    assert.ok(await page.evaluate('!document.documentElement.outerHTML.includes(' + JSON.stringify(key) + ')'));
    issue = { code: 'not-running' };
    await expectRecovery('The built-in LLM gateway is stopped.', 'Restart Gateway');
    expired = true;
    issue = { code: 'token-expired' };
    await expectRecovery('The upstream sign-in for the built-in LLM gateway has expired.', 'Sign in and start');

    issue = { code: 'token-missing' };
    tokenPresent = expired = false;
    stale = true;
    await expectRecovery('The built-in LLM gateway needs an upstream sign-in.', 'Sign in and start');
    const instance = await page.evaluate(bootstrapInstance);
    listedModels.push('synthetic-new-company-model');
    await click(settings + ' button');
    await page.ready("Boolean(document.querySelector('#model-health [data-alias=synthetic-new-company-model]'))");
    assert.equal(await page.evaluate(bootstrapInstance), instance);

    serving = false;
    issue = { code: 'token-missing' };
    tokenPresent = expired = false;
    stale = true;
    await expectRecovery('The built-in LLM gateway needs an upstream sign-in.', 'Sign in and start');
    const since = calls.length;
    await click('#open-gateway-settings');
    await page.ready(shown('#gateway-editor-test') + ' && document.querySelector("#gateway-editor-test").disabled === false');
    await click('#gateway-editor-test');
    await page.ready(textIs('#gateway-editor-status', 'Connection test passed.'));
    assert.deepEqual(calls.slice(since).filter(([command]) => command !== 'status'), [['sync'], ['refresh-token'], ['start', '--wait', '30']]);

    serving = tokenPresent = false;
    refreshError = 'no_kerberos_ticket';
    issue = { code: 'token-missing' };
    const guidance = 'Windows has no company domain sign-in credentials. Connect to the company network or VPN, press Win+L to lock the PC, sign back in to Windows, then select Sign in and start.';
    await click('#gateway-editor-test');
    const editorSignIn = '#gateway-editor-sign-in';
    await page.ready(textIs('#gateway-editor-status', guidance) + ' && ' + shown(editorSignIn));
    await selectLocale(page, 'zh-TW');
    await page.ready(textIs(editorSignIn, '登入並啟動') + ' && document.querySelector("#gateway-editor-status").textContent.includes("公司網域登入憑證")');
    refreshError = 'blocked-by-security-software';
    await click('#gateway-editor-test');
    await page.ready('document.querySelector("#gateway-editor-status").textContent.includes("防毒軟體")');
    await selectLocale(page, 'en');
    await page.ready(textIs('#gateway-editor-status',
      'Security software blocked an OEP background task. Ask your IT team to review the block or update OEP.'));
    await click(editorSignIn);
    await page.ready('!' + shown(editorSignIn));
    assert.deepEqual(calls.filter(args => args[0] === 'refresh-token').at(-1), ['refresh-token', '--force', '--restart']);
  } finally {
    signIn.resolve();
    if (!done) await page.evaluate(`document.querySelector('#open-settings').click();
      document.querySelector('[data-section=runtime]').click(); document.querySelector('#stop').click();
      document.querySelector('#stop-confirm').click()`).catch(() => {});
    if (!done) {
      const stopped = await Promise.race([opened.then(() => true), new Promise<boolean>(resolve => setTimeout(() => resolve(false), 3_000).unref())]);
      if (!stopped) process.emit('SIGTERM');
    }
    await Promise.all([page.close(), opened]);
  }
});

for (const scenario of ['first-launch', 'late-start', 'returning'] as const) {
  const readyOnLaunch = scenario === 'first-launch';
  const returning = scenario === 'returning';
  test(returning ? 'a returning built-in Gateway connects without opening the first-run dialog' :
    `setup's keyless built-in gateway connects ${readyOnLaunch ? 'on first launch' : 'when it starts later with settings closed'}`,
    { timeout: 120_000 }, async t => {
      const root = dataDirectory();
      const dataRoot = join(root, 'data');
      const home = join(root, 'gateway');
      mkdirSync(dataRoot);
      mkdirSync(home);
      if (returning) {
        const web = join(dataRoot, 'web');
        mkdirSync(web);
        const store = new WebStore(join(web, 'web.sqlite'));
        try { store.saveGatewayConnection(undefined, gatewayAliases, undefined, true); }
        finally { store.close(); }
      } else writeFileSync(join(dataRoot, gatewayBuiltinSetupFile), 'local');
      writeFileSync(join(home, 'gateway.json'), '{"port":4100}');
      let model = 'synthetic-company-first';
      let serving = readyOnLaunch;
      let staleConfig = readyOnLaunch;
      const startupReload: string[] = [];
      let healthChecks = 0;
      let replied = false;
      const remote = 'https://saved-startup-fixture.example.invalid/v1';
      const values = new Map<string, string>(returning ? [
        [gatewayCredentialNames[0], 'http://127.0.0.1:4100/v1'], [gatewayCredentialNames[1], ''], [savedRemoteGatewayNames[0], remote],
      ] : [[gatewayCredentialNames[0], remote]]);
      const paired = Promise.withResolvers<string>();
      const gatewayReadyToObserve = Promise.withResolvers<void>();
      const shutdown = Promise.withResolvers<void>();
      const builtinGateway = new BuiltinGateway({ home, platform: 'linux', homes: {}, cli: async ([command]) => {
        await gatewayReadyToObserve.promise;
        if (command === 'sync' || command === 'restart') startupReload.push(command);
        if (command === 'restart') staleConfig = false;
        return { code: 0, json: { ok: true, managed: true, configured: true, port: 4100,
          state: serving ? 'serving' : 'stopped', ours: serving, config_stale: staleConfig,
          token: { present: true, readable: true, expired: false, days_left: 27 },
          issue: serving ? null : { code: 'not-running' } } };
      } });
      const opened = launch({ dataRoot, builtinGateway, credentials: {
        readCredentials: names => Object.fromEntries(names.map(name => [name, values.get(name)])),
        writeCredential: (name, value) => { if (value === null) values.delete(name); else values.set(name, value); },
      }, handoff: async url => { paired.resolve(url); }, async fetchGateway(input, init) {
        const url = new URL(String(input));
        assert.equal(url.origin, 'http://127.0.0.1:4100');
        assert.equal(new Headers(init?.headers).get('authorization'), null);
        if (!serving) return new Response(null, { status: 503 });
        if (url.pathname.endsWith('/health/liveliness')) return new Response(null);
        if (url.pathname === '/v1/models') return Response.json({ object: 'list', data: [{ id: model }] });
        const body = JSON.parse(String(init?.body));
        assert.equal(body.model, model);
        if (body.stream) {
          replied = true;
          return completion(model, [{ role: 'assistant', content: 'Synthetic gateway reply' }], 'stop');
        }
        if (++healthChecks <= 2 || readyOnLaunch && !replied) return new Response(null, { status: 503 });
        return Response.json({ choices: [{ message: { content: 'OEP-READY' } }] });
      } }).finally(() => shutdown.resolve());
      const api = await webAPI(await Promise.race([paired.promise, opened.then(() => { throw new Error('The test launcher closed'); })]));
      const read = async (path: string) => {
        const response = await api.get(path);
        assert.equal(response.status, 200);
        return response.json();
      };
      const snapshot = () => read('/api/settings/model');
      const waitForModel = async () => {
        for (let attempt = 0; attempt < 100; attempt++) {
          const value = await snapshot();
          if (value.defaultAlias === model && value.aliases[0]?.healthy) return value;
          await pause(200);
        }
        assert.fail('The built-in model did not become verified');
      };
      let page: Awaited<ReturnType<typeof chromium>> | undefined;
      try {
        const initial = await read('/api/bootstrap');
        const before = await snapshot();
        assert.equal(before.credentialsConfigured, false, 'the workbench listens before even a slow gateway status call returns');
        if (returning) {
          assert.equal(before.gatewayConnecting, true);
          assert.equal(initial.gatewaySetup, null);
          assert.equal(initial.gatewayBuiltinActive, true);
          assert.equal(initial.gatewayBuiltinSetup, undefined);
          assert.equal((await api.post('/api/settings/gateway/skip', {})).status, 409);
        } else gatewayReadyToObserve.resolve();
        if (readyOnLaunch) {
          const connected = await until(async () => {
            const value = await snapshot();
            if (value.credentialsConfigured) return value;
          }, 15_000);
          assert.deepEqual(connected.choices, [model]);
          assert.equal(connected.aliases[0].healthy, false);
          const session = await api.post('/api/sessions', { agent: 'inspector' });
          assert.equal(session.status, 201);
          const { id } = await session.json();
          assert.equal((await api.post('/api/sessions/' + id + '/turns', {
            id: randomUUID(), text: 'Reply to this synthetic readiness turn.', attachments: [], workbook: false,
          })).status, 202);
        } else {
          page = await chromium(join(root, 'late-gateway-browser'));
          const separator = api.cookie.indexOf('=');
          await page.command('Network.setCookie', { name: api.cookie.slice(0, separator), value: api.cookie.slice(separator + 1), url: api.origin });
          await page.command('Page.navigate', { url: api.origin });
          if (returning) {
            await page.ready("['Connecting to the Gateway…', '正在連線至 Gateway…'].includes(document.querySelector('#provider-gateway-status')?.textContent)");
            assert.equal(await page.evaluate("document.querySelector('#gateway-setup').open"), false);
          } else await page.ready("document.querySelector('#provider-gateway-status')?.textContent.trim().length > 0");
        }
        const readyAt = performance.now();
        serving = true;
        gatewayReadyToObserve.resolve();
        const verified = await waitForModel();
        t.diagnostic(`Serving to verified model: ${Math.round(performance.now() - readyAt)} ms`);
        if (page) {
          const remaining = Math.max(1, 20_000 - (performance.now() - readyAt));
          await page.ready("document.querySelector('#provider-gateway-status').classList.contains('provider-ready')", remaining);
          if (returning) assert.equal(await page.evaluate("document.querySelector('#gateway-setup').open"), false);
          t.diagnostic(`Serving to verified in Chromium: ${Math.round(performance.now() - readyAt)} ms`);
        }
        assert.deepEqual(verified.choices, [model]);
        assert.deepEqual(verified.selected, [model]);
        if (readyOnLaunch) {
          assert.equal(replied, true);
          assert.deepEqual(startupReload, ['sync', 'restart']);
        }
        assert.equal((await read('/api/bootstrap')).instance, initial.instance);
        assert.equal(values.get(gatewayCredentialNames[0]), 'http://127.0.0.1:4100/v1');
        assert.equal(values.get(gatewayCredentialNames[1]), '');
        assert.equal(values.get(savedRemoteGatewayNames[0]), remote);

        model = 'synthetic-company-replacement';
        const test = await api.post('/api/settings/model/gateway/test', { url: 'http://127.0.0.1:4100/v1' });
        assert.equal(test.status, 200);
        assert.deepEqual((await waitForModel()).choices, [model]);
        model = 'synthetic-company-saved';
        const saved = await api.post('/api/settings/model/gateway/save', { url: 'http://127.0.0.1:4100/v1' });
        assert.equal(saved.status, 200);
        assert.deepEqual((await waitForModel()).choices, [model]);
        assert.equal((await read('/api/bootstrap')).instance, initial.instance);
      } finally {
        gatewayReadyToObserve.resolve();
        await page?.close();
        await api.post('/api/stop', {}).catch(() => {});
        await Promise.race([shutdown.promise, pause(3_000)]);
        await opened;
      }
    });
}
