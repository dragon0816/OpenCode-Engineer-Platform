import { badCompanyInput, record, rows, string, type CompanyConnectors, type RecordValue } from './company-connectors.ts';
import { issueComments, weeklyWindow } from './company-weekly.ts';
import { reportWorkbook } from './workbook.ts';

export async function prepareWeeklyV2(connectors: CompanyConnectors, profile: string, input: RecordValue, signal: AbortSignal) {
  const window = weeklyWindow({ week: input.week, max_issues: 100 });
  const repo = string(input.github_repo, 201);
  const source = record(await connectors.read('weekly.repository-issues', profile, { ...window, github_repo: repo }, signal));
  const offset = source.offsetMinutes ?? 0;
  if (typeof source.capped !== 'boolean' || typeof offset !== 'number' || !Number.isInteger(offset) || Math.abs(offset) > 840) throw badCompanyInput();
  const activity = rows(source.items, window.limit, item => {
    const issue = record(item);
    const updated = string(issue.updated, 40);
    const time = Date.parse(updated);
    if (!Number.isFinite(time)) throw badCompanyInput();
    const updatedOn = new Date(time + offset * 60_000).toISOString().slice(0, 10);
    const rawComments = rows(issue.comments ?? [], 150, record);
    const marked = issueComments(rawComments, window.since, window.until, offset);
    const comments = marked || rawComments.map(comment => string(comment.body, 16_000)).join('\n\n');
    return { key: string(issue.key, 200), title: string(issue.summary, 512), status: string(issue.status, 120),
      assignees: string(issue.assignee, 120), updated, url: string(issue.url, 1024), comments: comments.slice(0, 4000).toWellFormed(),
      active: updatedOn >= window.since && updatedOn <= window.until || rawComments.length > 0,
      truncated: comments.length > 4000 };
  }).filter(row => row.active).map(({ active: _active, ...row }) => row);
  const capped = source.capped || activity.some(row => row.truncated);
  // Keep the workflow handoff within its existing checkpoint and result budgets.
  const size = Buffer.byteLength(JSON.stringify(activity));
  const complete = !capped && size <= 48 * 1024;
  const file = 'sde-weekly-' + window.week.toLowerCase();
  const summary = { week: window.week, since: window.since, until: window.until, repo, issues: activity.length, capped: !complete,
    files: [file + '.xlsx', file + '.md'] };
  const review = { ...summary, rows: activity.slice(0, 10).map(({ key, title, status, comments }) =>
    ({ key, title, status, comments: comments.slice(0, 300).toWellFormed() })) };
  return { complete, summary, review, mutation: { file, rows: complete ? activity : [] } };
}

const headings = ['Issue', 'Title', 'Status', 'Assignees', 'Updated', 'URL', 'Weekly comments'];
const keys = ['key', 'title', 'status', 'assignees', 'updated', 'url', 'comments'];
const escapeMarkdown = (value: string) => value.replace(/[&<>]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[char]!)
  .replace(/[\\\x60*_[\]{}()#|!~]/g, '\\$&').replace(/\r?\n/g, '<br>');

export function weeklyV2Files(mutation: RecordValue, summary: RecordValue) {
  const file = string(mutation.file, 32);
  if (!/^sde-weekly-20\d\d_\d\dw$/.test(file)) throw badCompanyInput();
  const values = rows(mutation.rows, 100, raw => {
    const item = record(raw);
    return keys.map(key => string(item[key], 4000).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/gu, ' '));
  });
  const markdown = ['# SDE weekly report ' + escapeMarkdown(string(summary.week, 12)), '',
    escapeMarkdown(string(summary.repo, 201)) + ' · ' + string(summary.since, 10) + ' to ' + string(summary.until, 10), '',
    '| ' + headings.join(' | ') + ' |', '| ' + headings.map(() => '---').join(' | ') + ' |',
    ...values.map(row => '| ' + row.map(escapeMarkdown).join(' | ') + ' |'), ''].join('\n');
  return new Map([
    [file + '.xlsx', Buffer.from(reportWorkbook({ name: 'Issues', rows: [headings, ...values] }))],
    [file + '.md', Buffer.from(markdown)],
  ]);
}
