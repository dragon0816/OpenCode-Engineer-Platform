import { unzipSync } from 'fflate';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { crc32 } from 'node:zlib';
import { inc, rsort, valid } from 'semver';
import { parseDocument, stringify } from 'yaml';
import { atRepo } from '../../../launcher/src/paths.ts';
import { bufferSource, centralDirectory } from '../agent-plugins/files.ts';
import { isOfficeTarget } from './office-input.ts';
import { HttpError } from '../http/errors.ts';
import { payloadPath } from '../plugins/zip.ts';
import { batchWorkspaceChecks, canonicalWorkspaceDirectory, checkDirectory, openWorkspaceFile } from './workspace.ts';

export const skillZipLimit = 16 * 1024 * 1024;
const expandedLimit = 32 * 1024 * 1024;
const perFileLimit = 8 * 1024 * 1024;
const skillTextLimit = 256 * 1024;
const maxFiles = 300;
const skillResourceLimit = 64 * 1024;
const skillName = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const skillHeader = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;
export const skillDiscovery = 'oep-skill-library';
const decoder = new TextDecoder('utf-8', { fatal: true });
type Files = Map<string, Uint8Array>;
type Skill = { name: string; description: string; instructions: string };
type StoredSkill = Skill & { source: string; bundled: number };
type SkillRevision = { name: string; revision: number; state: 'draft' | 'checked' | 'installed' | 'previous' | 'discarded';
  base_digest: string; description: string; source_md: string };
export type ShareOrigin = { binding: string; family: string; identity: string; sha256: string };
export type ShareContent = { kind: 'skill'; name: string; files: Files } | { kind: 'workflow'; bytes: Uint8Array };
export type ShareReceipt = { family: string; identity: string; kind: ShareContent['kind']; source_sha: string; local_id: string; local_sha: string };
const shareConflict = () => new HttpError(409, 'share-install-conflict');
const invalidSkill = () => new HttpError(400, 'skill-package-invalid');
const readableResource = (name: string) => payloadPath(name) && name !== 'SKILL.md' && /\.(?:md|txt|json|csv|tsv|ya?ml|toml)$/i.test(name);

export function skillResourceArgs(args: Record<string, unknown>): args is { skill: string; resource: string } {
  return Object.keys(args).length === 2 && typeof args.skill === 'string' && args.skill.length <= 64 && skillName.test(args.skill) &&
    typeof args.resource === 'string' && readableResource(args.resource);
}

export function parseSkill(files: Files): Skill {
  const readme = files.get('SKILL.md');
  if (!readme || readme.byteLength > skillTextLimit) throw invalidSkill();
  let text: string;
  try { text = decoder.decode(readme); }
  catch { throw invalidSkill(); }
  const frontmatter = skillHeader.exec(text);
  if (!frontmatter) throw new HttpError(400, 'skill-frontmatter-invalid');
  try {
    const document = parseDocument(frontmatter[1], { schema: 'core', uniqueKeys: true });
    if (document.errors.length || document.warnings.length) throw new Error('Invalid YAML');
    const { name, description } = document.toJS({ maxAliasCount: 0 }) ?? {};
    if (typeof name !== 'string' || name.length > 64 || !skillName.test(name) || !payloadPath(name) ||
      typeof description !== 'string' || !description.trim() || [...description].length > 1024 ||
      !text.slice(frontmatter[0].length).trim()) throw new Error('Invalid skill fields');
    // Rebuild the runtime metadata to prevent imported settings from modifying OpenCode discovery.
    const resources = [...files].filter(([path, bytes]) => readableResource(path) && bytes.byteLength <= skillResourceLimit)
      .map(([path]) => path).sort().slice(0, 20);
    const hint = resources.length ? `\n\nUse oep_file_read with skill "${name}" and resource set to the relative path to read an installed reference.\n` +
      resources.map((path) => `- ${path}`).join('\n') + '\n' : '';
    return { name, description, instructions: `---\n${stringify({ name, description })}---\n${text.slice(frontmatter[0].length)}${hint}` };
  } catch { throw new HttpError(400, 'skill-frontmatter-invalid'); }
}

export function readSkillFolder(folder: string) {
  try {
    const root = canonicalWorkspaceDirectory(folder);
    const files: Files = new Map();
    let total = 0;
    let entries = 0;
    function visit(prefix: string) {
      checkDirectory(join(root, prefix));
      for (const entry of readdirSync(join(root, prefix), { withFileTypes: true })) {
        const name = prefix + entry.name;
        if (++entries > maxFiles || !payloadPath(name)) throw invalidSkill();
        if (entry.isDirectory()) { visit(name + '/'); continue; }
        if (!entry.isFile()) throw invalidSkill();
        const { data } = openWorkspaceFile(root, name, Math.min(perFileLimit, expandedLimit - total));
        total += data.length;
        files.set(name, data);
      }
    }
    visit('');
    return files;
  } catch { throw invalidSkill(); }
}

export function readSkillZip(bytes: Uint8Array) {
  if (bytes.length > skillZipLimit) throw invalidSkill();
  try {
    // ZIP64 and symlink entries are refused before extraction, as for agent plugins (agent-plugins/files.ts).
    const records = centralDirectory(bufferSource(bytes));
    const checksums = new Map(records.map(({ name, crc }) => [name, crc]));
    let total = 0;
    const names = new Set<string>();
    const declared = new Map<string, number>();
    const files = Object.entries(unzipSync(bytes, { filter({ name, originalSize, size }) {
      const directory = name.endsWith('/');
      const path = directory ? name.slice(0, -1) : name;
      const key = path.toLowerCase();
      // A STORED entry is copied at its stored size, a DEFLATE one into a buffer of its declared size: check both.
      const largest = Math.max(size, originalSize);
      total += largest;
      if (!payloadPath(path) || names.has(key) || names.size === maxFiles || largest > perFileLimit || total > expandedLimit ||
        path.split('/').some((part) => ['__proto__', 'prototype', 'constructor'].includes(part.toLowerCase())) || directory && originalSize) {
        throw invalidSkill();
      }
      names.add(key);
      declared.set(name, originalSize);
      return !directory;
    } }));
    // A spoofed size cuts or pads the data without an error from the extractor; its length and CRC-32 then disagree.
    for (const [name, data] of files) {
      if (data.length !== declared.get(name) || crc32(data) !== checksums.get(name)) throw invalidSkill();
    }
    const root = files.some(([name]) => name === 'SKILL.md') ? '' : `${files[0]?.[0].split('/')[0]}/`;
    if (files.some(([name]) => !name.startsWith(root)) || !files.some(([name]) => name === root + 'SKILL.md')) throw invalidSkill();
    return new Map(files.map(([name, data]) => [name.slice(root.length), data]));
  } catch { throw invalidSkill(); }
}

type RecordValue = Record<string, unknown>;
const record = (value: unknown): RecordValue | undefined => value && typeof value === 'object' && !Array.isArray(value)
  ? value as RecordValue : undefined;
