// Window, tray and service lifecycle of the OEP desktop shell, without Electron imports.
import { serviceOrigin } from './policy.ts';
import type { Text } from './text.ts';
import type { StartupStatus } from '../../../packages/contracts/src/startup.ts';

export type WindowLike = {
  isDestroyed(): boolean;
  isVisible(): boolean;
  isMinimized(): boolean;
  restore(): void;
  show(): void;
  hide(): void;
  focus(): void;
  loadURL(url: string): Promise<void>;
};

export type ServiceLike = {
  readonly running: boolean;
  stop(): Promise<number | null>;
  requestPair(): Promise<string | undefined>;
};

export type ShellDeps = {
  text: Text;
  background: boolean;
  // Returns the live window. With create, a destroyed window is replaced by a new one.
  window: (create: boolean) => WindowLike | undefined;
  service: () => ServiceLike | undefined;
  setOrigin: (origin: string | undefined) => void;
  setStatus: (status: string) => void;
  notify: (title: string, message: string) => Promise<void>;
  closeNoticeShown: () => boolean;
  markCloseNoticeShown: () => void;
  exit: (code: number) => void;
};

export class DesktopShell {
  #deps: ShellDeps;
  #quitting = false;
  #wanted: boolean;
  #failure: { message: string; startup?: StartupStatus } | undefined;
  #notices: Promise<void>[] = [];
  #origin: string | undefined;
  #paired = new WeakSet<WindowLike>();

  constructor(deps: ShellDeps) {
    this.#deps = deps;
    // A logon start runs in the notification area until the person opens the window.
    this.#wanted = !deps.background;
  }

  get quitting() { return this.#quitting; }
  get origin() { return this.#origin; }

  #window(create = false) {
    const window = this.#deps.window(create);
    return window && !window.isDestroyed() ? window : undefined;
  }

  // A window that has not loaded the workbench yet gets a fresh one-time pairing URL. A fragment
  // such as attention=<item> rides along, so the page opens that item once it has paired.
  async #pair(window: WindowLike, fragment?: string) {
    this.#paired.add(window);
    const url = await this.#deps.service()?.requestPair();
    if (url && !window.isDestroyed() && !this.#quitting) await window.loadURL(fragment ? url + '&' + fragment : url).catch(() => {});
  }

  #notify(title: string, message: string) {
    const notice = this.#deps.notify(title, message).catch(() => {});
    this.#notices.push(notice);
    return notice;
  }

  // A Gateway restart keeps the workbench origin and its paired browser session.
  onReady(url: string) {
    if (this.#quitting) return;
    this.#origin = serviceOrigin(url);
    this.#deps.setOrigin(this.#origin);
    this.#deps.setStatus(this.#deps.text.tooltip);
    const window = this.#window(true);
    if (!window) return;
    this.#paired.add(window);
    void window.loadURL(url).catch(() => {});
    if (this.#wanted) this.open();
  }

  open(fragment?: string) {
    if (this.#quitting) return;
    this.#wanted = true;
    const window = this.#window(true);
    if (!window) return;
    // A page can close its own window outright; reopening then builds and pairs a new one.
    if (this.#origin && !this.#paired.has(window)) void this.#pair(window, fragment);
    // A paired page handles a changed fragment in place, without reloading.
    else if (this.#origin && fragment) void window.loadURL(this.#origin + '/#' + fragment).catch(() => {});
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  }

  // Closing the window hides it; OEP keeps running in the notification area.
  onWindowClose(event: { preventDefault(): void }) {
    if (this.#quitting) return;
    event.preventDefault();
    this.#window()?.hide();
    if (this.#deps.closeNoticeShown()) return;
    this.#deps.markCloseNoticeShown();
    void this.#notify(this.#deps.text.closeNoticeTitle, this.#deps.text.closeNotice);
  }

  // A crashed page process loses nothing on the service side; pair it again.
  async onRendererGone() {
    const window = this.#window();
    if (!this.#quitting && window) await this.#pair(window);
  }

  onBusy() {
    this.#quitting = true;
    this.#window()?.hide();
    void this.#notify(this.#deps.text.busyTitle, this.#deps.text.busy);
  }

  onFailed(message: string, startup?: StartupStatus) {
    this.#failure = { message, startup };
  }

  async stopAndQuit() {
    if (this.#quitting) return;
    this.#quitting = true;
    this.#window()?.hide();
    this.#deps.setStatus(this.#deps.text.stopping);
    const service = this.#deps.service();
    if (service?.running) await service.stop();
    else await this.#finish(0);
  }

  // Quit requests from Windows or Electron go through the same graceful stop.
  onBeforeQuit(event: { preventDefault(): void }) {
    if (!this.#deps.service()?.running) return;
    event.preventDefault();
    void this.stopAndQuit();
  }

  async onServiceExit(code: number | null, requested: boolean) {
    const expected = this.#quitting || requested;
    this.#quitting = true;
    this.#deps.setOrigin(undefined);
    this.#window()?.hide();
    if (this.#failure !== undefined) {
      const { message, startup } = this.#failure;
      const text = this.#deps.text;
      const stage = text.failedStage.replace('{stage}', startup?.stage ?? 'other');
      const detail = startup?.reason === 'blocked-by-security-software' ? text.failedSecurityBlocked
        : startup?.executionPolicyBlocked ? text.failedExecutionPolicy : /\p{Script=Han}/u.test(message) ? message : '';
      await this.#notify(text.failedTitle, [text.failed, stage, detail].filter(Boolean).join('\n\n'));
    } else if (!expected && code !== 0) {
      await this.#notify(this.#deps.text.exitedTitle, this.#deps.text.exited);
    }
    // A stop from the web page or from maintenance ends with code 0 and closes the shell too.
    await this.#finish(code === 0 || expected ? 0 : 1);
  }

  async #finish(code: number) {
    await Promise.all(this.#notices);
    this.#deps.exit(code);
  }
}
