// oep-app preview: shows an Application's own page without OEP (design §5 "Preview", owner answer 6: no live reload
// inside OEP; preview here, then pack and import). A loopback server serves the page files from the package the SDK
// builds, with OEP's exact page CSP, inside a host page with a fake OEP host: answers from preview/fixtures/<method>.json,
// the manifest's permission check, and language and theme switches. Nothing is written anywhere.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { extname, join, resolve } from 'node:path';
import { applicationUiHeaders, strictJSON, uiTypes } from '../../adapter/src/plugins/package.ts';
import type { SdkLocation } from './cli.ts';
import { packPlugin } from './pack.ts';

type Verified = ReturnType<typeof packPlugin>;
type Manifest = Verified['manifest'];

/**
 * The runtime methods a page may call and the manifest rule each needs, as apps/adapter/src/plugins/runtime.ts `call`
 * checks them for a page grant. Methods outside this list (bi.*, the builder-only host methods, worker-only methods) are
 * refused in the preview as an ordinary Application's page is refused in OEP.
 */
export function previewAllows(manifest: Manifest, method: string, params: Record<string, unknown> = {}, pageId?: string) {
  const { operations, sourceBroker } = manifest.permissions;
  const has = (operation: string) => (operations as readonly string[]).includes(operation);
  switch (method) {
    case 'jobs.start': return manifest.components.pythonWorkers.some(({ id }) => id === params.worker);
    case 'jobs.status': case 'jobs.cancel': case 'components.list':
    case 'intake.list': case 'intake.resume': case 'intake.submit':
      return true;
    // Only a page declared with "settings": true (which also needs data.read and data.write).
    case 'settings.read': case 'settings.write':
      return manifest.components.pages.some(page => page.id === pageId && 'settings' in page && page.settings === true);
    case 'sources.list': case 'sources.reference': case 'sources.url': return sourceBroker === 'approved-sources';
    case 'data.read': case 'data.write': return has(method);
    case 'reviews.status': return has('review.submit');
    case 'publish.request': return has('publish.request');
    case 'knowledge.editions.list': case 'knowledge.cards.list': return has('knowledge.read');
    // The generic calls of the Knowledge pipeline (contract 1.4.0): file picks need approved sources, repositories the
    // Application's own workspace.
    case 'files.pick': return sourceBroker === 'approved-sources';
    case 'repo.list': case 'repo.create': case 'repo.update': case 'repo.delete': case 'repo.revert': case 'repo.discard':
    case 'repo.serviceList': case 'repo.clone': case 'repo.remote':
      return manifest.permissions.dataScope === 'plugin-workspace';
    // Claude Code and Codex for pages (contract 1.4.0): no manifest rule; repository inputs need the workspace scope,
    // which OEP checks on the call itself.
    case 'helpers.list': case 'helpers.run': return true;
    default: return false;
  }
}

/** The preview's own files: the fake host page and the bridge host it runs (OEP's, unchanged). */
function previewFiles(location: SdkLocation) {
  const own = (name: string) => join(location.sdk, 'preview', name);
  const lib = (name: string) => join(location.sdk, 'lib', name);
  const bridgeHost = location.packaged ? own('app-bridge-host.js') : join(location.release, 'apps', 'web', 'src', 'app-bridge-host.js');
  return new Map([
    ['/', own('index.html')], ['/host.js', own('host.js')], ['/host.css', own('host.css')],
    ['/app-bridge-host.js', bridgeHost], ['/oep-tokens.css', lib('oep-tokens.css')], ['/oep-base.css', lib('oep-base.css')],
  ]);
}

/** preview/fixtures/<method>.json beside manifest.json: the fake host's answer for that method. */
function fixtures(folder: string) {
  const directory = join(folder, 'preview', 'fixtures');
  const found: Record<string, unknown> = {};
  if (!existsSync(directory)) return found;
  for (const name of readdirSync(directory).sort()) {
    const method = /^([a-z]+\.[a-z]+(?:\.[a-z]+)?)\.json$/i.exec(name)?.[1];
    if (!method) continue;
    try { found[method] = strictJSON(readFileSync(join(directory, name))); }
    catch (error) { throw new Error(`preview/fixtures/${name} is not valid JSON: ${(error as Error).message}`); }
  }
  return found;
}

