// The running bar right above the composer (owner request 2026-12-11): while the conversation the owner is viewing still
// has work running, one line names it — the plugin sub-agents, the delegations to other agents and helpers (with their
// waiting state), and the project orchestrator's child runs, all of which arrive as `state.delegations` — or, when only
// the conversation's own turn runs, says so. Details shows the running cards in the conversation; Stop stops every listed
// item with the cards' own cancel route after one confirmation. It reads only the state the page already refreshes on
// the conversation's events: no poll of its own.
import { cancelDelegation, delegationName, delegationPending, delegationStatusText } from './delegations.js';
import { formatList, formatNumber, message, setAttribute, setText, t } from './i18n.js';

const highlightMs = 2500;
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

/** Why a listed item is not running yet, if it waits: on the owner's confirmation, a path permission, or in the queue. */
function waiting(item) {
  if (item.status === 'awaiting_confirmation') return 'confirm';
  if (item.pathRequest && !item.pathRequest.decision) return 'permission';
  return item.status === 'queued' ? 'queued' : undefined;
}

/** The short name the bar shows: the plugin agent's own name for a sub-agent, otherwise the card's title. */
function shortName(item) {
  return item.subagent ? item.specialistName : delegationName(item);
}

function label(item) {
  const name = shortName(item);
  // Literal keys so the catalog check sees each one.
  const state = waiting(item);
  if (state === 'confirm') return message('runningBar.waiting-confirm', { name });
  if (state === 'permission') return message('runningBar.waiting-permission', { name });
  return state === 'queued' ? message('runningBar.waiting-queued', { name }) : name;
}

export function bindRunningBar({ bar, messages, stopTurn, showError, refresh }) {
  const text = bar.querySelector('.running-bar-count');
  const names = bar.querySelector('.running-bar-names');
  const details = bar.querySelector('.running-bar-details');
  const stop = bar.querySelector('.running-bar-stop');
  const list = bar.querySelector('.running-bar-list');
  let shown = { context: undefined, items: [], main: false };
  let key = '';
  let stopping = false;

  function closeList() {
    list.hidden = true;
    details.setAttribute('aria-expanded', 'false');
  }

  function renderList() {
    list.replaceChildren(...shown.items.map((item) => {
      const row = document.createElement('li');
      const name = document.createElement('span');
      setText(name, shortName(item));
      name.toggleAttribute('data-ui-content', typeof shortName(item) === 'string');
      const status = document.createElement('span');
      status.className = 'running-bar-list-status';
      setText(status, waiting(item) === 'permission' ? message('runningBar.state-permission') : delegationStatusText(item.status));
      row.append(name, status);
      return row;
    }));
  }

  function update(context, { main = false, hidden = false } = {}) {
    const items = hidden || !context?.state ? [] : (context.state.delegations ?? []).filter((item) => delegationPending(item.status));
    const mainRunning = !hidden && Boolean(context) && main;
    shown = { context, items, main: mainRunning };
    bar.hidden = !items.length && !mainRunning;
    bar.dataset.mode = items.length ? 'subagents' : mainRunning ? 'main' : '';
    // Only a change rewrites the text: the count is announced politely, and an unchanged refresh must not repeat it.
    const next = JSON.stringify([bar.dataset.mode, items.map((item) => [item.delegationId, item.status, item.pathRequest?.decision ?? null,
      item.specialistName])]);
    if (next === key) return;
    key = next;
    if (bar.hidden) { closeList(); return; }
    if (items.length) {
      const count = formatNumber(items.length);
      setText(text, items.length === 1 ? message('runningBar.count-one', { count }) : message('runningBar.count-other', { count }));
      const labels = formatList(items.map(label));
      setText(names, labels);
      setAttribute(names, 'title', labels);
      names.hidden = false;
      setAttribute(details, 'aria-label', message('runningBar.details-label'));
      setAttribute(stop, 'aria-label', items.length === 1 ? message('runningBar.stop-label-one', { count })
        : message('runningBar.stop-label-other', { count }));
    } else {
      setText(text, message('runningBar.main'));
      setText(names, '');
      setAttribute(names, 'title', '');
      names.removeAttribute('title');
      names.hidden = true;
      setAttribute(details, 'aria-label', message('runningBar.details-main-label'));
      setAttribute(stop, 'aria-label', message('runningBar.stop-main-label'));
    }
    stop.disabled = stopping;
    if (!list.hidden) {
      if (items.length) renderList();
      else closeList();
    }
  }

  details.addEventListener('click', () => {
    if (!shown.items.length) {
      // Only the conversation's own turn runs: its reply is the latest message.
      messages.scrollTo({ top: messages.scrollHeight, behavior: reducedMotion.matches ? 'auto' : 'smooth' });
      return;
    }
    const cards = shown.items.map((item) => messages.querySelector(`[data-delegation="${CSS.escape(item.delegationId)}"]`))
      .filter(Boolean);
    if (!cards.length) {
      // No card in the conversation (for example before the transcript has loaded): a short list here instead.
      if (list.hidden) {
        renderList();
        list.hidden = false;
        details.setAttribute('aria-expanded', 'true');
      } else closeList();
      return;
    }
    closeList();
    cards[0].scrollIntoView({ block: 'center', behavior: reducedMotion.matches ? 'auto' : 'smooth' });
    for (const card of cards) {
      card.setAttribute('data-running-highlight', '');
      clearTimeout(Number(card.dataset.runningHighlightTimer));
      card.dataset.runningHighlightTimer = String(setTimeout(() => {
        card.removeAttribute('data-running-highlight');
        delete card.dataset.runningHighlightTimer;
      }, highlightMs));
    }
    cards[0].tabIndex = -1;
    cards[0].focus({ preventScroll: true });
  });

  stop.addEventListener('click', async () => {
    const { context, items, main } = shown;
    if (!context || stopping) return;
    if (!items.length) {
      // The conversation's own turn: the same Stop as the composer's 「停止處理」.
      if (main) void stopTurn().catch(showError);
      return;
    }
    const all = formatList(items.map(shortName));
    const params = { count: formatNumber(items.length), names: all };
    const confirmText = items.length === 1 ? t('runningBar.confirm-stop-one', params) : t('runningBar.confirm-stop-other', params);
    if (!window.confirm(confirmText)) return;
    stopping = true;
    stop.disabled = true;
    setText(stop, message('delegations.cancelling'));
    try {
      const results = await Promise.allSettled(items.map((item) => cancelDelegation(item.delegationId, context.abort.signal)));
      const failed = results.find((result) => result.status === 'rejected');
      if (failed && !context.abort.signal.aborted) showError(failed.reason);
    } finally {
      stopping = false;
      stop.disabled = false;
      setText(stop, message('runningBar.stop'));
      refresh(context);
    }
  });

  return { update };
}
