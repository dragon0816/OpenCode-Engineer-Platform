import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { stageClaudeHelpProfile } from '../../apps/adapter/src/help/claude-profile.ts';
import { checkedCopyPath } from '../../apps/adapter/src/runs/external-copy.ts';

test('the staged helper copy rejects Claude project agents and config', () => {
  const root = resolve(process.env.OEP_DATA_DIR!);
  assert.throws(() => checkedCopyPath(root, '.claude/agents/fixture.md'), /external-copy-unsafe/);
  assert.throws(() => checkedCopyPath(root, 'nested/.CLAUDE/settings.json'), /external-copy-unsafe/);
  assert.throws(() => checkedCopyPath(root, '.claude.json'), /external-copy-unsafe/);
  assert.equal(checkedCopyPath(root, 'src/library.ts'), join(root, 'src', 'library.ts'));
});

test('a Claude help profile preserves native credentials and resume data without including user customizations', t => {
  const root = mkdtempSync(join(resolve(process.env.OEP_DATA_DIR!), 'claude-help-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const owner = join(root, 'owner');
  const profile = join(root, 'profile');
  mkdirSync(owner);
  mkdirSync(profile);
  for (const name of ['agents', 'plugins', 'output-styles', 'projects']) {
    mkdirSync(join(owner, name));
    writeFileSync(join(owner, name, 'fixture.txt'), name);
  }
  const credentials = join(owner, '.credentials.json');
  writeFileSync(credentials, '{"synthetic":true}');
  stageClaudeHelpProfile(profile, owner, true);
  assert.equal(statSync(join(profile, '.credentials.json')).ino, statSync(credentials).ino);
  assert.equal(readFileSync(join(profile, 'projects', 'fixture.txt'), 'utf8'), 'projects');
  assert.ok(lstatSync(join(profile, 'projects')).isSymbolicLink());
  for (const name of ['agents', 'plugins', 'output-styles']) assert.equal(existsSync(join(profile, name)), false);
  rmSync(profile, { recursive: true });
  assert.ok(existsSync(credentials));
  assert.ok(existsSync(join(owner, 'projects', 'fixture.txt')));
});
