import assert from 'node:assert/strict';
import { test } from 'node:test';
import { grantsTerminal } from '../../apps/adapter/src/http/chat.ts';
import { confirmationLifetime } from '../../apps/adapter/src/opencode/confirmation-codes.ts';
import { officeToolNames } from '../../apps/adapter/src/opencode/office-tools.ts';
import { allowedModelTool, builderToolNames, pythonTool, sessionPermissions } from '../../apps/adapter/src/opencode/permissions.ts';
import { parseTerminalCommand, readOnlyGit, TerminalApprovals, terminalFingerprint, terminalTool } from '../../apps/adapter/src/opencode/terminal-tools.ts';

test('terminal accepts only bounded argv for allowed Python and read-only Git commands', () => {
  const literal = ['-c', 'import sys; print(sys.argv[1:])', '|', '&', '>', 'quote" and slash\\', ''];
  assert.deepEqual(parseTerminalCommand({ program: 'python', args: literal })?.args, literal);
  assert.equal(parseTerminalCommand({ program: 'python', args: literal })?.highRisk, false);
  assert.equal(parseTerminalCommand({ program: 'python', args: ['-c', 'from pathlib import Path; Path("sample.txt").unlink()'] })?.highRisk, true);
  assert.equal(parseTerminalCommand({ program: 'python', args: ['-c', 'print(2)'], cwd: 'owner' }), undefined);
  for (const program of ['pwsh', 'cmd.exe', 'npm', 'python.exe', 'C:/python.exe']) {
    assert.equal(parseTerminalCommand({ program, args: literal }), undefined, program);
  }
  for (const args of [['-m', 'pip'], ['-i'], ['-c', ''], ['../outside.py'], ['C:/outside.py'], ['-c', 'print(2)', '\0']]) {
    assert.equal(parseTerminalCommand({ program: 'python', args }), undefined, JSON.stringify(args));
  }
  for (const args of [['status'], ['log', '--oneline'], ['diff', '--', 'file.txt'], ['show', 'HEAD'], ['ls-files'],
    ['blame', '--', 'file.txt'], ['rev-parse', '--verify', 'HEAD'], ['branch', '--list']]) assert.equal(readOnlyGit(args), true, args.join(' '));
  for (const args of [['fetch'], ['push'], ['branch', 'write-ref'], ['branch', '--list', '--delete'], ['checkout'], ['reset'],
    ['update-ref'], ['-c', 'core.fsmonitor=unsafe', 'status'], ['diff', '--ext-diff'], ['diff', '--output=changed.txt'],
    ['status', '--porcelain=v2 & git clean'], ['log', '--', '../outside'], ['blame', '--contents=-', 'file.txt'], ['show', '--textconv']]) {
    assert.equal(readOnlyGit(args), false, args.join(' '));
  }
});

test('terminal confirmation is single-use and bound to owner, later turn, command and file versions', () => {
  let now = 1_000;
  const approvals = new TerminalApprovals(() => now);
  const initial = { owner: 'paired-owner', conversation: 'chat', id: 'request', createdAt: 500, text: 'run it' };
  const command = parseTerminalCommand({ program: 'python', args: ['script.py', 'original'] })!;
  const inputs = new Map([['script.py', Buffer.from('print("original")')]]);
  const digest = terminalFingerprint(command, 4, inputs);
  const altered = terminalFingerprint({ ...command, args: ['script.py', 'different'] }, 4, inputs);
  approvals.request(initial, digest, 'python script.py original');
  const card = approvals.card(initial.owner, initial.conversation)!;
  assert.match(card.code, /^[A-Z0-9]{6}$/);
  assert.equal(card.expires, now + confirmationLifetime);
  const owner = { ...initial, id: 'next-turn', createdAt: now + 1, text: '確認執行 ' + card.code };
  assert.equal(approvals.card('other-pairing', owner.conversation), undefined);
  assert.equal(approvals.consume({ ...owner, text: 'Confirm run 000000' }, digest, '000000'), false);
  assert.equal(approvals.consume({ ...owner, text: 'Quoted: 確認執行 ' + card.code }, digest, card.code), false);
  assert.equal(approvals.consume({ ...owner, owner: 'other-pairing' }, digest, card.code), false);
  assert.equal(approvals.consume({ ...owner, conversation: 'other-chat' }, digest, card.code), false);
  assert.equal(approvals.consume({ ...owner, id: initial.id }, digest, card.code), false);
  assert.equal(approvals.consume({ ...owner, createdAt: now }, digest, card.code), false);
  assert.equal(approvals.consume(owner, altered, card.code), false);
  assert.equal(approvals.consume(owner, terminalFingerprint(command, 5, inputs), card.code), false);
  assert.equal(approvals.consume(owner, terminalFingerprint(command, 4, new Map()), card.code), false);
  assert.equal(approvals.consume(owner, digest, card.code), true);
  assert.equal(approvals.consume(owner, digest, card.code), false);
  approvals.request(initial, digest, 'python script.py original');
  const expiring = approvals.card(initial.owner, initial.conversation)!;
  now = expiring.expires;
  assert.equal(approvals.consume({ ...owner, createdAt: now, text: 'Confirm run ' + expiring.code }, digest, expiring.code), false);
});

test('terminal is available only to paired interactive Main and project turns', () => {
  const paired = { origin: 'web', task: false, delegated: false, paired: true, available: true, projectBound: false, agent: 'main' } as const;
  for (const [context, allowed] of [[paired, true], [{ ...paired, agent: 'project', projectBound: true }, true],
    [{ ...paired, agent: 'specialist' }, false], [{ ...paired, agent: 'bi', projectBound: true }, false],
    [{ ...paired, origin: 'channel' }, false], [{ ...paired, origin: 'delegation', delegated: true }, false],
    [{ ...paired, origin: 'schedule' }, false], [{ ...paired, task: true }, false], [{ ...paired, paired: false }, false],
    [{ ...paired, available: false }, false]] as const) {
    const scope = sessionPermissions({ agentID: context.agent, origin: context.origin, terminal: grantsTerminal(context) });
    assert.equal(allowedModelTool(scope, terminalTool), allowed, JSON.stringify(context));
  }
  for (const origin of ['channel', 'delegation', 'schedule'] as const) {
    const scope = sessionPermissions({ origin, agentID: 'main', terminal: true, office: true, builder: true, python: true });
    for (const tool of [terminalTool, ...officeToolNames, ...builderToolNames]) {
      assert.equal(allowedModelTool(scope, tool), false, origin + '/' + tool);
    }
    assert.equal(allowedModelTool(scope, pythonTool), origin === 'channel', origin + '/' + pythonTool);
  }
});
