import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import { test } from 'node:test';
import { desktopOptions } from '../../apps/desktop/src/options.ts';
import {
  downloadAllowed, externalURL, navigationDecision, permissionAllowed, permissionCheckAllowed, serviceOrigin, zoomShortcut,
} from '../../apps/desktop/src/policy.ts';
import { ServiceProcess, type ChildLike } from '../../apps/desktop/src/service.ts';
import { DesktopShell, type ShellDeps, type WindowLike } from '../../apps/desktop/src/shell.ts';
import { desktopText } from '../../apps/desktop/src/text.ts';
import { attentionFragment, attentionUpdate, DesktopAttention, type AttentionDeps } from '../../apps/desktop/src/attention.ts';
import { badgeLabel, badgePng } from '../../apps/desktop/src/badge.ts';

const origin = 'http://127.0.0.1:49152';
const pair = origin + '/#pair=ticket';
// Built at run time so the repository holds no URL with embedded credentials.
const withLogin = (url: string) => Object.assign(new URL(url), { username: 'someone', password: 'x' }).href;

test('the shell trusts only the loopback origin the service reported', () => {
  assert.equal(serviceOrigin(pair), origin);
  for (const url of ['https://127.0.0.1:49152/', 'http://localhost:49152/', 'http://127.0.0.1/', withLogin('http://127.0.0.1:1/'),
    'http://192.0.2.1:49152/', 'not a url']) assert.throws(() => serviceOrigin(url), /loopback/);
});

test('top-level navigation stays on the service origin and web links go to the default browser', () => {
  assert.equal(navigationDecision(origin + '/settings', origin), 'allow');
  assert.equal(navigationDecision(origin + '/#pair=other', origin), 'allow');
  assert.equal(navigationDecision('https://example.com/docs?q=1', origin), 'external');
  assert.equal(navigationDecision('http://example.com/', origin), 'external');
  for (const url of ['http://127.0.0.1:49153/', 'http://localhost:49152/', 'http://127.1.2.3/', 'http://[::1]:49152/',
    'http://0.0.0.0:49152/', 'http://foo.localhost/', 'file:///C:/Windows/win.ini', 'javascript:alert(1)',
    'data:text/html,hi', 'ms-settings:privacy', withLogin('https://example.com/'), 'chrome://settings', 'about:blank']) {
    assert.equal(navigationDecision(url, origin), 'deny', url);
  }
  // Before the service is ready nothing is trusted.
  assert.equal(navigationDecision(origin + '/', undefined), 'deny');
  assert.equal(externalURL('https://example.com/a b'), 'https://example.com/a%20b');
  assert.equal(externalURL('http://[::ffff:127.0.0.1]:1/'), undefined);
});

test('the microphone is granted only for audio on the OEP page, and other permissions are denied', () => {
  const base = { origin, requestingUrl: origin + '/', isMainFrame: true };
  assert.equal(permissionAllowed({ ...base, permission: 'media', mediaTypes: ['audio'] }), true);
  assert.equal(permissionAllowed({ ...base, permission: 'clipboard-sanitized-write' }), true);
  for (const request of [
    { ...base, permission: 'media', mediaTypes: ['video'] },
    { ...base, permission: 'media', mediaTypes: ['audio', 'video'] },
    { ...base, permission: 'media', mediaTypes: [] },
    { ...base, permission: 'media' },
    { ...base, permission: 'media', mediaTypes: ['audio'], isMainFrame: false },
    { ...base, permission: 'media', mediaTypes: ['audio'], requestingUrl: 'https://example.com/' },
    { ...base, permission: 'media', mediaTypes: ['audio'], origin: undefined },
    { ...base, permission: 'notifications' },
    { ...base, permission: 'geolocation' },
    { ...base, permission: 'openExternal' },
    { ...base, permission: 'fullscreen', requestingUrl: 'https://example.com/' },
  ]) assert.equal(permissionAllowed(request), false, JSON.stringify(request));
  assert.equal(permissionCheckAllowed('media', origin, origin, 'audio'), true);
  assert.equal(permissionCheckAllowed('media', origin + '/', origin, 'audio'), true);
  assert.equal(permissionCheckAllowed('media', 'http://127.0.0.1:49153/', origin, 'audio'), false);
  assert.equal(permissionCheckAllowed('media', origin + '/', undefined, 'audio'), false);
  assert.equal(permissionCheckAllowed('media', origin, origin, 'video'), false);
  assert.equal(permissionCheckAllowed('media', 'https://example.com', origin, 'audio'), false);
  assert.equal(permissionCheckAllowed('notifications', origin, origin), false);
  assert.equal(downloadAllowed(origin + '/api/files/1', origin), true);
  assert.equal(downloadAllowed('blob:' + origin + '/0f0c', origin), true);
  assert.equal(downloadAllowed('https://example.com/file.exe', origin), false);
  assert.equal(downloadAllowed('blob:https://example.com/0f0c', origin), false);
});

