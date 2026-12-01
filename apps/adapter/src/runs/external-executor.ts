import { DelegationError } from './delegation-ledger.ts';
import { checkCliResult, cliArgs, cliAuthArgs, cliLoginDetails, cliVersion, helperReady, unavailableHelper, type CliVersion, type HelperAuthAction,
  type HelperIssue, type HelperStatus } from './external-cli.ts';
import type { Provider, Snapshot } from './external-ledger.ts';
import type { LoginRelay } from './external-login.ts';
import { UnverifiedWorkspaceCleanup, workspaceTask } from './workspace-task.ts';
import type { WorkspaceTask } from './workspace-task-worker.ts';
import type { OutputDirectory } from './workspace-write.ts';

type Copy = WorkspaceTask['stageCopy']['result']['staged'];
export type CliReceipt = {
  exit: number | null; stdout: string; members: number; orphans: number;
  stderr?: string;
  reason?: 'external-cli-output-limit' | 'external-cli-start-failed';
};
// A helper CLI found on this computer. It runs directly under the owner's Windows account.
export type HelperCli = {
  probe(args: string[], signal: AbortSignal): Promise<CliReceipt>;
  authenticate?(args: string[], action: HelperAuthAction, signal: AbortSignal, relay?: LoginRelay): Promise<void>;
  run(args: string[], copy: Pick<Copy, 'work' | 'inputs' | 'scratch' | 'prompt'>, signal: AbortSignal,
    release: () => void | Promise<void>, timeoutMs?: number): Promise<CliReceipt>;
};
export interface ExternalLauncher {
  // Find the provider's CLI. A stopped receipt requires every process the CLI started to have ended.
  connect(provider: Provider, signal: AbortSignal): Promise<{ installation: 'unknown' | 'missing'; issue?: HelperIssue } | HelperCli>;
}

export class ExternalExecutionUnknown extends Error {
  constructor() { super('External execution boundary has no verified stop receipt'); }
}

function stopped(receipt: CliReceipt) {
  if (!Number.isSafeInteger(receipt.members) || receipt.members < 0 || receipt.orphans !== 0) throw new ExternalExecutionUnknown();
}

export class ExternalExecutor {
  readonly #root: string;
  readonly #launcher?: ExternalLauncher;
  readonly #status = new Map<Provider, HelperStatus>();
  #authenticating = false;

