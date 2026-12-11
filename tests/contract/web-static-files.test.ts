import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

// The adapter serves the web app from a fixed file list (apps/adapter/src/main.ts). A module the page imports but the list
// leaves out answers 404, and the whole page stops loading.
test('every module a web script imports is served by the adapter', () => {
  const served = readFileSync(new URL('../../apps/adapter/src/main.ts', import.meta.url), 'utf8');
  const folder = new URL('../../apps/web/src/', import.meta.url);
  const missing = readdirSync(folder).filter(name => name.endsWith('.js')).flatMap(name =>
    [...readFileSync(new URL(name, folder), 'utf8').matchAll(/^import\s[^;]*?from\s+'\.\/([\w./-]+\.js)'/gm)]
      .map(([, module]) => module).filter(module => !served.includes(`'/${module}', ['src/${module}'`))
      .map(module => `${name} → ${module}`));
  assert.deepEqual(missing, []);
});
