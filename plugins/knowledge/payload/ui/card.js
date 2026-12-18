// The read-only card panel (design §1, 1.0.1 item J): the card's title, its tags and relations as chips (a relation
// opens the related card), its sections as safe Markdown (markdown.js builds DOM nodes, never HTML), and its raw
// files. 並排查看原文 shows the raw file's text rendition next to the card with the card's Evidence quotes marked;
// when there is no rendition the raw file opens in OEP's document preview (nav.open target 'repo-file'). 1.0.5:
// 在原始資料中查看 opens the raw file in 1 原始資料's two-pane preview (preview.js).
import { fill, h } from './dom.js';
import { describe } from './errors.js';
import { t } from './i18n.js';
import { appendMarkdown } from './markdown.js';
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
  element.classList.remove('wide');
  shown = id;
  fill(element, h('div', { class: 'panel-head' }, h('h2', { id: 'card-panel-title' }, id), close()),
    h('p', { class: 'muted', role: 'status' }, t('page.loading')));
  element.focus();
  let card;
  try {
    // cards/<id>.md: a card left out of the index (選用) is read from its file.
    ({ result: card } = await app.core.job({ input: { op: 'card', id }, repo: { id: kb, stage: ['.index/', `cards/${id}.md`] } }));
  } catch (error) {
    if (shown !== id) return;
    fill(element, h('div', { class: 'panel-head' }, h('h2', { id: 'card-panel-title' }, id), close()),
      h('p', { class: 'error', role: 'alert' }, describe(error).text));
    return;
  }
  if (shown !== id) return;
  // An answer the worker had to strip to its plain values (no sections list) is shown as too large, never as an
  // empty card (1.0.6 second review #3).
  if (!Array.isArray(card?.sections) && !card?.stripped) card = { id, title: card?.title, stripped: true };
  fill(element, h('div', { class: 'card-view', id: 'card-view' }, ...cardView(kb, card)));
  element.focus();
}

/** The Evidence quotes of a card by raw-file number: `> quote … [raw 2, p. 4]` → { 2: ['quote …'] }. */
export function evidenceQuotes(sections) {
  const evidence = (Array.isArray(sections) ? sections : []).find(section => section.name === 'Evidence');
  const quotes = {};
  if (!evidence) return quotes;
  for (const block of String(evidence.body ?? '').split(/\n\s*\n/)) {
    const lines = block.split('\n').filter(line => line.startsWith('>')).map(line => line.replace(/^>\s?/, ''));
    if (!lines.length) continue;
    const text = lines.join('\n');
    const cite = /\[raw (\d+)[^\]]*\]\s*$/.exec(text);
    if (!cite) continue;
    const quote = text.slice(0, cite.index).trim();
    if (quote) (quotes[cite[1]] ??= []).push(quote);
  }
  return quotes;
}

function sectionTitle(name) {
  if (name === 'Summary') return t('card.summary');
  if (name === 'Evidence') return t('card.evidence');
  return name;
}

const smallButton = (label, action) => h('button', { type: 'button', class: 'link', onclick: action }, label);

/** The notice of a card answered cut or stripped (pageops.fit_card), with the whole file one click away. */
function sizeNotice(kb, card) {
  if (!card.stripped && !card.cut) return null;
  const where = h('p', { class: 'warning', id: 'card-size', role: 'status' }, t(card.stripped ? 'card.stripped' : 'card.cut'), ' ',
    h('button', { type: 'button', class: 'link', id: 'card-open-file', onclick: () => void openRaw(kb, card.file || `cards/${card.id}.md`, where) },
      t('card.openCardFile')));
  return where;
}

