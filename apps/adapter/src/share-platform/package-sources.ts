// Package submissions through upload sessions (MARKETPLACE_PACKAGES_V2_CONTRACT.md §2, §4, §6.1; design step O4): an
// installed agent plugin (its 匯出 ZIP), an MCP server packed with its program and data (mcp-bundle.ts), an installed
// Skill as a Skill package, an Application, or one of these chosen as a file in 送審. Each source becomes one package file
// in the outbox; the person sees its summary and confirms; the upload manager then sends and submits it.
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, copyFileSync, openSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { detect } from '../../../../scripts/phase0/secret-scan.mjs';
import { bundleMcp } from '../agent-plugins/mcp-bundle.ts';
import { AgentPluginError, StoredFile } from '../agent-plugins/files.ts';
import type { AgentPluginRegistry } from '../agent-plugins/registry.ts';
import { HttpError } from '../http/errors.ts';
import { verifyPackage } from '../plugins/package.ts';
import type { VerifiedPlugin } from '../plugins/package.ts';
import type { PluginRegistry } from '../plugins/registry.ts';
import type { CapabilityLibrary } from '../runs/capability-library.ts';
import type { CustomMcp } from '../runs/custom-mcp.ts';
import type { ShareConnection } from './connection.ts';
import type { Features } from './features.ts';
import { packageSupport } from './features.ts';
import { pluginAssetName, pluginFailure } from './items.ts';
import { contentDigest, detectPackageKind, mediaTypes, packageFileName, readSkillPackage, wrongKind, writeSkillPackage }
  from './package-formats.ts';
import type { ShareUploads, UploadDraft, UploadKind } from './uploads.ts';

type Staged = { kind: UploadKind; file: string; fileName: string; mediaType: string; name: string; version?: string;
  size: number; sha256: string; contentDigest?: string; summary: Record<string, unknown>; owner: string; expires: number };
export type PackageSourceDeps = {
  connection: ShareConnection; library: CapabilityLibrary; features: () => Features; uploads: ShareUploads;
  agentPlugins?: AgentPluginRegistry; applications?: PluginRegistry; mcpServers: () => CustomMcp[];
};

const stagedLifetime = 30 * 60_000;
const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const pluginName = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const symbol = /^[a-zA-Z_][a-zA-Z0-9_.-]{0,127}$/;
const sixteenMiB = 16 * 1024 * 1024;
const invalid = () => new HttpError(400, 'share-invalid-input');
const textDecoder = new TextDecoder('utf-8', { fatal: true });
const sha256 = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');

function sha256File(file: string) {
  const hash = createHash('sha256');
  const fd = openSync(file, 'r');
  try {
    const buffer = Buffer.alloc(1024 * 1024);
    for (let read; (read = readSync(fd, buffer, 0, buffer.length, null)) > 0;) hash.update(buffer.subarray(0, read));
  } finally { closeSync(fd); }
  return hash.digest('hex');
}

/** The package kinds that go through upload sessions, with the publish form's kind for each. */
export const isPackageKind = (kind: unknown): kind is 'agent_plugin' | 'skill_package' => kind === 'agent_plugin' || kind === 'skill_package';

export class SharePackageSources {
  private readonly deps: PackageSourceDeps;
  private readonly staged = new Map<string, Staged>();

  constructor(deps: PackageSourceDeps) { this.deps = deps; }

  private features() { return this.deps.features(); }

  /** Upload sessions are advertised and the kind may be submitted (contract v2 §3). */
  supports(kind: UploadKind) {
    const features = this.features();
    if (!features.uploads) return false;
    if (kind === 'application') return features.plugin.submit && features.plugin.kind === 'application' && Boolean(this.deps.applications);
    if (kind === 'agent_plugin' && !this.deps.agentPlugins) return false;
    return packageSupport(features, kind).submit;
  }

  private limit(kind: UploadKind) {
    const features = this.features();
    const uploads = features.uploads?.maxBytes ?? 0;
    return Math.min(uploads, features.limits?.[kind]?.maxBytes ?? uploads);
  }

  private outbox() { return this.deps.connection.storage.folder('outbox'); }

