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

test('a Markdown spec table becomes one excerpt part per row with its header, heading and position', () => {
  const segments = [
    { locator: 'paragraph:1', text: '# Synthetic widget catalogue' },
    { locator: 'paragraph:2', text: 'The synthetic widgets below are fictional.' },
    { locator: 'paragraph:3', text: '## Radio specifications\n' + specTable },
  ];
  const result = plan(kbPayload, segments);
  assert.deepEqual(rows(result), [
    { id: '3.1', text: 'Table row 1 of 3 (under Radio specifications; paragraph:3)\n| Model | Output power | Band |\n| SW-100 | 5 W | n78 |' },
    { id: '3.2', text: 'Table row 2 of 3 (under Radio specifications; paragraph:3)\n| Model | Output power | Band |\n| SW-200 | 7 W | n79 |' },
    { id: '3.3', text: 'Table row 3 of 3 (under Radio specifications; paragraph:3)\n| Model | Output power | Band |\n| SW-300 | 9 W | n41 |' },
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
