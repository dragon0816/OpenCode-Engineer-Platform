// End-to-end tests for installing Claude Code-style plugins (外掛), phase 2 of PROPOSAL_APPLICATIONS_AND_PLUGINS (E.2):
// folder, ZIP and local bare Git sources; hooks shown as unsupported and never run; update, rollback, integrity, uninstall
// with 保留外掛資料; the daily update check; and the 能力 → 外掛 screens in Chromium. Synthetic fixtures only.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { unzipSync, zipSync } from 'fflate';
import { AgentPluginError, pluginLimits, readPluginFolder } from '../../apps/adapter/src/agent-plugins/files.ts';
import { until } from '../../scripts/phase0/probe-http.ts';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { chromium } from './chromium.ts';
import { dataDirectory } from './test-data.ts';

const fixtures = fileURLToPath(new URL('../fixtures/agent-plugins/', import.meta.url));
type Json = Record<string, any>;

function runtimeFor(root: string) {
  return {
    root, version: '2.3.2', alias: 'synthetic-plugin', aliases: ['synthetic-plugin'], builtInAliases: ['synthetic-plugin'],
    aliasHealth: () => [{ alias: 'synthetic-plugin', healthy: true }], redact: (value: string) => value,
    endpoint: { request: async () => new Response(null, { status: 503 }) },
  } as unknown as Runtime;
}

async function start(root: string) {
  const web = join(root, 'web');
  mkdirSync(web, { recursive: true });
  return startAdapter(web, runtimeFor(root), () => {}, false, undefined, undefined, undefined, undefined, undefined,
    { dataRoot: root, version: '0.8.0', agentPluginDailyChecks: false });
}

async function pair(app: Awaited<ReturnType<typeof start>>) {
  const launch = new URL(app.pairURL());
  const origin = launch.origin;
  const paired = await fetch(origin + '/api/pair', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ticket: launch.hash.slice(6) }) });
  assert.equal(paired.status, 200);
  const cookie = paired.headers.get('set-cookie')!.split(';')[0];
  const { csrf } = await paired.json();
  return async (path: string, options: { data?: unknown; zip?: { bytes: Uint8Array; name: string } } = {}, want = 200) => {
    const post = options.data !== undefined || options.zip !== undefined;
    const response = await fetch(origin + path, { method: post ? 'POST' : 'GET',
      headers: { Cookie: cookie, Origin: origin, 'X-OEP-CSRF': csrf,
        ...(post ? { 'Content-Type': options.zip ? 'application/octet-stream' : 'application/json' } : {}),
        ...(options.zip && { 'X-OEP-Filename': encodeURIComponent(options.zip.name) }) },
      body: options.zip ? Buffer.from(options.zip.bytes) : post ? JSON.stringify(options.data) : undefined });
    const value = await response.json() as Json;
    assert.equal(response.status, want, JSON.stringify(value));
    return value;
  };
}

/** No hook ever ran: the synthetic hook script would leave this marker. */
function assertNoMarker(...folders: string[]) {
  const search = (folder: string): string[] => existsSync(folder) ? readdirSync(folder, { withFileTypes: true, recursive: true })
    .filter(entry => entry.name === 'hook-ran.marker').map(entry => join(entry.parentPath, entry.name)) : [];
  assert.deepEqual(folders.flatMap(search), []);
}

