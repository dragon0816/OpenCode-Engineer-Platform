import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, closeSync, fstatSync, lstatSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { HttpError } from '../http/errors.ts';
import type { ProjectLocks } from './turn-routing.ts';
import type { RunRecord } from '../../../../packages/contracts/src/run.ts';
import { atRepo } from '../../../launcher/src/paths.ts';
import { blockedExternalName } from './external-sources.ts';
import { explorerNoise } from './project-file-git.ts';
import { archiveMonthPattern, cleanMemoryText, decisionBlock, decisions, emptyDocument, invalidMemory, markdownDocument, memoryConflict,
  memoryDate, memoryDiffPath, memoryHash, memoryJournalBytes, memoryJournalPath, memoryMetadataPath, memoryProjection, operationDocument, oversizedMemory, parseDocsOperation, parseTaskLine,
  progressSummary, projectDocumentDiff, projectMemoryLimits, safeMarkdown, sectionContent, sectionUpdate, taskLine, tasks, validateDocument,
  withinMemoryBytes, type DocsOperation, type MemoryChanges, type MemoryDiff, type MemoryRedact, type MemorySource, type MemorySummary } from './project-memory-format.ts';
import { defaultDocumentRoot, projectDocumentNames, reservedDocumentPath, validDocumentRoot, type ProjectDocumentName } from './project-document-paths.ts';
import { helpers } from './external-ledger.ts';

type Binding = { path: string; identity: string; revision: number; access: string };
type MemoryFolders = { get: (agent: string) => Binding | undefined; writers: ProjectLocks;
  documentRoots: (identity: string) => string[]; setDocumentRoot: (identity: string, root: string) => void };
type Capture = NonNullable<RunRecord['projectMemory']>;
type Read = { data: string | null; hash: string | null };
type MemoryFileResult = { data?: string | null; names?: string[]; issue?: 'size' | 'conflict' };
const unavailable = () => new HttpError(409, 'project-memory-unavailable');
const readOnly = () => new HttpError(409, 'project-memory-read-only');
const tracked = () => new HttpError(409, 'project-memory-tracked');
const utf8 = new TextDecoder('utf-8', { fatal: true });

/** Observe changes within a successful folder command while its existing project writer is still held. */
export async function projectCommandFingerprint(root: string, signal: AbortSignal) {
  // This is a bounded evidence sample. A command still runs if the folder is too large to sample reliably.
  const hash = createHash('sha256');
  const maxFiles = 2048, maxBytes = 16 * 1024 * 1024, maxFile = 512 * 1024;
  let files = 0, total = 0;
  const visit = async (folder: string, prefix: string): Promise<void> => {
    if (prefix.split('/').length > 16) throw unavailable();
    const entries = await readdir(folder, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      signal.throwIfAborted();
      const name = prefix + entry.name;
      if (explorerNoise.has(entry.name.toLowerCase()) || blockedExternalName.test(name)) continue;
      if (++files > maxFiles) throw unavailable();
      const path = join(folder, entry.name);
      if (entry.isDirectory() && await realpath(path) === path) await visit(path, name + '/');
      if (!entry.isFile()) continue;
      const stat = await lstat(path);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > maxFile || await realpath(path) !== path) continue;
      total += stat.size;
      if (total > maxBytes) throw unavailable();
      const handle = await open(path, 'r');
      try {
        const pinned = await handle.stat();
        if (pinned.ino !== stat.ino || pinned.dev !== stat.dev || pinned.size !== stat.size) throw unavailable();
        const data = Buffer.alloc(stat.size);
        if ((await handle.read(data, 0, data.length, 0)).bytesRead !== data.length) throw unavailable();
        hash.update(JSON.stringify([name, memoryHash(data)]));
      } finally { await handle.close(); }
    }
  };
  try { await visit(root, ''); return hash.digest('hex'); }
  catch { return undefined; }
}

function projectFile(binding: Binding, path: string, request: object): MemoryFileResult {
  const env = Object.fromEntries(['SystemRoot', 'WINDIR', 'PATH', 'TEMP', 'TMP', 'USERPROFILE', 'LOCALAPPDATA', 'ProgramData', 'APPDATA']
    .flatMap(key => process.env[key] ? [[key, process.env[key]]] : []));
  try {
    const directory = lstatSync(binding.path, { bigint: true });
    if (!directory.isDirectory() || [directory.dev, directory.ino, directory.birthtimeNs].join(':') !== binding.identity) throw unavailable();
    const output = execFileSync(process.env.OEP_PYTHON || 'python',
      ['-I', '-B', atRepo('workers/files/windows_project.py'), 'memory', binding.path, binding.identity, path], {
        env, windowsHide: true, input: JSON.stringify(request), encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'],
        maxBuffer: 2 * projectMemoryLimits.archiveFile,
      });
    return JSON.parse(output) as MemoryFileResult;
  } catch { throw unavailable(); }
}

