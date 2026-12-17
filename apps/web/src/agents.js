import { bindFilePicker, getLocale, joinText, message, optionText, resolveText, setAttribute, setText, t } from './i18n.js';
import { errorText, request } from './api.js';
import { classificationControl, gatewayModelOption, groupModelOptions, modelChoice, openExternalLogin } from './external-helpers.js';
import { cancelTelegramSetup, setupReady, telegramSetup } from './telegram-setup.js';
import { followWorkflowDefault, workflowSaveFields } from './workflow-grants.js';

/** Knowledge choices name a Git edition's remote and mark an edition used only on this OEP (DECISIONS 2026-12-01). */
export function vaultChoiceName({ title, gitRemote, localEdition }) {
  if (localEdition) return resolveText(message('knowledge.local-edition-title', { title }));
  return gitRemote === undefined ? title : resolveText(message('knowledge.git-edition-title', { title, remote: gitRemote }));
}

const steps = ['basic', 'model', 'knowledge', 'ability', 'channel', 'trigger', 'confirm'];
const detailTabs = ['basic', 'model', 'knowledge', 'channel', 'trigger', 'ability', 'project'];
const detailFields = ['name', 'introduction', 'instructions', 'avatar', 'defaultModel', 'modelSource', 'helperModel', 'replyLocale', 'knowledgeReads', 'appReads', 'mcpGrants', 'skills', 'workflows', 'plugins', 'messageTrigger', 'delegationEnabled', 'orchestrationEnabled', 'webRead', 'webSearch', 'projectFolder'];
const stepLabels = { basic: message('agents.step-basic'), model: message('agents.tab-model'), knowledge: message('agents.tab-knowledge'),
  ability: message('agents.tab-ability'), channel: message('agents.tab-channel'), trigger: message('agents.tab-trigger'), confirm: message('agents.step-confirm') };
const tabLabels = { ...stepLabels, basic: message('agents.tab-basic'), project: message('project.folder') };
const fieldLabels = { defaultModel: message('agents.defaultModel'), replyLocale: message('agents.replyLocale') };
export const newAgentValues = () => ({ name: '', introduction: '', instructions: '', defaultModel: null, modelSource: 'gateway',
  replyLocale: 'zh-TW', knowledgeReads: [], appReads: [], mcpGrants: [], skills: [], workflows: [], plugins: [], messageTrigger: true, delegationEnabled: true,
  orchestrationEnabled: true, webRead: false, webSearch: false, projectFolder: null });

function builtinText(agent, field, label, original = '') {
  return agent?.builtin && (!agent[field] || agent[field] === original) ? label : agent?.[field] || '';
}

export function agentName(agent) {
  if (!agent) return message('agents.main');
  return agent.builtin === 'bi' ? builtinText(agent, 'name', message('agents.bi'), 'BI 資料處理') :
    builtinText(agent, 'name', message('agents.main'));
}

export function agentIntroduction(agent) {
  return agent?.builtin === 'bi' ? builtinText(agent, 'introduction', message('agents.bi-intro'), '接收使用者傳來的資料，處理成 BI 卡片並送審') :
    agent?.introduction || (agent?.builtin === 'main' ? message('ui.local-engineering-assistant') : '');
}

export function agentAvatar(element, agent) {
  element.toggleAttribute('data-ui-content', typeof agentName(agent) === 'string');
  if (!agent?.hasAvatar) {
    element.textContent = agent?.builtin === 'main' ? 'O' : Array.from(resolveText(agentName(agent)))[0] || 'O';
    return;
  }
  const image = document.createElement('img');
  image.alt = '';
  image.src = `/api/agents/${agent.id}/avatar`;
  element.replaceChildren(image);
}

function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text) setText(element, text);
  if (className) element.className = className;
  return element;
}

export function agentButton(text, action) {
  const button = node('button', text);
  button.type = 'button';
  button.addEventListener('click', action);
  return button;
}

export const codingChangeWorkflow = 'engineering/coding-change@1.1.0';

export function replyLanguage(value) {
  const select = node('select');
  select.append(optionText(message('ui.traditional-chinese'), 'zh-TW'), optionText(message('ui.english'), 'en'));
  select.value = value;
  return select;
}

async function encodeAvatar(file) {
  if (file.size > 90 * 1024 || !['image/png', 'image/jpeg'].includes(file.type)) throw new Error();
  return btoa(Array.from(new Uint8Array(await file.arrayBuffer()), (byte) => String.fromCharCode(byte)).join(''));
}

