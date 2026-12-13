import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseConnectorSettings } from '../runs/connector-settings.ts';

// The non-secret oep-gateway.json an administrator places next to the OEP setup file (DECISIONS 2026-11-30
// "Port AEP's built-in LLM gateway into OEP"). It names the upstream chat service and its models, so the public
// repository never carries them. Parsed strictly: an unknown field, a non-https address or a credential in the
// address rejects the whole file so setup can try the other local sources.

export const gatewaySetupConfigFile = 'oep-gateway.json';
export const defaultGatewayPort = 4000;
export const masterKeyName = 'LITELLM_MASTER_KEY';

export function builtinGatewayHome(env: NodeJS.ProcessEnv = process.env) {
  if (env.OEP_GATEWAY_HOME?.trim()) return env.OEP_GATEWAY_HOME.trim();
  return env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'oep-gateway') : undefined;
}

export function gatewayInstallMode(value: unknown) {
  return value === 'local' || value === 'lan' || value === 'remote' ? value : undefined;
}

export type GatewaySetupModel = { name: string; upstream: string };
export type GatewaySetupConfig = {
  upstreamUrl: string; models: GatewaySetupModel[]; defaultModel: string; port: number; allowLan?: boolean;
};

const modelName = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const fields = new Set(['formatVersion', 'upstreamUrl', 'models', 'defaultModel', 'authentication', 'port', 'allowLan', 'mode',
  'connectors']);
// Fields a file may carry without the gateway part; such a file presets the setup choice or the connectors only.
const presetFields = new Set(['mode', 'allowLan', 'connectors']);

/** An https address without user name, query or fragment; plain http only to this computer (test doubles). */
export function gatewayUpstreamUrl(value: unknown) {
  if (typeof value !== 'string' || !value || value.length > 2048 || /[\s"'#?\\\u0000-\u001f\u007f]/.test(value)) return;
  const url = URL.parse(value);
  if (!url || url.username || url.password || !url.hostname) return;
  const loopback = url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost') && url.port;
  if (url.protocol !== 'https:' && !loopback) return;
  return value.replace(/\/+$/, '');
}

function model(value: unknown): GatewaySetupModel | undefined {
  if (typeof value === 'string') return modelName.test(value) ? { name: value, upstream: value } : undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const { name, upstream, ...rest } = value as Record<string, unknown>;
  if (Object.keys(rest).length || typeof name !== 'string' || !modelName.test(name)) return;
  const target = upstream === undefined ? name : upstream;
  return typeof target === 'string' && modelName.test(target) ? { name, upstream: target } : undefined;
}

export function parseGatewaySetupConfig(value: unknown): GatewaySetupConfig | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const input = value as Record<string, unknown>;
  if (Object.keys(input).some(name => !fields.has(name)) || input.formatVersion !== 1 ||
      input.authentication !== 'windows-integrated') return;
  if (input.mode !== undefined && !gatewayInstallMode(input.mode)) return;
  // 能力 → 連接器: the company Google OAuth client (DECISIONS 2026-12-13 "Connectors"), checked as strictly as the rest.
  if (input.connectors !== undefined && !parseConnectorSettings(input.connectors)) return;
  const upstreamUrl = gatewayUpstreamUrl(input.upstreamUrl);
  if (!upstreamUrl || !Array.isArray(input.models) || !input.models.length || input.models.length > 64) return;
  const models = input.models.map(model);
  if (models.some(item => !item)) return;
  const names = models.map(item => item!.name);
  if (new Set(names).size !== names.length) return;
  const defaultModel = input.defaultModel === undefined ? names[0] : input.defaultModel;
  if (typeof defaultModel !== 'string' || !names.includes(defaultModel)) return;
  const port = input.port === undefined ? defaultGatewayPort : input.port;
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1024 || port > 65535) return;
  if (input.allowLan !== undefined && typeof input.allowLan !== 'boolean') return;
  return { upstreamUrl, models: models as GatewaySetupModel[], defaultModel, port,
    ...(input.allowLan !== undefined && { allowLan: input.allowLan }) };
}

/** gateway.json values for `oep_gateway_run.py init --settings-json`. LAN access is set only after the firewall step. */
export function gatewaySettingsJson(config: GatewaySetupConfig) {
  return { port: config.port, upstream: config.upstreamUrl, default_model: config.defaultModel,
    models: config.models.map(({ name, upstream }) => ({ name, upstream, note: '' })) };
}

/**
 * The `connectors` part of oep-gateway.json, with or without the gateway part. 'absent' when the file or the field is
 * missing; 'invalid' when the file cannot be read as the strict format allows.
 */
export async function readConnectorSetupConfig(setupDir: string) {
  let value: Record<string, unknown>;
  try { value = JSON.parse((await readFile(join(setupDir, gatewaySetupConfigFile), 'utf8')).replace(/^\uFEFF/, '')); }
  catch (error) { return (error as NodeJS.ErrnoException)?.code === 'ENOENT' ? 'absent' as const : 'invalid' as const; }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'invalid' as const;
  const gatewayless = Object.keys(value).every(name => presetFields.has(name));
  if (gatewayless && !gatewaylessPresetValid(value)) return 'invalid' as const;
  if (!gatewayless && !parseGatewaySetupConfig(value)) return 'invalid' as const;
  if (value.connectors === undefined) return 'absent' as const;
  return parseConnectorSettings(value.connectors) ?? 'invalid' as const;
}

/** A company config without Gateway settings: both readers accept or refuse it the same way. */
function gatewaylessPresetValid(value: Record<string, unknown>) {
  return (value.mode === undefined || Boolean(gatewayInstallMode(value.mode))) &&
    (value.allowLan === undefined || typeof value.allowLan === 'boolean') &&
    (value.connectors === undefined || Boolean(parseConnectorSettings(value.connectors)));
}

export async function readGatewaySetupConfig(setupDir: string): Promise<GatewaySetupConfig | 'absent' | 'invalid'> {
  try {
    const value = JSON.parse((await readFile(join(setupDir, gatewaySetupConfigFile), 'utf8')).replace(/^\uFEFF/, ''));
    if (value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every(name => presetFields.has(name))) {
      return gatewaylessPresetValid(value) ? 'absent' : 'invalid';
    }
    return parseGatewaySetupConfig(value) ?? 'invalid';
  } catch (error) { return (error as NodeJS.ErrnoException)?.code === 'ENOENT' ? 'absent' : 'invalid'; }
}
