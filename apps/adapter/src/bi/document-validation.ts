// Ported from dragon0816/agentic-engineering-platform feature_plugins/bi_knowledge/python/aep_bi/cards/extract.py @ 861d0c0ca0813073f3944d4aff88818980beff2a, used with the rights holder's permission
import { sourceQuote } from '../../../../packages/contracts/src/evidence.ts';
import type { DomainAssignment } from '../../../../packages/knowledge/src/bi/domains.ts';
import type { FieldDefinition } from '../../../../packages/knowledge/src/bi/schema-template.ts';
import type { Chunk, Segment } from './document-worker.ts';
import type { OcrProvenance } from './document-ocr.ts';
import { locateRepair, type RepairPassage, type RepairProposal } from './repair-passages.ts';

// Adapt the AEP extractor's evidence_not_found check to OEP's verbatim verifier.
export type CandidateIssue = 'missing-evidence' | 'missing-inference-evidence' | 'invalid-quote' | 'unsupported-value' | 'invalid-value' | 'unknown-field' |
  'invalid-name' | 'conflicting-value' | 'duplicate' | 'base-changed';
type Finding = { code: CandidateIssue; field?: string };
type VerifiedField = { value: string; quote: string; locator: string; segment: number; start: number; ocr?: OcrProvenance;
  basis?: 'inference' };
type Proposal = { value: string; quote: string; locator?: string; segment?: number; start?: number };
type DiscardReason = 'incorrect' | 'duplicate' | 'irrelevant' | 'other';
export type CandidateDecision =
  | { action: 'edit' | 'drop' | 'assessment'; field: string; at: string; before: Proposal[] }
  | { action: 'discard'; at: string; reason?: DiscardReason; note?: string }
  | { action: 'rename'; at: string; before: string }
  | { action: 'ignore-unknown'; at: string }
  | { action: 'markdown' | 'restore'; at: string };
export type DocumentCandidate = { id: string; name: string; state: 'pass' | 'needs-attention' | 'awaiting-review' | 'discarded';
  domainAssignment?: DomainAssignment;
  markdownBody?: string;
  fields: Record<string, string>; evidence: Record<string, VerifiedField>; issues: Finding[];
  proposals?: Record<string, Proposal[]>;
  decisions?: CandidateDecision[] };
type PartialCandidate = { name: string; fields: Map<string, VerifiedField>; failures: Map<string, CandidateIssue>;
  assessments: Map<string, string>; issues: Finding[]; proposals: Map<string, Proposal[]> };

const object = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const cleanText = (value: unknown, max: number): value is string => typeof value === 'string' && value.length <= max &&
  Boolean(value.trim()) && value.isWellFormed() && !/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(value);

export function modelCandidates(content: string) {
  const result: unknown = JSON.parse(content.trim().replace(/^\x60{3}(?:json)?\s*([\s\S]*?)\s*\x60{3}$/i, '$1'));
  if (!object(result) || !Array.isArray(result.candidates) || result.candidates.length > 6 ||
      !result.candidates.every((item) => object(item) && object(item.fields))) throw new Error('Invalid extraction output');
  return result.candidates as { name?: unknown; fields: Record<string, unknown> }[];
}

/**
 * Reads a helper's candidates.json for a group of chunks. It has the Gateway's candidate shape; each candidate is then
 * checked against its chunk with the same verbatim evidence rules as a Gateway candidate.
 */
export function assistantCandidates(value: unknown) {
  if (!object(value) || !Array.isArray(value.candidates) ||
      !value.candidates.every((item) => object(item) && object(item.fields))) throw new Error('Invalid extraction output');
  return value.candidates as ReturnType<typeof modelCandidates>;
}

// Older definitions represented inference with the judgement class alone.
export const readingField = (field?: FieldDefinition) => field?.basis === 'inference' ||
  field?.basis === undefined && field?.class === 'judgement';

const normalized = (value: string) => value.normalize('NFKC').toLowerCase();
const enumKey = (value: string) => normalized(value).trim().replace(/[\s_-]+/gu, '');
const hasTerm = (text: string, term: string) => {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'u').test(text) ||
    (/\p{Script=Han}/u.test(term) && text.includes(term));
};

