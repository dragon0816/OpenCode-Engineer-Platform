import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { get } from 'node:http';
import { userInfo } from 'node:os';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { strFromU8, unzipSync } from 'fflate';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { publicRun } from '../../apps/adapter/src/http/chat.ts';
import { turnMarker } from '../../apps/adapter/src/opencode/turn-limits.ts';
import { AttachmentService } from '../../apps/adapter/src/runs/attachments.ts';
import { DelegationService } from '../../apps/adapter/src/runs/delegation.ts';
import { Dispatcher } from '../../apps/adapter/src/runs/dispatcher.ts';
import { ExternalDelegations } from '../../apps/adapter/src/runs/external-delegations.ts';
import { ExternalExecutor } from '../../apps/adapter/src/runs/external-executor.ts';
import { claudePathRule, helperDoctorReason, helperDoctorState, helperReady, type HelperStatus } from '../../apps/adapter/src/runs/external-cli.ts';
import { verifiedExternalOutput } from '../../apps/adapter/src/runs/external-copy.ts';
import { helpers, type Provider } from '../../apps/adapter/src/runs/external-ledger.ts';
import { ExternalSources } from '../../apps/adapter/src/runs/external-sources.ts';
import { ExternalTiming } from '../../apps/adapter/src/runs/external-timing.ts';
import { processCreated, recordedProcess } from '../../apps/adapter/src/runs/process-identity.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import { canonicalWorkspaceDirectory } from '../../apps/adapter/src/runs/workspace.ts';
import { sha256 } from '../../packages/knowledge/src/snapshot.ts';
import type { RunRecord } from '../../packages/contracts/src/run.ts';
import { until } from '../../scripts/phase0/probe-http.ts';
import { directCliFixture, processGone } from '../fixtures/external-helpers/direct-cli.ts';
import { helperAdapterRuntime, memoryHelper } from '../fixtures/external-helpers/memory-cli.ts';
import { helperChat } from '../fixtures/external-helpers/chat.ts';
import { externalTurnSnapshot } from '../../apps/adapter/src/runs/external-turn.ts';
import { LocalReferences } from '../../apps/adapter/src/runs/local-references.ts';
import { guardedFixtureDirectory } from '../project-test-directory.ts';
import { dataDirectory } from './test-data.ts';
import { webAPI } from './web-api.ts';
import { chromium } from './chromium.ts';
import { selectLocale } from './gui-locales.ts';

test('an empty Main conversation can choose a helper and reach Doctor with the Gateway down', { timeout: 120_000 }, async () => {
  const root = dataDirectory();
  const { executor, launched } = memoryHelper(root, undefined, undefined, undefined, [
    { id: 'synthetic-codex-a', name: 'Synthetic Atlas', efforts: ['low', 'high'], defaultEffort: 'low' },
    { id: 'synthetic-codex-b', name: 'Synthetic Birch' },
  ]);
  const initial = 'synthetic-default';
  const alternate = 'synthetic-alternate';
  const runtime = Object.assign(helperAdapterRuntime(root, initial), {
    aliases: [initial, alternate], builtInAliases: [initial, alternate], gatewayReachable: false,
    aliasHealth: () => [initial, alternate].map(alias => ({ alias, healthy: false })),
  });
  const adapter = await startAdapter(root, runtime, () => {}, true, undefined, undefined, { executor });
  let page: Awaited<ReturnType<typeof chromium>> | undefined;
  try {
    const api = await webAPI(adapter.pairURL());
    page = await chromium(join(root, 'c'));
    const element = (selector: string) => `document.querySelector(${JSON.stringify(selector)})`;
    const click = async (selector: string) => {
      await page!.ready(`${element(selector)}?.checkVisibility() && !${element(selector)}.disabled`, 25_000);
      await page!.evaluate(`${element(selector)}.click()`);
    };
    const model = element('#open-model-picker');
    const modelName = element('#composer-model-name');
    const recovery = element('#session-gateway-reason');
    await page.command('Page.navigate', { url: adapter.pairURL() });
    await page.ready(`${recovery}?.checkVisibility() && !${model}.disabled`, 25_000);
    assert.equal(await page.evaluate('Boolean(document.querySelector("#gateway-setup[open]"))'), false);
    assert.equal(await page.evaluate('localStorage.getItem("oep.activeSession")'), null);
    assert.equal(await page.evaluate(`${modelName}.textContent`), initial);
    await click('#open-model-picker');
    await page.ready(`${element('[data-model-provider="gateway"]')}?.hasAttribute('data-offline')`);
    await click(`[data-model-choice="${alternate}"]`);
    await page.ready(`${modelName}.textContent === ${JSON.stringify(alternate)} && !${model}.disabled`);
    assert.equal(await page.evaluate('localStorage.getItem("oep.activeSession")'), null);
    await selectLocale(page, 'zh-TW');
    await page.ready(`${recovery}.textContent.includes('目前無法使用 Gateway')`);
    await click('#session-gateway-action');
    await page.ready(`${element('#provider-codex_cli-detail')}?.checkVisibility()`);
    await click('#settings-nav [data-section="about"]');
    await click('#open-doctor');
    await page.ready(`${element('#doctor-panel')}?.open && ${element('[data-doctor-area="gateway"]')}?.checkVisibility()`);
    await page.evaluate(`${element('#doctor-panel')}.close()`);
    await click('#close-settings');

    const helpers = await (await api.get('/api/settings/external-helpers')).json();
    const { provider, revision } = helpers.find((item: { provider: Provider }) => item.provider === 'codex_cli');
    assert.equal((await api.post('/api/settings/external-helpers', { provider, revision, enabled: true })).status, 200);
    await selectLocale(page, 'en');
    await page.ready(`${recovery}.textContent.includes('The Gateway is unavailable') && ` +
      `${element('#session-gateway-action')}.textContent.includes('Codex')`, 25_000);
    await click('#session-gateway-action');
    await page.ready(`${modelName}.textContent === 'Codex' && !${model}.disabled && !${recovery}.checkVisibility()`);
    assert.equal(await page.evaluate('localStorage.getItem("oep.activeSession")'), null);
    await page.command('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
    await click('#open-model-picker');
    const search = element('#model-picker-search');
    await page.evaluate(`${search}.value = 'atlas'; ${search}.dispatchEvent(new Event('input'))`);
    await page.ready(`${element('[data-model-choice="synthetic-codex-a"]')}?.checkVisibility() &&
      !${element('[data-model-choice="synthetic-codex-b"]')}`);
    await page.evaluate(`${search}.focus()`);
    await page.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 });
    await page.ready(`document.activeElement === ${element('[data-model-choice="synthetic-codex-a"]')}`);
    assert.equal(await page.evaluate(`(() => {
      const panel = ${element('#model-picker')};
      const area = panel.getBoundingClientRect();
      return area.left >= 0 && area.right <= innerWidth && panel.scrollWidth <= panel.clientWidth;
    })()`), true);
    await click('[data-model-favorite="synthetic-codex-a"]');
    await page.ready(`${element('[data-model-favorite="synthetic-codex-a"]')}.getAttribute('aria-pressed') === 'true'`);
    await click('[data-model-provider="favorites"]');
    await page.ready(`${element('[data-model-choice="synthetic-codex-a"]')}?.checkVisibility()`);
    const selectFirst = async () => {
      await page!.command('Input.dispatchKeyEvent', { type: 'keyDown', key: '1', code: 'Digit1', modifiers: 2, windowsVirtualKeyCode: 49 });
      await page!.command('Input.dispatchKeyEvent', { type: 'keyUp', key: '1', code: 'Digit1', modifiers: 2, windowsVirtualKeyCode: 49 });
    };
    await selectFirst();
    await page.ready(`${element('[data-effort="default"]')}?.getAttribute('aria-pressed') === 'true' &&
      ${element('[data-effort="low"]')}?.getAttribute('aria-pressed') === 'false'`);
    await click('[data-effort="high"]');
    await page.ready(`${modelName}.textContent.includes('High') && ${element('[data-effort="high"]')}?.getAttribute('aria-pressed') === 'true'`);
    await selectFirst();
    await page.ready(`${modelName}.textContent.includes('High')`);
    await page.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await page.ready(`!${element('#model-picker')}.matches(':popover-open') && document.activeElement === ${model}`);
    await page.evaluate(`${element('#prompt')}.value = 'Synthetic offline conversation'`);
    await click('#send');
    await page.ready("document.querySelector('#messages').textContent.includes('Synthetic external reply')", 25_000);
    assert.equal(launched.length, 1);
    const { agents } = await (await api.get('/api/agents')).json();
    const main = agents.find((item: { id: string }) => item.id === 'main');
    assert.equal(main.modelSource, 'gateway');
    const sessions = await (await api.get(`/api/agents/main/workspaces/${main.workspaces[0].id}/sessions`)).json();
    assert.deepEqual(sessions[0].modelSelection, { provider, model: 'synthetic-codex-a', effort: 'high' });
    assert.deepEqual(await (await api.get('/api/model-favorites')).json(), [{ provider, model: 'synthetic-codex-a' }]);
    await click('#composer-agent-settings');
    await click('#agent-tab-model');
    const change = (selector: string, value: string) => page!.evaluate(
      `${element(selector)}.value = ${JSON.stringify(value)}; ${element(selector)}.dispatchEvent(new Event('change', { bubbles: true }))`);
    await change('#agent-model', 'external:codex_cli');
    await change('#agent-helper-model', 'synthetic-codex-a');
    await change('#agent-helper-effort', 'low');
    await click('#save-assistant');
    await until(async () => {
      const { agent } = await (await api.get('/api/agents/main')).json();
      return agent.helperModel?.effort === 'low' ? true : undefined;
    }, 20_000);
    const retained = await (await api.get(`/api/agents/main/workspaces/${main.workspaces[0].id}/sessions`)).json();
    assert.equal(retained[0].modelSelection.effort, 'high');
  } finally {
    await page?.close();
    await adapter.close();
  }
});

test('Gemini API keys can be saved, replaced and removed in Settings in both locales', { timeout: 120_000 }, async () => {
  const root = dataDirectory();
  let credential: string | undefined;
  let readFailed = false;
  const fake = directCliFixture(root, {
    readCredentials: () => {
      if (readFailed) throw new Error('synthetic credential read timeout');
      return { GEMINI_API_KEY: credential };
    },
    writeCredential: (_name, value) => { credential = value ?? undefined; },
  });
  const executor = new ExternalExecutor(root, fake.launcher);
  let adapter: Awaited<ReturnType<typeof startAdapter>> | undefined;
  let page: Awaited<ReturnType<typeof chromium>> | undefined;
  const query = (selector: string) => `document.querySelector(${JSON.stringify(selector)})`;
  const dialog = 'dialog.external-dialog[open]';
  const field = dialog + ' [data-gemini-key]';
  const save = dialog + ' [data-gemini-key-save]';
  const remove = dialog + ' [data-gemini-key-remove]';
  const queryText = (selector: string, text: string) => `${query(selector)}?.textContent.includes(${JSON.stringify(text)})`;
  try {
    adapter = await startAdapter(root, helperAdapterRuntime(root, 'synthetic-gemini-key-ui'), () => {}, true, undefined, undefined, { executor });
    page = await chromium(join(root, 'c'));
    const click = async (selector: string) => {
      await page!.ready(`${query(selector)}?.checkVisibility() && !${query(selector)}.disabled`, 30_000);
      await page!.evaluate(`${query(selector)}.click()`);
    };
    const setKey = async (key: string) => {
      await page!.evaluate(`${query(field)}.value = ${JSON.stringify(key)}`);
      await click(save);
      await page!.ready(`${query(field)}.value === '' && !${query(save)}.disabled`);
      assert.equal(credential, key);
      assert.equal(await page!.evaluate(queryText(dialog, key)), false);
    };
    await page.command('Page.navigate', { url: adapter.pairURL() });
    await page.ready("document.querySelector('#stop')?.disabled === false && location.hash === ''", 30_000);
    await click('#open-settings');
    await click('#settings-nav [data-section="model"]');
    const card = '#provider-gemini_cli';
    for (const [locale, manage, saved, replace, removed, confirmation, signedIn, close] of [
      ['en', 'Manage sign-in', 'Using Gemini API key', 'Replace key', 'Remove key', 'Remove the saved Gemini API key?', 'Signed in', 'Close'],
      ['zh-TW', '管理登入', '使用 Gemini API 金鑰', '更換金鑰', '移除金鑰', '要移除已儲存的 Gemini API 金鑰嗎？', '已登入', '關閉'],
    ] as const) {
      await selectLocale(page, locale);
      await page.ready(queryText(card, signedIn), 30_000);
      if (!await page.evaluate(`${query(card + '-detail')}.checkVisibility()`)) await click(card);
      await page.ready(queryText(card + '-login', manage));
      await click(card + '-login');
      await page.ready(`${query(field)}?.checkVisibility()`);
      assert.equal(await page.evaluate(`${query(field)}.type`), 'password');
      assert.equal(await page.evaluate(`${query(dialog + ' a[href*="aistudio.google.com"]')}.href`), 'https://aistudio.google.com/apikey');
      await setKey('synthetic-gemini-key-' + locale);
      await page.ready(queryText(dialog, saved));
      await page.evaluate(`Array.from(${query(dialog)}.querySelectorAll('button')).find(button =>
        button.textContent === ${JSON.stringify(close)}).click()`);
      await page.ready(queryText(card, saved));
      if (!await page.evaluate(`${query(card + '-detail')}.checkVisibility()`)) await click(card);
      await click(card + '-login');
      await page.ready(queryText(save, replace));
      await setKey('synthetic-gemini-replacement-' + locale);
      assert.equal(await page.evaluate(`${query(remove)}.textContent`), removed);
      await page.evaluate("window.confirm = text => { window.removeConfirmation = text; return false; }");
      await click(remove);
      assert.equal(String(await page.evaluate('window.removeConfirmation')).startsWith(confirmation), true);
      assert.equal(credential, 'synthetic-gemini-replacement-' + locale);
      await page.evaluate('window.confirm = () => true');
      await click(remove);
      await page.ready(`${query(remove)}.hidden && ${queryText(dialog, signedIn)}`);
      assert.equal(credential, undefined);
      await page.evaluate(`Array.from(${query(dialog)}.querySelectorAll('button')).find(button =>
        button.textContent === ${JSON.stringify(close)}).click()`);
      await page.ready(queryText(card, signedIn));
    }
    await selectLocale(page, 'en');
    fake.environment.GOOGLE_API_KEY = 'synthetic-google-fallback';
    readFailed = true;
    if (!await page.evaluate(`${query(card + '-detail')}.checkVisibility()`)) await click(card);
    await click(card + '-recheck');
    await page.ready(queryText(card + '-detail', 'OEP could not read the saved Gemini API key'));
    await click(card + '-login');
    await page.ready(queryText(dialog, 'Signed in'));
    const logout = `Array.from(${query(dialog)}.querySelectorAll('button')).find(button => button.textContent === 'Sign out')`;
    assert.equal(await page.evaluate(`${logout}.checkVisibility() && !${logout}.disabled`), true);
    await page.evaluate(`${logout}.click()`);
    await page.ready(queryText(dialog, 'Using GOOGLE_API_KEY as a fallback'));
    assert.equal(await page.evaluate(`${logout}.checkVisibility() && ${logout}.disabled`), true);
    assert.equal(fake.launches(), 0, 'Settings did not run a Gemini prompt');

    await adapter.close();
    const noStorage = directCliFixture(join(root, 'no-key-storage'));
    adapter = await startAdapter(root, helperAdapterRuntime(root, 'synthetic-gemini-key-ui'), () => {}, true, undefined, undefined,
      { executor: new ExternalExecutor(root, noStorage.launcher) });
    await page.command('Page.navigate', { url: adapter.pairURL() });
    await page.ready("document.querySelector('#stop')?.disabled === false && location.hash === ''", 30_000);
    await selectLocale(page, 'en');
    await click('#open-settings');
    await click('#settings-nav [data-section="model"]');
    await page.ready(queryText(card, 'Signed in'), 30_000);
    if (!await page.evaluate(`${query(card + '-detail')}.checkVisibility()`)) await click(card);
    await click(card + '-login');
    await page.ready(queryText(dialog, 'Signed in'));
    assert.equal(await page.evaluate(`Boolean(${query(field)}?.checkVisibility())`), false);
  } finally {
    await page?.close();
    await adapter?.close();
  }
});

