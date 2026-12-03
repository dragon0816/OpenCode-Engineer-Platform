import { sha256 } from '../../../../packages/knowledge/src/snapshot.ts';
import { workflowCardVault, type WorkflowCardWrite } from '../../../../packages/knowledge/src/workflow-cards.ts';
import { HttpError } from '../http/errors.ts';
import { objectRecord } from '../opencode/tool-transport.ts';
import { uuid } from './attachments.ts';
import { documentKind } from './document-recognition.ts';
import type { WorkflowUploads } from './workflow-uploads.ts';

export const workflowPhotoCount = 10;
export const workflowPhotoBytes = 30 * 1024 * 1024;
export const workflowNoteInvalid = () => new HttpError(422, 'workflow-note-invalid');
const fieldName = /^[\p{L}\p{N}][\p{L}\p{N} _/-]{0,63}$/u;
const typeName = /^[a-z][a-z0-9-]{0,63}$/;
const clean = (value: unknown, max: number): value is string => typeof value === 'string' && value.isWellFormed() &&
  value.length <= max && !/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(value);

export function workflowPhotoRefs(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.length <= workflowPhotoCount &&
    new Set(value).size === value.length && value.every(id => typeof id === 'string' && uuid.test(id));
}

export function workflowNoteDestination(value: unknown) {
  const destination = objectRecord(value);
  if (!destination || Object.keys(destination).length !== 3) return;
  const { id, title, type } = destination;
  if (typeof id === 'string' && workflowCardVault.test(id) && clean(title, 120) && title.trim() &&
      typeof type === 'string' && typeName.test(type)) return { id, title, type };
}

export function workflowNoteArgs(args: Record<string, unknown>) {
  return Boolean(workflowNoteDestination(args.destination)) && workflowPhotoRefs(args.photos) && clean(args.result, 16_000) &&
    Array.isArray(args.fields) && args.fields.length > 0 && args.fields.length <= 16 &&
    new Set(args.fields).size === args.fields.length && args.fields.every(name => typeof name === 'string' &&
      fieldName.test(name) && name !== 'Source note') && clean(args.caption ?? '', 4096);
}

export function workflowPhotos(ids: string[], uploads: WorkflowUploads, channel?: string) {
  let total = 0;
  return ids.map(id => {
    const { bytes } = uploads.get(id, channel);
    total += bytes.length;
    const kind = documentKind(bytes);
    if (kind?.kind !== 'image' || total > workflowPhotoBytes) throw workflowNoteInvalid();
    return { id, bytes, mime: kind.mime };
  });
}

const normalize = (value: string) => value.trim().replace(/\s+/gu, ' ').normalize('NFC');
const normalizeLabel = (value: string) => normalize(value).normalize('NFKC').toLowerCase();
const unclear = /[?？�\u0336]|~~/u;
const numericPrefix = /\p{N}[.,，．/／:：–−-]?$/u;
const numericSuffix = /^[.,，．/／:：–−-]?\p{N}/u;
const placeholders = new Set(['', 'null', 'none', 'n/a', 'na', '未提及', '無', '没有', '沒有', '不明', '未知',
  '待補', '待定', 'tbd', 'unknown', 'not mentioned']);
const meetingTimestamp = /^(?:\d{4}\s*[-/.年]\s*\d{1,2}\s*[-/.月]\s*\d{1,2}|(?:上午\s*|下午\s*)?\d{1,2}:\d{2}\b)/u;

