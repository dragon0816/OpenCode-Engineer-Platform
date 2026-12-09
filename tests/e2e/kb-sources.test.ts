import assert from 'node:assert/strict';
import { randomUUID, X509Certificate } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { until } from '../../scripts/phase0/probe-http.ts';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { GitRunner } from '../../apps/adapter/src/knowledge-git/git.ts';
import { ModelSeat } from '../../apps/adapter/src/opencode/model-seat.ts';
import { verifyPackage } from '../../apps/adapter/src/plugins/package.ts';
import { startKnowledgeRuntime } from '../../apps/launcher/src/knowledge.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { gitSnapshot } from '../fixtures/knowledge/git.ts';
import { hostedKnowledge, memoryCredentials } from '../fixtures/knowledge/openlab.ts';
import { attachmentImageServer } from '../fixtures/knowledge/attachment-images.ts';
import type { ImageTransport } from '../../apps/adapter/src/knowledge-attachments/images.ts';
import { AttachmentStore, attachmentStoreFile } from '../../apps/adapter/src/knowledge-attachments/store.ts';
import { operator } from '../fixtures/knowledge/kb-server.ts';
import { syntheticMarketplace } from '../fixtures/knowledge/marketplace.ts';
import { certificate } from '../../apps/kb-server/src/certificate.ts';
import { loadConfig } from '../../apps/kb-server/src/config.ts';
import { marketplaceMemberName } from '../../apps/kb-server/src/marketplace.ts';
import { chromium } from './chromium.ts';
import { selectLocale } from './gui-locales.ts';
import { dataDirectory } from './test-data.ts';
import { webAPI } from './web-api.ts';

const entry = '[data-plugin-page="oep.kb-sources.build"]';
const authorPicker = '#kb-build-source';
// The Knowledge-Base Application asks for the source type in the page's top row, not inside the 「來源」 fieldset.
const sourceKind = '#bi-builder-source-kind';
const vaultPrefix = 'kb-src-';
type Browser = Awaited<ReturnType<typeof chromium>>;

async function click(browser: Browser, selector: string) {
  const target = 'document.querySelector(' + JSON.stringify(selector) + ')';
  await browser.ready(`${target}?.checkVisibility() && !${target}.disabled`);
  await browser.evaluate(target + '.click()');
}

async function press(browser: Browser, selector: string, timeout?: number) {
  const target = 'document.querySelector(' + JSON.stringify(selector) + ')';
  await browser.ready(`${target}?.checkVisibility() && !${target}.disabled`, timeout);
  await browser.evaluate(target + '.focus()');
  await browser.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', text: '\r', windowsVirtualKeyCode: 13 });
  await browser.command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
}

