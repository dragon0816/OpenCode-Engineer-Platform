import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { bundleFromProjection, convertPolicy } from '../../apps/adapter/src/bi/convert-bundle.ts';
import { projectOfficeText } from '../../apps/adapter/src/runs/attachments.ts';
import { documentOcr } from '../../apps/adapter/src/bi/document-ocr.ts';
import { documentWorker, type Projection } from '../../apps/adapter/src/bi/document-worker.ts';
import { sha256 } from '../../packages/knowledge/src/snapshot.ts';
import { pdf, stream } from '../fixtures/knowledge/pdf.ts';
import { syntheticDocx, syntheticPptx } from '../fixtures/knowledge/office.ts';
import { syntheticWorkbook } from '../fixtures/office-preview.ts';

const relations = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const wrapper = (items: string) => '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + items + '</Relationships>';
const photo = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGNQKFgARAwQCgAfTgTBJMfkDQAAAABJRU5ErkJggg==', 'base64');
// One blue H.264 frame generated with FFmpeg's color source for this fixture.
const video = Buffer.from([
  'AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAMMbW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAA+gAAQAA',
  'AQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  'AAAAAgAAAjd0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAA+gAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAA',
  'AAAAAAABAAAAAAAAAAAAAAAAAABAAAAAABAAAAAQAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAAPoAAAAAAABAAAAAAGv',
  'bWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAABAAAAAQABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRl',
  'b0hhbmRsZXIAAAABWm1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAA',
  'AQAAARpzdGJsAAAAtnN0c2QAAAAAAAAAAQAAAKZhdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAABAAEABIAAAASAAAAAAA',
  'AAABFExhdmM2My4xLjEwMSBsaWJ4MjY0AAAAAAAAAAAAAAAAGP//AAAALGF2Y0MBQsAK/+EAFWdCwAraewEQAAADABAAAAMA',
  'IPEiagEABGjOD8gAAAAQcGFzcAAAAAEAAAABAAAAFGJ0cnQAAAAAAAATcAAAAAAAAAAYc3R0cwAAAAAAAAABAAAAAQAAQAAA',
  'AAAcc3RzYwAAAAAAAAABAAAAAQAAAAEAAAABAAAAFHN0c3oAAAAAAAACbgAAAAEAAAAUc3RjbwAAAAAAAAABAAADPAAAAGF1',
  'ZHRhAAAAWW1ldGEAAAAAAAAAIWhkbHIAAAAAAAAAAG1kaXJhcHBsAAAAAAAAAAAAAAAALGlsc3QAAAAkqXRvbwAAABxkYXRh',
  'AAAAAQAAAABMYXZmNjMuMS4xMDEAAAAIZnJlZQAAAnZtZGF0AAACUwYF//9P3EXpvebZSLeWLNgg2SPu73gyNjQgLSBjb3Jl',
  'IDE2NSByMzIyMyAwNDgwY2IwIC0gSC4yNjQvTVBFRy00IEFWQyBjb2RlYyAtIENvcHlsZWZ0IDIwMDMtMjAyNSAtIGh0dHA6',
  'Ly93d3cudmlkZW9sYW4ub3JnL3gyNjQuaHRtbCAtIG9wdGlvbnM6IGNhYmFjPTAgcmVmPTEgZGVibG9jaz0wOjA6MCBhbmFs',
  'eXNlPTA6MCBtZT1kaWEgc3VibWU9MCBwc3k9MSBwc3lfcmQ9MS4wMDowLjAwIG1peGVkX3JlZj0wIG1lX3JhbmdlPTE2IGNo',
  'cm9tYV9tZT0xIHRyZWxsaXM9MCA4eDhkY3Q9MCBjcW09MCBkZWFkem9uZT0yMSwxMSBmYXN0X3Bza2lwPTEgY2hyb21hX3Fw',
  'X29mZnNldD0wIHRocmVhZHM9MSBsb29rYWhlYWRfdGhyZWFkcz0xIHNsaWNlZF90aHJlYWRzPTAgbnI9MCBkZWNpbWF0ZT0x',
  'IGludGVybGFjZWQ9MCBibHVyYXlfY29tcGF0PTAgY29uc3RyYWluZWRfaW50cmE9MCBiZnJhbWVzPTAgd2VpZ2h0cD0wIGtl',
  'eWludD0yNTAga2V5aW50X21pbj0xIHNjZW5lY3V0PTAgaW50cmFfcmVmcmVzaD0wIHJjPWNyZiBtYnRyZWU9MCBjcmY9MjMu',
  'MCBxY29tcD0wLjYwIHFwbWluPTAgcXBtYXg9NjkgcXBzdGVwPTQgaXBfcmF0aW89MS40MCBhcT0wAIAAAAATZYiEOhGKAAIx',
  'ccAAQ8o4AAgF4A==',
].join(''), 'base64');
const link = 'https://example.invalid/manual';
const chartNamespace = 'http://schemas.openxmlformats.org/drawingml/2006/chart';
const drawingNamespace = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const chartPart = `<c:chartSpace xmlns:c="${chartNamespace}" xmlns:a="${drawingNamespace}"><c:chart>
  <c:title><c:tx><c:rich><a:p><a:r><a:t>Calibration trend</a:t></a:r></a:p></c:rich></c:tx></c:title>
  <c:plotArea><c:barChart><c:ser><c:tx><c:strRef><c:strCache><c:pt idx="0"><c:v>Series Alpha</c:v></c:pt></c:strCache>
  </c:strRef></c:tx></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>`;

