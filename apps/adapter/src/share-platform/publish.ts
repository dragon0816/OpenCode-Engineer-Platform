import { createHash, randomUUID } from 'node:crypto';
import { detect } from '../../../../scripts/phase0/secret-scan.mjs';
import { HttpError } from '../http/errors.ts';
import type { CapabilityLibrary } from '../runs/capability-library.ts';
import { array, assetKey, identity, identityFromKey, record, text, version } from './catalog.ts';
import type { Identity } from './catalog.ts';
import type { ShareConnection } from './connection.ts';
import { invalidReply, portalRoutes } from './transport.ts';
import { datasetArtifact } from './portable-dataset.ts';
import { editionInput, portableFailure, type PortableContext } from '../http/knowledge-portable.ts';
import type { KnowledgeStore } from '../../../../packages/knowledge/src/store.ts';
import { verifyPackage } from '../plugins/package.ts';
import type { VerifiedPlugin } from '../plugins/package.ts';
import type { PluginRegistry } from '../plugins/registry.ts';
import type { CustomMcp } from '../runs/custom-mcp.ts';
import { applicationWireKind } from './features.ts';
import type { ShareFeatures, ItemKind } from './features.ts';
import { describeServer, toolEffects, toolNames } from './mcp-descriptor.ts';
import type { ToolEffect } from './mcp-descriptor.ts';
import { pluginAssetName, pluginFailure } from './items.ts';
import type { AgentPluginRegistry } from '../agent-plugins/registry.ts';
import { isPackageKind, SharePackageSources } from './package-sources.ts';
import { readSubmission } from './uploads.ts';
import type { ShareUploads, Submission } from './uploads.ts';

type Kind = 'skill' | 'workflow' | 'bi_dataset' | ItemKind | 'application';
type Change = 'patch' | 'minor' | 'major';
type Attempt = { binding: string; family: string; digest: string; kind: Kind; baseline: string[];
  status: 'unknown' | 'received'; receipt?: Submission };
const invalid = () => new HttpError(400, 'share-invalid-input');
const uncertain = () => new HttpError(409, 'share-submission-unknown');
const unsupported = () => new HttpError(422, 'share-format-unsupported');
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const familyOf = ({ namespace, name }: Identity) => namespace + '/' + name;
const maxJournalBytes = 512 * 1024;
const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const symbol = /^[a-zA-Z_][a-zA-Z0-9_.-]{0,127}$/;

const submission = readSubmission;

// The Skill manifest OEP submits; installing it back into OEP is covered by tests/contract/share-skill-roundtrip.test.ts.
export function skillSubmissionManifest(source: { name: string; description: string; instructions: string }): Record<string, unknown> {
  return { alias: source.name.replaceAll('-', '_').replace(/^([0-9])/, '_$1'), instructions: source.instructions,
    selector_hint: source.description, metadata: {} };
}

// Optional plugin and MCP sources. Their publishing depends on the marketplace advertising support.
export type ItemSources = { registry?: PluginRegistry; mcpServers: () => CustomMcp[]; features: ShareFeatures;
  // Package uploads (contract v2 §4): agent plugins (外掛), Skill packages and Applications through upload sessions.
  agentPlugins?: AgentPluginRegistry; uploads?: ShareUploads };
type StagedPackage = { plugin: VerifiedPlugin; expires: number };
const stagedLifetime = 30 * 60_000;
const textDecoder = new TextDecoder('utf-8', { fatal: true });

export class SharePublishing {
  private readonly connection: ShareConnection;
  private readonly library: CapabilityLibrary;

  private readonly knowledge?: KnowledgeStore;
  private readonly portable?: PortableContext;
  private readonly items?: ItemSources;
  private readonly staged = new Map<string, StagedPackage>();
  private readonly packages?: SharePackageSources;

