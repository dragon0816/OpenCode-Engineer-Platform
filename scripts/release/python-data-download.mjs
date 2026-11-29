// Cached, hash-verified downloads for developer and test provisioning of the Python data pack.
// The release build uses its own downloader with the same dist/.cache layout.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pythonComponents } from './compliance.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

export async function download(url, expected) {
  const cache = join(root, 'dist', '.cache');
  const target = join(cache, expected);
  try {
    const bytes = readFileSync(target);
    if (sha256(bytes) === expected) return bytes;
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const response = await fetch(url, { signal: AbortSignal.timeout(180_000) });
  if (!response.ok) throw new Error('Python data pack download failed, HTTP ' + response.status);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (sha256(bytes) !== expected) throw new Error('Python data pack SHA-256 mismatch');
  mkdirSync(cache, { recursive: true });
  writeFileSync(target + '.part', bytes);
  renameSync(target + '.part', target);
  return bytes;
}

export function pythonBaseWheels() {
  return pythonComponents(readFileSync(join(root, 'tests/oracles/requirements.txt'), 'utf8'));
}
