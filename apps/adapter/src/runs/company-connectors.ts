import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { redactFields, redactJson } from '../../../../scripts/phase0/probe-redaction.ts';
import { HttpError } from '../http/errors.ts';
import { objectRecord } from '../opencode/tool-transport.ts';
import { readUserCredentials, type CredentialEnvironment } from './custom-mcp-credentials.ts';
import { openWorkspaceFile } from './workspace.ts';
import { githubSettings, readGitHub } from './company-github.ts';
import { jiraSettings, readJira } from './company-jira.ts';

export type RecordValue = Record<string, unknown>;
export const badCompanyInput = () => new HttpError(422, 'company-workflow-input');
export const companyConnectorError = () => new HttpError(422, 'company-workflow-connector');
export const missingCompanySetting = (setting: string) => new HttpError(422, 'company-workflow-setting', { setting });
export const companyStale = () => new HttpError(409, 'company-workflow-stale');

export function record(value: unknown): RecordValue {
  const item = objectRecord(value);
  if (!item) throw badCompanyInput();
  return item;
}

export function string(value: unknown, max = 512): string {
  if (typeof value !== 'string' || !value.isWellFormed() || value.length > max || value.includes('\0')) throw badCompanyInput();
  return value;
}

export function requireCompanySetting(settings: RecordValue, key: string, label = key) {
  const value = settings[key];
  if (value == null || typeof value === 'string' && !value.trim()) throw missingCompanySetting(label);
  return value;
}

export function rows<T>(value: unknown, max: number, read: (item: unknown) => T): T[] {
  if (!Array.isArray(value) || value.length > max) throw badCompanyInput();
  return value.map(read);
}

export const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export type CompanyOperation =
  'weekly.issues' | 'weekly.repository-issues' | 'weekly.workbook' | 'weekly.apply' | 'weekly.mail' |
  'release.inspect-commit' | 'release.inspect-push' | 'release.prepare' | 'release.commit' | 'release.push' |
  'release.versions' | 'release.snapshot' | 'release.apply' |
  'chipset.snapshot' | 'chipset.apply';
export type CompanyWrite = Extract<CompanyOperation, `${string}.apply` | 'weekly.mail' | 'release.prepare' | 'release.commit' | 'release.push'>;

export interface CompanyConnectors {
  identity(profile: string, operation: CompanyOperation): string;
  read(operation: Exclude<CompanyOperation, CompanyWrite>, profile: string, input: RecordValue, signal: AbortSignal): Promise<unknown>;
  apply(operation: CompanyWrite, profile: string, input: RecordValue, runId: string, signal: AbortSignal): Promise<unknown>;
}

export const companyProfile = /^[a-z][a-z0-9_-]{0,63}$/;
const maxResponse = 2 * 1024 * 1024;

export function companyEndpoint(value: unknown) {
  const endpoint = new URL(string(value, 2048));
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) throw companyConnectorError();
  return endpoint.href;
}

export async function readConnectorResponse(response: Response): Promise<unknown> {
  if (response.status === 409) {
    await response.body?.cancel();
    throw companyStale();
  }
  if (!response.ok || !response.body || !/^application\/json(?:[ ;]|$)/i.test(response.headers.get('content-type') ?? '')) {
    await response.body?.cancel();
    throw companyConnectorError();
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxResponse) throw companyConnectorError();
      chunks.push(value);
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, bytes)));
  } finally { await reader.cancel(); }
}

export function readCompanyProfile(root: string, profile: string) {
  if (!companyProfile.test(profile)) throw badCompanyInput();
  const file = 'company-workflows.json';
  let profiles;
  try {
    const { data } = openWorkspaceFile(root, file, 64 * 1024);
    profiles = record(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data)));
  } catch {
    if (!existsSync(join(root, file))) throw missingCompanySetting(file);
    throw companyConnectorError();
  }
  if (!Object.hasOwn(profiles, profile)) throw missingCompanySetting(file + ' (selected profile)');
  const settings = objectRecord(profiles[profile]);
  if (!settings) throw companyConnectorError();
  return settings;
}

/** Live adapter for an owner-managed company connector. Endpoints and authentication stay off Workflow forms. */
export class LiveCompanyConnectors implements CompanyConnectors {
  private readonly dataRoot: string;
  private readonly readCredentials: CredentialEnvironment['readCredentials'];
  private readonly transport: typeof fetch;

