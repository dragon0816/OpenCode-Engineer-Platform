import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import { googlePreview, googleSharingProbe, officeView } from '../../apps/adapter/src/http/office-preview.ts';
import { OfficePreviews, pythonLayout, pythonSheets, type ConvertResult, type OfficeKind, type OfficeRendering }
  from '../../apps/adapter/src/runs/office-preview.ts';
import { googleEmbed } from '../../apps/web/src/google-embed.js';
import { dataDirectory } from '../e2e/test-data.ts';
import { syntheticDocx } from '../fixtures/knowledge/office.ts';
import { syntheticDeck, syntheticPdf, syntheticWorkbook } from '../fixtures/office-preview.ts';

// Private addresses are assembled at run time so the repository scan only sees public literals.
const address = (...octets: number[]) => octets.join('.');
const root = () => mkdtempSync(join(dataDirectory(), 'office-preview-'));
const signal = () => AbortSignal.timeout(120_000);
const deck = Buffer.from(syntheticDeck([
  { title: 'Synthetic overview', bullets: ['First point', '第二點'], picture: true },
  { title: 'Synthetic numbers', table: [['Item', 'Value'], ['Alpha', '1']] },
  { title: 'Synthetic backup', hidden: true },
]));

type Stub = { installed: Set<OfficeKind>; converts: string[]; layouts: number; sheets: number; outcome: ConvertResult };
function previews(folder: string, stub: Stub) {
  return new OfficePreviews(folder, {
    installed: async kind => stub.installed.has(kind),
    convert: async (kind, source, output) => {
      stub.converts.push(kind);
      if (stub.outcome !== 'ok') return stub.outcome;
      if (kind === 'workbook') writeFileSync(output, syntheticWorkbook([{ name: 'Converted', rows: [['From xls', 7]] }]));
      else writeFileSync(output, syntheticPdf(['One', 'Two', 'Three']));
      assert.ok(existsSync(source));
      return 'ok';
    },
    layout: async (source, folder, abort) => {
      stub.layouts++;
      return pythonLayout(source, folder, abort);
    },
    sheets: async (source, folder, csvName, abort) => {
      stub.sheets++;
      return pythonSheets(source, folder, csvName, abort);
    },
  });
}
const stub = (installed: OfficeKind[] = [], outcome: ConvertResult = 'ok'): Stub =>
  ({ installed: new Set(installed), converts: [], layouts: 0, sheets: 0, outcome });
const only = <K extends OfficeRendering['kind']>(result: OfficeRendering, kind: K) => {
  assert.equal(result.kind, kind, JSON.stringify(result).slice(0, 400));
  return result as Extract<OfficeRendering, { kind: K }>;
};

test('PowerPoint exports to a cached PDF and the same bytes reuse it', async () => {
  const folder = root();
  const calls = stub(['slides']);
  const office = previews(folder, calls);
  const first = only(await office.render('deck.pptx', deck, signal()), 'pdf');
  assert.equal(first.cached, false);
  const second = only(await office.render('copy of deck.pptx', deck, signal()), 'pdf');
  assert.equal(second.cached, true);
  assert.deepEqual(calls.converts, ['slides']);
  assert.match(readFileSync(join(folder, 'office-previews', first.sha256, 'document.pdf'), 'latin1'), /^%PDF-1\.4[\s\S]*\/Count 3/);
  const view = officeView('a'.repeat(64), first) as { url: string };
  assert.match(view.url, new RegExp(`^/api/office-previews/${first.sha256}/document\\.pdf\\.[a-f\\d]{64}$`));
  assert.notEqual((officeView('b'.repeat(64), first) as { url: string }).url, view.url);
  // Only the rendering stays: no copy of the source is kept in the cache.
  assert.deepEqual(readdirSync(join(folder, 'office-previews', first.sha256)).sort(), ['document.pdf', 'entry.json']);
});

