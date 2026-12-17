import { appendMarkdown } from './markdown.js';
import { formatDate, formatNumber, getLocale, initializeLocale, joinText, LocalizedError, message, optionText, resolveText, setAttribute, setLocale, setText, t, textNode } from './i18n.js';
import { connect, errorText, rememberWorkbenchPreference, workbenchPreference, projectLabel, request, RequestError, serverText, uploadAttachment } from './api.js';
import { bindVoice } from './voice.js';
import { bindNotes, messageActions, saveAnnotation, syncMessageActions } from './message-operations.js';
import { atTranscriptEnd, bindTranscriptNavigation } from './transcript-navigation.js';
import { bindCommands } from './commands.js';
import { bindKnowledge } from './knowledge.js';
import { bindMcpSettings } from './mcp-settings.js';
import { bindHostGrants } from './host-grants.js';
import { bindJobs, loadJobSummary } from './jobs.js';
import { scheduleHistory } from './scheduled-tasks.js';
import { agentAvatar, agentIntroduction, agentName, bindAgents, codingChangeWorkflow } from './agents.js';
import { refreshAssistantsNotes } from './bi-publication.js';
import { bindProjectDialog } from './project-dialog.js';
import { bindTabs } from './tabs.js';
import { openProjectExplorer } from './project-explorer.js';
import { bindProjectPanel, renderProjectGitChanges } from './project-panel.js';
import { renderProjectDiff } from './project-diff.js';
import { bindChannels, channelName } from './channels.js';
import { bindDelegationResults } from './delegations.js';
import { bindRunningBar } from './running-bar.js';
import { bindPlugins } from './plugins.js';
import { bindAgentPlugins } from './agent-plugins.js';
import { bindConnectors } from './connectors.js';
import { attentionTarget, bindAttention } from './attention.js';
import { bindProductDocs } from './product-docs.js';
import { bindDoctor } from './doctor.js';
import { bindIssueReport } from './issue-report.js';
import { bindChatProposals } from './chat-proposals.js';
import { bindSecretEntry } from './secret-entry.js';
import { bindLlmGateway } from './llm-gateway.js';
import { bindGatewayDetect, bindGatewaySetup, bindGatewaySettings, bindGatewaySearch, bindBrowserSearch, bindWebLookupAudit, confirmGatewayApply,
  checkSavedGateway, reloadAfterRestart, searchFallbackText, searchIssueText } from './gateway-setup.js';
import { bindExternalSettings, classificationControl, externalModelBlock, gatewayModelOption } from './external-helpers.js';
import { pastedLocalPaths } from './local-paths.js';
import { bindReaderLinks, htmlFile, renderHTML, standaloneHTML } from './document-preview.js';
import { officeFile, renderOffice } from './office-preview.js';
import { showBrowserHandoff } from './browser-handoff.js';
import { bindBuilderReview } from './builder-review.js';
import { bindBuildCards } from './build-plan.js';
import { bindChatWorkflows } from './chat-workflow.js';
import { ownToolKey, plainToolName, workflowToolName } from './tool-names.js';
import { bindProjectTerminal, projectWriterStatus, stopProjectWriter, stopWriterLabel } from './project-terminal.js';
import { bindComposerSplitter } from './composer-splitter.js';
import { bindCommandBlocks } from './command-block.js';
import { renderCodeCard } from './code-card.js';
import { externalTurns, fromExternalContent } from './external-turns.js';
import { mediaItem, mediaKind, mediaStrip } from './chat-media.js';
import { enteredMarker, routedEntry, steerFollowUp, steerFollowUpLabel, visibleRouted, waitingRouted } from './routed-messages.js';
import { submitWithResend } from './turn-submit.js';
import { bindModelPicker, effortLabel } from './model-picker.js';

document.getElementById('capability-mcp-panel').append(document.getElementById('capability-mcp-content').content);
document.getElementById('settings-mcp').append(document.getElementById('mcp-knowledge-group'));
initializeLocale();

const find = (id) => document.getElementById(id);
const model = find('model');
const sessions = find('sessions');
let projects = [];
let project = 'default';
let projectBusy = false;
let assistantEntries = [];
let externalModels = [];
let gatewayUnavailable = false;
let newSessionSelection;
let newSessionModelFallback;
let newSessionModelUpdating = false;
let attachmentPolicy;
const sessionScopes = new Map();
const sessionsPath = (agentId, workspaceId) => `/api/agents/${agentId}/workspaces/${workspaceId}/sessions`;
const sessionPath = (id) => {
  const scope = sessionScopes.get(id);
  return `${sessionsPath(scope.agentId, scope.workspaceId)}/${id}`;
};
const sessionAgent = (id) => assistantEntries.find(({ id: agentId }) => agentId === sessionScopes.get(id)?.agentId);
const mainAssistant = () => assistantEntries.find(({ id }) => id === 'main');
const composerAssistant = () => current ? sessionAgent(current.id) : mainAssistant();
const composerModelUpdating = () => Boolean(current ? current.aliasUpdating : newSessionModelUpdating);
const readyHelper = () => externalModels.find(({ available }) => available);
function composerSelection() {
  const session = current && knownSessions.get(current.id);
  const assistant = composerAssistant();
  const source = assistant?.modelSource ?? 'gateway';
  const explicit = session?.modelSelection ?? (!current ? newSessionSelection : undefined);
  if (explicit) return explicit;
  if (source !== 'gateway') return assistant?.helperModel ?? { provider: source, model: null };
  return { provider: source, model: session?.alias ?? assistant?.defaultModel ?? modelSettings?.defaultAlias ?? null };
}
const pick = find('pick');
const composerAgentSettings = find('composer-agent-settings');
const attachMenu = find('attach-menu');
const fileInput = find('file-input');
const chatView = find('chat-view');
const prompt = find('prompt');
const projectTerminal = bindProjectTerminal(prompt, text => {
  if (!current || prompt.disabled) return false;
  const addition = (prompt.value && !prompt.value.endsWith('\n') ? '\n' : '') + text;
  if (prompt.value.length + addition.length > prompt.maxLength) {
    setText(find('terminal-status'), message('terminal.selection-too-long'));
    return false;
  }
  prompt.setRangeText(addition, prompt.value.length, prompt.value.length, 'end');
  prompt.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
});
const send = find('send');
// While a turn runs, a new message is routed: merged into the running work or started in a new conversation.
const sendWhileRunning = find('send-while-running');
// 自動判斷 (default), 插入目前工作, 排在後面 or 另開對話 for the next message sent while the turn runs.
const sendMode = find('send-mode');
const runningHint = find('composer-running-hint');
const pendingMessages = find('pending-messages');
const pendingList = find('pending-message-list');
const cancelTurn = find('cancel-turn');
const stop = find('stop');
const messages = find('messages');
const commandBlocks = bindCommandBlocks(messages);
// One line above the composer while this conversation still has work running (owner request 2026-12-11).
// A refused cancel stays on screen: the refresh that follows Stop would otherwise clear it (as for a refused delete).
const runningBar = bindRunningBar({ bar: find('running-bar'), messages, stopTurn, showError, refresh,
  showStopError: (context, error) => { if (current === context) { context.requestError = true; showError(error); } } });
const progress = find('progress');
const progressWriter = find('progress-writer');
const activityList = find('activity');
const sessionTitle = find('session-title');
const projectFilesToggle = find('toggle-project-files');
const attachmentList = find('attachments');
const attachmentChips = find('composer-attachment-chips');
let attachmentChipKey;
const artifactList = find('artifacts');
const uploadStatus = find('upload-status');
const attachPastedPaths = find('attach-pasted-paths');
const connection = find('connection');
const notice = find('error');
const statuses = {
  accepted: message('chat.accepted-and-queued'), running: message('chat.assistant-is-working'), awaiting_permission: message('chat.checking-tool-permissions'),
  background: message('chat.creating-and-verifying-the-workbook'), indeterminate: message('chat.checking-the-outcome'), failed: message('chat.this-turn-could-not-finish'), verified: message('chat.completed'), cancelled: message('chat.this-turn-was-stopped'),
};
const eventLabels = {
  working: message('chat.started-processing'), responding: message('chat.model-started-replying'), 'tool-started': message('chat.preparing-to-use-a-tool'), 'tool-running': message('chat.tool-running'),
  'tool-completed': message('chat.tool-completed'), 'tool-failed': message('chat.tool-could-not-finish'), recovering: message('chat.model-is-retrying'),
  permission: message('chat.checking-tool-permissions'), finished: message('chat.processing-completed'), failed: message('chat.processing-failed'), interrupted: message('chat.processing-stopped'),
};
const activeStates = new Set(['accepted', 'running', 'awaiting_permission', 'background', 'indeterminate']);
const imageExtensions = new Map([
  ['image/png', 'png'], ['image/jpeg', 'jpg'], ['image/gif', 'gif'], ['image/webp', 'webp'],
]);
const knownSessions = new Map();
const selections = new Map();
const draftUploads = new Map();
const submitted = new Map();
const drafts = new Map();
const replies = new Map();
const replyChip = find('reply-chip');
function renderReply() {
  const reply = replies.get(current?.id);
  replyChip.hidden = !reply;
  setText(find('reply-chip-text'), reply ? message('chat.reply-text', { text: reply.text.slice(0, 120) }) : '');
}
find('clear-reply').addEventListener('click', () => {
  replies.delete(current?.id);
  renderReply();
  prompt.focus();
});
const renderNotes = bindNotes(find('notes-filter'), find('session-notes'), find('export-notes'), (id) => {
  const message = messages.querySelector('[data-id="' + CSS.escape(id) + '"]');
  if (!message) return;
  if (panelNarrow.matches) closePanel(false);
  message.focus();
  message.scrollIntoView({ block: 'center' });
}, async (context, id) => {
  await saveAnnotation(context, id, 'note', null);
  if (current === context) updateNotes(context, id);
}, find('notes-status'));

function updateNotes(context, messageID) {
  if (messageID) {
    const actions = messages.querySelector(`[data-id="${CSS.escape(messageID)}"] .message-actions`);
    if (actions) syncMessageActions(actions, context.state.annotations.find((entry) => entry.messageID === messageID));
  }
  renderNotes(context, sessionAgent(context.id)?.state === 'archived');
}
let current;
// A conversation that is being created or opened (see arriveIn). The composer already belongs to it.
let arriving;
let uploadBusy = false;
let sending = false;
let stopped = false;
let knowledge;
let attention;
const voice = bindVoice(find('enable-microphone'), find('microphone'), find('microphone-settings-status'), prompt, () => current, showError);

function showError(error) {
  setText(notice, error ? errorText(error) : '');
  notice.hidden = !error;
  delete notice.dataset.tone;
  notice.setAttribute('role', 'alert');
}

// A calm status in the same place as errors, in the warning style: OEP is waiting, nothing went wrong.
function showStatus(text) {
  setText(notice, text);
  notice.hidden = false;
  notice.dataset.tone = 'warning';
  notice.setAttribute('role', 'status');
}

// A turn the owner stopped, or one that failed, keeps the builder drafts it wrote. The owner continues them with one
// click; the message names each draft ID so the assistant revises it instead of starting over.
const continueBar = find('turn-continue');
function showContinue(latest) {
  const drafts = latest?.state === 'cancelled' || latest?.state === 'failed' ? latest.partialBuilds ?? [] : [];
  continueBar.hidden = !drafts.length;
  if (!drafts.length) return;
  setText(continueBar.querySelector('p'), message('chat.continue-build-notice', { names: drafts.map(({ name }) => name).join(', ') }));
  continueBar.dataset.drafts = drafts.map(({ name, build }) => `${name} (build ${build})`).join(', ');
}

// A turn OEP is still checking (indeterminate) can be stopped like a running one: Stop is always a way out.
function runningID(context) {
  const latest = context?.state?.runs.at(-1);
  return context?.pendingID ?? (activeStates.has(latest?.state) ? latest.id : undefined);
}

function setControls() {
  const assistant = composerAssistant();
  syncProjectControls(assistant);
  const source = composerSelection().provider;
  const unavailableExternal = source !== 'gateway' && !externalModels.some(({ provider, available }) => provider === source && available);
  const needsHelper = Boolean(assistant && source === 'gateway' && gatewayUnavailable);
  const inactive = assistant?.state === 'archived';
  // While a conversation is being opened, the composer is no longer the previous conversation's: no Stop for its turn.
  const cancellable = !arriving && !stopped && Boolean(runningID(current));
  send.hidden = cancellable;
  cancelTurn.hidden = !cancellable;
  cancelTurn.disabled = !cancellable || Boolean(current?.cancelling);
  pick.disabled = !current || uploadBusy || stopped || inactive;
  if (pick.disabled) {
    chatView.classList.remove('dragging');
    setAttachMenu(false);
  }
  composerAgentSettings.disabled = !assistant || stopped;
  // Without a session the owner can still type: sending starts a Main session first.
  prompt.disabled = (!current && !canStartMainSession()) || stopped || inactive;
  const choosingModel = composerModelUpdating();
  find('open-model-picker').disabled = !assistant || !modelSettings && !externalModels.length || choosingModel || stopped || inactive || Boolean(arriving);
  find('session-gateway-status').hidden = !needsHelper;
  const gatewayAction = find('session-gateway-action');
  gatewayAction.disabled = choosingModel || stopped || inactive || Boolean(arriving);
  const helper = readyHelper();
  setText(gatewayAction, helper ? message('chat.switch-to-helper', { provider: helper.name }) : message('chat.open-model-providers'));
  voice.update();
  find('project-read').hidden = !current || !find('project-read-folder').options.length || stopped || inactive;
  find('project-read-button').disabled = uploadBusy;
  find('project-reference-button').disabled = pick.disabled;
  attachPastedPaths.hidden = !current?.pathPaste;
  attachPastedPaths.disabled = pick.disabled;
  const blocked = needsHelper || uploadBusy || sending || stopped || inactive || unavailableExternal || choosingModel ||
    Boolean(current?.pendingID || current?.recall?.pending);
  const busy = Boolean(current) && activeStates.has(current.state?.runs.at(-1)?.state);
  send.disabled = arriving ? stopped || Boolean(arriving.held)
    : blocked || (current ? busy : !canStartMainSession());
  sendWhileRunning.hidden = !cancellable || !busy;
  sendWhileRunning.disabled = blocked || !busy;
  sendMode.hidden = runningHint.hidden = sendWhileRunning.hidden;
  sendMode.disabled = sendWhileRunning.disabled;
  // The keyboard hint above lives inside the running bar, which shows whenever the conversation still has work running.
  runningBar.update(current, { main: cancellable, agent: assistant, hidden: Boolean(arriving) || stopped, cancelling: Boolean(current?.cancelling) });
}

function canStartMainSession() {
  const main = mainAssistant();
  return Boolean(main && main.state === 'active' && main.workspaces.some(({ isDefault }) => isDefault) && !projectBusy);
}

function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text) setText(element, text);
  if (className) element.className = className;
  return element;
}

function emptyList(element, text) {
  element.replaceChildren(node('li', text, 'empty'));
}

const relativeTime = (timestamp) => () => formatRelativeTime(timestamp);
function formatRelativeTime(timestamp) {
  const relative = new Intl.RelativeTimeFormat(getLocale(), { numeric: 'auto' });
  const minutes = Math.max(0, Math.floor((Date.now() - timestamp) / 60000));
  const sameDay = new Date(timestamp).toDateString() === new Date().toDateString();
  if (!sameDay) {
    const day = (date) => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
    return relative.format((day(new Date(timestamp)) - day(new Date())) / 86400000, 'day');
  }
  if (minutes < 1) return t('chat.just-now');
  if (minutes < 60) return relative.format(-minutes, 'minute');
  return relative.format(-Math.floor(minutes / 60), 'hour');
}

function sessionLabel(session) {
  return session.title || message('chat.untitled-session');
}

function bindRowMenu(menu, trigger, actions) {
  const close = () => { menu.open = false; trigger.focus(); };
  trigger.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    if (menu.open) close();
    else { menu.open = true; actions[0].focus(); }
  });
  menu.addEventListener('toggle', () => {
    if (!menu.open) return;
    for (const other of document.querySelectorAll('#sessions details[open], :is(.agent-row, .project-rail-row) > details[open]')) {
      if (other !== menu) other.open = false;
    }
    if (document.activeElement === trigger) actions[0].focus();
  });
  for (const action of actions) action.addEventListener('click', close);
  menu.addEventListener('keydown', (event) => {
    if (!menu.open) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      const index = actions.indexOf(document.activeElement);
      actions[(index + step + actions.length) % actions.length].focus();
    }
  });
  menu.addEventListener('focusout', (event) => {
    if (!menu.contains(event.relatedTarget)) menu.open = false;
  });
}

const jump = find('jump-latest');
const transcriptNavigation = bindTranscriptNavigation(messages, find('transcript-navigation'), find('transcript-preview'), jump);
bindComposerSplitter();

const seconds = (ms) => ((ms ?? 0) / 1000).toFixed(1);

/** The turn's 「進階」 timing: one compact line, the phases, and each OEP tool run (names and durations only). */
function turnTiming(run, previous) {
  const { timing } = run;
  const card = previous ?? node('details', '', 'turn-timing');
  card.dataset.timing = run.id;
  const line = joinText([
    message('chat.timing-total-seconds', { seconds: seconds(timing.totalMs) }),
    joinText([message('chat.timing-model-count-seconds', { count: timing.modelCalls, seconds: seconds(timing.modelMs) }),
      timing.firstTokenMs !== undefined && message('chat.timing-first-token-seconds', { seconds: seconds(timing.firstTokenMs) })]
      .filter(Boolean), ' '),
    timing.toolCalls && message('chat.timing-tools-count-seconds', { count: timing.toolCalls, seconds: seconds(timing.toolMs) }),
    message('chat.timing-oep-seconds', { seconds: seconds(timing.overheadMs) }),
    timing.prompt && message('chat.timing-prompt-tokens', { tokens: (timing.prompt.total / 1000).toFixed(1) }),
  ].filter(Boolean), ' · ');
  const phases = timing.phases ?? {};
  const prepare = ['search', 'session', 'prepare', 'skills', 'permissions', 'workspace', 'broker', 'prompt']
    .reduce((sum, name) => sum + (phases[name] ?? 0), timing.queueMs ?? 0);
  const finish = ['settle', 'reply', 'workbook', 'finish'].reduce((sum, name) => sum + (phases[name] ?? 0), 0);
  const tools = (timing.tools ?? []).map(({ name, ms, outcome }) => {
    const params = { name, seconds: seconds(ms) };
    if (outcome === 'repeated') return message('chat.timing-tool-seconds-repeated', params);
    if (outcome === 'error') return message('chat.timing-tool-seconds-failed', params);
    return message('chat.timing-tool-seconds', params);
  });
  const signature = JSON.stringify([timing, run.contextManifest]);
  if (card.dataset.signature === signature) return card;
  card.dataset.signature = signature;
  card.replaceChildren(node('summary', message('ui.advanced')), node('p', line),
    node('p', message('chat.timing-phases', { prepare: seconds(prepare), submit: seconds(phases.submit), loop: seconds(phases.loop),
      finish: seconds(finish) })), ...(tools.length ? [node('p', joinText(tools, ' · '))] : []),
    ...(run.contextManifest ? contextSummary(run.contextManifest) : []));
  return card;
}

/**
 * What the turn's model received (context manifest, 2026-12-10): the history of its last model call and the appended
 * blocks, as counts. The copy button copies the manifest JSON, which holds no conversation content.
 */
function contextLines(manifest) {
  // The last call that reached the Gateway: a final call that failed before it was sent has no history counts.
  const call = manifest.calls?.findLast((entry) => typeof entry.history === 'number');
  const lines = [];
  if (call) {
    const history = call.turns
      ? message('chat.context-history-turns', { count: call.history, first: call.firstTurn, last: call.lastTurn })
      : message('chat.context-history', { count: call.history });
    lines.push(joinText([
      history,
      call.droppedMessages && (call.cap === 'bytes'
        ? message('chat.context-dropped-bytes', { count: call.droppedMessages })
        : message('chat.context-dropped-messages', { count: call.droppedMessages })),
      message('chat.context-tools', { count: call.toolMessages }),
      message('chat.context-merged', { count: call.merged }),
      message('chat.context-helpers', { count: call.helperTurns }),
    ].filter(Boolean), ' · '));
  }
  const { blocks } = manifest;
  if (blocks) lines.push(joinText([
    message('chat.context-standing', { tokens: blocks.standing.tokens }),
    message('chat.context-delegation-results', { count: blocks.delegationResults.count }),
    message('chat.context-delegation-list', { count: blocks.delegationList.count }),
    blocks.projectMemory.injected ? message('chat.context-memory', { tokens: blocks.projectMemory.tokens }) : message('chat.context-memory-none'),
    message('chat.context-attachments', { count: blocks.attachments.listed }),
  ], ' · '));
  return lines;
}

function contextSummary(manifest) {
  const status = node('span', '', 'context-status');
  setAttribute(status, 'role', 'status');
  const copy = action(message('chat.context-copy'), async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(manifest, null, 2));
      setText(status, message('chat.context-copied'));
    } catch { setText(status, message('chat.context-copy-failed')); }
  });
  copy.dataset.contextCopy = manifest.run;
  const lines = contextLines(manifest).map(text => node('p', text, 'context-manifest'));
  const actions = node('p', '', 'context-actions');
  actions.append(copy, status);
  return [...lines, actions];
}

/** A Workflow run or preview keeps its card; every other tool call is a one-line row (owner request 2026-12-11). */
function workflowToolCall(tool) {
  return Boolean(tool.workflow) || workflowToolName(tool.name);
}

// OEP's own tools by their name in the chosen language. The keys are written out so the catalogue check sees them.
const ownToolLabels = {
  status: () => message('chat.tool-label-status'),
  file_read: () => message('chat.tool-label-file-read'),
  file_write: () => message('chat.tool-label-file-write'),
  workbook_write: () => message('chat.tool-label-workbook-write'),
  knowledge_ask: () => message('chat.tool-label-knowledge-ask'),
  bi_query: () => message('chat.tool-label-bi-query'),
  workflow_run: () => message('chat.tool-label-workflow-run'),
  workflow_preview: () => message('chat.tool-label-workflow-preview'),
  list_specialists: () => message('chat.tool-label-list-specialists'),
  delegate_to_specialist: () => message('chat.tool-label-delegate-to-specialist'),
  delegation_result: () => message('chat.tool-label-delegation-result'),
  web_read: () => message('chat.tool-label-web-read'),
  web_search: () => message('chat.tool-label-web-search'),
  browser: () => message('chat.tool-label-browser'),
  web_test: () => message('chat.tool-label-web-test'),
  searxng_search: () => message('chat.tool-label-searxng-search'),
  capability_catalog: () => message('chat.tool-label-capability-catalog'),
  capability_format: () => message('chat.tool-label-capability-format'),
  build_write: () => message('chat.tool-label-build-write'),
  build_check: () => message('chat.tool-label-build-check'),
  build_trial: () => message('chat.tool-label-build-trial'),
  build_submit: () => message('chat.tool-label-build-submit'),
  build_status: () => message('chat.tool-label-build-status'),
  build_from_template: () => message('chat.tool-label-build-from-template'),
  build_patch: () => message('chat.tool-label-build-patch'),
  build_plan: () => message('chat.tool-label-build-plan'),
  build_assemble: () => message('chat.tool-label-build-assemble'),
  python: () => message('chat.tool-label-python'),
  docs_search: () => message('chat.tool-label-docs-search'),
  doctor_status: () => message('chat.tool-label-doctor-status'),
  prepare_project: () => message('chat.tool-label-prepare-project'),
  prepare_skill_install: () => message('chat.tool-label-prepare-skill-install'),
  prepare_application_install: () => message('chat.tool-label-prepare-application-install'),
  prepare_workflow_install: () => message('chat.tool-label-prepare-workflow-install'),
  prepare_knowledge_install: () => message('chat.tool-label-prepare-knowledge-install'),
  prepare_mcp_install: () => message('chat.tool-label-prepare-mcp-install'),
  proposal_status: () => message('chat.tool-label-proposal-status'),
  request_secret: () => message('chat.tool-label-request-secret'),
  office_excel_read: () => message('chat.tool-label-office-excel-read'),
  office_excel_write: () => message('chat.tool-label-office-excel-write'),
  office_word_fill: () => message('chat.tool-label-office-word-fill'),
  office_outlook_draft: () => message('chat.tool-label-office-outlook-draft'),
  outlook_search: () => message('chat.tool-label-outlook-search'),
  outlook_threads: () => message('chat.tool-label-outlook-threads'),
  outlook_draft: () => message('chat.tool-label-outlook-draft'),
  outlook_read: () => message('chat.tool-label-outlook-read'),
  outlook_calendar: () => message('chat.tool-label-outlook-calendar'),
  outlook_reply_draft: () => message('chat.tool-label-outlook-reply-draft'),
  outlook_send: () => message('chat.tool-label-outlook-send'),
  teams_chats: () => message('chat.tool-label-teams-chats'),
  teams_read: () => message('chat.tool-label-teams-read'),
  teams_search: () => message('chat.tool-label-teams-search'),
  teams_meetings: () => message('chat.tool-label-teams-meetings'),
  sales_interview_save: () => message('chat.tool-label-sales-interview-save'),
  terminal: () => message('chat.tool-label-terminal'),
  help_search: () => message('chat.tool-label-help-search'),
  help_read: () => message('chat.tool-label-help-read'),
  project_docs_update: () => message('chat.tool-label-project-docs-update'),
  run_plugin_agent: () => message('chat.tool-label-run-plugin-agent'),
};

/** The tool's short name for its row: OEP's own tools by their localized name, MCP tools by their own name. */
function toolLabel(name = '') {
  const key = ownToolKey(name);
  return Object.hasOwn(ownToolLabels, key) ? ownToolLabels[key]() : plainToolName(name);
}

function toolCard(tool, previous) {
  const workflow = workflowToolCall(tool);
  const card = previous ?? node('details', '', 'tool-card');
  if (!previous) {
    card.dataset.tool = tool.id;
    card.append(node('summary'), node('div', '', 'tool-details'));
  }
  card.classList.toggle('workflow-card', workflow);
  card.classList.toggle('tool-row', !workflow);
  const duration = Math.max(0, (tool.finishedAt ?? Date.now()) - tool.startedAt);
  const status = { running: message('chat.running'), done: message('chat.done'), failed: message('chat.failed'), cancelled: message('chat.stopped') }[tool.status];
  card.dataset.status = tool.status;
  const seconds = (duration / 1000).toFixed(1);
  // A Workflow card names its Workflow; without one (a run before the offer arrives) it shows the tool's own name.
  const summary = tool.workflow?.id
    ? message('chat.workflow-card-summary', { name: tool.workflow.id, status, seconds })
    : message('chat.tool-row-summary', { name: toolLabel(tool.name), status, seconds });
  // A knowledge answer from an edition only this OEP has says so next to the citation (「本機・未發布」).
  setText(card.firstElementChild, tool.knowledgeEdition ? joinText([summary, message('knowledge.edition-label')]) : summary);
  const fields = card.lastElementChild;
  const signature = JSON.stringify([tool.name, tool.input, tool.output, tool.workflow, tool.officeFile, tool.knowledgeEdition]);
  if (fields.dataset.signature === signature) return card;
  fields.dataset.signature = signature;
  fields.replaceChildren(node('p', message('chat.tool-name-name', { name: tool.name })));
  if (tool.knowledgeEdition) {
    const edition = node('p', message('chat.knowledge-edition'), 'knowledge-edition');
    edition.dataset.knowledgeEdition = tool.knowledgeEdition.kind;
    fields.append(edition);
  }
  if (tool.workflow && tool.workflow.mode !== 'preview') {
    const open = sessionButton(message('capabilities.workflow-manage'), () => void plugins.openWorkflow(tool.workflow.id, open, tool.workflow));
    fields.append(open);
    card.open = true;
  }
  if (tool.python?.files.length) fields.append(builderReview.pythonFiles(tool.python));
  if (tool.officeFile) {
    const { id, name, sha256 } = tool.officeFile;
    const link = node('a', name);
    link.href = '/api/office/files/' + id + '/' + sha256 + '/' + name;
    link.download = name;
    fields.append(link);
  }
  for (const [label, value] of [[message('ui.input'), tool.input], [message('chat.output'), tool.output]]) {
    fields.append(node('strong', label));
    const excerpt = node('pre', value ? value.slice(0, 800) : '—');
    fields.append(excerpt);
    if (value.length > 800) {
      const toggle = sessionButton(message('chat.show-all'), () => {
        const expanded = toggle.getAttribute('aria-expanded') === 'true';
        toggle.setAttribute('aria-expanded', String(!expanded));
        setText(toggle, expanded ? message('chat.show-all') : message('chat.collapse'));
        setText(excerpt, expanded ? value.slice(0, 800) : value);
      });
      toggle.setAttribute('aria-expanded', 'false');
      fields.append(toggle);
    }
  }
  return card;
}

// The SOP plan card's button sends its sentence as the owner's next message, like typing it.
const chatWorkflows = bindChatWorkflows({ node, refresh });
const buildCards = bindBuildCards({ node, button: sessionButton, openWorkflow: (id, opener) => plugins.openWorkflow(id, opener),
  workflowOffer: chatWorkflows.offer,
  send: (text) => {
    if (send.disabled) return false;
    prompt.value = text;
    find('composer').requestSubmit(send);
    return true;
  } });

const delegationResults = bindDelegationResults({ node, action, openPreview, openRunTab: openFeaturePreview, toolCard, showError, refresh,
  openProjectChanges,
  openReview: async (id, opener, signal) => {
    if (!knowledge) throw new LocalizedError(message('review.could-not-open-this-review-item-refresh'));
    await knowledge.openBiReview(id, opener, signal);
  },
});
const projectPanel = bindProjectPanel({ node, action,
  openChanges(entry, base, ref, opener) { openProjectChanges(entry.id, opener, undefined, { entry, base, ref }); },
  openRun(item, opener) { if (current) delegationResults.openRun(item.id, item.title || message('projectPanel.untitled'), current, opener); },
});

function helperChangeNotice(context, assistant, change, previous) {
  if (previous?.dataset.run === change.runId && previous.dataset.writable === String(change.writable) &&
      previous.dataset.applying === String(Boolean(change.applying))) return previous;
  const card = node('section', undefined, 'helper-project-notice');
  card.dataset.helperProjectChange = change.id;
  card.dataset.run = change.runId;
  card.dataset.writable = change.writable;
  card.dataset.applying = Boolean(change.applying);
  const summary = node('p', change.count === 1 ? message('project.helper-change-one') :
    message('project.helper-change-many', { count: formatNumber(change.count) }));
  summary.setAttribute('role', 'status');
  const review = action(message('chatProposal.review'), () => openProjectChanges(assistant.id, review, change.id));
  card.append(summary, review);
  if (change.writable) {
    const apply = action(message(change.applying ? 'project.state-applying' : 'project.apply'), async () => {
      apply.disabled = true;
      try {
        await request(`/api/agents/${assistant.id}/project-changes/${change.id}`,
          { data: { action: 'apply', expectedRunId: change.runId } });
        if (current === context) {
          context.state.projectChanges = context.state.projectChanges.filter(({ id }) => id !== change.id);
          if (document.activeElement === apply || document.activeElement === document.body) prompt.focus({ preventScroll: true });
          card.remove();
          panelTabs.get('project-explorer')?.preview.refresh();
          refresh(context);
        }
      } catch (error) {
        if (current === context) {
          showError(error);
          if (error.status === 409) refresh(context);
        }
      }
      finally { apply.disabled = false; }
    });
    apply.disabled = Boolean(change.applying);
    card.append(apply);
  }
  return card;
}

/**
 * An external helper asked to read a path outside the project: one consent card in the chat (owner decision
 * 2026-12-07). Allow sends a short turn that grants the path for the rest of the conversation and lets the helper
 * continue; Deny keeps the path unreadable.
 */
