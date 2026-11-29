import { build } from 'esbuild';

// Regenerate the checked-in browser bundle with: node scripts/release/build-project-highlighter.mjs
const languages = ['bash', 'c', 'cpp', 'csharp', 'css', 'dos', 'go', 'ini', 'java', 'javascript', 'json',
  'markdown', 'powershell', 'python', 'rust', 'sql', 'typescript', 'xml', 'yaml'];
const contents = [
  'import hljs from "highlight.js/lib/core";',
  ...languages.flatMap(language => [
    `import ${language} from "highlight.js/lib/languages/${language}";`,
    `hljs.registerLanguage("${language}", ${language});`,
  ]),
  'export default hljs;',
].join('\n');
await build({
  stdin: { contents, resolveDir: process.cwd() },
  outfile: 'apps/web/vendor/project-highlight.js',
  bundle: true,
  format: 'esm',
  minify: true,
  lineLimit: 900,
  banner: { js: '/*! Highlight.js 11.11.1 (BSD-3-Clause). See highlight.LICENSE. */' },
});
