import { DelegationError, externalCopyUnsafe } from './delegation-ledger.ts';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkCliResult, claudePluginStatusMode, cliArgs, cliArgumentChecks, cliArgumentIssue, cliAuthArgs, cliLoginDetails, cliTextStream, cliVersion, cursorHelpOffersAsk, cursorReadOnlyCheck, geminiPolicyFlags, helperReady, parsedCliResult, resumesNativeSession, unavailableHelper, type CliVersion, type HelperAuthAction,
  type ClaudePlugins, type GeminiRunPolicy, type HelperAccess, type HelperIssue, type HelperStatus } from './external-cli.ts';
import type { Provider, Snapshot } from './external-ledger.ts';
import { discoverHelperModels, type HelperModel, type ModelSelection } from './helper-models.ts';
import { helperFailure, helperFailureDetail, sanitizeHelperMessage, type HelperFailureCode } from './external-failure.ts';
import type { LoginRelay } from './external-login.ts';
import { UnverifiedWorkspaceCleanup, workspaceTask } from './workspace-task.ts';
import type { WorkspaceTask } from './workspace-task-worker.ts';
import type { OutputDirectory } from './workspace-write.ts';
import type { StagedHelperFile } from './external-copy.ts';
import type { ExternalTiming } from './external-timing.ts';
import { subagentAccessRules, type WorkingCopy } from './external-turn-copy.ts';
import type { WriterJob } from './project-writer-jobs.ts';
import { claudeHelpArgs, codexHelpArgs, startHelperHelp, type HelperApps } from '../help/helper-mcp.ts';
import type { OepHelp } from '../help/tools.ts';
import { createHelperHelpDirectory } from '../help/helper-directories.ts';
import { mappedPluginPrompt, stageClaudePlugins, type HelperPlugin, type PausedServer } from '../agent-plugins/claude-helper.ts';
import { codexAgentMode, stageCodexPlugins, type CodexPluginRun } from '../agent-plugins/codex-helper.ts';
import type { geminiCopyReset } from './external-gemini-auth.ts';

type Copy = WorkspaceTask['stageCopy']['result']['staged'];
export type CliReceipt = {
  exit: number | null; stdout: string; members: number; orphans: number;
  stderr?: string;
  failureCode?: HelperFailureCode;
  probeIssue?: HelperIssue;
  fallbackSettings?: true;
  reason?: 'external-cli-output-limit' | 'external-cli-start-failed' | typeof geminiCopyReset;
};
// A helper CLI found on this computer. It runs directly under the owner's Windows account.
/**
 * Hears the PID of the helper's process and, once the system has answered, its creation time (undefined when the
 * process ended first or the system could not be asked).
 */
export type HelperProcessStarted = (pid: number, created: Promise<string | undefined>) => void;
export type HelperCli = {
  /** Which program this is (its path), so what was found out about one program is not taken for another. */
  identity?: string;
  geminiKeyStorage?: true;
  prepare?(): Promise<void>;
  probe(args: string[], signal: AbortSignal): Promise<CliReceipt>;
  modelCatalog?(signal: AbortSignal): Promise<HelperModel[]>;
  authenticate?(args: string[], action: HelperAuthAction, signal: AbortSignal, relay?: LoginRelay): Promise<void | CliReceipt>;
  run(args: string[], copy: Pick<Copy, 'work' | 'inputs' | 'prompt'> & Partial<Pick<Copy, 'scratch'>> &
    { helpEnvironment?: Record<string, string>; helpPrepare?: string[]; geminiPolicy?: GeminiRunPolicy; modelSelection?: ModelSelection;
      onGeminiKeyRead?: (failed: boolean) => void; access?: HelperAccess }, signal: AbortSignal,
    release: (guardedJob?: boolean) => void | Promise<void>, timeoutMs?: number, streaming?: {
      stdout?: ReturnType<typeof cliTextStream>;
      onJob?: HelperProcessStarted;
      writerJob?: WriterJob;
      onTiming?: (elapsedMs: number, firstOutputMs?: number) => void;
    }): Promise<CliReceipt>;
};
/** Where a Claude Code or Codex helper run gets an agent's enabled plugins (AgentPluginBindings, phases 4 and 5). */
export type HelperPluginSource = {
  helperPlugins(agent: string): HelperPlugin[];
  readSecrets(names: string[]): Record<string, string | undefined>;
  /** The owner's `/plugin:command` expanded by OEP, for a Claude Code too old for plugins and for Codex. */
  expand?(agent: string, text: string): string | undefined;
};
/**
 * How a helper run got its agent's plugins, shown under the turn: natively, or as text on an older Claude Code. A Codex run
 * is 'native' and says how it got the agent templates: as Codex agent roles, or as Skills on a Codex older than
 * codexAgentRoleMinimum.
 */
export type HelperPluginReport = { mode: 'native' | 'mapped'; helper?: 'codex'; agents?: 'roles' | 'skills'; paused?: PausedServer[] };
/** A Codex run's plugins (codex-helper.ts) and the folder of its role files, removed by `close`. */
type CodexPlugins = CodexPluginRun & { report: HelperPluginReport; close: () => void };
/** `command`: the owner's message starts with `/plugin:command` of one of these plugins, which Claude Code runs natively. */
type ClaudePluginRun = { report: HelperPluginReport; prompt?: string; profile?: ClaudePlugins; environment?: Record<string, string>;
  helpArgs?: string[]; command?: boolean; close: () => void };

