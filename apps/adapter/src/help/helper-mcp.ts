import { randomBytes } from 'node:crypto';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startLoopbackMcp } from '../opencode/loopback-mcp.ts';
import type { Provider } from '../runs/external-ledger.ts';
import { helpGuidance, helpTools, helpTriggers, statusTool, type OepHelp } from './tools.ts';
import { stageCursorHelp } from './cursor-profile.ts';
import { brokerToolBudget } from '../opencode/tool-budget.ts';
import { createHelperHelpDirectory } from './helper-directories.ts';

const serverName = 'oep_help';
const headerName = 'OEP_HELP_MCP_TOKEN';
/** The variable that holds the help bridge's token on a Codex run; plugin settings keep it in the shell exclusion. */
export const codexHelpTokenName = headerName;
const statusQuery = /\b(?:doctor|gateway|diagnos\w*|troubleshoot\w*)\b|診斷|故障|無法/i;

/** How long an Application tool call through the bridge may take, queueing included: the Gateway broker's budget. */
export const helperAppToolBudget = brokerToolBudget(80_000);
/** The guidance a helper gets when the bridge serves Application tools (Knowledge pipeline design §5, S7). */
export const appToolGuidance = 'OEP Application tools (oep_*) are read-only and answer only from the repositories the owner granted ' +
  'this assistant. Cite the paths they return. They never change anything.';

export function codexHelpArgs(url: string, guidance = helpGuidance, appTools = false) {
  // Application tool jobs can take longer than Codex's default MCP tool timeout, so the bridge allows the broker budget.
  const timeout = appTools ? `, tool_timeout_sec=${Math.ceil(helperAppToolBudget / 1000) + 1}` : '';
  return ['-c', `mcp_servers={ ${serverName}={ url=${JSON.stringify(url)}, bearer_token_env_var="${headerName}"${timeout} } }`,
    '-c', `shell_environment_policy.exclude=["${headerName}"]`,
    '-c', 'developer_instructions=' + JSON.stringify(guidance)];
}

export function claudeHelpArgs(file: string, settings: string, guidance = helpGuidance) {
  return ['--strict-mcp-config', '--mcp-config', file, '--settings', settings, '--append-system-prompt', guidance];
}

/** The Application tools one assistant may use now, and how to run one (PluginRuntime.agentToolsFor and runTool). */
export type HelperApps = {
  tools: readonly { name: string; description: string; inputSchema: Record<string, unknown> }[];
  run: (name: string, args: unknown, signal: AbortSignal) => Promise<unknown>;
};

type HelperHelp = {
  args: string[];
  environment: Record<string, string>;
  prepare?: string[];
  prompt?: string;
  close: () => Promise<void>;
};

