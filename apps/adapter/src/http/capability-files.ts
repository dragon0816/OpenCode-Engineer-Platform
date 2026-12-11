// /api/capabilities/files/*: 匯出成檔案 for Skills, Workflows, MCP servers and Applications, and 從檔案匯入 for MCP.
// Skill and Workflow imports use their existing routes (skills/file, workflows/import); Applications use
// /api/applications/preview and install; agent plugins use /api/agent-plugins (ZIP install and 匯出).
import type { IncomingMessage } from 'node:http';
import { header } from './auth.ts';
import { HttpError } from './errors.ts';
import type { PluginRegistry } from '../plugins/registry.ts';
import { pluginErrors } from '../plugins/http.ts';
import { PluginError } from '../plugins/zip.ts';
import type { WebStore } from '../runs/web-store.ts';
import { applicationFile, exportMcp, exportSkill, exportWorkflow, McpFileImports, requireProgram }
  from '../share-platform/capability-files.ts';
import type { ExportedFile } from '../share-platform/capability-files.ts';
import { mcpDefinition } from '../share-platform/items.ts';

export const capabilityFilesRoute = '/api/capabilities/files';
const invalid = () => new HttpError(400, 'share-invalid-input');
/** Read up to 1 MiB so a file of another kind can still be named; the MCP reader then applies its 64 KiB limit. */
const readLimit = 1024 * 1024;

async function fileUpload(request: IncomingMessage) {
  if (header(request, 'content-type') !== 'application/octet-stream' || header(request, 'content-encoding')) {
    throw new HttpError(415, 'capability-file-invalid');
  }
  const length = Number(header(request, 'content-length'));
  if (!Number.isSafeInteger(length) || length < 1) throw new HttpError(400, 'capability-file-invalid');
  if (length > readLimit) throw new HttpError(413, 'capability-file-too-large');
  const bytes = Buffer.alloc(length);
  let offset = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    if (offset + chunk.length > length) throw new HttpError(413, 'capability-file-too-large');
    offset += chunk.copy(bytes, offset);
  }
  if (offset !== length) throw new HttpError(400, 'capability-file-invalid');
  return bytes;
}

function only(input: Record<string, unknown>, keys: readonly string[]) {
  if (Object.keys(input).some((key) => !keys.includes(key))) throw invalid();
}

function name(value: unknown, max: number) {
  if (typeof value !== 'string' || !value || value.length > max) throw invalid();
  return value;
}

export type CapabilityFiles = (path: string, request: IncomingMessage, body: () => Promise<Record<string, unknown>>,
  owner: string) => Promise<{ download: ExportedFile } | Record<string, unknown>>;

export function capabilityFiles(store: WebStore, registry: PluginRegistry | undefined, workflowsEnabled: () => boolean): CapabilityFiles {
  const library = store.capabilityLibrary();
  const imports = new McpFileImports();
  return async (path, request, body, owner) => {
    if (request.method !== 'POST') throw new HttpError(404, 'route-not-found');
    const [kind, action, ...rest] = path.slice(capabilityFilesRoute.length + 1).split('/');
    if (rest.length) throw new HttpError(404, 'route-not-found');
    if (kind === 'skill' && action === 'export') {
      const input = await body();
      only(input, ['name']);
      return { download: exportSkill(library, name(input.name, 64)) };
    }
    if (kind === 'workflow' && action === 'export') {
      if (!workflowsEnabled()) throw new HttpError(404, 'route-not-found');
      const input = await body();
      only(input, ['id']);
      return { download: exportWorkflow(library, name(input.id, 385)) };
    }
    if (kind === 'mcp' && action === 'export') {
      const input = await body();
      only(input, ['id', 'tools', 'effect', 'sideEffects', 'note']);
      const id = name(input.id, 32);
      return { download: exportMcp(store.customMcpServers().find((server) => server.id === id), input) };
    }
    if (kind === 'mcp' && action === 'preview') return imports.preview(await fileUpload(request), owner);
    if (kind === 'mcp' && action === 'install') {
      const input = await body();
      only(input, ['token', 'executable', 'cwd']);
      const pending = imports.take(input.token, owner);
      const { descriptor } = pending;
      requireProgram(descriptor, input.executable);
      const definition = mcpDefinition(descriptor, input);
      try { store.saveCustomMcp(definition); }
      catch { throw new HttpError(409, 'share-mcp-limit'); }
      pending.done();
      return { server: { id: definition.id, name: definition.name, transport: definition.transport,
        environment: definition.environment.map(({ name }) => name) } };
    }
    if (kind === 'application' && action === 'export') {
      if (!registry) throw new HttpError(404, 'route-not-found');
      const input = await body();
      only(input, ['id']);
      try {
        const stored = registry.packageFile(name(input.id, 128));
        return { download: applicationFile(stored.id, stored.version, stored.format, stored.bytes) };
      } catch (error) {
        if (error instanceof PluginError && Object.hasOwn(pluginErrors, error.code)) throw new HttpError(...pluginErrors[error.code]);
        throw error;
      }
    }
    throw new HttpError(404, 'route-not-found');
  };
}
