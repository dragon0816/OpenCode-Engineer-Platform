import { errorText } from './api.js';
import { biDocumentIssues } from './bi-documents.js';
import { gatewayModelOption } from './external-helpers.js';
import { bindFilePicker, formatDate, getLocale, joinText, message, optionText, resolveText, setText } from './i18n.js';

// Stage navigation and shared progress adapted from AEP aep_bi/host/bi_page.py at 861d0c0ca0813073f3944d4aff88818980beff2a.
const working = new Set(['converting', 'extracting', 'validating', 'testing']);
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

function element(tag, text, id) {
  const node = document.createElement(tag);
  if (id) node.id = 'bi-builder-' + id;
  if (text !== undefined) setText(node, text);
  return node;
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

export async function openBiBuilder(area, api, signal, openReview, draft, openPanel) {
  const form = element('div', undefined, 'form');
  form.className = 'bi-builder';
  area.replaceChildren(form);
  const stageNav = element('nav');
  stageNav.setAttribute('aria-label', resolveText(message('biBuilder.stages')));
  const pipeline = element('ol', undefined, 'steps');
  stageNav.append(pipeline);
  const stageButtons = steps.map((name, index) => {
    const jump = button(name, 'step-' + stageIds[index], () => selectStep(index, true));
    jump.setAttribute('aria-controls', 'bi-builder-' + stageIds[index] + '-panel');
    const item = element('li');
    item.append(jump);
    pipeline.append(item);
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
  title.addEventListener('input', () => { draft.title = title.value; });
  const file = element('input', undefined, 'file');
  file.type = 'file';
  file.accept = '.pdf,.png,.jpg,.jpeg,.txt,.md,.markdown,.csv,.html,.htm';
  const url = element('input', undefined, 'url');
  url.type = 'url';
  url.maxLength = 2048;
  url.value = draft.url ?? '';
  url.addEventListener('input', () => { draft.url = url.value; });
  file.addEventListener('change', () => {
    if (file.files.length) url.value = draft.url = '';
  });
  url.addEventListener('input', () => {
    if (!url.value || !file.files.length) return;
    file.value = '';
    file.dispatchEvent(new Event('change'));
  });
  const sourceStatus = element('p', undefined, 'source-status');
  sourceStatus.setAttribute('role', 'status');
  const folderLabel = element('span', message('biBuilder.folder'), 'folder-label');
  const folder = button(draft.folder || message('biBuilder.chooseExportFolder'), 'folder', () => perform(async () => {
    if (await pickFolder()) setText(sourceStatus, message('biBuilder.folderSelected'));
  }, { status: sourceStatus, pending: message('biBuilder.openingPicker') }));
  folder.setAttribute('aria-labelledby', `${folderLabel.id} ${folder.id}`);
  folder.setAttribute('aria-haspopup', 'dialog');
  if (draft.folder) folder.title = draft.folder;
  const schema = element('select', undefined, 'schema');
  schema.addEventListener('change', () => {
    draft.schema = schema.value;
    settings = undefined;
    void perform(async () => {
      clearDocumentSource();
      setText(sourceStatus, '');
      await loadSettings();
      await restoreRun();
    });
  });
  const library = element('section', undefined, 'sources-panel');
  const areas = [element('section', undefined, 'convert-panel'), element('section', undefined, 'ingest-panel'),
    element('section', undefined, 'testing-panel')];
  const folderField = element('div', undefined, 'folder-field');
  folderField.append(folderLabel, folder);
  library.append(element('h3', steps[0]), element('p', message('biBuilder.sourceHint')), field(message('biBuilder.title'), title), folderField);
  const consent = element('input', undefined, 'consent');
  consent.type = 'checkbox';
  consent.checked = draft.allowModel === true;
  consent.addEventListener('change', () => { draft.allowModel = consent.checked; });
  const importSchemas = button(message('biDocument.import'), 'schemas', () => perform(async () => {
    const source = draft.folder || await pickFolder(feedback);
    if (!source) return;
    const result = await api.call('bi.schemas', { folder: source });
    choose(result.choices);
    await loadSettings();
    setText(feedback, message('biDocument.imported', { count: result.count }));
  }));
  const importRepository = button(message('biBuilder.repository'), 'repository', () => perform(async () => {
    progress.removeAttribute('value');
    draw(await api.call('bi.repository', { vault: selectedWorkspace(), allowModel: consent.checked }));
  }, { pending: message('biBuilder.buildingRepository'), fallback: message('biBuilder.buildRepositoryError') }));
  const createWorkspace = button(message('biBuilder.createWorkspace'), 'create-workspace', () => perform(async () => {
    if (title.value.trim() && !draft.folder) {
      await createKnowledgeBase(undefined);
      return;
    }
    if (!draft.folder) setText(sourceStatus, message('biBuilder.openingPicker'));
    const source = draft.folder || await pickFolder();
    if (source) await createKnowledgeBase(source);
  }, { status: sourceStatus, fallback: message('biBuilder.createWorkspaceError') }));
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
  const browseWorkspace = button(message('biBuilder.workspaceCards'), 'workspace-cards', event => {
    const panel = openPanel('bi-working-draft', message('biBuilder.workspaceCards'), event.currentTarget);
    const status = element('p');
    status.setAttribute('role', 'status');
    panel.body.replaceChildren(status);
    void perform(async () => drawWorkspace(panel, await api.call('bi.workspace', { vault: selectedWorkspace() })), { status });
  });
  const prepareWorkspace = button(message('biBuilder.prepareWorkspace'), 'prepare-workspace', () => perform(async () => {
    progress.removeAttribute('value');
    const item = await api.call('bi.workspace', { vault: selectedWorkspace() });
    draw(await api.call('bi.prepareworkspace', { vault: item.id, version: item.version }));
  }));
  const clearFolder = button(message('biBuilder.clearFolder'), 'clear-folder', () => {
    draft.folder = '';
    folder.removeAttribute('title');
    setText(folder, message('biBuilder.chooseExportFolder'));
    setText(sourceStatus, message('biBuilder.folderCleared'));
    controls();
  });
  folderField.append(clearFolder);
  const sourceActions = element('div', undefined, 'source-actions');
  sourceActions.className = 'bi-actions';
  sourceActions.append(createWorkspace, importWorkspace);
  library.append(sourceActions, sourceStatus);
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
  const run = button(message('biBuilder.run'), 'run', () => perform(start));
  const submit = button(message('biBuilder.submit'), 'submit', () => perform(async () => {
    draw(await api.call('bi.submit', { id: current.id }));
    const target = selectedTarget();
    if (target?.working && target.vault === current.vault) {
      const workspace = await api.call('bi.workspace', { vault: target.vault });
      target.cardCount = workspace.summary?.cards ?? 0;
    }
  }));
  const review = button(message('biBuilder.openReview'), 'review', event => {
    const opener = event.currentTarget;
    const { id, reviewId } = current;
    return perform(async () => {
      const preview = await openReview(reviewId, opener, signal);
      preview?.signal.addEventListener('abort', () => {
        if (signal.aborted || current?.id !== id) return;
        void perform(async () => draw(await api.call('bi.status', { id })), { announce: false });
      }, { once: true, signal });
    }, { announce: false });
  });
  const nextReview = button(message('biBuilder.nextReview'), 'next-review', () => selectStep(4, true));
  const nextTesting = button(message('biBuilder.nextTesting'), 'next-testing', () => selectStep(3, true));
  const mode = select('mode', { automatic: message('biBuilder.automatic'), step: message('biBuilder.step') });
  mode.value = draft.mode ?? 'automatic';
  mode.addEventListener('change', () => { draft.mode = mode.value; labelRun(); });
  const reader = select('reader', { auto: message('biBuilder.autoReader'), text: message('biBuilder.textReader'),
    html: message('biBuilder.htmlReader'), pdf: message('biBuilder.pdfReader'), image: message('biBuilder.imageReader') });
  const language = select('ocr-language', { auto: message('biOcr.language.auto'), 'en-US': message('biOcr.language.en-US'),
    'zh-Hant-TW': message('biOcr.language.zh-Hant-TW') });
  const ocrMode = select('ocr-mode', { auto: message('biOcr.mode.auto'), local: message('biOcr.mode.local-only'),
    model: message('biOcr.mode.model') });
  const pageReport = element('div', undefined, 'pages');
  const method = select('method', { model: message('biBuilder.modelMethod'), rules: message('biBuilder.rulesMethod') });
  const model = element('select', undefined, 'ingest-model');
  const duplicates = select('duplicates', { hold: message('biBuilder.holdDuplicates'), update: message('biBuilder.updateDuplicates') });
  const minEvidence = integer('min-evidence', 1, 100);
  const fieldRules = element('textarea', undefined, 'field-rules');
  fieldRules.rows = 3;
  fieldRules.maxLength = 12_000;
  const benchmarkName = element('input', undefined, 'benchmark-name');
  benchmarkName.maxLength = 80;
  const savedQuestions = element('select', undefined, 'saved-questions');
  savedQuestions.addEventListener('change', () => {
    if (!savedQuestions.value) return;
    void perform(async () => {
      const { settings, names } = await api.call('bi.questions', { schema: schema.value, name: savedQuestions.value });
      applySettings(settings, 'testing');
      drawQuestionSets(names);
    });
  });
  const questionSet = element('textarea', undefined, 'questions');
  questionSet.rows = 4;
  questionSet.maxLength = 22_000;
  const testModel = element('select', undefined, 'test-model');
  const threshold = integer('threshold', 1, 100);
  const evidenceChecks = check('evidence-checks');
  const inputs = {
    convert: () => ({ reader: reader.value, ocr: { language: language.value, mode: ocrMode.value } }),
    ingest: () => ({ method: method.value, model: model.value, duplicates: duplicates.value, minEvidence: minEvidence.valueAsNumber,
      labels: parseRules(fieldRules.value) }),
    testing: () => ({ name: benchmarkName.value.trim(), model: testModel.value, threshold: threshold.valueAsNumber,
      questions: parseQuestions(questionSet.value), evidenceChecks: evidenceChecks.checked }),
  };
  const save = stage => button(message('biBuilder.saveStage'), 'save-' + stage, () => perform(async () => {
    applySettings(await api.call('bi.configure', { schema: schema.value, stage, value: inputs[stage]() }), stage);
    if (stage === 'testing') drawQuestionSets((await api.call('bi.questions', { schema: schema.value })).names);
    setText(feedback, message('biBuilder.settingsSaved'));
  }));
  const saveConvert = save('convert');
  const saveIngest = save('ingest');
  const saveTesting = save('testing');
  const resume = () => perform(async () => { await watch(await api.call('bi.resume', { id: current.id })); });
  const ingestRun = button(message('biBuilder.runIngest'), 'run-ingest', resume);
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
  inbox.append(element('summary', message('biBuilder.inboxSchedule')), element('p', message('biBuilder.inboxHint')), field(message('biBuilder.inboxTime'), inboxTime),
    field(message('biBuilder.inboxZone'), inboxZone), saveInbox, pauseInbox, inboxStatus);
  const details = button(message('biBuilder.details'), 'details', event => {
    panel = openPanel('bi-build-details', message('biBuilder.details'), event.currentTarget);
    panel.body.classList.add('bi-builder-details');
    drawPanel();
  });
  let panel;
  const consentLabel = element('label');
  consentLabel.append(consent, element('span', message('biDocument.allowModel')));
  sourceActions.before(consentLabel);
  const convertSettings = element('details', undefined, 'convert-settings');
  convertSettings.append(element('summary', message('biBuilder.convertSettings')),
    field(message('biBuilder.reader'), reader), field(message('biOcr.language'), language), field(message('biOcr.mode'), ocrMode),
    element('p', message('biOcr.gateway')), saveConvert);
  const convertActions = element('div');
  convertActions.className = 'bi-actions';
  convertActions.append(run, importRepository, ingestRun);
  areas[0].append(element('h3', steps[1]), element('p', message('biBuilder.convertHint')), field(message('biDocument.file'), file),
    field(message('biDocument.url'), url), field(message('biBuilder.mode'), mode), convertSettings, inbox, pageReport, convertActions);
  bindFilePicker(file);
  const pickerButton = file.nextElementSibling.querySelector('button');
  const ingestSettings = element('details', undefined, 'ingest-settings');
  ingestSettings.append(element('summary', message('biBuilder.ingestSettings')), importSchemas, field(message('biBuilder.method'), method),
    field(message('biBuilder.model'), model), field(message('biBuilder.fieldRules'), fieldRules), field(message('biBuilder.duplicates'), duplicates), field(message('biBuilder.minEvidence'), minEvidence),
    element('p', message('biDocument.gateway')), saveIngest);
  const ingestActions = element('div');
  ingestActions.className = 'bi-actions';
  ingestActions.append(browseWorkspace, testingRun, nextTesting);
  areas[1].append(element('h3', steps[2]), element('p', message('biBuilder.ingestHint')), ingestSettings, ingestActions);
  const testingSettings = element('details', undefined, 'testing-settings');
  testingSettings.append(element('summary', message('biBuilder.testingSettings')), field(message('biBuilder.savedQuestions'), savedQuestions),
    field(message('biBuilder.questionSet'), benchmarkName), field(message('biBuilder.questions'), questionSet),
    field(message('biBuilder.model'), testModel), field(message('biBuilder.threshold'), threshold), field(message('biBuilder.evidenceChecks'), evidenceChecks),
    saveTesting);
  const testingActions = element('div');
  testingActions.className = 'bi-actions';
  testingActions.append(prepareWorkspace, nextReview);
  areas[2].append(element('h3', steps[3]), element('p', message('biBuilder.testingHint')), testingSettings, testingActions);
  const reviewArea = element('section', undefined, 'review-panel');
  const reviewActions = element('div');
  reviewActions.className = 'bi-actions';
  reviewActions.append(submit, review);
  reviewArea.append(element('h3', steps[4]), element('p', message('biBuilder.reviewHint')), reviewActions);
  const publishArea = element('section', undefined, 'publish-panel');
  const publishActions = element('div');
  publishActions.className = 'bi-actions';
  publishArea.append(element('h3', steps[5]), element('p', message('biBuilder.publishHint')), produced, publishActions);
  const panels = [library, ...areas, reviewArea, publishArea];
  panels.forEach((section, index) => {
    const heading = section.firstElementChild;
    heading.id = 'bi-builder-heading-' + stageIds[index];
    heading.tabIndex = -1;
    section.setAttribute('aria-labelledby', heading.id);
  });
  const report = element('div');
  report.className = 'bi-stage-report';
  report.append(validation, details);
  const retryStage = button(message('biBuilder.retry'), 'retry-stage', () => selectStep(1, true));
  report.append(retryStage);
  for (const action of [createWorkspace, run, ingestRun, testingRun, nextReview, submit, review]) action.classList.add('bi-primary');
  const statusRow = element('div');
  statusRow.className = 'bi-progress';
  statusRow.append(progressTitle, progress, feedback, elapsed);
  const commandBar = element('div');
  commandBar.className = 'bi-command-bar';
  commandBar.append(field(message('biBuilder.knowledgeBase'), schema), stageNav, statusRow);
  const historySection = element('details', undefined, 'history-section');
  historySection.className = 'bi-history';
  historySection.append(element('summary', message('biBuilder.history')), history);
  form.append(commandBar, ...panels, historySection);

  let current;
  let busy = false;
  let activeStep = 0;
  let settings;
  let choices = [];
  let inboxSchedule;
  let startedAt;
  let progressTimer;
  const ledger = new Map();
  selectStep(0);
  signal.addEventListener('abort', () => clearInterval(progressTimer), { once: true });

  function selectedTarget() { return choices.find(item => item.id === schema.value); }
  function selectedWorkspace() { return selectedTarget()?.working ? selectedTarget().vault : undefined; }

  function sourceNextStage() { return selectedTarget()?.cardCount ? 2 : 1; }

  function selectStep(index, focus = false) {
    const previous = panels[activeStep];
    const moveFocus = focus || (index !== activeStep && previous.contains(document.activeElement));
    activeStep = index;
    panels.forEach((section, i) => {
      section.hidden = i !== index;
      if (i === index) stageButtons[i].setAttribute('aria-current', 'step');
      else stageButtons[i].removeAttribute('aria-current');
    });
    const actions = [undefined, convertActions, ingestActions, testingActions, reviewActions, publishActions][index];
    if (actions) actions.before(report);
    else library.append(report);
    (index === 5 ? publishActions : reviewActions).append(review);
    updateReportVisibility();
    controls();
    if (moveFocus) panels[index].firstElementChild.focus();
  }

  function updateReportVisibility() {
    const needsRetry = current?.state === 'failed' || current?.state === 'needs-attention';
    report.hidden = !current || activeStep === 0 || activeStep === 5 ||
      (activeStep === 1 && !current.conversion && !current.repository && !needsRetry) ||
      (activeStep === 2 && !current.candidates.length && !current.repository && !needsRetry);
    retryStage.hidden = !needsRetry || ![2, 3].includes(activeStep);
    report.dataset.stage = stageIds[activeStep];
  }

  async function pickFolder(status = sourceStatus) {
    const { folder: path } = await api.call('bi.pick', { locale: getLocale() });
    if (path) {
      draft.folder = folder.title = path;
      setText(folder, path);
    } else setText(status, message('biBuilder.pickerCancelled'));
    return path;
  }

  function drawInbox(value) {
    inboxSchedule = value;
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

  async function createKnowledgeBase(source) {
    setText(sourceStatus, message('biBuilder.creatingWorkspace'));
    const { workspace, choices } = await api.call('bi.create', { folder: source, title: title.value.trim() || undefined,
      schema: schema.value, allowModel: consent.checked });
    await selectWorkspace(workspace, choices);
    setText(sourceStatus, message('biBuilder.workspaceCreated', { title: workspace.title }));
  }

  async function selectWorkspace(workspace, choices) {
    choose(choices);
    schema.value = draft.schema = workspace.choice;
    title.value = draft.title = '';
    clearDocumentSource();
    await loadSettings();
    resetRun();
    selectStep(0);
  }

  function clearDocumentSource() {
    url.value = draft.url = '';
    file.value = '';
    file.dispatchEvent(new Event('change'));
  }

  function resetRun() {
    current = undefined;
    progress.value = 0;
    validation.replaceChildren();
    pageReport.replaceChildren();
    setText(produced, '');
    const target = selectedTarget();
    setText(feedback, target?.cardCount ? message('biBuilder.readyIngest') :
      target?.working ? message('biBuilder.readyConvert') : message('biBuilder.ready'));
    setText(elapsed, '');
    updateReportVisibility();
    drawHistory();
    drawBadges();
    labelRun();
  }

  async function restoreRun() {
    resetRun();
    const target = selectedTarget();
    if (target?.working) {
      const workspace = await api.call('bi.workspace', { vault: target.vault });
      consent.checked = workspace.allowModel;
    } else consent.checked = draft.allowModel === true;
    const latest = matchingRuns()[0];
    if (latest) await watch(await api.call('bi.status', { id: latest.id }));
    else selectStep(0);
  }

  async function drawWorkspace(panel, workspace) {
    if (panel.signal.aborted || signal.aborted) return;
    const body = panel.body;
    body.classList.add('bi-builder-details');
    const status = element('p');
    status.setAttribute('role', 'status');
    body.replaceChildren(element('h3', workspace.title), status);
    if (!workspace.cards.length) body.append(element('p', message('biBuilder.emptyWorkspace')));
    if (workspace.conflicts) body.append(element('p', message('biBuilder.workspaceConflicts', { count: workspace.conflicts })));
    const load = async (offset, card) => drawWorkspace(panel, await api.call('bi.workspace', { vault: workspace.id, offset, card }));
    if (workspace.offset > 0) body.append(button(message('biBuilder.previousCards'), undefined, () => perform(() => load(workspace.offset - 100), { status })));
    if (workspace.offset + workspace.cards.length < workspace.summary?.cards) {
      body.append(button(message('biBuilder.nextCards'), undefined, () => perform(() => load(workspace.offset + 100), { status })));
    }
    const cards = element('select', undefined, 'workspace-card');
    cards.append(optionText(message('biBuilder.chooseCard'), ''), ...workspace.cards.map(card => optionText(card.title + ' · ' + card.type, card.id)));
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

  const parseRules = value => Object.fromEntries(pairs(value));
  const parseQuestions = value => pairs(value).map(([question, answer]) => ({ question, expect: answer === '-' ? null : answer }));

  function applySettings(value, stage) {
    settings = value;
    if (!stage || stage === 'convert') {
      reader.value = value.convert.reader;
      language.value = value.convert.ocr.language;
      ocrMode.value = value.convert.ocr.mode;
    }
    if (!stage || stage === 'ingest') {
      method.value = value.ingest.method;
      model.value = value.ingest.model;
      duplicates.value = value.ingest.duplicates;
      minEvidence.value = value.ingest.minEvidence;
      fieldRules.value = Object.entries(value.ingest.labels).map(([key, label]) => key + ' = ' + label).join('\n');
    }
    if (!stage || stage === 'testing') {
      benchmarkName.value = value.testing.name;
      testModel.value = value.testing.model;
      threshold.value = value.testing.threshold;
      questionSet.value = value.testing.questions.map(({ question, expect }) => question + ' = ' + (expect ?? '-')).join('\n');
      evidenceChecks.checked = value.testing.evidenceChecks;
    }
  }

  function drawQuestionSets(names) {
    savedQuestions.replaceChildren(optionText(message('biBuilder.chooseQuestions'), ''), ...names.map(name => optionText(name, name)));
    savedQuestions.value = names.includes(settings.testing.name) ? settings.testing.name : '';
  }

  async function loadSettings() {
    const target = schema.value;
    const { settings, names } = await api.call('bi.questions', { schema: target });
    if (!signal.aborted && schema.value === target) {
      applySettings(settings);
      drawQuestionSets(names);
      controls();
    }
  }
  function choose(items) {
    choices = items;
    const previous = schema.value || draft.schema;
    schema.replaceChildren(...items.map(item => optionText(item.builtin && !item.vault.startsWith('bi-build-') ?
      message('biDocument.builtin') : item.title, item.id)));
    if (items.some(({ id }) => id === previous)) schema.value = previous;
  }

  function controls() {
    for (const input of form.querySelectorAll('input, select, textarea')) input.disabled = busy;
    for (const action of [folder, pickerButton, importSchemas, importRepository, ingestRun, testingRun]) action.disabled = busy;
    for (const save of [saveConvert, saveIngest, saveTesting, run]) save.disabled = busy || !schema.value || !settings;
    for (const action of [createWorkspace, importWorkspace, browseWorkspace, prepareWorkspace]) action.disabled = busy || !schema.value || !settings;
    clearFolder.disabled = busy;
    clearFolder.hidden = !draft.folder;
    importRepository.hidden = !selectedTarget()?.hasExport;
    ingestRun.hidden = current?.state !== 'converted';
    importRepository.classList.toggle('bi-primary', !current && !importRepository.hidden);
    run.classList.toggle('bi-primary', ingestRun.hidden && (importRepository.hidden || Boolean(current)));
    browseWorkspace.hidden = prepareWorkspace.hidden = !selectedTarget()?.cardCount;
    nextTesting.disabled = nextReview.disabled = retryStage.disabled = busy;
    nextTesting.hidden = !selectedTarget()?.cardCount || current?.state === 'ingested';
    nextReview.hidden = current?.state !== 'validated' || Boolean(current?.reviewId) || current?.scheduled;
    saveInbox.disabled = busy || !selectedTarget() || selectedTarget().vault.startsWith('bi-document-');
    pauseInbox.disabled = busy;
    pauseInbox.hidden = !inboxSchedule;
    testingRun.hidden = current?.state !== 'ingested';
    details.disabled = !current;
    submit.disabled = busy;
    submit.hidden = current?.state !== 'validated' || current?.scheduled;
    review.hidden = !current?.reviewId || (activeStep === 5 && current.reviewState !== 'approved' && current.reviewState !== 'published');
    review.disabled = busy;
  }

  function labelRun() {
    const startLabel = mode.value === 'step' ? message('biBuilder.runConvert') : message('biBuilder.run');
    setText(run, current?.state === 'failed' || current?.state === 'needs-attention' ? message('biBuilder.retry') : startLabel);
  }

  function draw(result, follow = true) {
    const previous = current;
    current = result;
    ledger.set(result.id, result);
    const state = result.reviewState || result.state;
    if (follow || previous?.id !== result.id || (previous.reviewState || previous.state) !== state) selectStep(runStage(result));
    if (result.state === 'extracting' && result.totalChunks > 0) {
      progress.value = 100 * result.completedChunks / result.totalChunks;
    } else if (working.has(result.state)) progress.removeAttribute('value');
    else progress.value = ['failed', 'needs-attention', 'rejected'].includes(state) ? 0 : 100;
    drawBadges();
    labelRun();
    const detail = result.repository && state === 'validated' ? message('biBuilder.validatedRepository') :
      result.issue ? joinText([biDocumentIssues[result.issue], message('biBuilder.retryHint')]) : result.state === 'extracting' ?
      message('biDocument.progress', { completed: result.completedChunks, total: result.totalChunks }) :
      states[state] || states[result.state];
    if (feedback.textContent !== resolveText(detail)) setText(feedback, detail);
    pageReport.replaceChildren();
    if (result.pages?.length) {
      const list = element('ul');
      for (const page of result.pages) list.append(element('li', joinText([
        message('biOcr.page', { page: page.locator.split(':')[1], status: pageStates[page.status] }),
        page.ocr?.engine, pageWarnings[page.warning],
      ])));
      pageReport.append(element('strong', result.source.title || result.source.ref), list);
    }
    validation.replaceChildren();
    if (result.repository) {
      const { digestVerified, sizeVerified, ...details } = result.repository;
      validation.append(element('p', message('biBuilder.repositoryReport', details)),
        element('p', digestVerified && sizeVerified ? message('biBuilder.repositoryVerified') : message('biBuilder.repositoryPartial')));
    }
    if (result.conversion) {
      const converted = element('p', message('biBuilder.convertedSegments', { count: result.conversion.segments }));
      converted.dataset.finding = 'conversion';
      validation.append(converted);
    }
    if (result.candidates.length) {
      const accepted = result.candidates.filter(candidate => candidate.state !== 'needs-attention').length;
      const counts = element('p', message('biBuilder.validation', { accepted, held: result.candidates.length - accepted }));
      counts.dataset.finding = 'candidates';
      const candidates = element('ul');
      for (const candidate of result.candidates) {
        const row = element('li');
        row.append(element('strong', candidate.name || message('biDocument.unnamed')));
        const findings = element('ul');
        for (const issue of candidate.issues) {
          const finding = element('li');
          if (issue.field) finding.append(element('strong', issue.field + ' '));
          finding.append(element('span', biDocumentIssues[issue.code]));
          findings.append(finding);
        }
        for (const evidence of Object.values(candidate.evidence)) {
          findings.append(element('li', joinText([evidence.locator,
            evidence.ocr && message('biOcr.evidence', { engine: evidence.ocr.engine }), evidence.quote])));
        }
        row.append(findings);
        candidates.append(row);
      }
      candidates.dataset.finding = 'candidates';
      validation.append(counts, candidates);
    }
    if (result.benchmark) {
      const benchmark = element('p', benchmarkLabels[result.benchmark.state](result.benchmark));
      benchmark.dataset.finding = 'benchmark';
      validation.append(benchmark);
    }
    setText(produced, result.summary ? message('biBuilder.summary', { title: result.title, revision: result.publication, ...result.summary }) : '');
    updateReportVisibility();
    drawElapsed();
    drawHistory();
    drawPanel();
    controls();
  }

  function drawPanel() {
    if (!panel || panel.signal.aborted || !current) return;
    const report = validation.cloneNode(true);
    report.removeAttribute('id');
    panel.body.replaceChildren(element('p', feedback.textContent), report);
    if (current.events?.length) {
      const log = element('ol');
      for (const { state, at } of current.events) log.append(element('li', () =>
        `${formatDate(new Date(at))()} · ${resolveText(states[state] ?? state)}`));
      panel.body.append(element('h3', message('jobs.run-history')), log);
    }
    for (const { locator, text, ocr } of current.conversion?.preview ?? []) {
      const excerpt = element('details');
      excerpt.append(element('summary', joinText([locator, ocr && message('biOcr.evidence', { engine: ocr.engine })])), element('p', text));
      panel.body.append(excerpt);
    }
    for (const row of current.benchmark?.results ?? []) {
      const question = element('details');
      question.append(element('summary', row.question), element('p', row.passed ?
        message('biBuilder.questionPassed') : message('biBuilder.questionFailed')));
      for (const citation of row.citations ?? []) question.append(element('p', citation.locator + ' · ' + citation.quote));
      panel.body.append(question);
    }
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

  function drawHistory() {
    history.replaceChildren(...matchingRuns(true).map(item => {
      const row = element('li');
      row.append(button(item.source.title || item.source.ref, undefined, () => perform(async () => {
        await watch(await api.call('bi.status', { id: item.id }));
      })), element('span', states[item.reviewState] || states[item.state]));
      return row;
    }));
    if (!history.children.length) history.append(element('li', message('biBuilder.noRuns')));
  }

  function runStage(result) {
    if (result.state === 'failed' || result.state === 'needs-attention') return Math.max(1, stageIds.indexOf(result.stage));
    if (result.repository && result.state === 'validated') return 4;
    return stageFor[result.reviewState || result.state] ?? 0;
  }

  function drawBadges() {
    const state = current?.reviewState || current?.state;
    const runIndex = current ? runStage(current) : 0;
    const done = message('biBuilder.stageDone');
    const ready = message('biBuilder.stageReady');
    const waiting = message('biBuilder.stageWaiting');
    const attention = message('biBuilder.stageAttention');
    stageBadges.forEach((badge, index) => {
      let label = waiting;
      if (index === 0) label = selectedWorkspace() || current ? done : ready;
      else if (!current && index === sourceNextStage()) label = ready;
      else if (index === runIndex) {
        if (working.has(state)) label = message('biBuilder.working');
        else if (['failed', 'needs-attention', 'rejected'].includes(state)) label = attention;
        else if (['pending', 'awaiting-review', 'approved'].includes(state) || current?.repository && state === 'validated') label = ready;
        else label = done;
      } else if (current?.repository && index === 2 && selectedTarget()?.hasExport) label = message('biBuilder.stageSkipped');
      else if (current?.repository && index === 3) label = message('biBuilder.stageSkipped');
      else if (index < runIndex) label = done;
      else if ((index === 2 && state === 'converted') || (index === 3 && state === 'ingested') ||
        (index === 4 && state === 'validated')) label = ready;
      const text = resolveText(label);
      if (badge.textContent !== text) setText(badge, label);
      badge.dataset.status = label === done ? 'done' : label === attention ? 'attention' : label === ready ? 'ready' : '';
    });
  }

  function drawElapsed() {
    const start = Date.parse(current?.events?.[0]?.at) || startedAt;
    const end = working.has(current?.state) ? Date.now() : Date.parse(current?.events?.at(-1)?.at);
    const text = start && end ? message('biBuilder.elapsed', { seconds: Math.max(0, Math.floor((end - start) / 1000)) }) : '';
    if (elapsed.textContent !== resolveText(text)) setText(elapsed, text);
  }

  async function watch(result) {
    startedAt = Date.now();
    progressTimer = setInterval(drawElapsed, 1000);
    try {
      draw(result);
      while (working.has(result.state)) {
        await new Promise(resolve => setTimeout(resolve, 400));
        signal.throwIfAborted();
        result = await api.call('bi.status', { id: result.id });
        draw(result, false);
      }
    } finally { clearInterval(progressTimer); }
  }

  async function start() {
    const selected = file.files[0];
    const link = url.value.trim();
    if (Boolean(selected) === Boolean(link)) {
      setText(feedback, message('biDocument.chooseOne'));
      return;
    }
    selectStep(1);
    setText(feedback, states.converting);
    progress.removeAttribute('value');
    const source = selected ? (await api.source(selected)).id : undefined;
    const params = { schema: schema.value, mode: mode.value, allowModel: consent.checked,
      title: selectedWorkspace() ? undefined : title.value.trim() || undefined,
      ...(source ? { source } : { url: link }) };
    await watch(await api.call('bi.start', params));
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
    }
  }

  await perform(async () => {
    const { choices, runs, aliases, modelNotes } = await api.call('bi.catalog');
    for (const input of [model, testModel]) input.replaceChildren(optionText(message('biBuilder.defaultModel'), ''),
      ...aliases.map(alias => gatewayModelOption(alias, modelNotes)));
    choose(choices);
    const [inboxState] = await Promise.all([api.call('bi.inbox'), loadSettings()]);
    drawInbox(inboxState);
    for (const item of [...runs].reverse()) ledger.set(item.id, item);
    await restoreRun();
  }, { announce: false });
}
