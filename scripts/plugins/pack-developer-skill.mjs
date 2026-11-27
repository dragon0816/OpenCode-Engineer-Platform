import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { zipSync } from 'fflate';
import { parseSkill, readSkillFolder, readSkillZip } from '../../apps/adapter/src/runs/capability-library.ts';

const [output = 'dist/skills/oep-plugin-developer.zip', ...extra] = process.argv.slice(2);
if (extra.length || !output.endsWith('.zip')) {
  console.error('Usage: npm run skill:pack:plugin-developer -- [output.zip]');
  process.exit(1);
}

const folder = resolve('skills/oep-plugin-developer');
const files = [...readSkillFolder(folder)].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
const bytes = zipSync(Object.fromEntries(files), { level: 0, mtime: new Date(2000, 0, 1) });
const skill = parseSkill(readSkillZip(bytes));
if (skill.name !== 'oep-plugin-developer') throw new Error('The Skill name must match its folder');
mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, bytes);
console.log(`Packed ${skill.name}: ${output}`);
