import { win32 } from 'node:path';
import { detect } from '../../../../scripts/phase0/secret-scan.mjs';
import { managedMcpHeader, mcpHeaderName } from '../../../../packages/mcp/header-policy.js';
import { HttpError } from '../http/errors.ts';
import { strictJSON } from '../plugins/package.ts';
import { oauthMcpTool } from '../runs/custom-mcp.ts';
import type { CustomMcp } from '../runs/custom-mcp.ts';

// Publishable MCP descriptor, docs/design/MARKETPLACE_PLUGIN_MCP_CONTRACT.md §3.4.
export const descriptorFormat = 'oep.mcp/v1';
export const descriptorLimit = 64 * 1024;
export const toolEffects = ['read', 'write', 'send'] as const;
export type ToolEffect = typeof toolEffects[number];

type Timeouts = { startup: number; catalog: number; execution: number };
type Command = { program: string; args: string[] };
export type McpDescriptor = {
  format: typeof descriptorFormat; name: string; description?: string;
  transport: 'stdio' | 'remote'; command?: Command; url?: string;
  env: { name: string; description?: string }[];
  tools: { name: string; description?: string; effect: ToolEffect }[];
  side_effects: string; data_scope: string; timeouts?: Timeouts;
  metadata?: Record<string, unknown>;
};

const unsupported = () => new HttpError(422, 'share-format-unsupported');
const program = /^[A-Za-z0-9][A-Za-z0-9 ._()-]{0,122}\.exe$/i;
const environmentName = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
// Arguments are published as-is, so they may not point into this computer or a network share.
const localReference = /(?:^|[\s"'=,;])(?:[a-z]:[\\/]|\\\\|~[\\/])|%[a-z_]+%|\$env:/i;
const control = /[\u0000-\u001f\u007f]/;

function fail(): never { throw unsupported(); }

function object(value: unknown, allowed: readonly string[], required: readonly string[] = []) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail();
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some((key) => !allowed.includes(key)) || required.some((key) => !Object.hasOwn(record, key))) fail();
  return record;
}

function text(value: unknown, max: number, optional = false) {
  if (value === undefined && optional) return undefined;
  if (typeof value !== 'string' || !value.trim() || value.length > max || control.test(value.replaceAll('\n', ' '))) fail();
  return value.trim();
}

function list<T>(value: unknown, max: number, read: (item: unknown) => T) {
  if (!Array.isArray(value) || value.length > max) fail();
  return value.map(read);
}

function timeouts(value: unknown, remote: boolean): Timeouts | undefined {
  if (value === undefined) return undefined;
  const timing = object(value, ['startup', 'catalog', 'execution'], ['startup', 'catalog', 'execution']);
  const read = (entry: unknown, max = 120_000) => {
    if (typeof entry !== 'number' || !Number.isInteger(entry) || entry < 100 || entry > max) fail();
    return entry;
  };
  return { startup: read(timing.startup), catalog: read(timing.catalog), execution: read(timing.execution, remote ? 600_000 : 120_000) };
}