function helperPathCard(context, run, readOnly, previous) {
  const { path, decision, exposesData } = run.externalPathRequest;
  if (previous && previous.dataset.decision === (decision ?? '')) return previous;
  const card = node('section', undefined, 'helper-project-notice');
  card.dataset.helperPathRequest = run.id;
  card.dataset.decision = decision ?? '';
  const question = node('p', message('chat.helper-path-request', { path }));
  question.setAttribute('role', 'status');
  card.append(question);
  // A folder that holds OEP's own data folder: a warning, not a refusal.
  if (exposesData && !decision) card.append(node('p', message('chat.helper-path-exposes-data'), 'provider-warning'));
  if (decision) {
    card.append(node('p', decision === 'allowed' ? message('chat.helper-path-allowed') : message('chat.helper-path-denied')));
    return card;
  }
  if (readOnly) return card;
  const buttons = [];
  const answer = async (allow) => {
    for (const button of buttons) button.disabled = true;
    try {
      if (allow) {
        await request(`${context.path}/turns`, { data: { id: crypto.randomUUID(), text: t('chat.helper-path-continue', { path }),
          attachments: [], workbook: false, grantPath: path } });
      } else await request(`${context.path}/path-requests/${run.id}`, { data: { decision: 'deny' } });
      if (current === context) refresh(context);
    } catch (error) {
      if (current === context) { showError(error); refresh(context); }
    } finally { for (const button of buttons) button.disabled = false; }
  };
  buttons.push(action(message('chat.helper-path-allow'), () => void answer(true)),
    action(message('chat.helper-path-deny'), () => void answer(false)));
  card.append(...buttons);
  return card;
}

/**
 * A Gateway assistant (Main or a company agent) asked to read or write a path outside the project with OEP's file tools:
 * one consent card per path and kind (owner decision 2026-12-10). Allow and Deny each send a short turn, so the assistant
 * continues with the file or is told it was refused. An allowed path holds for the rest of the conversation.
 */
function agentPathCard(context, run, assistant, readOnly, previous) {
  const { path, access, decision } = run.agentPathRequest;
  if (previous && previous.dataset.decision === (decision ?? '')) return previous;
  const card = node('section', undefined, 'helper-project-notice');
  card.dataset.agentPathRequest = run.id;
  card.dataset.decision = decision ?? '';
  // Kept as a message (not resolved here) so the card's text follows a language switch like the other cards.
  const agent = agentName(assistant);
  const write = access === 'write';
  const question = node('p', write ? message('chat.agent-path-write', { agent, path }) : message('chat.agent-path-read', { agent, path }));
  question.setAttribute('role', 'status');
  card.append(question);
  if (decision) {
    card.append(node('p', decision === 'allowed' ? message('chat.helper-path-allowed') : message('chat.agent-path-denied')));
    return card;
  }
  if (readOnly) return card;
  const buttons = [];
  const answer = async (allow) => {
    for (const button of buttons) button.disabled = true;
    try {
      // The turn's text is sent as a string in the owner's language (message() returns a function, which JSON drops).
      const text = allow
        ? (write ? t('chat.agent-path-continue-write', { path }) : t('chat.agent-path-continue-read', { path }))
        : (write ? t('chat.agent-path-refused-write', { path }) : t('chat.agent-path-refused-read', { path }));
      await request(`${context.path}/turns`, { data: { id: crypto.randomUUID(), text, attachments: [], workbook: false,
        ...(allow ? { grantPath: path } : { denyPath: path }), pathAccess: access, pathRunId: run.id } });
      if (current === context) refresh(context);
    } catch (error) {
      if (current === context) { showError(error); refresh(context); }
    } finally { for (const button of buttons) button.disabled = false; }
  };
  buttons.push(action(message('chat.helper-path-allow'), () => void answer(true)),
    action(message('chat.helper-path-deny'), () => void answer(false)));
  card.append(...buttons);
  return card;
}

/**
 * A Gateway assistant asked to run a `cmd /c` line that goes past what the terminal runs without asking (owner decision
 * 2026-12-16): the card shows the exact command, the folder and which part went past the scope, with Allow once and Deny.
 * Each sends a short turn; after Allow the assistant runs exactly that command once. There is no "always allow".
 */
const agentCommandReasons = {
  switch: () => t('chat.agent-command-reason.switch'),
  unparsed: () => t('chat.agent-command-reason.unparsed'),
  group: () => t('chat.agent-command-reason.group'),
  expansion: () => t('chat.agent-command-reason.expansion'),
  escape: () => t('chat.agent-command-reason.escape'),
  redirect: () => t('chat.agent-command-reason.redirect'),
  pipe: () => t('chat.agent-command-reason.pipe'),
  outside: () => t('chat.agent-command-reason.outside'),
  command: () => t('chat.agent-command-reason.command'),
  set: () => t('chat.agent-command-reason.set'),
  shell: () => t('chat.agent-command-reason.shell'),
};

function agentCommandCard(context, run, assistant, readOnly, previous) {
  const { command, folder, reason, segment, decision } = run.agentCommandRequest;
  if (previous && previous.dataset.decision === (decision ?? '')) return previous;
  const card = node('section', undefined, 'helper-project-notice');
  card.dataset.agentCommandRequest = run.id;
  card.dataset.decision = decision ?? '';
  const question = node('p', message('chat.agent-command-ask', { agent: agentName(assistant) }));
  question.setAttribute('role', 'status');
  const code = node('pre', command);
  code.dataset.agentCommand = '';
  card.append(question, code, node('p', message('chat.agent-command-folder', { folder })),
    node('p', message('chat.agent-command-reason', { reason: (agentCommandReasons[reason] ?? agentCommandReasons.command)(), segment })));
  if (decision) {
    card.append(node('p', decision === 'allowed' ? message('chat.agent-command-allowed') : message('chat.agent-command-denied')));
    return card;
  }
  if (readOnly) return card;
  const buttons = [];
  const answer = async (allow) => {
    for (const button of buttons) button.disabled = true;
    try {
      const text = allow ? t('chat.agent-command-continue', { command }) : t('chat.agent-command-refused', { command });
      await request(`${context.path}/turns`, { data: { id: crypto.randomUUID(), text, attachments: [], workbook: false,
        ...(allow ? { grantCommand: run.id } : { denyCommand: run.id }) } });
      if (current === context) refresh(context);
    } catch (error) {
      if (current === context) { showError(error); refresh(context); }
    } finally { for (const button of buttons) button.disabled = false; }
  };
  buttons.push(action(message('chat.agent-command-allow'), () => void answer(true)),
    action(message('chat.helper-path-deny'), () => void answer(false)));
  card.append(...buttons);
  return card;
}

function helperTimingDetails(timing, runId, previous, handoff) {
  if (previous) return previous;
  const details = node('details', undefined, 'helper-turn-timing');
  details.dataset.helperTiming = runId;
  details.append(node('summary', message('ui.advanced')));
  const breakdown = node('dl');
  const labels = [
    ['totalMs', message('chat.helper-timing-total')], ['queueMs', message('chat.helper-timing-queue')],
    ['projectMs', message('chat.helper-timing-project')], ['pendingMs', message('chat.helper-timing-pending')],
    ['attachmentsMs', message('chat.helper-timing-attachments')], ['copyMs', message('chat.helper-timing-copy')],
    ['preflightMs', message('chat.helper-timing-preflight')], ['webSearchMs', message('chat.helper-timing-web-search')],
    ['spawnToOutputMs', message('chat.helper-timing-first-output')], ['cliMs', message('chat.helper-timing-cli')],
    ['collectMs', message('chat.helper-timing-collect')], ['proposalMs', message('chat.helper-timing-proposal')],
  ];
  for (const [field, label] of labels) {
    if (typeof timing[field] !== 'number') continue;
    breakdown.append(node('dt', label),
      node('dd', message('chat.helper-timing-ms', { milliseconds: formatNumber(timing[field]) })));
  }
  // Earlier conversation from other sources that this helper turn was given (shared memory, 2026-12-07).
  if (handoff?.messages > 0) {
    const counts = { count: formatNumber(handoff.messages), omitted: formatNumber(handoff.omitted) };
    breakdown.append(node('dt', message('chat.helper-handoff')), node('dd', handoff.omitted > 0
      ? message('chat.helper-handoff-omitted', counts) : message('chat.helper-handoff-count', counts)));
  }
  details.append(breakdown);
  return details;
}

/** Adds each turn's 「進階」 timing to the last message of that turn: the Gateway turn's line and a helper turn's breakdown. */
function appendRunTimings(runs, anchors, priorTurnTimings, priorHelperTimings) {
  for (const run of runs) {
    const anchor = anchors.get(run.id);
    if (!anchor) continue;
    if (run.timing) anchor.append(turnTiming(run, priorTurnTimings.get(run.id)));
    if (run.finishedAt && run.helperTiming) anchor.append(helperTimingDetails(run.helperTiming, run.id, priorHelperTimings.get(run.id), run.helperHandoff));
  }
}

// The start of the fixed message of a turn OEP started to resume a project orchestrator (apps/adapter continuationText).
// An older turn whose run is no longer in the conversation's run list still shows the label, not the raw text.
const continuationPrefix = '[OEP] The delegations you started have finished;';

function render(context) {
  const { state, id } = context;
  if (state.browserHandoff && state.browserHandoff !== context.browserHandoff) {
    context.browserHandoff = state.browserHandoff;
    void showBrowserHandoff(find('chat-browser-handoff'), context.abort.signal);
  }
  const listed = knownSessions.get(id);
  if (state.session.alias !== listed?.alias || state.session.title !== listed?.title) {
    knownSessions.set(id, state.session);
    setText(sessionTitle, sessionLabel(state.session));
    if (state.session.title !== listed?.title) renderSessions();
    updateSessionAlias();
  }
  if (state.messages) context.transcript = state.messages;
  const transcript = state.previewMessages
    ? [...(context.transcript ?? []).filter(item => !item.workflowPreview), ...state.previewMessages]
      .sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))
    : context.transcript ?? [];
  if (context.transcript || state.previewMessages || state.routed?.length) {
    const follow = !context.renderedMessages || (!transcriptNavigation.isJumping() && atTranscriptEnd(messages));
    const readOnly = sessionAgent(id)?.state === 'archived';
    const offset = messages.scrollTop;
    const previous = new Map([...messages.querySelectorAll('.tool-card')].map((card) => [card.dataset.tool, card]));
    const eventCards = new Map([...messages.querySelectorAll('.event-card')].map((card) => [card.dataset.event, card]));
    const priorProposals = new Map([...messages.querySelectorAll('[data-proposal]')].map(card => [card.dataset.proposal, card]));
    const priorChanges = new Map([...messages.querySelectorAll('[data-helper-project-change]')].map(card => [card.dataset.helperProjectChange, card]));
    const priorPathCards = new Map([...messages.querySelectorAll('[data-helper-path-request]')].map(card => [card.dataset.helperPathRequest, card]));
    const priorAgentPathCards = new Map([...messages.querySelectorAll('[data-agent-path-request]')].map(card => [card.dataset.agentPathRequest, card]));
    const priorAgentCommandCards = new Map([...messages.querySelectorAll('[data-agent-command-request]')].map(card => [card.dataset.agentCommandRequest, card]));
    const priorTimings = new Map([...messages.querySelectorAll('[data-helper-timing]')].map(card => [card.dataset.helperTiming, card]));
    const priorTurnTimings = new Map([...messages.querySelectorAll('.turn-timing')].map(card => [card.dataset.timing, card]));
    const activity = [...(state.activity ?? [])].sort((left, right) => left.createdAt - right.createdAt);
    let eventIndex = 0;
    const appendEvents = (through) => {
      while (eventIndex < activity.length && activity[eventIndex].createdAt <= through) {
        const event = activity[eventIndex++];
        const card = eventCards.get(event.id) ?? node('details', '', 'event-card');
        if (!card.dataset.event) {
          card.dataset.event = event.id;
          card.append(node('summary', eventLabels[event.kind]), node('time', formatDate(event.createdAt)));
        }
        fragment.append(card);
      }
    };
    const focused = messages.contains(document.activeElement) ? document.activeElement : undefined;
    const fragment = document.createDocumentFragment();
    const anchors = new Map();
    const entries = new Map();
    const assistant = sessionAgent(id);
    const terminal = projectTerminal.commands(assistant, () => current === context && !stopped);
    // A terminal card's 「執行」 is offered in the owner's own conversations only: not read-only, not an agent task's or
    // scheduled run's conversation (owner request 2026-12-11). Delegated views render without code cards.
    const runner = { path: context.path, enabled: !readOnly && !state.agentTask };
    // Replies whose turn read external content show a warning on their terminal cards (review 2026-12-11).
    const external = externalTurns({ runs: state.runs, transcript, attachments: state.attachments });
    // The images and PDFs the owner attached show under the first message sent after each upload.
    const attachmentsByMessage = new Map();
    {
      const pending = [...(state.attachments ?? [])].filter(file => file.kind !== 'reference' && mediaKind(file))
        .sort((left, right) => left.createdAt - right.createdAt);
      // A long conversation shows only its latest messages; files from before them are not placed on a later message.
      if (transcript[0]?.role === 'assistant') while (pending.length && pending[0].createdAt < (transcript[0].createdAt ?? 0)) pending.shift();
      for (const item of transcript) {
        if (item.role !== 'user' || !item.createdAt || item.unsent) continue;
        const sent = [];
        while (pending.length && pending[0].createdAt <= item.createdAt) sent.push(pending.shift());
        if (sent.length) attachmentsByMessage.set(item.id, sent);
      }
    }
    const openMediaPDF = (file, url, direct) => (opener) => {
      if (current === context) void openPreview(file, url, context, opener, direct ? { direct: true } : undefined);
    };
    const routed = visibleRouted(state.routed, transcript).sort((left, right) => left.createdAt - right.createdAt);
    const redirectedSteers = new Set((state.routed ?? []).filter(steerFollowUp).map(item => item.runId));
    let routedIndex = 0;
    const appendRouted = (through) => {
      while (routedIndex < routed.length && routed[routedIndex].createdAt <= through) {
        const item = routed[routedIndex++];
        const entry = routedEntry(item, { readOnly, busy: Boolean(context.rerouting), open: openRoutedSession,
          copy: routedId => void copyRoutedMessage(context, routedId),
          reroute: (routedId, to) => void rerouteMessage(context, routedId, to) });
        entries.set(item.id, entry);
        fragment.append(entry);
      }
    };
    const entered = new Map();
    for (const item of [...(state.routed ?? [])].filter((routedItem) => routedItem.consumedAt).sort((left, right) => left.consumedAt - right.consumedAt)) {
      entered.set(item.targetRun, [...(entered.get(item.targetRun) ?? []), item]);
    }
    const lastOfRun = new Map();
    const continuations = new Set(state.runs.filter(run => run.continuation).map(run => run.id));
    const conclusionsByRun = new Map(state.runs.filter(run => run.workflowConclusions?.length)
      .map(run => [run.id, [...run.workflowConclusions]]));
    const placeConclusions = (runId, through, target) => {
      const lines = conclusionsByRun.get(runId);
      while (lines?.length && lines[0].at <= through && (!lines[0].final || through === Infinity)) {
        const { messages: words, final } = lines.shift();
        const line = node('p', joinText(words.map(word => serverText(word))), 'workflow-conclusion');
        line.toggleAttribute('data-workflow-final', Boolean(final));
        target.append(line);
      }
    };
    const placeEntered = (runId, through, target) => {
      const list = entered.get(runId);
      while (list?.length && list[0].consumedAt <= through) target.append(enteredMarker(list.shift()));
    };
    for (const item of transcript) {
      appendRouted(item.createdAt ?? 0);
      appendEvents(item.createdAt ?? 0);
      if (item.role === 'assistant' && item.runId) {
        placeEntered(item.runId, item.createdAt ?? 0, fragment);
        placeConclusions(item.runId, item.createdAt ?? 0, fragment);
      }
      const entry = node('article', '', `message ${item.role}${item.role === 'user' ? ' user-card' : ''}`);
      entry.dataset.id = item.id;
      entries.set(item.id, entry);
      entry.tabIndex = -1;
      if (item.role === 'assistant') entry.append(avatar(assistant));
      const role = node('strong', item.role === 'user' ? message('chat.you') : agentName(assistant));
      role.toggleAttribute('data-ui-content', item.role === 'assistant' && typeof agentName(assistant) === 'string');
      if (item.createdAt) setAttribute(role, 'title', formatDate(item.createdAt));
      entry.append(role);
      if (item.reply) entry.append(node('blockquote', item.reply.text, 'message-quote'));
      const content = node('div');
      if (item.role === 'assistant') {
        let blockIndex = 0;
        const replyRunner = { ...runner, external: fromExternalContent(item, external) };
        appendMarkdown(content, item.text, sessionButton, undefined, (section, fence) => {
          const key = `command-${item.id}-${blockIndex++}`;
          return commandBlocks.render(section, fence, terminal, key, replyRunner) || renderCodeCard(section, fence, key);
        });
        bindReaderLinks(content, openFeaturePreview);
      }
      else if (continuations.has(item.runId) || item.role === 'user' && item.text?.startsWith(continuationPrefix)) {
        // OEP started this turn to resume the orchestrator once its sub-agents finished (2026-12-09).
        entry.dataset.continuation = item.runId ?? '';
        setText(role, 'OEP');
        content.append(node('p', message('chat.continuation'), 'message-continuation'));
      } else content.append(node('p', item.text));
      entry.append(content);
      const attached = attachmentsByMessage.get(item.id);
      if (attached) {
        const strip = mediaStrip(attached.map(file => {
          const url = `${context.path}/attachments/${file.id}`;
          return mediaItem(file, mediaKind(file) === 'image' ? `${url}/preview` : url, { openPDF: openMediaPDF(file, url) });
        }), message('chat.media-attached'));
        if (strip) entry.append(strip);
      }
      if (item.role === 'user' && redirectedSteers.has(item.runId)) entry.append(steerFollowUpLabel());
      if (item.unsent) {
        // OpenCode never received this message. The owner can take it back into the composer; nothing is resent.
        entry.dataset.unsent = item.runId;
        const note = node('p', undefined, 'message-unsent');
        note.append(node('span', message('chat.message-not-sent')));
        // A message is restored once: afterwards the row says so and offers nothing.
        if (item.restored) note.append(node('span', message('chat.message-restored')));
        else if (!readOnly) {
          const restore = sessionButton(message('routed.restore-to-draft'), () => void restoreUnsent(context, item.runId));
          restore.dataset.unsentAction = 'restore';
          note.append(restore);
        }
        entry.append(note);
      }
      for (const tool of item.tools ?? []) {
        if (tool.searchIssue || tool.searchFallback) {
          const notice = node('p', joinText([
            tool.searchIssue && searchIssueText(tool.searchIssue),
            tool.searchFallback && searchFallbackText(tool.searchFallback, !tool.searchIssue),
          ].filter(Boolean), ' '), 'web-search-notice');
          notice.setAttribute('role', 'status');
          entry.append(notice);
        }
        if (item.runId) placeEntered(item.runId, tool.startedAt, entry);
        if (item.runId) placeConclusions(item.runId, tool.startedAt, entry);
        entry.append(toolCard(tool, previous.get(tool.id)));
        if (tool.workflow?.mode === 'preview' && !readOnly) entry.append(chatWorkflows.offer(context, tool.workflow, tool.id));
        const buildCard = buildCards.render(tool, readOnly, context);
        if (buildCard) entry.append(buildCard);
      }
      if (item.workflowPreview) entry.append(chatWorkflows.result(context, item.workflowPreview, readOnly));
      if (!readOnly && !item.unsent && !item.workflowPreview) {
        entry.append(messageActions(context, item, (reference) => {
          replies.set(id, reference);
          renderReply();
          prompt.focus();
        }, (error) => { if (current === context) showError(error); },
        (text) => { if (current === context) setText(find('command-toast'), text); },
        (messageID) => { if (current === context) updateNotes(context, messageID); }));
      }
      fragment.append(entry);
      if (item.runId) anchors.set(item.runId, entry);
      if (item.runId && item.role === 'assistant') lastOfRun.set(item.runId, entry);
    }
    for (const [runId, list] of entered) for (const item of list) lastOfRun.get(runId)?.append(enteredMarker(item));
    for (const [runId, anchor] of anchors) placeConclusions(runId, Infinity, lastOfRun.get(runId) ?? anchor);
    appendRouted(Infinity);
    if (state.forkedFrom) fragment.prepend(forkedFromNotice(state.forkedFrom));
    appendEvents(Infinity);
    void syncForkSessions(context);
    appendRunTimings(state.runs, anchors, priorTurnTimings, priorTimings);
    if (!readOnly && assistant?.projectFolder) for (const update of state.projectMemoryUpdates ?? []) {
      const changes = [update.changes.tasks && message('project.memory-tasks-count', { count: formatNumber(update.changes.tasks) }),
        update.changes.decisions && message('project.memory-decisions-count', { count: formatNumber(update.changes.decisions) }),
        update.changes.handoff && message('project.memory-handoff'), update.changes.plan && message('project.memory-plan'),
        update.changes.architecture && message('project.memory-architecture'), update.changes.requirements && message('project.memory-requirements'),
        update.changes.skipped && message('project.memory-skipped', { count: formatNumber(update.changes.skipped) }),
        update.changes.limited && message('project.memory-limited')].filter(Boolean);
      const note = node('p', message('project.memory-updated', { changes: joinText(changes, ' · ') }), 'project-memory-notice');
      note.setAttribute('role', 'status');
      note.dataset.projectMemoryUpdate = update.revision;
      const comparison = action(message('project.memory-compare'), () => void openProjectMemoryDiff(assistant.id, update.revision, comparison));
      note.append(' ', comparison);
      const anchor = lastOfRun.get(update.run) ?? anchors.get(update.run);
      if (anchor) anchor.after(note);
      else fragment.append(note);
    }
    for (const run of state.runs) {
      const anchor = lastOfRun.get(run.id) ?? anchors.get(run.id);
      if (!anchor) continue;
      // Images and PDFs a helper produced show under its reply, from the same address as the panel's download.
      const produced = (run.externalFiles ?? []).filter(file => !file.deleted && mediaKind(file)).map(file => {
        const url = `${context.path}/external-files/${run.id}/${file.index}`;
        const name = file.name.split('/').at(-1);
        return mediaItem({ name, mime: mediaKind(file) === 'pdf' ? 'application/pdf' : '' }, url,
          { typed: true, openPDF: openMediaPDF({ name, mime: 'application/pdf' }, url, true) });
      });
      const producedStrip = mediaStrip(produced, message('chat.media-produced'));
      if (producedStrip) (lastOfRun.get(run.id) ?? anchor).append(producedStrip);
      // A helper's reply stays when a later step of its turn failed; the error is shown right under it.
      const reply = lastOfRun.get(run.id);
      if (reply && run.external && run.state === 'failed' && (run.errorDetail || run.error)) {
        const note = node('p', run.errorDetail ? serverText(run.errorDetail) : run.error, 'message-error');
        note.setAttribute('role', 'status');
        note.dataset.runError = run.errorDetail?.code ?? 'failed';
        reply.append(note);
      }
      if (run.externalNotice === 'project-index-partial') {
        const note = node('p', message('chat.helper-index-partial'), 'helper-project-notice');
        note.setAttribute('role', 'status');
        anchor.after(note);
      }
      // A Teams question that a helper answered: Teams needs a Gateway model, or 「讀取 Teams」 is off (owner decision 2026-12-12).
      if (run.externalTeamsHint) {
        const { code, helper } = run.externalTeamsHint;
        const note = node('p', code === 'disabled' ? message('server.teams-disabled') : message('chat.helper-teams-gateway', { helper }),
          'helper-project-notice');
        note.setAttribute('role', 'status');
        note.dataset.teamsHint = code;
        anchor.after(note);
      }
      // How a helper turn got the agent's plugins: as text on an older Claude Code, agent templates as Skills on an older
      // Codex, and the MCP servers it left out.
      if (run.externalPlugins?.mode === 'mapped' || run.externalPlugins?.agents === 'skills' || run.externalPlugins?.paused?.length) {
        const lines = [...run.externalPlugins.mode === 'mapped' ? [message('chat.helper-plugins-mapped')] : [],
          ...run.externalPlugins.agents === 'skills' ? [message('chat.helper-plugin-agents-skills')] : [],
          ...(run.externalPlugins.paused ?? []).map(({ plugin, server, reason }) =>
            message('chat.helper-plugin-paused', { server: `${plugin}:${server}`, reason: (pausedReasons[reason] ?? pausedReasons.unavailable)() }))];
        for (const line of lines) {
          const note = node('p', line, 'helper-project-notice');
          note.setAttribute('role', 'status');
          note.dataset.helperPlugins = run.externalPlugins.mode;
          anchor.after(note);
        }
      }
      if (run.externalReadablePath) {
        const note = node('p', message('chat.helper-path-readable', { path: run.externalReadablePath }), 'helper-project-notice');
        note.setAttribute('role', 'status');
        anchor.after(note);
      }
      if (run.externalSkipped?.length) {
        const note = node('p', message('chat.helper-edits-skipped', { paths: run.externalSkipped.map(({ path, reason }) =>
          path + ' (' + (reason === 'folder' ? message('chat.helper-edit-folder') : message('chat.helper-edit-large')) + ')').join(', ') }),
        'helper-project-notice');
        note.setAttribute('role', 'status');
        anchor.after(note);
      }
      if (run.externalReservedEdits?.count) {
        const { count, paths } = run.externalReservedEdits;
        const note = node('p', message('chat.helper-edits-reserved', { count: formatNumber(count),
          paths: paths.join(', ') + (count > paths.length ? ', …' : '') }), 'helper-project-notice');
        note.setAttribute('role', 'status');
        anchor.after(note);
      }
      if (run.externalPathRequest) anchor.after(helperPathCard(context, run, readOnly, priorPathCards.get(run.id)));
      if (run.agentPathRequest) anchor.after(agentPathCard(context, run, assistant, readOnly, priorAgentPathCards.get(run.id)));
      if (run.agentCommandRequest) anchor.after(agentCommandCard(context, run, assistant, readOnly, priorAgentCommandCards.get(run.id)));
    }
    if (!readOnly && assistant) for (const change of state.projectChanges ?? []) {
      const card = helperChangeNotice(context, assistant, change, priorChanges.get(change.id));
      const anchor = anchors.get(change.runId);
      if (anchor) anchor.after(card);
      else fragment.append(card);
    }
    fragment.append(...renderChatProposals(state.proposals, priorProposals));
    delegationResults.place(context, fragment, anchors, readOnly);
    messages.replaceChildren(fragment);
    if (focused) {
      const delegation = focused.closest('[data-delegation]')?.dataset.delegation;
      const fallback = delegation && messages.querySelector(`[data-feature-focus="delegation-${CSS.escape(delegation)}-run"]`);
      const action = focused.dataset.messageAction;
      const messageID = focused.closest('.message')?.dataset.id;
      const replacement = action && messageID && messages.querySelector(
        `[data-id="${CSS.escape(messageID)}"] [data-message-action="${CSS.escape(action)}"]`);
      const entry = focused.matches('article.message') ? entries.get(focused.dataset.id) : undefined;
      (visibleOpener(focused) || fallback || replacement || entry)?.focus({ preventScroll: true });
    }
    if (!transcript.length && !routed.length) messages.append(node('p', message('chat.attach-files-or-enter-a-message-to'), 'empty'));
    if (follow) messages.scrollTop = messages.scrollHeight;
    else if (messages.scrollTop !== offset) messages.scrollTop = offset;
    jump.hidden = atTranscriptEnd(messages);
    transcriptNavigation.setMessages(transcript, entries);
    context.renderedMessages = true;
  }
  const latest = state.runs.at(-1);
  const row = sessions.querySelector(`[data-session="${id}"]`);
  const phase = activeStates.has(latest?.state) ? 'running' : latest?.state === 'failed' ? 'failed' : '';
  context.phase = phase;
  if (row) row.dataset.phase = phase;
  if (context.pendingID && state.runs.some((run) => run.id === context.pendingID)) {
    context.pendingID = undefined;
    context.pendingAt = undefined;
  }
  updateProgress();
  // Refreshes can carry an older turn error after a newer request has failed.
  if (!context.requestError) {
    // The turn's own note that OpenCode is busy says more than the general one: OEP waits, Stop ends it. It is a status,
    // not an error, so it is shown in the warning style.
    const busy = latest?.noticeDetail?.code === 'turn-opencode-busy' ? latest.noticeDetail : undefined;
    const detail = state.stateErrorDetail ?? latest?.errorDetail;
    if (busy) showStatus(serverText(busy));
    else showError(detail ? serverText(detail) : state.stateError || latest?.error);
  }
  showContinue(latest);
  if (state.stateErrorDetail?.code === 'session-unavailable') recheckLater(context);
  else context.recheckDelay = undefined;
  renderPanel(context);
  updateNotes(context);
  renderWaiting(context);
  setControls();
}

// A conversation OEP opened for a message sent during another conversation's turn links back to it.
function forkedFromNotice(origin) {
  const notice = node('p', '', 'forked-from');
  notice.dataset.forkedFrom = origin.session;
  notice.append(node('span', message('routed.forked-from')), ' ');
  const link = node('button', origin.title || message('routed.original-conversation'), 'link-button routed-link');
  link.type = 'button';
  link.addEventListener('click', () => { if (knownSessions.has(origin.session)) select(origin.session); });
  notice.append(link);
  return notice;
}

// Messages still waiting for the running work (插入目前工作 before its next step, or 排在後面): edit, remove or move them.
function renderWaiting(context) {
  const waiting = current === context && !stopped ? waitingRouted(context.state?.routed) : [];
  const items = new Map([...pendingList.children].map((item) => [item.dataset.pending, item]));
  const rows = waiting.map((item) => {
    const prior = items.get(item.id);
    // Keep a row the owner is editing.
    if (prior && context.editingRouted === item.id) return prior;
    const row = node('li');
    row.dataset.pending = item.id;
    row.dataset.decision = item.decision;
    const body = node('div');
    body.append(node('span', item.reason.endsWith('-interrupt') ? message('routed.interrupting') : item.decision === 'queue' ? message('routed.waiting-queue') : message('routed.waiting-merge'), 'pending-kind'));
    const text = node('p', item.text, 'pending-text');
    body.append(text);
    const actions = node('div', '', 'pending-actions');
    const button = (label, action, handler) => {
      const control = node('button', label);
      control.type = 'button';
      control.dataset.pendingAction = action;
      control.disabled = Boolean(context.rerouting);
      control.addEventListener('click', handler);
      actions.append(control);
      return control;
    };
    button(message('routed.edit'), 'edit', () => {
      context.editingRouted = item.id;
      const editor = node('textarea');
      editor.value = item.text;
      editor.maxLength = 16_000;
      setAttribute(editor, 'aria-label', message('routed.edit'));
      text.replaceWith(editor);
      actions.replaceChildren();
      button(message('routed.save'), 'save', () => void reviseWaiting(context, item.id, editor.value, item.revision));
      button(message('routed.cancel-edit'), 'cancel', () => { context.editingRouted = undefined; renderWaiting(context); });
      editor.focus();
    });
    button(message('routed.remove'), 'remove', () => void reviseWaiting(context, item.id, null, item.revision));
    const queue = waiting.filter(other => other.targetRun === item.targetRun && other.decision === 'queue' &&
      !other.reason.endsWith('-interrupt'));
    const position = queue.indexOf(item);
    if (position > 0) button(message('routed.move-up'), 'up', () => void moveWaiting(context, item.id, -1, item.revision));
    if (position >= 0 && position < queue.length - 1) button(message('routed.move-down'), 'down', () => void moveWaiting(context, item.id, 1, item.revision));
    if (item.decision === 'queue') button(message('routed.change-to-merge'), 'merge', () => void rerouteMessage(context, item.id, 'merge'));
    else button(message('routed.change-to-queue'), 'queue', () => void rerouteMessage(context, item.id, 'queue'));
    row.append(body, actions);
    return row;
  });
  const ongoingEdit = items.get(context.editingRouted);
  if (ongoingEdit && !rows.includes(ongoingEdit)) rows.push(ongoingEdit);
  pendingMessages.hidden = !rows.length;
  if (!ongoingEdit) {
    pendingList.replaceChildren(...rows);
    return;
  }
  // The row being edited stays attached and is never moved: a detached or moved editor loses the focus, and an IME
  // composition in it is cut off. The other rows are replaced around it.
  for (const row of [...pendingList.children]) if (row !== ongoingEdit) row.remove();
  const position = rows.indexOf(ongoingEdit);
  ongoingEdit.before(...rows.slice(0, position));
  ongoingEdit.after(...rows.slice(position + 1));
}

