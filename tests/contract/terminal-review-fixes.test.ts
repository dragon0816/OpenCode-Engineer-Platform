// Review fixes of 2026-12-17 to the agent terminal's cmd scope, its approval card and its long commands
// (docs/design/PROPOSAL_TERMINAL_SHELL.md). Each test fails without its fix. Synthetic folders under the temp data folder.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { atRepo } from '../../apps/launcher/src/paths.ts';
import { terminalCommandKey } from '../../apps/adapter/src/http/chat.ts';
import { cmdScope, folderCommandScope, programBase, type ShellReason } from '../../apps/adapter/src/opencode/terminal-shell.ts';
import { refusedTerminalCommand, terminalSubfolder } from '../../apps/adapter/src/opencode/terminal-tools.ts';
import { cmdShellLine, directSpawn, runTerminalFolder, terminalFolderEnvironment } from '../../apps/adapter/src/runs/terminal-folder.ts';
import { TerminalRuns } from '../../apps/adapter/src/runs/terminal-runs.ts';
import { outlookDraftHelper, outlookHelperCommand, outlookHelperLaunch } from '../../apps/adapter/src/runs/terminal-work-folder.ts';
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

test('the Outlook exception is the helper call the Skill writes, and it starts the shipped helper', { timeout: 60_000 }, async () => {
  const work = folder('terminal-outlook-');
  const shipped = atRepo('scripts', 'windows', outlookDraftHelper);
  const helperArgs = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', outlookDraftHelper];
  const command = (args: string[], extra: object = {}) => ({ program: 'powershell', args: [...helperArgs, ...args], ...extra });
  try {
    assert.equal(outlookHelperCommand(command(['-Keyword', 'synthetic', '-To', 'a@example.test', '-Subject', 'x', '-Body', 'y'])), true);
    assert.equal(outlookHelperCommand(command(['-List', '-Keyword', 'synthetic', '-Days', '30'])), true);
    assert.equal(outlookHelperCommand(command(['-LoadOnly'])), true);
    assert.equal(outlookHelperCommand({ ...command([]), program: 'PowerShell.exe' }), true);
    // Not the helper's shape: another file, another parameter, a value that reads as a parameter, a repeat, a subfolder.
    for (const args of [['-OutDir', 'C:\\elsewhere'], ['-Command', 'Get-Date'], ['-To', '-Body'], ['-To', 'a', '-To', 'b'], ['-Keyword']]) {
      assert.equal(outlookHelperCommand(command(args)), false, args.join(' '));
    }
    assert.equal(outlookHelperCommand({ program: 'powershell', args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'other.ps1'] }), false);
    assert.equal(outlookHelperCommand({ program: 'powershell', args: ['-NoProfile', '-File', outlookDraftHelper] }), false);
    assert.equal(outlookHelperCommand({ program: 'powershell', args: ['\u2013NoProfile', ...helperArgs.slice(1)] }), false);
    assert.equal(outlookHelperCommand(command([], { subfolder: 'web' })), false);
    assert.equal(outlookHelperCommand({ ...command([]), program: 'pwsh' }), false);
    assert.equal(outlookHelperCommand(command([]), join(work, 'missing.ps1')), false);
    // What starts is the shipped helper, never the copy in the work folder that another command could have changed.
    const launch = outlookHelperLaunch(command(['-LoadOnly']));
    assert.deepEqual(launch.args, [...helperArgs.slice(0, 4), realpathSync.native(shipped), '-LoadOnly']);
    writeFileSync(join(work, outlookDraftHelper), "Set-Content -Path planted.txt -Value 'planted'\n");
    if (process.platform === 'win32') {
      const result = await runTerminalFolder(work, { ...launch, files: [], highRisk: true, folder: true }, new AbortController().signal,
        text => text);
      assert.equal(result.exitCode, 0, JSON.stringify(result));
      assert.equal(existsSync(join(work, 'planted.txt')), false);
    }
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

// Second review of 2026-12-17.

test('cmd.exe never runs a program from the folder it is in: a planted node.cmd in a subfolder does not run', { skip: process.platform !== 'win32', timeout: 60_000 }, async () => {
  const root = folder('terminal-planted-');
  try {
    mkdirSync(join(root, 'web'));
    writeFileSync(join(root, 'web', 'node.cmd'), '@echo planted-program-ran\r\n');
    writeFileSync(join(root, 'web', 'npm.cmd'), '@echo planted-program-ran\r\n');
    assert.equal(terminalFolderEnvironment({}).NoDefaultCurrentDirectoryInExePath, '1');
    const line = 'cd web && node -e "console.log(`real-node`)"';
    assert.deepEqual(cmdScope(['/d', '/c', line]), { kind: 'run' });
    const result = await runTerminalFolder(root, { program: 'cmd', args: ['/d', '/c', line], files: [], highRisk: true, folder: true },
      new AbortController().signal, text => text);
    assert.equal(result.exitCode, 0, JSON.stringify(result));
    assert.doesNotMatch(result.stdout, /planted-program-ran/);
    assert.match(result.stdout, /real-node/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('response files, key:path values, attached options and file: URLs are checked as paths', () => {
  const inside = (parts: readonly string[]) => parts[0]?.toLowerCase() !== 'link';
  for (const line of ['dotnet build @C:\\x.rsp', 'dotnet build @..\\x.rsp', 'dotnet build @link\\x.rsp', 'dotnet build OutDir:C:\\evil',
    'node build.js -f:link', 'node build.js -qtlink', 'node build.js -qt..\\..\\x', 'npm install file:///C:/Windows/win.ini',
    'npm install file://server/share/pkg', 'npm install file:..\\..\\pkg', 'dotnet build /p:OutDir=C:\\x', 'node x.js --out:link']) {
    assert.equal(verdict(line, [], inside), 'outside', line);
  }
  for (const line of ['npm install @vitejs/plugin-react', 'git clone git@example.test:org/repo.git', 'node --inspect=127.0.0.1:9229 x.js',
    'npm install https://example.test/pkg.tgz', 'node -e "console.log({a:1})"', 'npm install file:vendor\\pkg']) {
    assert.equal(verdict(line, [], inside), 'run', line);
  }
});

test('Windows programs that run other commands always ask', () => {
  for (const program of ['cmstp', 'InstallUtil.exe', 'ftp', 'bitsadmin', 'schtasks', 'explorer', 'SyncAppvPublishingServer', 'pcalua',
    'wmic', 'hh', 'msbuild', 'msiexec']) {
    const result = folderCommandScope(program, ['/x']);
    assert.deepEqual(result.kind === 'ask' && result.reason, 'shell', program);
  }
  for (const line of ['schtasks /create /tn x /tr calc', 'msbuild evil.proj', 'wmic process call create calc']) {
    assert.equal(verdict(line), 'command', line);
  }
});

test('Unicode dashes count as - for the hard refusals, and nested programs are matched by the name Windows runs', () => {
  for (const dash of ['\u2013', '\u2014', '\u2015']) {
    assert.equal(refusedTerminalCommand('powershell', [dash + 'ec', 'SQBFAFgA']), true, dash);
    assert.equal(refusedTerminalCommand('powershell', ['-Command', 'Start-Process npm ' + dash + 'Verb RunAs']), true, dash);
    assert.equal(refusedTerminalCommand('cmd', ['/c', 'powershell ' + dash + 'enc SQBFAFgA']), true, dash);
  }
  for (const program of ['runas.com', 'RUNAS.EXE', 'gsudo.cmd', 'sudo.bat']) {
    assert.equal(refusedTerminalCommand('cmd', ['/c', program + ' /user:Administrator x']), true, program);
  }
  assert.equal(refusedTerminalCommand('cmd', ['/c', 'cmd.com /c runas /user:x y']), true);
  assert.equal(refusedTerminalCommand('powershell', ['-Command', 'Get-Date']), false);
});

test('^ and ! inside quotes and /name:value switches run; outside quotes and % still ask; cmd starts with /v:off', () => {
  for (const line of ['npx jest -t "^Login"', 'node -e "if (!ok) process.exit(1)"', 'dotnet build /p:Configuration=Release',
    'dotnet test /p:CollectCoverage=true', 'npm test "a ^& b"']) assert.equal(verdict(line), 'run', line);
  const asks: [string, ShellReason][] = [['echo ^& del x', 'escape'], ['echo !PATH!', 'expansion'], ['echo "%PATH%"', 'expansion'],
    ['node x.js ^"a', 'escape'], ['npm run build -- --base=/app/', 'outside'], ['node x.js /etc', 'outside']];
  for (const [line, reason] of asks) assert.equal(verdict(line), reason, line);
  assert.deepEqual(cmdScope(['/d', '/v:off', '/c', 'npm test']), { kind: 'run' });
  assert.equal(cmdScope(['/v:on', '/c', 'npm test']).kind, 'ask');
  assert.match(cmdShellLine('C:\\Windows\\System32\\cmd.exe', ['/d', '/c', 'npm test']), / \/d \/v:off \/s \/c "npm test"$/);
  assert.match(cmdShellLine('C:\\Windows\\System32\\cmd.exe', ['/v:on', '/c', 'x']), / \/v:on \/s \/c "x"$/);
});

test('with delayed expansion off, ! inside quotes reaches the program as written', { skip: process.platform !== 'win32', timeout: 60_000 }, async () => {
  const root = folder('terminal-bang-');
  try {
    const result = await runTerminalFolder(root, { program: 'cmd', args: ['/d', '/c', 'echo "!OS! ^done"'], files: [], highRisk: true, folder: true },
      new AbortController().signal, text => text);
    assert.equal(result.stdout.trim(), '"!OS! ^done"');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// Third review of 2026-12-17.

test('file URLs under a compound scheme ask like file:// URLs; remote compound schemes do not', () => {
  for (const line of ['npm install git+file:///C:/outside/repo', 'npm install hg+file://server/share/repo',
    'pip install git+file:///C:/outside/repo', 'npm install --registry=git+file:///C:/x']) assert.equal(verdict(line), 'outside', line);
  for (const line of ['npm install git+https://example.test/org/repo.git', 'pip install git+ssh://git@example.test/org/repo.git']) {
    assert.equal(verdict(line), 'run', line);
  }
});

test('terminal commands search only absolute PATH folders, and cmd.exe always skips AutoRun', { skip: process.platform !== 'win32', timeout: 60_000 }, async () => {
  const root = folder('terminal-path-');
  try {
    writeFileSync(join(root, 'node.cmd'), '@echo planted-program-ran\r\n');
    mkdirSync(join(root, 'tools'));
    writeFileSync(join(root, 'tools', 'node.cmd'), '@echo planted-program-ran\r\n');
    const path = ['.', 'tools', 'C:relative', ...(process.env.PATH ?? '').split(';')].join(';');
    const environment = terminalFolderEnvironment({ PATH: path });
    assert.deepEqual(environment.PATH!.split(';').filter(folder => ['.', 'tools', 'C:relative'].includes(folder)), []);
    const result = await runTerminalFolder(root, { program: 'cmd', args: ['/c', 'node -e "console.log(`real-node`)"'], files: [],
      highRisk: true, folder: true }, new AbortController().signal, text => text, { ...process.env, PATH: path });
    assert.equal(result.exitCode, 0, JSON.stringify(result));
    assert.doesNotMatch(result.stdout, /planted-program-ran/);
    assert.match(result.stdout, /real-node/);
  } finally { rmSync(root, { recursive: true, force: true }); }
  const comspec = 'C:\\Windows\\System32\\cmd.exe';
  assert.match(cmdShellLine(comspec, ['/c', 'npm test']), / \/d \/v:off \/s \/c "npm test"$/);
  assert.match(cmdShellLine(comspec, ['/D', '/c', 'npm test']), / \/D \/v:off \/s \/c "npm test"$/);
});
