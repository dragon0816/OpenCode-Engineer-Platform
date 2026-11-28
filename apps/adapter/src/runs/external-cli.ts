import { win32 } from 'node:path';
import { DelegationError } from './delegation-ledger.ts';
import type { Provider } from './external-ledger.ts';

export type CliVersion = `${number}.${number}.${number}` | `${number}.${number}.${number}-${string}`;
const cursorVersion = /^\d{4}\.\d{1,2}\.\d{1,2}(?:-\d{2}-\d{2}-\d{2})?-[a-f0-9]{7,40}$/;
const semver = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/;
export const validCliVersion = (provider: Provider, version: unknown): version is CliVersion =>
  typeof version === 'string' && (provider === 'cursor_agent' ? cursorVersion : semver).test(version);
export type LoginState = 'unknown' | 'signedIn' | 'signedOut' | 'probeFailed' | 'reauthRequired';
export type HelperAuthAction = { action: 'cli' | 'device' | 'logout' } | { action: 'key'; key: string };
// Why the last isolation check did not verify the boundary: another helper operation held it, the
// administrator setup is missing or belongs to another owner or data folder, the access probe failed, or the
// check timed out. It carries no paths or provider output.
export type IsolationIssue = 'busy' | 'setup' | 'mismatch' | 'probe' | 'timeout' | 'failed';
export type HelperStatus = {
  installation: 'unknown' | 'missing' | 'detected' | 'unsupported';
  isolation: 'unavailable' | 'verified';
  issue?: IsolationIssue;
  login: LoginState;
  version?: CliVersion;
  pinnedVersion?: CliVersion;
  account?: string;
  projectAccessReview?: true;
};

export const unavailableHelper: HelperStatus = { installation: 'unknown', isolation: 'unavailable', login: 'unknown' };
export const helperReady = (status: HelperStatus) =>
  status.isolation === 'verified' && status.installation === 'detected' && status.login === 'signedIn';

const codexAuth = ['-c', 'cli_auth_credentials_store="keyring"'];
// Restricted mode requires Claude Code 2.1.248 or later, where the tool is named Agent.
const claudeTools = 'Read,Glob,Grep,Edit,Write,Agent';
const codexConfig = [
  'features.hooks=false', 'features.plugins=false', 'features.apps=false', 'features.memories=false',
  'features.goals=false', 'features.multi_agent=true', 'web_search="disabled"', 'mcp_servers={}',
  'sandbox_workspace_write.network_access=false', 'check_for_update_on_startup=false', 'windows.sandbox="mxc"',
];
// Gemini CLI runs headless from the piped task. Edits are approved automatically; the shell, web and memory tools are
// excluded here and again by the pinned system settings file that the helper setup installs next to the package.
// The copy is trusted for the session because Gemini refuses untrusted folders in headless mode; the copy never
// contains .gemini, GEMINI.md or .env files.
const geminiExcludedTools = 'run_shell_command,web_fetch,google_web_search,save_memory';
const geminiRun = ['--output-format', 'json', '--approval-mode', 'auto_edit', '--skip-trust', '--extensions', 'none',
  '--exclude-tools', geminiExcludedTools];
// Gemini CLI has no sign-in command. Signing in with Google runs a model listing, which needs the account, and ends
// without a model turn. Gemini CLI also has no status or sign-out command: the helper launcher answers both itself from
// its credential store and the helper profile, so they take no arguments.
const geminiLogin = ['--list-models', '--output-format', 'json'];

