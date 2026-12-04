import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { extname, join } from 'node:path';
import { test } from 'node:test';
import { isWindowsSecurityBlock } from '../../packages/contracts/src/windows-security-block.ts';

// Explicit installation or development entry points, and the explicitly
// requested third-party CLI installers. Background wrappers in the
// same files are still checked line by line.
const interactiveBypass = new Map([
  ['apps/adapter/src/runs/external-install.ts', /'-Command', command|'-File', codexScript/],
  ['scripts/release/Install OEP.cmd', /Install-OEP\.ps1/],
  ['scripts/phase0/windows-native-probe.ts', /windows-opencode-job\.ps1/],
  ['scripts/phase0/windows-job.ps1', /-WorkerRoot/],
]);

test('OEP source launches no encoded PowerShell and reserves Bypass for explicit actions', () => {
  const failures: string[] = [];
  const encodedSwitch = /(?:^|['"\s])-(?:encodedcommand|enc)(?=$|['"\s])/i;
  const bypass = /-ExecutionPolicy(?:['"\x60]\s*,\s*['"\x60]|\s+)Bypass\b/i;
  for (const root of ['apps', 'scripts', 'workers', 'packages']) {
    for (const file of readdirSync(root, { recursive: true, withFileTypes: true })) {
      const path = join(file.parentPath, file.name).replaceAll('\\', '/');
      if (!file.isFile() || /\/(?:vendor|default-skills)\//.test(path) || /\.test\./.test(path)) continue;
      if (!['.ts', '.js', '.mjs', '.cjs', '.py', '.ps1', '.vbs', '.cmd', '.bat', '.nsi'].includes(extname(path))) continue;
      const source = readFileSync(path, 'utf8').replace(/^[\t ]*(?:\/\/|\/\*|#|\*)[^\r\n]*/gm, '').replace(/(?:[\x60^]|,)\s*\r?\n(?=\s*[^\r\n])/g, ', ');
      for (const [index, line] of source.split(/\r?\n/).entries()) {
        if (/^\s*(?:\/\/|\/\*|#|\*)/.test(line)) continue;
        if (encodedSwitch.test(line) || (bypass.test(line) && !interactiveBypass.get(path)?.test(line))) {
          failures.push(path + ':' + (index + 1));
        }
      }
    }
  }
  assert.deepEqual(failures, []);
});

test('Windows process blocks have a stable classification without retaining output', () => {
  for (const code of ['EACCES', 'EPERM', 5, 226, 577, 1260, -1073741790, 0x800700e1]) {
    assert.equal(isWindowsSecurityBlock(code), true, String(code));
  }
  for (const message of ['Access is denied', 'Operation did not complete successfully because the file contains a virus',
    'This program is blocked by group policy', '拒絕存取']) {
    assert.equal(isWindowsSecurityBlock(1, message), true);
  }
  assert.equal(isWindowsSecurityBlock('ENOENT'), false);
  assert.equal(isWindowsSecurityBlock(10, 'no Kerberos ticket'), false);
  assert.equal(isWindowsSecurityBlock(1223, 'user canceled'), false);
});
