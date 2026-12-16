import { safeUrl } from './browser-actions.ts';

/**
 * Masks local filesystem paths in text that leaves a conversation (a tool card, a delegation summary, a helper's error).
 *
 * Only a path that names a place on this computer or on a file server is masked:
 * - a drive-letter path with at least one name after the root (`C:\Users\name\file.py`, `D:/work/a b/c.txt`), also as it
 *   is written in JSON (`C:\/Users\/name`);
 * - a UNC path with a server and a share (`\\server\share\folder`), also in its long form (`\\?\UNC\server\share`);
 * - a user profile written the Unix way (`/Users/name`, `/home/name/...`, `/root/...`, `/c/Users/name/...`,
 *   `/mnt/c/Users/...`);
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
// The last name of a path. Text goes on after it, so a space ends it, with one exception: a folder name of several
// capitalized words (`My Documents`, `Team Share`, `Ada Lovelace`). It does not go on after a file name (`calc.py Then`),
// and a number on its own is never part of it (`calc 3 / 4`). Nor is the drive letter of the next path (`C:\x D:\y`): a
// word right before a colon is not taken, so the next path is masked as a path of its own.
const extension = String.raw`\.[A-Za-z][A-Za-z0-9]{0,4}`;
const last = String.raw`${name}+(?:(?<!${extension}[.,;!)\]}]*)[ \t](?!\d+(?:\.\d+)?(?![\w.]))[A-Z0-9]${name}*(?!${name}|:))*`;
// A forward slash, also as JSON writes it (`\/`).
const slash = String.raw`(?:\\?/)+`;

// A path in quotes is the whole quoted text: `"C:\Users\Ada Lovelace\notes final.txt"`.
// It starts as a drive or as a server with a share: `"\\d+\\.\\d+"` and `"\\alpha\\beta"` are not paths.
const server = String.raw`[A-Za-z0-9][A-Za-z0-9._-]+`;
const root = String.raw`(?:[A-Za-z]:(?:\\+|${slash})${name}|\\{2}(?:\?\\UNC\\)?(?!\\)${server}\\(?!\\)${name}|` +
  String.raw`\\{4}(?:\?\\{2}UNC\\{2})?(?!\\)${server}\\{2}(?!\\)${name})`;
const quoted = ['"', "'", '\u0060'].map(quote => String.raw`(?<=${quote})${root}[^${quote}\r\n]*(?=${quote})`);

const patterns = {
  // The separator after the drive decides the style, so `C:\work\a.py 3/4` ends at `a.py`.
  driveBackslash: String.raw`${before}[A-Za-z]:\\+(?:${spaced}\\+)*${last}`,
  driveSlash: String.raw`${before}[A-Za-z]:${slash}(?:${spaced}${slash})*${last}`,
  // `\\?\UNC\server\share`, plain and as it is written inside a string literal.
  uncLongEscaped: String.raw`(?<![\\\w:])\\{4}\?\\{2}UNC\\{2}(?!\\)${name}+(?:\\{2}(?!\\)${spaced}(?=\\{2}))*\\{2}(?!\\)${last}`,
  uncLong: String.raw`(?<![\\\w:])\\{2}\?\\UNC\\(?!\\)${name}+(?:\\(?!\\)${spaced}(?=\\))*\\(?!\\)${last}`,
  // `\\\\server\\share` as it is written inside a string literal. Checked before the plain form.
  uncEscaped: String.raw`(?<![\\\w:])\\{4}(?!\\)[A-Za-z0-9][A-Za-z0-9._-]+(?:\\{2}(?!\\)${spaced}(?=\\{2}))*\\{2}(?!\\)${last}`,
  // One backslash between the parts, so `\\alpha\\beta` and `\\d\\w` in a string are not taken for a server and a share.
  unc: String.raw`(?<![\\\w:])\\{2}(?!\\)[A-Za-z0-9][A-Za-z0-9._-]+(?:\\(?!\\)${spaced}(?=\\))*\\(?!\\)${last}`,
  mountedProfile: String.raw`${alone}(?:/mnt)?/[A-Za-z]/[Uu]sers/${name}+(?:/${name}+)*`,
  // `/Users/name` is a profile wherever it stands (routes are written `/users/`), and so is anything below `/root`.
  users: String.raw`${alone}/Users/${name}+(?:/${name}+)*`,
  rootHome: String.raw`${alone}/root/${name}+(?:/${name}+)*`,
  // The profile folder and something in it, so a route such as `/home/dashboard` stays.
  profile: String.raw`${alone}/home/${name}+(?:/${name}+)+`,
  // In a tool's output `/home/name` is a path; there it is masked on its own too.
  bareProfile: String.raw`${alone}/(?:home/${name}+|root)(?:/${name}+)*`,
  home: String.raw`${alone}~[\\/]${name}+(?:[\\/]${name}+)*`,
};

const absoluteSource = [...quoted, patterns.driveBackslash, patterns.driveSlash, patterns.uncLongEscaped, patterns.uncLong,
  patterns.uncEscaped, patterns.unc, patterns.mountedProfile, patterns.users, patterns.rootHome, patterns.profile].join('|');
const rules = {
  code: new RegExp(absoluteSource, 'g'),
  prose: new RegExp(absoluteSource + '|' + patterns.home, 'g'),
  strictCode: new RegExp(absoluteSource + '|' + patterns.bareProfile, 'g'),
  strictProse: new RegExp(absoluteSource + '|' + patterns.bareProfile + '|' + patterns.home, 'g'),
};

// Punctuation that ends a sentence or closes a bracket belongs to the text around the path.
const trailing = /[.,;!)\]}]+$/;

/**
 * Folders whose paths an assistant must be able to use as written: the folders of the conversation's own project and the
 * Application SDK that ships inside OEP (field report on 1.0.56). A sub-agent's result or a handoff that named
 * `C:\work\demo\app.py` reached the orchestrator as 〔路徑已遮蔽〕, and the orchestrator then ran that marker as part of its
 * next command. Only text an assistant receives keeps these paths (`delegationSummaryText`, given the roots of the
 * conversation it goes to); what OEP shows (`redactLocalPaths`) does not, and neither does text without a conversation.
 */
