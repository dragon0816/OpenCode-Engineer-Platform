import { errorText, request } from './api.js';
import { agentName } from './agents.js';
import { assistantsNote } from './bi-publication.js';
import { formatList, getLocale, message, setText, t } from './i18n.js';
import { rememberWorkflowValues, rememberedWorkflowValues, renderWorkflowFields, workflowRuntimeFields } from './workflow-form.js';
import { bindSharePlatform } from './share-platform.js';
import { bindCapabilitySearch, capabilityAction as action, capabilityBadge, capabilityCard, capabilityGroup, nameFromSlug } from './capability-cards.js';
import { bindSkillDetails } from './skill-details.js';
import { proofSection } from './builder-review.js';
import { bindTabs } from './tabs.js';
import { exportCapability } from './capability-files.js';

const find = (id) => document.getElementById(id);
const endpoint = '/api/capabilities/';
const groups = new Map([
  ['business-cards', message('capabilities.group-cards')],
  ['engineering', message('capabilities.group-engineering')],
  ['custom', message('capabilities.group-custom')],
]);
const workflowNames = new Map([
  ['business-cards/add-card', message('capabilities.title-add-card')],
  ['business-cards/add-from-signature', message('capabilities.title-add-signature')],
  ['business-cards/edit-person', message('capabilities.title-edit-person')],
  ['business-cards/find', message('capabilities.title-find-card')],
  ['business-cards/list', message('capabilities.title-list-cards')],
  ['business-cards/history', message('capabilities.title-card-history')],
  ['business-cards/proposals', message('capabilities.title-card-proposals')],
  ['business-cards/set-reporting-line', message('capabilities.title-set-line')],
  ['business-cards/remove-reporting-line', message('capabilities.title-remove-line')],
  ['business-cards/set-status', message('capabilities.title-set-status')],
  ['business-cards/store-candidates', message('capabilities.title-store-cards')],
  ['business-cards/undo', message('capabilities.title-undo-card')],
  ['business-cards/harvest-signatures', message('capabilities.title-harvest-signatures')],
  ['business-cards/org-chart', message('capabilities.title-org-chart')],
  ['engineering/run-python', message('capabilities.title-run-python')],
  ['engineering/coding-change', message('capabilities.title-coding-change')],
  ['engineering/rs-ncc-improvement-plan', message('capabilities.title-improvement-plan')],
]);
const skillNames = new Map([
  ['hermes-computer-use', message('capabilities.skill-title-computer-use')],
  ['hermes-docx', message('capabilities.skill-title-word')],
  ['hermes-github', message('capabilities.skill-title-github')],
  ['hermes-grounded-citations', message('capabilities.skill-title-citations')],
  ['hermes-pdf', message('capabilities.skill-title-pdf')],
  ['hermes-powerpoint', message('capabilities.skill-title-powerpoint')],
  ['hermes-systematic-debugging', message('capabilities.skill-title-debugging')],
  ['hermes-test-driven-development', message('capabilities.skill-title-tdd')],
  ['hermes-xlsx', message('capabilities.skill-title-excel')],
  ['oep-skill-creator', message('capabilities.skill-title-creator')],
  ['business-cards', message('capabilities.skill-title-cards')],
]);
const skillCategories = new Map([
  ['planning', message('capabilities.skill-category-planning')],
  ['coding', message('capabilities.skill-category-coding')],
  ['review', message('capabilities.skill-category-review')],
  ['thinking', message('capabilities.skill-category-thinking')],
  ['documents', message('capabilities.skill-category-documents')],
  ['design', message('capabilities.skill-category-design')],
  ['web', message('capabilities.skill-category-web')],
  ['oep', message('capabilities.skill-category-oep')],
]);
const workflowStates = {
  installed: [message('capabilities.workflow-state-approved'), 'active', message('capabilities.workflow-run')],
  draft: [message('capabilities.workflow-state-draft'), 'neutral', message('capabilities.workflow-review-draft')],
  'needs-approval': [message('capabilities.workflow-needs-approval'), 'pending', message('capabilities.workflow-review-approval')],
};

function workflowTitle(id, title) {
  const family = id.split('@')[0];
  return title || workflowNames.get(family) || nameFromSlug(family.split('/').at(-1));
}

