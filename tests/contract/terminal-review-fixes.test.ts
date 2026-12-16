// Review fixes of 2026-12-17 to the agent terminal's cmd scope, its approval card and its long commands
// (docs/design/PROPOSAL_TERMINAL_SHELL.md). Each test fails without its fix. Synthetic folders under the temp data folder.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFileSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { atRepo } from '../../apps/launcher/src/paths.ts';
import { terminalCommandKey } from '../../apps/adapter/src/http/chat.ts';
import { cmdScope, folderCommandScope, programBase, type ShellReason } from '../../apps/adapter/src/opencode/terminal-shell.ts';
import { refusedTerminalCommand, terminalSubfolder } from '../../apps/adapter/src/opencode/terminal-tools.ts';
import { cmdShellLine, directSpawn, runTerminalFolder } from '../../apps/adapter/src/runs/terminal-folder.ts';
import { TerminalRuns } from '../../apps/adapter/src/runs/terminal-runs.ts';
import { outlookDraftHelper, outlookHelperCommand } from '../../apps/adapter/src/runs/terminal-work-folder.ts';
import { commandRequestReply, previewText } from '../../apps/adapter/src/telegram/router.ts';

const folder = (prefix: string) => mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), prefix));
const verdict = (line: string, start: string[] = [], inside?: (parts: readonly string[]) => boolean) => {
  const result = cmdScope(['/c', line], start, inside);
  return result.kind === 'run' ? 'run' : result.reason;
};

test('a cd that fails does not move the folder later commands are checked against', () => {
  // cmd.exe runs the command after & or || also when the cd before it failed, in the earlier folder.
  const asks: [string, ShellReason][] = [
    ['cd a\\b\\c & type ..\\..\\secret.txt', 'outside'],
    ['cd a\\b\\c || type ..\\..\\secret.txt', 'outside'],
    ['cd a\\b & dir ..\\..\\x', 'outside'],
    ['pushd a\\b & node ..\\..\\x.js', 'outside'],
    ['npm test || cd web && type ..\\..\\x', 'outside'],
  ];
  for (const [line, reason] of asks) assert.equal(verdict(line), reason, line);
  // While the line has only &&, a later command runs only after its cd worked: the folder is known exactly.
  for (const line of ['cd web && type ..\\package.json', 'mkdir build && cd build && node ..\\script.js',
    'cd web & npm install', 'pushd web && npm ci && popd && type package.json']) assert.equal(verdict(line), 'run', line);
  assert.equal(verdict('cd a\\b\\c & type ..\\..\\secret.txt', ['x', 'y']), 'run');
});

test('commas, semicolons and equals signs separate the arguments of cmd built-ins', () => {
  for (const line of ['type nonexist,C:\\Windows\\System32\\drivers\\etc\\hosts', 'dir x;\\Windows', 'mkdir a,\\Temp\\pwn',
    'cd web=..\\..', 'type a.txt;b.txt', 'where /r web,C:\\ node']) assert.equal(verdict(line), 'unparsed', line);
  // Quoted, they are part of one name.
  assert.equal(verdict('type "a,b.txt"'), 'run');
  assert.equal(verdict('dir "x;y"'), 'run');
  // Programs read their own arguments; npm gets `a,b` as one word.
  assert.equal(verdict('npm run build -- --flag=a,b'), 'run');
});

test('PowerShell and every other shell named directly asks; cmd is read by its line under any spelling', () => {
  for (const program of ['powershell', 'PowerShell.EXE', 'pwsh', 'pwsh.exe', 'bash', 'sh', 'wsl', 'cscript', 'wscript.exe', 'mshta']) {
    const result = folderCommandScope(program, ['-NoProfile', '-File', 'build.ps1']);
    assert.deepEqual(result.kind === 'ask' && result.reason, 'shell', program);
  }
  for (const program of ['cmd', 'CMD.EXE', 'cmd.com', 'Cmd.Exe']) {
    assert.equal(programBase(program), 'cmd');
    const result = folderCommandScope(program, ['/c', 'del /q x']);
    assert.deepEqual(result.kind === 'ask' && result.reason, 'command', program);
    assert.deepEqual(folderCommandScope(program, ['/c', 'npm install']), { kind: 'run' }, program);
    assert.equal(refusedTerminalCommand(program, ['/c', 'runas /user:Administrator cmd']), true, program);
  }
  assert.equal(programBase('C:\\Windows\\System32\\cmd.exe'), 'cmd');
  assert.equal(programBase('C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe'), 'powershell');
  assert.equal(refusedTerminalCommand('PowerShell.EXE', ['-enc', 'SQBFAFgA']), true);
  // Other programs run as before.
  assert.deepEqual(folderCommandScope('node', ['build.js']), { kind: 'run' });
  assert.deepEqual(folderCommandScope('npm.cmd', ['install']), { kind: 'run' });
  // The Outlook helper is the one PowerShell call without a card, and only for Windows PowerShell.
  assert.deepEqual(folderCommandScope('powershell', ['-File', 'x.ps1'], [], undefined, () => true), { kind: 'run' });
  assert.equal(folderCommandScope('pwsh', ['-File', 'x.ps1'], [], undefined, () => true).kind, 'ask');
});

