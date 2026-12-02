import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { acceptLanguage } from '../../adapter/src/opencode/web-identity.ts';

// The bundled SearXNG fallback search source (DECISIONS 2026-11-28, docs/reviews/SEARXNG_WINDOWS_SPIKE.md).
// - Started on demand with OEP's bundled Python, hidden, bound to 127.0.0.1 on a random free port.
// - A per-user random secret is kept in OEP's data root and passed as SEARXNG_SECRET; it is never written to settings.
// - Settings are regenerated from OEP's template on every start: Bing, Wikipedia and Wikidata, with a language.
// - SearXNG exits with OEP through its parent-PID watchdog, is stopped hard when OEP stops, and stops when idle.

export type SearxngState = 'unavailable' | 'stopped' | 'starting' | 'running' | 'failed';
export type SearxngStatus = { available: boolean; state: SearxngState; error?: string; unresponsive?: string[]; startedAt?: number;
  searchFailed?: boolean };
export type SearxngRow = { title: string; url: string; snippet: string; date: string | null; engines: string[] };
export type SearxngOptions = {
  /** OEP's data folder for SearXNG: settings, secret, caches. */
  root: string;
  /** The launcher command. Defaults to the bundled Python and vendor/searxng/launcher.py. */
  executable: string;
  args: string[];
  template: string;
  contact?: string;
  idleMs?: number;
  startMs?: number;
};

export class SearxngError extends Error {}

const loopback = [127, 0, 0, 1].join('.');
const defaultIdle = 10 * 60_000;
const defaultStart = 20_000;
const searchMs = 10_000;
const retryAfter = 30_000;
// Wikipedia needs a contact in its User-Agent. A generic string keeps company and personal data out of requests.
const genericContact = 'OEP local search';

/** The default launcher in a release: vendor/python/python.exe vendor/searxng/launcher.py. */
export function bundledSearxng(repo: string, data: string): SearxngOptions | undefined {
  const executable = join(repo, 'vendor', 'python', 'python.exe');
  const launcher = join(repo, 'vendor', 'searxng', 'launcher.py');
  const template = join(repo, 'workers', 'searxng', 'settings.yml');
  if (![executable, launcher, template].every(path => existsSync(path))) return;
  const root = join(data, 'searxng');
  return { root, executable, template, args: ['-I', '-X', `pycache_prefix=${join(root, 'pycache')}`, launcher] };
}

export function searxngLanguage(query: string) {
  if (/[\u3400-\u9fff\uf900-\ufaff]/.test(query)) return 'zh-TW';
  if (/[\u3040-\u30ff]/.test(query)) return 'ja';
  if (/[\uac00-\ud7af]/.test(query)) return 'ko';
  const locale = acceptLanguage().split(',')[0]?.trim();
  return locale && /^[a-z]{2}(?:-[A-Z]{2})?$/.test(locale) && !locale.startsWith('zh') ? locale : 'en';
}

export class LocalSearxng {
  private readonly options: SearxngOptions;
  private child?: ChildProcess;
  private port = 0;
  private starting?: Promise<number>;
  private state: SearxngState = 'stopped';
  private error?: string;
  private unresponsive: string[] = [];
  private searchFailed = false;
  private startedAt?: number;
  private failedAt = 0;
  private idle?: NodeJS.Timeout;
  private stopped = false;

  constructor(options: SearxngOptions) {
    this.options = options;
  }

  available() {
    return existsSync(this.options.executable) && existsSync(this.options.template);
  }

  status(): SearxngStatus {
    const available = this.available();
    return { available, state: available ? this.state : 'unavailable', ...(this.error && { error: this.error }),
      ...(this.unresponsive.length && { unresponsive: this.unresponsive }), ...(this.startedAt && { startedAt: this.startedAt }),
      ...(this.searchFailed && { searchFailed: true }) };
  }

  /** The running process, for tests and diagnostics. */
  get pid() { return this.child?.pid; }

  /** Starts SearXNG when needed and checks that it answers. */
  async ensure(signal: AbortSignal): Promise<number> {
    if (this.stopped) throw new SearxngError('searxng-stopped');
    if (!this.available()) throw new SearxngError('searxng-unavailable');
    if (this.starting) return this.starting;
    if (this.child && this.child.exitCode === null && await this.healthy(AbortSignal.any([signal, AbortSignal.timeout(2_000)]))) return this.port;
    if (Date.now() - this.failedAt < retryAfter) throw new SearxngError('searxng-unavailable');
    await this.kill();
    this.starting = this.start(signal).finally(() => { this.starting = undefined; });
    return this.starting;
  }

  /** Runs one query through SearXNG's JSON API. */
  async search(query: string, language: string, signal: AbortSignal, onStatus?: (status: number) => void) {
    try {
      const result = await this.requestSearch(query, language, signal, onStatus);
      this.searchFailed = false;
      return result;
    } catch (error) {
      this.searchFailed = true;
      throw error;
    }
  }

