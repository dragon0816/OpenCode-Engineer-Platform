// The fake OEP host page: OEP's own bridge host (app-bridge-host.js, unchanged) in front of the fake core. The page runs
// in the same sandboxed, opaque-origin frame and under the same CSP as in OEP. Tests reach the fake as window.fake.
import { bridgeMethods, bridgeVersion, serveBridge } from '/app-bridge-host.js';
import { createFake } from '/fake-core.js';

const $ = id => document.getElementById(id);
const query = new URLSearchParams(location.search);
const fake = createFake();
window.fake = fake;
if (query.get('seed') !== 'none') fake.seed();
if (query.get('git') === 'missing') fake.git = 'missing';
if (query.get('locale') === 'en') $('locale').value = 'en';
if (query.get('theme') === 'dark') $('theme').value = 'dark';
document.body.dataset.theme = $('theme').value;

const viewer = new Map();
const theme = () => ({ scheme: $('theme').value, density: 'comfortable', tokens: {} });
const runtimeMethods = ['repo.list', 'repo.create', 'repo.update', 'repo.delete', 'repo.revert', 'repo.discard', 'repo.service', 'repo.serviceList',
  'repo.clone', 'repo.remote', 'files.pick', 'helpers.list', 'helpers.run', 'jobs.start', 'jobs.cancel', 'jobs.status'];
let bridge;

const handlers = {
  'host.info': () => ({ bridge: bridgeVersion, locale: $('locale').value, theme: theme(),
    application: { id: 'oep.knowledge', version: '1.0.6' }, page: { id: 'oep.knowledge.page', title: 'Knowledge' },
    permissions: {}, methods: bridgeMethods(handlers, runtimeMethods), preview: true }),
  'ui.ready': () => { document.body.dataset.ready = ''; $('state').textContent = 'Page ready'; return { ok: true }; },
  'ui.title': ({ title }) => { document.title = String(title); return null; },
  'ui.key': () => null,
  'ui.focusExit': () => { $('locale').focus(); return null; },
  'viewer.get': ({ key }) => ({ value: viewer.has(key) ? viewer.get(key) : null }),
  'viewer.set': async ({ key, value }) => {
    // As OEP: text values of at most 4 KiB.
    if (typeof value !== 'string' || new TextEncoder().encode(value).length > 4096) throw Object.assign(new Error('runtime-input'), { detail: { code: 'runtime-input' } });
    // fake.viewerDelay holds a save for that many milliseconds; fake.viewerPending counts the saves being held.
    if (fake.viewerDelay) {
      fake.viewerPending = (fake.viewerPending ?? 0) + 1;
      await new Promise(resolve => setTimeout(resolve, fake.viewerDelay));
      fake.viewerPending--;
    }
    viewer.set(String(key), value);
    return { ok: true };
  },
  'viewer.delete': ({ key }) => { viewer.delete(String(key)); return { ok: true }; },
  'viewer.list': () => ({ values: Object.fromEntries(viewer) }),
  'jobs.watch': ({ id }) => { void fake.watch(String(id)); return null; },
  'jobs.unwatch': () => null,
  'notify.toast': () => null,
  // As OEP's app frame: the page hands over bytes and a file name; OEP saves them where the person chooses.
  // fake.downloadDelay: ms the save takes (as while the person picks a folder).
  'ui.download': async ({ name, bytes, type }) => {
    if (fake.downloadDelay) await new Promise(resolve => setTimeout(resolve, fake.downloadDelay));
    const data = bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : new Uint8Array(0);
    fake.downloads.push({ name: String(name), type: String(type ?? ''), text: new TextDecoder().decode(data), head: [...data.slice(0, 3)] });
    return { saved: true };
  },
  'nav.open': params => { fake.opened.push({ ...params }); fake.calls.push({ method: 'nav.open', params: { ...params } }); return { opened: true }; },
  'nav.external': params => { fake.opened.push({ target: 'external', ...params }); return { opened: true }; },
  // As OEP's app frame (1.0.5 PDF preview): pdf.js's CMaps, standard fonts and decoders from the host's copy of pdf.js.
  'assets.pdf': async ({ path }) => {
    if (typeof path !== 'string' || !/^(?:cmaps\/[\w-]+\.bcmap|standard_fonts\/Foxit\w+\.pfb|wasm\/(?:jbig2|openjpeg|qcms_bg)\.wasm)$/.test(path)) {
      throw Object.assign(new Error('bridge-invalid'), { code: 'bridge-invalid' });
    }
    fake.calls.push({ method: 'assets.pdf', params: { path } });
    const response = await fetch('/pdfjs/' + path);
    if (!response.ok) throw Object.assign(new Error('bridge-failed'), { code: 'bridge-failed' });
    return { bytes: await response.arrayBuffer() };
  },
};

function open() {
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-scripts allow-forms allow-downloads');
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.title = 'Knowledge';
  let loads = 0;
  frame.addEventListener('load', () => {
    if (++loads > 1) { bridge?.close(); return; }
    const channel = new MessageChannel();
    bridge = serveBridge(channel.port1, { handlers, forward: (method, params) => fake.call(method, params) });
    fake.emit = (event, data) => bridge?.emit(event, data);
    frame.contentWindow.postMessage({ type: 'oep.bridge', version: bridgeVersion }, '*', [channel.port2]);
  });
  frame.src = '/ui/index.html';
  $('frame-area').replaceChildren(frame);
}

$('locale').addEventListener('change', () => bridge?.emit('locale.changed', { locale: $('locale').value }));
$('theme').addEventListener('change', () => {
  document.body.dataset.theme = $('theme').value;
  bridge?.emit('host.theme', theme());
});
window.reopen = () => { delete document.body.dataset.ready; bridge?.close(); open(); };
open();
