// Injected by the build for every bare `Worker`: the page's own workers start from bundled text through a blob: URL
// (worker-src blob:), because the frame cannot load scripts from OEP's /pdfjs/ path. They run as classic workers:
// Chromium refuses module workers from blob: URLs in an opaque-origin frame (the build turns pdf.js's worker into one).
import pdfWorker from 'oep:pdf-worker';

let pdfWorkerURL;
const NativeWorker = globalThis.Worker;

export class Worker extends NativeWorker {
  constructor(url, options) {
    if (String(url) === '/pdfjs/build/pdf.worker.mjs') {
      pdfWorkerURL ??= URL.createObjectURL(new Blob([pdfWorker], { type: 'text/javascript' }));
      super(pdfWorkerURL, { ...options, type: 'classic' });
    } else super(url, options);
  }
}