  private entries() {
    const now = Date.now();
    for (const [token, entry] of this.staged) {
      if (entry.expires > now) continue;
      rmSync(entry.file, { force: true });
      this.staged.delete(token);
    }
    return this.staged;
  }

  private remember(entry: Omit<Staged, 'expires'>) {
    const staged = this.entries();
    while (staged.size >= 4) {
      const [token, oldest] = staged.entries().next().value!;
      rmSync(oldest.file, { force: true });
      staged.delete(token);
    }
    const token = randomUUID();
    staged.set(token, { ...entry, expires: Date.now() + stagedLifetime });
    return token;
  }

  /** The sources the publish form lists for package kinds: installed agent plugins, Skills and chosen files. */
  sources() {
    const plugins = !this.supports('agent_plugin') ? [] : (this.deps.agentPlugins?.list() ?? [])
      .filter(plugin => plugin.state === 'ready').map(plugin => ({ kind: 'agent_plugin' as const, id: 'installed:' + plugin.name,
        title: plugin.displayName ?? plugin.name, revision: plugin.version }));
    const skills = !this.supports('skill_package') ? [] : this.deps.library.sharePublicationSources()
      .filter(({ kind }) => kind === 'skill').map(({ id }) => ({ kind: 'skill_package' as const, id: 'skill:' + id, title: String(id) }));
    const files = [...this.entries()].filter(([, entry]) => entry.kind !== 'application' || this.supports('application'))
      .map(([token, entry]) => ({ kind: entry.kind === 'application' ? 'plugin' as const : entry.kind, id: 'file:' + token,
        title: entry.name, revision: entry.version, file: true }));
    return [...plugins, ...skills, ...files];
  }

  /** Every text file of a package source is checked for keys, tokens and stored Marketplace credentials (DECISIONS 2026-11-30). */
  private scan(files: Iterable<[string, Uint8Array | StoredFile]>) {
    const credential = this.deps.connection.credentialCheck();
    for (const [, data] of files) {
      if (data instanceof StoredFile && data.length > 1024 * 1024) continue;
      let text: string;
      try { text = textDecoder.decode(data instanceof StoredFile ? data.read() : data); }
      catch { continue; }
      if (detect(text, [], { network: false }).length || credential(text)) throw new HttpError(422, 'share-publication-sensitive');
    }
  }

  private place(source: string, move: boolean) {
    const target = join(this.outbox(), 'staged-' + randomUUID() + '.pkg');
    if (move) {
      try { renameSync(source, target); }
      catch { copyFileSync(source, target); rmSync(source, { force: true }); }
    } else copyFileSync(source, target);
    return target;
  }

  /** The publish-form summary of an agent plugin preview, with the Marketplace's plugin.json rule (contract v2 §2.2). */
  private pluginSummary(preview: { name: string; version: string; versionFrom: string; digest: string; description?: unknown;
    fileCount: number; totalBytes: number; components: { kind: string; name: string }[] }) {
    const description = typeof preview.description === 'string' ? preview.description.trim() : '';
    if (preview.versionFrom !== 'manifest' || !pluginName.test(preview.name) || !semver.test(preview.version) ||
        !description || [...description].length > 500 || !slug.test(pluginAssetName(preview.name).replaceAll('_', '-'))) {
      throw new HttpError(422, 'share-upload-plugin-manifest');
    }
    const count = (kind: string) => preview.components.filter(item => item.kind === kind).length;
    return { name: preview.name, version: preview.version, description, files: preview.fileCount, bytes: preview.totalBytes,
      contentDigest: preview.digest, mcpServers: count('mcp'), skills: count('skill'), commands: count('command'),
      agents: count('agent'), hooks: count('hook'), settings: count('setting') };
  }