async function convert(kind: string, data: Uint8Array) {
  const projection = await documentWorker<Projection>(['convert-bundle', kind, ''], Buffer.from(data), AbortSignal.timeout(40_000),
    kind === 'pdf' ? documentOcr({ mode: 'local', language: 'en-US' }, undefined) : undefined);
  const imageData = new Map<string, { mime: string; bytes: Buffer }>();
  projection.assets = Object.fromEntries((projection.images ?? []).map(({ asset, embedded }) => {
    assert.ok(embedded, 'the synthetic media is stored in the source');
    const bytes = Buffer.from(embedded.base64, 'base64');
    const digest = sha256(bytes);
    imageData.set(digest, { mime: embedded.mime, bytes });
    return [asset, digest];
  }));
  const inventory = kind === 'pdf' ? projection.pages!.map(({ locator }) => locator) : projection.segments.map(({ locator }) => locator);
  const bundle = bundleFromProjection(projection, convertPolicy(), inventory, digest => imageData.get(digest)!, undefined,
    kind === 'html' ? 'https://example.invalid/measurements/' : undefined);
  assert.deepEqual(bundle.manifest.issues, []);
  return { ...bundle, projection, imageData };
}

test('text PDF retains two pages, the positioned table and the annotated URL', async () => {
  const table = [
    [700, 'Sensor', 'Reading'],
    [678, 'Alpha', '13'],
    [656, 'Beta', '21'],
  ].flatMap(([y, left, right]) => [
    `BT /F1 12 Tf 1 0 0 1 40 ${y} Tm (${left}) Tj ET`,
    `BT /F1 12 Tf 1 0 0 1 180 ${y} Tm (${right}) Tj ET`,
  ]).join('\n');
  const annotated = '/Annots [<< /Type /Annot /Subtype /Link /Rect [39 642 135 655] /Contents (Manual) ' +
    '/A << /S /URI /URI (' + link + ') >> >>]';
  const result = await convert('pdf', pdf([table, stream('Independent appendix.')], [annotated]));
  assert.deepEqual(result.manifest.sections.map(({ locator }) => locator), ['page:1', 'page:2']);
  assert.match(result.markdown, /\| Sensor \| Reading \|\n\| --- \| --- \|\n\| Alpha \| 13 \|\n\| Beta \| 21 \|/);
  assert.ok(result.markdown.includes('[Manual](' + link + ')'));
  assert.match(result.markdown, /Independent appendix\./);
});

