import { createHash } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { basename } from 'node:path';
import { assetKey, type CatalogItem } from '../share-platform/catalog.ts';
import { readSkillFolder, readSkillZip, readWorkflow, skillZipLimit } from '../runs/capability-library.ts';
import { archiveLimit } from '../plugins/zip.ts';
import { descriptorLimit } from '../share-platform/mcp-descriptor.ts';
import { portableLimit } from '../../../../packages/knowledge/src/portable.ts';
import { approvedHttps, ProposalFault, type ProposalAction, type ProposalPlan, type ProposalSource } from '../runs/chat-proposals.ts';
import { objectRecord } from '../opencode/tool-transport.ts';
import { requestPinned } from '../opencode/web-read.ts';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { formatMcpConfig, serverSnippet, splitMcpImport } from '../../../web/src/mcp-config.js';

const formats = {
  skill: { extension: /\.zip$/i, limit: skillZipLimit, route: '/api/capabilities/skills/zip' },
  application: { extension: /\.oep(?:app|plugin)$/i, limit: archiveLimit, route: '/api/applications/install' },
  workflow: { extension: /\.(?:json|ya?ml)$/i, limit: 1024 * 1024, route: '/api/capabilities/workflows/import' },
  knowledge: { extension: /\.oepkb$/i, limit: portableLimit, route: '/api/capabilities/knowledge/portable' },
  mcp: { extension: /\.json$/i, limit: descriptorLimit, route: '/api/settings/mcp/custom' },
};
type InstallAction = Exclude<ProposalAction, 'project'>;
type Artifact = NonNullable<ProposalPlan['artifact']>;
const invalid = () => new ProposalFault('unsupported_source');
const sha = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');

export function proposalArtifact(action: ProposalAction, name: string, bytes: Buffer): Artifact {
  if (action === 'project') throw invalid();
  const format = formats[action];
  if (!format.extension.test(name) || !name || name.length > 255 || /[\\/:\p{Cc}]/u.test(name)) throw invalid();
  if (!bytes.length || bytes.length > format.limit) throw new ProposalFault('item_too_large');
  return { name, bytes, digest: sha(bytes) };
}

export async function fetchProposalFile(action: ProposalAction, source: string, signal: AbortSignal): Promise<Artifact> {
  if (action === 'project') throw invalid();
  const { limit } = formats[action];
  const initial = approvedHttps(source);
  if (!initial) throw invalid();
  const active = AbortSignal.any([signal, AbortSignal.timeout(25_000)]);
  let url = initial;
  for (let hop = 0; hop <= 3; hop++) {
    // Intranet sources are fine since the owner directive of 2026-11-30: the operating system resolves the host, and the
    // download starts only after the owner's click on the card.
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const matches = isIP(host) ? [host] : (await lookup(host, { all: true }).catch(() => [])).map(entry => entry.address);
    active.throwIfAborted();
    if (!matches.length) throw new ProposalFault('source_offline');
    const response = await requestPinned(url, matches[0], active);
    try {
      if ([301, 302, 303, 307, 308].includes(response.statusCode ?? 0)) {
        const redirect = response.headers.location && URL.parse(response.headers.location, url);
        const next = redirect && approvedHttps(redirect.href);
        if (!next || next.origin !== initial.origin) throw new ProposalFault('source_trust_failed');
        url = next;
        continue;
      }
      if (response.statusCode !== 200 || response.headers['content-encoding'] &&
          response.headers['content-encoding'] !== 'identity') throw new ProposalFault('source_offline');
      const length = Number(response.headers['content-length']);
      if (Number.isFinite(length) && length > limit) throw new ProposalFault('item_too_large');
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of response as AsyncIterable<Buffer>) {
        size += chunk.length;
        if (size > limit) throw new ProposalFault('item_too_large');
        chunks.push(chunk);
      }
      return proposalArtifact(action, decodeURIComponent(basename(url.pathname)), Buffer.concat(chunks));
    } finally { response.destroy(); }
  }
  throw new ProposalFault('source_offline');
}

type Services = {
  folder: (ref: string) => Promise<{ path: string; current: () => Promise<boolean> }>;
  file: (ref: string) => Promise<{ name: string; bytes: Buffer; current: () => Promise<boolean> }>;
  projectPath: (name: string, url?: string) => string;
  market: (source: ProposalSource) => { binding: string; item: Omit<CatalogItem, 'artifact'> & { installable: boolean } } | undefined;
};

function folderStamp(path: string) {
  const stat = lstatSync(path, { bigint: true });
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new ProposalFault('source_gone');
  return [stat.dev, stat.ino, stat.birthtimeNs].join(':');
}

function skillStamp(path: string) {
  return sha(JSON.stringify([...readSkillFolder(path)].sort(([a], [b]) => a.localeCompare(b))
    .map(([name, bytes]) => [name, sha(bytes)])));
}

