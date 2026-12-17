// The Application page host (docs/design/APPLICATION_SELF_CONTAINED_UI.md §2.2–§2.5). An Application page with its own
// code runs in a sandboxed frame with an opaque origin, loaded from the UI route with its page grant. The frame reaches
// OEP only through the bridge served here; runtime methods are checked against the manifest by the adapter.
import { errorText, request } from './api.js';
import { bridgeMethods, bridgeVersion, BridgeError, exclusive, repoServiceFields, requiredText, serveBridge, serviceCall } from './app-bridge-host.js';
import { confirmForApplication } from './app-confirm.js';
import { externalURL, openReader } from './document-preview.js';
import { getLocale, message, resolveText, setText } from './i18n.js';
import { openKnowledgeExport } from './knowledge-export.js';

// Runtime methods a page may call (forwarded to the adapter, which checks the manifest), listed for host.info().methods.
const runtimeMethods = ['jobs.start', 'jobs.status', 'jobs.cancel', 'sources.list', 'sources.reference', 'sources.url',
  'data.read', 'data.write', 'settings.read', 'settings.write', 'reviews.status', 'publish.request', 'components.list',
  'knowledge.editions.list', 'knowledge.cards.list', 'intake.list', 'intake.resume', 'intake.submit',
  'viewer.get', 'viewer.set', 'viewer.delete', 'viewer.list',
  // Generic Application calls of the Knowledge pipeline design §6.2.
  'files.pick', 'repo.list', 'repo.create', 'repo.update', 'repo.delete', 'repo.revert', 'repo.discard', 'helpers.list', 'helpers.run',
  'repo.serviceList', 'repo.clone', 'repo.remote'];
// Host methods only the first-party builder pages may use (the builder ID gate stays, owner answer 1).
const builderOnly = new Set(['reviews.action', 'knowledge.cardpreview', 'knowledge.passage', 'sources.service',
  'bi.originalpdf', 'secrets.status', 'secrets.request', 'secrets.clear']);
const reviewActions = new Set(['progress', 'publish', 'use-locally']);
// OEP's own pdf.js data (apps/adapter/src/http/pdf-assets.ts): a page that bundles pdf.js cannot fetch it from the frame.
const pdfAsset = /^(?:cmaps\/[\w-]+\.bcmap|standard_fonts\/Foxit\w+\.pfb|wasm\/(?:jbig2|openjpeg|qcms_bg)\.wasm)$/;
const navTargets = new Set(['knowledge', 'review', 'project', 'export', 'reader', 'marketplace', 'applications', 'repo-file', 'repo-folder']);
// Workbench localStorage keys the builder pages used before they moved into their Applications (§4.2). They are copied
// into viewer.* once, on the first open of a page with its own code; the old keys stay for a rollback.
const legacyViewerKeys = {
  'oep.kb-sources': key => key === 'oep.kb-sources.topRowCollapsed' || key.startsWith('oep.kb-sources.domainScope.')
    || key.startsWith('oep.kb-sources.serverAddress.'),
  'oep.bi-knowledge': key => key.startsWith('oep.bi.domainScope.'),
};
const sessionLimit = { keys: 64, bytes: 64 * 1024 };
const readyTimeoutMs = 30_000;

let tokenNames;
/** The workbench's design tokens (custom properties on :root), sent as host.theme (§2.4). */
function themeTokens() {
  if (!tokenNames) {
    tokenNames = new Set();
    for (const sheet of document.styleSheets) {
      let rules;
      try { rules = sheet.cssRules; } catch { continue; }
      for (const rule of rules) {
        if (rule.selectorText !== ':root') continue;
        for (const name of rule.style) if (name.startsWith('--')) tokenNames.add(name);
      }
    }
  }
  const style = getComputedStyle(document.documentElement);
  return Object.fromEntries([...tokenNames].map(name => [name, style.getPropertyValue(name).trim()]).filter(([, value]) => value));
}

