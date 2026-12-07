import assert from 'node:assert/strict';
import { randomUUID, X509Certificate } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import { until } from '../../scripts/phase0/probe-http.ts';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { GitRunner } from '../../apps/adapter/src/knowledge-git/git.ts';
import { ModelSeat } from '../../apps/adapter/src/opencode/model-seat.ts';
import { verifyPackage } from '../../apps/adapter/src/plugins/package.ts';
import { startKnowledgeRuntime } from '../../apps/launcher/src/knowledge.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { gitSnapshot } from '../fixtures/knowledge/git.ts';
import { hostedKnowledge, member, memoryCredentials } from '../fixtures/knowledge/openlab.ts';
import { operator } from '../fixtures/knowledge/kb-server.ts';
import { decodeConnectCode, encodeConnectCode } from '../../packages/contracts/src/kb-connect-code.ts';
import { chromium } from './chromium.ts';
import { selectLocale } from './gui-locales.ts';
import { dataDirectory } from './test-data.ts';
import { webAPI } from './web-api.ts';

const entry = '[data-plugin-page="oep.kb-sources.build"]';
const authorPicker = '#kb-build-source';
const vaultPrefix = 'kb-src-';
type Browser = Awaited<ReturnType<typeof chromium>>;

async function click(browser: Browser, selector: string) {
  const target = 'document.querySelector(' + JSON.stringify(selector) + ')';
  await browser.ready(`${target}?.checkVisibility() && !${target}.disabled`);
  await browser.evaluate(target + '.click()');
}

async function press(browser: Browser, selector: string, timeout?: number) {
  const target = 'document.querySelector(' + JSON.stringify(selector) + ')';
  await browser.ready(`${target}?.checkVisibility() && !${target}.disabled`, timeout);
  await browser.evaluate(target + '.focus()');
  await browser.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', text: '\r', windowsVirtualKeyCode: 13 });
  await browser.command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
}

