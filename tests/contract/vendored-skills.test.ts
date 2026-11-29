import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { parseSkill } from '../../apps/adapter/src/runs/capability-library.ts';

const root = 'apps/adapter/default-skills';
type ManifestFile = { path: string; upstream: string | null; upstreamSha256: string | null; sha256: string; change: string };
type Manifest = {
  sources: Record<string, { repo: string; commit: string; license: string; copyright: string }>;
  skills: { name: string; source: string; upstreamPath: string; upstreamName?: string; license: string; files: ManifestFile[];
    excluded: { upstream: string; upstreamSha256: string; reason: string }[] }[];
  attachments: { skill: string; source: string; upstreamPath: string; license: string; files: ManifestFile[] }[];
};
const manifest = JSON.parse(readFileSync(join(root, 'third-party-skills.json'), 'utf8')) as Manifest;
const defaults = JSON.parse(readFileSync(join(root, 'defaults.json'), 'utf8')) as
  { name: string; enabled: boolean; source?: string; since?: number; category?: string }[];
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const tree = (folder: string): string[] => readdirSync(folder, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile()).map((entry) => relative(folder, join(entry.parentPath, entry.name)).replaceAll('\\', '/')).sort();
const packageOf = (name: string) => new Map(tree(join(root, name)).map((path) => [path, readFileSync(join(root, name, path))]));
const pins = {
  'alvinunreal/oh-my-opencode-slim': '45e2de3e607d61d43f2fc5c4ccedb6427bcd4127',
  'anthropics/skills': 'e4bb5d960d87126ff3b3a8af1a104b7db67560ba',
  'OthmanAdi/planning-with-files': 'fcd8e8c6657043b540e92665af2dff56237aa221',
  'obra/superpowers': '22f0b463e7a5e579904dd6211a520321035526f7',
  'addyosmani/agent-skills': 'e997ac5b9a74eab332d5e9793bb38a38c8cfdd74',
};
const expected = ['oh-my-opencode-slim', 'clonedeps', 'codemap', 'worktrees', 'deepwork', 'reflect', 'verification-planning', 'step-back',
  'slim-simplify', 'deanchor', 'ai-estimates', 'frontend-design', 'planning-with-files', 'verification-before-completion',
  'requesting-code-review', 'receiving-code-review', 'writing-plans', 'executing-plans', 'security-and-hardening',
  'deprecation-and-migration', 'incremental-implementation'];
