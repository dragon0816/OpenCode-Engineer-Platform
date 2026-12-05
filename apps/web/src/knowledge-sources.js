import { errorText, request } from './api.js';
import { formatDate, getLocale, LocalizedError, message, optionText, setText } from './i18n.js';

const endpoint = '/api/knowledge/sources';
const kinds = {
  local: message('kbSources.kind-local'),
  sharepoint: message('kbSources.sharepoint'),
  git: message('kbSources.git'),
  service: message('kbSources.service'),
};
const issues = {
  'invalid-input': message('kbSources.invalid-input'),
  'invalid-folder': message('kbSources.invalid-folder'),
  'placeholder': message('kbSources.placeholder'),
  'incomplete': message('kbSources.incomplete'),
  'changed': message('kbSources.changed'),
  'identity-changed': message('kbSources.identity-changed'),
  'busy': message('kbSources.busy'),
  'edition-required': message('kbSources.edition-required'),
  'git-remote': message('kbSources.git-remote'),
  'git-credentials': message('kbSources.git-credentials'),
  'git-branch': message('kbSources.git-branch'),
  'git-message': message('kbSources.git-message'),
  'git-remote-not-empty': message('kbSources.git-remote-not-empty'),
  'git-dirty': message('kbSources.git-dirty'),
  'git-diverged': message('kbSources.git-diverged'),
  'git-merge-conflict': message('kbSources.git-merge-conflict'),
  'git-no-merge': message('kbSources.git-no-merge'),
  'git-no-commit': message('kbSources.git-no-commit'),
  'git-no-changes': message('kbSources.git-no-changes'),
  'git-invalid-tree': message('kbSources.git-invalid-tree'),
  'git-push-unknown': message('kbSources.git-push-unknown'),
  'git-missing': message('kbSources.git-missing'),
  'git-offline': message('kbSources.git-offline'),
  'git-auth': message('kbSources.git-auth'),
  'git-rejected': message('kbSources.git-rejected'),
  'git-not-found': message('kbSources.git-not-found'),
  'git-cancelled': message('kbSources.git-cancelled'),
  'git-timeout': message('kbSources.git-timeout'),
  'git-failed': message('kbSources.git-failed'),
  'knowledge-package-sensitive': message('kbSources.knowledge-package-sensitive'),
  'knowledge-import-changed': message('kbSources.knowledge-import-changed'),
};

export function sourceResult(result) {
  const file = result?.file ?? '';
  if (result?.issue === 'conflict-copy') throw new LocalizedError(message('kbSources.conflict-copy', { file }));
  if (result?.issue === 'git-secret') throw new LocalizedError(message('kbSources.git-secret', { file }));
  if (result?.issue) {
    throw new LocalizedError(Object.hasOwn(issues, result.issue) ? issues[result.issue] : message('kbSources.operation-failed'));
  }
  return result;
}

function node(tag, value) {
  const el = document.createElement(tag);
  if (value !== undefined) setText(el, value);
  return el;
}

function button(caption, handler) {
  const el = node('button', caption);
  el.type = 'button';
  el.addEventListener('click', handler);
  return el;
}

function label(caption, control) {
  const wrapper = node('label');
  wrapper.append(node('span', caption), control);
  return wrapper;
}

function input(name, maxLength = 2048) {
  return Object.assign(node('input'), { name, maxLength, autocomplete: 'off', spellcheck: false });
}

function status() {
  const el = node('p');
  el.setAttribute('role', 'status');
  return el;
}

export function sourceStop(id) {
  let operation;
  const stop = button(message('kbSources.stop'), () => {
    stop.disabled = true;
    operation?.abort();
  });
  stop.id = id;
  stop.hidden = true;
  return { button: stop, async run(action) {
    operation = new AbortController();
    stop.hidden = stop.disabled = false;
    try { return await action(operation.signal); }
    catch (error) {
      if (operation.signal.aborted) throw new LocalizedError(issues['git-cancelled']);
      throw error;
    } finally {
      operation = undefined;
      stop.hidden = true;
    }
  } };
}

