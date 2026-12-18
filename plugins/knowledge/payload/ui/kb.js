// Screen 2: one knowledge base (1.0.1 owner stage model). A stage row at the top is also the tab navigation:
//   1 原始資料 → 2 擷取卡片 → 3 建立關聯資料庫 → 4 產出知識庫 → 5 測試 (1.0.3, bench.js) → 6 推送 (only for a KB
//   linked to the knowledge service), and a separate 設定 tab with every configuration control.
// 「全部自動執行」 runs the stages in order without asking; each stage tab has its own 執行此階段. A failed stage is
// marked and stops the automatic run; what earlier stages did stays. 選用 (per raw file and per card) is kept in the
// repository (selection.json): unselected raw files are not made into cards, unselected cards are left out of the
// index the agent tools read. There is no review step: a card that passes the check is accepted and committed.
import { exportCsv, exportJson, newId, questionsProgress, scoreOf, testPanel } from './bench.js';
import { closeCard, openCard } from './card.js';
import { databaseState, databaseView } from './database.js';
import { confirm, dialog, downloadExampleSkill, pick, pickSkill, serviceBox, serviceConnected } from './dialogs.js';
import { $, bytes, fill, h, when } from './dom.js';
import { describe, helperReason, processorName, rejection, testError } from './errors.js';
import { openHelp } from './help.js';
import { emptyPane, previewPane, stopPreviewLoad } from './preview.js';
import { locale, t } from './i18n.js';
import { run } from './runs.js';
import { CoreError } from './core.js';
import { app, benchHistory, forgetBench, forgetLast, kbSettings, rememberBench, rememberLast, rememberSettings, rememberSummaries } from './state.js';

// What the first job of each run or page job gets staged from the repository (design §6.2 jobs.start repo.stage).
// Later jobs of a run stage what the worker names in next.stage.
const firstStage = {
  store: ['kb.json', 'skill/'],
  generate: ['kb.json', 'skill/', 'selection.json', '.index/'],
  cards: ['kb.json', 'skill/'],
  // 1.0.6: a Skill change also works on the raw files still waiting for cards (kbapp/chain.py pending_raw).
  skill: ['kb.json', 'skill/', 'selection.json', '.index/'],
  // Everything the index build reads (kbapp/pageops.py INDEX_STAGE), so it is one job: OEP starts at most 20 jobs a
  // minute for a page, and the stage tabs already use several.
  index: ['kb.json', 'skill/', 'cards/', 'raw/', '.index/', 'selection.json'],
  // 1.0.6: the browse after every change also brings the question set's first page (no job of its own for 測試).
  browse: ['.index/', 'questions.json'],
  rawList: ['kb.json', 'selection.json', '.index/index.sqlite'],
  cardList: ['cards/', 'selection.json'],
  verify: ['kb.json', 'skill/', 'cards/', '.index/index.sqlite'],
  select: ['selection.json'],
  // Stage 5 測試: the question set, and one benchmark question (it reads the index as the agent tools do).
  questions: ['questions.json'],
  // Saving or importing questions also stages the index, so the worker can carry it over to the new commit
  // (kbapp/bench.py restamp): a question edit then needs no index rebuild.
  questionsSave: ['questions.json', '.index/index.sqlite', '.index/summary.json'],
  ask: ['.index/index.sqlite'],
};
const processors = ['gateway', 'claude-code', 'codex'];

// The stages in order (1.0.3: 測試 between 產出知識庫 and 推送).
const stageKeys = ['raw', 'ingest', 'merge', 'edition', 'test', 'push'];
const stageNames = { raw: 'stage.raw', ingest: 'stage.ingest', merge: 'stage.merge', edition: 'stage.edition', test: 'stage.test', push: 'stage.push' };
const stateNames = { current: 'stage.running', done: 'stage.done', skipped: 'stage.skipped', failed: 'stage.failed' };

/** The open knowledge base's page state. Survives a language switch; reset when another knowledge base opens. */
let view = null;

function fresh(id) {
  return {
    id,
    tab: 'raw',
    picks: { raw: [], cards: [] },
    processor: 'gateway',
    helpers: null,
    /** Per stage: { state: 'idle' | 'current' | 'done' | 'skipped' | 'failed', text }. */
    stages: Object.fromEntries(stageKeys.map(key => [key, { state: 'idle', text: '' }])),
    auto: false,
    progress: null,
    controller: null,
    error: null,
    note: null,
    pushError: null,
    /** 1.0.5: the raw file in the right pane of 1 原始資料: { sha, name, path, mode: 'preview' | 'source' }. */
    rawList: null, rawError: null, rawPreview: null, storeResult: null,
    /** The last view chosen in the right pane (預覽 or 原始碼); kept when the pane is closed and another file opens. */
    previewMode: 'preview',
    /** Fetched text renditions by sha256 (預覽), so drawing the screen again starts no new raw-text job. */
    rawTexts: new Map(),
    cardList: null, cardError: null,
    /** 1.0.6: the last ② run of this visit (per-file outcomes), shown in 2 擷取卡片. */
    ingestResult: null,
    edits: { raw: {}, cards: {} },
    verify: null,
    showRejected: false,
    filters: { tags: {}, title: '', related: null, relation: '' },
    browse: null, cards: [], next: null, browseError: null,
    /** 1.0.5 ④: 'cards' (the cards agents read) or 'db' (資料庫內容), and the database viewer's state for one index. */
    editionView: 'cards', db: null,
    generation: 0,
    settingsState: null,
    skillState: null,
    /** 測試: the question set ({ questions, total, skipped }), the open editor, the last run (also kept per KB below). */
    questions: null, questionsError: null, questionsNote: null, questionEdit: null,
    /** 1.0.6: what the question set is doing ('loading' | 'saving' | 'importing') and a wait for a job start, in seconds. */
    questionsWork: null, waitSeconds: null,
    testRun: testRuns.get(id) ?? null,
  };
}

/** Per knowledge base, the last 測試 run of this session: { at, processor, results, running, cancelled }. */
const testRuns = new Map();
/** What a new visit of the same knowledge base keeps from the visit before (everything else is loaded again). */
const carried = ['tab', 'picks', 'processor', 'stages', 'storeResult', 'rawTexts', 'edits', 'verify', 'filters', 'showRejected',
  'error', 'note', 'pushError', 'questionEdit', 'rawPreview', 'previewMode', 'editionView', 'ingestResult'];

const repo = () => app.repos.find(item => item.id === view?.id);
// A stage, an index rebuild or a save of 名稱與說明 (app.busy) is going on for the open knowledge base.
const busy = () => Boolean(view?.progress || view?.auto || (view && app.busy.has(view.id)));
/**
 * True while the person still looks at the knowledge base whose state `v` is. Every handler checks it after each
 * await: ← 知識庫 or another knowledge base must never be drawn over by a run that ends later.
 */
const still = v => Boolean(v) && view === v && app.screen === 'kb';
// 1.0.6: 6 推送 is always there; for a knowledge base only on this computer it offers 放到知識服務.
const tabsOf = () => [...stageKeys, 'settings'];

let watchingWaits = false;
/** 1.0.6: a job that waits for OEP's start limit shows the wait next to the question set (the run line has its own). */
function watchWaits() {
  if (watchingWaits || typeof app.core?.onWaiting !== 'function') return;
  watchingWaits = true;
  app.core.onWaiting(seconds => {
    if (!view) return;
    view.waitSeconds = seconds === 0 ? null : seconds ?? -1;
    if (app.screen === 'kb' && view.tab === 'test') $('questions-progress')?.replaceWith(questionsProgress(view));
  });
}

export async function openKb(root, id) {
  watchWaits();
  closeCard();
  stopPreviewLoad();
  // Every visit gets its own state object, so work that started on an earlier visit (and is still awaiting) never
  // draws on this one: still(v) is false for it. Back on the same knowledge base, the person's choices and the stage
  // row are kept; its lists are loaded again (a run that ended after ← may have changed them).
  const before = view?.id === id ? view : null;
  view = fresh(id);
  if (before) for (const key of carried) view[key] = before[key];
  view.root = root;
  const v = view;
  const preferred = kbSettings(id).processor;
  if (processors.includes(preferred)) view.processor = preferred;
  else {
    try {
      // Before 1.0.1 the page kept one processor for every knowledge base.
      const { value } = await app.core.call('viewer.get', { key: 'processor' });
      if (processors.includes(value)) v.processor = value;
    } catch { /* The default stays. */ }
  }
  if (!still(v)) return;
  rerenderKb();
  await Promise.all([loadHelpers(), loadBrowse({ reset: true }).then(() => loadTab())]);
}

/** Shows `error` in the screen's error line and keeps it in the state, so a redraw does not hide it (1.0.6 review #8). */
export function showKbError(id, error) {
  if (app.screen !== 'kb' || view?.id !== id) return;
  view.error = error;
  rerenderKb();
}

/** Draws the whole screen from the state (after opening, a language switch or a stage). */
export function rerenderKb() {
  // Only the knowledge base screen is drawn here; the list (←) is never overwritten.
  if (app.screen !== 'kb') return;
  const kb = repo();
  if (!view || !kb) { void app.showList(); return; }
  if (!tabsOf(kb).includes(view.tab)) view.tab = 'raw';
  settleStages(view);
  fill(view.root,
    h('header', { class: 'screen-head' },
      h('div', {},
        h('button', { type: 'button', class: 'link back', id: 'back', onclick: () => { view.controller?.abort(); stopPreviewLoad(); void app.showList(); } }, t('kb.back')),
        h('h1', { id: 'kb-title' }, kb.title),
        kb.about ? h('p', { class: 'muted about' }, kb.about) : null,
        skillLine(kb)),
      h('div', { class: 'actions' },
        h('button', { type: 'button', id: 'help', 'aria-label': t('help.open'), onclick: () => openHelp('start') }, t('help.button')))),
    stageRow(kb),
    h('p', { class: 'error', role: 'alert', id: 'kb-error', hidden: !view.error }, view.error ? errorBlock(view.error) : null),
    h('p', { class: 'ok', role: 'status', id: 'kb-note', hidden: !view.note }, view.note ?? ''),
    pushErrorBlock(),
    progressBlock(),
    h('div', { id: 'tab-' + view.tab, role: 'tabpanel', class: 'tab-panel', 'aria-labelledby': `tab-${view.tab}-button` }, panel(kb)));
}

function panel(kb) {
  switch (view.tab) {
    case 'raw': return rawPanel();
    case 'ingest': return ingestPanel();
    case 'merge': return mergePanel(kb);
    case 'edition': return editionPanel(kb);
    case 'test': return testTab(kb);
    case 'push': return pushPanel(kb);
    default: return settingsPanel(kb);
  }
}

// ---- the stage row (also the tabs) ----

