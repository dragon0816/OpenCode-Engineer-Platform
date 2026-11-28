import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { unzipSync } from 'fflate';
import { until, waitForExit } from '../../scripts/phase0/probe-http.ts';
import { samplePlugin } from '../fixtures/plugins/package.ts';
import { seedPhase3bFixture } from '../fixtures/upgrade/phase3b.ts';
import { maintenanceFixture } from './maintenance-fixture.ts';
import { dataDirectory } from './test-data.ts';

// Drives the packaged desktop app from the build output against isolated data and a
// synthetic Gateway. OEP_TEST_DESKTOP_RELEASE names the desktop ZIP from npm run build:desktop.
const release = resolve(process.env.OEP_TEST_DESKTOP_RELEASE ?? 'dist/OEP-0.0.0-windows-x64-desktop.zip');
const skip = process.platform !== 'win32' || !existsSync(release);
// The synthetic Gateway address never resolves, so no model request leaves the machine.
const syntheticGateway = 'http://example.invalid/v1';
const powershell7 = join(process.env.ProgramFiles!, 'PowerShell', '7', 'pwsh.exe');

function extract(zip: string, destination: string) {
  for (const [name, bytes] of Object.entries(unzipSync(readFileSync(zip)))) {
    const target = join(destination, ...name.split('/'));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bytes);
  }
}

const jsonLines = (path: string) => existsSync(path) ?
  readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [];

