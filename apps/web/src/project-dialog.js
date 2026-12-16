import { errorText, request } from './api.js';
import { agentName, vaultChoiceName } from './agents.js';
import { getLocale, joinText, message, optionText, setText, t } from './i18n.js';
import { providerLogo } from './provider-logos.js';
import { followWorkflowDefault } from './workflow-grants.js';

const codingHelpers = ['claude_code', 'codex_cli', 'gemini_cli', 'cursor_agent', 'antigravity_cli', 'copilot_cli'];
const codingSkills = new Set([
  'hermes-test-driven-development', 'hermes-systematic-debugging', 'web-test', 'agent-browser',
  'oh-my-opencode-slim', 'clonedeps', 'codemap', 'worktrees', 'deepwork', 'reflect', 'verification-planning',
  'step-back', 'simplify', 'slim-simplify', 'deanchor', 'ai-estimates',
  'verification-before-completion', 'requesting-code-review', 'receiving-code-review', 'writing-plans', 'executing-plans',
  'security-and-hardening', 'deprecation-and-migration', 'incremental-implementation',
]);

export function bindProjectDialog(onSaved) {
  const get = id => document.getElementById('project-' + id);
  const dialog = get('dialog');
  const form = get('create-form');
  const fields = get('create-fields');
  const assistant = get('create-assistant');
  const name = get('create-name');
  const projectName = get('create-project-name');
  const instructions = get('create-instructions');
  const path = get('create-path');
  const preview = get('create-preview');
  const confidential = get('create-confidential');
  const helper = get('create-helper');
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
  let snapshot, controller, opener, saving, previewPath, previewRequest, previewTimer, preferredHelper, proposed, workflowDefault;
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

  // A project marked 機密專案 is never processed by an external helper (owner decision 2026-12-07), so it offers the
  // Gateway only. The owner's helper choice comes back when the box is cleared.
  function helperChoices(source) {
    helper.replaceChildren(optionText(message('project.no-helper'), 'gateway'));
    for (const { provider, enabled, name } of confidential.checked ? [] : snapshot.externalModels) {
      if (!enabled && provider !== source) continue;
      const option = optionText(name, provider);
      const logo = providerLogo(provider);
      if (logo) option.prepend(logo);
      helper.append(option);
    }
    helper.value = [...helper.options].some(option => option.value === source) ? source : 'gateway';
    setText(get('create-helper-permission'), message('project.helper-denied'));
  }

  function useAssistant() {
    const entry = selected();
    get('create-name-label').hidden = name.hidden = name.disabled = Boolean(entry);
    get('create-instructions-label').hidden = instructions.hidden = instructions.disabled = Boolean(entry);
    preferredHelper = entry?.modelSource ?? codingHelpers.find(provider =>
      snapshot.externalModels.some(model => model.provider === provider && model.available)) ?? 'gateway';
    helperChoices(preferredHelper);
    capabilities.replaceChildren();
    const skills = entry?.skills ?? snapshot.skills.filter(({ id }) => codingSkills.has(id)).map(({ id }) => id);
    grantList('skills', message('agents.skills'), snapshot.skills, skills, true);
    grantList('mcpGrants', message('project.mcp'), snapshot.tools.filter(tool =>
      tool.enabled && !tool.paused && tool.projects.includes('default') || entry?.mcpGrants.includes(tool.id)), entry?.mcpGrants, true);
    grantList('knowledgeReads', message('agents.read-vaults'),
      snapshot.vaults.map(vault => ({ id: vault.id, name: vaultChoiceName(vault) })), entry?.knowledgeReads, true);
    const rag = grantGroup(message('project.rag'), message('project.rag-soon'));
    rag.disabled = true;
    rag.dataset.group = 'rag';
    workflowDefault = undefined;
    grantList('workflows', message('agents.workflows'), snapshot.workflows, entry?.workflows ?? followDefault());
  }

  // A new assistant shows the default Workflows of the chosen helper until the owner changes them (workflow-grants.js).
  function followDefault() {
    const boxes = [...capabilities.querySelectorAll('input[name="workflows"]')];
    const next = followWorkflowDefault(boxes.filter(box => box.checked).map(box => box.value), workflowDefault, helper.value,
      snapshot.workflows);
    workflowDefault = next.applied;
    for (const box of boxes) box.checked = next.workflows.includes(box.value);
    return next.workflows;
  }

  const cloning = () => form.elements.repositoryMode.value === 'clone';
  function showClone() {
    cloneFields.hidden = !cloning();
    repoUrl.required = cloning();
    if (!cloning()) repoToken.value = '';
  }

  function updatePreview() {
    clearTimeout(previewTimer);
    previewRequest?.abort();
    previewPath = path.value.trim();
    submit.disabled = !previewPath || saving;
    setText(preview, previewPath);
    if (previewPath || cloning() && !repoUrl.value.trim()) return;
    const requestController = new AbortController();
    previewRequest = requestController;
    const signal = AbortSignal.any([controller.signal, requestController.signal]);
    const data = { name: projectName.value.trim(), assistantName: selected()?.name ?? name.value.trim(), locale: getLocale(),
      ...(cloning() && { repositoryUrl: repoUrl.value.trim() }) };
    previewTimer = setTimeout(async () => {
      try {
        const result = await request('/api/agents/project-folder-preview', { data, signal });
        if (signal.aborted) return;
        previewPath = result.path;
        setText(preview, previewPath);
        submit.disabled = saving;
      } catch (error) { if (!signal.aborted) setText(preview, errorText(error)); }
    }, 150);
  }

  for (const radio of form.elements.repositoryMode) radio.addEventListener('change', () => { showClone(); updatePreview(); });
  assistant.addEventListener('change', () => { useAssistant(); updatePreview(); });
  confidential.addEventListener('change', () => { helperChoices(preferredHelper); if (!selected()) followDefault(); });
  helper.addEventListener('change', () => { preferredHelper = helper.value; if (!selected()) followDefault(); });
  for (const input of [path, name, projectName, repoUrl]) input.addEventListener('input', updatePreview);
  picker.addEventListener('click', async () => {
    const { signal } = controller;
    picker.disabled = true;
    setText(status, message('biBuilder.openingPicker'));
    try {
      const { folder } = await request('/api/agents/project-folder-picker', { data: { locale: getLocale() }, signal });
      if (folder) { path.value = folder; updatePreview(); }
      setText(status, folder ? '' : message('biBuilder.pickerCancelled'));
      path.focus();
    } catch (error) { if (!signal.aborted) setText(status, errorText(error)); }
    finally { if (!signal.aborted) picker.disabled = false; }
  });
  cancel.addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', event => { if (saving) event.preventDefault(); });
  dialog.addEventListener('close', () => {
    // The close event is queued. A quick reopen may already own the dialog, its request and its proposal.
    if (dialog.open) return;
    clearTimeout(previewTimer);
    controller.abort();
    if (proposed) void proposed.decline();
    proposed = undefined;
    opener?.focus();
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (proposed && (!event.isTrusted || !navigator.userActivation.isActive || selected())) return;
    if (saving || picker.disabled || !previewPath) return;
    const entry = selected();
    const values = new FormData(form);
    const repository = cloning() ? { mode: 'clone', url: repoUrl.value.trim(),
      ...(repoUser.value.trim() || repoToken.value ? { username: repoUser.value.trim(), token: repoToken.value } : {}) } : undefined;
    const data = { modelSource: helper.value, skills: values.getAll('skills'), knowledgeReads: values.getAll('knowledgeReads'),
      mcpGrants: values.getAll('mcpGrants'), workflows: values.getAll('workflows'), workflowsShown: snapshot.workflows.map(({ id }) => id),
      projectCreation: { name: projectName.value.trim(), locale: getLocale(), ...(!path.value.trim() && { expectedPath: previewPath }) },
      projectFolder: { path: path.value.trim(), mode: 'review', classification: confidential.checked ? 'confidential' : 'unclassified', confirm: true,
        defaultBranch: get('create-branch').value.trim() || null, hostId: host.value, ...(repository && { repository }) } };
    if (entry) Object.assign(data, { action: 'edit', revision: entry.revision });
    else Object.assign(data, { name: name.value.trim(), instructions: instructions.value.trim(), revision: snapshot.revision });
    saving = fields.disabled = submit.disabled = cancel.disabled = true;
    submit.setAttribute('aria-busy', 'true');
    setText(submit, entry ? message('project.binding') : message('project.creating'));
    const preparation = repository ? message('project.cloning-and-preparing') : message('server.project-folder-preparing');
    setText(status, entry ? joinText([preparation, message('project.preparing-edits')], ' ') : preparation);
    let result;
    try {
      result = await request('/api/agents' + (entry ? '/' + entry.id : ''), { data, signal: controller.signal,
        proposal: proposed?.continuation });
    } catch (error) {
      setText(status, errorText(error));
      if (error.detail?.code === 'project-path-changed') updatePreview();
    }
    finally {
      saving = fields.disabled = cancel.disabled = false;
      submit.removeAttribute('aria-busy');
      setText(submit, message('project.create-title'));
      submit.disabled = !previewPath;
      repoToken.value = '';
    }
    if (result) {
      dialog.close();
      onSaved(result.agent.id);
    }
  });
  return async (trigger, proposal) => {
    // Settle the previous opening when its queued close event has not run yet.
    clearTimeout(previewTimer);
    controller?.abort();
    if (proposed && proposed !== proposal) void proposed.decline();
    opener = trigger;
    proposed = proposal;
    controller = new AbortController();
    const { signal } = controller;
    form.reset();
    instructions.value = t('project.coding-instructions');
    showClone();
    previewPath = '';
    setText(preview, '');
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
      if (proposed) {
        const { prefill } = proposed;
        projectName.value = prefill.name;
        path.value = prefill.path ?? '';
        if (prefill.url) {
          form.elements.repositoryMode.value = 'clone';
          repoUrl.value = prefill.url;
          showClone();
        }
      }
      fields.disabled = false;
      updatePreview();
      setText(status, '');
      projectName.focus();
    } catch (error) { if (!signal.aborted) setText(status, errorText(error)); }
  };
}