function read(binding: Binding, path: string, maximum: number): Read {
  const result = projectFile(binding, path, { operation: 'read', maximum });
  if (result.issue === 'size') throw oversizedMemory();
  if (result.data === null) return { data: null, hash: null };
  const raw = Buffer.from(result.data!, 'base64');
  try { return { data: utf8.decode(raw), hash: memoryHash(raw) }; }
  catch { throw invalidMemory(); }
}

function write(binding: Binding, path: string, maximum: number, before: string | null, content: string) {
  if (Buffer.byteLength(content) > maximum) throw oversizedMemory();
  const result = projectFile(binding, path, { operation: 'write', maximum, before, data: Buffer.from(content).toString('base64') });
  if (result.issue === 'conflict') throw memoryConflict();
  if (result.issue === 'size') throw oversizedMemory();
}

function gitRoot(path: string) {
  for (let current = path;; current = dirname(current)) {
    if (lstatSync(join(current, '.git'), { throwIfNoEntry: false })) return current;
    if (dirname(current) === current) return;
  }
}

function gitExclusion(binding: Binding, docsRoot: string, install: boolean) {
  const root = gitRoot(binding.path);
  if (!root) return;
  const git = (process.env.PATH ?? '').split(delimiter).map(folder => folder.replace(/^"|"$/g, ''))
    .filter(isAbsolute).map(folder => join(folder, 'git.exe')).find(file => lstatSync(file, { throwIfNoEntry: false })?.isFile());
  if (!git) throw unavailable();
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^git_/i.test(name)));
  const call = (args: string[], input?: string) => execFileSync(git, ['-C', root, '--no-pager', '--no-optional-locks',
    '-c', 'core.fsmonitor=false', ...args], {
      env: { ...env, GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: '' }, windowsHide: true, encoding: 'utf8',
      input, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'ignore'], maxBuffer: 256 * 1024,
    });
  const project = relative(root, binding.path).split(sep).filter(Boolean).join('/');
  const local = (path: string) => project ? project + '/' + path : path;
  const paths = [...projectDocumentNames.map(name => local(`${docsRoot}/${name}.md`)), ...[memoryDiffPath, memoryMetadataPath, memoryJournalPath].map(local)];
  const history = local(docsRoot + '/history');
  try {
    // Include case variants from a case-sensitive index on a case-insensitive file system.
    const files = call(['ls-files', '-z', '--', ...[...paths, history].map(path => ':(icase,literal)' + path)]).split('\0');
    // An explicitly selected docs folder can contain the owner's tracked Markdown. Its history and OEP state stay local.
    const blocked = [...(docsRoot === 'docs' ? paths.slice(projectDocumentNames.length) : paths), history + '/'].map(path => path.toLowerCase());
    if (files.some(file => blocked.some(path => path.endsWith('/')
      ? file.toLowerCase().startsWith(path) || file.toLowerCase() === path.slice(0, -1) : file.toLowerCase() === path))) throw tracked();
    if (!install) return;
    const target = resolve(root, call(['rev-parse', '--path-format=absolute', '--git-path', 'info/exclude']).trim());
    const info = dirname(target);
    if (realpathSync.native(info).toLowerCase() !== info.toLowerCase()) throw unavailable();
    const escape = (path: string) => path.replace(/[\[\]*?\\ ]/g, '\\$&');
    const staging = [...new Set([local('.oep/staging-'), local(docsRoot + '/staging-')])];
    const patterns = [...paths, history + '/'].map(path => '/' + escape(path));
    patterns.push(...staging.map(path => '/' + escape(path) + '*.tmp'));
    const prior = lstatSync(target, { throwIfNoEntry: false });
    if (prior && (!prior.isFile() || prior.nlink !== 1 || prior.size > 256 * 1024)) throw unavailable();
    const fd = openSync(target, prior ? 'a+' : 'ax+');
    try {
      const pinned = fstatSync(fd);
      if (!pinned.isFile() || pinned.nlink !== 1 || pinned.size > 256 * 1024 || prior && pinned.ino !== prior.ino) throw unavailable();
      const existing = readFileSync(fd, 'utf8').split(/\r?\n/);
      const missing = patterns.filter(pattern => !existing.includes(pattern));
      if (missing.length) appendFileSync(fd, '\n' + missing.join('\n') + '\n');
    } finally { closeSync(fd); }
    const probes = [...paths, history + '/2000-01.md', ...staging.map(path => path + 'probe.tmp')];
    const ignored = new Set(call(['check-ignore', '--no-index', '-z', '--stdin'], probes.join('\0') + '\0').split('\0'));
    if (probes.some(path => !ignored.has(path))) throw unavailable();
  } catch (error) { if (error instanceof HttpError) throw error; throw unavailable(); }
}

