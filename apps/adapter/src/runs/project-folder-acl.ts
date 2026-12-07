import { execFile, spawnSync } from 'node:child_process';
import { atRepo } from '../../../launcher/src/paths.ts';
import { HttpError } from '../http/errors.ts';

export type Grant = { profile: string; runtime_sid: string; helper_sid: string | null; helper_access: 'read' | 'deny' | null };
export type AclChange = { path: string; key: string; identity: string; old?: Grant; next: Grant };
export const folderStages = ['validate', 'plan', 'grant', 'restore', 'release', 'verify', 'configure', 'write', 'explore'] as const;
export const folderKinds = ['timeout', 'execution-policy', 'not-ntfs', 'overlap', 'busy', 'acl-denied', 'python-missing',
  'changed', 'acl-conflict', 'worker-failed'] as const;
type Stage = typeof folderStages[number];
type Kind = typeof folderKinds[number];
export type FolderIssue = { folderStage: Stage; folderIssue: Kind };
type Report = (issue: FolderIssue) => void;

const codes = {
  timeout: 'project-folder-timeout',
  'execution-policy': 'project-folder-execution-policy',
  'not-ntfs': 'project-folder-not-ntfs',
  overlap: 'project-folder-overlap',
  busy: 'project-folder-busy',
  'acl-denied': 'project-folder-acl-denied',
  'python-missing': 'project-folder-python-missing',
  changed: 'project-folder-conflict',
  'acl-conflict': 'project-folder-acl-conflict',
  'worker-failed': 'project-folder-worker-failed',
} as const;

export class FolderPermissionError extends HttpError {
  readonly stage: Stage;
  readonly kind: Kind;
  readonly mayHaveChanged: boolean;

  constructor(stage: Stage, kind: Kind, mayHaveChanged = false) {
    super(kind === 'not-ntfs' ? 400 : kind === 'acl-denied' ? 403 : 409, codes[kind]);
    this.stage = stage;
    this.kind = kind;
    this.mayHaveChanged = mayHaveChanged;
  }
}

export function folderFailure(error: FolderPermissionError, report?: Report) {
  const issue = { folderStage: error.stage, folderIssue: error.kind };
  console.error('OEP project folder failed: ' + issue.folderStage + '/' + issue.folderIssue);
  report?.(issue);
  return error;
}

export function projectWorkerEnv() {
  return Object.fromEntries(['SystemRoot', 'WINDIR', 'PATH', 'TEMP', 'TMP', 'USERPROFILE', 'LOCALAPPDATA', 'ProgramData', 'APPDATA']
    .flatMap((key) => process.env[key] ? [[key, process.env[key]]] : []));
}

export function folderWorkerError(stage: Stage, stderr: string, code?: string | number | null) {
  const result = /^oep-acl:([a-z-]+):([01])$/.exec(stderr.trim());
  const kind = folderKinds.find(value => value === result?.[1]);
  if (kind) return new FolderPermissionError(stage, kind, result?.[2] === '1');
  if (code === 'ENOENT' || code === 9009) return new FolderPermissionError(stage, 'python-missing');
  if (code === 'ETIMEDOUT' || code === 'ETIME') return new FolderPermissionError(stage, 'timeout', true);
  if (code === 'EACCES' || code === 'EPERM') return new FolderPermissionError(stage, 'acl-denied');
  return new FolderPermissionError(stage, 'worker-failed', true);
}

const workerArgs = (args: string[]) => ['-I', '-B', atRepo('workers/files/windows_project.py'), ...args];
const python = () => process.env.OEP_PYTHON || 'python';

export function projectWorker(operation: 'validate' | 'plan' | 'verify' | 'write' | 'explore', args: string[], input?: string, report?: Report) {
  const result = spawnSync(python(), workerArgs([operation, ...args]), {
    env: projectWorkerEnv(), windowsHide: true, encoding: 'utf8', timeout: 10_000, maxBuffer: 4 * 1024 * 1024, input,
  });
  if (result.status !== 0) throw folderFailure(folderWorkerError(operation, result.stderr ?? '', (result.error as NodeJS.ErrnoException | undefined)?.code ?? result.status), report);
  return result.stdout.trim();
}

// SetAccessControl propagates inheritable rules through the tree for grants, restoring earlier rules and releases.
const aclSeconds = 30 * 60;

export function changeProjectAcl(stage: 'grant' | 'restore' | 'release', path: string, identity: string,
  payload: { old?: Grant; next?: Grant; restore?: boolean; expectedProfile?: string }, signal: AbortSignal, report: Report) {
  return new Promise<'changed' | 'different'>((resolve, reject) => {
    const child = execFile(python(), workerArgs(['change', path, identity]), {
      env: { ...projectWorkerEnv(), OEP_ACL_TIMEOUT_SECONDS: String(aclSeconds) },
      windowsHide: true, timeout: (aclSeconds + 60) * 1000, maxBuffer: 16 * 1024, signal,
    }, (error, stdout, stderr) => {
      if (!error && stdout.trim() === '{}') resolve('changed');
      else if (!error && stage === 'release' && stdout.trim() === '{"different": true}') resolve('different');
      else if (!error) reject(folderFailure(new FolderPermissionError(stage, 'worker-failed', true), report));
      else if (signal.aborted) reject(signal.reason);
      else reject(folderFailure(folderWorkerError(stage, stderr, error.killed ? 'ETIMEDOUT' : error.code), report));
    });
    child.stdin?.on('error', () => { /* The process result carries the failure, including policy and spawn errors. */ });
    child.stdin?.end(JSON.stringify(payload));
  });
}
