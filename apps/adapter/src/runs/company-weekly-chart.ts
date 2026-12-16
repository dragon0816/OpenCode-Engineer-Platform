// Weekly mail charts, adapted from AEP weekly_report/chart.py (pie plus "Split per team member" bars).
// Pure TypeScript: AEP draws the bars with Matplotlib; OEP writes the PNG itself so no drawing library ships.
import { crc32, deflateSync } from 'node:zlib';

export const unassigned = 'Unassigned';
export const palette = [0x3567a8, 0xc7683d, 0x3c8672, 0x8663a6, 0xc58d2f, 0x497a8a, 0xb75670, 0x626a78];
const unassignedColour = 0x898781;
const white = 0xffffff;
const ink = 0x52514e;
const muted = 0x898781;
const grid = 0xe1e0d9;
const totalInk = 0x12325b;

/** The palette, then lighter tints of it, so every instrument keeps its own colour (AEP never folds them into Other). */
export function colourAt(index: number) {
  const base = palette[index % palette.length];
  const round = Math.floor(index / palette.length);
  if (!round) return base;
  const mix = Math.min(0.75, 0.4 + (round - 1) * 0.15);
  const channel = (shift: number) => Math.round(((base >> shift) & 0xff) * (1 - mix) + 255 * mix);
  return channel(16) << 16 | channel(8) << 8 | channel(0);
}

/** Instruments as AEP slices_for: by count, then name; Unassigned last and grey. */
export function instrumentSlices(totals: Record<string, number>) {
  return order(totals).map(([name, count], index, all) => ({ name, count,
    colour: name === unassigned ? unassignedColour : colourAt(all.slice(0, index).filter(([other]) => other !== unassigned).length) }));
}

/** AEP effort._ordered: largest first, Unassigned last whatever its size, then by name (code points, not locale). */
export function order(counts: Record<string, number>) {
  return Object.entries(counts).filter(([, count]) => count > 0)
    .sort((a, b) => Number(a[0] === unassigned) - Number(b[0] === unassigned) || b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
}

function chunk(type: string, data: Buffer) {
  const bytes = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const result = Buffer.alloc(bytes.length + 8);
  result.writeUInt32BE(data.length);
  bytes.copy(result, 4);
  result.writeUInt32BE(crc32(bytes), result.length - 4);
  return result;
}

class Canvas {
  readonly width: number;
  readonly height: number;
  private readonly pixels: Buffer;

  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
    this.pixels = Buffer.alloc((1 + width * 3) * height, 0xff);
    for (let y = 0; y < height; y++) this.pixels[y * (1 + width * 3)] = 0;
  }

  set(x: number, y: number, colour: number) {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
    this.pixels.writeUIntBE(colour, y * (1 + this.width * 3) + 1 + x * 3, 3);
  }

  rect(x: number, y: number, width: number, height: number, colour: number) {
    for (let row = y; row < y + height; row++) for (let column = x; column < x + width; column++) this.set(column, row, colour);
  }

  png() {
    const header = Buffer.alloc(13);
    header.writeUInt32BE(this.width);
    header.writeUInt32BE(this.height, 4);
    header[8] = 8;
    header[9] = 2;
    return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'),
      chunk('IHDR', header), chunk('IDAT', deflateSync(this.pixels)), chunk('IEND', Buffer.alloc(0))]);
  }
}

/** A pie of `counts` clockwise from twelve o'clock, as before; `samples` supersamples each axis to smooth edges. */
export function pie(counts: number[], colours: number[] = palette, size = 112, samples = 1) {
  const total = counts.reduce((sum, count) => sum + count, 0);
  const bounds = counts.map((_, index) => counts.slice(0, index + 1).reduce((sum, count) => sum + count, 0) / total);
  bounds[bounds.length - 1] = 1;
  const radius = size * 52 / 112;
  const canvas = new Canvas(size, size);
  const offsets = Array.from({ length: samples }, (_, index) => (index + 0.5) / samples - 0.5);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let red = 0, green = 0, blue = 0;
      for (const dy of offsets) {
        for (const dx of offsets) {
          const right = x + dx - (size - 1) / 2;
          const down = y + dy - (size - 1) / 2;
          const turn = (Math.atan2(right, -down) / (2 * Math.PI) + 1) % 1;
          const sector = bounds.findIndex(bound => bound > turn);
          const colour = Math.hypot(right, down) > radius || sector === -1 ? white : colours[sector];
          red += colour >> 16;
          green += colour >> 8 & 0xff;
          blue += colour & 0xff;
        }
      }
      const n = samples * samples;
      canvas.set(x, y, Math.round(red / n) << 16 | Math.round(green / n) << 8 | Math.round(blue / n));
    }
  }
  return canvas.png();
}

