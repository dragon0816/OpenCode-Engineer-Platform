import { redactLocalPaths } from './local-path-redaction.ts';
import { recentHelpError } from '../help/status.ts';
import { doctorAllowList, doctorArea, type DoctorArea } from './doctor.ts';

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
  /**
   * Names OEP knows locally that may name a company, customer, product or project: Gateway domain labels, knowledge base
   * titles and domain labels, project folder names, assistant names and the Windows domain.
   */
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
const han = /\p{Script=Han}/u;
// Names shorter than three characters would mask ordinary words; a Chinese name may have two.
const usable = (values: readonly string[] = []) => [...new Set(values.map(value => value.trim())
  .filter(value => value.length >= 3 || value.length === 2 && han.test(value)))].sort((a, b) => b.length - a.length);
// A Chinese name sits inside running text without spaces, so it is masked wherever it appears. A mask (`[host]`) is never
// matched again.
const word = (value: string) => han.test(value) ? new RegExp(escape(value), 'gu')
  : new RegExp(String.raw`(?<![\p{L}\p{N}_\[])${escape(value)}(?![\p{L}\p{N}_\]])`, 'giu');

/*
 * Heuristics (DECISIONS addendum 2026-12-10 "issue report redaction hardening"). The repository is public, so the rules
 * err on masking: an ordinary word that looks like a host or a secret is masked too.
 */
// A final label that is a file extension makes a file name (`index.html`, `main.ts:12`), not a host.
const fileExtensions = new Set(('html htm xhtml js mjs cjs ts tsx jsx mts cts json jsonc md markdown txt log csv tsv xml yml yaml ' +
  'toml ini cfg conf config env lock exe dll sys msi msix bat cmd ps1 psm1 psd1 vbs sh py pyc rb go rs java kt cs cpp hpp cc ' +
  'h c css scss less svg png jpg jpeg gif bmp ico webp tif tiff pdf doc docx xls xlsx xlsm ppt pptx odt ods rtf zip gz tgz ' +
  '7z rar tar bz2 xz iso img bak tmp old db sqlite sqlite3 dat bin oepapp whl jar war nupkg vsix map wasm mp3 mp4 wav avi ' +
  'mov mkv eml msg').split(' '));
// A host name: labels joined by dots ending in a top-level label of 2–24 ASCII letters (any, not a fixed list), unless that
// label is a file extension or mixes upper and lower case (`store.agentList`, a code identifier).
const hostName = (match: string, tld: string) => fileExtensions.has(tld.toLowerCase()) ||
  tld !== tld.toLowerCase() && tld !== tld.toUpperCase() ? match : masks.host;
// `name:port` without a scheme (`intranet:8080`, `jira.acme:8443`); a file name with a line number and a few log words stay.
const logWords = 'error|err|line|ln|code|port|status|step|exit|pid|row|col|column|page|item|version|ver|count|total|time|timeout|' +
  'size|width|height|id|no|number|retry|attempt|try|level|phase|stage|part|chapter|section|figure|fig|table|tab';
const hostPort = (match: string, name: string) => {
  const last = name.split('.').at(-1)!;
  return name.includes('.') && fileExtensions.has(last.toLowerCase()) ? match : masks.host;
};
// An all-capital Windows (NetBIOS) computer name with a digit or a hyphen (`FILESRV01`, `RFLAB-PC7`), 3–15 characters.
// A plain lower-case name (`buildbox`) is left: it cannot be told from an ordinary word. Common technical terms stay.
const technicalTerms = /^(?:UTF|UCS|SHA|MD|ISO|IEC|IEEE|RFC|HTTP|HTTPS|TLS|SSL|IPV|IP|X|H|MP|AES|RSA|ECDSA|ED|WIN|WINDOWS|ARM|AMD|IA|BASE|OAUTH|COVID|PDF|USB|PCIE|DDR|LPDDR|HDMI|LTE|NR|GPT|CVE|CWE|ES|ECMA|PEP|CSS|HTML|W3C|SQL|TCP|UDP|DNS|PS|DIRECTX|OPENGL|VULKAN|ACPI|UEFI|TPM|WPA|WPA2|WIFI|BT|ISO|EN|ZH|JA|KO|DE|FR|NET|KB|MS|Q|P|S|V|R|E|F|G|K|M|T|W|Y|Z|A|B|C|D|L|N|O|U)-?\d+(?:-\d+)*$|^(?:WI-FI|ZH-TW|ZH-CN|ZH-HK|EN-US|EN-GB|JA-JP|KO-KR|DE-DE|FR-FR|UTF-8|UTF-16|E-MAIL|X-RAY|PRE-RELEASE|NON-ASCII|READ-ONLY|OPT-IN|OPT-OUT|CO-AUTHORED-BY|MIME-VERSION|CONTENT-TYPE|USER-AGENT|X-GITHUB-API-VERSION)$/;
const netbios = (match: string) => technicalTerms.test(match) ? match : masks.host;