async function moveWaiting(context, id, offset, revision) {
  if (context.rerouting || stopped) return;
  context.rerouting = true;
  try {
    await request(`${context.path}/routed-messages`, { data: { id, action: 'move', offset, revision } });
  } catch (error) {
    if (current === context) { context.requestError = true; showError(error); }
  } finally {
    context.rerouting = false;
    refresh(context);
  }
}

async function reviseWaiting(context, id, text, revision) {
  if (context.rerouting || stopped || text !== null && !text.trim()) return;
  context.rerouting = true;
  try {
    const routed = await request(`${context.path}/routed-messages`, {
      data: { id, revision, ...(text === null ? { action: 'remove' } : { action: 'edit', text }) },
    });
    // Removing or saving one message leaves an editor that is open on another message alone.
    if (context.editingRouted === id) context.editingRouted = undefined;
    if (context.state) context.state.routed = [...(context.state.routed ?? []).filter((item) => item.id !== routed.id), routed];
  } catch (error) {
    if (current === context) { context.requestError = true; showError(error); }
  } finally {
    context.rerouting = false;
    if (current === context && context.state) render(context);
    refresh(context);
  }
}

// A message routed into a new conversation: the session list shows that conversation as soon as OEP opens it.
async function syncForkSessions(context) {
  const missing = (context.state?.routed ?? []).some((item) => item.forkSession && !knownSessions.has(item.forkSession));
  const scope = sessionScopes.get(context.id);
  if (!missing || !scope || context.syncingForks || stopped) return;
  context.syncingForks = true;
  try {
    const entries = await request(sessionsPath(scope.agentId, scope.workspaceId));
    for (const session of entries) if (!knownSessions.has(session.id)) addSession(session, scope.agentId, scope.workspaceId);
    renderSessions();
  } catch { /* The next refresh tries again. */ }
  finally { context.syncingForks = false; }
}

async function openRoutedSession(id) {
  if (knownSessions.has(id)) { select(id); return; }
  const origin = current;
  if (origin) await arriveIn(async () => {
    await syncForkSessions(origin);
    return knownSessions.has(id) ? id : undefined;
  });
}

async function rerouteMessage(context, id, to) {
  if (context.rerouting || stopped) return;
  context.rerouting = true;
  if (current === context) render(context);
  try {
    const routed = await request(`${context.path}/routed-messages`, { data: { id, to } });
    if (context.state) context.state.routed = [...(context.state.routed ?? []).filter((item) => item.id !== routed.id), routed];
  } catch (error) {
    if (current === context) showError(error);
  } finally {
    context.rerouting = false;
    if (current === context && context.state) render(context);
    refresh(context);
  }
}

function renderPanel(context) {
  const { state, selected, path } = context;
  // The session's tools: the knowledge query, and the read-only agent tools of Applications (Knowledge pipeline §5).
  const sessionTools = state.session.tools ?? [];
  const knowledgeTool = sessionTools.includes('oep_knowledge_ask');
  const appTools = sessionTools.filter((name) => name !== 'oep_knowledge_ask');
  find('panel-tool-knowledge').hidden = !knowledgeTool;
  for (const item of find('panel-tool-list').querySelectorAll('[data-app-tool]')) item.remove();
  for (const name of appTools) {
    const item = document.createElement('li');
    item.dataset.appTool = '';
    item.textContent = name;
    find('panel-tool-list').append(item);
  }
  find('panel-tools').hidden = !knowledgeTool && !appTools.length;
  updateAttachmentCount();
  const fileKey = JSON.stringify([state.attachments, state.runs, state.workspaceClassification, [...selected.keys()]]);
  if (context.fileKey === fileKey) return;
  context.fileKey = fileKey;
  const resources = find('chat-resources');
  const previousButtons = new Map([...resources.children].map((button) => [button.dataset.file, button]));
  const resourceButtons = [];
  function addResource(file, url, options) {
    const old = previousButtons.get(url);
    const button = old && old.dataset.revision === file.revision ? old
      : action(file.name, () => void openPreview(file, url, context, button, options));
    if (file.kind === 'reference') {
      button.classList.add('reference-chip');
      button.title = file.location;
      button.dataset.revision = file.revision;
    }
    button.dataset.file = url;
    setAttribute(button, 'aria-label', message('chat.preview-name', { name: file.name }));
    resourceButtons.push(button);
  }
  attachmentList.replaceChildren();
  for (const attachment of state.attachments) {
    const checkbox = node('input');
    checkbox.type = 'checkbox';
    checkbox.checked = selected.has(attachment.id);
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) selected.set(attachment.id, attachment);
      else selected.delete(attachment.id);
      updateAttachmentCount();
    });
    const label = node('label');
    label.append(checkbox, node('span', attachment.name));
    const entry = node('li');
    entry.dataset.attachment = attachment.id;
    entry.append(label);
    if (attachment.converted) entry.append(node('small', /\.docx$/i.test(attachment.name)
      ? message('chat.converted-to-word-text') : message('chat.converted-to-csv-with-worksheet-names-and')));
    const url = `${path}/${attachment.kind === 'reference' ? 'references' : 'attachments'}/${attachment.id}`;
    if (attachment.kind === 'reference') {
      label.title = attachment.location;
      label.classList.add('reference-chip');
      addReferenceDetails(entry, attachment, url, context);
      addResource(attachment, url);
      attachmentList.append(entry);
      continue;
    }
    addFileDetails(entry, attachment, url, context, true);
    const classification = node('div', undefined, 'external-classification');
    classificationControl(classification, attachment.classification, attachment.sourceId ? (classification) =>
      request(path + '/external-sources/' + attachment.sourceId, { data: { sha256: attachment.sha256, classification },
        signal: context.abort.signal }) : null, () => refresh(context), attachment.ownClassification);
    entry.append(classification);
    addResource(attachment, url);
    attachmentList.append(entry);
  }
  artifactList.replaceChildren();
  for (const run of state.runs.filter((run) => run.artifact).reverse()) {
    const entry = node('li');
    const artifact = { ...run.artifact, createdAt: run.finishedAt ?? run.createdAt };
    const url = `${path}/artifacts/${run.id}`;
    addFileDetails(entry, artifact, url, context);
    const classification = node('div', undefined, 'external-classification');
    classificationControl(classification, state.workspaceClassification === 'confidential' ? 'confidential' : 'unclassified');
    entry.append(classification);
    addResource(artifact, url);
    artifactList.append(entry);
  }
  for (const run of [...state.runs].reverse()) {
    for (const file of run.externalFiles ?? []) {
      const entry = node('li');
      if (file.deleted) entry.append(node('span', message('externalHelpers.result.deleted', { name: file.name })));
      else {
        const link = node('a', file.name);
        const url = `${path}/external-files/${run.id}/${file.index}`;
        link.href = url;
        link.download = file.name.split('/').at(-1);
        entry.append(link);
        if (htmlFile(file.name) || /\.pdf$/i.test(file.name)) {
          const previewFile = { name: link.download, mime: htmlFile(file.name) ? 'text/plain' : 'application/pdf' };
          const preview = action(message('chat.preview'), () => void openPreview(previewFile, url, context, preview, { direct: true }));
          entry.append(preview);
          addResource(previewFile, url, { direct: true });
        }
      }
      artifactList.append(entry);
    }
  }
  if (!artifactList.children.length) emptyList(artifactList, message('ui.no-downloadable-files-yet'));
  const focused = document.activeElement;
  resources.replaceChildren(...resourceButtons);
  resources.hidden = resourceButtons.length === 0;
  if (resourceButtons.includes(focused)) focused.focus({ preventScroll: true });
  const ledger = find('panel-runs');
  ledger.replaceChildren(...state.runs.toReversed().map((run) =>
    node('li', joinText([formatDate(run.createdAt), statuses[run.state] ?? message('chat.unknown-status')]))));
  if (!ledger.children.length) emptyList(ledger, message('chat.no-job-history-for-this-session'));
  renderDiffChoices(context);
}

function updateAttachmentCount() {
  const context = current;
  const selected = [...(context?.selected.values() ?? [])];
  const button = find('manage-attachments');
  button.hidden = !selected.length && !context?.state?.attachments.length;
  setText(button, message('chat.selected-attachments-count', { count: selected.length }));
  const key = JSON.stringify([context?.id, selected.map(({ id, revision }) => [id, revision])]);
  if (key === attachmentChipKey) return;
  attachmentChipKey = key;
  const chips = selected.map((file) => {
    const local = file.kind === 'reference';
    const url = `${context.path}/${local ? 'references' : 'attachments'}/${file.id}`;
    const preview = action('', () => void openPreview(file, url, context, preview));
    preview.className = 'composer-attachment-preview';
    setAttribute(preview, 'aria-label', message('chat.preview-name', { name: file.name }));
    preview.title = file.location ?? file.name;
    if (!local && imageExtensions.has(file.mime)) {
      const thumbnail = node('img');
      thumbnail.alt = '';
      thumbnail.loading = 'lazy';
      thumbnail.decoding = 'async';
      thumbnail.src = `${url}/preview`;
      preview.append(thumbnail);
    }
    preview.append(node('span', file.name));
    const remove = action('×', async () => {
      if (sending || uploadBusy) return;
      const next = chip.nextElementSibling ?? chip.previousElementSibling;
      const nextId = next?.dataset.attachment;
      if (context.draftUploads.has(file.id)) {
        uploadBusy = true;
        setControls();
        try {
          await request(url, { data: {} });
          context.draftUploads.delete(file.id);
          if (panelTabs.has(url)) closeTab(url);
        } catch (error) {
          if (current === context) showError(errorText(error));
          return;
        } finally {
          uploadBusy = false;
          setControls();
        }
      }
      context.selected.delete(file.id);
      if (current !== context) return;
      const checkbox = attachmentList.querySelector(`[data-attachment="${CSS.escape(file.id)}"] input`);
      if (checkbox) checkbox.checked = false;
      updateAttachmentCount();
      refresh(context);
      (attachmentChips.querySelector(`[data-attachment="${CSS.escape(nextId ?? '')}"] button:last-child`) ?? prompt).focus();
    });
    setAttribute(remove, 'aria-label', message('chat.remove-selected-attachment', { name: file.name }));
    const chip = node('li', undefined, 'composer-attachment-chip');
    chip.dataset.attachment = file.id;
    chip.dataset.kind = file.git ? 'git' : local ? 'reference' : 'upload';
    const label = file.git ? message('chat.attachment-git') : local ? message('chat.attachment-local') : message('chat.attachment-uploaded');
    chip.append(preview, node('small', label), remove);
    return chip;
  });
  attachmentChips.replaceChildren(...chips);
  attachmentChips.hidden = !chips.length;
}

function action(text, handler) {
  const button = node('button', text);
  button.type = 'button';
  button.addEventListener('click', handler);
  return button;
}

function formatFileSize(bytes) {
  const number = formatNumber(bytes);
  const withUnit = formatNumber(bytes, { style: 'unit', unit: 'byte', unitDisplay: 'long' });
  return message('chat.byte-count', { count: () => getLocale() === 'zh-TW' ? number() : withUnit() });
}

function fileType(file) {
  return file.name.includes('.') ? file.name.split('.').at(-1).toUpperCase() : file.mime;
}

async function changeReference(url, file, context, command) {
  try {
    await request(url, { data: { revision: file.revision, ...command }, signal: context.abort.signal });
    if (current !== context) return;
    if (command.action === 'remove') {
      context.selected.delete(file.id);
      updateAttachmentCount();
    }
    if (command.action !== 'open' && panelTabs.has(url)) closeTab(url);
    if (command.action !== 'open') refresh(context);
    showError();
  } catch (error) { if (current === context) showError(error); }
}

function addReferenceDetails(entry, file, url, context) {
  const preview = action(message('chat.preview'), () => void openPreview(file, url, context, preview));
  const open = action(message('references.explorer'), () => void changeReference(url, file, context, { action: 'open' }));
  const remove = action(message('chat.remove'), () => {
    if (confirm(t('chat.remove-name', { name: file.name }))) void changeReference(url, file, context, { action: 'remove' });
  });
  const actions = node('div', undefined, 'file-actions');
  actions.append(preview, open, remove);
  const advanced = node('details');
  const confirmIdentity = action(message('references.reconfirm'), () => {
    if (confirm(t('references.confirm-changed', { name: file.name }))) {
      void changeReference(url, file, context, { action: 'reconfirm' });
    }
  });
  const label = node('label', message('references.classification'));
  const select = node('select');
  select.append(optionText(message('references.unclassified'), 'unclassified'),
    optionText(message('references.public'), 'public'), optionText(message('references.confidential'), 'confidential'));
  select.value = file.ownClassification ?? file.classification;
  select.addEventListener('change', () => void changeReference(url, file, context, { action: 'classify', classification: select.value }));
  label.append(select);
  advanced.append(node('summary', message('ui.advanced')), label, confirmIdentity);
  const info = file.folder ? message('references.folder')
    : message('chat.size-type-date', { size: formatFileSize(file.bytes), type: fileType(file), date: formatDate(file.modifiedAt) });
  entry.append(node('small', info), actions, advanced);
}

function addFileDetails(entry, file, url, context, attachment = false) {
  const download = node('a', attachment ? message('chat.download') : file.name);
  download.href = url;
  download.download = file.name;
  const actions = node('div', undefined, 'file-actions');
  const hash = action(file.sha256.slice(0, 12), async () => {
    try {
      await navigator.clipboard.writeText(file.sha256);
      setText(find('file-status'), message('chat.file-checksum-copied'));
    } catch { setText(find('file-status'), message('chat.could-not-copy-the-file-checksum-try')); }
  });
  setAttribute(hash, 'aria-label', message('chat.copy-sha-256-for-name', { name: file.name }));
  setAttribute(hash, 'title', file.sha256);
  if (!attachment) entry.append(download);
  entry.append(node('small', message('chat.size-type-date', { size: formatFileSize(file.bytes), type: fileType(file), date: formatDate(file.createdAt) })));
  const open = action(message('chat.preview'), () => void openPreview(file, url, context, open));
  setAttribute(open, 'aria-label', message('chat.preview-name', { name: file.name }));
  actions.append(open);
  if (attachment) actions.append(download, action(message('chat.remove'), async () => {
    if (!confirm(t('chat.remove-name', { name: file.name }))) return;
    try {
      await request(url, { data: {}, signal: context.abort.signal });
      if (current !== context) return;
      context.selected.delete(file.id);
      updateAttachmentCount();
      if (panelTabs.has(url)) closeTab(url);
      refresh(context);
    } catch (error) {
      if (current === context) showError(new LocalizedError(error.status === 409 ? message('chat.wait-for-this-turn-to-finish-before') : message('chat.could-not-remove-the-attachment-try-again')));
    }
  }));
  const advanced = node('details');
  advanced.append(node('summary', message('ui.advanced')), hash);
  entry.append(actions, advanced);
}

async function previewResponse(url, signal) {
  const response = await fetch(`${url}/preview`, { signal });
  if (!response.ok) throw new LocalizedError(message('chat.could-not-load-the-preview'));
  return response;
}

async function openPreview(file, url, context, opener, { plainText = false, direct = false } = {}) {
  if (panelTabs.has(url)) {
    showTab(url, opener);
    return;
  }
  if (file.kind === 'reference') return openReferencePreview(file, url, context, opener);
  const abort = new AbortController();
  let objectURL;
  const panel = node('div');
  find('file-preview').append(panel);
  const body = node('div', undefined, 'preview-body');
  const title = node('h2', file.name);
  const actions = node('div', undefined, 'file-actions');
  const download = node('a', message('chat.download'));
  download.href = url;
  download.download = file.name;
  const source = direct ? url : `${url}/preview`;
  const pdf = file.mime === 'application/pdf';
  const html = htmlFile(file.name);
  if (html) actions.append(standaloneHTML(source));
  else if (!pdf && (direct || !officeFile(file.name))) {
    const browser = node('a', message('chat.open-in-browser'));
    browser.href = `${url}/preview`;
    browser.target = '_blank';
    browser.rel = 'noopener noreferrer';
    actions.append(browser);
  }
  actions.append(download);
  panel.append(title);
  if (file.bytes !== undefined) panel.append(node('small', file.createdAt === undefined ? formatFileSize(file.bytes)
    : message('chat.type-size-date', { type: fileType(file), size: formatFileSize(file.bytes), date: formatDate(file.createdAt) })));
  panel.append(actions, body);
  addTab(url, file.name, panel, () => {
    abort.abort();
    if (objectURL) URL.revokeObjectURL(objectURL);
    panel.remove();
  });
  showTab(url, opener);
  setText(body, message('chat.loading-preview'));
  const signal = AbortSignal.any([abort.signal, context.abort.signal]);
  try {
    if (pdf || html) {
      await renderDocument(file, body, source, signal);
      return;
    }
    if (!direct && officeFile(file.name)) {
      setText(body, message('office.loading'));
      const result = await request(`${url}/render`, { data: {}, signal });
      if (!abort.signal.aborted && current === context) await renderOffice(body, result, signal);
      return;
    }
    const result = await previewResponse(url, signal);
    const data = file.mime.startsWith('image/') ? await result.blob() : await result.text();
    if (abort.signal.aborted || current !== context) return;
    body.replaceChildren();
    const extension = file.name.split('.').at(-1).toLowerCase();
    if (plainText && extension !== 'md' && extension !== 'csv') body.append(node('pre', data));
    else if (data instanceof Blob) {
      if (!imageExtensions.has(data.type) || data.size > 20 * 1024 * 1024) throw new Error();
      const image = node('img');
      image.alt = file.name;
      objectURL = URL.createObjectURL(data);
      image.src = objectURL;
      body.append(image);
    } else if (extension === 'csv' || extension === 'xlsx') {
      renderSheets(body, readSheets(data, extension === 'xlsx'));
    } else if (extension === 'md') {
      appendMarkdown(body, data, sessionButton);
      bindReaderLinks(body, openFeaturePreview);
    }
    else body.append(node('pre', data));
  } catch {
    if (!abort.signal.aborted && current === context) setText(body, message('chat.could-not-preview-this-file-download-it'));
  }
}

async function renderDocument(file, body, source, signal) {
  const response = await request(source, { signal, raw: true });
  if (htmlFile(file.name)) return renderHTML(body, response, file.name, signal);
  const [{ renderPDF }, bytes] = await Promise.all([import('./pdf-preview.js'), response.arrayBuffer()]);
  return renderPDF(body, bytes, signal);
}

async function openReferencePreview(file, url, context, opener) {
  const abort = new AbortController();
  const panel = node('div');
  const body = node('div', message('chat.loading-preview'), 'preview-body');
  const inlineDocument = !file.folder && (file.mime === 'application/pdf' || htmlFile(file.name));
  const office = !file.folder && officeFile(file.name);
  panel.append(node('h2', file.name));
  if (office) {
    const actions = node('div', undefined, 'file-actions');
    actions.append(action(message('references.explorer'), () => void changeReference(url, file, context, { action: 'open' })));
    panel.append(actions);
  }
  if (inlineDocument) {
    const actions = node('div', undefined, 'file-actions');
    if (htmlFile(file.name)) actions.append(standaloneHTML(url + '/document'));
    const download = node('a', message('chat.download'));
    download.href = url + '/document';
    download.download = file.name;
    actions.append(download);
    panel.append(actions);
  }
  panel.append(body);
  find('file-preview').append(panel);
  addTab(url, file.name, panel, () => { abort.abort(); panel.remove(); });
  showTab(url, opener);
  const signal = AbortSignal.any([abort.signal, context.abort.signal]);
  try {
    if (inlineDocument) {
      await renderDocument(file, body, url + '/document', signal);
      return;
    }
    if (office) {
      setText(body, message('office.loading'));
      const result = await request(url + '/render', { data: {}, signal });
      if (!abort.signal.aborted && current === context) await renderOffice(body, result, signal);
      return;
    }
    const preview = await request(url + '/preview', { signal });
    if (abort.signal.aborted || current !== context) return;
    body.replaceChildren();
    if (preview.entries) {
      const list = node('ul');
      for (const entry of preview.entries) list.append(node('li', entry.name + (entry.kind === 'folder' ? '/' : '')));
      if (list.children.length) body.append(list);
      else body.append(node('p', message('references.empty-folder')));
    } else body.append(node('pre', preview.text));
    if (preview.next !== null || preview.pages > 1) body.append(node('small', message('references.first-chunk')));
  } catch (error) {
    if (!abort.signal.aborted && current === context) {
      setText(body, errorText(error));
      if (error.detail?.code === 'reference-changed') body.append(action(message('references.reconfirm'), () => {
        if (confirm(t('references.confirm-changed', { name: file.name }))) {
          void changeReference(url, file, context, { action: 'reconfirm' });
        }
      }));
    }
  }
}

function readCSV(source) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let index = 0; index < source.length; index++) {
    const char = source[index];
    if (char === '"') {
      if (quoted && source[index + 1] === '"') { field += '"'; index++; }
      else if (quoted || !field) quoted = !quoted;
      else field += char;
    } else if (!quoted && char === ',') {
      row.push(field);
      field = '';
    } else if (!quoted && (char === '\n' || char === '\r')) {
      if (char === '\r' && source[index + 1] === '\n') index++;
      rows.push([...row, field]);
      row = [];
      field = '';
    } else field += char;
  }
  if (row.length || field) rows.push([...row, field]);
  return rows;
}

function readSheets(source, workbook) {
  const rows = readCSV(source);
  if (!workbook) return new Map([['CSV', rows]]);
  const sheets = new Map();
  let sheet;
  for (const [label, ...cells] of rows) {
    if (label === 'Sheet') {
      sheet = [];
      sheets.set(cells[0], sheet);
    } else if (sheet && /^Row [1-9]\d*$/.test(label)) {
      sheet[Number(label.slice(4)) - 1] = cells;
    }
  }
  return sheets;
}

function renderSheets(target, sheets, before = new Map(), lines = false) {
  const select = node('select');
  setAttribute(select, 'aria-label', message('chat.worksheet'));
  select.hidden = sheets.size === 1 && (lines || sheets.has('CSV')) && before.size <= 1;
  for (const name of new Set([...sheets.keys(), ...before.keys()])) {
    const option = optionText(lines ? message('chat.text') : name, name);
    option.toggleAttribute('data-ui-content', !lines);
    select.append(option);
  }
  const content = node('div');
  target.append(select, content);
  function renderSheet() {
    const rows = sheets.get(select.value) ?? [];
    const prior = before.get(select.value) ?? [];
    const diff = before.size > 0;
    const length = Math.max(rows.length, prior.length);
    const table = node('table');
    const scroller = node('div', undefined, 'table-scroll');
    scroller.tabIndex = 0;
    setAttribute(scroller, 'aria-label', lines ? message('chat.text-change-comparison') : message('chat.table-contents'));
    scroller.append(table);
    const tbody = table.createTBody();
    let index = 0;
    let changes = 0;
    for (let row = 0; diff && row < length; row++) {
      const old = prior[row] ?? [];
      const next = rows[row] ?? [];
      for (let cell = 0; cell < Math.max(old.length, next.length); cell++) {
        if ((old[cell] ?? '') !== (next[cell] ?? '')) changes++;
      }
    }
    const more = action(message('chat.show-more'), appendRows);
    function appendRows() {
      const end = Math.min(index + 200, length);
      for (; index < end; index++) {
        const tr = tbody.insertRow();
        const beforeRow = prior[index] ?? [];
        const afterRow = rows[index] ?? [];
        const header = node('th', String(index + 1));
        header.scope = 'row';
        tr.append(header);
        for (let cell = 0; cell < Math.min(100, Math.max(beforeRow.length, afterRow.length)); cell++) {
          const old = beforeRow[cell] ?? '';
          const next = afterRow[cell] ?? '';
          const td = tr.insertCell();
          if (diff && old !== next) {
            td.className = 'changed-cell';
            td.append(node('del', old || message('chat.blank')), node('ins', next || message('chat.blank')));
          } else setText(td, next);
        }
      }
      more.hidden = index >= length;
    }
    content.replaceChildren();
    if (diff) content.append(node('p', lines ? message('chat.changed-rows-count', { count: changes }) : message('chat.changed-cells-on-this-worksheet-count', { count: changes })));
    if (rows.some((row) => row.length > 100)) content.append(node('p', message('chat.the-preview-shows-the-first-100-columns')));
    content.append(scroller, more);
    appendRows();
  }
  select.addEventListener('change', renderSheet);
  renderSheet();
}

function renderDiffChoices(context) {
  const target = find('panel-diff');
  const runs = context.state.runs.filter((run) => run.artifact);
  const key = runs.map((run) => run.id).join(',');
  if (context.diffKey === key) return;
  context.diffKey = key;
  target.replaceChildren();
  const earlier = new Map();
  const pairs = [];
  for (const run of runs) {
    const prior = earlier.get(run.artifact.name);
    if (prior) pairs.unshift([prior, run]);
    earlier.set(run.artifact.name, run);
  }
  if (!pairs.length) {
    target.append(node('p', message('chat.this-session-has-no-file-versions-to')));
    return;
  }
  const choice = node('select');
  setAttribute(choice, 'aria-label', message('chat.file-versions'));
  for (const [index, [, run]] of pairs.entries()) {
    choice.append(optionText(message('chat.name-version-version', { name: run.artifact.name, version: pairs.length - index + 1 }), String(index)));
  }
  const body = node('div', undefined, 'preview-body');
  let controller;
  async function compare() {
    controller?.abort();
    const abort = new AbortController();
    controller = abort;
    const [prior, run] = pairs[Number(choice.value)];
    setText(body, message('chat.comparing-versions'));
    try {
      const signal = AbortSignal.any([abort.signal, context.abort.signal]);
      const [before, after] = await Promise.all([prior, run].map(async ({ id }) =>
        (await previewResponse(`${context.path}/artifacts/${id}`, signal)).text()));
      if (signal.aborted || !body.isConnected) return;
      body.replaceChildren(node('small', message('chat.before-date', { date: formatDate(prior.createdAt) })),
        node('small', message('chat.after-date', { date: formatDate(run.createdAt) })));
      if (/\.xlsx$/i.test(run.artifact.name)) renderSheets(body, readSheets(after, true), readSheets(before, true));
      else renderSheets(body, new Map([['text', after.split(/\r?\n/).map((line) => [line])]]),
        new Map([['text', before.split(/\r?\n/).map((line) => [line])]]), true);
    } catch {
      if (!abort.signal.aborted) setText(body, message('chat.could-not-compare-these-versions-select-the'));
    }
  }
  target.append(choice, action(message('chat.compare-versions'), () => void compare()), body);
}

function updateProgress() {
  if (stopped) return;
  if (arriving) {
    const text = joinText([arriving.fresh ? message('chat.creating-conversation') : message('chat.loading-session'),
      arriving.held === 'command' ? message('chat.command-waits-for-conversation')
        : arriving.held && message('chat.message-waits-for-conversation')].filter(Boolean));
    if (progress.textContent !== resolveText(text)) setText(progress, text);
    progressWriter.hidden = true;
    return;
  }
  if (!current) return;
  const latest = current.state?.runs.at(-1);
  const startedAt = current.pendingAt ?? (activeStates.has(latest?.state) ? latest.createdAt : undefined);
  const elapsed = startedAt ? Math.max(0, Math.floor((Date.now() - startedAt) / 1000)) : undefined;
  const blocker = latest?.queued === 'project' && latest.projectBlocker;
  const label = latest?.queued && activeStates.has(latest.state)
    ? ({ project: projectWriterStatus(blocker, message('chat.queued-project')),
    model: message('chat.queued-model'), pool: message('chat.queued-pool') })[latest.queued]
    : current.pendingAt || latest?.state === 'running' ? message('chat.generating-a-reply') : statuses[latest?.state];
  const text = elapsed === undefined ? (label ?? message('chat.waiting-for-a-message')) : message('chat.status-elapsed-seconds-s', { status: label, seconds: elapsed });
  if (progress.textContent !== resolveText(text)) setText(progress, text);
  progressWriter.hidden = !(blocker?.jobId || blocker?.kind === 'terminal' || blocker?.session);
  if (!progressWriter.hidden) setText(progressWriter, blocker.jobId ? stopWriterLabel(blocker) :
    blocker.kind === 'terminal' ? message('chat.open-blocking-terminal') : message('chat.open-blocking-job'));
}
progressWriter.addEventListener('click', async () => {
  const blocker = current?.state?.runs.at(-1)?.projectBlocker;
  try {
    if (blocker?.jobId) {
      await stopProjectWriter(blocker);
    } else if (blocker?.kind === 'terminal') {
      if (sessionAgent(current?.id)?.id !== blocker.project) await openProjectChat(blocker.project);
      if (sessionAgent(current?.id)?.id === blocker.project) await projectTerminal.reveal(blocker.id);
    } else if (blocker?.session) await openRoutedSession(blocker.session);
  } catch (error) { showError(error); }
});
setInterval(updateProgress, 1000);

// After OEP restarts, OpenCode can answer a moment later than OEP itself, and no event follows when it does. While a
// conversation reports OpenCode unavailable (or cannot be read), check again with a growing delay so the notice
// clears as soon as OpenCode is back.
function recheckLater(context) {
  if (context.recheck || context !== current || stopped) return;
  context.recheckDelay = Math.min((context.recheckDelay ?? 1000) * 2, 15_000);
  context.recheck = setTimeout(() => {
    context.recheck = undefined;
    refresh(context);
  }, context.recheckDelay);
}

function refresh(context) {
  if (context !== current || stopped) return;
  if (context.refreshing) { context.dirty = true; return; }
  if (context.timer) return;
  context.timer = setTimeout(async () => {
    context.timer = undefined;
    context.refreshing = true;
    try {
      const annotationVersion = context.annotationVersion;
      const selected = new Map(context.selected);
      const state = await request(`${context.path}/state`, { signal: context.abort.signal });
      if (current !== context || stopped) return;
      if (context.annotationVersion !== annotationVersion) state.annotations = context.state.annotations;
      const files = new Map(state.attachments.map((file) => [file.id, file]));
      for (const [id, file] of context.selected) {
        if (files.has(id)) context.selected.set(id, files.get(id));
        // Keep selections made while this request was in flight.
        else if (selected.get(id) === file) context.selected.delete(id);
      }
      context.state = state;
      if (context.restoreRecall) {
        context.restoreRecall = false;
        for (const id of context.recall.composer.attachments) if (files.has(id)) context.selected.set(id, files.get(id));
        if (context.recall.pending) void finishRecall(context);
      } else if (context.recallRetry && context.recall?.pending && !context.rerouting) {
        const item = state.routed?.find(({ id }) => id === context.recall.pending.id);
        if (item?.state !== 'pending' || item?.revision !== context.recall.pending.revision) void finishRecall(context);
      }
      render(context);
    } catch (error) {
      if (current === context && !stopped) {
        showError(error);
        if (!(error instanceof RequestError) || error.status >= 500 || error.detail?.code === 'session-unavailable') recheckLater(context);
      }
    } finally {
      context.refreshing = false;
      if (context.dirty) { context.dirty = false; refresh(context); }
    }
  }, 150);
}

const rightPanel = find('chat-files');
const panelToggle = find('toggle-files');
const topMenu = find('top-menu');
const menuTrigger = find('top-menu-trigger');
const menuLocale = find('menu-locale');
const localePickers = [menuLocale, find('settings-locale')];
let focusBeforeTopMenu;
topMenu.addEventListener('focusin', ({ relatedTarget }) => {
  if (relatedTarget && !topMenu.contains(relatedTarget)) focusBeforeTopMenu = relatedTarget;
});
for (const picker of localePickers) {
  picker.value = getLocale();
  picker.addEventListener('change', () => {
    setLocale(picker.value);
    for (const entry of localePickers) entry.value = getLocale();
    if (picker !== menuLocale) return;
    const restore = topMenu.contains(document.activeElement);
    topMenu.open = false;
    if (restore) (visibleOpener(focusBeforeTopMenu) || menuTrigger).focus({ preventScroll: true });
  });
}

const panelNarrow = matchMedia('(max-width: 900px)');
const panelSplitter = find('panel-splitter');
const panelShell = panelSplitter.parentElement;
const panelStyles = getComputedStyle(panelShell);
const minPanelWidth = parseFloat(panelStyles.getPropertyValue('--side-panel-min-width'));
const defaultPanelWidth = parseFloat(panelStyles.getPropertyValue('--side-panel-width'));
const reservedPanelWidth = ['--work-area-min-width', '--panel-splitter-width']
  .reduce((total, name) => total + parseFloat(panelStyles.getPropertyValue(name)), 0);
