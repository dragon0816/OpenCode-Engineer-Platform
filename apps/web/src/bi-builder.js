import { errorText, request } from './api.js';
import { openBrowserLink, externalURL, openReader } from './document-preview.js';
import { openKnowledgeExport } from './knowledge-export.js';
import { bindSourceAuthor, sourceKindSelect, sourcePicker, sourceResult, sourceStop } from './knowledge-sources.js';
import { biDocumentIssues } from './bi-documents.js';
import { canAcknowledgeConversion, conversionCheckList, conversionControls, helperAgentLabel, helperProviderName, showConversionComparison,
  showOriginalSource } from './bi-convert.js';
import { candidatePanel, canDeleteCandidate, issueActions, openCandidateReference } from './bi-candidate.js';
import { candidateCardCounts } from './bi-candidate-counts.js';
import { chooseDiscardReason, discardReasonLabel, discardReasons, latestDiscard } from './bi-candidate-discard.js';
import { appendConversionMarkdown, conversionEditor, skillMarkdownEditor } from './bi-markdown-editor.js';
import { highlightQuote, sourceLocation } from './bi-source-passage.js';
import { ratingSummary } from './bi-benchmark-review.js';
import { analysisTitle, assignmentReason, biInspection, dashboardLabels, domainName, domainOptions } from './bi-inspection.js';
import { gatewayModelOption } from './external-helpers.js';
import { assistantsNote, knowledgeLink, localVersion, publishedVersion, reviewEndpoint } from './bi-publication.js';
import { bindFilePicker, formatDate, formatList, getLocale, joinText, message, optionText, resolveText, setAttribute, setText } from './i18n.js';

// Stage navigation and shared progress adapted from AEP aep_bi/host/bi_page.py at 861d0c0ca0813073f3944d4aff88818980beff2a.
const working = new Set(['converting', 'extracting', 'validating', 'testing']);
const scopeStorage = 'oep.bi.domainScope.';
// The Knowledge-Base builder remembers per viewer whether its top row of choices is collapsed.
const topRowStorage = 'oep.kb-sources.topRowCollapsed';
const manageDomainsValue = '#manage-domains';
/** Characters of a converted file shown in its read-only view. */
const markdownViewLimit = 200_000;
const steps = [
  message('biBuilder.sources'), message('biBuilder.convert'), message('biBuilder.ingest'),
  message('biBuilder.testing'), message('biBuilder.review'), message('biBuilder.publish'),
];
const stageIds = ['sources', 'convert', 'ingest', 'testing', 'review', 'publish'];
const stageFor = {
  converting: 1, converted: 1, extracting: 2, ingested: 2, validating: 2, testing: 3,
  validated: 3, 'needs-attention': 3, 'awaiting-review': 4, pending: 4, rejected: 4, approved: 5, published: 5,
};
const states = {
  converting: message('biDocument.state.converting'),
  converted: message('biBuilder.converted'),
  ingested: message('biBuilder.ingested'),
  testing: message('biBuilder.testingRunning'),
  extracting: message('biBuilder.extract'),
  validating: message('biDocument.state.validating'),
  validated: message('biBuilder.validated'),
  'awaiting-review': message('biBuilder.pendingReview'),
  pending: message('biBuilder.pendingReview'),
  'needs-attention': message('biBuilder.retryHint'),
  failed: message('biDocument.state.failed'),
  approved: message('biBuilder.approvedHint'),
  rejected: message('biBuilder.rejectedHint'),
  published: message('jobs.published'),
};
const pageStates = {
  'text-layer': message('biOcr.status.text-layer'),
  local: message('biOcr.status.local-ocr'),
  model: message('biOcr.status.model'),
  failed: message('biOcr.status.failed'),
  blank: message('biConvert.blank'),
};
const pageWarnings = {
  'render-failed': message('biOcr.warning.render-failed'),
  'local-unavailable': message('biOcr.warning.local-unavailable'),
  'local-failed': message('biOcr.warning.local-failed'),
  'local-low-text': message('biOcr.warning.local-low-text'),
  'vision-no-model': message('biOcr.warning.vision-no-model'),
  'vision-unsupported': message('biOcr.warning.vision-unsupported'),
  'vision-unavailable': message('biOcr.warning.vision-unavailable'),
  'vision-rejected': message('biOcr.warning.vision-rejected'),
  'vision-failed': message('biOcr.warning.vision-failed'),
  'vision-budget': message('biOcr.warning.vision-budget'),
};
const benchmarkAnswers = {
  abstain: message('biBuilder.answer-abstain'), pending: message('biBuilder.answer-pending'),
  unavailable: message('biBuilder.answer-unavailable'), invalid: message('biBuilder.answer-invalid'),
  verified: message('biBuilder.answer-verified'),
};

function element(tag, text, id) {
  const node = document.createElement(tag);
  if (id) node.id = 'bi-builder-' + id;
  if (text !== undefined) setText(node, text);
  return node;
}

/**
 * A menu button with its items, in the pattern of the workbench's attach menu: Enter, Space or ↓ opens it on the first
 * item, ↑/↓/Home/End move, Escape closes it and returns to the button, and leaving it closes it. Choosing an item
 * closes the menu after the item's own action has started.
 */
function actionMenu(id, label, items) {
  const container = element('div', undefined, id + '-menu-wrap');
  container.className = 'bi-menu';
  const trigger = element('button', undefined, id + '-menu');
  trigger.type = 'button';
  const caption = element('span', label);
  const arrow = element('span', '▾');
  arrow.setAttribute('aria-hidden', 'true');
  trigger.append(caption, arrow);
  const list = element('div', undefined, id + '-actions');
  list.className = 'menu-actions';
  list.setAttribute('role', 'menu');
  list.setAttribute('aria-labelledby', trigger.id);
  list.hidden = true;
  trigger.setAttribute('aria-haspopup', 'menu');
  trigger.setAttribute('aria-controls', list.id);
  trigger.setAttribute('aria-expanded', 'false');
  for (const item of items) {
    item.setAttribute('role', 'menuitem');
    item.tabIndex = -1;
    // An action that opened a panel or view keeps the focus it moved; otherwise focus returns to the button.
    item.addEventListener('click', () => setOpen(false, container.contains(document.activeElement)));
    list.append(item);
  }
  container.append(trigger, list);
  // Hidden until the page knows whether the actions apply.
  container.hidden = true;
  const usable = () => items.filter(item => !item.hidden && !item.disabled);
  function setOpen(open, focusTrigger = false) {
    list.hidden = !open;
    trigger.setAttribute('aria-expanded', String(open));
    if (!open && focusTrigger && !trigger.disabled) trigger.focus();
  }
  function move(step, from) {
    const choices = usable();
    if (!choices.length) return;
    setOpen(true);
    const index = choices.indexOf(document.activeElement);
    const next = from ?? (index < 0 ? (step < 0 ? choices.length - 1 : 0) : (index + step + choices.length) % choices.length);
    choices[next].focus();
  }
  trigger.addEventListener('click', () => {
    if (list.hidden) move(1, 0);
    else setOpen(false);
  });
  container.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !list.hidden) {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false, true);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      move(event.key === 'ArrowUp' ? -1 : 1);
    } else if ((event.key === 'Home' || event.key === 'End') && !list.hidden) {
      event.preventDefault();
      move(1, event.key === 'Home' ? 0 : usable().length - 1);
    } else if (event.key === 'Tab' && !list.hidden) setOpen(false);
  });
  // A press on the menu's own padding must not move focus out of it and close it.
  container.addEventListener('pointerdown', event => {
    if (event.target === container || event.target === list) event.preventDefault();
  });
  container.addEventListener('focusout', event => {
    if (!container.contains(event.relatedTarget)) setOpen(false);
  });
  // Set when an item's action disabled the menu while it held focus, so the button gets focus back once usable.
  let refocus = false;
  return { container, trigger, draw({ hidden, disabled }) {
    // A hidden menu gives up the claim: it may come back much later, when focus is elsewhere.
    if (hidden) refocus = false;
    else if (disabled && container.contains(document.activeElement)) refocus = true;
    for (const item of items) {
      item.hidden = hidden;
      item.disabled = disabled;
    }
    container.hidden = hidden;
    trigger.disabled = disabled;
    if (hidden || disabled) setOpen(false);
    else if (refocus) {
      refocus = false;
      if (document.activeElement === document.body || !document.activeElement) trigger.focus();
    }
  } };
}

function field(label, input) {
  const wrapper = element('label');
  wrapper.append(element('span', label), input);
  return wrapper;
}

function button(label, id, action) {
  const node = element('button', label, id);
  node.type = 'button';
  node.addEventListener('click', action);
  return node;
}

const inboxLabels = {
  active: data => message('biBuilder.inboxActive', data),
  paused: data => message('biBuilder.inboxPaused', data),
};
const benchmarkLabels = {
  passed: data => message('biBuilder.benchmark-passed', data),
  failed: data => message('biBuilder.benchmark-failed', data),
  skipped: data => message('biBuilder.benchmark-skipped', data),
};

function select(id, options) {
  const input = element('select', undefined, id);
  input.replaceChildren(...Object.entries(options).map(([value, label]) => optionText(label, value)));
  return input;
}

function check(id) {
  const input = element('input', undefined, id);
  input.type = 'checkbox';
  return input;
}

function integer(id, min, max) {
  const input = element('input', undefined, id);
  input.type = 'number';
  input.min = min;
  input.max = max;
  return input;
}

