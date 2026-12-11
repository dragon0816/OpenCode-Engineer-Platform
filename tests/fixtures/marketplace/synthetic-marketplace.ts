// A synthetic Marketplace that follows docs/design/MARKETPLACE_PACKAGES_V2_CONTRACT.md (features, upload sessions,
// download links with ranges, submit-package, review, deprecation) closely enough to test OEP's client against the
// contract text, plus knobs that inject the faults the client must survive. Synthetic names, local TLS, no secrets.
import { createHash, randomBytes, randomUUID, X509Certificate } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:https';
import type { IncomingMessage, RequestListener, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { contentDigest } from '../../../apps/adapter/src/share-platform/package-formats.ts';
import { bridgeRoutes, certificateFingerprint, portalRoutes } from '../../../apps/adapter/src/share-platform/transport.ts';
import { syntheticMcpCertificate } from '../mcp/tls.ts';

type Identity = { namespace: string; name: string; version: string };
type Upload = {
  upload_id: string; member: string; kind: string; media_type: string; size: number; sha256: string; file_name: string;
  chunk_bytes: number; chunk_count: number; chunks: Map<number, Buffer>; state: 'open' | 'verifying' | 'ready' | 'rejected' |
  'submitted' | 'aborted'; polls: number; content_digest?: string; inspection?: Record<string, unknown>;
  error?: { code: string; detail: Record<string, unknown> }; bytes?: Buffer; expires_at: string;
};
export type Submission = {
  submission_id: string; submitter: string; kind: string; status: 'pending' | 'approved' | 'rejected' | 'withdrawn';
  identity: Identity; submitted_at: string; sha256: string; size?: number; content_digest?: string; reason?: string;
  visibility: string; owner: { type: string; id: string }; bytes: Buffer; media_type?: string;
  declaration?: { side_effects: string; data_scope: string } | null; inspection?: Record<string, unknown>;
};
type Published = { kind: string; identity: Identity; bytes: Buffer; media_type?: string; content_digest?: string;
  declaration?: Submission['declaration']; inspection?: Record<string, unknown>; deprecated?: boolean; reviewed_at: string };
export type ChunkFault = 'digest' | 'reset' | 'server-error';

export const actor = 'synthetic-member';
export const team = 'synthetic-team';
const downloadOnly = new Set(['mcp', 'application', 'plugin', 'agent_plugin', 'skill_package']);
const sha256 = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const future = (ms = 3_600_000) => new Date(Date.now() + ms).toISOString();
const hex = (bytes: number) => randomBytes(bytes).toString('hex');
const key = (identity: { name: string; version: string }) => identity.name + '@' + identity.version;

/** The v2 feature answer of the contract (§3), with OEP's smallest allowed chunk so tests send several chunks. */
export function v2Features(chunkBytes = 1024 * 1024) {
  return { schema_version: '1', item_types: [
    { kind: 'agent_plugin', install: true, submit: true, max_artifact_bytes: 536870912,
      media_types: ['application/vnd.oep.agent-plugin+zip'], review: 'administrator' },
    { kind: 'application', install: true, submit: true, max_artifact_bytes: 16777216,
      media_types: ['application/vnd.oep.app+zip', 'application/vnd.oep.plugin+zip'], review: 'administrator' },
    { kind: 'mcp', install: true, submit: true, max_artifact_bytes: 65536 },
    { kind: 'skill_package', install: true, submit: true, max_artifact_bytes: 16777216, media_types: ['application/vnd.oep.skill+zip'] },
  ], uploads: { max_bytes: 536870912, chunk_bytes: chunkBytes, max_open: 2, quota_bytes: 1073741824, ttl_seconds: 86400 },
  downloads: { stream: true } };
}

function files(bytes: Buffer) {
  const entries = unzipSync(bytes);
  const found = new Map<string, Uint8Array>();
  for (const [name, data] of Object.entries(entries)) if (!name.endsWith('/')) found.set(name, data);
  const roots = new Set([...found.keys()].map(name => name.split('/')[0]));
  // A package written with a top folder (`<name>/…`, as OEP writes) reads as if the folder were the root.
  if (roots.size === 1 && ![...found.keys()].some(name => !name.includes('/'))) {
    const [root] = roots;
    return new Map([...found].map(([name, data]) => [name.slice(root.length + 1), data]));
  }
  return found;
}

const text = (data?: Uint8Array) => data ? Buffer.from(data).toString('utf8') : '';

/** Name and version the package itself states (§2.2), or an error code from §7.3. */
function readIdentity(kind: string, bytes: Buffer): { name: string; version?: string; contentDigest?: string; manifest: Record<string, unknown> } {
  const found = files(bytes);
  if (kind === 'agent_plugin') {
    const manifest = JSON.parse(text(found.get('.claude-plugin/plugin.json')) || 'null') as Record<string, unknown> | null;
    if (!manifest || typeof manifest.name !== 'string') throw { code: 'manifest_invalid', detail: { reason: 'plugin.json' } };
    return { name: manifest.name, version: String(manifest.version), contentDigest: contentDigest(found), manifest };
  }
  if (kind === 'skill_package') {
    const name = /^---\r?\n[\s\S]*?^name:\s*["']?([a-z0-9-]+)["']?\s*$/m.exec(text(found.get('SKILL.md')))?.[1];
    if (!name) throw { code: 'manifest_invalid', detail: { reason: 'SKILL.md' } };
    return { name, contentDigest: contentDigest(found), manifest: { name } };
  }
  const manifest = JSON.parse(text(found.get('manifest.json')) || 'null') as Record<string, unknown> | null;
  if (!manifest || typeof manifest.id !== 'string') throw { code: 'manifest_invalid', detail: { reason: 'manifest.json' } };
  return { name: manifest.id.replaceAll('.', '-'), version: String(manifest.version), manifest };
}

function inspect(kind: string, bytes: Buffer, digest?: string) {
  const found = files(bytes);
  const listed = [...found].map(([path, data]) => ({ path, size: data.length, sha256: sha256(data),
    executable: data[0] === 0x4d && data[1] === 0x5a ? 'pe' : /\.(?:cmd|bat|ps1|mjs|js|sh|py)$/.test(path) ? 'script' : null }));
  const hooks = found.has('hooks/hooks.json') ? 1 : 0;
  return { format: 'oep.inspection/v1', kind, sha256: sha256(bytes), ...(digest && { content_digest: digest }), size: bytes.length,
    files: listed, checks: { archive: 'pass', manifest: 'pass', secrets: 'pass', forbidden_paths: 'pass', antivirus: 'not_configured' },
    warnings: hooks ? [{ code: 'hooks_not_run', path: 'hooks/hooks.json' }] : [],
    summary: { files: listed.length, bytes: listed.reduce((sum, file) => sum + file.size, 0),
      executables: listed.filter(file => file.executable).length, mcp_servers: found.has('.mcp.json') ? 1 : 0, hooks,
      antivirus: 'not_configured', warnings: hooks } };
}

async function listen(root: string, name: string, handle: RequestListener) {
  const directory = join(root, name);
  mkdirSync(directory, { recursive: true });
  const tls = syntheticMcpCertificate(directory);
  const server = createServer(tls, handle);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return { origin: 'https://127.0.0.1:' + (server.address() as AddressInfo).port,
    pin: certificateFingerprint(new X509Certificate(tls.cert).fingerprint256),
    close: () => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }) };
}

