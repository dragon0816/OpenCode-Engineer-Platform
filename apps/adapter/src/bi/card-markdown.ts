import { isMap, LineCounter, parseDocument } from 'yaml';
import { canonical, string } from '../../../../packages/knowledge/src/snapshot.ts';
import { biFieldDefinition, requiredReviewFields, requiresFieldQuote } from '../../../../packages/knowledge/src/bi/schema-template.ts';
import type { Snapshot } from '../../../../packages/knowledge/src/snapshot.ts';
import { checkProposal, readingField } from './document-validation.ts';
import type { CandidateIssue } from './document-validation.ts';
import type { Segment } from './document-worker.ts';

export type MarkdownIssue = { line: number; code: CandidateIssue | 'parse'; field?: string };
export type CardQuote = { field: string; quote: string; source: string; locator: string; start?: number; line: number };
export type CardMarkdown = { type: string; title: string; domain: string; fields: Record<string, unknown>; body: string;
  quotes: CardQuote[]; fieldLines: Map<string, number>; titleLine: number; domainLine: number };

export function parseCardMarkdown(input: unknown): { card: CardMarkdown } | { errors: MarkdownIssue[] } {
  const invalid = (line: number) => ({ errors: [{ line, code: 'parse' as const }] });
  if (typeof input !== 'string' || input.length > 120_000 || !input.isWellFormed()) return invalid(1);
  const lines = input.replace(/\r\n?/g, '\n').split('\n');
  const end = lines.indexOf('---', 1);
  if (lines[0] !== '---' || end === -1) return invalid(1);
  const lineCounter = new LineCounter();
  const yaml = parseDocument(lines.slice(1, end).join('\n'), { schema: 'core', lineCounter });
  const at = (offset?: number) => offset === undefined ? 1 : lineCounter.linePos(offset).line + 1;
  if (yaml.errors.length) return { errors: yaml.errors.map(error => ({ code: 'parse', line: at(error.pos[0]) })) };
  if (!isMap(yaml.contents)) return invalid(2);
  const root = yaml.contents;
  const values = new Map(root.items.map(({ key, value }) => [String(key), value]));
  const fields = values.get('fields');
  if (!isMap(fields) || values.size !== 4 || fields.items.length > 100) return invalid(end);
  try {
    const metadata = yaml.toJS({ maxAliasCount: 0 }) as Record<string, unknown>;
    const type = string(metadata.type, 'card type', 192);
    const title = string(metadata.title, 'card title', 300);
    const domain = string(metadata.domain, 'card domain', 192);
    const fieldLines = new Map<string, number>();
    const lineOf = (name: string) => {
      const node = root.items.find(({ key }) => String(key) === name)?.key;
      return at(node && typeof node === 'object' && 'range' in node ? (node.range as number[] | undefined)?.[0] : undefined);
    };
    for (const { key } of fields.items) {
      const line = at(key && typeof key === 'object' && 'range' in key ? (key.range as number[] | undefined)?.[0] : undefined);
      const field = String(key);
      const value = (metadata.fields as Record<string, unknown>)[field];
      if (!/^[\p{L}\p{N}][\p{L}\p{N}._:@/-]{0,191}$/u.test(field) ||
          (typeof value !== 'string' && typeof value !== 'boolean' && typeof value !== 'number' &&
            !Array.isArray(value) && (value === null || typeof value !== 'object'))) return invalid(line);
      fieldLines.set(field, line);
    }
    const evidence = lines.indexOf('<!-- oep:evidence -->', end + 1);
    if (evidence < 0) return invalid(end + 1);
    const body = lines.slice(end + 1, evidence).join('\n').replace(/^\n|\n$/g, '');
    if (body.length > 16_000 || /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(body)) return invalid(end + 2);
    const quotes: CardQuote[] = [];
    for (let index = evidence + 1; index < lines.length;) {
      if (!lines[index].trim()) { index++; continue; }
      const field = /^### ([\p{L}\p{N}][\p{L}\p{N}._:@/-]{0,191})$/u.exec(lines[index++])?.[1];
      if (!field) return invalid(index);
      const line = index + 1;
      const chunks = [];
      while (/^>(?: |$)/.test(lines[index] ?? '')) chunks.push(lines[index++].slice(2));
      if (!chunks.length || !lines[index]?.startsWith('Locator: ') || quotes.length >= 400) return invalid(index + 1);
      let anchor;
      try { anchor = JSON.parse(lines[index++].slice('Locator: '.length)); } catch { return invalid(index); }
      if (!anchor || typeof anchor.source !== 'string' || typeof anchor.locator !== 'string' ||
          (anchor.start !== undefined && (!Number.isSafeInteger(anchor.start) || anchor.start < 0))) return invalid(index);
      quotes.push({ field, quote: chunks.join('\n'), source: anchor.source, locator: anchor.locator, start: anchor.start, line });
    }
    return { card: { type, title, domain, fields: metadata.fields as Record<string, unknown>, body, quotes, fieldLines,
      titleLine: lineOf('title'), domainLine: lineOf('domain') } };
  } catch { return invalid(2); }
}

