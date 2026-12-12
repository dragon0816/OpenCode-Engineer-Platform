// The Application SDK inside the OEP release (owner decision 2026-12-09): one bundled CLI on the Node runtime OEP
// already ships, the templates and the oep-app command, all under sdk/. The sources stay in apps/app-sdk/.
//   sdk/oep-app.mjs           the CLI with OEP's Application parser and its runtime dependencies, no dev dependencies
//   sdk/bin/oep-app.cmd       the command the agent terminal and the 終端機 tab put on PATH
//   sdk/bin/oep-app           the same command for Git Bash, which does not use PATHEXT (a POSIX sh shim)
//   sdk/templates/<name>/...  read-only starting points; `oep-app new` copies them into a project folder
//   sdk/lib/...               @oep/app-bridge (app-bridge.js and its types), oep-tokens.css and oep-base.css for page UIs
//   sdk/preview/...           the fake OEP host of `oep-app preview`, with OEP's own bridge host (app-bridge-host.js)
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('../../', import.meta.url));
export const appSdkSource = 'apps/app-sdk/';
export const appSdkRoot = 'sdk/';

const banner = "import { createRequire as __oepCreateRequire } from 'node:module';\n" +
  'const require = __oepCreateRequire(import.meta.url);';

/** The tracked template and command files, from git so the release never picks up an untracked file. */
function trackedFiles(prefix) {
  return execFileSync('git', ['ls-files', '-z', '--', prefix], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
}

/** The sdk/ files of a release, keyed by their release path. `version` is the OEP release version that `info` reports. */
export async function appSdkFiles(version) {
  const result = await build({
    entryPoints: [join(root, appSdkSource, 'src/cli.ts')], bundle: true, platform: 'node', format: 'esm', target: 'node22',
    write: false, logLevel: 'silent', minify: true, legalComments: 'eof', charset: 'utf8', banner: { js: banner },
    define: { 'process.env.OEP_APP_SDK_BUILD': JSON.stringify(version) },
  });
  if (result.outputFiles.length !== 1) throw new Error('Application SDK bundle produced an unexpected output');
  const files = { [appSdkRoot + 'oep-app.mjs']: Buffer.from(result.outputFiles[0].contents) };
  for (const path of trackedFiles(appSdkSource + 'bin/')) files[appSdkRoot + path.slice(appSdkSource.length)] = readFileSync(join(root, path));
  for (const folder of ['templates/', 'lib/', 'preview/']) {
    for (const path of trackedFiles(appSdkSource + folder)) files[appSdkRoot + path.slice(appSdkSource.length)] = readFileSync(join(root, path));
  }
  files[appSdkRoot + 'preview/app-bridge-host.js'] = readFileSync(join(root, 'apps/web/src/app-bridge-host.js'));
  if (!files[appSdkRoot + 'bin/oep-app.cmd'] || !files[appSdkRoot + 'bin/oep-app'] || !files[appSdkRoot + 'templates/hello/manifest.json'] ||
    !files[appSdkRoot + 'templates/page-ui/manifest.json'] || !files[appSdkRoot + 'preview/host.js'] || !files[appSdkRoot + 'lib/app-bridge.js']) {
    throw new Error('Application SDK files are missing');
  }
  return files;
}
