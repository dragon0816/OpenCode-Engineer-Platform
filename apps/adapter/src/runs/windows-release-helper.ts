import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { securityBlockReason } from '../../../../packages/contracts/src/windows-security-block.ts';
import { repo } from '../../../launcher/src/paths.ts';

/** Check the packaged executable against the release manifest before starting it. */
export function releaseHelper(name: 'oep-job-helper.exe' | 'oep-system-proxy.exe', releaseRoot = repo) {
  const relative = 'vendor/oep/' + name;
  const path = join(releaseRoot, relative);
  const manifestPath = join(releaseRoot, 'config/release.manifest.json');
  const file = lstatSync(path, { throwIfNoEntry: false });
  const manifest = lstatSync(manifestPath, { throwIfNoEntry: false });
  if (!file && !manifest) return undefined;
  if (!manifest?.isFile()) throw new Error('windows-helper-manifest');
  const { files } = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
    files: { path: string; sha256: string }[];
  };
  const record = files.find(entry => entry.path === relative);
  if (!file && !record) return undefined;
  if (!record || !/^[a-f\d]{64}$/.test(record.sha256) || file && !file.isFile()) throw new Error('windows-helper-integrity');
  if (file) {
    try {
      if (record.sha256 !== createHash('sha256').update(readFileSync(path)).digest('hex')) {
        throw new Error('windows-helper-integrity');
      }
      return { path, sha256: record.sha256 };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  console.error('OEP ' + name + ' missing: ' + securityBlockReason);
  return undefined;
}
