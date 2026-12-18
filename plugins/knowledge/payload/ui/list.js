// Screen 1 (design §1): the knowledge bases, 新增知識庫 and 從知識服務複製.
import { $, fill, h, when } from './dom.js';
import { describe } from './errors.js';
import { openHelp } from './help.js';
import { showKbError } from './kb.js';
import { locale, t } from './i18n.js';
import { dialog, downloadExampleSkill, pickSkill, serviceBox, serviceConnected } from './dialogs.js';
import { run } from './runs.js';
import { app, rememberSummaries } from './state.js';

/** The row status of a knowledge base: what a non-engineer needs to know, in one or two words. */
export function statusText(repo) {
  const busy = app.busy.get(repo.id);
  if (busy === 'create') return t('status.creating');
  if (busy === 'run') return t('status.running');
  if (busy === 'index') return t('status.indexing');
  const summary = app.summaries.get(repo.id);
  if (!summary) return t('status.checking');
  if (summary.missing || summary.builtFrom !== repo.head?.id) return t('status.needsIndex');
  return summary.cards ? t('status.ready') : t('status.empty');
}

const count = (repo, key) => {
  const summary = app.summaries.get(repo.id);
  return summary && !summary.missing && Number.isFinite(summary[key]) ? String(summary[key]) : '—';
};

function row(repo) {
  return h('tr', { dataset: { kb: repo.id } },
    h('th', { scope: 'row' },
      h('button', { type: 'button', class: 'link', disabled: app.busy.get(repo.id) === 'create', onclick: () => void app.showKb(repo.id) }, repo.title),
      repo.remote ? h('small', { class: 'badge' }, t('list.onService')) : null,
      repo.about ? h('div', { class: 'muted about' }, repo.about) : null),
    h('td', { class: 'number' }, count(repo, 'cards')),
    h('td', { class: 'number' }, count(repo, 'raw')),
    h('td', {}, repo.head?.time ? when(repo.head.time, locale()) : '—'),
    h('td', { class: 'state' }, statusText(repo)));
}

export function renderList(root) {
  const repos = [...app.repos].sort((a, b) => String(b.head?.time ?? '').localeCompare(String(a.head?.time ?? '')));
  fill(root,
    h('header', { class: 'screen-head' },
      h('h1', { id: 'list-title' }, t('page.title')),
      h('div', { class: 'actions' },
        h('button', { type: 'button', class: 'button-primary', id: 'new-kb', onclick: () => void createDialog() }, t('list.new')),
        h('button', { type: 'button', id: 'clone-kb', onclick: () => void cloneDialog() }, t('list.clone')),
        h('button', { type: 'button', id: 'help', 'aria-label': t('help.open'), onclick: () => openHelp('start') }, t('help.button')))),
    app.listError ? h('p', { class: 'error', role: 'alert', id: 'list-error' }, app.listError) : null,
    repos.length ? h('table', { class: 'kbs', 'aria-labelledby': 'list-title' },
      h('thead', {}, h('tr', {},
        h('th', { scope: 'col' }, t('list.name')), h('th', { scope: 'col', class: 'number' }, t('list.cards')),
        h('th', { scope: 'col', class: 'number' }, t('list.raw')), h('th', { scope: 'col' }, t('list.updated')),
        h('th', { scope: 'col' }, t('list.status')))),
      h('tbody', { id: 'kb-rows' }, repos.map(row)))
      : h('p', { class: 'empty', id: 'list-empty' }, t('list.empty')));
  void refreshSummaries();
}

let refreshing = false;
/** Reads the counts of knowledge bases whose index the page has not seen at their current commit, one job at a time. */
async function refreshSummaries() {
  if (refreshing) return;
  refreshing = true;
  try {
    for (const repo of app.repos) {
      if (app.screen !== 'list') return;
      const known = app.summaries.get(repo.id);
      if (app.busy.has(repo.id) || (known && known.head === repo.head?.id)) continue;
      app.summaries.set(repo.id, await readSummary(repo));
      const line = document.querySelector(`tr[data-kb="${CSS.escape(repo.id)}"]`);
      if (line) line.replaceWith(row(repo));
    }
    await rememberSummaries();
  } finally { refreshing = false; }
}

