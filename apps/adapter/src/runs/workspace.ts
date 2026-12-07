import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import type { BigIntStats } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { atRepo } from '../../../launcher/src/paths.ts';
import type { FileIdentity } from '../../../../packages/contracts/src/run.ts';
import { folderWorkerError } from './project-folder-acl.ts';
import { projectNavigationFile } from './project-file-worker.ts';

export type OpenFile = { identity: FileIdentity; data: Buffer };

export class WorkspacePathError extends Error {
  constructor(message = 'Workspace file is missing, unsafe, or changed') { super(message); }
}

export class WorkspaceProbeError extends WorkspacePathError {
  readonly kind: 'python-missing' | 'timeout' | 'acl-denied';
  constructor(kind: WorkspaceProbeError['kind']) {
    super();
    this.kind = kind;
  }
}

/**
 * The file was a plain file when the read began and was not the same one when it ended: another program wrote or
 * replaced it meanwhile. Nothing is unsafe about the path, so a caller may read again.
 */
export class WorkspaceFileChanged extends WorkspacePathError {
  constructor() { super('Workspace file changed while it was read'); }
}

const unsafe = () => new WorkspacePathError();
const relativeName = /^[a-z\d][a-z\d._-]*(?:\/[a-z\d][a-z\d._-]*)*$/i;
const pythonPayloadName = /^[a-z\d_][a-z\d._-]*(?:\/[a-z\d_][a-z\d._-]*)*$/i;

export function scopedPath(root: string, name: string, kind: 'workspace' | 'python-payload' | 'project-preview' = 'workspace') {
  const allowed = kind === 'python-payload' ? pythonPayloadName : relativeName;
  const parts = name.split('/');
  const invalidName = kind === 'project-preview' ?
    !name.isWellFormed() || name.length > 1024 || parts.length > 32 ||
      parts.some(part => !part || part.length > 255 || /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069<>:"\\|?*]|[ .]$/.test(part) ||
        /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$) *(?:\.|$)/i.test(part)) :
    !allowed.test(name) || parts.some(part => part.endsWith('.'));
  if (invalidName || parts.some(part => /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) throw unsafe();
  const path = join(root, ...parts);
  const location = relative(root, path);
  if (!location || isAbsolute(location) || location === '..' || location.startsWith(`..${sep}`)) throw unsafe();
  return path;
}

const windowsProbeTimeout = 2_000;
const batchInputLimit = 1024 * 1024;

function windowsProbe(args: string[], timeout: number, input?: string) {
  return spawnSync(process.env.OEP_PYTHON || 'python', ['-I', '-B', atRepo('workers/files/windows_probe.py'), ...args], {
    windowsHide: true, timeout, encoding: 'utf8', input, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'ignore'],
    env: { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, PATH: process.env.PATH },
  });
}

