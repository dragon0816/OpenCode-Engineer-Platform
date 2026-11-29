// Git repositories for assistant project folders: clone into an empty folder, or record the remote of an existing checkout.
// Git runs as an external process with fixed argument arrays and no shell. Each call uses an isolated Git configuration
// (no system or global config, hooks, credential helpers or prompts), allows only the HTTPS and SSH transports,
// and receives an HTTPS credential only through the child environment, never in arguments, URLs, files or logs.
import { execFile, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { HttpError } from '../http/errors.ts';
import type { WebMessageCode } from '../http/messages.ts';
import { classify, findGit, type GitCredential, redact } from '../knowledge-git/git.ts';

export type Secrets = { read(ref: string): unknown; write(ref: string, value?: object): void };
export type CloneRequest = { url: string; credential?: GitCredential };
export type RepositoryRecord = { url: string | null; origin: 'clone' | 'existing'; credentialRef: string | null };

const control = /[\u0000-\u0020\u007f]/;
const scpLike = /^(?:([A-Za-z0-9._~][A-Za-z0-9._~-]*)@)?([A-Za-z0-9][A-Za-z0-9.-]+|\[[0-9A-Fa-f:.]+\]):([^/\\][^\\]*)$/;

/**
 * Accepts `https://host/path`, `ssh://[user@]host[:port]/path` and `user@host:path`.
 * Rejects embedded passwords, query strings and every other transport, such as `file:`, `ext::`, `git://`, `http://` and local paths.
 */
export function projectRepoUrl(value: unknown) {
  if (typeof value !== 'string') return;
  const text = value.trim();
  if (!text || text.length > 2048 || control.test(text) || text.startsWith('-') || /^[a-z][a-z0-9+.-]*::/i.test(text)) return;
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(text)?.[1]?.toLowerCase();
  if (scheme) {
    if (scheme !== 'https' && scheme !== 'ssh') return;
    let url: URL;
    try { url = new URL(text); } catch { return; }
    if (url.protocol !== scheme + ':' || url.password || !url.hostname || url.hostname.startsWith('-') ||
        url.search || url.hash || url.pathname.length < 2 || /\/-/.test(url.pathname)) return;
    if (scheme === 'https' && url.username) return;
    if (scheme === 'ssh' && url.username.startsWith('-')) return;
    return url.href;
  }
  const match = scpLike.exec(text);
  // A single-letter host is a Windows drive letter, so `C:\path` and `C:/path` stay rejected.
  if (!match || match[3].startsWith('-') || match[2].startsWith('-')) return;
  return text;
}

export const isHttpsRepo = (url: string) => /^https:\/\//i.test(url);

export function projectRepoName(url: string) {
  const path = scpLike.exec(url)?.[3] ?? new URL(url).pathname;
  const name = path.replace(/\/+$/, '').split('/').at(-1) ?? '';
  try { return decodeURIComponent(name).replace(/\.git$/i, ''); }
  catch { return name.replace(/\.git$/i, ''); }
}

export function projectCredential(username: unknown, token: unknown): GitCredential | undefined {
  if ((username === undefined || username === '') && (token === undefined || token === '')) return;
  if (typeof username !== 'string' || typeof token !== 'string' || !username.trim() || !token || username.length > 200 ||
      token.length > 4096 || /[\u0000-\u001f:]/.test(username) || /[\u0000-\u001f]/.test(token)) {
    throw new HttpError(400, 'project-git-credential-invalid');
  }
  return { username: username.trim(), token };
}

/** Protected-storage reference for a project's HTTPS credential. Storage IDs are 32 hex characters. */
export const projectCredentialRef = (agent: string) =>
  createHash('sha256').update('oep-project-repository:' + agent).digest('hex').slice(0, 32);

const failures: Record<string, [number, WebMessageCode]> = {
  'git-missing': [503, 'project-git-missing'],
  offline: [502, 'project-git-offline'],
  auth: [403, 'project-git-auth'],
  'not-found': [404, 'project-git-not-found'],
  rejected: [409, 'project-git-failed'],
  failed: [502, 'project-git-failed'],
};

/** Maps Git's error output to a plain-language message code. The output itself is never shown or logged. */
export function cloneFailure(stderr: string, missing = false) {
  if (missing) return new HttpError(...failures['git-missing']);
  if (/remote branch .* not found/i.test(stderr)) return new HttpError(404, 'project-git-branch-not-found');
  if (/host key verification failed|no matching host key|REMOTE HOST IDENTIFICATION HAS CHANGED/i.test(stderr)) {
    return new HttpError(403, 'project-git-host-key');
  }
  if (/permission denied \(publickey/i.test(stderr)) return new HttpError(...failures.auth);
  return new HttpError(...failures[classify(stderr)]);
}

const keptEnvironment = ['SystemRoot', 'SYSTEMROOT', 'windir', 'ComSpec', 'PATHEXT', 'PATH', 'Path', 'TEMP', 'TMP', 'LANG',
  // SSH reads the user's keys and known hosts from the profile and may use the user's agent.
  'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'HOME', 'SSH_AUTH_SOCK'];

export class ProjectGit {
  private readonly executable?: string;
  private readonly home: string;
  private readonly hooks: string;
  private readonly config: string;
  private readonly timeout: number;

  constructor(stateRoot: string, options: { executable?: string; timeoutMs?: number } = {}) {
    this.executable = options.executable ?? findGit();
    this.home = stateRoot;
    this.hooks = join(stateRoot, 'no-hooks');
    this.config = join(stateRoot, 'empty-config');
    this.timeout = options.timeoutMs ?? 10 * 60_000;
  }

  get available() { return Boolean(this.executable); }

  environment(credential?: GitCredential) {
    mkdirSync(this.hooks, { recursive: true });
    if (!existsSync(this.config)) writeFileSync(this.config, '');
    const env: NodeJS.ProcessEnv = {};
    for (const key of keptEnvironment) if (process.env[key] !== undefined) env[key] = process.env[key];
    Object.assign(env, {
      GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: this.config, GIT_ALLOW_PROTOCOL: 'https:ssh', GIT_PROTOCOL_FROM_USER: '0',
      GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS: '', GCM_INTERACTIVE: 'never', GIT_OPTIONAL_LOCKS: '0',
      GIT_NO_REPLACE_OBJECTS: '1', LC_ALL: 'C',
    });
    if (credential) {
      // Passed through the child environment only. Git never writes it to the clone's configuration.
      env.GIT_CONFIG_COUNT = '1';
      env.GIT_CONFIG_KEY_0 = 'http.extraHeader';
      env.GIT_CONFIG_VALUE_0 = 'Authorization: Basic ' + Buffer.from(`${credential.username}:${credential.token}`).toString('base64');
    }
    return env;
  }

  baseArgs() {
    return ['-c', `core.hooksPath=${this.hooks}`, '-c', 'credential.helper=', '-c', 'core.askPass=', '-c', 'core.fsmonitor=false',
      '-c', 'protocol.allow=never', '-c', 'protocol.https.allow=always', '-c', 'protocol.ssh.allow=always',
      '-c', 'core.sshCommand=ssh -o BatchMode=yes', '-c', 'http.followRedirects=false', '-c', 'core.symlinks=false',
      '-c', 'core.longpaths=true', '-c', 'transfer.fsckObjects=true', '-c', 'fetch.fsckObjects=true', '-c', 'submodule.recurse=false',
      '-c', 'advice.detachedHead=false'];
  }

  /** Clone arguments. `--` ends option parsing so the URL and folder are never read as options. */
  cloneArgs(url: string, folder: string, branch: string | null) {
    return ['clone', '--no-recurse-submodules', '--origin', 'origin', ...(branch ? ['--branch', branch] : []), '--', url, folder];
  }

  /** Runs Git. Errors carry only a mapped message code; the redacted output stays on the error for tests. */
  async run(args: readonly string[], credential?: GitCredential) {
    await this.output(args, credential);
  }

  output(args: readonly string[], credential?: GitCredential, signal?: AbortSignal, cwd = this.home) {
    if (!this.executable) return Promise.reject(cloneFailure('', true));
    if (signal?.aborted) return Promise.reject(signal.reason);
    const env = this.environment(credential);
    const secrets = credential ? [credential.token, env.GIT_CONFIG_VALUE_0 ?? ''] : [];
    return new Promise<Buffer>((done, fail) => {
      const child = execFile(this.executable!, [...this.baseArgs(), ...args], { shell: false, windowsHide: true, encoding: 'buffer', env,
        maxBuffer: 8 * 1024 * 1024, timeout: this.timeout, cwd }, (error, stdout, stderr) => {
        signal?.removeEventListener('abort', cancel);
        if (signal?.aborted) { fail(signal.reason); return; }
        if (!error) { done(stdout); return; }
        const diagnostic = redact(Buffer.from(stderr ?? '').toString('utf8'), secrets);
        fail(Object.assign(cloneFailure(diagnostic, (error as NodeJS.ErrnoException).code === 'ENOENT'),
          { diagnostic: diagnostic.slice(0, 2000) }));
      });
      const cancel = () => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        if (child.pid && process.platform === 'win32' && process.env.SystemRoot) {
          spawnSync(join(process.env.SystemRoot, 'System32/taskkill.exe'), ['/T', '/F', '/PID', String(child.pid)],
            { windowsHide: true, stdio: 'ignore', timeout: 5000 });
        }
        child.kill();
      };
      signal?.addEventListener('abort', cancel, { once: true });
      child.stdin?.end();
    });
  }

  /** Reads the remote of an existing checkout without running Git inside it, so its hooks and settings never execute. */
  checkoutRemote(folder: string) {
    const config = checkoutConfig(folder);
    if (!config || !this.executable) return null;
    mkdirSync(this.home, { recursive: true });
    const result = spawnSync(this.executable, ['config', '--file', config, '--no-includes', '--null', '--get-regexp', '^remote\\..*\\.url$'], {
      env: this.environment(), shell: false, windowsHide: true, encoding: 'utf8', timeout: 5000, cwd: this.home,
      stdio: ['ignore', 'pipe', 'ignore'] });
    if (result.status !== 0 || !result.stdout) return null;
    const remotes = result.stdout.split('\0').filter(Boolean).map(entry => {
      const split = entry.indexOf('\n');
      return { key: entry.slice(0, split), value: entry.slice(split + 1) };
    });
    const chosen = remotes.find(({ key }) => key.toLowerCase() === 'remote.origin.url') ?? remotes[0];
    return chosen ? displayRemote(chosen.value) : null;
  }
}

/** Finds the configuration file of a checkout rooted at `folder`, including linked worktrees. */
function checkoutConfig(folder: string) {
  const dotGit = join(folder, '.git');
  let gitDir: string;
  try {
    const stat = lstatSync(dotGit);
    if (stat.isDirectory()) gitDir = dotGit;
    else if (stat.isFile() && stat.size < 4096) {
      const line = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(dotGit, 'utf8'))?.[1];
      if (!line) return;
      gitDir = resolve(folder, line);
    } else return;
    const common = join(gitDir, 'commondir');
    const root = existsSync(common) ? resolve(gitDir, readFileSync(common, 'utf8').trim()) : gitDir;
    const config = join(root, 'config');
    return lstatSync(config).isFile() ? config : undefined;
  } catch { return; }
}

/** Removes any credentials from a recorded remote and keeps only supported transports. */
export function displayRemote(value: string) {
  let text = value.trim();
  if (/^https:\/\//i.test(text)) {
    try {
      const url = new URL(text);
      url.username = url.password = '';
      url.search = url.hash = '';
      text = url.href;
    } catch { return null; }
  }
  return projectRepoUrl(text) ?? null;
}

export class ProjectRepositories {
  readonly git: ProjectGit;
  private readonly secrets: Secrets;

  constructor(git: ProjectGit, secrets: Secrets) {
    this.git = git;
    this.secrets = secrets;
  }

  /**
   * Clones into an existing, validated, empty folder. The returned rollback removes everything the clone created
   * and the stored credential, for use when saving the project fails afterwards.
   */
  async clone(agent: string, folder: string, request: CloneRequest, branch: string | null) {
    if (!this.git.available) throw cloneFailure('', true);
    if (request.credential && !isHttpsRepo(request.url)) throw new HttpError(400, 'project-git-credential-invalid');
    let entries: string[];
    try { entries = readdirSync(folder); } catch { throw new HttpError(400, 'project-folder-invalid'); }
    if (entries.length) throw new HttpError(409, 'project-git-folder-not-empty');
    const clean = () => {
      for (const entry of readdirSync(folder)) rmSync(join(folder, entry), { recursive: true, force: true, maxRetries: 3 });
    };
    try { await this.git.run(this.git.cloneArgs(request.url, folder, branch), request.credential); }
    catch (error) {
      try { clean(); } catch { /* The owner can remove a partial clone from the folder. */ }
      throw error;
    }
    const ref = projectCredentialRef(agent);
    try { if (request.credential) this.secrets.write(ref, request.credential); }
    catch (error) {
      try { clean(); } catch { /* As above. */ }
      throw error;
    }
    const record: RepositoryRecord = { url: request.url, origin: 'clone', credentialRef: request.credential ? ref : null };
    const secrets = this.secrets;
    return {
      record,
      rollback() {
        try { clean(); } catch { /* As above. */ }
        if (record.credentialRef) try { secrets.write(ref); } catch { /* An unreferenced credential is harmless. */ }
      },
    };
  }

  /** Deletes a stored credential once no project location references it. */
  release(agent: string, referenced: boolean) {
    if (!referenced) this.secrets.write(projectCredentialRef(agent));
  }
}
