import type { securityBlockReason } from './windows-security-block.ts';

export const startupStages = ['opencode-version-timeout', 'opencode-version-failed', 'pin-verify',
  'job-start-failed', 'job-exited-before-readiness', 'knowledge', 'broker', 'profile', 'other'] as const;

export type StartupStage = typeof startupStages[number];
export type StartupStatus = { stage: StartupStage; executionPolicyBlocked?: true; reason?: typeof securityBlockReason };

export function isStartupStage(value: unknown): value is StartupStage {
  return startupStages.some(stage => stage === value);
}
