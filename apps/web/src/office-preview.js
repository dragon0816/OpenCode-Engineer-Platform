import { request } from './api.js';
import { message, setAttribute, setText } from './i18n.js';

// Slide, page and sheet views of Office files in the right panel: the adapter's rendering result (see
// apps/adapter/src/runs/office-preview.ts) is a PDF, OEP's own slide layout, sheets, or a text outline with a reason.

export const officeFile = (name) => /\.(?:pptx?|docx?|xlsx|xlsm|xls|csv)$/i.test(name);
const sheetChunk = 200;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined && text !== null) setText(node, text);
  if (className) node.className = className;
  return node;
}

function control(label, click, symbol) {
  const node = element('button', symbol ?? label);
  node.type = 'button';
  setAttribute(node, 'aria-label', label);
  setAttribute(node, 'title', label);
  node.addEventListener('click', click);
  return node;
}

// Message keys are written out so the catalog check can see every key in use.
const appNames = { slides: () => message('office.app.slides'), document: () => message('office.app.document'),
  workbook: () => message('office.app.workbook') };
const layoutNotices = { 'office-missing': () => message('office.layout.office-missing'),
  'conversion-failed': () => message('office.layout.conversion-failed'), 'conversion-timeout': () => message('office.layout.conversion-timeout') };
const outlineNotices = { 'office-missing': app => message('office.outline.office-missing', { app }),
  'conversion-failed': app => message('office.outline.conversion-failed', { app }),
  'conversion-timeout': app => message('office.outline.conversion-timeout', { app }),
  protected: () => message('office.outline.protected'), 'legacy-format': app => message('office.outline.legacy-format', { app }),
  unreadable: () => message('office.outline.unreadable') };

const colour = (value) => typeof value === 'string' && /^[\dA-F]{6}(?:[\dA-F]{2})?$/i.test(value) ? '#' + value : undefined;

function notice(text) {
  const node = element('p', text, 'office-notice');
  node.setAttribute('role', 'status');
  return node;
}

/** Shows one rendering result in body. */
export async function renderOffice(body, result, signal) {
  signal.throwIfAborted();
  if (result.kind === 'pdf') {
    const response = await request(result.url, { raw: true, signal });
    const [{ renderPDF }, bytes] = await Promise.all([import('./pdf-preview.js'), response.arrayBuffer()]);
    body.dataset.officeView = 'pdf';
    return renderPDF(body, bytes, signal, { slides: result.office === 'slides' });
  }
  if (result.kind === 'layout') return renderSlides(body, result, signal);
  if (result.kind === 'sheets') return renderWorkbook(body, result.workbook, signal);
  body.dataset.officeView = 'outline';
  const app = (appNames[result.office] ?? appNames.slides)();
  const parts = [notice((outlineNotices[result.reason] ?? outlineNotices.unreadable)(app))];
  if (result.text) {
    const heading = element('h3', message('office.outline'), 'office-outline-heading');
    parts.push(heading, element('pre', result.text, 'office-outline'));
  }
  body.replaceChildren(...parts);
}

function emu(value, width) {
  return `${(value / width * 100).toFixed(4)}cqw`;
}

function paragraphs(container, paras, width) {
  for (const para of paras ?? []) {
    const line = element('p', undefined, 'slide-paragraph');
    if (para.align === 'ctr') line.style.textAlign = 'center';
    else if (para.align === 'r') line.style.textAlign = 'right';
    else if (para.align === 'just' || para.align === 'dist') line.style.textAlign = 'justify';
    if (para.marL) line.style.paddingLeft = emu(para.marL, width);
    if (para.indent) line.style.textIndent = emu(para.indent, width);
    const first = para.runs?.[0];
    if (para.bullet) {
      const bullet = element('span', undefined, 'slide-bullet');
      bullet.textContent = para.bullet + ' ';
      if (first?.color) bullet.style.color = colour(first.color) ?? '';
      if (first?.size) bullet.style.fontSize = emu(first.size * 127, width);
      line.append(bullet);
    }
    if (!para.runs) {
      line.textContent = '​';
      line.style.fontSize = emu((para.size ?? 1800) * 127, width);
    }
    for (const run of para.runs ?? []) {
      const span = element('span');
      span.textContent = run.text;
      span.style.fontSize = emu(run.size * 127, width);
      if (run.b) span.style.fontWeight = '700';
      if (run.i) span.style.fontStyle = 'italic';
      if (run.u) span.style.textDecoration = 'underline';
      if (colour(run.color)) span.style.color = colour(run.color);
      if (run.font) span.style.fontFamily = `"${run.font}", "Microsoft JhengHei", "Segoe UI", sans-serif`;
      line.append(span);
    }
    container.append(line);
  }
}

