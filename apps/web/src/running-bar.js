// The running bar right above the composer (owner request 2026-12-11): while the conversation the owner is viewing still
// has work running, one line names it — the plugin sub-agents, the delegations to other agents and helpers (with their
// waiting state), and the project orchestrator's child runs, all of which arrive as `state.delegations` — or, when only
// the conversation's own turn runs, says so. Details shows the running cards in the conversation; Stop stops every
// cancellable item with the cards' own cancel route after one confirmation. A helper waiting for a path permission is
// listed too but never stopped here: answering it stays the owner's decision on its card. It reads only the state the
// page already refreshes on the conversation's events: no poll of its own.
import { agentName } from './agents.js';
import { cancelDelegation, delegationName, delegationPending, delegationStatusText } from './delegations.js';
import { formatList, formatNumber, message, setAttribute, setText, t } from './i18n.js';

const highlightMs = 2500;
// How long Stop stays disabled for items whose cancel was accepted while the refreshed state still lists them (the ledger
// records "cancellation-requested" and the item finishes shortly after).
const cancelGraceMs = 10_000;
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

/**
 * A helper that asked to read a path outside the project and waits for the owner's answer (`needs_input`, reason
 * `external-path-request`, see delegation-ledger.ts). The ledger cannot cancel it; the owner answers on its card.
 */
const waitsForPermission = (item) => item.status === 'needs_input' && Boolean(item.pathRequest) && !item.pathRequest.decision;

/** Why a listed item is not running yet, if it waits: on the owner's confirmation, a path permission, or in the queue. */
function waiting(item) {
  if (item.status === 'awaiting_confirmation') return 'confirm';
  if (waitsForPermission(item)) return 'permission';
  return item.status === 'queued' ? 'queued' : undefined;
}

/** The short name the bar shows: the plugin agent's own name for a sub-agent, otherwise the card's title. */
function shortName(item) {
  return item.subagent ? item.specialistName : delegationName(item);
}

/**
 * The conversation's own agent when it is not Main (company test PC, 1.0.60: a 業務訪談 reply read 「主智能體執行中…」).
 * Main, and a conversation whose agent is not known yet, keep the owner-confirmed Main texts.
 */
const ownAgent = (agent) => agent && agent.id !== 'main' && agent.builtin !== 'main' ? agent : undefined;

function label(item) {
  const name = shortName(item);
  // Literal keys so the catalog check sees each one.
  const state = waiting(item);
  if (state === 'confirm') return message('runningBar.waiting-confirm', { name });
  if (state === 'permission') return message('runningBar.waiting-permission', { name });
  return state === 'queued' ? message('runningBar.waiting-queued', { name }) : name;
}

