import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import type { runHelperProcess } from '../../apps/adapter/src/runs/external-direct.ts';
import { ExternalExecutor } from '../../apps/adapter/src/runs/external-executor.ts';
import { externalHelperInstaller, type InstallableHelper } from '../../apps/adapter/src/runs/external-install.ts';
import type { Provider } from '../../apps/adapter/src/runs/external-ledger.ts';
import { helperAdapterRuntime } from '../fixtures/external-helpers/memory-cli.ts';
import { dataDirectory } from './test-data.ts';

export const helperSettings = '/api/settings/external-helpers';
export const cursorVersion = '2026.11.22-e9042b2';
export const installerSecret = 'synthetic-installer-credential';
export const success = { exit: 0, stdout: 'Synthetic installer completed', members: 1, orphans: 0 };

type Runner = typeof runHelperProcess;
const versionOutput: Record<InstallableHelper, string> = {
  cursor_agent: cursorVersion, gemini_cli: '1.2.3', codex_cli: 'codex-cli 1.2.3', claude_code: '1.2.3 (Claude Code)',
  copilot_cli: 'GitHub Copilot CLI 1.2.3.',
};

// Which helper a fake installer call installs, from its arguments.
export function installedBy(args: string[]): InstallableHelper {
  const text = args.join(' ');
  if (text.includes('@openai/codex') || text.includes('install-codex.ps1')) return 'codex_cli';
  if (text.includes('@anthropic-ai/claude-code') || text.includes('claude.ai/install.ps1')) return 'claude_code';
  if (text.includes('@google/gemini-cli')) return 'gemini_cli';
  if (text.includes('@github/copilot')) return 'copilot_cli';
  return 'cursor_agent';
}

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
  const installed = new Set<InstallableHelper>();
  const calls: Parameters<Runner>[0][] = [];
  const checks: Provider[] = [];
  const executor = new ExternalExecutor(root, {
    async connect(provider) {
      checks.push(provider);
      if (provider === 'antigravity_cli' || !installed.has(provider)) return { installation: 'missing' };
      return {
        async probe(args) {
          if (args[0] === '--version') return { ...success, stdout: versionOutput[provider] };
          if (provider === 'cursor_agent') return { ...success, stdout: '{"status":"unauthenticated","isAuthenticated":false}' };
          if (provider === 'codex_cli') return { ...success, exit: 1, stdout: 'Not logged in' };
          if (provider === 'claude_code') return { ...success, exit: 1, stdout: '{"loggedIn":false,"authMethod":"none"}' };
          if (provider === 'copilot_cli') return { ...success, exit: 1, stdout: '{"login":"signedOut"}' };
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
    const provider = installedBy(launch.args);
    if (result.exit === 0 && options.appears !== false) {
      // The Claude native installer is checked by the program it leaves behind.
      if (provider === 'claude_code' && launch.args.at(-1)?.includes('claude.ai')) {
        mkdirSync(join(root, '.local', 'bin'), { recursive: true });
        writeFileSync(join(root, '.local', 'bin', 'claude.exe'), 'Synthetic file, never executed.');
      }
      installed.add(provider);
    }
    return result;
  });
  const adapter = await startAdapter(root, helperAdapterRuntime(root), () => {}, true, undefined, undefined, { executor, installHelper });
  try { await use({ root, pairURL: adapter.pairURL, calls, checks }); }
  finally { await adapter.close(); }
}
