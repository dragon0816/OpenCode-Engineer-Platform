// Adapted from AEP weekly_report/{rules,plan,effort,mail,handlers}.py.
import { badCompanyInput, record, rows, string, type CompanyConnectors, type RecordValue } from './company-connectors.ts';
import { unassigned } from './company-weekly-chart.ts';

const dayMs = 86_400_000;
const day = (time: number) => new Date(time).toISOString().slice(0, 10);
const date = (value: unknown) => {
  const text = string(value, 10);
  const time = Date.parse(text);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || !Number.isFinite(time) || day(time) !== text) throw badCompanyInput();
  return time;
};

function weekStart(year: number) {
  const jan4 = Date.UTC(year, 0, 4);
  return jan4 - (new Date(jan4).getUTCDay() + 6) % 7 * dayMs;
}

export function weeklyWindow(input: RecordValue) {
  const now = new Date();
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const yearOfWeek = today >= weekStart(now.getFullYear() + 1) ? now.getFullYear() + 1 :
    today < weekStart(now.getFullYear()) ? now.getFullYear() - 1 : now.getFullYear();
  const currentWeek = yearOfWeek + '_' + (Math.floor((today - weekStart(yearOfWeek)) / (7 * dayMs)) + 1);
  const week = string(input.week ?? currentWeek, 12);
  const parts = /^(20\d{2})_(\d{1,2})W?$/i.exec(week.trim());
  if (!parts) throw badCompanyInput();
  const year = Number(parts[1]);
  const number = Number(parts[2]);
  const start = weekStart(year) + (number - 1) * 7 * dayMs;
  if (number < 1 || start >= weekStart(year + 1)) throw badCompanyInput();
  const since = input.since ? date(input.since) : start;
  const until = input.until ? date(input.until) : start + 6 * dayMs;
  const limit = input.max_issues ?? 40;
  if (until < since || until - since >= 31 * dayMs || !Number.isSafeInteger(limit) ||
      Number(limit) < 1 || Number(limit) > 100) throw badCompanyInput();
  return { week: `${year}_${String(number).padStart(2, '0')}W`, since: day(since), until: day(until), limit: Number(limit) };
}

const markers = {
  Completed: /^(?:complete(?:d)?(?: tasks?| items?| result)?|done)$/i,
  'In-progress': /^(?:in[- ]?progress|on[- ]?going)(?: tasks?)?$/i,
  'In-Completed': /^(?:in[- ]?complet(?:e|ed)|not completed)(?: tasks?)?$/i,
  Todo: /^(?:to[- ]?do|next steps?|next setp|pending|plan)$/i,
};
type Marker = keyof typeof markers;
const markerOrder = Object.keys(markers) as Marker[];
const bullet = /^[ \t]*(?:[-*•]+|\d+[.)])[ \t]*/;
const dateHeader = /^\s*\d{1,2}\s*\/\s*\d{1,2}\s*:?\s*$/;

function commentText(body: unknown, depth = 0): string {
  if (typeof body === 'string') return string(body, 16_000);
  if (depth > 12) throw badCompanyInput();
  const node = record(body);
  if (node.type === 'text') return string(node.text, 16_000);
  if (node.type === 'hardBreak') return '\n';
  const content = rows(node.content ?? [], 200, child => commentText(child, depth + 1)).join('');
  return string(content + (['paragraph', 'heading', 'listItem', 'codeBlock', 'blockquote'].includes(String(node.type)) ? '\n' : ''), 32_000);
}