const assertGeminiKeyAbsent = (text: string, key: string, surface: string) => {
  assert.equal(text.includes(key) || text.includes(JSON.stringify(key).slice(1, -1)), false, surface);
};

test('stored Gemini key stays out of chat replies, diagnostics, HTTP, Doctor and logs, and a stale copy can recover',
  { timeout: 120_000 }, async () => {
    const root = dataDirectory();
    const provider = 'gemini_cli';
    const key = 'synthetic-stored-chat"\\credential';
    let stored: string | undefined;
    const fake = directCliFixture(root, {
      readCredentials: () => ({ GEMINI_API_KEY: stored }),
      writeCredential: (_name, value) => { stored = value ?? undefined; },
    });
    fake.expectGeminiKey(key);
    const executor = new ExternalExecutor(root, fake.launcher);
    const adapter = await startAdapter(root, helperAdapterRuntime(root), () => {}, true, undefined, undefined, { executor });
    try {
      const api = await webAPI(adapter.pairURL());
      const json = async (response: Response, status = 200) => {
        const output = await response.text();
        assertGeminiKeyAbsent(output, key, 'HTTP response');
        assert.equal(response.status, status, output);
        return JSON.parse(output);
      };
      const settingsPath = '/api/settings/external-helpers';
      const auth = await json(await api.post(settingsPath + '/auth', { provider, action: 'key', key }));
      assert.equal(auth.geminiKeySource, 'stored');
      const settings = await json(await api.get(settingsPath));
      const { revision } = settings.find((setting: { provider: Provider }) => setting.provider === provider);
      await json(await api.post(settingsPath, { provider, revision, enabled: true }));
      const { revision: agentRevision } = await json(await api.get('/api/agents'));
      const { agent } = await json(await api.post('/api/agents', {
        revision: agentRevision, name: 'Synthetic Gemini assistant', modelSource: provider,
      }), 201);
      const workspace = agent.workspaces.find(({ isDefault }: { isDefault: boolean }) => isDefault).id;
      const sessions = `/api/agents/${agent.id}/workspaces/${workspace}/sessions`;
      const { id } = await json(await api.post(sessions, {}), 201);
      const route = sessions + '/' + id;
      const config = join(root, 'agents', helpers[provider].id, 'external-overlays', id, '.gemini');
      mkdirSync(config, { recursive: true });
      writeFileSync(join(config, 'settings.json'), '{"security":{"auth":{"selectedType":"gemini-api-key"}}}');
      using ledger = new DatabaseSync(join(root, 'web.sqlite'), { readOnly: true });
      const read = ledger.prepare('SELECT record FROM runs WHERE id=?');
      const turn = async (task: string) => {
        const turnId = randomUUID();
        await json(await api.post(route + '/turns', { id: turnId, text: 'Synthetic owner task ' + task, attachments: [], workbook: false }), 202);
        return until(async () => {
          const record = read.get(turnId)?.record;
          if (typeof record !== 'string') return;
          const run = JSON.parse(record) as RunRecord;
          if (!['verified', 'failed', 'cancelled', 'indeterminate'].includes(run.state)) return;
          assertGeminiKeyAbsent(record, key, 'durable chat run');
          return run;
        }, 30_000);
      };
      const first = await turn('reply after a crash');
      assert.equal(first.state, 'verified', JSON.stringify(first.external?.issue));
      assert.equal(first.external?.reply, 'Synthetic credential echo: [redacted]');
      assert.equal(existsSync(config), false);
      const failed = await turn('reports key error');
      assert.equal(failed.state, 'failed');
      assert.equal(failed.external?.issue?.code, 'external-cli-sign-in');
      assert.match(failed.external?.issue?.diagnostics?.stderr ?? '', /credential echo: \[redacted\]/);
      const state = await json(await api.get(route + '/state'));
      assert.ok(state.messages.some((item: { text: string }) => item.text === first.external?.reply));
      assert.match(JSON.stringify(state.runs.find((run: { id: string }) => run.id === failed.id)), /credential echo: \[redacted\]/);

      const dirty = await turn('leave extra Gemini settings');
      assert.equal(dirty.external?.issue?.code, 'external-gemini-copy-reset');
      const extra = join(config, 'synthetic-extra.txt');
      assert.equal(readFileSync(extra, 'utf8'), 'Keep this Gemini file');
      const launches = fake.launches();
      const blocked = await turn('reply before resetting');
      assert.equal(blocked.external?.issue?.code, 'external-gemini-copy-reset');
      assert.equal(fake.launches(), launches);
      assert.equal(readFileSync(extra, 'utf8'), 'Keep this Gemini file');
      const view = await json(await api.get(route + '/state'));
      assert.equal(view.runs.find((run: { id: string }) => run.id === blocked.id)?.errorDetail?.code, 'external-gemini-copy-reset');
      rmSync(extra);
      assert.equal((await turn('reply after resetting')).state, 'verified');
      assert.equal(existsSync(config), false);

      await json(await api.post('/api/doctor/v1/status', { area: 'helpers' }));
      const report = await json(await api.post('/api/doctor/v1/report', { areas: ['helpers'] }));
      assert.ok(Object.keys(report.files).length > 0);
      const download = await api.post('/api/doctor/v1/report', { reportId: report.reportId });
      assert.equal(download.status, 200);
      for (const [name, bytes] of Object.entries(unzipSync(new Uint8Array(await download.arrayBuffer())))) {
        assertGeminiKeyAbsent(strFromU8(bytes), key, name);
      }
      const log = readFileSync(join(root, 'web-turns.jsonl'), 'utf8');
      assert.match(log, /external-helper-failed.*credential echo: \[redacted\]/);
      assertGeminiKeyAbsent(log, key, 'chat audit log');
      assertGeminiKeyAbsent(JSON.stringify(fake.runs()), key, 'helper launch log');
    } finally { await adapter.close(); }
  });

async function assertDirectPolicy(provider: Provider) {
  const folder = canonicalWorkspaceDirectory(mkdtempSync(join(process.env.OEP_DATA_DIR!, 'direct-helper-')));
  const directory = join(folder, 'session');
  mkdirSync(join(directory, 'attachments'), { recursive: true });
  const store = new WebStore(join(folder, 'web.sqlite'));
  try {
    store.external.ensureTarget(provider);
    store.external.saveSettings({ ...store.external.settings(provider), enabled: true });
    store.updateAgent('main', store.agents().find(({ id }) => id === 'main')!.revision, { modelSource: provider }, 'available');
    store.external.classifyWorkspace(helpers[provider].id, 'public');
    store.external.classifyWorkspace('legacy-default', 'public');
    const session = { project: 'default' as const, id: randomUUID(), upstreamID: 'synthetic', createdAt: Date.now(),
      agent: 'inspector' as const, alias: 'synthetic' };
    store.createSession(session);
    const attachments = new AttachmentService(store);
    const sources = new ExternalSources(store, { attachments, workspace: () => directory }, folder);
    const data = Buffer.from('Synthetic attachment');
    const file = await attachments.upload(session.id, directory, 'notes.txt', 'text/plain', data.length, async () => data);
    const restricted = await attachments.upload(session.id, directory, 'restricted.txt', 'text/plain', data.length, async () => data);
    sources.classify(session, store.external.attachmentSource(session.id, restricted.id)!, restricted.sha256, 'confidential');
    const input = { id: randomUUID(), text: 'Synthetic message', attachments: [file.id], workbook: false };
    const capture = () => externalTurnSnapshot(store, store, session, provider, input, undefined, attachments, directory, AbortSignal.timeout(30_000));
    assert.equal((await capture()).manifest.inputs[0].sha256, file.sha256);
    // A confidential label no longer stops the attachment (DECISIONS 2026-11-30). Keys and credentials still do.
    input.attachments = [restricted.id];
    assert.equal((await capture()).manifest.inputs[0].sha256, restricted.sha256);
    const key = Buffer.from('token sk-ant-' + 'a'.repeat(30));
    const keyed = await attachments.upload(session.id, directory, 'keyed.txt', 'text/plain', key.length, async () => key);
    input.attachments = [keyed.id];
    await assert.rejects(capture, { code: 'external-secret', item: 'keyed.txt' });
    input.attachments = [file.id];
    const confirmed = await capture();
    const helper = memoryHelper(folder, () => writeFileSync(join(directory, 'attachments', file.id + '.source'), 'Synthetic mutation'));
    await assert.rejects(helper.executor.execute(confirmed, input.id, { timeoutMs: 900_000 }, new AbortController().signal, () => {},
      async () => { await capture(); }, () => {}, capture), { code: 'external-changed', item: 'notes.txt' });
    assert.equal(helper.launched.length, 0);
  } finally {
    store.close();
    rmSync(folder, { recursive: true, force: true });
  }
}

test('Antigravity signs into its OEP profile and keeps ACP metadata out of chat and Doctor', {
  skip: process.platform !== 'win32', timeout: 120_000,
}, async () => {
  const root = dataDirectory();
  const provider = 'antigravity_cli';
  const fake = directCliFixture(root);
  const executor = new ExternalExecutor(root, fake.launcher);
  const adapter = await startAdapter(root, helperAdapterRuntime(root), () => {}, true, undefined, undefined, { executor });
  const settings = '/api/settings/external-helpers';
  const fixtureEvents = join(root, 'antigravity-profile', 'home', '.gemini', 'fixture-events.jsonl');
  const events = () => readFileSync(fixtureEvents, 'utf8').trim().split('\n').map(line => JSON.parse(line).type as string);
  const noAuthData = (text: string) => assert.doesNotMatch(text, /synthetic-private-state|synthetic-account@example\.test|synthetic-provider-session/);
  let page: Awaited<ReturnType<typeof chromium>> | undefined;
  try {
    const api = await webAPI(adapter.pairURL());
    const json = async (response: Response, code = 200) => {
      const text = await response.text();
      noAuthData(text);
      assert.equal(response.status, code, text);
      return JSON.parse(text);
    };
    fake.mode('agy-unknown');
    const unknown: HelperStatus = await json(await api.post(settings + '/recheck', { provider }));
    assert.deepEqual(unknown, { installation: 'detected', version: '1.5.25', login: 'unknown' });
    assert.equal(helperDoctorState(unknown, provider), 'unknown');
    fake.mode('agy-login-closed');
    assert.equal((await json(await api.post(settings + '/recheck', { provider }))).login, 'signedOut');
    page = await chromium(join(root, 'c'));
    await page.command('Page.navigate', { url: adapter.pairURL() });
    await page.ready("document.querySelector('#stop')?.disabled === false && location.hash === ''", 30_000);
    await selectLocale(page, 'en');
    await page.evaluate("document.querySelector('#open-settings').click()");
    await page.evaluate("document.querySelector('#settings-nav [data-section=model]').click()");
    const row = "document.querySelector('#provider-antigravity_cli')";
    const manage = "document.querySelector('#provider-antigravity_cli-login')";
    await page.ready(row + "?.textContent.includes('Signed out')", 30_000);
    await json(await api.post('/api/doctor/v1/status', { area: 'helpers' }));
    assert.ok(events().every(event => event === 'session/new'));
    const dialog = "document.querySelector('dialog.external-dialog[open]')";
    for (const [locale, label, action, close, paste, behind] of [
      ['zh-TW', '管理登入', '開啟登入終端機', '關閉', '按滑鼠右鍵貼上代碼，再按 Enter', '可能在瀏覽器後方'],
      ['en', 'Manage sign-in', 'Open sign-in terminal', 'Close', 'right-click to paste the code, then press Enter', 'may be behind your browser'],
    ] as const) {
      await selectLocale(page, locale);
      const actionLabel = JSON.stringify(action);
      if (!await page.evaluate(manage + '?.checkVisibility()')) await page.evaluate(row + '.click()');
      await page.ready(manage + '?.checkVisibility() && ' + manage + '?.textContent === ' + JSON.stringify(label));
      await page.evaluate(manage + '.click()');
      const submit = dialog + "?.querySelector('button[type=submit]')";
      await page.ready(submit + '?.textContent === ' + actionLabel);
      const instructions = await page.evaluate<string>(dialog + '.textContent');
      assert.ok(instructions.includes(paste));
      assert.ok(instructions.includes(behind));
      if (locale === 'en') {
        await page.evaluate(submit + '.click()');
        await page.ready(dialog + "?.textContent.includes('sign-in window closed before sign-in finished') && !" + submit + '?.disabled', 30_000);
        fake.mode('agy-settings-legacy');
        await page.evaluate(submit + '.click()');
        await page.ready(dialog + "?.textContent.includes('Signed in')", 30_000);
        noAuthData(await page.evaluate(dialog + '.textContent'));
      }
      await page.evaluate('Array.from(' + dialog + '.querySelectorAll("button")).find(button => button.textContent === ' +
        JSON.stringify(close) + ').click()');
    }
    assert.equal(events().filter(event => event === 'login').length, 2);
    await page.close();
    page = undefined;

    const configured = (await json(await api.get(settings))).find((setting: { provider: Provider }) => setting.provider === provider);
    assert.deepEqual(configured.status, { installation: 'detected', version: '1.5.25', login: 'signedIn',
      issue: 'antigravity-settings-rejected' });
    const compatibility = JSON.parse(readFileSync(join(root, 'antigravity-profile', 'home', '.gemini', 'antigravity-cli', 'settings.json'), 'utf8'));
    assert.deepEqual(Object.keys(compatibility).sort(), ['allowNonWorkspaceAccess', 'permissions']);
    assert.equal(compatibility.allowNonWorkspaceAccess, false);
    await json(await api.post(settings, { provider, revision: configured.revision, enabled: true }));
    const { revision } = await json(await api.get('/api/agents'));
    const { agent } = await json(await api.post('/api/agents', { revision, name: 'Synthetic Antigravity assistant', modelSource: provider }), 201);
    const workspace = agent.workspaces.find(({ isDefault }: { isDefault: boolean }) => isDefault).id;
    const sessions = '/api/agents/' + agent.id + '/workspaces/' + workspace + '/sessions';
    const { id } = await json(await api.post(sessions, {}), 201);
    const route = sessions + '/' + id;
    using ledger = new DatabaseSync(join(root, 'web.sqlite'), { readOnly: true });
    const read = ledger.prepare('SELECT record FROM runs WHERE id=?');
    for (const task of ['edit copy', 'reply', 'reports sign-in']) {
      const turnId = randomUUID();
      await json(await api.post(route + '/turns', { id: turnId, text: 'Synthetic owner task ' + task, attachments: [], workbook: false }), 202);
      const run = await until(async () => {
        const record = read.get(turnId)?.record;
        if (typeof record !== 'string') return;
        noAuthData(record);
        const run = JSON.parse(record) as RunRecord;
        if (['verified', 'failed', 'cancelled', 'indeterminate'].includes(run.state)) return run;
      }, 30_000);
      if (task === 'reports sign-in') {
        assert.equal(run.state, 'failed');
        assert.equal(run.external?.issue?.code, 'external-cli-sign-in');
      } else {
        assert.equal(run.state, 'verified', JSON.stringify(run.external?.issue));
        assert.equal(run.external?.reply, task === 'reply'
          ? 'Passed 4/5 tests. git@github.com:org/repo and user@example.com.\n\nOK' : 'OK');
        assert.equal(run.external?.helperSession, undefined);
        if (task === 'edit copy') {
          const { copyDirectory, manifestSha256 } = run.external!;
          assert.ok(copyDirectory && manifestSha256);
          assert.equal(verifiedExternalOutput(copyDirectory, manifestSha256, 0)?.data.toString(), 'Synthetic added file');
        }
      }
    }
    const sequence = events();
    const prompts = sequence.flatMap((event, index) => event === 'session/prompt' ? [index] : []);
    assert.equal(prompts.length, 3);
    assert.ok(prompts.every(index => sequence[index - 1] === 'session/new'));
    await json(await api.get(route + '/state'));
    const { reportId } = await json(await api.post('/api/doctor/v1/report', { areas: ['helpers'] }));
    const download = await api.post('/api/doctor/v1/report', { reportId });
    assert.equal(download.status, 200);
    for (const bytes of Object.values(unzipSync(new Uint8Array(await download.arrayBuffer())))) noAuthData(strFromU8(bytes));
    noAuthData(readFileSync(join(root, 'web-turns.jsonl'), 'utf8'));
    const reset = await json(await api.post(settings + '/auth', { provider, action: 'logout' }));
    assert.equal(reset.login, 'signedOut');
    assert.equal(existsSync(fixtureEvents), false, 'the retired profile was removed');
  } finally {
    await page?.close();
    await adapter.close();
  }
});

