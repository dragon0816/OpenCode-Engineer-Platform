import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createServer as createHTTPServer } from 'node:http';
import { createServer, request } from 'node:https';
import type { AddressInfo } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkServerIdentity } from 'node:tls';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { unzipSync } from 'fflate';
import { verifyPackage } from '../../apps/adapter/src/plugins/package.ts';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import type { ExtractionStatus } from '../../apps/adapter/src/bi/document-extraction.ts';
import { readPortable } from '../../packages/knowledge/src/portable.ts';
import { TelegramApi } from '../../apps/adapter/src/telegram/poller.ts';
import { gatewayAliases, gatewayCredentialNames, gatewaySettings } from '../../apps/adapter/src/opencode/gateway.ts';
import { startRuntime } from '../../apps/launcher/src/runtime.ts';
import { htmlPageLimit, readApprovedPage } from '../../packages/knowledge/src/bi/link-intake.ts';
import { fieldLabel } from '../../packages/knowledge/src/retrieval.ts';
import { canonical, sha256 } from '../../packages/knowledge/src/snapshot.ts';
import type { Snapshot } from '../../packages/knowledge/src/snapshot.ts';
import type { Candidate, ChangeSet } from '../../packages/knowledge/src/ingest.ts';
import { assertNoForbiddenShellText } from './forbidden-shell-text.ts';
import { memoryHelper } from '../fixtures/external-helpers/memory-cli.ts';
import { pdf, stream } from '../fixtures/knowledge/pdf.ts';
import { discardedQuote, flightQuote, flightSummary, packSource, promoQuote, stageQuote, syntheticDomainPacks } from '../fixtures/knowledge/domain-packs.ts';
import { chartQuote, ownerTrendExport, trendDateQuote, trendQuote } from '../fixtures/knowledge/owner-trend.ts';
import { biPluginRepository, biPluginRepositoryQuote } from '../fixtures/knowledge/repository.ts';
import { syntheticMcpCertificate } from '../fixtures/mcp/tls.ts';
import { chromium } from './chromium.ts';
import { evaluateHTMLPreview } from './document-previews-browser.ts';
import { assertWorkbenchFits, inLocales, labelInLocale, selectLocale, type Locale } from './gui-locales.ts';
import type { WireRequest } from './synthetic-completion.ts';
import { dataDirectory } from './test-data.ts';
import { webAPI } from './web-api.ts';
import { completion, toolCall } from './synthetic-completion.ts';
import { until } from '../../scripts/phase0/probe-http.ts';

const plugin = 'oep.bi-knowledge';
const entry = '[data-plugin-page="oep.bi-knowledge.build"]';
const archive = resolve('dist/plugins/BI-Knowledge.oepplugin');
const endpoint = '/api/knowledge/reviews';
const domainScope = '.bi-command-bar #bi-builder-domain-scope';
const url = 'https://synthetic-bi.invalid/calibration';
const embeddedCalibrationImage = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGNQKFgARAwQCgAfTgTBJMfkDQAAAABJRU5ErkJggg==';
const telegramCalibrationImage = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jZ1cAAAAASUVORK5CYII=', 'base64');
const pdfFact = 'SYN-ALPHA calibration limit is 13 mm.';
const webFact = 'SYN-BETA Wireless calibration limit is 19 mm.';
const secondWebFact = 'SYN-ZETA Robotics calibration limit is 31 mm.';
const intakeText = 'SYN-GAMMA calibration limit is 17 mm.';
const intakeMarkdown = 'SYN-DELTA calibration limit is 23 mm.';
const intakeImageText = 'SYN-ETA calibration limit is 29 mm.';
const intakeDisabled = 'SYN-IOTA calibration limit is 37 mm.';
const sourceFacts = [pdfFact, webFact, secondWebFact, biPluginRepositoryQuote,
  intakeText, intakeMarkdown, intakeImageText, intakeDisabled];
type Browser = Awaited<ReturnType<typeof chromium>>;
type API = Awaited<ReturnType<typeof webAPI>>;
const click = (browser: Browser, selector: string) => browser.evaluate('document.querySelector(' + JSON.stringify(selector) + ').click()');
const activePreview = '#chat-files .feature-preview:not([hidden])';
const activePanelTab = '#panel-tabs [role=tab][aria-selected=true]';
const skillControl = (name: string) => activePreview + ' [data-bi-markdown="' + name + '"]';
const candidateInfo = activePreview + ' .bi-candidate-information';
const candidateDomain = activePreview + ' .bi-candidate-domain-reason';
const discardDialog = '#bi-candidate-discard-dialog';
const discardedGroup = '#bi-builder-discarded-candidates';
const discardedList = '#bi-builder-discarded-list';

async function openCandidateTab(browser: Browser, selector = '#bi-builder-candidate-list button') {
  await click(browser, selector);
  await browser.ready(`document.querySelector('${candidateInfo}')?.checkVisibility()`);
}

function nodeText(browser: Browser, selector: string) {
  return browser.evaluate<string>(`document.querySelector(${JSON.stringify(selector)}).innerText`);
}

async function showStage(browser: Browser, stage: string) {
  await click(browser, '#bi-builder-step-' + stage);
  await browser.ready(`document.querySelector('#bi-builder-${stage}-panel')?.checkVisibility() &&
    document.querySelector('#bi-builder-step-${stage}')?.getAttribute('aria-current') === 'step'`);
}

async function openSettings(browser: Browser, stage: string) {
  const selector = '#bi-builder-' + stage + '-settings';
  await browser.ready(`document.querySelector('${selector}:enabled')?.checkVisibility()`);
  await click(browser, selector);
  await browser.ready(`document.querySelector('#chat-files #bi-builder-${stage}-configuration')?.checkVisibility()`);
}

async function closePreview(browser: Browser) {
  await browser.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await browser.command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await browser.ready('document.querySelector("#chat-files").hidden');
}

async function showView(browser: Browser, view: string) {
  await click(browser, '#bi-builder-view-' + view);
  await browser.ready(`document.querySelector('#bi-builder-viewbody-${view}')?.checkVisibility() &&
    document.querySelector('#bi-builder-view-${view}')?.getAttribute('aria-selected') === 'true'`);
}

function builderText(browser: Browser, id: string) {
  return browser.evaluate<string>(`document.querySelector('#bi-builder-${id}').textContent`);
}

function sourceFeedback(browser: Browser, text: string, timeout?: number) {
  return browser.ready(`document.querySelector('#bi-builder-source-status')?.textContent.includes(${JSON.stringify(text)})`, timeout);
}

