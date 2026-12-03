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
const unclear = /〔\?〕|�/;
const placeholders = new Set(['', 'null', 'none', 'n/a', 'na', '未提及', '無', '没有', '沒有', '不明', '未知',
  '待補', '待定', 'tbd', 'unknown', 'not mentioned']);
const meetingTimestamp = /^(?:\d{4}\s*[-/.年]\s*\d{1,2}\s*[-/.月]\s*\d{1,2}|(?:上午\s*|下午\s*)?\d{1,2}:\d{2}\b)/u;

function noteValue(value: unknown, name: string): value is string {
  if (!clean(value, 1000) || unclear.test(value)) return false;
  const normalized = normalizeLabel(value).replace(/^[\s\p{P}]+|[\s\p{P}]+$/gu, '');
  return !placeholders.has(normalized) && (name !== 'Customer/company' ||
    !/^(?:[a-z][a-z\d+.-]*:\/\/|\/\/|www\.)/i.test(value.normalize('NFKC').replace(/^[\s\p{Ps}\p{Pi}<*`"']+/u, '')));
}

function labeledNoteFields(transcript: string, aliases: ReadonlyMap<string, string>) {
  const fields = new Map<string, { value: string; evidence: string }[]>();
  const meetingTimes: { value: string; evidence: string }[] = [];
  for (const evidence of transcript.split(/\r?\n/)) {
    const match = /^\s*(?:[-*•]\s+)?\**([^:：*]{1,64})\**[:：]\**\s*(.*?)\s*$/.exec(evidence);
    if (!match) continue;
    const label = normalizeLabel(match[1]);
    if (label === '時間' || label === '會議時間') {
      // Meeting-minute headers can supply Date when there is no explicit date.
      if (noteValue(match[2], 'Date') && (label === '會議時間' || meetingTimestamp.test(normalizeLabel(match[2])))) {
        meetingTimes.push({ value: match[2], evidence });
      }
      continue;
    }
    const name = aliases.get(label);
    if (!name || !noteValue(match[2], name)) continue;
    const entries = fields.get(name) ?? [];
    entries.push({ value: match[2], evidence });
    fields.set(name, entries);
  }
  if (!fields.has('Date') && meetingTimes.length) fields.set('Date', meetingTimes);
  return fields;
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
  const transcriptEvidence = normalize(transcript);
  const captionEvidence = normalize(caption);
  const labeled = aliases && labeledNoteFields(transcript, aliases);
  for (const name of names) {
    fields[name] = confidence[name] = null;
    const candidates = Object.entries(supplied ?? {}).filter(([key]) => key === name ||
      aliases?.get(normalizeLabel(key)) === name);
    for (const [, field] of candidates) {
      const candidate = objectRecord(field);
      const value = candidate?.value;
      const evidence = candidate?.evidence;
      const score = candidate?.confidence;
      if (!noteValue(value, name) || !clean(evidence, 1500) || !evidence.trim() ||
          unclear.test(evidence) || typeof score !== 'number' || !Number.isFinite(score) || score < 0 || score > 1 ||
          !normalize(evidence).includes(normalize(value))) continue;
      const basis = captionEvidence.includes(normalize(evidence)) ? 'caption' :
        transcriptEvidence.includes(normalize(evidence)) ? 'transcript' : undefined;
      if (!basis) continue;
      fields[name] = value.trim();
      confidence[name] = score;
      provenance[name] = { source, basis, evidence };
      break;
    }
    const entries = labeled?.get(name);
    const first = entries?.[0];
    if (fields[name] === null && first && entries.every(entry => normalize(entry.value) === normalize(first.value))) {
      fields[name] = first.value;
      provenance[name] = { source, basis: 'transcript', evidence: first.evidence };
    }
  }
  return { text: transcript, fields, confidence, provenance };
}

export type WorkflowNoteOrigin = { operation: string; metadata: Record<string, unknown>; captions: (string | undefined)[] };
export const workflowNoteId = (operation: string) => sha256(operation);