type Receipt = { run: string; at: number; revision: string; changes: MemoryChanges };
type Metadata = { floor: number; receipts: Receipt[]; recent: MemorySummary[] };
type Snapshot = { name: ProjectDocumentName; markdown: string; hash: string | null; revision: string };
type DocumentWrite = { path: string; maximum: number; before: string | null; text: string };
type QueuedOperation = DocsOperation & { base: string };
const documentPath = (root: string, name: ProjectDocumentName) => `${root}/${name}.md`;
const historyPath = (root: string) => `${root}/history`;
const receiptRevision = () => memoryHash(randomUUID());
const repositoryRules = ['AGENTS.md', 'CLAUDE.md'] as const;

function replaceTask(markdown: string, row: ReturnType<typeof tasks>[number], compatible: boolean) {
  const lines = markdown.trimEnd().split('\n');
  const index = lines.findIndex(line => parseTaskLine(line, compatible)?.id === row.id);
  if (index < 0) lines.push(taskLine(row));
  else lines[index] = taskLine(row);
  return lines.join('\n') + '\n';
}

export class ProjectMemory {
  private readonly folders: MemoryFolders;
  private readonly redact: MemoryRedact;
  private readonly warnings = new Map<string, HttpError['detail']['code']>();

  constructor(folders: MemoryFolders, redact: MemoryRedact) {
    this.folders = folders;
    this.redact = redact;
  }

  private binding(agent: string, expected?: Pick<Capture, 'identity' | 'bindingRevision' | 'root'>) {
    const binding = this.folders.get(agent);
    if (!binding || expected && (binding.identity !== expected.identity || binding.revision !== expected.bindingRevision ||
        this.root(binding) !== expected.root)) throw unavailable();
    return binding;
  }

  private root(binding: Binding) { return this.folders.documentRoots(binding.identity)[0] ?? defaultDocumentRoot; }

  private load(binding: Binding, name: ProjectDocumentName): Snapshot {
    const root = this.root(binding);
    const path = documentPath(root, name);
    const { data, hash } = read(binding, path, projectMemoryLimits.file);
    const markdown = data === null ? emptyDocument(name) : validateDocument(name, data, this.redact, false, root === 'docs');
    return { name, hash, markdown, revision: memoryHash(JSON.stringify([binding.identity, binding.revision, path, hash])) };
  }

  private metadata(binding: Binding) {
    const { data, hash } = read(binding, memoryMetadataPath, projectMemoryLimits.file);
    try {
      const value = JSON.parse(data ?? '{"floor":0,"receipts":[],"recent":[]}') as Metadata;
      if (!Number.isSafeInteger(value.floor) || !Array.isArray(value.receipts) || value.receipts.length > projectMemoryLimits.receipts ||
          !Array.isArray(value.recent) || value.recent.length > projectMemoryLimits.sessions ||
          value.recent.some(row => !/^[a-f\d-]{36}$/.test(row?.session) || !/^[a-f\d-]{36}$/.test(row.run) ||
            !Number.isSafeInteger(row.at) || row.at <= 0 || row.at >= 8.64e15 || typeof row.text !== 'string') ||
          value.receipts.some(row => !/^[a-f\d-]{36}$/.test(row?.run) || !/^[a-f\d]{64}$/.test(row.revision) ||
            !Number.isSafeInteger(row.at) || !row.changes || typeof row.changes !== 'object')) throw invalidMemory();
      return { value, hash };
    } catch { throw invalidMemory(); }
  }

  read(agent: string, name: ProjectDocumentName = 'HANDOFF') {
    const binding = this.binding(agent);
    const root = this.root(binding);
    const { markdown, revision } = this.load(binding, name);
    let issue = binding.access !== 'write' ? 'project-memory-read-only' : undefined;
    try { gitExclusion(binding, root, false); }
    catch (error) { if (error instanceof HttpError) issue = error.detail.code; else throw error; }
    const items = name === 'TASKS' ? tasks(markdown, root === 'docs').filter(task => task.status !== 'done').reverse() : [];
    const sessions = this.metadata(binding).value.recent.map(({ text, session, at }) => ({ text: cleanMemoryText(text, this.redact), session, at }));
    const hasRequirements = root === 'docs' && lstatSync(join(binding.path, 'docs', 'REQUIREMENTS.md'), { throwIfNoEntry: false })?.isFile();
    return { root, name, revision, markdown, items, sessions, hasRequirements, ...(issue && { issue }), warning: this.warnings.get(binding.identity) };
  }

