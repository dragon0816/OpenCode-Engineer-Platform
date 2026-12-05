// Runs the supported Git executable as an external process for knowledge-base publishing.
// No shell, fixed argument arrays, an isolated configuration (no system/global config, hooks,
// credential helpers, proxies or prompts) and credentials passed only through the child environment.
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';

export type GitCredential = { username: string; token: string };
export type GitFailure = 'git-missing' | 'offline' | 'auth' | 'rejected' | 'not-found' | 'failed';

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

export function redact(text: string, secrets: readonly string[]) {
  let value = text;
  for (const secret of secrets) if (secret.length >= 4) value = value.split(secret).join('[redacted]');
  return value.replace(/(authorization:\s*\w+\s+)\S+/gi, '$1[redacted]');
}

export function classify(stderr: string): GitFailure {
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

  constructor(stateRoot: string, options: { executable?: string; timeoutMs?: number; authoring?: boolean } = {}) {
    this.executable = options.executable ?? findGit();
    this.home = join(stateRoot, 'git-home');
    this.hooks = join(this.home, 'no-hooks');
    this.config = join(this.home, 'empty-config');
    this.timeout = options.timeoutMs ?? 120_000;
    this.authoring = options.authoring ?? false;
  }

  get available() { return Boolean(this.executable); }

  private environment(credential?: GitCredential) {
    mkdirSync(this.hooks, { recursive: true });
    if (!existsSync(this.config)) writeFileSync(this.config, '');
    const env: NodeJS.ProcessEnv = {};
    for (const key of keptEnvironment) if (process.env[key] !== undefined) env[key] = process.env[key];
    Object.assign(env, {
      HOME: this.home, USERPROFILE: this.home, XDG_CONFIG_HOME: this.home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: this.config,
      GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS: '', GCM_INTERACTIVE: 'never', GIT_OPTIONAL_LOCKS: '0',
      GIT_NO_REPLACE_OBJECTS: '1', GIT_PROTOCOL_FROM_USER: '0', LC_ALL: 'C',
    });
    if (credential) {
      // Passed through the child environment only: never in arguments, URLs, files or logs.
      env.GIT_CONFIG_COUNT = '1';
      env.GIT_CONFIG_KEY_0 = 'http.extraHeader';
      env.GIT_CONFIG_VALUE_0 = 'Authorization: Basic ' + Buffer.from(`${credential.username}:${credential.token}`).toString('base64');
    }
    if (this.authoring) {
      const profile = process.env.USERPROFILE ?? process.env.HOME;
      const nativeSsh = process.env.SystemRoot && join(process.env.SystemRoot, 'System32', 'OpenSSH', 'ssh.exe');
      env.OEP_KB_KNOWN_HOSTS = profile ? join(profile, '.ssh', 'known_hosts') : join(this.home, 'known_hosts');
      env.OEP_KB_SSH_CONFIG = this.config;
      env.OEP_KB_SSH = nativeSsh && existsSync(nativeSsh) ? nativeSsh : 'ssh';
      env.SSH_AUTH_SOCK = process.env.SSH_AUTH_SOCK;
      env.GIT_SSH_VARIANT = 'ssh';
      env.GIT_SSH_COMMAND = '"$OEP_KB_SSH" -F "$OEP_KB_SSH_CONFIG" -o BatchMode=yes -o StrictHostKeyChecking=yes ' +
        '-o "UserKnownHostsFile=$OEP_KB_KNOWN_HOSTS" -o IdentityFile=none -o ForwardAgent=no';
    }
    return env;
  }

  private baseArgs() {
    return ['-c', `core.hooksPath=${this.hooks}`, '-c', 'credential.helper=', '-c', 'core.askPass=', '-c', 'core.fsmonitor=false',
      '-c', 'protocol.allow=never', '-c', 'protocol.https.allow=always', '-c', 'protocol.file.allow=always',
      '-c', 'http.followRedirects=false', '-c', 'http.proxy=', '-c', 'core.symlinks=false', '-c', 'core.autocrlf=false', '-c', 'core.longpaths=true',
      '-c', 'transfer.fsckObjects=true', '-c', 'fetch.fsckObjects=true', '-c', 'receive.fsckObjects=true',
      '-c', 'gc.auto=0', '-c', 'maintenance.auto=false', '-c', 'init.defaultBranch=published', '-c', 'advice.detachedHead=false',
      ...(this.authoring ? ['-c', 'protocol.ssh.allow=always', '-c', 'submodule.recurse=false', '-c', 'core.attributesFile=', '-c', 'commit.gpgSign=false'] : [])];
  }

  /** Runs git with a fixed argument array. Errors carry only a classified reason; output is redacted. */
  run(args: readonly string[], options: { gitDir?: string; input?: string | Buffer; credential?: GitCredential; env?: Record<string, string> } = {}) {
    if (!this.executable) return Promise.reject(new GitError('git-missing'));
    const env = { ...this.environment(options.credential), ...options.env };
    const fullArgs = [...this.baseArgs(), ...(options.gitDir ? ['--git-dir', options.gitDir] : []), ...args];
    const secrets = options.credential ? [options.credential.token, env.GIT_CONFIG_VALUE_0 ?? ''] : [];
    return new Promise<Buffer>((resolve, reject) => {
      const child = execFile(this.executable!, fullArgs, { shell: false, windowsHide: true, encoding: 'buffer', env,
        maxBuffer: outputLimit, timeout: this.timeout, cwd: this.home }, (error, stdout, stderr) => {
        if (!error) { resolve(stdout); return; }
        const message = redact(Buffer.from(stderr ?? '').toString('utf8'), secrets);
        reject(Object.assign(new GitError((error as NodeJS.ErrnoException).code === 'ENOENT' ? 'git-missing' : classify(message)),
          { diagnostic: message.slice(0, 2000) }));
      });
      if (options.input !== undefined) child.stdin?.end(options.input);
      else child.stdin?.end();
    });
  }

  async text(args: readonly string[], options: Parameters<GitRunner['run']>[1] = {}) {
    return (await this.run(args, options)).toString('utf8').trim();
  }
}
