// The read-only card panel (design §1): header (id, title, tags, relations), sections, and the raw-data references,
// each opening the raw file in OEP's document preview (nav.open target 'repo-file', design §6.2).
import { fill, h } from './dom.js';
import { describe } from './errors.js';
import { t } from './i18n.js';
import { app } from './state.js';

let returnFocus = null;
let shown = null;

export function closeCard() {
  document.getElementById('card-panel')?.remove();
  shown = null;
  const back = returnFocus;
  returnFocus = null;
  if (back?.isConnected) back.focus();
}

function panel() {
  let element = document.getElementById('card-panel');
  if (element) return element;
  element = h('aside', { id: 'card-panel', class: 'panel', role: 'complementary', 'aria-labelledby': 'card-panel-title',
    'data-oep-keep-escape': '', tabindex: '-1' });
  element.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeCard(); }
  });
  document.body.append(element);
  return element;
}

const close = () => h('button', { type: 'button', id: 'card-close', class: 'close', 'aria-label': t('card.close'), onclick: closeCard }, '✕');

export async function openCard(kb, id) {
  if (!returnFocus || !returnFocus.isConnected) returnFocus = document.activeElement;
  const element = panel();
  shown = id;
  fill(element, h('div', { class: 'panel-head' }, h('h2', { id: 'card-panel-title' }, id), close()),
    h('p', { class: 'muted', role: 'status' }, t('page.loading')));
  element.focus();
  let card;
  try {
    ({ result: card } = await app.core.job({ input: { op: 'card', id }, repo: { id: kb, stage: ['.index/'] } }));
  } catch (error) {
    if (shown !== id) return;
    fill(element, h('div', { class: 'panel-head' }, h('h2', { id: 'card-panel-title' }, id), close()),
      h('p', { class: 'error', role: 'alert' }, describe(error).text));
    return;
  }
  if (shown !== id) return;
  fill(element, ...cardView(kb, card));
  element.focus();
}

function cardView(kb, card) {
  const tags = Object.entries(card.tags ?? {});
  const relations = Array.isArray(card.relations) ? card.relations : [];
  const raw = Array.isArray(card.raw) ? card.raw : [];
  return [
    h('div', { class: 'panel-head' }, h('h2', { id: 'card-panel-title' }, card.title ?? card.id), close()),
    h('dl', { class: 'facts' },
      h('dt', {}, t('card.id')), h('dd', {}, h('code', {}, card.id)),
      card.origin ? [h('dt', {}, t('card.origin')), h('dd', {}, card.origin === 'import' ? t('card.originImport') : t('card.originSkill'))] : null,
      tags.length ? [h('dt', {}, t('card.tags')), h('dd', {}, h('ul', { class: 'chips' },
        tags.flatMap(([name, values]) => [values].flat().map(value => h('li', {}, `${name}: ${value}`)))))] : null,
      relations.length ? [h('dt', {}, t('card.relations')), h('dd', {}, h('ul', { class: 'plain', id: 'card-relations' },
        relations.map(relation => h('li', {},
          relation.direction === 'in' ? t('card.relationIn', { type: relation.type }) : t('card.relationOut', { type: relation.type }), ' ',
          relation.resolved === false ? h('span', { class: 'muted' }, t('card.unresolved', { id: relation.card }))
            : h('button', { type: 'button', class: 'link', onclick: () => void openCard(kb, relation.card) }, relation.title || relation.card)))))] : null),
    ...(Array.isArray(card.sections) ? card.sections : []).map(section => h('section', { class: 'card-section' },
      h('h3', {}, section.name === 'Summary' ? t('card.summary') : section.name === 'Evidence' ? t('card.evidence') : section.name),
      h('div', { class: 'section-body' }, String(section.body ?? '')))),
    raw.length ? h('section', { class: 'card-section', id: 'card-raw' }, h('h3', {}, t('card.raw')),
      h('ol', {}, raw.map(item => h('li', {},
        h('button', { type: 'button', class: 'link', dataset: { path: item.path }, onclick: () => void openRaw(kb, item.path) },
          item.name || String(item.path ?? '').replace(/^raw\//, '')),
        item.locator ? h('span', { class: 'muted' }, ' · ' + item.locator) : null,
        h('span', { class: 'muted sha' }, ' · SHA-256 ' + String(item.sha256 ?? '').slice(0, 12) + '…'))))) : null,
  ];
}

async function openRaw(kb, path) {
  try { await app.core.call('nav.open', { target: 'repo-file', id: kb, path }); }
  catch (error) {
    document.getElementById('card-raw')?.append(h('p', { class: 'error', role: 'alert' }, describe(error).text));
  }
}
