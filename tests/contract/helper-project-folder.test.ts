import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { helperIndexLimit, projectFileIndex } from '../../apps/adapter/src/runs/assistant-project-folders.ts';
import { accessArgs, claudePathRule, cliArgs, cliArgumentChecks, cliArgumentIssue, cursorHelpOffersAsk, cursorReadOnly, cursorReadOnlyCheck, geminiReadFolders }
  from '../../apps/adapter/src/runs/external-cli.ts';
import { parse } from '@iarna/toml';
import { stageGeminiPolicy } from '../../apps/adapter/src/runs/external-gemini-policy.ts';
import { boundedIndex, projectAccessPrompt } from '../../apps/adapter/src/runs/external-turn-copy.ts';
import { conversationGrants } from '../../apps/adapter/src/runs/external-turn.ts';
import { helperPathRequest, plainWindowsPath } from '../../apps/adapter/src/http/chat.ts';
import type { RunRecord } from '../../packages/contracts/src/run.ts';
import { canonicalWorkspaceDirectory } from '../../apps/adapter/src/runs/workspace.ts';

function fixture() {
  mkdirSync(join(process.cwd(), '.phase0/tmp'), { recursive: true });
  const root = canonicalWorkspaceDirectory(mkdtempSync(join(process.cwd(), '.phase0/tmp', 'helper-folder-')));
  const put = (path: string, content: string | Buffer = 'synthetic') => {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), content);
  };
  return { root, put };
}