export const previewPageMethods = ['jobs.start', 'jobs.status', 'jobs.cancel', 'components.list', 'settings.read', 'settings.write',
  'intake.list', 'intake.resume', 'intake.submit', 'sources.list', 'sources.reference', 'sources.url', 'data.read',
  'data.write', 'reviews.status', 'publish.request', 'knowledge.editions.list', 'knowledge.cards.list',
  'files.pick', 'repo.list', 'repo.create', 'repo.update', 'repo.delete', 'repo.revert', 'repo.discard', 'helpers.list', 'helpers.run',
  'repo.serviceList', 'repo.clone', 'repo.remote'];

export interface Preview { url: string; close(): Promise<void> }

/**
 * Starts the preview server for an Application source folder. The package is rebuilt on every host page load, so a
 * reload in the browser shows the latest files; a package the SDK refuses shows its error in the host page.
 */
export async function startPreview(folder: string, location: SdkLocation, { port = 0, pageId }: { port?: number; pageId?: string } = {}): Promise<Preview> {
  const source = resolve(folder);
  const files = previewFiles(location);
  for (const path of files.values()) if (!existsSync(path)) throw new Error('The SDK preview files are missing: ' + path);
  let current: Verified | undefined;
  let origin = '';

  const send = (response: ServerResponse, status: number, type: string, body: string | Buffer, headers: Record<string, string> = {}) => {
    response.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer', ...headers });
    response.end(body);
  };
  const hostPolicy = () => ["default-src 'none'", "script-src 'self'", "style-src 'self'", "connect-src 'self'",
    "img-src 'self' data:", "frame-src 'self'", "form-action 'none'", "base-uri 'none'", "frame-ancestors 'none'"].join('; ');

  function config() {
    current = packPlugin(source);
    const { manifest } = current;
    const pages = manifest.components.pages.filter(page => 'ui' in page && page.ui);
    const page = pages.find(({ id }) => id === (pageId ?? id));
    if (!page || !('ui' in page) || !page.ui) throw new Error(pageId ? `No page ${pageId} with a ui entry` : 'The manifest has no page with a ui entry');
    const strings = (locale: 'en' | 'zh-TW') => {
      const entry = current!.payload.get('payload/' + page.strings[locale]);
      try { return entry ? (strictJSON(entry) as Record<string, string>)[page.titleKey] : undefined; } catch { return undefined; }
    };
    return {
      application: { id: manifest.id, version: manifest.version, name: manifest.name },
      page: { id: page.id, title: { en: strings('en') ?? page.id, 'zh-TW': strings('zh-TW') ?? page.id }, ui: page.ui },
      permissions: manifest.permissions,
      methods: previewPageMethods.filter(method => method === 'jobs.start' ? manifest.components.pythonWorkers.length > 0 : previewAllows(manifest, method, {}, page.id)),
      workers: manifest.components.pythonWorkers.map(({ id }) => id),
      fixtures: fixtures(source),
      warnings: current.ui?.warnings ?? [],
    };
  }

  function handle(request: IncomingMessage, response: ServerResponse) {
    if (request.headers.host !== new URL(origin).host) return send(response, 403, 'text/plain; charset=utf-8', 'Unexpected host');
    if (request.method !== 'GET') return send(response, 405, 'text/plain; charset=utf-8', 'Method not allowed');
    const path = new URL(request.url ?? '/', origin).pathname;
    if (path === '/config') {
      try { return send(response, 200, 'application/json; charset=utf-8', JSON.stringify(config())); }
      catch (error) { return send(response, 422, 'application/json; charset=utf-8', JSON.stringify({ error: (error as Error).message })); }
    }
    const own = files.get(path);
    if (own) {
      const type = uiTypes[extname(own)] ?? 'text/plain; charset=utf-8';
      return send(response, 200, type, readFileSync(own), path === '/' ? { 'Content-Security-Policy': hostPolicy() } : {});
    }
    if (path.startsWith('/ui/')) {
      const entry = current?.payload.get('payload' + decodeURIComponent(path));
      const type = uiTypes[extname(path).toLowerCase()];
      if (!entry || !type) return send(response, 404, 'text/plain; charset=utf-8', 'Not in the package');
      // The page files get OEP's own headers (apps/adapter/src/plugins/http.ts serveApplicationUi).
      return send(response, 200, type, entry, applicationUiHeaders(origin));
    }
    send(response, 404, 'text/plain; charset=utf-8', 'Not found');
  }

  const server = createServer((request, response) => {
    try { handle(request, response); } catch (error) { send(response, 500, 'text/plain; charset=utf-8', (error as Error).message); }
  });
  await new Promise<void>((done, fail) => { server.once('error', fail); server.listen(port, '127.0.0.1', done); });
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  config();
  return {
    url: origin + '/',
    close: () => new Promise<void>(done => { server.closeAllConnections(); server.close(() => done()); }),
  };
}
