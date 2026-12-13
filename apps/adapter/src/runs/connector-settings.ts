import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// 能力 → 連接器 (DECISIONS 2026-12-13 "Connectors"): the OAuth clients a connector needs. This module imports only Node
// built-ins because the company desktop build validates oep-gateway.json with it before packaging.

/** The company Google OAuth client and OEP's GitHub OAuth App client ID; none of these values is in the public repo. */
export type ConnectorSettings = { google?: { clientId: string; clientSecret?: string }; github?: { clientId: string } };

/** The repository file with OEP's own public GitHub OAuth App client ID (like config/issue-report.json). */
export const connectorConfigFile = 'config/connectors.json';
/** In the OEP data folder: the `connectors` part of the company config, saved by the company installer. */
export const connectorClientsFile = 'connector-clients.json';

const placeholder = /^SET[-_]/i;
const clientValue = (value: unknown): value is string => typeof value === 'string' && /^[\x21-\x7e]{1,1024}$/.test(value) &&
  !placeholder.test(value);
const githubClientId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9._-]{8,64}$/.test(value) &&
  !placeholder.test(value);

/**
 * Strict: the `connectors` object of oep-gateway.json. An unknown field or a malformed value rejects it, like the rest
 * of the company config. Empty strings stand for "not set" so an administrator can ship a template.
 */
export function parseConnectorSettings(value: unknown): ConnectorSettings | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const input = value as Record<string, unknown>;
  if (Object.keys(input).some(key => key !== 'google' && key !== 'github')) return;
  const settings: ConnectorSettings = {};
  if (input.google !== undefined) {
    const entry = input.google as Record<string, unknown> | null;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) ||
        Object.keys(entry).some(key => key !== 'clientId' && key !== 'clientSecret')) return;
    const { clientId = '', clientSecret = '' } = entry;
    if (typeof clientId !== 'string' || typeof clientSecret !== 'string') return;
    if (clientId && !clientValue(clientId) || clientSecret && !clientValue(clientSecret) || !clientId && clientSecret) return;
    if (clientId) settings.google = { clientId, ...(clientSecret && { clientSecret }) };
  }
  if (input.github !== undefined) {
    const entry = input.github as Record<string, unknown> | null;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) || Object.keys(entry).some(key => key !== 'clientId')) return;
    const { clientId = '' } = entry;
    if (typeof clientId !== 'string' || clientId && !githubClientId(clientId)) return;
    if (clientId) settings.github = { clientId };
  }
  return settings;
}

const readJson = (file: string): unknown => {
  try { return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); }
  catch { return undefined; }
};

/** OEP's GitHub OAuth App from the repository; the company config's values win over it. A placeholder is "not set". */
export function readConnectorSettings(repositoryFile: string, dataRoot: string): ConnectorSettings {
  const repository = readJson(repositoryFile) as Record<string, unknown> | undefined;
  const ownGithub = githubClientId(repository?.github && (repository.github as Record<string, unknown>).clientId)
    ? { clientId: (repository!.github as { clientId: string }).clientId } : undefined;
  const company = parseConnectorSettings((readJson(join(dataRoot, connectorClientsFile)) as Record<string, unknown> | undefined)
    ?.connectors) ?? {};
  return { ...(company.google && { google: company.google }), ...((company.github ?? ownGithub) && { github: company.github ?? ownGithub }) };
}

/** Written by the company installer from a validated oep-gateway.json; removed when that file has no connectors. */
export function saveConnectorClients(dataRoot: string, settings: ConnectorSettings | undefined) {
  const file = join(dataRoot, connectorClientsFile);
  if (!settings || !settings.google && !settings.github) { rmSync(file, { force: true }); return; }
  writeFileSync(file + '.tmp', JSON.stringify({ connectors: settings }, null, 2) + '\n', { mode: 0o600 });
  renameSync(file + '.tmp', file);
}