export function validateDescriptor(value: unknown): McpDescriptor {
  const input = object(value, ['format', 'name', 'description', 'transport', 'command', 'url', 'env', 'tools',
    'side_effects', 'data_scope', 'timeouts', 'metadata'], ['format', 'name', 'transport', 'env', 'tools', 'side_effects', 'data_scope']);
  if (input.format !== descriptorFormat || (input.transport !== 'stdio' && input.transport !== 'remote')) fail();
  const remote = input.transport === 'remote';
  let command: Command | undefined;
  let url: string | undefined;
  if (remote) {
    if (input.command !== undefined) fail();
    const parsed = typeof input.url === 'string' && input.url.length <= 2048 && !/[\\\s]/.test(input.url) ? URL.parse(input.url) : null;
    if (!parsed || parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash) fail();
    url = parsed.href;
  } else {
    if (input.url !== undefined) fail();
    const entry = object(input.command, ['program', 'args'], ['program', 'args']);
    if (typeof entry.program !== 'string' || !program.test(entry.program) || win32.basename(entry.program) !== entry.program) fail();
    const args = list(entry.args, 50, (argument) => {
      if (typeof argument !== 'string' || argument.length > 2048 || argument.includes('\0') || localReference.test(argument)) fail();
      return argument;
    });
    command = { program: entry.program, args };
  }
  const names = new Set<string>();
  const env = list(input.env, 30, (item) => {
    const entry = object(item, ['name', 'description'], ['name']);
    const name = typeof entry.name === 'string' ? entry.name : '';
    const valid = remote ? mcpHeaderName.test(name) && !managedMcpHeader.test(name) : environmentName.test(name);
    if (!valid || names.has(name.toUpperCase())) fail();
    names.add(name.toUpperCase());
    const description = text(entry.description, 500, true);
    return { name, ...(description && { description }) };
  });
  const tools = new Set<string>();
  const toolList = list(input.tools, 128, (item) => {
    const entry = object(item, ['name', 'description', 'effect'], ['name', 'effect']);
    if (typeof entry.name !== 'string' || !oauthMcpTool.test(entry.name) || tools.has(entry.name) ||
        !toolEffects.includes(entry.effect as ToolEffect)) fail();
    tools.add(entry.name);
    const description = text(entry.description, 500, true);
    return { name: entry.name, ...(description && { description }), effect: entry.effect as ToolEffect };
  });
  if (!toolList.length) fail();
  const description = text(input.description, 1024, true);
  const timing = timeouts(input.timeouts, remote);
  const metadata = input.metadata === undefined ? undefined : object(input.metadata, ['identity', 'owner', 'lifecycle', 'visibility',
    'categories', 'review', 'technical_policy', 'display_name', 'changelog']);
  return { format: descriptorFormat, name: text(input.name, 80)!, ...(description && { description }), transport: input.transport,
    ...(command && { command }), ...(url && { url }), env, tools: toolList,
    side_effects: text(input.side_effects, 500)!, data_scope: text(input.data_scope, 2000)!,
    ...(timing && { timeouts: timing }), ...(metadata && { metadata }) };
}

export function readDescriptor(bytes: Uint8Array) {
  if (bytes.length > descriptorLimit) fail();
  let parsed: unknown;
  try { parsed = strictJSON(bytes); }
  catch { fail(); }
  const descriptor = validateDescriptor(parsed);
  // A secret value must never reach the marketplace, and an installed descriptor must not carry one either.
  if (detect(new TextDecoder().decode(bytes)).length) fail();
  return descriptor;
}

/** Tool names typed one per line or comma-separated, as the publish and export forms send them. */
export function toolNames(tools: unknown) {
  if (typeof tools !== 'string' || tools.length > 8000) throw new HttpError(400, 'share-mcp-tools');
  const names = [...new Set(tools.split(/[\r\n,]+/).map((name) => name.trim()).filter(Boolean))];
  if (!names.length || names.length > 128 || !names.every((name) => oauthMcpTool.test(name))) throw new HttpError(400, 'share-mcp-tools');
  return names;
}

export type DescriptorInput = { tools: string[]; effect: ToolEffect; sideEffects: string; note?: string };

// Builds a descriptor from a configured server. Folders, header values and secrets are never included.
export function describeServer(server: CustomMcp, input: DescriptorInput): McpDescriptor {
  if (server.transport === 'remote' && server.oauth) fail();
  const base = {
    format: descriptorFormat, name: server.name, ...(input.note && { description: input.note }),
    env: server.environment.map(({ name }) => ({ name })),
    tools: input.tools.map((name) => ({ name, effect: input.effect })),
    side_effects: input.sideEffects, data_scope: server.dataScope.trim() || input.sideEffects, timeouts: server.timeouts,
  };
  const draft = server.transport === 'stdio'
    ? { ...base, transport: 'stdio' as const, command: { program: win32.basename(server.command[0]), args: server.command.slice(1) } }
    : { ...base, transport: 'remote' as const, url: server.url };
  return validateDescriptor(draft);
}

export function summary(descriptor: McpDescriptor) {
  const { metadata: _metadata, format: _format, ...visible } = descriptor;
  return visible;
}
