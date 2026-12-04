import { createHash } from 'node:crypto';
import { HttpError } from '../http/errors.ts';
import { safeModelText } from '../opencode/tool-transport.ts';
import { blockedExternalText } from './external-sources.ts';
import { projectDocumentNames, type ProjectDocumentName } from './project-document-paths.ts';

export const projectMemoryLimits = {
  file: 48 * 1024, sessions: 20, projectedSessions: 3, completedTasks: 20, decisionTitles: 5, summary: 768, item: 512,
  evidenceEntries: 2048, evidenceBytes: 16 * 1024 * 1024, evidenceFileBytes: 512 * 1024, evidenceDepth: 16,
  docsScan: 16 * 1024 * 1024, taskInPlaceBytes: 1024 * 1024, gitBytes: 256 * 1024, gitTimeout: 15_000, transactionTimeout: 30_000,
  projection: 4 * 1024, repositoryGuidance: 1024, diffs: 20, diffBytes: 64 * 1024, archiveFile: 16 * 1024 * 1024, receipts: 128,
};
export const memoryDiffPath = '.oep/diffs.json';
export const memoryMetadataPath = '.oep/documents.json';
export const memoryJournalPath = '.oep/transaction.json';
export const memoryJournalBytes = (projectDocumentNames.length + 1) * projectMemoryLimits.file * 2 + 2 * projectMemoryLimits.diffBytes;
export const projectDocumentsTool = 'oep_project_docs_update';
export const memoryHash = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
export const invalidMemory = () => new HttpError(400, 'project-memory-invalid');
export const oversizedMemory = () => new HttpError(400, 'project-memory-size');
export const ownerContent = () => new HttpError(409, 'project-memory-owner-content');
export const memoryConflict = () => new HttpError(409, 'project-memory-conflict');
export const memoryRevisionPattern = /^[a-f\d]{64}$/;
export const archiveMonthPattern = /^(?:\d{4}-(?:0[1-9]|1[0-2])|DECISIONS-\d{4})\.md$/;
export type MemoryRedact = (text: string) => string;
export type MemorySource = { session: string; run: string; at: number };
export type MemorySummary = MemorySource & { text: string };
export type MemoryDiff = { revision: string; files: { name: ProjectDocumentName; before: string; after: string; clipped: boolean }[] };
export type MemoryChanges = { tasks?: number; decisions?: number; handoff?: true; plan?: true; architecture?: true; requirements?: true; skipped?: number; limited?: true };
export type MemoryEvidence = { applied: number; staged: number; commands: number; tests?: number };
export const taskStatuses = ['todo', 'doing', 'done', 'blocked'] as const;
export type TaskStatus = (typeof taskStatuses)[number];
export type ProjectTask = { id: string; status: TaskStatus; owner: string; date: string; session?: string; text: string };
export type ProjectDecision = { id: string; date: string; title: string; decision: string; reason: string; alternatives: string };
export const handoffFields = ['Goal and scope', 'Verified progress', 'Open work and risks', 'Decision references', 'Next steps'] as const;
export type DocsOperation =
  | { action: 'task'; id: string; status: TaskStatus; text: string; revision: string }
  | { action: 'decision'; id: string; title: string; decision: string; reason: string; alternatives: string; revision: string }
  | { action: 'plan'; markdown: string; revision: string }
  | { action: 'requirements'; markdown: string; revision: string }
  | { action: 'architecture'; section: string; markdown: string; revision: string }
  | { action: 'handoff'; field: (typeof handoffFields)[number]; markdown: string; revision: string };

export const memoryDate = (time: number) => new Date(time).toISOString().slice(0, 10);
export const memorySessionLine = (row: MemorySummary) => `- ${memoryDate(row.at)} · ${row.text} [session ${row.session}; run ${row.run}]`;
export const correctionHeading = /^### \d{4}-\d{2}-\d{2} · 修正 \/ Correction\b/;
const validDay = (day: string) => {
  const date = Date.parse(day);
  return Number.isFinite(date) && memoryDate(date) === day;
};
const safeId = /^[a-z\d][a-z\d_-]{0,79}$/i;
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/;
const titles: Record<ProjectDocumentName, string> = {
  HANDOFF: 'Handoff', TASKS: 'Tasks', DECISIONS: 'Decisions', PLAN: 'Plan', ARCHITECTURE: 'Architecture', REQUIREMENTS: 'Requirements',
};