// A 5x7 bitmap font for printable ASCII (! to ~), drawn for OEP: seven base-32 rows of five bits per glyph.
const glyphs = '4444404aa00000aavavaa4fke5u4op248j3cik8lid44000002488842842224804lel40044v4400000c48000v00000000cc01248g0ehjlphe4c444' +
  '4eeh1248vv2421he26aiv22vgu11he68guhhev124888ehhehheehhf12c0cc0cc00cc0c48248g84200v0v008421248eh12404eh1dlleehhvhhhuhhuhhu' +
  'ehggghesihhhisvgguggvvggugggehgnhhfhhhvhhhe44444e72222ichikokihggggggvhrllhhhhhpljhhehhhhheuhhugggehhhliduhhukihfgge11uv4' +
  '44444hhhhhhehhhhha4hhhlllahha4ahhhhha444v1248gve88888e0g84210e22222e4ah0000000000v840000000e1fhfggmphhu00egghe11djhhf00e' +
  'hvge698s8880fhhf1eggmphhh40c444e20622icggikokic44444e00qllhh00mphhh00ehhhe00uhugg00djf1100mpggg00ege1u88s889600hhhjd00hh' +
  'ha400hhlla00ha4ah00hhf1e00v248v244844244444448442448008l200';
const scale = 2;
const glyphWidth = 6 * scale;
const textHeight = 7 * scale;
const drawable = (text: string) => /^[\x20-\x7e]*$/.test(text);
const textWidth = (text: string) => text.length ? text.length * glyphWidth - scale : 0;

function text(canvas: Canvas, value: string, x: number, y: number, colour: number, bold = false) {
  [...value].forEach((char, index) => {
    const code = char.charCodeAt(0) - 33;
    if (code < 0 || code > 93) return;
    for (let row = 0; row < 7; row++) {
      const bits = parseInt(glyphs[code * 7 + row], 32);
      for (let column = 0; column < 5; column++) {
        if (!(bits >> (4 - column) & 1)) continue;
        const left = x + index * glyphWidth + column * scale;
        canvas.rect(left, y + row * scale, scale + (bold ? 1 : 0), scale, colour);
      }
    }
  });
}

const readableOn = (colour: number) =>
  0.299 * (colour >> 16) + 0.587 * (colour >> 8 & 0xff) + 0.114 * (colour & 0xff) < 150 ? white : 0x0b0b0b;

export type MemberBar = { name: string; label: string; renamed: boolean; total: number;
  segments: { instrument: string; count: number; colour: number }[] };

/** What one picture holds. The weekly plan reads at most 100 tickets of at most 15 instruments, so it never reaches either. */
export const maxBars = 200;
export const maxSegments = 2000;

/**
 * One bar per member (in `members` order), stacked in pie order. A name the bitmap font cannot draw is labelled
 * `#<position>` in the picture (`renamed`); the mail spells those names out beside it.
 */
export function memberBars(members: [string, number][], split: Record<string, Record<string, number>>,
  slices: { name: string; colour: number }[]): MemberBar[] {
  return members.map(([name], index) => {
    const counts = split[name] ?? {};
    const segments = slices.filter(slice => (counts[slice.name] ?? 0) > 0)
      .map(slice => ({ instrument: slice.name, count: counts[slice.name], colour: slice.colour }));
    const renamed = !drawable(name);
    const label = renamed ? '#' + (index + 1) : name.length > 18 ? name.slice(0, 16) + '..' : name;
    return { name, label, renamed, total: segments.reduce((sum, segment) => sum + segment.count, 0), segments };
  });
}

/** A 1-2-5 tick step giving at most eight intervals; 1 for anything that is not a positive finite number. */
export function step(maximum: number) {
  if (!Number.isFinite(maximum) || maximum <= 0) return 1;
  for (let size = 1; ; size *= 10) {
    for (const factor of [1, 2, 5]) if (maximum / (size * factor) <= 8) return size * factor;
  }
}

