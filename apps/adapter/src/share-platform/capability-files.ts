// Offline capability files (owner request 2026-12-11). A file is exactly the package the Marketplace carries for its
// kind (package-formats.ts, MARKETPLACE_PACKAGES_V2_CONTRACT.md §2), so a colleague can share by USB or mail. Importing
// a file uses each kind's existing local path: Skill install, unapproved Workflow draft, disabled MCP server, Application
// preview and consent. Nothing here trusts the file: every reader validates it as the Marketplace install would.
import { randomUUID } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { delimiter, join, win32 } from 'node:path';
import { detect } from '../../../../scripts/phase0/secret-scan.mjs';
import { HttpError } from '../http/errors.ts';
import type { CustomMcp } from '../runs/custom-mcp.ts';
import type { CapabilityLibrary } from '../runs/capability-library.ts';
import { describeServer, summary, toolNames, toolEffects } from './mcp-descriptor.ts';
import type { McpDescriptor, ToolEffect } from './mcp-descriptor.ts';
import { detectPackageKind, maxPackageBytes, packageFileName, readMcpPackage, sha256, writeMcpPackage, writeSkillPackage,
  writeWorkflowPackage, wrongKind } from './package-formats.ts';

export type ExportedFile = { name: string; data: Buffer; sha256: string };
const exported = (name: string, data: Buffer): ExportedFile => ({ name, data, sha256: sha256(data) });

// --- Skills -----------------------------------------------------------------------------------------------------------

/** A Skill as a Skill package: its folder as a reproducible `<name>.zip`, the file 從 ZIP 安裝 and the Marketplace read. */
export function exportSkill(library: CapabilityLibrary, name: string): ExportedFile {
  const skill = library.exportableSkill(name);
  if (skill.bundled) throw new HttpError(409, 'capability-file-bundled');
  return exported(packageFileName('skill_package', skill.name), writeSkillPackage(skill.name, skill.files));
}

// --- Workflows --------------------------------------------------------------------------------------------------------

/**
 * A Workflow as a `.oepflow.json` package. Saved settings, approvals, grants and run history live in other tables and
 * never leave this computer.
 */
export function exportWorkflow(library: CapabilityLibrary, id: string): ExportedFile {
  const workflow = library.workflow(id);
  if (!workflow) throw new HttpError(404, 'workflow-unavailable');
  const [family, version] = workflow.id.split('@');
  return exported(packageFileName('workflow', family.split('/').at(-1)!, version),
    writeWorkflowPackage(workflow.definition as Record<string, unknown>));
}

// --- MCP servers ------------------------------------------------------------------------------------------------------

export type McpExportInput = { tools?: unknown; effect?: unknown; sideEffects?: unknown; note?: unknown };