export function sourcePicker(id, choose, { importing = false, changed = () => {} } = {}) {
  const container = node('fieldset');
  container.id = id;
  container.className = 'kb-source-fields';
  const kind = node('select');
  kind.name = 'kind';
  kind.append(...Object.entries(kinds).map(([value, caption]) => optionText(caption, value)));
  const path = input('path');
  const library = input('library', 200);
  const remote = input('remote');
  const branch = input('branch', 240);
  const user = input('username', 200);
  const secret = input('token', 2560);
  secret.type = 'password';
  secret.autocomplete = 'new-password';
  const mode = node('select');
  mode.name = 'mode';
  mode.append(optionText(message('kbSources.init'), 'init'), optionText(message('kbSources.clone'), 'clone'));
  const pathFields = node('div');
  const libraryField = label(message('kbSources.library'), library);
  const actions = node('div');
  actions.className = 'knowledge-pager';
  const feedback = status();
  async function pick(value) {
    setText(feedback, message('kbSources.working'));
    try {
      const result = await choose(value, getLocale());
      if (result.path) {
        path.value = result.path;
        changed();
      }
      setText(feedback, '');
    } catch (error) { setText(feedback, errorText(error)); }
  }
  const pickFile = button(message('kbSources.pick-file'), () => void pick('file'));
  actions.append(button(message('kbSources.pick-folder'), () => void pick('folder')), pickFile);
  pathFields.append(label(message('kbSources.path'), path), libraryField, actions);
  const git = node('div');
  const credentials = node('details');
  credentials.append(node('summary', message('kbSources.credentials')), label(message('kbSources.username'), user), label(message('kbSources.token'), secret));
  const sshHelp = node('details');
  sshHelp.append(node('summary', message('kbSources.ssh-help-title')), node('p', message('kbSources.ssh-help')));
  if (!importing) git.append(label(message('kbSources.git-mode'), mode));
  git.append(label(message('kbSources.remote'), remote), label(message('kbSources.branch'), branch), credentials, sshHelp);
  const unavailable = node('p', message('kbSources.coming-soon'));
  container.append(node('legend', message('kbSources.source')), label(message('kbSources.source-type'), kind), pathFields, git, unavailable, feedback);
  function draw() {
    pathFields.hidden = !['local', 'sharepoint'].includes(kind.value);
    libraryField.hidden = kind.value !== 'sharepoint';
    pickFile.hidden = !importing && kind.value !== 'sharepoint';
    git.hidden = kind.value !== 'git';
    unavailable.hidden = kind.value !== 'service';
    changed();
  }
  kind.addEventListener('change', draw);
  container.addEventListener('input', changed);
  const usable = () => kind.value === 'git' ? (importing || mode.value === 'clone' ? Boolean(remote.value.trim()) : true) :
    kind.value === 'local' ? Boolean(path.value.trim()) : kind.value === 'sharepoint' && Boolean(path.value.trim() && library.value.trim());
  const read = () => kind.value === 'git' ? { kind: kind.value, mode: mode.value, remote: remote.value.trim(), branch: branch.value.trim(),
    username: user.value.trim(), token: secret.value } : { kind: kind.value, path: path.value.trim(), library: library.value.trim() };
  pathFields.hidden = false;
  libraryField.hidden = true;
  pickFile.hidden = !importing;
  git.hidden = unavailable.hidden = true;
  return { container, usable, read, clearSecret: () => { secret.value = ''; },
    needsTitle: () => kind.value === 'local' || kind.value === 'git' && mode.value === 'init' };
}