function place(node, item, deck) {
  node.style.left = `${item.x / deck.width * 100}%`;
  node.style.top = `${item.y / deck.height * 100}%`;
  node.style.width = `${Math.max(0, item.w) / deck.width * 100}%`;
  node.style.height = `${Math.max(0, item.h) / deck.height * 100}%`;
  const transforms = [];
  if (item.rot) transforms.push(`rotate(${item.rot}deg)`);
  if (item.flipH && item.t === 'img') transforms.push('scaleX(-1)');
  if (item.flipV && item.t === 'img') transforms.push('scaleY(-1)');
  if (transforms.length) node.style.transform = transforms.join(' ');
}

function slideItem(item, deck) {
  const { width } = deck;
  if (item.t === 'line') {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'slide-line');
    svg.setAttribute('viewBox', `0 0 ${deck.width} ${deck.height}`);
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('aria-hidden', 'true');
    const line = document.createElementNS(svg.namespaceURI, 'line');
    const [x1, x2] = item.flipH ? [item.x + item.w, item.x] : [item.x, item.x + item.w];
    const [y1, y2] = item.flipV ? [item.y + item.h, item.y] : [item.y, item.y + item.h];
    for (const [name, value] of Object.entries({ x1, y1, x2, y2 })) line.setAttribute(name, String(value));
    line.setAttribute('stroke', colour(item.line) ?? '#000');
    line.setAttribute('stroke-width', String(Math.max(item.lineWidth ?? 12700, 6350)));
    svg.append(line);
    return svg;
  }
  const node = element('div', undefined, 'slide-item');
  place(node, item, deck);
  if (item.t === 'img') {
    node.classList.add('slide-picture');
    if (item.missing || item.media === undefined) {
      node.classList.add('slide-placeholder');
      setText(node, message('office.image-missing'));
      return node;
    }
    const image = element('img');
    image.alt = '';
    image.decoding = 'async';
    image.src = deck.media[item.media];
    const [left, top, right, bottom] = (item.crop ?? [0, 0, 0, 0]).map(value => value / 100000);
    const width = 100 / Math.max(0.01, 1 - left - right);
    const height = 100 / Math.max(0.01, 1 - top - bottom);
    image.style.width = `${width}%`;
    image.style.height = `${height}%`;
    image.style.left = `${-left * width}%`;
    image.style.top = `${-top * height}%`;
    node.append(image);
    return node;
  }
  if (item.t === 'object') {
    node.classList.add('slide-placeholder');
    setText(node, item.label === 'chart' ? message('office.chart') : message('office.object'));
    return node;
  }
  if (item.t === 'table') {
    node.classList.add('slide-table');
    const table = element('table');
    const total = item.cols.reduce((sum, value) => sum + value, 0) || 1;
    const group = element('colgroup');
    for (const value of item.cols) {
      const column = element('col');
      column.style.width = `${value / total * 100}%`;
      group.append(column);
    }
    table.append(group);
    for (const row of item.rows) {
      const tr = element('tr');
      for (const cell of row.cells) {
        if (cell.merged) continue;
        const td = element('td');
        if (cell.span) td.colSpan = cell.span;
        if (cell.rowSpan) td.rowSpan = cell.rowSpan;
        if (colour(cell.fill)) td.style.background = colour(cell.fill);
        td.style.borderColor = colour(item.line) ?? '#000';
        td.style.padding = `${emu(45720, width)} ${emu(91440, width)}`;
        paragraphs(td, cell.paras, width);
        tr.append(td);
      }
      table.append(tr);
    }
    node.append(table);
    return node;
  }
  if (colour(item.fill)) node.style.background = colour(item.fill);
  if (item.image !== undefined && deck.media[item.image]) {
    node.style.backgroundImage = `url("${deck.media[item.image]}")`;
    node.style.backgroundSize = '100% 100%';
  }
  if (item.line) node.style.border = `${emu(Math.max(item.lineWidth ?? 12700, 6350), width)} solid ${colour(item.line) ?? '#000'}`;
  if (item.geom === 'ellipse') node.style.borderRadius = '50%';
  else if (item.geom === 'roundRect') node.style.borderRadius = '1.5cqw';
  if (item.paras) {
    const text = element('div', undefined, 'slide-text');
    text.style.justifyContent = item.anchor === 'ctr' ? 'center' : item.anchor === 'b' ? 'flex-end' : 'flex-start';
    const [left, top, right, bottom] = item.inset ?? [91440, 45720, 91440, 45720];
    text.style.padding = [top, right, bottom, left].map(value => emu(value, width)).join(' ');
    if (item.vertical) text.style.writingMode = 'vertical-rl';
    paragraphs(text, item.paras, width);
    node.append(text);
  }
  return node;
}

