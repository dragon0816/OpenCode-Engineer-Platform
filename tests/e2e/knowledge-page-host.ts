// A loopback server for the Knowledge page with the fake OEP host (plugins/knowledge/dev): the page files get OEP's own
// UI headers (CSP, sandbox), the host page runs OEP's bridge host in front of the fake core. Used by the browser test;
// `node tests/e2e/knowledge-page-host.ts` starts it for a person to look at the page (prints the address).
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applicationUiHeaders, uiTypes } from '../../apps/adapter/src/plugins/package.ts';
import { vendorPdfjs } from '../../scripts/plugins/knowledge.mjs';

const repo = resolve(fileURLToPath(new URL('../../', import.meta.url)));
const ui = join(repo, 'plugins', 'knowledge', 'payload', 'ui');
const dev = join(repo, 'plugins', 'knowledge', 'dev');
const own = new Map([
  ['/', join(dev, 'fake-host.html')], ['/fake-host.js', join(dev, 'fake-host.js')], ['/fake-host.css', join(dev, 'fake-host.css')],
  ['/fake-core.js', join(dev, 'fake-core.js')], ['/app-bridge-host.js', join(repo, 'apps', 'web', 'src', 'app-bridge-host.js')],
]);

export interface KnowledgePageHost { url: string; close(): Promise<void> }

export async function startKnowledgePageHost(port = 0): Promise<KnowledgePageHost> {
  // The page's PDF preview loads ui/vendor/pdfjs/, which the build copies from node_modules (1.0.5).
  vendorPdfjs();
  let origin = '';
  const send = (response: ServerResponse, status: number, type: string, body: string | Buffer, headers: Record<string, string> = {}) => {
    response.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers });
    response.end(body);
  };
  // connect-src 'self': the host answers the page's assets.pdf from /pdfjs/ (OEP's own copy of pdf.js, as OEP does).
  const hostPolicy = ["default-src 'none'", "script-src 'self'", "style-src 'self'", "img-src 'self' data:", "frame-src 'self'", "connect-src 'self'",
    "form-action 'none'", "base-uri 'none'", "frame-ancestors 'none'"].join('; ');
  function handle(request: IncomingMessage, response: ServerResponse) {
    if (request.method !== 'GET') return send(response, 405, 'text/plain; charset=utf-8', 'Method not allowed');
    const path = decodeURIComponent(new URL(request.url ?? '/', origin).pathname);
    const file = own.get(path);
    if (file) return send(response, 200, uiTypes[extname(file)] ?? 'text/plain; charset=utf-8', readFileSync(file), path === '/' ? { 'Content-Security-Policy': hostPolicy } : {});
    if (path.startsWith('/pdfjs/')) {
      const folder = join(repo, 'node_modules', 'pdfjs-dist');
      const target = normalize(join(folder, path.slice(7)));
      if (!/^\/pdfjs\/(?:cmaps|standard_fonts|wasm)\/[\w.-]+$/.test(path) || !target.startsWith(folder + sep) || !existsSync(target)) {
        return send(response, 404, 'text/plain; charset=utf-8', 'Not found');
      }
      return send(response, 200, 'application/octet-stream', readFileSync(target));
    }
    if (path.startsWith('/ui/')) {
      const target = normalize(join(ui, path.slice(4)));
      const type = uiTypes[extname(target).toLowerCase()];
      if (!target.startsWith(ui + sep) || !type || !existsSync(target)) return send(response, 404, 'text/plain; charset=utf-8', 'Not found');
      return send(response, 200, type, readFileSync(target), applicationUiHeaders(origin));
    }
    send(response, 404, 'text/plain; charset=utf-8', 'Not found');
  }
  const server = createServer((request, response) => {
    try { handle(request, response); } catch (error) { send(response, 500, 'text/plain; charset=utf-8', (error as Error).message); }
  });
  await new Promise<void>((done, fail) => { server.once('error', fail); server.listen(port, '127.0.0.1', done); });
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url: origin + '/', close: () => new Promise<void>(done => { server.closeAllConnections(); server.close(() => done()); }) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const host = await startKnowledgePageHost(Number(process.env.PORT ?? 0));
  console.log('Knowledge page with the fake OEP host: ' + host.url + ' (add ?locale=en, ?git=missing, ?seed=none)');
}
