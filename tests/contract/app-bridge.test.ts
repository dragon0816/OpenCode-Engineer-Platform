// Application page code and the page bridge 1.0 (docs/design/APPLICATION_SELF_CONTAINED_UI.md §2, §5, §6):
// manifest `ui` entries and UI file checks in the shared parser, and the bridge's message validation, permission
// refusal and version rules, with the host core and the SDK client over a real MessageChannel.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { unzipSync, zipSync } from 'fflate';
import { bridgeVersion, sha256, uiMinimumOep, verifyPackage } from '../../apps/adapter/src/plugins/package.ts';
import { applicationUiPolicy } from '../../apps/adapter/src/plugins/http.ts';
import { applicationUiPrefix, frameNavigationAllowed } from '../../apps/desktop/src/policy.ts';
import { bridgeLimits, bridgeMajor, cleanValue, parseRequest, serveBridge, bridgeVersion as hostBridgeVersion } from '../../apps/web/src/app-bridge-host.js';
import { bridgeCompatible, bridgeOverPort, cleanResult, clientVersion, jsonParams } from '../../apps/app-sdk/lib/app-bridge.js';
import { samplePlugin } from '../fixtures/plugins/package.ts';

type Entries = Record<string, Uint8Array>;
const repack = (entries: Entries, change: (manifest: Record<string, any>, entries: Entries) => void) => {
  const copy: Entries = { ...entries };
  const manifest = JSON.parse(Buffer.from(copy['manifest.json']).toString());
  change(manifest, copy);
  manifest.files = Object.keys(copy).filter(name => name.startsWith('payload/'))
    .map(name => ({ path: name.slice(8), size: copy[name].length, sha256: sha256(copy[name]) }));
  copy['manifest.json'] = Buffer.from(JSON.stringify(manifest));
  return Buffer.from(zipSync(copy, { level: 0 }));
};
const uiPackage = (files: Record<string, string | undefined> = {}, ui: { bridge?: string } = {}) =>
  samplePlugin({ runtime: true, ui: { ...ui, files } });

test('the host and the SDK client speak the same bridge version as the parser', () => {
  assert.equal(hostBridgeVersion, bridgeVersion);
  assert.equal(clientVersion, bridgeVersion);
  assert.equal(uiMinimumOep, '1.0.60');
  assert.equal(bridgeMajor('1.0.0'), 1);
  assert.ok(Number.isNaN(bridgeMajor('1.0')));
  assert.ok(bridgeCompatible('1.4.2'));
  assert.equal(bridgeCompatible('2.0.0'), false);
  assert.equal(bridgeCompatible('nonsense'), false);
});

test('a page with its own code is admitted with its UI summary and the page names its entry', () => {
  const plugin = verifyPackage(uiPackage());
  assert.equal(plugin.manifest.format, 'oep.app/v1');
  const page = plugin.manifest.components.pages[0];
  assert.deepEqual('ui' in page && page.ui, { entry: 'ui/index.html', bridge: '^1.0', minHeight: 480 });
  assert.deepEqual(plugin.views[0].ui, { entry: 'ui/index.html', bridge: '^1.0', minHeight: 480 });
  assert.equal(plugin.ui?.pages, 1);
  assert.equal(plugin.ui?.files, 5);
  assert.ok(plugin.ui!.bytes > 1000 && plugin.ui!.bytes < 64 * 1024);
  assert.deepEqual(plugin.ui?.warnings, []);
  // A package without page code reports none.
  assert.equal(verifyPackage(samplePlugin({ runtime: true })).ui, undefined);
});

