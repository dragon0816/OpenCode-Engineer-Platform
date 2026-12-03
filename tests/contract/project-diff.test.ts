import assert from 'node:assert/strict';
import { test } from 'node:test';
import { diffSide } from '../../apps/adapter/src/runs/project-file-git.ts';

type Row = { kind: string; text: string; old?: number; next?: number; noNewline?: boolean;
  parts?: { marked: boolean; text: string }[] };
type Diff = { added: number; removed: number; groups: { collapsed?: boolean; rows: Row[] }[]; note?: string };
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => null } });
const { projectDiffHunks } = await import(new URL('../../apps/web/src/project-diff.js', import.meta.url).href) as {
  projectDiffHunks(before: string | null, after: string | null): Diff | undefined;
};

test('unified hunks retain line numbers, collapse context and mark only changed words', () => {
  const context = Array.from({ length: 12 }, (_, i) => 'context ' + i + '\n').join('');
  const diff = projectDiffHunks('return old_value\n' + context + 'print(old_value)\n',
    'return new_value\n' + context + 'print(new_value)\n')!;
  assert.deepEqual([diff.added, diff.removed], [2, 2]);
  const collapsed = diff.groups.find(group => group.collapsed)!;
  assert.equal(collapsed.rows.length, 6);
  assert.equal(collapsed.rows[0].old, 5);
  const rows = diff.groups.flatMap(group => group.rows);
  assert.deepEqual(rows[0].parts, [{ marked: false, text: 'return ' }, { marked: true, text: 'old_value' }]);
  assert.deepEqual(rows[1].parts, [{ marked: false, text: 'return ' }, { marked: true, text: 'new_value' }]);
  assert.equal(rows.at(-1)?.next, 14);
});

test('added and deleted files show every line, including blank lines and a missing final newline', () => {
  const content = 'first\r\n\r\nlast';
  for (const kind of ['added', 'removed'] as const) {
    const diff = kind === 'added' ? projectDiffHunks('', content)! : projectDiffHunks(content, '')!;
    assert.equal(diff[kind], 3);
    assert.equal(diff.groups.length, 1);
    assert.deepEqual(diff.groups[0].rows.map(row => [row.kind, row.text, row.old ?? row.next, row.noNewline]),
      [[kind, 'first', 1, false], [kind, '', 2, false], [kind, 'last', 3, true]]);
  }
  const eol = projectDiffHunks('same', 'same\n')!;
  assert.deepEqual([eol.added, eol.removed], [1, 1]);
  assert.equal(projectDiffHunks('', 'once\n'.repeat(8001)), undefined);
});

test('an absent side and a line-ending-only edit have distinct notes', () => {
  assert.equal(projectDiffHunks(null, '')?.note, 'absentBefore');
  assert.equal(projectDiffHunks('', null)?.note, 'absentAfter');
  assert.equal(projectDiffHunks('', '')?.note, 'unchanged');
  assert.equal(projectDiffHunks('first\r\nsecond\r\n', 'first\nsecond\n')?.note, 'lineEndings');
  assert.equal(projectDiffHunks('same', 'same\n')?.note, undefined);
  assert.equal(projectDiffHunks(null, 'new file\n')?.note, undefined);
});

test('a text encoding error is distinct from binary bytes', () => {
  assert.deepEqual(diffSide(Buffer.from('Café\n', 'latin1')), { kind: 'encoding' });
  assert.deepEqual(diffSide(Buffer.from([0xff, 0xfe, 0x41, 0])), { kind: 'encoding' });
  assert.deepEqual(diffSide(Buffer.from([0, 0xff, 0x7f])), { kind: 'binary' });
});
