import { errorText, request } from './api.js';
import { formatDate, message, resolveText, setText, t } from './i18n.js';
import { confirmExternal } from './external-helpers.js';

const statuses = {
  queued: message('delegations.status.queued'),
  awaiting_confirmation: message('externalHelpers.confirm.awaiting'),
  running: message('delegations.status.running'),
  succeeded: message('delegations.status.succeeded'),
  needs_input: message('delegations.status.needs_input'),
  failed: message('delegations.status.failed'),
  timed_out: message('delegations.status.timed_out'),
  cancelled: message('delegations.status.cancelled'),
  indeterminate: message('delegations.status.indeterminate'),
  accepted: message('delegations.status.accepted'),
  awaiting_permission: message('delegations.status.awaiting_permission'),
  background: message('delegations.status.background'),
  verified: message('delegations.status.verified'),
  deduplicated: message('delegations.status.deduplicated'),
};
const reasons = {
  'accepted': () => message('delegations.event.accepted'),
  'claimed': () => message('delegations.event.claimed'),
  'completed-during-cancellation': () => message('delegations.event.completed-during-cancellation'),
  'cancellation-requested': () => message('delegations.event.cancellation-requested'),
  'outcome-already-recorded': () => message('delegations.event.outcome-already-recorded'),
  'cancelled-before-dispatch': () => message('delegations.event.cancelled-before-dispatch'),
  'cancelled-by-owner': () => message('delegations.event.cancelled-by-owner'),
  'queue-expired': () => message('delegations.event.queue-expired'),
  'execution-deadline': () => message('delegations.event.execution-deadline'),
  'same-key': () => message('delegations.event.same-key'),
  'same-content': () => message('delegations.event.same-content'),
  'notice-pending': () => message('delegations.event.notice-pending'),
  'owner-resolved': () => message('delegations.event.owner-resolved'),
  'child-model-cap': () => message('delegations.event.child-model-cap'),
  'child-tool-cap': () => message('delegations.event.child-tool-cap'),
  'child-tool-or-turn-limit': () => message('delegations.event.child-tool-or-turn-limit'),
  'bi-source-required': () => message('delegations.event.bi-source-required'),
  'restart-reconciliation': () => message('delegations.event.restart-reconciliation'),
  // Project orchestrator continuation and helper path requests on the card (2026-12-09).
  'result-read': () => message('delegations.event.result-read'),
  'continuation-started': () => message('delegations.event.continuation-started'),
  'path-allowed': () => message('delegations.event.path-allowed'),
  'path-denied': () => message('delegations.event.path-denied'),
  'external-path-request': () => message('delegations.event.external-path-request'),
  'subagent-started': () => message('delegations.event.subagent-started'),
  // Sub-agent reason codes (runs/subagents.ts); literal keys so the catalog check sees each one.
  'agent-plugin-agent-unknown': () => message('subagents.reason.agent-plugin-agent-unknown'),
  'agent-plugin-agent-changed': () => message('subagents.reason.agent-plugin-agent-changed'),
  'subagent-task-invalid': () => message('subagents.reason.subagent-task-invalid'),
  'subagent-timeout': () => message('subagents.reason.subagent-timeout'),
  'subagent-tool-cap': () => message('subagents.reason.subagent-tool-cap'),
  'subagent-model-cap': () => message('subagents.reason.subagent-model-cap'),
  'subagent-cancelled': () => message('subagents.reason.subagent-cancelled'),
  'subagent-failed': () => message('subagents.reason.subagent-failed'),
  'subagent-unavailable': () => message('subagents.reason.subagent-unavailable'),
  'subagent-nested': () => message('subagents.reason.subagent-nested'),
  'subagent-service-restarted': () => message('subagents.reason.subagent-service-restarted'),
  'subagent-gateway-only': () => message('subagents.reason.subagent-gateway-only'),
  requests: (metrics) => message('delegations.event.requests', metrics),
  tools: (metrics) => message('delegations.event.tools', metrics),
  'external-owner-confirmed': () => message('externalHelpers.confirm.recorded'),
  'external-confirmation-required': () => message('externalHelpers.confirm.awaiting'),
  'external-owner-selection': () => message('externalHelpers.confirm.selected'),
  'external-gate-passed': () => message('externalHelpers.gate.passed'),
  'external-budget-unavailable': () => message('externalHelpers.event.budgetUnavailable'),
  'external-budget-charged': () => message('externalHelpers.event.budgetCharged'),
  'external-job-stopped': () => message('externalHelpers.event.jobStopped'),
  'external-copy-discarded': () => message('externalHelpers.event.copyDiscarded'),
  'external-copy-unsafe': () => message('externalHelpers.event.copyUnsafe'),
  'external-gemini-copy-reset': () => message('server.external-gemini-copy-reset'),
  'external-output-limit': () => message('externalHelpers.event.outputLimit'),
  'external-cli-output-limit': () => message('externalHelpers.event.outputLimit'),
  'external-cli-invalid-output': () => message('externalHelpers.event.invalidOutput'),
  'external-cli-failed': () => message('externalHelpers.event.cliFailed'),
  'external-cli-start-failed': () => message('server.external-cli-start-failed'),
  // What the helper CLI itself reported (see external-failure.ts in the adapter).
  'external-cli-quota': () => message('externalHelpers.event.quota'),
  'external-cli-sign-in': () => message('externalHelpers.event.sign-in'),
  'external-cli-gemini-google-discontinued': () => message('server.external-cli-gemini-google-discontinued'),
  'external-cli-rate-limited': () => message('externalHelpers.event.rate-limited'),
  'external-cli-model-error': () => message('externalHelpers.event.model-error'),
  'external-cli-network': () => message('externalHelpers.event.network'),
  'external-cli-codex-sign-in': () => message('externalHelpers.event.codex-sign-in'),
  'external-cli-copilot-access': () => message('externalHelpers.event.copilot-access'),
  'external-cli-arguments': () => message('externalHelpers.event.arguments'),
  'external-stop-unverified': () => message('externalHelpers.event.stopUnverified'),
};
export const delegationStatusText = (status) => statuses[status] ?? message('delegations.status.indeterminate');
const statusText = delegationStatusText;
const route = (id) => '/api/delegations/' + id;
const pending = (status) => status === 'running' || status === 'queued' || status === 'awaiting_confirmation';
/** Work that has not finished yet: the card offers Stop, and the running bar above the composer lists it. */
export const delegationPending = pending;
/** The card's title: a plugin sub-agent, BI, or the specialist or helper the work was delegated to. */
export const delegationName = (item) => item.subagent ? message('delegations.subagent-title', { name: item.specialistName })
  : item.targetAgentId === 'bi' && item.specialistName === 'BI 資料處理' ? message('agents.bi') : item.specialistName;
