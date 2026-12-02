export const gatewayHandoffStatusFile = 'gateway-handoff.status';
export const gatewayRemoteSetupFile = 'gateway-remote-setup.pending';
/** The built-in gateway install result (Install-OEPDesktop.ps1 writes it beside the handoff status). */
export const gatewayBuiltinStatusFile = 'gateway-builtin.status';
export const gatewayBuiltinSetupFile = 'gateway-builtin-setup.pending';

export const gatewayHandoffStages = [
  'detected', 'pack-absent', 'pack-invalid', 'pack-hash-mismatch', 'pack-extract-failed', 'installer-missing',
  'installer-ok', 'sign-in-pending', 'health-failed', 'copy-failed', 'port-busy', 'installer-other', 'installer-timeout',
  'handoff-missing', 'handoff-invalid', 'key-unavailable', 'settings-failed', 'configured', 'select-model',
  'models-failed', 'local-gateway-restarting', 'not-running', 'existing-kept',
] as const;

export const gatewayBuiltinStages = [
  'builtin-installed', 'builtin-needs-upstream', 'builtin-sign-in-pending', 'builtin-lan-declined', 'builtin-lan-failed',
  'builtin-firewall-removal-pending',
  'builtin-config-invalid', 'builtin-unavailable', 'builtin-failed', 'builtin-port-busy',
  'builtin-render-failed', 'builtin-start-failed', 'builtin-models-failed',
  'builtin-current', 'builtin-refreshed', 'builtin-refresh-failed', 'builtin-not-ours',
] as const;

export type GatewayHandoffStage = typeof gatewayHandoffStages[number];
export type GatewayBuiltinStage = typeof gatewayBuiltinStages[number];

export function gatewayHandoffStage(value: string) {
  return gatewayHandoffStages.find(stage => stage === value);
}

export function gatewayBuiltinStage(value: string) {
  return gatewayBuiltinStages.find(stage => stage === value);
}
