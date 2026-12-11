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

type Entry = { name: string; enabled: boolean; source?: string; since?: number; category?: string };
const entries = JSON.parse(readFileSync('apps/adapter/default-skills/defaults.json', 'utf8')) as Entry[];
const setThree = entries.filter(entry => entry.since === 3);
// Set 4 holds the capability builder Skills (1.0.18 B0); set 3 is the 21 public Skills.
const setFour = entries.filter(entry => entry.since === 4);
const hermes = 'hermes-systematic-debugging';
const hermesMarker = 'hermes-systematic-debugging-references-v1';
const creator = 'oep-skill-creator';
const creatorMarker = 'oep-skill-creator-builder-v1';
const doctor = 'oep-doctor';
const encoded = (files: [string, Buffer][]) => JSON.stringify(files.map(([path, bytes]) => [path, bytes.toString('base64')]));
const legacyHermes: [string, Buffer][] = [['LICENSE', readFileSync(`apps/adapter/default-skills/${hermes}/LICENSE`)],
  ['SKILL.md', readFileSync('tests/fixtures/upgrade/hermes-systematic-debugging-1.0.17.md')]];
const legacyCreator: [string, Buffer][] = [['LICENSE', readFileSync(`apps/adapter/default-skills/${creator}/LICENSE`)],
  ['SKILL.md', readFileSync('tests/fixtures/upgrade/oep-skill-creator-1.0.17.md')]];

function withStore<T>(path: string, work: (store: WebStore) => T) {
  const store = new WebStore(path);
  try { return work(store); } finally { store.close(); }
}

function skillSource(path: string, name: string) {
  return withStore(path, store => store.capabilityLibrary().installedSkillSource(name) ?? '');
}

function hermesFiles(path: string) {
  const db = new DatabaseSync(path);
  try {
    const row = db.prepare('SELECT files FROM installed_skills WHERE name=?').get(hermes);
    return (JSON.parse(String(row?.files ?? '[]')) as [string, string][]).map(([name]) => name).sort();
  } finally { db.close(); }
}

// Turns a freshly seeded folder into what 1.0.17 left behind: sets 1 and 2 only, no OEP Doctor Skill, the Hermes debugging
// Skill without references and the Skill creator guide without the builder tools.
function makeLegacy(path: string) {
  const db = new DatabaseSync(path);
  try {
    db.prepare("DELETE FROM capability_defaults WHERE name IN ('skills-v3', 'skills-v4', 'oep-doctor-v1', ?, ?)").run(hermesMarker, creatorMarker);
    for (const { name } of [...setThree, ...setFour, { name: doctor }]) {
      db.prepare("DELETE FROM agent_capabilities WHERE kind='skill' AND capability_id=?").run(name);
      db.prepare('DELETE FROM installed_skills WHERE name=?').run(name);
    }
    for (const [name, files] of [[hermes, legacyHermes], [creator, legacyCreator]] as const) {
      const legacy = parseSkill(new Map(files));
      db.prepare('UPDATE installed_skills SET description=?,instructions=?,files=? WHERE name=?')
        .run(legacy.description, legacy.instructions, encoded(files), name);
    }
  } finally { db.close(); }
}

function approveEdit(store: WebStore, name: string, line: string) {
  const library = store.capabilityLibrary();
  const draft = library.reviseSkill(name);
  const saved = library.editSkillRevision(name, draft.revision, 'save', draft.digest,
    { description: draft.description, procedure: draft.procedure + line })!;
  const checked = library.editSkillRevision(name, draft.revision, 'check', saved.digest, undefined)!;
  library.editSkillRevision(name, draft.revision, 'approve', checked.digest, undefined);
}

const ownSkill = (name: string, description: string) =>
  new Map([['SKILL.md', Buffer.from(`---\nname: ${name}\ndescription: ${description}\n---\n\nFollow the owner format.\n`)]]);