function windowsAttributes(path: string, mode?: 'expand' | 'local') {
  if (process.platform !== 'win32') return path;
  // libuv recognises symlinks and junctions. Check the Windows attribute for other reparse tags too.
  const args = mode ? [path, mode] : [path];
  let result = windowsProbe(args, windowsProbeTimeout);
  // Windows can delay a cold Python launch. Retry the same check only after a timeout.
  if ((result.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT') result = windowsProbe(args, 5_000);
  const code = (result.error as NodeJS.ErrnoException | undefined)?.code;
  if (code === 'ENOENT' || result.status === 9009) throw new WorkspaceProbeError('python-missing');
  if (code === 'ETIMEDOUT') throw new WorkspaceProbeError('timeout');
  if (code === 'EACCES' || code === 'EPERM') throw new WorkspaceProbeError('acl-denied');
  if (result.status !== 0 || mode === 'expand' && !result.stdout) throw unsafe();
  return result.stdout && normalized(result.stdout) !== normalized(path) ? result.stdout : path;
}

const normalized = (path: string) => process.platform === 'win32' ? path.toLowerCase() : path;

function inspectPath(full: string, directory: boolean, expected = full) {
  const ancestors: string[] = [];
  for (let ancestor = dirname(full); ; ancestor = dirname(ancestor)) {
    ancestors.unshift(ancestor);
    if (dirname(ancestor) === ancestor) break;
  }
  for (const ancestor of ancestors) if (!lstatSync(ancestor).isDirectory()) throw unsafe();
  const file = lstatSync(full, { bigint: true });
  if (directory ? !file.isDirectory() : !file.isFile() || file.nlink !== 1n) throw unsafe();
  if (normalized(realpathSync.native(full)) !== normalized(expected)) throw unsafe();
  return file;
}

export function checkDirectory(path: string, mode?: 'local') {
  const full = resolve(path);
  windowsAttributes(full, mode);
  return inspectPath(full, true);
}

// The Windows ancestry results belong to this operation. Directory and file identity checks still run at use time.
export function batchWorkspaceChecks(paths: readonly string[], project?: { root: string; identity: string; grant: object }, cloud = false) {
  const checked = new Set(paths.map(path => resolve(path)));
  if (process.platform === 'win32' && (checked.size || project)) {
    const input = JSON.stringify(project ? { ...project, paths: [...checked] } : [...checked]);
    if (Buffer.byteLength(input) > batchInputLimit) throw unsafe();
    const args = [project ? '--helper-project' : cloud ? '--cloud' : '--batch'];
    let result = windowsProbe(args, windowsProbeTimeout, input);
    // Same cold-launch allowance as the single-path check: retry once, only after a timeout.
    if ((result.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT') result = windowsProbe(args, 5_000, input);
    if (result.error || result.status !== 0 || result.stdout.length !== checked.size || /[^01]/.test(result.stdout)) throw unsafe();
    let index = 0;
    for (const path of checked) if (result.stdout[index++] === '0') checked.delete(path);
  }
  const verify = (path: string) => { if (!checked.has(path)) throw unsafe(); };
  return {
    path(path: string) { verify(resolve(path)); },
    directory(path: string) {
      const full = resolve(path);
      verify(full);
      return inspectPath(full, true);
    },
    metadata(path: string) {
      const full = resolve(path);
      verify(full);
      // The batch already checked every ancestor. A new or changed file still goes through the pinned read.
      const info = lstatSync(full, { bigint: true });
      if (!info.isFile() || info.nlink !== 1n) throw unsafe();
      return metadata(info);
    },
    file(root: string, name: string, maximum: number, kind?: Parameters<typeof scopedPath>[2]) {
      const path = resolve(scopedPath(root, name, kind));
      verify(path);
      return readWorkspaceFile(path, maximum);
    },
  };
}

// Data roots can arrive in DOS 8.3 form. Expand the name independently of realpath's link resolution.
export function inspectWorkspaceDirectory(path: string) {
  const full = resolve(path);
  return inspectProbedDirectory(full, windowsAttributes(full, 'expand'));
}

export async function inspectWorkerDirectory(path: string, operation: 'attributes' | 'expand', cancellation: Int32Array) {
  const full = resolve(path);
  const result = await projectNavigationFile({ operation, path: full }, cancellation).catch((error: NodeJS.ErrnoException) => {
    const { kind } = folderWorkerError('verify', '', error.code);
    if (kind === 'python-missing' || kind === 'timeout' || kind === 'acl-denied') throw new WorkspaceProbeError(kind);
    throw error;
  });
  if (!('path' in result)) throw unsafe();
  return inspectProbedDirectory(full, result.path);
}

function inspectProbedDirectory(path: string, expanded: string) {
  const expected = normalized(expanded) === normalized(path) ? path : expanded;
  return { path: expected, info: inspectPath(path, true, expected) };
}

export const canonicalWorkspaceDirectory = (path: string) => inspectWorkspaceDirectory(path).path;

const metadata = (file: BigIntStats) => ({
  device: String(file.dev), inode: String(file.ino), created: String(file.birthtimeNs),
  modified: String(file.mtimeNs), changed: String(file.ctimeNs), bytes: Number(file.size),
});
const same = (a: ReturnType<typeof metadata>, b: ReturnType<typeof metadata>) =>
  a.device === b.device && a.inode === b.inode && a.created === b.created && a.modified === b.modified &&
  a.changed === b.changed && a.bytes === b.bytes;

type ExpectedIdentity = Omit<FileIdentity, 'changed'> & { changed?: string };

export function openWorkspaceFile(root: string, name: string, maximum: number, expected?: ExpectedIdentity,
  kind?: 'python-payload' | 'project-preview'): OpenFile {
  const path = resolve(scopedPath(root, name, kind));
  windowsAttributes(path);
  return readWorkspaceFile(path, maximum, expected);
}

function readWorkspaceFile(path: string, maximum: number, expected?: ExpectedIdentity): OpenFile {
  const before = metadata(inspectPath(path, false));
  if (before.bytes > maximum || expected && !same(before, { ...expected, changed: expected.changed ?? before.changed })) throw unsafe();
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const verify = () => {
      const opened = fstatSync(fd, { bigint: true });
      if (!opened.isFile() || opened.nlink !== 1n) throw unsafe();
      if (!same(before, metadata(opened)) || !same(before, metadata(inspectPath(path, false)))) throw new WorkspaceFileChanged();
    };
    verify();
    const data = Buffer.alloc(before.bytes);
    let offset = 0;
    while (offset < data.length) {
      const length = readSync(fd, data, offset, data.length - offset, offset);
      // The file became shorter than it was when the read began.
      if (!length) throw new WorkspaceFileChanged();
      offset += length;
    }
    verify();
    const sha256 = createHash('sha256').update(data).digest('hex');
    if (expected && sha256 !== expected.sha256) throw unsafe();
    return { data, identity: { ...before, sha256 } };
  } finally { closeSync(fd); }
}

export const sameFileMetadata = same;