function stageRow(kb) {
  const names = tabsOf(kb);
  const select = name => {
    if (view.tab === name) return;
    view.tab = name;
    closeCard();
    // A preview load uses the page's jobs; it stops when the person leaves 原始資料 (its ranges are kept).
    stopPreviewLoad();
    rerenderKb();
    $(`tab-${name}-button`)?.focus();
    void loadTab();
  };
  const tab = (name, index) => {
    const stage = view.stages[name];
    const state = stage?.state ?? 'idle';
    const detail = [state !== 'idle' ? t(stateNames[state]) : '', stage?.text ?? ''].filter(Boolean).join(' · ');
    return h('button', { type: 'button', role: 'tab', id: `tab-${name}-button`, class: 'stage-tab', 'aria-selected': String(view.tab === name),
      'aria-controls': `tab-${name}`, tabindex: view.tab === name ? '0' : '-1', dataset: { stage: name, state },
      onclick: () => select(name) },
    name === 'settings' ? h('span', { class: 'step-number', 'aria-hidden': 'true' }, '⚙')
      : h('span', { class: 'step-number', 'aria-hidden': 'true' }, String(index + 1)),
    h('span', { class: 'stage-name' }, name === 'settings' ? t('tab.settings') : t(stageNames[name])),
    detail ? h('small', { class: 'stage-detail' }, detail) : null);
  };
  const list = h('div', { role: 'tablist', class: 'stage-row', id: 'stages', 'aria-label': t('stage.label') }, names.map(tab));
  list.addEventListener('keydown', event => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    event.preventDefault();
    const at = names.indexOf(view.tab);
    select(names[(at + (event.key === 'ArrowRight' ? 1 : -1) + names.length) % names.length]);
  });
  return h('nav', { class: 'stage-bar', 'aria-label': t('stage.label') }, list,
    h('button', { type: 'button', class: 'button-primary', id: 'run-all', disabled: busy(), onclick: () => void runAll() }, t('stage.runAll')));
}

/**
 * 1.0.6 (field test: after 全部自動執行 tab 3 still said 進行中 and tab 4 said 「0 張卡片」 while the index had 6 cards;
 * they were right only after switching tabs): the tab labels are brought up to date at the end of every stage and run.
 * Once no work is going on, no stage is left 進行中; the counts come from what was loaded last.
 */
export function settleStages(v, { finished = false } = {}) {
  if (!v) return;
  if (finished && !v.progress && !v.auto && !app.busy.has(v.id)) {
    for (const key of stageKeys) if (v.stages[key].state === 'current') v.stages[key] = { state: 'done', text: v.stages[key].text };
  }
  const counts = v.browse?.counts;
  if (counts && ['idle', 'done'].includes(v.stages.edition.state)) v.stages.edition.text = t('stage.cards', { count: counts.cards ?? 0 });
  if (v.rawList && v.stages.raw.state === 'idle') v.stages.raw.text = t('stage.rawCount', { count: v.rawList.total ?? 0 });
  if (v.cardList && v.stages.ingest.state === 'idle') v.stages.ingest.text = t('stage.cards', { count: v.cardList.total ?? 0 });
  if (v.questions && v.stages.test.state === 'idle') v.stages.test.text = t('test.count', { count: v.questions.questions?.length ?? 0 });
}

function setStage(key, state, text) {
  if (!view.stages[key]) return;
  view.stages[key] = { state, text: text ?? (state === 'current' ? view.stages[key].text : '') };
  const row = $('stages');
  if (row && repo()) row.closest('nav')?.replaceWith(stageRow(repo()));
}

/** The 執行此階段 button of a stage tab. */
function runButton(key, action, reason = '') {
  const blocked = reason || (busy() ? t('run.busy') : '');
  return [h('button', { type: 'button', class: 'button-primary', id: `run-${key}`, disabled: Boolean(blocked),
    'aria-describedby': blocked ? `run-${key}-reason` : null, onclick: () => void action() }, t('stage.runThis')),
  blocked ? h('small', { id: `run-${key}-reason`, class: 'muted' }, blocked) : null];
}

// ---- progress ----

function progressBlock() {
  if (!view.progress) return h('section', { id: 'progress', hidden: true });
  const step = view.progress;
  const text = step.waiting ? (step.seconds ? t('run.waitingFor', { seconds: step.seconds }) : t('run.waiting'))
    : step.phase === 'helper' ? t('run.helper', { helper: processorName(view.processor), index: step.index, total: step.total, name: step.label })
      : Number.isFinite(step.percent) ? t('run.percent', { label: step.label, percent: step.percent }) : t('run.working', { label: step.label });
  return h('section', { id: 'progress', class: 'progress', role: 'status', 'aria-live': 'polite' },
    h('span', { class: 'spinner', 'aria-hidden': 'true' }), h('span', { id: 'progress-text' }, text),
    view.controller ? h('button', { type: 'button', id: 'run-cancel', onclick: () => view.controller?.abort() }, t('action.cancel')) : null);
}

function setProgress(label, step = {}) {
  const started = !view.progress;
  view.progress = { label, ...step };
  const block = $('progress');
  if (!started && block) block.replaceWith(progressBlock());
  else rerenderKb();
}

/**
 * Runs one stage's work with the progress line and the stage marked as running. Resolves the work's result, or null
 * after a failure (the stage is marked 未完成 and the error shown; nothing earlier is touched).
 */
async function stageWork(key, label, work) {
  const kb = repo();
  if (!kb || view.progress) return null;
  const id = kb.id;
  const v = view;
  v.error = null;
  if (!v.auto) v.note = null;
  v.controller = new AbortController();
  app.busy.set(id, 'run');
  setStage(key, 'current');
  setProgress(label);
  try {
    return await work(v.controller.signal, kb) ?? {};
  } catch (error) {
    v.stages[key] = { state: 'failed', text: '' };
    v.error = error?.name === 'AbortError' ? { code: 'cancelled' } : error;
    return null;
  } finally {
    app.busy.delete(id);
    v.progress = null;
    v.controller = null;
    // Work of an earlier visit of this knowledge base ended: the visit on screen may enable its buttons again.
    if (!still(v) && view?.id === id && app.screen === 'kb') rerenderKb();
  }
}

/** A worker run (runs.js) whose steps move the stage row: start/convert, generate/helpers, place. */
function runChain(kind, kb, signal, { picks = [], processor = 'gateway', label }) {
  // A progress report can arrive after the run ended; it must not mark a stage running or show progress again.
  let over = false;
  return run(app.core, {
    kb: kb.id, input: { op: 'run', kind, expectedHead: kb.head?.id ?? null }, picks, processor, stage: firstStage[kind],
  }, { signal, onStep: step => {
    if (over || view?.id !== kb.id) return;
    const key = stageOf(kind, step);
    if (key && view.stages[key]?.state !== 'current') {
      for (const earlier of stageKeys.slice(0, stageKeys.indexOf(key))) {
        if (view.stages[earlier].state === 'current') setStage(earlier, 'done', view.stages[earlier].text);
      }
      setStage(key, 'current');
    }
    if (step.phase === 'next') {
      const counts = step.counts ?? {};
      if (key === 'raw' && Number.isFinite(counts.files)) view.stages.raw.text = t('stage.files', { done: counts.converted ?? 0, total: counts.files });
      if (key === 'ingest' && Number.isFinite(counts.cards)) view.stages.ingest.text = t('stage.cards', { count: counts.cards });
      return;
    }
    setProgress(label, step);
  } }).finally(() => { over = true; });
}

/** The stage a run step belongs to. A ② run (generate) also passes through ③: the check and merge happen at place. */
export function stageOf(kind, info) {
  if (info.phase === 'helper') return 'ingest';
  const step = info.step ?? 'start';
  if (kind === 'store') return 'raw';
  if (kind === 'cards') return 'merge';
  if (step === 'place') return 'merge';
  return 'ingest';
}

// ---- 1 原始資料 ----

function pickSummary(list) {
  if (!list.length) return t('pick.none');
  const files = list.filter(item => item.kind === 'file').reduce((sum, item) => sum + item.count, 0);
  const folders = list.filter(item => item.kind === 'folder').length;
  return [files ? t('pick.files', { count: files }) : null, folders ? t('pick.folders', { count: folders }) : null].filter(Boolean).join(t('pick.and'));
}

function pickButtons(slotName) {
  const add = kind => async () => {
    const v = view;
    try {
      const picked = await pick(kind);
      if (!picked) return;
      v.picks[slotName].push({ ...picked, kind });
      v.error = null;
    } catch (error) { v.error = error; }
    if (!still(v)) return;
    rerenderKb();
    $(`run-${slotName === 'raw' ? 'raw' : 'import'}`)?.focus();
  };
  const list = view.picks[slotName];
  return [
    h('button', { type: 'button', id: `${slotName}-files`, disabled: busy(), onclick: add('file') }, t('pick.chooseFiles')),
    h('button', { type: 'button', id: `${slotName}-folder`, disabled: busy(), onclick: add('folder') }, t('pick.chooseFolder')),
    h('span', { id: `${slotName}-picked`, class: 'muted', role: 'status' }, pickSummary(list)),
    list.length ? h('button', { type: 'button', class: 'link', id: `${slotName}-clear`, disabled: busy(),
      'aria-label': t('pick.clearLabel'), onclick: () => { view.picks[slotName] = []; rerenderKb(); } }, t('pick.clear')) : null,
  ];
}

function rawPanel() {
  const stored = view.storeResult;
  return [
    h('section', { class: 'step', id: 'raw-add', 'aria-labelledby': 'raw-title' },
      h('h2', { id: 'raw-title' }, t('raw.title')),
      h('p', { class: 'muted' }, t('raw.hint')),
      h('div', { class: 'actions' }, pickButtons('raw')),
      h('div', { class: 'actions' }, runButton('raw', () => runRawStage(), view.picks.raw.length ? '' : t('raw.needPick'))),
      stored?.rejected?.length ? rejectedList('raw-rejected', stored.rejected, Number(stored.rejectedTotal ?? stored.rejected.length)) : null),
    // 1.0.5: the files on the left (選用 and state), the chosen file on the right (預覽 / 原始碼).
    h('div', { class: 'raw-panes', id: 'raw-panes' }, selectionList('raw'), rawPreview()),
  ];
}

async function runRawStage({ push = true } = {}) {
  const handles = view.picks.raw.map(item => item.handle);
  if (!handles.length) return false;
  const v = view;
  const summary = await stageWork('raw', t('run.raw'), (signal, kb) => runChain('store', kb, signal, { picks: handles, label: t('run.raw') }));
  if (!still(v)) return false;
  if (!summary) { await afterChange(); return false; }
  const stored = summary.stored?.length ?? 0;
  const existing = summary.existing?.length ?? 0;
  const rejected = Number(summary.rejectedTotal ?? summary.rejected?.length ?? 0);
  setStage('raw', 'done', t('stage.files', { done: stored + existing, total: stored + existing + rejected }));
  view.storeResult = summary;
  view.picks.raw = [];
  view.rawList = null;
  if (summary.commit) await rememberLast(v.id, { ...summary, kind: 'store', at: new Date().toISOString() });
  v.note = t('raw.stored', { stored, existing, rejected }) + (summary.ocr ? ' ' + t('last.ocr', { count: summary.ocr }) : '');
  if (!await afterChange()) return false;
  if (push && summary.commit) await pushAfterRun();
  return still(v);
}

/** The right pane of 1 原始資料 (preview.js). The file's size and state come from the list when it has the file. */
function rawPreview() {
  const chosen = view.rawPreview;
  if (!chosen) return emptyPane();
  const listed = view.rawList?.raw?.find(item => item.sha256 === chosen.sha);
  const item = { sha256: chosen.sha, path: listed?.path ?? chosen.path, name: listed?.name ?? chosen.name, bytes: listed?.bytes ?? chosen.bytes };
  const v = view;
  return previewPane(view.id, item, chosen, {
    cache: view.rawTexts,
    onMode: mode => {
      if (!still(v)) return;
      v.rawPreview = { ...v.rawPreview, mode };
      v.previewMode = mode;
      $('raw-preview')?.replaceWith(rawPreview());
      $(`preview-mode-${mode}`)?.focus();
    },
    onClose: () => {
      stopPreviewLoad();
      v.rawPreview = null;
      $('raw-preview')?.replaceWith(rawPreview());
      $(`raw-show-${chosen.sha.slice(0, 16)}`)?.focus();
    },
  });
}