/**
 * The owner's own text of a snapshot, without the attachments that follow it in `content` (external-copy.ts reads the
 * same bytes): a plugin command is expanded from this text only, never from a file the owner attached.
 */
export function snapshotTask(snapshot: Pick<Snapshot, 'content' | 'manifest'>) {
  const bytes = snapshot.manifest.task.bytes;
  return Buffer.from(snapshot.content.buffer, snapshot.content.byteOffset, Math.min(bytes, snapshot.content.byteLength)).toString('utf8');
}
const pluginCommand = /^\/([A-Za-z0-9][A-Za-z0-9_-]{0,63}):[^\s/]/;
export type ExternalTurnExecution = { timing: ExternalTiming; resume?: string; publish: (text: string) => void;
  onJob?: HelperProcessStarted; writerJob?: WriterJob;
  /** The agent whose conversation this is: a Claude Code helper loads its enabled plugins. */
  agent?: string;
  /** OEP's note for this turn, appended to the prompt after the owner's message (not part of the snapshot digest). */
  note?: string;
  /** Earlier conversation from other sources, sanitized, put before the owner's message (see helper-handoff.ts). */
  handoff?: string };
export interface ExternalLauncher {
  // Find the provider's CLI. A stopped receipt requires every process the CLI started to have ended.
  connect(provider: Provider, signal: AbortSignal): Promise<{ installation: 'unknown' | 'missing'; issue?: HelperIssue } | HelperCli>;
}

export class ExternalExecutionUnknown extends Error {
  constructor() { super('External execution boundary has no verified stop receipt'); }
}

/**
 * The reply of a run that ended, or the reason it has none. A CLI that left with an error, or with output that is not
 * its protocol, is asked what it reported: the kind of failure becomes the code and its own sanitized text the detail.
 */
export function cliReply<T>(provider: Provider, receipt: CliReceipt, released: boolean, parse: () => T,
  redact: (text: string) => string = text => text): T {
  const failed = (fallback: string) => {
    if (provider === 'antigravity_cli') return new DelegationError(receipt.failureCode ?? fallback);
    // The secrets OEP knows are removed from the whole output first. What is kept of it is cut afterwards: a secret that
    // the cut ran through would leave a piece no later removal recognizes.
    const failure = helperFailure(provider, receipt, redact);
    return new DelegationError(failure.code ?? fallback, undefined, helperFailureDetail(failure), failure.diagnostics);
  };
  if (!released || receipt.exit !== 0) throw released ? failed('external-cli-failed') : new DelegationError('external-cli-failed');
  try { return parse(); }
  catch (error) {
    if (error instanceof DelegationError && error.code === 'external-cli-invalid-output') throw failed(error.code);
    throw error;
  }
}

function stopped(receipt: CliReceipt) {
  if (!Number.isSafeInteger(receipt.members) || receipt.members < 0 || receipt.orphans !== 0) throw new ExternalExecutionUnknown();
}

type GeminiHelp = { receipt: CliReceipt } | { issue: 'options-probe-failed' | 'options-probe-timeout' };
type ArgumentStatus = Pick<HelperStatus, 'arguments' | 'issue'>;

function argumentCheckKey(provider: Provider, version: CliVersion, candidate: HelperCli) {
  return [provider, version, candidate.identity ?? ''].join('\0');
}

export class ExternalExecutor {
  readonly #root: string;
  readonly #launcher?: ExternalLauncher;
  readonly #status = new Map<Provider, HelperStatus>();
  readonly #ready = new Map<Provider, HelperCli>();
  readonly #models = new Map<Provider, { key: string; models?: HelperModel[] }>();
  readonly #workingFiles = new Map<string, WorkingCopy>();
  #authenticating = new Set<Provider>();
  #geminiGoogleSignInDiscontinued = false;
  #help?: OepHelp;
  #plugins?: HelperPluginSource;
  #apps?: (agent: string) => HelperApps | undefined;
  // Finished argument checks by helper, version and program, and the ones that are running.
  readonly #arguments = new Map<string, ArgumentStatus>();
  readonly #argumentChecks = new Map<string, Promise<void>>();
  readonly #geminiHelp = new Map<string, Promise<GeminiHelp>>();
  // Whether a Cursor Agent program has its read-only mode, by version and program; a check that did not finish is not kept.
  readonly #cursorReadOnly = new Map<string, Promise<boolean | undefined>>();
  readonly #argumentCheckMs: number;
  // The platform Cursor Agent runs on: its sandbox, which keeps a project turn read-only, is not available on Windows.
  readonly #platform: NodeJS.Platform;
  // Removes the secrets OEP knows from what a helper printed, before any of it is cut or kept.
  readonly #redact: (text: string) => string;

  constructor(root: string, launcher?: ExternalLauncher,
    options: { argumentCheckMs?: number; redact?: (text: string) => string; platform?: NodeJS.Platform } = {}) {
    this.#root = root;
    this.#launcher = launcher;
    this.#redact = options.redact ?? (text => text);
    this.#argumentCheckMs = options.argumentCheckMs ?? 20_000;
    this.#platform = options.platform ?? process.platform;
  }