test('Antigravity sign-in and reset leave other providers available while the profile is in use', {
  skip: process.platform !== 'win32', timeout: 120_000,
}, async () => {
  const root = dataDirectory();
  const fake = directCliFixture(root);
  fake.mode('agy-login-held');
  const claude = 'claude_code';
  const chatFixture = fileURLToPath(new URL('../fixtures/external-helpers/benchmark-cli.mjs', import.meta.url));
  // This fixture accepts the resumable chat arguments through the same Windows launcher as the Antigravity fake.
  writeFileSync(fake.environment.OEP_CLAUDE_CODE_PATH!, `@"${process.execPath}" "${chatFixture}" ${claude} %*\r\n`);
  const executor = new ExternalExecutor(root, fake.launcher);
  const adapter = await startAdapter(root, helperAdapterRuntime(root), () => {}, true, undefined, undefined, { executor });
  const stop = new AbortController();
  const settings = '/api/settings/external-helpers';
  const antigravity = 'antigravity_cli';
  const home = join(root, 'antigravity-profile', 'home', '.gemini');
  const eventLog = join(home, 'fixture-events.jsonl');
  const events = () => existsSync(eventLog) ? readFileSync(eventLog, 'utf8') : '';
  const json = async (response: Response, code = 200) => {
    const text = await response.text();
    assert.equal(response.status, code, text);
    return JSON.parse(text);
  };
  try {
    const api = await webAPI(adapter.pairURL());
    const configure = async (provider: Provider) => {
      const settingsRow = (await json(await api.get(settings))).find((entry: { provider: Provider }) => entry.provider === provider);
      await json(await api.post(settings, { provider, revision: settingsRow.revision, enabled: true }));
      const { revision } = await json(await api.get('/api/agents'));
      const { agent } = await json(await api.post('/api/agents', { revision, name: 'Synthetic ' + provider, modelSource: provider }), 201);
      const workspace = agent.workspaces.find(({ isDefault }: { isDefault: boolean }) => isDefault).id;
      const sessions = '/api/agents/' + agent.id + '/workspaces/' + workspace + '/sessions';
      const { id } = await json(await api.post(sessions, {}), 201);
      return sessions + '/' + id;
    };
    using ledger = new DatabaseSync(join(root, 'web.sqlite'), { readOnly: true });
    const record = ledger.prepare('SELECT record FROM runs WHERE id=?');
    const submit = async (route: string, text: string) => {
      const id = randomUUID();
      await json(await api.post(route + '/turns', { id, text, attachments: [], workbook: false }), 202);
      return id;
    };
    const verified = async (id: string) => {
      const run = await until(async () => {
        const row = record.get(id);
        const run = typeof row?.record === 'string' ? JSON.parse(row.record) as RunRecord : undefined;
        if (run && ['verified', 'failed', 'cancelled', 'indeterminate'].includes(run.state)) return run;
      }, 30_000);
      assert.equal(run.state, 'verified', JSON.stringify(run.external?.issue));
    };
    await json(await api.post(settings + '/recheck', { provider: claude }));
    const claudeSession = await configure(claude);
    const login = api.post(settings + '/auth', { provider: antigravity, action: 'cli', exchange: randomUUID() }, stop.signal);
    void login.catch(() => {});
    await until(async () => events().includes('"login"') || undefined, 30_000);
    const checks = fake.probes.filter(probe => probe.provider === claude).length;
    await json(await api.post(settings + '/recheck', { provider: claude }));
    await verified(await submit(claudeSession, 'Synthetic owner task during sign-in reply'));
    assert.ok(fake.probes.filter(probe => probe.provider === claude).length > checks);
    writeFileSync(join(home, 'release-sign-in'), 'Synthetic sign-in release');
    assert.equal((await json(await login)).login, 'signedIn');

    const agySession = await configure(antigravity);
    const held = await submit(agySession, 'Synthetic hold for reset');
    await until(async () => events().includes('"session/prompt"') || undefined, 30_000);
    const resetting = api.post(settings + '/auth', { provider: antigravity, action: 'logout' }, stop.signal);
    void resetting.catch(() => {});
    await until(async () => executor.status(antigravity).login === 'unknown' || undefined, 30_000);
    await verified(await submit(claudeSession, 'Synthetic owner task during reset reply'));
    assert.ok(existsSync(join(home, 'fixture-ready')));
    writeFileSync(join(home, 'release-turn'), 'Synthetic turn release');
    await verified(held);
    assert.equal((await json(await resetting)).login, 'signedOut');
    assert.equal(existsSync(home), false);
  } finally {
    stop.abort();
    await adapter.close();
  }
});

test('Codex direct input ignores classification, names secret attachments and rejects changes at release', () => assertDirectPolicy('codex_cli'));
test('Cursor direct input ignores classification, names secret attachments and rejects changes at release', () => assertDirectPolicy('cursor_agent'));
test('Gemini direct input ignores classification, names secret attachments and rejects changes at release', () => assertDirectPolicy('gemini_cli'));

for (const provider of ['codex_cli', 'claude_code'] as const) {
  test(`${provider} resumes its own chat session and streams while reconciling the project copy`, { timeout: 60_000 }, async () => {
    const helper = await helperChat(provider);
    try {
      const path = (name: string) => join(helper.project, name);
      writeFileSync(path('changed.txt'), 'Old original');
      writeFileSync(path('deleted.txt'), 'Deleted original');
      writeFileSync(path('unchanged.txt'), 'Unchanged original');
      const first = await helper.submit('Create draft');
      const initial = await first.complete;
      assert.equal(initial.state, 'verified', JSON.stringify(initial.external?.issue));
      assert.ok(initial.external?.helperSession?.id);
      assert.equal(existsSync(path('draft.txt')), false);

      writeFileSync(path('changed.txt'), 'New original');
      writeFileSync(path('added.txt'), 'Added original');
      rmSync(path('deleted.txt'));
      const next = await helper.submit('Review draft');
      await until(async () => {
        const state = await helper.chat.state(helper.session);
        if (state.runs.find(run => run.id === next.id)?.state === 'running' &&
            state.messages?.some(message => message.runId === next.id && message.text === 'Synthetic partial')) return true;
      }, 15_000);
      const result = await next.complete;
      assert.equal(result.state, 'verified', JSON.stringify(result.external?.issue));
      assert.deepEqual(result.external?.helperSession, initial.external?.helperSession);
      assert.equal(helper.chat.externalFile(helper.session, first.id, 0)?.data.toString(), 'Pending draft');
      assert.equal(helper.chat.externalFile(helper.session, next.id, 0)?.data.toString(), 'Updated draft');
      assert.deepEqual(helper.folders.detail(helper.agent, first.id).files, [{ path: 'draft.txt', before: null, after: 'Updated draft' }]);

      const state = await helper.chat.state(helper.session);
      assert.deepEqual(state.messages?.filter(message => message.runId === next.id).map(message => message.text),
        ['Review draft', 'Synthetic reply with a finding. [Source](https://example.test/source)']);
      const timings = state.runs.find(run => run.id === next.id)!.helperTiming!;
      assert.equal(timings.webSearchMs, 0);
      assert.ok(timings.cliMs! >= 900 && timings.spawnToOutputMs! < timings.cliMs!);
      for (const key of ['queueMs', 'projectMs', 'pendingMs', 'attachmentsMs', 'copyMs', 'preflightMs', 'collectMs', 'proposalMs'] as const) {
        assert.ok(Number.isSafeInteger(timings[key]) && timings[key] >= 0, key);
      }
      assert.ok(timings.totalMs >= timings.cliMs!);
      const audit = readFileSync(helper.audit, 'utf8');
      assert.equal(audit.includes('Review draft') || audit.includes('Synthetic reply'), false);
      const events = audit.trim().split('\n').map(line => JSON.parse(line));
      assert.deepEqual(events.at(-1), { event: 'external-turn-timing', runID: next.id, provider, timings });
      assert.equal(helper.gatewayCalls(), 0);

      const other = await helper.create();
      const different = await (await helper.submit('0', other)).complete;
      assert.equal(different.state, 'verified');
      assert.ok(different.external?.helperSession?.id);
      assert.notEqual(different.external.helperSession.id, initial.external.helperSession.id);

      // A helper whose plan is used up says so, and the turn shows that reason with the helper's own words instead of
      // only "could not complete this message" (1.0.44 field report).
      const exhausted = await helper.submit('Report quota', other);
      const failed = await exhausted.complete;
      assert.equal(failed.state, 'failed');
      assert.equal(failed.external?.issue?.code, 'external-cli-quota');
      assert.match(String(failed.external?.issue?.detail), /usage limit/);
      const shown = (await helper.chat.state(other)).runs.find(run => run.id === exhausted.id)!;
      assert.equal(shown.errorDetail?.code, 'external-cli-quota-detail');
      assert.match(String(shown.errorDetail?.params?.detail), /usage limit/);
      assert.match(String(shown.error), /用量額度已用完/);
    } finally { await helper.close(); }
  });
}

/** A Gateway turn as the chat service records it after OpenCode answered, and its OpenCode transcript (oldest first). */
function gatewayTurn(helper: Awaited<ReturnType<typeof helperChat>>, transcript: object[], question: string, answer: string) {
  const id = randomUUID();
  const submissionID = 'msg_' + randomUUID();
  helper.store.saveTurn(helper.session.id, { id, state: 'accepted', createdAt: Date.now(), workspace: 'synthetic',
    mode: 'web-chat', alias: 'gpt-5.4-mini', sessionID: helper.session.upstreamID, submissionID, retries: 0, errors: [] }, 'synthetic-' + id);
  helper.store.change(id, 'running');
  helper.store.change(id, 'verified', { finishedAt: Date.now() });
  transcript.push({ id: submissionID, type: 'user', text: question + turnMarker(id) + 'Synthetic appended context' },
    { id: 'msg_' + randomUUID(), type: 'assistant', content: [{ type: 'reasoning', text: 'Synthetic hidden reasoning' },
      { type: 'tool', name: 'oep_web_search', state: { status: 'completed', input: {}, content: [{ type: 'text', text: 'Synthetic tool output' }] } },
      { type: 'text', text: answer }] });
  return id;
}

test('a helper turn after a Gateway turn is handed the earlier exchange, sanitized, without the Gateway address or key', { timeout: 60_000 }, async () => {
  const gatewayUrl = 'https://gateway.example.invalid/v1';
  const gatewayKey = 'synthetic-gateway-key-' + randomUUID();
  const plantedSecret = 'sk-proj-' + 'Q7x'.repeat(10);
  // A synthetic private key block: no line of its body may reach the helper.
  const keyBody = ['MIIEvQIBADANBgkqhkiG9w0BAQEFAASCsyntheticE2E', 'c3ludGhldGljLWUyZS1rZXktYm9keS1saW5l'];
  // Built in parts so the repository's secret scan does not take the synthetic key lines for real ones.
  const keyBlock = [['-----BEGIN', 'PRIVATE KEY-----'].join(' '), ...keyBody, ['-----END', 'PRIVATE KEY-----'].join(' ')].join('\n');
  const transcript: object[] = [];
  const helper = await helperChat('codex_cli', { transcript: () => [...transcript].reverse(),
    // Stands in for the relay's redaction, which knows the Gateway URL and keys.
    redact: text => text.replaceAll(gatewayUrl, '[gateway]').replaceAll(gatewayKey, '[key]') });
  try {
    gatewayTurn(helper, transcript, 'Synthetic gateway question', `Synthetic gateway answer via ${gatewayUrl} with ${gatewayKey} and ${plantedSecret}\n${keyBlock}`);
    const turn = await helper.submit('Synthetic follow-up');
    const result = await turn.complete;
    assert.equal(result.state, 'verified', JSON.stringify(result.external?.issue));
    const { task, resume } = helper.prompts().at(-1)!;
    assert.equal(resume, undefined);
    assert.match(task, /\[Owner to LLM Gateway gpt-5\.4-mini\]\nSynthetic gateway question\n/);
    assert.match(task, /\[LLM Gateway gpt-5\.4-mini\]\nSynthetic gateway answer via \[gateway\] with \[key\] and 〔憑證已遮蔽〕/);
    assert.ok(task.endsWith("The owner's current message:\n\nSynthetic follow-up"), task);
    for (const hidden of ['Synthetic appended context', 'Synthetic hidden reasoning', 'Synthetic tool output', gatewayUrl, 'gateway.example.invalid',
      gatewayKey, plantedSecret, ...keyBody, 'PRIVATE KEY']) assert.equal(task.includes(hidden), false, hidden);
    assert.deepEqual(result.external?.handoff, { messages: 2, omitted: 0, resumed: false });
    assert.deepEqual(publicRun(result).helperHandoff, { messages: 2, omitted: 0, resumed: false });
  } finally { await helper.close(); }
});

