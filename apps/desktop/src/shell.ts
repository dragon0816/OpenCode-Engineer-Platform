// Window, tray and service lifecycle of the OEP desktop shell, without Electron imports.
import { serviceOrigin } from './policy.ts';
import type { Text } from './text.ts';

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
  window: () => WindowLike;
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
  #failure: string | undefined;
  #notices: Promise<void>[] = [];
  #origin: string | undefined;

  constructor(deps: ShellDeps) {
    this.#deps = deps;
    // A logon start runs in the notification area until the person opens the window.
    this.#wanted = !deps.background;
  }

  get quitting() { return this.#quitting; }
  get origin() { return this.#origin; }

  #window() {
    const window = this.#deps.window();
    return window.isDestroyed() ? undefined : window;
  }

  #notify(title: string, message: string) {
    const notice = this.#deps.notify(title, message).catch(() => {});
    this.#notices.push(notice);
    return notice;
  }

  // Each adapter start, including a restart after settings change, has a new origin.
  onReady(url: string) {
    if (this.#quitting) return;
    this.#origin = serviceOrigin(url);
    this.#deps.setOrigin(this.#origin);
    this.#deps.setStatus(this.#deps.text.tooltip);
    const window = this.#window();
    if (!window) return;
    void window.loadURL(url).catch(() => {});
    if (this.#wanted) this.open();
  }

  open() {
    if (this.#quitting) return;
    this.#wanted = true;
    const window = this.#window();
    if (!window) return;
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
    if (this.#quitting) return;
    const url = await this.#deps.service()?.requestPair();
    const window = this.#window();
    if (url && window && !this.#quitting) await window.loadURL(url).catch(() => {});
  }

  onBusy() {
    this.#quitting = true;
    this.#window()?.hide();
    void this.#notify(this.#deps.text.busyTitle, this.#deps.text.busy);
  }

  onFailed(message: string) {
    this.#failure = message;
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
      // The service reports known causes in Traditional Chinese; anything else stays generic.
      const detail = /\p{Script=Han}/u.test(this.#failure) ? '\n\n' + this.#failure : '';
      await this.#notify(this.#deps.text.failedTitle, this.#deps.text.failed + detail);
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