/** OEP's own slide layout (used when PowerPoint is not installed), one slide at a time with slide n / N navigation. */
function renderSlides(body, result, signal) {
  const deck = result.layout;
  body.dataset.officeView = 'layout';
  const count = deck.slides.length;
  let current = 1;
  const status = notice((layoutNotices[result.reason] ?? layoutNotices['office-missing'])());
  const controls = element('div', undefined, 'pdf-controls office-slide-controls');
  const previous = control(message('preview.slidePrevious'), () => go(current - 1), '‹');
  const next = control(message('preview.slideNext'), () => go(current + 1), '›');
  const index = element('input', undefined, 'pdf-page-index');
  index.type = 'number';
  index.min = '1';
  index.max = String(count);
  setAttribute(index, 'aria-label', message('preview.slidePage'));
  index.addEventListener('change', () => go(index.valueAsNumber));
  const total = element('span', `/ ${count}`, 'pdf-page-count');
  setAttribute(total, 'aria-label', message('preview.slideCount', { count }));
  controls.append(previous, index, total, next);
  const hidden = element('p', message('office.hidden-slide'), 'office-hidden-slide');
  const frame = element('div', undefined, 'slide-frame');
  frame.tabIndex = 0;
  setAttribute(frame, 'aria-label', message('office.slide-view'));
  const stage = element('div', undefined, 'slide-stage');
  stage.style.aspectRatio = `${deck.width} / ${deck.height}`;
  frame.append(stage);
  frame.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowLeft' || event.key === 'PageUp') go(current - 1);
    else if (event.key === 'ArrowRight' || event.key === 'PageDown') go(current + 1);
    else return;
    event.preventDefault();
  });
  body.replaceChildren(status, controls, hidden, frame);

  function go(page) {
    if (!Number.isSafeInteger(page) || page < 1 || page > count) {
      index.value = String(current);
      return;
    }
    current = page;
    draw();
  }

  function draw() {
    if (signal.aborted) return;
    const slide = deck.slides[current - 1] ?? {};
    index.value = String(current);
    previous.disabled = current === 1;
    next.disabled = current === count;
    hidden.hidden = !slide.hidden;
    stage.style.background = colour(slide.background) ?? '#fff';
    stage.style.backgroundImage = slide.backgroundImage !== undefined && deck.media[slide.backgroundImage]
      ? `url("${deck.media[slide.backgroundImage]}")` : '';
    stage.replaceChildren(...(slide.items ?? []).map(item => slideItem(item, deck)));
    stage.dataset.slide = String(current);
  }
  draw();
}

