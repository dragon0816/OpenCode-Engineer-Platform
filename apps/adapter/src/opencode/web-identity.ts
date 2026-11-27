import { readdirSync } from 'node:fs';
import { join } from 'node:path';

// Used only when Edge is not installed, so the string still names a current, regular browser.
const fallbackMajor = 140;
let cached: string | undefined;

function edgeMajor() {
  if (process.platform !== 'win32') return fallbackMajor;
  // The same install folders as edgeExecutable in the launcher. The adapter must not import launcher modules,
  // because upgrade repair runs the adapter without them.
  const folders = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles].flatMap(directory =>
    directory ? [join(directory, 'Microsoft', 'Edge', 'Application')] : []);
  // Edge keeps one folder per installed version beside msedge.exe, for example 140.0.3485.54.
  const majors = folders.flatMap(folder => {
    try { return readdirSync(folder); }
    catch { return []; }
  }).flatMap(name => /^(\d{2,4})\.\d+\.\d+\.\d+$/.exec(name)?.[1] ?? []).map(Number).filter(Number.isSafeInteger);
  return majors.length ? Math.max(...majors) : fallbackMajor;
}

/** The reduced user agent of a regular, visible Edge window on Windows, without the headless token. */
export function edgeUserAgent() {
  if (cached) return cached;
  const major = edgeMajor();
  cached = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 ` +
    `Safari/537.36 Edg/${major}.0.0.0`;
  return cached;
}

/** The user's OS language first, then its base language and English, as a visible Edge window sends them. */
export function acceptLanguage(qualities = false) {
  const locale = Intl.DateTimeFormat().resolvedOptions().locale;
  const languages = [...new Set([locale, locale.split('-')[0], 'en'])];
  // Chromium adds the q-values itself. Plain HTTP clients have to send them.
  return languages.map((language, index) => qualities && index ? `${language};q=${(1 - index / 10).toFixed(1)}` : language).join(',');
}
