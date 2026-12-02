import { Ajv } from 'ajv';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { sendRemoteMcp, statelessMcpVersion } from '../../../../scripts/windows/custom-mcp-remote.mjs';
import { assistantMcpPaused, customMcpName, customMcpTool, oauthBinding, oauthMcpTool, validateCustomRemoteMcp } from '../runs/custom-mcp.ts';
import type { CustomMcp, CustomRemoteMcp, CustomStdioMcp } from '../runs/custom-mcp.ts';
import { readCustomMcpCredentials, type CredentialEnvironment } from '../runs/custom-mcp-credentials.ts';
import { projects } from '../runs/web-store.ts';
import type { ProjectID } from '../runs/web-store.ts';
import { containsTransport, objectRecord, stripTransport, transportField } from './tool-transport.ts';
import type { ToolValidator } from './tool-tickets.ts';
import type { McpOAuth } from './mcp-oauth.ts';
import { WebMessageError } from '../http/errors.ts';
import { sameMcpFingerprint, sameStdioCommand } from '../runs/mcp-trust.ts';
import type { startCustomMcpBridge } from '../../../launcher/src/custom-mcp-bridge.ts';

export type RemoteMcpTransport = typeof sendRemoteMcp;
type RemoteStatus = 'connected' | 'failed' | 'needs_auth';
const openCodeTimeoutFloor = 80_000;
type Tool = { name: string; description: string; inputSchema: Record<string, unknown>; validate: ToolValidator };
type Connected = {
  definition: CustomMcp; tools: (Tool & { upstreamName: string })[];
  bridge?: Awaited<ReturnType<typeof startCustomMcpBridge>>;
  call: (name: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>;
};

const prohibited = /^(?:meta|role|agent(id)?|workspace(id|root)?|context(id)?|session(id)?|origin|run(id)?|model|root|credential(s)?|api(key|token)|access(token|key)|authorization|password|cookie|secret|token|proto|constructor|prototype)$/i;
const localPath = /(?:\b[a-z]:[\\/]|\\\\[^\\\s]|\bfile:\/)/i;

function safeValue(value: unknown, depth = 0): boolean {
  if (depth > 24) return false;
  if (typeof value === 'string') return !localPath.test(value);
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.every((item) => safeValue(item, depth + 1));
  return Object.entries(objectRecord(value) ?? {}).every(([key, item]) =>
    !prohibited.test(key.replace(/[-_]/g, '')) && safeValue(key, depth + 1) && safeValue(item, depth + 1));
}

function safeSchema(value: unknown, depth = 0): boolean {
  if (depth > 24) return false;
  if (Array.isArray(value)) return value.every((item) => safeSchema(item, depth + 1));
  return Object.entries(objectRecord(value) ?? {}).every(([key, item]) =>
    // Bound the work performed on model-supplied data. In particular, avoid server-supplied regex engines or recursion.
    !['pattern', 'patternProperties', '$ref', '$dynamicRef', '$recursiveRef', 'uniqueItems', '__proto__'].includes(key) &&
    safeSchema(item, depth + 1));
}

function redact(value: unknown, secrets: readonly string[], gatewayRedact: (value: string) => string): unknown {
  if (typeof value === 'string') return secrets.reduce((text, secret) => text.replaceAll(secret, '[已隱藏]'), gatewayRedact(value));
  if (Array.isArray(value)) return value.map((item) => redact(item, secrets, gatewayRedact));
  const record = objectRecord(value);
  if (!record) return value;
  return Object.fromEntries(Object.entries(record).map(([key, item]) =>
    [redact(key, secrets, gatewayRedact), redact(item, secrets, gatewayRedact)]));
}

type Send = (method: string, phase: keyof CustomRemoteMcp['timeouts'], id?: number, params?: unknown,
  stop?: AbortSignal, secrets?: Set<string>) => Promise<unknown>;

async function initializeCatalog(send: Send, secrets: Set<string>, signal?: AbortSignal) {
  const protocol = objectRecord(await send('initialize', 'startup', 1, { protocolVersion: '2025-06-18', capabilities: {},
    clientInfo: { name: 'OEP assistant broker', version: '1' } }, signal, secrets))?.protocolVersion;
  if (!['2025-11-25', '2025-06-18', '2025-03-26'].some((version) => version === protocol)) throw new Error('Unsupported MCP protocol');
  await send('notifications/initialized', 'startup', undefined, undefined, signal, secrets);
}

function remoteSender(definition: CustomRemoteMcp, headers: Record<string, string>, transport: RemoteMcpTransport, oauth?: McpOAuth) {
  const session: { id?: string; version?: string } = {};
  const send: Send = async (method, phase, id, params, stop, secrets = new Set()) => {
    const timeout = AbortSignal.timeout(phase === 'execution' ? definition.timeouts.execution : Math.min(definition.timeouts[phase], 8_000));
    const signal = stop ? AbortSignal.any([stop, timeout]) : timeout;
    signal.throwIfAborted();
    const message = { jsonrpc: '2.0' as const, id, method, params };
    if (definition.oauth && !oauth) throw new WebMessageError('mcp-oauth-login-required');
    const reply = definition.oauth ? await oauth!.send(definition, message, session, signal, secrets, transport)
      : await transport(definition, message, session, headers, signal);
    if (id !== undefined && (!reply || reply.error !== undefined)) {
      throw Object.assign(new Error('Remote tool unavailable'), { rpcCode: objectRecord(reply?.error)?.code });
    }
    return reply?.result;
  };
  return { send, async catalog(secrets: Set<string>) {
    const list = async () => {
      const catalog = objectRecord(await send('tools/list', 'catalog', 2, {}, undefined, secrets));
      if (!Array.isArray(catalog?.tools)) throw new Error('Remote catalog unavailable');
      return catalog.tools.slice(0, 50);
    };
    if (definition.oauth) {
      session.version = statelessMcpVersion;
      try { return await list(); }
      catch (error) {
        const failure = objectRecord(error);
        if (failure?.status !== 400 && ![-32022, -32600, -32601].some((code) => code === failure?.rpcCode)) throw error;
        delete session.version;
      }
    }
    await initializeCatalog(send, secrets);
    return list();
  } };
}

function remoteCredentials(definition: CustomRemoteMcp, read: CredentialEnvironment['readCredentials']) {
  const stored = read(definition.environment.map(({ reference }) => reference));
  const headers: Record<string, string> = {};
  const secrets = new Set<string>();
  for (const { name, reference } of definition.environment) {
    const value = stored[reference] || process.env[reference];
    if (!value) throw new WebMessageError('mcp-probe-auth');
    headers[name] = value;
    secrets.add(value);
    const payload = /^(?:Bearer|Basic)\s+(\S+)$/i.exec(value)?.[1];
    if (payload) secrets.add(payload);
  }
  return { headers, secrets };
}

export async function probeRemoteMcp(definition: CustomRemoteMcp, gatewayRedact: (value: string) => string,
  read: CredentialEnvironment['readCredentials'] = readCustomMcpCredentials, oauth?: McpOAuth) {
  const { headers, secrets } = remoteCredentials(definition, read);
  const catalog = await remoteSender(definition, headers, sendRemoteMcp, oauth).catalog(secrets);
  const hidden = [...secrets];
  return catalog.flatMap((tool) => {
    const entry = objectRecord(tool);
    if (typeof entry?.name !== 'string' || redact(entry.name, hidden, gatewayRedact) !== entry.name) return [];
    return [{ name: entry.name.replace(/[\x00-\x1f\x7f]/g, '').slice(0, 120), description: typeof entry.description === 'string'
      ? String(redact(entry.description, hidden, gatewayRedact)).replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 300) : '' }];
  });
}

