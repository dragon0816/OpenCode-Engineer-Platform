// Knowledge-Base's extraction plan makes one excerpt part per Markdown table row (owner decision 2026-12-16, option A),
// so each row becomes its own card. BI Knowledge stays frozen at 1.9.8: its worker files are pinned by digest and its
// plan still sends a table whole. Synthetic fixtures only.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { test } from 'node:test';
import { verifyCandidate } from '../../apps/adapter/src/bi/document-validation.ts';

type Part = { id: string; text: string };
type Plan = { prompt: string; chunks: Part[][] };
type Segment = { locator: string; text: string };

const kbPayload = resolve('plugins/kb-sources/payload');
const biPayload = resolve('plugins/bi-knowledge/payload');

function plan(payload: string, segments: Segment[]): Plan {
  const script = 'import json, sys\nsys.path.insert(0, sys.argv[1])\nfrom extract import plan\n' +
    'sys.stdout.write(json.dumps(plan(json.loads(sys.stdin.read()))))';
  return JSON.parse(execFileSync(process.env.OEP_PYTHON || 'python', ['-I', '-B', '-c', script, payload],
    { input: JSON.stringify(segments), encoding: 'utf8', windowsHide: true }));
}
const parts = (result: Plan) => result.chunks.flat();
const rows = (result: Plan) => parts(result).filter(({ text }) => text.startsWith('Table row'));

const specTable = [
  '| Model | Output power | Band |',
  '|:------|-------------:|------|',
  '| SW-100 | 5 W | n78 |',
  '| SW-200 | 7 W | n79 |',
  '| SW-300 | 9 W | n41 |',
].join('\n');

/** Converts a Markdown file with Knowledge-Base's own worker, as an import does, and returns its segments. */
function convertMarkdown(markdown: string): Segment[] {
  const script = 'import json, sys\nsys.path.insert(0, sys.argv[1])\nfrom convert import convert\n' +
    'sys.stdout.write(json.dumps(convert("text", sys.stdin.buffer.read(), "", None)["segments"]))';
  return JSON.parse(execFileSync(process.env.OEP_PYTHON || 'python', ['-I', '-B', '-c', script, kbPayload],
    { input: Buffer.from(markdown), encoding: 'utf8', windowsHide: true }));
}

test('a spec-sheet Markdown file: the overview stays prose and each spec row becomes its own card', () => {
  // 1.2.12 field test: the only card quoted the overview sentence, so 「maximum output power」 had no supported answer.
  const markdown = [
    '# Synthetic SW-500 signal widget',
    '',
    'The SW-500 is a fictional bench signal widget made for synthetic tests. It is not a real product.',
    '',
    '## Specifications',
    '',
    '| Parameter | Value |',
    '| --- | --- |',
    '| Maximum output power | 20 dBm |',
    '| Frequency range | 1 GHz to 6 GHz |',
    '| Weight | 1.2 kg |',
    '',
  ].join('\n');
  const segments = convertMarkdown(markdown);
  const result = plan(kbPayload, segments);
  const table = segments.findIndex(({ text }) => text.startsWith('| Parameter'));
  assert.deepEqual(rows(result).map(({ text }) => text.split('\n')), ['Maximum output power | 20 dBm', 'Frequency range | 1 GHz to 6 GHz',
    'Weight | 1.2 kg'].map((row, index) => [`Table row ${index + 1} of 3 (under Specifications; ${segments[table].locator})`,
    `Card name: Synthetic SW-500 signal widget > Specifications › ${row.split(' | ')[0]}`, '| Parameter | Value |', `| ${row} |`]));
  // The overview is sent on its own, never in the excerpt of the rows.
  const overview = parts(result).find(({ text }) => text.startsWith('The SW-500 is'))!;
  const rowChunk = result.chunks.find(chunk => chunk.some(({ text }) => text.startsWith('Table row 1')))!;
  assert.ok(overview && !rowChunk.includes(overview));
  // The row's card: its value and quote check against the source, and cite that row.
  const fields = ['maximum_output_power'];
  const definitions = new Map(fields.map(field => [field, { kind: 'str', class: 'fact' }]));
  const line = '| Maximum output power | 20 dBm |';
  const part = rowChunk.find(({ text }) => text.startsWith('Table row 1'))!;
  // Field test of KB 1.2.17: the name carries the product (the document title), so 問答 about the product finds
  // the row and the same parameter of two products stays two cards. It is in the excerpt, so the name checks.
  const name = 'Synthetic SW-500 signal widget > Specifications › Maximum output power';
  const found = verifyCandidate({ name, fields: {
    maximum_output_power: { value: '20 dBm', quote: line, segment: part.id } } }, rowChunk, segments, fields, definitions);
  assert.equal(found.name, name);
  assert.deepEqual([...found.fields.values()].map(({ value, quote, locator, start }) => [value, quote, locator, start]),
    [['20 dBm', line, segments[table].locator, segments[table].text.indexOf(line)]]);
});

