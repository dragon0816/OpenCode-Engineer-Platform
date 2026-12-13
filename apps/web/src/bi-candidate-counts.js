/**
 * The ingest summary's card counts. Cards, not candidates: two candidates for the same card count once, as review shows
 * them (field report on 1.0.62: 「1 張可送審、1 張需處理」 for one card in review). A card that has a candidate ready for
 * review and another that needs attention is counted as ready, and `both` says how many such cards there are.
 */
export function candidateCardCounts(candidates) {
  const cards = states => new Set(candidates.filter(candidate => states.includes(candidate.state)).map(candidate => candidate.id));
  const accepted = cards(['pass', 'awaiting-review']);
  const held = cards(['needs-attention']);
  const both = [...held].filter(id => accepted.has(id)).length;
  return { accepted: accepted.size, held: held.size - both, both };
}