export function bindRunningBar({ bar, messages, stopTurn, showError, showStopError, refresh }) {
  const text = bar.querySelector('.running-bar-count');
  const names = bar.querySelector('.running-bar-names');
  const details = bar.querySelector('.running-bar-details');
  const stop = bar.querySelector('.running-bar-stop');
  const list = bar.querySelector('.running-bar-list');
  let shown = { context: undefined, items: [], cancellable: [], main: false, cancelling: false };
  let key = '';
  let stopKey = '';
  // Per conversation context, so a Stop still in flight in one conversation never disables another's: whether its cancels
  // are in flight, and the ids whose cancel was accepted, each with the time after which Stop is offered again anyway.
  const stops = new WeakMap();
  const stopState = (context) => {
    if (!stops.has(context)) stops.set(context, { stopping: false, cancelled: new Map() });
    return stops.get(context);
  };

  /** The items Stop would cancel now: the listed cancellable ones whose cancel was not already accepted. */
  function stoppable() {
    if (!shown.context) return [];
    const { cancelled } = stopState(shown.context);
    const now = Date.now();
    return shown.cancellable.filter((item) => !(cancelled.get(item.delegationId) > now));
  }

  /** Stop's visibility and state, kept current on every update even when the listed items did not change. */
  function syncStop() {
    const subagents = shown.items.length > 0;
    let hidden = false;
    let busy = false;
    if (subagents && shown.context) {
      const state = stopState(shown.context);
      // Forget accepted cancels the refreshed state no longer lists.
      const listed = new Set(shown.cancellable.map((item) => item.delegationId));
      for (const id of state.cancelled.keys()) if (!listed.has(id)) state.cancelled.delete(id);
      hidden = !shown.cancellable.length;
      busy = !hidden && (state.stopping || !stoppable().length);
    } else busy = shown.cancelling;
    const next = JSON.stringify([hidden, busy]);
    if (next === stopKey) return;
    stopKey = next;
    stop.hidden = hidden;
    stop.disabled = busy;
    setText(stop, busy ? message('delegations.cancelling') : message('runningBar.stop'));
  }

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

  function update(context, { main = false, agent, hidden = false, cancelling = false } = {}) {
    const items = hidden || !context?.state ? []
      : (context.state.delegations ?? []).filter((item) => delegationPending(item.status) || waitsForPermission(item));
    const mainRunning = !hidden && Boolean(context) && main;
    const named = ownAgent(agent);
    shown = { context, items, cancellable: items.filter((item) => delegationPending(item.status)), main: mainRunning,
      cancelling: Boolean(cancelling) };
    bar.hidden = !items.length && !mainRunning;
    bar.dataset.mode = items.length ? 'subagents' : mainRunning ? 'main' : '';
    // Before the unchanged-list check: a turn being stopped or a cancel accepted changes Stop, not the announced text.
    syncStop();
    // Only a change rewrites the text: the count is announced politely, and an unchanged refresh must not repeat it.
    const next = JSON.stringify([bar.dataset.mode, named ? named.id : null, named ? named.name ?? null : null,
      items.map((item) => [item.delegationId, item.status, item.pathRequest?.decision ?? null, item.specialistName])]);
    if (next === key) return;
    key = next;
    if (bar.hidden) { closeList(); return; }
    if (items.length) {
      // The count is OEP's own localized text, not an agent's name.
      text.removeAttribute('data-ui-content');
      const count = formatNumber(items.length);
      setText(text, items.length === 1 ? message('runningBar.count-one', { count }) : message('runningBar.count-other', { count }));
      const labels = formatList(items.map(label));
      setText(names, labels);
      setAttribute(names, 'title', labels);
      names.hidden = false;
      setAttribute(details, 'aria-label', message('runningBar.details-label'));
      // Stop names only what it can stop: a permission wait is answered on its card.
      const stopCount = formatNumber(shown.cancellable.length);
      setAttribute(stop, 'aria-label', shown.cancellable.length === 1 ? message('runningBar.stop-label-one', { count: stopCount })
        : message('runningBar.stop-label-other', { count: stopCount }));
    } else {
      const name = named && agentName(named);
      setText(text, named ? message('runningBar.agent', { name }) : message('runningBar.main'));
      text.toggleAttribute('data-ui-content', Boolean(named) && typeof name === 'string');
      setText(names, '');
      setAttribute(names, 'title', '');
      names.removeAttribute('title');
      names.hidden = true;
      setAttribute(details, 'aria-label', named ? message('runningBar.details-agent-label', { name }) : message('runningBar.details-main-label'));
      setAttribute(stop, 'aria-label', named ? message('runningBar.stop-agent-label', { name }) : message('runningBar.stop-main-label'));
    }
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
    // A helper waiting for a path permission: its question on the card, where the owner answers it.
    const first = shown.items.find((item) => messages.querySelector(`[data-delegation="${CSS.escape(item.delegationId)}"]`));
    const target = (waitsForPermission(first)
      && cards[0].querySelector(`[data-delegation-path-request="${CSS.escape(first.delegationId)}"]`)) || cards[0];
    target.scrollIntoView({ block: 'center', behavior: reducedMotion.matches ? 'auto' : 'smooth' });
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
    const { context, items, main, cancelling } = shown;
    if (!context) return;
    if (!items.length) {
      // The conversation's own turn: the same Stop as the composer's 「停止處理」. A second click while it is being stopped
      // does nothing (Stop is disabled then, see `syncStop`).
      if (main && !cancelling) void stopTurn().catch(showError);
      return;
    }
    const state = stopState(context);
    const targets = stoppable();
    if (state.stopping || !targets.length) return;
    const waits = items.filter(waitsForPermission).length;
    const params = { count: formatNumber(targets.length), names: formatList(targets.map(shortName)) };
    let confirmText = targets.length === 1 ? t('runningBar.confirm-stop-one', params) : t('runningBar.confirm-stop-other', params);
    if (waits) {
      const waitParams = { count: formatNumber(waits) };
      confirmText += '\n' + (waits === 1 ? t('runningBar.confirm-permission-one', waitParams)
        : t('runningBar.confirm-permission-other', waitParams));
    }
    if (!window.confirm(confirmText)) return;
    state.stopping = true;
    syncStop();
    try {
      const results = await Promise.allSettled(targets.map((item) => cancelDelegation(item.delegationId, context.abort.signal)));
      // An accepted cancel keeps Stop disabled for that item until the refreshed state drops it, or the grace time passes.
      const until = Date.now() + cancelGraceMs;
      results.forEach((result, index) => {
        if (result.status === 'fulfilled') state.cancelled.set(targets[index].delegationId, until);
      });
      setTimeout(() => { if (shown.context === context) syncStop(); }, cancelGraceMs + 50);
      const failed = results.find((result) => result.status === 'rejected');
      if (failed && !context.abort.signal.aborted) showStopError(context, failed.reason);
    } finally {
      state.stopping = false;
      if (shown.context === context) syncStop();
      refresh(context);
    }
  });

  return { update };
}