const panelWidthKey = 'oep.sidePanelWidth';
const panelWidthStep = 24;
let preferredPanelWidth = defaultPanelWidth;
let panelWidth;
let maxPanelWidth;
let panelDrag;
try {
  const storedWidth = Number(localStorage.getItem(panelWidthKey));
  if (Number.isSafeInteger(storedWidth) && storedWidth >= minPanelWidth) preferredPanelWidth = storedWidth;
} catch { /* Storage can be unavailable in the browser. */ }

function clampPanelWidth(width) {
  return Math.max(minPanelWidth, Math.min(maxPanelWidth, width));
}

function updatePanelWidth() {
  const navigationWidth = parseFloat(panelStyles.getPropertyValue('--navigation-width'));
  maxPanelWidth = Math.max(minPanelWidth, Math.floor(panelShell.clientWidth - navigationWidth - reservedPanelWidth));
  panelWidth = clampPanelWidth(preferredPanelWidth);
  panelSplitter.setAttribute('aria-valuemax', String(maxPanelWidth));
  panelSplitter.setAttribute('aria-valuenow', String(panelWidth));
}

function setPanelWidth(width) {
  preferredPanelWidth = width;
  panelShell.style.setProperty('--side-panel-width', `${width}px`);
  updatePanelWidth();
}

function savePanelWidth() {
  try { localStorage.setItem(panelWidthKey, String(preferredPanelWidth)); }
  catch { /* The chosen width still applies on this page. */ }
}

panelSplitter.setAttribute('aria-valuemin', String(minPanelWidth));
setPanelWidth(preferredPanelWidth);
new ResizeObserver(updatePanelWidth).observe(panelShell);

panelSplitter.addEventListener('pointerdown', (event) => {
  if (!event.isPrimary || event.button !== 0 || panelDrag) return;
  event.preventDefault();
  panelSplitter.focus({ preventScroll: true });
  panelSplitter.setPointerCapture(event.pointerId);
  panelDrag = { id: event.pointerId, x: event.clientX, width: panelWidth, preferred: preferredPanelWidth };
});
window.addEventListener('pointermove', (event) => {
  if (panelSplitter.hidden || panelDrag?.id !== event.pointerId) return;
  const width = clampPanelWidth(Math.round(panelDrag.width + panelDrag.x - event.clientX));
  if (width !== panelWidth) setPanelWidth(width);
});

function finishPanelDrag(event) {
  if (panelDrag?.id !== event.pointerId) return;
  if (panelDrag.preferred !== preferredPanelWidth) savePanelWidth();
  panelDrag = undefined;
}

window.addEventListener('pointerup', finishPanelDrag);
window.addEventListener('pointercancel', finishPanelDrag);
panelSplitter.addEventListener('lostpointercapture', finishPanelDrag);
panelSplitter.addEventListener('dblclick', () => {
  setPanelWidth(defaultPanelWidth);
  savePanelWidth();
});
panelSplitter.addEventListener('keydown', (event) => {
  const widths = { ArrowLeft: panelWidth + panelWidthStep, ArrowRight: panelWidth - panelWidthStep, Home: minPanelWidth, End: maxPanelWidth };
  if (!Object.hasOwn(widths, event.key)) return;
  event.preventDefault();
  setPanelWidth(clampPanelWidth(widths[event.key]));
  savePanelWidth();
});

const panelTabs = new Map();
const projectFileTabs = new Map();
const projectFileTab = key => key === 'project-explorer' || key.startsWith('project-file:');
let projectExplorerEvents;
const panelSections = { files: message('ui.files'), work: message('ui.work'), diff: message('ui.change-comparison'), notes: message('ui.notes') };
const closeFiles = find('close-files');
const panelTabStrip = find('panel-tabs');
let activeTab;
let panelOpener;
let nextPreview = 0;

function addTab(key, title, panel, dispose) {
  const item = node('div', undefined, 'panel-tab');
  item.setAttribute('role', 'presentation');
  const button = action(title, () => showTab(key));
  button.toggleAttribute('data-ui-content', typeof title === 'string');
  const id = panel.id ? panel.id.slice('panel-'.length) : `preview-${++nextPreview}`;
  button.id = `tab-${id}`;
  panel.id ||= `panel-${id}`;
  panel.tabIndex = 0;
  panel.setAttribute('role', 'tabpanel');
  panel.setAttribute('aria-labelledby', button.id);
  button.setAttribute('role', 'tab');
  button.setAttribute('aria-controls', panel.id);
  const close = action('×', () => closeTab(key));
  close.className = 'close-tab';
  setAttribute(close, 'aria-label', message('chat.close-title-tab', { title }));
  item.append(button, close);
  panelTabStrip.append(item);
  panelTabs.set(key, { button, item, panel, dispose });
  button.addEventListener('keydown', (event) => {
    const keys = [...panelTabs.keys()];
    const index = keys.indexOf(key);
    const target = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: keys.length - 1 }[event.key];
    if (event.key === 'Delete') {
      event.preventDefault();
      closeTab(key);
    } else if (target !== undefined) {
      event.preventDefault();
      showTab(keys[(target + keys.length) % keys.length]);
    }
  });
}

function updatePanelLayout() {
  projectFilesToggle.setAttribute('aria-pressed', String(panelTabs.has('project-explorer')));
  const cards = !rightPanel.hidden && activeTab?.startsWith('review-bi-');
  rightPanel.closest('.shell').classList.toggle('card-review-open', Boolean(cards));
  const overlay = !rightPanel.hidden && panelNarrow.matches && !cards;
  const splitterHadFocus = document.activeElement === panelSplitter;
  panelSplitter.hidden = rightPanel.hidden || panelNarrow.matches;
  if (!panelSplitter.hidden) updatePanelWidth();
  document.querySelector('.navigation').inert = find('work-area').inert = overlay;
  rightPanel.setAttribute('role', overlay ? 'dialog' : 'complementary');
  if (overlay) rightPanel.setAttribute('aria-modal', 'true');
  else rightPanel.removeAttribute('aria-modal');
  const iconOnly = !cards && !panelNarrow.matches;
  const closeLabel = cards ? message('review.card-back') : iconOnly ? message('ui.close-details') :
    find('chat-view').hidden ? message('chat.back-to-page') : message('ui.back-to-chat');
  closeFiles.classList.toggle('panel-close-icon', iconOnly);
  setText(closeFiles, iconOnly ? '×' : closeLabel);
  setAttribute(closeFiles, 'aria-label', closeLabel);
  if (overlay && splitterHadFocus) panelTabs.get(activeTab)?.button.focus({ preventScroll: true });
}

function showTab(key, opener) {
  const target = panelTabs.get(key);
  if (opener) {
    target.opener = opener;
    if (!rightPanel.contains(opener)) {
      panelOpener = opener;
      target.externalOpener = opener;
    } else target.externalOpener = panelTabs.get(activeTab)?.externalOpener ?? panelOpener;
  }
  activeTab = key;
  for (const [id, { button, panel }] of panelTabs) {
    const active = id === key;
    button.setAttribute('aria-selected', String(active));
    button.tabIndex = active ? 0 : -1;
    panel.hidden = !active;
  }
  rightPanel.hidden = false;
  panelToggle.setAttribute('aria-expanded', 'true');
  updatePanelLayout();
  target.button.focus({ preventScroll: true });
  const strip = panelTabStrip.getBoundingClientRect();
  const tab = target.item.getBoundingClientRect();
  if (tab.left < strip.left) panelTabStrip.scrollLeft += tab.left - strip.left;
  else if (tab.right > strip.right) panelTabStrip.scrollLeft += tab.right - strip.right;
  target.preview?.onActivate?.();
  if (key === 'work') void loadJobSummary();
}

function openSection(key, opener) {
  if (!panelTabs.has(key)) addTab(key, panelSections[key], find(`panel-${key}`));
  showTab(key, opener);
}

function openFeaturePreview(key, title, opener, onClose) {
  if (panelTabs.has(key)) {
    showTab(key, opener);
    return panelTabs.get(key).preview;
  }
  const abort = new AbortController();
  const panel = node('div', undefined, 'knowledge feature-preview');
  if (projectFileTab(key)) panel.classList.add('project-view');
  const heading = node('h2', title);
  heading.toggleAttribute('data-ui-content', typeof title === 'string');
  const body = node('div', undefined, 'preview-body');
  panel.append(heading, body);
  find('file-preview').append(panel);
  addTab(key, title, panel, () => {
    abort.abort();
    onClose?.();
    panel.remove();
  });
  const tab = panelTabs.get(key);
  const preview = {
    body,
    heading,
    signal: abort.signal,
    close: () => closeTab(key),
    isActive: () => activeTab === key,
    setTitle(value) {
      for (const element of [heading, tab.button]) {
        setText(element, value);
        element.toggleAttribute('data-ui-content', typeof value === 'string');
      }
      setAttribute(tab.item.querySelector('.close-tab'), 'aria-label', message('chat.close-title-tab', { title: value }));
    },
  };
  tab.preview = preview;
  showTab(key, opener);
  return preview;
}

function removeTab(key) {
  const { item, panel, dispose } = panelTabs.get(key);
  panel.hidden = true;
  item.remove();
  dispose?.();
  panelTabs.delete(key);
  if (projectFileTab(key) && ![...panelTabs.keys()].some(projectFileTab)) projectExplorerEvents?.abort();
}

function visibleOpener(opener) {
  if (opener?.isConnected && opener.getClientRects().length && !opener.closest('[inert]') &&
      !opener.closest('details:not([open]) :not(summary, summary *)')) return opener;
  if (opener?.dataset.featureFocus) {
    const matches = document.querySelectorAll(`[data-feature-focus="${CSS.escape(opener.dataset.featureFocus)}"]`);
    return [...matches].find((item) => item.getClientRects().length && !item.closest('[hidden], [inert]') &&
      !item.closest('details:not([open]) :not(summary, summary *)'));
  }
}

function closeTab(key) {
  const keys = [...panelTabs.keys()];
  const index = keys.indexOf(key);
  if (keys.length === 1) {
    closePanel();
    return;
  }
  if (key === agentSettingsTab && !agentEditor.leave() || panelTabs.get(key).preview?.canClose?.() === false) return;
  const { opener } = panelTabs.get(key);
  removeTab(key);
  const parent = [...panelTabs].find(([id, tab]) => opener && tab.panel.contains(opener) ||
    id === 'project-explorer' && key.startsWith('project-file:'));
  showTab(activeTab === key ? parent?.[0] ?? keys[index + 1] ?? keys[index - 1] : activeTab);
  if (parent?.[0] === activeTab) visibleOpener(opener)?.focus({ preventScroll: true });
}

function closePanel(restoreFocus = true) {
  if (restoreFocus && panelTabs.has(agentSettingsTab) && !agentEditor.leave()) return false;
  if ([...panelTabs.values()].some(({ preview }) => preview?.canClose?.() === false)) return false;
  const tab = panelTabs.get(activeTab);
  const opener = tab?.preview ? tab.externalOpener ?? panelOpener : panelOpener;
  for (const key of panelTabs.keys()) removeTab(key);
  rightPanel.hidden = true;
  panelToggle.setAttribute('aria-expanded', 'false');
  updatePanelLayout();
  if (restoreFocus) {
    const page = tab?.preview && find('work-area').querySelector('.knowledge:not([hidden]) h1');
    const target = visibleOpener(opener) || page || menuTrigger;
    target.focus({ preventScroll: true });
  }
  panelOpener = undefined;
  activeTab = undefined;
  return true;
}

let explorerScope;
function closeProjectFiles(restoreFocus) {
  const keys = [...panelTabs.keys()].filter(projectFileTab);
  if (!keys.length) return;
  if (keys.length === panelTabs.size) {
    closePanel(false);
    if (restoreFocus) projectFilesToggle.focus();
    return;
  }
  for (const key of keys) removeTab(key);
  if (keys.includes(activeTab)) showTab([...panelTabs.keys()].at(-1));
  else updatePanelLayout();
}

function syncProjectControls(assistant) {
  const eligible = !stopped && assistant?.state === 'active' && assistant.role === 'specialist' && assistant.projectFolder;
  projectTerminal.update(eligible ? assistant : undefined, assistantEntries);
  projectPanel.update(eligible && !chatView.hidden ? assistant : undefined);
  const scope = eligible ? assistant.id + ':' + assistant.projectFolder.revision : undefined;
  if (scope !== explorerScope) closeProjectFiles(false);
  explorerScope = scope;
  projectFilesToggle.hidden = !scope;
  for (const button of find('project-rail-list').querySelectorAll('.project-rail-open')) {
    if (eligible && button.parentElement.dataset.projectAgent === assistant.id) button.setAttribute('aria-current', 'true');
    else button.removeAttribute('aria-current');
  }
}

projectFilesToggle.addEventListener('click', () => {
  if (panelTabs.has('project-explorer')) {
    closeProjectFiles(true);
    return;
  }
  if (!explorerScope) return;
  const entry = sessionAgent(current?.id);
  projectExplorerEvents?.abort();
  projectExplorerEvents = new AbortController();
  const preview = openFeaturePreview('project-explorer', message('project.files'), projectFilesToggle);
  preview.refresh = openProjectExplorer(preview, entry, openFeaturePreview, projectFileTabs, projectExplorerEvents.signal);
});

for (const [key, id] of [['files', 'toggle-files'], ['work', 'open-work'], ['diff', 'open-diff'], ['notes', 'open-notes']]) {
  find(id).addEventListener('click', () => {
    topMenu.open = false;
    openSection(key, menuTrigger);
  });
}
find('manage-attachments').addEventListener('click', (event) => openSection('files', event.currentTarget));
document.addEventListener('click', (event) => {
  if (!topMenu.contains(event.target)) topMenu.open = false;
});
closeFiles.addEventListener('click', () => closePanel());
find('panel-jobs-link').addEventListener('click', event => {
  if (!closePanel(false)) event.stopImmediatePropagation();
}, { capture: true });
panelNarrow.addEventListener('change', updatePanelLayout);
rightPanel.addEventListener('keydown', (event) => {
  if (event.key !== 'Tab' || rightPanel.getAttribute('aria-modal') !== 'true') return;
  const candidates = rightPanel.querySelectorAll('button, a[href], input, select, textarea, summary, [tabindex]');
  const stops = [...candidates].filter((element) => element.tabIndex >= 0 && !element.disabled && visibleOpener(element));
  const first = stops[0];
  const last = stops.at(-1);
  if (event.shiftKey ? document.activeElement === first : document.activeElement === last) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  }
});
document.addEventListener('keydown', (event) => {
  const disclosure = event.target.closest?.('details:is(#top-menu, .feature-more, #shortcuts)[open]');
  if (event.key === 'Escape' && !composing(event) && !event.defaultPrevented && disclosure) {
    event.preventDefault();
    disclosure.open = false;
    disclosure.querySelector('summary').focus();
  }
});
document.addEventListener('keydown', (event) => {
  if (event.defaultPrevented || event.key !== 'Escape' || rightPanel.hidden || event.target.closest?.('dialog[open]')) return;
  event.preventDefault();
  closePanel();
});

function select(id) {
  sessionPicker.close();
  if (!closePanel(false)) return;
  clearKeptNote();
  // Opening another conversation gives up one that is still being created or loaded; nothing typed is lost.
  leaveArrival();
  voice.cancel();
  find('project-read').open = false;
  setAttachMenu(false);
  if (current) saveRecallComposer(current);
  if (current) drafts.set(current.id, { text: prompt.value, route: sendMode.value, workbook: current.draftWorkbook });
  current?.events.close();
  current?.abort.abort();
  find('chat-browser-handoff').replaceChildren();
  void attention?.visit('session:' + id);
  const session = knownSessions.get(id);
  const scope = sessionScopes.get(id);
  current = undefined;
  updateAttachmentCount();
  find('file-status').textContent = '';
  renderNotes(null);
  renderReply();
  updateTopAgent(id);
  find('chat-resources').replaceChildren();
  find('chat-resources').hidden = true;
  find('panel-runs').replaceChildren();
  find('panel-diff').replaceChildren();
  jump.hidden = true;
  transcriptNavigation.reset();
  if (!session) {
    localStorage.removeItem('oep.activeSession');
    updateSessionAlias();
    setText(sessionTitle, message('ui.chat'));
    progress.textContent = '';
    progressWriter.hidden = true;
    messages.replaceChildren(node('p', message('ui.select-or-create-a-session-to-start'), 'empty'));
    attachmentList.replaceChildren();
    emptyList(artifactList, message('ui.no-downloadable-files-yet'));
    emptyList(activityList, message('chat.no-jobs-in-progress'));
    uploadStatus.textContent = '';
    prompt.value = '';
    showError();
    setControls();
    renderSessions();
    return;
  }
  if (scope.agentId === 'main') {
    project = session.project;
    localStorage.setItem('oep.activeProject', project);
    localStorage.setItem(`oep.activeSession.${project}`, id);
  }
  localStorage.setItem('oep.activeSession', id);
  collapsedGroups.delete(scope.workspaceId);
  setText(sessionTitle, sessionLabel(session));
  const recall = readRecall(id);
  const draft = recall?.composer ?? drafts.get(id);
  if (recall) {
    drafts.set(id, draft);
    if (draft.reply) replies.set(id, draft.reply);
    else replies.delete(id);
  }
  prompt.value = draft?.text ?? '';
  sendMode.value = draft?.route ?? '';
  messages.replaceChildren(node('p', message('chat.loading-session'), 'empty'));
  attachmentList.replaceChildren();
  emptyList(artifactList, message('ui.no-downloadable-files-yet'));
  emptyList(activityList, message('chat.no-jobs-in-progress'));
  uploadStatus.textContent = '';
  showError();
  if (!selections.has(id)) selections.set(id, new Map());
  if (!draftUploads.has(id)) draftUploads.set(id, new Set());
  const path = sessionPath(id);
  const events = new EventSource(`${path}/events`);
  const context = { id, path, abort: new AbortController(), events, selected: selections.get(id), draftUploads: draftUploads.get(id) };
  current = context;
  context.draftWorkbook = draft?.workbook;
  context.recall = recall;
  context.restoreRecall = Boolean(recall);
  updateAttachmentCount();
  updateProjectRead();
  renderReply();
  find('session-model-status').textContent = '';
  updateSessionAlias();
  renderSessions();
  events.onopen = () => {
    if (current !== context || stopped) return;
    setText(connection, message('chat.connected'));
    delegationResults.updateOpen(context);
    refresh(context);
  };
  events.onerror = () => {
    if (current !== context || stopped) return;
    setText(connection, message('chat.reconnecting'));
    refresh(context);
  };
  events.addEventListener('activity', (event) => {
    if (current !== context || stopped) return;
    const detail = JSON.parse(event.data);
    if (detail.kind === 'delegation') delegationResults.updateOpen(context);
    if (detail.kind === 'tool-completed' && ['write', 'edit'].includes(detail.tool)) {
      panelTabs.get('project-explorer')?.preview.refresh();
    }
    if (eventLabels[detail.kind]) {
      if (activityList.firstElementChild?.classList.contains('empty')) activityList.replaceChildren();
      activityList.prepend(node('li', joinText([eventLabels[detail.kind], detail.tool])));
      while (activityList.children.length > 8) activityList.lastElementChild.remove();
    }
    refresh(context);
  });
  refresh(context);
  setControls();
}

function addSession(session, agentId, workspaceId) {
  knownSessions.set(session.id, session);
  if (agentId) sessionScopes.set(session.id, { agentId, workspaceId });
}

function sessionButton(label, action) {
  const button = node('button', label);
  button.type = 'button';
  button.disabled = stopped || projectBusy;
  button.addEventListener('click', action);
  return button;
}

const collapsedGroups = new Set();
function assistantSessions(id) {
  return [...knownSessions.values()].filter((session) => sessionScopes.get(session.id)?.agentId === id)
    .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
}
function renderSessions() {
  setText(find('session-count'), [...knownSessions.keys()].filter((id) => sessionAgent(id)?.state !== 'archived').length);
  const query = find('session-search').value.trim().toLocaleLowerCase(getLocale());
  find('clear-session-search').hidden = !find('session-search').value;
  sessions.replaceChildren();
  for (const entry of assistantEntries) {
    if (entry.state === 'archived') {
      const history = find('archived-agent-list').querySelector(`[data-agent-history="${CSS.escape(entry.id)}"]`);
      if (history) {
        history.replaceChildren(node('p', message('agents.read-only-history')));
        renderAssistantSessions(history, entry, '');
        history.append(deletedTelegramHistory(entry));
      }
      continue;
    }
    const group = node('section', undefined, 'agent-session-group');
    const heading = node('h2', undefined, 'agent-session-heading');
    heading.append(node('span', agentName(entry)));
    heading.firstElementChild.toggleAttribute('data-ui-content', typeof agentName(entry) === 'string');
    group.append(heading);
    sessions.append(group);
    renderAssistantSessions(group, entry, query);
  }
}

function deletedTelegramHistory(entry) {
  const details = node('details');
  const summary = node('summary', message('agents.telegram-history'));
  const body = node('div');
  const path = '/api/agents/' + entry.id + '/telegram-history';
  let loaded = false;
  details.className = 'deleted-telegram-history';
  details.append(summary, body);
  details.addEventListener('toggle', async () => {
    if (!details.open || loaded) return;
    loaded = true;
    setText(body, message('chat.loading-session'));
    try {
      const { sessions: history } = await request(path);
      if (!history.length) { setText(body, message('chat.no-sessions-yet')); return; }
      const list = node('ul', undefined, 'session-list');
      for (const session of history) {
        const item = node('li');
        const opener = sessionButton(session.title || formatDate(session.createdAt), async () => {
          opener.disabled = true;
          const transcript = find('telegram-history-dialog');
          const abort = new AbortController();
          try {
            setText(find('telegram-history-title'), message('agents.telegram-history'));
            setText(find('telegram-history-messages'), message('chat.loading-session'));
            transcript.showModal();
            transcript.addEventListener('close', () => { abort.abort(); opener.disabled = false; opener.focus(); }, { once: true });
            const { messages: past } = await request(path + '/' + session.id, { signal: abort.signal });
            if (abort.signal.aborted) return;
            const log = find('telegram-history-messages');
            log.replaceChildren(...past.map(({ role, text }) => {
              const article = node('article', undefined, 'message');
              const content = node('p', text);
              content.setAttribute('data-ui-content', '');
              article.append(node('strong', role === 'user' ? message('chat.you') : agentName(entry)), content);
              return article;
            }));
            if (!past.length) setText(log, message('chat.no-sessions-yet'));
          } catch (error) {
            if (!abort.signal.aborted) setText(find('telegram-history-messages'), errorText(error));
            if (!transcript.open) opener.disabled = false;
          }
        });
        item.append(opener);
        list.append(item);
      }
      body.replaceChildren(list);
    } catch (error) { loaded = false; setText(body, errorText(error)); }
  });
  return details;
}

function renderAssistantSessions(group, entry, query) {
    const workspace = entry.workspaces.find(({ isDefault }) => isDefault);
    if (!workspace) return;
    const section = node('section', undefined, 'project');
    const heading = node('h2', '', 'project-heading');
    const expanded = Boolean(query) || !collapsedGroups.has(entry.id);
    const projectButton = sessionButton(message('agents.sessions'), () => {
      if (expanded) collapsedGroups.add(entry.id);
      else collapsedGroups.delete(entry.id);
      renderSessions();
      const scope = entry.state === 'archived' ? find('archived-agent-list') : sessions;
      scope.querySelector('[data-project="' + workspace.id + '"]')?.focus();
    });
    projectButton.setAttribute('aria-expanded', String(expanded));
    projectButton.dataset.project = workspace.id;
    heading.append(projectButton);
    section.append(heading);
    if (entry.state === 'active') {
      const create = sessionButton('+', () => createAgentSession(entry.id));
      if (entry.id === 'main') create.id = 'new-session';
      else create.setAttribute('data-agent-start', '');
      setAttribute(create, 'aria-label', entry.id === 'main' ? message('chat.untitled-session') :
        message('agents.start-named', { name: agentName(entry) }));
      heading.append(create);
    }
    group.append(section);
    if (!expanded) return;
    const list = node('ul', undefined, 'session-list');
    for (const session of assistantSessions(entry.id)) {
      const label = sessionLabel(session);
      if (!resolveText(label).toLocaleLowerCase(getLocale()).includes(query)) continue;
      const row = node('li');
      const link = sessionButton(undefined, () => {
        if (!agentEditor.leave()) return;
        find('open-chat').click();
        if (find('chat-view').hidden) return;
        select(session.id);
        if (narrowNavigation.matches) setSidebar(false);
        (entry.state === 'archived' ? sessionTitle : prompt).focus();
      });
      // A conversation can be opened while another one is being created (see leaveArrival), whenever the list is drawn.
      link.disabled = stopped;
      setAttribute(link, 'title', label);
      const name = node('span', label, 'session-name');
      name.classList.toggle('session-name-default', !session.title);
      link.append(name, node('time', relativeTime(session.createdAt)));
      link.dataset.session = session.id;
      if (current?.id === session.id) link.dataset.phase = current.phase ?? '';
      if (current?.id === session.id) link.setAttribute('aria-current', 'true');
      if (entry.state === 'archived') {
        row.append(link);
        list.append(row);
        continue;
      }
      const menu = node('details');
      const summary = node('summary', '⋯', 'menu-trigger');
      setAttribute(summary, 'aria-label', message('chat.more-options-for-session', { session: label }));
      setAttribute(summary, 'title', message('ui.more'));
      const rename = sessionButton(message('chat.rename'), () => renameSession(session));
      const remove = sessionButton(message('chat.delete'), () => removeSession(session, summary));
      remove.classList.add('button-danger');
      rename.dataset.action = 'rename';
      remove.dataset.action = 'remove';
      const actions = node('div', undefined, 'menu-actions');
      actions.append(rename, remove);
      menu.append(summary, actions);
      bindRowMenu(menu, summary, [rename, remove]);
      row.append(link, menu);
      list.append(row);
    }
    section.append(list);
    if (!list.children.length) section.append(node('p', query ? message('chat.no-matching-sessions') : message('chat.no-sessions-yet')));
}


async function attachItems(add, onAttach, reportError) {
  const context = current;
  if (pick.disabled) return;
  uploadBusy = true;
  context.requestError = false;
  showError();
  setControls();
  const counts = { uploads: 0, references: 0, failures: [] };
  try {
    await add(context, counts);
  } catch (error) { counts.failures.push(errorText(error)); }
  finally {
    if (current === context && !stopped) {
      setText(uploadStatus, joinText([
        counts.uploads ? message('chat.upload-complete', { count: counts.uploads }) : '',
        counts.references ? message('references.attached', { count: counts.references }) : '',
        counts.failures.length ? message('chat.attach-files-failed', { count: counts.failures.length }) : '',
      ], ' '));
      if (counts.failures.length) {
        const detail = joinText(counts.failures, '\n');
        if (reportError) reportError(detail);
        else {
          context.requestError = true;
          showError(detail);
        }
      }
      if (counts.uploads || counts.references) {
        updateAttachmentCount();
        if (!counts.failures.length) onAttach?.();
        refresh(context);
      }
    }
    uploadBusy = false;
    setControls();
  }
}

async function selectLocalItems(context, counts, data, { statusText, route = '/attach-local', signal = context.abort.signal } = {}) {
  setText(uploadStatus, statusText ?? '');
  const { uploads = [], references, failures = [] } = await request(context.path + route, { data, signal });
  for (const file of [...uploads, ...references]) context.selected.set(file.id, file);
  for (const file of uploads) context.draftUploads.add(file.id);
  counts.uploads += uploads.length;
  counts.references += references.length;
  counts.failures.push(...failures.map(({ name, detail }) => joinText([name, serverText(detail)])));
  return uploads.length + references.length + failures.length;
}

function pickLocalItems(context, counts, kind, statusText = message('references.waiting-picker')) {
  return selectLocalItems(context, counts, { picker: kind, locale: getLocale() }, { statusText });
}

function upload(files, folders = []) {
  if (!files.length && !folders.length) return;
  return attachItems(async (context, counts) => {
    const localFiles = [];
    for (const file of files) {
      if (current !== context || stopped) return;
      const dot = file.name.lastIndexOf('.');
      const extension = dot > 0 ? file.name.slice(dot).toLowerCase() : '';
      const ineligible = file.size > attachmentPolicy.maxBytes
        ? message('server.upload-too-large', { size: attachmentPolicy.maxBytes / (1024 * 1024) })
        : !attachmentPolicy.extensions.includes(extension) ? message('server.attachment-type') : null;
      if (ineligible) {
        localFiles.push(joinText([file.name, ineligible]));
        continue;
      }
      setText(uploadStatus, message('chat.uploading-name', { name: file.name }));
      try {
        const result = await uploadAttachment(context.path, file);
        context.selected.set(result.id, result);
        context.draftUploads.add(result.id);
        counts.uploads++;
      } catch (error) {
        const failures = error instanceof RequestError && error.detail?.code === 'attachment-type' ? localFiles : counts.failures;
        failures.push(joinText([file.name, errorText(error)]));
      }
    }
    if (current !== context || stopped) return;
    if (localFiles.length && (!attachmentPolicy.nativePicker || !await pickLocalItems(context, counts, 'file', message('chat.confirm-attachment-file')))) {
      counts.failures.push(...localFiles);
    }
    for (const folder of folders) {
      if (current !== context || stopped) return;
      await pickLocalItems(context, counts, 'folder', message('chat.confirm-attachment-folder', { name: folder }));
    }
  });
}

function setAttachMenu(open) {
  attachMenu.hidden = !open;
  pick.setAttribute('aria-expanded', String(open));
}

function selectAttachmentKind(kind) {
  setAttachMenu(false);
  pick.focus();
  if (kind === 'git') {
    gitForm.reset();
    setText(gitStatus, '');
    gitDialog.showModal();
    return;
  }
  if (kind === 'file' && !attachmentPolicy.nativePicker) {
    fileInput.click();
    return;
  }
  void attachItems((context, counts) => pickLocalItems(context, counts, kind));
}

const gitDialog = find('attach-git-dialog');
const gitForm = find('attach-git-form');
const gitStatus = find('attach-git-status');
let gitRequest;
find('cancel-attach-git').addEventListener('click', () => gitDialog.close());
gitDialog.addEventListener('close', () => {
  gitRequest?.abort();
  if (!pick.disabled) pick.focus();
});
gitForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (gitRequest || pick.disabled) return;
  gitRequest = new AbortController();
  const controller = gitRequest;
  const fields = find('attach-git-fields');
  const submit = find('confirm-attach-git');
  const data = { url: find('attach-git-url').value.trim(), branch: find('attach-git-branch').value.trim() || null };
  fields.disabled = submit.disabled = true;
  setText(gitStatus, message('chat.attaching-git'));
  try {
    await attachItems(async (context, counts) => {
      const signal = AbortSignal.any([context.abort.signal, controller.signal]);
      try { await selectLocalItems(context, counts, data, { route: '/attach-git', signal }); }
      catch (error) { if (!signal.aborted) throw error; }
    }, () => gitDialog.close(), (error) => { if (gitDialog.open) setText(gitStatus, error); });
  } finally {
    gitRequest = undefined;
    fields.disabled = submit.disabled = false;
    if (!gitDialog.open && !pick.disabled) pick.focus();
  }
});

function namePastedFile(file) {
  const extension = imageExtensions.get(file.type);
  // Chromium can supply image.png as the name of a clipboard bitmap.
  if (file.name && !(extension && file.name === 'image.' + extension)) return file;
  if (!extension) return new File([file], 'clipboard-file', { type: file.type });
  const now = new Date();
  const twoDigits = (value) => String(value).padStart(2, '0');
  const date = now.getFullYear() + twoDigits(now.getMonth() + 1) + twoDigits(now.getDate());
  const time = [now.getHours(), now.getMinutes(), now.getSeconds()].map(twoDigits).join('');
  return new File([file], `${t('chat.pasted-image-prefix')}-${date}-${time}.${extension}`, { type: file.type });
}

let projectFolders = [];
let attachedFolders = [];
const folderForm = find('project-folder-form');
const folderProject = find('folder-project');
const folderStatus = find('project-folder-status');
const projectsRootField = find('settings-projects-root');
const projectsRootPicker = find('settings-pick-projects-root');
const projectsRootStatus = find('settings-projects-root-status');
const projectsRootRoute = '/api/settings/projects/root';

