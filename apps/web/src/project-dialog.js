import { errorText, request } from './api.js';
import { agentName } from './agents.js';
import { getLocale, message, optionText, setText } from './i18n.js';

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
  let snapshot, controller, opener, saving;
  const selected = () => snapshot.agents.find(({ id }) => id === assistant.value);

  function grantList(key, title, items, previous) {
    if (!items.length) return;
    const group = document.createElement('fieldset');
    const legend = document.createElement('legend');
    setText(legend, title);
    group.append(legend);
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
    capabilities.append(group);
  }

  function helperChoices(source) {
    const confidential = classification.value === 'confidential';
    helper.replaceChildren(optionText(message('project.no-helper'), 'gateway'));
    if (!confidential) for (const { provider, enabled, name } of snapshot.externalModels) {
      if (enabled || provider === source) helper.append(optionText(name, provider));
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
    grantList('workbookWrite', message('agents.tab-ability'), [{ id: 'workbook', name: message('agents.workbook-write') }],
      entry?.workbookWrite ? ['workbook'] : []);
    grantList('skills', message('agents.skills'), snapshot.skills, entry?.skills);
    grantList('knowledgeReads', message('agents.read-vaults'),
      snapshot.vaults.map(({ id, title }) => ({ id, name: title })), entry?.knowledgeReads);
    grantList('mcpGrants', message('ui.external-tools'), snapshot.tools.filter(tool =>
      tool.enabled && !tool.paused && tool.projects.includes('default') || entry?.mcpGrants.includes(tool.id)), entry?.mcpGrants);
    grantList('workflows', message('agents.workflows'), snapshot.workflows, entry?.workflows);
  }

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
    const data = { modelSource: helper.value, skills: values.getAll('skills'), knowledgeReads: values.getAll('knowledgeReads'),
      workbookWrite: values.has('workbookWrite'), mcpGrants: values.getAll('mcpGrants'), workflows: values.getAll('workflows'),
      projectFolder: { path: path.value.trim(), mode: 'review', classification: classification.value, confirm: consent.checked,
        testCommand: get('create-test').value.trim() || null, defaultBranch: get('create-branch').value.trim() || null } };
    if (entry) Object.assign(data, { action: 'edit', revision: entry.revision });
    else Object.assign(data, { name: name.value, revision: snapshot.revision });
    saving = fields.disabled = submit.disabled = cancel.disabled = true;
    setText(status, message('project.saving'));
    let result;
    try {
      result = await request('/api/agents' + (entry ? '/' + entry.id : ''), { data, signal: controller.signal });
    } catch (error) { setText(status, errorText(error)); }
    finally { saving = fields.disabled = submit.disabled = cancel.disabled = false; }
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
      useAssistant();
      fields.disabled = submit.disabled = false;
      setText(status, '');
      path.focus();
    } catch (error) { if (!signal.aborted) setText(status, errorText(error)); }
  };
}
