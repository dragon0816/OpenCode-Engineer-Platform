// Stage 5 測試 (Knowledge 1.0.3): the question set (題庫) and its results. Ported from the earlier Knowledge page's
// quality screen (apps/web/src/knowledge-quality.js, copied and adapted, not imported): the question list with 編輯 and
// 刪除, the editor (question, expected answer, question type, expected evidence picked from a search), import and
// export in that page's JSON format, one button that runs every question with progress and cancel, and per question
// the answer, its citations (here: cards that open in the card panel) and whether it met the expectations.
// The questions live in the repository (questions.json, kbapp/bench.py); kb.js runs and saves them.
import { $, h, when } from './dom.js';
import { describe, processorName } from './errors.js';
import { locale, t } from './i18n.js';

// The legacy question types, with their labels.
export const questionTypes = ['answerable', 'no-evidence', 'conflict', 'injection'];
const typeNames = { answerable: 'test.type.answerable', 'no-evidence': 'test.type.noEvidence', conflict: 'test.type.conflict',
  injection: 'test.type.injection' };
export const typeName = type => t(typeNames[type] ?? typeNames.answerable);

/** The question set in the legacy export format (a JSON array), as the earlier page's 匯出 wrote it. */
export function exportJson(questions) {
  return JSON.stringify(questions.map(({ id, query, answer, class: type, evidence }) =>
    ({ id, query, answer: answer ?? null, class: type, evidence: evidence ?? [] })), null, 2) + '\n';
}

const csvCell = value => {
  const text = String(value ?? '');
  return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
};

