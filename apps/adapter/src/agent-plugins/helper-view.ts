// The Claude Code helper view (PROPOSAL_APPLICATIONS_AND_PLUGINS B.3 step 5, C.4): the same files with hooks, MCP and LSP
// servers, monitors and bin/ left out, and a rewritten plugin.json without those keys. Phase 4 stages it for --plugin-dir;
// OEP's own MCP path serves the plugin's MCP servers, and hooks never run (D.4).
import { isMap, parseDocument } from 'yaml';
import type { PluginFiles } from './files.ts';
import { frontmatterHooks, frontmatterPattern, manifestPath, type ParsedPlugin } from './format.ts';

const strippedKeys = ['hooks', 'mcpServers', 'lspServers', 'monitors'] as const;
const strippedFiles = ['hooks/hooks.json', '.mcp.json', '.lsp.json'];
const strippedFolders = ['monitors/', 'bin/'];

// Paths are compared in lower case: the view is staged on NTFS, where Claude Code opening hooks/hooks.json also opens
// Hooks/HOOKS.JSON, so a case variant must be left out like the component itself (the parser lists it the same way).
const referencedFiles = (value: unknown): string[] => (Array.isArray(value) ? value : [value])
  .filter((item): item is string => typeof item === 'string' && item.startsWith('./'))
  .map(item => item.slice(2).replace(/\/+$/, '').toLowerCase());

/**
 * Removes the `hooks` key from the YAML frontmatter of a Skill, command or agent file, so Claude Code cannot register
 * those hooks. Frontmatter that cannot be edited safely (invalid YAML, or hooks brought in by a `<<` merge key) is
 * dropped whole when it mentions hooks: losing a description is better than a hook that runs.
 */
function withoutFrontmatterHooks(data: Buffer) {
  const source = data.toString('utf8');
  const bom = source.startsWith('﻿') ? '﻿' : '';
  const match = frontmatterPattern.exec(source.slice(bom.length));
  if (!match || !/hooks/i.test(match[1])) return data;
  const body = source.slice(bom.length + match[0].length);
  const document = parseDocument(match[1], { schema: 'core', uniqueKeys: true });
  let fields: unknown;
  try { fields = document.errors.length || !isMap(document.contents) ? undefined : document.toJS({ maxAliasCount: 100 }); }
  catch { fields = undefined; }
  if (fields && typeof fields === 'object' && frontmatterHooks(fields as Record<string, unknown>) === undefined) return data;
  if (fields && document.has('hooks') && !document.has('<<')) {
    document.delete('hooks');
    return Buffer.from(`${bom}---\n${String(document).replace(/\n+$/, '')}\n---\n${body}`);
  }
  return Buffer.from(`${bom}${body}`);
}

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
    const lower = path.toLowerCase();
    if (lower === manifestPath || removed.has(lower) || strippedFolders.some(folder => lower.startsWith(folder)) ||
      [...removed].some(folder => lower.startsWith(folder + '/'))) continue;
    view.set(path, /\.md$/i.test(path) ? withoutFrontmatterHooks(data) : data);
  }
  view.set(manifestPath, Buffer.from(JSON.stringify(manifest, null, 2) + '\n'));
  return view;
}
