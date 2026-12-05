import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer, request as httpRequest, type Server } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { get as getHttps } from 'node:https';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { gitBodyLimit, loadConfig, loopback, readSecrets, type Config } from '../../apps/kb-server/src/config.ts';
import { backup, namedTunnel, restore } from '../../apps/kb-server/src/operations.ts';
import { downloadGitea } from '../../apps/kb-server/src/pin.ts';
import { startServer } from '../../apps/kb-server/src/server.ts';
import { requireTestDataDir } from '../test-data-guard.ts';

const run = promisify(execFile);
const domain = 'kb.example.com';
const forwarded = '203.0.113.12';
const actor = 'test-editor';
const another = 'second-editor';
type Credential = { username: string; token: string };
type EventFrame = { id?: string; event?: string; data?: string; comment?: string };

async function listen(server: Server, port = 0) {
  await new Promise<void>((finish, reject) => {
    server.once('error', reject);
    server.listen(port, loopback, finish);
  });
  const address = server.address();
  assert(address && typeof address !== 'string');
  return address.port;
}

function close(server: Server) {
  return new Promise<void>(finish => { server.close(() => finish()); server.closeAllConnections(); });
}

async function reservePorts(count: number) {
  const servers = Array.from({ length: count }, () => createServer());
  const ports = await Promise.all(servers.map(server => listen(server)));
  await Promise.all(servers.map(close));
  return ports;
}

async function configUnder(root: string, binary: string, tls = false, quick = false) {
  const [api, gitea, internal, tunnel] = await reservePorts(4);
  return loadConfig({ OEP_KB_ROOT: root, OEP_KB_GITEA: binary, OEP_KB_LAN_PORT: String(api),
    OEP_KB_GITEA_PORT: String(gitea), OEP_KB_INTERNAL_PORT: String(internal),
    OEP_KB_INSECURE_LOOPBACK: tls ? '0' : '1', OEP_KB_TUNNEL_PORT: String(tunnel),
    ...(quick ? { OEP_KB_QUICK_TUNNEL: '1' } : { OEP_KB_TUNNEL_ORIGIN: 'https://' + domain }),
  });
}

function git(args: string[], cwd: string, credential?: Credential) {
  const auth = credential && Buffer.from(credential.username + ':' + credential.token).toString('base64');
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(cwd, 'absent-git-config'),
    GIT_CONFIG_COUNT: auth ? '4' : '3', GIT_CONFIG_KEY_0: 'user.name', GIT_CONFIG_VALUE_0: 'Synthetic Editor',
    GIT_CONFIG_KEY_1: 'user.email', GIT_CONFIG_VALUE_1: 'editor@oep.invalid', GIT_CONFIG_KEY_2: 'credential.helper',
    GIT_CONFIG_VALUE_2: '', GIT_CONFIG_KEY_3: 'http.extraHeader', GIT_CONFIG_VALUE_3: auth ? 'Authorization: Basic ' + auth : '',
    GIT_TERMINAL_PROMPT: '0',
  };
  return run('git', args, { cwd, env, windowsHide: true, timeout: 120_000 });
}

async function operator(config: Config, route: string, name?: string) {
  const response = await fetch(config.internalOrigin + '/control/member' + route, {
    method: name ? 'POST' : 'GET', headers: { authorization: 'Bearer ' + readSecrets(config).control },
    body: name ? JSON.stringify({ name }) : undefined,
  });
  return { status: response.status, body: await response.json() };
}

function metadata(origin: string, route: string, credential?: Credential, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  if (credential) headers.set('authorization', 'Bearer ' + credential.token);
  if (init.body) headers.set('content-type', 'application/json');
  return fetch(origin + route, { ...init, headers });
}

async function subscription(origin: string, kb: string, credential: Credential, cursor?: string) {
  const abort = new AbortController();
  const route = '/v1/events?kb=' + kb + '&branch=main';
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
  return createServer((req, res) => {
    if (Number(req.headers['content-length']) > 100_000_000) { res.writeHead(413).end(); return; }
    const upstream = httpRequest({ hostname: loopback, port, path: req.url, method: req.method,
      headers: { ...req.headers, host: hostname, 'x-forwarded-proto': 'https',
        'cf-connecting-ip': forwarded, 'x-forwarded-for': '198.51.100.8, ' + forwarded },
    }, response => {
      res.writeHead(response.statusCode ?? 502, response.headers);
      void pipeline(response, res).catch(() => {});
    });
    upstream.on('error', () => res.destroy());
    res.on('close', () => upstream.destroy());
    upstream.flushHeaders();
    void pipeline(req, upstream).catch(() => {});
  });
}

function audit(config: Config, query: string) {
  const db = new DatabaseSync(config.stateFile, { readOnly: true });
  try { return db.prepare(query).all(); } finally { db.close(); }
}

