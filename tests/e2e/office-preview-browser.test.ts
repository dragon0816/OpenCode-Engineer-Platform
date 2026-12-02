import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import type { OfficeKind } from '../../apps/adapter/src/runs/office-preview.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { syntheticDeck, syntheticPdf, syntheticWorkbook } from '../fixtures/office-preview.ts';
import { chromium } from './chromium.ts';
import { selectLocale } from './gui-locales.ts';
import { dataDirectory } from './test-data.ts';
import { webAPI } from './web-api.ts';

// Sheets keep their first 1,000 rows in this test so pagination shows with a small synthetic CSV.
process.env.OEP_SHEET_ROW_LIMIT = '1000';

const runtime = (root: string) => {
  const alias = 'synthetic-office-preview';
  return {
    root, version: '2.3.2', alias, aliases: [alias], builtInAliases: [alias], credentialsConfigured: true,
    gatewayCursor: () => 0, gatewaySince: () => [], aliasHealth: () => [{ alias, healthy: true }],
    checkAliases: async () => true, setTurnBoundary: () => undefined, redact: (value: string) => value,
    endpoint: { request: async () => new Response(null, { status: 503 }) },
    client: {
      session: { create: async (profile: object) => ({ ...profile, id: randomUUID() }) },
      message: { list: async () => ({ data: [] }) },
    },
  } as unknown as Runtime;
};
const json = async (response: Response, status = 200) => {
  const result = await response.json();
  assert.equal(response.status, status, JSON.stringify(result));
  return result;
};
const captures = process.env.OEP_CAPTURE_OFFICE_PREVIEW;
const get = (selector: string) => 'document.querySelector(' + JSON.stringify(selector) + ')';
const catalogs = Object.fromEntries(await Promise.all(['zh-TW', 'en'].map(async locale =>
  [locale, (await import(new URL('../../apps/web/src/i18n/' + locale + '.js', import.meta.url).href)).default as Record<string, string>])));
const text = (locale: string, key: string, params: Record<string, string | number> = {}) =>
  catalogs[locale][key].replace(/\{(\w+)\}/g, (_match: string, name: string) => String(params[name]));

