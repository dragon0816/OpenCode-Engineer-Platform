// npm run build:desktop [-- <version> [<output folder>] [--company-config <absolute file>] [--company-help <absolute folder>]]
// Builds dist/OEP-<version>-windows-x64-desktop.zip (portable copy and upgrade source) and
// dist/OEP-<version>-windows-x64-desktop-setup.exe (NSIS), then extracts the
// finished installer and checks every extracted file against the release manifest.
import { createHash } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { unzipSync } from 'fflate';
import { gatewaySetupConfigFile, parseGatewaySetupConfig } from '../../apps/adapter/src/llm-gateway/setup-config.ts';
import { desktopIcon } from './desktop-icon.mjs';
import { signFile } from './desktop.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const nsisPin = JSON.parse(readFileSync(join(root, 'config/runtime.pin.json'), 'utf8')).nsis;

function repositoryDirectories() {
  try {
    const entries = execFileSync('git', ['worktree', 'list', '--porcelain', '-z'], { cwd: root, encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'] }).split('\0');
    const directories = [root, ...entries.filter(entry => entry.startsWith('worktree ')).map(entry => entry.slice(9))];
    return [...new Set(directories.flatMap(directory => {
      try { return [resolve(directory), realpathSync.native(directory)]; }
      catch (error) { if (error.code === 'ENOENT') return [resolve(directory)]; throw error; }
    }))];
  } catch { throw new Error('Could not verify that the company input is outside the repository.'); }
}

function insideRepository(path, directories) {
  return directories.some(directory => {
    const suffix = relative(directory, path);
    return suffix === '' || (!isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith('..' + sep));
  });
}

function companyInput(path, directories, label) {
  if (!isAbsolute(path) || (process.platform === 'win32' && parse(path).root.length === 1)) {
    throw new Error('Use an absolute path for the ' + label + '.');
  }
  const outside = 'The ' + label + ' must be outside the repository and its worktrees.';
  if (insideRepository(resolve(path), directories)) throw new Error(outside);
  let physical;
  try { physical = realpathSync.native(path); }
  catch { throw new Error('Could not open the ' + label + '.'); }
  if (insideRepository(physical, directories)) throw new Error(outside);
  return physical;
}

function readCompanyConfig(path, directories) {
  const physical = companyInput(path, directories, 'company gateway config');
  let bytes;
  try {
    if (!statSync(physical).isFile()) throw new Error();
    bytes = readFileSync(physical);
  } catch { throw new Error('Could not read the company gateway config file.'); }
  try {
    const value = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
    if (parseGatewaySetupConfig(value)) return bytes;
  } catch { /* Parser errors can contain config values. */ }
  throw new Error('Invalid company gateway config. Supply a valid oep-gateway.json with an upstream URL and models.');
}

async function cached(url, expected) {
  const cache = process.env.OEP_RELEASE_CACHE || join(root, 'dist', '.cache');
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
  let args;
  try {
    args = parseArgs({ options: { 'company-config': { type: 'string' }, 'company-help': { type: 'string' } }, allowPositionals: true });
    if (args.positionals.length > 2) throw new Error();
  } catch { throw new Error('Use npm run build:desktop -- <version> [output folder] [--company-config <absolute file>] [--company-help <absolute folder>].'); }
  const [version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version, output = join(root, 'dist')] = args.positionals;
  if (!/^\d+\.\d+\.\d+$/.test(version) || !process.env.npm_execpath) {
    throw new Error('Use npm run build:desktop with a three-part version.');
  }
  const companyPath = args.values['company-config'] ?? process.env.OEP_COMPANY_GATEWAY_CONFIG;
  const companyHelpPath = args.values['company-help'];
  const repository = companyPath === undefined && companyHelpPath === undefined ? [] : repositoryDirectories();
  const companyConfig = companyPath === undefined ? undefined : readCompanyConfig(companyPath, repository);
  const companyHelpFolder = companyHelpPath === undefined ? undefined : companyInput(companyHelpPath, repository, 'company help folder');
  const companyHelp = companyHelpFolder && (await import('../help/build-help.mjs')).readHelpTopics(companyHelpFolder, 'company');
  if (companyConfig) console.log('company config: present/valid');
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
    const compile = async (name, payload, zipSha256, manifestHash, defines = []) => {
      const setup = join(scratch, name);
      const started = Date.now();
      const compilerArgs = ['-V2', '-INPUTCHARSET', 'UTF8', '-DVERSION=' + version, '-DPAYLOAD=' + payload,
        '-DPAYLOAD_SHA256=' + zipSha256, '-DMANIFEST_SHA256=' + manifestHash, '-DWINDOWS_SCRIPTS=' + join(root, 'scripts/windows'),
        '-DOUTFILE=' + setup, '-DICON=' + icon, ...defines, join(root, 'scripts/release/desktop-installer.nsi')];
      const code = await new Promise((resolve, reject) => {
        const compiler = spawn(makensis, compilerArgs, { stdio: 'inherit', windowsHide: true });
        compiler.once('error', reject);
        compiler.once('close', resolve);
      });
      if (code !== 0) throw new Error('NSIS could not compile ' + name + '.');
      return { setup, compressSeconds: Math.round((Date.now() - started) / 1000) };
    };
    const verify = (setup, check) => {
      execFileSync(setup, ['/EXTRACT=' + check], { stdio: 'ignore', timeout: 600_000, env: { ...process.env, TEMP: scratch, TMP: scratch } });
      return verifyInstallerPayload(check);
    };
    const companyName = 'OEP-' + version + '-windows-x64-desktop-company-setup.exe';
    const zipSha256 = sha256(zip);
    const editions = [[setupName, zipPath, zipSha256, manifestSha256]];
    if (companyConfig || companyHelp) {
      if (insideRepository(realpathSync.native(scratch), repository)) {
        throw new Error('The temporary directory for company input must be outside the repository and its worktrees.');
      }
      let payload = zipPath;
      let zipHash = zipSha256;
      let manifestHash = manifestSha256;
      if (companyHelp) {
        payload = join(scratch, 'company-release.zip');
        const company = (await import('./company-help.mjs')).companyHelpZip(zip, companyHelp);
        writeFileSync(payload, company.zip, { mode: 0o600 });
        zipHash = sha256(company.zip);
        manifestHash = company.manifestSha256;
      }
      const defines = [];
      if (companyConfig) {
        const embedded = join(scratch, gatewaySetupConfigFile);
        writeFileSync(embedded, companyConfig, { mode: 0o600 });
        const mode = parseGatewaySetupConfig(JSON.parse(companyConfig.toString('utf8').replace(/^\uFEFF/, ''))).mode ?? 'local';
        defines.push('-DCOMPANY_GATEWAY_CONFIG=' + embedded, '-DCOMPANY_GATEWAY_MODE=' + mode);
      }
      editions.push([companyName, payload, zipHash, manifestHash, defines]);
    }
    // Wait for both compilers before removing their temporary inputs.
    const compiled = await Promise.allSettled(editions.map(edition => compile(...edition)));
    const [{ setup, compressSeconds }, company] = compiled.map(result => {
      if (result.status === 'rejected') throw result.reason;
      return result.value;
    });
    const check = join(scratch, 'check');
    const manifest = verify(setup, check);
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
      zip: { name: zipName, bytes: zip.length, sha256: zipSha256 },
      setup: { name: setupName, bytes: installer.length, sha256: sha256(installer), signed: Boolean(process.env.OEP_SIGN_COMMAND) },
      compressSeconds,
    };
    writeFileSync(join(out, 'OEP-' + version + '-windows-x64-desktop.build.json'), JSON.stringify(report, null, 2) + '\n');
    const mib = (bytes) => (bytes / 1048576).toFixed(1) + ' MiB';
    console.log(setupName + ' ' + mib(installer.length) + '; installed ' + mib(installedBytes) + '; payload matches the release manifest.');
    if (company) {
      const companyCheck = join(scratch, 'check-company');
      verify(company.setup, companyCheck);
      const help = JSON.parse(readFileSync(join(companyCheck, 'help', 'v1.json'), 'utf8'));
      if (help.edition !== (companyHelp ? 'company' : 'public')) throw new Error('Installer help edition differs from the requested edition.');
      const companyInstaller = signFile(readFileSync(company.setup), 'company-setup.exe');
      writeFileSync(join(out, companyName), companyInstaller);
      console.log(companyName + ' SHA-256 ' + sha256(companyInstaller) + ' (internal distribution only)');
    }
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