  constructor(connection: ShareConnection, library: CapabilityLibrary, knowledge?: KnowledgeStore, portable?: PortableContext,
    items?: ItemSources) {
    this.connection = connection;
    this.library = library;
    this.knowledge = knowledge;
    this.portable = portable;
    this.items = items;
    if (items?.uploads) {
      this.packages = new SharePackageSources({ connection, library, features: () => items.features.current(), uploads: items.uploads,
        agentPlugins: items.agentPlugins, applications: items.registry, mcpServers: items.mcpServers });
    }
  }

  /** The upload manager, when this OEP can upload packages. */
  get uploads() { return this.items?.uploads; }

  private supported(kind: ItemKind) {
    return Boolean(this.items && (kind === 'mcp' || this.items.registry) && this.items.features.current()[kind].submit);
  }

  // Until the marketplace advertises `application`, it validates only the older oep.plugin/v1 manifest, so an
  // oep.app/v1 package cannot be published yet (PROPOSAL_APPLICATIONS_AND_PLUGINS A.3).
  private applicationKind(plugin: VerifiedPlugin) {
    const kind = applicationWireKind(this.items!.features.current());
    if (kind === 'plugin' && plugin.manifest.format !== 'oep.plugin/v1') throw new HttpError(422, 'share-application-format');
    return kind;
  }

  private stagedPackages() {
    const now = Date.now();
    for (const [token, entry] of this.staged) if (entry.expires <= now) this.staged.delete(token);
    return this.staged;
  }

  // A packed Application (.oepapp or .oepplugin) chosen in the publish form. It stays in memory only until submitted or expired.
  stagePlugin(bytes: Buffer, owner = '') {
    this.account();
    if (!this.supported('plugin')) throw new HttpError(422, 'share-item-unsupported');
    let plugin: VerifiedPlugin;
    try { plugin = verifyPackage(bytes); }
    catch (error) { pluginFailure(error); }
    this.applicationKind(plugin);
    // A Marketplace that takes uploads receives every Application through an upload session (contract v2 §4).
    if (this.packages?.supports('application')) {
      return { ...this.localState(), staged: this.packages.stageApplicationSource('', owner, plugin) };
    }
    const staged = this.stagedPackages();
    if (staged.size >= 4) staged.delete(staged.keys().next().value!);
    const token = randomUUID();
    staged.set(token, { plugin, expires: Date.now() + stagedLifetime });
    return { ...this.localState(), staged: { kind: 'plugin', id: 'file:' + token } };
  }

  private itemSources() {
    if (!this.items) return [];
    const plugins = !this.supported('plugin') ? [] : [
      ...(this.items.registry?.list() ?? []).filter(({ status }) => status !== 'integrity-failed')
        .map(({ id, version }) => ({ kind: 'plugin' as const, id: 'installed:' + id, title: id, revision: version })),
      ...[...this.stagedPackages()].filter(() => !this.packages?.supports('application')).map(([token, { plugin }]) => ({ kind: 'plugin' as const, id: 'file:' + token,
        title: plugin.manifest.id, revision: plugin.manifest.version, file: true })),
    ];
    const servers = !this.supported('mcp') ? [] : this.items.mcpServers()
      .filter((server) => server.transport === 'stdio' || !server.oauth)
      .map(({ id, name }) => ({ kind: 'mcp' as const, id, title: name }));
    return [...plugins, ...servers];
  }

  private account() {
    const { portal, member } = this.connection.status();
    if (!portal || !member || member.needsSignIn) throw new HttpError(401, 'share-sign-in-required');
    return { origin: portal.origin, actor: member.actor, key: sha256(JSON.stringify([portal.origin, member.actor])) };
  }

  private journal() {
    return this.connection.storage.read<Attempt[]>('submissions.json', maxJournalBytes) ?? [];
  }

  private save(journal: Attempt[]) {
    if (Buffer.byteLength(JSON.stringify(journal)) > maxJournalBytes) throw new HttpError(409, 'share-journal-full');
    this.connection.storage.write('submissions.json', journal);
  }

