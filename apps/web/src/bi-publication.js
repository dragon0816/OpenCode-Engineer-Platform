import { message, setText } from './i18n.js';

export const reviewEndpoint = '/api/knowledge/reviews';
export const publishedVersion = version => message('review.biPublishedVersion', { version });

export function knowledgeLink(vault, openKnowledge) {
  const link = document.createElement('button');
  link.type = 'button';
  link.className = 'knowledge-reference';
  setText(link, message('review.biOpenKnowledge'));
  link.addEventListener('click', () => openKnowledge(vault));
  return link;
}