function zipFolder(folder: string, top: string) {
  return zipSync(Object.fromEntries([...readPluginFolder(folder)].map(([path, data]) => [`${top}/${path}`, new Uint8Array(data)])));
}

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'user.name=Synthetic',
  '-c', 'user.email=synthetic@example.invalid', '-c', 'commit.gpgSign=false', '-c', 'core.hooksPath=', ...args],
{ cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function setVersion(folder: string, version: string) {
  const file = join(folder, '.claude-plugin', 'plugin.json');
  writeFileSync(file, readFileSync(file, 'utf8').replace(/"version": "[^"]+"/, `"version": "${version}"`));
}

test('installs from a folder and a ZIP; shows hooks as unsupported; updates, rolls back, re-trusts and uninstalls', { timeout: 120_000 }, async () => {
  const root = dataDirectory();
  const source = join(root, 'sources', 'synthetic-notes');
  cpSync(join(fixtures, 'synthetic-notes'), source, { recursive: true });
  const app = await start(root);
  try {
    const request = await pair(app);
    assert.deepEqual((await request('/api/agent-plugins')).plugins, []);

    // Preview: every component, the exact MCP command line, and the hooks as 尚未支援 (D.3, D.4).
    const preview = await request('/api/agent-plugins/preview', { data: { source: { kind: 'folder', path: source } } });
    assert.equal(preview.name, 'synthetic-notes');
    assert.equal(preview.version, '1.0.0');
    assert.equal(preview.current, null);
    assert.deepEqual(preview.source, { kind: 'folder', path: source });
    const byKind = (kind: string) => preview.components.filter((item: Json) => item.kind === kind);
    assert.deepEqual(byKind('hook').map((item: Json) => [item.name, item.status]),
      [['SessionStart · *', 'unsupported'], ['PreToolUse · Bash', 'unsupported']]);
    const [echo] = byKind('mcp');
    assert.equal(echo.details.commandLine, 'node ${CLAUDE_PLUGIN_ROOT}/servers/echo.mjs');
    const installRoot = join(root, 'agent-plugins', 'synthetic-notes', '1.0.0');
    assert.equal(preview.paths.root, installRoot);
    // ${CLAUDE_PLUGIN_ROOT} is substituted as written, as Claude Code does.
    assert.equal(echo.details.resolvedCommandLine, `node ${installRoot}/servers/echo.mjs`);
    assert.equal(echo.status, 'available');
    assert.deepEqual(preview.warnings, ["flavor: Unknown field 'flavor'. Claude Code ignores it at load time."]);

    const installed = await request('/api/agent-plugins/install', { data: { token: preview.token } });
    assert.equal(installed.name, 'synthetic-notes');
    const [listed] = installed.plugins;
    assert.deepEqual(listed.counts, { skill: 2, command: 1, agent: 1, mcp: 1, hook: 2 });
    assert.deepEqual(listed.enabledOn, []);
    // The preview token is single use, and the install does not enable the plugin anywhere (phase 3).
    await request('/api/agent-plugins/install', { data: { token: preview.token } }, 409);
    const data = join(root, 'agent-plugins-data', 'synthetic-notes');
    assert.ok(existsSync(data));
    writeFileSync(join(data, 'notes.txt'), 'Synthetic plugin data');

    // Install errors carry the validator's reason.
    const escape = await request('/api/agent-plugins/preview', { data: { source: { kind: 'folder', path: join(fixtures, 'bad', 'path-escape') } } }, 400);
    assert.equal(escape.errorDetail.code, 'agent-plugin-invalid');
    assert.match(escape.errorDetail.params.reason, /Path contains "\.\." which could be a path traversal attempt/);

    // ZIP source: synthetic-remote inside one top folder.
    const remotePreview = await request('/api/agent-plugins/preview',
      { zip: { bytes: zipFolder(join(fixtures, 'synthetic-remote'), 'synthetic-remote-main'), name: 'synthetic-remote.zip' } });
    assert.deepEqual(remotePreview.source, { kind: 'zip', filename: 'synthetic-remote.zip' });
    assert.deepEqual(remotePreview.components.map((item: Json) => [item.kind, item.name, item.details.url ?? item.details.sensitive]),
      [['mcp', 'notes-remote', 'https://mcp.example.invalid/mcp'], ['setting', 'token', true]]);
    await request('/api/agent-plugins/install', { data: { token: remotePreview.token } });
    assert.ok(existsSync(join(root, 'agent-plugins-data', 'synthetic-remote')));
    // A ZIP source updates only from a newly chosen file, and only with the same plugin.
    assert.equal((await request('/api/agent-plugins/synthetic-remote/update', { data: {} }, 409)).errorDetail.code, 'agent-plugin-zip-required');
    const wrong = await request('/api/agent-plugins/synthetic-remote/update',
      { zip: { bytes: zipFolder(source, 'notes'), name: 'notes.zip' } }, 409);
    assert.equal(wrong.errorDetail.code, 'agent-plugin-wrong-plugin');

    // No automatic update: the check only reports 有新版本, and 更新 shows what changed.
    assert.equal((await request('/api/agent-plugins/synthetic-notes/update-check', { data: {} })).plugin.updateAvailable, false);
    setVersion(source, '1.1.0');
    writeFileSync(join(source, 'commands', 'bye.md'), '---\ndescription: Say goodbye.\n---\nSay goodbye to $ARGUMENTS.\n');
    const checked = await request('/api/agent-plugins/synthetic-notes/update-check', { data: {} });
    assert.equal(checked.plugin.updateAvailable, true);
    assert.equal(checked.plugin.version, '1.0.0');
    const update = await request('/api/agent-plugins/synthetic-notes/update', { data: {} });
    assert.deepEqual(update.current, { version: '1.0.0', digest: listed.digest, state: 'ready' });
    assert.deepEqual(update.changes, { added: [{ kind: 'command', name: 'bye' }], removed: [], changedMcp: [], newHooks: [] });
    const updated = (await request('/api/agent-plugins/install', { data: { token: update.token } })).plugins
      .find((item: Json) => item.name === 'synthetic-notes');
    assert.deepEqual([updated.version, updated.previousVersion, updated.counts.command, updated.updateAvailable], ['1.1.0', '1.0.0', 2, false]);
    assert.ok(existsSync(installRoot), 'the previous copy stays for 回退');
    assert.equal(readFileSync(join(data, 'notes.txt'), 'utf8'), 'Synthetic plugin data');

    // A changed stored file disables the plugin until 信任目前版本.
    const stored = join(root, 'agent-plugins', 'synthetic-notes', '1.1.0');
    const changed = join(stored, 'commands', 'bye.md');
    chmodSync(changed, 0o666);
    writeFileSync(changed, '---\ndescription: Edited in place.\n---\nSay goodbye.\n');
    writeFileSync(join(stored, 'servers', 'added.mjs'), 'export {};\n');
    chmodSync(join(stored, 'skills', 'hello', 'reference.md'), 0o666);
    rmSync(join(stored, 'skills', 'hello', 'reference.md'));
    const detail = await request('/api/agent-plugins/synthetic-notes');
    assert.equal(detail.state, 'integrity-failed');
    const trust = await request('/api/agent-plugins/synthetic-notes/trust-current', { data: {} });
    assert.equal(trust.trustCurrent, true);
    // The preview names each file that differs from the recorded SHA-256, not only the components.
    assert.deepEqual(trust.fileChanges, { changed: ['commands/bye.md'], added: ['servers/added.mjs'], removed: ['skills/hello/reference.md'] });
    assert.equal(update.fileChanges, undefined);
    assert.equal(trust.components.find((item: Json) => item.name === 'bye').details.description, 'Edited in place.');
    await request('/api/agent-plugins/install', { data: { token: trust.token } });
    assert.equal((await request('/api/agent-plugins/synthetic-notes')).state, 'ready');

    // 回退 swaps the two versions; the newer one stays as the previous version.
    const rolled = (await request('/api/agent-plugins/synthetic-notes/rollback', { data: {} })).plugins
      .find((item: Json) => item.name === 'synthetic-notes');
    assert.deepEqual([rolled.version, rolled.previousVersion, rolled.counts.command], ['1.0.0', '1.1.0', 1]);

    // 移除外掛 with 保留外掛資料 keeps the data folder; the default removes it.
    const kept = await request('/api/agent-plugins/synthetic-notes/uninstall', { data: { keepData: true } });
    assert.deepEqual([kept.cleanupPending, kept.keptData], [false, true]);
    assert.ok(!existsSync(join(root, 'agent-plugins', 'synthetic-notes')));
    assert.equal(readFileSync(join(data, 'notes.txt'), 'utf8'), 'Synthetic plugin data');
    const removed = await request('/api/agent-plugins/synthetic-remote/uninstall', { data: {} });
    assert.deepEqual(removed.plugins, []);
    assert.ok(!existsSync(join(root, 'agent-plugins-data', 'synthetic-remote')));
    await request('/api/agent-plugins/synthetic-remote', {}, 404);
    assertNoMarker(root, source, fixtures);
  } finally { await app.close(); }
});

test('installs from a local bare Git repository; the update and daily checks find new commits', { timeout: 120_000 }, async () => {
  const root = dataDirectory();
  const work = join(root, 'git-work');
  const bare = join(root, 'synthetic-notes.git');
  cpSync(join(fixtures, 'synthetic-notes'), work, { recursive: true });
  git(work, 'init', '-q', '-b', 'main');
  git(work, 'add', '-A');
  git(work, 'commit', '-q', '-m', 'Synthetic notes 1.0.0');
  git(root, 'clone', '-q', '--bare', work, bare);
  git(work, 'remote', 'add', 'origin', bare);
  const publish = (version: string) => {
    setVersion(work, version);
    git(work, 'commit', '-q', '-am', `Synthetic notes ${version}`);
    git(work, 'push', '-q', 'origin', 'main');
    return git(work, 'rev-parse', 'HEAD');
  };
  const first = git(work, 'rev-parse', 'HEAD');
  let app = await start(root);
  try {
    const request = await pair(app);
    const preview = await request('/api/agent-plugins/preview', { data: { source: { kind: 'git', url: bare, ref: 'main' } } });
    assert.deepEqual(preview.source, { kind: 'git', url: bare, ref: 'main', commit: first });
    assert.equal(preview.version, '1.0.0');
    assert.ok(!preview.components.some((item: Json) => item.name === '.git'));
    await request('/api/agent-plugins/install', { data: { token: preview.token } });
    assert.ok(!existsSync(join(root, 'agent-plugins', 'synthetic-notes', '1.0.0', '.git')));

    const second = publish('1.1.0');
    const checked = await request('/api/agent-plugins/synthetic-notes/update-check', { data: {} });
    assert.deepEqual([checked.plugin.updateAvailable, checked.plugin.latest.commit, checked.plugin.version], [true, second, '1.0.0']);
    const update = await request('/api/agent-plugins/synthetic-notes/update', { data: {} });
    assert.deepEqual([update.source.commit, update.current.version, update.version], [second, '1.0.0', '1.1.0']);
    const [updated] = (await request('/api/agent-plugins/install', { data: { token: update.token } })).plugins;
    assert.deepEqual([updated.version, updated.updateAvailable, updated.source.commit], ['1.1.0', false, second]);
    const bad = await request('/api/agent-plugins/preview', { data: { source: { kind: 'git', url: 'http://example.invalid/repo.git' } } }, 400);
    assert.equal(bad.errorDetail.code, 'agent-plugin-invalid');
    assertNoMarker(root);
  } finally { await app.close(); }

  // The daily check (§F 7) reports a newer commit without installing it.
  const third = publish('1.2.0');
  const store = new WebStore(join(root, 'web', 'web.sqlite'));
  const registry = store.agentPluginRegistry(root);
  try {
    registry.startDailyChecks(60 * 60_000, 10);
    for (let attempt = 0; attempt < 200 && !registry.list()[0].updateAvailable; attempt++) await delay(50);
    const [plugin] = registry.list();
    assert.deepEqual([plugin.updateAvailable, plugin.latest?.commit, plugin.version], [true, third, '1.1.0']);
  } finally {
    registry.close();
    store.close();
  }
  // A restart keeps the installed version and its 有新版本 state.
  app = await start(root);
  try {
    const [plugin] = (await (await pair(app))('/api/agent-plugins')).plugins;
    assert.deepEqual([plugin.version, plugin.updateAvailable, plugin.state], ['1.1.0', true, 'ready']);
  } finally { await app.close(); }
});

test('Chromium: 能力 → 外掛 previews a folder with 「Hook（尚未支援）」, installs it and removes it with 保留外掛資料', { timeout: 120_000 }, async () => {
  const root = dataDirectory();
  const source = join(root, 'sources', 'synthetic-notes');
  cpSync(join(fixtures, 'synthetic-notes'), source, { recursive: true });
  const app = await start(root);
  let page: Awaited<ReturnType<typeof chromium>> | undefined;
  try {
    page = await chromium(join(root, 'chromium'));
    await page.command('Page.navigate', { url: app.pairURL() });
    await page.ready('document.querySelector("#open-capabilities")?.disabled === false');
    await page.ready('document.querySelector("#connection").textContent === "已連線"');
    await page.evaluate('document.querySelector("#open-capabilities").click()');
    await page.ready('!document.querySelector("#capabilities-view").hidden');
    await page.evaluate('document.querySelector("#capability-agent-plugins").click()');
    await page.ready('!document.querySelector("#capability-agent-plugin-panel").hidden');
    assert.equal(await page.evaluate('document.querySelector("#capability-agent-plugins").textContent'), '外掛');
    await page.ready('document.querySelector("#agent-plugins-list").innerText.trim() === "尚未安裝外掛。"');
    await page.evaluate(`document.querySelector('#agent-plugin-add').open = true;
      document.querySelector('#agent-plugin-folder').value = ${JSON.stringify(source)};
      document.querySelector('#agent-plugin-folder-form').requestSubmit()`);
    await page.ready('document.querySelector("#agent-plugin-dialog").open', 20_000);
    const text = await page.evaluate<string>('document.querySelector("#agent-plugin-dialog").innerText');
    for (const expected of ['安裝外掛', 'Synthetic Notes', '版本：1.0.0', '/synthetic-notes:hello', '/synthetic-notes:summarize',
      'synthetic-notes:reviewer', '智能體範本', 'MCP 伺服器', 'node ${CLAUDE_PLUGIN_ROOT}/servers/echo.mjs', 'Hook（尚未支援）',
      '這個版本的 OEP 不會執行外掛的 Hook。其他部分照常使用。', 'SessionStart · *', 'PreToolUse · Bash', '尚未支援']) {
      assert.ok(text.includes(expected), `${expected} in ${text}`);
    }
    // The preview is the consent: no checkbox to tick before 安裝. The only inputs are 「同時啟用於」 agent choices
    // (phase 3), none checked when the install was not opened from an agent's settings (§F 6).
    assert.ok(text.includes('同時啟用於：'), text);
    assert.equal(await page.evaluate('document.querySelectorAll("#agent-plugin-dialog input:not(#agent-plugin-enable-for input)").length'), 0);
    assert.ok(await page.evaluate<number>('document.querySelectorAll("#agent-plugin-enable-for input").length') >= 1);
    assert.equal(await page.evaluate('document.querySelectorAll("#agent-plugin-enable-for input:checked").length'), 0);
    await page.evaluate('document.querySelector("#agent-plugin-dialog .button-primary").click()');
    await page.ready('!document.querySelector("#agent-plugin-dialog").open && document.querySelector("#agent-plugins-status").textContent === "外掛已儲存。"', 20_000);
    const card = await page.evaluate<string>('document.querySelector("[data-agent-plugin=\\"synthetic-notes\\"]").innerText');
    for (const expected of ['Synthetic Notes', 'synthetic-notes@1.0.0', '2 個 Skill、1 個指令、1 個智能體範本、1 個 MCP', '已啟用於 0 個智能體',
      '2 個 Hook（尚未支援）']) assert.ok(card.includes(expected), `${expected} in ${card}`);

    // 匯出 saves through the browser's own download from a one-time link (the page never holds the ZIP), and the held
    // file is gone from the staging folder once it was fetched.
    const downloads = join(root, 'chromium', 'downloads');
    const exportButton = `[...document.querySelectorAll('[data-agent-plugin="synthetic-notes"] button')].find(button => button.textContent === '匯出')`;
    await page.evaluate(`${exportButton}.click()`);
    await page.ready('document.querySelector("#agent-plugins-status").dataset.exported === "synthetic-notes-1.0.0.zip"', 20_000);
    await until(async () => existsSync(join(downloads, 'synthetic-notes-1.0.0.zip')) &&
      !readdirSync(downloads).some(name => name.endsWith('.crdownload')) || undefined, 20_000);
    assert.ok(Object.keys(unzipSync(readFileSync(join(downloads, 'synthetic-notes-1.0.0.zip')))).includes('synthetic-notes/commands/hello.md'));
    await until(async () => !readdirSync(join(root, 'agent-plugins', '.staging')).some(name => name.startsWith('export-')) || undefined, 10_000);
    // A changed stored copy: 匯出 is refused, and the card turns to 「需要檢查」 without reopening the page.
    const [version] = readdirSync(join(root, 'agent-plugins', 'synthetic-notes'));
    const stored = join(root, 'agent-plugins', 'synthetic-notes', version, 'commands', 'hello.md');
    const original = readFileSync(stored);
    chmodSync(stored, 0o666);
    writeFileSync(stored, 'Changed.');
    await page.evaluate(`${exportButton}.click()`);
    await page.ready(`!${exportButton} && [...document.querySelectorAll('[data-agent-plugin="synthetic-notes"] button')].some(button => button.textContent === '信任目前版本')`, 20_000);
    writeFileSync(stored, original);
    chmodSync(stored, 0o444);

    await page.evaluate(`[...document.querySelectorAll('[data-agent-plugin="synthetic-notes"] button')].find(button => button.textContent === '移除外掛').click()`);
    await page.ready('document.querySelector("#agent-plugin-dialog").open && !!document.querySelector("#agent-plugin-keep-data")');
    assert.match(await page.evaluate<string>('document.querySelector("#agent-plugin-dialog").innerText'), /保留外掛資料/);
    await page.evaluate('document.querySelector("#agent-plugin-keep-data").click(); document.querySelector("#agent-plugin-dialog .button-danger").click()');
    await page.ready('!document.querySelector("#agent-plugin-dialog").open && document.querySelector("#agent-plugins-status").textContent === "外掛已移除。"', 20_000);
    assert.ok(existsSync(join(root, 'agent-plugins-data', 'synthetic-notes')));
    assert.ok(!existsSync(join(root, 'agent-plugins', 'synthetic-notes')));

    // 安裝外掛 from an agent's settings preselects only that agent, and the agent's 外掛 checklist then shows it on.
    await page.evaluate('document.querySelector("#open-main-agent").click()');
    await page.ready('!!document.querySelector("#agent-tab-ability")');
    await page.evaluate('document.querySelector("#agent-tab-ability").click()');
    await page.ready('!!document.querySelector("#agent-install-plugin")?.checkVisibility()');
    await page.evaluate('document.querySelector("#agent-install-plugin").click()');
    await page.ready('!document.querySelector("#capability-agent-plugin-panel").hidden');
    await page.evaluate(`document.querySelector('#agent-plugin-add').open = true;
      document.querySelector('#agent-plugin-folder').value = ${JSON.stringify(source)};
      document.querySelector('#agent-plugin-folder-form').requestSubmit()`);
    await page.ready('document.querySelector("#agent-plugin-dialog").open && !!document.querySelector("#agent-plugin-enable-for input")', 20_000);
    assert.deepEqual(await page.evaluate('[...document.querySelectorAll("#agent-plugin-enable-for input:checked")].map(input => input.value)'), ['main']);
    await page.evaluate('document.querySelector("#agent-plugin-dialog .button-primary").click()');
    // This test runtime has no executable check, so the plugin's server stays off and nothing asks for a restart.
    await page.ready('!document.querySelector("#agent-plugin-dialog").open && document.querySelector("#agent-plugins-status").textContent === "外掛已儲存。"', 20_000);
    const enabledCard = await page.evaluate<string>('document.querySelector("[data-agent-plugin=\\"synthetic-notes\\"]").innerText');
    assert.ok(enabledCard.includes('已啟用於 1 個智能體'), enabledCard);
    assert.equal(await page.evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
    assertNoMarker(root, source);
  } finally {
    await page?.close();
    await app.close();
  }
});

test('a Git commit with more files or bytes than a plugin may have is refused before checkout', { timeout: 120_000 }, async () => {
  const root = dataDirectory();
  const work = join(root, 'git-work');
  cpSync(join(fixtures, 'synthetic-notes'), work, { recursive: true });
  git(work, 'init', '-q', '-b', 'main');
  git(work, 'add', '-A');
  git(work, 'commit', '-q', '-m', 'Synthetic notes 1.0.0');
  const store = new WebStore(join(root, 'web.sqlite'));
  const registry = store.agentPluginRegistry(root);
  const limits = { ...pluginLimits };
  const refused = async () => {
    try { await registry.previewGit({ url: work }, 'owner'); }
    catch (error) {
      assert.ok(error instanceof AgentPluginError && error.code === 'invalid', String(error));
      return error.reason!;
    }
    assert.fail('Expected the Git source to be refused');
  };
  try {
    // The messages name the commit: they come from the tree listing, before any file is checked out.
    pluginLimits.files = 5;
    assert.match(await refused(), /^The plugin has more than 5 files \(Git commit [0-9a-f]{12}\)$/);
    Object.assign(pluginLimits, limits, { totalBytes: 1024 });
    assert.match(await refused(), /^The plugin is larger than 0\.0009765625 MiB \(Git commit [0-9a-f]{12}\)$/);
    Object.assign(pluginLimits, limits);
    assert.equal((await registry.previewGit({ url: work }, 'owner')).name, 'synthetic-notes');
    // The Git checkout is gone; what stays is the one staged copy the preview installs from (DECISIONS 2026-12-10).
    const staging = readdirSync(join(root, 'agent-plugins', '.staging'));
    assert.deepEqual(staging.filter(name => !name.startsWith('preview-')), []);
    assert.equal(staging.length, 1);
  } finally {
    Object.assign(pluginLimits, limits);
    registry.close();
    store.close();
  }
});