export function bindSourceAuthor(api, signal) {
  const panel = node('section');
  panel.id = 'kb-source-author';
  panel.className = 'kb-source-fields';
  panel.hidden = true;
  const heading = node('h3', message('kbSources.bound-source'));
  const where = node('p');
  const feedback = status();
  const gitScope = node('fieldset');
  gitScope.id = 'kb-source-git';
  gitScope.hidden = true;
  const details = node('p');
  const checkout = node('p');
  checkout.dataset.uiContent = '';
  const changedFiles = node('pre');
  const comparison = node('details');
  comparison.hidden = true;
  const branches = node('select');
  const newBranch = input('new-branch', 240);
  const commitMessage = input('commit-message', 2000);
  const controls = node('div');
  controls.className = 'knowledge-pager';
  let vault, revision, current, busy;
  const save = button(message('kbSources.save-edition'), () => void run('save', { revision: revision ?? current?.revision }));
  save.id = 'kb-source-save';
  const commit = button(message('kbSources.commit'), () => void run('commit', { message: commitMessage.value }));
  const pull = button(message('kbSources.pull'), () => void run('pull'));
  const push = button(message('kbSources.push'), () => void run('push'));
  const merge = button(message('kbSources.merge'), () => void run('merge'));
  const abort = button(message('kbSources.abort-merge'), () => void run('abort'));
  const create = button(message('kbSources.create-branch'), () => void run('branch', { branch: newBranch.value.trim(), create: true }));
  const swap = button(message('kbSources.switch-branch'), () => void run('branch', { branch: branches.value }));
  const refresh = button(message('kbSources.refresh'), () => void run('status'));
  const operation = sourceStop('kb-git-stop');
  for (const [key, el] of Object.entries({ commit, pull, push, merge, abort, create, swap, refresh })) el.id = 'kb-git-' + key;
  controls.append(commit, pull, push, merge, abort, refresh, operation.button);
  gitScope.append(node('legend', message('kbSources.git')), details, checkout, changedFiles, label(message('kbSources.commit-message'), commitMessage), controls,
    label(message('kbSources.branches'), branches), swap, label(message('kbSources.new-branch'), newBranch), create, comparison);
  panel.append(heading, where, save, gitScope, feedback);

  function draw() {
    const git = current?.git;
    panel.hidden = !current;
    gitScope.hidden = !git;
    save.disabled = busy || !(revision ?? current?.revision) || Boolean(git?.merging);
    if (!current) return;
    const { binding } = current;
    setText(where, binding.path ?? binding.remote ?? message('kbSources.local-repository'));
    if (!git) return;
    const fields = { branch: git.branch, commit: git.commit?.slice(0, 12) ?? '' };
    setText(details, git.merging ? message('kbSources.merging', fields) : git.dirty ?
      message('kbSources.dirty', fields) : message('kbSources.clean', fields));
    setText(checkout, git.worktree);
    changedFiles.textContent = git.files.map(line => line.replace(/[\x00-\x1f\x7f]/g, ' ')).join('\n');
    changedFiles.hidden = !git.files.length;
    const selected = branches.value;
    branches.replaceChildren(...git.branches.map(name => optionText(name, name)));
    branches.value = git.branches.includes(selected) ? selected : git.branch;
    commit.disabled = busy || (!git.dirty && !git.merging) || !commitMessage.value.trim();
    pull.disabled = push.disabled = merge.disabled = busy || git.dirty || git.merging || !git.remote;
    push.disabled ||= !git.commit;
    create.disabled = busy || git.dirty || git.merging || !git.commit || !newBranch.value.trim();
    swap.disabled = busy || git.dirty || git.merging || branches.value === git.branch;
    abort.disabled = busy || !git.merging;
    refresh.disabled = busy;
  }
  for (const [el, event] of [[commitMessage, 'input'], [newBranch, 'input'], [branches, 'change']]) el.addEventListener(event, draw);

  async function run(action, params) {
    const target = vault;
    if (!target || busy) return;
    busy = true;
    draw();
    if (action !== 'status') setText(feedback, message('kbSources.working'));
    try {
      const call = stop => api.call('bi.source', { vault: target, action, ...params }, stop);
      const result = ['pull', 'push', 'merge'].includes(action) ? await operation.run(call) : await call();
      if (target !== vault || signal.aborted) return;
      comparison.hidden = !result?.comparison;
      if (result?.comparison) {
        const changes = result.comparison;
        comparison.replaceChildren(node('summary', message('kbSources.branch-comparison', changes)),
          node('p', message('kbSources.local-changes')), node('pre', changes.local.join('\n')),
          node('p', message('kbSources.remote-changes')), node('pre', changes.remote.join('\n')));
        comparison.open = true;
      }
      sourceResult(result);
      current = result;
      if (action === 'commit') commitMessage.value = '';
      setText(feedback, action === 'status' ? '' : action === 'save' ? message('kbSources.saved') : message('kbSources.done'));
    } catch (error) { if (target === vault && !signal.aborted) setText(feedback, errorText(error)); }
    finally {
      busy = false;
      draw();
      if (vault !== target && !signal.aborted) void run('status');
    }
  }
  return { panel, update(target, edition) {
    revision = edition;
    if (target !== vault) {
      vault = target;
      current = undefined;
      comparison.hidden = true;
      void run('status');
    }
    draw();
  } };
}

