// Format-level checks behind 從檔案匯入 (review of t3/offline-capability-file-sharing): kind detection stays bounded on
// crafted ZIPs, Skill ZIPs are read as strictly as agent plugin ZIPs, and the MCP program check stays local. Synthetic only.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { strToU8, zipSync } from 'fflate';
import { WebMessageError } from '../../apps/adapter/src/http/errors.ts';
import { readSkillZip } from '../../apps/adapter/src/runs/capability-library.ts';
import { findProgram, requireProgram } from '../../apps/adapter/src/share-platform/capability-files.ts';
import type { McpDescriptor } from '../../apps/adapter/src/share-platform/mcp-descriptor.ts';

const skillText = strToU8('---\nname: synthetic-zip\ndescription: Synthetic.\n---\nBody text for the synthetic Skill.\n'.repeat(4));
const code = (error: unknown) => error instanceof WebMessageError ? error.detail.code : String(error);

/** The offset of the first central directory record of an archive without a comment. */
const centralOffset = (bytes: Uint8Array) => Buffer.from(bytes.buffer, bytes.byteOffset).readUInt32LE(bytes.length - 22 + 16);

/** A copy of a Skill ZIP with one central directory field of its first entry changed. */
function patched(bytes: Uint8Array, change: (view: Buffer, record: number) => void) {
  const copy = Buffer.from(bytes);
  change(copy, centralOffset(copy));
  return copy;
}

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

test('readSkillZip trusts neither the declared sizes, the CRC-32 nor a symlink mode of an entry', () => {
  const deflated = zipSync({ 'synthetic-zip/SKILL.md': [skillText, { level: 6 }] });
  assert.equal(new TextDecoder().decode(readSkillZip(deflated).get('SKILL.md')), new TextDecoder().decode(skillText));
  // A directory entry fflate deflates to 2 bytes of empty data is still accepted: directories are never extracted.
  const withFolder = zipSync({ 'synthetic-zip/': new Uint8Array(), 'synthetic-zip/SKILL.md': skillText });
  assert.deepEqual([...readSkillZip(withFolder).keys()], ['SKILL.md']);

  // STORED: a small declared size with 9 MiB of stored data passed the 8 MiB per-file limit.
  const large = new Uint8Array(9 * 1024 * 1024);
  const stored = zipSync({ 'synthetic-zip/SKILL.md': [skillText, { level: 0 }], 'synthetic-zip/large.bin': [large, { level: 0 }] });
  const second = (view: Buffer, record: number) => record + 46 + view.readUInt16LE(record + 28) + view.readUInt16LE(record + 30) +
    view.readUInt16LE(record + 32);
  const storedSpoof = patched(stored, (view, record) => view.writeUInt32LE(16, second(view, record) + 24));
  assert.throws(() => readSkillZip(storedSpoof), (error) => code(error) === 'skill-package-invalid');

  // DEFLATE: a declared size smaller than the data cut SKILL.md short without an error.
  const truncated = patched(deflated, (view, record) => view.writeUInt32LE(40, record + 24));
  assert.throws(() => readSkillZip(truncated), (error) => code(error) === 'skill-package-invalid');

  // A wrong CRC-32: the data changed after the archive was written.
  const crc = patched(deflated, (view, record) => view.writeUInt32LE((view.readUInt32LE(record + 16) ^ 1) >>> 0, record + 16));
  assert.throws(() => readSkillZip(crc), (error) => code(error) === 'skill-package-invalid');

  // A Unix symlink entry (mode 0xa000), which the installer would otherwise write as a plain file.
  const symlink = patched(deflated, (view, record) => { view.writeUInt8(3, record + 5); view.writeUInt32LE(0xa1ff0000, record + 38); });
  assert.throws(() => readSkillZip(symlink), (error) => code(error) === 'skill-package-invalid');
});

test('the MCP program check refuses a UNC path before touching the network and keeps a drive-root folder', () => {
  const descriptor = { format: 'oep.mcp/v1', name: 'synthetic', transport: 'stdio',
    command: { program: 'tool.exe', args: [] } } as unknown as McpDescriptor;
  assert.throws(() => requireProgram(descriptor, '\\\\127.0.0.1\\synthetic-share\\tool.exe'), (error) => code(error) === 'mcp-executable-path');
  assert.throws(() => requireProgram(descriptor, '//127.0.0.1/synthetic-share/tool.exe'), (error) => code(error) === 'mcp-executable-path');
  assert.throws(() => requireProgram(descriptor, 'C:\\synthetic-missing-folder\\tool.exe'),
    (error) => code(error) === 'capability-file-mcp-program-missing');
  // The install dialog's folder autofill uses executableFolder, which keeps C:\ for a program at a drive root.
  const dialog = readFileSync(new URL('../../apps/web/src/mcp-consent.js', import.meta.url), 'utf8');
  assert.match(dialog, /folder\.value = executableFolder\(found\);/);
});

test('the MCP program search on PATH skips UNC and drive-relative folders', () => {
  const folder = mkdtempSync(join(tmpdir(), 'oep-path-'));
  try {
    writeFileSync(join(folder, 'tool.exe'), 'synthetic');
    const driveRelative = folder.replace(/^[a-z]:/i, '');
    assert.equal(findProgram('tool.exe', ['\\\\127.0.0.1\\synthetic-share', driveRelative].join(delimiter)), undefined);
    assert.equal(findProgram('tool.exe', [driveRelative, folder].join(delimiter)), join(folder, 'tool.exe'));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
