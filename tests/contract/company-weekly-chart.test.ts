import assert from 'node:assert/strict';
import test from 'node:test';
import { crc32, inflateSync } from 'node:zlib';
import type { CompanyConnectors, CompanyOperation, RecordValue } from '../../apps/adapter/src/runs/company-connectors.ts';
import * as chart from '../../apps/adapter/src/runs/company-weekly-chart.ts';
import { colourAt, instrumentSlices, memberBars, memberBarsPng, order, unassigned } from '../../apps/adapter/src/runs/company-weekly-chart.ts';
import { renderWeeklyDraft } from '../../apps/adapter/src/runs/company-weekly-mail.ts';
import { prepareWeekly } from '../../apps/adapter/src/runs/company-weekly.ts';

// Synthetic people and instruments only.
const comment = (text: string) => [{ created: '2026-01-06T12:00:00Z', body: 'Completed: ' + text }];
const issue = (key: string, assignee: string, instruments: string[], commented = true) =>
  ({ key, summary: 'Synthetic ' + key, assignee, instruments, comments: commented ? comment(key) : [] });

class Connectors implements CompanyConnectors {
  private readonly items: unknown[];
  private readonly workbookRows: unknown[];
  constructor(items: unknown[], workbookRows: unknown[] = []) {
    this.items = items;
    this.workbookRows = workbookRows;
  }
  identity(_profile: string, operation: CompanyOperation) { return operation; }
  async read(operation: CompanyOperation) {
    if (operation === 'weekly.issues') return { capped: false, items: this.items };
    return { revision: 'r1', sheet: 'Weekly', rows: this.workbookRows };
  }
  async apply(): Promise<unknown> { throw new Error('not used'); }
}