// Remote download-and-run idioms that a bundled Skill must never carry.
const remoteExecution = [/\b(?:curl|wget)\b[^\n]*\|\s*(?:ba|z)?sh\b/i, /\bInvoke-Expression\b|\biex\s*[(`$]/i, /\bInvoke-WebRequest\b|\birm\s+https?:/i,
  /\bnpx\s+-y\b/i, /\beval\s*\(\s*(?:await\s+)?fetch\b/i];

test('the 21 upstream Skills are vendored at the pinned commits as set-3 defaults', () => {
  assert.deepEqual(Object.fromEntries(Object.values(manifest.sources).map(({ repo, commit }) => [repo, commit])), pins);
  assert.deepEqual(manifest.skills.map(({ name }) => name).sort(), [...expected].sort());
  assert.deepEqual(defaults.filter((entry) => entry.since === 3).map(({ name }) => name).sort(), [...expected].sort());
  for (const entry of defaults) assert.ok(entry.category, entry.name + ' has a category');
  // Coding and planning Skills, including the development-quality set, are on for Main by default.
  const on = ['planning-with-files', 'writing-plans', 'executing-plans', 'incremental-implementation', 'clonedeps', 'codemap', 'worktrees',
    'deepwork', 'oh-my-opencode-slim', 'deprecation-and-migration', 'verification-before-completion', 'requesting-code-review',
    'receiving-code-review', 'security-and-hardening'];
  assert.deepEqual(defaults.filter((entry) => entry.since === 3 && entry.enabled).map(({ name }) => name).sort(), on.sort());
  for (const skill of manifest.skills) {
    const source = manifest.sources[skill.source];
    assert.equal(defaults.find(({ name }) => name === skill.name)?.source, `${source.repo} · ${source.license}`, skill.name);
  }
});

test('every vendored Skill ships its exact reviewed files with license and attribution', () => {
  for (const skill of manifest.skills) {
    const folder = join(root, skill.name);
    const source = manifest.sources[skill.source];
    assert.deepEqual(tree(folder), skill.files.map(({ path }) => path).sort(), skill.name + ' file list');
    for (const file of skill.files) {
      const bytes = readFileSync(join(folder, file.path));
      assert.equal(sha256(bytes), file.sha256, skill.name + '/' + file.path);
      if (file.change === 'unchanged') assert.equal(file.sha256, file.upstreamSha256, skill.name + '/' + file.path + ' is upstream bytes');
      if (file.upstream) assert.ok(file.upstream.startsWith(skill.upstreamPath + '/'), file.upstream);
      assert.doesNotMatch(file.path, /\.(?:sh|ps1|psm1|py|mjs|cjs|js|ts|cmd|bat|exe|dll)$/i, 'no runnable file in ' + skill.name);
      const text = bytes.toString('utf8');
      for (const pattern of remoteExecution) assert.doesNotMatch(text, pattern, skill.name + '/' + file.path);
    }
    const license = readFileSync(join(folder, 'LICENSE'), 'utf8');
    if (source.license === 'MIT') {
      assert.ok(license.startsWith('MIT License'), skill.name);
      assert.match(license, /^Copyright \(c\) \d{4}/m, skill.name + ' copyright');
      if (!source.copyright.includes(' (')) assert.ok(license.includes(source.copyright), skill.name + ' copyright holder');
      assert.match(license, /Permission is hereby granted, free of charge/);
    } else {
      assert.equal(source.license, 'Apache-2.0');
      assert.match(license, /Apache License\s+Version 2\.0, January 2004/);
      assert.match(license, /END OF TERMS AND CONDITIONS/);
    }
    const attribution = readFileSync(join(folder, 'ATTRIBUTION.md'), 'utf8');
    for (const value of [source.repo, source.commit, skill.upstreamPath, source.license, source.copyright]) {
      assert.ok(attribution.includes(value), skill.name + ' attribution names ' + value);
    }
    for (const file of [...skill.files.filter((item) => item.upstream), ...skill.excluded]) {
      assert.ok(attribution.includes(file.upstream!) && attribution.includes(file.upstreamSha256!), skill.name + ' lists ' + file.upstream);
    }
  }
  const simplify = manifest.skills.find(({ name }) => name === 'slim-simplify')!;
  assert.equal(simplify.upstreamName, 'simplify');
  assert.match(readFileSync(join(root, 'slim-simplify/LICENSE'), 'utf8'), /Copyright \(c\) 2025 Addy Osmani/);
  assert.equal(simplify.license, 'MIT AND MIT');
  // The planning-with-files hook scripts and evaluation fixture are left out and recorded; so is the codemap unit test.
  const excluded = manifest.skills.flatMap(({ excluded }) => excluded.map(({ upstream }) => upstream));
  assert.ok(excluded.includes('src/skills/codemap/scripts/codemap.test.ts'));
  assert.ok(excluded.some((path) => path.startsWith('skills/planning-with-files/scripts/')));
  assert.ok(excluded.includes('skills/planning-with-files/evals/planning-with-files.eval.yaml'));
});

test('the Skill loader accepts every vendored SKILL.md without host hooks or tool grants', () => {
  for (const name of expected) {
    const files = packageOf(name);
    const skill = parseSkill(files);
    assert.equal(skill.name, name);
    assert.ok(skill.description.length > 20, name);
    // Skill cards show the description in normal UI, which keeps implementation terms out (tests/e2e/forbidden-shell-text.ts).
    assert.doesNotMatch(skill.description, /\b(?:soul\.md|MCP|stdio|SSH|HTTPS|HTTP Gateway|JSON|SQLite|Schema|IANA|UTF-8|SHA-256)\b/i, name);
    const head = /^---\n([\s\S]*?)\n---\n/.exec(files.get('SKILL.md')!.toString('utf8'))![1];
    const keys = head.split('\n').map((line) => /^([A-Za-z][\w-]*):/.exec(line)?.[1]).filter(Boolean);
    assert.deepEqual(keys.filter((key) => !['name', 'description', 'license', 'metadata'].includes(key!)), [], name + ' frontmatter keys');
    // Every OEP change to SKILL.md is the note, the rename or the dropped hooks; each one is visible in the file.
    const change = manifest.skills.find((item) => item.name === name)!.files.find(({ path }) => path === 'SKILL.md')!.change;
    assert.equal(skill.instructions.includes('> **OEP note.**'), change.includes('OEP note'), name);
  }
  for (const name of ['clonedeps', 'codemap', 'worktrees', 'executing-plans', 'planning-with-files', 'deepwork', 'reflect']) {
    assert.match(readFileSync(join(root, name, 'SKILL.md'), 'utf8'), /> \*\*OEP note\.\*\*[^\n]*(?:terminal|Session Mode)/, name);
  }
  const planning = /^---\n([\s\S]*?)\n---\n/.exec(readFileSync(join(root, 'planning-with-files/SKILL.md'), 'utf8'))![1];
  assert.doesNotMatch(planning, /^hooks:|^allowed-tools:|skill-hook\.sh|type: command/m);
});

test('the Hermes debugging Skill links the superpowers references and ships their license', () => {
  const attachments = manifest.attachments.find(({ skill }) => skill === 'hermes-systematic-debugging')!;
  assert.equal(manifest.sources[attachments.source].commit, pins['obra/superpowers']);
  const folder = join(root, 'hermes-systematic-debugging');
  assert.deepEqual(tree(folder), ['LICENSE', 'SKILL.md', ...attachments.files.map(({ path }) => path)].sort());
  for (const file of attachments.files) assert.equal(sha256(readFileSync(join(folder, file.path))), file.sha256, file.path);
  assert.deepEqual(attachments.files.filter((file) => file.upstream).map(({ upstream }) => upstream!.split('/').pop()).sort(),
    ['condition-based-waiting-example.ts', 'condition-based-waiting.md', 'defense-in-depth.md', 'find-polluter.sh', 'root-cause-tracing.md']);
  assert.match(readFileSync(join(folder, 'references/SUPERPOWERS-LICENSE'), 'utf8'), /^MIT License\n\nCopyright \(c\) 2025 Jesse Vincent/);
  const skill = readFileSync(join(folder, 'SKILL.md'), 'utf8');
  for (const path of ['references/root-cause-tracing.md', 'references/defense-in-depth.md', 'references/condition-based-waiting.md',
    'references/condition-based-waiting-example.ts.txt', 'references/find-polluter.sh.txt']) {
    assert.ok(skill.includes('`' + path + '`'), path);
    assert.ok(existsSync(join(folder, path)), path);
  }
  assert.match(skill, /On Windows, follow the steps above with the project's own test command/);
  const loaded = parseSkill(packageOf('hermes-systematic-debugging'));
  assert.match(loaded.instructions, /- references\/root-cause-tracing\.md/);
});

test('slim-simplify and every other default Skill name is unique and valid', () => {
  const names = defaults.map(({ name }) => name);
  assert.equal(new Set(names).size, names.length);
  for (const name of names) assert.match(name, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
  assert.ok(names.includes('slim-simplify'));
  assert.ok(!names.includes('simplify'));
  assert.ok(!existsSync(join(root, 'simplify')));
  const folders = readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map(({ name }) => name);
  assert.equal(folders.filter((name) => name === 'slim-simplify').length, 1);
  for (const name of folders) assert.equal(parseSkill(packageOf(name)).name, name, 'folder and Skill name agree for ' + name);
});
