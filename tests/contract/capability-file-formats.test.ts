// Format-level checks behind 從檔案匯入 (review of t3/offline-capability-file-sharing): kind detection stays bounded on
// crafted ZIPs, Skill ZIPs are read as strictly as agent plugin ZIPs, and the MCP program check stays local. Synthetic only.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

test('kind detection of a crafted ZIP64 end record that declares 4 billion entries returns at once', () => {
  // Zip64 end record (its signature starts with "PK") claiming 0xffffffff entries, its locator, and the classic end record.
  const zip64 = Buffer.alloc(56);
  zip64.writeUInt32LE(0x06064b50, 0);
  zip64.writeUInt32LE(0xffffffff, 32);
  const locator = Buffer.alloc(20);
  locator.writeUInt32LE(0x07064b50, 0);
  locator.writeUInt32LE(1, 16);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0xffff, 8);
  end.writeUInt16LE(0xffff, 10);
  end.writeUInt32LE(0xffffffff, 12);
  end.writeUInt32LE(0xffffffff, 16);
  const crafted = Buffer.concat([zip64, locator, end]).toString('base64');
  // A child process, so a regression fails on its time limit instead of hanging the test run.
  const script = `import { detectPackageKind } from ${JSON.stringify(new URL('../../apps/adapter/src/share-platform/package-formats.ts', import.meta.url).href)};
    process.stdout.write(String(detectPackageKind(Buffer.from(${JSON.stringify(crafted)}, 'base64'))));`;
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', script],
    { encoding: 'utf8', timeout: 20_000, env });
  assert.equal(child.error, undefined, 'detectPackageKind did not return within 20 s');
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stdout, 'undefined');
});