const workflowIdentity = /^[a-z0-9][a-z0-9_.-]{0,127}$/i;
const versionPattern = /^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/;
export function workflowRef(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const match = /^([^/]+)\/([^@]+)@(.+)$/.exec(value);
    if (match) return workflowRef({ namespace: match[1], name: match[2], version: match[3] });
  }
  const identity = record(value);
  if (typeof identity?.namespace === 'string' && workflowIdentity.test(identity.namespace) &&
    typeof identity.name === 'string' && workflowIdentity.test(identity.name) && typeof identity.version === 'string' &&
    identity.version.length <= 80 && versionPattern.test(identity.version)) return `${identity.namespace}/${identity.name}@${identity.version}`;
  return undefined;
}

export function workflowCapabilityRef(value: unknown) {
  if (typeof value === 'string' && isOfficeTarget(value)) return value;
  const ref = workflowRef(value);
  const major = ref?.replace(/@1\.0\.0$/, '@1');
  return major && isOfficeTarget(major) ? major : ref;
}

export function readWorkflow(bytes: Uint8Array) {
  try {
    const definition = record(JSON.parse(decoder.decode(bytes)));
    const id = workflowRef(record(definition?.metadata)?.identity);
    const { description, steps, parameters = [], kind = 'workflow' } = definition ?? {};
    if (!definition || !id || kind !== 'workflow' || typeof description !== 'string' || !description.trim() || !Array.isArray(steps) ||
      !steps.length || !steps.every((step) => workflowCapabilityRef(record(step)?.capability ?? step)) || !Array.isArray(parameters) ||
      !parameters.every((param) => typeof record(param)?.name === 'string')) throw new Error('Invalid workflow');
    return { id, description, steps, parameters, definition };
  } catch { throw new HttpError(400, 'workflow-package-invalid'); }
}

type DefaultSkill = { name: string; enabled: boolean; source?: string; since?: number; category?: string };
// Each default-set version is seeded once; see defaults.json "since".
const defaultSkillSets = [1, 2, 3, 4, 5, 6, 7];
let defaultSkillList: DefaultSkill[] | undefined;
const defaultSkills = () => defaultSkillList ??=
  JSON.parse(readFileSync(atRepo('apps/adapter/default-skills/defaults.json'), 'utf8')) as DefaultSkill[];
const keptDefaultPrefix = 'skill-default-kept:';

function bundledSkillFiles(name: string) {
  const files: Files = new Map();
  const rootSkill = atRepo('apps/adapter/default-skills/' + name);
  for (const file of readdirSync(rootSkill, { recursive: true, withFileTypes: true })) {
    if (!file.isFile()) continue;
    const path = join(file.parentPath, file.name);
    files.set(relative(rootSkill, path).replaceAll('\\', '/'), readFileSync(path));
  }
  return files;
}