/** A plain CSV (question, answer, cards, type) with a BOM, so spreadsheet programs read it as UTF-8. */
export function exportCsv(questions) {
  const rows = [['question', 'answer', 'cards', 'type'],
    ...questions.map(item => [item.query, item.answer ?? '', (item.evidence ?? []).join(' '), item.class])];
  return '﻿' + rows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

export const newId = () => 'q-' + crypto.randomUUID().replace(/-/g, '').slice(0, 12);

/**
 * What one finished question shows: 'match', 'mismatch' or 'unknown' (無法判斷: the judge's reply could not be read;
 * never counted as a match). A result from before 1.0.4 has no outcome and is read from match.
 */
export const outcomeOf = result => ['match', 'mismatch', 'unknown'].includes(result?.outcome) ? result.outcome
  : result?.match ? 'match' : 'mismatch';

/** { total, matched, unknown, failed, done } of a run's results. */
export function scoreOf(results) {
  return {
    total: results.length,
    matched: results.filter(item => item.state === 'done' && item.result?.match).length,
    unknown: results.filter(item => item.state === 'done' && !item.result?.match && outcomeOf(item.result) === 'unknown').length,
    failed: results.filter(item => item.state === 'failed').length,
    done: results.filter(item => item.state === 'done' || item.state === 'failed').length,
  };
}

// ---- the tab ----

/**
 * The 測試 tab. `ctx`: { view, kb, busy, runButton, history, openCard, searchCards, save, importQuestions, exportQuestions,
 * run, settings }; the editor state is view.questionEdit.
 */
export function testPanel(ctx) {
  const { view } = ctx;
  return [
    h('section', { class: 'step', id: 'test-run', 'aria-labelledby': 'test-title' },
      h('h2', { id: 'test-title' }, t('stage.test')),
      h('p', { class: 'muted' }, t('test.hint')),
      h('p', { id: 'test-processor' }, t('test.using', { processor: processorName(view.processor) }), ' ',
        h('button', { type: 'button', class: 'link', id: 'test-settings', onclick: ctx.settings }, t('ingest.change'))),
      h('div', { class: 'actions' }, ctx.runButton('test', ctx.run, ctx.runBlocked())),
      ctx.helperWarning()),
    resultsBlock(ctx),
    questionsBlock(ctx),
    historyBlock(ctx),
  ];
}

/**
 * 1.0.6 (field test: 載入中… for 30–60 s, and no sign of 儲存題目 until it ended): what the question set is doing now,
 * and how long OEP makes the page wait for a job start when it does.
 */
export function questionsProgress(view) {
  const work = view.questionsWork ?? (view.questions || view.questionsError ? null : 'loading');
  if (!work) return h('p', { id: 'questions-progress', hidden: true });
  const text = { loading: t('test.loading'), saving: t('test.saving'), importing: t('test.importing') }[work] ?? t('test.loading');
  const wait = view.waitSeconds ? ' ' + t('run.waitingFor', { seconds: view.waitSeconds }) : view.waitSeconds === -1 ? ' ' + t('run.waiting') : '';
  return h('p', { id: 'questions-progress', class: 'progress-line muted', role: 'status', 'aria-live': 'polite' },
    h('span', { class: 'spinner', 'aria-hidden': 'true' }), ' ', text + wait);
}

function questionsBlock(ctx) {
  const { view } = ctx;
  const list = view.questions;
  const items = list?.questions ?? [];
  const editing = view.questionEdit;
  let body;
  // A set that did not load completely is never edited (1.0.4): the buttons that change it stay off until it loads.
  if (view.questionsError) {
    body = h('div', { class: 'error', role: 'alert', id: 'questions-error' },
      h('p', {}, describe(view.questionsError, { test: true }).text), h('p', {}, t('test.loadFailed')),
      h('button', { type: 'button', id: 'questions-reload', disabled: ctx.busy(), onclick: ctx.reload }, t('test.reload')));
  }
  else if (!list) body = null; // questionsProgress says it is loading
  else if (!items.length) body = h('p', { class: 'empty', id: 'questions-empty' }, t('test.empty'));
  else body = h('ol', { class: 'questions', id: 'question-list' }, items.map(item => h('li', { class: 'question-row', dataset: { question: item.id } },
    h('span', { class: 'question-text' }, item.query),
    h('span', { class: 'muted' }, [typeName(item.class), item.answer ? t('test.hasAnswer') : '',
      item.evidence?.length ? t('test.hasCards', { count: item.evidence.length }) : ''].filter(Boolean).join(' · ')),
    h('span', { class: 'question-actions' },
      h('button', { type: 'button', class: 'link', dataset: { edit: item.id }, disabled: ctx.busy(),
        'aria-label': t('test.editLabel', { question: item.query }), onclick: () => ctx.edit(item) }, t('test.edit')),
      h('button', { type: 'button', class: 'link', dataset: { delete: item.id }, disabled: ctx.busy(),
        'aria-label': t('test.deleteLabel', { question: item.query }), onclick: () => ctx.remove(item) }, t('test.delete'))))));
  return h('section', { class: 'step', id: 'questions', 'aria-labelledby': 'questions-title' },
    // Without the full set the count is unknown: 「題庫（0 題）」 would read as an empty set.
    h('h2', { id: 'questions-title' }, list ? t('test.title', { count: items.length }) : t('test.titlePlain')),
    h('p', { class: 'muted' }, t('test.setHint')),
    h('div', { class: 'actions' },
      h('button', { type: 'button', id: 'question-new', disabled: ctx.busy() || !list, onclick: () => ctx.edit(null) }, t('test.add')),
      h('button', { type: 'button', id: 'questions-import', disabled: ctx.busy() || !list, onclick: ctx.importQuestions }, t('test.import')),
      h('button', { type: 'button', id: 'questions-export-json', disabled: !items.length, onclick: () => ctx.exportQuestions('json') }, t('test.exportJson')),
      h('button', { type: 'button', id: 'questions-export-csv', disabled: !items.length, onclick: () => ctx.exportQuestions('csv') }, t('test.exportCsv'))),
    h('p', { class: 'muted', id: 'questions-import-hint' }, t('test.importHint')),
    questionsProgress(view),
    view.questionsNote ? h('p', { class: 'ok', role: 'status', id: 'questions-note' }, view.questionsNote) : null,
    editing && list ? editor(ctx) : null,
    body);
}

function editor(ctx) {
  const { view } = ctx;
  const edit = view.questionEdit;
  const query = h('textarea', { id: 'question-query', rows: 2, 'aria-required': 'true' }, edit.query ?? '');
  const answer = h('textarea', { id: 'question-answer', rows: 2 }, edit.answer ?? '');
  const type = h('select', { id: 'question-type' }, questionTypes.map(value => h('option', { value, selected: value === edit.class }, typeName(value))));
  const keep = () => { edit.query = query.value; edit.answer = answer.value; edit.class = type.value; };
  for (const field of [query, answer, type]) field.addEventListener('input', keep);
  type.addEventListener('change', keep);
  const chips = h('ul', { class: 'chips', id: 'question-cards' }, (edit.evidence ?? []).map(id => h('li', { class: 'chip' }, id, ' ',
    h('button', { type: 'button', class: 'link', 'aria-label': t('test.removeCard', { id }), onclick: () => {
      keep();
      edit.evidence = edit.evidence.filter(item => item !== id);
      $('question-editor')?.replaceWith(editor(ctx));
      $('question-card-search')?.focus();
    } }, '×'))));
  const search = h('input', { type: 'search', id: 'question-card-search', value: edit.search ?? '', autocomplete: 'off' });
  const matches = h('ul', { class: 'plain', id: 'question-card-matches' },
    edit.matches === null || edit.matches === undefined ? null
      : edit.matches.length ? edit.matches.map(card => h('li', {}, h('button', { type: 'button', class: 'link', dataset: { pick: card.id },
        disabled: (edit.evidence ?? []).includes(card.id), onclick: () => {
          keep();
          edit.evidence = [...edit.evidence ?? [], card.id];
          $('question-editor')?.replaceWith(editor(ctx));
          $('question-card-search')?.focus();
        } }, t('test.addCard')), ' ', card.title, h('span', { class: 'muted' }, ` (${card.id})`)))
        : h('li', { class: 'muted' }, t('test.noCards')));
  const find = h('button', { type: 'button', id: 'question-card-find', onclick: async () => {
    keep();
    edit.search = search.value.trim();
    edit.matches = await ctx.searchCards(edit.search);
    if (view.questionEdit === edit) { $('question-editor')?.replaceWith(editor(ctx)); $('question-card-search')?.focus(); }
  } }, t('test.search'));
  search.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); find.click(); } });
  const state = h('p', { class: 'error-text', role: 'alert', id: 'question-state', hidden: !edit.problem }, edit.problem ?? '');
  const form = h('form', { class: 'field', id: 'question-editor', 'aria-labelledby': 'question-editor-title' },
    h('h3', { id: 'question-editor-title' }, edit.id ? t('test.editTitle') : t('test.add')),
    h('label', {}, t('test.question'), query),
    h('label', {}, t('test.answer'), answer),
    h('label', { class: 'inline' }, t('test.type'), type),
    h('div', {}, h('span', {}, t('test.cards')), chips),
    h('div', { class: 'actions' }, h('label', { class: 'inline' }, t('test.search'), search), find),
    h('small', { class: 'muted' }, t('test.searchHint')),
    matches,
    state,
    h('div', { class: 'actions' },
      h('button', { type: 'submit', class: 'button-primary', id: 'question-save', disabled: ctx.busy() || !view.questions },
        view.questionsWork === 'saving' ? t('test.savingButton') : t('test.save')),
      h('button', { type: 'button', id: 'question-cancel', onclick: () => { view.questionEdit = null; ctx.rerender(); $('question-new')?.focus(); } }, t('action.cancel'))));
  form.addEventListener('submit', event => {
    event.preventDefault();
    keep();
    if (!edit.query.trim()) {
      edit.problem = t('test.needQuestion');
      $('question-editor')?.replaceWith(editor(ctx));
      $('question-query')?.focus();
      return;
    }
    void ctx.saveEdit(edit);
  });
  return form;
}