async function loadProjectsRoot() {
  if (projectsRootPicker.disabled) return;
  try { projectsRootField.value = (await request(projectsRootRoute)).path; }
  catch (error) { setText(projectsRootStatus, errorText(error)); }
}

projectsRootPicker.addEventListener('click', async () => {
  projectsRootPicker.disabled = true;
  setText(projectsRootStatus, message('biBuilder.openingPicker'));
  try {
    const { folder } = await request('/api/agents/project-folder-picker', { data: { locale: getLocale() } });
    if (folder) projectsRootField.value = (await request(projectsRootRoute, { data: { path: folder } })).path;
    setText(projectsRootStatus, folder ? message('project.projects-root-saved') : message('biBuilder.pickerCancelled'));
  } catch (error) { setText(projectsRootStatus, errorText(error)); }
  finally { projectsRootPicker.disabled = false; }
});

function updateProjectRead() {
  const folders = !current || sessionAgent(current.id)?.builtin === 'main' ? projectFolders.find((entry) => entry.id === project)?.folders ?? [] : [];
  find('project-read-folder').replaceChildren(...folders.map((path) => optionText(path, path)));
  setControls();
}
function displayProjectFolders() {
  const active = projectFolders.find((entry) => entry.id === folderProject.value);
  if (!active) return;
  setText(find('project-working-root'), message('chat.working-folder-path', { path: active.workingRoot }));
  classificationControl(find('project-classification'), active.classification, async (classification) => {
    await request('/api/classification/workspace', { data: { workspaceId: 'legacy-' + active.id, classification } });
    active.classification = classification;
  }, () => displayProjectFolders());
  find('project-folder-list').replaceChildren(...active.folders.map((folder) => {
    const row = node('li');
    row.append(node('span', folder));
    row.append(' ', sessionButton(message('chat.remove'), () => void changeProjectFolder('remove', folder)));
    return row;
  }), ...attachedFolders.map((file) => {
    const row = node('li');
    const name = file.git ? [file.git.url, file.git.branch].filter(Boolean).join(' · ') : file.location;
    const remove = action(message('chat.remove'), async () => {
      if (!confirm(t('chat.remove-name', { name }))) return;
      remove.disabled = true;
      try {
        const result = await request('/api/settings/attachment-references', { data: { id: file.id } });
        attachedFolders = result.references;
        for (const selected of selections.values()) for (const id of result.removed) selected.delete(id);
        if (current) {
          updateAttachmentCount();
          refresh(current);
        }
        displayProjectFolders();
        setText(folderStatus, message('chat.read-only-folder-removed'));
      } catch (error) { setText(folderStatus, errorText(error)); remove.disabled = false; }
    });
    row.dataset.reference = file.id;
    row.append(node('span', name), ' ', node('small', file.git ? message('chat.attachment-git') : message('chat.attachment-local')), ' ', remove);
    return row;
  }));
}

async function loadAttachedFolders() {
  try {
    ({ references: attachedFolders } = await request('/api/settings/attachment-references'));
    displayProjectFolders();
  } catch (error) { setText(folderStatus, errorText(error)); }
}
async function changeProjectFolder(action, folder) {
  try {
    projectFolders = await request('/api/settings/projects', { data: { action, folder, project: folderProject.value } });
    setText(folderStatus, action === 'add' ? message('chat.read-only-folder-added') : message('chat.read-only-folder-removed'));
    if (action === 'add') folderForm.reset();
    displayProjectFolders();
    updateProjectRead();
  } catch (error) { setText(folderStatus, errorText(error)); }
}
folderProject.addEventListener('change', displayProjectFolders);
folderForm.addEventListener('submit', (event) => {
  event.preventDefault();
  void changeProjectFolder('add', find('project-folder').value.trim());
});
find('project-read-button').addEventListener('click', async () => {
  const context = current;
  const field = find('project-read-file');
  if (!context || !field.value.trim() || uploadBusy || stopped) return;
  uploadBusy = true;
  setControls();
  try {
    const attachment = await request(context.path + '/read-project-file', { data: {
      folder: find('project-read-folder').value, file: field.value.trim(),
    } });
    context.selected.set(attachment.id, attachment);
    if (current === context) {
      updateAttachmentCount();
      field.value = '';
      find('project-read').open = false;
      setText(uploadStatus, message('chat.attached-a-file-copy'));
      refresh(context);
    }
  } catch (error) {
    if (current === context) showError(error);
  } finally {
    uploadBusy = false;
    setControls();
  }
});

let settingsSaving = false;
function updateAgentBranding() {
  const main = assistantEntries.find(({ builtin }) => builtin === 'main');
  const name = find('sidebar-assistant-name');
  name.toggleAttribute('data-ui-content', Boolean(main?.name));
  setText(name, agentName(main));
  const introduction = find('sidebar-assistant-intro');
  introduction.toggleAttribute('data-ui-content', Boolean(main?.introduction));
  const intro = agentIntroduction(main);
  setText(introduction, intro);
  setAttribute(introduction, 'title', intro);
  agentAvatar(document.querySelector('.sidebar-assistant .assistant-avatar'), main);
  const active = sessionAgent(current?.id);
  for (const element of messages.querySelectorAll('.assistant-avatar')) agentAvatar(element, active);
  for (const element of messages.querySelectorAll('.message.assistant > strong')) {
    element.toggleAttribute('data-ui-content', typeof agentName(active) === 'string');
    setText(element, agentName(active));
  }
  updateTopAgent(current?.id);
}

function updateTopAgent(id) {
  const entry = sessionAgent(id);
  const name = agentName(entry);
  const label = find('top-agent');
  label.toggleAttribute('data-ui-content', typeof name === 'string');
  setText(label, id ? name : '');
  label.hidden = !id;
  const runtimeAgent = find('runtime-agent');
  if (!id) {
    setText(runtimeAgent, message('chat.no-session-selected'));
    return;
  }
  const runtimeName = node('span', name);
  runtimeName.toggleAttribute('data-ui-content', typeof name === 'string');
  runtimeAgent.replaceChildren(textNode(message('chat.session-assistant')), runtimeName);
}

let agentOpener;
const agentView = find('agent-view');
const agentHome = agentView.parentNode;
const agentSettingsTab = 'assistant-settings';
const agentEditor = bindAgents({ onChange: refreshAgents, openProjectChanges, openProjectWorkflow, openProjectMemory, close: () => find('close-agent').click(),
  openSecretEntry: options => openSecretEntry(options),
  afterCreate: () => {
    find('chat-view').hidden = false;
    find('open-chat').setAttribute('aria-current', 'page');
    presentAssistantSettings(agentOpener);
  },
  openChannels: ({ accountId, ...options }) => {
    if (accountId) void channelSettings.replace(accountId, options.opener, options.onSaved);
    else channelSettings.open(options);
  },
  manageChannel: (accountId, opener, onSaved) => channelSettings.manage(accountId, opener, onSaved),
  openMcp: () => plugins.open('mcp'), openSkills: () => plugins.open('skills'),
  // 安裝外掛 from an agent's settings: the install dialog preselects only that agent (§F 6).
  openPlugins: (agentId) => { agentPluginPanel.openFor(agentId); plugins.open('agent-plugins'); },
  openDelegationBudgets: () => openAgentSettings('channels'), deleteAgent, restoreAgent, archiveProject, unarchiveProject });
const channelSettings = bindChannels(() => assistantEntries, refreshAgents);
const deleteAgentDialog = find('delete-agent-dialog');
let deletion;

const projectFolderName = (entry) => entry.projectFolder.path.split(/[\\/]/).at(-1);
// A project orchestrator is listed under Projects, never with Main, BI and the bots (owner decision 2026-12-09). The kind
// comes from the server (migration 049); without a folder it falls back to the Assistants list so it never disappears.
const isProjectEntry = (entry) => entry.kind === 'project' && Boolean(entry.projectFolder);

function deleteAgent(entry, opener) {
  if (deleteAgentDialog.open) return;
  deletion = { entry, opener, saving: false };
  setText(find('delete-agent-question'), message('agents.delete-question', { name: agentName(entry) }));
  setText(find('delete-agent-status'), '');
  deleteAgentDialog.showModal();
}

// Archiving a project hides it and stops its work but deletes nothing, so it needs no confirmation
// (DECISIONS 2026-12-02 Project archive).
async function archiveProject(entry) {
  const name = projectFolderName(entry);
  try {
    const { detailVisible } = await changeAgentState(entry, 'archive');
    setText(projectRailStatus, message('project.archived', { name }));
    if (detailVisible) setText(find('settings-status'), message('project.archived', { name }));
    (detailVisible ? find('restore-agent') : find('archived-projects').querySelector('summary')).focus();
  } catch (error) {
    setText(projectRailStatus, errorText(error));
    setText(find('settings-status'), errorText(error));
  }
}

async function unarchiveProject(entry) {
  const name = projectFolderName(entry);
  try {
    const { detailVisible } = await changeAgentState(entry, 'restore');
    setText(projectRailStatus, message('project.unarchived', { name }));
    if (detailVisible) setText(find('settings-status'), message('project.unarchived', { name }));
    (detailVisible ? find('archive-project') : find('project-rail-list').querySelector(
      `[data-project-agent="${CSS.escape(entry.id)}"] .project-rail-open`))?.focus();
  } catch (error) { setText(projectRailStatus, errorText(error)); }
}

async function changeAgentState(entry, action) {
  const detail = await request('/api/agents/' + entry.id, { data: { action, revision: entry.revision } });
  const detailVisible = agentEditor.lifecycle(detail);
  await refreshAgents().catch(() => {});
  return { detailVisible };
}

async function restoreAgent(entry) {
  const { detailVisible } = await changeAgentState(entry, 'restore');
  const focus = detailVisible ? find('delete-agent') : find('agent-list').querySelector(`[data-agent="${CSS.escape(entry.id)}"] .agent-row-open`);
  focus?.focus();
  if (detailVisible) setText(find('settings-status'), message('agents.restored'));
}

find('cancel-delete-agent').addEventListener('click', () => deleteAgentDialog.close());
deleteAgentDialog.addEventListener('cancel', (event) => { if (deletion?.saving) event.preventDefault(); });
deleteAgentDialog.addEventListener('close', () => {
  if (deleteAgentDialog.open) return;
  deletion?.opener.focus();
  deletion = undefined;
});
deleteAgentDialog.querySelector('form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!deletion || deletion.saving) return;
  const { entry } = deletion;
  const buttons = [...deleteAgentDialog.querySelectorAll('button')];
  deletion.saving = true;
  for (const button of buttons) button.disabled = true;
  try {
    const { detailVisible } = await changeAgentState(entry, 'delete');
    deletion = undefined;
    deleteAgentDialog.close();
    (detailVisible ? find('restore-agent') : find('archived-agents').querySelector('summary')).focus();
  } catch (error) {
    setText(find('delete-agent-status'), errorText(error));
    deletion.saving = false;
  } finally { for (const button of buttons) button.disabled = false; }
});

function openProjectWorkflow(agentId, opener, regeneration, id) {
  return plugins.openWorkflow(regeneration?.workflowId ?? codingChangeWorkflow, opener, {
    assistant: agentId, prefill: regeneration?.parameters ?? { repository: 'assistant-project' }, projectKey: id ?? 'new',
  });
}

async function regenerateHelper(agentId, change) {
  const source = change.regeneration;
  const prior = source?.sessionId;
  const text = source?.task || t('project.regenerate-prompt');
  find('open-chat').click();
  if (find('chat-view').hidden) return;
  if (prior && knownSessions.has(prior) && sessionScopes.get(prior)?.agentId === agentId &&
      !(current?.id === prior ? prompt.value : drafts.get(prior)?.text)) {
    if (current?.id !== prior) select(prior);
  } else {
    const previous = current?.id;
    const next = await createAgentSession(agentId);
    if (!next || next.id === previous) return;
  }
  if (sessionScopes.get(current?.id)?.agentId !== agentId) return;
  closePanel(false);
  prompt.value = text;
  setControls();
  prompt.focus();
}

const projectMemoryPath = agentId => '/api/agents/' + agentId + '/project-documents';
const projectDocuments = [['HANDOFF', message('project.memory-handoff')], ['TASKS', message('project.memory-tasks')],
  ['DECISIONS', message('project.memory-decisions')], ['PLAN', message('project.memory-plan')],
  ['ARCHITECTURE', message('project.memory-architecture')], ['REQUIREMENTS', message('project.memory-requirements')]];
const projectTaskStatus = { todo: message('project.memory-task-todo'), doing: message('project.memory-task-doing'), blocked: message('project.memory-task-blocked') };

function memoryComparison(name, before, after) {
  return renderProjectDiff(name + '.md', { kind: 'diff', before, after });
}

async function openProjectMemoryDiff(agentId, revision, opener) {
  const preview = openFeaturePreview('project-memory-diff-' + revision, message('project.memory-compare'), opener);
  try {
    const diff = await request(projectMemoryPath(agentId) + '/' + revision, { signal: preview.signal });
    const currentMemory = action(message('project.memory-current'), () => void openProjectMemory(agentId, opener));
    if (!diff) preview.body.replaceChildren(node('p', message('project.memory-expired')), currentMemory);
    else {
      preview.body.replaceChildren(...diff.files.map(file => memoryComparison(file.name, file.before, file.after)), currentMemory);
      if (diff.files.some(file => file.clipped)) preview.body.prepend(node('p', message('project.memory-clipped')));
    }
  } catch (error) {
    if (!preview.signal.aborted) preview.body.replaceChildren(node('p', errorText(error)));
  }
}

async function openProjectMemory(agentId, opener, continueWork = false) {
  const preview = openFeaturePreview('project-memory-' + agentId, message('project.memory'), opener);
  if (preview.memoryTabs) {
    if (continueWork) preview.memoryTabs(true);
    return;
  }
  const tabs = node('div', undefined, 'project-document-tabs');
  tabs.setAttribute('role', 'tablist');
  setAttribute(tabs, 'aria-label', message('project.memory'));
  const endpoint = projectMemoryPath(agentId);
  const source = id => {
    if (!id) return '';
    if (!knownSessions.has(id)) return node('small', message('project.memory-source-missing'));
    return action(message('project.memory-reopen'), () => {
      find('open-chat').click();
      if (!chatView.hidden) select(id);
    });
  };
  const start = async item => {
    const session = await createAgentSession(agentId);
    if (!session || !item) return;
    const reference = item.session && t('project.memory-source-reference', { id: item.session });
    prompt.value = joinLines(item.text, reference || '', prompt.value);
    prompt.dispatchEvent(new Event('input', { bubbles: true }));
    prompt.focus();
  };
  const renderItems = (listing, state) => {
    listing.replaceChildren(node('h3', message('project.memory-continue')));
    const items = node('ul');
    for (const item of state.items) {
      const row = node('li', item.text);
      row.dataset.memoryItem = item.id;
      row.append(' ', node('small', projectTaskStatus[item.status]));
      row.append(' ', action(message('project.memory-continue'), () => void start(item)));
      row.append(' ', source(item.session));
      items.append(row);
    }
    listing.append(state.items.length ? items : node('p', message('project.memory-no-open')));
    if (!state.items.length) listing.append(action(message('project.memory-new'), () => void start()));
    if (state.sessions.length) {
      const recent = node('ul');
      for (const item of state.sessions) {
        const row = node('li', joinText([formatDate(item.at), item.text], ' · '));
        row.append(' ', source(item.session));
        recent.append(row);
      }
      listing.append(node('h3', message('project.memory-recent')), recent);
    }
  };
  const issued = new Map();
  const panels = projectDocuments.map(([name, label]) => {
    const tab = node('button', label);
    tab.type = 'button';
    tab.id = `project-doc-tab-${agentId}-${name}`;
    tab.dataset.projectDocument = name;
    tab.hidden = name === 'REQUIREMENTS';
    tab.setAttribute('role', 'tab');
    const panel = node('div');
    panel.id = `project-doc-pane-${agentId}-${name}`;
    panel.setAttribute('role', 'tabpanel');
    panel.setAttribute('aria-labelledby', tab.id);
    tab.setAttribute('aria-controls', panel.id);
    tabs.append(tab);
    issued.set(name, { tab, panel });
    return panel;
  });
  preview.body.replaceChildren(tabs, ...panels);

  async function load(name) {
    const { panel } = issued.get(name);
    if (panel.childElementCount) return;
    const path = `${endpoint}/${name}`;
    const status = node('p');
    status.setAttribute('role', 'status');
    const listing = node('div', undefined, 'project-memory-items');
    const draft = node('textarea', undefined, 'project-memory-editor');
    draft.rows = 13;
    draft.spellcheck = false;
    setAttribute(draft, 'aria-label', message('project.memory-markdown'));
    const comparison = node('div');
    let state, saving = false;
    const refreshControls = () => {
      draft.readOnly = saving || Boolean(state?.issue || state?.partial);
      save.disabled = saving || Boolean(state?.issue || state?.partial) || draft.value === state?.markdown.replace(/\r\n?/g, '\n');
    };
    const save = action(message('project.memory-save'), async () => {
      saving = true;
      refreshControls();
      setText(status, '');
      try {
        state = await request(path, { data: { revision: state.revision, markdown: draft.value }, signal: preview.signal });
        draft.value = state.markdown;
        if (name === 'TASKS') renderItems(listing, state);
        comparison.replaceChildren();
        setText(status, state.warning ? serverText({ code: state.warning }) : message('project.memory-saved'));
      } catch (error) {
        if (preview.signal.aborted) return;
        setText(status, errorText(error));
        if (error.detail?.code === 'project-memory-conflict') {
          try {
            state = await request(path, { signal: preview.signal });
            if (name === 'TASKS') renderItems(listing, state);
            const diff = await request(`${endpoint}/compare-${name}`, { data: { markdown: draft.value }, signal: preview.signal });
            comparison.replaceChildren(node('h3', message('project.memory-compare')), memoryComparison(name, diff.before, diff.after));
          } catch (refreshError) { if (!preview.signal.aborted) setText(status, errorText(refreshError)); }
        }
      } finally {
        saving = false;
        refreshControls();
      }
    });
    draft.addEventListener('input', refreshControls);
    panel.replaceChildren(status);
    try {
      state = await request(path, { signal: preview.signal });
      issued.get('REQUIREMENTS').tab.hidden = !state.hasRequirements;
      draft.value = state.markdown;
      refreshControls();
      if (name === 'HANDOFF') {
        const root = node('select');
        root.append(optionText('.oep/', '.oep'), optionText('docs/', 'docs'));
        root.value = state.root;
        const label = node('label', message('project.memory-root'));
        label.append(root);
        const switchRoot = action(message('project.memory-set-root'), async () => {
          switchRoot.disabled = true;
          try {
            await request(`${endpoint}/root`, { data: { revision: state.revision, root: root.value.trim() }, signal: preview.signal });
            for (const { panel } of issued.values()) panel.replaceChildren();
            await load(name);
          } catch (error) { if (!preview.signal.aborted) setText(status, errorText(error)); }
          finally { switchRoot.disabled = false; }
        });
        panel.append(label, switchRoot);
      }
      if (name === 'TASKS') { renderItems(listing, state); panel.append(listing, node('small', message('project.memory-task-format'))); }
      if (name === 'DECISIONS') panel.append(node('small', message('project.memory-decision-format')));
      panel.append(draft, save, comparison);
      if (state.issue || state.warning || state.partial) setText(status, joinText([
        (state.issue || state.warning) && serverText({ code: state.issue || state.warning }),
        state.partial && message('project.memory-partial'),
      ].filter(Boolean), ' '));
      if (name === 'TASKS' && continueWork) listing.querySelector('button')?.focus();
    } catch (error) { if (!preview.signal.aborted) setText(status, errorText(error)); }
  }
  const selectDoc = bindTabs(tabs, { onSelect: tab => void load(tab.dataset.projectDocument) });
  preview.memoryTabs = tasks => selectDoc(issued.get(tasks ? 'TASKS' : 'HANDOFF').tab, tasks);
  preview.memoryTabs(continueWork);
}

function openProjectChanges(agentId, opener, changeId, git) {
  const key = 'project-changes-' + agentId + (git ? '-git-' + git.base : '');
  const preview = openFeaturePreview(key, message('project.changes'), opener);
  if (git) {
    renderProjectGitChanges(preview, git.entry, git.base, git.ref, node, action);
    return;
  }
  const path = '/api/agents/' + agentId + '/project-changes';
  const states = { pending: message('project.state-pending'), applying: message('project.state-applying'),
    applied: message('project.state-applied'), reverting: message('project.state-reverting'),
    reverted: message('project.state-reverted'), interrupted: message('project.state-interrupted') };
  const body = preview.body;
  const status = node('p');
  status.setAttribute('role', 'status');
  const content = node('div');
  body.replaceChildren(status, content);
  async function load() {
    const entries = await request(path, { signal: preview.signal });
    const list = node('ul', undefined, 'project-changes');
    for (const entry of entries) {
      const text = message('project.change-label', { date: formatDate(entry.createdAt), count: entry.paths.length,
        state: states[entry.state] });
      const button = action(text, async () => {
        try { await loadChange(entry.id); }
        catch (error) { setText(status, errorText(error)); }
      });
      button.dataset.projectChange = entry.id;
      const item = node('li');
      item.append(button);
      list.append(item);
    }
    content.replaceChildren(entries.length ? list : node('p', message('project.no-changes')));
  }
  async function loadChange(id) {
    renderProjectChange(await request(path + '/' + id, { signal: preview.signal }));
  }
  function renderProjectChange(change) {
    const back = action(message('agents.back'), () => { void load().catch((error) => setText(status, errorText(error))); });
    content.replaceChildren(back);
    if (change.origin === 'remote') content.append(node('p', message('project.remote-review')));
    for (const { path, before, after } of change.files) {
      if ([before, after].every(value => typeof value === 'string' || value === null)) {
        content.append(renderProjectDiff(path, { kind: 'diff', before, after }));
        continue;
      }
      const summary = node('h3', path);
      summary.setAttribute('data-ui-content', '');
      const diff = node('div', undefined, 'project-file-diff');
      const add = (label, value) => {
        const part = node('section');
        const text = typeof value === 'string' ? value : value?.encoding ? message('project.diff-encoding') :
          value ? message('project.binary', value) : message('project.absent');
        const pre = node('pre', text);
        pre.toggleAttribute('data-ui-content', typeof value === 'string');
        part.append(node('h4', label), pre);
        diff.append(part);
      };
      add(message('project.before'), before);
      add(message('project.after'), after);
      content.append(summary, diff);
    }
    const name = change.state === 'pending' ? 'apply' : ['applied', 'interrupted'].includes(change.state) ? 'revert' : '';
    if (name && !change.writable) content.append(node('p', message('project.write-unavailable')));
    const canRegenerate = change.currentBinding && change.state === 'pending' &&
      (change.source === 'workflow' || change.source === 'helper' && assistantEntries.some(entry => entry.id === agentId &&
        entry.modelSource !== 'gateway' && entry.projectFolder?.classification !== 'confidential'));
    if (name && change.writable) {
      const button = action(name === 'apply' ? message('project.apply') : message('project.revert'), async () => {
        button.disabled = true;
        try {
          const next = await request(path + '/' + change.id, { data: { action: name,
            ...(change.source === 'helper' && { expectedRunId: change.regeneration?.runId ?? change.id }) }, signal: preview.signal });
          if (sessionAgent(current?.id)?.id === agentId) {
            panelTabs.get('project-explorer')?.preview.refresh();
            refresh(current);
          }
          renderProjectChange(next);
          setText(status, states[next.state]);
          content.querySelector('button')?.focus();
        } catch (error) {
          setText(status, errorText(error));
          if (error.detail?.code === 'project-file-conflict' && canRegenerate) {
            status.append(' ', node('span', message('project.conflict-regenerate')));
            find('project-change-regenerate')?.focus();
          }
        }
        finally { button.disabled = false; }
      });
      button.id = 'project-change-' + name;
      content.append(button);
    }
    if (canRegenerate) {
      const regenerate = action(message('project.regenerate'), () => {
        if (change.source === 'workflow') void openProjectWorkflow(agentId, regenerate, change.regeneration, change.id);
        else void regenerateHelper(agentId, change);
      });
      regenerate.id = 'project-change-regenerate';
      content.append(regenerate);
    }
  }
  void (changeId ? loadChange(changeId) : load()).catch((error) => { if (!preview.signal.aborted) setText(status, errorText(error)); });
}

function presentAssistantSettings(opener) {
  const preview = openFeaturePreview(agentSettingsTab, message('ui.settings'), opener, () => {
    agentEditor.reset();
    agentHome.append(agentView);
  });
  preview.heading.hidden = true;
  preview.body.append(agentView);
  agentView.hidden = false;
}

function openAgent(id, copy, opener, section) {
  if (stopped || !agentEditor.leave()) return;
  if (panelTabs.has(agentSettingsTab)) closeTab(agentSettingsTab);
  agentOpener = opener;
  if (id && !copy) {
    if (narrowNavigation.matches) setSidebar(false);
    presentAssistantSettings(opener);
    void agentEditor.open(id, false, section);
    return;
  }
  if (!settingsView.hidden && !discardSettings()) return;
  if (!closePanel(false)) return;
  leaveModelSection();
  plugins.hide();
  for (const id of ['chat-view', 'jobs-view', 'review-view', 'settings-view']) find(id).hidden = true;
  for (const id of ['open-chat', 'open-jobs', 'open-review', 'open-settings']) find(id).removeAttribute('aria-current');
  agentView.hidden = false;
  if (narrowNavigation.matches) setSidebar(false);
  void agentEditor.open(id, copy);
}

function openAgentSettings(section) {
  if (!agentEditor.leave() || !switchSettingsSection(section)) return false;
  showSettings();
  return true;
}

composerAgentSettings.addEventListener('click', () => {
  const id = composerAssistant()?.id;
  if (id) openAgent(id, false, composerAgentSettings);
});
find('new-agent').addEventListener('click', (event) => openAgent(undefined, false, event.currentTarget));
find('open-main-agent').addEventListener('click', (event) => openAgent('main', false, event.currentTarget));
find('open-project-handover').addEventListener('click', (event) => openAgent('main', false, event.currentTarget, 'project'));
const projectRailStatus = find('project-rail-status');
const openProjectDialog = bindProjectDialog(async id => {
  try {
    await refreshAgents();
    setText(projectRailStatus, message('project.created'));
    await openProjectChat(id);
  } catch (error) { setText(projectRailStatus, errorText(error)); }
});
find('new-project').addEventListener('click', event => {
  setText(projectRailStatus, '');
  void openProjectDialog(event.currentTarget);
});

async function openProjectChat(id) {
  if (stopped || projectBusy || !agentEditor.leave()) return;
  const recent = sessionAgent(current?.id)?.id === id ? current : assistantSessions(id).at(-1);
  if (!recent) return createAgentSession(id);
  find('open-chat').click();
  if (chatView.hidden) return;
  if (recent.id !== current?.id) select(recent.id);
  if (narrowNavigation.matches) setSidebar(false);
  sessionTitle.focus({ preventScroll: true });
}

// One-time notice after the upgrade that moved project orchestrators out of the Assistants list (PROPOSAL_PROJECT_ORCHESTRATORS
// §3). Dismissal is a per-browser convenience; without storage the notice simply shows again.
const projectNoticeKey = 'oep.notice.project-orchestrators';
let projectsWithoutOrchestrator = [];
function dismissedProjectNotice() {
  try {
    const value = JSON.parse(localStorage.getItem(projectNoticeKey) ?? 'null');
    return { moved: value?.moved === true, orphans: Array.isArray(value?.orphans) ? value.orphans.map(String) : [] };
  } catch { return { moved: false, orphans: [] }; }
}
function renderProjectNotice(entries) {
  const notice = find('project-orchestrator-notice');
  const dismissed = dismissedProjectNotice();
  const moved = entries.length > 0 && !dismissed.moved;
  const orphans = projectsWithoutOrchestrator.filter(({ path }) => !dismissed.orphans.includes(path));
  const lines = [];
  if (moved) lines.push(node('p', message('project.orchestrators-moved')));
  for (const { path, assistants } of orphans) {
    const line = node('p', message('project.no-orchestrator', { name: path.split(/[\\/]/).at(-1),
      assistants: assistants.join(t('ui.list-separator')) }));
    line.dataset.projectWithoutOrchestrator = path;
    line.title = path;
    line.toggleAttribute('data-ui-content', true);
    lines.push(line);
  }
  const close = action(message('project.notice-dismiss'), () => {
    try {
      localStorage.setItem(projectNoticeKey, JSON.stringify({ moved: dismissed.moved || entries.length > 0,
        orphans: [...new Set([...dismissed.orphans, ...orphans.map(({ path }) => path)])] }));
    } catch { /* storage unavailable: the notice returns on the next visit */ }
    notice.hidden = true;
    notice.replaceChildren();
    find('new-project').focus();
  });
  close.className = 'link-button project-notice-dismiss';
  notice.replaceChildren(...lines, ...(lines.length ? [close] : []));
  notice.hidden = !lines.length;
}

const svgNamespace = 'http://www.w3.org/2000/svg';
function computerIcon() {
  const svg = document.createElementNS(svgNamespace, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  for (const shape of ['M4 5h16v11H4z', 'M9 20h6', 'M12 16v4']) {
    const path = document.createElementNS(svgNamespace, 'path');
    path.setAttribute('d', shape);
    svg.append(path);
  }
  return svg;
}

// The computer the project was opened on (migration 050), with the host's unavailable state beside it.
function projectComputerLine(entry) {
  const { computerName, hostAvailable } = entry.projectFolder;
  const unavailable = hostAvailable === false;
  if (!computerName && !unavailable) return [];
  const line = node('small', undefined, 'project-rail-computer');
  line.dataset.projectComputer = computerName ?? '';
  // The icon and the name stay together; the unavailable state wraps below them when both do not fit.
  const label = node('span', undefined, 'project-rail-computer-label');
  label.append(computerIcon());
  line.append(label);
  const title = [];
  if (computerName) {
    const name = node('span', computerName, 'project-rail-computer-name');
    name.toggleAttribute('data-ui-content', true);
    label.append(name);
    title.push(message('project.computer-title', { name: computerName }));
  }
  if (unavailable) {
    const state = node('span', message('server.project-host-unavailable'), 'project-rail-host-unavailable');
    line.dataset.hostUnavailable = '';
    line.append(state);
    title.push(message('server.project-host-unavailable'));
  }
  setAttribute(line, 'title', joinText(title));
  return [line];
}

function renderProjectRail() {
  const rail = find('project-rail-list');
  const entries = assistantEntries.filter((entry) => entry.state === 'active' && isProjectEntry(entry));
  find('open-project-handover').hidden = !assistantEntries.some(({ id, projectFolder }) => id === 'main' && projectFolder);
  rail.replaceChildren(...entries.map(entry => {
    const row = node('div', undefined, 'project-rail-row');
    row.dataset.projectAgent = entry.id;
    const folder = projectFolderName(entry);
    const open = action(undefined, () => void openProjectChat(entry.id));
    open.className = 'project-rail-open';
    open.dataset.featureFocus = 'open-project-' + entry.id;
    open.title = entry.projectFolder.path;
    open.append(node('strong', folder), node('small', agentName(entry)), ...projectComputerLine(entry));
    const menu = node('details');
    const trigger = node('summary', '⋯', 'menu-trigger');
    setAttribute(trigger, 'aria-label', message('agents.more-named', { name: folder }));
    const openFromMenu = action(message('project.open'), () => void openProjectChat(entry.id));
    const settings = action(message('ui.settings'), () => queueMicrotask(() => openAgent(entry.id, false, open, 'project')));
    settings.dataset.agentSettings = '';
    const changes = action(message('project.changes'), () => queueMicrotask(() => openProjectChanges(entry.id, open)));
    changes.className = 'project-rail-changes';
    const memory = action(message('project.memory'), () => queueMicrotask(() => void openProjectMemory(entry.id, open)));
    const continueWork = action(message('project.memory-continue'), () => queueMicrotask(() => void openProjectMemory(entry.id, open, true)));
    const remove = action(message('project.remove-binding'), async () => {
      if (!confirm(t('project.remove-confirm', { name: folder }))) return;
      try {
        await request('/api/agents/' + entry.id, { data: { action: 'edit', revision: entry.revision, projectFolder: null } });
        await refreshAgents();
        setText(projectRailStatus, message('project.removed'));
        find('new-project').focus();
      } catch (error) { setText(projectRailStatus, errorText(error)); }
    });
    remove.className = 'danger-action project-rail-remove';
    const archive = action(message('project.archive'), () => void archiveProject(entry));
    archive.className = 'project-rail-archive';
    archive.dataset.archiveProject = '';
    const options = node('div', undefined, 'menu-actions');
    const actions = [openFromMenu, settings, memory, continueWork, changes, archive, remove];
    options.append(...actions);
    menu.append(trigger, options);
    bindRowMenu(menu, trigger, actions);
    row.append(open, menu);
    return row;
  }));
  if (!entries.length) rail.append(node('p', message('project.empty')));
  const archived = assistantEntries.filter((entry) => entry.state === 'archived' && isProjectEntry(entry));
  find('archived-project-list').replaceChildren(...archived.map(entry => {
    const row = node('div', undefined, 'project-rail-row archived-project-row');
    row.dataset.archivedProject = entry.id;
    const label = node('span', undefined, 'archived-project-name');
    label.title = entry.projectFolder.path;
    label.append(node('strong', projectFolderName(entry)), node('small', agentName(entry)), ...projectComputerLine(entry));
    const restore = action(message('project.unarchive'), () => void unarchiveProject(entry));
    restore.dataset.unarchiveProject = '';
    setAttribute(restore, 'aria-label', message('project.unarchive-named', { name: projectFolderName(entry) }));
    row.append(label, restore);
    return row;
  }));
  find('archived-projects').hidden = !archived.length;
  renderProjectNotice(entries);
}
find('close-agent').addEventListener('click', () => {
  if (panelTabs.has(agentSettingsTab)) { closeTab(agentSettingsTab); return; }
  if (!agentEditor.leave()) return;
  if (agentOpener?.id === 'open-main-agent') showSettings();
  else find('open-chat').click();
  if (!agentOpener?.isConnected || narrowNavigation.matches && !agentOpener.closest('#settings-view')) {
    if (narrowNavigation.matches) sidebarToggle.focus();
    return;
  }
  agentOpener.focus();
});
agentView.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !event.defaultPrevented) {
    event.preventDefault();
    find('close-agent').click();
  }
});

