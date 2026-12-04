import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startLoopbackMcp } from '../opencode/loopback-mcp.ts';
import type { Provider } from '../runs/external-ledger.ts';
import { helpGuidance, helpTools, type OepHelp } from './tools.ts';

const serverName = 'oep_help';
const headerName = 'OEP_HELP_MCP_BEARER';

export async function startHelperHelp(help: OepHelp, provider: Provider, root: string, signal: AbortSignal) {
  if (!help.bundle || provider === 'gemini_cli') return;
  signal.throwIfAborted();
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
  const close = async () => {
    await bridge.close();
    if (directory) rmSync(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  };
  try {
    signal.throwIfAborted();
    const { url, headers } = bridge.config;
    let environment: Record<string, string> = {};
    let args: string[];
    if (provider === 'codex_cli') {
      environment = { [headerName]: headers.Authorization.slice('Bearer '.length) };
      args = ['-c', `mcp_servers={ ${serverName}={ url=${JSON.stringify(url)}, bearer_token_env_var="${headerName}" } }`,
        '-c', 'developer_instructions=' + JSON.stringify(helpGuidance)];
    } else {
      directory = mkdtempSync(join(root, 'helper-help-'));
      const configRoot = provider === 'cursor_agent' ? join(directory, '.cursor') : directory;
      if (provider === 'cursor_agent') mkdirSync(configRoot);
      const file = join(configRoot, 'mcp.json');
      const config = { mcpServers: { [serverName]: { ...(provider === 'claude_code' && { type: 'http' }), url, headers } } };
      writeFileSync(file, JSON.stringify(config), { flag: 'wx', mode: 0o600 });
      if (provider === 'claude_code') {
        // Safe mode disables even explicitly configured MCP. Keep restricted mode and disable local customizations.
        const settings = join(directory, 'settings.json');
        writeFileSync(settings, JSON.stringify({ disableAllHooks: true, disableClaudeAiConnectors: true, autoMemoryEnabled: false }),
          { flag: 'wx', mode: 0o600 });
        environment = { CLAUDE_CONFIG_DIR: directory, CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1' };
        args = ['--strict-mcp-config', '--mcp-config', file, '--settings', settings, '--append-system-prompt', helpGuidance];
      } else {
        // Cursor resolves user MCP from its home even if CURSOR_CONFIG_DIR is set. Keep both sources isolated.
        // A user-level server doesn't need project approval. Other tool approvals stay in force.
        environment = { HOME: directory, USERPROFILE: directory, CURSOR_CONFIG_DIR: configRoot };
        args = [];
      }
    }
    return { args, environment, close };
  } catch (error) {
    await close();
    throw error;
  }
}