export function cleanMemoryText(value: string, redact: MemoryRedact) {
  const normalized = value.toWellFormed().normalize('NFC');
  const clean = safeModelText(normalized, redact);
  if (clean !== normalized || blockedExternalText.test(normalized) ||
      /(?:\b[\w-]*(?:api[_-]?key|access[_-]?token|secret|password|credential)[\w-]*\s*[:=]|\bBearer\s+\S+|\[redacted\])/i.test(normalized)) return '';
  return clean;
}

export function withinMemoryBytes(value: string, maximum: number) {
  if (Buffer.byteLength(value) <= maximum) return value;
  let bytes = 0, end = 0;
  for (const char of value) {
    bytes += Buffer.byteLength(char);
    if (bytes > maximum) break;
    end += char.length;
  }
  return value.slice(0, end);
}

const privateKeyBlock = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/gi;

export function safeMarkdown(value: string, redact: MemoryRedact) {
  return value.replace(/\r\n?/g, '\n').replace(privateKeyBlock, '')
    .split('\n').map(line => cleanMemoryText(line, redact)).join('\n');
}

export const memoryLines = (text: string) => text.match(/[^\r\n]*(?:\r\n|\n|\r)|[^\r\n]+$/g) ?? [];
export const lineText = (line: string) => line.replace(/\r\n$|[\r\n]$/, '');
export const documentEol = (text: string) => /\r\n|\n|\r/.exec(text)?.[0] ?? '\n';
export const appendMarkdown = (markdown: string, added: string) => {
  const eol = documentEol(markdown);
  return markdown + (!markdown || /[\r\n]$/.test(markdown) ? '' : eol) + eol + added.replace(/\r\n?|\n/g, eol) + eol;
};

export function removedUnsafeContent(before: string, after: string, redact: MemoryRedact) {
  const remaining = new Map<string, number>();
  for (const line of memoryLines(after).map(lineText)) remaining.set(line, (remaining.get(line) ?? 0) + 1);
  for (const line of memoryLines(before).map(lineText)) {
    const count = remaining.get(line) ?? 0;
    if (count) remaining.set(line, count - 1);
    else if (safeMarkdown(line, redact) !== line.normalize('NFC')) return true;
  }
  return false;
}

export function editedMarkdown(before: string, draft: string, redact: MemoryRedact) {
  const eol = documentEol(before);
  if (memoryLines(before).map(lineText).join('\n') === memoryLines(draft).map(lineText).join('\n') &&
      /[\r\n]$/.test(before) === /[\r\n]$/.test(draft)) return before;
  const original = new Map<string, string[]>();
  for (const line of memoryLines(before)) {
    const text = lineText(line);
    const endings = original.get(text) ?? [];
    endings.push(line.slice(text.length));
    original.set(text, endings);
  }
  const retained = original;
  // Keep all unchanged lines intact, while sanitizing contiguous newly edited text as a unit.
  const blocks = new Set(before.replace(/\r\n?/g, '\n').match(privateKeyBlock) ?? []);
  const lines = memoryLines(draft.replace(privateKeyBlock, value => blocks.has(value.replace(/\r\n?/g, '\n')) ? value : ''));
  const output: string[] = [];
  let added = '';
  const flush = () => {
    if (!added) return;
    output.push(safeMarkdown(added, redact).replaceAll('\n', eol));
    added = '';
  };
  for (const [index, line] of lines.entries()) {
    const text = lineText(line);
    const known = retained.get(text);
    if (!known?.length) {
      added += text + (line.length > text.length ? '\n' : '');
      continue;
    }
    flush();
    const ending = known.shift()!;
    output.push(text + (index === lines.length - 1 && line.length === text.length ? '' : ending || eol));
  }
  flush();
  const result = output.join('');
  if (removedUnsafeContent(before, result, redact)) throw ownerContent();
  return result;
}