export function requiredMarkdownFields(card: CardMarkdown, required: string[]): MarkdownIssue[] {
  return required.filter(field => !Object.hasOwn(card.fields, field) || String(card.fields[field]).trim() === '').map(field =>
    ({ line: card.fieldLines.get(field) ?? 5, field, code: 'missing-evidence' }));
}

export function verifyCardMarkdown(card: CardMarkdown, schema: Snapshot['schema'], type: string, title: string,
  sources: Map<string, Segment & { ref: string }>) {
  const errors = requiredMarkdownFields(card, requiredReviewFields(schema));
  const allowed = schema.document.fields as string[];
  const missing = (field: string) => readingField(biFieldDefinition(schema, field)) ? 'missing-inference-evidence' : 'missing-evidence';
  if (card.type !== type) errors.push({ line: 2, code: 'parse' });
  if (card.title !== title && ![...sources.values()].some(source => source.text.includes(card.title))) {
    errors.push({ line: card.titleLine, code: 'invalid-name' });
  }
  const verified: { anchor: CardQuote; evidence: NonNullable<ReturnType<typeof checkProposal>['evidence']> }[] = [];
  const seen = new Set<string>();
  const supported = new Map<string, Set<number>>();
  for (const anchor of card.quotes) {
    const { field, line, quote, source, locator, start } = anchor;
    if (!allowed.includes(field)) {
      errors.push({ line, code: 'unknown-field', field });
      continue;
    }
    const definition = biFieldDefinition(schema, field);
    if (definition?.basis === 'metadata') continue;
    if (!Object.hasOwn(card.fields, field)) {
      if (!errors.some(issue => issue.field === field)) errors.push({ line, code: missing(field), field });
      continue;
    }
    seen.add(field);
    const segment = sources.get(source);
    if (!segment || segment.locator !== locator) {
      if (definition?.basis === 'assessment') continue;
      errors.push({ line, code: 'invalid-quote', field });
      continue;
    }
    const value = card.fields[field];
    const values = Array.isArray(value) ? value : [value];
    let issue: CandidateIssue | undefined = 'unsupported-value';
    let evidence: typeof verified[number]['evidence'] | undefined;
    for (const [index, entry] of values.entries()) {
      const literal = typeof entry === 'object' ? canonical(entry) : String(entry);
      const result = checkProposal({ value: literal, quote, start, segment: 0, locator }, [segment], definition);
      if (result.evidence) {
        evidence ??= result.evidence;
        const covered = supported.get(field) ?? new Set();
        covered.add(index);
        supported.set(field, covered);
      } else issue = result.issue;
    }
    if (evidence) verified.push({ anchor, evidence });
    else if (issue) errors.push({ line, code: issue, field });
  }
  for (const [field, line] of card.fieldLines) {
    if (!allowed.includes(field)) errors.push({ line, code: 'unknown-field', field });
    else if (!requiresFieldQuote(schema, field)) {
      const definition = biFieldDefinition(schema, field);
      if (definition?.basis === 'assessment' &&
          checkProposal({ value: String(card.fields[field]), quote: '' }, [], definition).issue) errors.push({ line, code: 'invalid-value', field });
    }
    else if (!seen.has(field) && !errors.some(issue => issue.field === field)) errors.push({ line, code: missing(field), field });
    else if (Array.isArray(card.fields[field]) && supported.get(field)?.size !== card.fields[field].length &&
        !errors.some(issue => issue.field === field)) errors.push({ line, code: 'unsupported-value', field });
  }
  return { errors, verified };
}