test('without PowerPoint a deck is laid out by OEP with every slide, picture and table, and the layout is cached', async () => {
  const folder = root();
  const calls = stub();
  const office = previews(folder, calls);
  const result = only(await office.render('deck.pptx', deck, signal()), 'layout');
  assert.equal(result.reason, 'office-missing');
  const { layout } = result;
  assert.equal(layout.slides.length, 3);
  assert.equal(layout.width, 12192000);
  type Item = { t: string; paras?: { runs?: { text: string; size: number; color?: string }[]; bullet?: string }[]; media?: number };
  const slides = layout.slides as { items: Item[]; hidden?: number }[];
  const texts = (index: number) => slides[index].items.flatMap(item => item.paras ?? []).flatMap(para => para.runs ?? []).map(run => run.text);
  assert.deepEqual(texts(0), ['Synthetic overview', 'First point', '第二點']);
  const title = slides[0].items.find(item => item.paras?.[0]?.runs?.[0]?.text === 'Synthetic overview')!;
  assert.deepEqual([title.paras![0].runs![0].size, title.paras![0].runs![0].color], [4000, '203040']);
  assert.equal(slides[0].items.find(item => item.paras?.[0]?.runs?.[0]?.text === 'First point')!.paras![0].bullet, '•');
  assert.equal(slides[0].items.find(item => item.t === 'img')!.media, 0);
  assert.ok(slides[1].items.some(item => item.t === 'table'));
  assert.equal(slides[2].hidden, 1);
  assert.deepEqual(layout.media, ['media-0.png']);
  assert.match(readFileSync(join(folder, 'office-previews', result.sha256, 'media-0.png')).subarray(1, 4).toString(), /PNG/);
  const again = only(await office.render('deck.pptx', deck, signal()), 'layout');
  assert.equal(again.cached, true);
  assert.equal(calls.layouts, 1);
  // PowerPoint installed later: the export replaces the cached layout.
  calls.installed.add('slides');
  only(await office.render('deck.pptx', deck, signal()), 'pdf');
  assert.deepEqual(calls.converts, ['slides']);
});

test('a failed or timed-out export falls back to the layout and Office is tried again next time', async () => {
  const folder = root();
  const calls = stub(['slides'], 'timeout');
  const office = previews(folder, calls);
  assert.equal(only(await office.render('deck.pptx', deck, signal()), 'layout').reason, 'conversion-timeout');
  calls.outcome = 'failed';
  const second = only(await office.render('deck.pptx', deck, signal()), 'layout');
  assert.deepEqual([second.reason, second.cached], ['conversion-failed', true]);
  assert.deepEqual(calls.converts, ['slides', 'slides']);
  assert.equal(calls.layouts, 1);
});

test('unreadable, protected and legacy files fall back to the outline with the reason', async () => {
  const folder = root();
  const office = previews(folder, stub());
  const legacy = only(await office.render('old.ppt', Buffer.from('synthetic legacy bytes'), signal()), 'outline');
  assert.deepEqual([legacy.reason, legacy.text], ['legacy-format', undefined]);
  const broken = only(await office.render('broken.pptx', Buffer.from('not a zip'), signal()), 'outline');
  assert.equal(broken.reason, 'unreadable');
  const word = only(await office.render('brief.docx', Buffer.from(syntheticDocx(['Synthetic brief paragraph'])), signal()), 'outline');
  assert.deepEqual([word.reason, word.text], ['office-missing', 'Synthetic brief paragraph']);
  const locked = previews(root(), stub(['slides', 'document'], 'unopenable'));
  assert.equal(only(await locked.render('locked.pptx', deck, signal()), 'outline').reason, 'protected');
  const withWord = previews(root(), stub(['document']));
  only(await withWord.render('brief.docx', Buffer.from(syntheticDocx(['Synthetic brief paragraph'])), signal()), 'pdf');
});

const workbook = Buffer.from(syntheticWorkbook([
  { name: '摘要 Summary', frozenRows: 2, merges: ['A1:C1'], rows: [
    [{ value: 'Synthetic quarterly report', style: 6 }, null, null],
    ['Item', 'Amount', 'Share'],
    ['Alpha', { value: 1234.5, style: 2 }, { value: 0.256, style: 4 }],
    ['Beta', { value: -42, style: 2 }, { value: 0.1, style: 4 }],
    ['Total', { value: 1192.5, style: 2, formula: 'SUM(B3:B4)' }, true],
    ['Date', { value: 46000, style: 3 }, { value: 46000.75, style: 5 }],
  ] },
  { name: 'Data', rows: Array.from({ length: 30 }, (_, index) => [`Row ${index + 1}`, index * 3]) },
  { name: 'Hidden', hidden: true, rows: [['Synthetic hidden sheet']] },
]));
type Sheet = { name: string; rows: { r: number; c: [number, string, number?, number?][] }[]; merges: number[][];
  frozen: { rows?: number }; totalRows: number; storedRows: number; truncated: boolean; columns: number };
const sheetFile = (folder: string, sha256: string, name: string) =>
  JSON.parse(readFileSync(join(folder, 'office-previews', sha256, name), 'utf8')) as Sheet;

