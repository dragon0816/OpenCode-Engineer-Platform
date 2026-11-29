// Owner-only routes for consent cards (shared proposal layer) and sandbox Python environments.
// The adapter's owner pairing and CSRF checks run before these handlers. The model has no route here.
import type { IncomingMessage } from 'node:http';
import type { Proposals } from '../runs/proposals.ts';
import { wheelLimit, type PythonEnvironments } from '../runs/python-env.ts';
import type { PythonSandbox } from '../runs/python-sandbox.ts';
import { header } from './auth.ts';
import { HttpError } from './errors.ts';

const missing = () => new HttpError(404, 'route-not-found');

async function wheelUpload(request: IncomingMessage) {
  if (header(request, 'content-type') !== 'application/octet-stream' || header(request, 'content-encoding')) {
    throw new HttpError(415, 'python-wheel-invalid', { reason: 'upload' });
  }
  const length = Number(header(request, 'content-length'));
  if (!Number.isSafeInteger(length) || length < 22 || length > wheelLimit) throw new HttpError(413, 'python-wheel-invalid', { reason: 'size' });
  const bytes = Buffer.alloc(length);
  let offset = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    if (offset + chunk.length > length) throw new HttpError(413, 'python-wheel-invalid', { reason: 'size' });
    offset += chunk.copy(bytes, offset);
  }
  if (offset !== length) throw new HttpError(400, 'python-wheel-invalid', { reason: 'upload' });
  let filename = '';
  try { filename = decodeURIComponent(header(request, 'x-oep-filename')); } catch { /* Rejected below. */ }
  return { bytes, filename, sha256: header(request, 'x-oep-sha256').toLowerCase() };
}

export function builderRoutes(proposals: Proposals, environments: PythonEnvironments, sandbox: PythonSandbox) {
  return async (path: string, method: string, request: IncomingMessage, body: () => Promise<Record<string, unknown>>, owner: string) => {
    const get = method === 'GET';
    if (path === '/api/proposals' && get) return proposals.pending();
    const session = /^\/api\/proposals\/session\/([\da-f-]{36})$/.exec(path);
    if (session && get) return proposals.cards(session[1]);
    const proposal = /^\/api\/proposals\/([\da-f-]{36})\/(open|apply|decline)$/.exec(path);
    if (proposal && !get) {
      const input = await body();
      const [, id, action] = proposal;
      if (action === 'open') return proposals.open(id, owner);
      const { continuation, ...rest } = input;
      if (action === 'decline') return proposals.decline(id, owner, continuation);
      return { result: await proposals.apply(id, owner, continuation, rest) };
    }
    if (path === '/api/python-envs' && get) {
      return { environments: environments.list(), limits: sandbox.limits(), mirror: environments.mirror() };
    }
    if (path === '/api/python-envs/limits' && !get) return sandbox.saveLimits(await body());
    if (path === '/api/python-envs/mirror' && !get) {
      const { url } = await body();
      return environments.saveMirror(url ?? null);
    }
    const env = /^\/api\/python-envs\/([a-f\d]{32})\/(wheels|remove-package)$/.exec(path);
    if (env && !get) {
      if (env[2] === 'wheels') {
        const upload = await wheelUpload(request);
        return environments.importWheel(env[1], upload.filename, upload.bytes, upload.sha256);
      }
      const { name } = await body();
      if (typeof name !== 'string' || name.length > 100) throw new HttpError(400, 'python-package-missing');
      environments.removePackage(env[1], name);
      return environments.describe(env[1]);
    }
    // Outputs are addressed by SHA-256 because request paths carry no percent-encoding.
    const output = /^\/api\/python-envs\/([a-f\d]{32})\/outputs\/([a-f\d]{32})\/([a-f\d]{64})$/.exec(path);
    if (output && get) return { download: sandbox.outputByDigest(output[1], output[2], output[3]) };
    if (path.startsWith('/api/proposals') || path.startsWith('/api/python-envs')) throw missing();
    return undefined;
  };
}