function writtenValue(value: string, quote: string, definition?: FieldDefinition, inference = false) {
  if (!cleanText(value, 1000)) return false;
  if (inference && normalized(value.trim()) === 'unknown') return false;
  if (!definition) return quote.includes(value);
  const text = normalized(quote);
  const wanted = normalized(value.trim());
  switch (definition.kind) {
    case 'int':
    case 'float': {
      const literal = definition.kind === 'float' ? wanted.replace(/%$/u, '').trim() : wanted;
      if (!/^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/u.test(literal)) return false;
      const amount = Number(literal.replaceAll(',', ''));
      if (!Number.isFinite(amount) || (definition.kind === 'int' && !Number.isInteger(amount))) return false;
      if (definition.range && (amount < definition.range[0] || amount > definition.range[1])) return false;
      if (inference) return true;
      const numbers = /(?<![\d.])[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:e[+-]?\d+)?(?![\d.]\d)\s*([兆億萬]?)/gu;
      const read = (match: string) => Number(match.replaceAll(',', ''));
      const amounts: number[] = [];
      const scales = new Map([['兆', 10_000], ['億', 1], ['萬', 0.0001]]);
      let pending = 0;
      for (const [match, scale] of text.matchAll(numbers)) {
        const written = read((scale ? match.slice(0, -1) : match).trim());
        amounts.push(written);
        if (scale) {
          const scaled = written * scales.get(scale)!;
          amounts.push(scaled, pending + scaled);
          pending = scale === '兆' ? scaled : 0;
        } else pending = 0;
      }
      return amounts.some(number => Math.abs(amount - number) <= 1e-9 * Math.max(1, Math.abs(number)));
    }
    case 'date': {
      const dates = /(?<!\d)(?:民國)?(\d{2,4})[-/.年](\d{1,2})[-/.月](\d{1,2})(?:日)?(?!\d)|(?<!\d)(\d{4})(\d{2})(\d{2})(?!\d)/gu;
      const date = ([, year, month, day, compactYear, compactMonth, compactDay]: string[]) => {
        const numeric = Number(year ?? compactYear);
        return [String(numeric < 200 ? numeric + 1911 : numeric).padStart(4, '0'),
          (month ?? compactMonth).padStart(2, '0'), (day ?? compactDay).padStart(2, '0')].join('-');
      };
      const proposed = [...wanted.matchAll(dates)][0];
      if (!proposed || proposed[0] !== wanted) return false;
      const iso = date(proposed);
      const parsed = new Date(iso);
      return Number.isFinite(+parsed) && parsed.toISOString().startsWith(iso + 'T') &&
        (inference || [...text.matchAll(dates)].some(match => date(match) === iso));
    }
    case 'enum': {
      const terms = (definition.options ?? []).flatMap(option => {
        const aliases = Object.entries(definition.aliases ?? {}).filter(([, target]) => target === option).map(([alias]) => alias);
        const names = [option, ...aliases].map(normalized);
        return names.some(name => enumKey(name) === enumKey(wanted)) ? names : [];
      });
      const allowed = definition.options?.length ? terms : [wanted];
      return inference ? allowed.length > 0 : allowed.some(term => hasTerm(text, term));
    }
    case 'bool': return (wanted === 'true' || wanted === 'false') && (inference || hasTerm(text, wanted));
    default: return inference || quote.includes(value);
  }
}

export function checkProposal(proposal: Proposal, segments: Segment[],
  definition?: FieldDefinition, part?: Chunk[number]): { evidence?: VerifiedField; issue?: CandidateIssue; metadata?: true; assessment?: true } {
  if (definition?.basis === 'metadata') return cleanText(proposal.value, 1000) ? { metadata: true } : { issue: 'invalid-value' };
  const assessment = definition?.basis === 'assessment';
  const inference = readingField(definition) || assessment;
  if (assessment && !writtenValue(proposal.value, '', definition, true)) return { issue: 'invalid-value' };
  const optional = { assessment: true } as const;
  if (!cleanText(proposal.quote, 1200)) return assessment ? optional : { issue: inference ? 'missing-inference-evidence' : 'missing-evidence' };
  const index = proposal.segment;
  const segment = index === undefined ? undefined : segments[index];
  if (!segment || index === undefined || proposal.locator !== undefined && proposal.locator !== segment.locator) {
    return assessment ? optional : { issue: 'invalid-quote' };
  }
  const quoted = part ? sourceQuote(part.text, proposal.quote) : proposal.quote;
  const quote = quoted && sourceQuote(segment.text, quoted, proposal.start);
  if (!quote || quote.length > 1200) return assessment ? optional : { issue: 'invalid-quote' };
  const start = proposal.start ?? segment.text.indexOf(quote);
  if (!writtenValue(proposal.value, quote, definition, inference)) return { issue: inference ? 'invalid-value' : 'unsupported-value' };
  return { evidence: { value: proposal.value, quote, locator: segment.locator, segment: index, start,
    ...(inference && { basis: 'inference' as const }),
    ...(segment.ocr && { ocr: segment.ocr }) } };
}

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const length = (text: string) => [...graphemes.segment(text.trim())].length;
const readValue = (definition?: FieldDefinition) => ['int', 'float', 'date', 'enum', 'bool'].includes(definition?.kind ?? '');

