import { OpenCode } from '@opencode/client';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { ownerCheckedFetch, ownsWindowsPeer } from '../../../../scripts/phase0/probe-listeners.ts';
import { ProbeTransportError } from '../../../../scripts/phase0/probe-http.ts';

export type Endpoint = ReturnType<typeof openCodeEndpoint>;
export const call = () => ({ signal: AbortSignal.timeout(8_000) });
const run = promisify(execFile);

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
  }, undefined, () => starting() ? 5_000 : 750, { idleMs: 4_000 });
  const client = OpenCode.make({ baseUrl: url, fetch: guarded, headers: { authorization } });
  return {
    client, listeners, prewarm: guarded.prewarm,
    request: (path: '/api/info' | '/api/event', signal: AbortSignal, authenticated = true) =>
      guarded(`${url}${path}`, { headers: authenticated ? { authorization } : {}, signal }),
  };
}
