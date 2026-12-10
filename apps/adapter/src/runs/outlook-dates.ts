// Date ranges for the Outlook tools, in the owner's local time zone (this PC's zone; Asia/Taipei for the owner).
// "yesterday" is the local calendar day before today, from local midnight to local midnight, converted to UTC instants.

export type LocalDay = { year: number; month: number; day: number };
export const outlookRanges = ['today', 'yesterday', 'tomorrow', 'this-week', 'last-week', 'next-7-days', 'last-7-days',
  'last-30-days', 'this-month', 'last-month', 'last-365-days'] as const;
export type OutlookRange = typeof outlookRanges[number];
export type ResolvedRange = { start: number; end: number; label: { from: string; to: string; timeZone: string } };

const pad = (value: number, size = 2) => String(value).padStart(size, '0');
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string) {
  let format = formatters.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit' });
    formatters.set(timeZone, format);
  }
  return format;
}

/** The local wall-clock parts of an instant in a time zone. */
export function zonedParts(at: number, timeZone: string) {
  const parts = Object.fromEntries(formatter(timeZone).formatToParts(new Date(at))
    .filter(part => part.type !== 'literal').map(part => [part.type, Number(part.value)]));
  return { year: parts.year, month: parts.month, day: parts.day, hour: parts.hour % 24, minute: parts.minute, second: parts.second };
}

function offset(at: number, timeZone: string) {
  const local = zonedParts(at, timeZone);
  return Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second) - Math.floor(at / 1000) * 1000;
}

/** The UTC instant of a local wall-clock time in a time zone (DST-safe for the zones OEP runs in). */
export function zonedInstant(day: LocalDay, timeZone: string, hour = 0, minute = 0) {
  const wall = Date.UTC(day.year, day.month - 1, day.day, hour, minute);
  const first = wall - offset(wall, timeZone);
  return wall - offset(first, timeZone);
}

export const localDay = (at: number, timeZone: string): LocalDay => {
  const { year, month, day } = zonedParts(at, timeZone);
  return { year, month, day };
};

export function addDays(day: LocalDay, days: number): LocalDay {
  const date = new Date(Date.UTC(day.year, day.month - 1, day.day + days));
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() };
}

const dayText = (day: LocalDay) => `${pad(day.year, 4)}-${pad(day.month)}-${pad(day.day)}`;

/** An instant as local `YYYY-MM-DD HH:mm` in the time zone. */
export function localTime(at: number, timeZone: string) {
  const parts = zonedParts(at, timeZone);
  return `${dayText(parts)} ${pad(parts.hour)}:${pad(parts.minute)}`;
}

function realDay(year: number, month: number, day: number): LocalDay | undefined {
  if (!Number.isInteger(year) || year < 1900 || year > 2200 || month < 1 || month > 12 || day < 1 || day > 31) return;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCMonth() === month - 1 ? { year, month, day } : undefined;
}

const relativeWords: Record<string, number> = { 今天: 0, 今日: 0, 昨天: -1, 昨日: -1, 前天: -2, 明天: 1, 明日: 1, 後天: 2,
  today: 0, yesterday: -1, tomorrow: 1 };

/**
 * A local date (optionally with a 24-hour time) as the owner or the model writes it: 2026-12-09, 2026/12/9, 2026.12.09,
 * 2026年12月9日, 民國115年12月9日, 12月9日 or 12/9 (this year), 今天, 昨天, 前天, 明天 and the same with HH:mm.
 */
export function parseLocalDate(text: string, today: LocalDay): { day: LocalDay; hour?: number; minute?: number } | undefined {
  const value = text.normalize('NFKC').trim().replace(/\s+/g, ' ');
  const timed = /^(.*?)(?:[ T]|\s*)(\d{1,2}):(\d{2})$/.exec(value);
  const word = (timed ? timed[1] : value).trim().replace(/\s+/g, '').toLowerCase();
  const datePart = word.replace(/[日號号]$/, '');
  let day: LocalDay | undefined;
  if (Object.hasOwn(relativeWords, word)) day = addDays(today, relativeWords[word]);
  let match: RegExpExecArray | null;
  if (!day && (match = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})$/.exec(datePart))) day = realDay(+match[1], +match[2], +match[3]);
  if (!day && (match = /^(?:民國|民国)(\d{2,3})年(\d{1,2})月(\d{1,2})$/.exec(datePart))) day = realDay(+match[1] + 1911, +match[2], +match[3]);
  if (!day && (match = /^(\d{1,2})[/月](\d{1,2})$/.exec(datePart))) day = realDay(today.year, +match[1], +match[2]);
  if (!day) return;
  if (!timed) return { day };
  const hour = Number(timed[2]), minute = Number(timed[3]);
  return hour < 24 && minute < 60 ? { day, hour, minute } : undefined;
}

/**
 * The UTC range of a preset or of `from`/`to` local dates (`to` inclusive when it is a date, exclusive when it has a time).
 * Weeks start on Monday. Returns undefined for unreadable input.
 */
export function resolveRange(input: { range?: unknown; from?: unknown; to?: unknown }, now: number, timeZone: string,
  fallback: OutlookRange): ResolvedRange | undefined {
  const today = localDay(now, timeZone);
  let first: LocalDay, last: LocalDay;
  let start: number | undefined, end: number | undefined;
  if (input.range !== undefined || input.from === undefined && input.to === undefined) {
    if (input.from !== undefined || input.to !== undefined) return;
    const range = input.range ?? fallback;
    if (typeof range !== 'string' || !(outlookRanges as readonly string[]).includes(range)) return;
    const weekday = (new Date(Date.UTC(today.year, today.month - 1, today.day)).getUTCDay() + 6) % 7;
    const monthStart = { ...today, day: 1 };
    const spans: Record<OutlookRange, [LocalDay, LocalDay]> = {
      today: [today, today], yesterday: [addDays(today, -1), addDays(today, -1)], tomorrow: [addDays(today, 1), addDays(today, 1)],
      'this-week': [addDays(today, -weekday), addDays(today, 6 - weekday)],
      'last-week': [addDays(today, -weekday - 7), addDays(today, -weekday - 1)],
      'next-7-days': [today, addDays(today, 6)], 'last-7-days': [addDays(today, -6), today], 'last-30-days': [addDays(today, -29), today],
      'last-365-days': [addDays(today, -364), today],
      'this-month': [monthStart, addDays({ ...addDays(monthStart, 32), day: 1 }, -1)],
      'last-month': [{ ...addDays(monthStart, -1), day: 1 }, addDays(monthStart, -1)],
    };
    [first, last] = spans[range as OutlookRange];
  } else {
    const parse = (value: unknown) => typeof value === 'string' && value.length <= 40 ? parseLocalDate(value, today) : undefined;
    const from = input.from === undefined ? undefined : parse(input.from);
    const to = input.to === undefined ? undefined : parse(input.to);
    if (input.from !== undefined && !from || input.to !== undefined && !to) return;
    first = from?.day ?? addDays(to!.day, -6);
    last = to?.day ?? today;
    if (from?.hour !== undefined) start = zonedInstant(from.day, timeZone, from.hour, from.minute);
    if (to?.hour !== undefined) end = zonedInstant(to.day, timeZone, to.hour, to.minute);
  }
  start ??= zonedInstant(first, timeZone);
  end ??= zonedInstant(addDays(last, 1), timeZone);
  if (!(end > start) || end - start > 400 * 86_400_000) return;
  return { start, end, label: { from: localTime(start, timeZone), to: localTime(end, timeZone), timeZone } };
}

/** This PC's time zone: the owner's local zone. */
export const systemTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