/** Cancels one delegation or sub-agent, as the card's Stop does after its confirmation. */
export const cancelDelegation = (id, signal) => request(route(id) + '/cancel', { data: {}, signal });

export function bindDelegationResults({ node, action, openPreview, openRunTab, openReview, openProjectChanges, toolCard, showError, refresh }) {
  function control(label, id, key, handler) {
    const button = action(label, handler);
    button.dataset.featureFocus = 'delegation-' + id + '-' + key;
    return button;
  }

  function appendProjectChanges(container, item) {
    if (item.projectFiles?.length) {
      const paths = node('ul', undefined, 'delegation-files');
      for (const path of item.projectFiles) {
        const file = node('li', path);
        file.setAttribute('data-ui-content', '');
        paths.append(file);
      }
      container.append(node('p', message('project.files')), paths);
    }
    if (item.projectReviews) {
      const { assistantId, ids } = item.projectReviews;
      for (const id of ids) container.append(control(message('project.changes'), id, 'project-review',
        event => openProjectChanges(assistantId, event.currentTarget, id)));
    }
  }

  function appendFiles(container, item, context) {
    if (!item.files?.length) return;
    const list = node('ul', undefined, 'delegation-files');
    for (const file of item.files) {
      const url = route(item.delegationId) + '/files/' + file.fileId;
      const row = node('li');
      const name = node('span', file.name);
      name.setAttribute('data-ui-content', '');
      const download = node('a', message('chat.download'));
      download.href = url;
      download.download = file.name;
      download.dataset.featureFocus = 'delegation-download-' + file.fileId;
      const preview = control(message('chat.preview'), file.fileId, 'preview', () => {
        void openPreview(file, url, context, preview, { plainText: true });
      });
      row.append(name, preview, download);
      list.append(row);
    }
    container.append(list);
  }

  function reviewControl(item, context, signal = context.abort.signal) {
    return control(message('delegations.open-review'), item.delegationId, 'review',
      (event) => void openReview(item.reviewRef.reviewId, event.currentTarget, signal).catch((error) => {
        if (!signal.aborted) showError(error);
      }));
  }

  function renderRun(body, detail, context, signal) {
    const focused = body.contains(document.activeElement) && document.activeElement;
    const tools = new Map([...body.querySelectorAll('.tool-card')].map((tool) => [tool.dataset.tool, tool]));
    const awaiting = detail.receipt.status === 'queued' && detail.externalApproval?.decision === null;
    body.replaceChildren(node('p', statusText(awaiting ? 'awaiting_confirmation' : detail.receipt.status)));
    const { run, events, result, receipt } = detail;
    if (run?.model) body.append(node('p', message('delegations.model', { model: run.model })));
    if (run?.task) {
      const task = node('p', run.task, 'delegation-transcript');
      task.setAttribute('data-ui-content', '');
      body.append(node('strong', message('delegations.task')), task);
    }
    if (run?.intake) {
      const { id, hasFile } = run.intake;
      body.append(node('p', message('jobs.intake-id', { id })));
      if (hasFile) {
        const link = node('a', message('delegations.download-source'));
        link.href = '/api/jobs/source/' + id;
        body.append(link);
      }
    }
    if (result?.reviewRef) body.append(reviewControl(result, context, signal));
    appendProjectChanges(body, result ?? receipt);
    appendFiles(body, result ?? receipt, context);
    body.append(node('h3', message('delegations.timeline')));
    const timeline = node('ol', undefined, 'delegation-timeline');
    const transitions = (run?.timeline ?? []).map(({ at, state }) => ({ at, label: statusText(state) }));
    for (const event of events) {
      const label = Object.hasOwn(reasons, event.reasonCode) ? reasons[event.reasonCode](event.metrics) : statusText(event.state);
      transitions.push({ at: event.at, label });
    }
    for (const { at, label } of transitions.sort((left, right) => left.at - right.at)) {
      const row = node('li');
      row.append(node('time', formatDate(at)), node('span', label));
      timeline.append(row);
    }
    body.append(timeline);
    if (run?.messagesUnavailable) body.append(node('p', message('delegations.transcript-unavailable')));
    if (run?.messages?.length) {
      body.append(node('h3', message('delegations.transcript')));
      for (const item of run.messages) {
        const entry = node('div', undefined, 'delegation-transcript');
        entry.append(node('strong', item.role === 'user' ? message('delegations.task') : message('delegations.response')));
        if (item.text) {
          const text = node('p', item.text);
          text.setAttribute('data-ui-content', '');
          entry.append(text);
        }
        for (const tool of item.tools ?? []) entry.append(toolCard(tool, tools.get(tool.id)));
        body.append(entry);
      }
    }
    if (focused) {
      const key = focused.dataset.featureFocus;
      const replacement = key && body.querySelector(`[data-feature-focus="${CSS.escape(key)}"]`);
      (focused.isConnected ? focused : replacement || body.closest('[role="tabpanel"]'))?.focus({ preventScroll: true });
    }
  }

  function updateRun(context, id) {
    const entry = context.delegationRuns?.get(id);
    if (!entry) return;
    if (entry.loading) { entry.dirty = true; return; }
    entry.loading = true;
    const { body, signal } = entry.tab;
    void request(route(id), { signal }).then((detail) => {
      if (signal.aborted) return;
      const signature = JSON.stringify(detail);
      if (signature !== entry.signature) {
        renderRun(body, detail, context, signal);
        entry.signature = signature;
      }
    }).catch((error) => {
      if (signal.aborted) return;
      entry.signature = undefined;
      body.replaceChildren(node('p', errorText(error)));
    }).finally(() => {
      entry.loading = false;
      if (entry.dirty) { entry.dirty = false; updateRun(context, id); }
    });
  }

  function seen(context, id) {
    return request(`${context.path}/delegation-seen`, { data: { id }, signal: context.abort.signal })
      .then(() => refresh(context)).catch((error) => {
        if (!context.abort.signal.aborted) showError(error);
      });
  }

  function openRun(id, title, context, opener, unread = false) {
    context.delegationRuns ??= new Map();
    const tab = openRunTab('delegation-' + id, title, opener);
    if (!context.delegationRuns.has(id)) {
      context.delegationRuns.set(id, { tab });
      tab.signal.addEventListener('abort', () => context.delegationRuns.delete(id), { once: true });
      setText(tab.body, message('delegations.loading'));
    }
    updateRun(context, id);
    if (unread) void seen(context, id);
  }

  /**
   * A helper sub-agent asked to read a path outside the project: the same request as in its own conversation, answered
   * here so the owner never has to open the sub-agent (2026-12-09). Allow lets it continue; Deny keeps the path closed.
   */
  function pathRequest(item, context, readOnly) {
    const { path, decision, exposesData } = item.pathRequest;
    const box = node('div', undefined, 'helper-project-notice');
    box.dataset.delegationPathRequest = item.delegationId;
    box.dataset.decision = decision ?? '';
    const question = node('p', message('delegations.path-request', { path }));
    question.setAttribute('role', 'status');
    box.append(question);
    if (exposesData && !decision) box.append(node('p', message('chat.helper-path-exposes-data'), 'provider-warning'));
    if (decision) {
      box.append(node('p', decision === 'allowed' ? message('chat.helper-path-allowed') : message('chat.helper-path-denied')));
      return box;
    }
    if (readOnly) return box;
    const buttons = [];
    const answer = async (allow) => {
      for (const button of buttons) button.disabled = true;
      try {
        await request(`${context.path}/delegation-path-requests/${item.delegationId}`,
          { data: { decision: allow ? 'allow' : 'deny' }, signal: context.abort.signal });
        refresh(context);
      } catch (error) {
        if (!context.abort.signal.aborted) { showError(error); refresh(context); }
      } finally { for (const button of buttons) button.disabled = false; }
    };
    buttons.push(control(message('chat.helper-path-allow'), item.delegationId, 'path-allow', () => void answer(true)),
      control(message('chat.helper-path-deny'), item.delegationId, 'path-deny', () => void answer(false)));
    box.append(...buttons);
    return box;
  }

  function card(item, context, readOnly = false) {
    const id = item.delegationId;
    // A run-scoped sub-agent (a plugin agent run by this turn, PROPOSAL_APPLICATIONS_AND_PLUGINS C.5) uses the same card.
    const name = delegationName(item);
    const section = node('section', undefined, 'delegation-card');
    section.dataset.delegation = id;
    section.dataset.status = item.status;
    if (item.subagent) section.dataset.subagent = item.subagent.kind;
    const header = node('div', undefined, 'delegation-header');
    const title = node('strong', name);
    title.toggleAttribute('data-ui-content', typeof name === 'string');
    header.append(title, node('span', statusText(item.status), 'delegation-status'));
    if (item.unread) header.append(node('span', message('delegations.unread'), 'delegation-unread'));
    section.append(header);
    if (item.externalConfirmation) section.append(node('p',
      item.externalConfirmation.decision === 'confirmed' ? message('externalHelpers.confirm.recorded') : message('externalHelpers.confirm.selected')));
    if (!pending(item.status)) {
      const status = node('p', message('delegations.completion', { status: statusText(item.status) }));
      status.setAttribute('role', 'status');
      section.append(status);
    }
    if (item.completedDuringCancellation) section.append(node('p', message('delegations.event.completed-during-cancellation')));
    // Why a helper did not finish: the kind of failure, and what the helper itself reported.
    if (item.status === 'failed' && Object.hasOwn(reasons, item.reasonCode) && String(item.reasonCode).startsWith('external-cli-')) {
      const reason = node('p', reasons[item.reasonCode](), 'delegation-reason');
      reason.dataset.reason = item.reasonCode;
      section.append(reason);
    }
    if (item.subagent && item.status !== 'succeeded' && !pending(item.status) && Object.hasOwn(reasons, item.reasonCode)) {
      const reason = node('p', reasons[item.reasonCode](), 'delegation-reason');
      reason.dataset.reason = item.reasonCode;
      section.append(reason);
    }
    if (item.status === 'failed' && typeof item.reasonDetail === 'string' && item.reasonDetail) {
      const reported = node('p', message('externalHelpers.event.reported', { detail: item.reasonDetail }), 'delegation-reason-detail');
      section.append(reported);
    }
    if (item.reviewRef) section.append(node('p', message('delegations.submitted')));
    else if (item.changes) section.append(node('p', item.changes.count
      ? message('externalHelpers.result.changes', { count: item.changes.count }) : message('externalHelpers.result.noChanges')));
    else if (item.summary) {
      const summary = node('p', item.summary);
      summary.setAttribute('data-ui-content', '');
      section.append(summary);
    }
    if (item.published) {
      const publication = node('p', message('delegations.published'));
      publication.setAttribute('role', 'status');
      section.append(publication);
    }
    if (item.pathRequest) section.append(pathRequest(item, context, readOnly));
    appendProjectChanges(section, item);
    appendFiles(section, item, context);
    const actions = node('div', undefined, 'delegation-actions');
    const open = control(message('delegations.view-run'), id, 'run', () => openRun(id, name, context, open, item.unread));
    actions.append(open);
    if (item.status === 'awaiting_confirmation') actions.append(control(message('externalHelpers.confirm.review'), id, 'confirm',
      (event) => void confirmExternal(id, resolveText(name), event.currentTarget, context.abort.signal, () => refresh(context))
        .catch((error) => { if (!context.abort.signal.aborted) showError(error); })));
    if (item.reviewRef) actions.append(reviewControl(item, context));
    if (item.unread) actions.append(control(message('delegations.mark-read'), id, 'read', () => void seen(context, id)));
    const stopLabel = () => item.subagent ? message('delegations.subagent-stop') : message('delegations.cancel');
    if (pending(item.status)) actions.append(control(stopLabel(), id, 'cancel', async (event) => {
      const confirmText = item.subagent ? t('delegations.subagent-confirm-stop', { name: resolveText(name) })
        : t('delegations.confirm-cancel', { name: resolveText(name) });
      if (!window.confirm(confirmText)) return;
      const button = event.currentTarget;
      button.disabled = true;
      setText(button, message('delegations.cancelling'));
      try {
        await cancelDelegation(id, context.abort.signal);
        refresh(context);
      } catch (error) {
        if (!context.abort.signal.aborted) showError(error);
      } finally {
        button.disabled = false;
        setText(button, stopLabel());
      }
    }));
    section.append(actions);
    return section;
  }

  return {
    openRun,
    place(context, fragment, anchors, readOnly = false) {
      const previous = context.delegationCards ?? new Map();
      const next = new Map();
      for (const item of context.state.delegations ?? []) {
        const id = item.delegationId;
        const signature = JSON.stringify(item) + (readOnly ? ':read-only' : '');
        const old = previous.get(id);
        const element = old?.signature === signature ? old.element : card(item, context, readOnly);
        (anchors.get(item.parentRunId) ?? fragment).append(element);
        next.set(id, { element, signature });
        if (old?.signature !== signature) updateRun(context, id);
      }
      context.delegationCards = next;
    },
    updateOpen(context) {
      for (const id of context.delegationRuns?.keys() ?? []) updateRun(context, id);
    },
  };
}
