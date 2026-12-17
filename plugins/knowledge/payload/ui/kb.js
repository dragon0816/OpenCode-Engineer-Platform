// Screen 2 (design §1): one knowledge base. ① raw data with a processor, ② ready cards, the last run with its rejected
// items and 撤銷上一次, the cards with tag filters, and the ⋯ menu (更換 Skill, 重建索引, 開啟資料夾, knowledge service,
// 刪除). There is no review step: a card that passes the check is accepted and committed.
import { openCard, closeCard } from './card.js';
import { confirm, dialog, pick, pickSkill, serviceBox, serviceConnected } from './dialogs.js';
import { $, fill, h, when } from './dom.js';
import { describe, helperReason, processorName, rejection } from './errors.js';
import { openHelp } from './help.js';
import { locale, slot, t } from './i18n.js';
import { readSummary } from './list.js';
import { run } from './runs.js';
import { app, forgetLast, rememberLast, rememberSummaries } from './state.js';

// What the first job of each run gets staged from the repository (design §6.2 jobs.start repo.stage). Later jobs stage
// what the worker names in next.stage.
const firstStage = {
  raw: ['kb.json', 'skill/'],
  cards: ['kb.json', 'skill/'],
  skill: ['kb.json', 'skill/'],
  index: ['kb.json', 'skill/', 'cards/', '.index/text/'],
  browse: ['.index/'],
  card: ['.index/'],
};
const processors = ['gateway', 'claude-code', 'codex'];

/** The open knowledge base's page state. Survives a language switch; reset when another knowledge base opens. */
let view = null;

function fresh(id) {
  return {
    id,
    picks: { raw: [], cards: [] },
    processor: 'gateway',
    filters: { tags: {}, title: '' },
    browse: null,
    cards: [],
    next: null,
    browseError: null,
    progress: null,
    controller: null,
    error: null,
    note: null,
    showRejected: false,
    helpers: null,
    generation: 0,
  };
}

const repo = () => app.repos.find(item => item.id === view?.id);

export async function openKb(root, id) {
  closeCard();
  if (view?.id !== id) view = fresh(id);
  view.root = root;
  try {
    const { value } = await app.core.call('viewer.get', { key: 'processor' });
    if (processors.includes(value)) view.processor = value;
  } catch { /* The default stays. */ }
  rerenderKb();
  await Promise.all([loadHelpers(), loadCards({ reset: true })]);
}

/** Draws the whole screen from the state (after opening, a language switch or a run). */
export function rerenderKb() {
  const kb = repo();
  if (!view || !kb) { void app.showList(); return; }
  const busy = Boolean(view.progress);
  fill(view.root,
    h('header', { class: 'screen-head' },
      h('div', {},
        h('button', { type: 'button', class: 'link back', id: 'back', onclick: () => { view.controller?.abort(); void app.showList(); } }, t('kb.back')),
        h('h1', { id: 'kb-title' }, kb.title),
        kb.about ? h('p', { class: 'muted about' }, kb.about) : null,
        h('p', { class: 'muted', id: 'kb-skill' }, view.browse?.skill?.name ? t('kb.skill', { name: view.browse.skill.name }) : null,
          kb.remote ? h('span', { class: 'badge' }, t('list.onService')) : null)),
      h('div', { class: 'actions' },
        h('button', { type: 'button', id: 'help', 'aria-label': t('help.open'), onclick: () => openHelp('start') }, t('help.button')),
        menu(kb, busy))),
    h('p', { class: 'error', role: 'alert', id: 'kb-error', hidden: !view.error }, view.error ? errorBlock(view.error) : null),
    h('p', { class: 'ok', role: 'status', id: 'kb-note', hidden: !view.note }, view.note ?? ''),
    addRaw(busy),
    addCards(busy),
    progressBlock(),
    lastBlock(kb, busy),
    cardsBlock());
}

// ---- ⋯ menu ----

