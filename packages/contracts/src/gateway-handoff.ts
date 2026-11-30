export const gatewayHandoffStatusFile = 'gateway-handoff.status';

export const gatewayHandoffStages = [
  'detected', 'pack-absent', 'pack-invalid', 'pack-hash-mismatch', 'pack-extract-failed', 'installer-missing',
  'installer-ok', 'sign-in-pending', 'health-failed', 'copy-failed', 'port-busy', 'installer-other', 'installer-timeout',
  'handoff-missing', 'handoff-invalid', 'key-unavailable', 'settings-failed', 'configured', 'select-model',
  'models-failed', 'local-gateway-restarting',
] as const;

export type GatewayHandoffStage = typeof gatewayHandoffStages[number];

export function gatewayHandoffStage(value: string) {
  return gatewayHandoffStages.find(stage => stage === value);
}
