import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHmac, randomBytes, randomUUID, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer, request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { get as getHttps } from 'node:https';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { userInfo } from 'node:os';
import { promisify } from 'node:util';
import { gitBodyLimit, loadConfig, loopback, readSecrets, type Config } from '../../apps/kb-server/src/config.ts';
import { backup, namedTunnel, retiredLauncherFiles } from '../../apps/kb-server/src/operations.ts';
import { marketplaceMemberName, redeemMarketplaceTicket } from '../../apps/kb-server/src/marketplace.ts';
import { certificate } from '../../apps/kb-server/src/certificate.ts';
import { downloadGitea } from '../../apps/kb-server/src/pin.ts';
import { startServer } from '../../apps/kb-server/src/server.ts';
import { certificateStatus } from '../../apps/kb-server/src/certificate.ts';
import { marketplaceAuthPath, marketplaceGrant } from '../../packages/contracts/src/kb-server.ts';
import { syntheticMarketplace } from '../fixtures/knowledge/marketplace.ts';
import { requireTestDataDir } from '../test-data-guard.ts';
import { close, listen, operator, reservePorts, tunnelHop, tunnelHost as domain, tunnelPeer as forwarded } from '../fixtures/knowledge/kb-server.ts';

const run = promisify(execFile);
const actor = 'test-editor';
const another = 'second-editor';
type Credential = { username: string; token: string };
type EventFrame = { id?: string; event?: string; data?: string; comment?: string };
const entry = resolve('apps/kb-server/src/main.ts');

function cliEnv(config: Config) {
  return { ...process.env, OEP_KB_ROOT: config.root, OEP_KB_GITEA: config.binary, OEP_KB_LAN_PORT: String(config.apiPort),
    OEP_KB_GITEA_PORT: String(config.forgePort), OEP_KB_INTERNAL_PORT: String(config.internalPort),
    OEP_KB_INSECURE_LOOPBACK: config.insecure ? '1' : '0', OEP_KB_LAN_ORIGIN: config.lanOrigin,
  };
}

function cli(config: Config, ...args: string[]) {
  return run(process.execPath, ['--disable-warning=ExperimentalWarning', entry, ...args], {
    env: cliEnv(config), windowsHide: true, timeout: 150_000,
  });
}

async function configUnder(root: string, binary: string, tls = false, quick = false, marketplace?: string) {
  const [api, gitea, internal, tunnel] = await reservePorts(4);
  return loadConfig({ OEP_KB_ROOT: root, OEP_KB_GITEA: binary, OEP_KB_LAN_PORT: String(api),
    ...(marketplace && { OEP_KB_MARKETPLACE_ORIGIN: marketplace }),
    OEP_KB_GITEA_PORT: String(gitea), OEP_KB_INTERNAL_PORT: String(internal),
    OEP_KB_INSECURE_LOOPBACK: tls ? '0' : '1', OEP_KB_TUNNEL_PORT: String(tunnel),
    ...(tls && { OEP_KB_LAN_ORIGIN: 'https://localhost:' + api }),
    ...(quick ? { OEP_KB_QUICK_TUNNEL: '1' } : { OEP_KB_TUNNEL_ORIGIN: 'https://' + domain }),
  });
}

function git(args: string[], cwd: string, credential?: Credential, trace = false, cert?: string) {
  const auth = credential && Buffer.from(credential.username + ':' + credential.token).toString('base64');
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(cwd, 'absent-git-config'),
    GIT_CONFIG_COUNT: auth ? '4' : '3', GIT_CONFIG_KEY_0: 'user.name', GIT_CONFIG_VALUE_0: 'Synthetic Editor',
    GIT_CONFIG_KEY_1: 'user.email', GIT_CONFIG_VALUE_1: 'editor@oep.invalid', GIT_CONFIG_KEY_2: 'credential.helper',
    GIT_CONFIG_VALUE_2: '', GIT_CONFIG_KEY_3: 'http.extraHeader', GIT_CONFIG_VALUE_3: auth ? 'Authorization: Basic ' + auth : '',
    GIT_TERMINAL_PROMPT: '0',
    ...(trace && { GIT_TRACE_CURL: '1', GIT_TRACE_CURL_NO_DATA: '1', GIT_TRACE_REDACT: '1' }),
  };
  const tls = cert ? ['-c', 'http.sslBackend=schannel', '-c', 'http.schannelUseSSLCAInfo=true', '-c', 'http.sslCAInfo=' + cert] : [];
  return run('git', [...tls, ...args], { cwd, env, windowsHide: true, timeout: 120_000 });
}

function metadata(origin: string, route: string, credential?: Credential, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  if (credential) headers.set('authorization', 'Bearer ' + credential.token);
  if (init.body) headers.set('content-type', 'application/json');
  return fetch(origin + route, { ...init, headers });
}

async function subscription(origin: string, kb: string, credential: Credential, cursor?: string, branch = 'main') {
  const abort = new AbortController();
  const route = '/v1/events?kb=' + kb + '&branch=' + encodeURIComponent(branch);
  const response = await metadata(origin, route, credential, { signal: abort.signal,
    headers: cursor ? { 'last-event-id': cursor, accept: 'text/event-stream' } : { accept: 'text/event-stream' } });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /^text\/event-stream/);
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  async function read() {
    const timer = setTimeout(() => abort.abort(), 35_000);
    try {
      while (!buffer.includes('\n\n')) {
        const { value, done } = await reader.read();
        if (done) return undefined;
        buffer += decoder.decode(value, { stream: true });
      }
      const [frame] = buffer.split('\n\n', 1);
      buffer = buffer.slice(frame.length + 2);
      const data: EventFrame = {};
      for (const line of frame.split('\n')) {
        const [field] = line.split(': ', 1);
        const value = line.slice(field.length + 2);
        if (field === 'event' || field === 'id' || field === 'data') data[field] = value;
        else if (line.startsWith(':')) data.comment = line.slice(2);
      }
      return data;
    } finally { clearTimeout(timer); }
  }
  return { read, close: () => abort.abort() };
}

function tunnelProxy(port: number, hostname = domain) {
  return createServer(tunnelHop(port, hostname));
}

function audit(config: Config, query: string) {
  const db = new DatabaseSync(config.stateFile, { readOnly: true });
  try { return db.prepare(query).all(); } finally { db.close(); }
}

async function expectPush(client: Awaited<ReturnType<typeof subscription>>, oid: string, pusher: string, kind = 'push') {
  const deadline = setTimeout(() => client.close(), 45_000);
  try {
    let frame = await client.read();
    while (frame?.comment) frame = await client.read();
    assert.equal(frame?.event, kind);
    assert(frame.id && frame.data);
    const event = JSON.parse(frame.data);
    assert.equal(event.newOid, oid);
    assert.equal(event.pusher, pusher);
    return { cursor: frame.id, ...event };
  } finally { clearTimeout(deadline); }
}

