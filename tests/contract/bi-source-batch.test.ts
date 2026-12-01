import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { SourceBatch, sourceFolder, walkSources, type BatchConverter, type PickedRoot } from '../../apps/adapter/src/bi/source-batch.ts';
import { MiB, officeFileLimit, OfficeProjectionError, projectOfficeText } from '../../apps/adapter/src/runs/attachments.ts';
import { pdf, stream } from '../fixtures/knowledge/pdf.ts';
import { syntheticDocx, syntheticPptx } from '../fixtures/knowledge/office.ts';

const windows = process.platform === 'win32';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jZ1cAAAAASUVORK5CYII=', 'base64');

function workspace() {
  const parent = process.env.OEP_DATA_DIR ?? join(process.cwd(), '.phase0');
  mkdirSync(parent, { recursive: true });
  return mkdtempSync(join(parent, 'bsb-'));
}

/** A folder tree with nested Office, PDF, image and HTML files, plus files a folder conversion must skip. */
function syntheticTree(root: string) {
  const tree = join(root, 'tree');
  const outside = join(root, 'outside');
  for (const folder of ['decks', 'decks/q3', 'notes', 'hidden-folder', '.cache']) mkdirSync(join(tree, folder), { recursive: true });
  mkdirSync(outside);
  writeFileSync(join(tree, 'decks', 'overview.pptx'), syntheticPptx([{ lines: ['Synthetic overview'] }]));
  writeFileSync(join(tree, 'decks', 'q3', 'plan.docx'), syntheticDocx(['Synthetic plan paragraph.']));
  writeFileSync(join(tree, 'decks', 'q3', 'old.ppt'), 'legacy synthetic presentation bytes');
  writeFileSync(join(tree, 'notes', 'brief.pdf'), pdf([stream('Synthetic brief.')]));
  writeFileSync(join(tree, 'notes', 'chart.png'), png);
  writeFileSync(join(tree, 'notes', 'page.html'), '<!doctype html><title>Synthetic</title><p>Synthetic page.</p>');
  writeFileSync(join(tree, 'notes', 'tool.exe'), 'synthetic unsupported bytes');
  writeFileSync(join(tree, 'notes', 'empty.txt'), '');
  writeFileSync(join(tree, 'notes', '~$plan.docx'), 'office lock file');
  writeFileSync(join(tree, '.cache', 'cached.md'), 'dot folder');
  writeFileSync(join(tree, 'hidden.txt'), 'hidden by attribute');
  writeFileSync(join(tree, 'system.txt'), 'system by attribute');
  writeFileSync(join(tree, 'hidden-folder', 'inside.md'), 'inside a hidden folder');
  writeFileSync(join(outside, 'secret.md'), 'outside the picked folder');
  if (windows) {
    execFileSync('attrib', ['+h', join(tree, 'hidden.txt')]);
    execFileSync('attrib', ['+s', join(tree, 'system.txt')]);
    execFileSync('attrib', ['+h', join(tree, 'hidden-folder')]);
  }
  // A junction (Windows) or directory link elsewhere that points out of the picked folder.
  symlinkSync(outside, join(tree, 'notes', 'escape'), windows ? 'junction' : 'dir');
  return tree;
}

test('projects PowerPoint slides in show order with notes and image descriptions, and Word paragraphs', async () => {
  const deck = Buffer.from(syntheticPptx([
    { lines: ['Synthetic roadmap', 'Phase one ships in May.'], notes: ['Speaker reminder for phase one.'], image: 'Timeline chart' },
    { lines: ['Synthetic risks'] },
    { lines: [] },
  ], { embedding: true }));
  const text = (await projectOfficeText(deck, 'pptx')).toString('utf8');
  assert.equal(text, [
    'Slide 1\nSynthetic roadmap\nPhase one ships in May.\n[Image: Timeline chart]\nNotes: Speaker reminder for phase one.',
    'Slide 2\nSynthetic risks',
    'Slide 3',
  ].join('\n\n'));
  const word = (await projectOfficeText(Buffer.from(syntheticDocx(['First synthetic paragraph.', 'Second synthetic paragraph.'])), 'docx'))
    .toString('utf8');
  assert.equal(word, 'First synthetic paragraph.\nSecond synthetic paragraph.');
  // External content and non-deck packages are refused.
  await assert.rejects(projectOfficeText(Buffer.from(syntheticPptx([{ lines: ['x'] }], { externalImage: true })), 'pptx'));
  await assert.rejects(projectOfficeText(Buffer.from(syntheticDocx(['x'])), 'pptx'));
});

