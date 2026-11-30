// Bundled data-analysis wheels for the builder sandbox (owner decision D9, DECISIONS 2026-11-29).
// Binary wheels only, hash-pinned in config/runtime.pin.json, unpacked without running package code into a private
// folder that only the sandbox adds to sys.path. OEP's own Python workers keep their environment.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { unzipSync } from 'fflate';

export const dataPackPrefix = 'vendor/python-data/site-packages/';
const pypi = 'https://files.pythonhosted.org/packages/';
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
// Upstream test suites are not needed at run time. Dropping them saves about 22 MB unpacked.
const testFolder = /^(?:numpy|pandas)\/(?:.+\/)?tests\//;

export function noticeText(name, archive) {
  const texts = Object.keys(archive).filter((path) => /\.dist-info\/(?:licen[cs]es\/.+|(?:licen[cs]e|copying|notice|authors)[^/]*)$/i.test(path) &&
    !path.endsWith('/')).sort();
  if (!texts.length) throw new Error('Missing license text in wheel ' + name);
  return texts.map((path) => '--- ' + path.split('.dist-info/')[1] + ' ---\n' + Buffer.from(archive[path]).toString('utf8')).join('\n\n');
}

/**
 * Unpacks the pinned data-pack wheels. `extra` are already verified wheels from the base set (openpyxl, et-xmlfile)
 * that the sandbox also needs; they are unpacked again here but listed once in the compliance inventory.
 */
export function unpackDataPack(pin, wheels, extra = []) {
  const files = {};
  const packages = [];
  const components = [];
  const add = (wheel, bytes, component) => {
    if (sha256(bytes) !== wheel.sha256) throw new Error('Python data pack SHA-256 mismatch: ' + wheel.name);
    const archive = unzipSync(bytes);
    for (const [name, data] of Object.entries(archive)) {
      if (name.endsWith('/') || testFolder.test(name)) continue;
      const docxTypes = wheel.name === 'python-docx' && name === 'docx/templates/default-docx-template/[Content_Types].xml';
      if (!docxTypes && !/^[\w.+/-]+$/.test(name) || name.split('/').some((part) => !part || part === '.' || part === '..') ||
          name.split('/')[0].endsWith('.data') || /\.pth$/i.test(name)) throw new Error('Unsupported wheel layout: ' + wheel.name);
      const path = dataPackPrefix + name;
      if (path in files) throw new Error('Duplicate wheel file: ' + name);
      files[path] = data;
    }
    packages.push({ name: wheel.name, version: wheel.version, sha256: wheel.sha256, license: wheel.license });
    if (component) {
      components.push({ name: wheel.name, version: wheel.version, type: 'library', license: wheel.license,
        purl: 'pkg:pypi/' + wheel.name.toLowerCase() + '@' + wheel.version, source: pypi + wheel.file, sha256: wheel.sha256,
        text: noticeText(wheel.name, archive) });
    }
  };
  for (const [index, wheel] of pin.wheels.entries()) add(wheel, wheels[index], true);
  for (const { wheel, bytes } of extra) add(wheel, bytes, false);
  packages.sort((a, b) => a.name.localeCompare(b.name));
  files[dataPackPrefix + 'oep-data-pack.json'] = Buffer.from(JSON.stringify({ format: 1, packages }, null, 2) + '\n');
  return { files, components };
}

export async function bundlePythonData(files, pin, baseWheels, download, searxngWheels = []) {
  if (!pin?.wheels?.length) return [];
  const bytes = await Promise.all(pin.wheels.map((wheel) => download(pypi + wheel.file, wheel.sha256)));
  const extra = await Promise.all((pin.fromBase ?? []).map(async (name) => {
    const component = baseWheels.find((item) => item.name === name);
    if (!component) throw new Error('Python data pack base wheel missing: ' + name);
    return { wheel: { name, version: component.version, sha256: component.sha256, license: component.license },
      bytes: await download(component.source, component.sha256) };
  }));
  for (const name of pin.fromSearxng ?? []) {
    const wheel = searxngWheels.find((item) => item.name === name);
    if (!wheel) throw new Error('Python data pack shared wheel missing: ' + name);
    extra.push({ wheel, bytes: await download(pypi + wheel.file, wheel.sha256) });
  }
  const pack = unpackDataPack(pin, bytes, extra);
  for (const path of Object.keys(pack.files)) if (path in files) throw new Error('Duplicate data pack file');
  Object.assign(files, pack.files);
  return pack.components;
}

/** Sizes for the installer report: wheel bytes, unpacked bytes, and an LZMA-free estimate is left to the caller. */
export function dataPackSize(packFiles) {
  return Object.values(packFiles).reduce((total, bytes) => total + bytes.byteLength, 0);
}

// Developer use: node scripts/release/python-data.mjs <target-folder>
// Downloads the pinned wheels (cached by SHA-256 in dist/.cache) and unpacks the pack for OEP_PYTHON_DATA_PACK.
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const target = process.argv[2];
  if (!target) {
    console.error('Usage: node scripts/release/python-data.mjs <target-folder>');
    process.exit(1);
  }
  const { download, pythonBaseWheels } = await import('./python-data-download.mjs');
  const pin = JSON.parse(readFileSync(join(root, 'config/runtime.pin.json'), 'utf8'));
  const files = {};
  await bundlePythonData(files, pin.pythonData, pythonBaseWheels(), download, pin.searxng.wheels);
  const output = resolve(target);
  const staging = output + '.staging';
  rmSync(staging, { recursive: true, force: true });
  for (const [path, bytes] of Object.entries(files)) {
    const destination = join(staging, path.slice(dataPackPrefix.length));
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, bytes);
  }
  rmSync(output, { recursive: true, force: true });
  renameSync(staging, output);
  console.log('Python data pack ready: ' + (dataPackSize(files) / 1024 / 1024).toFixed(1) + ' MiB unpacked.');
}
