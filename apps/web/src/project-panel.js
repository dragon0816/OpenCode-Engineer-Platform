import { errorText, request, serverText } from './api.js';
import { delegationStatusText } from './delegations.js';
import { formatDate, formatNumber, getLocale, message, optionText, setAttribute, setText } from './i18n.js';
import { renderProjectDiff } from './project-diff.js';
import { providerLogo } from './provider-logos.js';

const providers = {
  gateway: { name: message('projectPanel.provider.gateway'), initial: 'G' },
  codex_cli: { name: message('projectPanel.provider.codex') },
  claude_code: { name: message('projectPanel.provider.claude') },
  cursor_agent: { name: message('projectPanel.provider.cursor') },
  gemini_cli: { name: message('projectPanel.provider.gemini') },
  antigravity_cli: { name: message('projectPanel.provider.antigravity'), initial: 'A' },
  copilot_cli: { name: message('projectPanel.provider.copilot'), initial: 'C' },
};
const counts = ({ added, removed }) => ({ added: formatNumber(added), removed: formatNumber(removed) });
const gitRequest = (entry, data, signal) => request(`/api/agents/${entry.id}/project-git`,
  { data: { revision: entry.projectFolder.revision, ...data }, signal });

export function bindProjectPanel({ node, action, openChanges, openRun }) {
  const toggle = document.getElementById('project-panel-toggle');
  const panel = document.getElementById('project-panel');
  const close = document.getElementById('project-panel-close');
  const host = document.getElementById('project-panel-host');
  const git = document.getElementById('project-panel-git');
  const status = document.getElementById('project-panel-git-status');
  const lineage = document.getElementById('project-panel-lineage');
  let project;
  let view;

  function dismiss(restore = true) {
    if (!view) return;
    view.resumedCancel?.remove();
    clearTimeout(view.gitPoll);
    view.abort.abort();
    view.events.close();
    clearInterval(view.clock);
    view = undefined;
    if (panel.open) panel.close();
    toggle.setAttribute('aria-expanded', 'false');
    if (restore && !toggle.hidden) toggle.focus();
  }

  // Open under the title-row button, right edges aligned, clamped inside the window. With too little room
  // below the button (a short window), fall back to the stylesheet's top-right placement.
  function place() {
    const gap = 8;
    const button = toggle.getBoundingClientRect();
    const width = document.documentElement.clientWidth;
    const below = window.innerHeight - button.bottom - gap;
    if (toggle.hidden || !button.width || below < Math.min(320, window.innerHeight / 2)) {
      panel.style.removeProperty('--project-panel-top');
      panel.style.removeProperty('--project-panel-end');
      return;
    }
    const end = Math.min(Math.max(gap, width - button.right), Math.max(gap, width - panel.offsetWidth - gap));
    panel.style.setProperty('--project-panel-top', Math.round(button.bottom + gap) + 'px');
    panel.style.setProperty('--project-panel-end', Math.round(end) + 'px');
  }
  window.addEventListener('resize', () => { if (panel.open) place(); });

  function setStatus(text) {
    setText(status, text);
    status.hidden = !text;
  }

  function row(...children) {
    const row = node('div', undefined, 'project-panel-row');
    row.append(...children);
    return row;
  }

  function detailText(item) {
    const state = delegationStatusText(item.status);
    if (item.finishedAt !== null) return message('projectPanel.finished', { state, time: formatDate(item.finishedAt) });
    if (item.startedAt === null) return state;
    return message('projectPanel.elapsed', { state, time: () => {
      const seconds = Math.floor(Math.max(0, Date.now() - item.startedAt) / 1000);
      const format = new Intl.NumberFormat(getLocale(), { minimumIntegerDigits: 2 });
      return [format.format(Math.floor(seconds / 60)), format.format(seconds % 60)].join(':');
    } });
  }

  function drawLineage(state, runs) {
    const signature = JSON.stringify(runs);
    if (signature === state.lineageSignature) return;
    state.lineageSignature = signature;
    const previous = lineage.querySelector('details');
    const focused = lineage.contains(document.activeElement) && document.activeElement;
    const list = (items) => {
      const list = node('ul', undefined, 'project-lineage');
      for (const item of items) {
        const provider = Object.hasOwn(providers, item.provider) ? providers[item.provider] : providers.gateway;
        const button = action('', () => {
          dismiss();
          openRun(item, toggle);
        });
        button.dataset.lineageRun = item.id;
        const brand = node('span', undefined, 'project-lineage-provider');
        const logo = providerLogo(item.provider) ?? node('span', provider.initial, 'project-lineage-mark');
        logo.setAttribute('aria-hidden', 'true');
        brand.append(logo, node('span', provider.name));
        const title = node('strong', item.title || message('projectPanel.untitled'));
        title.toggleAttribute('data-ui-content', Boolean(item.title));
        const status = node('small', detailText(item));
        if (item.status === 'running' && item.startedAt !== null) state.timers.push([status, item]);
        button.append(brand, title, status);
        const li = node('li');
        li.append(button);
        list.append(li);
      }
      return list;
    };
    state.timers = [];
    const finished = runs.filter(item => item.finishedAt !== null);
    const recent = [...runs.filter(item => item.finishedAt === null), ...finished.slice(0, 3)];
    const older = finished.slice(3);
    lineage.replaceChildren(recent.length ? list(recent) : node('p', message('projectPanel.no-runs')));
    if (older.length) {
      const expander = node('details');
      expander.open = Boolean(previous?.open);
      expander.append(node('summary', message('projectPanel.previous', { count: formatNumber(older.length) })), list(older));
      lineage.append(expander);
    }
    if (focused) {
      const target = focused.dataset.lineageRun && lineage.querySelector(`[data-lineage-run="${CSS.escape(focused.dataset.lineageRun)}"]`);
      (target?.checkVisibility() ? target : lineage.querySelector('summary') ?? close).focus({ preventScroll: true });
    }
  }

  async function loadLineage(state) {
    if (state.loadingLineage) { state.lineageChanged = true; return; }
    state.loadingLineage = true;
    try {
      const { runs } = await request(state.path + '/project-lineage', { signal: state.abort.signal });
      if (view === state) drawLineage(state, runs);
    } catch (error) {
      if (view === state) {
        state.lineageSignature = undefined;
        state.timers = [];
        setText(lineage, errorText(error));
      }
    } finally {
      state.loadingLineage = false;
      if (state.lineageChanged && view === state) { state.lineageChanged = false; void loadLineage(state); }
    }
  }

  async function loadHost(state) {
    try {
      const info = await request(state.path + '/project-host', { signal: state.abort.signal });
      if (view !== state) return;
      const hostName = node('strong', info.computerName);
      hostName.setAttribute('data-ui-content', '');
      const hostStatus = node('small');
      hostStatus.setAttribute('role', 'status');
      host.replaceChildren(row(hostName, node('span', info.kind === 'local' ? message('projectPanel.this-pc') : info.label)));
      if (info.canOpenFolder) {
        const open = action(message('projectPanel.explorer'), async () => {
          open.disabled = true;
          try {
            await request(state.path + '/project-host/open', { data: { revision: state.entry.projectFolder.revision }, signal: state.abort.signal });
            if (view === state) setText(hostStatus, message('projectPanel.folder-opened'));
          } catch (error) { if (view === state) setText(hostStatus, errorText(error)); }
          finally { open.disabled = false; }
        });
        host.append(row(open, hostStatus));
      }
    } catch (error) { if (view === state) setText(host, errorText(error)); }
  }

  function gitForm(key, inputLabel, submitLabel, onSubmit, options = {}) {
    const form = node('form', undefined, 'project-panel-form');
    const field = node('label', inputLabel);
    const input = node(options.multiline ? 'textarea' : 'input');
    input.required = true;
    input.maxLength = options.multiline ? 4000 : 255;
    input.value = options.value ?? '';
    if (options.multiline) input.rows = 2;
    field.append(input);
    const submit = node('button', submitLabel);
    submit.type = 'submit';
    form.append(field, submit);
    form.addEventListener('submit', event => { event.preventDefault(); onSubmit(input.value); });
    const details = node('details');
    details.dataset.projectForm = key;
    if (options.staging) {
      const files = node('ul', undefined, 'project-panel-stage-files');
      for (const path of options.staging) {
        const item = node('li', path);
        item.setAttribute('data-ui-content', '');
        files.append(item);
      }
      form.prepend(node('strong', message('projectPanel.stage-files')), files);
      if (options.staging.some(path => /(?:^|\/)(?:\.env(?:\.|$)|id_rsa[^/]*$|\.npmrc$|credentials\.json$)|\.(?:pem|key|p12|pfx)$/i.test(path))) {
        form.prepend(node('p', message('projectPanel.stage-secrets')));
      }
    }
    details.append(node('summary', submitLabel), form);
    return details;
  }

  function dirtyChoices(state, operations, input, blocked) {
    const choices = node('div', undefined, 'project-panel-dirty');
    choices.append(node('p', blocked ? message('projectPanel.dirty-blocked') : message('projectPanel.dirty')));
    const cancel = action(message('ui.cancel'), () => {
      choices.remove();
      operations.hidden = false;
      const selector = operations.querySelector('select');
      selector.value = state.gitInfo.localBranches.find(branch => branch.name === state.gitInfo.branch)?.ref ?? '';
      selector.dispatchEvent(new Event('change'));
      setStatus();
      selector.focus();
    });
    const stash = action(message('projectPanel.stash'), () => void mutate(state, { ...input, dirty: 'stash' }));
    const carry = action(message('projectPanel.carry'), () => void mutate(state, { ...input, dirty: 'carry' }));
    choices.append(blocked ? row(stash, cancel) : row(carry, stash, cancel));
    operations.hidden = true;
    git.querySelector('.project-panel-dirty')?.remove();
    operations.after(choices);
    cancel.focus();
  }

  function drawGit(state, info) {
    state.gitInfo = info;
    git.replaceChildren();
    const write = state.entry.projectFolder.access === 'write';
    if (!write) git.append(node('p', message('projectPanel.read-only')));
    if (!info.repository) {
      git.append(node('p', message('projectPanel.not-repo')));
      if (info.nested) git.append(node('p', message('projectPanel.nested-warning')));
      if (write) git.append(row(action(info.nested ? message('projectPanel.initialize-nested') : message('projectPanel.initialize'),
        () => void mutate(state, { action: 'init', ...(info.nested && { nested: true }) }))));
      return;
    }
    const selector = node('select');
    const selected = info.localBranches.find(branch => branch.name === info.branch);
    if (!selected) {
      const placeholder = optionText(info.branch || message('projectPanel.detached'), '');
      placeholder.disabled = true;
      selector.append(placeholder);
    }
    for (const [group, entries] of [[message('projectPanel.local-branches'), info.localBranches],
      [message('projectPanel.remote-branches'), info.remoteBranches]]) {
      if (!entries.length) continue;
      const options = node('optgroup');
      setAttribute(options, 'label', group);
      for (const branch of entries) {
        const option = optionText(branch.remote ? branch.remote + '/' + branch.name : branch.name, branch.ref);
        option.disabled = Boolean(branch.remote && info.localBranches.some(local => local.name === branch.name));
        options.append(option);
      }
      selector.append(options);
    }
    selector.value = selected?.ref ?? '';
    const branchLabel = node('label', message('projectPanel.branch'));
    branchLabel.append(selector);
    const branchSwitch = action(message('projectPanel.switch'), () => startSwitch({ action: 'switch', ref: selector.value }));
    const updateSwitch = () => { branchSwitch.disabled = !write || !selector.value || selector.value === selected?.ref; };
    selector.addEventListener('change', updateSwitch);
    updateSwitch();
    const branchOps = node('div', undefined, 'project-panel-branches');
    function startSwitch(input) {
      if (info.dirty) dirtyChoices(state, branchOps, input, false);
      else void mutate(state, input);
    }
    branchOps.append(row(branchLabel, branchSwitch));
    if (write) branchOps.append(gitForm('create', message('projectPanel.branch-name'), message('projectPanel.create'),
      name => startSwitch({ action: 'create', name })));
    git.append(branchOps);

    const changes = (base, summary, ref) => action(summary, () => {
      dismiss();
      openChanges(state.entry, base, ref, toggle);
    });
    const comparisons = row(changes('head', message('projectPanel.working-changes', counts(info.working))));
    if (info.comparison) {
      const { ref } = info.comparison;
      comparisons.append(changes('comparison', message('projectPanel.relative-changes', { ref, ...counts(info.comparison) }), ref));
    }
    git.append(comparisons);
    if (info.upstream) git.append(node('p', info.ahead === undefined ? message('projectPanel.upstream', { ref: info.upstream }) :
      message('projectPanel.divergence', { ref: info.upstream, ahead: formatNumber(info.ahead), behind: formatNumber(info.behind) })));
    else git.append(node('p', info.hasRemote ? message('projectPanel.no-upstream') : message('projectPanel.no-remote')));
    if (!write) return;
    const push = action(message('projectPanel.push'), () => void mutate(state, { action: 'push' }));
    const pull = action(message('projectPanel.pull'), () => void mutate(state, { action: 'pull' }));
    push.disabled = !info.branch || !info.hasRemote || !info.head;
    pull.disabled = !info.branch || !info.upstream;
    git.append(row(push, pull));
    if (info.staging.files.length && info.branch && info.hasRemote) git.append(gitForm('commit', message('projectPanel.commit-message'), message('projectPanel.commit-push'),
      message => void mutate(state, { action: 'commit-push', message, staging: info.staging.digest }),
      { multiline: true, value: state.commitMessage, staging: info.staging.files }));
  }

  async function loadGit(state) {
    try {
      const info = await gitRequest(state.entry, { action: 'status' }, state.abort.signal);
      if (view !== state) return;
      if (info.operationId) {
        const changed = state.resumedOperation !== info.operationId;
        if (changed) {
          state.resumedCancel?.remove();
          state.resumedOperation = info.operationId;
          state.resumedCancel = cancelControl(state, info.operationId);
          git.replaceChildren();
          git.disabled = true;
          git.setAttribute('aria-busy', 'true');
        }
        if (changed || state.gitPollFailed) setStatus(message('projectPanel.working'));
        state.gitPollFailed = false;
        state.gitPoll = setTimeout(() => void loadGit(state), 750);
        return;
      }
      if (state.resumedCancel) {
        const focused = document.activeElement === state.resumedCancel;
        state.resumedCancel.remove();
        state.resumedCancel = state.resumedOperation = undefined;
        git.disabled = false;
        git.removeAttribute('aria-busy');
        setStatus();
        if (focused) close.focus();
      }
      drawGit(state, info);
    } catch (error) {
      if (view === state) {
        git.replaceChildren();
        setStatus(errorText(error));
        if (state.resumedOperation) {
          state.gitPollFailed = true;
          state.gitPoll = setTimeout(() => void loadGit(state), 750);
        }
      }
    }
  }

  function cancelControl(state, operationId) {
    const cancel = action(message('projectPanel.cancel-git'), async () => {
      cancel.disabled = true;
      try { await gitRequest(state.entry, { action: 'cancel', operationId }, state.abort.signal); }
      catch (error) {
        if (view === state && cancel.isConnected) { setStatus(errorText(error)); cancel.disabled = false; }
      }
    });
    cancel.dataset.projectGitCancel = '';
    status.after(cancel);
    return cancel;
  }

  async function mutate(state, input) {
    if (git.disabled) return;
    const focused = git.contains(document.activeElement) && document.activeElement;
    if (input.message !== undefined) state.commitMessage = input.message;
    git.disabled = true;
    git.setAttribute('aria-busy', 'true');
    setStatus(message('projectPanel.working'));
    const operationId = crypto.randomUUID();
    const cancel = cancelControl(state, operationId);
    cancel.focus({ preventScroll: true });
    let dirtyInput;
    try {
      const result = await gitRequest(state.entry, { ...input, operationId }, state.abort.signal);
      if (view !== state) return;
      if (result.committed) state.commitMessage = '';
      const issue = result.issue && serverText(result.issue);
      const notice = result.issue?.code === 'project-git-panel-index-outdated' ? issue :
        result.warning === 'exclude' ? message('projectPanel.exclude-warning') :
        issue ? result.committed ? message('projectPanel.committed-error', { error: issue }) : message('projectPanel.stashed-error', { error: issue }) :
        result.stashed ? message('projectPanel.stashed') : message('projectPanel.done');
      await loadGit(state);
      if (view === state) setStatus(notice);
    } catch (error) {
      if (view !== state) return;
      const code = error.detail?.code;
      const switching = input.action === 'switch' || input.action === 'create';
      if (switching && (code === 'project-git-panel-dirty' || code === 'project-git-panel-blocked' &&
          (state.gitInfo.dirty || input.dirty === 'carry'))) dirtyInput = code;
      if (['project-git-panel-staging-changed', 'project-git-panel-cancelled', 'project-git-panel-nothing'].includes(code)) await loadGit(state);
      if (view !== state) return;
      setStatus(errorText(error));
    } finally {
      cancel.remove();
      if (view === state) {
        git.disabled = false;
        git.removeAttribute('aria-busy');
        if (dirtyInput) dirtyChoices(state, git.querySelector('.project-panel-branches'), input, dirtyInput.endsWith('blocked'));
        else (focused?.isConnected ? focused : status).focus({ preventScroll: true });
      }
    }
  }

  toggle.addEventListener('click', () => {
    if (!project || view) return;
    const path = `/api/agents/${project.id}`;
    const abort = new AbortController();
    const events = new EventSource(path + '/project-lineage/events');
    const state = view = { entry: project, path, abort, events, timers: [] };
    setText(host, message('ui.loading'));
    git.replaceChildren();
    setStatus();
    git.disabled = false;
    git.removeAttribute('aria-busy');
    setText(lineage, message('ui.loading'));
    panel.showModal();
    place();
    toggle.setAttribute('aria-expanded', 'true');
    events.onmessage = () => void loadLineage(state);
    state.clock = setInterval(() => {
      for (const [target, item] of state.timers) setText(target, detailText(item));
    }, 1000);
    void loadHost(state);
    void loadGit(state);
    void loadLineage(state);
  });
  close.addEventListener('click', () => dismiss());
  panel.addEventListener('cancel', event => { event.preventDefault(); dismiss(); });

  return {
    update(entry) {
      if (project?.id !== entry?.id || project?.projectFolder.revision !== entry?.projectFolder.revision) dismiss(false);
      project = entry;
      toggle.hidden = !project;
    },
  };
}

