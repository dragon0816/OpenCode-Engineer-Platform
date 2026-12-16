import { existsSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { uuid } from './attachments.ts';
import { DelegationError } from './delegation-ledger.ts';
import type { Provider } from './external-ledger.ts';
import type { ModelSelection } from './helper-models.ts';

export type CliVersion = `${number}.${number}.${number}` | `${number}.${number}.${number}-${string}`;
const cursorVersion = /^\d{4}\.\d{1,2}\.\d{1,2}(?:-\d{2}-\d{2}-\d{2})?-[a-f0-9]{7,40}$/;
const semver = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/;
export const validCliVersion = (provider: Provider, version: unknown): version is CliVersion =>
  typeof version === 'string' && (provider === 'cursor_agent' ? cursorVersion : semver).test(version);
export type LoginState = 'unknown' | 'signedIn' | 'signedOut' | 'probeFailed' | 'reauthRequired';
export type HelperAuthAction = { action: 'cli' | 'device' | 'logout' | 'remove-key' } | { action: 'key'; key: string };
// Why the last check could not finish: it ran out of time, or the CLI could not be started or read. It carries no
// paths or provider output.
export type HelperIssue = 'timeout' | 'failed' | 'options-probe-failed' | 'options-probe-timeout' |
  'antigravity-settings-rejected' | 'antigravity-preparing' | 'antigravity-cleanup-pending';
export type HelperStatus = {
  installation: 'unknown' | 'missing' | 'detected' | 'unsupported';
  issue?: HelperIssue;
  login: LoginState;
  version?: CliVersion;
  account?: string;
  geminiKeySource?: 'stored' | 'environment' | 'google-environment';
  geminiKeyStorage?: true;
  geminiKeyReadFailed?: true;
  geminiGoogleSignInDiscontinued?: boolean;
  /**
   * Set when this version of the CLI does not accept what OEP passes on a run (see cliArgumentChecks): the CLI's own
   * sanitized words, or the options its help does not list. Found before the owner's first turn, without a model call.
   */
  arguments?: string;
};

export const unavailableHelper: HelperStatus = { installation: 'unknown', login: 'unknown' };
export const helperOutputLimit = 200_000;
export const helperReady = (status: HelperStatus) => status.installation === 'detected' && status.login === 'signedIn';
// Doctor reports whether the CLI was found, whether it is signed in, whether it accepts OEP's arguments, and its version.
// A CLI that rejects the arguments is still offered (it is a warning, not a gate): the check reads the CLI's help, and a
// CLI may accept more than its help lists.
export const helperDoctorReason = (status: HelperStatus, provider?: Provider) => status.issue ?? (status.installation === 'missing' ? 'not-found' :
  status.installation === 'unsupported' ? 'failed' : status.geminiKeyReadFailed ? 'gemini-key-read-failed' :
    status.installation === 'detected' && status.login !== 'signedIn' &&
      !(provider === 'antigravity_cli' && status.login === 'unknown') ? 'signed-out' :
    status.arguments ? 'arguments-rejected' : undefined);
export const helperDoctorState = (status: HelperStatus, provider?: Provider) => status.issue === 'antigravity-preparing' ? 'unknown' :
  helperReady(status) && !helperDoctorReason(status, provider) ? 'ok' :
  helperDoctorReason(status, provider) ? 'degraded' : 'unknown';

const codexAuth = ['-c', 'cli_auth_credentials_store="keyring"'];
// Restricted mode requires Claude Code 2.1.248 or later, where the tool is named Agent.
const claudeTools = 'Read,Glob,Grep,Edit,Write,Agent,WebSearch,WebFetch';
const claudeWebDeny = [
  'localhost', 'localhost.', '*.localhost', '*.localhost.', '0.*.*.*', '127.0.0.1', '127.*.*.*',
  '10.*.*.*', '192.168.*.*', '169.254.*.*',
  ...Array.from({ length: 16 }, (_, index) => `172.${16 + index}.*.*`),
  '[::]', '[::1]', '[::ffff:*]', '[fc*]', '[fd*]', '[fe8*]', '[fe9*]', '[fea*]', '[feb*]',
].map((host) => `WebFetch(domain:${host})`);
const codexConfig = [
  'features.hooks=false', 'features.plugins=false', 'features.apps=false', 'features.memories=false',
  'features.goals=false', 'features.multi_agent=true', 'mcp_servers={}',
  // A Skill's agents/openai.yaml can name MCP servers that Codex would otherwise offer to install into ~/.codex and start,
  // outside OEP's program trust (on by default in 0.174.0; an older Codex ignores the unknown feature).
  'features.skill_mcp_dependency_install=false',
  'sandbox_workspace_write.network_access=false', 'check_for_update_on_startup=false', 'windows.sandbox="mxc"',
];
const toml = (value: string) => JSON.stringify(value);
const tomlList = (values: readonly string[]) => `[${values.map(toml).join(', ')}]`;

/**
 * The oldest Codex whose `-c agents.<role>.description/config_file` OEP relies on. Checked offline on 0.174.0 with
 * `codex debug prompt-input` (no model call): the role is listed among spawn_agent's agent types with its description, and
 * the run's other settings are unchanged. Older versions get the agent templates as Skills.
 */
export const codexAgentRoleMinimum = '0.174.0';

/** How a Codex of this version gets plugin agent templates: as Codex agent roles, or as Skills; undefined when unknown. */
export function codexAgentMode(version?: string): 'roles' | 'skills' | undefined {
  const parts = version?.split('-')[0].split('.').map(Number);
  if (!parts || parts.length !== 3 || parts.some(part => !Number.isSafeInteger(part))) return;
  const want = codexAgentRoleMinimum.split('.').map(Number);
  for (let index = 0; index < 3; index++) {
    if (parts[index] !== want[index]) return parts[index] > want[index] ? 'roles' : 'skills';
  }
  return 'roles';
}

/**
 * The `-c` settings of an agent's plugins on Codex (codex-helper.ts): one MCP server started by OEP's launcher, which reads
 * its settings from `variable` (forwarded to that server only); a Codex agent role; the shell exclusion of the servers'
 * variables. The argument check passes the same shapes with placeholder values.
 */
export function codexPluginServerSetting(name: string, command: string, args: readonly string[], env: Record<string, string>,
  variable: string, deniedTools: readonly string[]) {
  const vars = Object.entries(env).map(([key, value]) => `${key} = ${toml(value)}`);
  return `mcp_servers.${name}={ command = ${toml(command)}, args = ${tomlList(args)}, env = { ${vars.join(', ')} }, ` +
    `env_vars = ${tomlList([variable])}, startup_timeout_sec = 30` +
    (deniedTools.length ? `, disabled_tools = ${tomlList(deniedTools)}` : '') + ' }';
}
export const codexRoleSettings = (role: string, description: string, file: string) =>
  ['-c', `agents.${role}.description=${toml(description)}`, '-c', `agents.${role}.config_file=${toml(file)}`];
export const codexShellExclusion = (names: readonly string[]) => `shell_environment_policy.exclude=${tomlList(names)}`;

/** Plugin settings with placeholder values, for the argument check of a Codex that would get them on a run. */
function codexPluginCheckArgs(version?: CliVersion) {
  return ['-c', codexPluginServerSetting('oep_check', 'node', ['launcher.mjs', '--env', 'OEP_CHECK'], { OEP_CHECK_PATH: 'check' },
    'OEP_CHECK', ['tool']), ...(codexAgentMode(version) === 'roles' ? codexRoleSettings('oep_check', 'Check', 'oep_check.toml') : []),
  '-c', codexShellExclusion(['OEP_CHECK'])];
}
function cliBefore(version: CliVersion | undefined, minorVersion: number) {
  const [major, minor] = version?.split('.').map(Number) ?? [];
  return major === 0 && minor < minorVersion;
}
const geminiRun = ['--output-format', 'json', '--approval-mode', 'auto_edit', '--skip-trust', '--extensions', 'none'];
const geminiExcludedTools = 'run_shell_command,save_memory';
type GeminiPolicyFlag = '--policy' | '--admin-policy';
export type GeminiRunPolicy = { root: string; flags: readonly GeminiPolicyFlag[] };

export function geminiPolicyFlags(help: string): GeminiPolicyFlag[] {
  const flags: GeminiPolicyFlag[] = ['--policy', '--admin-policy'];
  return flags.filter(flag => new RegExp(`^\\s*(?:-\\w,\\s*)?${flag}(?![\\w-])`, 'm').test(help));
}

export function geminiRunWithPolicy(flags: readonly GeminiPolicyFlag[], path: string) {
  return [...geminiRun, ...flags.flatMap(flag => [flag, path])];
}
/**
 * GitHub Copilot CLI (PROPOSAL_COPILOT_HELPER.md), checked against the help of the pinned 1.0.119:
 * - the prompt arrives on standard input (a piped prompt runs without a terminal) and the reply is the plain text
 *   Copilot prints with `--silent`;
 * - `--no-auto-update` keeps the installed version; `--no-custom-instructions` skips AGENTS.md, CLAUDE.md,
 *   .github/copilot-instructions.md and the like; `--disable-builtin-mcps` turns off the GitHub MCP servers;
 * - the model sees only the file tools: view, create, edit, apply_patch, glob and grep (no shell, web fetch, MCP, task
 *   agents, Skills or memory). A non-interactive run denies every request no rule allows; the deny rules for shell, URL
 *   access and memory win over every allow, and secret-bearing names cannot be read;
 * - file access is limited to the working directory (`--disallow-temp-dir` drops the system temp folder). Edits are
 *   allowed there only: a run that is given a project or allowed folders (`--add-dir`) denies every write, so it reads
 *   them in place and proposes no edits, as Cursor Agent does.
 * With COPILOT_ALLOW_PROCESS_SPAWN=0 (external-copilot.ts) Copilot starts no process at all.
 */
const copilotTools = ['view', 'create', 'edit', 'apply_patch', 'glob', 'grep', 'rg'];
const copilotRun = () => ['--no-auto-update', '--output-format', 'text', '--silent', '--no-custom-instructions', '--disable-builtin-mcps',
  '--disallow-temp-dir', '--no-ask-user', '--no-eager-powershell-resolution', '--available-tools', ...copilotTools,
  '--deny-tool=shell', '--deny-tool=url', '--deny-tool=memory', ...blockedReadRules()];
/** The names Claude Code may not read (blockedReadGlobs), and Copilot's own home folder and repository MCP settings. */
function blockedReadRules() {
  return [...blockedReadGlobs, '.copilot', '.copilot.*', '.copilot/**', '.github/mcp.json']
    .map(glob => `--deny-tool=read(${glob})`);
}
/**
 * What Copilot loads as trusted configuration from a folder it is given with --add-dir (`.github/skills`, `.github/agents`,
 * `copilot --help`), and the other Skill and agent folders Copilot reads in a project (`copilot help skills`). A bound
 * project or allowed folder that has one is refused: OEP never changes the owner's folder, and Copilot has no option to
 * read a folder without loading them.
 */
export const copilotFolderConfiguration = ['.github/skills', '.github/agents', '.agents', '.claude/skills', '.claude/agents',
  '.claude/commands', '.copilot'];
const copilotFolder = (folder: string) => {
  copilotPath(folder);
  if (copilotFolderConfiguration.some(name => existsSync(join(folder, ...name.split('/'))))) {
    throw new DelegationError('external-copilot-project-config');
  }
  return folder;
};
/** Copilot's rules and folder options name paths as text: a comma or a parenthesis in a path cannot be passed safely. */
const copilotPath = (path: string) => {
  if (/[,()]/.test(path)) throw new DelegationError('external-copilot-path');
  return path;
};

// Gemini CLI has no sign-in command. Signing in with Google runs a model listing, which needs the account, and ends
// without a model turn. Gemini CLI also has no status or sign-out command: OEP answers both from the files Gemini keeps
// in the owner's profile, so they take no arguments.
const geminiLogin = ['--list-models', '--output-format', 'json'];

/**
 * Variables of the owner's environment that would change what Copilot loads or which account it uses, and so never reach
 * it: every `COPILOT_*` and `GITHUB_COPILOT_*` setting (tokens, model providers that bypass the GitHub account, extra
 * instruction and Skill folders, allow-all, prompt-mode hooks and workspace MCP), the GitHub CLI's token, host and
 * folder (Copilot signs in with them before its own sign-in), OpenTelemetry export and the indexer settings.
 */
const copilotOwnerVariable = /^(?:COPILOT_|GITHUB_COPILOT_|GH_TOKEN$|GITHUB_TOKEN$|GH_ENTERPRISE_TOKEN$|GITHUB_ENTERPRISE_TOKEN$|GH_HOST$|GH_CONFIG_DIR$|OTEL_|USE_TGREP|TGREP_|USE_BUILTIN_RIPGREP$)/i;

// Variables of the OEP service itself, including its gateway credentials, never reach a helper. Everything else is the
// owner's own environment, as in the owner's terminal.
const serviceVariable = /^(?:OEP_|OPENCODE_|LITELLM_|NODE_OPTIONS$|NODE_TEST_CONTEXT$|ELECTRON_RUN_AS_NODE$)/i;

export function helperEnvironment(provider: Provider, owner: NodeJS.ProcessEnv, operation: 'probe' | 'login' | 'run') {
  const environment: Record<string, string> = {};
  for (const name of Object.keys(owner)) {
    if (serviceVariable.test(name)) continue;
    const value = owner[name];
    if (value !== undefined) environment[name] = value;
  }
  // Sign-in opens the browser as the CLI does. Checks and headless work never open one.
  if (operation !== 'login') {
    if (provider === 'gemini_cli') environment.NO_BROWSER = 'true';
    if (provider === 'cursor_agent') environment.NO_OPEN_BROWSER = '1';
  }
  // Copilot gets its own home and settings from the launcher (external-copilot.ts); the owner's Copilot settings,
  // tokens and GitHub CLI sign-in stay out.
  if (provider === 'copilot_cli') {
    for (const name of Object.keys(environment)) if (copilotOwnerVariable.test(name)) delete environment[name];
  }
  if (provider === 'gemini_cli') {
    // The direct launcher injects one selected key for a run. Probes and explicit Google sign-in receive neither key.
    for (const name of Object.keys(environment)) {
      if (/^(?:GEMINI_API_KEY|GOOGLE_API_KEY|GOOGLE_GENAI_USE_GCA)$/i.test(name)) delete environment[name];
    }
    if (operation !== 'probe') environment.GOOGLE_GENAI_USE_GCA = 'true';
  }
  return environment;
}

/**
 * What a helper run may read besides its own folder: the bound project folder, read in place and never written, and the
 * paths the owner allowed in this conversation (DECISIONS 2026-12-07). Each is an absolute Windows path.
 */
export type HelperAccess = { project?: string; grants: readonly string[] };

/**
 * Claude Code matches file rules against POSIX-style paths: C:\Users\x becomes //c/Users/x (and \\server\share
 * becomes ///server/share). Gitignore pattern characters in a name are escaped so that they match only themselves.
 */
export function claudePathRule(path: string) {
  const unc = /^\\\\[^\\/]/.test(path);
  const drive = /^([a-z]):[\\/]?(.*)$/i.exec(path);
  const rest = unc ? path.slice(2) : drive?.[2];
  if (rest === undefined || !drive && !unc) throw new DelegationError('external-invalid-input');
  const escaped = rest.split(/[\\/]+/).filter(Boolean).map(part => part.replace(/[\\*?[\]!#]/g, '\\$&')).join('/');
  return (unc ? '///' : '//' + drive![1].toLowerCase() + '/') + escaped;
}

const isFolder = (path: string) => { try { return statSync(path).isDirectory(); } catch { return false; } };
const isFile = (path: string) => { try { return statSync(path).isFile(); } catch { return false; } };

/**
 * The names the project copy used to leave out (`blockedExternalName`), as gitignore globs below a readable folder.
 * Helpers that read in place are kept from them by rule where the CLI has one, and by the prompt everywhere.
 */
export const blockedReadGlobs = [
  ...['.git', '.env', '.ssh', '.claude', '.codex', 'credentials', 'secrets'].flatMap(name => [name, name + '.*', name + '/**']),
  '.oep', '.oep/**', 'AGENTS.md', 'CLAUDE.md', '.mcp.json', '*.pem', '*.pfx', '*.key'];

/**
 * What keeps Cursor Agent from editing files on a project turn: the `ask` mode (it answers and reads only), and its local
 * sandbox, because Cursor enforces `ask` on its server and `--sandbox disabled` leaves no local policy (review M-a).
 */
export const cursorReadOnly = ['--mode', 'ask', '--sandbox', 'enabled'];
/** Whether this Cursor Agent has the read-only mode a project turn needs (its help lists `--mode` and `--sandbox`). */
export const cursorReadOnlyCheck: ArgumentCheck = { kind: 'options', args: ['--help'], listed: ['--mode', '--sandbox'] };
/** Whether a Cursor help text offers `ask` among the `--mode` values, not only the option itself. */
export function cursorHelpOffersAsk(help: string) {
  const lines = help.split(/\r?\n/);
  const start = lines.findIndex(line => /(?:^|[\s,])--mode(?![\w-])/.test(line));
  if (start === -1) return false;
  // The option's description runs until the next line that starts another option.
  const end = lines.findIndex((line, index) => index > start && /^\s*-/.test(line));
  return /(?:^|[^\w-])["']?ask["']?(?![\w-])/i.test(lines.slice(start, end === -1 ? undefined : end).join(' ').replace(/--mode/, ''));
}

/**
 * The run arguments that let a helper read the project folder and the allowed paths.
 * - Claude Code: `--add-dir` for each readable folder, because `--restricted` keeps its file tools inside its working
 *   directories and a read rule alone does not reach past them. Under `--safe-mode` (project turns) or OEP's help
 *   settings (help turns), `--add-dir` loads none of the folder's own CLAUDE.md, skills, hooks or settings (checked with
 *   Claude Code 2.1.337, DECISIONS 2026-12-07). An allowed file brings its folder, since `--add-dir` takes folders, and
 *   every other entry there gets a read deny rule (claudeFileGrants). A deny rule for every edit inside them (deny rules
 *   win over the plain Edit and Write tools it is allowed), and read deny rules for secret-bearing names inside readable
 *   folders.
 * - Gemini CLI: the folders as workspace directories; its policy lets it write only in its own folder and keeps it from
 *   secret-bearing names (external-gemini-policy.ts).
 * - Cursor Agent runs in its read-only `ask` mode with its local sandbox on (`--sandbox disabled` would leave nothing
 *   local to keep it out of the real folder). It answers but proposes no edits on a project turn. On Windows, where
 *   Cursor has no sandbox, the executor refuses such a turn before Cursor starts.
 * - Codex reads in place under its sandbox, which lets it write only in its own folder. Antigravity is told the paths in
 *   the prompt.
 * - Copilot gets the folders with `--add-dir` and runs read-only (every write denied), because a folder it may read is
 *   also one it may write. Allowed single files are named in the prompt only.
 */
export function accessArgs(provider: Provider, access?: HelperAccess) {
  const none = { read: [] as string[], deny: [] as string[], include: [] as string[], mode: [] as string[], add: [] as string[] };
  if (!access) return none;
  const paths = [...access.project ? [access.project] : [], ...access.grants];
  if (provider === 'claude_code') {
    const folders = paths.filter(isFolder);
    const rule = (path: string) => claudePathRule(path) + (folders.includes(path) ? '/**' : '');
    const secrets = folders.flatMap(folder => blockedReadGlobs.map(glob => `Read(${claudePathRule(folder)}/**/${glob})`));
    const files = claudeFileGrants(paths, folders);
    const edits = [...paths.map(path => `Edit(${rule(path)})`), ...files.parents.map(parent => `Edit(${claudePathRule(parent)}/**)`)];
    return { ...none, add: [...folders, ...files.parents], read: paths.map(path => `Read(${rule(path)})`),
      deny: [...new Set([...edits, ...secrets, ...files.deny])] };
  }
  if (provider === 'gemini_cli') {
    // Gemini splits these values on commas and takes folders only, so an allowed file brings its folder; the policy
    // still lets Gemini write only in its own folder.
    const folders = geminiReadFolders(access);
    if (folders.some(folder => folder.includes(','))) throw new DelegationError('external-path-comma');
    return { ...none, include: folders.flatMap(folder => ['--include-directories', folder]) };
  }
  if (provider === 'cursor_agent') return { ...none, mode: cursorReadOnly };
  if (provider === 'copilot_cli') {
    // Folders only: --add-dir takes folders, and an allowed single file would bring its whole folder. Such a file is named
    // in the prompt, as for Antigravity. Every write is denied on such a turn.
    const folders = paths.filter(isFolder).map(copilotFolder);
    return { ...none, add: folders.flatMap(folder => ['--add-dir', folder]), mode: ['--deny-tool=write'] };
  }
  return none;
}

/** How long the read deny rules around allowed files may get together, so the command line stays well under Windows' limit. */
export const claudeFileGrantBudget = 16_000;

const comparable = (path: string) => path.replace(/[\\/]+/g, '\\').replace(/\\$/, '').toLowerCase();
const samePath = (a: string, b: string) => comparable(a) === comparable(b);
const insidePath = (path: string, folder: string) => samePath(path, folder) || comparable(path).startsWith(comparable(folder) + '\\');

/**
 * What Claude Code needs to read an allowed file that no readable folder holds: the file's folder as a working directory,
 * and a read deny rule for every other entry there. Claude Code's rules have no "all but this name" pattern (a negated
 * character class such as `[!x]` or `[^x]` matches literally), so each entry is named; deny rules also keep Grep and
 * Glob off them. A sibling folder that holds another readable path is entered instead of denied. Entries made after the
 * turn starts are not covered. Too many entries, or a folder that cannot be listed, refuses the turn.
 */
export function claudeFileGrants(paths: readonly string[], folders: readonly string[]) {
  const parents: string[] = [];
  for (const path of paths) {
    // A path that is gone (or not a plain file) brings no folder: there is nothing to read in it.
    if (!isFile(path) || folders.some(folder => insidePath(path, folder))) continue;
    const parent = dirname(path);
    if (!parents.some(other => samePath(other, parent))) parents.push(parent);
  }
  const deny = new Set<string>();
  let length = 0;
  const around = (folder: string) => {
    let entries;
    try { entries = readdirSync(folder, { withFileTypes: true }); } catch { throw new DelegationError('external-claude-file-folder'); }
    for (const entry of entries) {
      const path = join(folder, entry.name);
      if (paths.some(other => samePath(other, path))) continue;
      if (paths.some(other => insidePath(other, path))) { around(path); continue; }
      const rule = claudePathRule(path);
      for (const value of entry.isFile() ? [`Read(${rule})`] : [`Read(${rule})`, `Read(${rule}/**)`]) {
        if (deny.has(value)) continue;
        deny.add(value);
        length += value.length + 1;
      }
      if (length > claudeFileGrantBudget) throw new DelegationError('external-claude-file-folder');
    }
  };
  for (const parent of parents) around(parent);
  return { parents, deny: [...deny] };
}

/** The folders Gemini is given to read for this access: the project, allowed folders and an allowed file's folder. */
export function geminiReadFolders(access?: HelperAccess) {
  if (!access) return [];
  const paths = [...access.project ? [access.project] : [], ...access.grants];
  return [...new Set(paths.map(path => isFolder(path) ? path : dirname(path)))];
}

/**
 * The plugin profile of a Claude Code run (PROPOSAL_APPLICATIONS_AND_PLUGINS C.4, phase 4): the staged plugin views (one
 * --plugin-dir each, also readable and never editable), the allow rule of each plugin MCP server that starts, the deny rules
 * of tools turned off in 能力 → MCP, and the settings file with disableAllHooks when no help settings are passed.
 */
export type ClaudePlugins = { dirs: readonly string[]; allow: readonly string[]; deny: readonly string[]; settings?: string };

/**
 * The oldest Claude Code that gets the plugin profile. 2.1.295 made --tools and --restricted apply to tools that register
 * after launch, as plugin Skills and MCP servers do, and stopped writing generated files into --plugin-dir folders in print
 * mode (changelog); repeated --plugin-dir (2.1.76) and --restricted (2.1.248) are older. Checked live with 2.1.337
 * (TASKS phase 4). An older CLI gets the mapped path.
 */
export const claudePluginMinimum = '2.1.295';

const versionParts = (version: string) => version.split(/[.-]/).slice(0, 3).map(Number);
/** Whether this Claude Code loads plugins natively ('native') or gets them as text ('mapped'); undefined when unknown. */
export function claudePluginMode(version?: string): 'native' | 'mapped' | undefined {
  if (!version || !semver.test(version.split('-')[0])) return;
  const [major, minor, patch] = versionParts(version);
  const [wantMajor, wantMinor, wantPatch] = versionParts(claudePluginMinimum);
  const newer = major !== wantMajor ? major > wantMajor : minor !== wantMinor ? minor > wantMinor : patch >= wantPatch;
  return newer ? 'native' : 'mapped';
}

/**
 * How a Claude Code with this status gets an agent's plugins: 'native' only when its version is new enough and its help
 * lists --plugin-dir (the argument check found every option of the plugin profile); 'mapped' otherwise. The executor and
 * the agent settings both use this, so the settings say what a turn will actually do.
 */
export function claudePluginStatusMode(status: Pick<HelperStatus, 'version' | 'arguments'>): 'native' | 'mapped' | undefined {
  const mode = claudePluginMode(status.version);
  return mode === 'native' && status.arguments?.includes('--plugin-dir') ? 'mapped' : mode;
}

// Claude Code runs without --max-turns unless a caller asks for a bounded reply (BI settings assist asks for one turn).
/** Helpers whose CLI continues a native session by ID: `cliArgs` passes a resume ID only for these. */
export const resumesNativeSession = (provider: Provider) => provider === 'codex_cli' || provider === 'claude_code';

export function cliArgs(provider: Provider, operation: 'version' | 'login' | 'run', turns?: number, chat?: { resume?: string }, version?: CliVersion,
  help?: readonly string[], purpose?: 'bi-conversion', selection?: ModelSelection, access?: HelperAccess, plugins?: ClaudePlugins) {
  const extra = operation === 'run' ? accessArgs(provider, access) : accessArgs(provider);
  const resume = chat?.resume && uuid.test(chat.resume) ? chat.resume : undefined;
  const converting = purpose === 'bi-conversion';
  const model = selection?.model ? ['--model', selection.model] : [];
  const effort = selection?.effort;
  if (operation === 'version') return ['--version'];
  if (provider === 'antigravity_cli') return ['acp'];
  // Copilot has no status command: the launcher answers from the OEP Copilot profile (external-copilot.ts).
  if (provider === 'copilot_cli') {
    if (operation === 'login') return [];
    return [...copilotRun(), '--allow-tool=read', ...(extra.mode.length ? extra.mode : ['--allow-tool=write']), ...extra.add, ...model,
      ...(effort ? ['--reasoning-effort', effort] : [])];
  }
  // Gemini 0.60 added a resolver and connector that validate direct fetch destinations, including redirects.
  if (provider === 'gemini_cli') return operation === 'login' ? [] : [...geminiRun, '--exclude-tools',
    cliBefore(version, 60) ? `${geminiExcludedTools},web_fetch` : geminiExcludedTools, ...model, ...extra.include];
  if (provider === 'cursor_agent') {
    if (operation === 'login') return ['status', '--format', 'json'];
    // A project turn's mode brings its own `--sandbox enabled`.
    return ['--print', '--output-format', 'json', ...(extra.mode.length ? help ?? [] : help ?? ['--sandbox', converting ? 'enabled' : 'disabled']),
      ...extra.mode, ...model];
  }
  if (provider === 'codex_cli') {
    if (operation === 'login') return [...codexAuth, '-c', 'check_for_update_on_startup=false', 'login', 'status'];
    // Native search is hosted separately from the shell sandbox. Codex 0.82 added the top-level search mode.
    const search = cliBefore(version, 82) ? `features.web_search_request=${!converting}` :
      `web_search="${converting ? 'disabled' : 'live'}"`;
    return ['--ask-for-approval', 'never', ...codexAuth, ...codexConfig.flatMap((value) => ['-c', value]), '-c', search, ...(help ?? []),
      ...(effort ? ['-c', `model_reasoning_effort=${JSON.stringify(effort)}`] : []),
      'exec', '--json', ...(!chat ? ['--ephemeral'] : []), '--ignore-user-config', '--ignore-rules',
      '--sandbox', 'workspace-write', '--skip-git-repo-check', ...model, ...(resume ? ['resume', resume] : []), '-'];
  }
  if (operation === 'login') return ['auth', 'status'];
  if (turns !== undefined && (!Number.isSafeInteger(turns) || turns < 1)) throw new DelegationError('external-budget-unavailable');
  // The plugin profile (an agent with enabled plugins) runs without --safe-mode, which would disable the plugins, and with
  // Skills and commands on. Restricted mode, the tool list, the Bash and PowerShell denials, the web denials and the folder
  // rules stay; hooks are off through the settings (disableAllHooks) and are left out of the views.
  const views = plugins?.dirs ?? [];
  const tools = plugins ? claudeTools + ',Skill' : claudeTools;
  const allowed = [tools, ...plugins?.allow ?? [],
    ...help ? ['mcp__oep_help__oep_help_search', 'mcp__oep_help__oep_help_read', 'mcp__oep_help__oep_status'] : []].join(',');
  return ['--print', '--input-format', 'text', '--output-format', chat ? 'stream-json' : 'json',
    ...model, ...(effort ? ['--effort', effort] : []),
    ...(chat ? ['--verbose', '--include-partial-messages'] : ['--no-session-persistence']),
    ...(resume ? ['--resume', resume] : []),
    ...(plugins ? ['--no-chrome'] : help ? ['--disable-slash-commands', '--no-chrome'] : ['--safe-mode']),
    ...views.flatMap(folder => ['--plugin-dir', folder]),
    // `--add-dir` takes any number of folders, so the option after them ends the list.
    '--restricted', ...[...extra.add, ...views].flatMap(folder => ['--add-dir', folder]), '--permission-mode', 'dontAsk', '--tools', tools,
    '--allowedTools', allowed, ...extra.read, ...views.map(folder => `Read(${claudePathRule(folder)}/**)`),
    '--disallowedTools', ...(help || plugins ? [] : ['mcp__*']), 'Bash', 'PowerShell', ...claudeWebDeny, ...extra.deny,
    // The view's .mcp.json holds only launcher lines (the secrets are in files outside every readable folder); it stays
    // unreadable anyway, as the model has no use for it.
    ...views.flatMap(folder => [`Edit(${claudePathRule(folder)}/**)`, `Read(${claudePathRule(folder)}/.mcp.json)`]),
    ...plugins?.deny ?? [], ...(help ?? []), ...(plugins?.settings && !help ? ['--settings', plugins.settings] : []),
    ...(turns === undefined ? [] : ['--max-turns', String(turns)])];
}

/**
 * Commands that tell, without a model call, whether this version of the CLI accepts what OEP passes on a run. A CLI
 * updates itself or is pinned by a company, so an option or a setting OEP relies on can be gone or not there yet; the
 * run then fails on every turn while the CLI's status still says "signed in".
 * - `help`: the run's own arguments, ended with `--help`. A CLI that checks its arguments before it prints help (Codex)
 *   rejects an unknown option or value here; the others reject at least a value that is not among an option's choices.
 * - `options`: `--help` alone. Claude Code, Cursor Agent and Gemini CLI print their help whatever else was passed, so an
 *   option they no longer have is found only by reading the help: every option OEP passes must be listed in it. (Gemini
 *   leaves an option that was passed out of the help it prints, so this is asked without the run's arguments.)
 * - `config` (Codex): the run's `-c` settings with `login status`, which loads the configuration and rejects a value
 *   this version does not know. Its sign-in answer is not read here.
 */
export type ArgumentCheck = { kind: 'help' | 'options' | 'config'; args: string[]; listed: string[] };

export function cliArgumentChecks(provider: Provider, version?: CliVersion, help?: readonly string[],
  geminiPolicy?: readonly GeminiPolicyFlag[]): ArgumentCheck[] {
  // The no-prompt ACP status check exercises the same startup arguments as a turn.
  if (provider === 'antigravity_cli') return [];
  // Copilot checks its arguments and their values before it prints help: the run's arguments with --help, the same
  // as a project turn's (read-only, with a folder).
  if (provider === 'copilot_cli') {
    return [cliArgs(provider, 'run', undefined, undefined, version), [...cliArgs(provider, 'run', undefined, undefined, version),
      '--deny-tool=write', '--add-dir', '.', '--model', 'auto', '--reasoning-effort', 'medium']]
      .map(args => ({ kind: 'help' as const, args: [...args, '--help'], listed: [] }));
  }
  // The arguments of a chat turn and of a delegation differ in a few options; both sets are checked.
  const resumable = provider === 'codex_cli' || provider === 'claude_code';
  const sets = [cliArgs(provider, 'run', undefined, resumable ? {} : undefined, version), cliArgs(provider, 'run', undefined, undefined, version)];
  const unique = sets.filter((set, index) => sets.findIndex(other => other.join('\0') === set.join('\0')) === index)
    .map(set => provider === 'gemini_cli' && geminiPolicy?.length ? geminiRunWithPolicy(geminiPolicy, 'oep-gemini-policy.toml') : set);
  const options = (args: string[]) => [...new Set(args.filter(arg => /^--[a-z][\w-]*$/i.test(arg)))];
  const helpRun = help && cliArgs(provider, 'run', undefined, resumable ? {} : undefined, version, help);
  // A Claude Code new enough for the plugin profile must also list its options; an older one is never given them.
  const pluginRun = provider === 'claude_code' && claudePluginMode(version) === 'native' ? cliArgs(provider, 'run', undefined, {}, version,
    undefined, undefined, undefined, undefined, { dirs: ['C:\\oep-plugin'], allow: [], deny: [], settings: 'settings.json' }) : [];
  if (provider === 'codex_cli') {
    // The first also carries the settings of an agent's plugins, which a run adds only for such an agent.
    const configChecks = [unique[0], ...(helpRun ? [helpRun] : [])].map((run, index) => ({
      kind: 'config' as const, args: [...run.slice(0, run.indexOf('exec')), ...(index ? [] : codexPluginCheckArgs(version)), 'login', 'status'],
      listed: [],
    }));
    return [...configChecks,
      // Codex reads the message from standard input when the last argument is "-".
      ...unique.map(set => ({ kind: 'help' as const, args: [...set.filter(arg => arg !== '-'), '--help'], listed: [] }))];
  }
  // Match help-only flags against the option listing without opening any MCP or settings files.
  return [{ kind: 'options', args: ['--help'], listed: options([...unique.flat(), ...(helpRun ?? []), ...pluginRun,
    // A project turn also passes its folder; the folder is not passed here, so only the option name is checked.
    ...(provider === 'gemini_cli' ? ['--include-directories'] : []), ...(provider === 'claude_code' ? ['--add-dir'] : [])]) },
    ...unique.map(set => ({ kind: 'help' as const, args: [...set, '--help'], listed: [] }))];
}

/** What the CLI said against OEP's arguments (unsanitized), or nothing when it accepted them or could not be asked. */
export function cliArgumentIssue(check: ArgumentCheck, receipt: { exit: number | null; stdout: string; stderr?: string }) {
  if (receipt.exit === null) return;
  const output = [receipt.stderr, receipt.stdout].filter(Boolean).join('\n');
  const said = (pattern: RegExp) => output.split(/\r?\n/).map(line => line.trim()).filter(line => pattern.test(line)).slice(0, 3).join(' ');
  if (check.kind === 'config') {
    // Only a configuration error counts: "Not logged in" also ends with a failure code and is not about arguments.
    return said(/error loading config|unknown variant|unknown field|invalid (?:value|type|config)|unexpected argument|unrecognized/i) || undefined;
  }
  if (receipt.exit !== 0) {
    return said(/error|unknown|unexpected|invalid|unrecognized|usage/i) || 'exit code ' + receipt.exit;
  }
  // Only a help text is read for its options: every CLI's help lists `--help` itself.
  if (!/(?:^|[\s,])--help(?![\w-])/m.test(receipt.stdout)) return;
  const missing = check.listed.filter(option => !new RegExp('(?:^|[\\s,|\\[])' + option + '(?![\\w-])', 'm').test(receipt.stdout));
  return missing.length ? 'Not listed by --help: ' + missing.join(', ') : undefined;
}

export function cliAuthArgs(provider: Provider, action: HelperAuthAction['action']) {
  // Copilot's own sign-in: the browser flow, the device code flow, or a fine-grained token on standard input. Signing out
  // is done by the launcher, which retires the OEP Copilot profile.
  if (provider === 'copilot_cli') {
    return action === 'cli' ? ['login', '--web-flow'] : action === 'device' ? ['login', '--device-code'] :
      action === 'key' ? ['login', '--with-token'] : [];
  }
  if (provider === 'antigravity_cli') return action === 'cli' ? ['acp', '--login'] : [];
  if (provider === 'claude_code') return action === 'key' ? [] : ['auth', action === 'logout' ? 'logout' : 'login'];
  if (provider === 'cursor_agent') return action === 'key' ? [] : [action === 'logout' ? 'logout' : 'login'];
  if (provider === 'gemini_cli') return action === 'cli' ? [...geminiLogin] : [];
  const config = [...codexAuth, '-c', 'check_for_update_on_startup=false'];
  if (action === 'logout') return [...config, 'logout'];
  const flag = action === 'key' ? '--with-api-key' : action === 'device' ? '--device-auth' : undefined;
  return [...config, 'login', ...(flag ? [flag] : [])];
}

export function cliVersion(provider: Provider, output: string): CliVersion | undefined {
  if (provider === 'cursor_agent' || provider === 'gemini_cli' || provider === 'antigravity_cli') {
    const value = output.trim();
    return validCliVersion(provider, value) ? value : undefined;
  }
  if (provider === 'copilot_cli') {
    const version = /^GitHub Copilot CLI (\d{1,5}\.\d{1,5}\.\d{1,5})\.?$/.exec(output.trim().split(/\r?\n/)[0]?.trim() ?? '')?.[1];
    return version as CliVersion | undefined;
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

export function cliLoginDetails(provider: Provider, exit: number, output: string): Pick<HelperStatus, 'login' | 'account' | 'geminiKeySource' | 'geminiKeyReadFailed'> {
  const value = output.trim();
  if (provider === 'antigravity_cli') {
    return { login: exit === 0 && value === 'ready' ? 'signedIn' : exit === 0 && value === 'signed-out' ? 'signedOut' : 'unknown' };
  }
  if (provider === 'copilot_cli') {
    // The launcher's own answer, from the OEP Copilot profile.
    try {
      const { login, account } = object(value);
      const name = typeof account === 'string' && /^[a-z\d][a-z\d_-]{0,69}$/i.test(account) ? account : undefined;
      if (exit === 0 && login === 'signedIn') return { login: 'signedIn', ...(name && { account: name }) };
      if (exit === 1 && login === 'signedOut') return { login: 'signedOut' };
    } catch { /* Discard raw status output. */ }
    return { login: 'probeFailed' };
  }
  if (provider === 'gemini_cli') {
    // The helper launcher's own answer: the Gemini auth type it would use, and the Google account Gemini recorded.
    try {
      const { authType, account, keySource, keyReadFailed } = object(value);
      const warning = keyReadFailed === true ? { geminiKeyReadFailed: true as const } : {};
      if (exit === 0 && (authType === 'oauth-personal' || authType === 'gemini-api-key')) {
        const email = authType === 'oauth-personal' ? accountEmail(account) : undefined;
        return { login: 'signedIn', ...warning, ...(email && { account: email }),
          ...(authType === 'gemini-api-key' && (keySource === 'stored' || keySource === 'environment' || keySource === 'google-environment') &&
            { geminiKeySource: keySource }) };
      }
      if (exit === 1 && authType === 'none') return { login: 'signedOut', ...warning };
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
  return parsedCliResult(provider, output).reply;
}

const sessionId = (value: unknown) => typeof value === 'string' && uuid.test(value) ? value : undefined;

function codexMessage(item: unknown) {
  const message = item as Record<string, unknown> | undefined;
  return message?.type === 'agent_message' && typeof message.text === 'string' && message.text.trim() ? message.text : undefined;
}

export function parsedCliResult(provider: Provider, output: string, streamingClaude = false): { reply: string; session?: string } {
  try {
    if (provider === 'copilot_cli') {
      // `--silent` prints only the agent's reply as text.
      const reply = output.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').trim();
      if (reply) return { reply };
    } else if (provider === 'gemini_cli' || provider === 'antigravity_cli') {
      const { response, error } = object(output);
      if (error === undefined && typeof response === 'string') return { reply: response };
    } else if (provider !== 'codex_cli') {
      const result = streamingClaude ? output.trim().split(/\r?\n/).map(object).at(-1)! : object(output);
      if (result.type === 'result' && result.subtype === 'success' && result.is_error === false && typeof result.result === 'string') {
        return { reply: result.result, ...(provider === 'claude_code' && { session: sessionId(result.session_id) }) };
      }
    } else {
      const events = output.trimEnd().split(/\r?\n/).map(object);
      if (events[0]?.type === 'thread.started' && events.at(-1)?.type === 'turn.completed' &&
          events.filter(({ type }) => type === 'turn.started').length === 1 &&
          events.filter(({ type }) => type === 'turn.completed').length === 1 &&
          events.every(({ type }) => typeof type === 'string' && type !== 'error' && type !== 'turn.failed')) {
        let reply = '';
        for (const { type, item } of events) {
          if (type === 'item.completed') reply = codexMessage(item) ?? reply;
        }
        return { reply, session: sessionId(events[0].thread_id) };
      }
    }
  } catch { /* Discard raw CLI output on protocol errors. */ }
  throw new DelegationError('external-cli-invalid-output');
}

// Stream only assistant text. Tool arguments, diagnostics and other protocol frames stay out of the transcript.
export function cliTextStream(provider: Provider, publish: (text: string) => void) {
  const decoder = new StringDecoder('utf8');
  let pending = '';
  let current = '';
  let last = '';
  let dropping = false;
  let sawResult = false;
  if (provider === 'copilot_cli') {
    // Copilot prints the reply as plain text while it is written; the whole text so far is the current reply.
    let text = '';
    const add = (part: string) => {
      if (!part || text.length >= 24_000) return;
      text = (text + part).slice(0, 24_000);
      const shown = text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').trim();
      if (shown && shown !== last) { last = shown; publish(shown); }
    };
    return {
      write(chunk: Buffer) { add(decoder.write(chunk)); return chunk; },
      finish() { add(decoder.end()); return undefined; },
    };
  }
  const frame = (line: string) => {
    try {
      const item = object(line);
      if (provider === 'codex_cli' && (item.type === 'item.updated' || item.type === 'item.completed')) {
        current = codexMessage(item.item)?.slice(0, 24_000) ?? current;
      } else if (provider === 'claude_code' && item.type === 'stream_event' && !item.parent_tool_use_id) {
        const event = item.event as { type?: string; delta?: { type?: string; text?: string } } | undefined;
        if (event?.type === 'message_start') current = '';
        if (event?.type === 'content_block_delta' && event.delta?.type === 'text_delta' && typeof event.delta.text === 'string') {
          current = (current + event.delta.text).slice(0, 24_000);
        }
      } else if (item.type === 'result' && item.subtype === 'success' && item.is_error === false && typeof item.result === 'string') {
        current = item.result.slice(0, 24_000);
      } else if (provider === 'gemini_cli' && typeof item.response === 'string' && item.error === undefined) {
        current = item.response.slice(0, 24_000);
      }
      sawResult ||= item.type === 'result';
      return sawResult;
    } catch { return true; }
  };
  const claude = provider === 'claude_code';
  const append = (chunk: string) => {
    const lines = chunk.split('\n');
    const remainder = lines.pop()!;
    const retained: string[] = [];
    for (const line of lines) {
      if (!dropping && frame(pending + line) && claude) retained.push(pending + line + '\n');
      pending = '';
      dropping = false;
    }
    if (!dropping) pending += remainder;
    // Claude's verbose mode includes tool transcripts. Apply the old stdout budget to its result, not those events.
    if (claude && pending.length > helperOutputLimit) {
      if (!sawResult && /^\s*\{\s*"type"\s*:\s*"(?:assistant|user|system|stream_event)"/.test(pending)) dropping = true;
      else retained.push(pending);
      pending = '';
    }
    if (current !== last) { last = current; publish(current); }
    return Buffer.from(retained.join(''));
  };
  return {
    write(chunk: Buffer) {
      const retained = append(decoder.write(chunk));
      return claude ? retained : chunk;
    },
    finish() {
      const tail = decoder.end();
      if (!pending && !tail) return;
      const retained = append(tail + '\n');
      return claude ? retained : undefined;
    },
  };
}
