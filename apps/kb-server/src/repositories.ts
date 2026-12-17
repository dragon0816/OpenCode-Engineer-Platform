import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { canonical, sha256 } from '../../../packages/knowledge/src/snapshot.ts';
import { gitBodyLimit, idPattern, memberPattern, oidPattern, org, randomSecret } from './config.ts';
import { Forge, ForgeError } from './forge.ts';
import { branchName, sensitive } from './push-scan.ts';
import { State, type KB, type MarketplaceToken, type Member } from './state.ts';
import { marketplaceMemberName } from './marketplace.ts';
import { entry } from './processes.ts';
import { longPaths, retainCommits } from './receive.ts';

const git = promisify(execFile);
const memberTeam = 'Members';
const packIntervalMs = 3_600_000;
const repoName = (id: string) => 'kb-' + id;
export const repoApi = (id: string) => '/repos/' + org + '/' + repoName(id);
export const repoGit = (id: string) => '/' + org + '/' + repoName(id) + '.git';

export class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

export function bodyObject(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, 'Expected a JSON object.');
  return value as Record<string, unknown>;
}

const allowMissing = (error: unknown) => {
  if (!(error instanceof ForgeError) || error.status !== 404) throw error;
  return undefined;
};

const quoteShell = (value: string) => "'" + value.replaceAll('\\', '/').replaceAll("'", "'\"'\"'") + "'";

export class Repositories {
  readonly forge: Forge;
  readonly state: State;
  #team = 0;
  #work = new Map<string, Promise<unknown>>();
  #receiving = new Map<string, number>();
  #nextPack = new Map<string, number>();

  constructor(forge: Forge, state: State) { this.forge = forge; this.state = state; }

