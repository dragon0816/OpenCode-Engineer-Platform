import { OpenCode } from '@opencode/client';
import { AsyncLocalStorage } from 'node:async_hooks';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { ownerCheckedFetch, ownsWindowsPeer } from '../../../../scripts/phase0/probe-listeners.ts';
import { ProbeTransportError } from '../../../../scripts/phase0/probe-http.ts';

export type Endpoint = ReturnType<typeof openCodeEndpoint>;
export const call = () => ({ signal: AbortSignal.timeout(8_000) });
const run = promisify(execFile);

type Delivery = { attempted: boolean; sent: boolean };
const deliveries = new AsyncLocalStorage<Delivery>();

/**
 * Runs a request and reports whether any byte of it can have reached OpenCode. `unsent` is true only when the checked
 * transport of {@link openCodeEndpoint} handled the request and every attempt ended before it wrote the request to a
 * connection: the listener or peer check failed, the connection was refused, or the deadline came first. A client
 * without that transport (a test double) never reports `unsent`, so its failures stay uncertain.
 */
export async function observeDelivery<T>(operation: () => Promise<T>): Promise<{ value: T } | { unsent: boolean }> {
  const delivery: Delivery = { attempted: false, sent: false };
  try { return { value: await deliveries.run(delivery, operation) }; }
  catch { return { unsent: delivery.attempted && !delivery.sent }; }
}

export class StartupListenerTableError extends ProbeTransportError {
  readonly reason: 'listener-table-timeout' | 'listener-table-failed';
  constructor(reason: StartupListenerTableError['reason']) {
    super(reason);
    this.reason = reason;
  }
}

export function openCodeEndpoint(port: number, pid: number, password: string, alive: () => boolean, starting = () => false) {
  const url = `http://127.0.0.1:${port}`;
  const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}`;
  const netstat = join(process.env.SystemRoot!, 'System32', 'netstat.exe');
  const table = async (signal?: AbortSignal) => {
    try {
      return (await run(netstat, ['-ano'], { encoding: 'utf8', windowsHide: true, timeout: 4_000, signal })).stdout;
    } catch (error) {
      if (!starting()) throw error;
      signal?.throwIfAborted();
      throw new StartupListenerTableError((error as { killed?: boolean }).killed ? 'listener-table-timeout' : 'listener-table-failed');
    }
  };
  const listeners = async (signal?: AbortSignal) => (await table(signal)).split(/\r?\n/).map((row) => row.trim().split(/\s+/))
    .filter(([protocol, , , state, owner]) => protocol === 'TCP' && state === 'LISTENING' && Number(owner) === pid)
    .map(([, local]) => local);
  const ownsListener = async (signal: AbortSignal) => {
    const owned = await listeners(signal);
    return alive() && owned.length === 1 && owned[0] === `127.0.0.1:${port}`;
  };
  // Checked connections are reused for reads or kept briefly unused as spares (see ownerCheckedFetch), so a turn does not
  // run netstat for every request.
  const guarded = ownerCheckedFetch(url, ownsListener, async (peer, signal) => {
    const connections = await table(signal);
    return alive() && ownsWindowsPeer(connections, pid, peer);
  }, () => {
    // Called immediately before the request is written to its checked connection.
    const delivery = deliveries.getStore();
    if (delivery) delivery.sent = true;
  }, () => starting() ? 5_000 : 750, { idleMs: 4_000 });
  const observed: typeof fetch = (input, init) => {
    const delivery = deliveries.getStore();
    if (delivery) delivery.attempted = true;
    return guarded(input, init);
  };
  const client = OpenCode.make({ baseUrl: url, fetch: observed, headers: { authorization } });
  return {
    client, listeners, prewarm: guarded.prewarm,
    async reloadLocations() {
      const response = await guarded(`${url}/api/location/reload`, { method: 'POST', headers: { authorization },
        signal: AbortSignal.timeout(30_000) });
      await response.body?.cancel();
      if (response.status !== 204) throw new Error('OpenCode could not reload its model configuration');
    },
    request: (path: '/api/info' | '/api/event', signal: AbortSignal, authenticated = true) =>
      guarded(`${url}${path}`, { headers: authenticated ? { authorization } : {}, signal }),
  };
}
