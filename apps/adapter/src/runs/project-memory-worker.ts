import { execFile } from 'node:child_process';
import { projectMemoryLimits } from './project-memory-format.ts';
import { fileWorkerPool, withWorkerCancellation } from './project-file-worker.ts';

export type MemoryFileResult = { data?: string | null; names?: string[]; found?: boolean; issue?: 'size' | 'conflict' | 'unavailable';
  size?: number; version?: string; partial?: boolean; editable?: boolean };

const reads = new Set(['read', 'list', 'contains', 'task']);

export function projectMemoryFile(root: string, identity: string, path: string, request: object, cancellation: Int32Array) {
  const read = reads.has((request as { operation?: string }).operation ?? '');
  return withWorkerCancellation(cancellation, signal => fileWorkerPool.request<MemoryFileResult>('memory', [root, identity, path, request], signal, read));
}

export function projectMemoryGit(git: string, root: string, args: string[], input: string | undefined, cancellation: Int32Array) {
  return withWorkerCancellation(cancellation, signal => new Promise<string | null>((resolve, reject) => {
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^git_/i.test(name)));
    const deadline = AbortSignal.timeout(projectMemoryLimits.gitTimeout);
    const child = execFile(git, ['-C', root, '--no-pager', '--no-optional-locks', '-c', 'core.fsmonitor=false', ...args], {
      env: { ...env, GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: '' }, windowsHide: true, encoding: 'utf8',
      signal: AbortSignal.any([signal, deadline]), maxBuffer: projectMemoryLimits.gitBytes,
    }, (error, stdout) => {
      if (error?.code === 'ABORT_ERR' && deadline.aborted && !signal.aborted) resolve(null);
      else if (error) reject(error);
      else resolve(stdout);
    });
    child.stdin?.on('error', () => {});
    child.stdin?.end(input);
  }));
}