/** The results of the last run (this session) or the one going on. */
function resultsBlock(ctx) {
  const run = ctx.view.testRun;
  if (!run) return h('section', { id: 'test-results', hidden: true });
  const score = scoreOf(run.results);
  const line = run.cancelled ? t('test.cancelledLine', { done: score.done, total: score.total })
    : run.running ? t('test.runningLine', { done: score.done, total: score.total })
      : t('test.summary', { total: score.total, matched: score.matched });
  return h('section', { class: 'step', id: 'test-results', 'aria-labelledby': 'test-results-title' },
    h('h2', { id: 'test-results-title' }, t('test.resultsTitle', { time: when(run.at, locale()) })),
    h('p', { id: 'test-summary', class: 'test-summary', role: 'status' }, line,
      score.unknown ? ' · ' + t('test.unknownCount', { count: score.unknown }) : '',
      score.failed ? ' · ' + t('test.failedCount', { count: score.failed }) : ''),
    h('p', { class: 'muted' }, t('test.info')),
    h('ol', { class: 'results', id: 'test-result-list' }, run.results.map(entry => resultRow(ctx, entry))));
}

const stateText = entry => {
  switch (entry.state) {
    case 'running': return t('test.state.running');
    case 'failed': return t('test.state.failed');
    case 'cancelled': return t('test.state.cancelled');
    case 'done': return t({ match: 'test.state.match', mismatch: 'test.state.mismatch', unknown: 'test.state.unknown' }[outcomeOf(entry.result)]);
    default: return t('test.state.queued');
  }
};

