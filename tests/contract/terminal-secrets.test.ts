import assert from 'node:assert/strict';
import { test } from 'node:test';
import { withSecrets } from '../../apps/adapter/src/http/project-terminal.ts';

test('project secrets join the shell environment without replacing system or OEP variables', () => {
  const env = withSecrets({ Path: 'C:\Windows', TEMP: 'C:\Temp' },
    { GITHUB_TOKEN: 'synthetic-token-value', PATH: 'C:\evil', TEMP: 'C:\other', OEP_TERMINAL_SHELL: 'x' });
  assert.equal(env.GITHUB_TOKEN, 'synthetic-token-value');
  assert.equal(env.Path, 'C:\Windows');
  assert.equal(env.PATH, undefined);
  assert.equal(env.TEMP, 'C:\Temp');
  assert.equal(env.OEP_TERMINAL_SHELL, undefined);
});
