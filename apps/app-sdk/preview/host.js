// The fake OEP host of `oep-app preview`. It speaks the same bridge as OEP (app-bridge-host.js is OEP's own file), applies
// the manifest's permission rules the preview server reports, and answers runtime methods from preview/fixtures.
import { BridgeError, bridgeMethods, bridgeVersion, serveBridge } from '/app-bridge-host.js';

const $ = id => document.getElementById(id);
const viewer = new Map();
const session = new Map();
let bridge;
let config;

function log(method, outcome, refused) {
  const item = document.createElement('li');
  item.textContent = method + ' → ' + outcome;
  if (refused) item.className = 'refused';
  $('calls').prepend(item);
}

const theme = () => ({ scheme: $('theme').value, density: 'comfortable', tokens: {} });
const pageTitle = () => config.page.title[$('locale').value] ?? config.page.id;

function handlers() {
  const own = {
    'host.info': () => ({ bridge: bridgeVersion, locale: $('locale').value, theme: theme(),
      application: config.application, page: { id: config.page.id, title: pageTitle() }, permissions: config.permissions,
      builder: false, knowledgeSources: false, approvedSources: config.permissions.sourceBroker === 'approved-sources',
      methods: bridgeMethods(own, config.methods), preview: true }),
    'ui.ready': params => {
      if (params.error === 'version-mismatch') throw new BridgeError('version-mismatch', 'The page needs another bridge MAJOR.');
      $('state').textContent = 'Page ready (ui.ready)';
      document.body.dataset.ready = '';
      return { ok: true };
    },
    'ui.title': ({ title }) => { document.title = String(title); return null; },
    'ui.key': ({ key }) => null,
    'ui.focusExit': () => { $('reload').focus(); return null; },
    'viewer.get': ({ key }) => ({ value: viewer.has(key) ? viewer.get(key) : null }),
    'viewer.set': ({ key, value }) => { viewer.set(String(key), value); return null; },
    'viewer.delete': ({ key }) => { viewer.delete(String(key)); return null; },
    'viewer.list': () => ({ values: Object.fromEntries(viewer) }),
    'session.get': ({ key }) => ({ value: session.has(key) ? session.get(key) : null }),
    'session.set': ({ key, value }) => { session.set(String(key), value); return null; },
    'session.delete': ({ key }) => { session.delete(String(key)); return null; },
    'jobs.watch': ({ id }) => {
      const update = config.fixtures['jobs.status'];
      if (update) setTimeout(() => bridge?.emit('job.update', { ...update, id }), 50);
      return null;
    },
    'jobs.unwatch': () => null,
    'nav.external': ({ url }) => { log('nav.external', 'OEP would open ' + url); return null; },
    'nav.open': params => { log('nav.open', 'OEP would open ' + params.target); return { handle: null }; },
  };
  return own;
}

function forward(method, params) {
  const allowed = method === 'jobs.start' ? config.workers.includes(params.worker) : config.methods.includes(method);
  if (!allowed) throw new BridgeError('runtime-forbidden', method + ' is not allowed by this manifest (OEP refuses it the same way).');
  if (!Object.hasOwn(config.fixtures, method)) {
    throw new BridgeError('preview-no-fixture', 'Add preview/fixtures/' + method + '.json with the answer the preview should give.');
  }
  return structuredClone(config.fixtures[method]);
}

async function open() {
  bridge?.close();
  bridge = undefined;
  delete document.body.dataset.ready;
  $('frame-area').replaceChildren();
  $('problem').hidden = true;
  const response = await fetch('/config', { cache: 'no-store' });
  const body = await response.json();
  if (!response.ok) {
    $('problem').hidden = false;
    $('problem').textContent = body.error;
    $('state').textContent = 'The SDK refuses this package';
    return;
  }
  config = body;
  $('application').textContent = config.application.id + ' ' + config.application.version;
  $('warnings').replaceChildren(...config.warnings.map(text => Object.assign(document.createElement('li'), { textContent: text })));
  $('warnings').hidden = !config.warnings.length;
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-scripts allow-forms allow-downloads');
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.title = pageTitle();
  frame.style.minBlockSize = config.page.ui.minHeight + 'px';
  let loads = 0;
  frame.addEventListener('load', () => {
    // As in OEP: one port, after the first load only. A page that navigates itself is not connected again.
    if (++loads > 1) { bridge?.close(); return; }
    const channel = new MessageChannel();
    const own = handlers();
    bridge = serveBridge(channel.port1, {
      handlers: Object.fromEntries(Object.entries(own).map(([name, handler]) => [name, async (params, context) => {
        try { const result = await handler(params, context); log(name, 'ok'); return result; }
        catch (error) { log(name, error.code ?? 'failed', true); throw error; }
      }])),
      forward: async (method, params) => {
        try { const result = forward(method, params); log(method, 'fixture'); return result; }
        catch (error) { log(method, error.code ?? 'failed', true); throw error; }
      },
      onError: error => log('(message)', error.code ?? 'invalid', true),
    });
    frame.contentWindow.postMessage({ type: 'oep.bridge', version: bridgeVersion }, '*', [channel.port2]);
  });
  frame.src = '/' + config.page.ui.entry;
  $('frame-area').append(frame);
  $('state').textContent = 'Waiting for ui.ready…';
}

$('locale').addEventListener('change', () => { bridge?.emit('locale.changed', { locale: $('locale').value }); });
$('theme').addEventListener('change', () => {
  document.documentElement.dataset.theme = $('theme').value;
  bridge?.emit('host.theme', theme());
});
$('reload').addEventListener('click', () => { void open(); });
const query = new URLSearchParams(location.search);
if (query.get('locale') === 'en') $('locale').value = 'en';
if (query.get('theme') === 'dark') $('theme').value = 'dark';
document.documentElement.dataset.theme = $('theme').value;
void open();
