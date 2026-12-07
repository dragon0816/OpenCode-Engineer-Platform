import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { FileIdentity } from '../../../../packages/contracts/src/run.ts';
import { sha256 } from '../../../../packages/knowledge/src/snapshot.ts';
import { maxUpload, MiB, uuid } from './attachments.ts';
import { DelegationError, externalCopyUnsafe } from './delegation-ledger.ts';
import { checkedCopyPath, createExternalCopy, ensureCopyDirectory, externalCopyInputs, externalInputsFolder } from './external-copy.ts';
import { recoverGeminiKeyAuth } from './external-gemini-auth.ts';
import { helpers, type Snapshot } from './external-ledger.ts';
import { batchWorkspaceChecks, checkDirectory, sameFileMetadata } from './workspace.ts';
import { syncWorkspaceCopy, type CopyOperation, type OutputDirectory } from './workspace-write.ts';
import { reservedDocumentPath } from './project-document-paths.ts';

const decoder = new TextDecoder('utf8', { fatal: true });
const maxTreeBytes = 40 * MiB;
const maxExtraPaths = 256;
type FileIndex = Map<string, FileIdentity>;
type Staged = { work: OutputDirectory; inputs: OutputDirectory; prompt: string; baseline: FileIndex; pathCount: number; documentRoots?: string[] };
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

function workingDirectory(root: string, provider: Snapshot['provider'], session: string) {
  if (!uuid.test(session)) throw new DelegationError(externalCopyUnsafe);
  const agents = ensureCopyDirectory(root, 'agents');
  const target = ensureCopyDirectory(agents, helpers[provider].id);
  return ensureCopyDirectory(ensureCopyDirectory(target, 'external-sessions'), session);
}

export async function stageHelperTurn(root: string, snapshot: Snapshot, previous: WorkingCopy | undefined, check: () => void): Promise<Staged> {
  const { files, prompt } = desiredFiles(snapshot, check);
  const folders = directories(files.keys(), true);
  const pathCount = files.size + folders.size;
  const work = previous?.work ?? workingDirectory(root, snapshot.provider, snapshot.sessionId);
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
  const inputsRoot = join(work.root, externalInputsFolder);
  return { work, inputs: { root: inputsRoot, inode: existing.inputs ?? String(checkDirectory(inputsRoot).ino) },
    baseline: new Map([...files.keys()].map(path => [path, baseline.get(path)!])), pathCount, prompt, documentRoots: snapshot.manifest.project?.documentRoots };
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
  for (const path of [...[...project.index.keys()].sort(), ...removed]) {
    check();
    const before = staged.baseline.get(path);
    const after = project.index.get(path);
    if (inputPath(path)) {
      if (before && (!after || before.device !== after.device || before.inode !== after.inode || before.created !== after.created ||
          before.sha256 !== after.sha256)) throw new DelegationError(externalCopyUnsafe);
      continue;
    }
    if (before?.sha256 === after?.sha256) continue;
    const data = after ? project.changed.get(path)! : null;
    if (data) {
      if (data.includes(0)) throw new DelegationError(externalCopyUnsafe);
      decoder.decode(data);
      outputs.push({ kind: 'write', path: 'work/' + path, data });
    }
    changes.push({ path, before: before?.sha256 ?? null, after: after?.sha256 ?? null });
    proposed.push({ path, before: before?.sha256 ?? null, after: data });
  }
  if (!changes.length) return { index: project.index, changes, proposed };
  const copy = createExternalCopy(root, snapshot.id, snapshot.provider);
  const outputFolders = new Set(['work', ...directories(outputs.map(({ path }) => path))]);
  const manifest = Buffer.from(JSON.stringify(changes));
  syncWorkspaceCopy(copy.run, [
    ...[...outputFolders].map(path => ({ kind: 'mkdir', path }) as const),
    ...outputs,
    { kind: 'write', path: 'changed-files.json', data: manifest },
  ]);
  return { index: project.index, changes, proposed, copyDirectory: copy.run.root,
    manifestSha256: sha256(manifest) };
}
