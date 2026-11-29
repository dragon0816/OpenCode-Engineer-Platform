import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { projectSkills, skillDiscovery } from '../../apps/adapter/src/runs/capability-library.ts';
import { WorkspacePathError } from '../../apps/adapter/src/runs/workspace.ts';

function workspace(t: TestContext) {
  const path = mkdtempSync(join(tmpdir(), 'oep-skill-projection-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

const skills = ['first', 'second', 'third', 'fourth'].map(name => ({ name, instructions: `Follow ${name}.` }));
const projectedFile = (root: string, name: string) => join(root, skillDiscovery, name, 'SKILL.md');

test('a rejected Skill is excluded while the other Skills are kept and updated', t => {
  const root = workspace(t);
  assert.deepEqual(projectSkills(root, skills), { changed: true, rejected: [] });
  const source = join(root, 'source.txt');
  writeFileSync(source, 'Original contents.');
  const bad = projectedFile(root, 'second');
  unlinkSync(bad);
  linkSync(source, bad);
  const next = skills.map(skill => ({ ...skill, instructions: `Updated. ${skill.instructions}` }));
  assert.deepEqual(projectSkills(root, next), { changed: true, rejected: ['second'] });
  assert.equal(existsSync(bad), false);
  assert.equal(readFileSync(source, 'utf8'), 'Original contents.');
  for (const skill of next.filter(({ name }) => name !== 'second')) {
    assert.equal(readFileSync(projectedFile(root, skill.name), 'utf8'), skill.instructions);
  }
});

test('a Skill folder swapped for a junction between turns is rejected', t => {
  const root = workspace(t);
  assert.deepEqual(projectSkills(root, skills), { changed: true, rejected: [] });
  const redirected = join(root, 'redirected');
  const folder = join(root, skillDiscovery, 'second');
  renameSync(folder, redirected);
  symlinkSync(redirected, folder, process.platform === 'win32' ? 'junction' : 'dir');
  assert.deepEqual(projectSkills(root, skills), { changed: true, rejected: ['second'] });
  assert.equal(existsSync(folder), false);
  assert.equal(readFileSync(join(redirected, 'SKILL.md'), 'utf8'), skills[1].instructions);
  assert.equal(readFileSync(projectedFile(root, 'third'), 'utf8'), skills[2].instructions);
});

test('Windows Skill projection uses one batch process regardless of the number of Skills', { skip: process.platform !== 'win32' }, t => {
  const root = workspace(t);
  const launch = childProcess.spawnSync;
  const launches: string[][] = [];
  const batchPaths: string[][] = [];
  childProcess.spawnSync = ((command: string, args: string[], options: childProcess.SpawnSyncOptionsWithStringEncoding) => {
    launches.push(args);
    if (args.at(-1) === '--batch') batchPaths.push(JSON.parse(String(options.input)));
    return launch(command, args, options);
  }) as typeof launch;
  syncBuiltinESMExports();
  try {
    for (const count of [1, 26]) {
      const directory = join(root, String(count));
      mkdirSync(directory);
      const enabled = Array.from({ length: count }, (_, index) => ({ name: `sample-${index}`, instructions: 'A Skill.' }));
      assert.deepEqual(projectSkills(directory, enabled), { changed: true, rejected: [] });
      launches.length = 0;
      batchPaths.length = 0;
      assert.deepEqual(projectSkills(directory, enabled), { changed: false, rejected: [] });
      assert.equal(launches.length, 2, 'one shared root check and one batch for all entries');
      assert.deepEqual(batchPaths, [[join(directory, skillDiscovery), ...enabled.flatMap(({ name }) =>
        [join(directory, skillDiscovery, name), projectedFile(directory, name)])]]);
    }
  } finally {
    childProcess.spawnSync = launch;
    syncBuiltinESMExports();
  }
});

test('a crashed, timed-out or malformed Skill batch fails closed, retrying only once after a timeout', { skip: process.platform !== 'win32' }, t => {
  const root = workspace(t);
  projectSkills(root, skills);
  const launch = childProcess.spawnSync;
  try {
    for (const failure of [{ status: 1 }, { status: null, error: Object.assign(new Error('Timed out'), { code: 'ETIMEDOUT' }) },
      { status: 0, stdout: '1' }]) {
      let batches = 0;
      childProcess.spawnSync = ((command: string, args: string[], options: childProcess.SpawnSyncOptionsWithStringEncoding) => {
        if (args.at(-1) !== '--batch') return launch(command, args, options);
        batches++;
        return { ...failure };
      }) as typeof launch;
      syncBuiltinESMExports();
      assert.throws(() => projectSkills(root, skills.map(skill => ({ ...skill, instructions: 'Unverified update.' }))), WorkspacePathError);
      // A cold Python launch may time out, so a timeout gets the same single retry as the single-path check.
      assert.equal(batches, failure.error ? 2 : 1);
      for (const skill of skills) assert.equal(readFileSync(projectedFile(root, skill.name), 'utf8'), skill.instructions);
    }
  } finally {
    childProcess.spawnSync = launch;
    syncBuiltinESMExports();
  }
});
