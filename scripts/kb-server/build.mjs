import { copyFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = new URL('../../', import.meta.url);
const out = new URL('.phase0/build/kb-server/', root);
await mkdir(out, { recursive: true });
await build({
  entryPoints: [fileURLToPath(new URL('apps/kb-server/src/main.ts', root))],
  outfile: fileURLToPath(new URL('kb-server.mjs', out)),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
});
for (const helper of ['oep_job.py', 'KB-DataAcl.ps1', 'KB-ConnectCode.ps1']) {
  await copyFile(new URL('scripts/windows/' + helper, root), new URL(helper, out));
}
