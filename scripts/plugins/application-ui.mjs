// Builds the knowledge-base builder page that ships inside the oep.kb-sources and oep.bi-knowledge Applications
// (docs/design/APPLICATION_SELF_CONTAINED_UI.md §4.1). One ES module per Application, bundled with esbuild from
// plugins/shared-ui/src and the workbench's own builder modules; the workbench services those modules import are
// replaced by bridge stand-ins (plugins/shared-ui/src/shims). Only the build differs between the two Applications:
// `multiSource` becomes a constant. The output is deterministic, so the packages are reproducible.
// pdf.js stays upstream code in its own files, ui/vendor/pdf.mjs and ui/vendor/pdf-worker.js, which main.js imports:
// the release scan reads them with the rules for upstream distributions and everything else with the full rules.
import { readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const shared = join(repo, 'plugins', 'shared-ui', 'src');
const web = join(repo, 'apps', 'web', 'src');
const shims = join(shared, 'shims');
const pdfBuild = join(repo, 'node_modules', 'pdfjs-dist', 'build');
const catalogs = { [join(web, 'i18n', 'en.js')]: 'en', [join(web, 'i18n', 'zh-TW.js')]: 'zh-TW' };
// Workbench modules the frame replaces. A stand-in may import the module it replaces (document-preview re-exports it).
const replaced = new Map(['api', 'document-preview', 'knowledge-export', 'browser-handoff', 'external-helpers', 'agents']
  .map(name => [join(web, name + '.js'), join(shims, name + '.js')]));
// Catalogue namespaces every page needs besides the ones its code names: server and request errors.
const alwaysNamespaces = ['server', 'api', 'applications'];

// Modules in the plugin's own namespaces are named by their path in the repository, so no build-machine path reaches
// the bundle (esbuild writes the name into a comment and the module wrapper) and every machine builds the same bytes.
const repoPath = file => relative(repo, file).replaceAll('\\', '/');

async function loadCatalog(file) {
  const module = await import('file://' + file.replaceAll('\\', '/'));
  return module.default;
}

function frameModules(catalogFilter) {
  return {
    name: 'oep-frame-modules',
    setup(context) {
      context.onResolve({ filter: /^\/pdfjs\/build\/pdf\.mjs$/ }, () => ({ path: join(shims, 'pdfjs.js') }));
      context.onResolve({ filter: /^oep:pdf-worker$/ }, () => ({ path: './vendor/pdf-worker.js', external: true }));
      context.onResolve({ filter: /\/pdfjs-dist\/build\/pdf\.min\.mjs$/ }, () => ({ path: './vendor/pdf.mjs', external: true }));
      context.onResolve({ filter: /^\.\.?\// }, ({ path, importer }) => {
        const target = resolve(dirname(importer), path);
        const stand = replaced.get(target);
        if (stand && stand !== importer) return { path: stand };
        if (catalogs[target]) return { path: repoPath(target), namespace: 'oep-catalog' };
      });
      context.onLoad({ filter: /.*/, namespace: 'oep-catalog' }, async ({ path }) => {
        const catalog = await loadCatalog(resolve(repo, path));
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
 * The pdf.js worker as a module whose default export is the worker's script text. Chromium refuses module workers from
 * blob: URLs in an opaque-origin frame, so the worker becomes a classic script (shims/worker.js starts it from a blob:
 * URL). It starts itself when loaded in a worker; its import.meta uses are inside try blocks.
 */
async function pdfWorkerModule() {
  const { outputFiles: [worker] } = await build({ entryPoints: [join(pdfBuild, 'pdf.worker.min.mjs')], bundle: false,
    format: 'iife', write: false, charset: 'utf8', legalComments: 'inline', logLevel: 'silent', target: 'es2022' });
  return Buffer.from('// pdf.js worker (Apache-2.0, pdfjs-dist), as script text for a classic worker.\nexport default ' +
    JSON.stringify(worker.text) + ';\n');
}

/**
 * pdf.js as the builder page ships it in ui/vendor/, built from node_modules/pdfjs-dist. The release scan compares the
 * shipped copies with these bytes before it reads them with the upstream policy (scripts/release/release-scan.mjs).
 */
export async function pdfVendorFiles() {
  return { 'pdf.mjs': readFileSync(join(pdfBuild, 'pdf.min.mjs')), 'pdf-worker.js': await pdfWorkerModule() };
}

/**
 * Returns the ui/ payload files of the builder page: index.html, main.js, oep.css, frame.css and pdf.js in ui/vendor/.
 */
export async function buildBuilderUi({ multiSource }) {
  const known = new Set();
  for (const file of Object.keys(catalogs)) for (const key of Object.keys(await loadCatalog(file))) known.add(key.split('.')[0]);
  const first = await bundle(multiSource, () => true);
  const namespaces = usedNamespaces(first.metafile, known);
  const { outputFiles } = await bundle(multiSource, key => namespaces.has(key.split('.')[0]));
  // The bundle is one ES module, strict as a whole, so the "use strict" lines esbuild writes into some module wrappers
  // are redundant. It writes one of them only on some runs (seen for shims/api.js, about 1 build in 12), which made the
  // packages differ between builds; dropping these whole lines keeps the build reproducible. String literals are
  // single lines and never match.
  const script = { contents: Buffer.from(outputFiles[0].text.replace(/^[ \t]*"use strict";\r?\n/gm, '')) };
  return {
    'ui/index.html': readFileSync(join(shared, 'index.html')),
    'ui/main.js': Buffer.from(script.contents),
    'ui/oep.css': readFileSync(join(web, 'style.css')),
    'ui/frame.css': readFileSync(join(shared, 'frame.css')),
    ...Object.fromEntries(Object.entries(await pdfVendorFiles()).map(([name, bytes]) => ['ui/vendor/' + name, bytes])),
  };
}