  noteWriteFailure(identity: string, error: unknown) {
    this.warnings.set(identity, error instanceof HttpError ? error.detail.code : 'project-memory-unavailable');
  }

  async configure(agent: string, revision: string, root: string, signal: AbortSignal) {
    if (!validDocumentRoot(root)) throw invalidMemory();
    const expected = this.binding(agent);
    const priorRoot = this.root(expected);
    return this.folders.writers.run(expected.identity, 'documents:' + randomUUID(), signal, () => {
      const binding = this.binding(agent, { identity: expected.identity, bindingRevision: expected.revision, root: priorRoot });
      if (binding.access !== 'write') throw readOnly();
      this.recover(binding);
      if (revision !== this.load(binding, 'HANDOFF').revision) throw memoryConflict();
      const path = join(binding.path, root);
      const info = lstatSync(path, { throwIfNoEntry: false });
      if (info && (!info.isDirectory() || realpathSync.native(path).toLowerCase() !== path.toLowerCase())) throw unavailable();
      gitExclusion(binding, root, true);
      this.folders.setDocumentRoot(binding.identity, root);
      return this.read(agent);
    });
  }

  capture(agent: string, first: boolean) {
    try {
      const binding = this.binding(agent);
      const root = this.root(binding);
      const capture: Capture = { identity: binding.identity, bindingRevision: binding.revision, root,
        evidence: { applied: 0, staged: 0, commands: 0 } };
      if (!first) return { capture, projection: '' };
      const load = (name: ProjectDocumentName) => {
        try { return this.load(binding, name).markdown; }
        catch { return emptyDocument(name); }
      };
      const docs = { HANDOFF: load('HANDOFF'), TASKS: load('TASKS'), DECISIONS: load('DECISIONS') };
      const rules = root === 'docs' ? repositoryRules.map(path => this.repositoryGuidance(binding, path)).filter(Boolean).join('\n') : '';
      const projection = memoryProjection(root, docs, rules);
      capture.delivered = memoryHash(JSON.stringify(docs));
      return { capture, projection };
    } catch { return; }
  }

  private repositoryGuidance(binding: Binding, path: (typeof repositoryRules)[number]) {
    try {
      const { data } = read(binding, path, projectMemoryLimits.file);
      const related = /\b(?:docs[\\/]|ARCHITECTURE\.md|DECISIONS\.md|TASKS\.md|PLAN\.md|HANDOFF\.md|REQUIREMENTS\.md|project docs|project documents|documentation)\b|專案文件|交接文件/i;
      const keep = safeMarkdown(data ?? '', this.redact).split(/(?=^#{1,4} )/m).flatMap(section => {
        const lines = section.split('\n');
        return related.test(lines[0]) ? lines : lines.filter(line => related.test(line));
      }).filter(Boolean).join('\n');
      return keep ? `${path}\n${withinMemoryBytes(keep, projectMemoryLimits.repositoryGuidance / repositoryRules.length - 16)}` : '';
    } catch { return ''; }
  }

  operation(agent: string, expected: Capture, input: Record<string, unknown>) {
    const binding = this.binding(agent, expected);
    if (binding.access !== 'write') throw readOnly();
    const operation = parseDocsOperation(input, this.redact);
    const snapshot = this.load(binding, operationDocument(operation));
    if (operation.action === 'requirements' && (expected.root !== 'docs' || !snapshot.hash)) throw unavailable();
    const { revision, markdown } = snapshot;
    if (operation.revision !== revision) throw memoryConflict();
    return { ...operation, base: this.operationBase(operation, markdown, expected.root === 'docs') };
  }

  private operationBase(operation: DocsOperation, markdown: string, compatible: boolean) {
    if (operation.action === 'task') return memoryHash(JSON.stringify(tasks(markdown, compatible).find(row => row.id === operation.id) ?? null));
    if (operation.action === 'decision') return memoryHash(JSON.stringify(decisions(markdown, compatible).find(row => row.id === operation.id) ?? null));
    if (operation.action === 'plan' || operation.action === 'requirements') return memoryHash(markdown);
    return memoryHash(sectionContent(markdown, operation.action === 'architecture' ? operation.section : operation.field));
  }

