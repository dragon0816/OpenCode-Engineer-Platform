import { createHash, randomUUID } from 'node:crypto';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { HttpError } from '../http/errors.ts';
import type { ProjectLocks } from './turn-routing.ts';
import type { RunRecord } from '../../../../packages/contracts/src/run.ts';
import { blockedExternalName } from './external-sources.ts';
import { explorerNoise } from './project-file-git.ts';
import { appendMarkdown, archiveMonthPattern, correctionHeading, documentEol, editedMarkdown, lineText, memoryLines, ownerContent, removedUnsafeContent, cleanMemoryText, decisionBlock, decisions, emptyDocument, invalidMemory, memoryConflict,
  memoryDate, memoryDiffPath, memoryHash, memoryJournalBytes, memoryJournalPath, memoryMetadataPath, memoryProjection, operationDocument, oversizedMemory, parseDocsOperation, parseTaskLine,
  memorySessionLine, progressSummary, projectDocumentDiff, projectMemoryLimits, safeMarkdown, sectionContent, sectionUpdate, taskLine, tasks,
  withinMemoryBytes, type DocsOperation, type MemoryChanges, type MemoryDiff, type MemoryRedact, type MemorySource, type MemorySummary } from './project-memory-format.ts';
import { defaultDocumentRoot, docsHistoryRoot, projectDocumentNames, reservedDocumentPath, validDocumentRoot, type ProjectDocumentName } from './project-document-paths.ts';
import { helpers } from './external-ledger.ts';

import { memoryTransaction, unavailable, type MemoryBinding as Binding, type MemoryTransaction } from './project-memory-transaction.ts';

type Project = Binding & { files: MemoryTransaction; root: string };
type MemoryFolders = { get: (agent: string) => Binding | undefined; writers: ProjectLocks;
  documentRoots: (identity: string) => string[]; setDocumentRoot: (identity: string, root: string) => void };