export async function openBiBuilder(area, api, signal, openReview, draft, openPanel, openKnowledge, openProject, multiSource = false) {
  const domainScopeStorage = multiSource ? 'oep.kb-sources.domainScope.' : scopeStorage;
  // The knowledge base chosen last per source type (see rememberSelection), and whether the type switch chose a template.
  const selectionStorage = 'oep.kb-sources.selectedKnowledge.';
  let fallbackTemplate = false, switchingKind = false;
  const form = element('div', undefined, 'form');
  form.className = 'bi-builder';
  area.replaceChildren(form);
  const stageNav = element('nav');
  stageNav.setAttribute('aria-label', resolveText(message('biBuilder.stages')));
  const pipeline = element('ol', undefined, 'steps');
  stageNav.append(pipeline);
  const stageButtons = steps.map((name, index) => {
    const jump = button(name, 'step-' + stageIds[index], event => {
      if (index === 4 && reviewId()) {
        const opener = event.currentTarget;
        if (activeView !== 'build') selectView('build');
        selectStep(4);
        return openCurrentReview(opener);
      }
      selectStep(index, true);
      // BI Knowledge's 發布 button publishes at once; the Knowledge-Base stage 5 only opens the publish page, whose own
      // 「發布」 button (#bi-builder-publish-review) publishes.
      if (index === 5 && !multiSource && canPublish()) return publishCurrentReview();
    });
    jump.setAttribute('aria-controls', 'bi-builder-' + stageIds[index] + '-panel');
    // The Knowledge-Base Application has no 「來源」 button (its source fields open stage 1) and shows 審核 and 發布 as
    // stages 4 and 5 of the same bar; BI Knowledge keeps 「來源」, 審核 and 發布 as buttons beside the knowledge base.
    if (index >= 1 && (index <= 3 || multiSource)) {
      const number = element('span', String(index));
      number.className = 'bi-step-number';
      number.setAttribute('aria-hidden', 'true');
      const item = element('li');
      const label = element('span', name);
      jump.replaceChildren(number, label);
      item.append(jump);
      pipeline.append(item);
    }
    return jump;
  });
  const stageBadges = stageButtons.map(jump => {
    const badge = element('small');
    jump.append(badge);
    return badge;
  });

  const title = element('input', undefined, 'title');
  title.maxLength = 100;
  title.value = draft.title ?? '';
  title.addEventListener('input', () => { draft.title = title.value; controls(); });
  const file = element('input', undefined, 'file');
  file.type = 'file';
  file.accept = '.pdf,.png,.jpg,.jpeg,.txt,.md,.markdown,.csv,.html,.htm,.docx,.pptx,.xlsx,.doc,.ppt';
  const url = element('input', undefined, 'url');
  url.type = 'url';
  url.maxLength = 2048;
  url.value = draft.url ?? '';
  // Files and folders chosen in the Windows picker: the server keeps the paths, the page keeps a handle and the names.
  let picked;
  const pickedStatus = element('p', undefined, 'picked-sources');
  pickedStatus.setAttribute('role', 'status');
  pickedStatus.hidden = true;
  const clearPicked = () => {
    picked = undefined;
    pickedStatus.hidden = true;
    pickedStatus.replaceChildren();
  };
  const pickFiles = button(message('biBuilder.pickFiles'), 'pick-files', () => pickSources('file'));
  const pickFolder = button(message('biBuilder.pickFolder'), 'pick-folder', () => pickSources('folder'));
  const folderPath = element('input', undefined, 'folder-path');
  folderPath.maxLength = 2048;
  const useFolderPath = button(message('biBuilder.useFolderPath'), 'use-folder-path', () => pickSources('folder', folderPath.value));
  folderPath.addEventListener('input', () => controls());
  folderPath.addEventListener('keydown', event => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    if (!useFolderPath.disabled) void pickSources('folder', folderPath.value);
  });
  url.addEventListener('input', () => { draft.url = url.value; });
  file.addEventListener('change', () => {
    if (!file.files.length) return;
    url.value = draft.url = '';
    clearPicked();
  });
  url.addEventListener('input', () => {
    if (url.value) clearPicked();
    if (!url.value || !file.files.length) return;
    file.value = '';
    file.dispatchEvent(new Event('change'));
  });
  const sourceStatus = element('p', undefined, 'source-status');
  sourceStatus.setAttribute('role', 'status');
  const schema = element('select', undefined, 'schema');
  schema.addEventListener('change', () => {
    // 「已在本機開啟為…」 was about the previous selection: gone at once, checked again once the new one loads (1.2.10).
    location?.clearOpened();
    draft.schema = schema.value;
    rememberSelection();
    if (!switchingKind) fallbackTemplate = false;
    settings = undefined;
    // The previous knowledge base's helper notice goes with its settings, also when the new ones fail to load (backlog
    // after the KB 1.2.17 re-check).
    drawStageDestination();
    // A choice made while the page is busy (a type switch right after another) loads once the page is idle; before,
    // it was dropped and every stage button stayed disabled without settings.
    if (busy) selectionPending = true;
    else loadSelection();
  });
  let selectionPending = false, switchedNote, focusAfter;
  function loadSelection() {
    selectionPending = false;
    void perform(async () => {
      clearDocumentSource();
      setText(sourceStatus, switchedNote ?? '');
      switchedNote = undefined;
      await loadSettings();
      await restoreRun();
      refreshInspection();
    });
  }
  const library = element('section', undefined, 'sources-panel');
  const areas = [element('section', undefined, 'convert-panel'), element('section', undefined, 'ingest-panel'),
    element('section', undefined, 'testing-panel')];
  const initialDomains = element('input', undefined, 'initial-domains');
  initialDomains.maxLength = 2000;
  const titleField = field(message('biBuilder.title'), title);
  const sourceHint = element('p', multiSource ? message('kbSources.create-hint') : message('biBuilder.sourceHint'), 'source-hint');
  if (!multiSource) library.append(element('h3', steps[0]), sourceHint);
  // The multi-source form asks for the source type first; the name follows only when that type needs one.
  if (!multiSource) library.append(titleField);
  const consent = element('input', undefined, 'consent');
  consent.type = 'checkbox';
  consent.checked = draft.allowModel === true;
  consent.addEventListener('change', () => { draft.allowModel = consent.checked; });
  const importSchemas = button(message('biDocument.import'), 'schemas', () => perform(async () => {
    const { folder: source } = await api.call('bi.pick', { locale: getLocale(), purpose: 'bi-schema' });
    if (!source) {
      setText(schemaStatus, message('biBuilder.pickerCancelled'));
      return;
    }
    setText(schemaStatus, message('biBuilder.working'));
    const result = await api.call('bi.schemas', { folder: source });
    choose(result.choices);
    await loadSettings();
    setText(schemaStatus, message('biDocument.imported', { count: result.count }));
  }, { status: schemaStatus, pending: message('biBuilder.openingPicker') }));
  const templates = element('select', undefined, 'schema-template');
  const showSchemaHistory = check('schema-history');
  showSchemaHistory.addEventListener('change', drawTemplates);
  const schemaOrigin = element('p', undefined, 'schema-origin');
  const schemaFields = element('p', undefined, 'schema-fields');
  const schemaStatus = element('p', undefined, 'schema-status');
  schemaStatus.setAttribute('role', 'status');
  const applyTemplate = button(message('biBuilder.useSchema'), 'use-schema', () => perform(async () => {
    await applySchemaSelection(await api.call('bi.useschema', { schema: schema.value, template: templates.value, domain: packDomain }));
    setText(schemaStatus, message('biBuilder.schemaSaved'));
  }, { status: schemaStatus }));
  templates.addEventListener('change', controls);
  const createWorkspace = button(message('biBuilder.createWorkspace'), 'create-workspace', () => perform(createKnowledgeBase,
    { status: sourceStatus, fallback: message('biBuilder.createWorkspaceError') }));
  const importWorkspace = button(message('biBuilder.importWorkspace'), 'import-workspace', () => perform(async () => {
    const { folder: source } = await api.call('bi.pick', { locale: getLocale() });
    if (!source) {
      setText(sourceStatus, message('biBuilder.pickerCancelled'));
      return;
    }
    setText(sourceStatus, message('biBuilder.importingWorkspace'));
    const { workspace, choices } = await api.call('bi.importdraft', { folder: source, schema: schema.value, allowModel: consent.checked });
    await selectWorkspace(workspace, choices);
    setText(sourceStatus, message('biBuilder.workspaceImported', { title: workspace.title }));
  }, { status: sourceStatus, pending: message('biBuilder.openingPicker'), fallback: message('biBuilder.importWorkspaceError') }));
  async function openWorkingCard(card, opener) {
    const vault = selectedWorkspace();
    const panel = openPanel('bi-working-draft:' + vault + ':' + card.id, card.title, opener);
    if (panel.body.childElementCount) return;
    const status = element('p', message('biBuilder.working'));
    status.setAttribute('role', 'status');
    panel.body.replaceChildren(status);
    const domain = packDomain || undefined;
    try {
      await drawWorkspace(panel, await api.call('bi.workspace', { vault, card: card.id, domain }), domain);
    } catch (error) {
      if (!panel.signal.aborted && !signal.aborted) setText(status, errorText(error));
    }
  }
  const prepareWorkspace = button(message('biBuilder.prepareWorkspace'), 'prepare-workspace', () => perform(async () => {
    progress.removeAttribute('value');
    const item = await api.call('bi.workspace', { vault: selectedWorkspace() });
    draw(await bindReviewScope(await api.call('bi.prepareworkspace', { vault: item.id, version: item.version })));
  }));
  const sourceActions = element('div', undefined, 'source-actions');
  sourceActions.className = 'bi-actions';
  // The Knowledge-Base Application asks for the source type in the page's top row, before 知識庫 and 知識庫領域. It filters the
  // knowledge-base list and drives the 「來源」 fields, which have no type select of their own.
  const topKind = multiSource ? sourceKindSelect() : undefined;
  if (topKind) topKind.id = 'bi-builder-source-kind';
  // The Knowledge Server connection is a page-level setting behind ⚙ at the top right (built with the command bar
  // below). Until then a request to open it waits, and state changes are only kept.
  const server = { ui: undefined, state: undefined, open: false };
  const location = multiSource ? sourcePicker('kb-build-source', (kind, locale) => api.call('bi.sourcepick', { kind, locale }), {
    // A notice about the previous source type goes with it (field test of KB 1.2.17: 「請選擇有效的知識庫資料夾…」
    // stayed after switching to another type).
    changed: controls, kind: topKind, kindChanged: kind => { setText(sourceStatus, ''); filterByKind(kind); },
    openSettings: opener => openServerSettings(opener),
    stateChanged: state => { server.state = state; drawServerState(); },
    findOpened: (serviceId, repositoryId) => findOpened(serviceId, repositoryId),
    openExisting: id => openExisting(id),
  }) : undefined;
  // 「使用伺服器上已有的知識庫」 (owner feedback 2026-12-16): a local knowledge base already bound to the chosen service
  // repository is offered instead of a second copy. Bindings are read once per knowledge base (`bi.source` status).
  const serviceBindings = new Map();
  // Every local copy of the repository, as { id, label }: with several, each label carries the copy's short code, as in
  // the 知識庫 list (1.2.10 field report: two copies, and the notice named only 「X」).
  // The selected knowledge base's binding comes from the 建置來源 panel's own status read (`bound`): reading it here as
  // well made one of the two reads fail as busy. Another copy can be busy for a few seconds too: the check runs again a
  // little later, a limited number of times, so a second copy is not missed (1.2.11 tests). One status read per
  // knowledge base at a time: the checks and the panel share it instead of refusing each other as busy (code review
  // 2026-12-16; the list can still be switching to the knowledge base the check reads).
  let openedRetries = 0;
  const statusReads = new Map();
  function readStatus(vault) {
    if (!statusReads.has(vault)) {
      statusReads.set(vault, api.call('bi.source', { vault, action: 'status' }, signal).finally(() => statusReads.delete(vault)));
    }
    return statusReads.get(vault);
  }
  function readBinding(vault) {
    if (serviceBindings.has(vault)) return Promise.resolve(true);
    return readStatus(vault).then(result => {
      // A refused read (`issue`, such as busy during a push) says nothing about the binding: not cached, read again.
      if (result?.issue) return false;
      if (!serviceBindings.has(vault)) serviceBindings.set(vault, result?.binding ?? null);
      return true;
    }, () => false /* Busy or gone. */);
  }
  // `settle` (開啟此知識庫): the answer decides whether a second copy is made, so the selected knowledge base's binding is
  // waited for (the panel's read first, then a read of its own, tried again while busy) instead of being skipped.
  async function findOpened(serviceId, repositoryId, { settle = false } = {}) {
    const matches = [];
    let missed = false;
    const selected = choices.find(item => item.id === schema.value)?.vault;
    for (const item of choices.filter(choice => choice.sourceKind === 'service' && choice.vault)) {
      if (!serviceBindings.has(item.vault) && item.vault === selected) {
        if (!settle) { missed = true; continue; }
        await sourceAuthor?.idle();
      }
      let known = await readBinding(item.vault);
      for (let attempt = 0; settle && !known && attempt < 5 && !signal.aborted; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 600));
        await sourceAuthor?.idle();
        known = await readBinding(item.vault);
      }
      if (!known) { missed = true; continue; }
      const binding = serviceBindings.get(item.vault);
      if (binding?.serviceId === serviceId && binding.repositoryId === repositoryId) matches.push(item);
    }
    if (!missed) openedRetries = 0;
    else if (openedRetries < 10 && !signal?.aborted) {
      openedRetries++;
      setTimeout(() => location?.recheckOpened(), 1500);
    }
    return matches.map(item => ({ id: item.id, label: matches.length > 1 ? item.title + ' · ' + shortCode(item.vault) : item.title }));
  }
  function openExisting(id) {
    if (busy || !choices.some(choice => choice.id === id)) return;
    // Focus moves before the switch hides 「切換到該知識庫」: to the top 知識庫 list, or to 展開 while the header is collapsed
    // and the list is hidden (code review 2026-12-16: focus fell to the page body). The list is disabled while the
    // switch loads, which drops the focus too: it goes back once the page is idle.
    focusAfter = topToggle && topCollapsed() ? topToggle : schema;
    focusAfter.focus();
    switchTo(id);
  }
  // Selects a knowledge base in the top list; while the page is busy it loads once the page is idle.
  function switchTo(id) {
    schema.value = id;
    schema.dispatchEvent(new Event('change'));
  }
  // The name of an existing repository fills 知識庫名稱 until the person types their own.
  let titleSuggestion = '', openingShown;
  // The selected knowledge base's service repository is the default of 服務上的知識庫 in the 複製儲存庫 form.
  // Its 「Git 儲存庫」 fieldset opens in the side panel from 「Git 儲存庫…」 (owner request 2026-12-15).
  const sourceAuthor = multiSource ? bindSourceAuthor(api, signal, {
    readStatus,
    branchesChanged: () => location?.refreshBranches(),
    bound: binding => {
      if (binding?.vault) serviceBindings.set(binding.vault, binding);
      location.preferRepository(binding?.kind === 'service' ? binding.repositoryId : undefined);
    },
    openGit: opener => openStageSettings('git', opener),
  }) : undefined;
  const sourceOperation = multiSource ? sourceStop('kb-build-stop') : undefined;
  sourceActions.append(createWorkspace);
  if (sourceOperation) sourceActions.append(sourceOperation.button);
  if (!multiSource) sourceActions.append(importWorkspace);
  const sourceKind = topKind;
  // The hint describes the source type instead of sitting between the button and the field.
  if (sourceKind) sourceKind.setAttribute('aria-describedby', sourceHint.id);
  library.append(...(location ? [location.container, sourceHint, titleField] : []), sourceActions, sourceStatus, ...(sourceAuthor ? [sourceAuthor.panel] : []));
  const domainManager = element('div', undefined, 'domain-manager');
  const domainPicker = element('select', undefined, 'domain-picker');
  const domainLabel = element('input', undefined, 'domain-label');
  domainLabel.maxLength = 100;
  const domainConfidential = element('input', undefined, 'domain-confidential');
  domainConfidential.type = 'checkbox';
  const domainStatus = element('p', undefined, 'domain-status');
  domainStatus.setAttribute('role', 'status');
  const saveDomain = button(message('biBuilder.saveDomain'), 'save-domain', () => perform(async () => {
    const item = selectedTarget();
    const { domains } = await api.call('bi.domain', { schema: item.id, id: domainPicker.value || undefined,
      label: domainLabel.value, confidential: domainConfidential.checked });
    item.domains = domains;
    drawDomains();
    if (!domainPicker.value) {
      domainLabel.value = '';
      domainConfidential.checked = false;
    }
    refreshInspection();
    setText(domainStatus, message('biBuilder.domainSaved'));
  }, { status: domainStatus }));
  const loadDomain = () => {
    const selected = selectedTarget()?.domains?.find(({ id }) => id === domainPicker.value);
    domainLabel.value = selected?.label ?? '';
    domainConfidential.checked = selected?.classification === 'confidential';
  };
  domainPicker.addEventListener('change', loadDomain);
  domainManager.append(field(message('biBuilder.domain'), domainPicker),
    field(message('biBuilder.domainName'), domainLabel), field(message('knowledge.domain-confidential'), domainConfidential), saveDomain, domainStatus);
  const progress = element('progress', undefined, 'progress');
  progress.max = 100;
  progress.value = 0;
  progress.setAttribute('aria-labelledby', 'bi-builder-progress-title');
  const progressTitle = element('h3', message('biBuilder.progress'), 'progress-title');
  const feedback = element('p', undefined, 'status');
  feedback.setAttribute('role', 'status');
  const elapsed = element('span', undefined, 'elapsed');
  const validation = element('div', undefined, 'report');
  const history = element('ul', undefined, 'history');
  const produced = element('p', undefined, 'summary');
  const run = button(message('biBuilder.runConvert'), 'run', () => perform(() => start('step')));
  const auto = button(message('biBuilder.run'), 'auto', () => perform(() => start('automatic')));
  const submit = button(message('biBuilder.submit'), 'submit', () => perform(submitCurrent));
  async function submitCurrent() {
    draw(await api.call('bi.submit', { id: current.id }));
    const target = selectedTarget();
    if (target?.working && target.vault === current.vault) {
      const workspace = await api.call('bi.workspace', { vault: target.vault });
      target.cardCount = workspace.summary?.cards ?? 0;
    }
  }
  const reviewId = () => current?.reviewId ?? current?.staleReviewId;
  async function openCurrentReview(opener, focus) {
    const id = current?.id;
    const reviewIdToOpen = reviewId();
    if (!reviewIdToOpen) return;
    return perform(async () => {
      const preview = await openReview(reviewIdToOpen, opener, signal, packDomain, focus);
      const refresh = () => {
        if (signal.aborted || current?.id !== id) return;
        void refreshReview(true);
        void refreshReviewedRun();
      };
      if (preview && reviewOpener !== preview) {
        reviewOpener = preview;
        preview.signal.addEventListener('abort', refresh, { once: true, signal });
      }
    }, { announce: false });
  }
  const review = button(message('biBuilder.openReview'), 'review', event => openCurrentReview(event.currentTarget));
  const nextReview = button(message('biBuilder.nextReview'), 'next-review', () => selectStep(4, true));
  const nextTesting = button(message('biBuilder.nextTesting'), 'next-testing', () => selectStep(3, true));
  const reader = select('reader', { auto: message('biBuilder.autoReader'), text: message('biBuilder.textReader'),
    html: message('biBuilder.htmlReader'), pdf: message('biBuilder.pdfReader'), image: message('biBuilder.imageReader') });
  const removeClutter = check('remove-clutter');
  removeClutter.checked = true;
  const language = select('ocr-language', { auto: message('biOcr.language.auto'), 'en-US': message('biOcr.language.en-US'),
    'zh-Hant-TW': message('biOcr.language.zh-Hant-TW') });
  const ocrMode = select('ocr-mode', { auto: message('biOcr.mode.auto'), local: message('biOcr.mode.local-only'),
    model: message('biOcr.mode.model') });
  const pageReport = element('div', undefined, 'pages');
  const sourceList = element('ul', undefined, 'converted-sources');
  const sourcePreview = element('div', undefined, 'source-preview');
  const sourceSplit = element('div');
  sourceSplit.className = 'bi-split';
  sourceList.setAttribute('aria-label', resolveText(message('biBuilder.convertedSources')));
  sourceSplit.append(sourceList, sourcePreview);
  const selectedSources = new Set();
  const deleteSources = button(message('biBuilder.deleteSelectedSources'), 'delete-sources', () => {
    const ids = matchingRuns(true).filter(item => selectedSources.has(item.id) && sourceInScope(item) && !item.sourceRemoved).map(item => item.id);
    return deleteWorking('run', ids);
  });
  const moreSources = button(message('biBuilder.moreSources'), 'more-sources', () => perform(async () => {
    const result = await api.call('bi.sourcepage', { schema: schema.value, before: sourcePages.get(schema.value) });
    sourcePages.set(schema.value, result.before);
    for (const run of result.runs) if (!ledger.has(run.id)) ledger.set(run.id, run);
    sourceRenderKey = undefined;
    drawSources();
  }));
  const sourcePages = new Map();
  // Folder and multi-file conversion progress and per-file results.
  let activeBatch;
  const batchSection = element('section', undefined, 'batch');
  batchSection.hidden = true;
  const batchStatus = element('p', undefined, 'batch-status');
  batchStatus.setAttribute('role', 'status');
  const batchCurrent = element('small', undefined, 'batch-current');
  batchCurrent.dataset.uiContent = '';
  const batchProgress = element('progress', undefined, 'batch-progress');
  batchProgress.setAttribute('aria-labelledby', batchStatus.id);
  const cancelBatch = button(message('biBuilder.cancelBatch'), 'cancel-batch', () => {
    if (activeBatch) void api.call('bi.cancelbatch', { id: activeBatch }).catch(() => {});
  });
  cancelBatch.hidden = true;
  const batchResults = element('ol', undefined, 'batch-results');
  batchResults.setAttribute('aria-label', resolveText(message('biBuilder.batchResults')));
  batchResults.tabIndex = 0;
  batchSection.append(batchStatus, batchCurrent, batchProgress, cancelBatch, batchResults);
  const candidateList = element('ul', undefined, 'candidate-list');
  candidateList.setAttribute('aria-label', resolveText(message('biBuilder.candidates')));
  const discardedGroup = element('details', undefined, 'discarded-candidates');
  const discardedSummary = element('summary');
  const discardedList = element('ul', undefined, 'discarded-list');
  discardedList.setAttribute('aria-labelledby', 'bi-builder-discarded-label');
  discardedSummary.id = 'bi-builder-discarded-label';
  const restoreAll = button(message('biBuilder.restoreAllCandidates'), 'candidate-restore-all', () =>
    reviseCandidates('restore', scopedCandidates(current).filter(item => item.state === 'discarded')));
  discardedGroup.append(discardedSummary, restoreAll, discardedList);
  let discardedScope;
  const selectedCandidates = new Set();
  const candidateSelectAll = check('candidate-select-all');
  candidateSelectAll.addEventListener('change', () => {
    selectedCandidates.clear();
    if (candidateSelectAll.checked) {
      for (const item of scopedCandidates(current)) if (item.state !== 'discarded') selectedCandidates.add(item.id);
    }
    candidateSelectionControls();
  });
  const checkedCandidates = () => scopedCandidates(current).filter(item => item.state !== 'discarded' && selectedCandidates.has(item.id));
  const applyCandidates = button(message('biBuilder.applyCandidates'), 'candidate-apply', () => reviseCandidates('apply', checkedCandidates()));
  const applyAcceptedCandidates = button(message('biBuilder.applyAcceptedCandidates'), 'candidate-apply-accepted',
    () => reviseCandidates('apply', scopedCandidates(current).filter(item => item.state === 'pass')));
  const discardCandidates = button(message('biBuilder.discardCandidates'), 'candidate-discard',
    () => reviseCandidates('discard', checkedCandidates()));
  const deleteCandidates = button(message('biBuilder.deleteSelectedCards'), 'candidate-delete', () =>
    deleteWorking('candidate', checkedCandidates().filter(item => canDeleteCandidate(current, item)).map(item => item.id), current?.id));
  const candidateActions = element('div', undefined, 'candidate-batch');
  candidateActions.className = 'bi-actions';
  candidateActions.append(field(message('review.card-select-all'), candidateSelectAll), applyCandidates, applyAcceptedCandidates, discardCandidates, deleteCandidates);
  async function reviseCandidates(action, items) {
    if (!current || !items.length || busy) return;
    const { id, conversion } = current;
    const domain = packDomain;
    const selection = items.map(item => ({ id: item.id, version: item.decisions?.length ?? 0 }));
    let reason;
    if (action === 'discard') {
      if (!window.confirm(resolveText(message('biBuilder.confirmDiscardCandidates', { count: items.length })))) return;
      reason = await chooseDiscardReason(signal);
      if (!reason || current?.id !== id || packDomain !== domain) return;
    }
    return perform(async () => {
      const result = await api.call('bi.selectcandidates', { id, action, selection, domain, conversion: conversion?.revision ?? 0, ...reason });
      for (const item of items) selectedCandidates.delete(item.id);
      if (action === 'apply') {
        selectedCandidates.clear();
        await watch(result);
        if (current.state === 'ingested') selectStep(3, true);
      } else {
        draw(result);
        if (action === 'discard') discardedSummary.focus();
        else candidateList.querySelector(`[data-feature-focus="bi-candidate:${CSS.escape(items[0].id)}"]`)?.focus();
      }
    });
  }
  const method = select('method', { model: message('biBuilder.modelMethod'), assistant: message('biBuilder.assistantMethod'),
    rules: message('biBuilder.rulesMethod') });
  const model = element('select', undefined, 'ingest-model');
  // 助理擷取 lists the same helpers as 轉換助理 and is chosen separately from conversion.
  const ingestAssistant = element('select', undefined, 'ingest-assistant');
  const modelField = field(message('biBuilder.model'), model);
  const assistantField = field(message('biBuilder.extractionAssistant'), ingestAssistant);
  const ingestNote = element('p', message('biDocument.gateway'), 'ingest-destination');
  // Knowledge-Base lists each external helper in 擷取方法 itself (owner decision 2026-12-16); the choice is saved as
  // 助理擷取 with that helper, so OEP runs it on the existing helper path. BI Knowledge keeps its two lists.
  const extractor = element('select', undefined, 'extractor');
  // The stage page says where 執行擷取 sends the text, for the saved choice.
  const stageDestination = element('p', undefined, 'ingest-stage-destination');
  stageDestination.className = 'bi-destination';
  // The same notice next to 轉檔 and 自動執行 on stage 1: conversion fixes the method for the run (Gemini review of
  // KB 1.2.16). Shown while the saved method is an external helper.
  const convertDestination = element('p', undefined, 'convert-destination');
  convertDestination.className = 'bi-destination';
  convertDestination.hidden = true;
  let extractionHelpers = [];
  // Knowledge-Base: the helper of the saved (or chosen) method. A helper that was removed or turned off stays shown as
  // unavailable, never replaced by another one the list happens to start with (Gemini review of KB 1.2.16).
  let chosenAssistant = '';
  function keepChosenHelper() {
    if (!multiSource) return;
    for (const option of [...ingestAssistant.options, ...extractor.options]) if (option.dataset.missing !== undefined) option.remove();
    if (method.value !== 'assistant') return;
    if (!extractionHelpers.some(({ id }) => id === chosenAssistant)) {
      const kept = optionText(message('kbSources.helper-missing'), chosenAssistant);
      const shown = optionText(message('kbSources.helper-missing'), helperChoice(chosenAssistant));
      for (const option of [kept, shown]) {
        option.disabled = true;
        option.dataset.missing = '';
      }
      ingestAssistant.append(kept);
      extractor.insertBefore(shown, extractor.querySelector('option[value=rules]'));
    }
    ingestAssistant.value = chosenAssistant;
  }
  const helperUnavailable = () => multiSource && method.value === 'assistant' && !extractionHelpers.some(({ id }) => id === chosenAssistant);
  const helperChoice = id => 'helper:' + id;
  function destinationNote(chosenMethod, assistantId) {
    if (chosenMethod !== 'assistant') return message('biDocument.gateway');
    const chosen = extractionHelpers.find(({ id }) => id === assistantId);
    if (!chosen) return multiSource ? message('kbSources.helper-unavailable') : message('biDocument.assistantMissing');
    // A helper without a name (the main assistant) is named by its provider, as in the list.
    return multiSource ? message('kbSources.helper-destination', { name: chosen.label?.trim() || helperProviderName(chosen.provider) || chosen.id, service: helperProviderName(chosen.provider) }) :
      message('biDocument.assistantDestination', { name: chosen.label, provider: helperAgentLabel(chosen) });
  }
  function drawIngestMethod() {
    const helper = method.value === 'assistant';
    method.querySelector('option[value=assistant]').disabled = !extractionHelpers.length && !helper;
    modelField.hidden = helper;
    assistantField.hidden = !helper;
    keepChosenHelper();
    if (multiSource) {
      const value = helper ? helperChoice(ingestAssistant.value) : method.value;
      if ([...extractor.options].some(option => option.value === value)) extractor.value = value;
    }
    // The note names the provider that will receive the converted text.
    setText(ingestNote, destinationNote(method.value, ingestAssistant.value));
  }
  function drawStageDestination() {
    if (!multiSource) return;
    stageDestination.hidden = !settings;
    if (settings) setText(stageDestination, destinationNote(settings.ingest.method, settings.ingest.assistant));
    convertDestination.hidden = settings?.ingest.method !== 'assistant';
    if (!convertDestination.hidden) setText(convertDestination, destinationNote(settings.ingest.method, settings.ingest.assistant));
    // 自動執行 is on every stage, the notice only on stages 1 and 2: its tooltip names where the text goes too.
    setAttribute(auto, 'title', convertDestination.hidden ? '' : destinationNote(settings.ingest.method, settings.ingest.assistant));
  }
  function drawExtractionHelpers(agents) {
    extractionHelpers = agents.filter(({ provider }) => provider !== 'gateway');
    const selected = ingestAssistant.value || settings?.ingest.assistant || '';
    ingestAssistant.replaceChildren(...extractionHelpers.map(agent => optionText(helperAgentLabel(agent), agent.id)));
    if (extractionHelpers.some(({ id }) => id === selected)) ingestAssistant.value = selected;
    if (multiSource) {
      const none = optionText(message('kbSources.no-helpers'), 'assistant');
      none.disabled = true;
      extractor.replaceChildren(optionText(message('biBuilder.modelMethod'), 'model'),
        ...(extractionHelpers.length ? extractionHelpers.map(agent =>
          optionText(message('kbSources.helper-method', { name: helperAgentLabel(agent) }), helperChoice(agent.id))) : [none]),
        optionText(message('biBuilder.rulesMethod'), 'rules'));
    }
    drawIngestMethod();
    drawStageDestination();
  }
  method.addEventListener('change', drawIngestMethod);
  ingestAssistant.addEventListener('change', drawIngestMethod);
  extractor.addEventListener('change', () => {
    const value = extractor.value;
    method.value = value.startsWith('helper:') ? 'assistant' : value;
    if (value.startsWith('helper:')) chosenAssistant = ingestAssistant.value = value.slice('helper:'.length);
    drawIngestMethod();
  });
  drawIngestMethod();
  const duplicates = select('duplicates', { hold: message('biBuilder.holdDuplicates'), update: message('biBuilder.updateDuplicates') });
  const minEvidence = integer('min-evidence', 1, 100);
  const fieldRules = element('textarea', undefined, 'field-rules');
  fieldRules.rows = 5;
  fieldRules.maxLength = 64_000;
  const skill = element('select', undefined, 'extraction-skill');
  const skillOrigin = element('p', undefined, 'skill-origin');
  let skillDefaults = new Map();
  const skillTabs = new Map();
  const skillScope = () => JSON.stringify([schema.value, packDomain, settingsSchema?.template?.reference]);
  const skillTabKey = id => 'bi-ingest-skill:' + JSON.stringify([skillScope(), id]);
  const openSkill = button(message('biBuilder.openSkill'), 'open-skill', () => openSkillTab(skill.value, openSkill));
  const savedSkillId = () => settings?.ingest.skill ?? '';
  const skillOverride = id => id === savedSkillId() ? settings?.ingest.skillInstructions : undefined;
  const skillLabel = id => skillDefaults.get(id)?.label || message('biBuilder.defaultSkill');
  function drawSkillOrigin() {
    const id = skill.value;
    setText(skillOrigin, skillOverride(id) || id.startsWith('ai-skill-') ? message('biBuilder.customSkill') :
      id ? message('biBuilder.importedSkill') : message('biBuilder.builtinSkill'));
  }
  skill.addEventListener('change', () => {
    drawSkillOrigin();
    openSkillTab(skill.value, skill);
  });
  function drawSkillTabs(replaceDraft) {
    for (const [key, tab] of skillTabs) {
      const { id, scope, scopeLabel, editor } = tab;
      const inScope = scope === skillScope();
      const available = !inScope || skillDefaults.has(id);
      const label = skillDefaults.get(id)?.label;
      if (inScope && available && label !== tab.label) {
        tab.label = label;
        editor.panel.setTitle(skillLabel(id));
      }
      editor.update({
        markdown: inScope && available ? skillOverride(id) ?? skillDefaults.get(id).instructions : undefined,
        busy, inScope, available, scope: scopeLabel, canSelect: id !== savedSkillId(),
        canRevert: Boolean(id || savedSkillId() || skillOverride(id)),
      }, key === replaceDraft);
    }
  }
  function openSkillTab(id, opener) {
    if (!skillDefaults.has(id)) return;
    const key = skillTabKey(id);
    const panel = openPanel(key, skillLabel(id), opener);
    if (!skillTabs.has(key)) {
      const scope = skillScope();
      const target = selectedTarget();
      const domain = target?.domains?.find(item => item.id === packDomain);
      const scopeLabel = joinText([target?.title,
        message('biBuilder.currentDomain', { name: domain ? domainName(domain) : message('biBuilder.allDomains') }),
        settingsSchema?.template?.label]);
      const editor = skillMarkdownEditor(panel, {
        save: (markdown, status) => saveSkill(id, markdown, status),
        revert: status => saveSkill('', undefined, status, true),
      });
      skillTabs.set(key, { id, scope, scopeLabel, editor, label: skillDefaults.get(id).label });
      panel.signal.addEventListener('abort', () => skillTabs.delete(key), { once: true });
    }
    drawSkillTabs();
    function saveSkill(nextId, markdown, status, revert = false) {
      if (skillTabKey(id) !== key || !skillDefaults.has(id)) return;
      return perform(async () => {
        const instructions = markdown && markdown !== skillDefaults.get(nextId)?.instructions.trim() ? markdown : undefined;
        settings = await api.call('bi.configure', { schema: schema.value, domain: packDomain, stage: 'ingest-skill',
          value: { skill: nextId, skillInstructions: instructions } });
        skill.value = savedSkillId();
        drawSkillOrigin();
        drawSkillTabs(key);
        if (revert && id) openSkillTab('', openSkill);
        setText(status, message('biBuilder.settingsSaved'));
      }, { status });
    }
  }
  const skillControls = element('div');
  skillControls.className = 'bi-skill-controls';
  skillControls.append(field(message('biBuilder.extractionSkill'), skill), openSkill);
  const domainScope = element('select', undefined, 'domain-scope');
  const scopeLines = Array.from({ length: 3 }, () => {
    const line = element('p');
    line.className = 'bi-current-domain';
    return line;
  });
  let packDomain = '';
  // Knowledge-Base Application: 「管理領域…」 is the last item of the domain list. Choosing it opens the domain manager and
  // puts the previous domain back; it is never a domain, so it is never scoped to or remembered.
  const manageDomainsOption = multiSource ? optionText(message('kbSources.manage-domains'), manageDomainsValue) : undefined;
  if (manageDomainsOption) manageDomainsOption.dataset.action = 'manage-domains';
  // With the list closed, ArrowDown, ArrowRight, PageDown and End change the choice at once (Windows Chromium), so they
  // would open the manager while the owner only moves through the domains. They stop at the last domain instead.
  // Opening the list (mouse, Alt+↓, F4) and choosing 「管理領域…」 there still opens it.
  if (manageDomainsOption) domainScope.addEventListener('keydown', event => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const options = [...domainScope.options];
    const index = domainScope.selectedIndex;
    let next;
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
      next = options.slice(index + 1).find(option => !option.disabled);
    } else if (event.key === 'PageDown' || event.key === 'End') next = options.findLast(option => !option.disabled);
    if (next !== manageDomainsOption) return;
    event.preventDefault();
    if (event.key !== 'PageDown' && event.key !== 'End') return;
    const last = options.slice(0, options.indexOf(manageDomainsOption)).findLast(option => !option.disabled);
    if (last && last !== domainScope.selectedOptions[0]) {
      domainScope.value = last.value;
      domainScope.dispatchEvent(new Event('change'));
    }
  });
  domainScope.addEventListener('change', () => {
    if (domainScope.selectedOptions[0] === manageDomainsOption) {
      domainScope.value = packDomain;
      drawTopSummary();
      openStageSettings('domains', domainScope);
      return;
    }
    changeScope(domainScope.value);
  });

  function changeScope(domain) {
    const target = selectedTarget();
    if (busy || !target || packDomain === domain) return;
    void perform(async () => {
      const previous = packDomain;
      selectedCandidates.clear();
      verifyDashboardKey = '';
      cancelVerifyRequest();
      dashboardPreview.replaceChildren();
      packDomain = domainScope.value = domain;
      drawScopeLines();
      try { await loadSettings(); }
      catch (error) {
        packDomain = domainScope.value = previous;
        drawScopeLines();
        drawTopSummary();
        throw error;
      }
      localStorage.setItem(domainScopeStorage + target.vault, domain);
      refreshInspection();
      try { await restoreScopedRun(false); }
      catch (error) { resetRun(); throw error; }
    }, { announce: false });
  }

  function drawScopeLines() {
    const selected = selectedTarget()?.domains?.find(({ id }) => id === packDomain);
    const name = selected ? domainName(selected) : message('biBuilder.allDomains');
    for (const line of scopeLines) setText(line, message('biBuilder.currentDomain', { name }));
  }
  const benchmarkName = element('input', undefined, 'benchmark-name');
  benchmarkName.maxLength = 80;
  const savedQuestions = element('select', undefined, 'saved-questions');
  savedQuestions.addEventListener('change', () => {
    if (!savedQuestions.value) return;
    void perform(async () => {
      const { settings, names } = await api.call('bi.questions', { schema: schema.value, name: savedQuestions.value, domain: packDomain });
      applySettings(settings, 'testing');
      drawQuestionSets(names);
      await refreshBenchmark();
    });
  });
  const questionSet = element('textarea', undefined, 'questions');
  questionSet.rows = 4;
  questionSet.maxLength = 22_000;
  const savedQuestionList = element('ol', undefined, 'saved-question-list');
  function expectedAnswer(question) {
    if (question.check) return message('biBuilder.expectedCoverage');
    if (question.must?.length || question.mustNot?.length) return joinText([
      question.must?.length ? message('biBuilder.expectedTerms', { terms: question.must.join(', ') }) : '',
      question.mustNot?.length ? message('biBuilder.excludedTerms', { terms: question.mustNot.join(', ') }) : '',
    ]);
    return question.expect ?? benchmarkAnswers.abstain;
  }
  function drawQuestionList(questions) {
    savedQuestionList.replaceChildren(...questions.map(question => {
      const row = element('li');
      row.append(element('strong', question.question), element('p', message('biBuilder.questionExpected', { value: expectedAnswer(question) })));
      return row;
    }));
    if (!questions.length) savedQuestionList.append(element('li', message('biBuilder.enterQuestionsHint')));
  }
  const testModel = element('select', undefined, 'test-model');
  const threshold = integer('threshold', 1, 100);
  const evidenceChecks = check('evidence-checks');
  const inputs = {
    convert: () => ({ reader: reader.value, removeClutter: removeClutter.checked, ocr: { language: language.value, mode: ocrMode.value } }),
    ingest: () => ({ method: method.value, model: model.value, ...(method.value === 'assistant' && { assistant: ingestAssistant.value }),
      duplicates: duplicates.value, minEvidence: minEvidence.valueAsNumber,
      labels: parseRules(fieldRules.value), skill: skill.value,
      ...(skillOverride(skill.value) && { skillInstructions: skillOverride(skill.value) }) }),
    testing: () => ({ name: benchmarkName.value.trim(), model: testModel.value, threshold: threshold.valueAsNumber,
      questions: parseQuestions(questionSet.value), evidenceChecks: evidenceChecks.checked }),
    dashboard: () => ({
      views: dashboardOrder.filter(view => !analysisLabels.has(view) && dashboardChecks.get(view).checked),
      analyses: dashboardOrder.filter(view => analysisLabels.has(view) && dashboardChecks.get(view).checked),
    }),
  };
  const save = stage => button(message('biBuilder.saveStage'), 'save-' + stage, () => perform(async () => {
    // Knowledge-Base: an unavailable helper is never saved, nor silently replaced by another one.
    if (stage === 'ingest' && helperUnavailable()) throw message('kbSources.helper-unavailable');
    applySettings(await api.call('bi.configure', { schema: schema.value, stage, value: inputs[stage](),
      domain: stage === 'convert' ? '' : packDomain }), stage);
    if (stage === 'testing') {
      drawQuestionSets((await api.call('bi.questions', { schema: schema.value, domain: packDomain })).names);
      await refreshBenchmark();
    }
    setText(feedback, message('biBuilder.settingsSaved'));
  }));
  const saveConvert = save('convert');
  const saveIngest = save('ingest');
  const saveTesting = save('testing');
  const saveDashboard = save('dashboard');
  const dashboardEditor = element('div', undefined, 'dashboard-views');
  dashboardEditor.className = 'bi-dashboard-views';
  const dashboardChecks = new Map(Object.entries(dashboardLabels).map(([view]) => [view, check('dashboard-' + view)]));
  const analysisLabels = new Map();
  let dashboardOrder = [...dashboardChecks.keys()];
  const reviewBenchmark = button(message('biBuilder.runTesting'), 'review-run-testing', () => perform(async () => {
    await runCheckpoint('bi.benchmark', true);
  }));
  const resume = () => perform(() => runCheckpoint('bi.resume', false, ingestSelection()));
  async function runCheckpoint(method, stayInReview, extra) {
    await bindReviewScope(current);
    await watch(await api.call(method, { id: current.id, ...extra }), stayInReview);
  }
  function bindReviewScope(run) {
    if (!run.reviewId && !run.scheduled && (run.reviewDomain ?? '') !== packDomain) {
      return api.call('bi.reviewdomain', { id: run.id, domain: packDomain });
    }
    return run;
  }
  const ingestRun = button(message('biBuilder.runIngest'), 'run-ingest', resume);
  const continueIngest = button(message('biBuilder.continueIngest'), 'continue-ingest', resume);
  const testingRun = button(message('biBuilder.runTesting'), 'run-testing', resume);
  const inbox = element('details', undefined, 'inbox');
  const inboxTime = element('input', undefined, 'inbox-time');
  inboxTime.type = 'time';
  inboxTime.value = '09:00';
  const inboxZone = element('input', undefined, 'inbox-zone');
  inboxZone.maxLength = 100;
  inboxZone.value = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const inboxStatus = element('p', undefined, 'inbox-status');
  inboxStatus.setAttribute('role', 'status');
  const saveInbox = button(message('biBuilder.saveInbox'), 'inbox-save', () => perform(async () => {
    drawInbox(await api.call('bi.inboxschedule', {
      vault: selectedTarget()?.vault, zone: inboxZone.value.trim(), time: inboxTime.value,
    }));
  }));
  const pauseInbox = button(message('biBuilder.pauseInbox'), 'inbox-pause', () => perform(async () => {
    drawInbox(await api.call('bi.inboxstate', { state: inboxSchedule?.state === 'paused' ? 'active' : 'paused' }));
  }));
  const resumeInbox = button(message('biBuilder.resumeSavedInbox'), 'inbox-resume', () => perform(async () => {
    drawInbox(await api.call('bi.inboxresume', { vault: selectedTarget()?.vault }));
    setText(resumeFeedback, message('biBuilder.savedInboxQueued'));
  }, { status: resumeFeedback }));
  const savedInbox = element('p', undefined, 'inbox-saved');
  // The one inbox schedule belongs to the Application that owns its knowledge base (DECISIONS 2026-12-16).
  const inboxOwner = element('p', undefined, 'inbox-owner');
  inboxOwner.hidden = true;
  const resumeFeedback = element('p', undefined, 'inbox-resume-feedback');
  resumeFeedback.setAttribute('role', 'status');
  inbox.append(element('summary', message('biBuilder.inboxSchedule')), element('p', message('biBuilder.inboxHint')), field(message('biBuilder.inboxTime'), inboxTime),
    field(message('biBuilder.inboxZone'), inboxZone), saveInbox, pauseInbox, inboxStatus, inboxOwner, savedInbox, resumeInbox, resumeFeedback);
  const runSummary = button(message('biBuilder.runSummary'), 'run-summary', event => {
    runPanel = openPanel('bi-build-summary', message('biBuilder.runSummary'), event.currentTarget);
    runPanel.body.classList.add('bi-builder-details');
    drawPanel();
  });
  let runPanel;
  const consentLabel = element('label');
  consentLabel.append(consent, element('span', message('biDocument.allowModel')));
  sourceActions.before(consentLabel);
  const settingsRack = element('div');
  settingsRack.hidden = true;
  const settingsGroups = [];
  const settingsByStage = new Map();
  function stageSettings(id, label, controls, onOpen) {
    const group = element('div', undefined, id + '-configuration');
    group.className = 'bi-settings';
    group.append(...controls);
    settingsGroups.push(group);
    settingsRack.append(group);
    settingsByStage.set(id, { group, onOpen, label, triggers: [] });
    return settingsTrigger(id);
  }
  // 建置來源's 「Git 儲存庫」 fieldset: in the rack like the other settings, so busy disables its fields as before.
  if (sourceAuthor) {
    const group = element('div', undefined, 'git-configuration');
    group.className = 'bi-settings';
    group.append(sourceAuthor.gitScope);
    settingsGroups.push(group);
    settingsRack.append(group);
    // The tab already names it, so the panel's heading is only the focus target and the screen-reader heading.
    settingsByStage.set('git', { group, label: message('kbSources.git'), triggers: [sourceAuthor.gitOpen], quietHeading: true,
      onOpen: () => sourceAuthor.gitPanel(true), onClose: () => sourceAuthor.gitPanel(false) });
  }
  function openStageSettings(stage, opener) {
    const { group, onOpen, onClose, label, triggers, quietHeading } = settingsByStage.get(stage);
    const preview = openPanel('bi-settings-' + stage, label, opener);
    if (preview.body.contains(group)) return;
    preview.heading.classList.toggle('bi-quiet-heading', Boolean(quietHeading));
    preview.body.replaceChildren(group);
    for (const item of triggers) item.setAttribute('aria-expanded', 'true');
    void onOpen?.();
    preview.signal.addEventListener('abort', () => {
      if (group.parentNode === preview.body) settingsRack.append(group);
      for (const item of triggers) item.setAttribute('aria-expanded', 'false');
      onClose?.();
    }, { once: true });
  }
  function settingsTrigger(stage, id = stage, triggerLabel) {
    const { label, triggers } = settingsByStage.get(stage);
    const trigger = button(triggerLabel ?? label, id + '-settings', event => openStageSettings(stage, event.currentTarget));
    triggers.push(trigger);
    trigger.setAttribute('aria-expanded', 'false');
    return trigger;
  }
  let conversionAvailable = false;
  let repairAvailable = false;
  let conversionOptions;
  const defaultsForConversion = conversionControls('default');
  const overrideForConversion = conversionControls('source');
  const conversionOverride = element('details', undefined, 'conversion-override');
  conversionOverride.append(element('summary', message('biConvert.sourceChoices')), overrideForConversion.group);
  const converterStatus = element('p', undefined, 'converter-status');
  converterStatus.setAttribute('role', 'status');
  const saveConversionChoice = button(message('biConvert.saveDefaults'), 'save-conversion-defaults', () => perform(async () => {
    await api.call('bi.configureconversion', { schema: schema.value, domain: packDomain, choice: defaultsForConversion.read() });
    await loadConversionOptions();
  }, { status: converterStatus }));
  // The template is served from the installed Application, so it matches the worker that runs it.
  const converterTemplate = button(message('biConvert.downloadTemplate'), 'download-converter-template', () => perform(async () => {
    const { name, base64 } = await api.call('bi.convertertemplate');
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([Uint8Array.fromBase64(base64)], { type: 'application/zip' }));
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
    setText(converterStatus, message('biConvert.templateDownloaded', { name }));
  }, { status: converterStatus }));
  converterTemplate.hidden = true;
  const zip = element('input', undefined, 'convert-skill-zip');
  zip.type = 'file';
  zip.accept = '.zip,application/zip';
  zip.addEventListener('change', () => {
    const selected = zip.files[0];
    zip.value = '';
    if (selected) void importConverter(selected);
  });
  const importFolder = button(message('biConvert.importFolder'), 'import-converter-folder', () => importConverter());
  const converterSettings = element('div');
  converterSettings.append(defaultsForConversion.group, saveConversionChoice,
    field(message('biConvert.importZip'), zip), importFolder, converterTemplate, converterStatus);
  const projectOpen = button(message('biConvert.openProject'), 'open-domain-project', () => perform(async () => {
    const { project } = await api.call('bi.projectsettings', { schema: schema.value, domain: packDomain, action: 'open', locale: getLocale() });
    await openProject?.(project);
  }));
  const applyProject = button(message('biConvert.applyProject'), 'apply-domain-project', () => perform(async () => {
    await api.call('bi.projectsettings', { schema: schema.value, domain: packDomain, action: 'apply', locale: getLocale() });
    await loadSettings();
    // Applying may import conversion/convert.py as this domain's conversion Skill.
    await loadConversionOptions();
    await refreshBenchmark();
    refreshInspection();
  }));
  const syncProject = button(message('biConvert.syncProject'), 'sync-domain-project', () => {
    // The menu item hides when the menu closes, so the panel returns focus to the 「專案」 menu button.
    const panel = openPanel('bi-domain-sync-' + schema.value + ':' + packDomain, message('biConvert.syncProject'), projectMenu.trigger);
    const { body, signal } = panel;
    if (body.childElementCount) return;
    const status = element('p', message('biBuilder.working'));
    status.setAttribute('role', 'status');
    body.append(status);
    const scope = { schema: schema.value, domain: packDomain, locale: getLocale() };
    void api.call('bi.projectsettings', { ...scope, action: 'preview-sync' }, signal).then(({ changes, token }) => {
      if (signal.aborted) return;
      status.remove();
      for (const { path, before, after } of changes) {
        const panel = element('div');
        panel.className = 'bi-convert-compare';
        for (const [label, content] of [[message('biConvert.projectBefore'), before], [message('biConvert.projectAfter'), after]]) {
          const section = element('section');
          const code = element('pre');
          code.textContent = content ?? '';
          section.append(element('h4', label), code);
          panel.append(section);
        }
        body.append(element('h3', path), panel);
      }
      const result = element('p', changes.length ? '' : message('biConvert.projectInSync'));
      result.setAttribute('role', 'status');
      body.append(button(message('biConvert.applySync'), 'confirm-project-sync', () => perform(async () => {
        await api.call('bi.projectsettings', { ...scope, action: 'sync', confirmation: token }, signal);
        if (!signal.aborted) panel.close();
      }, { status: result })), result);
    }).catch(error => { if (!signal.aborted) setText(status, errorText(error)); });
  });

  async function loadConversionOptions() {
    if (!conversionAvailable) return;
    const target = schema.value;
    const domain = packDomain;
    const options = await api.call('bi.convertoptions', { schema: target, domain });
    if (signal.aborted || schema.value !== target || packDomain !== domain) return;
    const prior = conversionOptions?.scope === target + ':' + domain ? overrideForConversion.read() : undefined;
    conversionOptions = { ...options, scope: target + ':' + domain };
    defaultsForConversion.update({ ...options, effective: options.inherited }, options.choice, Boolean(domain));
    overrideForConversion.update(options, prior ?? {}, true);
    drawExtractionHelpers(options.agents);
  }

  function importConverter(file) {
    return perform(async () => {
      const source = file ? (await api.source(file)).id : undefined;
      const imported = await api.call('bi.importconverter', { schema: schema.value, domain: packDomain, source, locale: getLocale() });
      if (!imported.cancelled) {
        await loadConversionOptions();
        defaultsForConversion.selectSkill(imported.id);
        // The import only selects the Skill here; saving the defaults is what applies it.
        setText(converterStatus, message('biConvert.importedHint', { name: imported.name }));
      }
    }, { status: converterStatus });
  }
  const convertSettings = stageSettings('convert', message('biBuilder.convertSettings'), [
    field(message('biBuilder.reader'), reader), field(message('biBuilder.removeClutter'), removeClutter),
    field(message('biOcr.language'), language), field(message('biOcr.mode'), ocrMode),
    element('p', message('biOcr.gateway')), saveConvert, converterSettings, inbox]);
  const manageDomains = stageSettings('domains', message('biBuilder.manageDomains'), [
    element('p', message('biBuilder.domainEvidencePolicy')),
    field(message('biBuilder.initialDomains'), initialDomains), domainManager]);
  const convertActions = element('div');
  convertActions.className = 'bi-actions';
  convertActions.append(run, ingestRun);
  function stageHeading(section, name, ...actions) {
    const heading = element('div');
    heading.className = 'bi-stage-heading';
    let tools = actions[0];
    if (actions.length > 1) {
      tools = element('div');
      tools.className = 'bi-actions';
      tools.append(...actions);
    }
    heading.append(element('h3', name), tools);
    section.append(heading);
  }
  // Knowledge-Base Application: 「檢視原始資料」 lists the imported files and shows the chosen one read-only.
  const rawSources = multiSource ? button(message('kbSources.raw-data'), 'raw-sources', event => openRawSources(event.currentTarget)) : undefined;
  stageHeading(areas[0], steps[1], convertSettings, ...(rawSources ? [rawSources] : []));
  // Knowledge-Base Application: the source fields open stage 1, above the import controls. Creating or importing a
  // knowledge base works as before; there is no separate 「來源」 step.
  if (multiSource) areas[0].append(library);
  const pickActions = element('div', undefined, 'pick-actions');
  pickActions.className = 'bi-actions';
  pickActions.append(pickFiles, pickFolder);
  const pathActions = element('div');
  pathActions.className = 'bi-actions bi-folder-path';
  pathActions.append(field(message('biBuilder.folderPath'), folderPath), useFolderPath);
  // Knowledge-Base: 自動執行 goes on to 送審 and stops at 審核 (field test of KB 1.2.17: the hint said it stopped
  // at the benchmark). BI Knowledge keeps its own.
  areas[0].append(element('p', multiSource ? message('kbSources.convert-hint') : message('biBuilder.convertHint'), 'convert-hint'), field(message('biDocument.file'), file), pickActions, pickedStatus,
    pathActions, field(message('biDocument.url'), url), conversionOverride, ...(multiSource ? [convertDestination] : []), convertActions, batchSection, deleteSources, sourceSplit, moreSources);
  bindFilePicker(file);
  const pickerButton = file.nextElementSibling.querySelector('button');
  const ingestSettings = stageSettings('ingest', message('biBuilder.ingestSettings'), [
    scopeLines[0], schemaOrigin, schemaFields, importSchemas,
    field(message('biBuilder.schemaTemplate'), templates), field(message('biBuilder.schemaHistory'), showSchemaHistory),
    applyTemplate, schemaStatus, skillControls, skillOrigin, field(message('biBuilder.fieldRules'), fieldRules),
    ...(multiSource ? [field(message('biBuilder.method'), extractor), modelField] : [field(message('biBuilder.method'), method), modelField, assistantField]),
    field(message('biBuilder.duplicates'), duplicates), field(message('biBuilder.minEvidence'), minEvidence),
    ingestNote, saveIngest]);
  const ingestActions = element('div');
  ingestActions.className = 'bi-actions';
  ingestActions.append(continueIngest, testingRun, nextTesting);
  stageHeading(areas[1], steps[2], ingestSettings);
  const extractionReport = element('section', undefined, 'extraction-report');
  // Knowledge-Base Application: the converted Markdown files of this build, all checked by default. Ingest reads only the
  // checked files; each one can be viewed read-only.
  const ingestFiles = element('section', undefined, 'ingest-files');
  ingestFiles.className = 'bi-ingest-files';
  ingestFiles.hidden = true;
  const ingestFileList = element('ul', undefined, 'ingest-file-list');
  ingestFileList.setAttribute('aria-labelledby', 'bi-builder-ingest-files-title');
  const ingestFileCount = element('p', undefined, 'ingest-file-count');
  ingestFileCount.setAttribute('role', 'status');
  let ingestFileKey;
  const ingestChecked = new Set();
  const selectAllFiles = button(message('kbSources.select-all'), 'ingest-select-all', () => {
    for (const { id } of ingestItems()) ingestChecked.add(id);
    drawIngestFiles();
  });
  const selectNoFiles = button(message('kbSources.select-none'), 'ingest-select-none', () => {
    ingestChecked.clear();
    drawIngestFiles();
  });
  const ingestSelected = button(message('kbSources.ingest-selected'), 'ingest-selected', resume);
  ingestSelected.classList.add('bi-primary');
  const ingestFileActions = element('div');
  ingestFileActions.className = 'bi-actions';
  ingestFileActions.append(selectAllFiles, selectNoFiles, ingestFileCount);
  // 自動執行 does not use this list; unchecked files are left converted for a later build.
  const ingestFileNote = element('p', message('kbSources.ingest-note'), 'ingest-file-note');
  ingestFiles.append(element('h4', message('kbSources.ingest-files'), 'ingest-files-title'), ingestFileNote, ingestFileActions,
    ingestFileList, ingestSelected);
  areas[1].append(element('p', message('biBuilder.ingestHint')), ...(multiSource ? [stageDestination, ingestFiles] : []), candidateActions, candidateList,
    discardedGroup, extractionReport, ingestActions);
  const testingSettings = stageSettings('testing', message('biBuilder.testingSettings'), [
    scopeLines[1], field(message('biBuilder.savedQuestions'), savedQuestions),
    element('h4', message('biBuilder.savedQuestionList')), savedQuestionList,
    field(message('biBuilder.questionSet'), benchmarkName), field(message('biBuilder.questions'), questionSet),
    element('p', message('biBuilder.questionTermHelp')),
    field(message('biBuilder.model'), testModel), field(message('biBuilder.threshold'), threshold), field(message('biBuilder.evidenceChecks'), evidenceChecks),
    saveTesting]);
  const testingActions = element('div');
  testingActions.className = 'bi-actions';
  const verifyRun = button(message('biBuilder.runTesting'), 'verify-run', () => perform(() => runCheckpoint('bi.benchmark')));
  testingActions.append(prepareWorkspace, verifyRun, nextReview);
  stageHeading(areas[2], steps[3], testingSettings);
  areas[2].append(element('p', message('biBuilder.testingHint')), testingActions);
  const reviewArea = element('section', undefined, 'review-panel');
  const reviewConversionWarnings = element('div', undefined, 'review-conversion-warnings');
  const reviewActions = element('div');
  reviewActions.className = 'bi-actions';
  const reviewTestingSettings = settingsTrigger('testing', 'review-testing');
  const dashboardSettings = stageSettings('review-dashboard', message('biBuilder.dashboardSettings'), [
    scopeLines[2], element('p', message('biBuilder.dashboardSettingsHint')), dashboardEditor, saveDashboard,
  ]);
  const verifyDashboardSettings = settingsTrigger('review-dashboard', 'verify-dashboard', message('biBuilder.verifyDashboardSettings'));
  const verifyQuestions = element('ol', undefined, 'verify-questions');
  const ratingLabels = {
    good: message('biBuilder.rating-good'),
    fair: message('biBuilder.rating-fair'),
    poor: message('biBuilder.rating-poor'),
  };
  const ratingActions = element('div', undefined, 'rating-actions');
  ratingActions.className = 'bi-actions';
  ratingActions.hidden = true;
  const ratingStatus = element('p', undefined, 'rating-status');
  ratingStatus.setAttribute('role', 'status');
  const ratingScore = element('p', undefined, 'rating-score');
  let ratingDraft;
  const bulkRating = Object.entries(ratingLabels).map(([value, label]) =>
    button(message('biBuilder.rateAll', { rating: label }), 'rate-all-' + value, () => {
      ratingDraft.choices.fill(value);
      for (const input of verifyQuestions.querySelectorAll('select[data-rating]')) input.value = value;
      ratingControls();
    }));
  const saveRatings = button(message('biBuilder.submitRatings'), 'save-ratings', () => perform(async () => {
    const run = current;
    const ratings = await api.call('bi.ratebenchmark', { id: run.id, evaluation: ratingDraft.id, choices: ratingDraft.choices });
    draw({ ...run, benchmarkRatings: ratings }, false);
    verifyDashboardKey = '';
    refreshInspection();
    setText(ratingStatus, message('biBuilder.ratingsSaved'));
  }, { status: ratingStatus }));
  ratingActions.append(...bulkRating, saveRatings);
  const failedQuestions = check('failed-questions');
  failedQuestions.addEventListener('change', () => { verifyQuestionKey = ''; drawVerify(); });
  const dashboardPreview = element('div', undefined, 'verify-dashboard');
  const dashboardStatus = element('p');
  dashboardStatus.setAttribute('role', 'status');
  const verifyDashboard = element('section');
  verifyDashboard.className = 'bi-inspection';
  verifyDashboard.append(element('h3', message('biBuilder.dashboard')), verifyDashboardSettings, dashboardStatus, dashboardPreview);
  let verifyQuestionKey = '';
  let verifyDashboardKey = '';
  let verifyRequest;

  function cancelVerifyRequest() {
    if (!verifyRequest) return;
    verifyRequest.abort();
    verifyRequest = undefined;
    verifyDashboardKey = '';
  }
  // The Knowledge-Base Application's 基準測試 page keeps the question results and ratings but not the Dashboard preview
  // and its 「Dashboard 設定」 (owner request 2026-12-09); the published Dashboard settings stay in 審核.
  areas[2].append(field(message('biBuilder.failedQuestions'), failedQuestions), ratingActions, ratingScore, ratingStatus, verifyQuestions,
    ...(multiSource ? [] : [verifyDashboard]));
  const reviewSettings = element('div');
  reviewSettings.className = 'bi-actions';
  reviewSettings.append(reviewTestingSettings, dashboardSettings);
  const benchmarkStale = element('p', message('biBuilder.benchmarkStale'), 'benchmark-stale');
  reviewActions.append(reviewBenchmark, submit);
  reviewArea.append(element('h3', steps[4]), element('p', message('biBuilder.reviewHint')), reviewConversionWarnings,
    reviewSettings, benchmarkStale, reviewActions);
  const publishArea = element('section', undefined, 'publish-panel');
  const publishActions = element('div');
  publishActions.className = 'bi-actions';
  const exportFile = button(message('knowledge.export'), 'export-knowledge', event => {
    const revision = publication();
    if (current?.vault && revision) {
      void openKnowledgeExport(openPanel, { vault: current.vault, revision }, event.currentTarget);
    }
  });
  exportFile.hidden = true;
  publishActions.append(exportFile);
  const publishHint = element('p', message('biBuilder.publishHint'));
  publishArea.append(element('h3', steps[5]), publishHint, produced, publishActions);
  const nextActions = element('section', undefined, 'review-next-actions');
  nextActions.className = 'bi-publication';
  const progressLabel = element('p', undefined, 'review-progress');
  const publishReason = element('p', undefined, 'publish-reason');
  for (const status of [progressLabel, publishReason]) status.setAttribute('role', 'status');
  // 「開啟審核並核准」 opens the review at its 核准 button (field test of KB 1.2.17).
  const approvalLink = button(message('biBuilder.returnToReview'), 'approve-review', event =>
    openCurrentReview(event.currentTarget, awaitingApproval() ? 'approve' : undefined));
  const publishButton = button(message('review.publish'), 'publish-review', publishCurrentReview);
  publishButton.className = 'bi-primary';
  publishButton.setAttribute('aria-describedby', publishReason.id);
  // Three ways out of the builder (DECISIONS 2026-12-01): use the edition only on this OEP, download an offline
  // file, or publish. The first two never reach Git or the marketplace.
  const useLocallyButton = button(message('review.useLocally'), 'use-locally', useCurrentReviewLocally);
  useLocallyButton.setAttribute('aria-describedby', publishReason.id);
  const exportOffline = button(message('review.exportOffline'), 'export-offline', event => {
    const id = reviewId();
    if (id && canPublish()) void openKnowledgeExport(openPanel, { id }, event.currentTarget);
  });
  const waysOut = element('p', message('review.waysOutHint'), 'ways-out');
  const publicationLink = element('div');
  // Who can choose a local edition, with 「變更」 opening 管理存取 (field report on 1.0.35).
  const localAssistants = element('div', undefined, 'local-assistants');
  let assistantsKey;
  const publishStatus = element('p');
  publishStatus.setAttribute('role', 'status');
  const outActions = element('div');
  outActions.className = 'bi-actions';
  outActions.append(useLocallyButton, exportOffline, publishButton);
  const actionsList = element('ol');
  for (const [label, ...content] of [[message('biBuilder.review'), review], [message('jobs.approve'), progressLabel, approvalLink],
    [message('biBuilder.publish'), publishReason, waysOut, outActions, publicationLink, localAssistants, publishStatus,
      ...(sourceAuthor ? [sourceAuthor.publication] : [])]]) {
    const step = element('li');
    step.append(element('strong', label), ...content);
    actionsList.append(step);
  }
  nextActions.append(element('h4', message('biBuilder.reviewNextActions')), actionsList);
  reviewArea.insertBefore(nextActions, reviewSettings);
  const panels = [library, ...areas, reviewArea, publishArea];
  panels.forEach((section, index) => {
    // The Knowledge-Base Application's source block is part of stage 1, not a step of its own.
    if (multiSource && section === library) return;
    const heading = section.querySelector('h3');
    heading.id = 'bi-builder-heading-' + stageIds[index];
    heading.tabIndex = -1;
    section.setAttribute('aria-labelledby', heading.id);
  });
  const report = element('div');
  report.className = 'bi-stage-report';
  report.append(validation);
  const retryStage = button(message('biBuilder.retry'), 'retry-stage', () => selectStep(1, true));
  report.append(retryStage);
  for (const action of [createWorkspace, run, auto, ingestRun, testingRun, nextReview, submit, review]) action.classList.add('bi-primary');
  // The default guidance (「請在上方選擇…」, 「請前往…」) is marked, so the collapsed header can leave it out and keep only
  // the stage row; a real status, progress or error still shows (company test PC, 1.2.8: 91 px instead of ~60).
  if (multiSource) {
    const guidance = [message('kbSources.ready'), message('kbSources.ready-collapsed'), message('biBuilder.readyIngest'), message('biBuilder.readyConvert')];
    const mark = () => feedback.toggleAttribute('data-guidance', guidance.some(text => resolveText(text) === feedback.textContent));
    new MutationObserver(mark).observe(feedback, { childList: true, characterData: true, subtree: true });
    mark();
  }
  const statusRow = element('div');
  statusRow.className = 'bi-progress';
  statusRow.append(progressTitle, progress, feedback, elapsed, runSummary);
  const viewTabs = element('div', undefined, 'views');
  viewTabs.className = 'bi-view-tabs';
  viewTabs.setAttribute('role', 'tablist');
  // The Knowledge-Base page names its own views (company test PC, 1.0.60: it read 「BI 知識庫檢視」).
  setAttribute(viewTabs, 'aria-label', multiSource ? message('kbSources.views') : message('biBuilder.views'));
  const build = element('div', undefined, 'build');
  build.className = 'bi-build-view';
  const inspection = biInspection(api, signal, selectedTarget, () => selectView('cards', true), openWorkingCard, () => packDomain, openPanel,
    ids => deleteWorking('card', ids));

  function confirmWorkingDeletion({ items, derived }) {
    const dialog = element('dialog', undefined, 'delete-dialog');
    dialog.className = 'settings-dialog';
    dialog.setAttribute('aria-labelledby', 'bi-builder-delete-title');
    const form = element('form');
    form.method = 'dialog';
    const list = entries => {
      const names = element('ul');
      names.append(...entries.map(({ name }) => element('li', name)));
      return names;
    };
    const include = check('delete-derived');
    const related = list(derived);
    related.hidden = true;
    include.onchange = () => { related.hidden = !include.checked; };
    const cancel = button(message('ui.cancel'), undefined, () => dialog.close());
    cancel.autofocus = true;
    const submit = element('button', message('ui.confirm-deletion'), 'confirm-delete');
    submit.type = 'submit';
    submit.value = 'delete';
    submit.className = 'button-danger';
    const actions = element('div');
    actions.className = 'settings-actions';
    actions.append(cancel, submit);
    form.append(element('h2', message('biBuilder.deleteConfirmTitle'), 'delete-title'),
      element('p', message('biBuilder.deleteConfirmDetail')), list(items),
      ...(derived.length ? [field(message('biBuilder.deleteDerivedCards'), include), related] : []), actions);
    dialog.append(form);
    document.body.append(dialog);
    return new Promise(resolve => {
      const abort = () => dialog.close();
      signal.addEventListener('abort', abort, { once: true });
      dialog.addEventListener('close', () => {
        signal.removeEventListener('abort', abort);
        dialog.remove();
        resolve(!signal.aborted && dialog.returnValue === 'delete' ? include.checked : undefined);
      }, { once: true });
      dialog.showModal();
    });
  }

  async function deleteWorking(kind, ids, run, closed) {
    if (!ids.length || busy || signal.aborted) return false;
    const schemaId = schema.value;
    let deleted = false;
    await perform(async () => {
      const args = { schema: schemaId, kind, ids, run };
      const plan = await api.call('bi.workingdeletion', args);
      const includeDerived = await confirmWorkingDeletion(plan);
      if (includeDerived === undefined || schema.value !== schemaId) return;
      const result = await api.call('bi.workingdeletion', { ...args, includeDerived, token: plan.token });
      deleted = true;
      closed?.();
      choose(result.choices);
      for (const id of ids) {
        selectedSources.delete(id);
        selectedCandidates.delete(id);
      }
      const refreshed = kind === 'run' ? ids : run ? [run] : [];
      if (current && !refreshed.includes(current.id)) refreshed.push(current.id);
      for (const id of refreshed) {
        const updated = await api.call('bi.status', { id });
        ledger.set(id, updated);
        if (current?.id === id) {
          if (updated.sourceRemoved && !updated.candidates.length && !updated.reviewId) resetRun();
          else draw(updated, false);
        }
      }
      sourceRenderKey = undefined;
      drawSources();
      refreshInspection();
      setText(feedback, joinText([message('biBuilder.deletedWorking', { count: result.deleted }),
        result.cleanupPending && message('biBuilder.sourceCleanupPending')]));
    }, { announce: false, fallback: message('biBuilder.deleteChanged') });
    return deleted;
  }
  const views = [
    { id: 'build', label: message('biBuilder.buildView'), body: build },
    { id: 'dashboard', label: message('biBuilder.dashboard'), body: inspection.dashboard },
    { id: 'cards', label: message('biBuilder.cardsView'), body: inspection.cards },
  ];
  for (const view of views) {
    const tab = button(view.label, 'view-' + view.id, () => selectView(view.id));
    view.tab = tab;
    view.body.id = 'bi-builder-viewbody-' + view.id;
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-controls', view.body.id);
    view.body.setAttribute('role', 'tabpanel');
    view.body.setAttribute('aria-labelledby', tab.id);
    viewTabs.append(tab);
  }
  viewTabs.addEventListener('keydown', event => {
    const current = views.findIndex(({ id }) => id === activeView);
    const change = { ArrowLeft: -1, ArrowRight: 1, Home: -current, End: views.length - 1 - current }[event.key];
    if (change === undefined) return;
    event.preventDefault();
    selectView(views[(current + change + views.length) % views.length].id, true);
  });
  const sharing = element('nav');
  sharing.className = 'bi-sharing';
  sharing.setAttribute('aria-label', resolveText(message('biBuilder.sharing')));
  if (!multiSource) sharing.append(stageButtons[4], stageButtons[5]);
  const topRow = element('div');
  topRow.className = 'bi-top-row';
  const domainRow = element('div');
  domainRow.className = 'bi-domain-row';
  // Knowledge-Base Application: one row of 知識庫來源類型, 知識庫 and 知識庫領域 at the very top; the buttons follow below.
  const choiceRow = topKind && element('div', undefined, 'top-choices');
  // 收合 hides the header line and the view tab row, leaving only the stage row (owner request 2026-12-15); the choice is
  // remembered per viewer in this browser.
  const topToggle = choiceRow && button('', 'top-toggle', () => setTopCollapsed(!topCollapsed(), true));
  if (choiceRow) {
    choiceRow.className = 'bi-choice-row';
    const choiceFields = [['kind', field(message('kbSources.top-kind'), topKind)], ['schema', field(message('biBuilder.knowledgeBase'), schema)],
      ['domain', field(message('kbSources.top-domain'), domainScope)]].map(([name, label]) => {
      label.id = 'bi-builder-top-' + name + '-field';
      return label;
    });
    choiceRow.append(...choiceFields);
    for (const choice of [topKind, schema, domainScope]) choice.addEventListener('change', drawTopSummary);
    // 審核 and 發布 are stages 4 and 5; 管理領域 is the last item of the domain list.
    topRow.hidden = true;
  } else {
    topRow.append(field(message('biBuilder.knowledgeBase'), schema), stageButtons[0], sharing);
    domainRow.append(field(message('biBuilder.packDomain'), domainScope), manageDomains);
  }
  // 「專案 ▾」 holds the three domain-project actions at the end of the view tab row (owner request 2026-12-13).
  const projectMenu = actionMenu('project', message('biConvert.projectMenu'), [projectOpen, applyProject, syncProject]);
  // Knowledge-Base Application: one header line with the choices (or their one-line summary) on the left and the
  // connection state, ⚙ and 展開/收合 on the right (owner request 2026-12-13).
  const pageTools = location && element('div', undefined, 'page-tools');
  if (pageTools) {
    pageTools.className = 'bi-page-tools';
    const gear = button('⚙', 'server-settings', event => openServerSettings(event.currentTarget));
    setAttribute(gear, 'aria-label', message('kbSources.server-settings'));
    setAttribute(gear, 'title', message('kbSources.server-settings'));
    gear.setAttribute('aria-expanded', 'false');
    const indicator = element('span', undefined, 'server-state');
    indicator.className = 'bi-server-state';
    indicator.setAttribute('role', 'status');
    const dot = element('span');
    dot.className = 'bi-server-dot';
    dot.setAttribute('aria-hidden', 'true');
    const caption = element('span');
    caption.className = 'bi-server-caption';
    indicator.append(dot, caption);
    pageTools.append(indicator, gear, ...(topToggle ? [topToggle] : []));
    const group = element('div', undefined, 'server-configuration');
    group.className = 'bi-settings';
    group.append(location.serverSettings);
    settingsGroups.push(group);
    settingsRack.append(group);
    settingsByStage.set('server', { group, label: message('kbSources.server-settings'), triggers: [gear] });
    server.ui = { gear, indicator, caption };
    drawServerState();
    if (server.open) openServerSettings();
  }
  const buildBar = element('div');
  buildBar.className = 'bi-build-bar';
  buildBar.append(stageNav, auto);
  const commandBar = element('div');
  commandBar.className = 'bi-command-bar';
  // Knowledge-Base only styles (BI Knowledge is frozen at 1.9.8 and keeps its layout).
  if (multiSource) commandBar.dataset.sources = 'multi';
  const header = element('div', undefined, 'header');
  header.className = 'bi-header';
  // BI Knowledge: its knowledge base row and domain row share the header line and wrap when narrow.
  header.append(...(choiceRow ? [choiceRow] : [topRow, domainRow]), ...(pageTools ? [pageTools] : []));
  const tabRow = element('div', undefined, 'tab-row');
  tabRow.className = 'bi-tab-row';
  tabRow.append(viewTabs, projectMenu.container);
  commandBar.append(header, tabRow, buildBar, statusRow);
  // Collapsed, the connection state (its dot; the words stay its accessible name and title) and 展開 move to the right
  // end of the stage row.
  const collapsedTools = topToggle && element('div', undefined, 'collapsed-tools');
  if (collapsedTools) {
    collapsedTools.className = 'bi-collapsed-tools';
    collapsedTools.hidden = true;
    buildBar.append(collapsedTools);
    topToggle.setAttribute('aria-controls', header.id + ' ' + tabRow.id);
  }
  const historySection = element('details', undefined, 'history-section');
  historySection.className = 'bi-history';
  historySection.append(element('summary', message('biBuilder.history')), history);
  build.append(...panels.slice(1), historySection);
  form.append(commandBar, ...(multiSource ? [] : [library]), ...views.map(({ body }) => body), settingsRack);

  let current;
  let busy = false;
  let activeStep = 0;
  let activeView = 'build';
  let previewSource;
  let sourceRenderKey;
  let settings;
  let settingsSchema;
  let choices = [];
  let choosing = false;
  let inboxSchedule, inboxElsewhere = false, resumableIntakes = [];
  let startedAt;
  let createdNoticeShown = false;
  // 自動執行's own span, from its start to its end, shown instead of the last stage's (Knowledge-Base).
  let automaticSpan;
  // 自動執行's closing 「已送審…」 message and its notes, replaced by the next step once every card is decided.
  let autoSubmitted;
  let progressTimer;
  let reviewOpener;
  let reviewProgress;
  let reviewRequest;
  let reviewedRunRequest;
  let reviewTimer;
  let linkedVault;
  const ledger = new Map();
  if (topToggle) {
    let collapsed = false;
    try { collapsed = localStorage.getItem(topRowStorage) === 'true'; } catch { /* Storage can be unavailable; start expanded. */ }
    setTopCollapsed(collapsed, false);
  }
  selectView('build');
  selectStep(0);
  // The connection state next to ⚙ is read at once, whatever the source type.
  location?.loadServer();
  signal.addEventListener('abort', () => {
    clearInterval(progressTimer);
    clearTimeout(reviewTimer);
  }, { once: true });

  /** Opens the Knowledge Server settings in the side panel; focus returns to ⚙ (or the given opener) on close. */
  function openServerSettings(opener) {
    if (!server.ui) {
      server.open = true;
      return;
    }
    server.open = false;
    openStageSettings('server', opener ?? server.ui.gear);
  }

  /** The dot and text next to ⚙: 「已連線 192.0.2.10」, 「未連線」 or, while the saved connection is read, 「檢查連線中…」. */
  function drawServerState() {
    if (!server.ui) return;
    const { indicator, caption } = server.ui;
    const state = server.state ?? { checking: true };
    const text = state.connected ? message('kbSources.server-connected', { address: state.address }) :
      state.checking ? message('kbSources.server-checking') : message('kbSources.server-disconnected');
    indicator.dataset.state = state.connected ? 'connected' : state.checking ? 'checking' : 'disconnected';
    setText(caption, text);
    // Collapsed, only the dot shows; the words stay its accessible name and its tooltip.
    setAttribute(indicator, 'title', text);
  }

  function publication() { return reviewProgress?.publication || current?.publication; }
  // The current review's edition is used only on this OEP and not published yet.
  function localEdition() { return Boolean(reviewProgress?.publication && reviewProgress.localEdition); }

  function publishBlock() {
    if (current?.staleReviewId) return message('review.biStaleSource');
    if (localEdition()) return localVersion(reviewProgress.publicationVersion);
    if (reviewProgress?.publication) return publishedVersion(reviewProgress.publicationVersion);
    if (current?.publication) return message('jobs.published');
    if (!reviewProgress) return message('review.biReviewLoading');
    if (reviewProgress.staleSource) return message('review.biStaleSource');
    if (reviewProgress.staleBase) return message('review.biStaleBase');
    if (reviewProgress.status === 'rejected') return message('biBuilder.rejectedHint');
    const remaining = reviewProgress.cards && reviewProgress.cards.total - reviewProgress.cards.decided;
    if (reviewProgress.status === 'pending' && remaining) return message('review.biCardsRemaining', { count: remaining });
    if (reviewProgress.status !== 'approved') return message('review.biApprovalRequired');
  }

  // Every card is decided but the review is not approved yet: approval is its own last step, the 「核准」 button at the
  // bottom of the review (field report on KB 1.2.12: 「已決定 11／11 張」 with 發布 off and no hint why). Knowledge-Base
  // only; BI Knowledge is frozen at 1.9.8.
  function awaitingApproval() {
    const cards = reviewProgress?.cards;
    return Boolean(multiSource && cards && reviewProgress.status === 'pending' && cards.decided >= cards.total &&
      !reviewProgress.staleSource && !reviewProgress.staleBase && !current?.staleReviewId);
  }

  function canPublish() { return Boolean(reviewId() && !busy && !publishBlock()); }
  // Publish turns a local edition into a published one.
  function canPromote() { return Boolean(reviewId() && !busy && localEdition() && !current?.staleReviewId); }

  function drawReviewProgress() {
    nextActions.hidden = !reviewId();
    publishHint.hidden = !nextActions.hidden;
    exportFile.hidden = !publication();
    exportFile.disabled = busy;
    if (!reviewId()) return;
    const cards = reviewProgress?.cards;
    const state = reviewProgress?.status;
    const approve = awaitingApproval();
    const label = state === 'approved' ? message('jobs.approved') : approve ? message('kbSources.review-decided', cards) : cards ?
      message('review.biCardProgress', { ...cards, remaining: cards.total - cards.decided }) : publishBlock();
    const reason = approve ? message('kbSources.review-approve-reason') : publishBlock() ?? message('review.biPublishExplanation');
    const linkLabel = approve ? message('kbSources.review-open-approve') : message('biBuilder.returnToReview');
    for (const [node, text] of [[progressLabel, label], [publishReason, reason], [approvalLink, linkLabel]]) {
      if (node.textContent !== resolveText(text)) setText(node, text);
    }
    if (approve && [states.pending, states['awaiting-review']].some(text => feedback.textContent === resolveText(text))) {
      setText(feedback, message('kbSources.review-decided', cards));
    } else if (approve && autoSubmitted && feedback.textContent === autoSubmitted.text) {
      // 自動執行's 「已送審…」 gives way to the next step too, keeping its held-card and failed-file notes.
      setText(feedback, joinText([message('kbSources.review-decided', cards), ...autoSubmitted.notes].filter(Boolean), ' '));
      autoSubmitted = undefined;
    }
    // The way on is the one highlighted action: 「開啟審核並核准」 once every card is decided, 「開啟審核」 before
    // (field test of KB 1.2.17: both were highlighted).
    approvalLink.classList.toggle('bi-primary', approve);
    review.classList.toggle('bi-primary', !approve);
    review.disabled = approvalLink.disabled = busy;
    approvalLink.hidden = state !== 'pending';
    publishButton.disabled = !canPublish() && !canPromote();
    publishButton.hidden = Boolean(publication()) && !localEdition();
    useLocallyButton.disabled = exportOffline.disabled = !canPublish();
    useLocallyButton.hidden = exportOffline.hidden = waysOut.hidden = Boolean(publication());
    const vault = publication() ? current.vault : undefined;
    const key = localEdition() ? JSON.stringify([current.vault, reviewProgress.assistants]) : undefined;
    if (key !== assistantsKey) {
      assistantsKey = key;
      localAssistants.replaceChildren(...(key ? [assistantsNote(reviewProgress.assistants,
        () => openKnowledge(current.vault, { access: true }), current.vault)] : []));
    }
    if (vault !== linkedVault) {
      publicationLink.replaceChildren(...(vault ? [knowledgeLink(vault, openKnowledge)] : []));
      linkedVault = vault;
    }
  }

  async function refreshReviewedRun() {
    const displayed = current;
    if (!displayed || signal.aborted) return;
    const revision = publication();
    if (reviewedRunRequest?.displayed === displayed && reviewedRunRequest.revision === revision) return;
    const active = reviewedRunRequest = { displayed, revision };
    const isCurrent = () => !signal.aborted && current === displayed && reviewedRunRequest === active && !busy;
    try {
      const result = await api.call('bi.status', { id: displayed.id });
      if (isCurrent()) draw(result, false);
    } catch (error) {
      if (isCurrent()) setText(feedback, errorText(error));
    } finally {
      if (reviewedRunRequest === active) reviewedRunRequest = undefined;
    }
  }

  async function refreshReview(fresh = false) {
    const id = reviewId();
    if (!id || signal.aborted) return;
    if (!fresh && reviewRequest?.id === id) return reviewRequest.done;
    clearTimeout(reviewTimer);
    // A response captured before the review action may still be in flight.
    const isCurrent = () => !signal.aborted && reviewId() === id && reviewRequest?.done === done;
    const done = request(reviewEndpoint, { data: { action: 'progress', id,
      edit: reviewProgress?.cards ? reviewProgress.edit : undefined }, signal }).then(next => {
      if (!isCurrent()) return;
      const justPublished = next.publication && !publication();
      const cards = next.cards ?? (next.status === 'pending' && next.edit === reviewProgress?.edit ? reviewProgress.cards : undefined);
      reviewProgress = { ...next, cards };
      if (justPublished && activeStep === 4) selectStep(5);
      else drawReviewProgress();
      drawBadges();
      if (justPublished && !busy) void refreshReviewedRun();
    }).catch(error => {
      if (isCurrent() && !reviewProgress && !publication()) setText(publishReason, errorText(error));
    }).finally(() => {
      if (reviewRequest?.done !== done) return;
      reviewRequest = undefined;
      clearTimeout(reviewTimer);
      if (!signal.aborted && reviewId() === id && !reviewProgress?.publication && reviewProgress?.status !== 'rejected') {
        reviewTimer = setTimeout(() => void refreshReview(), 2500);
      }
    });
    reviewRequest = { id, done };
    return done;
  }

  function publishCurrentReview() {
    if (!canPublish() && !canPromote() || signal.aborted) return;
    let published;
    return perform(async () => {
      const id = reviewId();
      try { await request(reviewEndpoint, { data: { action: 'publish', id }, signal }); }
      finally { await refreshReview(true); }
      draw(await api.call('bi.status', { id: current.id }));
      setText(publishStatus, '');
      const vault = selectedWorkspace();
      if (reviewId() === id && current?.vault === vault && publication() && !localEdition()) {
        published = { vault, revision: publication(), version: reviewProgress?.publicationVersion };
      }
    }, { status: publishStatus }).then(() => {
      // Owner decision 2026-12-14: a knowledge base kept on an OEP knowledge service is pushed to it as part of 發布.
      // The edition stays published whatever happens to the push; the result is shown under 發布.
      if (published && !signal.aborted) return sourceAuthor?.published(published.vault, published.revision, published.version);
    });
  }

  function useCurrentReviewLocally() {
    if (!canPublish() || signal.aborted) return;
    return perform(async () => {
      const id = reviewId();
      try { await request(reviewEndpoint, { data: { action: 'use-locally', id }, signal }); }
      finally { await refreshReview(true); }
      draw(await api.call('bi.status', { id: current.id }));
      setText(publishStatus, message('review.usedLocally'));
    }, { status: publishStatus, announce: false });
  }

  function selectedTarget() { return choices.find(item => item.id === schema.value); }
  function selectedWorkspace() { return selectedTarget()?.working ? selectedTarget().vault : undefined; }

  function refreshInspection() { inspection.open(activeView === 'build' ? undefined : activeView); }

  function sourceNextStage() { return selectedTarget()?.cardCount ? 2 : 1; }

  function topCollapsed() { return commandBar.dataset.collapsed === 'true'; }

  // The start hint points at 展開 while the choices it names are hidden.
  function readyMessage() { return resolveText(message(topCollapsed() ? 'kbSources.ready-collapsed' : 'kbSources.ready')); }

  // Collapsed: only the stage row stays, with the connection dot and 展開 at its end. It stays visible in 儀表板 and 卡片
  // too, so 展開 is always reachable, and a stage chip returns to 建置.
  function setTopCollapsed(collapsed, remember) {
    const refocus = document.activeElement === topToggle;
    commandBar.dataset.collapsed = String(collapsed);
    header.hidden = tabRow.hidden = collapsed;
    collapsedTools.hidden = !collapsed;
    const indicator = server.ui?.indicator;
    if (collapsed) collapsedTools.append(...(indicator ? [indicator] : []), topToggle);
    else {
      if (indicator) pageTools.prepend(indicator);
      pageTools.append(topToggle);
    }
    buildBar.hidden = activeView !== 'build' && !collapsed;
    // Moving a focused button blurs it; keyboard users stay on the toggle.
    if (refocus) topToggle.focus();
    topToggle.setAttribute('aria-expanded', String(!collapsed));
    setText(topToggle, collapsed ? message('kbSources.top-expand') : message('kbSources.top-collapse'));
    setAttribute(topToggle, 'aria-label', collapsed ? message('kbSources.top-expand-label') : message('kbSources.top-collapse-label'));
    drawTopSummary();
    if (feedback.textContent === resolveText(message(collapsed ? 'kbSources.ready' : 'kbSources.ready-collapsed'))) setText(feedback, readyMessage);
    if (!remember) return;
    try { localStorage.setItem(topRowStorage, String(collapsed)); } catch { /* The choice then lasts for this page only. */ }
  }

  // Collapsed, the toggle's title names the chosen options, e.g. 「本機資料夾 · 文件筆記 · 全部領域」. The toggle follows
  // the selects in the page, so a language switch updates their option text before the title.
  function drawTopSummary() {
    if (!topToggle) return;
    setAttribute(topToggle, 'title', topCollapsed() ? () => [topKind, schema, domainScope]
      .map(choice => choice.selectedOptions[0]?.textContent.trim()).filter(Boolean).join(' · ') : message('kbSources.top-collapse-label'));
  }

  function selectView(id, focus = false) {
    if (id !== 'build') cancelVerifyRequest();
    activeView = id;
    for (const { id: name, body, tab } of views) {
      body.hidden = name !== id;
      tab.tabIndex = name === id ? 0 : -1;
      tab.setAttribute('aria-selected', String(name === id));
      if (focus && name === id) tab.focus();
    }
    // The Knowledge-Base Application's source block lives inside stage 1, which hides and shows it.
    if (!multiSource) library.hidden = id !== 'build' || activeStep !== 0;
    buildBar.hidden = id !== 'build' && !(topToggle && topCollapsed());
    markActiveStage();
    refreshInspection();
    drawVerify();
  }

  function markActiveStage() {
    stageButtons.forEach((control, i) => {
      if (i === activeStep && activeView === 'build') control.setAttribute('aria-current', 'step');
      else control.removeAttribute('aria-current');
    });
  }

  function selectStep(index, focus = false) {
    // The Knowledge-Base Application has no 「來源」 step: its source fields are at the top of 輸入與轉檔.
    if (multiSource && index === 0) index = 1;
    if (focus && activeView !== 'build') selectView('build');
    if (index !== 3) cancelVerifyRequest();
    const previous = panels[activeStep];
    const moveFocus = focus || (index !== activeStep && previous.contains(document.activeElement));
    activeStep = index;
    panels.forEach((section, i) => {
      if (multiSource && section === library) return;
      section.hidden = i !== index || (i === 0 && activeView !== 'build');
    });
    markActiveStage();
    const actions = [undefined, undefined, ingestActions, testingActions, reviewActions, publishActions][index];
    if (index === 1) sourceSplit.after(report);
    else if (actions) actions.before(report);
    else library.append(report);
    if (index === 5) publishActions.before(nextActions);
    else reviewSettings.before(nextActions);
    updateReportVisibility();
    controls();
    drawVerify();
    if (!moveFocus || activeView !== 'build') return;
    panels[index].querySelector('h3').focus();
  }

  function updateReportVisibility() {
    const needsRetry = current?.state === 'failed' || current?.state === 'needs-attention';
    report.hidden = !current || activeStep === 0 || activeStep === 5 ||
      (activeStep === 1 && !current.conversion && !current.repository && !needsRetry) ||
      (activeStep === 2 && !current.candidates.length && !current.repository && !needsRetry);
    retryStage.hidden = !needsRetry || ![2, 3].includes(activeStep) || current?.stage === 'ingest' && current.candidates.length > 0;
    report.dataset.stage = stageIds[activeStep];
  }

  async function applySchemaSelection(result) {
    choose(result.choices);
    if (result.choice) schema.value = draft.schema = result.choice;
    drawDomains();
    drawTemplates();
    await loadSettings();
    await restoreScopedRun(false);
    refreshInspection();
  }

  function drawInbox(state) {
    const { schedule: value, resumable, owner } = state ?? {};
    inboxSchedule = value;
    inboxElsewhere = Boolean(value && owner && owner !== (multiSource ? 'oep.kb-sources' : 'oep.bi-knowledge'));
    inboxOwner.hidden = !inboxElsewhere;
    setText(inboxOwner, !inboxElsewhere ? '' : owner === 'oep.bi-knowledge' ? message('biBuilder.inboxOwnedByBi') : message('biBuilder.inboxOwnedByKb'));
    resumableIntakes = resumable ?? [];
    if (value) {
      inboxTime.value = value.time;
      inboxZone.value = value.zone;
      setText(inboxStatus, inboxLabels[value.state]({
        time: value.time, zone: value.zone, title: choices.find(item => item.vault === value.target)?.title ?? value.target,
      }));
    } else setText(inboxStatus, message('biBuilder.inboxNone'));
    setText(pauseInbox, value?.state === 'paused' ? message('biBuilder.resumeInbox') : message('biBuilder.pauseInbox'));
    controls();
  }

  // Existing repository (「開啟此知識庫」) or a new one (「建立此知識庫」): the name field, button and hint follow the mode.
  function drawOpening() {
    const opening = location.opening();
    titleField.hidden = !location.needsTitle() && !opening;
    const suggestion = opening ? location.suggestedTitle() : '';
    if (suggestion !== titleSuggestion) {
      if (!title.value.trim() || title.value === titleSuggestion) title.value = draft.title = suggestion;
      titleSuggestion = suggestion;
    }
    const shown = opening && location.kind();
    if (shown === openingShown) return;
    openingShown = shown;
    setText(titleField.firstChild, opening ? message('kbSources.open-title') : message('biBuilder.title'));
    setText(createWorkspace, opening ? message('kbSources.open-existing') : message('biBuilder.createWorkspace'));
    setText(sourceHint, !opening ? message('kbSources.create-hint') : shown === 'git' ? message('kbSources.open-hint-git') : message('kbSources.open-hint'));
  }

  async function createKnowledgeBase() {
    setText(sourceStatus, message('biBuilder.creatingWorkspace'));
    const domains = initialDomains.value.split(/[,，]/u).map(name => name.trim()).filter(Boolean);
    // A name the chosen source type hides is never submitted.
    const name = !location || location.needsTitle() || location.opening() ? title.value.trim() : '';
    const source = location?.read(name);
    // 開啟此知識庫 for a repository already opened here switches to that copy instead of making a second one with the same
    // name (company test PC, 1.2.8). Matched by service and repository, never by name.
    if (source?.kind === 'service' && location.opening()) {
      const opened = await findOpened(source.serviceId, source.repositoryId, { settle: true });
      // With several copies, the one chosen in the notice; otherwise the only one.
      const target = opened.find(item => item.id === location.openedTarget()?.id) ?? opened[0];
      if (target) {
        // Shown once the switched-to knowledge base has loaded (loading clears this line).
        switchedNote = message('kbSources.opened-switched', { title: target.label });
        setText(sourceStatus, switchedNote);
        switchTo(target.id);
        return;
      }
    }
    // 建置來源 says the knowledge base is being created, not the previous one's source and commit (1.2.10 field report).
    sourceAuthor?.creating(true);
    // So do the top 知識庫 list and the build lines (1.2.11 field report: the previous name for about 7 s, its 「已發布」
    // summary for about 12 s). The new list replaces the placeholder; a failure puts the previous state back.
    const template = schema.value;
    const putBack = showCreating();
    const call = stop => api.call('bi.create', { title: name || undefined,
      schema: template, allowModel: consent.checked, ...(domains.length && { domains }), ...(source && { source }) }, stop);
    let result;
    try {
      result = sourceResult(source?.kind === 'git' || source?.kind === 'service' ? await sourceOperation.run(call) : await call());
    } catch (error) {
      sourceAuthor?.creating(false);
      putBack();
      throw error;
    } finally { location?.clearSecret(); }
    if (result.imported) {
      sourceAuthor?.creating(false);
      putBack();
      setText(sourceStatus, message('kbSources.imported'));
      openKnowledge(result.imported.id);
      return;
    }
    location?.created();
    const { workspace, choices } = result;
    await selectWorkspace(workspace, choices);
    setText(sourceStatus, message('biBuilder.workspaceCreated', { title: workspace.title }));
    createdNoticeShown = true;
  }

  // 「已建立「…」。請前往「輸入與轉檔」。」 is done with once a run starts (field test of KB 1.2.17: still shown
  // after 發布).
  function clearCreatedNotice() {
    if (!createdNoticeShown) return;
    createdNoticeShown = false;
    setText(sourceStatus, '');
  }

  function showCreating() {
    if (!multiSource) return () => {};
    const placeholder = optionText(message('biBuilder.creatingWorkspace'), '');
    // 建置進度 too: not the previous build's time and summary button (1.2.12 field test: 「321 秒」 while creating).
    const kept = { value: schema.value, produced: produced.textContent, feedback: feedback.textContent,
      elapsed: elapsed.textContent, summary: runSummary.hidden };
    schema.prepend(placeholder);
    schema.value = '';
    setText(produced, '');
    setText(feedback, message('biBuilder.creatingWorkspace'));
    setText(elapsed, '');
    runSummary.hidden = true;
    return () => {
      if (!placeholder.isConnected) return;
      placeholder.remove();
      schema.value = kept.value;
      setText(produced, kept.produced);
      setText(feedback, kept.feedback);
      setText(elapsed, kept.elapsed);
      runSummary.hidden = kept.summary;
    };
  }

  async function selectWorkspace(workspace, choices) {
    choose(choices);
    // The new knowledge base is selected even when the list showed another source type.
    const created = choices.find(({ id }) => id === workspace.choice);
    if (topKind && created?.sourceKind && created.sourceKind !== topKind.value) {
      choosing = true;
      try { location.setKind(created.sourceKind); } finally { choosing = false; }
      drawChoices(workspace.choice);
    }
    schema.value = draft.schema = workspace.choice;
    rememberSelection();
    // The source panel follows at once: not the previous knowledge base's Git state under the new name (1.2.8).
    sourceAuthor?.update(selectedWorkspace());
    // choose() drew the domains and the collapsed top row's summary for the previous choice; draw them for the new one.
    drawDomains();
    title.value = draft.title = '';
    titleSuggestion = '';
    location?.recheckOpened?.();
    initialDomains.value = '';
    clearDocumentSource();
    await loadSettings();
    resetRun();
    selectStep(0);
  }

  function clearDocumentSource() {
    url.value = draft.url = '';
    file.value = '';
    domainPicker.value = domainLabel.value = '';
    setText(domainStatus, '');
    drawDomains();
    file.dispatchEvent(new Event('change'));
  }

  function resetRun() {
    current = undefined;
    reviewProgress = undefined;
    reviewRequest = undefined;
    clearTimeout(reviewTimer);
    drawReviewProgress();
    previewSource = undefined;
    sourceRenderKey = undefined;
    selectedCandidates.clear();
    progress.value = 0;
    validation.replaceChildren();
    reviewConversionWarnings.replaceChildren();
    extractionReport.replaceChildren();
    pageReport.replaceChildren();
    setText(produced, '');
    const target = selectedTarget();
    setText(feedback, target?.cardCount ? message('biBuilder.readyIngest') :
      target?.working ? message('biBuilder.readyConvert') : multiSource ? readyMessage : message('biBuilder.ready'));
    setText(elapsed, '');
    updateReportVisibility();
    drawHistory();
    drawBadges();
    drawSources();
    drawCandidates();
    drawPanel();
    drawVerify();
    drawIngestFiles();
    labelRun();
  }

  async function restoreRun() {
    const target = selectedTarget();
    if (target?.working) {
      const workspace = await api.call('bi.workspace', { vault: target.vault });
      consent.checked = workspace.allowModel;
    } else consent.checked = draft.allowModel === true;
    await restoreScopedRun(true);
  }

  async function restoreScopedRun(follow) {
    const runs = scopedRuns();
    const previous = !follow && runs.find(item => item.id === current?.id);
    const scoped = packDomain && runs.find(item => item.reviewDomain === packDomain);
    const selected = scoped || previous || runs[0];
    if (selected) {
      const result = await api.call('bi.status', { id: selected.id });
      if (follow || working.has(result.state)) await watch(result);
      else draw(result, false);
    } else {
      resetRun();
      if (follow) selectStep(0);
    }
  }

  async function drawWorkspace(panel, workspace, domain) {
    if (panel.signal.aborted || signal.aborted) return;
    const body = panel.body;
    body.classList.add('bi-builder-details');
    const status = element('p');
    status.setAttribute('role', 'status');
    body.replaceChildren(element('h3', workspace.title), status);
    if (workspace.card) panel.setTitle(workspace.card.title);
    if (!workspace.cards.length) body.append(element('p', message('biBuilder.emptyWorkspace')));
    if (workspace.conflicts) body.append(element('p', message('biBuilder.workspaceConflicts', { count: workspace.conflicts })));
    const load = async (offset, card) => drawWorkspace(panel, await api.call('bi.workspace', { vault: workspace.id, offset, card, domain }), domain);
    if (workspace.offset > 0) body.append(button(message('biBuilder.previousCards'), undefined, () => perform(() => load(workspace.offset - 100), { status })));
    if (workspace.offset + workspace.cards.length < (workspace.total ?? workspace.summary?.cards)) {
      body.append(button(message('biBuilder.nextCards'), undefined, () => perform(() => load(workspace.offset + 100), { status })));
    }
    const cards = element('select', undefined, 'workspace-card');
    const available = workspace.cards.slice();
    if (workspace.card && !available.some(card => card.id === workspace.card.id)) available.unshift(workspace.card);
    cards.append(optionText(message('biBuilder.chooseCard'), ''), ...available.map(card => optionText(card.title + ' · ' + card.type, card.id)));
    cards.value = workspace.card?.id ?? '';
    cards.addEventListener('change', () => { void perform(() => load(workspace.offset, cards.value || undefined), { status }); });
    if (workspace.cards.length) body.append(field(message('biBuilder.workspaceCard'), cards));
    if (!workspace.card) return;
    const name = element('input', undefined, 'card-title');
    name.value = workspace.card.title;
    name.maxLength = 300;
    const fields = element('textarea', undefined, 'card-fields');
    fields.rows = 10;
    fields.maxLength = 32_000;
    fields.value = JSON.stringify(workspace.card.fields, null, 2);
    const apply = button(message('biBuilder.saveCard'), 'save-card', () => perform(async () => {
      await api.call('bi.editworkspace', { vault: workspace.id, version: workspace.version, card: workspace.card.id,
        title: name.value.trim(), fields: JSON.parse(fields.value) });
      await load(workspace.offset, workspace.card.id);
      if (panel.signal.aborted || signal.aborted) return;
      setText(panel.body.querySelector('[role=status]'), message('biBuilder.workspaceCardSaved'));
      panel.body.querySelector('#bi-builder-save-card').focus();
    }, { status }));
    body.append(field(message('biBuilder.cardTitle'), name), field(message('biBuilder.cardFields'), fields), element('p', message('biBuilder.editEvidence')), apply, status);
    name.focus();
  }

  function pairs(value) {
    return value.split('\n').filter(line => line.trim()).map(line => {
      const separator = line.indexOf(' = ');
      if (separator < 1 || !line.slice(0, separator).trim() || !line.slice(separator + 3).trim()) throw new Error(resolveText(message('biBuilder.lineFormat')));
      return [line.slice(0, separator).trim(), line.slice(separator + 3).trim()];
    });
  }

  const parseRules = value => Object.fromEntries(value.split('\n').filter(line => line.trim()).map(line => {
    const match = /^\s*(\S+?)\s*(?: = |:\s+)(\S.*)$/u.exec(line);
    if (!match) throw new Error(resolveText(message('biBuilder.fieldRuleFormat')));
    return [match[1], match[2].trim()];
  }));
  const parseQuestions = value => value.split('\n').filter(line => line.trim()).map(line => {
    if (line.trimStart().startsWith('{"question":')) return JSON.parse(line);
    const [[question, answer]] = pairs(line);
    if (answer === '[coverage]') return { question, expect: null, check: 'coverage' };
    if (/^\{"/u.test(answer)) {
      const { must, mustNot } = JSON.parse(answer);
      return { question, expect: null, must, mustNot };
    }
    return { question, expect: answer === '-' ? null : answer };
  });

  function applySettings(value, stage) {
    settings = value;
    if (!stage || stage === 'convert') {
      reader.value = value.convert.reader;
      removeClutter.checked = value.convert.removeClutter !== false;
      language.value = value.convert.ocr.language;
      ocrMode.value = value.convert.ocr.mode;
    }
    if (!stage || stage === 'ingest') {
      method.value = value.ingest.method;
      chosenAssistant = value.ingest.assistant ?? '';
      if (value.ingest.assistant && extractionHelpers.some(({ id }) => id === value.ingest.assistant)) ingestAssistant.value = value.ingest.assistant;
      drawIngestMethod();
      drawStageDestination();
      skill.value = value.ingest.skill ?? '';
      drawSkillOrigin();
      drawSkillTabs();
      model.value = value.ingest.model;
      duplicates.value = value.ingest.duplicates;
      minEvidence.value = value.ingest.minEvidence;
      const separator = selectedTarget()?.template ? ': ' : ' = ';
      fieldRules.value = Object.entries(value.ingest.labels).map(([key, label]) => key + separator + label).join('\n');
    }
    if (!stage || stage === 'testing') {
      benchmarkName.value = value.testing.name;
      drawQuestionList(value.testing.questions);
      testModel.value = value.testing.model;
      threshold.value = value.testing.threshold;
      questionSet.value = value.testing.questions.map(row => {
        const { question, expect, must, mustNot, check } = row;
        if (question.includes(' = ') || expect && (/^[{]"/u.test(expect) || ['-', '[coverage]'].includes(expect) || /[\r\n]/u.test(expect))) {
          return JSON.stringify(row);
        }
        return question + ' = ' + (check ? '[coverage]' : must || mustNot ? JSON.stringify({ must, mustNot }) : expect ?? '-');
      }).join('\n');
      evidenceChecks.checked = value.testing.evidenceChecks;
    }
    if (!stage || stage === 'dashboard') {
      const selected = [...(value.dashboard ?? Object.keys(dashboardLabels)), ...(value.analysisLayout ?? [])];
      dashboardOrder = [...selected, ...[...dashboardChecks.keys()].filter(view => !selected.includes(view))];
      for (const [view, input] of dashboardChecks) input.checked = selected.includes(view);
      drawDashboardEditor();
      verifyDashboardKey = '';
    }
    drawVerify();
  }

  function drawDashboardEditor() {
    dashboardEditor.replaceChildren(...dashboardOrder.map((view, index) => {
      const label = analysisLabels.get(view) ?? dashboardLabels[view];
      const row = element('div');
      row.className = 'bi-dashboard-view-setting';
      const inclusion = element('label');
      inclusion.append(dashboardChecks.get(view), element('span', label));
      row.append(inclusion);
      const moves = [
        ['up', -1, message('biBuilder.moveView-up', { view: resolveText(label) })],
        ['down', 1, message('biBuilder.moveView-down', { view: resolveText(label) })],
      ];
      for (const [direction, delta, description] of moves) {
        const other = index + delta;
        const move = button(direction === 'up' ? '↑' : '↓',
          'dashboard-' + view + '-' + direction, () => {
            [dashboardOrder[index], dashboardOrder[other]] = [dashboardOrder[other], dashboardOrder[index]];
            drawDashboardEditor();
            dashboardChecks.get(view).focus();
          });
        move.setAttribute('aria-label', resolveText(description));
        move.title = resolveText(description);
        move.disabled = other < 0 || other >= dashboardOrder.length;
        row.append(move);
      }
      return row;
    }));
  }

  async function refreshBenchmark() {
    if (current?.canBenchmark) draw(await api.call('bi.status', { id: current.id }), false);
  }

  function drawQuestionSets(names) {
    savedQuestions.replaceChildren(optionText(message('biBuilder.chooseQuestions'), ''), ...names.map(name => optionText(name, name)));
    savedQuestions.value = names.includes(settings.testing.name) ? settings.testing.name : '';
  }

  async function loadSettings(stage) {
    const target = schema.value;
    const domain = packDomain;
    const { settings, schema: effectiveSchema, names, skills = [], analyses = [] } = await api.call('bi.questions', { schema: target, domain });
    if (!signal.aborted && schema.value === target && packDomain === domain) {
      if (!stage || stage === 'ingest') {
        skillDefaults = new Map(skills.map(item => [item.id, item]));
        skill.replaceChildren(...skills.map(({ id, label }) => optionText(label || message('biBuilder.defaultSkill'), id)));
      }
      if (!stage || stage === 'dashboard') {
        for (const id of analysisLabels.keys()) dashboardChecks.delete(id);
        analysisLabels.clear();
        for (const view of analyses) {
          const { id } = view;
          analysisLabels.set(id, analysisTitle(view));
          dashboardChecks.set(id, check('dashboard-' + id));
        }
      }
      settingsSchema = effectiveSchema;
      drawTemplates();
      applySettings(settings, stage);
      if (!stage || stage === 'testing') drawQuestionSets(names);
      if (!stage || stage === 'convert') await loadConversionOptions();
      controls();
    }
  }
  // With the top-row source type, the list shows the knowledge bases bound to that type, plus the templates and the
  // knowledge bases that have no source binding, which every type can use.
  function listed(item) { return !topKind || !item.sourceKind || item.sourceKind === topKind.value; }

  // The knowledge base chosen last for each source type, per viewer. Switching the type, or opening the page without a
  // saved draft, returns to it instead of the first knowledge base listed (field report on 1.0.62: the 知識庫 list showed
  // another knowledge base than the one just created).
  function rememberSelection() {
    const item = selectedTarget();
    if (!topKind || !item?.sourceKind) return;
    try { localStorage.setItem(selectionStorage + item.sourceKind, item.id); } catch { /* Storage can be unavailable. */ }
  }
  function rememberedSelection(kind) {
    if (!topKind || !kind) return undefined;
    try { return localStorage.getItem(selectionStorage + kind) ?? undefined; } catch { return undefined; }
  }

  function choose(items) {
    choices = items;
    const previous = schema.value || draft.schema || rememberedSelection(topKind?.value);
    // A remembered knowledge base bound to another type switches the top-row type to it, so it stays selected.
    const kept = topKind && items.find(({ id }) => id === previous);
    if (kept?.sourceKind && kept.sourceKind !== topKind.value) {
      choosing = true;
      try { location.setKind(kept.sourceKind); } finally { choosing = false; }
    }
    drawChoices(previous);
  }

  function drawChoices(previous) {
    const shown = choices.filter(listed);
    // Two knowledge bases with the same name (two copies of one repository made before 1.2.10) get a short id each.
    // Knowledge-Base only: BI Knowledge is frozen at 1.9.8 and keeps its list as it was.
    const named = new Map();
    for (const item of shown) named.set(item.title, (named.get(item.title) ?? 0) + 1);
    const caption = item => multiSource && named.get(item.title) > 1 && item.vault ? item.title + ' · ' + shortCode(item.vault) : item.title;
    schema.replaceChildren(...shown.map(item => optionText(item.builtin && !item.vault.startsWith('bi-build-') ?
      message('biDocument.builtin') : caption(item), item.id)));
    if (shown.some(({ id }) => id === previous)) schema.value = previous;
    else if (topKind && previous) {
      // A remembered knowledge base that no longer exists falls back to a template, not the first one listed.
      const template = shown.find(item => !item.sourceKind);
      if (template) schema.value = template.id;
    }
    drawDomains();
    drawTemplates();
  }

  // The short code that tells two copies with the same name apart (the end of the knowledge base's id).
  function shortCode(vault) { return vault.replace(/[^0-9a-f]/giu, '').slice(-6); }

  function filterByKind() {
    if (choosing || !choices.length) return;
    const previous = schema.value;
    drawChoices(previous);
    const shown = choices.filter(listed);
    const remembered = shown.find(({ id }) => id === rememberedSelection(topKind.value));
    // A template this function chose (below) gives way to the knowledge base chosen last for the type switched back to.
    if (!previous || schema.value === previous && !(fallbackTemplate && remembered)) return;
    // The selected knowledge base belongs to another type. Open the one chosen last for this type; without one, a
    // template (a new knowledge base) rather than an unrelated knowledge base that merely comes first in the list.
    const next = remembered ?? shown.find(item => !item.sourceKind) ?? shown[0];
    if (next) schema.value = next.id;
    switchingKind = true;
    try { schema.dispatchEvent(new Event('change')); } finally { switchingKind = false; }
    fallbackTemplate = Boolean(next && !next.sourceKind);
  }

  function drawDomains() {
    const item = selectedTarget();
    const domains = item?.domains ?? [];
    const edit = domainPicker.value;
    const remembered = item && localStorage.getItem(domainScopeStorage + item.vault);
    packDomain = domains.some(({ id }) => id === remembered) ? remembered : '';
    domainScope.replaceChildren(optionText(message('biBuilder.allDomains'), ''), ...domainOptions(domains),
      ...(manageDomainsOption ? [manageDomainsOption] : []));
    domainScope.value = packDomain;
    drawTopSummary();
    drawScopeLines();
    const editable = domains.filter(({ id }) => id !== 'unclassified');
    domainPicker.replaceChildren(optionText(message('biBuilder.newDomain'), ''), ...domainOptions(editable));
    domainPicker.value = editable.some(({ id }) => id === edit) ? edit : '';
    loadDomain();
    domainManager.hidden = !item || item.vault.startsWith('bi-document-');
  }

  function drawTemplates() {
    const item = settingsSchema ?? selectedTarget();
    const current = templates.value;
    const applicable = choices.filter(choice => choice.vault.startsWith('bi-document-') && choice.template &&
      (!packDomain || !choice.templateDomains?.length || choice.templateDomains.includes(packDomain)));
    const versions = (left, right) => {
      const a = left.template.version.split('+')[0].split('.').map(Number);
      const b = right.template.version.split('+')[0].split('.').map(Number);
      return b[0] - a[0] || b[1] - a[1] || b[2] - a[2] ||
        Number(Boolean(right.template.definitions)) - Number(Boolean(left.template.definitions));
    };
    applicable.sort(versions);
    const latest = new Map();
    const revisions = new Set();
    const versionsToShow = applicable.filter(choice => {
      const type = choice.template.cardType === 'record' ? choice.schema : choice.template.cardType;
      if (!latest.has(type)) latest.set(type, choice);
      const revision = JSON.stringify([type, choice.template.reference]);
      if (revisions.has(revision)) return false;
      revisions.add(revision);
      return true;
    });
    const available = showSchemaHistory.checked ? versionsToShow : [...latest.values()];
    templates.replaceChildren(optionText(message('biBuilder.chooseSchemaTemplate'), ''), ...available.map(({ id, template }) =>
      optionText(joinText([template.label, template.file, template.version]), id)));
    templates.value = available.some(({ id }) => id === current) ? current : '';
    const template = item?.template;
    setText(schemaOrigin, template ? message('biBuilder.adoptedSchema', template) : message('biBuilder.noExportSchema'));
    setText(schemaFields, template ? message('biBuilder.schemaFields', { fields: item.fields.join(', ') }) : '');
    templates.parentElement.hidden = applyTemplate.hidden = !available.length;
    showSchemaHistory.parentElement.hidden = versionsToShow.length <= latest.size;
  }

  function controls() {
    for (const group of [form, ...settingsGroups]) {
      for (const input of group.querySelectorAll('input, select, textarea')) input.disabled = busy;
    }
    for (const action of [pickerButton, importSchemas, ingestRun, testingRun]) action.disabled = busy;
    for (const save of [saveConvert, saveIngest, saveTesting, saveDashboard, run, auto, pickFiles, pickFolder]) {
      save.disabled = busy || !schema.value || !settings;
    }
    useFolderPath.disabled = pickFolder.disabled || !folderPath.value.trim();
    for (const action of [createWorkspace, importWorkspace, prepareWorkspace]) action.disabled = busy || !schema.value || !settings;
    createWorkspace.disabled ||= location ? !location.usable() || location.needsTitle() && !title.value.trim() : !title.value.trim();
    if (location) drawOpening();
    const sourceVault = selectedWorkspace();
    sourceAuthor?.update(sourceVault, current?.vault === sourceVault && !localEdition() ? publication() : undefined);
    saveDomain.disabled = busy || domainManager.hidden;
    openSkill.disabled = busy || !skillDefaults.has(skill.value);
    drawSkillTabs();
    candidateSelectionControls();
    ratingControls();
    domainScope.disabled = manageDomains.disabled = busy || !schema.value;
    reviewTestingSettings.disabled = dashboardSettings.disabled = verifyDashboardSettings.disabled = busy || !settings;
    verifyRun.disabled = busy;
    verifyRun.hidden = !current?.canBenchmark;
    reviewBenchmark.disabled = busy;
    reviewBenchmark.hidden = !current?.canBenchmark;
    for (const move of dashboardEditor.querySelectorAll('button')) {
      const row = move.parentElement;
      move.disabled = busy || (move.id.endsWith('-up') ? !row.previousElementSibling : !row.nextElementSibling);
    }
    benchmarkStale.hidden = !current?.canBenchmark || current.benchmarkCurrent && benchmarkInScope(current) || current.state === 'testing';
    applyTemplate.disabled = busy || !templates.value;
    ingestRun.hidden = current?.state !== 'converted' || current?.sourceRemoved;
    run.classList.toggle('bi-primary', ingestRun.hidden);
    prepareWorkspace.hidden = !selectedTarget()?.cardCount && !selectedTarget()?.workingChanges;
    deleteSources.disabled = busy || !selectedSources.size;
    moreSources.disabled = busy;
    runSummary.hidden = !current;
    nextTesting.disabled = nextReview.disabled = retryStage.disabled = busy;
    nextTesting.hidden = !selectedTarget()?.cardCount || current?.state === 'ingested';
    nextReview.hidden = current?.state !== 'validated' || Boolean(current?.reviewId) || current?.scheduled;
    saveInbox.disabled = busy || inboxElsewhere || !selectedTarget() || selectedTarget().vault.startsWith('bi-document-');
    pauseInbox.disabled = busy || inboxElsewhere;
    pauseInbox.hidden = !inboxSchedule;
    const vault = selectedTarget()?.vault;
    const savedCount = resumableIntakes.reduce((total, { target, count }) => total + (!target || target === vault ? count : 0), 0);
    resumeInbox.hidden = savedInbox.hidden = !savedCount || !vault || vault.startsWith('bi-document-');
    resumeInbox.disabled = busy;
    setText(savedInbox, message('biBuilder.savedInboxCount', { count: savedCount }));
    testingRun.hidden = current?.state !== 'ingested';
    continueIngest.disabled = busy;
    continueIngest.hidden = current?.state !== 'needs-attention' || current.stage !== 'ingest' || current.canBenchmark ||
      !scopedCandidates(current).some(item => item.state === 'pass');
    submit.disabled = busy;
    submit.hidden = !canSubmit(current);
    stageButtons[4].disabled = stageButtons[5].disabled = busy;
    drawReviewProgress();
    for (const control of sourcePreview.querySelectorAll('#bi-builder-reconvert, #bi-builder-edit-source-hint, #bi-builder-edit-conversion')) {
      control.disabled = busy;
    }
    const projectAvailable = conversionAvailable && selectedTarget() && !selectedTarget().vault.startsWith('bi-document-');
    projectMenu.draw({ hidden: !projectAvailable, disabled: busy });
    converterSettings.hidden = conversionOverride.hidden = !conversionAvailable;
    drawIngestFiles();
  }

  function labelRun() {
    const retry = current?.state === 'failed' || current?.state === 'needs-attention';
    setText(run, retry && current.mode === 'step' ? message('biBuilder.retry') : message('biBuilder.runConvert'));
    setText(auto, retry && current.mode === 'automatic' ? message('biBuilder.retry') : message('biBuilder.run'));
  }

  function draw(result, follow = true) {
    const previous = current;
    const previousState = publication() ? 'published' : previous?.reviewState || previous?.state;
    current = result;
    if ((previous?.reviewId ?? previous?.staleReviewId) !== reviewId()) {
      clearTimeout(reviewTimer);
      reviewProgress = undefined;
      reviewRequest = undefined;
      setText(publishStatus, '');
      void refreshReview();
    }
    if (result.id !== previous?.id) {
      previewSource = result.id;
      selectedCandidates.clear();
    }
    ledger.set(result.id, result);
    const state = publication() ? 'published' : result.reviewState || result.state;
    if (follow || previous?.id !== result.id || previousState !== state) selectStep(state === 'published' ? 5 : runStage(result));
    if (result.state === 'extracting' && result.totalChunks > 0) {
      progress.value = 100 * result.completedChunks / result.totalChunks;
    } else if (working.has(result.state)) progress.removeAttribute('value');
    else progress.value = ['failed', 'needs-attention', 'rejected'].includes(state) ? 0 : 100;
    drawBadges();
    labelRun();
    const detail = state === 'needs-attention' && result.stage === 'ingest' && result.candidates.length ?
      (result.candidates.every(item => item.state === 'discarded') ? message('biBuilder.noEligibleCandidates') :
        result.candidates.some(item => item.state === 'needs-attention') ? message('biBuilder.repairHint') :
          message('biBuilder.candidateSelectionHint')) :
      state === 'needs-attention' && result.stage === 'testing' && result.benchmark?.state === 'failed' ?
        message('biBuilder.verifyFailedHint') :
      result.benchmark?.state === 'skipped' && state === 'validated' ? benchmarkLabels.skipped() :
      result.repository && state === 'validated' ? message('biBuilder.validatedRepository') :
      result.conversionIssues?.length ? message('biConvert.checks') :
      result.issue ? joinText([biDocumentIssues[result.issue], message('biBuilder.retryHint')]) : result.state === 'extracting' ?
      (result.extractionAssistant ? message('biDocument.assistantProgress', { completed: result.completedChunks, total: result.totalChunks,
        runs: result.assistantRuns, provider: helperAgentLabel(result.extractionAssistant) }) :
        message('biDocument.progress', { completed: result.completedChunks, total: result.totalChunks })) :
      // Every card decided: the next step is 核准, not 「已送審。請開啟審核工作台…」 (field test of KB 1.2.17).
      ['pending', 'awaiting-review'].includes(state) && awaitingApproval() ? message('kbSources.review-decided', reviewProgress.cards) :
      states[state] || states[result.state];
    if (feedback.textContent !== resolveText(detail)) setText(feedback, detail);
    validation.replaceChildren();
    if (result.conversionIssues?.length || result.helperIssue) validation.append(conversionCheckList(result));
    // Whether a helper can run is known when the run starts (OEP 1.0.64 tells the page no sign-in state): say where to
    // fix it. Knowledge-Base only.
    if (multiSource && result.helperIssue && result.stage === 'ingest') {
      // The content itself cannot go to a helper (a key or token in it, or too much of it): Settings would not help.
      const fix = result.helperIssue === 'external-secret' ? message('kbSources.helper-fix-secret') :
        result.helperIssue === 'external-input-limit' ? message('kbSources.helper-fix-size') : message('kbSources.helper-fix');
      validation.append(element('p', fix, 'helper-fix'));
    }
    reviewConversionWarnings.replaceChildren(conversionCheckList(result, true));
    extractionReport.replaceChildren();
    if (result.repository) {
      const { digestVerified, sizeVerified, ...details } = result.repository;
      validation.append(element('p', message('biBuilder.repositoryReport', details)),
        element('p', digestVerified && sizeVerified ? message('biBuilder.repositoryVerified') : message('biBuilder.repositoryPartial')));
    }
    if (result.conversion) {
      const converted = element('p', message('biBuilder.convertedSegments', { count: result.conversion.segments }));
      converted.dataset.finding = 'conversion';
      validation.append(converted);
      if (Number.isSafeInteger(result.conversion.removedBlocks)) validation.append(
        element('p', message('biBuilder.removedBlocks', { count: result.conversion.removedBlocks })));
    }
    const visibleCandidates = scopedCandidates(result).filter(item => item.state !== 'discarded');
    if (visibleCandidates.length) {
      const { accepted, held, both } = candidateCardCounts(visibleCandidates);
      const counts = element('p', joinText([message('biBuilder.validation', { accepted, held }),
        both && message('biBuilder.validationBoth', { count: both })].filter(Boolean)));
      counts.dataset.finding = 'candidates';
      const candidates = element('ul');
      for (const candidate of visibleCandidates) {
        const row = element('li');
        row.append(cardLink(candidate));
        if (candidate.issues.length) {
          const issues = element('ul');
          for (const issue of candidate.issues) {
            const finding = element('li');
            finding.append(cardLink(candidate, joinText([issue.field, biDocumentIssues[issue.code]])));
            finding.append(issueActions(result, candidate, issue, (action, opener) => {
              if (action === 'delete') return deleteWorking('candidate', [candidate.id], result.id);
              return openCandidate(candidate, opener, issue, action);
            }, repairAvailable));
            issues.append(finding);
          }
          row.append(issues);
        }
        candidates.append(row);
      }
      candidates.dataset.finding = 'candidates';
      extractionReport.append(element('h4', message('biBuilder.extractionReport')),
        element('p', message('biBuilder.extractionReportHint')), counts, candidates);
      if (result.droppedCandidates) {
        const dropped = element('p', message('biBuilder.droppedCandidates', { count: result.droppedCandidates }));
        dropped.dataset.finding = 'dropped-candidates';
        extractionReport.append(dropped);
      }
    }
    if (result.benchmark && (result.benchmarkDomain ?? '') === packDomain) {
      const benchmark = element('p', benchmarkLabels[result.benchmark.state](result.benchmark));
      benchmark.dataset.finding = 'benchmark';
      validation.append(benchmark);
      if (result.benchmark.results.length) {
        const questions = element('details');
        questions.dataset.finding = 'questions';
        questions.append(element('summary', message('biBuilder.questionResults')), ...benchmarkRows(result.benchmark));
        validation.append(questions);
      }
    }
    setText(produced, result.summary ? message('biBuilder.summary', { title: result.title, revision: result.publication, ...result.summary }) : '');
    updateReportVisibility();
    drawElapsed();
    drawHistory();
    drawSources();
    drawCandidates();
    drawPanel();
    drawVerify();
    controls();
  }

  function sourceName(result) {
    return result.batchCount ? message('biBuilder.batchSources', { count: result.batchCount }) : result.source.title || result.source.ref;
  }

  function benchmarkInScope(result) { return (result.reviewDomain ?? '') === packDomain; }
  // 送審 is offered, and 自動執行 submits, only for a validated run whose benchmark is current and in this scope.
  function canSubmit(result) {
    return result?.state === 'validated' && !result.scheduled && result.benchmarkCurrent !== false && benchmarkInScope(result);
  }

  function scopedCandidates(result) {
    return (result?.candidates ?? []).filter(candidate => !packDomain || (candidate.domainAssignment?.id ?? 'unclassified') === packDomain);
  }

  function sourceInScope(result) {
    if (!packDomain) return true;
    if (result.source.domainHint) return result.source.domainHint.id === packDomain;
    return scopedCandidates(result).length > 0 || result.sourceCardDomains?.includes(packDomain);
  }

  function openConversion(run, opener) {
    const label = run.source.originalHTML ? message('biSource.viewSource') : message('biMarkdown.editSource');
    renderConversion(run, openPanel('bi-conversion-' + run.id, label, opener));
  }

  function renderConversion(run, panel, savedFirst = false) {
    const scope = packDomain;
    void conversionEditor(api, panel, sourceName(run), run, result => {
      for (const item of ledger.values()) {
        if (item.id !== result.id && item.vault === result.vault && item.source.documentId === result.source.documentId &&
            item.source.ref === result.source.ref) {
          void api.call('bi.status', { id: item.id }).then(value => {
            if (signal.aborted) return;
            if (current?.id === value.id && scope === packDomain) draw(value, false);
            else { ledger.set(item.id, value); drawSources(); }
          }).catch(() => {});
        }
      }
      if (current?.id === result.id) draw(result, false);
      else { ledger.set(result.id, result); drawSources(); }
    }, () => !busy && scope === packDomain && matchingRuns(true).some(item => item.id === run.id && sourceInScope(item)),
    savedFirst, conversionCheckList);
  }

  async function reconvertSource(run) {
    const local = run.source.url ? undefined : file.files[0];
    // Files converted from a folder keep their path inside it as the source name.
    if (!run.source.url && local?.name !== run.source.ref.split('/').pop()) {
      setText(feedback, message('biBuilder.reselectSource', { name: run.source.ref }));
      pickerButton.focus();
      pickerButton.click();
      return;
    }
    let result;
    await perform(async () => {
      const source = local ? (await api.source(local)).id : undefined;
      result = await watch(await api.call('bi.reconvert', { id: run.id, source, allowModel: consent.checked }));
    });
    return result;
  }

  function openCompare(run, opener) {
    const panel = openPanel('bi-compare-' + run.id + ':' + (run.conversion?.revision ?? 0), message('biConvert.compare'), opener);
    if (panel.body.childElementCount) return;
    panel.body.append(conversionCheckList(run));
    void showConversionComparison(api, panel, run).catch(error => {
      if (!panel.signal.aborted) panel.body.append(element('p', errorText(error)));
    });
  }

  function openTrial(run, opener) {
    const panel = openPanel('bi-trial-' + run.id, message('biConvert.trial'), opener);
    const { body, signal: stop } = panel;
    if (body.childElementCount) return;
    const status = element('p');
    status.setAttribute('role', 'status');
    body.append(status);
    const replace = next => {
      sourceRenderKey = undefined;
      if (current?.id === run.id) draw(next, false);
      else { ledger.set(run.id, next); drawSources(); }
    };
    async function show(trial) {
      while (working.has(trial.state)) {
        await new Promise(resolve => setTimeout(resolve, 400));
        signal.throwIfAborted();
        trial = await api.call('bi.status', { id: trial.id });
      }
      const parent = await api.call('bi.status', { id: run.id });
      if (signal.aborted) return;
      replace(parent);
      if (stop.aborted) return;
      setText(status, trial.conversion ? '' : states[trial.state]);
      body.append(conversionCheckList(trial));
      const canAcknowledge = canAcknowledgeConversion(trial);
      const decide = decision => perform(async () => {
        const result = await api.call('bi.decidetrial', { id: trial.id, decision, acknowledged: decision === 'adopt' && canAcknowledge });
        if (signal.aborted) return;
        replace(result);
        if (!stop.aborted) panel.close();
        setText(feedback, decision === 'adopt' ? message('biConvert.adopted') : message('biConvert.discarded'));
      }, { status });
      const actions = element('div');
      actions.className = 'bi-actions';
      const adopt = button(canAcknowledge ? message('biConvert.adoptAcknowledged') : message('biConvert.adopt'),
        'adopt-conversion', () => decide('adopt'));
      adopt.disabled = trial.state !== 'converted' && !canAcknowledge;
      actions.append(adopt, button(message('biConvert.discard'), 'discard-conversion', () => decide('discard')));
      body.append(actions);
      if (trial.conversion) await showConversionComparison(api, panel, trial);
    }
    if (run.activeTrial) {
      void api.call('bi.status', { id: run.activeTrial }, stop).then(show).catch(error => {
        if (!stop.aborted) setText(status, errorText(error));
      });
      return;
    }
    if (!conversionOptions) return;
    const choices = conversionControls('trial');
    choices.update(conversionOptions, run.convertOverride ?? {}, true);
    const start = button(message('biBuilder.reconvert'), 'start-trial', () => perform(async () => {
      const next = await api.call('bi.reconvert', { id: run.id, choices: choices.read(), allowModel: consent.checked });
      start.remove();
      choices.group.remove();
      await show(next);
    }, { status, pending: states.converting }));
    body.append(choices.group, start);
  }

  function openSourceReader(run, opener) {
    const html = run.conversion?.extractor?.startsWith('html-') || run.conversion?.legacy;
    if (!run.source.originalHTML && !html) {
      openReader(openPanel, run.source.url, opener);
      return;
    }
    const title = message('preview.reader');
    const panel = openPanel('bi-source-reader-' + run.id, title, opener);
    const { body } = panel;
    if (body.childElementCount) return;
    if (run.source.originalHTML) {
      renderConversion(run, panel, true);
      return;
    }
    const address = externalURL(run.source.url);
    if (address) {
      const actions = element('div');
      actions.className = 'file-actions';
      openBrowserLink(address, message('biSource.original'), actions, panel.signal);
      body.append(actions);
    }
    const status = element('p', run.scheduled ? message('biSource.originalMissing') : message('biSource.originalReconvert'));
    status.setAttribute('role', 'status');
    body.append(status);
    if (run.scheduled) return;
    const reload = button(message('biBuilder.reconvert'), 'reader-reconvert', async () => {
      if (busy || panel.signal.aborted) return;
      reload.disabled = true;
      setText(status, states.converting);
      const result = await reconvertSource(run);
      if (panel.signal.aborted) return;
      if (result?.source.originalHTML) {
        body.replaceChildren();
        if (panel.isActive()) {
          panel.heading.tabIndex = -1;
          panel.heading.focus();
        }
        renderConversion(result, panel, true);
      } else {
        setText(status, message('biSource.reconvertFailed'));
        reload.disabled = false;
      }
    });
    body.append(reload);
  }

  function drawSources() {
    const sources = matchingRuns(true).filter(item => !item.repository && !item.batchCount && !item.sourceRemoved &&
      !(item.state === 'failed' && item.stage === 'convert' && !item.conversion) && sourceInScope(item));
    const available = new Set(sources.map(({ id }) => id));
    for (const id of selectedSources) if (!available.has(id)) selectedSources.delete(id);
    deleteSources.hidden = !sources.length;
    deleteSources.disabled = busy || !selectedSources.size;
    moreSources.hidden = !selectedTarget() || sourcePages.get(schema.value) === null;
    sourceSplit.hidden = !sources.length;
    if (!sources.length) {
      sourceRenderKey = undefined;
      sourceList.replaceChildren();
      sourcePreview.replaceChildren();
      return;
    }
    const selected = sources.find(({ id }) => id === previewSource) ?? sources[0];
    const key = JSON.stringify([packDomain, current?.id, selected.id, selected.state, selected.source.domainHint, selected.source.originalPDF,
      selected.source.originalHTML, selected.conversion?.revision, selected.conversion?.stale, selected.conversion?.segments,
      selected.pages?.length, selected.activeTrial, sources.map(({ id, source }) => [id, Boolean(source.domainHint)])]);
    if (sourceRenderKey === key) return;
    sourceRenderKey = key;
    sourceList.replaceChildren(...sources.map(item => {
      const row = element('li');
      const pick = button(joinText([sourceName(item), packDomain && !item.source.domainHint ? message('biBuilder.autoClassified') : undefined,
        item.events?.[0] && formatDate(item.events[0].at)]), undefined, () => {
        previewSource = item.id;
        drawSources();
        sourceList.querySelector('[aria-pressed="true"]')?.focus();
      });
      pick.setAttribute('aria-pressed', String(item === selected));
      const choose = check();
      setAttribute(choose, 'aria-label', message('biBuilder.selectSource', { name: sourceName(item) }));
      choose.checked = selectedSources.has(item.id);
      choose.onchange = () => {
        if (choose.checked) selectedSources.add(item.id);
        else selectedSources.delete(item.id);
        deleteSources.disabled = busy || !selectedSources.size;
      };
      const remove = button(message('biBuilder.deleteSource'), undefined, () => deleteWorking('run', [item.id]));
      setAttribute(remove, 'aria-label', message('biBuilder.deleteNamedSource', { name: sourceName(item) }));
      row.append(field(message('ui.select-choice'), choose), pick, remove);
      return row;
    }));
    const pages = element('ul');
    for (const page of selected.pages ?? []) pages.append(element('li', joinText([
      (page.locator.startsWith('image:') ? message('biOcr.image', { page: page.locator.slice(6), status: pageStates[page.status] }) :
        message('biOcr.page', { page: page.locator.slice(5), status: pageStates[page.unit ?? page.status] })),
      page.ocr?.engine, pageWarnings[page.warning],
    ])));
    pageReport.replaceChildren(pages);
    pageReport.hidden = !pages.children.length;
    sourcePreview.replaceChildren(element('h4', sourceName(selected)),
      element('p', joinText([message('biBuilder.sourceDomain'), selected.source.domainHint ? domainName(selected.source.domainHint) :
        message('biBuilder.autoDomain')])), pageReport);
    if (selected.conversionIssues?.length || selected.helperIssue) sourcePreview.append(conversionCheckList(selected));
    if (!selected.scheduled && canAcknowledgeConversion(selected)) {
      sourcePreview.append(button(message('biConvert.continueAcknowledged'), 'ack-conversion', () => perform(async () => {
        const result = await api.call('bi.ackconversion', { id: selected.id });
        sourceRenderKey = undefined;
        draw(result, false);
      })));
    }
    if (selected.source.originalPDF) sourcePreview.append(button(message('preview.pdfDocument'), 'original-pdf', async (event) => {
      const panel = openPanel('bi-original-pdf-' + selected.id, sourceName(selected), event.currentTarget);
      if (panel.body.childElementCount) return;
      panel.body.append(element('p', message('chat.loading-preview')));
      try {
        const [{ renderPDF }, response] = await Promise.all([import('./pdf-preview.js'), api.pdf(selected.id, panel.signal)]);
        await renderPDF(panel.body, await response.arrayBuffer(), panel.signal);
      } catch { if (!panel.signal.aborted) setText(panel.body, message('chat.could-not-load-the-preview')); }
    }));
    if (selected.source.url) sourcePreview.append(button(message('preview.reader'), 'source-reader',
      event => openSourceReader(selected, event.currentTarget)));
    if (selected.state === 'converted' && !selected.scheduled) {
      sourcePreview.append(button(message('biBuilder.editSourceHint'), 'edit-source-hint', event => editSourceHint(selected, event.currentTarget)));
    }
    if (selected.conversion?.legacy) sourcePreview.append(element('p', message('biBuilder.legacyConversion'), 'legacy-conversion'));
    if (selected.conversion && !selected.scheduled) {
      if (selected.conversion.edited) sourcePreview.append(element('p', message('biMarkdown.editedSource')));
      if (selected.conversion.stale) sourcePreview.append(element('p', message('biMarkdown.stale')));
      const needsEdit = selected.state === 'needs-attention' && selected.stage === 'convert';
      sourcePreview.append(button(selected.source.originalHTML && !needsEdit ? message('biSource.viewSource') : message('biMarkdown.editSource'),
        'edit-conversion', event => openConversion(selected, event.currentTarget)));
      if (selected.source.retained) {
        sourcePreview.append(button(message('biConvert.compare'), 'compare-conversion', event => openCompare(selected, event.currentTarget)));
      }
      sourcePreview.append(button(message(selected.activeTrial ? 'biConvert.trial' : 'biBuilder.reconvert'), 'reconvert',
        event => selected.source.retained ? openTrial(selected, event.currentTarget) : reconvertSource(selected)));
    }
    const excerpts = selected.conversion?.preview ?? [];
    for (const [index, { locator, text, title, ocr, segment }] of excerpts.entries()) {
      const excerpt = element('details');
      const markdown = element('div');
      excerpt.open = text.includes('](bi-asset:') || /^\|[ \t]*:?-{3,}/m.test(text);
      excerpt.append(element('summary', title || sourceLocation(locator, { segment: segment ?? index + 1, ocr })), markdown);
      sourcePreview.append(excerpt);
      appendConversionMarkdown(markdown, text, api, selected.id, signal);
    }
    if (selected.conversion?.segments > excerpts.length) sourcePreview.append(element('p',
      message('biBuilder.previewLimit', { shown: excerpts.length, total: selected.conversion.segments })));
    if (selected.id !== current?.id && ['converted', 'ingested'].includes(selected.state)) {
      sourcePreview.append(button(message('biBuilder.resumeSource'), undefined, () => perform(async () => {
        await watch(await api.call('bi.status', { id: selected.id }));
      })));
    }
  }

  // The imported files of this knowledge base (and domain) that have a converted copy, newest first.
  function importedSources() {
    return matchingRuns(true).filter(item => !item.repository && !item.batchCount && !item.sourceRemoved && item.conversion &&
      sourceInScope(item));
  }

  // 「檢視原始資料」: the imported files and a read-only view of the chosen one, using the viewers of the comparison view
  // (PDF pages, the sandboxed saved HTML copy, or the text OEP read). The first file is shown when the panel opens; each
  // other file is fetched only when it is chosen.
  function openRawSources(opener) {
    const panel = openPanel('bi-raw-sources', message('kbSources.raw-data'), opener);
    const { body } = panel;
    body.classList.add('bi-builder-details');
    const sources = importedSources();
    if (!sources.length) {
      body.replaceChildren(element('p', message('kbSources.raw-empty')));
      return;
    }
    const list = element('ul', undefined, 'raw-list');
    setAttribute(list, 'aria-label', message('kbSources.raw-files'));
    const view = element('div', undefined, 'raw-view');
    view.className = 'bi-raw-view';
    // The side panel is narrow, so the file list sits above the preview.
    const split = element('div');
    split.className = 'bi-raw-split';
    split.append(list, view);
    let viewing;
    const show = (item, pick) => {
      for (const other of list.querySelectorAll('button[aria-pressed]')) other.setAttribute('aria-pressed', String(other === pick));
      viewing?.abort();
      viewing = new AbortController();
      view.replaceChildren(element('h4', sourceName(item)));
      void showOriginalSource(api, view, item, AbortSignal.any([panel.signal, viewing.signal]));
    };
    list.replaceChildren(...sources.map(item => {
      const row = element('li');
      const pick = button(joinText([sourceName(item), item.events?.[0] && formatDate(item.events[0].at)]), undefined,
        event => show(item, event.currentTarget));
      pick.setAttribute('aria-pressed', 'false');
      pick.dataset.rawSource = item.id;
      row.append(pick);
      return row;
    }));
    body.replaceChildren(element('p', message('kbSources.raw-hint')), split);
    show(sources[0], list.querySelector('button'));
  }

  // Stage 2's file list: the converted files of a folder or multi-file build, or the single file of this run.
  function ingestItems() {
    if (!multiSource || !current?.conversion || current.repository || current.sourceRemoved) return [];
    return current.ingestSources ?? [{ id: current.id, ref: current.source.ref || sourceName(current) }];
  }

  // The name of a file's converted copy, which is Markdown: 「notes/alpha-note.txt」 → 「alpha-note.md」. A link uses the
  // last part of its path. OEP stores the copy itself under the run, so this is the name shown to the owner.
  function markdownName(ref) {
    const base = String(ref).split(/[?#]/)[0].split(/[\\/]/).filter(Boolean).pop() || String(ref);
    return /\.(md|markdown)$/i.test(base) ? base : base.replace(/\.[^.]*$/, '') + '.md';
  }

  // The selection only applies while the build waits for ingest; afterwards the build keeps the files it ingested.
  function ingestSelection() {
    const items = ingestItems();
    if (current?.state !== 'converted' || !items.length) return undefined;
    return { sources: items.filter(({ id }) => ingestChecked.has(id)).map(({ id }) => id) };
  }

  function drawIngestFiles() {
    if (!multiSource) return;
    const items = ingestItems();
    const key = JSON.stringify([current?.id, items.map(({ id }) => id)]);
    if (key !== ingestFileKey) {
      ingestFileKey = key;
      ingestChecked.clear();
      for (const { id } of items) ingestChecked.add(id);
      ingestFileList.replaceChildren(...items.map(({ id, ref }) => {
        const row = element('li');
        const markdown = markdownName(ref);
        const choose = check();
        choose.dataset.ingestSource = id;
        setAttribute(choose, 'aria-label', message('kbSources.ingest-file', { name: markdown, source: ref }));
        choose.addEventListener('change', () => {
          if (choose.checked) ingestChecked.add(id);
          else ingestChecked.delete(id);
          drawIngestFiles();
        });
        // The converted Markdown file is what ingest reads, so it is the main label; the file it came from is below.
        const names = element('span');
        names.className = 'bi-ingest-file-names';
        const name = element('span', markdown);
        name.className = 'bi-ingest-file-name';
        name.dataset.ingestName = '';
        name.dataset.uiContent = '';
        const origin = element('span', message('kbSources.ingest-origin', { name: ref }));
        origin.className = 'bi-ingest-file-origin';
        origin.dataset.ingestOrigin = '';
        names.append(name, origin);
        const show = button(message('kbSources.view-markdown'), undefined, event => openMarkdown(id, markdown, event.currentTarget));
        setAttribute(show, 'aria-label', message('kbSources.view-named-markdown', { name: markdown }));
        row.append(choose, names, show);
        return row;
      }));
    }
    ingestFiles.hidden = !items.length;
    const editable = current?.state === 'converted';
    for (const choose of ingestFileList.querySelectorAll('input[data-ingest-source]')) {
      choose.checked = ingestChecked.has(choose.dataset.ingestSource);
      choose.disabled = busy || !editable;
    }
    selectAllFiles.disabled = busy || !editable || ingestChecked.size === items.length;
    selectNoFiles.disabled = busy || !editable || !ingestChecked.size;
    selectAllFiles.hidden = selectNoFiles.hidden = ingestSelected.hidden = !editable;
    ingestSelected.disabled = busy || !ingestChecked.size;
    ingestRun.disabled = busy || editable && items.length > 0 && !ingestChecked.size;
    setText(ingestFileCount, editable ? message('kbSources.ingest-count', { selected: ingestChecked.size, total: items.length }) : '');
  }

  // A converted file as Markdown, read-only.
  function openMarkdown(id, name, opener) {
    const panel = openPanel('bi-markdown-view:' + id, name, opener);
    const { body, signal: stop } = panel;
    if (body.childElementCount) return;
    body.classList.add('bi-builder-details');
    const status = element('p', message('chat.loading-preview'));
    status.setAttribute('role', 'status');
    body.append(status);
    void api.call('bi.conversionmarkdown', { id }, stop).then(({ markdown }) => {
      if (stop.aborted) return;
      const view = element('div');
      view.className = 'bi-markdown-view';
      view.dataset.markdownView = id;
      status.remove();
      body.append(view);
      // Very long files are shown in part, so the page stays responsive.
      if (markdown.length > markdownViewLimit) body.prepend(element('p', message('kbSources.raw-truncated', { count: markdownViewLimit })));
      appendConversionMarkdown(view, markdown.slice(0, markdownViewLimit), api, id, stop);
    }).catch(error => { if (!stop.aborted) setText(status, errorText(error, message('chat.could-not-load-the-preview'))); });
  }

  function editSourceHint(source, opener) {
    const label = message('biBuilder.sourceDomain');
    const panel = openPanel('bi-source-hint', label, opener);
    const hint = element('select', undefined, 'source-hint');
    hint.append(optionText(message('biBuilder.autoDomain'), ''), ...domainOptions(selectedTarget()?.domains));
    hint.value = source.source.domainHint?.id ?? '';
    const status = element('p');
    status.setAttribute('role', 'status');
    const apply = button(message('biBuilder.saveDomain'), 'save-source-hint', () => perform(async () => {
      if (panel.signal.aborted || source.vault !== selectedTarget()?.vault && !matchingRuns(true).some(run => run.id === source.id)) return;
      const result = await api.call('bi.sourcedomain', { id: source.id, domain: hint.value || null });
      ledger.set(result.id, result);
      if (current?.id === result.id) await restoreScopedRun(false);
      else drawSources();
      setText(status, message('biBuilder.domainSaved'));
    }, { status }));
    const group = element('div');
    group.className = 'bi-settings';
    group.append(element('h3', sourceName(source)), field(label, hint), apply, status);
    panel.body.replaceChildren(group);
  }

  function cardLink(candidate, label = candidate.name || message('biDocument.unnamed')) {
    const link = button(label, undefined, event => openCandidate(candidate, event.currentTarget));
    link.className = 'bi-reference-link';
    return link;
  }

  function drawCandidates() {
    const scoped = scopedCandidates(current);
    const items = scoped.filter(item => item.state !== 'discarded');
    const discarded = scoped.filter(item => item.state === 'discarded');
    for (const item of discarded) selectedCandidates.delete(item.id);
    const scope = JSON.stringify([current?.id, packDomain]);
    if (scope !== discardedScope || !discarded.length) discardedGroup.open = false;
    discardedScope = scope;
    discardedGroup.hidden = !discarded.length;
    setText(discardedSummary, message('biBuilder.discardedCandidates', { count: discarded.length }));
    discardedList.replaceChildren(...discarded.map(item => {
      const row = element('li');
      const label = item.name || message('biDocument.unnamed');
      const discard = latestDiscard(item);
      const detail = element('div');
      detail.append(cardLink(item, label), element('p', joinText([discardReasonLabel(discard?.reason), discard?.note])));
      if (discard?.at) {
        const time = element('time', formatDate(discard.at));
        time.dateTime = discard.at;
        detail.append(time);
      }
      const restore = button(message('biBuilder.restoreCandidate'), undefined, () => reviseCandidates('restore', [item]));
      setAttribute(restore, 'aria-label', message('biBuilder.restoreNamedCandidate', { name: label }));
      row.append(detail, restore);
      if (canDeleteCandidate(current, item)) row.append(button(message('biBuilder.deleteCard'), undefined, () =>
        deleteWorking('candidate', [item.id], current.id)));
      return row;
    }));
    candidateList.hidden = !items.length;
    candidateList.replaceChildren(...items.map(item => {
      const row = element('li');
      const label = item.name || message('biDocument.unnamed');
      const state = item.state === 'needs-attention' ? message('biBuilder.stageAttention') : message('biBuilder.candidateReady');
      const pick = cardLink(item, joinText([label, state, item.domainAssignment ? domainName(item.domainAssignment) : message('biBuilder.unclassified')]));
      pick.dataset.featureFocus = 'bi-candidate:' + item.id;
      const checkbox = check();
      checkbox.dataset.candidate = item.id;
      checkbox.setAttribute('aria-label', resolveText(message('biBuilder.selectCandidate', { name: label })));
      checkbox.checked = selectedCandidates.has(item.id);
      checkbox.addEventListener('change', () => {
        if (checkbox.checked) selectedCandidates.add(item.id);
        else selectedCandidates.delete(item.id);
        candidateSelectionControls();
      });
      const selection = field(message('ui.select-choice'), checkbox);
      row.append(selection, pick);
      if (canDeleteCandidate(current, item)) row.append(button(message('biBuilder.deleteCard'), undefined, () =>
        deleteWorking('candidate', [item.id], current.id)));
      row.addEventListener('click', event => {
        if (event.target === row) pick.click();
      });
      return row;
    }));
  }

  function candidateSelectionControls() {
    const editable = !current?.reviewId && !current?.scheduled && !current?.conversion?.stale &&
      ['ingested', 'validated', 'needs-attention'].includes(current?.state);
    const items = scopedCandidates(current).filter(item => item.state !== 'discarded' && (editable || canDeleteCandidate(current, item)));
    const checked = items.filter(item => selectedCandidates.has(item.id));
    candidateActions.hidden = !items.length;
    candidateSelectAll.disabled = busy || !items.length;
    candidateSelectAll.checked = items.length > 0 && checked.length === items.length;
    candidateSelectAll.indeterminate = checked.length > 0 && checked.length < items.length;
    applyCandidates.disabled = busy || !editable || !checked.length || checked.some(item => item.state !== 'pass');
    applyAcceptedCandidates.disabled = busy || !editable || !items.some(item => item.state === 'pass');
    discardCandidates.disabled = busy || !editable || !checked.length;
    deleteCandidates.disabled = busy || !checked.some(item => canDeleteCandidate(current, item));
    restoreAll.disabled = busy || !editable;
    restoreAll.hidden = !editable || discardedList.childElementCount < 2;
    for (const restore of discardedList.querySelectorAll('li > button:first-of-type')) restore.disabled = busy || !editable;
    const eligible = new Set(items.map(item => item.id));
    for (const checkbox of candidateList.querySelectorAll('input[data-candidate]')) {
      checkbox.parentElement.hidden = !eligible.has(checkbox.dataset.candidate);
      checkbox.disabled = busy || !eligible.has(checkbox.dataset.candidate);
      checkbox.checked = eligible.has(checkbox.dataset.candidate) && selectedCandidates.has(checkbox.dataset.candidate);
    }
  }

  function candidateDetails(run, selected, details = element('section')) {
    details.className = 'bi-candidate-details';
    const assignment = selected.domainAssignment;
    const reasonText = element('p', assignmentReason(assignment));
    reasonText.className = 'bi-candidate-domain-reason';
    details.replaceChildren(
      element('p', joinText([message('biBuilder.domain'), assignment ? domainName(assignment) : message('biBuilder.unclassified')])),
      reasonText);
    for (const evidence of assignment?.evidence ?? []) {
      const paragraph = element('p', joinText([evidence.domain, evidence.term, sourceLocation(evidence.locator), evidence.quote]));
      const anchor = Object.values(selected.evidence).find(item => item.locator === evidence.locator);
      if (anchor?.segment !== undefined) {
        const link = button(message('biBuilder.openOriginalParagraph', { segment: anchor.segment + 1 }), undefined,
          event => openCandidateReference(api, openPanel, run, { ...anchor, quote: evidence.quote, start: undefined }, event.currentTarget));
        link.className = 'bi-reference-link';
        paragraph.append(' ', link);
      }
      details.append(paragraph);
    }
    if (['ingested', 'validated'].includes(run.state) && selected.state === 'pass' && !run.scheduled && !run.reviewId) {
      const edit = button(message('biBuilder.changeDomain'), undefined, event => {
        const preview = openPanel('bi-candidate-domain:' + run.id + ':' + selected.id, message('biBuilder.changeDomain'), event.currentTarget);
        const domain = element('select');
        domain.dataset.candidateDomain = '';
        domain.append(...domainOptions(selectedTarget()?.domains));
        domain.value = assignment?.id ?? 'unclassified';
        const reason = element('p', assignmentReason(assignment));
        const status = element('p');
        status.setAttribute('role', 'status');
        const apply = button(message('biBuilder.saveDomain'), undefined, () => perform(async () => {
          if (current?.id !== run.id || preview.signal.aborted) return;
          const updated = await api.call('bi.assigndomain', { id: run.id, candidate: selected.id, domain: domain.value });
          draw(updated, false);
          const revised = updated.candidates.find(item => item.id === selected.id);
          setText(reason, assignmentReason(revised?.domainAssignment));
          if (revised) candidateDetails(updated, revised, details);
          setText(status, message('biBuilder.domainSaved'));
        }, { status }));
        apply.dataset.candidateDomainSave = '';
        const group = element('div');
        group.className = 'bi-settings';
        group.append(element('h3', selected.name), field(message('biBuilder.domain'), domain), reason, apply, status);
        preview.body.replaceChildren(group);
      });
      edit.dataset.candidateDomainEdit = '';
      details.append(edit);
    }
    return details;
  }

  function openCandidate(item, opener, issue, action) {
    const run = current;
    if (!run) return;
    item = scopedCandidates(run).find(candidate => candidate.id === item.id);
    if (!item) return;
    const scope = packDomain;
    const preview = openPanel('bi-candidate-' + run.id + ':' + item.id, item.name || message('biDocument.unnamed'), opener);
    const target = settingsSchema ?? selectedTarget();
    const fields = run.sourceFields?.fields ?? target?.fields ?? [];
    const required = run.sourceFields?.required ?? target?.template?.required ?? fields;
    candidatePanel({ api, panel: preview, run, item, fields, required, domains: target?.domains, draw, openPanel, repairAvailable,
      remove: (run, item, close) => deleteWorking('candidate', [item.id], run.id, close),
      candidateDetails, active: () => !busy && scope === packDomain && current?.id === run.id &&
        scopedCandidates(current).some(candidate => candidate.id === (preview.body.dataset.repairedCandidate ?? item.id)) });
    if (issue && action) preview.body.candidateAction?.(issue, action);
  }

  function drawPanel() {
    const panel = runPanel;
    if (!panel || panel.signal.aborted) return;
    if (!current) {
      panel.body.replaceChildren(element('p', message('biBuilder.noRuns')));
      return;
    }
    const report = validation.cloneNode(true);
    report.removeAttribute('id');
    panel.body.replaceChildren(element('p', feedback.textContent), report);
    if (current.events?.length) {
      const log = element('ol');
      for (const { state, at } of current.events) log.append(element('li', () =>
        `${formatDate(new Date(at))()} · ${resolveText(states[state] ?? state)}`));
      panel.body.append(element('h3', message('jobs.run-history')), log);
    }
    const reasons = new Map();
    for (const item of current.candidates) {
      if (item.state !== 'discarded') continue;
      const reason = latestDiscard(item)?.reason;
      reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
    }
    if (reasons.size) {
      const counts = element('ul', undefined, 'discard-counts');
      for (const reason of [...discardReasons.keys(), undefined]) {
        if (reasons.has(reason)) counts.append(element('li', message('biBuilder.discardReasonCount',
          { reason: discardReasonLabel(reason), count: reasons.get(reason) })));
      }
      panel.body.append(element('h3', message('biBuilder.discardReasons')), counts);
    }
    const inScope = sourceInScope(current);
    const run = current;
    if (inScope && run.source.originalHTML) panel.body.append(button(message('biSource.viewSource'), undefined,
      event => openConversion(run, event.currentTarget)));
    const excerpts = inScope ? run.conversion?.preview ?? [] : [];
    for (const [index, { locator, text, ocr, title, segment }] of excerpts.entries()) {
      const excerpt = element('details');
      excerpt.append(element('summary', title || sourceLocation(locator, { segment: segment ?? index + 1, ocr })), element('p', text));
      panel.body.append(excerpt);
    }
  }

  function benchmarkRows(benchmark) {
    return (benchmark?.results ?? []).map(row => {
      const question = element('details');
      question.append(element('summary', row.question), element('p', row.passed ?
        message('biBuilder.questionPassed') : message('biBuilder.questionFailed')));
      for (const citation of row.citations ?? []) question.append(element('p', joinText([sourceLocation(citation.locator), citation.quote])));
      return question;
    });
  }

  function ratingControls() {
    for (const control of bulkRating) control.disabled = busy;
    saveRatings.disabled = busy || !ratingDraft || ratingDraft.choices.some(choice => !choice);
  }

  function openBenchmarkCard(run, card, citations, opener) {
    const candidate = scopedCandidates(run).find(item => item.id === card.key);
    if (candidate) {
      openCandidate(candidate, opener);
      return;
    }
    const key = JSON.stringify([run.benchmark.id, card.id, citations.map(({ locator, quote }) => [locator, quote])]);
    const tab = openPanel('bi-benchmark-card:' + key, card.title, opener);
    if (tab.body.childElementCount) return;
    for (const citation of citations) {
      const excerpt = element('pre');
      excerpt.className = 'bi-candidate-passage';
      excerpt.tabIndex = 0;
      highlightQuote(excerpt, citation.text ?? citation.quote, citation.quote);
      tab.body.append(element('p', joinText([citation.source, sourceLocation(citation.locator)])), excerpt);
    }
  }

  function drawVerify() {
    if (activeStep !== 3 || activeView !== 'build' || !settings) return;
    const run = current;
    const report = (run?.benchmarkDomain ?? '') === packDomain && run?.benchmarkFresh !== false ? run?.benchmark : undefined;
    const questions = report?.results.length ? report.results : settings.testing.questions;
    const evaluation = report?.results.length ? report.id : undefined;
    if (ratingDraft?.id !== evaluation) {
      ratingDraft = evaluation ? { id: evaluation, choices: run.benchmarkRatings?.choices.slice() ?? questions.map(() => '') } : undefined;
      setText(ratingStatus, '');
    }
    ratingActions.hidden = !ratingDraft;
    ratingControls();
    setText(ratingScore, evaluation && run.benchmarkRatings ? ratingSummary(run.benchmarkRatings) : '');
    const questionKey = JSON.stringify([packDomain, run?.id, questions, evaluation, failedQuestions.checked]);
    if (verifyQuestionKey !== questionKey) {
      verifyQuestionKey = questionKey;
      verifyQuestions.replaceChildren();
      for (const [index, question] of questions.entries()) {
        const outcome = report?.results[index]?.question === question.question ? report.results[index] : undefined;
        if (failedQuestions.checked && outcome?.passed !== false) continue;
        const row = element('li');
        row.dataset.result = outcome ? outcome.passed ? 'passed' : 'failed' : 'pending';
        const state = outcome ? (outcome.passed ? message('biBuilder.questionPassed') : message('biBuilder.questionFailed')) :
          message('biBuilder.questionPending');
        const actual = outcome?.answer ?? (question.check ? message('biBuilder.answer-coverage') :
          outcome?.state === 'verified' ? message('biBuilder.answer-legacy') : benchmarkAnswers[outcome?.state ?? 'pending']);
        row.append(element('h4', message('biBuilder.reviewQuestion', { question: question.question })), element('p', state),
          element('p', message('biBuilder.questionExpected', { value: expectedAnswer(question) })),
          element('p', message('biBuilder.questionActual', { value: actual })));
        const cited = new Map((outcome?.citations ?? []).filter(({ card }) => card).map(({ card }) => [card.id, card]));
        if (outcome) {
          row.append(element('p', outcome.harnessComplete && cited.size ? message('biBuilder.harnessYes') : message('biBuilder.harnessNo')));
          for (const card of cited.values()) {
            const link = button(card.title, undefined, event =>
              openBenchmarkCard(run, card, outcome.citations.filter(citation => citation.card?.id === card.id), event.currentTarget));
            link.className = 'bi-reference-link';
            row.append(link);
          }
          if (ratingDraft) {
            const input = select(undefined, { '': message('biBuilder.chooseRating'), ...ratingLabels });
            input.dataset.rating = String(index);
            input.value = ratingDraft.choices[index];
            input.disabled = busy;
            input.setAttribute('aria-label', resolveText(message('biBuilder.rateQuestion', { question: question.question })));
            input.addEventListener('change', () => {
              ratingDraft.choices[index] = input.value;
              ratingControls();
            });
            row.append(field(message('biBuilder.rating'), input));
          }
        }
        if (settings.testing.questions[index]?.question === question.question) {
          row.append(button(message('biBuilder.editQuestion'), undefined, () => {
            testingSettings.click();
            const lines = questionSet.value.split('\n');
            const start = lines.slice(0, index).reduce((sum, line) => sum + line.length + 1, 0);
            questionSet.focus();
            questionSet.setSelectionRange(start, start + (lines[index]?.length ?? 0));
          }));
        }
        verifyQuestions.append(row);
      }
      if (!verifyQuestions.childElementCount) verifyQuestions.append(element('li', failedQuestions.checked ?
        message('biBuilder.noFailedQuestions') : message('biBuilder.noQuestions')));
    }
    if (busy || multiSource) return;
    const dashboardKey = JSON.stringify([schema.value, packDomain, run?.id, run?.canBenchmark, run?.appliedCandidates, run?.conversion?.revision,
      run?.candidates.map(({ id, state, decisions }) => [id, state, decisions?.length ?? 0]),
      settings.dashboard, settings.analysisLayout, settings.analysisDefinitions]);
    if (verifyDashboardKey === dashboardKey) return;
    cancelVerifyRequest();
    verifyDashboardKey = dashboardKey;
    const read = new AbortController();
    verifyRequest = read;
    dashboardPreview.replaceChildren();
    setText(dashboardStatus, message('biBuilder.working'));
    void api.call('bi.inspect', { schema: schema.value, domain: packDomain || undefined, dashboard: true, preview: true, run: run?.id }, read.signal).then(result => {
      if (signal.aborted || read.signal.aborted) return;
      inspection.drawDashboard(result, dashboardPreview);
      setText(dashboardStatus, result.summary ? '' : message('biBuilder.inspectionEmpty'));
    }).catch(error => {
      if (!signal.aborted && !read.signal.aborted) setText(dashboardStatus, errorText(error));
    }).finally(() => {
      if (verifyRequest === read) verifyRequest = undefined;
    });
  }

  function matchingRuns(includeLegacy = false) {
    const target = selectedTarget();
    if (!target) return [];
    const template = target.vault.startsWith('bi-document-');
    const known = new Set(choices.map(item => item.vault));
    return [...ledger.values()].reverse().filter(item => item.vault === target.vault ||
      (template && item.schema === target.schema && !known.has(item.vault) &&
        (includeLegacy || item.title === title.value.trim())));
  }

  function scopedRuns(includeLegacy = false) {
    return matchingRuns(includeLegacy).filter(item =>
      (!item.sourceRemoved || item.candidates.length || item.reviewId) &&
      (item.repository || sourceInScope(item) || scopedCandidates(item).length));
  }

  function drawHistory() {
    history.replaceChildren(...scopedRuns(true).map(item => {
      const row = element('li');
      row.append(button(sourceName(item), undefined, () => perform(async () => {
        await watch(await api.call('bi.status', { id: item.id }));
      })), ' · ', element('span', historyState(item)));
      return row;
    }));
    if (!history.children.length) history.append(element('li', message('biBuilder.noRuns')));
  }

  // A run that failed with a reason says it, as its file's result does: a file that could not be converted is not
  // 「擷取未完成」, and the name and state stay apart (field test of KB 1.2.17: 「broken.pdf擷取未完成」).
  function historyState(item) {
    if (item.state === 'failed' && item.issue) {
      return message('biBuilder.batchFailed', { reason: biDocumentIssues[item.issue] ?? biDocumentIssues.invalid });
    }
    return states[item.reviewState] || states[item.state];
  }

  function runStage(result) {
    if (result.state === 'failed' || result.state === 'needs-attention') return Math.max(1, stageIds.indexOf(result.stage));
    if (result.repository && result.state === 'validated') return 4;
    return stageFor[result.reviewState || result.state] ?? 0;
  }

  function drawBadges() {
    const state = publication() ? 'published' : reviewProgress?.status || current?.reviewState || current?.state;
    const runIndex = current ? runStage(current) : 0;
    const done = message('biBuilder.stageDone');
    const ready = message('biBuilder.stageReady');
    const waiting = message('biBuilder.stageWaiting');
    const attention = message('biBuilder.stageAttention');
    const local = message('biBuilder.stageLocal');
    const skipped = message('biBuilder.stageSkipped');
    const approval = message('kbSources.stage-approve');
    stageBadges.forEach((badge, index) => {
      let label = waiting;
      if (index === 0) label = selectedWorkspace() || current ? done : ready;
      else if (!current && index === sourceNextStage()) label = ready;
      // A benchmark without questions is skipped, never shown as passed or complete (field report on 1.0.62).
      else if (index === 3 && current?.benchmark?.state === 'skipped' && current.benchmarkFresh !== false) label = skipped;
      else if (reviewId() && index >= 4) {
        // A local edition is in use on this OEP but not published: the Publish step says so instead of 已完成.
        if (state === 'published' && localEdition()) label = index === 4 ? done : local;
        else if (state === 'published') label = done;
        else if (current.staleReviewId || reviewProgress?.staleSource || reviewProgress?.staleBase) label = attention;
        else if (state === 'approved') label = index === 4 ? done : ready;
        else if (index === 4) label = state === 'rejected' ? attention : awaitingApproval() ? approval : ready;
      } else if (index === runIndex) {
        if (working.has(state)) label = message('biBuilder.working');
        else if (state === 'needs-attention' && index === 2 && current.candidates.some(item => item.state === 'pass') &&
            current.candidates.every(item => item.state !== 'needs-attention')) label = ready;
        else if (['failed', 'needs-attention', 'rejected'].includes(state)) label = attention;
        else if (['pending', 'awaiting-review', 'approved'].includes(state) || current?.repository && state === 'validated') label = ready;
        else label = done;
      } else if (current?.repository && (index === 2 || index === 3)) label = skipped;
      else if (index < runIndex) label = done;
      else if ((index === 2 && state === 'converted') || (index === 3 && state === 'ingested') ||
        (index === 4 && state === 'validated')) label = ready;
      const text = resolveText(label);
      if (badge.textContent !== text) setText(badge, label);
      badge.dataset.status = label === done ? 'done' : label === attention ? 'attention' : label === ready || label === approval ? 'ready' : label === local ? 'local' : label === skipped ? 'skipped' : '';
    });
  }

  // The time of the stage that runs or ran last: from the first of its working states to the state that ended it
  // (field test of KB 1.2.17: 擷取入庫 counted from the start of the conversion, 「23 秒」 at its start).
  function stageSpan(run) {
    const events = run?.events ?? [];
    let last = events.length - 1;
    while (last >= 0 && !working.has(events[last].state)) last--;
    if (last < 0) return [Date.parse(events[0]?.at) || startedAt, Date.parse(events.at(-1)?.at)];
    let first = last;
    while (first > 0 && working.has(events[first - 1].state)) first--;
    return [Date.parse(events[first].at), last === events.length - 1 ? Date.now() : Date.parse(events[last + 1].at)];
  }

  function drawElapsed() {
    let [start, end] = stageSpan(current);
    if (!working.has(current?.state) && !current?.events?.length) end = undefined;
    if (automaticSpan && (!automaticSpan.end || automaticSpan.run && automaticSpan.run === current?.id)) {
      [start, end] = [automaticSpan.start, automaticSpan.end ?? Date.now()];
    }
    const text = start && end ? message('biBuilder.elapsed', { seconds: Math.max(0, Math.floor((end - start) / 1000)) }) : '';
    if (elapsed.textContent !== resolveText(text)) setText(elapsed, text);
  }

  async function watch(result, stayInReview = false) {
    clearCreatedNotice();
    // A finished 自動執行's span gives way to the next action's time.
    if (automaticSpan?.end) automaticSpan = undefined;
    startedAt = Date.now();
    progressTimer = setInterval(drawElapsed, 1000);
    try {
      draw(result);
      if (stayInReview) selectStep(4);
      while (working.has(result.state)) {
        await new Promise(resolve => setTimeout(resolve, 400));
        signal.throwIfAborted();
        result = await api.call('bi.status', { id: result.id });
        draw(result, false);
        if (stayInReview && activeStep !== 4) selectStep(4);
      }
      return result;
    } finally { clearInterval(progressTimer); }
  }

  function pickSources(kind, path) {
    return perform(async () => {
      const result = await api.call('bi.picksources', { locale: getLocale(), kind, ...(path !== undefined && { path }) });
      if (result.cancelled) {
        setText(feedback, kind === 'file' ? message('biBuilder.filePickerCancelled') : message('biBuilder.pickerCancelled'));
        return;
      }
      if (file.files.length) {
        file.value = '';
        file.dispatchEvent(new Event('change'));
      }
      url.value = draft.url = '';
      folderPath.value = '';
      picked = result;
      const names = element('small');
      names.dataset.uiContent = '';
      names.textContent = result.names.join(', ') + (result.count > result.names.length ? ', …' : '');
      setText(pickedStatus, kind === 'file' ? message('biBuilder.pickedFiles', { count: result.count }) : message('biBuilder.pickedFolder'));
      pickedStatus.append(' ', names);
      pickedStatus.hidden = false;
      setText(feedback, '');
    }, { pending: path !== undefined ? message('biBuilder.working') :
      kind === 'file' ? message('biBuilder.openingFilePicker') : message('biBuilder.openingPicker') });
  }

  const skipReasons = {
    hidden: message('biBuilder.skip.hidden'), system: message('biBuilder.skip.system'), link: message('biBuilder.skip.link'),
    unreadable: message('biBuilder.skip.unreadable'), depth: message('biBuilder.skip.depth'),
    unsupported: message('biBuilder.skip.unsupported'), 'legacy-format': message('biBuilder.skip.legacy-format'),
    empty: message('biBuilder.skip.empty'), limit: message('biBuilder.skip.limit'),
  };
  function batchItemText(item) {
    if (item.state === 'converted') return message('biBuilder.batchConverted');
    if (item.state === 'skipped') return message('biBuilder.batchSkipped', { reason: item.reason === 'too-large' ?
      message('biBuilder.skip.too-large', { size: item.limitMiB }) : skipReasons[item.reason] ?? skipReasons.unsupported });
    if (item.state === 'failed') return message('biBuilder.batchFailed', { reason: biDocumentIssues[item.reason] ??
      skipReasons[item.reason] ?? biDocumentIssues.invalid });
    return item.state === 'converting' ? message('biBuilder.batchConverting') : message('biBuilder.batchWaiting');
  }

  function drawBatch(status) {
    batchSection.hidden = false;
    const counts = { converted: status.converted, skipped: status.skipped, failed: status.failed };
    const running = status.state === 'listing' || status.state === 'running';
    setText(batchStatus, status.state === 'listing' ? message('biBuilder.batchListing') :
      status.state === 'running' ? message('biBuilder.batchProgress', { done: Math.min(status.total, status.done + 1), total: status.total }) :
        status.state === 'cancelled' ? message('biBuilder.batchCancelled', counts) :
          status.state === 'failed' ? message('biBuilder.batchFailedAll') : message('biBuilder.batchSummary', counts));
    batchCurrent.textContent = running ? status.current ?? '' : '';
    batchProgress.max = Math.max(1, status.total);
    if (status.state === 'listing') batchProgress.removeAttribute('value');
    else batchProgress.value = status.done;
    cancelBatch.hidden = !running;
    // Rows update in place, so every item's outcome stays available throughout the batch.
    const shown = status.items;
    while (batchResults.childElementCount > shown.length) batchResults.lastElementChild.remove();
    shown.forEach((item, index) => {
      let row = batchResults.children[index];
      if (!row) {
        row = element('li');
        const name = element('span');
        name.dataset.uiContent = '';
        row.append(name, ' ', element('span'));
        batchResults.append(row);
      }
      const key = JSON.stringify([item.name, item.state, item.reason]);
      if (row.dataset.batchKey === key) return;
      row.dataset.batchKey = key;
      row.dataset.batchState = item.state;
      row.dataset.batchReason = item.reason ?? '';
      row.dataset.batchRun = item.run ?? '';
      row.firstElementChild.textContent = item.name;
      setText(row.lastElementChild, batchItemText(item));
    });
  }

  function sourceConversionOverride() {
    const choice = overrideForConversion.read();
    return conversionAvailable && (choice.skill || choice.agent) ? choice : undefined;
  }

  async function startBatch(mode) {
    clearCreatedNotice();
    automaticSpan = multiSource && mode === 'automatic' ? { start: Date.now() } : undefined;
    setText(elapsed, '');
    try {
      await runBatch(mode);
    } finally { endAutomaticSpan(); }
  }

  // 自動執行 shows its whole time when it ends, not the last stage's (field test of KB 1.2.17: 「27 秒」 for a run of
  // 51 seconds), on the run it ended on; one that ended without a run shows no time (Gemini review of KB 1.2.19).
  function endAutomaticSpan() {
    if (!automaticSpan || automaticSpan.end) return;
    Object.assign(automaticSpan, { end: Date.now(), run: current?.id });
    drawElapsed();
  }

  async function runBatch(mode) {
    const selection = picked;
    clearPicked();
    selectStep(1);
    const domain = packDomain || undefined;
    let status = await api.call('bi.startbatch', { selection: selection.id, schema: schema.value, allowModel: consent.checked,
      domain, packDomain: domain, choices: sourceConversionOverride(), title: selectedWorkspace() ? undefined : title.value.trim() || undefined });
    activeBatch = status.id;
    try {
      drawBatch(status);
      while (status.state === 'listing' || status.state === 'running') {
        await new Promise(resolve => setTimeout(resolve, 600));
        signal.throwIfAborted();
        status = await api.call('bi.batch', { id: status.id });
        drawBatch(status);
        if (automaticSpan) drawElapsed();
      }
    } finally {
      activeBatch = undefined;
      cancelBatch.hidden = true;
    }
    const { runs } = await api.call('bi.catalog');
    for (const item of [...runs].reverse()) ledger.set(item.id, item);
    sourceRenderKey = undefined;
    if (status.build) draw(await api.call('bi.status', { id: status.build }));
    else drawSources();
    const counts = { converted: status.converted, skipped: status.skipped, failed: status.failed };
    const summary = status.state === 'cancelled' ? message('biBuilder.batchCancelled', counts) :
      status.state === 'failed' ? message('biBuilder.batchFailedAll') : message('biBuilder.batchSummary', counts);
    if (!multiSource || mode !== 'automatic' || status.state === 'cancelled') {
      setText(feedback, summary);
      return;
    }
    // Knowledge-Base: 自動執行 on several files or a folder goes on after conversion with every converted file, through
    // 擷取入庫 and 基準測試 to 送審, and stops at 審核 (owner report on KB 1.2.12: it stopped after 「已轉檔 5 · 略過 0 ·
    // 失敗 2」). The batch converts in step mode, so the page runs the remaining stages as their buttons would.
    // Each failed file is named with the first sentence of its reason (field test of KB 1.2.17).
    const failed = status.items.filter(item => item.state === 'failed').map(item => message('kbSources.auto-failed-reason',
      { name: item.name, reason: () => resolveText(biDocumentIssues[item.reason] ?? skipReasons[item.reason] ?? biDocumentIssues.invalid)
        .split(/(?<=[。.])\s*/u)[0].replace(/[。.]$/u, '') }));
    const names = formatList(failed.slice(0, 5));
    const failedParams = { count: failed.length, names: () => resolveText(names) + (failed.length > 5 ? '…' : '') };
    const failedNote = !failed.length ? '' : failed.length === 1 ? message('kbSources.auto-failed-file', failedParams) :
      message('kbSources.auto-failed-files', failedParams);
    if (!status.total) return setText(feedback, message('kbSources.auto-no-files'));
    if (!status.build || !current || current.id !== status.build) {
      return setText(feedback, joinText([message('kbSources.auto-none-converted', counts), failedNote].filter(Boolean), ' '));
    }
    await finishAutomatic(counts, failedNote);
  }

  // The closing message of 自動執行 (several files, a folder, one file or a URL): the stages after conversion run as
  // their buttons would, then it says whether the cards went to the review, how many were held back and which files failed.
  async function finishAutomatic(counts, failedNote = '') {
    const say = (...parts) => setText(feedback, joinText(parts.filter(Boolean), ' '));
    autoSubmitted = undefined;
    try {
      await continueAutomatic();
    } catch (error) {
      // A stage that fails keeps the failed-files notice next to its reason.
      if (signal.aborted) throw error;
      return say(errorText(error), failedNote);
    }
    if (current?.reviewId) {
      // Cards that need attention were held back from the review: say how many and where to fix them (field
      // test of KB 1.2.17: the overview card 「需處理」 went unmentioned). Only the cards of this scope count.
      const held = scopedCandidates(current).filter(item => item.state === 'needs-attention').length;
      const heldParams = { count: held, stage: steps[2] };
      const heldNote = !held ? '' : held === 1 ? message('kbSources.auto-held-card', heldParams) :
        message('kbSources.auto-held-cards', heldParams);
      say(counts.converted === 1 ? message('kbSources.auto-submitted-one', counts) : message('kbSources.auto-submitted', counts),
        heldNote, failedNote);
      // Once every card is decided, the review progress replaces this message with the next step (核准).
      autoSubmitted = { text: feedback.textContent, notes: [heldNote, failedNote] };
      drawReviewProgress();
      return;
    }
    say(message('kbSources.auto-stopped', { stage: resolveText(steps[runStage(current)]) }), failedNote);
  }

  // The stages after conversion, as 執行擷取, 執行基準測試 and 送審 would run them; each stops where the run needs the person.
  async function continueAutomatic() {
    for (let step = 0; step < 4 && current && !current.reviewId && !signal.aborted; step++) {
      if (current.mode === 'step' && ['converted', 'ingested'].includes(current.state)) await runCheckpoint('bi.resume', false);
      else if (current.state === 'validated') {
        // As 送審 would: re-read the run, since the benchmark settings may have changed while it ran.
        draw(await api.call('bi.status', { id: current.id }));
        if (!canSubmit(current)) break;
        await submitCurrent();
      } else break;
    }
    if (current?.reviewId) selectStep(4);
  }

  async function start(mode) {
    if (picked) return startBatch(mode);
    const selected = file.files[0];
    const link = url.value.trim();
    const domain = packDomain || undefined;
    if (selected && /\.(?:doc|ppt)$/i.test(selected.name)) {
      selectStep(1, true);
      setText(feedback, message('biBuilder.batchSkipped', { reason: skipReasons['legacy-format'] }));
      return;
    }
    if (Boolean(selected) === Boolean(link)) {
      selectStep(1, true);
      setText(feedback, message('biDocument.chooseOne'));
      return;
    }
    selectStep(1);
    setText(feedback, states.converting);
    // Not the previous run's time while this one starts (field test of KB 1.2.17: 「27 秒」 for two seconds).
    // Knowledge-Base: 自動執行 on one file or a URL goes on to 送審 and stops at 審核, as it does for several files
    // (Gemini review of KB 1.2.19: the run stopped at the benchmark).
    const automatic = multiSource && mode === 'automatic';
    automaticSpan = automatic ? { start: Date.now() } : undefined;
    setText(elapsed, '');
    progress.removeAttribute('value');
    try {
      const source = selected ? (await api.source(selected)).id : undefined;
      const params = { schema: schema.value, mode, allowModel: consent.checked,
        domain, packDomain: domain, choices: sourceConversionOverride(),
        title: selectedWorkspace() ? undefined : title.value.trim() || undefined,
        ...(source ? { source } : { url: link }) };
      const result = await watch(await api.call('bi.start', params));
      // A failed conversion keeps its own reason; a run that stopped earlier says where.
      if (automatic && current?.id === result.id && result.state !== 'failed') await finishAutomatic({ converted: 1, skipped: 0, failed: 0 });
    } finally { endAutomaticSpan(); }
  }

  async function perform(action, { status = feedback, pending = message('biBuilder.working'), fallback, announce = true } = {}) {
    if (busy || signal.aborted) return;
    busy = true;
    controls();
    if (announce) setText(status, pending);
    const initial = status.textContent;
    try {
      await action();
      if (announce && !signal.aborted && status.isConnected && status.textContent === initial) setText(status, message('biBuilder.done'));
    } catch (error) {
      if (signal.aborted) return;
      const code = error.detail?.code;
      const issue = code === 'reference-picker-unavailable' ? message('biBuilder.folderPickerError') :
        code === 'plugin-runtime-failed' && fallback ? fallback : errorText(error, fallback);
      setText(status, issue);
    }
    finally {
      busy = false;
      if (!working.has(current?.state) && !progress.hasAttribute('value')) progress.value = 0;
      controls();
      const lost = !document.activeElement || document.activeElement === document.body;
      if (focusAfter && lost && !focusAfter.disabled && focusAfter.isConnected) focusAfter.focus();
      focusAfter = undefined;
      drawVerify();
      if (reviewProgress?.publication && !current?.publication) void refreshReviewedRun();
      if (selectionPending && !signal.aborted) loadSelection();
    }
  }

  await perform(async () => {
    const { choices, runs, aliases, modelNotes, candidateRepair, bundles, convertTemplate } = await api.call('bi.catalog');
    conversionAvailable = bundles;
    converterTemplate.hidden = !convertTemplate;
    repairAvailable = candidateRepair;
    for (const input of [model, testModel]) input.replaceChildren(optionText(message('biBuilder.defaultModel'), ''),
      ...aliases.map(alias => gatewayModelOption(alias, modelNotes)));
    choose(choices);
    const [inboxState] = await Promise.all([api.call('bi.inbox'), loadSettings()]);
    drawInbox(inboxState);
    for (const item of [...runs].reverse()) ledger.set(item.id, item);
    await restoreRun();
    refreshInspection();
  }, { announce: false });
}
