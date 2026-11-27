import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Project and local reference guards require fixture folders outside the checkout and OEP data.
export function guardedFixtureDirectory(prefix: string) {
  return mkdtempSync(join(process.env.OEP_TEST_ORIGINAL_TMP ?? tmpdir(), prefix));
}
