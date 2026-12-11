// Install records and stored copies of Claude Code-style plugins (外掛), PROPOSAL_APPLICATIONS_AND_PLUGINS B.3 and D.1–D.3.
// The install preview is the owner's consent (C.7); there is no other gate. Nothing here runs a plugin's parts: what agents
// get is derived in bindings.ts (phase 3) through onChange, and hooks are never run.
import { randomBytes, randomUUID } from 'node:crypto';
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { delimiter, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { atRepo } from '../../../launcher/src/paths.ts';
import { AgentPluginError, bufferSource, digestFolder, exportPrefix, type FileEntry, fileSource, finish, finishAsync, hashFile, type HashedFile,
  hashFolder, largeFileBytes, markReadOnly, memoryChoice, type PluginFileSet, removeTree, setDigest, sha256, stageFolder, type StagedPlugin,
  stageZip, StoredFile, type Work, writePluginZip, type ZipSource } from './files.ts';
import { type McpDetails, type ParsedPlugin, type PluginComponent, parsePlugin } from './format.ts';
import { sensitiveVariable } from '../runs/sensitive-names.ts';
import { type GitSource, PluginGit } from './git.ts';

export function migrateAgentPlugins(db: DatabaseSync) {
  db.exec(readFileSync(atRepo('apps/adapter/migrations/045_agent_plugins.sql'), 'utf8'));
}

export function migrateAgentPluginBindings(db: DatabaseSync) {
  db.exec(readFileSync(atRepo('apps/adapter/migrations/046_agent_plugin_bindings.sql'), 'utf8'));
}

export function migrateAgentPluginInstallKeys(db: DatabaseSync) {
  // CREATE TABLE IF NOT EXISTS in 045 keeps a table that already has the column (a store rolled back to an older version).
  if ((db.prepare('PRAGMA table_info(agent_plugins)').all() as { name: string }[]).some(({ name }) => name === 'install_key')) return;
  db.exec(readFileSync(atRepo('apps/adapter/migrations/047_agent_plugin_install_keys.sql'), 'utf8'));
}

export function verifyAgentPlugins(db: DatabaseSync) {
  db.prepare(`SELECT name, version, folder, digest, files, source, details, state, previous, latest, installed_at, updated_at, install_key
    FROM agent_plugins LIMIT 0`);
  db.prepare('SELECT plugin, kind, name, status, derived_id, details FROM agent_plugin_components LIMIT 0');
  db.prepare('SELECT name, plugin, skill, description, instructions, files, user_invocable FROM agent_plugin_skills LIMIT 0');
  db.prepare('SELECT plugin, key, value FROM agent_plugin_settings LIMIT 0');
}

export type PluginSource = { kind: 'folder'; path: string } | { kind: 'zip'; filename: string } |
  { kind: 'git'; url: string; ref?: string; commit: string };
type VersionFrom = 'manifest' | 'local' | 'commit';
type Details = { versionFrom: VersionFrom; metadata: ParsedPlugin['metadata']; warnings: string[]; unknownKeys: string[];
  fileCount: number; totalBytes: number };
type Snapshot = { version: string; folder: string; digest: string; files: FileEntry[]; source: PluginSource; details: Details;
  components: PluginComponent[] };
type Latest = { checkedAt: number; available: boolean; commit?: string; digest?: string; error?: string };
type Row = { name: string; version: string; folder: string; digest: string; files: string; source: string; details: string;
  state: 'ready' | 'integrity-failed'; previous: string | null; latest: string | null; installed_at: number; updated_at: number };
/**
 * An install preview. `staged` is the staging folder that holds the previewed files (read-only, hashed while written);
 * installing renames it into place. A 信任目前版本 preview has none: it accepts the stored copy where it is.
 */
type Preview = { owner: string; expires: number; parsed: ParsedPlugin; staged?: string; signatures?: Map<string, string>; entries: FileEntry[];
  digest: string; source: PluginSource; version: string; versionFrom: VersionFrom; currentDigest: string | null; trustCurrent: boolean };
/** What a preview is made from: a staged copy, or the stored copy itself for 信任目前版本. */
type PreviewFiles = Pick<StagedPlugin, 'entries' | 'digest' | 'files'> & Partial<Pick<StagedPlugin, 'root' | 'signatures'>>;
type CachedHash = { signature: string; sha256: string };
type ComponentRow = { kind: PluginComponent['kind']; name: string; status: PluginComponent['status']; derived_id: string | null; details: string };

const previewLifetime = 10 * 60_000;
const dayMs = 24 * 60 * 60_000;
const safeFolder = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;
const countedKinds = ['skill', 'command', 'agent', 'mcp', 'hook'] as const;
const folderKey = (folder: string) => resolve(folder).toLowerCase();

function sourceKey(source: PluginSource) {
  return source.kind === 'folder' ? `folder:${source.path}` : source.kind === 'zip' ? `zip:${source.filename}` :
    `git:${source.url}#${source.ref ?? ''}@${source.commit}`;
}

/**
 * Whether an MCP server's program can be found (找不到程式). The preview runs before the owner consents, so a command the
 * plugin chose must never make OEP reach another computer: on Windows a file-system call on `\\host\share\x.exe` or
 * `//host/share/x.exe` opens SMB to that host and sends the owner's NTLM credentials. Only two lookups touch the file system:
 * a path inside the plugin's stored copy, and a bare program name searched on PATH (folders the owner chose). A UNC or `//`
 * path, a device path (`\\?\`, `\\.\`), a drive-relative or stream name, and any other path outside the plugin root are
 * marked unknown instead: the component stays listed with its exact command line, because refusing it would add an install
 * gate, and the runtime (phase 3, after consent) starts it as written.
 */
export function programCheck(command: string, root: string): 'found' | 'missing' | 'unknown' {
  if (command.includes('${')) return 'found';
  if (/^[\\/]{2}/.test(command)) return 'unknown';
  if (isAbsolute(command) || /[\\/]/.test(command)) {
    const target = resolve(root, command);
    const location = relative(root, target);
    if (!location || location === '..' || location.startsWith('..' + sep) || isAbsolute(location)) return 'unknown';
    return existsSync(target) ? 'found' : 'missing';
  }
  if (/[:*?"<>|\u0000-\u001f]/.test(command)) return 'unknown';
  const extensions = process.platform === 'win32' ? ['', ...(process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';')] : [''];
  for (const folder of (process.env.PATH ?? process.env.Path ?? '').split(delimiter)) {
    if (!folder || !isAbsolute(folder)) continue;
    for (const extension of extensions) {
      try { if (statSync(join(folder, command + extension)).isFile()) return 'found'; }
      catch { /* Try the next location. */ }
    }
  }
  return 'missing';
}

export class AgentPluginRegistry {
  private readonly db: DatabaseSync;
  private readonly root: string;
  private readonly dataRoot: string;
  private readonly staging: string;
  private readonly git: PluginGit;
  private readonly previews = new Map<string, Preview>();
  private readonly busy = new Set<string>();
  /**
   * Per stored copy, the SHA-256 of each large file (over largeFileBytes) with the file-system signature it had when it was
   * last hashed. A large file whose signature is unchanged is not read again by verify(); small files always are.
   */
  private readonly hashes = new Map<string, Map<string, CachedHash>>();
  /** Background hashing of large files after start-up, per stored copy. */
  private readonly checking = new Map<string, Promise<void>>();
  private timers: NodeJS.Timeout[] = [];
  /** Exported ZIPs waiting for their one download (see holdExport), by ticket. */
  private readonly exports = new Map<string, { file: string; filename: string; bytes: number; owner: string; timer: NodeJS.Timeout }>();
  /** How long an exported ZIP waits for its download before it is removed. */
  exportHoldMs = 2 * 60_000;
  /**
   * Called after a plugin's installed parts changed, so bindings.ts refreshes what agents get. `consent` is true when the
   * change was the owner's confirmation of a preview (install, update, 信任目前版本) or a 回退: then a plugin server's
   * executable is trusted (C.3 Trust).
   */
  onChange?: (name: string, consent: boolean) => void;
  /**
   * Called by 移除外掛 while the plugin's record still exists. It returns the clean-up that runs after the record is gone:
   * bindings.ts deletes the plugin's secrets (sensitive settings and server credentials) from the credential store.
   */
  onUninstall?: (name: string) => (() => void) | void;

  constructor(db: DatabaseSync, dataRoot: string, options: { git?: string } = {}) {
    this.db = db;
    this.root = join(dataRoot, 'agent-plugins');
    this.dataRoot = join(dataRoot, 'agent-plugins-data');
    this.staging = join(this.root, '.staging');
    this.git = new PluginGit(join(this.root, '.cache'), options.git);
  }

  private commit<T>(work: () => T) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  private row(name: string) {
    return this.db.prepare('SELECT * FROM agent_plugins WHERE name = ?').get(name) as Row | undefined;
  }

  private installed(name: string) {
    const row = typeof name === 'string' && name.length <= 64 ? this.row(name) : undefined;
    if (!row) throw new AgentPluginError('not-found');
    return row;
  }

  private componentsOf(name: string) {
    return (this.db.prepare('SELECT kind, name, status, derived_id, details FROM agent_plugin_components WHERE plugin = ? ORDER BY rowid')
      .all(name) as ComponentRow[]).map(({ kind, name: component, status, details }): PluginComponent =>
      ({ kind, name: component, status, details: JSON.parse(details) as Record<string, unknown> }));
  }

  private snapshot(row: Row): Snapshot {
    return { version: row.version, folder: row.folder, digest: row.digest, files: JSON.parse(row.files) as FileEntry[],
      source: JSON.parse(row.source) as PluginSource, details: JSON.parse(row.details) as Details, components: this.componentsOf(row.name) };
  }

  /**
   * The random part of this install's credential names (see bindings.ts). Kept across updates and rollbacks, new for every
   * install, so a later plugin with the same name never inherits secrets. Null for a plugin installed before migration 047.
   */
  installKey(name: string) {
    return (this.db.prepare('SELECT install_key FROM agent_plugins WHERE name = ?').get(name) as { install_key: string | null } | undefined)
      ?.install_key ?? null;
  }

  /** Where the stored copy and the data folder of a plugin are: `${CLAUDE_PLUGIN_ROOT}` and `${CLAUDE_PLUGIN_DATA}` (C.6). */
  paths(name: string, folder?: string) {
    const row = folder ? undefined : this.installed(name);
    return { root: join(this.root, row?.name ?? name, folder ?? row!.folder), data: join(this.dataRoot, row?.name ?? name) };
  }

  /** Resolves the MCP command line with the plugin variables and checks the program can be found (找不到程式). */
  private resolveComponents(components: PluginComponent[], root: string, data: string) {
    const substitute = (value: string) => value.replaceAll('${CLAUDE_PLUGIN_ROOT}', root).replaceAll('${CLAUDE_PLUGIN_DATA}', data);
    return components.map(component => {
      if (component.kind !== 'mcp') return component;
      const details = component.details as McpDetails;
      if (details.transport !== 'stdio' || !details.command) {
        return { ...component, details: { ...details, resolvedUrl: substitute(details.url ?? '') } };
      }
      const command = substitute(details.command);
      const args = (details.args ?? []).map(substitute);
      const resolvedCommandLine = [command, ...args].map(part => /^[\w@%+=:,./\\-]+$/.test(part) ? part : `"${part}"`).join(' ');
      const program = programCheck(command, root);
      // Values change what runs (NODE_OPTIONS, NPM_CONFIG_REGISTRY), so they are shown. A value under a secret-looking
      // name is hidden (null) unless it is a ${user_config.*} setting placeholder, which is shown as written.
      const env = Object.fromEntries(Object.entries(details.env ?? {}).map(([key, value]) =>
        [key, sensitiveVariable.test(key) && !/\$\{user_config\.[A-Za-z0-9_-]+\}/.test(value) ? null : value]));
      return { ...component, status: program === 'missing' ? 'missing-program' as const : component.status,
        details: { ...details, env, resolvedCommandLine, ...(program === 'unknown' && { program }) } };
    });
  }

  private publicSource(source: PluginSource) {
    return source.kind === 'git' ? { kind: 'git', url: source.url, ...(source.ref && { ref: source.ref }), commit: source.commit } : source;
  }

  private describe(row: Row) {
    const snapshot = this.snapshot(row);
    const latest = row.latest ? JSON.parse(row.latest) as Latest : undefined;
    const previous = row.previous ? JSON.parse(row.previous) as Snapshot : undefined;
    const counts = Object.fromEntries(countedKinds.map(kind => [kind, snapshot.components.filter(item => item.kind === kind).length]));
    return {
      name: row.name, version: row.version, versionFrom: snapshot.details.versionFrom, digest: row.digest, state: row.state,
      displayName: snapshot.details.metadata.displayName, description: snapshot.details.metadata.description,
      author: snapshot.details.metadata.author, source: this.publicSource(snapshot.source), counts,
      previousVersion: previous?.version ?? null, updateAvailable: latest?.available === true,
      latest: latest ? { checkedAt: latest.checkedAt, available: latest.available, ...(latest.commit && { commit: latest.commit }),
        ...(latest.error && { error: latest.error }) } : null,
      enabledOn: this.enabledOn(row.name),
      installedAt: row.installed_at, updatedAt: row.updated_at,
    };
  }

  private enabledOn(name: string) {
    return (this.db.prepare(`SELECT c.agent_id AS id FROM agent_capabilities c JOIN agents a ON a.id = c.agent_id
      WHERE c.kind = 'plugin' AND c.capability_id = ? COLLATE NOCASE AND c.enabled = 1 AND a.state = 'active' ORDER BY c.agent_id`)
      .all(name) as { id: string }[]).map(({ id }) => id);
  }

  list() {
    return (this.db.prepare('SELECT * FROM agent_plugins ORDER BY name COLLATE NOCASE').all() as Row[]).map(row => this.describe(row));
  }

  detail(name: string) {
    const row = this.installed(name);
    this.verify(row.name);
    const current = this.installed(name);
    const snapshot = this.snapshot(current);
    const { root, data } = this.paths(current.name);
    // derivedId names the OEP object a component became for Gateway agents (the projected Skill name, the command,
    // the custom MCP server ID); null when it is not available, for example a server whose program was not found.
    const derived = new Map((this.db.prepare('SELECT kind, name, derived_id FROM agent_plugin_components WHERE plugin = ?').all(current.name) as
      Pick<ComponentRow, 'kind' | 'name' | 'derived_id'>[]).map(row => [`${row.kind}\u0000${row.name}`, row.derived_id]));
    return { ...this.describe(current), metadata: snapshot.details.metadata, warnings: snapshot.details.warnings,
      unknownKeys: snapshot.details.unknownKeys, fileCount: snapshot.details.fileCount, totalBytes: snapshot.details.totalBytes,
      components: this.resolveComponents(snapshot.components, root, data).map(component =>
        ({ ...component, derivedId: derived.get(`${component.kind}\u0000${component.name}`) ?? null })), paths: { root, data } };
  }

  // Previews ------------------------------------------------------------------------------------------------------------

  /**
   * Drops a preview that was only made to read a ZIP (the Marketplace publish form checks a chosen plugin file this way)
   * and its staged copy. Only the owner who made it can drop it.
   */
  discardPreview(token: string, owner: string) {
    if (this.previews.get(token)?.owner === owner) this.dropPreview(token);
  }

  /** Forgets a preview and removes its staging folder. */
  private dropPreview(token: string) {
    const preview = this.previews.get(token);
    this.previews.delete(token);
    if (preview?.staged) {
      try { removeTree(preview.staged); }
      catch { /* recover() removes the staging folder at the next start. */ }
    }
  }

  private createPreview(owner: string, staged: PreviewFiles, fallbackName: string, source: PluginSource | ((digest: string) => PluginSource),
    options: { expectName?: string; trustCurrent?: boolean } = {}) {
    const parsed = parsePlugin(staged.files, fallbackName);
    const current = this.row(parsed.name);
    if (options.expectName && (!current || current.name.toLowerCase() !== options.expectName.toLowerCase())) {
      throw new AgentPluginError('wrong-plugin', `Expected plugin "${options.expectName}", found "${parsed.name}"`);
    }
    const { entries, digest } = staged;
    const resolved = typeof source === 'function' ? source(digest) : source;
    const versionFrom: VersionFrom = parsed.version ? 'manifest' : resolved.kind === 'git' ? 'commit' : 'local';
    const version = parsed.version ?? (resolved.kind === 'git' ? resolved.commit.slice(0, 12) : `0.0.0-local+${digest.slice(0, 8)}`);
    const now = Date.now();
    for (const [token, preview] of this.previews) if (preview.expires <= now) this.dropPreview(token);
    while (this.previews.size >= 4) this.dropPreview(this.previews.keys().next().value!);
    const token = randomUUID();
    this.previews.set(token, { owner, expires: now + previewLifetime, parsed, staged: staged.root, signatures: staged.signatures, entries, digest,
      source: resolved, version, versionFrom, currentDigest: current?.digest ?? null, trustCurrent: options.trustCurrent === true });
    // A large staged copy is not kept for the next preview to clear: it goes when the preview expires.
    if (staged.root) setTimeout(() => { if (this.previews.get(token)?.expires === now + previewLifetime) this.dropPreview(token); }, previewLifetime + 1000).unref();
    const name = current?.name ?? parsed.name;
    const folder = options.trustCurrent && current ? current.folder : this.folderFor(current, version, digest);
    const { root, data } = this.paths(name, folder);
    const components = this.resolveComponents(parsed.components, root, data);
    const before = current ? this.snapshot(current) : undefined;
    const key = (item: PluginComponent) => `${item.kind}\u0000${item.name.toLowerCase()}`;
    const old = new Map((before?.components ?? []).map(item => [key(item), item]));
    const fresh = new Map(parsed.components.map(item => [key(item), item]));
    const brief = ({ kind, name: item }: PluginComponent) => ({ kind, name: item });
    const mcpLine = (item?: PluginComponent) => item && JSON.stringify([(item.details as McpDetails).commandLine, (item.details as McpDetails).url,
      (item.details as McpDetails).env, (item.details as McpDetails).headers]);
    // 信任目前版本 lists every file that differs from the recorded per-file SHA-256, so the owner sees changes that no
    // component summary shows (a changed script an MCP server runs, a Skill's resource file).
    let fileChanges: { changed: string[]; added: string[]; removed: string[] } | undefined;
    if (options.trustCurrent && current) {
      const recorded = new Map((JSON.parse(current.files) as FileEntry[]).map(([path, hash]) => [path, hash]));
      const present = new Set(entries.map(([path]) => path));
      fileChanges = {
        changed: entries.filter(([path, hash]) => recorded.has(path) && recorded.get(path) !== hash).map(([path]) => path),
        added: entries.filter(([path]) => !recorded.has(path)).map(([path]) => path),
        removed: [...recorded.keys()].filter(path => !present.has(path)).sort(),
      };
    }
    return {
      token, name, version, versionFrom, digest, ...parsed.metadata, source: this.publicSource(resolved),
      fileCount: entries.length, totalBytes: entries.reduce((total, [, , bytes]) => total + bytes, 0),
      components, warnings: parsed.warnings, unknownKeys: parsed.unknownKeys,
      current: current ? { version: current.version, digest: current.digest, state: current.state } : null,
      unchanged: current?.digest === digest && current.state === 'ready', trustCurrent: options.trustCurrent === true,
      changes: before ? {
        added: parsed.components.filter(item => !old.has(key(item))).map(brief),
        removed: before.components.filter(item => !fresh.has(key(item))).map(brief),
        changedMcp: parsed.components.filter(item => item.kind === 'mcp' && old.has(key(item)) && mcpLine(old.get(key(item))) !== mcpLine(item))
          .map(({ name: item }) => item),
        newHooks: parsed.components.filter(item => item.kind === 'hook' && !old.has(key(item))).map(({ name: item }) => item),
      } : null,
      ...(fileChanges && { fileChanges }),
      paths: { root, data },
    };
  }

  /**
   * Streams a source into a new staging folder (hashing every file as it is written) and makes the preview of it. The
   * folder is removed again when anything fails, and otherwise when the preview is installed, replaced or expires.
   */
  private *stagedPreview(owner: string, stage: (target: string) => Work<StagedPlugin & { name?: string }>, fallbackName: (name?: string) => string,
    source: PluginSource | ((digest: string) => PluginSource), expectName?: string): Work<ReturnType<AgentPluginRegistry['createPreview']>> {
    mkdirSync(this.staging, { recursive: true });
    const target = join(this.staging, 'preview-' + randomUUID());
    // Cleaned up in `finally`, not `catch`: a cancelled request closes this Work with return(), which skips `catch`.
    let created = false;
    try {
      const staged = yield* stage(target);
      const preview = this.createPreview(owner, staged, fallbackName(staged.name), source, { expectName });
      created = true;
      return preview;
    } finally {
      if (!created) {
        for (const [token, preview] of this.previews) if (preview.staged === target) this.previews.delete(token);
        removeTree(target);
      }
    }
  }

  private previewFolderWork(path: string, owner: string, expectName?: string) {
    const folderName = resolve(path).split(sep).filter(Boolean).at(-1) ?? '';
    return this.stagedPreview(owner, target => stageFolder(path, target), () => folderName, { kind: 'folder', path: resolve(path) }, expectName);
  }

  private previewZipWork(source: ZipSource, filename: string, owner: string, expectName?: string) {
    return this.stagedPreview(owner, target => stageZip(source, filename, target), name => name!, { kind: 'zip', filename }, expectName);
  }

  previewFolder(path: string, owner: string, expectName?: string) {
    return finish(this.previewFolderWork(path, owner, expectName));
  }

  /** previewFolder for the HTTP route: other requests are served while a large folder is copied. */
  previewFolderAsync(path: string, owner: string, expectName?: string, signal?: AbortSignal) {
    return finishAsync(this.previewFolderWork(path, owner, expectName), signal);
  }

  previewZip(bytes: Uint8Array, filename: string, owner: string, expectName?: string) {
    return finish(this.previewZipWork(bufferSource(bytes), filename, owner, expectName));
  }

  /** A new file in the staging folder for an uploaded ZIP; the caller removes it after previewZipFile. */
  uploadFile() {
    mkdirSync(this.staging, { recursive: true });
    return join(this.staging, `upload-${randomUUID()}.zip`);
  }

  /** Previews a ZIP file on disk (an upload), reading it entry by entry: the archive is never held in memory. */
  async previewZipFile(file: string, filename: string, owner: string, expectName?: string, signal?: AbortSignal) {
    const fd = openSync(file, 'r');
    try { return await finishAsync(this.previewZipWork(fileSource(fd), filename, owner, expectName), signal); }
    finally { closeSync(fd); }
  }

  async previewGit(source: GitSource, owner: string, expectName?: string, signal?: AbortSignal) {
    const target = join(this.staging, 'git-' + randomUUID());
    mkdirSync(this.staging, { recursive: true });
    try {
      const commit = await this.git.fetch(source, target, signal);
      const repository = source.url.replace(/[\\/]+$/, '').split(/[\\/]/).at(-1)!.replace(/\.git$/i, '');
      return await finishAsync(this.stagedPreview(owner, staged => stageFolder(target, staged), () => repository,
        { kind: 'git', ...source, commit }, expectName), signal);
    } finally { removeTree(target); }
  }

  /** 更新 / 從資料夾重新載入: reads the stored source again. A ZIP source needs the owner to choose the file again. */
  async previewUpdate(name: string, owner: string, signal?: AbortSignal) {
    const row = this.installed(name);
    const source = JSON.parse(row.source) as PluginSource;
    if (source.kind === 'zip') throw new AgentPluginError('zip-required');
    return this.guard(row.name, async () => source.kind === 'folder' ? await this.previewFolderAsync(source.path, owner, row.name, signal) :
      await this.previewGit({ url: source.url, ...(source.ref && { ref: source.ref }) }, owner, row.name, signal));
  }

  private *trustCurrentWork(name: string, owner: string): Work<ReturnType<AgentPluginRegistry['createPreview']>> {
    const row = this.installed(name);
    if (row.state !== 'integrity-failed') throw new AgentPluginError('unchanged');
    const { root } = this.paths(row.name);
    let current;
    try { current = yield* digestFolder(root, { skipGit: false }); }
    catch { throw new AgentPluginError('integrity-failed', 'The stored copy cannot be read. Install the plugin again.'); }
    return this.createPreview(owner, { entries: current.entries, digest: current.digest, files: current.set }, row.name,
      JSON.parse(row.source) as PluginSource, { expectName: row.name, trustCurrent: true });
  }

  /** 信任目前版本: a changed stored copy is shown as a preview of what is on disk now; installing it accepts the change. */
  trustCurrent(name: string, owner: string) {
    return finish(this.trustCurrentWork(name, owner));
  }

  trustCurrentAsync(name: string, owner: string, signal?: AbortSignal) {
    return finishAsync(this.trustCurrentWork(name, owner), signal);
  }

  // Install, update, rollback, uninstall -----------------------------------------------------------------------------------

  private async guard<T>(name: string, work: () => Promise<T> | T) {
    const key = name.toLowerCase();
    if (this.busy.has(key)) throw new AgentPluginError('busy');
    this.busy.add(key);
    try { return await work(); }
    finally { this.busy.delete(key); }
  }

  private folderFor(current: Row | undefined, version: string, digest: string) {
    const base = safeFolder.test(version) && !version.endsWith('.') ? version : 'v-' + sha256(version).slice(0, 12);
    const used = new Set<string>();
    if (current) {
      used.add(current.folder.toLowerCase());
      if (current.previous) used.add((JSON.parse(current.previous) as Snapshot).folder.toLowerCase());
    }
    for (const candidate of [base, `${base}-${digest.slice(0, 8)}`]) if (!used.has(candidate.toLowerCase())) return candidate;
    return `${base}-${randomUUID().slice(0, 8)}`;
  }

  private details(preview: Preview): Details {
    return { versionFrom: preview.versionFrom, metadata: preview.parsed.metadata, warnings: preview.parsed.warnings,
      unknownKeys: preview.parsed.unknownKeys, fileCount: preview.entries.length,
      totalBytes: preview.entries.reduce((total, [, , bytes]) => total + bytes, 0) };
  }

  private writeComponents(name: string, components: PluginComponent[]) {
    this.db.prepare('DELETE FROM agent_plugin_components WHERE plugin = ?').run(name);
    const insert = this.db.prepare('INSERT INTO agent_plugin_components VALUES (?, ?, ?, ?, NULL, ?)');
    for (const { kind, name: component, status, details } of components) insert.run(name, kind, component, status, JSON.stringify(details));
  }

  /** 安裝 / 更新: stores the previewed files as the current version. The previous version stays for 回退. */
  install(token: string, owner: string) {
    return finish(this.installWork(token, owner));
  }

  /** install for the HTTP route: the staged copy is checked again in steps, so other requests are served meanwhile. */
  installAsync(token: string, owner: string, signal?: AbortSignal) {
    return finishAsync(this.installWork(token, owner), signal);
  }

  private *installWork(token: string, owner: string): Work<{ name: string; changed: boolean }> {
    const preview = typeof token === 'string' ? this.previews.get(token) : undefined;
    if (!preview || preview.owner !== owner || preview.expires <= Date.now()) throw new AgentPluginError('preview-expired');
    const name = preview.parsed.name;
    const key = name.toLowerCase();
    if (this.busy.has(key)) throw new AgentPluginError('busy');
    this.busy.add(key);
    try {
      this.previews.delete(token);
      const current = this.row(name);
      if ((current?.digest ?? null) !== preview.currentDigest) throw new AgentPluginError('preview-expired');
      if (preview.trustCurrent) return yield* this.acceptCurrent(current!, preview);
      const now = Date.now();
      if (current && current.digest === preview.digest && current.state === 'ready') {
        // Same files: keep the copy and record where they came from now (a newer commit, another folder or file).
        this.db.prepare('UPDATE agent_plugins SET source = ?, latest = NULL, updated_at = ? WHERE name = ?')
          .run(JSON.stringify(preview.source), now, current.name);
        return { name: current.name, changed: false };
      }
      const stored = current?.name ?? name;
      const folder = this.folderFor(current, preview.version, preview.digest);
      const target = join(this.root, stored, folder);
      const staged = preview.staged!;
      // The staged copy was hashed while it was written; it is hashed again here, since it waited on disk for the owner.
      let check: HashedFile[];
      try { ({ files: check } = yield* hashFolder(staged, { skipGit: false, keepText: false })); }
      catch { throw new AgentPluginError('preview-expired'); }
      if (setDigest(check.map(({ name: path, sha256: hash, size }): FileEntry => [path, hash!, size])) !== preview.digest) {
        throw new AgentPluginError('integrity-failed', 'The stored copy does not match the preview');
      }
      mkdirSync(join(this.root, stored), { recursive: true });
      renameSync(staged, target);
      let retired: string | undefined;
      try {
        this.commit(() => {
          const previous = current && current.state === 'ready' ? this.snapshot(current) : current?.previous ?
            JSON.parse(current.previous) as Snapshot : null;
          // A copy that failed its integrity check is not kept for 回退.
          if (current) {
            const old = current.previous ? (JSON.parse(current.previous) as Snapshot).folder : undefined;
            retired = current.state === 'ready' ? old : current.folder;
          }
          // install_key is chosen once per install and kept by updates (ON CONFLICT leaves it as it is).
          this.db.prepare(`INSERT INTO agent_plugins (name, version, folder, digest, files, source, details, state, previous, latest,
            installed_at, updated_at, install_key) VALUES (?, ?, ?, ?, ?, ?, ?, 'ready', ?, NULL, ?, ?, ?)
            ON CONFLICT(name) DO UPDATE SET version = excluded.version, folder = excluded.folder, digest = excluded.digest,
            files = excluded.files, source = excluded.source, details = excluded.details, state = 'ready', previous = excluded.previous,
            latest = NULL, updated_at = excluded.updated_at`).run(stored, preview.version, folder, preview.digest, JSON.stringify(preview.entries),
            JSON.stringify(preview.source), JSON.stringify(this.details(preview)), previous ? JSON.stringify(previous) : null, now, now,
            randomBytes(16).toString('hex'));
          this.writeComponents(stored, preview.parsed.components);
        });
      } catch (error) {
        removeTree(target);
        throw error;
      }
      // A rename keeps each file's times and ID, so the hashes just taken stay valid for the stored copy.
      this.remember(target, check);
      mkdirSync(join(this.dataRoot, stored), { recursive: true });
      if (retired && retired.toLowerCase() !== folder.toLowerCase()) {
        this.hashes.delete(folderKey(join(this.root, stored, retired)));
        try { removeTree(join(this.root, stored, retired)); }
        catch { /* recover() removes copies that no record names. */ }
      }
      this.onChange?.(stored, true);
      return { name: stored, changed: true };
    } finally {
      this.busy.delete(key);
      if (preview.staged) {
        try { removeTree(preview.staged); }
        catch { /* recover() removes the staging folder at the next start. */ }
      }
    }
  }

  private *acceptCurrent(row: Row, preview: Preview): Work<{ name: string; changed: boolean }> {
    const { root } = this.paths(row.name);
    const { files } = yield* hashFolder(root, { skipGit: false, keepText: false });
    if (setDigest(files.map(({ name, sha256: hash, size }): FileEntry => [name, hash!, size])) !== preview.digest) {
      throw new AgentPluginError('preview-expired');
    }
    markReadOnly(root);
    this.commit(() => {
      this.db.prepare(`UPDATE agent_plugins SET version = ?, digest = ?, files = ?, details = ?, state = 'ready', updated_at = ?
        WHERE name = ?`).run(preview.version, preview.digest, JSON.stringify(preview.entries), JSON.stringify(this.details(preview)),
        Date.now(), row.name);
      this.writeComponents(row.name, preview.parsed.components);
    });
    // markReadOnly changed the files' change times, so their signatures are taken at the next check.
    this.hashes.delete(folderKey(root));
    this.onChange?.(row.name, true);
    return { name: row.name, changed: true };
  }

  // Integrity -------------------------------------------------------------------------------------------------------------

  /** Keeps the hashes of a stored copy's large files with their signatures (see `hashes`). */
  private remember(root: string, files: readonly HashedFile[]) {
    const cache = new Map<string, CachedHash>();
    for (const { name, sha256: hash, size, signature } of files) {
      if (hash && size > largeFileBytes) cache.set(name, { signature, sha256: hash });
    }
    this.hashes.set(folderKey(root), cache);
  }

  /**
   * The files an MCP server of the plugin starts: its command and arguments under `${CLAUDE_PLUGIN_ROOT}` or relative to the
   * plugin root. They are hashed before anything else, whatever their size.
   */
  private programFiles(name: string) {
    const programs = new Set<string>();
    for (const component of this.componentsOf(name)) {
      if (component.kind !== 'mcp') continue;
      const details = component.details as McpDetails;
      for (const part of [details.command ?? '', ...(details.args ?? [])]) {
        const path = part.startsWith('${CLAUDE_PLUGIN_ROOT}') ? part.slice('${CLAUDE_PLUGIN_ROOT}'.length) :
          /[\\/]/.test(part) && !isAbsolute(part) && !part.startsWith('$') ? part : undefined;
        if (path) programs.add(path.replaceAll('\\', '/').replace(/^(?:\.?\/)+/, ''));
      }
    }
    return programs;
  }

  /**
   * Compares a stored copy with its recorded files. Small files and an MCP server's program files are always hashed; a
   * large file is hashed unless its signature is unchanged since it was last hashed, or it is left in `deferred` when
   * `defer` is set (start-up) or a background check of this copy is running. A missing, extra or resized file fails.
   */
  private *checkCopy(root: string, recorded: readonly FileEntry[], options: { defer?: boolean; programs?: ReadonlySet<string> } = {}):
    Work<{ ok: boolean; deferred: HashedFile[] }> {
    const expected = new Map(recorded.map(([path, hash, bytes]) => [path, { hash, bytes }]));
    const cache = this.hashes.get(folderKey(root)) ?? new Map<string, CachedHash>();
    const background = this.checking.has(folderKey(root));
    const cached = new Set<string>();
    let files: HashedFile[];
    try {
      ({ files } = yield* hashFolder(root, { skipGit: false, keepText: false, skip: (name, size, signature) => {
        const want = expected.get(name);
        // A file that is not recorded, or whose size changed, fails without being read.
        if (!want || want.bytes !== size) return true;
        if (size <= largeFileBytes || options.programs?.has(name)) return false;
        const known = cache.get(name);
        if (known?.signature === signature && known.sha256 === want.hash) {
          cached.add(name);
          return true;
        }
        return options.defer === true || background;
      } }));
    } catch { return { ok: false, deferred: [] }; }
    if (files.length !== expected.size) return { ok: false, deferred: [] };
    const deferred: HashedFile[] = [];
    for (const file of files) {
      const want = expected.get(file.name);
      if (!want || want.bytes !== file.size) return { ok: false, deferred: [] };
      if (file.sha256 === undefined) {
        if (!cached.has(file.name)) deferred.push(file);
      } else if (file.sha256 !== want.hash) return { ok: false, deferred: [] };
      else if (file.size > largeFileBytes) cache.set(file.name, { signature: file.signature, sha256: file.sha256 });
    }
    this.hashes.set(folderKey(root), cache);
    return { ok: true, deferred };
  }

  private markFailed(row: Pick<Row, 'name' | 'digest'>) {
    const changed = this.db.prepare("UPDATE agent_plugins SET state = 'integrity-failed', updated_at = ? WHERE name = ? AND digest = ? AND state = 'ready'")
      .run(Date.now(), row.name, row.digest).changes;
    if (changed) this.onChange?.(row.name, false);
  }

  /** Checks the stored copy against its recorded digests. A changed copy disables the plugin until 信任目前版本. */
  verify(name: string) {
    const row = this.installed(name);
    if (row.state === 'integrity-failed') return false;
    const { ok } = finish(this.checkCopy(this.paths(row.name).root, JSON.parse(row.files) as FileEntry[], { programs: this.programFiles(row.name) }));
    if (ok) return true;
    this.markFailed(row);
    return false;
  }

  /**
   * Hashes the large files a start-up check left for later, a few milliseconds at a time. A file that differs turns the
   * plugin integrity-failed, as verify() does, if the plugin still uses that copy.
   */
  private checkLater(row: Pick<Row, 'name' | 'folder' | 'digest' | 'files'>, root: string, deferred: HashedFile[]) {
    const key = folderKey(root);
    const expected = new Map((JSON.parse(row.files) as FileEntry[]).map(([path, hash]) => [path, hash]));
    const cache = this.hashes.get(key) ?? new Map<string, CachedHash>();
    this.hashes.set(key, cache);
    const work = function* (): Work<boolean> {
      for (const file of deferred) {
        const hashed = yield* hashFile(file.file, file.name);
        if (hashed.sha256 !== expected.get(file.name) || hashed.signature !== file.signature) return false;
        cache.set(file.name, { signature: hashed.signature, sha256: hashed.sha256 });
      }
      return true;
    };
    const job = finishAsync(work()).catch(() => false).then(ok => {
      this.checking.delete(key);
      const now = this.row(row.name);
      if (!ok && now && now.folder === row.folder && now.digest === row.digest) {
        this.hashes.delete(key);
        this.markFailed(now);
      }
    });
    this.checking.set(key, job);
  }

  /** Resolves when the background checks started at start-up have finished (tests and diagnostics). */
  async backgroundChecks() {
    while (this.checking.size) await Promise.all([...this.checking.values()]);
  }

  /** 回退: the previous version becomes current, and the version it replaces stays as the previous one. */
  rollback(name: string) {
    const row = this.installed(name);
    if (!row.previous) throw new AgentPluginError('rollback-unavailable');
    const previous = JSON.parse(row.previous) as Snapshot;
    const { ok } = finish(this.checkCopy(join(this.root, row.name, previous.folder), previous.files));
    if (!ok || setDigest(previous.files) !== previous.digest) {
      throw new AgentPluginError('rollback-unavailable', 'The previous version\'s stored copy is missing or changed');
    }
    return this.guardSync(row.name, () => {
      const retired = row.state === 'ready' ? this.snapshot(row) : null;
      this.commit(() => {
        this.db.prepare(`UPDATE agent_plugins SET version = ?, folder = ?, digest = ?, files = ?, source = ?, details = ?, state = 'ready',
          previous = ?, latest = NULL, updated_at = ? WHERE name = ?`).run(previous.version, previous.folder, previous.digest,
          JSON.stringify(previous.files), JSON.stringify(previous.source), JSON.stringify(previous.details),
          retired ? JSON.stringify(retired) : null, Date.now(), row.name);
        this.writeComponents(row.name, previous.components);
      });
      if (!retired) {
        this.hashes.delete(folderKey(join(this.root, row.name, row.folder)));
        try { removeTree(join(this.root, row.name, row.folder)); }
        catch { /* recover() removes copies that no record names. */ }
      }
      this.onChange?.(row.name, true);
    });
  }

  /**
   * The files of a ready plugin's stored copy for the helper views (Claude Code, Codex), or undefined when the copy no
   * longer matches its record (the plugin then turns integrity-failed). Markdown and small JSON are read into memory and
   * checked against their recorded SHA-256; data files stay on disk as StoredFile and are never put in a prompt.
   */
  helperFiles(name: string): PluginFileSet | undefined {
    if (!this.verify(name)) return;
    const row = this.installed(name);
    const { root } = this.paths(row.name);
    const files: PluginFileSet = new Map();
    const keep = memoryChoice();
    for (const [path, hash, bytes] of JSON.parse(row.files) as FileEntry[]) {
      const file = join(root, ...path.split('/'));
      if (!keep(path, bytes)) {
        files.set(path, new StoredFile(file, bytes));
        continue;
      }
      let data: Buffer | undefined;
      try { data = readFileSync(file); }
      catch { /* Reported below. */ }
      if (!data || sha256(data) !== hash) {
        this.hashes.delete(folderKey(root));
        this.markFailed(row);
        return;
      }
      files.set(path, data);
    }
    return files;
  }

  // Export -----------------------------------------------------------------------------------------------------------------

  /**
   * 匯出: writes the stored copy as a ZIP in the staging folder, for 從 ZIP 安裝 on another OEP. Only the plugin's own files
   * go in, each checked against its recorded SHA-256: no setting values, secrets, plugin data folder or OEP records. The
   * caller sends the file and removes it.
   */
  async exportZip(name: string, signal?: AbortSignal) {
    const row = this.installed(name);
    if (row.state !== 'ready') throw new AgentPluginError('integrity-failed');
    const { root } = this.paths(row.name);
    mkdirSync(this.staging, { recursive: true });
    const file = join(this.staging, `export-${randomUUID()}.zip`);
    const prefix = exportPrefix(row.name);
    try { await finishAsync(writePluginZip(root, JSON.parse(row.files) as FileEntry[], prefix, file), signal); }
    catch (error) {
      rmSync(file, { force: true });
      if (error instanceof AgentPluginError && error.code === 'integrity-failed') {
        this.hashes.delete(folderKey(root));
        this.markFailed(row);
      }
      throw error;
    }
    // A plugin without a manifest is named after its folder, or after the ZIP file when the files are at the root.
    const filename = prefix ? `${row.name}-${row.version.replace(/[^A-Za-z0-9._-]+/g, '-')}.zip` : `${row.name}.zip`;
    return { file, filename, bytes: statSync(file).size };
  }

  /**
   * Keeps an exported ZIP for one download by the same browser session (`owner`), so the browser streams it to disk
   * instead of holding up to 512 MiB in the page. Returns the ticket; the file is removed after the download, or after
   * exportHoldMs when nobody fetches it.
   */
  holdExport(exported: { file: string; filename: string; bytes: number }, owner: string) {
    // At most four unfetched exports stay on disk, as with previews: the oldest goes first.
    while (this.exports.size >= 4) {
      const [oldest, held] = this.exports.entries().next().value!;
      this.exports.delete(oldest);
      clearTimeout(held.timer);
      rmSync(held.file, { force: true });
    }
    const ticket = randomUUID();
    const timer = setTimeout(() => {
      this.exports.delete(ticket);
      rmSync(exported.file, { force: true });
    }, this.exportHoldMs);
    timer.unref();
    this.exports.set(ticket, { ...exported, owner, timer });
    return ticket;
  }

  /** The held export for `ticket`, once, and only for the session that made it; the caller sends and removes the file. */
  takeExport(ticket: string, owner: string) {
    const held = this.exports.get(ticket);
    if (!held || held.owner !== owner) throw new AgentPluginError('not-found');
    this.exports.delete(ticket);
    clearTimeout(held.timer);
    const { file, filename, bytes } = held;
    return { file, filename, bytes };
  }

  private guardSync<T>(name: string, work: () => T) {
    const key = name.toLowerCase();
    if (this.busy.has(key)) throw new AgentPluginError('busy');
    this.busy.add(key);
    try { return work(); }
    finally { this.busy.delete(key); }
  }

  /**
   * 移除外掛 (D.2): the per-agent enables, the derived objects and the record go in one transaction, then the plugin's
   * secrets, the stored copies, and the data folder unless 保留外掛資料 was checked. 保留外掛資料 keeps only the data folder:
   * plain settings are removed with the record, and the secrets follow them.
   */
  uninstall(name: string, keepData = false) {
    const row = this.installed(name);
    return this.guardSync(row.name, () => {
      const forget = this.onUninstall?.(row.name);
      this.commit(() => {
        this.db.prepare("DELETE FROM agent_capabilities WHERE kind = 'plugin' AND capability_id = ? COLLATE NOCASE").run(row.name);
        this.db.prepare('DELETE FROM agent_plugin_components WHERE plugin = ?').run(row.name);
        this.db.prepare('DELETE FROM agent_plugin_skills WHERE plugin = ?').run(row.name);
        this.db.prepare('DELETE FROM agent_plugin_settings WHERE plugin = ?').run(row.name);
        this.db.prepare('DELETE FROM agent_plugins WHERE name = ?').run(row.name);
      });
      this.onChange?.(row.name, false);
      let cleanupPending = false;
      try { forget?.(); }
      catch { cleanupPending = true; }
      for (const folder of [join(this.root, row.name), ...keepData ? [] : [join(this.dataRoot, row.name)]]) {
        try { removeTree(folder); }
        catch { cleanupPending = true; }
      }
      return { cleanupPending, keptData: keepData && existsSync(join(this.dataRoot, row.name)) };
    });
  }

  // Update checks ----------------------------------------------------------------------------------------------------------

  /** 檢查更新: compares the source with the installed copy. Nothing is installed (no automatic updates, §F 7). */
  async checkUpdate(name: string, signal?: AbortSignal) {
    const row = this.installed(name);
    const source = JSON.parse(row.source) as PluginSource;
    let latest: Latest;
    if (source.kind === 'zip') return this.describe(row);
    try {
      if (source.kind === 'git') {
        const commit = await this.git.remoteCommit({ url: source.url, ...(source.ref && { ref: source.ref }) }, signal);
        latest = { checkedAt: Date.now(), available: commit !== source.commit, commit };
      } else {
        const { digest } = await finishAsync(digestFolder(source.path), signal);
        latest = { checkedAt: Date.now(), available: digest !== row.digest, digest };
      }
    } catch (error) {
      if (!(error instanceof AgentPluginError)) throw error;
      latest = { checkedAt: Date.now(), available: false, error: error.code };
    }
    this.db.prepare('UPDATE agent_plugins SET latest = ? WHERE name = ? AND digest = ?').run(JSON.stringify(latest), row.name, row.digest);
    return this.describe(this.installed(row.name));
  }

  /** The daily check for Git sources (marketplace sources join in phase 6). */
  async checkAllUpdates(signal?: AbortSignal) {
    for (const row of this.db.prepare("SELECT name FROM agent_plugins WHERE json_extract(source, '$.kind') = 'git'").all() as { name: string }[]) {
      if (signal?.aborted) return;
      try { await this.checkUpdate(row.name, signal); }
      catch { /* One unreachable source does not stop the others. */ }
    }
  }

  startDailyChecks(every = dayMs, first = 5 * 60_000) {
    const run = () => void this.checkAllUpdates().catch(() => {});
    const start = setTimeout(() => {
      run();
      const repeat = setInterval(run, every);
      repeat.unref();
      this.timers.push(repeat);
    }, first);
    start.unref();
    this.timers.push(start);
  }

  close() {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers = [];
    for (const { file, timer } of this.exports.values()) {
      clearTimeout(timer);
      rmSync(file, { force: true });
    }
    this.exports.clear();
  }

  // Recovery ---------------------------------------------------------------------------------------------------------------

  /** At startup: removes interrupted staging, previews and uploads and copies no record names, then checks each stored copy. */
  recover() {
    removeTree(this.staging);
    if (existsSync(this.root)) {
      const rows = this.db.prepare('SELECT name, folder, previous FROM agent_plugins').all() as Pick<Row, 'name' | 'folder' | 'previous'>[];
      const kept = new Map(rows.map(row => [row.name.toLowerCase(), new Set([row.folder.toLowerCase(),
        ...row.previous ? [(JSON.parse(row.previous) as Snapshot).folder.toLowerCase()] : []])]));
      for (const entry of readdirSync(this.root, { withFileTypes: true })) {
        if (entry.name.startsWith('.')) continue;
        const folder = join(this.root, entry.name);
        const folders = kept.get(entry.name.toLowerCase());
        try {
          if (!folders || !entry.isDirectory() || lstatSync(folder).isSymbolicLink()) { removeTree(folder); continue; }
          for (const version of readdirSync(folder)) if (!folders.has(version.toLowerCase())) removeTree(join(folder, version));
        } catch { /* Retried at the next startup. */ }
      }
    }
    // Small files and MCP programs are hashed now; large files in the background (they would delay start-up by about a
    // second per 512 MiB). A program that changed therefore disables its server before OEP starts it.
    for (const row of this.db.prepare("SELECT name, folder, digest, files FROM agent_plugins WHERE state = 'ready'").all() as
      Pick<Row, 'name' | 'folder' | 'digest' | 'files'>[]) {
      const root = join(this.root, row.name, row.folder);
      const { ok, deferred } = finish(this.checkCopy(root, JSON.parse(row.files) as FileEntry[], { defer: true, programs: this.programFiles(row.name) }));
      if (!ok) this.markFailed(row);
      else if (deferred.length) this.checkLater(row, root, deferred);
    }
  }
}
