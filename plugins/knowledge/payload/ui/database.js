// ④ 產出知識庫 → 資料庫內容 (1.0.5): what is inside the knowledge base's SQLite index, the one the AI assistant reads.
// The tables with their row counts; a table's rows, sorted by a column and paged (one worker job per page, kept per
// page so drawing again starts no job); and a box for one read-only SQL query whose rows use the same table. The worker
// (kbapp/dbview.py) opens the index read-only and runs one statement that may only read; the page shows its answer as
// text. These are limits on the database, not on what the person may ask.
import { dataTable, sortRows } from './datatable.js';
import { h } from './dom.js';
import { describe } from './errors.js';
import { t } from './i18n.js';
import { app } from './state.js';

const STAGE = ['.index/index.sqlite'];
const QUERY_PAGE = 50;

/** A fresh state for one index (`builtFrom`). */
export const databaseState = builtFrom => ({ builtFrom, tables: null, error: null, table: null, sort: null, desc: false, offset: 0,
  pages: new Map(), pageError: null, sql: '', query: null, running: null });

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
    default: return t('db.sqlError', { message: String(failed?.message ?? '') });
  }
}

/**
 * The 資料庫內容 view. `context`: { kb (id), state (databaseState), still() (the view is still on screen), busy() }.
 * The view draws itself again (replacing #db-view) when something it loads arrives.
 */
