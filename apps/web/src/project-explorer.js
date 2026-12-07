import { errorText, rememberWorkbenchPreference, request, workbenchPreference } from './api.js';
import { htmlFile, renderHTML } from './document-preview.js';
import { getLocale, message, setAttribute, setText } from './i18n.js';
import { appendMarkdown } from './markdown.js';
import { officeFile, renderOffice } from './office-preview.js';
import { renderProjectDiff } from './project-diff.js';

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) setText(node, text);
  if (className) node.className = className;
  return node;
}

function button(text, click) {
  const node = element('button', text);
  node.type = 'button';
  node.addEventListener('click', click);
  return node;
}

const icons = {
  folder: 'M3 6h7l2 2h9v11H3z',
  file: 'M6 3h8l4 4v14H6zM14 3v5h4',
  code: 'm8 7-5 5 5 5m8-10 5 5-5 5m-3-13-2 16',
  text: 'M5 5h14M5 10h14M5 15h14M5 20h9',
  image: 'M3 4h18v16H3zM3 16l5-5 5 5 3-3 5 5M15 9h2',
};
const markerLabels = { new: message('project.marker-new'), modified: message('project.marker-modified') };
const gitLabels = {
  A: message('project.git-added'), M: message('project.git-modified'), D: message('project.git-deleted'),
  U: message('project.git-untracked'), folder: message('project.git-folder'),
};

function icon({ kind, name }) {
  const extension = name.split('.').at(-1).toLowerCase();
  const type = kind === 'directory' ? 'folder' : /^(png|jpe?g|gif|webp|svg|bmp|ico)$/.test(extension) ? 'image' :
    /^(js|mjs|ts|tsx|jsx|py|go|rs|cpp|c|cs|java|html|css|json|ya?ml|sh|ps1|sql)$/.test(extension) ? 'code' :
    /^(md|txt|csv|log)$/.test(extension) ? 'text' : 'file';
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.dataset.fileType = type;
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', icons[type]);
  svg.append(path);
  return svg;
}

const fileLanguages = new Map(Object.entries({
  py: 'python', js: 'javascript', mjs: 'javascript', jsx: 'javascript',
  ts: 'typescript', tsx: 'typescript', sh: 'bash', ps1: 'powershell', bat: 'dos',
  json: 'json', yaml: 'yaml', yml: 'yaml', xml: 'xml', html: 'xml', htm: 'xml',
  css: 'css', md: 'markdown', markdown: 'markdown', toml: 'ini', ini: 'ini',
  sql: 'sql', c: 'c', cpp: 'cpp', h: 'c', cs: 'csharp', java: 'java', go: 'go', rs: 'rust',
}));
const highlightLimit = 64 * 1024;
const htmlImageLimit = 512 * 1024;

