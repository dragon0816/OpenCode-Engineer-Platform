import { errorText, request } from './api.js';
import { getLocale, message, setText, t } from './i18n.js';
import { renderWorkflowFields } from './workflow-form.js';
import { bindSharePlatform } from './share-platform.js';

const find = (id) => document.getElementById(id);
const endpoint = '/api/capabilities/';

function element(tag, content, className) {
  const node = document.createElement(tag);
  if (content !== undefined) setText(node, content);
  if (className) node.className = className;
  return node;
}

function action(label, handler) {
  const button = element('button', label);
  button.type = 'button';
  button.addEventListener('click', handler);
  return button;
}

function replaceList(list, rows, empty) {
  list.replaceChildren(...(rows.length ? rows : [element('li', empty)]));
}

function upload(button, input, send) {
  find(button).addEventListener('click', () => {
    find(input).value = '';
    find(input).click();
  });
  find(input).addEventListener('change', () => {
    const file = find(input).files[0];
    if (file) void send(file);
  });
}

export function bindCapabilityTabs(view, loadMcp, openPanel) {
  const openShare = bindSharePlatform(() => !find('capability-workflows').hidden);
  const tabs = [...find('capability-tabs').querySelectorAll('[role="tab"]')];
  const assistant = find('skill-assistant');
  const skillList = find('skills-list');
  const workflowList = find('workflows-list');
  const knowledgeList = find('published-knowledge-list');
  const states = new Map();
  const sections = {
    skills: { status: 'skills-status', render: renderSkills },
    workflows: { status: 'workflows-status', render: renderWorkflows },
    knowledge: { status: 'published-knowledge-status', render: renderKnowledge },
  };
  const busy = new Set();
  const reads = new Map();
  let selected = 'plugins';
  let connected = false;

  function renderSkills({ skills, assistants, warningLimit }) {
    const current = assistant.value || 'main';
    assistant.replaceChildren(...assistants.map(({ id, name }) => {
      const option = element('option', name);
      option.value = id;
      return option;
    }));
    assistant.value = assistants.some(({ id }) => id === current) ? current : 'main';
    const enabled = skills.filter(({ enabledFor }) => enabledFor.includes(assistant.value));
    find('skills-warning').hidden = enabled.length <= warningLimit;
    replaceList(skillList, skills.map(({ name, description, source, bundled, enabledFor }) => {
      const id = assistant.value;
      const checked = enabledFor.includes(id);
      const row = element('li', undefined, 'plugin-row');
      const info = element('div');
      info.append(element('strong', name), element('span', description),
        element('span', bundled ? message('capabilities.skill-bundled', { source }) : message('capabilities.source', { source })));
      const controls = element('div', undefined, 'plugin-actions');
      const toggle = element('input');
      toggle.type = 'checkbox';
      toggle.checked = checked;
      const label = element('label');
      label.append(toggle, element('span', message('capabilities.skill-enable', { name })));
      toggle.addEventListener('change', () => {
        toggle.checked = checked;
        if (!checked && enabled.length >= warningLimit && !window.confirm(t('capabilities.skill-limit'))) return;
        void mutate('skills', 'enable', { data: { name, assistant: id, enabled: !checked } }, `skill-enable-${name}`);
      });
      toggle.id = `skill-enable-${name}`;
      controls.append(label, action(message('capabilities.uninstall'), () => {
        if (window.confirm(t('capabilities.skill-remove-confirm', { name }))) {
          void mutate('skills', 'remove', { data: { name } }, 'install-skill');
        }
      }));
      row.append(info, controls);
      return row;
    }), message('capabilities.skill-empty'));
  }

  function renderWorkflows(workflows) {
    replaceList(workflowList, workflows.map(({ id, description, parameters, steps }) => {
      const details = element('details');
      details.append(element('summary', id), element('p', description),
        element('h3', message('capabilities.workflow-parameters')), element('pre', JSON.stringify(parameters, null, 2)),
        element('h3', message('capabilities.workflow-steps')), element('pre', JSON.stringify(steps, null, 2)));
      const row = element('li');
      const manage = action(message('capabilities.workflow-manage'), () => void manageWorkflow(id, manage));
      manage.dataset.featureFocus = 'workflow-' + id;
      row.append(details, manage);
      return row;
    }), message('capabilities.workflow-empty'));
  }

  async function manageWorkflow(id, opener, offer) {
    const { body, signal } = openPanel('workflow-' + id + (offer ? '-chat-' + offer.assistant : ''), id, opener);
    if (body.classList.contains('workflow-preview')) return;
    body.classList.add('workflow-preview');
    const send = (operation, data = {}) => request(`${endpoint}workflows/${operation}`, { data: { id, ...data }, signal });
    const status = element('p');
    status.setAttribute('role', 'status');
    const definition = element('textarea');
    definition.rows = 12;
    const definitionLabel = labeledDefinition();
    const input = element('fieldset', undefined, 'workflow-fields');
    const settings = element('fieldset', undefined, 'workflow-fields');
    const checkpoint = element('fieldset', undefined, 'workflow-fields');
    checkpoint.hidden = true;
    let readParameters = () => offer?.prefill ?? {};
    let readSettings = () => ({});
    const chooser = element('select');
    const enabled = element('input');
    enabled.type = 'checkbox';
    const history = element('ol');
    const log = element('ol');
    const output = element('pre');
    const files = element('ul');
    const outputLabel = element('h3', message('capabilities.workflow-outputs'));
    output.hidden = outputLabel.hidden = true;
    const result = element('p');
    result.setAttribute('role', 'status');
    const installed = element('p');
    const catalog = element('details');
    const capabilities = element('ul');
    catalog.append(element('summary', message('capabilities.workflow-support')), capabilities);
    let state;
    let preview;
    let activeRun;
    let taskBusy = false;
    let watcher;
    const stateLabels = {
      draft: message('capabilities.workflow-state-draft'),
      approved: message('capabilities.workflow-state-approved'),
      running: message('capabilities.workflow-state-running'),
      'awaiting-input': message('capabilities.workflow-state-awaiting-input'),
      succeeded: message('capabilities.workflow-state-succeeded'),
      planned: message('capabilities.workflow-state-planned'),
      skipped: message('capabilities.workflow-state-skipped'),
      failed: message('capabilities.workflow-state-failed'),
      cancelled: message('capabilities.workflow-state-cancelled'),
      'timed-out': message('capabilities.workflow-state-timed-out'),
      interrupted: message('capabilities.workflow-state-interrupted'),
    };
    const modeLabels = { preview: message('capabilities.workflow-mode-preview'), run: message('capabilities.workflow-mode-run') };
    const effectLabels = { read: message('capabilities.workflow-effect-read'), write: message('capabilities.workflow-effect-write'),
      stage: message('capabilities.workflow-effect-stage'),
      model: message('capabilities.workflow-effect-model') };
    const labeled = (labelText, control) => {
      const label = element('label');
      label.append(element('span', labelText), control);
      return label;
    };
    const hideWhen = () => {
      save.hidden = state?.approved === true || state?.published === true;
      approve.hidden = state?.approved === true;
      run.hidden = state?.approved !== true;
      permission.hidden = state?.approved !== true;
      cancel.hidden = !activeRun || !['running', 'awaiting-input'].includes(activeRun.status);
      approve.disabled = !preview || taskBusy || Boolean(watcher);
      for (const control of [save, check, dryRun, run, enabled, saveSettings]) control.disabled = !state || taskBusy || Boolean(watcher);
      if (state?.missingSettings?.length) dryRun.disabled = run.disabled = true;
      if (offer) {
        for (const element of [definitionLabel, save, check, dryRun, approve, permission, settings, catalog]) element.hidden = true;
        chooser.disabled = true;
      }
    };
    const work = async fn => {
      if (taskBusy || signal.aborted) return;
      taskBusy = true;
      hideWhen();
      status.replaceChildren();
      try { await fn(); }
      catch (error) { if (!signal.aborted) setText(status, errorText(error)); }
      finally { taskBusy = false; hideWhen(); }
    };
    const putDefinition = async () => {
      if (definition.readOnly) return true;
      let edited;
      try {
        edited = JSON.parse(definition.value);
        const identity = edited?.metadata?.identity;
        if ((typeof identity === 'string' ? identity : `${identity?.namespace}/${identity?.name}@${identity?.version}`) !== id) throw new Error();
      } catch {
        setText(status, message('capabilities.workflow-edit-invalid'));
        return false;
      }
      if (JSON.stringify(edited) === JSON.stringify(state.definition)) return true;
      await request(endpoint + 'workflows/draft', { bytes: new TextEncoder().encode(definition.value), signal });
      await refresh();
      return true;
    };
    const tryRun = (operation) => work(async () => {
      if (!await putDefinition()) return;
      const parameters = readParameters(true);
      if (!parameters) return;
      if (operation === 'run' && !window.confirm(t('capabilities.workflow-run-confirm', { id }))) return;
      const job = await send(operation, { assistant: chooser.value, parameters, ...(offer && { fromChat: true }) });
      preview = undefined;
      showRun(job.id);
    });
    const save = action(message('capabilities.workflow-save-draft'), () => void work(async () => {
      if (await putDefinition()) setText(status, message('capabilities.saved'));
    }));
    const check = action(message('capabilities.workflow-check'), () => void work(async () => {
      if (!await putDefinition()) return;
      await send('check');
      setText(status, message('capabilities.workflow-checked'));
    }));
    const dryRun = action(message('capabilities.workflow-preview'), () => void tryRun('preview'));
    const run = action(message('capabilities.workflow-run'), () => void tryRun('run'));
    const chooseWorkspace = (put, kind) => void work(async () => {
      const selected = await send('workspace', { kind, locale: getLocale() });
      if (!selected) return;
      put(selected.id);
      setText(status, message('capabilities.workflow-workspace-selected', { name: selected.name }));
    });
    const uploadFiles = async (files) => {
      try {
        return await Promise.all(files.map(async file => request('/api/capabilities/workflows/upload', {
          file: { name: file.name, type: 'application/octet-stream', content: await file.arrayBuffer() }, signal,
        })));
      } catch (error) { if (!signal.aborted) setText(status, errorText(error)); }
    };
    const resolveChoices = async (parameters) => {
      try { return await send('choices', { parameters }); }
      catch (error) { if (!signal.aborted) setText(status, errorText(error)); }
    };
    const saveSettings = action(message('capabilities.workflow-save-settings'), () => void work(async () => {
      const values = readSettings();
      await send('settings', { values });
      await refresh();
      setText(status, message('capabilities.saved'));
    }));
    saveSettings.dataset.workflowAction = 'settings';
    const approve = action(message('capabilities.workflow-approve'), () => void work(async () => {
      if (!preview || !window.confirm(t('capabilities.workflow-approve-confirm', { id }))) return;
      const previewID = preview;
      if (!await putDefinition()) return;
      await send('approve', { preview: previewID });
      await refresh();
    }));
    const cancel = action(message('capabilities.workflow-cancel'), () => void work(async () => {
      await send('cancel', { run: activeRun.id });
      showRun(activeRun.id);
    }));
    const permission = labeled(message('capabilities.workflow-enable-chat'), enabled);
    const controls = element('div', undefined, 'plugin-actions');
    check.dataset.workflowAction = 'check';
    dryRun.dataset.workflowAction = 'preview';
    approve.dataset.workflowAction = 'approve';
    run.dataset.workflowAction = 'run';
    installed.dataset.workflowState = '';
    result.dataset.workflowResult = '';
    controls.append(save, check, dryRun, approve, run);
    body.replaceChildren(installed, definitionLabel, catalog,
      settings, input, labeled(message('capabilities.workflow-assistant'), chooser),
      permission, controls, status, element('h3', message('capabilities.workflow-history')), history,
      element('h3', message('capabilities.workflow-log')), result, checkpoint, cancel, log, outputLabel, output, files);

    function labeledDefinition() {
      const label = element('label');
      label.append(element('span', message('capabilities.workflow-definition')), definition);
      return label;
    }

    function refreshPermission() {
      enabled.checked = Boolean(state?.assistants.find(item => item.id === chooser.value)?.enabled);
    }
    enabled.addEventListener('change', () => {
      const next = enabled.checked;
      refreshPermission();
      void work(async () => {
        await send('enable', { assistant: chooser.value, enabled: next });
        await refresh();
      });
    });
    chooser.addEventListener('change', refreshPermission);
    definition.addEventListener('input', () => { preview = undefined; hideWhen(); });

    async function refresh() {
      state = await send('inspect');
      definition.readOnly = state.approved || state.published;
      definition.value = JSON.stringify(state.definition, null, 2);
      const fields = state.fields ?? [];
      const runtimeFields = fields.filter(field => field.scope === 'runtime' && field.channels.includes('web'));
      const staticFields = fields.filter(field => field.scope === 'static');
      readParameters = renderWorkflowFields(input, runtimeFields, readParameters(), chooseWorkspace, uploadFiles, resolveChoices);
      input.prepend(element('legend', message('capabilities.workflow-input')));
      input.hidden = runtimeFields.length === 0;
      readSettings = renderWorkflowFields(settings, staticFields, state.settings, chooseWorkspace, uploadFiles);
      settings.prepend(element('legend', message('capabilities.workflow-settings')));
      settings.append(saveSettings);
      settings.hidden = staticFields.length === 0;
      setText(installed, state.approved ? stateLabels.approved : stateLabels.draft);
      const previous = offer?.assistant ?? (chooser.value || 'main');
      chooser.replaceChildren(...state.assistants.map(item => {
        const option = element('option', item.name);
        option.setAttribute('data-ui-content', '');
        option.value = item.id;
        return option;
      }));
      if (state.assistants.some(item => item.id === previous)) chooser.value = previous;
      refreshPermission();
      capabilities.replaceChildren(...state.catalog.map(({ target, effect, required, optional }) => {
        const item = element('li');
        const code = element('code', target);
        const fields = element('code', [...required, ...optional].join(', '));
        code.setAttribute('data-ui-content', '');
        fields.setAttribute('data-ui-content', '');
        item.append(code, document.createTextNode(' · '), element('span', effectLabels[effect]),
          document.createTextNode(' · '), fields);
        return item;
      }));
      preview = state.history.find(item => item.mode === 'preview' && item.status === 'succeeded' && item.digest === state.digest)?.id;
      renderHistory();
      hideWhen();
    }

    function renderHistory() {
      replaceList(history, state.history.map(item => {
        const row = element('li');
        const open = action(modeLabels[item.mode], () => showRun(item.id));
        const time = element('time', new Date(item.started_at).toLocaleString(getLocale()));
        time.setAttribute('data-ui-content', '');
        row.append(open, document.createTextNode(' · '), element('span', stateLabels[item.status]), document.createTextNode(' · '), time);
        return row;
      }), message('capabilities.workflow-no-history'));
    }

    function showRun(runID) {
      const token = Symbol();
      watcher = token;
      hideWhen();
      const update = async () => {
        if (signal.aborted || watcher !== token) return;
        try {
          const job = await send('status', { run: runID });
          if (signal.aborted || watcher !== token) return;
          activeRun = job;
          checkpoint.hidden = job.status !== 'awaiting-input';
          if (job.checkpoint) {
            const { fields, title, proposal, summary, id: prompt } = job.checkpoint;
            const readAnswer = renderWorkflowFields(checkpoint, fields, {}, chooseWorkspace, uploadFiles);
            const headline = element('legend', title);
            headline.setAttribute('data-ui-content', '');
            const resume = action(message('capabilities.workflow-resume'), () => void work(async () => {
              const parameters = readAnswer(true);
              if (!parameters) return;
              await send('resume', { run: job.id, prompt, parameters, ...(offer && { fromChat: true }) });
              showRun(job.id);
            }));
            resume.dataset.workflowAction = 'resume';
            checkpoint.prepend(headline);
            if (summary) {
              const details = element('pre', JSON.stringify(summary, null, 2));
              details.dataset.uiContent = '';
              details.dataset.workflowSummary = '';
              checkpoint.append(details);
            }
            if (proposal && job.mode === 'run') {
              const openReview = action(message('capabilities.workflow-open-review'), () => document.getElementById('open-review').click());
              checkpoint.append(openReview);
            }
            checkpoint.append(resume);
          }
          result.dataset.workflowResult = job.status;
          setText(result, stateLabels[job.status]);
          if (job.error) result.append(document.createTextNode(' · '), element('span', message('server.' + job.error)));
          log.replaceChildren(...job.log.map(item => {
            const line = element('li');
            const target = element('code', item.target);
            target.setAttribute('data-ui-content', '');
            line.append(element('span', message('capabilities.workflow-step', { step: item.step })),
              document.createTextNode(' · '), target, document.createTextNode(' · '),
              element('span', stateLabels[item.state]));
            return line;
          }));
          output.hidden = outputLabel.hidden = job.outputs === undefined;
          output.textContent = job.outputs === undefined ? '' : JSON.stringify(job.outputs, null, 2);
          const availableFiles = job.status === 'succeeded' && job.mode === 'run' ? job.log.flatMap(item => item.files ?? []) : [];
          files.replaceChildren(...availableFiles.map(({ name }) => {
            const anchor = element('a', name);
            anchor.setAttribute('data-ui-content', '');
            anchor.href = `${endpoint}workflows/files/${job.id}/${encodeURIComponent(name)}`;
            anchor.download = name;
            const row = element('li');
            row.append(anchor);
            return row;
          }));
          if (job.status === 'running') {
            hideWhen();
            setTimeout(update, 350);
            return;
          }
          const data = await send('inspect');
          if (watcher !== token || signal.aborted) return;
          watcher = undefined;
          state = { ...state, history: data.history };
          if (job.status === 'succeeded' && job.mode === 'preview' && job.digest === state.digest &&
              definition.value === JSON.stringify(state.definition, null, 2)) preview = job.id;
          renderHistory();
        } catch (error) {
          if (!signal.aborted && watcher === token) { watcher = undefined; setText(status, errorText(error)); }
        } finally { hideWhen(); }
      };
      void update();
    }

    hideWhen();
    await work(refresh);
  }

  function createFromSop(opener) {
    const { body, signal } = openPanel('workflow-sop', message('capabilities.workflow-from-sop'), opener);
    if (body.classList.contains('workflow-preview')) return;
    body.classList.add('workflow-preview');
    const text = element('textarea');
    text.rows = 12;
    const file = element('input');
    file.type = 'file';
    file.accept = '.txt,.md,.markdown,.pdf,.png,.jpg,.jpeg';
    const label = (labelText, control) => {
      const wrapper = element('label');
      wrapper.append(element('span', labelText), control);
      return wrapper;
    };
    const status = element('p');
    status.setAttribute('role', 'status');
    const generate = action(message('capabilities.workflow-sop-generate'), async () => {
      const source = file.files[0];
      const pasted = text.value.trim();
      if (Boolean(source) === Boolean(pasted)) { setText(status, message('capabilities.workflow-sop-pick-one')); return; }
      if (!window.confirm(t('capabilities.workflow-sop-consent'))) return;
      generate.disabled = true;
      setText(status, message('capabilities.working'));
      try {
        const { id } = await request(endpoint + 'workflows/from-sop', {
          bytes: source ?? new TextEncoder().encode(pasted), pluginFile: source?.name ?? 'sop.txt', signal,
        });
        await refresh('workflows');
        text.value = '';
        file.value = '';
        setText(status, message('capabilities.saved'));
        const entry = workflowList.querySelector(`[data-feature-focus="${CSS.escape('workflow-' + id)}"]`);
        if (!signal.aborted) await manageWorkflow(id, entry ?? opener);
      } catch (error) { if (!signal.aborted) setText(status, errorText(error)); }
      finally { generate.disabled = false; }
    });
    body.append(label(message('capabilities.workflow-sop-text'), text),
      label(message('capabilities.workflow-sop-file'), file), generate, status);
  }

  function renderKnowledge(vaults) {
    replaceList(knowledgeList, vaults.map(({ id, title, revision, source, modelEnabled }) => {
      const row = element('li', undefined, 'plugin-row');
      const info = element('div');
      info.append(element('strong', title), element('span', message('capabilities.knowledge-version', { revision })),
        element('span', message('capabilities.source', { source })),
        element('span', modelEnabled ? message('capabilities.knowledge-bind') : message('capabilities.knowledge-local')));
      row.append(info, action(message('capabilities.remove'), () => {
        if (window.confirm(t('capabilities.knowledge-remove-confirm', { name: title }))) {
          void mutate('knowledge', 'remove', { data: { id, revision } }, 'import-published-knowledge');
        }
      }));
      return row;
    }), message('capabilities.knowledge-empty'));
  }

  async function refresh(section) {
    const config = sections[section];
    if (!config || busy.has(section)) return;
    const status = find(config.status);
    const read = Symbol();
    reads.set(section, read);
    try {
      const state = await request(endpoint + section);
      if (reads.get(section) !== read) return;
      states.set(section, state);
      config.render(state);
      status.replaceChildren();
    } catch (error) { if (reads.get(section) === read) setText(status, errorText(error)); }
    finally { if (reads.get(section) === read) reads.delete(section); }
  }

  async function mutate(section, operation, options, focus) {
    if (busy.has(section)) return;
    reads.delete(section);
    busy.add(section);
    const { status, render } = sections[section];
    const opener = document.activeElement;
    setText(find(status), message('capabilities.working'));
    try {
      const state = await request(`${endpoint}${section}/${operation}`, options);
      if (state !== null) {
        states.set(section, state);
        render(state);
        setText(find(status), message('capabilities.saved'));
      } else find(status).replaceChildren();
      if (focus && !opener?.isConnected && !view.hidden && selected === section) find(focus).focus();
    } catch (error) { setText(find(status), errorText(error)); }
    finally { busy.delete(section); }
  }

  function pick(section, operation, options = {}) {
    return mutate(section, operation, { data: { pick: true, locale: getLocale(), ...options } });
  }

  function select(tab, focus = false) {
    if (tab.hidden) tab = tabs[0];
    selected = tab.id.slice('capability-'.length);
    for (const item of tabs) {
      const active = item === tab;
      item.setAttribute('aria-selected', String(active));
      item.tabIndex = active ? 0 : -1;
      find(item.getAttribute('aria-controls')).hidden = !active;
    }
    if (connected && selected === 'mcp') void loadMcp();
    if (connected && selected === 'share') void openShare();
    if (connected) void refresh(selected);
    if (focus) tab.focus();
  }

  tabs.forEach((tab) => {
    tab.addEventListener('click', () => select(tab));
    tab.addEventListener('keydown', (event) => {
      const visible = tabs.filter((item) => !item.hidden);
      const index = visible.indexOf(tab);
      const target = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: visible.length - 1 }[event.key];
      if (target === undefined) return;
      event.preventDefault();
      select(visible[(target + visible.length) % visible.length], true);
    });
  });
  assistant.addEventListener('change', () => { if (states.has('skills')) renderSkills(states.get('skills')); });
  upload('install-skill', 'skill-file', (file) => mutate('skills', 'zip', { bytes: file, pluginFile: file.name }));
  upload('import-workflow', 'workflow-file', (file) => mutate('workflows', 'import', { bytes: file, pluginFile: file.name }));
  find('import-aep-engineering').addEventListener('click', () => void mutate('workflows', 'import-aep-engineering', { data: {} }));
  find('import-aep-cards').addEventListener('click', () => void mutate('workflows', 'import-aep-cards', { data: {} }));
  find('create-workflow-sop').addEventListener('click', event => createFromSop(event.currentTarget));
  upload('import-published-knowledge', 'published-knowledge-file', (file) => mutate('knowledge',
    find('published-knowledge-consent').checked ? 'package-model' : 'package', { bytes: file, pluginFile: file.name }));
  find('pick-skill-folder').addEventListener('click', () => void pick('skills', 'folder'));
  find('pick-published-knowledge-folder').addEventListener('click', () => void pick('knowledge', 'repository', {
    allowModel: find('published-knowledge-consent').checked,
  }));
  find('skill-folder-form').addEventListener('submit', (event) => {
    event.preventDefault();
    void mutate('skills', 'folder', { data: { folder: find('skill-folder').value.trim() } });
  });
  find('published-knowledge-folder-form').addEventListener('submit', (event) => {
    event.preventDefault();
    void mutate('knowledge', 'repository', { data: { folder: find('published-knowledge-folder').value.trim(),
      allowModel: find('published-knowledge-consent').checked } });
  });

  return {
    open: (section = 'plugins') => select(find('capability-' + section)),
    openWorkflow: manageWorkflow,
    plugins: () => select(tabs[0]),
    showPreviews(enabled) {
      find('capability-workflows').hidden = !enabled.includes('workflows');
      find('capability-share').hidden = !enabled.includes('sharePlatform');
      if (find('capability-' + selected).hidden) select(tabs[0]);
    },
    connect() {
      connected = true;
      if (!view.hidden) select(find('capability-' + selected));
    },
  };
}