function cardView(kb, card) {
  const tags = Object.entries(card.tags ?? {});
  const relations = Array.isArray(card.relations) ? card.relations : [];
  const raw = Array.isArray(card.raw) ? card.raw : [];
  const quotes = evidenceQuotes(card.sections);
  return [
    h('div', { class: 'panel-head' }, h('h2', { id: 'card-panel-title' }, card.title ?? card.id), close()),
    card.used === false ? h('p', { class: 'warning', id: 'card-unused' }, t('card.unused')) : null,
    sizeNotice(kb, card),
    h('dl', { class: 'facts' },
      h('dt', {}, t('card.id')), h('dd', {}, h('code', {}, card.id)),
      card.origin ? [h('dt', {}, t('card.origin')), h('dd', {}, card.origin === 'import' ? t('card.originImport') : t('card.originSkill'))] : null,
      tags.length ? [h('dt', {}, t('card.tags')), h('dd', {}, h('ul', { class: 'chips', id: 'card-tags' },
        tags.flatMap(([name, values]) => [values].flat().map(value => h('li', { class: 'chip' }, `${name}: ${value}`)))))] : null,
      relations.length ? [h('dt', {}, t('card.relations')), h('dd', {}, h('ul', { class: 'chips', id: 'card-relations' },
        relations.map(relation => {
          const type = relation.direction === 'in' ? t('card.relationIn', { type: relation.type }) : t('card.relationOut', { type: relation.type });
          return h('li', { class: 'chip' }, type, ' ',
            relation.resolved === false ? h('span', { class: 'muted' }, t('card.unresolved', { id: relation.card }))
              : h('button', { type: 'button', class: 'link', dataset: { card: relation.card }, onclick: () => void openCard(kb, relation.card) },
                relation.title || relation.card));
        })))] : null),
    ...(Array.isArray(card.sections) ? card.sections : []).map(section => {
      const body = h('div', { class: 'section-body markdown' });
      appendMarkdown(body, String(section.body ?? ''), (label, action) => smallButton(label, action));
      return h('section', { class: 'card-section' }, h('h3', {}, sectionTitle(section.name)), body);
    }),
    raw.length ? h('section', { class: 'card-section', id: 'card-raw' }, h('h3', {}, t('card.raw')),
      h('ol', {}, raw.map((item, index) => h('li', {},
        h('span', {}, t('card.cite', { n: item.n ?? index + 1 }), ' · ', item.name || String(item.path ?? '').replace(/^raw\//, '')),
        item.locator ? h('span', { class: 'muted' }, ' · ' + item.locator) : null, ' ',
        h('button', { type: 'button', class: 'link', dataset: { side: item.sha256 }, onclick: () => showSide(kb, item, quotes[String(item.n ?? index + 1)] ?? []) },
          t('card.viewRaw')), ' ',
        // 1.0.5: the raw file in 1 原始資料's preview (預覽 / 原始碼).
        app.showRaw ? [h('button', { type: 'button', class: 'link', dataset: { show: item.sha256 }, onclick: () => app.showRaw(kb, item) },
          t('card.showRaw')), ' '] : null,
        h('button', { type: 'button', class: 'link', dataset: { path: item.path }, onclick: () => void openRaw(kb, item.path) }, t('card.openFile')),
        h('span', { class: 'muted sha' }, ' · SHA-256 ' + String(item.sha256 ?? '').slice(0, 12) + '…'))))) : null,
  ];
}

/** Opens the side view: the panel widens to two columns, the card on the left and the raw text on the right. */
function showSide(kb, item, quotes) {
  const element = document.getElementById('card-panel');
  if (!element) return;
  element.classList.add('wide');
  document.getElementById('card-side')?.remove();
  const side = h('section', { id: 'card-side', class: 'card-side', 'aria-labelledby': 'card-side-title' },
    h('div', { class: 'panel-head' }, h('h2', { id: 'card-side-title' }, t('card.rawTitle', { name: item.name || item.path })),
      h('button', { type: 'button', id: 'card-side-close', class: 'close', 'aria-label': t('card.rawClose'), onclick: () => {
        side.remove();
        element.classList.remove('wide');
        element.focus();
      } }, '✕')),
    rawTextView(kb, item, quotes));
  element.append(side);
  side.querySelector('button')?.focus();
}

/**
 * The text rendition of one raw file (worker job `raw-text`), with the given quotes marked. Used by the card panel's
 * side view and by 1 原始資料 → 預覽. Falls back to opening the file when there is no rendition. `cache` (a Map, by
 * sha256) keeps a fetched rendition, so drawing the screen again starts no new job: OEP starts at most 20 jobs a minute
 * for a page. While a job for the same raw file is still running, the cache holds its promise, so drawing the screen
 * again waits for that job instead of starting another (1.0.3).
 */
export function rawTextView(kb, item, quotes, cache = null) {
  const box = h('div', { class: 'raw-text', role: 'region', 'aria-live': 'polite' }, h('p', { class: 'muted', role: 'status' }, t('page.loading')));
  const kept = cache?.get(item.sha256);
  if (kept && !(kept instanceof Promise)) {
    showRawText(box, kb, item, quotes, kept, cache);
    return box;
  }
  const pending = kept ?? (async () => {
    try {
      const { result } = await app.core.job({ input: { op: 'raw-text', sha256: item.sha256, quotes },
        repo: { id: kb, stage: [`.index/text/${item.sha256}.txt`] } });
      return { result };
    } catch (error) {
      return { error };
    }
  })();
  if (cache && !kept) {
    cache.set(item.sha256, pending);
    // The answer is kept, a failure too (1.0.6, review B2): drawing again never starts the job again by itself; a
    // failure other than a missing rendition offers 再試一次.
    void pending.then(answer => { if (cache.get(item.sha256) === pending) cache.set(item.sha256, answer); });
  }
  void pending.then(answer => showRawText(box, kb, item, quotes, answer, cache));
  return box;
}

/** The marks as sorted ranges inside the text that never overlap (the worker merges them; this keeps it safe). */
export function clampMarks(marks, length) {
  const ranges = (Array.isArray(marks) ? marks : [])
    .filter(mark => Array.isArray(mark) && Number.isFinite(Number(mark[0])) && Number.isFinite(Number(mark[1])))
    .map(mark => [Math.max(0, Math.min(length, Number(mark[0]))), Math.max(0, Math.min(length, Number(mark[1])))])
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out = [];
  let at = 0;
  for (const [begin, end] of ranges) {
    const start = Math.max(at, begin);
    if (end <= start) continue;
    out.push([start, end]);
    at = end;
  }
  return out;
}

function showRawText(box, kb, item, quotes, { result, error }, cache = null) {
  if (error) {
    const missing = error?.code === 'text-unavailable';
    fill(box, h('p', { class: missing ? 'muted' : 'error', role: missing ? 'status' : 'alert' }, missing ? t('card.rawMissing') : describe(error).text),
      missing ? null : h('button', { type: 'button', class: 'raw-retry', onclick: () => {
        cache?.delete(item.sha256);
        box.replaceWith(rawTextView(kb, item, quotes, cache));
      } }, t('action.retry')),
      item.path ? h('button', { type: 'button', class: 'raw-open', onclick: () => void openRaw(kb, item.path, box) }, t('card.openFile')) : null);
    return;
  }
  const text = String(result.text ?? '');
  const pre = h('pre', { class: 'raw-body', tabindex: '0' });
  let at = 0;
  for (const [start, end] of clampMarks(result.marks, text.length)) {
    pre.append(text.slice(at, start), h('mark', {}, text.slice(start, end)));
    at = end;
  }
  pre.append(text.slice(at));
  const offset = Number(result.offset ?? 0);
  const total = Number(result.length ?? text.length);
  fill(box,
    quotes.length && !result.found ? h('p', { class: 'muted' }, t('card.rawNotFound')) : null,
    offset > 0 || offset + text.length < total ? h('p', { class: 'muted' }, t('card.rawPart', { total, from: offset + 1, to: offset + text.length })) : null,
    pre);
  pre.querySelector('mark')?.scrollIntoView({ block: 'center' });
}

async function openRaw(kb, path, where) {
  try { await app.core.call('nav.open', { target: 'repo-file', id: kb, path }); }
  catch (error) {
    (where ?? document.getElementById('card-raw'))?.append(h('p', { class: 'error', role: 'alert' }, describe(error).text));
  }
}