/** Shows one raw file in the right pane of 1 原始資料 (a file in the list, or a raw file a card cites). */
function showRaw(item, mode) {
  const v = view;
  if (!v) return;
  if (v.rawPreview?.sha !== item.sha256) stopPreviewLoad();
  v.rawPreview = { sha: item.sha256, name: item.name || String(item.path ?? '').replace(/^raw\//, ''), path: item.path, bytes: item.bytes,
    mode: mode ?? v.previewMode ?? 'preview' };
  if (v.tab !== 'raw') {
    v.tab = 'raw';
    closeCard();
    rerenderKb();
    void loadTab();
  } else {
    for (const row of document.querySelectorAll('.select-row[aria-current]')) row.removeAttribute('aria-current');
    document.querySelector(`[data-preview="${item.sha256}"]`)?.closest('.select-row')?.setAttribute('aria-current', 'true');
    $('raw-preview')?.replaceWith(rawPreview());
  }
  $('raw-preview')?.scrollIntoView({ block: 'nearest' });
}
// The card panel's raw files open here too (card.js 在原始資料中查看).
app.showRaw = (kb, item) => { if (view?.id === kb && app.screen === 'kb') showRaw(item, 'preview'); };

// ---- 選用 lists (raw files in 1, cards in 2) ----

function selectionList(kind) {
  const list = kind === 'raw' ? view.rawList : view.cardList;
  const error = kind === 'raw' ? view.rawError : view.cardError;
  const items = list ? (kind === 'raw' ? list.raw : list.cards) ?? [] : [];
  const edits = view.edits[kind];
  const changed = Object.keys(edits).length;
  const key = item => kind === 'raw' ? item.sha256 : item.id;
  const used = item => key(item) in edits ? edits[key(item)] : item.used !== false;
  let body;
  // A failed list waits for 再試一次 (1.0.6, review B2); it is read again only on that or on opening the tab again.
  if (error) body = h('div', { class: 'db-failed' }, h('p', { class: 'error', role: 'alert', id: `${kind}-list-error` }, describe(error).text),
    h('button', { type: 'button', id: `${kind}-list-retry`, onclick: () => void (kind === 'raw' ? loadRaw() : loadCardList()) }, t('action.retry')));
  else if (!list) body = h('p', { class: 'muted', role: 'status' }, t('page.loading'));
  else if (!items.length) body = h('p', { class: 'empty', id: `${kind}-empty` }, kind === 'raw' ? t('raw.none') : t('ingest.none'));
  else body = h('ul', { class: 'select-list', id: `${kind}-list` }, items.map(item => {
    const box = h('input', { type: 'checkbox', checked: used(item), disabled: busy(), dataset: { key: key(item) },
      'aria-label': t('select.use', { name: kind === 'raw' ? item.name : item.title }) });
    box.addEventListener('change', () => {
      if (box.checked === (item.used !== false)) delete edits[key(item)];
      else edits[key(item)] = box.checked;
      $(`${kind}-save`)?.replaceWith(saveButton(kind));
    });
    return h('li', { class: used(item) ? 'select-row' : 'select-row unused',
      'aria-current': kind === 'raw' && view.rawPreview?.sha === item.sha256 ? 'true' : null },
      h('label', { class: 'inline' }, box, h('span', { class: 'visually-hidden' }, t('select.label'))),
      kind === 'raw' ? rawRow(item) : cardRow(item));
  }));
  return h('section', { class: 'step', id: `${kind}-files-block`, 'aria-labelledby': `${kind}-list-title` },
    h('h2', { id: `${kind}-list-title` }, kind === 'raw' ? t('raw.listTitle', { count: list?.total ?? 0 }) : t('ingest.listTitle', { count: list?.total ?? 0 })),
    h('p', { class: 'muted' }, kind === 'raw' ? t('select.rawHint') : t('select.cardsHint')),
    body,
    list?.next != null ? h('button', { type: 'button', id: `${kind}-more`, onclick: () => void (kind === 'raw' ? loadRaw(true) : loadCardList(true)) }, t('cards.more')) : null,
    changed || items.length ? h('div', { class: 'actions' }, saveButton(kind)) : null);
}

function saveButton(kind) {
  const changed = Object.keys(view.edits[kind]).length;
  return h('button', { type: 'button', id: `${kind}-save`, disabled: !changed || busy(), onclick: () => void saveSelection(kind) },
    changed ? t('select.save', { count: changed }) : t('select.saved'));
}

function rawRow(item) {
  const state = !item.converted ? t('raw.noText') : item.processed ? t('raw.processed', { count: item.cards ?? 0 }) : t('raw.pending');
  // 1.0.5: the name opens the file in the right pane (every file, also one without readable text: a scan shows as it is).
  return h('span', { class: 'select-main' },
    h('button', { type: 'button', class: 'link card-title raw-show', id: `raw-show-${item.sha256.slice(0, 16)}`, dataset: { preview: item.sha256 },
      'aria-label': t('raw.showLabel', { name: item.name }), onclick: () => showRaw(item) }, item.name),
    h('span', { class: 'muted' }, [bytes(Number(item.bytes)), state].filter(Boolean).join(' · ')));
}

function cardRow(item) {
  return h('button', { type: 'button', class: 'card-row', dataset: { card: item.id }, onclick: () => void openCard(view.id, item.id) },
    h('span', { class: 'card-title' }, item.title),
    h('span', { class: 'card-tags muted' }, tagText(item.tags)));
}

const tagText = tags => Object.entries(tags ?? {}).map(([name, values]) => `${name}: ${[values].flat().join(', ')}`).join(' · ');

async function saveSelection(kind) {
  const edits = view.edits[kind];
  if (!Object.keys(edits).length) return;
  const key = kind === 'raw' ? 'raw' : 'merge';
  const v = view;
  const result = await stageWork(key, t('run.select'), async (signal, kb) => {
    const { result: saved } = await app.core.job({ input: { op: 'select', [kind]: { ...edits }, expectedHead: kb.head?.id ?? null },
      repo: { id: kb.id, stage: firstStage.select } }, { signal });
    return saved;
  });
  if (!still(v)) return;
  if (!result) { await afterChange(); return; }
  v.edits[kind] = {};
  setStage(key, 'done', v.stages[key].text);
  v.note = t('select.done');
  v.rawList = null;
  v.cardList = null;
  if (!await afterChange({ reindex: Boolean(result.changed) })) return;
  if (result.changed) await pushAfterRun();
}

// ---- 2 擷取卡片 ----

function helperState() {
  if (view.processor === 'gateway') return null;
  const helper = view.helpers?.find(item => item.id === view.processor);
  if (!view.helpers) return { ready: false, reason: 'checking', text: t('helper.reason.checking') };
  if (!helper) return { ready: false, reason: 'missing', text: t('helper.notReady', { helper: processorName(view.processor), reason: helperReason('missing') }) };
  if (helper.ready) return { ready: true };
  return { ready: false, reason: helper.reason, text: t('helper.notReady', { helper: processorName(view.processor), reason: helperReason(helper.reason) }) };
}

async function loadHelpers(recheck = false) {
  const v = view;
  try {
    const listed = await app.core.call('helpers.list', recheck ? { recheck: true } : {});
    v.helpers = Array.isArray(listed?.helpers) ? listed.helpers : [];
  } catch {
    v.helpers = [];
  }
  if (still(v)) rerenderKb();
}

function helperWarning() {
  const helper = helperState();
  if (!helper || helper.ready) return null;
  return h('p', { id: 'processor-state', class: 'warning' }, helper.text, ' ',
    helper.reason === 'checking' ? null : h('button', { type: 'button', id: 'helper-recheck', disabled: busy(), onclick: async event => {
      event.currentTarget.disabled = true;
      view.helpers = view.helpers?.map(item => item.id === view.processor ? { ...item, ready: false, reason: 'checking' } : item) ?? null;
      await loadHelpers(true);
      $('helper-recheck')?.focus() ?? $('run-ingest')?.focus();
    } }, t('helper.recheck')));
}

function ingestPanel() {
  const helper = helperState();
  const reason = helper && !helper.ready ? t('raw.needHelper') : '';
  return [
    h('section', { class: 'step', id: 'ingest-run', 'aria-labelledby': 'ingest-title' },
      h('h2', { id: 'ingest-title' }, t('ingest.title')),
      h('p', { class: 'muted' }, t('ingest.hint')),
      h('p', { id: 'ingest-processor' }, t('ingest.using', { processor: processorName(view.processor) }), ' ',
        h('button', { type: 'button', class: 'link', id: 'ingest-settings', onclick: () => { view.tab = 'settings'; rerenderKb(); $('settings-processor')?.focus(); } },
          t('ingest.change'))),
      h('div', { class: 'actions' }, runButton('ingest', () => runIngestStage(), reason)),
      helperWarning(),
      ingestResult()),
    selectionList('cards'),
  ];
}

/** The last ② run (this visit, else the remembered one) when it made cards: generate, a Skill change or a raw run. */
function lastIngest() {
  if (view.ingestResult) return view.ingestResult;
  const last = app.lastRuns.get(view.id);
  return last && ['generate', 'skill', 'raw'].includes(last.kind) && Array.isArray(last.files) ? last : null;
}

/** ingest outcome counts of a run summary: { accepted, rejected, empty }. */
export function ingestCounts(summary) {
  const files = Array.isArray(summary?.files) ? summary.files : [];
  return {
    accepted: Number(summary?.accepted ?? 0) + Number(summary?.updated ?? 0),
    rejected: Number(summary?.rejectedTotal ?? summary?.rejected?.length ?? 0),
    empty: Number(summary?.emptyTotal ?? files.filter(item => item.outcome === 'empty').length),
  };
}

const shownFiles = 20;

/**
 * 1.0.6 (field test: stage 2 said only 「完成 · N 張卡片」): what the last extraction did, in stage 2 itself — accepted,
 * rejected and empty counts, a link to the reasons in 3, and one short line per raw file.
 */
function ingestResult() {
  const summary = lastIngest();
  if (!summary) return null;
  const counts = ingestCounts(summary);
  const files = Array.isArray(summary.files) ? summary.files : [];
  const fileLine = item => {
    switch (item.outcome) {
      case 'cards': return t('ingest.file.cards', { count: Number(item.cards ?? 0) });
      case 'empty': return t('ingest.file.empty');
      default: {
        const why = item.reason ? rejection(item.reason) : t('reason.other');
        return Number(item.refused ?? 0) ? t('ingest.file.refused', { count: Number(item.refused), reason: why }) : t('ingest.file.rejected', { reason: why });
      }
    }
  };
  const more = Number(summary.filesTotal ?? files.length) - Math.min(files.length, shownFiles);
  return h('div', { id: 'ingest-result', class: 'ingest-result' },
    h('h3', { id: 'ingest-result-title' }, t('ingest.resultTitle')),
    h('p', { id: 'ingest-counts' }, t('ingest.counts', counts), counts.rejected ? ' ' : null,
      counts.rejected ? h('button', { type: 'button', class: 'link', id: 'ingest-reasons', onclick: () => {
        view.tab = 'merge';
        view.showRejected = true;
        closeCard();
        rerenderKb();
        $('rejected')?.scrollIntoView({ block: 'nearest' });
        $('tab-merge-button')?.focus();
      } }, t('ingest.reasonsLink')) : null),
    files.length ? h('ul', { class: 'plain ingest-files', id: 'ingest-files' }, files.slice(0, shownFiles).map(item =>
      h('li', { dataset: { outcome: item.outcome ?? '' } },
        h('span', { class: 'name' }, String(item.name ?? '')), ' · ',
        h('span', { class: item.outcome === 'cards' ? 'muted' : 'reason' }, fileLine(item))))) : null,
    more > 0 ? h('p', { class: 'muted' }, t('ingest.moreFiles', { count: more })) : null);
}

/** Whether the knowledge base uses the built-in general Skill (then 改用內建通用 Skill is not offered). */
const usesBuiltin = () => view.browse?.skill?.name === 'General (built-in)';

async function runIngestStage({ push = true } = {}) {
  const helper = helperState();
  if (helper && !helper.ready) {
    setStage('ingest', 'failed', '');
    view.error = { code: 'helper-failed', params: { helper: view.processor, failure: helper.reason === 'missing' ? 'missing' : 'unavailable', reason: helper.reason } };
    rerenderKb();
    return false;
  }
  const processor = view.processor;
  const v = view;
  const summary = await stageWork('ingest', t('run.generate'), (signal, kb) => runChain('generate', kb, signal, { processor, label: t('run.generate') }));
  if (!still(v)) return false;
  if (!summary) { await afterChange(); return false; }
  // Only the worker's own answer for "no raw file waits for cards" carries pending: 0.
  if (summary.pending === 0) {
    setStage('ingest', 'done', t('stage.nothingPending'));
    v.note = t('ingest.nothing');
    rerenderKb();
    return true;
  }
  const made = Number(summary.accepted ?? 0) + Number(summary.updated ?? 0);
  v.ingestResult = { ...summary, kind: 'generate' };
  // Raw files were waiting but the model or helper wrote no card at all: a failed stage 2, and 全部自動執行 stops.
  if (!summary.commit && !made && !Number(summary.rejectedTotal ?? summary.rejected?.length ?? 0)) {
    setStage('ingest', 'failed', t('stage.cards', { count: 0 }));
    // The place step marked stage 3 running; nothing reached it.
    setStage('merge', 'idle');
    // 1.0.6: every file came back empty — the AI found nothing the Skill asks for (the field case: a datasheet Skill
    // on research notes). Said plainly, with 改用內建通用 Skill 重新擷取 unless that Skill is the one in use.
    const files = Array.isArray(summary.files) ? summary.files : [];
    v.error = files.length && files.every(item => item.outcome === 'empty')
      ? { code: 'cards-empty', params: { builtin: usesBuiltin() } } : { code: 'cards-none' };
    await rememberLast(v.id, { ...summary, kind: 'generate', at: new Date().toISOString(), processor });
    await afterChange();
    return false;
  }
  setStage('ingest', 'done', t('stage.cards', { count: made }));
  setStage('merge', summary.commit ? 'done' : 'failed', checkedText(summary));
  // Every card was refused: nothing was committed, so the knowledge base is unchanged and 全部自動執行 stops here.
  if (!summary.commit) v.error = { code: 'cards-rejected' };
  await rememberLast(v.id, { ...summary, kind: 'generate', at: new Date().toISOString(), processor });
  v.showRejected = Boolean(summary.rejected?.length);
  // The raw files are marked processed (stage 1 shows it) and the cards changed (stage 2).
  v.cardList = null;
  v.rawList = null;
  if (!await afterChange()) return false;
  if (!summary.commit) return false;
  setStage('edition', 'done', editionText());
  if (push) await pushAfterRun();
  return still(v);
}

const checkedText = summary => t('stage.checked', {
  accepted: Number(summary.accepted ?? 0) + Number(summary.updated ?? 0),
  rejected: Number(summary.rejectedTotal ?? summary.rejected?.length ?? 0),
});

// ---- 3 建立關聯資料庫 ----

function mergePanel(kb) {
  return [
    h('section', { class: 'step', id: 'merge-run', 'aria-labelledby': 'merge-title' },
      h('h2', { id: 'merge-title' }, t('merge.title')),
      h('p', { class: 'muted' }, t('merge.hint')),
      h('div', { class: 'actions' }, runButton('merge', () => runMergeStage())),
      view.verify ? verifyBlock() : null),
    lastBlock(kb),
    h('section', { class: 'step', id: 'add-cards', 'aria-labelledby': 'cards-import-title' },
      h('h2', { id: 'cards-import-title' }, t('cards.title')),
      h('p', { class: 'muted' }, t('cards.hint')),
      h('div', { class: 'actions' }, pickButtons('cards'),
        h('button', { type: 'button', class: 'button-primary', id: 'run-import', disabled: !view.picks.cards.length || busy(),
          onclick: () => void runImport() }, t('cards.start')))),
  ];
}

/** ③ 執行此階段: check every card again against the Skill, then rebuild the database from the repository. */
async function runMergeStage() {
  const v = view;
  const result = await stageWork('merge', t('run.verify'), async (signal, kb) => {
    const { result: checked } = await app.core.job({ input: { op: 'verify' }, repo: { id: kb.id, stage: firstStage.verify } }, { signal });
    return checked;
  });
  if (!still(v)) return false;
  if (!result) { rerenderKb(); return false; }
  v.verify = { ...result, at: new Date().toISOString() };
  v.showRejected = Boolean(result.rejected?.length);
  setStage('merge', 'current', checkedText(result));
  // 全部自動執行 right after a ② run: placement has just written the database, so it is not built twice.
  const current = repo();
  if (!(v.auto && v.browse && current?.head && v.browse.builtFrom === current.head.id) && !await rebuild({ stage: 'merge' })) return false;
  if (!still(v)) return false;
  setStage('merge', 'done', checkedText(result));
  rerenderKb();
  return true;
}

function verifyBlock() {
  const result = view.verify;
  const rejected = Number(result.rejectedTotal ?? result.rejected?.length ?? 0);
  return h('div', { id: 'verify' },
    h('p', { id: 'verify-line' }, t('merge.verified', { time: when(result.at, locale()), checked: result.checked ?? 0, accepted: result.accepted ?? 0, rejected })),
    result.rejected?.length ? rejectedList('verify-rejected', result.rejected, rejected) : null);
}

function rejectedList(id, items, total, hidden = false) {
  const extra = total - items.length;
  return h('ul', { id, class: 'rejected', hidden },
    items.map(item => h('li', {}, h('span', { class: 'cross', 'aria-hidden': 'true' }, '✗'),
      h('span', { class: 'name' }, String(item.name ?? item.id ?? '')), h('span', { class: 'reason' }, rejection(item)))),
    extra > 0 ? h('li', { class: 'muted' }, t('last.more', { count: extra })) : null);
}

/** 匯入已做好的卡片與原始資料: a ③ run that skips 1 and 2 (they show 略過). */
async function runImport({ push = true } = {}) {
  const handles = view.picks.cards.map(item => item.handle);
  if (!handles.length) return false;
  setStage('raw', 'skipped');
  setStage('ingest', 'skipped');
  const v = view;
  const summary = await stageWork('merge', t('run.cards'), (signal, kb) => runChain('cards', kb, signal, { picks: handles, label: t('run.cards') }));
  if (!still(v)) return false;
  if (!summary) { await afterChange(); return false; }
  setStage('merge', summary.commit ? 'done' : 'failed', checkedText(summary));
  await rememberLast(v.id, { ...summary, kind: 'cards', at: new Date().toISOString() });
  v.picks.cards = [];
  v.showRejected = Boolean(summary.rejected?.length);
  v.cardList = null;
  v.rawList = null;
  if (!await afterChange()) return false;
  if (!summary.commit) return false;
  setStage('edition', 'done', editionText());
  if (push) await pushAfterRun();
  return still(v);
}

/** Why 撤銷上一次 cannot be used now, or '' when it can (design §3.3: only when HEAD is an import commit). */
export function undoBlocked(kb, isBusy) {
  if (isBusy) return t('undo.busy');
  const head = kb.head;
  if (head?.undoable === false && head?.kind === 'import') return t('undo.notLatest');
  switch (head?.kind) {
    case 'import': return '';
    case 'skill': return t('undo.afterSkill');
    case 'undo': return t('undo.afterUndo');
    case 'pull': return t('undo.afterPull');
    case 'clone': return t('undo.afterClone');
    case 'settings': return t('undo.afterSettings');
    default: return t('undo.nothing');
  }
}

export function lastLine(last) {
  const accepted = Number(last.accepted ?? 0);
  const rejected = Number(last.rejectedTotal ?? last.rejected?.length ?? 0);
  switch (last.kind) {
    case 'undo': return t('last.undo');
    case 'pull': return last.changed === false ? t('last.pullNone') : t('last.pull');
    case 'skill': return t('last.skill', { accepted, rejected, removed: Number(last.removedTotal ?? last.removed?.length ?? 0) });
    case 'store': return t('last.store', { stored: Number(last.stored?.length ?? 0), rejected });
    default:
      if (!accepted) return rejected ? t('last.noneAccepted', { rejected }) : t('last.nothing');
      return t('last.run', { accepted, rejected });
  }
}

/**
 * ④'s 「和前一版相比」 line (1.0.6: it put the 上一次 line after its own label, 「和前一版相比：上一次：4 張接受…」). One
 * sentence per kind of change, without repeating a label.
 */
export function editionChange(last) {
  const accepted = Number(last.accepted ?? 0) + Number(last.updated ?? 0);
  const rejected = Number(last.rejectedTotal ?? last.rejected?.length ?? 0);
  switch (last.kind) {
    case 'undo': return t('edition.changedUndo');
    case 'pull': return last.changed === false ? t('edition.changedNone') : t('edition.changedPull');
    case 'skill': return t('edition.changedSkill', { accepted, rejected, removed: Number(last.removedTotal ?? last.removed?.length ?? 0) });
    case 'store': return Number(last.stored?.length ?? 0) ? t('edition.changedStore', { stored: Number(last.stored.length) }) : t('edition.changedNone');
    default:
      if (accepted) return t('edition.changedRun', { accepted, rejected });
      return rejected ? t('edition.changedRejected', { rejected }) : t('edition.changedNone');
  }
}

function lastBlock(kb) {
  const last = app.lastRuns.get(kb.id);
  const blocked = undoBlocked(kb, busy());
  const undo = h('button', { type: 'button', id: 'undo', disabled: Boolean(blocked), 'aria-describedby': blocked ? 'undo-reason' : null,
    onclick: () => void undoLast() }, t('undo.button'));
  const rejected = last?.rejected ?? [];
  const removed = last?.removed ?? [];
  const extraRemoved = Number(last?.removedTotal ?? removed.length) - removed.length;
  return h('section', { id: 'last', class: 'last', 'aria-labelledby': 'last-title' },
    h('h2', { id: 'last-title' }, t('last.title')),
    h('div', { class: 'actions' },
      h('span', { id: 'last-line' }, last ? lastLine(last) : kb.head?.kind === 'import' ? t('last.importedAt', { time: when(kb.head.time, locale()) }) : t('last.never'),
        last?.updated ? ' ' + t('last.updated', { count: last.updated }) : '',
        last?.ocr ? ' ' + t('last.ocr', { count: last.ocr }) : ''),
      rejected.length ? h('button', { type: 'button', class: 'link', id: 'toggle-rejected', 'aria-expanded': String(view.showRejected),
        'aria-controls': 'rejected', onclick: () => { view.showRejected = !view.showRejected; rerenderKb(); $('toggle-rejected')?.focus(); } },
      view.showRejected ? t('last.hideReasons') : t('last.showReasons')) : null,
      undo,
      blocked ? h('small', { id: 'undo-reason', class: 'muted' }, blocked) : null),
    last?.skipped?.length ? h('p', { id: 'skipped', class: 'muted' },
      t('last.skipped', { count: Number(last.skippedTotal ?? last.skipped.length), names: last.skipped.join(', ') })) : null,
    rejected.length ? rejectedList('rejected', rejected, Number(last.rejectedTotal ?? rejected.length), !view.showRejected) : null,
    removed.length ? h('div', { id: 'removed', class: 'removed' },
      h('p', {}, t('last.removedTitle', { count: Number(last.removedTotal ?? removed.length) })),
      h('ul', { class: 'rejected' }, removed.map(item => h('li', {}, h('span', { class: 'cross', 'aria-hidden': 'true' }, '✗'),
        h('span', { class: 'name' }, String(item.title ? `${item.title} (${item.id})` : item.id ?? '')),
        h('span', { class: 'reason' }, rejection(item)))),
      extraRemoved > 0 ? h('li', { class: 'muted' }, t('last.more', { count: extraRemoved })) : null)) : null);
}

async function undoLast() {
  const kb = repo();
  if (!kb || undoBlocked(kb, busy())) return;
  const last = app.lastRuns.get(kb.id);
  const ok = await confirm({ id: 'undo-confirm', title: t('undo.confirmTitle'),
    text: last?.kind !== 'undo' && last?.accepted ? t('undo.confirmCount', { count: last.accepted }) : t('undo.confirm'),
    confirmLabel: t('undo.button') });
  if (!ok) { $('undo')?.focus(); return; }
  const v = view;
  if (!still(v)) return;
  const done = await stageWork('merge', t('run.undo'), async (signal, current) => {
    await app.core.call('repo.revert', { id: current.id, expectedHead: current.head?.id ?? null });
    await rememberLast(current.id, { kind: 'undo', at: new Date().toISOString() });
    return {};
  });
  v.rawList = null;
  v.cardList = null;
  if (!still(v)) return;
  if (done) setStage('merge', 'done', t('last.undo'));
  await afterChange({ reindex: Boolean(done) });
}

// ---- 4 產出知識庫 ----

function editionText() {
  const counts = view.browse?.counts;
  return counts ? t('stage.cards', { count: counts.cards ?? 0 }) : '';
}

function editionPanel(kb) {
  const counts = view.browse?.counts;
  const last = app.lastRuns.get(kb.id);
  const stale = view.browse && kb.head && view.browse.builtFrom !== kb.head.id;
  return [
    h('section', { class: 'step', id: 'edition', 'aria-labelledby': 'edition-title' },
      h('h2', { id: 'edition-title' }, t('edition.title')),
      h('p', { class: 'muted' }, t('edition.hint')),
      kb.head ? h('p', { id: 'edition-line' }, t('edition.line', { time: when(kb.head.time, locale()), cards: counts?.cards ?? 0, raw: counts?.raw ?? 0 })) : h('p', { id: 'edition-line' }, t('edition.none')),
      last ? h('p', { id: 'edition-changed', class: 'muted' }, editionChange(last)) : null,
      stale ? h('p', { class: 'warning' }, t('status.needsIndex')) : null,
      h('div', { class: 'actions' }, runButton('edition', () => runEditionStage()))),
    editionViews(),
    view.editionView === 'db' ? databaseBlock() : browseBlock(),
  ];
}

/** 1.0.5: ④ shows either the cards (as agents find them) or 資料庫內容 (the index's tables, read-only). */
function editionViews() {
  const choose = name => () => {
    if (view.editionView === name) return;
    view.editionView = name;
    rerenderKb();
    $(`edition-view-${name}`)?.focus();
  };
  const button = (name, label) => h('button', { type: 'button', id: `edition-view-${name}`, 'aria-pressed': String(view.editionView === name),
    onclick: choose(name) }, label);
  return h('div', { class: 'segmented edition-views', role: 'group', 'aria-label': t('edition.views') },
    button('cards', t('edition.viewCards')), button('db', t('edition.viewDb')));
}

function databaseBlock() {
  const v = view;
  if (v.browseError && !v.browse) return h('section', { class: 'step', id: 'db-view' }, h('p', { class: 'error', role: 'alert' }, describe(v.browseError).text));
  if (!v.browse) return h('section', { class: 'step', id: 'db-view' }, h('p', { class: 'muted', role: 'status' }, t('page.loading')));
  // One state per index: after a stage rebuilt it, the tables and pages are read again.
  if (!v.db || v.db.builtFrom !== v.browse.builtFrom) v.db = databaseState(v.browse.builtFrom);
  // Review S7: a load of an older index (its state replaced after a rebuild) never draws over the new one.
  const db = v.db;
  return databaseView({ kb: v.id, state: db, still: () => still(v) && v.db === db && v.tab === 'edition' && v.editionView === 'db' });
}

/** ④ 執行此階段: make the edition agents read match the latest commit (the index is rebuilt only when it is older). */
async function runEditionStage() {
  const v = view;
  // A message left by an earlier stage would otherwise stay and hide why this one failed.
  v.error = null;
  setStage('edition', 'current');
  // 全部自動執行 has just read the index of this commit (1.0.6: one job less, OEP starts at most 20 a minute).
  const head = repo()?.head?.id;
  if (!(v.auto && v.browse && !v.browseError && head && v.browse.builtFrom === head)) await loadBrowse({ reset: true });
  if (!still(v)) return false;
  if (v.browseError || !v.browse) {
    setStage('edition', 'failed', '');
    v.error ??= v.browseError ?? { code: 'index-unavailable' };
    rerenderKb();
    return false;
  }
  setStage('edition', 'done', editionText());
  return true;
}

let typing;
function browseBlock() {
  const vocabulary = Array.isArray(view.browse?.vocabulary) ? view.browse.vocabulary : [];
  const filters = vocabulary.map(tag => {
    const select = h('select', { dataset: { tag: tag.name } },
      h('option', { value: '' }, t('cards.all')),
      (tag.values ?? []).map(entry => h('option', { value: entry.value, selected: view.filters.tags[tag.name] === entry.value },
        t('cards.value', { value: entry.value, count: entry.count ?? 0 }))));
    select.addEventListener('change', () => { view.filters.tags[tag.name] = select.value; void loadBrowse({ reset: true }); });
    return h('label', { class: 'inline' }, tag.name, select);
  });
  const related = view.filters.related;
  let relation = null;
  if (related) {
    const types = Array.isArray(view.browse?.relations) ? view.browse.relations : [];
    const select = h('select', { id: 'relation-type' }, h('option', { value: '' }, t('cards.all')),
      types.map(name => h('option', { value: name, selected: view.filters.relation === name }, name)));
    select.addEventListener('change', () => { view.filters.relation = select.value; void loadBrowse({ reset: true }); });
    relation = h('span', { class: 'inline', id: 'related-filter' }, t('edition.relatedTo', { title: related.title }),
      h('label', { class: 'inline' }, t('card.relations'), select),
      h('button', { type: 'button', class: 'link', id: 'related-clear', onclick: () => {
        view.filters.related = null; view.filters.relation = ''; void loadBrowse({ reset: true });
      } }, t('pick.clear')));
  }
  const search = h('input', { type: 'search', id: 'card-search', value: view.filters.title, autocomplete: 'off' });
  search.addEventListener('input', () => {
    clearTimeout(typing);
    typing = setTimeout(() => { view.filters.title = search.value.trim(); void loadBrowse({ reset: true }); }, 300);
  });
  const counts = view.browse?.counts;
  let body;
  if (view.browseError) body = h('p', { class: 'error', role: 'alert', id: 'cards-error' }, describe(view.browseError).text);
  else if (!view.browse) body = h('p', { class: 'muted', role: 'status' }, app.busy.get(view.id) === 'index' ? t('status.indexing') : t('page.loading'));
  else if (!view.cards.length) body = h('p', { class: 'empty', id: 'cards-empty' }, counts?.cards ? t('cards.noMatch') : t('cards.none'));
  else body = h('ul', { class: 'cards', id: 'card-list' }, view.cards.map(card => h('li', { class: 'browse-row' },
    cardRow(card),
    h('button', { type: 'button', class: 'link', dataset: { related: card.id }, onclick: () => {
      view.filters.related = { card: card.id, title: card.title };
      void loadBrowse({ reset: true });
    } }, t('edition.related')))));
  return h('section', { id: 'cards', 'aria-labelledby': 'cards-title' },
    h('h2', { id: 'cards-title' }, counts ? t('cards.count', { cards: counts.cards ?? 0, raw: counts.raw ?? 0 }) : t('cards.heading')),
    h('p', { class: 'muted' }, t('edition.browseHint')),
    h('div', { class: 'actions filters' }, filters, h('label', { class: 'inline' }, t('cards.search'), search), relation),
    body,
    view.next ? h('button', { type: 'button', id: 'cards-more', onclick: () => void loadBrowse() }, t('cards.more')) : null);
}

// ---- 5 測試 (question set and benchmark, bench.js) ----

function testTab(kb) {
  return testPanel({
    view, kb, busy, runButton, helperWarning, history: () => benchHistory(kb.id),
    runBlocked: () => {
      if (view.questionsError) return t('test.needReload');
      if (!view.questions) return t('page.loading');
      if (!view.questions.questions?.length) return t('test.noQuestions');
      const helper = helperState();
      return helper && !helper.ready ? t('raw.needHelper') : '';
    },
    run: () => runTestStage(),
    settings: () => { view.tab = 'settings'; rerenderKb(); $('settings-processor')?.focus(); },
    rerender: rerenderKb,
    openCard: id => void openCard(view.id, id),
    searchCards,
    edit: item => {
      view.questionEdit = item ? { ...item, evidence: [...item.evidence ?? []], answer: item.answer ?? '', search: '', matches: null }
        : { id: null, query: '', answer: '', class: 'answerable', evidence: [], search: '', matches: null };
      view.questionsNote = null;
      rerenderKb();
      $('question-query')?.focus();
    },
    remove: item => void saveQuestions([{ delete: item.id }], t('test.deleted'), { closes: item.id }),
    saveEdit: edit => {
      const question = { id: edit.id ?? newId(), query: edit.query.trim(), answer: edit.answer?.trim() || null, class: edit.class,
        evidence: [...edit.evidence ?? []] };
      return saveQuestions([{ put: question }], t('test.saved'), { closes: edit.id ?? true });
    },
    importQuestions: () => void importQuestions(),
    exportQuestions: kind => void exportQuestions(kind),
    reload: () => void loadQuestions(),
  });
}

/**
 * Reads the whole question set, page by page (1.0.4: one answer with every question was cut above the worker's frame
 * limit, and the page then took the set for empty). Anything short of the full set leaves v.questions null with
 * v.questionsError set: the tab then shows the error and 重新載入題庫, and every button that changes the set stays
 * disabled, so a partial list can never be saved. Resolves true when the full set is loaded.
 */
async function loadQuestions(first = null) {
  const kb = repo();
  const v = view;
  if (!kb) return false;
  // 1.0.6: say what is going on (and how long OEP makes the page wait) instead of a bare 載入中….
  v.questionsWork ??= 'loading';
  if (still(v) && v.tab === 'test') $('questions-progress')?.replaceWith(questionsProgress(v));
  try {
    const questions = [];
    let cursor = null;
    let skipped = 0;
    let total = 0;
    let given = first;
    do {
      // The first page may have come with the browse job (1.0.6): no job of its own.
      const result = given ?? (await app.core.job({ input: { op: 'questions', cursor }, repo: { id: kb.id, stage: firstStage.questions } })).result;
      given = null;
      if (!Array.isArray(result?.questions) || !Number.isFinite(Number(result?.total))) {
        throw new CoreError('run-invalid', 'The question set did not arrive in full.');
      }
      questions.push(...result.questions);
      skipped = Number(result.skipped ?? 0);
      total = Number(result.total);
      cursor = typeof result.next === 'string' && result.next ? result.next : null;
    } while (cursor && still(v));
    if (cursor) return false; // The person left; nothing of this visit is drawn.
    if (questions.length !== total) throw new CoreError('run-invalid', 'The question set did not arrive in full.');
    v.questions = { questions, skipped };
    v.questionsError = null;
    if (v.stages.test.state === 'idle') v.stages.test.text = t('test.count', { count: questions.length });
  } catch (error) {
    v.questions = null;
    v.questionsError = error;
  }
  if (v.questionsWork === 'loading') v.questionsWork = null;
  if (still(v)) rerenderKb();
  return !v.questionsError;
}

/** The question set's first page that came with a browse answer (1.0.6): the whole set when it fits, else a load. */
async function adoptQuestions(v, set) {
  if (!set || !Array.isArray(set.questions)) return;
  if (!set.next && set.questions.length === Number(set.total)) {
    v.questions = { questions: set.questions, skipped: Number(set.skipped ?? 0) };
    v.questionsError = null;
    return;
  }
  // A large set: read the rest now when 測試 is open, otherwise when it opens.
  v.questions = null;
  if (v.tab === 'test') await loadQuestions(set);
}

/**
 * Saves edits of the question set: [{ put: question } | { delete: id }], applied by the worker to the stored set by id
 * (a settings commit of questions.json), then pushes like any other change. The page never sends the whole set.
 * `closes`: the id of the question whose editor closes on success (true: the new question's editor).
 */
async function saveQuestions(changes, note, { closes = null } = {}) {
  const v = view;
  if (!v.questions) return false;
  const before = { ...v.stages.test };
  // 1.0.6: 儲存題目 says at once that it is saving (the field test saw nothing until 儲存題庫… ended).
  v.questionsWork = 'saving';
  v.questionsNote = null;
  const result = await stageWork('test', t('run.questions'), async (signal, kb) => {
    const { result: saved } = await app.core.job({ input: { op: 'questions-save', changes, expectedHead: kb.head?.id ?? null },
      repo: { id: kb.id, stage: firstStage.questionsSave } }, { signal });
    return saved;
  });
  v.questionsWork = null;
  if (!still(v)) return false;
  // Saving the questions is not a test run: the stage keeps what it showed.
  v.stages.test = before;
  if (!result) { rerenderKb(); return false; }
  let list = v.questions?.questions ?? [];
  for (const change of changes) if (change.delete) list = list.filter(item => item.id !== change.delete);
  for (const saved of Array.isArray(result.saved) ? result.saved : []) {
    list = list.some(item => item.id === saved.id) ? list.map(item => item.id === saved.id ? saved : item) : [...list, saved];
  }
  const synced = Number(result.total) === list.length;
  v.questions = synced ? { questions: list, skipped: v.questions?.skipped ?? 0 } : null;
  if (before.state === 'idle') v.stages.test.text = t('test.count', { count: Number(result.total ?? list.length) });
  v.questionsNote = note;
  const editing = v.questionEdit;
  if (editing && (closes === true ? !editing.id : editing.id === closes)) v.questionEdit = null;
  // A set changed elsewhere meanwhile is read again (afterChange loads the open tab's list when it is missing).
  if (!await afterChange()) return false;
  if (result.changed) await pushAfterRun();
  if (still(v)) $('questions-note')?.focus();
  return true;
}

/**
 * 匯入…: legacy JSON, CSV or a text file with one question per line; nothing in the file is refused as a whole. The
 * worker adds the new questions to the stored set (a question already there, same text, is left out) and commits.
 */
async function importQuestions() {
  const v = view;
  if (!v.questions) return;
  let picked;
  try { picked = await pick('file'); }
  catch (error) { v.questionsNote = describe(error).text; if (still(v)) rerenderKb(); return; }
  if (!picked || !still(v)) return;
  // Reading a file is not a test run: the stage keeps what it showed.
  const before = { ...v.stages.test };
  v.questionsWork = 'importing';
  const read = await stageWork('test', t('run.importQuestions'), async (signal, kb) => {
    const { result } = await app.core.job({ input: { op: 'questions-import', expectedHead: kb.head?.id ?? null }, picks: [picked.handle],
      repo: { id: kb.id, stage: firstStage.questionsSave } }, { signal });
    return result;
  });
  v.questionsWork = null;
  if (!still(v)) return;
  v.stages.test = before;
  if (!read) { rerenderKb(); return; }
  const added = Number(read.added ?? 0);
  const skipped = Number(read.skipped ?? 0);
  v.questionsNote = [Number(read.found ?? 0) ? t('test.imported', { count: added }) : t('test.importNone'),
    skipped ? t('test.importSkipped', { count: skipped }) : ''].filter(Boolean).join(' ');
  if (!read.changed) { rerenderKb(); return; }
  // The set comes again with the browse that follows (1.0.6); the list shown meanwhile is the one before the import.
  if (!await afterChange()) return;
  await pushAfterRun();
  if (still(v)) $('questions-note')?.focus();
}

async function exportQuestions(kind) {
  const v = view;
  const questions = v.questions?.questions ?? [];
  const text = kind === 'csv' ? exportCsv(questions) : exportJson(questions);
  try {
    const bytes = new TextEncoder().encode(text);
    await app.core.call('ui.download', { name: `${v.id}-questions.${kind === 'csv' ? 'csv' : 'json'}`, bytes: bytes.buffer,
      type: kind === 'csv' ? 'text/csv' : 'application/json' });
    v.questionsNote = t('test.exported');
  } catch (error) { v.questionsNote = describe(error).text; }
  if (still(v)) rerenderKb();
}

/** The editor's card search: cards whose title has the words (the browse job, as stage 4's search). */
async function searchCards(title) {
  const kb = repo();
  if (!kb) return [];
  try {
    const { result } = await app.core.job({ input: { op: 'browse', tags: {}, title, related: null, cursor: null, head: kb.head?.id ?? null },
      repo: { id: kb.id, stage: firstStage.browse } });
    return Array.isArray(result?.cards) ? result.cards : [];
  } catch { return []; }
}

/**
 * 5 測試 → 執行此階段 (and 全部自動執行 when the knowledge base has questions): every question in turn, each its own small
 * worker run (runs.js) with the processor of 設定, so one failed question shows its reason and the others go on, and
 * cancel keeps the finished ones. Resolves false only when the run was cancelled or the person left.
 */
async function runTestStage({ auto = false } = {}) {
  const v = view;
  if (!v.questions) await loadQuestions();
  if (!still(v)) return false;
  if (!v.questions) {
    // The set could not be read: say why instead of taking it for empty (1.0.4). Information only, like the helper
    // check below: 全部自動執行 goes on to 推送.
    setStage('test', 'failed', '');
    v.error = testError(v.questionsError);
    rerenderKb();
    return auto;
  }
  const questions = v.questions.questions;
  if (!questions.length) {
    setStage('test', auto ? 'skipped' : 'idle', t('test.count', { count: 0 }));
    if (!auto) rerenderKb();
    return true;
  }
  const helper = helperState();
  if (helper && !helper.ready) {
    setStage('test', 'failed', '');
    v.error = testError({ code: 'helper-failed', params: { helper: v.processor, failure: helper.reason === 'missing' ? 'missing' : 'unavailable', reason: helper.reason } });
    rerenderKb();
    // Information only: 全部自動執行 goes on to 推送.
    return auto;
  }
  // The questions are answered from the edition agents read: make sure the index reflects HEAD first.
  const current = repo();
  if (current?.head && v.browse?.builtFrom !== current.head.id) {
    await loadBrowse({ reset: true });
    if (!still(v)) return false;
  }
  const processor = v.processor;
  const total = questions.length;
  const showResults = () => { if (still(v) && v.tab === 'test') rerenderKb(); };
  let testRun = null;
  // Everything up to the remembered score happens inside stageWork, so the knowledge base stays busy until the run is
  // finished and recorded: a second run cannot start while this one still writes its results (1.0.4).
  const done = await stageWork('test', t('run.test'), async (signal, kb) => {
    testRun = { at: new Date().toISOString(), processor, running: true, cancelled: false,
      results: questions.map(question => ({ question, state: 'queued' })) };
    v.testRun = testRun;
    testRuns.set(v.id, testRun);
    for (const [index, entry] of testRun.results.entries()) {
      if (signal.aborted) break;
      entry.state = 'running';
      const label = t('test.progress', { index: index + 1, total });
      if (still(v)) { setProgress(label); showResults(); }
      try {
        entry.result = await run(app.core, { kb: kb.id, input: { op: 'ask', question: entry.question }, processor, stage: firstStage.ask },
          { signal, onStep: step => { if (still(v) && step.phase !== 'next') setProgress(label, step); } });
        entry.state = 'done';
      } catch (error) {
        if (signal.aborted) { entry.state = 'cancelled'; break; }
        entry.state = 'failed';
        entry.error = testError(error);
      }
      if (still(v)) setStage('test', 'current', t('test.score', { matched: scoreOf(testRun.results).matched, total }));
      showResults();
    }
    testRun.running = false;
    for (const entry of testRun.results) if (entry.state === 'queued' || entry.state === 'running') entry.state = 'cancelled';
    testRun.cancelled = testRun.results.some(entry => entry.state === 'cancelled');
    const score = scoreOf(testRun.results);
    if (!testRun.cancelled) {
      await rememberBench(v.id, { at: testRun.at, total: score.total, matched: score.matched, failed: score.failed, processor });
    }
    // The stage row is shared with a later visit of this knowledge base (carried in openKb), so it is set either way,
    // but only while this run is still the one the knowledge base shows. A run that ended is done, whatever the
    // score: the score is information only.
    if (testRuns.get(v.id) === testRun) {
      v.stages.test = { state: testRun.cancelled ? 'failed' : 'done', text: t('test.score', { matched: score.matched, total }) };
    }
    return { cancelled: testRun.cancelled };
  });
  if (!done) {
    // stageWork marked the stage and kept the error; it is worded as a 5 測試 error (the knowledge base never changes).
    if (testRun) {
      testRun.running = false;
      if (v.error) v.error = testError(v.error);
    }
    if (still(v)) rerenderKb();
    return false;
  }
  if (!still(v)) {
    if (view?.id === v.id && app.screen === 'kb') rerenderKb();
    return false;
  }
  if (testRuns.get(v.id) === testRun) v.error = done.cancelled ? testError({ code: 'cancelled' }) : null;
  rerenderKb();
  return !done.cancelled;
}

// ---- 推送 ----

function pushPanel(kb) {
  // 1.0.6: a knowledge base only on this computer gets the tab too, with 放到知識服務 (repo.remote create). An old
  // knowledge service answers with the plain 「公司知識服務的版本較舊…」 message (errors.js).
  if (!kb.remote) {
    return h('section', { class: 'step', id: 'push', 'aria-labelledby': 'push-title' },
      h('h2', { id: 'push-title' }, t('push.title')),
      h('p', { id: 'push-local' }, t('push.onlyHere')),
      h('div', { class: 'actions' },
        h('button', { type: 'button', class: 'button-primary', id: 'push-publish', disabled: busy(), onclick: () => void publish() }, t('menu.publish'))));
  }
  const last = kbSettings(kb.id).lastPush;
  return h('section', { class: 'step', id: 'push', 'aria-labelledby': 'push-title' },
    h('h2', { id: 'push-title' }, t('push.title')),
    h('p', { class: 'muted', id: 'push-mode' }, kbSettings(kb.id).autoPush === false ? t('push.manual') : t('push.auto')),
    h('p', { id: 'push-last' }, last?.at ? (last.ok ? t('push.lastOk', { time: when(last.at, locale()) }) : t('push.lastFailed', { time: when(last.at, locale()) })) : t('push.never')),
    h('div', { class: 'actions' }, runButton('push', () => pushNow()),
      h('button', { type: 'button', id: 'pull', disabled: busy(), onclick: () => void pull() }, t('menu.pull'))));
}

/** After a stage that committed: push when the KB is linked and 跑完自動推送 is on (item H). */
async function pushAfterRun() {
  const kb = repo();
  if (!kb?.remote || kbSettings(kb.id).autoPush === false || view.auto) return true;
  return pushNow({ automatic: true });
}

/**
 * Pushes the knowledge base to the knowledge service: 推送 → 執行此階段, after a stage (跑完自動推送), the last stage of
 * 全部自動執行, or 重試推送. A failure is shown with 重試推送 and never touches the local result.
 */
async function pushNow({ automatic = false } = {}) {
  const kb = repo();
  const v = view;
  if (!kb?.remote || v.progress) return false;
  v.pushError = null;
  const done = await stageWork('push', t('run.push'), async (signal, current) => {
    await app.core.call('repo.remote', { id: current.id, action: 'push', expectedHead: current.head?.id ?? null });
    return {};
  });
  const at = new Date().toISOString();
  if (done) {
    v.stages.push = { state: 'done', text: when(at, locale()) };
    v.note = automatic ? t('push.done') : t('service.pushed', { time: when(at, locale()) });
  } else {
    // The run's result stays in this computer: say so next to 重試推送 instead of the generic error line.
    v.pushError = v.error;
    v.error = null;
  }
  await rememberSettings(kb.id, { lastPush: { at, ok: Boolean(done) } });
  if (still(v)) rerenderKb();
  return Boolean(done);
}

/**
 * 結果已存在這台電腦，但沒有推送…: 重試推送, and the step that fixes the cause first when there is one — 連線 when
 * signed out of the knowledge service (then it pushes), 取得更新 when the service has changes this computer lacks.
 */
function pushErrorBlock() {
  if (!view.pushError) return h('p', { id: 'push-error', hidden: true });
  const { text, action } = describe(view.pushError);
  return h('p', { class: 'error', role: 'alert', id: 'push-error' }, t('push.failed', { reason: text }), ' ',
    action === 'connect' ? [h('button', { type: 'button', id: 'push-connect', disabled: busy(), onclick: () => void connectService({ push: true }) }, t('service.connect')), ' '] : null,
    action === 'pull' ? [h('button', { type: 'button', id: 'push-pull', disabled: busy(), onclick: () => void pull() }, t('menu.pull')), ' '] : null,
    h('button', { type: 'button', id: 'push-retry', disabled: busy(), onclick: () => void pushNow() }, t('push.retry')));
}

async function pull() {
  const v = view;
  let changed = false;
  const done = await stageWork('push', t('run.pull'), async (signal, kb) => {
    const result = await app.core.call('repo.remote', { id: kb.id, action: 'pull', expectedHead: kb.head?.id ?? null });
    // { head, updated, ahead? } (design §6.2, core B): updated is false when the service had nothing new.
    changed = result?.updated !== false && result?.head !== kb.head?.id;
    await rememberLast(kb.id, { kind: 'pull', changed, at: new Date().toISOString() });
    return {};
  });
  v.rawList = null;
  v.cardList = null;
  if (!still(v)) return;
  if (done) {
    setStage('push', 'idle');
    v.note = changed ? t('last.pull') : t('last.pullNone');
    // The service's changes are here now; the push that was refused for them can be tried again.
    if (describe(v.pushError).action === 'pull') v.pushError = null;
  }
  await afterChange({ reindex: changed });
}

// ---- 全部自動執行 ----

/** 1 → 2 → 3 → 4 → 推送 (when linked and 跑完自動推送 is on), unattended. Stops at the first stage that fails. */
async function runAll() {
  const kb = repo();
  if (!kb || busy()) return;
  const v = view;
  v.auto = true;
  v.error = null;
  v.note = null;
  v.pushError = null;
  for (const key of stageKeys) v.stages[key] = { state: 'idle', text: '' };
  rerenderKb();
  try {
    if (v.picks.raw.length) { if (!await runRawStage({ push: false })) return; }
    else setStage('raw', 'skipped');
    if (!still(v) || !await runIngestStage({ push: false })) return;
    if (!still(v) || !await runMergeStage()) return;
    if (!still(v) || !await runEditionStage()) return;
    // 5 測試 only when the knowledge base has questions; a low score never stops the push (it is information only).
    if (!still(v) || !await runTestStage({ auto: true })) return;
    // A 測試 that could not run (helper not ready, question set not readable) does not stop 推送, but its reason stays
    // on screen after it (推送 clears the error line when it starts).
    const testFailure = v.stages.test.state === 'failed' ? v.error : null;
    const current = repo();
    if (still(v) && current?.remote) {
      if (kbSettings(current.id).autoPush === false) setStage('push', 'skipped');
      else await pushNow({ automatic: true });
    } else if (still(v)) setStage('push', 'skipped', t('stage.localOnly'));
    if (still(v) && testFailure && !v.error) v.error = testFailure;
    if (still(v) && !v.error && !v.pushError) v.note = t('stage.allDone');
  } finally {
    v.auto = false;
    settleStages(v, { finished: true });
    if (still(v)) rerenderKb();
  }
}

// ---- loading ----

/**
 * After a commit, undo, pull or failed stage: new HEAD, fresh counts, the open tab's list again. Resolves false when
 * the person left this knowledge base meanwhile (nothing more is drawn then).
 */
async function afterChange({ reindex = false } = {}) {
  const v = view;
  if (!still(v)) return false;
  try { await app.refreshRepos(); } catch (error) { v.error ??= error; }
  if (!still(v)) return false;
  if (!repo()) { await app.showList(); return false; }
  if (reindex) await rebuild({ quiet: true });
  if (!still(v)) return false;
  rerenderKb();
  await loadBrowse({ reset: true });
  if (!still(v)) return false;
  await loadTab();
  settleStages(v, { finished: true });
  if (still(v)) rerenderKb();
  return still(v);
}

/** Loads what the open tab lists, when it is not loaded yet. */
async function loadTab() {
  const v = view;
  if (!still(v)) return;
  if (v.tab === 'raw' && !v.rawList) await loadRaw();
  if (v.tab === 'ingest' && !v.cardList) await loadCardList();
  if (v.tab === 'test' && !v.questions) await loadQuestions();
}

async function loadRaw(more = false) {
  const kb = repo();
  const v = view;
  if (!kb) return;
  try {
    const { result } = await app.core.job({ input: { op: 'raw-list', cursor: more ? v.rawList?.next : null },
      repo: { id: kb.id, stage: firstStage.rawList } });
    v.rawList = more && v.rawList ? { ...result, raw: [...v.rawList.raw, ...result.raw ?? []] } : result;
    v.rawError = null;
    if (v.stages.raw.state === 'idle') v.stages.raw.text = t('stage.rawCount', { count: result.total ?? 0 });
  } catch (error) { v.rawError = error; }
  if (still(v)) rerenderKb();
}

async function loadCardList(more = false) {
  const kb = repo();
  const v = view;
  if (!kb) return;
  try {
    const { result } = await app.core.job({ input: { op: 'card-list', cursor: more ? v.cardList?.next : null },
      repo: { id: kb.id, stage: firstStage.cardList } });
    v.cardList = more && v.cardList ? { ...result, cards: [...v.cardList.cards, ...result.cards ?? []] } : result;
    v.cardError = null;
    if (v.stages.ingest.state === 'idle') v.stages.ingest.text = t('stage.cards', { count: result.total ?? 0 });
  } catch (error) { v.cardError = error; }
  if (still(v)) rerenderKb();
}

/** Rebuilds the index (④, ③, or by itself when it is missing or older than HEAD, design §4). */
async function rebuild({ quiet = false, stage = null } = {}) {
  const kb = repo();
  if (!kb || app.busy.get(kb.id) === 'index') return false;
  const id = kb.id;
  const v = view;
  app.busy.set(id, 'index');
  if (!quiet) { v.error = null; }
  const previous = v.progress;
  setProgress(t('run.index'));
  let ok = true;
  try {
    // The browse that follows records the new counts for the list screen.
    await run(app.core, { kb: id, input: { op: 'index', expectedHead: kb.head?.id ?? null }, processor: 'gateway', stage: firstStage.index });
  } catch (error) {
    ok = false;
    v.error = error;
    if (stage) v.stages[stage] = { state: 'failed', text: '' };
  } finally {
    app.busy.delete(id);
    v.progress = previous;
  }
  if (still(v)) {
    rerenderKb();
    // A failed rebuild leaves the error on screen; browsing the old index would only add a second message.
    if (!quiet && ok) await loadBrowse({ reset: true, rebuilt: true });
  }
  return ok;
}

async function loadBrowse({ reset = false, rebuilt = false } = {}) {
  const kb = repo();
  const v = view;
  if (!kb) return;
  const generation = ++v.generation;
  if (reset) { v.cards = []; v.next = null; }
  const tags = Object.fromEntries(Object.entries(v.filters.tags).filter(([, value]) => value).map(([name, value]) => [name, [value]]));
  const related = v.filters.related ? { card: v.filters.related.card, type: v.filters.relation || '' } : null;
  try {
    const { result } = await app.core.job({
      input: { op: 'browse', tags, title: v.filters.title, related, cursor: reset ? null : v.next, head: kb.head?.id ?? null, questions: reset },
      repo: { id: kb.id, stage: firstStage.browse },
    });
    if (generation !== v.generation || !still(v)) return;
    if (!rebuilt && kb.head && result.builtFrom !== kb.head.id) {
      // The index reflects an older commit (a crash between commit and index write, a clone or a pull): rebuild it.
      if (await rebuild({ quiet: true })) await loadBrowse({ reset: true, rebuilt: true });
      else if (still(v)) rerenderKb();
      return;
    }
    v.browse = result;
    v.browseError = null;
    if (reset) await adoptQuestions(v, result.questionSet);
    if (!still(v)) return;
    v.cards = reset ? result.cards ?? [] : [...v.cards, ...result.cards ?? []];
    v.next = result.next ?? null;
    if (v.stages.edition.state === 'idle') v.stages.edition.text = editionText();
    app.summaries.set(kb.id, { head: kb.head?.id ?? null, cards: Number(result.counts?.cards ?? view.cards.length),
      raw: Number(result.counts?.raw ?? 0), builtFrom: result.builtFrom ?? null });
    void rememberSummaries();
  } catch (error) {
    if (generation !== v.generation || !still(v)) return;
    if (error.code === 'index-unavailable' && !rebuilt && kb.head) {
      if (await rebuild({ quiet: true })) await loadBrowse({ reset: true, rebuilt: true });
      else if (still(v)) rerenderKb();
      return;
    }
    v.browseError = error;
  }
  if (still(v)) rerenderKb();
}

/** The Skill's name as the person reads it (the built-in Skill by its translated name). */
export function skillName(name) {
  return name === 'General (built-in)' ? t('skill.builtinName') : String(name ?? '');
}

function skillLine(kb) {
  const name = view.browse?.skill?.name;
  // A Skill without tags is fine (owner, 2026-12-18); the line only says so.
  const noTags = view.browse && Array.isArray(view.browse.vocabulary) && !view.browse.vocabulary.length;
  return h('p', { class: 'muted', id: 'kb-skill' }, name ? t('kb.skill', { name: skillName(name) }) : null,
    name && noTags ? h('span', { id: 'kb-no-tags' }, ' · ' + t('kb.noTags')) : null,
    kb.remote ? h('span', { class: 'badge' }, t('list.onService')) : null);
}

// ---- errors with an action ----

function errorBlock(error) {
  const { text, action } = describe(error);
  const button = (id, label, handler) => h('button', { type: 'button', id, onclick: handler }, label);
  return [text, action ? ' ' : null,
    action === 'discard' ? button('discard', t('error.discard'), () => void discard()) : null,
    action === 'reload' ? button('reload', t('action.reload'), () => { view.error = null; void afterChange(); }) : null,
    action === 'pull' ? button('error-pull', t('menu.pull'), () => void pull()) : null,
    action === 'connect' ? button('error-connect', t('service.connect'), () => void connectService()) : null,
    action === 'helper' ? button('error-recheck', t('helper.recheck'), () => { view.error = null; void loadHelpers(true); }) : null,
    action === 'git' ? button('error-git', t('git.help'), () => openHelp('git')) : null,
    action === 'builtin' ? button('error-builtin', t('ingest.useBuiltin'), () => { view.error = null; view.tab = 'ingest'; void runSkill(null, t('run.builtin')); }) : null];
}

function fail(error) {
  view.error = error;
  rerenderKb();
  $('kb-error')?.focus();
}

async function discard() {
  const ok = await confirm({ id: 'discard-confirm', title: t('error.discard'), text: t('error.discardConfirm'),
    confirmLabel: t('error.discard'), danger: true });
  const v = view;
  if (!ok || !still(v)) return;
  try {
    await app.core.call('repo.discard', { id: v.id });
    v.error = null;
    v.note = t('error.discarded');
  } catch (error) { v.error = error; }
  await afterChange();
}

/** 連線: sign in to the knowledge service; from a failed push (`push`), push again once connected. */
async function connectService({ push = false } = {}) {
  const v = view;
  // Sign-in needs the service address, so it opens the same box the create dialog uses (design §3.5).
  const body = h('div', { id: 'connect-body' });
  const box = dialog('connect-dialog', t('service.connect'), [body],
    [h('button', { type: 'button', value: 'cancel', id: 'connect-cancel' }, t('action.close'))]);
  box.open();
  const connected = async () => {
    box.close();
    if (!still(v)) return;
    v.error = null;
    v.note = t('service.connected');
    if (push) v.pushError = null;
    rerenderKb();
    if (push) await pushNow();
  };
  // Already connected (signed in elsewhere meanwhile): nothing to type, go on at once.
  if (await serviceBox(body, connected)) await connected();
}

// ---- 設定 (every configuration control of the knowledge base) ----

function settingsPanel(kb) {
  const settings = kbSettings(kb.id);
  const section = (id, title, ...children) => h('section', { class: 'step', id, 'aria-labelledby': id + '-title' }, h('h2', { id: id + '-title' }, title), ...children);

  const processor = h('select', { id: 'settings-processor', disabled: busy(), 'aria-describedby': 'settings-processor-hint' },
    processors.map(id => {
      const listed = view.helpers?.find(item => item.id === id);
      const label = id !== 'gateway' && view.helpers && !listed?.ready ? t('processor.notReady', { name: processorName(id) }) : processorName(id);
      return h('option', { value: id, selected: id === view.processor }, label);
    }));
  processor.addEventListener('change', () => {
    view.processor = processor.value;
    void rememberSettings(kb.id, { processor: processor.value });
    rerenderKb();
    $('settings-processor')?.focus();
  });

  const title = h('input', { id: 'settings-title', value: kb.title, maxlength: 200, autocomplete: 'off', required: true });
  const about = h('input', { id: 'settings-about', value: kb.about ?? '', maxlength: 300, autocomplete: 'off' });
  const state = h('p', { id: 'settings-state', role: 'status', class: view.settingsState?.error ? 'error-text' : 'muted' }, view.settingsState?.text ?? '');
  const names = h('form', { class: 'field', id: 'settings-names' },
    h('label', {}, t('create.name'), title), h('label', {}, t('create.about'), about, h('small', {}, t('create.aboutHint'))),
    h('div', { class: 'actions' }, h('button', { type: 'submit', id: 'settings-save', disabled: busy() }, t('settings.save'))), state);
  names.addEventListener('submit', event => { event.preventDefault(); void saveNames(title.value, about.value); });

  const push = h('input', { type: 'checkbox', id: 'settings-autopush', checked: Boolean(kb.remote) && settings.autoPush !== false,
    disabled: !kb.remote, 'aria-describedby': 'settings-autopush-hint' });
  push.addEventListener('change', () => void rememberSettings(kb.id, { autoPush: push.checked }));

  const skillState = h('p', { id: 'settings-skill-state', role: 'status', class: 'muted' }, view.skillState ?? '');
  return [
    section('settings-processor-block', t('settings.processor'),
      h('label', { class: 'inline' }, t('settings.processor'), processor),
      h('p', { class: 'muted', id: 'settings-processor-hint' }, t('settings.processorHint')),
      helperWarning()),
    section('settings-skill-block', t('settings.skill'),
      h('p', { id: 'settings-skill-name' }, view.browse?.skill?.name ? t('settings.skillCurrent', { name: skillName(view.browse.skill.name) }) : null),
      h('div', { class: 'actions' },
        h('button', { type: 'button', id: 'settings-skill', disabled: busy(), onclick: () => void changeSkill() }, t('settings.changeSkill')),
        h('button', { type: 'button', id: 'settings-example', onclick: () => void downloadExampleSkill(skillState) }, t('skill.example'))),
      skillState),
    section('settings-names-block', t('settings.names'), names),
    section('settings-push-block', t('settings.autoPush'),
      h('label', { class: 'inline' }, push, t('settings.autoPush')),
      h('p', { class: 'muted', id: 'settings-autopush-hint' }, kb.remote ? t('settings.autoPushHint') : t('settings.autoPushLocal')),
      kb.remote ? null : h('button', { type: 'button', id: 'settings-publish', disabled: busy(), onclick: () => void publish() }, t('menu.publish'))),
    section('settings-folder-block', t('settings.folder'),
      h('div', { class: 'actions' },
        h('button', { type: 'button', id: 'settings-folder', onclick: () => void openFolder() }, t('menu.folder')),
        h('button', { type: 'button', id: 'settings-delete', class: 'button-danger', disabled: busy(), onclick: () => void remove() }, t('menu.delete')))),
  ];
}

async function openFolder() {
  try { await app.core.call('nav.open', { target: 'repo-folder', id: view.id }); }
  catch (error) { fail(error); }
}

async function changeSkill() {
  const kb = repo();
  let skill = null;
  const state = h('span', { id: 'skill-state', class: 'muted', role: 'status' }, t('skill.none'));
  const choose = h('button', { type: 'button', id: 'skill-choose' }, t('skill.choose'));
  const go = h('button', { type: 'submit', id: 'skill-submit', class: 'button-danger', disabled: true }, t('skill.change'));
  choose.addEventListener('click', async () => {
    choose.disabled = true;
    skill = await pickSkill(state) ?? skill;
    choose.disabled = false;
    go.disabled = !skill;
  });
  const box = dialog('skill-dialog', t('skill.title', { name: kb.title }), [
    h('p', {}, t('skill.explain')),
    h('ul', {}, h('li', {}, t('skill.explainRedo')), h('li', {}, t('skill.explainImport')), h('li', {}, t('skill.explainUndo'))),
    h('div', { class: 'actions' }, choose, state),
    h('small', { class: 'muted' }, t('skill.hint')),
    h('p', { class: 'muted' }, t('raw.using', { processor: processorName(view.processor) })),
  ], [h('button', { type: 'button', value: 'cancel', id: 'skill-cancel' }, t('action.cancel')), go]);
  box.form.addEventListener('submit', event => {
    event.preventDefault();
    box.close();
    view.tab = 'ingest';
    void runSkill(skill.handle);
  });
  box.open(choose);
}

/**
 * 更換 Skill: every raw file again with the new Skill (a ② run that also passes through ③). Without a handle the built-in
 * general Skill is used (1.0.6 改用內建通用 Skill 重新擷取).
 */
async function runSkill(handle, label = t('run.skill')) {
  const processor = view.processor;
  const v = view;
  const summary = await stageWork('ingest', label, (signal, kb) => runChain('skill', kb, signal, { picks: handle ? [handle] : [], processor, label }));
  if (!still(v)) return;
  if (!summary) { await afterChange(); return; }
  setStage('ingest', 'done', t('stage.cards', { count: Number(summary.accepted ?? 0) + Number(summary.updated ?? 0) }));
  setStage('merge', summary.commit ? 'done' : 'failed', checkedText(summary));
  v.ingestResult = { ...summary, kind: 'skill' };
  await rememberLast(v.id, { ...summary, kind: 'skill', at: new Date().toISOString(), processor });
  v.showRejected = Boolean(summary.rejected?.length || summary.removed?.length);
  // Every raw file was redone: stage 1's counts of cards per raw file and stage 2's cards changed.
  v.cardList = null;
  v.rawList = null;
  if (!await afterChange()) return;
  if (summary.commit) await pushAfterRun();
}

/** 名稱與說明: commit kb.json (worker job `settings`), then core's record (repo.update), then rebuild the index. */
async function saveNames(titleValue, aboutValue) {
  const kb = repo();
  const title = titleValue.trim();
  const about = aboutValue.trim();
  if (!kb || busy()) return;
  if (!title) { view.settingsState = { text: t('settings.nameRequired'), error: true }; rerenderKb(); $('settings-title')?.focus(); return; }
  const v = view;
  v.settingsState = { text: t('settings.saving') };
  // busy() sees this, so 全部自動執行 and the stage buttons wait until the names are saved.
  app.busy.set(kb.id, 'run');
  rerenderKb();
  let changed = false;
  try {
    const { result } = await app.core.job({ input: { op: 'settings', title, about, expectedHead: kb.head?.id ?? null },
      repo: { id: kb.id, stage: ['kb.json'] } });
    changed = Boolean(result?.changed);
    if (changed) await app.core.call('repo.update', { id: kb.id, title, about });
    v.settingsState = { text: t('settings.saved') };
  } catch (error) {
    v.settingsState = { text: describe(error).text, error: true };
  } finally {
    app.busy.delete(kb.id);
  }
  if (!await afterChange({ reindex: changed })) return;
  if (changed) await pushAfterRun();
  if (still(v)) $('settings-state')?.focus();
}

async function publish() {
  const v = view;
  const done = await stageWork('push', t('run.publish'), async (signal, kb) => {
    if (!await serviceConnected()) throw Object.assign(new Error('signed out'), { code: 'service-signed-out' });
    await app.core.call('repo.remote', { id: kb.id, action: 'create', expectedHead: kb.head?.id ?? null });
    return {};
  });
  if (!still(v)) return;
  if (done) {
    v.note = t('service.published');
    setStage('push', 'done', '');
  }
  await afterChange();
  if (done && still(v) && v.tab === 'push') $('push-title')?.focus();
}

async function remove() {
  const kb = repo();
  const ok = await confirm({ id: 'delete-confirm', title: t('delete.title', { name: kb.title }),
    text: kb.remote ? t('delete.textService') : t('delete.text'), confirmLabel: t('delete.button'), danger: true });
  if (!ok) return;
  try {
    await app.core.call('repo.delete', { id: kb.id });
    app.summaries.delete(kb.id);
    // The last 測試 run of this session belongs to the deleted knowledge base (a new one may reuse the id).
    testRuns.delete(kb.id);
    await forgetLast(kb.id);
    // Its remembered 測試 scores too (1.0.5): otherwise a new knowledge base with the same id shows the old history.
    await forgetBench(kb.id);
    view = null;
    await app.showList();
  } catch (error) { fail(error); }
}
