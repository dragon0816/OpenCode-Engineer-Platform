import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { HttpError } from '../../apps/adapter/src/http/errors.ts';
import { parseTerminalCommand, type TerminalCommand } from '../../apps/adapter/src/opencode/terminal-tools.ts';
import { PythonEnvironments } from '../../apps/adapter/src/runs/python-env.ts';
import { PythonSandbox, terminalOutputLimit } from '../../apps/adapter/src/runs/python-sandbox.ts';
import { terminalGitExecutable, terminalGitSnapshot } from '../../apps/adapter/src/runs/terminal-git.ts';
import { dataDirectory } from './test-data.ts';

function fixture() {
  const root = mkdtempSync(join(dataDirectory(), 'agent-terminal-'));
  const environments = new PythonEnvironments(root);
  const sandbox = new PythonSandbox(root, environments);
  const environment = environments.ensure('main', 'default').id;
  const run = (command: TerminalCommand, inputs = new Map<string, Buffer>(), redact = (value: string) => value,
    options?: Parameters<PythonSandbox['runTerminal']>[6]) =>
    sandbox.runTerminal(environment, command, inputs, AbortSignal.timeout(60_000), () => {}, redact, options);
  return { root, sandbox, environment, run };
}

test('terminal Python preserves literal argv, redacts both streams, and caps both streams', async () => {
  const { run } = fixture();
  const literal = 'literal "quote" & echo chained | anything > redirected.txt \\';
  const echo = await run(parseTerminalCommand({ program: 'python', args: ['-c', 'import sys; print(sys.argv[1:])', literal] })!);
  assert.equal(echo.exitCode, 0, echo.stderr);
  assert.equal(echo.stdout, "['" + literal.replaceAll('\\', '\\\\') + "']\n");
  assert.deepEqual(echo.files, []);

  const marker = 'SYNTHETIC-MARKER-ALDER';
  const args = ['-c', `import sys\ntext = "a" * ${terminalOutputLimit - 4} + "${marker}" + "b" * 12000\nprint(text)\nprint(text, file=sys.stderr)`];
  const result = await run(parseTerminalCommand({ program: 'python', args })!, new Map(), value => value.replaceAll(marker, '[REDACTED]'));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.truncated, true);
  for (const stream of [result.stdout, result.stderr]) {
    assert.equal(stream.length, terminalOutputLimit);
    assert.ok(stream.endsWith('[RED'), stream.slice(-40));
    assert.doesNotMatch(stream, /SYNTHETIC-MARKER/);
  }
});

test('terminal Python blocks network, outside writes and link creation in the Windows job', async () => {
  const { root, run, sandbox, environment } = fixture();
  const outside = join(root, 'outside.txt');
  writeFileSync(outside, 'unchanged');
  const host = createServer(socket => socket.end('unexpected'));
  await new Promise<void>(resolve => host.listen(0, '127.0.0.1', resolve));
  try {
    const source = `import os, socket
from pathlib import Path
try:
    socket.create_connection(('127.0.0.1', ${(host.address() as AddressInfo).port}), timeout=1)
except OSError:
    print('NETWORK BLOCKED')
try:
    Path(${JSON.stringify(outside)}).write_text('changed')
except PermissionError:
    print('OUTSIDE WRITE BLOCKED')
p = Path('output/report.txt')
p.write_text('result')
for link in (os.link, os.symlink):
    try:
        link(p, 'output/alias.txt')
    except PermissionError:
        print('LINK BLOCKED')
Path('test.txt').unlink()`;
    const proposals: unknown[] = [];
    const result = await run(parseTerminalCommand({ program: 'python', args: ['-c', source] })!, new Map([['test.txt', Buffer.from('before')]]),
      undefined, { propose: async (_id, changes) => { proposals.push(...changes); } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, 'NETWORK BLOCKED\nOUTSIDE WRITE BLOCKED\nLINK BLOCKED\nLINK BLOCKED\n');
    assert.equal(readFileSync(outside, 'utf8'), 'unchanged');
    assert.deepEqual(result.files.map(file => file.path), ['report.txt']);
    assert.equal(sandbox.readOutput(environment, result.run, 'report.txt').toString(), 'result');
    assert.deepEqual(proposals, [{ path: 'test.txt', before: '6db7d803e74f1ffa7d8f5adc0bf95b3e15bf4c8373fffadf546227cc6c6742cb', after: null }]);
  } finally { await new Promise<void>(resolve => host.close(() => resolve())); }
});

test('terminal Python refuses dynamic execution, download-and-run and registry imports', async () => {
  const { run } = fixture();
  for (const source of ['eval("print(1)")', 'import urllib.request\nurllib.request.urlopen("https://example.invalid")', 'import winreg']) {
    const result = await run(parseTerminalCommand({ program: 'python', args: ['-c', source] })!);
    assert.equal(result.error, 'terminal-command-refused');
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, '');
  }
});

test('terminal Python stops at its configured wall time limit', async () => {
  const { run } = fixture();
  const command = parseTerminalCommand({ program: 'python', args: ['-c', 'while True:\n    pass'], timeoutSeconds: 5 })!;
  const started = performance.now();
  await assert.rejects(run(command), error => error instanceof HttpError && error.detail.code === 'terminal-timeout');
  assert.ok(performance.now() - started >= 4800 && performance.now() - started < 15_000);
});

test('the pinned native Git executes read-only commands in the AppContainer from a sanitized checkout', async () => {
  const { root, run } = fixture();
  const executable = terminalGitExecutable();
  const project = join(root, 'git');
  mkdirSync(project);
  const git = (args: string[]) => execFileSync(executable, args, { cwd: project, stdio: 'pipe', env: {
    SystemRoot: process.env.SystemRoot, PATH: process.env.SystemRoot, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: 'NUL',
  } });
  git(['init', '--quiet', '--initial-branch=fixture']);
  writeFileSync(join(project, 'test.txt'), 'initial\n');
  git(['add', 'test.txt']);
  git(['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'Synthetic change']);
  writeFileSync(join(project, 'test.txt'), 'changed\n');
  git(['config', 'diff.external', 'unavailable-command']);
  const inputs = new Map(terminalGitSnapshot(project, true, () => {}));
  assert.doesNotMatch(inputs.get('.git/config')!.toString(), /external/);
  for (const [args, output] of [[['status', '--short'], /M test\.txt/], [['log', '--oneline'], /Synthetic change/],
    [['diff', '--', 'test.txt'], /\+changed/], [['show', 'HEAD'], /\+initial/], [['ls-files'], /test\.txt/],
    [['blame', 'HEAD', '--', 'test.txt'], /initial/], [['rev-parse', 'HEAD'], /^[a-f\d]{40}/], [['branch', '--list'], /fixture/]] as const) {
    const command = parseTerminalCommand({ program: 'git', args })!;
    const result = await run(command, inputs, undefined, { git: { executable, args: ['--no-pager', '--literal-pathspecs', '-c', 'core.longpaths=true', ...args] } });
    assert.equal(result.exitCode, 0, `${args.join(' ')}: ${result.stderr}`);
    assert.match(result.stdout, output);
  }
  assert.equal(existsSync(join(project, '.git', 'index.lock')), false);
  assert.equal(readFileSync(join(project, 'test.txt'), 'utf8'), 'changed\n');
});