  private async requestSearch(query: string, language: string, signal: AbortSignal, onStatus?: (status: number) => void) {
    const port = await this.ensure(signal);
    this.touch();
    const url = new URL(`http://${loopback}:${port}/search`);
    url.search = new URLSearchParams({ q: query, format: 'json', language, categories: 'general', pageno: '1' }).toString();
    const response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(searchMs)]),
      headers: { accept: 'application/json', 'accept-language': language } });
    onStatus?.(response.status);
    if (!response.ok) throw new SearxngError('searxng-http-' + response.status);
    const body = await response.json() as { results?: unknown[]; unresponsive_engines?: unknown[] };
    this.unresponsive = (body.unresponsive_engines ?? []).flatMap(entry =>
      Array.isArray(entry) && typeof entry[0] === 'string' ? [String(entry[0]).slice(0, 40)] : []).slice(0, 10);
    const rows: SearxngRow[] = [];
    for (const entry of body.results ?? []) {
      const row = entry && typeof entry === 'object' ? entry as Record<string, unknown> : undefined;
      if (!row || typeof row.url !== 'string') continue;
      rows.push({ title: typeof row.title === 'string' ? row.title : '', url: row.url,
        snippet: typeof row.content === 'string' ? row.content : '',
        date: typeof row.publishedDate === 'string' ? row.publishedDate : null,
        engines: Array.isArray(row.engines) ? row.engines.filter(item => typeof item === 'string').slice(0, 5) : [] });
      if (rows.length >= 40) break;
    }
    return { rows, unresponsive: this.unresponsive };
  }

  async stop() {
    this.stopped = true;
    clearTimeout(this.idle);
    await this.starting?.catch(() => {});
    await this.kill();
  }

  private touch() {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => void this.kill(), this.options.idleMs ?? defaultIdle);
    this.idle.unref();
  }

  private secret() {
    const path = join(this.options.root, 'secret');
    if (!existsSync(path)) {
      try { writeFileSync(path, randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 }); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    }
    const value = readFileSync(path, 'utf8').trim();
    if (!/^[a-f0-9]{64}$/.test(value)) throw new SearxngError('searxng-secret-invalid');
    return value;
  }

  private async start(signal: AbortSignal) {
    const { root } = this.options;
    this.state = 'starting';
    this.error = undefined;
    try {
      for (const folder of [root, join(root, 'tmp'), join(root, 'pycache')]) mkdirSync(folder, { recursive: true });
      const secret = this.secret();
      const port = await freePort();
      const settings = readFileSync(this.options.template, 'utf8').replaceAll('{{port}}', String(port))
        .replaceAll('{{language}}', searxngLanguage('')).replaceAll('{{contact}}', (this.options.contact ?? genericContact).replace(/["\\\r\n]/g, ''));
      writeFileSync(join(root, 'settings.yml'), settings);
      // SearXNG reads limiter.toml next to its settings. The limiter is off for a single local user.
      writeFileSync(join(root, 'limiter.toml'), '# OEP: the limiter is off; SearXNG listens on 127.0.0.1 only.\n');
      const env = Object.fromEntries(['SystemRoot', 'WINDIR', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'ProgramData']
        .flatMap(name => process.env[name] ? [[name, process.env[name]]] : []));
      const child = spawn(this.options.executable, this.options.args, { cwd: root, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
        env: { ...env, TEMP: join(root, 'tmp'), TMP: join(root, 'tmp'), SEARXNG_SETTINGS_PATH: join(root, 'settings.yml'),
          SEARXNG_SECRET: secret, SXNG_PARENT_PID: String(process.pid), PYTHONIOENCODING: 'utf-8' } });
      // Drain stderr so SearXNG never blocks on a full pipe. Its log stays out of tool results.
      child.stderr?.resume();
      this.child = child;
      this.port = port;
      const exited = once(child, 'exit').then(() => true);
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(this.options.startMs ?? defaultStart)]);
      child.once('exit', () => {
        if (this.child === child) {
          this.child = undefined;
          if (this.state === 'running') this.state = 'stopped';
        }
      });
      // The first start compiles Python files, so allow up to 20 s.
      for (;;) {
        if (await Promise.race([exited, pause(200, false)])) throw new SearxngError('searxng-exited');
        if (deadline.aborted) throw new SearxngError('searxng-start-timeout');
        if (await this.healthy(AbortSignal.any([deadline, AbortSignal.timeout(1_000)]))) break;
      }
      this.state = 'running';
      this.startedAt = Date.now();
      this.touch();
      return port;
    } catch (error) {
      this.state = 'failed';
      this.error = error instanceof SearxngError ? error.message : 'searxng-start-failed';
      this.failedAt = Date.now();
      await this.kill(false);
      signal.throwIfAborted();
      throw new SearxngError(this.error);
    }
  }

  private async healthy(signal: AbortSignal) {
    try {
      const response = await fetch(`http://${loopback}:${this.port}/healthz`, { signal });
      await response.body?.cancel();
      return response.ok;
    } catch { return false; }
  }

  private async kill(reset = true) {
    clearTimeout(this.idle);
    const child = this.child;
    this.child = undefined;
    if (reset && this.state !== 'failed') this.state = 'stopped';
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit').then(() => true);
    // TerminateProcess. SearXNG's SQLite caches tolerate a hard stop.
    child.kill();
    if (await Promise.race([exited, pause(3_000, false, { ref: false })])) return;
    if (child.pid && process.platform === 'win32') spawnSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true, stdio: 'ignore' });
  }
}

async function freePort() {
  const server = createServer();
  server.listen(0, loopback);
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  await new Promise<void>(resolve => server.close(() => resolve()));
  return port;
}
