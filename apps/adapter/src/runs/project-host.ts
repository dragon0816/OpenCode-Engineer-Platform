// The machine that hosts a project folder. The project's orchestrator runs on the same host.
// Only this computer is implemented. Remote hosts plug in here later (docs/design/ASSISTANT_PROJECT_FOLDER.md).
import { spawn } from 'node:child_process';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { HttpError } from '../http/errors.ts';

export type ProjectHostKind = 'local' | 'remote';

export interface ProjectHost {
  readonly id: string;
  /** English fallback label. The web UI localizes known host IDs. */
  readonly label: string;
  readonly kind: ProjectHostKind;
  /** True when OEP can reach the host now. A remote host would probe its agent here. */
  reachable(): Promise<boolean>;
  /** True when this OEP instance runs the project's orchestrator, which is the case only for its own host. */
  readonly orchestratorHere: boolean;
  readonly computerName: string;
  openFolder?(path: string): Promise<void>;
}

export const localHostId = 'local';

export const localProjectHost: ProjectHost = Object.freeze({
  id: localHostId,
  label: 'This computer',
  kind: 'local',
  reachable: async () => true,
  orchestratorHere: true,
  computerName: hostname(),
  openFolder(path: string) {
    const windows = process.env.SystemRoot;
    if (process.platform !== 'win32' || !windows || path.includes('"')) throw new HttpError(503, 'project-git-panel-explorer');
    const child = spawn(join(windows, 'explorer.exe'), ['"' + path + '"'],
      { windowsVerbatimArguments: true, detached: true, stdio: 'ignore', env: { SystemRoot: windows, WINDIR: windows } });
    return new Promise<void>((resolve, reject) => {
      child.once('error', () => reject(new HttpError(503, 'project-git-panel-explorer')));
      child.once('spawn', () => { child.unref(); resolve(); });
    });
  },
});

const hosts: readonly ProjectHost[] = [localProjectHost];

export function projectHosts(): readonly ProjectHost[] { return hosts; }

export function projectHost(id: string): ProjectHost | undefined {
  return hosts.find(host => host.id === id);
}

/** Host choices for the web UI. Reachability is checked when a project is saved, not on every listing. */
export function projectHostChoices() {
  return hosts.map(({ id, label, kind, orchestratorHere }) => ({ id, label, kind, orchestratorHere }));
}