test('Codex continues its own session after a Gateway turn and gets only that turn; without its session it gets the whole conversation', { timeout: 90_000 }, async () => {
  const transcript: object[] = [];
  const helper = await helperChat('codex_cli', { transcript: () => [...transcript].reverse() });
  try {
    const first = await (await helper.submit('Synthetic first')).complete;
    assert.equal(first.state, 'verified', JSON.stringify(first.external?.issue));
    const native = first.external!.helperSession!.id;
    assert.equal(helper.prompts().at(-1)!.task, 'Synthetic first');
    gatewayTurn(helper, transcript, 'Synthetic gateway middle', 'Synthetic gateway middle answer');

    const third = await (await helper.submit('Synthetic third')).complete;
    assert.equal(third.state, 'verified', JSON.stringify(third.external?.issue));
    const resumed = helper.prompts().at(-1)!;
    assert.equal(resumed.resume, native);
    assert.equal(third.external?.helperSession?.id, native);
    assert.match(resumed.task, /^\[OEP conversation handoff\]\n\nYou are continuing your own session/);
    assert.match(resumed.task, /\[Owner to LLM Gateway gpt-5\.4-mini\]\nSynthetic gateway middle\n\n\[LLM Gateway gpt-5\.4-mini\]\nSynthetic gateway middle answer/);
    assert.equal(resumed.task.includes('Synthetic first'), false);
    assert.ok(resumed.task.endsWith('\n\nSynthetic third'));
    assert.deepEqual(third.external?.handoff, { messages: 2, omitted: 0, resumed: true });

    // Right after its own turn there is nothing it missed: the message goes alone, as before.
    const again = await (await helper.submit('Synthetic again')).complete;
    assert.equal(again.state, 'verified');
    assert.deepEqual(helper.prompts().at(-1), { task: 'Synthetic again', resume: native });
    assert.equal(again.external?.handoff, undefined);

    // The helper's settings changed, so its native session cannot be continued: the whole conversation is handed over.
    const settings = helper.store.external.settings('codex_cli');
    helper.store.external.saveSettings({ ...settings, enabled: false });
    helper.store.external.saveSettings({ ...helper.store.external.settings('codex_cli'), enabled: true });
    const fourth = await (await helper.submit('Synthetic fourth')).complete;
    assert.equal(fourth.state, 'verified', JSON.stringify(fourth.external?.issue));
    const fresh = helper.prompts().at(-1)!;
    assert.equal(fresh.resume, undefined);
    let at = 0;
    for (const part of ['[Owner to Codex]\nSynthetic first', '[Codex]\nSynthetic reply', '[Owner to LLM Gateway gpt-5.4-mini]\nSynthetic gateway middle',
      '[Owner to Codex]\nSynthetic third', '[Owner to Codex]\nSynthetic again', "The owner's current message:\n\nSynthetic fourth"]) {
      const found = fresh.task.indexOf(part, at);
      assert.ok(found >= at, part);
      at = found + part.length;
    }
    assert.deepEqual(fourth.external?.handoff, { messages: 8, omitted: 0, resumed: false });
    // A helper-only conversation never reads the Gateway transcript; this one read it for the turns after a Gateway turn.
    assert.equal(helper.gatewayCalls(), 0);
  } finally { await helper.close(); }
});

test('a message merged into a running helper turn becomes the next input of the same helper session, and one turn at a time changes the project', { timeout: 90_000 }, async () => {
  const helper = await helperChat('codex_cli');
  try {
    // The synthetic CLI waits as many milliseconds as its task says.
    const first = await helper.submit('1500');
    await until(async () => (await helper.chat.state(helper.session)).runs.find(run => run.id === first.id)?.state === 'running' || undefined, 15_000);
    const merged = await helper.chat.submit(helper.session, { id: randomUUID(), text: 'ok', attachments: [], workbook: false });
    assert.equal(merged.state, 'routed');
    assert.ok('routed' in merged);
    assert.deepEqual([merged.routed.decision, merged.routed.reason, merged.routed.state], ['queue', 'helper-needs-follow-up', 'pending']);
    await assert.rejects(helper.chat.switchModel(helper.session, helper.session.alias, { provider: 'gateway', model: helper.session.alias }),
      (error: unknown) => error instanceof Error && 'detail' in error && (error.detail as { code: string }).code === 'model-change-queued');
    const initial = await first.complete;
    assert.equal(initial.state, 'verified', JSON.stringify(initial.external?.issue));
    // A helper CLI cannot take input mid-run: the merged message is queued as the next turn and resumes the same session.
    const record = await until(async () => {
      const routed = (await helper.chat.state(helper.session)).routed.find(item => item.id === merged.id);
      return routed?.state === 'follow-up' && routed.runState === 'verified' ? routed : undefined;
    }, 30_000);
    const state = await helper.chat.state(helper.session);
    const followUp = state.runs.find(run => run.id === record.runId)!;
    assert.equal(followUp.state, 'verified');
    assert.equal(state.messages?.find(message => message.runId === record.runId && message.role === 'user')?.text, 'ok');
    assert.equal(state.runs.length, 2);
    const store = (helper.chat as unknown as { store: WebStore }).store;
    assert.ok(initial.external?.helperSession?.id);
    assert.deepEqual(store.get(record.runId!).external?.helperSession, initial.external.helperSession, 'the same helper session continues');
    assert.equal(helper.gatewayCalls(), 0);

    // Two conversations of the same project assistant: the second turn waits for the project instead of editing alongside.
    const other = await helper.create();
    const writer = await helper.submit('1500');
    await until(async () => (await helper.chat.state(helper.session)).runs.find(run => run.id === writer.id)?.state === 'running' || undefined, 15_000);
    const waiting = await helper.submit('0', other);
    const queued = await until(async () => (await helper.chat.state(other)).runs.find(run => run.id === waiting.id), 15_000);
    await until(async () => ((await helper.chat.state(other)).runs.find(run => run.id === waiting.id) as { queued?: string } | undefined)
      ?.queued === 'project' || undefined, 15_000);
    assert.equal(queued.state, 'accepted');
    await assert.rejects(helper.chat.switchModel(other, other.alias, { provider: 'gateway', model: other.alias }),
      (error: unknown) => error instanceof Error && 'detail' in error && (error.detail as { code: string }).code === 'model-change-queued');
    const [done, second] = await Promise.all([writer.complete, waiting.complete]);
    assert.deepEqual([done.state, second.state], ['verified', 'verified']);
    assert.ok(second.finishedAt! >= done.finishedAt!, 'the waiting turn ran after the project writer');
  } finally { await helper.close(); }
});

test('a helper waiting for the terminal leaves the model seat available to another conversation', { timeout: 60_000 }, async () => {
  const helper = await helperChat('codex_cli');
  const id = randomUUID();
  const terminal = 'terminal:' + helper.agent + ':' + id;
  const { writers } = helper.folders;
  try {
    helper.modelSeat.setCapacity(1);
    const agent = 'independent-synthetic';
    helper.store.createAgent(helper.store.agentCreation(agent, { name: 'Independent synthetic assistant' }, () => {}));
    helper.store.updateAgent(agent, helper.store.agents().find(({ id }) => id === agent)!.revision,
      { modelSource: 'codex_cli' }, 'available');
    const independent = await helper.create(agent);
    const binding = helper.folders.get(helper.agent)!;
    await writers.acquire(binding.identity, terminal, AbortSignal.timeout(10_000));
    const waiting = await helper.submit('0');
    const row = await until(async () => (await helper.chat.state(helper.session)).runs.find(run =>
      run.id === waiting.id && run.queued === 'project'), 10_000);
    assert.equal(helper.modelSeat.taken, 0);
    assert.deepEqual(row.projectBlocker, { kind: 'terminal', project: helper.agent, id });
    const unrelated = await helper.submit('0', independent);
    assert.equal((await unrelated.complete).state, 'verified');
    assert.equal(helper.store.get(waiting.id).state, 'accepted');

    // A Gateway turn already in the seat must also be able to take the folder for a later tool call.
    const entered = Promise.withResolvers<void>();
    const useFolder = Promise.withResolvers<void>();
    const gateway = helper.modelSeat.run(async () => {
      entered.resolve();
      await useFolder.promise;
      await writers.run(binding.identity, 'gateway-tool', AbortSignal.timeout(10_000), () => {});
    });
    try {
      await entered.promise;
      writers.release(terminal);
      await until(async () => (await helper.chat.state(helper.session)).runs.some(run =>
        run.id === waiting.id && run.queued === 'pool') || undefined, 10_000);
    } finally { useFolder.resolve(); await gateway; }
    assert.equal((await waiting.complete).state, 'verified');
  } finally { writers.release(terminal); await helper.close(); }
});

test('under an owner cap of one, a helper turn runs in its place ahead of Gateway turns queued behind it', { timeout: 60_000 }, async () => {
  const helper = await helperChat('codex_cli');
  try {
    helper.modelSeat.setCapacity(1);
    const starts: Record<string, number> = {};
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const first = helper.modelSeat.run(async () => {
      starts['gateway-1'] = Date.now();
      entered.resolve();
      await release.promise;
    });
    await entered.promise;
    const waiting = await helper.submit('0');
    await until(async () => (await helper.chat.state(helper.session)).runs.some(run =>
      run.id === waiting.id && run.queued === 'pool') || undefined, 10_000);
    // Three Gateway turns arrive after the helper and wait behind it.
    const later = ['gateway-2', 'gateway-3', 'gateway-4'].map(name => helper.modelSeat.run(async () => {
      starts[name] = Date.now();
      await delay(100);
    }));
    assert.equal(helper.modelSeat.waiting, 4);
    release.resolve();
    const done = await waiting.complete;
    await Promise.all([first, ...later]);
    assert.equal(done.state, 'verified', 'the helper turn is not starved');
    assert.ok(done.finishedAt! <= starts['gateway-2'], 'the helper ran when its turn came, before the Gateway turns behind it');
    assert.ok(starts['gateway-2'] <= starts['gateway-3'] && starts['gateway-3'] <= starts['gateway-4']);
  } finally { await helper.close(); }
});

test('a helper outside a project folder records its process with the creation time the system reports', { timeout: 60_000 }, async () => {
  const helper = await helperChat('codex_cli');
  try {
    const agent = 'folderless-synthetic';
    helper.store.createAgent(helper.store.agentCreation(agent, { name: 'Folderless synthetic assistant' }, () => {}));
    helper.store.updateAgent(agent, helper.store.agents().find(({ id }) => id === agent)!.revision,
      { modelSource: 'codex_cli' }, 'available');
    const session = await helper.create(agent);
    const turn = await helper.submit('Verify process identity', session);
    const job = await until(async () => {
      const recorded = helper.store.get(turn.id).external?.helperJob;
      return recorded?.pid !== undefined && recorded.created !== undefined ? recorded : undefined;
    }, 20_000);
    assert.equal(job.id, undefined, 'no project folder, so no writer Job');
    // The record carries the creation time the system reports, not a clock reading of OEP's own.
    assert.equal(job.created, await processCreated(job.pid!));
    // It identifies the running helper, and does not match another process that received its PID, however close in time.
    assert.equal(await recordedProcess({ pid: job.pid!, created: job.created }), 'running');
    assert.equal(await recordedProcess({ pid: job.pid!, created: job.created + '0' }), 'gone');
    writeFileSync(join(helper.ownerProfile, 'process-identity-checked'), '');
    assert.equal((await turn.complete).state, 'verified');
  } finally { await helper.close(); }
});

