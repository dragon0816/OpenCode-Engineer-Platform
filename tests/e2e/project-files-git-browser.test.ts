import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { syntheticProjectGit } from '../fixtures/project-file-git.ts';
import { chromium } from './chromium.ts';
import { dataDirectory } from './test-data.ts';

test('Chromium refreshes project files after terminal and external writes and shows a read-only Git diff', {
  skip: process.platform !== 'win32', timeout: 180_000,
}, async t => {
  const data = dataDirectory();
  const scratch = resolve('.phase0/tmp');
  mkdirSync(scratch, { recursive: true });
  const root = mkdtempSync(join(scratch, 'oep-files-git-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const shots = resolve('.phase0/project-files-git');
  mkdirSync(shots, { recursive: true });
  const git = syntheticProjectGit(root);
  git('config', 'core.autocrlf', 'false');
  const file = '量測 notes.txt';
  const middle = Array.from({ length: 14 }, (_, i) => 'Context line ' + (i + 1)).join('\n');
  const oldText = 'return old_value\n' + middle + '\nprint(old_value)\n';
  const newText = 'return new_value\n' + middle + '\nprint(new_value)\n';
  mkdirSync(join(root, 'retired'));
  mkdirSync(join(root, 'dist'));
  writeFileSync(join(root, '.gitignore'), '*.ignored\n');
  writeFileSync(join(root, 'retired/deleted.txt'), 'Deleted line one\nDeleted line two\n');
  writeFileSync(join(root, 'clean.txt'), 'Clean file\n');
  writeFileSync(join(root, 'endings.txt'), 'same lines\n');
  writeFileSync(join(root, file), oldText);
  git('add', '.');
  git('commit', '-qm', 'Commit fixture');
  writeFileSync(join(root, file), newText);
  writeFileSync(join(root, 'added.txt'), '<img src=x onerror=alert(1)>\n' + 's'.repeat(380) + '\n');
  git('add', 'added.txt');
  writeFileSync(join(root, 'binary.bin'), Buffer.from([0, 255, 1]));
  writeFileSync(join(root, 'legacy.txt'), Buffer.from('Café\n', 'latin1'));
  writeFileSync(join(root, 'endings.txt'), 'same lines\r\n');
  writeFileSync(join(root, 'local.ignored'), 'Ignored fixture\n');
  rmSync(join(root, 'retired/deleted.txt'));
  rmdirSync(join(root, 'retired'));

  const alias = 'synthetic-file-browser';
  const runtime = {
    root: data, version: '2.3.2', alias, aliases: [alias], builtInAliases: [alias],
    credentialsConfigured: true, gatewayCursor: () => 0, gatewaySince: () => [],
    aliasHealth: () => [{ alias, healthy: true }], checkAliases: async () => true,
    redact: (value: string) => value, endpoint: { request: async () => new Response(null, { status: 503 }) },
    client: { session: { create: async (profile: object) => ({ ...profile, id: randomUUID() }) },
      message: { list: async () => ({ data: [] }) } },
  } as unknown as Runtime;
  const projectSecretStore = { read: () => undefined, list: () => [], write() {}, remove() {} };
  const adapter = await startAdapter(data, runtime, () => {}, false, undefined, undefined, undefined, undefined, undefined,
    { projectSecretStore });
  try {
    const page = await chromium(join(data, 'chromium'));
    try {
      const openURL = adapter.pairURL();
      await page.command('Page.navigate', { url: openURL });
      await page.command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
      const query = (selector: string) => 'document.querySelector(' + JSON.stringify(selector) + ')';
      const wait = (selector: string, timeout = 16_000) => page.ready(query(selector) + '?.checkVisibility()', timeout);
      const click = (selector: string) => page.evaluate(query(selector) + '.click()');
      await wait('[data-agent="main"]');
      const project = await page.evaluate<string>(`(async () => {
        const { request } = await import('/api.js');
        const { revision } = await request('/api/agents');
        const { agent } = await request('/api/agents', { data: { revision, name: 'Synthetic Git project',
          projectFolder: { path: ${JSON.stringify(root)}, classification: 'public', confirm: true } } });
        const workspace = agent.workspaces.find(item => item.isDefault);
        await request('/api/agents/' + agent.id + '/workspaces/' + workspace.id + '/sessions', { data: {} });
        return agent.id;
      })()`);
      const projectLink = `[data-project-agent="${project}"] .project-rail-open`;
      await page.evaluate("document.documentElement.dataset.beforeFixtureReload = 'true'");
      await page.command('Page.reload');
      await page.ready("!document.documentElement.dataset.beforeFixtureReload && " + query(projectLink) +
        "?.checkVisibility() && document.querySelector('#new-session')?.disabled === false", 24_000);
      await click(projectLink);
      await wait('#toggle-project-files');
      await click('#toggle-project-files');

      const treeRow = (path: string) => `[data-project-path=${JSON.stringify(path)}] > .project-tree-line`;
      const marks = (path: string, mark: string) => treeRow(path) + `[data-git="${mark}"]`;
      const panel = '.project-view:not([hidden])';
      const diffToggle = panel + ' .project-diff-toggle';
      const removed = panel + ' .project-diff-row[data-change="removed"]';
      const added = panel + ' .project-diff-row[data-change="added"]';
      const openTree = () => page.evaluate(`[...document.querySelectorAll('#panel-tabs [role=tab]')].find(tab =>
        ['Project files', '專案檔案'].includes(tab.textContent)).click()`);
      const openFile = async (path: string) => { await wait(treeRow(path)); await click(treeRow(path)); };
      const capture = async (name: string) => {
        const { data } = await page.command<{ data: string }>('Page.captureScreenshot', { format: 'png', fromSurface: true });
        writeFileSync(join(shots, name + '.png'), Buffer.from(data, 'base64'));
      };
      await page.evaluate(`(() => {
        const splitter = document.querySelector('#panel-splitter');
        for (let i = 0; i < 5; i++) splitter.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }));
      })()`);
      assert.equal(await page.evaluate("document.querySelector('#refresh-project-files, .project-explorer-toolbar button')"), null);
      await wait('.project-explorer-toolbar input[type="checkbox"]');
      const hideNoise = '.project-explorer-toolbar input';
      assert.equal(await page.evaluate(query(treeRow('dist'))), null);
      await click(hideNoise);
      await wait(treeRow('dist'));
      await click(treeRow('dist'));
      writeFileSync(join(root, 'dist/generated.txt'), 'Synthetic generated file\n');
      await wait(marks('dist/generated.txt', 'U'));
      await click(hideNoise);
      await page.ready('!' + query(treeRow('dist')));
      await wait(marks(file, 'M'));
      await wait(marks('added.txt', 'A'));
      await wait(marks('retired', 'folder'));
      await click(treeRow('retired'));
      await wait(marks('retired/deleted.txt', 'D'));
      assert.equal(await page.evaluate(query(treeRow('local.ignored')) + '.dataset.git'), undefined);
      assert.equal(await page.evaluate(query(treeRow('clean.txt')) + '.dataset.git'), undefined);
      for (const [path, mark] of [[file, 'M'], ['added.txt', 'A'], ['retired/deleted.txt', 'D']]) {
        assert.equal(await page.evaluate(query(marks(path, mark) + ' .project-file-marker') + '.textContent'), mark);
      }

      // The terminal pane and file tree stay open together. The tree must update without any click on it.
      await wait('#composer-terminal-tab');
      await click('#composer-terminal-tab');
      await page.ready("[...document.querySelectorAll('.terminal-display:not([hidden]) .xterm-rows > div')].some(row => row.textContent.startsWith('PS '))");
      await page.evaluate(`(() => {
        const clipboardData = new DataTransfer();
        clipboardData.setData('text/plain', "[IO.File]::WriteAllText((Join-Path $PWD 'terminal-created.txt'), 'Synthetic terminal write')");
        document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
      })()`);
      await page.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
      await page.command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
      await wait(marks('terminal-created.txt', 'U'), 28_000);
      await click('#composer-chat-tab');
      writeFileSync(join(root, 'outside-program.txt'), 'Synthetic external write\n');
      await wait(marks('outside-program.txt', 'U'));
      rmSync(join(root, 'outside-program.txt'));
      await page.ready('!' + query(treeRow('outside-program.txt')));
      assert.equal(await page.evaluate(query('[data-project-path="retired"]') + '.getAttribute("aria-expanded")'), 'true');

      // Changing an already modified file must refresh its open contents even with the tree tab closed.
      await openFile(file);
      await wait(panel + ' .project-source');
      await page.evaluate(`[...document.querySelectorAll('#panel-tabs [role=tab]')].find(tab =>
        ['Project files', '專案檔案'].includes(tab.textContent)).parentElement.querySelector('.close-tab').click()`);
      const liveText = newText.replaceAll('new_value', 'live_value');
      writeFileSync(join(root, file), liveText);
      await page.ready(query(panel + ' .project-source') + '?.textContent === ' + JSON.stringify(liveText));
      await click(diffToggle);
      await page.ready(query(added + ' mark') + '?.textContent === "live_value"');
      writeFileSync(join(root, file), newText);
      await page.ready(query(added + ' mark') + '?.textContent === "new_value"');
      await click(diffToggle);
      await wait(panel + ' .project-source');
      await click('#toggle-project-files');
      await wait(treeRow('retired'));
      await click(treeRow('retired'));
      await wait(marks('retired/deleted.txt', 'D'));

      const labels = { en: { diff: 'Diff', context: '8 unmodified lines' }, 'zh-TW': { diff: '差異', context: '8 行未變更' } };
      for (const [locale, label] of Object.entries(labels)) {
        await page.evaluate(`import('/i18n.js').then(({ setLocale }) => setLocale(${JSON.stringify(locale)}))`);
        for (const theme of ['light', 'dark']) {
          await page.evaluate(`document.documentElement.dataset.theme = '${theme}'`);
          await openTree();
          const colors = await page.evaluate<string[]>(`['A', 'M', 'D'].map(mark =>
            getComputedStyle(document.querySelector('.project-tree-line[data-git="' + mark + '"] .project-tree-name')).color)`);
          assert.equal(new Set(colors).size, 3);
          assert.equal(await page.evaluate('getComputedStyle(' +
            query(marks('retired/deleted.txt', 'D') + ' .project-tree-name') + ').textDecorationLine'), 'line-through');
          await capture(`tree-${locale}-${theme}`);
          await openFile(file);
          await wait(panel + ' .project-source');
          assert.equal(await page.evaluate(query(diffToggle) + '.textContent'), label.diff);
          await click(diffToggle);
          await wait(added + ' mark');
          assert.equal(await page.evaluate(query(added + ' mark') + '.textContent'), 'new_value');
          assert.equal(await page.evaluate(query(removed + ' mark') + '.textContent'), 'old_value');
          assert.equal(await page.evaluate(query(panel + ' .project-diff-totals') + '.textContent'), '+2 −2');
          assert.equal(await page.evaluate(query(panel + ' .project-diff-context > summary') + '.textContent'), label.context);
          assert.notEqual(await page.evaluate('getComputedStyle(' + query(added) + ').backgroundColor'),
            await page.evaluate('getComputedStyle(' + query(removed) + ').backgroundColor'));
          await capture(`diff-${locale}-${theme}`);
          await click(panel + ' .project-diff-context > summary');
          await wait(panel + ' .project-diff-context[open] code');
          await click(diffToggle);
          await wait(panel + ' .project-source');
        }
      }
      await page.command('Browser.grantPermissions', { origin: new URL(openURL).origin,
        permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
      await openTree();
      await openFile('added.txt');
      await click(diffToggle);
      await wait(added);
      assert.equal(await page.evaluate(query(added + ' code') + '.textContent'), '<img src=x onerror=alert(1)>');
      assert.equal(await page.evaluate(query(added + ' img')), null);
      assert.equal(await page.evaluate(`(() => {
        const line = document.querySelectorAll(${JSON.stringify(added + ' code')})[1];
        return line.clientHeight > 2 * parseFloat(getComputedStyle(line).lineHeight) && line.scrollWidth <= line.clientWidth;
      })()`), true);
      await click(panel + ' .project-diff-copy');
      await page.ready("navigator.clipboard.readText().then(value => value === 'added.txt')");
      await openTree();
      await openFile('retired/deleted.txt');
      await click(diffToggle);
      await wait(removed);
      assert.equal(await page.evaluate(query(removed + ' code') + '.textContent'), 'Deleted line one');
      await openTree();
      await openFile('binary.bin');
      await click(diffToggle);
      await wait(panel + ' .project-diff-note');
      assert.match(await page.evaluate<string>(query(panel + ' .project-diff-note') + '.textContent'), /二進位/);
      for (const [name, expected] of [['legacy.txt', '此檔案不是 UTF-8 文字。'], ['endings.txt', '只有換行符號不同。']]) {
        await openTree();
        await openFile(name);
        await click(diffToggle);
        await wait(panel + ' .project-diff-note');
        assert.equal(await page.evaluate(query(panel + ' .project-diff-note') + '.textContent'), expected);
      }
      await openTree();
      await openFile('clean.txt');
      await wait(panel + ' .project-source');
      assert.equal(await page.evaluate(query(diffToggle) + '.checkVisibility()'), false);
      await openTree();
      git('add', '-A');
      git('commit', '-qm', 'Commit remaining synthetic changes');
      await page.ready('!' + query(treeRow('retired')) + ' && !' + query(marks(file, 'M')));
    } finally { await page.close(); }
  } finally { await adapter.close(); }
});
