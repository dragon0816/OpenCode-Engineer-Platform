// ④ 產出知識庫 → 資料庫內容: what is inside the knowledge base's SQLite index, the one the AI assistant reads. Read-only.
// 1.0.6 (owner request): laid out like sqlite-web. On the left a 表格名稱… filter, the table names and 顯示輔助表格 (SQLite
// and full-text helper tables, hidden by default); on the right the tabs 結構 | 內容 | 查詢.
//
// Jobs (kbapp/dbview.py): db-tables once per index, db-schema once per table, db-rows once per page (table, sort,
// offset) and db-query per 執行 / 說明. Nothing starts a job per keystroke; a table that fits one page sorts in the page.
// Every load keeps its result or its error per key: a failed load shows 重試 and never starts again by itself
// (review B2, the bridge allows 20 job starts a minute). A result that came back without its rows (too large for the
// worker frame) is said in plain words (review B1). The read-only limits (one statement, reading only, a row cap and a
// step budget) are the worker's; the page shows its refusals as text.
import { grid, pager, plainValue, sortRows } from './datatable.js';
import { h } from './dom.js';
import { describe } from './errors.js';
import { t } from './i18n.js';
import { app } from './state.js';

const STAGE = ['.index/index.sqlite'];
const HISTORY = 30;

/** The SQL box and its recent queries, per knowledge base for this page visit (kept across index rebuilds). */
const sessions = new Map();
export function querySession(kb) {
  if (!sessions.has(kb)) sessions.set(kb, { sql: '', history: [], at: null });
  return sessions.get(kb);
}

/** A fresh state for one index (`builtFrom`). */
export const databaseState = builtFrom => ({ builtFrom, tables: null, filter: '', helpers: false, table: null, pane: 'content',
  schemas: new Map(), sort: null, desc: false, offset: 0, pages: new Map(), local: null, definition: false, query: null, running: null });

function job(kb, input, signal) {
  return app.core.job({ input, repo: { id: kb, stage: STAGE } }, { signal }).then(({ result }) => result);
}

/** A failed query or table read in plain words; SQLite's own message is shown as text. */
export function failedText(failed) {
  switch (failed?.kind) {
    case 'write': return t('db.readOnly', { statement: failed.statement || 'SQL' });
    case 'multiple': return t('db.multiple');
    case 'empty': return t('db.empty');
    case 'table': return t('db.noTable');
    case 'slow': return t('db.slow');
    case 'large': return t('db.tooLarge');
    default: return t('db.sqlError', { message: String(failed?.message ?? '') });
  }
}

/** The text of a load that failed: { failed } from the worker or an error of the job. */
const errorText = entry => entry.failed ? failedText(entry.failed) : describe(entry.error).text;

/** A worker answer as an entry: rows that did not come back (the frame was too large) are a plain failure. */
function entryOf(result, lists) {
  if (result?.failed) return { failed: result.failed };
  if (lists.some(key => !Array.isArray(result?.[key]))) return { failed: { kind: 'large' } };
  return { result };
}

/** Rows as CSV (RFC 4180, with a BOM so spreadsheet programs read UTF-8). */
export function rowsCsv(columns, rows) {
  const field = value => {
    const text = value === null || value === undefined ? '' : String(plainValue(value));
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return '﻿' + [columns, ...rows].map(row => row.map(field).join(',')).join('\r\n') + '\r\n';
}

/** Rows as JSON: one object per row. */
export const rowsJson = (columns, rows) =>
  JSON.stringify(rows.map(row => Object.fromEntries(columns.map((column, index) => [column, plainValue(row[index])]))), null, 2) + '\n';

/** One row as tab-separated text (copy row). */
export const rowText = row => row.map(value => {
  const plain = plainValue(value);
  return plain === null ? 'NULL' : String(plain).replace(/[\t\r\n]+/g, ' ');
}).join('\t');

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // A page in a sandboxed frame may not reach the clipboard API; a selected text box and copy still work.
    const box = h('textarea', { class: 'visually-hidden', 'aria-hidden': 'true' });
    box.value = text;
    document.body.append(box);
    box.select();
    const done = document.execCommand?.('copy') ?? false;
    box.remove();
    return done;
  }
}