test('a Markdown spec table becomes one excerpt part per row with its header, heading and position', () => {
  const segments = [
    { locator: 'paragraph:1', text: '# Synthetic widget catalogue' },
    { locator: 'paragraph:2', text: 'The synthetic widgets below are fictional.' },
    { locator: 'paragraph:3', text: '## Radio specifications\n' + specTable },
  ];
  const result = plan(kbPayload, segments);
  assert.deepEqual(rows(result), [
    { id: '3.1', text: 'Table row 1 of 3 (under Radio specifications; paragraph:3)\n' +
      'Card name: Synthetic widget catalogue > Radio specifications › SW-100\n| Model | Output power | Band |\n| SW-100 | 5 W | n78 |' },
    { id: '3.2', text: 'Table row 2 of 3 (under Radio specifications; paragraph:3)\n' +
      'Card name: Synthetic widget catalogue > Radio specifications › SW-200\n| Model | Output power | Band |\n| SW-200 | 7 W | n79 |' },
    { id: '3.3', text: 'Table row 3 of 3 (under Radio specifications; paragraph:3)\n' +
      'Card name: Synthetic widget catalogue > Radio specifications › SW-300\n| Model | Output power | Band |\n| SW-300 | 9 W | n41 |' },
  ]);
  // Rows share an excerpt with no prose; the heading alone is not sent again.
  const tableChunk = result.chunks.find(chunk => chunk.some(({ id }) => id === '3.1'))!;
  assert.deepEqual(tableChunk.map(({ id }) => id), ['3.1', '3.2', '3.3']);
  assert.ok(parts(result).some(({ text }) => text === 'The synthetic widgets below are fictional.'));
  assert.match(result.prompt, /starts with "Table row" is one row of a Markdown table/);

  // The heading of an earlier segment (a .md file is split at blank lines) names the table too.
  const apart = plan(kbPayload, [{ locator: 'paragraph:1', text: '## Radio specifications' }, { locator: 'paragraph:2', text: specTable }]);
  assert.equal(rows(apart)[0].text.split('\n')[0], 'Table row 1 of 3 (under Radio specifications; paragraph:2)');

  // A row's own line is the quote: it checks against the source segment and cites that row's position.
  const fields = ['output_power', 'band'];
  const definitions = new Map(fields.map(field => [field, { kind: 'str', class: 'fact' }]));
  const second = '| SW-200 | 7 W | n79 |';
  const chunk = result.chunks.find(group => group.some(({ id }) => id === '3.2'))!;
  const found = verifyCandidate({ name: 'SW-200', fields: {
    output_power: { value: '7 W', quote: second, segment: '3.2' }, band: { value: 'n79', quote: second, segment: '3.2' } } },
  chunk, segments, fields, definitions);
  assert.equal(found.name, 'SW-200');
  assert.deepEqual([...found.fields.entries()].map(([field, { value, locator, start }]) => [field, value, locator, start]), [
    ['output_power', '7 W', 'paragraph:3', segments[2].text.indexOf(second)],
    ['band', 'n79', 'paragraph:3', segments[2].text.indexOf(second)],
  ]);
});