  /** An installed agent plugin as its 匯出 ZIP (no settings, secrets or data folder). */
  private async stageInstalledPlugin(name: string, owner: string, signal?: AbortSignal) {
    const registry = this.deps.agentPlugins;
    if (!registry) throw new HttpError(404, 'share-source-missing');
    const plugin = registry.list().find(item => item.name === name && item.state === 'ready');
    if (!plugin) throw new HttpError(404, 'share-source-missing');
    const detail = registry.detail(plugin.name);
    const summary = this.pluginSummary({ ...plugin, fileCount: detail.fileCount, totalBytes: detail.totalBytes, components: detail.components });
    const files = registry.helperFiles(plugin.name);
    if (!files) throw new HttpError(409, 'agent-plugin-integrity-failed');
    this.scan(files);
    let exported: Awaited<ReturnType<AgentPluginRegistry['exportZip']>>;
    try { exported = await registry.exportZip(plugin.name, signal); }
    catch (error) {
      if (error instanceof AgentPluginError) throw new HttpError(409, 'agent-plugin-integrity-failed');
      throw error;
    }
    return this.stagePluginFile(this.place(exported.file, true), exported.filename, { ...summary, contentDigest: plugin.digest }, owner);
  }

  private stagePluginFile(file: string, fileName: string, summary: ReturnType<SharePackageSources['pluginSummary']>, owner: string) {
    const size = statSync(file).size;
    const limit = this.limit('agent_plugin');
    if (size > limit) { rmSync(file, { force: true }); throw new HttpError(413, 'share-upload-too-large', { limit: String(limit) }); }
    const token = this.remember({ kind: 'agent_plugin', file, fileName, mediaType: mediaTypes.agent_plugin[0], owner,
      name: pluginAssetName(summary.name).replaceAll('_', '-'), version: summary.version, size, sha256: sha256File(file),
      contentDigest: summary.contentDigest, summary });
    return { kind: 'agent_plugin' as const, id: 'file:' + token };
  }

  /** 「連同程式和資料一起分享」: the MCP server and its folder as a plugin ZIP. */
  async stageBundle(input: Record<string, unknown>, owner: string, signal?: AbortSignal) {
    if (!this.supports('agent_plugin')) throw new HttpError(422, 'share-item-unsupported');
    const { id, folder, version, description } = input;
    if (typeof id !== 'string' || typeof folder !== 'string' || folder.length > 2048 ||
        version !== undefined && typeof version !== 'string' || description !== undefined && typeof description !== 'string') throw invalid();
    const server = this.deps.mcpServers().find(entry => entry.id === id);
    if (!server || server.plugin) throw new HttpError(404, 'share-source-missing');
    const bundle = await bundleMcp(server, { folder, ...(version && { version }), ...(description && { description }) }, this.outbox(), signal);
    const file = this.place(bundle.file, true);
    // Only the files that were copied are checked; nothing of this computer outside the folder goes in.
    try {
      const registry = this.deps.agentPlugins!;
      const preview = await registry.previewZipFile(file, bundle.fileName, owner, undefined, signal);
      registry.discardPreview(preview.token, owner);
    } catch (error) {
      rmSync(file, { force: true });
      if (error instanceof AgentPluginError) throw new HttpError(400, 'agent-plugin-invalid', { reason: error.reason ?? '' });
      throw error;
    }
    const staged = this.stagePluginFile(file, bundle.fileName, { name: bundle.name, version: bundle.version, description: bundle.description,
      files: bundle.files, bytes: bundle.bytes, contentDigest: bundle.contentDigest, mcpServers: 1, skills: 0, commands: 0, agents: 0, hooks: 0,
      settings: bundle.settings.length }, owner);
    return { staged, bundle: { files: bundle.files, bytes: bundle.bytes, programs: bundle.programs, settings: bundle.settings } };
  }

