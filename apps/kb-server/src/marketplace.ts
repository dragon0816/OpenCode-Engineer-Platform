import { createHash } from 'node:crypto';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { checkServerIdentity, connect } from 'node:tls';
import { marketplaceActor, marketplaceSession } from '../../../packages/contracts/src/kb-server.ts';
import type { Config } from './config.ts';

const meRoute = '/v1/member/me';
const replyLimit = 64 * 1024;
const timeoutMs = 10_000;

/** Why a Marketplace sign-in was refused. The message never contains the bearer. */
export class MarketplaceRefused extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

export const sessionRefused = () =>
  new MarketplaceRefused(401, 'The Marketplace sign-in is not valid or has expired. Sign in to the Marketplace again.');
const accountRefused = () =>
  new MarketplaceRefused(403, 'This Marketplace account is disabled or unknown, so it cannot use the knowledge base.');
const unreachable = () =>
  new MarketplaceRefused(502, 'The KB server could not check the sign-in with the Marketplace. Try again later.');

/**
 * A stable KB member name for a Marketplace actor that satisfies `^[a-z][a-z0-9-]{1,38}$`. The readable part comes
 * from the actor and the hash of the exact actor keeps names apart when two actors share a readable part. `wide`
 * gives a longer hash for the rare case where the short name is already taken.
 */
export function marketplaceMemberName(actor: string, wide = false) {
  const digest = createHash('sha256').update(actor).digest('hex').slice(0, wide ? 16 : 8);
  const slug = actor.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+/, '').slice(0, wide ? 18 : 26).replace(/-+$/, '');
  return 'mp-' + (slug ? slug + '-' : '') + digest;
}

function readReply(response: IncomingMessage) {
  return new Promise<{ status: number; body: unknown }>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    response.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > replyLimit) { response.destroy(); reject(unreachable()); } else chunks.push(chunk);
    });
    response.once('error', () => reject(unreachable()));
    response.once('end', () => {
      let body: unknown;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { body = undefined; }
      resolve({ status: response.statusCode ?? 0, body });
    });
  });
}

/** Opens a TLS connection and checks the pinned leaf before any byte of the request is written. */
function pinnedSocket(url: URL, fingerprint: string, signal: AbortSignal) {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  return new Promise<ReturnType<typeof connect>>((resolve, reject) => {
    const socket = connect({ host, port: Number(url.port || 443), ...(isIP(host) ? {} : { servername: host }),
      rejectUnauthorized: false, minVersion: 'TLSv1.2' });
    const abort = () => socket.destroy();
    signal.addEventListener('abort', abort, { once: true });
    socket.once('error', () => { signal.removeEventListener('abort', abort); reject(unreachable()); });
    socket.once('secureConnect', () => {
      signal.removeEventListener('abort', abort);
      const peer = socket.getPeerCertificate();
      const now = Date.now();
      const valid = peer?.fingerprint256 === fingerprint && !checkServerIdentity(host, peer) &&
        Date.parse(peer.valid_from) <= now && now <= Date.parse(peer.valid_to);
      if (!valid) {
        socket.destroy();
        reject(new MarketplaceRefused(502, 'The Marketplace certificate does not match OEP_KB_MARKETPLACE_FINGERPRINT.'));
        return;
      }
      resolve(socket);
    });
  });
}

/**
 * Checks a Marketplace session bearer with one server-to-server call to `/v1/member/me` and returns the actor. The
 * bearer is used for this call only. It is never stored, logged or included in an error.
 */
export async function verifyMarketplaceSession(config: Pick<Config, 'marketplaceOrigin' | 'marketplaceFingerprint'>, bearer: string) {
  if (!config.marketplaceOrigin) throw new MarketplaceRefused(501, 'Marketplace sign-in is not configured on this KB server.');
  if (!marketplaceSession.test(bearer)) throw sessionRefused();
  const url = new URL(meRoute, config.marketplaceOrigin);
  const signal = AbortSignal.timeout(timeoutMs);
  const body = '{}';
  const options = { method: 'POST', signal, headers: { Authorization: 'Bearer ' + bearer, Accept: 'application/json',
    'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), Connection: 'close' } };
  let reply: { status: number; body: unknown };
  try {
    const socket = url.protocol === 'https:' && config.marketplaceFingerprint ?
      await pinnedSocket(url, config.marketplaceFingerprint, signal) : undefined;
    reply = await new Promise((resolve, reject) => {
      const send = url.protocol === 'http:' ? httpRequest : httpsRequest;
      // Node only uses createConnection when no agent is given; `agent: false` would open a second, unpinned socket.
      const outgoing = send(url, { ...options, ...(socket ? { createConnection: () => socket } : { agent: false }),
        ...(url.protocol === 'https:' && !socket && { minVersion: 'TLSv1.2' as const }) }, response => {
        readReply(response).then(resolve, reject);
      });
      outgoing.once('error', () => reject(unreachable()));
      outgoing.end(body);
    });
  } catch (error) {
    if (error instanceof MarketplaceRefused) throw error;
    throw unreachable();
  }
  if (reply.status === 401) throw sessionRefused();
  if (reply.status === 403) throw accountRefused();
  if (reply.status !== 200) throw unreachable();
  const { actor, session_expires_at: expires } = (reply.body ?? {}) as Record<string, unknown>;
  if (typeof actor !== 'string' || !marketplaceActor.test(actor)) throw unreachable();
  if (typeof expires === 'string' && Date.parse(expires) <= Date.now()) throw sessionRefused();
  return actor;
}
