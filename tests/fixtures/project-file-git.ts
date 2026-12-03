import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

export function syntheticProjectGit(root: string) {
  const env = Object.fromEntries(['PATH', 'SystemRoot', 'WINDIR', 'HOME', 'USERPROFILE',
    'TEMP', 'TMP'].map(key => [key, process.env[key]]));
  const git = (...args: string[]) => {
    const result = spawnSync('git', ['-C', root, '-c', 'core.autocrlf=false', '-c', 'user.name=Synthetic',
      '-c', 'user.email=synthetic@example.invalid', ...args], {
      env: { ...env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(root, 'absent-git-config') },
      encoding: 'utf8', windowsHide: true,
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git('init', '-q', '-b', 'synthetic');
  return git;
}
