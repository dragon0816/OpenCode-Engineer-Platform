import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { HttpError } from '../http/errors.ts';
import { objectRecord } from '../opencode/tool-transport.ts';
import { readUserCredentials, type CredentialEnvironment } from './custom-mcp-credentials.ts';
import { openWorkspaceFile } from './workspace.ts';
import { githubSettings, readGitHub } from './company-github.ts';
import { jiraSettings, readJira } from './company-jira.ts';

export type RecordValue = Record<string, unknown>;
export const badCompanyInput = () => new HttpError(422, 'company-workflow-input');
export const companyConnectorError = () => new HttpError(422, 'company-workflow-connector');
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
const credentialName = /^OEP_COMPANY_[A-Z0-9_]{1,55}$/;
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
  try {
    const { data } = openWorkspaceFile(root, 'company-workflows.json', 64 * 1024);
    const profiles = record(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data)));
    if (!Object.hasOwn(profiles, profile)) throw companyConnectorError();
    return record(profiles[profile]);
  } catch { throw companyConnectorError(); }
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
        if (!credentialName.test(github.credential)) throw companyConnectorError();
        return { github, endpoint: github.endpoint, credential: github.credential };
      }
      if (operation === 'weekly.repository-issues') throw companyConnectorError();
      if (operation === 'weekly.issues' && configured['weekly.jira'] !== undefined) {
        const jira = jiraSettings(configured['weekly.jira']);
        if (!credentialName.test(jira.credential)) throw companyConnectorError();
        return { jira, endpoint: jira.endpoint, credential: jira.credential };
      }
      const settings = record(configured[operation]);
      const endpoint = companyEndpoint(settings.endpoint);
      if (settings.credential !== undefined && !credentialName.test(string(settings.credential))) throw companyConnectorError();
      return { endpoint, credential: settings.credential as string | undefined };
    } catch { throw companyConnectorError(); }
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
      const token = credential && this.readCredentials([credential])[credential];
      if (credential && (!token || /[\p{Cc}]/u.test(token))) throw companyConnectorError();
      if (jira && token) {
        const authorization = jira.auth === 'basic' ? 'Basic ' + Buffer.from(token).toString('base64') : 'Bearer ' + token;
        return await readJira(jira, this.transport, authorization, input, signal);
      }
      if (token && /\s/.test(token)) throw companyConnectorError();
      if (github && token) return await readGitHub(github, this.transport, token, input, signal);
      const response = await this.transport(endpoint, { method: 'POST', redirect: 'error', signal,
        headers: { 'Content-Type': 'application/json', Accept: 'application/json',
          ...(token && { Authorization: 'Bearer ' + token }), ...(runId && { 'Idempotency-Key': runId }) },
        body: JSON.stringify({ version: 1, operation, ...input }) });
      return await readConnectorResponse(response);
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
