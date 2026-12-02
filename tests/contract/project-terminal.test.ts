import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { ProjectLocks } from '../../apps/adapter/src/runs/turn-routing.ts';
import { discoverTerminalShells, ProjectTerminals } from '../../apps/adapter/src/http/project-terminal.ts';
import { allowedModelTool, brokerToolNames, sessionPermissions } from '../../apps/adapter/src/opencode/permissions.ts';
import { terminalTool } from '../../apps/adapter/src/opencode/terminal-tools.ts';

const { commandIssue, commandShell, supportsCommandPaste } = await import(new URL('../../apps/web/src/shell-command.js', import.meta.url).href) as {
  commandIssue: (text: string) => string | undefined;
  commandShell: (language: string) => string | undefined;
  supportsCommandPaste: (shell: string, text: string) => boolean;
};

test('assistant command fences map to the owner terminal shells', () => {
  for (const [shell, languages] of Object.entries({
    powershell: ['powershell', 'PowerShell', 'pwsh', 'ps1', 'shell', 'console'],
    cmd: ['cmd', 'bat'], 'git-bash': ['bash', 'sh'],
  })) {
    for (const language of languages) assert.equal(commandShell(language), shell, language);
  }
  for (const language of ['', 'python', 'zsh', 'shell-session', '__proto__']) {
    assert.equal(commandShell(language), undefined, language);
  }
});

test('assistant command integrity permits ordinary text and rejects all invisible character classes', () => {
  assert.equal(commandIssue("Write-Output 文字\r\n\tWrite-Output '🙂'\nWrite-Output done"), undefined);
  const controls = Array.from({ length: 160 }, (_, code) => code)
    .filter(code => (code < 32 || code >= 127) && ![9, 10, 13].includes(code));
  const format = [0x00ad, 0x061c, 0x200b, 0x200c, 0x200d, 0x200e, 0x200f,
    0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2060, 0x2066, 0x2067, 0x2068, 0x2069, 0xfeff];
  const defaultIgnorable = [0x034f, 0x115f, 0x17b4, 0xfe0f, 0xe0100];
  for (const code of [...controls, ...format, ...defaultIgnorable, 0xd800]) {
    assert.equal(commandIssue('echo ' + String.fromCodePoint(code) + 'text'), 'invisible', code.toString(16));
  }
});

test('assistant command size limit counts UTF-8 bytes', () => {
  assert.equal(commandIssue('a'.repeat(8192)), undefined);
  assert.equal(commandIssue('a'.repeat(8193)), 'too-large');
  assert.equal(commandIssue('🙂'.repeat(2048)), undefined);
  assert.equal(commandIssue('🙂'.repeat(2048) + 'a'), 'too-large');
});

test('shells offer Copy when their editors cannot preserve the displayed block in one paste', () => {
  assert.equal(supportsCommandPaste('cmd', 'echo ready'), true);
  for (const separator of ['\r', '\n', '\r\n', '\t']) {
    const text = `echo one${separator}echo two`;
    assert.equal(supportsCommandPaste('cmd', text), false);
    assert.equal(supportsCommandPaste('powershell', text), true);
    assert.equal(supportsCommandPaste('git-bash', text), !separator.includes('\r'));
  }
});

test('terminal discovers only standard PowerShell, Command Prompt and Git for Windows locations', () => {
  const env = { SystemRoot: 'C:\\Windows', ProgramFiles: 'C:\\Program Files', LOCALAPPDATA: 'C:\\Users\\synthetic\\AppData\\Local',
    PATH: 'C:\\unreviewed', SHELL: 'C:\\unreviewed\\bash.exe' };
  const legacy = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
  const cmd = 'C:\\Windows\\System32\\cmd.exe';
  const pwsh = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe';
  const git = 'C:\\Users\\synthetic\\AppData\\Local\\Programs\\Git\\bin\\bash.exe';
  const files = new Set([legacy, cmd, 'C:\\unreviewed\\bash.exe']);
  assert.deepEqual([...discoverTerminalShells(env, path => files.has(path))], [['powershell', legacy], ['cmd', cmd]]);
  files.add(pwsh).add(git);
  assert.deepEqual([...discoverTerminalShells(env, path => files.has(path))], [['powershell', pwsh], ['cmd', cmd], ['git-bash', git]]);
  assert.deepEqual([...discoverTerminalShells(env, () => false)], []);
});

test('the agent broker and every origin lack an owner terminal tool', () => {
  assert.deepEqual(brokerToolNames.filter(name => /terminal|shell|bash/.test(name)), [terminalTool]);
  for (const origin of ['web', 'channel', 'delegation', 'schedule'] as const) {
    const rules = sessionPermissions({ agentID: 'synthetic', origin, status: true, builder: true, python: true });
    const isolated = sessionPermissions({ agentID: 'synthetic', origin, status: true, builder: true, python: true, terminal: true });
    for (const tool of ['terminal', 'bash', 'oep_terminal', 'oep_terminal_input', 'oep_terminal_output']) {
      assert.equal(allowedModelTool(rules, tool), false, origin + '/' + tool);
      assert.equal(allowedModelTool(isolated, tool), origin === 'web' && tool === terminalTool, origin + '/' + tool);
    }
  }
});


test('an interactive terminal waits for the physical folder writer and can be closed before launch', {
  skip: process.platform !== 'win32',
}, async t => {
  const directory = mkdtempSync(join(process.env.OEP_DATA_DIR!, 'terminal-lock-'));
  const terminals = new ProjectTerminals(directory);
  t.after(async () => { await terminals.close(); rmSync(directory, { recursive: true, force: true }); });
  const locks = new ProjectLocks();
  const signal = new AbortController().signal;
  await locks.acquire('physical-folder', 'apply', signal);
  let launched = false;
  const terminal = terminals.open('synthetic-project', 1, 'owner', { shell: 'powershell', cols: 80, rows: 20 },
    (id, signal, launch, waiting) => locks.run('physical-folder', id, signal, () => {
      launched = true;
      return launch(directory, {});
    }, waiting));
  assert.equal(terminal.waiting, true);
  assert.equal(terminals.list('synthetic-project', 'owner').sessions[0]?.waiting, true);
  assert.equal(launched, false);
  await terminals.closeSession('synthetic-project', 'owner', terminal.id);
  assert.equal(locks.holder('physical-folder'), 'apply');
  locks.release('apply');
  assert.equal(locks.holder('physical-folder'), undefined);
  assert.equal(launched, false);
});