test('the adapter answers health requests during external project work', { timeout: 120_000 }, async (t) => {
  const root = dataDirectory();
  const project = canonicalWorkspaceDirectory(guardedFixtureDirectory('oep-responsive-project-'));
  writeFileSync(join(project, 'example.txt'), 'Synthetic project input');
  const runtime = helperAdapterRuntime(root, 'synthetic-project');
  let adapter: Awaited<ReturnType<typeof startAdapter>> | undefined;
  // The helper reads the bound folder in place and leaves its edits in its own folder: a file at the same relative path,
  // and deletions listed in oep-deletions.txt.
  const helper = memoryHelper(root, undefined, undefined, (work, prompt, folder) => {
    assert.equal(folder, project);
    assert.equal(readFileSync(join(folder!, 'example.txt'), 'utf8'), 'Synthetic project input');
    const result = join(work, 'synthetic-result.txt');
    // 1.0.54 acceptance: a helper that scaffolds a plugin writes its files into folders the project does not have yet.
    if (prompt.endsWith('Synthetic plugin scaffold')) {
      mkdirSync(join(work, 'plugins', 'live-hello', 'src'), { recursive: true });
      writeFileSync(join(work, 'plugins', 'live-hello', 'src', 'main.py'), 'print("synthetic")\n');
      writeFileSync(join(work, 'plugins', 'live-hello', 'oep-plugin.json'), '{"id":"synthetic.hello"}\n');
      return 'Synthetic plugin scaffold created';
    }
    if (prompt.endsWith('Synthetic blocked scaffold')) {
      mkdirSync(join(work, 'blocked', 'inner'), { recursive: true });
      writeFileSync(join(work, 'blocked', 'inner', 'a.txt'), 'Synthetic helper file\n');
      // Meanwhile another program puts a file where the helper's new folder goes: a real conflict.
      writeFileSync(join(folder!, 'blocked'), 'Synthetic owner file\n');
      return 'Synthetic reply before the conflict';
    }
    // The second message carries the first exchange before it: this synthetic helper has no native session to resume.
    if (prompt.endsWith("The owner's current message:\n\nSynthetic whole project review")) {
      assert.match(prompt, /^\[OEP conversation handoff\][\s\S]*\]\nSynthetic project review\n/);
      assert.equal(readFileSync(result, 'utf8'), 'Synthetic first edit\n');
      // The earlier turn's deletion is still pending, so the helper sees it listed.
      assert.equal(readFileSync(join(work, 'oep-deletions.txt'), 'utf8'), 'removed.txt\n');
      writeFileSync(result, 'Synthetic second edit\n');
    } else {
      writeFileSync(result, 'Synthetic first edit\n');
      writeFileSync(join(work, 'oep-deletions.txt'), 'removed.txt\n');
    }
  });
  try {
    adapter = await startAdapter(root, runtime, () => {}, true, undefined, undefined, {
      executor: helper.executor,
      intakeFixture: () => ({ installation: 'detected', login: 'signedIn', version: '1.2.3' }),
    });
    const api = await webAPI(adapter.pairURL());
    const json = async (response: Response, status = 200) => {
      assert.equal(response.status, status);
      return response.json();
    };
    const settingsRoute = '/api/settings/external-helpers';
    const settings = await json(await api.get(settingsRoute));
    const { provider, revision } = settings[0];
    // OEP sets no run deadline or turn count for a helper (owner decision 2026-12-01), so the settings show none.
    for (const setting of settings) {
      assert.deepEqual([setting.timeoutSeconds, setting.maxTurns, setting.limitFields], [undefined, undefined, undefined]);
    }
    // One request enables the helper: no warning acknowledgement or per-run confirmation (DECISIONS 2026-11-30, 1.0.23 gates).
    const update = { provider, revision, enabled: true };
    // An older page still sends a run deadline; it is accepted and ignored.
    const saved = await json(await api.post(settingsRoute, { ...update, timeoutSeconds: 1200 }));
    assert.equal(saved[0].enabled, true);
    assert.equal(saved[0].timeoutSeconds, undefined);
    const { revision: choices } = await json(await api.get('/api/agents'));
    const { agent } = await json(await api.post('/api/agents', { revision: choices, name: 'Synthetic responsive Project',
      modelSource: provider, projectFolder: { path: project, confirm: true } }), 201);
    // A read grant left by the removed helper account no longer blocks the helper, which runs as the owner.
    using grants = new DatabaseSync(join(root, 'web.sqlite'));
    const grant = grants.prepare('SELECT helper_sid, helper_access FROM assistant_project_grants').get()!;
    grants.prepare("UPDATE assistant_project_grants SET helper_sid='S-1-5-21-1234-5678-9012-3456', helper_access='read'").run();
    const legacyRead = await json(await api.post(settingsRoute + '/recheck', { provider }));
    assert.equal(legacyRead.installation, 'detected');
    assert.equal('projectAccessReview' in legacyRead, false);
    // The synthetic row does not match the folder's real access list, so put the recorded grant back.
    grants.prepare('UPDATE assistant_project_grants SET helper_sid=?, helper_access=?').run(grant.helper_sid, grant.helper_access);
    const workspace = agent.workspaces.find(({ isDefault }: { isDefault: boolean }) => isDefault).id;
    const sessions = '/api/agents/' + agent.id + '/workspaces/' + workspace + '/sessions';
    const { id } = await json(await api.post(sessions, {}), 201);
    const route = sessions + '/' + id;
    writeFileSync(join(project, 'removed.txt'), 'Synthetic original\n');
    mkdirSync(join(project, 'src'));
    writeFileSync(join(project, 'src', 'extra.txt'), 'Synthetic nested input');
    const input = { id: randomUUID(), text: 'Synthetic project review', attachments: [], workbook: false, projectFiles: ['example.txt', 'removed.txt'] };
    const probe = () => new Promise<number>((resolve, reject) => {
      get(api.origin, { agent: false, signal: AbortSignal.timeout(15_000) }, response => {
        response.resume();
        response.once('error', reject);
        response.once('end', () => resolve(response.statusCode!));
      }).once('error', reject);
    });
    assert.equal(await probe(), 200);
    using ledger = new DatabaseSync(join(root, 'web.sqlite'), { readOnly: true });
    const read = ledger.prepare('SELECT record FROM runs WHERE id=?');

    let finished = false;
    const started = performance.now();
    const turn = (async () => {
      // Project files go to the helper with the owner's message, without a confirmation round trip.
      await json(await api.post(route + '/turns', input), 202);
      return await until(async () => {
        const record = read.get(input.id)?.record;
        const run = typeof record === 'string' && JSON.parse(record);
        if (run && ['verified', 'failed', 'cancelled', 'indeterminate'].includes(run.state)) return run;
      }, 40_000);
    })().finally(() => { finished = true; });
    const probes = async () => {
      const timings: number[] = [];
      while (!finished) {
        const due = performance.now() + 25;
        await delay(25);
        const status = await probe();
        timings.push(performance.now() - due);
        assert.equal(status, 200);
      }
      return timings;
    };
    const [run, timings] = await Promise.all([turn, probes()]);
    assert.equal(run.state, 'verified', JSON.stringify(run.external?.issue));
    const slowest = Math.max(...timings);
    t.diagnostic(`${timings.length} health probes, slowest ${slowest.toFixed(1)} ms during a ${(performance.now() - started).toFixed(0)} ms turn`);
    assert.ok(timings.length > 1, 'health requests must overlap the turn');
    assert.ok(slowest < 500, `health request took ${slowest.toFixed(1)} ms`);
    assert.equal((await json(await api.get('/api/agents/' + agent.id + '/project-changes/' + input.id))).state, 'pending');
    // Nothing of the project is copied; the helper gets every file name and the files the owner pointed at.
    assert.deepEqual(helper.seen[0].filter(path => !path.startsWith('oep-inputs/')), []);
    assert.ok(helper.indexed[0].includes('example.txt') && helper.indexed[0].includes('src/extra.txt'), JSON.stringify(helper.indexed[0]));
    assert.match(helper.launched[0], /The owner pointed at these project files: example\.txt, removed\.txt/);
    assert.equal(existsSync(join(project, 'synthetic-result.txt')), false, 'review mode leaves the real folder alone');

    // Without listed files the index still covers the project folder, minus tool folders and secret files, and the
    // helper's edits still come back as a project change.
    mkdirSync(join(project, 'node_modules'));
    writeFileSync(join(project, 'node_modules', 'dep.js'), 'module.exports = 1');
    writeFileSync(join(project, '.env'), 'TOKEN=synthetic');
    const whole = { id: randomUUID(), text: 'Synthetic whole project review', attachments: [], workbook: false };
    await json(await api.post(route + '/turns', whole), 202);
    const wholeRun = await until(async () => {
      const record = read.get(whole.id)?.record;
      const run = typeof record === 'string' && JSON.parse(record);
      if (run && ['verified', 'failed', 'cancelled', 'indeterminate'].includes(run.state)) return run;
    }, 40_000);
    assert.equal(wholeRun.state, 'verified', JSON.stringify(wholeRun.external?.issue));
    const files = helper.indexed.at(-1)!;
    assert.ok(files.includes('example.txt') && files.includes('src/extra.txt'), JSON.stringify(files));
    assert.equal(files.some(path => path.includes('node_modules') || path.endsWith('.env')), false, JSON.stringify(files));
    assert.deepEqual(helper.seen.at(-1), ['oep-deletions.txt', 'oep-inputs/project-files.txt', 'synthetic-result.txt']);
    const changeRoute = '/api/agents/' + agent.id + '/project-changes/' + input.id;
    const change = await json(await api.get(changeRoute));
    assert.equal(change.state, 'pending');
    assert.deepEqual(change.files, [
      { path: 'synthetic-result.txt', before: null, after: 'Synthetic second edit\n' },
      { path: 'removed.txt', before: 'Synthetic original\n', after: null },
    ]);
    assert.equal(existsSync(join(project, 'synthetic-result.txt')), false);
    assert.equal(existsSync(join(project, 'removed.txt')), true);
    assert.deepEqual((await json(await api.get(route + '/state'))).projectChanges,
      [{ id: input.id, runId: whole.id, count: 2, writable: true }]);
    await json(await api.post(changeRoute, { action: 'apply', expectedRunId: input.id }), 409);
    await json(await api.post(changeRoute, { action: 'apply', expectedRunId: whole.id }));
    assert.equal(readFileSync(join(project, 'synthetic-result.txt'), 'utf8'), 'Synthetic second edit\n');
    assert.equal(existsSync(join(project, 'removed.txt')), false);
    assert.deepEqual((await json(await api.get(route + '/state'))).projectChanges, []);

    const helperTurn = async (text: string) => {
      const next = { id: randomUUID(), text, attachments: [], workbook: false };
      await json(await api.post(route + '/turns', next), 202);
      return await until(async () => {
        const record = read.get(next.id)?.record;
        const run = typeof record === 'string' && JSON.parse(record);
        if (run && ['verified', 'failed', 'cancelled', 'indeterminate'].includes(run.state)) return run;
      }, 40_000);
    };
    // New files in folders that do not exist yet become one project change, and applying it creates the folders.
    const scaffold = await helperTurn('Synthetic plugin scaffold');
    assert.equal(scaffold.state, 'verified', JSON.stringify(scaffold.external?.issue));
    const scaffoldRoute = '/api/agents/' + agent.id + '/project-changes/' + scaffold.id;
    assert.deepEqual((await json(await api.get(scaffoldRoute))).files.map(({ path }: { path: string }) => path).sort(),
      ['plugins/live-hello/oep-plugin.json', 'plugins/live-hello/src/main.py']);
    await json(await api.post(scaffoldRoute, { action: 'apply', expectedRunId: scaffold.id }));
    assert.equal(readFileSync(join(project, 'plugins', 'live-hello', 'src', 'main.py'), 'utf8'), 'print("synthetic")\n');

    // A real conflict still fails the turn, and the helper's reply stays in the conversation with the error.
    const blocked = await helperTurn('Synthetic blocked scaffold');
    assert.equal(blocked.state, 'failed');
    assert.equal(blocked.external?.issue?.code, 'project-folder-conflict');
    assert.equal(existsSync(join(project, 'blocked', 'inner')), false);
    const shown = await json(await api.get(route + '/state'));
    assert.ok(shown.messages.some((item: { id: string; text: string }) => item.id === blocked.id + '-external-reply' &&
      item.text === 'Synthetic reply before the conflict'), JSON.stringify(shown.messages.map(({ id }: { id: string }) => id)));
    assert.equal(shown.runs.find((run: { id: string }) => run.id === blocked.id).errorDetail?.code, 'project-folder-conflict');
    // The page shows that reply with the error right under it, not only the banner (1.0.54 acceptance).
    const page = await chromium(join(root, 'c'));
    try {
      await page.command('Page.navigate', { url: adapter.pairURL() });
      await page.ready("document.querySelector('#stop')?.disabled === false && location.hash === ''", 30_000);
      await page.evaluate('localStorage.setItem("oep.activeSession", ' + JSON.stringify(id) + ')');
      await page.command('Page.reload');
      const reply = `#messages article.message[data-id="${blocked.id}-external-reply"]`;
      await page.ready(`document.querySelector('${reply}')?.textContent.includes('Synthetic reply before the conflict') &&
        Boolean(document.querySelector('${reply} .message-error[data-run-error="project-folder-conflict"]'))`, 30_000);
      assert.equal(await page.evaluate<string>(`document.querySelector('${reply} .message-error').textContent`),
        shown.runs.find((run: { id: string }) => run.id === blocked.id).error);
    } finally { await page.close(); }
  } finally {
    await adapter?.close();
    rmSync(project, { recursive: true, force: true });
  }
});

// Field report: a project with a small first folder, a large second folder and a third folder. The helper got a 400-file copy chosen
// depth-first in name order, answered "alpha, beta" and nobody was told 3_gamma was missing (owner decision 2026-12-07).
test('external helpers read the whole bound project in place, ask before reading outside it, and refuse confidential projects', { timeout: 180_000 }, async () => {
  const root = dataDirectory();
  const project = canonicalWorkspaceDirectory(guardedFixtureDirectory('oep-large-project-'));
  const direct = canonicalWorkspaceDirectory(guardedFixtureDirectory('oep-direct-project-'));
  const secret = canonicalWorkspaceDirectory(guardedFixtureDirectory('oep-confidential-project-'));
  const outside = canonicalWorkspaceDirectory(guardedFixtureDirectory('oep-outside-drawings-'));
  const put = (folder: string, name: string, content = 'Synthetic data\n') => {
    mkdirSync(join(folder, name, '..'), { recursive: true });
    writeFileSync(join(folder, name), content);
  };
  for (let index = 0; index < 5; index++) put(project, `1_alpha/alpha-${index}.txt`);
  for (let index = 0; index < 450; index++) put(project, `2_beta/batch-${index % 9}/log-${index}.csv`);
  put(project, '3_gamma/report.txt', 'Synthetic gamma report\n');
  put(project, '3_gamma/sub/result.txt');
  put(project, '3_gamma/readme.md');
  // Direct writing needs the root of a local Git project.
  execFileSync('git', ['init', '--quiet', direct], { stdio: 'pipe' });
  put(direct, 'notes.txt', 'Synthetic direct original\n');
  put(secret, 'plan.txt', 'Synthetic confidential plan\n');
  put(outside, 'drawing.txt', 'Synthetic drawing\n');
  const helper = memoryHelper(root, undefined, undefined, (work, prompt, folder) => {
    if (prompt.endsWith('Synthetic list the vendor folders')) {
      // The helper looks the data up itself in the real folder: every top-level folder is there.
      const folders = readdirSync(folder!, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name);
      assert.equal(readFileSync(join(folder!, '3_gamma', 'report.txt'), 'utf8'), 'Synthetic gamma report\n');
      put(work, '3_gamma/report.txt', 'Synthetic gamma report, reviewed\n');
      return 'Folders: ' + folders.join(', ');
    }
    if (prompt.endsWith('Synthetic direct edit')) {
      assert.equal(readFileSync(join(folder!, 'notes.txt'), 'utf8'), 'Synthetic direct original\n');
      put(work, 'notes.txt', 'Synthetic direct edit\n');
      return;
    }
    if (/Synthetic need drawings( again| once more)?$/.test(prompt)) return `I need the drawings.\nOEP-REQUEST-PATH: ${outside}`;
    if (prompt.endsWith('Synthetic continue with drawings')) {
      assert.equal(readFileSync(join(outside, 'drawing.txt'), 'utf8'), 'Synthetic drawing\n');
      return 'Read the drawing.';
    }
    if (prompt.endsWith('Synthetic odd edits')) {
      // A file where the project has a folder, a folder in the delete list and a file too large to review.
      put(work, '3_gamma/sub', 'Synthetic file over a folder\n');
      put(work, 'oep-deletions.txt', '2_beta\nbig.bin\n');
      return 'Tried the odd edits.';
    }
    return 'Synthetic external reply';
  });
  const adapter = await startAdapter(root, helperAdapterRuntime(root, 'synthetic-large'), () => {}, true, undefined, undefined, {
    executor: helper.executor, intakeFixture: () => ({ installation: 'detected', login: 'signedIn', version: '1.2.3' }),
  });
  try {
    const api = await webAPI(adapter.pairURL());
    const json = async (response: Response, status = 200) => {
      assert.equal(response.status, status, await response.clone().text());
      return response.json();
    };
    const settingsRoute = '/api/settings/external-helpers';
    const [{ provider, revision }] = await json(await api.get(settingsRoute));
    await json(await api.post(settingsRoute, { provider, revision, enabled: true }));
    const assistant = async (name: string, path: string, extra: object = {}) => {
      const { revision: choices } = await json(await api.get('/api/agents'));
      const { agent } = await json(await api.post('/api/agents', { revision: choices, name, modelSource: provider,
        projectFolder: { path, confirm: true, ...extra } }), 201);
      const workspace = agent.workspaces.find(({ isDefault }: { isDefault: boolean }) => isDefault).id;
      const sessions = '/api/agents/' + agent.id + '/workspaces/' + workspace + '/sessions';
      const { id } = await json(await api.post(sessions, {}), 201);
      return { agent, route: sessions + '/' + id };
    };
    const send = async (route: string, text: string, extra: object = {}, status = 202) =>
      json(await api.post(route + '/turns', { id: randomUUID(), text, attachments: [], workbook: false, ...extra }), status);
    const settle = (route: string, id: string) => until(async () => {
      const run = (await json(await api.get(route + '/state'))).runs.find((entry: { id: string }) => entry.id === id);
      if (run && ['verified', 'failed', 'cancelled', 'indeterminate'].includes(run.state)) return run;
    }, 60_000);
    const replyOf = async (route: string, id: string) =>
      (await json(await api.get(route + '/state'))).messages.filter((message: { runId: string }) => message.runId === id).at(-1)?.text;

    // Review mode: the helper sees 3_gamma, and its edit waits for the owner without touching the real folder.
    const large = await assistant('Synthetic large Project', project);
    const listed = await settle(large.route, (await send(large.route, 'Synthetic list the vendor folders')).id);
    assert.equal(listed.state, 'verified', JSON.stringify(listed));
    assert.equal(await replyOf(large.route, listed.id), 'Folders: 1_alpha, 2_beta, 3_gamma');
    assert.equal(listed.externalNotice, undefined, 'the index listed every file');
    assert.equal(helper.indexed[0].length, 5 + 450 + 3);
    assert.ok(helper.indexed[0].includes('3_gamma/sub/result.txt'));
    assert.match(helper.launched[0], /Top level: 1_alpha\/ \(5 files\), 2_beta\/ \(450 files\), 3_gamma\/ \(3 files\)/);
    assert.equal(helper.accesses[0]?.project, project);
    const change = await json(await api.get('/api/agents/' + large.agent.id + '/project-changes/' + listed.id));
    assert.equal(change.state, 'pending');
    assert.deepEqual(change.files.map(({ path, before, after }: Record<string, string>) => [path, before, after]),
      [['3_gamma/report.txt', 'Synthetic gamma report\n', 'Synthetic gamma report, reviewed\n']]);
    assert.equal(readFileSync(join(project, '3_gamma', 'report.txt'), 'utf8'), 'Synthetic gamma report\n');

    // Direct mode applies the verified edit under the project's writer lock.
    const directProject = await assistant('Synthetic direct Project', direct, { mode: 'direct', classification: 'unclassified' });
    const applied = await settle(directProject.route, (await send(directProject.route, 'Synthetic direct edit')).id);
    assert.equal(applied.state, 'verified', JSON.stringify(applied));
    assert.equal((await json(await api.get('/api/agents/' + directProject.agent.id + '/project-changes/' + applied.id))).state, 'applied');
    assert.equal(readFileSync(join(direct, 'notes.txt'), 'utf8'), 'Synthetic direct edit\n');

    // Edits OEP cannot stage are named in the turn instead of failing it; the pending edit and the real folder stay as they were.
    writeFileSync(join(project, 'big.bin'), Buffer.alloc(21 * 1024 * 1024));
    const odd = await settle(large.route, (await send(large.route, 'Synthetic odd edits')).id);
    rmSync(join(project, 'big.bin'));
    assert.equal(odd.state, 'verified', JSON.stringify(odd));
    assert.deepEqual(odd.externalSkipped, [
      { path: '3_gamma/sub', reason: 'folder' }, { path: '2_beta', reason: 'folder' }, { path: 'big.bin', reason: 'large' },
    ]);
    assert.equal((await json(await api.get('/api/agents/' + large.agent.id + '/project-changes/' + listed.id))).state, 'pending');
    assert.ok(existsSync(join(project, '3_gamma', 'sub', 'result.txt')) && existsSync(join(project, '2_beta')));

    // A path outside the project becomes one consent card. Deny keeps it unreadable; Allow holds for the conversation.
    const denied = await settle(large.route, (await send(large.route, 'Synthetic need drawings')).id);
    assert.equal(denied.state, 'verified');
    assert.deepEqual(denied.externalPathRequest, { path: outside });
    assert.equal(await replyOf(large.route, denied.id), 'I need the drawings.');
    assert.equal((await json(await api.post(large.route + '/path-requests/' + denied.id, { decision: 'deny' }))).externalPathRequest.decision, 'denied');
    await send(large.route, 'Synthetic continue with drawings', { grantPath: outside }, 409);
    assert.equal(helper.accesses.some(access => access?.grants.includes(outside)), false);

    const asked = await settle(large.route, (await send(large.route, 'Synthetic need drawings again')).id);
    assert.deepEqual(asked.externalPathRequest, { path: outside });
    // Two answers at once: one Allow starts the turn, the other is told the card is already answered.
    const answers = await Promise.all([0, 1].map(() => api.post(large.route + '/turns',
      { id: randomUUID(), text: 'Synthetic continue with drawings', attachments: [], workbook: false, grantPath: outside })));
    assert.deepEqual(answers.map(({ status }) => status).sort(), [202, 409], JSON.stringify(await Promise.all(answers.map(answer => answer.clone().text()))));
    const started = await answers.find(({ status }) => status === 202)!.json();
    await answers.find(({ status }) => status === 409)!.text();
    const allowed = await settle(large.route, started.id);
    assert.equal(allowed.state, 'verified', JSON.stringify(allowed));
    assert.deepEqual(helper.accesses.at(-1)?.grants, [outside]);
    assert.match(helper.launched.at(-1)!, /The owner allowed reading these paths outside the project in this conversation: /);
    const shown = (await json(await api.get(large.route + '/state'))).runs.find((run: { id: string }) => run.id === asked.id);
    assert.equal(shown.externalPathRequest.decision, 'allowed');
    // The card is answered once, and a later turn keeps the grant.
    await send(large.route, 'Synthetic continue with drawings', { grantPath: outside }, 409);
    await settle(large.route, (await send(large.route, 'Synthetic follow-up')).id);
    assert.deepEqual(helper.accesses.at(-1)?.grants, [outside]);
    // Asking again for a path it can already read shows no card: the turn ends with a note (live test 2026-12-07).
    const again = await settle(large.route, (await send(large.route, 'Synthetic need drawings once more')).id);
    assert.equal(again.state, 'verified');
    assert.equal(again.externalPathRequest, undefined);
    assert.equal(again.externalReadablePath, outside);
    assert.equal(await replyOf(large.route, again.id), 'I need the drawings.');

    // A project marked 機密專案 is never handed to an external helper; the owner is told to use the Gateway.
    const runs = helper.launched.length;
    const confidential = await assistant('Synthetic confidential Project', secret, { classification: 'confidential' });
    const refused = await send(confidential.route, 'Synthetic confidential question', {}, 409);
    assert.equal(refused.errorDetail.code, 'external-project-confidential');
    assert.match(refused.error, /LLM Gateway/);
    assert.equal(helper.launched.length, runs);
    // The same project still takes a Gateway turn.
    const { agent: current } = await json(await api.get('/api/agents/' + confidential.agent.id));
    await json(await api.post('/api/agents/' + confidential.agent.id, { action: 'edit', revision: current.revision, modelSource: 'gateway' }));
    const gateway = await send(confidential.route, 'Synthetic confidential question for the Gateway');
    assert.equal(gateway.external, undefined);
    assert.equal(helper.launched.length, runs);
  } finally {
    await adapter.close();
    for (const folder of [project, direct, secret, outside]) rmSync(folder, { recursive: true, force: true });
  }
});