  private diffs(binding: Binding) {
    const { data, hash } = read(binding, memoryDiffPath, projectMemoryLimits.diffBytes);
    try {
      const items = JSON.parse(data ?? '[]') as MemoryDiff[];
      if (!Array.isArray(items)) return { items: [], hash };
      return { hash, items: items.filter(item => /^[a-f\d]{64}$/.test(item?.revision) && Array.isArray(item.files)).map(item => ({
        revision: item.revision, files: item.files.filter(file => projectDocumentNames.includes(file?.name) && typeof file.before === 'string' &&
          typeof file.after === 'string').map(file => ({ name: file.name, before: safeMarkdown(file.before, this.redact),
          after: safeMarkdown(file.after, this.redact), clipped: file.clipped === true })),
      })) };
    } catch { return { items: [], hash }; }
  }

  diff(agent: string, revision: string) {
    const binding = this.binding(agent);
    return this.diffs(binding).items.find(item => item.revision === revision) ?? null;
  }

  compare(agent: string, name: ProjectDocumentName, markdown: string) {
    const { markdown: before } = this.load(this.binding(agent), name);
    return projectDocumentDiff(name, before, safeMarkdown(markdown, this.redact), this.redact);
  }

  private archive(binding: Binding, name: string, entries: { id: string; text: string }[]) {
    if (!entries.length) return;
    const path = `${historyPath(this.root(binding))}/${name}`;
    const { data, hash } = read(binding, path, projectMemoryLimits.archiveFile);
    const known = new Set(data?.match(/<!-- oep-archive [a-f\d]{64} -->/g) ?? []);
    const append = entries.filter(({ id }) => !known.has(`<!-- oep-archive ${id} -->`))
      .map(({ id, text }) => `\n<!-- oep-archive ${id} -->\n${safeMarkdown(text, this.redact)}\n`).join('');
    if (append) write(binding, path, projectMemoryLimits.archiveFile, hash,
      (data === null ? `# Project history · ${name.slice(0, -3)}\n` : safeMarkdown(data, this.redact)) + append);
  }

  private compact(binding: Binding, name: ProjectDocumentName, markdown: string) {
    if (Buffer.byteLength(markdown) <= projectMemoryLimits.file) return markdown;
    const compatible = this.root(binding) === 'docs';
    const entries = name === 'TASKS' ? tasks(markdown, compatible).filter(row => row.date)
      .map(row => ({ date: row.date, text: taskLine(row), prune: row.status === 'done' })) :
      name === 'DECISIONS' ? decisions(markdown, compatible).map(row => ({ date: row.date, text: decisionBlock(row), prune: true })) : [];
    const keep = name === 'TASKS' ? projectMemoryLimits.completedTasks : projectMemoryLimits.decisionTitles;
    const eligible = entries.filter(row => row.prune).sort((a, b) => a.date.localeCompare(b.date)).slice(0, Math.max(0, entries.filter(row => row.prune).length - keep));
    const archived = new Map<string, { id: string; text: string }[]>();
    let bytes = Buffer.byteLength(markdown);
    const moved = new Set<(typeof entries)[number]>();
    for (const row of eligible) {
      if (bytes <= projectMemoryLimits.file) break;
      moved.add(row);
      bytes -= Buffer.byteLength(row.text) + (name === 'TASKS' ? 1 : 2);
      const file = name === 'TASKS' ? `${row.date.slice(0, 7)}.md` : `DECISIONS-${row.date.slice(0, 4)}.md`;
      const batch = archived.get(file) ?? [];
      batch.push({ id: memoryHash(row.text), text: row.text });
      archived.set(file, batch);
    }
    if (bytes > projectMemoryLimits.file) throw oversizedMemory();
    for (const [file, batch] of archived) this.archive(binding, file, batch);
    if (compatible) {
      let remaining = markdown;
      for (const row of moved) remaining = remaining.replace(row.text + '\n', '');
      return remaining;
    }
    return markdownDocument(name, entries.filter(row => !moved.has(row)).map(row => row.text).join(name === 'TASKS' ? '\n' : '\n\n'));
  }

