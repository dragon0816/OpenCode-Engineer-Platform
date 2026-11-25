import { errorText } from './api.js';
import { biDocumentIssues } from './bi-documents.js';
import { formatDate, message, resolveText, setText } from './i18n.js';
import { appendMarkdown } from './markdown.js';

export function element(tag, content) {
  const node = document.createElement(tag);
  if (content !== undefined) setText(node, content);
  return node;
}

export function button(label, action, name) {
  const node = element('button', label);
  node.type = 'button';
  if (name) node.dataset.biMarkdown = name;
  node.addEventListener('click', action);
  return node;
}

function actions(...buttons) {
  const row = element('div');
  row.className = 'bi-actions';
  row.append(...buttons);
  return row;
}

let nextEditor = 0;
function editorTabs(edit, preview, render, readOnly) {
  const tabs = element('div');
  tabs.className = 'bi-markdown-tabs';
  tabs.setAttribute('role', 'tablist');
  tabs.setAttribute('aria-label', 'Markdown');
  const editTab = button(message('biMarkdown.edit'), () => select(false), 'edit');
  const previewTab = button(message('biMarkdown.preview'), () => select(true), 'preview');
  const id = 'bi-markdown-' + ++nextEditor;
  for (const [name, control, content] of [['edit', editTab, edit], ['preview', previewTab, preview]]) {
    control.id = id + '-' + name;
    content.id = control.id + '-body';
    control.setAttribute('role', 'tab');
    control.setAttribute('aria-controls', content.id);
    content.setAttribute('role', 'tabpanel');
    content.setAttribute('aria-labelledby', control.id);
    tabs.append(control);
  }
  function select(showPreview) {
    edit.hidden = showPreview;
    preview.hidden = !showPreview;
    editTab.setAttribute('aria-selected', String(!showPreview));
    previewTab.setAttribute('aria-selected', String(showPreview));
    editTab.tabIndex = showPreview ? -1 : 0;
    previewTab.tabIndex = showPreview ? 0 : -1;
    if (showPreview) render();
  }
  tabs.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const showPreview = event.key === 'End' || event.key !== 'Home' && document.activeElement === editTab;
    select(showPreview);
    (showPreview ? previewTab : editTab).focus();
  });
  select(readOnly);
  return { tabs, select };
}

function diff(original, edited) {
  const before = original.split('\n');
  const after = edited.split('\n');
  let start = 0;
  let end = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  while (end < before.length - start && end < after.length - start && before.at(-end - 1) === after.at(-end - 1)) end++;
  if (start === before.length && start === after.length) return element('p', message('biMarkdown.sameOriginal'));
  const result = element('pre');
  result.className = 'bi-markdown-diff';
  for (const [tag, lines, prefix] of [['del', before, '− '], ['ins', after, '+ ']]) {
    const block = lines.slice(start, lines.length - end);
    if (block.length) result.append(element(tag, block.map(line => prefix + line).join('\n')));
  }
  return result;
}

