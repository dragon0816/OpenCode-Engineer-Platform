import { formatDate, message, setAttribute, setText } from './i18n.js';

// Messages the owner sent while the conversation's turn was running (owner decision 2026-12-02): merged into the running
// work (「已併入目前工作」) or started in a new conversation (「已另開對話處理：<link>」), each with a one-click correction.
const reasons = {
  'short-continuation': message('routed.reason.short-continuation'),
  'answers-question': message('routed.reason.answers-question'),
  attachments: message('routed.reason.attachments'),
  'reply-to-running': message('routed.reason.reply-to-running'),
  'model-related': message('routed.reason.model-related'),
  'model-unrelated': message('routed.reason.model-unrelated'),
  'model-uncertain': message('routed.reason.model-uncertain'),
  'check-timeout': message('routed.reason.check-timeout'),
  'check-failed': message('routed.reason.check-failed'),
  'check-unavailable': message('routed.reason.check-unavailable'),
  'previous-unverified': message('routed.reason.previous-unverified'),
  'turn-ended-unverified': message('routed.reason.turn-ended-unverified'),
  'input-needs-follow-up': message('routed.reason.input-needs-follow-up'),
  'turn-ended': message('routed.reason.turn-ended'),
  'default-steer': message('routed.reason.default-steer'),
  'default-queue': message('routed.reason.default-queue'),
  'default-fork': message('routed.reason.default-fork'),
  'default-interrupt': message('routed.reason.default-interrupt'),
  'owner-interrupt': message('routed.reason.owner-interrupt'),
  'helper-needs-follow-up': message('routed.reason.helper-needs-follow-up'),
  'owner-copied': message('routed.reason.owner-copied'),
  'owner-merge': message('routed.reason.owner-merge'),
  'owner-queue': message('routed.reason.owner-queue'),
  'owner-fork': message('routed.reason.owner-fork'),
};

export function routedReasonText(reason) {
  return reasons[reason] ?? message('routed.reason.other');
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) setText(node, text);
  if (className) node.className = className;
  return node;
}

/** Keep the routed row until the transcript shows the same follow-up input. */
export function visibleRouted(routed, messages) {
  const delivered = new Set(messages?.filter(item => item.role === 'user').map(item => item.runId));
  return (routed ?? []).filter(item => item.state !== 'removed' &&
    !(item.state === 'follow-up' && item.runId && delivered.has(item.runId)));
}

/** Messages still waiting (not yet used by the running work): shown above the composer, where they can be changed. */
export function waitingRouted(routed) {
  return (routed ?? []).filter((item) => item.editable).sort((left, right) => left.queuePosition - right.queuePosition);
}

export const steerFollowUp = (item) => item.state === 'follow-up' && item.decision === 'merge';

export function steerFollowUpLabel() {
  const status = element('p', '', 'routed-status');
  status.setAttribute('role', 'status');
  status.append(element('span', message('routed.steer-follow-up'), 'routed-label'));
  return status;
}

/** The timeline marker where a merged message entered the running work. */
export function enteredMarker(item) {
  const marker = element('p', '', 'routed-entered');
  marker.dataset.routedEntered = item.id;
  marker.setAttribute('role', 'note');
  const text = item.text.length > 80 ? item.text.slice(0, 79) + '…' : item.text;
  marker.append(element('span', '↳'), element('span', message('routed.entered-here', { text })));
  setAttribute(marker, 'title', formatDate(item.consumedAt));
  return marker;
}

/**
 * One routed message: the owner's text, where it went and the correction button.
 * `open(sessionId)` opens the forked conversation; `reroute(id, to)` moves the message.
 */
export function routedEntry(item, { open, reroute, copy, readOnly, busy }) {
  const entry = element('article', '', 'message user routed-message');
  entry.dataset.id = item.id;
  entry.dataset.routed = item.id;
  entry.dataset.decision = item.decision;
  entry.dataset.state = item.state;
  entry.tabIndex = -1;
  const role = element('strong', message('chat.you'));
  setAttribute(role, 'title', formatDate(item.createdAt));
  entry.append(role);
  if (item.reply) entry.append(element('blockquote', item.reply.text, 'message-quote'));
  const body = element('div');
  body.append(element('p', item.text));
  if (item.attachments) body.append(element('p', message('routed.attachments', { count: item.attachments }), 'routed-attachments'));
  entry.append(body);
  const status = element('p', '', 'routed-status');
  status.setAttribute('role', 'status');
  const label = element('span', '', 'routed-label');
  if (item.inDelivery && !item.consumedAt) {
    setText(label, message('routed.sending'));
    status.append(label);
  } else if (item.error === 'routed-delivery-unconfirmed') {
    setText(label, message('routed.delivery-unconfirmed'));
    status.append(label);
  } else if (item.state === 'failed') {
    setText(label, item.decision === 'fork' ? message('routed.fork-failed') : message('routed.follow-up-failed'));
    status.append(label);
  } else if (steerFollowUp(item)) {
    setText(label, message('routed.steer-follow-up'));
    status.append(label);
  } else if (item.decision === 'merge') {
    setText(label, message('routed.merged'));
    status.append(label);
    if (item.state === 'pending') status.append(' ', element('span', message('routed.merged-pending'), 'routed-detail'));
    else if (item.consumedAt) status.append(' ', element('span', message('routed.merged-read', { time: formatDate(item.consumedAt) }), 'routed-detail'));
  } else if (item.decision === 'queue') {
    setText(label, item.reason.endsWith('-interrupt') ? message('routed.interrupting') : message('routed.queued'));
    status.append(label);
  } else if (item.forkSession) {
    setText(label, message('routed.forked'));
    const link = element('button', item.forkTitle || message('routed.new-conversation'), 'link-button routed-link');
    link.type = 'button';
    link.dataset.routedOpen = item.forkSession;
    link.addEventListener('click', () => open(item.forkSession));
    status.append(label, ' ', link);
  } else {
    setText(label, message('routed.forking'));
    status.append(label);
  }
  entry.append(status);
  const reason = element('small', message('routed.reason', { reason: routedReasonText(item.reason) }), 'routed-reason');
  if (item.note) setAttribute(reason, 'title', item.note);
  entry.append(reason);
  // A message whose delivery is unconfirmed cannot be moved, but its text can always be copied back to the composer.
  if (!readOnly && (item.error !== 'routed-delivery-unconfirmed' || item.copyOnly)) {
    const actions = element('div', '', 'routed-actions');
    const button = (to, text) => {
      const control = element('button', text);
      control.type = 'button';
      control.dataset.routedAction = to;
      control.disabled = busy;
      control.addEventListener('click', () => to === 'copy' ? copy(item.id) : reroute(item.id, to));
      actions.append(control);
    };
    if (item.copyOnly) button('copy', item.restoreToDraft ? message('routed.restore-to-draft') : message('routed.copy-to-draft'));
    else {
      if (item.decision !== 'merge') button('merge', message('routed.change-to-merge'));
      if (item.decision !== 'queue') button('queue', message('routed.change-to-queue'));
      if (item.decision !== 'fork' || item.state === 'failed') {
        button('fork', item.decision === 'fork' ? message('routed.retry-fork') : message('routed.change-to-fork'));
      }
    }
    entry.append(actions);
  }
  return entry;
}
