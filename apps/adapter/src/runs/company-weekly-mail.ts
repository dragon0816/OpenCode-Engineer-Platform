// Adapted from AEP weekly_report/{chart,mail}.py.
import { crc32, deflateSync } from 'node:zlib';
import { record, string } from './company-connectors.ts';

const palette = [0x3567a8, 0xc7683d, 0x3c8672, 0x8663a6, 0xc58d2f, 0x497a8a, 0xb75670, 0x626a78];
const xml = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;').replaceAll("'", '&#39;');

function chunk(type: string, data: Buffer) {
  const bytes = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const result = Buffer.alloc(bytes.length + 8);
  result.writeUInt32BE(data.length);
  bytes.copy(result, 4);
  result.writeUInt32BE(crc32(bytes), result.length - 4);
  return result;
}

function pie(counts: number[]) {
  const width = 112;
  const total = counts.reduce((sum, count) => sum + count, 0);
  const bounds = counts.map((_, index) => counts.slice(0, index + 1).reduce((sum, count) => sum + count, 0) / total);
  const pixels = Buffer.alloc((1 + width * 3) * width);
  for (let y = 0; y < width; y++) {
    for (let x = 0; x < width; x++) {
      const right = x - (width - 1) / 2;
      const down = y - (width - 1) / 2;
      const turn = (Math.atan2(right, -down) / (2 * Math.PI) + 1) % 1;
      const sector = bounds.findIndex(bound => bound > turn);
      const color = Math.hypot(right, down) > 52 || sector === -1 ? 0xffffff : palette[sector];
      pixels.writeUIntBE(color, y * (1 + width * 3) + 1 + x * 3, 3);
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(width, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
}

export function renderWeeklyDraft(value: unknown) {
  const draft = record(value);
  const breakdown = record(draft.breakdown);
  const images: { id: string; base64: string }[] = [];
  const sections = Object.entries({ byAssignee: 'Assignee', byAccount: 'Account', byInstrument: 'Instrument' }).map(([key, label]) => {
    const entries = Object.entries(record(breakdown[key])).filter((entry): entry is [string, number] =>
      typeof entry[1] === 'number' && Number.isSafeInteger(entry[1]) && entry[1] > 0)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    if (!entries.length) return '';
    const head = entries.slice(0, entries.length > palette.length ? palette.length - 1 : palette.length);
    const tail = entries.slice(head.length);
    if (tail.length) head.push(['Other', tail.reduce((sum, [, count]) => sum + count, 0)]);
    const id = 'oep-weekly-' + key.toLowerCase();
    images.push({ id, base64: pie(head.map(([, count]) => count)).toString('base64') });
    const legend = head.map(([name, count], index) =>
      '<tr><td style="background:#' + palette[index].toString(16).padStart(6, '0') + '">&nbsp;</td><td>' +
      xml(name) + '</td><td>' + count + '</td></tr>').join('');
    return '<h3>' + label + '</h3><img src="cid:' + id + '" width="112" height="112" alt="' + label +
      ' activity"/><table>' + legend + '</table>';
  }).join('');
  return { ...draft, html: '<html><body>' + sections + '<pre style="white-space:pre-wrap">' +
    xml(string(draft.text, 64 * 1024)) + '</pre></body></html>', images };
}
