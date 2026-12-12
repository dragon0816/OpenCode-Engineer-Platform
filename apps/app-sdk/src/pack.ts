// Builds an Application package from a source folder (manifest.json without `files`, plus payload/) and checks it with
// the OEP Application parser. Shared by the oep-app CLI, scripts/plugins/package.mjs and the first-party release build.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { zipSync, type Zippable } from 'fflate';
import { strictJSON, verifyPackage } from '../../adapter/src/plugins/package.ts';
import { archiveLimit, entryLimit, fileLimit, manifestLimit, payloadPath } from '../../adapter/src/plugins/zip.ts';
import { checkDirectory, openWorkspaceFile } from '../../adapter/src/runs/workspace.ts';

/**
 * `generated` adds payload files built in memory (the first-party Applications' ui/ code, scripts/plugins/bi.mjs), keyed
 * by their payload path. They follow the files read from disk, in name order, so packages without them keep their bytes.
 * `edit` may change the source manifest before it is packed (the first-party legacy test variants).
 */
export function packPlugin(input: string, generated: Record<string, Uint8Array> = {},
  edit: (manifest: Record<string, unknown>) => Record<string, unknown> = manifest => manifest): ReturnType<typeof verifyPackage> {
  const root = resolve(input);
  checkDirectory(root);
  const manifest = strictJSON(openWorkspaceFile(root, 'manifest.json', manifestLimit).data);
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest) || Object.hasOwn(manifest, 'files')) {
    throw new Error('Use a manifest template without the generated files field');
  }
  const files: { path: string; size: number; sha256: string }[] = [];
  const archive: Zippable = {};
  let total = 0;
  function addPayload(parts: string[]) {
    const directory = join(root, 'payload', ...parts);
    checkDirectory(directory);
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
      const path = [...parts, entry.name].join('/');
      if (!payloadPath(path)) throw new Error('Invalid payload path');
      if (entry.isDirectory()) addPayload([...parts, entry.name]);
      else {
        if (!entry.isFile() || files.length >= entryLimit - 2) throw new Error('Invalid payload entry or too many files');
        const { data, identity } = openWorkspaceFile(root, 'payload/' + path, fileLimit, undefined, 'python-payload');
        total += data.length;
        if (total > archiveLimit) throw new Error('Payload exceeds the package size limit');
        files.push({ path, size: data.length, sha256: identity.sha256 });
        archive['payload/' + path] = data;
      }
    }
  }
  if (existsSync(join(root, 'payload'))) addPayload([]);
  for (const path of Object.keys(generated).sort()) {
    const data = generated[path];
    if (!payloadPath(path) || Object.hasOwn(archive, 'payload/' + path) || files.length >= entryLimit - 2 || data.length > fileLimit) {
      throw new Error('Invalid generated payload file');
    }
    total += data.length;
    if (total > archiveLimit) throw new Error('Payload exceeds the package size limit');
    files.push({ path, size: data.length, sha256: createHash('sha256').update(data).digest('hex') });
    archive['payload/' + path] = data;
  }
  archive['manifest.json'] = Buffer.from(JSON.stringify({ ...edit(manifest as Record<string, unknown>), files }, null, 2) + '\n');
  const packed = Buffer.from(zipSync(archive, { level: 0, mtime: new Date(2000, 0, 1) }));
  return verifyPackage(packed);
}
