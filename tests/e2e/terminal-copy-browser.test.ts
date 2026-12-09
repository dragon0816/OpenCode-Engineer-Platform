import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { until } from '../../scripts/phase0/probe-http.ts';
import { guardedFixtureDirectory } from '../project-test-directory.ts';
import { chromium } from './chromium.ts';
import { dataDirectory } from './test-data.ts';

const screen = "Array.from(document.querySelectorAll('.terminal-display:not([hidden]) .xterm-rows > div'), row => row.textContent.trimEnd())";

function alive(pid: number) {
  try { process.kill(pid, 0); return true; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
    throw error;
  }
}

test('the project terminal copies plain text by selection, keys, menu and Copy all, and Ctrl+C still interrupts', {
  skip: process.platform !== 'win32',
}, async t => {
  const root = dataDirectory();
  const fixture = guardedFixtureDirectory('oep-terminal-copy-');
  t.after(() => rmSync(fixture, { recursive: true, force: true }));
  const workspace = join(fixture, 'project');
  mkdirSync(workspace);
  const runtime = {
    root, version: '2.3.2', alias: 'synthetic-terminal', gatewayCursor: () => 0, gatewaySince: () => [],
    aliases: ['synthetic-terminal'], builtInAliases: ['synthetic-terminal'], credentialsConfigured: true,
    aliasHealth: () => [{ alias: 'synthetic-terminal', healthy: true }],
    checkAliases: async () => true, setTurnBoundary: () => undefined, redact: (value: string) => value,
    endpoint: { request: async () => new Response(null, { status: 503 }) },
    client: {
      session: { create: async (profile: object) => ({ ...profile, id: randomUUID() }) },
      message: { list: async () => ({ data: [] }) },
    },
  } as unknown as Runtime;
  // Keep the real Windows Credential Manager out of the test; the terminal reads project secrets when a shell opens.
  const secrets = new Map<string, string>();
  const projectSecretStore = { read: (target: string) => secrets.get(target), write: (target: string, value: string) => { secrets.set(target, value); },
    remove: (target: string) => { secrets.delete(target); }, list: (prefix: string) => [...secrets.keys()].filter(target => target.startsWith(prefix)) };
  const adapter = await startAdapter(root, runtime, () => {}, false, undefined, undefined, undefined, undefined, undefined, { projectSecretStore });
  const pids = new Set<number>();
  try {
    const browser = await chromium(join(root, 'terminal-copy-browser'));
    try {
      const get = (selector: string) => 'document.querySelector(' + JSON.stringify(selector) + ')';
      const click = (selector: string) => browser.evaluate(get(selector) + '.click()');
      const text = (selector: string) => browser.evaluate<string>(get(selector) + '.textContent');
      const post = <T>(path: string, value: object, timeout?: number) => browser.evaluate<{ status: number; result: T }>(`(async () => {
        const { csrf } = await (await fetch('/api/bootstrap')).json();
        const response = await fetch(${JSON.stringify(path)}, { method: 'POST',
          headers: { 'content-type': 'application/json', 'x-oep-csrf': csrf }, body: ${JSON.stringify(JSON.stringify(value))} });
        return { status: response.status, result: await response.json() };
      })()`, timeout === undefined ? undefined : AbortSignal.timeout(timeout));
      await browser.command('Page.navigate', { url: adapter.pairURL() });
      await browser.ready("!!document.querySelector('[data-agent=main]')");
      const revision = await browser.evaluate<number>("fetch('/api/bootstrap').then(r => r.json()).then(({ csrf }) => fetch('/api/agents',{headers:{'x-oep-csrf':csrf}})).then(r => r.json()).then(data => data.revision)");
      // Binding the folder starts Windows PowerShell and Python several times; wait for OEP's answer, not the default.
      const project = await post<{ agent: { id: string } }>('/api/agents', { revision, name: 'Synthetic terminal copy project',
        projectFolder: { path: workspace, classification: 'unclassified', confirm: true } }, 60_000);
      assert.equal(project.status, 201);
      const projectSelector = '[data-project-agent="' + project.result.agent.id + '"] .project-rail-open';
      await browser.command('Browser.grantPermissions', { origin: new URL(adapter.pairURL()).origin,
        permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
      await browser.command('Emulation.setFocusEmulationEnabled', { enabled: true });
      await browser.command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
      const reload = async (locale: string) => {
        await browser.evaluate(`localStorage.setItem('oep.locale', ${JSON.stringify(locale)}); location.reload()`);
        await browser.ready(`document.documentElement.lang === ${JSON.stringify(locale)} && ${get(projectSelector)}`);
      };
      const key = async (keyName: string, code: string, keyCode: number, modifiers = 0) => {
        for (const type of ['keyDown', 'keyUp']) {
          await browser.command('Input.dispatchKeyEvent', { type, key: keyName, code, windowsVirtualKeyCode: keyCode, modifiers });
        }
      };
      const enter = () => key('Enter', 'Enter', 13);
      // Control is modifier 2 and Shift 8 in the DevTools protocol.
      const ctrlC = (shift = false) => key(shift ? 'C' : 'c', 'KeyC', 67, shift ? 10 : 2);
      const focusTerminal = () => browser.evaluate("document.querySelector('.terminal-display:not([hidden]) .xterm-helper-textarea').focus()");
      const type = async (value: string) => {
        await focusTerminal();
        await browser.command('Input.insertText', { text: value });
      };
      const clipboard = () => browser.evaluate<string>('navigator.clipboard.readText()').then(value => value.replace(/\r\n/g, '\n'));
      const clearClipboard = () => browser.evaluate("navigator.clipboard.writeText('')");
      const hasSelection = () => browser.evaluate<boolean>("!document.querySelector('#terminal-send-to-chat').disabled");
      const rowPoint = (row: string) => browser.evaluate<{ x: number; y: number }>(`(() => {
        const row = [...document.querySelectorAll('.terminal-display:not([hidden]) .xterm-rows > div')]
          .find(row => row.textContent.trimEnd() === ${JSON.stringify(row)});
        const range = document.createRange();
        range.selectNodeContents(row);
        const rect = range.getBoundingClientRect();
        return { x: rect.left + 5, y: rect.top + rect.height / 2 };
      })()`);
      const mouse = async (point: { x: number; y: number }, button: 'left' | 'right', clickCount: number) => {
        for (const type of ['mousePressed', 'mouseReleased']) {
          await browser.command('Input.dispatchMouseEvent', { ...point, type, button, clickCount });
        }
      };

      // Labels in both languages.
      for (const [locale, labels] of [['en', ['Copy all', 'Copy', 'Select all']], ['zh-TW', ['複製全部', '複製', '全選']]] as const) {
        await reload(locale);
        await click(projectSelector);
        await browser.ready(get('#composer-terminal-tab') + '?.checkVisibility()');
        assert.equal(await text('#terminal-copy-all'), labels[0]);
        assert.equal(await text('#terminal-menu-copy'), labels[1]);
        assert.equal(await text('#terminal-menu-select-all'), labels[2]);
        assert.equal(await text('#terminal-menu-copy-all'), labels[0]);
        assert.equal(await browser.evaluate(get('#terminal-menu') + '.getAttribute("role")'), 'menu');
        assert.equal(await browser.evaluate(get('#terminal-menu') + '.getAttribute("aria-label")'), locale === 'en' ? 'Terminal text' : '終端機文字');
      }

      // The page is now in Traditional Chinese.
      await click('#composer-terminal-tab');
      await browser.ready(`${screen}.some(line => line.startsWith('PS '))`);
      assert.equal(await browser.evaluate(get('#terminal-copy-all') + '.disabled'), false);
      await browser.evaluate(`(() => {
        const fetchOriginal = window.fetch;
        window.syntheticInputs = [];
        window.fetch = (input, ...options) => {
          if (typeof input === 'string' && input.endsWith('/input')) window.syntheticInputs.push(JSON.parse(options[0].body).text);
          return fetchOriginal(input, ...options);
        };
      })()`);
      // The shell asks for focus reports, so xterm sends ESC [ I and ESC [ O whenever focus enters or leaves the terminal
      // (the menu and the buttons take focus, as every button did before). Everything else counts as input.
      const inputs = () => browser.evaluate<string[]>("window.syntheticInputs.filter(text => text !== '\x1b[I' && text !== '\x1b[O')");

      // Synthetic output: a colored line padded with spaces, a line longer than the terminal is wide, and an end marker.
      // The markers are built from parts so the typed command line never shows them.
      const long = 'LONG-' + 'x'.repeat(260) + '-TAIL';
      const command = "[Console]::WriteLine([char]27 + '[32m' + 'COPY-' + 'GREEN' + [char]27 + '[0m' + '     '); " +
        "[Console]::WriteLine('LONG-' + ('x' * 260) + '-TAIL'); [Console]::WriteLine('COPY-' + 'END'); $PID";
      // Paste keeps working: the command arrives as one bracketed paste.
      await browser.evaluate(`(() => {
        const clipboardData = new DataTransfer();
        clipboardData.setData('text/plain', ${JSON.stringify(command)});
        document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
      })()`);
      await enter();
      await browser.ready(`${screen}.includes('COPY-END')`);
      const lines = await browser.evaluate<string[]>(screen);
      const pid = Number(lines[lines.indexOf('COPY-END') + 1]);
      assert.ok(Number.isSafeInteger(pid) && pid > 0 && alive(pid), JSON.stringify(lines));
      pids.add(pid);
      const sent = (await inputs()).length;

      // Mouse selection, then Ctrl+C: the selection is copied as plain text and cleared, and nothing reaches the shell.
      await clearClipboard();
      await mouse(await rowPoint('COPY-GREEN'), 'left', 3);
      await browser.ready("!document.querySelector('#terminal-send-to-chat').disabled");
      // The selection is drawn on the screen.
      await browser.ready("document.querySelectorAll('.terminal-display:not([hidden]) .xterm-selection div').length > 0");
      await ctrlC();
      await until(async () => (await clipboard()) === 'COPY-GREEN' || undefined);
      await browser.ready("document.querySelector('#terminal-send-to-chat').disabled");
      assert.equal((await inputs()).length, sent, 'a copy sends nothing to the shell');

      // Ctrl+Shift+C copies and keeps the selection.
      await clearClipboard();
      await mouse(await rowPoint('COPY-END'), 'left', 3);
      await browser.ready("!document.querySelector('#terminal-send-to-chat').disabled");
      await ctrlC(true);
      await until(async () => (await clipboard()) === 'COPY-END' || undefined);
      assert.equal(await hasSelection(), true);
      assert.equal((await inputs()).length, sent);

      // Right-click shows the menu; its Copy copies the selection and the menu closes.
      await clearClipboard();
      await mouse(await rowPoint('COPY-GREEN'), 'left', 3);
      await browser.ready("!document.querySelector('#terminal-send-to-chat').disabled");
      await mouse(await rowPoint('COPY-GREEN'), 'right', 1);
      await browser.ready("!document.querySelector('#terminal-menu').hidden");
      assert.equal(await browser.evaluate('document.activeElement.id'), 'terminal-menu-copy');
      assert.equal(await browser.evaluate(get('#terminal-menu-copy') + '.disabled'), false);
      await click('#terminal-menu-copy');
      await until(async () => (await clipboard()) === 'COPY-GREEN' || undefined);
      assert.equal(await browser.evaluate(get('#terminal-menu') + '.hidden'), true);
      assert.equal(await browser.evaluate("document.activeElement.classList.contains('xterm-helper-textarea')"), true);

      // Escape closes the menu and returns to the terminal. Select all selects the terminal's text.
      await mouse(await rowPoint('COPY-END'), 'left', 1);
      await browser.ready("document.querySelector('#terminal-send-to-chat').disabled");
      await mouse(await rowPoint('COPY-END'), 'right', 1);
      await browser.ready("!document.querySelector('#terminal-menu').hidden");
      // Without a selection the menu's Copy is unavailable and focus starts on Select all.
      assert.equal(await browser.evaluate(get('#terminal-menu-copy') + '.disabled'), true);
      assert.equal(await browser.evaluate('document.activeElement.id'), 'terminal-menu-select-all');
      await key('Escape', 'Escape', 27);
      await browser.ready("document.querySelector('#terminal-menu').hidden");
      assert.equal(await browser.evaluate("document.activeElement.classList.contains('xterm-helper-textarea')"), true);
      await mouse(await rowPoint('COPY-END'), 'right', 1);
      await browser.ready("!document.querySelector('#terminal-menu').hidden");
      await click('#terminal-menu-select-all');
      await browser.ready("!document.querySelector('#terminal-send-to-chat').disabled");

      // Copy all from the menu and from the button: plain text of the whole buffer, long lines whole, no padding.
      const checkAll = (value: string) => {
        const copied = value.split('\n');
        assert.ok(copied.includes('COPY-GREEN'), value);
        assert.ok(copied.includes(long), 'a wrapped line copies as one line');
        assert.ok(copied.includes('COPY-END'), value);
        assert.ok(copied.some(line => line.startsWith('PS ')), value);
        assert.ok(copied.indexOf('COPY-GREEN') < copied.indexOf(long) && copied.indexOf(long) < copied.indexOf('COPY-END'));
        assert.equal(value.includes('\x1b'), false, 'no terminal color codes');
        assert.equal(copied.some(line => line !== line.trimEnd()), false, 'no trailing padding');
        assert.equal(value.endsWith('\n'), false);
      };
      await clearClipboard();
      await mouse(await rowPoint('COPY-END'), 'right', 1);
      await browser.ready("!document.querySelector('#terminal-menu').hidden");
      await click('#terminal-menu-copy-all');
      await until(async () => (await clipboard()) || undefined);
      checkAll(await clipboard());
      await clearClipboard();
      // The button works from the keyboard.
      await browser.evaluate(get('#terminal-copy-all') + '.focus()');
      await browser.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
      await browser.command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
      await browser.ready(`${get('#terminal-copy-all')}.textContent === '已複製'`);
      assert.equal(await text('#terminal-status'), '已複製');
      checkAll(await clipboard());
      await browser.ready(`${get('#terminal-copy-all')}.textContent === '複製全部'`);
      assert.deepEqual((await inputs()).slice(sent), [], 'copying sends nothing to the shell');

      // A refused clipboard is reported.
      await browser.evaluate(`(() => {
        window.syntheticWriteText = navigator.clipboard.writeText;
        window.syntheticExecCommand = document.execCommand;
        navigator.clipboard.writeText = () => Promise.reject(new DOMException('Write permission denied.', 'NotAllowedError'));
        document.execCommand = () => false;
      })()`);
      await click('#terminal-copy-all');
      await browser.ready(`${get('#terminal-status')}.textContent.startsWith('無法複製終端機文字')`);
      assert.equal(await text('#terminal-copy-all'), '複製全部');
      await browser.evaluate('navigator.clipboard.writeText = window.syntheticWriteText; document.execCommand = window.syntheticExecCommand');

      // Ctrl+C with no selection still interrupts the shell's command.
      await mouse(await rowPoint('COPY-END'), 'left', 1);
      await browser.ready("document.querySelector('#terminal-send-to-chat').disabled");
      await type("while ($true) { [Console]::WriteLine('TICK-' + 'TOCK'); Start-Sleep -Milliseconds 300 }");
      await enter();
      await browser.ready(`${screen}.includes('TICK-TOCK')`, 30_000);
      await clearClipboard();
      await focusTerminal();
      await ctrlC();
      await browser.ready("window.syntheticInputs.includes('\\x03')");
      // The loop ends and the prompt comes back.
      await browser.ready(`(rows => rows.filter(Boolean).at(-1)?.startsWith('PS '))(${screen})`, 30_000);
      const ticks = await browser.evaluate<number>(`${screen}.filter(line => line === 'TICK-TOCK').length`);
      await new Promise(resolve => setTimeout(resolve, 1_000));
      assert.equal(await browser.evaluate<number>(`${screen}.filter(line => line === 'TICK-TOCK').length`), ticks);
      assert.equal(await clipboard(), '', 'an interrupt copies nothing');

      await click('#terminal-close');
      await browser.ready("document.querySelectorAll('#terminal-tabs > button').length === 0");
      await until(async () => !alive(pid) || undefined);
    } finally { await browser.close(); }
  } finally {
    await adapter.close();
    for (const pid of pids) assert.equal(alive(pid), false, 'a terminal shell survived the test');
  }
});