test('Windows KB service against the pinned Gitea release', { timeout: 900_000 }, async t => {
  const binary = resolve(process.env.OEP_KB_TEST_GITEA ?? '.phase0/kb-assets/gitea.exe');
  await downloadGitea(binary);
  const dir = await mkdtemp(join(requireTestDataDir(), 'kb-'));
  const market = await syntheticMarketplace();
  t.after(() => market.close());
  const config = await configUnder(join(dir, 's'), binary, false, false, market.origin);
  let server = await startServer(config);
  t.after(() => server.stop());
  const proxy = tunnelProxy(config.tunnelPort!);
  const proxyPort = await listen(proxy);
  t.after(() => close(proxy));
  const viaProxy = 'http://' + loopback + ':' + proxyPort;
  const editor = await operator(config, '/add', actor);
  assert.equal(editor.status, 201);
  const member = editor.body as Credential;
  const second = await operator(config, '/add', another);
  assert.equal(second.status, 201);
  const secondMember = second.body as Credential;
  const lan = config.lanOrigin;
  const client = join(dir, 'a');
  const otherClient = join(dir, 'b');
  const baseline = await metadata(lan, '/v1/info').then(res => res.json());
  let kb: { id: string; kbId: string; cloneUrl: string };
  let first: string;
  let head: string;
  let displaced: string;
  let cursor: string;
  let firstStream: Awaited<ReturnType<typeof subscription>>;
  let secondStream: Awaited<ReturnType<typeof subscription>>;

  async function forgeApi(route: string, init: RequestInit = {}) {
    return fetch(config.forgeOrigin + '/api/v1/repos/oep-kbs/kb-' + kb.id + route, { ...init,
      headers: { authorization: 'token ' + readSecrets(config).admin, 'content-type': 'application/json' } });
  }

  await t.test('provisions idempotently and isolates operator and forge routes', async () => {
    assert.equal((await metadata(lan, '/v1/kbs')).status, 401);
    assert.equal((await metadata(viaProxy, '/api/v1/user', member)).status, 404);
    assert.equal((await metadata(viaProxy, '/control/member', member)).status, 404);
    assert.equal((await metadata(config.internalOrigin, '/control/member', member)).status, 404);
    assert.equal((await operator(config, '')).body.length, 2);
    const init = { method: 'POST', headers: { 'idempotency-key': 'test-kb' }, body: JSON.stringify({ name: 'Synthetic KB' }) };
    const created = await metadata(lan, '/v1/kbs', member, init);
    assert.equal(created.status, 201);
    kb = await created.json();
    const retry = await metadata(viaProxy, '/v1/kbs', member, init);
    assert.equal(retry.status, 201);
    assert.equal((await retry.json()).cloneUrl, 'https://' + domain + '/git/' + kb.id + '.git');
    const clash = await metadata(lan, '/v1/kbs', member, { ...init, body: JSON.stringify({ name: 'Another title' }) });
    assert.equal(clash.status, 409);
    const list = await metadata(lan, '/v1/kbs', secondMember).then(res => res.json());
    assert.deepEqual(list.kbs.map((item: typeof kb) => item.id), [kb.id]);
    const viaTunnel = await metadata(viaProxy, '/v1/info').then(res => res.json());
    assert.equal(viaTunnel.serviceId, baseline.serviceId);
    assert.equal((await metadata(lan, '/v1/me', member)).status, 200);
  });
  assert(kb!);

  async function commit(cwd: string, name: string, contents: string | Buffer) {
    await writeFile(join(cwd, name), contents);
    await git(['add', name], cwd);
    await git(['commit', '-m', 'Update synthetic content'], cwd);
    return (await git(['rev-parse', 'HEAD'], cwd)).stdout.trim();
  }

  await t.test('clones with plain Git, pushes and pulls through a second clone, and delivers to two streams', async () => {
    await git(['clone', kb.cloneUrl, client], dir, member);
    const manifest = JSON.parse(await readFile(join(client, 'manifest.json'), 'utf8'));
    assert.equal(manifest.kbId, kb.kbId);
    assert.equal(manifest.format, 'oep-kb-source/1');
    first = (await git(['rev-parse', 'HEAD'], client)).stdout.trim();
    await git(['clone', viaProxy + '/git/' + kb.id + '.git', otherClient], dir, secondMember);
    firstStream = await subscription(lan, kb.id, member);
    secondStream = await subscription(viaProxy, kb.id, secondMember);
    t.after(() => { firstStream.close(); secondStream.close(); });
    assert.equal((await firstStream.read())?.event, 'ready');
    assert.equal((await secondStream.read())?.event, 'ready');
    head = await commit(client, 'article.md', 'Synthetic article\n');
    await git(['push'], client, member);
    const events = await Promise.all([expectPush(firstStream, head, actor), expectPush(secondStream, head, actor)]);
    assert.equal(events[0].oldOid, first);
    assert.equal(events[0].cursor, events[1].cursor);
    cursor = events[0].cursor;
    await git(['pull', '--ff-only'], otherClient, secondMember);
    assert.equal(await readFile(join(otherClient, 'article.md'), 'utf8'), 'Synthetic article\n');
    firstStream.close();
  });

  await t.test('creates and switches branch with atomic retries and checks a named-tunnel heartbeat', async () => {
    const route = '/v1/kbs/' + kb.id + '/branches';
    const create = { method: 'POST', body: JSON.stringify({ name: 'pilot/edits', from: head }) };
    const branchStream = await subscription(lan, kb.id, member, undefined, 'pilot/edits');
    t.after(() => branchStream.close());
    assert.equal((await branchStream.read())?.event, 'ready');
    const firstBranch = await metadata(lan, route, member, create);
    assert.equal(firstBranch.status, 201);
    assert.equal((await firstBranch.json()).oid, head);
    assert.equal((await expectPush(branchStream, head, actor)).oldOid, '0'.repeat(40));
    branchStream.close();
    assert.equal((await metadata(lan, route, member, create)).status, 201);
    const clash = await metadata(lan, route, member, { ...create, body: JSON.stringify({ name: 'pilot/edits', from: first }) });
    assert.equal(clash.status, 409);
    const list = await metadata(lan, route, member).then(res => res.json());
    assert.deepEqual(list.branches.map((value: { name: string }) => value.name), ['main', 'pilot/edits']);
    const forgeBranches = await forgeApi('/branches').then(response => response.json());
    assert(forgeBranches.some((branch: { name: string }) => branch.name === 'pilot/edits'));
    assert(audit(config, "SELECT actor FROM git_audit WHERE status = 201").some(value => value.actor === actor));
    await git(['fetch'], otherClient, secondMember);
    await git(['switch', '--track', 'origin/pilot/edits'], otherClient);
    await git(['switch', 'main'], otherClient);
    const started = Date.now();
    assert.equal((await secondStream.read())?.comment, 'heartbeat');
    assert(Date.now() - started <= 30_000);
  });

  await t.test('moves a large pack through the proxy, replays a disconnect, and reports a force push', async () => {
    // High entropy prevents the Git pack from compressing below normal HTTP buffering thresholds.
    const large = displaced = await commit(otherClient, 'synthetic.bin', randomBytes(12 * 1024 * 1024));
    await git(['push'], otherClient, secondMember);
    await expectPush(secondStream, large, another);
    await git(['pull', '--ff-only'], client, member);
    assert.equal((await readFile(join(client, 'synthetic.bin'))).length, 12 * 1024 * 1024);
    await git(['push', '--force', 'origin', head + ':refs/heads/main'], client, member);
    const forced = await expectPush(secondStream, head, actor);
    assert.equal(forced.oldOid, large);
    const resumed = await subscription(viaProxy, kb.id, secondMember, cursor);
    try {
      await expectPush(resumed, large, another);
      const replayed = await expectPush(resumed, head, actor);
      assert.equal(replayed.cursor, forced.cursor);
      cursor = replayed.cursor;
    } finally { resumed.close(); }
    assert(audit(config, "SELECT source FROM git_audit WHERE route = 'tunnel'").some(value => value.source === forwarded));
    assert(audit(config, "SELECT source FROM git_audit WHERE route = 'lan'").every(value => value.source === loopback));
  });

  await t.test('rejects malformed webhooks and treats signed deliveries as wakeups only', async () => {
    const id = randomUUID();
    const body = JSON.stringify({ ref: 'refs/heads/main', before: head, after: displaced,
      pusher: { login: actor }, repository: { full_name: 'oep-kbs/kb-' + kb.id } });
    const hook = config.internalOrigin + '/gitea/push';
    const headers = { 'x-gitea-delivery': id, 'x-gitea-event': 'push', 'x-gitea-signature': 'invalid' };
    assert.equal((await fetch(hook, { method: 'POST', headers, body })).status, 401);
    headers['x-gitea-signature'] = createHmac('sha256', readSecrets(config).hook).update(body).digest('hex');
    for (let attempt = 0; attempt < 2; attempt++) {
      assert.equal((await fetch(hook, { method: 'POST', headers, body })).status, 204);
    }
    assert.equal(audit(config, 'SELECT count(*) AS count FROM push_audit')[0].count, 4);
    // Without a valid cursor or delivery, the current ref remains the authoritative recovery path.
    const expired = await subscription(lan, kb.id, member, 'expired:0');
    try {
      assert.equal((await expired.read())?.event, 'reset');
      const result = await metadata(lan, '/v1/kbs/' + kb.id + '/branches', member).then(res => res.json());
      assert.equal(result.branches.find((entry: { name: string }) => entry.name === 'main').oid, head);
    } finally { expired.close(); }
  });

  await t.test('converges on a dropped webhook, reconciles a missing hook entry and retains a deleted branch', async () => {
    const hooks = await forgeApi('/hooks').then(response => response.json());
    assert.equal(hooks.length, 1);
    assert.equal((await forgeApi('/hooks/' + hooks[0].id, {
      method: 'PATCH', body: JSON.stringify({ active: false }),
    })).status, 200);
    const stream = await subscription(viaProxy, kb.id, secondMember, undefined, 'pilot/recovery');
    t.after(() => stream.close());
    assert.equal((await stream.read())?.event, 'ready');
    const bare = join(config.repoDir, 'oep-kbs', 'kb-' + kb.id + '.git');
    const wrapper = join(bare, 'oep-hooks', 'post-receive');
    const original = await readFile(wrapper, 'utf8');
    await git(['switch', '-c', 'pilot/recovery'], client);
    const durable = await commit(client, 'durable.md', 'Synthetic durable event\n');
    // Let the ref sweep run before post-receive commits the attributed event.
    await writeFile(wrapper, original.replace('#!/bin/sh\n', '#!/bin/sh\nsleep 12\n'));
    try {
      const pushed = await git(['push', '--quiet', 'origin', 'HEAD:refs/heads/pilot/recovery'], client, member);
      assert.doesNotMatch(pushed.stdout + pushed.stderr, /127\.0\.0\.1|oep-kbs\/|Create a new pull request/i);
    }
    finally { await writeFile(wrapper, original); }
    await expectPush(stream, durable, actor);
    await git(['fetch'], otherClient, secondMember);
    assert.equal((await git(['rev-parse', 'origin/pilot/recovery'], otherClient)).stdout.trim(), durable);

    await writeFile(wrapper, '#!/bin/sh\nexec sh hooks/post-receive "$@"\n');
    let reconciled: string;
    try {
      reconciled = await commit(client, 'reconcile.md', 'Synthetic reconciliation\n');
      await git(['push', 'origin', 'HEAD:refs/heads/pilot/recovery'], client, member);
      assert.equal((await expectPush(stream, reconciled, 'reconcile', 'reconcile')).oldOid, durable);
      await git(['fetch'], otherClient, secondMember);
      assert.equal((await git(['rev-parse', 'origin/pilot/recovery'], otherClient)).stdout.trim(), reconciled);
    } finally { await writeFile(wrapper, original); }
    await git(['push', 'origin', '--delete', 'pilot/recovery'], client, member);
    assert.equal((await expectPush(stream, '0'.repeat(40), actor)).oldOid, reconciled);
    stream.close();
    const history = JSON.parse((await cli(config, 'refs', 'history', kb.id)).stdout);
    assert(history.some((event: { oldOid: string; newOid: string }) => event.oldOid === reconciled && /^0+$/.test(event.newOid)));
    assert.equal((await git(['config', 'core.logAllRefUpdates'], bare)).stdout.trim(), 'always');
    assert.equal((await git(['rev-parse', 'refs/oep-history/' + reconciled], bare)).stdout.trim(), reconciled);
    await assert.rejects(git(['rev-parse', '--verify', 'refs/oep-history/' + durable], bare));
    assert.doesNotMatch((await git(['ls-remote', 'origin'], client, member)).stdout, /refs\/oep-history\//);
    await git(['switch', 'main'], client);
  });

  await t.test('deletes expired facade credentials from Gitea', async () => {
    const expired = await operator(config, '/add', 'expired-editor');
    assert.equal(expired.status, 201);
    // Observe the Gitea token itself in its database, independent of team permissions.
    const state = new DatabaseSync(config.stateFile);
    const gitea = new DatabaseSync(join(config.forgeDir, 'gitea.sqlite'), { readOnly: true });
    try {
      const tokenName = state.prepare('SELECT tokenName FROM members WHERE username = ?').get('expired-editor')!.tokenName;
      const token = gitea.prepare('SELECT id FROM access_token WHERE name = ?');
      assert(token.get(tokenName));
      state.prepare('UPDATE members SET expires = 0 WHERE username = ?').run('expired-editor');
      assert.equal((await metadata(lan, '/v1/me', expired.body)).status, 401);
      const deadline = Date.now() + 30_000;
      while (token.get(tokenName)) {
        assert(Date.now() < deadline, 'Gitea did not remove the expired access token.');
        await delay(250);
      }
    } finally { state.close(); gitea.close(); }
  });

  await t.test('signs Marketplace members in with single-use identity tickets for its own origin and audits each sign-in', async () => {
    const tunnelAudience = config.tunnelOrigin!;
    const signIn = (ticket?: unknown, origin = lan, audience?: string) => fetch(origin + marketplaceAuthPath, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...(ticket !== undefined && { ticket }), ...(audience && { audience }) }) });
    const refused = async (response: Response, status: number, ticket?: string) => {
      assert.equal(response.status, status);
      const text = await response.text();
      if (ticket) assert(!text.includes(ticket), 'a refusal never echoes the ticket');
      return JSON.parse(text).error as string;
    };
    const grantOf = async (response: Response) => {
      assert.equal(response.status, 200);
      const grant = marketplaceGrant(await response.json());
      assert(grant, 'the reply is a valid grant');
      return grant;
    };
    const person = 'Synthetic.Member_1';
    const firstTicket = market.ticket(person, lan);
    const grant = await grantOf(await signIn(firstTicket));
    assert.equal(grant.actor, person);
    assert.equal(grant.username, marketplaceMemberName(person));
    assert.match(grant.username, /^mp-synthetic-member-1-[a-f0-9]{8}$/);
    const lifetime = Date.parse(grant.expiresAt) - Date.now();
    assert(lifetime > 1.95 * 3_600_000 && lifetime <= 2 * 3_600_000, 'a Marketplace token lasts 2 hours');
    const credential = { username: grant.username, token: grant.token };
    assert.equal((await (await metadata(lan, '/v1/me', credential)).json()).username, grant.username);
    // The same token works for Git through both routes.
    const refs = await git(['ls-remote', viaProxy + '/git/' + kb.id + '.git', 'main'], dir, credential);
    assert.match(refs.stdout, /refs\/heads\/main/);
    // A second device signs in through the tunnel with a ticket for the tunnel origin; the first device keeps working.
    const second = await grantOf(await signIn(market.ticket(person, tunnelAudience), viaProxy, tunnelAudience.toUpperCase()));
    assert.equal(second.username, grant.username);
    assert.notEqual(second.token, grant.token);
    assert.equal((await metadata(lan, '/v1/me', credential)).status, 200);
    assert.equal((await metadata(viaProxy, '/v1/me', second)).status, 200);
    const listed = (await operator(config, '')).body as { username: string; marketplaceActor: string | null; marketplaceTokens: number }[];
    assert.deepEqual(listed.filter(row => row.marketplaceActor).map(row => [row.username, row.marketplaceActor, row.marketplaceTokens]),
      [[grant.username, person, 2]]);

    // Names stay stable, distinct and within the member rule, and a taken name moves to the wider form.
    assert.notEqual(marketplaceMemberName('synthetic.member-1'), grant.username);
    assert.match(marketplaceMemberName('___'), /^mp-[a-f0-9]{8}$/);
    assert.match(marketplaceMemberName('A'.repeat(128)), /^[a-z][a-z0-9-]{1,38}$/);
    const crowded = 'Crowded_Actor';
    assert.equal((await operator(config, '/add', marketplaceMemberName(crowded))).status, 201);
    const moved = await grantOf(await signIn(market.ticket(crowded, lan)));
    assert.equal(moved.username, marketplaceMemberName(crowded, true));

    // A ticket works once, for this server's own origin, and only while it is valid.
    const redeemed = market.redeemed.length;
    assert.match(await refused(await signIn(), 401), /ticket is not valid/);
    assert.match(await refused(await signIn('not a ticket'), 401), /ticket is not valid/);
    assert.match(await refused(await signIn('identity-' + 'f'.repeat(16) + ':short'), 401), /ticket is not valid/);
    assert.equal(market.redeemed.length, redeemed, 'a malformed ticket is not sent to the Marketplace');
    // A wrong secret is refused and leaves the real ticket usable, as in the Marketplace.
    const genuine = market.ticket(person, lan);
    assert.match(genuine, /^identity-[0-9a-f]{16}:[A-Za-z0-9_-]{43}$/);
    const tampered = genuine.slice(0, -4) + (genuine.endsWith('AAAA') ? 'BBBB' : 'AAAA');
    await refused(await signIn(tampered), 401, tampered);
    assert.equal(marketplaceGrant(await (await signIn(genuine)).json())?.actor, person);
    await refused(await signIn(firstTicket), 401, firstTicket);
    market.ticketLifetime(0);
    const expired = market.ticket(person, lan);
    market.ticketLifetime(60);
    await refused(await signIn(expired), 401, expired);
    // A fake KB at another origin got a ticket for its own origin. This server redeems it for its own origin, so the
    // Marketplace refuses it, whatever audience the client claims.
    const fake = 'https://kb-lookalike.example.test:3180';
    for (const claimed of [undefined, lan]) {
      const stolen = market.ticket(person, fake);
      await refused(await signIn(stolen, lan, claimed), 401, stolen);
    }
    // A ticket for the tunnel origin is refused on the LAN listener, and the reverse.
    const crossed = market.ticket(person, tunnelAudience);
    await refused(await signIn(crossed), 401, crossed);
    const crossedBack = market.ticket(person, lan);
    await refused(await signIn(crossedBack, viaProxy), 401, crossedBack);
    // A client that connected with another address learns that before anything is redeemed.
    const before = market.redeemed.length;
    const mistyped = market.ticket(person, fake);
    assert.match(await refused(await signIn(mistyped, lan, fake), 421, mistyped), /configured address/);
    assert.equal(market.redeemed.length, before);
    assert(market.redeemed.every(row => row.audience === lan || row.audience === tunnelAudience),
      'the server redeems only for its own configured origins');
    assert.equal(market.meCalls, 0, 'the KB server never sees or checks a Marketplace session');

    // A disabled account: its sessions stay valid in the Marketplace, but it gets no ticket and a ticket is not redeemed.
    const leaving = 'Leaving_Member';
    const leavingSession = market.session(leaving);
    const issue = (session: string) => fetch(market.origin + '/v1/member/tickets/identity', { method: 'POST',
      headers: { authorization: 'Bearer ' + session, 'content-type': 'application/json' }, body: JSON.stringify({ audience: lan }) });
    const issued = (await (await issue(leavingSession)).json()) as { ticket: string };
    await grantOf(await signIn(issued.ticket));
    const pending = market.ticket(leaving, lan);
    market.disable(leaving);
    assert.equal((await issue(leavingSession)).status, 403);
    assert.match(await refused(await signIn(pending), 403, pending), /disabled or unknown/);
    market.enable(leaving);
    // An unreachable or failing Marketplace is a temporary refusal.
    for (const mode of ['error', 'drop'] as const) {
      const ticket = market.ticket(person, lan);
      market.fail(mode);
      try { assert.match(await refused(await signIn(ticket), 502, ticket), /could not check the sign-in/); }
      finally { market.fail(undefined); }
    }

    // An expired KB token is refused at once and leaves Gitea after a grace period; the next sign-in renews access.
    const state = new DatabaseSync(config.stateFile);
    const gitea = new DatabaseSync(join(config.forgeDir, 'gitea.sqlite'), { readOnly: true });
    try {
      const row = state.prepare('SELECT id, tokenName FROM marketplace_tokens ORDER BY id LIMIT 1').get()!;
      state.prepare('UPDATE marketplace_tokens SET expires = ? WHERE id = ?').run(Date.now() - 1000, row.id);
      assert.equal((await metadata(lan, '/v1/me', credential)).status, 401);
      assert.equal((await metadata(lan, '/v1/me', second)).status, 200, 'other devices keep their own tokens');
      const token = gitea.prepare('SELECT id FROM access_token WHERE name = ?');
      assert(token.get(row.tokenName), 'Gitea keeps a just-expired token for transfers already under way');
      state.prepare('UPDATE marketplace_tokens SET expires = 0 WHERE id = ?').run(row.id);
      const deadline = Date.now() + 30_000;
      while (token.get(row.tokenName)) {
        assert(Date.now() < deadline, 'Gitea did not remove the expired Marketplace token.');
        await delay(250);
      }
      assert.equal(state.prepare('SELECT count(*) AS count FROM marketplace_tokens WHERE id = ?').get(row.id)!.count, 0);
    } finally { state.close(); gitea.close(); }
    const renewed = await grantOf(await signIn(market.ticket(person, lan)));
    assert.equal((await metadata(lan, '/v1/me', renewed)).status, 200);

    // Revocation ends every Marketplace token at once; the next Marketplace sign-in enables the member again.
    assert.equal((await operator(config, '/revoke', grant.username)).status, 200);
    for (const old of [second, renewed]) assert.equal((await metadata(lan, '/v1/me', old)).status, 401);
    const returning = await grantOf(await signIn(market.ticket(person, lan)));
    assert.equal(returning.username, grant.username);
    assert.equal((await metadata(lan, '/v1/me', returning)).status, 200);
    for (const old of [second, renewed]) assert.equal((await metadata(lan, '/v1/me', old)).status, 401);

    // Each sign-in is audited with the Marketplace actor and never a token or ticket.
    const history = audit(config, "SELECT actor, member, action FROM member_audit WHERE action = 'marketplace-sign-in' ORDER BY seq");
    assert(history.length >= 6);
    assert(history.every(row => row.actor === 'marketplace:' + person ? row.member === grant.username : true));
    assert(history.some(row => row.actor === 'marketplace:' + crowded && row.member === moved.username));
    const auditText = JSON.stringify(audit(config, 'SELECT * FROM member_audit'));
    for (const value of [grant.token, second.token, renewed.token, returning.token, firstTicket]) assert(!auditText.includes(value));
  });

  await t.test('a Git transfer that starts before its Marketplace token expires finishes; a stream ends at expiry', { timeout: 180_000 }, async () => {
    const person = 'Long.Job_Member';
    let response: Response;
    // The previous test used this address's sign-in quota (20 a minute); wait it out like a client would.
    for (;;) {
      response = await fetch(lan + marketplaceAuthPath, { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ticket: market.ticket(person, lan) }) });
      if (response.status !== 429) break;
      await response.arrayBuffer();
      await delay(Number(response.headers.get('retry-after') ?? 5) * 1000);
    }
    assert.equal(response.status, 200);
    const grant = marketplaceGrant(await response.json())!;
    const credential = { username: grant.username, token: grant.token };
    const stream = await subscription(lan, kb.id, credential);
    const transfer = new Promise<number>((resolve, reject) => {
      const request = httpRequest(lan + '/git/' + kb.id + '.git/git-upload-pack', { method: 'POST', headers: {
        authorization: 'Basic ' + Buffer.from(credential.username + ':' + credential.token).toString('base64'),
        'content-type': 'application/x-git-upload-pack-request', accept: 'application/x-git-upload-pack-result' } }, reply => {
        reply.resume();
        reply.once('end', () => resolve(reply.statusCode ?? 0));
        reply.once('error', reject);
      });
      request.once('error', reject);
      request.write('0000');
      // The client is still sending while the token expires and the server's expiry check runs.
      setTimeout(() => request.end(), 25_000);
    });
    await delay(500);
    const state = new DatabaseSync(config.stateFile);
    try {
      // Expires now, after the transfer started.
      state.prepare('UPDATE marketplace_tokens SET expires = ? WHERE username = ?').run(Date.now() - 1, grant.username);
    } finally { state.close(); }
    assert.equal(await transfer, 200, 'the transfer under way finishes with its token');
    const ended = await Promise.race([(async () => { while (await stream.read() !== undefined) { /* drain heartbeats */ } return true; })()
      .catch(() => false), delay(30_000).then(() => false)]);
    stream.close();
    assert(ended, 'an event stream ends when its token expires, so a disabled account loses access');
    assert.equal((await metadata(lan, '/v1/me', credential)).status, 401);
  });

  await t.test('pins a self-signed Marketplace certificate by fingerprint before redeeming a ticket', async () => {
    const tls = await certificate(loadConfig({ OEP_KB_ROOT: join(dir, 'marketplace-tls'), OEP_KB_GITEA: binary }));
    const pinned = await syntheticMarketplace(tls);
    const audience = 'https://kb.example.test:3180';
    try {
      const fingerprint = new X509Certificate(tls.cert).fingerprint256;
      const settings = (marketplaceFingerprint: string | undefined) => ({ marketplaceOrigin: pinned.origin, marketplaceFingerprint });
      assert.equal(await redeemMarketplaceTicket(settings(fingerprint), pinned.ticket('Pinned_Member', audience), audience), 'Pinned_Member');
      const wrong = fingerprint.replace(/^../, fingerprint.startsWith('00') ? '01' : '00');
      const before = pinned.redeemed.length;
      await assert.rejects(redeemMarketplaceTicket(settings(wrong), pinned.ticket('Pinned_Member', audience), audience),
        { status: 502, message: /does not match OEP_KB_MARKETPLACE_FINGERPRINT/ });
      // Without a pin a self-signed or internally issued Marketplace certificate is not trusted, and nothing is sent.
      await assert.rejects(redeemMarketplaceTicket(settings(undefined), pinned.ticket('Pinned_Member', audience), audience), { status: 502 });
      assert.equal(pinned.redeemed.length, before);
      await assert.rejects(redeemMarketplaceTicket({ marketplaceOrigin: undefined, marketplaceFingerprint: undefined }, 'x'.repeat(32), audience),
        { status: 501 });
    } finally { await pinned.close(); }
    assert.throws(() => loadConfig({ OEP_KB_ROOT: dir, OEP_KB_MARKETPLACE_ORIGIN: 'http://192.0.2.10:8443' }), /HTTPS origin/);
    assert.throws(() => loadConfig({ OEP_KB_ROOT: dir, OEP_KB_MARKETPLACE_ORIGIN: 'https://market.example.test/v1' }), /HTTPS origin/);
    assert.throws(() => loadConfig({ OEP_KB_ROOT: dir, OEP_KB_MARKETPLACE_ORIGIN: 'https://market.example.test',
      OEP_KB_MARKETPLACE_FINGERPRINT: 'AB:CD' }), /SHA-256 fingerprint/);
    assert.equal(loadConfig({ OEP_KB_ROOT: dir, OEP_KB_MARKETPLACE_ORIGIN: 'https://market.example.test:8443' }).marketplaceOrigin,
      'https://market.example.test:8443');
    // A LAN or tunnel origin that cannot be a ticket audience is refused at startup, not with a misleading 501 later.
    assert.throws(() => loadConfig({ OEP_KB_ROOT: dir, OEP_KB_MARKETPLACE_ORIGIN: 'https://market.example.test',
      OEP_KB_LAN_ORIGIN: 'https://kb_x.example.test:3180' }), /OEP_KB_LAN_ORIGIN cannot be used for Marketplace sign-in/);
    assert.equal(loadConfig({ OEP_KB_ROOT: dir, OEP_KB_LAN_ORIGIN: 'https://kb_x.example.test:3180' }).lanOrigin,
      'https://kb_x.example.test:3180', 'without Marketplace sign-in the origin is not checked as an audience');
  });

  await t.test('times a 100 MiB update and rejects a 100 MiB incompressible pack at the simulated tunnel', async () => {
    const cwd = join(dir, 'large');
    await git(['clone', viaProxy + '/git/' + kb.id + '.git', cwd], dir, member);
    await git(['switch', '-c', 'benchmark/large'], cwd);
    const mib = 1024 * 1024;
    await writeFile(join(cwd, 'large-a.bin'), randomBytes(43 * mib));
    await writeFile(join(cwd, 'large-b.bin'), randomBytes(43 * mib));
    await writeFile(join(cwd, 'compressible.bin'), Buffer.alloc(14 * mib));
    await git(['add', '.'], cwd);
    await git(['commit', '-m', 'Measure 100 MiB of synthetic data'], cwd);
    let started = performance.now();
    await git(['push', 'origin', 'HEAD:refs/heads/benchmark/large'], cwd, member);
    t.diagnostic(`100 MiB synthetic update (86 MiB high entropy) through loopback tunnel hop: ${((performance.now() - started) / 1000).toFixed(1)} s`);
    const head = (await git(['rev-parse', 'HEAD'], cwd)).stdout.trim();
    await writeFile(join(cwd, 'large-a.bin'), randomBytes(50 * mib));
    await writeFile(join(cwd, 'large-b.bin'), randomBytes(50 * mib));
    await git(['add', '.'], cwd);
    await git(['commit', '-m', 'Measure an oversized synthetic pack'], cwd);
    started = performance.now();
    await assert.rejects(git(['-c', 'http.postBuffer=120000000', 'push', 'origin', 'HEAD:refs/heads/benchmark/large'], cwd, member), /413/);
    t.diagnostic(`100 MiB incompressible pack rejected at the simulated tunnel: ${((performance.now() - started) / 1000).toFixed(1)} s`);
    assert.equal((await git(['ls-remote', 'origin', 'refs/heads/benchmark/large'], cwd, member)).stdout.split(/\s/)[0], head);
  });

  await t.test('rejects secrets in the tip and in a removed intermediate blob without echoing them', async () => {
    await git(['reset', '--hard', head], client);
    const secret = 'gh' + 'p_' + 'x'.repeat(36);
    await commit(client, 'blocked.txt', secret);
    const check = (error: unknown) => {
      const failed = error as { stderr: string };
      assert.match(failed.stderr, /credential pattern was detected/);
      assert(!failed.stderr.includes(secret));
      return true;
    };
    await assert.rejects(git(['push'], client, member), check);
    await git(['rm', 'blocked.txt'], client);
    await git(['commit', '-m', 'Remove synthetic test data'], client);
    await assert.rejects(git(['push'], client, member), check);
    assert.equal((await git(['ls-remote', 'origin', 'refs/heads/main'], client, member)).stdout.split(/\s/)[0], head);
  });

  await t.test('rejects oversized Git requests and enforces a shared metadata quota across ingress', async () => {
    const url = '/git/' + kb.id + '.git/git-receive-pack';
    const basic = Buffer.from(member.username + ':' + member.token).toString('base64');
    const oversized = await new Promise<{ status?: number; text: string }>((finish, reject) => {
      const request = httpRequest(viaProxy + url, { method: 'POST', headers: {
        authorization: 'Basic ' + basic, 'content-type': 'application/x-git-receive-pack-request',
        'content-length': gitBodyLimit + 1,
      } }, response => {
        const chunks: Buffer[] = [];
        response.on('data', chunk => chunks.push(chunk));
        response.on('end', () => finish({ status: response.statusCode, text: Buffer.concat(chunks).toString() }));
      });
      request.on('error', reject);
      request.setTimeout(4_000, () => request.destroy(new Error('oversize response timed out')));
      request.end();
    });
    assert.equal(oversized.status, 413);
    assert.match(oversized.text, /95000000-byte limit/);
    const limited = await operator(config, '/add', 'limit-editor');
    assert.equal(limited.status, 201);
    for (let index = 0; index < 60; index++) {
      const response = await metadata(index % 2 ? viaProxy : lan, '/v1/me', limited.body);
      assert.equal(response.status, 200);
      await response.body?.cancel();
    }
    const response = await metadata(viaProxy, '/v1/me', limited.body);
    assert.equal(response.status, 429);
    assert(Number(response.headers.get('retry-after')) > 0);
  });

  await t.test('revocation closes streams and blocks the same Git token via LAN and proxy', async () => {
    assert.equal((await operator(config, '/revoke', another)).status, 200);
    let frame = await secondStream.read();
    while (frame?.comment) frame = await secondStream.read();
    assert.equal(frame, undefined);
    assert.equal((await metadata(viaProxy, '/v1/kbs', secondMember)).status, 401);
    const route = '/git/' + kb.id + '.git';
    const basic = Buffer.from(secondMember.username + ':' + secondMember.token).toString('base64');
    for (const origin of [lan, viaProxy]) {
      const response = await fetch(origin + route + '/info/refs?service=git-receive-pack',
        { headers: { authorization: 'Basic ' + basic } });
      assert.equal(response.status, 401);
      await response.body?.cancel();
    }
    const denied = /Authentication failed|401|terminal prompts disabled/;
    await assert.rejects(git(['push', lan + route], client, secondMember), denied);
    await assert.rejects(git(['push'], otherClient, secondMember), denied);
  });

  await t.test('restarts Gitea after a crash with members, refs, hooks and replay intact', async () => {
    const pid = server.giteaPid;
    assert(pid);
    process.kill(pid, 'SIGKILL');
    const deadline = Date.now() + 60_000;
    while ((!server.giteaPid || server.giteaPid === pid) && Date.now() < deadline) await delay(100);
    assert(server.giteaPid && server.giteaPid !== pid);
    while (Date.now() < deadline) {
      const remote = await git(['ls-remote', 'origin', 'refs/heads/main'], client, member).catch(() => null);
      if (remote) { assert.equal(remote.stdout.split(/\s/)[0], head); return; }
      await delay(300);
    }
    assert.fail('Gitea did not become available after a crash.');
  });

  await t.test('backs up and restores repos, registry, identities and replay epoch, and generates trusted LAN TLS', async () => {
    const destination = join(dir, 'backup');
    const before = audit(config, 'SELECT count(*) AS count FROM push_audit')[0].count;
    assert.throws(() => backup(config, destination), /locked/);
    await assert.rejects(cli(config, 'member', 'connect-code', 'plain-http'), /Usage: kb-server/);
    await server.stop();
    backup(config, destination);
    const restored = await configUnder(join(dir, 'r'), binary, true, true);
    assert.match((await cli(restored, 'restore', destination)).stdout, /All members are inactive/);
    await cli(restored, 'cert', 'renew');
    const oldPath = certificateStatus(restored).certificatePath!;
    const oldCert = new X509Certificate(await readFile(oldPath));
    const oldKey = await readFile(join(dirname(oldPath), 'private.key'));
    await cli(restored, 'cert', 'renew');
    const publicCert = certificateStatus(restored).certificatePath!;
    assert.notEqual(publicCert, oldPath);
    const leaf = new X509Certificate(await readFile(publicCert));
    assert.notEqual(leaf.fingerprint256, oldCert.fingerprint256);
    assert.equal(leaf.ca, false);
    assert.equal(leaf.checkHost('localhost'), 'localhost');
    assert.equal(leaf.checkIP(loopback), loopback);
    assert.deepEqual(leaf.keyUsage, ['1.3.6.1.5.5.7.3.1']);
    const expiresAt = leaf.validToDate.getTime();
    assert.match(certificateStatus(restored, expiresAt - 30 * 86_400_000).warning ?? '', /expires in 30 days/);
    assert.equal(certificateStatus(restored, expiresAt - 31 * 86_400_000).warning, undefined);
    const privateKey = join(dirname(publicCert), 'private.key');
    const currentKey = await readFile(privateKey);
    await writeFile(privateKey, oldKey);
    try {
      await assert.rejects(startServer(restored), /certificate and private key do not match.*kb-server cert renew/);
    } finally { await writeFile(privateKey, currentKey); }
    server = await startServer(restored);
    const nodeTls = await run(process.execPath, ['--input-type=module', '-e',
      'console.log((await fetch(process.argv[1])).status)', restored.lanOrigin + '/v1/info'], {
      env: { ...process.env, NODE_EXTRA_CA_CERTS: publicCert }, windowsHide: true, timeout: 10_000,
    });
    assert.equal(nodeTls.stdout.trim(), '200');
    const tlsGet = (route: string, credential?: Credential) => new Promise<{ status?: number; body: string }>((finish, reject) => {
      void readFile(publicCert).then(ca => {
        const request = getHttps(restored.lanOrigin + route, { ca, headers: credential ? { authorization: 'Bearer ' + credential.token } : {} },
          response => {
            const chunks: Buffer[] = [];
            response.on('data', chunk => chunks.push(chunk));
            response.on('end', () => finish({ status: response.statusCode, body: Buffer.concat(chunks).toString() }));
          });
        request.on('error', reject);
      }, reject);
    });
    assert.equal(JSON.parse((await tlsGet('/v1/info')).body).serviceId, baseline.serviceId);
    assert.equal((await tlsGet('/v1/kbs', member)).status, 401);
    assert.equal((await tlsGet('/v1/kbs', secondMember)).status, 401);
    assert(audit(restored, 'SELECT active, tokenName FROM members').every(value => value.active === 0 && value.tokenName === null));
    const returning = JSON.parse((await cli(restored, 'member', 'enable', actor)).stdout) as Credential;
    assert.notEqual(returning.token, member.token);
    assert.equal(JSON.parse((await tlsGet('/v1/kbs/' + kb.id, returning)).body).kbId, kb.kbId);
    // Without OEP_KB_MARKETPLACE_ORIGIN the server says Marketplace sign-in is not configured.
    const unconfigured = await new Promise<{ status?: number; body: string }>((finish, reject) => {
      void readFile(publicCert).then(ca => {
        const request = httpsRequest(restored.lanOrigin + marketplaceAuthPath, { method: 'POST', ca,
          headers: { 'content-type': 'application/json' } }, response => {
          const chunks: Buffer[] = [];
          response.on('data', chunk => chunks.push(chunk));
          response.on('end', () => finish({ status: response.statusCode, body: Buffer.concat(chunks).toString() }));
        });
        request.on('error', reject);
        request.end(JSON.stringify({ ticket: 'synthetic-ticket-' + 'y'.repeat(24) }));
      }, reject);
    });
    assert.equal(unconfigured.status, 501);
    assert.match(unconfigured.body, /not configured/);
    // Member operations are audited with the Windows account, member, action and time, and never a token.
    const account = process.env.USERDOMAIN ? process.env.USERDOMAIN + '\\' + userInfo().username : userInfo().username;
    const history = JSON.parse((await cli(restored, 'member', 'history')).stdout) as { actor: string; member: string; action: string; time: string }[];
    assert.deepEqual(history.slice(0, 1).map(({ actor: who, member: name, action }) => [who, name, action]), [[account, actor, 'enable']]);
    assert(history.some(row => row.actor === 'unknown' && row.action === 'add' && row.member === actor), 'fixture calls without an actor are kept');
    assert(history.some(row => row.action === 'revoke' && row.member === another));
    assert(history.some(row => row.action === 'marketplace-sign-in' && row.actor.startsWith('marketplace:')));
    assert(history.every(row => !Number.isNaN(Date.parse(row.time))));
    const auditText = JSON.stringify(audit(restored, 'SELECT * FROM member_audit'));
    for (const secret of [member.token, secondMember.token, returning.token]) assert(!auditText.includes(secret));
    // An audit write that fails never takes away a token the operator was just given.
    const writable = new DatabaseSync(restored.stateFile);
    try {
      writable.exec("CREATE TRIGGER synthetic_audit_failure BEFORE INSERT ON member_audit BEGIN SELECT RAISE(ABORT, 'synthetic'); END;");
      const unaudited = JSON.parse((await cli(restored, 'member', 'add', 'audit-editor')).stdout) as Credential;
      assert.equal(JSON.parse((await tlsGet('/v1/me', unaudited)).body).username, 'audit-editor');
    } finally {
      writable.exec('DROP TRIGGER IF EXISTS synthetic_audit_failure');
      writable.close();
    }
    const quickProxy = tunnelProxy(restored.tunnelPort!, 'sample.trycloudflare.com');
    const endpoint = 'http://' + loopback + ':' + await listen(quickProxy);
    t.after(() => close(quickProxy));
    const quick = await metadata(endpoint, '/v1/info');
    assert.equal(quick.status, 200);
    assert.equal((await quick.json()).features.events, false);
    const events = await metadata(endpoint, '/v1/events?kb=' + kb.id + '&branch=main', returning);
    assert.equal(events.status, 501);
    const port = new URL(restored.lanOrigin).port;
    const ca = await readFile(publicCert);
    const response = await new Promise<number | undefined>((finish, reject) => {
      const request = httpsRequest({ host: loopback, port, path: '/v1/events?kb=' + kb.id + '&branch=main',
        ca, headers: { authorization: 'Bearer ' + returning.token, 'last-event-id': cursor } },
      incoming => { incoming.once('data', chunk => { assert.match(String(chunk), /event: reset/); finish(incoming.statusCode); incoming.destroy(); }); });
      request.on('error', reject);
      request.end();
    });
    assert.equal(response, 200);
    assert.equal(audit(restored, 'SELECT count(*) AS count FROM push_audit')[0].count, before);
    const repositories = await tlsGet('/v1/kbs/' + kb.id + '/branches', returning);
    assert.equal(JSON.parse(repositories.body).branches.find((branch: { name: string }) => branch.name === 'main').oid, head);
    const recoveredClient = join(dir, 'c');
    await git(['clone', endpoint + '/git/' + kb.id + '.git', recoveredClient], dir, returning);
    assert.equal((await git(['rev-parse', 'HEAD'], recoveredClient)).stdout.trim(), head);
    const restoredHead = await commit(recoveredClient, 'recovered.md', 'Synthetic restore check\n');
    await git(['push'], recoveredClient, returning);
    const webhookDeadline = Date.now() + 20_000;
    while (!audit(restored, 'SELECT newOid FROM push_audit').some(event => event.newOid === restoredHead)) {
      assert(Date.now() < webhookDeadline, 'The restored webhook did not record the push.');
      await delay(100);
    }
    const yaml = namedTunnel(config, randomUUID(), join(dir, 'tunnel.json'));
    assert.match(yaml, /hostname: kb\.example\.com/);
    assert.match(yaml, /http_status:404/);
  });
});