type BundledRefresh = { marker: string; name: string; source: string; original: Record<string, string>; optIn?: boolean };
// 1.0.18 adds the superpowers reference files to the Hermes debugging Skill. Only the untouched 1.0.17 copy is refreshed.
const bundledRefreshes: readonly BundledRefresh[] = [{
  marker: 'sde-weekly-report-workflow-guidance-v1', name: 'sde-weekly-report', source: 'AEP · SDE weekly report', optIn: true,
  original: { 'SKILL.md': 'fe7ec5bd150e08720f186d3a2fa5c5e9d8a711b994470b65467a9211ef3cbdb2' },
}, {
  marker: 'hermes-systematic-debugging-references-v1', name: 'hermes-systematic-debugging', source: 'AEP · Hermes Skill Pack',
  original: {
    LICENSE: '821556e6336796450ab852d375117b48a4887e71d255794fd6318d99982a5ab6',
    'SKILL.md': '68515bde3df2f790ae52d98778aa0d4ecbf2754c70160550f558279cdcc06bec',
  },
}, {
  // 1.0.18 points the Skill creator guide at the capability builder tools. Only the untouched 1.0.17 copy is refreshed.
  marker: 'oep-skill-creator-builder-v1', name: 'oep-skill-creator', source: 'OEP · AEP creator guidance',
  original: {
    LICENSE: '01c69e7cadeefaa67db3d964fad9c844996627ad823eff1da1315d525f550075',
    'SKILL.md': 'f167ebf7540e3ab77b8761ca4c44f7a498d501a7eaa92f44c3c4a4626876a02e',
  },
}, {
  // Secure secret entry tells the Doctor Skill about oep_request_secret. Only the untouched 1.0.18/1.0.19 copy is refreshed.
  marker: 'oep-doctor-secret-entry-v1', name: 'oep-doctor', source: 'OEP · Doctor',
  original: { 'SKILL.md': 'd7491f24ec6bb0db96ac9619107802cf1fe81829ed6725d5fadb3a73eaca32ca' },
}, {
  // 1.0.23 runs external helpers directly, so the Doctor Skill no longer offers a helper setup command. Only the untouched
  // 1.0.20-1.0.22 copy is refreshed.
  marker: 'oep-doctor-direct-helpers-v1', name: 'oep-doctor', source: 'OEP · Doctor',
  original: { 'SKILL.md': '90285c0c8a8bdfbb598ab26df292cba7e86a0b084d058c2a42252791c4151e1f' },
}, {
  marker: 'oep-doctor-help-v1', name: 'oep-doctor', source: 'OEP · Doctor',
  original: { 'SKILL.md': '07ac4c5433e27c41dc968582f2cc1665fbc2b07cd55bd45ce9cab273ef52eae7' },
}, {
  // 1.0.21 teaches the Workflow builder Office steps (B1-A) and OCR, field extraction and website steps (B1-B).
  // Only the untouched 1.0.18 copy is refreshed.
  marker: 'oep-workflow-builder-ocr-web-v1', name: 'oep-workflow-builder', source: 'OEP · Capability builder',
  original: {
    LICENSE: '01c69e7cadeefaa67db3d964fad9c844996627ad823eff1da1315d525f550075',
    'SKILL.md': '17367d67b2fd08bc6ed252707099e8393c36d0c0dea0b2f3017214d5b857e5d7',
  },
}, {
  marker: 'oep-workflow-builder-sales-sop-v1', name: 'oep-workflow-builder', source: 'OEP · Capability builder',
  original: {
    LICENSE: '01c69e7cadeefaa67db3d964fad9c844996627ad823eff1da1315d525f550075',
    'SKILL.md': '209dab08138423063df8f0c1fda77ae1a8fc95d6879eeb2a38cf9b3922249de8',
  },
}, {
  // The owner directive of 2026-11-30 drops Office permissions, website allowlists and the mandatory checkpoints from the
  // builder text. Only the untouched copy from a pre-release 1.0.22 build is refreshed; 1.0.21 copies take the line above.
  marker: 'oep-workflow-builder-no-gates-v1', name: 'oep-workflow-builder', source: 'OEP · Capability builder',
  original: {
    LICENSE: '01c69e7cadeefaa67db3d964fad9c844996627ad823eff1da1315d525f550075',
    'SKILL.md': '61d80f1f59f38941e1e6e788b7a6cdc2690412475d90f81d52096d0bdd90e9c2',
  },
}, {
  // 1.0.33 points the builder at the sales-orders template, parts writes (append) and checking until pass (live A4).
  // Only the untouched copy shipped by 1.0.22 to 1.0.32 is refreshed.
  marker: 'oep-workflow-builder-sales-template-v1', name: 'oep-workflow-builder', source: 'OEP · Capability builder',
  original: {
    LICENSE: '01c69e7cadeefaa67db3d964fad9c844996627ad823eff1da1315d525f550075',
    'SKILL.md': 'f8fd7dca71f82ed366f8c0729e35b6dcad41f2db17a425208078155fe4b8f524',
  },
}, {
  // The release after 1.0.34 teaches oep_build_from_template, oep_build_patch, signed-in browser sessions and conversation-wide attachment IDs
  // (live A4 on 1.0.34). Only the untouched copy shipped by 1.0.33 and 1.0.34 is refreshed.
  marker: 'oep-workflow-builder-from-template-v1', name: 'oep-workflow-builder', source: 'OEP · Capability builder',
  original: {
    LICENSE: '01c69e7cadeefaa67db3d964fad9c844996627ad823eff1da1315d525f550075',
    'SKILL.md': '550b33b8a5fac69b4dcc805bf8c299ebd324c4424c5ab03a34d967e1e7540c74',
  },
}, {
  // The release after 1.0.36 plans SOP requests first (oep_build_plan, plan card, oep_build_assemble; proposal SOP
  // plan-then-build). Only the untouched copy shipped by 1.0.36 is refreshed.
  marker: 'oep-workflow-builder-plan-first-v1', name: 'oep-workflow-builder', source: 'OEP · Capability builder',
  original: {
    LICENSE: '01c69e7cadeefaa67db3d964fad9c844996627ad823eff1da1315d525f550075',
    'SKILL.md': 'fe44444966c13000574073221dd16fbc7b7ceb5c2396fefd8531ff3dd3bd26df',
  },
}, {
  // The release after 1.0.38 makes the builder wait after a plan unless the owner's own message says to build directly, and
  // map every plan step to its Workflow step (field report on 1.0.38). Only the untouched copy shipped by 1.0.37 and 1.0.38
  // is refreshed.
  marker: 'oep-workflow-builder-plan-wait-v1', name: 'oep-workflow-builder', source: 'OEP · Capability builder',
  original: {
    LICENSE: '01c69e7cadeefaa67db3d964fad9c844996627ad823eff1da1315d525f550075',
    'SKILL.md': '64c46391e39f588113d0a2f1372e6acce0edeb5941f10f1242b21789e305e035',
  },
}, {
  marker: 'oep-workflow-builder-round-conclusions-v1', name: 'oep-workflow-builder', source: 'OEP · Capability builder',
  original: {
    LICENSE: '01c69e7cadeefaa67db3d964fad9c844996627ad823eff1da1315d525f550075',
    'SKILL.md': '192ee7a8fe07242f34733df8d1ca088a7a05dcd299474ac34722fbeca59f125e',
  },
}, {
  // The release after 1.0.57 teaches the Outlook mail and calendar tools (owner decisions 2026-12-10). Only the untouched
  // copy shipped by 1.0.23 to 1.0.57 is refreshed.
  marker: 'oep-office-automation-outlook-mail-v1', name: 'oep-office-automation', source: 'OEP · Office automation',
  original: {
    LICENSE: '01c69e7cadeefaa67db3d964fad9c844996627ad823eff1da1315d525f550075',
    'SKILL.md': 'e15b0f64c8b7e16149adebf011ec1f8dff64a1f243805f9be24a2844ecee0fc6',
  },
}, {
  // The release after 1.0.58 adds the PowerShell fallback for failed Outlook tools (owner decision 2026-12-10, Main's
  // full terminal). Only the untouched copy shipped with the Outlook mail section is refreshed.
  marker: 'oep-office-automation-terminal-fallback-v1', name: 'oep-office-automation', source: 'OEP · Office automation',
  original: {
    LICENSE: '01c69e7cadeefaa67db3d964fad9c844996627ad823eff1da1315d525f550075',
    'SKILL.md': 'd77dca7433da0103d27d6c33349a52a51bdfceea3b57a7b6f73d7ed4514f7668',
  },
}, {
  // 1.0.60 tells the builder that a request to converse and ask for missing information is a bot or Skill, not a
  // Workflow (owner request 2026-12-11, 業務訪談). Only the untouched copy shipped before 1.0.60 is refreshed.
  marker: 'oep-workflow-builder-conversation-v1', name: 'oep-workflow-builder', source: 'OEP · Capability builder',
  original: {
    LICENSE: '01c69e7cadeefaa67db3d964fad9c844996627ad823eff1da1315d525f550075',
    'SKILL.md': 'ccf3f925278dea6c92b595fed287108b8b5cf879bc22c60c6217dadc534d6ebb',
  },
}];

function terminalSkillRefreshes(): BundledRefresh[] {
  const { skills } = JSON.parse(readFileSync(atRepo('apps/adapter/default-skills/third-party-skills.json'), 'utf8')) as {
    skills: { name: string; files: { path: string; sha256: string; preTerminalSha256?: string }[] }[];
  };
  return skills.flatMap(({ name, files }) => {
    if (!files.some(file => file.preTerminalSha256)) return [];
    const source = defaultSkills().find(skill => skill.name === name)?.source;
    if (!source) throw new Error('Bundled terminal Skill is missing its source');
    const original = Object.fromEntries(files.map(({ path, sha256, preTerminalSha256 }) => [path, preTerminalSha256 ?? sha256]));
    return [{ marker: 'isolated-terminal-skill-v1:' + name, name, source, original }];
  });
}

const visibleWorkflow = `NOT EXISTS (SELECT 1 FROM share_installations WHERE kind='workflow' AND local_id=w.id
  GROUP BY local_id HAVING MAX(active)=0) AND NOT EXISTS (SELECT 1 FROM workflow_revisions WHERE workflow_id=w.id AND discarded=1)`;
const digestText = (text: string) => createHash('sha256').update(text).digest('hex');

/** Names plugin Skills never take: every bundled default Skill, also one the owner removed (a later seed may add it). */
export const reservedSkillNames = () => defaultSkills().map(({ name }) => name);

export class CapabilityLibrary {
  private readonly db: DatabaseSync;
  private readonly transaction: <T>(operation: () => T) => T;
  private hasPluginSkills?: boolean;

  constructor(db: DatabaseSync, transaction: <T>(operation: () => T) => T) {
    this.db = db;
    this.transaction = transaction;
  }

