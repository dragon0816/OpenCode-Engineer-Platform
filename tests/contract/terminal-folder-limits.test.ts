// Owner decisions of 2026-12-16 for the agent terminal (docs/design/PROPOSAL_TERMINAL_SHELL.md): a subfolder of the bound
// project as the working folder, a 300 s cap for folder commands, and the output so far with guidance after a timeout or
// a failure.
// Synthetic folders under a temp directory only.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { HttpError } from '../../apps/adapter/src/http/errors.ts';
import { parseTerminalCommand, terminalLimits, terminalSubfolder, terminalToolDefinition }
  from '../../apps/adapter/src/opencode/terminal-tools.ts';
import { insideProjectFolder, resolveTerminalSubfolder, runTerminalFolder, terminalClock, terminalFailedNote, terminalStoppedNote }
  from '../../apps/adapter/src/runs/terminal-folder.ts';

const folder = (prefix: string) => realpathSync.native(mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), prefix)));
const errorCode = (run: () => unknown) => {
  try { run(); } catch (error) { return error instanceof HttpError ? error.detail.code : String(error); }
  return 'none';
};

test('subfolder: a plain relative folder of the project; every escape spelling is refused before use', () => {
  for (const [value, expected] of [['web', 'web'], ['web/app', 'web/app'], ['web\\app', 'web/app'], ['web/', 'web'],
    ['my app/src', 'my app/src'], ['.vite', '.vite'], ['a.b', 'a.b']] as const) {
    assert.equal(terminalSubfolder(value), expected, value);
  }
  for (const value of ['', '..', '../web', 'web/../..', 'web/..', './web', 'web/./app', 'C:\\web', 'C:web', 'c:', '\\web', '/web',
    '\\\\server\\share', '\\\\?\\C:\\web', '//server/share', 'web:stream', 'web/file.txt:$DATA', 'CON', 'nul', 'web/aux.txt',
    'COM1', 'lpt9.log', 'web.', 'web ', ' web', 'web/*', 'web?', 'a<b', 'a|b', 'a"b', 'web\u0000', 'web\u202e', 'web\u200f',
    'a/'.repeat(17) + 'a', 'x'.repeat(241), 7, null]) {
    assert.equal(terminalSubfolder(value), undefined, JSON.stringify(value));
  }
  // Folder commands only; the sandbox copy keeps one folder and its 75 s chat cap.
  assert.equal(parseTerminalCommand({ program: 'npm', args: ['install'], cwd: 'folder', subfolder: 'web' })?.subfolder, 'web');
  assert.equal(parseTerminalCommand({ program: 'npm', args: ['install'], cwd: 'folder', subfolder: '..\\other' }), undefined);
  assert.equal(parseTerminalCommand({ program: 'npm', args: ['install'], cwd: 'folder' })?.subfolder, undefined);
  assert.equal(parseTerminalCommand({ program: 'python', args: ['--version'], subfolder: 'web' }), undefined);
  assert.equal(terminalToolDefinition.properties.subfolder.type, 'string');
});

test('timeoutSeconds: 5 to 300 for folder commands, the sandbox copy stays at 75, and the description says so', () => {
  assert.deepEqual(terminalLimits, { minSeconds: 5, maxSeconds: 300, defaultSeconds: 75, sandboxSeconds: 75 });
  for (const [seconds, ok] of [[4, false], [5, true], [75, true], [76, true], [300, true], [301, false], [90.5, false]] as const) {
    assert.equal(Boolean(parseTerminalCommand({ program: 'npm', args: ['ci'], cwd: 'folder', timeoutSeconds: seconds })), ok, String(seconds));
  }
  assert.ok(parseTerminalCommand({ program: 'python', args: ['--version'], timeoutSeconds: 75 }));
  assert.equal(parseTerminalCommand({ program: 'python', args: ['--version'], timeoutSeconds: 76 }), undefined);
  assert.equal(terminalToolDefinition.properties.timeoutSeconds.maximum, 300);
  for (const phrase of ['subfolder', '5-300', 'same arguments', 'approval card', 'do not combine deleting files']) {
    assert.ok(terminalToolDefinition.description.includes(phrase), phrase);
  }
});