  #serialize<T>(key: string, work: () => Promise<T>) {
    const previous = this.#work.get(key) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(work);
    this.#work.set(key, next);
    void next.finally(() => { if (this.#work.get(key) === next) this.#work.delete(key); }).catch(() => {});
    return next;
  }

  async settle() { await Promise.allSettled(this.#work.values()); }

  beginReceive(id: string) {
    this.#receiving.set(id, (this.#receiving.get(id) ?? 0) + 1);
    return () => {
      const remaining = (this.#receiving.get(id) ?? 1) - 1;
      if (remaining) this.#receiving.set(id, remaining);
      else this.#receiving.delete(id);
    };
  }

  async initialize() {
    const forge = this.forge;
    const group = await forge.api('/orgs/' + org).catch(allowMissing);
    if (!group) await forge.api('/orgs', 'POST', { username: org, visibility: 'private' });
    const teams = await forge.api<{ id: number; name: string }[]>('/orgs/' + org + '/teams');
    const team = teams.find(item => item.name === memberTeam) ?? await forge.api<{ id: number }>(
      '/orgs/' + org + '/teams', 'POST', {
        name: memberTeam, permission: 'write', units_map: { 'repo.code': 'write' },
        includes_all_repositories: true, can_create_org_repo: false,
      });
    this.#team = team.id;
    for (const kb of this.state.kbs()) {
      await this.ensureHook(kb.id);
      await this.#ensureWebhook(kb.id);
      if (!this.state.hasRefBaseline(kb.id)) this.state.seedRefs(kb.id, await this.#branches(kb.id));
    }
  }

  addMember(name: string, existingOnly = false) {
    return this.#serialize('member:' + name, () => this.#issue(name, existingOnly));
  }

  /** The Gitea user for a member name, created when missing. */
  async #forgeUser(name: string) {
    return await this.forge.api<{ id: number }>('/users/' + name).catch(allowMissing) ??
      await this.forge.api<{ id: number }>('/admin/users', 'POST', {
        username: name, email: name + '@oep.invalid', password: randomSecret(), restricted: true, visibility: 'private',
        must_change_password: false, send_notify: false,
      });
  }

  /** Sets a fresh random Gitea password and returns Basic credentials for one token operation. */
  async #basic(name: string) {
    const password = randomSecret();
    await this.forge.api('/admin/users/' + name, 'PATCH', { login_name: name, source_id: 0, password, must_change_password: false });
    return 'Basic ' + Buffer.from(name + ':' + password).toString('base64');
  }

  async #createToken(name: string, tokenName: string, basic: string) {
    const { sha1: token } = await this.forge.api<{ sha1: string }>('/users/' + name + '/tokens', 'POST',
      { name: tokenName, scopes: ['write:repository'] }, basic);
    if (!oidPattern.test(token)) throw new HttpError(502, 'Gitea did not issue a member token.');
    return token;
  }

  async #issue(name: string, existingOnly: boolean) {
    if (!memberPattern.test(name) || name === 'oep-bootstrap' || name === org) throw new HttpError(400, 'Invalid member name.');
    const forge = this.forge;
    let account = this.state.member(name);
    if (!account && existingOnly) throw new HttpError(404, 'Member not found.');
    if (account?.active && account.expires > Date.now()) throw new HttpError(409, 'Revoke the current token before issuing another.');
    if (!account) {
      this.state.saveMember(name, (await this.#forgeUser(name)).id);
      account = this.state.member(name)!;
    }
    const basic = await this.#basic(name);
    await forge.api('/teams/' + this.#team + '/members/' + name, 'PUT');
    if (account.tokenName) {
      await forge.api('/users/' + name + '/tokens/' + account.tokenName, 'DELETE', undefined, basic).catch(allowMissing);
    }
    const tokenName = 'oep-' + randomUUID();
    this.state.reserveToken(name, tokenName);
    const token = await this.#createToken(name, tokenName, basic);
    const expires = this.state.setToken(name, tokenName, token);
    return { username: name, token, expiresAt: new Date(expires).toISOString() };
  }

  /**
   * Issues a short-lived token for a Marketplace actor whose identity ticket the Marketplace just redeemed. The first
   * sign-in creates the member and later ones re-enable it. Each sign-in gets its own token, so OEP on several devices
   * does not sign the others out. The member name is the actor's linked member or the first derived name that is free;
   * that is decided under the member lock, so a name taken meanwhile moves the actor to the longer derived name.
   */
  async marketplaceSignIn(actor: string, disconnect: (hash: string) => void) {
    const linked = this.state.memberForActor(actor)?.username;
    const names = linked ? [linked] : [marketplaceMemberName(actor), marketplaceMemberName(actor, true)];
    for (const name of names) {
      const issued = await this.#serialize('member:' + name, async () => {
        let account = this.state.member(name);
        if (account && account.marketplaceActor !== actor) return undefined;
        const current = this.state.memberForActor(actor);
        if (current && current.username !== name) return undefined;
        if (account && !account.active) {
          // A revoked or restored member starts clean: its earlier sign-in and operator tokens end first.
          for (const token of this.state.marketplaceTokens(name)) await this.#retireMarketplaceToken(token, disconnect);
          if (account.tokenName) await this.#retire(account);
        }
        this.state.linkMarketplace(name, account?.forgeId ?? (await this.#forgeUser(name)).id, actor);
        account = this.state.member(name)!;
        const basic = await this.#basic(name);
        await this.forge.api('/teams/' + this.#team + '/members/' + name, 'PUT');
        const tokenName = 'oep-mp-' + randomUUID();
        const id = this.state.reserveMarketplaceToken(name, tokenName);
        const token = await this.#createToken(name, tokenName, basic);
        const expires = this.state.setMarketplaceToken(id, token);
        return { actor, username: name, token, expiresAt: new Date(expires).toISOString() };
      });
      if (issued) return issued;
    }
    throw new HttpError(409, 'No free KB member name for this Marketplace account. Ask the KB server operator.');
  }

  async #retireMarketplaceToken(token: MarketplaceToken, disconnect?: (hash: string) => void) {
    if (token.hash) disconnect?.(token.hash);
    await this.forge.api('/users/' + token.username + '/tokens/' + token.tokenName, 'DELETE', undefined,
      await this.#basic(token.username)).catch(allowMissing);
    this.state.deleteMarketplaceToken(token.id);
  }

  revoke(name: string, disconnect: (hash: string) => void) {
    return this.#serialize('member:' + name, () => this.#revoke(name, disconnect));
  }

  async #revoke(name: string, disconnect: (hash: string) => void) {
    const member = this.state.member(name);
    if (!member) throw new HttpError(404, 'Member not found.');
    this.state.revoke(name);
    if (member.hash) disconnect(member.hash);
    // Revocation ends this member's Marketplace sign-ins too. A later Marketplace sign-in enables it again.
    for (const token of this.state.marketplaceTokens(name)) if (token.hash) disconnect(token.hash);
    await this.#retire(member);
    for (const token of this.state.marketplaceTokens(name)) await this.#retireMarketplaceToken(token);
  }

  async retireTokens() {
    for (const { username } of this.state.retiredTokens()) {
      await this.#serialize('member:' + username, async () => {
        const member = this.state.member(username);
        if (member?.tokenName && (!member.active || member.expires <= Date.now())) await this.#retire(member);
      }).catch(() => { console.error('Could not delete a retired KB token from Gitea. Retrying.'); });
    }
    for (const { id, username } of this.state.retiredMarketplaceTokens()) {
      await this.#serialize('member:' + username, async () => {
        const token = this.state.retiredMarketplaceTokens().find(row => row.id === id);
        if (token) await this.#retireMarketplaceToken(token);
      }).catch(() => { console.error('Could not delete a retired KB token from Gitea. Retrying.'); });
    }
  }

  async #retire(member: Member) {
    const name = member.username;
    const current = this.state.member(name);
    // An enabled Marketplace member keeps its team access for its sign-in tokens when an operator token ends.
    if (!current?.active || !current.marketplaceActor) {
      await this.forge.api('/teams/' + this.#team + '/members/' + name, 'DELETE').catch(allowMissing);
    }
    if (member.tokenName) {
      await this.forge.api('/users/' + name + '/tokens/' + member.tokenName, 'DELETE', undefined,
        await this.#basic(name)).catch(allowMissing);
    }
    this.state.clearToken(name);
  }

  async create(value: unknown, owner: string, key?: string) {
    const { name, kind = 'document', kbId } = bodyObject(value);
    if (typeof name !== 'string' || !name.trim() || name.length > 120 || /[\u0000-\u001f\u007f]/.test(name) ||
        sensitive(name) || kind !== 'bi' && kind !== 'document' && kind !== 'repo' || kbId !== undefined &&
        (typeof kbId !== 'string' || !idPattern.test(kbId))) throw new HttpError(400, 'Invalid knowledge base metadata.');
    if (key && !/^[A-Za-z0-9._-]{1,128}$/.test(key)) throw new HttpError(400, 'Invalid idempotency key.');
    const requestHash = sha256(canonical({ name, kind, kbId: kbId ?? null }));
    let kb = key ? this.state.request(owner, key) : undefined;
    if (kb && kb.requestHash !== requestHash) throw new HttpError(409, 'The idempotency key already identifies a different request.');
    if (!kb) {
      const record = { id: randomUUID(), kbId: kbId ?? randomUUID(), name, kind,
        createdAt: new Date().toISOString(), owner, requestKey: key ?? null, requestHash } as const;
      this.state.reserve(record);
      kb = { ...record, ready: 0 };
    }
    const reserved = kb;
    return this.#serialize('kb:' + kb.id, async () => {
      if (!this.state.kb(reserved.id)) await this.#initializeRepo(reserved);
      return this.state.kb(reserved.id)!;
    });
  }