// Words that name a secret, followed by its value. ASCII words need a word start; Chinese words do not.
const secretWords = String.raw`api[-_ ]?keys?|apikeys?|access[-_ ]?keys?|client[-_ ]?secrets?|secrets?|passwords?|passwd|pwd|` +
  String.raw`passphrase|tokens?|authorization|cookies?|credentials?|session[-_ ]?(?:ids?|keys?|tokens?)|sessions?|keys?`;
const secretWordsCjk = '密碼|密码|金鑰|金钥|密鑰|密钥|口令|令牌|權杖|通行碼|通行码';
// A secret value: printable ASCII up to a space, quote, comma or semicolon.
const secretValue = String.raw`[^\s"',;<>\u0080-￿]`;

// An IPv6 address, not a clock time (`10:30:45`): it has a hex letter, `::` or at least six groups.
const ipv6 = (match: string) => /[0-9a-f]/i.test(match) &&
  (/[a-f]/i.test(match.replace(/%\w+$/, '')) || match.includes('::') || match.split(':').length >= 6) ? masks.ip : match;
type Rule = [RegExp, string | ((match: string, ...groups: string[]) => string)];

// Run first, so a host name inside an address never splits it (`https://[gateway]/v1` read as `[url]]/v1`).
const addressRules: Rule[] = [
  [/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, masks.email],
  [/\b(?:https?|wss?|ftp|file|smb|ldaps?):\/\/[^\s"'<>`()[\]]+/gi, masks.url],
  [/\bwww\.[^\s"'<>`()[\]]+/gi, masks.url],
];
const rules: Rule[] = [
  // A key block or a token by its shape.
  [/-----BEGIN [A-Z0-9 ]+-----[\s\S]*?(?:-----END [A-Z0-9 ]+-----|$)/g, masks.secret],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-(?:proj-|ant-)?[A-Za-z0-9_-]{8,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[A-Z0-9]{16}|AIza[A-Za-z0-9_-]{30,}|\d{7,12}:[A-Za-z0-9_-]{30,})\b/g, masks.secret],
  [/\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}\b/g, masks.secret],
  [/\b(bearer|basic|token|negotiate|ntlm)(\s+)[A-Za-z0-9._~+/=-]{12,}/gi, `$1$2${masks.secret}`],
  // `key: value`, `pwd=value`, `密碼是 value`: any value after `:`, `=`, 是 or 為.
  [new RegExp(String.raw`((?<![A-Za-z])(?:${secretWords})["']?(?:\s*[:=：]\s*|\s*(?:是|為|为)\s*)["']?)${secretValue}{3,}`, 'gi'), `$1${masks.secret}`],
  // `pwd hunter2`: after a space only, the value needs a digit or a symbol so `token expired` stays readable.
  [new RegExp(String.raw`((?<![A-Za-z])(?:${secretWords})\s+)(?=${secretValue}*[\d!@#$%^&*+=?~])${secretValue}{4,}`, 'gi'), `$1${masks.secret}`],
  [new RegExp(String.raw`((?:${secretWordsCjk})\s*(?:[:=：]|是|為|为)?\s*["']?)${secretValue}{3,}`, 'g'), `$1${masks.secret}`],
  // Long hexadecimal runs (keys, hashes of secrets): 20 or more characters with a digit. A short Git SHA (7–12) stays.
  [/\b(?=[A-Fa-f0-9]*\d)[A-Fa-f0-9]{20,}\b/g, masks.secret],
  [/\b[A-Fa-f0-9]{32,}\b/g, masks.secret],
  [/(?<![\w/+=-])(?=[A-Za-z0-9+/_-]*\d)(?=[A-Za-z0-9+/_-]*[A-Z])(?=[A-Za-z0-9+/_-]*[a-z])[A-Za-z0-9+/_-]{32,}={0,2}(?![\w/+=-])/g, masks.secret],
  // Windows Credential Manager names OEP uses (`OEP/Gateway/api-key`, `OEP_LITELLM_API_KEY`).
  [/\bOEP\/[A-Za-z0-9][\w./-]*/g, masks.credential],
  [/\bOEP_[A-Z0-9]+(?:_[A-Z0-9]+)+\b/g, masks.credential],
  [/\bLegacyGeneric:target=[^\s]+/gi, masks.credential],
  // Addresses.
  [/(?<![\w.])(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?::\d{1,5})?(?![\w.])/g, masks.ip],
  [/(?<![\w:])(?:[A-Fa-f0-9]{0,4}:){2,7}[A-Fa-f0-9]{0,4}(?:%\w+)?(?![\w:])/g, ipv6],
  [new RegExp(String.raw`(?<![\w.@/\\:-])(?!(?:${logWords}):)([A-Za-z][A-Za-z0-9-]*(?:\.[A-Za-z0-9-]+)*):\d{2,5}(?![\w:.])`, 'gi'), hostPort],
  [/(?<![\w.@-])(?=[a-z0-9.-]*[a-z])(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+([a-z]{2,24})(?::\d{1,5})?(?![\w-]|\.[a-z0-9])/gi, hostName],
  [/\blocalhost(?::\d{1,5})?\b/gi, masks.host],
  // Typical Windows machine names and `DOMAIN\user` sign-in names (any case).
  [/\b(?:DESKTOP|LAPTOP|WIN|PC|NB|WS)-[A-Z0-9]{4,}\b/gi, masks.host],
  [/\b[A-Za-z][A-Za-z0-9-]{1,14}\\[A-Za-z0-9._-]{2,}\b/g, `${masks.host}\\${masks.user}`],
  [/(?<![\w-])[A-Z](?=[A-Z0-9-]*[\d-])[A-Z0-9-]{1,13}[A-Z0-9](?![\w-])/g, netbios],
  // Company names by their legal form.
  [/[\p{Script=Han}A-Za-z0-9]{2,20}(?:股份有限公司|有限公司|企業社|集團)/gu, masks.company],
  [/\b(?:[A-Z][\w&-]*\s+){1,4}(?:Inc|Incorporated|Corp|Corporation|Co|Company|Ltd|Limited|LLC|LLP|GmbH|AG|S\.?A|PLC|Pte|K\.?K|Technologies|Technology|Systems|Holdings)\b\.?/g, masks.company],
];
const apply = (text: string, list: Rule[]) => list.reduce((result, [pattern, replacement]) =>
  typeof replacement === 'string' ? result.replace(pattern, replacement) : result.replace(pattern, replacement as (match: string) => string), text);

/** Masks paths, people, computers, addresses, secrets, credential names and company names in `text`. */
export function deidentify(text: string, context: DeidentifyContext = {}) {
  let result = context.redact ? context.redact(text) : text;
  result = redactLocalPaths(result, false, true).replaceAll('〔路徑已遮蔽〕', masks.path);
  // A home-relative or Unix-style profile written without a drive.
  result = result.replace(/(?:^|(?<=[\s"'(=]))(?:~|%USERPROFILE%|%HOMEPATH%|\$HOME|\$env:USERPROFILE)(?:[\\/][^\s"'<>]*)?/gi, masks.path);
  result = apply(result, addressRules);
  for (const name of usable(context.gatewayHosts)) result = result.replace(word(name), masks.gateway);
  result = apply(result, rules);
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

const version = /^v?\d{1,5}\.\d{1,5}\.\d{1,5}(?:-[A-Za-z0-9.-]{1,48})?$/;
const codes = (area: DoctorArea, value: unknown) => Array.isArray(value)
  ? value.filter((item): item is string => Boolean(doctorAllowList.reason(area, item))).slice(0, 12) : [];

/**
 * The diagnostics attached to a bug report: per Doctor area its status, failure classes (reason codes), counts and
 * enumerated states; the recent step names (Doctor events); and recent run error codes from a fixed list. Only values
 * Doctor's own allow-lists accept are kept (its areas, statuses, reason codes, event codes, and per field a boolean, a
 * count, a version or one of its enumerated values), so a code-shaped name such as a computer or account name never
 * passes. Areas that are fine and empty are left out to keep the issue short.
 */
export function diagnosticsSummary(diagnosticsJson: string, eventsJson: string, recentErrors: readonly unknown[] = []): DiagnosticsSummary {
  let diagnostics: DoctorDiagnostics = {};
  let events: DoctorEvents = {};
  try { diagnostics = JSON.parse(diagnosticsJson); } catch { /* An unreadable report attaches nothing. */ }
  try { events = JSON.parse(eventsJson); } catch { /* As above. */ }
  const areas: DiagnosticsSummary['areas'] = [];
  let oepVersion: string | undefined;
  for (const row of Array.isArray(diagnostics.diagnostics) ? diagnostics.diagnostics.slice(0, 32) : []) {
    const area = row.area;
    if (!doctorArea(area)) continue;
    const status = doctorAllowList.status(row.status) ?? 'unknown';
    const failureClasses = new Set(codes(area, row.reasonCodes));
    const counts: Record<string, number> = {};
    const states: Record<string, string> = {};
    for (const [name, value] of Object.entries(doctorAllowList.values(area, row.values))) {
      if (typeof value === 'number') counts[name] = value;
      else states[name] = String(value);
    }
    for (const item of Array.isArray(row.items) ? row.items.slice(0, 25) : []) {
      for (const reason of codes(area, item.reasonCodes)) failureClasses.add(reason);
      if (item.status === 'degraded' || item.status === 'unavailable') counts[item.status + 'Items'] = (counts[item.status + 'Items'] ?? 0) + 1;
    }
    if (area === 'versions' && typeof states.oep === 'string' && version.test(states.oep)) oepVersion = states.oep;
    if (status === 'unknown' && !failureClasses.size && !Object.keys(counts).length && !Object.keys(states).length) continue;
    areas.push({ area, status, failureClasses: [...failureClasses].slice(0, 12), counts, states });
  }
  const recentSteps = (Array.isArray(events.events) ? events.events : []).flatMap(event =>
    doctorArea(event.area) && doctorAllowList.event(event.area, event.code) && typeof event.code === 'string' &&
    typeof event.minutesAgo === 'number' && Number.isSafeInteger(event.minutesAgo) && event.minutesAgo >= 0
      ? [{ area: event.area, step: event.code, minutesAgo: event.minutesAgo }] : []).slice(0, 20);
  const recentErrorCodes = [...new Set(recentErrors.map(recentHelpError).filter((value): value is NonNullable<typeof value> => Boolean(value)))]
    .slice(0, 12);
  return { schemaVersion: 1, ...(oepVersion && { oepVersion }), areas, recentSteps, recentErrorCodes };
}

/** A summary reduced to what Doctor's allow-lists accept: known areas, statuses, reason codes, fields and event codes. */
function allowListed(summary: DiagnosticsSummary): DiagnosticsSummary {
  const areas = (Array.isArray(summary.areas) ? summary.areas : []).flatMap(row => {
    if (!doctorArea(row?.area)) return [];
    const area = row.area;
    const values = doctorAllowList.values(area, { ...row.states && Object.fromEntries(Object.entries(row.states)
      .map(([name, value]) => [name, value === 'true' ? true : value === 'false' ? false : value])), ...row.counts });
    const counts: Record<string, number> = {};
    const states: Record<string, string> = {};
    for (const [name, value] of Object.entries(values)) {
      if (typeof value === 'number') counts[name] = value;
      else states[name] = String(value);
    }
    // Item tallies are OEP's own names, not Doctor fields.
    for (const name of ['degradedItems', 'unavailableItems']) {
      const value = row.counts?.[name];
      if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) counts[name] = Math.min(value, 100_000);
    }
    return [{ area, status: doctorAllowList.status(row.status) ?? 'unknown', failureClasses: codes(area, row.failureClasses), counts, states }];
  });
  const recentSteps = (Array.isArray(summary.recentSteps) ? summary.recentSteps : []).filter(step => doctorArea(step?.area) &&
    doctorAllowList.event(step.area, step.step) && Number.isSafeInteger(step.minutesAgo) && step.minutesAgo >= 0).slice(0, 20);
  const recentErrorCodes = (Array.isArray(summary.recentErrorCodes) ? summary.recentErrorCodes : [])
    .flatMap(value => recentHelpError(value) ?? []).slice(0, 12);
  const oepVersion = typeof summary.oepVersion === 'string' && version.test(summary.oepVersion) ? summary.oepVersion : undefined;
  return { schemaVersion: 1, ...(oepVersion && { oepVersion }), areas, recentSteps, recentErrorCodes };
}

/**
 * The summary as Markdown for the issue body. Every value is checked against Doctor's allow-lists again (a summary may
 * come from elsewhere than `diagnosticsSummary`) and the whole text then passes the full `deidentify`.
 */
export function diagnosticsMarkdown(input: DiagnosticsSummary, context: DeidentifyContext = {}) {
  const summary = allowListed(input);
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
