import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { assistantMcpPaused, validateCustomStdioMcp } from '../../apps/adapter/src/runs/custom-mcp.ts';
import { adoptUntrustedLocalMcp } from '../../apps/adapter/src/runs/mcp-trust.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';

test('local MCP servers saved without trust by older builds are trusted at startup; changed ones stay paused', () => {
  mkdirSync(join(process.cwd(), '.phase0/tmp'), { recursive: true });
  const root = mkdtempSync(join(process.cwd(), '.phase0/tmp', 'mcp-adopt-'));
  const store = new WebStore(join(root, 'web.sqlite'));
  try {
    const local = (index: number, executable: string) => validateCustomStdioMcp(String(index).repeat(32), {
      name: 'Synthetic local ' + index, transport: 'stdio', enabled: true, command: [executable], cwd: root, environment: [],
      timeouts: { startup: 5000, catalog: 5000, execution: 5000 }, dataScope: 'Synthetic', deniedTools: [], appliesToProjects: ['default'],
    }, ['default']);
    const fingerprint = { sha256: 'a'.repeat(64), signer: null, thumbprint: null, signatureStatus: 'NotSigned' };
    store.saveCustomMcp(local(1, 'C:/Synthetic/readable.exe'));
    store.saveCustomMcp(local(2, 'C:/Synthetic/missing.exe'));
    store.saveCustomMcp({ ...local(3, 'C:/Synthetic/changed.exe'), trust: { ...fingerprint, changed: true } });
    const read = (path: string) => {
      if (path.endsWith('readable.exe')) return fingerprint;
      throw new Error('Synthetic unreadable executable');
    };
    assert.equal(adoptUntrustedLocalMcp(store.customMcpServers(), definition => store.saveCustomMcp(definition), read), 1);
    const servers = new Map(store.customMcpServers().map(server => [server.name, server]));
    assert.equal(assistantMcpPaused(servers.get('Synthetic local 1')!), false);
    const adopted = servers.get('Synthetic local 1')!;
    assert.deepEqual(adopted.transport === 'stdio' ? adopted.trust : undefined, fingerprint);
    // An unreadable executable stays paused; a recorded change of the executable is not overridden at startup.
    assert.equal(assistantMcpPaused(servers.get('Synthetic local 2')!), true);
    assert.equal(assistantMcpPaused(servers.get('Synthetic local 3')!), true);
    assert.equal(adoptUntrustedLocalMcp(store.customMcpServers(), definition => store.saveCustomMcp(definition), read), 0);
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});