test('image-only PDF reads the scanned text through local OCR and keeps the image', async context => {
  const parent = resolve('.phase0');
  mkdirSync(parent, { recursive: true });
  const root = mkdtempSync(join(parent, 'quality-'));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'original.pdf'), pdf([stream('Synthetic cover.'), stream('SCAN setting is 21 mm.'), stream('A7')]));
  execFileSync(process.env.OEP_PYTHON || 'python', ['-I', '-B', 'tests/fixtures/knowledge/ocr.py', root], { windowsHide: true });
  const result = await convert('pdf', readFileSync(join(root, 'scanned.pdf')));
  assert.deepEqual(result.manifest.sections.map(({ locator }) => locator), ['page:1']);
  assert.equal(result.projection.pages?.[0].status, 'local');
  assert.match(result.markdown, /SCAN setting is 21 mm/i);
  assert.match(result.markdown, /!\[.*\]\(assets\/image-1\.png\)/);
  assert.equal(result.manifest.assets.length, 1);
});

test('DOCX retains body sections, linked text and the embedded image bytes', async () => {
  const files = unzipSync(syntheticDocx(['Synthetic calibration', 'Independent appendix.']));
  const path = 'word/document.xml';
  files[path] = strToU8(strFromU8(files[path]).replace('<w:body>', `<w:body xmlns:r="${relations}"
          xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><w:p><w:hyperlink r:id="manual"><w:r><w:t>Manual</w:t></w:r></w:hyperlink>
          <w:r><w:drawing><a:blip r:embed="graphic"/></w:drawing></w:r></w:p>`));
  files['word/_rels/document.xml.rels'] = strToU8(wrapper(
    `<Relationship Id="manual" Type="${relations}/hyperlink" Target="${link}" TargetMode="External"/>` +
    `<Relationship Id="graphic" Type="${relations}/image" Target="media/calibration.png"/>`));
  files['word/media/calibration.png'] = photo;
  const result = await convert('docx', zipSync(files));
  assert.equal(result.manifest.sections.length, 3);
  assert.match(result.markdown, /Synthetic calibration[\s\S]*Independent appendix/);
  assert.ok(result.markdown.includes('[Manual](' + link + ')'));
  assert.equal(result.manifest.assets.length, 1);
  assert.deepEqual(result.imageData.get(result.manifest.assets[0].sha256)?.bytes, photo);
});

test('PPTX retains show order, a figure and a reference to the embedded video', async () => {
  const files = unzipSync(syntheticPptx([{ lines: ['Demo'], image: 'Calibration figure' }, { lines: ['Summary'] }], { media: true }));
  const path = 'ppt/slides/slide2.xml';
  files[path] = strToU8(strFromU8(files[path]).replace('<p:pic>', `<p:pic xmlns:r="${relations}"><p:blipFill><a:blip r:embed="image"/></p:blipFill>`));
  files['ppt/media/image1.png'] = photo;
  files['ppt/media/video1.mp4'] = video;
  const result = await convert('pptx', zipSync(files));
  assert.deepEqual(result.manifest.sections.map(({ locator }) => locator), ['slide:1', 'slide:2']);
  assert.match(result.markdown, /Demo[\s\S]*video at original slide 1[\s\S]*Summary/);
  assert.match(result.markdown, /!\[Calibration figure\]\(assets\/image-1\.png\)/);
  assert.deepEqual(result.imageData.get(result.manifest.assets[0].sha256)?.bytes, photo);
});

