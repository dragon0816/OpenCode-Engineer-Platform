// S0 spike (docs/design/KNOWLEDGE_PIPELINE_APP.md §3.5 and §9): push a locally made root commit of an `oep.kb/1`
// repository to a LOCAL test knowledge server, the way `kind: "repo"` will. Throwaway code, synthetic data only.
//
// The server has no `kind: "repo"` yet (S6). This spike checks today's behaviour and simulates the S6 change:
//   1. POST /v1/kbs { kind: "repo" } -> expected 400 today;
//   2. a legacy `document` KB (auto_init + manifest commit) -> pushing an unrelated local root commit is refused;
//   3. simulated `kind: "repo"`: the forge repository is recreated EMPTY (no auto_init) through the Gitea admin API
//      and the server is restarted so it re-installs its OEP hooks and webhook; then the local root commit pushes as a
//      fast-forward through the server's Git route, a second computer clones it, both push/pull fast-forward, and a
//      diverged pull is refused.
//
//   OEP_DATA_DIR=<temp> node spike/kb-pipeline-s0/repo-push.ts
// Uses .phase0/kb-assets/gitea.exe (the pinned test Gitea) and only temporary folders and loopback ports.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { promisify } from 'node:util';
import { createHash, randomBytes } from 'node:crypto';
import { loadConfig, readSecrets } from '../../apps/kb-server/src/config.ts';
import { downloadGitea } from '../../apps/kb-server/src/pin.ts';
import { startServer } from '../../apps/kb-server/src/server.ts';
import { syntheticMarketplace } from '../../tests/fixtures/knowledge/marketplace.ts';
import { operator, reservePorts } from '../../tests/fixtures/knowledge/kb-server.ts';
import { requireTestDataDir } from '../../tests/test-data-guard.ts';

const run = promisify(execFile);
type Credential = { username: string; token: string };
const timings: Record<string, number> = {};
async function timed<T>(name: string, work: () => Promise<T>) {
  const t = performance.now();
  try { return await work(); } finally { timings[name] = Math.round(performance.now() - t); }
}

function git(args: string[], cwd: string, credential?: Credential) {
  const auth = credential && Buffer.from(credential.username + ':' + credential.token).toString('base64');
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(cwd, 'absent-git-config'),
    GIT_CONFIG_COUNT: auth ? '4' : '3', GIT_CONFIG_KEY_0: 'user.name', GIT_CONFIG_VALUE_0: 'OEP Knowledge',
    GIT_CONFIG_KEY_1: 'user.email', GIT_CONFIG_VALUE_1: 'knowledge@oep.invalid', GIT_CONFIG_KEY_2: 'credential.helper',
    GIT_CONFIG_VALUE_2: '', GIT_CONFIG_KEY_3: 'http.extraHeader', GIT_CONFIG_VALUE_3: auth ? 'Authorization: Basic ' + auth : '',
    GIT_TERMINAL_PROMPT: '0' };
  return run('git', args, { cwd, env, windowsHide: true, timeout: 120_000, maxBuffer: 16 * 1024 * 1024 });
}

function api(origin: string, route: string, credential?: Credential, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  if (credential) headers.set('authorization', 'Bearer ' + credential.token);
  if (init.body) headers.set('content-type', 'application/json');
  return fetch(origin + route, { ...init, headers });
}

/** A synthetic `oep.kb/1` repository (design §3.1) with N raw files of B bytes and one card per raw file. */
async function makeLocalKb(dir: string, id: string, rawFiles: number, rawBytes: number) {
  await mkdir(join(dir, 'skill'), { recursive: true });
  await mkdir(join(dir, 'raw'));
  await mkdir(join(dir, 'cards'));
  await git(['init', '-q', '-b', 'main'], dir);
  const shas: string[] = [];
  for (let i = 0; i < rawFiles; i++) {
    // Random bytes: incompressible, the worst case for pack size.
    const data = randomBytes(rawBytes);
    const sha = createHash('sha256').update(data).digest('hex');
    shas.push(sha);
    await writeFile(join(dir, 'raw', `${sha.slice(0, 12)}-synthetic-${i}.bin`), data);
    await writeFile(join(dir, 'cards', `synthetic-card-${i}.md`), [
      '---', 'format: oep.card/1', `id: synthetic-card-${i}`, `title: Synthetic card ${i}`, 'origin: import',
      'tags:', '  product: [X1]', 'raw:', `  - sha256: ${sha}`, `    path: raw/${sha.slice(0, 12)}-synthetic-${i}.bin`, '---', '',
      '## Summary', `Synthetic summary ${i}.`, '', '## Evidence', `> Synthetic quote ${i}. [raw 1]`, ''].join('\n'));
  }
  await writeFile(join(dir, 'kb.json'), JSON.stringify({ format: 'oep.kb/1', id, title: 'Synthetic KB', about: '',
    created: '2026-12-17T00:00:00Z', skillRaw: [] }, null, 2) + '\n');
  await writeFile(join(dir, '.gitignore'), '.index/\n');
  await writeFile(join(dir, 'skill', 'SKILL.md'), '---\nname: synthetic\ndescription: Synthetic.\ncard-format: oep.card/1\n' +
    'tags:\n  product:\n    required: true\n---\nSynthetic instructions.\n');
  await git(['add', '-A'], dir);
  await git(['commit', '-q', '-m', 'Import synthetic data', '-m', 'Run: s0\nKind: import'], dir);
  return (await git(['rev-parse', 'HEAD'], dir)).stdout.trim();
}

