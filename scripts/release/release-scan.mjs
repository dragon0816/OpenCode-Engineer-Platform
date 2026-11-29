import { electronFile } from './desktop.mjs';

// Locked upstream distributions include documentation examples and network test values.
// Only these scan hits still block them.
export const upstreamBlockingHits = ['runtime gateway value', 'credential token', 'private key'];

export function upstreamReleaseText(path) {
  return path.startsWith('node_modules/') || /\bvendor\/(?:node|python|python-data|searxng)\//.test(path) ||
    path === 'vendor/opencode/openapi.json' || electronFile(path);
}