export function probeOAuthMcp(definition: CustomRemoteMcp, oauth: McpOAuth, gatewayRedact: (value: string) => string) {
  return probeRemoteMcp(definition, gatewayRedact, undefined, oauth);
}

export function remoteMcpProbeError(error: unknown) {
  if (error instanceof WebMessageError) return error.detail.code;
  if (error instanceof Error) {
    if (error.name === 'TimeoutError' || error.message === 'timeout') return 'mcp-probe-timeout';
    if (error.message === 'tls') return 'mcp-probe-tls';
    if (error.message === 'url') return 'mcp-probe-url';
    if (error.message === 'auth') return 'mcp-probe-auth';
  }
  return 'mcp-probe-exited';
}

type LocalMcp = {
  trusted: (definition: CustomStdioMcp) => boolean;
  open: (definition: CustomStdioMcp, signal?: AbortSignal) => ReturnType<typeof startCustomMcpBridge>;
};
export type InitialMcpConnection = { id: string; signal: AbortSignal };

async function openLocalMcp(definition: CustomStdioMcp, local: LocalMcp | undefined, initial?: AbortSignal) {
  const signal = initial && AbortSignal.any([initial, AbortSignal.timeout(120_000)]);
  let backoff = 1000;
  for (;;) {
    signal?.throwIfAborted();
    if (!local?.trusted(definition)) throw new Error('Local MCP trust is unavailable');
    let bridge: Connected['bridge'];
    try {
      const connection = bridge = await local.open(definition, signal);
      const send: Send = (method, phase, _id, params, stop) => connection.send(method, phase, params, stop);
      await initializeCatalog(send, new Set(), signal);
      const list = objectRecord(await send('tools/list', 'catalog', 2, {}, signal))?.tools;
      if (!Array.isArray(list)) throw new Error('Local catalog unavailable');
      signal?.throwIfAborted();
      return { bridge, send, catalog: list.slice(0, 50) };
    } catch (error) {
      await bridge?.close();
      if (!signal) throw error;
      await delay(backoff, undefined, { signal });
      backoff = Math.min(backoff * 2, 8000);
    }
  }
}

