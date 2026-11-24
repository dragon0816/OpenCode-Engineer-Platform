import { errorText } from './api.js';
import { biDocumentIssues } from './bi-documents.js';
import { joinText, message, resolveText, setText } from './i18n.js';

function element(tag, content) {
  const node = document.createElement(tag);
  if (content !== undefined) setText(node, content);
  return node;
}

function button(label, action) {
  const node = element('button', label);
  node.type = 'button';
  node.addEventListener('click', action);
  return node;
}

export function candidatePanel(api, panel, run, item, fields, required, draw) {
  const heading = element('h3', item.name || message('biDocument.unnamed'));
  const status = element('p');
  status.setAttribute('role', 'status');
  const source = element('div');
  const details = element('div');
  details.className = 'bi-settings';
  const confirmation = item.state === 'discarded' ? message('biBuilder.candidateDiscarded') : '';
  const editable = !run.reviewId && !run.scheduled && !confirmation && ['ingested', 'validated', 'needs-attention'].includes(run.state);
  let sequence = 0;
  let saving = false;
  const describe = evidence => joinText([run.source.ref, evidence.locator, evidence.ocr &&
    message('biOcr.evidence', { engine: evidence.ocr.engine })]);

  async function revise(action, field, value, quote, segment, start) {
    if (saving || panel.signal.aborted) return;
    saving = true;
    try {
      const result = await api.call('bi.correctcandidate', { id: run.id, candidate: item.id, action,
        version: item.decisions?.length ?? 0, field, value, quote, segment, start });
      if (panel.signal.aborted) return;
      if (result.correctionIssue) { setText(status, biDocumentIssues[result.correctionIssue]); return; }
      draw(result, false);
      candidatePanel(api, panel, result, result.candidates.find(candidate => candidate.id === item.id), fields, required, draw);
    } catch (error) { if (!panel.signal.aborted) setText(status, errorText(error)); }
    finally { saving = false; }
  }

  async function passage(index, quote, start, attach) {
    const request = ++sequence;
    try {
      const converted = await api.call('bi.candidatepassage', { id: run.id, segment: index });
      if (panel.signal.aborted || request !== sequence) return;
      const excerpt = element('pre');
      excerpt.className = 'bi-candidate-passage';
      excerpt.tabIndex = 0;
      const at = start >= 0 && converted.text.slice(start, start + quote.length) === quote ? start : converted.text.indexOf(quote);
      if (quote && at >= 0) excerpt.append(converted.text.slice(0, at), element('mark', quote), converted.text.slice(at + quote.length));
      else excerpt.textContent = converted.text;
      const previous = button(message('biBuilder.previousPassage'), () => passage(index - 1, '', -1, attach));
      const next = button(message('biBuilder.nextPassage'), () => passage(index + 1, '', -1, attach));
      previous.disabled = index === 0;
      next.disabled = index + 1 === converted.total;
      const actions = element('div');
      actions.className = 'bi-actions';
      actions.append(previous, next);
      source.replaceChildren(element('h4', message('biBuilder.convertedPassage')),
        element('p', joinText([converted.source, converted.locator, `${index + 1}/${converted.total}`])), actions);
      if (attach) {
        const use = button(message('biBuilder.attachQuote'), () => {
          const selection = window.getSelection();
          if (!selection?.rangeCount || !excerpt.contains(selection.anchorNode) || !excerpt.contains(selection.focusNode) ||
              !selection.toString().trim() || selection.toString().length > 1200) {
            setText(status, message('biBuilder.selectQuote'));
            return;
          }
          const range = selection.getRangeAt(0);
          const prefix = document.createRange();
          prefix.selectNodeContents(excerpt);
          prefix.setEnd(range.startContainer, range.startOffset);
          attach(selection.toString(), index, prefix.toString().length, converted.locator);
          setText(status, message('biBuilder.quoteAttached'));
        });
        source.append(element('p', message('biBuilder.selectQuote')), excerpt, use);
      } else source.append(excerpt);
      excerpt.focus();
      const mark = excerpt.querySelector('mark');
      if (mark) excerpt.scrollTop = Math.max(0, mark.offsetTop - excerpt.offsetTop - 36);
    } catch (error) { if (!panel.signal.aborted && request === sequence) setText(status, errorText(error)); }
  }

  const fieldNames = new Set([...Object.keys(item.proposals ?? {}), ...Object.keys(item.evidence), ...Object.keys(item.fields),
    ...item.issues.flatMap(issue => issue.field && fields.includes(issue.field) ? [issue.field] : [])]);
  for (const name of fieldNames) {
    const accepted = Object.hasOwn(item.evidence, name) && item.evidence[name];
    const citations = Object.hasOwn(item.proposals ?? {}, name) ? item.proposals[name] : accepted ? [accepted] : [];
    const active = accepted || citations[0];
    const group = element('details');
    group.dataset.field = name;
    const issues = item.issues.filter(issue => issue.field === name);
    group.open = issues.length > 0;
    group.append(element('summary', joinText([name, active?.value || item.fields[name]])));
    for (const issue of issues) group.append(element('p', biDocumentIssues[issue.code]));
    const value = element('textarea');
    value.value = active?.value || item.fields[name] || '';
    value.rows = 2;
    value.maxLength = 1000;
    value.setAttribute('aria-label', resolveText(message('biBuilder.proposedValue')));
    let segment = active?.segment;
    let quote = active?.quote ?? '';
    let quoteStart = active?.start >= 0 ? active.start : undefined;
    const replacement = element('blockquote', quote);
    const replacementSource = element('p', active?.locator ?? '');
    const attach = editable ? (selection, index, start, locator) => {
      quote = selection;
      segment = index;
      quoteStart = start;
      setText(replacement, quote);
      setText(replacementSource, locator);
    } : undefined;
    for (const citation of citations) {
      const block = element('div');
      block.append(element('p', joinText([message('biBuilder.proposedValue'), citation.value])),
        element('p', describe(citation)),
        element('blockquote', citation.quote || message('biBuilder.noQuote')));
      if (citation.segment !== undefined) block.append(button(message('biBuilder.openPassage'), () =>
        passage(citation.segment, citation.quote, citation.start ?? -1, attach)));
      group.append(block);
    }
    if (accepted?.basis === 'inference') group.append(element('p', message('biBuilder.inferredValue')));
    if (!citations.length) group.append(element('p', message('biBuilder.noQuote')));
    if (editable) {
      const edit = element('div');
      edit.className = 'bi-settings';
      const label = element('label', message('biBuilder.proposedValue'));
      label.append(value);
      edit.append(label, replacementSource, replacement,
        button(message('biBuilder.selectPassage'), () => passage(segment ?? 0, quote, quoteStart ?? -1, attach)),
        button(message('biBuilder.saveCandidateField'), () => revise('edit', name, value.value, quote, segment, quoteStart)));
      if (!required.includes(name)) edit.append(button(message('biBuilder.dropCandidateField'), () => revise('drop', name)));
      group.append(edit);
    }
    details.append(group);
  }
  const discard = button(message('biBuilder.discardCandidate'), () => revise('discard'));
  panel.body.replaceChildren(heading, element('p', confirmation || message('biBuilder.evidencePolicy')), status,
    ...(editable ? [discard] : []), details, source);
}
