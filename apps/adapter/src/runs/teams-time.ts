// The time a Teams chat list row shows, as text (DECISIONS 2026-12-11 "Teams selectors for the real page"). The live
// list's `<time>` elements carry no `datetime`, so the text Teams shows is read in this PC's time zone:
// - today: a time only, "10:32 AM", "22:05", 「上午 10:32」, 「下午3:05」;
// - yesterday: "Yesterday", 「昨天」 (optionally with a time);
// - the last week: a weekday, "Mon", "Monday", 「週一」, 「星期一」, 「周一」, 「禮拜一」 (the latest such day before today);
// - older: a date, "12/3" or 「12月3日」 (this year, or last year when that day is still ahead), "12/3/2025" (en-US
//   month/day/year), "2025/12/3", "2025-12-03" or 「2025年12月3日」, optionally followed by a time.
// Text that fits none of these is left as text, and so are future or ambiguous words (Tomorrow, 明天, 明日, 後天, 前天)
// and 民國 dates (DECISIONS "Teams trigger, shown times and message rows"). Dates without a time are day-precise, never
// shown as midnight.
import { addDays, localDay, zonedInstant, type LocalDay } from './outlook-dates.ts';

export type ShownTime = { at: number; precision: 'minute' | 'day' };

const weekdays: Record<string, number> = {
  sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2, wed: 3, wednesday: 3, thu: 4, thur: 4, thurs: 4,
  thursday: 4, fri: 5, friday: 5, sat: 6, saturday: 6,
};
const chineseDays: Record<string, number> = { 日: 0, 天: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6 };
const yesterdayWords = new Set(['yesterday', '昨天', '昨日']);
const todayWords = new Set(['today', '今天', '今日']);

/** A clock time at the end of the text: "10:32 AM", "10:32am", "22:05", 「上午 10:32」, 「下午3:05」. */
function clock(text: string): { rest: string; hour: number; minute: number } | undefined {
  const english = /^(.*?)\s*(\d{1,2}):(\d{2})\s*([ap])\.?\s*m\.?$/i.exec(text);
  if (english) {
    const hour = Number(english[2]), minute = Number(english[3]);
    if (hour < 1 || hour > 12 || minute > 59) return;
    const pm = english[4].toLowerCase() === 'p';
    return { rest: english[1].trim(), hour: hour % 12 + (pm ? 12 : 0), minute };
  }
  const chinese = /^(.*?)\s*(上午|早上|凌晨|中午|下午|晚上)\s*(\d{1,2}):(\d{2})$/.exec(text);
  if (chinese) {
    const hour = Number(chinese[3]), minute = Number(chinese[4]);
    if (hour > 12 || minute > 59) return;
    const period = chinese[2];
    // 上午 12:05 is just after midnight; 中午 12:10 is noon and 中午 1:00 is 13:00; 下午/晚上 add 12 hours.
    const hours = period === '中午' ? (hour >= 11 ? hour : hour + 12) : period === '下午' || period === '晚上' ? (hour < 12 ? hour + 12 : hour)
      : hour === 12 ? 0 : hour;
    return { rest: chinese[1].trim(), hour: hours, minute };
  }
  const plain = /^(.*?)\s*(\d{1,2}):(\d{2})$/.exec(text);
  if (plain) {
    const hour = Number(plain[2]), minute = Number(plain[3]);
    if (hour > 23 || minute > 59) return;
    return { rest: plain[1].trim(), hour, minute };
  }
  return undefined;
}

/** The day a date or day word names, relative to today (undefined: not a day Teams shows). */
function dayOf(text: string, today: LocalDay): LocalDay | undefined {
  const word = text.toLowerCase().replace(/[,.]$/, '');
  if (todayWords.has(word)) return today;
  if (yesterdayWords.has(word)) return addDays(today, -1);
  const weekday = Object.hasOwn(weekdays, word) ? weekdays[word] :
    /^(?:星期|週|周|禮拜|礼拜)([日天一二三四五六])$/.exec(word)?.[1];
  if (weekday !== undefined) {
    const wanted = typeof weekday === 'number' ? weekday : chineseDays[weekday];
    const current = new Date(Date.UTC(today.year, today.month - 1, today.day)).getUTCDay();
    // The latest such day before today: Teams shows a time, not a weekday, for today.
    return addDays(today, -((current - wanted + 7) % 7 || 7));
  }
  // Only the date forms Teams shows. Future or ambiguous words (Tomorrow, 明天, 明日, 後天, 前天) and 民國 dates are not
  // list times: they are refused, never mapped to some past day.
  let match: RegExpExecArray | null;
  // en-US month/day/year.
  if ((match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(word))) return realDay(+match[3], +match[1], +match[2]);
  if ((match = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(word) ?? /^(\d{4})年(\d{1,2})月(\d{1,2})[日號号]?$/.exec(word))) {
    return realDay(+match[1], +match[2], +match[3]);
  }
  match = /^(\d{1,2})\/(\d{1,2})$/.exec(word) ?? /^(\d{1,2})月(\d{1,2})[日號号]?$/.exec(word);
  if (!match) return;
  const month = +match[1], date = +match[2];
  // A month and day without a year that is still ahead is last year's (the list shows only past activity). The day is
  // checked in the year it lands in: 2/29 that falls in a year without one is refused, never read as 3/1.
  const ahead = Date.UTC(today.year, month - 1, date) > Date.UTC(today.year, today.month - 1, today.day);
  return realDay(ahead ? today.year - 1 : today.year, month, date);
}

/** A calendar day that exists (no rollover: 2/30 and 2/29 of a common year are not days). */
function realDay(year: number, month: number, day: number): LocalDay | undefined {
  if (month < 1 || month > 12 || day < 1 || day > 31) return;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? { year, month, day } : undefined;
}

/** The instant a chat list row's shown time names, in the time zone; undefined when the text is not one Teams shows. */
export function parseShownTime(shown: string, now: number, timeZone: string): ShownTime | undefined {
  const text = shown.normalize('NFKC').replace(/\s+/g, ' ').trim();
  if (!text || text.length > 40) return;
  const today = localDay(now, timeZone);
  const timed = clock(text);
  if (timed) {
    const day = timed.rest ? dayOf(timed.rest, today) : today;
    return day ? { at: zonedInstant(day, timeZone, timed.hour, timed.minute), precision: 'minute' } : undefined;
  }
  const day = dayOf(text, today);
  return day ? { at: zonedInstant(day, timeZone), precision: 'day' } : undefined;
}