export function bindSourceImport(refreshVaults) {
  const form = node('form');
  form.id = 'kb-source-import';
  const picker = sourcePicker('kb-import-source', (kind, locale) => request(endpoint, { data: { action: 'pick', kind, locale } }),
    { importing: true, changed: () => { submit.disabled = !picker.usable(); } });
  const submit = node('button', message('kbSources.import'));
  submit.type = 'submit';
  submit.disabled = true;
  const feedback = status();
  const separate = button(message('kbSources.import-separate'), () => void install(true));
  separate.hidden = true;
  const operation = sourceStop('kb-import-stop');
  let busy = false;
  form.append(picker.container, submit, separate, operation.button, feedback);
  async function install(asSeparate = false) {
    if (submit.disabled || busy) return;
    busy = picker.container.disabled = submit.disabled = true;
    setText(feedback, message('kbSources.working'));
    separate.hidden = true;
    try {
      const data = { ...picker.read(), separate: asSeparate };
      const call = signal => request(endpoint, { data, signal });
      const result = data.kind === 'git' ? await operation.run(call) : await call();
      separate.hidden = !['identity-changed', 'knowledge-import-changed'].includes(result.issue);
      sourceResult(result);
      await refreshVaults(result.id);
      setText(feedback, message('kbSources.imported'));
    } catch (error) { setText(feedback, errorText(error)); }
    finally {
      picker.clearSecret();
      busy = picker.container.disabled = false;
      submit.disabled = !picker.usable();
      submit.focus();
    }
  }
  form.addEventListener('submit', event => {
    event.preventDefault();
    void install();
  });
  const disclosure = node('details');
  disclosure.append(node('summary', message('kbSources.import')), form);
  return disclosure;
}

export function importProvenance(vault, refreshVaults) {
  const receipt = vault.sourceProvenance;
  const panel = node('section');
  panel.id = 'kb-source-provenance';
  const details = node('dl');
  const locator = receipt.library ? receipt.library + ' · ' + receipt.path : receipt.path ?? receipt.remote;
  for (const [term, value] of [[message('kbSources.imported-from'), locator], [message('kbSources.imported-at'), formatDate(receipt.importedAt)],
    [message('kbSources.imported-revision'), [receipt.branch, receipt.commit?.slice(0, 12) ?? receipt.digest.slice(0, 12)].filter(Boolean).join(' · ')]]) {
    details.append(node('dt', term), node('dd', value));
  }
  const feedback = status();
  const operation = sourceStop('kb-reimport-stop');
  const retry = button(message('kbSources.reimport'), () => void reimport());
  const relocate = button(message('kbSources.relocate'), async () => {
    const kind = /\.oepkb$/i.test(receipt.path) ? 'file' : 'folder';
    try {
      const { path } = await request(endpoint, { data: { action: 'pick', kind, locale: getLocale() } });
      if (path) await reimport(path);
    } catch (error) { setText(feedback, errorText(error)); }
  });
  async function reimport(path) {
    retry.disabled = true;
    relocate.disabled = true;
    setText(feedback, message('kbSources.working'));
    try {
      const call = signal => request(endpoint, { data: { vault: vault.id, path }, signal });
      const result = sourceResult(receipt.kind === 'git' ? await operation.run(call) : await call());
      await refreshVaults(result.id);
      document.querySelector('#kb-source-provenance button')?.focus();
      setText(document.querySelector('#kb-source-provenance [role=status]') ?? feedback, message('kbSources.imported'));
    } catch (error) { setText(feedback, errorText(error)); }
    finally { retry.disabled = relocate.disabled = false; }
  }
  const actions = node('div');
  actions.className = 'knowledge-pager';
  actions.append(retry);
  if (receipt.path) actions.append(relocate);
  actions.append(operation.button);
  panel.append(details, actions, feedback);
  return panel;
}
