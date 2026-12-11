// A per-request limit on how long a request body may take to arrive (DECISIONS 2026-12-11). Node's server-level
// requestTimeout covers every request on the listener and cannot be lifted for one route, so a 512 MiB agent plugin
// upload over a slow link was answered 408 after 30 s. The listener keeps a generous server-level ceiling instead and
// arms this deadline on every request; only a route that streams a large body, after it has checked the session,
// lifts it for its own request.
import type { IncomingMessage, ServerResponse } from 'node:http';

const lifts = new WeakMap<IncomingMessage, () => void>();
const timeoutResponse = 'HTTP/1.1 408 Request Timeout\r\nConnection: close\r\nContent-Length: 0\r\n\r\n';

/**
 * Answers 408 and closes the connection when the request's body has not fully arrived `ms` after its headers, as Node's
 * requestTimeout does. A request whose body is complete (or that has none) is never affected.
 */
export function armBodyDeadline(request: IncomingMessage, response: ServerResponse, ms: number) {
  const timer = setTimeout(() => {
    lifts.delete(request);
    if (request.complete) return;
    const socket = request.socket;
    if (socket.writable && !response.headersSent) socket.write(timeoutResponse);
    socket.destroy();
  }, ms);
  timer.unref();
  const clear = () => {
    clearTimeout(timer);
    lifts.delete(request);
  };
  lifts.set(request, clear);
  // Not on the response's close: a keep-alive response ends before an unread body has arrived, and clearing then
  // left a socket that trickles its body open forever. The request ends or closes once its body is in or the socket goes.
  request.once('end', clear);
  request.once('close', clear);
}

/** Lifts the body deadline for a request that streams a large body; the listener's own ceiling still applies. */
export function liftBodyDeadline(request: IncomingMessage) {
  lifts.get(request)?.();
}
