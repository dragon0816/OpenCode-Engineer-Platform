import { readdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { edgeExecutable } from '../../../launcher/src/edge-cdp.ts';

// Used only when Edge is not installed, so the string still names a current, regular browser.
const fallbackMajor = 140;
let cached: string | undefined;

function edgeMajor() {
  const binary = edgeExecutable();
  if (!binary) return fallbackMajor;
  try {
    // Edge keeps one folder per installed version beside msedge.exe, for example 140.0.3485.54.
    const majors = readdirSync(dirname(binary)).flatMap(name => /^(\d{2,4})\.\d+\.\d+\.\d+$/.exec(name)?.[1] ?? [])
      .map(Number).filter(Number.isSafeInteger);
    return majors.length ? Math.max(...majors) : fallbackMajor;
  } catch { return fallbackMajor; }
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
