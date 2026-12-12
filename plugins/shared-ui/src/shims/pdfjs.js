// Stands in for the workbench's /pdfjs/build/pdf.mjs inside the Application frame. pdf.js is bundled with the page;
// the frame may not fetch (connect-src 'none'), so CMaps, standard fonts and decoders come from OEP's copy of pdf.js
// through the bridge (assets.pdf), and the worker starts from the bundled text (worker.js).
import { getDocument as pdfDocument } from '../../../../node_modules/pdfjs-dist/build/pdf.min.mjs';
import { call } from '../host.js';

export { AnnotationMode, PDFWorker, TextLayer } from '../../../../node_modules/pdfjs-dist/build/pdf.min.mjs';

const folders = { cMapUrl: 'cmaps/', standardFontDataUrl: 'standard_fonts/', wasmUrl: 'wasm/' };

class BridgeDataFactory {
  async fetch({ kind, filename }) {
    if (!Object.hasOwn(folders, kind)) throw new Error('Unknown pdf.js data');
    const { bytes } = await call('assets.pdf', { path: folders[kind] + filename });
    return new Uint8Array(bytes);
  }
}

export function getDocument(source) {
  return pdfDocument({ ...source, ...folders, useWorkerFetch: false, BinaryDataFactory: BridgeDataFactory });
}
