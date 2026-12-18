// The Knowledge page (design docs/design/KNOWLEDGE_PIPELINE_APP.md §1): two screens and one panel. The list of
// knowledge bases; one knowledge base (add raw data, import cards, the last run, undo, the cards); and a read-only card
// panel. Everything else is in the ⋯ menu. The calls and job results it relies on: docs/design/KNOWLEDGE_PIPELINE_PAGE.md.
import { connect } from './app-bridge.js';
import { createCore } from './core.js';
import { $, fill, h } from './dom.js';
import { describe } from './errors.js';
import { openHelp } from './help.js';
import { setLocale, t } from './i18n.js';
import { openKb, rerenderKb } from './kb.js';
import { renderList } from './list.js';
import { app, recall } from './state.js';

const oep = await connect();
app.core = createCore(oep);
setLocale(oep.host.locale);

app.refreshRepos = async () => {
  const listed = await app.core.call('repo.list');
  app.git = listed?.git === 'missing' ? 'missing' : 'found';
  app.repos = Array.isArray(listed?.repos) ? listed.repos : [];
  return app.repos;
};

function gitMissing() {
  return h('section', { class: 'notice', id: 'git-missing', 'aria-labelledby': 'git-title' },
    h('h1', { id: 'git-title' }, t('page.title')),
    h('p', { class: 'error', role: 'alert', id: 'git-message' }, t('git.missing')),
    h('div', { class: 'actions' },
      h('button', { type: 'button', id: 'git-help', onclick: () => openHelp('git') }, t('git.help')),
      h('button', { type: 'button', id: 'git-recheck', onclick: () => void app.restart() }, t('git.recheck'))));
}

function failed(error) {
  fill($('app'), h('section', { class: 'notice' },
    h('h1', {}, t('page.title')),
    h('p', { class: 'error', role: 'alert' }, describe(error).text),
    h('button', { type: 'button', onclick: () => void app.restart() }, t('action.retry'))));
}

app.showList = async () => {
  app.screen = 'list';
  app.current = null;
  try { await app.refreshRepos(); }
  catch (error) { failed(error); return; }
  if (app.git === 'missing') {
    app.screen = 'git-missing';
    fill($('app'), gitMissing());
    $('git-recheck').focus();
    return;
  }
  renderList($('app'));
};

app.showKb = async id => {
  app.screen = 'kb';
  app.listError = null;
  app.current = id;
  await openKb($('app'), id);
};

app.restart = async () => {
  fill($('app'), h('p', { class: 'muted', role: 'status' }, t('page.loading')));
  await app.showList();
};

oep.on('locale.changed', ({ locale }) => {
  setLocale(locale);
  document.title = t('page.title');
  void oep.call('ui.title', { title: t('page.title') }).catch(() => {});
  if (app.screen === 'kb') rerenderKb();
  else if (app.screen === 'list') renderList($('app'));
  else if (app.screen === 'git-missing') fill($('app'), gitMissing());
});

document.title = t('page.title');
await recall();
await app.restart();
await oep.call('ui.title', { title: t('page.title') }).catch(() => {});
await oep.ready();
