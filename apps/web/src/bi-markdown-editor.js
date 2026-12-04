import { errorText, request } from './api.js';
import { biDocumentIssues } from './bi-documents.js';
import { domainName } from './bi-inspection.js';
import { sourceLocation, sourceViews } from './bi-source-passage.js';
import { formatDate, joinText, message, resolveText, setAttribute, setText } from './i18n.js';
import { appendMarkdown } from './markdown.js';
import { stripConversionMarkers } from './conversion-markers.js';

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
  const strip = element('div');
  strip.className = 'bi-markdown-tabs';
  const tabs = element('div');
  tabs.setAttribute('role', 'tablist');
  tabs.setAttribute('aria-label', 'Markdown');
  strip.append(tabs);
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
    render(showPreview);
  }
  tabs.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const showPreview = event.key === 'End' || event.key !== 'Home' && document.activeElement === editTab;
    select(showPreview);
    (showPreview ? previewTab : editTab).focus();
  });
  select(readOnly);
  return { strip, tabs, select };
}

export function skillMarkdownEditor(panel, { save, revert }) {
  const edit = element('div');
  const input = element('textarea');
  input.className = 'bi-markdown-input';
  input.wrap = 'soft';
  input.maxLength = 18_000;
  setAttribute(input, 'aria-label', message('biBuilder.skillInstructions'));
  input.dataset.biMarkdown = 'skill';
  edit.append(input);
  const preview = element('div');
  preview.className = 'bi-markdown-preview';
  const state = element('p');
  state.setAttribute('role', 'status');
  const status = element('p');
  status.setAttribute('role', 'status');
  const scope = element('p');
  scope.className = 'bi-current-domain';
  let saved = '';
  let changed = false;
  let locked = true;
  let available = true;
  let busy = false;
  let canRevert = false;
  let canSelect = false;
  let committing = false;
  let currentState;
  let scopeLabel;
  const states = {
    changed: message('biBuilder.changedSkill'),
    dirty: message('model.unsaved'),
    unavailable: message('biBuilder.unavailableSkill'),
    locked: message('biBuilder.outOfScopeSkill'),
  };
  const dirty = () => input.value !== saved;
  const confirmDiscard = () => !dirty() || window.confirm(resolveText(message('chat.discard-unsaved-settings')));
  function renderPreview() {
    if (preview.hidden) return;
    preview.replaceChildren();
    appendMarkdown(preview, input.value);
  }
  const { strip, select } = editorTabs(edit, preview, renderPreview, true);
  const saveButton = button(message('ui.save'), async () => {
    if (changed && !window.confirm(resolveText(message('biBuilder.replaceChangedSkill')))) return;
    committing = true;
    try { await save(input.value.trim(), status); }
    finally { committing = false; }
  }, 'save-skill');
  saveButton.classList.add('bi-primary');
  const revertButton = button(message('biBuilder.resetSkill'), async () => {
    if (!confirmDiscard()) return;
    committing = true;
    try { await revert(status); }
    finally { committing = false; }
  }, 'reset-skill');
  const reload = button(message('biBuilder.reloadSkill'), () => {
    if (!confirmDiscard()) return;
    input.value = saved;
    changed = false;
    render();
    renderPreview();
    strip.querySelector('[aria-selected="true"]').focus();
  }, 'reload-skill');
  function render() {
    if (!dirty()) changed = false;
    input.readOnly = locked || busy;
    saveButton.disabled = input.readOnly || (!canSelect && !dirty());
    revertButton.disabled = input.readOnly || (!canRevert && !dirty());
    reload.hidden = !changed;
    reload.disabled = busy;
    const nextState = changed ? states.changed : dirty() ? states.dirty : !available ? states.unavailable : locked ? states.locked : '';
    if (nextState !== currentState) {
      currentState = nextState;
      setText(state, nextState);
    }
  }
  input.addEventListener('input', render);
  panel.canClose = () => !committing && confirmDiscard();
  panel.body.classList.add('bi-skill-markdown');
  panel.body.append(scope, strip, edit, preview, state, actions(saveButton, revertButton, reload), status);
  return {
    panel,
    markdown: () => input.value,
    apply(markdown) {
      input.value = markdown;
      select(false);
      render();
      input.focus();
    },
    update(next, replaceDraft = false) {
      const before = input.value;
      const markdown = next.markdown?.replace(/\r\n?/g, '\n');
      if (markdown !== undefined) {
        if (replaceDraft || !dirty()) input.value = markdown;
        else if (saved !== markdown) changed = true;
        saved = markdown;
      }
      ({ busy, available, canRevert, canSelect } = next);
      locked = !next.inScope || !available;
      if (scopeLabel !== next.scope) setText(scope, scopeLabel = next.scope);
      render();
      if (input.value !== before) renderPreview();
    },
  };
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

export function appendConversionMarkdown(target, markdown, api, id, signal) {
  appendMarkdown(target, markdown.replace(/!\[((?:\\.|[^\\\]])*)\]\(assets\/(?:unsupported|image-\d{1,3}\.unavailable)\)/g, '[$1]'), undefined, (alt, asset) => {
    const placeholder = element('span', alt);
    void api.call('bi.conversionasset', { id, asset }).then(({ mime, base64 }) => {
      if (signal.aborted || !placeholder.isConnected) return;
      const image = element('img');
      image.alt = alt;
      image.className = 'bi-conversion-image';
      const url = URL.createObjectURL(new Blob([Uint8Array.fromBase64(base64)], { type: mime }));
      image.addEventListener('load', () => URL.revokeObjectURL(url), { once: true });
      image.addEventListener('error', () => { URL.revokeObjectURL(url); image.replaceWith(placeholder); }, { once: true });
      image.src = url;
      placeholder.replaceWith(image);
    }).catch(() => { /* An unavailable image retains its alternative text. */ });
    return placeholder;
  });
}