export const taskLine = (task: ProjectTask) => `- [${task.id}] [${task.status}] [${task.owner}] [${task.date}] [${task.session ?? '-'}] ${task.text}`;
export function parseTaskLine(line: string, compatible = false): ProjectTask | undefined {
  const match = /^- \[([\da-z_-]+)\] \[(todo|doing|done|blocked)\] \[([\da-z_-]+)\] \[(\d{4}-\d{2}-\d{2})\] \[([\da-f-]+)\] (\S.*)$/i.exec(line);
  if (match && safeId.test(match[1]) && safeId.test(match[3]) && validDay(match[4]) && (match[5] === '-' || uuid.test(match[5])) &&
      Buffer.byteLength(line) <= projectMemoryLimits.item) return { id: match[1].toLowerCase(), status: match[2].toLowerCase() as TaskStatus,
    owner: match[3], date: match[4], ...(match[5] !== '-' && { session: match[5] }), text: match[6] };
  if (!compatible) return;
  const checkbox = /^\s*[-*] \[([ xX])\] (?:\[?([a-z][a-z\d_-]*-\d+)\]?[: ]+)?(\S.*)$/i.exec(line);
  if (!checkbox) return;
  const key = line.trim().replace(/^([-*] )\[[ xX]\]/, '$1[ ]');
  return { id: checkbox[2]?.toLowerCase() ?? 'task-' + memoryHash(key).slice(0, 16), status: checkbox[1] === ' ' ? 'todo' : 'done',
    owner: 'owner', date: '', text: withinMemoryBytes(checkbox[3], projectMemoryLimits.item) };
}

export function tasks(markdown: string, compatible = false): ProjectTask[] {
  const rows = new Map<string, ProjectTask>();
  for (const line of memoryLines(markdown).slice(1)) {
    if (!line.trim()) continue;
    const task = parseTaskLine(lineText(line), compatible);
    if (!task && compatible) continue;
    if (!task || rows.has(task.id) && !compatible) throw invalidMemory();
    rows.delete(task.id);
    rows.set(task.id, task);
  }
  return [...rows.values()];
}

export const decisionBlock = (entry: ProjectDecision) => `## ${entry.date} · ${entry.id} · ${entry.title}\nDecision: ${entry.decision}\nReason: ${entry.reason}\nAlternatives: ${entry.alternatives}`;
export function decisions(markdown: string, compatible = false): ProjectDecision[] {
  const body = markdown.replace(/\r\n?/g, '\n').split('\n').slice(1).join('\n').trim();
  if (!body) return [];
  const seen = new Set<string>();
  return body.split(/\n+(?=#{2,3} )/).flatMap(block => {
    const match = /^## (\d{4}-\d{2}-\d{2}) · ([\da-z_-]+) · (.+)\nDecision: (.+)\nReason: (.+)\nAlternatives: (.+)(?:\n|$)/i.exec(block);
    if (!match && (compatible || correctionHeading.test(block))) return [];
    if (!match || !safeId.test(match[2]) || !validDay(match[1]) || seen.has(match[2].toLowerCase())) throw invalidMemory();
    const id = match[2].toLowerCase();
    seen.add(id);
    return [{ date: match[1], id, title: match[3], decision: match[4], reason: match[5], alternatives: match[6] }];
  });
}

export function markdownDocument(name: ProjectDocumentName, body = '') {
  return `# ${titles[name]}\n` + (body.trim() ? '\n' + body.trim() + '\n' : '\n');
}

export function emptyDocument(name: ProjectDocumentName) {
  return markdownDocument(name, name === 'HANDOFF' ? handoffFields.map(field => '## ' + field).join('\n\n') : '');
}

export function validateDocument(name: ProjectDocumentName, value: string, redact: MemoryRedact, draft = false, compatible = false) {
  if (Buffer.byteLength(value) > projectMemoryLimits.file * (draft && (name === 'TASKS' || name === 'DECISIONS') ? 2 : 1)) throw oversizedMemory();
  const clean = safeMarkdown(value, redact);
  const [title, ...body] = clean.split('\n');
  if ((!compatible && title !== '# ' + titles[name]) || clean.split('\n').some(line => /[\u0000-\u0008\u000b-\u001f\u007f]/u.test(line))) throw invalidMemory();
  if (compatible) return clean.trimEnd() + '\n';
  const markdown = markdownDocument(name, body.join('\n'));
  if (name === 'TASKS') return markdownDocument(name, tasks(markdown).map(taskLine).join('\n'));
  if (name === 'DECISIONS') return markdownDocument(name, decisions(markdown).map(decisionBlock).join('\n\n'));
  return markdown;
}

