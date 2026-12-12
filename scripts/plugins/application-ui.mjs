// Builds the knowledge-base builder page that ships inside the oep.kb-sources and oep.bi-knowledge Applications
// (docs/design/APPLICATION_SELF_CONTAINED_UI.md §4.1). One ES module per Application, bundled with esbuild from
// plugins/shared-ui/src and the workbench's own builder modules; the workbench services those modules import are
// replaced by bridge stand-ins (plugins/shared-ui/src/shims). Only the build differs between the two Applications:
// `multiSource` becomes a constant. The output is deterministic, so the packages are reproducible.
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const shared = join(repo, 'plugins', 'shared-ui', 'src');
const web = join(repo, 'apps', 'web', 'src');
const shims = join(shared, 'shims');
const pdfWorker = join(repo, 'node_modules', 'pdfjs-dist', 'build', 'pdf.worker.min.mjs');
const catalogs = { [join(web, 'i18n', 'en.js')]: 'en', [join(web, 'i18n', 'zh-TW.js')]: 'zh-TW' };
// Workbench modules the frame replaces. A stand-in may import the module it replaces (document-preview re-exports it).
const replaced = new Map(['api', 'document-preview', 'knowledge-export', 'browser-handoff', 'external-helpers', 'agents']
  .map(name => [join(web, name + '.js'), join(shims, name + '.js')]));
// Catalogue namespaces every page needs besides the ones its code names: server and request errors.
const alwaysNamespaces = ['server', 'api', 'applications'];

async function loadCatalog(file) {
  const module = await import('file://' + file.replaceAll('\\', '/'));
  return module.default;
}

function frameModules(catalogFilter) {
  return {
    name: 'oep-frame-modules',
    setup(context) {
      context.onResolve({ filter: /^\/pdfjs\/build\/pdf\.mjs$/ }, () => ({ path: join(shims, 'pdfjs.js') }));
      context.onResolve({ filter: /^oep:pdf-worker$/ }, () => ({ path: pdfWorker, namespace: 'oep-text' }));
      // Chromium refuses module workers from blob: URLs in an opaque-origin frame, so the pdf.js worker becomes a classic
      // script. It starts itself when loaded in a worker; its import.meta uses are inside try blocks.
      context.onLoad({ filter: /.*/, namespace: 'oep-text' }, async ({ path }) => {
        const { outputFiles: [worker] } = await build({ entryPoints: [path], bundle: false, format: 'iife', write: false,
          charset: 'utf8', legalComments: 'inline', logLevel: 'silent', target: 'es2022' });
        return { contents: worker.text, loader: 'text' };
      });
      context.onResolve({ filter: /^\.\.?\// }, ({ path, importer }) => {
        const target = resolve(dirname(importer), path);
        const stand = replaced.get(target);
        if (stand && stand !== importer) return { path: stand };
        if (catalogs[target]) return { path: target, namespace: 'oep-catalog' };
      });
      context.onLoad({ filter: /.*/, namespace: 'oep-catalog' }, async ({ path }) => {
        const catalog = await loadCatalog(path);
        const kept = Object.fromEntries(Object.entries(catalog).filter(([key]) => catalogFilter(key)).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
        return { contents: 'export default ' + JSON.stringify(kept, null, 1) + ';\n', loader: 'js' };
      });
    },
  };
}

async function bundle(multiSource, catalogFilter) {
  const result = await build({
    entryPoints: [join(shared, 'main.js')],
    bundle: true, format: 'esm', target: 'es2022', platform: 'browser', write: false, metafile: true,
    charset: 'utf8', legalComments: 'inline', logLevel: 'silent', absWorkingDir: repo,
    define: { __OEP_MULTI_SOURCE__: String(multiSource) },
    inject: [join(shims, 'storage.js'), join(shims, 'worker.js')],
    plugins: [frameModules(catalogFilter)],
  });
  return result;
}

/** Catalogue namespaces named in the bundled sources ('biBuilder.title', 'kbSources.' + code…). */
function usedNamespaces(metafile, known) {
  const names = new Set(alwaysNamespaces);
  for (const input of Object.keys(metafile.inputs)) {
    if (input.includes('node_modules') || input.startsWith('oep-')) continue;
    const text = readFileSync(join(repo, input), 'utf8');
    for (const [, name] of text.matchAll(/['"`]([a-z][a-zA-Z\d]*)\./g)) if (known.has(name)) names.add(name);
  }
  return names;
}

/**
 * Returns the ui/ payload files of the builder page: { 'ui/index.html', 'ui/main.js', 'ui/oep.css', 'ui/frame.css' }.
 */
export async function buildBuilderUi({ multiSource }) {
  const known = new Set();
  for (const file of Object.keys(catalogs)) for (const key of Object.keys(await loadCatalog(file))) known.add(key.split('.')[0]);
  const first = await bundle(multiSource, () => true);
  const namespaces = usedNamespaces(first.metafile, known);
  const { outputFiles } = await bundle(multiSource, key => namespaces.has(key.split('.')[0]));
  const [script] = outputFiles;
  return {
    'ui/index.html': readFileSync(join(shared, 'index.html')),
    'ui/main.js': Buffer.from(script.contents),
    'ui/oep.css': readFileSync(join(web, 'style.css')),
    'ui/frame.css': readFileSync(join(shared, 'frame.css')),
  };
}
