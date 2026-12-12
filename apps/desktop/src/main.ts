// Electron main process of the OEP desktop application: a thin shell that starts the
// existing OEP service as a separate Node process and shows its workbench in a window.
import { app, BrowserWindow, Menu, Notification, Tray, dialog, nativeImage, powerMonitor, session, shell } from 'electron';
import type { MenuItemConstructorOptions, WebContents } from 'electron';
import { fork } from 'node:child_process';
import { appendFile, appendFileSync, createWriteStream, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DesktopAttention } from './attention.ts';
import { badgePng } from './badge.ts';
import { desktopOptions } from './options.ts';
import { downloadAllowed, externalURL, frameNavigationAllowed, navigationDecision, permissionAllowed, permissionCheckAllowed, sameOrigin, zoomShortcut } from './policy.ts';
import { ServiceProcess } from './service.ts';
import { DesktopShell } from './shell.ts';
import { desktopText, folderDialogTitle } from './text.ts';

const options = desktopOptions(process.argv, process.env, process.execPath);
// The end-to-end test drives the packaged app over a loopback DevTools port and records
// external links and notices instead of opening the default browser or modal dialogs.
const e2e = process.env.OEP_DESKTOP_E2E === '1';
mkdirSync(options.profile, { recursive: true });
app.setPath('userData', options.profile);
app.setPath('sessionData', options.profile);
app.setAppUserModelId('OEP.Desktop');
if (!e2e) app.commandLine.removeSwitch('remote-debugging-port');
// Test windows stay off-screen (see placement below). Without occlusion tracking a page is visible while its
// window is shown and hidden while it is hidden, as on a person's screen.
else app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');

const record = (name: string, value: unknown) => appendFileSync(join(options.profile, name), JSON.stringify(value) + '\n');

if (!app.requestSingleInstanceLock()) {
  // The running instance receives 'second-instance' and focuses its window.
  app.exit(0);
} else {
  void app.whenReady().then(start, (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    if (e2e) console.error(message);
    else dialog.showErrorBox('OEP', message);
    app.exit(1);
  });
}

