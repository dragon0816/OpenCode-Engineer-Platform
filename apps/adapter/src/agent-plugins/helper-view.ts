// The Claude Code helper view (PROPOSAL_APPLICATIONS_AND_PLUGINS B.3 step 5, C.4): the same files with hooks, MCP and LSP
// servers, monitors and bin/ left out, and a rewritten plugin.json without those keys. Phase 4 stages it for --plugin-dir;
// OEP's own MCP path serves the plugin's MCP servers, and hooks never run (D.4).
import type { PluginFiles } from './files.ts';
import { manifestPath, type ParsedPlugin } from './format.ts';

const strippedKeys = ['hooks', 'mcpServers', 'lspServers', 'monitors'] as const;
const strippedFiles = ['hooks/hooks.json', '.mcp.json', '.lsp.json'];
const strippedFolders = ['monitors/', 'bin/'];

const referencedFiles = (value: unknown): string[] => (Array.isArray(value) ? value : [value])
  .filter((item): item is string => typeof item === 'string' && item.startsWith('./'))
  .map(item => item.slice(2).replace(/\/+$/, ''));

export function helperView(files: PluginFiles, plugin: Pick<ParsedPlugin, 'name' | 'manifest'>): PluginFiles {
  const manifest = { ...(plugin.manifest ?? { name: plugin.name }) };
  const removed = new Set(strippedFiles);
  for (const key of strippedKeys) {
    for (const path of referencedFiles(manifest[key])) removed.add(path);
    delete manifest[key];
  }
  const experimental = manifest.experimental;
  if (experimental && typeof experimental === 'object' && !Array.isArray(experimental) && 'monitors' in experimental) {
    const { monitors, ...rest } = experimental as Record<string, unknown>;
    for (const path of referencedFiles(monitors)) removed.add(path);
    if (Object.keys(rest).length) manifest.experimental = rest;
    else delete manifest.experimental;
  }
  const view: PluginFiles = new Map();
  for (const [path, data] of files) {
    if (path === manifestPath || removed.has(path) || strippedFolders.some(folder => path.startsWith(folder)) ||
      [...removed].some(folder => path.startsWith(folder + '/'))) continue;
    view.set(path, data);
  }
  view.set(manifestPath, Buffer.from(JSON.stringify(manifest, null, 2) + '\n'));
  return view;
}
