import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { extname, join } from 'node:path';
import { test } from 'node:test';

test('PowerShell script launches set a process-scoped execution policy', () => {
  const launches: string[] = [];
  const missing: string[] = [];
  for (const root of ['apps', 'scripts']) {
    const files = readdirSync(root, { recursive: true, withFileTypes: true });
    for (const file of files) {
      const path = join(file.parentPath, file.name).replaceAll('\\', '/');
      if (!file.isFile() || /\/(?:vendor|default-skills)\//.test(path)) continue;
      const extension = extname(path);
      if (!['.ts', '.js', '.mjs', '.cjs', '.ps1', '.vbs', '.cmd', '.bat', '.nsi'].includes(extension)) continue;
      const source = readFileSync(path, 'utf8');
      const check = (args: string, line: number, policy: RegExp) => {
        const location = path + ':' + line;
        launches.push(location);
        if (!policy.test(args)) missing.push(location);
      };
      // Node launches may build their argument array separately from the spawn.
      for (const match of source.matchAll(/(['"\x60])-File\1\s*,/gi)) {
        const prefix = source.slice(0, match.index);
        check(prefix.slice(prefix.lastIndexOf('[')), prefix.split('\n').length,
          /(['"\x60])-ExecutionPolicy\1\s*,\s*(['"\x60])Bypass\2\s*,/i);
      }
      // Shell invocations and argument strings, including PowerShell continuations.
      let command = '';
      const lines = source.split(/\r?\n/);
      for (const [index, line] of lines.entries()) {
        command += line.trim();
        if (/[\x60^]$/.test(command)) { command = command.slice(0, -1) + ' '; continue; }
        const fileSwitch = /\s-File(?=\s|$)/i.exec(command);
        if (fileSwitch && !/Get-ChildItem\b/i.test(command) && !command.startsWith('#')) {
          check(command.slice(0, fileSwitch.index), index + 1, /\s-ExecutionPolicy\s+Bypass\b/i);
        }
        command = '';
      }
    }
  }
  assert.ok(launches.some(location => location.startsWith('apps/launcher/src/job-object.ts:')));
  assert.ok(launches.some(location => location.startsWith('scripts/windows/Start-OEP.vbs:')));
  assert.deepEqual(missing, []);
});