export function issueComments(value: unknown, since: string, until: string, offsetMinutes: number) {
  const dates = new Map<string, Map<Marker, Set<string>>>();
  for (const raw of rows(value, 150, record)) {
    const time = Date.parse(string(raw.created, 64));
    if (!Number.isFinite(time)) throw badCompanyInput();
    const stamp = day(time + offsetMinutes * 60_000);
    if (stamp < since || stamp > until) continue;
    const groups = dates.get(stamp) ?? new Map<Marker, Set<string>>();
    dates.set(stamp, groups);
    let current: Marker | undefined;
    let firstLine = false;
    const append = (line: string) => {
      const cleaned = line.replace(bullet, '').trim();
      if (!current || !/[\p{L}\p{N}]/u.test(cleaned)) return;
      const found = groups.get(current) ?? new Set<string>();
      if (found.size < 20) found.add(cleaned);
      groups.set(current, found);
    };
    for (const line of commentText(raw.body).split(/\r?\n/u)) {
      const header = /^\s*(?:\[([^\]]+)\]\s*[:：]?\s*(.*)|([^:：]+)[:：]\s*(.*))$/u.exec(line);
      const label = header?.[1] ?? header?.[3] ?? line.trim();
      const marker = markerOrder.find(name => markers[name].test(label.trim()));
      if (marker) {
        current = marker;
        firstLine = true;
        append(header?.[2] ?? header?.[4] ?? '');
      } else if (dateHeader.test(line)) {
        if (!firstLine) current = undefined;
        firstLine = false;
      } else if (line.trim()) {
        append(line);
        firstLine = false;
      }
    }
  }
  const parts: string[] = [];
  for (const stamp of [...dates.keys()].sort().reverse()) {
    const groups = dates.get(stamp)!;
    if (!groups.size) continue;
    parts.push(Number(stamp.slice(5, 7)) + '/' + Number(stamp.slice(8, 10)) + ':');
    for (const name of markerOrder) {
      const lines = groups.get(name);
      if (lines?.size) parts.push('[' + name + ']', ...[...lines].map(line => '- ' + line));
    }
  }
  return parts.length ? string(parts.join('\n') + '\n', 16_000) : '';
}

const spaced = (value: unknown) => string(value ?? '', 120).normalize('NFC').replace(/\s+/gu, ' ').trim();
// The key two spellings of one name share: compatibility forms (full-width letters) and case folded, locale-independent.
const fold = (name: string) => name.normalize('NFKC').toLowerCase();
// A blank name, or one spelled unassigned in any case, is the Unassigned bucket.
const bucket = (value: unknown) => {
  const name = spaced(value);
  return !name || fold(name) === fold(unassigned) ? unassigned : name;
};
const normalize = (text: string) => text.split(/\r?\n/u).map(line => line.replace(/\s+/g, ' ').trim().toLowerCase()).filter(Boolean).join('\n');