test('the right panel shows PowerPoint slides, workbooks, CSV and Google links in both locales and layouts', { timeout: 240_000 }, async () => {
  const root = mkdtempSync(join(dataDirectory(), 'office-browser-'));
  const comKinds = new Set<OfficeKind>();
  const probed: string[] = [];
  const adapter = await startAdapter(root, runtime(root), () => {}, false, undefined, undefined, undefined, undefined, undefined, {
    officePreview: {
      installed: async kind => comKinds.has(kind),
      convert: async (_kind, _source, output) => {
        writeFileSync(output, syntheticPdf(['Exported one', 'Exported two', 'Exported three']));
        return 'ok';
      },
    },
    googleProbe: async url => {
      probed.push(url.href);
      return url.pathname.includes('PrivateDeck') ? 'private' : 'public';
    },
  });
  const profile = join(root, 'browser');
  mkdirSync(profile);
  // Google's hosts never resolve in this browser: the embed frames are checked without any network.
  const page = await chromium(profile, ['--host-resolver-rules=MAP docs.google.com ~NOTFOUND, MAP drive.google.com ~NOTFOUND']);
  try {
    const capture = async (name: string) => {
      if (!captures) return;
      mkdirSync(captures, { recursive: true });
      const { data } = await page.command<{ data: string }>('Page.captureScreenshot', { format: 'png' });
      writeFileSync(join(captures, name + '.png'), Buffer.from(data, 'base64'));
    };
    const api = await webAPI(adapter.pairURL());
    const sessions = '/api/projects/default/sessions';
    const { id } = await json(await api.post(sessions, { agent: 'inspector' }), 201);
    const upload = async (name: string, data: Uint8Array) =>
      (await json(await api.bytes(`${sessions}/${id}/attachments`, name, Uint8Array.from(data)), 201)).id as string;
    const deck = await upload('synthetic-deck.pptx', syntheticDeck([
      { title: 'Synthetic overview', bullets: ['First point', '第二點'], picture: true },
      { title: 'Synthetic numbers', table: [['Item', 'Value'], ['Alpha', '1']] },
      { title: 'Synthetic backup', hidden: true },
    ]));
    const exported = await upload('synthetic-exported.pptx', syntheticDeck([{ title: 'Exported deck' }]));
    const book = await upload('synthetic-report.xlsx', syntheticWorkbook([
      { name: '摘要 Summary', frozenRows: 2, merges: ['A1:C1'], rows: [
        [{ value: 'Synthetic quarterly report', style: 6 }, null, null], ['Item', 'Amount', 'Share'],
        ['Alpha', { value: 1234.5, style: 2 }, { value: 0.256, style: 4 }],
        ['Total', { value: 1234.5, style: 2, formula: 'SUM(B3:B3)' }, true],
      ] },
      { name: 'Data', rows: Array.from({ length: 30 }, (_, index) => [`Row ${index + 1}`, index * 3]) },
    ]));
    const csv = await upload('synthetic-large.csv', Buffer.from('Name,Value\n' +
      Array.from({ length: 1499 }, (_, index) => `Synthetic ${index + 1},${index}`).join('\n') + '\n'));

    await page.command('Page.navigate', { url: adapter.pairURL() });
    await page.ready(`location.hash === '' && ${get(`[data-session="${id}"]`)} != null`);
    await page.evaluate(`${get(`[data-session="${id}"]`)}.click()`);
    await page.ready(`${get(`[data-attachment="${deck}"] .file-actions button`)} != null`);
    const preview = async (attachment: string) => {
      await page.evaluate(`${get(`[data-attachment="${attachment}"] .file-actions button`)}.click()`);
    };
    const visibleBody = "[...document.querySelectorAll('#file-preview .preview-body')].find(node => node.checkVisibility())";

    // PowerPoint is not installed: OEP's own slide layout with slide n / N.
    await preview(deck);
    await page.ready(`${visibleBody}?.querySelector('.slide-stage')?.dataset.slide === '1'`, 60_000);
    assert.equal(await page.evaluate(`${visibleBody}.querySelector('.pdf-page-count').textContent`), '/ 3');
    assert.match(await page.evaluate<string>(`${visibleBody}.querySelector('.slide-stage').textContent`), /Synthetic overview[\s\S]*First point[\s\S]*第二點/);
    await page.ready(`${visibleBody}.querySelector('.slide-picture img')?.complete && ${visibleBody}.querySelector('.slide-picture img').naturalWidth === 4`);
    assert.match(await page.evaluate<string>(`${visibleBody}.querySelector('.slide-picture img').getAttribute('src')`), /^\/api\/office-previews\/[a-f\d]{64}\/media-0\.png\.[a-f\d]{64}$/);
    await page.evaluate(`${visibleBody}.querySelector('.office-slide-controls button:last-child').click()`);
    await page.ready(`${visibleBody}.querySelector('.slide-stage').dataset.slide === '2' && ${visibleBody}.querySelector('.slide-table td') != null`);
    await page.evaluate(`${visibleBody}.querySelector('.office-slide-controls button:last-child').click()`);
    await page.ready(`${visibleBody}.querySelector('.slide-stage').dataset.slide === '3' && !${visibleBody}.querySelector('.office-hidden-slide').hidden`);

    // With PowerPoint, the export is a PDF shown page by page with slide labels.
    comKinds.add('slides');
    await preview(exported);
    await page.ready(`${visibleBody}?.dataset.officeView === 'pdf' && ${visibleBody}.querySelector('.pdf-paper')?.dataset.rendered === '1'`, 60_000);
    assert.equal(await page.evaluate(`${visibleBody}.querySelector('.pdf-page-count').textContent`), '/ 3');

    // Workbook: sheet tabs, displayed values, the merged title and frozen rows.
    await preview(book);
    await page.ready(`${visibleBody}?.querySelector('.sheet-table td') != null`, 60_000);
    assert.deepEqual(await page.evaluate(`[...${visibleBody}.querySelectorAll('.sheet-tab')].map(tab => [tab.textContent, tab.getAttribute('aria-selected')])`),
      [['摘要 Summary', 'true'], ['Data', 'false']]);
    const cells = await page.evaluate<string[][]>(`[...${visibleBody}.querySelectorAll('.sheet-table tbody tr[data-row]')].map(row =>
      [...row.children].map(cell => cell.textContent))`);
    assert.deepEqual(cells.slice(0, 4), [['1', 'Synthetic quarterly report'], ['2', 'Item', 'Amount', 'Share'], ['3', 'Alpha', '1,234.50', '25.6%'],
      ['4', 'Total', '1,234.50', 'TRUE']]);
    assert.equal(await page.evaluate(`${visibleBody}.querySelector('tr[data-row="1"] td').colSpan`), 3);
    assert.deepEqual(await page.evaluate(`[...${visibleBody}.querySelectorAll('.sheet-column')].map(cell => cell.textContent)`), ['A', 'B', 'C']);
    assert.equal(await page.evaluate(`getComputedStyle(${visibleBody}.querySelector('tr[data-row="2"] td')).position`), 'sticky');
    assert.equal(await page.evaluate(`getComputedStyle(${visibleBody}.querySelector('tr[data-row="3"] td:nth-child(3)')).textAlign`), 'right');
    await page.evaluate(`${visibleBody}.querySelectorAll('.sheet-tab')[1].click()`);
    await page.ready(`${visibleBody}.querySelectorAll('.sheet-table tbody tr[data-row]').length === 30`);

    // CSV with more rows than the sheet view keeps: a note, then rows are added while scrolling.
    await preview(csv);
    await page.ready(`${visibleBody}?.querySelector('.sheet-table')?.dataset.renderedRows === '200'`, 60_000);
    await page.evaluate(`(() => { const grid = ${visibleBody}.querySelector('.sheet-grid'); grid.scrollTop = grid.scrollHeight; })()`);
    await page.ready(`Number(${visibleBody}.querySelector('.sheet-table').dataset.renderedRows) > 200`);

    for (const locale of ['zh-TW', 'en'] as const) {
      await selectLocale(page, locale);
      for (const width of [390, 1440]) {
        await page.command('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
        await page.evaluate(`${get(`[data-attachment="${csv}"] .file-actions button`)}.click()`);
        await page.ready(`${visibleBody}?.querySelector('.office-notice')?.textContent === ${JSON.stringify(text(locale, 'sheet.truncated', { shown: 1000, total: 1500 }))}`);
        await page.evaluate(`${get(`[data-attachment="${deck}"] .file-actions button`)}.click()`);
        await page.ready(`${visibleBody}?.querySelector('.office-notice')?.textContent === ${JSON.stringify(text(locale, 'office.layout.office-missing'))}`);
        assert.equal(await page.evaluate(`${visibleBody}.querySelector('.office-slide-controls button:last-child').getAttribute('aria-label')`),
          text(locale, 'preview.slideNext'));
        const geometry = await page.evaluate<{ page: number; view: number; stage: number; body: number }>(`(() => {
          const body = ${visibleBody};
          return { page: document.documentElement.scrollWidth, view: innerWidth, stage: body.querySelector('.slide-stage').getBoundingClientRect().width,
            body: body.getBoundingClientRect().width };
        })()`);
        assert.ok(geometry.page <= geometry.view + 1, `${locale} ${width}: page scrolls sideways ${JSON.stringify(geometry)}`);
        assert.ok(geometry.stage > 0 && geometry.stage <= geometry.body + 1, `${locale} ${width}: slide is wider than the panel ${JSON.stringify(geometry)}`);
        await capture(`${locale}-${width}-slides`);
        await page.evaluate(`${get(`[data-attachment="${book}"] .file-actions button`)}.click()`);
        await page.ready(`${visibleBody}?.querySelector('.sheet-tabs')?.getAttribute('aria-label') === ${JSON.stringify(text(locale, 'sheet.tabs'))}`);
        const grid = await page.evaluate<{ grid: number; body: number }>(`(() => ({ grid: ${visibleBody}.querySelector('.sheet-grid').getBoundingClientRect().width,
          body: ${visibleBody}.getBoundingClientRect().width }))()`);
        assert.ok(grid.grid <= grid.body + 1, `${locale} ${width}: sheet grid is wider than the panel ${JSON.stringify(grid)}`);
        await capture(`${locale}-${width}-sheets`);
      }
    }

    // Google links: the official embed page in a sandboxed frame, with the sharing state stated plainly.
    for (const [link, sharing] of [
      ['https://docs.google.com/presentation/d/1SyntheticPublicDeck_000/edit#slide=id.p2', 'public'],
      ['https://docs.google.com/presentation/d/1SyntheticPrivateDeck_00/edit', 'private'],
      ['https://docs.google.com/spreadsheets/d/1SyntheticPublicSheet_00/edit', 'public'],
    ] as const) {
      const result = await page.evaluate<{ src: string; sandbox: string; sharing: string; status: string; kind: string }>(`(async () => {
        const { openReader } = await import('/document-preview.js');
        const host = document.createElement('div');
        document.body.append(host);
        const controller = new AbortController();
        const panel = { body: host, signal: controller.signal, setTitle() {} };
        openReader(() => panel, ${JSON.stringify(link)}, document.body);
        const status = host.querySelector('.google-embed-status');
        for (let index = 0; index < 100 && !status.dataset.sharing; index++) await new Promise(resolve => setTimeout(resolve, 50));
        const frame = host.querySelector('iframe.google-embed');
        const result = { src: frame.src, sandbox: frame.getAttribute('sandbox'), sharing: status.dataset.sharing, status: status.textContent,
          kind: frame.dataset.googleKind };
        controller.abort();
        host.remove();
        return result;
      })()`);
      assert.equal(result.sharing, sharing);
      assert.match(result.src, /^https:\/\/docs\.google\.com\/(?:presentation\/d\/1Synthetic\w+\/embed\?start=false&loop=false|spreadsheets\/d\/1Synthetic\w+\/preview)/);
      assert.ok(!/allow-top-navigation/.test(result.sandbox));
      const kind = text('en', 'google.' + result.kind);
      assert.equal(result.status, sharing === 'private' ? text('en', 'google.private', { kind }) : text('en', 'google.public'));
    }
    assert.equal(probed.length, 3);
    assert.ok(probed.every(url => url.startsWith('https://docs.google.com/')));
    assert.ok(probed[0].includes('slide=id.p2'));
    // A Google look-alike on this computer is never framed or checked; it stays an ordinary link reader request.
    assert.equal(await page.evaluate(`import('/google-embed.js').then(({ googleEmbed }) => googleEmbed('http://127.0.0.1:4100/presentation/d/1SyntheticPublicDeck_000/edit') ?? null)`), null);
    // The rendered files are tied to the pairing that asked for them: a changed signature is refused.
    comKinds.delete('slides');
    const rendered = await json(await api.post(`${sessions}/${id}/attachments/${deck}/render`, {}));
    assert.equal(rendered.kind, 'layout');
    const media = rendered.layout.media[0] as string;
    const image = await api.get(media);
    assert.deepEqual([image.status, image.headers.get('content-type')], [200, 'image/png']);
    assert.equal((await api.get(media.replace(/[a-f\d]{64}$/, '0'.repeat(64)))).status, 403);
  } finally {
    await page.close();
    await adapter.close();
  }
});