  private recover(binding: Binding) {
    const journal = read(binding, memoryJournalPath, memoryJournalBytes);
    if (!journal.data) return journal.hash;
    const writes = JSON.parse(journal.data) as DocumentWrite[];
    const root = this.root(binding);
    const allowed = [memoryDiffPath, memoryMetadataPath, ...projectDocumentNames.map(name => documentPath(root, name))];
    if (!Array.isArray(writes) || writes.length > allowed.length || writes.some(file => !allowed.includes(file?.path) ||
        typeof file.text !== 'string' || safeMarkdown(file.text, this.redact) !== file.text ||
        file.maximum !== (file.path === memoryDiffPath ? projectMemoryLimits.diffBytes : projectMemoryLimits.file))) throw invalidMemory();
    const pending = writes.filter(file => {
      const { hash } = read(binding, file.path, file.maximum);
      if (hash === memoryHash(file.text)) return false;
      if (hash !== file.before) {
        write(binding, memoryJournalPath, memoryJournalBytes, journal.hash, '');
        throw memoryConflict();
      }
      return true;
    });
    if (pending.length) gitExclusion(binding, root, true);
    for (const file of pending) write(binding, file.path, file.maximum, file.before, file.text);
    write(binding, memoryJournalPath, memoryJournalBytes, journal.hash, '');
    return memoryHash('');
  }

  private commit(binding: Binding, edits: Map<Snapshot, string>, revision: string, journal: string | null, meta?: DocumentWrite) {
    const root = this.root(binding);
    const prepared = [...edits].filter(([before, after]) => before.markdown !== after)
      .map(([before, after]) => ({ before, after: this.compact(binding, before.name, after) }));
    const files = prepared.map(({ before, after }) => projectDocumentDiff(before.name, before.markdown, after, this.redact));
    if (!files.length && !meta) return;
    const diff = this.diffs(binding);
    const items = [{ revision, files }, ...diff.items].slice(0, projectMemoryLimits.diffs);
    const serialize = () => JSON.stringify(items);
    while (Buffer.byteLength(serialize()) > projectMemoryLimits.diffBytes && items.length > 1) items.pop();
    if (Buffer.byteLength(serialize()) > projectMemoryLimits.diffBytes) for (const file of files) {
      file.before = file.after = '';
      file.clipped = true;
    }
    const writes: DocumentWrite[] = prepared.map(({ before, after }) => ({ path: documentPath(root, before.name),
      maximum: projectMemoryLimits.file, before: before.hash, text: after }));
    writes.push({ path: memoryDiffPath, maximum: projectMemoryLimits.diffBytes, before: diff.hash, text: serialize() });
    if (meta) writes.push(meta);
    const transaction = JSON.stringify(writes);
    write(binding, memoryJournalPath, memoryJournalBytes, journal, transaction);
    for (const file of writes) write(binding, file.path, file.maximum, file.before, file.text);
    write(binding, memoryJournalPath, memoryJournalBytes, memoryHash(transaction), '');
    this.warnings.delete(binding.identity);
  }