export async function prepareWeekly(connectors: CompanyConnectors, profile: string, input: RecordValue, signal: AbortSignal) {
  const window = weeklyWindow(input);
  const [retrieved, existing] = await Promise.all([
    connectors.read('weekly.issues', profile, window, signal).then(record),
    connectors.read('weekly.workbook', profile, { week: window.week }, signal).then(record),
  ]);
  if (typeof retrieved.capped !== 'boolean') throw badCompanyInput();
  const offset = retrieved.offsetMinutes ?? 0;
  if (typeof offset !== 'number' || !Number.isInteger(offset) || Math.abs(offset) > 840) throw badCompanyInput();
  const revision = string(existing.revision, 256);
  const sheet = string(existing.sheet, 31);
  const seedSheet = string(existing.seedSheet ?? '', 31);
  if (!revision || !sheet || /[\\/*?:\[\]]/.test(sheet)) throw badCompanyInput();
  const oldRows = new Map(rows(existing.rows, 1000, raw => {
    const item = record(raw);
    return [string(item.key, 200), string(item.comments ?? '', 32_767)] as const;
  }));
  const seen = new Set<string>();
  const totals = new Map<string, number>();
  const accountTotals = new Map<string, number>();
  const instrumentTotals = new Map<string, number>();
  const memberSplit = new Map<string, Map<string, number>>();
  let counted = 0;
  const instrumentNames = new Map<string, string>();
  const planned = [];
  let omitted = 0;
  for (const issue of rows(retrieved.items, window.limit, record)) {
    const key = string(issue.key, 200);
    if (!key || seen.has(key)) throw badCompanyInput();
    seen.add(key);
    const comments = issueComments(issue.comments ?? [], window.since, window.until, offset);
    const old = oldRows.get(key);
    if (old === undefined && !comments) {
      omitted++;
      continue;
    }
    const assignee = bucket(issue.assignee);
    const account = string(issue.account ?? issue.company ?? '', 120) || 'Unspecified';
    // As AEP effort.py: a ticket counts once under each instrument it names, and one naming none counts as Unassigned.
    const listed = rows(issue.instruments ?? [], 15, spaced).filter(Boolean);
    if (comments) {
      // Names that differ only in case, spacing, Unicode form or width are one instrument, spelled as first counted this week.
      const named = new Set(listed.map(name => {
        const folded = fold(name);
        if (!instrumentNames.has(folded)) instrumentNames.set(folded, folded === fold(unassigned) ? unassigned : name);
        return instrumentNames.get(folded)!;
      }));
      const instruments = named.size ? named : new Set([unassigned]);
      counted++;
      totals.set(assignee, (totals.get(assignee) ?? 0) + 1);
      accountTotals.set(account, (accountTotals.get(account) ?? 0) + 1);
      const split = memberSplit.get(assignee) ?? new Map<string, number>();
      memberSplit.set(assignee, split);
      for (const instrument of instruments) {
        instrumentTotals.set(instrument, (instrumentTotals.get(instrument) ?? 0) + 1);
        split.set(instrument, (split.get(instrument) ?? 0) + 1);
      }
    }
    const duplicate = Boolean(comments && normalize(old ?? '').includes(normalize(comments)));
    const url = string(issue.url ?? '', 1024);
    if (url) {
      const link = URL.parse(url);
      if (!link || link.protocol !== 'https:' || link.username || link.password) throw badCompanyInput();
    }
    planned.push({ key, summary: string(issue.summary ?? '', 512), company: string(issue.company ?? '', 120),
      status: string(issue.status ?? '', 120), assignee, sales: string(issue.sales ?? '', 120), url,
      action: old === undefined ? 'insert' : 'update', prepend: duplicate ? '' : comments,
      highlight: old === undefined || !!comments && (!duplicate || normalize(old ?? '').startsWith(normalize(comments))) });
  }
  const breakdown = {
    byAssignee: Object.fromEntries(totals), byAccount: Object.fromEntries(accountTotals), byInstrument: Object.fromEntries(instrumentTotals),
  };
  const split = Object.fromEntries([...memberSplit].map(([member, counts]) => [member, Object.fromEntries(counts)]));
  const recipients = rows(existing.draftRecipients ?? [], 20, item => string(item, 254));
  const mail = input.draft_mail === true ? { subject: 'SDE Weekly Report ' + window.week, breakdown, split, tickets: counted, recipients,
    text: [`${window.since} to ${window.until}`, ...Object.entries(breakdown).flatMap(([label, values]) =>
      [label, ...Object.entries(values).map(([name, count]) => `${name}: ${count}`)]),
    'byMemberInstrument', ...Object.entries(split).map(([member, counts]) =>
      member + ': ' + Object.entries(counts).map(([name, count]) => `${name} ${count}`).join(', ')),
    ...planned.map(item => `${item.key} ${item.summary} (${item.assignee})`)].join('\n') } : undefined;
  const summary = { week: window.week, since: window.since, until: window.until, sheet, seedSheet, received: seen.size,
    inserted: planned.filter(item => item.action === 'insert').length, updated: planned.filter(item => item.action === 'update').length,
    commentUpdates: planned.filter(item => item.prepend).length, omitted, capped: retrieved.capped, draftMail: !!mail };
  return {
    summary, review: { ...summary, ...breakdown, rows: planned }, mail,
    mutation: { revision, sheet, seedSheet, rows: planned },
    complete: !retrieved.capped,
  };
}
