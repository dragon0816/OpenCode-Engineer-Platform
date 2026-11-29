import { spawn } from 'node:child_process';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DelegationError } from './delegation-ledger.ts';
import { validCliVersion, type IsolationIssue } from './external-cli.ts';
import type { CliReceipt, ExternalIsolation, VerifiedCli } from './external-executor.ts';
import { helperLimitFields, type Provider } from './external-ledger.ts';
import { loginOutput, type LoginRelay } from './external-login.ts';

type Pin = VerifiedCli['pin'];
type Release = Parameters<VerifiedCli['run']>[3];
type Inspection =
  | { isolation: 'unavailable'; installation: 'unknown'; issue?: IsolationIssue }
  | { isolation: 'verified'; installation: 'missing' | 'unsupported' }
  | { isolation: 'verified'; pin: Pin; copyRoot: string };
type Invocation = {
  provider: Provider; operation: 'version' | 'status' | 'key' | 'cli' | 'device' | 'logout' | 'run';
  pin: Pin; arguments: string[]; input?: string; runId?: string; timeoutMs?: number;
};
export interface WindowsHelperOs {
  inspect(provider: Provider, signal: AbortSignal): Promise<Inspection>;
  invoke(request: Invocation, signal: AbortSignal, release?: Release, relay?: LoginRelay): Promise<CliReceipt>;
}

const unavailable = { isolation: 'unavailable', installation: 'unknown' } as const;
const invalid = () => new DelegationError('external-isolation-unavailable');
const supervisor = fileURLToPath(new URL('../../../../scripts/windows/external-helper-job.ps1', import.meta.url));
const maximumOutput = 200_000;
// Exit codes of external-helper-job.ps1 for refusals it can name. Any other failure exits with 1.
const supervisorIssues: Record<number, IsolationIssue> = { 10: 'busy', 11: 'setup', 12: 'mismatch', 13: 'probe' };

// A supervisor exit without a receipt. The issue is a fixed code, never script output.
export class HelperBoundaryError extends DelegationError {
  readonly issue: IsolationIssue;
  constructor(issue: IsolationIssue) {
    super('external-isolation-unavailable');
    this.issue = issue;
  }
}

// The packaged desktop end-to-end test runs a synthetic supervisor that speaks the same protocol. It needs both
// variables; OEP_DESKTOP_E2E also opens a DevTools port, so it is never set for a person's installation.
export function supervisorScript(env: NodeJS.ProcessEnv = process.env) {
  const synthetic = env.OEP_DESKTOP_E2E === '1' ? env.OEP_TEST_HELPER_SUPERVISOR : undefined;
  return synthetic && isAbsolute(synthetic) && synthetic.endsWith('.ps1') ? synthetic : supervisor;
}

export const syntheticSupervisor = (env: NodeJS.ProcessEnv = process.env) => supervisorScript(env) !== supervisor;

function startSupervisor() {
  const windows = process.env.SystemRoot;
  if (process.platform !== 'win32' || !windows) throw invalid();
  const powershell = join(windows, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = supervisorScript();
  return spawn(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], {
    cwd: dirname(script), stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true,
    env: { SystemRoot: windows, WINDIR: windows, TEMP: process.env.TEMP, TMP: process.env.TMP },
  });
}

