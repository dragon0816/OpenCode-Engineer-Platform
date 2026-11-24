// Minimal Outlook compound message with two regular Unicode property streams.
export function syntheticSignatureMsg() {
  const sector = 512;
  const end = 0xfffffffe;
  const free = 0xffffffff;
  const file = Buffer.alloc(19 * sector);
  file.set(Buffer.from('d0cf11e0a1b11ae1', 'hex'));
  file.writeUInt16LE(0x003e, 24);
  file.writeUInt16LE(3, 26);
  file.writeUInt16LE(0xfffe, 28);
  file.writeUInt16LE(9, 30);
  file.writeUInt16LE(6, 32);
  file.writeUInt32LE(1, 44);
  file.writeUInt32LE(1, 48);
  file.writeUInt32LE(4096, 56);
  file.writeUInt32LE(end, 60);
  file.writeUInt32LE(end, 68);
  file.fill(0xff, 76, sector);
  file.writeUInt32LE(0, 76);
  const fat = file.subarray(sector, 2 * sector).fill(0xff);
  fat.writeUInt32LE(0xfffffffd, 0);
  fat.writeUInt32LE(end, 4);
  const directory = file.subarray(2 * sector, 3 * sector);
  function entry(index: number, name: string, type: number, next: number, child: number, start: number, size: number) {
    const record = directory.subarray(index * 128, (index + 1) * 128);
    record.write(name, 0, 'utf16le');
    record.writeUInt16LE((name.length + 1) * 2, 64);
    record[66] = type;
    record[67] = 1;
    record.writeUInt32LE(free, 68);
    record.writeUInt32LE(next, 72);
    record.writeUInt32LE(child, 76);
    record.writeUInt32LE(start, 116);
    record.writeBigUInt64LE(BigInt(size), 120);
  }
  entry(0, 'Root Entry', 5, free, 1, end, 0);
  entry(1, '__substg1.0_1000001F', 2, 2, free, 2, 4096);
  entry(2, '__substg1.0_5D01001F', 2, free, free, 10, 4096);
  for (const start of [2, 10]) {
    for (let i = start; i < start + 8; i++) fat.writeUInt32LE(i === start + 7 ? end : i + 1, 4 * i);
  }
  file.write('Synthetic message.\r\n\r\nRegards,\r\nCasey Example\r\nCompany: Sample Workshop\r\ncasey@example.org', 3 * sector, 'utf16le');
  file.write('casey@example.org', 11 * sector, 'utf16le');
  return file;
}