test('the Outlook exception is the shipped helper at its real path with its own arguments only', () => {
  const work = folder('terminal-outlook-');
  const shipped = atRepo('scripts', 'windows', outlookDraftHelper);
  const helperArgs = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', outlookDraftHelper];
  const command = (args: string[], extra: object = {}) => ({ program: 'powershell', args: [...helperArgs, ...args], ...extra });
  try {
    copyFileSync(shipped, join(work, outlookDraftHelper));
    assert.equal(outlookHelperCommand(work, command(['-Keyword', 'synthetic', '-To', 'a@example.test', '-Subject', 'x', '-Body', 'y'])), true);
    assert.equal(outlookHelperCommand(work, command(['-List', '-Keyword', 'synthetic', '-Days', '30'])), true);
    assert.equal(outlookHelperCommand(work, command(['-LoadOnly'])), true);
    assert.equal(outlookHelperCommand(work, { ...command([]), program: 'PowerShell.exe' }), true);
    // Not the helper's shape: another file, another parameter, a value that reads as a parameter, a repeat, a subfolder.
    for (const args of [['-OutDir', 'C:\\elsewhere'], ['-Command', 'Get-Date'], ['-To', '-Body'], ['-To', 'a', '-To', 'b'], ['-Keyword']]) {
      assert.equal(outlookHelperCommand(work, command(args)), false, args.join(' '));
    }
    assert.equal(outlookHelperCommand(work, { program: 'powershell', args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'other.ps1'] }), false);
    assert.equal(outlookHelperCommand(work, { program: 'powershell', args: ['-NoProfile', '-File', outlookDraftHelper] }), false);
    assert.equal(outlookHelperCommand(work, command([], { subfolder: 'web' })), false);
    assert.equal(outlookHelperCommand(work, { ...command([]), program: 'pwsh' }), false);
    // The assistant can write to the folder: changed bytes or a second name of the file are not the helper.
    writeFileSync(join(work, outlookDraftHelper), readFileSync(shipped, 'utf8') + '\n# changed\n');
    assert.equal(outlookHelperCommand(work, command([])), false);
    copyFileSync(shipped, join(work, outlookDraftHelper));
    linkSync(join(work, outlookDraftHelper), join(work, 'second-name.ps1'));
    assert.equal(outlookHelperCommand(work, command([])), false);
  } finally { rmSync(work, { recursive: true, force: true }); }
});

test('a program argument is checked on the real folder, and attached option values are read', () => {
  // `link` is a junction inside the project that leads out of it.
  const inside = (parts: readonly string[]) => parts[0]?.toLowerCase() !== 'link';
  for (const line of ['node link\\evil.js', 'node link', 'git -Clink status', 'npm install --prefix=link']) {
    assert.equal(verdict(line, [], inside), 'outside', line);
  }
  for (const line of ['git -CC:\\Windows status', 'git -C..\\.. status', 'node build.js -oC:\\out', 'npm install --prefix:C:\\x',
    'dotnet build -p:OutDir=C:\\x', 'python -m pip install -t..\\..\\site']) assert.equal(verdict(line), 'outside', line);
  // Code, versions, URLs and options are no paths.
  for (const line of ['node -e "console.log({a:1})"', 'npm install --save-dev', 'dotnet build -p:Configuration=Release',
    'npm install --registry=https://example.test/', 'py -3.12 build.py', 'node src\\index.js', 'git -C web status']) {
    assert.equal(verdict(line, [], inside), 'run', line);
  }
});

test('device names are refused with any extension', () => {
  for (const name of ['CON.tar.gz', 'nul.txt.bak', 'com1.a.b', 'LPT1.x.y']) {
    assert.equal(terminalSubfolder(name), undefined, name);
    assert.equal(verdict('cd ' + name), 'outside', name);
  }
  assert.equal(terminalSubfolder('console.app'), 'console.app');
});