function launch(executable: string, data: string, args: string[] = [], primary = false) {
  // A port file left by the previous run of the same profile must not be mistaken for this one.
  if (primary) rmSync(join(data + '.desktop', 'DevToolsActivePort'), { force: true });
  const child = spawn(executable, [`--data-root=${data}`, '--remote-debugging-port=0', ...args], {
    cwd: dirname(executable), stdio: 'ignore',
    env: { ...process.env, OEP_DESKTOP_E2E: '1', OEP_DATA_DIR: data, OEP_LITELLM_BASE_URL: syntheticGateway,
      OEP_LITELLM_API_KEY: randomUUID(), OEP_MODEL_ALIAS: 'gpt-5.4-mini' },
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
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(String(data));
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
  const targets = async () => (await pageTargets(port)).filter((item) => item.type === 'page');
  const click = async (selector: string) => {
    const box = await evaluate<{ x: number; y: number }>(`(() => { const r = document.querySelector(${JSON.stringify(selector)})` +
      '.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()');
    for (const type of ['mousePressed', 'mouseReleased']) {
      await command('Input.dispatchMouseEvent', { type, x: box.x, y: box.y, button: 'left', clickCount: 1 });
    }
  };
  return { url: target.url, command, evaluate, ready, targets, click, port, close: () => socket.close() };
}

async function installPlugin(page: Page, file: string) {
  const { root } = await page.command<{ root: { nodeId: number } }>('DOM.getDocument');
  const { nodeId } = await page.command<{ nodeId: number }>('DOM.querySelector', { nodeId: root.nodeId, selector: '#plugin-file' });
  await page.command('DOM.setFileInputFiles', { nodeId, files: [file] });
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
    ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8' }).trim());
}

// Processes started from the release or working on the isolated data, which must all be gone after a stop.
function leftovers(...roots: string[]) {
  const listing = execFileSync(join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe'), ['-NoProfile',
    '-NonInteractive', '-Command', 'Get-CimInstance Win32_Process | Select-Object ProcessId,Name,ExecutablePath,CommandLine | ConvertTo-Json -Compress'],
  { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const processes = JSON.parse(listing) as { ProcessId: number; Name: string; ExecutablePath: string | null; CommandLine: string | null }[];
  const lower = roots.map((path) => path.toLowerCase());
  return processes.filter(({ ExecutablePath, CommandLine }) =>
    lower.some((path) => ExecutablePath?.toLowerCase().startsWith(path) || CommandLine?.toLowerCase().includes(path)))
    .map(({ ProcessId, Name }) => ProcessId + ' ' + Name);
}

test('the packaged desktop app pairs, guards its window, installs plugins and stops cleanly', { skip, timeout: 600_000 }, async () => {
  const root = dataDirectory();
  const install = join(root, 'install');
  const version = JSON.parse(Buffer.from(unzipSync(readFileSync(release), { filter: ({ name }) => name === 'config/release.manifest.json' })
    ['config/release.manifest.json']).toString('utf8')).version as string;
  const releaseRoot = join(install, version);
  extract(release, releaseRoot);
  const executable = join(releaseRoot, 'OEP.exe');
  const data = join(root, 'data');
  mkdirSync(data);
  const appData = join(process.env.APPDATA!, 'OEP');
  const appDataBefore = existsSync(appData);
  const first = launch(executable, data, [], true);
  let page: Page | undefined;
  try {
    page = await attach(first.profile, (url) => /^http:\/\/127\.0\.0\.1:\d+\//.test(url));
    const origin = new URL(page.url).origin;
    await page.ready('document.querySelector("#stop")?.disabled === false', 90_000);
    assert.equal(await page.evaluate('location.origin'), origin);
    // The pairing ticket is consumed and removed from the address.
    assert.equal(await page.evaluate('location.hash.includes("pair=")'), false);
    assert.equal(await page.evaluate('fetch("/api/bootstrap").then((r) => r.status)'), 200);
    // Renderer isolation: no Node globals and no Electron preload bridge.
    assert.deepEqual(await page.evaluate('[typeof require, typeof process, typeof module, typeof window.electron]'),
      ['undefined', 'undefined', 'undefined', 'undefined']);
    assert.match(await page.evaluate<string>('navigator.userAgent'), /Electron\//);
    // Dictation is hidden in the desktop window; Settings says why (temporary decision, DECISIONS 2026-11-28).
    await page.evaluate(`document.querySelector('#open-settings').click(); document.querySelector('[data-section=input]').click(); true`);
    await page.ready('!document.querySelector("#settings-input").hidden');
    assert.deepEqual(await page.evaluate(`[document.querySelector('#microphone').hidden, document.querySelector('#enable-microphone').disabled,
      document.querySelector('#enable-microphone').closest('label').hidden, document.querySelector('#microphone-settings-help').hidden,
      document.querySelector('#microphone-desktop-note').hidden, document.querySelector('#microphone-desktop-note').textContent]`),
    [true, true, true, true, false, '桌面版暫不支援語音聽寫；需要時可用瀏覽器版開啟 OEP。']);
    await page.evaluate(`document.querySelector('#close-settings').click(); true`);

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

    // Plugin installation through the Capabilities file input: a synthetic plugin and the BI plugin archive.
    const synthetic = join(root, 'synthetic.oepplugin');
    writeFileSync(synthetic, samplePlugin({ range: '>=1.0.0', body: 'Synthetic desktop plugin' }));
    await page.evaluate('document.querySelector("#open-capabilities").click()');
    await page.ready('!document.querySelector("#capabilities-view").hidden');
    await installPlugin(page, synthetic);
    await installPlugin(page, join(releaseRoot, 'plugins', 'BI-Knowledge.oepplugin'));
    const plugins = await page.evaluate<{ id: string; enabled?: boolean }[]>('fetch("/api/plugins").then((r) => r.json())');
    assert.deepEqual(plugins.map(({ id }) => id).sort(), ['oep.bi-knowledge', 'oep.synthetic']);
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
        cwd: join(releaseRoot, 'scripts', 'windows'), encoding: 'utf8', timeout: 120_000,
        env: { ...process.env, OEP_MAINTENANCE_TEST: '1', OEP_TEST_ISOLATED_INSTALL: '1', OEP_DATA_DIR: root },
      });
      assert.equal(stop.status, 0, stop.stderr);
      assert.match(stop.stdout, /stopped/);
    } else {
      await page.evaluate('document.querySelector("#stop").click(); true');
    }
    assert.equal(await waitForExit(first.exited, 60_000), 0);
  } finally {
    page?.close();
    if (first.child.exitCode === null && first.child.pid) {
      spawnSync(join(process.env.SystemRoot!, 'System32/taskkill.exe'), ['/pid', String(first.child.pid), '/t', '/f']);
    }
  }
  await until(async () => leftovers(releaseRoot, data).length === 0 || undefined, 20_000)
    .catch(() => assert.deepEqual(leftovers(releaseRoot, data), []));
  assert.ok(readdirSync(join(first.profile, 'logs')).includes('service.log'));
  // Chromium data stays in the profile beside the data root, never in roaming AppData.
  assert.equal(existsSync(appData), appDataBefore);

  // A logon start waits hidden; a launch shows it; the page's stop button ends everything.
  const background = launch(executable, data, ['--background'], true);
  try {
    page = await attach(background.profile, (url) => /^http:\/\/127\.0\.0\.1:\d+\//.test(url));
    await page.ready('document.querySelector("#stop")?.disabled === false', 90_000);
    // A never-shown Electron window still reports a visible page, so ask Windows instead.
    assert.equal(closeWindows(background.child.pid!, false), 0);
    const opener = launch(executable, data);
    assert.equal(await waitForExit(opener.exited, 30_000), 0);
    await until(async () => closeWindows(background.child.pid!, false) >= 1 || undefined, 15_000);
    await page.evaluate('document.querySelector("#stop").click(); true');
    assert.equal(await waitForExit(background.exited, 60_000), 0);
  } finally {
    page?.close();
    if (background.child.exitCode === null && background.child.pid) {
      spawnSync(join(process.env.SystemRoot!, 'System32/taskkill.exe'), ['/pid', String(background.child.pid), '/t', '/f']);
    }
  }
  await until(async () => leftovers(releaseRoot, data).length === 0 || undefined, 20_000)
    .catch(() => assert.deepEqual(leftovers(releaseRoot, data), []));

  // The tray menu's 「停止服務並結束」 stops the service first and then the shell, leaving nothing running.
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
      spawnSync(join(process.env.SystemRoot!, 'System32/taskkill.exe'), ['/pid', String(tray.child.pid), '/t', '/f']);
    }
  }
  await until(async () => leftovers(releaseRoot, data).length === 0 || undefined, 20_000)
    .catch(() => assert.deepEqual(leftovers(releaseRoot, data), []));
});

// OEP_TEST_BROWSER_RELEASE names a bundled (browser flavor) ZIP of an older version.
const browserRelease = process.env.OEP_TEST_BROWSER_RELEASE && resolve(process.env.OEP_TEST_BROWSER_RELEASE);
test('the desktop installer upgrades a browser-flavor installation, keeps its data and rolls back', {
  skip: skip || !browserRelease || !existsSync(powershell7), timeout: 900_000,
}, async () => {
  const fixture = maintenanceFixture();
  try {
    const shortcuts = join(fixture.root, 'shortcuts');
    for (const folder of ['start', 'desktop']) mkdirSync(join(shortcuts, folder), { recursive: true });
    Object.assign(fixture.env, { OEP_TEST_SHORTCUTS: shortcuts, OEP_DATA_DIR: fixture.root, OEP_TEST_ISOLATED_INSTALL: '1' });
    const run = (shell: string, args: string[]) => {
      const result = spawnSync(shell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', ...args],
        { encoding: 'utf8', timeout: 600_000, env: fixture.env });
      assert.equal(result.status, 0, result.stdout + result.stderr);
      return result.stdout;
    };
    run(powershell7, ['-File', 'scripts/windows/Install-OEP.ps1', '-Source', browserRelease!, '-InstallRoot', fixture.install,
      '-DataRoot', fixture.data, '-DesktopShortcut']);
    const previous = JSON.parse(readFileSync(join(fixture.install, 'current.json'), 'utf8')).version as string;
    seedPhase3bFixture(fixture.data);
    const profileFile = join(fixture.data, 'web', 'profile', 'synthetic.txt');
    const sessions = () => {
      const db = new DatabaseSync(join(fixture.data, 'web', 'web.sqlite'), { readOnly: true });
      try { return db.prepare('SELECT id FROM web_sessions ORDER BY id').all().map(({ id }) => id); }
      finally { db.close(); }
    };
    assert.deepEqual(sessions(), ['hidden', 'visible']);

    // The same bootstrap that setup.exe runs, from the extracted desktop release.
    const source = join(fixture.root, 'desktop-source');
    extract(release, source);
    const log = join(fixture.root, 'setup.log');
    run(join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe'), ['-File',
      join(source, 'scripts/windows/Install-OEPDesktop.ps1'), '-Source', source, '-Log', log,
      '-InstallRoot', fixture.install, '-DataRoot', fixture.data]);
    const current = JSON.parse(readFileSync(join(fixture.install, 'current.json'), 'utf8'));
    const desktopVersion = JSON.parse(readFileSync(join(source, 'config/release.manifest.json'), 'utf8')).version;
    assert.equal(current.version, desktopVersion, readFileSync(log, 'utf8'));
    assert.equal(JSON.parse(readFileSync(join(fixture.install, 'upgrade.journal.json'), 'utf8')).state, 'committed');
    assert.deepEqual(sessions(), ['hidden', 'visible']);
    assert.equal(readFileSync(profileFile, 'utf8'), 'original profile');
    const shortcut = (name: string) => execFileSync(join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile', '-Command', `$s = (New-Object -ComObject WScript.Shell).CreateShortcut('${join(shortcuts, name)}'); $s.TargetPath + '|' + $s.Arguments`],
      { encoding: 'utf8' }).trim();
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
      const command = `$DataRoot = '${fixture.data}'; . ./OEP-Maintenance.ps1; . ./OEP-Snapshot.ps1; . ./OEP-Upgrade.ps1; ` +
        `Stop-UpgradeLauncher '${fixture.install}' @{ version = '${desktopVersion}' }; 'stopped'`;
      const stop = spawnSync(powershell7, ['-NoProfile', '-NonInteractive', '-Command', command], {
        cwd: join(fixture.install, desktopVersion, 'scripts', 'windows'), encoding: 'utf8', timeout: 120_000, env: fixture.env,
      });
      assert.equal(stop.status, 0, stop.stderr);
      assert.equal(await waitForExit(app.exited, 60_000), 0);
    } finally {
      page?.close();
      if (app.child.exitCode === null && app.child.pid) {
        spawnSync(join(process.env.SystemRoot!, 'System32/taskkill.exe'), ['/pid', String(app.child.pid), '/t', '/f']);
      }
    }

    // Rollback returns the browser flavor, its shortcut and the pre-upgrade data.
    run(powershell7, ['-File', join(fixture.install, desktopVersion, 'scripts/windows/Rollback-OEP.ps1'),
      '-InstallRoot', fixture.install, '-DataRoot', fixture.data]);
    assert.equal(JSON.parse(readFileSync(join(fixture.install, 'current.json'), 'utf8')).version, previous);
    assert.match(shortcut('start/OEP.lnk'), /wscript\.exe\|.*Start-Bundled-OEP\.vbs/i);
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