let usableRoots: (session: string) => readonly string[] = () => [];

/** Registers how the usable roots of one web conversation are found (its project's folders and the bundled SDK). */
export function setUsablePathRoots(roots: (session: string) => readonly string[]) { usableRoots = roots; }

/**
 * The usable roots of one web conversation, so the assistant of one project never receives another project's paths
 * unmasked. Without a conversation (an error the owner reads, a channel conversation) nothing is usable.
 */
export function usablePathRoots(session: string | undefined) { return session ? usableRoots(session) : []; }

/** A path in a common form for comparison: JSON escapes undone, one backslash between names, lower case, no trailing separator. */
function comparable(path: string) {
  return path.replaceAll('\\/', '/').replace(/[\\/]+/g, '\\').replace(/\\$/, '').toLowerCase();
}

// A usable root names at least one folder below a drive (`c:\work`) or a share (`\server\share`): a bare drive never counts.
const rootShape = /^(?:[a-z]:\\[^\\]|\\[^\\]+\\[^\\]+)/;
// `.` and `..` (and `...`, which Windows also resolves) climb out of a root that the text seems to stay in.
const dotsOnly = /^\.+$/;
// What one path inside a root never holds after the root, and what shows that a second path, a list of paths or an option
// follows in the same match: a character Windows forbids in a name (`;` separates PATH entries, `:` follows another
// drive), a quote, a name that starts or ends with a space (`a.py C:\x`, `a.py /home/x`), a name that ends where an
// option's value or a list starts (`--out=`, `a.py,`), and `~` alone (a home folder).
const foreign = /[;:*?"<>|'\u0060]/;
const joined = /^\s|[\s=,]$|(?:^|[\s=,])~$/;

/**
 * True when `path` is exactly one path that is one of `roots` or lies inside one: whole names (`C:\work\demo2` is not in
 * `C:\work\demo`), no `.` or `..` name (`C:\work\demo\..\..\Users` leaves it), and nothing after the root that can start
 * another path. A quoted command line or a PATH value that only starts inside the root is not kept: it is masked whole.
 */
export function insideUsableRoot(path: string, roots: readonly string[]) {
  const value = comparable(path);
  if (value.split('\\').some(name => dotsOnly.test(name))) return false;
  return roots.some(root => {
    const base = comparable(root);
    if (!rootShape.test(base) || base.split('\\').some(name => dotsOnly.test(name))) return false;
    if (value !== base && !value.startsWith(base + '\\')) return false;
    const rest = value.slice(base.length + 1);
    return !foreign.test(rest) && rest.split('\\').every(name => !joined.test(name));
  });
}

// The text right after a path match up to the next space or quote: a pattern can stop in the middle of what is written as
// one path (`C:\work\demo\x C:\Users\y` stops at `x C`, `C:/work/demo/a\..\..\Users` at `a`).
const follow = /[^\s"'<>|\u0060]*/y;

function maskPaths(text: string, code: boolean, strict = false, keep: readonly string[] = []) {
  const rule = strict ? (code ? rules.strictCode : rules.strictProse) : code ? rules.code : rules.prose;
  return text.replace(rule, (match: string, offset: number) => {
    const tail = trailing.exec(match)?.[0] ?? '';
    if (!keep.length) return pathMarker + tail;
    follow.lastIndex = offset + match.length;
    const after = follow.exec(text)?.[0] ?? '';
    // A match is kept only when what is written as one path, its continuation included, lies inside a usable root.
    const path = after ? match + after.replace(trailing, '') : tail ? match.slice(0, -tail.length) : match;
    return insideUsableRoot(path, keep) ? match : pathMarker + tail;
  });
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

/**
 * Masks local paths in `text`. With `code` set to a boolean the whole text is treated as code or as prose. `strict` is
 * for a tool's output, where `/home/name` on its own is a path and not a route.
 */
export function redactLocalPaths(text: string, code?: boolean, strict = false) {
  return code === undefined ? mapCode(text, (part, inCode) => maskPaths(part, inCode, strict)) : maskPaths(text, code, strict);
}

export const urlMarker = '〔網址已遮蔽〕';
export const credentialMarker = '〔憑證已遮蔽〕';

const fileUrl = /\bfile:[^\s"'<>]+/gi;
const anyUrl = /\b(?:https?|wss?):\/\/[^\s"'<>\u0060]+/gi;
const localHost = /^(?:localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1?\])$/i;

/**
 * A URL as it may travel: a URL of this computer is masked whole (it can carry a pairing token or a port); one with a
 * user name or password, or with a query value named like a credential (a signed download link, a sign-in redirect),
 * keeps its address and loses those (`safeUrl`, the rule the browser operations use). Any other URL is left as written.
 */
function maskUrl(match: string) {
  const tail = trailing.exec(match)?.[0] ?? '';
  const value = tail ? match.slice(0, -tail.length) : match;
  const socket = /^ws/i.test(value);
  const url = URL.parse(socket ? value.replace(/^ws/i, 'http') : value);
  if (!url) return match;
  if (localHost.test(url.hostname)) return urlMarker + tail;
  const safe = safeUrl(url.href);
  const fragment = /[=&]/.test(url.hash) && /token|key|sig|secret|code|pass|auth|session|cred/i.test(url.hash);
  if (!url.username && !url.password && !safe.includes('=REDACTED') && !fragment) return match;
  return (socket ? safe.replace(/^http/, 'ws') : safe) + tail;
}

const knownTokens = /\b(?:sk[-_]|gh[pousr]_|github_pat_|xox[baprs]-)[a-z0-9_-]+\b|\beyJ[\w-]+\.[\w-]+\.[\w-]+\b/gi;
const bearer = /\b(bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi;
// `Authorization: Basic dXNlcjpwYXNz`, `"Authorization": "Digest ..."`: the value after the scheme.
const authorization = /\b(authorization["']?\s*[:=]\s*["']?(?:basic|bearer|digest|negotiate|ntlm|token|apikey)\s+)[A-Za-z0-9._~+/=-]{6,}/gi;

// Names that say "this is a credential" on their own, alone or as the end of a longer name (`MY_API_KEY`,
// `client_secret`, `X-API-Key`), and names that often are something else (`token` in a parser, `secret` in a title).
const strong = String.raw`(?:api|secret|private|access|signing|encryption|auth|license|subscription)[-_ ]?key|apikey|` +
  String.raw`(?:access|refresh|id|auth|session|bearer)[-_ ]?token|client[-_ ]?secret|password|passwd|pwd|credentials?`;
const weak = String.raw`token|secret|authorization`;
const named = (names: string) => String.raw`(?<![A-Za-z0-9])((?:[A-Za-z0-9]+[-_.])*(?:${names})["']?\s*[:=]\s*)`;
// `"client_secret": "GOCSPX-abcdefgh"`, `API_KEY = "abcd1234"`: a quoted value of eight characters or more (a passphrase
// has spaces). The statement stays a statement.
const quotedStrong = new RegExp(named(strong) + String.raw`(["'])[^"'\r\n]{8,}\2`, 'gi');
// `token = "Passw0rd123"`: for a name that often is something else, the value must also look like a secret (a letter and
// a digit), so `{"token": "NUMBER"}` and `secret = "confidential"` stay what they are.
const quotedWeak = new RegExp(named(weak) + String.raw`(["'])(?=[^"'\r\n]*[A-Za-z])(?=[^"'\r\n]*\d)[^"'\s]{8,}\2`, 'gi');
// `password: Passw0rd123` in prose: the same kind of value without quotes. The value is taken whole or not at all (the
// lookahead with the back-reference), so an expression is never cut in the middle (`password = hashed1.digest()`).
const bare = new RegExp(named(strong + '|' + weak) +
  String.raw`(?=((?=[A-Za-z0-9_+/=.~-]*[A-Za-z])(?=[A-Za-z0-9_+/=.~-]*\d)[A-Za-z0-9_+/=~-][A-Za-z0-9_+/=.~-]{7,}))\2(?![\w([])`, 'gi');
// In code a bare value is an expression (`token = tokens[i]`, `total = count1-count2`), with two exceptions that are
// written without quotes: a setting in a `.env` file or a shell line (`API_KEY=abcd1234`, upper case, no spaces around
// the sign, not a number, not another variable), and a request header (`X-API-Key: abcd1234`).
const envSetting = /(?<![A-Za-z0-9])((?:[A-Z0-9]+_)*(?:API_?KEY|ACCESS_?KEY|SECRET(?:_?KEY)?|PRIVATE_?KEY|TOKEN|PASSWORD|PASSWD|PWD|CREDENTIALS?)(?:_[A-Z0-9]+)*=)(?!\d+(?:\.\d+)?(?![^\s]))(?=([^\s"'()[\]{}$%<>,;]{6,}))\2(?![([])/g;
const header = /(?<![A-Za-z0-9])((?:x-)?(?:api[-_]?key|auth[-_]?token|access[-_]?token)\s*:\s*)(?=([^\s"',;()[\]{}]{6,}))\2(?![([])/gi;

/**
 * A delegated assistant's answer as its orchestrator receives it. `redact` removes the secrets OEP knows. Beyond that,
 * only what must not travel is masked, each as the value it is and never as the rest of its line: a local URL, the
 * credentials in a URL, a credential by its shape or as the value of a named setting or header, and a local path outside
 * `keep` (`usablePathRoots` of the conversation the text goes to). Public URLs, arithmetic, code and paths inside that
 * conversation's project folders or the bundled SDK stay, because the orchestrator works with them. Without `keep`, every
 * local path is masked.
 */
export function delegationSummaryText(text: string, redact: (text: string) => string, keep: readonly string[] = []) {
  return mapCode(redact(text), (part, code) => {
    const masked = part
      .replace(fileUrl, urlMarker)
      .replace(anyUrl, maskUrl)
      .replace(knownTokens, credentialMarker)
      .replace(authorization, `$1${credentialMarker}`)
      .replace(bearer, `$1${credentialMarker}`)
      .replace(quotedStrong, `$1$2${credentialMarker}$2`)
      .replace(quotedWeak, `$1$2${credentialMarker}$2`)
      .replace(header, `$1${credentialMarker}`);
    return maskPaths(code ? masked.replace(envSetting, `$1${credentialMarker}`) : masked.replace(bare, `$1${credentialMarker}`), code, false, keep);
  });
}

/** How much of a delegation's reply is kept, as for an external helper's reply (`external.reply`). */
export const delegationReplyLimit = 24_000;

/** A delegation's reply as it is kept and read again: sanitized first, then cut, so a cut never splits a secret open. */
export function keptDelegationReply(text: string, redact: (text: string) => string, keep: readonly string[] = []) {
  return delegationSummaryText(text, redact, keep).slice(0, delegationReplyLimit).toWellFormed();
}
