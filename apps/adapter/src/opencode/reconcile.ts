import type { OpenCodeClient } from '@opencode/client';
import { ProbeTransportError, sse, transportCause, until } from '../../../../scripts/phase0/probe-http.ts';
import { PeerOwnershipTimeout } from '../../../../scripts/phase0/probe-listeners.ts';
import { call } from './client.ts';
import type { Endpoint } from './client.ts';

export class TurnObservationUnavailable extends Error {}

function transientObservation(error: unknown) {
  const cause = transportCause(error);
  if (cause instanceof PeerOwnershipTimeout || cause instanceof ProbeTransportError && cause.message === 'Probe HTTP transport failed' ||
      cause instanceof DOMException && cause.name === 'TimeoutError') return true;
  const status = error instanceof Error && error.name === 'ClientError' && 'reason' in error && error.reason === 'UnexpectedStatus'
    ? (error.cause as { status?: number } | undefined)?.status : undefined;
  return status === 408 || status === 429 || status !== undefined && status >= 500;
}

export async function submissionCount(client: OpenCodeClient, sessionID: string, id: string, stop?: AbortSignal) {
  const timeout = call().signal;
  const signal = stop ? AbortSignal.any([stop, timeout]) : timeout;
  signal.throwIfAborted();
  const [inbox, messages] = await Promise.all([
    client.session.inbox.list({ sessionID }, { signal }),
    client.message.list({ sessionID, type: 'user', order: 'desc' }, { signal }),
  ]);
  return {
    inbox: inbox.filter((entry) => entry.id === id && entry.type === 'user').length,
    messages: messages.data.filter((message) => message.id === id && message.type === 'user').length,
  };
}

export async function waitForOutcome(client: OpenCodeClient, sessionID: string,
  onActivity?: (state: 'running' | 'awaiting_permission') => void, timeout = 105_000, stop?: AbortSignal,
  submissionID?: string) {
  let delivered = !submissionID;
  let unavailableSince: number | undefined;
  const observe = async (signal: AbortSignal) => {
    const permission = await client.permission.list({ sessionID }, { signal });
    if (permission.length) {
      onActivity?.('awaiting_permission');
      for (const request of permission) await client.permission.reply({ sessionID, requestID: request.id, decision: 'reject' }, { signal });
      onActivity?.('running');
    }
    if (!delivered && submissionID) {
      const { inbox, messages } = await submissionCount(client, sessionID, submissionID, signal);
      if (inbox || messages !== 1) return;
      delivered = true;
    }
    if ((await client.session.active({ signal }))[sessionID]) return;
    return (await client.session.get({ sessionID }, { signal })).outcome;
  };
  return until(async deadline => {
    const parent = stop ? AbortSignal.any([deadline, stop]) : deadline;
    const signal = AbortSignal.any([parent, AbortSignal.timeout(4_000)]);
    try {
      const result = await observe(signal);
      unavailableSince = undefined;
      return result;
    } catch (error) {
      parent.throwIfAborted();
      if (!transientObservation(error) && !signal.aborted) throw error;
      // This polls for the existing submission. A temporary read failure must not interrupt an active tool.
      unavailableSince ??= performance.now();
      if (performance.now() - unavailableSince >= 8_000) throw new TurnObservationUnavailable('OpenCode session observation unavailable', { cause: error });
    }
  }, timeout);
}

export async function* sessionEvents(endpoint: Endpoint, sessionID: string, signal: AbortSignal) {
  const response = await endpoint.request('/api/event', signal);
  if (!response.ok || !response.body) throw new Error('Event subscription failed');
  for await (const frame of sse(response.body, signal)) {
    const event = JSON.parse(frame) as { type: string; data?: { sessionID?: string } };
    if (event.type === 'server.connected' || event.data?.sessionID === sessionID) yield event.type;
  }
}
