export const pdfPackage = 'node_modules/pdfjs-dist';

export const pdfBrowserFiles: ReadonlyMap<RegExp, string> = new Map([
  [/^build\/pdf(?:\.worker)?\.mjs$/, 'text/javascript; charset=utf-8'],
  [/^cmaps\/[\w-]+\.bcmap$/, 'application/octet-stream'],
  [/^standard_fonts\/Foxit\w+\.pfb$/, 'application/octet-stream'],
  [/^wasm\/(?:jbig2|openjpeg|qcms_bg)\.wasm$/, 'application/wasm'],
]);

export function pdfAssetType(file: string) {
  for (const [pattern, mime] of pdfBrowserFiles) if (pattern.test(file)) return mime;
}
