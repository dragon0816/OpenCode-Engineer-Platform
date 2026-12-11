// Code cards for fenced blocks in assistant replies (owner request 2026-12-11): a header with the language and file
// name, copy and download, line numbers, syntax highlighting with the bundled highlight.js and a collapsed view of long
// blocks. HTML is shown as source and never rendered. Highlighting runs once per block text, when the block is first
// on screen, and the result is reused by later refreshes of the chat.
import { message, setAttribute, setText } from './i18n.js';

const known = new Map([
  ['md', ['markdown', 'Markdown', 'md']], ['markdown', ['markdown', 'Markdown', 'md']],
  ['html', ['xml', 'HTML', 'html']], ['htm', ['xml', 'HTML', 'html']], ['xml', ['xml', 'XML', 'xml']],
  ['yaml', ['yaml', 'YAML', 'yaml']], ['yml', ['yaml', 'YAML', 'yml']],
  ['python', ['python', 'Python', 'py']], ['py', ['python', 'Python', 'py']],
  ['javascript', ['javascript', 'JavaScript', 'js']], ['js', ['javascript', 'JavaScript', 'js']],
  ['mjs', ['javascript', 'JavaScript', 'mjs']], ['jsx', ['javascript', 'JSX', 'jsx']],
  ['typescript', ['typescript', 'TypeScript', 'ts']], ['ts', ['typescript', 'TypeScript', 'ts']], ['tsx', ['typescript', 'TSX', 'tsx']],
  ['json', ['json', 'JSON', 'json']], ['jsonc', ['json', 'JSON', 'json']],
]);

/** Blocks longer than this many lines start collapsed. */
export const collapsedLines = 30;
const highlightLimit = 64 * 1024;
const highlighted = new Map();
const expanded = new Set();
const copyResults = new Map();
let highlighter;

/** The highlight.js language, display name and file extension of a fence language, or undefined for a plain block. */
export function codeLanguage(language) {
  // ```yaml:config.yml``` names its language before the colon and a file after it.
  const entry = known.get(String(language ?? '').split(':')[0].toLowerCase());
  return entry && { language: entry[0], label: entry[1], extension: entry[2] };
}

/** A file name the fence names: ```python app.py```, ```js title="app.js"``` or ```yaml:config.yml```. */
export function fenceFileName(language, info) {
  const words = [String(language ?? '').split(':').slice(1).join(':'), ...String(info ?? '').split(/\s+/)];
  for (const word of words) {
    const value = (/^(?:title|file|filename|name)=(.+)$/i.exec(word)?.[1] ?? word).replace(/^["']|["']$/g, '');
    const name = value.split(/[\\/]/).at(-1);
    if (name && name.length <= 80 && /^[\p{L}\p{N}_][\p{L}\p{N}_.-]*\.[\p{L}\p{N}]{1,10}$/u.test(name)) return name;
  }
}

function loadHighlighter() {
  highlighter ??= import('./project-highlight.js').then(module => module.default).catch(() => undefined);
  return highlighter;
}

/**
 * Copies highlight.js output into `target` without trusting it as markup: it is parsed in an inert template, and only
 * text and highlight.js `<span class="hljs-…">` elements are copied. Everything else becomes its text.
 */
function appendHighlighted(target, html) {
  const template = document.createElement('template');
  template.innerHTML = html;
  const copy = (from, to) => {
    for (const child of from.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) to.append(child.data);
      else if (child.nodeType === Node.ELEMENT_NODE && child.localName === 'span') {
        const span = document.createElement('span');
        const classes = [...child.classList].filter(name => /^hljs-[\w-]+$/.test(name) || /^[\w-]+_$/.test(name));
        if (classes.length) span.className = classes.join(' ');
        copy(child, span);
        to.append(span);
      } else to.append(child.textContent ?? '');
    }
  };
  copy(template.content, target);
}

const observer = typeof IntersectionObserver === 'function' ? new IntersectionObserver(entries => {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    observer.unobserve(entry.target);
    void highlight(entry.target);
  }
}, { rootMargin: '400px 0px' }) : undefined;

async function highlight(code) {
  const { language, source } = code.dataset;
  const text = code.textContent;
  const key = language + '\0' + text;
  if (!highlighted.has(key)) {
    const library = await loadHighlighter();
    if (!library) return;
    try { highlighted.set(key, library.highlight(text, { language, ignoreIllegals: true }).value); }
    catch { return; }
    // Long conversations keep at most this many highlighted blocks.
    if (highlighted.size > 400) highlighted.delete(highlighted.keys().next().value);
  }
  if (!code.isConnected || code.textContent !== text || source !== 'plain') return;
  const html = highlighted.get(key);
  code.replaceChildren();
  appendHighlighted(code, html);
  code.dataset.source = 'highlighted';
}

