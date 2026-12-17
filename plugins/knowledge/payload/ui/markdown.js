// Safe Markdown rendering for card sections, ported from OEP's own apps/web/src/markdown.js (the legacy Knowledge-Base
// card preview used it). Everything is built with DOM nodes and text, never HTML strings. Changes for the
// Application: its own catalogue (t), and no links: a sandboxed page cannot open them, so a link shows its label.
import { t } from './i18n.js';

const setText = (element, text) => { element.textContent = text; };
const message = key => t(key);

function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text) setText(element, text);
  if (className) element.className = className;
  return element;
}

function button(label, action) {
  const item = node('button', label);
  item.type = 'button';
  item.addEventListener('click', action);
  return item;
}

function inlineMarkdown(target, text, allowLinks = false, renderImage) {
  const stack = [];
  const parent = () => stack.at(-1)?.element ?? target;
  let offset = 0;
  for (const match of text.matchAll(/\\[\\`*_[\]()!|<]|(?<!`)(`+)(?!`)(.+?)(?<!`)\1(?!`)|!\[((?:\\.|[^\\\]])*)\]\((?:bi-asset:(image:\d{1,3})|(assets\/image-\d{1,3}\.(?:png|jpg|gif|webp|svg)))\)|\[([^\[\]\n]+)\]\(([^\s()]+(?:\([^\s()]*\)[^\s()]*)*)\)|\*+|_+/g)) {
    const [token, ticks, code, alt, asset, assetPath, label, href] = match;
    parent().append(text.slice(offset, match.index));
    offset = match.index + token.length;
    if (token.startsWith('\\')) parent().append(token.slice(1));
    else if (ticks) parent().append(node('code', /^ .*\S.* $/.test(code) ? code.slice(1, -1) : code));
    else if (asset || assetPath) parent().append(renderImage?.(alt.replace(/\\([\\[\]|])/g, '$1'), asset || assetPath) ?? token);
    else if (label) {
      let url;
      try { url = new URL(href); }
      catch { /* An invalid destination is displayed as source text. */ }
      // OEP's own links: a help topic, a Doctor item, and an assistant's conversation (Main points the owner to an
      // assistant that works only in its own conversation, 2026-12-13).
      if (allowLinks && /^\/#(?:oep-doc=\d+\.\d+\.\d+\/[a-z0-9-]+\/[a-z0-9-]+|doctor=[a-z-]+|assistant=[a-z0-9][a-z0-9_-]{0,79})$/.test(href)) {
        const link = node('a');
        link.href = href;
        if (href.startsWith('/#assistant=')) link.dataset.assistantLink = href.slice('/#assistant='.length);
        inlineMarkdown(link, label, false);
        parent().append(link);
      } else if (allowLinks && ['http:', 'https:'].includes(url?.protocol)) {
        const link = node('a');
        link.href = url.href;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        inlineMarkdown(link, label, false);
        parent().append(link);
      } else parent().append(token);
    } else {
      const before = text[match.index - 1] ?? ' ';
      const after = text[offset] ?? ' ';
      const intraword = token[0] === '_' && /[\p{L}\p{N}]/u.test(before) && /[\p{L}\p{N}]/u.test(after);
      if (intraword || token.length > 3) { parent().append(token); continue; }
      let remaining = token;
      while (/\S/u.test(before) && stack.length &&
          (remaining === stack.at(-1).marker || token.length === 3 && remaining.startsWith(stack.at(-1).marker))) {
        const { marker, element } = stack.pop();
        remaining = remaining.slice(marker.length);
        parent().append(element);
      }
      if (/\S/u.test(after) && remaining) {
        const markers = remaining.length === 3 ? [remaining.slice(0, 2), remaining[0]] : [remaining];
        for (const marker of markers) stack.push({ marker, element: node(marker.length === 2 ? 'strong' : 'em') });
      } else parent().append(remaining);
    }
  }
  parent().append(text.slice(offset));
  while (stack.length) {
    const { marker, element } = stack.pop();
    parent().append(marker);
    while (element.firstChild) parent().append(element.firstChild);
  }
  return target;
}

const markdownItem = (line) => /^([ \t]*)([-*+]|\d+\.)[ \t]+(.*)$/.exec(line);
const listIndent = (indent) => indent.replaceAll('\t', '    ').length;