  constructor(dataRoot: string, readCredentials: CredentialEnvironment['readCredentials'] = readUserCredentials, transport: typeof fetch = fetch) {
    this.dataRoot = dataRoot;
    this.readCredentials = readCredentials;
    this.transport = transport;
  }

  private settings(profile: string, operation: CompanyOperation) {
    try {
      const configured = readCompanyProfile(this.dataRoot, profile);
      if ((operation === 'weekly.issues' || operation === 'weekly.repository-issues') && configured['weekly.github'] !== undefined) {
        const github = githubSettings(configured['weekly.github'], operation === 'weekly.issues');
        return { github, endpoint: github.endpoint, credential: github.credential };
      }
      if (operation === 'weekly.repository-issues') throw missingCompanySetting('weekly.github');
      if (operation === 'weekly.issues' && configured['weekly.jira'] !== undefined) {
        const jira = jiraSettings(configured['weekly.jira']);
        return { jira, endpoint: jira.endpoint, credential: jira.credential };
      }
      const setting = operation === 'weekly.issues' ? 'weekly.github, weekly.jira, or weekly.issues' :
        operation === 'weekly.workbook' || operation === 'weekly.apply' ? 'weekly.office or ' + operation :
          operation === 'weekly.mail' ? 'weekly.outlook or weekly.mail' : operation;
      const settings = record(requireCompanySetting(configured, operation, setting));
      const endpoint = companyEndpoint(requireCompanySetting(settings, 'endpoint', operation + '.endpoint'));
      const credentialSetting = operation + '.credential';
      const credential = settings.credential === undefined ? undefined :
        string(requireCompanySetting(settings, 'credential', credentialSetting));
      return { endpoint, credential };
    } catch (error) {
      if (error instanceof HttpError && error.detail.code === 'company-workflow-setting') throw error;
      throw companyConnectorError();
    }
  }

  identity(profile: string, operation: CompanyOperation) {
    return hash(this.settings(profile, operation));
  }

  read(operation: Exclude<CompanyOperation, CompanyWrite>, profile: string, input: RecordValue, signal: AbortSignal) {
    return this.request(operation, profile, input, signal);
  }

  apply(operation: CompanyWrite, profile: string, input: RecordValue, runId: string, signal: AbortSignal) {
    return this.request(operation, profile, input, signal, runId);
  }

  private async request(operation: CompanyOperation, profile: string, input: RecordValue, signal: AbortSignal, runId?: string) {
    const settings = this.settings(profile, operation);
    const { endpoint, credential, jira, github } = settings;
    // The approved plan pins the configured endpoint before reading its state and applying.
    if (runId && input.connector !== hash(settings)) throw companyStale();
    try {
      const values = credential ? this.readCredentials([credential]) : {};
      const token = credential && Object.hasOwn(values, credential) ? values[credential] : undefined;
      if (credential && !token) throw missingCompanySetting((github ? 'weekly.github' : jira ? 'weekly.jira' : operation) + '.credential');
      if (token && /[\p{Cc}]/u.test(token)) throw companyConnectorError();
      const basic = token && jira?.auth === 'basic' ? Buffer.from(token).toString('base64') : undefined;
      const redact = redactFields(token ? [token, ...(basic ? [basic, token.slice(token.indexOf(':') + 1)] : [])] : []);
      if (jira && token) {
        const authorization = basic ? 'Basic ' + basic : 'Bearer ' + token;
        return redactJson(await readJira(jira, this.transport, authorization, input, signal), redact);
      }
      if (token && /\s/.test(token)) throw companyConnectorError();
      if (github && token) return redactJson(await readGitHub(github, this.transport, token, input, signal), redact);
      const response = await this.transport(endpoint, { method: 'POST', redirect: 'error', signal,
        headers: { 'Content-Type': 'application/json', Accept: 'application/json',
          ...(token && { Authorization: 'Bearer ' + token }), ...(runId && { 'Idempotency-Key': runId }) },
        body: JSON.stringify({ version: 1, operation, ...input }) });
      const result = await readConnectorResponse(response);
      return token ? redactJson(result, redact) : result;
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof HttpError) throw error;
      throw companyConnectorError();
    }
  }
}

export function loadChipsetMap(dataRoot: string, profile: string) {
  if (!companyProfile.test(profile)) throw badCompanyInput();
  try {
    const { data } = openWorkspaceFile(join(dataRoot, 'company-workflows'), profile + '.chipset-map.json', 128 * 1024);
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data)) as unknown;
  } catch { throw companyConnectorError(); }
}
