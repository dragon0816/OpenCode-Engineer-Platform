import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { projectSecretTarget } from '../../apps/adapter/src/runs/secret-entry.ts';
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

test('the paired Chromium project terminal preserves output and copies selection to an unsent draft', {
  skip: process.platform !== 'win32',
}, async t => {
  const root = dataDirectory();
  const fixture = guardedFixtureDirectory('oep-terminal-browser-');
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
    const browser = await chromium(join(root, 'terminal-browser'));
    try {
      const get = (selector: string) => 'document.querySelector(' + JSON.stringify(selector) + ')';
      const click = (selector: string) => browser.evaluate(get(selector) + '.click()');
      const visible = (selector: string) => browser.ready(get(selector) + '?.checkVisibility()');
      const post = <T>(path: string, value: object) => browser.evaluate<{ status: number; result: T }>(`(async () => {
        const { csrf } = await (await fetch('/api/bootstrap')).json();
        const response = await fetch(${JSON.stringify(path)}, { method: 'POST',
          headers: { 'content-type': 'application/json', 'x-oep-csrf': csrf }, body: ${JSON.stringify(JSON.stringify(value))} });
        return { status: response.status, result: await response.json() };
      })()`);
      await browser.command('Page.navigate', { url: adapter.pairURL() });
      await browser.ready("!!document.querySelector('[data-agent=main]')");
      assert.equal(await browser.evaluate("document.querySelector('#composer-tabs').hidden"), true);
      const revision = await browser.evaluate<number>("fetch('/api/bootstrap').then(r => r.json()).then(({ csrf }) => fetch('/api/agents',{headers:{'x-oep-csrf':csrf}})).then(r => r.json()).then(data => data.revision)");
      const project = await post<{ agent: { id: string } }>('/api/agents', { revision, name: 'Synthetic terminal project',
        projectFolder: { path: workspace, classification: 'unclassified', confirm: true } });
      assert.equal(project.status, 201);
      const projectSelector = '[data-project-agent="' + project.result.agent.id + '"] .project-rail-open';
      const secretValue = 'synthetic-' + randomUUID();
      secrets.set(projectSecretTarget(project.result.agent.id, 'SYNTHETIC_TOKEN'), secretValue);
      for (const locale of ['zh-TW', 'en']) for (const width of [390, 1440]) {
        await t.test(locale + ' at ' + width + ' px', async () => {
          await browser.command('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
          await browser.evaluate(`localStorage.setItem('oep.locale', ${JSON.stringify(locale)}); location.reload()`);
          await browser.ready(`document.documentElement.lang === ${JSON.stringify(locale)} && ${get(projectSelector)}`);
          await click(projectSelector);
          await visible('#composer-terminal-tab');
          await browser.ready("document.querySelector('#prompt').disabled === false");
          assert.equal(await browser.evaluate(get('#composer-terminal-tab') + '.textContent'), locale === 'en' ? 'Terminal' : '終端機');
          await browser.evaluate(`(() => {
            const fetchOriginal = window.fetch;
            window.syntheticTurnRequests = 0;
            window.fetch = (input, ...options) => {
              if (typeof input === 'string' && input.endsWith('/turns')) window.syntheticTurnRequests++;
              return fetchOriginal(input, ...options);
            };
          })()`);
          const toggle = async () => {
            await browser.command('Input.dispatchKeyEvent', { type: 'keyDown', key: '`', code: 'Backquote', modifiers: 2, windowsVirtualKeyCode: 192 });
            await browser.command('Input.dispatchKeyEvent', { type: 'keyUp', key: '`', code: 'Backquote', modifiers: 2, windowsVirtualKeyCode: 192 });
          };
          await toggle();
          await visible('.terminal-display .xterm');
          await browser.ready(`${screen}.some(line => line.startsWith('PS '))`);
          assert.equal(await browser.evaluate("document.activeElement.classList.contains('xterm-helper-textarea')"), true);
          const geometry = await browser.evaluate<{ right: number; width: number; scroll: number; viewport: number }>(`(() => {
            const rect = document.querySelector('.terminal-display:not([hidden])').getBoundingClientRect();
            return { right: rect.right, width: rect.width, scroll: document.documentElement.scrollWidth, viewport: window.innerWidth };
          })()`);
          assert.ok(geometry.width > 0 && geometry.right <= geometry.viewport && geometry.scroll <= geometry.viewport, JSON.stringify(geometry));
          const marker = 'OEP-' + randomUUID().slice(0, 8);
          const command = "[Console]::WriteLine(('PW'+'D=') + (Get-Location).Path); " +
            "[Console]::WriteLine(('SH'+'ELL=') + $PID); [Console]::WriteLine(('SEC'+'LEN=') + $env:SYNTHETIC_TOKEN.Length); " +
            "[Console]::WriteLine(('OEP'+'" + marker.slice(3) + "'))";
          await browser.evaluate(`(() => {
            const clipboardData = new DataTransfer();
            clipboardData.setData('text/plain', ${JSON.stringify(command)});
            document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
          })()`);
          await browser.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
          await browser.command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
          await browser.ready(`${screen}.includes(${JSON.stringify(marker)})`);
          const lines = await browser.evaluate<string[]>(screen);
          assert.ok(lines.join('').includes('PWD=' + workspace), JSON.stringify(lines));
          // The project's saved secret reaches its shell as an environment variable.
          assert.ok(lines.join('').includes('SECLEN=' + secretValue.length), JSON.stringify(lines));
          const pid = Number(lines.join('').match(/SHELL=(\d+)/)?.[1]);
          assert.ok(Number.isSafeInteger(pid) && pid > 0 && alive(pid));
          pids.add(pid);
          await toggle();
          await visible('#composer');
          assert.equal(await browser.evaluate('document.activeElement.id'), 'prompt');
          await click('#composer-terminal-tab');
          await browser.ready(`${screen}.includes(${JSON.stringify(marker)})`);
          const point = await browser.evaluate<{ x: number; y: number }>(`(() => {
            const row = [...document.querySelectorAll('.terminal-display:not([hidden]) .xterm-rows > div')]
              .find(row => row.textContent.trimEnd() === ${JSON.stringify(marker)});
            const range = document.createRange();
            range.selectNodeContents(row);
            const rect = range.getBoundingClientRect();
            return { x: rect.left + 5, y: rect.top + rect.height / 2 };
          })()`);
          for (const type of ['mousePressed', 'mouseReleased']) {
            await browser.command('Input.dispatchMouseEvent', { ...point, type, button: 'left', clickCount: 3 });
          }
          await browser.ready("!document.querySelector('#terminal-send-to-chat').disabled");
          assert.equal(await browser.evaluate(get('#terminal-send-to-chat') + '.textContent'),
            locale === 'en' ? 'Send to chat' : '傳送到對話');
          await click('#terminal-send-to-chat');
          await visible('#composer');
          assert.equal(await browser.evaluate("document.querySelector('#prompt').value.trim()"), marker);
          assert.equal(await browser.evaluate('window.syntheticTurnRequests'), 0);
          assert.equal(await browser.evaluate("document.querySelectorAll('#messages [data-id]').length"), 0);
          await click('#composer-terminal-tab');
          await click('#terminal-close');
          await browser.ready("document.querySelectorAll('#terminal-tabs > button').length === 0");
          await until(async () => !alive(pid) || undefined);
        });
      }
    } finally { await browser.close(); }
  } finally {
    await adapter.close();
    for (const pid of pids) assert.equal(alive(pid), false, 'a terminal shell survived the test');
  }
});