test('subfolder at use: it must exist, be a folder and stay inside the project after links and junctions', () => {
  const root = folder('terminal-subfolder-');
  const outside = folder('terminal-outside-');
  try {
    mkdirSync(join(root, 'web', 'src'), { recursive: true });
    writeFileSync(join(root, 'notes.txt'), 'synthetic');
    assert.equal(resolveTerminalSubfolder(root, undefined), root);
    // The real folder that was checked is returned, so the command starts there (review fix 2026-12-17).
    assert.equal(resolveTerminalSubfolder(root, 'web/src'), realpathSync.native(join(root, 'web', 'src')));
    assert.equal(errorCode(() => resolveTerminalSubfolder(root, 'missing')), 'terminal-subfolder-missing');
    assert.equal(errorCode(() => resolveTerminalSubfolder(root, 'notes.txt')), 'terminal-subfolder-missing');
    assert.equal(errorCode(() => resolveTerminalSubfolder(root, '../x')), 'terminal-subfolder-invalid');
    assert.equal(errorCode(() => resolveTerminalSubfolder(root, 'web\\src')), 'terminal-subfolder-invalid');
    // A junction (Windows) or symbolic link that leaves the project is refused; one that stays inside is fine.
    const kind = process.platform === 'win32' ? 'junction' : 'dir';
    symlinkSync(outside, join(root, 'escape'), kind);
    symlinkSync(join(root, 'web'), join(root, 'alias'), kind);
    assert.equal(errorCode(() => resolveTerminalSubfolder(root, 'escape')), 'terminal-subfolder-missing');
    assert.equal(resolveTerminalSubfolder(root, 'alias/src'), realpathSync.native(join(root, 'web', 'src')));
    const inside = insideProjectFolder(root);
    assert.equal(inside(['web']), true);
    assert.equal(inside(['web', 'not-yet']), true);
    assert.equal(inside(['escape']), false);
    assert.equal(inside(['escape', 'not-yet']), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

const node = (script: string) => ({ program: 'node', args: ['-e', script], files: [], highRisk: true, folder: true });

test('a folder command may run past the old 75 s cap, in a subfolder, and is ended at its own limit', { timeout: 60_000 }, async () => {
  const root = folder('terminal-cap-');
  const second = terminalClock.secondMs;
  try {
    mkdirSync(join(root, 'web'));
    // One "second" is 10 ms here: a command of 0.9 s is a 90 s command, past the old cap of 75 and inside the new one.
    terminalClock.secondMs = 10;
    const long = await runTerminalFolder(root, { ...node('setTimeout(() => console.log(process.cwd()), 900)'), timeoutSeconds: 300,
      subfolder: 'web' }, new AbortController().signal, text => text);
    assert.equal(long.exitCode, 0, JSON.stringify(long));
    assert.equal(long.isError, undefined);
    assert.equal(realpathSync.native(long.stdout.trim()), join(root, 'web'));
    // The same command with a 60 s limit is ended at 60, and what it printed before is returned with guidance.
    const ended = await runTerminalFolder(root, { ...node('console.log("partial-output"); setTimeout(() => {}, 5000)'), timeoutSeconds: 60 },
      new AbortController().signal, text => text.replace('partial', 'PART'));
    assert.equal(ended.error, 'terminal-timeout');
    assert.equal(ended.stopped, true);
    assert.match(ended.stdout, /PART-output/);
    assert.equal(ended.note, terminalStoppedNote);
    for (const phrase of [/partly changed files/, /check the folder/, /same command once more/, /cache/, /deleting files with installing/]) {
      assert.match(terminalStoppedNote, phrase);
    }
    // A failure returns its output and the short guidance too.
    const failed = await runTerminalFolder(root, node('console.error("synthetic-failure"); process.exit(3)'), new AbortController().signal, text => text);
    assert.equal(failed.exitCode, 3);
    assert.equal(failed.isError, true);
    assert.match(failed.stderr, /synthetic-failure/);
    assert.equal(failed.note, terminalFailedNote);
    // A subfolder that left the project fails before anything starts.
    await assert.rejects(runTerminalFolder(root, { ...node('1'), subfolder: 'missing' }, new AbortController().signal, text => text),
      (error: unknown) => error instanceof HttpError && error.detail.code === 'terminal-subfolder-missing');
  } finally {
    terminalClock.secondMs = second;
    rmSync(root, { recursive: true, force: true });
  }
});
