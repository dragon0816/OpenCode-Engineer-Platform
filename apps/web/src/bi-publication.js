import { joinText, message, setText } from './i18n.js';
import { agentName } from './agents.js';

export const reviewEndpoint = '/api/knowledge/reviews';
export const publishedVersion = version => message('review.biPublishedVersion', { version });
export const localVersion = version => message('review.localVersion', { version });

export function knowledgeLink(vault, openKnowledge) {
  const link = document.createElement('button');
  link.type = 'button';
  link.className = 'knowledge-reference';
  setText(link, message('review.biOpenKnowledge'));
  link.addEventListener('click', () => openKnowledge(vault));
  return link;
}

/**
 * The note under 「在這台 OEP 使用」 and on imported knowledge bases: which assistants can choose the knowledge base now,
 * with 「變更」 opening 管理存取 on the Knowledge page. `assistants` comes from the server ({id, name, builtin}).
 */
export function assistantsNote(assistants, change) {
  const note = document.createElement('p');
  note.className = 'knowledge-assistants';
  note.dataset.knowledgeAssistants = (assistants ?? []).map(({ id }) => id).join(' ');
  const names = (assistants ?? []).map(agentName);
  const text = document.createElement('span');
  setText(text, names.length ? message('review.assistantsCanChoose') : message('review.assistantsNone'));
  note.append(text);
  if (names.length) {
    // Assistant names are the owner's content, not UI text.
    const list = document.createElement('span');
    list.dataset.uiContent = '';
    setText(list, joinText(names, '、'));
    note.append(list);
  }
  if (change) {
    const link = document.createElement('button');
    link.type = 'button';
    link.className = 'knowledge-reference';
    link.dataset.knowledgeAssistantsChange = '';
    setText(link, message('review.assistantsChange'));
    link.addEventListener('click', change);
    note.append(' ', link);
  }
  return note;
}