test('the parser refuses page code it cannot show safely, with a readable reason', () => {
  const refused = (bytes: Buffer, pattern: RegExp) => assert.throws(() => verifyPackage(bytes), pattern);
  const base = unzipSync(uiPackage());
  refused(repack(base, manifest => { manifest.format = 'oep.plugin/v1'; }), /invalid-package/);
  refused(repack(base, manifest => { manifest.oepCompatibility = '>=1.0.49 <2.0.0'; }), /oepCompatibility >=1\.0\.60/);
  assert.doesNotThrow(() => verifyPackage(repack(base, manifest => { manifest.oepCompatibility = '>=1.0.60 <2.0.0'; })));
  refused(uiPackage({}, { bridge: '^2.0' }), /bridge-unsupported/);
  refused(uiPackage({}, { bridge: 'not a range' }), /SemVer range/);
  refused(repack(base, manifest => { manifest.components.pages[0].ui.entry = 'page.json'; }), /ui\.entry/);
  refused(repack(base, manifest => { manifest.components.pages[0].ui.minHeight = 50; }), /invalid-package/);
  refused(repack(base, manifest => { manifest.components.pages[0].ui.extra = true; }), /invalid-package/);
  refused(repack(base, (manifest, entries) => { manifest.components.panels[0].ui = { entry: 'ui/index.html', bridge: '^1.0' }; void entries; }), /invalid-package/);
  const html = (body: string) => uiPackage({ 'index.html': `<!doctype html><html><head><script type="module" src="main.js"></script></head><body>${body}</body></html>` });
  refused(html('<script>alert(1)</script>'), /inline <script>/);
  refused(html('<button onclick="go()">x</button>'), /event attributes/);
  refused(html('<a href="javascript:void(0)">x</a>'), /javascript: URLs/);
  refused(html('<base href="/">'), /<base>/);
  refused(html('<img src="https://example.com/pixel.png">'), /remote references/);
  refused(html('<p style="color:red">x</p>'), /inline styles/);
  refused(html('<meta http-equiv="refresh" content="0">'), /http-equiv/);
  refused(uiPackage({ 'other.html': '<!doctype html><p>x</p>' }), /only the declared ui\.entry/);
  refused(uiPackage({ 'notes.txt': 'plain text' }), /page files may be/);
  refused(uiPackage({ 'remote.js': "import x from 'https://example.com/x.js';" }), /remote imports/);
  refused(uiPackage({ 'lazy.js': "await import('//example.com/x.js');" }), /remote imports/);
  refused(uiPackage({ 'theme.css': "@import url('https://example.com/x.css');" }), /remote URLs/);
  refused(uiPackage({ 'index.html': undefined }), /invalid-package/);
  refused(uiPackage({ 'big.js': 'x'.repeat(8 * 1024 * 1024) }), /exceed 8 MiB|invalid-package/);
  // eval is a warning: the CSP blocks it at run time.
  assert.match(verifyPackage(uiPackage({ 'dynamic.js': 'export const f = () => eval("1");' })).ui!.warnings[0], /eval/);
  // Files under ui/ need a page that declares page code.
  refused(repack(base, manifest => { delete manifest.components.pages[0].ui; }), /need a page with a ui entry/);
});

test('UI responses carry the design CSP, and the desktop keeps a page frame inside its own UI route', () => {
  const origin = 'http://127.0.0.1:48123';
  const policy = applicationUiPolicy(origin);
  for (const directive of ["default-src 'none'", "script-src 'self'", "connect-src 'none'", "form-action 'none'", "base-uri 'none'",
    'frame-ancestors ' + origin, 'sandbox allow-scripts allow-forms allow-downloads', 'worker-src blob:']) {
    assert.ok(policy.includes(directive), directive);
  }
  assert.doesNotMatch(policy, /unsafe-inline|unsafe-eval|allow-same-origin|allow-popups|allow-top-navigation/);
  const grant = '0b6c3f8e-5d0a-4c35-9a7d-2f8e9c1b4a6d';
  const frame = `${origin}/api/applications/oep.kb-sources/ui/${grant}/index.html`;
  assert.equal(applicationUiPrefix(frame, origin), `/api/applications/oep.kb-sources/ui/${grant}/`);
  assert.equal(frameNavigationAllowed(`${origin}/api/applications/oep.kb-sources/ui/${grant}/other.html`, frame, origin), true);
  for (const target of [origin + '/', `${origin}/api/applications/oep.kb-sources/ui/${'1'.repeat(8)}-5d0a-4c35-9a7d-2f8e9c1b4a6d/index.html`,
    'https://docs.google.com/document/d/x/preview', 'about:blank', 'data:text/html,x']) {
    assert.equal(frameNavigationAllowed(target, frame, origin), false, target);
  }
  // Other frames keep today's rule.
  assert.equal(frameNavigationAllowed(origin + '/document-preview.html', origin + '/', origin), true);
  assert.equal(frameNavigationAllowed('https://example.com/', origin + '/', origin), false);
});