function noteValue(value: unknown, name: string): value is string {
  if (!clean(value, 1000) || unclear.test(value)) return false;
  const normalized = normalizeLabel(value).replace(/^[\s\p{P}]+|[\s\p{P}]+$/gu, '');
  return !placeholders.has(normalized) && (name !== 'Customer/company' ||
    !/^(?:[a-z][a-z\d+.-]*:\/\/|\/\/|www\.)/i.test(value.normalize('NFKC').replace(/^[\s\p{Ps}\p{Pi}<*`"']+/u, '')));
}

function labeledNoteFields(lines: string[], aliases: ReadonlyMap<string, string>) {
  const fields = new Map<string, { value: string; evidence: string }[]>();
  const uncertain = new Set<string>();
  const meetingTimes: { value: string; evidence: string }[] = [];
  for (const evidence of lines) {
    const match = /^\s*(?:[-*•]\s+)?\**([^:：*]{1,64})\**[:：]\**\s*(.*?)\s*$/.exec(evidence);
    if (!match) continue;
    const label = normalizeLabel(match[1]);
    const name = label === '時間' ? 'Date' : aliases.get(label);
    if (name && unclear.test(match[2])) uncertain.add(name);
    if (label === '時間' || label === '會議時間') {
      // Meeting-minute headers can supply Date when there is no explicit date.
      if (noteValue(match[2], 'Date') && (label === '會議時間' || meetingTimestamp.test(normalizeLabel(match[2])))) {
        meetingTimes.push({ value: match[2], evidence });
      }
      continue;
    }
    if (!name || !noteValue(match[2], name)) continue;
    const entries = fields.get(name) ?? [];
    entries.push({ value: match[2], evidence });
    fields.set(name, entries);
  }
  if (!fields.has('Date') && meetingTimes.length) fields.set('Date', meetingTimes);
  return { fields, uncertain };
}

function containsLiteralValue(evidence: string, value: string, before = '', after = '') {
  for (let start = evidence.indexOf(value); start !== -1; start = evidence.indexOf(value, start + 1)) {
    const end = start + value.length;
    if (/^\p{N}/u.test(value) && numericPrefix.test(before + evidence.slice(0, start))) continue;
    if (/\p{N}$/u.test(value) && numericSuffix.test(evidence.slice(end) + after)) continue;
    return true;
  }
  return false;
}

function noteEvidence(lines: string[], evidence: string, value: string) {
  const matches = lines.filter(line => line.includes(evidence));
  // Check the complete source line. A quote can end just before an uncertainty marker or inside a number.
  return matches.length > 0 && matches.every(line => {
    if (unclear.test(line)) return false;
    for (let start = line.indexOf(evidence); start !== -1; start = line.indexOf(evidence, start + 1)) {
      if (!containsLiteralValue(evidence, value, line.slice(0, start), line.slice(start + evidence.length))) return false;
    }
    return true;
  });
}

export function workflowNoteResult(result: string, names: string[], caption: string, source: string,
  aliases?: ReadonlyMap<string, string>) {
  let answer: ReturnType<typeof objectRecord>;
  try { answer = objectRecord(JSON.parse(result.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1'))); }
  catch { throw workflowNoteInvalid(); }
  const transcript = answer?.text;
  if (!clean(transcript, 10_000) || !transcript.trim()) throw workflowNoteInvalid();
  const supplied = objectRecord(answer?.fields);
  const fields: WorkflowCardWrite['fields'] = {};
  const confidence: WorkflowCardWrite['confidence'] = {};
  const provenance: WorkflowCardWrite['provenance'] = {};
  const transcriptLines = transcript.split(/\r\n?|\n/u);
  const captionLines = caption.split(/\r\n?|\n/u);
  const labeled = labeledNoteFields(transcriptLines, aliases ?? new Map(names.map(name => [normalizeLabel(name), name])));
  for (const name of names) {
    fields[name] = confidence[name] = null;
    if (labeled.uncertain.has(name)) continue;
    const entries = labeled.fields.get(name);
    const candidates = Object.entries(supplied ?? {}).filter(([key]) => key === name ||
      aliases?.get(normalizeLabel(key)) === name);
    for (const [, field] of candidates) {
      const candidate = objectRecord(field);
      const value = candidate?.value;
      const evidence = candidate?.evidence;
      const score = candidate?.confidence;
      if (!noteValue(value, name) || !clean(evidence, 1500) || !evidence.trim() ||
          unclear.test(evidence) || typeof score !== 'number' || !Number.isFinite(score) || score < 0 || score > 1 ||
          !containsLiteralValue(evidence, value.trim()) || entries?.some(entry => entry.value !== value.trim())) continue;
      const quote = evidence.trim();
      const basis = noteEvidence(transcriptLines, quote, value.trim()) ? 'transcript' :
        !transcriptLines.some(line => line.includes(quote)) && noteEvidence(captionLines, quote, value.trim()) ? 'caption' : undefined;
      if (!basis) continue;
      fields[name] = value.trim();
      confidence[name] = score;
      provenance[name] = { source, basis, evidence };
      break;
    }
    const first = entries?.[0];
    if (aliases && fields[name] === null && first && entries.every(entry => entry.value === first.value)) {
      fields[name] = first.value;
      provenance[name] = { source, basis: 'transcript', evidence: first.evidence };
    }
  }
  return { text: transcript, fields, confidence, provenance };
}

export type WorkflowNoteOrigin = { operation: string; metadata: Record<string, unknown>; captions: (string | undefined)[] };
export const workflowNoteId = (operation: string) => sha256(operation);
