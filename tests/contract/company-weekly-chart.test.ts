import assert from 'node:assert/strict';
import test from 'node:test';
import { inflateSync } from 'node:zlib';
import type { CompanyConnectors, CompanyOperation, RecordValue } from '../../apps/adapter/src/runs/company-connectors.ts';
import { colourAt, instrumentSlices, memberBars, memberBarsPng, order, unassigned } from '../../apps/adapter/src/runs/company-weekly-chart.ts';
import { renderWeeklyDraft } from '../../apps/adapter/src/runs/company-weekly-mail.ts';
import { prepareWeekly } from '../../apps/adapter/src/runs/company-weekly.ts';

// Synthetic people and instruments only.
const comment = (text: string) => [{ created: '2026-01-06T12:00:00Z', body: 'Completed: ' + text }];
const issue = (key: string, assignee: string, instruments: string[], commented = true) =>
  ({ key, summary: 'Synthetic ' + key, assignee, instruments, comments: commented ? comment(key) : [] });

class Connectors implements CompanyConnectors {
  private readonly items: unknown[];
  constructor(items: unknown[]) { this.items = items; }
  identity(_profile: string, operation: CompanyOperation) { return operation; }
  async read(operation: CompanyOperation) {
    if (operation === 'weekly.issues') return { capped: false, items: this.items };
    return { revision: 'r1', sheet: 'Weekly', rows: [] };
  }
  async apply(): Promise<unknown> { throw new Error('not used'); }
}

async function plan(items: unknown[]) {
  const result = await prepareWeekly(new Connectors(items), 'synthetic', { week: '2026_02', draft_mail: true } as RecordValue,
    new AbortController().signal);
  assert.ok(result.mail);
  return result.mail;
}

type Pixel = [number, number, number];
function decode(png: Buffer) {
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(png.subarray(12, 16).toString('ascii'), 'IHDR');
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  assert.equal(png[24], 8);
  assert.equal(png[25], 2);
  const data: Buffer[] = [];
  let at = 8;
  let end = false;
  while (at < png.length) {
    const length = png.readUInt32BE(at);
    const type = png.subarray(at + 4, at + 8).toString('ascii');
    if (type === 'IDAT') data.push(png.subarray(at + 8, at + 8 + length));
    if (type === 'IEND') end = true;
    at += 12 + length;
  }
  assert.ok(end);
  const raw = inflateSync(Buffer.concat(data));
  assert.equal(raw.length, (1 + width * 3) * height);
  const pixel = (x: number, y: number): Pixel => {
    const offset = y * (1 + width * 3) + 1 + x * 3;
    return [raw[offset], raw[offset + 1], raw[offset + 2]];
  };
  return { width, height, pixel };
}
const rgb = (colour: number): Pixel => [colour >> 16, colour >> 8 & 0xff, colour & 0xff];

test('weekly split counts multi-instrument tickets once per instrument and unassigned ones as Unassigned', async () => {
  const mail = await plan([
    issue('SYN-1', 'Member A', ['SX-100', 'SX-200']),
    issue('SYN-2', 'Member A', ['SX-100', 'SX-100']),
    issue('SYN-3', 'Member B', []),
    issue('SYN-4', '', ['SX-300']),
    issue('SYN-5', 'Member B', ['SX-200']),
    issue('SYN-6', 'Member C', ['SX-100'], false),
  ]);
  assert.deepEqual(mail.split, {
    'Member A': { 'SX-100': 2, 'SX-200': 1 },
    'Member B': { Unassigned: 1, 'SX-200': 1 },
    Unassigned: { 'SX-300': 1 },
  });
  assert.equal(mail.tickets, 5);
  assert.deepEqual(mail.breakdown.byAssignee, { 'Member A': 2, 'Member B': 2, Unassigned: 1 });
  assert.deepEqual(mail.breakdown.byInstrument, { 'SX-100': 2, 'SX-200': 2, Unassigned: 1, 'SX-300': 1 });
  assert.match(mail.text, /Member A: SX-100 2, SX-200 1/u);
});

test('weekly ordering puts larger counts first, ties by name and Unassigned last', () => {
  assert.deepEqual(order({ Unassigned: 9, 'Member C': 2, 'Member B': 3, 'Member A': 3, 'Member D': 0 }).map(([name]) => name),
    ['Member A', 'Member B', 'Member C', 'Unassigned']);
  const slices = instrumentSlices({ 'SX-200': 1, Unassigned: 5, 'SX-100': 4 });
  assert.deepEqual(slices.map(slice => slice.name), ['SX-100', 'SX-200', unassigned]);
  assert.deepEqual(slices.map(slice => slice.colour), [colourAt(0), colourAt(1), 0x898781]);
  const many = instrumentSlices(Object.fromEntries(Array.from({ length: 12 }, (_, index) => ['SX-' + (100 + index), 20 - index])));
  assert.equal(new Set(many.map(slice => slice.colour)).size, 12);
  assert.ok(!many.some(slice => slice.name === 'Other'));
});

const members = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'].map(letter => 'Member ' + letter);
const instruments = Array.from({ length: 12 }, (_, index) => 'SX-' + (100 + index * 100));

