import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { unzipSync } from 'fflate';
import { verifyPackage } from '../../apps/adapter/src/plugins/package.ts';
import { attentionVersion, hostGrantsVersion, projectsRootVersion, webLedgerVersion } from '../../apps/adapter/src/runs/ledger.ts';
import { gatewayRemoteSetupFile } from '../../packages/contracts/src/gateway-handoff.ts';
import { until, waitForExit } from '../../scripts/phase0/probe-http.ts';
import { samplePlugin } from '../fixtures/plugins/package.ts';
import { currentVault, seedCurrentBrowserFixture } from '../fixtures/upgrade/current-browser.ts';
import { seedPhase3bFixture } from '../fixtures/upgrade/phase3b.ts';
import { voiceAlias, voiceGatewayFixture } from '../fixtures/voice-gateway.ts';
import { verifyGatewayDictation } from './gateway-dictation-browser.ts';
import { maintenanceFixture } from './maintenance-fixture.ts';
import { completion } from './synthetic-completion.ts';
import { dataDirectory } from './test-data.ts';

// Drives the packaged desktop app from the build output against isolated data and a
// synthetic Gateway. OEP_TEST_DESKTOP_RELEASE names the desktop ZIP from npm run build:desktop.
const release = resolve(process.env.OEP_TEST_DESKTOP_RELEASE ?? 'dist/OEP-0.0.0-windows-x64-desktop.zip');
const skip = process.platform !== 'win32' || !existsSync(release);
// An older browser-flavor ZIP may use either system Node or its bundled runtime.
const browserRelease = process.env.OEP_TEST_BROWSER_RELEASE && resolve(process.env.OEP_TEST_BROWSER_RELEASE);
const powershell7 = join(process.env.ProgramFiles ?? 'C:\\Program Files', 'PowerShell', '7', 'pwsh.exe');
const skipUpgrade = skip || !browserRelease || !existsSync(powershell7);
if (process.env.OEP_REQUIRE_DESKTOP_E2E === '1') {
  assert.equal(process.platform, 'win32', 'The required desktop e2e runs on Windows.');
  assert.ok(existsSync(release), 'Build the desktop ZIP or set OEP_TEST_DESKTOP_RELEASE to an existing ZIP.');
  assert.ok(browserRelease && existsSync(browserRelease), 'Set OEP_TEST_BROWSER_RELEASE to an existing older browser ZIP.');
  assert.ok(existsSync(powershell7), 'Install PowerShell 7 to run the desktop upgrade tests.');
}
// Unless a test starts the loopback Gateway below, the Gateway address never resolves, so no model request leaves the machine.
let gatewayURL = 'http://example.invalid/v1';
const alias = 'gpt-5.4-mini';

function extract(zip: string, destination: string) {
  for (const [name, bytes] of Object.entries(unzipSync(readFileSync(zip)))) {
    const target = join(destination, ...name.split('/'));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bytes);
  }
}

function setupArchive() {
  const bytes = readFileSync(release);
  const manifestPath = 'config/release.manifest.json';
  const manifest = unzipSync(bytes, { filter: ({ name }) => name === manifestPath })[manifestPath];
  return { version: JSON.parse(Buffer.from(manifest).toString('utf8')).version as string,
    args: ['-Source', release, '-PackageSha256', createHash('sha256').update(bytes).digest('hex')] };
}

// A loopback stand-in for the company Gateway: the model list, the startup check and chat turns with a fixed
// reply. It also serves one page whose text exists only after its script runs, for the dedicated Edge reader.
async function syntheticGateway(reply: string, rendered: string, models: string[] = [alias]) {
  const chats: string[] = [];
  const voice = voiceGatewayFixture();
  voice.available(false);
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
      const json = (value: unknown) => response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(value));
      if (request.method === 'GET' && path === '/v1/models') return json({ object: 'list', data: models.map((id) => ({ id })) });
      if (request.method === 'GET' && path === '/v1/search/tools') {
        return json({ object: 'list', data: [{ search_tool_name: 'synthetic-search' }, { search_tool_name: 'synthetic-news' }] });
      }
      if (path === '/v1/audio/transcriptions' || /^(?:\/v1)?\/model\/info$/.test(path)) {
        void voice.respond(request, response, path, Buffer.concat(chunks)).catch(() => response.writeHead(400).end());
        return;
      }
      if (request.method === 'GET' && path === '/rendered') {
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<!doctype html><title>Synthetic rendered page</title>' +
          `<main id="content"></main><script>document.getElementById('content').textContent = ${JSON.stringify(rendered + ' ')}.repeat(40);</script>`);
        return;
      }
      if (request.method === 'POST' && path === '/v1/chat/completions') {
        const body = Buffer.concat(chunks).toString('utf8');
        if (body.includes('Reply with exactly OEP-READY.')) return json({ choices: [{ message: { content: 'OEP-READY' }, finish_reason: 'stop' }] });
        chats.push(body);
        const { model, stream } = JSON.parse(body) as { model: string; stream?: boolean };
        if (stream === false) return json({ choices: [{ message: { role: 'assistant', content: reply }, finish_reason: 'stop' }] });
        void completion(model, [{ content: reply }], 'stop').text()
          .then((text) => response.writeHead(200, { 'content-type': 'text/event-stream' }).end(text));
        return;
      }
      response.writeHead(404).end();
    });
  });
  await new Promise<void>((done, fail) => server.once('error', fail).listen(0, '127.0.0.1', () => done()));
  const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  return { url: origin + '/v1', page: origin + '/rendered', chats, voice,
    close: () => new Promise<void>((done) => { server.closeAllConnections(); server.close(() => done()); }) };
}

// Builds a BI plugin archive of an earlier version from the repository history, as the BI plugin test does.
function previousBiPackage(root: string, ref: string, version: string) {
  const prefix = 'plugins/bi-knowledge/';
  const source = join(root, 'bi-' + version);
  for (const [file, bytes] of Object.entries(unzipSync(execFileSync('git', ['archive', '--format=zip', ref, 'plugins/bi-knowledge'], { windowsHide: true })))) {
    if (!file.startsWith(prefix) || file.endsWith('/')) continue;
    const target = join(source, file.slice(prefix.length));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bytes);
  }
  const path = join(root, 'BI-Knowledge-' + version + '.oepplugin');
  execFileSync(process.execPath, ['scripts/plugins/package.mjs', source, path], { windowsHide: true });
  assert.equal(verifyPackage(readFileSync(path)).manifest.version, version);
  return path;
}

const jsonLines = (path: string) => existsSync(path) ?
  readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [];

function launch(executable: string, data: string, args: string[] = [], primary = false, extra: Record<string, string> = {}) {
  // A port file left by the previous run of the same profile must not be mistaken for this one.
  if (primary) rmSync(join(data + '.desktop', 'DevToolsActivePort'), { force: true });
  const env: NodeJS.ProcessEnv = { ...process.env, OEP_DESKTOP_E2E: '1', OEP_DATA_DIR: data, OEP_LITELLM_BASE_URL: gatewayURL,
    OEP_LITELLM_API_KEY: randomUUID(), OEP_MODEL_ALIAS: alias, ...extra };
  // The test opens the GUI even when the caller was started in Electron's Node mode.
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(executable, [`--data-root=${data}`, '--remote-debugging-port=0', '--use-fake-device-for-media-stream', ...args], {
    cwd: dirname(executable), stdio: 'ignore', windowsHide: true, env,
  });
  const exited = new Promise<number | null>((done, fail) => { child.once('error', fail); child.once('exit', done); });
  return { child, exited, profile: data + '.desktop' };
}

type Page = Awaited<ReturnType<typeof attach>>;