test('output of a running command is redacted again as one text, and its tail stays well formed', async () => {
  const secret = 'synthetic-secret-value-0123456789';
  const runs = new TerminalRuns(text => text.replaceAll(secret, '[redacted]'));
  let finish!: (value: unknown) => void;
  const running = await runs.call('split', (_signal, onOutput) => {
    // The reader redacts each chunk; this secret is split over two chunks, so neither chunk holds it whole.
    onOutput('stdout', 'token: ' + secret.slice(0, 15));
    onOutput('stdout', secret.slice(15) + '\n');
    onOutput('stderr', 'a'.repeat(10) + '\u{1F600}' + 'b'.repeat(3_999));
    return new Promise(resolve => { finish = resolve; });
  }, 10, new AbortController().signal) as { stdout: string; stderr: string };
  assert.equal(running.stdout, 'token: [redacted]\n');
  assert.equal(running.stderr.isWellFormed(), true);
  assert.equal(running.stderr.length, 4_000);
  finish(undefined);
});

test('a turn ends only after its stopped commands have ended', async () => {
  const runs = new TerminalRuns();
  let ended = false;
  void runs.call('slow', signal => new Promise(resolve => signal.addEventListener('abort', () => setTimeout(() => {
    ended = true;
    resolve(undefined);
  }, 80))), 5, new AbortController().signal);
  await new Promise(resolve => setTimeout(resolve, 20));
  await runs.closed();
  assert.equal(ended, true);
});

test('the Telegram question shows the end of a long command, the folder and the reason within 4,096 characters', () => {
  const command = 'cmd /c echo ' + 'x'.repeat(6_000) + ' & del /s /q synthetic-tail';
  const request = { command, folder: 'C:\\synthetic\\' + 'f'.repeat(900), reason: 'command' as const, segment: 'del /s /q synthetic-tail' };
  for (const reply of ['', 'r'.repeat(5_000)]) {
    for (const locale of ['en', 'zh-TW'] as const) {
      const answer = commandRequestReply(locale, 'Main', 'run', request, reply);
      const text = typeof answer === 'string' ? answer : answer.text;
      assert.ok(text.length <= 4_096, String(text.length));
      assert.match(text, /del \/s \/q synthetic-tail\n/);
      assert.match(text, locale === 'en' ? /\nFolder: C:\\synthetic/ : /\n資料夾：C:\\synthetic/);
      assert.match(text, locale === 'en' ? /\nWhy: .+: del \/s \/q synthetic-tail\nAllow it once\?$/ : /\n原因：.+\n是否允許執行一次？$/);
    }
  }
  assert.equal(previewText('short', 10), 'short');
  assert.equal(previewText('0123456789abcdef', 9), '012 … def');
});

test('an answer binds to the bound folder too', () => {
  const command = { program: 'cmd', args: ['/c', 'del x'] };
  assert.notEqual(terminalCommandKey(command, 'C:\\synthetic\\one'), terminalCommandKey(command, 'C:\\synthetic\\two'));
  assert.equal(terminalCommandKey(command, 'C:\\synthetic\\one'), terminalCommandKey({ ...command, program: 'CMD.EXE' }, 'C:\\Synthetic\\One'));
});

test('a command starts in the real folder that was checked, not through the name it was given', { timeout: 60_000 }, async () => {
  const root = folder('terminal-real-cwd-');
  try {
    mkdirSync(join(root, 'web'));
    symlinkSync(join(root, 'web'), join(root, 'alias'), process.platform === 'win32' ? 'junction' : 'dir');
    const result = await runTerminalFolder(root, { program: 'node', args: ['-e', 'process.stdout.write(process.cwd())'], files: [],
      highRisk: true, folder: true, subfolder: 'alias' }, new AbortController().signal, text => text);
    assert.equal(result.exitCode, 0, JSON.stringify(result));
    assert.equal(result.stdout.toLowerCase(), realpathSync.native(join(root, 'web')).toLowerCase());
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('without a Job wrapper, cmd.exe gets the command line OEP built, not one quoted again', { skip: process.platform !== 'win32' }, async () => {
  const comspec = process.env.ComSpec ?? 'C:\\Windows\\System32\\cmd.exe';
  const args = ['/d', '/c', 'echo first-part & echo "second part"'];
  const line = cmdShellLine(comspec, args);
  const direct = directSpawn(comspec, args, line, true);
  assert.deepEqual(direct.options, { windowsVerbatimArguments: true });
  assert.deepEqual(directSpawn('node', ['-e', 'x y'], 'ignored', false), { file: 'node', args: ['-e', 'x y'], options: {} });
  const output = await new Promise<string>((resolve, reject) => {
    const child = spawn(direct.file, direct.args, { ...direct.options, windowsHide: true });
    let text = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { text += chunk; });
    child.once('error', reject);
    child.once('close', () => resolve(text));
  });
  assert.deepEqual(output.split(/\r?\n/).map(part => part.trim()).filter(Boolean), ['first-part', '"second part"']);
});
