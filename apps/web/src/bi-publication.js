import { message, resolveText, setText } from './i18n.js';

export const reviewEndpoint = '/api/knowledge/reviews';
export const publishedVersion = version => message('review.biPublishedVersion', { version });

export function confirmBiPublication(signal) {
  return !signal.aborted && window.confirm(resolveText(message('review.biPublishConfirm')));
}

export function knowledgeLink(vault, openKnowledge) {
  const link = document.createElement('button');
  link.type = 'button';
  link.className = 'knowledge-reference';
  setText(link, message('review.biOpenKnowledge'));
  link.addEventListener('click', () => openKnowledge(vault));
  return link;
}
