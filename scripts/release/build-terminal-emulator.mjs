import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { build, transform } from 'esbuild';

// Regenerate the checked-in assets with: node scripts/release/build-terminal-emulator.mjs
const xterm = 'node_modules/@xterm/xterm';
const fit = 'node_modules/@xterm/addon-fit';
const output = 'apps/web/vendor/';
const style = /([\w.]+)\.createElement\("style"\)/g;
await build({
  stdin: { contents: 'export { Terminal } from "@xterm/xterm"; export { FitAddon } from "@xterm/addon-fit";', resolveDir: process.cwd() },
  outfile: output + 'terminal-emulator.js',
  bundle: true,
  format: 'esm',
  minify: true,
  lineLimit: 900,
  banner: { js: '/*! xterm.js 6.0.0 and @xterm/addon-fit 0.11.0 (MIT). See xterm.LICENSE and xterm-fit.LICENSE. */' },
  plugins: [{
    name: 'terminal-style-nonce',
    setup(build) {
      build.onLoad({ filter: /[\\/]xterm\.mjs$/ }, args => {
        const upstream = readFileSync(args.path, 'utf8');
        if ([...upstream.matchAll(style)].length !== 3) throw new Error('Review xterm style creation for the new version.');
        // Give only the emulator's generated renderer styles the existing page nonce.
        return { contents: upstream.replace(style, 'createTerminalStyle($1)') + `
          function createTerminalStyle(document) {
            const element = document.createElement('style');
            element.nonce = document.querySelector('meta[name="oep-preview-style"]').content;
            return element;
          }
        ` };
      });
    },
  }],
});
const css = await transform(readFileSync(xterm + '/css/xterm.css', 'utf8'), { loader: 'css', minify: true, lineLimit: 900 });
writeFileSync(output + 'terminal-emulator.css', css.code);
copyFileSync(xterm + '/LICENSE', output + 'xterm.LICENSE');
copyFileSync(fit + '/LICENSE', output + 'xterm-fit.LICENSE');