export function withProposalArtifact(action: InstallAction, plan: ProposalPlan, artifact: Artifact): ProposalPlan {
  let summary: unknown;
  if (action === 'skill') summary = [...readSkillZip(artifact.bytes).keys()];
  if (action === 'workflow') {
    const workflow = readWorkflow(artifact.bytes);
    summary = { id: workflow.id, steps: workflow.steps.map(step => step.type) };
  }
  if (action === 'mcp') {
    const text = new TextDecoder('utf8', { fatal: true }).decode(artifact.bytes);
    let parts: string[];
    try { parts = splitMcpImport(text); } catch { throw invalid(); }
    if (!parts.length) throw invalid();
    const descriptors = parts.map(part => {
      const parsed = serverSnippet(part, { discardSecrets: true });
      if (parsed.error || !parsed.definition || !parsed.definition.name) throw invalid();
      return parsed.definition;
    });
    let next: ProposalPlan | undefined;
    for (const [index, definition] of [...descriptors.entries()].reverse()) {
      const sanitized = formatMcpConfig({ ...definition, enabled: false, localService: false, appliesToProjects: [],
        timeouts: { startup: 15000, catalog: 15000, execution: 15000, ...definition.timeouts } });
      next = { ...plan, artifact, next,
        prefill: { filename: artifact.name, digest: artifact.digest, summary: sanitized, index: index + 1, total: descriptors.length },
        check: async input => input.action === 'create' && input.enabled === false && input.localService !== true &&
          input.transport === definition.transport && (definition.transport === 'remote' ? input.url === definition.url :
            JSON.stringify(input.command) === JSON.stringify(definition.command) && input.cwd === definition.cwd) &&
          (!plan.check || await plan.check(input)) };
    }
    return next!;
  }
  return { ...plan, artifact, prefill: { ...plan.prefill, filename: artifact.name, digest: artifact.digest, summary } };
}

export async function proposalPlan(action: ProposalAction, source: ProposalSource, services: Services): Promise<ProposalPlan> {
  const folder = source.folder && await services.folder(source.folder);
  if (action === 'project') {
    const name = source.name!;
    const path = folder ? folder.path : services.projectPath(name, source.url);
    const stamp = folder ? folderStamp(path) : undefined;
    return { route: '/api/agents', label: name, prefill: { name, path: folder ? path : '', expectedPath: path, url: source.url },
      async check(input) {
        const creation = objectRecord(input.projectCreation);
        const target = objectRecord(input.projectFolder);
        const repo = objectRecord(target?.repository);
        return creation?.name === name && target?.confirm === true && repo?.url === source.url &&
          (folder ? target?.path === path && await folder.current() && folderStamp(path) === stamp :
            target?.path === '' && creation.expectedPath === path && services.projectPath(name, source.url) === path);
      } };
  }
  if (source.asset) {
    const market = services.market(source);
    if (!market || !market.item.installable) throw new ProposalFault('marketplace_item_missing');
    const { item, binding } = market;
    return { route: '/api/capabilities/share/install', label: assetKey(item.asset), prefill: { market: item },
      outcome: action === 'workflow' ? 'workflow_imported_pending_approval' : undefined,
      check(input) {
        const current = services.market(source);
        const asset = objectRecord(input.asset);
        return asset?.namespace === item.asset.namespace && asset?.name === item.asset.name && asset?.version === item.asset.version &&
          input.sha256 === item.sha256 && input.confirmed === true &&
          current?.binding === binding && current?.item.sha256 === item.sha256 && current.item.installable;
      } };
  }
  if (action === 'skill' && folder) {
    const stamp = skillStamp(folder.path);
    return { route: '/api/capabilities/skills/folder', label: basename(folder.path), prefill: { folder: folder.path, digest: stamp },
      check: async input => input.folder === folder.path && await folder.current() && skillStamp(folder.path) === stamp };
  }
  if (action === 'knowledge' && (source.type === 'git' || source.type === 'git-folder')) {
    const url = source.url ?? (folder && folder.path);
    return { route: '/api/capabilities/knowledge/git/subscribe', label: url || '', prefill: { url },
      check: async input => input.url === url && (!folder || await folder.current()) };
  }
  if (action === 'mcp' && source.type === 'remote') {
    return { route: formats.mcp.route, label: source.url!, prefill: { url: source.url }, outcome: 'mcp_saved_disabled',
      check: input => input.action === 'create' && input.enabled === false && input.transport === 'remote' &&
        input.url === source.url && input.localService !== true };
  }
  const plan: ProposalPlan = { route: formats[action].route, label: source.url ?? '',
    prefill: source.url ? { download: source.url } : {},
    outcome: action === 'workflow' ? 'workflow_imported_pending_approval' : action === 'mcp' ? 'mcp_saved_disabled' : undefined };
  if (source.file) {
    const file = await services.file(source.file);
    const artifact = proposalArtifact(action, file.name, file.bytes);
    return withProposalArtifact(action, { ...plan, label: file.name, check: file.current }, artifact);
  }
  if (source.type === 'download') return plan;
  throw invalid();
}