test('member split chart draws one bar per member with one segment per instrument', () => {
  const split: Record<string, Record<string, number>> = {
    'Member A': { 'SX-100': 3, 'SX-200': 2, 'SX-300': 1 },
    'Member B': { 'SX-200': 4 },
    'Member C': { 'SX-100': 1, Unassigned: 2 },
  };
  const slices = instrumentSlices({ 'SX-100': 4, 'SX-200': 6, 'SX-300': 1, Unassigned: 2 });
  const bars = memberBars([['Member A', 3], ['Member B', 2], ['Member C', 2]], split, slices);
  assert.deepEqual(bars.map(bar => [bar.name, bar.total, bar.segments.length]), [['Member A', 6, 3], ['Member B', 4, 1], ['Member C', 3, 2]]);
  assert.deepEqual(bars[0].segments.map(segment => segment.instrument), ['SX-200', 'SX-100', 'SX-300']);
  const first = memberBarsPng(bars);
  const second = memberBarsPng(memberBars([['Member A', 3], ['Member B', 2], ['Member C', 2]], split, slices));
  assert.deepEqual(first.png, second.png);
  const image = decode(first.png);
  assert.deepEqual([image.width, image.height], [first.width, first.height]);
  // Walk each bar's top edge, where no count label is drawn, and collect the runs of segment colours.
  const palette = new Set(slices.map(slice => rgb(slice.colour).join()));
  bars.forEach((bar, row) => {
    const y = 6 + row * 30 + 4 + 1;
    const runs: string[] = [];
    for (let x = 0; x < image.width; x++) {
      const colour = image.pixel(x, y).join();
      if (palette.has(colour) && runs.at(-1) !== colour) runs.push(colour);
    }
    assert.deepEqual(runs, bar.segments.map(segment => rgb(segment.colour).join()), bar.name);
  });
});

test('member split chart stays legible from 1 to 15 members and 1 to 12 instruments', () => {
  for (const [count, kinds] of [[1, 1], [8, 12], [15, 12], [15, 1]]) {
    const names = Array.from({ length: count }, (_, index) => members[index % 8] + (index >= 8 ? ' ' + index : ''));
    const split = Object.fromEntries(names.map((name, index) => [name,
      Object.fromEntries(instruments.slice(0, kinds).map((instrument, at) => [instrument, 1 + (index + at) % 3]))]));
    const totals: Record<string, number> = {};
    for (const values of Object.values(split)) for (const [name, value] of Object.entries(values)) totals[name] = (totals[name] ?? 0) + value;
    const bars = memberBars(names.map(name => [name, 1]), split, instrumentSlices(totals));
    const chart = memberBarsPng(bars);
    assert.equal(bars.length, count);
    assert.ok(bars.every(bar => bar.segments.length === kinds));
    assert.ok(chart.width <= 760 && chart.height <= 560, `${count}x${kinds}: ${chart.width}x${chart.height}`);
    assert.ok(chart.png.length < 64 * 1024);
    decode(chart.png);
  }
});

test('member split chart labels names the bitmap font cannot draw by position', () => {
  const bars = memberBars([['Member A', 1], ['Mémber B', 1]], { 'Member A': { 'SX-100': 1 }, 'Mémber B': { 'SX-100': 1 } },
    instrumentSlices({ 'SX-100': 2 }));
  assert.deepEqual(bars.map(bar => bar.label), ['Member A', '#2']);
  const html = renderWeeklyDraft({ subject: 'S', text: '', tickets: 2, split: { 'Member A': { 'SX-100': 1 }, 'Mémber B': { 'SX-100': 1 } },
    breakdown: { byAssignee: { 'Member A': 1, 'Mémber B': 1 }, byInstrument: { 'SX-100': 2 } } }).html;
  assert.match(html, /#2 = Mémber B/u);
});

test('weekly mail draft embeds the instrument pie and the member split chart', async () => {
  const mail = await plan([
    issue('SYN-1', 'Member A', ['SX-100', 'SX-200']),
    issue('SYN-2', 'Member B', ['SX-200']),
    issue('SYN-3', 'Member B', []),
  ]);
  const draft = renderWeeklyDraft(mail);
  const ids = draft.images.map(image => image.id);
  assert.deepEqual(ids.slice(0, 2), ['oep-weekly-byinstrument', 'oep-weekly-members']);
  for (const id of ids) assert.match(draft.html, new RegExp('src="cid:' + id + '"', 'u'));
  for (const image of draft.images) decode(Buffer.from(image.base64, 'base64'));
  assert.match(draft.html, /Tickets per team member/u);
  assert.match(draft.html, /<b style="font-size:16px">2<\/b> <span style="color:#52514e">Member B<\/span>.*<b style="font-size:16px">1<\/b> <span style="color:#52514e">Member A/u);
  assert.match(draft.html, /Tickets by instrument \(4 instrument-tickets from 3 tickets\)/u);
  assert.match(draft.html, /Split per team member/u);
  assert.match(draft.html, />50%</u);
  assert.match(draft.html, /ticket count<\/b>, not hours/u);
  assert.match(draft.html, /counts once under each/u);
  assert.ok(Buffer.byteLength(JSON.stringify(draft)) < 256 * 1024);
  // A paused run prepared before the split existed still renders its pie.
  const { split: _split, ...older } = mail;
  assert.deepEqual(renderWeeklyDraft(older).images.map(image => image.id).slice(0, 1), ['oep-weekly-byinstrument']);
  assert.ok(!renderWeeklyDraft(older).images.some(image => image.id === 'oep-weekly-members'));
});