test('Git v0 and v2 clone and fetch many branches over LAN and the tunnel hop', { timeout: 360_000 }, async t => {
  const binary = resolve(process.env.OEP_KB_TEST_GITEA ?? '.phase0/kb-assets/gitea.exe');
  await downloadGitea(binary);
  const dir = await mkdtemp(join(requireTestDataDir(), 'kb-fetch-'));
  const config = await configUnder(join(dir, 's'), binary, true);
  const server = await startServer(config);
  const publicCert = certificateStatus(config).certificatePath!;
  t.after(() => server.stop());
  const proxy = tunnelProxy(config.tunnelPort!);
  const tunnel = 'http://' + loopback + ':' + await listen(proxy);
  t.after(() => close(proxy));
  const { body: credential } = await operator(config, '/add', actor);
  const kb = await metadata(tunnel, '/v1/kbs', credential, {
    method: 'POST', body: JSON.stringify({ name: 'Synthetic branch history' }),
  }).then(response => response.json());
  const publisher = join(dir, 'p');
  await git(['clone', config.lanOrigin + '/git/' + kb.id + '.git', publisher], dir, credential, false, publicCert);
  const tree = (await git(['rev-parse', 'HEAD^{tree}'], publisher)).stdout.trim();
  const base = (await git(['rev-parse', 'HEAD'], publisher)).stdout.trim();

  async function advanceBranches(parents: string[], message: string) {
    const tips: string[] = [];
    for (let start = 0; start < parents.length; start += 8) {
      const next = await Promise.all(parents.slice(start, start + 8).map(async (parent, index) =>
        (await git(['commit-tree', tree, '-p', parent, '-m', message + (start + index)], publisher)).stdout.trim()));
      tips.push(...next);
    }
    const updates = run('git', ['update-ref', '--stdin'], { cwd: publisher, windowsHide: true, timeout: 10_000 });
    updates.child.stdin!.end(tips.map((tip, index) => `update refs/heads/synthetic-branch-${index} ${tip}\n`).join(''));
    await updates;
    return tips;
  }

  const original = await advanceBranches(Array<string>(48).fill(base), 'Synthetic history ');
  await git(['push', '--all'], publisher, credential, false, publicCert);
  const readers: { cwd: string; version: number; cert?: string }[] = [];
  let compressedClones = 0;
  for (const [ingress, origin] of [config.lanOrigin, tunnel].entries()) {
    for (const version of [0, 2]) {
      const cwd = join(dir, `r${ingress}${version}`);
      const cert = ingress === 0 ? publicCert : undefined;
      const result = await git(['-c', 'protocol.version=' + version, 'clone', origin + '/git/' + kb.id + '.git', cwd], dir, credential, true, cert);
      compressedClones += Number(/=> Send header: Content-Encoding: gzip/i.test(result.stderr));
      readers.push({ cwd, version, cert });
      assert.match((await git(['rev-parse', 'origin/synthetic-branch-47^'], cwd)).stdout, new RegExp(base));
    }
  }
  assert.equal(compressedClones, readers.length);
  const advanced = await advanceBranches(original, 'Advance synthetic history ');
  await git(['push', '--all'], publisher, credential, false, publicCert);
  for (const { cwd, version, cert } of readers) {
    const result = await git(['-c', 'protocol.version=' + version, 'fetch'], cwd, credential, true, cert);
    assert(/=> Send header: Content-Encoding: gzip/i.test(result.stderr), `Expected a compressed v${version} fetch request.`);
    assert.equal((await git(['rev-parse', 'origin/synthetic-branch-47'], cwd)).stdout.trim(), advanced[47]);
  }
});

