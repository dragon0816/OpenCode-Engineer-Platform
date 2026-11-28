import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { parseSkill } from '../../apps/adapter/src/runs/capability-library.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';

const browsing = ['agent-browser', 'web-test', 'searxng-search'];
const assistants = [{ id: 'main', name: 'Main' }];

function skills(path: string) {
  const store = new WebStore(path);
  try {
    store.capabilityLibrary().seed();
    return store.capabilityLibrary().list(assistants).skills;
  } finally { store.close(); }
}

test('the browsing Skills ship as default Skills with bilingual descriptions', () => {
  const defaults = JSON.parse(readFileSync('apps/adapter/default-skills/defaults.json', 'utf8')) as { name: string; since?: number }[];
  assert.ok(defaults.length > 12);
  for (const name of browsing) {
    assert.equal(defaults.find(entry => entry.name === name)?.since, 2, name);
    const skill = parseSkill(new Map([['SKILL.md', readFileSync(`apps/adapter/default-skills/${name}/SKILL.md`)]]));
    assert.equal(skill.name, name);
    assert.match(skill.description, /[A-Za-z]{4}/);
    assert.match(skill.description, /[一-鿿]/);
    assert.ok(readFileSync(`apps/adapter/default-skills/${name}/LICENSE`, 'utf8').startsWith('MIT License'));
  }
});

test('default Skills install on a new data folder and on upgrade, and owner removals stay removed', t => {
  const directory = mkdtempSync(join(tmpdir(), 'oep-default-skills-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'web.sqlite');
  const fresh = skills(path);
  for (const name of browsing) {
    const skill = fresh.find(item => item.name === name);
    assert.ok(skill, name);
    assert.deepEqual(skill.enabledFor, ['main']);
    assert.equal(skill.source, 'OEP · Web browsing');
  }
  assert.ok(fresh.some(skill => skill.name === 'hermes-docx'));
  // Make the folder look like 1.0.14: only the first default set was installed. The owner also removed hermes-docx.
  const db = new DatabaseSync(path);
  db.prepare("DELETE FROM capability_defaults WHERE name='skills-v2'").run();
  for (const name of [...browsing, 'hermes-docx']) {
    db.prepare("DELETE FROM agent_capabilities WHERE kind='skill' AND capability_id=?").run(name);
    db.prepare('DELETE FROM installed_skills WHERE name=?').run(name);
  }
  db.close();
  const upgraded = skills(path);
  for (const name of browsing) assert.deepEqual(upgraded.find(item => item.name === name)?.enabledFor, ['main'], name);
  assert.equal(upgraded.some(skill => skill.name === 'hermes-docx'), false, 'an earlier default the owner removed is not restored');
  // Seeding again changes nothing, so a browsing Skill the owner removes later stays removed too.
  const again = new DatabaseSync(path);
  again.prepare("DELETE FROM installed_skills WHERE name='web-test'").run();
  again.close();
  assert.equal(skills(path).some(skill => skill.name === 'web-test'), false);
});
