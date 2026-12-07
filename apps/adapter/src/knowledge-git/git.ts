// Runs the supported Git executable as an external process for knowledge-base publishing.
// No shell, fixed argument arrays, an isolated configuration (no system/global config, hooks,
// credential helpers, proxies or prompts) and credentials passed only through the child environment.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, delimiter, dirname, isAbsolute, join, relative } from 'node:path';

export type GitCredential = { username: string; token: string; tls?: { certificate?: string; publicKey: string } };
export type GitFailure = 'git-missing' | 'certificate' | 'offline' | 'busy' | 'auth' | 'rejected' | 'not-found' | 'failed' | 'cancelled' | 'timeout' | 'too-large';

export class GitError extends Error {
  readonly reason: GitFailure;
  constructor(reason: GitFailure) {
    super(`git ${reason}`);
    this.reason = reason;
  }
}

const outputLimit = 96 * 1024 * 1024;
const keptEnvironment = ['SystemRoot', 'SYSTEMROOT', 'windir', 'ComSpec', 'PATHEXT', 'PATH', 'Path', 'TEMP', 'TMP', 'LANG'];

/** Finds git without searching the current directory. `OEP_GIT` may name an absolute path. */
export function findGit(env: NodeJS.ProcessEnv = process.env) {
  const candidates: string[] = [];
  if (env.OEP_GIT && isAbsolute(env.OEP_GIT)) candidates.push(env.OEP_GIT);
  const names = process.platform === 'win32' ? ['git.exe'] : ['git'];
  for (const folder of (env.PATH ?? env.Path ?? '').split(delimiter)) {
    if (folder && isAbsolute(folder)) for (const name of names) candidates.push(join(folder, name));
  }
  if (process.platform === 'win32') {
    for (const base of [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Programs')]) {
      if (base) candidates.push(join(base, 'Git', 'cmd', 'git.exe'));
    }
  }
  return candidates.find(path => { try { return statSync(path).isFile(); } catch { return false; } });
}

/** Accepts HTTPS URLs without embedded credentials, and absolute local or UNC paths to a repository. */
export function remoteLocation(value: unknown) {
  if (typeof value !== 'string') return;
  const text = value.trim();
  if (!text || text.length > 2048 || /[\u0000-\u001f\u007f]/.test(text) || text.startsWith('-')) return;
  if (/^https:\/\//i.test(text)) {
    try {
      const url = new URL(text);
      if (url.protocol !== 'https:' || url.username || url.password || !url.hostname || url.search || url.hash) return;
      return url.toString();
    } catch { return; }
  }
  if (/^[a-z][a-z0-9+.-]*::/i.test(text) || /^[a-z][a-z0-9+.-]+:\/\//i.test(text) && !/^file:\/\//i.test(text)) return;
  if (/^file:\/\//i.test(text)) return text;
  if (isAbsolute(text) && (process.platform !== 'win32' || /^(?:[a-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+)/i.test(text))) return text;
}

export const localGitRemote = (remote: string) => isAbsolute(remote) || /^file:\/\//i.test(remote);

type GitOptions = { gitDir?: string; input?: string | Buffer; credential?: GitCredential; signal?: AbortSignal;
  localTransport?: boolean; unattended?: boolean; timeoutMs?: number };

function removeGitLocks(directory: string) {
  try {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) removeGitLocks(path);
      else if (entry.isFile() && entry.name.endsWith('.lock')) {
        try { rmSync(path, { force: true }); } catch { /* An inaccessible lock must not hide the Git failure. */ }
      }
    }
  } catch { /* A killed clone may already have removed its directories. */ }
}

export function redact(text: string, secrets: readonly string[]) {
  let value = text;
  for (const secret of secrets) if (secret.length >= 4) value = value.split(secret).join('[redacted]');
  return value.replace(/(authorization:\s*\w+\s+)\S+/gi, '$1[redacted]');
}

export function classify(stderr: string): GitFailure {
  if (/(?:returned error:|HTTP(?: error| code)?|HTTP\/\d(?:\.\d)?)\s*429\b|too many requests/i.test(stderr)) return 'busy';
  if (/(?:returned error:|HTTP\s+)\s*413\b/i.test(stderr)) return 'too-large';
  // curl: "SSL: public key does not match pinned public key". The server answers but is not the pinned one.
  if (/pinned public key/i.test(stderr)) return 'certificate';
  if (/could not resolve host|failed to connect|connection (?:refused|timed out|reset)|timed out|network is unreachable|unable to access|no route to host|SSL|could not read from remote/i.test(stderr)) {
    if (/\b40[13]\b|authentication failed|access denied|permission denied/i.test(stderr)) return 'auth';
    if (/\b404\b|not found|does not appear to be a git repository|repository .* does not exist/i.test(stderr)) return 'not-found';
    return 'offline';
  }
  if (/\b40[13]\b|authentication failed|access denied|permission denied/i.test(stderr)) return 'auth';
  if (/rejected|stale info|non-fast-forward|already exists|failed to push|atomic/i.test(stderr)) return 'rejected';
  if (/does not appear to be a git repository|not found|no such file|cannot find|does not exist|not a git repository/i.test(stderr)) return 'not-found';
  return 'failed';
}

export class GitRunner {
  private readonly executable?: string;
  private readonly home: string;
  private readonly hooks: string;
  private readonly config: string;
  private readonly timeout: number;
  private readonly authoring: boolean;
  private readonly checkouts?: string;

  constructor(stateRoot: string, options: { executable?: string; timeoutMs?: number; authoring?: boolean; checkouts?: string } = {}) {
    this.executable = options.executable ?? findGit();
    this.home = join(stateRoot, 'git-home');
    this.hooks = join(this.home, 'no-hooks');
    this.config = join(this.home, 'empty-config');
    this.timeout = options.timeoutMs ?? 120_000;
    this.authoring = options.authoring ?? false;
    this.checkouts = options.checkouts;
  }

  get available() { return Boolean(this.executable); }

  receivePack(remote: string) {
    // Git starts a separate service for a file remote and drops the client's -c settings.
    // Keep server-side hooks and checked-out branch updates disabled for that local service.
    return localGitRemote(remote) ? ['--receive-pack=git -c "core.hooksPath=$OEP_KB_NO_HOOKS" -c core.fsmonitor=false ' +
      '-c core.alternateRefsCommand= -c receive.denyCurrentBranch=refuse -c receive.autogc=false receive-pack'] : [];
  }

  private environment(credential?: GitCredential) {
    mkdirSync(this.hooks, { recursive: true });
    if (!existsSync(this.config)) writeFileSync(this.config, '');
    const env: NodeJS.ProcessEnv = {};
    for (const key of keptEnvironment) if (process.env[key] !== undefined) env[key] = process.env[key];
    Object.assign(env, {
      HOME: this.home, USERPROFILE: this.home, XDG_CONFIG_HOME: this.home, GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: this.config, GIT_CONFIG_SYSTEM: this.config, GIT_NO_LAZY_FETCH: '1', GIT_ATTR_NOSYSTEM: '1',
      GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS: '', GCM_INTERACTIVE: 'never', GIT_OPTIONAL_LOCKS: '0',
      GIT_NO_REPLACE_OBJECTS: '1', GIT_PROTOCOL_FROM_USER: '0', LC_ALL: 'C',
      OEP_KB_NO_HOOKS: this.hooks,
    });
    if (credential) {
      // Passed through the child environment only: never in arguments, URLs, files or logs.
      const settings = [['http.extraHeader', 'Authorization: Basic ' + Buffer.from(`${credential.username}:${credential.token}`).toString('base64')]];
      if (credential.tls?.certificate) settings.push(['http.sslBackend', 'openssl'], ['http.sslCAInfo', credential.tls.certificate]);
      // A system-trusted leaf keeps the default trust store and must also present the pinned public key.
      if (credential.tls) settings.push(['http.pinnedPubkey', credential.tls.publicKey]);
      env.GIT_CONFIG_COUNT = String(settings.length);
      settings.forEach(([key, value], index) => {
        env['GIT_CONFIG_KEY_' + index] = key;
        env['GIT_CONFIG_VALUE_' + index] = value;
      });
    }
    if (this.authoring) {
      const profile = process.env.USERPROFILE ?? process.env.HOME;
      const nativeSsh = process.env.SystemRoot && join(process.env.SystemRoot, 'System32', 'OpenSSH', 'ssh.exe');
      // Win32 OpenSSH requires ProgramData even with an explicit config. It uses the default named pipe when SSH_AUTH_SOCK is unset.
      if (process.platform === 'win32') env.ProgramData = process.env.ProgramData ?? process.env.PROGRAMDATA;
      env.OEP_KB_KNOWN_HOSTS = profile ? join(profile, '.ssh', 'known_hosts') : join(this.home, 'known_hosts');
      env.OEP_KB_SSH_CONFIG = this.config;
      env.OEP_KB_SSH = nativeSsh && existsSync(nativeSsh) ? nativeSsh : 'ssh';
      env.SSH_AUTH_SOCK = process.env.SSH_AUTH_SOCK;
      env.GIT_SSH_VARIANT = 'ssh';
      env.GIT_SSH_COMMAND = '"$OEP_KB_SSH" -F "$OEP_KB_SSH_CONFIG" -o BatchMode=yes -o StrictHostKeyChecking=yes ' +
        '-o "UserKnownHostsFile=$OEP_KB_KNOWN_HOSTS" -o PreferredAuthentications=publickey -o IdentityFile=none -o ForwardAgent=no';
    }
    return env;
  }

  private clearCheckoutLocks(gitDir: string) {
    if (!this.checkouts || basename(gitDir) !== '.git' || dirname(dirname(gitDir)) !== this.checkouts) return;
    try {
      // The source service serializes this checkout. Refuse paths redirected outside its state directory.
      const state = dirname(this.checkouts);
      const expected = join(realpathSync.native(state), relative(state, gitDir));
      if (!relative(expected, realpathSync.native(gitDir))) removeGitLocks(expected);
    } catch { /* Git may have been stopped before it created any metadata. */ }
  }

  private baseArgs(localTransport: boolean) {
    return ['-c', `core.hooksPath=${this.hooks}`, '-c', 'credential.helper=', '-c', 'core.askPass=', '-c', 'core.fsmonitor=false',
      '-c', 'protocol.allow=never', '-c', 'protocol.https.allow=always', '-c', `protocol.file.allow=${localTransport ? 'always' : 'never'}`,
      '-c', 'http.followRedirects=false', '-c', 'http.proxy=', '-c', 'core.symlinks=false', '-c', 'core.autocrlf=false', '-c', 'core.longpaths=true',
      '-c', 'transfer.fsckObjects=true', '-c', 'fetch.fsckObjects=true', '-c', 'receive.fsckObjects=true',
      '-c', 'gc.auto=0', '-c', 'maintenance.auto=false', '-c', 'init.defaultBranch=published', '-c', 'advice.detachedHead=false',
      ...(this.authoring ? ['-c', 'protocol.ssh.allow=always', '-c', 'submodule.recurse=false', '-c', 'core.attributesFile=', '-c', 'commit.gpgSign=false'] : [])];
  }

  /** Runs git with a fixed argument array. Errors carry only a classified reason; output is redacted. */
  run(args: readonly string[], options: GitOptions = {}) {
    const { signal } = options;
    if (signal?.aborted) return Promise.reject(new GitError('cancelled'));
    if (!this.executable) return Promise.reject(new GitError('git-missing'));
    const env = this.environment(options.credential);
    const fullArgs = [...this.baseArgs(options.localTransport === true), ...(options.gitDir ? ['--git-dir', options.gitDir] : []), ...args];
    const secrets = options.credential ? [options.credential.token, env.GIT_CONFIG_VALUE_0 ?? ''] : [];
    return new Promise<Buffer>((resolve, reject) => {
      const windows = process.platform === 'win32';
      const child = spawn(this.executable!, fullArgs, { shell: false, windowsHide: true, detached: !windows, env, cwd: this.home });
      let timedOut = false;
      let failed: NodeJS.ErrnoException | undefined;
      let exceeded = false;
      const cancel = () => {
        if (!child.pid) return;
        if (!windows) {
          try { process.kill(-child.pid, 'SIGKILL'); } catch { /* The process group already exited. */ }
          return;
        }
        if (child.exitCode !== null || child.signalCode !== null) return;
        const system = process.env.SystemRoot ?? 'C:\\Windows';
        spawnSync(join(system, 'System32', 'taskkill.exe'), ['/T', '/F', '/PID', String(child.pid)],
          { windowsHide: true, stdio: 'ignore', timeout: 5000 });
        child.kill();
      };
      function collect(stream: NodeJS.ReadableStream) {
        const chunks: Buffer[] = [];
        let size = 0;
        stream.on('data', (chunk: Buffer) => {
          if (exceeded) return;
          size += chunk.length;
          if (size > outputLimit) { exceeded = true; cancel(); }
          else chunks.push(chunk);
        });
        return chunks;
      }
      const stdout = collect(child.stdout);
      const stderr = collect(child.stderr);
      const timeout = options.timeoutMs ?? (options.unattended ? this.timeout : 0);
      const timer = timeout > 0 ? setTimeout(() => { timedOut = true; cancel(); }, timeout) : undefined;
      signal?.addEventListener('abort', cancel, { once: true });
      child.on('error', error => { failed = error; });
      child.once('close', (code, killedBy) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
        if (options.gitDir && (signal?.aborted || timedOut || exceeded || killedBy)) this.clearCheckoutLocks(options.gitDir);
        if (signal?.aborted || timedOut) { reject(new GitError(timedOut ? 'timeout' : 'cancelled')); return; }
        if (code === 0 && !failed && !exceeded) { resolve(Buffer.concat(stdout)); return; }
        const message = redact(Buffer.concat(stderr).toString('utf8'), secrets);
        reject(Object.assign(new GitError(failed?.code === 'ENOENT' ? 'git-missing' : classify(message)),
          { diagnostic: message.slice(0, 2000) }));
      });
      child.stdin.on('error', () => { /* Report failures from the Git process. */ });
      child.stdin.end(options.input);
    });
  }

  async text(args: readonly string[], options: GitOptions = {}) {
    return (await this.run(args, options)).toString('utf8').trim();
  }
}
