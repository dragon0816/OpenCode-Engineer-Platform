import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { findGit } from '../../apps/adapter/src/knowledge-git/git.ts';
import { ProjectGit } from '../../apps/adapter/src/runs/project-repository.ts';

export function attachmentGitFixture(root: string) {
  const exe = findGit();
  assert.ok(exe, 'The offline Git attachment test requires Git');
  mkdirSync(root);
  const local = new ProjectGit(join(root, 'config'), { executable: exe });
  const env = { ...local.environment(), GIT_ALLOW_PROTOCOL: 'file' };
  const remote = join(root, 'fixture.git');
  const source = join(root, 'source');
  const url = 'https://synthetic.invalid/fixture.git';
  const run = (args: readonly string[], cwd = root) => execFileSync(exe,
    [...local.baseArgs(), '-c', 'protocol.file.allow=always', ...args], { cwd, env, windowsHide: true, timeout: 15_000 });
  run(['init', '--bare', '--initial-branch=main', remote]);
  run(['init', '--initial-branch=main', source]);
  function update(text: string) {
    writeFileSync(join(source, 'README.md'), text);
    run(['-C', source, 'add', '--', 'README.md']);
    run(['-C', source, '-c', 'user.name=Synthetic', '-c', 'user.email=synthetic@example.invalid', 'commit', '-m', 'Fixture update']);
    run(['-C', source, 'push', '--', remote, 'HEAD:refs/heads/main']);
  }
  update('Synthetic first version\n');
  const operations: string[] = [];
  const git: Pick<ProjectGit, 'output'> = { async output(args, credential, signal, cwd) {
    assert.equal(credential, undefined);
    signal?.throwIfAborted();
    const command = args.includes('clone') ? 'clone' : args.includes('fetch') ? 'fetch' : undefined;
    if (!command) return run(args, cwd);
    operations.push(command);
    const index = args.indexOf('--') + 1;
    assert.ok(index > 0);
    assert.equal(args[index], url);
    const localArgs = args.slice();
    localArgs[index] = pathToFileURL(remote).href;
    return run(localArgs, cwd);
  } };
  return { url, git, operations, update, remote };
}