async function expectPush(client: Awaited<ReturnType<typeof subscription>>, oid: string, pusher: string) {
  const deadline = setTimeout(() => client.close(), 45_000);
  try {
    let frame = await client.read();
    while (frame?.comment) frame = await client.read();
    assert.equal(frame?.event, 'push');
    assert(frame.id && frame.data);
    const event = JSON.parse(frame.data);
    assert.equal(event.newOid, oid);
    assert.equal(event.pusher, pusher);
    return { cursor: frame.id, ...event };
  } finally { clearTimeout(deadline); }
}

test('Windows KB service against the pinned Gitea release', { timeout: 540_000 }, async t => {
  const binary = resolve(process.env.OEP_KB_TEST_GITEA ?? '.phase0/kb-assets/gitea.exe');
  await downloadGitea(binary);
  const dir = await mkdtemp(join(requireTestDataDir(), 'kb-'));
  const config = await configUnder(join(dir, 's'), binary);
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
    const firstBranch = await metadata(lan, route, member, create);
    assert.equal(firstBranch.status, 201);
    assert.equal((await firstBranch.json()).oid, head);
    assert.equal((await metadata(lan, route, member, create)).status, 201);
    const clash = await metadata(lan, route, member, { ...create, body: JSON.stringify({ name: 'pilot/edits', from: first }) });
    assert.equal(clash.status, 409);
    const list = await metadata(lan, route, member).then(res => res.json());
    assert.deepEqual(list.branches.map((value: { name: string }) => value.name), ['main', 'pilot/edits']);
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

  await t.test('rejects malformed webhooks, deduplicates deliveries and treats delayed events as hints', async () => {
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
    const delayed = await expectPush(secondStream, displaced, actor);
    assert.equal(delayed.oldOid, head);
    assert.equal(audit(config, 'SELECT count(*) AS count FROM push_audit')[0].count, 4);
    // Without a valid cursor or delivery, the current ref remains the authoritative recovery path.
    const expired = await subscription(lan, kb.id, member, 'expired:0');
    try {
      assert.equal((await expired.read())?.event, 'reset');
      const result = await metadata(lan, '/v1/kbs/' + kb.id + '/branches', member).then(res => res.json());
      assert.equal(result.branches.find((entry: { name: string }) => entry.name === 'main').oid, head);
    } finally { expired.close(); }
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
    assert.throws(() => backup(config, destination), /locked/);
    await server.stop();
    backup(config, destination);
    const restored = await configUnder(join(dir, 'r'), binary, true, true);
    restore(restored, destination);
    server = await startServer(restored);
    const tlsGet = (route: string, credential?: Credential) => new Promise<{ status?: number; body: string }>((finish, reject) => {
      void readFile(restored.cert).then(ca => {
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
    assert.equal(JSON.parse((await tlsGet('/v1/kbs/' + kb.id, member)).body).kbId, kb.kbId);
    assert.equal((await tlsGet('/v1/kbs', secondMember)).status, 401);
    const quickProxy = tunnelProxy(restored.tunnelPort!, 'sample.trycloudflare.com');
    const endpoint = 'http://' + loopback + ':' + await listen(quickProxy);
    t.after(() => close(quickProxy));
    const quick = await metadata(endpoint, '/v1/info');
    assert.equal(quick.status, 200);
    assert.equal((await quick.json()).features.events, false);
    const events = await metadata(endpoint, '/v1/events?kb=' + kb.id + '&branch=main', member);
    assert.equal(events.status, 501);
    const port = new URL(restored.lanOrigin).port;
    const ca = await readFile(restored.cert);
    const response = await new Promise<number | undefined>((finish, reject) => {
      const request = httpsRequest({ host: loopback, port, path: '/v1/events?kb=' + kb.id + '&branch=main',
        ca, headers: { authorization: 'Bearer ' + member.token, 'last-event-id': cursor } },
      incoming => { incoming.once('data', chunk => { assert.match(String(chunk), /event: reset/); finish(incoming.statusCode); incoming.destroy(); }); });
      request.on('error', reject);
      request.end();
    });
    assert.equal(response, 200);
    assert.equal(audit(restored, 'SELECT count(*) AS count FROM push_audit')[0].count, 4);
    const repositories = await tlsGet('/v1/kbs/' + kb.id + '/branches', member);
    assert.equal(JSON.parse(repositories.body).branches.find((branch: { name: string }) => branch.name === 'main').oid, head);
    const recoveredClient = join(dir, 'c');
    await git(['clone', endpoint + '/git/' + kb.id + '.git', recoveredClient], dir, member);
    assert.equal((await git(['rev-parse', 'HEAD'], recoveredClient)).stdout.trim(), head);
    const restoredHead = await commit(recoveredClient, 'recovered.md', 'Synthetic restore check\n');
    await git(['push'], recoveredClient, member);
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