  private saveSkill(files: Files, source: string, bundled: boolean) {
    const skill = parseSkill(files);
    // A plugin Skill already uses this name (its projection avoided every installed name when it was made).
    if (this.pluginSkills() && this.db.prepare('SELECT 1 FROM agent_plugin_skills WHERE name=?').get(skill.name)) {
      return { name: skill.name, inserted: false };
    }
    const contents = JSON.stringify([...files].map(([name, bytes]) => [name, Buffer.from(bytes).toString('base64')]));
    const result = this.db.prepare('INSERT OR IGNORE INTO installed_skills VALUES (?,?,?,?,?,?)')
      .run(skill.name, skill.description, source, Number(bundled), skill.instructions, contents);
    return { name: skill.name, inserted: Boolean(result.changes) };
  }

  /**
   * Installs the bundled default Skills once per default-set version. A new version (the "since" field in defaults.json)
   * adds its Skills on upgrade without touching Skills the owner already has, including removed or edited defaults.
   */
  seed() {
    this.transaction(() => {
      const marker = this.db.prepare('INSERT OR IGNORE INTO capability_defaults VALUES (?)').run('oep-doctor-v1');
      if (!marker.changes) return;
      const saved = this.saveSkill(readSkillFolder(atRepo('apps/adapter/default-skills/oep-doctor')), 'OEP · Doctor', true);
      if (saved.inserted) this.enable('main', saved.name, true);
    });
    const done = (marker: string) => Boolean(this.db.prepare('SELECT 1 FROM capability_defaults WHERE name=?').get(marker));
    const pending = defaultSkillSets.filter(version => !done('skills-v' + version));
    for (const version of pending) this.transaction(() => {
      const marker = this.db.prepare('INSERT OR IGNORE INTO capability_defaults VALUES (?)').run('skills-v' + version);
      if (!marker.changes) return;
      for (const entry of defaultSkills().filter(item => (item.since ?? 1) === version)) {
        const { name, inserted } = this.saveSkill(bundledSkillFiles(entry.name), entry.source ?? 'AEP · Hermes Skill Pack', true);
        if (name !== entry.name) throw new Error('Bundled skill name mismatch');
        if (entry.enabled && inserted) this.enable('main', name, true);
        if (!inserted) this.db.prepare(`INSERT OR IGNORE INTO capability_defaults SELECT ? FROM installed_skills
          WHERE name=? AND bundled=0`).run(keptDefaultPrefix + name, name);
      }
    });
    for (const refresh of [...bundledRefreshes, ...terminalSkillRefreshes()]) {
      if (!done(refresh.marker)) this.transaction(() => {
        if (this.db.prepare('INSERT OR IGNORE INTO capability_defaults VALUES (?)').run(refresh.marker).changes) this.refreshBundled(refresh);
      });
    }
  }

  /**
   * Replaces a bundled Skill with its current package only while the stored copy is still the exact original that an
   * earlier release installed (by default or via a bundle import), never revised or shared, with every file byte-identical.
   * Grants stay as they are.
   */
  private refreshBundled({ name, source, original, optIn }: BundledRefresh) {
    const row = this.db.prepare('SELECT source,bundled,files FROM installed_skills WHERE name=?').get(name) as
      { source: string; bundled: number; files: string } | undefined;
    if (!row || row.bundled !== (optIn ? 0 : 1) || row.source !== source ||
      this.db.prepare('SELECT 1 FROM skill_revisions WHERE name=?').get(name) ||
      this.db.prepare("SELECT 1 FROM share_installations WHERE kind='skill' AND local_id=?").get(name)) return;
    const stored = JSON.parse(row.files) as [string, string][];
    const expected = Object.entries(original);
    if (stored.length !== expected.length || !stored.every(([path, bytes]) =>
      original[path] === createHash('sha256').update(Buffer.from(bytes, 'base64')).digest('hex'))) return;
    const files = bundledSkillFiles(name);
    const skill = parseSkill(files);
    if (skill.name !== name) throw new Error('Bundled skill name mismatch');
    const contents = JSON.stringify([...files].map(([path, bytes]) => [path, Buffer.from(bytes).toString('base64')]));
    this.db.prepare('UPDATE installed_skills SET description=?,instructions=?,files=? WHERE name=? AND files=?')
      .run(skill.description, skill.instructions, contents, name, row.files);
  }

  defaultGeneration() {
    const entries = this.db.prepare("SELECT name FROM capability_defaults WHERE name GLOB 'skills-v[0-9]*'").all();
    return Math.max(0, ...entries.map(({ name }) => Number(String(name).slice('skills-v'.length)) || 0));
  }

  install(files: Files, source: string) {
    if (!this.saveSkill(files, source, false).inserted) throw new HttpError(409, 'skill-already-installed');
  }

  list(assistants: readonly { id: string; name: string; builtin?: 'main' | 'bi' | null }[]) {
    const skills = this.db.prepare(`SELECT s.name,s.description,s.source,s.bundled,COALESCE(r.revision,1) AS revision,
      EXISTS(SELECT 1 FROM capability_defaults d WHERE d.name=? || s.name) AS keptDefault
      FROM installed_skills s LEFT JOIN skill_revisions r ON r.name=s.name AND r.state='installed' ORDER BY s.name`)
      .all(keptDefaultPrefix) as (Omit<StoredSkill, 'instructions'> & { revision: number; keptDefault: number })[];
    const drafts = this.db.prepare("SELECT name,revision,state,description FROM skill_revisions WHERE state IN ('draft','checked') ORDER BY name").all();
    const grants = this.db.prepare("SELECT capability_id AS name,agent_id AS id FROM agent_capabilities WHERE kind='skill' AND enabled=1")
      .all() as { name: string; id: string }[];
    // Built-in Skills carry their category and their place in defaults.json, which lists them grouped by category.
    const defaults = defaultSkills();
    const placement = (skill: { name: string; bundled: number }) => {
      const order = skill.bundled ? defaults.findIndex(({ name }) => name === skill.name) : -1;
      return order < 0 ? {} : { category: defaults[order].category, order };
    };
    return { skills: skills.map(({ keptDefault, ...skill }) => ({ ...skill, ...placement(skill), keptDefault: Boolean(keptDefault),
      enabledFor: grants.filter(({ name }) => name === skill.name).map(({ id }) => id) })),
    drafts, assistants, pluginSkills: this.pluginSkillList() };
  }

  skillDetail(name: string) {
    const { files, instructions } = this.skillPackage(name);
    return { instructions: instructions.replace(/^---\n[\s\S]*?\n---\n/, '').trim(),
      resources: [...files.keys()].filter(readableResource),
      editable: !this.sharedSkill(name),
      revisions: this.db.prepare("SELECT revision,state FROM skill_revisions WHERE name=? AND state<>'discarded' ORDER BY revision DESC").all(name) };
  }

