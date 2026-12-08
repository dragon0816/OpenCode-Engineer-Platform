import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { zipSync } from 'fflate';
import { strictJSON, verifyPackage } from '../../apps/adapter/src/plugins/package.ts';
import { archiveLimit, entryLimit, fileLimit, manifestLimit, payloadPath } from '../../apps/adapter/src/plugins/zip.ts';
import { checkDirectory, openWorkspaceFile } from '../../apps/adapter/src/runs/workspace.ts';

export function packPlugin(input) {
  const root = resolve(input);
  checkDirectory(root);
  const manifest = strictJSON(openWorkspaceFile(root, 'manifest.json', manifestLimit).data);
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest) || Object.hasOwn(manifest, 'files')) {
    throw new Error('Use a manifest template without the generated files field');
  }
  const files = [];
  const archive = {};
  let total = 0;
  function addPayload(parts) {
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
  archive['manifest.json'] = Buffer.from(JSON.stringify({ ...manifest, files }, null, 2) + '\n');
  const packed = Buffer.from(zipSync(archive, { level: 0, mtime: new Date(2000, 0, 1) }));
  return verifyPackage(packed);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const mode = ['--validate', '--pack'].includes(args[0]) ? args.shift() : undefined;
  const [input, output, ...extra] = args;
  if (!input || extra.length || (mode === '--validate' && output !== undefined) ||
    (output !== undefined ? !/\.oep(?:app|plugin)$/.test(output) : mode === undefined)) {
    // .oepapp is the Application file name. .oepplugin still works for a developer who targets an older OEP.
    console.error('Usage: node scripts/plugins/package.mjs <source-directory> <output.oepapp>');
    console.error('       npm run plugin:validate -- <source-directory>');
    console.error('       npm run plugin:pack -- <source-directory> [output.oepapp]');
    process.exit(1);
  }
  try {
    const { bytes, digest, manifest } = packPlugin(input);
    if (mode === '--validate') {
      console.log(`Validated ${manifest.id} ${manifest.version} (${manifest.format}) against the OEP Application parser. SHA-256 ${digest}`);
      for (const { type, importance, handler } of manifest.events) {
        console.log(`Event ${type} (${importance}) → ${handler.kind}`);
      }
    } else {
      const target = output ?? join('dist', 'plugins', `${manifest.id}-${manifest.version}-unsigned-dev.oepapp`);
      if (!output) mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, bytes, { flag: 'wx' });
      console.log(`Packed OEP Application SHA-256 ${digest}\nUnsigned development package: ${target}`);
    }
  } catch (error) {
    console.error('Application packaging failed' + (error?.code ? ' (' + error.code + ')' : '. Check the source manifest and payload.'));
    process.exitCode = 1;
  }
}