  useHelp(help: OepHelp) { this.#help = help; }

  usePlugins(source: HelperPluginSource) { this.#plugins = source; }

  /** The read-only Application tools a helper turn of this assistant gets through the help bridge (Knowledge pipeline S7). */
  useApplicationTools(source: (agent: string) => HelperApps | undefined) { this.#apps = source; }

  #appTools(agent: string | undefined) {
    if (!agent || !this.#apps) return;
    try {
      const apps = this.#apps(agent);
      return apps?.tools.length ? apps : undefined;
    } catch { return; }
  }

  /**
   * The plugin profile of a Claude Code run for an agent with enabled plugins (PROPOSAL_APPLICATIONS_AND_PLUGINS C.4). A
   * Claude Code that supports it loads each plugin natively from a view staged in a disposable Claude config folder, the
   * help profile's when the turn also has help (its --strict-mcp-config is dropped, since it would skip the plugins' MCP
   * servers). An older Claude Code, or one whose help does not list --plugin-dir, keeps today's safe-mode arguments and gets
   * the Skills and an expanded command as text. An agent without plugins gets nothing here, so its arguments are unchanged.
   */
  #claudePlugins(provider: Provider, agent: string | undefined, version: CliVersion, task: string,
    help: Awaited<ReturnType<typeof startHelperHelp>>): ClaudePluginRun | undefined {
    const source = this.#plugins;
    if (provider !== 'claude_code' || !source || !agent) return;
    const plugins = source.helperPlugins(agent);
    if (!plugins.length) return;
    if (claudePluginStatusMode({ ...this.status(provider), version }) !== 'native') {
      return { report: { mode: 'mapped' }, prompt: mappedPluginPrompt(plugins, source.expand?.(agent, task)),
        helpArgs: help?.args, close: () => {} };
    }
    const shared = help?.environment.CLAUDE_CONFIG_DIR;
    const directory = shared ?? createHelperHelpDirectory(this.#root);
    const close = () => { if (!shared) rmSync(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); };
    try {
      let settings: string | undefined;
      if (!shared) {
        settings = join(directory, 'settings.json');
        writeFileSync(settings, JSON.stringify({ disableAllHooks: true, disableClaudeAiConnectors: true, autoMemoryEnabled: false }),
          { flag: 'wx', mode: 0o600 });
      }
      const { paused, ...staged } = stageClaudePlugins(directory, plugins, names => source.readSecrets(names));
      const profile: ClaudePlugins = { ...staged, ...(settings && { settings }) };
      const named = pluginCommand.exec(task.trim())?.[1].toLowerCase();
      return { report: { mode: 'native', ...(paused.length && { paused }) }, profile,
        command: Boolean(named) && plugins.some(plugin => plugin.name.toLowerCase() === named),
        environment: shared ? undefined : { CLAUDE_CONFIG_DIR: directory, CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1' },
        helpArgs: help?.args.filter(arg => arg !== '--strict-mcp-config'), close };
    } catch (error) {
      close();
      throw error;
    }
  }

  /**
   * The plugins of a Codex run for an agent with enabled plugins (PROPOSAL_APPLICATIONS_AND_PLUGINS C.4.1, phase 5): the
   * Skills for the edit area, the MCP servers and agent roles as `-c` settings, the servers' launcher settings as
   * environment variables, and an expanded command. The run keeps every other Codex setting (sandbox, sign-in, time
   * limits). An agent without plugins gets nothing here, so its arguments are unchanged.
   */
  /** The enabled plugins of a Codex run's agent; none for another helper, no agent or a BI conversion. */
  #codexPluginList(provider: Provider, agent: string | undefined) {
    return provider === 'codex_cli' && agent && this.#plugins ? this.#plugins.helperPlugins(agent) : [];
  }

  #codexPlugins(plugins: HelperPlugin[], agent: string | undefined, version: CliVersion | undefined, snapshot: Snapshot): CodexPlugins | undefined {
    const source = this.#plugins;
    if (!source || !agent || !plugins.length) return;
    const agents = codexAgentMode(version) ?? 'skills';
    const roles = agents === 'roles' && plugins.some(plugin => plugin.agents?.length);
    const directory = roles ? createHelperHelpDirectory(this.#root) : undefined;
    const close = () => { if (directory) rmSync(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); };
    try {
      const run = stageCodexPlugins(directory ?? this.#root, plugins, names => source.readSecrets(names),
        { agents, accessRules: subagentAccessRules(snapshot), command: source.expand?.(agent, snapshotTask(snapshot)) });
      return { ...run, report: { mode: 'native', helper: 'codex', agents, ...(run.paused.length && { paused: run.paused }) }, close };
    } catch (error) {
      close();
      throw error;
    }
  }

  status(provider: Provider) { return this.#status.get(provider) ?? unavailableHelper; }

  models(provider: Provider) { return this.#models.get(provider)?.models ?? []; }

  #noteGeminiKeyRead = (failed: boolean) => {
    const { geminiKeyReadFailed, ...status } = this.status('gemini_cli');
    if (failed !== Boolean(geminiKeyReadFailed)) {
      this.#status.set('gemini_cli', { ...status, ...(failed && { geminiKeyReadFailed: true }) });
    }
  };

  #noteHelperFailure(provider: Provider, error: unknown) {
    if (!(error instanceof DelegationError)) return;
    if (provider === 'gemini_cli' && error.code === 'external-cli-gemini-google-discontinued') {
      this.#geminiGoogleSignInDiscontinued = true;
      this.#status.set(provider, { ...this.status(provider), geminiGoogleSignInDiscontinued: true });
    } else if ((provider === 'antigravity_cli' || provider === 'copilot_cli') && error.code === 'external-cli-sign-in') {
      // Copilot's status is read from its profile and cannot see a token GitHub revoked: the turn that found it says so.
      this.#ready.delete(provider);
      this.#status.set(provider, { ...this.status(provider), login: 'signedOut' });
    }
  }

  /**
   * Checks a helper for Settings and Doctor. Readiness is decided by the program, its version and its sign-in. The
   * argument check is waited for afterwards, so its note is in the answer, but it cannot change that decision: it has
   * its own time, and when the caller's time runs out first the status is returned as it stands.
   */
  async refresh(provider: Provider, signal: AbortSignal, again = false) {
    if (this.#authenticating.has(provider)) return this.status(provider);
    // The owner's own 「重新檢查」 asks the program again; every other check uses what is known about that program.
    if (again) {
      this.#models.delete(provider);
      for (const key of this.#arguments.keys()) if (key.startsWith(provider + '\0')) this.#arguments.delete(key);
      if (provider === 'cursor_agent') this.#cursorReadOnly.clear();
      if (provider === 'gemini_cli') {
        this.#geminiHelp.clear();
        for (const key of this.#argumentChecks.keys()) if (key.startsWith(provider + '\0')) this.#argumentChecks.delete(key);
      }
    }
    let candidate: HelperCli | undefined;
    try { candidate = await this.#probe(provider, signal); }
    catch {
      this.#ready.delete(provider);
      // A check that ran out of time or could not run says so, instead of looking like a helper never checked (which
      // would show 「正在檢查」 for good; requirement R1 of the Knowledge pipeline design).
      this.#status.set(provider, { ...unavailableHelper, issue: signal.aborted ? 'timeout' : 'failed' });
      return this.status(provider);
    }
    // Explicit rechecks return the refreshed catalog. Startup status checks publish readiness while discovery runs.
    const models = candidate && this.#refreshModels(provider, candidate, signal, again);
    await Promise.race([Promise.all([this.argumentsChecked(provider), again && models]),
      new Promise<void>(resolve => { if (signal.aborted) resolve(); else signal.addEventListener('abort', () => resolve(), { once: true }); })]);
    return this.status(provider);
  }

  async #refreshModels(provider: Provider, candidate: HelperCli, signal: AbortSignal, again = false) {
    const version = this.status(provider).version;
    if (!version || signal.aborted) return;
    const key = argumentCheckKey(provider, version, candidate);
    if (!again && this.#models.get(provider)?.key === key) return;
    const entry: { key: string; models?: HelperModel[] } = { key };
    this.#models.set(provider, entry);
    try {
      const budget = AbortSignal.any([signal, AbortSignal.timeout(8_000)]);
      const pending = discoverHelperModels(provider, candidate, budget, provider === 'gemini_cli' ? async () => {
        const help = await this.#readGeminiHelp(candidate, version);
        return 'receipt' in help ? help.receipt.stdout : '';
      } : undefined);
      const catalog = await Promise.race([pending, new Promise<undefined>(resolve => {
        if (budget.aborted) resolve(undefined);
        else budget.addEventListener('abort', () => resolve(undefined), { once: true });
      })]);
      if (!catalog || budget.aborted) return;
      const models = catalog
        .filter(model => this.#redact(model.id) === model.id && (!model.name || this.#redact(model.name) === model.name));
      const ready = this.#ready.get(provider);
      const readyVersion = this.status(provider).version;
      if (this.#models.get(provider) === entry && ready && readyVersion && argumentCheckKey(provider, readyVersion, ready) === key) {
        entry.models = models;
      }
    } catch { /* Discovery cannot make a signed-in helper unavailable. */ }
    finally { if (this.#models.get(provider) === entry && !entry.models) this.#models.delete(provider); }
  }

  async authenticate(provider: Provider, action: HelperAuthAction, signal: AbortSignal, relay?: LoginRelay) {
    if (this.#authenticating.has(provider)) throw new DelegationError('external-auth-busy');
    this.#authenticating.add(provider);
    this.#models.delete(provider);
    try {
      const candidate = await this.#probe(provider, signal, false);
      if (!this.#launcher) throw new DelegationError('external-helper-unavailable');
      if (this.status(provider).installation !== 'detected') throw new DelegationError('external-cli-unsupported');
      if (!candidate?.authenticate) throw new DelegationError('external-auth-unavailable');
      try {
        const verified = await candidate.authenticate(cliAuthArgs(provider, action.action), action, signal, relay);
        if (provider === 'antigravity_cli' && verified?.exit === 0 && verified.stdout === 'ready') {
          signal.throwIfAborted();
          const status = { ...this.status(provider), login: 'signedIn' as const, ...(verified.probeIssue && { issue: verified.probeIssue }) };
          this.#status.set(provider, status);
          this.#ready.set(provider, candidate);
          void this.#refreshModels(provider, candidate, signal, true);
          return status;
        }
        if (provider === 'gemini_cli' && action.action === 'cli') this.#geminiGoogleSignInDiscontinued = false;
      } catch (error) {
        this.#noteHelperFailure(provider, error);
        if (!signal.aborted) {
          try { await this.#probe(provider, signal); } catch { /* Preserve the sign-in error. */ }
        }
        throw error;
      }
      const ready = await this.#probe(provider, signal);
      if (ready) void this.#refreshModels(provider, ready, signal, true);
      if ((relay || provider === 'antigravity_cli' && action.action === 'cli') && this.status(provider).login !== 'signedIn') {
        throw new DelegationError('external-auth-failed');
      }
      return this.status(provider);
    } catch (error) {
      if (error instanceof DelegationError) throw error;
      this.#status.set(provider, { ...this.status(provider), login: 'probeFailed' });
      throw new DelegationError('external-auth-failed');
    } finally { this.#authenticating.delete(provider); }
  }

  async #probe(provider: Provider, signal: AbortSignal, checkLogin = true) {
    const record = (status: HelperStatus, ready?: HelperCli) => {
      this.#status.set(provider, status);
      if (ready) this.#ready.set(provider, ready);
      else this.#ready.delete(provider);
      return ready;
    };
    const candidate = await this.#launcher?.connect(provider, signal);
    signal.throwIfAborted();
    if (!candidate || !('probe' in candidate)) {
      return record(candidate ? { ...candidate, login: 'unknown' } : unavailableHelper);
    }
    const base: HelperStatus = { installation: 'unsupported', login: 'unknown' };
    const versionReceipt = await candidate.probe(cliArgs(provider, 'version'), signal);
    stopped(versionReceipt);
    signal.throwIfAborted();
    if (versionReceipt.reason === 'external-cli-start-failed') {
      return record({ ...base, issue: 'failed' satisfies HelperIssue });
    }
    if (versionReceipt.reason || versionReceipt.exit !== 0) return record(base);
    const version = cliVersion(provider, versionReceipt.stdout);
    if (!version) return record(base);
    const detected: HelperStatus = { installation: 'detected', version, login: provider === 'antigravity_cli' ? 'unknown' : 'probeFailed',
      ...(candidate.geminiKeyStorage && { geminiKeyStorage: true }) };
    if (!checkLogin) { record(detected); return candidate; }
    const auth = await candidate.probe(cliArgs(provider, 'login'), signal);
    if (auth.probeIssue) detected.issue = auth.probeIssue;
    stopped(auth);
    signal.throwIfAborted();
    // A login probe that ran out of time is a timeout, not a signed-out helper (requirement R1).
    if (auth.reason || auth.exit === null) return record(auth.exit === null && !auth.reason && !detected.issue ? { ...detected, issue: 'timeout' } : detected);
    let details = cliLoginDetails(provider, auth.exit, auth.stdout);
    if (details.login === 'probeFailed' && auth.stderr) details = cliLoginDetails(provider, auth.exit, auth.stderr);
    const status: HelperStatus = { ...detected, ...details,
      ...(provider === 'gemini_cli' && this.#geminiGoogleSignInDiscontinued && { geminiGoogleSignInDiscontinued: true }) };
    if (details.login !== 'signedIn') return record(status);
    if (provider === 'antigravity_cli') return record(status, candidate);
    // The helper is ready from here on, whatever the argument check below finds or fails to find.
    const key = argumentCheckKey(provider, version, candidate);
    const known = this.#arguments.get(key);
    record({ ...status, ...known }, candidate);
    if (!known) this.#checkArguments(provider, candidate, version, key);
    return candidate;
  }

  /**
   * Asks a signed-in helper whether it accepts what OEP passes on a run, so a CLI that changed is found before the
   * owner's first turn and not as a failure of every turn. It runs beside everything else: the helper was recorded as
   * ready before it started, it has its own time budget, and whatever happens to it (a check that hangs, fails or runs
   * out of time) changes nothing but the note on the status. A finished check is kept for that version of that program,
   * so it is asked once and not at every status check or turn.
   */
  #checkArguments(provider: Provider, candidate: HelperCli, version: CliVersion, key: string) {
    if (this.#argumentChecks.has(key)) return;
    const budget = AbortSignal.timeout(this.#argumentCheckMs);
    const report = (note: ArgumentStatus) => {
      if (this.#argumentChecks.get(key) !== check) return;
      this.#arguments.set(key, note);
      const current = this.#status.get(provider);
      // The note goes on the status of the same program only; readiness is not touched.
      if (current?.installation === 'detected' && current.version === version && this.#ready.has(provider) &&
          this.#ready.get(provider)?.identity === candidate.identity) {
        const { arguments: _previous, issue: _issue, ...rest } = current;
        this.#status.set(provider, { ...rest, ...note });
      }
    };
    const check: Promise<void> = Promise.resolve().then(async () => {
      let issue: string | undefined;
      const help = this.#help?.bundle && (provider === 'codex_cli' ? codexHelpArgs('http://127.0.0.1:1') :
        provider === 'claude_code' ? claudeHelpArgs('mcp.json', 'settings.json') : undefined);
      const geminiHelp = provider === 'gemini_cli' ? await this.#readGeminiHelp(candidate, version) : undefined;
      if (geminiHelp && 'issue' in geminiHelp) {
        report({ issue: geminiHelp.issue });
        return;
      }
      const flags = geminiHelp && geminiPolicyFlags(geminiHelp.receipt.stdout);
      for (const item of cliArgumentChecks(provider, version, help, flags)) {
        if (budget.aborted) return;
        const receipt = geminiHelp && item.kind === 'options' ? geminiHelp.receipt : await Promise.race([
          candidate.probe(item.args, budget), new Promise<undefined>(resolve =>
            budget.addEventListener('abort', () => resolve(undefined), { once: true }))]);
        // A check that could not be run or did not finish is asked again another time.
        if (budget.aborted || !receipt || receipt.reason || receipt.exit === null) return;
        const said = cliArgumentIssue(item, receipt);
        if (said) { issue = sanitizeHelperMessage(said, this.#redact); break; }
      }
      report(issue ? { arguments: issue } : {});
    }).catch(() => { /* A failed check leaves the helper as it was. */ }).finally(() => {
      if (this.#argumentChecks.get(key) === check) this.#argumentChecks.delete(key);
    });
    this.#argumentChecks.set(key, check);
  }

  // The diagnostic and run use the same answer by CLI path and version, including a failure that selects the
  // legacy flags. An explicit recheck or a failed legacy run can discard a failed answer.
  #readGeminiHelp(candidate: HelperCli, version: CliVersion) {
    const key = argumentCheckKey('gemini_cli', version, candidate);
    const known = this.#geminiHelp.get(key);
    if (known) return known;
    const budget = AbortSignal.timeout(this.#argumentCheckMs);
    const pending = Promise.race([Promise.resolve().then(() => candidate.probe(['--help'], budget)),
      new Promise<undefined>(resolve => budget.addEventListener('abort', () => resolve(undefined), { once: true }))])
      .catch(() => undefined).then((receipt): GeminiHelp => {
        if (receipt?.exit === 0 && !receipt.reason && receipt.orphans === 0 &&
            /(?:^|[\s,])--help(?![\w-])/.test(receipt.stdout)) return { receipt };
        return { issue: budget.aborted || receipt?.exit === null && !receipt.reason ? 'options-probe-timeout' : 'options-probe-failed' };
      });
    this.#geminiHelp.set(key, pending);
    return pending;
  }

  /**
   * A project turn runs Cursor Agent read-only (B1 and M-a reviews, 2026-12-07), so its help must list `--sandbox` and
   * `--mode` with `ask`. The answer is kept for that program and version; one that could not be had is asked again at
   * the next project turn.
   */
  #cursorHasReadOnly(candidate: HelperCli, version: CliVersion) {
    const key = argumentCheckKey('cursor_agent', version, candidate);
    const known = this.#cursorReadOnly.get(key);
    if (known) return known;
    const budget = AbortSignal.timeout(this.#argumentCheckMs);
    const pending = Promise.race([Promise.resolve().then(() => candidate.probe(cursorReadOnlyCheck.args, budget)),
      new Promise<undefined>(resolve => budget.addEventListener('abort', () => resolve(undefined), { once: true }))])
      .catch(() => undefined).then(receipt => {
        if (!receipt || budget.aborted || receipt.reason || receipt.exit !== 0 || !/(?:^|[\s,])--help(?![\w-])/.test(receipt.stdout)) {
          this.#cursorReadOnly.delete(key);
          return undefined;
        }
        return cliArgumentIssue(cursorReadOnlyCheck, receipt) === undefined && cursorHelpOffersAsk(receipt.stdout);
      });
    this.#cursorReadOnly.set(key, pending);
    return pending;
  }

  async #geminiPolicy(candidate: HelperCli, version: CliVersion) {
    const help = await this.#readGeminiHelp(candidate, version);
    const flags = 'receipt' in help ? geminiPolicyFlags(help.receipt.stdout) : [];
    if (flags.length) return { root: this.#root, flags };
  }

  #retryGeminiOptionsAfterFailure(provider: Provider, candidate: HelperCli, version: CliVersion) {
    if (provider !== 'gemini_cli') return;
    const key = argumentCheckKey(provider, version, candidate);
    if (!this.#arguments.get(key)?.issue) return;
    this.#arguments.delete(key);
    this.#geminiHelp.delete(key);
  }

  /** Ends when the argument check that is running for this helper, if any, has finished or run out of its time. */
  async argumentsChecked(provider: Provider) {
    await Promise.all([...this.#argumentChecks].filter(([key]) => key.startsWith(provider + '\0')).map(([, check]) => check));
  }

  private unavailable(provider: Provider) {
    return new DelegationError(!this.#launcher ? 'external-helper-unavailable' :
      this.status(provider).installation !== 'detected' ? 'external-cli-unsupported' : 'external-cli-login-unavailable');
  }

  async executeTurn(snapshot: Snapshot, signal: AbortSignal, start: (version: CliVersion, guardedJob?: boolean) => void | Promise<void>,
    validate: () => Promise<unknown>, { timing, resume, publish, onJob, writerJob, note, handoff, agent }: ExternalTurnExecution) {
    const provider = snapshot.provider;
    if (this.#authenticating.has(provider)) throw new DelegationError('external-auth-busy');
    const key = provider + ':' + snapshot.sessionId;
    const previous = this.#workingFiles.get(key);
    const prepare = (staged?: StagedHelperFile[]) => workspaceTask('stageHelperTurn', [this.#root, snapshot, previous, staged], signal);
    const connect = async () => {
      const candidate = this.#ready.get(provider) ?? await timing.measure('preflightMs', () => this.#probe(provider, signal));
      if (!candidate) throw this.unavailable(provider);
      if (candidate.prepare) await timing.measure('preflightMs', () => candidate.prepare!());
      return candidate;
    };
    let released = false;
    let receipt: CliReceipt | undefined;
    let help: Awaited<ReturnType<typeof startHelperHelp>>;
    let plugins: ClaudePluginRun | undefined;
    let codex: CodexPlugins | undefined;
    const resumable = resumesNativeSession(provider);
    try {
      // A Codex agent with plugins stages their Skills with the copy, which needs the Codex version first (agent roles or
      // Skills); every other turn prepares the copy and the CLI side by side.
      const codexList = this.#codexPluginList(provider, agent);
      const cliPromise = connect();
      const copyPromise = codexList.length ? cliPromise.then(() => {
        codex = this.#codexPlugins(codexList, agent, this.status(provider).version, snapshot);
        return timing.measure('copyMs', () => prepare(codex?.files));
      }) : timing.measure('copyMs', () => prepare());
      // Wait for both steps to settle before returning, so a retry cannot overlap a partially reconciled copy.
      const [copyResult, cliResult] = await Promise.allSettled([copyPromise, cliPromise]);
      if (cliResult.status === 'rejected') throw cliResult.reason;
      if (copyResult.status === 'rejected') throw copyResult.reason;
      const copy = copyResult.value;
      const cli = cliResult.value;
      const apps = this.#appTools(agent);
      help = this.#help || apps ? await startHelperHelp(this.#help, provider, this.#root, signal, copy.work.root,
        Buffer.from(snapshot.content).toString('utf8'), apps) : undefined;
      const version = this.status(provider).version!;
      const geminiPolicy = provider === 'gemini_cli' ? await timing.measure('preflightMs', () => this.#geminiPolicy(cli, version)) : undefined;
      signal.throwIfAborted();
      const grants = snapshot.manifest.access?.grants ?? [];
      const access = copy.project || grants.length ? { ...copy.project && { project: copy.project.root }, grants } : undefined;
      // Cursor Agent stays out of the real folder only with ask mode and its local sandbox. Cursor 2026.11 exits at start
      // when the sandbox is asked for on Windows, where it has none, so a project turn there is refused before it starts
      // (DECISIONS 2026-12-07); a Cursor turn without a project runs as before.
      if (provider === 'cursor_agent' && access && this.#platform === 'win32') throw new DelegationError('external-cursor-project-windows');
      // Cursor Agent reads the real folder only in its read-only mode; a version without it is not given the folder.
      if (provider === 'cursor_agent' && access && !await timing.measure('preflightMs', () => this.#cursorHasReadOnly(cli, version))) {
        throw new DelegationError('external-cursor-read-only-unavailable');
      }
      plugins = this.#claudePlugins(provider, agent, version, snapshotTask(snapshot), help);
      const args = cliArgs(provider, 'run', undefined, resumable ? { resume } : undefined, version,
        codex ? [...help?.args ?? [], ...codex.args] : plugins ? plugins.helpArgs : help?.args, undefined, snapshot.modelSelection, access,
        plugins?.profile);
      let launchedAt: number | undefined;
      // Claude Code runs `/plugin:command` only at the very start of its input, so earlier conversation follows it there.
      const prompt = plugins?.command && handoff ? `${copy.prompt}\n\n${handoff.trimEnd()}` : (handoff ?? '') + copy.prompt;
      receipt = await cli.run(args, { ...copy, prompt: prompt + (note ?? '') + (help?.prompt ?? '') + (plugins?.prompt ?? '') + (codex?.prompt ?? ''),
        helpEnvironment: plugins?.environment ?? (codex ? { ...help?.environment, ...codex.environment } : help?.environment),
        helpPrepare: help?.prepare, geminiPolicy, modelSelection: snapshot.modelSelection,
        onGeminiKeyRead: this.#noteGeminiKeyRead, access }, signal, async guardedJob => {
        if (released || this.#authenticating.has(provider) || !helperReady(this.status(provider))) {
          throw new DelegationError('external-cli-login-unavailable');
        }
        signal.throwIfAborted();
        await start(this.status(provider).version!, guardedJob);
        signal.throwIfAborted();
        released = true;
        launchedAt = performance.now();
      }, undefined, {
        onJob, writerJob,
        stdout: cliTextStream(provider, publish),
        onTiming: (elapsed, first) => {
          timing.add('cliMs', elapsed);
          if (first !== undefined) timing.add('spawnToOutputMs', first);
        },
      });
      if (launchedAt !== undefined && timing.values.cliMs === undefined) timing.add('cliMs', performance.now() - launchedAt);
      stopped(receipt);
      await help?.close();
      signal.throwIfAborted();
      if (receipt.reason === 'external-cli-start-failed' || receipt.exit !== 0) {
        this.#ready.delete(provider);
        if (!geminiPolicy) this.#retryGeminiOptionsAfterFailure(provider, cli, version);
      }
      if (receipt.reason) throw new DelegationError(receipt.reason);
      const output = receipt;
      const result = cliReply(provider, output, released, () => parsedCliResult(provider, output.stdout, provider === 'claude_code'), this.#redact);
      const collected = await Promise.allSettled([
        timing.measure('collectMs', () => workspaceTask('collectHelperTurn',
          [this.#root, { provider, id: snapshot.id }, copy], signal)),
        validate(),
      ]);
      signal.throwIfAborted();
      const [changeResult, verified] = collected;
      if (verified.status === 'rejected') throw verified.reason;
      if (changeResult.status === 'rejected') {
        const error = changeResult.reason;
        throw error instanceof DelegationError ? error : new DelegationError(externalCopyUnsafe);
      }
      const { index, ...changes } = changeResult.value;
      this.#workingFiles.delete(key);
      this.#workingFiles.set(key, { work: copy.work, index });
      if (this.#workingFiles.size > 8) this.#workingFiles.delete(this.#workingFiles.keys().next().value!);
      const report = (plugins ?? codex)?.report;
      return { ...result, ...changes, ...(copy.notice && { notice: copy.notice }), ...(report && { plugins: report }) };
    } catch (error) {
      this.#noteHelperFailure(provider, error);
      this.#workingFiles.delete(key);
      if (error instanceof ExternalExecutionUnknown || released && !receipt) throw new ExternalExecutionUnknown();
      signal.throwIfAborted();
      throw error;
    } finally {
      plugins?.close();
      codex?.close();
      await help?.close();
    }
  }

  // Limits are optional: chat turns and delegations pass none, so the helper decides when to give up (owner decision 2026-12-01).
  async execute(snapshot: Snapshot, runId: string, limits: { maxTurns?: number; timeoutMs?: number; purpose?: 'bi-conversion'; agent?: string },
    signal: AbortSignal, check: () => void,
    start: (version: CliVersion) => void | Promise<void>, audit: (reason: string, members?: number) => void,
    validate: () => void | Promise<unknown>, discardResult = false,
    consume?: (directory: string, digest: string) => void) {
    const provider = snapshot.provider;
    if (this.#authenticating.has(provider)) throw new DelegationError('external-auth-busy');
    const candidate = await this.#probe(provider, signal);
    check();
    if (!candidate) {
      throw this.unavailable(provider);
    }
    if (discardResult) await validate();
    let help: Awaited<ReturnType<typeof startHelperHelp>>;
    let plugins: ClaudePluginRun | undefined;
    let codex: CodexPlugins | undefined;
    let run: OutputDirectory | undefined;
    let released = false;
    let zero = false;
    try {
      // A BI conversion gets no plugins.
      codex = limits.purpose === 'bi-conversion' ? undefined :
        this.#codexPlugins(this.#codexPluginList(provider, limits.agent), limits.agent, this.status(provider).version, snapshot);
      const copy = await workspaceTask('stageCopy', [this.#root, runId, snapshot, false, codex?.files], signal);
      run = copy.run;
      const { work, inputs, scratch, prompt } = copy.staged;
      check();
      // A BI conversion runs with the helper's sandbox on and its search off, and gets no MCP server of any kind.
      const apps = limits.purpose === 'bi-conversion' ? undefined : this.#appTools(limits.agent);
      help = (this.#help || apps) && limits.purpose !== 'bi-conversion'
        ? await startHelperHelp(this.#help, provider, this.#root, signal, work.root, Buffer.from(snapshot.content).toString('utf8'), apps)
        : undefined;
      const version = this.status(provider).version!;
      const geminiPolicy = provider === 'gemini_cli' ? await this.#geminiPolicy(candidate, version) : undefined;
      check();
      // A BI conversion gets no plugins either.
      plugins = limits.purpose === 'bi-conversion' ? undefined :
        this.#claudePlugins(provider, limits.agent, version, snapshotTask(snapshot), help);
      const args = cliArgs(provider, 'run', limits.maxTurns, undefined, version,
        codex ? [...help?.args ?? [], ...codex.args] : plugins ? plugins.helpArgs : help?.args, limits.purpose, undefined, undefined, plugins?.profile);
      const receipt = await candidate.run(args, { work, inputs, scratch,
        prompt: prompt + (help?.prompt ?? '') + (plugins?.prompt ?? '') + (codex?.prompt ?? ''),
        helpEnvironment: plugins?.environment ?? (codex ? { ...help?.environment, ...codex.environment } : help?.environment),
        helpPrepare: help?.prepare, geminiPolicy,
        onGeminiKeyRead: this.#noteGeminiKeyRead }, signal, async () => {
        if (released || this.#authenticating.has(provider) || !helperReady(this.status(provider))) {
          throw new DelegationError('external-cli-login-unavailable');
        }
        check();
        await start(this.status(provider).version!);
        check();
        released = true;
      }, limits.timeoutMs);
      stopped(receipt);
      zero = true;
      if (receipt.exit !== 0 && !geminiPolicy) this.#retryGeminiOptionsAfterFailure(provider, candidate, version);
      await help?.close();
      audit('external-job-stopped', receipt.members);
      check();
      if (receipt.reason) throw new DelegationError(receipt.reason);
      const reply = cliReply(provider, receipt, released, () => checkCliResult(provider, receipt.stdout), this.#redact);
      const changes = await (async () => {
        try { return await workspaceTask('collectCopy', [copy.run, copy.staged, provider], signal); }
        catch (error) {
          check();
          throw error instanceof DelegationError ? error : new DelegationError(externalCopyUnsafe);
        }
      })();
      await validate();
      check();
      consume?.(run.root, changes.manifestSha256);
      if (discardResult) await workspaceTask('discardCopy', [run], signal);
      return { summary: `${changes.count} ${changes.count === 1 ? 'file changed' : 'files changed'}.`,
        reply, changes, copyDirectory: run.root, ...((plugins ?? codex) && { plugins: (plugins ?? codex)!.report }) };
    } catch (error) {
      this.#noteHelperFailure(provider, error);
      if (released && !zero || error instanceof UnverifiedWorkspaceCleanup) throw new ExternalExecutionUnknown();
      try {
        if (run) {
          await workspaceTask('discardCopy', [run], AbortSignal.timeout(30_000));
          audit('external-copy-discarded');
        }
      } catch { throw new ExternalExecutionUnknown(); }
      throw error;
    } finally {
      plugins?.close();
      codex?.close();
      await help?.close();
    }
  }
}
