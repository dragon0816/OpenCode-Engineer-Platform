// Package formats shared by offline import/export and the Marketplace (MARKETPLACE_PACKAGES_V2_CONTRACT.md §2, design
// step O1). One file per kind: what a colleague exports to a USB stick is what the Marketplace accepts and serves.
// This module only names, detects, writes and reads the formats; each kind's install path stays where it was.
import { createHash } from 'node:crypto';
import { zipSync } from 'fflate';
import { centralDirectory } from '../agent-plugins/files.ts';
import { HttpError } from '../http/errors.ts';
import { strictJSON } from '../plugins/package.ts';
import { readSkillZip, readWorkflow, skillZipLimit } from '../runs/capability-library.ts';
import { descriptorLimit, readDescriptor } from './mcp-descriptor.ts';
import type { McpDescriptor } from './mcp-descriptor.ts';

/** The wire kinds of contract §2.2. */
export const packageKinds = ['skill_package', 'workflow', 'mcp', 'agent_plugin', 'application'] as const;
export type PackageKind = typeof packageKinds[number];

export const mediaTypes: Record<PackageKind, readonly string[]> = {
  skill_package: ['application/vnd.oep.skill+zip'],
  workflow: ['application/vnd.oep.workflow+json'],
  mcp: ['application/vnd.oep.mcp+json'],
  agent_plugin: ['application/vnd.oep.agent-plugin+zip'],
  application: ['application/vnd.oep.app+zip', 'application/vnd.oep.plugin+zip'],
};

export const maxPackageBytes: Record<PackageKind, number> = {
  skill_package: skillZipLimit,
  workflow: 192 * 1024,
  mcp: descriptorLimit,
  agent_plugin: 512 * 1024 * 1024,
  application: 16 * 1024 * 1024,
};

/** What each kind's file chooser accepts. The extension only filters the picker: the content decides the kind. */
export const acceptedExtensions: Record<PackageKind, readonly string[]> = {
  skill_package: ['.zip', '.skill'],
  workflow: ['.oepflow.json', '.json'],
  mcp: ['.oepmcp.json', '.json'],
  agent_plugin: ['.zip'],
  application: ['.oepapp', '.oepplugin'],
};

export const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** A default save name: `[A-Za-z0-9._-]` kept, anything else becomes `-` (contract §2.2). */
export function packageFileName(kind: PackageKind, name: string, version?: string, format?: string) {
  const safe = (text: string) => text.replace(/[^A-Za-z0-9._-]/g, '-') || 'package';
  const base = safe(name);
  const versioned = version ? base + '-' + safe(version) : base;
  switch (kind) {
    case 'skill_package': return base + '.zip';
    case 'workflow': return versioned + '.oepflow.json';
    case 'mcp': return base + '.oepmcp.json';
    case 'agent_plugin': return versioned + '.zip';
    case 'application': return versioned + (format === 'oep.plugin/v1' ? '.oepplugin' : '.oepapp');
  }
}

/**
 * Canonical JSON (contract §2.1): UTF-8 without BOM, `\n` line ends, two-space indentation, a final newline. Keys named
 * in `order` come first in that order, the rest keep their order; nested objects keep theirs.
 */
export function canonicalJSON(value: Record<string, unknown>, order: readonly string[] = []) {
  const ordered: Record<string, unknown> = {};
  for (const key of order) if (Object.hasOwn(value, key) && value[key] !== undefined) ordered[key] = value[key];
  for (const [key, item] of Object.entries(value)) if (!Object.hasOwn(ordered, key) && item !== undefined) ordered[key] = item;
  return Buffer.from(JSON.stringify(ordered, null, 2) + '\n', 'utf8');
}

/**
 * A reproducible ZIP (contract §2.1): every entry under one `<root>/` folder, sorted by path, fixed time 1980-01-01
 * 00:00, deflate, no directory entries, comments or extra fields. Same files in, same bytes out.
 * TODO(O0): use the plugin export writer of agent-plugins/files.ts once t3/stream-large-mcp-plugin-export is merged.
 */
export function reproducibleZip(root: string, files: ReadonlyMap<string, Uint8Array>) {
  const time = new Date(1980, 0, 1, 0, 0, 0);
  const entries = [...files].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([path, data]) => [root + '/' + path, [data, { mtime: time, level: 6 }]] as const);
  return Buffer.from(zipSync(Object.fromEntries(entries) as never));
}

/** Content digest of a ZIP package (contract §2.1): SHA-256 over the sorted `"<sha256>  <path>\n"` lines. */
export function contentDigest(files: ReadonlyMap<string, Uint8Array>) {
  return sha256(Buffer.from([...files].map(([path, data]) => [path, sha256(data)] as const)
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([path, hash]) => `${hash}  ${path}\n`).join('')));
}

/**
 * The entry names, read from the central directory without inflating anything. ZIP64 is refused, so a crafted end record
 * cannot declare billions of entries: the walk stops at the 16-bit count or the end of the file, whichever comes first.
 */
const zipNames = (bytes: Uint8Array) => centralDirectory(bytes).map(({ name }) => name);

/** An OEP knowledge card file: not a package kind, but recognised so the message can say where it belongs. */
export type DetectedKind = PackageKind | 'knowledge';

