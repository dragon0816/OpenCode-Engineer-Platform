import { formatNumber, message, setAttribute, setText, t } from './i18n.js';

function excerpt(text, limit) {
  const head = text.trimStart().slice(0, limit + 1);
  return head.length > limit ? head.slice(0, limit).toWellFormed().trimEnd() + '…' : head.trimEnd();
}

function indexAtOrBefore(positions, offset) {
  let start = 0;
  let end = positions.length;
  while (start < end) {
    const mid = Math.floor((start + end) / 2);
    if (positions[mid] <= offset) start = mid + 1;
    else end = mid;
  }
  return Math.max(0, start - 1);
}

export const atTranscriptEnd = (scroller) => scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= 24;

const maxVisibleTicks = 25;

export function bindTranscriptNavigation(scroller, rail, preview, latestButton) {
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const [question, answer] = preview.children;
  let markers = [];
  let indices = new Map();
  let positions = [];
  let padding = 0;
  let tickStep = 0;
  let windowStart = 0;
  let windowCount = 0;
  let wheelStart;
  let frame = 0;
  let needsMeasure = true;
  let activeTick;
  let previewedTick;
  let valueMarker;
  let previewMarker;
  let selectedId;
  let pointerY;
  let dismissed = false;
  let jumping = false;

  const observer = new ResizeObserver(() => schedule(true));
  observer.observe(scroller);
  new ResizeObserver(([entry]) => {
    preview.style.setProperty('--preview-height', entry.borderBoxSize[0].blockSize + 'px');
  }).observe(preview);

  function schedule(measure = false) {
    needsMeasure ||= measure;
    if (!frame) frame = requestAnimationFrame(update);
  }

  function update() {
    frame = 0;
    const height = scroller.clientHeight;
    const offset = scroller.scrollTop;
    const atEnd = atTranscriptEnd(scroller);
    // Batch layout reads ahead of DOM writes and reuse offsets while scrolling.
    if (needsMeasure) {
      positions = markers.map(({ element }) => element.offsetTop);
      const style = getComputedStyle(scroller);
      padding = parseFloat(style.paddingTop);
      tickStep = parseFloat(style.getPropertyValue('--transcript-tick-step'));
    }
    const active = atEnd ? markers.length - 1 : indexAtOrBefore(positions, offset + padding + 1);
    const selected = indices.get(selectedId) ?? -1;
    const value = selected >= 0 ? selected : active;
    const count = Math.min(markers.length, maxVisibleTicks, Math.max(1, Math.floor(height / tickStep)));
    const start = Math.min(markers.length - count, Math.max(0, wheelStart ?? value - Math.floor(count / 2)));
    let pointed = -1;
    if (count && pointerY !== undefined) {
      const top = scroller.getBoundingClientRect().top + (height - count * tickStep) / 2;
      pointed = start + Math.max(0, Math.min(count - 1, Math.floor((pointerY - top) / tickStep)));
    }
    const shown = dismissed ? -1 : pointed >= 0 ? pointed : selected;

    if (latestButton.hidden !== atEnd) latestButton.hidden = atEnd;
    if (needsMeasure || start !== windowStart || count !== windowCount) {
      while (rail.children.length > count) rail.lastElementChild.remove();
      for (let slot = 0; slot < count; slot++) {
        let tick = rail.children[slot];
        if (!tick) {
          tick = document.createElement('span');
          tick.className = 'transcript-tick';
          tick.setAttribute('aria-hidden', 'true');
          rail.append(tick);
        }
        const id = markers[start + slot].id;
        if (tick.dataset.message !== id) tick.dataset.message = id;
      }
      rail.toggleAttribute('data-more-before', start > 0);
      rail.toggleAttribute('data-more-after', start + count < markers.length);
    }

    const nextActive = rail.children[active - start];
    if (activeTick !== nextActive) {
      activeTick?.removeAttribute('data-active');
      activeTick = nextActive;
      activeTick?.setAttribute('data-active', '');
    }

    const marker = markers[value];
    if (marker && valueMarker !== marker) {
      rail.setAttribute('aria-valuenow', String(value + 1));
      setAttribute(rail, 'aria-valuetext', message('chat.navigation-value', {
        index: formatNumber(value + 1), count: formatNumber(markers.length),
        preview: () => [marker.user || t('chat.navigation-empty-message'), marker.assistant].filter(Boolean).join('\n'),
      }));
    }
    valueMarker = marker;

    const item = markers[shown];
    const nextPreview = rail.children[shown - start];
    if (previewedTick !== nextPreview) {
      previewedTick?.removeAttribute('data-previewed');
      previewedTick = nextPreview;
      previewedTick?.setAttribute('data-previewed', '');
    }
    if (previewMarker !== item) {
      preview.hidden = !item;
      if (item) {
        setText(question, item.user.split(/\r?\n/, 1)[0] || message('chat.navigation-empty-message'));
        answer.hidden = !item.assistant;
        setText(answer, item.assistant);
      }
    }
    if (item && (start !== windowStart || count !== windowCount || previewMarker !== item)) {
      preview.style.setProperty('--preview-slot', String(shown - start - (count - 1) / 2));
    }
    windowStart = start;
    windowCount = count;
    previewMarker = item;
    needsMeasure = false;
  }

  function jump(index) {
    const element = markers[index]?.element;
    if (!element) return;
    const target = Math.max(0, Math.min(element.offsetTop - padding, scroller.scrollHeight - scroller.clientHeight));
    jumping = !reducedMotion.matches && Math.abs(target - scroller.scrollTop) > 1;
    dismissed = true;
    wheelStart = undefined;
    element.focus({ preventScroll: true });
    scroller.scrollTo({ top: target, behavior: jumping ? 'smooth' : 'instant' });
    schedule();
  }

  scroller.addEventListener('scroll', () => {
    wheelStart = undefined;
    schedule();
  }, { passive: true });
  scroller.addEventListener('scrollend', () => { jumping = false; });
  latestButton.addEventListener('click', () => {
    jumping = false;
    scroller.scrollTop = scroller.scrollHeight;
    latestButton.hidden = true;
    schedule();
  });

  rail.addEventListener('pointermove', ({ clientY }) => {
    pointerY = clientY;
    dismissed = false;
    schedule();
  });
  rail.addEventListener('pointerleave', ({ relatedTarget }) => {
    if (preview.contains(relatedTarget)) return;
    pointerY = wheelStart = undefined;
    schedule();
  });
  preview.addEventListener('pointerleave', ({ relatedTarget }) => {
    if (rail.contains(relatedTarget)) return;
    pointerY = wheelStart = undefined;
    schedule();
  });
  rail.addEventListener('wheel', (event) => {
    if (event.ctrlKey || !event.deltaY || !windowCount || windowCount >= markers.length) return;
    const step = event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? windowCount
      : event.deltaMode === WheelEvent.DOM_DELTA_LINE ? event.deltaY : event.deltaY / tickStep;
    const rows = Math.sign(event.deltaY) * Math.min(windowCount, Math.ceil(Math.abs(step)));
    wheelStart = Math.min(markers.length - windowCount, Math.max(0, (wheelStart ?? windowStart) + rows));
    pointerY = event.clientY;
    dismissed = false;
    event.preventDefault();
    schedule();
  }, { passive: false });
  rail.addEventListener('click', ({ target, detail }) => {
    const index = detail ? indices.get(target.dataset.message) : Number(rail.getAttribute('aria-valuenow')) - 1;
    jump(index);
  });
  rail.addEventListener('focus', () => {
    selectedId = markers[Number(rail.getAttribute('aria-valuenow')) - 1]?.id;
    dismissed = false;
    schedule();
  });
  rail.addEventListener('blur', () => {
    selectedId = undefined;
    schedule();
  });
  rail.addEventListener('keydown', (event) => {
    const index = indices.get(selectedId) ?? 0;
    let next;
    switch (event.key) {
      case 'ArrowLeft':
      case 'ArrowUp': next = Math.max(0, index - 1); break;
      case 'ArrowRight':
      case 'ArrowDown': next = Math.min(markers.length - 1, index + 1); break;
      case 'Home': next = 0; break;
      case 'End': next = markers.length - 1; break;
      case 'Enter':
        event.preventDefault();
        jump(index);
        return;
      default: return;
    }
    event.preventDefault();
    selectedId = markers[next]?.id;
    pointerY = wheelStart = undefined;
    dismissed = false;
    schedule();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || preview.hidden || !preview.checkVisibility()) return;
    event.preventDefault();
    dismissed = true;
    schedule();
  });

  function setMessages(items, entries) {
    const next = [];
    let marker;
    for (const item of items) {
      if (item.role === 'user') {
        marker = { id: item.id, element: entries.get(item.id), user: excerpt(item.text, 180), assistant: '' };
        next.push(marker);
      } else if (marker && !marker.assistant && item.role === 'assistant') {
        marker.assistant = excerpt(item.text, 360);
      }
    }
    markers = next;
    indices = new Map(markers.map(({ id }, index) => [id, index]));
    rail.hidden = !markers.length;
    rail.setAttribute('aria-valuemin', '1');
    rail.setAttribute('aria-valuemax', String(markers.length));
    observer.disconnect();
    observer.observe(scroller);
    if (markers.length) for (const child of scroller.children) observer.observe(child);
    schedule(true);
  }

  return {
    setMessages,
    isJumping: () => jumping,
    reset() {
      selectedId = pointerY = wheelStart = undefined;
      jumping = false;
      preview.hidden = true;
      question.replaceChildren();
      answer.replaceChildren();
      rail.removeAttribute('aria-valuenow');
      setAttribute(rail, 'aria-valuetext', '');
      setMessages([]);
    },
  };
}
