import type { OpenCodeClient, SessionPromptInput } from '@opencode/client';
import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { transportCause, until } from '../../../../scripts/phase0/probe-http.ts';
import { PeerOwnershipTimeout } from '../../../../scripts/phase0/probe-listeners.ts';
import { call, observeDelivery } from './client.ts';
import { providerID } from './gateway.ts';
import { submissionCount } from './reconcile.ts';
import { brokerMcpName, nativeContractPermissions } from './permissions.ts';
import type { Permission } from './permissions.ts';

export type Agent = 'workbook' | 'inspector';
export const promptID = () => `msg_${randomBytes(16).toString('hex')}`;

export async function createSession(client: OpenCodeClient, directory: string, agent: Agent, alias: string, permissions?: Permission[],
  parent?: AbortSignal) {
  const { signal } = call();
  // A new connection's peer check can run out of time on a busy computer (two delegations starting together each run
  // their own). That happens before any request byte is sent, so no session exists yet and the request goes out again
  // on a connection checked anew. Every other failure stays terminal: a create that may have arrived is not repeated.
  const session = await withReadyPeer(active => client.session.create({
    title: `OEP ${permissions ? 'Web' : 'synthetic'} ${agent}`, location: { directory }, model: { id: alias, providerID }, agent,
    permissions: permissions ?? nativeContractPermissions(agent === 'workbook'),
  }, { signal: active }), parent ? AbortSignal.any([parent, signal]) : signal);
  validateSessionProfile(session, directory, agent, alias);
  return session.id;
}

export function validateSessionProfile(session: Awaited<ReturnType<OpenCodeClient['session']['get']>>,
  directory: string, agent: Agent, alias: string) {
  if (session.agent !== agent || session.location?.directory !== directory ||
      session.model?.id !== alias || session.model.providerID !== providerID) {
    throw new Error('Session profile mismatch');
  }
}

export function withReadyPeer<T>(operation: (signal: AbortSignal) => Promise<T>, signal: AbortSignal) {
  // A PeerOwnershipTimeout is raised before the guarded socket sends any request bytes.
  // Reconnect and verify its new peer. Uncertain submissions and other failures stay terminal.
  return until(async deadline => {
    const active = AbortSignal.any([deadline, signal]);
    active.throwIfAborted();
    try { return { result: await operation(active) }; }
    catch (error) {
      active.throwIfAborted();
      if (!(transportCause(error) instanceof PeerOwnershipTimeout)) throw error;
    }
  }, 8_000).then(({ result }) => result);
}

/**
 * Counts the durable submission once the turn has an outcome. Netstat-based peer checks can exceed their budget when the
 * computer is busy; that failure happens before any request bytes are sent, so the read is re-verified on a new socket
 * instead of turning a finished turn into an indeterminate one.
 */
export function settledSubmissionCount(client: OpenCodeClient, sessionID: string, id: string, signal: AbortSignal) {
  return withReadyPeer(active => submissionCount(client, sessionID, id, active), signal);
}

/** The newest assistant messages after a turn, read with the same peer re-verification as {@link settledSubmissionCount}. */
export async function latestMessages(client: OpenCodeClient, sessionID: string, submissionID?: string, stop?: AbortSignal) {
  const signal = stop ? AbortSignal.any([stop, call().signal]) : call().signal;
  const read = (cursor?: string) => withReadyPeer(active => client.message.list({ sessionID, order: 'desc', limit: 40, cursor },
    { signal: active }), signal);
  const page = await read();
  const data = page.data;
  let cursor = page.cursor?.next;
  const seen = new Set<string>();
  while (submissionID && cursor && !data.some(message => message.type === 'user' && message.id === submissionID)) {
    if (seen.has(cursor)) throw new Error('Repeated turn message cursor');
    seen.add(cursor);
    const next = await read(cursor);
    data.push(...next.data);
    cursor = next.cursor?.next;
  }
  return data;
}

export async function awaitBrokerReady(client: Pick<OpenCodeClient, 'mcp'>, directory: string, signal: AbortSignal) {
  // OpenCode registers and connects MCP servers asynchronously for each location.
  await until(async (deadline) => {
    const requestSignal = AbortSignal.any([deadline, signal]);
    requestSignal.throwIfAborted();
    const { data, location } = await withReadyPeer(active => client.mcp.list({ location: { directory } }, { signal: active }), requestSignal);
    if (location.directory !== directory) throw new Error('Broker location mismatch');
    const status = data.find(({ name }) => name === brokerMcpName)?.status.status;
    if (status === 'connected') return true;
    if (status !== undefined && status !== 'pending') throw new Error('Tool broker unavailable');
  });
}

/**
 * Submits a turn's message once. `unsent` means no byte of the submission left this process, so OpenCode cannot have
 * it and the turn is over as not sent. `indeterminate` means the request may have arrived: its outcome is reconciled
 * against OpenCode's inbox and transcript and the message is never sent again by OEP.
 *
 * `giveUp` ends the wait for OpenCode's answer early (the owner's Stop of the turn). The request is given up like one
 * whose time ran out, and the same two answers apply: `unsent` if nothing was written, `indeterminate` otherwise.
 */
export async function submitOnce(client: OpenCodeClient, input: SessionPromptInput & { id: string }, giveUp?: AbortSignal) {
  const { sessionID, id } = input;
  const limit = () => giveUp ? AbortSignal.any([call().signal, giveUp]) : call().signal;
  const over = new Promise<undefined>(resolve => {
    if (giveUp?.aborted) resolve(undefined);
    else giveUp?.addEventListener('abort', () => resolve(undefined), { once: true });
  });
  const submission = observeDelivery(() => withReadyPeer(active => client.session.prompt(input, { signal: active }), limit()));
  // The request ends with `giveUp` and then says whether it was written. A request that does not even end then (a
  // suspended OpenCode accepts the connection and answers nothing) must not outlast it: its admission is uncertain.
  const attempt = await Promise.race([submission, over.then(() =>
    Promise.race([submission, delay(250, { unsent: false as const }, { ref: false })]))]);
  if ('value' in attempt) {
    if (attempt.value.id === id && attempt.value.sessionID === sessionID) return 'accepted' as const;
  } else if (attempt.unsent) return 'unsent' as const;
  if (giveUp?.aborted) return 'indeterminate' as const;
  // Otherwise the server might already have committed the admission before the response was lost.
  try {
    const { inbox, messages } = await submissionCount(client, sessionID, id, giveUp);
    if (messages === 1 || inbox === 1 && messages === 0) return 'reconciled' as const;
  } catch {
    // A later operator can reconcile the preserved upstream identifiers.
  }
  return 'indeterminate' as const;
}

export async function assistantMessages(client: OpenCodeClient, sessionID: string) {
  const messages = await client.message.list({ sessionID, type: 'assistant', order: 'asc' }, call());
  return messages.data.filter((message) => message.type === 'assistant');
}
