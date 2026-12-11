// 「連同程式和資料一起分享」: packs a stdio MCP server and the folder its program lives in into a Claude Code-format plugin
// (MARKETPLACE_PACKAGES_DESIGN.md §1.1, §3.2 `mcp-bundle.ts`; contract v2 §2.2 agent plugin). The folder is copied with
// the plugin reader's safety limits (512 MiB, 5,000 files, no links), `.claude-plugin/plugin.json` and `.mcp.json` are
// added with `${CLAUDE_PLUGIN_ROOT}` paths, and every secret the server needs becomes a sensitive `userConfig` setting
// referenced as `${user_config.NAME}`: names only, never a value. The result is the same reproducible ZIP as 匯出.
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep, win32 } from 'node:path';
import { HttpError } from '../http/errors.ts';
import type { CustomMcp } from '../runs/custom-mcp.ts';
import { canonicalJSON } from '../share-platform/package-formats.ts';
import { AgentPluginError, finishAsync, removeTree, setDigest, sha256, stageFolder, writePluginZip } from './files.ts';
import type { FileEntry } from './files.ts';

const pluginName = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const programSuffix = /\.(?:exe|com|bat|cmd|ps1|psm1|vbs|js|mjs|cjs|py|sh|msi|msix)$/i;

export type BundleInput = { folder: string; name?: string; version?: string; description?: string };
export type McpBundle = { file: string; fileName: string; name: string; version: string; description: string; files: number;
  bytes: number; programs: number; contentDigest: string; settings: string[] };

/** The plugin name for a server: lowercase letters, digits and `-`, at most 64 characters. */
export function bundleName(server: Pick<CustomMcp, 'name'>) {
  return server.name.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64)
    .replace(/-+$/, '') || 'mcp-server';
}

function inside(folder: string, path: string) {
  const location = relative(folder.toLowerCase(), path.toLowerCase());
  return Boolean(location) && location !== '..' && !location.startsWith('..' + sep) && !win32.isAbsolute(location);
}

const pluginPath = (folder: string, path: string) => '${CLAUDE_PLUGIN_ROOT}/' + relative(folder, path).split(sep).join('/');

/**
 * The plugin.json and .mcp.json that start `server` from inside the plugin. A program or argument outside `folder` is
 * refused: a local path never travels in a package (contract v2 §2.1).
 */
export function bundleManifests(server: CustomMcp, folder: string, input: { name: string; version: string; description: string }) {
  if (server.transport !== 'stdio') throw new HttpError(422, 'share-mcp-bundle-remote');
  const root = resolve(folder);
  const [executable, ...args] = server.command;
  const program = resolve(executable);
  if (!inside(root, program) || !statSync(program, { throwIfNoEntry: false })?.isFile()) throw new HttpError(422, 'share-mcp-bundle-program');
  const argumentsOut = args.map((argument) => {
    const candidate = win32.isAbsolute(argument) ? resolve(argument) : undefined;
    if (!candidate) return argument;
    if (candidate.toLowerCase() === root.toLowerCase()) return '${CLAUDE_PLUGIN_ROOT}';
    if (!inside(root, candidate)) throw new HttpError(422, 'share-mcp-bundle-path', { argument: argument.slice(0, 200) });
    return pluginPath(root, candidate);
  });
  const names = server.environment.map(({ name }) => name);
  const userConfig = Object.fromEntries(names.map(name => [name, { type: 'string', title: name,
    description: `Secret ${name} for ${server.name}`, sensitive: true, required: true }]));
  const manifest = canonicalJSON({ name: input.name, version: input.version, description: input.description,
    ...(names.length && { userConfig }) }, ['name', 'version', 'description', 'userConfig']);
  const mcp = canonicalJSON({ mcpServers: { [input.name]: { command: pluginPath(root, program), args: argumentsOut,
    ...(names.length && { env: Object.fromEntries(names.map(name => [name, '${user_config.' + name + '}'])) }) } } });
  return { manifest, mcp, settings: names };
}

/**
 * Writes the plugin ZIP for `server` and `input.folder` in `staging`; the caller removes `file` when done. The folder is
 * read once into a staging copy so the archive is built from exactly the files that were hashed.
 */
export async function bundleMcp(server: CustomMcp, input: BundleInput, staging: string, signal?: AbortSignal): Promise<McpBundle> {
  const name = input.name ?? bundleName(server);
  const version = input.version ?? '1.0.0';
  const description = (input.description ?? '').trim() || `${server.name} MCP server with its program and data.`;
  if (!pluginName.test(name) || !semver.test(version) || [...description].length > 500) throw new HttpError(400, 'share-invalid-input');
  if (typeof input.folder !== 'string' || !win32.isAbsolute(input.folder) || !statSync(input.folder, { throwIfNoEntry: false })?.isDirectory()) {
    throw new HttpError(400, 'share-invalid-input');
  }
  const folder = resolve(input.folder);
  if (existsSync(join(folder, '.claude-plugin')) || existsSync(join(folder, '.mcp.json'))) {
    // A folder that is already a plugin is installed and shared as that plugin, not wrapped a second time.
    throw new HttpError(422, 'capability-file-is-agent-plugin');
  }
  const { manifest, mcp, settings } = bundleManifests(server, folder, { name, version, description });
  mkdirSync(staging, { recursive: true });
  const work = join(staging, 'bundle-' + randomUUID());
  const file = join(staging, 'bundle-' + randomUUID() + '.zip');
  try {
    const staged = await finishAsync(stageFolder(folder, work, { skipGit: true }), signal);
    const extra: [string, Buffer][] = [['.claude-plugin/plugin.json', manifest], ['.mcp.json', mcp]];
    for (const [path, data] of extra) {
      mkdirSync(join(work, ...path.split('/').slice(0, -1)), { recursive: true });
      writeFileSync(join(work, ...path.split('/')), data, { flag: 'wx' });
    }
    const entries: FileEntry[] = [...staged.entries, ...extra.map(([path, data]): FileEntry => [path, sha256(data), data.length])];
    await finishAsync(writePluginZip(work, entries, name + '/', file), signal);
    return { file, fileName: `${name}-${version}.zip`, name, version, description, files: entries.length,
      bytes: entries.reduce((total, [, , size]) => total + size, 0),
      programs: entries.filter(([path]) => programSuffix.test(path)).length, contentDigest: setDigest(entries), settings };
  } catch (error) {
    rmSync(file, { force: true });
    if (error instanceof AgentPluginError) throw new HttpError(400, 'agent-plugin-invalid', { reason: error.reason ?? '' });
    throw error;
  } finally { removeTree(work); }
}
