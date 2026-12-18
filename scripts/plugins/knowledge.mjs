// Builds the Knowledge pipeline Application (plugins/knowledge, oep.knowledge) into dist/plugins/Knowledge.oepapp
// after its Python tests pass. `--test-only` runs the tests and stops. The Python interpreter comes from OEP_PYTHON
// (it needs pypdfium2, the worker's declared dependency), else `python` on PATH.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { packPlugin } from './package.mjs';

const source = fileURLToPath(new URL('../../plugins/knowledge/', import.meta.url));
export const knowledgeArtifact = 'plugins/Knowledge.oepapp';

// 1.0.5: the page's own PDF preview runs OEP's pinned pdf.js (package.json pdfjs-dist), copied into ui/vendor/pdfjs/
// before packing, as the frozen Applications' page build does (scripts/plugins/application-ui.mjs). The folder is not
// committed (.gitignore); the fake host (tests/e2e/knowledge-page-host.ts) copies it the same way.
const pdfjsFiles = [['build/pdf.min.mjs', 'pdf.min.mjs'], ['build/pdf.worker.min.mjs', 'pdf.worker.min.mjs']];
export function vendorPdfjs() {
  const from = fileURLToPath(new URL('../../node_modules/pdfjs-dist/', import.meta.url));
  const to = join(source, 'payload', 'ui', 'vendor', 'pdfjs');
  mkdirSync(to, { recursive: true });
  for (const [file, name] of pdfjsFiles) {
    const target = join(to, name);
    const data = readFileSync(join(from, file));
    let same = false;
    try { same = readFileSync(target).equals(data); } catch { /* not copied yet */ }
    if (!same) copyFileSync(join(from, file), target);
  }
  return to;
}

/** The pdfjs-dist build files the page carries, by their vendored name (the release scan's digests, release-scan.mjs). */
export function pdfjsBuildFiles() {
  const from = fileURLToPath(new URL('../../node_modules/pdfjs-dist/', import.meta.url));
  return Object.fromEntries(pdfjsFiles.map(([file, name]) => [name, readFileSync(join(from, file))]));
}

// 1.0.6 (review N12): the standalone .oepapp carries pdf.js's Apache-2.0 licence text, outside ui/ (the page serves
// ui/ only). Not committed (.gitignore), copied from node_modules/pdfjs-dist/LICENSE before packing.
export function licensePdfjs() {
  const target = join(source, 'payload', 'licenses', 'pdfjs-LICENSE.md');
  const data = readFileSync(fileURLToPath(new URL('../../node_modules/pdfjs-dist/LICENSE', import.meta.url)));
  mkdirSync(dirname(target), { recursive: true });
  let same = false;
  try { same = readFileSync(target).equals(data); } catch { /* not copied yet */ }
  if (!same) writeFileSync(target, data);
  return target;
}

// manifest.json carries the page's ui block and the agent tools; the packer lists every payload file (ui/ included).
export const packKnowledgePlugin = () => { vendorPdfjs(); licensePdfjs(); return packPlugin(source); };

export function testKnowledgePlugin() {
  const python = process.env.OEP_PYTHON || 'python';
  execFileSync(python, ['-B', '-m', 'unittest', 'discover', '-s', 'tests', '-t', 'tests'],
    { cwd: source, stdio: 'inherit', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  testKnowledgePlugin();
  if (!process.argv.includes('--test-only')) {
    const { bytes, digest } = packKnowledgePlugin();
    const target = join(source, '..', '..', 'dist', knowledgeArtifact);
    mkdirSync(dirname(target), { recursive: true });
    const staging = target + '.' + randomUUID() + '.tmp';
    try {
      writeFileSync(staging, bytes, { flag: 'wx' });
      renameSync(staging, target);
    } finally { rmSync(staging, { force: true }); }
    console.log(resolve(target) + '\nSHA-256 ' + digest + '\nBytes ' + bytes.length);
  }
}
