// The taskbar overlay: a 32×32 PNG with the new-item count (1–9, then 9+) in white on red.
// Drawn here with a 3×5 pixel font so the shell needs no image library.
import { deflateSync } from 'node:zlib';

const glyphs: Record<string, string[]> = {
  '0': ['111', '101', '101', '101', '111'], '1': ['010', '110', '010', '010', '111'], '2': ['111', '001', '111', '100', '111'],
  '3': ['111', '001', '111', '001', '111'], '4': ['101', '101', '111', '001', '001'], '5': ['111', '100', '111', '001', '111'],
  '6': ['111', '100', '111', '101', '111'], '7': ['111', '001', '010', '010', '010'], '8': ['111', '101', '111', '101', '111'],
  '9': ['111', '101', '111', '001', '111'], '+': ['000', '010', '111', '010', '000'],
};

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(bytes: Buffer) {
  let c = 0xffffffff;
  for (const byte of bytes) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

export function badgeLabel(count: number) {
  return count > 9 ? '9+' : String(Math.max(0, Math.floor(count)));
}

export function badgePng(count: number, size = 32) {
  const label = badgeLabel(count);
  const scale = label.length > 1 ? 3 : 4;
  const width = label.length * 3 * scale + (label.length - 1) * scale;
  const left = Math.floor((size - width) / 2);
  const top = Math.floor((size - 5 * scale) / 2);
  const pixels = Buffer.alloc(size * size * 4);
  const center = (size - 1) / 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const inside = Math.hypot(x - center, y - center) <= size / 2 - 0.5;
      if (!inside) continue;
      const index = (y * size + x) * 4;
      // #B3261E: a red with white text above 4.5:1 contrast.
      pixels.set([0xb3, 0x26, 0x1e, 0xff], index);
      const column = x - left;
      const row = y - top;
      if (column < 0 || row < 0 || column >= width || row >= 5 * scale) continue;
      const glyph = Math.floor(column / (4 * scale));
      const within = column - glyph * 4 * scale;
      if (within >= 3 * scale) continue;
      if (glyphs[label[glyph]][Math.floor(row / scale)][Math.floor(within / scale)] === '1') pixels.set([0xff, 0xff, 0xff, 0xff], index);
    }
  }
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) pixels.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
