// The knowledge-base builder page of the oep.kb-sources and oep.bi-knowledge Applications (design §4.1). It runs in
// OEP's sandboxed frame and reaches OEP only through @oep/app-bridge. `__OEP_MULTI_SOURCE__` is set by the build:
// true for Knowledge Base (multi-source), false for BI Knowledge.
import { connect } from '../../../apps/app-sdk/lib/app-bridge.js';
import { openBiBuilder } from '../../../apps/web/src/bi-builder.js';
import { initializeLocale, message, setLocale, setText } from '../../../apps/web/src/i18n.js';
import { useHostSecrets } from '../../../apps/web/src/knowledge-sources.js';
import { call, pageApi, sessionDraft, setBridge } from './host.js';
import { framePanels } from './panels.js';
import { localStorage } from './shims/storage.js';

const area = document.getElementById('builder');
setText(area, message('applications.loading'));

try {
  const bridge = await connect();
  setBridge(bridge);
  setLocale(bridge.host.locale);
  initializeLocale();
  bridge.on('locale.changed', ({ locale }) => setLocale(locale));
  const { values } = await call('viewer.list');
  localStorage.connect((method, params) => void call(method, params).catch(() => {}), values);
  if (__OEP_MULTI_SOURCE__ && bridge.host.knowledgeSources) {
    useHostSecrets({ request: target => call('secrets.request', target), status: target => call('secrets.status', target) });
  }
  const draft = await sessionDraft('draft');
  const stop = new AbortController();
  addEventListener('pagehide', () => stop.abort(), { once: true });

  // A review opens in the workbench; its handle closes when the owner closes it there (nav.closed), so the builder can
  // refresh as it does after the workbench review panel closes.
  const reviews = new Map();
  bridge.on('nav.closed', ({ handle }) => { reviews.get(handle)?.abort(); reviews.delete(handle); });
  // focus: 'approve' asks OEP to open the review at its 核准 button (OEP 1.0.65 and later; earlier versions ignore it).
  async function openReview(id, _opener, _signal, scope, focus) {
    const { handle } = await call('nav.open', { target: 'review', id, ...(scope && { scope }), ...(focus && { focus }) });
    if (!handle) return null;
    const closed = new AbortController();
    reviews.set(handle, closed);
    return { signal: closed.signal };
  }
  const openKnowledge = (vault, options) => void call('nav.open', { target: 'knowledge', ...(vault && { vault }),
    ...(options?.access === true && { access: true }) }).catch(() => {});
  const openProject = project => call('nav.open', { target: 'project', project });

  area.replaceChildren();
  await bridge.ready();
  // Knowledge-Base's side-panel tabs look and behave like the workbench's (owner request 2026-12-16); BI Knowledge is
  // frozen at 1.9.8 and keeps its own.
  if (__OEP_MULTI_SOURCE__) document.body.dataset.sources = 'multi';
  await openBiBuilder(area, pageApi(), stop.signal, openReview, draft, framePanels(document, { workbenchTabs: __OEP_MULTI_SOURCE__ }),
    openKnowledge, openProject,
    __OEP_MULTI_SOURCE__);
} catch (error) {
  // Inside OEP the host shows its own message when the bridge fails; this text is for the SDK preview and older hosts.
  area.textContent = error?.message ?? String(error);
}
