// The time a Teams chat list row shows, as text (DECISIONS 2026-12-11 "Teams selectors for the real page"). The live
// list's `<time>` elements carry no `datetime`, so the text Teams shows is read in this PC's time zone:
// - today: a time only, "10:32 AM", "22:05", 「上午 10:32」, 「下午3:05」;
// - yesterday: "Yesterday", 「昨天」 (optionally with a time);
// - the last week: a weekday, "Mon", "Monday", 「週一」, 「星期一」, 「周一」, 「禮拜一」 (the latest such day before today);
// - older: a date, "12/3" or 「12月3日」 (this year, or last year when that day is still ahead), "12/3/2025" (en-US
//   month/day/year), "2025/12/3", "2025-12-03" or 「2025年12月3日」, optionally followed by a time.
// Text that fits none of these is left as text. Dates without a time are day-precise, never shown as midnight.
import { addDays, localDay, parseLocalDate, zonedInstant, type LocalDay } from './outlook-dates.ts';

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
  // en-US month/day/year.
  const american = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(word);
  if (american) return parseLocalDate(`${american[3]}-${american[1]}-${american[2]}`, today)?.day;
  const parsed = parseLocalDate(word, today);
  if (!parsed || parsed.hour !== undefined) return;
  // A month and day without a year that is still ahead is last year's (the list shows only past activity).
  const yearless = !/\d{4}/.test(word);
  const ahead = Date.UTC(parsed.day.year, parsed.day.month - 1, parsed.day.day) > Date.UTC(today.year, today.month - 1, today.day);
  return yearless && ahead ? { ...parsed.day, year: parsed.day.year - 1 } : parsed.day;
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