export async function conversionEditor(api, panel, title, run, updated, active, savedFirst, checkList) {
  const { body, signal } = panel;
  const { id } = run;
  if (body.childElementCount) return;
  setText(panel.heading, title);
  const status = element('p');
  status.setAttribute('role', 'status');
  body.append(status);
  try {
    let saved = await api.call('bi.conversionmarkdown', { id });
    if (signal.aborted) return;
    setText(status, saved.edited ? message('biMarkdown.editedVersion') : message('biMarkdown.originalVersion'));
    const edit = element('div');
    const preview = element('div');
    preview.className = 'bi-markdown-preview';
    const input = element('textarea');
    input.className = 'bi-markdown-input';
    input.wrap = 'soft';
    input.setAttribute('aria-label', resolveText(message('biMarkdown.source')));
    input.dataset.biMarkdown = 'source';
    input.value = saved.editorMarkdown ?? saved.markdown;
    if (saved.originalEditorMarkdown && saved.originalEditorMarkdown !== saved.original) {
      edit.append(element('p', message('biConvert.editSections')));
    }
    edit.append(input);
    const checks = element('div');
    checks.append(checkList(run));
    const comparison = element('details');
    comparison.open = saved.edited;
    const content = element('div');
    comparison.append(element('summary', message('biMarkdown.diff')), content);
    const audit = element('p');
    const { strip } = editorTabs(edit, preview, showPreview => {
      if (!showPreview) return;
      preview.replaceChildren();
      showPreviewMarkdown();
    }, false);
    let saving = false;
    const save = button(message('ui.save'), () => revise(input.value), 'save-source');
    save.classList.add('bi-primary');
    const revert = button(message('biMarkdown.revert'), () => revise(null), 'revert');
    function showPreviewMarkdown() {
      appendConversionMarkdown(preview, stripConversionMarkers(input.value), api, id, signal);
    }
    function render() {
      save.disabled = saving || input.value === (saved.editorMarkdown ?? saved.markdown);
      revert.disabled = saving || !saved.edited;
      setText(audit, saved.at ? message('biMarkdown.audit', { actor: message('biMarkdown.owner'), date: formatDate(saved.at) }) : '');
      if (comparison.open) content.replaceChildren(diff(saved.originalEditorMarkdown ?? saved.original, input.value));
    }
    async function revise(markdown) {
      if (saving || signal.aborted || !active()) return;
      if (markdown === null && input.value !== (saved.editorMarkdown ?? saved.markdown) && !revert.dataset.confirm) {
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
        input.value = saved.editorMarkdown ?? saved.markdown;
        comparison.open = saved.edited;
        if (!preview.hidden) { preview.replaceChildren(); showPreviewMarkdown(); }
        checks.replaceChildren(checkList(result.run));
        setText(status, result.run.conversion.stale ? message('biMarkdown.stale') : message('biMarkdown.saved'));
        updated(result.run);
      } catch (error) { if (!signal.aborted) setText(status, errorText(error)); }
      finally { saving = input.readOnly = false; render(); }
    }
    comparison.addEventListener('toggle', render);
    input.addEventListener('input', () => { delete revert.dataset.confirm; render(); });
    const converted = element('div');
    converted.append(status, checks, strip, edit, preview, comparison, actions(save, revert), audit);
    sourceViews(api, panel, run, title, converted, undefined, savedFirst);
    render();
  } catch (error) {
    if (!signal.aborted) setText(status, errorText(error));
  }
}

