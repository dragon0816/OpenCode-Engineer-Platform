import assert from 'node:assert/strict';
import { test } from 'node:test';
import { discoverTerminalShells } from '../../apps/adapter/src/http/project-terminal.ts';
import { allowedModelTool, brokerToolNames, sessionPermissions } from '../../apps/adapter/src/opencode/permissions.ts';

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
  assert.ok(!brokerToolNames.some(name => /terminal|shell|bash/.test(name)));
  for (const origin of ['web', 'channel', 'delegation', 'schedule'] as const) {
    const rules = sessionPermissions({ agentID: 'synthetic', origin, status: true, builder: true, python: true });
    for (const tool of ['terminal', 'bash', 'oep_terminal', 'oep_terminal_input', 'oep_terminal_output']) {
      assert.equal(allowedModelTool(rules, tool), false, origin + '/' + tool);
    }
  }
});
