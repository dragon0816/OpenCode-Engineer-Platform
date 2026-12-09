// Where the Application SDK of this OEP is (owner decision 2026-12-09): <release>/sdk in an installed OEP, apps/app-sdk in
// a source checkout. Its bin folder goes first on PATH for the agent terminal's folder commands and the 終端機 tab, so
// `oep-app` runs the SDK that matches this OEP's Application parser.
import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const release = fileURLToPath(new URL('../../../', import.meta.url));

export function appSdkLocation(root = release) {
  const packaged = join(root, 'sdk');
  const sdk = existsSync(join(packaged, 'oep-app.mjs')) ? packaged : join(root, 'apps', 'app-sdk');
  return { root: sdk, bin: join(sdk, 'bin'), templates: join(sdk, 'templates') };
}

/**
 * `env` with the SDK's bin folder first on its PATH (Windows names are case-insensitive: `Path` and `PATH` are one).
 * An entry for the same folder elsewhere on PATH is moved to the front, so no earlier folder can shadow this SDK.
 */
export function withAppSdkPath(env: NodeJS.ProcessEnv, bin = appSdkLocation().bin): NodeJS.ProcessEnv {
  const name = Object.keys(env).find(key => key.toUpperCase() === 'PATH') ?? 'PATH';
  const same = (folder: string) => folder.replace(/[\\/]+$/, '').toLowerCase() === bin.replace(/[\\/]+$/, '').toLowerCase();
  const rest = (env[name] ?? '').split(delimiter).filter(folder => folder && !same(folder));
  return { ...env, [name]: [bin, ...rest].join(delimiter) };
}