  localState() {
    const { member } = this.connection.status();
    const ready = Boolean(member && !member.needsSignIn);
    const features = this.items?.features.current() ?? { plugin: { install: false, submit: false }, mcp: { install: false, submit: false } };
    if (!ready) return { ready, sources: [], unresolved: [], features };
    const { key } = this.account();
    const unresolved = this.journal().filter((attempt) => attempt.binding === key && attempt.status === 'unknown').map(({ family }) => family);
    // A local edition (「在這台 OEP 使用」) goes out only after the owner presses Publish for its review.
    const editions = this.knowledge?.overview().filter(({ id, ready, marketplace, revision }) => ready && !marketplace &&
      id !== 'oep-synthetic-demo' && !this.portable?.localEdition?.(id, revision))
      .map(({ id, title, revision }) => ({ kind: 'bi_dataset' as const, id, title, revision })) ?? [];
    return { ready, sources: [...this.library.sharePublicationSources(), ...editions, ...this.itemSources(), ...this.packages?.sources() ?? []],
      unresolved, features, uploads: this.items?.uploads?.list() ?? [] };
  }

  async list() {
    const { actor } = this.account();
    await this.items?.features.refresh();
    return { ...this.localState(), submissions: await this.remoteSubmissions(actor) };
  }

  private async remoteSubmissions(actor: string) {
    const response = await this.connection.memberRequest(portalRoutes.submissions);
    return array(response.submissions, 5000).map((item) => submission(item, actor));
  }

  private draft(input: Record<string, unknown>) {
    const { origin, actor, key } = this.account();
    const { kind, id, change } = input;
    if (kind !== 'workflow' && kind !== 'skill' || typeof id !== 'string' || !id || id.length > 385 ||
        change !== 'patch' && change !== 'minor' && change !== 'major' ||
        input.note !== undefined && (typeof input.note !== 'string' || input.note.length > 1024)) throw invalid();
    const source = this.library.sharePublicationSource(kind, id);
    if (!source) throw new HttpError(404, 'share-source-missing');
    let asset: Identity;
    let manifest: Record<string, unknown>;
    if (source.kind === 'skill') {
      const namespace = input.namespace;
      if (typeof namespace !== 'string' || namespace.length > 128 || !slug.test(namespace) || !slug.test(source.name)) throw invalid();
      if (!source.instructions || [...source.description].length > 240) throw unsupported();
      asset = { namespace, name: source.name, version: '1.0.0' };
      manifest = skillSubmissionManifest(source);
    } else {
      try {
        manifest = record(source.manifest);
        const metadata = record(manifest.metadata);
        asset = identity(metadata.identity);
        if (assetKey(asset) !== assetKey(identityFromKey(id)) || manifest.kind !== 'workflow' ||
            !record(manifest.execution).mode || typeof record(manifest.dependencies).central_required !== 'boolean' ||
            typeof manifest.input_contract !== 'string' || typeof manifest.output_contract !== 'string') throw unsupported();
      } catch { throw unsupported(); }
    }
    const previous = record(manifest.metadata);
    const { package: _package, replacement: _replacement, deprecation_reason: _deprecation, ...metadata } = previous;
    const visibility = 'private';
    manifest = { ...manifest, metadata: { ...metadata, identity: asset, owner: { type: 'user', id: actor }, lifecycle: 'draft', visibility } };
    const note = typeof input.note === 'string' ? input.note.trim() : '';
    const payload = { kind: kind as Kind, change: change as Change, visibility, ...(note ? { note } : {}), manifest };
    const content = JSON.stringify(payload);
    if (Buffer.byteLength(content) > 180 * 1024) throw unsupported();
    // The owner's own content may name intranet hosts, private addresses and local paths (owner directive, DECISIONS
    // 2026-11-30). Keys, tokens and stored marketplace credentials are still refused.
    if (detect(content, [], { network: false }).length || this.connection.hasCredentialText(content)) {
      throw new HttpError(422, 'share-publication-sensitive');
    }
    return { key, actor, origin, asset, payload, digest: sha256(JSON.stringify([origin, content])) };
  }

