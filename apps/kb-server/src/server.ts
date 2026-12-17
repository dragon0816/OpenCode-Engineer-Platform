import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open, rm } from 'node:fs/promises';
import { createServer, request as upstreamRequest, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { isIP } from 'node:net';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { giteaPin } from './pin.ts';
import { gitBodyLimit, idPattern, loopback, oidPattern, writeNewSecrets, type Config } from './config.ts';
import { Forge, ForgeError } from './forge.ts';
import { branchName } from './push-scan.ts';
import { bodyObject, HttpError, Repositories, repoGit } from './repositories.ts';
import { State, tokenHash, type KB, type Member, type MemberAction } from './state.ts';
import { acquireRoot } from './operations.ts';
import { certificate, certificateStatus } from './certificate.ts';
import { dataAclStatus } from './acl.ts';
import { marketplaceAudience, marketplaceAuthPath } from '../../../packages/contracts/src/kb-server.ts';
import { MarketplaceRefused, ticketRefused, redeemMarketplaceTicket } from './marketplace.ts';

export const apiVersion = '0.1.0';
const heartbeatMs = 20_000;
const gitTimeoutMs = 300_000;
const gitType = /^application\/x-git-(upload|receive)-pack-(?:advertisement|result)$/;
const jsonLimit = 64 * 1024;
const fetchRequestLimit = 4 * 1024 * 1024;
const webhookLimit = 4 * 1024 * 1024;
const refSweepMs = 10_000;
const gitPath = /^\/git\/([a-f0-9-]{36})\.git\/(info\/refs|git-upload-pack|git-receive-pack)$/;
type Route = 'lan' | 'tunnel';
/** A held connection. `withToken` ones end when their token stops being valid; Git transfers run to completion. */
type Connection = { close: () => void; withToken: boolean };
type Stream = { response: ServerResponse; flush: () => void };

class Quota {
  #buckets = new Map<string, { until: number; count: number }>();
  #sweep = 0;

  take(key: string, max: number) {
    const now = Date.now();
    if (now > this.#sweep) {
      for (const [id, bucket] of this.#buckets) if (bucket.until <= now) this.#buckets.delete(id);
      this.#sweep = now + 60_000;
    }
    let bucket = this.#buckets.get(key);
    if (!bucket || bucket.until <= now) {
      if (this.#buckets.size >= 10_000) return 60;
      bucket = { until: now + 60_000, count: 0 };
      this.#buckets.set(key, bucket);
    }
    if (bucket.count >= max) return Math.ceil((bucket.until - now) / 1_000);
    bucket.count++;
    return 0;
  }
}

function json(response: ServerResponse, status: number, value: unknown) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff' }).end(JSON.stringify(value));
}

function boundHeader(request: IncomingMessage, limit: number) {
  const declared = request.headers['content-length'];
  if (declared !== undefined && Number(declared) > limit) {
    throw new HttpError(413, 'Request exceeds the ' + limit + '-byte limit.');
  }
}

async function readBody(request: IncomingMessage, limit: number) {
  boundHeader(request, limit);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, 'Request exceeds the ' + limit + '-byte limit.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function parseJson(bytes: Buffer): unknown {
  try { return JSON.parse(bytes.toString('utf8')); }
  catch { throw new HttpError(400, 'Invalid JSON.'); }
}

function same(a: string | string[] | undefined, b: string) {
  return typeof a === 'string' && Buffer.byteLength(a) === Buffer.byteLength(b) &&
    timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

function peer(request: IncomingMessage, route: Route) {
  const address = request.socket.remoteAddress ?? 'unknown';
  const connecting = request.headers['cf-connecting-ip'];
  if (route === 'tunnel' && address === loopback && typeof connecting === 'string' && isIP(connecting)) return connecting;
  return address;
}

function publicOrigin(config: Config, request: IncomingMessage, route: Route) {
  if (route === 'lan') return config.lanOrigin;
  if (request.socket.remoteAddress !== loopback || request.headers['x-forwarded-proto'] !== 'https') {
    throw new HttpError(400, 'An HTTPS Cloudflare proxy hop is required.');
  }
  const host = request.headers.host?.toLowerCase();
  if (config.tunnelOrigin && host === new URL(config.tunnelOrigin).host) return config.tunnelOrigin;
  if (config.quick && host && /^[a-z0-9-]{1,253}\.trycloudflare\.com$/.test(host)) return 'https://' + host;
  throw new HttpError(421, 'The request hostname does not match this KB tunnel.');
}

function startListener(server: Server, start: (ready: () => void) => void) {
  return new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    start(() => { server.off('error', reject); resolve(); });
  });
}

function closeServer(server: Server) {
  return new Promise<void>(resolve => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
}

export async function startServer(config: Config) {
  const release = acquireRoot(config.root);
  const servers: Server[] = [];
  const streams = new Set<Stream>();
  const connections = new Map<string, Set<Connection>>();
  const requests = new Set<Promise<void>>();
  const metaQuota = new Quota();
  const gitQuota = new Quota();
  const rejectedQuota = new Quota();
  const signInQuota = new Quota();
  const activeGit = new Map<string, number>();
  let totalGit = 0;
  let state: State | undefined;
  let forge: Forge | undefined;
  let repositories: Repositories | undefined;
  let internal: Server | undefined;
  let pulse: NodeJS.Timeout | undefined;
  let polling: NodeJS.Timeout | undefined;
  let sweeping: NodeJS.Timeout | undefined;
  let maintenance: Promise<void> | undefined;
  let stopJob: Promise<void> | undefined;
  let finish!: () => void;
  const done = new Promise<void>(resolve => { finish = resolve; });

  function stop() {
    stopJob ??= (async () => {
      clearInterval(pulse);
      clearInterval(polling);
      clearInterval(sweeping);
      for (const set of connections.values()) for (const connection of set) connection.close();
      try {
        await Promise.all(servers.map(closeServer));
        await Promise.allSettled(requests);
        await maintenance;
        await repositories?.settle();
      } finally {
        try {
          await forge?.stop();
        } finally {
          if (internal) await closeServer(internal);
          await Promise.allSettled(requests);
          try { state?.close(); } finally { release(); finish(); }
        }
      }
    })();
    return stopJob;
  }

  function hold(hash: string, connection: Connection) {
    let set = connections.get(hash);
    if (!set) { set = new Set(); connections.set(hash, set); }
    set.add(connection);
    return () => {
      set.delete(connection);
      if (!set.size && connections.get(hash) === set) connections.delete(hash);
    };
  }

  try {
    const tls = config.insecure ? undefined : await certificate(config);
    const acl = dataAclStatus(config);
    if (acl.warning) console.warn(acl.warning);
    const secrets = writeNewSecrets(config);
    const db = state = new State(config.stateFile);
    const backend = forge = new Forge(config, secrets, acl.state === 'private');
    const repos = repositories = new Repositories(backend, db);
    const spool = join(config.root, 'incoming');
    await rm(spool, { recursive: true, force: true });
    await mkdir(spool, { mode: 0o700 });

    const respond = (handler: (request: IncomingMessage, response: ServerResponse) => Promise<void>) =>
      (request: IncomingMessage, response: ServerResponse) => {
        const job = handler(request, response).catch(error => {
          if (response.destroyed) return;
          if (response.headersSent) { response.destroy(); return; }
          if (error instanceof HttpError && error.status === 413) response.setHeader('Connection', 'close');
          if (error instanceof HttpError) json(response, error.status, { error: error.message });
          else if (error instanceof ForgeError) json(response, error.status === 503 ? 503 : 502, { error: 'Gitea is unavailable for this operation.' });
          else {
            console.error('KB server request failed.');
            json(response, 500, { error: 'The KB server could not complete the operation.' });
          }
        });
        requests.add(job);
        void job.finally(() => { requests.delete(job); });
      };

    function publish() {
      for (const stream of streams) {
        try { stream.flush(); }
        catch { console.error('Could not replay KB events. Retrying.'); }
      }
    }

    function webhook(request: IncomingMessage, bytes: Buffer) {
      const signature = createHmac('sha256', secrets.hook).update(bytes).digest('hex');
      const delivery = request.headers['x-gitea-delivery'];
      if (!same(request.headers['x-gitea-signature'], signature) || typeof delivery !== 'string' || !idPattern.test(delivery)) {
        throw new HttpError(401, 'Invalid webhook signature.');
      }
      if (request.headers['x-gitea-event'] === 'push') publish();
    }

    const control = internal = createServer(respond(async (request, response) => {
      if (request.socket.remoteAddress !== loopback) throw new HttpError(404, 'Not found.');
      if (request.method === 'POST' && request.url === '/gitea/push') {
        webhook(request, await readBody(request, webhookLimit));
        response.writeHead(204).end();
        return;
      }
      if (!same(request.headers.authorization, 'Bearer ' + secrets.control)) throw new HttpError(404, 'Not found.');
      if (stopJob) throw new HttpError(503, 'KB server is stopping.');
      if (request.method === 'GET' && request.url === '/control/member') { json(response, 200, db.members()); return; }
      if (request.method === 'GET' && request.url === '/control/member/history') { json(response, 200, db.memberAudit()); return; }
      if (request.method === 'POST' && request.url === '/control/stop') {
        response.once('finish', () => { void stop(); });
        json(response, 200, { stopping: true });
        return;
      }
      if (request.method !== 'POST' || !backend.ready) throw new HttpError(503, 'Gitea is unavailable.');
      const { name, actor: claimed } = bodyObject(parseJson(await readBody(request, jsonLimit)));
      if (typeof name !== 'string') throw new HttpError(400, 'Member name is required.');
      // The local CLI reports the Windows account that ran it. Only holders of the control secret reach this listener.
      const actor = typeof claimed === 'string' && /^[^\x00-\x1f\x7f]{1,256}$/.test(claimed) ? claimed : 'unknown';
      const audit = (action: MemberAction) => {
        // Best effort: the member change already happened, and an issued token must still reach the operator.
        try { db.auditMember(actor, name, action); }
        catch { console.error('Could not record the KB member audit entry for ' + action + '.'); }
      };
      if (request.url === '/control/member/add') {
        const issued = await repos.addMember(name);
        audit('add');
        json(response, 201, issued);
      } else if (request.url === '/control/member/enable') {
        const issued = await repos.addMember(name, true);
        audit('enable');
        json(response, 201, issued);
      } else if (request.url === '/control/member/revoke') {
        await repos.revoke(name, hash => { for (const connection of connections.get(hash) ?? []) connection.close(); });
        audit('revoke');
        json(response, 200, { revoked: true });
      } else throw new HttpError(404, 'Not found.');
    }));
    await startListener(control, ready => control.listen(config.internalPort, '127.0.0.1', ready));
    await backend.start();
    await repos.initialize();
    await repos.retireTokens();
    await repos.sweepRefs();

    function authenticate(request: IncomingMessage, response: ServerResponse, source: string, git: boolean) {
      const header = request.headers.authorization ?? '';
      let token = '';
      let name: string | undefined;
      if (git && /^Basic [A-Za-z0-9+/=]{1,256}$/i.test(header)) {
        const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
        const separator = decoded.indexOf(':');
        if (separator >= 0) { name = decoded.slice(0, separator); token = decoded.slice(separator + 1); }
      } else if (!git && /^Bearer [a-f0-9]{40}$/i.test(header)) token = header.slice(7);
      const hash = oidPattern.test(token) ? tokenHash(token) : '';
      const member = hash ? db.memberForToken(hash) : undefined;
      if (!member || git && name !== member.username) {
        const retry = rejectedQuota.take(source, 40);
        if (retry) { response.setHeader('Retry-After', retry); throw new HttpError(429, 'Too many authentication attempts.'); }
        response.setHeader('WWW-Authenticate', git ? 'Basic realm="OEP Knowledge", charset="UTF-8"' : 'Bearer realm="OEP Knowledge"');
        throw new HttpError(401, 'A valid member token is required.');
      }
      return { member, hash, header, token };
    }

    /**
     * Exchanges a single-use Marketplace identity ticket for a short-lived KB token. The ticket is redeemed for the
     * origin of the listener the request arrived on, from this server's configuration. The client never chooses the
     * audience; the `audience` it may send only turns a mistyped address into a clear refusal. Refusals carry no ticket.
     */
    async function marketplaceSignIn(request: IncomingMessage, response: ServerResponse, source: string, route: Route, origin: string) {
      if (request.method !== 'POST') throw new HttpError(405, 'Method not allowed.');
      const retry = signInQuota.take(source, 20);
      if (retry) { response.setHeader('Retry-After', retry); throw new HttpError(429, 'Too many sign-in attempts.'); }
      const audience = marketplaceAudience(route === 'lan' ? config.lanOrigin : origin === config.tunnelOrigin ? config.tunnelOrigin : undefined);
      if (!audience) throw new HttpError(501, 'Marketplace sign-in is not available on a Quick Tunnel. Use the LAN or named tunnel address.');
      const input = parseJson(await readBody(request, jsonLimit));
      const { ticket, audience: requested } = (input && typeof input === 'object' && !Array.isArray(input) ? input : {}) as Record<string, unknown>;
      try {
        if (typeof ticket !== 'string') throw ticketRefused();
        if (requested !== undefined && marketplaceAudience(requested) !== audience) {
          throw new HttpError(421, 'This KB server signs in at its configured address ' + audience + '. Connect with that address.');
        }
        // Checked before the redeem, which uses the ticket up: a 503 must leave OEP free to retry with the same sign-in.
        if (!backend.ready) throw new HttpError(503, 'Gitea is restarting. Retry shortly.');
        const actor = await redeemMarketplaceTicket(config, ticket, audience);
        const issued = await repos.marketplaceSignIn(actor, hash => { for (const connection of connections.get(hash) ?? []) connection.close(); });
        try { db.auditMember('marketplace:' + actor, issued.username, 'marketplace-sign-in'); }
        catch { console.error('Could not record the KB member audit entry for marketplace-sign-in.'); }
        json(response, 200, issued);
      } catch (error) {
        if (!(error instanceof MarketplaceRefused)) throw error;
        if (error.status === 401 || error.status === 403) {
          const wait = rejectedQuota.take(source, 40);
          if (wait) { response.setHeader('Retry-After', wait); throw new HttpError(429, 'Too many authentication attempts.'); }
        }
        throw new HttpError(error.status, error.message);
      }
    }

    function view(kb: KB, origin: string) {
      return { id: kb.id, repositoryId: kb.id, kbId: kb.kbId, name: kb.name, kind: kb.kind, defaultBranch: 'main',
        createdAt: kb.createdAt, cloneUrl: origin + '/git/' + kb.id + '.git',
        gitAuth: { username: 'your member name', password: 'your member token', credentialStore: 'Windows Credential Manager' } };
    }

    async function gitTransfer(request: IncomingMessage, response: ServerResponse, url: URL, id: string,
      operation: string, route: Route, source: string, auth: { member: Member; hash: string; header: string }) {
      repos.require(id);
      const service = url.searchParams.get('service');
      const valid = operation === 'info/refs' ? request.method === 'GET' && url.search === '?service=' + service &&
        (service === 'git-upload-pack' || service === 'git-receive-pack') : request.method === 'POST' && !url.search &&
        request.headers['content-type'] === 'application/x-' + operation + '-request';
      if (!valid) throw new HttpError(404, 'Unknown Git smart HTTP operation.');
      if (!backend.ready) throw new HttpError(503, 'Gitea is restarting. Retry shortly.');
      const { member, hash, header } = auth;
      const retry = gitQuota.take(hash, 120);
      if (retry) {
        response.setHeader('Retry-After', retry);
        throw new HttpError(429, 'Member Git request rate exceeded.');
      }
      if ((activeGit.get(hash) ?? 0) >= 2 || totalGit >= 8) {
        response.setHeader('Retry-After', 5);
        throw new HttpError(429, 'Too many concurrent Git transfers.');
      }
      activeGit.set(hash, (activeGit.get(hash) ?? 0) + 1);
      totalGit++;
      const started = Date.now();
      const abort = new AbortController();
      // A transfer that started with a valid token finishes, bounded by gitTimeoutMs, even if the token expires
      // meanwhile; long jobs renew between transfers. Revocation still closes it at once.
      const release = hold(hash, { withToken: false, close: () => { abort.abort(); response.destroy(); } });
      const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(gitTimeoutMs)]);
      const disconnected = () => { if (!response.writableFinished) abort.abort(); };
      response.on('close', disconnected);
      const stage = join(spool, randomUUID());
      let status = 502;
      let releaseReceive: (() => void) | undefined;
      try {
        let length: number | undefined;
        if (request.method === 'POST') {
          const limit = operation === 'git-receive-pack' ? gitBodyLimit : fetchRequestLimit;
          boundHeader(request, limit);
          const file = await open(stage, 'wx', 0o600);
          const timer = () => request.destroy();
          signal.addEventListener('abort', timer, { once: true });
          try {
            length = 0;
            for await (const chunk of request.iterator({ destroyOnReturn: false })) {
              length += chunk.length;
              if (length > limit) throw new HttpError(413, 'Git request exceeds the ' + limit + '-byte limit.');
              await file.writeFile(chunk);
            }
          } finally { signal.removeEventListener('abort', timer); await file.close(); }
        }
        // Revoked while the request body arrived; a token that merely expired meanwhile still finishes this transfer.
        if (!db.memberForToken(hash, started)) throw new HttpError(401, 'Member access was revoked.');
        if (operation === 'git-receive-pack') releaseReceive = repos.beginReceive(id);
        const headers: Record<string, string> = { authorization: header };
        if (typeof request.headers['git-protocol'] === 'string') headers['git-protocol'] = request.headers['git-protocol'];
        if (length !== undefined) {
          headers['content-type'] = String(request.headers['content-type']);
          headers['content-length'] = String(length);
          if (request.headers['content-encoding'] === 'gzip') headers['content-encoding'] = 'gzip';
        }
        const upstream = await new Promise<IncomingMessage>((resolve, reject) => {
          const connection = upstreamRequest(config.forgeOrigin + repoGit(id) + '/' + operation + url.search,
            { method: request.method, headers, signal }, resolve);
          connection.on('error', reject);
          if (length === undefined) connection.end();
          else void pipeline(createReadStream(stage), connection, { signal }).catch(reject);
        });
        status = upstream.statusCode ?? 502;
        const contentType = String(upstream.headers['content-type'] ?? '').split(';')[0];
        if (status !== 200 || !gitType.test(contentType)) {
          upstream.resume();
          if (status === 401 || status === 403) throw new HttpError(403, 'Gitea denied this member Git operation.');
          throw new HttpError(502, 'Gitea did not complete the Git transfer.');
        }
        response.writeHead(200, { 'Content-Type': contentType, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
        await pipeline(upstream, response, { signal });
        if (operation === 'git-receive-pack') publish();
      } catch (error) {
        if (error instanceof HttpError) { status = error.status; throw error; }
        throw new HttpError(502, 'Gitea Git transfer failed or timed out.');
      } finally {
        releaseReceive?.();
        release();
        response.off('close', disconnected);
        totalGit--;
        const remaining = (activeGit.get(hash) ?? 1) - 1;
        if (remaining) activeGit.set(hash, remaining); else activeGit.delete(hash);
        try {
          if (operation === 'git-receive-pack') db.transport(id, member.username, route, source, status);
        } finally { await rm(stage, { force: true }); }
      }
    }

    function events(request: IncomingMessage, response: ServerResponse, url: URL, member: Member, hash: string) {
      const kb = url.searchParams.get('kb') ?? '';
      const branch = url.searchParams.get('branch') ?? '';
      const target = url.searchParams.get('scope') === 'service' ? undefined : { kb, branch };
      if (target) {
        repos.require(kb);
        if (!branchName(branch)) throw new HttpError(400, 'A valid branch is required.');
      }
      if (streams.size >= 128 || (connections.get(hash)?.size ?? 0) >= 8) throw new HttpError(429, 'Too many open streams.');
      const latest = db.latest();
      const requested = request.headers['last-event-id'] ?? url.searchParams.get('after');
      const after = requested === null ? latest : typeof requested === 'string' ? db.parseCursor(requested, latest) : undefined;
      response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-store, no-transform', 'X-Accel-Buffering': 'no' });
      response.flushHeaders();
      let position = after ?? latest;
      let reset = after === undefined;
      let ready = false;
      const batchSize = 64;

      function send(kind: string, data: unknown, seq: number) {
        return response.write('id: ' + db.cursor(seq) + '\nevent: ' + kind + '\ndata: ' + JSON.stringify(data) + '\n\n');
      }

      function flush() {
        if (response.writableNeedDrain || response.destroyed || response.writableEnded) return;
        if (reset) {
          reset = false;
          if (!send('reset', { reason: 'cursor-expired', ...target }, latest)) return;
        }
        const through = ready ? db.latest() : latest;
        for (;;) {
          const batch = db.replay(target, position, through, batchSize);
          for (const { seq, kind, ...event } of batch) {
            position = seq;
            if (!send(kind, event, seq)) return;
          }
          if (batch.length < batchSize) break;
        }
        position = through;
        if (!ready) {
          ready = true;
          if (send('ready', { ...target, reconcile: true }, latest)) flush();
        }
      }

      const stream = { response, flush };
      streams.add(stream);
      const release = hold(hash, { withToken: true, close: () => response.end() });
      response.on('drain', flush);
      response.once('close', () => { response.off('drain', flush); streams.delete(stream); release(); });
      flush();
    }

    function publicHandler(route: Route) {
      return respond(async (request, response) => {
        const origin = publicOrigin(config, request, route);
        const source = peer(request, route);
        if (!request.url?.startsWith('/') || request.url.startsWith('//') || request.url.includes('\\')) {
          throw new HttpError(400, 'Invalid request path.');
        }
        const url = new URL(request.url, origin);
        const path = url.pathname;
        const git = gitPath.exec(path);
        if (!git) boundHeader(request, jsonLimit);
        if (request.method === 'GET' && (request.headers['transfer-encoding'] || Number(request.headers['content-length'] ?? 0))) {
          response.setHeader('Connection', 'close');
          throw new HttpError(400, 'GET requests cannot carry a request body.');
        }
        if (path === '/v1/info' && request.method === 'GET') {
          json(response, 200, { serviceId: db.serviceId, version: apiVersion, giteaVersion: giteaPin.version,
            features: { git: true, branches: true, events: !(route === 'tunnel' && config.quick), serviceEvents: true, maxPushBytes: gitBodyLimit } });
          return;
        }
        if (path === marketplaceAuthPath) { await marketplaceSignIn(request, response, source, route, origin); return; }
        if (git) { await gitTransfer(request, response, url, git[1], git[2], route, source, authenticate(request, response, source, true)); return; }
        if (!path.startsWith('/v1/')) throw new HttpError(404, 'Not found.');
        const { member, hash, token } = authenticate(request, response, source, false);
        const retry = metaQuota.take(hash, 60);
        if (retry) { response.setHeader('Retry-After', retry); throw new HttpError(429, 'Member request rate exceeded.'); }
        if (path === '/v1/me' && request.method === 'GET') {
          json(response, 200, { id: member.forgeId, username: member.username, expiresAt: new Date(member.expires).toISOString() });
        } else if (path === '/v1/events' && request.method === 'GET') {
          if (route === 'tunnel' && config.quick) throw new HttpError(501, 'Cloudflare Quick Tunnels do not support SSE. Use a named tunnel.');
          events(request, response, url, member, hash);
        } else if (path === '/v1/kbs' && request.method === 'GET') {
          // `repo` KBs are listed only on request (`?kind=repo`), so clients that know only `bi` and `document` keep
          // seeing the listing they always saw.
          const repo = url.searchParams.get('kind') === 'repo';
          json(response, 200, { kbs: db.kbs().filter(kb => (kb.kind === 'repo') === repo).map(kb => view(kb, origin)) });
        } else if (path === '/v1/kbs' && request.method === 'POST') {
          if (!backend.ready) throw new HttpError(503, 'Gitea is restarting. Retry shortly.');
          const key = request.headers['idempotency-key'];
          if (Array.isArray(key)) throw new HttpError(400, 'Invalid idempotency key.');
          const kb = await repos.create(parseJson(await readBody(request, jsonLimit)), member.username, key);
          json(response, 201, view(kb, origin));
        } else {
          const match = /^\/v1\/kbs\/([a-f0-9-]{36})(\/branches)?$/.exec(path);
          if (!match) throw new HttpError(404, 'Not found.');
          const [, id, branch] = match;
          if (!branch && request.method === 'GET') json(response, 200, view(repos.require(id), origin));
          else if (branch && request.method === 'GET') json(response, 200, { branches: await repos.branches(id) });
          else if (branch && request.method === 'POST') {
            const value = parseJson(await readBody(request, jsonLimit));
            const created = await repos.createBranch(id, value, member.username, token);
            db.transport(id, member.username, route, source, 201);
            publish();
            json(response, 201, created);
          } else throw new HttpError(405, 'Method not allowed.');
        }
      });
    }

    function warnCertificate() {
      try {
        const { warning } = certificateStatus(config);
        if (warning) console.warn(warning);
      } catch { console.warn('Could not inspect the LAN TLS certificate.'); }
    }
    warnCertificate();
    let nextCertificateCheck = Date.now() + 3_600_000;
    const lan = tls ? createHttpsServer({ ...tls, minVersion: 'TLSv1.2' }, publicHandler('lan')) :
      createServer(publicHandler('lan'));
    await startListener(lan, ready => lan.listen(config.apiPort, config.host, ready));
    servers.push(lan);
    if (config.tunnelPort) {
      const tunnel = createServer(publicHandler('tunnel'));
      const port = config.tunnelPort;
      await startListener(tunnel, ready => tunnel.listen(port, '127.0.0.1', ready));
      servers.push(tunnel);
    }
    polling = setInterval(publish, 2_000);
    sweeping = setInterval(() => {
      if (!backend.ready || maintenance) return;
      maintenance = (async () => {
        await repos.sweepRefs();
        publish();
        await repos.retireTokens();
      })().catch(() => { console.error('KB maintenance did not complete. Retrying.'); }).finally(() => { maintenance = undefined; });
    }, refSweepMs);
    pulse = setInterval(() => {
      const now = Date.now();
      if (now >= nextCertificateCheck) { warnCertificate(); nextCertificateCheck = now + 3_600_000; }
      // Streams end within one pulse of their token expiring, so a disabled Marketplace account loses access.
      for (const [hash, set] of connections) {
        if ([...set].some(connection => connection.withToken) && !db.memberForToken(hash, now)) {
          for (const connection of set) if (connection.withToken) connection.close();
        }
      }
      for (const { response } of streams) {
        if (response.writableEnded) continue;
        if (response.writableNeedDrain) response.destroy();
        else response.write(': heartbeat\n\n');
      }
    }, heartbeatMs);
    return { stop, done, get giteaPid() { return backend.pid; } };
  } catch (error) {
    await stop();
    throw error;
  }
}
