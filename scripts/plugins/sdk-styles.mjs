// Writes apps/app-sdk/lib/oep-tokens.css from the workbench's :root design tokens (apps/web/src/style.css), so an
// Application page that bundles it looks like OEP offline and in `oep-app preview` (design §2.4). At run time the host
// also sends the live tokens (host.theme), so a later palette change reaches old pages without a repack.
//   node scripts/plugins/sdk-styles.mjs           rewrite the file
//   tests/contract/app-sdk-page-ui.test.ts         fails when the file is out of date
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const repo = fileURLToPath(new URL('../../', import.meta.url));
export const tokensFile = resolve(repo, 'apps/app-sdk/lib/oep-tokens.css');

/** The :root block and the colour-scheme rules that follow it, as they stand in the workbench stylesheet. */
export function tokensCss(style = readFileSync(resolve(repo, 'apps/web/src/style.css'), 'utf8')) {
  const text = style.replaceAll('\r\n', '\n');
  const start = text.indexOf(':root {\n');
  const end = text.indexOf('\n::selection');
  if (start !== 0 || end < 0) throw new Error('apps/web/src/style.css no longer starts with its :root tokens');
  return '/* OEP design tokens, generated from apps/web/src/style.css by scripts/plugins/sdk-styles.mjs. Do not edit. */\n' +
    text.slice(start, end + 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  writeFileSync(tokensFile, tokensCss());
  console.log(tokensFile);
}
