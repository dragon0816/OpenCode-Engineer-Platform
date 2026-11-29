import assert from 'node:assert/strict';
import { test } from 'node:test';
import { win32 } from 'node:path';
import { executableFolder } from '../../apps/web/src/mcp-config.js';
import { validateCustomStdioMcp } from '../../apps/adapter/src/runs/custom-mcp.ts';
import { WebMessageError } from '../../apps/adapter/src/http/errors.ts';

test('MCP editor defaults to the executable folder, including drive roots', () => {
  assert.equal(executableFolder('C:/local tools/server.exe'), 'C:/local tools');
  assert.equal(executableFolder('C:/server.exe'), 'C:/');
  assert.equal(executableFolder('server.exe'), '');
});

test('MCP server validation defaults missing and blank cwd and preserves explicit overrides',
  { skip: process.platform !== 'win32' }, () => {
    const id = '0'.repeat(32);
    const folder = process.cwd();
    const input = { name: 'Synthetic', transport: 'stdio', command: [win32.join(folder, 'synthetic.exe')], environment: [],
      enabled: false, timeouts: { startup: 1000, catalog: 1000, execution: 1000 }, dataScope: '', appliesToProjects: [] };
    assert.equal(validateCustomStdioMcp(id, input, []).cwd, folder);
    assert.equal(validateCustomStdioMcp(id, { ...input, cwd: '' }, []).cwd, folder);
    const override = win32.dirname(folder);
    assert.equal(validateCustomStdioMcp(id, { ...input, cwd: override }, []).cwd, override);
    assert.throws(() => validateCustomStdioMcp(id, { ...input, cwd: 'relative' }, []),
      error => error instanceof WebMessageError && error.detail.code === 'mcp-working-folder');
  });
