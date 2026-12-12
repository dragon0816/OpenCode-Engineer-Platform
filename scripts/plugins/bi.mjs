import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildBuilderUi } from './application-ui.mjs';
import { packPlugin } from './package.mjs';

// Release file names use the Application extension (DECISIONS 2026-12-08).
export const biArtifact = 'plugins/BI-Knowledge.oepapp';
const pluginSource = fileURLToPath(new URL('../../plugins/bi-knowledge/', import.meta.url));
const kbSourcesSource = fileURLToPath(new URL('../../plugins/kb-sources/', import.meta.url));
export const kbSourcesArtifact = 'plugins/Knowledge-Base.oepapp';
// Test-only variants without their own page code, as KB 1.1.1 and BI 1.8.0 were: OEP shows them with the legacy
// workbench builder (kept in 1.0.60 and 1.0.61, design Q2). The large builder suites use them until 1.0.62.
export const biLegacyArtifact = 'plugins/BI-Knowledge-legacy.oepapp';
export const kbSourcesLegacyArtifact = 'plugins/Knowledge-Base-legacy.oepapp';
// Their versions and OEP ranges are those of the last packages without page code.
const legacyVersions = { 'oep.bi-knowledge': ['1.8.0', '0.0.0 || >=1.0.2 <2.0.0'], 'oep.kb-sources': ['1.1.1', '0.0.0 || >=1.0.49 <2.0.0'] };

function legacy(manifest) {
  const pages = manifest.components.pages.map(({ ui: _ui, ...page }) => ({ ...page, version: '1.0.0' }));
  const [version, oepCompatibility] = legacyVersions[manifest.id];
  return { ...manifest, version, oepCompatibility, components: { ...manifest.components, pages } };
}

async function packBuilder(source, multiSource, { legacy: old = false } = {}) {
  if (old) return packPlugin(source, {}, legacy);
  return packPlugin(source, await buildBuilderUi({ multiSource }));
}

export const packBiPlugin = options => packBuilder(pluginSource, false, options);
export const packKbSourcesPlugin = options => packBuilder(kbSourcesSource, true, options);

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
  const old = process.argv.includes('--legacy');
  const { bytes, digest } = await (multiSource ? packKbSourcesPlugin : packBiPlugin)({ legacy: old });
  const artifact = multiSource ? (old ? kbSourcesLegacyArtifact : kbSourcesArtifact) : (old ? biLegacyArtifact : biArtifact);
  const target = writeBiPlugin(join(pluginSource, '..', '..', 'dist'), bytes, artifact);
  console.log(target + '\nSHA-256 ' + digest);
}