  async #initializeRepo(kb: KB) {
    const forge = this.forge;
    const base = repoApi(kb.id);
    // A `repo` KB (the Knowledge Application, design KNOWLEDGE_PIPELINE_APP §3.5) starts empty: no initial commit and an
    // empty ref baseline, so the first push of a locally made root commit is a fast-forward. Legacy kinds are unchanged.
    const empty = kb.kind === 'repo';
    const repo = await forge.api<{ private: boolean }>(base).catch(allowMissing) ?? await forge.api<{ private: boolean }>(
      '/orgs/' + org + '/repos', 'POST', { name: repoName(kb.id), auto_init: !empty, private: true, default_branch: 'main' });
    if (!repo.private) throw new HttpError(503, 'Gitea repository must be private.');
    const existing = empty || await forge.api(base + '/contents/manifest.json').catch(allowMissing);
    if (!existing) {
      const schema = Buffer.from(canonical({ id: 'default', version: 1, kind: kb.kind }) + '\n');
      const manifest = { format: 'oep-kb-source/1', kbId: kb.kbId, kind: kb.kind, schema: { id: 'default', version: 1 },
        edition: null, entries: [{ path: 'schemas/default.json', bytes: schema.length, sha256: sha256(schema) }] };
      const readme = await forge.api<{ sha: string }>(base + '/contents/README.md').catch(allowMissing);
      await forge.api(base + '/contents', 'POST', {
        branch: 'main', message: 'Initialize knowledge base',
        files: [
          { operation: 'create', path: 'manifest.json', content: Buffer.from(canonical(manifest) + '\n').toString('base64') },
          { operation: 'create', path: 'schemas/default.json', content: schema.toString('base64') },
          ...(readme ? [{ operation: 'delete', path: 'README.md', sha: readme.sha }] : []),
        ],
      });
    }
    await this.ensureHook(kb.id);
    await this.#ensureWebhook(kb.id);
    this.state.seedRefs(kb.id, await this.#branches(kb.id));
    this.state.finish(kb.id);
  }