test('separator and empty rows are skipped; merged-looking and empty cells stay in their own row', () => {
  const table = [
    'Synthetic test matrix',
    '| Group | Case | Result |',
    '| --- | --- | --- |',
    '| Alpha | A-1 | pass |',
    '| | A-2 | |',
    '|  |  |  |',
    '| --- | --- | --- |',
    '| 〃 | A-3 | fail |',
    '| Beta \\| Gamma | B-1 | pass |',
  ].join('\n');
  const result = plan(kbPayload, [{ locator: 'paragraph:1', text: table }]);
  assert.deepEqual(rows(result).map(({ text }) => text.split('\n')), [
    ['Table row 1 of 4 (paragraph:1)', '| Group | Case | Result |', '| Alpha | A-1 | pass |'],
    ['Table row 2 of 4 (paragraph:1)', '| Group | Case | Result |', '| | A-2 | |'],
    ['Table row 3 of 4 (paragraph:1)', '| Group | Case | Result |', '| 〃 | A-3 | fail |'],
    ['Table row 4 of 4 (paragraph:1)', '| Group | Case | Result |', '| Beta \\| Gamma | B-1 | pass |'],
  ]);
  // The caption line above the table is still sent as prose.
  assert.ok(parts(result).some(({ text }) => text === 'Synthetic test matrix'));
  assert.match(result.prompt, /never fill it from another row/);
});

test('a table with only a header makes no excerpt part', () => {
  const result = plan(kbPayload, [
    { locator: 'paragraph:1', text: '## Empty synthetic table\n| Name | Value |\n| --- | --- |' },
    { locator: 'paragraph:2', text: '| Name | Value |\n|---|---|\n|  |  |' },
  ]);
  assert.deepEqual(result.chunks, []);
});

test('rows use the existing limits: six per excerpt, and whole tables as before past 48 excerpts', () => {
  const body = (count: number) => '| Item | Value |\n| --- | --- |\n' +
    Array.from({ length: count }, (_, index) => `| Synthetic item ${index + 1} | ${index + 1} |`).join('\n');
  const eight = plan(kbPayload, [{ locator: 'paragraph:1', text: body(8) }]);
  assert.deepEqual(eight.chunks.map(chunk => chunk.length), [6, 2]);
  // 300 rows would need 50 excerpts: the plan is the one of a whole table, the same as BI Knowledge's.
  const long = [{ locator: 'paragraph:1', text: body(300) }];
  assert.deepEqual(plan(kbPayload, long).chunks, plan(biPayload, long).chunks);
  assert.equal(rows(plan(kbPayload, long)).length, 0);
  // A row larger than one excerpt keeps its table whole.
  const wide = [{ locator: 'paragraph:1', text: '| A | B |\n| --- | --- |\n| ' + 'x'.repeat(7000) + ' | y |\n| short | row |' }];
  assert.deepEqual(plan(kbPayload, wide).chunks, plan(biPayload, wide).chunks);
  // A table written inside a code block is text, not a table.
  const fenced = [{ locator: 'paragraph:1', text: '```\n| A | B |\n| --- | --- |\n| 1 | 2 |\n```' }];
  assert.deepEqual(plan(kbPayload, fenced).chunks, plan(biPayload, fenced).chunks);
});

// Review of 1.2.13 (2026-12-16): fences, cells, table ends and separators follow Markdown, across segments.
const segments = (...texts: string[]) => texts.map((text, index) => ({ locator: `paragraph:${index + 1}`, text }));
const rowLines = (result: Plan) => rows(result).map(({ text }) => text.split('\n').at(-1));
const real = '| Real | Table |\n| --- | --- |\n| real-1 | yes |';

