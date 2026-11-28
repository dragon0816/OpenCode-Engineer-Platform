// The machine that hosts a project folder. The project's orchestrator runs on the same host.
// Only this computer is implemented. Remote hosts plug in here later (docs/design/ASSISTANT_PROJECT_FOLDER.md).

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
}

export const localHostId = 'local';

export const localProjectHost: ProjectHost = Object.freeze({
  id: localHostId,
  label: 'This computer',
  kind: 'local',
  reachable: async () => true,
  orchestratorHere: true,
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