function columnName(number) {
  let name = '';
  for (let value = number; value > 0; value = Math.floor((value - 1) / 26)) name = String.fromCharCode(65 + (value - 1) % 26) + name;
  return name;
}

/** Sheet tabs and a scrollable grid with column letters and row numbers; rows are added in chunks while scrolling. */
function renderWorkbook(body, workbook, signal) {
  body.dataset.officeView = 'sheets';
  const tabs = element('div', undefined, 'sheet-tabs');
  tabs.setAttribute('role', 'tablist');
  setAttribute(tabs, 'aria-label', message('sheet.tabs'));
  const status = element('p', undefined, 'sheet-status');
  status.setAttribute('role', 'status');
  const panel = element('div', undefined, 'sheet-panel');
  panel.setAttribute('role', 'tabpanel');
  body.replaceChildren(tabs, status, panel);
  const loaded = new Map();
  let observer;
  let active = -1;
  const buttons = workbook.sheets.map((sheet, index) => {
    const tab = element('button', undefined, 'sheet-tab');
    tab.type = 'button';
    tab.textContent = sheet.name;
    tab.dataset.uiContent = '';
    tab.setAttribute('role', 'tab');
    tab.id = `sheet-tab-${index}`;
    tab.addEventListener('click', () => void show(index));
    tab.addEventListener('keydown', (event) => {
      const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
      if (!step) return;
      event.preventDefault();
      const target = (index + step + workbook.sheets.length) % workbook.sheets.length;
      buttons[target].focus();
      void show(target);
    });
    tabs.append(tab);
    return tab;
  });
  signal.addEventListener('abort', () => observer?.disconnect(), { once: true });

  async function show(index) {
    if (index === active || signal.aborted) return;
    active = index;
    buttons.forEach((tab, position) => {
      tab.setAttribute('aria-selected', String(position === index));
      tab.tabIndex = position === index ? 0 : -1;
    });
    panel.setAttribute('aria-labelledby', buttons[index].id);
    observer?.disconnect();
    const sheet = workbook.sheets[index];
    if (!sheet.url) {
      setText(status, message('sheet.chart-sheet'));
      panel.replaceChildren();
      return;
    }
    setText(status, message('ui.loading'));
    try {
      if (!loaded.has(index)) loaded.set(index, await (await request(sheet.url, { raw: true, signal })).json());
    } catch {
      if (!signal.aborted && active === index) setText(status, message('office.failed'));
      return;
    }
    if (signal.aborted || active !== index) return;
    grid(loaded.get(index));
  }

  function grid(sheet) {
    const columns = Math.max(1, sheet.columns);
    const rowsByNumber = new Map(sheet.rows.map(row => [row.r, row]));
    const lastRow = sheet.storedRows;
    const summary = message('sheet.size', { rows: sheet.totalRows, columns });
    setText(status, lastRow ? summary : message('sheet.empty'));
    const parts = [];
    if (sheet.truncated) parts.push(notice(message('sheet.truncated', { shown: lastRow, total: sheet.totalRows })));
    const scroller = element('div', undefined, 'sheet-grid');
    scroller.tabIndex = 0;
    setAttribute(scroller, 'aria-label', message('sheet.grid', { name: sheet.name }));
    const table = element('table', undefined, 'sheet-table');
    const group = element('colgroup');
    const rowHeader = element('col');
    const headerWidth = Math.max(40, String(lastRow).length * 9 + 18);
    rowHeader.style.width = `${headerWidth}px`;
    group.append(rowHeader);
    const widths = [];
    for (let column = 1; column <= columns; column++) {
      const width = sheet.widths?.[column] ?? 64;
      widths.push(width);
      const col = element('col');
      col.style.width = `${width}px`;
      group.append(col);
    }
    const head = element('thead');
    const letters = element('tr');
    letters.append(element('th', undefined, 'sheet-corner'));
    for (let column = 1; column <= columns; column++) letters.append(element('th', columnName(column), 'sheet-column'));
    head.append(letters);
    const tbody = element('tbody');
    table.append(group, head, tbody);
    scroller.append(table);
    parts.push(scroller);
    panel.replaceChildren(...parts);
    const covered = new Set();
    const spans = new Map();
    for (const [top, left, bottom, right] of sheet.merges ?? []) {
      if (left > columns) continue;
      spans.set(`${top},${left}`, { rows: bottom - top + 1, columns: Math.min(right, columns) - left + 1 });
      for (let row = top; row <= bottom; row++) {
        for (let column = left; column <= Math.min(right, columns); column++) if (row !== top || column !== left) covered.add(`${row},${column}`);
      }
    }
    const frozenRows = Math.min(sheet.frozen?.rows ?? 0, lastRow);
    const frozenColumns = Math.min(sheet.frozen?.cols ?? 0, columns);
    const offsets = [];
    for (let column = 0, left = headerWidth; column < frozenColumns; column++) {
      offsets.push(left);
      left += widths[column];
    }
    let next = 1;
    const sentinel = element('tr', undefined, 'sheet-sentinel');
    const sentinelCell = element('td');
    sentinelCell.colSpan = columns + 1;
    sentinel.append(sentinelCell);
    function append() {
      const end = Math.min(lastRow, next + sheetChunk - 1);
      const fragment = document.createDocumentFragment();
      for (; next <= end; next++) {
        const data = rowsByNumber.get(next);
        if (data?.hidden) continue;
        const tr = element('tr');
        tr.dataset.row = String(next);
        if (next <= frozenRows) tr.className = 'sheet-frozen-row';
        if (data?.h) tr.style.height = `${data.h}px`;
        tr.append(element('th', String(next), 'sheet-row'));
        const cells = new Map((data?.c ?? []).map(cell => [cell[0], cell]));
        for (let column = 1; column <= columns; column++) {
          const key = `${next},${column}`;
          if (covered.has(key)) continue;
          const td = element('td');
          const cell = cells.get(column);
          const span = spans.get(key);
          if (span) {
            td.rowSpan = span.rows;
            td.colSpan = span.columns;
          }
          if (column <= frozenColumns) {
            td.classList.add('sheet-frozen-column');
            td.style.left = `${offsets[column - 1]}px`;
          }
          if (cell) {
            const [, text, styleIndex = 0, numeric] = cell;
            td.textContent = text;
            if (text.length > 12) td.title = text;
            const style = workbook.styles?.[styleIndex] ?? {};
            if (style.b) td.style.fontWeight = '700';
            if (style.i) td.style.fontStyle = 'italic';
            if (style.u) td.style.textDecoration = 'underline';
            if (colour(style.color)) td.style.color = colour(style.color);
            if (colour(style.fill)) td.style.background = colour(style.fill);
            if (style.wrap) td.classList.add('sheet-wrap');
            td.style.textAlign = style.align ?? (numeric ? 'right' : '');
          }
          tr.append(td);
        }
        fragment.append(tr);
      }
      tbody.insertBefore(fragment, sentinel.isConnected ? sentinel : null);
      if (next > lastRow) {
        sentinel.remove();
        observer?.disconnect();
      } else if (!sentinel.isConnected) tbody.append(sentinel);
      table.dataset.renderedRows = String(next - 1);
    }
    append();
    if (next <= lastRow) {
      observer = new IntersectionObserver((entries) => {
        if (entries.some(entry => entry.isIntersecting)) append();
      }, { root: scroller, rootMargin: '400px' });
      observer.observe(sentinel);
    }
    // Frozen rows and columns stay in view: sticky offsets below the column letters and after the row numbers.
    requestAnimationFrame(() => {
      let top = letters.getBoundingClientRect().height;
      for (const tr of tbody.querySelectorAll('.sheet-frozen-row')) {
        for (const cell of tr.children) cell.style.top = `${top}px`;
        top += tr.getBoundingClientRect().height;
      }
    });
  }

  const first = workbook.sheets.findIndex(sheet => sheet.url);
  return show(first < 0 ? 0 : first);
}
