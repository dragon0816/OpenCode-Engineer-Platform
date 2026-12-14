import { createHash } from 'node:crypto';

export type Passage = { id: string; source: string; locator: string; sha256: string; text: string };
export type AskInput = { question: string; revision: string; passages: readonly Passage[] };
export type Citation = { passageID: string; source: string; locator: string; sha256: string; quote: string };
export type AskResult =
  | { state: 'verified'; revision: string; citations: Citation[] }
  | { state: 'abstain'; reason: 'no-evidence' }
  | { state: 'error'; reason: 'invalid-citation' };

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

export function sourceQuote(text: string, quote: string, position?: number) {
  if (!quote.trim() || !quote.isWellFormed()) return;
  if (position === undefined ? text.includes(quote) : text.startsWith(quote, position)) return quote;

  const needle = quote.trim().normalize('NFC').replace(/\s+/gu, ' ');
  const starts = new Map<number, number>();
  const ends = new Map<number, number>();
  let normalized = '';
  for (const { segment, index } of graphemes.segment(text)) {
    if (!/^\s+$/u.test(segment) || !normalized.endsWith(' ')) {
      starts.set(normalized.length, index);
      normalized += /^\s+$/u.test(segment) ? ' ' : segment.normalize('NFC');
    }
    ends.set(normalized.length, index + segment.length);
  }
  for (let match = normalized.indexOf(needle); match !== -1; match = normalized.indexOf(needle, match + 1)) {
    const start = starts.get(match);
    const end = ends.get(match + needle.length);
    if (start !== undefined && end !== undefined && (position === undefined || start === position)) return text.slice(start, end);
  }
}

// Characters a converted source and a model's copy of it write differently: typographic and ASCII quotation marks,
// dashes, CJK sentence punctuation. Full-width and compatibility forms are folded by NFKC first.
const punctuation = new Map<string, string>([
  ...[...'“”„‟«»「」『』〝〞〟'].map(mark => [mark, '"'] as const),
  ...[...'‘’‚‛‹›'].map(mark => [mark, "'"] as const),
  ...[...'‐‑‒–—―−'].map(mark => [mark, '-'] as const),
  ['。', '.'], ['、', ','], ['・', '·'], ['…', '...'],
]);
// Never compared: spacing (a conversion breaks CJK lines and spreads letters; a model joins them), zero-width marks, soft
// hyphens, and the Markdown a conversion adds around text (emphasis, code, escapes, table pipes).
const ignored = /[\s­​-‍⁠﻿*`\\|]/u;
const fold = (segment: string) => [...segment.normalize('NFKC').toLowerCase()]
  .map(character => ignored.test(character) ? '' : punctuation.get(character) ?? character).join('');

/**
 * `sourceQuote`, also accepting a copy that differs from the source only in formatting: spacing and line breaks,
 * full- and half-width forms, letter case, quotation marks and dashes, CJK sentence punctuation and Markdown marks.
 * The result is always the exact text of `text` (from the first to the last compared character), so the quote still has
 * to be in the source; only how it was written may differ. Used by 「請 AI 幫我修」 (1.0.64), whose model copies the
 * converted source loosely.
 */
export function looseSourceQuote(text: string, quote: string) {
  const exact = sourceQuote(text, quote);
  if (exact || !quote.isWellFormed()) return exact;
  const needle = fold(quote);
  if (!needle) return;
  const starts: number[] = [];
  const ends: number[] = [];
  let folded = '';
  for (const { segment, index } of graphemes.segment(text)) {
    const part = fold(segment);
    for (let offset = 0; offset < part.length; offset++) {
      starts.push(index);
      ends.push(index + segment.length);
    }
    folded += part;
  }
  const match = folded.indexOf(needle);
  if (match === -1) return;
  return text.slice(starts[match], ends[match + needle.length - 1]);
}

export function verifyCitations(input: AskInput, proposed: readonly Citation[]): AskResult {
  if (!input.passages.length || !proposed.length) return { state: 'abstain', reason: 'no-evidence' };
  const passages = new Map(input.passages.map((passage) => [passage.id, passage]));
  const error = { state: 'error', reason: 'invalid-citation' } as const;
  if (passages.size !== input.passages.length) return error;
  const citations: Citation[] = [];
  for (const proposal of proposed) {
    const passage = passages.get(proposal.passageID);
    if (!passage || proposal.source !== passage.source || proposal.locator !== passage.locator ||
        proposal.sha256 !== passage.sha256 || createHash('sha256').update(passage.text).digest('hex') !== passage.sha256) return error;
    const quote = sourceQuote(passage.text, proposal.quote);
    if (!quote) return error;
    citations.push({ passageID: passage.id, source: passage.source, locator: passage.locator, sha256: passage.sha256, quote });
  }
  return { state: 'verified', revision: input.revision, citations };
}