function appendMarkdownList(target, lines, start, renderImage) {
  const levels = [];
  const base = listIndent(markdownItem(lines[start])[1]);
  let index = start;
  for (; index < lines.length; index++) {
    const match = markdownItem(lines[index]);
    if (!match || listIndent(match[1]) < base) break;
    const indent = listIndent(match[1]);
    const ordered = match[2].endsWith('.');
    while (levels.length && (levels.at(-1).indent > indent ||
        levels.at(-1).indent === indent && levels.at(-1).ordered !== ordered)) levels.pop();
    if (levels.at(-1)?.indent !== indent) {
      const list = node(ordered ? 'ol' : 'ul');
      if (ordered) list.start = Number.parseInt(match[2], 10);
      (levels.at(-1)?.list.lastElementChild ?? target).append(list);
      levels.push({ indent, ordered, list });
    }
    levels.at(-1).list.append(inlineMarkdown(node('li'), match[3], false, renderImage));
  }
  return index;
}

function tableCells(line) {
  const cells = [''];
  for (const token of line.trim().match(/(?<!\x60)(\x60+)(?!\x60).*?(?<!\x60)\1(?!\x60)|\\.|[^|\\\x60]+|[\\|\x60]/g) ?? []) {
    if (token === '|') cells.push('');
    else cells[cells.length - 1] += token;
  }
  if (line.trimStart().startsWith('|')) cells.shift();
  if (cells.length > 1 && cells.at(-1) === '') cells.pop();
  return cells.map(value => value.trim());
}

export function appendMarkdown(target, text, makeButton = button, renderImage, renderCode) {
  const lines = text.split(/\r?\n/);
  const endings = renderCode && text.match(/\r?\n/g);
  const inline = (element, value) => inlineMarkdown(element, value, false, renderImage);
  for (let i = 0; i < lines.length;) {
    const line = lines[i++];
    const fence = /^ {0,3}(`{3,}|~{3,})[ \t]*(\S*)[ \t]*(.*)$/.exec(line);
    if (fence) {
      const [, marker, language, info] = fence;
      const close = new RegExp(`^ {0,3}${marker[0]}{${marker.length},}[ \\t]*$`);
      const start = i;
      while (i < lines.length && !close.test(lines[i])) i++;
      const block = lines.slice(start, i);
      const closed = i < lines.length;
      const value = block.join('\n');
      const section = node('div', '', 'code-block');
      const pre = node('pre');
      const code = node('code', value);
      pre.append(code);
      section.append(pre);
      const source = renderCode && block.map((line, index) => line + (index < block.length - 1 ? endings[start + index] : '')).join('');
      if (renderCode?.(section, { language, info: info.trim(), text: source, closed })) setText(code, source);
      else {
        const copy = makeButton(message('md.copy'), async () => {
          try { await navigator.clipboard.writeText(value); setText(copy, message('md.copied')); }
          catch { setText(copy, message('md.copyFailed')); }
        });
        section.prepend(copy);
      }
      target.append(section);
      if (closed) i++;
    } else if (/^#{1,6} /.test(line)) {
      const count = line.indexOf(' ');
      target.append(inline(node(`h${Math.min(count + 1, 6)}`), line.slice(count + 1)));
    } else if (markdownItem(line)) {
      i = appendMarkdownList(target, lines, i - 1, renderImage);
    } else if (line.includes('|') && i < lines.length && /^\s*\|?\s*:?-{3,}/.test(lines[i]) && tableCells(lines[i]).every((value) => /^:?-{3,}:?$/.test(value))) {
      i++;
      const wrapper = node('div', '', 'message-table');
      const table = node('table');
      const head = table.createTHead().insertRow();
      head.append(...tableCells(line).map((value) => inline(node('th'), value)));
      const body = table.createTBody();
      while (i < lines.length && lines[i].includes('|')) {
        body.insertRow().append(...tableCells(lines[i++]).map((value) => inline(node('td'), value)));
      }
      wrapper.append(table);
      target.append(wrapper);
    } else if (line.startsWith('> ')) {
      const quote = node('blockquote');
      const excerpts = [line.slice(2)];
      while (lines[i]?.startsWith('> ')) excerpts.push(lines[i++].slice(2));
      target.append(quote);
      inline(quote, excerpts.join('\n'));
    } else if (line.trim()) {
      target.append(inline(node('p'), line));
    }
  }
}