export function bindAgents({ onChange, close, afterCreate, openProjectChanges, openProjectWorkflow, openProjectMemory, openChannels, manageChannel,
  openMcp, openSkills, openPlugins, openDelegationBudgets, deleteAgent, restoreAgent, archiveProject, unarchiveProject, openSecretEntry }) {
  const view = document.getElementById('agent-view');
  const title = document.getElementById('agent-title');
  const tabs = document.getElementById('agent-tabs');
  const form = document.getElementById('assistant-settings');
  const panes = document.getElementById('agent-fields');
  const actions = document.getElementById('agent-actions');
  const status = document.getElementById('settings-status');
  let snapshot;
  let entry;
  let draft;
  let original;
  let panels;
  let tab = 0;
  let step = 0;
  let wizard = false;
  // The model source whose default Workflows a new assistant's choice holds (workflow-grants.js).
  let workflowDefault;
  let busy = false;
  let generation = 0;
  let channel;
  let tokenSetup;
  let connections = [];
  const controls = new Map();
  let avatarReset;

  function field(parent, key, control, id, label = fieldLabels[key]) {
    control.id = id;
    const caption = node('label', label);
    caption.htmlFor = id;
    parent.append(caption, control);
    controls.set(key, control);
    return control;
  }

  function basic(parent) {
    if (wizard) {
      // Built-in template (owner request 2026-12-11): creates the assistant at once through the normal create path.
      const template = agentButton(message('agents.template-sales-interview'), async () => {
        if (busy) return;
        busy = true;
        template.disabled = true;
        setText(status, message('chat.saving'));
        try {
          const detail = await request('/api/agents', { data: { template: 'sales-interview', locale: getLocale() === 'en' ? 'en' : 'zh-TW' } });
          applyDetail(detail, 0);
          afterCreate();
          title.focus();
          await onChange().catch(() => {});
          setText(status, message('chat.saved'));
        } catch (error) { setText(status, errorText(error, message('agents.save-error'))); }
        finally { busy = false; template.disabled = false; }
      });
      template.id = 'agent-template-sales-interview';
      const help = node('small', message('agents.template-sales-interview-help'));
      help.id = 'agent-template-sales-interview-help';
      template.setAttribute('aria-describedby', help.id);
      parent.append(template, help);
    }
    for (const [key, limit] of [['name', 80], ['introduction', 500], ['instructions', 4000]]) {
      const labels = { name: message('ui.assistant-name'), introduction: message('ui.introduction'), instructions: message('ui.assistant-instructions') };
      const control = field(parent, key, node(key === 'name' ? 'input' : 'textarea'), 'assistant-' + key, labels[key]);
      control.maxLength = limit;
      control.value = draft[key];
      if (key === 'name') control.required = entry?.builtin !== 'main';
    }
    const help = node('small', message('ui.png-or-jpeg-up-to-90-kib'));
    help.id = 'avatar-help';
    const avatar = field(parent, 'avatar', node('input'), 'avatar-file', message('ui.assistant-avatar'));
    avatar.type = 'file';
    avatar.accept = 'image/png,image/jpeg';
    avatar.setAttribute('aria-describedby', help.id);
    const refresh = bindFilePicker(avatar);
    avatarReset = false;
    const reset = agentButton(message('ui.restore-default-avatar'), () => {
      avatarReset = true;
      avatar.value = '';
      refresh();
      setText(status, message('chat.saving-will-restore-the-default-avatar'));
    });
    reset.id = 'avatar-reset';
    avatar.addEventListener('change', () => { avatarReset = false; });
    parent.append(help, reset);
    if (wizard) projectFolder(parent);
    if (!entry) return;
    const managed = node('ul');
    for (const workspace of entry.workspaces.filter(({ isDefault }) => isDefault)) {
      const folder = node('li', message('agents.managed-folder'));
      const path = node('code', workspace.relativeRoot);
      path.setAttribute('data-ui-content', '');
      folder.append(' ', path);
      const classification = node('div', undefined, 'external-classification');
      const displayClassification = () => classificationControl(classification, workspace.classification, async (label) => {
        await request('/api/classification/workspace', { data: { workspaceId: workspace.id, classification: label } });
        workspace.classification = label;
      }, displayClassification);
      displayClassification();
      folder.append(classification);
      if (workspace.folders.length) {
        const reads = node('ul');
        for (const read of workspace.folders) {
          const item = node('li', read);
          item.setAttribute('data-ui-content', '');
          reads.append(item);
        }
        folder.append(reads);
      }
      managed.append(folder);
    }
    parent.append(node('small', message('ui.new-sessions-use-the-latest-instructions-existing')),
      node('h3', message('agents.folders')), managed);
    if (entry.builtin === 'main') parent.append(node('p', message('agents.orchestrator-help')));
  }

  /** Project secrets: names only, with Remove and Replace. Values are never shown; Replace uses the masked dialog. */
  function projectSecrets(parent, project) {
    const section = node('section', undefined, 'project-secrets');
    section.id = 'project-secrets';
    const list = node('ul');
    const empty = node('p', message('projectSecrets.empty'));
    const note = node('p');
    note.setAttribute('role', 'status');
    section.append(node('h3', message('projectSecrets.title')), node('p', message('projectSecrets.help')), list, empty, note);
    parent.append(section);
    const save = (data) => request('/api/project-secrets', { data: { project, ...data } });
    const render = names => {
      empty.hidden = names.length > 0;
      list.replaceChildren(...names.map(name => {
        const item = node('li');
        item.dataset.projectSecret = name;
        const label = node('code', name);
        label.setAttribute('data-ui-content', '');
        const replace = agentButton(message('projectSecrets.replace'), () => openSecretEntry?.({
          title: message('projectSecrets.replace-title'), rows: [[message('projectSecrets.name'), name]], opener: replace,
          save: value => save({ action: 'replace', name, value }),
          done: result => { render(result.names); setText(note, message('projectSecrets.replaced')); } }));
        replace.dataset.projectSecretReplace = name;
        const remove = agentButton(message('projectSecrets.remove'), async () => {
          if (remove.disabled || !window.confirm(t('projectSecrets.remove-confirm', { name }))) return;
          remove.disabled = true;
          try {
            render((await save({ action: 'remove', name })).names);
            setText(note, message('projectSecrets.removed'));
          } catch (error) {
            remove.disabled = false;
            setText(note, errorText(error));
          }
        });
        remove.dataset.projectSecretRemove = name;
        item.append(label, ' ', replace, ' ', remove);
        return item;
      }));
    };
    empty.hidden = true;
    save({ action: 'list' }).then(result => render(result.names), error => setText(note, errorText(error)));
  }

  function checkbox(parent, key, id, label) {
    const control = node('input');
    control.type = 'checkbox';
    control.id = id;
    control.checked = draft[key];
    const row = node('label', undefined, 'agent-checkbox');
    row.append(control, node('span', label));
    parent.append(row);
    controls.set(key, control);
  }

  function projectFolder(parent) {
    const current = entry?.projectFolder;
    function memoryButtons(container) {
      const memory = agentButton(message('project.memory'), () => void openProjectMemory(entry.id, memory));
      const continueWork = agentButton(message('project.memory-continue'), () => void openProjectMemory(entry.id, continueWork, true));
      container.append(memory, continueWork);
    }
    if (entry?.id === 'main') {
      parent.append(node('p', message('server.project-main-binding')));
      if (!current) return;
      const location = node('p', current.path);
      location.dataset.uiContent = '';
      parent.append(location);
      const review = agentButton(message('project.changes'), () => openProjectChanges(entry.id, review));
      parent.append(review);
      memoryButtons(parent);
      const targets = snapshot.projectHandoverTargets;
      if (!targets?.length) {
        parent.append(node('p', message('project.handover-empty')));
        return;
      }
      const select = node('select');
      select.id = 'project-handover-target';
      select.dataset.uiContent = '';
      select.append(...targets.map(target => optionText(agentName(target), target.id)));
      const label = node('label', message('project.handover-to'));
      label.htmlFor = select.id;
      const move = agentButton(message('project.handover'), async () => {
        if (busy) return;
        if (dirty()) return setText(status, message('project.handover-save'));
        if (!window.confirm(t('project.handover-confirm'))) return;
        const target = targets.find(({ id }) => id === select.value);
        if (!target) return;
        const version = generation;
        busy = move.disabled = true;
        try {
          const detail = await request('/api/agents/main', { data: { action: 'project-handover',
            revision: entry.revision, target: target.id, targetRevision: target.revision } });
          void onChange().catch(() => {});
          if (version !== generation) return;
          applyDetail(detail, detailTabs.indexOf('project'));
          setText(status, message('project.handover-saved'));
        } catch (error) {
          if (version === generation) setText(status, errorText(error));
        } finally { busy = move.disabled = false; }
      });
      move.id = 'project-handover-submit';
      parent.append(label, select, move);
      return;
    }
    const group = node('fieldset', undefined, 'agent-project-folder');
    group.append(node('legend', message('project.folder')));
    const path = node('input');
    path.id = 'agent-project-path';
    path.autocomplete = 'off';
    path.maxLength = 1024;
    path.value = draft.projectFolder?.path ?? '';
    const mode = node('select');
    mode.id = 'agent-project-mode';
    mode.append(optionText(message('project.review'), 'review'), optionText(message('project.direct'), 'direct'));
    mode.value = draft.projectFolder?.mode ?? 'review';
    // 機密專案 (owner decision 2026-12-07): external helpers refuse a confidential project; the Gateway still works.
    // Clearing the box keeps a project's earlier non-confidential label.
    const confidential = node('input');
    confidential.type = 'checkbox';
    confidential.id = 'agent-project-confidential';
    confidential.checked = draft.projectFolder?.classification === 'confidential';
    const openLabel = draft.projectFolder?.classification && draft.projectFolder.classification !== 'confidential'
      ? draft.projectFolder.classification : 'unclassified';
    const classification = { get value() { return confidential.checked ? 'confidential' : openLabel; },
      set disabled(value) { confidential.disabled = value; } };
    const host = node('select');
    host.id = 'agent-project-host';
    host.append(...(snapshot.hosts ?? [{ id: 'local' }]).map(({ id, label }) =>
      optionText(id === 'local' ? message('project.host-local') : label, id)));
    host.value = draft.projectFolder?.hostId ?? 'local';
    const defaultBranch = node('input');
    defaultBranch.id = 'agent-project-default-branch';
    defaultBranch.maxLength = 240;
    defaultBranch.value = draft.projectFolder?.defaultBranch ?? '';
    for (const [input, text] of [[host, message('project.host')], [path, message('project.path')], [mode, message('project.write-mode')],
      [confidential, message('project.confidential-project')], [defaultBranch, message('project.default-branch')]]) {
      const label = node('label', input === confidential ? undefined : text);
      label.htmlFor = input.id;
      if (input === confidential) {
        const hint = node('small', message('project.confidential-project-hint'));
        hint.id = 'agent-project-confidential-hint';
        confidential.setAttribute('aria-describedby', hint.id);
        label.append(confidential, ' ', node('span', text));
        group.append(label, hint);
      } else group.append(label, input);
    }
    if (current) {
      const repository = current.repository;
      const remote = node('p', repository?.url ? repository.origin === 'clone' ?
        message('project.repository-cloned', { url: repository.url }) : `${message('project.repository')}: ${repository.url}` :
        message('project.repository-none'));
      remote.id = 'agent-project-repository';
      if (repository?.url) remote.setAttribute('data-ui-content', '');
      group.append(remote);
    }
    // Choosing the folder and saving is the owner's request: there are no permission checkboxes (DECISIONS 2026-11-30, 1.0.23
    // gates). The list only says how OEP uses the folder.
    const confirmation = node('div');
    const list = node('ul');
    list.append(node('li', message('project.runtime-read')), node('li', message('project.helper-denied')),
      node('li', message('project.owner-write')));
    const removal = node('p', message('project.remove-help'));
    const liveAccess = current?.access;
    if (liveAccess) group.append(node('p', liveAccess === 'write' ? message('project.access-write') : message('project.access-read')));
    confirmation.append(list);
    group.append(confirmation, removal);
    const changed = () => !current || path.value.trim() !== current.path || mode.value !== current.mode || classification.value !== current.classification;
    const show = () => {
      const filled = Boolean(path.value.trim());
      mode.disabled = classification.disabled = host.disabled = defaultBranch.disabled = !filled;
      confirmation.hidden = !filled || !changed() && liveAccess !== 'read';
      removal.hidden = filled || !current;
    };
    for (const input of [path, mode, confidential]) input.addEventListener(input === path ? 'input' : 'change', () => show());
    show();
    controls.set('projectFolder', { read(retryWrite) {
      if (!path.value.trim()) return null;
      const branch = defaultBranch.value.trim() || null;
      // A read-only binding retries write access on save. The dirty check compares the existing selection.
      if (!changed() && (!retryWrite || liveAccess !== 'read') && branch === current.defaultBranch && host.value === (current.hostId ?? 'local')) {
        return current;
      }
      return { path: path.value.trim(), mode: mode.value, classification: classification.value,
        defaultBranch: branch, hostId: host.value, confirm: true, ...(mode.value === 'direct' && { confirmDirect: true }) };
    } });
    if (current) {
      const help = node('small', message('project.coding-workflow-help', { repository: 'assistant-project' }));
      help.setAttribute('data-ui-content', '');
      group.append(help);
      const review = agentButton(message('project.changes'), () => openProjectChanges(entry.id, review));
      review.id = 'agent-project-changes';
      group.append(review);
      memoryButtons(group);
      if (entry.workflows.includes(codingChangeWorkflow)) {
        const coding = agentButton(message('capabilities.title-coding-change'), () => openProjectWorkflow(entry.id, coding));
        group.append(coding);
      }
      projectSecrets(parent, entry.id);
    }
    parent.append(group);
  }

  function model(parent) {
    const select = field(parent, 'defaultModel', node('select'), 'agent-model');
    const choices = [optionText(message('agents.follow-global'), ''), ...snapshot.models.map((alias) =>
      gatewayModelOption(alias, snapshot.modelNotes, snapshot.appliedModels.includes(alias) ?
        alias : message('agents.model-pending', { model: alias })))];
    if (draft.defaultModel && !snapshot.models.includes(draft.defaultModel)) {
      choices.push(optionText(message('agents.model-unavailable', { model: draft.defaultModel }), draft.defaultModel));
    }
    groupModelOptions(select, choices, snapshot.externalModels, modelChoice(draft.modelSource, draft.defaultModel));
    const helper = node('div', undefined, 'settings-form');
    const helperSelect = node('select');
    helperSelect.id = 'agent-helper-model';
    const helperLabel = node('label', message('ui.model'));
    helperLabel.append(helperSelect);
    const effortSelect = node('select');
    effortSelect.id = 'agent-helper-effort';
    const effortLabel = node('label', message('modelPicker.effort'));
    effortLabel.append(effortSelect);
    helper.append(helperLabel, effortLabel);
    parent.append(helper);
    const currentHelper = () => snapshot.externalModels.find(({ provider }) => modelChoice(provider) === select.value);
    function updateEffort(preferred) {
      const setting = currentHelper();
      const model = setting?.models?.find(({ id }) => id === helperSelect.value);
      const levels = model?.efforts ?? [];
      effortLabel.hidden = !levels.length;
      effortSelect.replaceChildren(optionText(message('modelPicker.automatic'), ''),
        ...levels.map(level => optionText(message('modelPicker.effort.' + level), level)));
      effortSelect.value = levels.includes(preferred) ? preferred : '';
    }
    function updateHelper(preferred) {
      const setting = currentHelper();
      helper.hidden = !setting;
      const models = setting?.models ?? [];
      helperSelect.replaceChildren(optionText(message('modelPicker.automatic'), ''),
        ...models.map(({ id, name }) => optionText(name ?? id, id)));
      if (preferred?.model && !models.some(({ id }) => id === preferred.model)) {
        helperSelect.append(optionText(message('agents.model-unavailable', { model: preferred.model }), preferred.model));
      }
      helperSelect.value = preferred?.model ?? '';
      updateEffort(preferred?.effort);
    }
    updateHelper(draft.helperModel?.provider === currentHelper()?.provider ? draft.helperModel : undefined);
    helperSelect.addEventListener('change', () => updateEffort());
    controls.set('helperModel', { read() {
      const setting = currentHelper();
      if (!setting) return;
      const model = helperSelect.value || null;
      const effort = effortSelect.value || (model && !setting.models?.some(({ id }) => id === model) && draft.helperModel?.model === model
        ? draft.helperModel.effort : undefined);
      if (!model && draft.modelSource === setting.provider && !draft.helperModel) return;
      return { provider: setting.provider, model, ...(effort && { effort }) };
    } });
    select.addEventListener('change', () => {
      const setting = currentHelper();
      updateHelper(setting?.provider === draft.helperModel?.provider ? draft.helperModel : undefined);
      if (setting?.enabled && setting.status.login !== 'signedIn') {
        openExternalLogin(setting, select, (next) => { setting.status = next; void onChange().catch(() => {}); });
      }
    });
    parent.append(node('small', message('agents.model-help')));
  }

  function selections(parent, key, values, label, empty) {
    const group = node('fieldset', undefined, 'agent-choices');
    group.append(node('legend', label));
    const inputs = [];
    for (const { id, name, disabled, note } of values) {
      const input = node('input');
      input.type = 'checkbox';
      input.value = id;
      input.checked = draft[key].includes(id);
      input.disabled = Boolean(disabled);
      const row = node('label');
      const text = node('span', name);
      text.setAttribute('data-ui-content', '');
      row.append(input, text);
      if (note) text.append(node('small', note));
      group.append(row);
      if (!disabled) inputs.push(input);
    }
    if (!values.length) group.append(node('p', empty));
    controls.set(key, inputs);
    parent.append(group);
  }

  function knowledge(parent) {
    selections(parent, 'knowledgeReads', snapshot.vaults.map(vault => ({ id: vault.id, name: vaultChoiceName(vault) })),
      message('agents.read-vaults'), message('agents.no-vaults'));
    // Repositories of Applications with agent tools (Knowledge pipeline §6.3); the group appears once one exists.
    if (snapshot.appRepos?.length) {
      selections(parent, 'appReads', snapshot.appRepos.map(({ key, app, title }) => ({ id: key, name: `${title} · ${app}` })),
        message('agents.read-app-repos'), message('agents.no-app-repos'));
    }
    if (entry?.writeTargets.length) {
      parent.append(node('p', message('agents.proposal-only', { vaults: entry.writeTargets.map(({ id }) =>
        snapshot.vaults.find((vault) => vault.id === id)?.title ?? id).join(', ') })));
    }
  }

  function ability(parent) {
    const web = node('fieldset');
    web.append(node('legend', message('web.lookup')));
    checkbox(web, 'webRead', 'assistant-web-read', message('web.read'));
    checkbox(web, 'webSearch', 'assistant-web-search', message('web.search'));
    parent.append(web);
    selections(parent, 'skills', snapshot.skills, message('agents.skills'), message('agents.no-skills'));
    if (wizard) ({ workflows: draft.workflows, applied: workflowDefault } =
      followWorkflowDefault(draft.workflows, workflowDefault, draft.modelSource, snapshot.workflows));
    selections(parent, 'workflows', snapshot.workflows, message('agents.workflows'), message('agents.no-workflows'));
    selections(parent, 'mcpGrants', snapshot.tools.map((tool) => {
      const eligibleProject = entry?.builtin === 'main' ? tool.projects.length : tool.projects.includes('default');
      const note = tool.paused ? message('agents.tool-paused') : !tool.enabled || !eligibleProject ? message('agents.tool-unavailable') :
        tool.pending ? message('agents.tool-pending') : null;
      return { ...tool, disabled: Boolean(note && (tool.paused || !tool.enabled || !eligibleProject) && !entry?.mcpGrants.includes(tool.id)), note };
    }), message('ui.external-tools'), message('agents.no-tools'));
    // A plugin is turned on per agent as a whole (PROPOSAL_APPLICATIONS_AND_PLUGINS D.3, §F 9).
    selections(parent, 'plugins', (snapshot.plugins ?? []).map(plugin => ({ id: plugin.id, name: plugin.name,
      disabled: plugin.state !== 'ready' && !draft.plugins.includes(plugin.id),
      note: plugin.state !== 'ready' ? message('agentPlugins.state-integrity-failed') : message('agents.plugin-summary', plugin.summary) })),
    message('agents.plugins'), message('agents.no-plugins'));
    // A Claude Code agent loads its plugins natively (phase 4), or as text when its Claude Code cannot; a Codex agent gets
    // them mapped onto Codex (phase 5), its agent templates as Codex agent roles or, on an older Codex, as Skills. pluginMode
    // is the decision a turn makes; either way the owner reads here what that means for the plugins' MCP servers. The note
    // shows only while this agent has a plugin checked.
    const helper = snapshot.externalModels?.find(({ provider }) => provider === draft.modelSource);
    const helperNote = () => helperPluginNote(helper);
    if (['claude_code', 'codex_cli'].includes(draft.modelSource) && helper && (snapshot.plugins ?? []).length) {
      const note = node('p', helperNote(), 'agent-plugins-helper-note');
      note.id = 'agent-plugins-helper-note';
      const choices = parent.lastElementChild;
      const update = () => {
        const inputs = [...choices.querySelectorAll('input[type="checkbox"]')];
        note.hidden = !inputs.some(input => input.checked);
      };
      choices.addEventListener('change', update);
      update();
      parent.append(note);
    }
    if (!wizard) parent.append(agentButton(message('capabilities.manage-skills'), openSkills));
    if (!wizard) parent.append(agentButton(message('ui.external-tools'), openMcp));
    if (!wizard && openPlugins) {
      const install = agentButton(message('agents.install-plugin'), () => openPlugins(entry.id));
      install.id = 'agent-install-plugin';
      parent.append(install);
    }
  }

  function channelFields(parent) {
    field(parent, 'replyLocale', replyLanguage(draft.replyLocale), 'agent-reply-locale');
    if (!wizard) {
      const bots = node('div');
      const feedback = node('p');
      feedback.setAttribute('role', 'status');
      const id = entry.id;
      const add = agentButton(message('channels.add-bot'), () => openChannels({ agentId: id, opener: add, onSaved }));
      add.id = 'agent-add-channel';
      let noticeTimer;
      function onSaved(accounts, notice) {
        if (!parent.isConnected) return;
        entry.channels = accounts.filter(({ agentId, state }) => agentId === id && state === 'enabled');
        drawBots();
        add.focus();
        setText(feedback, notice);
        clearTimeout(noticeTimer);
        noticeTimer = setTimeout(() => setText(feedback, ''), 5000);
      }
      function drawBots() {
        bots.replaceChildren();
        for (const { accountId, botName } of entry.channels) {
          const row = node('div', undefined, 'agent-channel-token');
          const replace = agentButton(message('channels.replace-token'), () => openChannels({ accountId, opener: replace, onSaved }));
          const manage = agentButton(message('agents.manage-binding'), () => manageChannel(accountId, manage, onSaved));
          row.append(node('p', botName ? message('channels.token-configured-bot', { bot: botName }) :
            message('channels.token-configured')), replace, manage);
          bots.append(row);
        }
        if (!entry.channels.length) bots.append(node('p', message('agents.no-channel')));
      }
      drawBots();
      parent.append(bots, add, feedback);
      return;
    }
    const select = field(parent, 'channel', node('select'), 'agent-channel', message('agents.connection'));
    select.append(optionText(message('agents.skip-channel'), ''), ...connections.map((item) =>
      optionText(item.botName || message('channels.bot'), item.accountId)));
    select.value = channel?.accountId ?? '';
    const skip = agentButton(message('agents.skip-channel'), () => clearSetup());
    skip.hidden = !tokenSetup;
    const renderSetup = () => telegramSetup('agent-channel', { initial: tokenSetup, onChange(next) {
      tokenSetup = next;
      if (next) { select.value = ''; channel = undefined; }
      skip.hidden = !next;
    } });
    let setupControl = renderSetup();
    function clearSetup() {
      cancelTelegramSetup(tokenSetup);
      tokenSetup = undefined;
      const next = renderSetup();
      setupControl.replaceWith(next);
      setupControl = next;
      skip.hidden = true;
    }
    select.addEventListener('change', () => {
      channel = connections.find((item) => item.accountId === select.value);
      clearSetup();
    });
    const setupDetails = node('details');
    setupDetails.open = Boolean(tokenSetup);
    const summary = node('summary', message('channels.add-bot'));
    summary.id = 'agent-wizard-add-channel';
    setupDetails.append(summary, node('p', message('channels.wizard-help')), setupControl, skip);
    parent.append(setupDetails);
  }

  function trigger(parent) {
    checkbox(parent, 'messageTrigger', 'assistant-message-trigger', message('agents.allow-messages'));
    parent.append(node('p', message('agents.message-trigger')));
    checkbox(parent, 'delegationEnabled', 'assistant-delegation',
      entry?.builtin === 'main' ? message('agents.allow-delegation') : message('agents.receive-delegation'));
    if (entry?.builtin === 'main') parent.append(agentButton(message('agents.delegation-settings'), openDelegationBudgets));
    // Main orchestrates by the setting above. A project assistant orchestrates its project unless the owner turns it off.
    if (!entry?.builtin) {
      checkbox(parent, 'orchestrationEnabled', 'assistant-orchestration', message('agents.orchestrate-project'));
      parent.append(node('p', message('agents.orchestrate-project-help')));
    }
  }

  function confirmation(parent) {
    const summary = node('dl', undefined, 'agent-summary');
    const lists = (chosen, choices, label) => chosen.map((id) => choices.find((item) => item.id === id)?.[label] || id).join(', ');
    for (const [label, value] of [
      [message('ui.assistant-name'), draft.name], [message('agents.folders'), message('agents.new-folder')],
      [message('project.folder'), draft.projectFolder?.path],
      [fieldLabels.defaultModel, draft.helperModel?.model || snapshot.externalModels.find(({ provider }) => provider === draft.modelSource)?.name ||
        draft.defaultModel || message('agents.follow-global')],
      [message('agents.read-vaults'), lists(draft.knowledgeReads, snapshot.vaults, 'title')],
      [message('ui.external-tools'), lists(draft.mcpGrants, snapshot.tools, 'name')],
      [message('agents.connection'), (tokenSetup || channel) && (tokenSetup?.botName || channel?.botName || message('channels.bot'))],
      [fieldLabels.replyLocale, draft.replyLocale === 'en' ? message('ui.english') : message('ui.traditional-chinese')],
    ]) {
      const description = node('dd', value || message('agents.none'));
      description.toggleAttribute('data-ui-content', typeof value === 'string' && Boolean(value));
      if (label === fieldLabels.defaultModel && draft.defaultModel) description.setAttribute('data-agent-model', '');
      summary.append(node('dt', label), description);
    }
    parent.append(summary);
  }

  const draw = { basic, model, knowledge, ability, channel: channelFields, trigger, confirm: confirmation, project: projectFolder };

  function values(retryWrite = false) {
    const next = { ...draft };
    for (const key of detailFields) {
      const control = controls.get(key);
      if (!control || key === 'avatar') continue;
      if (key === 'projectFolder') next[key] = control.read(retryWrite);
      else if (key === 'helperModel') next[key] = control.read();
      else if (control.type === 'checkbox') next[key] = control.checked;
      else if (key === 'appReads') {
        // Grants of a disabled Application are not listed; they stay as they are (design §6.2.2).
        const listed = new Set((snapshot.appRepos ?? []).map(({ key: repo }) => repo));
        next[key] = [...control.filter(({ checked }) => checked).map(({ value }) => value),
          ...draft.appReads.filter((repo) => !listed.has(repo))].sort();
      } else if (Array.isArray(control)) next[key] = control.filter(({ checked }) => checked).map(({ value }) => value).sort();
      else if (key === 'defaultModel') {
        const setting = snapshot.externalModels.find(({ provider }) => modelChoice(provider) === control.value);
        next.modelSource = setting?.provider ?? 'gateway';
        if (!setting) next.defaultModel = control.value || null;
      } else next[key] = control.value || '';
    }
    return next;
  }

  function dirty() {
    if (!draft || wizard || view.hidden) return false;
    const next = values();
    return avatarReset || controls.get('avatar')?.files.length || detailFields.some((key) =>
      JSON.stringify(original[key]) !== JSON.stringify(next[key]));
  }

  async function capture() {
    draft = values(true);
    const file = controls.get('avatar')?.files[0];
    if (file) {
      try { draft.avatar = await encodeAvatar(file); }
      catch { throw new Error(t('server.avatar-type-or-size')); }
    } else if (avatarReset) draft.avatar = null;
  }

  function toggleDetail(index, focus) {
    tab = index;
    [...tabs.children].forEach((button, i) => {
      button.setAttribute('aria-selected', String(i === tab));
      button.tabIndex = i === tab ? 0 : -1;
      panels[i].hidden = i !== tab;
    });
    if (focus) tabs.children[tab].focus();
  }

  function render() {
    controls.clear();
    tabs.replaceChildren();
    panes.replaceChildren();
    actions.replaceChildren();
    setText(status, '');
    form.noValidate = !wizard;
    setText(title, wizard ? message('agents.create') : agentName(entry));
    title.toggleAttribute('data-ui-content', !wizard && typeof agentName(entry) === 'string');
    if (wizard) {
      tabs.removeAttribute('role');
      const order = node('ol', undefined, 'agent-steps');
      steps.forEach((key, index) => {
        const label = node('li', stepLabels[key]);
        if (index === step) label.setAttribute('aria-current', 'step');
        order.append(label);
      });
      tabs.append(order);
      const heading = node('h2', stepLabels[steps[step]]);
      heading.id = 'agent-step-title';
      heading.tabIndex = -1;
      panes.append(heading);
      draw[steps[step]](panes);
      if (step > 0) actions.append(agentButton(message('agents.previous'), async () => {
        try { await capture(); if (tokenSetup?.checking) tokenSetup = undefined; step--; render(); document.getElementById('agent-step-title').focus(); }
        catch (error) { setText(status, error.message); }
      }));
    } else {
      tabs.setAttribute('role', 'tablist');
      setAttribute(tabs, 'aria-label', message('agents.details'));
      panels = detailTabs.map((key, index) => {
        const panel = node('section', undefined, 'agent-tab-panel');
        panel.id = 'agent-panel-' + key;
        panel.setAttribute('role', 'tabpanel');
        const button = agentButton(tabLabels[key], () => toggleDetail(index, true));
        button.id = 'agent-tab-' + key;
        button.setAttribute('role', 'tab');
        button.setAttribute('aria-controls', panel.id);
        panel.setAttribute('aria-labelledby', button.id);
        tabs.append(button);
        draw[key](panel);
        panes.append(panel);
        return panel;
      });
      toggleDetail(tab, false);
    }
    const submitLabel = wizard ? step === steps.length - 1 ? message('agents.create') : message('agents.next') : message('ui.save-assistant-settings');
    const submit = node('button', submitLabel);
    submit.type = 'submit';
    submit.id = wizard ? 'agent-next' : 'save-assistant';
    submit.disabled = entry?.state === 'archived';
    if (submit.disabled) for (const input of panes.querySelectorAll('input, textarea, select, .file-picker button, #avatar-reset')) {
      input.disabled = true;
    }
    if (entry?.state !== 'archived') actions.append(submit);
    if (wizard) {
      const cancel = agentButton(message('agents.cancel'), close);
      cancel.id = 'agent-cancel';
      actions.append(cancel);
    } else if (entry.builtin) {
      const help = node('small', message('agents.builtin-delete-help'));
      help.id = 'builtin-agent-help';
      actions.append(help);
    } else if (entry.state === 'archived' && entry.projectFolder) {
      // An archived project keeps its folder binding; restoring is 取消封存 (DECISIONS 2026-12-02 Project archive).
      const restore = agentButton(message('project.unarchive'), async () => {
        restore.disabled = true;
        try { await unarchiveProject(entry); }
        finally { restore.disabled = false; }
      });
      restore.id = 'restore-agent';
      actions.append(restore);
    } else if (entry.state === 'archived') {
      const restore = agentButton(message('agents.restore'), async () => {
        restore.disabled = true;
        try { await restoreAgent(entry); }
        catch (error) { setText(status, errorText(error)); }
        finally { restore.disabled = false; }
      });
      restore.id = 'restore-agent';
      actions.append(restore);
    } else if (entry.projectFolder) {
      const archive = agentButton(message('project.archive-project'), async () => {
        archive.disabled = true;
        try { await archiveProject(entry); }
        finally { archive.disabled = false; }
      });
      archive.id = 'archive-project';
      actions.append(archive);
    } else {
      const remove = agentButton(message('agents.delete'), () => deleteAgent(entry, remove));
      remove.id = 'delete-agent';
      remove.className = 'danger-action';
      actions.append(remove);
    }
  }

  tabs.addEventListener('keydown', (event) => {
    const offsets = { ArrowRight: 1, ArrowLeft: -1, Home: -tab, End: detailTabs.length - tab - 1 };
    if (wizard || !Object.hasOwn(offsets, event.key)) return;
    event.preventDefault();
    toggleDetail((tab + offsets[event.key] + detailTabs.length) % detailTabs.length, true);
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy || entry?.state === 'archived') return;
    busy = true;
    for (const button of actions.querySelectorAll('button')) button.disabled = true;
    try {
      if (wizard && steps[step] === 'channel' && tokenSetup && !setupReady(tokenSetup)) {
        setText(status, tokenSetup.checking ? message('channels.checking-token') : message('channels.finish-owner-confirmation'));
        return;
      }
      await capture();
      if (wizard && step < steps.length - 1) {
        step++;
        render();
        document.getElementById('agent-step-title').focus();
        return;
      }
      const settings = Object.fromEntries(detailFields.filter((key) => draft[key] !== undefined &&
        (wizard || JSON.stringify(draft[key]) !== JSON.stringify(original[key]))).map((key) => [key, draft[key]]));
      Object.assign(settings, workflowSaveFields(settings, draft.workflows, snapshot.workflows));
      const connection = tokenSetup ? { setupId: tokenSetup.setupId, ownerConfirmed: tokenSetup.ownerConfirmed === true } :
        channel && { accountId: channel.accountId, bindingRevision: channel.bindingRevision };
      const update = wizard ? { ...settings, revision: snapshot.revision, ...(connection && { channel: connection }) } :
        { ...settings, action: 'edit', revision: entry.revision };
      setText(status, settings.projectFolder && !wizard ?
        joinText([message('server.project-folder-preparing'), message('project.preparing-edits')], ' ') :
        message(settings.projectFolder ? 'server.project-folder-preparing' : 'chat.saving'));
      const detail = Object.keys(settings).length || wizard ? await request(wizard ? '/api/agents' : '/api/agents/' + entry.id,
        { data: update }) : snapshot;
      const wasWizard = wizard;
      tokenSetup = undefined;
      applyDetail(detail, wasWizard ? 0 : tab);
      if (wasWizard) { afterCreate(); title.focus(); }
      else document.getElementById('save-assistant').focus();
      await onChange().catch(() => {});
      setText(status, detail.restartRequired ? message('agents.plugin-restart') : message('chat.saved'));
    } catch (error) {
      setText(status, errorText(error, message('agents.save-error')));
      if (error.detail?.code === 'agent-revision-conflict') {
        document.getElementById('reload-assistant')?.remove();
        const reload = agentButton(message('agents.reload-settings'), async () => {
          if (!wizard) {
            await open(entry.id);
            return;
          }
          reload.disabled = true;
          try {
            snapshot = await request('/api/agents');
            render();
          } catch (reloadError) { setText(status, errorText(reloadError)); }
          finally { reload.disabled = false; }
        });
        reload.id = 'reload-assistant';
        actions.append(reload);
        reload.focus();
      }
    }
    finally {
      busy = false;
      for (const button of actions.querySelectorAll('button')) button.disabled = entry?.state === 'archived';
    }
  });

  function applyDetail(detail, index) {
    snapshot = detail;
    entry = detail.agent;
    wizard = false;
    tab = index;
    draft = { ...newAgentValues(), ...Object.fromEntries(detailFields.filter((key) => key in entry).map((key) => [key, entry[key]])) };
    draft.mcpGrants = draft.mcpGrants.filter((id) => snapshot.tools.some((tool) => tool.id === id)).sort();
    draft.knowledgeReads = draft.knowledgeReads.filter((id) => snapshot.vaults.some((vault) => vault.id === id)).sort();
    draft.appReads = [...draft.appReads].sort();
    original = { ...draft };
    render();

  }

  async function open(id, copy = false, section) {
    const version = ++generation;
    draft = undefined;
    tabs.replaceChildren();
    panes.replaceChildren();
    actions.replaceChildren();
    setText(title, id && !copy ? message('agents.details') : message('agents.create'));
    title.removeAttribute('data-ui-content');
    setText(status, message('agents.loading'));
    title.focus();
    try {
      const detail = await request(id ? '/api/agents/' + id : '/api/agents');
      if (version !== generation) return;
      if (id && !copy) { applyDetail(detail, Math.max(0, detailTabs.indexOf(section))); return; }
      const channels = await request('/api/settings/channels');
      if (version !== generation) return;
      snapshot = detail;
      entry = undefined;
      wizard = true;
      step = 0;
      channel = undefined;
      tokenSetup = undefined;
      connections = channels.accounts.filter(({ verified, state, handler }) => verified && state === 'disabled' && handler === 'chat')
        .map((item) => ({ ...item, key: item.accountId }));
      draft = newAgentValues();
      workflowDefault = undefined;
      if (copy) {
        const source = detail.agent;
        Object.assign(draft, { name: t('agents.copy-name', { name: resolveText(agentName(source)) }),
          introduction: resolveText(agentIntroduction(source)), instructions: source.instructions,
          defaultModel: detail.models.includes(source.defaultModel) ? source.defaultModel : null,
          modelSource: source.modelSource,
          helperModel: source.helperModel,
          knowledgeReads: source.knowledgeReads.filter((read) => detail.vaults.some(({ id }) => id === read)) });
        draft.name = draft.name.slice(0, 80);
        if (source.hasAvatar) {
          const result = await fetch(`/api/agents/${source.id}/avatar`);
          if (version !== generation) return;
          if (result.ok) draft.avatar = await encodeAvatar(await result.blob());
          if (version !== generation) return;
        }
      }
      render();
    } catch (error) { if (version === generation) setText(status, errorText(error)); }
  }

  function reset() {
    generation++;
    cancelTelegramSetup(tokenSetup);
    tokenSetup = undefined;
    draft = undefined;
    view.hidden = true;
  }

  function leave() {
    if (view.hidden) return true;
    if (busy || dirty() && !window.confirm(t('chat.discard-unsaved-settings'))) return false;
    reset();
    return true;
  }

  return { open, leave, reset, dirty, lifecycle(detail) {
    if (!view.hidden && !wizard && draft && entry?.id === detail.agent.id) {
      applyDetail(detail, tab);
      return true;
    }
    return false;
  } };
}

/** The agent-settings note on how a Claude Code or Codex agent gets its plugins (pluginMode: the decision a turn makes). */
function helperPluginNote(helper) {
  const version = helper.status?.version ?? '';
  if (helper.provider === 'codex_cli') {
    // No pluginMode: OEP does not know this Codex's version yet, and a turn gives the templates as Skills until it does.
    return helper.pluginMode === 'roles' ? message('agents.plugins-codex-roles') : helper.pluginMode === 'skills' && version
      ? message('agents.plugins-codex-skills', { version }) : message('agents.plugins-codex-unknown');
  }
  return helper.pluginMode === 'mapped' ? message('agents.plugins-claude-mapped', { version }) : message('agents.plugins-claude-native');
}