function renderAgents() {
  const states = { available: message('agents.status-available'), busy: message('agents.status-busy'), queued: message('agents.status-queued'),
    disabled: message('agents.status-disabled') };
  const active = assistantEntries.filter((entry) => entry.state === 'active' && !isProjectEntry(entry));
  const archived = assistantEntries.filter((entry) => entry.state === 'archived' && !isProjectEntry(entry));
  setText(find('assistant-count'), active.length);
  const rowFor = (entry) => {
    const row = node('article', undefined, 'agent-row');
    row.dataset.agent = entry.id;
    const open = sessionButton(undefined, () => openAgent(entry.id, false, open));
    open.className = 'agent-row-open';
    const name = node('strong', agentName(entry));
    name.toggleAttribute('data-ui-content', typeof agentName(entry) === 'string');
    const info = node('span');
    info.append(name, node('small', states[entry.status]));
    for (const channel of entry.channels) {
      const bot = node('small', channelName(channel));
      bot.toggleAttribute('data-ui-content', typeof channelName(channel) === 'string');
      info.append(bot);
    }
    open.append(avatar(entry), info);
    const start = sessionButton(message('agents.start'), () => createAgentSession(entry.id));
    start.className = 'agent-row-start';
    start.hidden = entry.state === 'archived';
    const menu = node('details');
    const trigger = node('summary', '⋯', 'menu-trigger');
    setAttribute(trigger, 'aria-label', message('agents.more-named', { name: agentName(entry) }));
    const settings = sessionButton(message('ui.settings'), () => openAgent(entry.id, false, settings));
    settings.className = 'agent-row-settings';
    settings.dataset.featureFocus = 'agent-settings-' + entry.id;
    setAttribute(settings, 'aria-label', message('agents.settings-named', { name: agentName(entry) }));
    settings.toggleAttribute('data-ui-content', typeof agentName(entry) === 'string');
    const menuSettings = sessionButton(message('ui.settings'), () => {
      menu.open = false;
      queueMicrotask(() => openAgent(entry.id, false, trigger));
    });
    menuSettings.dataset.agentSettings = '';
    const copy = sessionButton(message('agents.copy'), () => openAgent(entry.id, true, open));
    const actions = [menuSettings, copy];
    // Archiving belongs to project rows; a bot that reads a project folder is deleted like any bot (deleting unbinds it).
    if (!entry.builtin && entry.state === 'active') {
      const remove = sessionButton(message('agents.delete'), () => deleteAgent(entry, trigger));
      remove.className = 'danger-action';
      remove.dataset.deleteAgent = '';
      actions.push(remove);
    }
    if (entry.state === 'archived') actions.push(sessionButton(message('agents.restore'), async () => {
      try { await restoreAgent(entry); } catch (error) { showError(error); }
    }));
    const options = node('div', undefined, 'menu-actions');
    options.append(...actions);
    menu.append(trigger, options);
    bindRowMenu(menu, trigger, actions);
    row.append(open, start, settings, menu);
    return row;
  };
  find('agent-list').replaceChildren(...active.map(rowFor));
  find('archived-agent-list').replaceChildren(...archived.map((entry) => {
    const group = node('section');
    const history = node('div', undefined, 'deleted-agent-history');
    history.dataset.agentHistory = entry.id;
    group.append(rowFor(entry), history);
    return group;
  }));
  find('archived-agents').hidden = !archived.length;
}

async function refreshAgents() {
  const { agents: entries, externalModels: choices, projectsWithoutOrchestrator: orphans } = await request('/api/agents');
  updateAgents(entries, choices, orphans);
}

function updateAgents(entries, choices, orphans) {
  const orphansChanged = orphans !== undefined && JSON.stringify(orphans) !== JSON.stringify(projectsWithoutOrchestrator);
  if (orphans !== undefined) projectsWithoutOrchestrator = orphans;
  // Notes like 「可以選用的助理：…」 follow every grant change, also one made in 管理存取 or the assistant settings.
  refreshAssistantsNotes(entries);
  const currentAgent = composerAssistant();
  const nextAgent = entries.find(({ id }) => id === currentAgent?.id);
  const modelsChanged = JSON.stringify(choices) !== JSON.stringify(externalModels) ||
    currentAgent?.modelSource !== nextAgent?.modelSource || currentAgent?.defaultModel !== nextAgent?.defaultModel ||
    JSON.stringify(currentAgent?.helperModel) !== JSON.stringify(nextAgent?.helperModel);
  externalModels = choices;
  if (JSON.stringify(entries) === JSON.stringify(assistantEntries)) {
    if (orphansChanged) renderProjectRail();
    if (modelsChanged && !composerModelUpdating()) {
      updateSessionAlias();
      setControls();
    }
    return;
  }
  const focused = document.activeElement.closest?.('.agent-row[data-agent]');
  const focusedProject = document.activeElement.closest?.('[data-project-agent]');
  const previousState = sessionAgent(current?.id)?.state;
  assistantEntries = entries;
  if (modelsChanged && !composerModelUpdating()) updateSessionAlias();
  renderAgents();
  renderProjectRail();
  updateAgentBranding();
  renderSessions();
  setControls();
  if (current?.state && previousState !== sessionAgent(current.id)?.state) render(current);
  if (focused) find('rail-assistants').querySelector(`[data-agent="${CSS.escape(focused.dataset.agent)}"] .agent-row-open`)?.focus();
  if (focusedProject) find('project-rail-list').querySelector(`[data-project-agent="${CSS.escape(focusedProject.dataset.projectAgent)}"] .project-rail-open`)?.focus();
}

const theme = find('theme');
const density = find('density');
const appearanceStatus = find('appearance-status');
const appearanceSave = find('save-appearance');
const legacyTheme = localStorage.getItem('oep.theme');
let savedAppearance;
function avatar(entry) {
  const element = node('span', 'O', 'assistant-avatar');
  element.setAttribute('aria-hidden', 'true');
  agentAvatar(element, entry);
  return element;
}
function previewAppearance() {
  document.documentElement.dataset.theme = theme.value;
  document.documentElement.dataset.density = density.value;
}
function applyAppearance(value) {
  savedAppearance = { ...value, theme: value.theme ?? theme.value };
  theme.value = savedAppearance.theme;
  density.value = value.density;
  previewAppearance();
}
if (['system', 'light', 'dark'].includes(legacyTheme)) theme.value = legacyTheme;
for (const input of [theme, density]) input.addEventListener('change', previewAppearance);
previewAppearance();
find('appearance-settings').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (appearanceSave.disabled) return;
  const fields = [theme, density, appearanceSave];
  fields.forEach((field) => { field.disabled = true; });
  settingsSaving = true;
  setText(appearanceStatus, message('chat.saving'));
  try {
    const data = { theme: theme.value, density: density.value };
    applyAppearance(await request('/api/settings/appearance', { data }));
    localStorage.removeItem('oep.theme');
    setText(appearanceStatus, message('chat.saved'));
  } catch {
    setText(appearanceStatus, message('chat.could-not-save-the-appearance-settings-check'));
  } finally {
    settingsSaving = false;
    fields.forEach((field) => { field.disabled = stopped; });
  }
});
function appearanceDirty() {
  return savedAppearance && (theme.value !== savedAppearance.theme || density.value !== savedAppearance.density);
}
const defaultAlias = find('default-alias');
const modelTrigger = find('open-model-picker');
const sessionPicker = bindModelPicker(modelTrigger, chooseComposerModel);
const modelStatus = find('model-settings-status');
const modelUnsaved = find('model-unsaved');
const modelList = find('model-health');
const modelFilter = find('model-filter');
const disableModels = find('disable-models');
const modelRestart = find('model-restart');
const modelApplyCookie = 'oep_model_apply';
const modelTests = new Map();
let modelSettings;
let selectedModels = new Set();
let modelNoteEdits = new Map();
let modelBusy = false;
let modelRetry;
function updateDefaultAliasOptions(preferred) {
  defaultAlias.replaceChildren(...[...selectedModels].map((alias) => gatewayModelOption(alias, modelSettings.modelNotes)));
  defaultAlias.value = selectedModels.has(preferred) ? preferred : [...selectedModels][0] ?? '';
}
function updateSessionAlias() {
  const session = current && knownSessions.get(current.id);
  const selection = composerSelection();
  const source = selection.provider;
  const external = externalModels.find(({ provider }) => provider === source);
  const available = new Set(modelSettings?.aliases.map(({ alias }) => alias));
  const aliases = modelSettings ? [...new Set([...modelSettings.selected, ...available])].filter((alias) => available.has(alias)) : [];
  const fallback = !current ? newSessionModelFallback :
    !external && session && modelSettings && !aliases.includes(session.alias) ? modelSettings.defaultAlias : undefined;
  const selected = source === 'gateway' ? { ...selection, model: fallback ??
    (available.has(selection.model) ? selection.model : modelSettings?.defaultAlias) } : selection;
  const gateway = { id: 'gateway', name: message('providers.gateway'), available: Boolean(aliases.length), offline: gatewayUnavailable, models: aliases.map(id => {
    const { note, mappedModel } = modelSettings.modelNotes?.[id] ?? {};
    return { id, note: note ? '· ' + note : mappedModel && mappedModel !== id ? message('model.mapped-to', { model: mappedModel }) : undefined };
  }) };
  const providers = externalModels.filter(({ enabled }) => enabled).map(option => ({ id: option.provider, name: option.name,
    available: option.available, models: [{ id: null }, ...(option.models ?? [])] }));
  sessionPicker.update([gateway, ...providers], selected);
  find('session-model-hint').hidden = Boolean(external) || aliases.length !== 1 || modelSettings.selected.length !== 1;
  const display = external?.models?.find(({ id }) => id === selected.model)?.name ?? selected.model ?? external?.name;
  setText(find('composer-model-name'), joinText([display, selected.effort && effortLabel(selected.effort)]));
  if (display) setText(model, display);
  setText(find('model-source'), external ? message('externalHelpers.settings.title') : message('ui.external-model-service'));
  setText(find('session-model-help'), message('ui.changes-apply-to-the-next-message'));
  const externalStatus = find('session-external-model-status');
  externalStatus.hidden = !external || external.available;
  setText(find('session-external-model-reason'), external ? externalModelBlock(external) : '');
  let notice = '';
  const helperFallback = current?.state?.runs.at(-1)?.externalModelFallback;
  const supported = external?.models?.find(({ id }) => id === selected.model);
  if (helperFallback && helperFallback === selected.model) {
    notice = message('modelPicker.fallbackUsed', { model: helperFallback });
  } else if (external?.available && external.models?.length && selected.model &&
      (!supported || selected.effort && !supported.efforts?.includes(selected.effort))) {
    notice = message('modelPicker.unavailable', { model: selected.model });
  } else if (fallback) notice = message('model.fallback-next', { model: fallback });
  else if (current?.modelFallback) notice = message('model.fallback-used', { model: current.modelFallback });
  setText(find('session-model-fallback'), notice);
}
function modelControls() {
  const disabled = stopped || modelBusy || !modelSettings;
  const dirty = Boolean(modelDirty());
  if (dirty !== Boolean(modelUnsaved.textContent)) setText(modelUnsaved, dirty ? message('model.unsaved') : '');
  for (const control of modelList.querySelectorAll('input, button')) control.disabled = disabled;
  const enabled = [...selectedModels];
  for (const row of modelList.children) {
    const index = enabled.indexOf(row.dataset.alias);
    const favorite = row.querySelector('.model-favorite');
    const isDefault = row.dataset.alias === defaultAlias.value;
    favorite.setAttribute('aria-pressed', String(isDefault));
    favorite.textContent = isDefault ? '★' : '☆';
    favorite.disabled = disabled || index === -1;
    row.querySelector('.model-up').disabled = disabled || index < 1;
    row.querySelector('.model-down').disabled = disabled || index === -1 || index === enabled.length - 1;
  }
  for (const id of ['default-alias', 'recheck-model', 'refresh-models']) find(id).disabled = disabled;
  find('recheck-providers').disabled = disabled || checkingProviders;
  disableModels.disabled = disabled || !selectedModels.size;
  find('model-minimum').hidden = !modelSettings || Boolean(selectedModels.size);
  find('save-model').disabled = disabled || !dirty || !selectedModels.size || selectedModels.size > modelSettings.maxSelected;
  modelRestart.disabled = disabled || !modelSettings.canRestart || dirty;
  find('gateway-confirm-default').disabled = disabled || dirty;
}
function modelDraftChanged() {
  if (!modelRetry) setText(modelStatus, '');
  modelControls();
}
let companySignInPending = false;
function renderProviderGatewayStatus() {
  if (!modelSettings) return;
  const configured = modelSettings.credentialsConfigured;
  const available = modelSettings.gatewayAvailable !== false && modelSettings.aliases.some(({ healthy }) => healthy);
  const status = find('provider-gateway-status');
  setText(status, companySignInPending ? message('providers.gateway-sign-in-pending') :
    modelSettings.gatewayConnecting ? message('providers.gateway-connecting') : !configured ? message('chat.credentials-missing') :
      available ? message('providers.verified') : message('chat.check-failed'));
  status.className = companySignInPending || !configured || !available ? 'provider-warning' : 'provider-ready';
}
function updateDraftGatewayModel(value) {
  if (newSessionSelection?.provider !== 'gateway' || value.aliases.some(({ alias }) => alias === newSessionSelection.model)) return false;
  const fallback = value.aliases.find(({ alias }) => alias === value.defaultAlias) ?? value.aliases[0];
  newSessionSelection = fallback && { provider: 'gateway', model: fallback.alias };
  newSessionModelFallback = fallback?.alias;
  return true;
}
function applyModel(value, draft) {
  modelSettings = value;
  updateDraftGatewayModel(value);
  gatewayUnavailable = !value.credentialsConfigured || value.gatewayAvailable === false;
  setControls();
  selectedModels = new Set(draft?.selected.filter((id) => value.choices.includes(id)) ?? value.selected);
  modelNoteEdits = new Map(Object.entries(draft?.notes ?? {}).filter(([id]) => value.choices.includes(id)));
  updateDefaultAliasOptions(draft?.alias ?? value.configuredDefaultAlias);
  setText(find('model-credentials'), value.gatewayConnecting ? message('providers.gateway-connecting') :
    value.credentialsConfigured ? message('chat.credentials-configured') : message('chat.credentials-missing'));
  renderProviderGatewayStatus();
  setText(find('model-discovery'), value.discoveredAt === null ? message('model.built-ins') :
    message('model.last-refresh', { date: formatDate(value.discoveredAt) }));
  setText(find('model-limit'), message('model.selection-limit', { max: value.maxSelected }));
  const health = new Map(value.aliases.map(({ alias, healthy }) => [alias, healthy]));
  const choices = [...new Set([...selectedModels, ...value.choices])];
  modelList.replaceChildren(...choices.map((alias, index) => {
    const row = node('li');
    row.dataset.alias = alias;
    const savedNote = value.modelNotes?.[alias];
    const label = node('label', undefined, 'model-identity');
    const identity = node('span');
    const choice = node('input');
    choice.type = 'checkbox';
    choice.value = alias;
    choice.checked = selectedModels.has(alias);
    choice.className = 'provider-toggle';
    choice.setAttribute('role', 'switch');
    setAttribute(choice, 'aria-label', message('providers.enable-model', { model: alias }));
    if (savedNote?.mappedModel && savedNote.mappedModel !== alias) {
      const name = node('strong', savedNote.mappedModel);
      name.dataset.uiContent = '';
      identity.append(name);
    }
    const id = node('code', alias);
    id.id = 'model-note-alias-' + index;
    id.dataset.uiContent = '';
    identity.append(id);
    label.append(choice, identity);
    const note = node('input');
    note.type = 'text';
    note.className = 'model-note';
    note.maxLength = 160;
    const prefill = savedNote?.note ?? savedNote?.mappedModel ?? '';
    note.value = modelNoteEdits.get(alias) ?? prefill;
    note.setAttribute('aria-describedby', id.id);
    setAttribute(note, 'aria-label', message('model.note-placeholder'));
    setAttribute(note, 'placeholder', message('model.note-placeholder'));
    note.addEventListener('input', () => {
      const text = note.value.trim();
      if (text === prefill) modelNoteEdits.delete(alias);
      else modelNoteEdits.set(alias, text);
      modelDraftChanged();
    });
    const status = node('small');
    const showHealth = (healthy) => setText(status, healthy === undefined ? '' : healthy ? message('chat.available') : message('chat.check-failed'));
    showHealth(modelTests.get(alias) ?? health.get(alias));
    const actions = node('div');
    actions.className = 'model-row-actions';
    const action = (className, icon, label, handler) => {
      const control = node('button', icon);
      control.type = 'button';
      control.className = className;
      setAttribute(control, 'aria-label', label);
      setAttribute(control, 'title', label);
      control.addEventListener('click', handler);
      return control;
    };
    const favorite = action('model-favorite', '☆', message('providers.favorite', { model: alias }), () => {
      defaultAlias.value = alias;
      modelDraftChanged();
    });
    const move = (offset, event) => {
      const ordered = [...selectedModels];
      const index = ordered.indexOf(alias);
      const adjacent = ordered[index + offset];
      const peer = [...modelList.children].find((entry) => entry.dataset.alias === adjacent);
      if (!peer) return;
      [ordered[index], ordered[index + offset]] = [adjacent, alias];
      selectedModels = new Set(ordered);
      if (offset < 0) peer.before(row);
      else peer.after(row);
      updateDefaultAliasOptions(defaultAlias.value);
      modelDraftChanged();
      (event.currentTarget.disabled ? favorite : event.currentTarget).focus();
    };
    actions.append(favorite,
      action('model-up', '↑', message('providers.move-up', { model: alias }), (event) => move(-1, event)),
      action('model-down', '↓', message('providers.move-down', { model: alias }), (event) => move(1, event)));
    choice.addEventListener('change', () => {
      selectedModels = new Set([...modelList.querySelectorAll('input[type="checkbox"]:checked')].map((input) => input.value));
      updateDefaultAliasOptions(defaultAlias.value);
      modelDraftChanged();
    });
    const test = node('button', message('model.test'));
    test.type = 'button';
    setAttribute(test, 'aria-label', message('model.test-model', { model: alias }));
    test.addEventListener('click', async () => {
      if (modelBusy) return;
      modelBusy = true;
      modelControls();
      setText(status, message('chat.checking'));
      try {
        const { healthy } = await request('/api/settings/model/test', { data: { alias } });
        modelTests.set(alias, healthy);
        showHealth(healthy);
      } catch (error) { setText(status, errorText(error)); }
      finally { modelBusy = false; modelControls(); }
    });
    status.setAttribute('role', 'status');
    const diagnostics = node('div');
    diagnostics.className = 'model-row-diagnostics';
    diagnostics.append(test, status);
    row.append(label, actions, diagnostics, note);
    return row;
  }));
  filterModels();
  find('model-restart-bar').hidden = !value.restartRequired;
  find('gateway-default-review').hidden = !value.gatewayDefaultNeedsReview;
  updateSessionAlias();
  modelControls();
}
function receiveModelUpdate(value) {
  if (modelBusy || gatewayUnavailable === (!value.credentialsConfigured || value.gatewayAvailable === false) &&
      JSON.stringify(modelSettings) === JSON.stringify(value)) return;
  const draft = modelDirty() ? { alias: defaultAlias.value, selected: [...selectedModels], notes: Object.fromEntries(modelNoteEdits) } : undefined;
  applyModel(value, draft);
}
async function updateModel(action) {
  if (modelBusy) return;
  const draft = { alias: defaultAlias.value, selected: [...selectedModels], notes: Object.fromEntries(modelNoteEdits) };
  const save = action === 'save' || action === 'confirm';
  const applySelection = save && (action === 'confirm' || modelSelectionDirty());
  let applySaved = false;
  let succeeded = false;
  if (save) {
    if (applySelection) cancelModelRetry();
    settingsSaving = true;
  }
  modelBusy = true;
  modelControls();
  setText(modelStatus, save ? message('chat.saving') : action === 'refresh' ? message('model.refreshing') : message('chat.checking'));
  try {
    const data = save ? (applySelection ? draft : { notes: draft.notes }) : {};
    const value = await request('/api/settings/model' + (save ? '' : '/' + action), { data });
    if (action === 'recheck') for (const { alias } of value.aliases) modelTests.delete(alias);
    applyModel(value, !save && modelDirty() ? draft : undefined);
    applySaved = applySelection && value.restartRequired && value.canRestart;
    const status = save ? message('chat.saved') : action === 'recheck' ? message('chat.recheck-complete') :
      value.refreshed ? message('model.refreshed') : message('model.refresh-failed');
    setText(modelStatus, status);
    succeeded = action !== 'refresh' || value.refreshed;
  } catch (error) {
    setText(modelStatus, error.status === 429 ? message('chat.wait-30-seconds-before-checking-again') :
      errorText(error, message('chat.could-not-update-model-settings-try-again')));
  } finally {
    if (save) settingsSaving = false;
    modelBusy = false;
    modelControls();
  }
  if (applySaved) void restartModels(modelSettings);
  return succeeded;
}
function filterModels() {
  const query = modelFilter.value.trim().toLowerCase();
  let count = 0;
  for (const row of modelList.children) {
    row.hidden = !row.querySelector('.model-identity').textContent.toLowerCase().includes(query);
    if (!row.hidden) count++;
  }
  setText(find('model-count'), message('providers.model-count', { count, total: modelList.children.length }));
}
modelFilter.addEventListener('input', filterModels);
modelFilter.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') event.preventDefault();
});
disableModels.addEventListener('click', () => {
  for (const choice of modelList.querySelectorAll('input[type="checkbox"]')) choice.checked = false;
  selectedModels.clear();
  updateDefaultAliasOptions('');
  modelDraftChanged();
  modelFilter.focus();
});
find('gateway-confirm-default').addEventListener('click', () => void updateModel('confirm'));
find('model-settings').addEventListener('submit', (event) => {
  event.preventDefault();
  modelControls();
  if (!find('save-model').disabled) void updateModel('save');
});
find('recheck-model').addEventListener('click', () => void updateModel('recheck'));
find('refresh-models').addEventListener('click', () => void updateModel('refresh'));
defaultAlias.addEventListener('change', modelDraftChanged);

function modelSectionOpen() {
  return !settingsView.hidden && activeSettingsSection === 'model' && selectedProvider === 'gateway';
}
function cancelModelRetry() {
  if (!modelRetry) return;
  clearTimeout(modelRetry.timer);
  modelRetry.controller.abort();
  modelRetry = undefined;
}
function leaveModelSection() {
  if (panelTabs.has('gateway-settings')) closeTab('gateway-settings');
  if (modelRetry) setText(modelStatus, '');
  cancelModelRetry();
}
function queueModelRetry() {
  const controller = new AbortController();
  const { signal } = controller;
  const retry = modelRetry = { controller, timer: setTimeout(check, 2_000) };
  async function check() {
    if (stopped || !modelSectionOpen()) {
      cancelModelRetry();
      return;
    }
    try {
      if (!modelBusy && !modelDirty()) {
        const value = await request('/api/settings/model', { signal });
        if (signal.aborted) return;
        if (!modelBusy && !modelDirty()) {
          if (value.restartRequired) void restartModels(value);
          else {
            cancelModelRetry();
            applyModel(value);
            setText(modelStatus, message('model.applied'));
          }
          return;
        }
      }
      retry.timer = setTimeout(check, 2_000);
    } catch (error) {
      if (signal.aborted) return;
      cancelModelRetry();
      setText(modelStatus, errorText(error));
    }
  }
}

async function modelSelectionDigest({ selected, configuredDefaultAlias }) {
  const bytes = new TextEncoder().encode(JSON.stringify([configuredDefaultAlias, [...selected].sort()]));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return btoa(String.fromCharCode(...new Uint8Array(digest)));
}
function readModelApplyCookie() {
  return document.cookie.split('; ').find((entry) => entry.startsWith(modelApplyCookie + '='))?.slice(modelApplyCookie.length + 1);
}
function writeModelApplyCookie(value, seconds) {
  document.cookie = `${modelApplyCookie}=${value}; Path=/; Max-Age=${seconds}; SameSite=Strict`;
}
async function confirmModelApply(value) {
  const marker = readModelApplyCookie();
  const [port, selection] = marker?.split('.') ?? [];
  if (!port || port === location.port || value.restartRequired || selection !== await modelSelectionDigest(value) ||
      readModelApplyCookie() !== marker) return;
  writeModelApplyCookie('', 0);
  setText(modelStatus, message('model.applied'));
  setText(find('session-model-status'), message('model.applied'));
}
async function restartModels(value) {
  if (modelBusy || stopped || !modelSectionOpen()) return;
  cancelModelRetry();
  modelBusy = true;
  modelControls();
  let marker;
  let restarting = false;
  try {
    // The launcher opens a paired tab on a new port. Only the expiring UI handoff crosses ports.
    marker = `${location.port}.${await modelSelectionDigest(value)}`;
    if (!modelSectionOpen()) return;
    writeModelApplyCookie(marker, 120);
    await request('/api/settings/model/restart', { data: {} });
    restarting = true;
    setText(modelStatus, message('tools.restarting-continue-in-the-oep-tab-that'));
  } catch (error) {
    if (marker && error instanceof RequestError && readModelApplyCookie() === marker) writeModelApplyCookie('', 0);
    if (error.status === 409 && modelSectionOpen()) {
      setText(modelStatus, message('model.apply-deferred'));
      queueModelRetry();
    } else setText(modelStatus, errorText(error));
  } finally {
    if (!restarting) {
      modelBusy = false;
      modelControls();
    }
  }
}
modelRestart.addEventListener('click', () => void restartModels(modelSettings));
window.addEventListener('pagehide', cancelModelRetry);
async function chooseComposerModel(selection) {
  const context = current;
  const status = find('session-model-status');
  const assistant = composerAssistant();
  if (!assistant || modelTrigger.disabled) return false;
  if (context) context.aliasUpdating = true;
  else newSessionModelUpdating = true;
  setControls();
  try {
    if (context) {
      const session = await request(`${context.path}/model`, { data: { selection } });
      knownSessions.set(session.id, session);
      context.modelFallback = undefined;
    } else {
      newSessionSelection = selection;
      newSessionModelFallback = undefined;
    }
    if (current === context) setText(status, message('chat.model-switched'));
    return true;
  } catch (error) {
    if (current === context) setText(status, error.detail?.code === 'model-change-busy' ? message('chat.wait-for-this-turn-to-finish') :
      errorText(error, message('chat.could-not-switch-models-try-again')));
    if (error.detail?.code === 'model-change-queued') sessionPicker.close(true);
    return false;
  } finally {
    if (context) context.aliasUpdating = false;
    else newSessionModelUpdating = false;
    setControls();
    if (current === context) updateSessionAlias();
  }
}
find('session-gateway-action').addEventListener('click', () => {
  const helper = readyHelper();
  if (helper) void chooseComposerModel({ provider: helper.provider, model: null });
  else if (openAgentSettings('model')) selectProvider(externalModels[0]?.provider ?? 'gateway');
});
find('session-external-model-settings').addEventListener('click', () => {
  if (openAgentSettings('model')) selectProvider(composerSelection().provider);
});
function modelSelectionDirty() {
  return modelSettings && (defaultAlias.value !== (modelSettings.configuredDefaultAlias ?? '') ||
    selectedModels.size !== modelSettings.selected.length || [...selectedModels].some((id, index) => id !== modelSettings.selected[index]));
}
function modelDirty() {
  return modelSelectionDirty() || modelNoteEdits.size > 0;
}
const limitLabels = {
  recentMessages: message('chat.recent-messages'), historyBytes: message('chat.history-size-limit'),
  turnConcurrency: message('chat.turn-concurrency'),
  busyInputMode: message('routed.default-send-mode'),
};
const limitsStatus = find('limits-status');
const saveLimits = find('save-limits');
let savedLimits;
const limitInputs = new Map();
function applyLimits({ values, fields, concurrency, busyInputMode }) {
  if (busyInputMode) {
    values = { ...values, busyInputMode };
    fields = { ...fields, busyInputMode: {} };
  }
  if (concurrency) {
    values = { ...values, turnConcurrency: concurrency.value };
    fields = { ...fields, turnConcurrency: { min: concurrency.min, max: concurrency.max, initial: concurrency.initial } };
  }
  savedLimits = values;
  for (const [key, field] of Object.entries(fields)) {
    if (!limitInputs.has(key)) {
      const id = `limit-${key}`;
      const label = node('label', limitLabels[key]);
      label.htmlFor = id;
      const mode = key === 'busyInputMode';
      const input = node(mode ? 'select' : 'input');
      input.id = id;
      if (mode) {
        // A copied option keeps its text but not its language binding, so each one is built from its message key.
        for (const option of sendMode.options) if (option.value) input.append(optionText(message(option.dataset.i18n), option.value));
      } else {
        input.type = 'number';
        input.min = field.min;
        if (field.max !== undefined) input.max = field.max;
        input.required = key !== 'turnConcurrency';
      }
      const range = { min: field.min, max: field.max, initial: field.initial };
      const help = node('small', mode ? message('routed.default-send-mode-help') : key === 'turnConcurrency' ? message('chat.turn-concurrency-help', range)
        : message('chat.range-min-max-default-initial', range));
      help.id = `${id}-help`;
      input.setAttribute('aria-describedby', help.id);
      const row = node('div');
      row.append(label, input, help);
      find('limit-fields').append(row);
      limitInputs.set(key, input);
    }
    limitInputs.get(key).value = key === 'turnConcurrency' && !values[key] ? '' : values[key];
  }
  saveLimits.disabled = stopped;
}
function limitValue(key, input) {
  if (key === 'busyInputMode') return input.value;
  return key === 'turnConcurrency' && !input.value ? 0 : input.valueAsNumber;
}
function limitsDirty() {
  return savedLimits && [...limitInputs].some(([key, input]) => limitValue(key, input) !== savedLimits[key]);
}
find('limits-settings').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (saveLimits.disabled) return;
  saveLimits.disabled = true;
  settingsSaving = true;
  setText(limitsStatus, message('chat.saving'));
  const data = Object.fromEntries([...limitInputs].map(([key, input]) => [key, limitValue(key, input)]));
  for (const input of limitInputs.values()) input.disabled = true;
  try {
    applyLimits(await request('/api/settings/limits', { data }));
    setText(limitsStatus, message('chat.saved'));
  } catch {
    setText(limitsStatus, message('chat.could-not-save-the-turn-limits-check'));
  } finally {
    settingsSaving = false;
    for (const input of limitInputs.values()) input.disabled = stopped;
    saveLimits.disabled = stopped;
  }
});
function discardSettings() {
  if (settingsSaving) return false;
  if (!appearanceDirty() && !modelDirty() && !limitsDirty()) return true;
  if (!window.confirm(t('chat.discard-unsaved-settings'))) return false;
  if (appearanceDirty()) applyAppearance(savedAppearance);
  if (modelDirty()) applyModel(modelSettings);
  if (limitsDirty()) for (const [key, input] of limitInputs) input.value = key === 'turnConcurrency' && !savedLimits[key] ? '' : savedLimits[key];
  [appearanceStatus, modelStatus, limitsStatus].forEach(element => setText(element, ''));
  return true;
}
window.addEventListener('beforeunload', (event) => {
  if (!agentEditor.dirty() && !appearanceDirty() && !modelDirty() && !limitsDirty()) return;
  event.preventDefault();
  event.returnValue = true;
});

