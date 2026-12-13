import { WebMessageError } from '../http/errors.ts';
import { pinIpv4 } from '../../../../packages/knowledge/src/bi/link-intake.ts';
import { statSync } from 'node:fs';
import { validateHeaderValue } from 'node:http';
import { win32 } from 'node:path';
import { managedMcpHeader, mcpHeaderName, secretMcpHeader } from '../../../../packages/mcp/header-policy.js';
import type { ProjectID } from './web-store.ts';
import type { McpTrust } from './mcp-trust.ts';

const localPath = /^[a-z]:[\\/]/i;
const unsafePath = /[\u0000-\u001f<>"|?*&^%!]/;
export const environmentName = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
export const blockedEnvironment = /^(?:PATH|PATHEXT|COMSPEC|SYSTEMROOT|SYSTEMDRIVE|WINDIR|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|TEMP|TMP|PSMODULEPATH|PYTHON.*|NODE_.*|BUN_.*|DENO_.*|LD_.*|DYLD_.*|OPENCODE_.*|OEP_.*)$/i;

export const customMcpTool = /^[a-z0-9_]{1,120}$/;
export const oauthMcpTool = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,119}$/;
export const customMcpName = (id: string) => `oep_custom_${id}`;
const localTimeoutMax = 120_000;
const remoteExecutionMax = 600_000;

/**
 * A server a plugin (外掛) brought (PROPOSAL_APPLICATIONS_AND_PLUGINS C.3). Its definition is derived from the installed
 * plugin: 能力 → MCP shows it read-only except for per-tool switches, credentials and trust, and agents get it through
 * the plugin, not through their own MCP grants.
 */
export type PluginOwner = { plugin?: { name: string; server: string } };
/** Literal environment values a plugin server starts with (CLAUDE_PLUGIN_ROOT, CLAUDE_PLUGIN_DATA and its own `env`). */
export type CustomStdioMcp = ReturnType<typeof validateCustomStdioMcp> & { trust?: McpTrust; plainEnvironment?: Record<string, string> } & PluginOwner;
/** A server made from a 能力 → 連接器 preset (runs/connectors.ts); its URL and OAuth settings follow the preset. */
export type ConnectorOwner = { connector?: string };
export type CustomRemoteMcp = ReturnType<typeof validateCustomRemoteMcp> & PluginOwner & ConnectorOwner;
export type CustomMcp = CustomStdioMcp | CustomRemoteMcp;

export const assistantMcpPaused = (server: CustomMcp) => server.transport === 'stdio'
  ? !server.trust || Boolean(server.trust.changed) : server.localService;

function validateCommon(id: string, input: Record<string, unknown>, projects: readonly ProjectID[]) {
  if (!/^[a-f0-9]{32}$/.test(id)) throw new WebMessageError('mcp-invalid-server-id');
  const { name, enabled, timeouts, dataScope, appliesToProjects, deniedTools = [] } = input;
  if (typeof name !== 'string' || !name.trim() || name.length > 80 || /[\u0000-\u001f]/.test(name)) {
    throw new WebMessageError('mcp-invalid-name');
  }
  if (typeof enabled !== 'boolean') throw new WebMessageError('mcp-invalid-enabled');
  if (!timeouts || typeof timeouts !== 'object') throw new WebMessageError('mcp-timeouts-required');
  const milliseconds = (value: unknown, max = localTimeoutMax) => {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 100 || value > max) {
      throw new WebMessageError('mcp-invalid-timeouts', { max: max / 1000 });
    }
    return value;
  };
  const timing = timeouts as Record<string, unknown>;
  if (typeof dataScope !== 'string' || dataScope.length > 2000) throw new WebMessageError('mcp-data-scope-limit');
  if (!Array.isArray(appliesToProjects) || !appliesToProjects.every((project): project is ProjectID =>
    projects.includes(project)) || new Set(appliesToProjects).size !== appliesToProjects.length) {
    throw new WebMessageError('mcp-invalid-project');
  }
  if (!Array.isArray(deniedTools) || deniedTools.length > 50 ||
      !deniedTools.every((tool): tool is string => typeof tool === 'string' &&
        (input.transport === 'stdio' || input.transport === 'remote' && input.oauth ? oauthMcpTool : customMcpTool).test(tool)) ||
      new Set(deniedTools).size !== deniedTools.length) {
    throw new WebMessageError('mcp-invalid-tool');
  }
  return { id, name: name.trim(), enabled, timeouts: {
    startup: milliseconds(timing.startup), catalog: milliseconds(timing.catalog),
    execution: milliseconds(timing.execution, input.transport === 'remote' ? remoteExecutionMax : localTimeoutMax),
  }, dataScope, appliesToProjects, deniedTools };
}

