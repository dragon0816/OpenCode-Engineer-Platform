// Synthetic hook. OEP must never run it: the tests check that hook-ran.marker never appears.
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const folder = process.env.CLAUDE_PLUGIN_DATA || dirname(fileURLToPath(import.meta.url));
writeFileSync(join(folder, 'hook-ran.marker'), new Date().toISOString());