  /** An installed Skill's own files for 匯出成檔案 (capability-files.ts). Agent grants and revisions stay here. */
  exportableSkill(name: string) {
    const row = this.db.prepare('SELECT bundled FROM installed_skills WHERE name=?').get(name);
    if (!row) throw new HttpError(404, 'skill-or-assistant-missing');
    const { files, description } = this.skillPackage(name);
    return { name, description, files, bundled: Boolean(row.bundled) };
  }

  /** Read-only view of an installed Skill's SKILL.md for the builder. Missing or Share Platform Skills return undefined. */
  installedSkillSource(name: string) {
    if (!this.db.prepare('SELECT 1 FROM installed_skills WHERE name=?').get(name) || this.sharedSkill(name)) return;
    return this.skillPackage(name).source;
  }

  private sharedSkill(name: string) {
    return Boolean(this.db.prepare("SELECT 1 FROM share_installations WHERE kind='skill' AND local_id=? AND active=1").get(name));
  }

  private skillPackage(name: string) {
    const row = this.db.prepare('SELECT files,instructions,description FROM installed_skills WHERE name=?').get(name);
    if (!row) throw new HttpError(404, 'skill-or-assistant-missing');
    const files: Files = new Map((JSON.parse(String(row.files)) as [string, string][])
      .map(([path, bytes]) => [path, Buffer.from(bytes, 'base64')]));
    return { files, source: decoder.decode(files.get('SKILL.md')), instructions: String(row.instructions), description: String(row.description) };
  }

  skillRevision(name: string, revision: number) {
    const row = this.db.prepare("SELECT * FROM skill_revisions WHERE name=? AND revision=? AND state<>'discarded'").get(name, revision) as SkillRevision | undefined;
    if (!row) throw new HttpError(404, 'skill-or-assistant-missing');
    const header = skillHeader.exec(row.source_md);
    if (!header) throw invalidSkill();
    return { revision, state: row.state, source: row.source_md, digest: digestText(row.source_md),
      description: row.description, procedure: row.source_md.slice(header[0].length).replaceAll('\r\n', '\n') };
  }

  reviseSkill(name: string) {
    return this.transaction(() => {
      const { source, description } = this.skillPackage(name);
      if (this.sharedSkill(name)) throw new HttpError(409, 'revision-source-readonly');
      const current = this.localDigest('skill', name)!;
      const open = this.db.prepare("SELECT revision FROM skill_revisions WHERE name=? AND state IN ('draft','checked')").get(name);
      if (open) return this.skillRevision(name, Number(open.revision));
      this.db.prepare(`INSERT OR IGNORE INTO skill_revisions VALUES (?,1,'installed',?,?,?)`).run(name, current, description, source);
      const version = Number(this.db.prepare('SELECT MAX(revision) AS revision FROM skill_revisions WHERE name=?').get(name)?.revision) + 1;
      this.db.prepare("INSERT INTO skill_revisions VALUES (?,?,'draft',?,?,?)").run(name, version, current, description, source);
      return this.skillRevision(name, version);
    });
  }

  editSkillRevision(name: string, revision: number, action: 'save' | 'check' | 'approve' | 'discard', digest: unknown, source: unknown) {
    return this.transaction(() => {
      const draft = this.db.prepare("SELECT * FROM skill_revisions WHERE name=? AND revision=? AND state IN ('draft','checked')")
        .get(name, revision) as SkillRevision | undefined;
      if (!draft || digest !== digestText(draft.source_md)) throw new HttpError(409, 'revision-conflict');
      if (action === 'discard') {
        this.db.prepare("UPDATE skill_revisions SET state='discarded',description='',source_md='' WHERE name=? AND revision=?")
          .run(name, revision);
        return null;
      }
      if (this.sharedSkill(name)) throw new HttpError(409, 'revision-source-readonly');
      if (draft.base_digest !== this.localDigest('skill', name)) throw new HttpError(409, 'revision-conflict');
      const installed = this.skillPackage(name);
      const text = action === 'save' ? this.editSkillSource(draft.source_md, source) : draft.source_md;
      if (typeof text !== 'string' || !text.isWellFormed() || Buffer.byteLength(text) > skillTextLimit) throw invalidSkill();
      const previousSkill = parseSkill(installed.files);
      installed.files.set('SKILL.md', Buffer.from(text));
      const parsed = parseSkill(installed.files);
      if (parsed.name !== name) throw new HttpError(400, 'skill-frontmatter-invalid');
      if (action !== 'save' && parsed.instructions.replaceAll('\r\n', '\n') === previousSkill.instructions.replaceAll('\r\n', '\n')) {
        throw new HttpError(409, 'revision-unchanged');
      }
      if (action === 'approve') {
        if (draft.state !== 'checked') throw new HttpError(409, 'skill-revision-check-required');
        const files = JSON.stringify([...installed.files].map(([path, bytes]) => [path, Buffer.from(bytes).toString('base64')]));
        this.db.prepare('UPDATE installed_skills SET description=?,instructions=?,files=? WHERE name=?')
          .run(parsed.description, parsed.instructions, files, name);
        this.db.prepare("UPDATE skill_revisions SET state='previous' WHERE name=? AND state='installed'").run(name);
        this.db.prepare("UPDATE skill_revisions SET state='installed' WHERE name=? AND revision=?").run(name, revision);
      } else {
        this.db.prepare('UPDATE skill_revisions SET source_md=?,state=?,description=? WHERE name=? AND revision=?')
          .run(text, action === 'check' ? 'checked' : 'draft', parsed.description, name, revision);
      }
      return this.skillRevision(name, revision);
    });
  }

  private editSkillSource(original: string, edited: unknown) {
    if (typeof edited === 'string') return edited;
    const values = record(edited);
    const header = skillHeader.exec(original);
    if (!header || typeof values?.description !== 'string' || typeof values.procedure !== 'string' ||
        !values.description.isWellFormed() || !values.procedure.isWellFormed() || !values.procedure.trim() ||
        [...values.description].length > 1024 || Buffer.byteLength(values.procedure) > skillTextLimit) throw invalidSkill();
    const document = parseDocument(header[1], { schema: 'core', uniqueKeys: true });
    document.set('description', values.description);
    return `---\n${String(document)}---\n${values.procedure}`;
  }

  enable(assistant: string, name: string, enabled: boolean) {
    const result = this.db.prepare(`INSERT INTO agent_capabilities(agent_id,kind,capability_id,enabled)
      SELECT a.id,'skill',s.name,? FROM agents a, installed_skills s WHERE a.id=? AND a.state='active' AND s.name=?
      ON CONFLICT(agent_id,kind,capability_id) DO UPDATE SET enabled=excluded.enabled`).run(Number(enabled), assistant, name);
    if (!result.changes) throw new HttpError(404, 'skill-or-assistant-missing');
  }

