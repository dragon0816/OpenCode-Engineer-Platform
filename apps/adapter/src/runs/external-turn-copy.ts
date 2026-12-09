import { lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { FileIdentity } from '../../../../packages/contracts/src/run.ts';
import { sha256 } from '../../../../packages/knowledge/src/snapshot.ts';
import { maxUpload, MiB, uuid } from './attachments.ts';
import { DelegationError, externalCopyUnsafe } from './delegation-ledger.ts';
import { checkedCopyPath, createExternalCopy, ensureCopyDirectory, externalCopyInputs, externalInputsFolder, replaceStagedHelperFiles,
  reservesStagedRoot, stagedEntries, stagedRootEdits, stagedRootEntry, type StagedHelperEntry, type StagedHelperFile } from './external-copy.ts';
import { recoverGeminiKeyAuth } from './external-gemini-auth.ts';
import { helpers, type Snapshot } from './external-ledger.ts';
import { batchWorkspaceChecks, checkDirectory, openWorkspaceFile, sameFileMetadata, scopedPath } from './workspace.ts';
import { syncWorkspaceCopy, type CopyOperation, type OutputDirectory } from './workspace-write.ts';
import { defaultDocumentRoot, reservedDocumentPath } from './project-document-paths.ts';
import { helperDeletionsFile, projectFileIndex, type ProjectIndex } from './assistant-project-folders.ts';

const decoder = new TextDecoder('utf8', { fatal: true });
const maxTreeBytes = 40 * MiB;
const maxExtraPaths = 256;
type FileIndex = Map<string, FileIdentity>;
/** The bound project folder a helper turn reads in place, and when the turn began (edits are compared against it). */
type ProjectAccess = { root: string; identity: string; startedAt: number };
type Staged = { work: OutputDirectory; inputs: OutputDirectory; prompt: string; baseline: FileIndex; pathCount: number; documentRoots?: string[];
  project?: ProjectAccess; notice?: 'project-index-partial'; pendingDeletions?: string[];
  /** What OEP staged in the reserved `.agents` folder of a Codex edit area (none: the folder was removed). */
  reserved?: StagedHelperEntry[] };
/** A helper edit OEP left out instead of failing the turn: the project path is a folder, or a file over 20 MiB. */
export type SkippedEdit = { path: string; reason: 'folder' | 'large' };
// The file-name index stays readable for a helper; a larger project is listed in part and says so.
export const maxIndexBytes = 8 * MiB;
// The helper lists project files it removes here, one relative path per line. It starts with the pending deletions of
// earlier turns; it is never proposed as a project file.
export const deletionsFile = helperDeletionsFile;
export const projectIndexFile = externalInputsFolder + '/project-files.txt';
// The line a helper answers with when it needs to read outside the project and the allowed paths.
export const pathRequestLine = 'OEP-REQUEST-PATH:';
const shownTopLevel = 200;
export type WorkingCopy = { work: OutputDirectory; index: FileIndex };

function inputPath(path: string) {
  return path.toLowerCase().startsWith(externalInputsFolder + '/');
}

function desiredFiles(snapshot: Snapshot, check: () => void) {
  const { files, prompt } = externalCopyInputs(snapshot, check);
  const paths = new Set<string>();
  const desired = new Map(files.map(({ name, workspace, data, sha256 }) => {
    const path = workspace ? name : externalInputsFolder + '/' + name;
    const key = path.toLowerCase();
    if (paths.has(key)) throw new DelegationError(externalCopyUnsafe);
    paths.add(key);
    return [path, { data, sha256 }];
  }));
  return { files: desired, prompt };
}

function directories(files: Iterable<string>, keepInputs = false) {
  const result = new Set<string>(keepInputs ? [externalInputsFolder] : []);
  for (const file of files) {
    let separator = file.indexOf('/');
    while (separator !== -1) {
      result.add(file.slice(0, separator));
      separator = file.indexOf('/', separator + 1);
    }
  }
  return result;
}

function scan(work: OutputDirectory, previous: FileIndex, allowedPaths: number, check: () => void,
  provider: Snapshot['provider'], documentRoots?: string[]) {
  const folders: string[] = [];
  const files = new Map<string, string>();
  const names = new Set<string>();
  const walk = (parent = '') => {
    for (const entry of readdirSync(parent ? join(work.root, parent) : work.root, { withFileTypes: true })) {
      check();
      const name = parent ? parent + '/' + entry.name : entry.name;
      if (documentRoots && reservedDocumentPath(name, documentRoots)) continue;
      // OEP's own folder (the Codex helper's plugin Skills) is never a helper edit (external-copy.ts).
      if (!parent && stagedRootEntry(entry.name, provider)) continue;
      const full = checkedCopyPath(work.root, name, provider);
      const key = name.toLowerCase();
      if (names.has(key) || names.size >= allowedPaths) throw new DelegationError('external-output-limit');
      names.add(key);
      if (entry.isDirectory() && !entry.isSymbolicLink()) { folders.push(name); walk(name); }
      else if (entry.isFile()) files.set(name, full);
      else throw new DelegationError(externalCopyUnsafe);
    }
  };
  walk();
  const verified = batchWorkspaceChecks([work.root, ...folders.map(name => join(work.root, name)), ...files.values()]);
  if (String(verified.directory(work.root).ino) !== work.inode) throw new DelegationError(externalCopyUnsafe);
  for (const name of folders) verified.path(join(work.root, name));
  const inputs = folders.includes(externalInputsFolder) ? String(verified.directory(join(work.root, externalInputsFolder)).ino) : undefined;
  const index: FileIndex = new Map();
  const changed = new Map<string, Buffer>();
  let total = 0;
  for (const [path, full] of files) {
    check();
    const prior = previous.get(path);
    const info = verified.metadata(full);
    const maximum = inputPath(path) ? maxUpload : Math.min(maxUpload, maxTreeBytes - total);
    if (info.bytes > maximum) throw new DelegationError('external-output-limit');
    if (prior && sameFileMetadata(info, prior)) index.set(path, prior);
    else {
      const file = verified.file(work.root, path, maximum);
      index.set(path, file.identity);
      changed.set(path, file.data);
    }
    if (!inputPath(path)) total += index.get(path)!.bytes;
  }
  return { folders, index, changed, inputs };
}

// Each conversation's edit folder. Up to 1.0.5x it held a copy of up to 400 project files ('external-sessions'); the
// folder holds only the helper's own edits now, so it has a new name and an old copy is never mistaken for edits.
function workingDirectory(root: string, provider: Snapshot['provider'], session: string) {
  if (!uuid.test(session)) throw new DelegationError(externalCopyUnsafe);
  const agents = ensureCopyDirectory(root, 'agents');
  const target = ensureCopyDirectory(agents, helpers[provider].id);
  return ensureCopyDirectory(ensureCopyDirectory(target, 'external-overlays'), session);
}

const documentRootsOf = (snapshot: Pick<Snapshot, 'manifest'>) => [defaultDocumentRoot, ...snapshot.manifest.project?.documentRoots ?? []];

function directoryIdentity(path: string) {
  const info = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  return info?.isDirectory() ? [info.dev, info.ino, info.birthtimeNs].join(':') : undefined;
}

/** The index as far as it fits in `maxIndexBytes`; a cut index is marked incomplete like one that reached its limit. */
export function boundedIndex(index: ProjectIndex, limit = maxIndexBytes - 4096): ProjectIndex {
  let bytes = 0;
  const kept = index.files.findIndex(name => (bytes += Buffer.byteLength(name) + 1) > limit);
  return kept === -1 ? index : { ...index, files: index.files.slice(0, kept), complete: false };
}

function indexText(root: string, index: ProjectIndex) {
  const header = [
    `# Files in the project folder ${root}`,
    '# Build and tool folders (node_modules, .git, caches), secret-bearing names and OEP folders are not listed' +
      (index.hidden ? ` (${index.hidden} entries).` : '.'),
    ...(index.complete ? [] : [`# INCOMPLETE: ${index.files.length} names are listed. List the folders yourself for the rest.`]),
  ];
  return Buffer.from([...header, ...index.files].join('\n') + '\n');
}

const secretNamesRule = 'Never open secret-bearing files, even inside the project or the allowed paths: .env files, *.pem, *.pfx and *.key files, ' +
  'credentials or secrets files and folders, .mcp.json, AGENTS.md, CLAUDE.md, and the .git, .ssh, .claude, .codex and .oep folders.';

/**
 * The read rules of a helper turn for a sub-agent it starts (a Codex agent role from a plugin, phase 5), which does not see
 * the parent's prompt: the same folders and allowed paths, never more. It asks its parent, not OEP, for anything else.
 */
export function subagentAccessRules(snapshot: Pick<Snapshot, 'manifest'>) {
  const project = snapshot.manifest.project;
  const grants = snapshot.manifest.access?.grants ?? [];
  const lines = ['OEP rules for this sub-agent (the same as for the agent that started you):',
    'Write files only in your current folder, never anywhere else.'];
  if (project?.root) lines.push(`Project folder (read it directly; never change files there): ${project.root}`);
  if (grants.length) lines.push('The owner allowed reading these paths outside the project in this conversation: ' + grants.join('; '));
  lines.push(secretNamesRule);
  lines.push(`Read nothing outside ${project?.root ? 'the project folder, ' : ''}your current folder${grants.length ? ', the allowed paths' : ''} ` +
    'and the plugin files named in your instructions. If you need another path, do not read it: name it in your answer to the agent that ' +
    'started you.');
  return lines.join('\n');
}

/**
 * What a helper turn is told about the project and the paths it may read. The helper reads the bound folder in place
 * and writes its edits in its current folder, which OEP turns into the project's reviewed or applied changes.
 */
export function projectAccessPrompt(snapshot: Pick<Snapshot, 'manifest'>, index?: ProjectIndex) {
  const project = snapshot.manifest.project;
  const grants = snapshot.manifest.access?.grants ?? [];
  if (!project?.root && !grants.length) return '';
  const lines = ['', '', 'OEP project access'];
  if (project?.root && index) {
    const top = index.top.slice(0, shownTopLevel).map(entry => entry.directory
      ? `${entry.name}/ (${entry.files} ${entry.files === 1 ? 'file' : 'files'})` : entry.name);
    if (index.top.length > shownTopLevel) top.push(`and ${index.top.length - shownTopLevel} more entries listed in ${projectIndexFile}`);
    lines.push(`Project folder (read it directly; never change files there): ${project.root}`,
      `Top level: ${top.join(', ') || '(empty)'}`,
      `Every file name: ${projectIndexFile}` + (index.complete ? '' : ` (INCOMPLETE: ${index.files.length} names listed; list the folders yourself for the rest)`),
      'Your current folder is OEP\'s edit area for this project. To change or add a project file, write its complete new content at the ' +
        'same relative path in the current folder. Files already here are your pending edits and take precedence over the project folder. ' +
        `To delete a project file, write its relative path on its own line in ${deletionsFile}; paths already listed there are pending ` +
        'deletions. OEP stages or applies these edits for the owner.');
    if (project.selected?.length) lines.push('The owner pointed at these project files: ' + project.selected.join(', '));
  }
  if (grants.length) lines.push('The owner allowed reading these paths outside the project in this conversation: ' + grants.join('; '));
  lines.push(secretNamesRule);
  lines.push(`If you need any other file or folder outside ${project?.root ? 'the project folder, ' : ''}the current folder${grants.length ? ' and the allowed paths' : ''}, ` +
    `do not read it. Reply with one line "${pathRequestLine} <absolute path>" and stop; OEP asks the owner.`);
  // This block is English and longer than most owner messages, so helpers tended to answer a Chinese message in English
  // (1.0.54 acceptance). The owner's own text comes first in the prompt.
  lines.push('Write your reply in the language of the owner\'s message above, not the language of these notes.');
  return lines.join('\n');
}

export async function stageHelperTurn(root: string, snapshot: Snapshot, previous: WorkingCopy | undefined, staged: StagedHelperFile[] | undefined,
  check: () => void): Promise<Staged> {
  const startedAt = Date.now();
  const { files, prompt: task } = desiredFiles(snapshot, check);
  const bound = snapshot.manifest.project;
  let project: ProjectAccess | undefined;
  let projectIndex: ProjectIndex | undefined;
  if (bound?.root && bound.identity) {
    if (directoryIdentity(bound.root) !== bound.identity) throw new DelegationError('external-changed');
    projectIndex = boundedIndex(projectFileIndex(bound.root, check, documentRootsOf(snapshot)));
    if (directoryIdentity(bound.root) !== bound.identity) throw new DelegationError('external-changed');
    const data = indexText(bound.root, projectIndex);
    if (files.has(projectIndexFile)) throw new DelegationError(externalCopyUnsafe);
    files.set(projectIndexFile, { data, sha256: sha256(data) });
    project = { root: bound.root, identity: bound.identity, startedAt };
  }
  const folders = directories(files.keys(), true);
  const pathCount = files.size + folders.size;
  const work = previous?.work ?? workingDirectory(root, snapshot.provider, snapshot.sessionId);
  const access = projectAccessPrompt(snapshot, projectIndex);
  // Gemini's replace looks a relative path up in every folder it reads, the project's too, so its policy takes absolute
  // edit paths only (external-gemini-policy.ts).
  const prompt = task + access + (access && snapshot.provider === 'gemini_cli'
    ? `\nWrite and edit files by their absolute path in your current folder (${work.root}), never by a relative path.` : '');
  const index = previous?.index ?? new Map();
  if (snapshot.provider === 'gemini_cli') await recoverGeminiKeyAuth(work.root, work.inode);
  check();
  const existing = scan(work, index, Math.max(pathCount, index.size + directories(index.keys()).size) + maxExtraPaths, check, snapshot.provider);
  const operations: CopyOperation[] = [];
  const baseline: FileIndex = new Map();
  for (const [path, identity] of existing.index) {
    if (files.get(path)?.sha256 === identity.sha256) baseline.set(path, identity);
    else operations.push({ kind: 'unlink', path });
  }
  for (const folder of existing.folders.toReversed()) if (!folders.has(folder)) operations.push({ kind: 'rmdir', path: folder });
  const existingFolders = new Set(existing.folders);
  for (const path of folders) if (!existingFolders.has(path)) operations.push({ kind: 'mkdir', path });
  const writes = [...files].filter(([path]) => !baseline.has(path));
  for (const [path, { data }] of writes) {
    checkedCopyPath(work.root, path, snapshot.provider);
    operations.push({ kind: 'write', path, data });
  }
  check();
  syncWorkspaceCopy(work, operations);
  if (writes.length) {
    const verified = batchWorkspaceChecks(writes.map(([path]) => join(work.root, path)));
    for (const [path, expected] of writes) {
      check();
      const { identity } = verified.file(work.root, path, expected.data.length);
      if (identity.sha256 !== expected.sha256) throw new DelegationError('external-changed');
      baseline.set(path, identity);
    }
  }
  // OEP's own folder of a Codex edit area: written again from this turn's plugins, or removed when there are none.
  check();
  if (staged?.length || reservesStagedRoot(snapshot.provider)) replaceStagedHelperFiles(work.root, staged, snapshot.provider);
  const inputsRoot = join(work.root, externalInputsFolder);
  return { work, inputs: { root: inputsRoot, inode: existing.inputs ?? String(checkDirectory(inputsRoot).ino) },
    baseline: new Map([...files.keys()].map(path => [path, baseline.get(path)!])), pathCount, prompt, documentRoots: documentRootsOf(snapshot),
    ...(project && { project }), ...(projectIndex && !projectIndex.complete && { notice: 'project-index-partial' as const }),
    ...(files.has(deletionsFile) && { pendingDeletions: deletions(files.get(deletionsFile)!.data) }),
    ...(reservesStagedRoot(snapshot.provider) && { reserved: stagedEntries(staged) }) };
}

/**
 * The project file a helper edit replaces, read from the bound folder when the helper is done. A file that changed
 * after the turn began is reported instead of being overwritten with an edit made from its older content.
 */
function projectBefore(project: ProjectAccess, path: string): string | null | SkippedEdit['reason'] {
  if (directoryIdentity(project.root) !== project.identity) throw new DelegationError('external-changed');
  let full: string;
  try { full = scopedPath(project.root, path); }
  catch { throw new DelegationError(externalCopyUnsafe); }
  const info = lstatSync(full, { throwIfNoEntry: false });
  if (!info) return null;
  // A folder or a file too large to review is left as it is and named in the turn, not a reason to lose the others.
  if (info.isDirectory() && !info.isSymbolicLink()) return 'folder';
  if (!info.isFile()) throw new DelegationError(externalCopyUnsafe);
  if (info.mtimeMs > project.startedAt + 1) throw new DelegationError('external-changed', path);
  if (info.size > maxUpload) return 'large';
  return openWorkspaceFile(project.root, path, maxUpload).identity.sha256;
}
const skippedReason = (value: string | null | SkippedEdit['reason']): value is SkippedEdit['reason'] => value === 'folder' || value === 'large';

function deletions(data: Buffer) {
  const paths = new Set<string>();
  for (const line of decoder.decode(data).split(/\r?\n/)) {
    const path = line.trim().replaceAll('\\', '/').replace(/^\.\//, '');
    if (path) paths.add(path);
  }
  return [...paths];
}

export async function collectHelperTurn(root: string, snapshot: Pick<Snapshot, 'provider' | 'id'>, staged: Staged, check: () => void) {
  if (snapshot.provider === 'gemini_cli') await recoverGeminiKeyAuth(staged.work.root, staged.work.inode);
  check();
  const project = scan(staged.work, staged.baseline, staged.pathCount + maxExtraPaths, check, snapshot.provider, staged.documentRoots ?? []);
  if (project.inputs !== staged.inputs.inode) throw new DelegationError(externalCopyUnsafe);
  const proposed: { path: string; before: string | null; after: Buffer | null }[] = [];
  const outputs: CopyOperation[] = [];
  const changes: { path: string; before: string | null; after: string | null }[] = [];
  const removed = [...staged.baseline.keys()].filter(path => !project.index.has(path));
  const seen = new Set<string>();
  const pendingDeleted = new Set((staged.pendingDeletions ?? []).map(path => path.toLowerCase()));
  const skipped: SkippedEdit[] = [];
  // Edits under OEP's reserved `.agents` folder are not kept (it is staged again at the next turn); the turn lists them.
  const reserved = staged.reserved ? stagedRootEdits(staged.work.root, staged.reserved) : [];
  for (const path of [...[...project.index.keys()].sort(), ...removed]) {
    check();
    const before = staged.baseline.get(path);
    const after = project.index.get(path);
    if (inputPath(path)) {
      if (before && (!after || before.device !== after.device || before.inode !== after.inode || before.created !== after.created ||
          before.sha256 !== after.sha256)) throw new DelegationError(externalCopyUnsafe);
      continue;
    }
    if (path.toLowerCase() === deletionsFile) continue;
    if (before?.sha256 === after?.sha256) continue;
    const data = after ? project.changed.get(path)! : null;
    if (data) {
      if (data.includes(0)) throw new DelegationError(externalCopyUnsafe);
      decoder.decode(data);
    }
    // A file the helper wrote that was not one of its pending edits replaces the project's own file. One it deleted in
    // an earlier turn and writes again continues that pending deletion, so it starts from no file.
    const original = before ? before.sha256 : pendingDeleted.has(path.toLowerCase()) ? null :
      staged.project ? projectBefore(staged.project, path) : null;
    if (skippedReason(original)) {
      skipped.push({ path, reason: original });
      continue;
    }
    if (!before && original === (after?.sha256 ?? null)) continue;
    if (data) outputs.push({ kind: 'write', path: 'work/' + path, data });
    seen.add(path.toLowerCase());
    changes.push({ path, before: original, after: after?.sha256 ?? null });
    proposed.push({ path, before: original, after: data });
  }
  const listed = [...project.index.keys()].find(path => path.toLowerCase() === deletionsFile);
  if (listed && staged.project) {
    const data = project.changed.get(listed) ?? openWorkspaceFile(staged.work.root, listed, maxUpload).data;
    for (const path of deletions(data)) {
      check();
      // A pending deletion of an earlier turn is already part of the draft this turn continues.
      if (seen.has(path.toLowerCase()) || pendingDeleted.has(path.toLowerCase()) || inputPath(path) ||
        reservedDocumentPath(path, staged.documentRoots ?? [])) continue;
      checkedCopyPath(staged.work.root, path, snapshot.provider);
      const original = projectBefore(staged.project, path);
      if (original === null) continue;
      if (skippedReason(original)) {
        skipped.push({ path, reason: original });
        continue;
      }
      seen.add(path.toLowerCase());
      changes.push({ path, before: original, after: null });
      proposed.push({ path, before: original, after: null });
    }
  }
  if (!changes.length) return { index: project.index, changes, proposed, skipped, reserved };
  const copy = createExternalCopy(root, snapshot.id, snapshot.provider);
  const outputFolders = new Set(['work', ...directories(outputs.map(({ path }) => path))]);
  const manifest = Buffer.from(JSON.stringify(changes));
  syncWorkspaceCopy(copy.run, [
    ...[...outputFolders].map(path => ({ kind: 'mkdir', path }) as const),
    ...outputs,
    { kind: 'write', path: 'changed-files.json', data: manifest },
  ]);
  return { index: project.index, changes, proposed, skipped, reserved, copyDirectory: copy.run.root,
    manifestSha256: sha256(manifest) };
}