const knowledgeSettings = find('knowledge-settings');
const atlasInput = find('atlas-url');
const atlasButton = find('open-atlas');
const knowledgeSettingsStatus = find('knowledge-settings-status');
let savedAtlas = '';
function applyKnowledgeSettings({ atlasUrl, toolbox }) {
  atlasInput.value = savedAtlas = atlasUrl;
  find('knowledge-toolbox').checked = toolbox;
  atlasButton.disabled = !savedAtlas;
}
async function loadKnowledgeSettings() {
  try { applyKnowledgeSettings(await request('/api/settings/knowledge')); }
  catch { setText(knowledgeSettingsStatus, message('chat.could-not-load-knowledge-base-settings-refresh')); }
}
const configuredLabel = (configured) => configured ? message('chat.configured') : message('chat.unconfigured');
async function loadTelegramStatus() {
  const mainStatus = find('telegram-main-status');
  const biStatus = find('telegram-bi-status');
  [mainStatus, biStatus].forEach(element => setText(element, message('ui.loading')));
  try {
    const { main, bi } = await request('/api/jobs');
    setText(mainStatus, configuredLabel(main));
    setText(biStatus, configuredLabel(bi));
  } catch { [mainStatus, biStatus].forEach(element => setText(element, message('chat.could-not-load-refresh-the-page'))); }
}
knowledgeSettings.addEventListener('submit', async (event) => {
  event.preventDefault();
  setText(knowledgeSettingsStatus, message('chat.saving'));
  try {
    applyKnowledgeSettings(await request('/api/settings/knowledge', {
      data: { atlasUrl: atlasInput.value, toolbox: find('knowledge-toolbox').checked },
    }));
    setText(knowledgeSettingsStatus, message('chat.saved-2'));
  } catch (error) { setText(knowledgeSettingsStatus, errorText(error)); }
});
atlasButton.addEventListener('click', () => {
  if (savedAtlas && window.confirm(t('chat.open-atlas-in-a-new-tab'))) {
    window.open(savedAtlas, '_blank', 'noopener,noreferrer');
  }
});

const settingsView = find('settings-view');
const settingsEntry = find('open-settings');
const settingsSections = [...find('settings-nav').querySelectorAll('button')];
const settingsSectionPicker = find('settings-section');
const settingsSectionKey = 'oep.settings.section';
const savedSection = localStorage.getItem(settingsSectionKey);
let activeSettingsSection = savedSection === 'external-helpers' ? 'model' :
  settingsSections.some((entry) => entry.dataset.section === savedSection) ? savedSection : 'assistant';
settingsSectionPicker.replaceChildren(...settingsSections.map((entry) => optionText(message(entry.dataset.i18n), entry.dataset.section)));

function renderSettingsSection() {
  for (const [index, entry] of settingsSections.entries()) {
    const active = entry.dataset.section === activeSettingsSection;
    if (active) {
      entry.setAttribute('aria-current', 'page');
      settingsSectionPicker.options[index].setAttribute('aria-current', 'page');
    } else {
      entry.removeAttribute('aria-current');
      settingsSectionPicker.options[index].removeAttribute('aria-current');
    }
    find(entry.getAttribute('aria-controls')).hidden = !active;
  }
  settingsSectionPicker.value = activeSettingsSection;
}
renderSettingsSection();

const loadCustomMcp = bindMcpSettings(() => projects, () => project);
const loadHostGrants = bindHostGrants();

async function loadMcpSettings() {
  const status = find('mcp-knowledge-status');
  setText(status, message('chat.checking-connection'));
  find('mcp-knowledge-tools').hidden = true;
  try {
    const [server] = await request('/api/settings/mcp');
    setText(status, {
      connected: message('chat.connected'), disabled: message('chat.disabled'), failed: message('chat.could-not-connect-to-the-built-in'),
      needs_auth: message('chat.credentials-required'), pending: message('chat.awaiting-connection'), unconfigured: message('chat.no-knowledge-base-configured'),
    }[server.status]);
    find('mcp-knowledge-tools').hidden = !server.tools.length;
  } catch { setText(status, message('chat.could-not-check-the-connection-refresh-the')); }
}

const { load: loadLlmGateway, signIn: signInLlmGateway } = bindLlmGateway(() => {
  switchSettingsSection('model');
  selectProvider('gateway');
  showSettings();
  find('llm-gateway-upstream-url').focus();
}, receiveModelUpdate, (pending) => {
  companySignInPending = pending;
  renderProviderGatewayStatus();
});
const loadBrowserSearch = bindBrowserSearch();
const loadGatewaySearch = bindGatewaySearch(loadBrowserSearch);
bindWebLookupAudit();

const providerList = find('provider-list');
const providerCheck = find('recheck-providers');
const providersChecked = find('providers-checked');
const helperPane = find('external-helper-pane');
const helperStatus = find('external-helper-settings-status');
let showExternalProviders = false;
let selectedProvider = 'gateway';
let checkingProviders = false;
const externalSettings = bindExternalSettings({
  list: providerList, root: find('external-helper-settings'),
  status: helperStatus, onRender: renderProviders, onChange: () => void refreshAgents().catch(() => {}),
});

function renderProviders() {
  for (const row of providerList.querySelectorAll('[data-helper-row]')) row.hidden = !showExternalProviders;
  const entries = [...providerList.querySelectorAll('button[data-provider]')];
  const active = entries.find((entry) => entry.dataset.provider === selectedProvider && !entry.parentElement.hidden) ?? entries[0];
  for (const entry of entries) {
    const selected = entry === active;
    if (selected) entry.setAttribute('aria-current', 'page');
    else entry.removeAttribute('aria-current');
    find(entry.getAttribute('aria-controls')).hidden = !selected;
  }
  helperPane.hidden = active.dataset.provider === 'gateway';
  modelControls();
}

function selectProvider(provider) {
  if (!showExternalProviders) provider = 'gateway';
  if (provider === selectedProvider) return;
  if (selectedProvider === 'gateway') leaveModelSection();
  selectedProvider = provider;
  setText(helperStatus, '');
  renderProviders();
}

providerList.addEventListener('click', (event) => {
  const entry = event.target.closest('[data-provider]');
  if (entry) selectProvider(entry.dataset.provider);
});
providerCheck.addEventListener('click', async () => {
  if (checkingProviders || providerCheck.disabled) return;
  const providers = showExternalProviders ? [...providerList.querySelectorAll('[data-helper-row] [data-provider]')]
    .map((entry) => entry.dataset.provider) : [];
  checkingProviders = true;
  modelControls();
  setText(providersChecked, message('chat.checking'));
  setText(helperStatus, '');
  try {
    const results = await Promise.allSettled([updateModel('recheck'), providers.length ? externalSettings.recheck(providers) : true]);
    const complete = results.every((result) => result.status === 'fulfilled' && result.value);
    setText(providersChecked, complete ? message('providers.just-checked') : message('providers.check-incomplete'));
    setAttribute(providersChecked, 'title', formatDate(Date.now()));
  } finally {
    checkingProviders = false;
    modelControls();
  }
});

function loadActiveSettingsSection() {
  if (activeSettingsSection === 'input') void voice.refresh();
  if (activeSettingsSection === 'projects') {
    void loadAttachedFolders();
    void loadProjectsRoot();
  }
  if (activeSettingsSection === 'model') {
    void loadLlmGateway();
    loadGatewaySearch();
    loadBrowserSearch();
    if (showExternalProviders) void externalSettings.open();
  }
  if (activeSettingsSection === 'channels') void channelSettings.load();
  if (activeSettingsSection === 'mcp') void loadMcpSettings();
  if (activeSettingsSection === 'host-grants') void loadHostGrants();
  if (activeSettingsSection === 'integrations') void loadTelegramStatus();
}

function switchSettingsSection(section) {
  if (settingsSections.some((entry) => entry.dataset.section === section && entry.hidden)) return false;
  if (section === activeSettingsSection) return true;
  if (!discardSettings()) return false;
  if (activeSettingsSection === 'model') leaveModelSection();
  activeSettingsSection = section;
  localStorage.setItem(settingsSectionKey, section);
  renderSettingsSection();
  loadActiveSettingsSection();
  return true;
}

const previewForm = find('preview-features');
function applyPreviews(enabled) {
  for (const input of previewForm.querySelectorAll('input')) input.checked = enabled.includes(input.value);
  showExternalProviders = enabled.includes('externalAgents');
  document.documentElement.classList.toggle('external-agents-hidden', !showExternalProviders);
  if (!showExternalProviders) selectedProvider = 'gateway';
  renderProviders();
  // The provider list may already be open, for example after the preview was switched on there or when the
  // previews arrive after the settings page opened. Load the helper rows then too.
  if (showExternalProviders && !settingsView.hidden && activeSettingsSection === 'model') void externalSettings.open();
  plugins.showPreviews(enabled);
  for (const section of document.querySelectorAll('[data-workflow-review]')) section.hidden = !enabled.includes('workflows');
  find('preview-self-growth').hidden = !enabled.includes('selfGrowth');
}
previewForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = previewForm.querySelector('button');
  const status = find('preview-status');
  const enabled = [...previewForm.querySelectorAll('input:checked')].map((input) => input.value);
  button.disabled = true;
  try {
    const saved = await request('/api/settings/preview', { data: { enabled } });
    applyPreviews(saved.enabled);
    await refreshAgents();
    setText(status, message('chat.saved'));
  } catch (error) { setText(status, errorText(error)); }
  finally { button.disabled = false; }
});

find('mcp-open-knowledge-settings').addEventListener('click', () => {
  if (openAgentSettings('integrations')) find('knowledge-toolbox').focus();
});

function showSettings() {
  if (!agentEditor.leave() || !closePanel(false)) return;
  plugins.hide();
  for (const id of ['chat-view', 'jobs-view', 'review-view']) find(id).hidden = true;
  for (const id of ['open-chat', 'open-jobs', 'open-review']) find(id).removeAttribute('aria-current');
  settingsView.hidden = false;
  void loadKnowledgeSettings();
  loadActiveSettingsSection();
  settingsEntry.setAttribute('aria-current', 'page');
  if (narrowNavigation.matches) setSidebar(false);
  find('settings-title').focus();
}

settingsEntry.addEventListener('click', showSettings);
find('choose-more-models').addEventListener('click', (event) => {
  event.preventDefault();
  if (switchSettingsSection('model')) {
    selectProvider('gateway');
    showSettings();
  }
});
find('close-settings').addEventListener('click', () => {
  find('open-chat').click();
  if (settingsView.hidden && narrowNavigation.matches) sidebarToggle.focus();
});
for (const id of ['open-chat', 'open-jobs', 'open-review']) {
  find(id).addEventListener('click', (event) => {
    if (!agentEditor.leave() || [...panelTabs.values()].some(({ preview }) => preview?.canClose) && !closePanel(false)) {
      event.stopImmediatePropagation();
      return;
    }
    if (!settingsView.hidden) {
      if (!discardSettings()) {
        event.stopImmediatePropagation();
        return;
      }
      if (activeSettingsSection === 'model') leaveModelSection();
      settingsView.hidden = true;
      settingsEntry.removeAttribute('aria-current');
      if (id === 'open-chat') {
        find('chat-view').hidden = false;
        find(id).setAttribute('aria-current', 'page');
      }
    }
    plugins.hide();
  }, { capture: true });
}
for (const button of settingsSections) {
  button.addEventListener('click', () => switchSettingsSection(button.dataset.section));
}
settingsSectionPicker.addEventListener('change', () => {
  if (!switchSettingsSection(settingsSectionPicker.value)) settingsSectionPicker.value = activeSettingsSection;
});
document.addEventListener('keydown', (event) => {
  if (!event.ctrlKey || event.altKey || event.shiftKey || event.key !== ',') return;
  event.preventDefault();
  showSettings();
});

const narrowNavigation = matchMedia('(max-width: 900px)');
const sidebarToggle = find('toggle-sidebar');
const sidebarContent = find('session-sidebar');
const sidebarIcons = find('sidebar-icons');
const primaryNavigation = find('primary-navigation');

for (const button of primaryNavigation.querySelectorAll('button')) {
  setAttribute(button, 'title', message(button.querySelector('[data-i18n]').dataset.i18n));
}
function setSidebar(open, remember = true) {
  const iconRail = !open && !narrowNavigation.matches;
  const container = iconRail ? sidebarIcons : find('rail-functions');
  const focused = document.activeElement;
  if (primaryNavigation.parentElement !== container) {
    container.insertBefore(primaryNavigation, iconRail ? null : find('rail-plugins'));
  }
  sidebarIcons.hidden = !iconRail;
  sidebarContent.inert = sidebarContent.hidden = !open;
  if (remember) rememberWorkbenchPreference(narrowNavigation.matches ? 'sidebarOverlayOpen' : 'sidebarExpanded', open);
  sidebarToggle.setAttribute('aria-expanded', String(open));
  const label = open ? message('ui.collapse-sidebar') : message('ui.expand-sidebar');
  setAttribute(sidebarToggle, 'aria-label', label);
  setAttribute(sidebarToggle, 'title', label);
  if (primaryNavigation.contains(focused) && (open || iconRail) && focused.checkVisibility()) {
    focused.focus({ preventScroll: true });
  } else if (!open && sidebarContent.contains(focused)) sidebarToggle.focus({ preventScroll: true });
  updatePanelWidth();
}
function restoreSidebar() {
  const narrow = narrowNavigation.matches;
  setSidebar(workbenchPreference(narrow ? 'sidebarOverlayOpen' : 'sidebarExpanded', !narrow), false);
}
function toggleSidebar() {
  setSidebar(sidebarContent.hidden);
}
restoreSidebar();
narrowNavigation.addEventListener('change', restoreSidebar);
panelShell.addEventListener('transitionend', event => {
  if (event.propertyName === '--navigation-width') updatePanelWidth();
});
sidebarToggle.addEventListener('click', toggleSidebar);
document.addEventListener('keydown', event => {
  if (event.defaultPrevented || document.querySelector('dialog[open]')) return;
  if (event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey && event.code === 'KeyB') {
    event.preventDefault();
    if (!event.repeat) {
      toggleSidebar();
      if (narrowNavigation.matches && !sidebarContent.hidden) sidebarToggle.focus();
    }
  } else if (event.key === 'Escape' && narrowNavigation.matches && !sidebarContent.hidden) {
    event.preventDefault();
    setSidebar(false);
    sidebarToggle.focus();
  }
});
document.addEventListener('pointerdown', event => {
  if (narrowNavigation.matches && !sidebarContent.hidden && !sidebarToggle.closest('.navigation').contains(event.target)) {
    setSidebar(false);
  }
});
for (const section of document.querySelectorAll('details.rail-section, #rail-functions, #rail-plugins')) {
  const key = `oep.${section.id}.open`;
  section.open = localStorage.getItem(key) !== 'false';
  section.addEventListener('toggle', () => localStorage.setItem(key, String(section.open)));
}
function syncNavigation() {
  const view = ['chat', 'jobs', 'review'].find((id) => !find(id + '-view').hidden);
  syncProjectControls(sessionAgent(current?.id));
  const visible = 'open-' + view;
  if (visible !== 'open-chat' || panelTabs.get(activeTab)?.preview) closePanel(false);
  for (const entry of ['open-chat', 'open-jobs', 'open-review']) {
    if (entry === visible) find(entry).setAttribute('aria-current', 'page');
    else find(entry).removeAttribute('aria-current');
  }
  if (narrowNavigation.matches) {
    setSidebar(false);
    if (visible === 'open-chat') sessionTitle.focus();
  }
}
// 能力 → 外掛 (Claude Code-style plugins); loads its list when its tab opens.
const agentPluginPanel = bindAgentPlugins(document.getElementById('capabilities-view'));
bindConnectors(document.getElementById('capabilities-view'), () => projects);
const plugins = bindPlugins((view, title, entry) => {
  if (stopped || !settingsView.hidden && !discardSettings() || !agentEditor.leave() || !closePanel(false)) return false;
  leaveModelSection();
  plugins.hide();
  for (const id of ['chat-view', 'jobs-view', 'review-view', 'settings-view']) find(id).hidden = true;
  agentView.hidden = true;
  for (const button of document.querySelectorAll(':is(#primary-navigation, #plugin-navigation) [aria-current]')) button.removeAttribute('aria-current');
  view.hidden = false;
  entry.setAttribute('aria-current', 'page');
  if (narrowNavigation.matches) setSidebar(false);
  title.focus();
  return true;
}, openFeaturePreview, async (id, opener, signal, scope, focus) => {
  if (!knowledge) throw new LocalizedError(message('review.could-not-open-this-review-item-refresh'));
  return knowledge.openBiReview(id, opener, signal, scope, focus);
}, loadCustomMcp, (id, options) => knowledge?.openVault(id, options), async (name, assistantId) => {
  const previous = current?.id;
  const session = await createAgentSession(assistantId);
  if (!session || session.id === previous) return;
  prompt.value = t('capabilities.skill-use-prompt', { name });
  prompt.dispatchEvent(new Event('input', { bubbles: true }));
  prompt.focus();
  prompt.setSelectionRange(prompt.value.length, prompt.value.length);
}, () => knowledge?.open(), async id => {
  await refreshAgents();
  await openProjectChat(id);
}, options => openSecretEntry(options));
find('settings-open-mcp').addEventListener('click', () => plugins.open('mcp'));
// The OEP Knowledge Service signs in with the Marketplace account: show the Marketplace sign-in, then return.
let marketplaceReturn;
document.addEventListener('oep:open-marketplace', (event) => {
  // A plugin page, such as the knowledge base builder, reopens from its own entry; its source picker continues there.
  // The plugin navigation is rebuilt meanwhile, so the entry is found again by its plugin and page.
  const entry = !find('plugin-page-view').hidden && document.querySelector('[data-plugin-page][aria-current]');
  marketplaceReturn = entry ? { plugin: entry.dataset.pluginId, page: entry.dataset.pluginPage } : event.detail?.returnTo;
  plugins.open('share');
});
document.addEventListener('oep:marketplace-signed-in', () => {
  const target = marketplaceReturn;
  marketplaceReturn = undefined;
  if (typeof target === 'string') plugins.open(target);
  else if (target) {
    const entry = [...document.querySelectorAll('#plugin-navigation [data-plugin-page]')]
      .find(item => item.dataset.pluginId === target.plugin && item.dataset.pluginPage === target.page);
    if (entry && !entry.disabled) entry.click();
  }
}, { capture: true });
const builderReview = bindBuilderReview({ openPanel: openFeaturePreview, openWorkflow: (id, opener) => plugins.openWorkflow(id, opener),
  openSkillRevision: (name, title, revision, opener) => plugins.openSkillRevision(name, title, revision, opener),
  refresh: () => { if (current) refresh(current); } });
find('open-python-envs').addEventListener('click', () => void builderReview.pythonEnvironments(find('open-python-envs')));
find('settings-python-envs').addEventListener('click', () => void builderReview.pythonEnvironments(find('settings-python-envs')));
for (const id of ['open-chat', 'open-jobs']) {
  find(id).addEventListener('click', () => { find('review-view').hidden = true; });
}
find('open-review').addEventListener('click', () => {
  plugins.hide();
  for (const id of ['jobs-view', 'chat-view']) find(id).hidden = true;
  find('review-view').hidden = false;
  find('review-title').focus();
  void knowledge?.refreshReviews();
});
find('session-search').addEventListener('input', renderSessions);
find('clear-session-search').addEventListener('click', () => {
  find('session-search').value = '';
  renderSessions();
  find('session-search').focus();
});
document.addEventListener('click', (event) => {
  for (const menu of document.querySelectorAll('#sessions details[open], .agent-row > details[open]')) {
    if (!menu.contains(event.target)) menu.open = false;
  }
});

async function renameSession(session) {
  const title = window.prompt(t('chat.enter-a-session-name'), resolveText(sessionLabel(session)));
  if (title === null) return;
  try {
    const renamed = await request(`${sessionPath(session.id)}/rename`, { data: { title } });
    addSession(renamed);
    renderSessions();
    if (current?.id === session.id) setText(sessionTitle, sessionLabel(renamed));
    sessions.querySelector(`[data-session="${session.id}"]`)?.focus();
  } catch (error) { showError(error); }
}

async function removeSession(session, opener) {
  const card = find('remove-session-card');
  if (card.open) return;
  const path = sessionPath(session.id);
  setText(find('remove-session-question'), message('chat.delete-session', { session: sessionLabel(session) }));
  card.returnValue = 'reject';
  const decision = await new Promise((resolve) => {
    const form = card.querySelector('form');
    const answer = (value) => {
      form.removeEventListener('submit', chosen);
      card.removeEventListener('cancel', dismissed);
      card.removeEventListener('close', closed);
      resolve(value);
    };
    // The answer is taken when it is given. The close event is queued, so one left over from an earlier question can
    // arrive after this one opened and must not answer it.
    const chosen = (event) => answer(event.submitter?.value === 'accept' ? 'accept' : 'reject');
    const dismissed = () => answer('reject');
    const closed = () => { if (!card.open) answer('reject'); };
    form.addEventListener('submit', chosen);
    card.addEventListener('cancel', dismissed);
    card.addEventListener('close', closed);
    card.showModal();
  });
  // The answer comes before the dialog has closed, and closing gives focus back to what was focused before it opened.
  // Return focus to the opener only once the dialog is closed.
  if (card.open) await new Promise((resolve) => card.addEventListener('close', resolve, { once: true }));
  opener.focus({ preventScroll: true });
  try {
    await request(path + '/remove', { data: { decision } });
    if (decision !== 'accept') return;
    drafts.delete(session.id);
    forgetRecall(session.id);
    replies.delete(session.id);
    selections.delete(session.id);
    draftUploads.delete(session.id);
    submitted.delete(session.id);
    const assistant = sessionScopes.get(session.id)?.agentId;
    sessionScopes.delete(session.id);
    knownSessions.delete(session.id);
    if (current?.id === session.id) select(assistantSessions(assistant).at(-1)?.id);
    renderSessions();
    (sessions.querySelector('[aria-current="true"]') ?? find('session-search')).focus();
    setText(find('command-toast'), message('chat.session-deleted'));
  } catch (error) {
    // A refused delete (for example while a reply is running) must stay on screen; the next refresh would clear it.
    if (current) current.requestError = true;
    // The note of an earlier delete under the composer is not about this one, which was refused (1.0.56 field report).
    const toast = find('command-toast');
    if (toast.textContent === resolveText(message('chat.session-deleted'))) setText(toast, '');
    showError(error);
  }
}

/**
 * Opens a conversation that needs a request first: a new one, or one this page has not listed yet. `open` resolves the
 * conversation to select. From the click on, the composer belongs to that conversation. The conversation being left
 * keeps the draft it had, what the owner types meanwhile arrives in the opened conversation, and a message sent
 * meanwhile waits and is sent there (see the composer's submit). Without this, a message sent while the request ran
 * went to the conversation being left. Resolves the opened conversation, or nothing when it could not be opened or
 * the owner opened another conversation first (see leaveArrival).
 */
async function arriveIn(open, fresh = false) {
  // A conversation that is still being opened is given up for this one.
  leaveArrival();
  const origin = current;
  // With no conversation open, the text in the composer is already meant for the one being opened and stays.
  const left = origin ? prompt.value : '';
  const arrival = { fresh, held: false, done: Promise.withResolvers(), origin, left };
  prompt.value = origin ? '' : prompt.value;
  arriving = arrival;
  setControls();
  updateProgress();
  let id;
  let opened;
  let typed;
  try {
    id = await open();
    if (id !== undefined && !stopped && !arrival.abandoned) {
      if (current === origin) {
        typed = prompt.value;
        // select() saves the composer as the draft of the conversation being left.
        prompt.value = left;
      }
      arrival.landing = true;
      select(id);
      if (current?.id === id) opened = id;
    }
  } finally {
    if (arrival.abandoned) keepTyped(arrival, id);
    else if (opened !== undefined) prompt.value = joinLines(prompt.value, typed);
    else if (current === origin) prompt.value = joinLines(left, typed ?? prompt.value);
    if (arriving === arrival) arriving = undefined;
    arrival.done.resolve(opened);
    setControls();
    updateProgress();
  }
  return opened;
}

async function createAgentSession(agentId) {
  const assistant = assistantEntries.find(({ id }) => id === agentId);
  const workspaceId = assistant?.workspaces.find(({ isDefault }) => isDefault)?.id;
  const startingMain = !current && agentId === 'main';
  if (projectBusy || stopped || !workspaceId || !agentEditor.leave()) return;
  find('open-chat').click();
  if (find('chat-view').hidden) return;
  projectBusy = true;
  showError();
  let opened;
  let fallback;
  try {
    opened = await arriveIn(async () => {
      const selection = startingMain ? newSessionSelection : undefined;
      const create = modelSelection => request(sessionsPath(agentId, workspaceId), {
        data: modelSelection ? { modelSelection } : { freezeModel: true },
      });
      let session;
      try { session = await create(selection); }
      catch (error) {
        if (selection?.provider !== 'gateway' || error.detail?.code !== 'unapproved-model') throw error;
        const latest = await request('/api/settings/model');
        updateDraftGatewayModel(latest);
        receiveModelUpdate(latest);
        if (newSessionSelection?.model === selection.model) throw error;
        session = await create(newSessionSelection);
      }
      if (startingMain) {
        fallback = newSessionModelFallback;
        newSessionSelection = undefined;
        newSessionModelFallback = undefined;
      }
      addSession(session, agentId, workspaceId);
      find('session-search').value = '';
      return session.id;
    }, true);
    if (current && current.id === opened && fallback) {
      current.modelFallback = fallback;
      updateSessionAlias();
    }
    if (narrowNavigation.matches) setSidebar(false);
  } catch (error) { showError(error); }
  finally {
    projectBusy = false;
    renderAgents();
    renderSessions();
    setControls();
    if (current) prompt.focus();
  }
  // The owner can switch to another conversation while this one is created; callers then get nothing to fill.
  return opened !== undefined && current?.id === opened ? current : undefined;
}

function joinLines(...parts) {
  return parts.filter(Boolean).join('\n');
}

/**
 * The owner opened another conversation while one was still being created or loaded. The switch wins: the buttons of
 * the other conversations stay usable, and a request that hangs must not keep the owner out of them. Nothing typed is
 * lost. The conversation being left gets back the draft it had at the click, before select() saves the composer for
 * it. What was typed since, sent with Enter or not, belongs to the conversation that was being opened and waits there
 * as its draft (see keepTyped). OEP does not send it by itself: the owner is no longer looking at that conversation.
 * Before this, the switch saved the new conversation's text as the left conversation's draft, over the draft it had,
 * a message sent with Enter was never sent, and the page then jumped to the new conversation.
 */
function leaveArrival() {
  const arrival = arriving;
  if (!arrival || arrival.landing) return;
  arrival.abandoned = true;
  arrival.typed = prompt.value;
  prompt.value = arrival.left;
  arriving = undefined;
  // A message or command held for that conversation is released without being sent (see heldForArrival).
  arrival.done.resolve(undefined);
}

/**
 * Keeps what the owner typed for a conversation they left before it opened. It becomes that conversation's draft. If
 * the conversation could not be opened, it returns to the conversation it was typed in, as it does when the owner
 * stayed. Where neither can take a draft, it is added to the composer, so the text is never dropped.
 */
function keepTyped(arrival, id) {
  const { typed, origin } = arrival;
  if (!typed) return;
  // A draft recalled from a waiting message replaces the saved draft when its conversation opens.
  const takes = (session) => session !== undefined && knownSessions.has(session) && !readRecall(session);
  const addDraft = (session) => drafts.set(session, { ...drafts.get(session), text: joinLines(drafts.get(session)?.text, typed) });
  if (id !== undefined && current?.id === id) prompt.value = joinLines(prompt.value, typed);
  else if (takes(id)) {
    addDraft(id);
    showKeptNote(arrival.held === 'message' ? message('chat.message-kept-as-draft') : message('chat.typed-kept-as-draft'));
  } else if (origin && current?.id === origin.id) prompt.value = joinLines(prompt.value, typed);
  else if (takes(origin?.id)) addDraft(origin.id);
  else prompt.value = joinLines(prompt.value, typed);
}

/**
 * The note that text was kept as the draft of a conversation the owner left is about the switch they just made. It is
 * taken away when they open another conversation or send a message. It used to stay above the composer for good (field
 * report on 1.0.42). A note that something else has put there since is left alone.
 */
let keptNote;
function showKeptNote(text) {
  keptNote = text;
  setText(find('command-toast'), text);
}
function clearKeptNote() {
  if (keptNote === undefined) return;
  const toast = find('command-toast');
  if (toast.textContent === resolveText(keptNote)) setText(toast, '');
  keptNote = undefined;
}

/**
 * Holds a message or a command the owner sent while a conversation is being opened until that conversation is there.
 * The composer is read-only meanwhile. Resolves true when the conversation opened and is the current one, so what was
 * held goes there and never to the conversation being left. One thing is held at a time.
 */
async function heldForArrival(kind = 'message') {
  const arrival = arriving;
  if (!arrival) return true;
  if (arrival.held) return false;
  arrival.held = kind;
  prompt.readOnly = true;
  setControls();
  updateProgress();
  let opened;
  try { opened = await arrival.done.promise; }
  finally { prompt.readOnly = false; }
  return opened !== undefined && current?.id === opened && !arriving;
}
const attachOptions = [...attachMenu.querySelectorAll('button')];
pick.addEventListener('click', () => {
  const open = attachMenu.hidden;
  setAttachMenu(open);
  if (open) attachOptions[0].focus();
});
const attachmentPicker = pick.parentElement;
for (const kind of ['file', 'folder', 'git']) find('attach-' + kind).addEventListener('click', () => selectAttachmentKind(kind));
attachmentPicker.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !attachMenu.hidden) {
    event.preventDefault();
    setAttachMenu(false);
    pick.focus();
  } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    const index = attachOptions.indexOf(document.activeElement);
    setAttachMenu(true);
    const step = event.key === 'ArrowUp' ? -1 : 1;
    const next = index < 0 ? (step < 0 ? attachOptions.length - 1 : 0) : (index + step + attachOptions.length) % attachOptions.length;
    attachOptions[next].focus();
  }
});
attachmentPicker.addEventListener('focusout', (event) => {
  if (!attachmentPicker.contains(event.relatedTarget)) setAttachMenu(false);
});
document.addEventListener('click', (event) => {
  if (!attachmentPicker.contains(event.target)) setAttachMenu(false);
});
find('project-reference-button').addEventListener('click', () =>
  void attachItems((context, counts) => selectLocalItems(context, counts, { folder: find('project-read-folder').value }, { route: '/references' }),
    () => { find('project-read').open = false; }));
attachPastedPaths.addEventListener('click', () => {
  const context = current;
  const paste = context?.pathPaste;
  if (!paste) return;
  void attachItems((context, counts) => selectLocalItems(context, counts, { paths: paste.paths }), () => {
    if (prompt.value.slice(paste.start, paste.start + paste.text.length) === paste.text) {
      prompt.setRangeText('', paste.start, paste.start + paste.text.length, 'end');
    }
    context.pathPaste = undefined;
    prompt.focus();
  });
});
fileInput.addEventListener('change', () => {
  void upload([...fileInput.files]);
  fileInput.value = '';
});
const canDrop = (target) => !pick.disabled && !chatView.hidden && !find('composer').hidden &&
  chatView.contains(target) && !target.closest?.('dialog');
