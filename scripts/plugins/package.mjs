import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { packPlugin } from '../../apps/app-sdk/src/pack.ts';

// The packer lives with the Application SDK (apps/app-sdk), which ships inside OEP as the oep-app command.
export { packPlugin };

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const mode = ['--validate', '--pack'].includes(args[0]) ? args.shift() : undefined;
  const [input, output, ...extra] = args;
  if (!input || extra.length || (mode === '--validate' && output !== undefined) ||
    (output !== undefined ? !/\.oep(?:app|plugin)$/.test(output) : mode === undefined)) {
    // .oepapp is the Application file name. .oepplugin still works for a developer who targets an older OEP.
    console.error('Usage: node scripts/plugins/package.mjs <source-directory> <output.oepapp>');
    console.error('       npm run plugin:validate -- <source-directory>');
    console.error('       npm run plugin:pack -- <source-directory> [output.oepapp]');
    process.exit(1);
  }
  try {
    const { bytes, digest, manifest } = packPlugin(input);
    if (mode === '--validate') {
      console.log(`Validated ${manifest.id} ${manifest.version} (${manifest.format}) against the OEP Application parser. SHA-256 ${digest}`);
      for (const { type, importance, handler } of manifest.events) {
        console.log(`Event ${type} (${importance}) → ${handler.kind}`);
      }
    } else {
      const target = output ?? join('dist', 'plugins', `${manifest.id}-${manifest.version}-unsigned-dev.oepapp`);
      if (!output) mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, bytes, { flag: 'wx' });
      console.log(`Packed OEP Application SHA-256 ${digest}\nUnsigned development package: ${target}`);
    }
  } catch (error) {
    console.error('Application packaging failed' + (error?.code ? ' (' + error.code + ')' : '. Check the source manifest and payload.'));
    process.exitCode = 1;
  }
}
