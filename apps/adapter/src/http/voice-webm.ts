// MediaRecorder emits a streaming WebM segment. Its duration can be missing, so
// bound both the block timestamps and the amount of Opus audio in the segment.
export function webmDurationMs(bytes: Buffer) {
  const invalid = () => { throw new Error('Invalid WebM/Opus recording'); };
  function vint(at: number, end: number, id = false) {
    const first = bytes[at];
    if (at >= end || !first) return invalid();
    const width = Math.clz32(first) - 23;
    if (at + width > end || (id && width > 4)) return invalid();
    let value = id ? first : first & (0xff >> width);
    let unknown = !id && value === (0xff >> width);
    for (let index = 1; index < width; index++) {
      const next = bytes[at + index];
      unknown &&= next === 0xff;
      value = value * 256 + next;
    }
    return { value, width, unknown };
  }

  function element(at: number, limit: number) {
    const id = vint(at, limit, true);
    const size = vint(at + id.width, limit);
    const start = at + id.width + size.width;
    const end = size.unknown ? limit : start + size.value;
    if (end > limit || size.unknown && id.value !== 0x18538067 && id.value !== 0x1f43b675) return invalid();
    return { id: id.value, start, end, unknown: size.unknown };
  }
  type Element = ReturnType<typeof element>;
  function* children(parent: Element) {
    for (let at = parent.start; at < parent.end;) {
      const field = element(at, parent.end);
      if (field.unknown) return invalid();
      yield field;
      at = field.end;
    }
  }
  function unsigned(field: Element) {
    const width = field.end - field.start;
    if (width < 1 || width > 6) return invalid();
    return bytes.readUIntBE(field.start, width);
  }

  const head = element(0, bytes.length);
  if (head.id !== 0x1a45dfa3) return invalid();
  const segment = element(head.end, bytes.length);
  if (segment.id !== 0x18538067 || segment.end !== bytes.length) return invalid();
  let scale = 1_000_000;
  let track: number | undefined;
  let endTime = 0;
  let packetTime = 0;
  const clusterId = 0x1f43b675;
  const segmentIds = new Set([clusterId, 0x114d9b74, 0x1549a966, 0x1654ae6b, 0x1c53bb6b, 0x1254c367, 0x1941a469, 0x1043a770]);
  function block(field: Element, timestamp: number | undefined) {
    const number = vint(field.start, field.end);
    const offset = field.start + number.width;
    if (!track || number.value !== track || number.unknown || timestamp === undefined || offset + 3 >= field.end ||
        bytes[offset + 2] & 6) return invalid(); // MediaRecorder writes one packet per block.
    const toc = bytes[offset + 3];
    const config = toc >> 3;
    const frameMs = config >= 16 ? 2.5 * 2 ** (config % 4) : config >= 12 ? 10 * 2 ** (config % 2) : [10, 20, 40, 60][config % 4];
    const countCode = toc & 3;
    if (countCode === 3 && offset + 4 >= field.end) return invalid();
    const count = countCode === 3 ? bytes[offset + 4] & 63 : countCode === 0 ? 1 : 2;
    const duration = count * frameMs;
    if (!duration || duration > 120) return invalid();
    const startTime = (timestamp + bytes.readInt16BE(offset)) * scale / 1_000_000;
    if (startTime < 0) return invalid();
    endTime = Math.max(endTime, startTime + duration);
    packetTime += duration;
  }

  for (let at = segment.start; at < segment.end;) {
    const field = element(at, segment.end);
    at = field.end;
    if (field.id === 0x1549a966) {
      if (packetTime) return invalid();
      for (const entry of children(field)) if (entry.id === 0x2ad7b1) scale = unsigned(entry);
      if (scale === 0) return invalid();
    } else if (field.id === 0x1654ae6b) {
      for (const entry of children(field)) {
        if (entry.id !== 0xae) continue;
        if (track) return invalid();
        let opus = false;
        for (const attribute of children(entry)) {
          if (attribute.id === 0x86) opus = attribute.end - attribute.start === 6 &&
            bytes.toString('latin1', attribute.start, attribute.end) === 'A_OPUS';
          if (attribute.id === 0xd7) track = unsigned(attribute);
        }
        if (!opus || !track) return invalid();
      }
    } else if (field.id === clusterId) {
      let timestamp;
      for (let cursor = field.start; cursor < field.end;) {
        const entry = element(cursor, field.end);
        if (field.unknown && segmentIds.has(entry.id)) { at = cursor; break; }
        if (entry.unknown) return invalid();
        if (entry.id === 0xe7) timestamp = unsigned(entry);
        else if (entry.id === 0xa3) block(entry, timestamp);
        else if (entry.id === 0xa0) for (const member of children(entry)) if (member.id === 0xa1) block(member, timestamp);
        cursor = entry.end;
      }
    } else if (field.unknown) return invalid();
  }
  if (!packetTime) return invalid();
  return Math.ceil(Math.max(endTime, packetTime));
}