function cardButton(label, ariaLabel, className, action) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = className;
  setText(button, label);
  setAttribute(button, 'aria-label', ariaLabel);
  button.addEventListener('click', action);
  return button;
}

function showCopied(button, key) {
  const result = copyResults.get(key);
  if (!result || result.until <= Date.now()) {
    copyResults.delete(key);
    setText(button, message('chat.code-copy'));
    return;
  }
  setText(button, result.label);
  setTimeout(() => { if (button.isConnected) showCopied(button, key); }, result.until - Date.now());
}

/**
 * Renders a code card into a `.code-block` section. Returns false for languages without a card; the caller then keeps
 * its plain block. `key` names the block across refreshes, for its expanded state and copy result.
 */
export function renderCodeCard(section, { language, info, text }, key) {
  const kind = codeLanguage(language);
  if (!kind) return false;
  const value = text.replace(/\r\n?/g, '\n');
  const lines = value.split('\n');
  if (lines.length > 1 && lines.at(-1) === '') lines.pop();
  const fileName = fenceFileName(language, info);
  section.classList.add('code-card');
  section.dataset.language = kind.language;

  const header = document.createElement('div');
  header.className = 'code-card-header';
  header.setAttribute('role', 'group');
  setAttribute(header, 'aria-label', message('chat.code-actions', { language: kind.label }));
  const title = document.createElement('span');
  title.className = 'code-card-title';
  const languageLabel = document.createElement('span');
  languageLabel.className = 'code-card-language';
  languageLabel.textContent = kind.label;
  title.append(languageLabel);
  if (fileName) {
    const file = document.createElement('span');
    file.className = 'code-card-file';
    file.textContent = fileName;
    title.append(file);
  }
  const copy = cardButton(message('chat.code-copy'), message('chat.code-copy-label', { language: kind.label }), 'code-card-copy', async () => {
    let label;
    try { await navigator.clipboard.writeText(value); label = message('chat.copied'); }
    catch { label = message('chat.could-not-copy'); }
    copyResults.set(key, { label, until: Date.now() + 1500 });
    const current = copy.isConnected ? copy : document.querySelector(`[data-code-key="${CSS.escape(key)}"] .code-card-copy`);
    if (current) showCopied(current, key);
  });
  if (copyResults.has(key)) showCopied(copy, key);
  const downloadName = fileName ?? `snippet.${kind.extension}`;
  const download = cardButton(message('chat.code-download'), message('chat.code-download-label', { name: downloadName }), 'code-card-download', () => {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([value], { type: 'text/plain;charset=utf-8' }));
    link.download = downloadName;
    link.hidden = true;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
  });
  const actions = document.createElement('span');
  actions.className = 'code-card-actions';
  actions.append(copy, download);
  header.append(title, actions);

  const body = document.createElement('div');
  body.className = 'code-card-body';
  body.tabIndex = 0;
  body.setAttribute('role', 'region');
  setAttribute(body, 'aria-label', message('chat.code-region', { language: kind.label, count: lines.length }));
  const numbers = document.createElement('pre');
  numbers.className = 'code-card-lines';
  numbers.setAttribute('aria-hidden', 'true');
  numbers.textContent = lines.map((_, index) => index + 1).join('\n');
  const pre = document.createElement('pre');
  pre.className = 'code-card-source';
  const code = document.createElement('code');
  code.textContent = lines.join('\n');
  code.dataset.language = kind.language;
  code.dataset.source = 'plain';
  pre.append(code);
  body.append(numbers, pre);
  section.dataset.codeKey = key;
  section.replaceChildren(header, body);

  if (lines.length > collapsedLines) {
    const toggle = cardButton('', '', 'code-card-expand', () => {
      if (expanded.has(key)) expanded.delete(key); else expanded.add(key);
      apply();
      if (!expanded.has(key)) section.scrollIntoView({ block: 'nearest' });
    });
    const apply = () => {
      const open = expanded.has(key);
      body.classList.toggle('collapsed', !open);
      toggle.setAttribute('aria-expanded', String(open));
      setText(toggle, open ? message('chat.code-collapse') : message('chat.code-expand-all', { count: lines.length }));
      toggle.removeAttribute('aria-label');
    };
    apply();
    section.append(toggle);
  }

  if (value.length <= highlightLimit) {
    const cached = highlighted.get(kind.language + '\0' + code.textContent);
    if (cached !== undefined) {
      code.replaceChildren();
      appendHighlighted(code, cached);
      code.dataset.source = 'highlighted';
    } else if (observer) observer.observe(code);
    else void highlight(code);
  }
  return true;
}