export async function conversionEditor(api, panel, title, id, updated, active) {
  const { body, signal } = panel;
  if (body.childElementCount) return;
  const status = element('p');
  status.setAttribute('role', 'status');
  body.append(element('h3', title), status);
  try {
    let saved = await api.call('bi.conversionmarkdown', { id });
    if (signal.aborted) return;
    const edit = element('div');
    const preview = element('div');
    preview.className = 'bi-markdown-preview';
    const input = element('textarea');
    input.className = 'bi-markdown-input';
    input.setAttribute('aria-label', resolveText(message('biMarkdown.source')));
    input.dataset.biMarkdown = 'source';
    input.value = saved.markdown;
    edit.append(input);
    const comparison = element('details');
    comparison.open = saved.edited;
    const content = element('div');
    comparison.append(element('summary', message('biMarkdown.diff')), content);
    const audit = element('p');
    const { tabs } = editorTabs(edit, preview, () => {
      preview.replaceChildren();
      appendMarkdown(preview, input.value);
    }, false);
    let saving = false;
    const save = button(message('ui.save'), () => revise(input.value), 'save-source');
    const revert = button(message('biMarkdown.revert'), () => revise(null), 'revert');
    function render() {
      save.disabled = saving || input.value === saved.markdown;
      revert.disabled = saving || !saved.edited;
      setText(audit, saved.at ? message('biMarkdown.audit', { actor: message('biMarkdown.owner'), date: formatDate(saved.at) }) : '');
      if (comparison.open) content.replaceChildren(diff(saved.original, input.value));
    }
    async function revise(markdown) {
      if (saving || signal.aborted || !active()) return;
      if (markdown === null && input.value !== saved.markdown && !revert.dataset.confirm) {
        revert.dataset.confirm = 'true';
        setText(status, message('biMarkdown.discardWarning'));
        return;
      }
      saving = input.readOnly = true;
      render();
      try {
        const result = await api.call('bi.reviseconversion', { id, revision: saved.revision, markdown });
        if (signal.aborted) return;
        saved = result.conversion;
        input.value = saved.markdown;
        comparison.open = saved.edited;
        if (!preview.hidden) { preview.replaceChildren(); appendMarkdown(preview, input.value); }
        setText(status, result.run.conversion.stale ? message('biMarkdown.stale') : message('biMarkdown.saved'));
        updated(result.run);
      } catch (error) { if (!signal.aborted) setText(status, errorText(error)); }
      finally { saving = input.readOnly = false; render(); }
    }
    comparison.addEventListener('toggle', render);
    input.addEventListener('input', () => { delete revert.dataset.confirm; render(); });
    body.append(tabs, edit, preview, actions(save, revert), audit, comparison);
    render();
  } catch (error) {
    if (!signal.aborted) setText(status, errorText(error));
  }
}

export function quoteMarkdown({ field, quote, source, locator, start }) {
  return [`### ${field}`, ...quote.split('\n').map(line => '> ' + line),
    'Locator: ' + JSON.stringify({ source, locator, ...(start >= 0 && { start }) })].join('\n');
}

export function cardMarkdown({ type, title, domain, fields, body, quotes }) {
  const values = Object.entries(fields);
  const metadata = ['---', `type: ${JSON.stringify(type)}`, `title: ${JSON.stringify(title)}`, `domain: ${JSON.stringify(domain)}`,
    ...(values.length ? ['fields:', ...values.map(([key, value]) => `  ${JSON.stringify(key)}: ${JSON.stringify(value)}`)] : ['fields: {}']), '---'];
  return [...metadata, '', ...(body ? [body, ''] : []), '<!-- oep:evidence -->', ...quotes.flatMap(quote => ['', quoteMarkdown(quote)]), ''].join('\n');
}

