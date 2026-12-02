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
 * with 「變更」 opening 管理存取 on the Knowledge page. `assistants` comes from the server ({id, name, builtin}). With `vault`
 * the note follows later grant changes (refreshAssistantsNotes), so it never names an assistant that lost the knowledge base.
 */
export function assistantsNote(assistants, change, vault) {
  const note = document.createElement('p');
  note.className = 'knowledge-assistants';
  if (vault) note.dataset.knowledgeVault = vault;
  const names = document.createElement('span');
  note.append(names);
  fillNames(names, note, assistants);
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

function fillNames(target, note, assistants) {
  note.dataset.knowledgeAssistants = (assistants ?? []).map(({ id }) => id).join(' ');
  const names = (assistants ?? []).map(agentName);
  const text = document.createElement('span');
  setText(text, names.length ? message('review.assistantsCanChoose') : message('review.assistantsNone'));
  target.replaceChildren(text);
  if (names.length) {
    // Assistant names are the owner's content, not UI text.
    const list = document.createElement('span');
    list.dataset.uiContent = '';
    setText(list, joinText(names, '、'));
    target.append(list);
  }
}

/**
 * Brings every assistants note on the page up to date after a grant change (管理存取, assistant settings, 「在這台 OEP
 * 使用」). `agents` is the /api/agents list: active assistants whose knowledge reads include the note's vault can choose it.
 */
export function refreshAssistantsNotes(agents, root = document) {
  for (const note of root.querySelectorAll('.knowledge-assistants[data-knowledge-vault]')) {
    const vault = note.dataset.knowledgeVault;
    const readers = (agents ?? []).filter(agent => agent.state === 'active' && agent.knowledgeReads?.includes(vault));
    if (readers.map(({ id }) => id).join(' ') === note.dataset.knowledgeAssistants) continue;
    fillNames(note.firstElementChild, note, readers);
  }
}
