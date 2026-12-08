import { createHash } from 'node:crypto';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { checkServerIdentity, connect } from 'node:tls';
import { marketplaceActor, marketplaceTicket, marketplaceTicketRoutes } from '../../../packages/contracts/src/kb-server.ts';
import type { Config } from './config.ts';

const replyLimit = 64 * 1024;
const timeoutMs = 10_000;

/** Why a Marketplace sign-in was refused. The message never contains the ticket. */
export class MarketplaceRefused extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

export const ticketRefused = () =>
  new MarketplaceRefused(401, 'The Marketplace sign-in ticket is not valid, was already used or has expired. Sign in again.');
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
 * Redeems a single-use Marketplace identity ticket for this KB server's own audience and returns the actor. The
 * audience always comes from the KB server's configuration, never from the client, so a ticket OEP requested for
 * another address is refused by the Marketplace. The ticket is used for this call only and is never stored, logged or
 * included in an error.
 *
 * Marketplace contract: no authorization header; 200 `{actor, role, groups}`; every refusal is 401
 * `authentication_failed` except 403 `actor_disabled`. A refused ticket is never retried: the Marketplace locks this
 * server's address after 50 failed redeems in 15 minutes, so a malformed ticket is refused here without being sent,
 * and OEP asks for a fresh ticket instead.
 */
export async function redeemMarketplaceTicket(config: Pick<Config, 'marketplaceOrigin' | 'marketplaceFingerprint'>, ticket: string,
  audience: string) {
  if (!config.marketplaceOrigin) throw new MarketplaceRefused(501, 'Marketplace sign-in is not configured on this KB server.');
  if (!marketplaceTicket.test(ticket)) throw ticketRefused();
  const url = new URL(marketplaceTicketRoutes.redeem, config.marketplaceOrigin);
  const signal = AbortSignal.timeout(timeoutMs);
  const body = JSON.stringify({ ticket, audience });
  const options = { method: 'POST', signal, headers: { Accept: 'application/json', 'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(body), Connection: 'close' } };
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
  if (reply.status === 401) throw ticketRefused();
  if (reply.status === 403) throw accountRefused();
  if (reply.status !== 200) throw unreachable();
  const { actor } = (reply.body ?? {}) as Record<string, unknown>;
  if (typeof actor !== 'string' || !marketplaceActor.test(actor)) throw unreachable();
  return actor;
}
