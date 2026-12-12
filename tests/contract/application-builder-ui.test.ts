// The knowledge-base builder page inside the oep.kb-sources and oep.bi-knowledge Applications is built from the
// workbench's own builder modules with bridge stand-ins for the workbench services (scripts/plugins/application-ui.mjs,
// docs/design/APPLICATION_SELF_CONTAINED_UI.md §4.1). These checks keep the stand-ins equal to the helpers they copy and
// the build reproducible and self-contained.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { buildBuilderUi } from '../../scripts/plugins/application-ui.mjs';

/** The source of a top-level declaration (`function name`, `export function name`, `const name =`), without `export`. */
function declaration(file: string, name: string) {
  const lines = readFileSync(file, 'utf8').replaceAll('\r\n', '\n').split('\n');
  const start = lines.findIndex(line => new RegExp(`^(?:export )?(?:async )?(?:function ${name}\\(|const ${name} = )`).test(line));
  assert.ok(start >= 0, `${name} in ${file}`);
  const end = lines.findIndex((line, index) => index >= start && /^}(?:;)?$/.test(line));
  assert.ok(end > start, `end of ${name} in ${file}`);
  return lines.slice(start, end + 1).join('\n').replace(/^export /, '');
}

test('the frame stand-ins keep the workbench helpers they copy unchanged', () => {
  const copies: [string, string, string[]][] = [
    ['apps/web/src/agents.js', 'plugins/shared-ui/src/shims/agents.js', ['builtinText', 'agentName']],
    ['apps/web/src/external-helpers.js', 'plugins/shared-ui/src/shims/external-helpers.js', ['node', 'gatewayModelOption']],
    ['apps/web/src/api.js', 'plugins/shared-ui/src/shims/api.js', ['serverText', 'errorText']],
  ];
  for (const [original, copy, names] of copies) {
    for (const name of names) assert.equal(declaration(copy, name), declaration(original, name), `${name}: ${copy} differs from ${original}`);
  }
});

test('both builder pages build reproducibly, carry only the catalogue they use and no workbench services', { timeout: 240_000 }, async () => {
  const digest = (files: Record<string, Buffer>) => createHash('sha256')
    .update(JSON.stringify(Object.entries(files).map(([name, bytes]) => [name, createHash('sha256').update(bytes).digest('hex')]))).digest('hex');
  const kb = await buildBuilderUi({ multiSource: true });
  const bi = await buildBuilderUi({ multiSource: false });
  assert.deepEqual(Object.keys(kb).sort(), ['ui/frame.css', 'ui/index.html', 'ui/main.js', 'ui/oep.css']);
  assert.equal(digest(await buildBuilderUi({ multiSource: true })), digest(kb), 'the KB page builds the same twice');
  assert.notEqual(digest(bi), digest(kb), 'the two pages differ in their source mode');
  for (const [name, files] of [['kb', kb], ['bi', bi]] as const) {
    const script = files['ui/main.js'].toString('utf8');
    assert.ok(!script.includes('__OEP_MULTI_SOURCE__'), name + ': the source mode is a constant');
    // The workbench request layer (its upload headers) and its unrelated catalogue namespaces stay out.
    assert.ok(!script.includes('X-OEP-Voice-Model'), name + ': no workbench api.js');
    assert.ok(script.includes('"biBuilder.title"'), name + ': the builder catalogue is bundled');
    assert.ok(!script.includes('"scheduledTasks.'), name + ': unrelated catalogue namespaces are dropped');
    // Everything loads from the package itself: no remote scripts, styles or module imports.
    const html = files['ui/index.html'].toString('utf8');
    for (const [, url] of html.matchAll(/(?:src|href)="([^"]+)"/g)) assert.match(url, /^[\w.-]+$/, name + ': ' + url);
    assert.doesNotMatch(script, /\bimport\s*\(\s*["'`]https?:/, name + ': no remote module import');
    assert.doesNotMatch(script, /^import .* from ["'`]/m, name + ': one self-contained module');
  }
});
