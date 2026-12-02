import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { parse } from 'yaml';
import type { GatewayCli } from './control.ts';
import { findGateway, gatewayHomes, isBuiltinHandoff, isLoopbackGateway } from './detect.ts';
import type { FoundGateway, GatewayHomes } from './detect.ts';
import { gatewaySettingsJson, parseGatewaySetupConfig, readGatewaySetupConfig } from './setup-config.ts';
import type { GatewaySetupConfig } from './setup-config.ts';

const upstreamToken = 'OEP_GATEWAY_UPSTREAM_TOKEN';
const record = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : undefined;
const preset = (upstreamUrl: unknown, models: unknown, defaultModel?: unknown) =>
  parseGatewaySetupConfig({ formatVersion: 1, authentication: 'windows-integrated', upstreamUrl, models, defaultModel });
type ImportSource = { config: GatewaySetupConfig; envFile?: string; variable?: string };

async function readAepSettings(home: string): Promise<ImportSource | undefined> {
  try {
    const settings = record(JSON.parse((await readFile(join(home, 'gateway.json'), 'utf8')).replace(/^\uFEFF/, '')));
    if (!settings || !Array.isArray(settings.models)) return;
    const models = settings.models.map(entry => typeof entry === 'string' ? entry
      : { name: record(entry)?.name, upstream: record(entry)?.upstream });
    const config = preset(settings.upstream, models, settings.default_model || undefined);
    if (!config) return;
    const custom = settings.secrets_file;
    const envFile = typeof custom === 'string' && isAbsolute(custom) ? custom : join(home, 'gateway.env');
    const rendered = await readLiteLlmSettings(home, config.defaultModel);
    return { config, envFile, variable: rendered?.config.upstreamUrl === config.upstreamUrl ? rendered.variable : upstreamToken };
  } catch { /* This gateway's settings are unavailable. */ }
}

async function readLiteLlmSettings(folder: string, preferred?: string): Promise<ImportSource | undefined> {
  const file = join(folder, 'litellm-config.yaml');
  try {
    if ((await stat(file)).size > 256 * 1024) return;
    const value = record(parse(await readFile(file, 'utf8'), { maxAliasCount: 0 }));
    if (!Array.isArray(value?.model_list)) return;
    const models = [];
    let base: unknown;
    let variable: string | undefined;
    for (const item of value.model_list) {
      const row = record(item);
      const params = record(row?.litellm_params);
      const mode = record(row?.model_info)?.mode ?? params?.mode;
      if (mode !== undefined && mode !== 'chat' && mode !== 'completion') continue;
      if (!params || typeof params.api_base !== 'string') return;
      const apiBase = params.api_base.replace(/\/+$/, '');
      const name = typeof params.api_key === 'string' && /^os\.environ\/([A-Za-z_][A-Za-z0-9_]*)$/.exec(params.api_key)?.[1];
      if (!name || base !== undefined && (base !== apiBase || variable !== name)) return;
      base = apiBase;
      variable = name;
      const target = typeof params.model === 'string' ? params.model.replace(/^[^/]+\//, '') : row?.model_name;
      models.push({ name: row?.model_name, upstream: target });
    }
    const defaultModel = models.some(model => model.name === preferred) ? preferred : undefined;
    const config = preset(base, models, defaultModel);
    if (config) return { config, envFile: join(folder, '.env'), variable };
  } catch { /* Do not emit configuration contents or parser errors. */ }
}

async function readDetectedSettings(found: FoundGateway) {
  if (!isLoopbackGateway(new URL(found.baseUrl))) return;
  const folder = found.installDir && isAbsolute(found.installDir) ? found.installDir : found.keyFile && dirname(found.keyFile);
  if (folder) return readLiteLlmSettings(folder, found.defaultModel);
}

export async function findLocalGatewayUpstream(home: string, homes: GatewayHomes = gatewayHomes()) {
  let source = homes.aep ? await readAepSettings(homes.aep) : undefined;
  if (!source) {
    await findGateway(join(home, 'handoff.json'), { ...homes, oep: home }, fetch, false, async found => {
      if (await isBuiltinHandoff(found, home)) return false;
      source = await readDetectedSettings(found);
      return Boolean(source);
    });
  }
  return source;
}

/** Fill an unconfigured managed gateway from local files in precedence order. */
export async function importGatewayUpstream(home: string, cli: GatewayCli, setupDir?: string, homes?: GatewayHomes) {
  const sidecar = setupDir ? await readGatewaySetupConfig(setupDir) : 'absent';
  const source = typeof sidecar === 'object' ? { config: sidecar } : await findLocalGatewayUpstream(home, homes);
  if (!source) return;
  const directory = await mkdtemp(join(home, 'import-'));
  try {
    const file = join(directory, 'settings.json');
    const { upstream, models, default_model } = gatewaySettingsJson(source.config);
    await writeFile(file, JSON.stringify({ upstream, models, default_model }));
    const args = ['set', '--import-settings', file];
    if (source.envFile && source.variable) args.push('--upstream-token-file', source.envFile, '--upstream-token-name', source.variable);
    const { json } = await cli(args);
    return json?.ok === true && json.configured === true ? json : undefined;
  } finally { await rm(directory, { recursive: true, force: true }).catch(() => {}); }
}

export async function startConfiguredGateway(cli: GatewayCli, status: Record<string, unknown>, refresh = true) {
  const token = record(status.token);
  if (token?.present !== true || token.expired === true) {
    if (!refresh || (await cli(['refresh-token']).catch(() => undefined))?.json?.ok !== true) return false;
  }
  const started = (await cli(['start', '--wait', '30']).catch(() => undefined))?.json;
  return started?.ok === true && started.state !== 'stopped' && !started.issue;
}
