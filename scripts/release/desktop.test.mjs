import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { FuseV1Options } from '@electron/fuses';
import { verifyInstallerPayload } from './build-desktop.mjs';
import { classify, complianceArtifacts } from './compliance.mjs';
import { desktopIcon } from './desktop-icon.mjs';
import { desktopFuses, desktopShell, electronFile, packageImports, slimNodeModules } from './desktop.mjs';

const text = (value) => Buffer.from(value);

test('the desktop icon is a deterministic multi-size PNG icon', () => {
  const icon = desktopIcon();
  assert.deepEqual(icon, desktopIcon());
  assert.equal(icon.readUInt16LE(2), 1);
  assert.equal(icon.readUInt16LE(4), 6);
  const offset = icon.readUInt32LE(6 + 5 * 16 + 12);
  assert.deepEqual([...icon.subarray(offset, offset + 4)], [0x89, 0x50, 0x4e, 0x47]);
});

test('fuses keep run-as-Node for the service and turn off Node options and inspector flags', () => {
  assert.equal(desktopFuses[FuseV1Options.RunAsNode], true);
  assert.equal(desktopFuses[FuseV1Options.EnableNodeOptionsEnvironmentVariable], false);
  assert.equal(desktopFuses[FuseV1Options.EnableNodeCliInspectArguments], false);
  assert.equal(desktopFuses[FuseV1Options.GrantFileProtocolExtraPrivileges], false);
  assert.equal(desktopFuses[FuseV1Options.EnableCookieEncryption], true);
  assert.ok(electronFile('OEP.exe') && electronFile('locales/zh-TW.pak') && electronFile('LICENSES.chromium.html'));
  assert.ok(!electronFile('apps/web/index.html') && !electronFile('vendor/python/python.exe'));
  // WebGPU's shader compiler is not shipped; OEP does not use WebGPU.
  assert.ok(electronFile('d3dcompiler_47.dll') && !electronFile('dxcompiler.dll'));
});

test('the packaged workbench forwards trusted file and folder drops from the sandboxed preload', async () => {
  const files = await desktopShell('1.0.0');
  assert.match(files['resources/app/main.cjs'].toString(), /preload:.*attachment-drop\.cjs/);
  const paths = ['C:\\synthetic\\report.pdf', 'C:\\synthetic\\folder'];
  const events = [];
  let drop;
  const location = new URL('http://127.0.0.1:47123/');
  runInNewContext(files['resources/app/attachment-drop.cjs'].toString(), {
    require(name) {
      assert.equal(name, 'electron');
      return { webUtils: { getPathForFile: (file) => file.path } };
    },
    window: { addEventListener(name, handler, capture) { assert.equal(name, 'drop'); assert.equal(capture, true); drop = handler; } },
    location,
    CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail; } },
  });
  const event = { isTrusted: true, dataTransfer: { files: paths.map((path) => ({ path })) },
    target: { closest: (selector) => selector === '#chat-view', dispatchEvent: (event) => events.push(event) },
    preventDefault: () => events.push('prevented'), stopImmediatePropagation: () => events.push('stopped') };
  drop({ ...event, isTrusted: false });
  drop({ ...event, dataTransfer: { files: [{ path: '' }] } });
  location.pathname = '/document-preview.html';
  drop(event);
  assert.deepEqual(events, []);
  location.pathname = '/';
  drop(event);
  assert.deepEqual(events.slice(0, 2), ['prevented', 'stopped']);
  assert.equal(events[2].type, 'oep-desktop-drop');
  assert.deepEqual(JSON.parse(events[2].detail), paths);
});

test('package imports are collected per specifier, ignoring type-only imports', () => {
  const packages = new Map([['yaml', 'node_modules/yaml'], ['semver', 'node_modules/semver'], ['@scope/lib', 'node_modules/@scope/lib']]);
  const uses = packageImports({
    'apps/a.ts': text("import { parse, stringify as dump } from 'yaml';\nimport semver from 'semver';\nimport type { X } from '@scope/lib';"),
    'apps/b.ts': text("import {\n  type Y,\n  gt,\n} from 'semver';\nimport * as lib from '@scope/lib/sub';\nimport { join } from 'node:path';"),
    'node_modules/yaml/index.js': text("import { other } from 'semver';"),
    'apps/readme.md': text("import { nope } from 'yaml';"),
  }, packages);
  assert.deepEqual([...uses.keys()].sort(), ['@scope/lib/sub', 'semver', 'yaml']);
  assert.deepEqual([...uses.get('yaml').names].sort(), ['parse', 'stringify']);
  assert.equal(uses.get('semver').default, true);
  assert.deepEqual([...uses.get('semver').names], ['gt']);
  assert.equal(uses.get('@scope/lib/sub').namespace, true);
  assert.throws(() => packageImports({ 'apps/c.ts': text("const y = await import('yaml');") }, packages), /Dynamic package import/);
});