function fill(browser: Browser, selector: string, value: string) {
  return browser.evaluate(`(() => {
    const field = document.querySelector(${JSON.stringify(selector)});
    field.value = ${JSON.stringify(value)};
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
}

async function launch(root: string, local: string, knowledgeSourceCredentials?: ReturnType<typeof memoryCredentials>) {
  mkdirSync(root, { recursive: true });
  const profile = join(root, 'profile');
  const audit = join(root, 'audit');
  mkdirSync(profile);
  mkdirSync(audit);
  const alias = 'synthetic-kb-sources';
  const knowledge = await startKnowledgeRuntime(profile, audit, { url: 'http://example.invalid/v1', key: randomUUID(), alias,
    aliases: [alias], fetch: async () => { throw new Error('This fixture needs no network or model call'); } }, () => alias, new ModelSeat());
  const runtime = { root, version: '0.0.0-test', alias, aliases: [alias], builtInAliases: [alias], aliasHealth: () => [],
    redact: (value: string) => value, knowledge, endpoint: { request: async () => new Response(null, { status: 503 }) } } as unknown as Runtime;
  const app = await startAdapter(root, runtime, () => {}, false, undefined, undefined, undefined, undefined,
    async () => [local], { version: '1.0.50', knowledgeSourceCredentials });
  return { app, knowledge, async close() { await app.close(); await knowledge.close(); } };
}

async function openKnowledge(browser: Browser) {
  await browser.ready('/^(?:已連線|Connected)$/.test(document.querySelector("#connection")?.textContent.trim())', 30_000);
  if (await browser.evaluate('document.querySelector("#session-sidebar").hidden && !document.querySelector("#open-capabilities")?.checkVisibility()')) {
    await click(browser, '#toggle-sidebar');
  }
  await click(browser, '#open-capabilities');
  await click(browser, '#capability-knowledge');
}

test('Chromium isolates both builders, cancels a Git clone and explicitly re-imports provenance', { timeout: 360_000 }, async context => {
  const root = dataDirectory();
  const local = join(root, 'folder');
  const remote = join(root, 'remote.git');
  mkdirSync(local);
  const git = new GitRunner(join(root, 'git'));
  await git.run(['init', '--bare', '--quiet', '--template=', '--initial-branch=main', remote]);
  const writer = await launch(join(root, 'writer'), local);
  context.after(() => writer.close());
  const api = await webAPI(writer.app.pairURL());
  const file = resolve(process.env.OEP_KB_SOURCES_TEST_PACKAGE ?? 'dist/plugins/Knowledge-Base.oepplugin');
  async function install(path: string, id: string) {
    const bytes = readFileSync(path);
    const inspected = await api.bytes('/api/plugins/preview', id + '.oepplugin', Uint8Array.from(bytes));
    assert.equal(inspected.status, 200, await inspected.clone().text());
    const { token } = await inspected.json();
    const installed = await api.post('/api/plugins/install', { token, consent: true });
    assert.equal(installed.status, 200, await installed.clone().text());
    const route = '/api/plugins/' + id;
    const page = await api.get(`${route}/pages/${id}.build/${verifyPackage(bytes).digest}`);
    assert.equal(page.status, 200, await page.clone().text());
    const grant = (await page.json()).token;
    return (method: string, params = {}) => api.post(route + '/runtime', { method, params }, undefined, { 'x-oep-plugin': grant });
  }
  const multi = await install(file, 'oep.kb-sources');
  const legacy = await install(resolve('dist/plugins/BI-Knowledge.oepplugin'), 'oep.bi-knowledge');
  assert.equal((await multi('bi.importdraft', { folder: local, allowModel: false })).status, 403);

  const browser = await chromium(join(root, 'chromium'));
  context.after(() => browser.close());
  await browser.command('Page.navigate', { url: writer.app.pairURL() });
  await openKnowledge(browser);
  await click(browser, '#knowledge-tab-build');
  await click(browser, entry);
  await browser.command('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
  await browser.ready(`document.querySelector('${authorPicker}')?.checkVisibility()`);
  assert.match(await browser.evaluate<string>(`document.querySelector('${authorPicker}').innerText`), /知識庫來源/);
  assert.equal(await browser.evaluate(`document.querySelector('${authorPicker}').scrollWidth <= document.querySelector('${authorPicker}').clientWidth + 1`), true);
  // The source type comes first; the name and every other field follow and adapt to it.
  assert.equal(await browser.evaluate(`(() => {
    const kind = document.querySelector('${authorPicker} [name=kind]');
    const controls = [...document.querySelectorAll('#bi-builder-sources-panel input, #bi-builder-sources-panel select')];
    return controls[0] === kind && Boolean(kind.compareDocumentPosition(document.querySelector('#bi-builder-title')) & Node.DOCUMENT_POSITION_FOLLOWING);
  })()`), true);
  await fill(browser, authorPicker + ' [name=kind]', 'service');
  await browser.ready('document.querySelector("#bi-builder-create-workspace").disabled');
  assert.deepEqual(await browser.evaluate(`['[name=service-code]', '[name=service-url]', '[name=path]'].map(field =>
    document.querySelector('${authorPicker} ' + field).checkVisibility()).concat(document.querySelector('#bi-builder-title').checkVisibility())`),
  [true, false, false, false]);
  assert.equal(await browser.evaluate(`document.querySelector('${authorPicker} [name=service-code]').type`), 'password');
  await fill(browser, authorPicker + ' [name=kind]', 'local');
  await browser.ready('document.querySelector("#bi-builder-title")?.checkVisibility()');
  await press(browser, authorPicker + ' button:first-child');
  await fill(browser, '#bi-builder-title', 'Synthetic local knowledge');
  await press(browser, '#bi-builder-create-workspace');
  await browser.ready('document.querySelector("#kb-source-author")?.checkVisibility()');
  assert.equal(await browser.evaluate('document.querySelector("#kb-source-git").checkVisibility()'), false);

  await selectLocale(browser, 'en');
  await browser.command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  assert.match(await browser.evaluate<string>(`document.querySelector('${authorPicker}').innerText`), /Knowledge source/);
  await fill(browser, authorPicker + ' [name=kind]', 'git');
  const connected = Promise.withResolvers<void>();
  const disconnected = Promise.withResolvers<void>();
  const remoteWaiting = createServer(socket => {
    socket.resume();
    connected.resolve();
    socket.on('error', () => {});
    socket.once('close', () => disconnected.resolve());
    context.after(() => { socket.destroy(); });
  });
  await new Promise<void>(resolve => remoteWaiting.listen(0, '127.0.0.1', resolve));
  context.after(() => { remoteWaiting.close(); });
  const remoteURL = `https://127.0.0.1:${(remoteWaiting.address() as AddressInfo).port}/synthetic.git`;
  await fill(browser, authorPicker + ' [name=mode]', 'clone');
  // Cloning takes the repository's name, so the name field is hidden and not submitted.
  await browser.ready('!document.querySelector("#bi-builder-title").checkVisibility()');
  await fill(browser, authorPicker + ' [name=remote]', remoteURL);
  await press(browser, '#bi-builder-create-workspace');
  await connected.promise;
  await click(browser, '#kb-build-stop');
  await browser.ready('document.querySelector("#bi-builder-source-status")?.textContent === "Git operation cancelled."');
  await disconnected.promise;
  await fill(browser, authorPicker + ' [name=mode]', 'init');
  await fill(browser, authorPicker + ' [name=remote]', remote);
  await fill(browser, '#bi-builder-title', 'Synthetic Git knowledge');
  await press(browser, '#bi-builder-create-workspace');
  await browser.ready('document.querySelector("#kb-source-git")?.checkVisibility()');
  const bindingFolder = join(root, 'writer', 'plugin-data', 'oep.kb-sources', 'sources');
  const bindings = readdirSync(bindingFolder).filter(name => name.startsWith(vaultPrefix)).map(name =>
    JSON.parse(readFileSync(join(bindingFolder, name), 'utf8')) as { vault: string; kind: string; kbId: string });
  const gitBinding = bindings.find(({ kind }) => kind === 'git')!;
  assert.equal(bindings.length, 2);
  assert.notEqual(bindings[0].kbId, bindings[1].kbId);

  const reviewed = gitSnapshot('synthetic-reviewed-1', '2026-11-22T10:00:00.000Z');
  reviewed.vault.id = gitBinding.vault;
  writer.knowledge.reviewStore.import(reviewed, Buffer.from('synthetic reviewed edition'));
  const legacyReviewed = gitSnapshot('legacy-reviewed-1', '2026-11-22T10:00:00.000Z');
  legacyReviewed.vault.id = 'bi-build-' + '1'.repeat(64);
  writer.knowledge.reviewStore.import(legacyReviewed, Buffer.from('synthetic legacy edition'));
  const multiCatalog = await (await multi('bi.catalog')).json();
  const builtin = multiCatalog.choices.find(({ builtin }: { builtin: boolean }) => builtin);
  const standalone = await multi('bi.start', { schema: builtin.id, mode: 'step', allowModel: false,
    title: 'Synthetic standalone knowledge', url: 'https://example.invalid/fixture.md' });
  assert.equal(standalone.status, 200, await standalone.clone().text());
  const run = await standalone.json();
  assert.match(run.vault, /^kb-src-[a-f0-9]{64}$/);
  const previous = gitSnapshot('previous-source-review', '2026-11-22T10:00:00.000Z');
  previous.vault.id = 'bi-build-' + '2'.repeat(64);
  writer.knowledge.reviewStore.import(previous, Buffer.from('synthetic previous source edition'));
  const db = new DatabaseSync(join(root, 'writer', 'kb-sources-documents.sqlite'));
  try {
    const stored = db.prepare('SELECT status FROM runs WHERE id=?').get(run.id);
    const old = { ...JSON.parse(String(stored?.status)), id: randomUUID(), vault: previous.vault.id, state: 'failed' };
    db.prepare('INSERT INTO runs(id,status,state) VALUES (?,?,?)').run(old.id, JSON.stringify(old), old.state);
  } finally { db.close(); }
  const legacyCatalog = await (await legacy('bi.catalog')).json();
  const vaults = (catalog: { choices: { vault: string }[] }) => catalog.choices.map(choice => choice.vault);
  assert.ok(vaults(legacyCatalog).includes(legacyReviewed.vault.id));
  assert.ok(!vaults(legacyCatalog).includes(previous.vault.id));
  assert.ok(!vaults(legacyCatalog).includes(gitBinding.vault));
  assert.ok(vaults(multiCatalog).includes(gitBinding.vault));
  assert.ok(!vaults(multiCatalog).includes(legacyReviewed.vault.id));
  await press(browser, '#kb-git-refresh');
  await press(browser, '#kb-source-save');
  await fill(browser, '#kb-source-git [name=commit-message]', 'Publish reviewed synthetic knowledge');
  await press(browser, '#kb-git-commit');
  const pushStatus = 'document.querySelector("#kb-source-author [role=status]")?.textContent';
  await browser.ready('document.querySelector("#kb-git-push:enabled")?.checkVisibility()', 120_000).catch(async error => {
    throw new Error('Git commit status was ' + await browser.evaluate<string>(pushStatus), { cause: error });
  });
  await press(browser, '#kb-git-push');
  await browser.ready(`${pushStatus} === "Git operation complete."`, 90_000).catch(async error => {
    throw new Error('Git push status was ' + await browser.evaluate<string>(pushStatus), { cause: error });
  });
  const oid = await git.text(['rev-parse', 'refs/heads/main'], { gitDir: remote });

  const reader = await launch(join(root, 'reader'), local);
  context.after(() => reader.close());
  await browser.command('Page.navigate', { url: reader.app.pairURL() });
  await openKnowledge(browser);
  await selectLocale(browser, 'en');
  await click(browser, '#knowledge-tab-overview');
  await click(browser, '#knowledge-source-import summary');
  await fill(browser, '#kb-import-source [name=kind]', 'git');
  await fill(browser, '#kb-import-source [name=remote]', remote);
  assert.deepEqual(reader.knowledge.reviewStore.sourceImports(), []);
  await press(browser, '#kb-source-import button[type=submit]');
  await browser.ready('document.querySelector("#kb-source-provenance")?.checkVisibility()');
  const english = await browser.evaluate<string>('document.querySelector("#kb-source-provenance").innerText');
  assert.match(english, /Imported from[\s\S]*Imported at/);
  assert.ok(english.includes(oid.slice(0, 12)));
  const before = reader.knowledge.reviewStore.sourceImports();
  await selectLocale(browser, 'zh-TW');
  await browser.command('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
  await press(browser, '#kb-source-provenance button');
  await browser.ready('document.querySelector("#kb-source-provenance [role=status]")?.textContent === "已匯入知識庫快照。"');
  assert.match(await browser.evaluate<string>('document.querySelector("#kb-source-provenance").innerText'), /匯入來源[\s\S]*匯入時間/);
  assert.deepEqual(reader.knowledge.reviewStore.sourceImports(), before);
});

test('Chromium connects, initializes and pushes a managed KB, then searches the live edition in both locales', { timeout: 600_000 }, async t => {
  const root = dataDirectory();
  const host = await hostedKnowledge(root);
  t.after(() => host.close());
  const viewer = await member(host.config, 'browser-reader');
  const file = resolve(process.env.OEP_KB_SOURCES_TEST_PACKAGE ?? 'dist/plugins/Knowledge-Base.oepplugin');
  const artifact = Uint8Array.from(readFileSync(file));

  async function chooseService(browser: Browser, picker: string) {
    const kind = JSON.stringify(picker + ' [name=kind]');
    await browser.ready(`document.querySelector(${kind})?.checkVisibility() && !document.querySelector(${kind}).disabled`);
    await fill(browser, `${picker} [name=kind]`, 'service');
    await browser.ready(`document.querySelector('${picker} [name=service-code]')?.checkVisibility() && !document.querySelector('${picker} [name=service-code]').disabled`);
  }

  const feedback = (picker: string) => `document.querySelector('${picker} .kb-service-manual ~ [role=status]')?.textContent`;
  async function pasteCode(browser: Browser, picker: string, code: string) {
    await fill(browser, `${picker} [name=service-code]`, code);
    await press(browser, `${picker} [data-service-action=connect-code]`);
    await browser.ready(`!document.querySelector('${picker} [data-service-action=connect-code]').disabled || !document.querySelector('${picker} [name=service-code]').value`);
  }

  async function connectWithCode(browser: Browser, picker: string, locale: 'zh-TW' | 'en') {
    await chooseService(browser, picker);
    const expected = (en: string, zh: string) => JSON.stringify(locale === 'en' ? en : zh);
    await pasteCode(browser, picker, 'oepkb1.not-a-real-code');
    await browser.ready(`${feedback(picker)} === ${expected("This connect code is not valid. Copy the whole code from the administrator's message again and paste it.",
      '連線碼無效。請從管理員的訊息重新完整複製連線碼後貼上。')}`);
    const { status, body } = await operator(host.config, '/connect-code', 'browser-editor');
    assert.equal(status, 201);
    const issued = decodeConnectCode(body.code);
    assert.equal(issued.fingerprint, host.fingerprint);
    const wrong = issued.fingerprint.replace(/^../, issued.fingerprint.startsWith('00') ? '01' : '00');
    await pasteCode(browser, picker, encodeConnectCode({ ...issued, fingerprint: wrong }));
    await browser.ready(`${feedback(picker)} === ${expected("The server's certificate does not match the connect code, so OEP did not connect. Ask the administrator to check the server or create a new code.",
      '伺服器憑證與連線碼不符，OEP 未連線。請管理員檢查伺服器或重新產生連線碼。')}`);
    await pasteCode(browser, picker, body.code);
    await browser.ready(`!document.querySelector('${picker} [name=service-code]').value && document.querySelector('${picker}').innerText.includes(${JSON.stringify(host.fingerprint)})`);
    assert.equal(await browser.evaluate(`document.querySelector('${picker}').innerText.includes(${JSON.stringify(issued.token)})`), false);
    await browser.ready('document.querySelector("#bi-builder-title")?.checkVisibility()');
  }

  async function connectService(browser: Browser, picker: string, url: string, token: string) {
    await chooseService(browser, picker);
    await click(browser, `${picker} .kb-service-manual > summary`);
    await browser.ready(`document.querySelector('${picker} [name=service-url]')?.checkVisibility() && !document.querySelector('${picker} [name=service-url]').disabled`);
    await fill(browser, `${picker} [name=service-url]`, url);
    await fill(browser, `${picker} [name=service-token]`, token);
    await press(browser, `${picker} [data-service-action=connect]`);
    const fingerprint = JSON.stringify(host.fingerprint);
    await browser.ready(`document.querySelector('${picker}').innerText.includes(${fingerprint})`);
    await press(browser, `${picker} [data-service-action=trust]`);
    await browser.ready(`!document.querySelector('${picker} [name=service-token]').value && document.querySelector('${picker}').innerText.includes(${fingerprint})`);
  }

  for (const [caseIndex, locale] of (['zh-TW', 'en'] as const).entries()) {
    await t.test(locale, async subtest => {
      const writerRoot = join(root, 'a' + caseIndex);
      const writer = await launch(writerRoot, root, memoryCredentials());
      const reader = await launch(join(root, 'b' + caseIndex), root, memoryCredentials());
      subtest.after(async () => { await writer.close(); await reader.close(); });
      const readerAPI = await webAPI(reader.app.pairURL());
      async function enableSources(api: Awaited<ReturnType<typeof webAPI>>) {
        const preview = await api.bytes('/api/plugins/preview', 'Knowledge-Base.oepplugin', artifact);
        assert.equal(preview.status, 200);
        const install = await api.post('/api/plugins/install', { token: (await preview.json()).token, consent: true });
        assert.equal(install.status, 200, await install.clone().text());
      }
      await enableSources(await webAPI(writer.app.pairURL()));
      const browser = await chromium(join(root, 'c' + caseIndex));
      subtest.after(() => browser.close());
      const readerBrowser = await chromium(join(root, 'r' + caseIndex));
      subtest.after(() => readerBrowser.close());
      const width = locale === 'zh-TW' ? 390 : 1440;
      await browser.command('Page.navigate', { url: writer.app.pairURL() });
      await openKnowledge(browser);
      await selectLocale(browser, locale);
      await click(browser, '#knowledge-tab-build');
      await click(browser, entry);
      await browser.command('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
      await connectWithCode(browser, authorPicker, locale);
      const title = 'Synthetic managed knowledge ' + caseIndex;
      await fill(browser, '#bi-builder-title', title);
      await press(browser, '#bi-builder-create-workspace');
      await browser.ready('document.querySelector("#kb-source-author")?.checkVisibility()', 60_000).catch(async error => {
        throw new Error('Managed workspace status: ' + await browser.evaluate('document.querySelector("#bi-builder-source-status")?.textContent'), { cause: error });
      });
      assert.equal(await browser.evaluate(`document.querySelector('${authorPicker}').scrollWidth <= document.querySelector('${authorPicker}').clientWidth + 1`), true);
      const sources = join(writerRoot, 'plugin-data', 'oep.kb-sources', 'sources');
      const binding = JSON.parse(readFileSync(join(sources, readdirSync(sources).find(name => name.startsWith(vaultPrefix))!), 'utf8'));
      await readerBrowser.command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
      await readerBrowser.command('Page.navigate', { url: reader.app.pairURL() });
      await openKnowledge(readerBrowser);
      await selectLocale(readerBrowser, locale);
      await click(readerBrowser, '#knowledge-tab-overview');
      await readerBrowser.command('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
      await press(readerBrowser, '#knowledge-source-import summary');
      // The manual path accepts a bare host:port and adds https://.
      await connectService(readerBrowser, '#kb-import-source', new URL(host.proxyOrigin).host, viewer.token);
      const roots = getCACertificates('default');
      const replacement = await host.rotateProxyCertificate();
      try {
        setDefaultCACertificates([...roots, replacement]);
        const { issuer, fingerprint256 } = new X509Certificate(replacement);
        await fill(readerBrowser, '#kb-import-source [name=service-token]', viewer.token);
        await press(readerBrowser, '#kb-import-source [data-service-action=connect]');
        const confirmation = locale === 'en' ? 'Confirm this issuer and fingerprint with your administrator' : '請先向系統管理員確認簽發者與指紋';
        await readerBrowser.ready(`${JSON.stringify([issuer, fingerprint256, confirmation])}.every(text =>
          document.querySelector('#kb-import-source').textContent.includes(text)) &&
          document.querySelector('#kb-import-source [data-service-action=unpin]').checkVisibility()`);
      } finally {
        host.restoreProxyCertificate();
        setDefaultCACertificates(roots);
      }
      await press(readerBrowser, '#kb-import-source [data-service-action=connect]');
      await readerBrowser.ready(`!document.querySelector('#kb-import-source [data-service-action=unpin]').checkVisibility() &&
        !document.querySelector('#kb-import-source [name=service-token]').value`);
      await readerBrowser.ready(`Array.from(document.querySelectorAll('#kb-import-source [name=repository] option')).some(option => option.value === ${JSON.stringify(binding.repositoryId)})`);
      await fill(readerBrowser, '#kb-import-source [name=repository]', binding.repositoryId);
      await press(readerBrowser, '#kb-source-import button[type=submit]');
      await readerBrowser.ready('document.querySelector("#kb-live-sources li")?.checkVisibility()');
      // The subscription is durable without the plugin, and starts on install.
      await delay(500);
      assert.equal(host.activeStreams, 0);
      await enableSources(readerAPI);
      await until(async () => host.activeStreams === 1 || undefined, 15_000);

      const edition = gitSnapshot('synthetic-browser-live-1', '2026-11-26T10:00:00Z', ' Synthetic browserbeacon.');
      edition.vault.id = binding.vault;
      edition.vault.title = title;
      writer.knowledge.reviewStore.import(edition, Buffer.from('synthetic live browser edition'));
      await press(browser, '#kb-git-refresh');
      await press(browser, '#kb-source-save', 60_000);
      await fill(browser, '#kb-source-git [name=commit-message]', 'Publish synthetic live browser edition');
      await press(browser, '#kb-git-commit', 60_000);
      await press(browser, '#kb-git-push', 60_000);
      const completed = locale === 'en' ? 'Git operation complete.' : 'Git 操作已完成。';
      await browser.ready(`document.querySelector('#kb-source-author > [role=status]')?.textContent === ${JSON.stringify(completed)}`, 60_000).catch(async error => {
        throw new Error('Managed push status: ' + await browser.evaluate(`document.querySelector('#kb-source-author > [role=status]')?.textContent`), { cause: error });
      });

      const text = locale === 'en' ? ['Live updates', 'Last updated', 'Commit'] : ['即時更新', '上次更新', '提交'];
      await readerBrowser.ready(`${JSON.stringify(text)}.every(text => document.querySelector('#kb-live-sources').innerText.includes(text))`, 15_000);
      await press(readerBrowser, '#kb-live-sources li button');
      await readerBrowser.ready(`document.querySelector('#knowledge-browser')?.checkVisibility() && !document.querySelector('#vault').disabled`);
      await fill(readerBrowser, '#knowledge-fts input', 'browserbeacon');
      await press(readerBrowser, '#knowledge-fts button[type=submit]');
      await readerBrowser.ready(`document.querySelector('#knowledge-matches')?.innerText.includes('browserbeacon')`).catch(async error => {
        throw new Error('Live search result: ' + await readerBrowser.evaluate(`document.querySelector('#knowledge-matches')?.innerText`), { cause: error });
      });
      assert.equal(await readerBrowser.evaluate(`document.querySelector('#kb-live-sources').scrollWidth <= document.querySelector('#kb-live-sources').clientWidth + 1`), true);
      if (locale !== 'en') return;
      const route = '/api/plugins/oep.kb-sources';
      assert.equal((await readerAPI.post(route + '/disable', {})).status, 200);
      await until(async () => host.activeStreams === 0 || undefined, 15_000);
      assert.equal((await readerAPI.post(route + '/enable', {})).status, 200);
      await until(async () => host.activeStreams === 1 || undefined, 15_000);

      // Re-enter the Library to refresh its list of removable published imports.
      await click(readerBrowser, '#capability-plugins');
      await click(readerBrowser, '#capability-knowledge');
      const details = '#published-knowledge-list .capability-item-details';
      await click(readerBrowser, details + ' > summary');
      await readerBrowser.evaluate('window.confirm = () => true');
      await click(readerBrowser, details + ' > button');
      const liveVault = reader.knowledge.reviewStore.liveSourceEditions(true)[0].vault;
      await until(async () => !reader.knowledge.reviewStore.snapshot(liveVault) || undefined, 15_000);
      const next = gitSnapshot('synthetic-browser-live-2', '2026-11-27T10:00:00Z', ' Synthetic removalbeacon.');
      next.vault.id = binding.vault;
      next.vault.title = title;
      writer.knowledge.reviewStore.import(next, Buffer.from('synthetic second browser edition'));
      await press(browser, '#kb-git-refresh');
      await press(browser, '#kb-source-save', 60_000);
      await fill(browser, '#kb-source-git [name=commit-message]', 'Publish after UI removal');
      await press(browser, '#kb-git-commit', 60_000);
      await press(browser, '#kb-git-push', 60_000);
      await browser.ready(`document.querySelector('#kb-source-author > [role=status]')?.textContent === ${JSON.stringify(completed)}`, 60_000);
      await until(async () => (await (await readerAPI.get('/api/knowledge/sources/live')).json()).subscriptions[0]?.stopped === true || undefined, 15_000);
      await until(async () => host.activeStreams === 0 || undefined, 40_000);
      assert.equal(reader.knowledge.reviewStore.snapshot(liveVault), undefined);
    });
  }
});
