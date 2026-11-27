import { request } from './api.js';
import { message, setText } from './i18n.js';

const path = '/api/web/browser-handoff';

/** Shows an active hand-off until Edge closes or the view closes. */
export async function showBrowserHandoff(container, signal) {
  const notice = document.createElement('div');
  notice.className = 'browser-handoff';
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  setText(status, message('browser.handoff'));
  const next = document.createElement('button');
  next.type = 'button';
  next.disabled = true;
  setText(next, message('browser.continue'));
  const error = document.createElement('p');
  error.setAttribute('role', 'status');
  notice.append(status, next, error);
  container.append(notice);

  let continuing = false;
  let finished = false;
  next.addEventListener('click', async () => {
    continuing = next.disabled = true;
    setText(error, '');
    try {
      const result = await request(path, { data: { action: 'continue' }, signal: AbortSignal.any([signal, AbortSignal.timeout(25_000)]) });
      finished = !result.handoff;
    } catch {
      if (!signal.aborted) setText(error, message('browser.handoffRetry'));
    } finally {
      continuing = false;
      next.disabled = finished;
    }
  });
  try {
    while (!finished && !signal.aborted) {
      try {
        const { handoff } = await request(path, { signal: AbortSignal.any([signal, AbortSignal.timeout(3000)]) });
        if (!handoff) return;
        next.disabled = continuing;
      } catch {
        if (!signal.aborted) setText(error, message('browser.handoffRetry'));
      }
      if (!finished && !signal.aborted) await new Promise(resolve => setTimeout(resolve, 1000));
    }
  } finally { notice.remove(); }
}
