import { randomUUID } from 'node:crypto';
import { readdirSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { ExternalExecutor, type ExternalLauncher } from '../../../apps/adapter/src/runs/external-executor.ts';
import type { Runtime } from '../../../apps/launcher/src/runtime.ts';
import type { HelperModel } from '../../../apps/adapter/src/runs/helper-models.ts';

export function helperAdapterRuntime(root: string, alias = 'synthetic') {
  return {
    root, version: '2.3.2', alias, aliases: [alias], builtInAliases: [alias], credentialsConfigured: true,
    aliasHealth: () => [{ alias, healthy: true }], gatewayObservation: () => ({}), checkAliases: async () => true,
    endpoint: { request: async () => new Response(null, { status: 503 }) }, redact: (value: string) => value,
    client: {
      session: { create: async (input: object) => ({ ...input, id: randomUUID() }) },
      message: { list: async () => ({ data: [] }) },
    },
  } as unknown as Runtime;
}

export function memoryHelper(root: string, beforeRelease?: () => void, authFixture?: () => ExternalLauncher | undefined,
  edit = (work: string, _prompt: string) => writeFileSync(join(work, 'synthetic-result.txt'), 'Synthetic verified output\n'),
  models?: HelperModel[]) {
  const launched: string[] = [];
  // The files each run found in its work folder, as relative paths with forward slashes.
  const seen: string[][] = [];
  const launcher: ExternalLauncher = {
    async connect(provider, signal) {
      const cursor = provider === 'cursor_agent';
      const auth = await authFixture?.()?.connect(provider, signal);
      if (auth && !('probe' in auth)) return auth;
      return {
        ...(provider === 'codex_cli' && models && { modelCatalog: async () => models }),
        async probe(args) {
          if (provider === 'gemini_cli') return { exit: 0, members: 1, orphans: 0, stdout: args[0] === '--version' ? '1.2.3' :
            '{"authType":"oauth-personal"}' };
          if (cursor) return { exit: 0, members: 1, orphans: 0, stdout: args[0] === '--version' ? '2026.11.22-e9042b2' :
            '{"status":"authenticated","isAuthenticated":true}' };
          const stdout = args[0] === '--version'
            ? provider === 'codex_cli' ? 'codex-cli 1.2.3' : '1.2.3 (Claude Code)'
            : provider === 'codex_cli' ? 'Logged in using ChatGPT' : '{"loggedIn":true,"authMethod":"api_key"}';
          return { exit: 0, stdout, members: 1, orphans: 0 };
        },
        ...auth,
        async run(_args, { work, prompt }, signal, release) {
          signal.throwIfAborted();
          beforeRelease?.();
          await release();
          launched.push(prompt);
          seen.push(readdirSync(work.root, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
            .map(entry => join(entry.parentPath, entry.name).slice(work.root.length + 1).replaceAll(sep, '/')).sort());
          edit(work.root, prompt);
          const reply = 'Synthetic external reply';
          const stdout = provider === 'codex_cli' ? [
            { type: 'thread.started' }, { type: 'turn.started' }, { type: 'item.completed', item: { type: 'agent_message', text: reply } },
            { type: 'turn.completed' },
          ].map((event) => JSON.stringify(event)).join('\n') : provider === 'gemini_cli' ? JSON.stringify({ response: reply, stats: {} }) :
            JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: reply });
          return { exit: 0, stdout, members: 1, orphans: 0 };
        },
      };
    },
  };
  return { executor: new ExternalExecutor(root, launcher), launched, seen };
}