test('enforces install trust and recovers the bundled server after Node is killed', { timeout: 300_000 }, async t => {
  const binary = resolve(process.env.OEP_KB_TEST_GITEA ?? '.phase0/kb-assets/gitea.exe');
  await downloadGitea(binary);
  const dir = await mkdtemp(join(requireTestDataDir(), 'kb-crash-'));
  const install = join(dir, 'install');
  const root = join(dir, 's');
  const config = await configUnder(root, binary);
  await mkdir(install);
  await mkdir(root);
  const icacls = join(process.env.SystemRoot!, 'System32', 'icacls.exe');
  await run(icacls, [root, '/grant', '*S-1-5-32-545:(OI)(CI)(RX)'], { windowsHide: true });
  assert.equal(JSON.parse((await cli(config, 'status')).stdout).dataAcl.state, 'exposed');
  let elevated = true;
  try { await cli(config, 'secure-data-root'); }
  catch (error) {
    assert.match(String(error), /elevated PowerShell/);
    await assert.rejects(readFile(join(root, 'server-guard.sqlite')), { code: 'ENOENT' });
    assert.equal(JSON.parse((await cli(config, 'status')).stdout).dataAcl.state, 'exposed');
    elevated = false;
  }
  if (elevated) {
    assert.equal(JSON.parse((await cli(config, 'status')).stdout).dataAcl.state, 'private');
    await cli({ ...config, root: install }, 'secure-data-root');
  }
  await run(process.execPath, ['scripts/kb-server/build.mjs'], { windowsHide: true });
  const deployed = join(install, 'kb-server.mjs');
  const tls = { ...config, insecure: false, lanOrigin: 'https://' + loopback + ':' + config.apiPort };
  let deployedByCli = false;
  const aclRejection = elevated ? /parent of the KB install directory/ : /owned by BUILTIN\\Administrators/;
  try {
    await cli(config, 'deploy', install);
    deployedByCli = true;
  } catch (error) { assert.match(String(error), aclRejection); }
  if (deployedByCli) {
    // Deploy removes the retired connect-code launcher an earlier version wrote.
    for (const file of retiredLauncherFiles) await assert.rejects(readFile(join(install, file)), { code: 'ENOENT' });
    const xml = (await cli(tls, 'install-service', install)).stdout;
    assert(xml.includes(deployed));
    assert(!xml.includes(entry));
  } else {
    await assert.rejects(cli(tls, 'install-service', install), aclRejection);
    // Run the exact deployment bundle even when the test worktree cannot satisfy production ACLs.
    for (const file of ['kb-server.mjs', 'oep_job.py', 'KB-DataAcl.ps1']) {
      await copyFile(resolve('.phase0/build/kb-server', file), join(install, file));
    }
  }

  async function launch() {
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', deployed, 'serve'], {
      cwd: dir, env: cliEnv(config), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    });
    child.stdout.resume();
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += String(chunk); });
    const exited = once(child, 'exit');
    t.after(async () => {
      if (child.exitCode === null && child.signalCode === null) {
        await cli(config, 'stop').catch(() => child.kill());
        await exited;
      }
    });
    const deadline = Date.now() + 75_000;
    while (child.exitCode === null && Date.now() < deadline) {
      if ((await metadata(config.lanOrigin, '/v1/info').catch(() => null))?.ok) return { child, exited };
      await delay(200);
    }
    assert.fail('The isolated deployed KB server did not start. ' + stderr);
  }

  const first = await launch();
  const lock = JSON.parse(await readFile(join(root, 'server.lock'), 'utf8'));
  assert.equal(lock.pid, first.child.pid);
  assert.match(lock.started, /^\d{17,19}$/);
  const { body: member } = await operator(config, '/add', actor);
  const created = await metadata(config.lanOrigin, '/v1/kbs', member, {
    method: 'POST', body: JSON.stringify({ name: 'Synthetic restart check' }),
  });
  assert.equal(created.status, 201);
  const kb = await created.json();
  const hook = await readFile(join(config.repoDir, 'oep-kbs', 'kb-' + kb.id + '.git', 'oep-hooks', 'pre-receive'), 'utf8');
  assert(hook.includes(deployed.replaceAll('\\', '/')));
  const before = (await git(['ls-remote', kb.cloneUrl, 'refs/heads/main'], dir, member)).stdout;
  assert(before.trim());
  assert(first.child.kill('SIGKILL'));
  await first.exited;
  const second = await launch();
  assert.notEqual(second.child.pid, first.child.pid);
  assert.equal((await git(['ls-remote', kb.cloneUrl, 'refs/heads/main'], dir, member)).stdout, before);
  const branch = await metadata(config.lanOrigin, '/v1/kbs/' + kb.id + '/branches', member, {
    method: 'POST', body: JSON.stringify({ name: 'post-crash' }),
  });
  assert.equal(branch.status, 201);
  assert(audit(config, 'SELECT branch FROM push_audit').some(event => event.branch === 'post-crash'));
});
