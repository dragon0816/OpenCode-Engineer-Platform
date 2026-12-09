import { redactLocalPaths } from './local-path-redaction.ts';
import { recentHelpError } from '../help/status.ts';

/**
 * De-identification for text that leaves this computer in a GitHub issue on a public repository (DECISIONS 2026-12-10).
 *
 * Two layers:
 * - the diagnostics summary is built from an allow-list: only fields whose value has a known safe shape (a status, a
 *   code from a fixed list, a count, a version) are copied, never raw logs or free text;
 * - every text that goes into the issue (the person's description, the model's rewrite, the summary itself) passes
 *   `deidentify`, which masks what could identify a person, a computer or a company.
 */

export type DeidentifyContext = {
  /** Windows account names on this computer (the signed-in user, the profile folder name). */
  userNames?: readonly string[];
  /** This computer's names (host name, COMPUTERNAME, the domain, the logon server). */
  hostNames?: readonly string[];
  /** Company names OEP knows (none in the public edition). */
  companyNames?: readonly string[];
  /** Host names of the configured Gateway. */
  gatewayHosts?: readonly string[];
  /** Masks the secrets OEP itself knows (the Gateway key and redaction markers). */
  redact?: (text: string) => string;
};

export const masks = {
  path: '[path]', user: '[user]', host: '[host]', ip: '[ip]', url: '[url]', email: '[email]', secret: '[secret]',
  credential: '[credential-name]', company: '[company]', gateway: '[gateway]',
} as const;

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Names shorter than three characters would mask ordinary words.
const usable = (values: readonly string[] = []) => [...new Set(values.map(value => value.trim()).filter(value => value.length >= 3))]
  .sort((a, b) => b.length - a.length);
const word = (value: string) => new RegExp(String.raw`(?<![\p{L}\p{N}_])${escape(value)}(?![\p{L}\p{N}_])`, 'giu');

const tlds = 'com|net|org|io|dev|app|ai|co|biz|info|cloud|local|lan|corp|internal|intra|intranet|home|site|online|tech|' +
  'tw|cn|hk|jp|kr|sg|de|uk|us|eu|fr|nl|in|au|ca';
// An IPv6 address, not a clock time (`10:30:45`): it has a hex letter, `::` or at least six groups.
const ipv6 = (match: string) => /[0-9a-f]/i.test(match) &&
  (/[a-f]/i.test(match.replace(/%\w+$/, '')) || match.includes('::') || match.split(':').length >= 6) ? masks.ip : match;