  // Reading stored marketplace credentials uses DPAPI, so build the checker once per draft.
  private sensitivity() {
    const credential = this.connection.credentialCheck();
    return (text: string) => detect(text, [], { network: false }).length > 0 || credential(text);
  }

  private audience(input: Record<string, unknown>) {
    const { visibility, team } = input;
    if (visibility !== 'private' && visibility !== 'team' ||
        team !== undefined && (typeof team !== 'string' || team.length > 128 || team && !symbol.test(team))) throw invalid();
    return { visibility, ...(visibility === 'team' && team ? { team } : {}) } as { visibility: 'private' | 'team'; team?: string };
  }

  private itemInput(input: Record<string, unknown>, kind: ItemKind) {
    const { origin, actor, key } = this.account();
    if (!this.supported(kind)) throw new HttpError(422, 'share-item-unsupported');
    const { id, namespace, note } = input;
    if (typeof id !== 'string' || !id || id.length > 128 || typeof namespace !== 'string' || namespace.length > 128 || !slug.test(namespace) ||
        note !== undefined && (typeof note !== 'string' || note.length > 1024)) throw invalid();
    const text = typeof note === 'string' ? note.trim() : '';
    const sensitive = this.sensitivity();
    if (text && sensitive(text)) throw new HttpError(422, 'share-publication-sensitive');
    return { origin, actor, key, id, namespace, note: text, audience: this.audience(input), sensitive };
  }

  private draftPlugin(input: Record<string, unknown>) {
    const { origin, actor, key, id, namespace, note, audience, sensitive } = this.itemInput(input, 'plugin');
    let plugin: VerifiedPlugin;
    if (id.startsWith('installed:') && this.items?.registry) {
      try { plugin = verifyPackage(this.items.registry.packageBytes(id.slice('installed:'.length))); }
      catch (error) { pluginFailure(error); }
    } else if (id.startsWith('file:')) {
      const staged = this.stagedPackages().get(id.slice('file:'.length));
      if (!staged) throw new HttpError(404, 'share-source-missing');
      plugin = staged.plugin;
    } else throw new HttpError(404, 'share-source-missing');
    const { manifest } = plugin;
    const kind = this.applicationKind(plugin);
    const name = pluginAssetName(manifest.id);
    if (name.length > 128 || !slug.test(name)) throw unsupported();
    // Every text file in the package is checked; binary files cannot be scanned for credentials here.
    for (const bytes of plugin.payload.values()) {
      let content: string;
      try { content = textDecoder.decode(bytes); }
      catch { continue; }
      if (sensitive(content)) throw new HttpError(422, 'share-publication-sensitive');
    }
    const asset = { namespace, name, version: version(manifest.version) };
    const mediaType = kind === 'application' ? 'application/vnd.oep.app+zip' : 'application/vnd.oep.plugin+zip';
    const packageInfo = { media_type: mediaType, sha256: plugin.digest, size: plugin.bytes.length };
    const payload = { kind, namespace, name, version: asset.version, ...audience, ...(note ? { note } : {}),
      package: { ...packageInfo, content: plugin.bytes.toString('base64') } };
    const digest = sha256(JSON.stringify([origin, actor, { ...payload, package: packageInfo }]));
    const summary = { pluginId: manifest.id, name: manifest.name, version: manifest.version, publisher: manifest.publisher,
      oepCompatibility: manifest.oepCompatibility, permissions: manifest.permissions, files: manifest.files.length,
      size: plugin.bytes.length, sha256: plugin.digest };
    return { key, actor, origin, asset, payload, digest, summary };
  }