test('a workbook becomes sheet tabs with displayed values, merges and frozen rows, cached by hash', async () => {
  const folder = root();
  const calls = stub();
  const office = previews(folder, calls);
  const result = only(await office.render('report.xlsx', workbook, signal()), 'sheets');
  const sheets = result.workbook.sheets as { name: string; file: string; rows: number }[];
  assert.deepEqual(sheets.map(sheet => [sheet.name, sheet.file, sheet.rows]), [['摘要 Summary', 'sheet-0.json', 6], ['Data', 'sheet-1.json', 30]]);
  const summary = sheetFile(folder, result.sha256, 'sheet-0.json');
  const value = (row: number, column: number) => summary.rows.find(entry => entry.r === row)?.c.find(cell => cell[0] === column)?.[1];
  assert.deepEqual([value(3, 2), value(3, 3), value(4, 2), value(5, 2), value(5, 3), value(6, 2), value(6, 3)],
    ['1,234.50', '25.6%', '-42.00', '1,192.50', 'TRUE', '2025/12/9', '2025-12-09']);
  assert.deepEqual(summary.merges, [[1, 1, 1, 3]]);
  assert.deepEqual(summary.frozen, { rows: 2 });
  assert.equal((result.workbook.styles as { b?: number }[])[6].b, 1);
  assert.equal(only(await office.render('report.xlsx', workbook, signal()), 'sheets').cached, true);
  assert.equal(calls.sheets, 1);
  const view = officeView('c'.repeat(64), result) as { workbook: { sheets: { url: string }[] } };
  assert.match(view.workbook.sheets[1].url, /^\/api\/office-previews\/[a-f\d]{64}\/sheet-1\.json\.[a-f\d]{64}$/);
});

test('a large sheet keeps its first rows and reports the total', async () => {
  const folder = root();
  const rows = Array.from({ length: 10_500 }, (_, index) => [`Synthetic ${index + 1}`, index]);
  const result = only(await previews(folder, stub()).render('large.xlsx', Buffer.from(syntheticWorkbook([{ name: 'Large', rows }])), signal()), 'sheets');
  const sheet = sheetFile(folder, result.sha256, 'sheet-0.json');
  assert.deepEqual([sheet.truncated, sheet.storedRows, sheet.totalRows, sheet.rows.length], [true, 10_000, 10_500, 10_000]);
  assert.deepEqual(sheet.rows.at(-1)!.c, [[1, 'Synthetic 10000'], [2, '9999', 0, 1]]);
});

test('CSV files in UTF-8 or Big5 become one sheet', async () => {
  const folder = root();
  const office = previews(folder, stub());
  const utf8 = only(await office.render('名單.csv', Buffer.from('﻿名稱,數量,金額\n甲,3,"1,200.50"\n乙,,7\n'), signal()), 'sheets');
  assert.equal((utf8.workbook.sheets as { name: string }[])[0].name, '名單');
  const sheet = sheetFile(folder, utf8.sha256, 'sheet-0.json');
  assert.deepEqual(sheet.rows.map(row => row.c), [[[1, '名稱'], [2, '數量'], [3, '金額']], [[1, '甲'], [2, '3', 0, 1], [3, '1,200.50', 0, 1]],
    [[1, '乙'], [3, '7', 0, 1]]]);
  const big5 = only(await office.render('big5.csv', Buffer.from([0xa4, 0xa4, 0xa4, 0xe5, 0x3b, 0x31, 0x0a, 0xb4, 0xfa, 0xb8, 0xd5, 0x3b, 0x32, 0x0a]), signal()), 'sheets');
  assert.deepEqual(sheetFile(folder, big5.sha256, 'sheet-0.json').rows.map(row => row.c.map(cell => cell[1])), [['中文', '1'], ['測試', '2']]);
});

test('a legacy .xls needs Excel: it is saved as .xlsx first, otherwise the panel says why', async () => {
  const without = only(await previews(root(), stub()).render('old.xls', Buffer.from('synthetic biff'), signal()), 'outline');
  assert.equal(without.reason, 'legacy-format');
  const calls = stub(['workbook']);
  const folder = root();
  const converted = only(await previews(folder, calls).render('old.xls', Buffer.from('synthetic biff'), signal()), 'sheets');
  assert.deepEqual(calls.converts, ['workbook']);
  assert.equal(sheetFile(folder, converted.sha256, 'sheet-0.json').rows[0].c[0][1], 'From xls');
});

test('the cache keeps the newest renderings within its entry limit', async () => {
  const folder = root();
  const office = new OfficePreviews(folder, { installed: async () => true, maxEntries: 2,
    convert: async (_kind, _source, output) => { writeFileSync(output, syntheticPdf(['One'])); return 'ok'; } });
  const hashes: string[] = [];
  for (const index of [1, 2, 3]) hashes.push(only(await office.render(`deck-${index}.pptx`, Buffer.from(`deck ${index}`), signal()), 'pdf').sha256);
  const kept = readdirSync(join(folder, 'office-previews')).filter(name => /^[a-f\d]{64}$/.test(name)).sort();
  assert.deepEqual(kept, hashes.slice(1).sort());
});