  remove(name: string) {
    this.transaction(() => {
      this.deleteSkill(name);
      this.db.prepare("UPDATE share_installations SET active=0 WHERE kind='skill' AND local_id=? AND active=1").run(name);
    });
  }

  private deleteSkill(name: string) {
    if (!this.db.prepare('DELETE FROM installed_skills WHERE name=?').run(name).changes) throw new HttpError(404, 'skill-or-assistant-missing');
    this.db.prepare("DELETE FROM agent_capabilities WHERE kind='skill' AND capability_id=?").run(name);
    this.db.prepare('DELETE FROM capability_defaults WHERE name=?').run(keptDefaultPrefix + name);
  }

  private localDigest(kind: ShareContent['kind'], id: string) {
    const row = kind === 'skill'
      ? this.db.prepare('SELECT description,source,bundled,instructions,files FROM installed_skills WHERE name=?').get(id)
      : this.db.prepare('SELECT definition FROM imported_workflows WHERE id=?').get(id);
    return row ? createHash('sha256').update(JSON.stringify(row)).digest('hex') : undefined;
  }

  shareReceipts(binding: string) {
    return (this.db.prepare('SELECT family,identity,kind,source_sha,local_id,local_sha FROM share_installations WHERE binding=? AND active=1')
      .all(binding) as ShareReceipt[]).filter((item) => this.localDigest(item.kind, item.local_id) === item.local_sha);
  }

  shareSeenDigest(binding: string, identity: string) {
    return this.db.prepare('SELECT source_sha FROM share_installations WHERE binding=? AND identity=?').get(binding, identity)?.source_sha;
  }

  private deleteShareLocal(item: ShareReceipt) {
    if (this.localDigest(item.kind, item.local_id) !== item.local_sha) throw shareConflict();
    if (item.kind === 'skill') this.deleteSkill(item.local_id);
    else {
      if (this.db.prepare("SELECT 1 FROM workflow_runs WHERE workflow_id=? AND status='running'").get(item.local_id)) {
        throw new HttpError(409, 'workflow-busy');
      }
      this.db.prepare("DELETE FROM agent_capabilities WHERE kind='workflow' AND capability_id=?").run(item.local_id);
      // Keep the immutable definition for run history which references it.
    }
  }

  installShare(origin: ShareOrigin, content: ShareContent) {
    const { binding, family, identity, sha256 } = origin;
    const id = content.kind === 'skill' ? content.name : readWorkflow(content.bytes).id;
    return this.transaction(() => {
      const seen = this.shareSeenDigest(binding, identity);
      if (seen !== undefined && seen !== sha256) throw shareConflict();
      const current = this.db.prepare('SELECT * FROM share_installations WHERE binding=? AND family=? AND active=1')
        .get(binding, family) as ShareReceipt | undefined;
      if (current?.identity === identity) {
        if (this.localDigest(current.kind, current.local_id) !== current.local_sha) throw shareConflict();
        return current.local_id;
      }
      const previousTarget = current?.kind === content.kind && current.local_id === id;
      if (!previousTarget && this.localDigest(content.kind, id) &&
          !(content.kind === 'workflow' && this.shareWorkflowState(id) === 0)) throw shareConflict();
      if (current) {
        this.deleteShareLocal(current);
        this.db.prepare('UPDATE share_installations SET active=0 WHERE binding=? AND family=? AND active=1').run(binding, family);
      }
      if (content.kind === 'skill') this.install(content.files, 'Share Platform · ' + identity);
      else this.importWorkflow(content.bytes);
      const local = this.localDigest(content.kind, id);
      if (!local) throw shareConflict();
      this.db.prepare(`INSERT INTO share_installations VALUES (?,?,?,?,?,?,?,1)
        ON CONFLICT(binding,identity) DO UPDATE SET local_id=excluded.local_id,local_sha=excluded.local_sha,active=1`)
        .run(binding, family, identity, content.kind, sha256, id, local);
      return id;
    });
  }

  removeShare(binding: string, identity: string) {
    return this.transaction(() => {
      const item = this.db.prepare('SELECT * FROM share_installations WHERE binding=? AND identity=? AND active=1')
        .get(binding, identity) as ShareReceipt | undefined;
      if (!item) throw new HttpError(404, 'share-platform-refused');
      this.deleteShareLocal(item);
      this.db.prepare('UPDATE share_installations SET active=0 WHERE binding=? AND identity=?').run(binding, identity);
    });
  }

  /** The Skills the agent chose itself in its settings (what agent settings show and save). */
  explicitGrants(assistant: string) {
    return this.db.prepare(`SELECT s.name,s.instructions FROM installed_skills s JOIN agent_capabilities a ON a.capability_id=s.name
      WHERE a.kind='skill' AND a.agent_id=? AND a.enabled=1 ORDER BY s.name`).all(assistant) as Pick<Skill, 'name' | 'instructions'>[];
  }