export function databaseView(context) {
  const { kb, state, still } = context;
  const redraw = () => {
    if (!still()) return;
    // Typing in the SQL box goes on while a table page arrives.
    const typing = document.activeElement?.id === 'db-sql' ? document.activeElement : null;
    const [start, end] = typing ? [typing.selectionStart, typing.selectionEnd] : [0, 0];
    document.getElementById('db-view')?.replaceWith(databaseView(context));
    if (typing) {
      const box = document.getElementById('db-sql');
      box?.focus();
      box?.setSelectionRange(start, end);
    }
  };

  if (!state.tables && !state.error && !state.loadingTables) {
    state.loadingTables = true;
    void job(kb, { op: 'db-tables' }).then(result => { state.tables = result.tables ?? []; }, error => { state.error = error; })
      .finally(() => { state.loadingTables = false; redraw(); });
  }

  const pageKey = () => JSON.stringify([state.table, state.sort, state.desc, state.offset]);
  const loadPage = () => {
    const key = pageKey();
    if (!state.table || state.pages.has(key)) return;
    state.pages.set(key, null);
    state.pageError = null;
    void job(kb, { op: 'db-rows', table: state.table, sort: state.sort, desc: state.desc, offset: state.offset })
      .then(result => {
        if (result.failed) { state.pages.delete(key); state.pageError = { failed: result.failed }; }
        else state.pages.set(key, result);
      }, error => { state.pages.delete(key); state.pageError = error; })
      .finally(redraw);
  };

  const tableList = () => {
    if (state.error) return h('p', { class: 'error', role: 'alert', id: 'db-error' }, describe(state.error).text);
    if (!state.tables) return h('p', { class: 'muted', role: 'status' }, t('page.loading'));
    return h('ul', { class: 'db-tables plain', id: 'db-tables' }, state.tables.map(table => h('li', {},
      h('button', { type: 'button', class: 'db-table', dataset: { table: table.name }, 'aria-current': state.table === table.name ? 'true' : null,
        onclick: () => {
          state.table = table.name;
          state.sort = null;
          state.desc = false;
          state.offset = 0;
          redraw();
        } },
      h('span', { class: 'db-table-name' }, table.name), h('span', { class: 'muted' }, t('db.rowCount', { count: table.rows }))))));
  };

  const tableRows = () => {
    if (!state.table) return h('p', { class: 'muted', id: 'db-pick' }, t('db.pick'));
    loadPage();
    const page = state.pages.get(pageKey());
    if (state.pageError) {
      return h('p', { class: 'error', role: 'alert', id: 'db-rows-error' },
        state.pageError.failed ? failedText(state.pageError.failed) : describe(state.pageError).text);
    }
    if (!page) return h('p', { class: 'muted', role: 'status', id: 'db-rows-loading' }, t('page.loading'));
    return [h('h3', { id: 'db-table-title' }, t('db.tableTitle', { name: page.table })),
      dataTable({ id: 'db-rows', columns: page.columns, rows: page.rows, total: page.total, offset: page.offset, limit: page.limit,
        sort: page.sort, desc: page.desc, caption: page.table,
        onSort: column => {
          state.desc = state.sort === column ? !state.desc : false;
          state.sort = column;
          state.offset = 0;
          redraw();
        },
        onPage: offset => { state.offset = offset; redraw(); } }),
      page.cut ? h('p', { class: 'muted' }, t('db.pageCut')) : null];
  };

  // ---- one read-only query ----
  const sqlBox = h('textarea', { id: 'db-sql', rows: '4', spellcheck: 'false', autocomplete: 'off', 'aria-describedby': 'db-sql-hint' });
  sqlBox.value = state.sql;
  sqlBox.addEventListener('input', () => { state.sql = sqlBox.value; });
  sqlBox.addEventListener('keydown', event => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !state.running) { event.preventDefault(); void run(); }
  });
  const run = async () => {
    state.sql = sqlBox.value;
    const controller = new AbortController();
    state.running = controller;
    state.query = null;
    redraw();
    let query;
    try {
      const result = await job(kb, { op: 'db-query', sql: state.sql }, controller.signal);
      query = result.failed ? { failed: result.failed } : { result, sort: null, desc: false, offset: 0 };
    } catch (error) {
      query = { error: controller.signal.aborted ? { code: 'cancelled' } : error };
    }
    if (state.running === controller) state.running = null;
    state.query = query;
    redraw();
  };
  const queryResult = () => {
    const query = state.query;
    if (state.running) {
      return h('p', { class: 'progress', role: 'status', id: 'db-query-running' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }),
        t('db.running'), h('button', { type: 'button', id: 'db-query-cancel', onclick: () => state.running?.abort() }, t('action.cancel')));
    }
    if (!query) return null;
    if (query.failed) return h('p', { class: 'error', role: 'alert', id: 'db-query-error' }, failedText(query.failed));
    if (query.error) return h('p', { class: 'error', role: 'alert', id: 'db-query-error' }, describe(query.error).text);
    const { columns = [], rows = [], shown = rows.length, more, cap } = query.result;
    const sorted = query.sort === null ? rows : sortRows(rows, columns.indexOf(query.sort), query.desc);
    return [h('p', { class: 'muted', id: 'db-query-note' }, more ? t('db.firstRows', { shown, cap }) : t('db.allRows', { shown })),
      dataTable({ id: 'db-query-rows', columns, rows: sorted.slice(query.offset, query.offset + QUERY_PAGE), total: rows.length, offset: query.offset,
        limit: QUERY_PAGE, sort: query.sort, desc: query.desc, caption: t('db.queryTitle'),
        onSort: column => {
          query.desc = query.sort === column ? !query.desc : false;
          query.sort = column;
          query.offset = 0;
          redraw();
        },
        onPage: offset => { query.offset = offset; redraw(); } })];
  };

  return h('section', { class: 'step db-view', id: 'db-view', 'aria-labelledby': 'db-title' },
    h('h2', { id: 'db-title' }, t('db.title')),
    h('p', { class: 'muted' }, t('db.hint')),
    h('div', { class: 'db-panes' },
      h('nav', { class: 'db-list', 'aria-label': t('db.tables') }, h('h3', {}, t('db.tables')), tableList()),
      h('div', { class: 'db-main', id: 'db-main' }, tableRows())),
    h('section', { class: 'db-query', 'aria-labelledby': 'db-query-title' },
      h('h3', { id: 'db-query-title' }, t('db.queryTitle')),
      h('label', { class: 'field' }, h('span', {}, t('db.sqlLabel')), sqlBox),
      h('p', { class: 'muted', id: 'db-sql-hint' }, t('db.sqlHint')),
      h('div', { class: 'actions' }, h('button', { type: 'button', id: 'db-run', disabled: Boolean(state.running), onclick: () => void run() }, t('db.run'))),
      h('div', { id: 'db-query-result' }, queryResult())));
}
