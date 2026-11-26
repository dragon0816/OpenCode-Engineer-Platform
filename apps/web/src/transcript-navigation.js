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

export function bindTranscriptNavigation(scroller, rail, preview, latestButton) {
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const [question, answer] = preview.children;
  let markers = [];
  let indices = new Map();
  let positions = [];
  let padding = 0;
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

  function schedule(measure = false) {
    needsMeasure ||= measure;
    if (!frame) frame = requestAnimationFrame(update);
  }

  function pointIndex(y, height) {
    const rect = rail.getBoundingClientRect();
    const offset = (y - rect.top) / rect.height * height;
    const before = indexAtOrBefore(positions, offset);
    const after = before + 1;
    return after < positions.length && positions[after] - offset < offset - positions[before] ? after : before;
  }

  function update() {
    frame = 0;
    const height = scroller.scrollHeight;
    const offset = scroller.scrollTop;
    const atEnd = atTranscriptEnd(scroller);
    // Batch layout reads ahead of DOM writes and reuse offsets while scrolling.
    if (needsMeasure) {
      positions = markers.map(({ element }) => element.offsetTop);
      padding = parseFloat(getComputedStyle(scroller).paddingTop);
    }
    const active = atEnd ? markers.length - 1 : indexAtOrBefore(positions, offset + padding + 1);
    const selected = indices.get(selectedId) ?? -1;
    const pointed = markers.length && pointerY !== undefined ? pointIndex(pointerY, height) : -1;
    const shown = dismissed ? -1 : pointed >= 0 ? pointed : selected;

    if (latestButton.hidden !== atEnd) latestButton.hidden = atEnd;
    if (needsMeasure && height) {
      for (const [index, { tick }] of markers.entries()) {
        tick.style.setProperty('--tick-position', positions[index] / height * 100 + '%');
      }
    }

    const nextActive = markers[active]?.tick;
    if (activeTick !== nextActive) {
      activeTick?.removeAttribute('data-active');
      activeTick = nextActive;
      activeTick?.setAttribute('data-active', '');
    }

    const value = selected >= 0 ? selected : active;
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
    const nextPreview = item?.tick;
    if (previewedTick !== nextPreview) {
      previewedTick?.removeAttribute('data-previewed');
      previewedTick = nextPreview;
      previewedTick?.setAttribute('data-previewed', '');
    }
    if (previewMarker !== item) {
      preview.hidden = !item;
      if (item) {
        setText(question, item.user || message('chat.navigation-empty-message'));
        answer.hidden = !item.assistant;
        setText(answer, item.assistant);
      }
    }
    if (item && height && (needsMeasure || previewMarker !== item)) {
      preview.style.setProperty('--preview-position', String(positions[shown] / height));
    }
    previewMarker = item;
    needsMeasure = false;
  }

  function jump(index) {
    const element = markers[index]?.element;
    if (!element) return;
    const target = Math.max(0, Math.min(element.offsetTop - padding, scroller.scrollHeight - scroller.clientHeight));
    jumping = !reducedMotion.matches && Math.abs(target - scroller.scrollTop) > 1;
    dismissed = true;
    element.focus({ preventScroll: true });
    scroller.scrollTo({ top: target, behavior: jumping ? 'smooth' : 'instant' });
    schedule();
  }

  scroller.addEventListener('scroll', () => schedule(), { passive: true });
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
    pointerY = undefined;
    schedule();
  });
  preview.addEventListener('pointerleave', ({ relatedTarget }) => {
    if (rail.contains(relatedTarget)) return;
    pointerY = undefined;
    schedule();
  });
  rail.addEventListener('click', ({ clientY, detail }) => {
    const index = detail ? pointIndex(clientY, scroller.scrollHeight) : Number(rail.getAttribute('aria-valuenow')) - 1;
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
    pointerY = undefined;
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
        let tick = markers[indices.get(item.id)]?.tick;
        if (!tick) {
          tick = document.createElement('span');
          tick.className = 'transcript-tick';
          tick.setAttribute('aria-hidden', 'true');
          tick.dataset.message = item.id;
        }
        marker = { id: item.id, tick, element: entries.get(item.id), user: excerpt(item.text, 180), assistant: '' };
        next.push(marker);
      } else if (marker && !marker.assistant && item.role === 'assistant') {
        marker.assistant = excerpt(item.text, 360);
      }
    }
    if (next.length !== markers.length || next.some(({ tick }, index) => tick !== markers[index].tick)) {
      rail.replaceChildren(...next.map(({ tick }) => tick));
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
      selectedId = pointerY = undefined;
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
