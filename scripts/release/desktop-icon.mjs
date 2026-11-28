import { crc32, deflateSync } from 'node:zlib';

// Deterministic OEP application icon: a rounded square in the workbench primary colour
// with a white ring. Drawn in code so the repository needs no binary artwork.
const background = [0x18, 0x49, 0x60];

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function png(size) {
  const samples = 4;
  const rows = [];
  const radius = size * 0.22;
  const centre = size / 2;
  const outer = size * 0.34;
  const inner = size * 0.2;
  const coverage = (x, y) => {
    // Rounded-square mask with a one-pixel soft edge.
    const dx = Math.max(Math.abs(x - centre) - (centre - radius), 0);
    const dy = Math.max(Math.abs(y - centre) - (centre - radius), 0);
    return Math.min(Math.max(radius - Math.hypot(dx, dy) + 0.5, 0), 1);
  };
  const ring = (x, y) => {
    const distance = Math.hypot(x - centre, y - centre);
    return Math.min(Math.max(outer - distance + 0.5, 0), 1) * Math.min(Math.max(distance - inner + 0.5, 0), 1);
  };
  for (let row = 0; row < size; row++) {
    const line = Buffer.alloc(1 + size * samples);
    for (let column = 0; column < size; column++) {
      let alpha = 0;
      let white = 0;
      for (const [ox, oy] of [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]]) {
        const x = column + ox;
        const y = row + oy;
        const shape = coverage(x, y);
        alpha += shape / 4;
        white += shape * ring(x, y) / 4;
      }
      const mix = alpha ? white / alpha : 0;
      const offset = 1 + column * samples;
      for (let channel = 0; channel < 3; channel++) {
        line[offset + channel] = Math.round(background[channel] + (255 - background[channel]) * mix);
      }
      line[offset + 3] = Math.round(alpha * 255);
    }
    rows.push(line);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(rows), { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

export function desktopIcon() {
  const images = [16, 24, 32, 48, 64, 256].map((size) => ({ size, data: png(size) }));
  const header = Buffer.alloc(6 + images.length * 16);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, data }, index) => {
    const entry = 6 + index * 16;
    header[entry] = size === 256 ? 0 : size;
    header[entry + 1] = size === 256 ? 0 : size;
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(data.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += data.length;
  });
  return Buffer.concat([header, ...images.map(({ data }) => data)]);
}