export async function startSyntheticMarketplace(root: string) {
  const password = 'synthetic-password-' + randomUUID();
  const agentLogin = 'login-agent:' + randomUUID();
  const bridgeToken = { token_id: 'bridge-token', secret: randomUUID() };
  let session = 'session-v2:' + randomUUID();
  let bridgeID: unknown;
  const state = {
    features: v2Features() as Record<string, unknown> | undefined,
    uploads: new Map<string, Upload>(),
    submissions: [] as Submission[],
    published: new Map<string, Published>(),
    selections: new Map<string, { asset: Identity; kind: string }>(),
    links: new Map<string, { published: Published; member: string }>(),
  };
  const faults = {
    /** One-shot faults per chunk index of the next uploads. */
    chunk: new Map<number, ChunkFault>(),
    /** While set, every portal request fails at the socket, as with a lost network. */
    offline: false,
    /** The network goes away right after this chunk index is stored (then `offline` is true). */
    offlineAfterChunk: undefined as number | undefined,
    /** Status polls before a completed upload leaves `verifying`. */
    verifyPolls: 2,
    /** The next completed upload is rejected with this §7.3 code. */
    reject: undefined as { code: string; detail: Record<string, unknown> } | undefined,
    /** The next package download stops after this many bytes. */
    cutDownloadAfter: undefined as number | undefined,
    /** The next package download sends one changed byte. */
    tamperDownload: false,
    /** Download links name another digest than the catalog. */
    linkSha: undefined as string | undefined,
  };
  const log = { chunks: [] as { upload: string; index: number; status: number }[], ranges: [] as (string | undefined)[],
    submitPackage: [] as Record<string, unknown>[], submit: [] as Record<string, unknown>[], renewals: 0, paths: [] as string[] };

  const wire = (entry: Published) => ({ kind: entry.kind, description: 'Synthetic ' + entry.kind,
    metadata: { identity: entry.identity, owner: { type: 'team', id: team }, visibility: 'team', lifecycle: 'published',
      categories: ['synthetic'], review: { status: 'approved', reviewed_at: entry.reviewed_at },
      package: { artifact_ref: downloadOnly.has(entry.kind) ? 'blob://sha256/' + sha256(entry.bytes) : 'artifact-' + key(entry.identity),
        sha256: sha256(entry.bytes), ...(downloadOnly.has(entry.kind) && { size: entry.bytes.length }),
        ...(entry.media_type && { media_type: entry.media_type }), ...(entry.content_digest && { content_digest: entry.content_digest }) },
      ...(entry.declaration && { declaration: entry.declaration }),
      ...(entry.inspection && { inspection_summary: entry.inspection.summary }) } });
  const selection = (value: { asset: Identity; kind: string }, status = 'active') =>
    ({ bridge_id: bridgeID, actor, ...value, status, decided_at: future() });
  const kindOf = (kind: string) => (state.features?.item_types as { kind: string; submit: boolean; media_types?: string[];
    max_artifact_bytes?: number }[] | undefined)?.find(item => item.kind === kind);
  const view = (upload: Upload) => ({ upload_id: upload.upload_id, state: upload.state, kind: upload.kind,
    media_type: upload.media_type, size: upload.size, sha256: upload.sha256, chunk_bytes: upload.chunk_bytes,
    chunk_count: upload.chunk_count, expires_at: upload.expires_at,
    ...(upload.state === 'open' && { received: [...upload.chunks.keys()].sort((a, b) => a - b) }),
    ...(upload.state === 'verifying' && { progress: { phase: 'inspect', done_bytes: Math.floor(upload.size / 2) } }),
    ...(upload.state === 'ready' && { ...(upload.content_digest && { content_digest: upload.content_digest }),
      inspection: upload.inspection!.summary }),
    ...(upload.state === 'rejected' && { error: upload.error }) });
  const nextVersion = (name: string, change: string) => {
    const versions = [...state.published.values(), ...state.submissions.filter(item => item.status === 'pending')]
      .filter(item => item.identity.name === name).map(item => item.identity.version.split('.').map(Number));
    if (!versions.length) return '1.0.0';
    const [major, minor, patch] = versions.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]).at(-1)!;
    return change === 'major' ? `${major + 1}.0.0` : change === 'minor' ? `${major}.${minor + 1}.0` : `${major}.${minor}.${patch + 1}`;
  };
  const verify = (upload: Upload) => {
    const bytes = Buffer.concat([...Array(upload.chunk_count).keys()].map(index => upload.chunks.get(index)!));
    upload.bytes = bytes;
    if (bytes.length !== upload.size || sha256(bytes) !== upload.sha256) {
      upload.state = 'rejected';
      upload.error = { code: 'package_digest_mismatch', detail: {} };
      return;
    }
    if (faults.reject) {
      upload.state = 'rejected';
      upload.error = faults.reject;
      faults.reject = undefined;
      return;
    }
    try {
      const { contentDigest: digest } = readIdentity(upload.kind, bytes);
      upload.content_digest = digest;
      upload.inspection = inspect(upload.kind, bytes, digest);
      upload.state = 'ready';
    } catch (error) {
      upload.state = 'rejected';
      upload.error = error as Upload['error'];
    }
  };

  const portal: RequestListener = async (req, res) => {
    const reply = (status: number, data: object, headers: Record<string, string> = {}) =>
      res.writeHead(status, { 'Content-Type': 'application/json', ...headers }).end(JSON.stringify(data));
    try {
      const path = req.url ?? '';
      log.paths.push(req.method + ' ' + path);
      if (faults.offline) { req.socket.destroy(); return; }
      if (req.method === 'GET' && path === portalRoutes.health) return reply(200, { ok: true });
      const authorized = req.headers.authorization === 'Bearer ' + session;
      const chunk = /^\/v1\/member\/uploads\/(up-[a-f0-9]{32})\/chunks\/(\d+)$/.exec(path);
      if (req.method === 'PUT' && chunk) return await putChunk(req, res, authorized, chunk[1], Number(chunk[2]), reply);
      const download = /^\/v1\/member\/assets\/downloads\/(dl-[a-f0-9]{32})$/.exec(path);
      if (req.method === 'GET' && download) return sendPackage(req, res, authorized, download[1], reply);
      if (req.method !== 'POST') return reply(404, { code: 'invalid_request' });
      const chunks: Buffer[] = [];
      for await (const part of req as AsyncIterable<Buffer>) chunks.push(part);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Record<string, any>;
      if (path === portalRoutes.password) {
        if (body.account !== actor || body.password !== password) return reply(401, { code: 'unauthorized' });
        return reply(200, { session, login: 'login-browser:' + randomUUID(), expires_at: future() });
      }
      if (!authorized) {
        if (path === portalRoutes.session && req.headers.authorization === 'Login ' + agentLogin) {
          log.renewals++;
          return reply(200, { session, expires_at: future() });
        }
        return reply(401, { code: 'unauthorized' });
      }
      switch (path) {
        case portalRoutes.me: return reply(200, { actor, role: 'member', groups: [team], session_expires_at: future() });
        case portalRoutes.issue: return reply(200, { login: agentLogin, login_id: 'login-agent', expires_at: future() });
        case portalRoutes.revokeLogin: return reply(200, { login_id: body.login_id, status: 'revoked' });
        case portalRoutes.enroll:
          bridgeID = body.device.bridge_id;
          return reply(200, { bridge_id: bridgeID, ...bridgeToken, expires_at: future() });
        case portalRoutes.features: return state.features ? reply(200, state.features) : reply(404, { code: 'invalid_request' });
        case portalRoutes.catalog: return reply(200, { bridge_id: bridgeID, entries: [...state.published.values()]
          .filter(entry => !entry.deprecated)
          .map(entry => ({ package: wire(entry), selected: state.selections.get(entry.identity.name)?.asset.version === entry.identity.version })) });
        case portalRoutes.select: case portalRoutes.replace: {
          const target = body.replacement ?? body.asset;
          const found = state.published.get(key(target));
          if (body.bridge_id !== bridgeID || !found) return reply(404, { code: 'asset_not_published' });
          if (found.deprecated) return reply(409, { code: 'asset_deprecated' });
          const prior = state.selections.get(target.name);
          const chosen = { asset: target, kind: found.kind };
          state.selections.set(target.name, chosen);
          return reply(200, { previous: prior && selection(prior, 'revoked'), selection: selection(chosen) });
        }
        case portalRoutes.revokeAsset: {
          const prior = state.selections.get(body.asset.name);
          state.selections.delete(body.asset.name);
          return reply(200, { selection: selection(prior ?? { asset: body.asset, kind: 'skill' }, 'revoked') });
        }
        case portalRoutes.download: case portalRoutes.downloadLink: {
          const found = state.published.get(key(body.asset));
          if (!found) return reply(404, { code: 'asset_not_published' });
          if (state.selections.get(body.asset.name)?.asset.version !== body.asset.version) return reply(409, { code: 'selection_missing' });
          if (path === portalRoutes.download) {
            if (found.bytes.length > 16 * 1024 * 1024) return reply(413, { code: 'artifact_too_large' });
            return reply(200, { asset: body.asset, kind: found.kind, sha256: sha256(found.bytes), size: found.bytes.length,
              content: found.bytes.toString('base64') });
          }
          const id = 'dl-' + hex(16);
          state.links.set(id, { published: found, member: actor });
          return reply(200, { download: { download_id: id, asset: body.asset, kind: found.kind,
            media_type: found.media_type ?? 'application/zip', sha256: faults.linkSha ?? sha256(found.bytes), size: found.bytes.length,
            expires_at: future(15 * 60_000) } });
        }
        case portalRoutes.uploads: return createUpload(body, reply);
        case portalRoutes.uploadStatus: {
          const upload = state.uploads.get(body.upload_id);
          if (!upload || upload.member !== actor) return reply(404, { code: 'upload_not_found' });
          if (upload.state === 'verifying' && --upload.polls <= 0) verify(upload);
          return reply(200, { upload: view(upload) });
        }
        case portalRoutes.uploadComplete: {
          const upload = state.uploads.get(body.upload_id);
          if (!upload || upload.member !== actor) return reply(404, { code: 'upload_not_found' });
          if (upload.state !== 'open') return reply(200, { upload: view(upload) });
          const missing = [...Array(upload.chunk_count).keys()].filter(index => !upload.chunks.has(index));
          if (missing.length) return reply(409, { code: 'upload_incomplete', detail: { missing: missing.slice(0, 64) } });
          upload.state = 'verifying';
          upload.polls = faults.verifyPolls;
          return reply(202, { upload: view(upload) });
        }
        case portalRoutes.uploadAbort: {
          const upload = state.uploads.get(body.upload_id);
          if (!upload || upload.member !== actor) return reply(404, { code: 'upload_not_found' });
          if (!['open', 'verifying', 'ready'].includes(upload.state)) return reply(409, { code: 'upload_state' });
          upload.state = 'aborted';
          upload.chunks.clear();
          return reply(200, { upload: view(upload) });
        }
        case portalRoutes.submitPackage: return submitPackage(body, reply);
        case portalRoutes.submit: {
          log.submit.push(body);
          const manifest = body.manifest as Record<string, any>;
          const identity = { namespace: body.namespace ?? manifest.metadata?.identity?.namespace,
            name: body.name ?? manifest.metadata?.identity?.name, version: nextVersion(body.name ?? manifest.metadata?.identity?.name, body.change ?? 'patch') };
          const bytes = Buffer.from(JSON.stringify(manifest));
          // A name keeps its kind (§2.2, §6.1).
          if ([...state.published.values(), ...state.submissions].some(item => item.identity.name === identity.name && item.kind !== body.kind)) {
            return reply(409, { code: 'kind_mismatch' });
          }
          const submission: Submission = { submission_id: 'sub-' + hex(8), submitter: actor, kind: body.kind, status: 'pending', identity,
            submitted_at: new Date().toISOString(), sha256: sha256(bytes), visibility: body.visibility ?? 'team',
            owner: { type: 'team', id: team }, bytes };
          state.submissions.push(submission);
          return reply(200, { submission: publicSubmission(submission) });
        }
        case portalRoutes.nextVersion: return reply(200, { namespace: body.namespace, name: body.name, version: nextVersion(body.name, body.change) });
        case portalRoutes.submissions: return reply(200, { submissions: state.submissions.map(publicSubmission) });
        case portalRoutes.withdraw: {
          const entry = state.submissions.find(item => item.submission_id === body.submission_id);
          if (!entry || entry.status !== 'pending') return reply(409, { code: 'submission_state' });
          entry.status = 'withdrawn';
          return reply(200, { submission: publicSubmission(entry) });
        }
        case portalRoutes.deprecate: {
          const found = state.published.get(key(body as Identity));
          if (!found || typeof body.reason !== 'string' || !body.reason) return reply(404, { code: 'asset_not_published' });
          found.deprecated = true;
          return reply(200, { identity: found.identity, status: 'deprecated' });
        }
        default: return reply(404, { code: 'invalid_request' });
      }
    } catch (error) {
      if (!res.headersSent) reply(500, { code: 'internal', detail: { message: String(error) } });
      else res.destroy();
    }
  };

  function publicSubmission(entry: Submission) {
    const { bytes: _bytes, declaration: _declaration, inspection: _inspection, media_type: _media, ...visible } = entry;
    return visible;
  }

  function createUpload(body: Record<string, any>, reply: (status: number, data: object) => void) {
    const fields = ['kind', 'media_type', 'size', 'sha256', 'file_name'];
    if (Object.keys(body).some(field => !fields.includes(field)) || fields.some(field => body[field] === undefined) ||
        typeof body.size !== 'number' || !/^[a-f0-9]{64}$/.test(body.sha256) || /[\\/:\p{Cc}]/u.test(body.file_name)) {
      return reply(400, { code: 'invalid_request' });
    }
    const kind = kindOf(body.kind);
    if (!kind?.submit) return reply(403, { code: 'kind_not_allowed' });
    const uploads = state.features!.uploads as { max_bytes: number; chunk_bytes: number };
    const limit = Math.min(uploads.max_bytes, kind.max_artifact_bytes ?? uploads.max_bytes);
    if (body.size < 1 || body.size > limit) return reply(413, { code: 'package_too_large', detail: { limit } });
    if (kind.media_types && !kind.media_types.includes(body.media_type)) return reply(415, { code: 'media_type_unsupported' });
    const existing = [...state.uploads.values()].find(upload => upload.member === actor && upload.kind === body.kind &&
      upload.size === body.size && upload.sha256 === body.sha256 && ['open', 'verifying', 'ready'].includes(upload.state));
    if (existing) return reply(200, { upload: view(existing) });
    const upload: Upload = { upload_id: 'up-' + hex(16), member: actor, kind: body.kind, media_type: body.media_type, size: body.size,
      sha256: body.sha256, file_name: body.file_name, chunk_bytes: uploads.chunk_bytes,
      chunk_count: Math.ceil(body.size / uploads.chunk_bytes), chunks: new Map(), state: 'open', polls: 0, expires_at: future(86_400_000) };
    state.uploads.set(upload.upload_id, upload);
    return reply(201, { upload: view(upload) });
  }

  async function putChunk(req: IncomingMessage, res: ServerResponse, authorized: boolean, id: string, index: number,
    reply: (status: number, data: object) => void) {
    const record = (status: number) => log.chunks.push({ upload: id, index, status });
    // The session is checked from the header before the body is read (§4.3).
    if (!authorized) { record(401); req.resume(); return reply(401, { code: 'unauthorized' }); }
    const upload = state.uploads.get(id);
    if (!upload || upload.member !== actor) { record(404); req.resume(); return reply(404, { code: 'upload_not_found' }); }
    if (upload.state !== 'open') { record(409); req.resume(); return reply(409, { code: 'upload_state' }); }
    if (index >= upload.chunk_count) { record(416); req.resume(); return reply(416, { code: 'chunk_index' }); }
    const expected = index === upload.chunk_count - 1 ? upload.size - index * upload.chunk_bytes : upload.chunk_bytes;
    if (Number(req.headers['content-length']) !== expected || req.headers['transfer-encoding'] || req.headers['content-encoding']) {
      record(400); req.resume(); return reply(400, { code: 'chunk_size' });
    }
    const parts: Buffer[] = [];
    for await (const part of req as AsyncIterable<Buffer>) parts.push(part);
    const body = Buffer.concat(parts);
    if (body.length !== expected) { record(400); return reply(400, { code: 'chunk_size' }); }
    const fault = faults.chunk.get(index);
    if (fault) {
      faults.chunk.delete(index);
      if (fault === 'reset') { record(0); res.socket?.destroy(); return; }
      if (fault === 'server-error') { record(503); return reply(503, { code: 'unavailable' }); }
      record(422);
      return reply(422, { code: 'chunk_digest_mismatch' });
    }
    if (sha256(body) !== req.headers['x-oep-chunk-sha256']) { record(422); return reply(422, { code: 'chunk_digest_mismatch' }); }
    const stored = upload.chunks.get(index);
    if (stored && sha256(stored) !== sha256(body)) { record(409); return reply(409, { code: 'chunk_conflict' }); }
    upload.chunks.set(index, body);
    upload.expires_at = future(86_400_000);
    record(200);
    if (faults.offlineAfterChunk === index) { faults.offlineAfterChunk = undefined; faults.offline = true; }
    return reply(200, { index, received: upload.chunks.size, expires_at: upload.expires_at });
  }

  function sendPackage(req: IncomingMessage, res: ServerResponse, authorized: boolean, id: string,
    reply: (status: number, data: object, headers?: Record<string, string>) => void) {
    if (!authorized) return reply(401, { code: 'unauthorized' });
    const link = state.links.get(id);
    if (!link || link.member !== actor) return reply(404, { code: 'download_not_found' });
    const range = req.headers.range;
    log.ranges.push(range);
    const bytes = link.published.bytes;
    const digest = sha256(bytes);
    const etag = `"sha256:${digest}"`;
    let first = 0;
    const open = range && /^bytes=(\d+)-$/.exec(range);
    if (open && (!req.headers['if-range'] || req.headers['if-range'] === etag)) first = Number(open[1]);
    if (first >= bytes.length && open) {
      return reply(416, { code: 'range_not_satisfiable' }, { 'Content-Range': `bytes */${bytes.length}` });
    }
    let body = bytes.subarray(first);
    if (faults.tamperDownload) {
      faults.tamperDownload = false;
      body = Buffer.from(body);
      body[body.length - 1] ^= 0xff;
    }
    res.writeHead(first ? 206 : 200, { 'Content-Type': link.published.media_type ?? 'application/zip', 'Content-Length': String(body.length),
      ETag: etag, 'Accept-Ranges': 'bytes', 'X-OEP-Package-SHA256': digest, 'Cache-Control': 'no-store, private',
      'Content-Disposition': 'attachment; filename="package.zip"',
      ...(first && { 'Content-Range': `bytes ${first}-${bytes.length - 1}/${bytes.length}` }) });
    const cut = faults.cutDownloadAfter;
    if (cut !== undefined && cut < body.length) {
      faults.cutDownloadAfter = undefined;
      res.write(body.subarray(0, cut), () => setTimeout(() => res.socket?.destroy(), 50));
      return;
    }
    res.end(body);
  }

  function submitPackage(body: Record<string, any>, reply: (status: number, data: object) => void) {
    log.submitPackage.push(body);
    const kind = String(body.kind);
    if (!['agent_plugin', 'application', 'skill_package'].includes(kind) || !kindOf(kind)?.submit) return reply(403, { code: 'kind_not_allowed' });
    const pkg = body.package as Record<string, any>;
    if (!pkg || (pkg.upload_id === undefined) === (pkg.content === undefined)) return reply(400, { code: 'invalid_request' });
    if (kind === 'agent_plugin' && !pkg.upload_id) return reply(400, { code: 'invalid_request' });
    const declaration = body.declaration as Submission['declaration'] | undefined;
    if ((kind === 'agent_plugin' || kind === 'application') && (!declaration ||
        typeof declaration.side_effects !== 'string' || declaration.side_effects.length < 1 || declaration.side_effects.length > 500 ||
        typeof declaration.data_scope !== 'string' || declaration.data_scope.length < 1 || declaration.data_scope.length > 2000)) {
      return reply(400, { code: 'invalid_request' });
    }
    let bytes: Buffer;
    let upload: Upload | undefined;
    if (pkg.upload_id) {
      upload = state.uploads.get(pkg.upload_id);
      if (!upload || upload.member !== actor || upload.state !== 'ready') return reply(409, { code: 'upload_state' });
      if (upload.media_type !== pkg.media_type || upload.sha256 !== pkg.sha256 || upload.size !== pkg.size || upload.kind !== kind) {
        return reply(409, { code: 'upload_mismatch' });
      }
      bytes = upload.bytes!;
    } else bytes = Buffer.from(String(pkg.content), 'base64');
    let read: ReturnType<typeof readIdentity>;
    try { read = readIdentity(kind, bytes); }
    catch (error) { return reply(422, error as object); }
    if (read.name !== body.name || kind !== 'skill_package' && read.version !== body.version) {
      return reply(422, { code: 'package_invalid', detail: { reason: 'identity_mismatch' } });
    }
    if (kind === 'skill_package' && (body.version !== undefined || !['patch', 'minor', 'major'].includes(body.change))) {
      return reply(400, { code: 'invalid_request' });
    }
    if (body.visibility === 'team' && body.team !== team) return reply(403, { code: 'publisher_not_authorized' });
    const otherKind = [...state.published.values(), ...state.submissions].find(item => item.identity.name === body.name && item.kind !== kind);
    if (otherKind) return reply(409, { code: 'kind_mismatch' });
    const version = kind === 'skill_package' ? nextVersion(body.name, body.change) : String(body.version);
    const same = [...state.submissions.filter(item => item.status === 'pending' || item.status === 'approved')]
      .find(item => item.identity.name === body.name && item.identity.version === version);
    if (same) return reply(409, { code: 'version_exists', detail: { sha256: same.sha256 } });
    const newest = [...state.published.values()].filter(item => item.identity.name === body.name).map(item => item.identity.version);
    if (newest.some(item => item.localeCompare(version, undefined, { numeric: true }) > 0)) return reply(409, { code: 'version_not_newer' });
    const submission: Submission = { submission_id: 'sub-' + hex(8), submitter: actor, kind, status: 'pending',
      identity: { namespace: body.namespace, name: body.name, version }, submitted_at: new Date().toISOString(), sha256: sha256(bytes),
      ...(read.contentDigest && { content_digest: read.contentDigest }), size: bytes.length, visibility: body.visibility,
      owner: body.visibility === 'team' ? { type: 'team', id: team } : { type: 'user', id: actor }, bytes, media_type: pkg.media_type,
      declaration: declaration ?? null, inspection: upload?.inspection ?? inspect(kind, bytes, read.contentDigest) };
    state.submissions.push(submission);
    if (upload) { upload.state = 'submitted'; upload.chunks.clear(); }
    return reply(200, { submission: publicSubmission(submission) });
  }

  const bridge: RequestListener = async (req, res) => {
    const reply = (status: number, data: object) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
    try {
      if (req.method === 'GET') return reply(req.url === bridgeRoutes.health ? 200 : 404, { ok: true });
      const chunks: Buffer[] = [];
      for await (const part of req as AsyncIterable<Buffer>) chunks.push(part);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      if (req.headers.authorization !== 'Bearer ' + bridgeToken.token_id + ':' + bridgeToken.secret) return reply(401, {});
      if (req.url === bridgeRoutes.probe) return reply(200, { identity: { actor, bridge_id: bridgeID, expires_at: future() }, platform_time: future() });
      // Sync carries Skills and Workflows only; package kinds are download-only (§5).
      const installed = new Set((body.installed as Identity[]).map(key));
      const synced = [...state.selections.values()].filter(({ kind }) => !downloadOnly.has(kind));
      const pending = synced.filter(({ asset }) => !installed.has(key(asset))).map(({ asset }) => state.published.get(key(asset))!);
      return reply(200, { authorization: { bridge_id: bridgeID, issued_at: future(), selections: synced.map(value => selection(value)) },
        plan: { bridge_id: bridgeID, actor, packages: pending.map(wire) },
        artifacts: pending.map(entry => ({ artifact_ref: 'artifact-' + key(entry.identity), content: entry.bytes.toString('base64') })) });
    } catch { res.destroy(); }
  };

  const portalServer = await listen(root, 'portal-tls', portal);
  const bridgeServer = await listen(root, 'bridge-tls', bridge);
  return {
    portal: portalServer, bridge: bridgeServer, password, state, faults, log,
    /** What the issued agent login and current session are, for tests that act as OEP's connection themselves. */
    agentLogin, session: () => session,
    /** Secrets OEP must never return to the page. */
    secrets: () => [password, agentLogin, session, bridgeToken.secret],
    /** The member session expires: the next request answers 401 until OEP renews it with its agent login (§4.8). */
    expireSession: () => { session = 'session-v2:' + randomUUID(); },
    /** An administrator approves a submission; package kinds keep their exact bytes, manifests become `published`. */
    approve(id: string) {
      const entry = state.submissions.find(item => item.submission_id === id);
      if (!entry || entry.status !== 'pending') throw new Error('No pending submission ' + id);
      entry.status = 'approved';
      let bytes = entry.bytes;
      if (!downloadOnly.has(entry.kind) || entry.kind === 'mcp') {
        const manifest = JSON.parse(bytes.toString('utf8'));
        manifest.metadata = { ...manifest.metadata, identity: entry.identity, owner: { type: 'team', id: team }, lifecycle: 'published',
          visibility: 'team' };
        bytes = Buffer.from(JSON.stringify(manifest));
      }
      state.published.set(key(entry.identity), { kind: entry.kind, identity: entry.identity, bytes, media_type: entry.media_type,
        content_digest: entry.content_digest, declaration: entry.declaration, inspection: entry.inspection,
        reviewed_at: new Date().toISOString() });
      return entry;
    },
    reject(id: string, reason: string) {
      const entry = state.submissions.find(item => item.submission_id === id)!;
      entry.status = 'rejected';
      entry.reason = reason;
    },
    async close() { await Promise.all([portalServer.close(), bridgeServer.close()]); },
  };
}
/** A Claude Code-format plugin with a setting and incompressible data, so it needs several 1 MiB chunks. */
export function syntheticAgentPlugin(version: string, dataBytes = 3 * 1024 * 1024 + 4096) {
  const manifest = { name: 'synthetic-search', version, description: 'Searches a bundled synthetic index.',
    userConfig: { SYNTHETIC_API_KEY: { type: 'string', title: 'Synthetic key', description: 'Key for the synthetic index',
      sensitive: true } } };
  return Buffer.from(zipSync({
    'synthetic-search/.claude-plugin/plugin.json': strToU8(JSON.stringify(manifest, null, 2)),
    'synthetic-search/skills/search-help/SKILL.md': strToU8('---\nname: search-help\ndescription: Explains the synthetic search.\n---\nUse the synthetic index.\n'),
    'synthetic-search/data/index.bin': [new Uint8Array(randomBytes(dataBytes)), { level: 0 }],
  }));
}

export function syntheticSkillPackage(note = 'Use the synthetic glossary.') {
  return Buffer.from(zipSync({
    'synthetic-glossary/SKILL.md': strToU8(`---\nname: synthetic-glossary\ndescription: Looks up synthetic terms.\n---\n${note}\n`),
    'synthetic-glossary/terms.txt': strToU8('alpha: first synthetic term\n'),
  }));
}

export type SyntheticMarketplace = Awaited<ReturnType<typeof startSyntheticMarketplace>>;
