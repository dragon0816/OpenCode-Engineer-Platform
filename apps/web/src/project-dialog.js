import { errorText, request } from './api.js';
import { agentName } from './agents.js';
import { getLocale, message, optionText, resolveText, setText, t } from './i18n.js';
import { providerLogo } from './provider-logos.js';

// A blank dedicated-agent name is derived from the repository or folder name, then made unique.
export function defaultAssistantName(repositoryUrl, folder, agents = []) {
  const source = (repositoryUrl || folder || '').trim().replace(/[\\/]+$/, '');
  const base = source.split(/[\\/:]/).pop()?.replace(/\.git$/i, '').trim().slice(0, 60) ?? '';
  const name = base ? t('project.assistant-default-name', { name: base }) : t('project.assistant-fallback-name');
  const taken = new Set(agents.map(entry => resolveText(agentName(entry)).trim().toLowerCase()));
  let candidate = name;
  for (let index = 2; taken.has(candidate.toLowerCase()); index++) candidate = `${name} ${index}`;
  return candidate.slice(0, 80);
}

export function bindProjectDialog(onSaved) {
  const get = id => document.getElementById('project-' + id);
  const dialog = get('dialog');
  const form = get('create-form');
  const fields = get('create-fields');
  const assistant = get('create-assistant');
  const name = get('create-name');
  const path = get('create-path');
  const classification = get('create-classification');
  const helper = get('create-helper');
  const consent = get('create-confirm');
  const capabilities = get('create-capabilities');
  const status = get('create-status');
  const submit = get('create-submit');
  const cancel = get('create-cancel');
  const picker = get('pick-folder');
  const host = get('create-host');
  const cloneFields = get('create-clone');
  const repoUrl = get('create-repo-url');
  const repoUser = get('create-repo-username');
  const repoToken = get('create-repo-token');
  let snapshot, controller, opener, saving;
  const selected = () => snapshot.agents.find(({ id }) => id === assistant.value);

  // Capability groups follow the owner's order: Skills, MCP, knowledge bases and RAG (DECISIONS 2026-11-27 Project dialog cleanup).
  function grantGroup(title, note) {
    const group = document.createElement('fieldset');
    const legend = document.createElement('legend');
    setText(legend, title);
    group.append(legend);
    if (note) {
      const small = document.createElement('small');
      setText(small, note);
      group.append(small);
    }
    capabilities.append(group);
    return group;
  }

  function grantList(key, title, items, previous, always = false) {
    if (!items.length && !always) return;
    const group = grantGroup(title, items.length ? '' : message('project.group-empty'));
    group.dataset.group = key;
    for (const { id, name } of items) {
      const label = document.createElement('label');
      label.className = 'agent-checkbox';
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.name = key;
      checkbox.value = id;
      checkbox.checked = previous?.includes(id) ?? false;
      const text = document.createElement('span');
      setText(text, name);
      label.append(checkbox, text);
      group.append(label);
    }
  }

  function helperChoices(source) {
    const confidential = classification.value === 'confidential';
    helper.replaceChildren(optionText(message('project.no-helper'), 'gateway'));
    if (!confidential) for (const { provider, enabled, name } of snapshot.externalModels) {
      if (!enabled && provider !== source) continue;
      const option = optionText(name, provider);
      const logo = providerLogo(provider);
      if (logo) option.prepend(logo);
      helper.append(option);
    }
    helper.value = [...helper.options].some(option => option.value === source) ? source : 'gateway';
    helper.disabled = confidential;
    setText(get('create-helper-permission'), confidential ? message('project.helper-confidential') : message('project.helper-denied'));
  }

  function useAssistant() {
    const entry = selected();
    get('create-name-label').hidden = name.hidden = name.disabled = Boolean(entry);
    helperChoices(entry?.modelSource);
    capabilities.replaceChildren();
    grantList('skills', message('agents.skills'), snapshot.skills, entry?.skills, true);
    grantList('mcpGrants', message('project.mcp'), snapshot.tools.filter(tool =>
      tool.enabled && !tool.paused && tool.projects.includes('default') || entry?.mcpGrants.includes(tool.id)), entry?.mcpGrants, true);
    grantList('knowledgeReads', message('agents.read-vaults'),
      snapshot.vaults.map(({ id, title }) => ({ id, name: title })), entry?.knowledgeReads, true);
    const rag = grantGroup(message('project.rag'), message('project.rag-soon'));
    rag.disabled = true;
    rag.dataset.group = 'rag';
    grantList('workflows', message('agents.workflows'), snapshot.workflows, entry?.workflows);
  }

  const cloning = () => form.elements.repositoryMode.value === 'clone';
  const showClone = () => {
    cloneFields.hidden = !cloning();
    repoUrl.required = cloning();
    if (!cloning()) repoToken.value = '';
  };
  for (const radio of form.elements.repositoryMode) radio.addEventListener('change', showClone);
  assistant.addEventListener('change', useAssistant);
  classification.addEventListener('change', () => { consent.checked = false; helperChoices(helper.value); });
  path.addEventListener('input', () => { consent.checked = false; });
  picker.addEventListener('click', async () => {
    const { signal } = controller;
    picker.disabled = true;
    setText(status, message('biBuilder.openingPicker'));
    try {
      const { folder } = await request('/api/agents/project-folder-picker', { data: { locale: getLocale() }, signal });
      if (folder) { path.value = folder; consent.checked = false; }
      setText(status, folder ? '' : message('biBuilder.pickerCancelled'));
      path.focus();
    } catch (error) { if (!signal.aborted) setText(status, errorText(error)); }
    finally { if (!signal.aborted) picker.disabled = false; }
  });
  cancel.addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', event => { if (saving) event.preventDefault(); });
  dialog.addEventListener('close', () => {
    controller.abort();
    opener?.focus();
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (saving || picker.disabled) return;
    const entry = selected();
    const values = new FormData(form);
    const repository = cloning() ? { mode: 'clone', url: repoUrl.value.trim(),
      ...(repoUser.value.trim() || repoToken.value ? { username: repoUser.value.trim(), token: repoToken.value } : {}) } : undefined;
    const data = { modelSource: helper.value, skills: values.getAll('skills'), knowledgeReads: values.getAll('knowledgeReads'),
      mcpGrants: values.getAll('mcpGrants'), workflows: values.getAll('workflows'),
      projectFolder: { path: path.value.trim(), mode: 'review', classification: classification.value, confirm: consent.checked,
        defaultBranch: get('create-branch').value.trim() || null, hostId: host.value, ...(repository && { repository }) } };
    if (entry) Object.assign(data, { action: 'edit', revision: entry.revision });
    else Object.assign(data, { name: name.value.trim() || defaultAssistantName(repository?.url, path.value, snapshot.agents),
      revision: snapshot.revision });
    saving = fields.disabled = submit.disabled = cancel.disabled = true;
    setText(status, repository ? message('project.cloning') : message('project.saving'));
    let result;
    try {
      result = await request('/api/agents' + (entry ? '/' + entry.id : ''), { data, signal: controller.signal });
    } catch (error) { setText(status, errorText(error)); }
    finally {
      saving = fields.disabled = submit.disabled = cancel.disabled = false;
      repoToken.value = '';
    }
    if (result) {
      dialog.close();
      onSaved(result.agent.id);
    }
  });
  return async trigger => {
    opener = trigger;
    controller = new AbortController();
    const { signal } = controller;
    form.reset();
    showClone();
    picker.disabled = false;
    fields.disabled = submit.disabled = true;
    capabilities.replaceChildren();
    setText(status, message('ui.loading'));
    dialog.showModal();
    try {
      snapshot = await request('/api/agents', { signal });
      if (signal.aborted) return;
      const candidates = snapshot.agents.filter(entry => entry.state === 'active' && entry.role === 'specialist' && !entry.projectFolder);
      assistant.replaceChildren(optionText(message('project.new-assistant'), ''), ...candidates.map(entry => optionText(agentName(entry), entry.id)));
      host.replaceChildren(...(snapshot.hosts ?? [{ id: 'local' }]).map(({ id, label }) =>
        optionText(id === 'local' ? message('project.host-local') : label, id)));
      host.value = 'local';
      useAssistant();
      fields.disabled = submit.disabled = false;
      setText(status, '');
      path.focus();
    } catch (error) { if (!signal.aborted) setText(status, errorText(error)); }
  };
}
