// Text the web page sends to the adapter must be a string. message() returns a function for live re-rendering, and
// JSON.stringify drops functions, so a turn sent with `text: message(...)` reached the adapter without text (400). The
// helper path card's Allow did this (found 2026-12-10 while adding the Gateway outside-path card).
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

test('no web request body carries a message() function', () => {
  const folder = join('apps', 'web', 'src');
  for (const name of readdirSync(folder).filter(file => file.endsWith('.js'))) {
    const source = readFileSync(join(folder, name), 'utf8');
    // Each `{ data: { ... } }` of a request() call, cut at its own closing brace.
    for (const match of source.matchAll(/\brequest\([^;]*?\{\s*data:\s*\{/gs)) {
      let depth = 1;
      let end = match.index + match[0].length;
      while (depth && end < source.length) {
        const char = source[end++];
        if (char === '{') depth++;
        else if (char === '}') depth--;
      }
      const body = source.slice(match.index + match[0].length - 1, end);
      assert.doesNotMatch(body, /\bmessage\(/, `${name}: ${body.slice(0, 200)}`);
    }
  }
});