export function windowsHelperOs(dataRoot: string, launch = startSupervisor): WindowsHelperOs {
  async function request(data: Record<string, unknown>, signal: AbortSignal, release?: Release, relay?: LoginRelay): Promise<unknown> {
    signal.throwIfAborted();
    const child = launch();
    const payload = JSON.stringify({ ...data, dataRoot, owner: process.pid, relay: Boolean(relay) }) + '\n';
    const output = relay && loginOutput(data.provider as Provider, (prompt) => relay.publish(prompt));
    relay?.bind((code) => {
      signal.throwIfAborted();
      child.stdin.write('code:' + code + '\n');
    });
    return new Promise((done, reject) => {
      let buffer = '';
      let releasing: Promise<void> | undefined;
      let closed = false;
      let failure: unknown;
      let expired = false;
      let killAfter: NodeJS.Timeout | undefined;
      const cancel = () => {
        if (closed) return;
        child.stdin.end();
        killAfter ??= setTimeout(() => child.kill(), 6_000);
      };
      const login = data.operation === 'cli' || data.operation === 'device';
      const deadline = setTimeout(() => {
        expired = true;
        if (login) failure ??= new DelegationError('external-auth-timeout');
        cancel();
      }, data.operation === 'run' ? Number(data.timeoutMs) + 5_000 : login ? 174_000 : 14_000);
      signal.addEventListener('abort', cancel, { once: true });
      child.stdin.on('error', () => {});
      child.on('error', () => { failure ??= invalid(); });
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
        if (failure) return;
        buffer += chunk;
        if (buffer.length > maximumOutput) { failure = invalid(); cancel(); return; }
        if (output) {
          while (buffer.startsWith('out:') || buffer.startsWith('err:')) {
            const separator = buffer.indexOf('\n');
            if (separator === -1) break;
            output(buffer.startsWith('out:') ? 0 : 1, Buffer.from(buffer.slice(4, separator).trimEnd(), 'base64'));
            buffer = buffer.slice(separator + 1);
          }
          return;
        }
        if (!release || releasing || !buffer.includes('\n')) return;
        const separator = buffer.indexOf('\n');
        if (buffer.slice(0, separator).trim() !== 'ready') return;
        buffer = buffer.slice(separator + 1);
        releasing = (async () => {
          signal.throwIfAborted();
          await release();
          signal.throwIfAborted();
          if (!child.stdin.writableEnded && child.exitCode === null) child.stdin.write('run\n');
        })().catch(error => { failure = error; cancel(); });
      });
      child.once('close', async (exit) => {
        closed = true;
        clearTimeout(deadline);
        clearTimeout(killAfter);
        signal.removeEventListener('abort', cancel);
        await releasing;
        if (failure) { reject(failure); return; }
        if (exit !== 0) { reject(new HelperBoundaryError(expired ? 'timeout' : supervisorIssues[exit ?? -1] ?? 'failed')); return; }
        try { done(JSON.parse(buffer)); }
        catch { reject(invalid()); }
      });
      if (signal.aborted) cancel();
      else child.stdin.write(payload);
    });
  }
  return {
    async inspect(provider, signal) {
      const result = await request({ provider, operation: 'inspect' }, signal) as Partial<Inspection> | null;
      if (!result || result.isolation !== 'verified') return unavailable;
      if ('installation' in result && (result.installation === 'missing' || result.installation === 'unsupported')) {
        return { isolation: 'verified', installation: result.installation };
      }
      if (!('pin' in result) || !validCliVersion(provider, result.pin?.version) ||
          typeof result.pin.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(result.pin.sha256) || typeof result.copyRoot !== 'string') throw invalid();
      return { isolation: 'verified', pin: { version: result.pin.version, sha256: result.pin.sha256 }, copyRoot: result.copyRoot };
    },
    async invoke(data, signal, release, relay) {
      const result = await request(data, signal, release, relay) as Partial<CliReceipt> | null;
      if (!result || result.exit !== null && !Number.isSafeInteger(result.exit) || !Number.isSafeInteger(result.members) ||
          !Number.isSafeInteger(result.orphans) || typeof result.stdout !== 'string' || result.stderr != null && typeof result.stderr !== 'string' ||
          result.reason != null && result.reason !== 'external-cli-output-limit' && result.reason !== 'external-auth-setup-required') throw invalid();
      const decode = (value: string) => new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(value, 'base64'));
      return { exit: result.exit!, members: result.members!, orphans: result.orphans!, reason: result.reason ?? undefined,
        stdout: decode(result.stdout), ...(result.stderr && { stderr: decode(result.stderr) }) };
    },
  };
}

export function windowsExternalIsolation(dataRoot: string, os = windowsHelperOs(dataRoot)): ExternalIsolation {
  return {
    async connect(provider, signal) {
      let result: Inspection;
      try { result = await os.inspect(provider, signal); }
      catch (error) {
        signal.throwIfAborted();
        return { ...unavailable, issue: error instanceof HelperBoundaryError ? error.issue : 'failed' };
      }
      if (!('pin' in result)) return result;
      const { pin, copyRoot } = result;
      const invoke = (operation: Invocation['operation'], args: string[], stop: AbortSignal, input?: string,
        runId?: string, release?: Release, relay?: LoginRelay) => os.invoke({ provider, operation, pin, arguments: args, input, runId }, stop, release, relay);
      return {
        pin, sha256: pin.sha256, copyRoot,
        probe: (args, stop) => invoke(args[0] === '--version' ? 'version' : 'status', args, stop),
        authenticate: async (args, action, stop, relay) => {
          const receipt = await invoke(action.action, args, stop, action.action === 'key' ? action.key + '\n' : undefined,
            undefined, undefined, relay);
          stop.throwIfAborted();
          if (receipt.reason === 'external-auth-setup-required') throw new DelegationError(receipt.reason);
          if (receipt.exit === null && !receipt.reason && receipt.orphans === 0) throw new DelegationError('external-auth-timeout');
          if (receipt.exit !== 0 || receipt.reason || receipt.orphans !== 0) throw new DelegationError('external-auth-failed');
        },
        run: (args, copy, stop, release, timeoutMs) => {
          const run = dirname(copy.work.root);
          if (dirname(run) !== resolve(copyRoot) || copy.scratch.root !== join(run, 'scratch') ||
              copy.inputs.root !== join(run, 'work', 'oep-inputs') || copy.work.root !== join(run, 'work') ||
              !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > helperLimitFields.timeoutSeconds.max * 1000) throw invalid();
          return os.invoke({ provider, operation: 'run', pin, arguments: args, input: copy.prompt, runId: basename(run), timeoutMs },
            stop, release);
        },
      };
    },
  };
}