// Chromium publishes DevToolsActivePort slightly before its server accepts connections.
async function pageTargets(port: number) {
  try {
    return await (await fetch(`http://127.0.0.1:${port}/json/list`)).json() as
      { id: string; type: string; url: string; webSocketDebuggerUrl: string }[];
  } catch { return []; }
}

async function attach(profile: string, match: (url: string) => boolean) {
  const port = await until(async () => {
    try { return Number(readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split(/\r?\n/)[0]) || undefined; }
    catch { return undefined; }
  }, 60_000);
  const target = await until(async () => (await pageTargets(port)).find((item) => item.type === 'page' && match(item.url)), 90_000);
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((done, fail) => { socket.onopen = done; socket.onerror = fail; });
  let sequence = 0;
  const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  const listeners = new Set<(message: { method: string; params: unknown }) => void>();
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(String(data));
    if (message.method) { for (const listener of listeners) listener(message); return; }
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    if (message.error) request.reject(new Error('DevTools command failed: ' + message.error.message));
    else request.resolve(message.result);
  };
  socket.onclose = () => { for (const request of pending.values()) request.reject(new Error('DevTools closed')); };
  const command = <T>(method: string, params: object = {}) => new Promise<T>((resolve, reject) => {
    if (socket.readyState !== WebSocket.OPEN) { reject(new Error('DevTools closed')); return; }
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('DevTools command timed out: ' + method)); }, 20_000);
    pending.set(id, {
      resolve: (value) => { clearTimeout(timer); resolve(value as T); },
      reject: (error) => { clearTimeout(timer); reject(error); },
    });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async <T>(expression: string) => {
    const { result, exceptionDetails } = await command<{ result: { value: T }; exceptionDetails?: { text: string } }>(
      'Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (exceptionDetails) throw new Error('Page evaluation failed: ' + exceptionDetails.text);
    return result.value;
  };
  const ready = (expression: string, timeout = 30_000) => until(async () => {
    try { return await evaluate<boolean>(expression) || undefined; }
    catch { return undefined; }
  }, timeout).catch(async (cause) => {
    // Report what the workbench shows, for diagnosis.
    const shown = await evaluate<string>('JSON.stringify({ url: location.href, connection: document.querySelector("#connection")?.textContent, ' +
      'text: document.body?.innerText.slice(0, 400) })').catch(() => 'page unavailable');
    throw new Error('Desktop page condition timed out: ' + expression + ' ' + shown, { cause });
  });
  // Resolves with the parameters of the next DevTools event of this kind.
  const next = <T>(method: string, timeout = 15_000) => new Promise<T>((resolve, reject) => {
    const listener = (message: { method: string; params: unknown }) => {
      if (message.method !== method) return;
      clearTimeout(timer);
      listeners.delete(listener);
      resolve(message.params as T);
    };
    const timer = setTimeout(() => { listeners.delete(listener); reject(new Error('DevTools event timed out: ' + method)); }, timeout);
    listeners.add(listener);
  });
  const targets = async () => (await pageTargets(port)).filter((item) => item.type === 'page');
  const click = async (selector: string) => {
    const box = await evaluate<{ x: number; y: number }>(`(() => { const node = document.querySelector(${JSON.stringify(selector)});` +
      'node.scrollIntoView({ block: "center" }); const r = node.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()');
    for (const type of ['mousePressed', 'mouseReleased']) {
      await command('Input.dispatchMouseEvent', { type, x: box.x, y: box.y, button: 'left', clickCount: 1 });
    }
  };
  // Calls an OEP API from the page with its CSRF token.
  const api = <T>(path: string, data?: object) => evaluate<T>(`fetch('/api/bootstrap').then((r) => r.json()).then(({ csrf }) =>
    fetch(${JSON.stringify(path)}, ${data ? `{ method: 'POST', headers: { 'X-OEP-CSRF': csrf, 'Content-Type': 'application/json' },
      body: ${JSON.stringify(JSON.stringify(data))} }` : `{ headers: { 'X-OEP-CSRF': csrf } }`})).then((r) => r.json())`);
  return { url: target.url, command, evaluate, ready, targets, click, next, api, port, close: () => socket.close() };
}

// Clicks a button that opens the file chooser. DevTools intercepts the native dialog and supplies the file, so the
// page's own button handler and file input run as they do for a person.
async function chooseFile(page: Page, button: string, file: string) {
  await page.command('Page.enable');
  await page.command('Page.setInterceptFileChooserDialog', { enabled: true });
  const opened = page.next<{ backendNodeId: number }>('Page.fileChooserOpened');
  await page.click(button);
  const { backendNodeId } = await opened;
  await page.command('DOM.setFileInputFiles', { backendNodeId, files: [file] });
}

async function installPlugin(page: Page, button: string, file: string) {
  await chooseFile(page, button, file);
  await page.ready('document.querySelector("#plugin-dialog").open');
  await page.evaluate(`for (const box of document.querySelectorAll('#plugin-dialog input[type=checkbox]')) if (!box.checked) box.click();
    document.querySelector('#plugin-dialog button:last-child').click()`);
  await page.ready('!document.querySelector("#plugin-dialog").open', 60_000);
}

// Counts the visible, titled windows of a process. With close, posts WM_CLOSE to them: what the close button sends.
function closeWindows(pid: number, close = true) {
  const script = `Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices; using System.Text;
public static class OepE2eWindows {
  delegate bool Visit(IntPtr window, IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumWindows(Visit visit, IntPtr data);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder text, int size);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr window, uint message, IntPtr w, IntPtr l);
  public static int Close(uint target, bool close) {
    int count = 0;
    EnumWindows((window, data) => {
      uint pid; GetWindowThreadProcessId(window, out pid);
      var title = new StringBuilder(256); GetWindowText(window, title, 256);
      if (pid == target && IsWindowVisible(window) && title.Length > 0) { if (close) PostMessage(window, 0x0010, IntPtr.Zero, IntPtr.Zero); count++; }
      return true;
    }, IntPtr.Zero);
    return count;
  }
}
'@
[OepE2eWindows]::Close(${pid}, ${close ? '$true' : '$false'})`;
  return Number(execFileSync(join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true }).trim());
}