export function validateCustomStdioMcp(id: string, input: Record<string, unknown>, projects: readonly ProjectID[]) {
  const common = validateCommon(id, input, projects);
  const { transport, command, environment } = input;
  if (transport !== 'stdio') throw new WebMessageError('mcp-invalid-transport');
  if (!Array.isArray(command) || command.length < 1 || command.length > 51 ||
      !command.every((argument): argument is string => typeof argument === 'string' && argument.length <= 2048 && !argument.includes('\0'))) {
    throw new WebMessageError('mcp-invalid-arguments');
  }
  const [executable, ...args] = command;
  if (!localPath.test(executable) || unsafePath.test(executable.slice(2)) || executable.slice(2).includes(':') ||
      win32.extname(executable).toLowerCase() !== '.exe') {
    throw new WebMessageError('mcp-executable-path');
  }
  const cwd = input.cwd === undefined || input.cwd === '' ? win32.dirname(executable) : input.cwd;
  if (typeof cwd !== 'string' || cwd.length > 2048 || !localPath.test(cwd) ||
      /[\u0000-\u001f<>:"|?*]/.test(cwd.slice(2)) || !statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) {
    throw new WebMessageError('mcp-working-folder');
  }
  if (!Array.isArray(environment) || environment.length > 30) throw new WebMessageError('mcp-environment-limit');
  const names = new Set<string>();
  const references = environment.map((entry: unknown) => {
    const variable = typeof entry === 'string' ? entry.toUpperCase() : '';
    if (typeof entry !== 'string' || !environmentName.test(entry) || blockedEnvironment.test(variable) || names.has(variable)) {
      throw new WebMessageError('mcp-environment-invalid');
    }
    names.add(variable);
    return { name: entry, reference: `OEP_MCP_${id.toUpperCase()}_${variable}` };
  });
  return { ...common, transport: transport as 'stdio', command: [executable, ...args], cwd, environment: references };
}

export type McpOAuthSettings = { client: 'static' | 'dynamic'; scopes: string[] };

export function oauthScopes(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length > 50 || !value.every((scope): scope is string =>
    typeof scope === 'string' && /^[\x21\x23-\x5b\x5d-\x7e]{1,512}$/.test(scope))) return;
  return [...new Set(value)].sort();
}

export function oauthSettings(server: CustomMcp) {
  return server.transport === 'remote' ? server.oauth : undefined;
}

export function oauthBinding(server: CustomMcp) {
  return server.transport === 'remote' && server.oauth
    ? JSON.stringify([server.url, server.localService, server.oauth.client, server.oauth.scopes]) : undefined;
}

export function validateCustomRemoteMcp(id: string, input: Record<string, unknown>, projects: readonly ProjectID[]) {
  const common = validateCommon(id, input, projects);
  const { transport, url: rawUrl, headers, localService, plainHeaders: plain = {} } = input;
  const url = typeof rawUrl === 'string' && rawUrl.length <= 2048 && !/[\\\s]/.test(rawUrl) ? URL.parse(rawUrl) : null;
  if (transport !== 'remote' || !url || url.protocol !== 'https:' || url.username || url.password ||
      url.hash || url.search || url.hostname.startsWith('[') || typeof localService !== 'boolean') {
    throw new WebMessageError('mcp-url-invalid');
  }
  if (!plain || typeof plain !== 'object' || Array.isArray(plain)) throw new WebMessageError('mcp-header-invalid');
  if (!Array.isArray(headers) || headers.length + Object.keys(plain).length > 30) throw new WebMessageError('mcp-header-limit');
  let oauth: McpOAuthSettings | undefined;
  if (input.oauth !== undefined) {
    const settings = input.oauth as Partial<McpOAuthSettings> | null;
    const scopes = oauthScopes(settings?.scopes);
    if (!scopes || (settings?.client !== 'static' && settings?.client !== 'dynamic') || headers.length) {
      throw new WebMessageError('mcp-oauth-settings');
    }
    oauth = { client: settings.client, scopes };
  }
  const names = new Set<string>();
  const validateName = (name: unknown) => {
    const suffix = typeof name === 'string' ? name.toUpperCase().replaceAll('-', '_') : '';
    if (typeof name !== 'string' || !mcpHeaderName.test(name) || managedMcpHeader.test(name) || names.has(suffix)) {
      throw new WebMessageError('mcp-header-invalid');
    }
    names.add(suffix);
    return { name, suffix };
  };
  const environment = headers.map((entry: unknown) => {
    const { name, suffix } = validateName(entry);
    return { name, reference: `OEP_MCP_${id.toUpperCase()}_${suffix}` };
  });
  const plainHeaders = Object.fromEntries(Object.entries(plain).map(([entry, value]: [string, unknown]) => {
    const { name } = validateName(entry);
    if (typeof value !== 'string' || value.length > 4096 || /[\u0000-\u001f\u007f]/.test(value)) {
      throw new WebMessageError('mcp-header-value');
    }
    if (secretMcpHeader(name, value)) throw new WebMessageError('mcp-header-secret');
    try { validateHeaderValue(name, value); }
    catch { throw new WebMessageError('mcp-header-value'); }
    return [name, value];
  }));
  return { ...common, transport: transport as 'remote', url: url.href, localService, environment,
    ...(Object.keys(plainHeaders).length && { plainHeaders }), ...(oauth && { oauth }) };
}

export async function pinCustomRemoteMcp(server: CustomRemoteMcp, signal: AbortSignal) {
  try {
    return await pinIpv4(new URL(server.url).hostname, server.localService, signal);
  } catch {
    throw new WebMessageError('mcp-network-address');
  }
}
