import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import type { runHelperProcess } from '../../apps/adapter/src/runs/external-direct.ts';
import { ExternalExecutor } from '../../apps/adapter/src/runs/external-executor.ts';
import { externalHelperInstaller } from '../../apps/adapter/src/runs/external-install.ts';
import type { Provider } from '../../apps/adapter/src/runs/external-ledger.ts';
import { startRuntime } from '../../apps/launcher/src/runtime.ts';
import { dataDirectory } from './test-data.ts';

export const helperSettings = '/api/settings/external-helpers';
export const cursorVersion = '2026.11.22-e9042b2';
export const installerSecret = 'synthetic-installer-credential';
export const success = { exit: 0, stdout: 'Synthetic installer completed', members: 1, orphans: 0 };

type Runner = typeof runHelperProcess;

export async function withHelperInstaller(options: { node?: boolean; appears?: boolean; run?: Runner }, use: (fixture: {
  root: string; pairURL: () => string; calls: Parameters<Runner>[0][]; checks: Provider[];
}) => Promise<void>) {
  const root = dataDirectory();
  const bin = join(root, 'bin');
  mkdirSync(bin);
  if (options.node) {
    for (const file of ['node.exe', 'npm.cmd']) writeFileSync(join(bin, file), 'Synthetic file, never executed.');
  }
  const owner = { USERPROFILE: root, PATH: bin, APPDATA: join(root, 'roaming'), LOCALAPPDATA: join(root, 'local'),
    CURSOR_API_KEY: installerSecret };
  const installed = new Set<Provider>();
  const calls: Parameters<Runner>[0][] = [];
  const checks: Provider[] = [];
  const executor = new ExternalExecutor(root, {
    async connect(provider) {
      checks.push(provider);
      if (!installed.has(provider)) return { installation: 'missing' };
      return {
        async probe(args) {
          if (args[0] === '--version') return { ...success, stdout: provider === 'cursor_agent' ? cursorVersion : '1.2.3' };
          if (provider === 'cursor_agent') return { ...success, stdout: '{"status":"unauthenticated","isAuthenticated":false}' };
          return { ...success, exit: 1, stdout: '{"authType":"none"}' };
        },
        async run() { throw new Error('The install fixture only runs probes'); },
      };
    },
  });
  const installHelper = externalHelperInstaller(owner, async (launch) => {
    calls.push(launch);
    launch.onOutput?.();
    const result = await options.run?.(launch) ?? success;
    if (result.exit === 0 && options.appears !== false) installed.add(launch.args[0] === 'install' ? 'gemini_cli' : 'cursor_agent');
    return result;
  });
  mkdirSync(join(root, 'run'));
  const runtime = await startRuntime(join(root, 'run'), { alias: 'synthetic', key: randomUUID(),
    url: 'http://example.invalid/v1', isolatedJob: true, fetch: async () => Response.json({ data: [] }) }, join(root, 'p'));
  try {
    const adapter = await startAdapter(root, runtime, () => {}, true, undefined, undefined, { executor, installHelper });
    try { await use({ root, pairURL: adapter.pairURL, calls, checks }); }
    finally { await adapter.close(); }
  } finally { await runtime.stop(); }
}
