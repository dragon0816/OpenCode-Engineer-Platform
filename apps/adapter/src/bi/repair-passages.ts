import { searchTerms } from '../../../../packages/knowledge/src/retrieval.ts';
import { looseSourceQuote } from '../../../../packages/contracts/src/evidence.ts';

export type RepairPassage = { index: number; text: string };

const tokens = (text: string) => {
  const { words, parts, specs, singles } = searchTerms(text);
  // A hint of one Han character has no two-character words; match it by the character itself.
  return [...words, ...parts, ...specs, ...(words.length || parts.length || specs.length ? [] : singles)];
};

/**
 * The converted passages shown to 「請 AI 幫我修」 for one card finding. The card's current passage comes first, then the
 * passages that share the most terms with the card (its name, the field's value and rule, the rejected quote), then the
 * start of the source, `limit` passages in all. Before 1.0.63 the AI saw only the first eight passages, so a correct
 * sentence later in a long source was never offered and the answer was 「AI 找不到可以核對的修正建議」 (field report on
 * 1.0.62). A passage longer than `width` is cut to the part around its first match; the proposed quote is still checked
 * against the whole passage.
 */
export function repairPassages(segments: readonly { text: string }[], hints: readonly (string | undefined)[], prior?: number,
  limit = 8, width = 2200): RepairPassage[] {
  const phrases = [...new Set(hints.map(hint => hint?.trim()).filter((hint): hint is string => Boolean(hint)))];
  const wanted = new Set(tokens(phrases.join('\n')));
  const scored = segments.map(({ text }, index) => {
    const own = new Set(tokens(text));
    let score = [...own].filter(token => wanted.has(token)).length;
    // A whole phrase from the card (its name or value) weighs more than scattered terms.
    const folded = text.toLowerCase();
    for (const phrase of phrases) if (folded.includes(phrase.toLowerCase())) score += 100;
    return { index, score };
  });
  const chosen: number[] = [];
  const add = (index: number) => {
    if (chosen.length < limit && index >= 0 && index < segments.length && !chosen.includes(index)) chosen.push(index);
  };
  if (prior !== undefined && Number.isSafeInteger(prior)) add(prior);
  for (const { index } of scored.filter(({ score }) => score > 0).sort((a, b) => b.score - a.score || a.index - b.index)) add(index);
  for (let index = 0; index < segments.length && chosen.length < limit; index++) add(index);
  const words = searchTerms(phrases.join('\n')).words;
  return chosen.sort((a, b) => a - b).map(index => ({ index, text: excerpt(segments[index].text, phrases, words, width) }));
}

function excerpt(text: string, phrases: readonly string[], words: readonly string[], width: number) {
  if (text.length <= width) return text.toWellFormed();
  const lower = text.toLowerCase();
  // A whole phrase from the card places the cut; single words (which may also start unrelated words) only when none does.
  const found = (positions: number[]) => positions.filter(position => position >= 0);
  const phraseAt = found(phrases.map(phrase => lower.indexOf(phrase.toLowerCase())));
  const positions = phraseAt.length ? phraseAt : found(words.map(word => lower.indexOf(word)));
  const first = positions.length ? Math.min(...positions) : 0;
  const start = Math.max(0, Math.min(first - Math.floor(width / 4), text.length - width));
  return text.slice(start, start + width).toWellFormed();
}

export type RepairProposal = { value: string; quote: string; segment: number };

/**
 * Places the AI's suggestion in the source (1.0.64, after 「AI 找不到可以核對的修正建議」 on 1.0.63 although the source held
 * the sentence). The model copies the converted text loosely (spacing and line breaks, full- or half-width forms,
 * quotation marks, Markdown marks) and sometimes numbers the passages from 0 instead of using their `index`. So the quote
 * (for a card title, the value) is looked up with `looseSourceQuote` in the passage the model named and then in the other
 * passages it was shown, and replaced by the exact source text. It must still be in one of those passages: nothing is
 * accepted that the source does not say. `mapValue` also replaces a text value by its exact wording in the quote.
 *
 * `verbatim` (a fact field, whose value must be written in its quote): a value that adds words after what the quote
 * says, such as 「可依序掃描多個路徑的指令」 for a quote with 「可依序掃描多個路徑」 (company test PC, 1.0.64), is cut back to
 * the quote's own wording, when that keeps most of the value. Before, the card check refused it as unsupported and the
 * page said 「AI 找不到可以核對的修正建議」. The person still confirms the proposal.
 */
export function locateRepair(proposal: RepairProposal, segments: readonly { text: string }[], shown: readonly RepairPassage[],
  { title = false, mapValue = false, verbatim = false } = {}): RepairProposal | undefined {
  const indexes = shown.map(({ index }) => index).filter(index => index >= 0 && index < segments.length);
  const order = indexes.includes(proposal.segment) ? [proposal.segment, ...indexes.filter(index => index !== proposal.segment)] : indexes;
  const wanted = title ? proposal.value : proposal.quote;
  if (!wanted.trim()) return indexes.includes(proposal.segment) && !title ? proposal : undefined;
  for (const segment of order) {
    const found = looseSourceQuote(segments[segment].text, wanted);
    if (!found) continue;
    if (title) return { ...proposal, value: found, segment, quote: proposal.quote && looseSourceQuote(segments[segment].text, proposal.quote) || '' };
    const value = mapValue && !found.includes(proposal.value) ? looseSourceQuote(found, proposal.value) ?? proposal.value : proposal.value;
    return { value: verbatim && !found.includes(value) ? writtenPrefix(found, value) ?? value : value, quote: found, segment };
  }
}

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const han = /\p{Script=Han}/u;
const digit = /\p{N}/u;

/**
 * The longest start of `value` that `quote` says (loosely written, returned as the quote's exact text), when it keeps
 * at least 60 % and 4 characters of the value. Only Chinese words after it are dropped (「的指令」): a cut in Latin
 * text drops whole words (「of pathways」), so it is not made there. It never ends right after a number and drops no
 * digit (a number and its unit are what such a value is about).
 */
export function writtenPrefix(quote: string, value: string) {
  const parts = [...graphemes.segment(value.trim())].map(({ segment }) => segment);
  const least = Math.max(4, Math.ceil(parts.length * 0.6));
  for (let length = parts.length - 1; length >= least; length--) {
    if (!han.test(parts[length])) continue;
    if (parts.slice(length).some(part => digit.test(part))) return;
    const kept = parts.slice(0, length).join('').trimEnd();
    // What follows a number is its unit or qualifier (「10 公尺以上」 is not 「10」).
    if (!kept || digit.test(kept.at(-1)!)) continue;
    const found = looseSourceQuote(quote, kept);
    if (found) return found.trim();
  }
}
