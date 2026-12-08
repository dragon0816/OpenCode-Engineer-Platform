import { editionDomains } from '../../../../packages/knowledge/src/portable.ts';
import type { Domain } from '../../../../packages/knowledge/src/bi/domains.ts';
import type { Snapshot } from '../../../../packages/knowledge/src/snapshot.ts';

/**
 * Whether an attachment target still has its card or category. The Dashboard of the whole knowledge base always does.
 * Attachments of deleted cards and categories are never copied into a review or edition, published, or shown.
 */
export function liveAttachmentTargets(cards: Iterable<string>, domains: Iterable<string>) {
  const liveCards = new Set(cards);
  const liveDomains = new Set(domains);
  return (target: string) => target === 'dashboard:' || target.startsWith('card:') && liveCards.has(target.slice(5)) ||
    target.startsWith('dashboard:') && liveDomains.has(target.slice(10));
}

/** The live targets of an edition: its cards and the categories it lists (`extra` are the categories frozen with it). */
export function editionAttachmentTargets(snapshot: Snapshot, extra: Domain[] = []) {
  return liveAttachmentTargets(snapshot.cards.map(({ id }) => id), editionDomains(snapshot, extra).map(({ id }) => id));
}