export function hostTheme() {
  const root = document.documentElement;
  const chosen = root.dataset.theme;
  const dark = chosen === 'dark' || (chosen !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
  return { scheme: dark ? 'dark' : 'light', density: root.dataset.density ?? 'comfortable', tokens: themeTokens() };
}

// Review ids are longer than a UUID: a builder run's review is 'extract-' or 'working-' and a 64-digit hash (72
// characters). A 64-character cap here made 開啟審核 and the 發布 area fail right after 送審 (field report on 1.0.62).
const reviewIdLimit = 128;
const plainText = (value, limit) => typeof value === 'string' && value.trim() && value.length <= limit && !/[\p{Cc}]/u.test(value) ? value : undefined;
const safeName = name => (plainText(name, 200) ?? 'download').replace(/[\\/:*?"<>|]/g, '_');

/**
 * Shows a page with its own code inside `area`. `view` is the page grant from /pages; `api` is the runtime client of that
 * grant (plugins.js pageAPI). `services` are the workbench functions the bridge may call on the page's behalf.
 */
export function mountApplicationPage(area, { plugin, view, api, signal, fallback, title, session, services }) {
  const frame = document.createElement('iframe');
  frame.className = 'application-frame';
  frame.setAttribute('sandbox', 'allow-scripts allow-forms allow-downloads');
  frame.setAttribute('allow', '');
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.dataset.application = plugin.id;
  frame.title = resolveText(title);
  frame.style.setProperty('--application-frame-min', view.ui.minHeight + 'px');
  const status = document.createElement('p');
  status.className = 'application-frame-status';
  status.setAttribute('role', 'status');
  const toast = document.createElement('p');
  toast.className = 'application-frame-toast';
  toast.setAttribute('role', 'status');
  toast.setAttribute('aria-live', 'polite');
  area.append(status, toast, frame);
  const base = `/api/applications/${plugin.id}/ui/${view.token}/`;
  const navigations = new Map();
  const watchers = new Map();
  let loads = 0;
  let bridge;
  let ready = false;
  let closed = false;

  const fail = (text) => {
    if (closed) return;
    close(true);
    // The frame's document is no longer this page's: take it out of the workbench, not only its bridge.
    frame.remove();
    fallback.hidden = false;
    setText(status, text ?? message('server.plugin-page-unavailable'));
  };
  const timer = setTimeout(() => { if (!ready) fail(); }, readyTimeoutMs);

  function close(revoke) {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    bridge?.close();
    for (const stop of watchers.values()) stop.abort();
    watchers.clear();
    for (const observer of observers) observer.disconnect();
    scheme.removeEventListener('change', themeChanged);
    if (revoke) void request(`/api/applications/${plugin.id}/runtime/revoke`, { data: {}, pluginToken: api.token?.() ?? view.token }).catch(() => {});
  }
  signal.addEventListener('abort', () => { close(true); frame.remove(); }, { once: true });

  const builder = view.builder === true;
  const allowed = method => !builderOnly.has(method) || builder;
  const applicationName = () => plugin.name?.[getLocale()] ?? plugin.name?.en ?? plugin.id;
  // OEP's own dialog, outside the frame, names the Application and the exact address before OEP acts (§2.5).
  const addressTexts = {
    external: () => [message('applications.confirm-external-title', { name: applicationName() }), message('applications.confirm-external-intro')],
    reader: () => [message('applications.confirm-reader-title', { name: applicationName() }), message('applications.confirm-reader-intro')],
  };
  const confirmAddress = (kind, url) => confirmForApplication({
    title: addressTexts[kind]()[0],
    intro: addressTexts[kind]()[1],
    rows: [[message('applications.confirm-application'), applicationName()], [message('applications.confirm-address'), url]],
    confirmLabel: message('applications.confirm-open'), opener: frame, signal,
  });
  // One host secret dialog at a time, with a short pause after it closes (§6.2 per-method limits).
  const secretDialog = exclusive();
  // OEP's own trust dialog for a knowledge-service certificate: server, fingerprint and, when known, the earlier one and issuer.
  const confirmTrust = offer => confirmForApplication({
    title: message('applications.confirm-trust-title'),
    intro: offer.issue === 'service-use-system-trust' ? message('applications.confirm-system-trust-intro', { name: applicationName() }) :
      message('applications.confirm-trust-intro', { name: applicationName() }),
    rows: [[message('applications.confirm-application'), applicationName()], [message('applications.confirm-server'), offer.origin],
      [message('applications.confirm-fingerprint'), offer.fingerprint],
      ...(offer.previous ? [[message('applications.confirm-previous-fingerprint'), offer.previous]] : []),
      ...(offer.issuer ? [[message('applications.confirm-issuer'), offer.issuer]] : [])],
    confirmLabel: message('applications.confirm-trust'), opener: frame, signal,
  });
  const handlers = {
    'host.info': () => ({ bridge: bridgeVersion, locale: getLocale(), theme: hostTheme(),
      application: { id: plugin.id, version: plugin.version, name: plugin.name },
      page: { id: view.id, title: view.title }, permissions: plugin.permissions, builder, knowledgeSources: view.knowledgeSources === true,
      approvedSources: view.approvedSources === true, methods: bridgeMethods(handlers, runtimeMethods).filter(allowed) }),
    'ui.ready': params => {
      if (params.error === 'version-mismatch') {
        fail(message('server.plugin-bridge-unsupported'));
        return null;
      }
      ready = true;
      clearTimeout(timer);
      fallback.hidden = true;
      setText(status, '');
      frame.dataset.ready = '';
      return { ok: true };
    },
    'ui.title': ({ title: next }) => {
      const text = plainText(next, 200);
      if (!text) throw new BridgeError('bridge-invalid', 'A title is a short text.');
      // Text only: a page never puts markup into the workbench (§6.2).
      services.setTitle?.(text);
      frame.title = text;
      return null;
    },
    'ui.key': ({ key, shift }) => {
      if (key === 'F6') (shift ? services.focusRegion?.('previous') : services.focusRegion?.('next')) ?? services.focusTitle?.();
      else if (key === 'Escape') document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      return null;
    },
    'ui.focusExit': ({ direction }) => {
      if (direction === 'backward') services.focusTitle?.();
      else (frame.parentElement?.nextElementSibling?.querySelector('button, a[href], input, select, textarea, summary') ?? null)?.focus() ??
        services.focusTitle?.();
      return null;
    },
    'ui.download': ({ name, bytes, type }) => {
      if (!(bytes instanceof ArrayBuffer)) throw new BridgeError('bridge-invalid', 'A download needs bytes.');
      // Rate-limited per frame by the bridge (bridgeRates['ui.download']).
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([bytes], { type: plainText(type, 100) ?? 'application/octet-stream' }));
      link.download = safeName(name);
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      return null;
    },
    'session.get': ({ key }) => ({ value: session.has(sessionKey(key)) ? JSON.parse(session.get(sessionKey(key))) : null }),
    'session.set': ({ key, value }) => {
      const name = sessionKey(key);
      const text = JSON.stringify(value ?? null);
      if (text.length > sessionLimit.bytes) throw new BridgeError('bridge-too-large', 'A session value is at most 64 KiB.');
      if (!session.has(name) && [...session.keys()].length >= sessionLimit.keys) throw new BridgeError('bridge-busy', 'Too many session values.');
      session.set(name, text);
      return null;
    },
    'session.delete': ({ key }) => { session.delete(sessionKey(key)); return null; },
    'notify.toast': ({ text }) => {
      const value = plainText(text, 400);
      if (!value) throw new BridgeError('bridge-invalid', 'A toast is a short text.');
      toast.textContent = value;
      return null;
    },
    'nav.external': async ({ url }) => {
      const target = externalURL(url);
      if (!target) throw new BridgeError('bridge-invalid', 'Only http and https links open in the browser.');
      // The page never opens the browser by itself: the person confirms the address in OEP's dialog first.
      if (!await confirmAddress('external', target)) return { opened: false };
      await request('/api/preview/open', { data: { url: target }, signal });
      return { opened: true };
    },
    'nav.open': async params => {
      const target = params.target;
      if (!navTargets.has(target)) throw new BridgeError('bridge-invalid', 'Unknown navigation target.');
      if (target === 'knowledge') services.openKnowledge?.(plainText(params.vault, 192), params.access === true ? { access: true } : undefined);
      else if (target === 'project') await services.openProject?.(plainText(params.project, 80));
      else if (target === 'marketplace') document.dispatchEvent(new CustomEvent('oep:open-marketplace', { detail: { returnTo: 'knowledge' } }));
      else if (target === 'applications') document.getElementById('open-capabilities')?.click();
      else if (target === 'repo-file') {
        // One file of the Application's own repository in OEP's read-only preview (a same-origin OEP window); the
        // adapter refuses .git/ and links and sends a strict CSP for HTML and SVG.
        const { url } = await api.call('repo.preview', { id: requiredText(params.id, 64, 'A repository id'),
          path: requiredText(params.path, 1024, 'A path') });
        window.open(url, '_blank', 'noopener,noreferrer');
        return { handle: null, opened: true };
      } else if (target === 'repo-folder') return api.call('repo.reveal', { id: requiredText(params.id, 64, 'A repository id') });
      else if (target === 'reader') {
        // The reader makes OEP fetch the page: only the builder pages use it, and only after the person confirms.
        if (!builder) throw new BridgeError('bridge-forbidden', 'This page may not open the reader.');
        const url = externalURL(params.url);
        if (!url) throw new BridgeError('bridge-invalid', 'Only http and https pages open in the reader.');
        if (!await confirmAddress('reader', url)) return { handle: null, opened: false };
        openReader(services.openPanel, url, frame);
      } else if (target === 'export') {
        if (!builder) throw new BridgeError('bridge-forbidden', 'This page may not export knowledge.');
        const edition = params.id !== undefined ? { id: plainText(params.id, reviewIdLimit) } :
          { vault: plainText(params.vault, 192), revision: plainText(params.revision, 192) };
        void openKnowledgeExport(services.openPanel, edition, frame);
      } else if (target === 'review') {
        if (!builder) throw new BridgeError('bridge-forbidden', 'This page may not open reviews.');
        // focus: 'approve' opens it at its 核准 button (Knowledge-Base Application 1.2.19 and later).
        const preview = await services.openReview(plainText(params.id, reviewIdLimit), frame, signal, plainText(params.scope, 100),
          params.focus === 'approve' ? 'approve' : undefined);
        if (!preview) return { handle: null };
        const handle = crypto.randomUUID();
        navigations.set(handle, preview);
        preview.signal?.addEventListener('abort', () => {
          navigations.delete(handle);
          bridge?.emit('nav.closed', { handle });
        }, { once: true });
        return { handle };
      }
      return { handle: null };
    },
    'sources.add': async ({ name, bytes, mime }) => {
      if (!view.approvedSources) throw new BridgeError('bridge-forbidden', 'This Application does not take sources.');
      if (!(bytes instanceof ArrayBuffer) || !plainText(name, 200)) throw new BridgeError('bridge-invalid', 'A source needs a name and bytes.');
      return api.source(new File([bytes], name, { type: plainText(mime, 150) ?? '' }), Boolean(mime));
    },
    'jobs.watch': ({ id }, context) => {
      const key = 'job:' + requiredText(id, 36, 'A job id');
      const stop = new AbortController();
      context.subscribe(key, () => stop.abort());
      watchers.set(key, stop);
      void api.stream(id, AbortSignal.any([signal, stop.signal]), update => bridge?.emit('job.update', update))
        .catch(error => { if (!stop.signal.aborted && !signal.aborted) bridge?.emit('job.error', { id, message: resolveText(errorText(error)) }); })
        .finally(() => { watchers.delete(key); });
      return null;
    },
    'jobs.unwatch': ({ id }, context) => { context.unsubscribe('job:' + requiredText(id, 36, 'A job id')); return null; },
    'panels.get': ({ id }) => api.panel(requiredText(id, 200, 'A panel id')),
    'assets.pdf': async ({ path }) => {
      if (typeof path !== 'string' || !pdfAsset.test(path)) throw new BridgeError('bridge-invalid', 'Unknown pdf.js file.');
      const response = await fetch('/pdfjs/' + path, { signal });
      if (!response.ok) throw new BridgeError('bridge-failed', 'The pdf.js file is unavailable.');
      return { bytes: await response.arrayBuffer() };
    },
    'bi.originalpdf': async ({ id }) => {
      const response = await api.pdf(requiredText(id, 36, 'A source id'), signal);
      return { bytes: await response.arrayBuffer(), type: response.headers.get('Content-Type') ?? 'application/pdf' };
    },
    'reviews.action': ({ action, id, edit }) => {
      if (!reviewActions.has(action)) throw new BridgeError('bridge-invalid', 'Unknown review action.');
      return request('/api/knowledge/reviews', { data: { action, id: requiredText(id, reviewIdLimit, 'A review id'), ...(action === 'progress' && edit !== undefined && { edit }) }, signal });
    },
    'knowledge.cardpreview': ({ markdown }) => request('/api/knowledge/card-markdown/preview', { data: { markdown: String(markdown ?? '') }, signal }),
    'knowledge.passage': ({ locator }) => request('/api/knowledge/conversion-passage', { data: { locator: requiredText(locator, 2048, 'A locator') }, signal }),
    // Only the listed fields of each action reach the broker; certificate trust is added by OEP after the person
    // confirmed the server and fingerprint in OEP's own dialog (app-bridge-host.js serviceCall).
    'sources.service': params => {
      if (!view.knowledgeSources) throw new BridgeError('bridge-forbidden', 'Unknown Knowledge Server action.');
      return serviceCall(params, {
        send: data => request('/api/knowledge/sources', { data: { ...data, kind: 'service' }, signal }),
        confirm: confirmTrust,
      });
    },
    // The knowledge service for any Application's own repositories (Knowledge pipeline design §3.5). The page sends the
    // address only; the fingerprint is added here after the person trusted it in OEP's own dialog, as for sources.service.
    'repo.service': params => serviceCall(params, {
      fields: repoServiceFields, send: data => api.call('repo.service', data, signal), confirm: confirmTrust,
    }),
    'secrets.status': async params => api.call('bi.gitcredential', { action: 'status', ...gitSecret(params) }),
    'secrets.request': params => {
      const target = gitSecret(params);
      return secretDialog(() => new Promise((resolve, reject) => {
        // One host dialog at a time: never open the secret dialog over another frame's open confirmation.
        if (document.getElementById('application-confirm')?.open || document.getElementById('secret-entry')?.open) {
          return reject(new BridgeError('bridge-busy', 'OEP is already asking about another request.'));
        }
        // OEP's own masked dialog, outside the frame (§6.2 UI spoofing). The value goes to the adapter and never to the page.
        services.openSecretEntry({
          title: message('applications.secret-title', { name: applicationName() }),
          rows: [[message('kbSources.remote'), target.remote], [message('kbSources.username'), target.username]],
          save: value => api.call('bi.gitcredential', { action: 'store', ...target, token: value }),
          done: () => resolve({ set: true }),
          cancel: () => resolve({ set: false }),
          opener: frame,
        });
      }));
    },
    'secrets.clear': params => {
      const target = gitSecret(params);
      return secretDialog(async () => {
        const confirmed = await confirmForApplication({
          title: message('applications.confirm-clear-title'),
          intro: message('applications.confirm-clear-intro', { name: applicationName() }),
          rows: [[message('applications.confirm-application'), applicationName()], [message('kbSources.remote'), target.remote],
            [message('kbSources.username'), target.username]],
          confirmLabel: message('applications.confirm-remove'), opener: frame, signal,
        });
        if (!confirmed) return { cleared: false };
        await api.call('bi.gitcredential', { action: 'clear', ...target });
        return { cleared: true, set: false };
      });
    },
  };

  function gitSecret(params) {
    if (params.kind !== 'git' || !view.knowledgeSources) throw new BridgeError('bridge-forbidden', 'Only Git source tokens are requested here.');
    const remote = plainText(params.remote, 2048);
    const username = plainText(params.username, 200);
    if (!remote || !username) throw new BridgeError('bridge-invalid', 'A Git token needs the remote and the user name.');
    return { remote, username };
  }
  function sessionKey(key) {
    const name = plainText(key, 128);
    if (!name) throw new BridgeError('bridge-invalid', 'A session key is a short text.');
    return name;
  }

  // Theme, density and language follow the workbench while the page is open.
  const scheme = matchMedia('(prefers-color-scheme: dark)');
  const themeChanged = () => bridge?.emit('host.theme', hostTheme());
  scheme.addEventListener('change', themeChanged);
  let locale = getLocale();
  const observers = [new MutationObserver(() => {
    themeChanged();
    if (getLocale() !== locale) {
      locale = getLocale();
      bridge?.emit('locale.changed', { locale });
    }
  })];
  observers[0].observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-density', 'lang'] });

  frame.addEventListener('load', () => {
    loads += 1;
    if (loads > 1) {
      // A second document in the frame is a navigation the page should not make: end its grant (§2.2 navigation lock).
      fail();
      return;
    }
    const channel = new MessageChannel();
    bridge = serveBridge(channel.port1, {
      handlers, allowed,
      forward: (method, params) => api.call(method, params, signal),
      onError: () => {},
    });
    // The frame has an opaque origin, so the target origin is '*'. The host posts once, to the window it created.
    frame.contentWindow?.postMessage({ type: 'oep.bridge', version: bridgeVersion }, '*', [channel.port2]);
  });
  // Older viewer choices are copied before the page starts, so it reads them on its first viewer.list.
  void seedViewer().finally(() => { if (!closed) frame.src = base + view.ui.entry; });

  async function seedViewer() {
    const matches = builder && legacyViewerKeys[plugin.id];
    const marker = 'oep.app.' + plugin.id + '.viewerSeeded';
    try {
      if (!matches || localStorage.getItem(marker)) return;
      for (let index = 0; index < localStorage.length; index++) {
        const key = localStorage.key(index);
        if (!key || !matches(key)) continue;
        await api.call('viewer.set', { key: key.slice(0, 128), value: String(localStorage.getItem(key)).slice(0, 4096) }, signal);
      }
      localStorage.setItem(marker, '1');
    } catch { /* The page starts with its defaults. */ }
  }

  return { frame, close: () => close(true), get bridge() { return bridge; } };
}
