import { digestPattern, identifier, sha256 } from '../../../../packages/knowledge/src/snapshot.ts';
import { uuid } from '../runs/attachments.ts';
import { DelegationError, type Classification } from '../runs/delegation-ledger.ts';
import { helpers, isProvider, type SourceSubmission } from '../runs/external-ledger.ts';
import type { HelperFailureCode } from '../runs/external-failure.ts';
import { HttpError } from './errors.ts';
import type { WebMessageCode } from './messages.ts';
import type { HelperAuthAction } from '../runs/external-cli.ts';
import { isBrowserCode } from '../runs/external-login.ts';
import { geminiKeyFormat } from '../runs/external-gemini-auth.ts';

const namedGate = new Set(['external-confidential', 'external-secret', 'external-changed']);
// Failures with an additional safe explanation, and their corresponding messages.
const quoted: Record<HelperFailureCode | 'external-cli-failed' | 'external-cli-invalid-output' | 'external-cli-start-failed', WebMessageCode> = {
  'external-cli-start-failed': 'external-cli-start-failed-detail',
  'external-cli-arguments': 'external-cli-arguments-detail', 'external-cli-quota': 'external-cli-quota-detail',
  'external-cli-sign-in': 'external-cli-sign-in-detail', 'external-cli-rate-limited': 'external-cli-rate-limited-detail',
  'external-cli-model-error': 'external-cli-model-error-detail', 'external-cli-network': 'external-cli-network-detail',
  'external-cli-gemini-google-discontinued': 'external-cli-gemini-google-discontinued-detail',
  'external-cli-codex-sign-in': 'external-cli-codex-sign-in-detail',
  'external-cli-copilot-access': 'external-cli-copilot-access-detail',
  'external-cli-failed': 'external-cli-failed-detail', 'external-cli-invalid-output': 'external-cli-invalid-output-detail',
};
export const externalError = (error: DelegationError) => {
  const named = error.item && namedGate.has(error.code);
  const reported = !named && error.detail && Object.hasOwn(quoted, error.code) ? quoted[error.code as keyof typeof quoted] : undefined;
  return new HttpError(error.code === 'external-invalid-input' ? 400 : 409,
    (named ? error.code + '-item' : reported ?? error.code) as WebMessageCode,
    named ? { name: error.item! } : reported ? { detail: error.detail! } : undefined);
};
export const invalidExternal = () => new HttpError(400, 'external-invalid-input');
export const labelInput = (value: unknown): value is Classification => value === 'unclassified' || value === 'public' || value === 'confidential';
const id = (value: unknown): value is string => typeof value === 'string' && uuid.test(value);
export const hashInput = (value: unknown): value is string => typeof value === 'string' && digestPattern.test(value);
export const identifiers = (value: unknown): value is string => typeof value === 'string' && identifier.test(value);
const ids = (value: unknown, min: number, max: number): value is string[] => Array.isArray(value) &&
  value.length >= min && value.length <= max && new Set(value).size === value.length && value.every(id);

export function helperSettings(input: Record<string, unknown>) {
  // confirmEachRun, termsConfirmed and warningAccepted are accepted from older pages and ignored: enabling a helper is one
  // click, with no warning, terms checkbox or per-run confirmation (DECISIONS 2026-11-30, 1.0.23 gates). timeoutSeconds
  // and maxTurns are ignored the same way: OEP sets no run deadline or turn count for a helper (owner decision 2026-12-01).
  const { provider, enabled, confirmEachRun, termsConfirmed, revision, timeoutSeconds, maxTurns, warningAccepted, ...extra } = input;
  const legacy = (value: unknown) => value === undefined || typeof value === 'boolean';
  const legacyNumber = (value: unknown) => value === undefined || typeof value === 'number';
  if (Object.keys(extra).length || !isProvider(provider) || typeof enabled !== 'boolean' || !legacy(confirmEachRun) ||
      !legacy(termsConfirmed) || !legacy(warningAccepted) || !legacyNumber(timeoutSeconds) || !legacyNumber(maxTurns) ||
      typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1) throw invalidExternal();
  return { provider, enabled, revision };
}