function start() {
  const text = desktopText(app.getLocale());
  const icon = nativeImage.createFromPath(join(__dirname, 'icon.ico'));
  const statePath = join(options.profile, 'desktop-state.json');
  const readState = () => {
    try { return JSON.parse(readFileSync(statePath, 'utf8')) as { closeNoticeShown?: boolean }; }
    catch { return {}; }
  };
  let origin: string | undefined;
  let service: ServiceProcess | undefined;

  const openExternal = (url: string) => {
    const target = externalURL(url);
    if (!target) return;
    if (e2e) record('e2e-external.jsonl', target);
    else void shell.openExternal(target).catch(() => {});
  };

  const oep = session.fromPartition('oep');
  oep.setSpellCheckerEnabled(false);
  oep.setPermissionRequestHandler((_contents, permission, callback, details) => {
    const allowed = permissionAllowed({ permission, origin, requestingUrl: details.requestingUrl, isMainFrame: details.isMainFrame,
      mediaTypes: details.mediaTypes });
    if (e2e) record('e2e-permissions.jsonl', { kind: 'request', permission, mediaTypes: details.mediaTypes, allowed });
    callback(allowed);
  });
  oep.setPermissionCheckHandler((_contents, permission, requestingOrigin, details) => {
    const allowed = permissionCheckAllowed(permission, requestingOrigin, origin, details.mediaType);
    if (e2e) record('e2e-permissions.jsonl', { kind: 'check', permission, requestingOrigin, mediaType: details.mediaType, allowed });
    return allowed;
  });
  oep.on('will-download', (event, item) => {
    if (!downloadAllowed(item.getURL(), origin)) event.preventDefault();
  });

  const webPreferences = {
    partition: 'oep', sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: false,
    nodeIntegrationInWorker: false, webviewTag: false, webSecurity: true, allowRunningInsecureContent: false,
    navigateOnDragDrop: false, spellcheck: false, devTools: e2e,
  };
  // Test windows open far off-screen, outside the taskbar and unable to take focus, so a test run never covers or
  // interrupts the person's desktop. Windows still reports them as shown, which the test checks.
  const placement = e2e ? { x: -20_000, y: -20_000, focusable: false, skipTaskbar: true } : {};

  const guard = (contents: WebContents) => {
    contents.on('will-navigate', (event, url) => {
      const decision = navigationDecision(url, origin);
      if (decision === 'allow') return;
      event.preventDefault();
      if (decision === 'external') openExternal(url);
    });
    contents.on('will-redirect', (event, url) => {
      if (!sameOrigin(url, origin)) event.preventDefault();
    });
    contents.on('will-frame-navigate', (event) => {
      if (event.isMainFrame || frameNavigationAllowed(event.url, event.frame?.url, origin)) return;
      event.preventDefault();
    });
    // CSP does not cover WebRTC; an Application page frame must not reach the network through it (§6.2).
    contents.setWebRTCIPHandlingPolicy?.('disable_non_proxied_udp');
    contents.on('will-attach-webview', (event) => event.preventDefault());
    // Page zoom from the keyboard, within Chromium's usual range of zoom levels.
    contents.on('before-input-event', (event, input) => {
      const zoom = zoomShortcut(input);
      if (!zoom) return;
      event.preventDefault();
      const level = zoom === 'reset' ? 0 : contents.getZoomLevel() + (zoom === 'in' ? 0.5 : -0.5);
      contents.setZoomLevel(Math.min(5, Math.max(-3, level)));
    });
    contents.setWindowOpenHandler(({ url }) => {
      // Same-origin pages, such as a standalone preview, open in another sandboxed OEP window.
      if (sameOrigin(url, origin)) {
        return { action: 'allow', overrideBrowserWindowOptions: { icon, autoHideMenuBar: true, webPreferences, ...placement } };
      }
      openExternal(url);
      return { action: 'deny' };
    });
    contents.on('did-create-window', (child) => guard(child.webContents));
  };

  const menu: MenuItemConstructorOptions[] = [
    { role: 'editMenu' },
    { label: 'View', submenu: [{ role: 'reload' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' },
      { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(menu));

  let window: BrowserWindow | undefined;
  let windows = 0;
  // The taskbar overlay lives on the window, so a rebuilt window gets the current count again.
  let overlay = { count: 0, description: '' };
  const applyOverlay = (target: BrowserWindow | undefined) => {
    if (!target || target.isDestroyed()) return;
    target.setOverlayIcon(overlay.count ? nativeImage.createFromBuffer(badgePng(overlay.count)) : null, overlay.description);
  };
  const mainWindow = (create: boolean) => {
    if (window && !window.isDestroyed()) return window;
    if (!create) return undefined;
    const created = new BrowserWindow({
      width: 1280, height: 860, minWidth: 720, minHeight: 480, show: false, title: 'OEP', icon, autoHideMenuBar: true,
      backgroundColor: '#ffffff', webPreferences: { ...webPreferences, preload: join(app.getAppPath(), 'attachment-drop.cjs') }, ...placement,
    });
    guard(created.webContents);
    created.on('close', (event) => desktop.onWindowClose(event));
    created.on('session-end', () => void desktop.stopAndQuit());
    created.webContents.on('render-process-gone', () => void desktop.onRendererGone());
    // A rebuilt window is shown again once its page can paint, so Windows brings it to the front.
    if (windows++) created.once('ready-to-show', () => desktop.open());
    window = created;
    applyOverlay(created);
    return created;
  };

  const desktop = new DesktopShell({
    text,
    background: options.background,
    window: mainWindow,
    service: () => service,
    setOrigin: (value) => { origin = value; },
    setStatus: (status) => { if (!tray.isDestroyed()) tray.setToolTip(status); },
    notify: async (title, message) => {
      if (e2e) { record('e2e-notices.jsonl', { title }); return; }
      await dialog.showMessageBox({ type: 'info', title, message: title, detail: message, buttons: [text.ok], noLink: true });
    },
    closeNoticeShown: () => readState().closeNoticeShown === true,
    markCloseNoticeShown: () => writeFileSync(statePath, JSON.stringify({ ...readState(), closeNoticeShown: true })),
    exit: (code) => app.exit(code),
  });

  const tray = new Tray(icon);
  tray.setToolTip(text.starting);
  const trayOpen: MenuItemConstructorOptions = { label: text.open, click: () => desktop.open() };
  const trayStop: MenuItemConstructorOptions = { label: text.stopAndQuit, click: () => void desktop.stopAndQuit() };
  tray.setContextMenu(Menu.buildFromTemplate([trayOpen, { type: 'separator' }, trayStop]));
  tray.on('click', () => desktop.open());
  if (e2e) {
    // A test cannot click the notification area. It names a tray menu item ("open" or "stop")
    // in a request file, and the shell runs that item's own click handler.
    const request = join(options.profile, 'e2e-tray.request');
    setInterval(() => {
      if (!existsSync(request)) return;
      const item = readFileSync(request, 'utf8').trim();
      rmSync(request, { force: true });
      record('e2e-events.jsonl', { event: 'tray', item });
      ({ open: trayOpen, stop: trayStop } as Record<string, MenuItemConstructorOptions>)[item]?.click?.();
    }, 250).unref();
  }

  // New items: the taskbar count, the tray tooltip and Windows notifications for new important items.
  // Windows itself holds notifications back while Focus assist (Do not disturb) is on.
  let locked = false;
  const notices = new Set<Notification>();
  const attention = new DesktopAttention({
    text, locale: app.getLocale(),
    setOverlay: (count, description) => {
      overlay = { count, description };
      if (e2e) record('e2e-attention.jsonl', { overlay: count });
      applyOverlay(mainWindow(false));
    },
    setTooltip: (label) => { if (!tray.isDestroyed() && desktop.origin && !desktop.quitting) tray.setToolTip(label); },
    notify: (title, onClick) => {
      if (e2e) { record('e2e-attention.jsonl', { notification: title }); return; }
      if (!Notification.isSupported()) return;
      // A title only: the body stays empty so no document text reaches the notification center.
      const notice = new Notification({ title, body: '', icon });
      // Keep a reference until it is clicked, or the click handler can be collected.
      notices.add(notice);
      if (notices.size > 10) notices.delete(notices.values().next().value!);
      notice.on('click', () => { notices.delete(notice); onClick(); });
      notice.show();
    },
    locked: () => locked || powerMonitor.getSystemIdleState(1) === 'locked',
    focused: () => Boolean(window && !window.isDestroyed() && window.isVisible() && window.isFocused()),
    openItem: (fragment) => desktop.open(fragment),
  });
  powerMonitor.on('lock-screen', () => { locked = true; });
  powerMonitor.on('unlock-screen', () => { locked = false; attention.unlocked(); });

  app.on('second-instance', () => {
    if (e2e) record('e2e-events.jsonl', { event: 'second-instance' });
    desktop.open();
  });
  app.on('before-quit', (event) => desktop.onBeforeQuit(event));
  app.on('window-all-closed', () => { /* OEP keeps running in the notification area. */ });

  const first = mainWindow(true)!;
  const startupTiming = (phase: string) => appendFile(join(options.profile, 'startup.jsonl'),
    JSON.stringify({ event: 'desktop-startup', phase, processMs: Math.round(process.uptime() * 1000), at: Date.now() }) + '\n', () => {});
  if (!options.background) {
    const splash = '<!doctype html><meta charset="utf-8"><title>OEP</title><body style="font:16px system-ui;display:grid;' +
      'place-items:center;height:96vh;color:#184960">' + text.starting.replace(/[<&]/g, '') + '</body>';
    first.once('show', () => startupTiming('window-visible'));
    void first.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(splash)).then(() => startupTiming('progress-loaded'), () => {});
    desktop.open();
  }

  const logs = join(options.profile, 'logs');
  mkdirSync(logs, { recursive: true });
  const log = createWriteStream(join(logs, 'service.log'), { flags: 'w' });
  const entry = join(options.releaseRoot, 'apps', 'launcher', 'src', 'web.ts');
  if (!existsSync(entry)) throw new Error('OEP release files are missing');
  const child = fork(entry, ['--desktop'], {
    cwd: options.releaseRoot,
    execPath: process.execPath,
    execArgv: ['--use-system-ca', '--disable-warning=ExperimentalWarning'],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', OEP_DATA_DIR: options.dataRoot },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    // OEP.exe is a GUI-subsystem program, so the service gets no console window.
    serialization: 'json',
  });
  child.stdout?.pipe(log, { end: false });
  child.stderr?.pipe(log, { end: false });
  service = new ServiceProcess(child, {
    ready: (url) => { startupTiming('workbench-ready'); desktop.onReady(url); },
    reopen: () => desktop.open(),
    busy: () => desktop.onBusy(),
    failed: (message, startup) => desktop.onFailed(message, startup),
    attention: (update) => attention.update(update),
    pickFolder: async (locale, purpose) => {
      const picker: Parameters<typeof dialog.showOpenDialog>[1] = { title: folderDialogTitle(locale, purpose), properties: ['openDirectory'] };
      const result = window && !window.isDestroyed() ? await dialog.showOpenDialog(window, picker) : await dialog.showOpenDialog(picker);
      return result.canceled ? [] : result.filePaths;
    },
    exit: (code, requested) => void desktop.onServiceExit(code, requested),
  });
}
