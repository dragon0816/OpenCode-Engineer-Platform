import { electronFile } from './desktop.mjs';

// Locked upstream distributions include documentation examples and network test values.
// Only these scan hits still block them.
export const upstreamBlockingHits = ['runtime gateway value', 'credential token', 'private key'];

export function upstreamReleaseText(path) {
  return path.startsWith('node_modules/') || /\bvendor\/(?:node|python|python-data|searxng)\//.test(path) ||
    path === 'vendor/opencode/openapi.json' || electronFile(path) ||
    /^plugins\/(?:bi-knowledge|kb-sources)\/payload\/ui\/vendor\/[\w-]+(?:\.[\w-]+)+$/.test(path);
}

// The first-party Application packages carry pdf.js unchanged in payload/ui/vendor/ (scripts/plugins/application-ui.mjs).
// The release scan reads those packages entry by entry, and only these entries get the upstream policy; the payload
// copies the release unpacks under plugins/<folder>/ get it through upstreamReleaseText.
export function upstreamPackageEntry(path) {
  return /^payload\/ui\/vendor\/[\w-]+(?:\.[\w-]+)+$/.test(path);
}
