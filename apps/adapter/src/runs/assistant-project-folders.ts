import { ProjectLocks, type WriterSeat } from './turn-routing.ts';
import { ProjectWriterJobs } from './project-writer-jobs.ts';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync } from 'node:fs';
import { buffer } from 'node:stream/consumers';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, parse, posix, resolve, sep } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { atRepo } from '../../../launcher/src/paths.ts';
import { HttpError } from '../http/errors.ts';
import { DelegationError, type Classification } from './delegation-ledger.ts';
import { previewFile, withProjectPreview, type ProjectPreview } from './project-preview.ts';
import { checkDirectory, inspectWorkerDirectory, inspectWorkspaceDirectory, openWorkspaceFile, scopedPath,
  WorkspaceFileChanged, WorkspaceProbeError } from './workspace.ts';
import { localHostId, localProjectHost, projectHost } from './project-host.ts';
import { isHttpsRepo, projectCredential, projectRepoUrl, type CloneRequest, type ProjectGit, type RepositoryRecord } from './project-repository.ts';
import { workspaceTask } from './workspace-task.ts';
import { projectNavigationFile } from './project-file-worker.ts';
import { terminalGitSnapshot } from './terminal-git.ts';
import { diffSide, explorerNoise, projectDiffBytes, projectGitBase, projectGitStatus, ProjectGitCache, projectNoise,
  type DiffSide, type GitMark } from './project-file-git.ts';
import { ProjectFileWatch, type ProjectFileListener } from './project-file-watch.ts';
import { blockedExternalName, blockedExternalText } from './external-sources.ts';
import { changeProjectAcl, folderFailure, folderWorkerError, FolderPermissionError, projectWorker, projectWorkerEnv,
  type AclChange, type FolderIssue, type Grant } from './project-folder-acl.ts';
import { defaultDocumentRoot, docsHistoryRoot, reservedDocumentPath, validDocumentRoot } from './project-document-paths.ts';

type ProjectMode = 'review' | 'direct';
type Binding = { path: string; path_key: string; identity: string; mode: ProjectMode; classification: Classification;
  access: 'read' | 'write'; revision: number; test_command: string | null; default_branch: string | null };
type BindingWithDocuments = Binding & { documentRoots?: string[] };
// The test command column is kept for stored values but is no longer read or accepted (DECISIONS 2026-11-27 Project dialog cleanup).
export type ProjectSelection = Pick<Binding, 'path' | 'mode' | 'classification'> &
  { confirm: true; confirmDirect?: true; defaultBranch?: string | null; hostId?: string; clone?: CloneRequest };
type Location = { host_id: string; repo_url: string | null; repo_origin: 'clone' | 'existing' | null; credential_ref: string | null };
type FolderTarget = { path: string; key: string; identity: string };
type StoredGrant = Grant & { path_key: string; path: string | null; identity: string | null };
type LocatedGrant = StoredGrant & { path: string; identity: string };
const hasGrantTarget = (grant: StoredGrant): grant is LocatedGrant => grant.path !== null && grant.identity !== null;
type Reservation = { agents: string[]; targets: { key: string; identity: string }[] };
type ProjectCommit = (seal: () => void) => void | Promise<void>;
type PendingGrant = FolderTarget & { old_grant: string | null; new_grant: string };
type State = 'pending' | 'applying' | 'applied' | 'reverting' | 'reverted' | 'interrupted';
type Source = 'workflow' | 'helper' | 'terminal';
type Origin = 'local' | 'remote';
export type ChangeFile = { path: string; before: string | null; after: Uint8Array | null };
type Image = { sha256: string; content: string };
/**
 * `folders`: for a file that did not exist, how many of its parent folders did not exist either when the change was
 * proposed (the deepest ones). Apply creates exactly these and refuses when one of them has appeared since; undo removes
 * them again while they are empty. Absent means every parent folder existed.
 */
type ProjectFile = { path: string; before: Image | null; after: Image | null; folders?: number };
type Regeneration = { workflowId: string; parameters: Record<string, unknown> } |
  { sessionId: string; projectFiles: string[]; task: string; runId?: string };
type Proposal = { id: string; agent_id: string; binding_revision: number; binding_identity: string;
  source: Source; origin: Origin; state: State; files: string; created_at: number; regeneration: string | null };
export type HelperDraft = { id: string; sha256: string };
type PendingHelperDraft = { draft: HelperDraft; files: ProjectFile[] };

const systemFolderFailures = new Set<FolderIssue['folderIssue']>([
  'timeout', 'execution-policy', 'python-missing', 'acl-denied', 'acl-conflict', 'worker-failed',
]);
const folderFailureLimit = 64;
const fileLimit = 512 * 1024;
const changeLimit = 2 * 1024 * 1024;
const noise = projectNoise;
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const invalid = () => new HttpError(400, 'project-folder-invalid');
const conflict = () => new HttpError(409, 'project-folder-conflict');
const missing = () => new HttpError(404, 'project-change-not-found');
const pathKey = (path: string) => path.normalize('NFC').toLowerCase();
const contains = (parent: string, child: string) => child === parent || child.startsWith(parent + sep);
const overlaps = (a: string, b: string) => contains(a, b) || contains(b, a);