export function cliEnvironment(provider: Provider, paths: {
  windows: string; runtime: string; profile: string; localAppData: string; roaming: string; home: string; scratch: string;
}) {
  if (Object.values(paths).some((path) => !/^[a-z]:\\[^\u0000-\u001f;]*$/i.test(path) || win32.normalize(path) !== path)) {
    throw new DelegationError('external-isolation-unavailable');
  }
  return {
    SystemRoot: paths.windows, WINDIR: paths.windows, PATH: `${paths.runtime};${win32.join(paths.windows, 'System32')}`,
    USERPROFILE: paths.profile, APPDATA: paths.roaming, LOCALAPPDATA: paths.localAppData, TMP: paths.scratch, TEMP: paths.scratch,
    ...(provider === 'codex_cli' ? { CODEX_HOME: paths.home } : provider === 'claude_code' ?
      { CLAUDE_CONFIG_DIR: paths.home, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' } : provider === 'gemini_cli' ?
      { GEMINI_CLI_HOME: paths.home, GEMINI_CLI_SYSTEM_SETTINGS_PATH: win32.join(paths.runtime, 'gemini-package', 'oep-settings.json'),
        GEMINI_CLI_NO_RELAUNCH: 'true', NO_BROWSER: 'true' } :
      { CURSOR_CONFIG_DIR: paths.home, CURSOR_DATA_DIR: paths.scratch, CURSOR_INVOKED_AS: 'cursor-agent', NO_OPEN_BROWSER: '1' }),
  };
}

export function cliArgs(provider: Provider, operation: 'version' | 'login' | 'run', turns = 0) {
  if (operation === 'version') return ['--version'];
  if (provider === 'gemini_cli') return operation === 'login' ? [] : [...geminiRun];
  if (provider === 'cursor_agent') {
    if (operation === 'login') return ['status', '--format', 'json'];
    return ['--print', '--output-format', 'json', '--sandbox', 'disabled'];
  }
  if (provider === 'codex_cli') {
    if (operation === 'login') return [...codexAuth, '-c', 'check_for_update_on_startup=false', 'login', 'status'];
    return ['--ask-for-approval', 'never', ...codexAuth, ...codexConfig.flatMap((value) => ['-c', value]),
      'exec', '--json', '--ephemeral', '--ignore-user-config', '--ignore-rules', '--sandbox', 'workspace-write', '--skip-git-repo-check', '-'];
  }
  if (operation === 'login') return ['auth', 'status'];
  if (!Number.isSafeInteger(turns) || turns < 1) throw new DelegationError('external-budget-unavailable');
  return ['--print', '--input-format', 'text', '--output-format', 'json', '--no-session-persistence', '--safe-mode',
    '--restricted', '--permission-mode', 'dontAsk', '--tools', claudeTools, '--allowedTools', claudeTools,
    '--disallowedTools', 'mcp__*', 'Bash', 'PowerShell', 'WebSearch', 'WebFetch', 'Agent(web-fetch)', '--max-turns', String(turns)];
}

export function cliAuthArgs(provider: Provider, action: HelperAuthAction['action']) {
  if (provider === 'claude_code') return action === 'key' ? [] : ['auth', action === 'logout' ? 'logout' : 'login'];
  if (provider === 'cursor_agent') return action === 'key' ? [] : [action === 'logout' ? 'logout' : 'login'];
  if (provider === 'gemini_cli') return action === 'cli' ? [...geminiLogin] : [];
  const config = [...codexAuth, '-c', 'check_for_update_on_startup=false'];
  if (action === 'logout') return [...config, 'logout'];
  const flag = action === 'key' ? '--with-api-key' : action === 'device' ? '--device-auth' : undefined;
  return [...config, 'login', ...(flag ? [flag] : [])];
}

export function cliVersion(provider: Provider, output: string): CliVersion | undefined {
  if (provider === 'cursor_agent' || provider === 'gemini_cli') {
    const value = output.trim();
    return validCliVersion(provider, value) ? value : undefined;
  }
  const pattern = provider === 'codex_cli' ? /^codex-cli (\d{1,5}\.\d{1,5}\.\d{1,5})$/ : /^(\d{1,5}\.\d{1,5}\.\d{1,5}) \(Claude Code\)$/;
  return pattern.exec(output.trim())?.[1] as CliVersion | undefined;
}

function object(input: string): Record<string, unknown> {
  const data: unknown = JSON.parse(input);
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Expected a CLI protocol object');
  return data as Record<string, unknown>;
}

const accountEmail = (email: unknown) => typeof email === 'string' && email.length <= 254 &&
  /^[a-z\d.!#$%&'*+/=?^_`{|}~-]{1,64}@[a-z\d-]+(?:\.[a-z\d-]+)+$/i.test(email) ? email : undefined;

export function cliLoginDetails(provider: Provider, exit: number, output: string): Pick<HelperStatus, 'login' | 'account'> {
  const value = output.trim();
  if (provider === 'gemini_cli') {
    // The helper launcher's own answer: the Gemini auth type it would use, and the Google account Gemini recorded.
    try {
      const { authType, account } = object(value);
      if (exit === 0 && (authType === 'oauth-personal' || authType === 'gemini-api-key')) {
        const email = authType === 'oauth-personal' ? accountEmail(account) : undefined;
        return { login: 'signedIn', ...(email && { account: email }) };
      }
      if (exit === 1 && authType === 'none') return { login: 'signedOut' };
    } catch { /* Discard raw status output. */ }
    return { login: 'probeFailed' };
  }
  if (provider === 'cursor_agent') {
    if (exit === 0) {
      try {
        const { status, isAuthenticated } = object(value);
        if (status === 'authenticated' && isAuthenticated === true) return { login: 'signedIn' };
        if (status === 'unauthenticated' && isAuthenticated === false) return { login: 'signedOut' };
        if (status === 'partially-authenticated' && isAuthenticated === false) return { login: 'reauthRequired' };
      } catch { /* Discard raw status output. */ }
    }
    return { login: 'probeFailed' };
  }
  if (provider === 'codex_cli') {
    if (exit === 0 && /^(?:Logged in using ChatGPT|Logged in using an API key(?: - [^\r\n]{1,128})?|API key configured - [^\r\n]{1,128}(?:\r?\nAuthentication is checked when you send a request\.)?)$/.test(value)) {
      return { login: 'signedIn' };
    }
    if (exit === 1 && value === 'Not logged in') return { login: 'signedOut' };
    if (exit === 1 && /^(?:Login expired|(?:Error checking login status: )?(?:The )?(?:access |refresh )?token (?:has )?expired)[.!]?$/i.test(value)) {
      return { login: 'reauthRequired' };
    }
    return { login: 'probeFailed' };
  }
  try {
    const { loggedIn, authMethod, loginExpiresAt, email } = object(value);
    if (typeof loggedIn === 'boolean' && (authMethod === 'claude.ai' || authMethod === 'api_key' || authMethod === 'none') &&
        typeof loginExpiresAt === 'string' && Date.parse(loginExpiresAt) <= Date.now()) return { login: 'reauthRequired' };
    if (exit === 0 && loggedIn === true && (authMethod === 'claude.ai' || authMethod === 'api_key')) {
      const account = accountEmail(email);
      return { login: 'signedIn', ...(account && { account }) };
    }
    if (exit === 1 && loggedIn === false && authMethod === 'none') return { login: 'signedOut' };
  } catch {
    if (exit === 1 && /^(?:Not logged in|Not logged in\. Run claude auth login\.)$/i.test(value)) return { login: 'signedOut' };
    if (exit === 1 && /^(?:Login expired|(?:OAuth )?token (?:has )?expired)[.!]?$/i.test(value)) return { login: 'reauthRequired' };
    if (exit === 0 && /^(?:Logged in (?:with|using) (?:Claude\.ai|Claude subscription|Claude account|an API key))\.?$/i.test(value)) {
      return { login: 'signedIn' };
    }
  }
  return { login: 'probeFailed' };
}

export const cliLogin = (provider: Provider, exit: number, output: string) => cliLoginDetails(provider, exit, output).login;

export function checkCliResult(provider: Provider, output: string) {
  try {
    if (provider === 'gemini_cli') {
      const { response, error } = object(output);
      if (error === undefined && typeof response === 'string') return response;
    } else if (provider !== 'codex_cli') {
      const result = object(output);
      if (result.type === 'result' && result.subtype === 'success' && result.is_error === false && typeof result.result === 'string') {
        return result.result;
      }
    } else {
      const events = output.trimEnd().split(/\r?\n/).map(object);
      if (events[0]?.type === 'thread.started' && events.at(-1)?.type === 'turn.completed' &&
          events.filter(({ type }) => type === 'turn.started').length === 1 &&
          events.filter(({ type }) => type === 'turn.completed').length === 1 &&
          events.every(({ type }) => typeof type === 'string' && type !== 'error' && type !== 'turn.failed')) {
        return events.flatMap(({ type, item }) => {
          if (type !== 'item.completed' || !item || typeof item !== 'object') return [];
          const message = item as Record<string, unknown>;
          return message.type === 'agent_message' && typeof message.text === 'string' ? [message.text] : [];
        }).join('\n');
      }
    }
  } catch { /* Discard raw CLI output on protocol errors. */ }
  throw new DelegationError('external-cli-invalid-output');
}