function quoteMarkdown({ field, quote }, location) {
  return [`### ${field}`, ...quote.split('\n').map(line => '> ' + line), 'Locator: ' + location].join('\n');
}

function cardMarkdown({ type, title, domain, fields, body, quotes }, reference) {
  const values = Object.entries(fields);
  const metadata = ['---', `type: ${JSON.stringify(type)}`, `title: ${JSON.stringify(title)}`, `domain: ${JSON.stringify(domain)}`,
    ...(values.length ? ['fields:', ...values.map(([key, value]) => `  ${JSON.stringify(key)}: ${JSON.stringify(value)}`)] : ['fields: {}']), '---'];
  return [...metadata, '', ...(body ? [body, ''] : []), '<!-- oep:evidence -->',
    ...quotes.flatMap(quote => ['', quoteMarkdown(quote, reference(quote))]), ''].join('\n');
}

function showCard(preview, card, domains, location, openPassage, openReference) {
  const labels = element('p');
  labels.className = 'bi-card-labels';
  const domain = domains.find(({ id }) => id === card.domain) ?? { id: card.domain, label: card.domain };
  labels.append(element('small', joinText([message('biBuilder.domain'), domainName(domain)])),
    element('small', joinText([message('biBuilder.cardType'), card.type])));
  const fields = element('dl');
  fields.className = 'bi-card-preview-fields';
  const valueText = value => Array.isArray(value) ? value.map(valueText).join(', ') :
    value && typeof value === 'object' ? Object.entries(value).map(([key, item]) => key + ' · ' + valueText(item)).join(', ') : String(value ?? '');
  for (const [name, value] of Object.entries(card.fields)) {
    fields.append(element('dt', name.replaceAll('_', ' ')), element('dd', valueText(value)));
  }
  preview.replaceChildren(labels, fields);
  if (card.body) appendMarkdown(preview, card.body);
  if (openPassage && card.quotes.length) {
    preview.append(element('h4', message('biMarkdown.evidence')));
    if (openReference) preview.append(element('p', message('biBuilder.fieldEvidenceHint')));
    const list = element('ul');
    list.className = 'bi-card-preview-quotes';
    for (const quote of card.quotes) {
      const row = element('li');
      const excerpt = element('blockquote', quote.quote);
      const jump = openReference ? button(quote.segment ?
        message('biBuilder.openOriginalParagraph', { segment: quote.segment }) : location(quote),
      event => openReference(quote, event.currentTarget)) :
        button(location(quote), () => openPassage(quote.source, quote.quote, quote.start));
      if (openReference) jump.className = 'bi-reference-link';
      row.append(element('strong', openReference ? message('biBuilder.fieldEvidence', { field: quote.field }) :
        quote.field.replaceAll('_', ' ')), excerpt, jump);
      list.append(row);
    }
    preview.append(list);
  }
}

