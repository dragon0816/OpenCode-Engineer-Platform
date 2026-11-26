import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Provider } from '../../../apps/adapter/src/runs/external-ledger.ts';
import { windowsExternalIsolation, windowsHelperOs } from '../../../apps/adapter/src/runs/external-windows.ts';
import { subscriptionSupervisor } from './fake-subscription.ts';

export function subscriptionHelper(root: string, profile: string) {
  mkdirSync(profile);
  const os = windowsHelperOs(root, () => subscriptionSupervisor(profile));
  return {
    isolation: windowsExternalIsolation(root, os),
    mode: (provider: Provider, value: string) => writeFileSync(join(profile, provider + '.mode'), value),
    approveDevice: () => writeFileSync(join(profile, 'approve-device'), ''),
    approveCursor: () => writeFileSync(join(profile, 'approve-cursor'), ''),
    syntheticCredential: 'synthetic-subscription-credential-do-not-relay',
    code: 'synthetic-one-time-code#state',
  };
}
