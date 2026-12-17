// Builds the Knowledge pipeline Application (plugins/knowledge, oep.knowledge) into dist/plugins/Knowledge.oepapp
// after its Python tests pass. `--test-only` runs the tests and stops. The Python interpreter comes from OEP_PYTHON
// (it needs pypdfium2, the worker's declared dependency), else `python` on PATH.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { packPlugin } from './package.mjs';

const source = fileURLToPath(new URL('../../plugins/knowledge/', import.meta.url));
export const knowledgeArtifact = 'plugins/Knowledge.oepapp';

// manifest.json carries the page's ui block and the agent tools; the packer lists every payload file (ui/ included).
export const packKnowledgePlugin = () => packPlugin(source);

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