async function pressButton(browser: Browser, selector: string, key: 'Enter' | ' ') {
  await browser.evaluate(`document.querySelector(${JSON.stringify(selector)}).focus()`);
  const code = key === 'Enter' ? 'Enter' : 'Space';
  const windowsVirtualKeyCode = key === 'Enter' ? 13 : 32;
  await browser.command('Input.dispatchKeyEvent', { type: 'keyDown', key, code, text: key === 'Enter' ? '\r' : key, windowsVirtualKeyCode });
  await browser.command('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode });
}

async function assertSourceActions(browser: Browser, locale: Locale) {
  assert.deepEqual(await browser.evaluate(
    '[...document.querySelectorAll("#bi-builder-sources-panel #bi-builder-source-actions > button")].map(button => button.textContent)'), locale === 'zh-TW' ?
    ['建立知識庫', '匯入維護／草稿資料庫'] : ['Create knowledge base', 'Import maintained or draft knowledge base']);
  assert.equal(await browser.evaluate('document.querySelector("#bi-builder-workspace-cards, #bi-builder-details") === null'), true);
  for (const [id, panel, zh] of [['repository', 'convert', '從 BI 匯出資料夾建置'],
    ['prepare-workspace', 'testing', '準備送審工作草稿']]) {
    assert.equal(await browser.evaluate(`document.querySelector('#bi-builder-${panel}-panel').contains(document.querySelector('#bi-builder-${id}'))`), true);
    assert.equal(await builderText(browser, id), labelInLocale(zh, locale));
  }
}

async function fill(browser: Browser, selector: string, value: string) {
  await browser.evaluate('(() => { const field = document.querySelector(' + JSON.stringify(selector) + '); field.value = ' +
    JSON.stringify(value) + '; field.dispatchEvent(new Event("input", { bubbles: true })); })()');
}

async function chooseOption(browser: Browser, selector: string, value: string) {
  const input = 'document.querySelector(' + JSON.stringify(selector) + ')';
  await browser.ready(`[...(${input}?.options ?? [])].some(option => option.value === ${JSON.stringify(value)})`);
  await browser.evaluate(`(() => { const field = ${input}; field.value = ${JSON.stringify(value)}; field.dispatchEvent(new Event("change", { bubbles: true })); })()`);
}

async function submitCandidateDiscard(browser: Browser, reason: string, note?: string) {
  await browser.ready(`document.querySelector('${discardDialog}')?.open`);
  await chooseOption(browser, discardDialog + ' select', reason);
  if (note !== undefined) await fill(browser, discardDialog + ' input', note);
  await click(browser, discardDialog + ' button[type=submit]');
  await browser.ready(`!document.querySelector('${discardDialog}')`);
}

async function chooseScope(browser: Browser, domain: string) {
  await browser.ready(`Boolean(document.querySelector('${domainScope}:enabled'))`);
  await chooseOption(browser, domainScope, domain);
  await browser.ready(`document.querySelector('${domainScope}:enabled')?.value === ${JSON.stringify(domain)}`);
}

async function chooseTemplate(browser: Browser, label: string) {
  const value = await browser.evaluate<string>(`[...document.querySelector("#bi-builder-schema-template").options]
    .find(option => option.label.includes(${JSON.stringify(label)}))?.value`);
  assert.ok(value);
  await chooseOption(browser, '#bi-builder-schema-template', value);
  await click(browser, '#bi-builder-use-schema');
  await browser.ready('document.querySelector("#bi-builder-schema-origin")?.innerText.includes(' + JSON.stringify(label) + ')');
  await browser.ready('document.querySelector("#bi-builder-save-ingest")?.disabled === false');
}

async function selectFile(browser: Browser, selector: string, path: string) {
  const { root } = await browser.command<{ root: { nodeId: number } }>('DOM.getDocument');
  const { nodeId } = await browser.command<{ nodeId: number }>('DOM.querySelector', { nodeId: root.nodeId, selector });
  await browser.command('DOM.setFileInputFiles', { nodeId, files: [path] });
}

async function fixturePage(root: string, extraFact?: string, media?: { html: string; images: Map<string, Buffer>; previewResource: string }) {
  const folder = join(root, 'https');
  mkdirSync(folder);
  const tls = syntheticMcpCertificate(folder);
  const article = readFileSync(resolve('tests/fixtures/knowledge', media?.html ?? 'news-article.html'), 'utf8');
  const html = media ? article.replace('https://unapproved-cdn.invalid/preview-only.png', media.previewResource) :
    extraFact ? article.replace('The test bench samples each reading twice.', extraFact).replace('</article>',
      `<figure><img alt="Calibration fixture" src="data:image/png;base64,${embeddedCalibrationImage}"></figure></article>`) : article;
  const requests: string[] = [];
  const server = createServer(tls, (req, response) => {
    requests.push(req.url ?? '');
    if (req.url === '/oversize') {
      response.writeHead(200, { 'content-type': 'text/html' }).end('a'.repeat(htmlPageLimit + 1));
      return;
    }
    if (req.url === '/telegram-fixture.png') {
      response.writeHead(200, { 'content-type': 'image/png' }).end(telegramCalibrationImage);
      return;
    }
    const image = media?.images.get(req.url ?? '');
    if (image) {
      response.writeHead(200, { 'content-type': 'image/png' }).end(image);
    } else response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const fetchBiPage: typeof readApprovedPage = (link, origins, signal, _transport, image) => readApprovedPage(link, origins, signal, {
    async pin(host, allowLocal) {
      assert.equal(host, 'synthetic-bi.invalid');
      assert.equal(allowLocal, false);
      return '127.0.0.1';
    },
    request: ((target: URL, options: Parameters<typeof request>[1], callback: Parameters<typeof request>[2]) =>
      request(target, { ...options, ca: tls.cert, port: (server.address() as AddressInfo).port,
        checkServerIdentity: (_hostname, certificate) => checkServerIdentity('127.0.0.1', certificate) }, callback)) as typeof request,
  }, image);
  return { fetchBiPage, requests, html, close() {
    server.closeAllConnections();
    return new Promise<void>(resolve => server.close(() => resolve()));
  } };
}

function reply(value: unknown) {
  return Response.json({ choices: [{ message: { content: JSON.stringify(value) } }] });
}

const syntheticGateway: typeof fetch = async (_target, init) => {
  const wire = JSON.parse(String(init?.body)) as WireRequest;
  const input = JSON.parse(String(wire.messages.find(({ role }) => role === 'user')?.content));
  if (input.segments) {
    // Give Chromium time to observe the active extraction step.
    await delay(1_500);
    const candidates = (input.segments as { id: string; text: string }[]).flatMap(segment => {
      const quote = sourceFacts.find(fact => segment.text.includes(fact));
      if (!quote) return [];
      if (input.fields[0] === 'setting') {
        assert.equal(input.fieldLabels.setting, 'Calibration limit, str; aliases: Limit; Preserve the reported units.');
        assert.equal(input.fieldLabels.name, 'Name, str');
      }
      const value = quote.match(/\d+ mm/)![0];
      return [{ name: quote.split(' ')[0], fields: { [input.fields[0]]: { value, quote, segment: segment.id } } }];
    });
    return reply({ candidates });
  }
  const requested = (input.question as string | undefined)?.match(/SYN-[A-Z]+/)?.[0];
  const passage = (input.evidence as { id: string; text: string }[] | undefined)
    ?.find(({ text }) => requested && text.includes(requested));
  return passage ? reply({ state: 'answer', citations: [{ passageID: passage.id, quote: passage.text }] }) :
    reply({ state: 'abstain' });
};

async function openBuilder(browser: Browser) {
  await click(browser, entry);
  await browser.ready('document.querySelector("#bi-builder-run")?.disabled === false');
}

async function install(browser: Browser, pair: string, path = archive) {
  await browser.command('Page.navigate', { url: pair });
  await browser.ready('document.querySelector("#open-capabilities")?.disabled === false');
  await browser.ready('document.querySelector("#connection").textContent === "已連線"');
  await click(browser, '#open-capabilities');
  await browser.ready('!document.querySelector("#capabilities-view").hidden');
  await consentPlugin(browser, path);
}

async function consentPlugin(browser: Browser, path: string) {
  await selectFile(browser, '#plugin-file', path);
  await browser.ready('document.querySelector("#plugin-dialog").open');
  assert.equal(await browser.evaluate('document.querySelector("#plugin-dialog button:last-child").disabled'), true);
  await click(browser, '#plugin-dialog input');
  await click(browser, '#plugin-dialog button:last-child');
  await browser.ready('!document.querySelector("#plugin-dialog").open && Boolean(document.querySelector(' + JSON.stringify(entry) + '))', 25_000);
}

async function reinstallBi(api: API) {
  const preview = await api.bytes('/api/plugins/preview', 'BI-Knowledge.oepplugin', Uint8Array.from(readFileSync(archive)));
  assert.equal(preview.status, 200);
  const { token } = await preview.json();
  assert.equal((await api.post('/api/plugins/install', { token, consent: true })).status, 200);
}

function previousPackage(root: string, version: '1.2.3' | '1.3.0' | '1.4.1' | '1.5.0' | '1.6.3' = '1.2.3') {
  const prefix = 'plugins/bi-knowledge/';
  const refs = { '1.2.3': '5c6fb53585fcf4440e4c88f2cd31b56aa4d125a7', '1.3.0': '2017a15', '1.4.1': '767cfae',
    '1.5.0': 'cdacc07', '1.6.3': '2b2e360' };
  const ref = refs[version];
  const entries = unzipSync(execFileSync('git', ['archive', '--format=zip', ref, 'plugins/bi-knowledge']));
  const source = join(root, 'legacy-plugin-' + version);
  for (const [file, bytes] of Object.entries(entries)) {
    if (!file.startsWith(prefix) || file.endsWith('/')) continue;
    const target = join(source, file.slice(prefix.length));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bytes);
  }
  const path = join(root, 'BI-Knowledge-' + version + '.oepplugin');
  execFileSync(process.execPath, ['scripts/plugins/package.mjs', source, path], { windowsHide: true });
  assert.equal(verifyPackage(readFileSync(path)).manifest.version, version);
  return path;
}

async function stage(browser: Browser, api: API) {
  await browser.evaluate('(() => { const next = document.querySelector("#bi-builder-next-review"); if (next.checkVisibility()) next.click(); })()');
  await browser.ready('document.querySelector("#bi-builder-submit")?.checkVisibility()');
  await click(browser, '#bi-builder-submit');
  await browser.ready('document.querySelector("#bi-builder-review")?.checkVisibility() && !document.querySelector("#bi-builder-review").disabled');
  const { reviews } = await (await api.get(endpoint)).json();
  const review = reviews[0];
  assert.equal(review.status, 'pending');
  assert.equal(review.publication, null);
  assert.equal((await api.post(endpoint, { action: 'publish', id: review.id })).status, 422);
  return review as { id: string; vault: string; edit: number };
}

async function reviewAction(browser: Browser, label: string) {
  const expression = '[...document.querySelectorAll("#chat-files .feature-preview button")].find(button => button.textContent === ' +
    JSON.stringify(label) + ' && button.checkVisibility() && !button.disabled)';
  await browser.ready('Boolean(' + expression + ')');
  await browser.evaluate(expression + '.click()');
}

async function delayPublicationRefreshes(browser: Browser, id: string) {
  await browser.evaluate(`(() => {
    const review = ${JSON.stringify(id)};
    const endpoint = ${JSON.stringify(endpoint)};
    const fetch = window.fetch;
    const progress = Promise.withResolvers();
    const comparison = Promise.withResolvers();
    const trace = { progress: null, publish: [], comparison: null, progressDelivered: false };
    window.biPublicationRace = { trace, releaseProgress: progress.resolve, releaseComparison: comparison.resolve, restore: () => {
      window.fetch = fetch;
      progress.resolve();
      comparison.resolve();
    } };
    window.fetch = async (path, options) => {
      const input = path === endpoint && options?.body ? JSON.parse(options.body) : {};
      const response = await fetch(path, options);
      if (input.id !== review) return response;
      if (input.action === 'progress' && trace.progress === null && response.ok) {
        const { status, publication } = await response.clone().json();
        if (status === 'approved' && !publication) {
          trace.progress = response.status;
          await progress.promise;
          const json = response.json.bind(response);
          response.json = async () => {
            const result = await json();
            setTimeout(() => { trace.progressDelivered = true; }, 0);
            return result;
          };
        }
      }
      if (input.action === 'publish') trace.publish.push(response.status);
      if (input.action === 'compare' && trace.publish.includes(200)) {
        trace.comparison = response.status;
        await comparison.promise;
      }
      return response;
    };
  })()`);
  return {
    progressReady: () => browser.ready('window.biPublicationRace.trace.progress === 200'),
    async releaseComparison() {
      await browser.ready('window.biPublicationRace.trace.comparison === 200');
      await browser.evaluate('window.biPublicationRace.releaseComparison()');
    },
    async releaseProgress() {
      await browser.evaluate('window.biPublicationRace.releaseProgress()');
      await browser.ready('window.biPublicationRace.trace.progressDelivered');
    },
    trace: () => browser.evaluate('window.biPublicationRace.trace'),
    restore: () => browser.evaluate('window.biPublicationRace.restore()'),
  };
}

async function finish(browser: Browser, api: API, locale: Locale, review: { id: string; vault: string },
  domain?: string, captureReview?: () => Promise<void>, publishFromBuilder = false,
  onPublicationRace?: (trace: unknown) => void) {
  // Closing a review refreshes the builder run before the button can reopen it.
  await browser.ready('document.querySelector("#bi-builder-review:enabled")?.checkVisibility()');
  const zh = locale === 'zh-TW';
  const publishButton = '#bi-builder-publish-review';
  const reason = '#bi-builder-publish-reason';
  if (publishFromBuilder) {
    await browser.ready(`document.querySelector('${reason}')?.textContent.includes(${JSON.stringify(zh ? '未決定' : 'awaiting a decision')})`);
    assert.equal(await browser.evaluate(`document.querySelector('${publishButton}').disabled`), true);
    await showStage(browser, 'publish');
    assert.equal(await browser.evaluate(`document.querySelector('${publishButton}').checkVisibility()`), true);
  }
  await click(browser, publishFromBuilder ? '#bi-builder-step-review' : '#bi-builder-review');
  await browser.ready('document.querySelector("#review-cards-select-all")?.checkVisibility()');
  assert.equal(await browser.evaluate('document.querySelector("#review-card-workspace").dataset.reviewId'), review.id);
  if (domain) {
    await click(browser, '#review-cards-select-all');
    await click(browser, '#review-cards-apply-selected');
    await browser.ready("document.querySelector('.review-actions button[data-review-approve]')?.disabled === false");
    await chooseOption(browser, '#bi-review-domain', domain);
    assert.equal(await browser.evaluate(`(() => {
      const save = document.querySelector('#bi-review-domain-save');
      const approve = [...save.closest('.feature-preview').querySelectorAll('.review-actions button')]
        .find(button => button.textContent === ${JSON.stringify(labelInLocale('核准', locale))});
      save.click();
      return approve.disabled;
    })()`), true, 'Review decisions must wait for the domain edit to finish');
    await browser.ready('document.querySelector("#bi-review-domain")?.value === ' + JSON.stringify(domain) +
      ' && document.querySelector(".review-domains")?.innerText.includes(' +
      JSON.stringify(locale === 'zh-TW' ? '由擁有者指派' : 'Assigned by the owner') + ')');
  }
  await captureReview?.();
  if (!domain) {
    await click(browser, '#review-cards-select-all');
    await click(browser, '#review-cards-apply-selected');
  }
  if (publishFromBuilder) {
    await browser.ready(`document.querySelector('${reason}')?.textContent.includes(${JSON.stringify(zh ? '核准審核項目' : 'Approve the review')})`);
    assert.match(await builderText(browser, 'review-progress'), zh ? /已決定 1／1 張 · 剩餘 0 張/ : /Decided 1 of 1 · Remaining 0/);
  }
  await reviewAction(browser, labelInLocale('核准', locale));
  await browser.ready('[...document.querySelectorAll("#chat-files .feature-preview button")].some(button => ' +
    'button.textContent === ' + JSON.stringify(labelInLocale('發布', locale)) + ' && button.checkVisibility())');
  const { reviews } = await (await api.get(endpoint)).json();
  const approved = reviews.find(({ id }: { id: string }) => id === review.id);
  assert.equal(approved.status, 'approved');
  assert.equal(approved.publication, null);
  const publishInWorkbench = '#review-card-workspace [data-bi-review-publish].bi-primary';
  await browser.ready(`document.querySelector('${publishInWorkbench}')?.checkVisibility()`);
  assert.match(await nodeText(browser, '#review-card-workspace .bi-publication'), zh ? /卡片與證據/ : /cards and evidence/);
  if (publishFromBuilder) await closePreview(browser);
  await browser.evaluate('window.publishConfirm = window.confirm; window.confirm = text => { window.publishPrompt = text; return false; }');
  const trigger = publishFromBuilder ? (zh ? publishButton : '#bi-builder-step-publish') : publishInWorkbench;
  if (publishFromBuilder) {
    await browser.ready(`document.querySelector('${publishButton}:enabled')?.checkVisibility()`);
    assert.match(await builderText(browser, 'step-publish'), zh ? /可開始/ : /Ready/);
  }
  await click(browser, trigger);
  assert.match(await browser.evaluate<string>('window.publishPrompt'), zh ? /已核准/ : /approved changes/);
  assert.equal((await (await api.get(endpoint)).json()).reviews.find(({ id }: { id: string }) => id === review.id).publication, null);
  const race = onPublicationRace && await delayPublicationRefreshes(browser, review.id);
  try {
    await race?.progressReady();
    await browser.evaluate('window.confirm = () => true');
    await click(browser, trigger);
    await browser.evaluate('window.confirm = window.publishConfirm');
    if (!publishFromBuilder) {
      await browser.ready(`document.querySelector('#review-card-workspace .bi-publication')?.innerText.includes(${JSON.stringify(zh ? '已發布 v' : 'Published v')})`);
      await race?.releaseComparison();
      await closePreview(browser);
    }
    await browser.ready('document.querySelector("#bi-builder-publish-panel")?.checkVisibility()');
    await browser.ready('document.querySelector("#bi-builder-summary")?.textContent.includes(' +
      JSON.stringify(locale === 'en' ? 'published' : '已發布') + ')');
    if (race) {
      await browser.ready('document.querySelector("#bi-builder-export-knowledge:enabled")?.checkVisibility()');
      await browser.ready('document.querySelector("#bi-builder-publish-reason")?.textContent.includes("Published v1")');
      await race.releaseProgress();
      assert.match(await builderText(browser, 'publish-reason'), /Published v1/);
      assert.equal(await browser.evaluate('document.querySelector("#bi-builder-export-knowledge:enabled")?.checkVisibility()'), true);
      assert.deepEqual(await race.trace(), { progress: 200, publish: [200], comparison: 200, progressDelivered: true });
    }
  } finally {
    if (race) {
      onPublicationRace?.(await race.trace());
      await race.restore();
    }
  }
  if (publishFromBuilder) {
    assert.match(await builderText(browser, 'publish-reason'), zh ? /已發布 v1/ : /Published v1/);
    await click(browser, '#bi-builder-review');
    await browser.ready(`document.querySelector('#review-card-workspace .bi-publication button.knowledge-reference')?.checkVisibility()`);
    await click(browser, '#review-card-workspace .bi-publication button.knowledge-reference');
    await browser.ready(`document.querySelector('#vault')?.value === ${JSON.stringify(review.vault)} && document.querySelector('#knowledge-title').checkVisibility()`);
  }
}

async function bind(api: API, vaults: string[]) {
  const { agent } = await (await api.get('/api/agents/main')).json();
  return api.post('/api/agents/main', { action: 'edit', revision: agent.revision, knowledgeReads: vaults });
}

test('round-trips an AEP Trend, article images, scoped Skill, selection and Verify in both locales', { timeout: 300_000 }, async () => {
  const root = dataDirectory();
  const fixture = ownerTrendExport(join(root, 'trend-export'));
  const profile = join(root, 'profile');
  const audit = join(root, 'audit');
  mkdirSync(profile);
  mkdirSync(audit);
  const chart = join(root, 'chart.pdf');
  const graphic = [
    ['fixture', 'Flight laboratory readings', '0.10 0.46 0.44 RG 5 w 52 50 m 172 120 l 282 94 l 405 162 l 550 120 l S'],
    ['lazy', 'Trial equipment', '0.24 0.37 0.64 rg 50 70 205 96 re f 335 70 205 96 re f 0.9 0.94 0.99 rg 90 105 125 22 re f 375 105 125 22 re f'],
    ['picture', 'Deployment regions', '0.36 0.31 0.59 rg 52 86 145 68 re f 232 86 145 68 re f 412 86 145 68 re f'],
    ['chart', chartQuote, '0.10 0.35 0.60 rg 52 42 130 76 re f 238 42 130 116 re f 423 42 130 152 re f'],
  ];
  const vector = pdf(graphic.map(([, label, commands]) => 'BT /F1 22 Tf 50 233 Td (' + label + ') Tj ET\n' + commands))
    .toString('ascii').replaceAll('612 792', '612 282');
  writeFileSync(chart, vector, 'ascii');
  const images = new Map(graphic.map(([name], index) => ['/' + name + '.png', execFileSync(process.env.OEP_PYTHON || 'python', ['-I', '-B', '-c',
    'import sys; from pathlib import Path; sys.path.insert(0, sys.argv[1]); from raster import PdfRaster; raster = PdfRaster(Path(sys.argv[2]).read_bytes()); sys.stdout.buffer.write(raster.page(int(sys.argv[3]), 1024 * 1024)); raster.close()',
    resolve('plugins/bi-knowledge/payload'), chart, String(index + 1)], { windowsHide: true, maxBuffer: 1024 * 1024 })]));
  const previewRequests: string[] = [];
  const previewServer = createHTTPServer((request, response) => {
    previewRequests.push(request.url ?? '');
    response.writeHead(200, { 'content-type': 'image/png' }).end(images.get('/fixture.png'));
  });
  await new Promise<void>(resolve => previewServer.listen(0, '127.0.0.1', resolve));
  const previewResource = `http://127.0.0.1:${(previewServer.address() as AddressInfo).port}/preview-only.png`;
  const web = await fixturePage(root, undefined, { html: 'owner-trend.html', images, previewResource });
  const customSkill = '# Synthetic optics instructions\n\n- Keep supported findings.\n- Cite each original passage.';
  const modelAnswer = 'Initial optics trials succeeded at three laboratories.';
  const usedSkills: string[] = [];
  const gateway: typeof fetch = async (_target, init) => {
    const wire = JSON.parse(String(init?.body)) as WireRequest & { max_tokens: number };
    const user = wire.messages.find(({ role }) => role === 'user')?.content;
    if (Array.isArray(user)) {
      return wire.max_tokens === 256 ? Response.json({ choices: [{ message: { content: 'red green blue yellow' } }] }) :
        reply({ text: chartQuote + '\nSeries\nUnits\nTrial\n42', table: { columns: ['Series', 'Units'], rows: [['Trial', '42']] } });
    }
    const input = JSON.parse(String(user));
    if (input.question) {
      const passage = input.evidence.find(({ text }: { text: string }) => text.includes(trendQuote));
      return passage ? reply({ state: 'answer', answer: modelAnswer, citations: [{ passageID: passage.id, quote: trendQuote }] }) : reply({ state: 'abstain' });
    }
    const segments = input.segments as { id: string; text: string }[];
    usedSkills.push(input.extractionSkill);
    assert.deepEqual(input.narrativeFields, ['stage', 'time_to_demand', 'our_fit', 'confidence', 'body', 'summary', 'review_due']);
    assert.ok(!input.fields.includes('domain') && !input.fields.includes('updated'));
    const cite = (value: string | number, quote: string, basis = 'fact') =>
      ({ value, quote, basis, segment: segments.find(({ text }) => text.includes(quote))!.id });
    return reply({ candidates: [
      { name: 'SYN-TREND', fields: {
        name: cite('SYN-TREND', trendQuote), stage: cite('early adoption', trendQuote, 'inference'),
        time_to_demand: cite('6-18m', trendQuote, 'inference'), our_fit: cite(4, trendQuote, 'inference'),
        confidence: cite('assumed', trendQuote, 'inference'), body: cite('Early trials point to wider adoption.', trendQuote, 'inference'),
        summary: cite('Laboratories are preparing deployments.', trendQuote, 'inference'),
        review_due: cite('2027-03-11', trendQuote, 'inference'), published: cite('2026-11-26', trendDateQuote),
        output_count: cite(42, chartQuote), status: cite('pilot', trendQuote),
      } },
      { name: 'SYN-EXTRA', fields: { name: cite('SYN-EXTRA', 'SYN-EXTRA optics entered an early pilot.') } },
      { name: 'SYN-KEEP', fields: { name: cite('SYN-KEEP', 'SYN-KEEP optics is in a separate pilot.') } },
    ] });
  };
  const runtime = await startRuntime(audit, { url: 'http://example.invalid/v1', key: randomUUID(), alias: 'gpt-5.4-synthetic-optics',
    fetch: gateway, isolatedJob: true }, profile);
  const adapter = await startAdapter(root, runtime, () => {}, false, undefined, undefined, undefined, undefined,
    async () => [fixture], { fetchBiPage: web.fetchBiPage });
  const browser = await chromium(join(root, 'trend-chromium'));
  const visible = (selector: string) => {
    const node = 'document.querySelector(' + JSON.stringify(selector) + ')';
    return browser.ready(node + '?.checkVisibility() && !' + node + '.matches(":disabled")', 60_000);
  };
  const panel = (name: string) => '#chat-files .feature-preview:not([hidden]) [data-bi-markdown="' + name + '"]';
  const value = (selector: string) => browser.evaluate<string>('document.querySelector(' + JSON.stringify(selector) + ').value');
  const htmlView = activePreview + ' .bi-source-views button:first-child';
  const convertedView = activePreview + ' .bi-source-views button:last-child';
  const frame = activePreview + ' iframe.html-preview';
  const frameReady = () => browser.ready(`document.querySelector(${JSON.stringify(frame)})?.dataset.loaded === 'true'`);
  const capture = async (locale: Locale, view: string) => {
    const output = process.env.OEP_BI_OWNER_SCREENSHOTS;
    if (!output) return;
    mkdirSync(output, { recursive: true });
    const { data } = await browser.command<{ data: string }>('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(output, locale + '-' + view + '.png'), Buffer.from(data, 'base64'));
  };
  const pluginRoute = '/api/plugins/' + plugin;
  const pageRoute = pluginRoute + '/pages/oep.bi-knowledge.build/' + verifyPackage(readFileSync(archive)).digest;
  async function rpc<T>(method: string, params = {}) {
    return browser.evaluate<T>(`(async () => {
      const { request } = await import('/api.js');
      const { token } = await (window.__candidateGrant ??= request(${JSON.stringify(pageRoute)}));
      try {
        return await request(${JSON.stringify(pluginRoute + '/runtime')}, {
          data: ${JSON.stringify({ method, params })}, pluginToken: token,
        });
      } catch (error) {
        if (error.status === 422) return { status: error.status };
        throw error;
      }
    })()`);
  }
  try {
    await install(browser, adapter.pairURL());
    await browser.command('Emulation.setDeviceMetricsOverride', { width: 1450, height: 1240, deviceScaleFactor: 1, mobile: false });
    for (const locale of ['zh-TW', 'en'] as const) {
      const zh = locale === 'zh-TW';
      await selectLocale(browser, locale, '#menu-locale');
      await openBuilder(browser);
      await showStage(browser, 'sources');
      await visible('#bi-builder-import-workspace');
      if (!await browser.evaluate('document.querySelector("#bi-builder-consent").checked')) await click(browser, '#bi-builder-consent');
      await click(browser, '#bi-builder-import-workspace');
      await sourceFeedback(browser, 'Synthetic domain packs', 60_000);
      await chooseScope(browser, 'aerospace');
      await showStage(browser, 'ingest');
      await openSettings(browser, 'ingest');
      await visible('#bi-builder-open-skill');
      assert.match(await builderText(browser, 'skill-origin'), zh ? /內建預設/ : /Built-in default/);
      assert.equal(await builderText(browser, 'open-skill'), zh ? '開啟 Skill' : 'Open Skill');
      await pressButton(browser, '#bi-builder-open-skill', 'Enter');
      await visible(skillControl('preview'));
      assert.equal(await nodeText(browser, activePanelTab), zh ? '預設證據擷取規則' : 'Default evidence-based extraction');
      await capture(locale, 'skill-default');
      await click(browser, skillControl('edit'));
      const defaultSkill = await value(skillControl('skill'));
      assert.match(defaultSkill, /Quote the original passage/);
      assert.equal(await browser.evaluate(`document.querySelector('${skillControl('skill')}').wrap`), 'soft');
      await fill(browser, skillControl('skill'), customSkill);
      assert.match(await nodeText(browser, activePreview + ' .bi-skill-markdown'), zh ? /尚未儲存/ : /unsaved changes/);
      await click(browser, skillControl('preview'));
      assert.equal(await nodeText(browser, activePreview + ' .bi-markdown-preview h2'), 'Synthetic optics instructions');
      assert.deepEqual(await browser.evaluate(`[...document.querySelectorAll('${activePreview} .bi-markdown-preview li')].map(li => li.textContent)`),
        ['Keep supported findings.', 'Cite each original passage.']);
      await click(browser, skillControl('save-skill'));
      await browser.ready(`document.querySelector('${skillControl('save-skill')}')?.disabled &&
        !document.querySelector('#bi-builder-open-skill').disabled`);
      await openSettings(browser, 'ingest');
      assert.match(await builderText(browser, 'skill-origin'), zh ? /已自訂/ : /Customized/);
      await chooseScope(browser, 'robotics');
      await click(browser, '#bi-builder-open-skill');
      await click(browser, skillControl('edit'));
      assert.notEqual(await value(skillControl('skill')), customSkill);
      await openSettings(browser, 'ingest');
      await chooseScope(browser, 'aerospace');
      await click(browser, '#bi-builder-open-skill');
      await click(browser, skillControl('edit'));
      assert.equal(await value(skillControl('skill')), customSkill);
      await closePreview(browser);

      await showStage(browser, 'convert');
      await openSettings(browser, 'convert');
      const clutter = '#bi-builder-remove-clutter';
      assert.equal(await browser.evaluate(`document.querySelector('${clutter}').checked`), true);
      assert.equal(await browser.evaluate(`document.querySelector('${clutter}').labels[0].textContent`),
        zh ? '移除廣告與頁面雜訊' : 'Remove ads and page clutter');
      await chooseOption(browser, '#bi-builder-ocr-mode', 'model');
      await click(browser, '#bi-builder-save-convert');
      await visible('#bi-builder-save-convert');
      await closePreview(browser);
      await fill(browser, '#bi-builder-url', url);
      await click(browser, '#bi-builder-run');
      await visible('#bi-builder-run-ingest');
      assert.match(await builderText(browser, 'report'),
        zh ? /已移除 2 個廣告或頁面雜訊區塊/ : /Removed 2 ad or page clutter blocks/);
      await browser.ready('[...document.querySelectorAll("#bi-builder-source-preview img")].filter(img => img.naturalWidth).length === 7');
      assert.match(await builderText(browser, 'source-preview'), /Figure 1\. Flight laboratory readings/);
      assert.match(await builderText(browser, 'source-preview'), /Figure 2\. Optics deployment chart/);
      const tables = await browser.evaluate<string[]>('[...document.querySelectorAll("#bi-builder-source-preview table")].map(table => table.textContent)');
      assert.equal(tables.length, 4);
      assert.match(tables[0], /Optics \/ Units.*North \| West/);
      assert.match(tables[1], /Pilot42/);
      assert.match(tables[2], /Follow-up13/);
      assert.match(tables[3], /Trial42/);
      assert.equal(await browser.evaluate('document.querySelector("#bi-builder-source-preview td img").alt'), 'Embedded [photo] | thumbnail');
      await browser.evaluate('document.querySelector("#bi-builder-source-preview").scrollIntoView({ block: "center" })');
      await capture(locale, 'article-images');
      await click(browser, '#bi-builder-edit-conversion');
      await visible(panel('source'));
      const markdown = await value(panel('source'));
      assert.equal(markdown.match(/\]\(bi-asset:image:\d+\)/g)?.length, 7);
      assert.match(markdown, /output count is 42 units/);
      assert.equal(await nodeText(browser, htmlView), zh ? '原始網頁' : 'Original web page');
      assert.equal(await nodeText(browser, convertedView), zh ? '轉檔文字' : 'Converted text');
      const downloads = [...web.requests];
      await browser.evaluate(`(() => {
        const fetchAPI = window.fetch;
        window.fetch = async (...args) => {
          const response = await fetchAPI(...args);
          if (args[1]?.body && JSON.parse(args[1].body).method === 'bi.originalhtml') {
            window.fetch = fetchAPI;
            const { base64 } = await response.clone().json();
            window.originalHTML = [response.headers.get('Content-Type'), response.headers.get('X-Content-Type-Options'), base64];
          }
          return response;
        };
      })()`);
      await click(browser, htmlView);
      await frameReady();
      assert.deepEqual(await browser.evaluate('window.originalHTML'),
        ['application/json', 'nosniff', Buffer.from(web.html).toString('base64')]);
      assert.deepEqual(await browser.evaluate(`(() => {
        const iframe = document.querySelector(${JSON.stringify(frame)});
        return [iframe.getAttribute('sandbox'), iframe.contentDocument, iframe.hasAttribute('src')];
      })()`), ['', null, false]);
      const offline = await evaluateHTMLPreview(browser, `(() => ({
        origin: self.origin,
        heading: document.querySelector('h1').textContent,
        rowspan: document.querySelector('#trial-table th').rowSpan,
        forbidden: document.querySelectorAll('script,[onload],[onclick],svg,form,input,iframe,[ping],a[href],img[srcset],img[src^="http"]').length,
        images: [...document.images].filter(image => image.naturalWidth > 0 && image.src.startsWith('data:image/png')).length,
      }))()`, frame);
      assert.deepEqual(offline, { origin: 'null', heading: 'Synthetic optics outlook', rowspan: 2, forbidden: 0, images: 5 });
      assert.deepEqual(web.requests, downloads);
      assert.deepEqual(previewRequests, []);
      await click(browser, convertedView);
      assert.equal(await value(panel('source')), markdown);
      await click(browser, panel('preview'));
      await browser.ready('[...document.querySelectorAll("#chat-files .bi-markdown-preview img")].filter(img => img.naturalWidth).length === 7');
      assert.equal(await browser.evaluate('document.querySelectorAll("#chat-files .bi-markdown-preview table").length'), 4);
      await closePreview(browser);
      await click(browser, '#bi-builder-run-ingest');
      await visible('#bi-builder-candidate-list li button');
      await browser.ready('document.querySelectorAll("#bi-builder-candidate-list li").length === 3');
      assert.equal(usedSkills.at(-1), customSkill);
      assert.equal(await browser.evaluate('document.querySelector("#bi-builder-open-candidate")'), null);
      const trendRow = '#bi-builder-candidate-list li:first-child';
      assert.equal(await browser.evaluate('(() => { const row = document.querySelector("' + trendRow + ' button"); ' +
        'row.focus(); return document.activeElement === row && row.tabIndex === 0; })()'), true);
      await click(browser, trendRow);
      await visible(panel('card'));
      assert.equal(await nodeText(browser, '#panel-tabs [aria-selected="true"]'), 'SYN-TREND');
      const quoteGroups = await browser.evaluate<{ fields: string; text: string }[]>(
        `[...document.querySelectorAll('${candidateInfo} .bi-card-preview-quotes li')].map(row => ({ fields: row.querySelector("strong")?.textContent, text: row.textContent }))`);
      const sharedQuote = quoteGroups.filter(({ text }) => text.includes(trendQuote));
      assert.equal(sharedQuote.length, 1);
      assert.match(sharedQuote[0].fields, /name.*stage.*summary/);
      assert.match(sharedQuote[0].fields, zh ? /欄位 stage 的依據/ : /Evidence for stage/);
      const sourceLink = `[...document.querySelectorAll('${candidateInfo} .bi-card-preview-quotes li')].find(row => row.innerText.includes(${JSON.stringify(trendQuote)})).querySelector('button')`;
      assert.match(await browser.evaluate<string>(sourceLink + '.textContent'), zh ? /^查看原文第 \d+ 段$/ : /^View source paragraph \d+$/);
      await browser.evaluate(sourceLink + '.click()');
      await browser.ready(`document.querySelector('${activePreview} mark')?.textContent === ${JSON.stringify(trendQuote)}`);
      assert.equal(await browser.evaluate('document.querySelectorAll("#panel-tabs [role=tab]").length'), 2);
      await click(browser, htmlView);
      await frameReady();
      assert.deepEqual(await evaluateHTMLPreview(browser, `(() => {
        const marks = [...document.querySelectorAll('#outlook [data-preview-quote]')];
        const bounds = marks[0].getBoundingClientRect();
        return { text: marks.map(mark => mark.textContent).join(''), parts: marks.length,
          inView: bounds.bottom > 0 && bounds.top < innerHeight, scrolled: scrollY > innerHeight };
      })()`, frame), { text: trendQuote, parts: 3, inView: true, scrolled: true });
      await click(browser, convertedView);
      assert.equal(await nodeText(browser, activePreview + ' mark'), trendQuote);
      await click(browser, '#panel-tabs [role=tab]:first-child');
      const chartLink = sourceLink.replace(JSON.stringify(trendQuote), JSON.stringify(chartQuote));
      await browser.evaluate(chartLink + '.click()');
      await browser.ready(`document.querySelector('${activePreview} mark')?.textContent === ${JSON.stringify(chartQuote)}`);
      await click(browser, htmlView);
      await browser.ready(`document.querySelector(${JSON.stringify(htmlView)})?.disabled === true`);
      assert.equal(await nodeText(browser, activePreview + ' mark'), chartQuote);
      assert.equal(await browser.evaluate(`!!document.querySelector(${JSON.stringify(frame)})`), false);
      await click(browser, '#panel-tabs [role=tab]:first-child');
      await visible(panel('card'));
      const original = await value(panel('card'));
      assert.match(original, /type: "Trend"/);
      assert.match(original, /output_count.*42/);
      const changed = original.replace('fields:\n', 'fields:\n  "domain": "aerospace"\n')
        .replace(/(### confidence\n> SYN-TREND optics passed initial trials，) /, '$1\n> ');
      assert.match(changed, /### confidence\n> SYN-TREND optics passed initial trials，\n> with three labs/);
      await fill(browser, panel('card'), changed.replace('"42"', '"43"'));
      await click(browser, panel('save-card'));
      await visible('#chat-files [data-error="unsupported-value"]');
      assert.match(await browser.evaluate<string>('document.querySelector("#chat-files [data-error=unsupported-value]").textContent'), /output_count/);
      assert.equal(await browser.evaluate('document.querySelectorAll("#chat-files [data-error]").length'), 1);
      await visible(panel('repair-evidence'));
      await fill(browser, panel('card'), changed);
      await click(browser, panel('save-card'));
      await browser.ready('document.querySelector("#chat-files .bi-markdown-card > [role=status]")?.textContent.includes(' +
        JSON.stringify(zh ? '已儲存' : 'Saved') + ')');
      assert.equal(await browser.evaluate('document.querySelectorAll("#chat-files [data-error]").length'), 0);
      await capture(locale, 'trend-saved');
      await click(browser, panel('toggle-form'));
      await click(browser, '#chat-files details[data-field="our_fit"] summary');
      await fill(browser, '#chat-files details[data-field="our_fit"] textarea', '5');
      await browser.evaluate('document.querySelector("#chat-files details[data-field=our_fit] .bi-settings button:nth-last-child(2)").click()');
      await browser.ready('document.querySelector("#chat-files details[data-field=our_fit] summary")?.textContent.endsWith("5")');
      await closePreview(browser);
      const unselectedStyle = await browser.evaluate(`getComputedStyle(document.querySelector('${trendRow}')).backgroundColor`);
      await click(browser, '#bi-builder-candidate-select-all');
      assert.equal(await browser.evaluate('document.querySelectorAll("#bi-builder-candidate-list input:checked").length'), 3);
      assert.notEqual(await browser.evaluate(`getComputedStyle(document.querySelector('${trendRow}')).backgroundColor`), unselectedStyle);
      assert.notEqual(await browser.evaluate(`getComputedStyle(document.querySelector('${trendRow}')).borderTopColor`), 'rgba(0, 0, 0, 0)');
      await capture(locale, 'candidate-selection');
      await click(browser, '#bi-builder-candidate-select-all');
      assert.equal(await browser.evaluate('document.querySelectorAll("#bi-builder-candidate-list input:checked").length'), 0);
      const extra = '[...document.querySelectorAll("#bi-builder-candidate-list li")].find(row => row.textContent.includes("SYN-EXTRA"))';
      await browser.evaluate(extra + '.querySelector("input").click()');
      await browser.evaluate('window.confirm = message => { window.discardPrompt = message; return false; }');
      await click(browser, '#bi-builder-candidate-discard');
      assert.match(await browser.evaluate<string>('window.discardPrompt'), /1/);
      assert.equal(await browser.evaluate(extra + '.querySelector("input").disabled'), false);
      assert.equal(await browser.evaluate(`Boolean(document.querySelector('${discardDialog}'))`), false);
      await browser.evaluate('window.confirm = () => true');
      const keep = '[...document.querySelectorAll("#bi-builder-candidate-list li")].find(row => row.textContent.includes("SYN-KEEP"))';
      await browser.evaluate(keep + '.querySelector("input").click()');
      await click(browser, '#bi-builder-candidate-discard');
      await submitCandidateDiscard(browser, 'duplicate');
      await browser.ready(`document.querySelectorAll('${discardedList} li').length === 2 &&
        document.querySelector("#bi-builder-candidate-list li:first-child input:enabled")`);
      assert.equal(await builderText(browser, 'discarded-label'), zh ? '已捨棄（2）' : 'Discarded (2)');
      assert.equal(await browser.evaluate(`document.querySelector('${discardedGroup}').open`), false);
      const activeElement = await browser.evaluate<string>('document.activeElement.id');
      assert.equal(activeElement, 'bi-builder-discarded-label');
      await browser.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', text: '\r', windowsVirtualKeyCode: 13 });
      await browser.command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
      assert.equal(await browser.evaluate(`document.querySelector('${discardedGroup}').open`), true);
      assert.deepEqual(await browser.evaluate(`[...document.querySelectorAll('${discardedList} p')].map(p => p.textContent)`),
        Array(2).fill(zh ? '重複' : 'Duplicate'));
      assert.equal(await browser.evaluate(`[...document.querySelectorAll('${discardedList} time')].every(time =>
        time.textContent && Number.isFinite(Date.parse(time.dateTime)))`), true);
      await click(browser, '#bi-builder-run-summary');
      assert.equal(await builderText(browser, 'discard-counts'), zh ? '重複（2）' : 'Duplicate (2)');
      await closePreview(browser);

      const { runs } = await rpc<{ runs: ExtractionStatus[] }>('bi.catalog');
      const run = runs.find(({ candidates }) => candidates.some(item => item.name === 'SYN-EXTRA'))!;
      const [extraItem, keepItem] = ['SYN-EXTRA', 'SYN-KEEP'].map(name => run.candidates.find(item => item.name === name)!);
      const versions = [extraItem, keepItem].map(item => ({ id: item.id, version: item.decisions!.length }));
      const conversion = run.conversion?.revision ?? 0;
      const single = { id: run.id, candidate: extraItem.id, conversion, action: 'restore', version: versions[0].version };
      assert.deepEqual(await rpc('bi.correctcandidate', { ...single, version: single.version - 1 }), { status: 422 });
      assert.deepEqual(await rpc('bi.correctcandidate', { ...single, conversion: conversion + 1 }), { status: 422 });
      assert.deepEqual(await rpc('bi.selectcandidates', { id: run.id, action: 'restore', conversion, domain: 'aerospace',
        selection: [versions[0], { ...versions[1], version: versions[1].version - 1 }] }), { status: 422 });
      const unchanged = await rpc<ExtractionStatus>('bi.status', { id: run.id });
      assert.deepEqual(unchanged.candidates, run.candidates);
      for (const input of [{}, { reason: 'unknown' }, { reason: 'duplicate', note: 'Synthetic note' }, { reason: 'other', note: 3 }]) {
        const trend = run.candidates.find(item => item.name === 'SYN-TREND')!;
        assert.deepEqual(await rpc('bi.correctcandidate', { id: run.id, action: 'discard', conversion,
          candidate: trend.id, version: trend.decisions!.length, ...input }), { status: 422 });
      }
      assert.deepEqual((await rpc<ExtractionStatus>('bi.status', { id: run.id })).candidates, run.candidates);
      await click(browser, '#bi-builder-candidate-apply-accepted');
      await visible('#bi-builder-verify-run');
      assert.equal((await rpc<ExtractionStatus>('bi.status', { id: run.id })).canBenchmark, true);
      await showStage(browser, 'ingest');
      await click(browser, '#bi-builder-candidate-restore-all');
      await browser.ready(`document.querySelector('${discardedGroup}').hidden &&
        document.querySelectorAll('#bi-builder-candidate-list li').length === 3`);
      const restored = await rpc<ExtractionStatus>('bi.status', { id: run.id });
      assert.equal(restored.canBenchmark, undefined);
      assert.equal(restored.appliedCandidates, undefined);
      for (const item of [extraItem, keepItem]) {
        const decision = restored.candidates.find(({ id }) => id === item.id)!.decisions!.at(-1)!;
        assert.equal(decision.action, 'restore');
        assert.ok(Date.parse(decision.at) >= Date.parse(item.decisions!.at(-1)!.at));
        assert.deepEqual(restored.candidates.find(({ id }) => id === item.id), {
          ...item, state: 'pass', decisions: [...item.decisions!, { action: 'restore', at: decision.at }],
        });
      }
      await browser.evaluate(extra + '.querySelector("input").click()');
      await click(browser, '#bi-builder-candidate-discard');
      await submitCandidateDiscard(browser, 'irrelevant');
      await browser.ready(`document.querySelector('${discardedList} p')?.textContent === ${JSON.stringify(zh ? '不相關' : 'Irrelevant')}`);
      await visible('#bi-builder-candidate-apply-accepted');
      await click(browser, trendRow + ' input');
      await visible('#bi-builder-candidate-apply');
      await click(browser, '#bi-builder-candidate-apply');
      await visible('#bi-builder-verify-run');
      await openSettings(browser, 'testing');
      await fill(browser, '#bi-builder-benchmark-name', 'Synthetic Trend benchmark');
      await fill(browser, '#bi-builder-questions', 'What do SYN-TREND initial trials show? = initial trials\nWhat deployments did SYN-TREND report? = commercial shipments');
      await click(browser, '#bi-builder-save-testing');
      await visible('#bi-builder-save-testing');
      assert.match(await builderText(browser, 'saved-question-list'), /What do SYN-TREND initial trials show\?.*initial trials/s);
      await closePreview(browser);
      await click(browser, '#bi-builder-verify-run');
      await browser.ready('document.querySelectorAll("#bi-builder-verify-questions li[data-result=passed]").length === 1 && document.querySelectorAll("#bi-builder-verify-questions li[data-result=failed]").length === 1');
      try {
        await browser.ready('document.querySelector("#bi-builder-verify-dashboard .bi-statistics dd")?.textContent === "2"', 60_000);
      } catch (error) {
        const preview = await browser.evaluate('document.querySelector("#bi-builder-verify-dashboard").parentElement.innerText');
        throw new Error('Unexpected Verify Dashboard: ' + preview, { cause: error });
      }
      assert.match(await builderText(browser, 'verify-questions'), /commercial shipments/);
      assert.match(await builderText(browser, 'verify-questions'), new RegExp(modelAnswer));
      assert.match(await builderText(browser, 'verify-questions'), zh ? /跑完測試流程：是/ : /completed benchmark harness: Yes/);
      assert.equal(await browser.evaluate('document.querySelector("#bi-builder-extraction-report").checkVisibility()'), false);
      assert.equal(await browser.evaluate('document.querySelector("#bi-builder-save-ratings").disabled'), true);
      for (const rating of ['good', 'poor', 'fair']) {
        await click(browser, '#bi-builder-rate-all-' + rating);
        assert.deepEqual(await browser.evaluate('[...document.querySelectorAll("select[data-rating]")].map(input => input.value)'), [rating, rating]);
      }
      await chooseOption(browser, 'select[data-rating="0"]', 'good');
      await click(browser, '#bi-builder-save-ratings');
      await browser.ready('document.querySelector("#bi-builder-rating-score")?.textContent.includes("75/100")');
      await showView(browser, 'dashboard');
      await browser.ready('document.querySelector("#bi-builder-dashboard-summary .bi-rating-history meter")?.value === 75');
      await showView(browser, 'build');
      await click(browser, '#bi-builder-verify-run');
      await browser.ready('document.querySelector("select[data-rating]")?.value === "" && document.querySelector("#bi-builder-verify-run").disabled === false');
      await click(browser, '#bi-builder-rate-all-good');
      await click(browser, '#bi-builder-save-ratings');
      await browser.ready('document.querySelector("#bi-builder-rating-score")?.textContent.includes("100/100")');
      const ratedBase = await value('#bi-builder-schema');
      const ratedDocument = await browser.evaluate<number>('performance.timeOrigin');
      await browser.command('Page.reload', {});
      await browser.ready(`performance.timeOrigin !== ${ratedDocument} && document.querySelector(${JSON.stringify(entry)})?.disabled === false`);
      await openBuilder(browser);
      await chooseOption(browser, '#bi-builder-schema', ratedBase);
      await browser.ready('document.querySelector("#bi-builder-run").disabled === false');
      await showStage(browser, 'testing');
      await browser.ready('document.querySelector("#bi-builder-rating-score")?.textContent.includes("100/100")');
      await showView(browser, 'dashboard');
      await browser.ready('Array.from(document.querySelectorAll("#bi-builder-dashboard-summary .bi-rating-history meter")).slice(-2).map(el => el.value).join(",") === "75,100"');
      await showView(browser, 'build');
      await browser.evaluate('document.querySelector("#bi-builder-failed-questions").scrollIntoView({ block: "center" })');
      await capture(locale, 'verify-dashboard');
      await click(browser, '#bi-builder-failed-questions');
      assert.equal(await browser.evaluate('document.querySelectorAll("#bi-builder-verify-questions li").length'), 1);
      await click(browser, '#bi-builder-verify-questions li button');
      await visible(panel('card'));
      await closePreview(browser);
      await click(browser, '#bi-builder-verify-questions li button:last-child');
      await visible('#chat-files #bi-builder-questions');
      assert.match(await browser.evaluate<string>('(() => { const field = document.activeElement; return field.value.slice(field.selectionStart, field.selectionEnd); })()'), /commercial shipments/);
      await closePreview(browser);
      await click(browser, '#bi-builder-verify-dashboard-settings');
      await visible('#chat-files #bi-builder-save-dashboard');
      assert.match(await browser.evaluate<string>('document.querySelector("#chat-files #bi-builder-review-dashboard-configuration").innerText'), zh ? /AI 協助/ : /AI assist/i);
      await closePreview(browser);
      await click(browser, '#bi-builder-failed-questions');
      await chooseScope(browser, 'robotics');
      await showStage(browser, 'testing');
      assert.match(await builderText(browser, 'verify-questions'), /SYN-MACHINE/);
      assert.doesNotMatch(await builderText(browser, 'verify-questions'), /SYN-TREND/);
      await chooseScope(browser, 'aerospace');
      await showStage(browser, 'ingest');
      await openSettings(browser, 'ingest');
      await click(browser, '#bi-builder-open-skill');
      await click(browser, skillControl('reset-skill'));
      await browser.ready(`!document.querySelector('#bi-builder-open-skill').disabled &&
        document.querySelector('${skillControl('skill')}').value.includes('Quote the original passage')`);
      assert.equal(await value(skillControl('skill')), defaultSkill);
      await openSettings(browser, 'ingest');
      assert.match(await builderText(browser, 'skill-origin'), zh ? /內建預設/ : /Built-in default/);
      await closePreview(browser);
    }
    await showStage(browser, 'convert');
    await fill(browser, '#bi-builder-url', '');
    const upload = join(root, 'synthetic-optics.htm');
    cpSync('tests/fixtures/knowledge/owner-trend.html', upload);
    await selectFile(browser, '#bi-builder-file', upload);
    await click(browser, '#bi-builder-run');
    await visible('#bi-builder-run-ingest');
    await browser.ready('[...document.querySelectorAll("#bi-builder-source-preview img")].filter(img => img.naturalWidth).length === 3');
    await click(browser, '#bi-builder-edit-conversion');
    await visible(htmlView);
    await click(browser, htmlView);
    await frameReady();
    assert.equal(await evaluateHTMLPreview(browser, "document.querySelector('h1').textContent", frame), 'Synthetic optics outlook');
    await closePreview(browser);
    for (const image of ['/fixture.png', '/lazy.png', '/picture.png', '/chart.png']) assert.ok(web.requests.includes(image));
    assert.ok(!web.requests.some(path => /blocked|unused|ad\.png|unsafe\.svg/.test(path)));
  } finally {
    await browser.close();
    await adapter.close();
    await runtime.stop();
    await web.close();
    previewServer.closeAllConnections();
    await new Promise<void>(resolve => previewServer.close(() => resolve()));
  }
});

test('edits conversion and card Markdown, revalidates evidence and opens immutable citations in both locales',
  { timeout: 300_000 }, async () => {
    const root = dataDirectory();
    const profile = join(root, 'profile');
    const audit = join(root, 'audit');
    mkdirSync(profile);
    mkdirSync(audit);
    const file = join(root, 'synthetic-markdown.md');
    const originalQuote = 'SYN-MARKDOWN calibration uses 13 mm.';
    const editedQuote = 'SYN-MARKDOWN calibration uses 29 mm.';
    const context = 'Synthetic edited passage with **verified context**.';
    writeFileSync(file, '# Calibration\n\n' + originalQuote);
    const gateway: typeof fetch = async (_target, init) => {
      const wire = JSON.parse(String(init?.body)) as WireRequest;
      const input = JSON.parse(String(wire.messages.find(({ role }) => role === 'user')?.content));
      const segments = input.segments as { id: string; text: string }[] | undefined;
      if (!segments) return reply({ state: 'abstain' });
      const segment = segments.find(item => [originalQuote, editedQuote].some(quote => item.text.includes(quote)));
      const quote = segment?.text.includes(editedQuote) ? editedQuote : originalQuote;
      return reply({ candidates: segment ? [{ name: 'SYN-MARKDOWN', fields: { [input.fields[0]]: {
        value: quote.match(/\d+ mm/)![0], quote, segment: segment.id,
      } } }] : [] });
    };
    const runtime = await startRuntime(audit, { url: 'http://example.invalid/v1', key: randomUUID(), alias: 'synthetic-markdown',
      fetch: gateway, isolatedJob: true }, profile);
    const adapter = await startAdapter(root, runtime, () => {}, false, undefined, undefined, undefined, undefined, undefined,
      { version: '1.0.8' });
    const browser = await chromium(join(root, 'markdown-chromium'));
    const panel = (id: string) => `#chat-files .feature-preview:not([hidden]) [data-bi-markdown="${id}"]`;
    const visible = (selector: string) => browser.ready(`document.querySelector(${JSON.stringify(selector)})?.checkVisibility() &&
      !document.querySelector(${JSON.stringify(selector)}).matches(':disabled')`, 45_000);
    const clickEditor = async (id: string) => { await visible(panel(id)); await click(browser, panel(id)); };
    const editorValue = (id: string) => browser.evaluate<string>(`document.querySelector(${JSON.stringify(panel(id))}).value`);
    const activePanel = '#chat-files .feature-preview:not([hidden])';
    const noIdentifiers = /owner-markdown:|[a-f0-9]{40,}/i;
    async function assertReadable(selector: string, location: RegExp) {
      await visible(selector);
      const text = await browser.evaluate<string>(`document.querySelector(${JSON.stringify(selector)}).innerText`);
      assert.match(text, location, selector);
      assert.doesNotMatch(text, noIdentifiers, selector);
    }
    async function assertEditorRoom(id: string) {
      const metrics = await browser.evaluate<{ tall: boolean; wraps: boolean }>(`(() => {
        const input = document.querySelector(${JSON.stringify(panel(id))});
        return { tall: input.getBoundingClientRect().height >= innerHeight * .59,
          wraps: input.wrap === 'soft' && input.scrollWidth <= input.clientWidth + 1 };
      })()`);
      assert.deepEqual(metrics, { tall: true, wraps: true });
    }
    const capture = async (locale: Locale, view: string) => {
      const output = process.env.OEP_BI_MARKDOWN_SCREENSHOTS;
      if (!output) return;
      mkdirSync(output, { recursive: true });
      if (view === 'review') await browser.evaluate(`document.querySelector('.feature-preview:not([hidden]) .bi-review-card-title')
        .scrollIntoView({ block: 'start', inline: 'nearest' })`);
      const { data } = await browser.command<{ data: string }>('Page.captureScreenshot', { format: 'png' });
      writeFileSync(join(output, `${locale}-${view}-markdown.png`), Buffer.from(data, 'base64'));
    };
    async function validateDraft(control = '#bi-builder-run-testing') {
      await visible(control);
      await click(browser, control);
      await visible('#bi-builder-next-review');
    }
    async function expectError(text: string, code: string) {
      await fill(browser, panel('card'), text);
      await clickEditor('save-card');
      const error = `#chat-files .bi-markdown-issues [data-error="${code}"]`;
      await visible(error);
      await click(browser, error);
      const line = await browser.evaluate<number>(`Number(document.querySelector(${JSON.stringify(error)}).dataset.line)`);
      const caret = await browser.evaluate(`(() => {
        const editor = document.activeElement;
        return { focused: editor.matches(${JSON.stringify(panel('card'))}), line: editor.value.slice(0, editor.selectionStart).split('\\n').length,
          collapsed: editor.selectionStart === editor.selectionEnd };
      })()`);
      assert.deepEqual(caret, { focused: true, line, collapsed: true });
      assert.ok(await browser.evaluate(`parseFloat(document.querySelector('.bi-markdown-markers span')
        .style.getPropertyValue('--markdown-line-top')) >= 0`));
    }
    try {
      await install(browser, adapter.pairURL());
      const api = await webAPI(adapter.pairURL());
      await browser.command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 980, deviceScaleFactor: 1, mobile: false });
      for (const locale of ['zh-TW', 'en'] as const) {
        const zh = locale === 'zh-TW';
        const editedLocation = zh ? /修改版 · 第 2 段 · 第 \d+–\d+ 字/ : /Edited version · Paragraph 2 · Characters \d+–\d+/;
        const originalLocation = zh ? /原始轉檔 · 第 2 段/ : /Original conversion · Paragraph 2/;
        const title = 'Synthetic Markdown ' + locale;
        await selectLocale(browser, locale, '#menu-locale');
        await openBuilder(browser);
        await fill(browser, '#bi-builder-title', title);
        if (!await browser.evaluate('document.querySelector("#bi-builder-consent").checked')) await click(browser, '#bi-builder-consent');
        await click(browser, '#bi-builder-create-workspace');
        await sourceFeedback(browser, title);
        await showStage(browser, 'convert');
        await selectFile(browser, '#bi-builder-file', file);
        await click(browser, '#bi-builder-run');
        await visible('#bi-builder-run-ingest');
        await click(browser, '#bi-builder-run-ingest');
        await validateDraft();
        const stale = await stage(browser, api);

        await showStage(browser, 'convert');
        await click(browser, '#bi-builder-edit-conversion');
        await visible(panel('source'));
        await assertEditorRoom('source');
        assert.equal(await browser.evaluate(`document.querySelector(${JSON.stringify(activePanel + ' > h2')}).textContent`), 'synthetic-markdown.md');
        assert.match(await editorValue('source'), /13 mm/);
        await fill(browser, panel('source'), '# Calibration\n\n' + editedQuote + '\n' + context);
        await clickEditor('preview');
        assert.equal(await browser.evaluate('document.querySelector("#chat-files .bi-markdown-preview strong")?.textContent'), 'verified context');
        await clickEditor('save-source');
        await visible(panel('revert'));
        await browser.ready('document.querySelector("#chat-files .bi-markdown-diff ins")?.textContent.includes("29 mm")');
        await capture(locale, 'conversion');
        await assertReadable('#bi-builder-source-preview', editedLocation);
        assert.match(await builderText(browser, 'source-preview'), zh ? /重新擷取後再送審/ : /Run ingest again/);
        const oldRow = (await (await api.get(endpoint)).json()).reviews.find((row: { id: string }) => row.id === stale.id);
        assert.equal(oldRow.staleSource, 1);
        assert.equal((await api.post(endpoint, { action: 'approve', id: stale.id, edit: stale.edit })).status, 422);
        const oldCard = (JSON.parse(oldRow.draft).addCards ?? JSON.parse(oldRow.draft).repositorySnapshot.cards)[0].id;
        assert.equal((await api.post(endpoint + '/card-decisions', { id: stale.id, edit: stale.edit, cards: [oldCard], decision: 'accepted' })).status, 422);
        await closePreview(browser);
        await showStage(browser, 'publish');
        assert.equal(await browser.evaluate('document.querySelector("#bi-builder-publish-review").disabled'), true);
        assert.match(await builderText(browser, 'publish-reason'), zh ? /來源已變更，需重新送審/ : /source has changed/);
        await showStage(browser, 'convert');
        await visible('#bi-builder-run-ingest');
        await click(browser, '#bi-builder-run-ingest');
        await visible('#bi-builder-candidate-list button');
        await browser.ready('document.querySelector("#bi-builder-run-testing")?.checkVisibility()');
        await click(browser, '#bi-builder-candidate-list button');
        await visible(panel('card'));
        await assertEditorRoom('card');
        await assertReadable(candidateInfo, editedLocation);
        assert.equal(await browser.evaluate(`document.querySelector(${JSON.stringify(panel('edit'))}).getAttribute('aria-selected')`), 'true');
        assert.equal(await browser.evaluate(`document.querySelector(${JSON.stringify(panel('edit'))}).parentElement.getAttribute('role')`), 'tablist');
        assert.equal(await browser.evaluate(`document.querySelector(${JSON.stringify(panel('toggle-form'))}).parentElement
          .matches('.bi-markdown-tabs')`), true);
        const valid = await editorValue('card');
        assert.match(valid, editedLocation);
        assert.doesNotMatch(valid, noIdentifiers);
        assert.match(valid, /29 mm/);
        await expectError(valid.replace(/^---/, '---broken'), 'parse');
        await expectError(valid.replace(editedQuote, 'Invented calibration statement.'), 'invalid-quote');
        await expectError(valid.replace('"29 mm"', '"not in the quote"'), 'unsupported-value');
        await expectError(valid.replace(/fields:\n  .+\n/, 'fields: {}\n'), 'missing-evidence');
        await capture(locale, 'card-errors');

        const noQuote = valid.slice(0, valid.indexOf('\n### ')) + '\n';
        await fill(browser, panel('card'), noQuote);
        await clickEditor('select-source');
        await browser.ready('document.querySelector("#chat-files .bi-markdown-source mark")?.textContent === ' + JSON.stringify(editedQuote));
        await assertReadable(activePanel + ' .bi-markdown-source', editedLocation);
        await browser.evaluate(`(() => {
          const range = new Range();
          range.selectNodeContents(document.querySelector('#chat-files .bi-markdown-source mark'));
          const selection = getSelection();
          selection.removeAllRanges();
          selection.addRange(range);
        })()`);
        await clickEditor('insert-quote');
        const inserted = await editorValue('card');
        assert.match(inserted, new RegExp('> ' + editedQuote.replace('.', '\\.')));
        assert.match(inserted, /Locator: \d+ · /);
        assert.match(inserted, editedLocation);
        assert.doesNotMatch(inserted, noIdentifiers);
        const notes = inserted.replace('<!-- oep:evidence -->', '## Candidate notes\n\nSynthetic observation.\n\n<!-- oep:evidence -->');
        await fill(browser, panel('card'), notes);
        await clickEditor('toggle-form');
        assert.match(await browser.evaluate<string>('document.querySelector("#chat-files .bi-markdown-card > [role=status]").textContent'),
          zh ? /尚未儲存/ : /unsaved/);
        await clickEditor('toggle-form');
        assert.equal(await editorValue('card'), notes);
        await clickEditor('preview');
        await browser.ready('document.querySelector("#chat-files .bi-markdown-preview h3")?.textContent === "Candidate notes"');
        await assertReadable(candidateInfo, editedLocation);
        await clickEditor('edit');
        await clickEditor('save-card');
        await visible('#bi-builder-continue-ingest');
        assert.match(await editorValue('card'), /Candidate notes/);
        await clickEditor('discard');
        await browser.ready(`document.querySelector('${discardDialog}')?.open`);
        assert.equal(await browser.evaluate(`document.querySelector('${discardDialog} select').validity.valueMissing`), true);
        assert.equal(await browser.evaluate(`document.querySelector('${discardDialog} input').maxLength`), 200);
        const note = '<em>Synthetic note</em>';
        await submitCandidateDiscard(browser, 'other', '  ' + note + '\t\u0000\u202e' + 'x'.repeat(210));
        await browser.ready(`document.querySelector('${discardedList} p')?.textContent.includes('Synthetic note')`);
        await closePreview(browser);
        assert.equal(await browser.evaluate(`document.querySelector('${discardedGroup}').open`), false);
        await click(browser, discardedGroup + ' summary');
        assert.equal(await nodeText(browser, discardedList + ' p'), (zh ? '其他' : 'Other') + ' · ' + note + ' ' +
          'x'.repeat(199 - note.length));
        assert.equal(await browser.evaluate(`document.querySelector('${discardedList} em') === null`), true);
        await click(browser, discardedList + ' li > button');
        await visible('#bi-builder-candidate-list input');
        await click(browser, '#bi-builder-candidate-list input');
        await visible('#bi-builder-candidate-apply');
        await click(browser, '#bi-builder-candidate-apply');
        await validateDraft('#bi-builder-verify-run');
        const review = await stage(browser, api);
        assert.notEqual(review.id, stale.id);
        await click(browser, '#bi-builder-review');
        await visible('#review-cards-list [data-review-card] button');
        assert.equal(await browser.evaluate('document.querySelector(".bi-source-edited").textContent'),
          zh ? '來源已由擁有者修改' : 'Source edited by owner');
        await click(browser, '#review-cards-list [data-review-card] button');
        await visible(panel('card'));
        assert.match(await editorValue('card'), /Candidate notes/);
        assert.equal(await browser.evaluate(`document.querySelector(${JSON.stringify(panel('edit'))}).getAttribute('aria-selected')`), 'true');
        await fill(browser, panel('card'), (await editorValue('card')).replace('Candidate notes', 'Reviewed notes'));
        await clickEditor('save-card');
        await browser.ready(`document.querySelector(${JSON.stringify(panel('card'))})?.value.includes("Reviewed notes") &&
          !document.querySelector(${JSON.stringify(panel('save-card'))})?.disabled`);
        const comparison = await api.post(endpoint, { action: 'compare', id: review.id });
        assert.equal(comparison.status, 200);
        const snapshot = (await comparison.json()).candidate as Snapshot;
        assert.match(snapshot.cards[0].markdownBody!, /Reviewed notes/);
        const [{ locator }] = snapshot.passages;
        await clickEditor('preview');
        await browser.ready('document.querySelector("#chat-files .bi-card-preview-fields dd")?.textContent === "29 mm"');
        assert.equal(await browser.evaluate('document.querySelector("#chat-files .bi-card-preview-quotes blockquote")?.textContent'), editedQuote);
        await assertReadable(activePanel, editedLocation);
        assert.doesNotMatch(await browser.evaluate<string>('document.querySelector("#chat-files .bi-markdown-preview").innerText'),
          /Locator:|(?:type|title|fields):/);
        await capture(locale, 'review');
        await closePreview(browser);
        await finish(browser, api, locale, review, undefined, undefined, true);
        await openBuilder(browser);
        await showView(browser, 'cards');
        await chooseOption(browser, '#bi-builder-edition', 'published');
        await visible('#bi-builder-inspection-cards button');
        await click(browser, '#bi-builder-inspection-cards button');
        await visible('#bi-builder-inspection-card button');
        await click(browser, '#bi-builder-inspection-card button');
        await browser.ready('document.querySelector("#chat-files pre mark")?.textContent === ' + JSON.stringify(editedQuote) +
          ' && document.querySelector("#chat-files pre").textContent.includes("verified context")');
        await assertReadable(activePanel, editedLocation);
        await closePreview(browser);
        await showStage(browser, 'convert');
        await click(browser, '#bi-builder-edit-conversion');
        await clickEditor('revert');
        await browser.ready(`document.querySelector(${JSON.stringify(panel('source'))})?.value.includes("13 mm")`);
        assert.doesNotMatch(await editorValue('source'), /29 mm/);
        const persisted = await api.post('/api/knowledge/conversion-passage', { locator });
        assert.match((await persisted.json()).text, /29 mm.*\n.*verified context/);
        const published = (await (await api.get(endpoint)).json()).reviews.find((row: { id: string }) => row.id === review.id);
        assert.ok(published.publication);
        assert.equal(published.staleSource, 0);
        await closePreview(browser);
        await visible('#bi-builder-run-ingest');
        await click(browser, '#bi-builder-run-ingest');
        await visible('#bi-builder-run-testing');
        await click(browser, '#bi-builder-candidate-list button');
        await visible(panel('card'));
        assert.match(await editorValue('card'), /13 mm/);
        assert.match(await editorValue('card'), originalLocation);
        assert.doesNotMatch(await editorValue('card'), noIdentifiers);
        await clickEditor('discard');
        await submitCandidateDiscard(browser, 'irrelevant');
        await browser.ready(`document.querySelector('${discardedGroup} summary').textContent === ${JSON.stringify(zh ? '已捨棄（1）' : 'Discarded (1)')}`);
        await closePreview(browser);
      }
    } finally {
      await browser.close();
      await adapter.close();
      await runtime.stop();
    }
  });

test('preserves explicit HTTPS source domains, legacy conversions and review settings through a BI upgrade', { timeout: 300_000 }, async () => {
  const root = dataDirectory();
  const profile = join(root, 'profile');
  const audit = join(root, 'audit');
  mkdirSync(profile);
  mkdirSync(audit);
  const web = await fixturePage(root, secondWebFact);
  const runtime = await startRuntime(audit, { url: 'http://example.invalid/v1', key: randomUUID(), alias: 'synthetic-bi-upgrade',
    fetch: syntheticGateway, isolatedJob: true }, profile);
  const start = (version: string) => startAdapter(root, runtime, () => {}, false, undefined, undefined, undefined, undefined, undefined,
    { fetchBiPage: web.fetchBiPage, version });
  let adapter = await start('1.0.2');
  const browser = await chromium(join(root, 'chromium'));
  const verifyVisible = (id: string) => browser.ready(
    `document.querySelector('#bi-builder-${id}')?.checkVisibility() && !document.querySelector('#bi-builder-${id}').disabled`, 60_000);
  async function createBase(title: string) {
    await showStage(browser, 'sources');
    await fill(browser, '#bi-builder-title', title);
    if (!await browser.evaluate('document.querySelector("#bi-builder-consent").checked')) await click(browser, '#bi-builder-consent');
    await click(browser, '#bi-builder-create-workspace');
    await sourceFeedback(browser, `已建立「${title}」`);
    assert.equal(await browser.evaluate(`document.querySelector('${domainScope}').value`), '');
    assert.equal(await browser.evaluate(`document.querySelector('${domainScope} option[value=testing]')`), null);
    await openSettings(browser, 'domains');
    await chooseOption(browser, '#bi-builder-domain-picker', '');
    await fill(browser, '#bi-builder-domain-label', 'testing');
    await click(browser, '#bi-builder-save-domain');
    await browser.ready('[...document.querySelector("#bi-builder-domain-picker").options].some(option => option.value === "testing")');
    await closePreview(browser);
    await showStage(browser, 'convert');
  }
  async function verifyCandidates() {
    await click(browser, '#bi-builder-run-ingest');
    await verifyVisible('run-testing');
    await openCandidateTab(browser);
    assert.match(await nodeText(browser, candidateDomain), /依來源.*testing/);
    assert.doesNotMatch(await builderText(browser, 'candidate-list'), /未分類/);
  }
  async function configureTest(name: string, answer: string) {
    await click(browser, '#bi-builder-review-testing-settings');
    await browser.ready('document.querySelector("#chat-files #bi-builder-testing-configuration")?.checkVisibility()');
    await fill(browser, '#bi-builder-benchmark-name', name);
    await fill(browser, '#bi-builder-questions', 'What is the SYN-BETA calibration limit? = ' + answer);
    await fill(browser, '#bi-builder-threshold', '100');
    await click(browser, '#bi-builder-save-testing');
    await verifyVisible('save-testing');
    await closePreview(browser);
  }
  async function verifyReviewDomain(api: API, id: string) {
    const response = await api.post(endpoint, { action: 'compare', id });
    assert.equal(response.status, 200);
    const { candidate } = await response.json();
    assert.equal(candidate.cards.length, 2);
    assert.ok((candidate.cards as Snapshot['cards']).every(card =>
      card.domainAssignment?.id === 'testing' && card.domainAssignment.basis === 'hint'));
  }
  try {
    const previous = previousPackage(root, '1.3.0');
    // The 1.3.0 package predates this host release's compatibility range. Use its original host version for install.
    await install(browser, adapter.pairURL(), previous);
    await openBuilder(browser);
    await createBase('Synthetic testing before conversion');
    await fill(browser, '#bi-builder-url', url);
    await chooseScope(browser, 'testing');
    await openBuilder(browser);
    await showStage(browser, 'convert');
    assert.equal(await browser.evaluate(`document.querySelector('${domainScope}').selectedOptions[0].label`), 'testing');
    await click(browser, '#bi-builder-run');
    await verifyVisible('run-ingest');
    await verifyVisible('legacy-conversion');
    assert.match(await builderText(browser, 'source-preview'), /來源領域提示.*testing/);
    await verifyCandidates();
    await closePreview(browser);
    await click(browser, '#bi-builder-run-testing');
    await verifyVisible('next-review');
    let api = await webAPI(adapter.pairURL());
    const previousReview = await stage(browser, api);
    await verifyReviewDomain(api, previousReview.id);

    await createBase('Synthetic testing after conversion');
    await fill(browser, '#bi-builder-url', url);
    await click(browser, '#bi-builder-run');
    await verifyVisible('run-ingest');
    await adapter.close();
    // Seed the pre-extractor cache shape and page-chrome locator in this synthetic test database.
    {
      using db = new DatabaseSync(join(root, 'bi-documents.sqlite'));
      const row = db.prepare("SELECT id,status FROM runs WHERE state='converted' ORDER BY rowid DESC LIMIT 1").get()!;
      const run = JSON.parse(String(row.status));
      const document = db.prepare('SELECT projection FROM documents WHERE id=?').get(run.source.documentId)!;
      const projection = JSON.parse(String(document.projection));
      const legacyKey = sha256(canonical(['v1', 'html', '', run.source.sha256]));
      for (const segment of [...projection.segments, ...run.conversion.preview]) {
        if (segment.locator === '#limit') segment.locator = '#post-1654446';
      }
      db.prepare('INSERT INTO documents VALUES (?,?)').run(legacyKey, JSON.stringify(projection));
      run.source.documentId = legacyKey;
      delete run.source.originalHTML;
      db.prepare('DELETE FROM html_originals WHERE digest=?').run(run.source.sha256);
      delete run.source.requestedUrl;
      delete run.conversion.extractor;
      delete run.settingsKey;
      db.prepare('UPDATE runs SET status=? WHERE id=?').run(JSON.stringify(run), row.id);
    }
    adapter = await start('1.0.3');
    await browser.command('Page.navigate', { url: adapter.pairURL() });
    await browser.ready('document.querySelector("#connection").textContent === "已連線"');
    await click(browser, '#open-capabilities');
    const update = '[...document.querySelectorAll("#plugins-list button")].find(button => button.textContent === "從檔案更新")';
    await browser.ready(`${update}?.checkVisibility()`);
    await browser.evaluate(`${update}.click()`);
    await consentPlugin(browser, previousPackage(root, '1.6.3'));
    api = await webAPI(adapter.pairURL());
    const [updated] = await (await api.get('/api/plugins')).json();
    assert.equal(updated.version, '1.6.3');
    assert.equal(updated.previousVersion, '1.3.0');
    await verifyReviewDomain(api, previousReview.id);
    await openBuilder(browser);
    await browser.ready('[...document.querySelector("#bi-builder-schema").options].some(item => item.label === "Synthetic testing before conversion")');
    const workspace = await browser.evaluate<string>('[...document.querySelector("#bi-builder-schema").options].find(item => item.label === "Synthetic testing after conversion").value');
    await chooseOption(browser, '#bi-builder-schema', workspace);
    await verifyVisible('run-ingest');
    await verifyVisible('legacy-conversion');
    await click(browser, '#bi-builder-edit-source-hint');
    await chooseOption(browser, '#chat-files #bi-builder-source-hint', 'testing');
    await click(browser, '#bi-builder-save-source-hint');
    await browser.ready('document.querySelector("#bi-builder-source-preview").textContent.includes("testing")');
    await closePreview(browser);
    await chooseScope(browser, 'testing');
    await openBuilder(browser);
    await verifyVisible('run-ingest');
    assert.match(await builderText(browser, 'source-preview'), /來源領域提示.*testing/);
    await verifyCandidates();
    assert.match(await nodeText(browser, candidateInfo), /原始轉檔 · 第 2 段.*19 mm/s);
    assert.doesNotMatch(await nodeText(browser, candidateInfo), /#post-1654446/);
    await closePreview(browser);
    await click(browser, '#bi-builder-run-testing');
    await verifyVisible('next-review');
    await click(browser, '#bi-builder-next-review');
    await configureTest('Strict source checks', '999 mm');
    assert.equal(await browser.evaluate('document.querySelector("#bi-builder-submit").hidden'), true);
    await click(browser, '#bi-builder-review-run-testing');
    await browser.ready('document.querySelector("#bi-builder-report").textContent.includes("0/1")', 60_000);
    assert.equal(await browser.evaluate('document.querySelector("#bi-builder-submit").hidden'), true);
    await configureTest('Approved source checks', '19 mm');
    await click(browser, '#bi-builder-review-run-testing');
    await verifyVisible('submit');
    assert.match(await builderText(browser, 'report'), /Approved source checks.*1\/1.*100%/);
    await openSettings(browser, 'review-dashboard');
    await click(browser, '#bi-builder-dashboard-evidence');
    await click(browser, '#bi-builder-dashboard-types');
    await click(browser, '#bi-builder-dashboard-domains-up');
    await click(browser, '#bi-builder-dashboard-domains-up');
    await click(browser, '#bi-builder-dashboard-domains-up');
    for (const item of ['recent-signals', 'funnel', 'trend-priority', 'evidence-coverage']) {
      const selector = '#bi-builder-dashboard-analysis-' + item;
      if (await browser.evaluate(`document.querySelector('${selector}')?.checked`)) await click(browser, selector);
    }
    await click(browser, '#bi-builder-save-dashboard');
    await verifyVisible('save-dashboard');
    await closePreview(browser);
    const review = await stage(browser, api);
    assert.match(await builderText(browser, 'report'), /Approved source checks.*1\/1.*100%/);
    await verifyReviewDomain(api, review.id);
    {
      using db = new DatabaseSync(join(root, 'knowledge.sqlite'), { readOnly: true });
      const row = db.prepare('SELECT draft FROM reviews WHERE id=?').get(review.id)!;
      const draft = JSON.parse(String(row.draft));
      const change = { action: 'edit', id: review.id, edit: review.edit };
      assert.equal((await api.post(endpoint, { ...change, draft: { ...draft, biDashboard: ['types'] } })).status, 422);
      draft.evidence[0].end--;
      assert.equal((await api.post(endpoint, { ...change, draft })).status, 422);
    }
    await finish(browser, api, 'zh-TW', review, undefined, async () => {
      await browser.ready('document.querySelector("#chat-files #bi-review-domain")?.value === "testing"');
    });
    const store = runtime.knowledge!.reviewStore;
    const published = store.snapshot(review.vault)!;
    assert.ok(published.cards.every(card => card.domainAssignment?.id === 'testing'));
    assert.deepEqual(published.biDashboard, ['domains', 'overview']);
    assert.ok(published.passages.some(({ locator }) => locator === '#post-1654446'));
    await showView(browser, 'dashboard');
    await browser.ready('document.querySelector("#bi-builder-domain-counts")?.textContent.includes("testing")');
    assert.deepEqual(await browser.evaluate('[...document.querySelectorAll("[data-dashboard-view]")].map(el => el.dataset.dashboardView)'),
      ['domains', 'overview']);

    await showStage(browser, 'convert');
    await verifyVisible('legacy-conversion');
    const readerFrame = activePreview + ' iframe.html-preview';
    const readerReload = activePreview + ' #bi-builder-reader-reconvert';
    await click(browser, '#bi-builder-source-reader');
    await browser.ready(`document.querySelector('${readerReload}')?.checkVisibility()`);
    assert.match(await nodeText(browser, activePreview + ' p[role=status]'), /這次轉檔沒有儲存原始網頁。重新轉檔會再次讀取並儲存網頁/);
    assert.equal(await nodeText(browser, readerReload), '重新轉檔');
    const beforeReconvert = web.requests.length;
    await click(browser, readerReload);
    await browser.ready(`document.querySelector('${readerFrame}')?.dataset.loaded === 'true'`);
    assert.equal(web.requests.length, beforeReconvert + 1);
    assert.deepEqual(await evaluateHTMLPreview(browser, `[
      document.querySelector('h1').textContent,
      document.querySelector('img[alt="Calibration fixture"]').naturalWidth,
      self.origin
    ]`, readerFrame), ['Synthetic calibration', 2, 'null']);
    await closePreview(browser);
    await verifyVisible('run-ingest');
    assert.equal(await browser.evaluate('document.querySelector("#bi-builder-legacy-conversion")'), null);
    await click(browser, '#bi-builder-run-ingest');
    await browser.ready('document.querySelector("#bi-builder-candidate-list button") && !document.querySelector("#bi-builder-run-ingest").disabled', 60_000);
    await showStage(browser, 'ingest');
    await openCandidateTab(browser);
    assert.match(await nodeText(browser, candidateDomain), /依來源.*testing/);
    assert.match(await nodeText(browser, candidateInfo), /章節 limit/);
    assert.doesNotMatch(await nodeText(browser, candidateInfo), /#post-1654446/);
    await click(browser, activePreview + ' [data-bi-markdown=preview]');
    const quoteLink = `[...document.querySelectorAll('${candidateInfo} .bi-card-preview-quotes li')]
      .find(row => row.innerText.includes(${JSON.stringify(webFact)})).querySelector('button')`;
    await browser.evaluate(quoteLink + '.click()');
    await browser.ready(`document.querySelector('${activePreview} mark')?.textContent === ${JSON.stringify(webFact)}`);
    await click(browser, activePreview + ' .bi-source-views button:first-child');
    await browser.ready(`document.querySelector('${readerFrame}')?.dataset.loaded === 'true'`);
    assert.equal(await evaluateHTMLPreview(browser,
      "document.querySelector('#limit mark[data-preview-quote]').textContent", readerFrame), webFact);
    assert.deepEqual(store.snapshot(review.vault, published.publication.revision), published);
  } finally {
    await browser.close();
    await adapter.close();
    await runtime.stop();
    await web.close();
  }
});

test('installs BI Knowledge and publishes cited PDF, HTTPS and repository evidence through owner review', { timeout: 300_000 }, async (context) => {
  assert.ok(existsSync(archive), 'Build the BI plugin before this test');
  const root = dataDirectory();
  const profile = join(root, 'profile');
  const audit = join(root, 'audit');
  mkdirSync(profile);
  mkdirSync(audit);
  const fixture = join(root, 'export');
  biPluginRepository(fixture);
  const emptySchemas = join(root, 'empty-export', 'schemas');
  const invalid = join(root, 'unrelated-folder');
  mkdirSync(emptySchemas, { recursive: true });
  mkdirSync(invalid);
  const file = join(root, 'calibration.pdf');
  writeFileSync(file, pdf([stream('Synthetic calibration index.'), stream(pdfFact)]));
  const web = await fixturePage(root);
  const pickedLocales: Locale[] = [];
  const schemaPicks: { locale: Locale; path: string }[] = [];
  let schemaFolder = fixture;
  try {
    const runtime = await startRuntime(audit, { url: 'http://example.invalid/v1', key: randomUUID(), alias: 'synthetic-bi-plugin',
      fetch: syntheticGateway, isolatedJob: true }, profile);
    try {
      const start = () => startAdapter(root, runtime, () => {}, false, undefined, undefined, undefined, undefined,
        async (kind, locale, _signal, purpose) => {
          assert.equal(kind, 'folder');
          if (purpose === 'bi-schema') {
            schemaPicks.push({ locale, path: schemaFolder });
            return [schemaFolder];
          }
          assert.equal(purpose, 'bi-export');
          pickedLocales.push(locale);
          return [fixture];
        }, { fetchBiPage: web.fetchBiPage });
      let adapter = await start();
      try {
        let api = await webAPI(adapter.pairURL());
        const browser = await chromium(join(root, 'chromium'));
        let documents: string;
        let imported: string;
        const output = process.env.OEP_BI_SCREENSHOTS;
        async function capture(locale: Locale,
          step: number | 'dashboard' | 'cards' | 'schema' | 'review-benchmark' | 'review-dashboard' | 'domain-top-bar') {
          if (typeof step === 'number') {
            const stage = ['sources', 'convert', 'ingest', 'testing', 'review', 'publish'][step - 1];
            await browser.ready(`document.querySelector('#bi-builder-step-${stage}')?.getAttribute('aria-current') === 'step'`, 60_000);
          }
          if (!output) return;
          mkdirSync(output, { recursive: true });
          await browser.evaluate('document.activeElement.blur(); window.scrollTo(0, 0); document.querySelector("#work-area").scrollTop = 0');
          if (locale === 'en') {
            const focus = ({ 2: '#bi-builder-source-preview' } as Record<number, string>)[Number(step)];
            if (focus) await browser.evaluate(`document.querySelector(${JSON.stringify(focus)})?.scrollIntoView({ block: 'center' })`);
          }
          const { data } = await browser.command<{ data: string }>('Page.captureScreenshot', { format: 'png' });
          writeFileSync(join(output, locale + '-' + step + '.png'), Buffer.from(data, 'base64'));
        }
        try {
          async function settledSourceAction(control: 'folder' | 'create-workspace', expected: string) {
            // Selecting a folder and creating its workspace can both launch an isolated Python worker.
            await browser.ready(`document.querySelector('#bi-builder-${control}')?.disabled === false`, 60_000);
            const status = await builderText(browser, 'source-status');
            assert.ok(status.includes(expected), `Expected ${JSON.stringify(expected)}, received ${JSON.stringify(status)}`);
          }

          async function clickSourceAction(name: 'folder' | 'create-workspace', expected: string) {
            const button = `document.querySelector('#bi-builder-${name}')`;
            await browser.ready(`${button}?.checkVisibility() && !${button}.disabled`);
            assert.equal(await browser.evaluate(`(() => {
              const control = ${button};
              control.click();
              return control.disabled;
            })()`), true, `The ${name} action must start`);
            await settledSourceAction(name, expected);
          }

          await install(browser, adapter.pairURL(), previousPackage(root));
          assert.equal((await (await api.get('/api/plugins')).json())[0].version, '1.2.3');
          await openBuilder(browser);
          await fill(browser, '#bi-builder-title', 'Synthetic pre-update workspace');
          await clickSourceAction('create-workspace', '已建立「Synthetic pre-update workspace」');
          await showStage(browser, 'convert');
          await selectFile(browser, '#bi-builder-file', file);
          await click(browser, '#bi-builder-run');
          await browser.ready('document.querySelector("#bi-builder-run-ingest")?.checkVisibility() && !document.querySelector("#bi-builder-run-ingest").disabled', 60_000);
          await click(browser, '#open-capabilities');
          const update = '[...document.querySelectorAll("#plugins-list button")].find(button => button.textContent === "從檔案更新")';
          await browser.ready(`${update}?.checkVisibility()`);
          await browser.evaluate(`${update}.click()`);
          await consentPlugin(browser, previousPackage(root, '1.6.3'));
          const [upgraded] = await (await api.get('/api/plugins')).json();
          assert.equal(upgraded.version, '1.6.3');
          assert.equal(upgraded.previousVersion, '1.2.3');
          assert.equal(await browser.evaluate('document.querySelector("#bi-document-panel").hidden'), true);
          await openBuilder(browser);
          assert.match(await builderText(browser, 'schema'), /Synthetic pre-update workspace/);
          await browser.ready('document.querySelector("#bi-builder-run-ingest")?.checkVisibility() && !document.querySelector("#bi-builder-run-ingest").disabled');
          assert.match(await builderText(browser, 'report'), /已轉換 2 段/);
          await showStage(browser, 'ingest');
          await openSettings(browser, 'ingest');
          assert.match(await builderText(browser, 'schema-origin'), /尚未設定匯出卡片結構/);
          assert.equal(await browser.evaluate('document.querySelector("#chat-files #bi-builder-schemas").checkVisibility()'), true);
          await closePreview(browser);
          await showStage(browser, 'convert');
          await click(browser, '#bi-builder-run-ingest');
          await browser.ready('document.querySelector("#bi-builder-run-testing")?.checkVisibility() && !document.querySelector("#bi-builder-run-testing").disabled', 60_000);
          await openCandidateTab(browser);
          assert.match(await nodeText(browser, candidateInfo), /未分類/);
          await closePreview(browser);
          await showStage(browser, 'sources');
          await openSettings(browser, 'domains');
          await fill(browser, '#bi-builder-domain-label', 'testing');
          await click(browser, '#bi-builder-save-domain');
          await browser.ready('[...document.querySelector("#bi-builder-domain-picker").options].some(option => option.value === "testing")');
          await closePreview(browser);
          await showStage(browser, 'convert');
          await selectFile(browser, '#bi-builder-file', file);
          await chooseScope(browser, 'testing');
          await click(browser, '#bi-builder-run');
          await browser.ready('document.querySelector("#bi-builder-run-ingest")?.checkVisibility() && !document.querySelector("#bi-builder-run-ingest").disabled', 60_000);
          await click(browser, '#bi-builder-run-ingest');
          await browser.ready('document.querySelector("#bi-builder-run-testing")?.checkVisibility() && !document.querySelector("#bi-builder-run-testing").disabled', 60_000);
          await openCandidateTab(browser);
          assert.match(await nodeText(browser, candidateDomain), /testing/);
          await closePreview(browser);
          await showStage(browser, 'sources');
          await browser.ready('document.querySelector("#bi-builder-folder")?.checkVisibility() && !document.querySelector("#bi-builder-folder").disabled');
          await fill(browser, '#bi-builder-title', 'Synthetic named export');
          await clickSourceAction('folder', '已選取 BI 匯出資料夾');
          await showStage(browser, 'ingest');
          await openSettings(browser, 'ingest');
          assert.match(await builderText(browser, 'schema-origin'), /measurement@1\.0\.0\.json.*1\.0\.0/);
          await closePreview(browser);
          await showStage(browser, 'sources');
          await clickSourceAction('create-workspace', '已建立「Synthetic named export」');
          await openSettings(browser, 'domains');
          await browser.ready('Boolean(document.querySelector("#chat-files #bi-builder-domain-picker option[value=wireless]"))');
          await closePreview(browser);
          await showStage(browser, 'ingest');
          await openSettings(browser, 'ingest');
          async function importSchemas(source: string, expected: RegExp, locale: Locale = 'zh-TW') {
            const selector = 'document.querySelector("#bi-builder-schemas")';
            await browser.ready(`${selector}?.checkVisibility() && !${selector}.disabled`);
            schemaFolder = source;
            const picks = schemaPicks.length;
            const started = performance.now();
            assert.equal(await browser.evaluate(`(() => {
              const button = ${selector};
              button.click();
              return button.disabled;
            })()`), true, 'The schema import must start');
            await browser.ready(`${selector}?.disabled === false`, 60_000);
            assert.deepEqual(schemaPicks.slice(picks), [{ locale, path: source }]);
            assert.match(await builderText(browser, 'schema-status'), expected);
            context.diagnostic(`BI schema import completed in ${Math.round(performance.now() - started)} ms`);
          }
          await importSchemas(fixture, /已匯入 2 個卡片結構/);
          await importSchemas(join(fixture, 'schemas'), /已匯入 2 個卡片結構/);
          await importSchemas(emptySchemas, /請選擇 BI 匯出根目錄或其 schemas 資料夾/);
          const schemaFile = join(fixture, 'schemas', 'synthetic', 'measurement@1.0.0.json');
          const originalSchema = readFileSync(schemaFile, 'utf8');
          const { types, ...structure } = JSON.parse(originalSchema);
          writeFileSync(schemaFile, JSON.stringify({ ...structure, types: types.slice(0, 1) }));
          try { await importSchemas(fixture, /已匯入 1 個卡片結構/); }
          finally { writeFileSync(schemaFile, originalSchema); }
          schemaFolder = fixture;
          await chooseTemplate(browser, 'Calibration assessment');
          assert.match(await browser.evaluate<string>('document.querySelector("#bi-builder-field-rules").value'), /reading: Bench reading, str/);
          await chooseTemplate(browser, 'Calibration measurement');
          assert.match(await browser.evaluate<string>('document.querySelector("#bi-builder-field-rules").value'), /setting: Calibration limit, str/);
          await closePreview(browser);
          assert.equal(await builderText(browser, 'folder'), fixture);
          assert.deepEqual(pickedLocales, ['zh-TW']);
          await browser.evaluate('(() => { const schema = document.querySelector("#bi-builder-schema"); schema.selectedIndex = 0;' +
            'schema.dispatchEvent(new Event("change")); })()');
          await browser.ready('!document.querySelector("#bi-builder-schema").disabled');

          for (const locale of ['zh-TW', 'en'] as const) {
            if (locale === 'zh-TW' && output) {
              await browser.command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1024, deviceScaleFactor: 1, mobile: false });
            }
            if (locale === 'en') {
              await selectLocale(browser, 'en', '#menu-locale');
              await browser.command('Emulation.setDeviceMetricsOverride', { width: 390, height: 1180, deviceScaleFactor: 1, mobile: false });
            }
            await openBuilder(browser);
            if (locale === 'en') await chooseScope(browser, '');
            await showStage(browser, 'sources');
            await assertSourceActions(browser, locale);
            const title = locale === 'en' ? 'BI Knowledge' : 'BI 知識庫';
            assert.equal(await browser.evaluate('document.querySelector("#plugin-page-title").textContent'), title);
            assert.equal(await browser.evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
            assert.equal(await browser.evaluate('document.querySelectorAll("#bi-builder-steps button[aria-controls]").length'), 3);
            assert.equal(await browser.evaluate('document.querySelectorAll("#bi-builder-views [role=tab]").length'), 3);
            assert.equal(await browser.evaluate('[...document.querySelectorAll(".bi-builder section")].filter(section => section.checkVisibility()).length'), 1);
            if (locale === 'zh-TW') {
              assert.equal(await browser.evaluate('document.querySelector("#bi-builder-repository").hidden'), true);
              await clickSourceAction('folder', '已選取 BI 匯出資料夾');
              assert.equal(await builderText(browser, 'folder'), fixture);
              assert.deepEqual(pickedLocales, ['zh-TW', 'zh-TW']);
              await fill(browser, '#bi-builder-title', '');
              await clickSourceAction('create-workspace', '已建立「Synthetic calibration export」');
              await showStage(browser, 'convert');
              assert.equal(await browser.evaluate('document.querySelector("#bi-builder-repository").checkVisibility()'), true);
              await showStage(browser, 'ingest');
              await openSettings(browser, 'ingest');
              await importSchemas(fixture, /已匯入 2 個卡片結構/);
              await browser.ready('Array.from(document.querySelector("#bi-builder-schema").options).some(option => option.label === "synthetic/measurement/Measurement")');
              await closePreview(browser);
              await browser.evaluate('(() => { const schema = document.querySelector("#bi-builder-schema"); schema.value = ' +
                '[...schema.options].find(option => option.label === "synthetic/measurement/Measurement").value; schema.dispatchEvent(new Event("change")); })()');
              await browser.ready('!document.querySelector("#bi-builder-schema").disabled');
              await showStage(browser, 'sources');
              await click(browser, '#bi-builder-clear-folder');
              await fill(browser, '#bi-builder-title', '合成校準知識庫');
              await openSettings(browser, 'domains');
              await fill(browser, '#bi-builder-initial-domains', 'Lab');
              await closePreview(browser);
              await click(browser, '#bi-builder-consent');
              await clickSourceAction('create-workspace', '已建立「合成校準知識庫」');
            } else {
              for (const key of ['Enter', ' '] as const) {
                await browser.ready('document.querySelector("#bi-builder-folder")?.checkVisibility() && !document.querySelector("#bi-builder-folder").disabled');
                const picks = pickedLocales.length;
                await pressButton(browser, '#bi-builder-folder', key);
                await until(async () => pickedLocales.length > picks || undefined);
                await settledSourceAction('folder', 'BI export folder selected.');
                assert.equal(await builderText(browser, 'folder'), fixture);
              }
              assert.deepEqual(pickedLocales, ['zh-TW', 'zh-TW', 'en', 'en']);
            }
            await openSettings(browser, 'domains');
            const domainPanel = await builderText(browser, 'domains-configuration');
            assert.match(domainPanel, locale === 'zh-TW' ? /來源的領域提示優先/ : /A source domain hint takes precedence/);
            const added = locale === 'zh-TW' ? 'QA' : 'Field';
            const renamed = locale === 'zh-TW' ? 'Quality' : 'Field inspection';
            await fill(browser, '#bi-builder-domain-label', added);
            await click(browser, '#bi-builder-save-domain');
            await chooseOption(browser, '#bi-builder-domain-picker', added.toLowerCase());
            assert.equal(await browser.evaluate(`document.querySelector('${domainScope} option[value=${added.toLowerCase()}]').label`), added);
            await fill(browser, '#bi-builder-domain-label', renamed);
            await click(browser, '#bi-builder-save-domain');
            await browser.ready('document.querySelector("#bi-builder-domain-picker").selectedOptions[0]?.label === ' + JSON.stringify(renamed));
            await capture(locale, 1);
            await closePreview(browser);
            const domainControl = await browser.evaluate<{ visible: boolean; fits: boolean; label: string; manage: string;
              options: Record<string, string> }>(`(() => {
              const select = document.querySelector('${domainScope}');
              const manage = select.closest('.bi-command-bar').querySelector('#bi-builder-domains-settings');
              const row = select.closest('.bi-domain-row');
              return {
                visible: select.checkVisibility() && manage.checkVisibility(),
                fits: row.scrollWidth <= row.clientWidth,
                label: select.labels[0].querySelector('span').innerText,
                manage: manage.innerText,
                options: Object.fromEntries([...select.options].map(option => [option.value, option.label]))
              };
            })()`);
            assert.ok(domainControl.visible);
            assert.ok(domainControl.fits);
            assert.equal(domainControl.label, locale === 'zh-TW' ? '知識領域' : 'Knowledge domain');
            assert.equal(domainControl.manage, locale === 'zh-TW' ? '管理領域' : 'Manage domains');
            assert.equal(domainControl.options[''], locale === 'zh-TW' ? '全部領域' : 'All domains');
            assert.equal(domainControl.options.unclassified, locale === 'zh-TW' ? '未分類' : 'Unclassified');
            assert.equal(domainControl.options[added.toLowerCase()], renamed);
            await showStage(browser, 'ingest');
            await openSettings(browser, 'ingest');
            if (locale === 'en') {
              await importSchemas(invalid, /Choose the BI export root or its schemas folder/, 'en');
              schemaFolder = fixture;
            }
            const fieldRules = await browser.evaluate<string>('document.querySelector("#chat-files #bi-builder-field-rules").value');
            assert.match(fieldRules, /setting: Calibration limit, str; aliases: Limit; Preserve the reported units\./);
            if (locale === 'zh-TW') await fill(browser, '#bi-builder-field-rules', fieldRules + '\nname: Name, str');
            else assert.match(fieldRules, /name: Name, str/);
            await click(browser, '#bi-builder-save-ingest');
            await browser.ready('!document.querySelector("#bi-builder-save-ingest").disabled');
            await capture(locale, 'schema');
            await closePreview(browser);
            await showStage(browser, 'testing');
            await openSettings(browser, 'testing');
            await fill(browser, '#bi-builder-benchmark-name', locale === 'zh-TW' ? '校準值驗證' : 'Calibration check');
            await fill(browser, '#bi-builder-questions', locale === 'zh-TW'
              ? 'What is the SYN-ALPHA calibration limit? = 13 mm' : 'What is the SYN-BETA calibration limit? = 19 mm');
            await click(browser, '#bi-builder-save-testing');
            await browser.ready('!document.querySelector("#bi-builder-save-testing").disabled');
            await closePreview(browser);
            await showStage(browser, 'convert');
            assert.equal(await browser.evaluate('Boolean(document.querySelector("#bi-builder-source-domain-settings, #bi-builder-source-domain-summary"))'), false);
            if (locale === 'zh-TW') await selectFile(browser, '#bi-builder-file', file);
            else await fill(browser, '#bi-builder-url', url);
            assert.equal(await browser.evaluate(`document.querySelector('${domainScope}').value`), '');
            if (locale === 'zh-TW') await chooseScope(browser, 'lab');
            await capture(locale, 'domain-top-bar');
            await click(browser, locale === 'zh-TW' ? '#bi-builder-run' : '#bi-builder-auto');
            if (locale === 'zh-TW') await browser.ready('document.querySelector("#bi-builder-run-ingest")?.checkVisibility() && !document.querySelector("#bi-builder-run-ingest").disabled', 60_000);
            if (locale === 'zh-TW') {
              assert.match(await builderText(browser, 'report'), /已轉換 2 段/);
              await click(browser, '#bi-builder-original-pdf');
              await browser.ready("document.querySelector('#file-preview > div:not([hidden]) .pdf-paper')?.dataset.rendered === '1'");
              assert.equal(await browser.evaluate("document.querySelector('#file-preview .pdf-page-count')?.textContent"), '/ 2');
              await closePreview(browser);
              await click(browser, '#bi-builder-source-preview details:nth-of-type(2) summary');
              assert.match(await browser.evaluate<string>('document.querySelector("#bi-builder-source-preview").innerText'), /SYN-ALPHA calibration limit is 13 mm/);
              assert.match(await browser.evaluate<string>('document.querySelector("#bi-builder-source-preview").innerText'), /來源領域提示.*Lab/);
            } else {
              await browser.ready('document.querySelector("#bi-builder-next-review")?.checkVisibility() && !document.querySelector("#bi-builder-next-review").disabled', 60_000);
              await showStage(browser, 'convert');
              await browser.ready('document.querySelector("#bi-builder-source-preview summary")?.innerText === "Synthetic calibration"', 60_000);
              const titles = await browser.evaluate<string[]>('[...document.querySelectorAll("#bi-builder-source-preview summary")].map(node => node.innerText)');
              assert.deepEqual(titles, ['Synthetic calibration', 'Synthetic calibration', 'Measurements']);
              await click(browser, '#bi-builder-source-preview details:nth-of-type(3) summary');
            }
            await capture(locale, 2);
            if (locale === 'zh-TW') {
              await click(browser, '#bi-builder-run-ingest');
              await browser.ready('document.querySelector("#bi-builder-run-testing")?.checkVisibility() && !document.querySelector("#bi-builder-run-testing").disabled', 60_000);
              await openCandidateTab(browser);
              assert.match(await nodeText(browser, candidateInfo), /第 2 頁.*13 mm/s);
              assert.match(await nodeText(browser, candidateDomain), /依來源的領域提示/);
              await click(browser, activePreview + ' [data-candidate-domain-edit]');
              await browser.ready(`document.querySelector('${activePreview} [data-candidate-domain]')?.checkVisibility()`);
              await chooseOption(browser, activePreview + ' [data-candidate-domain]', 'qa');
              await click(browser, activePreview + ' [data-candidate-domain-save]');
              await browser.ready(`document.querySelector('${activePreview} [role=status]')?.innerText.includes('已儲存')`);
              await closePreview(browser);
              await chooseScope(browser, '');
              await openCandidateTab(browser);
              assert.match(await nodeText(browser, candidateInfo), /Quality/);
              assert.match(await nodeText(browser, candidateDomain), /由擁有者指派/);
            } else {
              await showStage(browser, 'ingest');
              await openCandidateTab(browser);
              assert.match(await nodeText(browser, candidateDomain), /verified source evidence names this domain/);
              await click(browser, activePreview + ' [data-candidate-domain-edit]');
              await browser.ready(`document.querySelector('${activePreview} [data-candidate-domain]')?.checkVisibility()`);
              await chooseOption(browser, activePreview + ' [data-candidate-domain]', 'field');
              await click(browser, activePreview + ' [data-candidate-domain-save]');
              await browser.ready(`document.querySelector('${activePreview} [role=status]')?.innerText.includes('saved')`);
              await closePreview(browser);
              await openCandidateTab(browser);
              assert.match(await nodeText(browser, candidateInfo), /Field inspection/);
              assert.match(await nodeText(browser, candidateDomain), /Assigned by the owner/);
            }
            await capture(locale, 3);
            await closePreview(browser);
            await click(browser, '#bi-builder-run-testing');
            await browser.ready('document.querySelector("#bi-builder-next-review")?.checkVisibility() && !document.querySelector("#bi-builder-next-review").disabled', 60_000);
            assert.match(await browser.evaluate<string>('document.querySelector("#bi-builder-report").textContent'),
              locale === 'zh-TW' ? /第 2 頁.*13 mm/s : /Section limit.*19 mm/s);
            assert.match(await builderText(browser, 'report'), /1\/1.*100%/s);
            await capture(locale, 4);
            if (output) {
              await click(browser, '#bi-builder-next-review');
              await click(browser, '#bi-builder-review-testing-settings');
              await browser.ready('document.querySelector("#chat-files #bi-builder-testing-configuration")?.checkVisibility()');
              await capture(locale, 'review-benchmark');
              await closePreview(browser);
              await openSettings(browser, 'review-dashboard');
              await capture(locale, 'review-dashboard');
              await closePreview(browser);
            }
            const review = await stage(browser, api);
            const compared = await (await api.post(endpoint, { action: 'compare', id: review.id })).json();
            assert.ok(compared.candidate.cards.some(({ type }: { type: string }) => type === 'Measurement'));
            if (locale === 'zh-TW') {
              documents = review.vault;
              assert.equal((await bind(api, [documents])).status, 400);
            } else assert.equal(review.vault, documents!);
            const finalDomain = locale === 'zh-TW' ? 'lab' : 'wireless';
            await finish(browser, api, locale, review, finalDomain, () => capture(locale, 5));
            await browser.ready('document.querySelector("#bi-builder-export-knowledge:enabled")?.checkVisibility()');
            await click(browser, '#bi-builder-export-knowledge');
            await browser.ready('document.querySelector("#knowledge-export-download")?.checkVisibility()');
            assert.equal(await browser.evaluate('document.querySelector("#knowledge-export-download").textContent'),
              locale === 'zh-TW' ? '下載知識庫檔案' : 'Download knowledge file');
            await closePreview(browser);
            const state = (await (await api.get(endpoint)).json()).reviews.find(({ id }: { id: string }) => id === review.id);
            const exported = await api.post('/api/capabilities/knowledge/export', { vault: review.vault, revision: state.publication });
            assert.equal(exported.status, 200);
            const archive = readPortable(Buffer.from(await exported.arrayBuffer()));
            assert.equal(archive.manifest.pluginVersion, upgraded.version);
            assert.equal(archive.snapshot.cards.some(card => card.domainAssignment?.id === finalDomain), true);
            assert.ok(archive.snapshot.biDashboard?.length);
            assert.ok(archive.benchmarks.bi.length);
            await capture(locale, 6);
            const cardName = locale === 'zh-TW' ? 'SYN-ALPHA' : 'SYN-BETA';
            const domainName = locale === 'zh-TW' ? 'Lab' : 'Wireless';
            await showView(browser, 'dashboard');
            await chooseOption(browser, '#bi-builder-edition', 'published');
            await browser.ready('document.querySelector("#bi-builder-domain-counts")?.innerText.includes(' + JSON.stringify(domainName) + ')');
            if (locale === 'zh-TW') assert.match(await builderText(browser, 'dashboard-summary'), /發布版本/);
            await chooseScope(browser, 'qa');
            await browser.ready('document.querySelector("#bi-builder-dashboard-summary .bi-statistics dd")?.textContent === "0"');
            await chooseScope(browser, finalDomain);
            await browser.ready('document.querySelector("#bi-builder-dashboard-summary .bi-statistics dd")?.textContent === "1"');
            await capture(locale, 'dashboard');
            await showView(browser, 'cards');
            await chooseScope(browser, 'qa');
            await browser.ready('document.querySelector("#bi-builder-inspection-cards")?.children.length === 0');
            await chooseScope(browser, finalDomain);
            await fill(browser, '#bi-builder-card-search', cardName);
            await click(browser, '#bi-builder-viewbody-cards form button');
            await browser.ready('document.querySelector("#bi-builder-inspection-cards button")?.innerText.includes(' + JSON.stringify(cardName) + ')');
            await click(browser, '#bi-builder-inspection-cards button');
            const locator = locale === 'zh-TW' ? '第 2 頁' : 'Section limit';
            await browser.ready('document.querySelector("#bi-builder-inspection-card")?.innerText.includes(' + JSON.stringify(locator) + ')');
            const card = await browser.evaluate<string>('document.querySelector("#bi-builder-inspection-card").innerText');
            assert.match(card, new RegExp(domainName));
            assert.ok(card.includes(locale === 'zh-TW' ? 'calibration.pdf' : url));
            assert.ok(card.includes(locale === 'zh-TW' ? pdfFact : webFact));
            await capture(locale, 'cards');
            if (locale === 'en') {
              await click(browser, '#bi-builder-inspection-card li button');
              const sourceFrame = activePreview + ' iframe.html-preview';
              const original = activePreview + ' .bi-source-views button:first-child';
              await browser.ready(`document.querySelector(${JSON.stringify(original)})?.textContent === 'Original web page'`);
              await click(browser, original);
              await browser.ready(`document.querySelector(${JSON.stringify(sourceFrame)})?.dataset.loaded === 'true'`);
              assert.equal(await evaluateHTMLPreview(browser, "document.querySelector('[data-preview-quote]').textContent", sourceFrame), webFact);
              await closePreview(browser);
              await showStage(browser, 'convert');
              assert.match(await builderText(browser, 'converted-sources'), /Synthetic calibration.*Automatically classified/);
            }
          }

          await showStage(browser, 'sources');
          await browser.ready('document.querySelector("#bi-builder-create-workspace")?.checkVisibility() && !document.querySelector("#bi-builder-create-workspace").disabled');
          await fill(browser, '#bi-builder-title', 'Synthetic repository calibration');
          await clickSourceAction('create-workspace', 'Created Synthetic repository calibration.');
          await showStage(browser, 'convert');
          await click(browser, '#bi-builder-repository');
          await browser.ready('document.querySelector("#bi-builder-submit")?.checkVisibility()');
          assert.match(await browser.evaluate<string>('document.querySelector("#bi-builder-report").textContent'),
            /Upstream tag tag-a.*2 cards.*1 evidence passage.*1 relationship.*1 cards have no citable passage/s);
          const review = await stage(browser, api);
          imported = review.vault;
          assert.equal((await bind(api, [documents!, imported])).status, 400);
          await finish(browser, api, 'en', review, undefined, undefined, false,
            trace => context.diagnostic('BI publication responses ' + JSON.stringify(trace)));
          assert.equal((await bind(api, [documents!, imported])).status, 200);
          {
            using db = new DatabaseSync(join(root, 'web.sqlite'), { readOnly: true });
            const bound = db.prepare("SELECT vault_id FROM agent_knowledge_reads WHERE agent_id='main' ORDER BY vault_id").all();
            assert.deepEqual(bound.map(row => row.vault_id), [documents!, imported].sort());
          }
        } finally { await browser.close(); }

        const created = await api.post('/api/sessions', { agent: 'inspector' });
        assert.equal(created.status, 201);
        const session = await created.json();
        const askAll = async () => {
          const observations = [];
          for (const [vault, subject, source, locator, quote] of [
            [documents!, 'SYN-ALPHA', 'calibration.pdf', 'page:2', pdfFact],
            [documents!, 'SYN-BETA', url, '#limit', webFact],
            [imported!, 'SYN-GAMMA', 'calibration-note.txt', '#L2-L4', biPluginRepositoryQuote],
          ]) {
            const response = await api.post('/api/sessions/' + session.id + '/knowledge-ask',
              { vault, question: 'What is the ' + subject + ' calibration limit?' });
            assert.equal(response.status, 200);
            const answer = await response.json();
            assert.equal(answer.state, 'verified');
            assert.equal(answer.answer, quote);
            assert.equal(answer.citations[0].source, source);
            assert.equal(answer.citations[0].locator, locator);
            assert.equal(answer.citations[0].quote, quote);
            if (subject !== 'SYN-GAMMA') assert.deepEqual(answer.citations[0].domains, [subject === 'SYN-ALPHA' ? 'Lab' : 'Wireless']);
            observations.push(answer);
          }
          return observations;
        };
        const before = await askAll();
        assert.equal((await api.post('/api/plugins/' + plugin + '/uninstall', {})).status, 200);
        assert.deepEqual(await (await api.get('/api/plugins')).json(), []);
        assert.deepEqual(await askAll(), before);
        await adapter.close();
        adapter = await start();
        api = await webAPI(adapter.pairURL());
        assert.deepEqual(await (await api.get('/api/plugins')).json(), []);
        assert.deepEqual(await askAll(), before);
      } finally { await adapter.close(); }
    } finally { await runtime.stop(); }
  } finally { await web.close(); }
});

test('loads imported domain packs and repairs candidate evidence in both Chromium locales after upgrading from 1.4.1',
  { timeout: 300_000 }, async () => {
    const root = dataDirectory();
    const profile = join(root, 'profile');
    const audit = join(root, 'audit');
    const fixture = syntheticDomainPacks(join(root, 'domain-packs'), true);
    mkdirSync(profile);
    mkdirSync(audit);
    const html = join(root, 'flight.html');
    const robot = join(root, 'robot-source.txt');
    const legacySource = join(root, 'legacy-review.txt');
    writeFileSync(html, packSource.replace('gripper controller', 'actuator controller'));
    const robotQuote = 'SYN-ROBOT gripper controller entered trial.';
    writeFileSync(robot, robotQuote);
    writeFileSync(legacySource, pdfFact);
    let skillCalls = 0;
    const gateway: typeof fetch = async (target, init) => {
      const wire = JSON.parse(String(init?.body)) as WireRequest;
      const input = JSON.parse(String(wire.messages.find(({ role }) => role === 'user')?.content));
      if (input.segments?.some(({ text }: { text: string }) => text.includes(flightQuote))) {
        skillCalls++;
        assert.match(input.extractionSkill, /Synthetic flight extraction instructions/);
        assert.deepEqual(input.narrativeFields, ['stage', 'summary', 'scope', 'time_to_demand']);
        assert.doesNotMatch(JSON.stringify(input.segments), new RegExp(promoQuote));
        const cited = (value: string, quote: string, inText = quote) => ({
          value, quote, segment: input.segments.find(({ text }: { text: string }) => text.includes(inText)).id,
        });
        return reply({ candidates: [
          { name: 'SYN-FLIGHT', fields: {
            stage: cited('launch', flightQuote),
            summary: cited(flightSummary, flightQuote),
            scope: cited('Scope is limited to ground testing.', 'This sentence was invented.', flightQuote),
            time_to_demand: cited('0-6m', 'Demand begins within six months.'),
          } },
          { name: 'SYN-HOLD', fields: { stage: cited('not-a-stage', discardedQuote) } },
        ] });
      }
      const robotSegment = input.segments?.find(({ text }: { text: string }) => text.includes(robotQuote));
      if (robotSegment) {
        assert.match(input.extractionSkill, /Synthetic robots extraction instructions/);
        return reply({ candidates: [{ name: 'SYN-ROBOT', fields: {
          stage: { value: 'trial', quote: robotQuote, segment: robotSegment.id },
        } }] });
      }
      if (input.question === 'What stage is SYN-FLIGHT in?') {
        const match = input.evidence.find(({ text }: { text: string }) => text.includes(stageQuote));
        assert.ok(match);
        return reply({ state: 'answer', citations: [{ passageID: match.id, quote: stageQuote }] });
      }
      return syntheticGateway(target, init);
    };
    const runtime = await startRuntime(audit, { url: 'http://example.invalid/v1', key: randomUUID(), alias: 'synthetic-domain-pack',
      fetch: gateway, isolatedJob: true }, profile);
    const adapter = await startAdapter(root, runtime, () => {}, false, undefined, undefined, undefined, undefined,
      async () => [fixture], { version: '1.0.4' });
    const browser = await chromium(join(root, 'pack-chromium'));
    const visible = (id: string) => browser.ready(`document.querySelector('#bi-builder-${id}')?.checkVisibility() &&
      !document.querySelector('#bi-builder-${id}').disabled`, 60_000);
    const panelClick = async (within: string, label: string) => {
      const control = `[...document.querySelectorAll(${JSON.stringify(within + ' button')})]
        .find(button => button.textContent === ${JSON.stringify(label)} && button.checkVisibility())`;
      await browser.ready(`Boolean(${control})`);
      await browser.evaluate(`${control}.click()`);
    };
    const capture = async (locale: Locale, frame: string) => {
      const output = process.env.OEP_BI_SCREENSHOTS;
      if (!output) return;
      mkdirSync(output, { recursive: true });
      if (frame === 'domain-dashboard') {
        await browser.evaluate('document.querySelector("[data-dashboard-view=analysis-aerospace-stage]").scrollIntoView({ block: "end" })');
      }
      const { data } = await browser.command<{ data: string }>('Page.captureScreenshot', { format: 'png' });
      writeFileSync(join(output, `${locale}-${frame}.png`), Buffer.from(data, 'base64'));
    };
    try {
      await install(browser, adapter.pairURL(), previousPackage(root, '1.4.1'));
      const api = await webAPI(adapter.pairURL());
      await openBuilder(browser);
      await fill(browser, '#bi-builder-title', 'Synthetic 1.4.1 KB');
      await click(browser, '#bi-builder-consent');
      await click(browser, '#bi-builder-create-workspace');
      await sourceFeedback(browser, '已建立「Synthetic 1.4.1 KB」');
      await showStage(browser, 'convert');
      await selectFile(browser, '#bi-builder-file', legacySource);
      await click(browser, '#bi-builder-auto');
      await visible('next-review');
      const legacyReview = await stage(browser, api);
      const oldDraft = await (await api.post(endpoint, { action: 'compare', id: legacyReview.id })).json();
      await showStage(browser, 'convert');
      await selectFile(browser, '#bi-builder-file', legacySource);
      await click(browser, '#bi-builder-run');
      await visible('run-ingest');
      await click(browser, '#open-capabilities');
      const update = '[...document.querySelectorAll("#plugins-list button")].find(button => button.textContent === "從檔案更新")';
      await browser.ready(`${update}?.checkVisibility()`);
      await browser.evaluate(`${update}.click()`);
      await consentPlugin(browser, previousPackage(root, '1.6.3'));
      const [installed] = await (await api.get('/api/plugins')).json();
      assert.equal(installed.previousVersion, '1.4.1');
      assert.equal(installed.version, '1.6.3');
      const kept = await (await api.post(endpoint, { action: 'compare', id: legacyReview.id })).json();
      assert.deepEqual(kept.candidate, oldDraft.candidate);
      await openBuilder(browser);
      assert.match(await builderText(browser, 'schema'), /Synthetic 1\.4\.1 KB/);
      await visible('run-ingest');
      assert.match(await builderText(browser, 'source-preview'), /SYN-ALPHA/);
      await showStage(browser, 'testing');
      await openSettings(browser, 'testing');
      await chooseScope(browser, 'aerospace');
      await browser.ready('document.querySelector("#bi-builder-saved-questions").value === "Aerospace · BI"');
      assert.match(await browser.evaluate<string>('document.querySelector("#bi-builder-questions").value'), /source-backed cards/);
      await closePreview(browser);
      await showView(browser, 'dashboard');
      await browser.ready('document.querySelector("[data-dashboard-view=analysis-evidence-coverage]")');

      for (const locale of ['zh-TW', 'en'] as const) {
        if (locale === 'en') await selectLocale(browser, locale, '#menu-locale');
        await openBuilder(browser);
        const zh = locale === 'zh-TW';
        await showStage(browser, 'sources');
        if (!await browser.evaluate('document.querySelector("#bi-builder-consent").checked')) await click(browser, '#bi-builder-consent');
        await click(browser, '#bi-builder-import-workspace');
        await sourceFeedback(browser, 'Synthetic domain packs', 60_000);
        await showStage(browser, 'ingest');
        await openSettings(browser, 'ingest');
        await chooseScope(browser, 'aerospace');
        await browser.ready('[...document.querySelector("#bi-builder-extraction-skill").options].some(option => option.label === "flight-extract")');
        assert.match(await builderText(browser, 'schema-template'), /Flight trend.*2\.0\.0/s);
        assert.doesNotMatch(await builderText(browser, 'schema-template'), /1\.0\.0|Robot machine/);
        await click(browser, '#bi-builder-schema-history');
        assert.match(await builderText(browser, 'schema-template'), /1\.0\.0/);
        await click(browser, '#bi-builder-schema-history');
        const skill = await browser.evaluate<string>('[...document.querySelector("#bi-builder-extraction-skill").options].find(option => option.label === "flight-extract").value');
        await chooseOption(browser, '#bi-builder-extraction-skill', skill);
        assert.equal(await nodeText(browser, activePanelTab), 'flight-extract');
        assert.match(await nodeText(browser, activePreview + ' .bi-markdown-preview'), /Synthetic flight extraction instructions/);
        const flightTab = await browser.evaluate<string>(`document.querySelector('${activePanelTab}').id`);
        await click(browser, skillControl('edit'));
        const draft = '# Unsaved flight instructions';
        await fill(browser, skillControl('skill'), draft);
        await openSettings(browser, 'ingest');
        await chooseOption(browser, '#bi-builder-extraction-skill', '');
        assert.equal(await nodeText(browser, activePanelTab), zh ? '預設證據擷取規則' : 'Default evidence-based extraction');
        await openSettings(browser, 'ingest');
        await chooseOption(browser, '#bi-builder-extraction-skill', skill);
        assert.equal(await browser.evaluate(`document.activeElement.id`), flightTab);
        assert.equal(await browser.evaluate(`document.querySelector('${skillControl('skill')}').value`), draft);
        const closeSkill = '#' + flightTab + ' + .close-tab';
        await browser.evaluate('window.skillConfirm = window.confirm; window.confirm = text => { window.skillPrompt = text; return false; }');
        await click(browser, '#close-files');
        assert.equal(await browser.evaluate('document.querySelector("#chat-files").hidden'), false);
        assert.match(await browser.evaluate<string>('window.skillPrompt'), zh ? /捨棄變更/ : /Discard unsaved/);
        await browser.evaluate('delete window.skillPrompt');
        await click(browser, closeSkill);
        assert.match(await browser.evaluate<string>('window.skillPrompt'), zh ? /捨棄變更/ : /Discard unsaved/);
        assert.equal(await browser.evaluate(`document.querySelector('${skillControl('skill')}').value`), draft);
        await browser.evaluate('window.confirm = () => true');
        await click(browser, closeSkill);
        assert.equal(await browser.evaluate(`document.getElementById(${JSON.stringify(flightTab)})`), null);
        await browser.evaluate('window.confirm = window.skillConfirm');
        await visible('save-ingest');
        await capture(locale, 'domain-pack');
        await click(browser, '#bi-builder-save-ingest');
        await visible('save-ingest');
        await chooseScope(browser, 'robotics');
        assert.match(await builderText(browser, 'extraction-skill'), /robots-extract/);
        assert.doesNotMatch(await builderText(browser, 'extraction-skill'), /flight-extract/);
        assert.match(await builderText(browser, 'schema-origin'), /Robot machine.*2\.0\.0/);
        const robotSkill = await browser.evaluate<string>('[...document.querySelector("#bi-builder-extraction-skill").options].find(option => option.label === "robots-extract").value');
        await chooseOption(browser, '#bi-builder-extraction-skill', robotSkill);
        assert.equal(await nodeText(browser, activePanelTab), 'robots-extract');
        await openSettings(browser, 'ingest');
        await click(browser, '#bi-builder-save-ingest');
        await visible('save-ingest');
        await chooseScope(browser, 'aerospace');
        assert.equal(await browser.evaluate(`document.querySelector('#bi-builder-extraction-skill').value`), skill);
        await closePreview(browser);

        await showStage(browser, 'testing');
        await openSettings(browser, 'testing');
        assert.match(await builderText(browser, 'saved-questions'), /Aerospace-checks/);
        await chooseScope(browser, 'robotics');
        await browser.ready('document.querySelector("#bi-builder-questions").value.includes("SYN-MACHINE")');
        assert.match(await builderText(browser, 'saved-questions'), /Robotics-checks/);
        await chooseScope(browser, 'aerospace');
        await browser.ready('document.querySelector("#bi-builder-questions").value.includes("SYN-FLIGHT")');
        await fill(browser, '#bi-builder-benchmark-name', 'Edited aerospace questions');
        await click(browser, '#bi-builder-save-testing');
        await browser.ready('document.querySelector("#bi-builder-saved-questions").value === "Edited aerospace questions"');
        await closePreview(browser);
        await showView(browser, 'dashboard');
        await chooseScope(browser, 'robotics');
        await browser.ready('document.querySelector("[data-dashboard-view=analysis-robotics-stage] td")?.textContent === "robot-baseline"', 60_000);
        assert.equal(await browser.evaluate('document.querySelector("#bi-builder-dashboard-summary .bi-statistics dd").textContent'), '2');
        assert.equal(await browser.evaluate('document.querySelector("[data-dashboard-view=analysis-aerospace-stage]")'), null);
        await chooseScope(browser, 'aerospace');
        await browser.ready('document.querySelector("[data-dashboard-view=analysis-aerospace-stage] td")?.textContent === "flight-baseline"', 60_000);
        assert.equal(await browser.evaluate('document.querySelector("#bi-builder-dashboard-summary .bi-statistics dd").textContent'), '1');
        await capture(locale, 'domain-dashboard');
        await showView(browser, 'cards');
        await browser.ready('document.querySelector("#bi-builder-inspection-cards").textContent.includes("flight-baseline")');
        assert.doesNotMatch(await builderText(browser, 'inspection-cards'), /robot-baseline/);
        await chooseScope(browser, 'robotics');
        await browser.ready('document.querySelector("#bi-builder-inspection-cards").textContent.includes("robot-secondary")');
        assert.doesNotMatch(await builderText(browser, 'inspection-cards'), /flight-baseline/);
        assert.equal(await browser.evaluate('document.querySelector("#bi-builder-domain-filter").value'), 'robotics');

        await showStage(browser, 'ingest');
        await openSettings(browser, 'ingest');
        await chooseScope(browser, '');
        await browser.ready('document.querySelector("#bi-builder-extraction-skill").options.length === 1');
        await closePreview(browser);
        await showStage(browser, 'convert');
        await selectFile(browser, '#bi-builder-file', html);
        await click(browser, '#bi-builder-run');
        await visible('run-ingest');
        assert.doesNotMatch(await builderText(browser, 'source-preview'), /SYN-PROMO/);
        await click(browser, '#bi-builder-run-ingest');
        await browser.ready('document.querySelector("#bi-builder-candidate-list button")?.checkVisibility()', 60_000);
        await chooseScope(browser, 'aerospace');
        await browser.ready('document.querySelector("#bi-builder-candidate-list button")?.checkVisibility()', 60_000);
        assert.match(await builderText(browser, 'candidate-list'), /SYN-FLIGHT/);
        assert.doesNotMatch(await builderText(browser, 'candidate-list'), /SYN-HOLD/);
        await openCandidateTab(browser);
        assert.match(await nodeText(browser, candidateInfo), /avionics/);
        assert.equal(await browser.evaluate('document.querySelector("#bi-builder-retry-stage").hidden'), true);
        assert.match(await nodeText(browser, '#bi-builder-extraction-report h4'), zh ? /擷取檢查結果/ : /Extraction checks/);
        await click(browser, '#bi-builder-extraction-report li li button');
        assert.equal(await nodeText(browser, '#panel-tabs [role=tab][aria-selected=true]'), 'SYN-FLIGHT');
        await click(browser, '#chat-files [data-bi-markdown="toggle-form"]');
        await browser.ready('document.querySelector("#chat-files").textContent.includes("This sentence was invented.")');
        assert.match(await browser.evaluate<string>('document.querySelector("#chat-files").textContent'), /flight\.html.*(?:章節|Section) flight.*SYN-FLIGHT/s);
        assert.match(await browser.evaluate<string>('document.querySelector("#chat-files").textContent'), new RegExp(flightSummary));
        const stageField = '#chat-files details[data-field="stage"]';
        await click(browser, stageField + ' summary');
        await panelClick(stageField, zh ? '從原文選取佐證' : 'Select evidence from the source');
        await browser.ready(`document.querySelector('${activePreview} pre mark')?.textContent === ${JSON.stringify(flightQuote)}`);
        await capture(locale, 'candidate-repair');
        await panelClick('#chat-files', zh ? '下一段' : 'Next passage');
        await browser.ready(`document.querySelector('#chat-files pre')?.textContent === ${JSON.stringify(stageQuote)}`);
        await browser.evaluate(`(() => {
          const pre = document.querySelector('#chat-files pre');
          const range = new Range(); range.selectNodeContents(pre);
          const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range);
        })()`);
        await panelClick('#chat-files', zh ? '附上選取的引文' : 'Attach selected quote');
        await fill(browser, stageField + ' textarea', 'trial');
        await panelClick(stageField, zh ? '儲存並驗證欄位' : 'Save and verify field');
        await browser.ready(`document.querySelector('${stageField} blockquote')?.textContent === ${JSON.stringify(stageQuote)}`);
        await panelClick('#chat-files details[open]', zh ? '移除欄位' : 'Drop field');
        await browser.ready('!document.querySelector("#chat-files").textContent.includes("This sentence was invented.")');
        await closePreview(browser);
        await chooseScope(browser, '');
        await browser.evaluate('document.querySelector("#bi-builder-candidate-list li:nth-child(2) button").click()');
        await panelClick('#chat-files', zh ? '捨棄候選卡片' : 'Discard candidate');
        await submitCandidateDiscard(browser, 'incorrect');
        await browser.ready(`document.querySelector('${discardedList} p')?.textContent === ${JSON.stringify(zh ? '內容錯誤' : 'Incorrect content')}`);
        assert.match(await builderText(browser, 'discarded-list'), /SYN-HOLD/);
        await closePreview(browser);
        await click(browser, discardedGroup + ' summary');
        await click(browser, discardedList + ' li > button');
        const held = `[...document.querySelectorAll('#bi-builder-candidate-list li')].find(row => row.textContent.includes('SYN-HOLD'))`;
        await browser.ready(held + '?.textContent.includes(' + JSON.stringify(zh ? '需處理' : 'Needs attention') + ')');
        await browser.evaluate(held + '.querySelector("button").click()');
        await panelClick('#chat-files', zh ? '捨棄候選卡片' : 'Discard candidate');
        await submitCandidateDiscard(browser, 'incorrect');
        await browser.ready(`document.querySelector('${discardedList}').textContent.includes('SYN-HOLD')`);
        await closePreview(browser);
        await chooseScope(browser, 'aerospace');
        await visible('continue-ingest');
        await click(browser, '#bi-builder-continue-ingest');
        await visible('run-testing');
        await click(browser, '#bi-builder-run-testing');
        await visible('next-review');
        const review = await stage(browser, api);
        const { candidate } = await (await api.post(endpoint, { action: 'compare', id: review.id })).json();
        const card = (candidate.cards as Snapshot['cards']).find(({ title }) => title === 'SYN-FLIGHT');
        assert.equal(card?.domainAssignment?.id, 'aerospace');
        assert.equal(card?.domainAssignment?.evidence?.[0].term, 'avionics');
        assert.deepEqual(card?.fields, { stage: 'trial', summary: flightSummary, time_to_demand: '0-6m' });
        assert.ok(candidate.passages.some(({ text, locator }: { text: string; locator: string }) => text === stageQuote && locator === '#trial'));
        assert.doesNotMatch(JSON.stringify(candidate.cards), /SYN-HOLD|SYN-PROMO/);
        await click(browser, '#bi-builder-review');
        await browser.ready('document.querySelector("#review-cards-list")?.textContent.includes("SYN-FLIGHT")');
        assert.doesNotMatch(await browser.evaluate<string>('document.querySelector("#review-cards-list").textContent'), /robot-baseline|robot-secondary/);
        await closePreview(browser);
        await chooseScope(browser, 'robotics');
        await showStage(browser, 'convert');
        await selectFile(browser, '#bi-builder-file', robot);
        assert.equal(await browser.evaluate(`(() => {
          document.querySelector('#bi-builder-run').click();
          return document.querySelector('${domainScope}').disabled;
        })()`), true);
        await visible('run-ingest');
        assert.match(await builderText(browser, 'source-preview'), zh ? /來源領域提示.*機器人/ : /Source domain hint.*Robotics/);
        assert.match(await builderText(browser, 'converted-sources'), /robot-source\.txt/);
        assert.doesNotMatch(await builderText(browser, 'converted-sources'), /Synthetic flight notes/);
        await click(browser, '#bi-builder-run-ingest');
        await visible('run-testing');
        assert.match(await builderText(browser, 'candidate-list'), /SYN-ROBOT/);
        await chooseScope(browser, 'aerospace');
        await showStage(browser, 'convert');
        assert.match(await builderText(browser, 'converted-sources'), zh ? /Synthetic flight notes.*自動分類/ : /Synthetic flight notes.*Automatically classified/);
        assert.doesNotMatch(await builderText(browser, 'converted-sources'), /robot-source\.txt/);
        assert.match(await builderText(browser, 'source-preview'), /Synthetic flight notes/);
        await chooseScope(browser, '');
        await showStage(browser, 'convert');
        assert.match(await builderText(browser, 'converted-sources'), /robot-source\.txt/);
        assert.match(await builderText(browser, 'converted-sources'), /Synthetic flight notes/);
      }
      assert.equal(skillCalls, 2);
    } finally {
      await browser.close();
      await adapter.close();
      await runtime.stop();
    }
  });

test('keeps the BI workbench rendered while switching steps, views and settings tabs', { timeout: 180_000 }, async () => {
  const root = dataDirectory();
  const file = join(root, 'navigation.txt');
  writeFileSync(file, 'Name: SYN-NAVIGATION\nReading: SYN-NAVIGATION calibration is 17 mm.');
  const profile = join(root, 'profile');
  const audit = join(root, 'audit');
  mkdirSync(profile);
  mkdirSync(audit);
  const runtime = await startRuntime(audit, { url: 'http://example.invalid/v1', key: randomUUID(), alias: 'synthetic-navigation',
    fetch: async () => { throw new Error('Navigation test does not use a model'); }, isolatedJob: true }, profile);
  const adapter = await startAdapter(root, runtime, () => {}, false);
  const browser = await chromium(join(root, 'navigation-chromium'));
  const tabs = '#panel-tabs [role=tab]';
  async function verifyRendered(timeOrigin: number) {
    assert.deepEqual(await browser.evaluate(`({
      errors: window.biNavigationErrors, origin: performance.timeOrigin,
      visible: document.querySelector('#bi-builder-form')?.checkVisibility(),
      view: document.querySelector('#bi-builder-views [aria-selected="true"]')?.checkVisibility(),
      panels: Array.from(document.querySelectorAll('#bi-builder-views [role=tab]')).filter(tab =>
        document.getElementById(tab.getAttribute('aria-controls'))?.checkVisibility()).length
    })`), { errors: [], origin: timeOrigin, visible: true, view: true, panels: 1 });
  }
  try {
    await install(browser, adapter.pairURL());
    await browser.evaluate(`(() => {
      window.biNavigationErrors = [];
      addEventListener('error', event => window.biNavigationErrors.push(event.message));
      addEventListener('unhandledrejection', event => window.biNavigationErrors.push(String(event.reason)));
    })()`);
    await openBuilder(browser);
    const timeOrigin = await browser.evaluate<number>('performance.timeOrigin');
    await showStage(browser, 'testing');
    await openSettings(browser, 'testing');
    assert.match(await nodeText(browser, activePreview + ' #bi-builder-saved-question-list'), /這個題組還沒有題目/);
    await fill(browser, '#bi-builder-benchmark-name', 'Navigation set');
    await fill(browser, '#bi-builder-questions', 'Does SYN-NAVIGATION have evidence? = [coverage]');
    await click(browser, '#bi-builder-save-testing');
    await browser.ready('!document.querySelector("#bi-builder-save-testing").disabled');
    await closePreview(browser);

    await showStage(browser, 'ingest');
    await openSettings(browser, 'ingest');
    await chooseOption(browser, '#bi-builder-method', 'rules');
    await fill(browser, '#bi-builder-field-rules', 'content = Reading');
    await click(browser, '#bi-builder-save-ingest');
    await browser.ready('!document.querySelector("#bi-builder-save-ingest").disabled');
    await closePreview(browser);
    await showStage(browser, 'convert');
    await selectFile(browser, '#bi-builder-file', file);
    await click(browser, '#bi-builder-run');
    await browser.ready('document.querySelector("#bi-builder-run-ingest:enabled")?.checkVisibility()', 60_000);
    await click(browser, '#bi-builder-run-ingest');
    await browser.ready('document.querySelector("#bi-builder-candidate-apply-accepted:enabled")?.checkVisibility()', 60_000);
    await openCandidateTab(browser);
    await closePreview(browser);
    await click(browser, '#bi-builder-candidate-apply-accepted');
    await browser.ready('document.querySelector("#bi-builder-verify-run:enabled")?.checkVisibility()', 60_000);
    await click(browser, '#bi-builder-verify-run');
    await browser.ready('document.querySelector("#bi-builder-verify-questions li[data-result=passed]")?.checkVisibility()', 60_000);
    await verifyRendered(timeOrigin);

    await openSettings(browser, 'testing');
    const testsTab = await browser.evaluate<string>(`document.querySelector('${tabs}[aria-selected=true]').id`);
    await showStage(browser, 'review');
    await openSettings(browser, 'review-dashboard');
    const dashTab = await browser.evaluate<string>(`document.querySelector('${tabs}[aria-selected=true]').id`);
    await click(browser, '#bi-builder-review-testing-settings');
    assert.equal(await browser.evaluate(`document.querySelector('${tabs}[aria-selected=true]').id`), testsTab);
    assert.equal(await browser.evaluate(`document.querySelectorAll('${tabs}').length`), 2);
    assert.match(await nodeText(browser, activePreview + ' #bi-builder-saved-question-list'), /SYN-NAVIGATION/);
    await showView(browser, 'dashboard');
    await verifyRendered(timeOrigin);
    await showView(browser, 'cards');
    await verifyRendered(timeOrigin);
    await showView(browser, 'build');
    await showStage(browser, 'testing');
    await click(browser, '#bi-builder-verify-dashboard-settings');
    assert.equal(await browser.evaluate(`document.querySelector('${tabs}[aria-selected=true]').id`), dashTab);
    await click(browser, '#' + testsTab + ' + button');
    await browser.ready('document.querySelector("#bi-builder-save-dashboard")?.checkVisibility()');
    await openSettings(browser, 'testing');
    await click(browser, '#' + dashTab + ' + button');
    assert.match(await nodeText(browser, activePreview + ' #bi-builder-saved-question-list'), /SYN-NAVIGATION/);
    await closePreview(browser);
    await verifyRendered(timeOrigin);

    await browser.command('Emulation.setDeviceMetricsOverride', { width: 390, height: 850, deviceScaleFactor: 1, mobile: false });
    await browser.command('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
    for (const stage of ['publish', 'sources', 'convert', 'ingest', 'testing', 'review', 'ingest']) {
      await showStage(browser, stage);
      await verifyRendered(timeOrigin);
    }
    const cardStyle = 'getComputedStyle(document.querySelector("#bi-builder-candidate-list li"))';
    const muted = await browser.evaluate(cardStyle + '.backgroundColor');
    await click(browser, '#bi-builder-candidate-select-all');
    assert.notEqual(await browser.evaluate(cardStyle + '.backgroundColor'), muted);
    assert.notEqual(await browser.evaluate(cardStyle + '.borderTopColor'), 'rgba(0, 0, 0, 0)');
    await openCandidateTab(browser);
    await click(browser, activePreview + ' [data-bi-markdown=preview]');
    await click(browser, candidateInfo + ' .bi-card-preview-quotes button');
    await browser.ready(`document.querySelector('${activePreview} mark')?.textContent.includes('17 mm')`);
    await verifyRendered(timeOrigin);
    await closePreview(browser);
    await verifyRendered(timeOrigin);
  } finally {
    await browser.close();
    await adapter.close();
    await runtime.stop();
  }
});

const ownerExport = process.env.OEP_MARKET_INTEL_DIR;
test('runs BI stage checkpoints and benchmark thresholds, edits a working export, and queries published cards', { timeout: 300_000 }, async () => {
  const root = dataDirectory();
  const profile = join(root, 'profile');
  const audit = join(root, 'audit');
  mkdirSync(profile);
  mkdirSync(audit);
  const fixture = join(root, 'working-export');
  cpSync(resolve('tests/fixtures/knowledge/bi-working-export'), fixture, { recursive: true });
  const smallDraft = join(root, 'small-working-export');
  cpSync(resolve('tests/fixtures/knowledge/bi-working-export'), smallDraft, { recursive: true });
  let pickedFolder: string | undefined = smallDraft;
  const pickCalls: Locale[] = [];
  // Match the size class of the example export without reusing any of its data.
  for (let seq = 2; seq <= 5; seq++) {
    const commit = { format: 'aep.knowledge.commit/v1', repo: 'synthetic-working', author: 'fixture', seq, clock: seq,
      kind: 'change', purpose: 'Synthetic import size check', base: null, created: '2026-01-01T00:00:00Z', files: [],
      ops: [{ unit: 'meta:fixture:' + seq, value: 'x'.repeat(3 * 1024 * 1024), base: null }] };
    writeFileSync(join(fixture, 'commits', 'fixture', seq + '.json'), JSON.stringify({ ...commit, id: sha256(canonical(commit)) }));
  }
  const file = join(root, 'synthetic-reading.txt');
  const fact = 'SYN-GAMMA calibration limit is 23 mm.';
  writeFileSync(file, 'Name: SYN-GAMMA\nReading: ' + fact);
  let boundVault = '';
  let toolSteps = 0;
  const gateway: typeof fetch = async (_target, init) => {
    const { model, messages, tools, stream } = JSON.parse(String(init?.body)) as WireRequest & { stream: boolean };
    if (!stream) {
      const input = JSON.parse(String(messages.find(({ role }) => role === 'user')?.content));
      assert.equal(input.segments, undefined, 'Ingest uses the saved deterministic rule method');
      const passage = (input.evidence as { id: string; text: string }[]).find(({ text }) => text.includes('SYN-GAMMA baseline is 21 mm.') || text.includes(fact));
      return passage ? reply({ state: 'answer', citations: [{ passageID: passage.id, quote: passage.text }] }) : reply({ state: 'abstain' });
    }
    assert.match(JSON.stringify(messages), /BI knowledge-query procedure/);
    assert.ok(tools?.some(tool => tool.function?.name === 'oep_bi_query'));
    const results = messages.filter(({ role }) => role === 'tool').map(({ content }) => JSON.stringify(content));
    toolSteps = Math.max(toolSteps, results.length);
    if (!results.length) return completion(model, toolCall(0, 'bi-filter', 'oep_bi_query',
      { vault: boundVault, type: 'Measurement', text: 'SYN-GAMMA' }), 'tool_calls');
    assert.match(results[0], /SYN-GAMMA Edited Draft/);
    assert.doesNotMatch(results[0], /SYN-DELTA/);
    if (results.length === 1) return completion(model, toolCall(0, 'bi-link', 'oep_bi_query',
      { vault: boundVault, from: 'gamma', relation: 'related' }), 'tool_calls');
    assert.match(results[1], /SYN-DELTA/);
    if (results.length === 2) return completion(model, toolCall(0, 'bi-detail', 'oep_bi_query',
      { vault: boundVault, card: 'gamma' }), 'tool_calls');
    assert.match(results[2], /SYN-GAMMA Edited Draft/);
    assert.match(results[2], /synthetic-draft\.md.*#L2-L2/s);
    if (results.length === 3) return completion(model, toolCall(0, 'bi-evidence', 'oep_knowledge_ask',
      { vault: boundVault, question: 'What is the SYN-GAMMA baseline?' }), 'tool_calls');
    assert.match(results[3], /SYN-GAMMA baseline is 21 mm/);
    assert.match(results[3], /synthetic-draft\.md.*#L2-L2/s);
    return completion(model, [{ role: 'assistant', content: 'SYN-GAMMA baseline is 21 mm (synthetic-draft.md, #L2-L2).' }], 'stop');
  };
  const runtime = await startRuntime(audit, { url: 'http://example.invalid/v1', key: randomUUID(), alias: 'synthetic-stage-model',
    fetch: gateway, isolatedJob: true }, profile);
  try {
    const adapter = await startAdapter(root, runtime, () => {}, false, undefined, undefined, undefined, undefined, async (kind, locale) => {
      assert.equal(kind, 'folder');
      pickCalls.push(locale);
      await delay(350);
      return pickedFolder ? [pickedFolder] : [];
    });
    try {
      const api = await webAPI(adapter.pairURL());
      const browser = await chromium(join(root, 'stage-chromium'));
      const ready = (id: string) => browser.ready(`document.querySelector('#bi-builder-${id}')?.disabled === false`);
      const visible = (id: string, timeout?: number) => browser.ready(`document.querySelector('#bi-builder-${id}')?.checkVisibility()`, timeout);
      const change = (id: string, value: string) => browser.evaluate(`(() => { const node = document.querySelector('#bi-builder-${id}');
        node.value = ${JSON.stringify(value)}; node.dispatchEvent(new Event('change', { bubbles: true })); })()`);
      const save = async (stage: string) => {
        await click(browser, '#bi-builder-save-' + stage);
        await ready('save-' + stage);
        await closePreview(browser);
      };
      try {
        await install(browser, adapter.pairURL());
        const note = await api.post('/api/settings/model', { notes: { 'synthetic-stage-model': 'Synthetic stage model note' } });
        assert.equal(note.status, 200);
        await openBuilder(browser);
        for (const picker of ['ingest-model', 'test-model']) {
          assert.match(await browser.evaluate<string>(`document.querySelector('#bi-builder-${picker} option[value="synthetic-stage-model"]').textContent`),
            /Synthetic stage model note/);
        }
        await browser.command('Emulation.setDeviceMetricsOverride', { width: 390, height: 850, deviceScaleFactor: 1, mobile: false });
        assert.equal(await browser.evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
        await fill(browser, '#bi-builder-title', 'Synthetic empty workspace');
        await click(browser, '#bi-builder-consent');
        await click(browser, '#bi-builder-create-workspace');
        await sourceFeedback(browser, '已建立「Synthetic empty workspace」');
        assert.equal(await browser.evaluate('document.querySelector("#bi-builder-workspace-cards")'), null);
        assert.equal(await browser.evaluate('document.querySelector("#bi-builder-prepare-workspace").hidden'), true);
        await showStage(browser, 'convert');
        await openSettings(browser, 'convert');
        await ready('run');
        await change('reader', 'text');
        await save('convert');
        await showStage(browser, 'ingest');
        await openSettings(browser, 'ingest');
        await change('method', 'rules');
        await fill(browser, '#bi-builder-field-rules', 'content = Reading');
        await save('ingest');
        await showStage(browser, 'testing');
        await openSettings(browser, 'testing');
        await fill(browser, '#bi-builder-benchmark-name', 'Synthetic checks');
        await fill(browser, '#bi-builder-questions', 'What is the SYN-GAMMA calibration limit? = 23 mm\nWhat is the SYN-GAMMA setting? = 24 mm');
        await fill(browser, '#bi-builder-threshold', '50');
        await save('testing');
        await openBuilder(browser);
        for (const [selector, expected] of [['reader', 'text'], ['method', 'rules'], ['threshold', '50']]) {
          assert.equal(await browser.evaluate(`document.querySelector('#bi-builder-${selector}').value`), expected);
        }
        await showStage(browser, 'convert');
        await selectFile(browser, '#bi-builder-file', file);
        assert.equal(await browser.evaluate('document.querySelector("#bi-builder-run").focus(); document.activeElement.id'), 'bi-builder-run');
        await browser.command('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', text: ' ', windowsVirtualKeyCode: 32 });
        await browser.command('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
        await visible('run-ingest', 60_000);
        await ready('run-ingest');
        assert.equal((await (await api.get(endpoint)).json()).reviews.length, 0);
        await click(browser, '#bi-builder-run-summary');
        await browser.ready('[...document.querySelectorAll("#chat-files summary")].some(element => element.textContent === "原始轉檔 · 第 1 段")');
        await browser.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
        await browser.command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
        await browser.ready('document.querySelector("#chat-files").hidden');
        await openBuilder(browser);
        await visible('run-ingest');
        await click(browser, '#bi-builder-run-ingest');
        await visible('run-testing', 60_000);
        await openCandidateTab(browser);
        assert.match(await nodeText(browser, candidateInfo), /23 mm/);
        await closePreview(browser);
        assert.equal((await (await api.get(endpoint)).json()).reviews.length, 0);
        await click(browser, '#bi-builder-run-testing');
        await visible('next-review', 60_000);
        assert.match(await browser.evaluate<string>('document.querySelector("#bi-builder-report").textContent'), /1\/2.*50%/);

        await openSettings(browser, 'testing');
        await fill(browser, '#bi-builder-benchmark-name', 'Synthetic strict');
        await fill(browser, '#bi-builder-threshold', '100');
        await save('testing');
        await showStage(browser, 'convert');
        await selectFile(browser, '#bi-builder-file', file);
        await click(browser, '#bi-builder-auto');
        await browser.ready('document.querySelector("#bi-builder-report").textContent.includes("100%")', 60_000);
        assert.equal(await browser.evaluate('document.querySelector("#bi-builder-submit").hidden'), true);
        await visible('retry-stage');
        assert.match(await builderText(browser, 'step-testing'), /需處理/);
        await openSettings(browser, 'testing');
        await change('saved-questions', 'Synthetic checks');
        await ready('save-testing');
        assert.equal(await browser.evaluate('document.querySelector("#bi-builder-threshold").value'), '50');
        await closePreview(browser);

        await showStage(browser, 'sources');
        await click(browser, '#bi-builder-import-workspace');
        await sourceFeedback(browser, '正在開啟 Windows 資料夾選擇視窗');
        await sourceFeedback(browser, '已將「Synthetic calibration vault」匯入為工作草稿。', 60_000);
        await showView(browser, 'cards');
        await browser.ready('document.querySelector("#bi-builder-edition")?.value === "working" && document.querySelector("#bi-builder-inspection-cards button")?.checkVisibility()');
        await browser.evaluate('[...document.querySelectorAll("#bi-builder-inspection-cards button")].find(button => button.textContent.includes("SYN-GAMMA Working Draft")).click()');
        await browser.ready('/synthetic-draft.md.*第 2 行/s.test(document.querySelector("#bi-builder-inspection-card")?.innerText)');
        assert.match(await builderText(browser, 'inspection-card'), /未分類/);
        await visible('edit-draft-card');
        await browser.ready(`Array.from(document.querySelector('${domainScope}').options).some(option => option.label === 'Bench testing')`);
        await showStage(browser, 'testing');
        await visible('prepare-workspace');
        assert.equal(await builderText(browser, 'folder'), '選取 BI 匯出資料夾');
        assert.deepEqual(pickCalls, ['zh-TW']);

        await selectLocale(browser, 'en', '#menu-locale');
        await openBuilder(browser);
        await showStage(browser, 'sources');
        await fill(browser, '#bi-builder-title', '');
        pickedFolder = undefined;
        await click(browser, '#bi-builder-import-workspace');
        await sourceFeedback(browser, 'Folder selection canceled.');
        pickedFolder = profile;
        await click(browser, '#bi-builder-import-workspace');
        await sourceFeedback(browser, 'The knowledge base could not be imported.');
        assert.equal(await builderText(browser, 'folder'), 'Select a BI export folder');
        pickedFolder = fixture;
        await click(browser, '#bi-builder-import-workspace');
        await sourceFeedback(browser, 'Importing the knowledge base');
        await sourceFeedback(browser, 'Imported Synthetic calibration vault as a working draft.', 60_000);
        assert.deepEqual(pickCalls, ['zh-TW', 'en', 'en', 'en']);
        await browser.ready('document.querySelector("#bi-builder-schema").selectedOptions[0]?.label === "Synthetic calibration vault"', 60_000);
        await showView(browser, 'cards');
        await browser.ready('Array.from(document.querySelectorAll("#bi-builder-inspection-cards button")).some(button => button.textContent.includes("SYN-GAMMA Working Draft"))');
        await browser.evaluate('[...document.querySelectorAll("#bi-builder-inspection-cards button")].find(button => button.textContent.includes("SYN-GAMMA Working Draft")).click()');
        await ready('edit-draft-card');
        await click(browser, '#bi-builder-edit-draft-card');
        await browser.ready('document.querySelector("#bi-builder-workspace-card")?.options.length === 3');
        assert.match(await browser.evaluate<string>('document.querySelector("#bi-builder-workspace-card").textContent'), /SYN-GAMMA Working Draft/);
        await change('workspace-card', 'gamma');
        await visible('card-fields');
        assert.match(await browser.evaluate<string>('document.querySelector("#bi-builder-card-fields").value'), /Awaiting confirmation/);
        await fill(browser, '#bi-builder-card-title', 'SYN-GAMMA Edited Draft');
        await click(browser, '#bi-builder-save-card');
        await browser.ready('document.querySelector("#bi-builder-workspace-card").textContent.includes("Edited Draft")');
        await openBuilder(browser);
        await showStage(browser, 'testing');
        await click(browser, '#bi-builder-prepare-workspace');
        await visible('submit');
        const review = await stage(browser, api);
        boundVault = review.vault;
        assert.equal((await bind(api, [boundVault])).status, 400);
        await finish(browser, api, 'en', review);
      } finally { await browser.close(); }

      assert.equal((await bind(api, [boundVault])).status, 200);
      assert.equal((await api.post('/api/plugins/' + plugin + '/uninstall', {})).status, 200);
      const { id: session } = await (await api.post('/api/sessions', { agent: 'inspector' })).json();
      const id = randomUUID();
      assert.equal((await api.post('/api/sessions/' + session + '/turns', { id, text: 'What is the synthetic calibration baseline?',
        attachments: [], workbook: false })).status, 202);
      await until(async () => {
        const response = await (await api.get('/api/sessions/' + session + '/state')).json();
        return response.messages?.some(({ text }: { text: string }) => text.includes('synthetic-draft.md, #L2-L2')) || undefined;
      }, 45_000);
      assert.equal(toolSteps, 4);
    } finally { await adapter.close(); }
  } finally { await runtime.stop(); }
});

test('schedules BI Telegram intake through the installed Convert and Ingest workers', { timeout: 180_000 }, async () => {
  const root = dataDirectory();
  const profile = join(root, 'profile');
  const audit = join(root, 'audit');
  mkdirSync(profile);
  mkdirSync(audit);
  const file = pdf([stream('Synthetic calibration index.'), stream(pdfFact)]);
  const chat = { type: 'private', id: 42 };
  const from = { id: 42 };
  const updates = [
    { update_id: 707, message: { chat, from, text: url } },
    { update_id: 708, message: { chat, from, document: { file_id: 'fixture-pdf', file_size: file.length, file_name: 'scheduled.pdf' } } },
  ];
  let collecting = false;
  let now = Date.UTC(2026, 0, 6, 0, 58);
  let reads = 0;
  const replies: string[] = [];
  class SyntheticBot extends TelegramApi {
    override async call<T>(method: string, body: { offset?: number; text?: string }, signal: AbortSignal): Promise<T> {
      signal.throwIfAborted();
      if (method === 'getMe') return { id: 72, is_bot: true, username: 'synthetic_bi' } as T;
      if (method === 'getUpdates') return (collecting ? updates.filter(({ update_id }) => update_id >= (body.offset ?? 0)) : []) as T;
      if (method === 'sendChatAction' || method === 'editMessageText') return true as T;
      assert.equal(method, 'sendMessage');
      replies.push(body.text!);
      return { message_id: replies.length } as T;
    }
    override async file(id: string, limit: number, signal: AbortSignal) {
      signal.throwIfAborted();
      assert.equal(id, 'fixture-pdf');
      assert.ok(limit >= file.length);
      reads++;
      return file;
    }
  }
  const web = await fixturePage(root);
  try {
    const runtime = await startRuntime(audit, { url: 'http://example.invalid/v1', key: randomUUID(), alias: 'synthetic-bi-inbox',
      fetch: syntheticGateway, isolatedJob: true }, profile);
    try {
      const adapter = await startAdapter(root, runtime, () => {}, true, undefined, {
        readCredentials: names => Object.fromEntries(names.flatMap(name => name === 'OEP_TELEGRAM_ALLOWED_USER_ID' ? [[name, '42']] :
          name === 'OEP_TELEGRAM_BI_BOT_TOKEN' ? [[name, '72:fixture-bi']] : [])),
        createApi: value => new SyntheticBot(value),
      }, undefined, undefined, undefined, { fetchBiPage: web.fetchBiPage, biScheduleClock: () => now });
      try {
        const api = await webAPI(adapter.pairURL());
        const browser = await chromium(join(root, 'scheduled-chromium'));
        try {
          await install(browser, adapter.pairURL());
          await selectLocale(browser, 'en', '#menu-locale');
          await openBuilder(browser);
          await fill(browser, '#bi-builder-title', 'Synthetic inbox vault');
          await click(browser, '#bi-builder-create-workspace');
          await browser.ready('document.querySelector("#bi-builder-inbox-save").disabled === false');
          await showStage(browser, 'convert');
          await openSettings(browser, 'convert');
          await click(browser, '#bi-builder-inbox summary');
          await fill(browser, '#bi-builder-inbox-time', '09:00');
          await fill(browser, '#bi-builder-inbox-zone', 'Asia/Taipei');
          await click(browser, '#bi-builder-inbox-save');
          await browser.ready('document.querySelector("#bi-builder-inbox-status").textContent.includes("09:00 (Asia/Taipei)")');
          collecting = true;
          await until(async () => {
            const status = await (await api.get('/api/jobs')).json();
            return status.sources.length === 2 && status.sources.every(({ state }: { state: string }) => state === 'scheduled') || undefined;
          }, 25_000);
          assert.equal(reads, 1);
          assert.equal((await (await api.get(endpoint)).json()).reviews.length, 0);
          assert.equal((await api.post('/api/plugins/' + plugin + '/uninstall', {})).status, 200);
          now = Date.UTC(2026, 0, 6, 1);
          await until(async signal => {
            const status = await (await api.get('/api/jobs', signal)).json();
            return status.occurrences.some((row: { schedule: string; state: string }) =>
              row.schedule === 'bi-inbox-pipeline' && row.state === 'queued') &&
              replies.some(text => /2 筆已排程的 Telegram 收件已暫停/.test(text)) || undefined;
          }, 25_000);
          await click(browser, '#open-jobs');
          await browser.ready('document.querySelector("#jobs-bi-inbox-notice")?.textContent.includes("plugin is not installed")');
          const paused = await (await api.get('/api/jobs')).json();
          assert.deepEqual(paused.pausedBiInbox, { plugin: 'missing', count: 2 });
          assert.ok(paused.sources.every(({ state }: { state: string }) => state === 'scheduled'));
          assert.deepEqual(Buffer.from(await (await api.get('/api/jobs/source/708')).arrayBuffer()), file);
          assert.equal((await (await api.get(endpoint)).json()).reviews.length, 0);
          await reinstallBi(api);
          const scheduled = await until(async () => {
            const status = await (await api.get('/api/jobs')).json();
            return status.occurrences.find((row: { schedule: string; state: string }) =>
              row.schedule === 'bi-inbox-pipeline' && row.state === 'awaiting_review');
          }, 60_000);
          assert.equal(scheduled.wall, '2026-01-06T09:00');
          const { reviews } = await (await api.get(endpoint)).json();
          assert.equal(reviews.length, 2);
          assert.ok(reviews.every((row: { vault: string; status: string; publication: unknown }) =>
            row.vault === reviews[0].vault && row.status === 'pending' && row.publication === null));
          const evidence = [];
          for (const { id } of reviews) {
            const compared = await (await api.post(endpoint, { action: 'compare', id })).json();
            evidence.push(...compared.candidate.passages.map(({ locator, text }: { locator: string; text: string }) => [locator, text]));
          }
          assert.deepEqual(evidence.sort(), [['#limit', webFact], ['page:2', pdfFact]].sort());
          await click(browser, '#open-review');
          await browser.ready('document.querySelector("#review-view")?.checkVisibility()');
          assert.equal((await (await api.get('/api/jobs')).json()).occurrences.length, 1);
          assert.equal((await (await api.get('/api/jobs')).json()).pausedBiInbox, null);
          assert.equal(replies.filter(text => text.includes('已暫停')).length, 1);
          assert.ok(replies.length >= 2);
        } finally { await browser.close(); }
      } finally { await adapter.close(); }
    } finally { await runtime.stop(); }
  } finally { await web.close(); }
});

test('converts an owner-pasted article immediately and explains source failures', { timeout: 90_000 }, async () => {
  const root = dataDirectory();
  const profile = join(root, 'profile');
  const audit = join(root, 'audit');
  mkdirSync(profile);
  mkdirSync(audit);
  const chat = { type: 'private', id: 42 };
  const from = { id: 42 };
  const updates = [
    { update_id: 901, message: { chat, from, text: url } },
    { update_id: 902, message: { chat, from: { id: 99 }, text: url } },
    { update_id: 903, message: { chat, from, text: 'https://localhost/synthetic' } },
    { update_id: 904, message: { chat, from, text: 'https://synthetic-bi.invalid/oversize' } },
  ];
  const replies: string[] = [];
  let receive = false;
  class SyntheticBot extends TelegramApi {
    override async call<T>(method: string, body: { offset?: number; text?: string; message_id?: number }): Promise<T> {
      if (method === 'getMe') return { id: 72, is_bot: true } as T;
      if (method === 'getUpdates') return (receive ? updates.filter(({ update_id }) => update_id >= (body.offset ?? 0)) : []) as T;
      if (method === 'sendChatAction') return true as T;
      if (method === 'editMessageText') return { message_id: body.message_id } as T;
      assert.equal(method, 'sendMessage');
      replies.push(body.text!);
      return { message_id: replies.length } as T;
    }
  }
  const web = await fixturePage(root, 'The test bench samples each reading twice.<img src="/telegram-fixture.png" alt="Synthetic fixture">');
  try {
    const runtime = await startRuntime(audit, { url: 'http://example.invalid/v1', key: randomUUID(), alias: 'synthetic-bi-owner',
      fetch: async () => { assert.fail('Untargeted intake must stage locally'); }, isolatedJob: true }, profile);
    try {
      const adapter = await startAdapter(root, runtime, () => {}, true, undefined, {
        readCredentials: names => Object.fromEntries(names.flatMap(name => name === 'OEP_TELEGRAM_ALLOWED_USER_ID' ? [[name, '42']] :
          name === 'OEP_TELEGRAM_BI_BOT_TOKEN' ? [[name, '72:fixture-bi']] : [])),
        createApi: value => new SyntheticBot(value),
      }, undefined, undefined, undefined, { fetchBiPage: (link, origins, signal, transport, image) =>
        new URL(link).hostname === 'localhost' ? readApprovedPage(link, origins, signal, transport, image) :
          web.fetchBiPage(link, origins, signal, transport, image) });
      try {
        const api = await webAPI(adapter.pairURL());
        await reinstallBi(api);
        receive = true;
        await until(async () => replies.some(text => /收件 901 已送審/.test(text)) &&
          replies.some(text => /收件 903.*公開 HTTPS/.test(text)) &&
          replies.some(text => /收件 904.*2 MiB/.test(text)) || undefined, 45_000);
        const { sources } = await (await api.get('/api/jobs')).json();
        const indexed = new Map<number, { state: string; reasonDetail?: { code: string } }>(
          sources.map((source: { id: number }) => [source.id, source]));
        assert.equal(indexed.get(901)?.state, 'awaiting_review');
        assert.equal(indexed.has(902), false);
        for (const [id, issue] of [[903, 'unapproved'], [904, 'too-large']] as const) {
          assert.equal(indexed.get(id)?.state, 'blocked');
          assert.equal(indexed.get(id)?.reasonDetail?.code, 'bi-link-' + issue);
        }
        assert.deepEqual(web.requests, ['/calibration', '/telegram-fixture.png', '/oversize']);
        assert.match(replies.find(text => /收件 904/.test(text))!, /http:\/\/127\.0\.0\.1:\d+\/$/);
        assert.equal(replies.some(text => text.includes('#pair=')), false);
        const { reviews } = await (await api.get(endpoint)).json();
        assert.equal(reviews.length, 1);
        assert.equal(reviews[0].id, 'telegram-bi-901');
        assert.equal(reviews[0].status, 'pending');
        using documents = new DatabaseSync(join(root, 'bi-documents.sqlite'), { readOnly: true });
        const original = documents.prepare('SELECT bytes FROM html_originals').get()?.bytes;
        assert.ok(original instanceof Uint8Array);
        assert.equal(Buffer.from(original).toString('utf8'), web.html);
        assert.deepEqual(documents.prepare('SELECT id FROM document_assets ORDER BY id').all().map(({ id }) => id),
          [sha256(telegramCalibrationImage), sha256(Buffer.from(embeddedCalibrationImage, 'base64'))].sort());
      } finally { await adapter.close(); }
    } finally { await runtime.stop(); }
  } finally { await web.close(); }
});

test('keeps Telegram originals while BI Knowledge is missing or disabled and resumes them from the BI page', { timeout: 180_000 }, async () => {
  const root = dataDirectory();
  const profile = join(root, 'profile');
  const audit = join(root, 'audit');
  mkdirSync(profile);
  mkdirSync(audit);
  const markdown = Buffer.from('# Synthetic fixture\n\n' + intakeMarkdown);
  const document = pdf([stream(pdfFact)]);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jZ1cAAAAASUVORK5CYII=', 'base64');
  const files = new Map([['markdown', markdown], ['pdf', document], ['photo', png]]);
  const chat = { type: 'private', id: 42 };
  const from = { id: 42 };
  const updates: { update_id: number; message: Record<string, unknown> }[] = [];
  const add = (id: number, payload: Record<string, unknown>, topic = 7) => updates.push({
    update_id: id, message: { chat, from, message_thread_id: topic, ...payload },
  });
  const attach = (id: number, file: string, name: string, size?: number) => add(id, {
    document: { file_id: file, file_name: name, file_size: size ?? files.get(file)?.length },
  });
  const replies: { text: string; topic: number }[] = [];
  const downloads: string[] = [];
  class SyntheticBot extends TelegramApi {
    override async call<T>(method: string, body: { offset?: number; text?: string; message_thread_id?: number; chat_id?: string },
      signal: AbortSignal): Promise<T> {
      signal.throwIfAborted();
      if (method === 'getMe') return { id: 72, is_bot: true } as T;
      if (method === 'getUpdates') return updates.filter(({ update_id }) => update_id >= (body.offset ?? 0)) as T;
      if (method === 'sendChatAction' || method === 'editMessageText') return true as T;
      assert.equal(method, 'sendMessage');
      assert.equal(body.chat_id, '42');
      replies.push({ text: body.text!, topic: body.message_thread_id! });
      return { message_id: replies.length } as T;
    }
    override async file(id: string, limit: number, signal: AbortSignal) {
      signal.throwIfAborted();
      const bytes = files.get(id);
      assert.ok(bytes && bytes.length <= limit, `Unexpected download: ${id}`);
      downloads.push(id);
      return bytes;
    }
  }
  const web = await fixturePage(root);
  try {
    const runtime = await startRuntime(audit, { url: 'http://example.invalid/v1', key: randomUUID(), alias: 'synthetic-bi-missing',
      fetch: syntheticGateway, isolatedJob: true }, profile);
    try {
      let linkReads = 0;
      const adapter = await startAdapter(root, runtime, () => {}, true, undefined, {
        readCredentials: names => Object.fromEntries(names.flatMap(name => name === 'OEP_TELEGRAM_ALLOWED_USER_ID' ? [[name, '42']] :
          name === 'OEP_TELEGRAM_BI_BOT_TOKEN' ? [[name, '72:fixture-bi']] : [])),
        createApi: value => new SyntheticBot(value),
      }, undefined, undefined, undefined, { fetchBiPage: (...args) => {
        linkReads++;
        return web.fetchBiPage(...args);
      } });
      try {
        const api = await webAPI(adapter.pairURL());
        const jobs = async (signal?: AbortSignal) => (await (await api.get('/api/jobs', signal)).json()).sources as
          { id: number; ref: string; state: string; hasFile: number; needsSupplement?: string }[];
        const received = (id: number, topic = 7) => until(async () =>
          replies.find(reply => reply.topic === topic && reply.text.includes(String(id)))?.text, 25_000);
        add(801, { text: intakeText });
        attach(802, 'markdown', 'synthetic.md');
        attach(803, 'pdf', 'synthetic.pdf');
        add(804, { photo: [{ file_id: 'photo', file_size: png.length }] });
        add(805, { text: url });
        add(806, { text: 'https://127.0.0.1/synthetic' });
        attach(807, 'unsupported', 'synthetic.exe', 16);
        attach(808, 'oversized', 'oversized.pdf', 21 * 1024 * 1024);
        for (const id of [801, 802, 805]) assert.match(await received(id), /外掛未安裝.*已保存/);
        for (const id of [803, 804]) assert.match(await received(id), /外掛未安裝.*原始檔已保存.*補充 UTF-8/);
        assert.match(await received(806), /不符合已核准公開 HTTPS/);
        for (const id of [807, 808]) assert.match(await received(id), /外掛未安裝.*已拒絕/);
        assert.deepEqual(downloads, ['markdown', 'pdf', 'photo']);
        assert.equal(linkReads, 0);
        assert.equal((await (await api.get(endpoint)).json()).reviews.length, 0);
        const sources = new Map((await jobs()).map(source => [source.id, source]));
        assert.equal(sources.get(805)?.ref, url);
        assert.equal(sources.get(805)?.hasFile, 0);
        assert.equal(sources.get(806)?.state, 'blocked');
        assert.equal((await api.get('/api/jobs/source/806')).status, 404);
        for (const id of [807, 808]) {
          assert.equal(sources.get(id)?.state, 'rejected');
          assert.equal((await api.get('/api/jobs/source/' + id)).status, 404);
        }
        add(809, { text: '/supplement 804 Unrelated synthetic topic' }, 8);
        await until(async () => replies.find(reply => reply.topic === 8 && reply.text.includes('無法存取')), 25_000);
        assert.equal((await jobs()).find(({ id }) => id === 804)?.needsSupplement, 'optional');
        add(810, { text: '/supplement 804 ' + intakeImageText });
        const supplemented = await until(async () => replies.filter(reply => reply.topic === 7 && reply.text.includes('804')).at(1)?.text, 25_000);
        assert.match(supplemented, /外掛未安裝.*已保存/);
        assert.equal((await jobs()).find(({ id }) => id === 804)?.needsSupplement, undefined);
        const browser = await chromium(join(root, 'saved-inbox-chromium'));
        try {
          await install(browser, adapter.pairURL());
          await openBuilder(browser);
          await fill(browser, '#bi-builder-title', 'Synthetic saved Telegram vault');
          await click(browser, '#bi-builder-create-workspace');
          await browser.ready('document.querySelector("#bi-builder-inbox-save").disabled === false');
          const disable = await api.post('/api/plugins/' + plugin + '/disable', {});
          assert.equal(disable.status, 200);
          {
            using db = new DatabaseSync(join(root, 'web.sqlite'));
            db.exec("UPDATE agents SET reply_locale='en' WHERE id='bi'");
          }
          add(811, { text: intakeDisabled });
          assert.match(await received(811), /plugin is disabled.*was saved/);
          assert.equal((await api.post('/api/plugins/' + plugin + '/enable', {})).status, 200);
          await openBuilder(browser);
          await showStage(browser, 'convert');
          await openSettings(browser, 'convert');
          await click(browser, '#bi-builder-inbox summary');
          await browser.ready('document.querySelector("#bi-builder-inbox-saved").textContent.includes("6 筆")');
          await click(browser, '#bi-builder-inbox-resume');
          await browser.ready('document.querySelector("#bi-builder-inbox-resume-feedback").textContent.includes("已排入處理")');
          // Repeating the operation while running must reuse the same work and original sources.
          await click(browser, '#bi-builder-inbox-resume');
          const accepted = [801, 802, 803, 804, 805, 811];
          let reviewed = 0;
          while (reviewed < accepted.length) {
            reviewed = await until(async signal => {
              const sources = (await jobs(signal)).filter(({ id }) => accepted.includes(id));
              assert.deepEqual(sources.filter(({ state }) => state === 'blocked'), [], 'resumed sources must reach review');
              const complete = sources.filter(({ state }) => state === 'awaiting_review').length;
              return complete > reviewed ? complete : undefined;
            }, 35_000);
          }
          const { reviews } = await (await api.get(endpoint)).json();
          assert.deepEqual(reviews.map(({ id }: { id: string }) => id).sort(), accepted.map(id => 'telegram-bi-' + id));
          assert.ok(reviews.every(({ status, publication }: { status: string; publication: unknown }) => status === 'pending' && publication === null));
          assert.equal(linkReads, 1);
          for (const [id, bytes] of [[801, Buffer.from(intakeText)], [802, markdown], [803, document], [804, png]] as const) {
            assert.deepEqual(Buffer.from(await (await api.get('/api/jobs/source/' + id)).arrayBuffer()), bytes);
          }
          using db = new DatabaseSync(join(root, 'knowledge.sqlite'), { readOnly: true });
          const provenance = db.prepare('SELECT * FROM review_provenance').all();
          assert.equal(provenance.length, accepted.length);
          for (const { origin, source_key, delivery_destination, review_id } of provenance) {
            assert.equal(origin, 'telegram');
            assert.equal(source_key, review_id);
            assert.deepEqual(JSON.parse(String(delivery_destination)), {
              accountId: 'telegram-bi', conversationKey: 'topic:7', bindingRevision: 1, agentId: 'bi',
            });
          }
        } finally { await browser.close(); }
      } finally { await adapter.close(); }
    } finally { await runtime.stop(); }
  } finally { await web.close(); }
});

function evidenceQuestions(snapshot: Snapshot) {
  const cards = new Map(snapshot.cards.map(card => [card.id, card]));
  const fields = new Map<string, string>();
  for (const { field, passageIds } of snapshot.repository?.evidence ?? []) {
    if (typeof field !== 'string' || !Array.isArray(passageIds)) continue;
    for (const id of passageIds) if (typeof id === 'string') fields.set(id, fieldLabel(field));
  }
  const eligible = snapshot.passages.filter(passage => passage.cardId && cards.has(passage.cardId));
  const han = /\p{Script=Han}/u;
  return (['en', 'zh'] as const).flatMap(language => {
    const local = eligible.filter(passage => han.test(passage.text) === (language === 'zh'));
    const used = new Set<string>();
    const chosen = [];
    for (const passage of local) {
      const field = fields.get(passage.id);
      const card = cards.get(passage.cardId!)!;
      if (used.has(card.id) || !field || passage.text.trim().length < 3 || card.title.length > 180 || field.length > 80) continue;
      const question = language === 'zh' ? `來源對「${card.title}」的 ${field} 欄位記載了什麼？請引用該欄位的證據。` :
        `What does the source record for the ${field} field of ${card.title}? Cite the evidence for that field.`;
      const matches = (candidate: Snapshot['passages'][number]) => candidate.cardId === card.id && fields.get(candidate.id) === field;
      chosen.push({ language, question, matches, card, passage, kind: 'field' as const });
      used.add(card.id);
      if (chosen.length === 3) break;
    }
    let excerpts = 0;
    for (const passage of local) {
      if (used.has(passage.cardId!) || passage.text.length < 24) continue;
      const opening = passage.text.trim().split(/\s+/u).slice(0, 24).join(' ').slice(0, 180).toWellFormed();
      const question = language === 'zh' ? `來源對「${opening}」有哪些說明？請引用原文。` :
        `What does the source say about “${opening}”? Quote the relevant evidence.`;
      const matches = (candidate: Snapshot['passages'][number]) => candidate.text === passage.text;
      chosen.push({ language, question, matches, card: cards.get(passage.cardId!)!, passage, kind: 'excerpt' as const });
      used.add(passage.cardId!);
      if (++excerpts === 2) break;
    }
    return chosen;
  });
}

test('optionally verifies a local owner repository export', {
  skip: !ownerExport || !existsSync(ownerExport) ? 'OEP_MARKET_INTEL_DIR is unavailable' : false,
  timeout: 300_000,
}, async (context) => {
  const root = dataDirectory();
  let phase = 'startup';
  try {
    const profile = join(root, 'profile');
    const audit = join(root, 'audit');
    mkdirSync(profile);
    mkdirSync(audit);
    const live = process.env.OEP_LIVE_GATEWAY === '1';
    const config = live ? { ...gatewaySettings(), alias: gatewayAliases[0], aliases: gatewayAliases } : {
      url: 'http://example.invalid/v1', key: randomUUID(), alias: 'synthetic-bi-plugin',
      fetch: (async (_target, init) => {
        const wire = JSON.parse(String(init?.body)) as WireRequest;
        const input = JSON.parse(String(wire.messages.find(({ role }) => role === 'user')?.content));
        const passage = input.evidence?.[0];
        return passage ? reply({ state: 'answer', citations: [{ passageID: passage.id, quote: passage.text }] }) :
          reply({ state: 'abstain' });
      }) satisfies typeof fetch,
    };
    const runtime = await startRuntime(audit, { ...config, isolatedJob: true }, profile);
    try {
      const adapter = await startAdapter(root, runtime, () => {}, false, undefined, undefined, undefined, undefined,
        async () => [ownerExport!]);
      try {
        const api = await webAPI(adapter.pairURL());
        const browser = await chromium(join(root, 'chromium'));
        let vault: string;
        try {
          phase = 'install';
          await install(browser, adapter.pairURL());
          await openBuilder(browser);
          phase = 'validate';
          await click(browser, '#bi-builder-folder');
          await sourceFeedback(browser, '已選取 BI 匯出資料夾');
          assert.equal(await builderText(browser, 'folder'), ownerExport);
          await click(browser, '#bi-builder-consent');
          await click(browser, '#bi-builder-create-workspace');
          await sourceFeedback(browser, '已建立');
          await showStage(browser, 'convert');
          await click(browser, '#bi-builder-repository');
          await browser.ready('document.querySelector("#bi-builder-submit")?.hidden === false', 60_000);
          phase = 'owner-review';
          const review = await stage(browser, api);
          vault = review.vault;
          assert.equal((await api.post(endpoint, { action: 'approve', id: review.id, edit: review.edit })).status, 200);
          assert.equal((await api.post(endpoint, { action: 'publish', id: review.id })).status, 200);
        } finally { await browser.close(); }
        phase = 'bind';
        assert.equal((await bind(api, [vault!])).status, 200);
        const sessionResponse = await api.post('/api/sessions', { agent: 'inspector' });
        assert.equal(sessionResponse.status, 201);
        const { id } = await sessionResponse.json();
        const snapshot = runtime.knowledge?.reviewStore.snapshot(vault!);
        assert.ok(Boolean(snapshot), 'No published snapshot');
        const questions = evidenceQuestions(snapshot!);
        assert.ok(questions.length >= 3, 'Owner export must provide several citable questions');
        const byId = new Map(snapshot!.passages.map(passage => [passage.id, passage]));
        const ask = async (sample: typeof questions) => {
          const verified: typeof questions = [];
          const counts = { en: [0, 0], zh: [0, 0], field: [0, 0], excerpt: [0, 0] };
          const misses = { unsupported: 0, invalidCitation: 0, differentEvidence: 0, other: 0 };
          for (const item of sample) {
            const { question, matches, language, kind } = item;
            const response = await api.post('/api/sessions/' + id + '/knowledge-ask', { vault, question });
            const answer = await response.json();
            assert.equal(response.status, 200);
            const matched = answer.state === 'verified' && answer.citations.some((citation: { passageID: string; quote: string }) => {
              const passage = byId.get(citation.passageID);
              return passage && matches(passage) && passage.text.includes(citation.quote);
            });
            counts[language][0] += Number(matched);
            counts[language][1]++;
            counts[kind][0] += Number(matched);
            counts[kind][1]++;
            if (matched) verified.push(item);
            else if (answer.state === 'verified') misses.differentEvidence++;
            else if (answer.reason === 'unsupported') misses.unsupported++;
            else if (answer.reason === 'invalid-citation') misses.invalidCitation++;
            else misses.other++;
          }
          context.diagnostic(`${phase} ${verified.length}/${sample.length} verified ${JSON.stringify({ counts, misses })}`);
          return verified;
        };
        phase = 'ask';
        const verified = await ask(questions);
        assert.ok(verified.length > questions.length / 2);
        phase = 'bi-query';
        const scope = () => ({ model: config.alias, vaults: [vault!] });
        let toolChecks = 0;
        for (const { card, passage } of questions.filter(({ kind }) => kind === 'field')) {
          const signal = AbortSignal.timeout(5000);
          const search = runtime.knowledge?.scopedBi({ vault: vault!, text: card.title, type: card.type }, signal, scope);
          assert.ok(search?.state === 'cards' && 'cards' in search && search.cards?.some(({ id }) => id === card.id));
          const detail = runtime.knowledge?.scopedBi({ vault: vault!, card: card.id }, signal, scope);
          assert.ok(detail?.state === 'card' && 'citations' in detail && detail.citations?.some(citation => {
            const source = byId.get(citation.passageID);
            return source && source.cardId === passage.cardId && source.locator === citation.locator && source.text.includes(citation.quote);
          }));
          toolChecks++;
        }
        context.diagnostic(`BI tool ${toolChecks}/${questions.filter(({ kind }) => kind === 'field').length} card lookups with cited detail`);
        if (live) {
          phase = 'chat';
          const cursor = runtime.gatewayCursor();
          const candidate = verified.find(({ kind }) => kind === 'field');
          assert.ok(Boolean(candidate), 'No verified card field for the live chat turn');
          const session = '/api/sessions/' + id;
          assert.equal((await api.post(session + '/turns', { id: randomUUID(), attachments: [], workbook: false,
            text: 'Search for the card with oep_bi_query and read it by card ID. Then call oep_knowledge_ask with the exact question below. Answer with a source citation.\n' +
              candidate!.question })).status, 202);
          const chat = await until(async (signal) => {
            const state = await (await api.get(session + '/state', signal)).json();
            const last = state.runs?.at(-1);
            return last && ['verified', 'failed', 'cancelled'].includes(last.state) ? state : undefined;
          }, 70_000);
          const replies = (chat.messages ?? []).filter(({ role }: { role: string }) => role === 'assistant') as
            { text: string; tools?: { name: string; status: string; output: string }[] }[];
          const tools = replies.flatMap(reply => reply.tools ?? []).filter(({ status }) => status === 'done');
          const lookup = tools.filter(({ name, output }) => name.endsWith('bi_query') && /"state":"(?:cards|card)"/.test(output));
          const expectedIds = snapshot!.passages.filter(candidate!.matches).map(({ id }) => id);
          const asks = tools.filter(({ name }) => name.endsWith('knowledge_ask'));
          const cited = asks.filter(({ output }) => /"state":"verified"/.test(output) &&
            expectedIds.some(id => output.includes('"passageID":' + JSON.stringify(id))));
          const searches = lookup.filter(({ output }) => output.includes('"state":"cards"')).length;
          const details = lookup.filter(({ output }) => output.includes('"state":"card"')).length;
          const answers = replies.filter(reply => reply.text.trim().length > 0).length;
          const completed = Number(chat.runs.at(-1).state === 'verified');
          const passed = completed === 1 && searches > 0 && cited.length > 0 && answers > 0;
          context.diagnostic(`Live chat ${Number(passed)}/1 answered with ${lookup.length} BI query results and ${cited.length}/${asks.length} matching verified knowledge results`);
          if (!passed) context.diagnostic('Live chat counts ' + JSON.stringify({ searches, details, answers, completed,
            requests: runtime.gatewaySince(cursor).map(({ status, upstreamStatus, output, finishReason }) => ({ status, upstreamStatus, output, finishReason })) }));
          assert.ok(passed);
        }
        phase = 'uninstall';
        assert.equal((await api.post('/api/plugins/' + plugin + '/uninstall', {})).status, 200);
        phase = 'ask-after-uninstall';
        assert.ok((await ask(questions)).length > questions.length / 2);
      } finally { await adapter.close(); }
    } finally { await runtime.stop(); }
  } catch {
    throw new Error('Owner repository test failed at ' + phase);
  } finally {
    if (dirname(root) === resolve(process.env.OEP_DATA_DIR!) && root !== resolve(process.env.OEP_DATA_DIR!)) {
      await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
    }
  }
});

test('reviews 1,100 cards in both locales, keeps decisions on reload and publishes only accepted changes', { timeout: 150_000 }, async (context) => {
  const root = mkdtempSync(join(dataDirectory(), 'rv-'));
  const profile = join(root, 'profile');
  mkdirSync(profile);
  const audit = join(root, 'runtime');
  mkdirSync(audit);
  const gateway = { url: 'http://example.invalid/v1', key: randomUUID() };
  const [urlName, keyName] = gatewayCredentialNames;
  const credentials = new Map<string, string>([[urlName, gateway.url], [keyName, gateway.key]]);
  const runtime = await startRuntime(audit, { ...gateway,
    alias: 'synthetic-card-review', fetch: syntheticGateway, isolatedJob: true }, profile);
  context.after(() => runtime.stop());
  const app = await startAdapter(root, runtime, () => {}, false, undefined, undefined, undefined, undefined, undefined,
    { colleaguePreview: true, gatewayCurrent: gateway, gatewayCredentials: {
      readCredentials: (names) => Object.fromEntries(names.map((name) => [name, credentials.get(name)])),
      writeCredential: () => { throw new Error('Opening and cancelling Gateway settings must not write credentials'); },
    } });
  context.after(() => app.close());
  const browser = await chromium(join(root, 'chromium'));
  context.after(() => browser.close());
  const api = await webAPI(app.pairURL());
  const store = runtime.knowledge!.reviewStore;
  const vault = { id: 'review-fixture', kind: 'bi' as const, title: 'Synthetic Market Review' };
  const schema = store.installReviewSchema(vault.id, 'review-fixture', '1', ['account']).sha256;
  const card = (id: string, title: string, type = 'account', domain = 'aidc', stage = 'Prospect'): Snapshot['cards'][number] => ({
    id, type, title, key: id, version: '1', fields: { account: { card: title, stage, verified: true } },
    ...(domain && { domainAssignment: { id: domain, label: domain === 'aidc' ? 'AIDC' : 'Robotics', basis: 'owner' as const } }),
  });
  const quote = 'Synthetic account has a verified agreement.';
  const evidence = (sourceId: string, cards: Snapshot['cards']) => cards.map(({ id }) =>
    ({ cardId: id, field: 'account', sourceId, start: 0, end: quote.length }));
  const basic = [card('existing', 'Existing account'), card('remove', 'Retired account'), card('keep', 'Retained account')];
  const base: Candidate = { vault, schema, sources: [{ id: 'base-source', ref: 'Synthetic-base.md', original: quote, markdown: quote }],
    cards: basic, evidence: evidence('base-source', basic), relationships: [] };
  store.stage('review-base-fixture', base);
  store.decideReview('review-base-fixture', 0, 'approved');
  const { revision } = store.publishReview('review-base-fixture');
  const added = Array.from({ length: 1100 }, (_, index) => card('add-' + index, 'Synthetic account ' + String(index).padStart(4, '0'),
    index % 3 ? 'account' : 'signal', index < 2 ? 'robotics' : index === 2 ? '' : 'aidc'));
  const updated = [card('existing', 'Existing account', 'account', 'aidc', 'Won')];
  const hash = sha256(quote);
  store.uploadReviewSource(hash, Buffer.from(quote));
  const proposal: ChangeSet = { vault, parent: revision, schema, addCards: added, updateCards: updated, removeCards: ['remove'],
    sources: [{ id: 'draft-source', ref: 'Synthetic-market.md', sha256: hash, locator: 'page:7' }],
    evidence: evidence('draft-source', [...added, ...updated]), relationships: [{ from: 'add-0', to: 'add-2', kind: 'related' }] };
  const id = 'review-large-fixture';
  store.stage(id, proposal);
  const decide = (payload: object) => api.post(endpoint + '/card-decisions', { id, ...payload });
  assert.equal((await decide({ cards: ['keep'], edit: 0, decision: 'accepted' })).status, 422);
  assert.equal((await api.post(endpoint, { action: 'approve-cards', id, edit: 0 })).status, 422);

  const fit = (width: number) => browser.command('Emulation.setDeviceMetricsOverride', { width, height: 950, deviceScaleFactor: 1, mobile: false });
  const capture = async (frame: string, scroll?: string) => {
    const output = process.env.REVIEW_NAV_CAPTURE;
    if (!output) return;
    mkdirSync(output, { recursive: true });
    await browser.evaluate(scroll ?? 'window.scrollTo(0, 0)');
    const { data } = await browser.command<{ data: string }>('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(output, frame + '.png'), Buffer.from(data, 'base64'));
  };
  const select = async (selector: string, value: string) => {
    await browser.ready(`[...document.querySelector('${selector}').options].some(item => item.value === ${JSON.stringify(value)})`);
    await fill(browser, selector, value);
  };
  const counts = (text: string) => browser.ready(`document.querySelector('#review-cards-status').textContent.includes(${JSON.stringify(text)})`);
  const review = async () => {
    if (await browser.evaluate('document.querySelector("#session-sidebar").hidden')) await click(browser, '#toggle-sidebar');
    await click(browser, '#open-review');
    await browser.ready(`document.querySelector('#review-bi-pending [data-feature-focus="review-${id}"]')?.checkVisibility()`);
    await click(browser, `#review-bi-pending [data-feature-focus="review-${id}"]`);
    await browser.ready('document.querySelector("#review-cards-list [data-review-card]")?.checkVisibility()');
  };

  await fit(1480);
  await install(browser, app.pairURL());
  await browser.ready('document.querySelector("#rail-plugins summary").textContent === "外掛"');
  await browser.ready('document.querySelector("#new-session")?.checkVisibility()');
  await click(browser, '#new-session');
  await browser.ready('document.querySelector("#sessions [aria-current=true]")?.checkVisibility()');
  const session = await browser.evaluate<string>('document.querySelector("#sessions [aria-current=true]").dataset.session');
  const sessionSelector = '#sessions [data-session="' + session + '"]';
  assert.equal(await browser.evaluate('document.querySelector("#new-session").closest(".agent-session-group").querySelectorAll(".project").length'), 1);
  assert.equal(await browser.evaluate('document.querySelector("#main-features #open-knowledge")'), null);
  const pluginLink = '#rail-plugins [data-plugin-category=knowledge-building] ' + entry;
  await browser.ready(`document.querySelector(${JSON.stringify(pluginLink)})?.checkVisibility()`);
  await click(browser, '#rail-plugins summary');
  assert.equal(await browser.evaluate(`document.querySelector(${JSON.stringify(pluginLink)}).checkVisibility()`), false);
  await click(browser, '#rail-plugins summary');
  await click(browser, pluginLink);
  await browser.ready('document.querySelector("#plugin-page-title").textContent === "BI 知識庫"');
  assert.ok(await browser.evaluate('document.querySelector(' + JSON.stringify(sessionSelector) + ')?.checkVisibility()'));
  await capture('zh-TW-plugins-wide');

  await browser.evaluate("location.hash = '#view=knowledge'");
  await browser.ready('document.querySelector("#capability-knowledge").getAttribute("aria-selected") === "true" && document.querySelector("#vault").value === "review-fixture"');
  await click(browser, '#knowledge-access button');
  await browser.ready('document.querySelector("#chat-files .feature-preview input[type=checkbox]")?.checkVisibility()');
  await browser.evaluate("window.confirm = () => true");
  await reviewAction(browser, '同意模型使用');
  await browser.ready('document.querySelector("#chat-files .feature-preview button")?.textContent === "撤回模型同意"');
  assert.equal(store.overview().find(item => item.id === vault.id)?.modelEnabled, true);
  await browser.ready('document.querySelector("#chat-files .feature-preview input[type=checkbox]")?.checkVisibility()');
  await click(browser, '#chat-files .feature-preview input[type=checkbox]');
  await browser.ready('document.querySelector("#chat-files .feature-preview [role=status]").textContent === "已儲存"');
  assert.ok((await (await api.get('/api/agents/main')).json()).agent.knowledgeReads.includes(vault.id));
  await capture('zh-TW-knowledge-access-wide');
  await closePreview(browser);

  const started = performance.now();
  await review();
  const opened = performance.now() - started;
  context.diagnostic(`1,102 changes opened in ${Math.round(opened)} ms, with 50 card rows mounted`);
  assert.ok(opened < 5000, 'Initial card review should stay interactive for a large draft');
  assert.equal(await browser.evaluate('document.querySelectorAll("#review-cards-list [data-review-card]").length'), 50);
  await counts('1102');
  await click(browser, '#review-cards-next');
  await browser.ready('document.querySelector("#review-cards-list").textContent.includes("0050")');
  await click(browser, '#review-cards-previous');
  await select('#review-cards-change', 'changed');
  assert.deepEqual(await browser.evaluate('[...document.querySelectorAll("#review-cards-list [data-review-card]")].map(item => item.dataset.reviewCard)'), ['existing']);
  await click(browser, '[data-review-card=existing] button');
  await browser.ready('document.querySelector("#chat-files [data-bi-markdown=toggle-form]")?.checkVisibility()');
  await click(browser, '#chat-files [data-bi-markdown="toggle-form"]');
  assert.match(await browser.evaluate<string>('document.querySelector(".review-card-fields").innerText'), /Prospect[\s\S]*Won/);
  assert.match(await browser.evaluate<string>('document.querySelector(".review-card-evidence").innerText'), /Synthetic-market\.md[\s\S]*第 7 頁/);
  assert.equal(await browser.evaluate('document.querySelector(".review-card-fields").innerText.includes("{")'), false);
  await click(browser, '#review-cards-accepted');
  await counts('已採用 1');
  assert.equal((await decide({ cards: ['existing'], edit: 0, decision: 'rejected' })).status, 422);
  await select('#review-cards-change', 'removed');
  await click(browser, '[data-review-card=remove] button');
  await click(browser, '#review-cards-rejected');
  await counts('已排除 1');
  await select('#review-cards-change', 'added');
  await select('#review-cards-domain', 'robotics');
  await counts('顯示 2／1102');
  await click(browser, '#review-cards-select-filtered');
  await counts('已選取 2');
  await click(browser, '#review-cards-apply-selected');
  await counts('已採用 3');

  const assistantSettings = '#agent-list [data-agent=main] .agent-row-settings';
  await click(browser, assistantSettings);
  await browser.ready('document.querySelector("#chat-files #agent-tab-basic")?.checkVisibility()');
  await click(browser, '#close-agent');
  await browser.ready('document.querySelector("#chat-files .review-card-fields")?.checkVisibility()');

  await click(browser, '#open-settings');
  await click(browser, '#settings-nav [data-section=model]');
  await click(browser, '#open-gateway-settings');
  await browser.ready('document.querySelector("#chat-files #gateway-editor")?.checkVisibility() && !document.querySelector("#gateway-editor-url").disabled');
  assert.equal(await browser.evaluate('document.querySelector("#gateway-editor-url").value'), gateway.url);
  assert.equal(await browser.evaluate('document.querySelector("#gateway-editor-key").value'), '');
  await click(browser, '#gateway-editor-cancel');
  await click(browser, sessionSelector);
  await browser.ready('document.querySelector("#chat-view")?.checkVisibility() && document.querySelector(' +
    JSON.stringify(sessionSelector + '[aria-current=true]') + ')?.checkVisibility()');
  await review();
  await counts('已採用 3');
  await select('#review-cards-change', 'added');
  await select('#review-cards-type', 'account');
  await click(browser, '#review-cards-attention');
  await counts('顯示 1／1102');
  await click(browser, '#review-cards-attention');
  await fill(browser, '#review-cards-search', 'account 0002');
  await click(browser, '[data-review-card=add-2] input');
  await click(browser, '#review-cards-delete-selected');
  await counts('已排除 2');
  await select('#review-cards-type', '');
  await fill(browser, '#review-cards-search', 'account 000');
  await click(browser, '#review-cards-select-all');
  await counts('已選取 1102');
  await click(browser, '#review-cards-clear-selection');
  await click(browser, '[data-review-card=add-0] button');
  await inLocales(browser, async locale => {
    await assertNoForbiddenShellText(browser, '#review-card-workspace', locale);
    await assertNoForbiddenShellText(browser, '#chat-files', locale);
  });
  await capture('zh-TW-review-wide');

  await fit(460);
  await assertWorkbenchFits(browser, 'narrow card review');
  await capture('zh-TW-review-narrow');
  await capture('zh-TW-review-detail-narrow', 'document.querySelector("#chat-files").scrollIntoView({ block: "start" })');
  await selectLocale(browser, 'en');
  await browser.evaluate("localStorage.setItem('oep.activeView', 'knowledge'); window.reviewReload = true");
  await browser.command('Page.reload');
  await browser.ready('window.reviewReload !== true && document.documentElement.lang === "en" && document.querySelector("#capability-knowledge").getAttribute("aria-selected") === "true"');
  await review();
  await counts('Accepted 3');
  await counts('Excluded 2');
  await assertNoForbiddenShellText(browser, '#review-card-workspace', 'en');
  await select('#review-cards-decision', 'rejected');
  assert.deepEqual(await browser.evaluate('[...document.querySelectorAll("#review-cards-list [data-review-card]")].map(item => item.dataset.reviewCard).sort()'),
    ['add-2', 'remove']);
  await reviewAction(browser, 'Approve');
  await browser.evaluate('window.confirm = () => true');
  await reviewAction(browser, 'Publish');
  await browser.ready('document.querySelector("#chat-files .preview-body").innerText.includes("Published")');
  const published = store.snapshot(vault.id)!;
  assert.deepEqual(published.cards.map(item => item.id).sort(), ['add-0', 'add-1', 'existing', 'keep', 'remove']);
  assert.deepEqual(published.cards.find(item => item.id === 'existing')?.fields.account, updated[0].fields.account);
  assert.ok(!published.passages.some(item => item.cardId === 'add-2'));
  assert.ok(published.passages.some(item => item.cardId === 'remove' && item.sourceId === 'base-source'));
  assert.deepEqual(published.relationships, []);
  await closePreview(browser);
  await browser.evaluate('document.querySelector("#review-bi-history").closest("details").open = true');
  await click(browser, `#review-bi-history [data-feature-focus="review-${id}"]`);
  await counts('Accepted 3');
  await browser.ready('Boolean(document.querySelector("#review-cards-history"))');
});
test('authors BI Skill, benchmark and Dashboard proposals with review, revisions and confidentiality', { timeout: 300_000 }, async () => {
  const root = dataDirectory();
  const profile = join(root, 'profile');
  const audit = join(root, 'audit');
  mkdirSync(profile);
  mkdirSync(audit);
  const fixture = syntheticDomainPacks(join(root, 'synthetic-export'));
  const workspaceData = join(root, 'plugin-data', plugin);
  mkdirSync(workspaceData, { recursive: true });
  {
    // Open a pre-chat audit database so the host also exercises the additive migration.
    using db = new DatabaseSync(join(workspaceData, 'workspaces.sqlite'));
    db.exec(`CREATE TABLE assist_audit (id INTEGER PRIMARY KEY, scope TEXT NOT NULL,
      at INTEGER NOT NULL, action TEXT NOT NULL, provider TEXT, revision INTEGER, issue TEXT) STRICT`);
  }
  const quote = 'Baseline avionics trial was scheduled.';
  let completions = 0;
  const gateway: typeof fetch = async (target, init) => {
    const wire = JSON.parse(String(init?.body)) as WireRequest;
    const input = JSON.parse(String(wire.messages.find(({ role }) => role === 'user')?.content));
    if (!input.instruction) return syntheticGateway(target, init);
    completions++;
    const [stage, locale, action] = input.instruction.split(' ');
    const system = wire.messages.find(({ role }) => role === 'system')?.content;
    assert.equal(input.domain.id, 'aerospace');
    assert.equal(input.domain.description, 'Flight control and telemetry');
    assert.equal(input.schema.template.cardType, 'Trend');
    assert.ok(input.schema.fields.includes('stage'));
    assert.deepEqual(input.sample.map(({ title }: { title: string }) => title), ['flight-baseline']);
    assert.ok(input.sample[0].evidence.some(({ text, locator }: { text: string; locator: string }) => text === quote && locator));
    if (action === 'refine') {
      assert.equal(input.conversation.length, 2);
      assert.match(JSON.stringify(input.currentDraft), new RegExp('first-' + locale.toLowerCase()));
    }
    const name = action + '-' + locale.toLowerCase();
    if (stage === 'ingest') {
      assert.match(String(system), /extraction Skill/);
      if (action.startsWith('skill-')) {
        assert.match(String(system), /complete revised Skill Markdown/);
        if (action === 'skill-refine') {
          assert.equal(input.conversation.length, 1);
          assert.match(input.currentDraft.instructions, /skill-first/);
        } else assert.match(input.currentDraft.instructions, /Unsaved aerospace rules/);
        return reply({ reply: name, proposal: { name, description: 'Synthetic Skill revision',
          instructions: '## Aerospace timelines\n\nKeep milestones and cited specifications. ' + name } });
      }
      return reply({ reply: name, proposal: { name: action === 'invalid' ? 'INVALID NAME' : 'flight-' + name,
        description: 'Synthetic extraction draft', instructions: 'Extract only evidence-backed trial stages. ' + name,
        ...(action === 'permissions' && { permissions: ['filesystem'] }) } });
    }
    if (stage === 'testing') {
      assert.match(String(system), /verbatim contiguous quote/);
      return reply({ reply: name, proposal: { name, questions: [{ question: 'What is scheduled? ' + name,
        expect: action === 'invalid' ? 'Baseline avionics trial was scheduled!' : quote }] } });
    }
    assert.match(String(system), /cards\(id,entity_type,canonical_key,name,version\)/);
    const id = action === 'replace' ? 'analysis-aerospace-stage' : 'analysis-trial-summary';
    if (action === 'replace') assert.match(input.selectedImportedAnalyses.find((analysis: { id: string }) => analysis.id === id).code, /JOIN fields/);
    return reply({ reply: name, proposal: { views: ['overview'], analyses: [id], definitions: [{
      id, title: 'Synthetic trial summary ' + name, question: 'Which cards have trials?',
      code: action === 'invalid' ? 'DELETE FROM cards' : 'SELECT name FROM cards ORDER BY name',
    }] } });
  };
  const helper = memoryHelper(root);
  const runtime = await startRuntime(audit, { url: 'http://example.invalid/v1', key: randomUUID(),
    alias: 'synthetic-bi-ai-assist', fetch: gateway, isolatedJob: true }, profile);
  const adapter = await startAdapter(root, runtime, () => {}, false, undefined, undefined, { executor: helper.executor },
    undefined, async () => [fixture], { version: '1.0.6' });
  const browser = await chromium(join(root, 'ai-chromium'));
  const visible = (selector: string) => browser.ready(`document.querySelector(${JSON.stringify(selector)})?.checkVisibility() &&
    !document.querySelector(${JSON.stringify(selector)}).matches(':disabled')`, 45_000);
  const capture = async (locale: Locale, stage: string) => {
    const output = process.env.OEP_BI_SCREENSHOTS;
    if (!output) return;
    mkdirSync(output, { recursive: true });
    await browser.evaluate(`(() => {
      document.activeElement.blur();
      for (let panel = document.querySelector('#bi-builder-ai-${stage}-assist').parentElement; panel; panel = panel.parentElement) {
        panel.scrollTop = 0;
      }
    })()`);
    const { data } = await browser.command<{ data: string }>('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(output, `${locale}-ai-${stage}.png`), Buffer.from(data, 'base64'));
  };
  const pluginCall = (method: string, params: object) => browser.evaluate<any>(`(async () => {
    const { request } = await import('/api.js');
    const [plugin] = await request('/api/plugins');
    const path = '/api/plugins/' + plugin.id;
    if (globalThis.syntheticBiGrant?.digest !== plugin.digest) {
      const { token } = await request(path + '/pages/oep.bi-knowledge.build/' + plugin.digest);
      globalThis.syntheticBiGrant = { token, digest: plugin.digest };
    }
    return request(path + '/runtime', { data: { method: ${JSON.stringify(method)}, params: ${JSON.stringify(params)} },
      pluginToken: globalThis.syntheticBiGrant.token });
  })()`, AbortSignal.timeout(60_000));
  try {
    const api = await webAPI(adapter.pairURL());
    await install(browser, adapter.pairURL(), previousPackage(root, '1.5.0'));
    await openBuilder(browser);
    await click(browser, '#bi-builder-consent');
    await click(browser, '#bi-builder-import-workspace');
    await sourceFeedback(browser, 'Synthetic domain packs', 60_000);
    const schema = await browser.evaluate<string>('document.querySelector("#bi-builder-schema").value');
    const { choices } = await pluginCall('bi.catalog', {});
    const vault = choices.find((choice: { id: string }) => choice.id === schema).vault;
    const working = await pluginCall('bi.workspace', { vault });
    assert.equal(working.summary.cards, 2);
    await showStage(browser, 'testing');
    await click(browser, '#bi-builder-prepare-workspace');
    await visible('#bi-builder-submit');
    const review = await stage(browser, api);
    const before = await (await api.post(endpoint, { action: 'compare', id: review.id })).json();
    assert.equal(before.candidate.cards.length, 2);
    await click(browser, '#open-capabilities');
    const update = '[...document.querySelectorAll("#plugins-list button")].find(button => button.textContent === "從檔案更新")';
    await browser.ready(`${update}?.checkVisibility()`);
    await browser.evaluate(`${update}.click()`);
    await consentPlugin(browser, previousPackage(root, '1.6.3'));
    const [upgraded] = await (await api.get('/api/plugins')).json();
    assert.equal(upgraded.previousVersion, '1.5.0');
    assert.equal(upgraded.version, '1.6.3');
    const after = await (await api.post(endpoint, { action: 'compare', id: review.id })).json();
    assert.deepEqual(after.candidate, before.candidate);
    await openBuilder(browser);
    assert.deepEqual(await pluginCall('bi.workspace', { vault }), working);
    assert.equal(await browser.evaluate('document.querySelector("#bi-builder-schema").value'), schema);

    const provider = 'codex_cli';
    assert.equal((await api.post('/api/settings/external-helpers/recheck', { provider })).status, 200);
    assert.equal((await api.post('/api/settings/external-helpers', { provider, enabled: true, confirmEachRun: true,
      termsConfirmed: false, revision: 1, warningAccepted: true })).status, 200);

    const scope = { schema, domain: 'aerospace' };
    const issueStatus = {
      ingest: { 'zh-TW': '未通過格式或權限檢查', en: 'failed the format or permissions check' },
      testing: { 'zh-TW': '與來源證據原文不符', en: 'could not be found verbatim' },
      dashboard: { 'zh-TW': '未通過唯讀 SQL', en: 'failed the read-only SQL' },
    };
    await browser.command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1040, deviceScaleFactor: 1, mobile: false });
    for (const locale of ['zh-TW', 'en'] as const) {
      if (locale === 'en') {
        await selectLocale(browser, locale, '#menu-locale');
        await browser.command('Emulation.setDeviceMetricsOverride', { width: 390, height: 1120, deviceScaleFactor: 1, mobile: false });
        await openBuilder(browser);
      }
      for (const stage of ['ingest', 'testing', 'dashboard'] as const) {
        const panel = stage === 'dashboard' ? 'review-dashboard' : stage;
        const prefix = '#bi-builder-ai-' + stage + '-';
        await chooseScope(browser, scope.domain);
        if (stage === 'dashboard') {
          await click(browser, '#bi-builder-step-review');
          await browser.ready(`document.querySelector('#review-card-workspace')?.dataset.reviewId === ${JSON.stringify(review.id)}`);
          await closePreview(browser);
          await visible('#bi-builder-review-panel');
        } else await showStage(browser, stage);
        await openSettings(browser, panel);
        await visible(prefix + 'assist > h4');
        await visible(prefix + 'instruction');
        assert.equal(await browser.evaluate(`document.querySelector('${prefix}assist > h4').textContent`),
          locale === 'zh-TW' ? 'AI 協助' : 'AI assistance');
        const scopeLine = `document.querySelector('${prefix}assist').closest('.bi-settings').firstElementChild`;
        assert.equal(await browser.evaluate(`${scopeLine}.classList.contains('bi-current-domain') && ${scopeLine}.checkVisibility()`), true);
        assert.equal(await browser.evaluate(`document.querySelector('${prefix}assist').closest('.bi-settings').querySelector('select[id$="pack-domain"]')`), null);
        assert.match(await browser.evaluate<string>(`${scopeLine}.textContent`),
          locale === 'zh-TW' ? /目前領域：航太（在上方切換）/ : /Current domain: Aerospace \(change above\)/);
        assert.equal(await browser.evaluate(`document.querySelector('${prefix}provider').value`), 'gateway');
        const expectStatus = (text: string) => browser.ready(`document.querySelector('${prefix}status')?.textContent.includes(${JSON.stringify(text)}) &&
          !document.querySelector('${prefix}instruction').matches(':disabled')`, 50_000);
        const turn = async (action: string, status: string) => {
          await fill(browser, prefix + 'instruction', stage + ' ' + locale + ' ' + action);
          const button = await browser.evaluate<string>(`document.querySelector('${prefix}generate').textContent`);
          assert.ok(button.length);
          await click(browser, prefix + 'generate');
          await expectStatus(status);
        };
        const original = await pluginCall('bi.questions', scope);
        await turn('invalid', issueStatus[stage][locale]);
        assert.equal(await browser.evaluate(`document.querySelector('${prefix}accept').hidden`), true);
        const ready = locale === 'zh-TW' ? '請核對差異' : 'ready for review';
        await turn('first', ready);
        await click(browser, prefix + 'refine');
        assert.equal(await browser.evaluate(`document.activeElement.id`), prefix.slice(1) + 'instruction');
        await turn('refine', ready);
        await closePreview(browser);
        await openSettings(browser, panel);
        await visible(prefix + 'accept');
        const transcript = await browser.evaluate<string>(`document.querySelector('${prefix}turns').textContent`);
        assert.ok(transcript.includes(stage + ' ' + locale + ' first'));
        assert.ok(transcript.includes(stage + ' ' + locale + ' refine'));
        assert.match(await browser.evaluate<string>(`document.querySelector('${prefix}diff ins').textContent +
          document.querySelector('${prefix}diff').textContent`), /refine-/);
        assert.ok(await browser.evaluate(`Boolean(document.querySelector('${prefix}diff del'))`));
        await capture(locale, stage);
        await click(browser, prefix + 'reject');
        await expectStatus(locale === 'zh-TW' ? '已拒絕提案' : 'Proposal rejected');
        assert.deepEqual(await pluginCall('bi.questions', scope), original);
        await turn('accepted', ready);
        let previousSkillTab;
        const localDraft = '# Unsaved AI Skill edits';
        if (stage === 'ingest') {
          await click(browser, '#bi-builder-open-skill');
          previousSkillTab = await browser.evaluate<string>(`document.querySelector('${activePanelTab}').id`);
          if (locale === 'en') {
            await click(browser, skillControl('edit'));
            await fill(browser, skillControl('skill'), localDraft);
          }
          await openSettings(browser, 'ingest');
        }
        await click(browser, prefix + 'accept');
        await expectStatus(locale === 'zh-TW' ? '已接受並儲存' : 'Accepted and saved');
        const updated = await pluginCall('bi.questions', scope);
        if (stage === 'ingest') {
          const saved = updated.skills.find(({ id }: { id: string }) => id === updated.settings.ingest.skill);
          assert.match(saved.label, /flight-accepted-/);
          if (locale === 'en') {
            await click(browser, '#' + previousSkillTab);
            assert.equal(await nodeText(browser, activePanelTab), saved.label);
            assert.equal(await browser.evaluate(`document.querySelector('${skillControl('skill')}').value`), localDraft);
            assert.match(await nodeText(browser, activePreview + ' .bi-skill-markdown'), /saved instructions changed/);
            await browser.evaluate('window.skillConfirm = window.confirm; window.confirm = () => true');
            await click(browser, skillControl('reload-skill'));
            await browser.evaluate('window.confirm = window.skillConfirm');
            assert.equal(await browser.evaluate(`document.querySelector('${skillControl('skill')}').value`), saved.instructions);
            await click(browser, skillControl('preview'));
          }
          assert.equal(await nodeText(browser, activePanelTab), saved.label);
          assert.equal(await nodeText(browser, activePreview + ' .bi-markdown-preview'), saved.instructions);
          await openSettings(browser, 'ingest');
        }
        if (stage === 'testing') assert.equal(updated.settings.testing.questions[0].expect, quote);
        if (stage === 'dashboard') {
          assert.deepEqual(updated.settings.analysisLayout, ['analysis-trial-summary']);
          const views = (await pluginCall('bi.inspect', { ...scope, dashboard: true })).analysisViews;
          assert.deepEqual(views.find(({ id }: { id: string }) => id === 'analysis-trial-summary').rows, [['flight-baseline']]);
        }
        if (locale === 'en') {
          await browser.evaluate(`document.querySelector('${prefix}history').open = true`);
          await visible(prefix + 'revert-1');
          await click(browser, prefix + 'revert-1');
          await expectStatus('Version reverted');
          const restored = await pluginCall('bi.questions', scope);
          if (stage === 'ingest') assert.equal(restored.settings.ingest.skill, undefined);
          if (stage === 'testing') assert.equal(restored.settings.testing.name, 'Aerospace-checks');
          if (stage === 'dashboard') assert.deepEqual(restored.settings.analysisLayout, ['analysis-aerospace-stage']);
          const { audit, revisions } = await pluginCall('bi.assist', { ...scope, stage, action: 'history' });
          assert.equal(revisions[0].action, 'reverted');
          assert.deepEqual(new Set(audit.map(({ action }: { action: string }) => action)),
            new Set(['reverted', 'accepted', 'proposed', 'rejected', 'refined', 'invalid']));
        }
        await closePreview(browser);
        if (stage === 'ingest' && locale === 'zh-TW') {
          await chooseScope(browser, 'robotics');
          await openSettings(browser, panel);
          await visible(prefix + 'instruction');
          assert.equal(await browser.evaluate(`document.querySelector('${prefix}turns').childElementCount`), 0);
          await closePreview(browser);
        }
      }
    }

    const replace = await pluginCall('bi.assist', { ...scope, stage: 'dashboard', action: 'turn',
      provider: 'gateway', instruction: 'dashboard en replace' });
    assert.match(replace.before.definitions[0].code, /JOIN fields/);
    assert.equal(replace.after.definitions[0].code, 'SELECT name FROM cards ORDER BY name');
    assert.equal((await pluginCall('bi.assist', { ...scope, stage: 'ingest', action: 'turn',
      provider: 'gateway', instruction: 'ingest en permissions' })).issue, 'invalid-skill');
    const askExternal = (domain: string, confirm: boolean) => pluginCall('bi.assist', { schema, domain, stage: 'ingest',
      action: 'turn', instruction: 'Use the synthetic external helper', provider, confirm });
    assert.equal((await askExternal('aerospace', false)).issue, 'helper-unavailable');
    assert.equal(helper.launched.length, 0);
    assert.equal((await askExternal('aerospace', true)).issue, 'invalid-output', 'The fixture reaches the helper and its non-JSON reply is refused');
    assert.equal(helper.launched.length, 1);
    assert.match(helper.launched[0], /Baseline avionics trial was scheduled/);
    assert.doesNotMatch(helper.launched[0], /gripper controller/);
    const skillAssist = '[data-bi-skill-assist]';
    const skillAction = (name: string) => `${activePreview} ${skillAssist} [id$="-${name}"]`;
    const providerOptions = () => browser.evaluate<string[]>(
      `[...document.querySelector(${JSON.stringify(skillAction('provider'))}).options].map(option => option.value)`);
    async function openEditorAssistant() {
      await chooseScope(browser, scope.domain);
      await showStage(browser, 'ingest');
      await openSettings(browser, 'ingest');
      await click(browser, '#bi-builder-open-skill');
      await visible(skillAction('instruction'));
      await click(browser, skillControl('edit'));
    }
    await openEditorAssistant();
    assert.ok((await providerOptions()).includes(provider));
    await closePreview(browser);
    const classify = (domain: string) => pluginCall('bi.assist', { schema, domain, stage: 'ingest', action: 'classify', label: 'confidential' });
    const restricted = await classify('aerospace');
    assert.equal(restricted.externalAllowed, false);
    assert.equal((await askExternal('aerospace', true)).issue, 'confidential');
    assert.equal((await askExternal('', true)).issue, 'confidential');
    await classify('');
    assert.equal((await askExternal('robotics', true)).issue, 'confidential');
    for (const locale of ['zh-TW', 'en'] as const) {
      const zh = locale === 'zh-TW';
      await selectLocale(browser, locale, '#menu-locale');
      await openBuilder(browser);
      await browser.evaluate(`document.documentElement.dataset.theme = '${zh ? 'light' : 'dark'}'`);
      await openEditorAssistant();
      assert.deepEqual(await providerOptions(), ['gateway']);
      assert.equal(await nodeText(browser, `${activePreview} ${skillAssist} h4`), zh ? 'Skill AI 助理' : 'Skill assistant');
      const original = await pluginCall('bi.questions', scope);
      const localDraft = '## Unsaved aerospace rules\n\nKeep existing citations.';
      const editor = skillControl('skill');
      const currentMarkdown = () => browser.evaluate<string>(`document.querySelector(${JSON.stringify(editor)}).value`);
      const statusIncludes = (text: string) => browser.ready(`document.querySelector(${JSON.stringify(skillAction('status'))})?.textContent.includes(${JSON.stringify(text)})`);
      async function propose(action: string) {
        await fill(browser, skillAction('instruction'), `ingest ${locale} ${action}`);
        await click(browser, skillAction('generate'));
        await visible(skillAction('accept'));
        await browser.ready(`document.querySelector(${JSON.stringify(skillAction('diff') + ' ins')})?.textContent.includes(${JSON.stringify(action)})`);
      }
      await fill(browser, editor, localDraft);
      await propose('skill-first');
      assert.match(await nodeText(browser, skillAction('diff') + ' del'), /Unsaved aerospace rules/);
      assert.match(await nodeText(browser, skillAction('diff') + ' ins'), /Aerospace timelines/);
      await assertWorkbenchFits(browser, locale + ' narrow Skill assistant');
      await click(browser, skillAction('refine'));
      assert.equal(await browser.evaluate(`document.activeElement.matches(${JSON.stringify(skillAction('instruction'))})`), true);
      await propose('skill-refine');
      assert.match(await nodeText(browser, skillAction('turns')), /skill-first/);
      const changed = localDraft + '\nOwner added a sentence.';
      await fill(browser, editor, changed);
      await click(browser, skillAction('accept'));
      await statusIncludes(zh ? 'Markdown 已變更' : 'Markdown has changed');
      assert.equal(await currentMarkdown(), changed);
      await click(browser, skillAction('reject'));
      await statusIncludes(zh ? '已拒絕提案' : 'Proposal rejected');
      assert.equal(await currentMarkdown(), changed);
      assert.deepEqual(await pluginCall('bi.questions', scope), original);
      await propose('skill-final');
      assert.equal(await nodeText(browser, skillAction('accept')), zh ? '套用到編輯器' : 'Apply to editor');
      await click(browser, skillAction('accept'));
      await statusIncludes(zh ? '保留變更' : 'Select Save');
      const applied = await currentMarkdown();
      assert.match(applied, /## Aerospace timelines/);
      assert.deepEqual(await pluginCall('bi.questions', scope), original);
      await visible(skillControl('save-skill'));
      await click(browser, skillControl('save-skill'));
      await browser.ready(`document.querySelector(${JSON.stringify(skillControl('save-skill'))})?.disabled`);
      assert.equal((await pluginCall('bi.questions', scope)).settings.ingest.skillInstructions, applied);
      const history = await pluginCall('bi.assist', { ...scope, stage: 'ingest', action: 'history',
        editor: original.settings.ingest.skill ?? '' });
      assert.ok(history.audit.some(({ action }: { action: string }) => action === 'applied'));
      assert.ok(history.audit.some(({ action }: { action: string }) => action === 'rejected'));
      await closePreview(browser);
    }
    assert.equal(helper.launched.length, 1);
    assert.equal(completions, 32);
  } finally {
    await browser.close();
    await adapter.close();
    await runtime.stop();
  }
});