test('a code fence stays open across blank lines and closes only with the same fence', () => {
  // A ```markdown block with a blank line before its example table: the example is text, the real table is not.
  assert.deepEqual(rowLines(plan(kbPayload, segments('```markdown\nExample:', '| A | B |\n| --- | --- |\n| ex-1 | 2 |\n```', real))),
    ['| real-1 | yes |']);
  // ~~~ inside a ``` block neither opens nor closes anything.
  assert.deepEqual(rowLines(plan(kbPayload, segments('```\n~~~', '| A | B |\n| --- | --- |\n| ex-2 | 2 |', '```', real))),
    ['| real-1 | yes |']);
  // A ~~~~ fence is not closed by ~~~ (still open), only by ~~~~ or longer.
  assert.deepEqual(rowLines(plan(kbPayload, segments('~~~~\ncode\n~~~', '| A | B |\n| --- | --- |\n| ex-3 | 2 |'))), []);
  assert.deepEqual(rowLines(plan(kbPayload, segments('~~~~\ncode\n~~~', real, '~~~~~', real))), ['| real-1 | yes |']);
});

test('a | inside a code span or after an escaped backslash is read as Markdown reads it', () => {
  const spans = plan(kbPayload, segments('| `a | b` | Meaning |\n| --- | --- |\n| `x | y` | either value |'));
  assert.deepEqual(rows(spans).map(({ text }) => text.split('\n')), [
    ['Table row 1 of 1 (paragraph:1)', '| `a | b` | Meaning |', '| `x | y` | either value |']]);
  // A single backtick inside does not end a double-backtick span.
  assert.deepEqual(rowLines(plan(kbPayload, segments('| ``a ` | b`` | Note |\n| --- | --- |\n| span | ok |'))), ['| span | ok |']);
  // Two backslashes and a | are an escaped backslash and then a real delimiter: two header cells, as the separator says.
  assert.deepEqual(rowLines(plan(kbPayload, segments('| Path \\\\| Note |\n| --- | --- |\n| C:\\\\ | root |'))), ['| C:\\\\ | root |']);
  // One backslash before a | keeps it inside its cell.
  assert.deepEqual(rowLines(plan(kbPayload, segments('| Choice | Note |\n| --- | --- |\n| on \\| off | toggle |'))),
    ['| on \\| off | toggle |']);
});

test('a table ends at a heading, a fence, the next table or a line that is not a row', () => {
  const result = plan(kbPayload, segments([
    '| A | B |', '| --- | --- |', '| one | 1 |',
    '## Sec A | B',
    '| C | D |', '| --- | --- |', '| two | 2 |',
    '| E | F |', '| --- | --- |', '| three | 3 |',
    'A closing sentence.',
    '```', '| G | H |', '```',
  ].join('\n')));
  assert.deepEqual(rows(result).map(({ text }) => text.split('\n')), [
    ['Table row 1 of 1 (paragraph:1)', '| A | B |', '| one | 1 |'],
    ['Table row 1 of 1 (under Sec A | B; paragraph:1)', 'Card name: Sec A | B › two', '| C | D |', '| two | 2 |'],
    ['Table row 1 of 1 (under Sec A | B; paragraph:1)', 'Card name: Sec A | B › three', '| E | F |', '| three | 3 |'],
  ]);
  assert.ok(parts(result).some(({ text }) => text === 'A closing sentence.\n```\n| G | H |\n```'), JSON.stringify(parts(result)));
  // Rows without outer pipes are rows too, quoted as written.
  assert.deepEqual(rowLines(plan(kbPayload, segments('Model | Power\n--- | ---\nSW-9 | 3 W'))), ['SW-9 | 3 W']);
});

test('a setext heading under a line with a | is not a table', () => {
  const result = plan(kbPayload, segments('| foo\n---'));
  assert.deepEqual(rows(result), []);
  assert.deepEqual(parts(result), [{ id: '1.1', text: '| foo\n---' }]);
});