// Processes started from the release or working on the isolated data, which must all be gone after a stop.
function leftovers(...roots: string[]) {
  const listing = execFileSync(join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe'), ['-NoProfile',
    '-NonInteractive', '-Command', 'Get-CimInstance Win32_Process | Select-Object ProcessId,Name,ExecutablePath,CommandLine | ConvertTo-Json -Compress'],
  { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  const processes = JSON.parse(listing) as { ProcessId: number; Name: string; ExecutablePath: string | null; CommandLine: string | null }[];
  const lower = roots.map((path) => path.toLowerCase());
  return processes.filter(({ ExecutablePath, CommandLine }) =>
    lower.some((path) => ExecutablePath?.toLowerCase().startsWith(path) || CommandLine?.toLowerCase().includes(path)))
    .map(({ ProcessId, Name }) => ProcessId + ' ' + Name);
}

test('the packaged desktop app pairs, chats, guards its window, installs plugins and stops cleanly', { skip, timeout: 600_000 }, async (t) => {
  const root = dataDirectory();
  const reply = 'SYNTHETIC-DESKTOP-REPLY';
  const renderedMarker = 'SYNTHETIC-RENDERED-MARKER';
  const gateway = await syntheticGateway(reply, renderedMarker);
  gatewayURL = gateway.url;
  t.after(async () => { gatewayURL = 'http://example.invalid/v1'; await gateway.close(); });
  const install = join(root, 'install');
  const version = JSON.parse(Buffer.from(unzipSync(readFileSync(release), { filter: ({ name }) => name === 'config/release.manifest.json' })
    ['config/release.manifest.json']).toString('utf8')).version as string;
  const releaseRoot = join(install, version);
  extract(release, releaseRoot);
  const executable = join(releaseRoot, 'OEP.exe');
  const data = join(root, 'data');
  mkdirSync(data);
  writeFileSync(join(data, gatewayRemoteSetupFile), 'remote');
  const appData = join(process.env.APPDATA!, 'OEP');
  const appDataBefore = existsSync(appData);
  const first = launch(executable, data, [], true);
  let page: Page | undefined;
  try {
    page = await attach(first.profile, (url) => /^http:\/\/127\.0\.0\.1:\d+\//.test(url));
    const origin = new URL(page.url).origin;
    await t.test('remote choice leaves the workbench open and setup is available in Providers', async () => {
      await page!.ready("document.querySelector('#session-gateway-status')?.checkVisibility()");
      assert.equal(await page!.evaluate("document.querySelector('#gateway-setup').open"), false);
      await page!.evaluate(`document.querySelector('#open-settings').click();
        document.querySelector('#settings-nav [data-section=model]').click();
        document.querySelector('#open-gateway-settings').click(); true`);
      await page!.ready(`(() => {
        const title = document.querySelector('#gateway-setup-title')?.textContent;
        return document.querySelector('#gateway-setup')?.open && document.querySelector('#gateway-detect')?.hidden &&
          (title === '設定遠端 Gateway' || title === 'Set up your remote gateway');
      })()`);
      assert.equal(await page!.evaluate("document.querySelector('#gateway-key').value"), '');
      await page!.evaluate("document.querySelector('#gateway-skip').click(); true");
      await page!.ready("!document.querySelector('#gateway-setup').open");
      assert.equal(existsSync(join(data, gatewayRemoteSetupFile)), false);
    });
    await page.ready('document.querySelector("#stop")?.disabled === false', 90_000);
    assert.equal(await page.evaluate('location.origin'), origin);
    assert.ok(await page.evaluate('screenX + outerWidth < -1000 && screenY + outerHeight < -1000'), 'desktop test window is off-screen');
    await page.ready("document.querySelector('#top-version')?.hidden === false");
    assert.equal(await page.evaluate("document.querySelector('#top-version').textContent"), 'v' + version);
    // The pairing ticket is consumed and removed from the address.
    assert.equal(await page.evaluate('location.hash.includes("pair=")'), false);
    assert.equal(await page.evaluate('fetch("/api/bootstrap").then((r) => r.status)'), 200);
    // Renderer isolation: no Node globals and no Electron preload bridge.
    assert.deepEqual(await page.evaluate('[typeof require, typeof process, typeof module, typeof window.electron]'),
      ['undefined', 'undefined', 'undefined', 'undefined']);
    assert.match(await page.evaluate<string>('navigator.userAgent'), /Electron\//);
    // Desktop dictation stays hidden until the Gateway speech model is available.
    await page.evaluate(`document.querySelector('#open-settings').click(); document.querySelector('[data-section=input]').click(); true`);
    await page.ready('!document.querySelector("#settings-input").hidden');
    await page.ready('document.querySelector("#voice-test-status").textContent.includes("沒有可用的 Gateway 語音模型")');
    assert.deepEqual(await page.evaluate(`[document.querySelector('#microphone').hidden, document.querySelector('#enable-microphone').disabled,
      document.querySelector('#enable-microphone').closest('label').hidden, document.querySelector('#microphone-settings-help').hidden,
      document.querySelector('#microphone-desktop-note').hidden, document.querySelector('#microphone-desktop-note').textContent]`),
    [true, true, true, true, false, '桌面版需要可用的 Gateway 語音模型才能聽寫。請在這裡選擇模型並測試連線。']);
    await page.evaluate(`document.querySelector('#close-settings').click(); true`);

    // A chat turn: the desktop service runs OpenCode, whose model requests go through OEP's relay to the Gateway.
    await page.ready('document.querySelector("#new-session")?.disabled === false');
    await page.evaluate('document.querySelector("#new-session").click(); true');
    await page.ready('Boolean(document.querySelector("[aria-current=true]")?.dataset.session) && !document.querySelector("#prompt").disabled', 60_000);
    gateway.voice.available(true);
    await verifyGatewayDictation(page, { desktop: true });
    assert.deepEqual(gateway.voice.calls.filter(call => call.filename === 'dictation.webm').map(call => [call.model, call.language, call.mime]),
      [[voiceAlias, 'zh', 'audio/webm']]);
    await page.evaluate(`document.querySelector('#prompt').value = 'Synthetic desktop question';
      document.querySelector('#composer').requestSubmit(); true`);
    await page.ready(`document.querySelector('#messages').textContent.includes(${JSON.stringify(reply)})`, 120_000);
    assert.ok(gateway.chats.some((body) => body.includes('Synthetic desktop question')));

    await t.test('the packaged Electron service runs the project terminal and reaps its shell', async () => {
      const folder = join(root, 'synthetic-terminal-project');
      mkdirSync(folder);
      const { revision } = await page!.api<{ revision: number }>('/api/agents');
      const { agent } = await page!.api<{ agent: { id: string; revision: number } }>('/api/agents', {
        revision, name: 'Synthetic desktop terminal', projectFolder: { path: folder, classification: 'unclassified', confirm: true },
      });
      const route = '/api/agents/' + agent.id + '/terminal/';
      const opened = await page!.api<{ id?: string }>(route + 'open', { shell: 'powershell', cols: 240, rows: 24 });
      assert.ok(opened.id, 'Packaged terminal open failed. ' + JSON.stringify(opened));
      const session = route + opened.id;
      let pid: number | undefined;
      try {
        await page!.evaluate(`(() => {
          window.syntheticTerminal = '';
          window.syntheticTerminalStatus = 'connecting';
          void fetch('/api/bootstrap').then(r => r.json()).then(async ({ csrf }) => {
            const response = await fetch(${JSON.stringify(session + '/stream')}, { method: 'POST',
              headers: { 'content-type': 'application/json', 'x-oep-csrf': csrf }, body: '{"after":0}' });
            window.syntheticTerminalStatus = 'HTTP ' + response.status;
            for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) window.syntheticTerminal += chunk;
            window.syntheticTerminalStatus += ' (stream ended)';
          }).catch(error => { window.syntheticTerminalStatus = String(error); });
        })()`);
        await page!.ready("window.syntheticTerminal?.includes('PS ')").catch(async (cause) => {
          const diagnostic = await page!.evaluate<string>(`JSON.stringify({ status: window.syntheticTerminalStatus,
            exit: window.syntheticTerminal.split('\\n').find(line => line.startsWith('data: {"ended":true,')) })`)
            .catch(() => 'page unavailable');
          throw new Error('Packaged terminal did not show a PowerShell prompt. ' + diagnostic, { cause });
        });
        await page!.api(session + '/input', { text: "[Console]::WriteLine(('BOUND'+'=') + (Get-Location).Path); [Console]::WriteLine(('PID'+'=') + $PID)\r" });
        await page!.ready(`/PID=\\d+/.test(window.syntheticTerminal) && window.syntheticTerminal.includes(${JSON.stringify(JSON.stringify('BOUND=' + folder).slice(1, -1))})`);
        pid = await page!.evaluate<number>('Number(window.syntheticTerminal.match(/PID=(\\d+)/)[1])');
        assert.ok(pid > 0);
        assert.doesNotThrow(() => process.kill(pid!, 0));
      } finally {
        await page!.api(session + '/close', {});
      }
      await until(async () => {
        try { process.kill(pid!, 0); }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ESRCH') return true;
          throw error;
        }
      });
    });

    // The 1.0.15 additions start from the packaged files: the default browsing Skills, the bundled SearXNG
    // (vendor/python and vendor/searxng) and the dedicated Edge profile under the data root.
    const skills = await page.api<{ skills: { name: string }[] }>('/api/capabilities/skills');
    for (const name of ['agent-browser', 'web-test', 'searxng-search']) assert.ok(skills.skills.some((skill) => skill.name === name), name);
    const searxng = await page.api<{ searxng: { available: boolean; state: string } }>('/api/settings/model/search/searxng-test', {});
    // The test query itself needs the internet; starting SearXNG from the package does not.
    assert.deepEqual([searxng.searxng.available, searxng.searxng.state], [true, 'running'], JSON.stringify(searxng));
    const read = await page.api<{ markdown?: string; issue?: string }>('/api/preview/reader', { url: gateway.page });
    assert.ok(read.markdown?.includes(renderedMarker), JSON.stringify(read).slice(0, 300));
    assert.ok(existsSync(join(data, 'web-edge', 'profile')));

    // Top-level navigation stays on the OEP origin; web addresses go to the default browser.
    const external = join(first.profile, 'e2e-external.jsonl');
    for (const url of ['https://example.com/oep-desktop-top', 'file:///C:/Windows/win.ini', 'http://127.0.0.1:1/']) {
      await page.evaluate(`location.href = ${JSON.stringify(url)}; true`);
    }
    await page.evaluate(`window.open('https://example.com/oep-desktop-open', '_blank'); window.open('javascript:alert(1)'); true`);
    await page.evaluate(`(() => { const a = document.createElement('a'); a.id = 'e2e-link'; a.href = 'https://example.com/oep-desktop-link';
      a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = 'external'; a.style.cssText = 'position:fixed;top:0;left:0;z-index:99999';
      document.body.append(a); return true; })()`);
    await page.click('#e2e-link');
    await until(async () => jsonLines(external).length >= 3 || undefined, 10_000);
    assert.deepEqual(jsonLines(external).sort(), ['https://example.com/oep-desktop-link', 'https://example.com/oep-desktop-open',
      'https://example.com/oep-desktop-top']);
    await page.ready(`location.origin === ${JSON.stringify(origin)}`);
    // Same-origin pages open in another sandboxed OEP window that shares the session.
    const before = (await page.targets()).length;
    await page.evaluate(`window.open('/document-preview.html', '_blank'); true`);
    const child = await until(async () => (await page!.targets()).find((item) => item.url.startsWith(origin + '/document-preview.html')), 10_000);
    assert.equal((await page.targets()).length, before + 1);
    await page.command('Target.closeTarget', { targetId: child.id }).catch(() => {});

    // Microphone only, on request, for the OEP page; camera, location and notifications stay denied.
    // Without a camera Chromium reports NotFoundError before asking; either way nothing is granted.
    assert.match(await page.evaluate<string>(`navigator.mediaDevices.getUserMedia({ video: true }).then(() => 'granted', (error) => error.name)`),
      /^(?:NotAllowedError|NotFoundError)$/);
    const audio = await page.evaluate<string>(`navigator.mediaDevices.getUserMedia({ audio: true })
      .then((stream) => { stream.getTracks().forEach((track) => track.stop()); return 'granted'; }, (error) => error.name)`);
    assert.notEqual(audio, 'NotAllowedError', 'microphone requests from the OEP page are allowed');
    assert.equal(await page.evaluate(`new Promise((done) => navigator.geolocation.getCurrentPosition(() => done('granted'),
      (error) => done(error.code === error.PERMISSION_DENIED ? 'denied' : 'error ' + error.code), { timeout: 10000 }))`), 'denied');
    assert.equal(await page.evaluate(`Notification.requestPermission()`), 'denied');
    assert.equal(await page.evaluate(`navigator.permissions.query({ name: 'camera' }).then((state) => state.state)`), 'denied');
    assert.equal(await page.evaluate(`navigator.permissions.query({ name: 'microphone' }).then((state) => state.state)`), 'granted');
    const decisions = jsonLines(join(first.profile, 'e2e-permissions.jsonl')) as
      { kind: string; permission: string; mediaType?: string; allowed: boolean }[];
    assert.ok(decisions.some((item) => item.permission === 'media' && item.mediaType === 'audio' && item.allowed));
    assert.ok(decisions.filter((item) => item.mediaType === 'video').every((item) => !item.allowed));
    for (const permission of ['geolocation', 'notifications']) {
      assert.ok(decisions.some((item) => item.kind === 'request' && item.permission === permission && !item.allowed), permission);
    }

    // Plugins from Capabilities → 外掛 with its own buttons: the synthetic plugin, the BI plugin of the
    // owner's installed version (1.6.3), then 「從檔案更新」 to the current BI archive (npm run build:plugin:bi).
    const synthetic = join(root, 'synthetic.oepplugin');
    writeFileSync(synthetic, samplePlugin({ range: '>=1.0.0', body: 'Synthetic desktop plugin' }));
    const releaseBi = join(releaseRoot, 'plugins', 'BI-Knowledge.oepplugin');
    const builtBi = resolve(process.env.OEP_BI_TEST_PACKAGE ?? 'dist/plugins/BI-Knowledge.oepplugin');
    // The release carries the same archive that build:plugin:bi produces from this source.
    if (existsSync(builtBi)) assert.ok(readFileSync(builtBi).equals(readFileSync(releaseBi)), 'Rebuild the BI plugin from this source');
    const biVersion = JSON.parse(readFileSync('plugins/bi-knowledge/manifest.json', 'utf8')).version as string;
    assert.equal(verifyPackage(readFileSync(releaseBi)).manifest.version, biVersion);
    await page.evaluate('document.querySelector("#open-capabilities").click()');
    await page.ready('!document.querySelector("#capabilities-view").hidden');
    await page.evaluate('document.querySelector("#capability-plugins").click(); true');
    await page.ready('!document.querySelector("#capability-plugin-panel").hidden');
    await installPlugin(page, '#install-plugin', synthetic);
    await installPlugin(page, '#install-plugin', previousBiPackage(root, '40a6ba0', '1.6.3'));
    type Plugin = { id: string; version: string; previousVersion?: string; status: string };
    const listed = () => page!.evaluate<Plugin[]>('fetch("/api/plugins").then((r) => r.json())');
    assert.deepEqual((await listed()).map(({ id, version }) => [id, version]).sort(), [['oep.bi-knowledge', '1.6.3'], ['oep.synthetic', '1.0.0']]);
    await page.ready(`[...document.querySelectorAll('#plugins-list .capability-identity')].some((node) => node.textContent === 'oep.bi-knowledge')`);
    await page.evaluate(`[...document.querySelectorAll('#plugins-list li')].find((row) =>
      row.querySelector('.capability-identity')?.textContent === 'oep.bi-knowledge').querySelector('.button-primary').id = 'e2e-update-bi'; true`);
    await installPlugin(page, '#e2e-update-bi', existsSync(builtBi) ? builtBi : releaseBi);
    const bi = (await listed()).find(({ id }) => id === 'oep.bi-knowledge')!;
    assert.deepEqual([bi.version, bi.previousVersion, bi.status], [biVersion, '1.6.3', 'enabled']);
    await page.ready('!!document.querySelector("[data-plugin-page]")');

    // Closing the window with its close button keeps OEP running and explains this once.
    assert.ok(closeWindows(first.child.pid!) >= 1);
    await page.ready('document.visibilityState === "hidden"');
    assert.equal(await page.evaluate('fetch("/api/bootstrap").then((r) => r.status)'), 200);
    assert.deepEqual(jsonLines(join(first.profile, 'e2e-notices.jsonl')).map(({ title }) => title).length, 1);

    // A second launch exits at once and brings the existing window back.
    const second = launch(executable, data);
    assert.equal(await waitForExit(second.exited, 30_000), 0);
    await page.ready('document.visibilityState === "visible"');
    assert.deepEqual(jsonLines(join(first.profile, 'e2e-events.jsonl')), [{ event: 'second-instance' }]);
    assert.equal(first.child.exitCode, null);
    assert.ok(closeWindows(first.child.pid!) >= 1);
    await page.ready('document.visibilityState === "hidden"');
    assert.equal(jsonLines(join(first.profile, 'e2e-notices.jsonl')).length, 1);

    // A page that closes its own window outright gets a new, freshly paired window on the next launch.
    await page.evaluate('window.close(); true').catch(() => {});
    page.close();
    const port = page.port;
    await until(async () => (await pageTargets(port)).every((item) => item.type !== 'page') || undefined, 15_000);
    const third = launch(executable, data);
    assert.equal(await waitForExit(third.exited, 30_000), 0);
    page = await attach(first.profile, (url) => url.startsWith(origin + '/'));
    await page.ready('document.querySelector("#stop")?.disabled === false', 60_000);
    assert.equal(await page.evaluate('location.hash'), '');
    // A new window cannot take the foreground from a background test process, so Chromium may mark it
    // occluded; Windows still reports it as shown.
    await until(async () => closeWindows(first.child.pid!, false) >= 1 || undefined, 15_000);
    assert.equal(first.child.exitCode, null);

    // An upgrade stops the running desktop app through the maintenance scripts.
    if (existsSync(powershell7)) {
      const command = `$DataRoot = '${data}'; . ./OEP-Maintenance.ps1; . ./OEP-Snapshot.ps1; . ./OEP-Upgrade.ps1; ` +
        `Stop-UpgradeLauncher '${install}' @{ version = '${version}' }; 'stopped'`;
      const stop = spawnSync(powershell7, ['-NoProfile', '-NonInteractive', '-Command', command], {
        cwd: join(releaseRoot, 'scripts', 'windows'), encoding: 'utf8', timeout: 120_000, windowsHide: true,
        env: { ...process.env, OEP_MAINTENANCE_TEST: '1', OEP_TEST_ISOLATED_INSTALL: '1', OEP_DATA_DIR: root },
      });
      assert.equal(stop.status, 0, stop.stderr);
      assert.match(stop.stdout, /stopped/);
    } else {
      await page.evaluate('document.querySelector("#open-settings").click(); document.querySelector("[data-section=runtime]").click(); document.querySelector("#stop").click(); document.querySelector("#stop-confirm").click(); true');
    }
    assert.equal(await waitForExit(first.exited, 60_000), 0);
  } finally {
    page?.close();
    if (first.child.exitCode === null && first.child.pid) {
      spawnSync(join(process.env.SystemRoot!, 'System32/taskkill.exe'), ['/pid', String(first.child.pid), '/t', '/f'], { windowsHide: true });
    }
  }
  await until(async () => leftovers(releaseRoot, data).length === 0 || undefined, 20_000)
    .catch(() => assert.deepEqual(leftovers(releaseRoot, data), []));
  assert.ok(readdirSync(join(first.profile, 'logs')).includes('service.log'));
  // Chromium data stays in the profile beside the data root, never in roaming AppData.
  assert.equal(existsSync(appData), appDataBefore);

  // A logon start waits hidden; a launch shows it; the Runtime settings stop action ends everything.
  const background = launch(executable, data, ['--background'], true);
  try {
    page = await attach(background.profile, (url) => /^http:\/\/127\.0\.0\.1:\d+\//.test(url));
    await page.ready('document.querySelector("#stop")?.disabled === false', 90_000);
    // A never-shown Electron window still reports a visible page, so ask Windows instead.
    assert.equal(closeWindows(background.child.pid!, false), 0);
    const opener = launch(executable, data);
    assert.equal(await waitForExit(opener.exited, 30_000), 0);
    await until(async () => closeWindows(background.child.pid!, false) >= 1 || undefined, 15_000);
    await page.evaluate('document.querySelector("#open-settings").click(); document.querySelector("[data-section=runtime]").click(); document.querySelector("#stop").click(); document.querySelector("#stop-confirm").click(); true');
    assert.equal(await waitForExit(background.exited, 60_000), 0);
  } finally {
    page?.close();
    if (background.child.exitCode === null && background.child.pid) {
      spawnSync(join(process.env.SystemRoot!, 'System32/taskkill.exe'), ['/pid', String(background.child.pid), '/t', '/f'], { windowsHide: true });
    }
  }
  await until(async () => leftovers(releaseRoot, data).length === 0 || undefined, 20_000)
    .catch(() => assert.deepEqual(leftovers(releaseRoot, data), []));

  // The tray menu's 「結束 OEP」 stops the service first and then the shell, leaving nothing running.
  const tray = launch(executable, data, [], true);
  try {
    page = await attach(tray.profile, (url) => /^http:\/\/127\.0\.0\.1:\d+\//.test(url));
    await page.ready('document.querySelector("#stop")?.disabled === false', 90_000);
    writeFileSync(join(tray.profile, 'e2e-tray.request'), 'stop');
    assert.equal(await waitForExit(tray.exited, 60_000), 0);
    assert.deepEqual(jsonLines(join(tray.profile, 'e2e-events.jsonl')).at(-1), { event: 'tray', item: 'stop' });
  } finally {
    page?.close();
    if (tray.child.exitCode === null && tray.child.pid) {
      spawnSync(join(process.env.SystemRoot!, 'System32/taskkill.exe'), ['/pid', String(tray.child.pid), '/t', '/f'], { windowsHide: true });
    }
  }
  await until(async () => leftovers(releaseRoot, data).length === 0 || undefined, 20_000)
    .catch(() => assert.deepEqual(leftovers(releaseRoot, data), []));
});

test('the desktop installer upgrades a browser-flavor installation, keeps its data and rolls back', {
  skip: skipUpgrade, timeout: 900_000,
}, async () => {
  const fixture = maintenanceFixture();
  try {
    const shortcuts = join(fixture.root, 'shortcuts');
    for (const folder of ['start', 'desktop']) mkdirSync(join(shortcuts, folder), { recursive: true });
    Object.assign(fixture.env, { OEP_TEST_SHORTCUTS: shortcuts, OEP_DATA_DIR: fixture.root, OEP_TEST_ISOLATED_INSTALL: '1' });
    const run = (shell: string, args: string[], cwd?: string) => {
      const result = spawnSync(shell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', ...args],
        { encoding: 'utf8', timeout: 600_000, windowsHide: true, env: fixture.env, cwd });
      assert.equal(result.status, 0, result.stdout + result.stderr);
      return result.stdout;
    };
    run(powershell7, ['-File', 'scripts/windows/Install-OEP.ps1', '-Source', browserRelease!, '-InstallRoot', fixture.install,
      '-DataRoot', fixture.data, '-DesktopShortcut']);
    const previous = JSON.parse(readFileSync(join(fixture.install, 'current.json'), 'utf8')).version as string;
    const shortcut = (name: string) => execFileSync(join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile', '-Command', `$s = (New-Object -ComObject WScript.Shell).CreateShortcut('${join(shortcuts, name)}'); $s.TargetPath + '|' + $s.Arguments`],
      { encoding: 'utf8', windowsHide: true }).trim();
    const browserShortcut = shortcut('start/OEP.lnk');
    const bundled = existsSync(join(fixture.install, previous, 'vendor/node/node.exe'));
    assert.match(browserShortcut, bundled ? /wscript\.exe\|.*Start-Bundled-OEP\.vbs/i : /powershell\.exe\|.*Start-OEP\.ps1/i);
    seedPhase3bFixture(fixture.data);
    const profileFile = join(fixture.data, 'web', 'profile', 'synthetic.txt');
    const sessions = () => {
      const db = new DatabaseSync(join(fixture.data, 'web', 'web.sqlite'), { readOnly: true });
      try { return db.prepare('SELECT id FROM web_sessions ORDER BY id').all().map(({ id }) => id); }
      finally { db.close(); }
    };
    assert.deepEqual(sessions(), ['hidden', 'visible']);

    // Run the setup bootstrap from a temporary working directory, as NSIS does.
    const plugins = join(fixture.root, 'nsSetup.tmp');
    mkdirSync(plugins);
    const archive = setupArchive();
    const log = join(fixture.root, 'setup.log');
    run(join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe'), ['-File',
      resolve('scripts/windows/Install-OEPDesktop.ps1'), ...archive.args, '-Log', log,
      '-InstallRoot', fixture.install, '-DataRoot', fixture.data], plugins);
    const current = JSON.parse(readFileSync(join(fixture.install, 'current.json'), 'utf8'));
    const desktopVersion = archive.version;
    assert.equal(current.version, desktopVersion, readFileSync(log, 'utf8'));
    assert.equal(JSON.parse(readFileSync(join(fixture.install, 'upgrade.journal.json'), 'utf8')).state, 'committed');
    assert.deepEqual(sessions(), ['hidden', 'visible']);
    assert.equal(readFileSync(profileFile, 'utf8'), 'original profile');
    const executable = join(fixture.install, desktopVersion, 'OEP.exe');
    // In maintenance test mode an upgrade does not carry the desktop shortcut over; real installs keep its state.
    assert.equal(shortcut('start/OEP.lnk'), executable + '|"--data-root=' + fixture.data + '"');

    // The upgraded data opens in the desktop window.
    const app = launch(executable, fixture.data, [], true);
    let page: Page | undefined;
    try {
      page = await attach(app.profile, (url) => /^http:\/\/127\.0\.0\.1:\d+\//.test(url));
      // The seeded project and model names come from the migrated Web database.
      await page.ready('document.body.innerText.includes("synthetic-secondary") && document.body.innerText.includes("synthetic-default")', 180_000);
      // The workbench finishes starting: assistants and sessions load (the stop button is enabled only then).
      // Model names render before the assistants request, so they alone do not prove a working start.
      await page.ready('document.querySelector("#stop")?.disabled === false', 60_000);
      assert.equal(await page.evaluate(`fetch('/api/bootstrap').then((r) => r.json())
        .then(({ csrf }) => fetch('/api/agents', { headers: { 'X-OEP-CSRF': csrf } })).then((r) => r.status)`), 200);
      // The fixture's seeded sessions have no OpenCode sessions behind them, so a new conversation shows the connection.
      await page.ready('document.querySelector("#new-session")?.disabled === false');
      const seeded = await page.evaluate<string | undefined>('document.querySelector("[aria-current=true]")?.dataset.session');
      await page.evaluate('document.querySelector("#new-session").click(); true');
      await page.ready(`document.querySelector("[aria-current=true]")?.dataset.session !== ${JSON.stringify(seeded ?? null)} &&
        ["已連線", "Connected"].includes(document.querySelector("#connection").textContent)`, 60_000);
      // An upgrade or rollback stops the desktop app through the maintenance scripts.
      const command = `$DataRoot = '${fixture.data}'; $SetupProgress = $true; . ./OEP-Maintenance.ps1; . ./OEP-Snapshot.ps1; . ./OEP-Upgrade.ps1; ` +
        `Stop-UpgradeLauncher '${fixture.install}' @{ version = '${desktopVersion}' }; 'stopped'`;
      const stop = spawnSync(powershell7, ['-NoProfile', '-NonInteractive', '-Command', command], {
        cwd: join(fixture.install, desktopVersion, 'scripts', 'windows'), encoding: 'utf8', timeout: 120_000, windowsHide: true, env: fixture.env,
      });
      assert.equal(stop.status, 0, stop.stderr);
      assert.match(stop.stdout, /OEP-RESTART/);
      assert.equal(await waitForExit(app.exited, 60_000), 0);
    } finally {
      page?.close();
      if (app.child.exitCode === null && app.child.pid) {
        spawnSync(join(process.env.SystemRoot!, 'System32/taskkill.exe'), ['/pid', String(app.child.pid), '/t', '/f'], { windowsHide: true });
      }
    }

    // Rollback returns the browser flavor, its shortcut and the pre-upgrade data.
    run(powershell7, ['-File', join(fixture.install, desktopVersion, 'scripts/windows/Rollback-OEP.ps1'),
      '-InstallRoot', fixture.install, '-DataRoot', fixture.data]);
    assert.equal(JSON.parse(readFileSync(join(fixture.install, 'current.json'), 'utf8')).version, previous);
    assert.equal(shortcut('start/OEP.lnk'), browserShortcut);
    assert.deepEqual(sessions(), ['hidden', 'visible']);
    assert.equal(readFileSync(profileFile, 'utf8'), 'original profile');
    await until(async () => leftovers(fixture.install, fixture.data).length === 0 || undefined, 20_000)
      .catch(() => assert.deepEqual(leftovers(fixture.install, fixture.data), []));
  } finally {
    // On Windows some files of the isolated data stay locked until this test process exits, although no
    // OEP, OpenCode or Python process is left (checked above). The folder is inside OEP_DATA_DIR.
    try { rmSync(fixture.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }); }
    catch { console.warn('Isolated test folder is still locked; remove it after the run: ' + fixture.root); }
  }
});

// The owner's upgrade: a browser-flavor installation that has run the previous version for a while (same schema, many
// kinds of saved state), upgraded by setup.exe from its temporary folder while the browser flavor's starters and its
// dedicated Edge are still running. Before the fix the reconcile step could not find its SQL definitions and rolled back.
test('setup upgrades a current browser-flavor installation from its temporary folder and ends leftovers', {
  skip: skipUpgrade, timeout: 900_000,
}, async () => {
  const fixture = maintenanceFixture();
  const edge = join(process.env['ProgramFiles(x86)']!, 'Microsoft', 'Edge', 'Application', 'msedge.exe');
  const profile = join(fixture.data, 'web-edge', 'profile');
  const killTree = (pid?: number) => {
    if (pid) spawnSync(join(process.env.SystemRoot!, 'System32/taskkill.exe'), ['/pid', String(pid), '/t', '/f'], { windowsHide: true });
  };
  const started: number[] = [];
  try {
    const shortcuts = join(fixture.root, 'shortcuts');
    for (const folder of ['start', 'desktop']) mkdirSync(join(shortcuts, folder), { recursive: true });
    Object.assign(fixture.env, { OEP_TEST_SHORTCUTS: shortcuts, OEP_DATA_DIR: fixture.root, OEP_TEST_ISOLATED_INSTALL: '1' });
    const install = spawnSync(powershell7, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', 'scripts/windows/Install-OEP.ps1',
      '-Source', browserRelease!, '-InstallRoot', fixture.install, '-DataRoot', fixture.data],
    { encoding: 'utf8', timeout: 600_000, windowsHide: true, env: fixture.env });
    assert.equal(install.status, 0, install.stdout + install.stderr);
    const previous = JSON.parse(readFileSync(join(fixture.install, 'current.json'), 'utf8')).version as string;
    const old = join(fixture.install, previous);
    // The previous version's own migration brings the seeded stores to its schema, as daily use would have.
    seedPhase3bFixture(fixture.data);
    const bundledNode = join(old, 'vendor/node/node.exe');
    const migrated = spawnSync(existsSync(bundledNode) ? bundledNode : process.execPath, ['--disable-warning=ExperimentalWarning',
      join(old, 'scripts/windows/migrate-data.ts'), fixture.data],
    { encoding: 'utf8', timeout: 120_000, windowsHide: true, env: { ...fixture.env, OEP_REPO_ROOT: old } });
    assert.equal(migrated.status, 0, migrated.stderr);
    const project = join(fixture.root, 'project');
    mkdirSync(project);
    seedCurrentBrowserFixture(fixture.data, project);
    const hasEdge = existsSync(edge);
    const edgeArgs = ['--headless=new', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', 'about:blank'];
    if (hasEdge) {
      // Real Edge profile files, written by a browser that then went away.
      const writer = spawn(edge, edgeArgs, { stdio: 'ignore', windowsHide: true });
      await until(async () => existsSync(join(profile, 'Local State')) || undefined, 30_000);
      await new Promise((done) => setTimeout(done, 3_000));
      killTree(writer.pid);
      await until(async () => leftovers(profile).length === 0 || undefined, 20_000);
    }
    const stores = ['web.sqlite', 'knowledge.sqlite', 'telegram.sqlite', 'telegram-chat.sqlite'];
    const counts = () => Object.fromEntries(stores.map((name) => {
      using db = new DatabaseSync(join(fixture.data, 'web', name), { readOnly: true });
      return [name, Object.fromEntries(db.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all()
        .map(({ name: table }) => [table, db.prepare(`SELECT count(*) AS total FROM "${String(table)}"`).get()?.total]))];
    }));
    const before = counts();
    const beforeWebVersion = (() => {
      using db = new DatabaseSync(join(fixture.data, 'web', 'web.sqlite'), { readOnly: true });
      return Number(db.prepare('PRAGMA user_version').get()?.user_version);
    })();
    assert.ok(Number(before['web.sqlite'].installed_skills) >= 14);
    assert.equal(before['web.sqlite'].scheduled_agent_tasks, 1);
    const skills = () => {
      using db = new DatabaseSync(join(fixture.data, 'web', 'web.sqlite'), { readOnly: true });
      return db.prepare('SELECT name FROM installed_skills ORDER BY name').all().map(({ name }) => name);
    };
    const skillsBefore = skills();
    for (const name of ['agent-browser', 'web-test', 'searxng-search', 'synthetic-owner-notes']) assert.ok(skillsBefore.includes(name));

    // Leftovers of the browser flavor: its Edge on the dedicated profile and two starters of this installation.
    if (hasEdge) started.push(spawn(edge, edgeArgs, { stdio: 'ignore', windowsHide: true }).pid!);
    const powershell = join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe');
    for (const script of ['runtime-job.ps1', 'Start-OEP.ps1']) {
      started.push(spawn(powershell, ['-NoProfile', '-NonInteractive', '-Command',
        `Start-Sleep -Seconds 900 # ${join(old, 'scripts', 'windows', script)}`], { stdio: 'ignore', windowsHide: true }).pid!);
    }
    const leftoverRoots = [join(old, 'scripts', 'windows'), profile];
    await until(async () => leftovers(...leftoverRoots).length >= (hasEdge ? 3 : 2) || undefined, 30_000);

    const plugins = join(fixture.root, 'nsCurrent.tmp');
    mkdirSync(plugins);
    const archive = setupArchive();
    const log = join(fixture.root, 'setup.log');
    const setup = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File',
      resolve('scripts/windows/Install-OEPDesktop.ps1'), ...archive.args, '-Log', log,
      '-InstallRoot', fixture.install, '-DataRoot', fixture.data], { encoding: 'utf8', timeout: 600_000, windowsHide: true, env: fixture.env, cwd: plugins });
    const setupLog = readFileSync(log, 'utf8');
    assert.equal(setup.status, 0, setupLog + setup.stderr);
    const desktopVersion = archive.version;
    assert.ok(setupLog.includes('已升級至 ' + desktopVersion + '。資料比對通過。'), setupLog);
    assert.equal(JSON.parse(readFileSync(join(fixture.install, 'current.json'), 'utf8')).version, desktopVersion);
    const journal = JSON.parse(readFileSync(join(fixture.install, 'upgrade.journal.json'), 'utf8'));
    assert.equal(journal.state, 'committed');
    const webMigration = journal.migration['web/web.sqlite'];
    assert.deepEqual([webMigration.before.userVersion, webMigration.after.userVersion], [beforeWebVersion, webLedgerVersion]);
    assert.deepEqual(leftovers(...leftoverRoots), []);
    assert.match(readFileSync(join(fixture.install, 'maintenance.log'), 'utf8'), /STOPPED LEFTOVER PROCESSES .*powershell\.exe=2/);
    // Existing tables keep their rows, and only the explicitly migrated Web tables are added.
    assert.deepEqual(counts(), {
      ...before,
      'web.sqlite': {
        ...(beforeWebVersion < attentionVersion && { attention_seen: 0, attention_observed: 0, attention_preferences: 0 }),
        ...(beforeWebVersion < projectsRootVersion && { web_project_settings: 0 }),
        ...(beforeWebVersion < hostGrantsVersion && { host_grants: 0, host_grant_uses: 0 }),
        ...before['web.sqlite'],
      },
    });
    assert.deepEqual(skills(), skillsBefore);
    if (hasEdge) assert.ok(existsSync(join(profile, 'Local State')));
    {
      using db = new DatabaseSync(join(fixture.data, 'web', 'web.sqlite'), { readOnly: true });
      assert.deepEqual(db.prepare('SELECT vault_id FROM agent_knowledge_reads WHERE agent_id=? ORDER BY vault_id').all('main')
        .map(({ vault_id }) => vault_id), ['synthetic-bench', currentVault]);
    }

    // The upgraded data opens in the desktop window and the workbench finishes starting.
    const app = launch(join(fixture.install, desktopVersion, 'OEP.exe'), fixture.data, [], true);
    let page: Page | undefined;
    try {
      page = await attach(app.profile, (url) => /^http:\/\/127\.0\.0\.1:\d+\//.test(url));
      await page.ready('document.querySelector("#stop")?.disabled === false', 180_000);
      assert.equal(await page.evaluate(`fetch('/api/bootstrap').then((r) => r.json())
        .then(({ csrf }) => fetch('/api/agents', { headers: { 'X-OEP-CSRF': csrf } })).then((r) => r.status)`), 200);
      const command = `$DataRoot = '${fixture.data}'; . ./OEP-Maintenance.ps1; . ./OEP-Snapshot.ps1; . ./OEP-Upgrade.ps1; ` +
        `Stop-UpgradeLauncher '${fixture.install}' @{ version = '${desktopVersion}' }; 'stopped'`;
      const stop = spawnSync(powershell7, ['-NoProfile', '-NonInteractive', '-Command', command], {
        cwd: join(fixture.install, desktopVersion, 'scripts', 'windows'), encoding: 'utf8', timeout: 120_000, windowsHide: true, env: fixture.env,
      });
      assert.equal(stop.status, 0, stop.stderr);
      assert.equal(await waitForExit(app.exited, 60_000), 0);
    } finally {
      page?.close();
      if (app.child.exitCode === null) killTree(app.child.pid);
    }
    await until(async () => leftovers(fixture.install, fixture.data).length === 0 || undefined, 20_000)
      .catch(() => assert.deepEqual(leftovers(fixture.install, fixture.data), []));
  } finally {
    for (const pid of started) killTree(pid);
    try { rmSync(fixture.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }); }
    catch { console.warn('Isolated test folder is still locked; remove it after the run: ' + fixture.root); }
  }
});


// The desktop service runs external helpers directly as the owner. In the test each helper is a .cmd launcher on its
// configured path that runs the fake helper CLI on OEP.exe; the service never searches the test computer for real CLIs.
// Checks run one at a time. The test also saves the Gateway search tool and applies a model change.
test('the packaged desktop app checks external helpers one at a time and saves model settings', { skip, timeout: 600_000 }, async (t) => {
  const root = dataDirectory();
  const gateway = await syntheticGateway('SYNTHETIC-SETTINGS-REPLY', 'SYNTHETIC-SETTINGS-PAGE', [alias, 'gpt-5.5']);
  gatewayURL = gateway.url;
  t.after(async () => { gatewayURL = 'http://example.invalid/v1'; await gateway.close(); });
  const version = JSON.parse(Buffer.from(unzipSync(readFileSync(release), { filter: ({ name }) => name === 'config/release.manifest.json' })
    ['config/release.manifest.json']).toString('utf8')).version as string;
  const releaseRoot = join(root, 'install', version);
  extract(release, releaseRoot);
  const executable = join(releaseRoot, 'OEP.exe');
  const data = join(root, 'data');
  mkdirSync(data);
  const helperBin = join(root, 'helper-bin');
  const geminiHome = join(root, 'gemini-home');
  mkdirSync(join(geminiHome, '.gemini'), { recursive: true });
  writeFileSync(join(geminiHome, '.gemini', 'oauth_creds.json'), '{"access_token":"synthetic"}');
  mkdirSync(helperBin);
  const helperPaths: Record<string, string> = {};
  for (const [provider, variable] of [['codex_cli', 'OEP_CODEX_CLI_PATH'], ['claude_code', 'OEP_CLAUDE_CODE_PATH'],
    ['cursor_agent', 'OEP_CURSOR_AGENT_PATH'], ['gemini_cli', 'OEP_GEMINI_CLI_PATH'], ['antigravity_cli', 'OEP_ANTIGRAVITY_CLI_PATH']]) {
    const launcher = join(helperBin, provider + '.cmd');
    writeFileSync(launcher, `@set ELECTRON_RUN_AS_NODE=1\r\n@"${executable}" "${resolve('tests/fixtures/external-helpers/fake-cli.mjs')}" ${provider} normal %*\r\n`);
    helperPaths[variable] = launcher;
  }
  const app = launch(executable, data, [], true, { ...helperPaths, GEMINI_CLI_HOME: geminiHome });
  type Helper = { provider: string; enabled: boolean; revision: number; available: boolean;
    status: { installation: string; login: string; version?: string; issue?: string } };
  const ready = (found: string) => ({ installation: 'detected', login: 'signedIn', version: found });
  const versions: Record<string, string> = { codex_cli: '1.2.3', claude_code: '1.2.3', cursor_agent: '2026.11.22-e9042b2',
    gemini_cli: '1.2.3', antigravity_cli: '1.5.25' };
  const expected = Object.entries(versions).map(([provider, found]) =>
    [provider, { ...ready(found), login: provider === 'antigravity_cli' ? 'signedOut' : 'signedIn' }]);
  const statuses = (helpers: Helper[]) => helpers.map(({ provider, status: { installation, login, version: found } }) =>
    [provider, { installation, login, version: found }]);
  let page: Page | undefined;
  try {
    page = await attach(app.profile, (url) => /^http:\/\/127\.0\.0\.1:\d+\//.test(url));
    await page.ready('document.querySelector("#stop")?.disabled === false', 90_000);
    // The start checks every helper by itself, enabled or not (1.0.33), so none stays unchecked.
    const allChecked = JSON.stringify(expected);
    const first = page;
    await until(async () => JSON.stringify(statuses(await first.api<Helper[]>('/api/settings/external-helpers'))) === allChecked || undefined, 120_000);
    await page.evaluate(`document.querySelector('#open-settings').click(); document.querySelector('[data-section=model]').click(); true`);
    await page.ready('!document.querySelector("#settings-model").hidden');
    await page.ready(`[...document.querySelectorAll('#provider-list [data-provider]')].map((entry) => entry.dataset.provider).join() ===
      'gateway,codex_cli,claude_code,cursor_agent,gemini_cli,antigravity_cli'`);

    // 「全部重新檢查」 checks each helper in turn, including the signed-out Antigravity profile.
    // Element actions, not pointer coordinates: the settings layout moves while helper rows render.
    await page.evaluate(`document.querySelector('#recheck-providers').click(); true`);
    await page.ready(`document.querySelector('#providers-checked').textContent === '剛剛檢查'`, 120_000);
    const checked = await page.api<Helper[]>('/api/settings/external-helpers');
    assert.deepEqual(statuses(checked), expected);
    assert.equal(await page.evaluate(`document.querySelector('#external-helper-settings-status').textContent`), '');
    await page.ready(`document.querySelectorAll('#provider-list [data-helper-row] .provider-ready').length === 4 &&
      !document.querySelector('#provider-list [data-helper-row] .provider-warning')`);
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('#provider-list [data-helper-row] .provider-copy > small:first-of-type')]
      .map((entry) => entry.textContent)`), Object.values(versions));

    // Enable Codex. A restart forgets every check; the service checks enabled helpers again by itself.
    const codex = checked.find(({ provider }) => provider === 'codex_cli')!;
    await page.api('/api/settings/external-helpers', { provider: 'codex_cli', enabled: true, revision: codex.revision });

    // 「預設搜尋工具 → 儲存」 stores the Gateway search tool.
    await page.ready(`document.querySelectorAll('#gateway-search-default option[value="synthetic-search"]').length === 1`);
    await page.evaluate(`{ const select = document.querySelector('#gateway-search-default'); select.value = 'synthetic-search';
      select.dispatchEvent(new Event('change')); true }`);
    await page.ready(`document.querySelector('#gateway-search-save').disabled === false`);
    await page.evaluate(`document.querySelector('#gateway-search-settings').requestSubmit(); true`);
    await page.ready(`document.querySelector('#gateway-search-status').textContent === '已儲存預設搜尋工具。'`);
    const search = { tools: ['synthetic-search', 'synthetic-news'], selected: 'synthetic-search', available: true };
    assert.deepEqual(await page.api('/api/settings/model/gateway/search'), search);

    // 「儲存並套用」 with a newly selected model restarts the service on a new port, and the window follows it.
    const origin = await page.evaluate<string>('location.origin');
    await page.evaluate(`document.querySelector('#model-health input[type=checkbox][value="gpt-5.5"]').click(); true`);
    await page.ready(`document.querySelector('#save-model').disabled === false`);
    await page.evaluate(`document.querySelector('#model-settings').requestSubmit(); true`);
    page.close();
    page = await attach(app.profile, (url) => /^http:\/\/127\.0\.0\.1:\d+\//.test(url) && !url.startsWith(origin + '/'));
    await page.ready('document.querySelector("#stop")?.disabled === false', 120_000);
    await page.evaluate(`document.querySelector('#open-settings').click(); document.querySelector('[data-section=model]').click(); true`);
    await page.ready(`document.querySelector('#model-settings-status').textContent === '已套用'`, 60_000);
    assert.ok((await page.api<{ selected: string[] }>('/api/settings/model')).selected.includes('gpt-5.5'));
    const current = page;
    await until(async () => (await current.api<{ externalModels: { provider: string; available: boolean }[] }>('/api/agents'))
      .externalModels.some(({ provider, available }) => provider === 'codex_cli' && available) || undefined, 60_000);
    await until(async () => JSON.stringify(statuses(await current.api<Helper[]>('/api/settings/external-helpers'))) === allChecked || undefined, 120_000);
    assert.deepEqual(await page.api('/api/settings/model/gateway/search'), search);
    await page.evaluate('document.querySelector("#open-settings").click(); document.querySelector("[data-section=runtime]").click(); document.querySelector("#stop").click(); document.querySelector("#stop-confirm").click(); true');
    assert.equal(await waitForExit(app.exited, 60_000), 0);
  } finally {
    page?.close();
    if (app.child.exitCode === null && app.child.pid) {
      spawnSync(join(process.env.SystemRoot!, 'System32/taskkill.exe'), ['/pid', String(app.child.pid), '/t', '/f'], { windowsHide: true });
    }
  }
  await until(async () => leftovers(releaseRoot, data).length === 0 || undefined, 20_000)
    .catch(() => assert.deepEqual(leftovers(releaseRoot, data), []));
});