export function cardEditor({ initial, fields, editable, panel, saveCard, getPassage, form, discard, actionPending,
  changed, modeChanged }) {
  const base = cardMarkdown(initial);
  const root = element('section');
  root.className = 'bi-markdown-card';
  const edit = element('div');
  const preview = element('div');
  preview.className = 'bi-markdown-preview';
  const input = element('textarea');
  input.className = 'bi-markdown-input';
  input.setAttribute('aria-label', 'Markdown');
  input.setAttribute('wrap', 'off');
  input.readOnly = !editable;
  input.value = base;
  input.setSelectionRange(base.length, base.length);
  input.dataset.biMarkdown = 'card';
  const markers = element('div');
  markers.className = 'bi-markdown-markers';
  const inputRow = element('div');
  inputRow.className = 'bi-markdown-input-row';
  inputRow.append(markers, input);
  const issues = element('div');
  issues.className = 'bi-markdown-issues';
  issues.setAttribute('role', 'alert');
  edit.append(inputRow, issues);
  const source = element('div');
  source.className = 'bi-markdown-source';
  const status = element('p');
  status.setAttribute('role', 'status');
  let saving = false;
  let sequence = 0;
  let formMode = false;
  let formDirty = false;
  let confirm = false;
  const evidenceMarker = '<!-- oep:evidence -->';
  const show = editorTabs(edit, preview, () => {
    preview.replaceChildren();
    const text = input.value.replace(new RegExp('^' + evidenceMarker + '$', 'm'), '## ' + resolveText(message('biMarkdown.evidence')));
    const end = text.indexOf('\n---\n', 4);
    if (end >= 0 && text.startsWith('---\n')) {
      const metadata = element('pre', text.slice(4, end));
      metadata.className = 'bi-markdown-metadata';
      preview.append(metadata);
      appendMarkdown(preview, text.slice(end + 5));
    } else appendMarkdown(preview, text);
  }, !editable);
  const save = button(message('biMarkdown.verify'), () => commit(input.value), 'save-card');
  const selectSource = button(message('biBuilder.selectPassage'), () => {
    const first = initial.quotes[0];
    openPassage(first?.source, first?.quote, first?.start);
  }, 'select-source');
  const discardButton = discard && button(discard.label, discard.run, 'discard');
  const toggle = button(message('biMarkdown.form'), () => {
    formMode = !formMode;
    show.tabs.hidden = markdownActions.hidden = formMode;
    markdownBody.hidden = formMode;
    form.hidden = !formMode;
    setText(toggle, formMode ? message('biMarkdown.mode') : message('biMarkdown.form'));
    setText(status, input.value !== base || formDirty ? message('biMarkdown.switchWarning') : '');
    confirm = false;
    modeChanged?.(formMode);
  }, 'toggle-form');
  const markdownBody = element('div');
  markdownBody.append(edit, preview, source);
  const markdownActions = actions(...(editable ? [save, selectSource] : initial.quotes.length ? [selectSource] : []));
  if (form) {
    form.hidden = true;
    form.addEventListener('input', () => { formDirty = true; confirm = false; });
    root.append(actions(toggle, ...(discardButton ? [discardButton] : [])));
  } else if (discardButton) root.append(actions(discardButton));
  root.append(status, show.tabs, markdownBody, markdownActions, ...(form ? [form] : []));

  const syncMarkers = () => { markers.style.setProperty('--markdown-scroll', -input.scrollTop + 'px'); };
  input.addEventListener('scroll', syncMarkers);
  input.addEventListener('input', () => {
    markers.replaceChildren();
    issues.replaceChildren();
    changed?.(input.value !== base);
    confirm = false;
  });

  function displayErrors(errors) {
    const lines = input.value.split('\n');
    markers.replaceChildren();
    issues.replaceChildren();
    for (const { line, code, field } of errors) {
      const label = code === 'parse' ? message('biMarkdown.parse') :
        code === 'missing-evidence' ? message('biMarkdown.required') : biDocumentIssues[code];
      const marker = element('span', '•');
      marker.style.setProperty('--markdown-line', String(line - 1));
      markers.append(marker);
      const jump = button(message('biMarkdown.line', { line, detail: label, field: field ? ` (${field})` : '' }), () => {
        show.select(false);
        const offset = lines.slice(0, line - 1).join('\n').length + (line > 1 ? 1 : 0);
        input.focus();
        input.setSelectionRange(offset, offset + (lines[line - 1]?.length ?? 0));
        input.scrollTop = Math.max(0, (line - 4) * 21);
      });
      jump.dataset.line = line;
      jump.dataset.error = code;
      issues.append(jump);
    }
    syncMarkers();
  }

  function mayCommit(fromForm) {
    if (saving || panel.signal.aborted || actionPending?.()) return false;
    if ((fromForm ? input.value !== base : formDirty) && !confirm) {
      confirm = true;
      setText(status, message('biMarkdown.discardWarning'));
      return false;
    }
    return true;
  }

  async function commit(markdown, fromForm = false) {
    if (!mayCommit(fromForm)) return;
    saving = input.readOnly = save.disabled = true;
    setText(status, message('biMarkdown.verifying'));
    try {
      const result = await saveCard(markdown);
      if (panel.signal.aborted) return;
      if (result?.errors) {
        if (fromForm) { input.value = markdown; toggle.click(); }
        show.select(false);
        displayErrors(result.errors);
        setText(status, message('biMarkdown.invalid'));
      } else if (result?.benchmarkFailed) setText(status, message('biMarkdown.benchmarkFailed'));
      else setText(status, message('biMarkdown.saved'));
    } catch (error) { if (!panel.signal.aborted) setText(status, errorText(error)); }
    finally { saving = input.readOnly = save.disabled = false; }
  }

  function insertQuote(data) {
    show.select(false);
    const marker = input.value.indexOf(evidenceMarker);
    const inEvidence = marker >= 0 && input.selectionStart >= marker + evidenceMarker.length;
    const start = inEvidence ? input.selectionStart : input.value.length;
    const end = inEvidence ? input.selectionEnd : start;
    input.setRangeText('\n\n' + quoteMarkdown(data) + '\n\n', start, end, 'end');
    input.focus();
    input.dispatchEvent(new Event('input'));
    setText(status, message('biBuilder.quoteAttached'));
  }

  async function openPassage(key, quote = '', offset) {
    const request = ++sequence;
    try {
      const passage = await getPassage(key);
      if (request !== sequence || panel.signal.aborted || !passage) return;
      const excerpt = element('pre');
      excerpt.className = 'bi-candidate-passage';
      excerpt.tabIndex = 0;
      const at = offset >= 0 && passage.text.slice(offset, offset + quote.length) === quote ? offset : passage.text.indexOf(quote);
      if (quote && at >= 0) excerpt.append(passage.text.slice(0, at), element('mark', quote), passage.text.slice(at + quote.length));
      else excerpt.textContent = passage.text;
      const fieldPicker = element('select');
      fieldPicker.setAttribute('aria-label', resolveText(message('biMarkdown.evidenceField')));
      for (const field of fields) fieldPicker.append(new Option(field, field));
      const focused = initial.quotes.find(item => item.source === passage.id && item.quote === quote);
      if (focused) fieldPicker.value = focused.field;
      const insert = button(message('biMarkdown.insert'), () => {
        const selection = window.getSelection();
        if (!selection?.rangeCount || !excerpt.contains(selection.anchorNode) || !excerpt.contains(selection.focusNode) ||
            !selection.toString().trim() || selection.toString().length > 1200 || !fieldPicker.value) {
          setText(status, message('biBuilder.selectQuote'));
          return;
        }
        const prefix = document.createRange();
        prefix.selectNodeContents(excerpt);
        const range = selection.getRangeAt(0);
        prefix.setEnd(range.startContainer, range.startOffset);
        insertQuote({ field: fieldPicker.value, quote: selection.toString(), source: passage.id,
          locator: passage.locator, start: prefix.toString().length });
      }, 'insert-quote');
      const previous = button(message('biBuilder.previousPassage'), () => openPassage(passage.previous));
      const next = button(message('biBuilder.nextPassage'), () => openPassage(passage.next));
      previous.disabled = passage.previous === undefined;
      next.disabled = passage.next === undefined;
      source.replaceChildren(element('h4', message('biBuilder.convertedPassage')), element('p', passage.ref + ' · ' + passage.locator),
        actions(previous, next), excerpt, ...(editable ? [actions(fieldPicker, insert)] : []));
      excerpt.focus();
      const mark = excerpt.querySelector('mark');
      if (mark) excerpt.scrollTop = Math.max(0, mark.offsetTop - excerpt.offsetTop - 32);
    } catch (error) { if (!panel.signal.aborted && request === sequence) setText(status, errorText(error)); }
  }

  return { root, commit, openPassage, mayCommit };
}