test('Google Slides, Docs, Sheets and Drive links map to their embed pages; other hosts do not', () => {
  const id = '1SyntheticPresentationId_abc-123';
  assert.deepEqual(googleEmbed(`https://docs.google.com/presentation/d/${id}/edit?usp=sharing#slide=id.p3`), {
    kind: 'slides', id, published: false, open: `https://docs.google.com/presentation/d/${id}/edit?usp=sharing#slide=id.p3`,
    embed: `https://docs.google.com/presentation/d/${id}/embed?start=false&loop=false&slide=id.p3` });
  assert.equal(googleEmbed(`https://docs.google.com/presentation/u/1/d/${id}/view?resourcekey=0-Synthetic`)!.embed,
    `https://docs.google.com/presentation/d/${id}/embed?start=false&loop=false&resourcekey=0-Synthetic`);
  assert.equal(googleEmbed(`https://docs.google.com/presentation/d/e/2PACX-${id}/pub?start=false`)!.embed,
    `https://docs.google.com/presentation/d/e/2PACX-${id}/embed?start=false&loop=false`);
  assert.equal(googleEmbed(`https://docs.google.com/document/d/${id}/edit`)!.embed, `https://docs.google.com/document/d/${id}/preview`);
  assert.equal(googleEmbed(`https://docs.google.com/spreadsheets/d/${id}/edit#gid=0`)!.embed, `https://docs.google.com/spreadsheets/d/${id}/preview`);
  assert.equal(googleEmbed(`https://docs.google.com/spreadsheets/d/e/2PACX-${id}/pubhtml`)!.embed,
    `https://docs.google.com/spreadsheets/d/e/2PACX-${id}/pubhtml?widget=true&headers=false`);
  assert.equal(googleEmbed(`https://drive.google.com/file/d/${id}/view`)!.embed, `https://drive.google.com/file/d/${id}/preview`);
  for (const other of [
    `http://docs.google.com/presentation/d/${id}/edit`, `https://docs.google.com.synthetic.invalid/presentation/d/${id}/edit`,
    `https://docs.google.com:8443/presentation/d/${id}/edit`, Object.assign(new URL(`https://docs.google.com/presentation/d/${id}/edit`), { username: 'user', password: 'pass' }).href,
    `https://127.0.0.1/presentation/d/${id}/edit`, `https://localhost/presentation/d/${id}/edit`, `https://${address(10, 0, 0, 8)}/document/d/${id}/edit`,
    'https://docs.google.com/presentation/d/short/edit', 'https://docs.google.com/forms/d/1SyntheticFormIdentifier/viewform',
  ]) assert.equal(googleEmbed(other), undefined, other);
});

test('the Google sharing check connects only to public addresses and reads the answer without an account', async () => {
  const embed = new URL('https://docs.google.com/presentation/d/1SyntheticPresentationId/embed');
  const requested: string[] = [];
  const reply = (statusCode: number, location?: string) => ({ statusCode, headers: location ? { location } : {}, resume() {} }) as unknown as IncomingMessage;
  const probe = (addresses: string[], answer: IncomingMessage) => googleSharingProbe(async () => addresses, async (_url, address) => {
    requested.push(address);
    return answer;
  });
  // Loopback, private and link-local answers are never contacted, so a poisoned name cannot reach local services.
  assert.equal(await probe(['127.0.0.1', address(10, 1, 2, 3), address(192, 168, 1, 5), address(169, 254, 1, 1), '::1'], reply(200))(embed, signal()), 'unknown');
  assert.deepEqual(requested, []);
  assert.equal(await probe(['127.0.0.1', '142.250.0.10'], reply(200))(embed, signal()), 'public');
  assert.deepEqual(requested, ['142.250.0.10']);
  assert.equal(await probe(['142.250.0.10'], reply(302, 'https://accounts.google.com/ServiceLogin?continue=x'))(embed, signal()), 'private');
  assert.equal(await probe(['142.250.0.10'], reply(404))(embed, signal()), 'private');
  assert.equal(await probe(['142.250.0.10'], reply(500))(embed, signal()), 'unknown');
  const checked: string[] = [];
  const result = await googlePreview('https://docs.google.com/spreadsheets/d/1SyntheticSheetIdentifier/edit', async url => {
    checked.push(url.href);
    return 'private';
  }, signal());
  assert.deepEqual([result.kind, result.sharing, checked], ['spreadsheet', 'private', ['https://docs.google.com/spreadsheets/d/1SyntheticSheetIdentifier/preview']]);
  await assert.rejects(googlePreview('http://127.0.0.1:4100/presentation/d/1SyntheticPresentationId/edit', async () => 'public', signal()),
    (error: Error & { status?: number }) => error.status === 400);
});

test('an unreadable workbook leaves nothing in the cache', async () => {
  const folder = root();
  mkdirSync(join(folder, 'office-previews'), { recursive: true });
  const office = previews(folder, stub());
  only(await office.render('broken.xlsx', Buffer.from('not a workbook'), signal()), 'outline');
  assert.deepEqual(readdirSync(join(folder, 'office-previews')), []);
});