const root = await mkdtemp(join(requireTestDataDir(), 'kb-s0-'));
const binary = resolve('.phase0/kb-assets/gitea.exe');
await downloadGitea(binary);
const market = await syntheticMarketplace();
const [apiPort, giteaPort, internal, tunnel] = await reservePorts(4);
const config = loadConfig({ OEP_KB_ROOT: join(root, 's'), OEP_KB_GITEA: binary, OEP_KB_LAN_PORT: String(apiPort),
  OEP_KB_MARKETPLACE_ORIGIN: market.origin, OEP_KB_GITEA_PORT: String(giteaPort), OEP_KB_INTERNAL_PORT: String(internal),
  OEP_KB_INSECURE_LOOPBACK: '1', OEP_KB_TUNNEL_PORT: String(tunnel), OEP_KB_TUNNEL_ORIGIN: 'https://kb.example.com' });
let server = await timed('serverStart', () => startServer(config));
const report: Record<string, unknown> = {};
try {
  const member = (await operator(config, '/add', 's0-editor')).body as Credential;
  const lan = config.lanOrigin;

  // 1. kind "repo" today.
  const repoKind = await api(lan, '/v1/kbs', member, { method: 'POST', headers: { 'idempotency-key': 's0-repo' },
    body: JSON.stringify({ name: 'S0 repo kind', kind: 'repo' }) });
  report.kindRepoToday = repoKind.status;

  // 2. A legacy document KB refuses an unrelated root commit.
  const created = await api(lan, '/v1/kbs', member, { method: 'POST', headers: { 'idempotency-key': 's0-doc' },
    body: JSON.stringify({ name: 'S0 synthetic' }) });
  assert.equal(created.status, 201);
  const kb = await created.json() as { id: string; kbId: string };
  const remote = lan + '/git/' + kb.id + '.git';
  const local = join(root, 'local');
  await mkdir(local);
  const rawFiles = Number(process.env.S0_RAW_FILES ?? 50);
  const rawBytes = Number(process.env.S0_RAW_BYTES ?? 200_000);
  const head = await timed('localCommit', () => makeLocalKb(local, 'synthetic-kb', rawFiles, rawBytes));
  await git(['remote', 'add', 'origin', remote], local);
  const refused = await git(['push', 'origin', 'main'], local, member).then(() => 'accepted', (error: { stderr: string }) =>
    (error.stderr.match(/\[rejected\][^\n]*|error:[^\n]*/) ?? ['refused'])[0].trim());
  report.rootPushToLegacyKb = refused;

  // 3. Simulated kind "repo": an empty forge repository, then the server restarts and re-installs its hooks.
  const admin = { authorization: 'token ' + readSecrets(config).admin, 'content-type': 'application/json' };
  const forgeRepo = config.forgeOrigin + '/api/v1/repos/oep-kbs/kb-' + kb.id;
  assert.equal((await fetch(forgeRepo, { method: 'DELETE', headers: admin })).status, 204);
  const empty = await fetch(config.forgeOrigin + '/api/v1/orgs/oep-kbs/repos', { method: 'POST', headers: admin,
    body: JSON.stringify({ name: 'kb-' + kb.id, auto_init: false, private: true, default_branch: 'main' }) });
  assert.equal(empty.status, 201, await empty.text());
  await server.stop();
  server = await timed('serverRestart', () => startServer(config));

  await timed('rootPush', () => git(['push', '-u', 'origin', 'main'], local, member));
  const second = join(root, 'second');
  await timed('clone', () => git(['clone', '-q', remote, second], root, member));
  assert.equal((await git(['rev-parse', 'HEAD'], second)).stdout.trim(), head);
  const branches = await api(lan, '/v1/kbs/' + kb.id + '/branches', member).then(response => response.json());
  report.serverBranches = branches;

  // Fast-forward push from the clone, fast-forward pull on the first computer.
  await writeFile(join(second, 'cards', 'synthetic-card-extra.md'), 'synthetic\n');
  await git(['add', '-A'], second);
  await git(['commit', '-q', '-m', 'Import one more card', '-m', 'Run: s0b\nKind: import'], second);
  await timed('incrementalPush', () => git(['push', '-q'], second, member));
  await timed('ffPull', () => git(['pull', '-q', '--ff-only'], local, member));

  // Diverged: both commit, one pushes, the other's ff-only pull is refused.
  await writeFile(join(local, 'cards', 'synthetic-card-a.md'), 'a\n');
  await git(['add', '-A'], local);
  await git(['commit', '-q', '-m', 'Local change'], local);
  await writeFile(join(second, 'cards', 'synthetic-card-b.md'), 'b\n');
  await git(['add', '-A'], second);
  await git(['commit', '-q', '-m', 'Remote change'], second);
  await git(['pull', '-q', '--ff-only'], second, member);
  await git(['push', '-q'], second, member);
  report.divergedPull = await git(['pull', '--ff-only'], local, member).then(() => 'accepted', (error: { stderr: string }) =>
    (error.stderr.match(/fatal:[^\n]*/) ?? ['refused'])[0].trim());
  report.divergedPush = await git(['push'], local, member).then(() => 'accepted', (error: { stderr: string }) =>
    (error.stderr.match(/\[rejected\][^\n]*/) ?? ['refused'])[0].trim());
  const pack = await git(['count-objects', '-vH'], local);
  report.localRepo = pack.stdout.split('\n').filter(line => /size-pack|count|in-pack/.test(line)).join('; ');
  report.raw = { files: rawFiles, bytesEach: rawBytes, mb: +(rawFiles * rawBytes / 2 ** 20).toFixed(1) };
} finally {
  await server.stop();
  await market.close();
}
console.log(JSON.stringify({ ...report, timingsMs: timings }, null, 2));