  /**
   * A package file chosen in 送審 (`.zip`, `.skill`, `.oepapp`, `.oepplugin`): the kind comes from the content (contract
   * v2 §2.1). Files over 16 MiB can only be agent plugins. The file is read with the same reader the install uses.
   */
  async stageFile(source: string, fileName: string, owner: string, signal?: AbortSignal) {
    const size = statSync(source).size;
    let kind: UploadKind;
    let bytes: Buffer | undefined;
    if (size > sixteenMiB) kind = 'agent_plugin';
    else {
      bytes = readFileSync(source);
      const found = detectPackageKind(bytes);
      if (found === 'agent_plugin' || found === 'skill_package' || found === 'application') kind = found;
      else if (found) throw wrongKind(found);
      else throw new HttpError(422, 'capability-file-invalid');
    }
    if (!this.supports(kind)) { rmSync(source, { force: true }); throw new HttpError(422, 'share-item-unsupported'); }
    if (kind === 'agent_plugin') {
      const registry = this.deps.agentPlugins!;
      let preview: Awaited<ReturnType<AgentPluginRegistry['previewZipFile']>>;
      try { preview = await registry.previewZipFile(source, fileName, owner, undefined, signal); }
      catch (error) {
        rmSync(source, { force: true });
        if (error instanceof AgentPluginError) throw new HttpError(400, 'agent-plugin-invalid', { reason: error.reason ?? '' });
        throw error;
      }
      registry.discardPreview(preview.token, owner);
      let summary: ReturnType<SharePackageSources['pluginSummary']>;
      try { summary = this.pluginSummary(preview); }
      catch (error) { rmSync(source, { force: true }); throw error; }
      return this.stagePluginFile(this.place(source, true), fileName, summary, owner);
    }
    rmSync(source, { force: true });
    if (kind === 'application') return this.stageApplication(bytes!, owner);
    return this.stageSkill(readSkillPackage(bytes!), owner, bytes);
  }

  private stageApplication(bytes: Buffer, owner: string) {
    let plugin: VerifiedPlugin;
    try { plugin = verifyPackage(bytes); }
    catch (error) { pluginFailure(error); }
    this.scan(plugin.payload);
    return this.stageApplicationPackage(plugin, owner);
  }

  private stageApplicationPackage(plugin: VerifiedPlugin, owner: string) {
    const limit = this.limit('application');
    if (plugin.bytes.length > limit) throw new HttpError(413, 'share-upload-too-large', { limit: String(limit) });
    const { manifest } = plugin;
    const name = pluginAssetName(manifest.id);
    if (name.length > 128 || !slug.test(name)) throw new HttpError(422, 'share-format-unsupported');
    const file = join(this.outbox(), 'staged-' + randomUUID() + '.pkg');
    writeFileSync(file, plugin.bytes, { flag: 'wx' });
    const mediaType = manifest.format === 'oep.plugin/v1' ? mediaTypes.application[1] : mediaTypes.application[0];
    const token = this.remember({ kind: 'application', file, owner, mediaType, name, version: manifest.version,
      fileName: packageFileName('application', manifest.id, manifest.version, manifest.format), size: plugin.bytes.length,
      sha256: plugin.digest, summary: { pluginId: manifest.id, name: manifest.name, version: manifest.version,
        publisher: manifest.publisher, permissions: manifest.permissions, files: manifest.files.length, size: plugin.bytes.length,
        sha256: plugin.digest } });
    return { kind: 'plugin' as const, id: 'file:' + token };
  }

  /** An Application for the publish form when the Marketplace takes uploads: installed or a chosen file. */
  stageApplicationSource(id: string, owner: string, staged?: VerifiedPlugin) {
    if (staged) return this.stageApplicationPackage(staged, owner);
    const registry = this.deps.applications;
    if (!registry || !id.startsWith('installed:')) throw new HttpError(404, 'share-source-missing');
    let plugin: VerifiedPlugin;
    try { plugin = verifyPackage(registry.packageBytes(id.slice('installed:'.length))); }
    catch (error) { pluginFailure(error); }
    this.scan(plugin.payload);
    return this.stageApplicationPackage(plugin, owner);
  }

  /** An installed Skill (its own files) or a chosen Skill ZIP as a Skill package (contract v2 §2.2 Skill). */
  stageSkill(files: Map<string, Uint8Array>, owner: string, original?: Buffer) {
    const markdown = files.get('SKILL.md');
    let front: Record<string, unknown> = {};
    try {
      const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(Buffer.from(markdown ?? []).toString('utf8'));
      front = match ? parse(match[1]) as Record<string, unknown> ?? {} : {};
    } catch { /* Refused below. */ }
    const name = front.name;
    const description = front.description;
    if (typeof name !== 'string' || !slug.test(name) || name.length > 128 || typeof description !== 'string' ||
        !description.trim() || [...description].length > 240) throw new HttpError(422, 'share-format-unsupported');
    this.scan(files);
    const bytes = original ?? writeSkillPackage(name, files);
    const limit = this.limit('skill_package');
    if (bytes.length > limit) throw new HttpError(413, 'share-upload-too-large', { limit: String(limit) });
    const file = join(this.outbox(), 'staged-' + randomUUID() + '.pkg');
    writeFileSync(file, bytes, { flag: 'wx' });
    const token = this.remember({ kind: 'skill_package', file, owner, mediaType: mediaTypes.skill_package[0], name,
      fileName: packageFileName('skill_package', name), size: bytes.length, sha256: sha256(bytes), contentDigest: contentDigest(files),
      summary: { name, description, files: files.size, size: bytes.length } });
    return { kind: 'skill_package' as const, id: 'file:' + token };
  }