function fill(browser: Browser, selector: string, value: string) {
  return browser.evaluate(`(() => {
    const field = document.querySelector(${JSON.stringify(selector)});
    field.value = ${JSON.stringify(value)};
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
}

// Lists what the person sees above a field inside a region: visible controls, headings and text that are rendered higher
// on screen, except those inside `allowed`. Used to check what is actually first on screen, not the DOM order.
function renderedAbove(region: string, target: string, allowed?: string) {
  return `(() => {
    const field = document.querySelector(${JSON.stringify(target)});
    const top = field.getBoundingClientRect().top;
    const allowed = ${JSON.stringify(allowed ?? null)};
    const above = [...document.querySelector(${JSON.stringify(region)}).querySelectorAll('input, select, textarea, button, summary, [role=tab], h2, h3, h4, p, dt')]
      .filter(item => {
        if (item.contains(field) || !item.checkVisibility() || allowed && item.closest(allowed)) return false;
        if (/^(?:p|dt|h[2-4])$/i.test(item.tagName) && !item.textContent.trim()) return false;
        const box = item.getBoundingClientRect();
        return box.width > 1 && box.height > 1 && box.bottom <= top;
      })
      .map(item => item.id || item.tagName.toLowerCase() + ':' + item.textContent.trim().slice(0, 40));
    return { focused: document.activeElement === field, inView: top >= 0 && field.getBoundingClientRect().bottom <= innerHeight, above };
  })()`;
}

async function launch(root: string, local: string, knowledgeSourceCredentials?: ReturnType<typeof memoryCredentials>,
  attachmentImages?: ImageTransport) {
  mkdirSync(root, { recursive: true });
  const profile = join(root, 'profile');
  const audit = join(root, 'audit');
  mkdirSync(profile);
  mkdirSync(audit);
  const alias = 'synthetic-kb-sources';
  const knowledge = await startKnowledgeRuntime(profile, audit, { url: 'http://example.invalid/v1', key: randomUUID(), alias,
    aliases: [alias], fetch: async () => { throw new Error('This fixture needs no network or model call'); } }, () => alias, new ModelSeat());
  const runtime = { root, version: '0.0.0-test', alias, aliases: [alias], builtInAliases: [alias], aliasHealth: () => [],
    redact: (value: string) => value, knowledge, endpoint: { request: async () => new Response(null, { status: 503 }) } } as unknown as Runtime;
  const app = await startAdapter(root, runtime, () => {}, false, undefined, undefined, undefined, undefined,
    async () => [local], { version: '1.0.50', knowledgeSourceCredentials, attachmentImages });
  return { app, knowledge, async close() { await app.close(); await knowledge.close(); } };
}

// The attached page renders in a sandboxed frame without scripts. Chromium runs it out of process, so the test reads it
// through its own frame target, in an isolated world that the page's policy does not affect.
async function attachedFrame(browser: Browser, contains: string) {
  // Out-of-process frames are reported as targets only while auto-attach is on.
  await browser.command('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
  const { targetInfos } = await browser.command<{ targetInfos: { targetId: string; type: string }[] }>('Target.getTargets');
  for (const { targetId } of targetInfos.filter(({ type }) => type === 'iframe')) {
    const { sessionId } = await browser.command<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true });
    const { executionContextId } = await browser.command<{ executionContextId: number }>('Page.createIsolatedWorld',
      { frameId: targetId, worldName: 'attachment-check' }, undefined, sessionId);
    const evaluate = async <T>(expression: string) => (await browser.command<{ result: { value: T } }>('Runtime.evaluate',
      { expression, contextId: executionContextId, returnByValue: true }, undefined, sessionId)).result.value;
    if (await evaluate<boolean>(contains)) return { evaluate, detach: () => browser.command('Target.detachFromTarget', { sessionId }) };
    await browser.command('Target.detachFromTarget', { sessionId });
  }
}

/**
 * Clicks an in-page link of an attached page with real mouse events and returns where the frame scrolled. Activation is
 * the browser's own link behavior; the page has no scripts.
 */
async function followAnchor(browser: Browser, frameSelector: string, link: string, target: string) {
  const frame = await until(async () => attachedFrame(browser, `Boolean(document.querySelector(${JSON.stringify(link)}))`), 15_000)
    .catch(error => { throw new Error('Attached frame with ' + link, { cause: error }); });
  // Math.abs avoids -0, which the debugger reports without a plain value.
  const position = () => frame.evaluate<number>(`Math.abs(Math.round(document.getElementById(${JSON.stringify(target)}).getBoundingClientRect().top))`);
  try {
    await browser.evaluate(`document.querySelector(${JSON.stringify(frameSelector)}).scrollIntoView({ block: 'start' })`);
    const before = await position();
    let after: number | undefined;
    // What the last click hit, for a readable failure.
    let lastClick = '';
    // Out-of-process frames can hit-test a click against a stale scroll position right after scrolling; such a click
    // lands on text, not the link, so it is measured again and repeated.
    for (let attempt = 0; attempt < 3 && after === undefined; attempt++) {
      const box = await frame.evaluate<{ x: number; y: number }>(`(() => {
        const link = document.querySelector(${JSON.stringify(link)});
        // Centre the link in this frame, clear of the app's sticky bars. Scroll only the frame: scrollIntoView would also
        // move the page around it. Aim at the first line box, since a wrapped link's overall box can centre on plain text.
        scrollTo(0, link.getClientRects()[0].top + scrollY - innerHeight / 2);
        const { left, top, width, height } = link.getClientRects()[0];
        return { x: left + width / 2, y: top + height / 2 };
      })()`);
      const outer = await browser.evaluate<{ x: number; y: number }>(`(() => {
        const frame = document.querySelector(${JSON.stringify(frameSelector)});
        const { left, top } = frame.getBoundingClientRect();
        return { x: left + frame.clientLeft, y: top + frame.clientTop };
      })()`);
      await delay(300);
      lastClick = JSON.stringify({ box, outer, inner: await frame.evaluate<string>(`document.elementFromPoint(${box.x}, ${box.y})?.outerHTML.slice(0, 120)`), page: await browser.evaluate<string>(`document.elementFromPoint(${outer.x + box.x}, ${outer.y + box.y})?.outerHTML.slice(0, 60)`) });
      for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
        await browser.command('Input.dispatchMouseEvent', { type, x: outer.x + box.x, y: outer.y + box.y, button: 'left', clickCount: 1 });
      }
      after = await until(async () => {
        const top = await position();
        // An object, so a top of 0 still counts as reached.
        return top <= 2 ? { top } : undefined;
      }, 3_000).then(({ top }) => top, () => undefined);
    }
    if (after === undefined) {
      throw new Error('Anchor ' + target + ' at ' + await frame.evaluate<string>(
        `JSON.stringify([document.getElementById(${JSON.stringify(target)}).getBoundingClientRect().top, scrollY, location.href])`) + ' ' + lastClick);
    }
    return { before, after, href: await frame.evaluate<string>('location.href') };
  } finally { await frame.detach(); }
}

async function uploadFile(browser: Browser, selector: string, file: string) {
  const { root } = await browser.command<{ root: { nodeId: number } }>('DOM.getDocument', { depth: 0 });
  const { nodeId } = await browser.command<{ nodeId: number }>('DOM.querySelector', { nodeId: root.nodeId, selector });
  await browser.command('DOM.setFileInputFiles', { nodeId, files: [file] });
}

// The top row's three controls as the person sees them: label text and on-screen position, in DOM order.
async function topChoices(browser: Browser) {
  return browser.evaluate<{ label: string; select: string; left: number; top: number; width: number }[]>(`[...document.querySelector('#bi-builder-top-choices')
    .querySelectorAll(':scope > label')].map(label => {
      const box = label.getBoundingClientRect();
      return { label: label.querySelector('span').innerText.trim(), select: label.querySelector('select').id, left: box.left, top: box.top, width: box.width };
    })`);
}

async function openKnowledge(browser: Browser) {
  await browser.ready('/^(?:已連線|Connected)$/.test(document.querySelector("#connection")?.textContent.trim())', 30_000);
  if (await browser.evaluate('document.querySelector("#session-sidebar").hidden && !document.querySelector("#open-capabilities")?.checkVisibility()')) {
    await click(browser, '#toggle-sidebar');
  }
  await click(browser, '#open-capabilities');
  await click(browser, '#capability-knowledge');
}

test('Chromium isolates both builders, cancels a Git clone and explicitly re-imports provenance', { timeout: 360_000 }, async context => {
  const root = dataDirectory();
  const local = join(root, 'folder');
  const remote = join(root, 'remote.git');
  mkdirSync(local);
  const git = new GitRunner(join(root, 'git'));
  await git.run(['init', '--bare', '--quiet', '--template=', '--initial-branch=main', remote]);
  const writer = await launch(join(root, 'writer'), local);
  context.after(() => writer.close());
  const api = await webAPI(writer.app.pairURL());
  const file = resolve(process.env.OEP_KB_SOURCES_TEST_PACKAGE ?? 'dist/plugins/Knowledge-Base.oepapp');
  async function install(path: string, id: string) {
    const bytes = readFileSync(path);
    const inspected = await api.bytes('/api/plugins/preview', id + '.oepplugin', Uint8Array.from(bytes));
    assert.equal(inspected.status, 200, await inspected.clone().text());
    const { token } = await inspected.json();
    const installed = await api.post('/api/plugins/install', { token, consent: true });
    assert.equal(installed.status, 200, await installed.clone().text());
    const route = '/api/plugins/' + id;
    const page = await api.get(`${route}/pages/${id}.build/${verifyPackage(bytes).digest}`);
    assert.equal(page.status, 200, await page.clone().text());
    const grant = (await page.json()).token;
    return (method: string, params = {}) => api.post(route + '/runtime', { method, params }, undefined, { 'x-oep-plugin': grant });
  }
  const multi = await install(file, 'oep.kb-sources');
  const legacy = await install(resolve('dist/plugins/BI-Knowledge.oepapp'), 'oep.bi-knowledge');
  assert.equal((await multi('bi.importdraft', { folder: local, allowModel: false })).status, 403);

  const browser = await chromium(join(root, 'chromium'));
  context.after(() => browser.close());
  await browser.command('Page.navigate', { url: writer.app.pairURL() });
  await openKnowledge(browser);
  await click(browser, '#knowledge-tab-build');
  await click(browser, entry);
  await browser.command('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
  await browser.ready(`document.querySelector('${authorPicker}')?.checkVisibility()`);
  assert.match(await browser.evaluate<string>(`document.querySelector('${authorPicker}').innerText`), /知識庫來源/);
  assert.equal(await browser.evaluate(`document.querySelector('${authorPicker}').scrollWidth <= document.querySelector('${authorPicker}').clientWidth + 1`), true);
  // The page starts with one row of 知識庫來源類型, 知識庫 and 知識庫領域, in that order, above the view tabs. On a narrow
  // screen the three stack, each below the previous one, and nothing is rendered above the first.
  await browser.ready(`document.querySelector('${sourceKind}')?.checkVisibility()`);
  const narrow = await topChoices(browser);
  assert.deepEqual(narrow.map(({ label, select }) => [label, select]),
    [['知識庫來源類型', 'bi-builder-source-kind'], ['知識庫', 'bi-builder-schema'], ['知識庫領域', 'bi-builder-domain-scope']]);
  assert.ok(narrow[0].top < narrow[1].top && narrow[1].top < narrow[2].top, JSON.stringify(narrow));
  assert.ok(narrow[2].top < await browser.evaluate<number>('document.querySelector("#bi-builder-view-build").getBoundingClientRect().top'));
  assert.deepEqual((await browser.evaluate<{ above: string[] }>(renderedAbove('#bi-builder-form', sourceKind))).above, []);
  // The 「來源」 fieldset has no type select of its own any more: its fields follow the top-row type.
  assert.equal(await browser.evaluate(`document.querySelectorAll('${authorPicker} [name=kind]').length`), 0);
  assert.doesNotMatch(await browser.evaluate<string>(`document.querySelector('${authorPicker}').innerText`), /來源類型/);
  // Pressing 「來源」 collapses the other bars and puts the source block right under the top rows: the source type is
  // focused and on screen with nothing above it. No domain action, view, stage or progress control and no heading.
  await press(browser, '#bi-builder-step-sources');
  await browser.ready(`document.activeElement === document.querySelector('${sourceKind}')`);
  assert.deepEqual(await browser.evaluate(renderedAbove('#bi-builder-form', sourceKind)),
    { focused: true, inView: true, above: [] });
  assert.equal(await browser.evaluate('document.querySelector("#bi-builder-step-sources").getAttribute("aria-expanded")'), 'true');
  assert.deepEqual(await browser.evaluate(`['.bi-choice-row', '.bi-domain-row', '.bi-view-tabs', '.bi-build-bar', '.bi-progress']
    .map(row => document.querySelector('#bi-builder-form ' + row).checkVisibility())`), [true, false, false, false, false]);
  // The name and every other field follow the source type and adapt to it.
  assert.equal(await browser.evaluate(`Boolean(document.querySelector('${sourceKind}')
    .compareDocumentPosition(document.querySelector('#bi-builder-title')) & Node.DOCUMENT_POSITION_FOLLOWING)`), true);
  // 「返回建置步驟」 brings the bars back; pressing 「來源」 again returns to the source-first view.
  await press(browser, '#bi-builder-sources-done');
  await browser.ready('document.querySelector("#bi-builder-form .bi-build-bar").checkVisibility()');
  assert.equal(await browser.evaluate('document.querySelector("#bi-builder-sources-panel").checkVisibility()'), false);
  assert.equal(await browser.evaluate(`document.querySelector('${sourceKind}').checkVisibility()`), true);
  await press(browser, '#bi-builder-step-sources');
  await browser.ready(`document.activeElement === document.querySelector('${sourceKind}')`);
  assert.deepEqual(await browser.evaluate(renderedAbove('#bi-builder-form', sourceKind)),
    { focused: true, inView: true, above: [] });
  await fill(browser, sourceKind, 'service');
  await browser.ready('document.querySelector("#bi-builder-create-workspace").disabled');
  // Only the server address is asked for: the person signs in with the Marketplace account, with no token or code field.
  assert.deepEqual(await browser.evaluate(`['[name=service-url]', '[name=path]'].map(field =>
    document.querySelector('${authorPicker} ' + field).checkVisibility()).concat(document.querySelector('#bi-builder-title').checkVisibility())`),
  [true, false, false]);
  assert.equal(await browser.evaluate(`document.querySelectorAll('${authorPicker} [name=service-code], ${authorPicker} [name=service-token]').length +
    [...document.querySelectorAll('${authorPicker} input[type=password]')].filter(field => field.checkVisibility()).length`), 0);
  await fill(browser, sourceKind, 'local');
  await browser.ready('document.querySelector("#bi-builder-title")?.checkVisibility()');
  await press(browser, authorPicker + ' button:first-child');
  await fill(browser, '#bi-builder-title', 'Synthetic local knowledge');
  await press(browser, '#bi-builder-create-workspace');
  await browser.ready('document.querySelector("#kb-source-author")?.checkVisibility()');
  assert.equal(await browser.evaluate('document.querySelector("#kb-source-git").checkVisibility()'), false);

  await selectLocale(browser, 'en');
  await browser.command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  assert.match(await browser.evaluate<string>(`document.querySelector('${authorPicker}').innerText`), /Knowledge source/);
  // On a desktop-width screen the three controls sit side by side, in the same order, left to right.
  const wide = await topChoices(browser);
  assert.deepEqual(wide.map(({ label }) => label), ['Knowledge source type', 'Knowledge base', 'Knowledge-base domain']);
  assert.ok(wide.every(({ top }) => Math.abs(top - wide[0].top) < 2), JSON.stringify(wide));
  assert.ok(wide[0].left + wide[0].width <= wide[1].left && wide[1].left + wide[1].width <= wide[2].left, JSON.stringify(wide));
  await fill(browser, sourceKind, 'git');
  const connected = Promise.withResolvers<void>();
  const disconnected = Promise.withResolvers<void>();
  const remoteWaiting = createServer(socket => {
    socket.resume();
    connected.resolve();
    socket.on('error', () => {});
    socket.once('close', () => disconnected.resolve());
    context.after(() => { socket.destroy(); });
  });
  await new Promise<void>(resolve => remoteWaiting.listen(0, '127.0.0.1', resolve));
  context.after(() => { remoteWaiting.close(); });
  const remoteURL = `https://127.0.0.1:${(remoteWaiting.address() as AddressInfo).port}/synthetic.git`;
  await fill(browser, authorPicker + ' [name=mode]', 'clone');
  // Cloning takes the repository's name, so the name field is hidden and not submitted.
  await browser.ready('!document.querySelector("#bi-builder-title").checkVisibility()');
  await fill(browser, authorPicker + ' [name=remote]', remoteURL);
  await press(browser, '#bi-builder-create-workspace');
  await connected.promise;
  await click(browser, '#kb-build-stop');
  await browser.ready('document.querySelector("#bi-builder-source-status")?.textContent === "Git operation cancelled."');
  await disconnected.promise;
  await fill(browser, authorPicker + ' [name=mode]', 'init');
  await fill(browser, authorPicker + ' [name=remote]', remote);
  await fill(browser, '#bi-builder-title', 'Synthetic Git knowledge');
  await press(browser, '#bi-builder-create-workspace');
  await browser.ready('document.querySelector("#kb-source-git")?.checkVisibility()');
  const bindingFolder = join(root, 'writer', 'plugin-data', 'oep.kb-sources', 'sources');
  const bindings = readdirSync(bindingFolder).filter(name => name.startsWith(vaultPrefix)).map(name =>
    JSON.parse(readFileSync(join(bindingFolder, name), 'utf8')) as { vault: string; kind: string; kbId: string });
  const gitBinding = bindings.find(({ kind }) => kind === 'git')!;
  assert.equal(bindings.length, 2);
  assert.notEqual(bindings[0].kbId, bindings[1].kbId);

  const reviewed = gitSnapshot('synthetic-reviewed-1', '2026-11-22T10:00:00.000Z');
  reviewed.vault.id = gitBinding.vault;
  writer.knowledge.reviewStore.import(reviewed, Buffer.from('synthetic reviewed edition'));
  const legacyReviewed = gitSnapshot('legacy-reviewed-1', '2026-11-22T10:00:00.000Z');
  legacyReviewed.vault.id = 'bi-build-' + '1'.repeat(64);
  writer.knowledge.reviewStore.import(legacyReviewed, Buffer.from('synthetic legacy edition'));
  const multiCatalog = await (await multi('bi.catalog')).json();
  const builtin = multiCatalog.choices.find(({ builtin }: { builtin: boolean }) => builtin);
  const standalone = await multi('bi.start', { schema: builtin.id, mode: 'step', allowModel: false,
    title: 'Synthetic standalone knowledge', url: 'https://example.invalid/fixture.md' });
  assert.equal(standalone.status, 200, await standalone.clone().text());
  const run = await standalone.json();
  assert.match(run.vault, /^kb-src-[a-f0-9]{64}$/);
  const previous = gitSnapshot('previous-source-review', '2026-11-22T10:00:00.000Z');
  previous.vault.id = 'bi-build-' + '2'.repeat(64);
  writer.knowledge.reviewStore.import(previous, Buffer.from('synthetic previous source edition'));
  const db = new DatabaseSync(join(root, 'writer', 'kb-sources-documents.sqlite'));
  try {
    const stored = db.prepare('SELECT status FROM runs WHERE id=?').get(run.id);
    const old = { ...JSON.parse(String(stored?.status)), id: randomUUID(), vault: previous.vault.id, state: 'failed' };
    db.prepare('INSERT INTO runs(id,status,state) VALUES (?,?,?)').run(old.id, JSON.stringify(old), old.state);
  } finally { db.close(); }
  const legacyCatalog = await (await legacy('bi.catalog')).json();
  const vaults = (catalog: { choices: { vault: string }[] }) => catalog.choices.map(choice => choice.vault);
  assert.ok(vaults(legacyCatalog).includes(legacyReviewed.vault.id));
  assert.ok(!vaults(legacyCatalog).includes(previous.vault.id));
  assert.ok(!vaults(legacyCatalog).includes(gitBinding.vault));
  assert.ok(vaults(multiCatalog).includes(gitBinding.vault));
  assert.ok(!vaults(multiCatalog).includes(legacyReviewed.vault.id));
  // Each bound knowledge base reports its source type, and the top-row type filters the 知識庫 list by it. Templates
  // stay listed for every type, so a new knowledge base can still start from one.
  type Choice = { id: string; vault: string; title: string; sourceKind?: string; working: boolean };
  const byVault = new Map((multiCatalog.choices as Choice[]).map(choice => [choice.vault, choice]));
  const localBinding = bindings.find(({ kind }) => kind === 'local')!;
  assert.equal(byVault.get(gitBinding.vault)?.sourceKind, 'git');
  assert.equal(byVault.get(localBinding.vault)?.sourceKind, 'local');
  const listed = () => browser.evaluate<string[]>('[...document.querySelector("#bi-builder-schema").options].map(option => option.textContent)');
  await browser.ready(`document.querySelector('#bi-builder-schema').value === ${JSON.stringify(byVault.get(gitBinding.vault)!.id)}`);
  assert.ok((await listed()).includes('Synthetic Git knowledge'));
  assert.ok(!(await listed()).includes('Synthetic local knowledge'));
  await fill(browser, sourceKind, 'local');
  await browser.ready(`!document.querySelector('#bi-builder-schema').disabled && document.querySelector('#bi-builder-schema').value !== ${JSON.stringify(byVault.get(gitBinding.vault)!.id)}`);
  assert.ok((await listed()).includes('Synthetic local knowledge'));
  assert.ok(!(await listed()).includes('Synthetic Git knowledge'));
  assert.ok((await listed()).includes('Document note'), JSON.stringify(await listed()));
  await fill(browser, sourceKind, 'git');
  await browser.ready('!document.querySelector("#bi-builder-schema").disabled');
  await fill(browser, '#bi-builder-schema', byVault.get(gitBinding.vault)!.id);
  await press(browser, '#kb-git-refresh');
  await press(browser, '#kb-source-save');
  await fill(browser, '#kb-source-git [name=commit-message]', 'Publish reviewed synthetic knowledge');
  await press(browser, '#kb-git-commit');
  const pushStatus = 'document.querySelector("#kb-source-author [role=status]")?.textContent';
  await browser.ready('document.querySelector("#kb-git-push:enabled")?.checkVisibility()', 120_000).catch(async error => {
    throw new Error('Git commit status was ' + await browser.evaluate<string>(pushStatus), { cause: error });
  });
  await press(browser, '#kb-git-push');
  await browser.ready(`${pushStatus} === "Git operation complete."`, 90_000).catch(async error => {
    throw new Error('Git push status was ' + await browser.evaluate<string>(pushStatus), { cause: error });
  });
  const oid = await git.text(['rev-parse', 'refs/heads/main'], { gitDir: remote });

  const reader = await launch(join(root, 'reader'), local);
  context.after(() => reader.close());
  await browser.command('Page.navigate', { url: reader.app.pairURL() });
  await openKnowledge(browser);
  await selectLocale(browser, 'en');
  await click(browser, '#knowledge-tab-overview');
  await click(browser, '#knowledge-source-import summary');
  // 「匯入快照或訂閱」 is the first thing in Overview, and opening it focuses the source type.
  await browser.ready('document.activeElement === document.querySelector("#kb-import-source [name=kind]")');
  assert.deepEqual(await browser.evaluate(renderedAbove('#knowledge-overview', '#kb-import-source [name=kind]', '#knowledge-source-import summary')),
    { focused: true, inView: true, above: [] });
  await fill(browser, '#kb-import-source [name=kind]', 'git');
  await fill(browser, '#kb-import-source [name=remote]', remote);
  assert.deepEqual(reader.knowledge.reviewStore.sourceImports(), []);
  await press(browser, '#kb-source-import button[type=submit]');
  await browser.ready('document.querySelector("#kb-source-provenance")?.checkVisibility()');
  const english = await browser.evaluate<string>('document.querySelector("#kb-source-provenance").innerText');
  assert.match(english, /Imported from[\s\S]*Imported at/);
  assert.ok(english.includes(oid.slice(0, 12)));
  const before = reader.knowledge.reviewStore.sourceImports();
  await selectLocale(browser, 'zh-TW');
  await browser.command('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
  await press(browser, '#kb-source-provenance button');
  await browser.ready('document.querySelector("#kb-source-provenance [role=status]")?.textContent === "已匯入知識庫快照。"');
  assert.match(await browser.evaluate<string>('document.querySelector("#kb-source-provenance").innerText'), /匯入來源[\s\S]*匯入時間/);
  assert.deepEqual(reader.knowledge.reviewStore.sourceImports(), before);
});

test('Chromium signs in with the Marketplace account, pushes a managed KB, then searches the live edition in both locales', { timeout: 600_000 }, async t => {
  const root = dataDirectory();
  // A synthetic Marketplace with a self-signed certificate that the KB server and OEP both pin.
  const marketTls = await certificate(loadConfig({ OEP_KB_ROOT: join(root, 'marketplace-tls'),
    OEP_KB_GITEA: resolve(process.env.OEP_KB_TEST_GITEA ?? '.phase0/kb-assets/gitea.exe') }));
  const market = await syntheticMarketplace(marketTls);
  t.after(() => market.close());
  const marketPrint = new X509Certificate(marketTls.cert).fingerprint256;
  const host = await hostedKnowledge(root, { OEP_KB_MARKETPLACE_ORIGIN: market.origin, OEP_KB_MARKETPLACE_FINGERPRINT: marketPrint });
  t.after(() => host.close());
  const accounts = { writer: 'Synthetic_Writer', reader: 'Synthetic.Reader' };
  const password = 'synthetic-' + randomUUID();
  for (const name of Object.values(accounts)) market.account(name, password);
  const readerMember = marketplaceMemberName(accounts.reader);
  const file = resolve(process.env.OEP_KB_SOURCES_TEST_PACKAGE ?? 'dist/plugins/Knowledge-Base.oepapp');
  const artifact = Uint8Array.from(readFileSync(file));
  const share = '/api/capabilities/share';
  // Synthetic attachment pages: one localizable image on a local HTTPS server, one private-address image, many in-page links.
  const imageServer = attachmentImageServer(root);
  await imageServer.ready;
  t.after(() => imageServer.close());
  const fixturePage = resolve('tests/fixtures/knowledge/attachment-anchors.html');
  const cardPage = join(root, 'card-page.html');
  writeFileSync(cardPage, '<!doctype html><title>Synthetic card page</title><h1 id="top">Synthetic card page</h1><p>Synthetic text.</p><a href="#top">Top</a>');

  async function useMarketplace(api: Awaited<ReturnType<typeof webAPI>>, account?: string) {
    assert.equal((await api.post(share + '/configure', { portal: market.origin, bridge: '' })).status, 200);
    const trusted = await api.post(share + '/trust', { endpoint: 'portal', origin: market.origin, fingerprint: marketPrint });
    assert.equal(trusted.status, 200, await trusted.clone().text());
    if (account) await signInMarketplace(api, account);
  }
  async function signInMarketplace(api: Awaited<ReturnType<typeof webAPI>>, account: string) {
    const signedIn = await api.post(share + '/sign-in', { mode: 'password', account, password });
    assert.equal(signedIn.status, 200, await signedIn.clone().text());
  }

  async function chooseService(browser: Browser, picker: string) {
    // The builder's type is the top-row control; the Knowledge page's import form keeps its own type select.
    const selector = picker === authorPicker ? sourceKind : picker + ' [name=kind]';
    const kind = JSON.stringify(selector);
    await browser.ready(`document.querySelector(${kind})?.checkVisibility() && !document.querySelector(${kind}).disabled`);
    await fill(browser, selector, 'service');
    await browser.ready(`document.querySelector('${picker} [name=service-url]')?.checkVisibility() && !document.querySelector('${picker} [name=service-url]').disabled`);
  }
  const text = (picker: string) => `document.querySelector('${picker}').innerText`;
  const visible = (picker: string, action: string) => `document.querySelector('${picker} [data-service-action=${action}]').checkVisibility()`;
  const idle = (picker: string) => `!document.querySelector('${picker} [data-service-action=connect]').disabled`;

  // The writer is not signed in to the Marketplace yet: OEP shows that sign-in step and then continues by itself.
  async function connectWriter(browser: Browser, picker: string, locale: 'zh-TW' | 'en') {
    await chooseService(browser, picker);
    await fill(browser, `${picker} [name=service-url]`, new URL(host.config.lanOrigin).host);
    await press(browser, `${picker} [data-service-action=connect]`);
    const signInFirst = locale === 'en' ? 'Sign in to the Marketplace first.' : '請先登入市集。';
    await browser.ready(`${idle(picker)} && ${visible(picker, 'marketplace-sign-in')} && ${text(picker)}.includes(${JSON.stringify(signInFirst)})`);
    await press(browser, `${picker} [data-service-action=marketplace-sign-in]`);
    const pane = '#share-connection-pane';
    await browser.ready(`document.querySelector('#share-password')?.checkVisibility() && !document.querySelector('#share-password button[type=submit]').disabled`);
    await fill(browser, `${pane} input[name=account]`, accounts.writer);
    await fill(browser, `${pane} input[name=password]`, password);
    await press(browser, '#share-password button[type=submit]');
    // Back in the builder, the connection finishes and shows the certificate it now trusts.
    const trustedNow = locale === 'en' ? 'OEP now trusts this server' : 'OEP 已信任這台伺服器的憑證';
    await browser.ready(`document.querySelector('${picker}')?.checkVisibility() && ${idle(picker)} && ` +
      `${JSON.stringify([host.fingerprint, trustedNow, accounts.writer])}.every(value => ${text(picker)}.includes(value))`, 60_000)
      .catch(async error => { throw new Error('Writer connection: ' + await browser.evaluate(text(picker)), { cause: error }); });
    assert.equal(await browser.evaluate(visible(picker, 'marketplace-sign-in')), false);
    await browser.ready('document.querySelector("#bi-builder-title")?.checkVisibility()');
  }

  // The reader is already signed in: one click connects, and a changed certificate needs the person's explicit trust.
  async function connectReader(browser: Browser, picker: string, locale: 'zh-TW' | 'en') {
    await chooseService(browser, picker);
    // A bare host:port gets https:// added.
    await fill(browser, `${picker} [name=service-url]`, new URL(host.proxyOrigin).host);
    await press(browser, `${picker} [data-service-action=connect]`);
    const trustedNow = locale === 'en' ? 'OEP now trusts this server' : 'OEP 已信任這台伺服器的憑證';
    await browser.ready(`${idle(picker)} && ${JSON.stringify([host.fingerprint, trustedNow])}.every(value => ${text(picker)}.includes(value))`, 60_000)
      .catch(async error => { throw new Error('Reader connection: ' + await browser.evaluate(text(picker)), { cause: error }); });
    const changed = locale === 'en' ? 'The server certificate has changed' : '伺服器憑證已更換';
    const rotated = new X509Certificate(await host.rotateProxyCertificate()).fingerprint256;
    for (const expected of [rotated, host.fingerprint]) {
      await press(browser, `${picker} [data-service-action=connect]`);
      await browser.ready(`${idle(picker)} && ${visible(picker, 'trust')} && ` +
        `${JSON.stringify([changed, expected])}.every(value => ${text(picker)}.includes(value))`);
      await press(browser, `${picker} [data-service-action=trust]`);
      await browser.ready(`${idle(picker)} && !${visible(picker, 'trust')} && ${text(picker)}.includes(${JSON.stringify(expected)})`);
      // The original certificate answers again, and is now a change too.
      if (expected === rotated) host.restoreProxyCertificate();
    }
  }

  for (const [caseIndex, locale] of (['zh-TW', 'en'] as const).entries()) {
    await t.test(locale, async subtest => {
      const writerRoot = join(root, 'a' + caseIndex);
      const writer = await launch(writerRoot, root, memoryCredentials(), imageServer.transport);
      const reader = await launch(join(root, 'b' + caseIndex), root, memoryCredentials());
      subtest.after(async () => { await writer.close(); await reader.close(); });
      const readerAPI = await webAPI(reader.app.pairURL());
      async function enableSources(api: Awaited<ReturnType<typeof webAPI>>) {
        const preview = await api.bytes('/api/plugins/preview', 'Knowledge-Base.oepplugin', artifact);
        assert.equal(preview.status, 200);
        const install = await api.post('/api/plugins/install', { token: (await preview.json()).token, consent: true });
        assert.equal(install.status, 200, await install.clone().text());
      }
      const writerAPI = await webAPI(writer.app.pairURL());
      await enableSources(writerAPI);
      await useMarketplace(writerAPI);
      await useMarketplace(readerAPI, accounts.reader);
      const browser = await chromium(join(root, 'c' + caseIndex));
      subtest.after(() => browser.close());
      const readerBrowser = await chromium(join(root, 'r' + caseIndex));
      subtest.after(() => readerBrowser.close());
      const width = locale === 'zh-TW' ? 390 : 1440;
      await browser.command('Page.navigate', { url: writer.app.pairURL() });
      await openKnowledge(browser);
      await selectLocale(browser, locale);
      await click(browser, '#knowledge-tab-build');
      await click(browser, entry);
      await browser.command('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
      await connectWriter(browser, authorPicker, locale);
      const title = 'Synthetic managed knowledge ' + caseIndex;
      await fill(browser, '#bi-builder-title', title);
      await press(browser, '#bi-builder-create-workspace');
      await browser.ready('document.querySelector("#kb-source-author")?.checkVisibility()', 60_000).catch(async error => {
        throw new Error('Managed workspace status: ' + await browser.evaluate('document.querySelector("#bi-builder-source-status")?.textContent'), { cause: error });
      });
      assert.equal(await browser.evaluate(`document.querySelector('${authorPicker}').scrollWidth <= document.querySelector('${authorPicker}').clientWidth + 1`), true);
      const sources = join(writerRoot, 'plugin-data', 'oep.kb-sources', 'sources');
      const binding = JSON.parse(readFileSync(join(sources, readdirSync(sources).find(name => name.startsWith(vaultPrefix))!), 'utf8'));
      await readerBrowser.command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
      await readerBrowser.command('Page.navigate', { url: reader.app.pairURL() });
      await openKnowledge(readerBrowser);
      await selectLocale(readerBrowser, locale);
      await click(readerBrowser, '#knowledge-tab-overview');
      await readerBrowser.command('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
      await press(readerBrowser, '#knowledge-source-import summary');
      await connectReader(readerBrowser, '#kb-import-source', locale);
      const roots = getCACertificates('default');
      const replacement = await host.rotateProxyCertificate();
      try {
        setDefaultCACertificates([...roots, replacement]);
        const { issuer, fingerprint256 } = new X509Certificate(replacement);
        await press(readerBrowser, '#kb-import-source [data-service-action=connect]');
        const confirmation = locale === 'en' ? 'Confirm this issuer and fingerprint with your administrator' : '請先向系統管理員確認簽發者與指紋';
        await readerBrowser.ready(`${JSON.stringify([issuer, fingerprint256, confirmation])}.every(text =>
          document.querySelector('#kb-import-source').textContent.includes(text)) &&
          document.querySelector('#kb-import-source [data-service-action=unpin]').checkVisibility()`);
      } finally {
        host.restoreProxyCertificate();
        setDefaultCACertificates(roots);
      }
      await press(readerBrowser, '#kb-import-source [data-service-action=connect]');
      await readerBrowser.ready(`!document.querySelector('#kb-import-source [data-service-action=unpin]').checkVisibility() &&
        !document.querySelector('#kb-import-source [data-service-action=connect]').disabled`);
      await readerBrowser.ready(`Array.from(document.querySelectorAll('#kb-import-source [name=repository] option')).some(option => option.value === ${JSON.stringify(binding.repositoryId)})`);
      await fill(readerBrowser, '#kb-import-source [name=repository]', binding.repositoryId);
      await press(readerBrowser, '#kb-source-import button[type=submit]');
      await readerBrowser.ready('document.querySelector("#kb-live-sources li")?.checkVisibility()');
      // The subscription is durable without the plugin, and starts on install.
      await delay(500);
      assert.equal(host.activeStreams, 0);
      await enableSources(readerAPI);
      await until(async () => host.activeStreams === 1 || undefined, 15_000).catch(error => { throw new Error('Live stream after install', { cause: error }); });

      const edition = gitSnapshot('synthetic-browser-live-1', '2026-11-26T10:00:00Z', ' Synthetic browserbeacon.');
      edition.vault.id = binding.vault;
      edition.vault.title = title;
      writer.knowledge.reviewStore.import(edition, Buffer.from('synthetic live browser edition'));

      // HTML attachments (DECISIONS 2026-12-08, Q7–Q10): attach on the draft, check the stored page, publish through review.
      imageServer.requests.length = 0;
      const dashboardSection = '.knowledge-attachment[data-attachment-target="dashboard:"]';
      const loaded = (section: string) => `document.querySelector('${section} .knowledge-attachment-view iframe')?.dataset.loaded === 'true'`;
      await click(browser, '#bi-builder-view-dashboard');
      // Attachments are edited on the working draft; the published edition only shows them.
      await browser.ready(`[...document.querySelectorAll('#bi-builder-edition option')].some(option => option.value === 'working')`, 30_000);
      await fill(browser, '#bi-builder-edition', 'working');
      await browser.ready(`document.querySelector('${dashboardSection} [data-attachment-action=upload]')?.checkVisibility()`, 30_000).catch(async error => {
        throw new Error('Dashboard view: ' + await browser.evaluate(`document.querySelector('#bi-builder-dashboard-summary')?.parentElement?.innerText`), { cause: error });
      });
      const editorPage = await browser.evaluate<string>('location.href');
      await uploadFile(browser, `${dashboardSection} input[type=file]`, fixturePage);
      await browser.ready(loaded(dashboardSection), 60_000).catch(async error => {
        throw new Error('Dashboard attachment: ' + await browser.evaluate(`document.querySelector('${dashboardSection}')?.innerText`), { cause: error });
      });
      const failedImages = locale === 'en' ? 'Images that could not be saved: 2.' : '無法儲存的圖片：2 張';
      assert.ok((await browser.evaluate<string>(`document.querySelector('${dashboardSection}').innerText`)).includes(failedImages));
      const pictures = await until(async () => attachedFrame(browser, 'Boolean(document.getElementById("topic-119"))'), 15_000).catch(error => { throw new Error('Attached frame in the builder', { cause: error }); });
      // The <picture> chooses its source when the image loads; wait for that before reading which one it used.
      await until(async () => await pictures.evaluate<boolean>(`document.querySelector('img[alt="Wide chart"]')?.currentSrc !== ''`) || undefined, 10_000);
      const stored = await pictures.evaluate<Record<string, unknown>>(`({
        chart: document.querySelector('img[alt="Synthetic chart"]')?.getAttribute('src')?.slice(0, 22) ?? null,
        placeholder: document.querySelector('img[alt="[secret.png]"]')?.hasAttribute('src') ?? null,
        picture: document.querySelector('img[alt="Wide chart"]')?.currentSrc.slice(0, 22) ?? null,
        banner: getComputedStyle(document.getElementById('banner')).backgroundImage.slice(0, 27),
        links: document.querySelectorAll('a[href^="about:srcdoc#"]').length,
        remote: [...document.querySelectorAll('[src], [href]')].filter(node => !/^(?:data:|about:srcdoc#)/.test(node.getAttribute('src') ?? node.getAttribute('href'))).length,
      })`);
      await pictures.detach();
      assert.deepEqual(stored, { chart: 'data:image/png;base64,', placeholder: false, picture: 'data:image/png;base64,', banner: 'url("data:image/png;base64,', links: 240, remote: 0 });
      // The public images were downloaded once while attaching; the private-address images were never requested.
      assert.deepEqual(imageServer.requests.sort(), ['images.example.test/banner.png', 'images.example.test/chart.png', 'images.example.test/wide.png']);
      const jump = await followAnchor(browser, `${dashboardSection} iframe`, 'a[href="about:srcdoc#topic-100"]', 'topic-100');
      assert.ok(jump.before > 100, 'the target section starts out of view');
      assert.equal(jump.href, 'about:srcdoc#topic-100');
      assert.equal((await followAnchor(browser, `${dashboardSection} iframe`, '#topic-100 a', 'contents')).href, 'about:srcdoc#contents');
      assert.equal(await browser.evaluate('location.href'), editorPage, 'in-page links never navigate the app');

      const cardSection = '#bi-builder-inspection-card .knowledge-attachment';
      await click(browser, '#bi-builder-view-cards');
      await click(browser, '#bi-builder-inspection-cards li button');
      await browser.ready(`document.querySelector('${cardSection} [data-attachment-action=upload]')?.checkVisibility()`, 30_000);
      const cardTitle = await browser.evaluate<string>(`document.querySelector('#bi-builder-inspection-card h4').textContent`);
      await click(browser, `${cardSection} [data-attachment-action=sources]`);
      const noSources = locale === 'en' ? 'No imported HTML source has a saved copy yet.' : '目前沒有已儲存副本的 HTML 來源。';
      await browser.ready(`document.querySelector('${cardSection} [role=status]')?.textContent === ${JSON.stringify(noSources)}`);
      // Ordinary text that the credential rules match is refused while attaching, with where to edit it, not at push time.
      await uploadFile(browser, `${cardSection} input[type=file]`, resolve('tests/fixtures/knowledge/attachment-false-positive.html'));
      const refusal = locale === 'en' ?
        '“attachment-false-positive.html” was not attached. The text at line 3, column 5 looks like a password or credential: <h1>Basic co•••••••• of the syntheti….' :
        '未附加「attachment-false-positive.html」。第 3 行第 5 欄的文字看起來像密碼或憑證：<h1>Basic co•••••••• of the syntheti…。';
      await browser.ready(`document.querySelector('${cardSection} [role=status]')?.textContent.startsWith(${JSON.stringify(refusal)})`, 30_000)
        .catch(async error => { throw new Error('Refusal: ' + await browser.evaluate(`document.querySelector('${cardSection} [role=status]')?.textContent`), { cause: error }); });
      assert.equal(await browser.evaluate(`Boolean(document.querySelector('${cardSection} iframe'))`), false);
      await uploadFile(browser, `${cardSection} input[type=file]`, cardPage);
      await browser.ready(loaded(cardSection), 60_000);
      await click(browser, `${cardSection} [data-attachment-action=remove]`);
      await browser.ready(`!document.querySelector('${cardSection} iframe') && document.querySelector('${cardSection} [data-attachment-action=upload]')?.checkVisibility()`);
      await uploadFile(browser, `${cardSection} input[type=file]`, cardPage);
      await browser.ready(loaded(cardSection), 60_000);
      const replace = locale === 'en' ? 'Replace with another HTML file' : '換成另一個 HTML 檔';
      assert.equal(await browser.evaluate(`document.querySelector('${cardSection} [data-attachment-action=upload]').textContent`), replace);

      // Publish the draft through the ordinary review: the review keeps the attachments it was submitted with.
      const grant = (await (await writerAPI.get(`/api/plugins/oep.kb-sources/pages/oep.kb-sources.build/${verifyPackage(Buffer.from(artifact)).digest}`)).json()).token;
      const runtime = async <T>(method: string, params: object) => {
        const response = await writerAPI.post('/api/plugins/oep.kb-sources/runtime', { method, params }, undefined, { 'x-oep-plugin': grant });
        assert.equal(response.status, 200, await response.clone().text());
        return await response.json() as T;
      };
      const publishDraft = async () => {
        const workspace = await runtime<{ id: string; version: number }>('bi.workspace', { vault: binding.vault });
        const prepared = await runtime<{ id: string }>('bi.prepareworkspace', { vault: workspace.id, version: workspace.version });
        const { reviewId } = await runtime<{ reviewId: string }>('bi.submit', { id: prepared.id });
        writer.knowledge.reviewStore.decideReview(reviewId, 0, 'approved');
        submitted = reviewId;
        return writer.knowledge.reviewStore.publishReview(reviewId).revision;
      };
      let submitted = '';
      // A card and a category deleted from the draft after their pages were attached leave rows in the draft's store; they
      // are never copied into the review, pushed, or offered by the Library.
      const attachmentRows = new AttachmentStore(join(writerRoot, attachmentStoreFile));
      for (const target of ['card:deleted-synthetic-card', 'dashboard:deleted-synthetic-category']) {
        attachmentRows.put(binding.vault, 'working', target, 'orphan.html', Buffer.from('<p>Synthetic orphan</p>'), { localized: 0, failed: 0, kept: 0 });
      }
      const attachedRevision = await publishDraft();
      const reviewed = attachmentRows.list(binding.vault, 'review:' + submitted).map(({ target }) => target);
      assert.equal(reviewed.length, 2, reviewed.join(', '));
      assert.ok(reviewed.includes('dashboard:') && reviewed.some(target => target.startsWith('card:') && !target.includes('deleted-synthetic')), reviewed.join(', '));
      attachmentRows.close();
      await click(browser, '#bi-builder-view-build');

      await press(browser, '#kb-git-refresh');
      await press(browser, '#kb-source-save', 60_000);
      await fill(browser, '#kb-source-git [name=commit-message]', 'Publish synthetic live browser edition');
      await press(browser, '#kb-git-commit', 60_000);
      await press(browser, '#kb-git-push', 60_000);
      const completed = locale === 'en' ? 'Git operation complete.' : 'Git 操作已完成。';
      await browser.ready(`document.querySelector('#kb-source-author > [role=status]')?.textContent === ${JSON.stringify(completed)}`, 60_000).catch(async error => {
        throw new Error('Managed push status: ' + await browser.evaluate(`document.querySelector('#kb-source-author > [role=status]')?.textContent`), { cause: error });
      });

      const text = locale === 'en' ? ['Live updates', 'Last updated', 'Commit'] : ['即時更新', '上次更新', '提交'];
      await readerBrowser.ready(`${JSON.stringify(text)}.every(text => document.querySelector('#kb-live-sources').innerText.includes(text))`, 15_000).catch(async error => {
        throw new Error('Live source: ' + await readerBrowser.evaluate(`document.querySelector('#kb-live-sources').innerText`) + ' ' + JSON.stringify(await (await readerAPI.get('/api/knowledge/sources/live')).json()), { cause: error });
      });
      // The attachments arrive with the published edition, from the companion branch the KB server lists beside it.
      const receivedVault = reader.knowledge.reviewStore.liveSourceEditions(true)[0].vault;
      assert.equal(reader.knowledge.reviewStore.snapshot(receivedVault)?.publication.revision, attachedRevision);
      const browsed = await until(async () => {
        const page = await (await readerAPI.post('/api/knowledge/browse', { vault: receivedVault })).json();
        return page.attachments?.dashboards?.length ? page.attachments : undefined;
      }, 30_000);
      assert.deepEqual(browsed.dashboards.map(({ target, name }: { target: string; name: string }) => [target, name]),
        [['dashboard:', 'attachment-anchors.html']]);
      // A received edition that still holds the page of a category it no longer has (sent by an older OEP) does not offer it.
      const readerRows = new AttachmentStore(join(root, 'b' + caseIndex, attachmentStoreFile));
      readerRows.put(receivedVault, attachedRevision, 'dashboard:deleted-synthetic-category', 'orphan.html', Buffer.from('<p>Synthetic orphan</p>'),
        { localized: 0, failed: 0, kept: 0 });
      readerRows.close();
      const rebrowsed = await (await readerAPI.post('/api/knowledge/browse', { vault: receivedVault })).json();
      assert.deepEqual(rebrowsed.attachments.dashboards.map(({ target }: { target: string }) => target), ['dashboard:']);
      await press(readerBrowser, '#kb-live-sources li button');
      await readerBrowser.ready(`document.querySelector('#knowledge-browser')?.checkVisibility() && !document.querySelector('#vault').disabled`);
      await fill(readerBrowser, '#knowledge-fts input', 'browserbeacon');
      await press(readerBrowser, '#knowledge-fts button[type=submit]');
      await readerBrowser.ready(`document.querySelector('#knowledge-matches')?.innerText.includes('browserbeacon')`).catch(async error => {
        throw new Error('Live search result: ' + await readerBrowser.evaluate(`document.querySelector('#knowledge-matches')?.innerText`), { cause: error });
      });
      assert.equal(await readerBrowser.evaluate(`document.querySelector('#kb-live-sources').scrollWidth <= document.querySelector('#kb-live-sources').clientWidth + 1`), true);

      // The Library shows the received pages read-only, from the stored copy: nothing is fetched while viewing.
      const viewedFrom = imageServer.requests.length;
      await click(readerBrowser, '#knowledge-attachments button[data-attachment-target="dashboard:"]');
      const libraryDashboard = '.knowledge-attachment[data-attachment-target="dashboard:"]';
      await readerBrowser.ready(loaded(libraryDashboard), 30_000);
      assert.equal((await followAnchor(readerBrowser, `${libraryDashboard} iframe`, 'a[href="about:srcdoc#topic-60"]', 'topic-60')).href, 'about:srcdoc#topic-60');
      const receivedPage = await until(async () => attachedFrame(readerBrowser, 'Boolean(document.getElementById("topic-60"))'), 15_000);
      assert.equal(await receivedPage.evaluate(`document.querySelector('img[alt="Synthetic chart"]').getAttribute('src').startsWith('data:image/png;base64,')`), true);
      await receivedPage.detach();
      await readerBrowser.evaluate(`[...document.querySelectorAll('#knowledge-cards button')].find(button => button.textContent === ${JSON.stringify(cardTitle)}).click()`);
      await readerBrowser.ready(loaded('.knowledge-attachment[data-attachment-target^="card:"]'), 30_000);
      assert.equal(await readerBrowser.evaluate(`document.querySelectorAll('.knowledge-attachment [data-attachment-action]').length`), 0, 'subscribers cannot change attachments');
      assert.equal(imageServer.requests.length, viewedFrom);
      if (locale !== 'en') return;
      const route = '/api/plugins/oep.kb-sources';
      assert.equal((await readerAPI.post(route + '/disable', {})).status, 200);
      await until(async () => host.activeStreams === 0 || undefined, 15_000);
      assert.equal((await readerAPI.post(route + '/enable', {})).status, 200);
      await until(async () => host.activeStreams === 1 || undefined, 15_000);

      // A revoked KB token ends the stream; OEP renews it with a fresh single-use Marketplace ticket and the stream returns.
      const signIns = () => {
        const db = new DatabaseSync(host.config.stateFile, { readOnly: true });
        try {
          return db.prepare("SELECT count(*) AS count FROM member_audit WHERE action = 'marketplace-sign-in' AND member = ?").get(readerMember)!.count as number;
        } finally { db.close(); }
      };
      const before = signIns();
      assert.equal((await operator(host.config, '/revoke', readerMember)).status, 200);
      await until(async () => signIns() > before && host.activeStreams === 1 || undefined, 60_000);
      const live = async () => (await (await readerAPI.get('/api/knowledge/sources/live')).json()).subscriptions[0];
      await until(async () => (await live()).state === 'live' && (await live()).issue === undefined || undefined, 30_000);
      // Signed out of the Marketplace, the renewal cannot happen: the row offers the one-step Marketplace sign-in.
      assert.equal((await readerAPI.post(share + '/sign-out', {})).status, 200);
      assert.equal((await operator(host.config, '/revoke', readerMember)).status, 200);
      await until(async () => (await live()).issue === 'service-marketplace-sign-in' || undefined, 60_000);
      await readerBrowser.ready(`document.querySelector('#kb-live-sources [data-service-action=reconnect]')?.checkVisibility()`, 15_000);
      await signInMarketplace(readerAPI, accounts.reader);
      await press(readerBrowser, '#kb-live-sources [data-service-action=reconnect]');
      await until(async () => host.activeStreams === 1 && (await live()).state === 'live' && (await live()).issue === undefined || undefined, 60_000);
      await readerBrowser.ready(`!document.querySelector('#kb-live-sources [data-service-action=reconnect]').checkVisibility()`, 15_000);

      // A disabled Marketplace account gets no new ticket, so access ends at the next renewal; enabling it restores access.
      market.disable(accounts.reader);
      assert.equal((await operator(host.config, '/revoke', readerMember)).status, 200);
      await until(async () => (await live()).issue === 'service-marketplace-account' || undefined, 60_000);
      assert.equal(host.activeStreams, 0);
      market.enable(accounts.reader);
      await readerBrowser.ready(`document.querySelector('#kb-live-sources [data-service-action=reconnect]')?.checkVisibility()`, 15_000);
      await press(readerBrowser, '#kb-live-sources [data-service-action=reconnect]');
      await until(async () => host.activeStreams === 1 && (await live()).state === 'live' && (await live()).issue === undefined || undefined, 60_000);

      // The KB server redeemed only tickets bound to the address OEP connected to, on both routes.
      const origins = [host.config.lanOrigin, host.proxyOrigin].map(origin => new URL(origin!).origin);
      assert(market.redeemed.length > 0 && market.redeemed.every(({ audience }) => origins.includes(String(audience))));
      assert.deepEqual(new Set(market.redeemed.map(({ audience }) => audience)), new Set(origins));

      // Re-enter the Library to refresh its list of removable published imports.
      await click(readerBrowser, '#capability-plugins');
      await click(readerBrowser, '#capability-knowledge');
      const details = '#published-knowledge-list .capability-item-details';
      await click(readerBrowser, details + ' > summary');
      await readerBrowser.evaluate('window.confirm = () => true');
      await click(readerBrowser, details + ' > button');
      const liveVault = reader.knowledge.reviewStore.liveSourceEditions(true)[0].vault;
      await until(async () => !reader.knowledge.reviewStore.snapshot(liveVault) || undefined, 15_000);
      // The knowledge base now has reviewed publications, so its next edition goes through review as well.
      await publishDraft();
      await press(browser, '#kb-git-refresh');
      await press(browser, '#kb-source-save', 60_000);
      await fill(browser, '#kb-source-git [name=commit-message]', 'Publish after UI removal');
      await press(browser, '#kb-git-commit', 60_000);
      await press(browser, '#kb-git-push', 60_000);
      await browser.ready(`document.querySelector('#kb-source-author > [role=status]')?.textContent === ${JSON.stringify(completed)}`, 60_000);
      await until(async () => (await (await readerAPI.get('/api/knowledge/sources/live')).json()).subscriptions[0]?.stopped === true || undefined, 15_000);
      await until(async () => host.activeStreams === 0 || undefined, 40_000);
      assert.equal(reader.knowledge.reviewStore.snapshot(liveVault), undefined);
    });
  }
});

async function selectFile(browser: Browser, selector: string, path: string) {
  const { root } = await browser.command<{ root: { nodeId: number } }>('DOM.getDocument');
  const { nodeId } = await browser.command<{ nodeId: number }>('DOM.querySelector', { nodeId: root.nodeId, selector });
  await browser.command('DOM.setFileInputFiles', { nodeId, files: [path] });
}

async function closePreview(browser: Browser) {
  await browser.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await browser.command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await browser.ready('document.querySelector("#chat-files").hidden');
}

test('Chromium downloads the conversion Skill template, imports a changed copy, converts with it and shows a script error line',
  { timeout: 300_000 }, async context => {
    const root = dataDirectory();
    const local = join(root, 'folder');
    mkdirSync(local);
    const writer = await launch(join(root, 'writer'), local);
    context.after(() => writer.close());
    const api = await webAPI(writer.app.pairURL());
    const bytes = readFileSync(resolve(process.env.OEP_KB_SOURCES_TEST_PACKAGE ?? 'dist/plugins/Knowledge-Base.oepapp'));
    const inspected = await api.bytes('/api/plugins/preview', 'oep.kb-sources.oepplugin', Uint8Array.from(bytes));
    assert.equal(inspected.status, 200, await inspected.clone().text());
    const installed = await api.post('/api/plugins/install', { token: (await inspected.json()).token, consent: true });
    assert.equal(installed.status, 200, await installed.clone().text());

    const browser = await chromium(join(root, 'chromium'));
    context.after(() => browser.close());
    await browser.command('Page.navigate', { url: writer.app.pairURL() });
    await openKnowledge(browser);
    await selectLocale(browser, 'zh-TW');
    await click(browser, '#knowledge-tab-build');
    await click(browser, entry);
    await press(browser, '#bi-builder-step-sources');
    await fill(browser, sourceKind, 'local');
    await press(browser, authorPicker + ' button:first-child');
    await fill(browser, '#bi-builder-title', 'Synthetic conversion knowledge');
    await press(browser, '#bi-builder-create-workspace');
    await browser.ready('document.querySelector("#bi-builder-source-status")?.textContent.includes("Synthetic conversion knowledge")', 60_000);
    await press(browser, '#bi-builder-sources-done');
    await click(browser, '#bi-builder-step-convert');
    await click(browser, '#bi-builder-convert-settings');
    await browser.ready('document.querySelector("#chat-files #bi-builder-convert-configuration")?.checkVisibility()');

    // 「下載範本 ZIP」 serves the template from the installed Application. Capture the file the button hands to the browser.
    await browser.evaluate(`(() => {
      window.__downloads = [];
      const blobs = new Map();
      const create = URL.createObjectURL;
      URL.createObjectURL = blob => {
        const href = create(blob);
        blobs.set(href, blob);
        return href;
      };
      const click = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function () {
        if (!this.download || !blobs.has(this.href)) return click.call(this);
        const name = this.download;
        void blobs.get(this.href).arrayBuffer()
          .then(data => window.__downloads.push({ name, base64: btoa(String.fromCharCode(...new Uint8Array(data))) }));
      };
    })()`);
    await press(browser, '#bi-builder-download-converter-template');
    await browser.ready('window.__downloads.length === 1').catch(async error => {
      throw new Error('Template download status: ' + await browser.evaluate<string>('document.querySelector("#bi-builder-converter-status").textContent'), { cause: error });
    });
    const download = await browser.evaluate<{ name: string; base64: string }>('window.__downloads[0]');
    assert.equal(download.name, 'convert-template.zip');
    const template = unzipSync(Buffer.from(download.base64, 'base64'));
    assert.deepEqual(Object.keys(template).sort(), ['convert-template/SKILL.md', 'convert-template/convert.py']);
    const script = strFromU8(template['convert-template/convert.py']);
    assert.match(script, /def convert\(kind, data, projection\)/);
    assert.match(await browser.evaluate<string>('document.querySelector("#bi-builder-converter-status").textContent'), /convert-template\.zip/);

    // Change the copy: a new name and one more rule, the way an owner starts from the template.
    const changed = join(root, 'synthetic-convert.zip');
    writeFileSync(changed, zipSync({
      'synthetic-convert/SKILL.md': strToU8(strFromU8(template['convert-template/SKILL.md']).replace('name: my-document-convert', 'name: synthetic-convert')),
      'synthetic-convert/convert.py': strToU8(script.replace('    return re.sub(r"\\n{3,}", "\\n\\n", text)',
        '    text = text.replace("mm", "millimetres")\n    return re.sub(r"\\n{3,}", "\\n\\n", text)')),
    }));
    assert.notEqual(readFileSync(changed).length, 0);
    await selectFile(browser, '#bi-builder-convert-skill-zip', changed);
    await browser.ready('document.querySelector("#bi-builder-convert-default-skill")?.selectedOptions[0]?.textContent === "synthetic-convert"');
    // The import selects the Skill only; the hint says that saving the defaults applies it.
    assert.equal(await browser.evaluate('document.querySelector("#bi-builder-converter-status").textContent'),
      '已匯入 synthetic-convert。按「儲存轉換預設值」套用到此知識庫，或在本次轉換的「轉換技能」選擇。');
    await press(browser, '#bi-builder-save-conversion-defaults');
    await browser.ready('document.querySelector("#bi-builder-converter-status").textContent === "已完成。"');
    await closePreview(browser);

    const multi = await (async () => {
      const page = await api.get(`/api/plugins/oep.kb-sources/pages/oep.kb-sources.build/${verifyPackage(bytes).digest}`);
      const grant = (await page.json()).token;
      return async (method: string, params = {}) => (await api.post('/api/plugins/oep.kb-sources/runtime', { method, params }, undefined,
        { 'x-oep-plugin': grant })).json();
    })();
    async function convert(name: string, text: string) {
      const path = join(root, name);
      writeFileSync(path, text);
      const before = new Set((await multi('bi.catalog')).runs.map(({ id }: { id: string }) => id));
      await selectFile(browser, '#bi-builder-file', path);
      await press(browser, '#bi-builder-run');
      return until(async () => {
        const { runs } = await multi('bi.catalog');
        const run = runs.find(({ id }: { id: string }) => !before.has(id));
        return run && !['queued', 'converting', 'extracting'].includes(run.state) ? run : undefined;
      }, 120_000) as Promise<{ id: string; state: string; issue?: string; conversionIssues?: { code: string; detail: string }[] }>;
    }
    const converted = await convert('synthetic-gauge.txt', 'SPEC: Operating range\nThe synthetic gauge reads 7 mm.\n');
    assert.ok(!converted.issue, JSON.stringify(converted));
    const { markdown } = await multi('bi.compareconversion', { id: converted.id });
    assert.match(markdown, /^## Operating range$/m);
    assert.match(markdown, /The synthetic gauge reads 7 millimetres\./);

    // 擷取方法 offers 助理擷取 next to the Gateway; with no helper agent set up it cannot be chosen, and the note names
    // where the text goes.
    await click(browser, '#bi-builder-step-ingest');
    await click(browser, '#bi-builder-ingest-settings');
    await browser.ready('document.querySelector("#chat-files #bi-builder-ingest-configuration")?.checkVisibility()');
    assert.deepEqual(await browser.evaluate(`[...document.querySelector('#bi-builder-method').options].map(option => [option.value, option.disabled])`),
      [['model', false], ['assistant', true], ['rules', false]]);
    assert.equal(await browser.evaluate('document.querySelector("#bi-builder-ingest-assistant").checkVisibility()'), false);
    assert.equal(await browser.evaluate('document.querySelector("#bi-builder-ingest-destination").textContent'),
      '執行擷取會把轉換後的文字傳送至已設定的 Gateway 模型。');
    await closePreview(browser);

    // A failing script reports its error type and the line in the owner's file, not a bare "invalid".
    const broken = join(root, 'broken-convert.zip');
    writeFileSync(broken, zipSync({
      'SKILL.md': strToU8('---\nname: synthetic-broken\ndescription: Fails on purpose.\n---\nFails on purpose.\n'),
      'convert.py': strToU8('def convert(kind, data, projection):\n    total = len(projection["sections"])\n    return total / 0\n'),
    }));
    await click(browser, '#bi-builder-step-convert');
    await click(browser, '#bi-builder-convert-settings');
    await selectFile(browser, '#bi-builder-convert-skill-zip', broken);
    await browser.ready('document.querySelector("#bi-builder-convert-default-skill")?.selectedOptions[0]?.textContent === "synthetic-broken"');
    await press(browser, '#bi-builder-save-conversion-defaults');
    await browser.ready('document.querySelector("#bi-builder-converter-status").textContent === "已完成。"');
    await closePreview(browser);
    const failed = await convert('synthetic-broken.txt', 'The synthetic gauge reads 9 mm.\n');
    assert.equal(failed.state, 'failed');
    assert.equal(failed.issue, 'script-failed');
    assert.deepEqual(failed.conversionIssues, [{ code: 'script-failed', detail: 'ZeroDivisionError: division by zero (convert.py line 3)' }]);
    await browser.ready('document.querySelector("#bi-builder-report [data-conversion-check=script-failed]")?.checkVisibility()', 30_000);
    assert.equal(await browser.evaluate('document.querySelector("#bi-builder-report [data-conversion-check=script-failed]").textContent'),
      '轉換指令碼執行失敗：ZeroDivisionError: division by zero (convert.py line 3)');
  });
