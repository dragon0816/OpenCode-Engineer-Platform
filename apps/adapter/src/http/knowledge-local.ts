// Review actions for the builder's three ways out: 「在這台 OEP 使用」, 「匯出離線檔」 and 「發布」 (DECISIONS 2026-12-01).
import { PortableError } from '../../../../packages/knowledge/src/portable.ts';
import { identifier, sha256 } from '../../../../packages/knowledge/src/snapshot.ts';
import type { KnowledgeStore } from '../../../../packages/knowledge/src/store.ts';
import type { LocalKnowledgeEditions } from '../knowledge-local.ts';
import type { WebStore } from '../runs/web-store.ts';
import { HttpError } from './errors.ts';
import { portableFailure, type PortableContext } from './knowledge-portable.ts';

function reviewId(value: unknown) {
  if (typeof value !== 'string' || !identifier.test(value)) throw new HttpError(400, 'review-failed');
  return value;
}

/**
 * Publishes an approved review as this OEP's active edition. A local edition stays out of Git publishing and is labelled
 * "local / not published"; Publish on the same review later turns it into a published edition.
 */
export function publishReviewEdition(store: KnowledgeStore, editions: LocalKnowledgeEditions, id: string, localEdition: boolean,
  onPromoted?: (vault: string, revision: string) => void) {
  const review = store.reviewStatus(id);
  if (!review) throw new Error('Review is unavailable');
  const vault = String(review.vault);
  if (localEdition) {
    if (review.publication && !editions.isLocal(vault, String(review.publication))) throw new Error('Review is already published');
    editions.markLocal(vault, 'review-' + sha256(id));
  } else if (!review.publication) editions.clearLocal(vault, 'review-' + sha256(id));
  const result = store.publishReview(id, undefined, editions.exportedAt(id));
  if (!localEdition && review.publication && editions.isLocal(vault, result.revision)) {
    editions.clearLocal(vault, result.revision);
    onPromoted?.(vault, result.revision);
  }
  return { ...result, vault, localEdition };
}

/**
 * 「在這台 OEP 使用」 and an imported offline file make the knowledge base usable right away: Main, and the assistant that
 * asked for the build (if any), can choose it. Grants of other assistants stay; the owner changes them in 管理存取.
 * Returns every active assistant that can choose the knowledge base now, for the note under the button.
 */
export function grantKnowledgeUse(store: WebStore, vault: string, builder?: string) {
  for (const agent of new Set(['main', ...(builder ? [builder] : [])])) store.grantKnowledgeRead(agent, vault);
  return store.knowledgeReaders(vault);
}

/** The assistant whose conversation asked BI to build this review (a delegated build), if any. */
export function reviewBuilder(store: WebStore, reviewId: string) {
  const parent = store.delegations.publicationParent(reviewId);
  return parent?.parentStore === 'web' ? store.sessionAgent(parent.parentSessionId) : undefined;
}

/** Adds the local-edition flag to review rows and review progress, and who can choose the edition. */
export function withLocalEdition<T extends { vault?: unknown; publication?: unknown }>(editions: LocalKnowledgeEditions, row: T, vault = row.vault,
  readers?: (vault: string) => { id: string; name: string; builtin: string | null }[]) {
  const localEdition = typeof vault === 'string' && typeof row.publication === 'string' && editions.isLocal(vault, row.publication);
  return { ...row, localEdition, ...(typeof vault === 'string' && typeof row.publication === 'string' && readers && { assistants: readers(vault) }) };
}

/** Downloads an approved review as an offline `.oepkb`, before or after it is used or published. */
export function reviewExport(store: KnowledgeStore, editions: LocalKnowledgeEditions, context: PortableContext,
  input: Record<string, unknown>, preview: boolean, now = () => new Date()) {
  if (Object.keys(input).some(key => key !== 'id')) throw new HttpError(400, 'review-failed');
  const id = reviewId(input.id);
  const review = store.reviewStatus(id);
  if (!review) throw new HttpError(404, 'review-failed');
  const vault = String(review.vault);
  const publishedAt = editions.exportedAt(id) ?? now().toISOString();
  let result;
  try {
    result = store.exportReviewPortable(id, { publishedAt, domains: context.domains(vault), secret: context.secret,
      benchmarkScore: typeof review.publication === 'string' ? context.benchmarkScore?.(vault, review.publication) : undefined });
  } catch (error) {
    if (error instanceof PortableError) portableFailure(error);
    throw new HttpError(409, 'review-failed');
  }
  if (preview) return { preview: { title: result.title, revision: result.revision, published: result.published, originalCount: 0 } } as const;
  if (!result.published) editions.recordExport(id, publishedAt);
  return { download: { name: 'knowledge-' + sha256(result.vault + '\0' + result.revision).slice(0, 12) + '.oepkb', data: result.data,
    sha256: sha256(result.data) } } as const;
}