  /** Turns a publish-form source into a staged package (once per preview), returning its token. */
  async resolve(kind: string, id: string, owner: string, signal?: AbortSignal) {
    if (id.startsWith('file:')) {
      const entry = this.entries().get(id.slice('file:'.length));
      if (!entry || entry.owner !== owner) throw new HttpError(404, 'share-source-missing');
      return id.slice('file:'.length);
    }
    let staged: { id: string };
    if (kind === 'agent_plugin' && id.startsWith('installed:')) staged = await this.stageInstalledPlugin(id.slice('installed:'.length), owner, signal);
    else if (kind === 'skill_package' && id.startsWith('skill:')) {
      const skill = this.deps.library.exportableSkill(id.slice('skill:'.length));
      if (skill.bundled) throw new HttpError(409, 'capability-file-bundled');
      staged = this.stageSkill(skill.files, owner);
    } else if (kind === 'plugin') staged = this.stageApplicationSource(id, owner);
    else throw new HttpError(404, 'share-source-missing');
    return staged.id.slice('file:'.length);
  }

  stagedEntry(token: string, owner: string) {
    const entry = this.entries().get(token);
    if (!entry || entry.owner !== owner) throw new HttpError(404, 'share-source-missing');
    return entry;
  }

  /**
   * The draft the person confirms for a staged package (contract v2 §6.1): namespace, visibility, note, the declaration
   * for packages with programs, and `change` for a Skill package, whose version the Marketplace assigns.
   */
  draft(entry: Staged, input: Record<string, unknown>, sensitive: (text: string) => boolean): UploadDraft {
    const { namespace, visibility, team, note, change, declarationSideEffects: effects, declarationDataScope: scope } = input;
    if (typeof namespace !== 'string' || namespace.length > 128 || !slug.test(namespace) ||
        visibility !== 'private' && visibility !== 'team' ||
        team !== undefined && (typeof team !== 'string' || team.length > 128 || team && !symbol.test(team)) ||
        note !== undefined && (typeof note !== 'string' || note.length > 1024)) throw invalid();
    const required = entry.kind !== 'skill_package';
    const sideEffects = typeof effects === 'string' ? effects.trim() : '';
    const dataScope = typeof scope === 'string' ? scope.trim() : '';
    if (required && (!sideEffects || !dataScope) || [...sideEffects].length > 500 || [...dataScope].length > 2000 ||
        Boolean(sideEffects) !== Boolean(dataScope)) throw new HttpError(400, 'share-upload-declaration');
    const text = typeof note === 'string' ? note.trim() : '';
    if ([text, sideEffects, dataScope].some(value => value && sensitive(value))) throw new HttpError(422, 'share-publication-sensitive');
    if (entry.kind === 'skill_package' && change !== 'patch' && change !== 'minor' && change !== 'major') throw invalid();
    return { namespace, name: entry.name, ...(entry.kind === 'skill_package' ? { change: change as 'patch' | 'minor' | 'major' }
      : { version: entry.version }), visibility, ...(visibility === 'team' && team && { team: team as string }),
    ...(text && { note: text }), ...(sideEffects && { declaration: { side_effects: sideEffects, data_scope: dataScope } }) };
  }

  /** Hands a confirmed package to the upload manager. The staged file moves into the upload's outbox entry. */
  start(token: string, entry: Staged, draft: UploadDraft) {
    this.staged.delete(token);
    return this.deps.uploads.start({ kind: entry.kind, file: entry.file, move: true, fileName: entry.fileName,
      mediaType: entry.mediaType, draft, ...(entry.contentDigest && { contentDigest: entry.contentDigest }) });
  }
}
