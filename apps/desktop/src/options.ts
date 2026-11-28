import { dirname, isAbsolute, join, resolve } from 'node:path';

export type DesktopOptions = {
  dataRoot: string;
  profile: string;
  releaseRoot: string;
  background: boolean;
};

// Shortcuts pass the data root explicitly, like the browser flavor's -DataRoot argument.
export function desktopOptions(argv: readonly string[], env: NodeJS.ProcessEnv, execPath: string): DesktopOptions {
  const flag = argv.findLast((value) => value.startsWith('--data-root='));
  const requested = flag?.slice('--data-root='.length) || env.OEP_DATA_DIR || (env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'OEP'));
  if (!requested || !isAbsolute(requested)) throw new Error('The OEP data directory must be absolute');
  const dataRoot = resolve(requested);
  if (dataRoot === resolve(dataRoot, '..')) throw new Error('The OEP data directory cannot be a drive root');
  return {
    dataRoot,
    // Chromium's profile, caches and locks stay beside the data root, outside backups and restores.
    profile: dataRoot + '.desktop',
    releaseRoot: dirname(execPath),
    background: argv.includes('--background'),
  };
}
