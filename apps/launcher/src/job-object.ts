import { spawn } from 'node:child_process';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { nodeChildEnvironment } from '../../adapter/src/node-child.ts';
import { releaseHelper } from '../../adapter/src/runs/windows-release-helper.ts';
import { atRepo } from './paths.ts';
import { ProbeDeadlineError, until, waitForExit } from '../../../scripts/phase0/probe-http.ts';
import { isWindowsSecurityBlock, securityBlockReason } from '../../../packages/contracts/src/windows-security-block.ts';
import { StartupFailure, atStartupStage } from './startup-failure.ts';

export type JobStop = { supervisorExit: number | null; childExit: number | null; members: number; orphans: number | null };

export function isPowerShellPolicyFailure(stderr: string) {
  // Windows PowerShell hard-wraps redirected errors, sometimes in the middle of a word.
  return /runningscriptsisdisabled|isnotdigitallysigned|about_Execution_Policies/i.test(stderr.replace(/\s/g, ''));
}

const startupIdleMs = 120_000;

export function startJob(control: string, workspace: string, env: NodeJS.ProcessEnv, redactStderr?: (text: string) => string,
  startupSignal?: AbortSignal) {
  const powershell = process.env.OEP_PWSH || join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const connectionTest = env.OEP_JOB_MCP_PROBE === '1';
  const assembly = releaseHelper('oep-job-helper.exe')?.path;
  const processHandle = spawn(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned', '-File', atRepo('scripts/windows/runtime-job.ps1')], {
    cwd: workspace, windowsHide: true, stdio: ['ignore', 'ignore', redactStderr ? 'pipe' : 'ignore'],
    env: { ...env, ...nodeChildEnvironment(), OEP_JOB_NODE: process.execPath, OEP_JOB_CONTROL: control, OEP_JOB_OWNER: String(process.pid),
      OEP_JOB_ASSEMBLY: assembly },
  });
  let exited = false;
  let spawnError: NodeJS.ErrnoException | undefined;
  const finished = new Promise<number | null>((resolve) => {
    processHandle.once('error', (error: NodeJS.ErrnoException) => { spawnError = error; exited = true; resolve(null); });
    processHandle.once('exit', (code) => { exited = true; resolve(code); });
  });
  const closed = new Promise<void>(resolve => processHandle.once('close', () => resolve()));
  const stderrLimit = 8192;
  let startupStderr: string | undefined = redactStderr ? '' : undefined;
  processHandle.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
    if (startupStderr !== undefined) startupStderr += chunk.slice(0, stderrLimit - startupStderr.length);
  });
  async function startupError(cause?: unknown) {
    if (spawnError && isWindowsSecurityBlock(spawnError.message, spawnError.errno)) {
      return new StartupFailure({ stage: 'job-start-failed', reason: securityBlockReason }, cause);
    }
    if (!exited || spawnError) return atStartupStage(cause, 'job-start-failed');
    const exitCode = await finished;
    if (exitCode === 23) return new Error('Existing OEP launcher');
    await closed;
    const output = startupStderr?.replaceAll('\0', '') ?? '';
    const executionPolicyBlocked = isPowerShellPolicyFailure(output);
    const securityBlocked = !executionPolicyBlocked && isWindowsSecurityBlock(output);
    const firstLine = output.split(/\r?\n/, 1)[0].trim();
    const stderr = firstLine && redactStderr && (firstLine.length >= stderrLimit ? '[redacted]' :
      redactStderr(firstLine).replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').slice(0, 300));
    startupStderr = undefined;
    return new StartupFailure({ stage: 'job-exited-before-readiness', exitCode, ...(stderr && { stderr }),
      ...(securityBlocked && { reason: securityBlockReason }), ...(executionPolicyBlocked && { executionPolicyBlocked: true }) }, cause);
  }
  const record = <T>(name: string) => {
    const path = join(control, `${name}.json`);
    return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as T : undefined;
  };
  const milestones = ['supervisor.json', 'worker.json', 'child.json', 'job.json', 'startup-output']
    .map(name => join(control, name));
  const progress = () => milestones.map(path => statSync(path, { throwIfNoEntry: false })?.mtimeMs).join('/');
  async function waitForStartup<T>(check: (signal: AbortSignal) => Promise<T | undefined>, idleMs = startupIdleMs): Promise<T> {
    let observed = progress();
    let lastProgress = performance.now();
    for (;;) {
      startupSignal?.throwIfAborted();
      if (exited) throw await startupError();
      const current = progress();
      if (current !== observed) {
        observed = current;
        lastProgress = performance.now();
      }
      const remaining = Math.ceil(idleMs - (performance.now() - lastProgress));
      if (remaining <= 0) throw new ProbeDeadlineError();
      const deadline = AbortSignal.timeout(Math.min(12_000, remaining));
      const signal = startupSignal ? AbortSignal.any([startupSignal, deadline]) : deadline;
      const result = await check(signal);
      startupSignal?.throwIfAborted();
      if (result !== undefined) return result;
      await delay(Math.min(100, remaining), undefined, { signal: startupSignal });
    }
  }
  const jobRecord = async () => {
    if (exited) throw await startupError();
    return record<{ pid: number; members: number }>('job');
  };
  return {
    alive: () => !exited,
    finished,
    startupError,
    finishStartup: () => {
      startupStderr = undefined;
      try { writeFileSync(join(control, 'startup-ready'), ''); }
      catch { /* Startup progress never blocks a running job. */ }
    },
    waitForStartup,
    ready: () => env.OEP_JOB_MCP_PROBE && !connectionTest ? until(() => {
      startupSignal?.throwIfAborted();
      return jobRecord();
    }, 15_000) : waitForStartup(jobRecord),
    async stop(): Promise<JobStop> {
      if (!exited) {
        writeFileSync(join(control, 'stop'), '');
        await waitForExit(finished, connectionTest ? 30_000 : 8_000);
      }
      if (!exited) processHandle.kill();
      const supervisorExit = await finished;
      const childExit = record<{ code: number | null }>('exit')?.code ?? null;
      const stopped = record<{ members: number; orphans: number }>('stopped');
      return { supervisorExit, childExit, members: stopped?.members ?? 0, orphans: stopped?.orphans ?? null };
    },
  };
}