type Capture = NonNullable<RunRecord['projectMemory']>;
type Read = { data: string | null; hash: string | null; size?: number; version?: string; partial?: boolean };
const readOnly = () => new HttpError(409, 'project-memory-read-only');
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const missing = (error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; };
/** Observe changes within a successful folder command while its existing project writer is still held. */
export async function projectCommandFingerprint(root: string, signal: AbortSignal) {
  // This is a bounded evidence sample. A command still runs if the folder is too large to sample reliably.
  const hash = createHash('sha256');
  let files = 0, total = 0;
  const visit = async (folder: string, prefix: string): Promise<void> => {
    if (prefix.split('/').length > projectMemoryLimits.evidenceDepth) throw unavailable();
    const entries = await readdir(folder, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      signal.throwIfAborted();
      const name = prefix + entry.name;
      if (explorerNoise.has(entry.name.toLowerCase()) || blockedExternalName.test(name)) continue;
      if (++files > projectMemoryLimits.evidenceEntries) throw unavailable();
      const path = join(folder, entry.name);
      if (entry.isDirectory() && await realpath(path) === path) await visit(path, name + '/');
      if (!entry.isFile()) continue;
      const stat = await lstat(path);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > projectMemoryLimits.evidenceFileBytes || await realpath(path) !== path) continue;
      total += stat.size;
      if (total > projectMemoryLimits.evidenceBytes) throw unavailable();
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

async function read(binding: Project, path: string, maximum: number, partial?: object): Promise<Read> {
  const result = await binding.files.file(path, { operation: 'read', maximum, ...partial });
  if (result.issue === 'size') throw oversizedMemory();
  if (result.data === null) return { data: null, hash: null };
  if (typeof result.data !== 'string' || result.partial && typeof result.version !== 'string') throw unavailable();
  const raw = Buffer.from(result.data, 'base64');
  try {
    const data = result.partial ? raw.toString('utf8') : utf8.decode(raw);
    return { data, hash: result.partial ? memoryHash(result.version!) : memoryHash(raw), size: result.size, version: result.version, partial: result.partial };
  } catch { throw invalidMemory(); }
}

async function write(binding: Project, path: string, maximum: number, before: string | null, content: string,
  append?: { size: number; version: string }) {
  if (Buffer.byteLength(content) > maximum) throw oversizedMemory();
  const result = await binding.files.file(path, { operation: append ? 'append' : 'write', maximum,
    before: append?.version ?? before, size: append?.size, data: Buffer.from(content).toString('base64') });
  if (result.issue === 'conflict') throw memoryConflict();
  if (result.issue === 'size') throw oversizedMemory();
}

type Receipt = { run: string; at: number; revision: string; changes: MemoryChanges };
type Metadata = { floor: number; receipts: Receipt[]; recent: MemorySummary[] };
type Snapshot = { name: ProjectDocumentName; markdown: string; hash: string | null; revision: string; size?: number; version?: string;
  partial?: boolean; maximum?: number };
type DocumentWrite = { path: string; maximum: number; before: string | null; text: string };
type Append = { size: number; version: string };
type JournalWrite = (DocumentWrite & { append?: Append }) |
  (Omit<DocumentWrite, 'text'> & { patch: (string | [number, number])[]; after: string });
type Edit = { before: Snapshot; markdown: string; additions: string[] };
type QueuedOperation = DocsOperation & { base: string };
const documentPath = (root: string, name: ProjectDocumentName) => `${root}/${name}.md`;
const historyPath = (root: string) => `${root}/history`;
const receiptRevision = () => memoryHash(randomUUID());
const repositoryRules = ['AGENTS.md', 'CLAUDE.md'] as const;

function skipOperation(changes: MemoryChanges, limited = false) {
  changes.skipped = (changes.skipped ?? 0) + 1;
  if (limited) changes.limited = true;
}

function replaceTask(markdown: string, row: ReturnType<typeof tasks>[number]) {
  const lines = memoryLines(markdown);
  const index = lines.findLastIndex(line => parseTaskLine(lineText(line), true)?.id === row.id);
  if (index < 0) return appendMarkdown(markdown, taskLine(row));
  const line = lines[index];
  lines[index] = taskLine(row) + line.slice(lineText(line).length);
  return lines.join('');
}

function documentPatch(before: Snapshot, after: string): (string | [number, number])[] {
  const old = memoryLines(before.hash === null ? '' : before.markdown);
  const positions = new Map<string, number[]>();
  for (const [index, line] of old.entries()) {
    const matches = positions.get(line) ?? [];
    matches.push(index);
    positions.set(line, matches);
  }
  const patch: (string | [number, number])[] = [];
  const used = new Map<string, number>();
  const final = old.at(-1);
  for (const line of memoryLines(after)) {
    const matches = positions.get(line);
    const index = used.get(line) ?? 0;
    const source = matches?.[index];
    const last = patch.at(-1);
    if (source === undefined) {
      // An insertion after an unterminated owner line adds an ending without changing its original bytes.
      if (final && lineText(line) === final && line !== final) patch.push([old.length - 1, 1], line.slice(final.length));
      else if (typeof last === 'string') patch[patch.length - 1] = last + line;
      else patch.push(line);
    } else {
      used.set(line, index + 1);
      if (Array.isArray(last) && last[0] + last[1] === source) last[1]++;
      else patch.push([source, 1]);
    }
  }
  return patch;
}

function decisionSections(markdown: string) {
  const headings = [...markdown.matchAll(/^#{2,3} [^\r\n]*/gm)].filter(match => !correctionHeading.test(match[0]));
  return headings.map(({ 0: heading, index: start }, index) => {
    const typed = /^## (\d{4}-\d{2}-\d{2}) · ([\da-z_-]+) · /i.exec(heading);
    return { key: typed ? typed[1] + ' · ' + typed[2].toLowerCase() : heading,
      start, section: markdown.slice(start, headings[index + 1]?.index) };
  });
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

  hasBinding(agent: string, capture: Capture) {
    const binding = this.folders.get(agent);
    return Boolean(binding && binding.identity === capture.identity && binding.revision === capture.bindingRevision && this.root(binding) === capture.root);
  }

  private transaction<T>(binding: Binding, root: string, action: (project: Project) => Promise<T>, signal?: AbortSignal) {
    const hasDocsHistory = reservedDocumentPath(docsHistoryRoot, this.folders.documentRoots(binding.identity));
    return memoryTransaction(binding, files => action({ ...binding, files, root }), signal, hasDocsHistory);
  }

  private async load(binding: Project, name: ProjectDocumentName): Promise<Snapshot> {
    const path = documentPath(binding.root, name);
    const sample = name === 'TASKS' ? 'tasks' : name === 'DECISIONS' ? 'tail' : 'head';
    const { data, hash, size, version, partial } = await read(binding, path, projectMemoryLimits.file,
      binding.root === 'docs' || name === 'TASKS' ? { sample, scan: projectMemoryLimits.docsScan, item: projectMemoryLimits.item } : undefined);
    const markdown = data ?? emptyDocument(name);
    return { name, hash, markdown, size, version, partial, revision: memoryHash(JSON.stringify([binding.identity, binding.revision, path, hash])) };
  }

  private async quarantine(binding: Project, path: string) {
    await binding.files.git(binding.root, true);
    await binding.files.file(path, { operation: 'quarantine', stamp: Date.now() + '-' + randomUUID().replaceAll('-', '') });
    this.warnings.set(binding.identity, 'project-memory-recovered');
  }

  private async metadata(binding: Project, repair = false) {
    const empty: Metadata = { floor: 0, receipts: [], recent: [] };
    try {
      const { data, hash } = await read(binding, memoryMetadataPath, projectMemoryLimits.file);
      const value = JSON.parse(data ?? JSON.stringify(empty)) as Metadata;
      if (!value || !Number.isSafeInteger(value.floor) || value.floor < 0 || !Array.isArray(value.receipts) || value.receipts.length > projectMemoryLimits.receipts ||
          !Array.isArray(value.recent) || value.recent.length > projectMemoryLimits.sessions ||
          value.recent.some(row => !/^[a-f\d-]{36}$/.test(row?.session) || !/^[a-f\d-]{36}$/.test(row.run) ||
            !Number.isSafeInteger(row.at) || row.at <= 0 || row.at >= 8.64e15 || typeof row.text !== 'string' || cleanMemoryText(row.text, this.redact) !== row.text) ||
          value.receipts.some(row => !/^[a-f\d-]{36}$/.test(row?.run) || !/^[a-f\d]{64}$/.test(row.revision) ||
            !Number.isSafeInteger(row.at) || !row.changes || typeof row.changes !== 'object')) throw invalidMemory();
      return { value, hash };
    } catch (error) {
      if (!this.corrupt(error)) throw error;
      const snapshot = await this.load(binding, 'HANDOFF');
      const handoff = snapshot.partial ? (await read(binding, documentPath(binding.root, 'HANDOFF'), projectMemoryLimits.file,
        { sample: 'tail' })).data ?? snapshot.markdown : snapshot.markdown;
      const lines = snapshot.partial ? memoryLines(handoff).map(lineText).reverse() : sectionContent(handoff, 'Recent sessions', true).split('\n');
      const sessions = new Set<string>();
      const recent = lines.flatMap(line => {
        const match = /^- (\d{4}-\d{2}-\d{2}) · (.+) \[session ([a-f\d-]{36}); run ([a-f\d-]{36})\]$/.exec(line);
        const at = match ? Date.parse(match[1]) : NaN;
        if (!match || !Number.isFinite(at) || sessions.has(match[3])) return [];
        sessions.add(match[3]);
        return [{ at, text: cleanMemoryText(match[2], this.redact), session: match[3], run: match[4] }];
      }).slice(0, projectMemoryLimits.sessions);
      const value = { ...empty, recent };
      if (!repair) return { value, hash: null, corrupt: true };
      await this.quarantine(binding, memoryMetadataPath);
      const serialized = JSON.stringify(value);
      await write(binding, memoryMetadataPath, projectMemoryLimits.file, null, serialized);
      return { value, hash: memoryHash(serialized) };
    }
  }

  private corrupt(error: unknown) {
    return error instanceof SyntaxError || error instanceof HttpError &&
      ['project-memory-invalid', 'project-memory-size'].includes(error.detail.code);
  }

  async read(agent: string, name: ProjectDocumentName = 'HANDOFF') {
    const binding = this.binding(agent);
    const root = this.root(binding);
    const { view, needsRecovery } = await this.transaction(binding, root, async project => {
      const view = await this.readIn(project, name);
      let needsRecovery = false;
      if (!view.issue) try { needsRecovery = Boolean((await this.readJournal(project)).writes); }
      catch (error) { if (!this.corrupt(error)) throw error; needsRecovery = true; }
      return { view, needsRecovery };
    });
    if (view.issue || !view.corrupt && !needsRecovery) return this.present(binding, view);
    return this.folders.writers.run(binding.identity, 'documents:' + randomUUID(), new AbortController().signal, async () => {
      this.binding(agent, { identity: binding.identity, bindingRevision: binding.revision, root });
      return this.transaction(binding, root, async project => {
        await this.recover(project);
        await this.metadata(project, true);
        return this.present(binding, await this.readIn(project, name));
      });
    });
  }

  private async readIn(binding: Project, name: ProjectDocumentName) {
    const { root } = binding;
    const { markdown, revision, partial } = await this.load(binding, name);
    let issue: HttpError['detail']['code'] | undefined = binding.access !== 'write' ? 'project-memory-read-only' : undefined;
    try { await binding.files.git(root, false); }
    catch (error) { if (error instanceof HttpError) issue = error.detail.code; else throw error; }
    const items = name === 'TASKS' ? tasks(safeMarkdown(markdown, this.redact), true).filter(task => task.status !== 'done').reverse() : [];
    const metadata = await this.metadata(binding);
    const sessions = metadata.value.recent.map(({ text, session, at }) => ({ text: cleanMemoryText(text, this.redact), session, at }));
    const hasRequirements = root === 'docs' && Boolean((await lstat(join(binding.path, 'docs', 'REQUIREMENTS.md')).catch(missing))?.isFile());
    return { root, name, revision, markdown, items, sessions, hasRequirements, issue, partial: Boolean(partial), corrupt: metadata.corrupt };
  }

  private present(binding: Binding, { corrupt, ...view }: Awaited<ReturnType<ProjectMemory['readIn']>>) {
    const warning = this.warnings.get(binding.identity) ?? (corrupt ? 'project-memory-invalid' : undefined);
    if (warning === 'project-memory-recovered') this.warnings.delete(binding.identity);
    return { ...view, warning };
  }

  noteWriteFailure(identity: string, error: unknown) {
    const issue = error instanceof HttpError ? error.detail.code : 'project-memory-unavailable';
    this.warnings.set(identity, issue);
    return issue;
  }

  async configure(agent: string, revision: string, root: string, signal: AbortSignal) {
    if (!validDocumentRoot(root)) throw invalidMemory();
    const expected = this.binding(agent);
    const priorRoot = this.root(expected);
    return this.folders.writers.run(expected.identity, 'documents:' + randomUUID(), signal, async () => {
      const binding = this.binding(agent, { identity: expected.identity, bindingRevision: expected.revision, root: priorRoot });
      if (binding.access !== 'write') throw readOnly();
      return this.transaction(binding, priorRoot, async project => {
        await this.recover(project);
        if (revision !== (await this.load(project, 'HANDOFF')).revision) throw memoryConflict();
        const path = join(binding.path, root);
        const info = await lstat(path).catch(missing);
        if (info && (!info.isDirectory() || (await realpath(path)).toLowerCase() !== path.toLowerCase())) throw unavailable();
        await project.files.git(root, true);
        const view = await this.readIn({ ...project, root }, 'HANDOFF');
        this.folders.setDocumentRoot(binding.identity, root);
        return this.present(binding, view);
      }, signal);
    });
  }

  async capture(agent: string, first: boolean, signal?: AbortSignal) {
    try {
      const binding = this.binding(agent);
      const root = this.root(binding);
      const capture: Capture = { identity: binding.identity, bindingRevision: binding.revision, root,
        evidence: { applied: 0, staged: 0, commands: 0 } };
      if (!first) return { capture, projection: '' };
      return await this.transaction(binding, root, async project => {
        const load = async (name: ProjectDocumentName) => {
          try { return await this.load(project, name); }
          catch { return { markdown: emptyDocument(name), partial: false }; }
        };
        const handoff = await load('HANDOFF');
        const docs = { HANDOFF: safeMarkdown(handoff.markdown, this.redact), TASKS: safeMarkdown((await load('TASKS')).markdown, this.redact),
          DECISIONS: safeMarkdown((await load('DECISIONS')).markdown, this.redact) };
        const recent = handoff.partial ? (await this.metadata(project).catch(() => undefined))?.value.recent ?? [] : [];
        const rules = [];
        if (root === 'docs') for (const path of repositoryRules) rules.push(await this.repositoryGuidance(project, path));
        const projection = memoryProjection(root, docs, rules.filter(Boolean).join('\n'), recent);
        capture.delivered = memoryHash(JSON.stringify([docs, recent]));
        return { capture, projection };
      }, signal);
    } catch { return; }
  }

  private async repositoryGuidance(binding: Project, path: (typeof repositoryRules)[number]) {
    try {
      const { data } = await read(binding, path, projectMemoryLimits.file, { sample: 'head' });
      const related = /\b(?:docs[\\/]|ARCHITECTURE\.md|DECISIONS\.md|TASKS\.md|PLAN\.md|HANDOFF\.md|REQUIREMENTS\.md|project docs|project documents|documentation)\b|專案文件|交接文件/i;
      const keep = safeMarkdown(data ?? '', this.redact).split(/(?=^#{1,4} )/m).flatMap(section => {
        const lines = section.split('\n');
        return related.test(lines[0]) ? lines : lines.filter(line => related.test(line));
      }).filter(Boolean).join('\n');
      return keep ? `${path}\n${withinMemoryBytes(keep, projectMemoryLimits.repositoryGuidance / repositoryRules.length - 16)}` : '';
    } catch { return ''; }
  }

  async operation(agent: string, expected: Capture, input: Record<string, unknown>, signal?: AbortSignal) {
    const binding = this.binding(agent, expected);
    if (binding.access !== 'write') throw readOnly();
    const operation = parseDocsOperation(input, this.redact);
    return this.transaction(binding, expected.root, async project => {
      const snapshot = await this.load(project, operationDocument(operation));
      if (operation.action === 'requirements' && (expected.root !== 'docs' || !snapshot.hash)) throw unavailable();
      const { revision, markdown } = snapshot;
      if (operation.revision !== revision) throw memoryConflict();
      return { ...operation, base: this.operationBase(operation, markdown, expected.root === 'docs') };
    }, signal);
  }

  private operationBase(operation: DocsOperation, markdown: string, compatible: boolean) {
    if (operation.action === 'task') return memoryHash(JSON.stringify(tasks(markdown, true).find(row => row.id === operation.id) ?? null));
    if (operation.action === 'decision') return memoryHash(JSON.stringify(decisions(markdown, compatible).find(row => row.id === operation.id) ?? null));
    if (operation.action === 'plan' || operation.action === 'requirements') return memoryHash(markdown);
    return memoryHash(sectionContent(markdown, operation.action === 'architecture' ? operation.section : operation.field));
  }

  private async diffs(binding: Project) {
    const { data, hash } = await read(binding, memoryDiffPath, projectMemoryLimits.diffBytes);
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

  async diff(agent: string, revision: string) {
    const binding = this.binding(agent);
    return this.transaction(binding, this.root(binding), async project =>
      (await this.diffs(project)).items.find(item => item.revision === revision) ?? null);
  }

  async compare(agent: string, name: ProjectDocumentName, markdown: string) {
    const binding = this.binding(agent);
    return this.transaction(binding, this.root(binding), async project => {
      const { markdown: before } = await this.load(project, name);
      return projectDocumentDiff(name, before, markdown, this.redact);
    });
  }

  private async archive(binding: Project, name: string, entries: { id: string; text: string }[]) {
    if (!entries.length) return;
    const path = `${historyPath(binding.root)}/${name}`;
    const { data, hash } = await read(binding, path, projectMemoryLimits.archiveFile);
    const known = new Set(data?.match(/<!-- oep-archive [a-f\d]{64} -->/g) ?? []);
    const append = entries.filter(({ id }) => !known.has(`<!-- oep-archive ${id} -->`))
      .map(({ id, text }) => `\n<!-- oep-archive ${id} -->\n${safeMarkdown(text, this.redact)}\n`).join('');
    if (append) await write(binding, path, projectMemoryLimits.archiveFile, hash,
      (data === null ? `# Project history · ${name.slice(0, -3)}\n` : data) + append);
  }

  private async compact(binding: Project, before: Snapshot, markdown: string, manual: boolean) {
    if (Buffer.byteLength(markdown) <= projectMemoryLimits.file) return markdown;
    const { name } = before;
    const lines = memoryLines(markdown);
    const existing = new Set(decisionSections(before.markdown).map(entry => entry.key));
    const entries = name === 'TASKS' ? lines.flatMap(line => {
      const row = parseTaskLine(lineText(line));
      return row?.status === 'done' ? [{ date: row.date, text: line }] : [];
    }) : name === 'DECISIONS' && manual ? decisions(markdown, true).filter(row => !existing.has(row.date + ' · ' + row.id)).map(row => ({
      date: row.date, text: decisionBlock(row).replaceAll('\n', documentEol(markdown)),
    })) : [];
    const keep = name === 'TASKS' ? projectMemoryLimits.completedTasks : projectMemoryLimits.decisionTitles;
    const eligible = entries.filter(row => safeMarkdown(row.text, this.redact) === row.text.replace(/\r\n?/g, '\n'))
      .sort((a, b) => a.date.localeCompare(b.date)).slice(0, Math.max(0, entries.length - keep));
    const archived = new Map<string, { id: string; text: string }[]>();
    let bytes = Buffer.byteLength(markdown);
    let remaining = markdown;
    for (const row of eligible) {
      if (bytes <= projectMemoryLimits.file) break;
      remaining = remaining.replace(row.text, '');
      bytes = Buffer.byteLength(remaining);
      const file = name === 'TASKS' ? `${row.date.slice(0, 7)}.md` : `DECISIONS-${row.date.slice(0, 4)}.md`;
      const batch = archived.get(file) ?? [];
      batch.push({ id: memoryHash(row.text), text: row.text });
      archived.set(file, batch);
    }
    if (bytes > projectMemoryLimits.file) throw oversizedMemory();
    for (const [file, batch] of archived) await this.archive(binding, file, batch);
    return remaining;
  }

  private async readJournal(binding: Project) {
    const journal = await read(binding, memoryJournalPath, memoryJournalBytes);
    if (!journal.data) return { journal };
    const writes = JSON.parse(journal.data) as JournalWrite[];
    const documents = projectDocumentNames.map(name => documentPath(binding.root, name));
    const allowed = [memoryDiffPath, memoryMetadataPath, ...documents];
    if (!Array.isArray(writes) || writes.length > allowed.length || new Set(writes.map(file => file?.path)).size !== writes.length ||
        writes.some(file => !allowed.includes(file?.path) || file.before !== null && !/^[a-f\d]{64}$/.test(file.before) ||
          file.maximum !== (file.path === memoryDiffPath ? projectMemoryLimits.diffBytes : projectMemoryLimits.file) &&
            !(file.maximum === projectMemoryLimits.docsScan && file.path === 'docs/TASKS.md' && binding.root === 'docs' && 'patch' in file) ||
          ('patch' in file ? !documents.includes(file.path) || !/^[a-f\d]{64}$/.test(file.after) || !Array.isArray(file.patch) ||
            file.patch.some(part => typeof part !== 'string' && !(Array.isArray(part) && part.length === 2 && part.every(n => Number.isSafeInteger(n) && n >= 0))) :
            !this.safeJournalText(file.text) || (file.append !== undefined && (binding.root !== 'docs' || !documents.includes(file.path) ||
              !/^\d+:\d+:\d+:\d+$/.test(file.append.version) || !Number.isSafeInteger(file.append.size) || file.append.size < 0))))) throw invalidMemory();
    return { journal, writes };
  }

  private safeJournalText(text: unknown) {
    return typeof text === 'string' && safeMarkdown(text, this.redact) === text.replace(/\r\n?/g, '\n');
  }

  private async recover(binding: Project) {
    let recovered: Awaited<ReturnType<ProjectMemory['readJournal']>>;
    try { recovered = await this.readJournal(binding); }
    catch (error) {
      if (!this.corrupt(error)) throw error;
      await this.quarantine(binding, memoryJournalPath);
      return null;
    }
    const { journal, writes } = recovered;
    if (!writes) return journal.hash;
    try {
      await this.applyJournal(binding, writes);
    } catch (error) {
      if (this.corrupt(error)) {
        await this.quarantine(binding, memoryJournalPath);
        return null;
      }
      if (!(error instanceof HttpError && error.detail.code === 'project-memory-conflict')) throw error;
      await this.quarantine(binding, memoryJournalPath);
      throw error;
    }
    await write(binding, memoryJournalPath, memoryJournalBytes, journal.hash, '');
    if (this.warnings.get(binding.identity) === 'project-memory-unavailable') this.warnings.delete(binding.identity);
    return memoryHash('');
  }

  private async applyJournal(binding: Project, writes: JournalWrite[]) {
    await binding.files.git(binding.root, true);
    // Verify all replacement bases before replaying any of them.
    const pending: (DocumentWrite & { append?: Append })[] = [];
    for (const file of writes) {
      if ('text' in file && file.append) { pending.push(file); continue; }
      const { data, hash } = await read(binding, file.path, file.maximum);
      if (hash === ('patch' in file ? file.after : memoryHash(file.text))) continue;
      if (hash !== file.before) throw memoryConflict();
      if ('patch' in file) {
        const lines = memoryLines(data ?? '');
        const last = lines.at(-1);
        const text = file.patch.map(part => {
          if (Array.isArray(part)) return lines.slice(part[0], part[0] + part[1]).join('');
          if (this.safeJournalText(part)) return part;
          // Older journals included the final owner line in the literal where they first added its newline.
          const added = last && last === lineText(last) && part.startsWith(last) ? part.slice(last.length) : '';
          if (!/^[\r\n]/.test(added) || !this.safeJournalText(added)) throw invalidMemory();
          return part;
        }).join('');
        if (memoryHash(text) !== file.after) throw invalidMemory();
        pending.push({ ...file, text });
      } else pending.push(file);
    }
    for (const file of pending) await write(binding, file.path, file.maximum, file.before, file.text, file.append);
  }

  private async commit(binding: Project, edits: Edit[], revision: string, journal: string | null, meta?: DocumentWrite, manual = false,
    changes: MemoryChanges = {}) {
    const prepared: { before: Snapshot; after: string; write: JournalWrite }[] = [];
    for (const { before, markdown, additions } of edits) {
      if (before.markdown === markdown) continue;
      const path = documentPath(binding.root, before.name);
      const maximum = before.maximum ?? projectMemoryLimits.file;
      const base = { path, maximum, before: before.hash };
      if (removedUnsafeContent(before.markdown, markdown, this.redact)) throw ownerContent();
      if (binding.root === 'docs' && (before.partial || Buffer.byteLength(markdown) > maximum) && before.version && additions.length) {
        const text = documentEol(before.markdown).repeat(2) + additions.join('\n\n').replaceAll('\n', documentEol(before.markdown)) +
          documentEol(before.markdown);
        this.prepareAppend(binding, prepared, before, { ...base, maximum: projectMemoryLimits.file }, text, changes);
        continue;
      }
      try {
        if (before.partial) throw oversizedMemory();
        const after = binding.root === 'docs' ? markdown : await this.compact(binding, before, markdown, manual);
        if (Buffer.byteLength(after) > maximum) throw oversizedMemory();
        prepared.push({ before, after, write: { ...base, patch: documentPatch(before, after), after: memoryHash(after) } });
      } catch (error) {
        if (manual || !(error instanceof HttpError && error.detail.code === 'project-memory-size') || before.name === 'HANDOFF') throw error;
        if (binding.root === '.oep' && before.name === 'TASKS' && !before.partial) {
          let after = before.markdown, skipped = 0;
          for (const line of additions) {
            const row = parseTaskLine(line);
            const next = row ? replaceTask(after, row) : after;
            if (next === after || Buffer.byteLength(next) > maximum) skipped++;
            else after = next;
          }
          if (after !== before.markdown) {
            prepared.push({ before, after, write: { ...base, patch: documentPatch(before, after), after: memoryHash(after) } });
            changes.tasks = (changes.tasks ?? 0) - skipped;
            if (skipped) changes.skipped = (changes.skipped ?? 0) + skipped;
            changes.limited = true;
            this.warnings.set(binding.identity, 'project-memory-size');
            continue;
          }
        }
        this.skipSized(binding, before.name, changes);
      }
    }
    const files = prepared.map(({ before, after }) => projectDocumentDiff(before.name, before.markdown, after, this.redact));
    if (!files.length && !meta) return;
    const diff = await this.diffs(binding);
    const items = [{ revision, files }, ...diff.items].slice(0, projectMemoryLimits.diffs);
    const serialize = () => JSON.stringify(items);
    while (Buffer.byteLength(serialize()) > projectMemoryLimits.diffBytes && items.length > 1) items.pop();
    if (Buffer.byteLength(serialize()) > projectMemoryLimits.diffBytes) for (const file of files) {
      file.before = file.after = '';
      file.clipped = true;
    }
    const writes = prepared.map(item => item.write);
    writes.push({ path: memoryDiffPath, maximum: projectMemoryLimits.diffBytes, before: diff.hash, text: serialize() });
    if (meta) {
      // Preparing writes can add or remove counts with size pressure. Persist the final receipt.
      const value = JSON.parse(meta.text) as Metadata;
      const receipt = value.receipts.find(row => row.revision === revision);
      if (receipt) receipt.changes = changes;
      writes.push({ ...meta, text: JSON.stringify(value) });
    }
    const transaction = JSON.stringify(writes);
    await binding.files.git(binding.root, true);
    await write(binding, memoryJournalPath, memoryJournalBytes, journal, transaction);
    await this.applyJournal(binding, writes);
    await write(binding, memoryJournalPath, memoryJournalBytes, memoryHash(transaction), '');
    const warning = this.warnings.get(binding.identity);
    if (!changes.limited && warning !== 'project-memory-recovered') this.warnings.delete(binding.identity);
  }

  private prepareAppend(binding: Project, prepared: { before: Snapshot; after: string; write: JournalWrite }[], before: Snapshot,
    base: Pick<DocumentWrite, 'path' | 'maximum' | 'before'>, text: string, changes: MemoryChanges) {
    if (Buffer.byteLength(text) > base.maximum) {
      this.skipSized(binding, before.name, changes);
      return;
    }
    changes.limited = true;
    if (this.warnings.get(binding.identity) !== 'project-memory-recovered') this.warnings.set(binding.identity, 'project-memory-appended');
    prepared.push({ before, after: before.markdown + text, write: { ...base, text, append: { size: before.size!, version: before.version! } } });
  }

  private skipSized(binding: Project, name: ProjectDocumentName, changes: MemoryChanges) {
    const key = name.toLowerCase() as keyof MemoryChanges;
    const count = changes[key];
    if (count) changes.skipped = (changes.skipped ?? 0) + (typeof count === 'number' ? count : 1);
    delete changes[key];
    changes.limited = true;
    if (this.warnings.get(binding.identity) !== 'project-memory-recovered') this.warnings.set(binding.identity, 'project-memory-size');
  }

  async save(agent: string, name: ProjectDocumentName, revision: string, markdown: string, signal: AbortSignal) {
    const expected = this.binding(agent);
    const root = this.root(expected);
    const compatible = root === 'docs';
    if (Buffer.byteLength(markdown) > projectMemoryLimits.file * (name === 'TASKS' || name === 'DECISIONS' ? 2 : 1)) throw oversizedMemory();
    return this.folders.writers.run(expected.identity, 'documents:' + randomUUID(), signal, async () => {
      const binding = this.binding(agent, { identity: expected.identity, bindingRevision: expected.revision, root });
      if (binding.access !== 'write') throw readOnly();
      return this.transaction(binding, root, async project => {
        const journal = await this.recover(project);
        await this.metadata(project, true);
        const before = await this.load(project, name);
        if (name === 'REQUIREMENTS' && (!compatible || !before.hash)) throw unavailable();
        if (revision !== before.revision) throw memoryConflict();
        if (before.partial) throw oversizedMemory();
        let draft = editedMarkdown(before.markdown, markdown, this.redact);
        if (!compatible && lineText(memoryLines(draft)[0] ?? '') !== lineText(memoryLines(emptyDocument(name))[0] ?? '')) throw invalidMemory();
        if (name === 'DECISIONS') {
          const prior = decisionSections(before.markdown), next = decisionSections(draft);
          if (prior.some((entry, index) => entry.key !== next[index]?.key)) throw invalidMemory();
          draft = draft.slice(0, next[0]?.start ?? draft.length) + next.map(({ section }, index) => {
            const original = prior[index]?.section;
            if (original === undefined) return section;
            if (original.trimEnd() === section.trimEnd()) return original;
            const note = safeMarkdown(section.trimEnd().replace(/^#{2,3} /, ''), this.redact)
              .split('\n').map(line => `> ${line}`.trimEnd()).join('\n');
            return appendMarkdown(original, `### ${memoryDate(Date.now())} · 修正 / Correction\n\n${note}`) + documentEol(original);
          }).join('');
        }
        if (name === 'TASKS') {
          const ids = new Set(tasks(draft, compatible).map(task => task.id));
          if (tasks(before.markdown, true).some(task => task.date && !ids.has(task.id))) throw invalidMemory();
        }
        await this.commit(project, [{ before, markdown: draft, additions: [] }], receiptRevision(), journal, undefined, true);
        return this.present(binding, await this.readIn(project, name));
      }, signal);
    });
  }

  private async operations(agent: string, binding: Project, source: MemorySource, plan: QueuedOperation[], evidence: Capture['evidence']) {
    const compatible = binding.root === 'docs';
    const edits = new Map<ProjectDocumentName, Edit>();
    const edit = async (name: ProjectDocumentName) => {
      const existing = edits.get(name);
      if (existing) return existing;
      const before = await this.load(binding, name);
      const loaded = { before, markdown: before.markdown, additions: [] };
      edits.set(name, loaded);
      return loaded;
    };
    const changes: MemoryChanges = {};
    const skip = (limited = false) => skipOperation(changes, limited);
    const taskFor = async (draft: Edit, id: string) => {
      if (!draft.before.partial || !compatible) {
        const lines = memoryLines(draft.markdown);
        const index = lines.findLastIndex(line => parseTaskLine(lineText(line), true)?.id === id);
        const line = index < 0 ? undefined : lineText(lines[index]);
        return { line, editable: !draft.before.maximum || index >= 0 &&
          Buffer.byteLength(lines.slice(0, index + 1).join('')) <= projectMemoryLimits.file };
      }
      const added = draft.additions.findLast(line => parseTaskLine(line)?.id === id);
      if (added) return { line: added, editable: false };
      const result = await binding.files.file(documentPath(binding.root, 'TASKS'), { operation: 'task', id,
        maximum: projectMemoryLimits.file, scan: projectMemoryLimits.docsScan, item: projectMemoryLimits.item });
      if (result.issue === 'size') throw oversizedMemory();
      if (result.data === null) return { editable: false };
      if (typeof result.data !== 'string') throw unavailable();
      if (result.version !== draft.before.version) throw memoryConflict();
      return { line: utf8.decode(Buffer.from(result.data, 'base64')), editable: result.editable };
    };
    const addTask = async (draft: Edit, task: ReturnType<typeof tasks>[number], onlyNew = false) => {
      let prior: Awaited<ReturnType<typeof taskFor>>;
      try { prior = await taskFor(draft, task.id); }
      catch (error) {
        if (!(error instanceof HttpError) || error.detail.code !== 'project-memory-size') throw error;
        skip(true);
        return;
      }
      const existing = prior.line && parseTaskLine(prior.line, true);
      if (existing && (onlyNew || existing.status === task.status && (existing.text === task.text || !prior.editable))) return;
      const line = taskLine(task);
      if (prior.line && removedUnsafeContent(prior.line, line, this.redact)) { skip(true); return; }
      const { size } = draft.before;
      if (draft.before.partial && compatible && prior.editable && size !== undefined && size < projectMemoryLimits.taskInPlaceBytes) {
        const path = documentPath(binding.root, 'TASKS');
        const maximum = projectMemoryLimits.taskInPlaceBytes;
        const full = await read(binding, path, maximum);
        if (full.data === null || full.version !== draft.before.version) throw memoryConflict();
        draft.before = { ...draft.before, markdown: full.data, hash: full.hash, partial: false, maximum };
        draft.markdown = draft.additions.reduce(appendMarkdown, full.data);
      }
      draft.markdown = compatible && (draft.before.partial || draft.before.maximum && !prior.editable) ?
        appendMarkdown(draft.markdown, line) : replaceTask(draft.markdown, task);
      draft.additions.push(line);
      changes.tasks = (changes.tasks ?? 0) + 1;
    };
    for (const operation of plan) {
      const name = operationDocument(operation);
      const draft = await edit(name);
      if (operation.action !== 'task' && operation.action !== 'decision' &&
          (operation.revision !== draft.before.revision || draft.before.partial) &&
          operation.base !== this.operationBase(operation, draft.before.markdown, compatible)) {
        skip();
        continue;
      }
      const date = memoryDate(source.at);
      if (operation.action === 'task') {
        if (operation.status === 'done' && !evidence.applied && !evidence.commands && !evidence.tests) { skip(); continue; }
        const text = withinMemoryBytes(operation.text, projectMemoryLimits.item - Buffer.byteLength(taskLine({
          ...operation, owner: agent, date, session: source.session, text: '',
        })));
        const task = { id: operation.id, status: operation.status, owner: agent, date, session: source.session, text };
        if (!text) { skip(); continue; }
        await addTask(draft, task);
      } else if (operation.action === 'decision') {
        const rows = decisions(draft.markdown, compatible);
        const containsDecision = async () => {
          const { found } = await binding.files.file(documentPath(binding.root, name),
            { operation: 'contains', id: operation.id, maximum: projectMemoryLimits.file });
          if (typeof found !== 'boolean') throw unavailable();
          return found;
        };
        if (rows.some(row => row.id === operation.id) || draft.before.partial && await containsDecision()) {
          skip();
          continue;
        }
        const added = decisionBlock({ ...operation, date });
        draft.markdown = appendMarkdown(draft.markdown, added);
        draft.additions.push(added);
        changes.decisions = (changes.decisions ?? 0) + 1;
      } else {
        const body = operation.markdown;
        const heading = operation.action === 'architecture' ? operation.section : operation.action === 'handoff' ? operation.field :
          'OEP ' + operation.action;
        const added = `## ${heading}\n\n${body}`;
        const next = draft.before.partial && compatible ? appendMarkdown(draft.markdown, added) :
          operation.action === 'plan' || operation.action === 'requirements' ?
            lineText(memoryLines(draft.markdown)[0] ?? '') + documentEol(draft.markdown).repeat(2) +
              body.replaceAll('\n', documentEol(draft.markdown)) + documentEol(draft.markdown) :
            sectionUpdate(draft.markdown, heading, body);
        if (next === draft.markdown) continue;
        if (removedUnsafeContent(draft.markdown, next, this.redact)) { skip(true); continue; }
        draft.markdown = next;
        draft.additions.push(added);
        changes[operation.action] = true;
      }
    }
    if (evidence.staged) {
      const draft = await edit('TASKS');
      const id = 'review-' + source.run;
      await addTask(draft, { id, status: 'todo', owner: agent, date: memoryDate(source.at), session: source.session,
        text: 'Review the staged project changes in the source conversation.' }, true);
    }
    return { changes, edits, edit, addTask };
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
    const rejected = (captured.operations?.length ?? 0) - plan.length;
    if (!report && !plan.length && !rejected) return;
    const expected = this.binding(agent, captured);
    return this.folders.writers.run(expected.identity, 'documents:' + randomUUID(), signal, async () => {
      const binding = this.binding(agent, captured);
      if (binding.access !== 'write') throw readOnly();
      return this.transaction(binding, captured.root, async project => {
        const journal = await this.recover(project);
        const meta = await this.metadata(project, true);
        const receipt = meta.value.receipts.find(row => row.run === run.id);
        if (receipt) return receipt;
        if (source.at <= meta.value.floor || meta.value.recent.some(row => row.run === run.id)) return null;
        const { changes, edits, edit, addTask } = await this.operations(agent, project, source, plan, captured.evidence);
        if (rejected) changes.skipped = (changes.skipped ?? 0) + rejected;
        const helperCompletedWork = captured.helperOutcome === 'completed' && run.state === 'verified' && captured.evidence.applied > 0;
        if (helper && (helperCompletedWork || captured.helperOutcome === 'failed')) {
          const draft = await edit('TASKS');
          const id = 'helper-' + run.id;
          await addTask(draft, { id, status: helperCompletedWork ? 'done' : 'blocked', owner: agent,
            date: memoryDate(source.at), session, text: report }, true);
        }
        if (!report && !Object.keys(changes).length) return null;
        if (report || changes.handoff || changes.tasks || changes.decisions || changes.plan || changes.architecture || changes.requirements) {
          const handoff = await edit('HANDOFF');
          const summary = { ...source, text: withinMemoryBytes(report || 'Updated project documents.', projectMemoryLimits.summary) };
          const newer = meta.value.recent.find(row => row.session === session && row.at > source.at);
          meta.value.recent = [newer ?? summary, ...meta.value.recent.filter(row => row.session !== session)]
            .sort((a, b) => b.at - a.at).slice(0, projectMemoryLimits.sessions);
          await project.files.git(project.root, true);
          await this.archive(project, memoryDate(source.at).slice(0, 7) + '.md', [{ id: memoryHash(run.id), text: memorySessionLine(summary) }]);
          const compact = memorySessionLine(summary);
          let next = handoff.markdown;
          if (!handoff.before.partial) {
            const sections = [
              ['Latest verification', memorySessionLine(meta.value.recent[0])],
              ['Recent sessions', meta.value.recent.map(memorySessionLine).join('\n')],
            ];
            for (const [heading, content] of sections) {
              const updated = sectionUpdate(next, heading, content);
              if (removedUnsafeContent(next, updated, this.redact)) skipOperation(changes, true);
              else next = updated;
            }
          }
          if (handoff.before.partial || (project.root === 'docs' && Buffer.byteLength(next) > projectMemoryLimits.file)) {
            next = appendMarkdown(handoff.markdown, compact);
            handoff.additions.push(compact);
          }
          if (handoff.markdown !== next) changes.handoff = true;
          handoff.markdown = next;
        }
        const entry = { run: run.id, at: source.at, revision: receiptRevision(), changes };
        meta.value.receipts.push(entry);
        meta.value.receipts.sort((a, b) => a.at - b.at);
        const removed = meta.value.receipts.splice(0, Math.max(0, meta.value.receipts.length - projectMemoryLimits.receipts));
        meta.value.floor = Math.max(meta.value.floor, removed.at(-1)?.at ?? 0);
        await this.commit(project, [...edits.values()], entry.revision, journal,
          { path: memoryMetadataPath, maximum: projectMemoryLimits.file, before: meta.hash, text: JSON.stringify(meta.value) }, false, changes);
        return entry;
      }, signal);
    });
  }

  canRead(agent: string, path: string) {
    const binding = this.folders.get(agent);
    return Boolean(binding && (reservedDocumentPath(path, this.folders.documentRoots(binding.identity)) ||
      this.root(binding) === 'docs' && repositoryRules.some(rule => rule === path)));
  }

  async readReference(agent: string, path: string, query?: string, after = 0, expected?: Capture, signal?: AbortSignal) {
    const binding = this.binding(agent, expected);
    return this.transaction(binding, this.root(binding), project => this.reference(project, path, query, after), signal);
  }

  private async reference(binding: Project, path: string, query: string | undefined, after: number) {
    if (binding.root === 'docs' && repositoryRules.some(rule => rule === path)) {
      return { path, text: await this.repositoryGuidance(binding, path as (typeof repositoryRules)[number]) };
    }
    const root = path.split('/')[0];
    const roots = this.folders.documentRoots(binding.identity);
    const inactiveHistory = roots.includes(docsHistoryRoot) && (path === docsHistoryRoot || path.startsWith(docsHistoryRoot + '/'));
    if (!inactiveHistory && !roots.includes(root)) throw invalidMemory();
    const document = projectDocumentNames.find(name => path === documentPath(root, name));
    if (document) {
      const current = root === binding.root;
      const snapshot = await this.load({ ...binding, root }, document);
      const revision = current ? snapshot.revision : undefined;
      const remaining = safeMarkdown(snapshot.markdown, this.redact).slice(after);
      const text = withinMemoryBytes(remaining, projectMemoryLimits.projection);
      return { path, revision, text, ...(text.length < remaining.length && { next: after + text.length }),
        ...(snapshot.partial && { partial: true }) };
    }
    const history = historyPath(root);
    const name = path.slice(history.length + 1);
    if (path !== history && (!path.startsWith(history + '/') || !archiveMonthPattern.test(name))) throw invalidMemory();
    const names = path === history ? (await binding.files.file(path, { operation: 'list' })).names ?? [] : [name];
    if (!query && path === history) return { files: names.map(name => `${history}/${name}`) };
    const filter = query && cleanMemoryText(query, this.redact).toLowerCase();
    if (query && !filter) return { results: [] };
    const results: { path: string; text: string }[] = [];
    let remaining = projectMemoryLimits.projection, matches = 0;
    for (const name of names) {
      const file = `${history}/${name}`;
      const { data } = await read(binding, file, projectMemoryLimits.archiveFile);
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