test('slim node_modules keep license files and replace code with a tree-shaken bundle', async () => {
  const files = {
    'apps/a.ts': text("import { strToU8, zipSync } from 'fflate';"),
    'node_modules/fflate/package.json': text(JSON.stringify({ name: 'fflate', version: '0.8.3', license: 'MIT', main: './lib/index.cjs' })),
    'node_modules/fflate/LICENSE': text('MIT license text'),
    'node_modules/fflate/lib/index.cjs': text('module.exports = {}'),
    'node_modules/unused/package.json': text(JSON.stringify({ name: 'unused', version: '1.0.0', license: 'ISC' })),
    'node_modules/unused/LICENSE.md': text('ISC license text'),
    'node_modules/unused/index.js': text('export const x = 1;'),
  };
  assert.deepEqual(await slimNodeModules(files, ['node_modules/fflate', 'node_modules/unused']), ['fflate']);
  assert.deepEqual(Object.keys(files).sort(), ['apps/a.ts', 'node_modules/fflate/LICENSE', 'node_modules/fflate/oep-bundle.mjs',
    'node_modules/fflate/package.json', 'node_modules/unused/LICENSE.md']);
  const metadata = JSON.parse(Buffer.from(files['node_modules/fflate/package.json']));
  assert.deepEqual(metadata, { name: 'fflate', version: '0.8.3', license: 'MIT', type: 'module', exports: { '.': './oep-bundle.mjs' } });
  const scratch = mkdtempSync(join(tmpdir(), 'oep-slim-'));
  try {
    for (const [name, bytes] of Object.entries(files)) {
      mkdirSync(join(scratch, name, '..'), { recursive: true });
      writeFileSync(join(scratch, name), bytes);
    }
    const bundle = await import(new URL('file:///' + join(scratch, 'node_modules/fflate/oep-bundle.mjs').replaceAll('\\', '/')).href);
    assert.deepEqual(Object.keys(bundle).sort(), ['strToU8', 'zipSync']);
    assert.ok(bundle.zipSync({ a: bundle.strToU8('x') }).length > 0);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
});

test('the installer payload check rejects missing, extra and changed files', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'oep-payload-'));
  const sha = (value) => createHash('sha256').update(value).digest('hex');
  try {
    mkdirSync(join(scratch, 'config'));
    const write = (name, value) => writeFileSync(join(scratch, name), value);
    write('a.txt', 'alpha');
    write('config/release.manifest.json', JSON.stringify({ files: [{ path: 'a.txt', size: 5, sha256: sha('alpha') }] }));
    assert.equal(verifyInstallerPayload(scratch).files.length, 1);
    write('b.txt', 'extra');
    assert.throws(() => verifyInstallerPayload(scratch), /file count/);
    rmSync(join(scratch, 'b.txt'));
    write('a.txt', 'alphA');
    assert.throws(() => verifyInstallerPayload(scratch), /differs: a\.txt/);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
});

test('NSIS streams setup progress to the installer details and passes the selected language', () => {
  const installer = readFileSync(new URL('./desktop-installer.nsi', import.meta.url), 'utf8');
  assert.match(installer, /!define SetupPowerShell[^\r\n]+Install-OEPDesktop\.ps1/);
  assert.match(installer, /!define SetupTarget[^\r\n]+-InstallerLanguage \$LANGUAGE/);
  assert.match(installer, /nsExec::ExecToLog[^\r\n]+\$\{SetupPowerShell\}[^\r\n]+\$\{SetupTarget\}[^\r\n]+-ProgressWindow \$ProgressWindow/);
  assert.match(installer, /GetDlgItem \$ProgressWindow[^\r\n]+InstallProgressControl/);
  assert.match(installer, /SetDetailsPrint both[\s\S]+nsExec::ExecToLog/);
});

test('desktop licenses classify, and build tools stay out of the SBOM', () => {
  assert.equal(classify('LGPL-2.1-or-later'), 'weak copyleft');
  assert.equal(classify('Zlib AND CPL-1.0'), 'weak copyleft');
  const artifacts = complianceArtifacts([
    { name: 'Electron', version: '45.5.0', license: 'MIT', purl: 'pkg:github/electron/electron@v45.5.0', type: 'framework',
      source: 'https://example.invalid/electron', text: 'MIT text' },
    { name: 'esbuild', version: '0.28.2', license: 'MIT', purl: 'pkg:npm/esbuild@0.28.2', type: 'application', tool: true,
      source: 'https://example.invalid/esbuild', text: 'MIT text' },
  ]);
  const sbom = JSON.parse(Buffer.from(artifacts['sbom.cdx.json']));
  assert.deepEqual(sbom.components.map(({ name }) => name), ['Electron']);
  const licenses = Buffer.from(artifacts['THIRD_PARTY_LICENSES.md']).toString('utf8');
  assert.match(licenses, /## Electron 45\.5\.0[\s\S]*## Build tools[\s\S]*### esbuild 0\.28\.2/);
  assert.match(Buffer.from(artifacts.NOTICE).toString('utf8'), /esbuild 0\.28\.2 \(MIT\), build tool/);
  // Provider logos in the workbench are identified as trademarks in both notices.
  const trademark = 'Product logos are trademarks of their respective owners and are used only to identify the provider.';
  assert.ok(Buffer.from(artifacts.NOTICE).toString('utf8').includes(trademark));
  assert.ok(licenses.includes('## Provider logos\n\n' + trademark + '\n\nThe OpenAI, Claude, Cursor and Google Gemini marks'));
  assert.match(licenses, /Simple Icons \(https:\/\/simpleicons\.org, CC0-1\.0\)/);
});