test('host message validation refuses malformed, oversized, nested and prototype-polluting requests', () => {
  for (const bad of [null, 'text', [], { id: 0, method: 'host.info' }, { id: 1.5, method: 'host.info' }, { id: 1 },
    { id: 1, method: 'not a method' }, { id: 1, method: 'host.info', params: [] }, { id: 1, method: 'host.info', extra: true },
    { id: 1, method: 'host.info', params: { value: () => 1 } }, { id: 1, method: 'host.info', params: { when: new Date() } },
    { id: 1, method: 'host.info', params: { n: Infinity } }]) {
    assert.throws(() => parseRequest(bad), (error: { code: string }) => error.code === 'bridge-invalid', JSON.stringify(bad));
  }
  const polluted = JSON.parse('{"id":1,"method":"viewer.set","params":{"__proto__":{"polluted":true}}}');
  assert.throws(() => parseRequest(polluted), /reserved key/);
  assert.throws(() => parseRequest({ id: 1, method: 'x.y', params: { constructor: { prototype: { polluted: true } } } }), /reserved key/);
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
  let deep: Record<string, unknown> = {};
  const root = deep;
  for (let index = 0; index < bridgeLimits.depth + 2; index++) deep = (deep.next = {}) as Record<string, unknown>;
  assert.throws(() => parseRequest({ id: 1, method: 'x.y', params: root }), /nested too deeply/);
  assert.throws(() => parseRequest({ id: 1, method: 'x.y', params: { text: 'x'.repeat(bridgeLimits.json) } }), /256 KiB/);
  assert.throws(() => cleanValue(new ArrayBuffer(bridgeLimits.bytes + 1)), /too many bytes/);
  const clean = parseRequest({ id: 7, method: 'sources.add', params: { name: 'a.txt', bytes: new ArrayBuffer(4) } });
  assert.equal(Object.getPrototypeOf(clean.params), null);
  assert.ok(clean.params.bytes instanceof ArrayBuffer);
  // The client refuses the same keys in host results.
  assert.throws(() => cleanResult(JSON.parse('{"a":{"__proto__":{"polluted":true}}}')), /reserved key/);
  assert.deepEqual(cleanResult({ a: [1, { b: 'c' }] }), { a: [1, { b: 'c' }] });
  // A refused request that names its id is refused with that id, so the host can answer it (a page never waits forever).
  assert.throws(() => parseRequest({ id: 9, method: 'x.y', params: { title: undefined } }),
    (error: { code: string; id: number }) => error.code === 'bridge-invalid' && error.id === 9);
  // The client sends params as JSON would: undefined members are left out, undefined array items become null.
  assert.deepEqual(jsonParams({ a: undefined, b: [undefined, 1], c: { d: undefined, e: 'x' } }), { b: [null, 1], c: { e: 'x' } });
});

function connectPair(options: Parameters<typeof serveBridge>[1]) {
  const channel = new MessageChannel();
  const host = serveBridge(channel.port1 as unknown as MessagePort, options);
  const client = bridgeOverPort(channel.port2 as unknown as MessagePort);
  return { host, client, close: () => { client.close(); host.close(); } };
}

