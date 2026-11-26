import { parentPort, workerData } from 'node:worker_threads';

export type DebuggerRequest = { id: number; payload: string; timeoutMs?: number } | { cancel: number };
export type DebuggerResponse = { type: 'open' | 'error' | 'close' } |
  { type: 'reply'; id: number; result?: unknown; failure?: 'protocol' | 'timeout' };

const port = parentPort!;
const socket = new WebSocket(workerData as string);
const pending = new Map<number, ReturnType<typeof setTimeout> | undefined>();
const post = (message: DebuggerResponse) => port.postMessage(message);
const forget = (id: number) => {
  clearTimeout(pending.get(id));
  pending.delete(id);
};

socket.addEventListener('open', () => post({ type: 'open' }));
socket.addEventListener('error', () => post({ type: 'error' }));
socket.addEventListener('close', () => {
  for (const id of pending.keys()) forget(id);
  post({ type: 'close' });
});
socket.addEventListener('message', ({ data }) => {
  const { id, result, error } = JSON.parse(String(data));
  if (!pending.has(id)) return;
  forget(id);
  post({ type: 'reply', id, result, failure: error ? 'protocol' : undefined });
});

port.on('message', (request: DebuggerRequest) => {
  if ('cancel' in request) {
    forget(request.cancel);
    return;
  }
  const { id, payload, timeoutMs } = request;
  const timeout = timeoutMs === undefined ? undefined : setTimeout(() => {
    forget(id);
    post({ type: 'reply', id, failure: 'timeout' });
  }, timeoutMs);
  pending.set(id, timeout);
  try { socket.send(payload); }
  catch {
    forget(id);
    post({ type: 'reply', id, failure: 'protocol' });
  }
});
