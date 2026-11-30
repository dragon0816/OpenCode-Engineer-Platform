import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { chromium } from './chromium.ts';
import { inLocales } from './gui-locales.ts';
import { until } from '../../scripts/phase0/probe-http.ts';

type Page = Awaited<ReturnType<typeof chromium>>;

export const readerFixture = 'https://docs.invalid/reference';

export function previewPDF() {
  const stream = (value: string) => `<< /Length ${value.length} >>\nstream\n${value}\nendstream`;
  const page = (content: number) => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 420 480] /Resources << /Font << /F1 3 0 R >> >> /Contents ${content} 0 R >>`;
  const pdf = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [4 0 R 6 0 R] /Count 2 >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', page(5), stream([
      '0.12 0.31 0.44 rg 0 364 420 116 re f 1 1 1 rg',
      'BT /F1 24 Tf 36 422 Td (Synthetic measurement) Tj 0 -34 Td /F1 12 Tf (Report SYN-48B) Tj ET',
      '0.08 0.18 0.26 rg BT /F1 16 Tf 36 320 Td (Calibration results) Tj /F1 12 Tf 0 -38 Td (Point A   12.3 dB) Tj 0 -28 Td (Point B   12.5 dB) Tj',
      '0 -47 Td (Both readings are within the target range.) Tj ET',
    ].join('\n')), page(7), stream('BT /F1 22 Tf 36 422 Td (Synthetic methods) Tj ET')];
  let output = '%PDF-1.4\n';
  const offsets = pdf.map((object, index) => {
    const offset = output.length;
    output += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return String(offset).padStart(10, '0') + ' 00000 n \n';
  });
  return Buffer.from(output + `xref\n0 ${pdf.length + 1}\n0000000000 65535 f \n${offsets.join('')}trailer\n<< /Root 1 0 R /Size ${pdf.length + 1} >>\nstartxref\n${output.length}\n%%EOF\n`);
}

export const htmlReady = "document.querySelector('#file-preview > div:not([hidden]) iframe.html-preview')?.dataset.loaded === 'true'";

export async function evaluateHTMLPreview<T>(page: Page, expression: string, selector = '.html-preview'): Promise<T> {
  const { root } = await page.command<{ root: { nodeId: number } }>('DOM.getDocument');
  const { nodeId } = await page.command<{ nodeId: number }>('DOM.querySelector', { nodeId: root.nodeId, selector });
  const frameId = await until(async (signal) => {
    const { node } = await page.command<{ node: { frameId?: string } }>('DOM.describeNode', { nodeId }, signal);
    return node.frameId;
  });
  const { targetInfos } = await page.command<{ targetInfos: { targetId: string; type: string }[] }>('Target.getTargets');
  const remote = targetInfos.some(({ targetId, type }) => targetId === frameId && type === 'iframe');
  const attached = remote && await page.command<{ sessionId: string }>('Target.attachToTarget', { targetId: frameId, flatten: true });
  const session = attached ? attached.sessionId : undefined;
  try {
    const { executionContextId } = await page.command<{ executionContextId: number }>('Page.createIsolatedWorld',
      { frameId, worldName: 'preview-checks' }, undefined, session);
    const { result, exceptionDetails } = await page.command<{ result: { value: T }; exceptionDetails?: unknown }>('Runtime.evaluate', {
      contextId: executionContextId, returnByValue: true, awaitPromise: true, expression,
    }, undefined, session);
    assert.equal(exceptionDetails, undefined);
    return result.value;
  } finally {
    if (session) await page.command('Target.detachFromTarget', { sessionId: session });
  }
}

export async function assertHTMLSandbox(page: Page) {
  await page.ready(htmlReady);
  assert.deepEqual(await page.evaluate(`(() => {
    const frame = document.querySelector('.html-preview');
    return [frame.getAttribute('sandbox'), frame.contentDocument, window.previewScript ?? false];
  })()`), ['', null, false]);
  const result = await evaluateHTMLPreview(page, `((async () => {
      const blocked = action => { try { action(); return false; } catch (error) { return error.name === 'SecurityError'; } };
      const owner = location.ancestorOrigins[0];
      const api = await fetch(owner + '/api/bootstrap', { mode: 'no-cors' }).then(() => false, () => true);
      const otherOrigin = owner.replace('127.0.0.1', 'localhost');
      const remote = await fetch(otherOrigin + '/api/bootstrap', { mode: 'no-cors' }).then(() => false, () => true);
      return {
        opaque: self.origin === 'null', cookies: blocked(() => document.cookie), storage: blocked(() => localStorage.length),
        topRead: blocked(() => top.document.title), topNavigate: blocked(() => { top.location.href = 'https://preview-remote.invalid/top'; }),
        api, remote,
        popup: window.open('https://preview-remote.invalid/popup') === null,
        executable: document.querySelectorAll('script,[onerror],iframe,meta[http-equiv=refresh],base,link,[ping],a[href],img[src]').length,
        forms: document.forms.length,
        heading: document.querySelector('h1').textContent, style: getComputedStyle(document.querySelector('.metric')).fontSize,
      };
    })())`);
  assert.deepEqual(result, { opaque: true, cookies: true, storage: true, topRead: true, topNavigate: true,
    api: true, remote: true,
    popup: true, executable: 0, forms: 0, heading: 'Synthetic measurement report', style: '32px' });
  assert.equal(await page.evaluate('location.pathname'), '/');
}

export async function verifyDocumentPreviews(page: Page, preview: (name: string) => Promise<void>,
  openReader: () => Promise<unknown>, launches: string[], reads: string[]) {
  const ready = (page: number) => `document.querySelector('#file-preview > div:not([hidden]) .pdf-paper')?.dataset.rendered === '${page}'`;
  await preview('preview-report.pdf');
  await page.ready(ready(1));
  assert.equal(await page.evaluate("document.querySelector('.pdf-page-count').textContent"), '/ 2');
  assert.match(await page.evaluate<string>("document.querySelector('.pdf-text-layer').textContent"), /Calibration results/);
  await page.evaluate("document.querySelector('.pdf-controls button[aria-label=下一頁]').click()");
  await page.ready(ready(2));
  assert.match(await page.evaluate<string>("document.querySelector('.pdf-text-layer').textContent"), /Synthetic methods/);
  await page.evaluate("document.querySelector('.pdf-controls button[aria-label=放大]').click()");
  await page.ready(ready(2) + " && document.querySelector('.pdf-controls [aria-pressed=false]') !== null");
  await page.evaluate("document.querySelector('.pdf-controls button[aria-label=符合寬度]').click()");
  await page.ready(ready(2) + " && document.querySelector('.pdf-controls [aria-pressed=true]') !== null");
  await page.evaluate("document.querySelector('.pdf-controls button[aria-label=上一頁]').click()");
  await page.ready(ready(1));

  const capture = process.env.OEP_CAPTURE_DOCUMENT_PREVIEWS === '1';
  const directory = 'docs/validation/document-previews';
  let previousWidth = '';
  if (capture) {
    mkdirSync(directory, { recursive: true });
    await page.command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await page.ready('innerWidth === 1440');
    previousWidth = await page.evaluate(`(() => {
      const style = document.querySelector('#panel-splitter').parentElement.style;
      const previous = style.getPropertyValue('--side-panel-width');
      style.setProperty('--side-panel-width', '440px');
      return previous;
    })()`);
    await page.ready("document.querySelector('.pdf-paper canvas')?.clientWidth >= 380 && " + ready(1));
  }
  const screenshots = async (type: string) => {
    if (!capture) return;
    await inLocales(page, async (locale) => {
      await page.evaluate("document.activeElement.blur(); document.querySelector('#chat-files').scrollTop = 0");
      const { data } = await page.command<{ data: string }>('Page.captureScreenshot', { format: 'png', fromSurface: true });
      writeFileSync(join(directory, `${type}-${locale}.png`), Buffer.from(data, 'base64'));
    });
  };
  await screenshots('pdf');
  await preview('sample.html');
  await assertHTMLSandbox(page);
  assert.match(await page.evaluate<string>("document.querySelector('#file-preview a[target=_blank]').getAttribute('href')"), /^\/document-preview.html#\/api\//);
  if (capture) await page.evaluate("document.querySelector('.preview-links').open = true");
  await screenshots('html');
  await page.evaluate(`(() => {
    window.previewConfirm = [];
    window.beforePreviewConfirm = window.confirm;
    window.confirm = text => { window.previewConfirm.push(text); return false; };
    const fetchAPI = window.fetch;
    window.fetch = async (...args) => {
      const response = await fetchAPI(...args);
      if (args[0] === '/api/preview/open') window.previewOpened = response.ok;
      return response;
    };
    window.restorePreviewFetch = () => { window.fetch = fetchAPI; };
    document.querySelector('.preview-links button').click();
  })()`);
  await page.ready('window.previewOpened === true');
  assert.deepEqual(launches, [readerFixture]);
  await page.evaluate('window.previewOpened = false');
  await openReader();
  await page.ready("document.querySelector('#file-preview > div:not([hidden]) .external-reader')?.textContent.includes('Use the reference sample')");
  assert.equal(await page.evaluate("document.querySelector('#file-preview > div:not([hidden]) > h2').textContent"), 'Synthetic measurement procedure');
  assert.equal(await page.evaluate("!!document.querySelector('#file-preview > div:not([hidden]) iframe')"), false);
  const reader = await page.evaluate<string>("document.querySelector('.external-reader').textContent");
  assert.match(reader, /來源：docs\.invalid\/reference/);
  assert.match(reader, /Reference setup diagram/);
  assert.doesNotMatch(reader, /bi-asset:/);
  assert.deepEqual(reads, [readerFixture]);
  await screenshots('reader');
  if (capture) await page.evaluate(`document.querySelector('#panel-splitter').parentElement.style.setProperty('--side-panel-width', ${JSON.stringify(previousWidth)})`);
  await page.evaluate("document.querySelector('#file-preview > div:not([hidden]) .preview-browser').click()");
  await page.ready('window.previewOpened === true');
  assert.deepEqual(launches, [readerFixture, readerFixture]);
  assert.deepEqual(await page.evaluate('window.previewConfirm'), []);
  await page.evaluate('window.restorePreviewFetch(); delete window.restorePreviewFetch; delete window.previewOpened');
  await page.evaluate("document.querySelector('#panel-tabs [aria-selected=true]').parentElement.querySelector('.close-tab').click()");
  await page.evaluate("window.confirm = window.beforePreviewConfirm; delete window.beforePreviewConfirm; delete window.previewConfirm");
  await inLocales(page, async locale => {
    await page.evaluate(`(() => {
      const fetchAPI = window.fetch;
      window.fetch = (...args) => {
        if (args[0] !== '/api/preview/reader') return fetchAPI(...args);
        window.fetch = fetchAPI;
        return Promise.resolve(Response.json({ issue: 'empty' }));
      };
    })()`);
    await openReader();
    const empty = locale === 'en' ? 'No readable text was found.' : '找不到可閱讀的文字。';
    await page.ready(`document.querySelector('#file-preview > div:not([hidden]) p[role=status]')?.textContent.includes(${JSON.stringify(empty)})`);
    assert.equal(await page.evaluate("!!document.querySelector('#file-preview > div:not([hidden]) .preview-browser')"), true);
    await page.evaluate("document.querySelector('#panel-tabs [aria-selected=true]').parentElement.querySelector('.close-tab').click()");
  });
}