test('XLSX retains both sheets and preserves table rows and columns', async () => {
  const result = await convert('xlsx', syntheticWorkbook([
    { name: 'Readings', rows: [[{ value: 'Sensor' }, { value: 'Result' }], [{ value: 'Alpha' }, { value: 13 }]] },
    { name: 'Review', rows: [[{ value: 'Check' }, { value: 'Status' }], [{ value: 'Beta' }, { value: 'Pass' }]] },
  ]));
  assert.deepEqual(result.manifest.sections.map(({ locator }) => locator), ['sheet:1', 'sheet:2']);
  assert.match(result.markdown, /Sheet: Readings\n\n\| Sensor \| Result \|\n\| --- \| --- \|\n\| Alpha \| 13 \|/);
  assert.match(result.markdown, /Sheet: Review\n\n\| Check \| Status \|\n\| --- \| --- \|\n\| Beta \| Pass \|/);
});

test('PPTX retains a chart-only slide and ignores an unnamed connector', async () => {
  const files = unzipSync(syntheticPptx([{ lines: [] }, { lines: [] }]));
  const chart = `<p:graphicFrame xmlns:r="${relations}"><a:graphic><a:graphicData uri="${chartNamespace}">
    <c:chart xmlns:c="${chartNamespace}" r:id="chart"/></a:graphicData></a:graphic></p:graphicFrame>`;
  for (const [path, visual] of [['ppt/slides/slide2.xml', chart], ['ppt/slides/slide1.xml', '<p:cxnSp/>']]) {
    files[path] = strToU8(strFromU8(files[path]).replace(/<p:sp>.*?<\/p:sp>/s, visual));
  }
  files['ppt/slides/_rels/slide2.xml.rels'] = strToU8(wrapper(
    `<Relationship Id="chart" Type="${relations}/chart" Target="../charts/chart1.xml"/>`));
  files['ppt/charts/chart1.xml'] = strToU8(chartPart);
  const bytes = zipSync(files);
  const result = await convert('pptx', bytes);
  assert.deepEqual(result.manifest.sections.map(({ locator, status }) => [locator, status]), [['slide:1', 'converted'], ['slide:2', 'blank']]);
  assert.match(result.markdown, /chart on slide 1: Calibration trend; Series Alpha/);
  assert.doesNotMatch(result.markdown, /shape on slide 2/);
  assert.match((await projectOfficeText(Buffer.from(bytes), 'pptx', 10_000, undefined, true)).toString(), /chart on slide 1: Calibration trend/);
});

test('XLSX retains a drawing-only sheet and reads its shape and chart metadata', async () => {
  const files = unzipSync(syntheticWorkbook([{ name: 'Visuals', rows: [] }, { name: 'Truly blank', rows: [] }]));
  const path = 'xl/worksheets/sheet1.xml';
  files[path] = strToU8(strFromU8(files[path]).replace('</worksheet>', `<drawing xmlns:r="${relations}" r:id="drawing"/></worksheet>`));
  files['xl/worksheets/_rels/sheet1.xml.rels'] = strToU8(wrapper(
    `<Relationship Id="drawing" Type="${relations}/drawing" Target="../drawings/drawing1.xml"/>`));
  files['xl/drawings/drawing1.xml'] = strToU8(`<xdr:wsDr xmlns:xdr="${drawingNamespace.replace(/\/main$/, '/spreadsheetDrawing')}"
    xmlns:a="${drawingNamespace}" xmlns:c="${chartNamespace}" xmlns:r="${relations}"><xdr:twoCellAnchor>
    <xdr:sp><xdr:nvSpPr><xdr:cNvPr id="1" name="Calibration arrow"/></xdr:nvSpPr></xdr:sp>
    <xdr:cxnSp><xdr:nvCxnSpPr><xdr:cNvPr id="2" name="Straight Connector 2"/></xdr:nvCxnSpPr></xdr:cxnSp>
    <xdr:graphicFrame><a:graphic><a:graphicData uri="${chartNamespace}"><c:chart r:id="chart"/></a:graphicData></a:graphic>
    </xdr:graphicFrame></xdr:twoCellAnchor></xdr:wsDr>`);
  files['xl/drawings/_rels/drawing1.xml.rels'] = strToU8(wrapper(
    `<Relationship Id="chart" Type="${relations}/chart" Target="../charts/chart1.xml"/>`));
  files['xl/charts/chart1.xml'] = strToU8(chartPart);
  const bytes = zipSync(files);
  const result = await convert('xlsx', bytes);
  assert.deepEqual(result.manifest.sections.map(({ status }) => status), ['converted', 'blank']);
  assert.match(result.markdown, /drawing on sheet 1[\s\S]*shape on sheet 1: Calibration arrow/);
  assert.match(result.markdown, /chart on sheet 1: Calibration trend; Series Alpha/);
  assert.doesNotMatch(result.markdown, /connector/i);
  assert.match((await projectOfficeText(Buffer.from(bytes), 'xlsx', 10_000, undefined, true)).toString(), /drawing on sheet 1/);
});

