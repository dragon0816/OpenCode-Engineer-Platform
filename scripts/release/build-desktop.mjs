// npm run build:desktop [-- <version> [<output folder>]]
// Builds dist/OEP-<version>-windows-x64-desktop.zip (portable copy and upgrade source) and
// dist/OEP-<version>-windows-x64-desktop-setup.exe (NSIS), then extracts the
// finished installer and checks every extracted file against the release manifest.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { unzipSync } from 'fflate';
import { desktopIcon } from './desktop-icon.mjs';
import { signFile } from './desktop.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const nsisPin = JSON.parse(readFileSync(join(root, 'config/runtime.pin.json'), 'utf8')).nsis;

async function cached(url, expected) {
  const cache = join(root, 'dist', '.cache');
  const target = join(cache, expected);
  try {
    const bytes = readFileSync(target);
    if (sha256(bytes) === expected) return bytes;
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const response = await fetch(url, { signal: AbortSignal.timeout(180_000) });
  if (!response.ok) throw new Error('NSIS download failed with HTTP ' + response.status);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (sha256(bytes) !== expected) throw new Error('NSIS SHA-256 mismatch');
  mkdirSync(cache, { recursive: true });
  writeFileSync(target + '.tmp', bytes);
  renameSync(target + '.tmp', target);
  return bytes;
}

function writeTree(folder, files) {
  for (const [name, bytes] of Object.entries(files)) {
    if (name.endsWith('/')) continue;
    const target = join(folder, ...name.split('/'));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bytes);
  }
}

function listTree(folder, base = folder, found = []) {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) listTree(path, base, found);
    else if (entry.isFile()) found.push(relative(base, path).split(sep).join('/'));
    else throw new Error('Unexpected entry in the installer payload');
  }
  return found;
}

// The installer must reproduce exactly the files the release manifest lists.
export function verifyInstallerPayload(folder) {
  const manifestPath = 'config/release.manifest.json';
  const manifest = JSON.parse(readFileSync(join(folder, manifestPath), 'utf8'));
  const expected = new Map(manifest.files.map((file) => [file.path, file]));
  const present = listTree(folder).filter((path) => path !== manifestPath);
  if (present.length !== expected.size) throw new Error('Installer payload file count differs from the manifest');
  for (const path of present) {
    const file = expected.get(path);
    const bytes = readFileSync(join(folder, ...path.split('/')));
    if (!file || bytes.length !== file.size || sha256(bytes) !== file.sha256) throw new Error('Installer payload differs: ' + path);
  }
  return manifest;
}

async function main() {
  const [version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version, output = join(root, 'dist')] =
    process.argv.slice(2);
  if (!/^\d+\.\d+\.\d+$/.test(version) || !process.env.npm_execpath) {
    throw new Error('Use npm run build:desktop with a three-part version.');
  }
  const out = resolve(output);
  execFileSync(process.execPath, [join(root, 'scripts/release/build-release.mjs'), version, out, '--desktop'], { stdio: 'inherit' });
  const zipName = 'OEP-' + version + '-windows-x64-desktop.zip';
  const setupName = 'OEP-' + version + '-windows-x64-desktop-setup.exe';
  const zipPath = join(out, zipName);
  const zip = readFileSync(zipPath);
  const manifestSha256 = sha256(unzipSync(zip, { filter: ({ name }) => name === 'config/release.manifest.json' })['config/release.manifest.json']);
  const scratch = mkdtempSync(join(tmpdir(), 'oep-desktop-'));
  try {
    const nsis = join(scratch, 'nsis');
    writeTree(nsis, unzipSync(await cached(nsisPin.source, nsisPin.sha256)));
    const makensis = join(nsis, 'nsis-' + nsisPin.version, 'makensis.exe');
    const icon = join(scratch, 'oep.ico');
    writeFileSync(icon, desktopIcon());
    const setup = join(scratch, setupName);
    const started = Date.now();
    execFileSync(makensis, ['-V2', '-INPUTCHARSET', 'UTF8', '-DVERSION=' + version, '-DPAYLOAD=' + zipPath,
      '-DPAYLOAD_SHA256=' + sha256(zip), '-DMANIFEST_SHA256=' + manifestSha256, '-DWINDOWS_SCRIPTS=' + join(root, 'scripts/windows'),
      '-DOUTFILE=' + setup, '-DICON=' + icon, join(root, 'scripts/release/desktop-installer.nsi')], { stdio: 'inherit' });
    const compressSeconds = Math.round((Date.now() - started) / 1000);
    const check = join(scratch, 'check');
    execFileSync(setup, ['/EXTRACT=' + check], { stdio: 'ignore', timeout: 600_000 });
    const manifest = verifyInstallerPayload(check);
    const installer = signFile(readFileSync(setup), 'setup.exe');
    writeFileSync(join(out, setupName), installer);
    const installedBytes = manifest.files.reduce((sum, file) => sum + file.size, 0) +
      statSync(join(check, 'config', 'release.manifest.json')).size;
    const sumsPath = join(out, 'SHA256SUMS');
    const sums = readFileSync(sumsPath, 'utf8').split('\n').filter((line) => line && !line.endsWith('  ' + setupName));
    sums.push(sha256(installer) + '  ' + setupName);
    writeFileSync(sumsPath, sums.sort((a, b) => a.slice(66).localeCompare(b.slice(66))).join('\n') + '\n');
    const report = {
      version, electron: manifest.components.find(({ name }) => name === 'Electron')?.version, nsis: nsisPin.version,
      releaseManifestSha256: manifestSha256,
      installedFiles: manifest.files.length + 1, installedBytes,
      zip: { name: zipName, bytes: zip.length, sha256: sha256(zip) },
      setup: { name: setupName, bytes: installer.length, sha256: sha256(installer), signed: Boolean(process.env.OEP_SIGN_COMMAND) },
      compressSeconds,
    };
    writeFileSync(join(out, 'OEP-' + version + '-windows-x64-desktop.build.json'), JSON.stringify(report, null, 2) + '\n');
    const mib = (bytes) => (bytes / 1048576).toFixed(1) + ' MiB';
    console.log(setupName + ' ' + mib(installer.length) + '; installed ' + mib(installedBytes) + '; payload matches the release manifest.');
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  try { await main(); }
  catch (error) {
    console.error(error instanceof Error ? error.message : 'Desktop build failed.');
    process.exitCode = 1;
  }
}
