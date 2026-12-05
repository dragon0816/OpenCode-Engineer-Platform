import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { createWriteStream, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { gitBodyLimit, loopback, org, type Config, type Secrets } from './config.ts';
import { verifyGitea } from './pin.ts';
import { forgeCommand } from './processes.ts';

const run = promisify(execFile);
const administrator = 'oep-bootstrap';
const iniPath = (value: string) => {
  if (/[\r\n`]/.test(value)) throw new Error('Unsupported path in KB server configuration.');
  return '`' + value.replaceAll('\\', '/') + '`';
};

function writeIni(config: Config, secrets: Secrets) {
  mkdirSync(config.forgeDir, { recursive: true, mode: 0o700 });
  const appData = join(config.forgeDir, 'data');
  writeFileSync(config.ini, `APP_NAME = OEP Knowledge
RUN_MODE = prod

[server]
PROTOCOL = http
HTTP_ADDR = ${loopback}
HTTP_PORT = ${config.forgePort}
ROOT_URL = ${config.forgeOrigin}/
LOCAL_ROOT_URL = ${config.forgeOrigin}/
APP_DATA_PATH = ${iniPath(appData)}
DISABLE_SSH = true
SSH_CREATE_AUTHORIZED_KEYS_FILE = false
SSH_ROOT_PATH = ${iniPath(join(appData, 'ssh'))}
LFS_START_SERVER = false
GRACEFUL_HAMMER_TIME = 8s

[database]
DB_TYPE = sqlite3
PATH = ${iniPath(join(config.forgeDir, 'gitea.sqlite'))}

[repository]
ROOT = ${iniPath(config.repoDir)}
DEFAULT_BRANCH = main
FORCE_PRIVATE = true
DISABLE_HTTP_GIT = false
ENABLE_PUSH_CREATE_USER = false
ENABLE_PUSH_CREATE_ORG = false

[git]
PULL_REQUEST_PUSH_MESSAGE = false

[git.config]
receive.maxInputSize = ${gitBodyLimit}
receive.fsckObjects = true
receive.denyNonFastForwards = false

[service]
DISABLE_REGISTRATION = true
REQUIRE_SIGNIN_VIEW = true
ENABLE_REVERSE_PROXY_AUTHENTICATION = false

[security]
INSTALL_LOCK = true
DISABLE_GIT_HOOKS = true
ALLOWED_HOST_LIST = ${loopback}:${config.internalPort}
EGRESS_MODE = strict
SECRET_KEY = ${secrets.key}
INTERNAL_TOKEN = ${secrets.forgeInternal}

[oauth2]
ENABLED = false
JWT_SECRET = ${secrets.jwt}

[webhook]
DELIVER_TIMEOUT = 8

[actions]
ENABLED = false

[packages]
ENABLED = false

[log]
MODE = console
LEVEL = Warn
logger.access.MODE =
logger.router.MODE =
`, { mode: 0o600 });
}

export class ForgeError extends Error {
  constructor(readonlyStatus: number, operation: string) {
    super('Gitea ' + operation + ' returned HTTP ' + readonlyStatus + '.');
    this.status = readonlyStatus;
  }
  readonly status: number;
}

export class Forge {
  readonly config: Config;
  readonly secrets: Secrets;
  #child?: ChildProcess;
  #pid?: number;
  #restart?: Promise<void>;
  #stopping = false;
  ready = false;

  constructor(config: Config, secrets: Secrets, privateRoot = false) {
    this.config = config;
    this.secrets = secrets;
    this.#gitSafeDirectory = privateRoot ? join(config.repoDir, org).replaceAll('\\', '/') + '/*' : undefined;
  }
  #gitSafeDirectory?: string;

  get pid() { return this.#pid; }

  gitEnvironment(settings: [string, string][] = []) {
    // Git for Windows needs a protected exception when the service user opens an Administrators-owned repository.
    if (this.#gitSafeDirectory) settings = [['safe.directory', this.#gitSafeDirectory], ...settings];
    if (!settings.length) return process.env;
    const env = { ...process.env };
    const offset = Number(env.GIT_CONFIG_COUNT ?? 0);
    env.GIT_CONFIG_COUNT = String(offset + settings.length);
    settings.forEach(([key, value], index) => {
      env['GIT_CONFIG_KEY_' + (offset + index)] = key;
      env['GIT_CONFIG_VALUE_' + (offset + index)] = value;
    });
    return env;
  }

  #environment() {
    const temp = join(this.config.forgeDir, 'tmp');
    mkdirSync(temp, { recursive: true, mode: 0o700 });
    return { ...this.gitEnvironment(), TMP: temp, TMPDIR: temp };
  }

  async command(args: string[], timeout = 60_000) {
    try {
      const command = forgeCommand(this.config.binary, this.#args(args));
      return await run(command.file, command.args, {
        cwd: this.config.forgeDir, env: this.#environment(), timeout, windowsHide: true, maxBuffer: 2 * 1024 * 1024,
      });
    } catch {
      throw new Error('Gitea command failed (' + args.slice(0, 3).join(' ') + '). Inspect the private forge log.');
    }
  }

  #args(args: string[]) {
    return ['--work-path', this.config.forgeDir, '--config', this.config.ini, ...args];
  }

  async start() {
    await verifyGitea(this.config.binary);
    writeIni(this.config, this.secrets);
    if (!this.secrets.admin) await this.#bootstrap();
    await this.command(['admin', 'regenerate', 'hooks']);
    await this.#launch();
  }

  async #bootstrap() {
    await this.command(['migrate']);
    const list = await this.command(['admin', 'user', 'list', '--admin']);
    if (!list.stdout.split(/\r?\n/).some(line => line.trim().split(/\s+/)[1] === administrator)) {
      await this.command(['admin', 'user', 'create', '--admin', '--username', administrator, '--email',
        'bootstrap@oep.invalid', '--random-password', '--random-password-length', '48', '--must-change-password=false']);
    }
    const output = await this.command(['admin', 'user', 'generate-access-token', '--username', administrator,
      '--token-name', 'kb-server-' + Date.now(), '--raw']);
    const token = output.stdout.split(/\r?\n/).map(line => line.trim()).find(line => /^[a-f0-9]{40}$/.test(line));
    if (!token) throw new Error('Gitea did not return a bootstrap credential.');
    this.secrets.admin = token;
    const file = join(this.config.root, 'secrets.json');
    const next = file + '.next';
    writeFileSync(next, JSON.stringify(this.secrets), { mode: 0o600 });
    renameSync(next, file);
  }

  async #launch() {
    const config = this.config;
    const log = createWriteStream(join(config.forgeDir, 'forge.log'), { flags: 'a', mode: 0o600 });
    log.on('error', () => { console.error('KB server could not write the private Gitea log.'); });
    const command = forgeCommand(config.binary, this.#args(['web']), config.root);
    const child = spawn(command.file, command.args, {
      cwd: config.forgeDir, env: this.#environment(), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
    });
    child.stdin.end();
    this.#child = child;
    if (process.platform !== 'win32') this.#pid = child.pid;
    child.stdout.pipe(log, { end: false });
    const stderr = createInterface({ input: child.stderr });
    stderr.on('line', line => {
      const report = /^OEP-KB-GITEA-PID (\d+)$/.exec(line);
      if (report && this.#child === child) this.#pid = Number(report[1]);
      else log.write(line + '\n');
    });
    let failed = false;
    child.once('error', () => { failed = true; });
    child.once('close', () => {
      log.end();
      if (this.#child !== child) return;
      this.#child = undefined;
      this.#pid = undefined;
      const wasReady = this.ready;
      this.ready = false;
      if (wasReady && !this.#stopping) this.#scheduleRestart();
    });
    try {
      const deadline = Date.now() + 90_000;
      while (Date.now() < deadline && !this.#stopping) {
        if (failed || this.#child !== child || child.exitCode !== null) break;
        const check = await fetch(config.forgeOrigin + '/api/healthz', { signal: AbortSignal.timeout(800) }).catch(() => null);
        if (check?.ok && this.#pid && this.#child === child && child.exitCode === null && !this.#stopping) {
          await this.api('/user');
          if (this.#child !== child || this.#stopping) break;
          this.ready = true;
          return;
        }
        await delay(250);
      }
      throw new Error('Gitea did not become healthy. Inspect the private forge log.');
    } catch (error) {
      if (this.#child === child && child.pid) child.kill();
      throw error;
    }
  }

  #scheduleRestart() {
    this.#restart = (async () => {
      for (let attempt = 0; !this.#stopping; attempt++) {
        await delay(Math.min(500 * 2 ** attempt, 10_000));
        if (this.#stopping) break;
        try { await this.#launch(); return; }
        catch { console.error('Gitea restart failed. Retrying.'); }
      }
    })();
  }

  async stop() {
    this.#stopping = true;
    const child = this.#child;
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      let timer: NodeJS.Timeout | undefined;
      const exited = new Promise<void>(resolve => { child.once('close', resolve); });
      try { await this.command(['manager', 'shutdown'], 8_000); } catch { child.kill(); }
      await Promise.race([exited, new Promise<void>(resolve => { timer = setTimeout(resolve, 10_000); })]);
      clearTimeout(timer);
      if (child.exitCode === null && child.signalCode === null) {
        child.kill();
        await exited;
      }
    }
    await this.#restart;
  }

  async api<T = unknown>(path: string, method = 'GET', body?: unknown, authorization = 'token ' + this.secrets.admin): Promise<T> {
    const response = await fetch(this.config.forgeOrigin + '/api/v1' + path, {
      method, headers: { authorization, 'content-type': 'application/json' }, redirect: 'error',
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(90_000),
    }).catch(() => { throw new ForgeError(503, 'request'); });
    if (!response.ok) {
      await response.body?.cancel();
      throw new ForgeError(response.status, method);
    }
    return (response.status === 204 || response.headers.get('content-length') === '0' ? undefined : await response.json()) as T;
  }

}
