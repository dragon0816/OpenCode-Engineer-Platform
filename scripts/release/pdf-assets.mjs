import { readFileSync, readdirSync } from 'node:fs';
import { pdfAssetType, pdfPackage } from '../../apps/adapter/src/http/pdf-assets.ts';
import { npmComponent } from './compliance.mjs';

const read = (path) => readFileSync(new URL('../../' + path, import.meta.url));
const directories = ['build', 'cmaps', 'standard_fonts', 'wasm'];
const notices = [
  ['Adobe CMaps', 'BSD-3-Clause', ['cmaps/LICENSE']],
  ['Foxit standard fonts', 'BSD-3-Clause', ['standard_fonts/LICENSE_FOXIT']],
  ['JBIG2', 'BSD-3-Clause AND Apache-2.0', ['wasm/LICENSE_JBIG2', 'wasm/LICENSE_PDFJS_JBIG2']],
  ['OpenJPEG', 'BSD-2-Clause', ['wasm/LICENSE_OPENJPEG', 'wasm/LICENSE_PDFJS_OPENJPEG']],
  ['QCMS', 'MIT', ['wasm/LICENSE_QCMS', 'wasm/LICENSE_PDFJS_QCMS']],
];

export function collectPDFAssets(files, lock) {
  const entry = lock.packages[pdfPackage];
  for (const path of ['package.json', 'LICENSE']) files[pdfPackage + '/' + path] = read(pdfPackage + '/' + path);
  const metadata = JSON.parse(files[pdfPackage + '/package.json']);
  if (metadata.version !== entry.version || metadata.license !== 'Apache-2.0') throw new Error('PDF.js package pin mismatch');
  for (const directory of directories) {
    const path = pdfPackage + '/' + directory;
    for (const name of readdirSync(new URL('../../' + path + '/', import.meta.url))) {
      if (pdfAssetType(directory + '/' + name)) files[path + '/' + name] = read(path + '/' + name);
    }
  }
  return [npmComponent(pdfPackage, entry, files), ...notices.map(([name, license, paths]) => ({
    name, version: entry.version, source: entry.resolved, integrity: entry.integrity, license,
    purl: 'pkg:npm/pdfjs-dist@' + entry.version + '#' + paths[0], type: 'library',
    text: paths.map((path) => (files[pdfPackage + '/' + path] = read(pdfPackage + '/' + path)).toString('utf8')).join('\n\n'),
  }))];
}
