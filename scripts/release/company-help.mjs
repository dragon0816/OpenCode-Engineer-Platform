import { createHash } from 'node:crypto';
import { unzipSync, zipSync } from 'fflate';
import { helpPath } from '../../apps/adapter/src/help/format.ts';
import { mergeHelp } from '../help/build-help.mjs';

const manifestPath = 'config/release.manifest.json';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

export function companyHelpZip(publicZip, companyTopics) {
  const files = unzipSync(publicZip);
  const manifest = JSON.parse(Buffer.from(files[manifestPath]).toString('utf8'));
  const publicHelp = JSON.parse(Buffer.from(files[helpPath]).toString('utf8'));
  const help = mergeHelp(publicHelp, companyTopics);
  const entry = manifest.files.find(({ path }) => path === helpPath);
  if (!entry || help.edition !== 'company' || help.release !== manifest.version) throw new Error('Invalid help for the company payload.');
  const bytes = Buffer.from(JSON.stringify(help) + '\n');
  files[helpPath] = bytes;
  entry.size = bytes.length;
  entry.sha256 = hash(bytes);
  files[manifestPath] = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
  return { zip: zipSync(files, { level: 0, mtime: new Date(2000, 0, 1) }),
    manifestSha256: hash(files[manifestPath]) };
}