/** Example queries of 「SQL 說明」 for the index's tables (kbapp/index.py). */
const examples = () => [
  { label: t('db.example.byTag'), sql: "SELECT c.id, c.title\nFROM cards c\nJOIN card_tags ct ON ct.card_id = c.id\nJOIN tags g ON g.id = ct.tag_id\nWHERE g.name = 'topic' AND g.value = 'calibration'\nORDER BY c.title;" },
  { label: t('db.example.relations'), sql: "SELECT type, to_id AS card, 'out' AS direction FROM relations WHERE from_id = 'card-id'\nUNION ALL\nSELECT type, from_id, 'in' FROM relations WHERE to_id = 'card-id';" },
  { label: t('db.example.countByTag'), sql: 'SELECT g.name, g.value, COUNT(*) AS cards\nFROM tags g\nJOIN card_tags ct ON ct.tag_id = g.id\nGROUP BY g.id\nORDER BY cards DESC;' },
];

/**
 * The 資料庫內容 view. `context`: { kb (id), state (databaseState), still() (this view and this state are still on
 * screen) }. The view draws itself again (replacing #db-view) when something it loads arrives.
 */
export function databaseView(context) {
  const { kb, state, still } = context;
  const session = querySession(kb);
  const redraw = () => {
    if (!still()) return;
    // Typing (the filter or the SQL box) goes on while something arrives.
    const typing = ['db-filter', 'db-sql'].includes(document.activeElement?.id) ? document.activeElement : null;
    const [id, start, end] = typing ? [typing.id, typing.selectionStart, typing.selectionEnd] : [];
    document.getElementById('db-view')?.replaceWith(databaseView(context));
    if (typing) {
      const box = document.getElementById(id);
      box?.focus();
      box?.setSelectionRange(start, end);
    }
  };
  /** Loads `key` of `map` once: { loading } → { result } | { failed } | { error }. */
  const load = (map, key, input, lists) => {
    if (map.has(key)) return map.get(key);
    map.set(key, { loading: true });
    void job(kb, input).then(result => map.set(key, entryOf(result, lists)), error => map.set(key, { error })).finally(redraw);
    return map.get(key);
  };
  const retry = (id, map, key) => h('button', { type: 'button', id, onclick: () => { map.delete(key); redraw(); } }, t('db.retry'));
  const loading = id => h('p', { class: 'muted', role: 'status', id }, t('page.loading'));
  const failure = (id, entry, again) => h('div', { class: 'db-failed', id },
    h('p', { class: 'error', role: 'alert' }, errorText(entry)), again);

  // ---- the table list ----
  const tablesKey = 'tables';
  const tablesMap = { has: () => state.tables !== null, get: () => state.tables, set: (_, value) => { state.tables = value; }, delete: () => { state.tables = null; } };
  const tablesEntry = load(tablesMap, tablesKey, { op: 'db-tables' }, ['tables']);
  const tables = tablesEntry.result?.tables ?? [];
  if (!state.table && tables.length) state.table = tables.find(item => !item.helper)?.name ?? tables[0].name;
  const current = tables.find(item => item.name === state.table) ?? null;

  const sidebar = () => {
    const filter = h('input', { type: 'search', id: 'db-filter', placeholder: t('db.filter'), 'aria-label': t('db.filter'), value: state.filter, autocomplete: 'off' });
    filter.addEventListener('input', () => {
      state.filter = filter.value;
      // Only the list is drawn again: the box keeps its focus and nothing is loaded.
      document.getElementById('db-tables')?.replaceWith(list());
    });
    const list = () => {
      if (tablesEntry.loading) return loading('db-tables');
      if (!tablesEntry.result) return failure('db-tables', tablesEntry, retry('db-tables-retry', tablesMap, tablesKey));
      const words = state.filter.trim().toLowerCase();
      const shown = tables.filter(item => (state.helpers || !item.helper) && (!words || item.name.toLowerCase().includes(words)));
      if (!shown.length) return h('p', { class: 'muted', id: 'db-tables' }, t('db.noMatch'));
      return h('ul', { class: 'db-tables plain', id: 'db-tables' }, shown.map(item => h('li', {},
        h('button', { type: 'button', class: 'db-table', dataset: { table: item.name, helper: item.helper ? 'true' : 'false' }, title: t('db.rowCount', { count: item.rows ?? '?' }),
          'aria-current': state.table === item.name ? 'true' : null,
          onclick: () => {
            if (state.table === item.name) return;
            Object.assign(state, { table: item.name, sort: null, desc: false, offset: 0, local: null });
            redraw();
          } }, item.name))));
    };
    const helpers = h('input', { type: 'checkbox', id: 'db-helpers', checked: state.helpers });
    helpers.addEventListener('change', () => { state.helpers = helpers.checked; redraw(); });
    return h('nav', { class: 'db-side', 'aria-label': t('db.tables') }, filter, list(),
      h('label', { class: 'inline db-helpers' }, helpers, t('db.helpers')));
  };

  // ---- 結構 ----
  const schemaEntry = name => load(state.schemas, name, { op: 'db-schema', table: name }, ['columns']);
  const structure = () => {
    if (!current) return null;
    const entry = schemaEntry(current.name);
    if (entry.loading) return loading('db-structure-loading');
    if (!entry.result) return failure('db-structure-error', entry, retry('db-structure-retry', state.schemas, current.name));
    const { columns, sql, indexes } = entry.result;
    const text = value => value === null || value === undefined ? h('span', { class: 'db-null' }, 'NULL') : String(value);
    return [
      h('div', { class: 'table-scroll', id: 'db-structure', tabindex: '0', role: 'region', 'aria-label': t('db.columns') },
        h('table', { class: 'db-grid' }, h('caption', { class: 'visually-hidden' }, t('db.columns')),
          h('thead', {}, h('tr', {}, ['name', 'type', 'not null', 'default', 'pk'].map(name => h('th', { scope: 'col' }, name)))),
          h('tbody', {}, columns.map(column => h('tr', {}, h('td', { class: 'mono' }, column.name), h('td', {}, column.type || ''),
            h('td', {}, column.notnull ? '✓' : ''), h('td', {}, text(column.default)), h('td', { class: 'num' }, column.pk ? String(column.pk) : '')))))),
      h('h4', {}, t('db.createSql')),
      sql ? h('pre', { class: 'db-sql-text', id: 'db-create' }, sql) : h('p', { class: 'muted', id: 'db-create' }, t('db.noCreate')),
      h('h4', {}, t('db.indexes')),
      indexes.length ? h('ul', { class: 'plain db-indexes', id: 'db-indexes' }, indexes.map(item => h('li', {},
        h('span', { class: 'mono' }, item.name), ' ', h('span', { class: 'muted' }, `(${item.columns.join(', ')})${item.unique ? ' · UNIQUE' : ''}`),
        item.sql ? h('pre', { class: 'db-sql-text' }, item.sql) : null)))
        : h('p', { class: 'muted', id: 'db-indexes' }, t('db.noIndexes'))];
  };

  // ---- 內容 ----
  const pageKey = () => JSON.stringify([state.table, state.sort, state.desc, state.offset]);
  const content = () => {
    if (!current) return null;
    // A table that came whole in its first page sorts in the page (no job); a larger one asks for the sorted page.
    const first = state.pages.get(JSON.stringify([state.table, null, false, 0]))?.result;
    const whole = first && !first.cut && first.rows.length >= first.total;
    const key = whole ? JSON.stringify([state.table, null, false, 0]) : pageKey();
    const entry = whole ? { result: first } : load(state.pages, key,
      { op: 'db-rows', table: state.table, sort: state.sort, desc: state.desc, offset: state.offset }, ['columns', 'rows']);
    if (entry.loading) return loading('db-rows-loading');
    if (!entry.result) return failure('db-rows-error', entry, retry('db-retry', state.pages, key));
    const page = entry.result;
    const rows = whole && state.sort !== null ? sortRows(page.rows, page.columns.indexOf(state.sort), state.desc) : page.rows;
    const sortBy = column => {
      state.desc = state.sort === column ? !state.desc : false;
      state.sort = column;
      state.offset = 0;
      redraw();
    };
    return [
      grid({ id: 'db-rows', columns: page.columns, rows, sort: state.sort, desc: state.desc, onSort: sortBy, caption: current.name }),
      pager({ id: 'db-rows-pager', offset: page.offset, limit: page.limit, total: page.total, shown: page.rows.length,
        onPage: offset => { state.offset = offset; redraw(); } }),
      page.cut ? h('p', { class: 'muted', id: 'db-rows-cut' }, t('db.pageCut'), ' ',
        h('button', { type: 'button', class: 'link', id: 'db-rows-more', onclick: () => { state.offset = page.offset + page.rows.length; redraw(); } }, t('db.moreRows'))) : null,
      page.columnsCut ? h('p', { class: 'muted' }, t('db.columnsCut', { shown: page.columns.length, total: page.columnsCut })) : null];
  };

  // ---- 查詢 ----
  const sqlBox = h('textarea', { id: 'db-sql', rows: '8', spellcheck: 'false', autocomplete: 'off', 'aria-describedby': 'db-sql-hint', 'aria-label': t('db.queryTitle') });
  sqlBox.value = session.sql;
  sqlBox.addEventListener('input', () => { session.sql = sqlBox.value; session.at = null; });
  sqlBox.addEventListener('keydown', event => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void run(false); return; }
    // Shift + ↑ / ↓: the queries run before, newest first; past the newest, the box is empty again.
    if (event.shiftKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown') && session.history.length) {
      event.preventDefault();
      const last = session.history.length;
      const at = session.at ?? last;
      const next = event.key === 'ArrowUp' ? Math.max(0, at - 1) : Math.min(last, at + 1);
      session.at = next;
      sqlBox.value = session.sql = next < last ? session.history[next] : '';
      sqlBox.setSelectionRange(sqlBox.value.length, sqlBox.value.length);
    }
  });
  const run = async explain => {
    session.sql = sqlBox.value;
    const sql = session.sql.trim();
    if (sql && session.history.at(-1) !== sql) session.history = [...session.history, sql].slice(-HISTORY);
    session.at = null;
    // A query has no time limit (owner policy); a new one cancels the one still running, as 取消 does.
    state.running?.abort();
    const controller = new AbortController();
    state.running = controller;
    state.query = null;
    redraw();
    let query;
    try {
      const result = await job(kb, { op: 'db-query', sql: session.sql, explain }, controller.signal);
      const entry = entryOf(result, ['columns', 'rows']);
      query = entry.result ? { result, explain, sort: null, desc: false } : entry;
    } catch (error) {
      query = { error: controller.signal.aborted ? { code: 'cancelled' } : error };
    }
    // A query replaced by a newer one draws nothing: the newer one's answer follows.
    if (state.running !== controller) return;
    state.running = null;
    state.query = query;
    redraw();
  };
  const download = async kind => {
    // The answer exported, captured before the wait: a query run meanwhile replaces state.query (1.0.6 review #7).
    const query = state.query;
    if (!query?.result) return;
    const { columns, rows } = query.result;
    const text = kind === 'csv' ? rowsCsv(columns, rows) : rowsJson(columns, rows);
    try {
      await app.core.call('ui.download', { name: `${kb}-query.${kind}`, bytes: new TextEncoder().encode(text).buffer,
        type: kind === 'csv' ? 'text/csv' : 'application/json' });
      query.note = t('db.exported');
    } catch (error) { query.note = describe(error).text; }
    if (state.query === query) redraw();
  };
  const queryResult = () => {
    const query = state.query;
    if (state.running) {
      return h('p', { class: 'progress-line', role: 'status', id: 'db-query-running' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }),
        t('db.running'), h('button', { type: 'button', id: 'db-query-cancel', onclick: () => state.running?.abort() }, t('action.cancel')));
    }
    if (!query) return null;
    if (!query.result) return h('p', { class: 'error', role: 'alert', id: 'db-query-error' }, errorText(query));
    const { columns, rows, shown = rows.length, more, cap } = query.result;
    const sorted = query.sort === null ? rows : sortRows(rows, columns.indexOf(query.sort), query.desc);
    return [
      h('h4', { id: 'db-query-note' }, t(query.explain ? 'db.planTitle' : 'db.results', { last: shown })),
      more ? h('p', { class: 'muted', id: 'db-query-more' }, t('db.firstRows', { shown, cap })) : null,
      query.note ? h('p', { class: 'muted', role: 'status', id: 'db-export-note' }, query.note) : null,
      grid({ id: 'db-query-rows', columns, rows: sorted, sort: query.sort, desc: query.desc, caption: t('db.resultsCaption'),
        onSort: column => {
          query.desc = query.sort === column ? !query.desc : false;
          query.sort = column;
          redraw();
        },
        onCopy: async (row, button) => {
          const done = await copyText(rowText(row));
          button.textContent = done ? '✓' : '⧉';
          button.title = done ? t('db.copied') : t('db.copyFailed');
        } })];
  };
  const definition = () => {
    if (!state.definition || !current) return null;
    const entry = schemaEntry(current.name);
    if (entry.loading) return loading('db-definition');
    if (!entry.result) return failure('db-definition', entry, retry('db-definition-retry', state.schemas, current.name));
    return h('div', { class: 'db-definition', id: 'db-definition' }, h('h4', {}, current.name),
      h('ul', { class: 'plain' }, entry.result.columns.map(column => h('li', {}, h('span', { class: 'mono' }, column.name), ' ',
        h('span', { class: 'muted' }, column.type || '')))));
  };
  const exampleBox = h('select', { id: 'db-examples', 'aria-label': t('db.examples') },
    h('option', { value: '' }, t('db.examples')), examples().map((item, index) => h('option', { value: String(index) }, item.label)));
  exampleBox.addEventListener('change', () => {
    const chosen = examples()[Number(exampleBox.value)];
    if (!chosen) return;
    session.sql = chosen.sql;
    session.at = null;
    redraw();
    document.getElementById('db-sql')?.focus();
  });
  const hasRows = Boolean(state.query?.result);
  const queryPane = () => [
    h('div', { class: 'db-query-head' }, h('h3', { id: 'db-query-title' }, t('db.queryTitle')),
      h('button', { type: 'button', id: 'db-definition-toggle', 'aria-pressed': String(state.definition), disabled: !current,
        onclick: () => { state.definition = !state.definition; redraw(); } }, t('db.definition'))),
    h('div', { class: 'db-query-body' }, h('div', { class: 'db-query-main' }, sqlBox,
      h('p', { class: 'muted', id: 'db-sql-hint' }, t('db.sqlHint')),
      h('div', { class: 'actions' },
        h('button', { type: 'button', class: 'button-primary', id: 'db-run', onclick: () => void run(false) }, t('db.run')),
        h('button', { type: 'button', id: 'db-export-json', disabled: !hasRows, onclick: () => void download('json') }, t('db.exportJson')),
        h('button', { type: 'button', id: 'db-export-csv', disabled: !hasRows, onclick: () => void download('csv') }, t('db.exportCsv')),
        h('button', { type: 'button', id: 'db-explain', onclick: () => void run(true) }, t('db.explain')),
        exampleBox)),
    definition()),
    h('div', { id: 'db-query-result' }, queryResult())];

  // ---- the tabs ----
  const panes = [['structure', t('db.structure')], ['content', t('db.content')], ['query', t('db.query')]];
  const choose = name => () => { state.pane = name; redraw(); document.getElementById(`db-tab-${name}`)?.focus(); };
  const tabs = h('div', { class: 'db-tabs', role: 'tablist', 'aria-label': current?.name ?? t('db.title') }, panes.map(([name, label]) => h('button', {
    type: 'button', role: 'tab', id: `db-tab-${name}`, 'aria-selected': String(state.pane === name), 'aria-controls': 'db-pane', tabindex: state.pane === name ? '0' : '-1',
    onclick: choose(name),
    onkeydown: event => {
      const index = panes.findIndex(([key]) => key === name);
      const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
      if (step) { event.preventDefault(); choose(panes[(index + step + panes.length) % panes.length][0])(); }
    } }, label)));
  const pane = state.pane === 'structure' ? structure() : state.pane === 'content' ? content() : queryPane();
  const main = h('div', { class: 'db-main', id: 'db-main' },
    h('h3', { class: 'db-table-title', id: 'db-table-title' }, current ? current.name : t('db.title'),
      current ? h('span', { class: 'muted' }, ' · ', t('db.rowCount', { count: current.rows ?? '?' })) : null),
    tabs, h('div', { id: 'db-pane', role: 'tabpanel', 'aria-labelledby': `db-tab-${state.pane}`, dataset: { pane: state.pane } },
      !current && state.pane !== 'query' ? h('p', { class: 'muted', id: 'db-pick' }, tablesEntry.loading ? t('page.loading') : t('db.pick')) : pane));

  return h('section', { class: 'step db-view', id: 'db-view', 'aria-labelledby': 'db-title' },
    h('h2', { id: 'db-title', class: 'visually-hidden' }, t('db.title')),
    h('p', { class: 'muted' }, t('db.hint')),
    h('div', { class: 'db-panes' }, sidebar(), main));
}