export async function discoverRemoteMcp(definitions: readonly CustomMcp[], gatewayRedact: (value: string) => string,
  transport: RemoteMcpTransport = sendRemoteMcp, oauth?: McpOAuth, local?: LocalMcp,
  readCredentials: CredentialEnvironment['readCredentials'] = readCustomMcpCredentials, initial?: InitialMcpConnection) {
  const validator = new Ajv({ strict: true, ownProperties: true, addUsedSchema: false });
  const status = new Map<string, RemoteStatus>();
  const servers: Connected[] = [];
  const invocations = new Map<string, { server: Connected; upstreamName: string }>();
  const tools: Tool[] = [];

  await Promise.all(definitions.map(async (server) => {
    if (!server.enabled || !server.appliesToProjects.length || assistantMcpPaused(server)) return;
    let bridge: Connected['bridge'];
    const remoteOAuth = server.transport === 'remote' && server.oauth;
    try {
      const names = server.environment.map(({ name }) => name);
      const definition = server.transport === 'remote'
        ? validateCustomRemoteMcp(server.id, { ...server, headers: names }, projects.map(({ id }) => id)) : server;
      const secrets = new Set<string>();
      let send: Send;
      let catalog: unknown[];
      if (definition.transport === 'stdio') {
        ({ bridge, send, catalog } = await openLocalMcp(definition, local, initial?.id === definition.id ? initial.signal : undefined));
      } else {
        const { headers, secrets: storedSecrets } = remoteCredentials(definition, readCredentials);
        for (const value of storedSecrets) secrets.add(value);
        const remote = remoteSender(definition, headers, transport, oauth);
        send = remote.send;
        catalog = await remote.catalog(secrets);
      }
      const scrub = (value: unknown, values = secrets) => stripTransport(redact(value, [...values], gatewayRedact));
      const verified: Connected['tools'] = [];
      const namesSeen = new Set<string>();
      const aliases = new Set<string>();
      for (const entry of catalog) {
        const tool = objectRecord(entry);
        const name = tool?.name;
        const supportsAliases = Boolean(remoteOAuth || definition.transport === 'stdio');
        if (typeof name !== 'string' || !(supportsAliases ? oauthMcpTool : customMcpTool).test(name) || scrub(name) !== name) continue;
        if (namesSeen.has(name)) throw new Error('Ambiguous remote tool catalog');
        namesSeen.add(name);
        const inputSchema = objectRecord(tool?.inputSchema);
        if (inputSchema?.type !== 'object' || containsTransport(inputSchema) || !safeSchema(inputSchema)) continue;
        const serialized = JSON.stringify(inputSchema);
        if (serialized.length > 8192 || JSON.stringify(scrub(inputSchema)) !== serialized) continue;
        const alias = supportsAliases && (name.length > 20 || !customMcpTool.test(name))
          ? `x_${createHash('sha256').update(name).digest('hex').slice(0, 18)}` : name;
        if (aliases.has(alias)) throw new Error('Ambiguous remote tool alias');
        try {
          const check = validator.compile(inputSchema);
          const validate = (args: Record<string, unknown>) => {
            const payload = JSON.stringify(args);
            return Buffer.byteLength(payload) <= 64 * 1024 && safeValue(args) &&
              JSON.stringify(scrub(args)) === payload && check(args);
          };
          const description = typeof tool?.description === 'string' ? String(scrub(tool.description)).slice(0, 300) : 'Run the approved MCP tool.';
          aliases.add(alias);
          verified.push({ name: `${customMcpName(definition.id)}_${alias}`, upstreamName: name,
            description: alias === name ? description : `${name}. ${description}`, inputSchema, validate });
        } catch { /* Invalid or unsupported schemas are excluded individually. */ }
      }
      if (!verified.length) throw new Error('No verified remote tools');
      let nextID = 3;
      const connected: Connected = { definition, tools: verified, bridge, async call(name, args, signal) {
        const values = new Set(secrets);
        try {
          const result = await send('tools/call', 'execution', nextID++, { name, arguments: args }, signal, values);
          if (objectRecord(result)?.resultType === 'input_required') {
            return { isError: true, message: 'This remote tool requires an interactive confirmation that OEP cannot complete.' };
          }
          return scrub(result, values);
        }
        catch (error) {
          if (!remoteOAuth || !(error instanceof WebMessageError) || signal.aborted) throw error;
          const message = error.detail.code === 'mcp-oauth-scope' ? 'This remote tool needs additional permissions. Update the OAuth scopes in External tools and sign in again.'
            : error.detail.code === 'mcp-oauth-token' ? 'The remote service could not refresh its OAuth session. Try again later.'
              : 'Sign in to this remote service in OEP External tools, then try again.';
          return { isError: true, message };
        }
      } };
      status.set(server.id, 'connected');
      servers.push(connected);
    } catch (error) {
      await bridge?.close().catch(() => {});
      const failure = remoteMcpProbeError(error);
      status.set(server.id, failure === 'mcp-oauth-login-required' || failure === 'mcp-probe-auth' ? 'needs_auth' : 'failed');
    }
  }));
  for (const server of servers.sort((a, b) => a.definition.id.localeCompare(b.definition.id))) {
    for (const { upstreamName, ...tool } of server.tools) {
      invocations.set(tool.name, { server, upstreamName });
      tools.push(tool);
    }
  }

  return {
    status, tools,
    timeout: Math.max(openCodeTimeoutFloor, ...servers.map(({ definition }) => definition.timeouts.execution +
      (definition.transport === 'remote' ? 5_000 : 0))),
    names(grants: readonly CustomMcp[], project: ProjectID) {
      return servers.flatMap(({ definition, tools: discovered, bridge }) => {
        const grant = grants.find(({ id }) => id === definition.id);
        if (!grant?.enabled || assistantMcpPaused(grant) ||
          !grant.appliesToProjects.includes(project) || !definition.appliesToProjects.includes(project)) return [];
        if (definition.transport === 'stdio') {
          if (grant.transport !== 'stdio' || !grant.trust || !definition.trust || !sameMcpFingerprint(grant.trust, definition.trust) ||
              !sameStdioCommand(grant, definition) || !bridge?.trustedExecutable()) return [];
        } else if (grant.transport !== 'remote' || grant.url !== definition.url || oauthBinding(grant) !== oauthBinding(definition) ||
          JSON.stringify(grant.plainHeaders) !== JSON.stringify(definition.plainHeaders) ||
          JSON.stringify(grant.environment) !== JSON.stringify(definition.environment)) return [];
        return discovered.filter(({ upstreamName }) => !definition.deniedTools.includes(upstreamName) && !grant.deniedTools.includes(upstreamName))
          .map(({ name }) => name);
      });
    },
    async invoke(name: string, args: Record<string, unknown>, signal: AbortSignal) {
      const invocation = invocations.get(name);
      return invocation?.server.call(invocation.upstreamName, args, signal);
    },
    revokeLocal(id: string) {
      const server = servers.find(({ definition }) => definition.id === id);
      if (!server?.bridge) return;
      status.delete(id);
      void server.bridge.close().catch(() => {});
    },
    async close() {
      const stopped = await Promise.allSettled(servers.map((server) => server.bridge?.close()));
      if (stopped.some((result) => result.status === 'rejected')) throw new Error('Local MCP bridge could not close');
    },
  };
}

export type RemoteMcpBroker = Awaited<ReturnType<typeof discoverRemoteMcp>>;

export function withMcpTicket(inputSchema: Record<string, unknown>) {
  return { ...inputSchema,
    properties: { ...objectRecord(inputSchema.properties), [transportField]: { type: 'string' } },
    required: [...(Array.isArray(inputSchema.required) ? inputSchema.required : []), transportField],
  };
}