export function renderProjectGitChanges(preview, entry, base, ref, node, action) {
  const body = preview.body;
  const status = node('p', message('ui.loading'));
  status.setAttribute('role', 'status');
  const heading = node('p', base === 'head' ? message('projectPanel.against-head') : message('projectPanel.against-ref', { ref }));
  const list = node('ul', undefined, 'project-changes');
  const diff = node('div');
  body.replaceChildren(heading, status, list, diff);
  const read = data => gitRequest(entry, { base, ...data }, preview.signal);
  let selected;
  void read({ action: 'changes' }).then(({ files }) => {
    if (preview.signal.aborted) return;
    setText(status, files.length ? '' : message('project.no-changes'));
    for (const file of files) {
      const button = action(message('projectPanel.change-file', { path: file.path, ...counts(file) }), async () => {
        selected?.setAttribute('aria-pressed', 'false');
        selected = button;
        selected.setAttribute('aria-pressed', 'true');
        setText(diff, message('ui.loading'));
        try {
          const result = await read({ action: 'diff', path: file.path });
          if (selected === button && !preview.signal.aborted) diff.replaceChildren(renderProjectDiff(file.path, result));
        } catch (error) { if (selected === button && !preview.signal.aborted) setText(diff, errorText(error)); }
      });
      button.setAttribute('aria-pressed', 'false');
      const item = node('li');
      item.append(button);
      list.append(item);
    }
  }).catch(error => { if (!preview.signal.aborted) setText(status, errorText(error)); });
}
