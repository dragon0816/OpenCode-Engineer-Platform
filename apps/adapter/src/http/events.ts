import type { ServerResponse } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { sse } from '../../../../scripts/phase0/probe-http.ts';
import type { Endpoint } from '../opencode/client.ts';

const activity = new Map([
  ['session.execution.started', 'working'], ['session.execution.succeeded', 'finished'],
  ['session.execution.failed', 'failed'], ['session.execution.interrupted', 'interrupted'],
  ['session.step.first-token', 'responding'], ['session.text.delta', 'refresh'], ['session.text.ended', 'refresh'],
  ['session.tool.input.started', 'tool-started'], ['session.tool.called', 'tool-running'],
  ['session.tool.success', 'tool-completed'], ['session.tool.failed', 'tool-failed'],
  ['session.retry.scheduled', 'recovering'], ['permission.asked', 'permission'],
  ['session.message.content.updated', 'refresh'],
]);

const cardKinds = new Set(['working', 'responding', 'recovering', 'permission', 'finished', 'failed', 'interrupted']);
type ActivityCard = { id: string; kind: string; createdAt: number };
export type HarnessActivity = { kind: string; at: number; toolId?: string; tool?: string };

const toolNames = new Set(['write', 'edit', 'read']);

export class WebEvents {
  private readonly subscribers = new Map<ServerResponse, string>();
  private readonly projectSubscribers = new Map<ServerResponse, () => boolean>();
  private readonly lineageSubscribers = new Set<ServerResponse>();
  private readonly harness = new Map<string, (event: HarnessActivity) => void>();
  private readonly history = new Map<string, Map<string, ActivityCard>>();
  private readonly stop = new AbortController();
  private readonly work: Promise<void>;
  private readonly heartbeats: NodeJS.Timeout;

  constructor(upstream: Endpoint, publicSessionID: (upstream: string) => string | undefined) {
    this.heartbeats = setInterval(() => {
      for (const response of this.subscribers.keys()) this.write(response, ': heartbeat\n\n');
      for (const [response, valid] of this.projectSubscribers) {
        if (valid()) this.write(response, ': heartbeat\n\n');
        else response.end();
      }
    }, 10_000);
    this.heartbeats.unref();
    this.work = this.subscribe(upstream, publicSessionID);
  }

  private write(response: ServerResponse, frame: string) {
    if (response.destroyed || response.writableEnded) return;
    if (!response.write(frame)) response.destroy();
  }

  add(response: ServerResponse, sessionID: string) {
    response.writeHead(200, { 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no' });
    this.subscribers.set(response, sessionID);
    response.once('close', () => this.subscribers.delete(response));
    this.write(response, 'retry: 500\nevent: activity\ndata: {"kind":"refresh"}\n\n');
  }

  addProject(response: ServerResponse, valid: () => boolean, stop: () => void) {
    if (this.stop.signal.aborted || response.destroyed || !valid()) { stop(); response.end(); return; }
    this.projectSubscribers.set(response, valid);
    response.once('close', () => { this.projectSubscribers.delete(response); stop(); });
    response.writeHead(200, { 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no' });
    this.projectChanged(response);
  }

  projectChanged(response: ServerResponse) {
    const valid = this.projectSubscribers.get(response);
    if (valid?.()) this.write(response, 'data: {}\n\n');
    else if (valid) response.end();
  }

  addLineage(response: ServerResponse, valid: () => boolean) {
    this.addProject(response, valid, () => this.lineageSubscribers.delete(response));
    if (this.projectSubscribers.has(response)) this.lineageSubscribers.add(response);
  }

  notify(sessionID?: string, kind = 'refresh', tool?: string) {
    const frame = `event: activity\ndata: ${JSON.stringify({ kind, tool })}\n\n`;
    for (const [response, id] of this.subscribers) {
      if (!sessionID || id === sessionID) this.write(response, frame);
    }
    if (kind === 'delegation') for (const response of this.lineageSubscribers) this.projectChanged(response);
  }

  cards(sessionID: string) { return [...(this.history.get(sessionID)?.values() ?? [])]; }

  watchHarness(upstreamID: string, listener: (event: HarnessActivity) => void) {
    this.harness.set(upstreamID, listener);
    return () => { if (this.harness.get(upstreamID) === listener) this.harness.delete(upstreamID); };
  }

  forget(sessionID: string) { this.history.delete(sessionID); }

  private record(sessionID: string, card: ActivityCard) {
    const cards = this.history.get(sessionID) ?? new Map<string, ActivityCard>();
    cards.set(card.id, card);
    if (cards.size > 60) {
      const oldest = cards.keys().next();
      if (!oldest.done) cards.delete(oldest.value);
    }
    this.history.set(sessionID, cards);
  }

  async close() {
    this.stop.abort();
    clearInterval(this.heartbeats);
    for (const response of this.subscribers.keys()) response.end();
    for (const response of this.projectSubscribers.keys()) response.end();
    await this.work;
  }

  private async subscribe(upstream: Endpoint, publicSessionID: (upstream: string) => string | undefined) {
    const { signal } = this.stop;
    while (!signal.aborted) {
      const connect = new AbortController();
      const connection = AbortSignal.any([signal, connect.signal]);
      const deadline = setTimeout(() => connect.abort(), 4_000);
      try {
        const response = await upstream.request('/api/event', connection);
        if (!response.ok || !response.body) {
          await response.body?.cancel();
          throw new Error('Upstream event subscription failed');
        }
        for await (const frame of sse(response.body, connection)) {
          const event = JSON.parse(frame) as { id?: string; created?: number; type: string;
            data?: { sessionID?: string; name?: string; id?: string; assistantMessageID?: string } };
          if (event.type === 'server.connected') {
            clearTimeout(deadline);
            this.notify();
          }
          const kind = activity.get(event.type);
          const sessionID = event.data?.sessionID && publicSessionID(event.data.sessionID);
          const tool = event.data?.name;
          const observer = event.data?.sessionID && this.harness.get(event.data.sessionID);
          const progressKind = event.type === 'session.text.started' ? 'responding' :
            kind === 'responding' ? undefined : kind;
          if (observer && progressKind && typeof event.created === 'number' && Number.isFinite(event.created)) {
            const { id, assistantMessageID } = event.data!;
            try { observer({ kind: progressKind, at: event.created,
              toolId: typeof id === 'string' && typeof assistantMessageID === 'string' ? JSON.stringify([assistantMessageID, id]) : undefined,
              tool }); }
            catch { /* Channel activity cannot interrupt the shared event stream. */ }
          }
          if (sessionID && kind) {
            if (event.id && event.created && cardKinds.has(kind)) this.record(sessionID, {
              id: event.id, kind, createdAt: event.created,
            });
            this.notify(sessionID, kind, tool && toolNames.has(tool) ? tool : undefined);
          }
        }
      } catch { /* Reconnect and have clients reread the durable projection. */ }
      finally { clearTimeout(deadline); connect.abort(); }
      if (!signal.aborted) this.notify();
      await delay(500, undefined, { signal }).catch(() => undefined);
    }
  }
}