test('the prompt asks for the row line as written, never the position or header line', () => {
  const { prompt } = plan(kbPayload, segments('text'));
  assert.match(prompt, /Quote the row's line exactly as written\. Never quote the first\s+line, the "Card name" line or the header line\./);
  // A property row is named with the "Card name" line; a row whose first cell is its subject keeps that cell.
  assert.match(prompt, /When the row's first cell names its own subject[\s\S]*name the row's candidate with that cell/);
  assert.match(prompt, /name the candidate exactly with the text after "Card name: "/);
  assert.doesNotMatch(prompt, /first \| to its last/);
});

// Review of the 1.2.14 round (2026-12-16): no text is dropped, input is normalized, indented code and list fences.
const texts = (result: Plan) => parts(result).map(({ text }) => text);

test('a heading after a table, or a stacked heading above one, is never dropped', () => {
  // A heading that ends a segment after its table names nothing in that segment: it is sent as prose.
  const after = plan(kbPayload, segments('| A | B |\n| --- | --- |\n| 1 | 2 |\n## Lost Section Heading', 'Body of the lost section.'));
  assert.deepEqual(texts(after), ['Table row 1 of 1 (paragraph:1)\n| A | B |\n| 1 | 2 |', '## Lost Section Heading',
    'Body of the lost section.']);
  // In one segment with its body, too.
  assert.ok(texts(plan(kbPayload, segments('| A | B |\n| --- | --- |\n| 1 | 2 |\n## Lost Section Heading\n\nBody.')))
    .includes('## Lost Section Heading\n\nBody.'));
  // Stacked headings above a table become its heading path.
  const stacked = plan(kbPayload, segments('# Document Title\n## Specifications\n| A | B |\n| --- | --- |\n| 1 | 2 |'));
  assert.deepEqual(texts(stacked), ['Table row 1 of 1 (under Document Title > Specifications; paragraph:1)\n' +
    'Card name: Document Title > Specifications › 1\n| A | B |\n| 1 | 2 |']);
  // Across segments, as a converted .md file is split at blank lines.
  assert.equal(rows(plan(kbPayload, segments('# Document Title', '## Specifications', specTable)))[0].text.split('\n')[0],
    'Table row 1 of 3 (under Document Title > Specifications; paragraph:3)');
  // A heading the path does not keep (a sibling replaced it) is sent as prose.
  const siblings = plan(kbPayload, segments('## First\n\n## Second\n| A | B |\n| --- | --- |\n| 1 | 2 |'));
  assert.deepEqual(texts(siblings), ['## First\n\n## Second', 'Table row 1 of 1 (under Second; paragraph:1)\n' +
    'Card name: Second › 1\n| A | B |\n| 1 | 2 |']);
});

test('a later top-level heading in the same file names the rows below it', () => {
  // Two products in one Markdown file: each table's rows are named with the product heading above them, not the first.
  const markdown = ['# Synthetic SW-500 signal widget', '', 'Overview of the first widget.', '', '## Specifications', '',
    '| Parameter | Value |', '| --- | --- |', '| Output power | 5 W |', '',
    '# Synthetic SW-600 signal widget', '', 'Overview of the second widget.', '', '## Specifications', '',
    '| Parameter | Value |', '| --- | --- |', '| Output power | 7 W |'].join('\n');
  const names = rows(plan(kbPayload, convertMarkdown(markdown))).map(({ text }) => text.split('\n')[1]);
  assert.deepEqual(names, ['Card name: Synthetic SW-500 signal widget > Specifications › Output power',
    'Card name: Synthetic SW-600 signal widget > Specifications › Output power']);
});

test('plan() reads CRLF line ends and a leading byte order mark', () => {
  const crlf = '| A | B |\r\n| --- | --- |\r\n| 1 | 2 |\r\n```\r\n| X | Y |\r\n| --- | --- |\r\n| x | y |\r\n```\r\n' +
    '| C | D |\r\n| --- | --- |\r\n| 3 | 4 |';
  // The closing fence is found, so the table after the code block is a table and the one inside is not.
  assert.deepEqual(rowLines(plan(kbPayload, segments(crlf))), ['| 1 | 2 |', '| 3 | 4 |']);
  assert.deepEqual(rowLines(plan(kbPayload, segments(crlf.replaceAll('\r\n', '\r')))), ['| 1 | 2 |', '| 3 | 4 |']);
  assert.ok(texts(plan(kbPayload, segments(crlf))).every(text => !text.includes('\r')));
  // A byte order mark before a table, a heading or a fence.
  assert.deepEqual(rowLines(plan(kbPayload, segments('\uFEFF' + real))), ['| real-1 | yes |']);
  assert.equal(rows(plan(kbPayload, segments('\uFEFF## Bom heading\n' + real)))[0].text.split('\n')[0],
    'Table row 1 of 1 (under Bom heading; paragraph:1)');
  assert.deepEqual(rowLines(plan(kbPayload, segments('\uFEFF```\n| A | B |\n| --- | --- |\n| ex | 1 |\n```', real))),
    ['| real-1 | yes |']);
});

test('indented code is text, and fences in list items open and close', () => {
  // Four spaces (or a tab) outside a list: code, sent whole as text.
  const indented = '    | A | B |\n    | --- | --- |\n    | code | 1 |';
  for (const code of [indented, indented.replaceAll('    ', '\t')]) {
    const result = plan(kbPayload, segments(code, real));
    assert.deepEqual(rowLines(result), ['| real-1 | yes |']);
    assert.ok(texts(result).includes(code));
  }
  // A fence after a list marker, closed at the item's indent.
  const marker = plan(kbPayload, segments('- ```\n  | A | B |\n  | --- | --- |\n  | ex | 1 |\n  ```', real));
  assert.deepEqual(rowLines(marker), ['| real-1 | yes |']);
  assert.deepEqual(rowLines(plan(kbPayload, segments('1. ```\n   | A | B |\n   | --- | --- |\n   | ex | 1 |\n   ```', real))),
    ['| real-1 | yes |']);
  // A fence with a list item's four-space continuation indent, across blank lines.
  const continued = plan(kbPayload, segments('1. Item', '    ```', '    | A | B |\n    | --- | --- |\n    | ex | 1 |', '    ```', real));
  assert.deepEqual(rowLines(continued), ['| real-1 | yes |']);
  assert.deepEqual(texts(continued).slice(0, 4), ['1. Item', '    ```', '    | A | B |\n    | --- | --- |\n    | ex | 1 |', '    ```']);
  // A table inside a list item is still a table.
  assert.deepEqual(rowLines(plan(kbPayload, segments('- Item', '    | A | B |\n    | --- | --- |\n    | listed | 1 |'))),
    ['| listed | 1 |']);
  // An unindented line ends the item and its fence; the bare closing fence then opens nothing that swallows the rest.
  const sloppy = plan(kbPayload, segments('- ```\nunindented\n```', real));
  assert.deepEqual(rowLines(sloppy), ['| real-1 | yes |']);
  assert.ok(texts(sloppy).includes('- ```\nunindented\n```'));
});

// Gemini review of the 1.2.15 round (2026-12-16): the list and stray-fence context ends where CommonMark ends it.
test('a line indented less than the list item after a blank line ends the item; a blank line ends a stray fence', () => {
  const indented = '    | A | B |\n    | --- | --- |\n    | code | 1 |';
  // Fewer spaces than the item's content after a blank line: outside the item, so the four-space lines after it are code.
  for (const [item, outside] of [['- Item', ' Not in the item'], ['1. Item', '  Not in the item']]) {
    const result = plan(kbPayload, segments(item, outside, indented, real));
    assert.deepEqual(rowLines(result), ['| real-1 | yes |'], outside);
    assert.ok(texts(result).includes(indented));
  }
  // A nested item ends, the outer one goes on: its four-space lines are still a table in the outer item.
  assert.deepEqual(rowLines(plan(kbPayload, segments('- Outer', '  - Inner', '  Back in the outer item',
    '    | A | B |\n    | --- | --- |\n    | listed | 1 |'))), ['| listed | 1 |']);
  // A lazy line (no blank line before it) keeps the item open, as in CommonMark.
  assert.deepEqual(rowLines(plan(kbPayload, segments('- Item\nlazy line', '    | A | B |\n    | --- | --- |\n    | listed | 1 |'))),
    ['| listed | 1 |']);
  // After a blank line, a bare fence opens a code block: the example table inside it is not a table.
  const example = '```\n| A | B |\n| --- | --- |\n| ex | 1 |\n```';
  for (const before of [segments('- ```\nunindented', example, real), segments('- ```\nunindented\n\n' + example, real)]) {
    assert.deepEqual(rowLines(plan(kbPayload, before)), ['| real-1 | yes |']);
  }
});

// Gemini review of the 1.2.16 round (2026-12-16): a heading or fence is never a lazy continuation, also when indented.
test('a heading or fence indented less than the list item ends the item without a blank line', () => {
  const indented = '    | A | B |\n    | --- | --- |\n    | code | 1 |';
  for (const closing of ['- Item\n # Heading', '- Item\n ```\n fenced\n ```', '1. Item\n  ## Heading']) {
    const result = plan(kbPayload, segments(closing, indented, real));
    assert.deepEqual(rowLines(result), ['| real-1 | yes |'], closing);
    assert.ok(texts(result).includes(indented), closing);
  }
  // At the item's content column it is the item's own heading: the list goes on.
  assert.deepEqual(rowLines(plan(kbPayload, segments('- Item\n  ## Inside', '    | A | B |\n    | --- | --- |\n    | listed | 1 |'))),
    ['| listed | 1 |']);
});

// Backlog after the Gemini re-check of KB 1.2.17: a thematic break or a setext underline ends the item as a heading does.
test('a thematic break or setext underline indented less than the list item ends the item without a blank line', () => {
  const indented = '    | A | B |\n    | --- | --- |\n    | code | 1 |';
  for (const closing of ['- Item\n---', '- Item\n * * *', '1. Item\n  ___', '- Item\nlazy text\n---', '- Item\n-\t-\t-', '* * *']) {
    const result = plan(kbPayload, segments(closing, indented, real));
    assert.deepEqual(rowLines(result), ['| real-1 | yes |'], closing);
    assert.ok(texts(result).includes(indented), closing);
  }
  // At the item's content column it is the item's own, as is a line starting with a tab (four columns); a separator row
  // with a | is never a break.
  for (const inside of ['- Item\n  ---', '- Item\n\t-\t-\t-', '- Item\n  --- | ---']) {
    assert.deepEqual(rowLines(plan(kbPayload, segments(inside, '    | A | B |\n    | --- | --- |\n    | listed | 1 |'))),
      ['| listed | 1 |'], inside);
  }
});

test('BI Knowledge keeps its frozen 1.9.8 worker: same files, and a table still goes whole', () => {
  const files = (folder: string): string[] => readdirSync(folder, { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory() ? (['ui', '__pycache__'].includes(entry.name) ? [] : files(join(folder, entry.name))) : [join(folder, entry.name)]);
  const root = resolve('plugins/bi-knowledge');
  const listing = files(root).map(path => relative(root, path).replaceAll('\\', '/')).sort()
    .map(path => path + '\t' + createHash('sha256').update(readFileSync(join(root, path))).digest('hex')).join('\n');
  // The tracked sources of BI Knowledge 1.9.8 (da73dcd), the built page excluded.
  assert.equal(createHash('sha256').update(listing).digest('hex'), FROZEN_BI_SOURCES, listing);
  const result = plan(biPayload, [{ locator: 'paragraph:1', text: '## Radio specifications\n' + specTable }]);
  assert.deepEqual(parts(result), [{ id: '1.1', text: '## Radio specifications\n' + specTable }]);
  assert.doesNotMatch(result.prompt, /Table row/);
});

const FROZEN_BI_SOURCES = '70bcb70f0895afa7e110b04786174b3699b6003b3cac1438bccbf1d2d1c8b6a1';