function relativeImagePath(file, src) {
  if (!src || src.startsWith('/') || src.includes('\\') || /^[a-z][a-z\d+.-]*:/i.test(src)) return;
  const parts = file.split('/').slice(0, -1);
  for (const segment of src.split(/[?#]/, 1)[0].split('/')) {
    let name;
    try { name = decodeURIComponent(segment); } catch { return; }
    if (!name || name === '.') continue;
    if (name === '..') {
      if (!parts.length) return;
      parts.pop();
    } else {
      if (/[\/:\\]/.test(name)) return;
      parts.push(name);
    }
  }
  return parts.join('/');
}

async function htmlImage(result, signal) {
  // The sandboxed HTML frame cannot fetch same-origin resources with the workbench's pairing.
  if (result.kind !== 'image' || result.bytes > htmlImageLimit || !/^image\/(png|jpeg|gif|webp)$/.test(result.mime)) return;
  const response = await request(result.url, { raw: true, signal });
  const blob = await response.blob();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

function previewControls(body, controls, code, text, file, type, read, signal) {
  const preview = element('div', null, type === 'markdown' ? 'project-markdown' : 'project-html');
  controls.setAttribute('role', 'group');
  setAttribute(controls, 'aria-label', message('project.view-mode'));
  const sourceButton = button(message('project.source'), () => show(false));
  const previewButton = button(message('project.preview'), () => show(true));
  controls.prepend(sourceButton, previewButton);
  body.append(controls, preview);
  const key = type === 'markdown' ? 'markdownPreview' : 'htmlPreview';
  let rendered = false;

  async function render() {
    if (type === 'markdown') {
      appendMarkdown(preview, text);
      return;
    }
    setText(preview, message('ui.loading'));
    const images = new Map();
    await renderHTML(preview, new Response(text), file.name, signal, {
      showLinks: false,
      allowInlineImages: false,
      imageSource: node => relativeImagePath(file.path, node.getAttribute('src')?.trim()),
      loadImage: path => {
        if (!images.has(path) && images.size < 16) {
          images.set(path, read(path).then(result => htmlImage(result, signal)).catch(() => undefined));
        }
        return images.get(path);
      },
    });
  }

  function show(visible, save = true) {
    if (save) rememberWorkbenchPreference(key, visible);
    code.hidden = visible;
    preview.hidden = !visible;
    sourceButton.setAttribute('aria-pressed', String(!visible));
    previewButton.setAttribute('aria-pressed', String(visible));
    if (visible && !rendered) {
      rendered = true;
      void render().catch(() => {
        if (!signal.aborted) setText(preview, message('chat.could-not-load-the-preview'));
      });
    }
  }
  show(workbenchPreference(key, type === 'markdown'), false);
}

function originalButton(status, open, signal) {
  const original = button(message('project.open-original'), async () => {
    original.disabled = true;
    status.replaceChildren();
    try { await open(); }
    catch (error) {
      if (!signal.aborted) setText(status, errorText(error, message('project.open-original-error')));
    } finally { original.disabled = false; }
  });
  original.className = 'project-open-original';
  return original;
}

/** PowerPoint, Word and Excel files and CSV: slide, page or sheet view rendered by the adapter, next to 「開啟原檔」. */
async function officeContents(body, render, open, signal) {
  const status = element('p', null, 'project-file-status');
  status.setAttribute('role', 'status');
  const controls = element('div', null, 'project-preview-controls');
  controls.append(originalButton(status, open, signal));
  const view = element('div', message('office.loading'), 'office-view');
  body.replaceChildren(controls, status, view);
  try {
    const result = await render();
    if (!signal.aborted) await renderOffice(view, result, signal);
  } catch (error) {
    if (!signal.aborted) setText(view, errorText(error, message('office.failed')));
  }
}

function fileContents(body, result, file, read, open, signal) {
  body.replaceChildren();
  const status = element('p', null, 'project-file-status');
  status.setAttribute('role', 'status');
  const original = button(message('project.open-original'), async () => {
    original.disabled = true;
    status.replaceChildren();
    try { await open(); }
    catch (error) {
      if (!signal.aborted) setText(status, errorText(error, message('project.open-original-error')));
    } finally { original.disabled = false; }
  });
  original.className = 'project-open-original';
  const controls = element('div', null, 'project-preview-controls');
  controls.append(original);
  const size = () => new Intl.NumberFormat(getLocale()).format(result.bytes);
  const details = message('project.file-details', { name: file.name, size, type: result.mime });
  if (result.kind === 'pdf') {
    const frame = element('iframe', null, 'project-pdf');
    frame.title = file.name;
    frame.src = result.url;
    body.append(controls, status, frame);
  } else if (result.kind === 'image') {
    const image = element('img', null, 'project-preview-image');
    image.alt = file.name;
    image.src = result.url;
    image.addEventListener('error', () => image.replaceWith(element('p', details)), { once: true });
    body.append(controls, status, image);
  } else if (result.kind === 'text') {
    const text = result.text.replaceAll('\r\n', '\n').replaceAll('\r', '\n');
    const count = text.split('\n').length;
    const code = element('div', null, 'project-code');
    code.tabIndex = 0;
    setAttribute(code, 'aria-label', message('project.file-source'));
    const numbers = element('pre', Array.from({ length: count }, (_, index) => index + 1).join('\n'), 'project-line-numbers');
    numbers.setAttribute('aria-hidden', 'true');
    const source = element('pre', text, 'project-source');
    code.append(numbers, source);
    const language = fileLanguages.get(file.name.split('.').at(-1).toLowerCase());
    if (language && text.length <= highlightLimit && new TextEncoder().encode(text).length <= highlightLimit) {
      void import('./project-highlight.js').then(({ default: highlighter }) => {
        if (!signal.aborted) source.innerHTML = highlighter.highlight(text, { language }).value;
      }).catch(() => { /* Keep the plain text if highlighting is unavailable. */ });
    }
    const previewType = language === 'markdown' ? 'markdown' : htmlFile(file.name) ? 'html' : null;
    if (result.truncated) body.append(element('p', message('project.text-truncated'), 'project-file-status'));
    body.append(status);
    if (previewType) previewControls(body, controls, code, text, file, previewType, read, signal);
    else body.append(controls);
    body.append(code);
  } else {
    const description = result.kind === 'large' ? message('project.file-large', { size, limit: result.limit / (1024 * 1024) }) : details;
    body.append(element('p', description), controls, status);
  }
}

export function openProjectExplorer(preview, entry, openPreview, openFiles, projectSignal) {
  const endpoint = '/api/agents/' + entry.id + '/project-files';
  const send = (data, signal, raw = false) => request(endpoint, { data: { ...data, revision: entry.projectFolder.revision }, signal, raw });
  const toolbar = element('div', null, 'project-explorer-toolbar');
  const status = element('p', null, 'project-tree-status');
  status.setAttribute('role', 'status');
  const tree = element('ul', null, 'project-tree');
  tree.setAttribute('role', 'tree');
  setAttribute(tree, 'aria-label', message('project.files'));
  const hideNoise = element('input');
  hideNoise.type = 'checkbox';
  const preference = 'oep.projectHideNoise';
  hideNoise.checked = localStorage.getItem(preference) !== 'false';
  const hideLabel = element('label', null, 'agent-checkbox');
  hideLabel.append(hideNoise, element('span', message('project.hide-noise')));
  toolbar.append(hideLabel);
  preview.body.append(toolbar, status, tree);
  let directoryRequests = new AbortController();
  let activePath = '';
  let refreshing = false;
  let queued = false;
  const listings = new Map();
  const expanded = new Set();

  function focusItem(item) {
    if (!item) return;
    tree.querySelector('[tabindex="0"]')?.setAttribute('tabindex', '-1');
    item.tabIndex = 0;
    activePath = item.dataset.projectPath;
    item.focus({ preventScroll: true });
    item.firstElementChild.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  function openFile(file, opener) {
    const tab = openPreview('project-file:' + file.path, file.name, opener);
    tab.heading.title = file.path;
    if (tab.onActivate) return;
    const controls = element('div', null, 'project-diff-controls');
    const content = element('div', null, 'project-file-content');
    let showingDiff = false;
    let diffKey;
    const toggleDiff = button(message('project.diff'), () => {
      showingDiff = !showingDiff;
      void render();
    });
    toggleDiff.className = 'project-diff-toggle';
    controls.append(toggleDiff);
    tab.body.replaceChildren(controls, content);
    const state = { file, tab, render };
    openFiles.set(file.path, state);
    tab.signal.addEventListener('abort', () => openFiles.delete(file.path), { once: true });
    let loading;

    async function render(refresh = false) {
      const file = state.file;
      controls.hidden = !file.gitMark;
      showingDiff &&= Boolean(file.gitMark);
      toggleDiff.setAttribute('aria-pressed', String(showingDiff));
      tab.heading.hidden = showingDiff;
      if (refresh && !showingDiff) return;
      loading?.abort();
      loading = new AbortController();
      const signal = AbortSignal.any([loading.signal, tab.signal]);
      if (!refresh) {
        diffKey = undefined;
        setText(content, message('ui.loading'));
      }
      try {
        if (showingDiff) {
          const result = await send({ action: 'diff', path: file.path }, signal);
          if (signal.aborted) return;
          const key = JSON.stringify(result);
          if (key !== diffKey) content.replaceChildren(renderProjectDiff(file.path, result));
          diffKey = key;
          return;
        }
        if (file.removed) {
          setText(content, message('project.file-deleted'));
          return;
        }
        const read = path => send({ action: 'read', path }, signal);
        const open = () => send({ action: 'open', path: file.path }, signal);
        if (officeFile(file.name)) {
          await officeContents(content, () => send({ action: 'render', path: file.path }, signal), open, signal);
          return;
        }
        const result = await read(file.path);
        if (!signal.aborted) fileContents(content, result, file, read, open, signal);
      } catch (error) {
        if (!signal.aborted) setText(content, file.pending && error.status === 404 ? message('project.file-pending') : errorText(error));
      }
    }
    tab.onActivate = render;
    void render();
  }

  function draw() {
    const root = listings.get('');
    const hadFocus = tree.contains(document.activeElement);
    tree.replaceChildren(...(root?.entries ?? []).map(item => row(item, 1)));
    const items = [...tree.querySelectorAll('[role="treeitem"]')];
    const active = items.find(item => item.dataset.projectPath === activePath) ?? items[0];
    tree.tabIndex = active ? -1 : 0;
    if (active) {
      active.tabIndex = 0;
      activePath = active.dataset.projectPath;
      if (hadFocus) focusItem(active);
    } else if (hadFocus) tree.focus();
  }

  function row(file, level) {
    const directory = file.kind === 'directory';
    const open = directory && expanded.has(file.path);
    const item = element('li', null, 'project-tree-item');
    item.setAttribute('role', 'treeitem');
    item.setAttribute('aria-level', String(level));
    const markerLabel = gitLabels[file.gitMark] ?? markerLabels[file.marker];
    setAttribute(item, 'aria-label', markerLabel ? message('project.marked-file', { name: file.name, marker: markerLabel }) : file.name);
    item.dataset.projectPath = file.path;
    item.dataset.featureFocus = 'project-tree:' + file.path;
    item.tabIndex = -1;
    if (directory) item.setAttribute('aria-expanded', String(open));
    const line = element('span', null, 'project-tree-line');
    const chevron = element('span', directory ? (open ? '⌄' : '›') : '', 'project-tree-chevron');
    chevron.setAttribute('aria-hidden', 'true');
    const name = element('span', file.name, 'project-tree-name');
    name.title = file.name;
    line.append(chevron, icon(file), name);
    if (file.gitMark || file.marker) {
      if (file.gitMark) line.dataset.git = file.gitMark;
      const symbol = file.gitMark === 'folder' ? '●' : file.gitMark ?? (file.marker === 'new' ? 'U' : '●');
      const marker = element('span', symbol, 'project-file-marker');
      if (file.marker) marker.dataset.marker = file.marker;
      marker.setAttribute('aria-hidden', 'true');
      setAttribute(marker, 'title', markerLabel);
      line.append(marker);
    }
    item.append(line);
    line.addEventListener('click', () => {
      focusItem(item);
      if (directory) toggle(file.path);
      else openFile(file, item);
    });
    item.addEventListener('keydown', event => {
      if (event.target !== item) return;
      const items = [...tree.querySelectorAll('[role="treeitem"]')];
      const index = items.indexOf(item);
      switch (event.key) {
        case 'ArrowUp': focusItem(items[index - 1]); break;
        case 'ArrowDown': focusItem(items[index + 1]); break;
        case 'Home': focusItem(items[0]); break;
        case 'End': focusItem(items.at(-1)); break;
        case 'ArrowRight':
          if (directory && !open) toggle(file.path);
          else focusItem(item.querySelector('[role="treeitem"]'));
          break;
        case 'ArrowLeft':
          if (open) toggle(file.path);
          else focusItem(item.parentElement.closest('[role="treeitem"]'));
          break;
        case 'Enter':
        case ' ':
          if (directory) toggle(file.path);
          else openFile(file, item);
          break;
        default: return;
      }
      event.preventDefault();
    });
    if (open) {
      const group = element('ul');
      group.setAttribute('role', 'group');
      group.append(...(listings.get(file.path)?.entries ?? []).map(child => row(child, level + 1)));
      item.append(group);
    }
    return item;
  }

  function requestDirectory(path, signal) {
    return send({ action: 'list', path, hideNoise: hideNoise.checked }, signal);
  }

  async function load(path) {
    const signal = AbortSignal.any([preview.signal, directoryRequests.signal]);
    try {
      const result = await requestDirectory(path, signal);
      if (signal.aborted) return;
      listings.set(path, result);
      draw();
      setText(status, result.truncated ? message('project.directory-limit') : result.entries.length ? '' : message('project.directory-empty'));
    } catch (error) {
      if (!signal.aborted) {
        expanded.delete(path);
        draw();
        setText(status, errorText(error));
      }
    }
  }

  function toggle(path) {
    if (expanded.delete(path)) { draw(); return; }
    expanded.add(path);
    draw();
    if (!listings.has(path)) void load(path);
  }

  async function reload() {
    if (projectSignal.aborted) return;
    if (refreshing) { queued = true; return; }
    refreshing = true;
    directoryRequests.abort();
    directoryRequests = new AbortController();
    const signal = AbortSignal.any([projectSignal, directoryRequests.signal]);
    try {
      const parent = path => path.slice(0, Math.max(0, path.lastIndexOf('/')));
      const visited = new Set(preview.signal.aborted ? [] : ['', ...expanded]);
      for (const path of openFiles.keys()) visited.add(parent(path));
      const results = await Promise.allSettled([...visited].map(path => requestDirectory(path, signal)));
      if (signal.aborted) return;
      [...visited].forEach((path, i) => {
        const result = results[i];
        if (result.status === 'fulfilled') listings.set(path, result.value);
        else { listings.delete(path); expanded.delete(path); }
      });
      if (!preview.signal.aborted) {
        const [root] = results;
        if (root.status === 'rejected') throw root.reason;
        draw();
        setText(status, root.value.truncated ? message('project.directory-limit') :
          root.value.entries.length ? '' : message('project.directory-empty'));
      }
      for (const [path, state] of openFiles) {
        const current = listings.get(parent(path))?.entries.find(file => file.path === path && file.kind === 'file');
        const old = state.file;
        state.file = current ?? { ...old, gitMark: undefined, removed: undefined, version: undefined, pending: undefined };
        const changed = ['version', 'removed', 'gitMark', 'pending'].some(key => old[key] !== state.file[key]);
        if (state.tab.isActive()) void state.render(!changed);
      }
    } catch (error) {
      if (!signal.aborted) setText(status, errorText(error));
    } finally {
      refreshing = false;
      if (queued) { queued = false; void reload(); }
    }
  }

  let watchRequest;
  let reconnect;
  async function watch(signal) {
    try {
      const response = await send({ action: 'watch', path: '', hideNoise: hideNoise.checked }, signal, true);
      let pending = '';
      for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
        pending += chunk;
        let end;
        while ((end = pending.indexOf('\n\n')) !== -1) {
          if (pending.startsWith('data: ')) void reload();
          pending = pending.slice(end + 2);
        }
      }
    } catch (error) {
      if (signal.aborted) return;
      if (error.status && error.status < 500) {
        if (!listings.has('')) void reload();
        return;
      }
    }
    if (signal.aborted) return;
    // Reconnect after a failed native watcher. The list still refreshes while the watcher is unavailable.
    void reload();
    reconnect = setTimeout(() => void watch(signal), 4000);
  }

  function restartWatch() {
    clearTimeout(reconnect);
    watchRequest?.abort();
    watchRequest = new AbortController();
    void watch(AbortSignal.any([projectSignal, watchRequest.signal]));
  }
  projectSignal.addEventListener('abort', () => clearTimeout(reconnect), { once: true });
  hideNoise.addEventListener('change', () => {
    localStorage.setItem(preference, String(hideNoise.checked));
    directoryRequests.abort();
    listings.clear();
    void reload();
    restartWatch();
  });
  setText(status, message('ui.loading'));
  void reload();
  restartWatch();
  return reload;
}
