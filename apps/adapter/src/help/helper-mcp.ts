import { randomBytes } from 'node:crypto';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startLoopbackMcp } from '../opencode/loopback-mcp.ts';
import type { Provider } from '../runs/external-ledger.ts';
import { helpGuidance, helpTools, helpTriggers, statusTool, type OepHelp } from './tools.ts';
import { stageCursorHelp } from './cursor-profile.ts';
import { createHelperHelpDirectory } from './helper-directories.ts';

const serverName = 'oep_help';
const headerName = 'OEP_HELP_MCP_TOKEN';
/** The variable that holds the help bridge's token on a Codex run; plugin settings keep it in the shell exclusion. */
export const codexHelpTokenName = headerName;
const statusQuery = /\b(?:doctor|gateway|diagnos\w*|troubleshoot\w*)\b|診斷|故障|無法/i;

export function codexHelpArgs(url: string) {
  return ['-c', `mcp_servers={ ${serverName}={ url=${JSON.stringify(url)}, bearer_token_env_var="${headerName}" } }`,
    '-c', `shell_environment_policy.exclude=["${headerName}"]`,
    '-c', 'developer_instructions=' + JSON.stringify(helpGuidance)];
}

export function claudeHelpArgs(file: string, settings: string) {
  return ['--strict-mcp-config', '--mcp-config', file, '--settings', settings, '--append-system-prompt', helpGuidance];
}

type HelperHelp = {
  args: string[];
  environment: Record<string, string>;
  prepare?: string[];
  prompt?: string;
  close: () => Promise<void>;
};

export async function startHelperHelp(help: OepHelp, provider: Provider, root: string, signal: AbortSignal,
  work?: string, query?: string): Promise<HelperHelp | undefined> {
  if (!help.bundle) return;
  signal.throwIfAborted();
  const match = query && help.uiGuidance(query);
  if (query !== undefined && !match && !helpTriggers.test(query)) return;
  // Copilot gets the public help text in its prompt: it is given no MCP server (external-cli.ts).
  if (provider === 'gemini_cli' || provider === 'antigravity_cli' || provider === 'copilot_cli') {
    if (!query) return;
    const status = statusQuery.test(query) ? await Promise.resolve(help.invoke(statusTool, {}, 'public')).catch(() => undefined) : undefined;
    signal.throwIfAborted();
    const diagnostics = status ? '\nOEP status at the start of this turn: ' + JSON.stringify(status) : '';
    return { args: [], environment: {}, prompt: help.publicReference(query) + diagnostics, close: async () => {} };
  }
  const bridge = await startLoopbackMcp({
    name: serverName, instructions: helpGuidance, timeout: 8000,
    tools: helpTools.map(({ name, description, properties, required }) => ({ name, description,
      inputSchema: { type: 'object', properties, required, additionalProperties: false },
      annotations: { readOnlyHint: true, destructiveHint: false } })),
    invalidArguments: 'OEP help tool unavailable', failed: 'OEP help tool unavailable',
    async invoke(name, args, requestSignal) {
      if (signal.aborted || requestSignal.aborted) return;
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
      args = codexHelpArgs(url);
    } else {
      directory = createHelperHelpDirectory(root);
      if (provider === 'claude_code') {
        const file = join(directory, 'mcp.json');
        writeFileSync(file, JSON.stringify({ mcpServers: { [serverName]: { type: 'http', url, headers } } }),
          { flag: 'wx', mode: 0o600 });
        // Safe mode disables even explicitly configured MCP. Keep restricted mode and disable local customizations.
        const settings = join(directory, 'settings.json');
        writeFileSync(settings, JSON.stringify({ disableAllHooks: true, disableClaudeAiConnectors: true, autoMemoryEnabled: false }),
          { flag: 'wx', mode: 0o600 });
        environment = { CLAUDE_CONFIG_DIR: directory, CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1' };
        args = claudeHelpArgs(file, settings);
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
