const sectionMarker = /^<!-- oep:section (\S+) -->[ \t]*$/;

export function* markdownLines(markdown) {
  const lines = markdown.split(/\r\n?|\n/);
  let fence;
  let htmlEnd;
  for (let index = 0, offset = 0; index < lines.length; index++) {
    const line = lines[index];
    if (htmlEnd === null && /^[ \t]*$/.test(line)) htmlEnd = undefined;
    const delimiter = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    const openingFence = htmlEnd === undefined && !fence && delimiter &&
      (delimiter[1][0] === '~' || !delimiter[2].includes('`')) ? delimiter[1] : undefined;
    const closingFence = Boolean(fence && delimiter && delimiter[1][0] === fence[0] &&
      delimiter[1].length >= fence.length && /^[ \t]*$/.test(delimiter[2]));
    yield { lines, index, line, offset, fenced: Boolean(fence), openingFence, closingFence };
    if (closingFence) fence = undefined;
    else if (openingFence) fence = openingFence;
    else if (!fence) {
      // A fence-looking line in a raw HTML block does not start a code block.
      if (htmlEnd === undefined) {
        const start = /^ {0,3}(<\/?[a-z][\w-]*(?=[\s/>]|$)|<!--|<\?|<!\[CDATA\[|<![A-Z])/i.exec(line)?.[1].toLowerCase();
        if (start) {
          if (/^<(?:script|pre|style|textarea)$/.test(start)) htmlEnd = new RegExp(`</${start.slice(1)}>`, 'i');
          else if (start === '<!--') htmlEnd = /-->/;
          else if (start === '<?') htmlEnd = /\?>/;
          else if (start === '<![cdata[') htmlEnd = /\]\]>/;
          else htmlEnd = start.startsWith('<!') ? />/ : null;
        }
      }
      if (htmlEnd?.test(line)) htmlEnd = undefined;
    }
    offset += line.length;
    if (markdown[offset] === '\r') offset++;
    if (markdown[offset] === '\n') offset++;
  }
}

export function* conversionMarkers(markdown) {
  for (const { line, offset, fenced } of markdownLines(markdown)) {
    const marker = !fenced && sectionMarker.exec(line);
    if (marker) yield { locator: marker[1], start: offset, end: offset + line.length };
  }
}

export function escapeSourceMarkers(markdown, closeFence) {
  let start = 0;
  let escaped = '';
  let fence;
  for (const { line, offset, fenced, openingFence, closingFence } of markdownLines(markdown)) {
    if (openingFence) fence = openingFence;
    if (closingFence) fence = undefined;
    if (!fenced && sectionMarker.test(line)) {
      escaped += markdown.slice(start, offset) + '\\';
      start = offset;
    }
  }
  if (closeFence && fence) return escaped + markdown.slice(start) + '\n' + fence;
  return escaped + markdown.slice(start);
}

export function stripConversionMarkers(markdown) {
  let start = 0;
  let stripped = '';
  const trailing = /(?:\r\n?|\n)(?:[ \t]*(?:\r\n?|\n))?/y;
  for (const marker of conversionMarkers(markdown)) {
    stripped += markdown.slice(start, marker.start);
    trailing.lastIndex = marker.end;
    start = marker.end + (trailing.exec(markdown)?.[0].length ?? 0);
  }
  return stripped + markdown.slice(start);
}
