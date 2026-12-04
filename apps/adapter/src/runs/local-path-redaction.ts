/**
 * Masks local filesystem paths in text that leaves a conversation (a tool card, a delegation summary, a helper's error).
 *
 * Only a path that names a place on this computer or on a file server is masked:
 * - a drive-letter path with at least one name after the root (`C:\Users\name\file.py`, `D:/work/a b/c.txt`);
 * - a UNC path with a server and a share (`\\server\share\folder`);
 * - a user profile written the Unix way (`/Users/name/...`, `/home/name/...`, `/c/Users/name/...`, `/mnt/c/Users/...`);
 * - outside code, a home-relative path (`~/folder/file`).
 *
 * Everything else stays as written: a division or any other arithmetic (`a / 5.0 + 32.0`), a relative path (`src/main.py`),
 * a route (`/api/v1/items`), a Unix system path (`/usr/bin/env`), a regular expression and a URL. The earlier rule took a
 * slash after a space for the start of a path and masked the rest of the line, which broke code.
 *
 * Code (a fenced block or an inline span) is treated more carefully than prose: `~/` is left alone there, because it is
 * an operator in some languages and never an absolute path.
 */
export const pathMarker = '〔路徑已遮蔽〕';

// A name inside a path: no separator, no character Windows forbids in a name, no quote, no space, and no full-width
// punctuation (text in Chinese has no spaces, so a sentence would otherwise be read as part of the name).
const name = String.raw`[^\\/:*?"<>|\s'\u0060，。、；：！？「」『』（）〔〕【】《》]`;
// A name that may hold single spaces or tabs between its parts (`Program Files`). It never crosses a line.
const spaced = String.raw`${name}+(?:[ \t]${name}+)*`;
const before = String.raw`(?<![A-Za-z0-9])`;
const alone = String.raw`(?<![\w.:/\\~-])`;

const patterns = {
  // The separator after the drive decides the style, so `C:\work\a.py 3/4` ends at `a.py`.
  driveBackslash: String.raw`${before}[A-Za-z]:\\+(?:${spaced}\\+)*${name}+`,
  driveSlash: String.raw`${before}[A-Za-z]:/+(?:${spaced}/+)*${name}+`,
  // `\\\\server\\share` as it is written inside a string literal. Checked before the plain form.
  uncEscaped: String.raw`(?<![\\\w:])\\{4}(?!\\)[A-Za-z0-9][A-Za-z0-9._-]+\\{2}(?!\\)${name}+(?:\\{2}(?!\\)${name}+)*`,
  // One backslash between the parts, so `\\alpha\\beta` and `\\d\\w` in a string are not taken for a server and a share.
  unc: String.raw`(?<![\\\w:])\\{2}(?!\\)[A-Za-z0-9][A-Za-z0-9._-]+\\(?!\\)${name}+(?:\\(?!\\)${spaced}(?=\\))*(?:\\(?!\\)${name}+)?`,
  mountedProfile: String.raw`${alone}(?:/mnt)?/[A-Za-z]/[Uu]sers/${name}+(?:/${name}+)*`,
  // The profile folder and something in it, so a route such as `/home/dashboard` stays.
  profile: String.raw`${alone}/(?:Users|home)/${name}+(?:/${name}+)+`,
  home: String.raw`${alone}~[\\/]${name}+(?:[\\/]${name}+)*`,
};

const absolute = new RegExp([patterns.driveBackslash, patterns.driveSlash, patterns.uncEscaped, patterns.unc,
  patterns.mountedProfile, patterns.profile].join('|'), 'g');
const absoluteOrHome = new RegExp(absolute.source + '|' + patterns.home, 'g');

// Punctuation that ends a sentence or closes a bracket belongs to the text around the path.
const trailing = /[.,;!)\]}]+$/;

function maskPaths(text: string, code: boolean) {
  return text.replace(code ? absolute : absoluteOrHome, match => pathMarker + (trailing.exec(match)?.[0] ?? ''));
}

/**
 * Splits text into prose and code. A fenced block runs from its opening fence to the same fence at the start of a later
 * line, or to the end of the text when it was cut off. An inline span is a pair of backticks on one line.
 */
export function mapCode(text: string, change: (part: string, code: boolean) => string) {
  const region = /(^|\n)([ \t]*)(`{3,}|~{3,})[^\n]*(?:\n[\s\S]*?(?:\n[ \t]*\3[`~]*[ \t]*(?=\n|$)|$)|$)|`[^`\n]+`/g;
  let result = '';
  let last = 0;
  for (const match of text.matchAll(region)) {
    result += change(text.slice(last, match.index), false) + change(match[0], true);
    last = match.index + match[0].length;
  }
  return result + change(text.slice(last), false);
}

/** Masks local paths in `text`. With `code` set to a boolean the whole text is treated as code or as prose. */
export function redactLocalPaths(text: string, code?: boolean) {
  return code === undefined ? mapCode(text, maskPaths) : maskPaths(text, code);
}

export const urlMarker = '〔網址已遮蔽〕';
export const credentialMarker = '〔憑證已遮蔽〕';

// A file: URL, and an http or WebSocket URL of this computer (it can carry a pairing token or a port).
const localUrl = /\bfile:[^\s"'<>]+|\b(?:https?|wss?):\/\/(?:localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1?\])(?::\d+)?(?:[/?#][^\s"'<>]*)?/gi;
const knownTokens = /\b(?:sk[-_]|gh[pousr]_|xox[baprs]-)[a-z0-9_-]+\b|\beyJ[\w-]+\.[\w-]+\.[\w-]+\b/gi;
const bearer = /\b(bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi;
const setting = String.raw`\b((?:api[-_ ]?key|access[-_ ]?token|token|secret|password|authorization)["']?\s*[:=]\s*)`;
// `password = "Passw0rd123"`: a quoted value that looks like a secret (eight characters or more, no space, a letter and
// a digit). The statement stays a statement, and `{"token": "NUMBER"}` stays what it is.
const quotedSecret = new RegExp(setting + String.raw`(["'])(?=[^"'\r\n]*[A-Za-z])(?=[^"'\r\n]*\d)[^"'\s]{8,}\2`, 'gi');
// `password: Passw0rd123` in prose: the same kind of value without quotes. In code a bare value is an expression
// (`token = tokens[i]`, `total = count1-count2`), so this is applied to prose only.
const bareSecret = new RegExp(setting + String.raw`(?=[A-Za-z0-9_+/=.~-]*[A-Za-z])(?=[A-Za-z0-9_+/=.~-]*\d)[A-Za-z0-9_+/=~-][A-Za-z0-9_+/=.~-]{7,}(?![\w([])`, 'gi');

/**
 * A delegated assistant's answer as its orchestrator receives it. `redact` removes the secrets OEP knows. Beyond that,
 * only what must not travel is masked, each as the value it is and never as the rest of its line: a local URL, a
 * credential by its shape or as the value of a named setting, and a local path. Public URLs, arithmetic and code stay,
 * because the orchestrator works with them.
 */
export function delegationSummaryText(text: string, redact: (text: string) => string) {
  return mapCode(redact(text), (part, code) => {
    const masked = part
      .replace(localUrl, urlMarker)
      .replace(knownTokens, credentialMarker)
      .replace(bearer, `$1${credentialMarker}`)
      .replace(quotedSecret, `$1$2${credentialMarker}$2`);
    return maskPaths(code ? masked : masked.replace(bareSecret, `$1${credentialMarker}`), code);
  });
}