/**
 * The repair of an `unsupported-value` on a written text field without the model: the proposal's own quote, when the
 * source says it there and the quote plausibly is the value, becomes the value (OEP 1.0.65). The quote is what the source
 * says; the value had changed a word of it (1.2.11 field report: value 「synthetic bench signal widget」, quote 「fictional
 * bench signal widget」; the model answered nothing and the page said 「AI 找不到可以核對的修正建議」 after about 160 s).
 * A quote more than twice as long as the value is a sentence around it (「ISO 9001」 in a whole sentence), not the value:
 * the model picks the value out of it. Numbers, dates, choices, readings and assessments also go to the model.
 */
export function quoteAsValue(prior: Proposal | undefined, segments: Segment[], definition?: FieldDefinition) {
  if (!prior?.quote || prior.segment === undefined || definition?.basis === 'metadata' || definition?.basis === 'assessment' ||
    readingField(definition) || readValue(definition)) return;
  if (prior.value.trim() && length(prior.quote) > 2 * length(prior.value)) return;
  const { evidence } = checkProposal({ value: prior.quote, quote: prior.quote, segment: prior.segment, locator: prior.locator },
    segments, definition);
  if (!evidence || evidence.quote === prior.value) return;
  return { value: evidence.quote, quote: evidence.quote, segment: prior.segment };
}

/**
 * The repair proposal for a card field: the quote itself when it is the value (`quoteAsValue`), otherwise the model's
 * proposal (`ask`), found in the passages it was shown and checked like an extracted field. Undefined when nothing
 * checks out.
 */
export async function fieldRepair(code: string, prior: Proposal | undefined, segments: Segment[], shown: readonly RepairPassage[],
  definition: FieldDefinition | undefined, ask: () => Promise<RepairProposal | undefined>) {
  const quoted = code === 'unsupported-value' ? quoteAsValue(prior, segments, definition) : undefined;
  if (quoted) return quoted;
  const proposal = await ask();
  const located = proposal && locateRepair(proposal, segments, shown, { mapValue: !readValue(definition),
    verbatim: !readingField(definition) && definition?.basis !== 'assessment' && !readValue(definition) });
  if (!located) return;
  const result = checkProposal(located, segments, definition);
  return result.issue ? undefined : { ...located, quote: result.evidence?.quote ?? '' };
}

const quotationMarks = new Map([['「', '」'], ['『', '』'], ['“', '”'], ['‘', '’'], ['"', '"'], ["'", "'"]]);

function modelQuotation(text: string, proposed: string) {
  const original = sourceQuote(text, proposed);
  if (original) return original;
  const trimmed = proposed.trim();
  if (trimmed.length > 2 && quotationMarks.get(trimmed[0]) === trimmed.at(-1)) {
    return sourceQuote(text, trimmed.slice(1, -1));
  }
}