/** { head, cards, raw, builtFrom } from the index summary, or { head, missing: true } when there is no usable index. */
export async function readSummary(repo) {
  try {
    const { result } = await app.core.job({ input: { op: 'summary' }, repo: { id: repo.id, stage: ['.index/summary.json'] } });
    return { head: repo.head?.id ?? null, cards: Number(result.cards ?? 0), raw: Number(result.raw ?? 0), builtFrom: result.builtFrom ?? null };
  } catch {
    return { head: repo.head?.id ?? null, missing: true };
  }
}

/** A knowledge-base id from its name: lowercase ASCII words, or kb-<random>; unique among this computer's ones. */
export function newId(title, taken = new Set(app.repos.map(repo => repo.id))) {
  const base = title.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
  const random = () => Array.from(crypto.getRandomValues(new Uint8Array(3)), byte => byte.toString(16).padStart(2, '0')).join('');
  let id = base || 'kb-' + random();
  while (taken.has(id)) id = (base || 'kb') + '-' + random();
  return id;
}

async function createDialog() {
  let skill = null;
  const name = h('input', { id: 'create-name', name: 'name', required: true, maxlength: 200, autocomplete: 'off' });
  const about = h('input', { id: 'create-about', name: 'about', maxlength: 300, autocomplete: 'off', 'aria-describedby': 'create-about-hint' });
  const skillState = h('p', { id: 'create-skill-state', class: 'muted', role: 'status' }, t('skill.none'));
  const local = h('input', { type: 'radio', name: 'where', value: 'local', checked: true });
  const remote = h('input', { type: 'radio', name: 'where', value: 'service' });
  const service = h('div', { id: 'create-service', hidden: true });
  const problem = h('p', { class: 'error', role: 'alert', id: 'create-error', hidden: true });
  const submit = h('button', { type: 'submit', id: 'create-submit', disabled: true }, t('create.submit'));
  // The Skill is optional (item B): without one the worker uses the built-in general Skill.
  const update = () => { submit.disabled = !name.value.trim(); };
  name.addEventListener('input', update);
  const chooseSkill = h('button', { type: 'button', id: 'create-skill' }, t('skill.choose'));
  chooseSkill.addEventListener('click', async () => {
    chooseSkill.disabled = true;
    const picked = await pickSkill(skillState);
    chooseSkill.disabled = false;
    if (picked) skill = picked;
    update();
  });
  const example = h('button', { type: 'button', class: 'link', id: 'create-example' }, t('skill.example'));
  example.addEventListener('click', () => void downloadExampleSkill(skillState));
  for (const radio of [local, remote]) radio.addEventListener('change', () => {
    service.hidden = !remote.checked;
    if (remote.checked) void serviceBox(service);
  });

  const box = dialog('create-dialog', t('create.title'), [
    h('label', {}, t('create.name'), name),
    h('label', {}, t('create.about'), about, h('small', { id: 'create-about-hint' }, t('create.aboutHint'))),
    h('div', { class: 'field' }, h('span', { class: 'field-label', id: 'create-skill-label' }, t('create.skill')),
      h('div', { class: 'actions' }, chooseSkill, example), skillState, h('small', { class: 'muted' }, t('skill.hint'))),
    h('fieldset', {}, h('legend', {}, t('create.where')),
      h('label', {}, local, t('create.thisComputer')), h('label', {}, remote, t('create.service')), service),
    problem,
  ], [h('button', { type: 'button', value: 'cancel', id: 'create-cancel' }, t('action.cancel')), submit]);

  box.form.addEventListener('submit', async event => {
    event.preventDefault();
    problem.hidden = true;
    submit.disabled = true;
    const title = name.value.trim();
    const id = newId(title);
    try {
      await app.core.call('repo.create', { id, title, about: about.value.trim() });
    } catch (error) {
      problem.hidden = false;
      problem.textContent = describe(error).text;
      update();
      return;
    }
    // 1.0.6 (field test: the dialog closed, the list showed nothing for about 10 s, then the KB opened by itself): the
    // new knowledge base is in the list at once as 建立中… while its first commit is made, then it opens.
    app.busy.set(id, 'create');
    app.listError = null;
    box.close();
    await app.refreshRepos().catch(() => {});
    if (app.screen === 'list') renderList($('app'));
    try {
      await run(app.core, { kb: id, input: { op: 'run', kind: 'create', id, title, about: about.value.trim() }, picks: skill ? [skill.handle] : [], processor: 'gateway' });
    } catch (error) {
      app.busy.delete(id);
      await app.core.call('repo.delete', { id }).catch(() => {});
      app.listError = t('list.createFailed', { name: title, reason: describe(error).text });
      if (app.screen === 'list') await app.showList();
      return;
    }
    let serviceError = null;
    if (remote.checked) {
      try {
        // Core's repo.remote names the HEAD it expects: the create run's commit.
        const head = (await app.refreshRepos()).find(repo => repo.id === id)?.head?.id ?? null;
        await app.core.call('repo.remote', { id, action: 'create', expectedHead: head });
      }
      catch (error) { serviceError = error; }
    }
    app.busy.delete(id);
    await app.refreshRepos().catch(() => {});
    // Opened only while the person still looks at the list (they may have opened another knowledge base meanwhile).
    if (app.screen !== 'list') return;
    await app.showKb(id);
    // Kept in the screen's state (view.error), so the next redraw still shows it.
    if (serviceError) showKbError(id, { code: 'create-service-failed', params: { error: serviceError } });
  });
  box.open(name);
}

