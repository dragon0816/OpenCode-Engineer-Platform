import { lstatSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { sha256 } from '../../../../packages/knowledge/src/snapshot.ts';
import { maxUpload, MiB, uuid } from './attachments.ts';
import { DelegationError, externalCopyUnsafe } from './delegation-ledger.ts';
import { helpers, type Snapshot } from './external-ledger.ts';
import { checkDirectory, openWorkspaceFile, scopedPath } from './workspace.ts';
import { createWorkspaceOutput, writeWorkspaceFile, type OutputDirectory } from './workspace-write.ts';
import { reservedProjectMemoryPath } from './external-sources.ts';

type Entry = { path: string; sha256: string };
type Change = { path: string; before: string | null; after: string | null };
const maxFiles = 256;
const maxTreeBytes = 40 * MiB;
// Keep project startup files, credential material and executable policy out of the copy. Gemini CLI also loads
// environment variables from a .env file in the folder it runs in.
const blocked = /^(?:agents(?:\.override)?\.md|claude(?:\.local)?\.md|\.claude(?:\.|$)|\.cursor$|\.cursorrules$|\.gemini$|gemini\.md$|\.env$|\.?mcp\.json|auth\.json|config\.toml|hooks\.json|credentials(?:[._-]|$)|secrets(?:[._-]|$))|\.(?:pem|pfx|key)$/i;
const antigravityCustomization = /(?:^|\/)(?:\.agent[s]?|\.antigravity|\.gemini|agents(?:\.override)?\.md|gemini\.md)(?:\/|$)/i;
// What Copilot CLI would load from the folder it runs in: its home folder, custom instructions, agents, Skills (also in
// .agents and .claude, `copilot help skills`), hooks, prompts, extensions, MCP servers and repository settings
// (`copilot help config`). None of it reaches Copilot's copy.
const copilotCustomization = /(?:^|\/)(?:\.copilot|\.agents|\.github\/(?:copilot-instructions\.md|instructions|agents|skills|hooks|prompts|copilot|extensions|lsp\.json|mcp\.json))(?:\/|$)/i;
const helperCustomization = (path: string, provider?: Snapshot['provider']) =>
  provider === 'antigravity_cli' && antigravityCustomization.test(path) || provider === 'copilot_cli' && copilotCustomization.test(path);
const utf8 = new TextDecoder('utf-8', { fatal: true });
export const externalInputsFolder = 'oep-inputs';

export function externalCopyInputs(snapshot: Snapshot, check: () => void) {
  const bytes = Buffer.from(snapshot.content.buffer, snapshot.content.byteOffset, snapshot.content.byteLength);
  let offset = 0;
  const read = (entry: { bytes: number; sha256: string }) => {
    check();
    if (!Number.isSafeInteger(entry.bytes) || entry.bytes < 0 || entry.bytes > maxUpload || entry.bytes + offset > bytes.length) {
      throw new DelegationError('external-changed');
    }
    const data = bytes.subarray(offset, offset + entry.bytes);
    offset += entry.bytes;
    if (sha256(data) !== entry.sha256) throw new DelegationError('external-changed');
    return { data, sha256: entry.sha256 };
  };
  const task = utf8.decode(read(snapshot.manifest.task).data);
  const references: string[] = [];
  const files = [];
  for (const entry of snapshot.manifest.inputs) {
    const workspace = entry.kind === 'workspace';
    if (workspace && helperCustomization(entry.name, snapshot.provider)) {
      read(entry);
      if (entry.projection) read(entry.projection);
      continue;
    }
    if (reservedProjectMemoryPath.test(entry.name) || reservedProjectMemoryPath.test(entry.displayName ?? '') ||
        workspace && /^oep-inputs(?:\/|$)/i.test(entry.name)) throw new DelegationError(externalCopyUnsafe);
    files.push({ name: entry.name, workspace, ...read(entry) });
    if (!workspace) {
      const location = externalInputsFolder + '/' + entry.name;
      references.push(entry.displayName ? `${location} (${JSON.stringify(entry.displayName)})` : location);
    }
    if (entry.projection) {
      const name = entry.name + '.projection.txt';
      files.push({ name, workspace: false, ...read(entry.projection) });
      references.push(externalInputsFolder + '/' + name);
    }
  }
  if (offset !== bytes.length) throw new DelegationError('external-changed');
  const prompt = references.length ? task + '\n\nApproved reference files:\n' + references.join('\n') : task;
  return { files, prompt };
}

export function verifiedExternalChanges(directory: string, sha: string) {
  const file = openWorkspaceFile(directory, 'changed-files.json', maxUpload);
  if (file.identity.sha256 !== sha) throw new DelegationError('external-changed');
  return JSON.parse(utf8.decode(file.data)) as Change[];
}

export function verifiedExternalOutput(directory: string, sha: string, index: number) {
  const selection = verifiedExternalChanges(directory, sha)[index];
  return selection && readChangedFile(directory, selection);
}

function readChangedFile(directory: string, selection: Change) {
  if (!selection?.after) return;
  const work = scopedPath(directory, 'work');
  checkedCopyPath(work, selection.path);
  const file = openWorkspaceFile(work, selection.path, maxUpload);
  if (file.identity.sha256 !== selection.after) throw new DelegationError('external-changed', selection.path);
  return { name: selection.path.split('/').at(-1)!, ...file, sha256: selection.after };
}

/** Whether a relative path may be in a helper copy (see `blocked`): checkedCopyPath refuses the others. */
export function copyPathAllowed(path: string, provider?: Snapshot['provider']) {
  const parts = path.split('/');
  return !(reservedProjectMemoryPath.test(path) || helperCustomization(path, provider) ||
    parts.length > 16 || parts.some((part) => !part || part === '.' || part === '..' || part.length > 120 || blocked.test(part) ||
      /^staging-/i.test(part)));
}

export function checkedCopyPath(root: string, path: string, provider?: Snapshot['provider']) {
  const parts = path.split('/');
  if (reservedProjectMemoryPath.test(path) || helperCustomization(path, provider) ||
      parts.length > 16 || parts.some((part) => part.length > 120 || blocked.test(part) || /^staging-/i.test(part))) {
    throw new DelegationError(externalCopyUnsafe);
  }
  return scopedPath(root, path);
}

/**
 * A file OEP puts in a helper's edit area for one run and that is never a helper edit: the Codex helper's plugin Skills
 * (PROPOSAL_APPLICATIONS_AND_PLUGINS C.4.1), which Codex reads only from `.agents/skills` in its working folder.
 */
export type StagedHelperFile = { path: string; data: Uint8Array };
export const stagedSkillsFolder = '.agents/skills';
/**
 * The top-level folder of a Codex edit area that belongs to OEP: written again at every turn from the plugins enabled
 * then (removed when there are none), and never read as helper edits. The edit area refuses every name that starts with
 * a dot, so a Codex edit there used to fail the turn; it is now left out instead.
 */
export const stagedHelperRoot = '.agents';
export const reservesStagedRoot = (provider?: Snapshot['provider']) => provider === 'codex_cli';
/** Whether a top-level entry of the edit area is OEP's staged folder, which edit scans skip. */
export const stagedRootEntry = (name: string, provider?: Snapshot['provider']) =>
  reservesStagedRoot(provider) && name.toLowerCase() === stagedHelperRoot;

/**
 * Replaces OEP's staged folder of a Codex edit area with `files` (none: the folder is removed). The folder found there
 * must be a plain folder (never a link or junction the helper put there); its contents are removed without following links.
 * Called only when no helper process runs in the folder.
 */
export function replaceStagedHelperFiles(work: string, files: readonly StagedHelperFile[] | undefined, provider: Snapshot['provider']) {
  if (!reservesStagedRoot(provider)) {
    if (files?.length) throw new DelegationError(externalCopyUnsafe);
    return;
  }
  const target = join(work, stagedHelperRoot);
  const found = lstatSync(target, { throwIfNoEntry: false });
  if (found) {
    if (!found.isDirectory() || found.isSymbolicLink()) throw new DelegationError(externalCopyUnsafe);
    rmSync(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
  if (!files?.length) return;
  for (const { path, data } of files) {
    const rest = path.slice(stagedHelperRoot.length + 1);
    if (!path.toLowerCase().startsWith(stagedSkillsFolder + '/') || rest.split('/').length < 3 || !copyPathAllowed(path, provider)) {
      throw new DelegationError(externalCopyUnsafe);
    }
    const file = scopedPath(target, rest);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, data, { flag: 'wx' });
  }
}

/** A file OEP staged in the reserved folder, by its path in the edit area and its SHA-256. */
export type StagedHelperEntry = { path: string; sha256: string };
export const stagedEntries = (files: readonly StagedHelperFile[] | undefined): StagedHelperEntry[] =>
  (files ?? []).map(({ path, data }) => ({ path, sha256: sha256(data) }));

/**
 * The paths a helper wrote, changed or removed in OEP's reserved folder of a Codex edit area during a turn, compared with
 * what OEP staged there (`staged`). They are never helper edits and are replaced at the next turn, so the turn says they
 * were ignored. Links are listed, never followed; the folder is read only up to a bound, and at most `limit` paths return.
 */
export function stagedRootEdits(work: string, staged: readonly StagedHelperEntry[], limit = maxFiles) {
  const expected = new Map(staged.map(entry => [entry.path.toLowerCase(), entry]));
  const edits: string[] = [];
  const seen = new Set<string>();
  let visited = 0;
  const walk = (folder: string, relative: string, depth: number) => {
    for (const name of readdirSync(folder).sort()) {
      if (edits.length >= limit || ++visited > maxFiles * 2) return;
      const path = `${relative}/${name}`;
      const full = join(folder, name);
      const info = lstatSync(full, { throwIfNoEntry: false });
      if (!info) continue;
      if (info.isDirectory() && !info.isSymbolicLink()) {
        if (depth < 16) walk(full, path, depth + 1);
        else edits.push(path + '/');
        continue;
      }
      const entry = expected.get(path.toLowerCase());
      if (entry) seen.add(entry.path.toLowerCase());
      if (!entry || !info.isFile() || info.isSymbolicLink() || info.size > maxUpload || sha256(readFileSync(full)) !== entry.sha256) {
        edits.push(path);
      }
    }
  };
  const root = readdirSync(work).find(name => name.toLowerCase() === stagedHelperRoot);
  const info = root === undefined ? undefined : lstatSync(join(work, root), { throwIfNoEntry: false });
  if (root !== undefined && info) {
    if (info.isDirectory() && !info.isSymbolicLink()) walk(join(work, root), root, 1);
    else edits.push(root);
  }
  for (const { path } of staged) if (edits.length < limit && !seen.has(path.toLowerCase())) edits.push(path);
  return edits;
}

export function ensureCopyDirectory(parent: string | OutputDirectory, name: string) {
  const root = scopedPath(typeof parent === 'string' ? parent : parent.root, name);
  if (!lstatSync(root, { throwIfNoEntry: false })) {
    try { return createWorkspaceOutput(parent, name); }
    catch { /* Another OEP run may have created the directory. Verify it below. */ }
  }
  return { root, inode: String(checkDirectory(root).ino) };
}

function verifyDirectory({ root, inode }: OutputDirectory) {
  if (String(checkDirectory(root).ino) !== inode) throw new DelegationError(externalCopyUnsafe);
}

export function createExternalCopy(root: string, runId: string, provider: Snapshot['provider'], dedicatedRoot = false) {
  if (!uuid.test(runId)) throw new DelegationError(externalCopyUnsafe);
  if (dedicatedRoot) return new ExternalCopy(createWorkspaceOutput(root, runId), provider);
  const agents = ensureCopyDirectory(root, 'agents');
  const target = ensureCopyDirectory(agents, helpers[provider].id);
  const external = ensureCopyDirectory(target, 'external');
  return new ExternalCopy(createWorkspaceOutput(external, runId), provider);
}

function removeTree(folder: OutputDirectory, check: () => void) {
  verifyDirectory(folder);
  const entries: { path: string; folder?: OutputDirectory }[] = [];
  const inspect = (path: string, depth: number) => {
    check();
    if (entries.length >= maxFiles * 2 || depth > 16) throw new DelegationError(externalCopyUnsafe);
    const info = lstatSync(path);
    if (!info.isDirectory() && !info.isFile()) throw new DelegationError(externalCopyUnsafe);
    const directory = info.isDirectory() ? { root: path, inode: String(checkDirectory(path).ino) } : undefined;
    entries.push({ path, folder: directory });
    if (directory) for (const name of readdirSync(path)) inspect(scopedPath(path, name), depth + 1);
  };
  inspect(folder.root, 0);
  for (const { path, folder: directory } of entries.reverse()) {
    check();
    if (directory) { verifyDirectory(directory); rmdirSync(path); }
    else unlinkSync(path);
  }
}

export class ExternalCopy {
  readonly run: OutputDirectory;
  private readonly provider?: Snapshot['provider'];
  constructor(run: OutputDirectory, provider?: Snapshot['provider']) {
    this.run = run;
    this.provider = provider;
  }

  stage(snapshot: Snapshot, check: () => void, staged?: readonly StagedHelperFile[]) {
    verifyDirectory(this.run);
    const work = createWorkspaceOutput(this.run, 'work');
    const inputs = createWorkspaceOutput(work, externalInputsFolder);
    const scratch = createWorkspaceOutput(this.run, 'scratch');
    const folders = new Map([[work.root, work], [inputs.root, inputs]]);
    const paths = new Set<string>();
    const baseline: Entry[] = [];
    const fixedInputs = new Map<string, ReturnType<typeof writeWorkspaceFile>>();
    const put = (folder: OutputDirectory, path: string, data: Buffer) => {
      const target = checkedCopyPath(folder.root, path, this.provider);
      if (paths.has(target.toLowerCase())) throw new DelegationError(externalCopyUnsafe);
      paths.add(target.toLowerCase());
      const parts = path.split('/');
      const name = parts.pop()!;
      for (const part of parts) {
        const key = join(folder.root, part);
        if (!folders.has(key)) folders.set(key, createWorkspaceOutput(folder, part, true));
        folder = folders.get(key)!;
        verifyDirectory(folder);
      }
      return writeWorkspaceFile(folder, name, data, maxUpload, 'external-copy');
    };
    const { files, prompt } = externalCopyInputs(snapshot, check);
    for (const { name, workspace, data } of files) {
      check();
      if (workspace) baseline.push({ path: name, sha256: put(work, name, data).sha256 });
      else fixedInputs.set(name, put(inputs, name, data));
    }
    // OEP's own files for this run (the Codex helper's plugin Skills): never in the baseline, never collected.
    check();
    if (staged?.length) replaceStagedHelperFiles(work.root, staged, this.provider ?? snapshot.provider);
    const record = Buffer.from(JSON.stringify(baseline));
    const baselineIdentity = writeWorkspaceFile(this.run, 'baseline.json', record, maxUpload, 'copy');
    return { work, inputs, scratch, prompt, baseline, baselineIdentity, fixedInputs };
  }

  collect(copy: ReturnType<ExternalCopy['stage']>, check: () => void) {
    verifyDirectory(this.run);
    verifyDirectory(copy.work);
    verifyDirectory(copy.inputs);
    for (const [path, before] of copy.fixedInputs) {
      check();
      // The boundary may change Windows security metadata while mounting the read-only input tree.
      const { identity } = openWorkspaceFile(copy.inputs.root, path, maxUpload);
      if (identity.device !== before.device || identity.inode !== before.inode || identity.created !== before.created ||
          identity.bytes !== before.bytes || identity.sha256 !== before.sha256) throw new DelegationError(externalCopyUnsafe);
    }
    const baseline = openWorkspaceFile(this.run.root, 'baseline.json', maxUpload, copy.baselineIdentity);
    if (baseline.data.toString('utf8') !== JSON.stringify(copy.baseline)) throw new DelegationError(externalCopyUnsafe);
    const before = new Map(copy.baseline.map(({ path, sha256: hash }) => [path, hash]));
    const changes: Change[] = [];
    const seen = new Set<string>();
    let total = 0;
    const walk = (path = '') => {
      for (const name of readdirSync(path ? checkedCopyPath(copy.work.root, path) : copy.work.root).sort()) {
        check();
        if (!path && (name === externalInputsFolder || stagedRootEntry(name, this.provider))) continue;
        const relative = path ? `${path}/${name}` : name;
        const full = checkedCopyPath(copy.work.root, relative, this.provider);
        const key = relative.toLowerCase();
        if (seen.has(key) || seen.size >= maxFiles) throw new DelegationError('external-output-limit');
        seen.add(key);
        if (lstatSync(full).isDirectory()) { checkDirectory(full); walk(relative); continue; }
        const file = openWorkspaceFile(copy.work.root, relative, Math.min(maxUpload, maxTreeBytes - total));
        total += file.data.length;
        const prior = before.get(relative) ?? null;
        if (prior !== file.identity.sha256) {
          if (file.data.includes(0)) throw new DelegationError(externalCopyUnsafe);
          utf8.decode(file.data);
          changes.push({ path: relative, before: prior, after: file.identity.sha256 });
        }
        before.delete(relative);
      }
    };
    walk();
    for (const [path, hash] of before) changes.push({ path, before: hash, after: null });
    const manifest = Buffer.from(JSON.stringify(changes));
    check();
    const { sha256: manifestSha256 } = writeWorkspaceFile(this.run, 'changed-files.json', manifest, maxUpload, 'copy');
    return { count: changes.length, manifestSha256 };
  }

  discard(check: () => void) { removeTree(this.run, check); }
  clearScratch(scratch: OutputDirectory, check: () => void) { removeTree(scratch, check); }
}