export function parseProjectFolder(value: unknown, pathForMissing?: (clone?: CloneRequest) => string): ProjectSelection | null {
  if (value === null) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const { path, mode = 'review', classification = 'unclassified', confirm, confirmDirect,
    defaultBranch, hostId = localHostId, repository, ...unknown } = value as Record<string, unknown>;
  const automatic = path === undefined || path === '' ? pathForMissing : undefined;
  if (Object.keys(unknown).length || !automatic && (typeof path !== 'string' || path.length > 1024 ||
      !path.isWellFormed() || /[\x00-\x1f]/.test(path) || !isAbsolute(path)) ||
      mode !== 'review' && mode !== 'direct' ||
      classification !== 'unclassified' && classification !== 'public' && classification !== 'confidential') throw invalid();
  if (typeof hostId !== 'string' || !projectHost(hostId)) throw new HttpError(400, 'project-host-unavailable');
  const clone = cloneRequest(repository);
  if (confirm !== undefined && typeof confirm !== 'boolean' || confirmDirect !== undefined && typeof confirmDirect !== 'boolean') throw invalid();
  const branch = projectSetting(defaultBranch, 240);
  if (branch && (branch === '@' || branch.startsWith('-') || branch.includes('..') || branch.includes('@{') ||
      /[\s~^:?*\[\\]/.test(branch) || branch.endsWith('.') ||
      branch.split('/').some(part => !part || part.startsWith('.') || part.endsWith('.lock')))) throw invalid();
  return { path: automatic ? automatic(clone) : path as string, mode, classification, confirm: true, defaultBranch: branch, hostId,
    ...(clone && { clone }), ...(mode === 'direct' && { confirmDirect: true }) };
}

/** `repository` is omitted to use the folder as it is, or `{ mode: 'clone', url, username?, token? }` to clone into it. */
function cloneRequest(value: unknown): CloneRequest | undefined {
  if (value === undefined || value === null) return;
  if (typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const { mode, url, username, token, ...unknown } = value as Record<string, unknown>;
  if (Object.keys(unknown).length || mode !== 'clone') throw invalid();
  const location = projectRepoUrl(url);
  if (!location) throw new HttpError(400, 'project-git-url-invalid');
  const credential = projectCredential(username, token);
  if (credential && !isHttpsRepo(location)) throw new HttpError(400, 'project-git-credential-invalid');
  return { url: location, ...(credential && { credential }) };
}

function projectSetting(value: unknown, limit: number) {
  if (value === undefined || value === null) return value;
  if (typeof value !== 'string' || value.length > limit || !value.isWellFormed() || /[\x00-\x1f\x7f]/.test(value)) throw invalid();
  return value.trim() || null;
}

function gitRoot(path: string) {
  const result = spawnSync('git', ['--no-optional-locks', '-C', path, 'rev-parse', '--show-toplevel'], {
    env: { ...projectWorkerEnv(), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: 'NUL' },
    encoding: 'utf8', windowsHide: true, timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'],
  });
  return result.status === 0 && pathKey(resolve(result.stdout.trim())) === pathKey(path);
}

function checkProjectLocation(path: string, dataRoot: string) {
  const key = pathKey(path);
  const drive = parse(path).root;
  const localApp = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
  const packaged = existsSync(atRepo('config/release.manifest.json'));
  const install = packaged && /^\d+\.\d+\.\d+$/.test(basename(atRepo())) ? dirname(atRepo()) : atRepo();
  // Source checkouts keep synthetic fixtures in this ignored directory. An installation stays protected in full.
  const checkoutScratch = !packaged && contains(pathKey(atRepo('.phase0/tmp')), key) && existsSync(atRepo('.git'));
  const forbidden = [dataRoot, checkoutScratch ? undefined : install, process.env.SystemRoot, process.env.WINDIR, process.env.ProgramFiles,
    process.env['ProgramFiles(x86)'], process.env.ProgramData, process.env.APPDATA, join(localApp, 'OEP'),
    join(localApp, 'Programs', 'OEP'), join(localApp, 'Packages'), join(drive, '$Recycle.Bin'),
    join(drive, 'System Volume Information')].filter((item): item is string => Boolean(item));
  if (path === drive ||
      contains(key, pathKey(homedir())) || forbidden.some((item) => overlaps(key, pathKey(resolve(item))))) throw invalid();
}

function inspectProjectDirectory(input: string, dataRoot: string, report?: (issue: FolderIssue) => void,
  stage: 'validate' | 'configure' | 'verify' | 'restore' = 'validate') {
  if (process.platform !== 'win32' || !/^[a-z]:\\/i.test(input)) throw invalid();
  checkProjectLocation(resolve(input), dataRoot);
  let directory: ReturnType<typeof inspectWorkspaceDirectory>;
  try { directory = inspectWorkspaceDirectory(input); }
  catch (error) {
    if (report && error instanceof WorkspaceProbeError) throw folderFailure(new FolderPermissionError(stage, error.kind), report);
    throw invalid();
  }
  const { path, info: { dev, ino, birthtimeNs } } = directory;
  checkProjectLocation(path, dataRoot);
  return { path, key: pathKey(path), identity: [dev, ino, birthtimeNs].join(':') };
}

function validateProjectDirectory(input: string, dataRoot: string, report?: (issue: FolderIssue, key?: string) => void) {
  const directory = inspectProjectDirectory(input, dataRoot, report);
  try { projectWorker('validate', [directory.path, directory.identity], undefined, report && (issue => report(issue, directory.key))); }
  catch (error) { if (report) throw error; throw invalid(); }
  return directory;
}

export const projectDirectory = (input: string, dataRoot: string) => validateProjectDirectory(input, dataRoot).path;

export function projectRootDirectory(input: string, dataRoot: string, useDefault: boolean, create = false) {
  const invalidRoot = () => new HttpError(400, 'projects-root-invalid');
  if (typeof input !== 'string' || input.length > 900 || !input.isWellFormed() || /[\x00-\x1f]/.test(input) ||
      !/^[a-z]:\\/i.test(input)) throw invalidRoot();
  const path = resolve(input);
  try {
    checkProjectLocation(path, dataRoot);
    if (!useDefault || existsSync(path)) return { path: projectDirectory(path, dataRoot), exists: true };
    // A fresh profile may have neither Documents nor the default projects root yet.
    const parent = dirname(path);
    const anchor = existsSync(parent) ? parent : dirname(parent);
    const { info, path: canonical } = inspectWorkspaceDirectory(anchor);
    projectWorker('validate', [canonical, [info.dev, info.ino, info.birthtimeNs].join(':')]);
    if (pathKey(canonical) !== pathKey(anchor)) throw invalidRoot();
    if (!create) return { path, exists: false };
    mkdirSync(path, { recursive: true });
    return { path: projectDirectory(path, dataRoot), exists: true };
  } catch { throw invalidRoot(); }
}

function projectPath(root: string, name: string) {
  if (name.length > 240 || name.split('/').length > 16 ||
      name.split('/').some((part) => /^(?:\.git(?:$|\.)|staging-)/i.test(part))) throw invalid();
  try { return scopedPath(root, name); }
  catch { throw invalid(); }
}

function image(bytes: Uint8Array): Image {
  return { sha256: digest(bytes), content: Buffer.from(bytes).toString('base64') };
}

/**
 * Reads a project file as it is now. A file that does not exist reads as null, together with how many of its parent
 * folders are missing as well: a helper may create a file in folders it creates (1.0.54 acceptance, a new
 * `plugins/<name>/` folder). The nearest existing folder gets the same checks as the direct parent of a new file
 * (a real directory inside the project, no link or reparse point); anything else is a conflict.
 */
function inspectImage(root: string, name: string): { image: Image | null; folders: number } {
  const path = projectPath(root, name);
  const missing = (item: string) => {
    try { lstatSync(item); return false; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
      throw error;
    }
  };
  try {
    if (!missing(path)) return { image: image(openWorkspaceFile(root, name, fileLimit).data), folders: 0 };
    let parent = dirname(path);
    let folders = 0;
    while (pathKey(parent) !== pathKey(root) && contains(pathKey(root), pathKey(parent)) && missing(parent)) {
      folders++;
      parent = dirname(parent);
    }
    checkDirectory(parent);
    return { image: null, folders };
  } catch { throw conflict(); }
}

const readImage = (root: string, name: string) => inspectImage(root, name).image;

function checkedProject(binding: Binding, dataRoot: string, grant: Grant, check: () => void, report?: (issue: FolderIssue) => void) {
  check();
  const { path, identity } = inspectProjectDirectory(binding.path, dataRoot, report, 'verify');
  if (path !== binding.path || identity !== binding.identity) throw conflict();
  check();
  // The ACL worker also verifies fixed NTFS and pins the directory by inode.
  try { projectWorker('verify', [path, identity], JSON.stringify({ old: grant }), report); }
  catch (error) { if (report) throw error; throw conflict(); }
  check();
  return path;
}

export function readProjectInputs(binding: Binding, dataRoot: string, grant: Grant, names: readonly string[], check: () => void) {
  return readSelectedProjectFiles(checkedProject(binding, dataRoot, grant, check), names, check);
}

/** How often a project file is read when another program changes it during the read, and the pause in between. */
const readAttempts = 4;
const readPauseMs = 150;
const pause = (ms: number) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

/**
 * Reads files of the project folder for the assistant. The folder is the owner's working folder: a terminal, an editor
 * or a build may write a file at the moment it is read. The pinned read refuses a file that changes under it, which
 * keeps what the assistant receives consistent. That refusal, and a file that does not exist, used to reach the
 * assistant as "project-folder-invalid" ("select a supported project folder"), once in the field report on 1.0.43
 * during repeated writes next to two terminals. Now:
 * - a file that changed during the read, or that another program holds, is read again after a short pause;
 * - if it still changes after the last attempt, the answer is "project-file-busy";
 * - a file that is not there is "file-not-found";
 * - a file Windows does not let OEP read is "project-file-denied". Windows also answers "access denied" for a file that
 *   is being deleted or replaced at that moment, so a denial is tried again only when the file is not what it was just
 *   before the attempt. A file that is the same and still denied is denied, not busy.
 * Everything else is reported as before.
 */
export function readSelectedProjectFiles(root: string, names: readonly string[], check: () => void,
  open: (root: string, name: string, maximum: number) => { data: Buffer } = openWorkspaceFile, wait: (ms: number) => void = pause) {
  return names.map(name => {
    check();
    const path = projectPath(root, name);
    // What the file is right now: empty when it is not there, undefined when Windows cannot be asked.
    const state = () => {
      try {
        const entry = lstatSync(path, { bigint: true, throwIfNoEntry: false });
        return entry ? [entry.ino, entry.size, entry.mtimeNs].join(':') : '';
      } catch { return undefined; }
    };
    for (let attempt = 1; ; attempt++) {
      const before = state();
      try { return [name, open(root, name, fileLimit).data] as const; }
      catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        const after = state();
        const present = after !== '';
        const denied = code === 'EPERM' || code === 'EACCES';
        const changing = error instanceof WorkspaceFileChanged || code === 'EBUSY' || denied && after !== before;
        // A program that replaces a file removes it for a moment, so one more look is taken before "not found".
        if ((changing || !present) && attempt < (present ? readAttempts : 2)) {
          check();
          wait(readPauseMs);
          continue;
        }
        if (!present) throw new HttpError(404, 'file-not-found');
        if (changing) throw new HttpError(409, 'project-file-busy');
        if (denied) throw new HttpError(403, 'project-file-denied');
        throw error;
      }
    }
  });
}

/**
 * What the assistant is told when a project file could not be read, and what OEP writes to its log: the code and the
 * kind of error, never a path or a message. Every failure used to be "project-folder-invalid".
 */
export function projectReadFailure(error: unknown, log: (line: string) => void = line => console.error(line)) {
  const code = error instanceof HttpError ? error.detail.code : 'project-folder-invalid';
  const kind = error instanceof HttpError ? 'HttpError' : error instanceof Error ? error.name : typeof error;
  log('OEP project file read failed: ' + code + ' (' + kind.replace(/[^\w:.-]/g, '').slice(0, 80) + ')');
  return { isError: true as const, error: code };
}

/**
 * The most file names written to a helper's project index. A helper reads the real project folder itself (DECISIONS
 * 2026-12-07 "Let external helpers read the bound project folder in place"), so the index only saves it a listing; past
 * this many names the index says it is incomplete, and the helper and the owner are told so.
 */
export const helperIndexLimit = 100_000;
export type ProjectIndex = {
  files: string[];
  /** The folder's top level: each entry and, for a folder, how many files it holds (counted past the index limit). */
  top: { name: string; directory: boolean; files: number }[];
  /** Entries left out on purpose: build and tool folders, secret-bearing names, OEP's own folders. */
  hidden: number;
  /** False when names were not listed: the limit was reached, a folder could not be read or was nested too deep. */
  complete: boolean;
};

const byName = (a: { name: string }, b: { name: string }) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0;

/**
 * Lists the names in a bound project folder for an external helper: every file, with no count or byte limit on what is
 * listed below `limit` names. Build and tool folders (node_modules, .git, caches), OEP's output and memory folders,
 * secret-bearing names and links are left out and counted. Nothing is read or copied.
 */
export function projectFileIndex(root: string, check: () => void, documentRoots?: readonly string[], limit = helperIndexLimit): ProjectIndex {
  const files: string[] = [];
  const top = new Map<string, { name: string; directory: boolean; files: number }>();
  let hidden = 0;
  let complete = true;
  const visit = (prefix: string, depth: number, head?: { files: number }) => {
    let entries;
    try { entries = readdirSync(prefix ? join(root, ...prefix.split('/')) : root, { withFileTypes: true }).sort(byName); }
    catch { complete = false; return; }
    for (const entry of entries) {
      check();
      const name = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (noise.has(entry.name.toLowerCase()) || /^output$/i.test(name) || blockedExternalName.test(name) ||
          reservedDocumentPath(name, documentRoots) || entry.isSymbolicLink() || !entry.isDirectory() && !entry.isFile()) {
        hidden++;
        continue;
      }
      if (entry.isDirectory()) {
        const counter = head ?? { name: entry.name, directory: true, files: 0 };
        if (!head) top.set(entry.name, counter as { name: string; directory: boolean; files: number });
        if (depth < 64) visit(name, depth + 1, counter);
        else complete = false;
        continue;
      }
      if (head) head.files++;
      else top.set(entry.name, { name: entry.name, directory: false, files: 1 });
      if (files.length < limit) files.push(name);
      else complete = false;
    }
  };
  visit('', 0);
  return { files, top: [...top.values()], hidden, complete };
}

/**
 * Prepares an external helper turn on a bound project folder. The helper reads the folder itself, so no project file is
 * read here; this checks that the folder is still the bound one and returns the owner's pending helper edits of this
 * conversation, which the helper continues from its edit folder. Conflicting or oversized drafts stay for separate
 * review, as before.
 */
export function readHelperDrafts(binding: BindingWithDocuments, dataRoot: string, grant: Grant, pending: PendingHelperDraft[], check: () => void) {
  checkedProject(binding, dataRoot, grant, check);
  const root = binding.path;
  const pendingStarted = performance.now();
  type OverlayFile = { path: string; data: Buffer | null };
  const overlay = new Map<string, OverlayFile>();
  const drafts: HelperDraft[] = [];
  let bytes = 0;
  for (const { draft, files } of pending) {
    check();
    if (files.some(({ path }) => reservedDocumentPath(path, binding.documentRoots))) continue;
    const additions = new Map<string, OverlayFile>();
    let size = 0;
    try {
      for (const { path, before, after } of files) {
        const key = pathKey(path);
        if (overlay.has(key)) continue;
        if ((readImage(root, path)?.sha256 ?? null) !== (before?.sha256 ?? null)) break;
        const data = after && Buffer.from(after.content, 'base64');
        if (path.split('/').some(part => blockedExternalName.test(part)) || data && blockedExternalText.test(data.toString('utf8'))) break;
        additions.set(key, { path, data });
        size += (before?.content.length ?? 0) + (data?.length ?? 0) * 4 / 3;
      }
    } catch { continue; }
    // Keep conflicting historical proposals available for separate review. Newer compatible drafts win per path.
    if (files.some(({ path }) => !overlay.has(pathKey(path)) && !additions.has(pathKey(path)))) continue;
    if (overlay.size + additions.size > 48 || bytes + size > changeLimit) continue;
    for (const [key, entry] of additions) overlay.set(key, entry);
    bytes += size;
    drafts.push(draft);
  }
  return { drafts, pendingMs: performance.now() - pendingStarted,
    overlay: [...overlay.values()].flatMap(({ path, data }) => data ? [[path, data] as const] : []),
    deleted: [...overlay.values()].flatMap(({ path, data }) => data ? [] : [path]) };
}

// The helper lists project files it removes here, one relative path per line; pending deletions start in it.
export const helperDeletionsFile = 'oep-deletions.txt';

export function readProjectGit(binding: Binding, dataRoot: string, grant: Grant, workingTree: boolean, check: () => void) {
  return terminalGitSnapshot(checkedProject(binding, dataRoot, grant, check), workingTree, check);
}

type ExplorerList = { path: string; hideNoise: boolean };
type ExplorerEntry = { name: string; path: string; kind: 'directory' | 'file'; marker?: 'new' | 'modified'; pending?: boolean;
  gitMark?: GitMark | 'folder'; removed?: true; version?: string };

async function navigationRoot(binding: Binding, dataRoot: string, relative: string, cancellation: Int32Array, check: () => void) {
  if (relative) {
    try { scopedPath(binding.path, relative, 'project-preview'); }
    catch { throw new HttpError(400, 'project-view-path'); }
  }
  check();
  if (process.platform !== 'win32' || !/^[a-z]:\\/i.test(binding.path)) throw invalid();
  const full = resolve(binding.path);
  checkProjectLocation(full, dataRoot);
  let directory: Awaited<ReturnType<typeof inspectWorkerDirectory>>;
  try { directory = await inspectWorkerDirectory(full, 'expand', cancellation); }
  catch (error) {
    check();
    if (error instanceof WorkspaceProbeError) throw folderFailure(new FolderPermissionError('verify', error.kind));
    throw invalid();
  }
  const { path, info: { dev, ino, birthtimeNs } } = directory;
  checkProjectLocation(path, dataRoot);
  if (path !== binding.path || [dev, ino, birthtimeNs].join(':') !== binding.identity) throw conflict();
  check();
  return path;
}

export async function checkProjectPreview(binding: Binding, dataRoot: string, grant: Grant, relative: string,
  cancellation: Int32Array, check: () => void) {
  const path = await navigationRoot(binding, dataRoot, relative, cancellation, check);
  const result = await checkedNavigation({ operation: 'verify', path, identity: binding.identity, grant }, cancellation, check);
  if (!('verified' in result)) throw conflict();
  return path;
}

export async function exploreProjectFolder(binding: Binding, dataRoot: string, grant: Grant, input: ExplorerList,
  cancellation: Int32Array, check: () => void) {
  const path = await navigationRoot(binding, dataRoot, input.path, cancellation, check);
  const result = await checkedNavigation({ operation: 'explore', path, identity: binding.identity, grant,
    relative: input.path }, cancellation, check);
  if ('issue' in result && result.issue === 'entry') throw new HttpError(404, 'file-unreadable');
  if (!('kind' in result)) throw conflict();
  return result;
}

async function checkedNavigation(request: Extract<Parameters<typeof projectNavigationFile>[0], { identity: string }>,
  cancellation: Int32Array, check: () => void) {
  const result = await projectNavigationFile(request, cancellation).catch((error: NodeJS.ErrnoException) => {
    check();
    const failure = folderFailure(folderWorkerError('verify', '', error.code));
    if (failure.kind === 'python-missing' || failure.kind === 'timeout') throw failure;
    throw conflict();
  });
  check();
  if ('issue' in result) {
    folderFailure(folderWorkerError(result.issue === 'entry' ? 'explore' : 'verify', `oep-acl:${result.reason}:0`));
  }
  return result;
}

export function verifyProjectProposal(binding: BindingWithDocuments, dataRoot: string, grant: Grant, proposed: readonly ChangeFile[], check: () => void) {
  const root = checkedProject(binding, dataRoot, grant, check);
  const seen = new Set<string>();
  let size = 0;
  return proposed.map(({ path, before, after }) => {
    check();
    if (reservedDocumentPath(path, binding.documentRoots) || seen.has(pathKey(path)) || after && after.byteLength > fileLimit) throw invalid();
    seen.add(pathKey(path));
    const { image: previous, folders } = inspectImage(root, path);
    if ((previous?.sha256 ?? null) !== before) throw conflict();
    size += (previous?.content.length ?? 0) + (after?.byteLength ?? 0) * 4 / 3;
    if (size > changeLimit) throw invalid();
    return { path, before: previous, after: after === null ? null : image(after), ...(folders && { folders }) };
  });
}

export function prepareProjectEdit(binding: BindingWithDocuments, dataRoot: string, grant: Grant, files: ProjectFile[],
  action: 'apply' | 'revert', interrupted: boolean, check: () => void) {
  const root = checkedProject(binding, dataRoot, grant, check);
  if (binding.mode === 'direct' && !gitRoot(root)) throw new HttpError(400, 'project-folder-git-required');
  const before = action === 'apply' ? 'before' : 'after';
  const after = action === 'apply' ? 'after' : 'before';
  return files.flatMap((file) => {
    check();
    const { image: present, folders } = inspectImage(root, file.path);
    const current = present?.sha256 ?? null;
    if (interrupted && current === (file[after]?.sha256 ?? null)) return [];
    const fileConflict = () => new HttpError(409, 'project-file-conflict', { path: file.path });
    if ((action === 'apply' && reservedDocumentPath(file.path, binding.documentRoots)) || current !== (file[before]?.sha256 ?? null)) throw fileConflict();
    if (action === 'revert' || file.before || !file.after) return [file];
    // A folder the change is to create must still be missing: one that appeared since the proposal belongs to someone
    // else. An interrupted apply may have created some of them already.
    const expected = file.folders ?? 0;
    if (interrupted ? folders > expected : folders !== expected) throw fileConflict();
    const { folders: _, ...rest } = file;
    return [folders ? { ...rest, folders } : rest];
  });
}

/** The parent folders of a project path, outermost first: `a/b/c.txt` has `a` and `a/b`. */
const parentFolders = (path: string) => path.split('/').slice(0, -1).map((_, index, parts) => parts.slice(0, index + 1).join('/'));

export function writeProjectEdit(binding: Pick<Binding, 'path' | 'identity'>, files: ProjectFile[], action: 'apply' | 'revert', check: () => void) {
  const before = action === 'apply' ? 'before' : 'after';
  const after = action === 'apply' ? 'after' : 'before';
  const done: ProjectFile[] = [];
  // Folders created by earlier files of this change: a second new file in a new folder creates nothing.
  const created = new Set<string>();
  const write = (file: ProjectFile, from: Image | null, to: Image | null) => {
    if ((from?.sha256 ?? null) === (to?.sha256 ?? null)) return;
    // Creating a file creates its missing folders; removing it removes them again while they are empty.
    const chain = file.folders ? parentFolders(file.path).slice(-file.folders) : [];
    const folders = from ? to ? 0 : chain.length : chain.filter(folder => !created.has(pathKey(folder))).length;
    projectWorker('write', [binding.path, binding.identity, file.path],
      JSON.stringify({ before: from?.sha256 ?? null, after: to?.content ?? null, ...(folders && { folders }) }));
    for (const folder of chain) if (to) created.add(pathKey(folder)); else created.delete(pathKey(folder));
  };
  try {
    for (const file of files) {
      check();
      write(file, file[before], file[after]);
      done.push(file);
    }
    check();
    return 'written' as const;
  } catch {
    let restored = true;
    for (const file of done.reverse()) {
      try { write(file, file[after], file[before]); } catch { restored = false; }
    }
    // A partially written file needs owner recovery.
    try {
      restored &&= files.every(file => (readImage(binding.path, file.path)?.sha256 ?? null) === (file[before]?.sha256 ?? null));
    } catch { restored = false; }
    return restored ? 'restored' as const : 'interrupted' as const;
  }
}

export function syncProjectFiles(path: string, files: { path: string; before: Buffer | null; after: Buffer }[], signal: AbortSignal) {
  const { info: { dev, ino, birthtimeNs } } = inspectWorkspaceDirectory(path);
  const changes = files.map(({ path, before, after }) => ({ path, before: before && image(before), after: image(after) }));
  if (writeProjectEdit({ path, identity: [dev, ino, birthtimeNs].join(':') }, changes, 'apply', () => signal.throwIfAborted()) !== 'written') {
    throw new HttpError(409, 'bi-project-stale');
  }
}

export class ProjectFolders {
  readonly writers = new ProjectLocks();
  readonly writerJobs: ProjectWriterJobs;
  private readonly db: DatabaseSync;
  private readonly root: string;
  private readonly transaction: <T>(operation: () => T) => T;
  private readonly audit: (event: string) => void;
  /** Reads the remote of an existing checkout. Without Git, OEP records no remote. */
  git?: Pick<ProjectGit, 'checkoutRemote'>;
  private readonly preparing = new Set<Reservation>();
  private readonly panelWriters = new Map<string, number>();
  private readonly folderFailures = new Map<string, FolderIssue & { at: number }>();
  private readonly releasing = new Map<string, { identity: string; task: Promise<void> }>();
  private readonly closed = new AbortController();
  private readonly fileCaches = new Map<string, ProjectGitCache>();
  private readonly fileWatches = new Map<string, ProjectFileWatch>();
  private releaseQueued = false;

  constructor(db: DatabaseSync, root: string, transaction: <T>(operation: () => T) => T, audit: (event: string) => void) {
    this.db = db;
    this.root = root;
    this.transaction = transaction;
    this.audit = audit;
    this.writerJobs = new ProjectWriterJobs(root, this.writers);
  }

  location(agent: string) {
    return this.db.prepare('SELECT host_id, repo_url, repo_origin, credential_ref FROM assistant_project_locations WHERE agent_id=?')
      .get(agent) as Location | undefined;
  }

  private saveLocation(agent: string, hostId: string, repository: RepositoryRecord | null) {
    this.db.prepare(`INSERT INTO assistant_project_locations VALUES (?,?,?,?,?,?) ON CONFLICT(agent_id) DO UPDATE SET
      host_id=excluded.host_id, repo_url=excluded.repo_url, repo_origin=excluded.repo_origin, credential_ref=excluded.credential_ref,
      updated_at=excluded.updated_at`).run(agent, hostId, repository?.url ?? null, repository?.origin ?? null,
      repository?.credentialRef ?? null, Date.now());
    this.saveComputer(agent, projectHost(hostId)?.computerName ?? null);
  }

  /** The computer the project was opened on (migration 050), or null when none is recorded. */
  computerName(agent: string) {
    const row = this.db.prepare('SELECT computer_name FROM assistant_project_computers WHERE agent_id=?').get(agent);
    return row ? String(row.computer_name) : null;
  }

  private saveComputer(agent: string, name: string | null) {
    const value = name?.trim();
    if (!value || value.length > 255) {
      this.db.prepare('DELETE FROM assistant_project_computers WHERE agent_id=?').run(agent);
      return;
    }
    this.db.prepare(`INSERT INTO assistant_project_computers VALUES (?,?)
      ON CONFLICT(agent_id) DO UPDATE SET computer_name=excluded.computer_name`).run(agent, value);
  }

  /** A clone keeps its recorded URL and credential while the folder stays the same; otherwise read the checkout's remote. */
  private repository(agent: string, path: string, sameFolder: boolean, cloned?: RepositoryRecord): RepositoryRecord | null {
    if (cloned) return cloned;
    const current = this.location(agent);
    if (sameFolder && current?.repo_origin === 'clone') {
      return { url: current.repo_url, origin: 'clone', credentialRef: current.credential_ref };
    }
    const url = this.git?.checkoutRemote(path) ?? null;
    return url ? { url, origin: 'existing', credentialRef: null } : null;
  }

  get(agent: string) {
    const binding = this.db.prepare('SELECT * FROM assistant_project_folders WHERE agent_id=?').get(agent) as Binding | undefined;
    if (binding) return { ...binding, documentRoots: this.documentRoots(binding.identity) };
  }

  documentRoots(identity: string) {
    const prefix = `project-documents-root:${identity}:`;
    const current = this.db.prepare('SELECT section FROM web_settings_audit WHERE section LIKE ? ORDER BY id DESC LIMIT 1').get(prefix + '%');
    const root = current && String(current.section).slice(prefix.length);
    if (root === 'docs') return [root, defaultDocumentRoot];
    const usedDocs = this.db.prepare('SELECT 1 FROM web_settings_audit WHERE section=? LIMIT 1').get(prefix + 'docs');
    return usedDocs ? [defaultDocumentRoot, docsHistoryRoot] : [defaultDocumentRoot];
  }

  setDocumentRoot(identity: string, root: string) {
    if (!validDocumentRoot(root)) throw invalid();
    if (this.documentRoots(identity)[0] !== root) this.audit(`project-documents-root:${identity}:${root}`);
  }

  reservedDocumentReference(path: string) {
    return (this.db.prepare('SELECT path,identity FROM assistant_project_folders').all() as Pick<Binding, 'path' | 'identity'>[])
      .some(binding => contains(pathKey(binding.path), pathKey(path)) &&
        reservedDocumentPath(path.slice(binding.path.length + 1), this.documentRoots(binding.identity)));
  }

  async withWriter<T>(agent: string, owner: string, signal: AbortSignal, operation: () => T | Promise<T>,
    queued?: (waiting: boolean) => void, admission?: WriterSeat) {
    const binding = this.get(agent);
    if (!binding) return operation();
    const write = () => {
      this.requireBinding(agent, binding);
      return operation();
    };
    return admission ? this.writers.runWithSeat(binding.identity, owner, signal, write, queued, admission) :
      this.writers.run(binding.identity, owner, signal, write, queued);
  }

  terminalDirectory(agent: string, revision: number) {
    const binding = this.get(agent);
    if (!binding || binding.revision !== revision) throw conflict();
    return this.checked(binding);
  }

  async withPanelDirectory<T>(agent: string, revision: number, signal: AbortSignal, write: boolean,
    operation: (path: string) => Promise<T>) {
    const binding = this.get(agent);
    if (!binding || binding.revision !== revision) throw conflict();
    if (write && binding.access !== 'write') throw new HttpError(403, 'project-git-panel-read-only');
    const run = async () => {
      const path = await workspaceTask('checkProjectPreview', [binding, this.root, this.requireGrant(binding), ''], signal);
      signal.throwIfAborted();
      this.requireBinding(agent, binding);
      try { return await operation(path); }
      finally {
        if (write) this.fileCaches.get(this.fileScope(agent, binding))?.invalidate();
        else this.requireBinding(agent, binding);
      }
    };
    if (!write) return run();
    const { identity, path_key: key } = binding;
    this.checkReservation({ agents: [agent], targets: [{ key, identity }] });
    this.panelWriters.set(identity, (this.panelWriters.get(identity) ?? 0) + 1);
    try { return await this.withWriter(agent, randomUUID(), signal, run); }
    finally {
      const remaining = this.panelWriters.get(identity)! - 1;
      if (remaining) this.panelWriters.set(identity, remaining);
      else this.panelWriters.delete(identity);
    }
  }

  view(agent: string) {
    const binding = this.get(agent);
    if (!binding) return null;
    const { path, classification, mode, access, revision, default_branch: defaultBranch } = binding;
    const location = this.location(agent);
    const hostId = location?.host_id ?? localHostId;
    const host = projectHost(hostId);
    // Reachability is probed when a project is saved, not on every listing (projectHostChoices). The local host is
    // always reachable, so today only a host ID this OEP no longer knows reads as unavailable.
    return { path, classification, mode, access, revision, defaultBranch, hostId,
      computerName: this.computerName(agent) ?? (host?.computerName || null), hostAvailable: Boolean(host),
      repository: location?.repo_origin ? { url: location.repo_url, origin: location.repo_origin } : null };
  }

  writerFor(identity: string) {
    return this.db.prepare(`SELECT f.agent_id FROM assistant_project_folders f JOIN agents a ON a.id=f.agent_id
      WHERE f.identity=? AND f.access='write' AND a.state='active'`).get(identity)?.agent_id as string | undefined;
  }

  hasLegacyHelperReads() {
    return Boolean(this.db.prepare(`SELECT 1 FROM assistant_project_grants g WHERE helper_access='read'
      AND EXISTS (SELECT 1 FROM assistant_project_folders f WHERE f.path_key=g.path_key) LIMIT 1`).get());
  }

  folderDiagnostics() {
    const { at, ...failure } = [...this.folderFailures.values()].at(-1) ?? {};
    const folderLegacyGrants = this.orphanGrants().filter(grant => !hasGrantTarget(grant)).length;
    const folderReleaseUnverified = Boolean(this.db.prepare(`SELECT 1 FROM web_settings_audit
      WHERE section LIKE 'project-folder-released:%:missing' LIMIT 1`).get());
    return { at, values: { ...failure, folderPreparing: this.preparing.size, folderLegacyGrants, folderReleaseUnverified }, failed: Boolean(at) };
  }

  private folderReporter(key: string) {
    return (issue: FolderIssue) => {
      if (issue.folderStage === 'validate' && issue.folderIssue === 'acl-denied') return;
      if (!systemFolderFailures.has(issue.folderIssue) && issue.folderStage !== 'restore' && issue.folderStage !== 'release') return;
      this.folderFailures.delete(key);
      this.folderFailures.set(key, { ...issue, at: Date.now() });
      if (this.folderFailures.size > folderFailureLimit) this.folderFailures.delete(this.folderFailures.keys().next().value!);
    };
  }

  validateDirectory(path: string) {
    if (process.platform === 'win32' && !/^[a-z]:\\/i.test(path)) {
      throw folderFailure(new FolderPermissionError('validate', 'not-ntfs'));
    }
    const full = resolve(path);
    const directory = validateProjectDirectory(path, this.root, (issue, key) => {
      if (issue.folderIssue === 'acl-denied' || !systemFolderFailures.has(issue.folderIssue)) return;
      if (!key) {
        try { key = pathKey(realpathSync.native(full)); }
        catch { key = pathKey(full); }
      }
      this.folderReporter(key)(issue);
    });
    for (const key of [pathKey(full), directory.key]) {
      if (this.folderFailures.get(key)?.folderStage === 'validate') this.folderFailures.delete(key);
    }
    return directory;
  }

  private permissionProblem(kind: 'overlap' | 'busy') {
    return folderFailure(new FolderPermissionError('configure', kind));
  }

  private targetsOverlap(a: Reservation['targets'][number], b: Reservation['targets'][number]) {
    return a.identity === b.identity || overlaps(a.key, b.key);
  }

  private checkReservation(reservation: Reservation) {
    if ([...this.preparing].some(entry => entry.agents.some(id => reservation.agents.includes(id)) ||
        entry.targets.some(a => reservation.targets.some(b => this.targetsOverlap(a, b))))) {
      folderFailure(new FolderPermissionError('configure', 'busy'));
      throw new HttpError(409, 'project-folder-preparing');
    }
  }

  private pendingGrants() {
    return this.db.prepare('SELECT path_key AS key, path, identity, old_grant, new_grant FROM assistant_project_acl_pending')
      .all() as PendingGrant[];
  }

  private hasPendingGrant(key: string) {
    return Boolean(this.db.prepare('SELECT 1 FROM assistant_project_acl_pending WHERE path_key=?').get(key));
  }

  // Prepare Windows permissions outside SQLite. The caller still seals agent, channel, binding and ACL metadata in
  // its own synchronous transaction. The journal survives a failed transaction or an adapter restart.
  private async withFolderPermissions(reservation: Reservation, change: AclChange | undefined, commit: ProjectCommit, write: () => void) {
    this.checkReservation(reservation);
    this.preparing.add(reservation);
    let journaled = false;
    let sealed = false;
    const clear = () => this.db.prepare('DELETE FROM assistant_project_acl_pending WHERE path_key=?').run(change!.key);
    try {
      if (change) {
        if (reservation.targets.some(a => this.pendingGrants().some(b => this.targetsOverlap(a, b)))) {
          this.releaseLater();
          throw this.permissionProblem('busy');
        }
        this.db.prepare('INSERT INTO assistant_project_acl_pending VALUES (?,?,?,?,?)').run(
          change.key, change.path, change.identity, change.old ? JSON.stringify(change.old) : null, JSON.stringify(change.next));
        journaled = true;
        await changeProjectAcl('grant', change.path, change.identity, { old: change.old, next: change.next },
          this.closed.signal, this.folderReporter(change.key));
      }
      await commit(() => {
        this.closed.signal.throwIfAborted();
        if (reservation.targets.some(({ identity }) => this.busy(identity))) throw this.permissionProblem('busy');
        if (change) {
          // The worker held this identity during propagation. Recheck it before publishing the binding.
          this.checkTarget(change);
          this.saveGrant(change, change.next);
          clear();
        }
        write();
        sealed = true;
      });
      if (change ? this.hasPendingGrant(change.key) : !sealed) {
        throw folderFailure(new FolderPermissionError('configure', 'worker-failed'), change && this.folderReporter(change.key));
      }
      if (change) this.folderFailures.delete(change.key);
    } catch (error) {
      if (journaled && change && !this.closed.signal.aborted && this.hasPendingGrant(change.key)) {
        if (error instanceof FolderPermissionError && error.stage === 'grant' && !error.mayHaveChanged) clear();
        else await this.restoreGrant(change).catch(() => { /* The journal stays available for recovery. */ });
      }
      throw error;
    } finally {
      this.preparing.delete(reservation);
    }
  }

  private checkTarget(target: FolderTarget) {
    let current: FolderTarget;
    try { current = inspectProjectDirectory(target.path, this.root, this.folderReporter(target.key), 'configure'); }
    catch (error) {
      if (error instanceof FolderPermissionError) throw error;
      return this.replacedTarget();
    }
    if (current.identity !== target.identity || current.key !== target.key) {
      return this.replacedTarget();
    }
  }

  private replacedTarget(): never {
    folderFailure(new FolderPermissionError('configure', 'changed'));
    throw new HttpError(409, 'project-folder-replaced');
  }

  private saveGrant({ key, path, identity }: FolderTarget, grant: Grant) {
    this.db.prepare(`INSERT INTO assistant_project_grants (path_key, profile, runtime_sid, helper_sid, helper_access, path, identity)
      VALUES (?,?,?,?,?,?,?) ON CONFLICT(path_key) DO UPDATE SET profile=excluded.profile,runtime_sid=excluded.runtime_sid,
      helper_sid=excluded.helper_sid,helper_access=excluded.helper_access,path=excluded.path,identity=excluded.identity`)
      .run(key, grant.profile, grant.runtime_sid, grant.helper_sid, grant.helper_access, path, identity);
  }

  private otherProjects(agent: string, { key, identity }: FolderTarget, classification: Classification,
    displayName: (name: string) => string) {
    const others = this.db.prepare(`SELECT f.*, a.state, a.name FROM assistant_project_folders f
      JOIN agents a ON a.id=f.agent_id WHERE f.agent_id<>? ORDER BY (f.path_key=?) DESC, (a.state='archived') DESC, f.agent_id`)
      .all(agent, key) as (Binding & { agent_id: string; state: 'active' | 'archived'; name: string })[];
    const blocked = others.find(folder => (folder.identity === identity || overlaps(folder.path_key, key)) &&
      (folder.state === 'archived' || folder.path_key !== key || folder.identity !== identity ||
        folder.classification !== classification));
    if (blocked) {
      const replaced = blocked.path_key === key && blocked.identity !== identity;
      folderFailure(new FolderPermissionError('configure', replaced ? 'changed' : 'overlap'));
      const code = blocked.state === 'archived' ? 'project-folder-archived-overlap' :
        replaced ? 'project-folder-recreated-overlap' : 'project-folder-owned-overlap';
      const mainProject = blocked.agent_id === 'main' && !blocked.name;
      throw new HttpError(409, code, mainProject ? { project: 'main', mainProject: 1 } :
        { project: displayName(blocked.name || blocked.agent_id) });
    }
    return others;
  }

  async configure(agent: string, selection: ProjectSelection | null, commit: ProjectCommit, cloned?: RepositoryRecord,
    displayName: (name: string) => string = name => name) {
    const current = this.get(agent);
    const from = current && { key: current.path_key, identity: current.identity };
    const targets = from ? [from] : [];
    if (current && this.busy(current.identity)) throw this.permissionProblem('busy');
    if (!selection) {
      await this.withFolderPermissions({ agents: [agent], targets }, undefined, commit, () => {
        if (current) this.detach(agent, current);
      });
      return;
    }
    if (agent === 'main') {
      const grant = current && this.grant(current.path_key);
      if (!current || grant?.helper_access !== 'read' || selection.path !== current.path ||
          selection.mode !== current.mode || selection.classification !== current.classification ||
          selection.defaultBranch !== undefined || selection.clone || (selection.hostId ?? localHostId) !== localHostId) {
        throw new HttpError(409, 'project-main-binding');
      }
      const path = this.checked(current, true);
      await this.withFolderPermissions({ agents: [agent], targets }, {
        path, key: current.path_key, identity: current.identity, old: grant, next: { ...grant, helper_access: 'deny' },
      }, commit, () => {});
      return;
    }
    const target = this.validateDirectory(selection.path);
    const { path, key, identity } = target;
    targets.push(target);
    if (this.busy(identity)) throw this.permissionProblem('busy');
    const others = this.otherProjects(agent, target, selection.classification, displayName);
    if (this.isReleasing(target) ||
        this.orphanGrants().some(grant => hasGrantTarget(grant) && grant.path_key !== key && overlaps(key, grant.path_key))) {
      this.releaseLater();
      folderFailure(new FolderPermissionError('configure', 'busy'));
      throw new HttpError(409, 'project-folder-releasing');
    }
    const sharing = others.filter(folder => folder.path_key === key);
    const access = sharing.some(folder => folder.access === 'write') ? 'read' : 'write';
    const mode = access === 'read' ? 'review' : selection.mode;
    const sameFolder = current?.path_key === key && current.identity === identity;
    const testCommand = sameFolder ? current.test_command : null;
    const defaultBranch = selection.defaultBranch === undefined ? sameFolder ? current.default_branch : null : selection.defaultBranch;
    if (selection.mode === 'direct' && !gitRoot(path)) throw new HttpError(400, 'project-folder-git-required');
    const existing = this.grant(key);
    let change: AclChange | undefined;
    if (existing?.helper_access === 'read' && (sameFolder || sharing.length)) {
      change = { ...target, old: existing, next: { ...existing, helper_access: 'deny' } };
    } else if (!existing || !sameFolder && !sharing.length) {
      const next = this.planGrant(path, identity);
      // A replacement at the same path has its own ACL. The prior grant belongs to the earlier physical folder.
      change = { ...target, old: existing?.profile === next.profile ? existing : undefined, next };
    }
    const repository = this.repository(agent, path, sameFolder, cloned);
    await this.withFolderPermissions({ agents: [agent], targets }, change, commit, () => {
      this.otherProjects(agent, target, selection.classification, displayName);
      if (!change) this.checkTarget(target);
      if (sameFolder && current.mode === mode && current.classification === selection.classification && current.access === access) {
        this.db.prepare('UPDATE assistant_project_folders SET default_branch=? WHERE agent_id=?').run(defaultBranch, agent);
      } else {
        if (current && (!sameFolder || current.classification !== selection.classification)) this.detach(agent, current);
        else if (current) this.db.prepare('DELETE FROM assistant_project_folders WHERE agent_id=?').run(agent);
        const revision = Number(this.db.prepare('SELECT config_revision FROM agents WHERE id=?').get(agent)?.config_revision);
        this.db.prepare(`INSERT INTO assistant_project_folders
          (agent_id,path,path_key,identity,classification,mode,access,revision,test_command,default_branch) VALUES (?,?,?,?,?,?,?,?,?,?)`)
          .run(agent, path, key, identity, selection.classification, mode, access, revision, testCommand, defaultBranch);
        this.audit('project-folder-configured:' + agent);
      }
      this.saveLocation(agent, selection.hostId ?? localHostId, repository);
    });
  }

  // The ACL belongs to the pinned physical folder. Retain shared rules and update only a changed grant.
  async handover(target: string, targetRevision: number, commit: ProjectCommit) {
    const binding = this.get('main');
    if (!binding) throw conflict();
    if (this.busy(binding.identity)) throw this.permissionProblem('busy');
    const recipient = this.get(target);
    if (recipient && (recipient.identity !== binding.identity || recipient.path_key !== binding.path_key ||
        recipient.classification !== binding.classification)) throw this.permissionProblem('overlap');
    const path = this.checked(binding, true);
    const old = this.requireGrant(binding);
    const next = this.planGrant(path, binding.identity, old.helper_sid);
    const folder = { path, key: binding.path_key, identity: binding.identity };
    const change = JSON.stringify(old) === JSON.stringify(next) ? undefined : { ...folder, old, next };
    await this.withFolderPermissions({ agents: ['main', target], targets: [folder] }, change, commit, () => {
      if (!change) this.checkTarget(folder);
      this.sealHandover(target, targetRevision, binding, recipient);
    });
  }

  private sealHandover(target: string, targetRevision: number, binding: Binding, recipient?: Binding) {
    const now = Date.now();
    if (!this.db.prepare(`UPDATE agents SET config_revision=config_revision+1,updated_at=?
      WHERE id=? AND config_revision=? AND state='active' AND role='specialist' AND builtin_key IS NULL`)
      .run(now, target, targetRevision).changes) throw new HttpError(409, 'agent-revision-conflict');
    const revision = targetRevision + 1;
    const targetAccess = recipient?.access === 'write' ? recipient : binding;
    this.db.prepare('DELETE FROM assistant_project_folders WHERE agent_id IN (?,?)').run('main', target);
    this.db.prepare(`INSERT INTO assistant_project_folders
      (agent_id,path,path_key,identity,classification,mode,access,revision,test_command,default_branch) VALUES (?,?,?,?,?,?,?,?,?,?)`).run(
      target, binding.path, binding.path_key, binding.identity, binding.classification, targetAccess.mode, targetAccess.access,
      revision, recipient?.test_command ?? binding.test_command, recipient?.default_branch ?? binding.default_branch);
    if (recipient) this.db.prepare(`UPDATE assistant_project_changes SET binding_revision=?
      WHERE agent_id=? AND binding_identity=? AND binding_revision=?`).run(revision, target, recipient.identity, recipient.revision);
    this.db.prepare(`UPDATE assistant_project_changes SET agent_id=?,binding_revision=?,regeneration=CASE WHEN source='helper' THEN NULL ELSE regeneration END
      WHERE agent_id='main' AND binding_identity=? AND binding_revision=?`).run(target, revision, binding.identity, binding.revision);
    // Main bindings predate project locations and run on this computer.
    this.db.prepare("DELETE FROM assistant_project_locations WHERE agent_id='main'").run();
    this.saveComputer(target, this.computerName('main') ?? localProjectHost.computerName);
    this.db.prepare("DELETE FROM assistant_project_computers WHERE agent_id='main'").run();
    this.db.prepare('INSERT INTO assistant_project_handovers VALUES (NULL,?,?,?,?,?,?)')
      .run('main', target, binding.identity, binding.revision, revision, now);
    this.audit('project-folder-handover:main:' + target);
  }

  private planGrant(path: string, identity: string, previousHelper: string | null = null): Grant {
    const report = this.folderReporter(pathKey(path));
    const result = projectWorker('plan', [path, identity], '{}', report);
    let plan: Grant;
    try { plan = JSON.parse(result) as Grant; }
    catch { throw folderFailure(new FolderPermissionError('plan', 'worker-failed'), report); }
    const helper = plan.helper_sid || previousHelper;
    return { ...plan, helper_sid: helper, helper_access: helper ? 'deny' : null };
  }

  private removalReservation(agent: string, current?: Binding): Reservation {
    return { agents: [agent], targets: current ? [{ key: current.path_key, identity: current.identity }] : [] };
  }

  /** Reserve the binding before stopping work for archive or deletion. */
  async withAgentRemoval(agent: string, remove: (detach: () => void) => Promise<void>) {
    const reservation = this.removalReservation(agent, this.get(agent));
    this.checkReservation(reservation);
    this.preparing.add(reservation);
    try { await remove(() => this.removeBinding(agent, this.get(agent))); }
    finally { this.preparing.delete(reservation); }
  }

  private removeBinding(agent: string, current?: Binding) {
    if (current) {
      if (this.busy(current.identity)) throw new HttpError(409, 'project-change-busy');
      this.detach(agent, current);
    }
  }

  private referenced(key: string, identity: string | null) {
    return Boolean(this.db.prepare('SELECT 1 FROM assistant_project_folders WHERE path_key=? OR identity=? LIMIT 1').get(key, identity));
  }

  /** Releases, after the current transaction, the folder rules of grants that no binding uses any more. */
  releaseLater() {
    if (this.releaseQueued || this.closed.signal.aborted) return;
    this.releaseQueued = true;
    setImmediate(() => {
      this.releaseQueued = false;
      void this.releaseGrants();
    });
  }

  private orphanGrants() {
    return this.db.prepare(`SELECT path_key,path,identity,profile,runtime_sid,helper_sid,helper_access FROM assistant_project_grants g
      WHERE NOT EXISTS (SELECT 1 FROM assistant_project_folders f WHERE f.path_key=g.path_key OR f.identity=g.identity)`).all() as StoredGrant[];
  }

  private isReleasing({ key, identity }: { key: string; identity: string }) {
    return [...this.releasing].some(([other, release]) => overlaps(key, other) || identity === release.identity);
  }

  /** Retry failed revocations after the next unbind or start. */
  async releaseGrants() {
    if (this.closed.signal.aborted) return;
    await this.recoverGrants();
    if (this.closed.signal.aborted) return;
    await Promise.all(this.orphanGrants().map(grant => this.releaseOrphan(grant)));
  }

  private releaseBlocked(key: string, identity: string | null) {
    return this.closed.signal.aborted || this.referenced(key, identity) ||
      [...this.pendingGrants(), ...[...this.preparing].flatMap(entry => entry.targets)]
        .some(folder => overlaps(folder.key, key) || folder.identity === identity);
  }

  private async releaseOrphan(grant: StoredGrant): Promise<void> {
    const key = grant.path_key;
    const running = this.releasing.get(key);
    if (running) return running.task;
    if (this.releaseBlocked(key, grant.identity) ||
        !this.db.prepare('SELECT 1 FROM assistant_project_grants WHERE path_key=? AND profile=?').get(key, grant.profile)) return;
    const located = hasGrantTarget(grant) ? grant : this.locateLegacyGrant(grant);
    if (!located || this.releaseBlocked(key, located.identity)) return;
    for (const release of this.releasing.values()) {
      if (located.identity !== release.identity) continue;
      await release.task;
      return this.releaseOrphan(located);
    }
    const task = this.release(located).finally(() => this.releasing.delete(key));
    this.releasing.set(key, { identity: located.identity, task });
    return task;
  }

  private locateLegacyGrant(grant: StoredGrant): LocatedGrant | undefined {
    const key = grant.path_key;
    if (process.platform !== 'win32' || !/^[a-z]:\\/i.test(key) || key !== resolve(key) || key !== pathKey(key)) return;
    try {
      checkProjectLocation(key, this.root);
      const entry = lstatSync(key, { throwIfNoEntry: false });
      if (!entry || entry.isFile()) {
        if (/^[\x20-\x7e]+$/.test(key)) this.finishRelease(grant, 'missing');
        return;
      }
      if (!entry.isDirectory()) return;
      const { identity } = inspectProjectDirectory(key, this.root);
      const path = realpathSync.native(key);
      // The old key alone cannot distinguish two Unicode spellings or a replaced directory.
      // Confirm the saved profile from the reopened spelling and identity before recording a target.
      if (path.normalize('NFC') !== path || pathKey(path) !== key ||
          digest(Buffer.from(`${path.toLowerCase()}:${identity}`)).slice(0, 32) !== grant.profile) return;
      this.db.prepare('UPDATE assistant_project_grants SET path=?, identity=? WHERE path_key=? AND profile=?')
        .run(path, identity, key, grant.profile);
      return { ...grant, path, identity };
    } catch { /* Keep an unresolved legacy record for the owner to rebind. */ }
  }

  private async restoreGrant(change: AclChange) {
    const report = this.folderReporter(change.key);
    let current: FolderTarget | undefined;
    try { current = inspectProjectDirectory(change.path, this.root, report, 'restore'); }
    catch (error) {
      const entry = lstatSync(change.path, { throwIfNoEntry: false });
      if (entry?.isDirectory() && !entry.isSymbolicLink()) {
        if (error instanceof FolderPermissionError) throw error;
        throw folderFailure(new FolderPermissionError('restore', 'changed'), report);
      }
    }
    if (current?.identity === change.identity) {
      await changeProjectAcl('restore', change.path, change.identity, { old: change.next, next: change.old, restore: true },
        this.closed.signal, report);
    }
    if (!this.closed.signal.aborted) {
      this.db.prepare('DELETE FROM assistant_project_acl_pending WHERE path_key=?').run(change.key);
      this.folderFailures.delete(change.key);
    }
  }

  private async recoverGrants() {
    await Promise.all(this.pendingGrants().map(async ({ old_grant, new_grant, ...target }) => {
      if (this.isReleasing(target) || [...this.preparing].some(entry => entry.targets.some(folder => this.targetsOverlap(folder, target)))) return;
      const reservation = { agents: [], targets: [target] };
      this.preparing.add(reservation);
      try {
        await this.restoreGrant({ ...target, old: old_grant ? JSON.parse(old_grant) as Grant : undefined, next: JSON.parse(new_grant) as Grant });
      } catch (error) {
        // A failed restoration keeps the journal and is retried on the next start or release.
        if (!this.closed.signal.aborted && !(error instanceof FolderPermissionError)) {
          folderFailure(new FolderPermissionError('restore', 'worker-failed'), this.folderReporter(target.key));
        }
      }
      finally { this.preparing.delete(reservation); }
    }));
  }

  private async release(located: LocatedGrant) {
    const { path_key: key, path, identity, ...grant } = located;
    const report = this.folderReporter(key);
    const failed = () => {
      if (this.closed.signal.aborted) return;
      this.audit('project-folder-release-failed:' + grant.profile);
      console.error('OEP could not release a project folder permission. It will retry on the next start.');
    };
    let matches = false;
    try {
      if (lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) {
        const { info: { dev, ino, birthtimeNs } } = inspectWorkspaceDirectory(path);
        matches = [dev, ino, birthtimeNs].join(':') === identity;
      }
    } catch (error) {
      const failure = error instanceof WorkspaceProbeError ? new FolderPermissionError('release', error.kind) :
        folderWorkerError('release', '', (error as NodeJS.ErrnoException).code);
      folderFailure(failure, report);
      return failed();
    }
    if (matches) {
      try { await changeProjectAcl('release', path, identity, { old: grant }, this.closed.signal, report); }
      catch { return failed(); }
    }
    this.finishRelease(located, matches ? 'revoked' : 'missing');
  }

  private finishRelease({ path_key: key, identity, profile }: StoredGrant, outcome: 'revoked' | 'missing') {
    if (this.closed.signal.aborted) return;
    this.transaction(() => {
      if (this.referenced(key, identity)) return;
      if (this.db.prepare('DELETE FROM assistant_project_grants WHERE path_key=? AND profile=?').run(key, profile).changes) {
        this.audit('project-folder-released:' + profile + ':' + outcome);
      }
    });
    this.folderFailures.delete(key);
  }

  close() {
    this.closed.abort();
    this.writerJobs.close();
    for (const watch of this.fileWatches.values()) watch.close();
    for (const cache of this.fileCaches.values()) cache.close();
    this.fileWatches.clear();
    this.fileCaches.clear();
  }

  private busy(identity: string) {
    return this.panelWriters.has(identity) || this.applyingChange(identity);
  }

  private applyingChange(identity: string) {
    return Boolean(this.db.prepare("SELECT 1 FROM assistant_project_changes WHERE binding_identity=? AND state IN ('applying','reverting') LIMIT 1").get(identity));
  }

  private grant(key: string) {
    return this.db.prepare('SELECT profile,runtime_sid,helper_sid,helper_access FROM assistant_project_grants WHERE path_key=?')
      .get(key) as Grant | undefined;
  }

  // The detached folder may be missing, moved or very large. The ACL release runs after the transaction
  // (DECISIONS 2026-12-02 Project archive), so none of these can block removing the project from OEP.
  private detach(agent: string, binding: Binding) {
    this.db.prepare('DELETE FROM assistant_project_folders WHERE agent_id=?').run(agent);
    this.db.prepare('DELETE FROM assistant_project_locations WHERE agent_id=?').run(agent);
    this.db.prepare('DELETE FROM assistant_project_computers WHERE agent_id=?').run(agent);
    this.audit('project-folder-detached:' + agent);
    if (!this.referenced(binding.path_key, binding.identity)) this.releaseLater();
  }

  recover() {
    const running = this.db.prepare("SELECT * FROM assistant_project_changes WHERE state IN ('applying','reverting')").all() as Proposal[];
    for (const row of running) {
      const binding = this.get(row.agent_id);
      const files = JSON.parse(row.files) as ProjectFile[];
      let status: State = 'interrupted';
      if (binding?.identity === row.binding_identity && binding.revision === row.binding_revision) {
        try {
          const root = this.checked(binding);
          const current = files.map(({ path }) => readImage(root, path)?.sha256 ?? null);
          if (files.every((file, index) => (file.before?.sha256 ?? null) === current[index])) {
            status = row.state === 'applying' ? 'pending' : 'reverted';
          } else if (files.every((file, index) => (file.after?.sha256 ?? null) === current[index])) {
            status = 'applied';
          }
        } catch { /* Keep the journal available for owner recovery. */ }
      }
      this.db.prepare('UPDATE assistant_project_changes SET state=? WHERE id=? AND state=?').run(status, row.id, row.state);
      this.audit('project-change-recovered:' + row.agent_id + ':' + row.id);
    }
  }

  private checked(binding: Binding, settings = false) {
    return checkedProject(binding, this.root, this.requireGrant(binding), () => {}, settings ? this.folderReporter(binding.path_key) : undefined);
  }

  private requireGrant(binding: Binding) {
    const grant = this.grant(binding.path_key);
    if (!grant) throw conflict();
    return grant;
  }

  private requireBinding(agent: string, expected: Binding) {
    const current = this.get(agent);
    if (!current || current.revision !== expected.revision || current.identity !== expected.identity ||
        current.path !== expected.path || current.access !== expected.access || current.mode !== expected.mode ||
        current.classification !== expected.classification) throw conflict();
  }

  /** Every bound project folder, of any assistant: the outside-path route never reads or writes inside one. */
  boundPaths() {
    return this.db.prepare('SELECT path FROM assistant_project_folders').all().map(({ path }) => String(path));
  }

  classificationForPath(path: string): Classification | undefined {
    const key = pathKey(resolve(path));
    const labels = this.db.prepare('SELECT path_key, classification FROM assistant_project_folders')
      .all().filter((row) => overlaps(String(row.path_key), key)).map(({ classification }) => classification);
    if (labels.includes('confidential')) return 'confidential';
    if (labels.includes('unclassified')) return 'unclassified';
    if (labels.includes('public')) return 'public';
  }

  runtimeProfile(agent: string) {
    const binding = this.get(agent);
    const profile = binding && this.grant(binding.path_key)?.profile;
    if (!profile) throw conflict();
    return profile;
  }

  async input(agent: string, names: readonly string[], signal: AbortSignal) {
    const binding = this.get(agent);
    if (!binding) throw invalid();
    const files = await workspaceTask('projectInputs', [binding, this.root, this.requireGrant(binding), names], signal);
    signal.throwIfAborted();
    this.requireBinding(agent, binding);
    return new Map(files.map(([name, data]) => [name, Buffer.from(data)]));
  }

  /**
   * What an external helper turn on this project starts from: the folder is checked to be the bound one, and the
   * owner's pending helper edits of this conversation are returned for the helper's edit folder. The helper reads the
   * project folder itself; nothing else is read or copied here.
   */
  async helperInput(agent: string, sessionId: string, signal: AbortSignal, sameHelper: (id: string) => boolean) {
    const binding = this.get(agent);
    if (!binding) throw invalid();
    const pendingStarted = performance.now();
    const candidates = this.db.prepare(`SELECT id FROM assistant_project_changes WHERE agent_id=? AND binding_revision=?
      AND binding_identity=? AND source='helper' AND origin='local' AND state='pending' AND json_extract(regeneration,'$.sessionId')=?
      ORDER BY created_at DESC, rowid DESC LIMIT 50`).all(agent, binding.revision, binding.identity, sessionId) as Pick<Proposal, 'id'>[];
    const pending = candidates.filter(({ id }) => sameHelper(id)).map(({ id }) => {
      const row = this.find(agent, id);
      return { draft: { id, sha256: digest(Buffer.from(row.files)) }, files: JSON.parse(row.files) as ProjectFile[] };
    });
    const pendingReadMs = performance.now() - pendingStarted;
    const { drafts, overlay, deleted, pendingMs } = await workspaceTask('helperDrafts', [binding, this.root, this.requireGrant(binding), pending], signal);
    signal.throwIfAborted();
    this.requireBinding(agent, binding);
    const staged = new Map<string, { data: Buffer; sha256: string }>();
    for (const [name, bytes] of overlay) {
      const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      staged.set(name, { data, sha256: digest(data) });
    }
    if (deleted.length) {
      const data = Buffer.from(deleted.join('\n') + '\n');
      staged.set(helperDeletionsFile, { data, sha256: digest(data) });
    }
    return { files: staged, drafts, pendingMs: pendingReadMs + pendingMs, root: binding.path, identity: binding.identity };
  }

  async terminalGit(agent: string, revision: number, workingTree: boolean, signal: AbortSignal) {
    const binding = this.get(agent);
    if (!binding || binding.revision !== revision) throw conflict();
    const files = await workspaceTask('projectGit', [binding, this.root, this.requireGrant(binding), workingTree], signal);
    signal.throwIfAborted();
    this.requireBinding(agent, binding);
    return new Map(files.map(([name, data]) => [name, Buffer.from(data)]));
  }

  async preview<T>(agent: string, revision: number, path: string, signal: AbortSignal,
    read: (file: ProjectPreview) => Promise<T>, action: 'read' | 'open' | 'diff' = 'read') {
    const binding = this.get(agent);
    if (!binding || binding.revision !== revision) throw conflict();
    const root = await workspaceTask('checkProjectPreview', [binding, this.root, this.requireGrant(binding), path], signal);
    return withProjectPreview(root, binding.identity, path, projectWorkerEnv(), signal, async file => {
      this.requireBinding(agent, binding);
      const result = await read(file);
      signal.throwIfAborted();
      this.requireBinding(agent, binding);
      this.audit('project-folder-view-' + action + ':' + agent);
      return result;
    });
  }

  readPreview(agent: string, revision: number, path: string, signal: AbortSignal) {
    return this.preview(agent, revision, path, signal, file => previewFile(path, file));
  }

  private fileScope(agent: string, binding: Binding) {
    return JSON.stringify([agent, binding.revision, binding.identity]);
  }

  private gitStatus(scope: string, root: string) {
    let cache = this.fileCaches.get(scope);
    if (cache) this.fileCaches.delete(scope);
    else cache = new ProjectGitCache(signal => projectGitStatus(root, signal));
    this.fileCaches.set(scope, cache);
    if (this.fileCaches.size > 24) {
      const oldest = [...this.fileCaches.keys()].find(key => key !== scope && !this.fileWatches.has(key));
      if (oldest) {
        this.fileCaches.get(oldest)?.close();
        this.fileCaches.delete(oldest);
      }
    }
    return cache.get();
  }

  async watchFiles(agent: string, revision: number, signal: AbortSignal, listener: ProjectFileListener) {
    const binding = this.get(agent);
    if (!binding || binding.revision !== revision) throw conflict();
    const root = await workspaceTask('checkProjectPreview', [binding, this.root, this.requireGrant(binding), ''], signal);
    signal.throwIfAborted();
    this.requireBinding(agent, binding);
    const scope = this.fileScope(agent, binding);
    let watch = this.fileWatches.get(scope);
    const invalidate = () => this.fileCaches.get(scope)?.invalidate();
    if (!watch) {
      try { watch = new ProjectFileWatch(root, invalidate, () => this.fileWatches.delete(scope)); }
      catch { throw new HttpError(503, 'unavailable'); }
      this.fileWatches.set(scope, watch);
    }
    this.fileCaches.get(scope)?.resumeWatching();
    return watch.add(listener);
  }

  async fileDiff(agent: string, revision: number, path: string, signal: AbortSignal) {
    const binding = this.get(agent);
    if (!binding || binding.revision !== revision) throw conflict();
    const root = await workspaceTask('checkProjectPreview', [binding, this.root, this.requireGrant(binding), path], signal);
    const status = await this.gitStatus(this.fileScope(agent, binding), root);
    signal.throwIfAborted();
    this.requireBinding(agent, binding);
    const parent = posix.dirname(path);
    const entry = status?.directories.get(pathKey(parent === '.' ? '' : parent))?.get(pathKey(path));
    if (!entry || entry.kind !== 'file') return { kind: 'unavailable' };
    const empty: DiffSide = { kind: 'text', text: '' };
    const before = entry.gitMark === 'A' || entry.gitMark === 'U' ? empty : await projectGitBase(root, status?.head, entry.path, signal);
    if (before.kind !== 'text') {
      signal.throwIfAborted();
      this.requireBinding(agent, binding);
      return before;
    }
    let after: DiffSide = empty;
    if (entry.gitMark !== 'D') {
      try {
        after = await this.preview(agent, revision, path, signal, async file => {
          if (file.bytes > projectDiffBytes) return { kind: 'large' };
          const data = await buffer(file.read(0, file.bytes));
          await file.complete();
          return diffSide(data);
        }, 'diff');
      } catch (error) {
        if (!(error instanceof HttpError) || error.status !== 404) throw error;
        after = { kind: 'unavailable' };
      }
    }
    signal.throwIfAborted();
    this.requireBinding(agent, binding);
    if (entry.gitMark === 'D') this.audit('project-folder-view-diff:' + agent);
    return after.kind === 'text' ? { kind: 'diff', before: before.text, after: after.text } : after;
  }

  async explore(agent: string, revision: number, input: ExplorerList, signal: AbortSignal) {
    const binding = this.get(agent);
    if (!binding || binding.revision !== revision) throw conflict();
    const scope = this.fileScope(agent, binding);
    const basic = { kind: 'directory' as const, truncated: false, entries: [] };
    let readError: HttpError | undefined;
    const result = await workspaceTask('exploreProjectFolder', [binding, this.root, this.requireGrant(binding), input], signal)
      .catch(error => {
        if (!(error instanceof HttpError) || error.status !== 404 || !input.path ||
            lstatSync(scopedPath(binding.path, input.path, 'project-preview'), { throwIfNoEntry: false })) throw error;
        readError = error;
        return basic;
      });
    signal.throwIfAborted();
    this.requireBinding(agent, binding);
    const git = await this.gitStatus(scope, binding.path);
    signal.throwIfAborted();
    this.requireBinding(agent, binding);
    const gitEntries = git?.directories.get(pathKey(input.path));
    if (readError && ![...gitEntries?.values() ?? []].some(entry => entry.removed)) throw readError;
    this.audit('project-folder-view-list:' + agent);
    const entries = new Map<string, ExplorerEntry>();
    for (const entry of result.entries) {
      if (input.hideNoise && explorerNoise.has(entry.name.toLowerCase())) continue;
      const path = input.path ? input.path + '/' + entry.name : entry.name;
      entries.set(pathKey(path), { ...entry, path });
    }
    const changes = this.db.prepare(`SELECT value ->> 'path' AS path, value ->> 'before' IS NULL AS added,
        value ->> 'after' IS NULL AS deleted, state FROM (
        SELECT files, state FROM assistant_project_changes
        WHERE agent_id=? AND binding_revision=? AND binding_identity=? AND state IN ('pending','applied')
        ORDER BY created_at DESC, rowid DESC LIMIT 50
      ), json_each(files)`).all(agent, binding.revision, binding.identity);
    const seen = new Set<string>();
    for (const change of changes) {
      const path = String(change.path);
      const parent = posix.dirname(path);
      if (pathKey(parent === '.' ? '' : parent) !== pathKey(input.path)) continue;
      const key = pathKey(path);
      if (seen.has(key)) continue;
      seen.add(key);
      const entry = entries.get(key);
      const name = posix.basename(path);
      if (entry?.kind === 'file') entry.marker = change.added ? 'new' : 'modified';
      else if (!entry && change.added && !change.deleted && change.state === 'pending' &&
          !(input.hideNoise && explorerNoise.has(name.toLowerCase()))) {
        entries.set(key, { name, path, kind: 'file', marker: 'new', pending: true });
      }
    }
    let truncated = result.truncated;
    for (const [key, { path, kind, gitMark, removed, visibleChange }] of gitEntries ?? []) {
      if (input.hideNoise && !visibleChange) continue;
      const entry = entries.get(key);
      if (entry?.kind === kind) entry.gitMark = gitMark;
      else if (!entry && removed) {
        if (entries.size < 2000) entries.set(key, { path, name: posix.basename(path), kind, gitMark, removed });
        else truncated = true;
      }
    }
    const sorted = [...entries.values()].sort((a, b) =>
      Number(b.kind === 'directory') - Number(a.kind === 'directory') || a.name.localeCompare(b.name));
    return { ...result, truncated, entries: sorted };
  }

  list(agent: string) {
    return (this.db.prepare('SELECT * FROM assistant_project_changes WHERE agent_id=? ORDER BY created_at DESC LIMIT 50')
      .all(agent) as Proposal[]).map(({ id, state, source, origin, created_at: createdAt, files }) =>
        ({ id, state, source, origin, createdAt, paths: (JSON.parse(files) as ProjectFile[]).map(({ path }) => path) }));
  }

  pendingHelperChanges(agent: string, sessionId: string) {
    const binding = this.get(agent);
    if (!binding) return [];
    const rows = this.db.prepare(`SELECT id, state, json_array_length(files) AS count, coalesce(json_extract(regeneration,'$.runId'),id) AS runId
      FROM assistant_project_changes
      WHERE agent_id=? AND binding_revision=? AND binding_identity=? AND source='helper' AND state IN ('pending','applying')
      AND json_extract(regeneration,'$.sessionId')=? ORDER BY created_at DESC, rowid DESC LIMIT 50`)
      .all(agent, binding.revision, binding.identity, sessionId) as { id: string; count: number; runId: string; state: State }[];
    return rows.map(({ state, ...row }) => ({ ...row, writable: binding.access === 'write', ...(state === 'applying' && { applying: true }) }));
  }

  private find(agent: string, id: string) {
    const row = this.db.prepare('SELECT * FROM assistant_project_changes WHERE agent_id=? AND id=?').get(agent, id) as Proposal | undefined;
    if (!row) throw missing();
    return row;
  }

  detail(agent: string, id: string) {
    const row = this.find(agent, id);
    const files = (JSON.parse(row.files) as ProjectFile[]).map(({ path, before, after }) => {
      const decode = (item: Image | null) => {
        if (!item) return null;
        const bytes = Buffer.from(item.content, 'base64');
        const side = diffSide(bytes);
        return side.kind === 'text' ? side.text :
          { bytes: bytes.length, sha256: item.sha256, ...(side.kind === 'encoding' && { encoding: true }) };
      };
      return { path, before: decode(before), after: decode(after) };
    });
    const binding = this.get(agent);
    const writable = binding?.access === 'write' && binding.revision === row.binding_revision && binding.identity === row.binding_identity;
    const regeneration = binding?.identity === row.binding_identity && row.regeneration
      ? JSON.parse(row.regeneration) as Regeneration : null;
    return { id, state: row.state, source: row.source, origin: row.origin, writable,
      currentBinding: binding?.identity === row.binding_identity, files, regeneration };
  }

  async stage(agent: string, id: string, source: Source, origin: Origin, proposed: readonly ChangeFile[], bindingRevision?: number,
    signal = AbortSignal.timeout(30_000), regeneration?: Regeneration, writer?: string) {
    const binding = this.get(agent);
    if (!binding || bindingRevision !== undefined && binding.revision !== bindingRevision) {
      throw conflict();
    }
    if (!proposed.length) throw invalid();
    proposed = proposed.filter(({ path }) => !reservedDocumentPath(path, binding.documentRoots));
    if (!proposed.length) return null;
    if (proposed.length > 48) throw invalid();
    const prior = this.db.prepare('SELECT * FROM assistant_project_changes WHERE agent_id=? AND id=?').get(agent, id) as Proposal | undefined;
    if (prior) {
      const files = JSON.parse(prior.files) as ProjectFile[];
      if (prior.source !== source || prior.origin !== origin || prior.binding_revision !== binding.revision ||
          prior.binding_identity !== binding.identity || files.length !== proposed.length ||
          proposed.some(({ path, before, after }, index) => path !== files[index].path ||
            before !== (files[index].before?.sha256 ?? null) || (after === null ? null : digest(after)) !== (files[index].after?.sha256 ?? null))) {
        throw conflict();
      }
      return this.detail(agent, id);
    }
    const files = await workspaceTask('projectProposal', [binding, this.root, this.requireGrant(binding), proposed], signal);
    signal.throwIfAborted();
    this.transaction(() => {
      this.requireBinding(agent, binding);
      this.db.prepare(`INSERT OR IGNORE INTO assistant_project_changes
        (id,agent_id,binding_revision,binding_identity,source,origin,state,files,created_at,regeneration) VALUES (?,?,?,?,?,?,?,?,?,?)`)
        .run(id, agent, binding.revision, binding.identity, source, origin, 'pending', JSON.stringify(files), Date.now(),
          regeneration ? JSON.stringify(regeneration) : null);
      const row = this.find(agent, id);
      if (row.files !== JSON.stringify(files) || row.source !== source || row.origin !== origin ||
          row.binding_revision !== binding.revision || row.binding_identity !== binding.identity) throw conflict();
      this.audit('project-change-staged:' + agent + ':' + id);
    });
    if (binding.access === 'write' && binding.mode === 'direct' && origin === 'local') await this.apply(agent, id, 'apply', signal, undefined, writer);
    return this.detail(agent, id);
  }

  async continueHelperDraft(agent: string, revision: number, drafts: readonly HelperDraft[], edits: readonly ChangeFile[], signal: AbortSignal,
    regeneration: Regeneration) {
    const binding = this.get(agent);
    if (!binding || binding.revision !== revision) throw conflict();
    const current = (draft: HelperDraft) => {
      this.requireBinding(agent, binding);
      const row = this.find(agent, draft.id);
      if (row.source !== 'helper' || row.origin !== 'local' || row.state !== 'pending' || row.binding_revision !== binding.revision ||
          row.binding_identity !== binding.identity || digest(Buffer.from(row.files)) !== draft.sha256) throw conflict();
      return row;
    };
    const changes = new Map<string, ChangeFile>();
    const overlays = new Map<string, ProjectFile>();
    for (const draft of drafts) {
      for (const file of JSON.parse(current(draft).files) as ProjectFile[]) {
        const { path, before, after } = file;
        const key = pathKey(path);
        if (changes.has(key)) continue;
        changes.set(key, { path, before: before?.sha256 ?? null, after: after && Buffer.from(after.content, 'base64') });
        overlays.set(key, file);
      }
    }
    for (const edit of edits) {
      const key = pathKey(edit.path);
      const overlay = overlays.get(key);
      if (overlay && edit.before !== (overlay.after?.sha256 ?? null)) throw conflict();
      changes.set(key, overlay ? { ...edit, path: overlay.path, before: overlay.before?.sha256 ?? null } : edit);
    }
    if (changes.size > 48) throw invalid();
    const files = (await workspaceTask('projectProposal', [binding, this.root, this.requireGrant(binding), [...changes.values()]], signal))
      .filter(({ before, after }) => (before?.sha256 ?? null) !== (after?.sha256 ?? null));
    signal.throwIfAborted();
    this.transaction(() => {
      for (const draft of drafts) current(draft);
      const [draft, ...merged] = drafts;
      if (files.length) this.db.prepare('UPDATE assistant_project_changes SET files=?, regeneration=? WHERE id=?')
        .run(JSON.stringify(files), JSON.stringify(regeneration), draft.id);
      const remove = this.db.prepare('DELETE FROM assistant_project_changes WHERE id=?');
      for (const { id } of files.length ? merged : drafts) remove.run(id);
      this.audit('project-helper-draft-updated:' + agent + ':' + draft.id);
    });
  }

  async apply(agent: string, id: string, action: 'apply' | 'revert', signal = AbortSignal.timeout(60_000), expectedRunId?: string,
    writer: string = randomUUID()) {
    return this.withWriter(agent, writer, signal, () => this.applyChange(agent, id, action, signal, expectedRunId));
  }

  private async applyChange(agent: string, id: string, action: 'apply' | 'revert', signal: AbortSignal, expectedRunId?: string) {
    const row = this.find(agent, id);
    if (expectedRunId) {
      const regeneration = row.regeneration && JSON.parse(row.regeneration) as Regeneration;
      const latest = regeneration && 'runId' in regeneration ? regeneration.runId ?? id : id;
      if (expectedRunId !== latest) throw conflict();
    }
    const binding = this.get(agent);
    const expected = action === 'apply' ? 'pending' : row.state === 'interrupted' ? 'interrupted' : 'applied';
    const finished = action === 'apply' ? 'applied' : 'reverted';
    if (row.state === finished) return this.detail(agent, id);
    if (!binding || binding.access !== 'write' || binding.revision !== row.binding_revision ||
        binding.identity !== row.binding_identity || row.state !== expected) throw conflict();
    const files = JSON.parse(row.files) as ProjectFile[];
    const running = action === 'apply' ? 'applying' : 'reverting';
    this.transaction(() => {
      this.requireBinding(agent, binding);
      if (this.applyingChange(binding.identity)) throw new HttpError(409, 'project-change-busy');
      if (!this.db.prepare('UPDATE assistant_project_changes SET state=? WHERE id=? AND state=?').run(running, id, expected).changes) throw conflict();
      this.audit('project-change-' + running + ':' + agent + ':' + id);
    });
    let next: State = expected;
    try {
      const remaining = await workspaceTask('prepareProjectEdit',
        [binding, this.root, this.requireGrant(binding), files, action, expected === 'interrupted'], signal);
      signal.throwIfAborted();
      next = 'interrupted';
      const state = await workspaceTask('writeProjectEdit', [binding, remaining, action], signal);
      next = state === 'written' ? finished : state === 'restored' ? expected : 'interrupted';
      if (next !== finished) { signal.throwIfAborted(); throw conflict(); }
    } finally {
      this.transaction(() => {
        this.db.prepare('UPDATE assistant_project_changes SET state=? WHERE id=? AND state=?').run(next, id, running);
        if (next === finished) this.audit('project-change-' + finished + ':' + agent + ':' + id);
      });
    }
    return this.detail(agent, id);
  }
}
