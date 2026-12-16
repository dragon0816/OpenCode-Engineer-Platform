// Adapted from AEP weekly_report/{chart,mail}.py.
import { record, string } from './company-connectors.ts';
import { instrumentSlices, maxBars, maxSegments, memberBars, memberBarsPng, order, palette, pie } from './company-weekly-chart.ts';

const xml = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
const hex = (colour: number) => '#' + colour.toString(16).padStart(6, '0');
const swatch = (colour: number) => '<td style="background:' + hex(colour) + ';width:12px">&nbsp;</td>';
const caption = 'font-size:12px;font-weight:bold;color:#52514e;padding:4px 0';
const note = 'font-size:11px;color:#898781';

const counts = (value: unknown) => Object.fromEntries(Object.entries(record(value ?? {})).filter((entry): entry is [string, number] =>
  typeof entry[1] === 'number' && Number.isSafeInteger(entry[1]) && entry[1] > 0));

type Image = { id: string; base64: string };

/** AEP's layout: tickets per member, then the instrument pie (left) beside the per-member split (right). */
function instrumentSection(draft: Record<string, unknown>, breakdown: Record<string, unknown>, images: Image[]) {
  const totals = counts(breakdown.byInstrument);
  const slices = instrumentSlices(totals);
  const members = order(counts(breakdown.byAssignee));
  const tickets = typeof draft.tickets === 'number' && Number.isSafeInteger(draft.tickets) && draft.tickets > 0 ? draft.tickets :
    members.reduce((sum, [, count]) => sum + count, 0);
  const memberLine = members.length ? '<div style="' + caption + '">Tickets per team member</div><table><tr>' +
    members.map(([name, count]) => '<td style="padding-right:14px;white-space:nowrap"><b style="font-size:16px">' + count +
      '</b> <span style="color:#52514e">' + xml(name) + '</span></td>').join('') + '</tr></table>' : '';
  if (!slices.length) return memberLine;
  const instrumentTickets = slices.reduce((sum, slice) => sum + slice.count, 0);
  const title = 'Tickets by instrument (' + instrumentTickets + ' instrument-tickets from ' + tickets + ' ticket' + (tickets === 1 ? '' : 's') + ')';
  images.push({ id: 'oep-weekly-byinstrument', base64: pie(slices.map(slice => slice.count), slices.map(slice => slice.colour), 200, 3).toString('base64') });
  const pieLegend = slices.map(slice => '<tr>' + swatch(slice.colour) + '<td>' + xml(slice.name) + '</td><td align="right">' + slice.count +
    '</td><td align="right">' + Math.round(slice.count * 100 / instrumentTickets) + '%</td></tr>').join('');
  const left = '<td valign="top" style="padding-right:24px"><div style="' + caption + '">' + xml(title) + '</div>' +
    '<img src="cid:oep-weekly-byinstrument" width="200" height="200" alt="' + xml(title) + '"/><table>' + pieLegend + '</table></td>';
  const split = draft.split == null ? undefined : record(draft.split);
  let right = '';
  const bars = members.length && split ?
    memberBars(members, Object.fromEntries(Object.entries(split).map(([name, value]) => [name, counts(value)])), slices) : [];
  // A review too large for one picture (never a real week) keeps the pie and text and drops only the bar chart.
  if (bars.length && bars.length <= maxBars && bars.every(bar => bar.segments.length <= maxSegments)) {
    const chart = memberBarsPng(bars);
    images.push({ id: 'oep-weekly-members', base64: chart.png.toString('base64') });
    const legend = slices.map(slice => '<span style="white-space:nowrap;margin-right:10px"><span style="color:' + hex(slice.colour) +
      '">&#9632;</span> ' + xml(slice.name) + '</span>').join(' ');
    const renamed = bars.filter(bar => bar.renamed)
      .map(bar => xml(bar.label) + ' = ' + xml(bar.name)).join(' &middot; ');
    right = '<td valign="top"><div style="' + caption + '">Split per team member</div><img src="cid:oep-weekly-members" width="' +
      chart.width + '" height="' + chart.height + '" alt="Split per team member"/><div style="font-size:11px;padding-top:6px">' + legend +
      '</div>' + (renamed ? '<div style="' + note + '">' + renamed + '</div>' : '') + '</td>';
  }
  const multi = instrumentTickets !== tickets ? '<p style="' + note + '">A ticket naming several instruments counts once under each, ' +
    'so instrument totals add up to more than the number of tickets. Shares use ' + instrumentTickets + ' instrument-tickets.</p>' : '';
  return memberLine + '<table role="presentation" cellspacing="0"><tr>' + left + right + '</tr></table>' + multi;
}

export function renderWeeklyDraft(value: unknown) {
  const draft = record(value);
  const breakdown = record(draft.breakdown);
  const images: Image[] = [];
  const effort = '<p style="background:#f4f6fa;border-left:3px solid #3567a8;padding:8px 12px;color:#52514e">Effort below is a ' +
    '<b>ticket count</b>, not hours: the report has no time-spent data, so there is no hour data to report.</p>';
  const instruments = instrumentSection(draft, breakdown, images);
  const sections = Object.entries({ byAssignee: 'Assignee', byAccount: 'Account' }).map(([key, label]) => {
    const entries = Object.entries(counts(breakdown[key])).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    if (!entries.length) return '';
    const head = entries.slice(0, entries.length > palette.length ? palette.length - 1 : palette.length);
    const tail = entries.slice(head.length);
    if (tail.length) head.push(['Other', tail.reduce((sum, [, count]) => sum + count, 0)]);
    const id = 'oep-weekly-' + key.toLowerCase();
    images.push({ id, base64: pie(head.map(([, count]) => count)).toString('base64') });
    const legend = head.map(([name, count], index) => '<tr>' + swatch(palette[index]) + '<td>' + xml(name) + '</td><td>' + count +
      '</td></tr>').join('');
    return '<h3>' + label + '</h3><img src="cid:' + id + '" width="112" height="112" alt="' + label +
      ' activity"/><table>' + legend + '</table>';
  }).join('');
  return { ...draft, html: '<html><body style="font-family:Segoe UI,Calibri,Arial,sans-serif;font-size:13px">' + effort + instruments +
    sections + '<pre style="white-space:pre-wrap">' + xml(string(draft.text, 64 * 1024)) + '</pre></body></html>', images };
}
