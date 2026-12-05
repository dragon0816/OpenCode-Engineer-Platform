import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { GitRunner } from '../../apps/adapter/src/knowledge-git/git.ts';
import { ModelSeat } from '../../apps/adapter/src/opencode/model-seat.ts';
import { startKnowledgeRuntime } from '../../apps/launcher/src/knowledge.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { gitSnapshot } from '../fixtures/knowledge/git.ts';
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

async function press(browser: Browser, selector: string) {
  const target = 'document.querySelector(' + JSON.stringify(selector) + ')';
  await browser.ready(`${target}?.checkVisibility() && !${target}.disabled`);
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

async function launch(root: string, local: string) {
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
    async () => [local], { version: '1.0.49' });
  return { app, knowledge, async close() { await app.close(); await knowledge.close(); } };
}

async function openKnowledge(browser: Browser) {
  await browser.ready('/^(?:已連線|Connected)$/.test(document.querySelector("#connection")?.textContent.trim())');
  await click(browser, '#open-capabilities');
  await click(browser, '#capability-knowledge');
}

test('Chromium builds local and Git knowledge bases and explicitly re-imports provenance on a second installation', async context => {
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
  const inspected = await api.bytes('/api/plugins/preview', 'Knowledge-Base.oepplugin', Uint8Array.from(readFileSync(file)));
  assert.equal(inspected.status, 200, await inspected.clone().text());
  const { token } = await inspected.json();
  const installed = await api.post('/api/plugins/install', { token, consent: true });
  assert.equal(installed.status, 200, await installed.clone().text());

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
  await fill(browser, authorPicker + ' [name=kind]', 'service');
  await browser.ready('document.querySelector("#bi-builder-create-workspace").disabled');
  await fill(browser, authorPicker + ' [name=kind]', 'local');
  await press(browser, authorPicker + ' button:first-child');
  await fill(browser, '#bi-builder-title', 'Synthetic local knowledge');
  await press(browser, '#bi-builder-create-workspace');
  await browser.ready('document.querySelector("#kb-source-author")?.checkVisibility()');
  assert.equal(await browser.evaluate('document.querySelector("#kb-source-git").checkVisibility()'), false);

  await selectLocale(browser, 'en');
  await browser.command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  assert.match(await browser.evaluate<string>(`document.querySelector('${authorPicker}').innerText`), /Knowledge source/);
  await fill(browser, authorPicker + ' [name=kind]', 'git');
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
  await press(browser, '#kb-git-refresh');
  await press(browser, '#kb-source-save');
  await fill(browser, '#kb-source-git [name=commit-message]', 'Publish reviewed synthetic knowledge');
  await press(browser, '#kb-git-commit');
  await press(browser, '#kb-git-push');
  const pushStatus = 'document.querySelector("#kb-source-author [role=status]")?.textContent';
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
