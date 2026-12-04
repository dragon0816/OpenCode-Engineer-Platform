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
// The shell's current prompt line ends with the typed text. A long project path wraps the prompt over several terminal
// rows (the typed text is then on a row of its own), so the rows from the last prompt on are read as one line.
const typed = (text: string) => `(rows => {
  const start = rows.findLastIndex(line => line.startsWith('PS '));
  return start >= 0 && new RegExp('^PS .*> ?' + ${JSON.stringify(text)} + '$').test(rows.slice(start).join(''));
})(${screen})`;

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
  let reply = '';
  const runtime = {
    root, version: '2.3.2', alias: 'synthetic-terminal', gatewayCursor: () => 0, gatewaySince: () => [],
    aliases: ['synthetic-terminal'], builtInAliases: ['synthetic-terminal'], credentialsConfigured: true,
    aliasHealth: () => [{ alias: 'synthetic-terminal', healthy: true }],
    checkAliases: async () => true, setTurnBoundary: () => undefined, redact: (value: string) => value,
    endpoint: { request: async () => new Response(null, { status: 503 }) },
    client: {
      session: { create: async (profile: object) => ({ ...profile, id: randomUUID() }) },
      message: { list: async () => ({ data: reply ? [{ id: 'synthetic-command-reply', type: 'assistant',
        time: { created: 1000 }, content: [{ type: 'text', text: reply }] }] : [] }) },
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
      const post = <T>(path: string, value: object, timeout?: number) => browser.evaluate<{ status: number; result: T }>(`(async () => {
        const { csrf } = await (await fetch('/api/bootstrap')).json();
        const response = await fetch(${JSON.stringify(path)}, { method: 'POST',
          headers: { 'content-type': 'application/json', 'x-oep-csrf': csrf }, body: ${JSON.stringify(JSON.stringify(value))} });
        return { status: response.status, result: await response.json() };
      })()`, timeout === undefined ? undefined : AbortSignal.timeout(timeout));
      await browser.command('Page.navigate', { url: adapter.pairURL() });
      await browser.ready("!!document.querySelector('[data-agent=main]')");
      assert.equal(await browser.evaluate("document.querySelector('#composer-tabs').hidden"), true);
      const revision = await browser.evaluate<number>("fetch('/api/bootstrap').then(r => r.json()).then(({ csrf }) => fetch('/api/agents',{headers:{'x-oep-csrf':csrf}})).then(r => r.json()).then(data => data.revision)");
      // Binding the folder starts Windows PowerShell twice and Python several times, one after the other: about a second
      // on a quiet computer and more than the ten seconds of a browser command while other suites run. Each start has
      // its own limit in OEP, so this waits for OEP's answer instead of the browser command's default.
      const project = await post<{ agent: { id: string } }>('/api/agents', { revision, name: 'Synthetic terminal project',
        projectFolder: { path: workspace, classification: 'unclassified', confirm: true } }, 60_000);
      assert.equal(project.status, 201);
      const projectSelector = '[data-project-agent="' + project.result.agent.id + '"] .project-rail-open';
      const secretValue = 'synthetic-' + randomUUID();
      secrets.set(projectSecretTarget(project.result.agent.id, 'SYNTHETIC_TOKEN'), secretValue);
      const main = await post<{ id: string }>('/api/projects/default/sessions', { agent: 'inspector' });
      assert.equal(main.status, 201);
      const mainSession = `[data-session="${main.result.id}"]`;
      await browser.command('Browser.grantPermissions', { origin: new URL(adapter.pairURL()).origin,
        permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
      await browser.command('Emulation.setFocusEmulationEnabled', { enabled: true });
      const reload = async (locale: string) => {
        await browser.evaluate(`localStorage.setItem('oep.locale', ${JSON.stringify(locale)}); location.reload()`);
        await browser.ready(`document.documentElement.lang === ${JSON.stringify(locale)} && ${get(projectSelector)}`);
      };
      const trackTurns = () => browser.evaluate(`(() => {
        const fetchOriginal = window.fetch;
        window.syntheticTurnRequests = 0;
        window.syntheticPastes = [];
        window.fetch = (input, ...options) => {
          if (typeof input === 'string' && input.endsWith('/turns')) window.syntheticTurnRequests++;
          if (typeof input === 'string' && input.endsWith('/input')) {
            const { text, paste } = JSON.parse(options[0].body);
            if (paste) window.syntheticPastes.push(text);
          }
          return fetchOriginal(input, ...options);
        };
      })()`);
      const enter = async (activateButton = false) => {
        await browser.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13,
          ...(activateButton && { text: '\r' }) });
        await browser.command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
      };
      for (const locale of ['zh-TW', 'en']) for (const width of [390, 1440]) {
        await t.test(locale + ' at ' + width + ' px', async () => {
          await browser.command('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
          await reload(locale);
          await click(projectSelector);
          await visible('#composer-terminal-tab');
          await browser.ready("document.querySelector('#prompt').disabled === false");
          assert.equal(await browser.evaluate(get('#composer-terminal-tab') + '.textContent'), locale === 'en' ? 'Terminal' : '終端機');
          await trackTurns();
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
          await enter();
          await browser.ready(`${screen}.includes(${JSON.stringify(marker)})`);
          const lines = await browser.evaluate<string[]>(screen);
          assert.ok(lines.join('').includes('PWD=' + workspace), JSON.stringify(lines));
          // The project's saved secret reaches its shell as an environment variable.
          assert.ok(lines.join('').includes('SECLEN=' + secretValue.length), JSON.stringify(lines));
          const pid = Number(lines.join('').match(/SHELL=(\d+)/)?.[1]);
          assert.ok(Number.isSafeInteger(pid) && pid > 0 && alive(pid));
          pids.add(pid);
          if (locale === 'en' && width === 1440) {
            // An open terminal whose shell is idle does not hold the folder: a second terminal gets its own prompt.
            await click('#terminal-new');
            await browser.ready(`document.querySelectorAll('#terminal-tabs > button').length === 2 && ${screen}.some(line => line.startsWith('PS '))`);
            assert.equal(await browser.evaluate(get('#terminal-stop-writer') + '.hidden'), true);
            assert.equal(await browser.evaluate(get('#terminal-status') + '.textContent.includes("Waiting")'), false);
            await click('#terminal-close');
            await browser.ready("document.querySelectorAll('#terminal-tabs > button').length === 1");
            assert.ok(alive(pid), 'closing the second terminal leaves the first shell running');
          }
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
          if (locale === 'en' && width === 1440) {
            const type = async (text: string) => {
              await browser.evaluate("document.querySelector('.terminal-display:not([hidden]) .xterm-helper-textarea').focus()");
              await browser.command('Input.insertText', { text });
            };
            await click('#terminal-new');
            await browser.ready(`${screen}.some(line => line.startsWith('PS '))`);
            // The first terminal runs a program, so it is the folder's writer until the program ends.
            await type('ping -n 300 127.0.0.1');
            await enter();
            await browser.ready(`${screen}.some(line => line.includes('127.0.0.1') && !line.includes('ping'))`);
            await click('#terminal-new');
            await browser.ready(`document.querySelectorAll('#terminal-tabs > button').length === 2 && ${screen}.some(line => line.startsWith('PS '))`);
            // Input in the second terminal waits for that program, and the terminal offers to stop it.
            await type('x');
            // The status names the program that holds the folder, by file name, and the action ends only that program.
            await browser.ready("/Waiting for programs in the terminal to finish: .*ping\\.exe/i.test(document.querySelector('#terminal-status').textContent)");
            assert.equal(await browser.evaluate(get('#terminal-stop-writer') + '.textContent'), 'Stop these programs');
            assert.equal(await browser.evaluate(get('#terminal-stop-writer') + '.hidden'), false);
            assert.equal(await browser.evaluate(typed('x')), false);
            await click('#terminal-stop-writer');
            await browser.ready("document.querySelector('#terminal-stop-writer').hidden", 30_000);
            // The held input reaches the shell once the program is gone, and the first terminal is still open.
            await browser.ready(typed('x'), 30_000);
            assert.equal(await browser.evaluate("document.querySelectorAll('#terminal-tabs > button').length"), 2);
            // A loop that prints keeps the folder with no program of its own in the Job (field report on 1.0.43: the
            // waiting status offered no fitting action). The waiting terminal offers to stop the shell's own command.
            // The second terminal took the folder with the `x` that just reached its shell and keeps it for the quiet time.
            // Typing into the first one before that is over would make it wait, and a waiting terminal takes no keys.
            await new Promise(resolve => setTimeout(resolve, 3_500));
            await click('#terminal-tabs > button:first-child');
            await browser.ready(`${screen}.some(line => line.startsWith('PS '))`);
            assert.equal(await browser.evaluate(get('#terminal-status') + '.textContent.includes("Waiting")'), false);
            await type("while ($true) { [Console]::WriteLine('LOOP-' + 'TICK'); Start-Sleep -Milliseconds 300 }");
            await enter();
            await browser.ready(`${screen}.some(line => line.includes('LOOP-TICK'))`, 30_000);
            await click('#terminal-tabs > button:last-child');
            await browser.ready(typed('x'));
            await type('y');
            await browser.ready("document.querySelector('#terminal-status').textContent === 'Waiting for the command in the terminal to finish'", 30_000);
            assert.equal(await browser.evaluate(get('#terminal-stop-writer') + '.textContent'), 'Stop the command in the terminal');
            assert.equal(await browser.evaluate(get('#terminal-stop-writer') + '.hidden'), false);
            await click('#terminal-stop-writer');
            await browser.ready("document.querySelector('#terminal-stop-writer').hidden", 30_000);
            // The loop is over, the held input reaches the second shell, and the first terminal is still open.
            await browser.ready(typed('xy'), 30_000);
            assert.equal(await browser.evaluate("document.querySelectorAll('#terminal-tabs > button').length"), 2);
            await click('#terminal-close');
            await browser.ready("document.querySelectorAll('#terminal-tabs > button').length === 1");
            await click('#terminal-close');
            await browser.ready("document.querySelectorAll('#terminal-tabs > button').length === 0");
          }

          const blockMarker = 'RUN-' + randomUUID().slice(0, 8);
          // Windows clipboard text uses CRLF. The string literal also checks the shell received the literal CRLF and tab.
          const block = "$probe = 'a\t\r\nb'  \r\n$mark = 'RUN-' + '" + blockMarker.slice(4) + "'\r\n" +
            "if ($probe -ceq ('a'+[char]9+[char]13+[char]10+'b')) { " +
            "$global:OepSyntheticRunCount = 1 + [int]$global:OepSyntheticRunCount; " +
            "[Console]::WriteLine($mark + '-' + $global:OepSyntheticRunCount); [Console]::WriteLine(('PI'+'D=') + $PID) }";
          const hiddenBlock = "Write-Output 'before\u202eafter'";
          const bashMarker = 'BASH-' + randomUUID().slice(0, 8);
          const bashBlock = "probe='a\t\nb'\n" +
            "if [ \"$probe\" = $'a\\t\\nb' ]; then printf '%s\\n' '" + bashMarker + "'; fi";
          const blocks = '#messages .shell-command';
          const run = `${blocks}:first-child .shell-command-run`;
          const copy = `${blocks}:first-child .shell-command-copy`;
          const wrap = `${blocks}:first-child .shell-command-wrap`;
          const hidden = `${blocks}:nth-child(2)`;
          reply = '```pwsh\n' + block + '\n```\n```powershell\n' + hiddenBlock + '\n```\n```bash\n' + bashBlock + '\n```';
          try {
            await reload(locale);
            // The page draws the project rail before it has loaded each assistant's sessions.
            await browser.ready('!!' + get(mainSession));
            await click(mainSession);
            await visible(copy);
            assert.equal(await browser.evaluate(get(run) + '?.checkVisibility() ?? false'), false);
            assert.equal(await browser.evaluate(get('#composer-tabs') + '.hidden'), true);

            await click(projectSelector);
            await visible(run);
            await trackTurns();
            assert.equal(await browser.evaluate(get(run) + '.textContent'), locale === 'en' ? 'Run in terminal' : '在終端機執行');
            assert.equal(await browser.evaluate(get(`${hidden} .shell-command-run`) + '?.checkVisibility() ?? false'), false);
            assert.equal(await browser.evaluate(get(`${hidden} .shell-command-status`) + '.textContent'), locale === 'en'
              ? 'This command contains invisible characters. Copy it to review.' : '此指令含有不可見字元，請複製後檢查');
            assert.equal(await browser.evaluate(get(`${hidden} code`) + '.textContent'), hiddenBlock);
            assert.equal(await browser.evaluate(get(`${blocks}:first-child code`) + '.textContent'), block);
            await browser.evaluate(get(copy) + '.focus()');
            await enter(true);
            await browser.ready(`${get(copy)}.textContent === ${JSON.stringify(locale === 'en' ? 'Copied' : '已複製')}`);
            assert.equal(await browser.evaluate('navigator.clipboard.readText()'), block);
            // A chat refresh rebuilds the message list; the copy result must survive on the rebuilt button.
            await browser.evaluate(`import('/command-block.js').then(({ bindCommandBlocks }) => {
              const host = document.createElement('div');
              host.id = 'synthetic-command-host';
              document.body.append(host);
              const blocks = bindCommandBlocks(host);
              window.syntheticCommandBlock = () => {
                const section = document.createElement('section');
                blocks.render(section, { language: 'pwsh', text: 'Write-Output synthetic', closed: false }, {}, 'synthetic-refresh');
                host.replaceChildren(section);
              };
              window.syntheticCommandBlock();
            })`);
            await browser.evaluate(get('#synthetic-command-host .shell-command-copy') + '.focus()');
            await enter(true);
            const copied = JSON.stringify(locale === 'en' ? 'Copied' : '已複製');
            await browser.ready(`${get('#synthetic-command-host .shell-command-copy')}.textContent === ${copied}`);
            await browser.evaluate('window.syntheticCommandBlock()');
            assert.equal(await browser.evaluate(get('#synthetic-command-host .shell-command-copy') + '.textContent'),
              locale === 'en' ? 'Copied' : '已複製');
            await browser.ready(`${get('#synthetic-command-host .shell-command-copy')}.textContent !== ${copied}`);
            await browser.evaluate(get('#synthetic-command-host') + '.remove()');
            const geometry = await browser.evaluate<{ right: number; viewport: number }>(`({
              right: ${get(run)}.getBoundingClientRect().right, viewport: window.innerWidth })`);
            assert.ok(geometry.right > 0 && geometry.right <= geometry.viewport, JSON.stringify(geometry));

            await click(wrap);
            assert.equal(await browser.evaluate(get(wrap) + '.getAttribute("aria-pressed")'), 'true');
            await browser.ready("fetch('/api/bootstrap').then(r => r.json()).then(data => data.workbenchSettings.wrapCommands)");
            await reload(locale);
            await visible(run);
            assert.equal(await browser.evaluate(get(wrap) + '.getAttribute("aria-pressed")'), 'true');
            await click(wrap);
            await trackTurns();
            await click(run);
            assert.equal(await browser.evaluate(get('#project-terminal') + '.hidden'), true);
            await browser.evaluate(get(run) + '.focus()');
            await enter(true);
            await visible('.terminal-display .xterm');
            await browser.ready(`${screen}.includes(${JSON.stringify(blockMarker + '-1')}) && /PID=\\d+/.test(${screen}.join(''))`);
            const runLines = await browser.evaluate<string[]>(screen);
            const runPid = Number(runLines.join('').match(/PID=(\d+)/)?.[1]);
            assert.ok(Number.isSafeInteger(runPid) && runPid > 0 && alive(runPid), JSON.stringify(runLines));
            pids.add(runPid);
            assert.equal(runLines.filter(line => line === blockMarker + '-1').length, 1);
            assert.deepEqual(await browser.evaluate('window.syntheticPastes'), [block]);
            const terminalId = await browser.evaluate(get('#terminal-tabs [aria-selected=true]') + '.dataset.terminal');
            await toggle();
            await visible(run);
            await browser.evaluate(get(run) + '.focus()');
            await enter(true);
            // A narrow terminal can scroll the first result out of view when the second command runs.
            await browser.ready(`${screen}.includes(${JSON.stringify(blockMarker + '-2')})`);
            assert.equal(await browser.evaluate(get('#terminal-tabs [aria-selected=true]') + '.dataset.terminal'), terminalId);
            assert.equal(await browser.evaluate('window.syntheticTurnRequests'), 0);
            assert.deepEqual(await browser.evaluate('window.syntheticPastes'), [block, block]);
            if (locale === 'en' && width === 1440) {
              const listed = await post<{ shells: string[] }>(`/api/agents/${project.result.agent.id}/terminal/list`, {});
              assert.equal(listed.status, 200);
              if (listed.result.shells.includes('git-bash')) {
                const runBash = `${blocks}:nth-child(3) .shell-command-run`;
                await click('#terminal-close');
                await browser.ready("document.querySelectorAll('#terminal-tabs > button').length === 0");
                await until(async () => !alive(runPid) || undefined);
                await toggle();
                await visible(runBash);
                await browser.evaluate(get(runBash) + '.focus()');
                await enter(true);
                await browser.ready(`${screen}.includes(${JSON.stringify(bashMarker)})`);
                assert.notEqual(await browser.evaluate(get('#terminal-tabs [aria-selected=true]') + '.dataset.terminal'), terminalId);
                assert.deepEqual(await browser.evaluate('window.syntheticPastes'), [block, block, bashBlock]);
                assert.equal(await browser.evaluate('window.syntheticTurnRequests'), 0);
                await click('#terminal-close');
                await browser.ready("document.querySelectorAll('#terminal-tabs > button').length === 0");
              }
            }
            if (await browser.evaluate("document.querySelectorAll('#terminal-tabs > button').length > 0")) {
              await click('#terminal-close');
              await browser.ready("document.querySelectorAll('#terminal-tabs > button').length === 0");
            }
            await until(async () => !alive(runPid) || undefined);
          } finally { reply = ''; }
        });
      }
    } finally { await browser.close(); }
  } finally {
    await adapter.close();
    for (const pid of pids) assert.equal(alive(pid), false, 'a terminal shell survived the test');
  }
});
