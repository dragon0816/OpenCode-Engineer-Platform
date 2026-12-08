import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { packPlugin } from './package.mjs';

// Release file names use the Application extension. The manifests keep oep.plugin/v1 for one release (DECISIONS 2026-12-08).
export const biArtifact = 'plugins/BI-Knowledge.oepapp';
const pluginSource = fileURLToPath(new URL('../../plugins/bi-knowledge/', import.meta.url));
export const packBiPlugin = () => packPlugin(pluginSource);
export const kbSourcesArtifact = 'plugins/Knowledge-Base.oepapp';
export const packKbSourcesPlugin = () => packPlugin(fileURLToPath(new URL('../../plugins/kb-sources/', import.meta.url)));

export function writeBiPlugin(output, bytes, artifact = biArtifact) {
  const target = resolve(output, artifact);
  mkdirSync(dirname(target), { recursive: true });
  const staging = target + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(staging, bytes, { flag: 'wx' });
    renameSync(staging, target);
  } finally { rmSync(staging, { force: true }); }
  return target;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--test', 'tests/quality/bi-conversion.test.ts'], { stdio: 'inherit' });
  const multiSource = process.argv.includes('--kb-sources');
  const { bytes, digest } = multiSource ? packKbSourcesPlugin() : packBiPlugin();
  const target = writeBiPlugin(join(pluginSource, '..', '..', 'dist'), bytes, multiSource ? kbSourcesArtifact : biArtifact);
  console.log(target + '\nSHA-256 ' + digest);
}
