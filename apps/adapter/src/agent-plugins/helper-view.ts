// The Claude Code helper view (PROPOSAL_APPLICATIONS_AND_PLUGINS B.3 step 5, C.4): the same files with hooks, MCP and LSP
// servers, monitors, output styles, workflows, themes and bin/ left out, and a rewritten plugin.json without those keys.
// Phase 4 stages it per run for --plugin-dir (claude-helper.ts), adding back only the MCP servers OEP checked; hooks never
// run (D.4).
import { isMap, parseDocument } from 'yaml';
import { fileBytes, type StoredFile } from './files.ts';
import { manifestPath, frontmatterPattern, type ParsedPlugin } from './format.ts';

// `userConfig` goes too: OEP substitutes the owner's values into the view itself (claude-helper.ts), so Claude Code never
// asks for them or keeps its own copy.
const strippedKeys = ['hooks', 'mcpServers', 'lspServers', 'monitors', 'outputStyles', 'workflows'] as const;
// A plugin-root settings.json applies its `agent` key as the main agent of the whole turn: the owner's message would run
// under a plugin agent's prompt, tools list and model without the owner choosing it, so the file is left out.
const strippedFiles = ['hooks/hooks.json', '.mcp.json', '.lsp.json', 'settings.json'];
// `.claude-plugin/` holds only the manifest, which is written again below (a marketplace.json there is not this plugin's).
const strippedFolders = ['monitors/', 'bin/', 'output-styles/', 'workflows/', 'themes/', '.claude-plugin/'];
/**
 * Frontmatter keys Claude Code must not see: `hooks` anywhere; `permissionMode` and `mcpServers` of agents (plugin agents
 * ignore them, and they are removed anyway); `allowed-tools`, which would allow tools while a Skill or command runs beyond
 * the run's own --allowedTools list; `memory` of agents, which gives the agent a memory folder it reads at every start and
 * may write (the `project` and `local` scopes are inside the helper's work folder, which persists across turns, so text
 * one turn wrote would steer the next).
 */
const strippedFrontmatter = ['hooks', 'permissionMode', 'mcpServers', 'allowed-tools', 'memory'] as const;
const frontmatterMention = /hooks|permissionmode|mcpservers|allowed-tools|memory/i;

// Paths are compared in lower case: the view is staged on NTFS, where Claude Code opening hooks/hooks.json also opens
// Hooks/HOOKS.JSON, so a case variant must be left out like the component itself (the parser lists it the same way).
const referencedFiles = (value: unknown): string[] => (Array.isArray(value) ? value : [value])
  .filter((item): item is string => typeof item === 'string' && item.startsWith('./'))
  .map(item => item.slice(2).replace(/\/+$/, '').toLowerCase());

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
/** A frontmatter key's value, also when it comes in through a YAML merge key (`<<`). */
const frontmatterValue = (fields: Record<string, unknown>, key: string) => fields[key] !== undefined ? fields[key] :
  [fields['<<']].flat().find((value): value is Record<string, unknown> => isRecord(value) && value[key] !== undefined)?.[key];

/**
 * Removes the stripped keys from the YAML frontmatter of a Skill, command or agent file, so Claude Code cannot register
 * hooks or widen tools from them. Frontmatter that cannot be edited safely (invalid YAML, or a key brought in by a `<<`
 * merge key) is dropped whole when it mentions one: losing a description is better than a hook that runs.
 */
function withoutFrontmatterKeys(data: Buffer) {
  const source = data.toString('utf8');
  const bom = source.startsWith('﻿') ? '﻿' : '';
  const match = frontmatterPattern.exec(source.slice(bom.length));
  if (!match || !frontmatterMention.test(match[1])) return data;
  const body = source.slice(bom.length + match[0].length);
  const document = parseDocument(match[1], { schema: 'core', uniqueKeys: true });
  let fields: unknown;
  try { fields = document.errors.length || !isMap(document.contents) ? undefined : document.toJS({ maxAliasCount: 100 }); }
  catch { fields = undefined; }
  const present = isRecord(fields) ? strippedFrontmatter.filter(key => frontmatterValue(fields as Record<string, unknown>, key) !== undefined) : undefined;
  if (present && !present.length) return data;
  if (present && !document.has('<<') && present.every(key => document.has(key))) {
    for (const key of present) document.delete(key);
    return Buffer.from(`${bom}---\n${String(document).replace(/\n+$/, '')}\n---\n${body}`);
  }
  return Buffer.from(`${bom}${body}`);
}

/** Data files (StoredFile) pass through unread; Markdown is read to remove frontmatter keys. */
export function helperView<T extends Buffer | StoredFile>(files: ReadonlyMap<string, T>, plugin: Pick<ParsedPlugin, 'name' | 'manifest'>):
  Map<string, T | Buffer> {
  const manifest = { ...(plugin.manifest ?? { name: plugin.name }) };
  const removed = new Set(strippedFiles);
  for (const key of strippedKeys) {
    for (const path of referencedFiles(manifest[key])) removed.add(path);
    delete manifest[key];
  }
  delete manifest.userConfig;
  const experimental = manifest.experimental;
  if (isRecord(experimental)) {
    const { monitors, themes, ...rest } = experimental;
    for (const path of [...referencedFiles(monitors), ...referencedFiles(themes)]) removed.add(path);
    if (Object.keys(rest).length) manifest.experimental = rest;
    else delete manifest.experimental;
  }
  const view = new Map<string, T | Buffer>();
  for (const [path, data] of files) {
    const lower = path.toLowerCase();
    if (removed.has(lower) || strippedFolders.some(folder => lower.startsWith(folder)) ||
      [...removed].some(folder => lower.startsWith(folder + '/'))) continue;
    view.set(path, /\.md$/i.test(path) ? withoutFrontmatterKeys(fileBytes(data)) : data);
  }
  view.set(manifestPath, Buffer.from(JSON.stringify(manifest, null, 2) + '\n'));
  return view;
}