test('a new data folder gets every default set, the referenced Hermes Skill and Skills grouped by category', t => {
  const directory = mkdtempSync(join(tmpdir(), 'oep-default-skills-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'web.sqlite');
  const fresh = skills(path);
  for (const entry of entries) {
    const skill = fresh.find(item => item.name === entry.name);
    assert.ok(skill, entry.name);
    assert.equal(skill.bundled, 1, entry.name);
    assert.equal(skill.keptDefault, false, entry.name);
    assert.deepEqual(skill.enabledFor, entry.enabled ? ['main'] : [], entry.name);
    assert.equal(skill.source, entry.source ?? 'AEP · Hermes Skill Pack', entry.name);
    assert.equal((skill as { category?: string }).category, entry.category, entry.name);
    assert.equal((skill as { order?: number }).order, entries.indexOf(entry), entry.name + ' keeps its place in the default set');
  }
  const names = fresh.map(({ name }) => name);
  assert.deepEqual(names, [...names].sort(), 'the list itself stays alphabetical for other API consumers');
  assert.ok(hermesFiles(path).includes('references/root-cause-tracing.md'));
  assert.ok(hermesFiles(path).includes('references/find-polluter.sh.txt'));
  withStore(path, store => assert.match(store.capabilityLibrary().skillDetail(hermes).instructions, /references\/defense-in-depth\.md/));
  // The public set keeps its 14 on / 7 off split; the builder set and OEP Doctor are on for Main.
  assert.deepEqual([setThree.filter(entry => entry.enabled).length, setThree.filter(entry => !entry.enabled).length], [14, 7]);
  assert.deepEqual(setFour.map(({ name }) => name).sort(), ['oep-log-analyzer', 'oep-workflow-builder']);
  const doctorSkill = fresh.find(item => item.name === doctor);
  assert.equal(doctorSkill?.source, 'OEP · Doctor');
  assert.equal(doctorSkill?.bundled, 1);
  assert.deepEqual(doctorSkill?.enabledFor, ['main']);
  assert.match(skillSource(path, creator), /oep_build_write/, 'a new install gets the builder version of the Skill creator guide');
});

test('an upgrade from a 1.0.17 folder adds set 3, keeps removals, edits and same-name Skills, and refreshes an unedited Hermes copy', t => {
  const directory = mkdtempSync(join(tmpdir(), 'oep-default-skills-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'web.sqlite');
  skills(path);
  makeLegacy(path);
  assert.deepEqual(hermesFiles(path), ['LICENSE', 'SKILL.md']);
  withStore(path, store => {
    const library = store.capabilityLibrary();
    library.remove('hermes-docx');
    approveEdit(store, 'hermes-pdf', '\nOwner rule: keep page numbers.\n');
    library.install(ownSkill('writing-plans', 'The owner plan format.'), 'Owner upload');
    library.install(ownSkill('simplify', 'The owner simplify Skill.'), 'Owner upload');
  });
  const upgraded = skills(path);
  for (const entry of setThree.filter(({ name }) => name !== 'writing-plans')) {
    const skill = upgraded.find(item => item.name === entry.name);
    assert.ok(skill, entry.name);
    assert.equal(skill.bundled, 1, entry.name);
    assert.deepEqual(skill.enabledFor, entry.enabled ? ['main'] : [], entry.name);
  }
  const ownPlan = upgraded.find(item => item.name === 'writing-plans')!;
  assert.equal(ownPlan.source, 'Owner upload');
  assert.equal(ownPlan.bundled, 0);
  assert.equal(ownPlan.keptDefault, true);
  assert.deepEqual(ownPlan.enabledFor, [], 'seeding never enables an owner Skill of the same name');
  assert.equal(upgraded.find(item => item.name === 'simplify')?.source, 'Owner upload');
  assert.equal(upgraded.find(item => item.name === 'simplify')?.keptDefault, false);
  assert.equal(upgraded.find(item => item.name === 'slim-simplify')?.bundled, 1, 'slim-simplify installs next to an owner Skill named simplify');
  assert.equal(upgraded.some(item => item.name === 'hermes-docx'), false, 'a removed default stays removed');
  withStore(path, store => assert.match(store.capabilityLibrary().skillDetail('hermes-pdf').instructions, /Owner rule: keep page numbers\./));
  assert.ok(hermesFiles(path).includes('references/condition-based-waiting.md'), 'the unedited Hermes copy gets its references');
  assert.deepEqual(upgraded.find(item => item.name === hermes)?.enabledFor, ['main'], 'the refresh keeps the grant');
  for (const entry of setFour) {
    const skill = upgraded.find(item => item.name === entry.name);
    assert.equal(skill?.bundled, 1, entry.name);
    assert.deepEqual(skill?.enabledFor, ['main'], entry.name);
  }
  assert.deepEqual(upgraded.find(item => item.name === doctor)?.enabledFor, ['main'], 'OEP Doctor installs on upgrade');
  assert.match(skillSource(path, creator), /oep_build_write/, 'the unedited 1.0.17 Skill creator guide is refreshed');
  assert.deepEqual(upgraded.find(item => item.name === creator)?.enabledFor, ['main'], 'the refresh keeps the grant');
  // Seeding again changes nothing: a set-3 Skill the owner removes later stays removed.
  withStore(path, store => store.capabilityLibrary().remove('codemap'));
  assert.equal(skills(path).some(item => item.name === 'codemap'), false);
  assert.equal(skills(path).find(item => item.name === 'writing-plans')?.keptDefault, true, 'the notice survives reopening the store');
  withStore(path, store => {
    const library = store.capabilityLibrary();
    library.remove('writing-plans');
    library.install(ownSkill('writing-plans', 'A later owner upload.'), 'Owner upload');
  });
  assert.equal(skills(path).find(item => item.name === 'writing-plans')?.keptDefault, false, 'a later upload gets no collision notice');
});

test('the Hermes refresh leaves edited, removed, replaced or drafted copies alone and keeps a disabled copy disabled', t => {
  const directory = mkdtempSync(join(tmpdir(), 'oep-default-skills-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const legacyFolder = (name: string) => {
    const path = join(directory, name + '.sqlite');
    skills(path);
    makeLegacy(path);
    return path;
  };
  const edited = legacyFolder('edited');
  withStore(edited, store => approveEdit(store, hermes, '\nOwner rule: log every hypothesis.\n'));
  skills(edited);
  assert.deepEqual(hermesFiles(edited), ['LICENSE', 'SKILL.md']);
  withStore(edited, store => assert.match(store.capabilityLibrary().skillDetail(hermes).instructions, /Owner rule: log every hypothesis\./));

  const removed = legacyFolder('removed');
  withStore(removed, store => store.capabilityLibrary().remove(hermes));
  assert.equal(skills(removed).some(item => item.name === hermes), false);

  const replaced = legacyFolder('replaced');
  withStore(replaced, store => {
    store.capabilityLibrary().remove(hermes);
    store.capabilityLibrary().install(new Map(legacyHermes), 'Owner upload');
  });
  skills(replaced);
  assert.deepEqual(hermesFiles(replaced), ['LICENSE', 'SKILL.md'], 'an owner upload with the same bytes is not a built-in copy');

  const drafted = legacyFolder('drafted');
  withStore(drafted, store => store.capabilityLibrary().reviseSkill(hermes));
  skills(drafted);
  assert.deepEqual(hermesFiles(drafted), ['LICENSE', 'SKILL.md'], 'an open revision keeps the copy as it is');

  const disabled = legacyFolder('disabled');
  withStore(disabled, store => store.capabilityLibrary().enable('main', hermes, false));
  const refreshed = skills(disabled);
  assert.ok(hermesFiles(disabled).includes('references/defense-in-depth.md'));
  assert.deepEqual(refreshed.find(item => item.name === hermes)?.enabledFor, []);
  // The refresh runs once: a copy that returns to the old bytes later is not refreshed again.
  const db = new DatabaseSync(disabled);
  db.prepare('UPDATE installed_skills SET files=? WHERE name=?').run(encoded(legacyHermes), hermes);
  db.close();
  skills(disabled);
  assert.deepEqual(hermesFiles(disabled), ['LICENSE', 'SKILL.md']);
});

test('an upgrade keeps an owner-edited Skill creator guide and owner Skills that share a 1.0.18 default name', t => {
  const directory = mkdtempSync(join(tmpdir(), 'oep-default-skills-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'web.sqlite');
  skills(path);
  makeLegacy(path);
  withStore(path, store => {
    approveEdit(store, creator, '\nOwner rule: name Skills after the team.\n');
    store.capabilityLibrary().install(ownSkill('oep-log-analyzer', 'The owner log format.'), 'Owner upload');
    store.capabilityLibrary().install(ownSkill(doctor, 'The owner checklist.'), 'Owner upload');
  });
  const upgraded = skills(path);
  assert.match(skillSource(path, creator), /Owner rule: name Skills after the team\./);
  assert.doesNotMatch(skillSource(path, creator), /oep_build_write/, 'an edited guide is not replaced');
  const ownLog = upgraded.find(item => item.name === 'oep-log-analyzer')!;
  assert.equal(ownLog.source, 'Owner upload');
  assert.equal(ownLog.keptDefault, true);
  assert.deepEqual(ownLog.enabledFor, [], 'seeding never enables an owner Skill of the same name');
  assert.equal(upgraded.find(item => item.name === 'oep-workflow-builder')?.bundled, 1);
  assert.equal(upgraded.find(item => item.name === doctor)?.source, 'Owner upload');
  assert.deepEqual(upgraded.find(item => item.name === doctor)?.enabledFor, []);
  // Removing the builder Skill later keeps it removed: each default set and refresh runs once.
  withStore(path, store => store.capabilityLibrary().remove('oep-workflow-builder'));
  assert.equal(skills(path).some(item => item.name === 'oep-workflow-builder'), false);
});

test('the Doctor Skill learns about secure secret entry only where it is the untouched 1.0.19 copy', t => {
  const directory = mkdtempSync(join(tmpdir(), 'oep-default-skills-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const legacyDoctor: [string, Buffer][] = [['SKILL.md', readFileSync('tests/fixtures/upgrade/oep-doctor-1.0.19.md')]];
  // A 1.0.19 folder: the Doctor Skill as 1.0.18 installed it, before the secret entry refresh ran.
  const folder = (name: string) => {
    const path = join(directory, name + '.sqlite');
    skills(path);
    const legacy = parseSkill(new Map(legacyDoctor));
    const db = new DatabaseSync(path);
    try {
      db.prepare("DELETE FROM capability_defaults WHERE name='oep-doctor-secret-entry-v1'").run();
      db.prepare('UPDATE installed_skills SET description=?,instructions=?,files=? WHERE name=?')
        .run(legacy.description, legacy.instructions, encoded(legacyDoctor), doctor);
    } finally { db.close(); }
    return path;
  };
  const fresh = join(directory, 'new.sqlite');
  skills(fresh);
  assert.match(skillSource(fresh, doctor), /oep_request_secret/, 'a new install gets the secret entry instruction');

  const untouched = folder('untouched');
  assert.doesNotMatch(skillSource(untouched, doctor), /oep_request_secret/);
  const upgraded = skills(untouched);
  assert.match(skillSource(untouched, doctor), /oep_request_secret[\s\S]*Never ask the owner to paste a secret into chat/);
  assert.deepEqual(upgraded.find(item => item.name === doctor)?.enabledFor, ['main'], 'the refresh keeps the grant');

  const edited = folder('edited');
  withStore(edited, store => approveEdit(store, doctor, '\nOwner rule: check the Gateway first.\n'));
  skills(edited);
  assert.match(skillSource(edited, doctor), /Owner rule: check the Gateway first\./);
  assert.doesNotMatch(skillSource(edited, doctor), /oep_request_secret/, 'an edited Doctor Skill is not replaced');
});

test('set 5 adds the test harness Skill off by default and keeps it out of earlier sets', t => {
  const directory = mkdtempSync(join(tmpdir(), 'oep-default-skills-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const harness = 'oep-test-harness-builder';
  assert.deepEqual(entries.filter(entry => entry.since === 5).map(({ name, enabled }) => ({ name, enabled })), [{ name: harness, enabled: false }]);
  const path = join(directory, 'web.sqlite');
  const fresh = skills(path).find(item => item.name === harness);
  assert.deepEqual([fresh?.bundled, fresh?.enabledFor, fresh?.source], [1, [], 'OEP · Capability builder']);
  // A 1.0.20 folder has sets 1-4 only; the upgrade adds the new Skill, still off.
  const db = new DatabaseSync(path);
  try {
    db.prepare("DELETE FROM capability_defaults WHERE name='skills-v5'").run();
    db.prepare('DELETE FROM installed_skills WHERE name=?').run(harness);
  } finally { db.close(); }
  assert.equal(skills(path).find(item => item.name === harness)?.enabledFor.length, 0);
  assert.match(skillSource(path, harness), /synthetic/i);
});

test('set 6 adds the Office automation Skill on for Main, and a 1.0.20 folder gains both 1.0.21 Skills', t => {
  const directory = mkdtempSync(join(tmpdir(), 'oep-default-skills-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const office = 'oep-office-automation';
  const harness = 'oep-test-harness-builder';
  assert.deepEqual(entries.filter(entry => entry.since === 6).map(({ name, enabled }) => ({ name, enabled })), [{ name: office, enabled: true }]);
  assert.equal(new Set(entries.map(entry => entry.name)).size, entries.length, 'each default Skill appears once');
  const path = join(directory, 'web.sqlite');
  const fresh = skills(path);
  const installed = fresh.find(item => item.name === office);
  assert.deepEqual([installed?.bundled, installed?.enabledFor, installed?.source], [1, ['main'], 'OEP · Office automation']);
  assert.deepEqual(fresh.find(item => item.name === harness)?.enabledFor, []);
  // A 1.0.20 folder has sets 1-4 only; the upgrade adds both 1.0.21 Skills with their own defaults.
  const db = new DatabaseSync(path);
  try {
    db.prepare("DELETE FROM capability_defaults WHERE name IN ('skills-v5', 'skills-v6')").run();
    for (const name of [office, harness]) {
      db.prepare("DELETE FROM agent_capabilities WHERE kind='skill' AND capability_id=?").run(name);
      db.prepare('DELETE FROM installed_skills WHERE name=?').run(name);
    }
  } finally { db.close(); }
  const upgraded = skills(path);
  assert.deepEqual(upgraded.find(item => item.name === office)?.enabledFor, ['main']);
  assert.deepEqual(upgraded.find(item => item.name === harness)?.enabledFor, []);
  assert.match(skillSource(path, office), /Use absolute local paths/);
  assert.equal(withStore(path, store => store.capabilityLibrary().defaultGeneration()), 7);
});

test('the Workflow builder Skill learns OCR, fields and websites only where it is the untouched 1.0.18 copy', t => {
  const directory = mkdtempSync(join(tmpdir(), 'oep-default-skills-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const builder = 'oep-workflow-builder';
  const legacyBuilder: [string, Buffer][] = [['LICENSE', readFileSync(`apps/adapter/default-skills/${builder}/LICENSE`)],
    ['SKILL.md', readFileSync('tests/fixtures/upgrade/oep-workflow-builder-1.0.18.md')]];
  const folder = (name: string) => {
    const path = join(directory, name + '.sqlite');
    skills(path);
    const legacy = parseSkill(new Map(legacyBuilder));
    const db = new DatabaseSync(path);
    try {
      db.prepare("DELETE FROM capability_defaults WHERE name='oep-workflow-builder-ocr-web-v1'").run();
      db.prepare('UPDATE installed_skills SET description=?,instructions=?,files=? WHERE name=?')
        .run(legacy.description, legacy.instructions, encoded(legacyBuilder), builder);
    } finally { db.close(); }
    return path;
  };
  const fresh = join(directory, 'new.sqlite');
  skills(fresh);
  assert.match(skillSource(fresh, builder), /oep\/extract-fields@1\.0\.0[\s\S]*"web": \{"origins"/);
  const untouched = folder('untouched');
  assert.doesNotMatch(skillSource(untouched, builder), /extract-fields/);
  const upgraded = skills(untouched);
  assert.match(skillSource(untouched, builder), /oep\/browser-operate@1\.1\.0/);
  assert.match(skillSource(untouched, builder), /office\/excel-write@1[\s\S]*`consent`/, 'the same refresh adds the Office steps');
  assert.deepEqual(upgraded.find(item => item.name === builder)?.enabledFor, ['main'], 'the refresh keeps the grant');
  const edited = folder('edited');
  withStore(edited, store => approveEdit(store, builder, '\nOwner rule: name every Workflow after its team.\n'));
  skills(edited);
  assert.match(skillSource(edited, builder), /Owner rule: name every Workflow after its team\./);
  assert.doesNotMatch(skillSource(edited, builder), /extract-fields/, 'an edited Skill is not replaced');
  assert.doesNotMatch(skillSource(edited, builder), /office\/excel-write/, 'an edited Skill gets no Office text either');
});

test('the untouched 1.0.32 Workflow builder Skill is refreshed with the sales-orders template and the check loop', t => {
  const directory = mkdtempSync(join(tmpdir(), 'oep-default-skills-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const builder = 'oep-workflow-builder';
  const shipped: [string, Buffer][] = [['LICENSE', readFileSync(`apps/adapter/default-skills/${builder}/LICENSE`)],
    ['SKILL.md', readFileSync('tests/fixtures/upgrade/oep-workflow-builder-1.0.32.md')]];
  const path = join(directory, 'web.sqlite');
  skills(path);
  const previous = parseSkill(new Map(shipped));
  const db = new DatabaseSync(path);
  try {
    db.prepare("DELETE FROM capability_defaults WHERE name='oep-workflow-builder-sales-template-v1'").run();
    db.prepare('UPDATE installed_skills SET description=?,instructions=?,files=? WHERE name=?')
      .run(previous.description, previous.instructions, encoded(shipped), builder);
  } finally { db.close(); }
  assert.doesNotMatch(skillSource(path, builder), /kind: "sales-orders"/);
  const upgraded = skills(path);
  assert.match(skillSource(path, builder), /kind: "sales-orders"[\s\S]*append: true[\s\S]*until the result\s+is pass/);
  assert.deepEqual(upgraded.find(item => item.name === builder)?.enabledFor, ['main'], 'the refresh keeps the grant');
});

test('the untouched 1.0.34 Workflow builder Skill is refreshed with the template tool, patches and signed-in browser sessions', t => {
  const directory = mkdtempSync(join(tmpdir(), 'oep-default-skills-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const builder = 'oep-workflow-builder';
  const shipped: [string, Buffer][] = [['LICENSE', readFileSync(`apps/adapter/default-skills/${builder}/LICENSE`)],
    ['SKILL.md', readFileSync('tests/fixtures/upgrade/oep-workflow-builder-1.0.34.md')]];
  const path = join(directory, 'web.sqlite');
  skills(path);
  const previous = parseSkill(new Map(shipped));
  const db = new DatabaseSync(path);
  try {
    db.prepare("DELETE FROM capability_defaults WHERE name='oep-workflow-builder-from-template-v1'").run();
    db.prepare('UPDATE installed_skills SET description=?,instructions=?,files=? WHERE name=?')
      .run(previous.description, previous.instructions, encoded(shipped), builder);
  } finally { db.close(); }
  assert.doesNotMatch(skillSource(path, builder), /oep_build_from_template/);
  const upgraded = skills(path);
  assert.match(skillSource(path, builder), /oep_build_from_template[\s\S]*oep_build_patch[\s\S]*"profile": "signed-in"/);
  assert.deepEqual(upgraded.find(item => item.name === builder)?.enabledFor, ['main'], 'the refresh keeps the grant');
});

test('the untouched 1.0.36 Workflow builder Skill is refreshed to plan SOP requests first', t => {
  const directory = mkdtempSync(join(tmpdir(), 'oep-default-skills-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const builder = 'oep-workflow-builder';
  const shipped: [string, Buffer][] = [['LICENSE', readFileSync(`apps/adapter/default-skills/${builder}/LICENSE`)],
    ['SKILL.md', readFileSync('tests/fixtures/upgrade/oep-workflow-builder-1.0.36.md')]];
  const path = join(directory, 'web.sqlite');
  skills(path);
  const previous = parseSkill(new Map(shipped));
  const db = new DatabaseSync(path);
  try {
    db.prepare("DELETE FROM capability_defaults WHERE name='oep-workflow-builder-plan-first-v1'").run();
    db.prepare('UPDATE installed_skills SET description=?,instructions=?,files=? WHERE name=?')
      .run(previous.description, previous.instructions, encoded(shipped), builder);
  } finally { db.close(); }
  assert.doesNotMatch(skillSource(path, builder), /oep_build_plan/);
  const upgraded = skills(path);
  assert.match(skillSource(path, builder), /plan first[\s\S]*oep_build_plan[\s\S]*「照這個計畫建置」[\s\S]*build_directly: true[\s\S]*oep_build_assemble/);
  assert.deepEqual(upgraded.find(item => item.name === builder)?.enabledFor, ['main'], 'the refresh keeps the grant');
});

test('the untouched 1.0.38 Workflow builder Skill is refreshed to wait after a plan unless the owner says to build directly', t => {
  const directory = mkdtempSync(join(tmpdir(), 'oep-default-skills-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const builder = 'oep-workflow-builder';
  const shipped: [string, Buffer][] = [['LICENSE', readFileSync(`apps/adapter/default-skills/${builder}/LICENSE`)],
    ['SKILL.md', readFileSync('tests/fixtures/upgrade/oep-workflow-builder-1.0.38.md')]];
  const path = join(directory, 'web.sqlite');
  skills(path);
  const previous = parseSkill(new Map(shipped));
  const db = new DatabaseSync(path);
  try {
    db.prepare("DELETE FROM capability_defaults WHERE name='oep-workflow-builder-plan-wait-v1'").run();
    db.prepare('UPDATE installed_skills SET description=?,instructions=?,files=? WHERE name=?')
      .run(previous.description, previous.instructions, encoded(shipped), builder);
  } finally { db.close(); }
  assert.doesNotMatch(skillSource(path, builder), /end your turn and wait for the owner/);
  const upgraded = skills(path);
  assert.match(skillSource(path, builder), /`template_step`[\s\S]*end your turn and wait for the owner[\s\S]*explicitly says to build directly[\s\S]*result: "waiting"/);
  assert.deepEqual(upgraded.find(item => item.name === builder)?.enabledFor, ['main'], 'the refresh keeps the grant');
});

test('the previous Workflow builder Skill gains round conclusions and keeps the grant', t => {
  const directory = mkdtempSync(join(tmpdir(), 'oep-default-skills-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const name = 'oep-workflow-builder';
  const shipped: [string, Buffer][] = [['LICENSE', readFileSync(`apps/adapter/default-skills/${name}/LICENSE`)],
    ['SKILL.md', readFileSync('tests/fixtures/upgrade/oep-workflow-builder-before-rounds.md')]];
  const path = join(directory, 'web.sqlite');
  skills(path);
  const previous = parseSkill(new Map(shipped));
  const db = new DatabaseSync(path);
  try {
    db.prepare("DELETE FROM capability_defaults WHERE name='oep-workflow-builder-round-conclusions-v1'").run();
    db.prepare('UPDATE installed_skills SET description=?,instructions=?,files=? WHERE name=?')
      .run(previous.description, previous.instructions, encoded(shipped), name);
  } finally { db.close(); }
  const upgraded = skills(path);
  assert.match(skillSource(path, name), /After each check, trial or assembly[\s\S]*When the loop ends/);
  assert.deepEqual(upgraded.find(item => item.name === name)?.enabledFor, ['main']);
});

test('set 7 adds the sales-interview Skill off for every assistant, also on an upgraded folder', t => {
  const directory = mkdtempSync(join(tmpdir(), 'oep-default-skills-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const name = 'sales-interview';
  assert.deepEqual(entries.filter(entry => entry.since === 7).map(({ name, enabled, source }) => ({ name, enabled, source })),
    [{ name, enabled: false, source: 'OEP · Sales interview' }]);
  const path = join(directory, 'web.sqlite');
  const fresh = skills(path);
  assert.deepEqual([fresh.find(item => item.name === name)?.bundled, fresh.find(item => item.name === name)?.enabledFor], [1, []]);
  const db = new DatabaseSync(path);
  try {
    db.prepare("DELETE FROM capability_defaults WHERE name='skills-v7'").run();
    db.prepare('DELETE FROM installed_skills WHERE name=?').run(name);
  } finally { db.close(); }
  const upgraded = skills(path);
  assert.deepEqual(upgraded.find(item => item.name === name)?.enabledFor, []);
  assert.match(skillSource(path, name), /要儲存這筆訪談紀錄嗎/);
  assert.match(skillSource(path, name), /oep_sales_interview_save/);
});

test('the previous Workflow builder Skill learns to suggest an assistant for conversations and keeps the grant', t => {
  const directory = mkdtempSync(join(tmpdir(), 'oep-default-skills-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const name = 'oep-workflow-builder';
  const shipped: [string, Buffer][] = [['LICENSE', readFileSync(`apps/adapter/default-skills/${name}/LICENSE`)],
    ['SKILL.md', readFileSync('tests/fixtures/upgrade/oep-workflow-builder-before-conversation.md')]];
  const path = join(directory, 'web.sqlite');
  skills(path);
  const previous = parseSkill(new Map(shipped));
  const db = new DatabaseSync(path);
  try {
    db.prepare("DELETE FROM capability_defaults WHERE name='oep-workflow-builder-conversation-v1'").run();
    db.prepare('UPDATE installed_skills SET description=?,instructions=?,files=? WHERE name=?')
      .run(previous.description, previous.instructions, encoded(shipped), name);
  } finally { db.close(); }
  assert.doesNotMatch(skillSource(path, name), /Not a Workflow: conversations/);
  const upgraded = skills(path);
  assert.match(skillSource(path, name), /Not a Workflow: conversations[\s\S]*業務訪談/);
  assert.deepEqual(upgraded.find(item => item.name === name)?.enabledFor, ['main']);
});
