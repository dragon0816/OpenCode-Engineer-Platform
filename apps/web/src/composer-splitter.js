import { atTranscriptEnd } from './transcript-navigation.js';

const heightKey = 'oep.composerHeight';
const step = 24;
const pageStep = 96;

// The divider between the transcript and the composer or terminal below it. Until the person moves it the
// bottom area keeps its natural height; afterwards both bottom panes share the chosen height.
export function bindComposerSplitter() {
  const view = document.getElementById('chat-view');
  const splitter = document.getElementById('composer-splitter');
  const transcript = view.querySelector('.chat-transcript');
  const messages = document.getElementById('messages');
  const panes = [document.getElementById('composer'), document.getElementById('project-terminal')];
  // Phones and short landscape windows keep the fixed layout: there is no room to share.
  const narrow = matchMedia('(max-width: 800px), (max-height: 500px)');
  const styles = getComputedStyle(view);
  const minPaneHeight = parseFloat(styles.getPropertyValue('--composer-min-height'));
  const minTranscriptHeight = parseFloat(styles.getPropertyValue('--transcript-min-height'));
  let preferred;
  let drag;
  try {
    const stored = Number(localStorage.getItem(heightKey) ?? Number.NaN);
    if (Number.isSafeInteger(stored) && stored > 0) preferred = stored;
  } catch { /* Storage can be unavailable in the browser. */ }

  const activePane = () => panes.find(pane => !pane.hidden);
  const height = element => element ? element.getBoundingClientRect().height : 0;

  function limits() {
    const pane = activePane();
    const current = height(pane);
    // The pane cannot shrink below its own content; measure that floor without letting it paint.
    let floor = minPaneHeight;
    if (pane) {
      const sized = view.hasAttribute('data-composer-sized');
      const chosen = view.style.getPropertyValue('--composer-height');
      view.setAttribute('data-composer-sized', '');
      view.style.setProperty('--composer-height', '0px');
      floor = Math.max(floor, Math.ceil(height(pane)));
      view.toggleAttribute('data-composer-sized', sized);
      if (chosen) view.style.setProperty('--composer-height', chosen);
      else view.style.removeProperty('--composer-height');
    }
    const max = Math.max(floor, Math.floor(current + height(transcript) - minTranscriptHeight));
    return { min: floor, max, current: Math.round(current) };
  }

  function update() {
    if (view.hidden || splitter.hidden || !activePane()) return;
    const { min, max, current } = limits();
    splitter.setAttribute('aria-valuemin', String(min));
    splitter.setAttribute('aria-valuemax', String(max));
    splitter.setAttribute('aria-valuenow', String(Math.max(min, Math.min(max, current))));
  }

  function apply() {
    const sized = preferred !== undefined && !narrow.matches;
    view.toggleAttribute('data-composer-sized', sized);
    if (sized) view.style.setProperty('--composer-height', `${preferred}px`);
    else view.style.removeProperty('--composer-height');
  }

  function setHeight(value, { min, max }) {
    const pinned = atTranscriptEnd(messages);
    preferred = Math.round(Math.max(min, Math.min(max, value)));
    apply();
    if (pinned) messages.scrollTop = messages.scrollHeight;
    update();
  }

  function save() {
    try {
      if (preferred === undefined) localStorage.removeItem(heightKey);
      else localStorage.setItem(heightKey, String(preferred));
    } catch { /* The chosen height still applies on this page. */ }
  }

  function reset() {
    const pinned = atTranscriptEnd(messages);
    preferred = undefined;
    apply();
    if (pinned) messages.scrollTop = messages.scrollHeight;
    update();
    save();
  }

  function layout() {
    splitter.hidden = narrow.matches;
    if (splitter.hidden) {
      drag = undefined;
      splitter.removeAttribute('data-dragging');
    }
    apply();
    update();
  }

  splitter.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0 || drag) return;
    event.preventDefault();
    splitter.focus({ preventScroll: true });
    splitter.setPointerCapture(event.pointerId);
    const bounds = limits();
    drag = { id: event.pointerId, y: event.clientY, bounds, preferred };
    splitter.setAttribute('data-dragging', '');
  });
  splitter.addEventListener('pointermove', event => {
    if (drag?.id !== event.pointerId || (drag.preferred === preferred && event.clientY === drag.y)) return;
    setHeight(drag.bounds.current + drag.y - event.clientY, drag.bounds);
  });
  const finish = event => {
    if (drag?.id !== event.pointerId) return;
    if (preferred !== drag.preferred) save();
    drag = undefined;
    splitter.removeAttribute('data-dragging');
  };
  splitter.addEventListener('pointerup', finish);
  splitter.addEventListener('pointercancel', finish);
  splitter.addEventListener('lostpointercapture', finish);
  splitter.addEventListener('dblclick', reset);
  splitter.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      reset();
      return;
    }
    const bounds = limits();
    const target = {
      ArrowUp: bounds.current + step, ArrowDown: bounds.current - step,
      PageUp: bounds.current + pageStep, PageDown: bounds.current - pageStep,
      Home: bounds.min, End: bounds.max,
    }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    setHeight(target, bounds);
    save();
  });

  narrow.addEventListener('change', layout);
  const observer = new ResizeObserver(update);
  for (const element of [view, transcript, ...panes]) observer.observe(element);
  layout();
}