export function cardEditor({ initial, fields, domains = [], title, editable, panel, saveCard, getPassage, form, discard, actionPending,
  status = element('p'), notice, modeChanged, replaceEvidence = false, openReference, showInitialEvidence = true }) {
  const references = [];
  const evidenceMarker = '<!-- oep:evidence -->';
  const sameAnchor = (before, after) => before.source === after.source && before.locator === after.locator && before.start === after.start;
  const location = anchor => sourceLocation(anchor.locator, {
    segment: anchor.segment ?? references.find(item => sameAnchor(item, anchor))?.segment, sourceId: anchor.source,
  });
  function reference(anchor) {
    let index = references.findIndex(item => sameAnchor(item, anchor));
    if (index < 0) index = references.push(anchor) - 1;
    return `${index + 1} · ${resolveText(location(anchor))}`;
  }
  function wireMarkdown(markdown) {
    const lines = markdown.split('\n');
    const marker = lines.indexOf(evidenceMarker);
    if (marker < 0) return markdown;
    for (let index = marker + 1; index < lines.length; index++) {
      const label = /^Locator: (\d+)(?: · .*)?$/.exec(lines[index]);
      if (!label) continue;
      const anchor = references[Number(label[1]) - 1];
      if (anchor) {
        const { source, locator, start } = anchor;
        lines[index] = 'Locator: ' + JSON.stringify({ source, locator, ...(start >= 0 && { start }) });
      }
    }
    return lines.join('\n');
  }
  const base = cardMarkdown(initial, reference);
  const root = element('section');
  root.className = 'bi-markdown-card';
  const edit = element('div');
  const preview = element('div');
  preview.className = 'bi-markdown-preview';
  const input = element('textarea');
  input.className = 'bi-markdown-input';
  input.setAttribute('aria-label', 'Markdown');
  input.wrap = 'soft';
  input.readOnly = !editable;
  input.value = base;
  input.setSelectionRange(base.length, base.length);
  input.dataset.biMarkdown = 'card';
  const markers = element('div');
  markers.className = 'bi-markdown-markers';
  markers.setAttribute('aria-hidden', 'true');
  const mirror = element('div');
  mirror.className = 'bi-markdown-mirror';
  mirror.setAttribute('aria-hidden', 'true');
  const inputRow = element('div');
  inputRow.className = 'bi-markdown-input-row';
  inputRow.append(markers, input, mirror);
  const issues = element('div');
  issues.className = 'bi-markdown-issues';
  issues.setAttribute('role', 'alert');
  edit.append(issues, inputRow);
  const source = element('div');
  source.className = 'bi-markdown-source';
  status.setAttribute('role', 'status');
  setText(status, notice ?? '');
  let saving = false;
  let sequence = 0;
  let formMode = false;
  let formDirty = false;
  let confirm = false;
  let previewSequence = 0;
  function renderDocument(card) {
    if (title) setText(title, card.title || initial.title || message('biDocument.unnamed'));
    showCard(preview, card, domains, location, (showInitialEvidence || card !== initial) && openPassage, openReference);
  }
  const show = editorTabs(edit, preview, async showPreview => {
    const serial = ++previewSequence;
    if (title) setText(title, initial.title || message('biDocument.unnamed'));
    if (!showPreview) return;
    if (input.value === base) { renderDocument(initial); return; }
    preview.replaceChildren(element('p', message('cards.loading-card')));
    try {
      const result = await request('/api/knowledge/card-markdown/preview',
        { data: { markdown: wireMarkdown(input.value) }, signal: panel.signal });
      if (serial !== previewSequence || panel.signal.aborted) return;
      if (result.errors) preview.replaceChildren(element('p', message('biMarkdown.parse')));
      else renderDocument(result.card);
    } catch (error) {
      if (serial === previewSequence && !panel.signal.aborted) setText(preview, errorText(error));
    }
  }, !editable);
  const save = button(message('biMarkdown.verify'), () => commit(input.value), 'save-card');
  save.classList.add('bi-primary');
  const evidenceField = element('select');
  setAttribute(evidenceField, 'aria-label', message('biMarkdown.evidenceField'));
  function fieldOptions(input) {
    for (const field of fields) {
      const option = new Option(field, field);
      option.dataset.uiContent = '';
      input.append(option);
    }
  }
  fieldOptions(evidenceField);
  evidenceField.value = fields.find(field => Object.hasOwn(initial.fields, field) && !initial.quotes.some(quote => quote.field === field)) ??
    initial.quotes[0]?.field ?? fields[0] ?? '';
  const quoteAction = field => {
    const existing = initial.quotes.find(quote => quote.field === field);
    openPassage(existing?.source, existing?.quote, existing?.start, field);
  };
  const selectSource = button(message('biBuilder.selectPassage'), () => quoteAction(evidenceField.value), 'select-source');
  const evidenceActions = actions(evidenceField, selectSource);
  const hint = element('p', message('biBuilder.selectQuote'));
  const discardButton = discard && button(discard.label, discard.run, 'discard');
  const toggle = button(message('biMarkdown.form'), () => {
    formMode = !formMode;
    show.tabs.hidden = save.hidden = formMode;
    markdownBody.hidden = formMode;
    form.hidden = !formMode;
    setText(toggle, formMode ? message('biMarkdown.mode') : message('biMarkdown.form'));
    setText(status, input.value !== base || formDirty ? message('biMarkdown.switchWarning') : notice ?? '');
    confirm = false;
    modeChanged?.(formMode);
  }, 'toggle-form');
  const markdownBody = element('div');
  markdownBody.append(edit, preview, ...(editable && fields.length ? [evidenceActions, hint] : []), source);
  const markdownActions = actions(...(editable ? [save] : []));
  if (form) {
    form.hidden = true;
    form.addEventListener('input', () => { formDirty = true; confirm = false; });
    show.strip.append(toggle);
  }
  if (discardButton) markdownActions.append(discardButton);
  root.append(status, show.strip, markdownBody, ...(form ? [form] : []), markdownActions);

  const syncMarkers = () => { markers.style.setProperty('--markdown-scroll', -input.scrollTop + 'px'); };
  const marks = new Map();
  function layoutMarkers() {
    if (!marks.size || !input.clientWidth) return;
    mirror.style.inlineSize = input.clientWidth + 'px';
    mirror.textContent = input.value + '\u200b';
    const textNode = mirror.firstChild;
    const range = document.createRange();
    const top = mirror.getBoundingClientRect().top;
    for (const [offset, marker] of marks) {
      range.setStart(textNode, offset);
      range.setEnd(textNode, offset + 1);
      marker.style.setProperty('--markdown-line-top', range.getBoundingClientRect().top - top + 'px');
    }
    syncMarkers();
  }
  const resize = new ResizeObserver(layoutMarkers);
  resize.observe(input);
  panel.signal.addEventListener('abort', () => resize.disconnect(), { once: true });
  input.addEventListener('scroll', syncMarkers);
  input.addEventListener('input', () => {
    marks.clear();
    markers.replaceChildren();
    issues.replaceChildren();
    confirm = false;
  });

  function displayErrors(errors) {
    const lines = input.value.split('\n');
    const offsets = [0];
    for (const line of lines) offsets.push(offsets.at(-1) + line.length + 1);
    marks.clear();
    markers.replaceChildren();
    issues.replaceChildren();
    for (const { line, code, field } of errors) {
      const label = code === 'parse' ? message('biMarkdown.parse') : biDocumentIssues[code];
      const offset = offsets[Math.min(Math.max(0, line - 1), lines.length - 1)];
      if (!marks.has(offset)) {
        const marker = element('span');
        marks.set(offset, marker);
        markers.append(marker);
      }
      const jump = button(message('biMarkdown.line', { line, detail: label, field: field ? ` (${field})` : '' }), () => {
        show.select(false);
        layoutMarkers();
        input.focus({ preventScroll: true });
        input.setSelectionRange(offset, offset);
        const position = parseFloat(marks.get(offset).style.getPropertyValue('--markdown-line-top'));
        input.scrollTop = Math.max(0, position - input.clientHeight / 2);
        input.scrollIntoView({ block: 'nearest' });
      });
      jump.dataset.line = line;
      jump.dataset.error = code;
      issues.append(jump);
      if (field && fields.includes(field) && ['missing-evidence', 'missing-inference-evidence', 'invalid-quote', 'unsupported-value'].includes(code)) {
        issues.append(button(message('biBuilder.selectPassage'), () => quoteAction(field), 'repair-evidence'));
      }
    }
    layoutMarkers();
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

  async function commit(draft, fromForm = false) {
    if (!mayCommit(fromForm)) return;
    const markdown = fromForm ? cardMarkdown(draft, reference) : draft;
    saving = input.readOnly = save.disabled = true;
    setText(status, message('biMarkdown.verifying'));
    try {
      const result = await saveCard(wireMarkdown(markdown));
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
    const block = quoteMarkdown(data, reference(data));
    const sections = marker < 0 ? [] : input.value.slice(marker + evidenceMarker.length).split(/(?=^### )/m);
    const existing = replaceEvidence ? sections.findIndex(section => section.startsWith('### ' + data.field + '\n')) : -1;
    if (existing >= 0) {
      sections[existing] = block + '\n\n';
      const start = marker + evidenceMarker.length;
      input.setRangeText(sections.join(''), start, input.value.length, 'end');
    } else input.setRangeText('\n\n' + block + '\n\n', input.value.length, input.value.length, 'end');
    input.focus();
    input.dispatchEvent(new Event('input'));
    setText(status, message('biBuilder.quoteAttached'));
  }

  async function openPassage(key, quote = '', offset, field) {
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
      setAttribute(fieldPicker, 'aria-label', message('biMarkdown.evidenceField'));
      fieldOptions(fieldPicker);
      const focused = initial.quotes.find(item => item.source === passage.id && item.quote === quote);
      fieldPicker.value = field ?? focused?.field ?? evidenceField.value;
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
          locator: passage.locator, segment: passage.segment, start: prefix.toString().length });
      }, 'insert-quote');
      const previous = button(message('biBuilder.previousPassage'), () => openPassage(passage.previous, '', undefined, fieldPicker.value));
      const next = button(message('biBuilder.nextPassage'), () => openPassage(passage.next, '', undefined, fieldPicker.value));
      previous.disabled = passage.previous === undefined;
      next.disabled = passage.next === undefined;
      source.replaceChildren(element('h4', message('biBuilder.convertedPassage')), element('p', joinText([passage.ref, location({
        ...passage, source: passage.id,
      })])),
        actions(previous, next), excerpt, ...(editable ? [actions(fieldPicker, insert)] : []));
      excerpt.focus();
      const mark = excerpt.querySelector('mark');
      if (mark) excerpt.scrollTop = Math.max(0, mark.offsetTop - excerpt.offsetTop - 32);
    } catch (error) { if (!panel.signal.aborted && request === sequence) setText(status, errorText(error)); }
  }

  return { root, commit, openPassage, mayCommit };
}
