import assert from 'node:assert/strict';
import { randomUUID, X509Certificate } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import { createServer } from 'node:https';
import { join, resolve } from 'node:path';
import { certificate } from '../../../apps/kb-server/src/certificate.ts';
import { loadConfig, loopback, type Config } from '../../../apps/kb-server/src/config.ts';
import { downloadGitea } from '../../../apps/kb-server/src/pin.ts';
import { startServer } from '../../../apps/kb-server/src/server.ts';
import { close, listen, operator, reservePorts, tunnelHop } from './kb-server.ts';

export function memoryCredentials() {
  const map = new Map<string, string>();
  return { map, read: (key: string) => map.get(key), write: (key: string, value: string) => { map.set(key, value); },
    delete: (key: string) => { map.delete(key); } };
}

export async function member(config: Config, name: string, action = '/add') {
  const { status, body } = await operator(config, action, name);
  assert.equal(status, 201);
  return body as { username: string; token: string };
}

/** A KB server with a TLS-terminating proxy hop. `env` adds settings such as OEP_KB_MARKETPLACE_ORIGIN. */
export async function hostedKnowledge(root: string, env: Record<string, string> = {}) {
  const binary = resolve(process.env.OEP_KB_TEST_GITEA ?? '.phase0/kb-assets/gitea.exe');
  await downloadGitea(binary);
  const [lan, forge, internal, hop, edge] = await reservePorts(5);
  const proxyOrigin = `https://${loopback}:${edge}`;
  const config = loadConfig({ OEP_KB_ROOT: join(root, 's'), OEP_KB_GITEA: binary,
    OEP_KB_LAN_PORT: String(lan), OEP_KB_GITEA_PORT: String(forge), OEP_KB_INTERNAL_PORT: String(internal),
    OEP_KB_TUNNEL_PORT: String(hop), OEP_KB_TUNNEL_ORIGIN: proxyOrigin, ...env });
  const server = await startServer(config);
  const tls = await certificate(config);
  const fingerprint = new X509Certificate(tls.cert).fingerprint256;
  const connectedCursors: (string | undefined)[] = [];
  let offline = false;
  let rejectPush = false;
  let busy = false;
  let busyResponses = 0;
  let activeStreams = 0;
  let stallGit = false;
  const forward = tunnelHop(hop, new URL(proxyOrigin).host, url => rejectPush && url.endsWith('/git-receive-pack') ? 413 : undefined);
  const proxy = createServer(tls, (req, res) => {
    if (req.url?.startsWith('/v1/events')) {
      connectedCursors.push(req.headers['last-event-id'] as string | undefined);
      if (offline) { res.writeHead(503).end(); return; }
      activeStreams++;
      res.once('close', () => { activeStreams--; });
    }
    if (stallGit && req.url?.startsWith('/git/')) return;
    if (busy && req.url?.startsWith('/git/')) {
      busyResponses++;
      res.writeHead(429, { 'Retry-After': '1' }).end();
      return;
    }
    forward(req, res);
  });
  try { await listen(proxy, edge); }
  catch (error) { await server.stop(); throw error; }
  return { config, proxyOrigin, fingerprint, certificate: tls.cert, connectedCursors,
    disconnect() { offline = true; proxy.closeAllConnections(); },
    reconnect() { offline = false; },
    get activeStreams() { return activeStreams; },
    async rotateProxyCertificate() {
      const renewed = await certificate(config, true);
      proxy.setSecureContext(renewed);
      return renewed.cert;
    },
    restoreProxyCertificate() { proxy.setSecureContext(tls); },
    stallGit(value: boolean) { stallGit = value; },
    get busyResponses() { return busyResponses; },
    busy(value: boolean) { busy = value; },
    rejectPush(value: boolean) { rejectPush = value; },
    async close() { await close(proxy); await server.stop(); },
  };
}

export async function liveMetadataService(root: string, branches: Map<string, string>) {
  // Only the TLS identity is needed; this synthetic service never starts the forge.
  const binary = resolve(process.env.OEP_KB_TEST_GITEA ?? '.phase0/kb-assets/gitea.exe');
  const tls = await certificate(loadConfig({ OEP_KB_ROOT: root, OEP_KB_GITEA: binary }));
  const fingerprint = new X509Certificate(tls.cert).fingerprint256;
  const serviceId = randomUUID();
  const repositoryId = randomUUID();
  const kbId = randomUUID();
  const token = 'a'.repeat(40);
  const requests: { path: string; at: number; status: number }[] = [];
  const streams = new Set<ServerResponse>();
  let cursor = 0;
  let limitNext = false;
  let origin: string;
  function send(stream: ServerResponse, kind: 'ready' | 'push', body: object) {
    stream.write(`id: ${cursor}\nevent: ${kind}\ndata: ${JSON.stringify(body)}\n\n`);
  }
  const server = createServer(tls, (req, res) => {
    const path = req.url!.split('?')[0];
    const json = (value: object) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    if (path === '/v1/info') {
      json({ serviceId, version: '0.1.0', giteaVersion: 'synthetic', features: {
        git: true, branches: true, events: true, serviceEvents: true, maxPushBytes: 1000,
      } });
      return;
    }
    if (req.headers.authorization !== `Bearer ${token}`) { res.writeHead(401).end(); return; }
    const at = Date.now();
    const overQuota = requests.filter(row => row.at > at - 60_000).length >= 60;
    const limited = overQuota || limitNext && path.endsWith('/branches');
    requests.push({ path, at, status: limited ? 429 : 200 });
    if (limited) { limitNext = false; res.writeHead(429, { 'Retry-After': '60' }).end(); return; }
    if (path === '/v1/me') { json({ username: 'synthetic-reader' }); return; }
    if (path === '/v1/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      streams.add(res);
      res.on('close', () => streams.delete(res));
      send(res, 'ready', {});
      return;
    }
    const repo = '/v1/kbs/' + repositoryId;
    if (path === repo + '/branches') json({ branches: [...branches].map(([name, oid]) => ({ name, oid })) });
    else if (path === repo) json({ id: repositoryId, repositoryId, kbId, kind: 'bi', name: 'Synthetic KB', defaultBranch: 'main',
      cloneUrl: `${origin}/git/${repositoryId}.git` });
    else res.writeHead(404).end();
  });
  origin = `https://${loopback}:${await listen(server)}`;
  return { origin, serviceId, repositoryId, token, fingerprint, requests,
    rateLimitNextBranchRead() { limitNext = true; },
    push(branch: string, oid: string) {
      branches.set(branch, oid);
      cursor++;
      for (const stream of streams) send(stream, 'push', { kb: repositoryId, branch });
    },
    close: () => close(server),
  };
}
