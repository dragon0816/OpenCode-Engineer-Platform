// The database grid of ④ 資料庫內容 (1.0.5; 1.0.6 in the style of sqlite-web): dense, striped rows with every column,
// a sortable header (every header is a button; the sorted one carries aria-sort and ↑ / ↓), NULL as a small label,
// numbers aligned right, long text cut to one line with the whole value in a tooltip and a click to expand. Every value
// is set as text: a cell never becomes HTML. Rows come as arrays in column order; a cell is a number, a text, null,
// { text, cut } (a long text the worker cut) or { blob } (a BLOB by its size).
import { h } from './dom.js';
import { t } from './i18n.js';

/** A cell as the person reads it: { text, kind: 'null' | 'number' | 'blob' | 'text', cut? }. */
export function cellText(value) {
  if (value === null || value === undefined) return { text: 'NULL', kind: 'null' };
  if (typeof value === 'number') return { text: String(value), kind: 'number' };
  if (typeof value === 'object') {
    if (Number.isFinite(value.blob)) return { text: t('db.blob', { bytes: value.blob }), kind: 'blob' };
    if (typeof value.text === 'string') return { text: value.text, kind: 'text', cut: Number(value.cut) || null };
    return { text: String(value), kind: 'text' };
  }
  return { text: String(value), kind: 'text' };
}

/** A cell's value as plain data (exports, copying a row): cut text as far as it came, a BLOB as its size. */
export function plainValue(value) {
  if (value === null || value === undefined || typeof value !== 'object') return value ?? null;
  if (Number.isFinite(value.blob)) return t('db.blob', { bytes: value.blob });
  return typeof value.text === 'string' ? value.text : String(value);
}

/** Rows sorted by one column, numbers as numbers and NULL first (as SQLite sorts ascending). */
export function sortRows(rows, column, descending) {
  const key = value => value === null || value === undefined ? [0, 0]
    : typeof value === 'number' ? [1, value] : typeof value === 'object' && Number.isFinite(value.blob) ? [3, value.blob]
      : [2, typeof value === 'object' ? String(value.text ?? '') : String(value)];
  const compare = (a, b) => {
    const [x, y] = [key(a), key(b)];
    if (x[0] !== y[0]) return x[0] - y[0];
    return typeof x[1] === 'number' ? x[1] - y[1] : x[1] < y[1] ? -1 : x[1] > y[1] ? 1 : 0;
  };
  const sorted = rows.map((row, index) => [row, index]).sort((a, b) => compare(a[0][column], b[0][column]) || a[1] - b[1]).map(([row]) => row);
  return descending ? sorted.reverse() : sorted;
}

function cell(value) {
  const shown = cellText(value);
  if (shown.kind === 'null') return h('td', { class: 'null' }, h('span', { class: 'db-null' }, 'NULL'));
  if (shown.kind === 'number') return h('td', { class: 'num' }, shown.text);
  if (shown.kind === 'blob') return h('td', { class: 'muted' }, shown.text);
  const tip = shown.cut ? `${shown.text}…\n${t('db.cut', { chars: shown.cut })}` : shown.text;
  // A click shows the whole value in the grid (and again one line); nothing is loaded.
  const td = h('td', { class: 'text', title: tip, onclick: () => td.classList.toggle('expanded') },
    h('span', { class: 'cell' }, shown.text), shown.cut ? h('span', { class: 'db-cut' }, t('db.cutMark')) : null);
  return td;
}

/**
 * The grid: { id, columns, rows, sort, desc, onSort(column), onCopy(row, button), caption }. `onCopy` adds a copy
 * button to every row.
 */
export function grid({ id, columns, rows, sort = null, desc = false, onSort, onCopy, caption }) {
  const head = h('tr', {}, onCopy ? h('th', { scope: 'col', class: 'tool' }, h('span', { class: 'visually-hidden' }, t('db.copyRow'))) : null,
    columns.map(column => {
      const sorted = column === sort;
      return h('th', { scope: 'col', 'aria-sort': sorted ? (desc ? 'descending' : 'ascending') : null },
        onSort ? h('button', { type: 'button', class: 'sort', dataset: { sort: column }, onclick: () => onSort(column) },
          column, sorted ? (desc ? ' ↓' : ' ↑') : '') : column);
    }));
  const body = rows.length ? rows.map((row, index) => h('tr', {},
    onCopy ? h('td', { class: 'tool' }, h('button', { type: 'button', class: 'db-copy', title: t('db.copyRow'), 'aria-label': t('db.copyRowNumber', { row: index + 1 }),
      onclick: event => onCopy(row, event.currentTarget) }, '⧉')) : null,
    row.map(cell)))
    : [h('tr', {}, h('td', { colspan: String(Math.max(1, columns.length + (onCopy ? 1 : 0))), class: 'muted' }, t('db.noRows')))];
  return h('div', { class: 'table-scroll', id, tabindex: '0', role: 'region', 'aria-label': caption ?? t('db.rows') },
    h('table', { class: 'db-grid' }, caption ? h('caption', { class: 'visually-hidden' }, caption) : null, h('thead', {}, head), h('tbody', {}, body)));
}

/** « ‹ 第 x / y 頁 › »: { id, offset, limit, total, shown (rows on this page), onPage(offset) }. */
export function pager({ id, offset, limit, total, shown = limit, onPage }) {
  const pages = Math.max(1, Math.ceil(total / limit));
  const page = Math.min(pages, Math.floor(offset / limit) + 1);
  const go = number => () => onPage((Math.min(pages, Math.max(1, number)) - 1) * limit);
  return h('div', { class: 'actions db-pager', id },
    h('button', { type: 'button', id: `${id}-first`, 'aria-label': t('db.firstPage'), title: t('db.firstPage'), disabled: page <= 1, onclick: go(1) }, '«'),
    h('button', { type: 'button', id: `${id}-previous`, 'aria-label': t('db.previous'), title: t('db.previous'), disabled: page <= 1, onclick: go(page - 1) }, '‹'),
    h('span', { id: `${id}-page`, role: 'status' }, t('db.page', { page, pages })),
    h('button', { type: 'button', id: `${id}-next`, 'aria-label': t('db.next'), title: t('db.next'), disabled: page >= pages, onclick: go(page + 1) }, '›'),
    h('button', { type: 'button', id: `${id}-last`, 'aria-label': t('db.lastPage'), title: t('db.lastPage'), disabled: page >= pages, onclick: go(pages) }, '»'),
    h('span', { class: 'muted', id: `${id}-range` }, t('db.range', { first: total ? offset + 1 : 0, last: Math.min(total, offset + shown), total })));
}