async function plan(items: unknown[], workbookRows: unknown[] = []) {
  const result = await prepareWeekly(new Connectors(items, workbookRows), 'synthetic', { week: '2026_02', draft_mail: true } as RecordValue,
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
    assert.equal(png.readUInt32BE(at + 8 + length), crc32(png.subarray(at + 4, at + 8 + length)), type + ' CRC');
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

// Review fixes (2026-12-16).

test('weekly members are trimmed and whitespace-collapsed; a blank assignee is Unassigned', async () => {
  const mail = await plan([
    issue('SYN-1', 'Member A', ['SX-100']),
    issue('SYN-2', ' Member  A ', ['SX-100']),
    issue('SYN-3', '   ', ['SX-100']),
    issue('SYN-4', 'UNASSIGNED', ['SX-100']),
  ]);
  assert.deepEqual(mail.breakdown.byAssignee, { 'Member A': 2, Unassigned: 2 });
  assert.deepEqual(Object.keys(mail.split), ['Member A', 'Unassigned']);
});

test('weekly instruments differing in case or spacing are one instrument, and unassigned in any case is Unassigned', async () => {
  const mail = await plan([
    issue('SYN-1', 'Member A', ['SX 100', 'sx  100', ' SX 100 ']),
    issue('SYN-2', 'Member B', ['sx 100', 'SX-200']),
    issue('SYN-3', 'Member B', ['unassigned']),
    issue('SYN-4', 'Member C', ['', '  ']),
  ]);
  assert.deepEqual(mail.breakdown.byInstrument, { 'SX 100': 2, 'SX-200': 1, Unassigned: 2 });
  assert.deepEqual(mail.split, { 'Member A': { 'SX 100': 1 }, 'Member B': { 'SX 100': 1, 'SX-200': 1, Unassigned: 1 },
    'Member C': { Unassigned: 1 } });
  assert.equal(instrumentSlices(mail.breakdown.byInstrument).at(-1)?.colour, 0x898781);
});

test('the tick step and chart size are bounded for any input', () => {
  assert.equal(typeof chart.step, 'function');
  for (const value of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0, -5]) assert.equal(chart.step(value), 1);
  assert.equal(chart.step(7), 1);
  assert.equal(chart.step(30), 5);
  const tooMany = Array.from({ length: (chart.maxBars ?? 200) + 1 }, (_, index) =>
    ({ name: 'Member ' + index, label: 'Member ' + index, renamed: false, total: 1, segments: [{ instrument: 'SX-100', count: 1, colour: colourAt(0) }] }));
  assert.throws(() => memberBarsPng(tooMany), RangeError);
  const odd = memberBarsPng([{ name: 'Member A', label: 'Member A', renamed: false, total: Number.NaN,
    segments: [{ instrument: 'SX-100', count: Number.POSITIVE_INFINITY, colour: colourAt(0) }, { instrument: 'SX-200', count: 2, colour: colourAt(1) }] }]);
  assert.ok(odd.width < 800 && odd.height < 200);
  decode(odd.png);
});

test('every segment keeps at least one pixel of its own colour, even when sub-pixel wide', () => {
  const instruments16 = Array.from({ length: 16 }, (_, index) => 'SX-' + (100 + index));
  const totals = Object.fromEntries(instruments16.map((name, index) => [name, index ? 1 : 2000]));
  const slices = instrumentSlices(totals);
  const [bar] = memberBars([['Member A', 1]], { 'Member A': totals }, slices);
  const image = decode(memberBarsPng([bar]).png);
  const colours = new Set(slices.map(slice => rgb(slice.colour).join()));
  const runs: string[] = [];
  for (let x = 0; x < image.width; x++) {
    const colour = image.pixel(x, 6 + 4 + 1).join();
    if (colours.has(colour) && runs.at(-1) !== colour) runs.push(colour);
  }
  assert.equal(runs.length, 16);
  assert.deepEqual(runs, bar.segments.map(segment => rgb(segment.colour).join()));
});

test('x-axis tick labels never overlap, even for six-digit limits', () => {
  for (const total of [9, 87, 999_999, 1_234_567]) {
    const bars = memberBars([['Member A', 1]], { 'Member A': { 'SX-100': total } }, instrumentSlices({ 'SX-100': total }));
    const image = decode(memberBarsPng(bars).png);
    // Columns with label ink on the tick-label row: runs of ink separated by gaps of at least 4 px are separate labels.
    const y = 6 + 30 + 4 + 8 + 6;
    const ink: number[] = [];
    for (let x = 0; x < image.width; x++) if (image.pixel(x, y).join() === '137,135,129') ink.push(x);
    const limit = Number(String(chart.step(total) * Math.ceil(total / chart.step(total))));
    const widest = String(limit).length * 12 - 2;
    let start = ink[0];
    for (let index = 1; index <= ink.length; index++) {
      if (index === ink.length || ink[index] - ink[index - 1] > 4) {
        assert.ok(ink[index - 1] - start < widest + 2, `${total}: labels ran together at x=${start}`);
        start = ink[index];
      }
    }
  }
});

test('a long name starting with # is shortened, not listed as renamed; split: null draws no bar chart', () => {
  const name = '#' + 'Member A'.repeat(3);
  const bars = memberBars([[name, 1], ['Mémber B', 1]], { [name]: { 'SX-100': 1 }, 'Mémber B': { 'SX-100': 1 } },
    instrumentSlices({ 'SX-100': 2 }));
  assert.deepEqual(bars.map(bar => [bar.label, bar.renamed]), [[name.slice(0, 16) + '..', false], ['#2', true]]);
  const draft = (split: unknown) => renderWeeklyDraft({ subject: 'S', text: '', tickets: 2, split,
    breakdown: { byAssignee: { [name]: 1, 'Mémber B': 1 }, byInstrument: { 'SX-100': 2 } } });
  assert.doesNotMatch(draft({ [name]: { 'SX-100': 1 }, 'Mémber B': { 'SX-100': 1 } }).html, /#Member AMember AM.. = /u);
  assert.match(draft({ [name]: { 'SX-100': 1 }, 'Mémber B': { 'SX-100': 1 } }).html, /#2 = Mémber B/u);
  const empty = draft(null);
  assert.ok(!empty.images.some(image => image.id === 'oep-weekly-members'));
  assert.doesNotMatch(empty.html, /Split per team member/u);
  assert.ok(empty.images.some(image => image.id === 'oep-weekly-byinstrument'));
});

test('weekly mail escapes HTML in member and instrument names', () => {
  const member = 'Member <A> & "B" \'C\'';
  const instrument = 'SX-100 <b>&"\'';
  const draft = renderWeeklyDraft({ subject: 'S', text: member, tickets: 1, split: { [member]: { [instrument]: 1 } },
    breakdown: { byAssignee: { [member]: 1 }, byInstrument: { [instrument]: 1 } } });
  assert.doesNotMatch(draft.html, /<A>|<b>&|& "|"B"|'C'/u);
  assert.match(draft.html, /Member &lt;A&gt; &amp; &quot;B&quot; &#39;C&#39;/u);
  assert.match(draft.html, /SX-100 &lt;b&gt;&amp;&quot;&#39;/u);
  for (const image of draft.images) decode(Buffer.from(image.base64, 'base64'));
});

test('an empty week, or a week with no members, renders no charts', async () => {
  const quiet = await plan([issue('SYN-1', 'Member A', ['SX-100'], false)]);
  assert.equal(quiet.tickets, 0);
  assert.deepEqual(quiet.split, {});
  const draft = renderWeeklyDraft(quiet);
  assert.deepEqual(draft.images, []);
  assert.match(draft.html, /ticket count<\/b>, not hours/u);
  assert.doesNotMatch(draft.html, /Tickets per team member|Split per team member/u);
  const noMembers = renderWeeklyDraft({ subject: 'S', text: '', tickets: 1, split: {}, breakdown: { byAssignee: {}, byInstrument: { 'SX-100': 1 } } });
  assert.deepEqual(noMembers.images.map(image => image.id), ['oep-weekly-byinstrument']);
  const bars = memberBarsPng([]);
  decode(bars.png);
});

// Second review round (2026-12-16).

test('a mail review with more members than one picture holds still renders the pie and text, without the bar chart', () => {
  const names = Array.from({ length: 201 }, (_, index) => 'Member A' + index);
  const draft = renderWeeklyDraft({ subject: 'S', text: 'synthetic text', tickets: 201,
    split: Object.fromEntries(names.map(name => [name, { 'SX-100': 1 }])),
    breakdown: { byAssignee: Object.fromEntries(names.map(name => [name, 1])), byInstrument: { 'SX-100': 201 } } });
  assert.ok(draft.images.some(image => image.id === 'oep-weekly-byinstrument'));
  assert.ok(!draft.images.some(image => image.id === 'oep-weekly-members'));
  assert.doesNotMatch(draft.html, /cid:oep-weekly-members/u);
  assert.match(draft.html, /synthetic text/u);
});

test('the x-axis baseline runs under a bar that minimum-width segments push past the plot', () => {
  const instruments300 = Array.from({ length: 301 }, (_, index) => 'SX-' + (1000 + index));
  const totals = Object.fromEntries(instruments300.map((name, index) => [name, index ? 1 : 2000]));
  const [bar] = memberBars([['Member A', 1]], { 'Member A': totals }, instrumentSlices(totals));
  const image = decode(memberBarsPng([bar]).png);
  const axis = 6 + 30 + 4;
  let barEnd = 0;
  for (let x = 0; x < image.width; x++) if (image.pixel(x, 6 + 4 + 1).join() !== '255,255,255') barEnd = x;
  let lineEnd = 0;
  for (let x = 0; x < image.width; x++) if (image.pixel(x, axis).join() === '225,224,217') lineEnd = x;
  assert.ok(barEnd > 0 && lineEnd >= barEnd, `bar ends at ${barEnd}, baseline at ${lineEnd}`);
});

test('instrument names in NFC/NFD or full-width forms are one instrument, spelled as first counted', async () => {
  const mail = await plan([
    issue('SYN-1', 'Member A', ['Caf\u00e9 SX', 'SX-100']),
    issue('SYN-2', 'Member B', ['Cafe\u0301 SX', '\uff33\uff38\uff0d\uff11\uff10\uff10']),
    issue('SYN-3', 'Member C', ['\uff53\uff58\uff0d\uff11\uff10\uff10']),
  ]);
  assert.deepEqual(mail.breakdown.byInstrument, { 'Caf\u00e9 SX': 2, 'SX-100': 3 });
});

test('a workbook row without comments this week does not choose how an instrument is spelled', async () => {
  const mail = await plan([issue('SYN-1', 'Member A', ['sx-100'], false), issue('SYN-2', 'Member B', ['SX-100'])],
    [{ key: 'SYN-1', comments: 'older notes' }]);
  assert.deepEqual(mail.breakdown.byInstrument, { 'SX-100': 1 });
  assert.deepEqual(mail.split, { 'Member B': { 'SX-100': 1 } });
});