function menu(kb, busy) {
  const item = (id, label, action, disabled = false) =>
    h('li', { role: 'none' }, h('button', { type: 'button', role: 'menuitem', id, disabled: disabled || busy, onclick: event => {
      event.currentTarget.closest('details').open = false;
      void action();
    } }, label));
  const details = h('details', { class: 'menu', id: 'kb-menu' },
    h('summary', { 'aria-label': t('menu.label'), 'aria-haspopup': 'menu' }, '⋯'),
    h('ul', { role: 'menu' },
      item('menu-skill', t('menu.changeSkill'), changeSkill),
      item('menu-index', t('menu.rebuild'), () => rebuild()),
      item('menu-folder', t('menu.folder'), openFolder),
      kb.remote ? item('menu-push', t('menu.push'), push) : item('menu-publish', t('menu.publish'), publish),
      kb.remote ? item('menu-pull', t('menu.pull'), pull) : null,
      item('menu-delete', t('menu.delete'), remove)));
  details.addEventListener('keydown', event => {
    if (event.key === 'Escape' && details.open) { event.stopPropagation(); event.preventDefault(); details.open = false; details.querySelector('summary').focus(); }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const items = [...details.querySelectorAll('[role=menuitem]:not(:disabled)')];
      if (!items.length) return;
      event.preventDefault();
      if (!details.open) details.open = true;
      const at = items.indexOf(document.activeElement);
      items[(at + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus();
    }
  });
  return details;
}

async function openFolder() {
  try { await app.core.call('nav.open', { target: 'repo-folder', id: view.id }); }
  catch (error) { fail(error); }
}

// ---- ① raw data ----

function pickSummary(list) {
  if (!list.length) return t('pick.none');
  const files = list.filter(item => item.kind === 'file').reduce((sum, item) => sum + item.count, 0);
  const folders = list.filter(item => item.kind === 'folder').length;
  return [files ? t('pick.files', { count: files }) : null, folders ? t('pick.folders', { count: folders }) : null].filter(Boolean).join(t('pick.and'));
}

function pickButtons(slot, busy) {
  const add = kind => async () => {
    try {
      const picked = await pick(kind);
      if (!picked) return;
      view.picks[slot].push({ ...picked, kind });
      view.error = null;
    } catch (error) { view.error = error; }
    rerenderKb();
    $(`${slot}-start`)?.focus();
  };
  const list = view.picks[slot];
  return [
    h('button', { type: 'button', id: `${slot}-files`, disabled: busy, onclick: add('file') }, t('pick.chooseFiles')),
    h('button', { type: 'button', id: `${slot}-folder`, disabled: busy, onclick: add('folder') }, t('pick.chooseFolder')),
    h('span', { id: `${slot}-picked`, class: 'muted', role: 'status' }, pickSummary(list)),
    list.length ? h('button', { type: 'button', class: 'link', id: `${slot}-clear`, disabled: busy,
      'aria-label': t('pick.clearLabel'), onclick: () => { view.picks[slot] = []; rerenderKb(); } }, t('pick.clear')) : null,
  ];
}

function helperState() {
  if (view.processor === 'gateway') return null;
  const helper = view.helpers?.find(item => item.id === view.processor);
  if (!view.helpers) return { ready: false, text: t('helper.reason.checking') };
  if (!helper) return { ready: false, text: t('helper.notReady', { helper: processorName(view.processor), reason: helperReason('missing') }) };
  if (helper.ready) return { ready: true };
  return { ready: false, reason: helper.reason, text: t('helper.notReady', { helper: processorName(view.processor), reason: helperReason(helper.reason) }) };
}

async function loadHelpers(recheck = false) {
  try {
    const listed = await app.core.call('helpers.list', recheck ? { recheck: true } : {});
    view.helpers = Array.isArray(listed?.helpers) ? listed.helpers : [];
  } catch {
    view.helpers = [];
  }
  if (app.screen === 'kb') rerenderKb();
}

function addRaw(busy) {
  const helper = helperState();
  const select = h('select', { id: 'processor', disabled: busy, 'aria-describedby': 'processor-state' },
    processors.map(id => {
      const listed = view.helpers?.find(item => item.id === id);
      const label = id !== 'gateway' && view.helpers && !listed?.ready ? t('processor.notReady', { name: processorName(id) }) : processorName(id);
      return h('option', { value: id, selected: id === view.processor }, label);
    }));
  select.addEventListener('change', () => {
    view.processor = select.value;
    void app.core.call('viewer.set', { key: 'processor', value: select.value }).catch(() => {});
    rerenderKb();
    $('processor')?.focus();
  });
  const reason = !view.picks.raw.length ? t('raw.needPick') : helper && !helper.ready ? t('raw.needHelper') : busy ? t('run.busy') : '';
  return h('section', { class: 'step', id: 'add-raw', 'aria-labelledby': 'raw-title' },
    h('h2', { id: 'raw-title' }, t('raw.title')),
    h('p', { class: 'muted' }, t('raw.hint')),
    h('div', { class: 'actions' }, pickButtons('raw', busy)),
    h('div', { class: 'actions' },
      h('label', { class: 'inline' }, slot('raw.using', 'processor', select)),
      h('button', { type: 'button', class: 'button-primary', id: 'raw-start', disabled: Boolean(reason),
        'aria-describedby': reason ? 'raw-reason' : null, onclick: () => void startRun('raw') }, t('raw.start')),
      reason && view.picks.raw.length ? h('small', { id: 'raw-reason', class: 'muted' }, reason) : null),
    helper && !helper.ready ? h('p', { id: 'processor-state', class: 'warning' }, helper.text, ' ',
      helper.reason === 'checking' ? null : h('button', { type: 'button', id: 'helper-recheck', disabled: busy, onclick: async event => {
        event.currentTarget.disabled = true;
        view.helpers = view.helpers?.map(item => item.id === view.processor ? { ...item, ready: false, reason: 'checking' } : item) ?? null;
        await loadHelpers(true);
        $('helper-recheck')?.focus() ?? $('raw-start')?.focus();
      } }, t('helper.recheck'))) : null);
}

// ---- ② ready cards ----

function addCards(busy) {
  const reason = !view.picks.cards.length ? t('cards.needPick') : busy ? t('run.busy') : '';
  return h('section', { class: 'step', id: 'add-cards', 'aria-labelledby': 'cards-import-title' },
    h('h2', { id: 'cards-import-title' }, t('cards.title')),
    h('p', { class: 'muted' }, t('cards.hint')),
    h('div', { class: 'actions' }, pickButtons('cards', busy),
      h('button', { type: 'button', class: 'button-primary', id: 'cards-start', disabled: Boolean(reason),
        onclick: () => void startRun('cards') }, t('cards.start'))));
}

// ---- runs ----

function progressBlock() {
  if (!view.progress) return h('section', { id: 'progress', hidden: true });
  const step = view.progress;
  const text = step.waiting ? t('run.waiting')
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

const runLabels = { raw: () => t('run.raw'), cards: () => t('run.cards'), skill: () => t('run.skill'), index: () => t('run.index') };

/** One run: ① 開始, ② 匯入 or 更換 Skill. Nothing is committed unless the whole run finishes (design §3.3). */
async function startRun(kind, { picks, processor } = {}) {
  const kb = repo();
  if (!kb || view.progress) return;
  const handles = picks ?? view.picks[kind].map(item => item.handle);
  const chosen = kind === 'cards' ? 'gateway' : processor ?? view.processor;
  view.error = null;
  view.note = null;
  view.controller = new AbortController();
  app.busy.set(kb.id, 'run');
  const label = runLabels[kind]();
  setProgress(label);
  const id = kb.id;
  try {
    const summary = await run(app.core, {
      kb: id, input: { op: 'run', kind, expectedHead: kb.head?.id ?? null }, picks: handles, processor: chosen, stage: firstStage[kind],
    }, { signal: view.controller.signal, onStep: step => { if (view?.id === id) setProgress(label, step); } });
    await rememberLast(id, { ...summary, kind, at: new Date().toISOString(), processor: chosen });
    if (kind !== 'skill') view.picks[kind] = [];
    view.showRejected = Boolean(summary.rejected?.length || summary.removed?.length);
  } catch (error) {
    view.error = error?.name === 'AbortError' ? { code: 'cancelled' } : error;
  } finally {
    app.busy.delete(id);
    view.progress = null;
    view.controller = null;
  }
  await afterChange();
}

/** After a commit, undo, pull or failed run: new HEAD, fresh counts, cards again. */
async function afterChange({ reindex = false } = {}) {
  try { await app.refreshRepos(); } catch (error) { view.error ??= error; }
  if (!repo()) { await app.showList(); return; }
  if (reindex) await rebuild({ quiet: true });
  rerenderKb();
  await loadCards({ reset: true });
}

// ---- the last run, rejected items and undo ----

/** Why 撤銷上一次 cannot be used now, or '' when it can (design §3.3: only when HEAD is an import commit). */
export function undoBlocked(kb, busy) {
  if (busy) return t('undo.busy');
  const head = kb.head;
  if (head?.undoable === false && head?.kind === 'import') return t('undo.notLatest');
  switch (head?.kind) {
    case 'import': return '';
    case 'skill': return t('undo.afterSkill');
    case 'undo': return t('undo.afterUndo');
    case 'pull': return t('undo.afterPull');
    case 'clone': return t('undo.afterClone');
    default: return t('undo.nothing');
  }
}

function lastLine(last) {
  const accepted = Number(last.accepted ?? 0);
  const rejected = Number(last.rejectedTotal ?? last.rejected?.length ?? 0);
  switch (last.kind) {
    case 'undo': return t('last.undo');
    case 'pull': return last.changed === false ? t('last.pullNone') : t('last.pull');
    case 'skill': return t('last.skill', { accepted, rejected, removed: Number(last.removedTotal ?? last.removed?.length ?? 0) });
    default:
      if (!accepted) return rejected ? t('last.noneAccepted', { rejected }) : t('last.nothing');
      return t('last.run', { accepted, rejected });
  }
}

function lastBlock(kb, busy) {
  const last = app.lastRuns.get(kb.id);
  const blocked = undoBlocked(kb, busy);
  const undo = h('button', { type: 'button', id: 'undo', disabled: Boolean(blocked), 'aria-describedby': blocked ? 'undo-reason' : null,
    onclick: () => void undoLast() }, t('undo.button'));
  const rejected = last?.rejected ?? [];
  const removed = last?.removed ?? [];
  const extraRejected = Number(last?.rejectedTotal ?? rejected.length) - rejected.length;
  const extraRemoved = Number(last?.removedTotal ?? removed.length) - removed.length;
  return h('section', { id: 'last', class: 'last', 'aria-labelledby': 'last-title' },
    h('h2', { id: 'last-title', class: 'visually-hidden' }, t('last.title')),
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
    rejected.length ? h('ul', { id: 'rejected', class: 'rejected', hidden: !view.showRejected },
      rejected.map(item => h('li', {}, h('span', { class: 'cross', 'aria-hidden': 'true' }, '✗'),
        h('span', { class: 'name' }, String(item.name ?? item.id ?? '')), h('span', { class: 'reason' }, rejection(item)))),
      extraRejected > 0 ? h('li', { class: 'muted' }, t('last.more', { count: extraRejected })) : null) : null,
    removed.length ? h('div', { id: 'removed', class: 'removed' },
      h('p', {}, t('last.removedTitle', { count: Number(last.removedTotal ?? removed.length) })),
      h('ul', { class: 'rejected' }, removed.map(item => h('li', {}, h('span', { class: 'cross', 'aria-hidden': 'true' }, '✗'),
        h('span', { class: 'name' }, String(item.title ? `${item.title} (${item.id})` : item.id ?? '')),
        h('span', { class: 'reason' }, rejection(item)))),
      extraRemoved > 0 ? h('li', { class: 'muted' }, t('last.more', { count: extraRemoved })) : null)) : null);
}

async function undoLast() {
  const kb = repo();
  if (!kb || undoBlocked(kb, Boolean(view.progress))) return;
  const last = app.lastRuns.get(kb.id);
  const ok = await confirm({ id: 'undo-confirm', title: t('undo.confirmTitle'),
    text: last?.kind !== 'undo' && last?.accepted ? t('undo.confirmCount', { count: last.accepted }) : t('undo.confirm'),
    confirmLabel: t('undo.button') });
  if (!ok) { $('undo')?.focus(); return; }
  view.error = null;
  app.busy.set(kb.id, 'run');
  setProgress(t('run.undo'));
  try {
    await app.core.call('repo.revert', { id: kb.id, expectedHead: kb.head?.id ?? null });
    await rememberLast(kb.id, { kind: 'undo', at: new Date().toISOString() });
  } catch (error) {
    view.error = error;
  } finally {
    app.busy.delete(kb.id);
    view.progress = null;
  }
  await afterChange({ reindex: !view.error });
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
    action === 'git' ? button('error-git', t('git.help'), () => openHelp('git')) : null];
}

function fail(error) {
  view.error = error;
  rerenderKb();
  $('kb-error')?.focus();
}

async function discard() {
  const ok = await confirm({ id: 'discard-confirm', title: t('error.discard'), text: t('error.discardConfirm'),
    confirmLabel: t('error.discard'), danger: true });
  if (!ok) return;
  try {
    await app.core.call('repo.discard', { id: view.id });
    view.error = null;
    view.note = t('error.discarded');
  } catch (error) { view.error = error; }
  await afterChange();
}

async function connectService() {
  // Sign-in needs the service address, so it opens the same box the create dialog uses (design §3.5).
  const body = h('div', { id: 'connect-body' });
  const box = dialog('connect-dialog', t('service.connect'), [body],
    [h('button', { type: 'button', value: 'cancel', id: 'connect-cancel' }, t('action.close'))]);
  box.open();
  await serviceBox(body, async () => {
    box.close();
    view.error = null;
    view.note = t('service.connected');
    rerenderKb();
  });
}

// ---- index and cards ----

/** Rebuilds the index (重建索引, or by itself when it is missing or older than HEAD, design §4). */
async function rebuild({ quiet = false } = {}) {
  const kb = repo();
  if (!kb || app.busy.get(kb.id) === 'index') return false;
  const id = kb.id;
  app.busy.set(id, 'index');
  if (!quiet) { view.error = null; view.note = null; }
  const previous = view.progress;
  setProgress(t('run.index'));
  let ok = true;
  try {
    await run(app.core, { kb: id, input: { op: 'index', expectedHead: kb.head?.id ?? null }, processor: 'gateway', stage: firstStage.index });
    app.summaries.set(id, await readSummary(kb));
    await rememberSummaries();
  } catch (error) {
    ok = false;
    view.error = error;
  } finally {
    app.busy.delete(id);
    if (view?.id === id) view.progress = previous;
  }
  if (view?.id === id && app.screen === 'kb') {
    rerenderKb();
    if (!quiet) await loadCards({ reset: true, rebuilt: true });
  }
  return ok;
}

async function loadCards({ reset = false, rebuilt = false } = {}) {
  const kb = repo();
  if (!kb) return;
  const generation = ++view.generation;
  if (reset) { view.cards = []; view.next = null; }
  const tags = Object.fromEntries(Object.entries(view.filters.tags).filter(([, value]) => value).map(([name, value]) => [name, [value]]));
  try {
    const { result } = await app.core.job({
      input: { op: 'browse', tags, title: view.filters.title, cursor: reset ? null : view.next, head: kb.head?.id ?? null },
      repo: { id: kb.id, stage: firstStage.browse },
    });
    if (generation !== view.generation) return;
    if (!rebuilt && kb.head && result.builtFrom !== kb.head.id) {
      // The index reflects an older commit (a crash between commit and index write, a clone or a pull): rebuild it.
      if (await rebuild({ quiet: true })) await loadCards({ reset: true, rebuilt: true });
      else rerenderKb();
      return;
    }
    view.browse = result;
    view.browseError = null;
    view.cards = reset ? result.cards ?? [] : [...view.cards, ...result.cards ?? []];
    view.next = result.next ?? null;
    app.summaries.set(kb.id, { head: kb.head?.id ?? null, cards: Number(result.counts?.cards ?? view.cards.length),
      raw: Number(result.counts?.raw ?? 0), builtFrom: result.builtFrom ?? null });
    void rememberSummaries();
  } catch (error) {
    if (generation !== view.generation) return;
    if (error.code === 'index-unavailable' && !rebuilt && kb.head) {
      if (await rebuild({ quiet: true })) await loadCards({ reset: true, rebuilt: true });
      else rerenderKb();
      return;
    }
    view.browseError = error;
  }
  if (app.screen === 'kb' && view.id === kb.id) {
    const block = $('cards');
    if (block) block.replaceWith(cardsBlock());
    $('kb-skill')?.replaceWith(rerenderSkill(kb));
  }
}

function rerenderSkill(kb) {
  return h('p', { class: 'muted', id: 'kb-skill' }, view.browse?.skill?.name ? t('kb.skill', { name: view.browse.skill.name }) : null,
    kb.remote ? h('span', { class: 'badge' }, t('list.onService')) : null);
}

let typing;
function cardsBlock() {
  const vocabulary = Array.isArray(view.browse?.vocabulary) ? view.browse.vocabulary : [];
  const filters = vocabulary.map(tag => {
    const select = h('select', { dataset: { tag: tag.name } },
      h('option', { value: '' }, t('cards.all')),
      (tag.values ?? []).map(entry => h('option', { value: entry.value, selected: view.filters.tags[tag.name] === entry.value },
        t('cards.value', { value: entry.value, count: entry.count ?? 0 }))));
    select.addEventListener('change', () => { view.filters.tags[tag.name] = select.value; void loadCards({ reset: true }); });
    return h('label', { class: 'inline' }, tag.name, select);
  });
  const search = h('input', { type: 'search', id: 'card-search', value: view.filters.title, autocomplete: 'off' });
  search.addEventListener('input', () => {
    clearTimeout(typing);
    typing = setTimeout(() => { view.filters.title = search.value.trim(); void loadCards({ reset: true }); }, 300);
  });
  const counts = view.browse?.counts;
  let body;
  if (view.browseError) body = h('p', { class: 'error', role: 'alert', id: 'cards-error' }, describe(view.browseError).text);
  else if (!view.browse) body = h('p', { class: 'muted', role: 'status' }, app.busy.get(view.id) === 'index' ? t('status.indexing') : t('page.loading'));
  else if (!view.cards.length) body = h('p', { class: 'empty', id: 'cards-empty' }, counts?.cards ? t('cards.noMatch') : t('cards.none'));
  else body = h('ul', { class: 'cards', id: 'card-list' }, view.cards.map(card => h('li', {},
    h('button', { type: 'button', class: 'card-row', dataset: { card: card.id }, onclick: () => void openCard(view.id, card.id) },
      h('span', { class: 'card-title' }, card.title),
      h('span', { class: 'card-tags muted' }, Object.entries(card.tags ?? {}).map(([name, values]) => `${name}: ${[values].flat().join(', ')}`).join(' · '))))));
  return h('section', { id: 'cards', 'aria-labelledby': 'cards-title' },
    h('h2', { id: 'cards-title' }, counts ? t('cards.count', { cards: counts.cards ?? 0, raw: counts.raw ?? 0 }) : t('cards.heading')),
    h('div', { class: 'actions filters' }, filters, h('label', { class: 'inline' }, t('cards.search'), search)),
    body,
    view.next ? h('button', { type: 'button', id: 'cards-more', onclick: () => void loadCards() }, t('cards.more')) : null);
}

// ---- ⋯ actions ----

async function changeSkill() {
  const kb = repo();
  let skill = null;
  let processor = view.processor;
  const state = h('span', { id: 'skill-state', class: 'muted', role: 'status' }, t('skill.none'));
  const choose = h('button', { type: 'button', id: 'skill-choose' }, t('skill.choose'));
  const go = h('button', { type: 'submit', id: 'skill-submit', class: 'button-danger', disabled: true }, t('skill.change'));
  const select = h('select', { id: 'skill-processor' }, processors.map(id => h('option', { value: id, selected: id === processor }, processorName(id))));
  const note = h('p', { id: 'skill-helper', class: 'warning', hidden: true });
  const update = () => {
    processor = select.value;
    const listed = view.helpers?.find(item => item.id === processor);
    const helperBlocked = processor !== 'gateway' && !listed?.ready;
    note.hidden = !helperBlocked;
    note.textContent = helperBlocked ? t('helper.notReady', { helper: processorName(processor), reason: helperReason(listed?.reason ?? 'missing') }) : '';
    go.disabled = !skill?.ok || helperBlocked;
  };
  select.addEventListener('change', update);
  choose.addEventListener('click', async () => {
    choose.disabled = true;
    skill = await pickSkill(state) ?? skill;
    choose.disabled = false;
    update();
  });
  const box = dialog('skill-dialog', t('skill.title', { name: kb.title }), [
    h('p', {}, t('skill.explain')),
    h('ul', {}, h('li', {}, t('skill.explainRedo')), h('li', {}, t('skill.explainImport')), h('li', {}, t('skill.explainUndo'))),
    h('div', { class: 'actions' }, choose, state),
    h('label', { class: 'inline' }, slot('raw.using', 'processor', select)),
    note,
  ], [h('button', { type: 'button', value: 'cancel', id: 'skill-cancel' }, t('action.cancel')), go]);
  box.form.addEventListener('submit', event => {
    event.preventDefault();
    box.close();
    void startRun('skill', { picks: [skill.handle], processor });
  });
  update();
  box.open(choose);
}

async function push() {
  const kb = repo();
  view.error = null;
  view.note = null;
  setProgress(t('run.push'));
  try {
    await app.core.call('repo.remote', { id: kb.id, action: 'push', expectedHead: kb.head?.id ?? null });
    view.note = t('service.pushed', { time: when(new Date(), locale()) });
  } catch (error) { view.error = error; }
  view.progress = null;
  rerenderKb();
}

async function publish() {
  const kb = repo();
  view.error = null;
  view.note = null;
  setProgress(t('run.publish'));
  try {
    if (!await serviceConnected()) view.error = { code: 'service-signed-out' };
    else {
      await app.core.call('repo.remote', { id: kb.id, action: 'create', expectedHead: kb.head?.id ?? null });
      view.note = t('service.published');
    }
  } catch (error) { view.error = error; }
  view.progress = null;
  await afterChange();
}

async function pull() {
  const kb = repo();
  view.error = null;
  view.note = null;
  app.busy.set(kb.id, 'run');
  setProgress(t('run.pull'));
  let changed = false;
  try {
    const done = await app.core.call('repo.remote', { id: kb.id, action: 'pull', expectedHead: kb.head?.id ?? null });
    // { head, updated, ahead? } (design §6.2, core B): updated is false when the service had nothing new.
    changed = done?.updated !== false && done?.head !== kb.head?.id;
    await rememberLast(kb.id, { kind: 'pull', changed, at: new Date().toISOString() });
  } catch (error) { view.error = error; }
  app.busy.delete(kb.id);
  view.progress = null;
  await afterChange({ reindex: changed });
}

async function remove() {
  const kb = repo();
  const ok = await confirm({ id: 'delete-confirm', title: t('delete.title', { name: kb.title }),
    text: kb.remote ? t('delete.textService') : t('delete.text'), confirmLabel: t('delete.button'), danger: true });
  if (!ok) return;
  try {
    await app.core.call('repo.delete', { id: kb.id });
    app.summaries.delete(kb.id);
    await forgetLast(kb.id);
    view = null;
    await app.showList();
  } catch (error) { fail(error); }
}