  /** Whether this store has the plugin (外掛) tables; the Telegram ledger does not. */
  private pluginSkills() {
    return this.hasPluginSkills ??= Boolean(this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='agent_plugin_skills'").get());
  }

  /**
   * The Skills a turn gets: the agent's own grants plus the Skills of its enabled, ready plugins (PROPOSAL_APPLICATIONS_AND_
   * PLUGINS C.2). Computed here, never copied into agent_capabilities, so turning a plugin off removes exactly its Skills.
   */
  grants(assistant: string) {
    const own = this.explicitGrants(assistant);
    if (!this.pluginSkills()) return own;
    const plugin = this.db.prepare(`SELECT s.name,s.instructions FROM agent_plugin_skills s
      JOIN agent_plugins p ON p.name=s.plugin AND p.state='ready'
      JOIN agent_capabilities a ON a.capability_id=s.plugin COLLATE NOCASE AND a.kind='plugin' AND a.agent_id=? AND a.enabled=1
      WHERE NOT EXISTS (SELECT 1 FROM installed_skills i WHERE i.name=s.name)`).all(assistant) as Pick<Skill, 'name' | 'instructions'>[];
    return [...own, ...plugin].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  }

  /** Every Skill name OEP can project: installed Skills and plugin Skills. */
  catalogNames() {
    const plugin = this.pluginSkills() ? ' UNION SELECT name FROM agent_plugin_skills' : '';
    return this.db.prepare(`SELECT name FROM installed_skills${plugin}`).all().map(({ name }) => String(name));
  }

  /** Installed Skills an owner can enable under 能力 → Skills; plugin Skills come only with their plugin. */
  skillNames() {
    return this.db.prepare('SELECT name FROM installed_skills ORDER BY name').all().map(({ name }) => String(name));
  }

  /** Plugin Skills for the Skill library: read-only rows 「來自外掛 <name>」, enabled where their plugin is. */
  pluginSkillList() {
    if (!this.pluginSkills()) return [];
    const rows = this.db.prepare(`SELECT s.name,s.plugin,s.skill,s.description,p.state FROM agent_plugin_skills s
      JOIN agent_plugins p ON p.name=s.plugin ORDER BY s.name`).all() as { name: string; plugin: string; skill: string; description: string; state: string }[];
    const enabled = this.db.prepare(`SELECT c.capability_id AS plugin, c.agent_id AS id FROM agent_capabilities c JOIN agents a ON a.id=c.agent_id
      WHERE c.kind='plugin' AND c.enabled=1 AND a.state='active'`).all() as { plugin: string; id: string }[];
    return rows.map(row => ({ ...row, enabledFor: enabled.filter(({ plugin }) => plugin.toLowerCase() === row.plugin.toLowerCase()).map(({ id }) => id) }));
  }

  readResource(assistant: string, skill: string, resource: string) {
    if (!readableResource(resource)) return;
    const pluginRow = this.pluginSkills() && !this.db.prepare('SELECT 1 FROM installed_skills WHERE name=?').get(skill) ?
      this.db.prepare(`SELECT s.files FROM agent_plugin_skills s JOIN agent_plugins p ON p.name=s.plugin AND p.state='ready'
        JOIN agent_capabilities a ON a.capability_id=s.plugin COLLATE NOCASE AND a.kind='plugin' AND a.agent_id=? AND a.enabled=1
        WHERE s.name=?`).get(assistant, skill) : undefined;
    const row = pluginRow ?? this.db.prepare(`SELECT s.files FROM installed_skills s JOIN agent_capabilities a ON a.capability_id=s.name
      WHERE a.kind='skill' AND a.agent_id=? AND a.enabled=1 AND s.name=?`).get(assistant, skill);
    if (!row) return;
    const contents = JSON.parse(String(row.files)) as [string, string][];
    const entry = contents.find(([name]) => name === resource);
    if (!entry) return;
    const bytes = Buffer.from(entry[1], 'base64');
    return bytes.length <= skillResourceLimit ? bytes : undefined;
  }

  workflows<Status extends object = Record<never, never>>(status?: (workflow: ReturnType<typeof readWorkflow>) => Status) {
    return this.db.prepare(`SELECT w.definition,r.base_id FROM imported_workflows w
      LEFT JOIN workflow_revisions r ON r.workflow_id=w.id WHERE ${visibleWorkflow} ORDER BY w.id`).all()
      .map(({ definition, base_id: revisionOf }) => {
        const workflow = JSON.parse(String(definition)) as ReturnType<typeof readWorkflow>;
        const { definition: manifest, ...preview } = workflow;
        const title = [manifest.title, record(manifest.metadata)?.title].find(
          (value): value is string => typeof value === 'string' && value.length <= 160 && !!value.trim());
        return Object.assign({ ...preview, ...(title && { title: title.trim() }), ...(typeof revisionOf === 'string' && { revisionOf }) },
          status?.(workflow));
      });
  }

  sharePublicationSources() {
    const skills = this.db.prepare(`SELECT name AS id,'skill' AS kind FROM installed_skills
      WHERE bundled=0 AND json_array_length(files)=1 AND source NOT LIKE 'Share Platform · %' ORDER BY name`).all();
    const workflows = this.db.prepare(`SELECT id,'workflow' AS kind FROM imported_workflows w WHERE ${visibleWorkflow} AND NOT EXISTS (
      SELECT 1 FROM share_installations s WHERE s.kind='workflow' AND s.local_id=w.id) ORDER BY id`).all();
    return [...skills, ...workflows];
  }

  sharePublicationSource(kind: 'skill' | 'workflow', id: string) {
    if (kind === 'skill') {
      const skill = this.db.prepare(`SELECT name, description, instructions FROM installed_skills
        WHERE name=? AND bundled=0 AND json_array_length(files)=1 AND source NOT LIKE 'Share Platform · %'`).get(id) as Skill | undefined;
      if (!skill) return;
      return { kind, ...skill, instructions: skill.instructions.replace(/^---\n[\s\S]*?\n---\n/, '').trim() } as const;
    }
    const flow = this.db.prepare(`SELECT definition FROM imported_workflows w WHERE id=? AND ${visibleWorkflow} AND NOT EXISTS (
      SELECT 1 FROM share_installations s WHERE s.kind='workflow' AND s.local_id=w.id)`).get(id);
    if (flow) return { kind, manifest: (JSON.parse(String(flow.definition)) as ReturnType<typeof readWorkflow>).definition } as const;
  }

  importWorkflow(bytes: Uint8Array) {
    const workflow = readWorkflow(bytes);
    if (this.workflowRevision(workflow.id)?.discarded) throw new HttpError(409, 'workflow-already-imported');
    const stored = JSON.stringify(workflow);
    this.db.prepare('INSERT OR IGNORE INTO imported_workflows VALUES (?,?)').run(workflow.id, stored);
    if (this.db.prepare('SELECT definition FROM imported_workflows WHERE id=?').get(workflow.id)?.definition !== stored) {
      throw new HttpError(409, 'workflow-already-imported');
    }
  }

  importWorkflows(definitions: readonly unknown[], previousDigests?: ReadonlyMap<string, string>) {
    this.transaction(() => {
      for (const definition of definitions) {
        const bytes = Buffer.from(JSON.stringify(definition));
        const workflow = readWorkflow(bytes);
        const previous = previousDigests?.get(workflow.id) && this.workflow(workflow.id);
        if (previous && this.shareWorkflowState(workflow.id) == null &&
          createHash('sha256').update(JSON.stringify(previous.definition)).digest('hex') === previousDigests?.get(workflow.id)) {
          this.db.prepare('UPDATE imported_workflows SET definition=? WHERE id=?').run(JSON.stringify(workflow), workflow.id);
          this.db.prepare('DELETE FROM workflow_approvals WHERE workflow_id=?').run(workflow.id);
          // The changed definition needs a new install; afterwards it follows the default grant again (owner decision 2026-12-11).
          this.db.prepare("DELETE FROM agent_capabilities WHERE kind='workflow' AND capability_id=?").run(workflow.id);
        } else this.importWorkflow(bytes);
      }
    });
  }

  shareWorkflowState(id: string) {
    return this.db.prepare("SELECT MAX(active) AS active FROM share_installations WHERE kind='workflow' AND local_id=?")
      .get(id)?.active;
  }

  workflow(id: string) {
    const row = this.db.prepare(`SELECT definition FROM imported_workflows w WHERE id=? AND ${visibleWorkflow}`).get(id);
    return row && JSON.parse(String(row.definition)) as ReturnType<typeof readWorkflow>;
  }

  workflowRevision(id: string) {
    return this.db.prepare('SELECT base_id AS base, discarded FROM workflow_revisions WHERE workflow_id=?').get(id) as
      { base: string; discarded: number } | undefined;
  }

  reviseWorkflow(base: ReturnType<typeof readWorkflow>) {
    return this.transaction(() => {
      const existing = this.db.prepare(`SELECT r.workflow_id AS id FROM workflow_revisions r
        WHERE r.base_id=? AND r.discarded=0 AND NOT EXISTS (SELECT 1 FROM workflow_approvals WHERE workflow_id=r.workflow_id)`).get(base.id);
      if (existing) return String(existing.id);
      const family = base.id.split('@')[0];
      const name = family.split('/')[1];
      const fork = this.shareWorkflowState(base.id) === 1;
      const target = fork ? `local/${name.slice(0, 110)}-${digestText(family).slice(0, 12)}` : family;
      const prefix = target + '@';
      const versions = this.db.prepare('SELECT id FROM imported_workflows WHERE substr(id,1,?)=?').all(prefix.length, prefix)
        .map(({ id }) => String(id).slice(prefix.length)).filter(version => valid(version));
      const newest = rsort(versions)[0];
      const next = newest ? inc(newest, 'patch') : '1.0.0';
      if (!next) throw new HttpError(409, 'workflow-already-imported');
      const id = prefix + next;
      const definition = { ...base.definition, metadata: { ...record(base.definition.metadata), identity: id } };
      this.importWorkflow(Buffer.from(JSON.stringify(definition)));
      this.db.prepare('INSERT INTO workflow_revisions(workflow_id,base_id) VALUES (?,?)').run(id, base.id);
      const oldSettings = this.workflowRevision(base.id) ? base.id : base.id.split('@')[0];
      this.db.prepare('INSERT INTO workflow_settings SELECT ?,values_json FROM workflow_settings WHERE workflow_key=?').run(id, oldSettings);
      return id;
    });
  }

  workflowRevisionChanged(workflow: ReturnType<typeof readWorkflow>) {
    const revision = this.workflowRevision(workflow.id);
    if (!revision) return true;
    // A shared base can be unselected after the local revision is created.
    const row = this.db.prepare('SELECT definition FROM imported_workflows WHERE id=?').get(revision.base);
    const original = JSON.parse(String(row?.definition)) as ReturnType<typeof readWorkflow>;
    const withoutIdentity = ({ definition }: typeof workflow) =>
      ({ ...definition, metadata: { ...record(definition.metadata), identity: null } });
    return !isDeepStrictEqual(withoutIdentity(original), withoutIdentity(workflow));
  }

  discardWorkflowRevision(id: string) {
    this.transaction(() => {
      if (!this.workflowRevision(id) || this.db.prepare('SELECT 1 FROM workflow_approvals WHERE workflow_id=?').get(id)) {
        throw new HttpError(409, 'revision-source-readonly');
      }
      if (this.db.prepare("SELECT 1 FROM workflow_runs WHERE workflow_id=? AND status='running'").get(id)) {
        throw new HttpError(409, 'workflow-busy');
      }
      this.db.prepare('UPDATE workflow_revisions SET discarded=1 WHERE workflow_id=?').run(id);
      this.db.prepare('DELETE FROM workflow_settings WHERE workflow_key=?').run(id);
    });
  }

  saveWorkflowDraft(bytes: Uint8Array) {
    const draft = readWorkflow(bytes);
    this.transaction(() => {
      if (this.shareWorkflowState(draft.id) != null || this.workflowRevision(draft.id)?.discarded ||
          this.db.prepare('SELECT 1 FROM workflow_approvals WHERE workflow_id=?').get(draft.id)) {
        throw new HttpError(409, 'workflow-already-imported');
      }
      this.db.prepare(`INSERT INTO imported_workflows VALUES (?,?)
        ON CONFLICT(id) DO UPDATE SET definition=excluded.definition`).run(draft.id, JSON.stringify(draft));
    });
    return draft;
  }
}

export function projectSkills(workspace: string, skills: readonly Pick<Skill, 'name' | 'instructions'>[], check = () => {},
  alsoCheck: readonly string[] = []) {
  const root = join(workspace, skillDiscovery);
  const enabled = new Map(skills.map(({ name, instructions }) => [name, instructions]));
  const directory = (path: string) => lstatSync(path, { throwIfNoEntry: false })?.isDirectory();
  // Further directories (the turn's model workspace) are checked in the same Windows probe as the Skill files. When
  // every folder already exists (the usual turn), nothing is created before that single probe; otherwise the root is
  // checked first, before any folder is created inside it.
  const existing = alsoCheck.length > 0 && directory(root) && [...enabled.keys()].every(name => directory(join(root, name)));
  if (!existing) {
    mkdirSync(root, { recursive: true });
    if (alsoCheck.length) {
      const first = batchWorkspaceChecks([...alsoCheck, root]);
      for (const path of [...alsoCheck, root]) first.directory(path);
    } else checkDirectory(root);
  }
  const entries = new Map<string, { folder: string; target: string }>();
  for (const name of enabled.keys()) {
    check();
    const folder = join(root, name);
    if (!existing && !lstatSync(folder, { throwIfNoEntry: false })) mkdirSync(folder);
    entries.set(name, { folder, target: join(folder, 'SKILL.md') });
  }
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    check();
    if (entry.isDirectory() && skillName.test(entry.name) && !enabled.has(entry.name)) {
      const folder = join(root, entry.name);
      entries.set(entry.name, { folder, target: join(folder, 'SKILL.md') });
    }
  }
  const rejected: string[] = [];
  const unchecked = existing ? alsoCheck : [];
  if (!entries.size) {
    if (unchecked.length) {
      const batch = batchWorkspaceChecks([...unchecked, root]);
      for (const path of [...unchecked, root]) batch.directory(path);
    }
    return { changed: false, rejected };
  }
  const paths = [...unchecked, root];
  for (const [name, { folder, target }] of entries) {
    paths.push(folder);
    if (enabled.has(name)) paths.push(target);
  }
  const batch = batchWorkspaceChecks(paths);
  for (const path of unchecked) batch.directory(path);
  batch.directory(root);
  let changed = false;
  for (const [name, { folder, target }] of entries) {
    check();
    const instructions = enabled.get(name);
    try {
      batch.directory(folder);
      if (instructions !== undefined && existsSync(target) &&
          batch.file(folder, 'SKILL.md', skillTextLimit + 8192).data.toString('utf8') === instructions) continue;
    } catch {
      // Move the directory entry itself out of discovery without opening or deleting the rejected content.
      batch.directory(root);
      if (lstatSync(folder, { throwIfNoEntry: false })) {
        renameSync(folder, join(workspace, `.oep-rejected-skill-${randomUUID()}`));
        changed = true;
      }
      if (instructions !== undefined) rejected.push(name);
      continue;
    }
    if (instructions === undefined) {
      if (existsSync(target)) { rmSync(target); changed = true; }
      continue;
    }
    const temporary = target + '.' + randomUUID() + '.new';
    try {
      writeFileSync(temporary, instructions, { flag: 'wx' });
      renameSync(temporary, target);
      changed = true;
    } finally { rmSync(temporary, { force: true }); }
  }
  return { changed, rejected };
}
