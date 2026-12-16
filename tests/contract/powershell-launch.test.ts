import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { extname, join } from 'node:path';
import { test } from 'node:test';
import { isWindowsSecurityBlock } from '../../packages/contracts/src/windows-security-block.ts';

// The explicitly requested vendor bootstrap launches a remote installer with -Command.
const interactiveBypass = 'apps/adapter/src/runs/external-install.ts';
// Not a launch: the agent terminal recognizes the Outlook Skill's helper call by the exact words the Skill gives the
// assistant (owner decision 2026-12-17), and that call shows no card. OEP starts nothing with these words.
const helperRecognizer = ['apps/adapter/src/runs/terminal-work-folder.ts', "const helperStart = ['-noprofile', '-executionpolicy', 'bypass', '-file'];"];
const sharedFilePolicies = new Map([
  ['...powerShellSwitches', 'apps/adapter/src/llm-gateway/lan.ts'],
  ['*POWERSHELL_SWITCHES', 'workers/python/oep_gateway/token_refresh.py'],
]);
const remoteSigned = /-ExecutionPolicy(?:['"\x60]\s*,\s*['"\x60]|\s+)RemoteSigned\b/i;

test('OEP launches no encoded PowerShell and uses RemoteSigned for every script file', () => {
  const failures: string[] = [];
  const fileLaunches: string[] = [];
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
        const location = path + ':' + (index + 1);
        if (encodedSwitch.test(line) || (bypass.test(line) && (path !== interactiveBypass || !line.includes("'-Command', command")) &&
          !(path === helperRecognizer[0] && line.trim() === helperRecognizer[1]))) {
          failures.push(location + ' uses encoded arguments or Bypass');
        }
        const file = /(['"\x60])-File\1\s*,|\s-File(?=\s|$)/i.exec(line);
        if (!file || /Get-ChildItem\b/i.test(line)) continue;
        fileLaunches.push(location);
        const switches = line.slice(0, file.index);
        const shared = [...sharedFilePolicies].find(([variable]) => switches.includes(variable));
        const policy = shared
          ? readFileSync(shared[1], 'utf8').split(/\r?\n/).find(text => text.includes(shared[0].slice(shared[0].startsWith('*') ? 1 : 3)))
          : switches;
        if (!remoteSigned.test(policy ?? '')) failures.push(location + ' lacks RemoteSigned');
      }
    }
  }
  // The scan finds launches at all: one that is still there, and none where the Job wrappers used to start PowerShell.
  assert.ok(fileLaunches.some(location => location.startsWith('apps/adapter/src/runs/process-identity.ts:')));
  for (const moved of ['apps/launcher/src/job-object.ts', 'apps/adapter/src/plugins/python.ts', 'apps/adapter/src/runs/project-writer-jobs.ts',
    'apps/adapter/src/opencode/system-proxy.ts']) {
    assert.ok(!fileLaunches.some(location => location.startsWith(moved + ':')), moved);
  }
  assert.ok(fileLaunches.some(location => location.startsWith('workers/python/oep_gateway/token_refresh.py:')));
  assert.deepEqual(failures, []);
});

test('Windows security classification separates launch denials and antivirus text from script errors', () => {
  for (const code of [5, 226, 577, 1260, -1073741790, 0x800700e1]) {
    assert.equal(isWindowsSecurityBlock('', code), true, String(code));
  }
  for (const message of ['Operation did not complete successfully because the file contains a virus',
    'File marked as potentially unwanted', '公司防毒軟體已阻擋此檔案']) {
    assert.equal(isWindowsSecurityBlock(message), true);
  }
  for (const message of ['Access is denied', 'Permission denied', 'RemoveFileSystemItemUnAuthorizedAccess',
    'UnauthorizedAccess: running scripts is disabled', 'UnauthorizedAccess: is not digitally signed']) {
    assert.equal(isWindowsSecurityBlock(message), false);
  }
  assert.equal(isWindowsSecurityBlock('spawn powershell.exe EACCES', 'EACCES'), false);
  assert.equal(isWindowsSecurityBlock('user canceled', 1223), false);
});