test('XLSX retains text-bearing legacy comments and ignores empty comments and header/footer logos', async () => {
  const files = unzipSync(syntheticWorkbook(['With comment', 'Empty comment', 'Logo'].map(name => ({ name, rows: [] }))));
  for (const [number, marker, comment] of [[1, 'legacyDrawing', 'Calibration note'], [2, 'legacyDrawing', ' '],
    [3, 'legacyDrawingHF', '']] as const) {
    const path = `xl/worksheets/sheet${number}.xml`;
    files[path] = strToU8(strFromU8(files[path]).replace('</worksheet>',
      `<${marker} xmlns:r="${relations}" r:id="vml"/></worksheet>`));
    files[`xl/worksheets/_rels/sheet${number}.xml.rels`] = strToU8(wrapper(
      `<Relationship Id="vml" Type="${relations}/vmlDrawing" Target="../drawings/drawing${number}.vml"/>
       <Relationship Id="comments" Type="${relations}/comments" Target="../comments${number}.xml"/>`));
    files[`xl/drawings/drawing${number}.vml`] = strToU8('<v:shape xmlns:v="urn:schemas-microsoft-com:vml"><v:textbox/></v:shape>');
    files[`xl/comments${number}.xml`] = strToU8(`<comments xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
      <commentList><comment ref="A1" authorId="0"><text><t>${comment}</t></text></comment></commentList></comments>`);
  }
  const bytes = zipSync(files);
  const result = await convert('xlsx', bytes);
  assert.deepEqual(result.manifest.sections.map(({ status }) => status), ['converted', 'blank', 'blank']);
  assert.deepEqual(result.markdown.match(/drawing on sheet \d+/g), ['drawing on sheet 1']);
  const projected = (await projectOfficeText(Buffer.from(bytes), 'xlsx', 10_000, undefined, true)).toString();
  assert.deepEqual(projected.match(/drawing on sheet \d+/g), ['drawing on sheet 1']);
});

test('HTML retains content sections and directly linked, embedded, and relative videos', async () => {
  const result = await convert('html', Buffer.from(`<main><h1 id="demo">Calibration demo</h1>
    <p>Read the <a href="${link}">manual</a>.</p>
    <video><source src="test.mp4"></video><iframe src="https://www.youtube.com/embed/synthetic"></iframe>
    <h2 id="results">Results</h2><a href="https://example.invalid/clip.mp4">Replay</a></main>`));
  assert.deepEqual(result.manifest.sections.map(({ locator }) => locator), ['#demo', '#results']);
  assert.ok(result.markdown.includes('[manual](' + link + ')'));
  assert.match(result.markdown, /\[Video\]\(https:\/\/example\.invalid\/measurements\/test\.mp4\)/);
  assert.match(result.markdown, /\[Video\]\(https:\/\/www\.youtube\.com\/embed\/synthetic\)/);
  assert.ok(result.markdown.includes('[Replay](https://example.invalid/clip.mp4)'));
});