document.addEventListener('dragover', (event) => {
  if (!event.dataTransfer?.types.includes('Files')) return;
  event.preventDefault();
  const allowed = canDrop(event.target);
  event.dataTransfer.dropEffect = allowed ? 'copy' : 'none';
  chatView.classList.toggle('dragging', allowed);
}, true);
chatView.addEventListener('dragleave', (event) => {
  if (!chatView.contains(event.relatedTarget)) chatView.classList.remove('dragging');
});
document.addEventListener('dragend', () => chatView.classList.remove('dragging'), true);
document.addEventListener('drop', (event) => {
  chatView.classList.remove('dragging');
  if (!event.dataTransfer?.types.includes('Files')) return;
  event.preventDefault();
  if (!canDrop(event.target)) return;
  const items = [...event.dataTransfer.items].filter((item) => item.kind === 'file');
  const folders = [];
  const files = items.length ? items.flatMap((item) => {
    const entry = item.webkitGetAsEntry?.();
    if (entry?.isDirectory) { folders.push(entry.name); return []; }
    const file = item.getAsFile();
    return file ? [file] : [];
  }) : [...event.dataTransfer.files];
  void upload(files, folders);
}, true);
document.addEventListener('oep-desktop-drop', (event) => {
  chatView.classList.remove('dragging');
  if (canDrop(event.target)) {
    void attachItems((context, counts) => selectLocalItems(context, counts, { paths: JSON.parse(event.detail) }));
  }
});
prompt.addEventListener('paste', (event) => {
  const data = event.clipboardData;
  if (!data || pick.disabled) return;
  const files = [...data.files];
  if (!files.length) {
    for (const item of data.items) {
      if (item.kind === 'file') {
        const file = item.getAsFile();
        if (file) files.push(file);
      }
    }
  }
  const text = data.getData('text/plain');
  const paths = files.length ? [] : pastedLocalPaths(text);
  if (!files.length && !paths.length) return;
  event.preventDefault();
  const start = prompt.selectionStart;
  // Use the browser's editing command to keep selection, maxlength and undo behavior.
  if (text && !document.execCommand('insertText', false, text)) {
    const { selectionStart, selectionEnd, maxLength, value } = prompt;
    const space = maxLength - (value.length - (selectionEnd - selectionStart));
    const inserted = text.replace(/\r\n?/g, '\n').slice(0, Math.max(space, 0));
    prompt.setRangeText(inserted, selectionStart, selectionEnd, 'end');
    prompt.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertFromPaste', data: inserted }));
  }
  if (files.length) void upload(files.map(namePastedFile));
  else {
    current.pathPaste = { paths, start, text: prompt.value.slice(start, prompt.selectionEnd) };
    setControls();
  }
});
prompt.addEventListener('input', () => {
  if (current) saveRecallComposer(current);
  const paste = current?.pathPaste;
  if (paste && prompt.value.slice(paste.start, paste.start + paste.text.length) !== paste.text) {
    current.pathPaste = undefined;
    setControls();
  }
});
const executeCommand = bindCommands(prompt, find('slash-palette'), find('command-toast'), {
  async '/new'() {
    const previous = current?.id;
    const created = await createAgentSession(sessionScopes.get(current?.id)?.agentId ?? 'main');
    if (created && created.id !== previous) return { text: message('chat.session-created') };
  },
  async '/stop'() {
    await stopTurn();
    return { text: message('chat.stop-requested') };
  },
  async '/model'(alias) {
    const context = current;
    if (!modelSettings?.aliases.some((entry) => entry.alias === alias)) throw new LocalizedError(message('chat.enter-an-approved-model-name'));
    const previous = knownSessions.get(context.id)?.alias;
    async function change(value) {
      const session = await request(context.path + '/model', { data: { alias: value } });
      if (current === context) {
        context.modelFallback = undefined;
        knownSessions.set(session.id, session);
        updateSessionAlias();
      }
    }
    await change(alias);
    return {
      text: message('chat.model-switched-2'),
      undo: previous && previous !== alias ? () => change(previous) : undefined,
    };
  },
  async '/theme'(value) {
    if (!['light', 'dark'].includes(value)) throw new LocalizedError(message('chat.enter-light-or-dark'));
    const previous = savedAppearance.theme;
    async function change(next) {
      applyAppearance(await request('/api/settings/appearance', { data: { theme: next, density: savedAppearance.density } }));
      localStorage.removeItem('oep.theme');
    }
    await change(value);
    return { text: message('chat.theme-switched'), undo: previous !== value ? () => change(previous) : undefined };
  },
  '/attach'() {
    if (pick.disabled) throw new LocalizedError(message('chat.could-not-select-attachments-open-a-session'));
    setAttachMenu(true);
    attachOptions[0].focus();
  },
  async '/ask'(argument) {
    const [, vault, question] = /^(\S+)\s+([\s\S]+)$/.exec(argument) ?? [];
    if (!vault) throw new LocalizedError(message('chat.enter-a-knowledge-base-id-and-a'));
    if (!knowledge) throw new LocalizedError(message('chat.no-knowledge-base-configured-check-the-integration'));
    if (!current) throw new LocalizedError(message('chat.could-not-select-attachments-open-a-session'));
    await knowledge.ask(vault, question, `${current.path}/knowledge-ask`);
  },
  '/clear-search'() {
    const search = find('session-search');
    const previous = search.value;
    find('clear-session-search').click();
    prompt.focus();
    return { text: message('chat.session-search-cleared'), undo: previous ? () => {
      search.value = previous;
      renderSessions();
    } : undefined };
  },
}, (error) => {
  if (current) current.requestError = Boolean(error);
  showError(error);
// A command typed while a conversation is being opened waits for it and acts on it, not on the conversation being
// left (`/stop` stopped the old conversation's turn). Commands that concern no conversation run at once.
}, (name) => ['/new', '/theme', '/help', '/clear-search'].includes(name) || heldForArrival('command'), pluginCommands);

// Why a Claude Code turn left a plugin MCP server out (run.externalPlugins.paused[].reason).
const pausedReasons = {
  'program-changed': () => message('chat.helper-plugin-paused-program-changed'),
  refused: () => message('chat.helper-plugin-paused-refused'),
  variable: () => message('chat.helper-plugin-paused-variable'),
  'secret-missing': () => message('chat.helper-plugin-paused-secret-missing'),
  unavailable: () => message('chat.helper-plugin-paused-unavailable'),
};
// `/plugin:command` entries of the composer agent's enabled plugins: on Gateway and Codex turns OEP expands them; on Claude
// Code turns the helper runs them itself (or OEP expands them for a Claude Code too old to load plugins).
const pluginCommandLists = new Map();
function pluginCommands(update) {
  const id = composerAssistant()?.id;
  if (!id || !['gateway', 'claude_code', 'codex_cli'].includes(composerSelection().provider)) return [];
  const cached = pluginCommandLists.get(id);
  if (!cached || Date.now() - cached.at > 15_000) {
    pluginCommandLists.set(id, { at: Date.now(), commands: cached?.commands ?? [] });
    void request('/api/agent-plugins/-/commands/' + encodeURIComponent(id)).then(({ commands }) => {
      const changed = JSON.stringify(commands) !== JSON.stringify(pluginCommandLists.get(id)?.commands);
      pluginCommandLists.set(id, { at: Date.now(), commands });
      if (changed) update();
    }).catch(() => {});
  }
  return cached?.commands ?? [];
}

prompt.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' || event.shiftKey || composing(event)) return;
  event.preventDefault();
  // Enter during the opening of a conversation is kept: the submit waits for that conversation.
  if (arriving) find('composer').requestSubmit();
  else if (!send.disabled) find('composer').requestSubmit(send);
  else if (!sendWhileRunning.hidden && !sendWhileRunning.disabled) find('composer').requestSubmit(sendWhileRunning);
});
// Keys while a turn runs, as in Codex: Esc stops the turn (pending merged messages then run next), Tab sends the typed
// message after this turn (排在後面), and Alt+Up takes the latest waiting message back into the composer to edit it.
// Tab keeps its normal focus move when the composer is empty or no turn runs. The slash palette keeps its own keys.
prompt.addEventListener('keydown', (event) => {
  if (composing(event) || !find('slash-palette').hidden) return;
  const running = !sendWhileRunning.hidden && !sendWhileRunning.disabled;
  if (event.key === 'Escape' && !cancelTurn.hidden && !cancelTurn.disabled) {
    event.preventDefault();
    cancelTurn.click();
  } else if (event.key === 'Tab' && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey && running &&
      prompt.value.trim() && !prompt.value.startsWith('/')) {
    event.preventDefault();
    sendMode.value = 'queue';
    find('composer').requestSubmit(sendWhileRunning);
  } else if (event.key === 'ArrowUp' && event.altKey && current?.recall?.pending) {
    event.preventDefault();
    void finishRecall(current);
  } else if (event.key === 'ArrowUp' && event.altKey && !prompt.value && current) {
    const latest = waitingRouted(current.state?.routed).findLast(item => item.decision === 'queue');
    if (!latest) return;
    event.preventDefault();
    void takeBackWaiting(current, latest);
  }
});

function composing(event) {
  return event.isComposing || event.keyCode === 229;
}

async function takeBackWaiting(context, item) {
  if (context.rerouting || stopped || !item.draft || context.recall?.pending) return;
  const available = new Set(context.state.attachments.map(({ id }) => id));
  if (item.draft.attachments.some(id => !available.has(id) && !context.selected.has(id))) {
    context.requestError = true;
    showError(message('server.session-attachment-not-found'));
    refresh(context);
    return;
  }
  const { text, attachments, workbook } = item.draft;
  const pending = { id: item.id, revision: item.revision, token: crypto.randomUUID(), draft: { text, attachments, workbook }, reply: item.reply,
    route: item.reason.endsWith('-interrupt') ? 'interrupt' : item.decision };
  context.recall = { pending, composer: composerSnapshot(context) };
  try { persistRecall(context); }
  catch {
    context.recall = undefined;
    context.requestError = true;
    showError(message('routed.recall-storage-unavailable'));
    return;
  }
  prompt.focus();
  await finishRecall(context);
}

function recallKey(id) { return 'oep.recalledDraft.' + id; }

function forgetRecall(id) {
  try { sessionStorage.removeItem(recallKey(id)); } catch { /* Storage may be unavailable. */ }
}

function readRecall(id) {
  try { return JSON.parse(sessionStorage.getItem(recallKey(id))); }
  catch { return null; }
}

function persistRecall(context) {
  sessionStorage.setItem(recallKey(context.id), JSON.stringify(context.recall));
}

function composerSnapshot(context) {
  return { text: prompt.value, route: sendMode.value,
    workbook: context.draftWorkbook, reply: replies.get(context.id), attachments: [...context.selected.keys()] };
}

function saveRecallComposer(context) {
  if (!context.recall || context.restoreRecall) return;
  context.recall.composer = composerSnapshot(context);
  try { persistRecall(context); } catch { /* The last saved transfer can still be reconciled on reload. */ }
}

function insertRoutedDraft(context, { draft, reply, route }) {
  const files = new Map(context.state.attachments.map(file => [file.id, file]));
  // The recalled text and edits made while its request ran meet only after the server commits the recall.
  prompt.value = [draft.text, prompt.value].filter(Boolean).join('\n\n');
  context.draftWorkbook ||= draft.workbook;
  if (route) sendMode.value = route;
  for (const id of draft.attachments) if (files.has(id)) context.selected.set(id, files.get(id));
  if (reply && !replies.has(context.id)) replies.set(context.id, reply);
  renderReply();
  updateAttachmentCount();
  prompt.focus();
}

async function finishRecall(context) {
  const pending = context.recall?.pending;
  if (!pending || context.rerouting || stopped) return;
  context.rerouting = true;
  context.recallRetry = false;
  setControls();
  try {
    const { id, revision, token } = pending;
    const routed = await request(`${context.path}/routed-messages`, {
      data: { id, action: 'recall', revision, token }, signal: context.abort?.signal,
    });
    if (current !== context) return;
    context.state.routed = [...(context.state.routed ?? []).filter(entry => entry.id !== id), routed];
    context.recall.pending = undefined;
    insertRoutedDraft(context, pending);
    context.requestError = false;
    saveRecallComposer(context);
  } catch (error) {
    if (current !== context) return;
    if (error instanceof RequestError && error.status < 500) {
      if (error.detail?.code === 'routed-message-busy') context.recallRetry = true;
      else {
        context.recall.pending = undefined;
        saveRecallComposer(context);
      }
    }
    context.requestError = true;
    showError(error instanceof RequestError && error.detail?.code === 'routed-message-used' ? message('routed.recall-already-sent') : error);
  } finally {
    context.rerouting = false;
    if (current === context && context.state) render(context);
    refresh(context);
  }
}

async function restoreUnsent(context, runId) {
  if (context.rerouting || context.recall?.pending || stopped) return;
  context.rerouting = true;
  try {
    // The server restores a message once. The token names this request, so sending it again after a lost answer still
    // gets the text; it is kept until the server has answered.
    const tokens = context.restoreTokens ??= new Map();
    if (!tokens.has(runId)) tokens.set(runId, crypto.randomUUID());
    const draft = await request(`${context.path}/unsent-turn`, { data: { id: runId, token: tokens.get(runId) } });
    tokens.delete(runId);
    if (current === context) {
      insertRoutedDraft(context, draft);
      saveRecallComposer(context);
    }
  } catch (error) {
    if (error instanceof RequestError) context.restoreTokens?.delete(runId);
    if (current === context) { context.requestError = true; showError(error); }
  } finally {
    context.rerouting = false;
    if (current === context && context.state) render(context);
    refresh(context);
  }
}

async function copyRoutedMessage(context, id) {
  if (context.rerouting || context.recall?.pending || stopped) return;
  context.rerouting = true;
  try {
    const draft = await request(`${context.path}/routed-messages`, { data: { id, action: 'copy' } });
    if (current === context) {
      insertRoutedDraft(context, draft);
      saveRecallComposer(context);
    }
  } catch (error) {
    if (current === context) { context.requestError = true; showError(error); }
  } finally {
    context.rerouting = false;
    if (current === context && context.state) render(context);
  }
}

window.addEventListener('pagehide', () => { if (current) saveRecallComposer(current); });
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !event.defaultPrevented && !event.target.closest?.('dialog[open]') &&
      !chatView.hidden && !find('composer').hidden && !prompt.disabled) {
    find('shortcuts').open = false;
    prompt.focus();
  }
});
find('composer').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (prompt.value.startsWith('/')) { await executeCommand(); return; }
  if (!current && !arriving) {
    // First message with no session open: start a Main session. The message waits for it like any other message
    // sent while a conversation is being created.
    if (send.disabled || !prompt.value.trim()) return;
    void createAgentSession('main');
    if (!arriving) return;
  }
  if (arriving) {
    // Sent while a conversation is being created or opened: the message waits and goes to that conversation, never
    // to the one being left. Nothing is sent when the conversation could not be opened; the text stays in the composer.
    if (!prompt.value.trim() || !await heldForArrival()) return;
    setControls();
  }
  const whileRunning = send.disabled && !sendWhileRunning.hidden && !sendWhileRunning.disabled;
  if ((send.disabled && !whileRunning) || !prompt.value.trim() || !current) return;
  clearKeptNote();
  const context = current;
  const reference = replies.get(context.id);
  const previous = context.recall?.submission ?? submitted.get(context.id);
  const data = { text: prompt.value, attachments: [...context.selected.keys()], replyTo: reference?.id,
    ...(context.draftWorkbook && { workbook: true }) };
  if (sendMode.value) data.route = sendMode.value;
  const signature = JSON.stringify(data);
  const submission = previous?.signature === signature ? previous : { id: crypto.randomUUID(), signature };
  const { id } = submission;
  if (context.recall) {
    context.recall.composer = composerSnapshot(context);
    context.recall.submission = submission;
    try { persistRecall(context); }
    catch { showError(message('routed.recall-storage-unavailable')); return; }
  }
  submitted.set(context.id, submission);
  sending = true;
  context.requestError = false;
  showError();
  setControls();
  try {
    const route = `${context.path}/turns`;
    const result = await submitTurn(route, { id, ...data });
    if (result.modelFallback) {
      context.modelFallback = result.modelFallback;
      const session = knownSessions.get(context.id);
      if (session) knownSessions.set(context.id, { ...session, alias: result.modelFallback });
      if (current === context) updateSessionAlias();
    }
    submitted.delete(context.id);
    if (replies.get(context.id) === reference) replies.delete(context.id);
    if (current === context) renderReply();
    drafts.delete(context.id);
    forgetRecall(context.id);
    context.recall = undefined;
    if (current === context) {
      sendMode.value = '';
      context.draftWorkbook = undefined;
    }
    if (result.routed) {
      // Routed while a turn runs: merged into it or started in a new conversation; no new turn in this one.
      if (context.state) context.state.routed = [...(context.state.routed ?? []).filter(({ id: prior }) => prior !== id), result.routed];
    } else if (!context.state?.runs.some((run) => run.id === id)) {
      context.pendingID = id;
      context.pendingAt = Date.now();
    }
    data.attachments.forEach(id => context.draftUploads.delete(id));
    context.selected.clear();
    context.fileKey = undefined;
    if (current === context) {
      updateAttachmentCount();
      // A turn may still run, so the owner can already be typing the next message: keep anything new.
      if (prompt.value === data.text) prompt.value = '';
      updateProgress();
    }
  } catch (error) {
    if (error instanceof RequestError) submitted.delete(context.id);
    if (current === context) {
      if (error.detail?.code === 'gateway-unavailable') gatewayUnavailable = true;
      context.requestError = true;
      showError(error instanceof RequestError ? error : message('chat.delivery-could-not-be-confirmed-send-the'));
    }
  } finally {
    sending = false;
    setControls();
    refresh(context);
  }
});
// The server queues a message behind a running turn. While the previous turn is still being reconciled it answers
// turn-pending; the same message (same ID) is resent quietly for up to 30 seconds instead of showing an error. A
// connection reset or a service that is restarting answers nothing readable: the same message is then sent again too
// (see turn-submit.js), because the server answers a repeated ID with the turn it already has.
function submitTurn(route, data, attempts = 30) {
  return submitWithResend(() => request(route, { data }), { stopped: () => stopped, pendingAttempts: attempts });
}

find('turn-continue-button').addEventListener('click', () => {
  if (send.disabled || continueBar.hidden) return;
  prompt.value = message('chat.continue-build-text', { drafts: continueBar.dataset.drafts });
  continueBar.hidden = true;
  find('composer').requestSubmit();
});

async function stopTurn() {
  const context = current;
  const id = runningID(context);
  if (!id || context.cancelling) throw new LocalizedError(message('chat.theres-no-active-turn-to-stop'));
  context.cancelling = true;
  setControls();
  try {
    const run = await request(`${context.path}/cancel-turn`, { data: { id } });
    if (current === context && context.state) {
      context.state.runs = [...context.state.runs.filter((prior) => prior.id !== id), run];
      render(context);
      prompt.focus();
    }
  } finally {
    context.cancelling = false;
    setControls();
    refresh(context);
  }
}
cancelTurn.addEventListener('click', () => void stopTurn().catch(showError));
document.addEventListener('keydown', (event) => {
  if (event.ctrlKey && event.shiftKey && event.code === 'KeyS' && !cancelTurn.hidden && !find('chat-view').hidden) {
    event.preventDefault();
    cancelTurn.click();
  }
});
const stopDialog = find('stop-dialog');
stop.addEventListener('click', () => stopDialog.showModal());
stopDialog.addEventListener('submit', async event => {
  if (event.submitter?.value !== 'stop') return;
  event.preventDefault();
  if (stop.disabled) return;
  stop.disabled = true;
  stopDialog.close();
  try {
    await request('/api/stop', { data: {} });
    stopped = true;
    current?.events.close();
    current?.abort.abort();
    attention?.stop();
    setText(connection, message('chat.service-stopped'));
    knowledge?.disable();
    renderSessions();
    setControls();
  } catch (error) {
    showError(error);
    stop.disabled = false;
  }
});

function legacyKnowledgeLink(hash) {
  return hash === '#knowledge' || new URLSearchParams(hash.slice(1)).get('view') === 'knowledge';
}

const showProductDocs = bindProductDocs();
const openSecretEntry = bindSecretEntry();
const renderChatProposals = bindChatProposals({
  project: openProjectDialog,
  application: (preview, continuation, decline) => plugins.reviewProposal(preview, continuation, decline),
  market: (item, continuation, opener, decline) => plugins.openMarketProposal(item, continuation, opener, decline),
  mcp: (offer, opener) => {
    plugins.open('mcp');
    loadCustomMcp.propose(offer, opener);
  },
  git: offer => knowledge.proposeSubscription(offer),
  open: section => plugins.open(section),
  builder: (offer, opener) => builderReview.openProposal(offer, opener),
  secret: openSecretEntry,
});
const showDoctorTarget = bindDoctor(area => {
  if (area === 'mcp' || area === 'plugins' || area === 'marketplace') {
    plugins.open(area === 'marketplace' ? 'share' : area);
    if (area === 'marketplace') find('share-open-connection').focus();
    return;
  }
  const section = { gateway: 'model', search: 'model', 'web-reading': 'runtime', settings: 'runtime',
    helpers: 'model', maintenance: 'about', backups: 'about', versions: 'about' }[area];
  if (!section || !switchSettingsSection(section)) return;
  showSettings();
  if (settingsView.hidden) return;
  if (section === 'model') selectProvider(area === 'helpers' && showExternalProviders ? 'codex_cli' : 'gateway');
  const target = find({ search: 'test-search', helpers: 'external-helper-settings',
    maintenance: 'open-doctor', backups: 'open-doctor', versions: 'about-details' }[area] ?? 'settings-' + section + '-title');
  if (target) { target.tabIndex = -1; target.focus(); }
}, () => showProductDocs('#oep-doc=1.0.18/operations/upgrade'), externalSettings.install);
bindIssueReport();
window.addEventListener('hashchange', () => {
  const hash = location.hash;
  // A reply's link to an assistant (Main points the owner to one that works only in its own conversation, 2026-12-13)
  // opens that assistant's most recent conversation, or its first.
  const assistant = /^#assistant=([a-z0-9][a-z0-9_-]{0,79})$/.exec(hash)?.[1];
  if (assistant) {
    history.replaceState(null, '', '/');
    const entry = assistantEntries.find(({ id, state }) => id === assistant && state === 'active');
    if (entry) void openProjectChat(entry.id);
    else showError(message('chat.assistant-link-unavailable'));
    return;
  }
  showProductDocs(hash);
  showDoctorTarget(hash);
  if (/^#(?:oep-doc=|doctor=)/.test(hash)) history.replaceState(null, '', '/');
  if (!knowledge || !legacyKnowledgeLink(hash)) return;
  plugins.open('knowledge');
  history.replaceState(null, '', '/');
});

try {
  const pairedLaunch = new URLSearchParams(location.hash.slice(1)).has('pair');
  // A desktop notification can reopen the workbench at an item; connect() clears the address.
  const attentionLink = attentionTarget(location.hash);
  const docsLink = location.hash;
  const legacyKnowledge = legacyKnowledgeLink(location.hash) ||
    ['oep.activeView', 'oep.view'].some(key => localStorage.getItem(key) === 'knowledge');
  const bootstrap = await connect();
  restoreSidebar();
  commandBlocks.restore();
  if (!localStorage.getItem('oep.locale') && bootstrap.setupLocale) {
    setLocale(bootstrap.setupLocale);
    find('menu-locale').value = getLocale();
  }
  projects = bootstrap.projects;
  attachmentPolicy = bootstrap.attachments;
  applyPreviews(bootstrap.previewFeatures);
  await voice.loadSettings();
  void voice.refresh(true);
  const openGatewaySetup = bindGatewaySetup(bootstrap.gatewaySetup, bootstrap.gatewayHandoffStage, bootstrap.gatewaySetupAddress, bootstrap.gatewayRemoteSetup,
    bootstrap.gatewayBuiltinSetup, signInLlmGateway);
  bindGatewaySettings(openFeaturePreview, closeTab, loadLlmGateway, signInLlmGateway, openGatewaySetup);
  if (bootstrap.gatewayBuiltinActive || bootstrap.gatewayBuiltinSetup) void loadLlmGateway();
  bindGatewayDetect('gateway-detect', 'gateway-status');
  bindGatewayDetect('llm-gateway-use', 'llm-gateway-message', { builtin: true }, loadLlmGateway);
  plugins.connect();
  setText(connection, message('chat.connected'));
  setText(model, bootstrap.alias);
  request('/api/settings/limits').then(applyLimits).catch(() => { setText(limitsStatus, message('chat.could-not-load-the-turn-limits-refresh')); });
  const modelBootstrap = request('/api/settings/model').then((value) => {
    applyModel(value);
    return value;
  }).catch(() => { setText(modelStatus, message('chat.could-not-load-model-settings-refresh-the')); });
  request('/api/settings/projects').then((entries) => {
    projectFolders = entries;
    folderProject.replaceChildren(...entries.filter(({ id }) => id === 'default').map(entry => optionText(projectLabel(entry), entry.id)));
    displayProjectFolders();
    updateProjectRead();
  }).catch(() => { setText(folderStatus, message('chat.could-not-load-project-folders-refresh-the')); });
  request('/api/settings/about').then(({ version, license, pin, root }) => {
    const topVersion = find('top-version');
    if (typeof version === 'string' && version) {
      topVersion.textContent = 'v' + version.replace(/-preview$/, '');
      topVersion.hidden = false;
    }
    const details = find('about-details');
    for (const [term, value] of [[message('chat.oep-version'), version], [message('chat.data-directory'), root], [message('chat.pinned-opencode-version'), pin], [message('chat.license'), license]]) {
      details.append(node('dt', term), node('dd', value));
    }
    const repository = 'https://github.com/dragon0816/OpenCode-Engineer-Platform';
    for (const [label, path] of [[message('chat.help'), '/blob/main/README.md'], [message('chat.workbench-documentation'), '/blob/main/docs/GUI_LAYOUT.md']]) {
      const link = node('a', label);
      link.href = repository + path;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      details.append(node('dt', label));
      const description = node('dd');
      description.append(link);
      details.append(description);
    }
  }).catch(() => { setText(find('about-status'), message('chat.could-not-load-version-information-refresh-the')); });
  request('/api/settings/runtime').then((runtime) => {
    setText(find('runtime-status'), runtime.compatible ? message('chat.the-pinned-version-passed-startup-checks') : message('chat.the-running-version-differs-from-the-pinned'));
    const details = find('runtime-details');
    for (const [name, value] of [[message('chat.pinned-opencode-version'), runtime.pin], [message('chat.running-version'), runtime.version]]) {
      details.append(node('dt', name), node('dd', value));
    }
    const fingerprints = find('runtime-fingerprints');
    for (const [name, value] of [
      [message('chat.commit-hash'), runtime.commit],
      [message('chat.interface-hash'), runtime.openapi], [message('chat.windows-executable-hash'), runtime.binary], [message('chat.client-hash'), runtime.client],
    ]) {
      fingerprints.append(node('dt', name), node('dd', value));
    }
    setText(find('knowledge-configured'), configuredLabel(runtime.knowledgeConfigured));
    setText(find('telegram-configured'), message('chat.telegram-integration', { status: configuredLabel(runtime.telegramConfigured) }));
  }).catch(() => {
    setText(find('runtime-status'), message('chat.could-not-load-runtime-information-refresh-the'));
    setText(find('knowledge-configured'), message('chat.could-not-load-refresh-the-page'));
  });
  request('/api/settings/appearance').then((appearance) => {
    applyAppearance(appearance);
    appearanceSave.disabled = stopped;
  }).catch(() => { setText(appearanceStatus, message('chat.could-not-load-appearance-settings-refresh-the')); });
  const savedProject = localStorage.getItem('oep.activeProject');
  if (projects.some(({ id }) => id === savedProject)) project = savedProject;
  const { agents: startingAgents, externalModels: startingModels, projectsWithoutOrchestrator: startingOrphans } = await request('/api/agents');
  await Promise.all(startingAgents.flatMap((assistant) => assistant.workspaces.map(async (workspace) => {
    const entries = await request(sessionsPath(assistant.id, workspace.id));
    for (const session of entries) addSession(session, assistant.id, workspace.id);
  })));
  // Publish assistant actions in the same render as the restored conversation and project controls.
  updateAgents(startingAgents, startingModels, startingOrphans);
  const saved = localStorage.getItem('oep.activeSession') ?? localStorage.getItem(`oep.activeSession.${project}`);
  const recent = assistantSessions('main').at(-1);
  renderSessions();
  select(knownSessions.has(saved) ? saved : recent?.id);
  const gatewayApply = confirmGatewayApply(bootstrap.instance);
  if (gatewayApply) {
    find('menu-locale').value = getLocale();
    switchSettingsSection('model');
    selectProvider('gateway');
    showSettings();
    if (gatewayApply === 'check') void checkSavedGateway(find('gateway-saved-check'));
    else void modelBootstrap.then((value) => { if (value) setText(modelStatus, message('gateway.applied')); });
  }
  if (pairedLaunch) void modelBootstrap.then((value) => value && confirmModelApply(value))
    .catch(() => { setText(modelStatus, message('chat.could-not-load-model-settings-refresh-the')); });
  stop.disabled = find('new-agent').disabled = find('new-project').disabled = false;
  const openScheduledConversation = async ({ sessionId, assistantId, workspaceId }) => {
    const entries = await request(sessionsPath(assistantId, workspaceId));
    const session = entries.find(({ id }) => id === sessionId);
    if (!session) throw new LocalizedError(message('server.session-unavailable'));
    addSession(session, assistantId, workspaceId);
    find('open-chat').click();
    if (!find('chat-view').hidden) select(session.id);
    renderSessions();
  };
  bindJobs(openFeaturePreview, openScheduledConversation, plugins.openWorkflow);
  attention = bindAttention({ open: (target, opener) => {
    if (stopped) return;
    if (target.view === 'review') find('open-review').click();
    else if (target.view === 'plugin') void plugins.openPlugin(target.plugin).catch(showError);
    else if (target.view === 'capabilities') {
      plugins.open('workflows');
      if (target.workflow) void Promise.resolve(plugins.openWorkflow(target.workflow, opener)).catch(showError);
    } else if (target.view === 'session') {
      void openScheduledConversation({ sessionId: target.session, assistantId: target.assistant, workspaceId: target.workspace })
        .catch(showError);
    }
  } });
  attention.connect();
  const pendingSchedules = find('review-scheduled-tasks');
  const drawScheduledReviews = () => {
    const body = pendingSchedules.querySelector('div');
    body.replaceChildren();
    void scheduleHistory(body, undefined, { pendingOnly: true, openConversation: openScheduledConversation,
      openWorkflow: plugins.openWorkflow, updated: async () => {} }).then(() => { pendingSchedules.hidden = body.hidden; });
  };
  find('open-review').addEventListener('click', drawScheduledReviews);
  find('review-refresh').addEventListener('click', drawScheduledReviews);
  if (bootstrap.knowledge) {
    knowledge = bindKnowledge(openFeaturePreview, () => closePanel(false), () => current?.path,
      () => plugins.open('knowledge'), refreshAgents);
    if (legacyKnowledge) {
      plugins.open('knowledge');
      for (const key of ['oep.activeView', 'oep.view']) if (localStorage.getItem(key) === 'knowledge') localStorage.removeItem(key);
    }
    find('open-review').hidden = false;
  }
  find('open-chat').addEventListener('click', () => {
    find('jobs-view').hidden = true;
    find('chat-view').hidden = false;
    if (!narrowNavigation.matches) find('open-chat').focus();
  });
  for (const id of ['open-chat', 'open-jobs', 'open-review']) find(id).addEventListener('click', syncNavigation);
  if (attentionLink) attention.show(attentionLink);
  showProductDocs(docsLink);
  showDoctorTarget(docsLink);
  if (bootstrap.gatewaySetupSuggested && !attentionLink && (!docsLink || pairedLaunch)) openGatewaySetup();
  window.setInterval(() => {
    if (!stopped && !document.hidden) {
      void refreshAgents().catch(() => {});
      void request('/api/settings/model').then(receiveModelUpdate).catch(() => {});
    }
  }, 10_000);
} catch (error) {
  setText(connection, message('chat.disconnected'));
  showError(error instanceof RequestError && error.status === 401 ? message('chat.double-click-the-windows-launcher-to-open') : error);
}
