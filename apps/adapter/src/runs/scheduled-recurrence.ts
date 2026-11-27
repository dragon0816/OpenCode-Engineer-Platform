export const scheduleMinute = 60_000;
export const retryWindow = 24 * 60 * scheduleMinute;
const day = retryWindow;

export type Recurrence = { zone: string; start?: string; end?: string } & (
  { kind: 'once'; date: string; time: string } | { kind: 'daily'; time: string } |
  { kind: 'weekly'; days: number[]; time: string } | { kind: 'monthly'; day: number; time: string } |
  { kind: 'interval'; hours: number });
export type Occurrence = { key: string; at: number };

function clock(zone: string) {
  if (!/^[A-Za-z][A-Za-z0-9_+/-]{0,79}$/.test(zone)) throw new Error('Invalid time zone');
  return new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
}

function civil(value: unknown): value is string {
  if (typeof value !== 'string' || !/^[2-9]\d{3}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value;
}

function integer(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

export function recurrence(input: unknown): Recurrence {
  if (!input || typeof input !== 'object') throw new Error('Invalid schedule');
  const { kind, zone, start, end, time, date, days, day, hours } = input as Record<string, unknown>;
  if (typeof zone !== 'string' || start !== undefined && !civil(start) || end !== undefined && !civil(end) ||
      typeof start === 'string' && typeof end === 'string' && start > end) throw new Error('Invalid schedule dates');
  const bounds = { zone: clock(zone).resolvedOptions().timeZone, start: start as string | undefined, end: end as string | undefined };
  if (kind === 'interval' && integer(hours, 1, 8760)) return { ...bounds, kind, hours };
  if (typeof time === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) {
    if (kind === 'once' && civil(date) && (!bounds.start || date >= bounds.start) && (!bounds.end || date <= bounds.end)) {
      return { ...bounds, kind, time, date };
    }
    if (kind === 'daily') return { ...bounds, kind, time };
    if (kind === 'weekly' && Array.isArray(days) && days.length && days.length <= 7 && days.every(value => integer(value, 0, 6))) {
      return { ...bounds, kind, time, days: [...new Set<number>(days)].sort((a, b) => a - b) };
    }
    if (kind === 'monthly' && integer(day, 1, 31)) return { ...bounds, kind, time, day };
  }
  throw new Error('Invalid schedule time');
}

const wall = (format: Intl.DateTimeFormat, at: number) => format.format(at).replace(', ', 'T');
const asUtc = (value: string) => Date.parse(value + 'Z');
const dateKey = (at: number) => new Date(at).toISOString().slice(0, 10);

// Consider each offset around a transition. Repeated times use the earlier instant.
// If a clock jumps over the selected time, shift forward by the size of the gap.
function instant(format: Intl.DateTimeFormat, local: string) {
  const target = asUtc(local);
  const offsets = new Set([-day, 0, day].map(shift => asUtc(wall(format, target + shift)) - (target + shift)));
  const candidates = [...offsets].map(offset => target - offset).sort((a, b) => a - b);
  return candidates.find(at => wall(format, at) === local) ?? candidates.find(at => wall(format, at) > local)!;
}

export function* occurrences(rule: Recurrence, anchor: number, from: number, through: number): Generator<Occurrence> {
  from = Math.max(from, Math.ceil(anchor / scheduleMinute) * scheduleMinute);
  if (through < from) return;
  const format = clock(rule.zone);
  if (rule.kind === 'interval') {
    const period = rule.hours * 60 * scheduleMinute;
    const base = rule.start ? instant(format, rule.start + 'T00:00') : Math.ceil(anchor / scheduleMinute) * scheduleMinute;
    const first = base + Math.max(rule.start ? 0 : 1, Math.ceil((from - base) / period)) * period;
    for (let at = first; at <= through; at += period) {
      if (rule.end && wall(format, at).slice(0, 10) > rule.end) return;
      yield { key: String(at), at };
    }
    return;
  }
  const firstDate = wall(format, from).slice(0, 10);
  const lastDate = wall(format, through).slice(0, 10);
  const first = Date.parse([firstDate, rule.start ?? '', rule.kind === 'once' ? rule.date : ''].sort().at(-1)!);
  const last = Date.parse([lastDate, rule.end ?? lastDate, rule.kind === 'once' ? rule.date : lastDate].sort()[0]);
  for (let candidate = first; candidate <= last; candidate += day) {
    const date = new Date(candidate);
    if (rule.kind === 'weekly' && !rule.days.includes(date.getUTCDay())) continue;
    if (rule.kind === 'monthly' && date.getUTCDate() !== Math.min(rule.day,
      new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate())) continue;
    const key = dateKey(candidate) + 'T' + rule.time;
    const at = instant(format, key);
    if (at >= from && at <= through) yield { key, at };
  }
}

export function nextOccurrence(rule: Recurrence, anchor: number, after: number) {
  const from = Math.max(after + 1, rule.start ? Date.parse(rule.start) - day : 0,
    rule.kind === 'once' ? Date.parse(rule.date) - day : 0);
  return occurrences(rule, anchor, from, from + 368 * day).next().value as Occurrence | undefined;
}
