import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildBuilderUi } from './application-ui.mjs';
import { packPlugin } from './package.mjs';
import { verifyPackage } from '../../apps/adapter/src/plugins/package.ts';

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

// BI Knowledge is frozen at 1.9.8 (DECISIONS 2026-12-16): releases and tests use the vendored release bytes, not a
// rebuild from the shared page code. The file is stored gzip-compressed; its record holds the digest of the .oepapp
// bytes and of the upstream pdf.js entries the release scan treats as upstream (scripts/release/build-release.mjs).
const frozenSource = fileURLToPath(new URL('../../plugins/frozen/', import.meta.url));
export const frozenBi = JSON.parse(readFileSync(join(frozenSource, 'BI-Knowledge-1.9.8.json'), 'utf8'));

export function frozenBiPlugin() {
  const bytes = gunzipSync(readFileSync(join(frozenSource, frozenBi.file)));
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (bytes.length !== frozenBi.size || digest !== frozenBi.sha256) throw new Error('The frozen BI Knowledge package does not match its record');
  const verified = verifyPackage(bytes);
  if (verified.manifest.id !== frozenBi.id || verified.manifest.version !== frozenBi.version) throw new Error('Unexpected frozen BI package');
  return verified;
}

// The test-only legacy variant (no page code) is still built from plugins/bi-knowledge/.
export const packBiPlugin = async options => options?.legacy ? packBuilder(pluginSource, false, options) : frozenBiPlugin();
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
