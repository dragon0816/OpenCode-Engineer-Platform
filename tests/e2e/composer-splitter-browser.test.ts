import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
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

// A colleague asked to drag the line between the transcript and the message box (or terminal) to share the height.
test('the divider between the transcript and the composer or terminal resizes by mouse and keys, persists and refits the terminal', {
  skip: process.platform !== 'win32', timeout: 300_000,
}, async t => {
  const root = dataDirectory();
  const fixture = guardedFixtureDirectory('oep-composer-splitter-');
  t.after(() => rmSync(fixture, { recursive: true, force: true }));
  const workspace = join(fixture, 'project');
  mkdirSync(workspace);
  const runtime = {
    root, version: '2.3.2', alias: 'synthetic-splitter', gatewayCursor: () => 0, gatewaySince: () => [],
    aliases: ['synthetic-splitter'], builtInAliases: ['synthetic-splitter'], credentialsConfigured: true,
    aliasHealth: () => [{ alias: 'synthetic-splitter', healthy: true }],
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
    const browser = await chromium(join(root, 'composer-splitter-browser'));
    try {
      const get = (selector: string) => 'document.querySelector(' + JSON.stringify(selector) + ')';
      const attribute = (selector: string, name: string) => browser.evaluate<string | null>(`${get(selector)}.getAttribute(${JSON.stringify(name)})`);
      const height = (selector: string) => browser.evaluate<number>(`${get(selector)}.getBoundingClientRect().height`);
      const value = async (name: 'now' | 'min' | 'max') => Number(await attribute('#composer-splitter', 'aria-value' + name));
      const stored = () => browser.evaluate<string | null>("localStorage.getItem('oep.composerHeight')");
      const sized = () => browser.evaluate<boolean>(get('#chat-view') + ".hasAttribute('data-composer-sized')");
      const near = (actual: number, expected: number, message: string) =>
        assert.ok(Math.abs(actual - expected) <= 1.5, `${message}: expected ${expected}, got ${actual}`);
      const post = <T>(path: string, body: object, timeout?: number) => browser.evaluate<{ status: number; result: T }>(`(async () => {
        const { csrf } = await (await fetch('/api/bootstrap')).json();
        const response = await fetch(${JSON.stringify(path)}, { method: 'POST',
          headers: { 'content-type': 'application/json', 'x-oep-csrf': csrf }, body: ${JSON.stringify(JSON.stringify(body))} });
        return { status: response.status, result: await response.json() };
      })()`, timeout === undefined ? undefined : AbortSignal.timeout(timeout));
      await browser.command('Page.navigate', { url: adapter.pairURL() });
      await browser.ready("!!document.querySelector('[data-agent=main]')");
      const revision = await browser.evaluate<number>("fetch('/api/bootstrap').then(r => r.json()).then(({ csrf }) => fetch('/api/agents',{headers:{'x-oep-csrf':csrf}})).then(r => r.json()).then(data => data.revision)");
      // Binding the folder starts Windows PowerShell and Python several times; wait for OEP's answer, not the default.
      const project = await post<{ agent: { id: string } }>('/api/agents', { revision, name: 'Synthetic splitter project',
        projectFolder: { path: workspace, classification: 'unclassified', confirm: true } }, 60_000);
      assert.equal(project.status, 201);
      const projectSelector = '[data-project-agent="' + project.result.agent.id + '"] .project-rail-open';
      await browser.command('Emulation.setFocusEmulationEnabled', { enabled: true });
      const viewport = (width: number, heightValue: number) =>
        browser.command('Emulation.setDeviceMetricsOverride', { width, height: heightValue, deviceScaleFactor: 1, mobile: false });
      await viewport(1440, 900);
      const openProject = async (locale: string) => {
        await browser.evaluate(`localStorage.setItem('oep.locale', ${JSON.stringify(locale)}); location.reload()`);
        await browser.ready(`document.documentElement.lang === ${JSON.stringify(locale)} && ${get(projectSelector)}`);
        await browser.evaluate(get(projectSelector) + '.click()');
        await browser.ready(get('#composer-terminal-tab') + '?.checkVisibility() && ' + get('#composer-splitter') + '.checkVisibility()');
      };
      const center = () => browser.evaluate<{ x: number; y: number }>(`(() => {
        const box = ${get('#composer-splitter')}.getBoundingClientRect();
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      })()`);
      // Real mouse input in small steps, as a person drags.
      const drag = async (by: number) => {
        const start = await center();
        await browser.command('Input.dispatchMouseEvent', { type: 'mousePressed', ...start, button: 'left', buttons: 1, clickCount: 1 });
        for (let index = 1; index <= 5; index++) {
          await browser.command('Input.dispatchMouseEvent', { type: 'mouseMoved', x: start.x, y: start.y + by * index / 5, button: 'left', buttons: 1 });
        }
        await browser.command('Input.dispatchMouseEvent', { type: 'mouseReleased', x: start.x, y: start.y + by, button: 'left', buttons: 0, clickCount: 1 });
      };
      const key = async (keyName: string, code: string, keyCode: number) => {
        for (const type of ['keyDown', 'keyUp']) {
          await browser.command('Input.dispatchKeyEvent', { type, key: keyName, code, windowsVirtualKeyCode: keyCode });
        }
      };
      const focusSplitter = () => browser.evaluate(get('#composer-splitter') + '.focus()');

      await openProject('en');
      // The divider is a labeled, focusable horizontal separator for the composer and the terminal.
      assert.equal(await attribute('#composer-splitter', 'role'), 'separator');
      assert.equal(await attribute('#composer-splitter', 'aria-orientation'), 'horizontal');
      assert.equal(await attribute('#composer-splitter', 'tabindex'), '0');
      assert.equal(await attribute('#composer-splitter', 'aria-controls'), 'composer project-terminal');
      assert.equal(await attribute('#composer-splitter', 'aria-label'), 'Resize chat and input area');
      assert.equal(await attribute('#composer-splitter', 'title'), 'Drag to resize. Double-click to restore the default height.');
      assert.equal(await browser.evaluate(`getComputedStyle(${get('#composer-splitter')}).cursor`), 'row-resize');
      // It sits between the transcript and the composer tabs.
      assert.equal(await browser.evaluate(`${get('.chat-transcript')}.getBoundingClientRect().bottom <= ${get('#composer-splitter')}.getBoundingClientRect().top + 0.5 &&
        ${get('#composer-splitter')}.getBoundingClientRect().bottom <= ${get('#composer-tabs')}.getBoundingClientRect().top + 0.5`), true);

      // Until it is moved the composer keeps its natural height, and the value reports that height.
      assert.equal(await sized(), false);
      assert.equal(await stored(), null);
      const natural = await height('#composer');
      const transcript = await height('.chat-transcript');
      near(await value('now'), natural, 'initial value');
      assert.ok(await value('min') >= 120 && await value('min') <= natural);
      near(await value('max'), natural + transcript - 120, 'maximum leaves the transcript 120 pixels');

      // Dragging up grows the composer by the distance moved; the transcript gives up the same height.
      await drag(-150);
      assert.equal(await sized(), true);
      near(await height('#composer'), natural + 150, 'composer after dragging up');
      near(await height('.chat-transcript'), transcript - 150, 'transcript after dragging up');
      near(await value('now'), natural + 150, 'value after dragging up');
      assert.equal(await stored(), String(Math.round(natural + 150)));
      // The message box takes the extra room.
      assert.ok(await height('#prompt') > 140, 'the message box grows with the composer');
      // Dragging down shrinks it again.
      await drag(100);
      near(await height('#composer'), natural + 50, 'composer after dragging down');
      assert.equal(await stored(), String(Math.round(natural + 50)));
      // Neither side disappears: dragging far beyond either end stops at the limits.
      await drag(-2000);
      near(await height('.chat-transcript'), 120, 'transcript at its minimum');
      near(await value('now'), await value('max'), 'value at maximum');
      await drag(2000);
      const minimum = await value('min');
      near(await height('#composer'), minimum, 'composer at its minimum');
      assert.ok(await height('#prompt') >= 47.5, 'the message box stays usable');
      assert.equal(await browser.evaluate(`${get('#composer')}.scrollHeight <= ${get('#composer')}.clientHeight + 1`), true, 'nothing in the composer is cut off');

      // Keys: arrows move by 24 pixels, Page keys by 96, Home and End go to the limits, Enter restores the default.
      await focusSplitter();
      await key('End', 'End', 35);
      near(await height('.chat-transcript'), 120, 'End');
      assert.equal(await value('now'), await value('max'));
      await key('Home', 'Home', 36);
      assert.equal(await value('now'), minimum);
      await key('ArrowUp', 'ArrowUp', 38);
      near(await height('#composer'), minimum + 24, 'ArrowUp');
      await key('PageUp', 'PageUp', 33);
      near(await height('#composer'), minimum + 120, 'PageUp');
      await key('ArrowDown', 'ArrowDown', 40);
      near(await height('#composer'), minimum + 96, 'ArrowDown');
      assert.equal(await value('now'), minimum + 96);
      assert.equal(await stored(), String(minimum + 96));
      await key('Enter', 'Enter', 13);
      assert.equal(await sized(), false);
      near(await height('#composer'), natural, 'Enter restores the natural height');
      assert.equal(await stored(), null);
      // Double-click restores it too.
      await drag(-80);
      near(await height('#composer'), natural + 80, 'composer before double-click');
      const point = await center();
      for (const clickCount of [1, 2]) {
        for (const type of ['mousePressed', 'mouseReleased']) {
          await browser.command('Input.dispatchMouseEvent', { type, ...point, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount });
        }
      }
      await browser.ready(`!${get('#chat-view')}.hasAttribute('data-composer-sized')`);
      near(await height('#composer'), natural, 'double-click restores the natural height');
      assert.equal(await stored(), null);

      // A chosen height is remembered across a reload, in Traditional Chinese as well.
      await drag(-200);
      const chosen = Math.round(natural + 200);
      assert.equal(await stored(), String(chosen));
      await openProject('zh-TW');
      assert.equal(await attribute('#composer-splitter', 'aria-label'), '調整對話與輸入區高度');
      assert.equal(await attribute('#composer-splitter', 'title'), '拖曳可調整高度，按兩下可恢復預設高度。');
      assert.equal(await sized(), true);
      near(await height('#composer'), chosen, 'height after reload');
      near(await value('now'), chosen, 'value after reload');

      // Opening another conversation keeps the height: no jump.
      const sessions = "document.querySelectorAll('#sessions [data-session]').length";
      const before = await browser.evaluate<number>(sessions);
      await browser.evaluate(get('#new-session') + '.click()');
      await browser.ready(`${sessions} > ${before}`, 30_000);
      near(await height('#composer'), chosen, 'height in a new conversation');

      // A shorter window keeps the transcript visible; the chosen height comes back when there is room again.
      await viewport(1440, 700);
      await browser.ready(`${get('.chat-transcript')}.getBoundingClientRect().height >= 119.5`);
      assert.ok(await value('now') <= await value('max'));
      await viewport(1440, 900);
      await until(async () => Math.abs(await height('#composer') - chosen) <= 1.5 || undefined);
      // Narrow screens keep the fixed layout and hide the divider; the choice returns on a wide screen.
      await viewport(700, 900);
      await browser.ready(`${get('#composer-splitter')}.hidden && !${get('#chat-view')}.hasAttribute('data-composer-sized')`);
      await viewport(1440, 900);
      await browser.ready(`!${get('#composer-splitter')}.hidden && ${get('#chat-view')}.hasAttribute('data-composer-sized')`);
      near(await height('#composer'), chosen, 'height back on a wide screen');

      // The terminal shares the height, fills it and refits its rows; the shell sees the new size.
      // The new conversation belongs to the main assistant, so return to the project first.
      await browser.evaluate(get(projectSelector) + '.click()');
      await browser.ready(get('#composer-terminal-tab') + '?.checkVisibility()');
      near(await height('#composer'), chosen, 'height back in the project');
      await browser.evaluate(get('#composer-terminal-tab') + '.click()');
      await browser.ready(`${screen}.some(line => line.startsWith('PS '))`, 60_000);
      near(await height('#project-terminal'), chosen, 'terminal pane height');
      const rowsCount = () => browser.evaluate<number>(`${screen}.length`);
      const shellRows = async (marker: string) => {
        await browser.evaluate("document.querySelector('.terminal-display:not([hidden]) .xterm-helper-textarea').focus()");
        await browser.command('Input.insertText', { text: `'${marker}=' + [Console]::WindowHeight` });
        await key('Enter', 'Enter', 13);
        const pattern = `^${marker}=\\d+$`;
        await browser.ready(`${screen}.some(line => new RegExp(${JSON.stringify(pattern)}).test(line))`, 30_000);
        return Number((await browser.evaluate<string[]>(screen)).find(line => new RegExp(pattern).test(line))!.split('=')[1]);
      };
      const pidPattern = /^PID=\d+$/;
      await browser.evaluate("document.querySelector('.terminal-display:not([hidden]) .xterm-helper-textarea').focus()");
      await browser.command('Input.insertText', { text: "'PID=' + $PID" });
      await key('Enter', 'Enter', 13);
      await browser.ready(`${screen}.some(line => ${pidPattern}.test(line))`, 30_000);
      const pid = Number((await browser.evaluate<string[]>(screen)).find(line => pidPattern.test(line))!.slice(4));
      assert.ok(Number.isSafeInteger(pid) && pid > 0 && alive(pid));
      pids.add(pid);
      const rowsBefore = await rowsCount();
      const shellBefore = await shellRows('ROWS-A');
      assert.equal(shellBefore, rowsBefore);
      // Dragging up 150 pixels, or as far as the transcript's minimum allows.
      const terminalMax = await value('max');
      assert.ok(terminalMax > chosen + 80, 'room to grow the terminal');
      await drag(-150);
      near(await height('#project-terminal'), Math.min(chosen + 150, terminalMax), 'terminal pane after dragging');
      await until(async () => await rowsCount() > rowsBefore + 4 || undefined);
      const rowsAfter = await rowsCount();
      // The terminal display fills the pane rather than keeping its old fixed height.
      assert.ok(await height('.terminal-display:not([hidden])') > 250);
      let attempt = 0;
      await until(async () => await shellRows('ROWS-B' + ++attempt) === rowsAfter || undefined, 60_000);
      await focusSplitter();
      await key('PageDown', 'PageDown', 34);
      await key('PageDown', 'PageDown', 34);
      await until(async () => await rowsCount() < rowsAfter || undefined);
      // Back on the chat tab the message box has the same shared height.
      const shared = await height('#project-terminal');
      assert.equal(await stored(), String(Math.round(shared)));
      await browser.evaluate(get('#composer-chat-tab') + '.click()');
      await browser.ready(`!${get('#composer')}.hidden`);
      near(await height('#composer'), shared, 'composer shares the terminal height');

      // A screenshot of the moved divider in Traditional Chinese, kept with the test data outside the repository.
      await drag(-60);
      const { data } = await browser.command<{ data: string }>('Page.captureScreenshot', { format: 'png' });
      const screenshot = join(root, 'composer-splitter-zh-TW.png');
      writeFileSync(screenshot, Buffer.from(data, 'base64'));
      t.diagnostic('screenshot: ' + screenshot);

      // Without browser storage the divider still works; nothing is remembered.
      await browser.command('Page.enable');
      const { identifier } = await browser.command<{ identifier: string }>('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
        for (const name of ['getItem', 'setItem', 'removeItem']) {
          const original = Storage.prototype[name];
          Storage.prototype[name] = function (key, ...rest) {
            if (key === 'oep.composerHeight') throw new DOMException('Blocked', 'SecurityError');
            return original.call(this, key, ...rest);
          };
        }
      })()` });
      await openProject('zh-TW');
      assert.equal(await browser.evaluate<boolean>("(() => { try { localStorage.getItem('oep.composerHeight'); return false; } catch { return true; } })()"), true);
      assert.equal(await sized(), false);
      const blockedNatural = await height('#composer');
      await focusSplitter();
      await key('ArrowUp', 'ArrowUp', 38);
      near(await height('#composer'), blockedNatural + 24, 'ArrowUp without storage');
      await drag(-50);
      near(await height('#composer'), blockedNatural + 74, 'drag without storage');
      await browser.command('Page.removeScriptToEvaluateOnNewDocument', { identifier });

      // Close the shell the terminal started.
      await openProject('zh-TW');
      await browser.evaluate(get('#composer-terminal-tab') + '.click()');
      await browser.ready("document.querySelectorAll('#terminal-tabs > button').length > 0 || " + get('#terminal-close') + '.disabled === false', 60_000);
      await until(async () => {
        if (await browser.evaluate<boolean>(get('#terminal-close') + '.disabled')) return true;
        await browser.evaluate(get('#terminal-close') + '.click()');
        return undefined;
      }, 60_000);
      await until(async () => [...pids].every(id => !alive(id)) || undefined);
    } finally { await browser.close(); }
  } finally {
    await adapter.close();
    for (const pid of pids) assert.equal(alive(pid), false, 'a terminal shell survived the test');
  }
});