function element(tag, content, className) {
  const node = document.createElement(tag);
  if (content !== undefined) setText(node, content);
  if (className) node.className = className;
  return node;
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

export function bindCapabilityTabs(view, loadMcp, openPanel, openKnowledge, openSkillChat, activateKnowledge, reviewPlugin) {
  const openShare = bindSharePlatform(openPanel, () => !find('capability-workflows').hidden, reviewPlugin);
  const assistant = find('skill-assistant');
  const skillDetails = bindSkillDetails(openPanel, openSkillChat, () => refreshSection('skills'));
  const skillList = find('skills-list');
  const workflowList = find('workflows-list');
  const knowledgeList = find('published-knowledge-list');
  const filterSkills = bindCapabilitySearch(find('skill-search'), skillList, find('skill-state-filter'));
  const filterWorkflows = bindCapabilitySearch(find('workflow-search'), workflowList, find('workflow-state-filter'));
  const filterKnowledge = bindCapabilitySearch(find('published-knowledge-search'), knowledgeList);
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

  function renderSkills({ skills, drafts, assistants, pluginSkills = [] }) {
    const current = assistant.value || 'main';
    const expanded = new Set([...skillList.querySelectorAll('details[data-skill][open]')].map(item => item.dataset.skill));
    assistant.replaceChildren(...assistants.map(item => {
      const name = agentName(item);
      const option = element('option', name);
      option.toggleAttribute('data-ui-content', typeof name === 'string');
      option.value = item.id;
      return option;
    }));
    assistant.value = assistants.some(({ id }) => id === current) ? current : 'main';
    // Built-in Skills follow their place in the default set, one group per category; then the owner's own Skills.
    const categoryOf = skill => skill.bundled ? (skillCategories.has(skill.category) ? skill.category : 'bundled') : 'custom';
    const placed = skills.map((skill, index) => ({ skill, index, order: skill.bundled ? skill.order ?? Infinity : Infinity }))
      .sort((a, b) => a.order - b.order || a.index - b.index).map(({ skill }) => skill);
    const skillGroups = [...new Set(placed.map(categoryOf))].sort((a, b) => Number(a === 'custom') - Number(b === 'custom'))
      .map(category => capabilityGroup(category === 'custom' ? groups.get('custom') : skillCategories.get(category) ?? message('capabilities.group-bundled'),
        placed.filter(skill => categoryOf(skill) === category).map(skillCard)));
    if (drafts.length) {
      skillGroups.unshift(capabilityGroup(message('capabilities.skill-drafts'), drafts.map(({ name, revision, state, description }) => {
        const title = skillNames.get(name) ?? nameFromSlug(name);
        const ready = state === 'checked';
        const [text, tone, label] = workflowStates[ready ? 'needs-approval' : 'draft'];
        const card = capabilityCard({ title, identity: name + '@' + revision, description,
          state: ready ? 'needs-approval' : 'draft', badge: capabilityBadge(text, tone) });
        const review = action(label, () => void skillDetails.revisionPanel(name, title, revision, review));
        review.className = 'button-primary';
        review.dataset.featureFocus = 'skill-' + name + '@' + revision;
        card.append(review);
        return card;
      })));
    }
    // A plugin's Skills come with the plugin: read-only here, on where the plugin is enabled (PROPOSAL_APPLICATIONS_AND_PLUGINS C.2).
    for (const plugin of [...new Set(pluginSkills.map(skill => skill.plugin))]) {
      skillGroups.push(capabilityGroup(message('capabilities.from-plugin', { plugin }), pluginSkills.filter(skill => skill.plugin === plugin)
        .map(({ name, description, enabledFor, state }) => {
          const on = state === 'ready' && enabledFor.includes(assistant.value);
          const card = capabilityCard({ title: name, identity: name, description, state: on ? 'enabled' : 'disabled',
            badge: capabilityBadge(message(on ? 'jobs.enabled' : 'chat.disabled'), on ? 'active' : 'neutral') });
          card.dataset.pluginSkill = name;
          card.append(element('p', message('capabilities.plugin-skill-note', { plugin }), 'capability-description'));
          return card;
        })));
    }
    replaceList(skillList, skillGroups, message('capabilities.skill-empty'));
    filterSkills();

    function skillCard(skill) {
      const { name, description, revision, enabledFor } = skill;
      const id = assistant.value;
      const checked = enabledFor.includes(id);
      const title = skillNames.get(name) ?? nameFromSlug(name);
      const row = capabilityCard({ title, identity: name + '@' + revision, description, state: checked ? 'enabled' : 'disabled',
        badge: capabilityBadge(message(checked ? 'jobs.enabled' : 'chat.disabled'), checked ? 'active' : 'neutral') });
      if (skill.keptDefault) row.append(element('p', message('capabilities.skill-kept-default'), 'capability-description'));
      const controls = element('div', undefined, 'plugin-actions');
      const toggle = element('input');
      toggle.type = 'checkbox';
      toggle.checked = checked;
      const label = element('label');
      const labelText = element('span', message('capabilities.skill-enable', { name: title }));
      labelText.dataset.uiContent = '';
      label.append(toggle, labelText);
      toggle.addEventListener('change', () => {
        toggle.checked = checked;
        void mutate('skills', 'enable', { data: { name, assistant: id, enabled: !checked } }, `skill-enable-${name}`);
      });
      toggle.id = `skill-enable-${name}`;
      controls.append(label);
      const open = action(message('capabilities.skill-details'), () => void skillDetails.detail(skill, title, id, open));
      open.className = 'button-primary';
      open.dataset.featureFocus = 'skill-' + name;
      const manage = element('details', undefined, 'capability-item-details');
      manage.dataset.skill = name;
      manage.open = expanded.has(name);
      // A built-in Skill is on every OEP, so only the owner's own Skills offer 匯出成檔案.
      // 上傳到市集: as a Skill package when the Marketplace takes uploads, else as a Skill manifest (contract v2 §2.2).
      const exportFile = skill.bundled ? [] : [action(message('capabilityFiles.export'), () =>
        void exportCapability('skill', { name }, find('skills-status'))), action(message('share.upload-to-marketplace'), () =>
        document.dispatchEvent(new CustomEvent('oep:marketplace-publish', { detail: { kinds: ['skill_package', 'skill'], ids: { skill_package: 'skill:' + name, skill: name } } })))];
      manage.append(element('summary', message('capabilities.manage')), controls, ...exportFile,
        action(message('capabilities.uninstall'), () => {
          if (window.confirm(t('capabilities.skill-remove-confirm', { name }))) {
            void mutate('skills', 'remove', { data: { name } }, find('skill-add').firstElementChild);
          }
        }));
      row.append(open, manage);
      return row;
    }
  }

  function renderWorkflows(workflows) {
    const entries = new Map();
    for (const { id, title, description, state, revisionOf } of workflows) {
      const namespace = id.split('/')[0];
      const group = groups.has(namespace) ? namespace : 'custom';
      const [label, tone, primary] = workflowStates[state];
      const row = capabilityCard({ title: workflowTitle(revisionOf || id, title), identity: id, description, state,
        badge: capabilityBadge(label, tone) });
      if (revisionOf) {
        const original = element('small', message('capabilities.revision-of', { id: revisionOf }), 'capability-identity');
        original.dataset.uiContent = '';
        row.append(original);
      }
      const name = workflowTitle(revisionOf || id, title);
      const manage = action(primary, () => void manageWorkflow(id, manage, undefined, 'run'));
      manage.className = 'button-primary';
      manage.dataset.featureFocus = 'workflow-' + id;
      const exportFile = action(message('capabilityFiles.export'), () => void exportCapability('workflow', { id }, find('workflows-status')));
      exportFile.dataset.exportWorkflow = id;
      const share = action(message('share.upload-to-marketplace'), () =>
        document.dispatchEvent(new CustomEvent('oep:marketplace-publish', { detail: { kinds: ['workflow'], id } })));
      share.dataset.shareWorkflow = id;
      if (state !== 'installed') row.append(manage, exportFile, share);
      else {
        const buttons = element('div', undefined, 'plugin-actions');
        manage.dataset.workflowCard = 'run';
        manage.setAttribute('aria-label', t('capabilities.workflow-run-aria', { name }));
        const view = action(message('capabilities.workflow-view'), () => void manageWorkflow(id, view, undefined, 'view'));
        view.dataset.workflowCard = 'view';
        view.setAttribute('aria-label', t('capabilities.workflow-view-aria', { name }));
        buttons.append(manage, view, exportFile, share);
        row.append(buttons);
      }
      if (!entries.has(group)) entries.set(group, []);
      entries.get(group).push(row);
    }
    replaceList(workflowList, [...groups].flatMap(([group, label]) =>
      entries.has(group) ? [capabilityGroup(label, entries.get(group))] : []), message('capabilities.workflow-empty'));
    filterWorkflows();
  }

  async function manageWorkflow(id, opener, offer, initialMode = 'run') {
    const entry = states.get('workflows')?.find(workflow => workflow.id === id);
    const title = workflowTitle(entry?.revisionOf || id, entry?.title);
    const label = entry?.revisionOf ? message('capabilities.revision-title', { title, revision: id.split('@').at(-1) }) : title;
    const offerKey = offer?.run ? '-run-' + offer.run :
      offer?.projectKey ? '-project-' + offer.assistant + '-' + offer.projectKey : offer ? '-chat-' + offer.assistant : '';
    const { body, signal } = openPanel('workflow-' + id + offerKey, label, opener);
    if (body.classList.contains('workflow-preview')) {
      body.workflowMode?.(initialMode);
      return;
    }
    body.classList.add('workflow-preview');
    const send = (operation, data = {}) => request(`${endpoint}workflows/${operation}`, { data: { id, ...data }, signal });
    const fromChat = Boolean(offer && !offer.projectKey && !offer.owner);
    const status = element('p');
    status.setAttribute('role', 'status');
    const definition = element('textarea');
    definition.rows = 12;
    const definitionLabel = labeledDefinition();
    const input = element('fieldset', undefined, 'workflow-fields');
    const settings = element('fieldset', undefined, 'workflow-fields');
    const checkpoint = element('fieldset', undefined, 'workflow-fields');
    checkpoint.hidden = true;
    let readParameters = () => offer?.prefill ?? (offer ? {} : rememberedWorkflowValues(id));
    // An installed Workflow opens to run it ('run') or to read about it ('view'); a draft or chat offer keeps one review layout.
    let mode = initialMode === 'view' ? 'view' : 'run';
    let runtimeFields = [];
    let staticFields = [];
    let readSettings = () => ({});
    const chooser = element('select');
    const enabled = element('input');
    enabled.type = 'checkbox';
    const history = element('ol');
    const log = element('ol');
    const output = element('pre');
    const files = element('ul');
    const outputDetails = element('details', undefined, 'workflow-advanced');
    output.dataset.workflowOutput = '';
    output.dataset.uiContent = '';
    outputDetails.append(element('summary', message('capabilities.workflow-advanced-output')), output);
    outputDetails.hidden = true;
    const result = element('p');
    result.setAttribute('role', 'status');
    const summary = element('div', undefined, 'workflow-summary');
    const installed = capabilityBadge(message('capabilities.working'));
    const description = element('p', entry?.description, 'capability-description');
    description.dataset.uiContent = '';
    const identity = element('small', id, 'capability-identity');
    const revisionOf = element('small', undefined, 'capability-identity');
    const original = action(message('capabilities.revision-open-original'), () => {
      if (state?.revisionOf) void manageWorkflow(state.revisionOf, original);
    });
    identity.dataset.uiContent = '';
    revisionOf.dataset.uiContent = '';
    original.hidden = revisionOf.hidden = true;
    summary.append(installed, description, identity, revisionOf, original);
    // The website allowlist of a Workflow that operates web pages (D6). The owner approves it with the Workflow.
    const webSection = element('section', undefined, 'workflow-web');
    webSection.dataset.workflowWeb = '';
    webSection.hidden = true;
    const advanced = element('details', undefined, 'workflow-advanced');
    const advancedActions = element('div', undefined, 'plugin-actions');
    const revisionHint = element('p', message('capabilities.revision-change-required'), 'muted');
    const change = element('textarea');
    change.rows = 3;
    change.maxLength = 4000;
    const suggest = element('fieldset', undefined, 'workflow-fields');
    const catalog = element('details');
    const capabilities = element('ul');
    catalog.append(element('summary', message('capabilities.workflow-support')), capabilities);
    let state;
    let preview;
    let checked = false;
    let activeRun;
    let taskBusy = false;
    let watcher;
    const stateLabels = {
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
      external: message('capabilities.workflow-effect-external'),
      stage: message('capabilities.workflow-effect-stage'),
      model: message('capabilities.workflow-effect-model') };
    const labeled = (labelText, control) => {
      const label = element('label');
      label.append(element('span', labelText), control);
      return label;
    };
    const hideWhen = () => {
      const lifecycle = state?.approved ? 'installed' : preview && state?.revisionChanged !== false ? 'needs-approval' : 'draft';
      const [label, tone] = workflowStates[lifecycle];
      setText(installed, label);
      installed.dataset.tone = tone;
      save.hidden = state?.approved === true || state?.published === true || state?.builtIn === true;
      // A draft runs on the owner's Run click, which also installs it; preview and install-without-running stay optional.
      approve.hidden = state?.approved === true;
      run.hidden = !state;
      revise.hidden = !state?.approved || state.builtIn || Boolean(offer);
      discard.hidden = !state?.revisionOf || state.approved;
      suggest.hidden = !state?.revisionOf || state.approved || Boolean(offer);
      revisionHint.hidden = suggest.hidden || state?.revisionChanged !== false;
      change.disabled = taskBusy;
      propose.disabled = taskBusy || Boolean(watcher) || !change.value.trim();
      permission.hidden = state?.approved !== true;
      cancel.hidden = !activeRun || !['running', 'awaiting-input'].includes(activeRun.status);
      approve.disabled = !preview || state?.revisionChanged === false || taskBusy || Boolean(watcher);
      for (const control of [save, check, dryRun, run, enabled, saveSettings]) control.disabled = !state || taskBusy || Boolean(watcher);
      if (state?.missingSettings?.length) dryRun.disabled = run.disabled = true;
      if (!state?.approved && state?.revisionChanged === false) run.disabled = true;
      const primary = state?.approved || preview && state?.revisionChanged !== false ? run : checked ? dryRun : check;
      for (const button of [check, dryRun, approve, run]) button.classList.toggle('button-primary', button === primary);
      if (offer) {
        for (const element of [advanced, check, dryRun, approve, permission, settings]) element.hidden = true;
        chooser.disabled = true;
      }
      const current = layout();
      const selected = state?.assistants?.find(item => item.id === chooser.value);
      permissionHint.hidden = permission.hidden || !selected?.defaultGrant;
      toRun.hidden = current !== 'view';
      toView.hidden = current !== 'run';
      input.hidden = runtimeFields.length === 0 || current === 'view';
      settings.hidden = staticFields.length === 0 || Boolean(offer);
      settingsDisclosure.hidden = staticFields.length === 0;
      if (current === 'view') run.hidden = permission.hidden = permissionHint.hidden = assistantLabel.hidden = true;
      else assistantLabel.hidden = false;
      if (current === 'run') revise.hidden = true;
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
      void refreshSection('workflows');
      return true;
    };
    const tryRun = (operation) => work(async () => {
      if (!await putDefinition()) return;
      const parameters = readParameters(true);
      if (!parameters) return;
      if (!offer) rememberWorkflowValues(id, runtimeFields, parameters);
      const installing = operation === 'run' && state?.approved !== true;
      const job = await send(operation, { assistant: chooser.value, parameters, ...(fromChat && { fromChat }) });
      preview = undefined;
      showRun(job.id);
      if (installing) {
        await refresh();
        void refreshSection('workflows');
      }
    });
    const save = action(message('capabilities.workflow-save-draft'), () => void work(async () => {
      if (await putDefinition()) setText(status, message('capabilities.saved'));
    }));
    const check = action(message('capabilities.workflow-check'), () => void work(async () => {
      if (!await putDefinition()) return;
      await send('check');
      checked = true;
      setText(status, message('capabilities.workflow-checked'));
    }));
    const dryRun = action(message('capabilities.workflow-preview'), () => void tryRun('preview'));
    const run = action(message('capabilities.workflow-run'), () => void tryRun('run'));
    const revise = action(message('capabilities.revise'), () => void work(async () => {
      const draft = await send('revise');
      await refreshSection('workflows');
      if (!signal.aborted) void manageWorkflow(draft.id, revise);
    }));
    revise.dataset.workflowAction = 'revise';
    const propose = action(message('capabilities.revision-suggest'), () => void work(async () => {
      // The button is the owner's request to ask the model; no second confirmation (DECISIONS 2026-11-30, 1.0.23 gates).
      if (!await putDefinition()) return;
      const result = await send('suggest-revision', { change: change.value.trim() });
      definition.value = JSON.stringify(result.definition, null, 2);
      definition.dispatchEvent(new Event('input'));
      advanced.open = true;
      definition.focus();
      setText(status, message('capabilities.revision-suggestion-ready'));
    }));
    propose.dataset.workflowAction = 'suggest';
    suggest.append(labeled(message('capabilities.revision-instructions'), change), propose);
    change.addEventListener('input', hideWhen);
    const discard = action(message('capabilities.revision-discard'), () => void work(async () => {
      if (!window.confirm(t('capabilities.revision-discard-confirm'))) return;
      await send('discard-revision');
      void refreshSection('workflows');
      find('panel-tabs').querySelector('[aria-selected=true] + .close-tab')?.click();
    }));
    discard.dataset.workflowAction = 'discard';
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
      const parameters = readParameters();
      await send('settings', { values });
      const kept = offer ? [] : rememberWorkflowValues(id, runtimeFields, parameters);
      await refresh();
      const saved = [...staticFields.filter(field => Object.hasOwn(values, field.name)), ...kept].map(field => field.label);
      setText(status, saved.length ? message('capabilities.workflow-saved-fields', { fields: formatList(saved) }) : message('capabilities.saved'));
    }));
    saveSettings.dataset.workflowAction = 'settings';
    const approve = action(message('capabilities.workflow-approve'), () => void work(async () => {
      if (!preview) return;
      const previewID = preview;
      if (!await putDefinition()) return;
      await send('approve', { preview: previewID });
      await refresh();
      void refreshSection('workflows');
    }));
    const cancel = action(message('capabilities.workflow-cancel'), () => void work(async () => {
      await send('cancel', { run: activeRun.id });
      showRun(activeRun.id);
    }));
    const permission = element('label', undefined, 'workflow-chat-permission');
    permission.append(enabled, element('span', message('capabilities.workflow-enable-chat')));
    const permissionHint = element('small', message('capabilities.workflow-enable-chat-default'), 'muted');
    permissionHint.dataset.workflowDefaultGrant = '';
    const assistantLabel = labeled(message('capabilities.workflow-assistant'), chooser);
    chooser.dataset.workflowAssistant = '';
    // Mode switch, version and source line, the steps the Workflow uses, and where settings go in run mode.
    const modeBar = element('div', undefined, 'plugin-actions');
    const toRun = action(message('capabilities.workflow-run'), () => setMode('run'));
    toRun.className = 'button-primary';
    toRun.dataset.workflowMode = 'run';
    const toView = action(message('capabilities.workflow-view'), () => setMode('view'));
    toView.dataset.workflowMode = 'view';
    modeBar.append(toRun, toView);
    const source = element('p', undefined, 'muted');
    source.dataset.workflowSource = '';
    const steps = element('ol');
    steps.dataset.workflowSteps = '';
    const stepsSection = element('section');
    stepsSection.append(element('h3', message('capabilities.workflow-steps')), steps);
    const settingsNote = element('p', message('capabilities.workflow-settings-required'), 'muted');
    settingsNote.dataset.workflowSettingsNote = '';
    const settingsDisclosure = element('details', undefined, 'workflow-advanced');
    settingsDisclosure.dataset.workflowSettingsDisclosure = '';
    const settingsSummary = element('summary', message('capabilities.workflow-settings-disclosure'));
    const controls = element('div', undefined, 'plugin-actions');
    check.dataset.workflowAction = 'check';
    dryRun.dataset.workflowAction = 'preview';
    approve.dataset.workflowAction = 'approve';
    run.dataset.workflowAction = 'run';
    installed.dataset.workflowState = '';
    result.dataset.workflowResult = '';
    controls.append(check, dryRun, approve, run, revise);
    advancedActions.append(save, discard);
    advanced.append(element('summary', message('ui.advanced')), definitionLabel, advancedActions, catalog);
    const historyTitle = element('h3', message('capabilities.workflow-history'));
    const logTitle = element('h3', message('capabilities.workflow-log'));
    const runOutput = [historyTitle, history, logTitle, result, checkpoint, cancel, log, outputDetails, files];
    const layout = () => state?.approved === true && !offer ? mode : 'review';
    function arrange() {
      const current = layout();
      const missing = Boolean(state?.missingSettings?.length);
      if (current === 'run') {
        settingsDisclosure.replaceChildren(settingsSummary);
        if (!missing) settingsDisclosure.append(settings);
        body.replaceChildren(modeBar, ...(missing ? [settingsNote, settings] : []), input, assistantLabel, permission,
          permissionHint, controls, status, ...(missing ? [] : [settingsDisclosure]), ...runOutput);
      } else if (current === 'view') {
        body.replaceChildren(modeBar, summary, source, stepsSection, webSection, revisionHint, suggest, settings, controls, status,
          advanced, ...runOutput);
      } else {
        body.replaceChildren(summary, webSection, revisionHint, suggest, settings, input, assistantLabel,
          permission, permissionHint, controls, status, advanced, ...runOutput);
      }
      body.dataset.workflowLayout = current;
    }
    function setMode(next) {
      if (next !== 'run' && next !== 'view') return;
      mode = next;
      arrange();
      hideWhen();
      (mode === 'run' ? input.querySelector('input, select, textarea') ?? run : toRun).focus?.();
    }
    body.workflowMode = setMode;
    arrange();

    function renderWebOrigins(section, web) {
      section.hidden = !web?.origins?.length;
      if (section.hidden) return section.replaceChildren();
      const list = element('ul');
      list.dataset.workflowWebOrigins = '';
      list.replaceChildren(...web.origins.map(origin => {
        const item = element('li');
        const code = element('code', origin);
        code.dataset.uiContent = '';
        item.append(code);
        if (origin.startsWith('http:')) item.append(document.createTextNode(' · '), element('span', message('capabilities.workflow-web-http')));
        return item;
      }));
      section.replaceChildren(element('h3', message('capabilities.workflow-web-title')), list,
        element('p', message('capabilities.workflow-web-note'), 'muted'));
    }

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
    chooser.addEventListener('change', () => { refreshPermission(); hideWhen(); });
    definition.addEventListener('input', () => { preview = undefined; checked = false; hideWhen(); });

    async function refresh() {
      state = await send('inspect');
      // A draft the built-in agent submitted shows its test evidence (proof bundle) in this review panel.
      if (state.proof && !body.querySelector('[data-builder-proof]')) summary.after(proofSection(state.proof));
      definition.readOnly = state.approved || state.published || state.builtIn;
      definition.value = JSON.stringify(state.definition, null, 2);
      setText(description, state.definition.description);
      renderWebOrigins(webSection, state.web);
      original.hidden = revisionOf.hidden = !state.revisionOf;
      if (state.revisionOf) setText(revisionOf, message('capabilities.revision-of', { id: state.revisionOf }));
      if (state.approved && check.parentElement !== advancedActions) {
        advancedActions.append(check, dryRun);
        advanced.open = false;
      }
      const fields = state.fields ?? [];
      // An upload the assistant's passing trial filled starts with that conversation attachment; the owner can pick another.
      runtimeFields = workflowRuntimeFields(state);
      staticFields = fields.filter(field => field.scope === 'static');
      readParameters = renderWorkflowFields(input, runtimeFields, readParameters(), chooseWorkspace, uploadFiles, resolveChoices);
      input.prepend(element('legend', message('capabilities.workflow-input')));
      readSettings = renderWorkflowFields(settings, staticFields, state.settings, chooseWorkspace, uploadFiles);
      settings.prepend(element('legend', message('capabilities.workflow-settings')));
      settings.append(saveSettings);
      setText(source, message('capabilities.workflow-version-source', { version: id.split('@').at(-1),
        source: state.builtIn ? message('capabilities.workflow-source-builtin') : state.revisionOf
          ? message('capabilities.revision-of', { id: state.revisionOf }) : message('capabilities.workflow-source-imported') }));
      const effects = new Map(state.catalog.map(item => [item.target, item.effect]));
      replaceList(steps, (Array.isArray(state.definition?.steps) ? state.definition.steps : []).map((step, index) => {
        const row = element('li');
        const target = element('code', String(step?.capability ?? step?.uses ?? ''));
        target.setAttribute('data-ui-content', '');
        row.append(element('span', message('capabilities.workflow-step', { step: index + 1 })), document.createTextNode(' · '), target);
        const effect = effects.get(step?.capability);
        if (effect) row.append(document.createTextNode(' · '), element('span', effectLabels[effect]));
        return row;
      }), message('capabilities.workflow-no-steps'));
      arrange();
      const previous = offer?.assistant ?? (chooser.value || 'main');
      chooser.replaceChildren(...state.assistants.map(item => {
        const name = agentName(item);
        const option = element('option', name);
        option.toggleAttribute('data-ui-content', typeof name === 'string');
        option.value = item.id;
        return option;
      }));
      if (state.assistants.some(item => item.id === previous)) chooser.value = previous;
      else if (offer) chooser.selectedIndex = -1;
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
      preview = state.latestPreview;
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
              await send('resume', { run: job.id, prompt, parameters, ...(fromChat && { fromChat }) });
              showRun(job.id);
            }));
            resume.dataset.workflowAction = 'resume';
            checkpoint.prepend(headline);
            if (summary) {
              const details = element('details', undefined, 'workflow-advanced');
              const data = element('pre', JSON.stringify(summary, null, 2));
              data.dataset.uiContent = '';
              data.dataset.workflowSummary = '';
              details.append(element('summary', message('capabilities.workflow-advanced-summary')), data);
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
          if (job.error) {
            const params = job.error === 'company-workflow-setting' ? { setting: job.log.findLast(item => item.reason)?.reason ?? '' }
              : job.error.startsWith('workflow-budget-') ? { limit: job.log.findLast(item => item.limit !== undefined)?.limit ?? '' } : undefined;
            result.append(document.createTextNode(' · '), element('span', message('server.' + job.error, params)));
          }
          log.replaceChildren(...job.log.map(item => {
            const line = element('li');
            const target = element('code', item.target);
            target.setAttribute('data-ui-content', '');
            line.append(element('span', message('capabilities.workflow-step', { step: item.step })),
              document.createTextNode(' · '), target, document.createTextNode(' · '),
              element('span', stateLabels[item.state]));
            // Fixed reason codes from browser, budget and sales orders steps. They never contain page text.
            if (item.reason) {
              const reason = element('span', message('capabilities.workflow-step-reason', {
                reason: item.reason + (Number.isInteger(item.action) ? ' #' + (item.action + 1) : '') +
                  (item.limit !== undefined ? ' (' + item.limit + (item.reason === 'workflow-budget-time' ? ' s' : '') + ')' : '') }));
              reason.dataset.workflowReason = item.reason;
              line.append(document.createTextNode(' · '), reason);
            }
            // The failed browser action as written in the Workflow (action, target label or selector, page path, wait).
            if (item.detail) {
              const detail = element('span', [item.detail.do, item.detail.target, item.detail.page,
                item.detail.timeoutSeconds !== undefined ? message('capabilities.workflow-step-wait', { seconds: item.detail.timeoutSeconds }) : '']
                .filter(Boolean).join(' · '));
              detail.setAttribute('data-ui-content', '');
              detail.dataset.workflowDetail = item.detail.do;
              line.append(document.createTextNode(' · '), detail);
            }
            return line;
          }));
          outputDetails.hidden = job.outputs === undefined;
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
          if (definition.value === JSON.stringify(state.definition, null, 2)) preview = data.latestPreview;
          if (job.mode === 'preview') void refreshSection('workflows');
          renderHistory();
        } catch (error) {
          if (!signal.aborted && watcher === token) { watcher = undefined; setText(status, errorText(error)); }
        } finally { hideWhen(); }
      };
      void update();
    }

    hideWhen();
    await work(refresh);
    if (offer?.run && state && !signal.aborted) showRun(offer.run);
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
      generate.disabled = true;
      setText(status, message('capabilities.working'));
      try {
        const { id } = await request(endpoint + 'workflows/from-sop', {
          bytes: source ?? new TextEncoder().encode(pasted), pluginFile: source?.name ?? 'sop.txt', signal,
        });
        await refreshSection('workflows');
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
    replaceList(knowledgeList, vaults.map(({ id, title, revision, source, modelEnabled, assistants }) => {
      const row = capabilityCard({ title, identity: id, state: modelEnabled ? 'model' : 'unavailable',
        badge: capabilityBadge(modelEnabled ? message('capabilities.knowledge-model-access') : message('knowledge.needs-attention'),
          modelEnabled ? 'active' : 'neutral') });
      const metadata = element('p', message('capabilities.knowledge-version', { revision }), 'capability-description');
      metadata.dataset.uiContent = '';
      const origin = element('p', message('capabilities.source', { source }));
      origin.dataset.uiContent = '';
      const advanced = element('details');
      advanced.append(element('summary', message('ui.advanced')), origin);
      const details = element('details', undefined, 'capability-item-details');
      details.append(element('summary', message('capabilities.knowledge-details')),
        element('p', modelEnabled ? message('capabilities.knowledge-bind') : message('knowledge.search-is-unavailable-rebuild-the-search-index')),
        advanced,
        action(message('capabilities.remove'), () => {
          if (window.confirm(t('capabilities.knowledge-remove-confirm', { name: title }))) {
            void mutate('knowledge', 'remove', { data: { id, revision } }, 'import-published-knowledge');
          }
        }));
      const browse = action(message('capabilities.knowledge-browse'), () => openKnowledge(id));
      browse.className = 'button-primary';
      // An imported file is usable at once by Main; the note names who can choose it and 「變更」 opens 管理存取.
      row.append(metadata, assistantsNote(assistants, () => openKnowledge(id, { access: true }), id), browse, details);
      return row;
    }), message('capabilities.knowledge-empty'));
    filterKnowledge();
  }

  async function refreshSection(section) {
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

  async function mutate(section, operation, options, focus, savedText) {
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
        if (section === 'knowledge') void activateKnowledge();
        setText(find(status), savedText ?? message('capabilities.saved'));
      } else find(status).replaceChildren();
      if (focus && !opener?.isConnected && !view.hidden && selected === section) {
        const target = typeof focus === 'string' ? find(focus) : focus;
        (target?.checkVisibility() ? target : find(section === 'skills' ? 'skill-search' : 'published-knowledge-search')).focus();
      }
    } catch (error) { setText(find(status), errorText(error)); }
    finally { busy.delete(section); }
  }

  function pick(section, operation, options = {}) {
    return mutate(section, operation, { data: { pick: true, locale: getLocale(), ...options } });
  }

  const selectTab = bindTabs(find('capability-tabs'), { onSelect: activate });
  function select(section) {
    const tab = find('capability-' + section);
    selectTab(tab && !tab.hidden ? tab : find('capability-plugins'));
  }

  function activate(tab) {
    selected = tab.id.slice('capability-'.length);
    view.dispatchEvent(new CustomEvent('capability-tab', { detail: selected }));
    if (connected && selected === 'mcp') void loadMcp();
    if (connected && selected === 'share') void openShare();
    if (connected && selected === 'knowledge') void activateKnowledge();
    if (connected) void refreshSection(selected);
  }

  assistant.addEventListener('change', () => { if (states.has('skills')) renderSkills(states.get('skills')); });
  upload('install-skill', 'skill-file', (file) => mutate('skills', 'zip', { bytes: file, pluginFile: file.name }));
  upload('import-workflow', 'workflow-file', (file) => mutate('workflows', 'import', { bytes: file, pluginFile: file.name }));
  // 從檔案匯入: the same imports, with a note on what the owner does next (enable the Skill, approve the Workflow draft).
  upload('import-skill-file', 'skill-import-file', (file) => mutate('skills', 'file', { bytes: file, pluginFile: file.name },
    undefined, message('capabilityFiles.skill-imported')));
  upload('import-workflow-file', 'workflow-import-file', (file) => mutate('workflows', 'import', { bytes: file, pluginFile: file.name },
    undefined, message('capabilityFiles.workflow-imported')));
  find('import-aep-engineering').addEventListener('click', () => void mutate('workflows', 'import-aep-engineering', { data: {} }));
  find('import-aep-cards').addEventListener('click', () => void mutate('workflows', 'import-aep-cards', { data: {} }));
  find('import-oep-samples').addEventListener('click', () => void mutate('workflows', 'import-oep-samples', { data: {} }));
  find('import-sales-notes').addEventListener('click', () => void mutate('workflows', 'import-sales-notes', { data: {} }));
  find('import-aep-company').addEventListener('click', () => void mutate('workflows', 'import-aep-company', { data: {} }));
  find('create-workflow-sop').addEventListener('click', () => createFromSop(find('workflow-add').firstElementChild));
  upload('import-published-knowledge', 'published-knowledge-file', (file) =>
    mutate('knowledge', 'portable', { bytes: file, pluginFile: file.name }));
  find('pick-skill-folder').addEventListener('click', () => void pick('skills', 'folder'));
  find('skill-folder-form').addEventListener('submit', (event) => {
    event.preventDefault();
    void mutate('skills', 'folder', { data: { folder: find('skill-folder').value.trim() } });
  });
  for (const menu of view.querySelectorAll('.capability-add')) {
    const close = () => {
      menu.open = false;
      if (menu.contains(document.activeElement)) menu.firstElementChild.focus();
    };
    menu.addEventListener('click', event => { if (event.target.closest('button[type=button]')) close(); });
    menu.addEventListener('submit', close);
    menu.addEventListener('keydown', event => {
      if (event.key === 'Escape' && menu.open) { event.stopPropagation(); close(); }
    });
    document.addEventListener('click', event => { if (menu.open && !menu.contains(event.target)) menu.open = false; });
  }

  // 上傳到市集 on any capability page opens the Marketplace publish form with that capability chosen.
  document.addEventListener('oep:marketplace-publish', (event) => {
    openShare.publish(event.detail);
    select('share');
  });

  return {
    open: (section = 'plugins') => select(section),
    openWorkflow: manageWorkflow,
    openMarketProposal: openShare.propose,
    openSkillRevision: (name, title, revision, opener) => skillDetails.revisionPanel(name, title, revision, opener),
    plugins: () => select('plugins'),
    showPreviews(enabled) {
      find('capability-workflows').hidden = !enabled.includes('workflows');
      if (find('capability-' + selected).hidden) select('plugins');
    },
    connect() {
      connected = true;
      if (!view.hidden) select(selected);
    },
  };
}