export async function startHelperHelp(help: OepHelp | undefined, provider: Provider, root: string, signal: AbortSignal,
  work?: string, query?: string, apps?: HelperApps): Promise<HelperHelp | undefined> {
  signal.throwIfAborted();
  const match = help?.bundle && query ? help.uiGuidance(query) : undefined;
  const helpOn = Boolean(help?.bundle) && (query === undefined || Boolean(match) || helpTriggers.test(query));
  // Application tools go to Claude Code and Codex only; Gemini CLI, Antigravity, Copilot and Cursor get none (design §5).
  const appTools = provider === 'claude_code' || provider === 'codex_cli' ? apps?.tools ?? [] : [];
  if (!helpOn && !appTools.length) return;
  // Copilot gets the public help text in its prompt: it is given no MCP server (external-cli.ts).
  if (provider === 'gemini_cli' || provider === 'antigravity_cli' || provider === 'copilot_cli') {
    if (!query || !help) return;
    const status = statusQuery.test(query) ? await Promise.resolve(help.invoke(statusTool, {}, 'public')).catch(() => undefined) : undefined;
    signal.throwIfAborted();
    const diagnostics = status ? '\nOEP status at the start of this turn: ' + JSON.stringify(status) : '';
    return { args: [], environment: {}, prompt: help.publicReference(query) + diagnostics, close: async () => {} };
  }
  const guidance = helpOn ? helpGuidance + (appTools.length ? '\n\n' + appToolGuidance : '') : appToolGuidance;
  const appNames = new Set(appTools.map(({ name }) => name));
  const bridge = await startLoopbackMcp({
    name: serverName, instructions: guidance, timeout: appTools.length ? helperAppToolBudget + 1000 : 8000,
    tools: [...(helpOn ? helpTools : []).map(({ name, description, properties, required }) => ({ name, description,
      inputSchema: { type: 'object', properties, required, additionalProperties: false },
      annotations: { readOnlyHint: true, destructiveHint: false } })),
    ...appTools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false } }))],
    invalidArguments: 'OEP help tool unavailable', failed: 'OEP help tool unavailable',
    async invoke(name, args, requestSignal) {
      if (signal.aborted || requestSignal.aborted) return;
      if (typeof name === 'string' && appNames.has(name)) {
        // The grant check, the read-only job and the slot wait all happen in the runtime, within this budget.
        const active = AbortSignal.any([signal, requestSignal, AbortSignal.timeout(helperAppToolBudget)]);
        try {
          const result = await apps!.run(name, args, active);
          return { content: [{ type: 'text', text: JSON.stringify(result ?? null) }] };
        } catch (error) {
          if (signal.aborted || requestSignal.aborted) return;
          const code = typeof (error as { code?: unknown })?.code === 'string' ? (error as { code: string }).code :
            active.aborted ? 'tool-execution-timeout' : 'tool-execution-failed';
          return { content: [{ type: 'text', text: JSON.stringify({ isError: true, error: code }) }], isError: true };
        }
      }
      if (!helpOn || !help) return;
      const result = await help.invoke(name, args, 'public');
      if (result === undefined || signal.aborted || requestSignal.aborted) return;
      return { content: [{ type: 'text', text: JSON.stringify(result) }], ...('state' in result && { isError: true }) };
    },
  });
  let directory: string | undefined;
  let cleanWorkspace: (() => void) | undefined;
  let closed: Promise<void> | undefined;
  const close = () => closed ??= (async () => {
    try { await bridge.close(); }
    finally {
      try { cleanWorkspace?.(); }
      finally { if (directory) rmSync(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
    }
  })();
  try {
    signal.throwIfAborted();
    const { url, headers } = bridge.config;
    let environment: Record<string, string> = {};
    let args: string[];
    let prepare: string[] | undefined;
    if (provider === 'codex_cli') {
      environment = { [headerName]: headers.Authorization.slice('Bearer '.length) };
      args = codexHelpArgs(url, guidance, appTools.length > 0);
    } else {
      directory = createHelperHelpDirectory(root);
      if (provider === 'claude_code') {
        const file = join(directory, 'mcp.json');
        writeFileSync(file, JSON.stringify({ mcpServers: { [serverName]: { type: 'http', url, headers } } }),
          { flag: 'wx', mode: 0o600 });
        // Safe mode disables even explicitly configured MCP. Keep restricted mode and disable local customizations.
        const settings = join(directory, 'settings.json');
        // The help tools are on the command line's allow list (external-cli.ts); Application tools are allowed here by name.
        writeFileSync(settings, JSON.stringify({ disableAllHooks: true, disableClaudeAiConnectors: true, autoMemoryEnabled: false,
          ...(appTools.length && { permissions: { allow: appTools.map(({ name }) => `mcp__${serverName}__${name}`) } }) }),
          { flag: 'wx', mode: 0o600 });
        environment = { CLAUDE_CONFIG_DIR: directory, CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1' };
        args = claudeHelpArgs(file, settings, guidance);
      } else {
        if (!work) throw new Error('Cursor help needs a staged workspace');
        const name = serverName + '_' + randomBytes(6).toString('hex');
        cleanWorkspace = stageCursorHelp(work, { mcpServers: { [name]: { url, headers } } });
        // Keep the owner's CLI settings. Write only the OEP server approval to disposable Cursor project data.
        environment = { CURSOR_DATA_DIR: directory };
        prepare = ['mcp', 'enable', name];
        args = [];
      }
    }
    return { args, environment, prepare, prompt: match ? '\n\n' + match : undefined, close };
  } catch (error) {
    await close();
    throw error;
  }
}