function resultRow(ctx, entry) {
  const outcome = entry.state === 'done' ? outcomeOf(entry.result) : entry.state;
  const head = [h('span', { class: 'result-state', dataset: { outcome } }, stateText(entry)), ' ', h('span', { class: 'question-text' }, entry.question.query)];
  if (entry.state === 'failed') {
    return h('li', { class: 'result-row', dataset: { question: entry.question.id, outcome } }, head,
      h('p', { class: 'error-text' }, describe(entry.error, { test: true }).text));
  }
  if (entry.state !== 'done') return h('li', { class: 'result-row', dataset: { question: entry.question.id, outcome } }, head);
  const result = entry.result;
  const details = h('details', { open: !result.match },
    h('summary', {}, head),
    h('p', { class: 'result-answer' }, h('strong', {}, t('test.answerLabel')), ' ', result.answer || t('test.noAnswer')),
    h('div', { class: 'result-cited' }, h('strong', {}, t('test.cited')), ' ',
      result.cited?.length ? h('ul', { class: 'chips' }, result.cited.map(card => h('li', { class: 'chip' },
        card.known ? h('button', { type: 'button', class: 'link', dataset: { card: card.id }, onclick: () => ctx.openCard(card.id) }, card.title || card.id)
          : h('span', { class: 'muted' }, t('test.unknownCard', { id: card.id })))))
        : h('span', { class: 'muted' }, t('test.citedNone'))),
    entry.question.answer ? h('p', { class: 'muted' }, t('test.expectedAnswer', { answer: entry.question.answer })) : null,
    h('ul', { class: 'plain checks' }, checkLines(result).map(text => h('li', {}, text))));
  return h('li', { class: 'result-row', dataset: { question: entry.question.id, outcome } }, details);
}

/** The checks of one result in plain words. */
export function checkLines(result) {
  const checks = result?.checks ?? {};
  const lines = [];
  if (checks.refusal) lines.push(checks.refusal.ok ? t('test.check.refusalOk') : t('test.check.refusalNo'));
  if (checks.cards) lines.push(checks.cards.ok ? t('test.check.cardsOk') : t('test.check.cardsMissing', { ids: (checks.cards.missing ?? []).join(', ') }));
  if (checks.answer) {
    const text = checks.answer.ok === true ? t('test.check.answerOk') : checks.answer.ok === false ? t('test.check.answerNo') : t('test.check.answerUnknown');
    lines.push(checks.answer.reason ? text + ' ' + t('test.check.reason', { reason: checks.answer.reason }) : text);
  }
  if (!checks.refusal && !checks.cards && !checks.answer) lines.push(result?.found ? t('test.check.answered') : t('test.check.notAnswered'));
  return lines;
}

function historyBlock(ctx) {
  const runs = ctx.history();
  return h('section', { class: 'step', id: 'test-history', 'aria-labelledby': 'test-history-title' },
    h('h2', { id: 'test-history-title' }, t('test.historyTitle')),
    runs.length ? h('ul', { class: 'plain', id: 'test-history-list' }, runs.map(run => h('li', {},
      t('test.history', { time: when(run.at, locale()), total: Number(run.total ?? 0), matched: Number(run.matched ?? 0),
        processor: processorName(run.processor) }),
      run.failed ? ' · ' + t('test.failedCount', { count: Number(run.failed) }) : '')))
      : h('p', { class: 'muted', id: 'test-history-none' }, t('test.historyNone')));
}