  constructor(root: string, launcher?: ExternalLauncher) { this.#root = root; this.#launcher = launcher; }

  status(provider: Provider) { return this.#status.get(provider) ?? unavailableHelper; }

  async refresh(provider: Provider, signal: AbortSignal) {
    if (this.#authenticating) return this.status(provider);
    try { await this.#probe(provider, signal); }
    catch { this.#status.set(provider, unavailableHelper); }
    return this.status(provider);
  }

  async authenticate(provider: Provider, action: HelperAuthAction, signal: AbortSignal, relay?: LoginRelay) {
    if (this.#authenticating) throw new DelegationError('external-auth-busy');
    this.#authenticating = true;
    try {
      const candidate = await this.#probe(provider, signal, false);
      if (!this.#launcher) throw new DelegationError('external-helper-unavailable');
      if (this.status(provider).installation !== 'detected') throw new DelegationError('external-cli-unsupported');
      if (!candidate?.authenticate) throw new DelegationError('external-auth-unavailable');
      try {
        await candidate.authenticate(cliAuthArgs(provider, action.action), action, signal, relay);
      } catch (error) {
        if (!signal.aborted) {
          try { await this.#probe(provider, signal); } catch { /* Preserve the sign-in error. */ }
        }
        throw error;
      }
      await this.#probe(provider, signal);
      if (relay && this.status(provider).login !== 'signedIn') throw new DelegationError('external-auth-failed');
      return this.status(provider);
    } catch (error) {
      if (error instanceof DelegationError) throw error;
      this.#status.set(provider, { ...this.status(provider), login: 'probeFailed' });
      throw new DelegationError('external-auth-failed');
    } finally { this.#authenticating = false; }
  }

  async #probe(provider: Provider, signal: AbortSignal, checkLogin = true) {
    const candidate = await this.#launcher?.connect(provider, signal);
    signal.throwIfAborted();
    if (!candidate || !('probe' in candidate)) {
      this.#status.set(provider, candidate ? { ...candidate, login: 'unknown' } : unavailableHelper);
      return;
    }
    const base: HelperStatus = { installation: 'unsupported', login: 'unknown' };
    this.#status.set(provider, base);
    const versionReceipt = await candidate.probe(cliArgs(provider, 'version'), signal);
    stopped(versionReceipt);
    signal.throwIfAborted();
    if (versionReceipt.reason === 'external-cli-start-failed') {
      this.#status.set(provider, { ...base, issue: 'failed' satisfies HelperIssue });
      return;
    }
    if (versionReceipt.reason || versionReceipt.exit !== 0) return;
    const version = cliVersion(provider, versionReceipt.stdout);
    if (!version) return;
    this.#status.set(provider, { ...base, installation: 'detected', version, login: 'probeFailed' });
    if (!checkLogin) return candidate;
    const auth = await candidate.probe(cliArgs(provider, 'login'), signal);
    stopped(auth);
    signal.throwIfAborted();
    if (auth.reason || auth.exit === null) return;
    let details = cliLoginDetails(provider, auth.exit, auth.stdout);
    if (details.login === 'probeFailed' && auth.stderr) details = cliLoginDetails(provider, auth.exit, auth.stderr);
    this.#status.set(provider, { ...base, installation: 'detected', version, ...details });
    if (details.login === 'signedIn') return candidate;
  }

  // Limits are optional: chat turns and delegations pass none, so the helper decides when to give up (owner decision 2026-12-01).
  async execute(snapshot: Snapshot, runId: string, limits: { maxTurns?: number; timeoutMs?: number }, signal: AbortSignal, check: () => void,
    start: (version: CliVersion) => void | Promise<void>, audit: (reason: string, members?: number) => void,
    validate: () => void | Promise<unknown>, discardResult = false) {
    const provider = snapshot.provider;
    if (this.#authenticating) throw new DelegationError('external-auth-busy');
    const candidate = await this.#probe(provider, signal);
    check();
    if (!candidate) {
      const status = this.status(provider);
      throw new DelegationError(!this.#launcher ? 'external-helper-unavailable' :
        status.installation !== 'detected' ? 'external-cli-unsupported' : 'external-cli-login-unavailable');
    }
    if (discardResult) await validate();
    const args = cliArgs(provider, 'run', limits.maxTurns);
    let run: OutputDirectory | undefined;
    let released = false;
    let zero = false;
    try {
      const copy = await workspaceTask('stageCopy', [this.#root, runId, snapshot, false], signal);
      run = copy.run;
      const { work, inputs, scratch, prompt } = copy.staged;
      check();
      const receipt = await candidate.run(args, { work, inputs, scratch, prompt }, signal, async () => {
        if (released || this.#authenticating || !helperReady(this.status(provider))) {
          throw new DelegationError('external-cli-login-unavailable');
        }
        check();
        await start(this.status(provider).version!);
        check();
        released = true;
      }, limits.timeoutMs);
      stopped(receipt);
      zero = true;
      audit('external-job-stopped', receipt.members);
      check();
      if (receipt.reason) throw new DelegationError(receipt.reason);
      if (!released || receipt.exit !== 0) throw new DelegationError('external-cli-failed');
      const reply = checkCliResult(provider, receipt.stdout);
      const changes = await (async () => {
        try { return await workspaceTask('collectCopy', [copy.run, copy.staged], signal); }
        catch (error) {
          check();
          throw error instanceof DelegationError ? error : new DelegationError('external-copy-unsafe');
        }
      })();
      await validate();
      check();
      if (discardResult) await workspaceTask('discardCopy', [run], signal);
      return { summary: `${changes.count} ${changes.count === 1 ? 'file changed' : 'files changed'}.`,
        reply, changes, copyDirectory: run.root };
    } catch (error) {
      if (released && !zero || error instanceof UnverifiedWorkspaceCleanup) throw new ExternalExecutionUnknown();
      try {
        if (run) {
          await workspaceTask('discardCopy', [run], AbortSignal.timeout(30_000));
          audit('external-copy-discarded');
        }
      } catch { throw new ExternalExecutionUnknown(); }
      throw error;
    }
  }
}
