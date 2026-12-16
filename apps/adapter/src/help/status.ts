import type { BuiltinGateway } from '../llm-gateway/control.ts';
import type { Doctor } from '../runs/doctor.ts';

const issues = ['config-invalid', 'models-invalid', 'upstream-missing', 'token-missing', 'token-expired', 'not-running',
  'crashed', 'port-in-use', 'check-failed', 'unconfigured'] as const;
const refreshErrors = ['no_kerberos_ticket', 'kerberos_rejected', 'no_token_issued', 'script_failed', 'unreadable_token',
  'expired_token', 'not_windows', 'no_upstream', 'not_managed'] as const;
const runErrors = ['terminal-timeout', 'terminal-stopped', 'project-file-busy', 'project-file-denied', 'file-not-found',
  'turn-not-sent', 'turn-stopped-not-sent', 'turn-stopped-unconfirmed', 'turn-received-late', 'external-cli-start-failed',
  'external-cli-login-unavailable', 'external-cli-failed', 'external-cli-unsupported'] as const;
const states = ['serving', 'starting', 'stopped', 'not-ours', 'absent'] as const;
const installations = ['detected', 'missing', 'unknown', 'unsupported'] as const;
const logins = ['signedIn', 'signedOut', 'unknown', 'probeFailed', 'reauthRequired'] as const;
const providers = ['claude_code', 'codex_cli', 'cursor_agent', 'gemini_cli', 'antigravity_cli', 'copilot_cli'] as const;
const allowed = <T extends string>(values: readonly T[], input: unknown) => values.find(value => value === input);
const versionPattern = /^v?\d{1,5}\.\d{1,5}\.\d{1,5}(?:-preview)?$/;

export function recentHelpError(code: unknown) { return allowed(runErrors, code); }

type HelpGateway = Pick<BuiltinGateway, 'installed' | 'quickStatus'>;
type GatewayObservation = Awaited<ReturnType<HelpGateway['quickStatus']>>;

export function helpGatewayProbe(gateway?: HelpGateway | null, now = Date.now) {
  let cached: { expires: number; observation: GatewayObservation | undefined } | undefined;
  let pending: Promise<GatewayObservation | undefined> | undefined;
  let active = false;
  return async (selected: boolean) => {
    active = selected && gateway?.installed() === true;
    if (!active || !gateway) {
      cached = undefined;
      return;
    }
    if (cached && now() < cached.expires) return cached.observation;
    if (pending) return pending;
    const request = gateway.quickStatus(5000).catch(() => undefined);
    pending = request;
    const observation = await request;
    if (active) cached = { observation, expires: now() + 20_000 };
    pending = undefined;
    return observation;
  };
}

export async function helpStatus(options: {
  doctor: Doctor; probe: ReturnType<typeof helpGatewayProbe>; selected: boolean; configured: boolean; modelHealthy?: boolean;
  version: unknown; projects: number; recent: readonly unknown[]; jobHelper: 'ready' | 'unavailable' | 'unknown';
}) {
  const { doctor } = options;
  const observation = await options.probe(options.selected);
  const view = observation?.view;
  const source = options.selected ? 'built-in' : options.configured ? 'configured' : 'unconfigured';
  const state = view?.installed && observation?.raw?.ok !== true ? 'unknown' : allowed(states, view?.state) ?? 'unknown';
  const refresh = allowed(refreshErrors, view?.refreshError);
  const builtin = view ? { state: state === 'not-ours' ? 'serving' : state,
    signedIn: state === 'unknown' ? null : view.tokenPresent === true && view.tokenExpired === false,
    issueCode: state === 'unknown' ? null : allowed(issues, view.issue?.code) ?? null, signInIssueCode: refresh ?? null } : undefined;
  const gateway = options.selected ? { source, ...builtin, state: builtin?.state ?? 'unknown',
    signedIn: builtin?.signedIn ?? null, issueCode: builtin?.issueCode ?? null } : { source,
    state: options.modelHealthy ? 'serving' : 'unknown', signedIn: options.modelHealthy ? true : options.configured ? null : false,
    issueCode: !options.configured ? 'unconfigured' : options.modelHealthy === false ? 'check-failed' : null };
  const helperArea = doctor.status('helpers');
  const items = 'itemRefs' in helperArea ? helperArea.itemRefs ?? [] : [];
  const helpers = items.flatMap(ref => {
    const item = doctor.status('helpers', ref);
    if (!('values' in item)) return [];
    const provider = allowed(providers, item.values.provider);
    return provider ? [{ provider, installation: allowed(installations, item.values.installation) ?? 'unknown',
      enabled: item.values.active === true, signIn: allowed(logins, item.values.login) ?? 'unknown' }] : [];
  });
  const versions = doctor.status('versions');
  const version = typeof options.version === 'string' && versionPattern.test(options.version)
    ? options.version : 'values' in versions && versions.values.oep;
  return {
    version: typeof version === 'string' && versionPattern.test(version) ? version : 'unknown',
    gateway, helpers,
    recentErrorCodes: [...new Set([refresh, builtin?.issueCode, gateway.issueCode, ...options.recent.map(recentHelpError)].filter(Boolean))].slice(0, 12),
    jobHelper: allowed(['ready', 'unavailable', 'unknown'], options.jobHelper) ?? 'unknown', antivirusBlock: 'unknown',
    projects: Number.isSafeInteger(options.projects) && options.projects >= 0 ? options.projects : 0,
  };
}