/** The horizontal stacked "Split per team member" chart: counts in segments, totals at bar ends, an instrument-tickets axis. */
export function memberBarsPng(bars: MemberBar[]) {
  if (bars.length > maxBars || bars.some(bar => bar.segments.length > maxSegments)) throw new RangeError('too many member bars or segments');
  const pitch = 30;
  const barHeight = 22;
  const top = 6;
  const plot = 360;
  // Scaled from the segments themselves, ignoring counts that are not positive safe integers.
  const valid = bars.map(bar => bar.segments.filter(segment => Number.isSafeInteger(segment.count) && segment.count > 0));
  const totals = valid.map(segments => segments.reduce((sum, segment) => sum + segment.count, 0)).filter(total => total > 0);
  const maximum = Math.max(1, ...totals);
  const tick = step(maximum);
  const limit = Math.ceil(maximum / tick) * tick;
  const left = Math.max(textWidth('#000'), ...bars.map(bar => textWidth(bar.label.slice(0, 18)))) + 12;
  const at = (value: number) => left + Math.round(value * plot / limit);
  // Pixel spans per segment. Each segment advances at least one pixel so a small one never paints over its
  // neighbour; the white edge between segments (AEP's white bar edges) is kept only where a segment is 3 px or wider.
  const spans = valid.map(segments => {
    let end = left;
    let count = 0;
    return segments.map(segment => {
      count += segment.count;
      const from = end;
      end = Math.max(from + 1, at(count));
      return { ...segment, from, to: end };
    });
  });
  const ends = spans.map(segments => segments.at(-1)?.to ?? left);
  const width = Math.max(left + plot, ...ends) + 6 + Math.max(textWidth(String(limit)), ...totals.map(total => textWidth(String(total)))) + 10;
  const axis = top + bars.length * pitch + 4;
  const height = axis + 8 + textHeight + 10 + textHeight + 6;
  const canvas = new Canvas(width, height);
  const labelGap = textWidth(String(limit)) + 8;
  const every = Math.max(1, Math.ceil(labelGap / (tick * plot / limit)));
  // Gridlines at every tick; labels only as often as the widest one fits, always including the last.
  const shown: number[] = [];
  for (let index = 0, value = 0; value <= limit; index++, value += tick) {
    canvas.rect(at(value), top, 1, axis - top, grid);
    if (index % every === 0 || value === limit) shown.push(value);
  }
  if (shown.length > 1 && shown.at(-1) === limit && (limit - shown.at(-2)!) * plot / limit < labelGap) shown.splice(-2, 1);
  for (const value of shown) {
    const label = String(value);
    text(canvas, label, Math.min(width - textWidth(label), Math.max(0, at(value) - Math.round(textWidth(label) / 2))), axis + 8, muted);
  }
  // The baseline runs under the widest bar, which one-pixel minimum segments can push past the plot.
  canvas.rect(left, axis, Math.max(left + plot, ...ends) - left + 1, 1, grid);
  const axisLabel = 'instrument-tickets';
  text(canvas, axisLabel, left + Math.round((plot - textWidth(axisLabel)) / 2), axis + 8 + textHeight + 10, muted);
  bars.forEach((bar, row) => {
    const y = top + row * pitch + (pitch - barHeight) / 2;
    const label = bar.label.slice(0, 18);
    text(canvas, label, left - 8 - textWidth(label), y + (barHeight - textHeight) / 2, ink);
    spans[row].forEach((span, index) => {
      const edge = index && span.to - span.from >= 3 ? 1 : 0;
      canvas.rect(span.from + edge, y, span.to - span.from - edge, barHeight, span.colour);
      const count = String(span.count);
      if (textWidth(count) + 4 <= span.to - span.from - edge) {
        text(canvas, count, span.from + edge + Math.round((span.to - span.from - edge - textWidth(count)) / 2),
          y + (barHeight - textHeight) / 2, readableOn(span.colour));
      }
    });
    const total = spans[row].reduce((sum, span) => sum + span.count, 0);
    if (total) text(canvas, String(total), ends[row] + 6, y + (barHeight - textHeight) / 2, totalInk, true);
  });
  return { png: canvas.png(), width, height };
}
