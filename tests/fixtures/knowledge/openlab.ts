import assert from 'node:assert/strict';
import { X509Certificate } from 'node:crypto';
import { createServer } from 'node:https';
import { join, resolve } from 'node:path';
import { certificate } from '../../../apps/kb-server/src/certificate.ts';
import { loadConfig, loopback, type Config } from '../../../apps/kb-server/src/config.ts';
import { downloadGitea } from '../../../apps/kb-server/src/pin.ts';
import { startServer } from '../../../apps/kb-server/src/server.ts';
import { close, listen, operator, reservePorts, tunnelHop } from './kb-server.ts';

export function memoryCredentials() {
  const map = new Map<string, string>();
  return { map, read: (key: string) => map.get(key), write: (key: string, value: string) => { map.set(key, value); } };
}

export async function member(config: Config, name: string, action = '/add') {
  const { status, body } = await operator(config, action, name);
  assert.equal(status, 201);
  return body as { username: string; token: string };
}

export async function hostedKnowledge(root: string) {
  const binary = resolve(process.env.OEP_KB_TEST_GITEA ?? '.phase0/kb-assets/gitea.exe');
  await downloadGitea(binary);
  const [lan, forge, internal, hop, edge] = await reservePorts(5);
  const proxyOrigin = `https://${loopback}:${edge}`;
  const config = loadConfig({ OEP_KB_ROOT: join(root, 's'), OEP_KB_GITEA: binary,
    OEP_KB_LAN_PORT: String(lan), OEP_KB_GITEA_PORT: String(forge), OEP_KB_INTERNAL_PORT: String(internal),
    OEP_KB_TUNNEL_PORT: String(hop), OEP_KB_TUNNEL_ORIGIN: proxyOrigin });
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
    stallGit(value: boolean) { stallGit = value; },
    get busyResponses() { return busyResponses; },
    busy(value: boolean) { busy = value; },
    rejectPush(value: boolean) { rejectPush = value; },
    async close() { await close(proxy); await server.stop(); },
  };
}