// Cursor has no per-path write rule OEP can set, so a project turn runs it in ask mode with its local sandbox, or not at
// all: when the installed Cursor has no read-only mode, and on Windows, where Cursor 2026.11 has no sandbox and exits at
// start when it is asked for (reviews 2026-12-07). A Cursor turn without a project runs as before everywhere.
const cursorCases = [
  { name: 'reads a bound project in ask mode with its sandbox on macOS and Linux', platform: 'linux', readOnly: true, bound: true },
  { name: 'is refused a bound project when it has no read-only mode', platform: 'linux', readOnly: false, bound: true },
  { name: 'is refused a bound project on Windows before it starts', platform: 'win32', readOnly: true, bound: true },
  { name: 'still answers without a project on Windows', platform: 'win32', readOnly: true, bound: false },
] as const;
for (const { name, platform, readOnly, bound } of cursorCases) test(`Cursor ${name}`, async () => {
  const root = dataDirectory();
  const project = canonicalWorkspaceDirectory(guardedFixtureDirectory('oep-cursor-project-'));
  writeFileSync(join(project, 'notes.txt'), 'Synthetic notes\n');
  const helper = memoryHelper(root, undefined, undefined, () => 'Synthetic Cursor reply', undefined, { cursorReadOnly: readOnly, platform });
  const adapter = await startAdapter(root, helperAdapterRuntime(root, 'synthetic-cursor'), () => {}, true, undefined, undefined, {
    executor: helper.executor, intakeFixture: () => ({ installation: 'detected', login: 'signedIn', version: '1.2.3' }),
  });
  try {
    const api = await webAPI(adapter.pairURL());
    const json = async (response: Response, status = 200) => {
      assert.equal(response.status, status, await response.clone().text());
      return response.json();
    };
    const settingsRoute = '/api/settings/external-helpers';
    const { revision } = (await json(await api.get(settingsRoute))).find(({ provider }: { provider: string }) => provider === 'cursor_agent');
    await json(await api.post(settingsRoute, { provider: 'cursor_agent', revision, enabled: true }));
    const { revision: choices } = await json(await api.get('/api/agents'));
    const { agent } = await json(await api.post('/api/agents', { revision: choices, name: 'Synthetic Cursor Project', modelSource: 'cursor_agent',
      ...(bound && { projectFolder: { path: project, confirm: true } }) }), 201);
    const workspace = agent.workspaces.find(({ isDefault }: { isDefault: boolean }) => isDefault).id;
    const sessions = '/api/agents/' + agent.id + '/workspaces/' + workspace + '/sessions';
    const route = sessions + '/' + (await json(await api.post(sessions, {}), 201)).id;
    const { id } = await json(await api.post(route + '/turns', { id: randomUUID(), text: 'Synthetic read the notes', attachments: [], workbook: false }), 202);
    const run = await until(async () => {
      const found = (await json(await api.get(route + '/state'))).runs.find((entry: { id: string }) => entry.id === id);
      if (found && ['verified', 'failed', 'cancelled', 'indeterminate'].includes(found.state)) return found;
    }, 60_000);
    const args = helper.runArgs.at(-1) ?? [];
    if (!bound) {
      assert.equal(run.state, 'verified', JSON.stringify(run));
      assert.deepEqual([args.includes('--mode'), args[args.indexOf('--sandbox') + 1]], [false, 'disabled'], args.join(' '));
    } else if (platform === 'win32') {
      assert.equal(run.state, 'failed', JSON.stringify(run));
      assert.equal(run.errorDetail?.code, 'external-cursor-project-windows', JSON.stringify(run));
      assert.match(run.error, /LLM Gateway/);
      assert.equal(helper.launched.length, 0);
      // The simulated Cursor fails the way the real one does if it is ever started with its sandbox on Windows.
      const cli = await helper.launcher.connect('cursor_agent', AbortSignal.timeout(5_000));
      assert.ok(cli && 'run' in cli);
      const receipt = await cli.run(['--print', '--output-format', 'json', '--mode', 'ask', '--sandbox', 'enabled'],
        { work: { root: project }, prompt: 'Synthetic', access: undefined } as never, AbortSignal.timeout(5_000), async () => {});
      assert.equal(receipt.exit, 1);
      assert.match(String(receipt.stderr), /Sandbox mode is enabled but not available/);
    } else if (readOnly) {
      assert.equal(run.state, 'verified', JSON.stringify(run));
      assert.equal(args[args.indexOf('--mode') + 1], 'ask', args.join(' '));
      // Cursor enforces ask mode on its server, so its local sandbox stays on as well (review M-a).
      assert.equal(args[args.indexOf('--sandbox') + 1], 'enabled', args.join(' '));
      assert.equal(args.filter(arg => arg === '--sandbox').length, 1, args.join(' '));
    } else {
      assert.equal(run.state, 'failed', JSON.stringify(run));
      assert.equal(run.errorDetail?.code, 'external-cursor-read-only-unavailable', JSON.stringify(run));
      assert.match(run.error, /LLM Gateway/);
      assert.equal(helper.launched.length, 0);
    }
  } finally {
    await adapter.close();
    rmSync(project, { recursive: true, force: true });
  }
});

