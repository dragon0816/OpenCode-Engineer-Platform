import { readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { once } from 'node:events';
import { Agent, request as sendRequest } from 'node:http';
import { createConnection, type Socket } from 'node:net';
import { Readable } from 'node:stream';
import { isConnectionError, ProbeDeadlineError, ProbeTransportError, until } from './probe-http.ts';

type Listener = { family: 4 | 6; address: string; port: number };

export function parseListeners(table: string, family: 4 | 6, owned: Set<string>): Listener[] {
  return table.trim().split('\n').slice(1).flatMap((line) => {
    const fields = line.trim().split(/\s+/);
    if (fields[3] !== '0A' || !owned.has(fields[9])) return [];
    const [address, port] = fields[1].split(':');
    return [{ family, address, port: Number.parseInt(port, 16) }];
  });
}

function socketInodes(pid: number) {
  const sockets = new Set<string>();
  for (const name of readdirSync(`/proc/${pid}/fd`)) {
    try {
      const inode = /^socket:\[(\d+)\]$/.exec(readlinkSync(`/proc/${pid}/fd/${name}`));
      if (inode) sockets.add(inode[1]);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return sockets;
}

export function processListeners(pid: number): Listener[] {
  const sockets = socketInodes(pid);
  return [
    ...parseListeners(readFileSync(`/proc/${pid}/net/tcp`, 'utf8'), 4, sockets),
    ...parseListeners(readFileSync(`/proc/${pid}/net/tcp6`, 'utf8'), 6, sockets),
  ];
}

export function onlyExpectedListener(listeners: Listener[], port: number): boolean {
  return listeners.length === 1 && listeners[0].family === 4 && listeners[0].address === '0100007F' && listeners[0].port === port;
}

export type PeerTuple = { serverPort: number; clientPort: number };

export class PeerOwnershipTimeout extends ProbeTransportError {
  constructor() { super('OpenCode peer ownership not verified'); }
}

export class ListenerOwnershipUnverified extends ProbeTransportError {
  constructor() { super('OpenCode listener ownership not verified'); }
}

export function ownsLinuxPeer(pid: number, { serverPort, clientPort }: PeerTuple): boolean {
  const socket = (port: number) => `0100007F:${port.toString(16).padStart(4, '0').toUpperCase()}`;
  const owned = socketInodes(pid);
  return readFileSync(`/proc/${pid}/net/tcp`, 'utf8').split('\n').some((line) => {
    const [, local, remote, state, , , , , , inode] = line.trim().split(/\s+/);
    return local === socket(serverPort) && remote === socket(clientPort) && state === '01' && owned.has(inode);
  });
}

export function ownsWindowsPeer(output: string, pid: number, { serverPort, clientPort }: PeerTuple): boolean {
  return output.split(/\r?\n/).some((line) => {
    const [protocol, local, remote, state, owner] = line.trim().split(/\s+/);
    return protocol === 'TCP' && local === `127.0.0.1:${serverPort}` && remote === `127.0.0.1:${clientPort}` &&
      state === 'ESTABLISHED' && Number(owner) === pid;
  });
}

// Wakes deferred accepts: a single HTTP-tolerated empty line, sent before any headers or credentials.
const wake = '\r\n';

class StaleConnection extends ProbeTransportError {}

export type OwnerCheckedFetch = typeof fetch & {
  /** Checks one new connection ahead of time, so the next request does not wait for the check. No-op without `reuse`. */
  prewarm(signal?: AbortSignal): Promise<void>;
};

/**
 * Fetch for the local OpenCode server that sends request bytes only on a connection whose server end belongs to the
 * expected process. Each new connection is checked (listener, then peer) before any headers or credentials are sent.
 * With `reuse`, a connection is not checked again once it passed: the peer of an established TCP connection cannot
 * change. Read-only requests (GET, HEAD) may then run on an idle keep-alive connection. Other requests run only on a
 * connection that never carried a request (checked for this request, or checked moments earlier and kept as a spare),
 * so a keep-alive connection the server is closing can never make a submission's delivery uncertain.
 */
export function ownerCheckedFetch(origin: string, ownsListener: (signal: AbortSignal) => boolean | Promise<boolean>,
  ownsPeer: (peer: PeerTuple, signal: AbortSignal) => boolean | Promise<boolean>,
  beforeSend?: (request: Request, body: Buffer) => void, peerTimeoutMs = () => 750, reuse?: { idleMs: number }): OwnerCheckedFetch {
  const pool = reuse && new Agent({ keepAlive: true, maxFreeSockets: 8, timeout: reuse.idleMs, scheduling: 'lifo' });
  // Checked connections that never carried a request. The pool takes these and never opens a connection of its own.
  const spares: Socket[] = [];
  const usable = (socket: Socket) => !socket.destroyed && socket.writable;
  const takeSpare = () => {
    for (let socket = spares.pop(); socket; socket = spares.pop()) {
      if (usable(socket)) { socket.ref(); return socket; }
    }
  };
  const keepSpare = (socket: Socket) => {
    if (!reuse || spares.length >= 4 || !usable(socket)) { socket.destroy(); return; }
    spares.push(socket);
    const drop = () => {
      const index = spares.indexOf(socket);
      if (index < 0) return;
      spares.splice(index, 1);
      socket.destroy();
    };
    setTimeout(drop, reuse.idleMs).unref();
    socket.once('close', drop);
    socket.unref();
  };
  if (pool) pool.createConnection = () => {
    const socket = takeSpare();
    if (!socket) throw new ProbeTransportError();
    return socket;
  };

  async function connect(serverPort: number, signal: AbortSignal) {
    const socket = createConnection({ host: '127.0.0.1', port: serverPort, family: 4 });
    let socketError: Error | undefined;
    socket.on('error', (error) => { socketError = error; });
    const verifySocket = () => {
      if (socketError) throw isConnectionError(socketError) ? new ProbeTransportError() : socketError;
      if (socket.destroyed) throw new ProbeTransportError();
    };
    try {
      try { await once(socket, 'connect', { signal }); }
      catch (error) {
        if (error instanceof Error && error.name === 'AbortError' && error.cause === signal.reason) signal.throwIfAborted();
        if (isConnectionError(error)) throw new ProbeTransportError();
        throw error;
      }
      const clientPort = socket.localPort;
      if (socket.remoteAddress !== '127.0.0.1' || socket.remotePort !== serverPort || !clientPort) throw new ProbeTransportError();
      socket.write(wake);
      try {
        await until(async (deadline) => {
          signal.throwIfAborted();
          verifySocket();
          try { return await ownsPeer({ serverPort, clientPort }, AbortSignal.any([deadline, signal])) ? true : undefined; }
          catch (error) {
            signal.throwIfAborted();
            deadline.throwIfAborted();
            throw error;
          }
        }, peerTimeoutMs());
      } catch (error) {
        if (error instanceof ProbeDeadlineError) {
          signal.throwIfAborted();
          throw new PeerOwnershipTimeout();
        }
        throw error;
      }
      signal.throwIfAborted();
      verifySocket();
      return socket;
    } catch (error) {
      socket.destroy();
      throw error;
    }
  }

  function send(url: URL, request: Request, body: Buffer, signal: AbortSignal, agent: Agent, checkedNow?: Socket) {
    beforeSend?.(request, body);
    return new Promise<Response>((resolve, reject) => {
      const outgoing = sendRequest(url, { agent, method: request.method, signal, headers: Object.fromEntries(request.headers) });
      outgoing.once('error', (error) => {
        if (error.name === 'AbortError' && error.cause === signal.reason) reject(signal.reason);
        // A read on an earlier connection that the server closed meanwhile fails before any response: it is retried on a
        // connection checked now. Reads are the only requests that run on such connections.
        else if (agent === pool && outgoing.socket !== checkedNow && isConnectionError(error)) reject(new StaleConnection());
        else reject(isConnectionError(error) ? new ProbeTransportError() : error);
      });
      outgoing.once('response', (incoming) => {
        const status = incoming.statusCode ?? 502;
        if (status >= 300 && status < 400 && incoming.headers.location) {
          incoming.destroy();
          reject(new ProbeTransportError('OpenCode redirect refused'));
          return;
        }
        const stream = request.method === 'HEAD' || [204, 205, 304].includes(status) ? null : Readable.toWeb(incoming) as ReadableStream<Uint8Array>;
        if (!stream) incoming.resume();
        const headers = new Headers();
        for (let index = 0; index < incoming.rawHeaders.length; index += 2) headers.append(incoming.rawHeaders[index], incoming.rawHeaders[index + 1]);
        resolve(new Response(stream, { status, headers }));
      });
      outgoing.end(body.length ? body : undefined);
    });
  }

  const checkedConnection = async (serverPort: number, signal: AbortSignal) => {
    if (!await ownsListener(signal)) throw new ListenerOwnershipUnverified();
    return connect(serverPort, signal);
  };

  const guarded = async (input: string | URL | Request, options?: RequestInit) => {
    const request = new Request(input, options);
    const signal = request.signal;
    signal.throwIfAborted();
    const url = new URL(request.url);
    const serverPort = Number(url.port);
    if (url.origin !== origin || url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !serverPort) throw new ListenerOwnershipUnverified();
    if (pool && (request.method === 'GET' || request.method === 'HEAD')) {
      const body = Buffer.from(await request.arrayBuffer());
      signal.throwIfAborted();
      const idle = pool.freeSockets[pool.getName({ host: '127.0.0.1', port: serverPort })]?.some(usable) || spares.some(usable);
      if (idle) {
        try { return await send(url, request, body, signal, pool); }
        catch (error) { if (!(error instanceof StaleConnection)) throw error; }
      }
      const socket = await checkedConnection(serverPort, signal);
      // The pool takes this connection in the same tick unless another one became free meanwhile; then it stays a spare.
      spares.push(socket);
      try { return await send(url, request, body, signal, pool, socket); }
      finally {
        const unused = spares.indexOf(socket);
        if (unused >= 0) { spares.splice(unused, 1); keepSpare(socket); }
      }
    }
    let socket = takeSpare();
    if (!socket && !await ownsListener(signal)) throw new ListenerOwnershipUnverified();
    const body = Buffer.from(await request.arrayBuffer());
    signal.throwIfAborted();
    socket ??= await connect(serverPort, signal);
    try {
      const agent = new Agent({ keepAlive: false });
      // The agent receives the already-connected socket. It cannot open a replacement connection.
      const connection = socket;
      agent.createConnection = () => connection;
      return await send(url, request, body, signal, agent);
    } catch (error) {
      socket.destroy();
      throw error;
    }
  };
  return Object.assign(guarded, {
    async prewarm(signal = AbortSignal.timeout(5_000)) {
      if (!pool || spares.some(usable)) return;
      keepSpare(await checkedConnection(Number(new URL(origin).port), signal));
    },
  });
}
