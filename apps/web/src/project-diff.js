import { formatNumber, joinText, message, setText } from './i18n.js';

// Myers' shortest edit script with a bounded edit distance for the workbench.
function sequenceDiff(before, after, limit) {
  if (!before.length) return after.map(value => ({ kind: 'added', value }));
  if (!after.length) return before.map(value => ({ kind: 'removed', value }));
  const trace = [];
  let frontier = new Map([[1, 0]]);
  for (let distance = 0; distance <= limit; distance++) {
    trace.push(frontier);
    const next = new Map();
    for (let diagonal = -distance; diagonal <= distance; diagonal += 2) {
      let x = furthest(frontier, distance, diagonal);
      let y = x - diagonal;
      while (x < before.length && y < after.length && before[x] === after[y]) { x++; y++; }
      next.set(diagonal, x);
      if (x < before.length || y < after.length) continue;
      const result = [];
      for (let depth = distance; depth >= 0; depth--) {
        const previous = trace[depth];
        const step = x - y;
        const insertion = insert(previous, depth, step);
        const previousX = previous.get(step + (insertion ? 1 : -1));
        const previousY = previousX - (step + (insertion ? 1 : -1));
        while (x > previousX && y > previousY) {
          result.push({ kind: 'context', value: before[--x] });
          y--;
        }
        if (depth) result.push(insertion ? { kind: 'added', value: after[--y] } : { kind: 'removed', value: before[--x] });
      }
      return result.reverse();
    }
    frontier = next;
  }
}

function insert(frontier, distance, diagonal) {
  return diagonal === -distance ||
    diagonal !== distance && frontier.get(diagonal - 1) < frontier.get(diagonal + 1);
}

function furthest(frontier, distance, diagonal) {
  return insert(frontier, distance, diagonal) ? frontier.get(diagonal + 1) : frontier.get(diagonal - 1) + 1;
}

const lines = text => text.replace(/\r\n?/g, '\n').match(/[^\n]*\n|[^\n]+$/g) ?? [];
const words = text => text.match(/[\p{L}\p{N}_]+|\s+|[^\p{L}\p{N}_\s]/gu) ?? [];
const maxLines = 8000;
const contextLines = 3;
const diffNotes = {
  binary: message('project.diff-binary'),
  encoding: message('project.diff-encoding'),
  large: message('project.diff-large'),
  unavailable: message('project.diff-unavailable'),
  absentBefore: joinText([message('project.before'), message('project.absent')]),
  absentAfter: joinText([message('project.after'), message('project.absent')]),
  lineEndings: message('project.diff-line-endings'),
  unchanged: message('project.diff-unchanged'),
};

function highlightWords(removed, added) {
  if (removed.text === added.text || removed.text.length + added.text.length > 4000) return;
  const changes = sequenceDiff(words(removed.text), words(added.text), 96);
  if (!changes?.some(({ kind, value }) => kind === 'context' && /\S/.test(value))) return;
  for (const line of [removed, added]) {
    line.parts = [];
    for (const { kind, value } of changes) {
      if (kind !== 'context' && kind !== line.kind) continue;
      const marked = kind !== 'context';
      const last = line.parts.at(-1);
      if (last?.marked === marked) last.text += value;
      else line.parts.push({ marked, text: value });
    }
  }
}

export function projectDiffHunks(before, after) {
  const oldLines = lines(before ?? '');
  const newLines = lines(after ?? '');
  if (oldLines.length > maxLines || newLines.length > maxLines) return;
  const edits = sequenceDiff(oldLines, newLines, 768);
  if (!edits) return;
  let old = 0;
  let next = 0;
  let added = 0;
  let removed = 0;
  const chunks = [];
  for (const { kind, value } of edits) {
    const context = kind === 'context';
    const row = { kind, text: value.replace(/\n$/, ''), noNewline: !context && !value.endsWith('\n') };
    if (kind !== 'added') row.old = ++old;
    if (kind !== 'removed') row.next = ++next;
    if (kind === 'added') added++;
    if (kind === 'removed') removed++;
    const current = chunks.at(-1);
    if (current?.context === context) current.rows.push(row);
    else chunks.push({ context, rows: [row] });
  }
  const groups = [];
  for (const [index, { context, rows }] of chunks.entries()) {
    if (!context) {
      const deletions = rows.filter(row => row.kind === 'removed');
      const insertions = rows.filter(row => row.kind === 'added');
      deletions.forEach((row, i) => { if (insertions[i]) highlightWords(row, insertions[i]); });
      groups.push({ rows: [...deletions, ...insertions] });
      continue;
    }
    const leading = index > 0 ? contextLines : 0;
    const trailing = index < chunks.length - 1 ? contextLines : 0;
    if (rows.length <= leading + trailing + 1) groups.push({ rows });
    else {
      if (leading) groups.push({ rows: rows.slice(0, leading) });
      groups.push({ collapsed: true, rows: rows.slice(leading, rows.length - trailing) });
      if (trailing) groups.push({ rows: rows.slice(-trailing) });
    }
  }
  const note = added || removed ? undefined : before === null ? 'absentBefore' : after === null ? 'absentAfter' :
    before === after ? 'unchanged' : 'lineEndings';
  return { added, removed, groups, note };
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) setText(node, text);
  return node;
}

function renderRow({ kind, old, next, text, parts, noNewline }) {
  const row = element('div', 'project-diff-row');
  row.dataset.change = kind;
  const sign = kind === 'added' ? '+' : kind === 'removed' ? '−' : '';
  const code = element('code');
  if (parts) {
    for (const part of parts) code.append(part.marked ? element('mark', null, part.text) : part.text);
  } else code.textContent = text;
  row.append(element('span', 'project-diff-number', old), element('span', 'project-diff-number', next),
    element('span', 'project-diff-sign', sign), code);
  if (noNewline) row.append(element('small', 'project-diff-no-newline', message('project.diff-no-newline')));
  return row;
}

export function renderProjectDiff(path, result) {
  const view = element('section', 'project-unified-diff');
  const title = element('strong', 'project-diff-path', path);
  const header = element('header', 'project-diff-header');
  const copy = element('button', 'project-diff-copy', message('project.copy-path'));
  copy.type = 'button';
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(path);
      setText(copy, message('chat.copied'));
    } catch { setText(copy, message('project.copy-path-failed')); }
  });
  header.append(title, copy);
  view.append(header);
  const diff = result.kind === 'diff' ? projectDiffHunks(result.before, result.after) : undefined;
  if (!diff) {
    const note = result.kind === 'diff' ? 'large' : result.kind;
    view.append(element('p', 'project-diff-note', diffNotes[note] ?? diffNotes.unavailable));
    return view;
  }
  const totals = element('span', 'project-diff-totals');
  totals.append(element('span', 'project-diff-add-count', () => '+' + formatNumber(diff.added)()), ' ',
    element('span', 'project-diff-remove-count', () => '−' + formatNumber(diff.removed)()));
  header.append(totals);
  if (diff.note) {
    view.append(element('p', 'project-diff-note', diffNotes[diff.note]));
    return view;
  }
  for (const { collapsed, rows } of diff.groups) {
    if (collapsed) {
      const group = element('details', 'project-diff-context');
      const summary = element('summary', null, message('project.diff-unmodified', { count: formatNumber(rows.length) }));
      group.append(summary);
      group.addEventListener('toggle', () => {
        if (group.open && group.childElementCount === 1) group.append(...rows.map(renderRow));
      });
      view.append(group);
    } else view.append(...rows.map(renderRow));
  }
  return view;
}