// Live test 2026-12-07: Claude Code's `--restricted` keeps its file tools inside its working directories, so a read rule alone
// left the bound project unreadable. The simulated Claude refuses a project or allowed path outside the work folder and its
// `--add-dir` folders.
test('Claude Code reads the bound project and an allowed file through its working directories', async () => {
  const root = dataDirectory();
  const project = canonicalWorkspaceDirectory(guardedFixtureDirectory('oep-claude-project-'));
  const outside = canonicalWorkspaceDirectory(guardedFixtureDirectory('oep-claude-drawings-'));
  writeFileSync(join(project, 'notes.txt'), 'Synthetic notes\n');
  writeFileSync(join(outside, 'drawing.txt'), 'Synthetic drawing\n');
  writeFileSync(join(outside, 'sibling.txt'), 'Synthetic sibling\n');
  const drawing = join(outside, 'drawing.txt');
  const helper = memoryHelper(root, undefined, undefined, (_work, prompt, folder) => {
    if (prompt.endsWith('Synthetic need the drawing')) return `I need the drawing.\nOEP-REQUEST-PATH: ${drawing}`;
    if (prompt.endsWith('Synthetic continue with the drawing')) return 'Read ' + readFileSync(drawing, 'utf8').trim();
    return 'Read ' + readFileSync(join(folder!, 'notes.txt'), 'utf8').trim();
  });
  const adapter = await startAdapter(root, helperAdapterRuntime(root, 'synthetic-claude'), () => {}, true, undefined, undefined, {
    executor: helper.executor, intakeFixture: () => ({ installation: 'detected', login: 'signedIn', version: '1.2.3' }),
  });
  try {
    const api = await webAPI(adapter.pairURL());
    const json = async (response: Response, status = 200) => {
      assert.equal(response.status, status, await response.clone().text());
      return response.json();
    };
    const settingsRoute = '/api/settings/external-helpers';
    const { revision } = (await json(await api.get(settingsRoute))).find(({ provider }: { provider: string }) => provider === 'claude_code');
    await json(await api.post(settingsRoute, { provider: 'claude_code', revision, enabled: true }));
    const { revision: choices } = await json(await api.get('/api/agents'));
    const { agent } = await json(await api.post('/api/agents', { revision: choices, name: 'Synthetic Claude Project', modelSource: 'claude_code',
      projectFolder: { path: project, confirm: true } }), 201);
    const workspace = agent.workspaces.find(({ isDefault }: { isDefault: boolean }) => isDefault).id;
    const sessions = '/api/agents/' + agent.id + '/workspaces/' + workspace + '/sessions';
    const route = sessions + '/' + (await json(await api.post(sessions, {}), 201)).id;
    const turn = async (text: string, extra: object = {}) => {
      const { id } = await json(await api.post(route + '/turns', { id: randomUUID(), text, attachments: [], workbook: false, ...extra }), 202);
      return until(async () => {
        const found = (await json(await api.get(route + '/state'))).runs.find((entry: { id: string }) => entry.id === id);
        if (found && ['verified', 'failed', 'cancelled', 'indeterminate'].includes(found.state)) return found;
      }, 60_000);
    };
    const read = await turn('Synthetic read the notes');
    assert.equal(read.state, 'verified', JSON.stringify(read));
    let args = helper.runArgs.at(-1)!;
    assert.deepEqual(args.slice(args.indexOf('--restricted') + 1, args.indexOf('--permission-mode')), ['--add-dir', project]);
    assert.ok(args.includes('--safe-mode'));

    const asked = await turn('Synthetic need the drawing');
    assert.deepEqual(asked.externalPathRequest, { path: drawing });
    const allowed = await turn('Synthetic continue with the drawing', { grantPath: drawing });
    assert.equal(allowed.state, 'verified', JSON.stringify(allowed));
    args = helper.runArgs.at(-1)!;
    // The allowed file brings its folder; the other entry of that folder is denied by name, and nothing there is editable.
    assert.deepEqual(args.slice(args.indexOf('--restricted') + 1, args.indexOf('--permission-mode')), ['--add-dir', project, '--add-dir', outside]);
    const denied = args.slice(args.indexOf('--disallowedTools') + 1);
    assert.ok(denied.includes(`Read(${claudePathRule(join(outside, 'sibling.txt'))})`), denied.join(' '));
    assert.ok(denied.includes(`Edit(${claudePathRule(outside)}/**)`), denied.join(' '));
    assert.equal(denied.some(rule => rule.startsWith('Read(') && rule.includes('drawing.txt')), false, denied.join(' '));
    // The simulated Claude refuses a path outside its working directories, as the real one does.
    const cli = await helper.launcher.connect('claude_code', AbortSignal.timeout(5_000));
    assert.ok(cli && 'run' in cli);
    const refused = await cli.run(['--print', '--restricted'], { work: { root: join(root, 'synthetic-work') }, prompt: 'Synthetic',
      access: { project, grants: [] } } as never, AbortSignal.timeout(5_000), async () => {});
    assert.equal(refused.exit, 1);
    assert.match(String(refused.stderr), /outside the working directories/);
  } finally {
    await adapter.close();
    rmSync(project, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test('external helpers stage only selected pinned references and ignore classification changes', async (t) => {
  const root = canonicalWorkspaceDirectory(mkdtempSync(join(process.env.OEP_DATA_DIR!, 'reference-helper-')));
  const files = canonicalWorkspaceDirectory(guardedFixtureDirectory('oep-external-references-'));
  const directory = join(files, 'selected');
  mkdirSync(directory);
  const sample = join(directory, 'sample.txt');
  writeFileSync(sample, 'Synthetic selected content');
  writeFileSync(join(directory, '.env'), 'Synthetic disallowed control file');
  writeFileSync(join(files, 'unselected.txt'), 'Synthetic non-selected sibling');
  const store = new WebStore(join(root, 'web.sqlite'));
  t.after(() => {
    store.close();
    rmSync(files, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  });
  const provider = 'codex_cli';
  store.external.ensureTarget(provider);
  store.external.saveSettings({ ...store.external.settings(provider), enabled: true });
  store.updateAgent('main', store.agents().find(({ id }) => id === 'main')!.revision, { modelSource: provider }, 'available');
  const session = { project: 'default' as const, id: randomUUID(), upstreamID: 'synthetic', createdAt: Date.now(),
    agent: 'inspector' as const, alias: 'synthetic' };
  store.createSession(session);
  const references = new LocalReferences(store.references!, root);
  const [folder, file] = await references.attach(session.id, [directory, sample], () => true);
  const input = { id: randomUUID(), text: 'Synthetic question', attachments: [folder.id], workbook: false };
  const snapshot = () => externalTurnSnapshot(store, store, session, provider, input, undefined,
    new AttachmentService(store), root, AbortSignal.timeout(30_000), references);
  const approved = await snapshot();
  assert.deepEqual(approved.manifest.inputs.map(({ displayName }) => displayName), ['selected/sample.txt']);
  assert.equal(approved.manifest.inputs[0].sha256, sha256('Synthetic selected content'));
  const helper = memoryHelper(root);
  const result = await helper.executor.execute(approved, input.id, { timeoutMs: 900_000 }, new AbortController().signal,
    () => {}, () => {}, () => {}, () => {});
  const staged = join(result.copyDirectory, 'work', 'oep-inputs');
  assert.deepEqual(readdirSync(staged), [approved.manifest.inputs[0].name]);
  assert.equal(readFileSync(join(staged, approved.manifest.inputs[0].name), 'utf8'), 'Synthetic selected content');
  assert.ok(!helper.launched[0].includes(files));

  // Marking a selected file confidential before the release no longer stops the helper (DECISIONS 2026-11-30).
  input.id = randomUUID();
  const beforeRelease = await snapshot();
  const labelled = memoryHelper(root, () => references.classify(session.id, file, 'confidential'));
  await labelled.executor.execute(beforeRelease, input.id, { timeoutMs: 900_000 }, new AbortController().signal, () => {},
    async () => { await snapshot(); }, () => {}, () => {});
  assert.equal(labelled.launched.length, 1);
  input.attachments = [file.id];
  assert.equal((await snapshot()).manifest.inputs.length, 1);
});

test('external CLIs run directly as the owner in the work folder and settle the delegation lease', { timeout: 720_000 }, async (t) => {
  const folder = canonicalWorkspaceDirectory(mkdtempSync(join(process.env.OEP_DATA_DIR!, 'helper-suite-')));
  const root = join(folder, 'web');
  const project = join(folder, 'project');
  const workspace = join(root, 'session');
  mkdirSync(join(workspace, 'attachments'), { recursive: true });
  mkdirSync(join(project, 'folder'), { recursive: true });
  const store = new WebStore(join(root, 'web.sqlite'));
  const dispatcher = new Dispatcher(store.workItems);
  const attachmentService = new AttachmentService(store);
  const sources = new ExternalSources(store, { attachments: attachmentService, workspace: () => workspace }, root);
  const original = 'Synthetic original\n';
  const path = join(project, 'folder', 'Example.txt');
  writeFileSync(path, original);
  const session = { project: 'default' as const, id: randomUUID(), upstreamID: 'synthetic-parent', createdAt: Date.now(),
    agent: 'inspector' as const, alias: 'synthetic' };
  try {
    let storedKey: string | undefined;
    const fake = directCliFixture(folder, {
      readCredentials: () => ({ GEMINI_API_KEY: storedKey }),
      writeCredential: (_name, value) => { storedKey = value ?? undefined; },
    });
    const geminiOptionsProbes = () => fake.probes.filter(({ provider, args }) =>
      provider === 'gemini_cli' && args.length === 1 && args[0] === '--help').length;
    const executor = new ExternalExecutor(root, fake.launcher);
    const delegations = new DelegationService(store, root, dispatcher);
    const external = new ExternalDelegations(store, dispatcher, sources, () => {}, { executor },
      (id, directory, digest) => delegations.exportExternalChanges(id, directory, digest));
    delegations.registerExternal(external);
    store.createSession(session);
    store.external.classifyWorkspace('legacy-default', 'public');
    store.addProjectFolder('default', project);
    const file = sources.register(session, { kind: 'workspace', folder: sha256(project), path: 'folder/Example.txt' });
    const mark = (id: string) => sources.classify(session, id, sources.inspect(session, id).sha256, 'public');
    mark(file);
    const ref = Buffer.from('Synthetic read-only reference');
    const attachment = await attachmentService.upload(session.id, workspace, 'reference.txt', 'text/plain', ref.length, async () => ref);
    const reference = store.external.attachmentSource(session.id, attachment.id)!;
    mark(reference);
    store.delegations.saveBudgets({ ...store.delegations.budgets(), modelRequestsPerDelegation: 2 });
    const intake = (provider: Provider, task: string, inputs = [file, reference]) => {
      const taskId = sources.register(session, { kind: 'owner_text', text: 'Synthetic owner task ' + task });
      mark(taskId);
      const snapshot = sources.create(session, randomUUID(), provider, taskId, inputs);
      const receipt = external.admit(session, snapshot.parentRunId, {
        specialistId: helpers[provider].id, publicInputId: snapshot.id, requestKey: randomUUID(),
      });
      const id = receipt.delegationId;
      // The request itself queues the job; there is no per-run confirmation (DECISIONS 2026-11-30, 1.0.23 gates).
      assert.equal(receipt.status, 'queued');
      const { workId } = store.delegations.get(id)!;
      const { runId } = store.workItems.get(workId)!;
      const copy = join(root, 'agents', helpers[provider].id, 'external', runId!);
      return { id, workId, copy, snapshot };
    };
    const settle = async ({ id, workId }: ReturnType<typeof intake>) => {
      await dispatcher.wait(workId);
      return store.delegations.inspect(id)!;
    };
    const readDescendants = async (copy: string) => {
      const marker = join(copy, 'work', 'child-ready.txt');
      try {
        const pids = JSON.parse(readFileSync(marker, 'utf8')) as number[];
        if (pids.length === 2 && pids.every((pid) => Number.isSafeInteger(pid) && pid > 0)) return pids;
      } catch { /* Wait for the fake child to complete the marker. */ }
    };

    // There is no isolation to verify: the CLI found on its configured path, its version and its sign-in decide readiness.
    await t.test('installation, version and login determine readiness without any isolation setup', async () => {
      fake.mode('missing');
      assert.deepEqual(await external.refresh('codex_cli'), { installation: 'missing', login: 'unknown' });
      assert.throws(() => external.requiresReady('codex_cli'), { code: 'external-cli-unsupported' });
      fake.mode('no-version');
      assert.deepEqual(await external.refresh('codex_cli'), { installation: 'unsupported', login: 'unknown' });
      fake.mode('signed-out');
      const status = await external.refresh('claude_code');
      assert.deepEqual(status, { installation: 'detected', version: '2.1.248', login: 'signedOut' });
      assert.equal('isolation' in status || 'issue' in status || 'pinnedVersion' in status, false);
      assert.throws(() => external.requiresReady('claude_code'), { code: 'external-cli-login-unavailable' });
      assert.equal((await external.refresh('cursor_agent')).login, 'signedOut');
      assert.throws(() => external.requiresReady('cursor_agent'), { code: 'external-cli-login-unavailable' });
      assert.deepEqual(await external.refresh('gemini_cli'),
        { installation: 'detected', version: '0.72.0', login: 'signedOut', geminiKeyStorage: true });
      assert.throws(() => external.requiresReady('gemini_cli'), { code: 'external-cli-login-unavailable' });
      fake.mode('normal');
      assert.equal((await external.refresh('gemini_cli')).account, 'synthetic@example.test');
      for (const provider of ['codex_cli', 'claude_code', 'cursor_agent', 'gemini_cli'] as const) {
        assert.equal((await external.refresh(provider)).login, 'signedIn');
        store.external.ensureTarget(provider);
        store.external.classifyWorkspace(helpers[provider].id, 'public');
        // Claude Code enables without a terms checkbox (DECISIONS 2026-11-30, 1.0.23 gates).
        // A turn count saved by an older version is no longer passed to Claude Code.
        store.external.saveSettings({ ...store.external.settings(provider), enabled: true,
          ...(provider === 'claude_code' && { maxTurns: 64 }) });
      }
    });

    // 1.0.44 field report: Codex and Cursor failed on every turn while their status said "signed in". A signed-in CLI is
    // asked whether it accepts a run's arguments, without a model call, so that is known before the first turn.
    await t.test('a signed-in CLI that does not accept a run’s arguments is flagged before the first turn, and still offered', async () => {
      for (const provider of ['codex_cli', 'claude_code', 'cursor_agent', 'gemini_cli'] as const) {
        assert.equal((await external.refresh(provider)).arguments, undefined, provider);
      }
      // A CLI that checks its arguments first (Codex) rejects one it does not know.
      fake.mode('rejects-arguments');
      const rejected = await external.refresh('codex_cli');
      assert.match(String(rejected.arguments), /unexpected argument '--ask-for-approval' found/);
      assert.equal(rejected.login, 'signedIn');
      assert.equal(helperDoctorReason(rejected), 'arguments-rejected');
      assert.equal(helperDoctorState(rejected), 'degraded');
      // It is a note, not a gate: the helper stays ready, and the run says what the CLI answers.
      assert.equal(helperReady(rejected), true);
      external.requiresReady('codex_cli');
      // A CLI that prints its help whatever it was given (Cursor, Claude Code, Gemini) must list every option OEP passes.
      fake.mode('unlisted-option');
      assert.equal((await external.refresh('cursor_agent')).arguments, 'Not listed by --help: --output-format');
      assert.equal((await external.refresh('gemini_cli')).arguments, 'Not listed by --help: --output-format');
      // A settings value this Codex does not know is found by loading the run's settings with its status command.
      fake.mode('rejects-settings');
      assert.match(String((await external.refresh('codex_cli')).arguments), /Error loading configuration: unknown variant .mxc./);
      fake.mode('normal');
      for (const provider of ['codex_cli', 'cursor_agent', 'gemini_cli'] as const) {
        const status = await external.refresh(provider);
        assert.equal(status.arguments, undefined);
        assert.equal(helperDoctorState(status), 'ok');
      }
    });

    await t.test('hash changed after the request is rejected before any CLI job is released', async () => {
      const job = intake('codex_cli', 'probe boundaries');
      writeFileSync(path, 'Synthetic changed after the request');
      await dispatcher.start();
      const detail = await settle(job);
      assert.equal(detail.receipt.status, 'failed');
      assert.equal(detail.result && detail.result.reasonCode, 'external-changed');
      assert.equal(fake.launches(), 0);
      assert.equal(store.delegations.get(job.id)!.usedRequests, 0);
      assert.equal(existsSync(job.copy), false);
      writeFileSync(path, original);
      mark(file);
    });

    await t.test('all CLIs run directly as the owner in the work folder, then record verified changes', async () => {
      for (const provider of ['codex_cli', 'claude_code', 'cursor_agent', 'gemini_cli'] as const) {
        const job = intake(provider, 'probe boundaries grandchildren');
        const info = await settle(job);
        const receipt = fake.receipts.at(-1);
        assert.equal(info.receipt.status, 'succeeded', JSON.stringify({ result: info.result, receipt }));
        assert.equal(info.result && info.result.summary, 'The sample source describes a public test page. [Source](https://example.test/source)');
        // The CLI ran under the test's own Windows account, in the run's work folder with the project files, and saw the
        // owner's own settings, as in a terminal.
        const run = fake.runs().at(-1)!;
        assert.deepEqual([run.provider, run.user, run.ownerSetting], [provider, userInfo().username, 'visible as in a terminal']);
        assert.equal(run.cwd.toLowerCase(), join(job.copy, 'work').toLowerCase());
        assert.equal(basename(run.cwd), 'work');
        // Processes the CLI left behind are ended when it finishes.
        const descendants = JSON.parse(readFileSync(join(job.copy, 'work', 'child-ready.txt'), 'utf8')) as number[];
        assert.equal(descendants.length, 2);
        await until(async () => descendants.every(processGone) || undefined, 10_000);
        assert.equal(info.events.find(({ reasonCode }) => reasonCode === 'external-job-stopped')?.metrics?.orphans, 0);
        const row = store.delegations.get(job.id)!;
        // An external helper delegation reserves no execution time: the helper has no OEP deadline.
        assert.equal(row.reservedMs, 0);
        assert.equal(row.usedRequests, row.reservedRequests);
        assert.equal(row.usedTools, row.reservedTools);
        const manifest = readFileSync(join(job.copy, 'changed-files.json'));
        assert.equal(info.result && info.result.changes?.manifestSha256, sha256(manifest));
        assert.equal(info.result && info.result.changes?.count, 3);
        assert.deepEqual(JSON.parse(manifest.toString()).find(({ path: name }: { path: string }) => name === 'folder/Example.txt'),
          { path: 'folder/Example.txt', before: sha256(original), after: sha256('Synthetic verified modification\r\n') });
        if (provider === 'cursor_agent' || provider === 'gemini_cli') {
          const download = info.result && info.result.files?.find(({ name }) => name === 'added.txt');
          assert.ok(download);
          assert.equal(delegations.exportFile(job.id, download.fileId)?.data.toString(), 'Synthetic added file');
        }
        assert.equal(readFileSync(path, 'utf8'), original);
        assert.equal(existsSync(join(job.copy, 'scratch')), false);
      }
    });

    await t.test('the detected older Codex uses its legacy native search flag', async () => {
      fake.mode('legacy-codex');
      try {
        const info = await settle(intake('codex_cli', 'research a public source'));
        assert.equal(info.receipt.status, 'succeeded', JSON.stringify({ result: info.result, receipt: fake.receipts.at(-1) }));
        assert.equal(info.result && info.result.summary, 'The sample source describes a public test page. [Source](https://example.test/source)');
      } finally {
        fake.mode('normal');
      }
    });

    await t.test('the first Gemini chat turn uses the detected policy flags', async () => {
      const probesBefore = geminiOptionsProbes();
      const chat = new ExternalExecutor(root, fake.launcher);
      const task = sources.register(session, { kind: 'owner_text', text: 'Synthetic owner task probe boundaries' });
      mark(task);
      const snapshot = sources.create(session, randomUUID(), 'gemini_cli', task, [file, reference]);
      const result = await chat.executeTurn(snapshot, AbortSignal.timeout(30_000), () => {}, async () => {},
        { timing: new ExternalTiming(), publish: () => {} });
      assert.equal(result.reply, 'The sample source describes a public test page. [Source](https://example.test/source)');
      assert.equal(geminiOptionsProbes() - probesBefore, 1);
      assert.deepEqual(readdirSync(join(root, 'gemini-runs')), []);
    });

    await t.test('Gemini reports a failed options probe and falls back to legacy flags', async () => {
      const runs = join(root, 'gemini-runs');
      mkdirSync(runs, { recursive: true });
      const probesBefore = geminiOptionsProbes();
      fake.mode('gemini-help-failed');
      try {
        // The same CLI path and version previously advertised policy flags.
        const status = await external.refresh('gemini_cli');
        assert.equal(status.issue, 'options-probe-failed');
        assert.equal(status.arguments, undefined);
        assert.equal(helperReady(status), true);
        assert.equal(helperDoctorState(status), 'degraded');
        const receiptsBefore = fake.receipts.length;
        const info = await settle(intake('gemini_cli', 'research a public source'));
        assert.equal(info.receipt.status, 'succeeded',
          JSON.stringify({ result: info.result, receipts: fake.receipts.slice(receiptsBefore) }));
        assert.equal(external.status('gemini_cli').issue, 'options-probe-failed');
        assert.equal(geminiOptionsProbes() - probesBefore, 1);
        assert.deepEqual(readdirSync(runs), []);

        const failed = await settle(intake('gemini_cli', 'nonzero'));
        assert.equal(failed.receipt.status, 'failed');
        assert.equal(geminiOptionsProbes() - probesBefore, 1);
        fake.mode('normal');
        const recovered = await settle(intake('gemini_cli', 'research a public source'));
        assert.equal(recovered.receipt.status, 'succeeded', JSON.stringify(recovered.result));
        assert.equal(geminiOptionsProbes() - probesBefore, 2);
        assert.deepEqual(readdirSync(runs), []);
      } finally {
        fake.mode('normal');
        await external.refresh('gemini_cli');
      }
    });

    await t.test('Gemini policy creation failure fails the delegation before releasing the CLI', async () => {
      const runs = join(root, 'gemini-runs');
      rmdirSync(runs);
      writeFileSync(runs, 'Synthetic filesystem conflict');
      const launches = fake.launches();
      try {
        const job = intake('gemini_cli', 'research a public source');
        const info = await settle(job);
        assert.equal(info.receipt.status, 'failed');
        assert.equal(info.result && info.result.reasonCode, 'external-cli-start-failed');
        assert.match(info.result && info.result.reasonDetail || '', /create or validate the Gemini tool deny policy/);
        assert.equal(fake.launches(), launches);
        assert.equal(existsSync(job.copy), false);
      } finally {
        rmSync(runs);
        mkdirSync(runs);
      }
    });

    await t.test('Gemini keeps native search for legacy or proxy-configured runs', async () => {
      const envFile = join(fake.environment.USERPROFILE!, '.gemini', '.env');
      try {
        for (const mode of ['legacy-gemini', 'gemini-policy-only', 'gemini-proxy', 'gemini-env-file']) {
          fake.mode(mode);
          if (mode === 'gemini-proxy') fake.environment.HTTPS_PROXY = 'http://proxy.example.test:8080';
          else delete fake.environment.HTTPS_PROXY;
          if (mode === 'gemini-env-file') writeFileSync(envFile, 'HTTPS_PROXY=http://proxy.example.test:8080\n');
          const info = await settle(intake('gemini_cli', 'research a public source'));
          assert.equal(info.receipt.status, 'succeeded', JSON.stringify({ result: info.result, receipt: fake.receipts.at(-1) }));
          assert.deepEqual(readdirSync(join(root, 'gemini-runs')), [], 'the run policy was removed after Gemini exited');
        }
      } finally {
        delete fake.environment.HTTPS_PROXY;
        fake.mode('normal');
      }
    });

    await t.test('a synthetic subagent can edit only the staged copy and its output is verified', async () => {
      const job = intake('claude_code', 'subagent edits');
      const detail = await settle(job);
      assert.equal(detail.receipt.status, 'succeeded');
      const manifestSha256 = detail.result && detail.result.changes?.manifestSha256;
      assert.ok(manifestSha256);
      const changes = JSON.parse(readFileSync(join(job.copy, 'changed-files.json'), 'utf8')) as { path: string }[];
      const index = changes.findIndex(({ path }) => path === 'subagent.txt');
      assert.equal(verifiedExternalOutput(job.copy, manifestSha256, index)?.data.toString(), 'Synthetic subagent change');
      assert.equal(readFileSync(path, 'utf8'), original);
      assert.equal(fake.receipts.at(-1)?.orphans, 0);
      writeFileSync(join(job.copy, 'work', 'subagent.txt'), 'changed after verification');
      assert.throws(() => verifiedExternalOutput(job.copy, manifestSha256, index), { code: 'external-changed' });
    });

    await t.test('floods, malformed output and nonzero exit publish no changes', async () => {
      for (const [task, reason] of [['output flood', 'external-cli-output-limit'], ['bad output', 'external-cli-invalid-output'],
        ['nonzero', 'external-cli-failed']]) {
        const job = intake('codex_cli', task);
        const result = (await settle(job)).result;
        assert.equal(result && result.reasonCode, reason);
        assert.equal(existsSync(job.copy), false);
        assert.equal(fake.receipts.at(-1)?.orphans, 0);
      }
    });

    // 1.0.44 field report: a Cursor failure only said that the helper could not complete the message.
    await t.test('a helper that reports why it failed passes the reason and its own sanitized words on', async () => {
      const cases = [['codex_cli', 'quota', 'external-cli-quota', /usage limit/], ['claude_code', 'sign-in', 'external-cli-sign-in', /Authentication required/],
        ['cursor_agent', 'rate limit', 'external-cli-rate-limited', /rate limit reached/], ['cursor_agent', 'quota', 'external-cli-quota', /usage limit/],
        ['gemini_cli', 'model error', 'external-cli-model-error', /does not exist/],
        ['codex_cli', 'workspace routing', 'external-cli-codex-sign-in', /^Error: workspace routing discovery failed · exit code 1$/]] as const;
      for (const [helper, kind, reason, words] of cases) {
        const job = intake(helper, 'reports ' + kind);
        const { result } = await settle(job);
        assert.equal(result && result.status, 'failed');
        assert.equal(result && result.reasonCode, reason, helper + ' ' + kind);
        const detail = String(result && result.reasonDetail);
        assert.match(detail, words);
        // Nothing the fixture marked as private is shown: token, query string, local path, opaque request ID.
        assert.doesNotMatch(detail, /synthetic-session-value|syntheticbearervalue123|synthetic-owner|0123456789abcdef0123456789abcdef|cli.js/);
        assert.ok(store.delegations.inspect(job.id)?.events.some(({ reasonCode }) => reasonCode === reason));
        assert.equal(existsSync(job.copy), false);
        assert.equal(fake.receipts.at(-1)?.orphans, 0);
      }
    });

    await t.test('Gemini Code Assist retirement links to Antigravity and AI Studio in both locales', async () => {
      const retired = intake('gemini_cli', 'reports code assist retirement');
      const { result } = await settle(retired);
      assert.equal(result && result.reasonCode, 'external-cli-gemini-google-discontinued');
      assert.equal(external.status('gemini_cli').geminiGoogleSignInDiscontinued, true);
      assert.equal((await external.refresh('gemini_cli')).geminiGoogleSignInDiscontinued, true);

      const uiRoot = dataDirectory();
      const uiExecutor = new ExternalExecutor(uiRoot, directCliFixture(uiRoot).launcher);
      await assert.rejects(uiExecutor.executeTurn(retired.snapshot, AbortSignal.timeout(30_000), () => {}, async () => {},
        { timing: new ExternalTiming(), publish: () => {} }), { code: 'external-cli-gemini-google-discontinued' });
      const adapter = await startAdapter(uiRoot, helperAdapterRuntime(uiRoot), () => {}, true, undefined, undefined, { executor: uiExecutor });
      let page: Awaited<ReturnType<typeof chromium>> | undefined;
      try {
        page = await chromium(join(uiRoot, 'c'));
        await page.command('Page.navigate', { url: adapter.pairURL() });
        await page.ready("document.querySelector('#stop')?.disabled === false && location.hash === ''", 30_000);
        await page.evaluate("document.querySelector('#open-settings').click()");
        await page.evaluate("document.querySelector('#settings-nav [data-section=model]').click()");
        const card = "document.querySelector('#provider-gemini_cli')";
        const details = "document.querySelector('#provider-gemini_cli-detail')";
        const migration = `${details}?.querySelector('a[href="https://antigravity.google/docs/cli/gcli-migration/"]')`;
        await page.ready(migration);
        for (const [locale, label] of [['en', 'Migrate to Antigravity'], ['zh-TW', '移轉至 Antigravity']] as const) {
          await selectLocale(page, locale);
          await page.ready(`${migration}?.textContent === ${JSON.stringify(label)}`);
          if (!await page.evaluate(`${details}.checkVisibility()`)) await page.evaluate(`${card}.click()`);
          assert.equal(await page.evaluate(`${migration}.checkVisibility() && ${migration}.target === '_blank'`), true);
          assert.equal(await page.evaluate(`${details}.querySelector('a[href="https://aistudio.google.com/apikey"]').checkVisibility()`), true);
        }
      } finally {
        await page?.close();
        await adapter.close();
      }
    });

    await t.test('helper changes use the main stream and exclude alternate stream content', async () => {
      const job = intake('codex_cli', 'alternate stream');
      const { receipt, result } = await settle(job);
      assert.equal(receipt.status, 'succeeded');
      const manifest = JSON.parse(readFileSync(join(job.copy, 'changed-files.json'), 'utf8')) as { path: string }[];
      const index = manifest.findIndex(({ path }) => path === 'added.txt');
      assert.ok(index >= 0);
      assert.ok(manifest.every(({ path }) => !path.includes(':')));
      assert.ok(result && result.changes);
      assert.equal(verifiedExternalOutput(job.copy, result.changes.manifestSha256, index)?.data.toString(), 'Synthetic added file');
    });

    await t.test('owner cancel kills live synthetic subagents and grandchildren; a stalled helper has no deadline', async () => {
      const cancelled = intake('claude_code', 'grandchildren hang');
      const descendants = await until(() => readDescendants(cancelled.copy), 20_000);
      assert.equal(descendants.length, 2);
      assert.equal(descendants.some(processGone), false);
      await delegations.cancel(cancelled.id);
      const result = (await settle(cancelled)).result;
      assert.equal(result && result.status, 'cancelled');
      // Cancelling ends the CLI and every process it started, through the cleanup Job.
      await until(async () => descendants.every(processGone) || undefined, 10_000);
      assert.equal(fake.receipts.at(-1)?.orphans, 0);
      assert.equal(existsSync(cancelled.copy), false);
      // A 15 s run deadline saved by an older version no longer applies: the stalled helper keeps running past it.
      const settings = store.external.settings('codex_cli');
      const shortened = store.external.saveSettings({ ...settings, timeoutSeconds: 15 });
      const stalled = intake('codex_cli', 'grandchildren hang');
      assert.equal(store.delegations.get(stalled.id)!.reservedMs, 0);
      const stalledDescendants = await until(() => readDescendants(stalled.copy), 20_000);
      await new Promise(resolve => setTimeout(resolve, 17_000));
      assert.equal(store.delegations.get(stalled.id)!.status, 'running');
      assert.equal(stalledDescendants.some(processGone), false);
      await delegations.cancel(stalled.id);
      const stopped = (await settle(stalled)).result;
      assert.equal(stopped && stopped.status, 'cancelled');
      await until(async () => stalledDescendants.every(processGone) || undefined, 10_000);
      assert.equal(fake.receipts.at(-1)?.orphans, 0);
      assert.equal(existsSync(stalled.copy), false);
      store.external.saveSettings({ ...shortened, timeoutSeconds: settings.timeoutSeconds });
    });

    for (const helper of ['cursor_agent', 'gemini_cli'] as const) await t.test(`${helpers[helper].name} failures and cancellation discard changes and stop the Job`, async () => {
      for (const [task, reason] of [['nonzero', 'external-cli-failed'], ['bad output', 'external-cli-invalid-output'],
        ['output flood', 'external-cli-output-limit']]) {
        const job = intake(helper, task);
        const result = (await settle(job)).result;
        assert.equal(result && result.reasonCode, reason);
        assert.equal(fake.receipts.at(-1)?.orphans, 0);
        assert.equal(existsSync(job.copy), false);
      }
      const cancelled = intake(helper, 'grandchildren hang');
      const descendants = await until(() => readDescendants(cancelled.copy), 20_000);
      await delegations.cancel(cancelled.id);
      const cancelledResult = (await settle(cancelled)).result;
      assert.equal(cancelledResult && cancelledResult.status, 'cancelled');
      await until(async () => descendants.every(processGone) || undefined, 10_000);
      assert.equal(fake.receipts.at(-1)?.orphans, 0);
      assert.equal(existsSync(cancelled.copy), false);
      // No run deadline is reserved; a stalled helper ends when the owner cancels it.
      const stalled = intake(helper, 'hang');
      assert.equal(store.delegations.get(stalled.id)!.reservedMs, 0);
      await until(async () => store.delegations.get(stalled.id)!.status === 'running' || undefined, 20_000);
      await delegations.cancel(stalled.id);
      const stalledResult = (await settle(stalled)).result;
      assert.equal(stalledResult && stalledResult.status, 'cancelled');
      assert.equal(fake.receipts.at(-1)?.orphans, 0);
      assert.equal(existsSync(stalled.copy), false);
    });

    await t.test('an unreadable version is unsupported', async () => {
      const count = fake.launches();
      fake.mode('no-version');
      assert.equal((await external.refresh('codex_cli')).installation, 'unsupported');
      assert.equal(fake.launches(), count);
      fake.mode('normal');
      assert.equal((await external.refresh('codex_cli')).login, 'signedIn');
    });

    await t.test('a stored Gemini key stays out of durable delegation results and HTTP', async () => {
      const provider = 'gemini_cli';
      const key = 'synthetic-stored-delegation"\\credential';
      fake.expectGeminiKey(key);
      await executor.authenticate(provider, { action: 'key', key }, AbortSignal.timeout(30_000));
      const success = await settle(intake(provider, 'reply'));
      assert.equal(success.result && success.result.status, 'succeeded', JSON.stringify(success.result));
      assert.equal(success.result && success.result.reply, 'Synthetic credential echo: [redacted]');
      const failure = await settle(intake(provider, 'reports key error'));
      assert.equal(failure.result && failure.result.reasonCode, 'external-cli-sign-in');
      assert.match(failure.result && failure.result.helperOutput?.stderr || '', /credential echo: \[redacted\]/);
      for (const { receipt: { delegationId } } of [success, failure]) {
        const record = store.delegations.get(delegationId)?.result;
        assert.ok(record);
        assertGeminiKeyAbsent(record, key, 'durable delegation result');
      }
      const adapter = await startAdapter(root, helperAdapterRuntime(root), () => {}, true, undefined, undefined, { executor });
      try {
        const api = await webAPI(adapter.pairURL());
        for (const { receipt: { delegationId } } of [success, failure]) {
          const response = await api.get('/api/delegations/' + delegationId);
          assert.equal(response.status, 200);
          const output = await response.text();
          assertGeminiKeyAbsent(output, key, 'delegation HTTP response');
          assert.match(output, /credential echo: \[redacted\]/);
        }
      } finally { await adapter.close(); }
    });
  } finally {
    await dispatcher.close();
    store.close();
    rmSync(folder, { recursive: true, force: true });
  }
});