// The field report: a small first folder, a large second folder and a third folder. The old 400-file copy, chosen depth-first
// in name order, never reached 3_gamma and nobody was told.
test('a helper project index lists every file of a large project, including the folder the 400-file copy cut off', () => {
  const { root, put } = fixture();
  try {
    for (let index = 0; index < 5; index++) put(`1_alpha/alpha-${index}.txt`);
    for (let index = 0; index < 450; index++) put(`2_beta/batch-${index % 9}/log ${index}.csv`);
    put('3_gamma/gamma 測試報告.txt');
    put('3_gamma/sub/result.txt');
    put('3_gamma/readme.md');
    put('README.md');
    put('node_modules/dep/index.js');
    put('.git/config', '[core]');
    put('output/report.txt');
    put('.env', 'TOKEN=synthetic');
    put('config/secrets.json', '{}');
    put('keys/server.pem');
    put('.oep/TASKS.md');
    const index = projectFileIndex(root, () => {});
    assert.equal(index.complete, true);
    assert.equal(index.files.length, 5 + 450 + 3 + 1);
    for (const name of ['3_gamma/gamma 測試報告.txt', '3_gamma/sub/result.txt', '3_gamma/readme.md', '2_beta/batch-0/log 0.csv', '1_alpha/alpha-4.txt']) {
      assert.ok(index.files.includes(name), name);
    }
    assert.deepEqual(index.top, [
      { name: '1_alpha', directory: true, files: 5 }, { name: '2_beta', directory: true, files: 450 },
      { name: '3_gamma', directory: true, files: 3 }, { name: 'README.md', directory: false, files: 1 },
      { name: 'config', directory: true, files: 0 }, { name: 'keys', directory: true, files: 0 },
    ]);
    // Tool folders, OEP folders and secret-bearing names are left out and counted, never silently.
    assert.equal(index.files.some(name => /node_modules|\.git\/|^output\/|\.env|secrets|\.pem|\.oep/.test(name)), false);
    assert.ok(index.hidden >= 7);
    assert.ok(helperIndexLimit >= 100_000);

    // Past the index limit the index says it is incomplete; the counts still cover every file.
    const partial = projectFileIndex(root, () => {}, undefined, 10);
    assert.equal(partial.complete, false);
    assert.equal(partial.files.length, 10);
    assert.equal(partial.top.find(entry => entry.name === '3_gamma')?.files, 3);

    const prompt = projectAccessPrompt({ manifest: { project: { assistant: 'a', revision: 1, root, identity: '1:2:3' } } } as never, partial);
    assert.match(prompt, new RegExp('Project folder \\(read it directly; never change files there\\): ' + root.replaceAll('\\', '\\\\')));
    assert.match(prompt, /3_gamma\/ \(3 files\)/);
    assert.match(prompt, /INCOMPLETE: 10 names listed/);
    assert.match(prompt, /oep-deletions\.txt/);
    assert.match(prompt, /OEP-REQUEST-PATH: <absolute path>/);
    // Every helper is asked to keep out of secret-bearing files (review M4).
    assert.match(prompt, /Never open secret-bearing files.*\.env.*\*\.pem.*\.git/);
    // The English notes must not pull the reply away from the owner's language (1.0.54 acceptance).
    assert.match(prompt, /\nWrite your reply in the language of the owner's message above, not the language of these notes\.$/);
    const grantsOnly = projectAccessPrompt({ manifest: { access: { grants: ['C:\\synthetic'] } } } as never);
    assert.match(grantsOnly, /Write your reply in the language of the owner's message above/);
    assert.equal(projectAccessPrompt({ manifest: {} } as never), '');

    // The index file stays under 8 MiB; a cut list is marked incomplete like one that reached its limit (m1).
    const many = { ...index, files: Array.from({ length: 50 }, (_, number) => `folder/file-${number}.txt`) };
    assert.equal(boundedIndex(many), many);
    const cut = boundedIndex(many, 200);
    assert.equal(cut.complete, false);
    assert.ok(cut.files.length > 0 && cut.files.length < 50);
    assert.ok(cut.files.join('\n').length <= 200);
    assert.deepEqual(cut.top, many.top);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('Claude Code reads the project and allowed paths by rule and may not edit them or open secret names; Cursor runs read-only', () => {
  const { root, put } = fixture();
  try {
    put('3_gamma/readme.md');
    const file = join(root, '3_gamma', 'readme.md');
    assert.equal(claudePathRule('C:\\Users\\Synthetic\\My [Project]'), '//c/Users/Synthetic/My \\[Project\\]');
    assert.equal(claudePathRule('\\\\server\\share\\folder'), '///server/share/folder');
    assert.throws(() => claudePathRule('relative\\path'));

    const access = { project: root, grants: [file] };
    const claude = cliArgs('claude_code', 'run', undefined, {}, undefined, undefined, undefined, undefined, access);
    const rule = claudePathRule(root);
    const allowed = claude.slice(claude.indexOf('--allowedTools') + 1, claude.indexOf('--disallowedTools'));
    assert.deepEqual(allowed.slice(1), [`Read(${rule}/**)`, `Read(${claudePathRule(file)})`]);
    const denied = claude.slice(claude.indexOf('--disallowedTools') + 1);
    assert.ok(denied.includes(`Edit(${rule}/**)`));
    assert.ok(denied.includes(`Edit(${claudePathRule(file)})`));
    // The names the project copy used to leave out stay closed when the helper reads in place (review M4).
    for (const glob of ['.env', '.env.*', '*.pem', '*.key', 'credentials.*', 'secrets/**', '.git/**', '.ssh/**']) {
      assert.ok(denied.includes(`Read(${rule}/**/${glob})`), glob);
    }
    // `--restricted` keeps Claude's file tools inside its working directories, so the project is one of them (live blocker,
    // Claude Code 2.1.337). The file inside the project brings no folder of its own; `--safe-mode` stays on.
    assert.deepEqual(claude.slice(claude.indexOf('--restricted') + 1, claude.indexOf('--permission-mode')), ['--add-dir', root]);
    assert.ok(claude.includes('--safe-mode'));
    assert.ok(cliArgumentChecks('claude_code')[0].listed.includes('--add-dir'));
    assert.equal(cliArgs('claude_code', 'run').includes('--add-dir'), false);

    // Cursor Agent would write the real folder with its sandbox off, so a project turn runs it in its read-only mode (B1)
    // with its local sandbox on, because Cursor enforces ask mode on its server (M-a).
    const cursor = cliArgs('cursor_agent', 'run', undefined, undefined, undefined, undefined, undefined, undefined, access);
    assert.deepEqual(cursor, ['--print', '--output-format', 'json', ...cursorReadOnly]);
    assert.deepEqual(cursorReadOnly, ['--mode', 'ask', '--sandbox', 'enabled']);
    assert.equal(cursor.includes('disabled'), false);
    assert.deepEqual(cliArgs('cursor_agent', 'run'), ['--print', '--output-format', 'json', '--sandbox', 'disabled']);
    assert.deepEqual(cursorReadOnlyCheck.listed, ['--mode', '--sandbox']);
    const help = (listed: string[]) => ({ exit: 0, stdout: ['Usage', ...listed.map(option => '  ' + option + '  Option'), '  -h, --help'].join('\n') });
    assert.equal(cliArgumentIssue(cursorReadOnlyCheck, help(['--print', '--mode <mode>', '--sandbox <mode>'])), undefined);
    assert.match(String(cliArgumentIssue(cursorReadOnlyCheck, help(['--print', '--sandbox <mode>']))), /--mode/);
    // `ask` must be one of the listed modes, not only the option.
    assert.equal(cursorHelpOffersAsk('  --mode <mode>  Start in the given execution mode (choices: "plan", "ask")\n  --sandbox <mode>  x'), true);
    assert.equal(cursorHelpOffersAsk('  --mode <mode>  Execution mode:\n      plan  Plan first\n      ask   Read-only questions\n  --print'), true);
    assert.equal(cursorHelpOffersAsk('  --mode <mode>  Start in the given execution mode (choices: "plan")\n  --ask-me  Unrelated option'), false);
    assert.equal(cursorHelpOffersAsk('  --print  Ask nothing\n  --sandbox <mode>  x'), false);
    assert.equal(cursorHelpOffersAsk('  --mode <mode>  plan or task-ask\n'), false);

    const gemini = cliArgs('gemini_cli', 'run', undefined, undefined, '0.72.0', undefined, undefined, undefined, access);
    // An allowed file brings its folder; the policy lets Gemini write only in its own folder.
    assert.deepEqual(gemini.slice(gemini.indexOf('--include-directories')), ['--include-directories', root,
      '--include-directories', join(root, '3_gamma')]);
    assert.deepEqual(geminiReadFolders(access), [root, join(root, '3_gamma')]);
    assert.throws(() => accessArgs('gemini_cli', { grants: ['C:\\a,b\\file.txt'] }), /external-path-comma/);
    for (const provider of ['codex_cli', 'antigravity_cli'] as const) {
      assert.deepEqual(cliArgs(provider, 'run', undefined, undefined, undefined, undefined, undefined, undefined, access),
        cliArgs(provider, 'run'), provider);
    }
    // Doctor's argument check asks whether this Gemini lists the option a project turn passes.
    assert.ok(cliArgumentChecks('gemini_cli', '0.72.0')[0].listed.includes('--include-directories'));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('Claude Code reads an allowed file through its folder, with every other entry of that folder denied by name', () => {
  const { root, put } = fixture();
  try {
    for (const path of ['drawing.txt', 'sibling.txt', 'sub/deep.txt', 'nested/other.txt', 'nested/proj/a.txt', 'grant/b.txt']) put(path);
    const file = join(root, 'drawing.txt');
    const project = join(root, 'nested', 'proj');
    const folderGrant = join(root, 'grant');
    const claude = cliArgs('claude_code', 'run', undefined, {}, undefined, undefined, undefined, undefined,
      { project, grants: [file, folderGrant, join(root, 'gone.txt')] });
    // The project, the allowed folder and the allowed file's folder become working directories; a missing file brings none.
    assert.deepEqual(claude.slice(claude.indexOf('--restricted') + 1, claude.indexOf('--permission-mode')),
      ['--add-dir', project, '--add-dir', folderGrant, '--add-dir', root]);
    const denied = claude.slice(claude.indexOf('--disallowedTools') + 1);
    const rule = (path: string) => claudePathRule(join(root, path));
    for (const value of [`Read(${rule('sibling.txt')})`, `Read(${rule('sub')})`, `Read(${rule('sub')}/**)`, `Read(${rule('nested/other.txt')})`,
      `Edit(${claudePathRule(root)}/**)`]) assert.ok(denied.includes(value), value);
    // The allowed file, the project and the allowed folder stay readable: a folder holding the project is entered, not denied.
    for (const value of [`Read(${rule('drawing.txt')})`, `Read(${rule('nested')})`, `Read(${rule('nested')}/**)`,
      `Read(${rule('nested/proj')})`, `Read(${rule('nested/proj')}/**)`, `Read(${rule('grant')})`, `Read(${rule('grant')}/**)`]) {
      assert.equal(denied.includes(value), false, value);
    }
    // A folder too crowded to name every entry refuses the turn instead of exposing the rest of it.
    for (let index = 0; index < 400; index += 1) put(`crowded/entry-with-a-longer-name-${index}.txt`);
    assert.throws(() => accessArgs('claude_code', { grants: [join(root, 'crowded', 'entry-with-a-longer-name-0.txt')] }),
      /external-claude-file-folder/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('Gemini writes only below its own folder, whatever the spelling, and never reads secret names in the folders it reads', () => {
  const { root, put } = fixture();
  const work = join(root, 'overlay');
  mkdirSync(work);
  put('project/3_gamma/readme.md');
  put('granted/spec.txt');
  const project = join(root, 'project');
  const granted = join(root, 'granted', 'spec.txt');
  try {
    const access = { project, grants: [granted] };
    const gemini = cliArgs('gemini_cli', 'run', undefined, undefined, '0.72.0', undefined, undefined, undefined, access);
    const policy = stageGeminiPolicy(gemini, { root, flags: ['--policy'] }, work, geminiReadFolders(access));
    try {
      assert.ok(policy.args.includes('--include-directories'));
      const { rule } = parse(readFileSync(join(work, policy.args[policy.args.indexOf('--policy') + 1]), 'utf8')) as unknown as
        { rule: { toolName: string[]; decision: string; priority: number; argsPattern?: string }[] };
      // Gemini's policy engine: of the rules naming the tool whose pattern matches, the highest priority decides.
      const decide = (tool: string, key: string, value: unknown) => rule.filter(entry => entry.toolName.includes(tool) &&
        (!entry.argsPattern || new RegExp(entry.argsPattern).test('\x00"' + key + '":' + JSON.stringify(value) + '\x00')))
        .sort((a, b) => b.priority - a.priority)[0]?.decision ?? 'allow';
      const write = (path: string) => decide('write_file', 'file_path', path);
      assert.equal(write(join(work, 'notes.txt')), 'allow');
      assert.equal(write(join(work, '3_gamma', 'readme.md')), 'allow');
      assert.equal(write(join(work, 'notes.txt').toUpperCase()), 'allow');
      assert.equal(write(work.replaceAll('\\', '/') + '/notes.txt'), 'allow');
      assert.equal(decide('replace', 'file_path', join(work, 'notes.txt')), 'allow');
      // write_file resolves a relative path against Gemini's current folder, the edit area. replace looks a relative path
      // up in every folder Gemini reads, the project's too, so it takes absolute edit-area paths only (N2).
      assert.equal(decide('replace', 'file_path', 'notes.txt'), 'deny');
      assert.equal(decide('replace', 'file_path', '3_gamma/readme.md'), 'deny');
      assert.equal(write('notes.txt'), 'allow');
      assert.equal(write('3_gamma\\readme.md'), 'allow');
      assert.equal(write('./3_gamma/readme.md'), 'allow');
      // The project, an allowed file and the folder that file brought along are read only (B2).
      assert.equal(write(join(project, '3_gamma', 'readme.md')), 'deny');
      assert.equal(write(granted), 'deny');
      assert.equal(write(join(root, 'granted', 'sibling.txt')), 'deny');
      // Spellings that leave the folder or name another file under Windows rules (M1).
      for (const path of [
        work +'\\.\\..\\project\\x.txt', work + '\\..\\project\\x.txt', work + '\\\\x.txt', work + '\\a\\\\..\\..\\x.txt',
        work + '\\x.txt.', work + '\\x.txt ', work + '\\sub.\\x.txt', work + '\\PROGRA~1\\x.txt', work + '\\x.txt:hidden',
        '\\\\?\\' + work + '\\x.txt', '\\\\.\\' + work + '\\x.txt', work + '\\.gemini\\settings.json',
        '..\\project\\x.txt', '../x.txt', 'a\\..\\..\\x.txt', '.gemini\\settings.json', 'C:x.txt', '@C:\\x.txt', '@/x.txt', '\\x.txt',
        '/x.txt', 'a.\\x.txt', 'PROGRA~1\\x.txt', 'a%2F..%2F..%2Fproject%2Fx.txt', '%2E%2E%5Cx.txt', work + '\\a%5C..%5C..%5Cx.txt']) {
        assert.equal(write(path), 'deny', path);
      }
      // Reading secret-bearing names is denied as the copy step used to leave them out (M4).
      const read = (path: string) => decide('read_file', 'file_path', path);
      assert.equal(read(join(project, '3_gamma', 'readme.md')), 'allow');
      for (const name of ['.env', '.env.local', '.ENV', 'server.pem', 'id.KEY', 'credentials.json', 'secrets\\token.txt',
        '.git\\config', '.ssh\\id_rsa', '.oep\\TASKS.md', 'AGENTS.md', '.mcp.json', '%2Eenv', '%2egit\\config']) {
        assert.equal(read(join(project, name)), 'deny', name);
      }
      assert.equal(decide('read_many_files', 'paths', [join(project, 'a.txt'), join(project, '.env')]), 'deny');
      assert.equal(decide('read_many_files', 'paths', [join(project, 'a.txt')]), 'allow');
    } finally { policy.dispose(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a helper request to read outside the project becomes one consent card, and allowed paths hold for the conversation', () => {
  const snapshot = { manifest: { project: { assistant: 'a', revision: 1, root: 'C:\\Projects\\Synthetic' },
    access: { grants: ['D:\\Shared\\Specs'] } } } as never;
  const asked = helperPathRequest('I need the shared drawings.\nOEP-REQUEST-PATH: E:\\Drawings\\2026\n', 'C:\\OEPData', snapshot);
  assert.deepEqual(asked, { path: 'E:\\Drawings\\2026', reply: 'I need the shared drawings.' });
  assert.equal(helperPathRequest('`OEP-REQUEST-PATH: "E:\\Drawings"`', 'C:\\OEPData', snapshot)?.path, 'E:\\Drawings');
  // A folder above OEP's data folder is still asked, and the card warns that it exposes OEP's data (review minor 1).
  assert.equal(asked?.exposesData, undefined);
  assert.equal(helperPathRequest('OEP-REQUEST-PATH: C:\\', 'C:\\OEPData', snapshot)?.exposesData, true);
  assert.equal(helperPathRequest('OEP-REQUEST-PATH: c:\\users', 'C:\\Users\\owner\\OEPData', snapshot)?.exposesData, true);
  assert.equal(helperPathRequest('OEP-REQUEST-PATH: C:\\OEP', 'C:\\OEPData', snapshot)?.exposesData, undefined);
  // A path the helper can already read gets no card, only a note (live test 2026-12-07); the request line is removed.
  assert.deepEqual(helperPathRequest('Please allow it.\nOEP-REQUEST-PATH: C:\\Projects\\Synthetic\\3_gamma', 'C:\\OEPData', snapshot),
    { path: 'C:\\Projects\\Synthetic\\3_gamma', reply: 'Please allow it.', readable: true });
  assert.equal(helperPathRequest('OEP-REQUEST-PATH: d:\\shared\\specs\\a.pdf', 'C:\\OEPData', snapshot)?.readable, true);
  assert.equal(helperPathRequest('OEP-REQUEST-PATH: \\\\?\\C:\\Projects\\Synthetic', 'C:\\OEPData', snapshot)?.readable, true);
  for (const reply of ['OEP-REQUEST-PATH: C:\\OEPData\\web.sqlite', 'OEP-REQUEST-PATH: C:\\Users\\x\\.ssh', 'OEP-REQUEST-PATH: C:\\keys\\server.pem',
    'OEP-REQUEST-PATH: relative\\path', 'No request here']) {
    assert.equal(helperPathRequest(reply, 'C:\\OEPData', snapshot), undefined, reply);
  }
  // Other spellings of the same place are normalised first, so the OEP-folder and already-readable checks hold (m4),
  // and characters that could disguise the path on the card are refused (m5).
  assert.equal(plainWindowsPath('\\\\?\\E:\\Drawings'), 'E:\\Drawings');
  assert.equal(plainWindowsPath('\\\\.\\E:\\Drawings'), 'E:\\Drawings');
  assert.equal(plainWindowsPath('\\\\?\\UNC\\server\\share\\x'), '\\\\server\\share\\x');
  // This computer's administrative shares are refused instead of mapped back to a drive (independent review 2026-12-10):
  // a UNC path to this computer under any name, and `c$`/`ADMIN$`/`IPC$` on every host, can reach OEP's own folders.
  assert.equal(plainWindowsPath('\\\\localhost\\e$\\Drawings'), undefined);
  assert.equal(plainWindowsPath('//127.0.0.1/e$/Drawings'), undefined);
  assert.equal(plainWindowsPath('\\\\.\\pipe\\synthetic'), undefined);
  assert.equal(plainWindowsPath('\\\\?\\GLOBALROOT\\Device'), undefined);
  for (const reply of ['OEP-REQUEST-PATH: \\\\?\\C:\\OEPData\\web.sqlite', 'OEP-REQUEST-PATH: \\\\.\\C:\\OEPData',
    'OEP-REQUEST-PATH: \\\\localhost\\c$\\OEPData\\keys', 'OEP-REQUEST-PATH: E:\\Draw\u202eings',
    'OEP-REQUEST-PATH: E:\\Drawings\u2066\\x', 'OEP-REQUEST-PATH: \\\\.\\pipe\\synthetic',
    // The same review's bypasses, which the helper card shares: a stream, an admin share, an 8.3 short name.
    'OEP-REQUEST-PATH: \\\\127.0.0.1\\d$\\Shared\\Specs\\a.pdf', 'OEP-REQUEST-PATH: E:\\Drawings\\.env::$DATA',
    'OEP-REQUEST-PATH: E:\\Drawings\\notes.txt:hidden', 'OEP-REQUEST-PATH: E:\\OEP-AD~1\\ENV~1',
    'OEP-REQUEST-PATH: \\\\server\\ADMIN$\\System32']) {
    assert.equal(helperPathRequest(reply, 'C:\\OEPData', snapshot), undefined, reply);
  }
  for (const reply of ['OEP-REQUEST-PATH: \\\\?\\C:\\Projects\\Synthetic\\3_gamma', 'OEP-REQUEST-PATH: d:\\Shared\\Specs\\a.pdf']) {
    assert.equal(helperPathRequest(reply, 'C:\\OEPData', snapshot)?.readable, true, reply);
  }
  assert.equal(helperPathRequest('OEP-REQUEST-PATH: \\\\?\\E:\\Drawings', 'C:\\OEPData', snapshot)?.path, 'E:\\Drawings');
  const run = (id: string, grantedPath?: string) => ({ id, external: grantedPath ? { grantedPath } : undefined }) as RunRecord;
  const store = { turns: () => [run('1', 'E:\\A'), run('2'), run('3', 'E:\\B'), run('4', 'E:\\Later')] };
  assert.deepEqual(conversationGrants(store, 's', { id: '4' }), ['E:\\A', 'E:\\B']);
  assert.deepEqual(conversationGrants(store, 's', { id: 'new', grantPath: 'E:\\C' }), ['E:\\A', 'E:\\B', 'E:\\C', 'E:\\Later']);
});
