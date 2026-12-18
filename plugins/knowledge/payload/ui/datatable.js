// A sortable, paged table of database rows (1.0.5, ④ 資料庫內容). The header pattern is copied from OEP's earlier
// knowledge browser (apps/web/src/knowledge-browser.js): every column header is a button, the sorted column carries
// aria-sort and ↑ / ↓, and sorting again goes back to the first page. Every value is set as text: a cell never becomes
// HTML. Rows come as arrays in column order; a cell is a number, a text, null, { text, cut } (a long text cut by the
// worker) or { blob } (a BLOB by its size).
import { h } from './dom.js';
import { t } from './i18n.js';

/** A cell as the person reads it. */
export function cellText(value) {
  if (value === null || value === undefined) return { text: 'NULL', muted: true };
  if (typeof value === 'object') {
    if (Number.isFinite(value.blob)) return { text: t('db.blob', { bytes: value.blob }), muted: true };
    if (typeof value.text === 'string') return { text: value.text + '…', note: t('db.cut', { chars: value.cut }) };
    return { text: String(value) };
  }
  return { text: String(value) };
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

/**
 * The table: { id, columns, rows, total, offset, limit, sort, desc, onSort(column), onPage(offset), caption }.
 * `rows` is the page on screen; `offset` the number of the first row (0-based) among `total`.
 */
export function dataTable({ id, columns, rows, total, offset = 0, limit, sort = null, desc = false, onSort, onPage, caption }) {
  const head = h('tr', {}, columns.map(column => {
    const sorted = column === sort;
    return h('th', { scope: 'col', 'aria-sort': sorted ? (desc ? 'descending' : 'ascending') : null },
      h('button', { type: 'button', class: 'sort', dataset: { sort: column }, onclick: () => onSort?.(column) },
        column, sorted ? (desc ? ' ↓' : ' ↑') : ''));
  }));
  const body = rows.length ? rows.map(row => h('tr', {}, row.map(value => {
    const shown = cellText(value);
    return h('td', { class: shown.muted ? 'muted' : null, title: shown.note ?? null }, h('div', { class: 'cell' }, shown.text));
  }))) : [h('tr', {}, h('td', { colspan: String(Math.max(1, columns.length)), class: 'muted' }, t('db.noRows')))];
  const first = rows.length ? offset + 1 : 0;
  const last = offset + rows.length;
  const pager = h('div', { class: 'actions pager' },
    h('button', { type: 'button', id: `${id}-previous`, disabled: offset <= 0, onclick: () => onPage?.(Math.max(0, offset - limit)) }, t('db.previous')),
    h('span', { class: 'muted', id: `${id}-range`, role: 'status' }, t('db.range', { first, last, total })),
    h('button', { type: 'button', id: `${id}-next`, disabled: last >= total, onclick: () => onPage?.(offset + limit) }, t('db.next')));
  return h('div', { class: 'data-table', id },
    h('div', { class: 'table-scroll', tabindex: '0', role: 'region', 'aria-label': caption ?? t('db.rows') },
      h('table', { class: 'rows' }, caption ? h('caption', { class: 'visually-hidden' }, caption) : null, h('thead', {}, head), h('tbody', {}, body))),
    pager);
}
