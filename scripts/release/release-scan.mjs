import { createHash } from 'node:crypto';
import { unzipSync } from 'fflate';
import { decodeText, detect } from '../phase0/secret-scan.mjs';
import { electronFile } from './desktop.mjs';

// Locked upstream distributions include documentation examples and network test values.
// Only these scan hits still block them.
export const upstreamBlockingHits = ['runtime gateway value', 'credential token', 'private key'];

// The first-party Application packages carry pdf.js unchanged in payload/ui/vendor/ (scripts/plugins/application-ui.mjs):
// exactly these two files. They get the upstream policy only when their bytes are the ones built from
// node_modules/pdfjs-dist (`pdfDigests`: file name → SHA-256 hex, from pdfVendorFiles()). Any other file there, or a
// changed copy, is scanned with the full rules.
export const pdfVendorNames = Object.freeze(['pdf.mjs', 'pdf-worker.js']);
const pdfPackageEntry = /^payload\/ui\/vendor\/(pdf\.mjs|pdf-worker\.js)$/;
const pdfReleaseCopy = /^plugins\/(?:bi-knowledge|kb-sources)\/payload\/ui\/vendor\/(pdf\.mjs|pdf-worker\.js)$/;
// The Knowledge Application (1.0.5+) carries pdfjs-dist's own build files, unchanged, in payload/ui/vendor/pdfjs/
// (scripts/plugins/knowledge.mjs). Same rule: the upstream policy only when the bytes are those of
// node_modules/pdfjs-dist/build/ (`pdfDigests` names them 'pdf.min.mjs' and 'pdf.worker.min.mjs', from
// pdfjsBuildFiles()).
export const pdfjsBuildNames = Object.freeze(['pdf.min.mjs', 'pdf.worker.min.mjs']);
const pdfjsPackageEntry = /^payload\/ui\/vendor\/pdfjs\/(pdf\.min\.mjs|pdf\.worker\.min\.mjs)$/;
// The release also unpacks the Knowledge payload under plugins/knowledge/ (build-release.mjs), pdf.js included.
const pdfjsReleaseCopy = /^plugins\/knowledge\/payload\/ui\/vendor\/pdfjs\/(pdf\.min\.mjs|pdf\.worker\.min\.mjs)$/;

function upstreamPdf(name, bytes, pdfDigests) {
  if (!name || !bytes || !pdfDigests || typeof pdfDigests[name] !== 'string') return false;
  return createHash('sha256').update(bytes).digest('hex') === pdfDigests[name];
}

export function upstreamReleaseText(path, bytes, pdfDigests) {
  const pdf = pdfReleaseCopy.exec(path)?.[1] ?? pdfjsReleaseCopy.exec(path)?.[1];
  if (pdf) return upstreamPdf(pdf, bytes, pdfDigests);
  return path.startsWith('node_modules/') || /\bvendor\/(?:node|python|python-data|searxng)\//.test(path) ||
    path === 'vendor/opencode/openapi.json' || electronFile(path);
}

// The release scan reads the first-party packages entry by entry, and only these entries get the upstream policy; the
// payload copies the release unpacks under plugins/<folder>/ get it through upstreamReleaseText.
export function upstreamPackageEntry(path, bytes, pdfDigests) {
  return upstreamPdf(pdfPackageEntry.exec(path)?.[1] ?? pdfjsPackageEntry.exec(path)?.[1], bytes, pdfDigests);
}

// One non-binary release file, as build-release.mjs scans it: its path, then either each entry of a first-party
// Application package (`packages`) or its text, with the upstream policy where the rules above allow it. Throws on a hit.
export function scanReleaseEntry(path, bytes, { secrets = [], pdfDigests, packages = [] } = {}) {
  if (detect(path, secrets).length) throw new Error('發行路徑未通過敏感資料掃描。');
  if (packages.includes(path)) {
    // The first-party Applications are read entry by entry: their own files with the full rules, the pdf.js they
    // carry unchanged under payload/ui/vendor/ with the upstream policy.
    for (const [entry, data] of Object.entries(unzipSync(bytes))) {
      if (detect(entry, secrets).length) throw new Error('發行路徑未通過敏感資料掃描。');
      scanText(path + ' → ' + entry, data, secrets, upstreamPackageEntry(entry, data, pdfDigests));
    }
  } else scanText(path, bytes, secrets, upstreamReleaseText(path, bytes, pdfDigests));
}

function scanText(label, bytes, secrets, upstream) {
  const hits = detect(decodeText(bytes), secrets);
  const blocked = upstream ? hits.filter((hit) => upstreamBlockingHits.includes(hit)) : hits;
  if (blocked.length) throw new Error('發行內容未通過敏感資料掃描：' + label + ' (' + blocked.join(', ') + ')');
}