/**
 * Which kind a file holds, from its content only (contract §2.1: the extension may be wrong). Undefined when it is no
 * kind. Detection only routes and explains; every import still validates the whole file.
 */
export function detectPackageKind(bytes: Uint8Array): DetectedKind | undefined {
  if (bytes.length >= 8 && Buffer.from(bytes.subarray(0, 8)).toString('latin1') === 'OEPKB/1\n') return 'knowledge';
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b) {
    let names: string[];
    try { names = zipNames(bytes); } catch { return undefined; }
    if (names.includes('manifest.json')) return 'application';
    if (names.some(name => /^(?:[^/]+\/)?\.claude-plugin\/plugin\.json$/.test(name) || /^(?:[^/]+\/)?\.mcp\.json$/.test(name))) {
      return 'agent_plugin';
    }
    if (names.some(name => /^(?:[^/]+\/)?SKILL\.md$/.test(name))) return 'skill_package';
    return undefined;
  }
  if (bytes.length > 1024 * 1024) return undefined;
  let value: unknown;
  try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)); } catch { return undefined; }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const manifest = value as Record<string, unknown>;
  if (manifest.format === 'oep.mcp/v1') return 'mcp';
  if (manifest.kind === 'workflow' || manifest.kind === undefined && Array.isArray(manifest.steps)) return 'workflow';
  return undefined;
}

/** A file of another kind: the message names the page where it belongs. */
export const wrongKind = (found: DetectedKind) => new HttpError(422, ({ skill_package: 'capability-file-is-skill',
  workflow: 'capability-file-is-workflow', mcp: 'capability-file-is-mcp', agent_plugin: 'capability-file-is-agent-plugin',
  application: 'capability-file-is-application', knowledge: 'capability-file-is-knowledge' } as const)[found]);

/** Reads a file for one kind: a file of another kind gets a message that names it, anything else the reader's error. */
export function readAs<T>(bytes: Uint8Array, kind: PackageKind, read: () => T): T {
  try { return read(); }
  catch (error) {
    const found = detectPackageKind(bytes);
    if (found && found !== kind) throw wrongKind(found);
    throw error;
  }
}

// --- Skill (skill_package) --------------------------------------------------------------------------------------------

/** A Skill package: its files under `<name>/`, written reproducibly. */
export const writeSkillPackage = (name: string, files: ReadonlyMap<string, Uint8Array>) => reproducibleZip(name, files);

/** The Skill files of a package, under readSkillZip's limits (16 MiB, 32 MiB expanded, 300 files, no symlinks). */
export const readSkillPackage = (bytes: Uint8Array) => readAs(bytes, 'skill_package', () => readSkillZip(bytes));

// --- Workflow ---------------------------------------------------------------------------------------------------------

const workflowOrder = ['kind', 'description', 'steps', 'parameters', 'execution', 'dependencies', 'input_contract',
  'output_contract', 'metadata'] as const;

/**
 * A Workflow package (contract §2.2): the manifest without the Marketplace's package, replacement, deprecation and
 * owner fields, marked as a private draft as publishing does. Settings, approvals and runs are never in the manifest.
 */
export function writeWorkflowPackage(definition: Record<string, unknown>) {
  const previous = definition.metadata && typeof definition.metadata === 'object' && !Array.isArray(definition.metadata)
    ? definition.metadata as Record<string, unknown> : {};
  const { package: _package, replacement: _replacement, deprecation_reason: _deprecation, owner: _owner, ...metadata } = previous;
  return canonicalJSON({ ...definition, kind: 'workflow', metadata: { ...metadata, lifecycle: 'draft', visibility: 'private' } },
    workflowOrder);
}

/**
 * A Workflow file for import, validated by readWorkflow. The import route keeps its existing 1 MiB limit for files
 * made before this format; the Marketplace's 192 KiB limit applies when it is uploaded.
 */
export function readWorkflowPackage(bytes: Uint8Array) {
  if (bytes.length > 1024 * 1024) throw new HttpError(413, 'workflow-package-invalid');
  return readAs(bytes, 'workflow', () => {
    // Contract §2.2: no duplicate keys, which JSON.parse would silently resolve.
    try { strictJSON(bytes); } catch { throw new HttpError(400, 'workflow-package-invalid'); }
    return readWorkflow(bytes);
  });
}

// --- MCP --------------------------------------------------------------------------------------------------------------

const descriptorOrder = ['format', 'name', 'description', 'transport', 'command', 'url', 'env', 'tools', 'side_effects',
  'data_scope', 'timeouts'] as const;

/** An MCP package: the oep.mcp/v1 descriptor without `metadata`, which only the Marketplace sets (contract §2.2). */
export function writeMcpPackage(descriptor: McpDescriptor) {
  const { metadata: _metadata, ...file } = descriptor;
  return canonicalJSON(file, descriptorOrder);
}

/** An MCP file for import, under the Marketplace's rules: 64 KiB, strict JSON, v1 §3.4 fields and no secret value. */
export const readMcpPackage = (bytes: Uint8Array) => readAs(bytes, 'mcp', () => readDescriptor(bytes));
