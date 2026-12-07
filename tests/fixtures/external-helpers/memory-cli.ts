import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { ExternalExecutor, type ExternalLauncher } from '../../../apps/adapter/src/runs/external-executor.ts';
import type { Runtime } from '../../../apps/launcher/src/runtime.ts';
import type { HelperModel } from '../../../apps/adapter/src/runs/helper-models.ts';
import type { HelperAccess } from '../../../apps/adapter/src/runs/external-cli.ts';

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
  // The edit callback may return the helper's reply.
  edit = (work: string, _prompt: string, _project?: string): string | void => writeFileSync(join(work, 'synthetic-result.txt'), 'Synthetic verified output\n'),
  models?: HelperModel[], { cursorReadOnly = true, platform = process.platform }: { cursorReadOnly?: boolean; platform?: NodeJS.Platform } = {}) {
  const launched: string[] = [];
  // The CLI arguments of each run.
  const runArgs: string[][] = [];
  // The files each run found in its work folder, as relative paths with forward slashes.
  const seen: string[][] = [];
  // The project folder each run was told to read in place, and the file names its index listed.
  const projects: (string | undefined)[] = [];
  const indexed: string[][] = [];
  // The paths OEP let each run read beyond its work folder.
  const accesses: (HelperAccess | undefined)[] = [];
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
          // Cursor's help lists its read-only mode unless the test asks for a version without it.
          if (cursor && args[0] === '--help') return { exit: 0, members: 1, orphans: 0,
            stdout: ['Usage: cursor-agent [options]', '  --print', '  --sandbox <mode>  enabled or disabled',
              ...(cursorReadOnly ? ['  --mode <mode>  plan or ask'] : []), '  -h, --help'].join('\n') };
          if (cursor) return { exit: 0, members: 1, orphans: 0, stdout: args[0] === '--version' ? '2026.11.22-e9042b2' :
            '{"status":"authenticated","isAuthenticated":true}' };
          const stdout = args[0] === '--version'
            ? provider === 'codex_cli' ? 'codex-cli 1.2.3' : '1.2.3 (Claude Code)'
            : provider === 'codex_cli' ? 'Logged in using ChatGPT' : '{"loggedIn":true,"authMethod":"api_key"}';
          return { exit: 0, stdout, members: 1, orphans: 0 };
        },
        ...auth,
        async run(args, { work, prompt, access: allowed }, signal, release) {
          signal.throwIfAborted();
          beforeRelease?.();
          await release();
          const [task, access = ''] = prompt.split('\n\nOEP project access\n');
          launched.push(prompt);
          runArgs.push(args);
          // Cursor 2026.11 has no sandbox helper on Windows and exits at start when the sandbox is asked for.
          if (cursor && platform === 'win32' && args[args.indexOf('--sandbox') + 1] === 'enabled') {
            return { exit: 1, stdout: '', stderr: 'Sandbox mode is enabled but not available on this platform.', members: 1, orphans: 0 };
          }
          // Claude Code's `--restricted` keeps its file tools inside its working directories: the work folder and each
          // `--add-dir` folder. A project or allowed path outside them cannot be read, whatever the read rules say.
          if (provider === 'claude_code' && args.includes('--restricted')) {
            const folders = [work.root, ...args.flatMap((arg, index) => args[index - 1] === '--add-dir' ? [arg] : [])];
            const inside = (path: string) => folders.some(folder => {
              const away = relative(folder, path);
              return away === '' || !away.startsWith('..') && !isAbsolute(away);
            });
            const unreachable = [...allowed?.project ? [allowed.project] : [], ...allowed?.grants ?? []].find(path => !inside(path));
            if (unreachable) return { exit: 1, stdout: '', stderr: `Read refused: ${unreachable} is outside the working directories.`, members: 1, orphans: 0 };
          }
          seen.push(readdirSync(work.root, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
            .map(entry => join(entry.parentPath, entry.name).slice(work.root.length + 1).replaceAll(sep, '/')).sort());
          const project = access.match(/^Project folder \(read it directly; never change files there\): (.+)$/m)?.[1];
          projects.push(project);
          accesses.push(allowed);
          const index = join(work.root, 'oep-inputs', 'project-files.txt');
          indexed.push(project && existsSync(index) ? readFileSync(index, 'utf8').split('\n').filter(line => line && !line.startsWith('#')) : []);
          const reply = edit(work.root, task, project) || 'Synthetic external reply';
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
  return { executor: new ExternalExecutor(root, launcher, { platform }), launcher, launched, seen, projects, indexed, accesses, runArgs };
}
