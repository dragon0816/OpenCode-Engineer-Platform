import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nodeChildEnvironment } from '../../adapter/src/node-child.ts';
import { atRepo } from './paths.ts';
import { until, waitForExit } from '../../../scripts/phase0/probe-http.ts';
import { StartupFailure, atStartupStage } from './startup-failure.ts';

export type JobStop = { supervisorExit: number | null; childExit: number | null; members: number; orphans: number | null };

export function isPowerShellPolicyFailure(stderr: string) {
  // Windows PowerShell hard-wraps redirected errors, sometimes in the middle of a word.
  return /runningscriptsisdisabled|PSSecurityException|about_Execution_Policies/i.test(stderr.replace(/\s/g, ''));
}

export function startJob(control: string, workspace: string, env: NodeJS.ProcessEnv, redactStderr?: (text: string) => string) {
  const powershell = process.env.OEP_PWSH || join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const processHandle = spawn(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', atRepo('scripts/windows/runtime-job.ps1')], {
    cwd: workspace, windowsHide: true, stdio: ['ignore', 'ignore', redactStderr ? 'pipe' : 'ignore'],
    env: { ...env, ...nodeChildEnvironment(), OEP_JOB_NODE: process.execPath, OEP_JOB_CONTROL: control, OEP_JOB_OWNER: String(process.pid) },
  });
  let exited = false;
  let spawnFailed = false;
  const finished = new Promise<number | null>((resolve) => {
    processHandle.once('error', () => { spawnFailed = true; exited = true; resolve(null); });
    processHandle.once('exit', (code) => { exited = true; resolve(code); });
  });
  const closed = new Promise<void>(resolve => processHandle.once('close', () => resolve()));
  const stderrLimit = 8192;
  let startupStderr: string | undefined = redactStderr ? '' : undefined;
  processHandle.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
    if (startupStderr !== undefined) startupStderr += chunk.slice(0, stderrLimit - startupStderr.length);
  });
  async function startupError(cause?: unknown) {
    if (!exited || spawnFailed) return atStartupStage(cause, 'job-start-failed');
    const exitCode = await finished;
    if (exitCode === 23) return new Error('Existing OEP launcher');
    await closed;
    const output = startupStderr?.replaceAll('\0', '') ?? '';
    const executionPolicyBlocked = isPowerShellPolicyFailure(output);
    const firstLine = output.split(/\r?\n/, 1)[0].trim();
    const stderr = firstLine && redactStderr && (firstLine.length >= stderrLimit ? '[redacted]' :
      redactStderr(firstLine).replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').slice(0, 300));
    startupStderr = undefined;
    return new StartupFailure({ stage: 'job-exited-before-readiness', exitCode, ...(stderr && { stderr }),
      ...(executionPolicyBlocked && { executionPolicyBlocked: true }) }, cause);
  }
  const record = <T>(name: string) => {
    const path = join(control, `${name}.json`);
    return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as T : undefined;
  };
  return {
    alive: () => !exited,
    finished,
    startupError,
    finishStartup: () => { startupStderr = undefined; },
    ready: () => until(async () => {
      if (exited) throw await startupError();
      return record<{ pid: number; members: number }>('job');
    }, 15_000),
    async stop(): Promise<JobStop> {
      if (!exited) {
        writeFileSync(join(control, 'stop'), '');
        await waitForExit(finished, 8_000);
      }
      if (!exited) processHandle.kill();
      const supervisorExit = await finished;
      const childExit = record<{ code: number | null }>('exit')?.code ?? null;
      const stopped = record<{ members: number; orphans: number }>('stopped');
      return { supervisorExit, childExit, members: stopped?.members ?? 0, orphans: stopped?.orphans ?? null };
    },
  };
}
