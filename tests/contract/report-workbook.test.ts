import assert from 'node:assert/strict';
import { test } from 'node:test';
import { strFromU8, unzipSync } from 'fflate';
import { convertWorkbook } from '../../apps/adapter/src/runs/attachments.ts';
import { inspectStyledWorkbook, styledWorkbook, workbook } from '../../apps/adapter/src/runs/workbook.ts';

test('styled report workbooks have a formatted header, widths, exact decimals and many columns', async () => {
  const header = Array.from({ length: 28 }, (_, index) => 'Column ' + index);
  const bytes = styledWorkbook([
    { name: 'Detail 待確認', rows: [header, ['a & <b>', 12, true, null, { decimal: '-1234.50' }]], widths: [10, null, 45] },
    { name: 'Empty', rows: [['Only header']] },
  ]);
  const files = unzipSync(bytes);
  const styles = strFromU8(files['xl/styles.xml']);
  assert.match(styles, /<b\/>/);
  assert.match(styles, /rgb="FFFFF2CC"/);
  assert.match(styles, /<alignment horizontal="center"\/>/);
  const sheet = strFromU8(files['xl/worksheets/sheet1.xml']);
  assert.match(sheet, /<cols><col min="1" max="1" width="10" customWidth="1"\/><col min="3" max="3" width="45" customWidth="1"\/><\/cols>/);
  assert.match(sheet, /<c r="AB1" s="1" t="inlineStr">/);
  assert.match(sheet, /<c r="E2"><v>-1234.50<\/v><\/c>/);
  assert.doesNotMatch(sheet, /r="D2"/);
  assert.deepEqual(inspectStyledWorkbook(bytes), [
    { name: 'Detail 待確認', header, rows: 2 }, { name: 'Empty', header: ['Only header'], rows: 1 },
  ]);
  // The standard library XLSX projection used for owner workbooks reads it back.
  const projection = (await convertWorkbook(Buffer.from(bytes))).toString('utf8');
  assert.match(projection, /^Sheet,Detail 待確認\r\nRow 1,Column 0,/);
  assert.match(projection, /Row 2,a & <b>,12,TRUE,,-1234.50\r\n/);
  // Byte-identical output for the same data, and the original small-sheet writer is unchanged.
  assert.deepEqual(styledWorkbook([{ name: 'Empty', rows: [['Only header']] }]), styledWorkbook([{ name: 'Empty', rows: [['Only header']] }]));
  assert.equal(strFromU8(unzipSync(workbook([{ name: 'S', rows: [['x']] }]))['xl/workbook.xml']).includes('styles'), false);
});

test('styled report workbooks reject invalid sheets', () => {
  assert.throws(() => styledWorkbook([]));
  assert.throws(() => styledWorkbook([{ name: 'A', rows: [] }, { name: 'a', rows: [] }]));
  assert.throws(() => styledWorkbook([{ name: 'Bad/Name', rows: [] }]));
  assert.throws(() => styledWorkbook([{ name: 'A', rows: [[{ decimal: '1e5' }]] }]));
  assert.throws(() => styledWorkbook([{ name: 'A', rows: [[Number.NaN]] }]));
});