const patterns: [RegExp, string | ((match: string) => string)][] = [
  // A key block or a token by its shape.
  [/-----BEGIN [A-Z0-9 ]+-----[\s\S]*?(?:-----END [A-Z0-9 ]+-----|$)/g, masks.secret],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-(?:proj-)?[A-Za-z0-9_-]{16,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[A-Z0-9]{16}|AIza[A-Za-z0-9_-]{30,}|\d{7,12}:[A-Za-z0-9_-]{30,})\b/g, masks.secret],
  [/\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}\b/g, masks.secret],
  [/\b(bearer|basic|token|negotiate|ntlm)(\s+)[A-Za-z0-9._~+/=-]{12,}/gi, `$1$2${masks.secret}`],
  [/((?:api[-_ ]?key|apikey|access[-_ ]?key|secret|client[-_ ]?secret|password|passwd|pwd|passphrase|token|authorization|cookie|credential|session)s?["']?\s*[:=]\s*["']?)[^\s"',;]{4,}/gi, `$1${masks.secret}`],
  // Long hexadecimal or base64 runs (keys, hashes of secrets, cookies).
  [/\b[A-Fa-f0-9]{32,}\b/g, masks.secret],
  [/(?<![\w/+=-])(?=[A-Za-z0-9+/_-]*\d)(?=[A-Za-z0-9+/_-]*[A-Z])(?=[A-Za-z0-9+/_-]*[a-z])[A-Za-z0-9+/_-]{32,}={0,2}(?![\w/+=-])/g, masks.secret],
  // Windows Credential Manager names OEP uses (`OEP/Gateway/api-key`, `OEP_LITELLM_API_KEY`).
  [/\bOEP\/[A-Za-z0-9][\w./-]*/g, masks.credential],
  [/\bOEP_[A-Z0-9]+(?:_[A-Z0-9]+)+\b/g, masks.credential],
  [/\bLegacyGeneric:target=[^\s]+/gi, masks.credential],
  // Addresses.
  [/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, masks.email],
  [/\b(?:https?|wss?|ftp|file|smb|ldaps?):\/\/[^\s"'<>`)\]]+/gi, masks.url],
  [/\bwww\.[^\s"'<>`)\]]+/gi, masks.url],
  [/(?<![\w.])(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?::\d{1,5})?(?![\w.])/g, masks.ip],
  [/(?<![\w:])(?:[A-Fa-f0-9]{0,4}:){2,7}[A-Fa-f0-9]{0,4}(?:%\w+)?(?![\w:])/g, ipv6],
  [new RegExp(String.raw`(?<![\w.@-])(?=[a-z0-9.-]*[a-z])(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:${tlds})(?::\d{1,5})?(?![\w-]|\.[a-z0-9])`, 'gi'), masks.host],
  [/\blocalhost(?::\d{1,5})?\b/gi, masks.host],
  // Typical Windows machine names and `DOMAIN\user` sign-in names.
  [/\b(?:DESKTOP|LAPTOP|WIN|PC|NB|WS)-[A-Z0-9]{4,}\b/gi, masks.host],
  [/\b[A-Z][A-Z0-9-]{1,14}\\[A-Za-z0-9._-]{2,}\b/g, `${masks.host}\\${masks.user}`],
  // Company names by their legal form.
  [/[\p{Script=Han}A-Za-z0-9]{2,20}(?:股份有限公司|有限公司|企業社|集團)/gu, masks.company],
  [/\b(?:[A-Z][\w&-]*\s+){1,4}(?:Inc|Incorporated|Corp|Corporation|Co|Company|Ltd|Limited|LLC|LLP|GmbH|AG|S\.?A|PLC|Pte|K\.?K|Technologies|Technology|Systems|Holdings)\b\.?/g, masks.company],
];

/** Masks paths, people, computers, addresses, secrets, credential names and company names in `text`. */
export function deidentify(text: string, context: DeidentifyContext = {}) {
  let result = context.redact ? context.redact(text) : text;
  result = redactLocalPaths(result, false, true).replaceAll('〔路徑已遮蔽〕', masks.path);
  // A home-relative or Unix-style profile written without a drive.
  result = result.replace(/(?:^|(?<=[\s"'(=]))(?:~|%USERPROFILE%|%HOMEPATH%|\$HOME|\$env:USERPROFILE)(?:[\\/][^\s"'<>]*)?/gi, masks.path);
  for (const name of usable(context.gatewayHosts)) result = result.replace(word(name), masks.gateway);
  for (const [pattern, replacement] of patterns) {
    result = typeof replacement === 'string' ? result.replace(pattern, replacement) : result.replace(pattern, replacement);
  }
  for (const name of usable(context.companyNames)) result = result.replace(word(name), masks.company);
  for (const name of usable(context.hostNames)) result = result.replace(word(name), masks.host);
  for (const name of usable(context.userNames)) result = result.replace(word(name), masks.user);
  return result;
}

/** Raw Doctor report rows (`Doctor.report(...).files`) after its own allow-list projection. */
type DoctorDiagnostics = { diagnostics?: { area?: unknown; status?: unknown; reasonCodes?: unknown; values?: unknown; freshness?: unknown;
  items?: { status?: unknown; reasonCodes?: unknown; values?: unknown }[] }[] };
type DoctorEvents = { events?: { area?: unknown; minutesAgo?: unknown; code?: unknown }[] };

export type DiagnosticsSummary = {
  schemaVersion: 1;
  oepVersion?: string;
  areas: { area: string; status: string; failureClasses: string[]; counts: Record<string, number>; states: Record<string, string> }[];
  recentSteps: { area: string; step: string; minutesAgo: number }[];
  recentErrorCodes: string[];
};

const code = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const version = /^v?\d{1,5}\.\d{1,5}\.\d{1,5}(?:-[A-Za-z0-9.-]{1,48})?$/;
const statuses = ['ok', 'degraded', 'unavailable', 'unknown'];
const fieldName = /^[a-zA-Z][a-zA-Z0-9]{0,40}$/;
const codes = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && code.test(item)).slice(0, 12) : [];

/**
 * The diagnostics attached to a bug report: per Doctor area its status, failure classes (reason codes), counts and
 * enumerated states; the recent step names (Doctor events); and recent run error codes from a fixed list. Booleans,
 * counts and values of a fixed shape only. Areas that are fine and empty are left out to keep the issue short.
 */
export function diagnosticsSummary(diagnosticsJson: string, eventsJson: string, recentErrors: readonly unknown[] = []): DiagnosticsSummary {
  let diagnostics: DoctorDiagnostics = {};
  let events: DoctorEvents = {};
  try { diagnostics = JSON.parse(diagnosticsJson); } catch { /* An unreadable report attaches nothing. */ }
  try { events = JSON.parse(eventsJson); } catch { /* As above. */ }
  const areas: DiagnosticsSummary['areas'] = [];
  let oepVersion: string | undefined;
  for (const row of Array.isArray(diagnostics.diagnostics) ? diagnostics.diagnostics.slice(0, 32) : []) {
    if (typeof row.area !== 'string' || !code.test(row.area)) continue;
    const status = typeof row.status === 'string' && statuses.includes(row.status) ? row.status : 'unknown';
    const failureClasses = new Set(codes(row.reasonCodes));
    const counts: Record<string, number> = {};
    const states: Record<string, string> = {};
    const take = (values: unknown) => {
      if (!values || typeof values !== 'object') return;
      for (const [name, value] of Object.entries(values).slice(0, 64)) {
        if (!fieldName.test(name)) continue;
        if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) counts[name] = (counts[name] ?? 0) + Math.min(value, 100_000);
        else if (typeof value === 'boolean') states[name] = String(value);
        else if (typeof value === 'string' && (code.test(value) || version.test(value))) states[name] = value;
      }
    };
    take(row.values);
    for (const item of Array.isArray(row.items) ? row.items.slice(0, 25) : []) {
      for (const reason of codes(item.reasonCodes)) failureClasses.add(reason);
      if (item.status === 'degraded' || item.status === 'unavailable') counts[item.status + 'Items'] = (counts[item.status + 'Items'] ?? 0) + 1;
    }
    if (row.area === 'versions' && typeof states.oep === 'string' && version.test(states.oep)) oepVersion = states.oep;
    if (status === 'unknown' && !failureClasses.size && !Object.keys(counts).length && !Object.keys(states).length) continue;
    areas.push({ area: row.area, status, failureClasses: [...failureClasses].slice(0, 12), counts, states });
  }
  const recentSteps = (Array.isArray(events.events) ? events.events : []).flatMap(event =>
    typeof event.area === 'string' && code.test(event.area) && typeof event.code === 'string' && code.test(event.code) &&
    typeof event.minutesAgo === 'number' && Number.isSafeInteger(event.minutesAgo) && event.minutesAgo >= 0
      ? [{ area: event.area, step: event.code, minutesAgo: event.minutesAgo }] : []).slice(0, 20);
  const recentErrorCodes = [...new Set(recentErrors.map(recentHelpError).filter((value): value is NonNullable<typeof value> => Boolean(value)))]
    .slice(0, 12);
  return { schemaVersion: 1, ...(oepVersion && { oepVersion }), areas, recentSteps, recentErrorCodes };
}

/** The summary as Markdown for the issue body, de-identified once more as a second layer. */
export function diagnosticsMarkdown(summary: DiagnosticsSummary, context: DeidentifyContext = {}) {
  const lines: string[] = [];
  if (summary.oepVersion) lines.push(`OEP ${summary.oepVersion}`);
  for (const area of summary.areas) {
    const parts = [`${area.area}: ${area.status}`];
    if (area.failureClasses.length) parts.push(`failure classes ${area.failureClasses.join(', ')}`);
    const counts = Object.entries(area.counts).map(([name, value]) => `${name}=${value}`);
    if (counts.length) parts.push(`counts ${counts.join(', ')}`);
    const states = Object.entries(area.states).map(([name, value]) => `${name}=${value}`);
    if (states.length) parts.push(`states ${states.join(', ')}`);
    lines.push('- ' + parts.join('; '));
  }
  if (summary.recentSteps.length) {
    lines.push('', 'Recent steps (newest first):');
    for (const step of summary.recentSteps) lines.push(`- ${step.area}/${step.step} (${step.minutesAgo} min ago)`);
  }
  if (summary.recentErrorCodes.length) lines.push('', `Recent error codes: ${summary.recentErrorCodes.join(', ')}`);
  if (!lines.length) lines.push('No diagnostics observations were recorded.');
  return deidentify(lines.join('\n'), context);
}