  private draftMcp(input: Record<string, unknown>) {
    const { origin, actor, key, id, namespace, note, audience, sensitive } = this.itemInput(input, 'mcp');
    const { change, tools, effect, sideEffects } = input;
    if (change !== 'patch' && change !== 'minor' && change !== 'major' || typeof tools !== 'string' || tools.length > 8000 ||
        !toolEffects.includes(effect as ToolEffect) || typeof sideEffects !== 'string' || !sideEffects.trim() ||
        sideEffects.length > 500) throw invalid();
    const names = toolNames(tools);
    const server = this.items!.mcpServers().find((entry) => entry.id === id);
    if (!server) throw new HttpError(404, 'share-source-missing');
    let descriptor: ReturnType<typeof describeServer>;
    try { descriptor = describeServer(server, { tools: names, effect: effect as ToolEffect, sideEffects: sideEffects.trim(), note }); }
    catch { throw new HttpError(422, 'share-mcp-not-publishable'); }
    const base = server.name.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64)
      .replace(/-+$/, '');
    const asset = { namespace, name: base || 'mcp-' + id.slice(0, 8), version: '1.0.0' };
    const manifest = { ...descriptor, metadata: { identity: asset, owner: { type: 'user', id: actor }, lifecycle: 'draft',
      visibility: audience.visibility } };
    const payload = { kind: 'mcp' as const, change: change as Change, ...audience, ...(note ? { note } : {}), manifest };
    const content = JSON.stringify(payload);
    if (Buffer.byteLength(content) > 60 * 1024) throw unsupported();
    if (sensitive(content) || /(?:[a-z]:\\\\|\\\\\\\\)[^"\s]/i.test(content)) throw new HttpError(422, 'share-publication-sensitive');
    return { key, actor, origin, asset, payload, digest: sha256(JSON.stringify([origin, content])) };
  }

  private draftDataset(input: Record<string, unknown>, exportedAt: string) {
    const { origin, key, actor } = this.account();
    const { namespace, team, note } = input;
    const { vault, revision } = editionInput({ vault: input.id, revision: input.revision });
    if (!this.knowledge || !this.portable || typeof namespace !== 'string' || !slug.test(namespace) || namespace.length > 128 ||
        team !== undefined && (typeof team !== 'string' || team && !symbol.test(team)) ||
        note !== undefined && (typeof note !== 'string' || [...note].length > 500)) throw invalid();
    const domains = this.portable.domains(vault);
    let edition: ReturnType<KnowledgeStore['portableEdition']>;
    try { edition = this.knowledge.portableEdition(vault, revision, domains); }
    catch (error) { portableFailure(error); }
    if (this.portable.localEdition?.(vault, revision)) throw invalid();
    if (input.visibility !== 'team') throw new HttpError(422, 'share-knowledge-private-unavailable');
    const credential = this.connection.credentialCheck();
    let bytes: Buffer;
    try {
      bytes = this.knowledge.exportPortable(vault, revision, { domains, exportedAt,
        secret: (value) => this.portable!.secret(value) || credential(value) });
    } catch (error) { portableFailure(error); }
    const { asset, artifact, edition: decoded, digest: contentDigest } = datasetArtifact(bytes, namespace);
    const title = edition.snapshot.vault.title;
    const description = typeof note === 'string' && note.trim() || [...title].slice(0, 500).join('');
    if (detect(description).length || this.portable.secret(description) || credential(description)) {
      throw new HttpError(422, 'share-publication-sensitive');
    }
    const payload = { namespace, name: asset.name, base_version: null, readers: 'team', note: description,
      ...(team && { team }), snapshot: artifact.toString('base64') };
    const digest = sha256(JSON.stringify([origin, actor, payload]));
    return { key, actor, origin, asset, payload, digest, contentDigest, exportedAt,
      summary: { title, revision, classification: decoded.manifest.classification, cards: decoded.snapshot.cards.length,
        excerpts: decoded.snapshot.passages.length, size: artifact.length } };
  }

  /** A package file chosen in 送審, written to disk by the HTTP route; the kind comes from its content. */
  async stageFile(file: string, fileName: string, owner: string, signal?: AbortSignal) {
    this.account();
    if (!this.packages) throw new HttpError(422, 'share-item-unsupported');
    const staged = await this.packages.stageFile(file, fileName, owner, signal);
    return { ...this.localState(), staged };
  }

  /** 「連同程式和資料一起分享」 on an MCP server: packs it with its folder and stages the plugin for the publish form. */
  async stageBundle(input: Record<string, unknown>, owner: string, signal?: AbortSignal) {
    this.account();
    if (!this.packages) throw new HttpError(422, 'share-item-unsupported');
    const { staged, bundle } = await this.packages.stageBundle(input, owner, signal);
    return { ...this.localState(), staged, bundle };
  }

  private packageRoute(input: Record<string, unknown>) {
    return isPackageKind(input.kind) || input.kind === 'plugin' && Boolean(this.packages?.supports('application'));
  }

  /** The summary and digest the person confirms for a package (contract v2 §6.1); the package stays staged. */
  private async previewPackage(input: Record<string, unknown>, owner: string) {
    const { origin, actor } = this.account();
    const kind = input.kind as string;
    if (!this.packages || !this.packages.supports(kind === 'plugin' ? 'application' : kind as 'agent_plugin' | 'skill_package')) {
      throw new HttpError(422, 'share-item-unsupported');
    }
    if (typeof input.id !== 'string' || !input.id || input.id.length > 200) throw invalid();
    const token = await this.packages.resolve(kind, input.id, owner);
    const entry = this.packages.stagedEntry(token, owner);
    const draft = this.packages.draft(entry, input, this.sensitivity());
    let nextVersion = entry.version;
    if (draft.change) {
      try {
        const guessed = await this.connection.memberRequest(portalRoutes.nextVersion, { namespace: draft.namespace, name: draft.name,
          change: draft.change });
        if (guessed.namespace === draft.namespace && guessed.name === draft.name) nextVersion = version(guessed.version);
      } catch { /* The Marketplace assigns the version at submission; the preview then shows no number. */ }
    }
    const digest = sha256(JSON.stringify([origin, actor, token, entry.sha256, draft]));
    return { origin, asset: { namespace: draft.namespace, name: draft.name, ...(entry.version && { version: entry.version }) },
      payload: { ...entry.summary, kind: entry.kind, fileName: entry.fileName, size: entry.size, sha256: entry.sha256,
        ...(entry.contentDigest && { contentDigest: entry.contentDigest }) },
      digest, nextVersion, visibility: draft.visibility, staged: token,
      review: entry.kind === 'skill_package' ? undefined : 'administrator' };
  }

  /** Hands the confirmed package to the upload manager; progress and the review state follow in `uploads`. */
  private submitPackage(input: Record<string, unknown>, owner: string) {
    const { origin, actor } = this.account();
    if (!this.packages || typeof input.staged !== 'string') throw invalid();
    const entry = this.packages.stagedEntry(input.staged, owner);
    const draft = this.packages.draft(entry, input, this.sensitivity());
    if (input.digest !== sha256(JSON.stringify([origin, actor, input.staged, entry.sha256, draft]))) {
      throw new HttpError(409, 'share-draft-changed');
    }
    const upload = this.packages.start(input.staged, entry, draft);
    return { ...this.localState(), upload };
  }

  /** 停止提供: the Marketplace stops new installs of a published version; installed copies stay (contract v2 §6.3). */
  async deprecate(input: Record<string, unknown>) {
    this.account();
    const { asset, reason, confirmed } = input;
    if (confirmed !== true || typeof reason !== 'string' || !reason.trim() || reason.length > 500) throw invalid();
    let target: Identity;
    try { target = identity(asset); } catch { throw invalid(); }
    const text = reason.trim();
    if (this.sensitivity()(text)) throw new HttpError(422, 'share-publication-sensitive');
    await this.connection.memberRequest(portalRoutes.deprecate, { ...target, reason: text });
    return this.list();
  }

  async preview(input: Record<string, unknown>, owner = '') {
    if (this.packageRoute(input)) return this.previewPackage(input, owner);
    if (input.kind === 'bi_dataset') {
      const { origin, asset, digest, summary, exportedAt } = this.draftDataset(input, new Date().toISOString());
      return { origin, asset, payload: summary, digest, nextVersion: asset.version, visibility: 'team', exportedAt };
    }
    if (input.kind === 'plugin') {
      const { origin, asset, digest, summary, payload } = this.draftPlugin(input);
      return { origin, asset, payload: summary, digest, nextVersion: asset.version, visibility: payload.visibility };
    }
    const { key: _key, actor: _actor, origin, asset, payload, digest } = input.kind === 'mcp' ? this.draftMcp(input) : this.draft(input);
    const { namespace, name } = asset;
    const guessed = await this.connection.memberRequest(portalRoutes.nextVersion, { namespace, name, change: payload.change });
    if (guessed.namespace !== namespace || guessed.name !== name) throw invalidReply();
    return { origin, asset, payload, digest, nextVersion: version(guessed.version), visibility: payload.visibility };
  }

  async submit(input: Record<string, unknown>, owner = '') {
    if (input.confirmed !== true || input.authorized !== true) throw invalid();
    if (this.packageRoute(input)) return this.submitPackage(input, owner);
    if (input.kind === 'bi_dataset') return this.submitDataset(input);
    const { key, actor, asset, payload, digest } = input.kind === 'plugin' ? this.draftPlugin(input)
      : input.kind === 'mcp' ? this.draftMcp(input) : this.draft(input);
    if (input.digest !== digest) throw new HttpError(409, 'share-draft-changed');
    const journal = this.journal();
    const family = familyOf(asset);
    if (journal.some((attempt) => attempt.binding === key && attempt.family === family && attempt.status === 'unknown')) throw uncertain();
    const prior = journal.find((attempt) => attempt.binding === key && attempt.digest === digest);
    if (prior?.receipt) return prior.receipt;
    const baseline = (await this.remoteSubmissions(actor)).filter((item) => familyOf(item.asset) === family).map(({ id }) => id);
    const attempt: Attempt = { binding: key, family, digest, kind: payload.kind, baseline, status: 'unknown' };
    journal.push(attempt);
    this.save(journal);
    try {
      const packaged = payload.kind === 'plugin' || payload.kind === 'application';
      const result = await this.connection.memberRequest(packaged ? portalRoutes.submitPackage : portalRoutes.submit, payload);
      const receipt = submission(result.submission, actor);
      const hash = text(record(result.submission).sha256, 64);
      if (receipt.kind !== payload.kind || receipt.asset.namespace !== asset.namespace || receipt.asset.name !== asset.name ||
          receipt.status !== 'pending' || !/^[a-f0-9]{64}$/.test(hash) ||
          // A package is published byte for byte, so the receipt must name the exact package and version.
          'package' in payload && (hash !== payload.package.sha256 || receipt.asset.version !== asset.version)) throw invalidReply();
      this.save([...journal.slice(0, -1), { ...attempt, status: 'received', receipt }]);
      return receipt;
    } catch (error) {
      if (error instanceof HttpError && (error.status < 500 ||
          error.detail.code === 'share-certificate-changed' || error.detail.code === 'share-certificate-untrusted')) {
        this.save(journal.slice(0, -1));
        throw error;
      }
      throw uncertain();
    }
  }

  private async submitDataset(input: Record<string, unknown>) {
    const { exportedAt } = input;
    // classificationConfirmed is accepted from older pages and ignored: the label no longer gates a submission.
    if (input.classificationConfirmed !== undefined && typeof input.classificationConfirmed !== 'boolean' || typeof exportedAt !== 'string' ||
        !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(exportedAt) || !Number.isFinite(Date.parse(exportedAt))) throw invalid();
    const { key, actor, asset, digest, contentDigest } = this.draftDataset(input, exportedAt);
    if (input.digest !== digest) throw new HttpError(409, 'share-draft-changed');
    const journal = this.journal();
    const family = familyOf(asset);
    if (journal.some(attempt => attempt.binding === key && attempt.family === family && attempt.status === 'unknown')) throw uncertain();
    const existing = (await this.remoteSubmissions(actor)).filter(item => familyOf(item.asset) === family);
    const prior = existing.find(({ status }) => status === 'pending' || status === 'approved');
    if (prior) return prior;
    const { namespace, name } = asset;
    const { datasets } = await this.connection.memberRequest(portalRoutes.datasetStatus, { names: [{ namespace, name }] });
    const found = array(datasets, 1).map(record)[0];
    if (found?.namespace !== namespace || found?.name !== name || typeof found.entitled !== 'boolean') throw invalidReply();
    if (found.latest_version != null) throw new HttpError(409, 'share-knowledge-already-published');
    const current = this.draftDataset(input, exportedAt);
    if (current.digest !== digest) throw new HttpError(409, 'share-draft-changed');
    const attempt: Attempt = { binding: key, family, digest, kind: 'bi_dataset', baseline: existing.map(({ id }) => id), status: 'unknown' };
    this.save([...journal, attempt]);
    try {
      const result = await this.connection.memberRequest(portalRoutes.datasetPublish, current.payload);
      const id = text(result.submission_id, 128);
      if (!symbol.test(id) || result.status !== 'pending_review' || assetKey(identity(result.asset)) !== assetKey(asset) ||
          result.digest !== contentDigest || !/^[a-f0-9]{64}$/.test(text(result.sha256, 64)) ||
          typeof result.size !== 'number' || !Number.isSafeInteger(result.size) || result.size <= 0) throw invalidReply();
      const receipt: Submission = { id, kind: 'bi_dataset', asset, status: 'pending', submittedAt: new Date().toISOString() };
      this.save([...journal, { ...attempt, status: 'received', receipt }]);
      return receipt;
    } catch (error) {
      if (error instanceof HttpError && (error.status < 500 ||
          error.detail.code === 'share-certificate-changed' || error.detail.code === 'share-certificate-untrusted')) {
        this.save(journal);
        throw error;
      }
      throw uncertain();
    }
  }

  async reconcile(input: Record<string, unknown>) {
    if (input.confirmed !== true || typeof input.family !== 'string' ||
        typeof input.id !== 'string' || input.id && !symbol.test(input.id)) throw invalid();
    const { actor, key } = this.account();
    const journal = this.journal();
    const attempt = journal.find((item) => item.binding === key && item.family === input.family && item.status === 'unknown');
    if (!attempt) throw new HttpError(404, 'share-platform-refused');
    const submissions = await this.remoteSubmissions(actor);
    const candidates = submissions.filter((item) => item.kind === attempt.kind && familyOf(item.asset) === attempt.family &&
      !attempt.baseline.includes(item.id));
    const receipt = candidates.find((item) => item.id === input.id);
    if (input.id ? !receipt : candidates.length > 0) throw uncertain();
    this.save(journal.flatMap((item) => item !== attempt ? [item] : receipt ? [{ ...item, status: 'received', receipt }] : []));
    return { ...this.localState(), submissions };
  }

  async withdraw(id: unknown) {
    const { actor } = this.account();
    if (typeof id !== 'string' || !symbol.test(id)) throw invalid();
    const reply = await this.connection.memberRequest(portalRoutes.withdraw, { submission_id: id });
    const receipt = submission(reply.submission, actor);
    if (receipt.id !== id || receipt.status !== 'withdrawn') throw invalidReply();
    return receipt;
  }
}