async function cloneDialog() {
  const body = h('div', { id: 'clone-body' }, h('p', { class: 'muted', role: 'status' }, t('page.loading')));
  const box = dialog('clone-dialog', t('clone.title'), [body], [h('button', { type: 'button', value: 'cancel', id: 'clone-cancel' }, t('action.close'))]);
  box.open();
  const list = async () => {
    let repositories;
    try {
      if (!await serviceConnected()) { await serviceBox(body, list); return; }
      // { repositories: [{ repositoryId, kbId, name, local }] } (design §6.2, core B); `local` names this app's copy.
      repositories = (await app.core.call('repo.serviceList'))?.repositories ?? [];
    } catch (error) {
      fill(body, h('p', { class: 'error', role: 'alert' }, describe(error).text));
      return;
    }
    if (!repositories.length) { fill(body, h('p', { class: 'empty' }, t('clone.none'))); return; }
    fill(body, h('ul', { class: 'plain', id: 'clone-list' }, repositories.map(item => {
      const { local } = item;
      const here = Boolean(local);
      const button = h('button', { type: 'button', disabled: here, dataset: { repository: item.repositoryId } }, here ? t('clone.here') : t('clone.copy'));
      button.addEventListener('click', () => void clone(item, button, body, box));
      return h('li', {}, h('div', {}, h('strong', {}, item.name || item.kbId || item.repositoryId)), button);
    })));
  };
  await list();
}

async function clone(item, button, body, box) {
  for (const other of body.querySelectorAll('button')) other.disabled = true;
  button.textContent = t('clone.copying');
  let id;
  try {
    id = (await app.core.call('repo.clone', { repositoryId: item.repositoryId }))?.id;
  } catch (error) {
    body.append(h('p', { class: 'error', role: 'alert' }, describe(error).text));
    for (const other of body.querySelectorAll('button[data-repository]')) other.disabled = false;
    button.textContent = t('clone.copy');
    return;
  }
  box.close();
  await app.refreshRepos();
  await app.showKb(id);
}
