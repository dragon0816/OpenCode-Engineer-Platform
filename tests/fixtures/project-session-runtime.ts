import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { brokerMcpName, type Permission } from '../../apps/adapter/src/opencode/permissions.ts';
import { transportField } from '../../apps/adapter/src/opencode/tool-transport.ts';
import type { TurnBoundary } from '../../apps/adapter/src/opencode/turn-limits.ts';
import { skillDiscovery } from '../../apps/adapter/src/runs/capability-library.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';

type Location = { directory: string };
type Session = { id: string; location: Location; agent: string; model: { id: string; providerID: string };
  permissions: Permission[]; messages: Message[]; outcome?: 'succeeded' | 'failed' };
type Message = { id: string; type: 'user'; text: string } | { id: string; type: 'assistant'; content: object[] };
type Script = (text: string, tools: readonly string[], invoke: (name: string, args: Record<string, unknown>) => Promise<unknown>,
  guidance: string) => Promise<string>;

// Keep the workload and ticket broker real. Replace only the OpenCode session transport,
// whose Windows peer verification has its own native acceptance gate.
export function projectSessionTransport(runtime: Runtime, file: string, script: Script): Runtime {
  const sessions = new Map<string, Session>(existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : []);
  const active = new Set<string>();
  const save = () => writeFileSync(file, JSON.stringify([...sessions]));
  const lookup = (id: string) => {
    const session = sessions.get(id);
    assert.ok(session, 'Expected a synthetic upstream session');
    return session;
  };
  let boundary: TurnBoundary | undefined;
  let calls = 0;
  const client = {
    session: {
      create: async (input: Omit<Session, 'id' | 'messages'>) => {
        const session = { ...input, id: 'ses_' + randomUUID(), messages: [] };
        sessions.set(session.id, session);
        save();
        return session;
      },
      get: async ({ sessionID }: { sessionID: string }) => lookup(sessionID),
      update: async ({ sessionID, permissions }: { sessionID: string; permissions: Permission[] }) => {
        lookup(sessionID).permissions = permissions;
      },
      prompt: async ({ sessionID, id, text }: { sessionID: string; id: string; text: string }) => {
        const session = lookup(sessionID);
        const turn = boundary;
        const scope = turn?.scope;
        assert.ok(turn && scope);
        assert.ok(scope.live());
        assert.deepEqual(scope.permissions, session.permissions);
        session.messages.unshift({ id, type: 'user', text });
        active.add(sessionID);
        const parts: object[] = [];
        const invoke = async (name: string, args: Record<string, unknown>) => {
          assert.ok(scope.issue && runtime.toolTickets);
          turn.addTools?.(1);
          const id = randomUUID();
          const token = scope.issue(name, id, args);
          const grant = runtime.toolTickets.consume(name, { ...args, [transportField]: token });
          const result = await grant.invoke!(name, grant.args, grant.signal);
          grant.assertCurrent();
          parts.push({ type: 'tool', id, name, time: { created: Date.now(), completed: Date.now() },
            state: { status: 'completed', input: args, content: [{ type: 'text', text: JSON.stringify(result) }] } });
          turn.beforeRequest?.();
          return result;
        };
        void (async () => {
          try {
            turn.beforeRequest?.();
            const answer = await script(text, scope.permissions.filter(({ effect }) => effect === 'allow').map(({ action }) => action),
              invoke, turn.toolGuidance ?? '');
            session.messages.unshift({ id: 'msg_' + randomUUID(), type: 'assistant', content: [...parts, { type: 'text', text: answer }] });
            calls++;
            session.outcome = 'succeeded';
          } catch (error) {
            console.error('Synthetic project turn failed:', error);
            session.outcome = 'failed';
          } finally {
            active.delete(sessionID);
            save();
          }
        })();
        return { id, sessionID };
      },
      active: async () => Object.fromEntries([...active].map(id => [id, true])),
      inbox: { list: async () => [] },
      interrupt: async () => {},
    },
    message: { list: async ({ sessionID, type, limit }: { sessionID: string; type?: string; limit?: number }) =>
      ({ data: lookup(sessionID).messages.filter(message => !type || message.type === type).slice(0, limit ?? 100) }) },
    permission: { list: async () => [] },
    mcp: { list: async ({ location }: { location: Location }) => ({ location, data: [{ name: brokerMcpName, status: { status: 'connected' } }] }) },
    skill: { list: async ({ location }: { location: Location }) => {
      const folder = join(location.directory, skillDiscovery);
      return { data: existsSync(folder) ? readdirSync(folder).map(id => ({ id })) : [] };
    } },
  } as unknown as Runtime['client'];
  return { ...runtime, client, setTurnBoundary: next => { boundary = next; },
    gatewayCursor: () => calls, gatewaySince: cursor => cursor < calls
      ? [{ request: calls, status: 200, upstreamStatus: 200, elapsedMs: 1, output: 'text' }] : [] };
}