test('the bridge forwards runtime methods, keeps host-only and reserved methods, and reports permission refusals', async () => {
  const forwarded: [string, unknown][] = [];
  const { host, client, close } = connectPair({
    handlers: {
      'host.info': () => ({ bridge: bridgeVersion }),
      'secrets.request': () => ({ set: true }),
      'sources.add': (params: { bytes: ArrayBuffer }) => ({ size: params.bytes.byteLength }),
      'jobs.watch': (_params: unknown, context: { subscribe(key: string, stop: () => void): void }) => { context.subscribe('job:a', () => {}); return null; },
    },
    allowed: method => method !== 'secrets.request',
    forward: async (method, params) => {
      forwarded.push([method, params]);
      if (method === 'data.write') {
        throw Object.assign(new Error('forbidden'), { detail: { code: 'plugin-runtime-forbidden' } });
      }
      return { ok: true, echo: params };
    },
  });
  try {
    assert.deepEqual(await client.call('host.info'), { bridge: bridgeVersion });
    // Params with undefined members, as pages build them, arrive without those members (the builder's bi.start sends
    // title: undefined; before this, the host refused it without an id and the page waited forever).
    assert.deepEqual(await client.call('jobs.start', { worker: 'w', title: undefined }), { ok: true, echo: { worker: 'w' } });
    forwarded.length = 0;
    assert.deepEqual(await client.call('viewer.get', { key: 'scope' }), { ok: true, echo: { key: 'scope' } });
    assert.equal(Object.getPrototypeOf(forwarded[0][1]), Object.prototype, 'the runtime gets a plain JSON body');
    // The adapter's manifest check refuses: the page gets the server code to show its own text.
    await assert.rejects(client.call('data.write', { path: 'x', base64: '' }),
      (error: { code: string; detail: { code: string } }) => error.code === 'plugin-runtime-forbidden' && error.detail.code === 'plugin-runtime-forbidden');
    // Host methods outside this page grant, and runtime methods the frame may never reach, are refused by the host.
    await assert.rejects(client.call('secrets.request', { kind: 'git' }), (error: { code: string }) => error.code === 'bridge-forbidden');
    for (const method of ['bi.gitcredential', 'network.request', 'models.complete', 'reviews.propose', 'sources.read']) {
      await assert.rejects(client.call(method, {}), (error: { code: string }) => error.code === 'bridge-forbidden', method);
    }
    assert.ok(!forwarded.some(([method]) => method === 'bi.gitcredential'));
    // Bytes are transferred, not copied: the page's buffer is detached after the call.
    const bytes = new ArrayBuffer(16);
    assert.deepEqual(await client.call('sources.add', { name: 'a.txt', bytes }), { size: 16 });
    assert.equal(bytes.byteLength, 0);
    // Events reach the page.
    const seen = Promise.withResolvers<unknown>();
    client.on('job.update', seen.resolve);
    await client.call('jobs.watch', { id: 'a' });
    host.emit('job.update', { id: 'a', state: 'running' });
    assert.deepEqual(await seen.promise, { id: 'a', state: 'running' });
  } finally { close(); }
});

test('the host limits calls in flight and closes pending calls with bridge-closed', async () => {
  const release = Promise.withResolvers<void>();
  const { host, client } = connectPair({ handlers: { 'ui.wait': async () => { await release.promise; return 1; } }, forward: undefined });
  await assert.rejects(client.call('nothing.here'), (error: { code: string }) => error.code === 'bridge-unknown-method');
  const calls = Array.from({ length: bridgeLimits.inFlight }, () => client.call('ui.wait'));
  await assert.rejects(client.call('ui.wait'), (error: { code: string }) => error.code === 'bridge-busy');
  const closed = Promise.withResolvers<void>();
  client.on('oep.bridge.closed', () => closed.resolve());
  host.close();
  await closed.promise;
  await Promise.all(calls.map(call => assert.rejects(call, (error: { code: string }) => error.code === 'bridge-closed')));
  await assert.rejects(client.call('ui.wait'), (error: { code: string }) => error.code === 'bridge-closed');
  release.resolve();
  client.close();
});