export function verifyCandidate(candidate: ReturnType<typeof modelCandidates>[number], chunk: Chunk, segments: Segment[],
  fields: string[], definitions: ReadonlyMap<string, FieldDefinition | undefined>): PartialCandidate {
  const proposedName = cleanText(candidate.name, 300) ? candidate.name : '';
  const name = proposedName && (chunk.some(({ text }) => text.includes(proposedName)) ? proposedName :
    chunk.map(({ text }) => modelQuotation(text, proposedName)).find(Boolean)) || '';
  const found: PartialCandidate = { name, fields: new Map(), failures: new Map(), assessments: new Map(),
    issues: name ? [] : [{ code: 'invalid-name' }], proposals: new Map() };
  if (Object.keys(candidate.fields).some(field => !fields.includes(field) && definitions.get(field)?.basis !== 'metadata')) {
    found.issues.push({ code: 'unknown-field' });
  }
  for (const field of fields) {
    const entry = Object.hasOwn(candidate.fields, field) ? candidate.fields[field] : undefined;
    if (!object(entry)) {
      found.failures.set(field, 'missing-evidence');
      continue;
    }
    const part = chunk.find(({ id }) => id === entry.segment);
    const definition = definitions.get(field);
    const structured = typeof entry.value === 'number' && Number.isFinite(entry.value) &&
      (definition?.kind === 'int' || definition?.kind === 'float') || typeof entry.value === 'boolean' && definition?.kind === 'bool';
    const value = cleanText(entry.value, 1000) || structured ? String(entry.value) : '';
    if ((readingField(definition) || definition?.basis === 'assessment') &&
        (entry.basis === 'unknown' || normalized(value.trim()) === 'unknown')) continue;
    const proposedQuote = cleanText(entry.quote, 1200) ? entry.quote : '';
    // Remove model-added quotation marks only when the specified excerpt contains the exact interior.
    const quote = part && proposedQuote ? modelQuotation(part.text, proposedQuote) ?? proposedQuote : proposedQuote;
    const segment = part ? Number(part.id.split('.')[0]) - 1 : undefined;
    const sourceSegment = segment === undefined ? undefined : segments[segment];
    const start = quote && sourceSegment ? sourceSegment.text.indexOf(quote) : -1;
    const proposal = { value, quote, segment, locator: sourceSegment?.locator, ...(start >= 0 && { start }) };
    found.proposals.set(field, [proposal]);
    const result = checkProposal(proposal, segments, definition, part);
    if (result.evidence) found.fields.set(field, result.evidence);
    else if (result.assessment) {
      found.assessments.set(field, value);
      found.proposals.delete(field);
    }
    else found.failures.set(field, result.issue!);
  }
  return found;
}

export function consolidate(partials: PartialCandidate[], identities: string[], fields: string[], required: string[],
  definitions: ReadonlyMap<string, FieldDefinition | undefined>): DocumentCandidate[] {
  const merged = new Map<string, PartialCandidate>();
  for (const [index, candidate] of partials.entries()) {
    const id = identities[index] || 'incomplete-' + index;
    const prior = merged.get(id);
    if (!prior) { merged.set(id, candidate); continue; }
    prior.issues.push(...candidate.issues);
    for (const [field, proposals] of candidate.proposals) {
      const existing = prior.proposals.get(field) ?? [];
      for (const proposal of proposals) {
        if (existing.length < 8 && !existing.some(item => item.value === proposal.value && item.quote === proposal.quote &&
            item.segment === proposal.segment)) existing.push(proposal);
      }
      prior.proposals.set(field, existing);
    }
    for (const [field, evidence] of candidate.fields) {
      const previous = prior.fields.get(field);
      if (!previous) prior.fields.set(field, evidence);
      else if (previous.value !== evidence.value) prior.issues.push({ code: 'conflicting-value', field });
      if (prior.assessments.has(field) && prior.assessments.get(field) !== evidence.value) {
        prior.issues.push({ code: 'conflicting-value', field });
      }
    }
    for (const [field, value] of candidate.assessments) {
      const previous = prior.assessments.get(field) ?? prior.fields.get(field)?.value;
      if (previous === undefined) prior.assessments.set(field, value);
      else if (previous !== value) prior.issues.push({ code: 'conflicting-value', field });
    }
    for (const [field, code] of candidate.failures) {
      if (code !== 'missing-evidence' || !prior.failures.has(field)) prior.failures.set(field, code);
    }
  }
  return [...merged].map(([id, candidate]) => {
    const issues = [...candidate.issues];
    for (const field of fields) {
      const code = candidate.failures.get(field);
      const definition = definitions.get(field);
      if (required.includes(field) && !candidate.fields.has(field) && !candidate.assessments.has(field) ||
          code && code !== 'missing-evidence') {
        const missing = definition?.basis === 'assessment' ? 'invalid-value' : readingField(definition) ?
          'missing-inference-evidence' : 'missing-evidence';
        issues.push({ code: code === undefined || code === 'missing-evidence' ? missing : code, field });
      }
    }
    const disputed = new Set(issues.filter(({ code }) => code === 'conflicting-value').map(({ field }) => field));
    const evidence = Object.fromEntries([...candidate.fields].filter(([field]) => !disputed.has(field)));
    return { id, name: candidate.name, evidence, issues, proposals: Object.fromEntries(candidate.proposals),
      state: issues.length ? 'needs-attention' : 'pass',
      fields: Object.fromEntries(fields.filter(field => Object.hasOwn(evidence, field) ||
          !disputed.has(field) && candidate.assessments.has(field) || required.includes(field))
        .map(field => [field, Object.hasOwn(evidence, field) ? evidence[field].value :
          disputed.has(field) ? '' : candidate.assessments.get(field) ?? ''])) };
  });
}