test('lists a folder tree recursively, skips hidden and system entries and never follows a junction', async () => {
  const tree = syntheticTree(workspace());
  const { entries, truncated } = await walkSources([{ path: tree, kind: 'folder' }], AbortSignal.timeout(60_000));
  assert.equal(truncated, false);
  const listed = Object.fromEntries(entries.map(entry => [entry.rel, entry.skip]));
  assert.deepEqual(Object.keys(listed).filter(rel => listed[rel] === null).sort(), [
    'decks/overview.pptx', 'decks/q3/old.ppt', 'decks/q3/plan.docx',
    'notes/brief.pdf', 'notes/chart.png', 'notes/empty.txt', 'notes/page.html', 'notes/tool.exe',
  ]);
  assert.equal(listed['notes/escape/'], 'link');
  assert.equal(listed['.cache/'], 'hidden');
  assert.equal(listed['notes/~$plan.docx'], 'hidden');
  if (windows) {
    assert.equal(listed['hidden.txt'], 'hidden');
    assert.equal(listed['system.txt'], 'system');
    assert.equal(listed['hidden-folder/'], 'hidden');
  }
  assert.ok(!entries.some(entry => /secret|inside\.md|cached\.md/.test(entry.rel)), 'Skipped folders and links are not entered');
});

test('a pasted folder path accepts Explorer quotes and rejects missing folders and junctions', t => {
  const root = workspace();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const folder = join(root, 'Synthetic source folder');
  const link = join(root, 'Synthetic folder link');
  mkdirSync(folder);
  symlinkSync(folder, link, windows ? 'junction' : 'dir');
  assert.equal(sourceFolder(' "' + folder + '" '), folder);
  assert.throws(() => sourceFolder(link));
  assert.throws(() => sourceFolder(join(root, 'missing')));
  assert.throws(() => sourceFolder('relative'));
});

test('folder conversion reads a large seminar deck by handle and skips oversized embedded media', async t => {
  const root = workspace();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const deck = join(root, 'seminar.pptx');
  writeFileSync(deck, syntheticPptx(Array.from({ length: 525 }, (_, index) => ({
    lines: ['Synthetic slide content ' + String(index + 1)], notes: ['Synthetic presenter note.'], image: 'Synthetic diagram',
  })), { media: true }));
  execFileSync(process.env.OEP_PYTHON || 'python', ['-I', '-B', '-c', [
    'from zipfile import ZipFile, ZIP_DEFLATED, ZIP_STORED',
    'import sys',
    'chunk = bytes(1024 * 1024)',
    'with ZipFile(sys.argv[1], "a") as deck:',
    '    for path, codec, size in (("image1.png", ZIP_STORED, 22), ("video1.mp4", ZIP_DEFLATED, 110)):',
    '        from zipfile import ZipInfo',
    '        entry = ZipInfo("ppt/media/" + path)',
    '        entry.compress_type = codec',
    '        with deck.open(entry, "w") as media:',
    '            for _ in range(size): media.write(chunk)',
  ].join('\n'), deck], { windowsHide: true });
  assert.ok(statSync(deck).size > 20 * MiB);
  writeFileSync(join(root, 'over-limit.pptx'), '');
  truncateSync(join(root, 'over-limit.pptx'), officeFileLimit + 1);
  writeFileSync(join(root, 'broken.pptx'), 'Invalid package');
  writeFileSync(join(root, 'too-much-text.pptx'), syntheticPptx([{ lines: ['x'.repeat(MiB)] }]));
  const runs = new Map<string, { id: string; state: string; issue?: string }>();
  let projected = '';
  const converter: BatchConverter = {
    supported: () => true,
    busy: () => false,
    start: (input, signal) => {
      assert.ok('office' in input);
      const run = { id: input.ref, state: 'converting' };
      runs.set(run.id, run);
      void projectOfficeText(input.office, 'pptx', 60_000, signal).then(bytes => {
        assert.equal(input.ref, 'seminar.pptx');
        projected = bytes.toString('utf8');
        run.state = 'converted';
      }).catch(error => {
        Object.assign(run, { state: 'failed', issue: error instanceof OfficeProjectionError ? error.issue : 'invalid' });
      });
      return run;
    },
    status: id => runs.get(id),
  };
  const batch = new SourceBatch([{ path: root, kind: 'folder' }], converter, AbortSignal.timeout(60_000));
  await batch.done;
  assert.deepEqual(batch.view().items.map(({ name, state, reason, limitMiB }) => [name, state, reason, limitMiB]), [
    ['broken.pptx', 'failed', 'office-invalid', undefined],
    ['over-limit.pptx', 'skipped', 'too-large', 500],
    ['seminar.pptx', 'converted', undefined, undefined],
    ['too-much-text.pptx', 'failed', 'office-limit', undefined],
  ]);
  assert.match(projected, /^Slide 1\nSynthetic slide content 1\n\[Image: Synthetic diagram\]\nNotes: Synthetic presenter note\./);
  assert.match(projected, /\n\nSlide 525\nSynthetic slide content 525\n/);
});