  async save(agent: string, name: ProjectDocumentName, revision: string, markdown: string, signal: AbortSignal) {
    const expected = this.binding(agent);
    const root = this.root(expected);
    const compatible = root === 'docs';
    const draft = validateDocument(name, markdown, this.redact, true, compatible);
    return this.folders.writers.run(expected.identity, 'documents:' + randomUUID(), signal, () => {
      const binding = this.binding(agent, { identity: expected.identity, bindingRevision: expected.revision, root });
      if (binding.access !== 'write') throw readOnly();
      const journal = this.recover(binding);
      const before = this.load(binding, name);
      if (name === 'REQUIREMENTS' && (!compatible || !before.hash)) throw unavailable();
      if (revision !== before.revision) throw memoryConflict();
      if (before.markdown === draft) return this.read(agent, name);
      if (name === 'DECISIONS') {
        const prior = decisions(before.markdown, compatible), next = decisions(draft, compatible);
        if (prior.some((entry, index) => entry.id !== next[index]?.id || entry.date !== next[index]?.date)) throw invalidMemory();
        if (compatible && before.markdown.split('\n').filter(line => /^#{2,3} /.test(line)).length >
            draft.split('\n').filter(line => /^#{2,3} /.test(line)).length) throw invalidMemory();
      }
      if (name === 'TASKS') {
        const ids = new Set(tasks(draft, compatible).map(task => task.id));
        if (tasks(before.markdown, compatible).some(task => task.date && !ids.has(task.id))) throw invalidMemory();
      }
      gitExclusion(binding, root, true);
      this.commit(binding, new Map([[before, draft]]), receiptRevision(), journal);
      return this.read(agent, name);
    });
  }

  private operations(agent: string, binding: Binding, source: MemorySource, plan: QueuedOperation[], evidence: Capture['evidence']) {
    const compatible = this.root(binding) === 'docs';
    const edits = new Map<ProjectDocumentName, { before: Snapshot; markdown: string }>();
    const edit = (name: ProjectDocumentName) => {
      const existing = edits.get(name);
      if (existing) return existing;
      const before = this.load(binding, name);
      const loaded = { before, markdown: before.markdown };
      edits.set(name, loaded);
      return loaded;
    };
    const changes: MemoryChanges = {};
    for (const operation of plan) {
      const name = operationDocument(operation);
      const draft = edit(name);
      if (operation.revision !== draft.before.revision && operation.base !== this.operationBase(operation, draft.before.markdown, compatible)) continue;
      const date = memoryDate(source.at);
      if (operation.action === 'task') {
        if (operation.status === 'done' && !evidence.applied && !evidence.commands && !evidence.tests) continue;
        const prior = tasks(draft.markdown, compatible).find(row => row.id === operation.id);
        const text = withinMemoryBytes(operation.text, projectMemoryLimits.item - Buffer.byteLength(taskLine({
          ...operation, owner: agent, date, session: source.session, text: '',
        })));
        const task = { id: operation.id, status: operation.status, owner: agent, date, session: source.session, text };
        if (!text || prior?.status === task.status && prior.text === text) continue;
        draft.markdown = replaceTask(draft.markdown, task, compatible);
        changes.tasks = (changes.tasks ?? 0) + 1;
      } else if (operation.action === 'decision') {
        const rows = decisions(draft.markdown, compatible);
        if (rows.some(row => row.id === operation.id)) continue;
        draft.markdown = draft.markdown.trimEnd() + '\n\n' + decisionBlock({ ...operation, date }) + '\n';
        changes.decisions = (changes.decisions ?? 0) + 1;
      } else {
        const next = operation.action === 'plan' || operation.action === 'requirements' ?
          (compatible ? draft.markdown.split('\n', 1)[0] + '\n\n' + operation.markdown + '\n' : markdownDocument(name, operation.markdown)) :
          sectionUpdate(draft.markdown, operation.action === 'architecture' ? operation.section : operation.field, operation.markdown);
        if (next === draft.markdown) continue;
        draft.markdown = next;
        changes[operation.action] = true;
      }
    }
    if (evidence.staged) {
      const draft = edit('TASKS');
      const rows = tasks(draft.markdown, compatible);
      const id = 'review-' + source.run;
      if (!rows.some(row => row.id === id)) {
        draft.markdown = replaceTask(draft.markdown, { id, status: 'todo', owner: agent, date: memoryDate(source.at), session: source.session,
          text: 'Review the staged project changes in the source conversation.' }, compatible);
        changes.tasks = (changes.tasks ?? 0) + 1;
      }
    }
    return { changes, edits, edit };
  }

  async record(agent: string, session: string, run: RunRecord, signal: AbortSignal) {
    const captured = run.projectMemory;
    const helper = run.external && captured?.helperOutcome ? helpers[run.external.provider].name : undefined;
    if (!captured || !run.finishedAt || run.unsubmitted || run.state === 'indeterminate' ||
        !helper && (run.external || run.state !== 'verified')) return;
    const source = { session, run: run.id, at: run.finishedAt };
    const evidence = progressSummary(captured.evidence);
    const report = helper ? `${helper} ${captured.helperOutcome}.` + (evidence ? ' ' + evidence : '') : evidence;
    const plan = (captured.operations ?? []).flatMap(({ base, ...input }) => {
      try { return [{ ...parseDocsOperation(input, this.redact), base }]; }
      catch { return []; }
    });
    if (!report && !plan.length) return;
    const expected = this.binding(agent, captured);
    return this.folders.writers.run(expected.identity, 'documents:' + randomUUID(), signal, () => {
      const binding = this.binding(agent, captured);
      if (binding.access !== 'write') throw readOnly();
      const journal = this.recover(binding);
      const meta = this.metadata(binding);
      const receipt = meta.value.receipts.find(row => row.run === run.id);
      if (receipt) return receipt;
      if (source.at <= meta.value.floor) return;
      const { changes, edits, edit } = this.operations(agent, binding, source, plan, captured.evidence);
      const helperCompletedWork = captured.helperOutcome === 'completed' && run.state === 'verified' && captured.evidence.applied > 0;
      if (helper && (helperCompletedWork || captured.helperOutcome === 'failed')) {
        const draft = edit('TASKS');
        const compatible = captured.root === 'docs';
        const id = 'helper-' + run.id;
        if (!tasks(draft.markdown, compatible).some(row => row.id === id)) {
          draft.markdown = replaceTask(draft.markdown, { id, status: helperCompletedWork ? 'done' : 'blocked', owner: agent,
            date: memoryDate(source.at), session, text: report }, compatible);
          changes.tasks = (changes.tasks ?? 0) + 1;
        }
      }
      if (!report && !Object.keys(changes).length) return;
      const handoff = edit('HANDOFF');
      const summary = { ...source, text: withinMemoryBytes(report || 'Updated project documents.', projectMemoryLimits.summary) };
      const newer = meta.value.recent.find(row => row.session === session && row.at > source.at);
      meta.value.recent = [newer ?? summary, ...meta.value.recent.filter(row => row.session !== session)]
        .sort((a, b) => b.at - a.at).slice(0, projectMemoryLimits.sessions);
      const sessionLink = (row: MemorySummary) => `- ${memoryDate(row.at)} · ${row.text} [session ${row.session}; run ${row.run}]`;
      gitExclusion(binding, captured.root, true);
      this.archive(binding, memoryDate(source.at).slice(0, 7) + '.md', [{ id: memoryHash(run.id), text: sessionLink(summary) }]);
      handoff.markdown = sectionUpdate(handoff.markdown, 'Latest verification', sessionLink(meta.value.recent[0]));
      handoff.markdown = sectionUpdate(handoff.markdown, 'Recent sessions', meta.value.recent.map(sessionLink).join('\n'));
      changes.handoff = true;
      const entry = { run: run.id, at: source.at, revision: receiptRevision(), changes };
      meta.value.receipts.push(entry);
      meta.value.receipts.sort((a, b) => a.at - b.at);
      const removed = meta.value.receipts.splice(0, Math.max(0, meta.value.receipts.length - projectMemoryLimits.receipts));
      meta.value.floor = Math.max(meta.value.floor, removed.at(-1)?.at ?? 0);
      this.commit(binding, new Map([...edits.values()].map(({ before, markdown }) => [before, markdown])), entry.revision, journal,
        { path: memoryMetadataPath, maximum: projectMemoryLimits.file, before: meta.hash, text: JSON.stringify(meta.value) });
      return entry;
    });
  }

  canRead(agent: string, path: string) {
    const binding = this.folders.get(agent);
    return Boolean(binding && (reservedDocumentPath(path, this.folders.documentRoots(binding.identity)) ||
      this.root(binding) === 'docs' && repositoryRules.some(rule => rule === path)));
  }

  readReference(agent: string, path: string, query?: string, after = 0, expected?: Capture) {
    const binding = this.binding(agent, expected);
    if (this.root(binding) === 'docs' && repositoryRules.some(rule => rule === path)) {
      return { path, text: this.repositoryGuidance(binding, path as (typeof repositoryRules)[number]) };
    }
    const root = path.split('/')[0];
    if (!this.folders.documentRoots(binding.identity).includes(root)) throw invalidMemory();
    const document = projectDocumentNames.find(name => path === documentPath(root, name));
    if (document) {
      const current = root === this.root(binding);
      const { markdown, revision } = current ? this.load(binding, document) : {
        markdown: validateDocument(document, read(binding, path, projectMemoryLimits.file).data ?? emptyDocument(document), this.redact, false, root === 'docs'),
        revision: undefined,
      };
      const remaining = markdown.slice(after);
      const text = withinMemoryBytes(remaining, projectMemoryLimits.projection);
      return { path, revision, text, ...(text.length < remaining.length && { next: after + text.length }) };
    }
    const history = historyPath(root);
    const name = path.slice(history.length + 1);
    if (path !== history && (!path.startsWith(history + '/') || !archiveMonthPattern.test(name))) throw invalidMemory();
    const names = path === history ? projectFile(binding, path, { operation: 'list' }).names ?? [] : [name];
    if (!query && path === history) return { files: names.map(name => `${history}/${name}`) };
    const filter = query && cleanMemoryText(query, this.redact).toLowerCase();
    if (query && !filter) return { results: [] };
    const results: { path: string; text: string }[] = [];
    let remaining = projectMemoryLimits.projection, matches = 0;
    for (const name of names) {
      const file = `${history}/${name}`;
      const { data } = read(binding, file, projectMemoryLimits.archiveFile);
      if (!data) continue;
      const entries = data.split(/\n<!-- oep-archive [a-f\d]{64} -->\n/g).slice(1).reverse();
      for (const row of entries) {
        const text = safeMarkdown(row, this.redact).trim();
        if (!text || filter && !text.toLowerCase().includes(filter)) continue;
        if (matches++ < after) continue;
        const budget = remaining - Buffer.byteLength(file) - 8;
        if (results.length && Buffer.byteLength(text) > budget) return { results, next: matches - 1 };
        const clipped = withinMemoryBytes(text, budget);
        results.push({ path: file, text: clipped });
        remaining -= Buffer.byteLength(clipped) + Buffer.byteLength(file) + 8;
        if (clipped !== text) return { results, next: matches };
      }
    }
    return { results };
  }
}

