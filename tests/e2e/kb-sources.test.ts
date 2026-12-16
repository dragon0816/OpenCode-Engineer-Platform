import assert from 'node:assert/strict';
import { randomUUID, X509Certificate } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo, type Socket } from 'node:net';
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
import { operator, reservePorts } from '../fixtures/knowledge/kb-server.ts';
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
// The Knowledge Server connection sits behind ⚙ at the top right (owner request 2026-12-11), in the side panel.
const serverGear = '#bi-builder-server-settings';
const serverFields = '#kb-build-source-server';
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

/** Clicks with the mouse at the control's centre, after checking that the pointer lands on it there. */
async function pointerClick(browser: Browser, selector: string) {
  const target = 'document.querySelector(' + JSON.stringify(selector) + ')';
  await browser.ready(`${target}?.checkVisibility() && !${target}.disabled`);
  const { x, y, hit } = await browser.evaluate<{ x: number; y: number; hit: boolean }>(`(() => {
    const node = ${target};
    node.scrollIntoView({ block: 'center' });
    const box = node.getBoundingClientRect();
    const x = box.left + box.width / 2, y = box.top + box.height / 2;
    return { x, y, hit: node.contains(document.elementFromPoint(x, y)) };
  })()`);
  assert.ok(hit, selector + ' is covered at its centre');
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
    await browser.command('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: type === 'mouseMoved' ? 0 : 1 });
  }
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

// Closes the side panel (the ⚙ settings), which covers the page on a narrow screen.
/** Opens 建置來源's 「Git 儲存庫」 side panel (owner request 2026-12-15), where the Git fieldset now is. */
async function openGitPanel(browser: Browser) {
  if (await browser.evaluate<boolean>('Boolean(document.querySelector("#chat-files #kb-source-git")?.checkVisibility())')) return;
  await press(browser, '#kb-source-git-open');
  await browser.ready('document.querySelector("#chat-files #kb-source-git")?.checkVisibility()');
}

async function closePanel(browser: Browser) {
  await browser.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await browser.command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await browser.ready('document.querySelector("#chat-files").hidden');
}

// After a reload the app restores its last view by itself, so each step is taken only while it is still needed.
async function openBuilderPage(browser: Browser, page = entry) {
  await browser.ready('/^(?:已連線|Connected)$/.test(document.querySelector("#connection")?.textContent.trim())', 30_000);
  const target = JSON.stringify(page);
  await until(async () => {
    if (await browser.evaluate<boolean>(`Boolean(document.querySelector(${target})?.checkVisibility())`)) return true;
    await browser.evaluate(`(() => {
      const visible = selector => document.querySelector(selector)?.checkVisibility() && !document.querySelector(selector).disabled;
      if (visible('#knowledge-tab-build') && document.querySelector('#knowledge-tab-build').getAttribute('aria-selected') !== 'true') {
        return document.querySelector('#knowledge-tab-build').click();
      }
      if (visible('#capability-knowledge') && document.querySelector('#capability-knowledge').getAttribute('aria-selected') !== 'true') {
        return document.querySelector('#capability-knowledge').click();
      }
      if (!visible('#capability-knowledge') && visible('#open-capabilities')) return document.querySelector('#open-capabilities').click();
      if (!visible('#open-capabilities') && visible('#toggle-sidebar')) document.querySelector('#toggle-sidebar').click();
    })()`);
    await delay(500);
    return undefined;
  }, 30_000);
  await click(browser, page);
  await browser.ready(`document.querySelector('#bi-builder-schema')?.options.length > 0 && !document.querySelector('#bi-builder-schema').disabled`, 30_000);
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
  const file = resolve(process.env.OEP_KB_SOURCES_TEST_PACKAGE ?? 'dist/plugins/Knowledge-Base-legacy.oepapp');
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
  const legacy = await install(resolve('dist/plugins/BI-Knowledge-legacy.oepapp'), 'oep.bi-knowledge');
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
  // Only ⚙ and its connection state are above the type (owner request 2026-12-11).
  assert.deepEqual((await browser.evaluate<{ above: string[] }>(renderedAbove('#bi-builder-form', sourceKind, '.bi-page-tools'))).above, []);
  // The 「來源」 fieldset has no type select of its own any more: its fields follow the top-row type.
  assert.equal(await browser.evaluate(`document.querySelectorAll('${authorPicker} [name=kind]').length`), 0);
  assert.doesNotMatch(await browser.evaluate<string>(`document.querySelector('${authorPicker}').innerText`), /來源類型/);
  // There is no 「來源」 button (owner request 2026-12-09): the source fields open stage 1 輸入與轉檔, above its import
  // controls, and the name and every other field follow the top-row type.
  assert.equal(await browser.evaluate('document.querySelector("#bi-builder-step-sources")'), null);
  assert.deepEqual(await browser.evaluate(`[...document.querySelectorAll('#bi-builder-form button')].filter(item => item.checkVisibility())
    .map(item => item.textContent.trim()).filter(text => text === '來源')`), []);
  assert.equal(await browser.evaluate(`document.querySelector('#bi-builder-convert-panel').checkVisibility() &&
    document.querySelector('#bi-builder-convert-panel').contains(document.querySelector('${authorPicker}'))`), true);
  assert.equal(await browser.evaluate(`Boolean(document.querySelector('${authorPicker}')
    .compareDocumentPosition(document.querySelector('#bi-builder-file')) & Node.DOCUMENT_POSITION_FOLLOWING)`), true);
  assert.equal(await browser.evaluate(`Boolean(document.querySelector('${sourceKind}')
    .compareDocumentPosition(document.querySelector('#bi-builder-title')) & Node.DOCUMENT_POSITION_FOLLOWING)`), true);
  // 審核 and 發布 are stages 4 and 5 of the stage bar, with their status line, not buttons beside the knowledge base.
  assert.deepEqual(await browser.evaluate(`[...document.querySelectorAll('#bi-builder-steps button')].map(item =>
    [item.id, item.querySelector('.bi-step-number').textContent, item.querySelector('small').textContent !== ''])`),
  [['bi-builder-step-convert', '1', true], ['bi-builder-step-ingest', '2', true], ['bi-builder-step-testing', '3', true],
    ['bi-builder-step-review', '4', true], ['bi-builder-step-publish', '5', true]]);
  assert.equal(await browser.evaluate('document.querySelector("#bi-builder-form .bi-sharing")?.checkVisibility() ?? false'), false);
  assert.equal(await browser.evaluate(`document.querySelector('#bi-builder-steps').scrollWidth <= document.querySelector('#bi-builder-steps').clientWidth + 1`), true);
  await fill(browser, sourceKind, 'service');
  await browser.ready('document.querySelector("#bi-builder-create-workspace").disabled');
  // Stage 1 has no address field: it points to ⚙, where only the server address is asked for. The person signs in with
  // the Marketplace account, with no token or code field.
  await browser.ready(`document.querySelector('${authorPicker} [data-server-missing]')?.checkVisibility()`);
  assert.equal(await browser.evaluate(`document.querySelectorAll('${authorPicker} [name=service-url]').length`), 0);
  await press(browser, `${authorPicker} [data-service-action=open-settings]`);
  await browser.ready(`document.querySelector('${serverFields} [name=service-url]')?.checkVisibility()`);
  assert.deepEqual(await browser.evaluate(`['[name=path]'].map(field => document.querySelector('${authorPicker} ' + field).checkVisibility())
    .concat(document.querySelector('#bi-builder-title').checkVisibility())`), [false, false]);
  assert.equal(await browser.evaluate(`document.querySelectorAll('${serverFields} [name=service-code], ${serverFields} [name=service-token]').length +
    [...document.querySelectorAll('${serverFields} input[type=password]')].filter(field => field.checkVisibility()).length`), 0);
  await closePanel(browser);
  assert.equal(await browser.evaluate(`document.querySelector('${serverGear}').getAttribute('aria-expanded')`), 'false');
  await fill(browser, sourceKind, 'local');
  await browser.ready('document.querySelector("#bi-builder-title")?.checkVisibility()');
  await press(browser, authorPicker + ' button:first-child');
  await fill(browser, '#bi-builder-title', 'Synthetic local knowledge');
  await press(browser, '#bi-builder-create-workspace');
  // While it is created the panel shows only 「正在建立知識庫…」 (1.2.11): wait for the new knowledge base itself.
  await browser.ready('document.querySelector("#kb-source-author")?.checkVisibility() && !document.querySelector("#kb-source-loading").checkVisibility()');
  assert.equal(await browser.evaluate('document.querySelector("#kb-source-git").checkVisibility()'), false);
  assert.equal(await browser.evaluate('document.querySelector("#kb-source-git-line").checkVisibility()'), false);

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
  // 「使用伺服器上已有的知識庫」 is the default for Git (owner feedback 2026-12-16); the name starts as the repository's.
  assert.equal(await browser.evaluate(`document.querySelector('${authorPicker} [name=mode][value=clone]').checked`), true);
  await fill(browser, authorPicker + ' [name=remote]', remoteURL);
  await browser.ready(`document.querySelector("#bi-builder-title").value === 'synthetic'`);
  assert.deepEqual(await browser.evaluate(`[document.querySelector('#bi-builder-create-workspace').textContent,
    document.querySelector('#bi-builder-title').labels[0].textContent]`), ['Open this knowledge base', 'Knowledge base name']);
  await press(browser, '#bi-builder-create-workspace');
  await connected.promise;
  await click(browser, '#kb-build-stop');
  await browser.ready('document.querySelector("#bi-builder-source-status")?.textContent === "Git operation cancelled."');
  await disconnected.promise;
  await click(browser, authorPicker + ' [name=mode][value=init]');
  await fill(browser, authorPicker + ' [name=remote]', remote);
  // The suggested name goes with the mode; a new knowledge base asks for its own.
  assert.deepEqual(await browser.evaluate(`[document.querySelector('#bi-builder-title').value, document.querySelector('#bi-builder-create-workspace').textContent,
    document.querySelector('#bi-builder-title').labels[0].textContent]`), ['', 'Create this knowledge base', 'New knowledge base name']);
  await fill(browser, '#bi-builder-title', 'Synthetic Git knowledge');
  await press(browser, '#bi-builder-create-workspace');
  await browser.ready('document.querySelector("#kb-source-git-line")?.checkVisibility()');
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
  // 建置來源 keeps one compact Git line; the 「Git 儲存庫」 fieldset opens in the side panel (owner request 2026-12-15).
  // At 1366×768 with this Git knowledge base: 建置來源 560 → 165 px, the source block of stage 1 1037 → 642 px, the whole
  // stage 1 section 1566 → 1172 px.
  await browser.command('Emulation.setDeviceMetricsOverride', { width: 1366, height: 768, deviceScaleFactor: 1, mobile: false });
  await browser.ready('/^main (?:[0-9a-f]{7} )?· /.test(document.querySelector("#kb-source-git-summary")?.textContent ?? "")', 30_000);
  await delay(300);
  // Measured in line heights, not pixels, so fonts that wrap a line more do not decide it (code review 2026-12-16: the
  // panel was 642 to 714 px depending on the machine against a 700 px bound). Here 建置來源 is about 7 lines and the
  // panel without the source picker about 17; the Git fieldset alone is about 26, so it back in the panel would make
  // that about 43.
  const sourceLines = await browser.evaluate<Record<string, number | boolean>>(`(() => {
    const panel = document.querySelector('#bi-builder-sources-panel');
    const style = getComputedStyle(panel);
    const line = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.2;
    const height = selector => document.querySelector(selector).getBoundingClientRect().height;
    return { author: height('#kb-source-author') / line, rest: (height('#bi-builder-sources-panel') - height('#kb-build-source')) / line,
      authorPx: height('#kb-source-author'), gitInPanel: Boolean(panel.querySelector('#kb-source-git')?.checkVisibility()) };
  })()`);
  assert.ok(!sourceLines.gitInPanel && Number(sourceLines.author) <= 14 && Number(sourceLines.rest) <= 24, JSON.stringify(sourceLines));
  assert.equal(await browser.evaluate('document.querySelector("#kb-source-git").checkVisibility()'), false);
  assert.equal(await browser.evaluate('document.querySelector("#kb-source-git-alert").checkVisibility()'), false);
  // The panel opens and closes by keyboard: Enter opens it with the focus inside, Escape closes it and gives the focus
  // back to 「Git 儲存庫…」.
  const gitOpen = '#kb-source-git-open';
  assert.equal(await browser.evaluate(`document.querySelector('${gitOpen}').getAttribute('aria-expanded')`), 'false');
  await press(browser, gitOpen);
  await browser.ready('document.querySelector("#chat-files #kb-source-git")?.checkVisibility()');
  // The fieldset moved to the side panel is the larger part: more than half again 建置來源's own line.
  const movedGit = await browser.evaluate<number>(`document.querySelector('#chat-files #kb-source-git').getBoundingClientRect().height`);
  assert.ok(movedGit > Number(sourceLines.authorPx) * 1.5, JSON.stringify({ movedGit, ...sourceLines }));
  assert.equal(await browser.evaluate(`document.querySelector('${gitOpen}').getAttribute('aria-expanded')`), 'true');
  assert.equal(await browser.evaluate('Boolean(document.activeElement?.closest("#chat-files"))'), true);
  // 「Git 儲存庫」 (here in English) is drawn once, on the tab (round 4): the panel heading keeps its name for screen
  // readers but takes no room, and the group has no legend, only its accessible name.
  assert.deepEqual(await browser.evaluate(`(() => {
    const scope = document.querySelector('#chat-files #kb-source-git');
    const heading = scope.closest('.feature-preview').querySelector(':scope > h2');
    const box = heading.getBoundingClientRect();
    return { heading: heading.textContent, drawn: box.width > 1 || box.height > 1,
      legend: Boolean(scope.querySelector(':scope > legend')), name: scope.getAttribute('aria-label') };
  })()`), { heading: 'Git repository', drawn: false, legend: false, name: 'Git repository' });
  await closePanel(browser);
  assert.equal(await browser.evaluate('document.activeElement?.id'), 'kb-source-git-open');
  assert.equal(await browser.evaluate(`document.querySelector('${gitOpen}').getAttribute('aria-expanded')`), 'false');
  await browser.command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await openGitPanel(browser);
  await press(browser, '#kb-git-refresh');
  await press(browser, '#kb-source-save');
  await fill(browser, '#kb-source-git [name=commit-message]', 'Publish reviewed synthetic knowledge');
  await press(browser, '#kb-git-commit');
  // The Git fieldset's own status line (in the side panel); 在服務上建立分支 has its own status inside the fieldset.
  const pushStatus = 'document.querySelector("#kb-source-git-status")?.textContent';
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
  const file = resolve(process.env.OEP_KB_SOURCES_TEST_PACKAGE ?? 'dist/plugins/Knowledge-Base-legacy.oepapp');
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
    // In the builder the connection is behind ⚙; the import form keeps it in its fieldset.
    if (picker === authorPicker) await press(browser, serverGear);
    const url = JSON.stringify(fields(picker) + ' [name=service-url]');
    await browser.ready(`document.querySelector(${url})?.checkVisibility() && !document.querySelector(${url}).disabled`);
  }
  const fields = (picker: string) => picker === authorPicker ? serverFields : picker;
  const text = (picker: string) => `document.querySelector('${fields(picker)}').innerText`;
  const visible = (picker: string, action: string) => `document.querySelector('${fields(picker)} [data-service-action=${action}]').checkVisibility()`;
  const idle = (picker: string) => `!document.querySelector('${fields(picker)} [data-service-action=connect]').disabled`;

  // The writer is not signed in to the Marketplace yet: OEP shows that sign-in step and then continues by itself.
  async function connectWriter(browser: Browser, picker: string, locale: 'zh-TW' | 'en') {
    await chooseService(browser, picker);
    await fill(browser, `${fields(picker)} [name=service-url]`, new URL(host.config.lanOrigin).host);
    await press(browser, `${fields(picker)} [data-service-action=connect]`);
    const signInFirst = locale === 'en' ? 'Sign in to the Marketplace first.' : '請先登入市集。';
    await browser.ready(`${idle(picker)} && ${visible(picker, 'marketplace-sign-in')} && ${text(picker)}.includes(${JSON.stringify(signInFirst)})`);
    await press(browser, `${fields(picker)} [data-service-action=marketplace-sign-in]`);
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
    await closePanel(browser);
    await browser.ready('document.querySelector("#bi-builder-title")?.checkVisibility()');
  }

  // The reader is already signed in: one click connects, and a changed certificate needs the person's explicit trust.
  async function connectReader(browser: Browser, picker: string, locale: 'zh-TW' | 'en') {
    await chooseService(browser, picker);
    // A bare host:port gets https:// added.
    await fill(browser, `${fields(picker)} [name=service-url]`, new URL(host.proxyOrigin).host);
    await press(browser, `${fields(picker)} [data-service-action=connect]`);
    const trustedNow = locale === 'en' ? 'OEP now trusts this server' : 'OEP 已信任這台伺服器的憑證';
    await browser.ready(`${idle(picker)} && ${JSON.stringify([host.fingerprint, trustedNow])}.every(value => ${text(picker)}.includes(value))`, 60_000)
      .catch(async error => { throw new Error('Reader connection: ' + await browser.evaluate(text(picker)), { cause: error }); });
    const changed = locale === 'en' ? 'The server certificate has changed' : '伺服器憑證已更換';
    const rotated = new X509Certificate(await host.rotateProxyCertificate()).fingerprint256;
    for (const expected of [rotated, host.fingerprint]) {
      await press(browser, `${fields(picker)} [data-service-action=connect]`);
      await browser.ready(`${idle(picker)} && ${visible(picker, 'trust')} && ` +
        `${JSON.stringify([changed, expected])}.every(value => ${text(picker)}.includes(value))`);
      await press(browser, `${fields(picker)} [data-service-action=trust]`);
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
      // Stage 1's form in both modes, for review (OEP_KB_FORM_SCREENSHOTS).
      async function formShot(name: string) {
        const shots = process.env.OEP_KB_FORM_SCREENSHOTS;
        if (!shots) return;
        mkdirSync(shots, { recursive: true });
        await browser.evaluate(`document.querySelector('${authorPicker}').scrollIntoView({ block: 'start' })`);
        await delay(300);
        const { data } = await browser.command<{ data: string }>('Page.captureScreenshot', { format: 'png' });
        writeFileSync(join(shots, name + '.png'), Buffer.from(data, 'base64'));
      }
      await browser.command('Page.navigate', { url: writer.app.pairURL() });
      await openKnowledge(browser);
      await selectLocale(browser, locale);
      await click(browser, '#knowledge-tab-build');
      await click(browser, entry);
      await browser.command('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
      await connectWriter(browser, authorPicker, locale);
      // Owner feedback 2026-12-16: with knowledge bases on the server (the en run sees the zh run's), 「使用伺服器上已有的
      // 知識庫」 is the default, the repository list comes first, the name starts as the chosen repository's and the
      // button opens it. With none (the zh run), a new knowledge base is the default.
      const serviceMode = (value: string) => `${authorPicker} [name=service-mode][value=${value}]`;
      await browser.ready(`document.querySelector('${serviceMode(caseIndex ? 'clone' : 'init')}')?.checked`, 30_000);
      if (caseIndex === 1) {
        await browser.ready(`document.querySelector('${authorPicker} [name=repository]').value !== '' && document.querySelector('#bi-builder-title').value ===
          document.querySelector('${authorPicker} [name=repository]').selectedOptions[0].textContent.trim()`, 30_000);
        assert.deepEqual(await browser.evaluate(`[document.querySelector('#bi-builder-create-workspace').textContent,
          document.querySelector('#bi-builder-title').labels[0].textContent, document.querySelector('#bi-builder-source-hint').textContent.startsWith('To open a knowledge base already on the server'),
          document.querySelector('${authorPicker} [name=repository]').compareDocumentPosition(document.querySelector('#bi-builder-title')) & Node.DOCUMENT_POSITION_FOLLOWING,
          [...document.querySelectorAll('${authorPicker} [data-mode=service-mode] label')].map(label => label.textContent)]`),
          // 4: Node.DOCUMENT_POSITION_FOLLOWING, the name field after the repository list.
          ['Open this knowledge base', 'Knowledge base name', true, 4,
            ['Use a knowledge base already on the server', 'Create a new knowledge base on the server']]);
        await formShot('kb-form-existing-en');
        await click(browser, serviceMode('init'));
        await browser.ready(`document.querySelector('#bi-builder-title').value === ''`);
      }
      assert.deepEqual(await browser.evaluate(`[document.querySelector('#bi-builder-create-workspace').textContent,
        document.querySelector('#bi-builder-title').labels[0].textContent]`),
        locale === 'en' ? ['Create this knowledge base', 'New knowledge base name'] : ['建立此知識庫', '新知識庫名稱']);
      await formShot('kb-form-new-' + locale);
      const title = 'Synthetic managed knowledge ' + caseIndex;
      await fill(browser, '#bi-builder-title', title);
      await press(browser, '#bi-builder-create-workspace');
      // While it is created the panel shows only 「正在建立知識庫…」 (1.2.11): wait for the new knowledge base's Git line.
      await browser.ready('document.querySelector("#kb-source-git-line")?.checkVisibility()', 60_000).catch(async error => {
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
      await until(async () => await pictures.evaluate<boolean>(`document.querySelector('img[alt="Wide chart"]')?.currentSrc !== ''`) || undefined, 10_000)
        .catch(error => { throw new Error('Picture source in the builder: none chosen', { cause: error }); });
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
      const submitDraft = async () => {
        const workspace = await runtime<{ id: string; version: number }>('bi.workspace', { vault: binding.vault });
        const prepared = await runtime<{ id: string }>('bi.prepareworkspace', { vault: workspace.id, version: workspace.version });
        const { reviewId } = await runtime<{ reviewId: string }>('bi.submit', { id: prepared.id });
        writer.knowledge.reviewStore.decideReview(reviewId, 0, 'approved');
        submitted = reviewId;
        return reviewId;
      };
      const publishDraft = async () => writer.knowledge.reviewStore.publishReview(await submitDraft()).revision;
      let submitted = '';
      // A card and a category deleted from the draft after their pages were attached leave rows in the draft's store; they
      // are never copied into the review, pushed, or offered by the Library.
      const attachmentRows = new AttachmentStore(join(writerRoot, attachmentStoreFile));
      for (const target of ['card:deleted-synthetic-card', 'dashboard:deleted-synthetic-category']) {
        attachmentRows.put(binding.vault, 'working', target, 'orphan.html', Buffer.from('<p>Synthetic orphan</p>'), { localized: 0, failed: 0, kept: 0 });
      }
      await submitDraft();
      const reviewed = attachmentRows.list(binding.vault, 'review:' + submitted).map(({ target }) => target);
      assert.equal(reviewed.length, 2, reviewed.join(', '));
      assert.ok(reviewed.includes('dashboard:') && reviewed.some(target => target.startsWith('card:') && !target.includes('deleted-synthetic')), reviewed.join(', '));
      attachmentRows.close();
      await click(browser, '#bi-builder-view-build');

      // 發布 in the builder also saves, commits and pushes the edition to the knowledge service (owner decision
      // 2026-12-14), with no 「將已審核版本儲存至來源」, 「提交」 or 「推送」 pressed.
      // The review was made through the runtime API, so the page reloads to list its build, as after a restart.
      const knowledgeBase = await browser.evaluate<string>('document.querySelector("#bi-builder-schema").value');
      assert.ok(knowledgeBase);
      const reopen = async () => {
        await browser.command('Page.reload', {});
        await openBuilderPage(browser);
        if (await browser.evaluate<string>('document.querySelector("#bi-builder-source-kind").value') !== 'service') {
          await fill(browser, '#bi-builder-source-kind', 'service');
        }
        await browser.ready(`[...document.querySelector('#bi-builder-schema').options].some(option => option.value === ${JSON.stringify(knowledgeBase)}) &&
          !document.querySelector('#bi-builder-schema').disabled`, 30_000);
        if (await browser.evaluate<string>('document.querySelector("#bi-builder-schema").value') !== knowledgeBase) {
          await fill(browser, '#bi-builder-schema', knowledgeBase);
        }
      };
      await reopen();
      const historyEntry = `[...document.querySelectorAll('#bi-builder-history button')].find(item => item.textContent === ${JSON.stringify(title)})`;
      await browser.ready(`Boolean(${historyEntry})`, 30_000).catch(async error => {
        const runs = (await runtime<{ runs: Record<string, unknown>[] }>('bi.catalog', {})).runs.map(({ id, vault, repository, source, reviewId, state }) =>
          ({ id, own: vault === binding.vault, repository: Boolean(repository), ref: (source as { ref?: string })?.ref, reviewId, state }));
        throw new Error('History: ' + await browser.evaluate(`JSON.stringify({ rows: [...document.querySelectorAll('#bi-builder-history li')].map(item => item.textContent),
          schema: document.querySelector('#bi-builder-schema').value, options: [...document.querySelector('#bi-builder-schema').options].map(o => o.value + '=' + o.textContent) })`)
          + ' runs: ' + JSON.stringify(runs) + ' vault: ' + binding.vault, { cause: error });
      });
      await browser.evaluate(`${historyEntry}.click()`);
      await click(browser, '#bi-builder-step-publish');
      await browser.ready('document.querySelector("#bi-builder-publish-review")?.checkVisibility() && !document.querySelector("#bi-builder-publish-review").disabled', 60_000)
        .catch(async error => { throw new Error('Publish state: ' + await browser.evaluate(`document.querySelector('#bi-builder-publish-reason')?.textContent`), { cause: error }); });
      const pushedBefore = await browser.evaluate<boolean>(`Boolean(document.querySelector('#kb-source-publication')?.checkVisibility())`);
      assert.equal(pushedBefore, false);
      await press(browser, '#bi-builder-publish-review');
      const pushedText = locale === 'en' ? String.raw`^Published v(\d+) and pushed it to the knowledge server \(branch main, commit ([0-9a-f]{7})\)\.$` :
        String.raw`^已發布 v(\d+)，已推送至知識庫伺服器（分支 main，提交 ([0-9a-f]{7})）。$`;
      const publicationStatus = `document.querySelector('#kb-source-publication [role=status]')?.textContent ?? ''`;
      await browser.ready(`new RegExp(${JSON.stringify(pushedText)}).test(${publicationStatus}) &&
        document.querySelector('#bi-builder-publish-panel').contains(document.querySelector('#kb-source-publication'))`, 120_000).catch(async error => {
        throw new Error('Publish and push: ' + await browser.evaluate(publicationStatus), { cause: error });
      });
      const [, pushedVersion, pushedCommit] = new RegExp(pushedText).exec(await browser.evaluate<string>(publicationStatus))!;
      assert.ok(Number(pushedVersion) >= 1);
      assert.equal(await browser.evaluate(`document.querySelector('#kb-source-publish-retry').hidden`), true);
      const attachedRevision = writer.knowledge.reviewStore.reviewStatus(submitted)?.publication as string;
      assert.ok(attachedRevision);
      // The working copy is clean at the pushed commit, whose message names the edition.
      const managedTree = join(sources, 'c', binding.sourceId.slice(0, 16));
      const gitText = (...args: string[]) => new GitRunner(join(root, 'g' + caseIndex)).text(['-C', managedTree, ...args]);
      const localHead = await gitText('rev-parse', 'HEAD');
      assert.equal(localHead.slice(0, 7), pushedCommit);
      assert.equal(await gitText('status', '--porcelain'), '');
      assert.equal(await gitText('log', '-1', '--format=%s'), `Publish v${pushedVersion} of ${title}`);
      const completed = locale === 'en' ? 'Git operation complete.' : 'Git 操作已完成。';
      await click(browser, '#bi-builder-step-convert');
      await browser.ready('document.querySelector("#kb-source-author")?.checkVisibility()', 30_000);
      await openGitPanel(browser);

      // 「在服務上建立分支」 for the selected knowledge base, in 建置來源 next to 「建立並切換」 (field report on 1.0.62: only in
      // the 建立新知識庫 form, behind a <summary> pointer automation did not reach). A real button in the accessibility
      // tree, opened with the mouse, starting from a branch of this knowledge base's own repository.
      const serviceToggle = '#kb-source-service-branch-toggle';
      const serviceRegion = '#kb-source-service-branch-region';
      const { root: documentRoot } = await browser.command<{ root: { nodeId: number } }>('DOM.getDocument');
      const { nodes: axButtons } = await browser.command<{ nodes: unknown[] }>('Accessibility.queryAXTree',
        { nodeId: documentRoot.nodeId, accessibleName: locale === 'en' ? 'Create service branch' : '在服務上建立分支', role: 'button' });
      assert.equal(axButtons.length, 1);
      assert.equal(await browser.evaluate(`document.querySelector('${serviceToggle}').getAttribute('aria-expanded')`), 'false');
      await pointerClick(browser, serviceToggle);
      await browser.ready(`document.querySelector('${serviceToggle}').getAttribute('aria-expanded') === 'true' &&
        document.querySelector('${serviceRegion} [name=service-branch-from]').value !== ''`, 30_000);
      const serviceBranchName = 'synthetic-review-' + caseIndex;
      await fill(browser, `${serviceRegion} [name=service-branch-name]`, serviceBranchName);
      await pointerClick(browser, '#kb-source-service-branch-create');
      const branchCreated = locale === 'en' ? `Created the branch “${serviceBranchName}” on the service.` : `已在服務上建立分支「${serviceBranchName}」。`;
      await browser.ready(`document.querySelector('${serviceRegion} [role=status]')?.textContent === ${JSON.stringify(branchCreated)}`, 30_000)
        .catch(async error => { throw new Error('Service branch: ' + await browser.evaluate(`document.querySelector('${serviceRegion}').innerText`), { cause: error }); });
      assert.ok((await browser.evaluate<string[]>(`[...document.querySelectorAll('${serviceRegion} [name=service-branch-from] option')].map(option => option.value)`))
        .includes(serviceBranchName));
      // A service branch that sorts before main, as 「field-1064-20261215-svc」 did on the company test PC (1.2.10).
      const earlyBranch = 'field-synthetic-' + caseIndex + '-svc';
      await fill(browser, `${serviceRegion} [name=service-branch-name]`, earlyBranch);
      await pointerClick(browser, '#kb-source-service-branch-create');
      const earlyCreated = locale === 'en' ? `Created the branch “${earlyBranch}” on the service.` : `已在服務上建立分支「${earlyBranch}」。`;
      await browser.ready(`document.querySelector('${serviceRegion} [role=status]')?.textContent === ${JSON.stringify(earlyCreated)}`, 30_000);
      // 1.0.63 field check: 「從服務上的分支」 stays on the knowledge base's own branch after creating one, not the new branch.
      assert.equal(await browser.evaluate(`document.querySelector('${serviceRegion} [name=service-branch-from]').value`), 'main');
      // 1.2.12 field test: 輸入與轉檔's 服務上的分支 still listed only main after the branch was created here. It reads the
      // branches again at once and keeps main, not the new branch that sorts first.
      await browser.ready(`document.querySelector('${authorPicker} [name=repository]').value !== ${JSON.stringify(binding.repositoryId)} ||
        [...document.querySelectorAll('${authorPicker} [name=service-branch] option')].some(option => option.value === ${JSON.stringify(earlyBranch)})`, 30_000)
        .catch(async error => { throw new Error('Branches after create: ' + await browser.evaluate(`JSON.stringify([...document.querySelectorAll('${authorPicker} [name=service-branch] option')].map(option => option.value))`), { cause: error }); });
      assert.equal(await browser.evaluate(`document.querySelector('${authorPicker} [name=repository]').value`), binding.repositoryId);
      assert.equal(await browser.evaluate(`document.querySelector('${authorPicker} [name=service-branch]').value`), 'main');
      // Code review 2026-12-16: a branch that is made while another source type is shown reaches the list when
      // 知識庫伺服器 is shown again. Here the type changes right after 建立 is pressed, before the service answers.
      const kindBefore = await browser.evaluate<string>(`document.querySelector('${sourceKind}').value`);
      const lateBranch = 'late-synthetic-' + caseIndex;
      await fill(browser, `${serviceRegion} [name=service-branch-name]`, lateBranch);
      await browser.evaluate(`(() => {
        document.querySelector('#kb-source-service-branch-create').click();
        const kind = document.querySelector('${sourceKind}');
        kind.value = 'local';
        kind.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await browser.ready(`document.querySelector('${serviceRegion} [role=status]')?.textContent.includes(${JSON.stringify(lateBranch)})`, 30_000);
      await fill(browser, sourceKind, kindBefore);
      await browser.ready(`[...document.querySelectorAll('${authorPicker} [name=service-branch] option')].some(option => option.value === ${JSON.stringify(lateBranch)})`, 30_000)
        .catch(async error => { throw new Error('Branches after another type: ' + await browser.evaluate(`JSON.stringify([...document.querySelectorAll('${authorPicker} [name=service-branch] option')].map(option => option.value))`), { cause: error }); });
      assert.equal(await browser.evaluate(`document.querySelector('${authorPicker} [name=service-branch]').value`), 'main');
      // The other type opened another knowledge base and its stage; back on this one, 輸入與轉檔 shows the picker again.
      await click(browser, '#bi-builder-step-convert');
      await browser.ready(`document.querySelector('${authorPicker}')?.checkVisibility()`, 30_000);
      await openGitPanel(browser);
      if (caseIndex === 1) {
        // Gemini review of KB 1.2.15, finding 2: a branch changes while another type is shown, and the person picks the
        // other knowledge base's repository meanwhile. Back on 知識庫伺服器 the branch list is read again first; the
        // selected knowledge base's own repository is selected once that is done, not left on the one picked.
        const other = await browser.evaluate<string>(`[...document.querySelector('${authorPicker} [name=repository]').options]
          .map(option => option.value).find(value => value && value !== ${JSON.stringify(binding.repositoryId)}) ?? ''`);
        assert.ok(other);
        const otherBranch = 'other-synthetic-' + caseIndex;
        // The branch form lists the service's branches when it opens.
        await browser.evaluate(`(() => {
          const toggle = document.querySelector('${serviceToggle}');
          if (toggle.getAttribute('aria-expanded') === 'true') toggle.click();
          toggle.click();
        })()`);
        await fill(browser, `${serviceRegion} [name=service-branch-name]`, otherBranch);
        await browser.ready(`!document.querySelector('#kb-source-service-branch-create').disabled`, 30_000)
          .catch(async error => { throw new Error('Create other branch: ' + await browser.evaluate(`JSON.stringify([document.querySelector('${serviceRegion}').innerText,
            [...document.querySelectorAll('${serviceRegion} [name=service-branch-from] option')].map(option => option.value), document.querySelector('${sourceKind}').value])`), { cause: error }); });
        await browser.evaluate(`(() => {
          document.querySelector('#kb-source-service-branch-create').click();
          const kind = document.querySelector('${sourceKind}');
          kind.value = 'local';
          kind.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        await browser.ready(`document.querySelector('${serviceRegion} [role=status]')?.textContent.includes(${JSON.stringify(otherBranch)})`, 30_000);
        await browser.evaluate(`(() => {
          const repository = document.querySelector('${authorPicker} [name=repository]');
          repository.value = ${JSON.stringify(other)};
          repository.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        await browser.ready(`!document.querySelector('${authorPicker} [name=repository]').disabled &&
          ![...document.querySelectorAll('${authorPicker} [name=service-branch] option')].some(option => option.value === ${JSON.stringify(lateBranch)})`, 30_000);
        await fill(browser, sourceKind, kindBefore);
        await browser.ready(`document.querySelector('${authorPicker} [name=repository]').value === ${JSON.stringify(binding.repositoryId)} &&
          [...document.querySelectorAll('${authorPicker} [name=service-branch] option')].some(option => option.value === ${JSON.stringify(otherBranch)})`, 30_000)
          .catch(async error => { throw new Error('Repository after another type: ' + await browser.evaluate(`JSON.stringify([document.querySelector('${authorPicker} [name=repository]').value,
            [...document.querySelectorAll('${authorPicker} [name=service-branch] option')].map(option => option.value)])`), { cause: error }); });
        assert.equal(await browser.evaluate(`document.querySelector('${authorPicker} [name=service-branch]').value`), 'main');
        await click(browser, '#bi-builder-step-convert');
        await browser.ready(`document.querySelector('${authorPicker}')?.checkVisibility()`, 30_000);
        await openGitPanel(browser);
      }
      // 服務上的知識庫 in the 複製儲存庫 form defaults to this knowledge base, also when the service holds an earlier one
      // (the en run sees the zh run's repository, listed first).
      // The page opened again after the knowledge base was created, and its first list (one repository now) chose
      // 「使用伺服器上已有的知識庫」. Choosing it again reads the lists again, with the branch just created.
      assert.equal(await browser.evaluate(`document.querySelector('${serviceMode('clone')}').checked`), true);
      await click(browser, serviceMode('init'));
      await click(browser, serviceMode('clone'));
      await browser.ready(`document.querySelector('${authorPicker} [name=repository]').value === ${JSON.stringify(binding.repositoryId)} &&
        [...document.querySelectorAll('${authorPicker} [name=service-branch] option')].some(option => option.value === ${JSON.stringify(serviceBranchName)})`, 30_000)
        .catch(async error => { throw new Error('Service repository default: ' + await browser.evaluate(`JSON.stringify([document.querySelector('${authorPicker} [name=repository]').value,
          [...document.querySelectorAll('${authorPicker} [name=service-branch] option')].map(option => option.value), document.querySelector('${authorPicker}').innerText])`), { cause: error }); });
      if (caseIndex === 1) assert.ok(await browser.evaluate<number>(`document.querySelector('${authorPicker} [name=repository]').options.length`) > 1);
      // Choosing the repository again lists its branches anew: the server's default branch (main) is preselected, not the
      // branch that sorts first (1.2.10 field report).
      // 1.2.11 field report: choosing another repository drew the previous notice disabled for a frame. It goes first.
      assert.equal(await browser.evaluate(`(() => {
        document.querySelector('${authorPicker} [name=repository]').dispatchEvent(new Event('change', { bubbles: true }));
        return document.querySelector('${authorPicker} .kb-service-opened').checkVisibility();
      })()`), false);
      await browser.ready(`[...document.querySelectorAll('${authorPicker} [name=service-branch] option')].some(option => option.value === ${JSON.stringify(earlyBranch)}) &&
        document.querySelector('${authorPicker} [name=repository]:enabled')`, 30_000);
      assert.deepEqual(await browser.evaluate(`[document.querySelector('${authorPicker} [name=service-branch] option').value,
        document.querySelector('${authorPicker} [name=service-branch]').value]`), [earlyBranch, 'main']);
      // That repository is this knowledge base: switching to it is offered instead of a second copy (owner feedback
      // 2026-12-16), and the switch selects it in the top 知識庫 list.
      const openedText = locale === 'en' ? `This knowledge base is already open on this computer as “${title}”.` : `這個知識庫已在本機開啟為「${title}」。`;
      await browser.ready(`document.querySelector('${authorPicker} .kb-service-opened [role=status]')?.textContent === ${JSON.stringify(openedText)} &&
        document.querySelector('${authorPicker} [data-service-action=switch-opened]').checkVisibility()`, 30_000)
        .catch(async error => { throw new Error('Opened offer: ' + await browser.evaluate(`document.querySelector('${authorPicker}').innerText`), { cause: error }); });
      assert.deepEqual(await browser.evaluate(`[document.querySelector('#bi-builder-create-workspace').textContent,
        document.querySelector('#bi-builder-title').labels[0].textContent]`),
        locale === 'en' ? ['Open this knowledge base', 'Knowledge base name'] : ['開啟此知識庫', '知識庫名稱']);
      if (caseIndex === 0) {
        // On the phone-width screen the Git panel covers the page: closed for the picture.
        if (!await browser.evaluate<boolean>('document.querySelector("#chat-files").hidden')) {
          await browser.evaluate('document.querySelector("#kb-git-refresh").focus()');
          await closePanel(browser);
        }
        await formShot('kb-form-existing-zh-TW');
      }
      const ownChoice = await browser.evaluate<string>(`document.querySelector('#bi-builder-schema').value`);
      const otherChoice = await browser.evaluate<string>(`[...document.querySelector('#bi-builder-schema').options].find(option => option.value !== ${JSON.stringify(ownChoice)})?.value ?? ''`);
      assert.ok(otherChoice);
      // Company test PC, 1.2.10: the old 「已在本機開啟為…」 notice stayed about 1.3 s after the switch. It clears in the
      // same task as the change (a fresh check may show it again afterwards for the knowledge base now selected).
      assert.deepEqual(await browser.evaluate(`(() => {
        const notice = () => document.querySelector('${authorPicker} .kb-service-opened')?.checkVisibility() ?? false;
        const before = notice();
        const field = document.querySelector('#bi-builder-schema');
        field.value = ${JSON.stringify(otherChoice)};
        field.dispatchEvent(new Event('input', { bubbles: true }));
        field.dispatchEvent(new Event('change', { bubbles: true }));
        return [before, notice()];
      })()`), [true, false]);
      await browser.ready('!document.querySelector("#bi-builder-schema").disabled');
      // Code review 2026-12-16: with the header collapsed, 「切換到該知識庫」 left the focus on the page body once it was hidden.
      // The focus goes to 展開 (the top 知識庫 list is hidden too).
      await press(browser, '#bi-builder-top-toggle');
      await browser.ready('document.querySelector(".bi-command-bar").dataset.collapsed === "true"');
      await browser.ready(`document.querySelector('${authorPicker} [data-service-action=switch-opened]')?.checkVisibility()`, 30_000);
      await browser.evaluate(`(() => {
        const control = document.querySelector('${authorPicker} [data-service-action=switch-opened]');
        control.focus();
        control.click();
      })()`);
      await browser.ready(`document.querySelector('#bi-builder-schema').value === ${JSON.stringify(ownChoice)} && !document.querySelector("#bi-builder-schema").disabled`, 30_000);
      assert.equal(await browser.evaluate('document.activeElement?.id'), 'bi-builder-top-toggle');
      await press(browser, '#bi-builder-top-toggle');
      await browser.ready('document.querySelector(".bi-command-bar").dataset.collapsed === "false"');
      // With the header open the focus goes to the top 知識庫 list, which is disabled while the switch loads: it comes
      // back to the list once the page is idle (code review 2026-12-16: it stayed on the page body).
      await fill(browser, '#bi-builder-schema', otherChoice);
      await browser.ready('!document.querySelector("#bi-builder-schema").disabled');
      await browser.ready(`document.querySelector('${authorPicker} [data-service-action=switch-opened]')?.checkVisibility()`, 30_000);
      await browser.evaluate(`(() => {
        const control = document.querySelector('${authorPicker} [data-service-action=switch-opened]');
        control.focus();
        control.click();
      })()`);
      await browser.ready(`document.querySelector('#bi-builder-schema').value === ${JSON.stringify(ownChoice)} && !document.querySelector("#bi-builder-schema").disabled`, 30_000);
      await browser.ready('document.activeElement?.id === "bi-builder-schema"', 5_000)
        .catch(async error => { throw new Error('Focus: ' + await browser.evaluate('document.activeElement?.id || document.activeElement?.tagName'), { cause: error }); });
      // Company test PC, 1.2.8: 開啟此知識庫 on a repository already opened here made a second copy with the same name.
      // It now switches to the copy that exists (matched by service and repository), and the list gains no entry.
      const listedCount = await browser.evaluate<number>(`document.querySelector('#bi-builder-schema').options.length`);
      await fill(browser, '#bi-builder-schema', otherChoice);
      await browser.ready('!document.querySelector("#bi-builder-schema").disabled');
      await click(browser, '#bi-builder-step-convert');
      await browser.ready(`document.querySelector('${authorPicker} [data-service-action=switch-opened]')?.checkVisibility()`, 30_000);
      await press(browser, '#bi-builder-create-workspace');
      const switched = locale === 'en' ? `Switched to “${title}”, already open on this computer, instead of making a second copy.` : `已切換到本機已開啟的「${title}」，沒有再建立一份。`;
      await browser.ready(`document.querySelector('#bi-builder-schema').value === ${JSON.stringify(ownChoice)} && !document.querySelector("#bi-builder-schema").disabled &&
        document.querySelector('#bi-builder-source-status')?.textContent === ${JSON.stringify(switched)}`, 30_000)
        .catch(async error => { throw new Error('Open existing: ' + await browser.evaluate(`document.querySelector('#bi-builder-source-status')?.textContent`), { cause: error }); });
      assert.equal(await browser.evaluate<number>(`document.querySelector('#bi-builder-schema').options.length`), listedCount);
      // Code review 2026-12-16: 開啟此知識庫 right after the page opened, while the selected knowledge base's binding was still
      // being read, found no copy (that knowledge base was skipped) and made a second one. Every status read is held
      // here until the test lets it go, and the first one of each knowledge base is refused as busy; the page waits
      // for the binding and switches. No knowledge base's status is read twice at the same time.
      await browser.command('Page.enable');
      const { identifier: slowStatus } = await browser.command<{ identifier: string }>('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
        const send = window.fetch;
        window.__statusReads = {};
        window.__statusMost = {};
        window.__statusBusy = new Set();
        window.fetch = async (resource, init) => {
          const body = typeof init?.body === 'string' ? init.body : '';
          const match = body.includes('"action":"status"') && /"vault":"([^"]+)"/.exec(body);
          if (!match) return send(resource, init);
          const vault = match[1];
          window.__statusReads[vault] = (window.__statusReads[vault] ?? 0) + 1;
          window.__statusMost[vault] = Math.max(window.__statusMost[vault] ?? 0, window.__statusReads[vault]);
          try {
            await window.__statusHeld;
            // The first read of each knowledge base is refused as busy, as during a push from 審核 (code review
            // 2026-12-16: a busy answer was kept as "not bound" and 開啟此知識庫 made a second copy again).
            if (!window.__statusBusy.has(vault)) {
              window.__statusBusy.add(vault);
              return new Response(JSON.stringify({ issue: 'busy' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
            }
            return await send(resource, init);
          } finally { window.__statusReads[vault]--; }
        };
        window.__statusHeld = new Promise(resolve => { window.__releaseStatus = resolve; });
      })()` });
      try {
        await reopen();
        // The knowledge base opens at its next stage (its status is not needed for that); back to stage 1 for the form.
        await browser.ready(`document.querySelector('[aria-current=step]') && document.querySelector('[aria-current=step]').id !== 'bi-builder-step-convert'`, 30_000);
        await click(browser, '#bi-builder-step-convert');
        await browser.ready(`document.querySelector('${serviceMode('clone')}')?.checkVisibility()`, 30_000);
        if (!await browser.evaluate<boolean>(`document.querySelector('${serviceMode('clone')}').checked`)) await click(browser, serviceMode('clone'));
        await browser.ready(`[...document.querySelectorAll('${authorPicker} [name=repository] option')].some(option => option.value === ${JSON.stringify(binding.repositoryId)}) &&
          document.querySelector('${authorPicker} [name=repository]:enabled')`, 30_000);
        if (await browser.evaluate<string>(`document.querySelector('${authorPicker} [name=repository]').value`) !== binding.repositoryId) {
          await fill(browser, `${authorPicker} [name=repository]`, binding.repositoryId);
        }
        await browser.ready(`document.querySelector('${authorPicker} [name=service-branch]').options.length > 0 && !document.querySelector('#bi-builder-create-workspace').disabled`, 30_000);
        // The selected knowledge base's status is still being read.
        assert.equal(await browser.evaluate<number>(`Object.values(window.__statusReads).reduce((total, count) => total + count, 0)`) > 0, true);
        await press(browser, '#bi-builder-create-workspace');
        await delay(1000);
        await browser.evaluate('window.__releaseStatus()');
        await browser.ready(`document.querySelector('#bi-builder-schema').value === ${JSON.stringify(ownChoice)} && !document.querySelector("#bi-builder-schema").disabled &&
          document.querySelector('#bi-builder-source-status')?.textContent === ${JSON.stringify(switched)}`, 60_000)
          .catch(async error => { throw new Error('Open existing while loading: ' + await browser.evaluate(`document.querySelector('#bi-builder-source-status')?.textContent`), { cause: error }); });
        assert.equal(await browser.evaluate<number>(`document.querySelector('#bi-builder-schema').options.length`), listedCount);
        assert.deepEqual(await browser.evaluate(`Object.values(window.__statusMost).filter(most => most > 1)`), []);
      } finally {
        await browser.command('Page.removeScriptToEvaluateOnNewDocument', { identifier: slowStatus });
      }
      // Reloaded without the held reads, with the copy just opened selected again as before.
      await reopen();
      if (await browser.evaluate<string>('document.querySelector("#bi-builder-schema").value') !== ownChoice) {
        await fill(browser, '#bi-builder-schema', ownChoice);
      }
      // The knowledge base opens at its next stage, as when it is chosen in the list; back to stage 1 for the form.
      await browser.ready(`document.querySelector('[aria-current=step]') && document.querySelector('[aria-current=step]').id !== 'bi-builder-step-convert'`, 30_000);
      await click(browser, '#bi-builder-step-convert');
      await click(browser, serviceMode('init'));

      const text = locale === 'en' ? ['Live updates', 'Last updated', 'Commit'] : ['即時更新', '上次更新', '提交'];
      await readerBrowser.ready(`${JSON.stringify(text)}.every(text => document.querySelector('#kb-live-sources').innerText.includes(text))`, 15_000).catch(async error => {
        throw new Error('Live source: ' + await readerBrowser.evaluate(`document.querySelector('#kb-live-sources').innerText`) + ' ' + JSON.stringify(await (await readerAPI.get('/api/knowledge/sources/live')).json()), { cause: error });
      });
      // The service branch is at the pushed commit: the subscriber received exactly that commit.
      assert.equal((await (await readerAPI.get('/api/knowledge/sources/live')).json()).subscriptions[0]?.commit, localHead);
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

      // 1.0.63 field check: 發布 on the workbench 審核 page (left menu 審核) said only 「已發布 v…」 and pushed nothing. It
      // now saves, commits and pushes through the same `push-edition` source action as the builder, with the same line.
      const workbenchReview = await submitDraft();
      await browser.command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
      if (await browser.evaluate('document.querySelector("#session-sidebar").hidden')) await click(browser, '#toggle-sidebar');
      await click(browser, '#open-review');
      const reviewEntry = `document.querySelector('[data-feature-focus="review-${workbenchReview}"]')`;
      await browser.evaluate('document.querySelector("#review-bi-history").closest("details").open = true');
      await browser.ready(`${reviewEntry}?.checkVisibility()`, 30_000);
      await browser.evaluate(`${reviewEntry}.click()`);
      const workbenchPublish = '#review-card-workspace [data-bi-review-publish].bi-primary';
      await browser.ready(`document.querySelector('${workbenchPublish}')?.checkVisibility() && !document.querySelector('${workbenchPublish}').disabled`, 60_000);
      await browser.evaluate('window.confirm = () => true');
      await pointerClick(browser, workbenchPublish);
      const workbenchLine = `document.querySelector('#review-card-workspace [data-review-publication] [role=status]')?.textContent ?? ''`;
      await browser.ready(`new RegExp(${JSON.stringify(pushedText)}).test(${workbenchLine})`, 120_000).catch(async error => {
        throw new Error('Workbench publish and push: ' + await browser.evaluate(`document.querySelector('#review-card-workspace .bi-publication')?.innerText`),
          { cause: error });
      });
      const [, workbenchVersion, workbenchCommit] = new RegExp(pushedText).exec(await browser.evaluate<string>(workbenchLine))!;
      assert.ok(Number(workbenchVersion) > Number(pushedVersion));
      assert.equal(await browser.evaluate(`document.querySelector('#review-card-workspace [data-review-publish-retry]').hidden`), true);
      const workbenchHead = await gitText('rev-parse', 'HEAD');
      assert.equal(workbenchHead.slice(0, 7), workbenchCommit);
      assert.equal(await gitText('status', '--porcelain'), '');
      assert.equal(await gitText('log', '-1', '--format=%s'), `Publish v${workbenchVersion} of ${title}`);
      // The push left the working copy in sync with the service branch (was 「ahead 1」 on 1.0.63).
      assert.ok((await gitText('status', '--porcelain=v2', '--branch')).includes('# branch.ab +0 -0'));
      await until(async () => (await (await readerAPI.get('/api/knowledge/sources/live')).json()).subscriptions[0]?.commit === workbenchHead || undefined, 30_000);
      await browser.command('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });

      // 1.2.11 field report: after 發布 in the review workbench and 關閉卡片審核, every builder call (the Git panel's
      // 「重新整理 Git 狀態」 too) said 「目前的應用程式頁面或工作沒有這項操作的權限。」 and the Git line kept the old commit until
      // the page was opened again. The page's grant had lapsed: it lasted 30 minutes from opening, however busy the page.
      // OEP 1.0.65 renews a grant in use, and a call refused for a lapsed grant gets a new grant and runs again. The lapse
      // is simulated here by ending the page's grant; the refresh then shows the commit the workbench pushed.
      await reopen();
      await until(async () => {
        if (await browser.evaluate<boolean>('Boolean(document.querySelector("#kb-source-git-line")?.checkVisibility())')) return true;
        await browser.evaluate('document.querySelector("#bi-builder-step-convert:enabled")?.click()');
        await delay(500);
        return undefined;
      }, 30_000);
      await browser.evaluate(`(() => {
        window.__grants = [];
        const send = window.fetch;
        window.fetch = (resource, init) => {
          const headers = new Headers(init?.headers);
          const token = headers.get('x-oep-plugin');
          if (token && !window.__grants.includes(token)) window.__grants.push(token);
          if (token) window.__headers = Object.fromEntries(headers);
          return send(resource, init);
        };
      })()`);
      await openGitPanel(browser);
      await press(browser, '#kb-git-refresh');
      await browser.ready('!document.querySelector("#kb-git-refresh").disabled', 30_000);
      assert.equal(await browser.evaluate(`(async () => {
        const response = await fetch('/api/applications/oep.kb-sources/runtime/revoke',
          { method: 'POST', headers: { ...window.__headers, 'x-oep-plugin': window.__grants[0] }, body: '{}' });
        return response.status;
      })()`), 200);
      await press(browser, '#kb-git-refresh');
      await browser.ready(`!document.querySelector("#kb-git-refresh").disabled &&
        document.querySelector('#kb-source-git-line').textContent.includes(${JSON.stringify(workbenchCommit)})`, 30_000)
        .catch(async error => { throw new Error('Refresh after a lapsed grant: ' + await browser.evaluate(`JSON.stringify([
          document.querySelector('#kb-source-git-status')?.textContent, document.querySelector('#kb-source-git-line')?.textContent, window.__grants.length])`),
          { cause: error }); });
      assert.equal(await browser.evaluate('document.querySelector("#kb-source-git-status").textContent'), '');
      assert.equal(await browser.evaluate<number>('window.__grants.length'), 2);
      await closePanel(browser);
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
      // A fresh page with no build open, so 「將已審核版本儲存至來源」 saves the knowledge base's newest edition.
      await reopen();
      // The reopened page may still move to the stage of the knowledge base's latest build, so stage 1 is chosen until
      // 建置來源 stays on screen.
      await until(async () => {
        // The Git line, not just 建置來源: since 1.2.10 the section shows 「正在讀取知識庫來源…」 while the status loads.
        if (await browser.evaluate<boolean>('Boolean(document.querySelector("#kb-source-git-line")?.checkVisibility())')) return true;
        await browser.evaluate('document.querySelector("#bi-builder-step-convert:enabled")?.click()');
        await delay(500);
        return undefined;
      }, 30_000).catch(async error => {
        throw new Error('Authoring source: ' + await browser.evaluate(`JSON.stringify({ hidden: document.querySelector('#kb-source-author')?.hidden,
          schema: document.querySelector('#bi-builder-schema').value, status: document.querySelector('#bi-builder-source-status')?.textContent })`), { cause: error });
      });
      await openGitPanel(browser);
      await press(browser, '#kb-git-refresh');
      await press(browser, '#kb-source-save', 60_000);
      await fill(browser, '#kb-source-git [name=commit-message]', 'Publish after UI removal');
      await press(browser, '#kb-git-commit', 60_000);
      await press(browser, '#kb-git-push', 60_000);
      await browser.ready(`document.querySelector('#kb-source-git-status')?.textContent === ${JSON.stringify(completed)}`, 60_000);
      await until(async () => (await (await readerAPI.get('/api/knowledge/sources/live')).json()).subscriptions[0]?.stopped === true || undefined, 15_000);
      await until(async () => host.activeStreams === 0 || undefined, 40_000);
      assert.equal(reader.knowledge.reviewStore.snapshot(liveVault), undefined);

      // 1.2.10 field report: with two local copies of one repository (made before 1.2.10) the notice named only 「X」 and
      // both buttons went to the first copy. The notice now names each copy with its code, as the 知識庫 list does, and
      // switches to the one chosen. The second copy is made through the runtime, since the page no longer makes one.
      if (caseIndex === 1) {
        const template = await browser.evaluate<string>(`[...document.querySelector('#bi-builder-schema').options].find(option => option.value !== ${JSON.stringify(knowledgeBase)})?.value ?? ''`);
        await runtime('bi.create', { title, schema: template, allowModel: false,
          source: { kind: 'service', serviceId: binding.serviceId, repositoryId: binding.repositoryId, branch: 'main', mode: 'clone' } });
        await reopen();
        // The reopened page may still move to the latest build's stage: stage 1 is chosen, and 「使用伺服器上已有的知識庫」
        // chosen again (it reads the lists with both copies), until the copy choice shows.
        const copiesField = `${authorPicker} [name=opened-copy]`;
        await until(async () => {
          if (await browser.evaluate<boolean>(`Boolean(document.querySelector('${copiesField}')?.checkVisibility() &&
            document.querySelector('${copiesField}').options.length === 2)`)) return true;
          await browser.evaluate(`(() => {
            const init = document.querySelector('${serviceMode('init')}:enabled');
            if (!init?.checkVisibility()) return document.querySelector('#bi-builder-step-convert:enabled')?.click();
            if (document.querySelector('${authorPicker} [name=repository]').value === ${JSON.stringify(binding.repositoryId)}) return;
            init.click();
            document.querySelector('${serviceMode('clone')}').click();
          })()`);
          await delay(1500);
          return undefined;
        }, 45_000).catch(async error => { throw new Error('Copies: ' + await browser.evaluate(`document.querySelector('${authorPicker}').innerText`), { cause: error }); });
        assert.equal(await browser.evaluate(`document.querySelector('${authorPicker} [name=repository]').value`), binding.repositoryId);
        const copies = await browser.evaluate<[string, string][]>(`[...document.querySelector('${copiesField}').options].map(option => [option.value, option.label])`);
        const listed = await browser.evaluate<Record<string, string>>(`Object.fromEntries([...document.querySelector('#bi-builder-schema').options].map(option => [option.value, option.label]))`);
        assert.equal(new Set(copies.map(([, label]) => label)).size, 2, JSON.stringify(copies));
        for (const [id, label] of copies) {
          assert.match(label, new RegExp('^' + title + ' · [0-9a-f]{6}$'));
          assert.equal(listed[id], label);
        }
        assert.equal(await browser.evaluate(`document.querySelector('${authorPicker} .kb-service-opened [role=status]').textContent`),
          'This knowledge base is already open on this computer 2 times. Choose the copy to switch to:');
        const [other] = copies.find(([id]) => id !== knowledgeBase)!;
        await fill(browser, copiesField, other);
        await click(browser, `${authorPicker} [data-service-action=switch-opened]`);
        await browser.ready(`document.querySelector('#bi-builder-schema').value === ${JSON.stringify(other)}`, 30_000);
      }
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
    const bytes = readFileSync(resolve(process.env.OEP_KB_SOURCES_TEST_PACKAGE ?? 'dist/plugins/Knowledge-Base-legacy.oepapp'));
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
    // The source fields are at the top of 輸入與轉檔, which the builder opens with.
    await browser.ready(`document.querySelector('${sourceKind}')?.checkVisibility() && !document.querySelector('${sourceKind}').disabled`, 30_000);
    await fill(browser, sourceKind, 'local');
    await press(browser, authorPicker + ' button:first-child');
    await fill(browser, '#bi-builder-title', 'Synthetic conversion knowledge');
    await press(browser, '#bi-builder-create-workspace');
    await browser.ready('document.querySelector("#bi-builder-source-status")?.textContent.includes("Synthetic conversion knowledge")', 60_000);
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

    // 擷取方法 lists the external helpers themselves (owner decision 2026-12-16); with no helper agent set up the entry
    // says where to set one up and cannot be chosen, and the note names where the text goes.
    await click(browser, '#bi-builder-step-ingest');
    await click(browser, '#bi-builder-ingest-settings');
    await browser.ready('document.querySelector("#chat-files #bi-builder-ingest-configuration")?.checkVisibility()');
    assert.deepEqual(await browser.evaluate(`[...document.querySelector('#bi-builder-extractor').options].map(option => [option.value, option.textContent, option.disabled])`),
      [['model', 'Gateway 模型擷取', false], ['assistant', '外部幫手（請先在「智能體」設定 Codex、Claude Code 或 Cursor 助理）', true],
        ['rules', '欄位標籤規則', false]]);
    assert.equal(await browser.evaluate('Boolean(document.querySelector("#bi-builder-ingest-assistant")?.checkVisibility())'), false);
    assert.equal(await browser.evaluate('document.querySelector("#bi-builder-ingest-destination").textContent'),
      '執行擷取、基準測試與「請 AI 幫我修」會把轉換後的文字或相關段落傳送至已設定的 Gateway 模型。');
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

// Owner request 2026-12-09: a collapsible top row, 管理領域 in the domain list, and stage pages for raw data, the
// Markdown files to ingest and a benchmark page without the custom Dashboard. BI Knowledge keeps its own layout.
test('Chromium collapses the top row, manages domains from the list and shows the Knowledge-Base stage pages', { timeout: 360_000 }, async context => {
  const root = dataDirectory();
  const local = join(root, 'folder');
  mkdirSync(local);
  const files = { 'alpha-note.txt': 'Synthetic alpha note.\nThe synthetic pump runs at 4 bar.\n',
    'beta-note.txt': 'Synthetic beta note.\nThe synthetic valve opens at 2 bar.\n',
    'gamma-note.txt': 'Synthetic gamma note.\nThe synthetic gauge reads 6 mm.\n' };
  // The raw files come from their own folder, typed into 資料夾路徑; the knowledge base itself lives in `local`.
  const raw = join(root, 'raw');
  mkdirSync(raw);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(raw, name), text);
  const writer = await launch(join(root, 'writer'), local);
  context.after(() => writer.close());
  const api = await webAPI(writer.app.pairURL());
  for (const [path, id] of [[process.env.OEP_KB_SOURCES_TEST_PACKAGE ?? 'dist/plugins/Knowledge-Base-legacy.oepapp', 'oep.kb-sources'],
    ['dist/plugins/BI-Knowledge-legacy.oepapp', 'oep.bi-knowledge']]) {
    const inspected = await api.bytes('/api/plugins/preview', id + '.oepplugin', Uint8Array.from(readFileSync(resolve(path))));
    assert.equal(inspected.status, 200, await inspected.clone().text());
    const installed = await api.post('/api/plugins/install', { token: (await inspected.json()).token, consent: true });
    assert.equal(installed.status, 200, await installed.clone().text());
  }
  const shots = process.env.OEP_KB_STAGE_SCREENSHOTS;
  const browser = await chromium(join(root, 'chromium'));
  context.after(() => browser.close());
  async function screenshot(name: string, scroll?: string) {
    if (!shots) return;
    mkdirSync(shots, { recursive: true });
    // Wide screens keep the command bar on top, so a stage page is shown from the top of the page; on a phone the
    // page scrolls to the named element.
    await browser.evaluate(scroll ? `document.querySelector(${JSON.stringify(scroll)}).scrollIntoView({ block: 'start' })` : 'scrollTo(0, 0)');
    await delay(300);
    const { data } = await browser.command<{ data: string }>('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(shots, name + '.png'), Buffer.from(data, 'base64'));
  }
  // After a reload the app restores its last view by itself, so each step is taken only while it is still needed.
  const openBuilder = (page = entry) => openBuilderPage(browser, page);
  await browser.command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await browser.command('Page.navigate', { url: writer.app.pairURL() });
  await openKnowledge(browser);
  await selectLocale(browser, 'zh-TW');
  await click(browser, '#knowledge-tab-build');
  await click(browser, entry);
  await browser.ready(`document.querySelector('${sourceKind}')?.checkVisibility() && !document.querySelector('#bi-builder-schema').disabled`, 30_000);

  // The top block collapses to the stage row alone (owner request 2026-12-15) with a keyboard toggle that reports its
  // state and names the chosen options in its title, and stays collapsed after a reload; expanding it is remembered too.
  const toggle = '#bi-builder-top-toggle';
  const topState = () => browser.evaluate<{ expanded: string; labels: boolean[]; header: boolean; tabs: boolean; stages: boolean;
    inStages: boolean; summary: string | null; controls: string }>(`(() => {
    const control = document.querySelector('${toggle}');
    const collapsed = control.getAttribute('aria-expanded') === 'false';
    return {
      expanded: control.getAttribute('aria-expanded'),
      labels: [...document.querySelectorAll('#bi-builder-top-choices > label')].map(label => label.checkVisibility()),
      header: document.querySelector('#bi-builder-header').checkVisibility(),
      tabs: document.querySelector('#bi-builder-tab-row').checkVisibility(),
      stages: document.querySelector('#bi-builder-steps').checkVisibility(),
      inStages: Boolean(control.closest('.bi-build-bar')),
      summary: collapsed ? control.title : null,
      controls: control.getAttribute('aria-controls'),
    };
  })()`);
  const expanded = await topState();
  assert.deepEqual([expanded.expanded, expanded.labels, expanded.header, expanded.tabs, expanded.stages, expanded.inStages, expanded.summary],
    ['true', [true, true, true], true, true, true, false, null]);
  assert.equal(await browser.evaluate(`document.querySelector('${toggle}').getAttribute('aria-controls').split(' ')
    .every(id => document.getElementById(id))`), true, expanded.controls);
  assert.equal(await browser.evaluate(`document.querySelector('${toggle}').getAttribute('aria-label')`), '收合頁首，只留階段列');
  await screenshot('top-row-expanded-1440');
  await press(browser, toggle);
  await browser.ready(`document.querySelector('${toggle}').getAttribute('aria-expanded') === 'false'`);
  assert.deepEqual(await topState(), { ...expanded, expanded: 'false', labels: [false, false, false], header: false, tabs: false,
    inStages: true, summary: '本機資料夾 · 文件筆記 · 全部領域' });
  assert.equal(await browser.evaluate(`document.activeElement === document.querySelector('${toggle}')`), true);
  await screenshot('top-row-collapsed-1440');
  await browser.command('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
  await screenshot('top-row-collapsed-390');
  assert.equal(await browser.evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
  await press(browser, toggle);
  await browser.ready(`document.querySelector('${sourceKind}').checkVisibility()`);
  await screenshot('top-row-expanded-390');
  await press(browser, toggle);
  await browser.ready(`document.querySelector('${toggle}').getAttribute('aria-expanded') === 'false'`);
  await browser.command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  // After a reload the row is still collapsed; expanding it is remembered too.
  await browser.command('Page.reload', {});
  await openBuilder();
  assert.equal((await topState()).expanded, 'false');
  await press(browser, toggle);
  await browser.ready(`document.querySelector('${sourceKind}').checkVisibility()`);
  await browser.command('Page.reload', {});
  await openBuilder();
  assert.deepEqual((await topState()).labels, [true, true, true]);

  // Create a local knowledge base in stage 1, where the source fields now are. The top block is collapsed meanwhile, and
  // the toggle's title then names the new knowledge base.
  await fill(browser, sourceKind, 'local');
  await press(browser, toggle);
  await browser.ready(`document.querySelector('${toggle}').getAttribute('aria-expanded') === 'false'`);
  await press(browser, authorPicker + ' button:first-child');
  await fill(browser, '#bi-builder-title', 'Synthetic stage knowledge');
  await press(browser, '#bi-builder-create-workspace');
  await browser.ready('document.querySelector("#bi-builder-source-status")?.textContent.includes("Synthetic stage knowledge")', 60_000)
    .catch(async error => { throw new Error('Create status: ' + await browser.evaluate('document.querySelector("#bi-builder-source-status")?.textContent'), { cause: error }); });
  assert.equal((await topState()).summary, '本機資料夾 · Synthetic stage knowledge · 全部領域');
  await press(browser, toggle);
  await browser.ready(`document.querySelector('${sourceKind}').checkVisibility()`);

  // 「管理領域…」 is the last item of the domain list. It opens the domain manager and the list keeps its domain.
  const domains = '#bi-builder-domain-scope';
  assert.deepEqual(await browser.evaluate(`[...document.querySelector('${domains}').options].at(-1).textContent`), '管理領域…');
  assert.equal(await browser.evaluate(`document.querySelector('#bi-builder-domains-settings')?.checkVisibility() ?? false`), false);
  const scopeBefore = await browser.evaluate<string>(`document.querySelector('${domains}').value`);
  await fill(browser, domains, '#manage-domains');
  await browser.ready('document.querySelector("#chat-files #bi-builder-domains-configuration")?.checkVisibility()');
  assert.equal(await browser.evaluate(`document.querySelector('${domains}').value`), scopeBefore);
  assert.equal(await browser.evaluate(`Object.keys(localStorage).filter(key => key.startsWith('oep.kb-sources.domainScope.'))
    .some(key => localStorage.getItem(key) === '#manage-domains')`), false);
  await screenshot('manage-domains-1440');
  await closePreview(browser);
  // With the list closed, ArrowDown, ArrowRight, PageDown and End stop at the last domain instead of opening the manager.
  const managerOpen = () => browser.evaluate<boolean>('document.querySelector("#chat-files #bi-builder-domains-configuration")?.checkVisibility() ?? false');
  const domainKey = async (key: string, windowsVirtualKeyCode: number) => {
    await browser.ready(`!document.querySelector('${domains}').disabled`);
    await browser.evaluate(`document.querySelector('${domains}').focus()`);
    await browser.command('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code: key, windowsVirtualKeyCode });
    await browser.command('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode });
    await delay(300);
  };
  const lastDomain = await browser.evaluate<string>(`[...document.querySelector('${domains}').options].at(-2).value`);
  assert.notEqual(lastDomain, '');
  await domainKey('End', 35);
  await browser.ready(`document.querySelector('${domains}').value === ${JSON.stringify(lastDomain)}`);
  assert.equal(await managerOpen(), false);
  for (const [key, code] of [['ArrowDown', 40], ['ArrowRight', 39], ['PageDown', 34], ['End', 35]] as const) {
    await domainKey(key, code);
    assert.equal(await browser.evaluate(`document.querySelector('${domains}').value`), lastDomain, key);
    assert.equal(await managerOpen(), false, key);
  }
  await browser.ready(`!document.querySelector('${domains}').disabled`);
  await fill(browser, domains, '');
  await browser.ready(`document.querySelector('${domains}').value === '' && !document.querySelector('${domains}').disabled`);

  // Stage 1: import a folder of three synthetic files, then 「檢視原始資料」 lists them and shows one read-only.
  await fill(browser, '#bi-builder-folder-path', raw);
  await press(browser, '#bi-builder-use-folder-path');
  await browser.ready('document.querySelector("#bi-builder-picked-sources")?.checkVisibility()');
  await press(browser, '#bi-builder-run');
  await browser.ready('document.querySelector("#bi-builder-batch-status")?.textContent === "已轉檔 3 · 略過 0 · 失敗 0"', 120_000);
  await screenshot('stage-1-convert-1440');
  await press(browser, '#bi-builder-raw-sources');
  await browser.ready('document.querySelectorAll("#chat-files #bi-builder-raw-list button").length === 3', 30_000);
  assert.deepEqual((await browser.evaluate<string[]>(`[...document.querySelectorAll('#bi-builder-raw-list button')].map(item => item.textContent)`))
    .map(text => text.split(' · ')[0]).sort(), Object.keys(files).sort());
  await browser.evaluate(`[...document.querySelectorAll('#bi-builder-raw-list button')].find(item => item.textContent.startsWith('beta-note.txt')).click()`);
  await browser.ready(`document.querySelector('#bi-builder-raw-view pre')?.textContent === ${JSON.stringify(files['beta-note.txt'])}`, 30_000);
  assert.equal(await browser.evaluate(`document.querySelector('#bi-builder-raw-list button[aria-pressed=true]').textContent.startsWith('beta-note.txt')`), true);
  assert.equal(await browser.evaluate(`document.querySelectorAll('#bi-builder-raw-view :is(input, textarea, [contenteditable=true])').length`), 0);
  await screenshot('stage-1-raw-data-1440');
  await closePreview(browser);

  // Stage 2: the converted Markdown files, all checked; ingest sends exactly the checked ones.
  await click(browser, '#bi-builder-step-ingest');
  await browser.ready('document.querySelectorAll("#bi-builder-ingest-file-list input").length === 3', 30_000);
  // Each row is named by its converted Markdown file, with the file it came from below.
  const fileRows = () => browser.evaluate<{ name: string; origin: string; id: string; checked: boolean }[]>(`[...document.querySelectorAll('#bi-builder-ingest-file-list li')]
    .map(row => ({ name: row.querySelector('[data-ingest-name]').textContent, origin: row.querySelector('[data-ingest-origin]').textContent,
      id: row.querySelector('input').dataset.ingestSource, checked: row.querySelector('input').checked }))`);
  assert.deepEqual((await fileRows()).map(({ name, origin, checked }) => [name, origin, checked]).sort(),
    Object.keys(files).sort().map(name => [name.replace(/\.txt$/, '.md'), '來源：' + name, true]));
  assert.equal(await browser.evaluate(`document.querySelector('#bi-builder-ingest-file-list input[aria-label]').getAttribute('aria-label').startsWith('擷取「')`), true);
  assert.equal(await browser.evaluate('document.querySelector("#bi-builder-ingest-file-note").textContent'),
    '「自動執行」一律擷取全部檔案。未勾選的檔案仍保留轉檔結果，只是不加入這次建置。');
  assert.equal(await browser.evaluate('document.querySelector("#bi-builder-ingest-file-count").textContent'), '已選 3／3 個檔案');
  await press(browser, '#bi-builder-ingest-select-none');
  await browser.ready('document.querySelector("#bi-builder-ingest-selected").disabled && document.querySelector("#bi-builder-ingest-file-count").textContent === "已選 0／3 個檔案"');
  await press(browser, '#bi-builder-ingest-select-all');
  await browser.ready('document.querySelector("#bi-builder-ingest-file-count").textContent === "已選 3／3 個檔案"');
  // Each file can be viewed as Markdown.
  const rows = await fileRows();
  const gamma = rows.find(({ name }) => name === 'gamma-note.md')!;
  await browser.evaluate(`[...document.querySelectorAll('#bi-builder-ingest-file-list li')].find(row => row.querySelector('[data-ingest-name]').textContent === 'gamma-note.md').querySelector('button').click()`);
  await browser.ready(`document.querySelector('#chat-files [data-markdown-view=${JSON.stringify(gamma.id)}]')?.textContent.includes('The synthetic gauge reads 6 mm.')`, 30_000);
  assert.equal(await browser.evaluate(`[...document.querySelectorAll('#panel-tabs [role=tab]')].some(tab => tab.textContent.includes('gamma-note.md'))`), true);
  await screenshot('stage-2-markdown-1440');
  await closePreview(browser);
  await browser.evaluate(`document.querySelector('#bi-builder-ingest-file-list input[data-ingest-source=${JSON.stringify(gamma.id)}]').click()`);
  await browser.ready('document.querySelector("#bi-builder-ingest-file-count").textContent === "已選 2／3 個檔案"');
  await screenshot('stage-2-ingest-1440');
  await browser.evaluate(`(() => {
    window.__resumes = [];
    const send = window.fetch;
    window.fetch = (resource, init) => {
      try {
        const body = JSON.parse(init?.body ?? 'null');
        if (body?.method === 'bi.resume') window.__resumes.push(body.params);
      } catch { /* Not a JSON request. */ }
      return send(resource, init);
    };
  })()`);
  await press(browser, '#bi-builder-ingest-selected');
  await browser.ready('window.__resumes.length === 1');
  const sent = await browser.evaluate<{ id: string; sources: string[] }>('window.__resumes[0]');
  assert.deepEqual([...sent.sources].sort(), rows.filter(({ id }) => id !== gamma.id).map(({ id }) => id).sort());
  const page = await api.get(`/api/plugins/oep.kb-sources/pages/oep.kb-sources.build/${verifyPackage(readFileSync(resolve(process.env.OEP_KB_SOURCES_TEST_PACKAGE ?? 'dist/plugins/Knowledge-Base-legacy.oepapp'))).digest}`);
  const grant = (await page.json()).token;
  const status = async () => (await (await api.post('/api/plugins/oep.kb-sources/runtime', { method: 'bi.status', params: { id: sent.id } },
    undefined, { 'x-oep-plugin': grant })).json()) as { state: string; ingestSources?: { id: string; ref: string }[] };
  const ingested = await until(async () => {
    const value = await status();
    return ['converting', 'extracting', 'validating'].includes(value.state) ? undefined : value;
  }, 120_000);
  assert.deepEqual(ingested.ingestSources?.map(({ ref }) => ref).sort(), ['alpha-note.txt', 'beta-note.txt']);
  // The unchecked file gave no candidates: none of them quotes its text.
  const candidates = JSON.stringify((ingested as { candidates?: unknown[] }).candidates ?? []);
  assert.equal(/gauge|6 mm/.test(candidates), false, candidates);
  // `sources` must hold 1 to 2,000 run IDs.
  for (const sources of [[], Array.from({ length: 2001 }, (_, index) => 'synthetic-run-' + index)]) {
    const refused = await api.post('/api/plugins/oep.kb-sources/runtime', { method: 'bi.resume', params: { id: sent.id, sources } },
      undefined, { 'x-oep-plugin': grant });
    assert.equal(refused.status, 400, await refused.clone().text());
    assert.equal((await refused.json()).errorDetail.code, 'plugin-runtime-input');
  }
  // The page has caught up with the finished run before it moves to the next stage.
  await browser.ready('!document.querySelector("#bi-builder-auto").disabled && document.querySelector("#bi-builder-progress").hasAttribute("value")', 30_000);

  // Stage 3: the question list and its results stay; the Dashboard preview and its settings are gone from this page.
  await click(browser, '#bi-builder-step-testing');
  await browser.ready('document.querySelector("#bi-builder-testing-panel")?.checkVisibility() && document.querySelector("#bi-builder-verify-questions")?.checkVisibility()');
  assert.deepEqual(await browser.evaluate(`['#bi-builder-verify-dashboard', '#bi-builder-verify-dashboard-settings']
    .map(selector => document.querySelector(selector)?.isConnected ?? false)`), [false, false]);
  assert.equal(await browser.evaluate('document.querySelector("#bi-builder-testing-settings").checkVisibility()'), true);
  await screenshot('stage-3-testing-1440');
  // Stages 4 and 5 open the review and publish pages.
  await click(browser, '#bi-builder-step-review');
  await browser.ready('document.querySelector("#bi-builder-review-panel")?.checkVisibility()');
  assert.equal(await browser.evaluate('document.querySelector("#bi-builder-review-dashboard-settings").checkVisibility()'), true);
  await screenshot('stage-4-review-1440');
  await click(browser, '#bi-builder-step-publish');
  await browser.ready('document.querySelector("#bi-builder-publish-panel")?.checkVisibility()');
  await screenshot('stage-5-publish-1440');

  // The same stage pages at phone width.
  await browser.command('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
  for (const [stage, name] of [['convert', 'stage-1-convert-390'], ['ingest', 'stage-2-ingest-390'], ['testing', 'stage-3-testing-390'],
    ['review', 'stage-4-review-390'], ['publish', 'stage-5-publish-390']]) {
    await click(browser, '#bi-builder-step-' + stage);
    await browser.ready(`document.querySelector('#bi-builder-${stage}-panel')?.checkVisibility()`);
    assert.equal(await browser.evaluate('document.documentElement.scrollWidth <= innerWidth'), true, stage);
    await screenshot(name, `#bi-builder-${stage}-panel`);
  }
  await press(browser, '#bi-builder-step-convert');
  await press(browser, '#bi-builder-raw-sources');
  await browser.ready('document.querySelector("#chat-files #bi-builder-raw-view pre")?.checkVisibility()', 30_000);
  await screenshot('stage-1-raw-data-390');
  await closePreview(browser);
  await browser.command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

  // Stage 5 only opens the publish page, even with a review that can be published; its own 「發布」 button publishes.
  const runtime = async <T>(method: string, params: object) => {
    const response = await api.post('/api/plugins/oep.kb-sources/runtime', { method, params }, undefined, { 'x-oep-plugin': grant });
    assert.equal(response.status, 200, method + ': ' + await response.clone().text());
    return await response.json() as T;
  };
  // The synthetic Gateway is offline here, so the build gets an approved synthetic review the way the BI contract test
  // gives one: staged in the review store and recorded on the run.
  const { vault } = await runtime<{ vault: string }>('bi.status', { id: sent.id });
  const reviewStore = writer.knowledge.reviewStore;
  const reviewId = 'synthetic-stage-five-review';
  const note = 'Synthetic alpha note.';
  const { schema } = reviewStore.reviewBase(vault);
  const fields = schema.document.fields as string[];
  reviewStore.stage(reviewId, { vault: { id: vault, kind: 'bi', title: 'Synthetic stage knowledge' }, schema: schema.sha256,
    cards: [{ id: 'reading', type: 'record', key: 'reading', title: 'Synthetic reading', version: '1',
      fields: Object.fromEntries(fields.map(name => [name, note])) }],
    relationships: [], sources: [{ id: 'source', ref: 'alpha-note.md', original: note, markdown: note }],
    evidence: [{ sourceId: 'source', cardId: 'reading', field: fields[0], start: 0, end: note.length }] });
  const runs = new DatabaseSync(join(root, 'writer', 'kb-sources-documents.sqlite'));
  try {
    runs.prepare("UPDATE runs SET status=json_set(status,'$.stage','ingest','$.state','awaiting-review','$.reviewId',?) WHERE id=?")
      .run(reviewId, sent.id);
  } finally { runs.close(); }
  reviewStore.decideReview(reviewId, 0, 'approved');
  const attached = await runtime<{ reviewId?: string; state: string }>('bi.status', { id: sent.id });
  assert.equal(attached.reviewId, reviewId, JSON.stringify(attached));
  const knowledgeBase = await browser.evaluate<string>('document.querySelector("#bi-builder-schema").value');
  await browser.command('Page.reload', {});
  await openBuilder();
  if (await browser.evaluate<string>('document.querySelector("#bi-builder-schema").value') !== knowledgeBase) {
    await fill(browser, '#bi-builder-schema', knowledgeBase);
  }
  // Open the two-file build from 執行紀錄, so it is the current build again.
  await browser.ready('[...document.querySelectorAll("#bi-builder-history button")].some(item => item.textContent === "資料夾批次（2 個來源）")', 30_000)
    .catch(async error => { throw new Error('History: ' + await browser.evaluate<string>(`JSON.stringify([...document.querySelectorAll('#bi-builder-history li')].map(item => item.textContent))`)
      + ' catalog: ' + JSON.stringify((await (await api.post('/api/plugins/oep.kb-sources/runtime', { method: 'bi.catalog', params: {} }, undefined, { 'x-oep-plugin': grant })).json())
        .runs.map(({ id, state, batchCount, reviewId: review, vault: runVault }: Record<string, unknown>) => ({ id, state, batchCount, review, same: runVault === vault, sent: id === sent.id }))), { cause: error }); });
  await browser.evaluate('[...document.querySelectorAll("#bi-builder-history button")].find(item => item.textContent === "資料夾批次（2 個來源）").click()');
  await click(browser, '#bi-builder-step-testing');
  // The review is the current build's and can be published: the publish actions are shown and enabled.
  await browser.ready('!document.querySelector("#bi-builder-review-next-actions").hidden && !document.querySelector("#bi-builder-publish-review").disabled', 30_000)
    .catch(async error => { throw new Error('Publish state: ' + await browser.evaluate<string>(`JSON.stringify({ reason: document.querySelector('#bi-builder-publish-reason')?.textContent,
      next: document.querySelector('#bi-builder-review-next-actions').hidden, stage: document.querySelector('#bi-builder-step-publish').textContent })`), { cause: error }); });
  await browser.evaluate(`(() => {
    window.__publishes = 0;
    const send = window.fetch;
    window.fetch = (resource, init) => {
      if (/"action":"publish"/.test(typeof init?.body === 'string' ? init.body : '')) window.__publishes++;
      return send(resource, init);
    };
  })()`);
  await press(browser, '#bi-builder-step-publish');
  await browser.ready('document.querySelector("#bi-builder-publish-panel")?.checkVisibility()');
  await click(browser, '#bi-builder-step-testing');
  await click(browser, '#bi-builder-step-publish');
  await browser.ready('document.querySelector("#bi-builder-publish-panel")?.checkVisibility()');
  await delay(1_000);
  assert.equal(await browser.evaluate('window.__publishes'), 0);
  assert.ok(!reviewStore.reviewStatus(reviewId)?.publication);
  assert.equal(await browser.evaluate('document.querySelector("#bi-builder-publish-review").checkVisibility() && !document.querySelector("#bi-builder-publish-review").disabled'), true,
    await browser.evaluate<string>(`JSON.stringify((() => { const b = document.querySelector('#bi-builder-publish-review'); const n = document.querySelector('#bi-builder-review-next-actions');
      return { hidden: b.hidden, disabled: b.disabled, inPublish: document.querySelector('#bi-builder-publish-panel').contains(b), nextHidden: n?.hidden,
        reason: document.querySelector('#bi-builder-publish-reason')?.textContent, panelVisible: document.querySelector('#bi-builder-publish-panel').checkVisibility() }; })())`));

  // 「檢視原始資料」 says when a text file was cut: the adapter returns at most 164,000 bytes of a text original. The file
  // is over that limit but converts to less (its blank lines are dropped), so it converts and is listed.
  const large = join(root, 'synthetic-large-note.txt');
  const line = 'Synthetic long reading line for the raw-data view.' + String.fromCharCode(10);
  writeFileSync(large, line.repeat(Math.ceil(120_000 / line.length)) + String.fromCharCode(10).repeat(60_000));
  await click(browser, '#bi-builder-step-convert');
  await selectFile(browser, '#bi-builder-file', large);
  await press(browser, '#bi-builder-run');
  const largeRun = await until(async () => (await (await api.post('/api/plugins/oep.kb-sources/runtime', { method: 'bi.catalog', params: {} }, undefined,
    { 'x-oep-plugin': grant })).json()).runs.find(({ source, state, conversion }: { source: { ref: string }; state: string; conversion?: unknown }) =>
    source.ref === 'synthetic-large-note.txt' && conversion && !['queued', 'converting'].includes(state)) as { id: string } | undefined, 120_000)
    .catch(async error => { throw new Error('Large file: ' + JSON.stringify((await (await api.post('/api/plugins/oep.kb-sources/runtime', { method: 'bi.catalog', params: {} },
      undefined, { 'x-oep-plugin': grant })).json()).runs.map(({ source, state, issue, conversion }: Record<string, unknown>) => ({ ref: (source as { ref: string }).ref, state, issue, conversion: Boolean(conversion) })))
      + ' page: ' + await browser.evaluate<string>('document.querySelector("#bi-builder-status, #bi-builder-convert-panel [role=status]")?.textContent ?? ""'), { cause: error }); });
  // The adapter finishes the conversion before the page hears of it: the page polls the run every 400 ms, and
  // 「檢視原始資料」 lists the files the page knows when it opens. Wait until the page shows the converted file (stage 2
  // lists it), so the panel is opened from the page's real state, not from the adapter's.
  await browser.ready(`Boolean(document.querySelector('#bi-builder-ingest-file-list input[data-ingest-source=${JSON.stringify(largeRun.id)}]'))`, 30_000);
  await press(browser, '#bi-builder-raw-sources');
  await browser.ready('[...document.querySelectorAll("#chat-files #bi-builder-raw-list button")].some(item => item.textContent.startsWith("synthetic-large-note.txt"))', 30_000);
  await browser.evaluate(`[...document.querySelectorAll('#bi-builder-raw-list button')].find(item => item.textContent.startsWith('synthetic-large-note.txt')).click()`);
  await browser.ready('document.querySelector("#bi-builder-raw-view pre")?.textContent.length === 164000', 30_000);
  assert.equal(await browser.evaluate('document.querySelector("#bi-builder-raw-view .kb-raw-truncated")?.textContent'), '檔案很大，只顯示開頭的 164000 個字元。');
  await closePreview(browser);

  // The shared original viewer: BI Knowledge's comparison shows the text as the adapter returns it (no 200,000-character
  // cap, no note) and replaces it with the error on failure; the Knowledge-Base raw-data view caps it, says so, and
  // keeps what it shows above the error.
  assert.deepEqual(await browser.evaluate(`(async () => {
    const module = await import(new URL('bi-convert.js', [...document.scripts].find(script => script.type === 'module').src));
    const run = { id: 'synthetic-run', source: {} };
    const api = data => ({ call: async () => data });
    const panel = () => ({ body: document.createElement('div'), signal: new AbortController().signal });
    const long = 'a'.repeat(250000);
    const compared = panel();
    await module.showConversionComparison(api({ markdown: 'Synthetic.', sourceText: long, projected: false }), compared, run);
    const failing = panel();
    await module.showConversionComparison(api({ markdown: 'Synthetic.', projected: false, get sourceText() { throw new Error('synthetic'); } }), failing, run);
    const failedView = failing.body.querySelector('[data-bi-convert-compare] section div');
    const raw = document.createElement('div');
    await module.showOriginalSource(api({ sourceText: long, projected: false }), raw, run, new AbortController().signal);
    const cut = document.createElement('div');
    await module.showOriginalSource(api({ sourceText: 'b'.repeat(1000), sourceTruncated: true, projected: false }), cut, run, new AbortController().signal);
    const broken = document.createElement('div');
    broken.append(document.createElement('h4'));
    await module.showOriginalSource(api({ projected: false, get sourceText() { throw new Error('synthetic'); } }), broken, run, new AbortController().signal);
    return {
      comparison: [compared.body.querySelector('pre').textContent.length, Boolean(compared.body.querySelector('.kb-raw-truncated'))],
      comparisonError: [failedView.childElementCount, failedView.textContent.length > 0],
      raw: [raw.querySelector('pre').textContent.length, raw.querySelector('.kb-raw-truncated')?.textContent],
      cut: [cut.querySelector('pre').textContent.length, cut.querySelector('.kb-raw-truncated')?.textContent],
      rawError: [broken.firstElementChild.tagName, broken.lastElementChild.tagName, broken.childElementCount],
    };
  })()`), { comparison: [250000, false], comparisonError: [0, true],
    raw: [200000, '檔案很大，只顯示開頭的 200000 個字元。'], cut: [1000, '檔案很大，只顯示開頭的 1000 個字元。'], rawError: ['H4', 'P', 2] });

  // The line under 發布 after publishing (owner decision 2026-12-14), driven by a scripted source API: each failure of the
  // automatic save, commit and push gets its own message; 「重試推送」 is offered only where retrying can help and repeats
  // the call (the adapter continues from the failed step); a plain Git source gets the hint and is never pushed; a folder
  // source shows nothing.
  assert.deepEqual(await browser.evaluate(`(async () => {
    const module = await import(new URL('knowledge-sources.js', [...document.scripts].find(script => script.type === 'module').src));
    const git = commit => ({ branch: 'main', commit, worktree: 'synthetic', dirty: false, merging: false, branches: ['main'], files: [], remote: 'https://kb.example.invalid' });
    const settle = () => new Promise(resolve => setTimeout(resolve, 50));
    async function scenario(kind, replies) {
      const calls = [];
      const status = { binding: { kind, sourceId: 'synthetic-' + kind, name: 'Synthetic', ...(kind === 'local' && { path: 'C:/synthetic' }) },
        revision: 'rev-1', git: kind === 'local' ? undefined : git('a'.repeat(40)) };
      const api = { call: async (method, params) => {
        calls.push(params.action + (params.version ? ':' + params.version : ''));
        return params.action === 'status' ? status : replies.shift()();
      } };
      const author = module.bindSourceAuthor(api, new AbortController().signal);
      document.body.append(author.panel, author.publication);
      author.update('kb-src-synthetic', 'rev-1');
      await settle();
      const text = () => author.publication.querySelector('[role=status]').textContent;
      const retry = author.publication.querySelector('#kb-source-publish-retry');
      const state = () => ({ text: text(), retry: !retry.hidden, shown: !author.publication.hidden });
      const steps = [];
      for (let version = 1; replies.length; version++) {
        await author.published('kb-src-synthetic', 'rev-' + version, version);
        steps.push(state());
        while (!retry.hidden && replies.length && replies[0].retry) {
          retry.click();
          await settle();
          steps.push(state());
        }
      }
      if (!replies.length && !steps.length) {
        await author.published('kb-src-synthetic', 'rev-1', 1);
        steps.push(state());
      }
      author.panel.remove();
      author.publication.remove();
      return { steps, calls: calls.filter(call => call !== 'status') };
    }
    const failed = (issue, publishStep, extra = {}) => () => ({ issue, publishStep, branch: 'main', ...extra });
    const pushed = commit => Object.assign(() => ({ binding: { kind: 'service', sourceId: 'synthetic-service' }, revision: 'rev-1', git: git(commit),
      published: { branch: 'main', commit, committed: false } }), { retry: true });
    return {
      service: await scenario('service', [failed('service-auth', 'push', { committed: 'b'.repeat(40) }), pushed('b'.repeat(40)),
        failed('git-diverged', 'push'), failed('git-dirty', 'save'), failed('git-merging', 'check'), failed('git-detached', 'check'),
        failed('git-offline', 'push'), failed('git-attachments-changed', 'push')]),
      git: await scenario('git', []),
      local: await scenario('local', []),
    };
  })()`), {
    service: {
      steps: [
        { text: '已發布 v1，但推送至知識庫伺服器失敗：知識庫服務的登入已結束。請按「以市集帳號重新登入」繼續更新。 連線恢復或重新登入後，請按「重試推送」。\n本機已提交（bbbbbbb），重試時不會再提交一次。', retry: true, shown: true },
        { text: '已發布 v1，已推送至知識庫伺服器（分支 main，提交 bbbbbbb）。', retry: false, shown: true },
        { text: '已發布 v2，但尚未推送：知識庫伺服器上的分支 main 已有別人推送的新提交。本機的提交已保留，沒有覆蓋伺服器上的內容。請在「建置來源」先按「拉取」（若顯示兩邊都有新提交，改按「合併遠端分支」再「提交」），然後按「推送」。', retry: false, shown: true },
        { text: '已發布 v3，但沒有自動推送：知識庫的工作副本還有其他尚未提交的變更，OEP 不會把它們一起提交。請在「建置來源」檢查這些變更，再用「將已審核版本儲存至來源」、「提交」和「推送」手動完成。', retry: false, shown: true },
        { text: '已發布 v4，但沒有自動推送：知識庫的工作副本正在合併中。請在「建置來源」先完成合併（提交）或按「中止合併」，再手動儲存、提交並推送。', retry: false, shown: true },
        { text: '已發布 v5，但沒有自動推送：知識庫的工作副本目前不在任何分支上。請在「建置來源」切換到分支，再手動儲存、提交並推送。', retry: false, shown: true },
        { text: '已發布 v6，但推送至知識庫伺服器失敗：Git 無法連線至遠端。 連線恢復或重新登入後，請按「重試推送」。', retry: true, shown: true },
        { text: '已發布 v7 並推送至知識庫伺服器（分支 main），但附件尚未推送：伺服器上的附件同時被別人更新。請按「重試推送」加入你的附件。', retry: true, shown: true },
      ],
      calls: ['push-edition:1', 'push-edition:1', 'push-edition:2', 'push-edition:3', 'push-edition:4', 'push-edition:5', 'push-edition:6', 'push-edition:7'],
    },
    git: { steps: [{ text: '已發布 v1。這個版本還沒有推送到 Git 儲存庫：請在「建置來源」按「將已審核版本儲存至來源」、「提交」和「推送」。', retry: false, shown: true }], calls: [] },
    local: { steps: [{ text: '', retry: false, shown: false }], calls: [] },
  });

  // Review follow-up: a working copy that is not on a branch still shows 建置來源 (its status names the detached HEAD),
  // switching to a branch stays available while pulling and pushing are not, and 發布 explains how to go on.
  assert.deepEqual(await browser.evaluate(`(async () => {
    const module = await import(new URL('knowledge-sources.js', [...document.scripts].find(script => script.type === 'module').src));
    const settle = () => new Promise(resolve => setTimeout(resolve, 50));
    const calls = [];
    const api = { call: async (method, params) => {
      calls.push(params.action);
      if (params.action === 'push-edition') return { issue: 'git-detached', publishStep: 'check' };
      return { binding: { kind: 'service', sourceId: 'synthetic-detached', name: 'Synthetic' }, revision: 'rev-1',
        git: { detached: true, commit: 'c'.repeat(40), worktree: 'synthetic', dirty: false, merging: false, branches: ['main'], files: [],
          remote: 'https://kb.example.invalid' } };
    } };
    const author = module.bindSourceAuthor(api, new AbortController().signal);
    document.body.append(author.panel, author.publication);
    author.update('kb-src-detached', 'rev-1');
    await settle();
    await author.published('kb-src-detached', 'rev-1', 1);
    await settle();
    const result = {
      panel: !author.panel.hidden,
      details: author.panel.querySelector('#kb-source-git p').textContent,
      swap: !author.panel.querySelector('#kb-git-swap').disabled,
      pull: author.panel.querySelector('#kb-git-pull').disabled,
      push: author.panel.querySelector('#kb-git-push').disabled,
      feedback: author.panel.lastElementChild.textContent,
      publication: author.publication.querySelector('[role=status]').textContent,
      retry: !author.publication.querySelector('#kb-source-publish-retry').hidden,
      calls,
    };
    author.panel.remove();
    author.publication.remove();
    return result;
  })()`), {
    panel: true, details: '未在任何分支上（detached HEAD） cccccccccccc · 工作樹乾淨', swap: true, pull: true, push: true, feedback: '',
    publication: '已發布 v1，但沒有自動推送：知識庫的工作副本目前不在任何分支上。請在「建置來源」切換到分支，再手動儲存、提交並推送。',
    retry: false, calls: ['status', 'push-edition', 'status'],
  });

  // With the Git fieldset in a side panel (owner request 2026-12-15), a failed Git action reports inside the fieldset, and
  // the compact line shows a short marker while the panel is closed; a successful action clears it.
  const marker = await browser.evaluate<Record<string, Record<string, unknown>>>(`(async () => {
    const module = await import(new URL('knowledge-sources.js', [...document.scripts].find(script => script.type === 'module').src));
    const settle = () => new Promise(resolve => setTimeout(resolve, 50));
    let fail = true;
    const opened = [];
    const api = { call: async (method, params) => {
      if (params.action === 'pull' && fail) return { issue: 'git-offline' };
      return { binding: { kind: 'git', sourceId: 'synthetic-marker', remote: 'https://kb.example.invalid/synthetic.git' }, revision: 'rev-1',
        git: { branch: 'main', commit: 'd'.repeat(40), worktree: 'synthetic', dirty: false, merging: false, branches: ['main'], files: [],
          remote: 'https://kb.example.invalid' } };
    } };
    const author = module.bindSourceAuthor(api, new AbortController().signal, { openGit: opener => opened.push(opener.id) });
    document.body.append(author.panel, author.gitScope);
    author.update('kb-src-marker', 'rev-1');
    await settle();
    const line = () => ({ summary: author.panel.querySelector('#kb-source-git-summary').textContent,
      marker: !author.panel.querySelector('#kb-source-git-alert').hidden, inPanel: author.panel.contains(author.gitScope),
      status: author.gitScope.querySelector('#kb-source-git-status').textContent, panelStatus: author.panel.lastElementChild.textContent });
    const result = { start: line() };
    author.panel.querySelector('#kb-source-git-open').click();
    result.opened = opened;
    author.gitScope.querySelector('#kb-git-pull').click();
    await settle();
    result.failed = line();
    author.gitPanel(true);
    result.panelOpen = line();
    author.gitPanel(false);
    fail = false;
    author.gitScope.querySelector('#kb-git-pull').click();
    await settle();
    result.retried = line();
    author.panel.remove();
    author.gitScope.remove();
    return result;
  })()`);
  const failure = String(marker.failed.status);
  assert.ok(failure && failure !== 'Git 操作已完成。' && failure !== '處理中…', JSON.stringify(marker));
  const clean = 'main ddddddd · 工作樹乾淨';
  assert.deepEqual(marker, {
    start: { summary: clean, marker: false, inPanel: false, status: '', panelStatus: '' },
    opened: ['kb-source-git-open'],
    failed: { summary: clean, marker: true, inPanel: false, status: failure, panelStatus: '' },
    panelOpen: { summary: clean, marker: false, inPanel: false, status: failure, panelStatus: '' },
    retried: { summary: clean, marker: false, inPanel: false, status: 'Git 操作已完成。', panelStatus: '' },
  });

  // Company test PC, 1.0.64: after 建立並切換 or 切換分支, 本機分支 and the start branch of 在服務上建立分支 kept the old
  // branch until the page was reopened. They follow the branch now checked out.
  assert.deepEqual(await browser.evaluate(`(async () => {
    const module = await import(new URL('knowledge-sources.js', [...document.scripts].find(script => script.type === 'module').src));
    const settle = () => new Promise(resolve => setTimeout(resolve, 50));
    let branch = 'main';
    const listed = new Set(['main']);
    const api = { call: async (method, params) => {
      if (params.action === 'branch') {
        listed.add(params.branch);
        branch = params.branch;
      }
      return { binding: { kind: 'service', sourceId: 'synthetic-follow', name: 'Synthetic' }, revision: 'rev-1',
        git: { branch, commit: 'e'.repeat(40), worktree: 'synthetic', dirty: false, merging: false, branches: [...listed].sort(), files: [],
          remote: 'https://kb.example.invalid' } };
    } };
    const author = module.bindSourceAuthor(api, new AbortController().signal);
    document.body.append(author.panel);
    author.update('kb-src-follow', 'rev-1');
    await settle();
    const scope = author.panel.querySelector('#kb-source-git');
    const local = scope.querySelector('#kb-source-git select:not([name])');
    // The service lists both branches (as after 在服務上建立分支), starting from the knowledge base's branch.
    const from = scope.querySelector('[name=service-branch-from]');
    from.append(new Option('main', 'main'), new Option('topic', 'topic'));
    from.value = 'main';
    const state = () => ({ local: local.value, from: from.value });
    const steps = [state()];
    const fill = (field, value) => { field.value = value; field.dispatchEvent(new Event('input', { bubbles: true })); };
    fill(scope.querySelector('[name=new-branch]'), 'topic');
    scope.querySelector('#kb-git-create').click();
    await settle();
    steps.push(state());
    local.value = 'main';
    local.dispatchEvent(new Event('change', { bubbles: true }));
    scope.querySelector('#kb-git-swap').click();
    await settle();
    steps.push(state());
    // A choice made in 本機分支 without switching is kept by a plain refresh.
    local.value = 'topic';
    local.dispatchEvent(new Event('change', { bubbles: true }));
    scope.querySelector('#kb-git-refresh').click();
    await settle();
    steps.push(state());
    // Company test PC, 1.2.8: 新分支名稱 kept its text after 建立並切換 succeeded, and carried it to another knowledge
    // base. On a branch only on this computer, the start was the first service branch listed; now the service's default
    // branch, with a note.
    const newBranch = scope.querySelector('[name=new-branch]');
    const note = scope.querySelector('#kb-source-service-branch-note');
    fill(newBranch, 'local-only');
    scope.querySelector('#kb-git-create').click();
    await settle();
    const localOnly = { ...state(), name: newBranch.value, note: note.hidden ? '' : note.textContent.includes('local-only') && note.textContent.includes('main') };
    fill(newBranch, 'leftover');
    author.update('kb-src-other', 'rev-1');
    await settle();
    const other = { name: newBranch.value };
    author.panel.remove();
    return { steps, localOnly, other };
  })()`), { steps: [{ local: 'main', from: 'main' }, { local: 'topic', from: 'topic' }, { local: 'main', from: 'main' }, { local: 'topic', from: 'main' }],
    localOnly: { local: 'local-only', from: 'main', name: '', note: true }, other: { name: '' } });

  // Review follow-up: the knowledge-base list stays usable while the automatic push runs. Switching to another knowledge
  // base loads its 建置來源 once the push ends, and switching back does not show the earlier push's result on a 發布 line
  // that belongs to nothing on screen; the status is loaded again instead.
  assert.deepEqual(await browser.evaluate(`(async () => {
    const module = await import(new URL('knowledge-sources.js', [...document.scripts].find(script => script.type === 'module').src));
    const settle = () => new Promise(resolve => setTimeout(resolve, 50));
    const git = commit => ({ branch: 'main', commit, worktree: 'synthetic', dirty: false, merging: false, branches: ['main'], files: [], remote: 'https://kb.example.invalid' });
    const status = target => ({ binding: { kind: 'service', sourceId: 'synthetic-' + target, name: 'Synthetic ' + target }, revision: 'rev-1', git: git('a'.repeat(40)) });
    async function scenario(path) {
      const calls = [];
      let release;
      const api = { call: async (method, params) => {
        calls.push(params.action + ':' + params.vault);
        if (params.action === 'status') return status(params.vault);
        await new Promise(resolve => { release = resolve; });
        return { ...status(params.vault), published: { branch: 'main', commit: 'b'.repeat(40), committed: true } };
      } };
      const author = module.bindSourceAuthor(api, new AbortController().signal);
      document.body.append(author.panel, author.publication);
      author.update('kb-src-a', 'rev-1');
      await settle();
      const pushed = author.published('kb-src-a', 'rev-1', 1);
      await settle();
      for (const target of path) author.update(target, 'rev-1');
      await settle();
      release();
      await pushed;
      await settle();
      const result = { panel: !author.panel.hidden, where: author.panel.querySelector('p').textContent, publication: !author.publication.hidden,
        text: author.publication.querySelector('[role=status]').textContent, calls };
      author.panel.remove();
      author.publication.remove();
      return result;
    }
    return { other: await scenario(['kb-src-b']), back: await scenario(['kb-src-b', 'kb-src-a']) };
  })()`), {
    other: { panel: true, where: 'Synthetic kb-src-b · https://kb.example.invalid', publication: false, text: '',
      calls: ['status:kb-src-a', 'push-edition:kb-src-a', 'status:kb-src-b'] },
    back: { panel: true, where: 'Synthetic kb-src-a · https://kb.example.invalid', publication: false, text: '',
      calls: ['status:kb-src-a', 'push-edition:kb-src-a', 'status:kb-src-a'] },
  });

  // Review follow-up: 「重試推送」 is disabled while the panel is busy (here: the status load after a failed push), and a
  // second 發布 made while the first push runs is pushed once that push ends.
  assert.deepEqual(await browser.evaluate(`(async () => {
    const module = await import(new URL('knowledge-sources.js', [...document.scripts].find(script => script.type === 'module').src));
    const settle = () => new Promise(resolve => setTimeout(resolve, 50));
    const git = commit => ({ branch: 'main', commit, worktree: 'synthetic', dirty: false, merging: false, branches: ['main'], files: [], remote: 'https://kb.example.invalid' });
    const status = { binding: { kind: 'service', sourceId: 'synthetic-queue', name: 'Synthetic' }, revision: 'rev-1', git: git('a'.repeat(40)) };
    const calls = [];
    const held = [];
    const hold = () => new Promise(resolve => held.push(resolve));
    let holdStatus = false;
    const api = { call: async (method, params) => {
      calls.push(params.action + (params.version ? ':' + params.version : ''));
      if (params.action === 'status') {
        if (holdStatus) await hold();
        return status;
      }
      if (params.version === 1) {
        await hold();
        return { issue: 'git-offline', publishStep: 'push', branch: 'main' };
      }
      return { ...status, published: { branch: 'main', commit: 'b'.repeat(40), committed: true } };
    } };
    const author = module.bindSourceAuthor(api, new AbortController().signal);
    document.body.append(author.panel, author.publication);
    author.update('kb-src-queue', 'rev-1');
    await settle();
    const retry = author.publication.querySelector('#kb-source-publish-retry');
    const text = () => author.publication.querySelector('[role=status]').textContent;
    // A failed push, then its status reload held: the retry button is shown but cannot be pressed until the load ends.
    holdStatus = true;
    const first = author.published('kb-src-queue', 'rev-1', 1);
    await settle();
    held.shift()();
    await settle();
    const whileBusy = { shown: !retry.hidden, disabled: retry.disabled };
    held.shift()();
    await first;
    await settle();
    const afterwards = { shown: !retry.hidden, disabled: retry.disabled };
    holdStatus = false;
    // 發布 v2 while the push of v1 still runs: v1's failure is not shown and v2 is pushed after it.
    const again = author.published('kb-src-queue', 'rev-1', 1);
    await settle();
    const queued = author.published('kb-src-queue', 'rev-2', 2);
    await settle();
    held.shift()();
    await Promise.all([again, queued]);
    await settle();
    const result = { whileBusy, afterwards, text: text(), retry: !retry.hidden, calls };
    author.panel.remove();
    author.publication.remove();
    return result;
  })()`), {
    whileBusy: { shown: true, disabled: true }, afterwards: { shown: true, disabled: false },
    text: '已發布 v2，已推送至知識庫伺服器（分支 main，提交 bbbbbbb）。', retry: false,
    calls: ['status', 'push-edition:1', 'status', 'push-edition:1', 'status', 'push-edition:2'],
  });

  // Review follow-up: the 發布 line belongs to the build it was made for. Selecting another build of the same knowledge
  // base in 建置紀錄 clears it (and its 「重試推送」); redrawing the same build keeps it.
  assert.deepEqual(await browser.evaluate(`(async () => {
    const module = await import(new URL('knowledge-sources.js', [...document.scripts].find(script => script.type === 'module').src));
    const settle = () => new Promise(resolve => setTimeout(resolve, 50));
    const git = commit => ({ branch: 'main', commit, worktree: 'synthetic', dirty: false, merging: false, branches: ['main'], files: [], remote: 'https://kb.example.invalid' });
    const status = { binding: { kind: 'service', sourceId: 'synthetic-builds', name: 'Synthetic' }, revision: 'rev-1', git: git('a'.repeat(40)) };
    const calls = [];
    const api = { call: async (method, params) => {
      calls.push(params.action + (params.version ? ':' + params.version : ''));
      if (params.action === 'status') return status;
      if (params.version === 1) return { issue: 'git-offline', publishStep: 'push', branch: 'main' };
      return { ...status, published: { branch: 'main', commit: 'b'.repeat(40), committed: true } };
    } };
    const author = module.bindSourceAuthor(api, new AbortController().signal);
    document.body.append(author.panel, author.publication);
    const retry = author.publication.querySelector('#kb-source-publish-retry');
    const state = () => ({ shown: !author.publication.hidden, retry: !retry.hidden, text: author.publication.querySelector('[role=status]').textContent.length > 0 });
    const steps = [];
    author.update('kb-src-builds', 'rev-1');
    await settle();
    await author.published('kb-src-builds', 'rev-1', 1);
    author.update('kb-src-builds', 'rev-1');
    steps.push(state());
    author.update('kb-src-builds', 'rev-2');
    steps.push(state());
    retry.click();
    await settle();
    await author.published('kb-src-builds', 'rev-2', 2);
    author.update('kb-src-builds', 'rev-2');
    steps.push(state());
    author.update('kb-src-builds', undefined);
    steps.push(state());
    author.panel.remove();
    author.publication.remove();
    return { steps, calls: calls.filter(call => call !== 'status') };
  })()`), {
    steps: [{ shown: true, retry: true, text: true }, { shown: false, retry: false, text: false }, { shown: true, retry: false, text: true },
      { shown: false, retry: false, text: false }],
    calls: ['push-edition:1', 'push-edition:2'],
  });

  // BI Knowledge is unchanged: 「來源」, 審核 and 發布 buttons, three stages, 管理領域 as a button, no collapse toggle,
  // and its benchmark page keeps the Dashboard preview.
  await openBuilder('[data-plugin-page="oep.bi-knowledge.build"]');
  await browser.ready('document.querySelector("#bi-builder-step-sources")?.checkVisibility()', 30_000);
  assert.deepEqual(await browser.evaluate(`({
    steps: [...document.querySelectorAll('#bi-builder-steps button')].map(item => item.id),
    sharing: [...document.querySelectorAll('.bi-sharing button')].map(item => item.id),
    manage: document.querySelector('#bi-builder-domains-settings').checkVisibility(),
    toggle: Boolean(document.querySelector('#bi-builder-top-toggle')),
    manageOption: [...document.querySelector('#bi-builder-domain-scope').options].some(option => option.value === '#manage-domains'),
    rawData: Boolean(document.querySelector('#bi-builder-raw-sources')),
    ingestFiles: Boolean(document.querySelector('#bi-builder-ingest-files')),
    verifyDashboard: document.querySelector('#bi-builder-testing-panel').contains(document.querySelector('#bi-builder-verify-dashboard')),
    domainLabel: document.querySelector('#bi-builder-domain-scope').closest('label').querySelector('span').textContent,
  })`), { steps: ['bi-builder-step-convert', 'bi-builder-step-ingest', 'bi-builder-step-testing'],
    sharing: ['bi-builder-step-review', 'bi-builder-step-publish'], manage: true, toggle: false, manageOption: false, rawData: false,
    ingestFiles: false, verifyDashboard: true, domainLabel: '知識領域' });
});

test('Chromium keeps the Knowledge Server connection behind ⚙ and names each connection failure in both locales', { timeout: 360_000 }, async context => {
  const root = dataDirectory();
  const local = join(root, 'folder');
  mkdirSync(local);
  // A saved connection to a documentation address: reading it needs no network, so the connected state can be shown.
  const seeded = join(root, 'seeded');
  const saved = join(seeded, 'plugin-data', 'oep.kb-sources', 'sources');
  mkdirSync(saved, { recursive: true });
  const serviceId = randomUUID();
  writeFileSync(join(saved, 'openlab.json'), JSON.stringify({ current: serviceId, subscriptions: {}, connections: { [serviceId]: {
    serviceId, version: '0.1.0', giteaVersion: 'synthetic', events: true, serviceEvents: true, maxPushBytes: 1000,
    origin: 'https://192.0.2.10:3180', username: 'mp-synthetic-member', auth: 'marketplace', actor: 'Synthetic.Member' } } }));
  const fresh = await launch(join(root, 'fresh'), local);
  context.after(() => fresh.close());
  const connected = await launch(seeded, local);
  context.after(() => connected.close());
  for (const app of [fresh, connected]) {
    const api = await webAPI(app.app.pairURL());
    const bytes = Uint8Array.from(readFileSync(resolve(process.env.OEP_KB_SOURCES_TEST_PACKAGE ?? 'dist/plugins/Knowledge-Base-legacy.oepapp')));
    const inspected = await api.bytes('/api/plugins/preview', 'oep.kb-sources.oepplugin', bytes);
    assert.equal(inspected.status, 200, await inspected.clone().text());
    const installed = await api.post('/api/plugins/install', { token: (await inspected.json()).token, consent: true });
    assert.equal(installed.status, 200, await installed.clone().text());
  }
  // Synthetic failures on loopback: a closed port, and a listener that accepts and never answers, with a short time limit.
  const [closed] = await reservePorts(1);
  const silentSockets = new Set<Socket>();
  const silent = createServer(socket => { silentSockets.add(socket); socket.on('error', () => {}); });
  const silentPort = await new Promise<number>(done => silent.listen(0, '127.0.0.1', () => done((silent.address() as AddressInfo).port)));
  context.after(() => { for (const socket of silentSockets) socket.destroy(); silent.close(); });
  const previousTimeout = process.env.OEP_KB_CONNECT_TIMEOUT_MS;
  process.env.OEP_KB_CONNECT_TIMEOUT_MS = '600';
  context.after(() => { if (previousTimeout === undefined) delete process.env.OEP_KB_CONNECT_TIMEOUT_MS; else process.env.OEP_KB_CONNECT_TIMEOUT_MS = previousTimeout; });

  const shots = process.env.OEP_KB_SERVER_SCREENSHOTS;
  const browser = await chromium(join(root, 'chromium'));
  context.after(() => browser.close());
  async function screenshot(name: string) {
    if (!shots) return;
    mkdirSync(shots, { recursive: true });
    await browser.evaluate('scrollTo(0, 0)');
    await delay(300);
    const { data } = await browser.command<{ data: string }>('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(shots, name + '.png'), Buffer.from(data, 'base64'));
  }
  const textOf = (selector: string) => browser.evaluate<string>(`document.querySelector(${JSON.stringify(selector)})?.innerText ?? ''`);
  const indicator = '#bi-builder-server-state';
  const feedback = serverFields + ' [role=status]';
  const width = (value: number) => browser.command('Emulation.setDeviceMetricsOverride', { width: value, height: 900, deviceScaleFactor: 1, mobile: false });
  async function openBuilder(url: string, locale: 'zh-TW' | 'en') {
    await browser.command('Page.navigate', { url });
    await browser.ready('/^(?:已連線|Connected)$/.test(document.querySelector("#connection")?.textContent.trim())', 30_000);
    await selectLocale(browser, locale);
    // The app may restore its last view by itself, so each step is taken only while it is still needed.
    await until(async () => {
      if (await browser.evaluate<boolean>(`Boolean(document.querySelector(${JSON.stringify(entry)})?.checkVisibility())`)) return true;
      await browser.evaluate(`(() => {
        const visible = selector => document.querySelector(selector)?.checkVisibility() && !document.querySelector(selector).disabled;
        if (visible('#knowledge-tab-build') && document.querySelector('#knowledge-tab-build').getAttribute('aria-selected') !== 'true') {
          return document.querySelector('#knowledge-tab-build').click();
        }
        if (visible('#capability-knowledge') && document.querySelector('#capability-knowledge').getAttribute('aria-selected') !== 'true') {
          return document.querySelector('#capability-knowledge').click();
        }
        if (!visible('#capability-knowledge') && visible('#open-capabilities')) return document.querySelector('#open-capabilities').click();
        if (!visible('#open-capabilities') && visible('#toggle-sidebar')) document.querySelector('#toggle-sidebar').click();
      })()`);
      await delay(500);
      return undefined;
    }, 30_000);
    await click(browser, entry);
    await browser.ready(`document.querySelector('${sourceKind}')?.checkVisibility() && document.querySelector('${indicator}')?.dataset.state !== 'checking'`, 30_000);
  }
  async function connectTo(address: string) {
    await fill(browser, serverFields + ' [name=service-url]', address);
    await press(browser, serverFields + ' [data-service-action=connect]');
    await browser.ready(`!document.querySelector('${serverFields} [data-service-action=connect]').disabled &&
      document.querySelector('${feedback}').innerText.includes(${JSON.stringify(address)})`, 30_000)
      .catch(async error => { throw new Error('Connection feedback: ' + await textOf(feedback), { cause: error }); });
    return textOf(feedback);
  }

  // Not connected, zh-TW at 1440 px: 「未連線」, ⚙ and 收合 sit at the right end of the header line, on the same line as
  // the three choices (owner request 2026-12-13), and stage 1 points to ⚙.
  await width(1440);
  await openBuilder(fresh.app.pairURL(), 'zh-TW');
  await fill(browser, sourceKind, 'service');
  await browser.ready(`document.querySelector('${authorPicker} [data-server-missing]')?.checkVisibility()`);
  const layout = await browser.evaluate<{ gear: DOMRect; state: DOMRect; toggle: DOMRect; row: DOMRect; bar: DOMRect }>(`(() => {
    const box = selector => document.querySelector(selector).getBoundingClientRect().toJSON();
    return { gear: box('${serverGear}'), state: box('${indicator}'), toggle: box('#bi-builder-top-toggle'), row: box('#bi-builder-top-choices'),
      bar: box('#bi-builder-form .bi-command-bar') };
  })()`);
  const sameLine = (a: DOMRect) => a.top < layout.row.bottom && a.bottom > layout.row.top;
  assert.ok([layout.gear, layout.state, layout.toggle].every(sameLine), JSON.stringify(layout));
  assert.ok(layout.row.right <= layout.state.left && layout.state.right <= layout.gear.left && layout.gear.right <= layout.toggle.left &&
    layout.bar.right - layout.toggle.right < 40, JSON.stringify(layout));
  assert.deepEqual(await browser.evaluate(`({ state: document.querySelector('${indicator}').dataset.state, text: document.querySelector('${indicator}').innerText.trim(),
    label: document.querySelector('${serverGear}').getAttribute('aria-label'), gear: document.querySelector('${serverGear}').textContent })`),
  { state: 'disconnected', text: '未連線', label: '知識庫伺服器設定', gear: '⚙' });
  assert.equal((await textOf(`${authorPicker} [data-server-missing] p`)).trim(), '尚未連線知識庫伺服器 — 按右上角 ⚙ 設定');
  assert.equal(await browser.evaluate(`document.querySelectorAll('${authorPicker} [name=service-url], ${authorPicker} .kb-service-connect').length`), 0);
  await screenshot('after-1440-zh-TW-not-connected');
  // The button in stage 1 opens the same ⚙ panel: address, hint, connect button and status.
  await press(browser, `${authorPicker} [data-service-action=open-settings]`);
  await browser.ready(`document.querySelector('${serverFields} [name=service-url]')?.checkVisibility()`);
  assert.equal(await browser.evaluate(`document.querySelector('${serverGear}').getAttribute('aria-expanded')`), 'true');
  const panel = await textOf(serverFields);
  for (const expected of ['知識庫伺服器', '伺服器位址', '未指定連接埠時使用 3180', '以我的市集帳號連線']) assert.ok(panel.includes(expected), expected + ' in ' + panel);
  // Nothing listens on the closed port.
  const refused = await connectTo('127.0.0.1:' + closed);
  assert.ok(refused.includes(`連不上 127.0.0.1:${closed}：該位址沒有知識庫服務在聽`), refused);
  assert.ok(refused.includes('失敗的步驟：讀取伺服器資訊（/v1/info）'), refused);
  assert.ok(!refused.includes('無法完成知識庫來源操作'), refused);
  // The listener never answers: a timeout, named with the address and port.
  const timedOut = await connectTo('127.0.0.1:' + silentPort);
  assert.ok(timedOut.includes(`連線 127.0.0.1:${silentPort} 逾時：網路無法到達、位址錯誤或被防火牆擋住`), timedOut);
  assert.equal(await browser.evaluate(`document.querySelector('${indicator}').innerText.trim()`), '未連線');
  // Screenshots show documentation addresses only; nothing answers there, so the result names that address.
  const documented = await connectTo('192.0.2.10');
  assert.ok(documented.includes('192.0.2.10:3180') && !documented.includes('無法完成知識庫來源操作'), documented);
  await screenshot('after-1440-zh-TW-timeout');

  // The same message follows a language switch, step name included.
  await connectTo('127.0.0.1:' + silentPort);
  await selectLocale(browser, 'en');
  const english = await textOf(feedback);
  assert.ok(english.includes(`The connection to 127.0.0.1:${silentPort} timed out`), english);
  assert.ok(english.includes('Step that failed: read the server information (/v1/info)'), english);
  assert.equal(await browser.evaluate(`document.querySelector('${indicator}').innerText.trim()`), 'Not connected');
  // en at 390 px: the not-connected line, the indicator and ⚙ fit without horizontal scrolling.
  await width(390);
  const refusedEnglish = await connectTo('127.0.0.1:' + closed);
  assert.ok(refusedEnglish.includes(`OEP cannot reach 127.0.0.1:${closed}: nothing is listening`), refusedEnglish);
  assert.equal(await browser.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'), true);
  assert.equal((await textOf(`${authorPicker} [data-server-missing] p`)).trim(), 'Not connected to a Knowledge Server — set it up with ⚙ at the top right');
  const documentedEnglish = await connectTo('198.51.100.20:8443');
  assert.ok(documentedEnglish.includes('198.51.100.20:8443') && !documentedEnglish.includes('could not be completed'), documentedEnglish);
  await screenshot('after-390-en-timeout');

  // A saved connection: 「已連線 192.0.2.10」 next to ⚙, and stage 1 lets the owner create a knowledge base of this type.
  for (const [locale, shown] of [['zh-TW', '已連線 192.0.2.10'], ['en', 'Connected 192.0.2.10']] as const) {
    await width(locale === 'zh-TW' ? 1440 : 390);
    await openBuilder(connected.app.pairURL(), locale);
    await fill(browser, sourceKind, 'service');
    await browser.ready(`document.querySelector('${indicator}').dataset.state === 'connected'`);
    assert.equal(await browser.evaluate(`document.querySelector('${indicator}').innerText.trim()`), shown);
    assert.equal(await browser.evaluate(`document.querySelector('${authorPicker} [data-server-missing]').checkVisibility()`), false);
    await browser.ready('document.querySelector("#bi-builder-title")?.checkVisibility() && document.querySelector("[name=service-mode]")?.checkVisibility()');
    assert.equal(await browser.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'), true);
    await press(browser, serverGear);
    await browser.ready(`document.querySelector('${serverFields} [data-service-identity]')?.innerText.includes('https://192.0.2.10:3180')`);
    assert.equal(await browser.evaluate(`document.querySelector('${serverFields} [name=service-url]').value`), 'https://192.0.2.10:3180');
    await screenshot(`after-${locale === 'zh-TW' ? 1440 : 390}-${locale}-connected`);
  }
  // The type filter of the 知識庫 list is unchanged: switching the type keeps its own list.
  await fill(browser, sourceKind, 'local');
  await browser.ready(`document.querySelector('${authorPicker} [name=path]')?.checkVisibility()`);
  assert.equal(await browser.evaluate(`document.querySelector('${indicator}').dataset.state`), 'connected');
});