test('converts a picked folder one file at a time and reports every file with a reason', async () => {
  const tree = syntheticTree(workspace());
  const started: string[] = [];
  const states = new Map<string, { id: string; state: string; issue?: string }>();
  const converter: BatchConverter = {
    supported: name => /\.(?:pdf|png|jpe?g|html?|txt|md|markdown|csv|docx|pptx|xlsx)$/i.test(name),
    busy: () => [...states.values()].some(({ state }) => state === 'converting'),
    start: (source) => {
      const { ref } = source;
      assert.ok(('office' in source ? source.office.size : source.bytes.length) > 0);
      assert.ok(!converter.busy(), 'Only one conversion runs at a time');
      started.push(ref);
      const run = { id: 'run-' + started.length, state: 'converting' };
      states.set(run.id, run);
      // The PDF fails like an unreadable document; the others finish.
      setTimeout(() => Object.assign(run, ref.endsWith('.pdf') ? { state: 'failed', issue: 'ocr' } : { state: 'converted' }), 30);
      return { ...run };
    },
    status: id => states.get(id) && { ...states.get(id)! },
  };
  const batch = new SourceBatch([{ path: tree, kind: 'folder' }], converter, AbortSignal.timeout(60_000));
  await batch.done;
  const view = batch.view();
  assert.equal(view.state, 'done');
  assert.deepEqual(started, ['decks/overview.pptx', 'decks/q3/plan.docx', 'notes/brief.pdf', 'notes/chart.png', 'notes/page.html']);
  const result = Object.fromEntries(view.items.map(item => [item.name, [item.state, item.reason ?? '']]));
  assert.deepEqual(result['decks/overview.pptx'], ['converted', '']);
  assert.deepEqual(result['decks/q3/plan.docx'], ['converted', '']);
  assert.deepEqual(result['decks/q3/old.ppt'], ['skipped', 'legacy-format']);
  assert.deepEqual(result['notes/brief.pdf'], ['failed', 'ocr']);
  assert.deepEqual(result['notes/chart.png'], ['converted', '']);
  assert.deepEqual(result['notes/page.html'], ['converted', '']);
  assert.deepEqual(result['notes/tool.exe'], ['skipped', 'unsupported']);
  assert.deepEqual(result['notes/empty.txt'], ['skipped', 'empty']);
  assert.deepEqual(result['notes/escape/'], ['skipped', 'link']);
  assert.deepEqual(result['.cache/'], ['skipped', 'hidden']);
  assert.equal(view.converted, 4);
  assert.equal(view.failed, 1);
  assert.equal(view.skipped, view.items.length - 5);
  assert.equal(view.done, view.total);
  assert.equal(view.current, undefined);
});

test('converts picked files directly and stops when cancelled', async () => {
  const root = workspace();
  const files: PickedRoot[] = ['a.md', 'b.md', 'c.md'].map(name => {
    writeFileSync(join(root, name), 'Synthetic note ' + name);
    return { path: join(root, name), kind: 'file' as const };
  });
  let batch: SourceBatch | undefined;
  const states = new Map<string, { id: string; state: string }>();
  const converter: BatchConverter = {
    supported: () => true,
    busy: () => false,
    start: ({ ref }) => {
      const run = { id: ref, state: 'converting' };
      states.set(ref, run);
      if (ref === 'a.md') setTimeout(() => { run.state = 'converted'; }, 20);
      // The second file stays busy until the owner stops the batch.
      else setTimeout(() => batch!.cancel(), 20);
      return { ...run };
    },
    status: id => states.get(id) && { ...states.get(id)! },
  };
  batch = new SourceBatch(files, converter, AbortSignal.timeout(60_000));
  await batch.done;
  const view = batch.view();
  assert.equal(view.state, 'cancelled');
  assert.deepEqual(view.items.map(item => [item.name, item.state]), [['a.md', 'converted'], ['b.md', 'waiting'], ['c.md', 'waiting']]);
  assert.equal(view.converted, 1);
});