export function helperAuth(input: Record<string, unknown>) {
  const { provider, action, key, exchange, ...extra } = input;
  if (!isProvider(provider) || Object.keys(extra).length ||
      exchange !== undefined && (!id(exchange) || action !== 'cli' && action !== 'device') ||
      provider === 'antigravity_cli' && action !== 'logout' && (action !== 'cli' || !id(exchange)) ||
      (provider === 'cursor_agent' || provider === 'gemini_cli' || provider === 'copilot_cli') && action === 'cli' && !id(exchange)) throw invalidExternal();
  let request: HelperAuthAction;
  if (action === 'key' && typeof key === 'string' && geminiKeyFormat.test(key)) request = { action, key };
  else if ((action === 'cli' || action === 'logout') && key === undefined) request = { action };
  else if (provider === 'gemini_cli' && action === 'remove-key' && key === undefined) request = { action };
  else if ((provider === 'codex_cli' || provider === 'copilot_cli') && action === 'device' && id(exchange) && key === undefined) request = { action };
  else throw invalidExternal();
  return { provider, request, exchange: typeof exchange === 'string' ? exchange : undefined };
}

export function helperAuthPrompt(input: Record<string, unknown>) {
  const { exchange, action, code, ...extra } = input;
  if (!id(exchange) || Object.keys(extra).length) throw invalidExternal();
  if (action === 'poll' && code === undefined) return { exchange, action } as const;
  if (action === 'cancel' && code === undefined) return { exchange, action } as const;
  if (action === 'code' && isBrowserCode(code)) return { exchange, action, code } as const;
  throw invalidExternal();
}

export function externalWorkspaceInput(input: Record<string, unknown>) {
  const { workspaceId, classification, ...extra } = input;
  if (typeof workspaceId !== 'string' || !/^[a-z\d_-]{1,80}$/.test(workspaceId) ||
      !labelInput(classification) || Object.keys(extra).length) throw invalidExternal();
  return { workspaceId, classification };
}

export function sourceInput(input: Record<string, unknown>): SourceSubmission {
  if (input.kind === 'workspace') {
    const { kind, folder, path, ...extra } = input;
    if (hashInput(folder) && typeof path === 'string' && path.length <= 1024 && !Object.keys(extra).length) return { kind, folder, path };
  } else if (input.kind === 'citation') {
    const { kind, vault, revision, passage, sha256, ...extra } = input;
    if (identifiers(vault) && identifiers(revision) && identifiers(passage) && hashInput(sha256) &&
        !Object.keys(extra).length) return { kind, vault, revision, passage, sha256 };
  } else if ((input.kind === 'owner_text' || input.kind === 'derived') && typeof input.text === 'string' &&
      input.text.trim() && input.text.isWellFormed() && input.text.length <= 16_000 && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(input.text)) {
    const { kind, text, ...extra } = input;
    if (kind === 'owner_text' && extra.ownerAuthored === true && Object.keys(extra).length === 1) return { kind, text };
    if (kind === 'derived' && ids(extra.sources, 1, 4) && Object.keys(extra).length === 1) return { kind, text, sources: extra.sources };
  }
  throw invalidExternal();
}

export function snapshotInput(input: Record<string, unknown>) {
  const { runId, provider, taskId, inputs, ...extra } = input;
  if (!id(runId) || !isProvider(provider) || !id(taskId) || !ids(inputs, 0, 4) || inputs.includes(taskId) ||
      Object.keys(extra).length) throw invalidExternal();
  return { runId, provider, taskId, inputs, specialistId: helpers[provider].id };
}

export const folderChoices = (folders: string[]) => folders.map((path) => ({ id: sha256(path), path }));
