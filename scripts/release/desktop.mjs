// Desktop flavor of the Windows release: the pinned Electron runtime as OEP.exe, the
// bundled main process, and node_modules reduced to tree-shaken single-file packages.
import { execSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { flipFuses, FuseState, FuseV1Options, FuseVersion, getCurrentFuseWire } from '@electron/fuses';
import { unzipSync } from 'fflate';
import * as ResEdit from 'resedit';
import { desktopIcon } from './desktop-icon.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));

// Electron runtime files kept next to OEP.exe. Other locales fall back to en-US. dxcompiler.dll (25 MB) is left
// out: only WebGPU device creation needs it, and OEP does not use WebGPU (DECISIONS 2026-11-28).
const runtimeFiles = new Set(['chrome_100_percent.pak', 'chrome_200_percent.pak', 'd3dcompiler_47.dll',
  'electron_wer.dll', 'ffmpeg.dll', 'icudtl.dat', 'resources.pak', 'snapshot_blob.bin', 'v8_context_snapshot.bin',
  'vk_swiftshader.dll', 'vk_swiftshader_icd.json', 'vulkan-1.dll']);
const locales = ['en-US', 'zh-CN', 'zh-TW'];

// Fuse settings verified after flipping. Run-as-Node hosts the OEP service; Node's
// environment options and inspector flags stay off so the executable cannot be steered
// through NODE_OPTIONS or a debugger port.
export const desktopFuses = {
  [FuseV1Options.RunAsNode]: true,
  [FuseV1Options.EnableCookieEncryption]: true,
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
  [FuseV1Options.EnableNodeCliInspectArguments]: false,
  [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: false,
  [FuseV1Options.OnlyLoadAppFromAsar]: false,
  [FuseV1Options.LoadBrowserProcessSpecificV8Snapshot]: false,
  [FuseV1Options.GrantFileProtocolExtraPrivileges]: false,
};

const bundleBanner = "import { createRequire as __oepCreateRequire } from 'node:module';\n" +
  'const require = __oepCreateRequire(import.meta.url);';

function exactVersion(version) {
  const [major, minor, patch] = version.split('.').map(Number);
  return [major, minor, patch, 0];
}

function patchExecutable(bytes, version) {
  const exe = ResEdit.NtExecutable.from(bytes, { ignoreCert: true });
  const resources = ResEdit.NtExecutableResource.from(exe);
  const [group] = ResEdit.Resource.IconGroupEntry.fromEntries(resources.entries);
  const icon = ResEdit.Data.IconFile.from(desktopIcon());
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(resources.entries, group.id, group.lang,
    icon.icons.map((item) => item.data));
  const [info] = ResEdit.Resource.VersionInfo.fromEntries(resources.entries);
  for (const language of info.getAllLanguagesForStringValues()) {
    info.removeStringValue(language, 'SquirrelAwareVersion');
    info.setStringValues(language, {
      CompanyName: 'OpenCode-Engineer-Platform', FileDescription: 'OEP', ProductName: 'OEP', InternalName: 'OEP',
      OriginalFilename: 'OEP.exe', LegalCopyright: 'MIT License. Includes Electron and Chromium; see LICENSES.chromium.html.',
      FileVersion: version, ProductVersion: version,
    });
  }
  info.setFileVersion(...exactVersion(version));
  info.setProductVersion(...exactVersion(version));
  info.outputToResourceEntries(resources.entries);
  resources.outputResource(exe);
  return Buffer.from(exe.generate());
}

async function fuse(bytes) {
  const scratch = mkdtempSync(join(tmpdir(), 'oep-fuses-'));
  try {
    const path = join(scratch, 'OEP.exe');
    writeFileSync(path, bytes);
    await flipFuses(path, { version: FuseVersion.V1, ...desktopFuses });
    const wire = await getCurrentFuseWire(path);
    for (const [option, enabled] of Object.entries(desktopFuses)) {
      if ((wire[option] === FuseState.ENABLE) !== enabled) throw new Error('Electron fuse verification failed');
    }
    return readFileSync(path);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}

// Authenticode hook for release builds. OEP_SIGN_COMMAND is a command line run by the
// shell with {file} replaced by the quoted path, for example a signtool call with the
// company certificate and a time stamp server. Unset, the build stays unsigned and
// byte-reproducible. Signing happens before the release manifest records file hashes.
export function signFile(bytes, name) {
  const command = process.env.OEP_SIGN_COMMAND;
  if (!command) return bytes;
  const scratch = mkdtempSync(join(tmpdir(), 'oep-sign-'));
  try {
    const path = join(scratch, name);
    writeFileSync(path, bytes);
    execSync(command.replaceAll('{file}', '"' + path + '"'), { stdio: ['ignore', 'ignore', 'inherit'] });
    return readFileSync(path);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}

async function bundle(options) {
  const result = await build({ bundle: true, platform: 'node', target: 'node24', write: false, logLevel: 'silent',
    legalComments: 'eof', charset: 'utf8', ...options });
  if (result.outputFiles.length !== 1) throw new Error('Desktop bundle produced an unexpected output');
  return Buffer.from(result.outputFiles[0].contents);
}

export async function desktopShell(version) {
  const main = await bundle({ entryPoints: [join(root, 'apps/desktop/src/main.ts')], format: 'cjs', external: ['electron'] });
  const manifest = { name: 'oep-desktop', productName: 'OEP', version, private: true, main: 'main.cjs' };
  return {
    'resources/app/main.cjs': main,
    'resources/app/attachment-drop.cjs': readFileSync(join(root, 'apps/desktop/src/attachment-drop.cjs')),
    'resources/app/package.json': Buffer.from(JSON.stringify(manifest, null, 2) + '\n'),
    'resources/app/icon.ico': desktopIcon(),
  };
}

export async function electronRuntime(files, pin, download, version) {
  const base = 'https://github.com/electron/electron/releases/download/v' + pin.electron.version + '/';
  const sums = await fetch(base + 'SHASUMS256.txt', { signal: AbortSignal.timeout(30_000) });
  if (!sums.ok || !(await sums.text()).split(/\r?\n/).includes(pin.electron.sha256 + ' *' + pin.electron.archive)) {
    throw new Error('Electron upstream checksum mismatch');
  }
  const source = base + pin.electron.archive;
  const archive = unzipSync(await download(source, pin.electron.sha256));
  for (const name of runtimeFiles) {
    if (!archive[name]) throw new Error('Electron runtime file missing: ' + name);
    files[name] = archive[name];
  }
  for (const locale of locales) files['locales/' + locale + '.pak'] = archive['locales/' + locale + '.pak'];
  files['OEP.exe'] = signFile(await fuse(patchExecutable(archive['electron.exe'], version)), 'OEP.exe');
  files['LICENSE.electron.txt'] = archive.LICENSE;
  files['LICENSES.chromium.html'] = archive['LICENSES.chromium.html'];
  Object.assign(files, await desktopShell(version));
  const chromium = 'Chromium and its third-party components are distributed inside OEP.exe and its runtime files. ' +
    'Their copyright notices and complete license texts are reproduced in LICENSES.chromium.html next to OEP.exe.';
  return [
    { name: 'Electron', version: pin.electron.version, type: 'framework', license: 'MIT', source, sha256: pin.electron.sha256,
      purl: 'pkg:github/electron/electron@v' + pin.electron.version, text: Buffer.from(archive.LICENSE).toString('utf8') },
    { name: 'Chromium (Electron ' + pin.electron.version + ')', version: pin.electron.version, type: 'framework',
      license: 'BSD-3-Clause', source, purl: 'pkg:generic/chromium@electron-' + pin.electron.version, text: chromium },
    { name: 'FFmpeg (Electron ' + pin.electron.version + ')', version: pin.electron.version, type: 'library',
      license: 'LGPL-2.1-or-later', source, purl: 'pkg:generic/ffmpeg@electron-' + pin.electron.version,
      text: 'ffmpeg.dll is the FFmpeg build that Electron ships, under the GNU Lesser General Public License 2.1 or later. ' +
        'The license text and the source location are listed in LICENSES.chromium.html.' },
  ];
}

const importPattern = /\b(?:import|export)\s+(type\s+)?([\w*${}\s,]*?)\s*from\s*['"]([^'"./][^'"]*)['"]/g;

function packageName(specifier) {
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
}

// The named, default and namespace imports that shipped source takes from each package.
export function packageImports(files, packages) {
  const uses = new Map();
  for (const [path, bytes] of Object.entries(files)) {
    if (!/\.(?:[cm]?js|[cm]?ts)$/.test(path) || path.startsWith('node_modules/') || path.startsWith('resources/')) continue;
    const source = Buffer.from(bytes).toString('utf8');
    for (const [, specifier] of source.matchAll(/\b(?:import\s*\(|require\s*\()\s*['"]([^'"./][^'"]*)['"]/g)) {
      if (packages.has(packageName(specifier))) throw new Error('Dynamic package import is not bundled: ' + path);
    }
    for (const [, typeOnly, clause, specifier] of source.matchAll(importPattern)) {
      if (typeOnly || specifier.startsWith('node:') || !packages.has(packageName(specifier))) continue;
      const use = uses.get(specifier) ?? { names: new Set(), default: false, namespace: false };
      uses.set(specifier, use);
      const named = /\{([^}]*)\}/.exec(clause);
      for (const item of named ? named[1].split(',') : []) {
        const name = item.trim().split(/\s+as\s+/)[0].trim();
        if (name && !name.startsWith('type ')) use.names.add(name);
      }
      const outside = clause.replace(/\{[^}]*\}/, '').split(',').map((part) => part.trim()).filter(Boolean);
      for (const part of outside) {
        if (part.startsWith('*')) use.namespace = true;
        else use.default = true;
      }
    }
  }
  return uses;
}

// Replaces each production package with a tree-shaken ESM bundle of exactly what OEP
// imports. Package manifests and license files stay for the version check and notices.
export async function slimNodeModules(files, packagePaths) {
  const packages = new Map(packagePaths.map((path) => [path.split('node_modules/').at(-1), path]));
  const uses = packageImports(files, packages);
  const bundles = {};
  const exportsByPackage = new Map();
  for (const [specifier, use] of [...uses].sort(([a], [b]) => a.localeCompare(b))) {
    const name = packageName(specifier);
    const subpath = specifier.slice(name.length) || '';
    const lines = [];
    if (use.names.size) lines.push('export { ' + [...use.names].sort().join(', ') + ' } from ' + JSON.stringify(specifier) + ';');
    if (use.default) lines.push('export { default } from ' + JSON.stringify(specifier) + ';');
    if (use.namespace) lines.push('export * from ' + JSON.stringify(specifier) + ';');
    const file = 'oep-bundle' + (subpath ? subpath.replace(/[^\w]+/g, '-') : '') + '.mjs';
    bundles[packages.get(name) + '/' + file] = await bundle({ stdin: { contents: lines.join('\n'), resolveDir: root, loader: 'js' },
      format: 'esm', minify: true, banner: { js: bundleBanner } });
    const map = exportsByPackage.get(name) ?? {};
    map['.' + subpath] = './' + file;
    exportsByPackage.set(name, map);
  }
  for (const [name, path] of packages) {
    const metadata = JSON.parse(Buffer.from(files[path + '/package.json']).toString('utf8'));
    for (const file of Object.keys(files)) {
      if (!file.startsWith(path + '/')) continue;
      const rest = file.slice(path.length + 1);
      if (rest.startsWith('node_modules/')) continue;
      if (rest.includes('/') || !/^(licen[cs]e|copying|notice)(?:[._-].*)?$/i.test(rest)) delete files[file];
    }
    const exports = exportsByPackage.get(name);
    if (!exports) continue;
    files[path + '/package.json'] = Buffer.from(JSON.stringify({ name: metadata.name, version: metadata.version,
      license: metadata.license, type: 'module', exports }, null, 2) + '\n');
  }
  Object.assign(files, bundles);
  return [...uses.keys()];
}

// Licenses of the tools that build the desktop release, listed in THIRD_PARTY_LICENSES.md.
export function desktopBuildTools(lock, pin) {
  const text = (path) => readFileSync(join(root, path), 'utf8');
  const npm = (name, license) => {
    const entry = lock.packages['node_modules/' + name];
    return { name, version: entry.version, license, source: entry.resolved, integrity: entry.integrity, type: 'application',
      purl: 'pkg:npm/' + name.replace('@', '%40') + '@' + entry.version, tool: true,
      text: text('node_modules/' + name + '/' + (name === 'esbuild' ? 'LICENSE.md' : 'LICENSE')) };
  };
  return [
    npm('esbuild', 'MIT'), npm('resedit', 'MIT'), npm('pe-library', 'MIT'), npm('@electron/fuses', 'MIT'),
    { name: 'NSIS', version: pin.nsis.version, license: 'Zlib AND CPL-1.0', source: pin.nsis.source, sha256: pin.nsis.sha256,
      type: 'application', purl: 'pkg:generic/nsis@' + pin.nsis.version, tool: true, text: text('scripts/release/licenses/nsis.license') },
  ];
}

// Upstream Electron files at the release root, scanned like the other pinned runtimes.
export function electronFile(path) {
  return path === 'OEP.exe' || runtimeFiles.has(path) || /^locales\/[\w-]+\.pak$/.test(path) ||
    path === 'LICENSE.electron.txt' || path === 'LICENSES.chromium.html';
}