  async #ensureWebhook(id: string) {
    const forge = this.forge;
    const base = repoApi(id) + '/hooks';
    const url = this.forge.config.internalOrigin + '/gitea/push';
    const hooks = await forge.api<{ id: number; config: { url?: string }; active: boolean }[]>(base);
    const existing = hooks.find(hook => hook.config.url?.endsWith('/gitea/push'));
    if (existing?.config.url === url && existing.active) return;
    await forge.api(existing ? base + '/' + existing.id : base, existing ? 'PATCH' : 'POST', {
      type: 'gitea', config: { url, content_type: 'json', secret: this.forge.secrets.hook }, events: ['push'], active: true,
    });
  }

  async ensureHook(id: string) {
    const repo = join(this.forge.config.repoDir, org, repoName(id) + '.git');
    if (!existsSync(join(repo, 'hooks', 'pre-receive'))) throw new Error('Gitea pre-receive hook is missing.');
    const directory = join(repo, 'oep-hooks');
    mkdirSync(directory, { recursive: true });
    const handler = quoteShell(entry);
    const node = quoteShell(process.execPath) + ' --disable-warning=ExperimentalWarning';
    writeFileSync(join(directory, 'pre-receive'), `#!/bin/sh
updates=$(cat) || exit 1
printf '%s\\n' "$updates" | ${node} ${handler} hook scan || exit 1
printf '%s\\n' "$updates" | sh hooks/pre-receive "$@"
`, { mode: 0o755 });
    writeFileSync(join(directory, 'post-receive'), `#!/bin/sh
updates=$(cat) || exit 1
printf '%s\\n' "$updates" | ${node} ${handler} hook record ${id} ${quoteShell(this.forge.config.stateFile)}
printf '%s\\n' "$updates" | sh hooks/post-receive "$@"
`, { mode: 0o755 });
    for (const name of ['update', 'proc-receive']) {
      if (existsSync(join(repo, 'hooks', name))) {
        writeFileSync(join(directory, name), '#!/bin/sh\nexec sh hooks/' + name + ' "$@"\n', { mode: 0o755 });
      }
    }
    for (const [key, value] of [['core.hooksPath', 'oep-hooks'], ['core.logAllRefUpdates', 'always'],
      ['transfer.hideRefs', 'refs/oep-history/'], ['receive.fsckObjects', 'true'],
      ['receive.denyDeleteCurrent', 'true'], ['receive.maxInputSize', String(gitBodyLimit)]]) {
      await git('git', ['-C', repo, 'config', '--local', key, value],
        { windowsHide: true, timeout: 10_000, env: this.forge.gitEnvironment() });
    }
  }

  require(id: string) {
    const kb = idPattern.test(id) ? this.state.kb(id) : undefined;
    if (!kb) throw new HttpError(404, 'Knowledge base not found.');
    return kb;
  }

  async branches(id: string) {
    this.require(id);
    return this.#branches(id);
  }

  #directory(id: string) { return join(this.forge.config.repoDir, org, repoName(id) + '.git'); }

  async #branches(id: string) {
    const refs = await git('git', ['for-each-ref', '--format=%(refname:strip=2) %(objectname)', 'refs/heads/'], {
      cwd: this.#directory(id), windowsHide: true, timeout: 10_000, maxBuffer: 4 * 1024 * 1024,
      env: this.forge.gitEnvironment(),
    });
    return refs.stdout.split(/\r?\n/).filter(Boolean).map(line => {
      const [name, oid] = line.split(' ');
      return { name, oid };
    }).filter(({ name, oid }) => branchName(name) && oidPattern.test(oid) && !sensitive(name));
  }

  async sweepRefs() {
    for (const { id } of this.state.kbs()) {
      // Git updates the ref before post-receive can commit its attributed event.
      if (this.#receiving.has(id)) continue;
      try {
        const before = this.state.lastChange(id);
        const refs = await this.#branches(id);
        const cwd = this.#directory(id);
        if (this.#receiving.has(id)) continue;
        const env = this.forge.gitEnvironment();
        this.state.reconcile(id, refs, before, changes => retainCommits(changes, cwd, env));
        if (Date.now() >= (this.#nextPack.get(id) ?? 0)) {
          await git('git', [...longPaths, 'pack-refs', '--all'], { cwd, env, windowsHide: true, timeout: 30_000 });
          this.#nextPack.set(id, Date.now() + packIntervalMs);
        }
      } catch { console.error('Could not reconcile KB branch refs. Retrying.'); }
    }
  }

  createBranch(id: string, value: unknown, username: string, token: string) {
    const { name, from = 'main' } = bodyObject(value);
    if (!branchName(name) || sensitive(name) || !branchName(from)) throw new HttpError(400, 'Invalid branch or source ref.');
    return this.#serialize('kb:' + id, async () => {
      const branches = await this.branches(id);
      const source = typeof from === 'string' && oidPattern.test(from) ? from :
        branches.find(branch => branch.name === from.replace(/^refs\/heads\//, ''))?.oid;
      if (!source) throw new HttpError(404, 'Source branch not found.');
      const existing = branches.find(branch => branch.name === name);
      if (existing?.oid === source) return existing;
      if (existing) throw new HttpError(409, 'That branch already points to a different commit.');
      const cwd = this.#directory(id);
      const options = { cwd, windowsHide: true, timeout: 10_000, env: this.forge.gitEnvironment() };
      // A raw OID is accepted only when reachable from a currently advertised branch.
      if (oidPattern.test(from)) {
        const reachable = await git('git', ['for-each-ref', '--contains', source, 'refs/heads/'], options).catch(() => null);
        if (!reachable?.stdout.trim()) throw new HttpError(404, 'Source commit is outside the current branch history.');
      }
      const target = 'refs/heads/' + name;
      const auth = Buffer.from(username + ':' + token).toString('base64');
      const release = this.beginReceive(id);
      try {
        await git('git', ['-c', 'http.followRedirects=false', '-c', 'credential.helper=', 'push',
          '--force-with-lease=' + target + ':', this.forge.config.forgeOrigin + repoGit(id), source + ':' + target], {
          ...options, timeout: 60_000, env: { ...this.forge.gitEnvironment([['http.extraHeader', 'Authorization: Basic ' + auth]]),
            GIT_TERMINAL_PROMPT: '0' },
        });
      }
      catch {
        const actual = (await this.branches(id)).find(branch => branch.name === name);
        if (actual?.oid === source) return actual;
        throw new HttpError(409, 'Could not create the branch. Refresh the branch list.');
      } finally { release(); }
      return { name, oid: source };
    });
  }
}
