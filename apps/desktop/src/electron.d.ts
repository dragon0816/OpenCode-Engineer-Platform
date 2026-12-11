// The subset of the Electron 45 main-process API that the desktop shell uses. The
// release build downloads the pinned official Electron runtime instead of installing the
// npm package, so these declarations stand in for its type definitions.
declare module 'electron' {
  type Listener<T extends unknown[]> = (...args: T) => void;

  export interface Event { preventDefault(): void }
  export interface FrameNavigateEvent extends Event { url: string; isMainFrame: boolean; frame?: { url: string } | null }

  export interface NativeImage { isEmpty(): boolean }
  export const nativeImage: { createFromPath(path: string): NativeImage; createFromBuffer(buffer: Buffer): NativeImage };

  export interface DownloadItem { getURL(): string }

  export interface PermissionRequestDetails { requestingUrl: string; isMainFrame: boolean; mediaTypes?: string[] }
  export interface PermissionCheckDetails { requestingUrl?: string; isMainFrame?: boolean; mediaType?: string }

  export interface Session {
    setSpellCheckerEnabled(enabled: boolean): void;
    setPermissionRequestHandler(handler: (contents: WebContents, permission: string,
      callback: (granted: boolean) => void, details: PermissionRequestDetails) => void): void;
    setPermissionCheckHandler(handler: (contents: WebContents | null, permission: string, requestingOrigin: string,
      details: PermissionCheckDetails) => boolean): void;
    on(event: 'will-download', listener: (event: Event, item: DownloadItem) => void): this;
  }
  export const session: { fromPartition(partition: string): Session };

  export interface WebPreferences {
    partition?: string; sandbox?: boolean; contextIsolation?: boolean; nodeIntegration?: boolean;
    nodeIntegrationInSubFrames?: boolean; nodeIntegrationInWorker?: boolean; webviewTag?: boolean; webSecurity?: boolean;
    allowRunningInsecureContent?: boolean; navigateOnDragDrop?: boolean; spellcheck?: boolean; safeDialogs?: boolean;
    devTools?: boolean; preload?: string;
  }
  export interface BrowserWindowConstructorOptions {
    width?: number; height?: number; minWidth?: number; minHeight?: number; show?: boolean; title?: string;
    icon?: NativeImage; autoHideMenuBar?: boolean; backgroundColor?: string; webPreferences?: WebPreferences;
    x?: number; y?: number; focusable?: boolean; skipTaskbar?: boolean;
  }
  export type WindowOpenHandlerResponse = { action: 'deny' } |
    { action: 'allow'; overrideBrowserWindowOptions?: BrowserWindowConstructorOptions };

  export interface WebContents {
    on(event: 'will-navigate' | 'will-redirect', listener: (event: Event, url: string) => void): this;
    on(event: 'will-frame-navigate', listener: (event: FrameNavigateEvent) => void): this;
    on(event: 'will-attach-webview', listener: (event: Event) => void): this;
    on(event: 'did-create-window', listener: (window: BrowserWindow) => void): this;
    on(event: 'render-process-gone', listener: Listener<unknown[]>): this;
    on(event: 'before-input-event', listener: (event: Event, input: { type: string; key: string; code: string; control: boolean; meta: boolean; alt: boolean; shift: boolean }) => void): this;
    getZoomLevel(): number;
    setZoomLevel(level: number): void;
    setWindowOpenHandler(handler: (details: { url: string }) => WindowOpenHandlerResponse): void;
    setWebRTCIPHandlingPolicy?(policy: 'default' | 'default_public_interface_only' | 'default_public_and_private_interfaces' | 'disable_non_proxied_udp'): void;
  }

  export class BrowserWindow {
    constructor(options?: BrowserWindowConstructorOptions);
    readonly webContents: WebContents;
    isDestroyed(): boolean;
    isVisible(): boolean;
    isMinimized(): boolean;
    isFocused(): boolean;
    restore(): void;
    show(): void;
    hide(): void;
    focus(): void;
    loadURL(url: string): Promise<void>;
    setOverlayIcon(overlay: NativeImage | null, description: string): void;
    on(event: 'close', listener: (event: Event) => void): this;
    on(event: 'session-end', listener: () => void): this;
    once(event: 'ready-to-show' | 'show', listener: () => void): this;
  }

  export interface MenuItemConstructorOptions {
    label?: string;
    role?: 'editMenu' | 'reload' | 'resetZoom' | 'zoomIn' | 'zoomOut' | 'togglefullscreen';
    type?: 'separator';
    submenu?: MenuItemConstructorOptions[];
    click?: () => void;
  }
  export class Menu {
    static buildFromTemplate(template: MenuItemConstructorOptions[]): Menu;
    static setApplicationMenu(menu: Menu | null): void;
  }

  export class Tray {
    constructor(image: NativeImage);
    isDestroyed(): boolean;
    setToolTip(text: string): void;
    setContextMenu(menu: Menu): void;
    on(event: 'click', listener: () => void): this;
  }

  export class Notification {
    constructor(options: { title: string; body?: string; silent?: boolean; icon?: NativeImage });
    static isSupported(): boolean;
    show(): void;
    on(event: 'click', listener: () => void): this;
  }

  export const powerMonitor: {
    getSystemIdleState(idleThreshold: number): 'active' | 'idle' | 'locked' | 'unknown';
    on(event: 'lock-screen' | 'unlock-screen', listener: () => void): void;
  };

  type OpenDirectoryOptions = { title: string; properties: ['openDirectory'] };
  type OpenDirectoryResult = { canceled: boolean; filePaths: string[] };
  export const dialog: {
    showErrorBox(title: string, content: string): void;
    showMessageBox(options: { type?: 'info' | 'error'; title?: string; message: string; detail?: string;
      buttons?: string[]; noLink?: boolean }): Promise<{ response: number }>;
    showOpenDialog(options: OpenDirectoryOptions): Promise<OpenDirectoryResult>;
    showOpenDialog(parent: BrowserWindow, options: OpenDirectoryOptions): Promise<OpenDirectoryResult>;
  };

  export const shell: { openExternal(url: string): Promise<void> };

  export const app: {
    readonly commandLine: { removeSwitch(name: string): void; appendSwitch(name: string, value?: string): void };
    setPath(name: 'userData' | 'sessionData', path: string): void;
    setAppUserModelId(id: string): void;
    requestSingleInstanceLock(): boolean;
    whenReady(): Promise<void>;
    getLocale(): string;
    getAppPath(): string;
    exit(code?: number): void;
    on(event: 'second-instance' | 'window-all-closed', listener: () => void): void;
    on(event: 'before-quit', listener: (event: Event) => void): void;
  };
}