/** An MCP server as an oep.mcp/v1 descriptor: how to start it and which secrets it needs, never their values or folders. */
export function exportMcp(server: CustomMcp | undefined, input: McpExportInput): ExportedFile {
  if (!server) throw new HttpError(404, 'share-source-missing');
  if (server.plugin) throw new HttpError(409, 'capability-file-plugin-mcp', { plugin: server.plugin.name });
  const { effect, sideEffects, note } = input;
  if (!toolEffects.includes(effect as ToolEffect) || typeof sideEffects !== 'string' || !sideEffects.trim() || sideEffects.length > 500 ||
      note !== undefined && (typeof note !== 'string' || note.length > 1024)) throw new HttpError(400, 'share-invalid-input');
  const tools = toolNames(input.tools);
  let descriptor: McpDescriptor;
  try {
    descriptor = describeServer(server, { tools, effect: effect as ToolEffect, sideEffects: sideEffects.trim(),
      ...(typeof note === 'string' && note.trim() && { note: note.trim() }) });
  } catch { throw new HttpError(422, 'share-mcp-not-publishable'); }
  const data = writeMcpPackage(descriptor);
  // The same checks a Marketplace submission makes: no credential-looking text and no folder of this computer.
  if (detect(data.toString()).length || /(?:[a-z]:\\\\|\\\\\\\\)[^"\s]/i.test(data.toString())) {
    throw new HttpError(422, 'share-publication-sensitive');
  }
  return exported(packageFileName('mcp', server.name), data);
}

/** Where a program named in a descriptor is on this computer's PATH, if anywhere. Only looks; never runs it. */
export function findProgram(program: string, path = process.env.PATH ?? '') {
  for (const folder of path.split(delimiter)) {
    const trimmed = folder.trim().replace(/^"(.*)"$/, '$1');
    // Local drive folders only: a UNC or drive-relative PATH entry would probe a share and give a path install refuses.
    if (!trimmed || !/^[a-z]:[\\/]/i.test(trimmed)) continue;
    const candidate = join(trimmed, program);
    try { if (existsSync(candidate) && statSync(candidate).isFile()) return candidate; } catch { /* Unreadable folder. */ }
  }
}

type PendingMcp = { owner: string; descriptor: McpDescriptor; expires: number };
const consentLifetime = 5 * 60_000;

/**
 * 從檔案匯入 for MCP: the descriptor is shown in the same consent dialog as a Marketplace MCP install, then created
 * through ShareItems' definition builder (the MCP settings validators): disabled, untrusted, secrets entered afterwards.
 */
export class McpFileImports {
  private readonly pending = new Map<string, PendingMcp>();

  preview(bytes: Uint8Array, owner: string) {
    if (bytes.length > maxPackageBytes.mcp) {
      const found = detectPackageKind(bytes);
      throw found && found !== 'mcp' ? wrongKind(found) : new HttpError(413, 'capability-file-too-large');
    }
    // The descriptor rules are the Marketplace's (v1 §3.4), including the refusal of any secret value.
    let descriptor: McpDescriptor;
    try { descriptor = readMcpPackage(bytes); }
    catch (error) {
      if (error instanceof HttpError && error.detail.code.startsWith('capability-file-is-')) throw error;
      throw new HttpError(422, 'capability-file-invalid');
    }
    const now = Date.now();
    for (const [token, entry] of this.pending) if (entry.expires <= now) this.pending.delete(token);
    if (this.pending.size >= 8) this.pending.delete(this.pending.keys().next().value!);
    const token = randomUUID();
    this.pending.set(token, { owner, descriptor, expires: now + consentLifetime });
    const found = descriptor.transport === 'stdio' ? findProgram(descriptor.command!.program) : undefined;
    return { consent: { kind: 'mcp' as const, token, descriptor: summary(descriptor), file: true,
      ...(descriptor.transport === 'stdio' && { programPath: found ?? null }) } };
  }

  take(token: unknown, owner: string) {
    const entry = typeof token === 'string' ? this.pending.get(token) : undefined;
    if (!entry || entry.owner !== owner || entry.expires <= Date.now()) {
      if (typeof token === 'string') this.pending.delete(token);
      throw new HttpError(409, 'share-consent-expired');
    }
    return { descriptor: entry.descriptor, done: () => this.pending.delete(token as string) };
  }
}

/** The program a person picked for a stdio descriptor must exist here: OEP never brings one with an MCP file. */
export function requireProgram(descriptor: McpDescriptor, executable: unknown) {
  if (descriptor.transport !== 'stdio') return;
  const program = descriptor.command!.program;
  if (typeof executable !== 'string' || win32.basename(executable).toLowerCase() !== program.toLowerCase()) {
    throw new HttpError(400, 'share-mcp-program');
  }
  // Only a local drive path is checked: a UNC path would make statSync reach out over SMB, and the install refuses it anyway.
  if (!/^[a-z]:[\\/]/i.test(executable)) throw new HttpError(400, 'mcp-executable-path');
  let file = false;
  try { file = statSync(executable).isFile(); } catch { /* Missing or unreadable. */ }
  if (!file) throw new HttpError(400, 'capability-file-mcp-program-missing', { program });
}

// --- Applications -----------------------------------------------------------------------------------------------------

/** An installed Application as the exact package bytes it was installed from (re-verified); the digest stays the same. */
export function applicationFile(id: string, version: string, format: string, bytes: Buffer): ExportedFile {
  return exported(packageFileName('application', id, version, format), bytes);
}
