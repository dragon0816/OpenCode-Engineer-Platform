import { DelegationError } from './delegation-ledger.ts';
import { checkCliResult, cliArgs, cliAuthArgs, cliLoginDetails, cliVersion, helperReady, unavailableHelper, type CliVersion, type HelperAuthAction,
  type HelperStatus, type IsolationIssue } from './external-cli.ts';
import type { Provider, Snapshot } from './external-ledger.ts';
import type { LoginRelay } from './external-login.ts';
import { UnverifiedWorkspaceCleanup, workspaceTask } from './workspace-task.ts';
import type { WorkspaceTask } from './workspace-task-worker.ts';
import type { OutputDirectory } from './workspace-write.ts';

type Copy = WorkspaceTask['stageCopy']['result']['staged'];
export type CliReceipt = {
  exit: number | null; stdout: string; members: number; orphans: number;
  stderr?: string;
  reason?: 'external-cli-output-limit' | 'external-cli-start-failed' | 'external-auth-setup-required';
};
export type VerifiedCli = {
  // The boundary must pin the executable object for probes and the job, not only its pathname.
  pin: { version: CliVersion; sha256: string };
  sha256: string;
  copyRoot?: string;
  probe(args: string[], signal: AbortSignal): Promise<CliReceipt>;
  authenticate?(args: string[], action: HelperAuthAction, signal: AbortSignal, relay?: LoginRelay): Promise<void>;
  run(args: string[], copy: Pick<Copy, 'work' | 'inputs' | 'scratch' | 'prompt'>, signal: AbortSignal,
    release: () => void | Promise<void>, timeoutMs: number): Promise<CliReceipt>;
};
export interface ExternalIsolation {
  // Connect only after verifying the dedicated OS identity, effective ACLs and binary.
  // A stopped receipt requires the live Job member count to be checked.
  connect(provider: Provider, signal: AbortSignal): Promise<
    { isolation: HelperStatus['isolation']; installation: 'unknown' | 'missing' | 'unsupported'; issue?: IsolationIssue } | VerifiedCli>;
}

export class ExternalExecutionUnknown extends Error {
  constructor() { super('External execution boundary has no verified stop receipt'); }
}

function stopped(receipt: CliReceipt) {
  if (!Number.isSafeInteger(receipt.members) || receipt.members < 0 || receipt.orphans !== 0) throw new ExternalExecutionUnknown();
}

export class ExternalExecutor {
  readonly #root: string;
  readonly #isolation?: ExternalIsolation;
  readonly #status = new Map<Provider, HelperStatus>();
  #authenticating = false;

  constructor(root: string, isolation?: ExternalIsolation) { this.#root = root; this.#isolation = isolation; }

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
      if (this.status(provider).isolation !== 'verified') throw new DelegationError('external-isolation-unavailable');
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
    const candidate = await this.#isolation?.connect(provider, signal);
    signal.throwIfAborted();
    if (!candidate || !('pin' in candidate)) {
      this.#status.set(provider, candidate ? { ...candidate, login: 'unknown' } : unavailableHelper);
      return;
    }
    const base: HelperStatus = { installation: 'unsupported', isolation: 'verified', login: 'unknown', pinnedVersion: candidate.pin.version };
    this.#status.set(provider, base);
    if (!/^[a-f\d]{64}$/.test(candidate.pin.sha256) || candidate.sha256 !== candidate.pin.sha256) return;
    const versionReceipt = await candidate.probe(cliArgs(provider, 'version'), signal);
    stopped(versionReceipt);
    signal.throwIfAborted();
    if (versionReceipt.reason || versionReceipt.exit !== 0) return;
    const version = cliVersion(provider, versionReceipt.stdout);
    this.#status.set(provider, { ...base, version });
    if (version !== candidate.pin.version) return;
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

  async execute(snapshot: Snapshot, runId: string, limits: { maxTurns?: number; timeoutMs: number }, signal: AbortSignal, check: () => void,
    start: (version: CliVersion) => void | Promise<void>, audit: (reason: string, members?: number) => void,
    validate: () => void | Promise<unknown>, discardResult = false) {
    const provider = snapshot.provider;
    if (this.#authenticating) throw new DelegationError('external-auth-busy');
    const candidate = await this.#probe(provider, signal);
    check();
    if (!candidate) {
      const status = this.status(provider);
      throw new DelegationError(status.isolation !== 'verified' ? 'external-isolation-unavailable' :
        status.installation !== 'detected' ? 'external-cli-unsupported' : 'external-cli-login-unavailable');
    }
    if (discardResult) await validate();
    const args = cliArgs(provider, 'run', limits.maxTurns);
    let run: OutputDirectory | undefined;
    let released = false;
    let zero = false;
    try {
      const copy = await workspaceTask('stageCopy', [candidate.copyRoot ?? this.#root, runId, snapshot, candidate.copyRoot !== undefined], signal);
      run = copy.run;
      const { work, inputs, scratch, prompt } = copy.staged;
      check();
      const receipt = await candidate.run(args, { work, inputs, scratch, prompt }, signal, async () => {
        if (released || this.#authenticating || !helperReady(this.status(provider))) {
          throw new DelegationError('external-isolation-unavailable');
        }
        check();
        await start(candidate.pin.version);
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