test('shortcut arguments select the data root and keep the browser profile beside it', () => {
  const env = { LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local' };
  const exe = 'C:\\Users\\a\\AppData\\Local\\Programs\\OEP\\1.1.0\\OEP.exe';
  const standard = desktopOptions([exe], env, exe);
  assert.equal(standard.dataRoot, join(env.LOCALAPPDATA, 'OEP'));
  assert.equal(standard.profile, join(env.LOCALAPPDATA, 'OEP') + '.desktop');
  assert.equal(standard.releaseRoot, 'C:\\Users\\a\\AppData\\Local\\Programs\\OEP\\1.1.0');
  assert.equal(standard.background, false);
  const chosen = desktopOptions([exe, '--data-root=D:\\OEP data\\', '--background'], { ...env, OEP_DATA_DIR: 'E:\\x' }, exe);
  assert.equal(chosen.dataRoot, 'D:\\OEP data');
  assert.equal(chosen.background, true);
  assert.equal(desktopOptions([exe], { ...env, OEP_DATA_DIR: 'E:\\x' }, exe).dataRoot, 'E:\\x');
  assert.throws(() => desktopOptions([exe, '--data-root=relative'], env, exe), /absolute/);
  assert.throws(() => desktopOptions([exe, '--data-root=C:\\'], env, exe), /drive root/);
  assert.throws(() => desktopOptions([exe], {}, exe), /absolute/);
});

class FakeChild extends EventEmitter implements ChildLike {
  pid = 4242;
  connected = true;
  exitCode: number | null = null;
  sent: unknown[] = [];
  kills = 0;
  onSend?: (message: unknown) => void;
  send(message: unknown) { this.sent.push(message); queueMicrotask(() => this.onSend?.(message)); return true; }
  kill() { this.kills++; return true; }
  finish(code: number | null) { this.exitCode = code; this.connected = false; this.emit('exit', code); }
}

function serviceWith(child: FakeChild, pickFolder?: ConstructorParameters<typeof ServiceProcess>[1]['pickFolder']) {
  const events: string[] = [];
  const service = new ServiceProcess(child, {
    ready: (url) => events.push('ready ' + url),
    reopen: () => events.push('reopen'),
    busy: () => events.push('busy'),
    failed: (message) => events.push('failed ' + message),
    attention: (update) => events.push('attention ' + JSON.stringify(update)),
    pickFolder,
    exit: (code, requested) => events.push(`exit ${code} ${requested}`),
  });
  return { service, events };
}

test('the desktop shell dispatches a folder request and returns only the selected path', async () => {
  const child = new FakeChild();
  const folder = join('Synthetic', 'folder');
  serviceWith(child, async (locale, purpose) => {
    assert.deepEqual([locale, purpose], ['zh-TW', 'bi-sources']);
    return [folder];
  });
  child.emit('message', { type: 'pick-folder', id: 1, locale: 'invalid', purpose: 'bi-sources' });
  child.emit('message', { type: 'pick-folder', id: 2, locale: 'zh-TW', purpose: 'bi-sources' });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(child.sent, [{ type: 'picked-folder', id: 2, paths: [folder] }]);
});

test('the service supervisor relays readiness and pairs again on request', async () => {
  const child = new FakeChild();
  const { service, events } = serviceWith(child);
  child.emit('message', { type: 'ready', url: pair });
  child.emit('message', { type: 'reopen' });
  child.emit('message', { type: 'ready' });
  child.emit('message', 'noise');
  child.onSend = (message) => {
    const { id } = message as { id: number };
    child.emit('message', { type: 'pair', id, url: origin + '/#pair=fresh' });
  };
  assert.equal(await service.requestPair(), origin + '/#pair=fresh');
  child.onSend = undefined;
  assert.equal(await service.requestPair(5), undefined);
  assert.deepEqual(events, ['ready ' + pair, 'reopen']);
  assert.equal(service.running, true);
});

test('stopping the service is graceful, and a service that hangs is terminated', async () => {
  const graceful = new FakeChild();
  const first = serviceWith(graceful);
  graceful.onSend = (message) => { if ((message as { type: string }).type === 'stop') graceful.finish(0); };
  assert.equal(await first.service.stop(1_000), 0);
  assert.equal(graceful.kills, 0);
  assert.deepEqual(first.events, ['exit 0 true']);
  assert.equal(first.service.running, false);

  const hung = new FakeChild();
  const second = serviceWith(hung);
  hung.kill = () => { hung.kills++; queueMicrotask(() => hung.finish(null)); return true; };
  assert.equal(await second.service.stop(10), null);
  assert.equal(hung.kills, 1);
  assert.deepEqual(second.events, ['exit null true']);

  const crashed = new FakeChild();
  const third = serviceWith(crashed);
  crashed.finish(3);
  assert.deepEqual(third.events, ['exit 3 false']);
  assert.equal(await third.service.stop(), 3);
});

class FakeWindow implements WindowLike {
  visible = false;
  minimized = false;
  destroyed = false;
  loaded: string[] = [];
  focused = 0;
  isDestroyed() { return this.destroyed; }
  isVisible() { return this.visible; }
  isMinimized() { return this.minimized; }
  restore() { this.minimized = false; }
  show() { this.visible = true; }
  hide() { this.visible = false; }
  focus() { this.focused++; }
  async loadURL(url: string) { this.loaded.push(url); }
}

function shellWith(overrides: Partial<ShellDeps> = {}, service?: { running: boolean; stop(): Promise<number | null>;
  requestPair(): Promise<string | undefined> }) {
  const window = new FakeWindow();
  const log: string[] = [];
  let noticeShown = false;
  const exits: number[] = [];
  let origin: string | undefined;
  const shell = new DesktopShell({
    text: desktopText('zh-TW'), background: false, window: () => window, service: () => service,
    setOrigin: (value) => { origin = value; }, setStatus: (status) => log.push('status ' + status),
    notify: async (title) => { log.push('notice ' + title); }, closeNoticeShown: () => noticeShown,
    markCloseNoticeShown: () => { noticeShown = true; }, exit: (code) => exits.push(code), ...overrides,
  });
  return { shell, window, log, exits, origin: () => origin };
}

test('tray labels use the agreed wording in Traditional Chinese and English', () => {
  assert.equal(desktopText('zh-TW').open, '開啟 OEP');
  assert.equal(desktopText('zh-TW').stopAndQuit, '結束 OEP');
  assert.equal(desktopText('zh-CN').stopAndQuit, '結束 OEP');
  assert.equal(desktopText('en-US').open, 'Open OEP');
  assert.equal(desktopText('en-US').stopAndQuit, 'Quit OEP');
});

test('the window shows the paired workbench, and a second launch focuses it', async () => {
  const { shell, window, origin } = shellWith();
  shell.onReady(pair);
  assert.equal(origin(), 'http://127.0.0.1:49152');
  assert.deepEqual(window.loaded, [pair]);
  assert.equal(window.visible, true);
  window.hide();
  window.minimized = true;
  shell.open();
  assert.equal(window.visible, true);
  assert.equal(window.minimized, false);
  assert.equal(window.focused, 2);
  const workbench = 'http://127.0.0.1:49152/';
  shell.onReady(workbench);
  assert.equal(origin(), 'http://127.0.0.1:49152');
  assert.deepEqual(window.loaded, [pair, workbench]);
  // Other restarts may issue a new origin and pairing URL.
  shell.onReady('http://127.0.0.1:50000/#pair=again');
  assert.equal(origin(), 'http://127.0.0.1:50000');
  assert.throws(() => shell.onReady('https://example.com/#pair=x'), /loopback/);
});

test('a logon start stays in the notification area until opened', () => {
  const { shell, window } = shellWith({ background: true });
  shell.onReady(pair);
  assert.deepEqual(window.loaded, [pair]);
  assert.equal(window.visible, false);
  shell.open();
  assert.equal(window.visible, true);
});

test('closing the window keeps OEP running and explains this once', () => {
  const { shell, window, log, exits } = shellWith();
  shell.onReady(pair);
  let prevented = 0;
  const event = { preventDefault: () => { prevented++; } };
  shell.onWindowClose(event);
  shell.open();
  shell.onWindowClose(event);
  assert.equal(prevented, 2);
  assert.equal(window.visible, false);
  assert.deepEqual(log.filter((line) => line.startsWith('notice')), ['notice OEP 仍在背景執行']);
  assert.deepEqual(exits, []);
});

test('the tray stop action stops the service before the shell exits', async () => {
  const order: string[] = [];
  let running = true;
  const service = {
    get running() { return running; },
    stop: async () => { order.push('stop'); running = false; return 0; },
    requestPair: async () => undefined,
  };
  const { shell, window, log, exits } = shellWith({ exit: (code) => order.push('exit ' + code) }, service);
  shell.onReady(pair);
  let prevented = false;
  shell.onBeforeQuit({ preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);
  await shell.stopAndQuit();
  await shell.onServiceExit(0, true);
  assert.deepEqual(order, ['stop', 'exit 0']);
  assert.equal(window.visible, false);
  assert.ok(log.includes('status OEP 正在停止…'));
  assert.deepEqual(exits, []);
  // Once the service is gone, Windows may quit the shell directly.
  prevented = false;
  shell.onBeforeQuit({ preventDefault: () => { prevented = true; } });
  assert.equal(prevented, false);
  // After quitting starts, closing the window is not intercepted.
  let closePrevented = false;
  shell.onWindowClose({ preventDefault: () => { closePrevented = true; } });
  assert.equal(closePrevented, false);
});

test('a stop from the web page closes the shell, while a crash reports the failure', async () => {
  const stopped = shellWith();
  stopped.shell.onReady(pair);
  await stopped.shell.onServiceExit(0, false);
  assert.deepEqual(stopped.exits, [0]);
  assert.deepEqual(stopped.log.filter((line) => line.startsWith('notice')), []);

  const crashed = shellWith();
  crashed.shell.onReady(pair);
  await crashed.shell.onServiceExit(1, false);
  assert.deepEqual(crashed.exits, [1]);
  assert.deepEqual(crashed.log.filter((line) => line.startsWith('notice')), ['notice OEP 已停止']);
  assert.equal(crashed.origin(), undefined);

  const failed = shellWith();
  let detail = '';
  failed.shell.onFailed('OEP 升級或回退尚未完成。請先執行回退。');
  const failing = shellWith({ notify: async (_title, message) => { detail = message; } });
  failing.shell.onFailed('OEP 升級或回退尚未完成。請先執行回退。');
  await failing.shell.onServiceExit(1, false);
  assert.match(detail, /升級或回退尚未完成/);
  assert.deepEqual(failing.exits, [1]);
  await failed.shell.onServiceExit(1, false);
  assert.deepEqual(failed.log.filter((line) => line.startsWith('notice')), ['notice OEP 無法啟動']);

  const english = shellWith({ notify: async (_title, message) => { detail = message; } });
  english.shell.onFailed('OEP could not start or stop. C:\\private');
  await english.shell.onServiceExit(1, false);
  assert.doesNotMatch(detail, /private/);
});

test('desktop startup dialogs show a stage and the execution policy hint in both languages', async () => {
  for (const locale of ['en', 'zh-TW']) {
    const text = desktopText(locale);
    let detail = '';
    const { shell } = shellWith({ text, notify: async (_title, message) => { detail = message; } });
    shell.onFailed('OEP startup failed', { stage: 'job-exited-before-readiness', executionPolicyBlocked: true,
      reason: 'blocked-by-security-software' });
    await shell.onServiceExit(1, false);
    assert.ok(detail.includes(text.failedStage.replace('{stage}', 'job-exited-before-readiness')));
    assert.ok(detail.includes(text.failedExecutionPolicy));
    assert.ok(!detail.includes(text.failedSecurityBlocked));
  }
});

test('a running browser flavor is reported, and a crashed page pairs again', async () => {
  const busy = shellWith();
  busy.shell.onBusy();
  await busy.shell.onServiceExit(0, false);
  assert.deepEqual(busy.log.filter((line) => line.startsWith('notice')), ['notice OEP 已在執行']);
  assert.deepEqual(busy.exits, [0]);

  const service = { running: true, stop: async () => 0, requestPair: async () => origin + '/#pair=fresh' };
  const { shell, window } = shellWith({}, service);
  shell.onReady(pair);
  await shell.onRendererGone();
  assert.deepEqual(window.loaded, [pair, origin + '/#pair=fresh']);
});

test('a window the page closed outright is rebuilt and paired again on the next open', async () => {
  let current = new FakeWindow();
  const created: FakeWindow[] = [];
  const service = { running: true, stop: async () => 0, requestPair: async () => origin + '/#pair=rebuilt' };
  const { shell } = shellWith({
    window: (create) => {
      if (current.destroyed && create) { current = new FakeWindow(); created.push(current); }
      return current.destroyed ? undefined : current;
    },
  }, service);
  shell.onReady(pair);
  const original = current;
  original.destroyed = true;
  // Hiding paths never create a window.
  shell.onWindowClose({ preventDefault: () => {} });
  assert.equal(created.length, 0);
  shell.open();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(created.length, 1);
  assert.deepEqual(current.loaded, [origin + '/#pair=rebuilt']);
  assert.equal(current.visible, true);
  // An already paired window is not paired twice.
  shell.open();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(current.loaded, [origin + '/#pair=rebuilt']);
});

const pluginAlert = { kind: 'plugin', plugin: 'oep.bi-knowledge', name: { en: 'BI Knowledge Base', 'zh-TW': 'BI 知識庫' },
  important: 1, failed: 0, target: { view: 'plugin', plugin: 'oep.bi-knowledge' } };

function attentionWith(overrides: Partial<AttentionDeps> = {}, locale = 'zh-TW') {
  // A fake of Electron's Notification API: each requested notice and its click handler are kept.
  const notices: { title: string; click: () => void }[] = [];
  const overlays: [number, string][] = [];
  const tooltips: string[] = [];
  const opened: string[] = [];
  const state = { locked: false, focused: false };
  const attention = new DesktopAttention({
    text: desktopText(locale), locale,
    setOverlay: (count, description) => overlays.push([count, description]),
    setTooltip: (label) => tooltips.push(label),
    notify: (title, click) => notices.push({ title, click }),
    locked: () => state.locked, focused: () => state.focused,
    openItem: (fragment) => opened.push(fragment),
    ...overrides,
  });
  return { attention, notices, overlays, tooltips, opened, state };
}

test('the main process requests a notification for a new important plugin event and opens it on click', () => {
  const { attention, notices, overlays, tooltips, opened } = attentionWith();
  attention.update({ badges: true, total: 3, important: 1, alerts: [pluginAlert] });
  assert.deepEqual(overlays, [[3, 'OEP · 3 則新訊息']]);
  assert.deepEqual(tooltips, ['OEP · 3 則新訊息']);
  // A generic title only: the source and a count, never event data or document text.
  assert.deepEqual(notices.map(({ title }) => title), ['BI 知識庫有 1 則重要訊息']);
  notices[0].click();
  assert.deepEqual(opened, [attentionFragment({ view: 'plugin', plugin: 'oep.bi-knowledge' })]);
  assert.equal(decodeURIComponent(opened[0]), 'attention={"view":"plugin","plugin":"oep.bi-knowledge"}');
  // Failures and approvals have their own generic titles; English follows the Windows language.
  const english = attentionWith({}, 'en-US');
  english.attention.update({ badges: true, total: 4, important: 3, alerts: [{ ...pluginAlert, important: 0, failed: 2 },
    { kind: 'approval', count: 1, target: { view: 'review' } }] });
  assert.deepEqual(english.notices.map(({ title }) => title), ['BI Knowledge Base: failed events (2)', 'Waiting for your approval (1)']);
  assert.deepEqual(english.tooltips, ['OEP · 4 new items']);
});

test('notifications wait for unlock, skip a focused window, and badges can be turned off', () => {
  const { attention, notices, overlays, state } = attentionWith();
  state.locked = true;
  attention.update({ badges: true, total: 1, important: 1, alerts: [pluginAlert] });
  attention.update({ badges: true, total: 1, important: 1, alerts: [pluginAlert] });
  assert.deepEqual(notices, []);
  state.locked = false;
  attention.unlocked();
  assert.deepEqual(notices.map(({ title }) => title), ['BI 知識庫有 1 則重要訊息']);
  state.focused = true;
  attention.update({ badges: true, total: 2, important: 2, alerts: [pluginAlert] });
  assert.equal(notices.length, 1);
  attention.update({ badges: false, total: 2, important: 2, alerts: [] });
  assert.deepEqual(overlays.at(-1), [0, 'OEP']);
});

test('the shell accepts only well-formed new-item updates', () => {
  const valid = { badges: true, total: 1, important: 0, alerts: [] };
  assert.deepEqual(attentionUpdate(valid), valid);
  for (const update of [null, [], { ...valid, extra: 1 }, { ...valid, total: -1 }, { ...valid, total: 1.5 },
    { ...valid, alerts: [{ ...pluginAlert, body: 'document text' }] },
    { ...valid, alerts: [{ ...pluginAlert, target: { view: 'external', url: 'https://example.com/' } }] },
    { ...valid, alerts: [{ kind: 'approval', count: 1, target: { view: 'review', extra: 'x' } }] },
    { ...valid, alerts: Array(21).fill({ kind: 'approval', count: 1, target: { view: 'review' } }) }]) {
    assert.equal(attentionUpdate(update), undefined, JSON.stringify(update));
  }
  // A newer service may name the target an Application; the shell opens the same page.
  assert.deepEqual(attentionUpdate({ ...valid, alerts: [{ ...pluginAlert, target: { view: 'application', application: 'oep.bi-knowledge' } }] })
    ?.alerts[0].target, { view: 'plugin', plugin: 'oep.bi-knowledge' });
  assert.equal(attentionUpdate({ ...valid, alerts: [{ ...pluginAlert, target: { view: 'application', plugin: 'oep.bi-knowledge' } }] }), undefined);
  const { attention, overlays, notices } = attentionWith();
  attention.update({ ...valid, alerts: [{ ...pluginAlert, body: 'document text' }] });
  assert.deepEqual([overlays, notices], [[], []]);
});

test('the service relays new-item updates to the shell', () => {
  const child = new FakeChild();
  const { events } = serviceWith(child);
  child.emit('message', { type: 'attention', update: { badges: true, total: 2, important: 0, alerts: [] } });
  assert.deepEqual(events, ['attention {"badges":true,"total":2,"important":0,"alerts":[]}']);
});

test('a notification click focuses the window and opens the item, pairing a new window first', async () => {
  const { shell, window } = shellWith();
  shell.onReady(pair);
  window.hide();
  shell.open('attention=x');
  assert.equal(window.visible, true);
  assert.deepEqual(window.loaded, [pair, origin + '/#attention=x']);
  const service = { running: true, stop: async () => 0, requestPair: async () => origin + '/#pair=fresh' };
  let current = new FakeWindow();
  const rebuilt = shellWith({ window: () => current }, service);
  rebuilt.shell.onReady(pair);
  current = new FakeWindow();
  rebuilt.shell.open('attention=y');
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(current.loaded, [origin + '/#pair=fresh&attention=y']);
});

test('the taskbar overlay is a 32×32 PNG with the count, capped at 9+', () => {
  assert.deepEqual([1, 9, 10, 250].map(badgeLabel), ['1', '9', '9+', '9+']);
  const png = badgePng(3);
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [32, 32]);
  assert.notDeepEqual(badgePng(3), badgePng(4));
  assert.deepEqual(badgePng(12), badgePng(99));
});

test('keyboard zoom accepts Ctrl with plus, equals, minus, zero and the number pad', () => {
  const key = (key: string, code: string, extra: Partial<{ type: string; control: boolean; meta: boolean; alt: boolean }> = {}) =>
    zoomShortcut({ type: 'keyDown', key, code, control: true, meta: false, alt: false, ...extra });
  assert.equal(key('=', 'Equal'), 'in');
  assert.equal(key('+', 'Equal'), 'in');
  assert.equal(key('+', 'NumpadAdd'), 'in');
  assert.equal(key('-', 'Minus'), 'out');
  assert.equal(key('-', 'NumpadSubtract'), 'out');
  assert.equal(key('0', 'Digit0'), 'reset');
  assert.equal(key('0', 'Numpad0'), 'reset');
  assert.equal(key('=', 'Equal', { control: false, meta: true }), 'in');
  assert.equal(key('=', 'Equal', { control: false }), undefined);
  assert.equal(key('=', 'Equal', { alt: true }), undefined);
  assert.equal(key('=', 'Equal', { type: 'keyUp' }), undefined);
  assert.equal(key('a', 'KeyA'), undefined);
});