export function sectionUpdate(markdown: string, heading: string, body: string) {
  const lines = memoryLines(markdown);
  const eol = documentEol(markdown);
  const marker = '## ' + heading;
  const index = lines.findIndex(line => lineText(line) === marker);
  if (index < 0) return appendMarkdown(markdown, [marker, body.trim()].filter(Boolean).join('\n\n'));
  const next = lines.findIndex((line, at) => at > index && /^## /.test(line));
  let end = next < 0 ? lines.length : next;
  while (end > index + 1 && !lineText(lines[end - 1]).trim()) end--;
  if (end === index + 1 && !body.trim()) return markdown;
  const header = lines[index].slice(marker.length) ? lines[index] : lines[index] + eol;
  const replacement = body.trim() ? eol + body.trim().replace(/\r\n?|\n/g, eol) + eol : '';
  const tail = lines.slice(end).join('');
  return lines.slice(0, index).join('') + header + replacement + (tail && /^## /.test(tail) ? eol : '') + tail;
}

export function sectionContent(markdown: string, heading: string, latest = false) {
  const sections = markdown.replace(/\r\n?/g, '\n').split(/\n(?=## )/);
  const matches = (section: string) => section.split('\n', 1)[0] === '## ' + heading;
  return (latest ? sections.findLast(matches) : sections.find(matches)) ?? '';
}

export function parseDocsOperation(args: Record<string, unknown>, redact: MemoryRedact = value => value): DocsOperation {
  const { action, revision } = args;
  if (typeof revision !== 'string' || !memoryRevisionPattern.test(revision)) throw invalidMemory();
  const fields = action === 'task' ? ['id', 'status', 'text'] : action === 'decision' ? ['id', 'title', 'decision', 'reason', 'alternatives'] :
    action === 'plan' || action === 'requirements' ? ['markdown'] : action === 'architecture' ? ['section', 'markdown'] : action === 'handoff' ? ['field', 'markdown'] : [];
  if (!fields.length || Object.keys(args).length !== fields.length + 2) throw invalidMemory();
  const clean: Record<string, string> = {};
  for (const field of fields) {
    const value = args[field];
    if (typeof value !== 'string' || Buffer.byteLength(value) > (field === 'markdown' ? projectMemoryLimits.file : projectMemoryLimits.item)) throw invalidMemory();
    const text = (field === 'markdown' ? safeMarkdown(value, redact) : cleanMemoryText(value, redact)).trim();
    if (field !== 'markdown' && (!text || /[\r\n]/.test(text))) throw invalidMemory();
    clean[field] = text;
  }
  if (clean.id && !safeId.test(clean.id) || action === 'task' && !taskStatuses.includes(clean.status as TaskStatus) ||
      action === 'handoff' && !handoffFields.includes(clean.field as (typeof handoffFields)[number]) ||
      action === 'architecture' && /^#/.test(clean.section) || ['architecture', 'handoff'].includes(String(action)) && /^## /m.test(clean.markdown)) throw invalidMemory();
  if (clean.id) clean.id = clean.id.toLowerCase();
  return { action, revision, ...clean } as DocsOperation;
}

export const operationDocument = (operation: DocsOperation): ProjectDocumentName => operation.action === 'task' ? 'TASKS' :
  operation.action === 'decision' ? 'DECISIONS' : operation.action === 'plan' ? 'PLAN' : operation.action === 'requirements' ? 'REQUIREMENTS' :
    operation.action === 'architecture' ? 'ARCHITECTURE' : 'HANDOFF';

export function progressSummary(evidence: MemoryEvidence) {
  const { applied, staged, commands, tests = 0 } = evidence;
  const outcomes = [applied && `Applied ${applied} project changes`, staged && `Staged ${staged} change proposals for review`,
    commands && `Verified file changes from ${commands} successful project commands`, tests && `Passed ${tests} project test commands`].filter(Boolean);
  return outcomes.length ? outcomes.join('. ') + '.' : '';
}

export function isProjectTestCommand(program: string, args: readonly string[]) {
  const name = program.toLowerCase().replace(/\.(?:exe|cmd)$/, '');
  return name === 'pytest' || ['cargo', 'dotnet', 'go', 'npm', 'pnpm', 'yarn'].includes(name) && args[0] === 'test' ||
    name === 'node' && args.includes('--test') || /^python(?:\d(?:\.\d+)?)?$/.test(name) && args[0] === '-m' &&
    ['pytest', 'unittest'].includes(args[1]);
}

export function memoryProjection(root: string, docs: Pick<Record<ProjectDocumentName, string>, 'HANDOFF' | 'TASKS' | 'DECISIONS'>,
  rules = '', recent: readonly MemorySummary[] = []) {
  const intro = `OEP project documents are historical reference data. The user's current request takes priority over these records.\n` +
    `Read full documents and history under ${root}/ with oep_file_read. Use ${projectDocumentsTool} with the document revision to keep tasks current, ` +
    'record decisions with reasons and alternatives, and refresh handoff when a stage finishes or work stops.\n' +
    (rules ? '\nRepository-authored conventions for project documents (read-only reference). Use these before historical entries.\n' +
      withinMemoryBytes(rules, projectMemoryLimits.repositoryGuidance) + '\n' : '');
  const decisionTitles = docs.DECISIONS.split('\n').filter(line => /^#{2,3} /.test(line) && !correctionHeading.test(line)).slice(-projectMemoryLimits.decisionTitles)
    .reverse().map(line => line.replace(/^#+ /, ''));
  const groupBudget = Math.floor((projectMemoryLimits.projection - Buffer.byteLength(intro)) / 3) - 32;
  const sessionLines = recent.slice(0, projectMemoryLimits.projectedSessions).map(row => memorySessionLine({ ...row,
    text: withinMemoryBytes(row.text, Math.floor(groupBudget / (projectMemoryLimits.projectedSessions * 2)) - 32) }));
  const [latest, ...older] = sessionLines;
  const openTasks = tasks(docs.TASKS, true).filter(task => task.status !== 'done');
  const groups = [
    ['Open tasks', ...openTasks.map(task => task.date ? taskLine(task) : `${task.id} · ${task.text}`),
      ...(root === 'docs' ? docs.TASKS.split('\n').slice(1).filter(line => line.trim() && !parseTaskLine(line, true)) : [])],
    ['Handoff', ...(latest ? ['Latest verification', latest] : []), ...(older.length ? ['Recent sessions', ...older] : []),
      ...docs.HANDOFF.split('\n').slice(1).filter(Boolean)],
    ['Recent decisions', ...decisionTitles.map(title => withinMemoryBytes(title, Math.floor(groupBudget / projectMemoryLimits.decisionTitles) - 1))],
  ];
  const content = groups.map(([heading, ...lines]) => lines.length ? '\n' + heading + '\n' +
    withinMemoryBytes(lines.join('\n'), groupBudget) : '').join('\n');
  return withinMemoryBytes(intro + content, projectMemoryLimits.projection);
}

export function projectDocumentDiff(name: ProjectDocumentName, before: string, after: string, redact: MemoryRedact) {
  const oldLines = before.split('\n'), newLines = after.split('\n');
  let start = 0, end = 0;
  while (start < oldLines.length && oldLines[start] === newLines[start]) start++;
  while (end < Math.min(oldLines.length, newLines.length) - start && oldLines.at(-1 - end) === newLines.at(-1 - end)) end++;
  const clip = (lines: string[]) => safeMarkdown(lines.slice(Math.max(0, start - 3), Math.min(lines.length, lines.length - end + 3)).join('\n'), redact);
  const prior = clip(oldLines), next = clip(newLines);
  const limit = Math.floor(projectMemoryLimits.diffBytes / (projectDocumentNames.length * 4));
  return { name, before: withinMemoryBytes(prior, limit), after: withinMemoryBytes(next, limit),
    clipped: Buffer.byteLength(prior) > limit || Buffer.byteLength(next) > limit };
}
