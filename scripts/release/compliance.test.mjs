import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { detect } from '../phase0/secret-scan.mjs';
import { complianceArtifacts, npmComponent, openCodeComponent, productionPackages, pythonComponents } from './compliance.mjs';
import { collectPDFAssets } from './pdf-assets.mjs';

const read = (path) => readFileSync(new URL('../../' + path, import.meta.url));
const pin = JSON.parse(read('config/opencode.pin.json'));
const lock = JSON.parse(read('package-lock.json'));

function inventory() {
  const npm = productionPackages(lock).map(([path, entry]) => {
    const files = Object.fromEntries(readdirSync(new URL('../../' + path + '/', import.meta.url), { withFileTypes: true })
      .filter((file) => file.isFile()).map((file) => [path + '/' + file.name, read(path + '/' + file.name)]));
    return npmComponent(path, entry, files, pin);
  });
  return [...npm, ...collectPDFAssets({}, lock), ...pythonComponents(read('tests/oracles/requirements.txt').toString('utf8')),
    openCodeComponent({ name: 'OpenCode', version: pin.tag, source: 'https://github.com/anomalyco/opencode',
      license: 'MIT', sha256: pin.windowsX64.sha256, binarySha256: pin.windowsX64.binarySha256 }, pin)];
}

test('CycloneDX fields, production coverage, license texts, and repeatable artifacts', () => {
  const components = inventory();
  const artifacts = complianceArtifacts(components);
  assert.deepEqual(artifacts, complianceArtifacts(inventory()));
  const sbom = JSON.parse(artifacts['sbom.cdx.json']);
  assert.equal(sbom.bomFormat, 'CycloneDX');
  assert.equal(sbom.specVersion, '1.5');
  assert.equal(sbom.version, 1);
  const refs = sbom.components.map((component) => component['bom-ref']);
  assert.equal(new Set(refs).size, refs.length);
  // Every third-party production package; workspace folders and their links are OEP's own code.
  const expected = Object.entries(lock.packages)
    .filter(([path, entry]) => path.startsWith('node_modules/') && !entry.dev && !entry.link).map(([path]) => path);
  expected.push('node_modules/pdfjs-dist');
  assert.deepEqual(refs.filter((ref) => ref.startsWith('node_modules/')).sort(), expected.sort());
  for (const [index, component] of sbom.components.entries()) {
    assert.match(component.type, /^(application|library|framework)$/);
    assert.ok(component.name && component.version);
    assert.match(component.purl, /^pkg:[^/]+\/.+@.+/);
    assert.ok(component.licenses[0].expression);
    assert.equal(new URL(component.externalReferences[0].url).protocol, 'https:');
    assert.ok(component.hashes.length);
    assert.match(artifacts.NOTICE.toString(), new RegExp(components[index].license.replaceAll('.', '\\.')));
    const text = components[index].text.replace(/\r\n/g, '\n').trimEnd();
    assert.ok(text.length > 100);
    assert.ok(artifacts['THIRD_PARTY_LICENSES.md'].toString().includes(text.split('\n').map((line) => line ? '    ' + line : '').join('\n')));
  }
  for (const bytes of Object.values(artifacts)) assert.deepEqual(detect(bytes.toString(), []), []);
});

test('the offline PDF renderer packages the browser worker and licensed data without native canvas or scripting', () => {
  const files = {};
  const [renderer, ...resources] = collectPDFAssets(files, lock);
  assert.equal(renderer.license, 'Apache-2.0');
  assert.equal(renderer.version, lock.packages[''].devDependencies['pdfjs-dist']);
  assert.equal(resources.length, 5);
  for (const name of ['build/pdf.mjs', 'build/pdf.worker.mjs', 'wasm/openjpeg.wasm', 'cmaps/UniCNS-UTF16-H.bcmap']) {
    assert.ok(files['node_modules/pdfjs-dist/' + name]?.length, name);
  }
  assert.ok(Object.keys(files).every((path) => !/canvas|quickjs|LiberationSans|\.node$/.test(path)));
});

test('an unknown license in a synthetic production lock fails the artifact build', () => {
  const path = 'node_modules/synthetic';
  const entry = { version: '1.0.0', license: 'Unknown-fixture', resolved: 'https://example.invalid/synthetic' };
  const fixture = { packages: { '': {}, [path]: entry } };
  const components = productionPackages(fixture).map(([name, item]) => npmComponent(name, item,
    { [path + '/package.json']: JSON.stringify(entry), [path + '/LICENSE']: Buffer.from('Synthetic license') }, pin));
  assert.throws(() => complianceArtifacts(components), /synthetic 1.0.0/);
});

test('workspace folders and their links are not shipped as npm components', () => {
  const fixture = { packages: {
    '': { workspaces: ['apps/kb-server'] },
    'apps/kb-server': { name: '@oep/kb-server', version: '0.1.0' },
    'node_modules/@oep/kb-server': { resolved: 'apps/kb-server', link: true },
    'node_modules/fflate': { version: '0.8.3' },
    'node_modules/typescript': { version: '5.0.0', dev: true },
  } };
  assert.deepEqual(productionPackages(fixture).map(([path]) => path), ['node_modules/fflate']);
  assert.ok(productionPackages(lock).every(([path, entry]) => path.startsWith('node_modules/') && !entry.link));
});
