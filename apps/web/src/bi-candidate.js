import { errorText } from './api.js';
import { biDocumentIssues } from './bi-documents.js';
import { joinText, message, resolveText, setText } from './i18n.js';
import { cardEditor } from './bi-markdown-editor.js';
import { highlightQuote, sourceLocation, sourceViews } from './bi-source-passage.js';
import { chooseDiscardReason, discardReasonLabel, latestDiscard } from './bi-candidate-discard.js';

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

function paragraphTitle(segment) {
  return message('biBuilder.openOriginalParagraph', { segment: segment + 1 });
}

function link(label, action) {
  const control = button(label, action);
  control.className = 'bi-reference-link';
  return control;
}

async function getPassage(api, run, segment) {
  return api.call('bi.candidatepassage', { id: run.id, segment,
    ...(!run.conversion?.stale && { conversion: run.conversion?.revision ?? 0 }) });
}

export function openCandidateReference(api, openPanel, run, citation, opener) {
  const { segment, start, quote } = citation;
  const title = sourceLocation(citation.locator, { segment: segment + 1, ocr: citation.ocr });
  const tab = openPanel('bi-candidate-source:' + JSON.stringify([run.id, run.conversion?.revision, segment, start, quote]), title, opener);
  if (tab.body.childElementCount) return;
  const status = element('p', message('cards.loading-card'));
  status.setAttribute('role', 'status');
  tab.body.append(status);
  void getPassage(api, run, segment).then(passage => {
    if (tab.signal.aborted) return;
    const excerpt = element('pre');
    excerpt.className = 'bi-candidate-passage';
    excerpt.tabIndex = 0;
    const mark = highlightQuote(excerpt, passage.text, quote, start);
    tab.body.replaceChildren(element('p', passage.source));
    sourceViews(api, tab, run, run.source.title || passage.source, excerpt, { quote, locator: passage.locator });
    if (mark && !excerpt.hidden) excerpt.scrollTop = Math.max(0, mark.offsetTop - excerpt.offsetTop - 32);
  }).catch(error => {
    if (!tab.signal.aborted) setText(status, errorText(error));
  });
}

export function canDeleteCandidate(run, item) {
  return Boolean(run && !run.scheduled && ['ingested', 'validated', 'needs-attention', 'awaiting-review', 'converted'].includes(run.state) &&
    (!run.reviewId || item.state !== 'awaiting-review'));
}

export function issueActions(run, item, issue, activate, repairAvailable = true) {
  const group = element('div');
  group.className = 'bi-actions';
  const editable = !run.scheduled && !run.reviewId && !run.conversion?.stale;
  const actions = [];
  if (editable) {
    if (repairAvailable) actions.push(['ai', message('biBuilder.fixWithAi')]);
    actions.push(['passage', message('biBuilder.pickSourcePassage')]);
    if (issue.code === 'unknown-field') actions.push(['ignore-unknown', message('biBuilder.keepSupportedFields')]);
    if (issue.field && [...run.sourceFields?.assessments ?? [], ...run.sourceFields?.metadata ?? []].includes(issue.field)) {
      actions.push(['assessment', message('biBuilder.markAssessment')]);
    }
  }
  if (canDeleteCandidate(run, item)) actions.push(['delete', message('biBuilder.deleteCard')]);
  for (const [action, title] of actions) {
    const control = button(title, event => activate(action, event.currentTarget));
    control.dataset.biIssueAction = action;
    group.append(control);
  }
  return group;
}

export function candidatePanel(options, fromForm = false) {
  const { api, panel, run, item, fields, required, domains, draw, active, openPanel, candidateDetails, remove } = options;
  const revision = JSON.stringify([item.id, run.state, run.reviewId, run.conversion?.revision, run.conversion?.stale,
    item.decisions?.length, item.domainAssignment?.id]);
  if (panel.body.dataset.candidateRevision === revision) return;
  panel.body.dataset.candidateRevision = revision;
  panel.body.editorLifetime?.abort();
  const lifetime = new AbortController();
  panel.body.editorLifetime = lifetime;
  const editorPanel = { ...panel, signal: AbortSignal.any([lifetime.signal, panel.signal]) };
  panel.setTitle(item.name || message('biDocument.unnamed'));
  const status = element('p');
  status.setAttribute('role', 'status');
  const source = element('div');
  const details = element('div');
  details.className = 'bi-settings';
  const discard = item.state === 'discarded' && latestDiscard(item);
  const confirmation = item.state === 'discarded' ?
    joinText([message('biBuilder.candidateDiscarded'), discardReasonLabel(discard?.reason), discard?.note]) : '';
  if (confirmation) status.tabIndex = -1;
  const editable = !run.reviewId && !run.scheduled && !run.conversion?.stale && !confirmation &&
    ['ingested', 'validated', 'needs-attention'].includes(run.state);
  const conversion = run.conversion?.revision ?? 0;
  const metadata = new Set(run.sourceFields?.metadata ?? []);
  const assessment = new Set(run.sourceFields?.assessments ?? []);
  const fieldActions = new Map();
  let sequence = 0;
  let saving = false;
  const describe = evidence => joinText([run.source.ref, sourceLocation(evidence.locator,
    { segment: Number.isInteger(evidence.segment) ? evidence.segment + 1 : undefined, ocr: evidence.ocr })]);

  async function revise(action, field, value, quote, segment, start) {
    if (saving || panel.signal.aborted || !active() || action !== 'discard' && !editor.mayCommit(true)) return;
    saving = true;
    try {
      const reason = action === 'discard' ? await chooseDiscardReason(editorPanel.signal) : undefined;
      if (action === 'discard' && (!reason || !active())) return;
      const result = await api.call('bi.correctcandidate', { id: run.id, candidate: item.id, action,
        version: item.decisions?.length ?? 0, field, value, quote, segment, start, conversion, ...reason });
      if (panel.signal.aborted) return;
      if (result.correctionIssue) { setText(status, biDocumentIssues[result.correctionIssue]); return; }
      draw(result, false);
      candidatePanel({ ...options, run: result, item: result.candidates.find(candidate => candidate.id === item.id) }, action !== 'discard');
      if (action === 'discard') panel.body.querySelector('.bi-markdown-card > [role="status"]')?.focus();
    } catch (error) { if (!panel.signal.aborted) setText(status, errorText(error)); }
    finally { saving = false; }
  }

  const identity = { id: run.id, candidate: item.id, version: item.decisions?.length ?? 0, conversion };
  function showForm() {
    if (form.hidden) editor.root.querySelector('[data-bi-markdown="toggle-form"]').click();
  }

  async function fixWithAi(issue) {
    if (!active() || saving) return;
    saving = true;
    const resultBox = element('div');
    source.replaceChildren(resultBox);
    const progress = element('p', message('biBuilder.working'));
    progress.setAttribute('role', 'status');
    resultBox.append(progress);
    try {
      const { proposal } = await api.call('bi.proposecandidate', { ...identity, code: issue.code, field: issue.field }, editorPanel.signal);
      if (editorPanel.signal.aborted) return;
      if (!proposal) {
        setText(progress, message('biBuilder.noRepairProposal'));
        return;
      }
      const accept = button(message('biBuilder.acceptRepair'), async () => {
        if (issue.field) {
          await revise('edit', issue.field, proposal.value, proposal.quote, proposal.segment);
          return;
        }
        if (!active() || saving) return;
        saving = true;
        try {
          const result = await api.call('bi.renamecandidate', { ...identity, value: proposal.value });
          if (editorPanel.signal.aborted) return;
          if (result.correctionIssue) return setText(progress, biDocumentIssues[result.correctionIssue]);
          panel.body.dataset.repairedCandidate = result.repairedCandidate;
          draw(result, false);
          candidatePanel({ ...options, run: result, item: result.candidates.find(candidate => candidate.id === result.repairedCandidate) }, true);
        } catch (error) { if (!editorPanel.signal.aborted) setText(progress, errorText(error)); }
        finally { saving = false; }
      });
      accept.dataset.biRepairAccept = '';
      setText(progress, message('biBuilder.repairProposal'));
      resultBox.append(element('p', proposal.value), ...(proposal.quote ? [element('blockquote', proposal.quote)] : []),
        accept, button(message('ui.cancel'), () => resultBox.remove()));
      accept.focus();
    } catch (error) {
      if (!editorPanel.signal.aborted) setText(progress, errorText(error));
    } finally { saving = false; }
  }

  async function passage(index, quote, start, attach) {
    const request = ++sequence;
    try {
      const converted = await getPassage(api, run, index);
      if (editorPanel.signal.aborted || request !== sequence) return;
      const excerpt = element('pre');
      excerpt.className = 'bi-candidate-passage';
      excerpt.tabIndex = 0;
      const mark = highlightQuote(excerpt, converted.text, quote, start);
      const previous = button(message('biBuilder.previousPassage'), () => passage(index - 1, '', -1, attach));
      const next = button(message('biBuilder.nextPassage'), () => passage(index + 1, '', -1, attach));
      previous.disabled = index === 0;
      next.disabled = index + 1 === converted.total;
      const actions = element('div');
      actions.className = 'bi-actions';
      actions.append(previous, next);
      source.replaceChildren(element('h4', message('biBuilder.convertedPassage')),
        element('p', joinText([converted.source, sourceLocation(converted.locator, { segment: index + 1 }),
          `${index + 1}/${converted.total}`])), actions);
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
      if (mark) excerpt.scrollTop = Math.max(0, mark.offsetTop - excerpt.offsetTop - 36);
    } catch (error) { if (!editorPanel.signal.aborted && request === sequence) setText(status, errorText(error)); }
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
    const value = metadata.has(name) ? element('select') : element('textarea');
    if (metadata.has(name)) {
      for (const domain of domains ?? []) {
        const option = element('option', domain.label);
        option.value = domain.id;
        value.append(option);
      }
    }
    value.value = active?.value || item.fields[name] || '';
    if (metadata.has(name) && !value.value) value.value = item.domainAssignment?.id ?? 'unclassified';
    value.rows = 2;
    value.maxLength = 1000;
    value.setAttribute('aria-label', resolveText(message('biBuilder.proposedValue')));
    let segment = active?.segment;
    let quote = active?.quote ?? '';
    let quoteStart = active?.start >= 0 ? active.start : undefined;
    const replacement = element('blockquote', quote);
    const replacementSource = element('p', active?.locator ? sourceLocation(active.locator, { segment: segment + 1, ocr: active.ocr }) : '');
    const attach = editable ? (selection, index, start, locator) => {
      quote = selection;
      segment = index;
      quoteStart = start;
      setText(replacement, quote);
      setText(replacementSource, sourceLocation(locator, { segment: index + 1 }));
      value.dispatchEvent(new Event('input', { bubbles: true }));
    } : undefined;
    for (const citation of citations) {
      const block = element('div');
      block.append(element('p', joinText([message('biBuilder.proposedValue'), citation.value])),
        element('p', describe(citation)),
        element('blockquote', citation.quote || message('biBuilder.noQuote')));
      if (citation.segment !== undefined) block.append(link(paragraphTitle(citation.segment), event =>
        openCandidateReference(api, openPanel, run, citation, event.currentTarget)));
      group.append(block);
    }
    if (accepted?.basis === 'inference') group.append(element('p', message('biBuilder.inferredValue')));
    if (assessment.has(name) && !accepted) group.append(element('p', message('biBuilder.assessmentValue')));
    if (!citations.length && !metadata.has(name) && !assessment.has(name)) group.append(element('p', message('biBuilder.noQuote')));
    if (editable) {
      const edit = element('div');
      edit.className = 'bi-settings';
      const label = element('label', message('biBuilder.proposedValue'));
      label.append(value);
      edit.append(label);
      if (!metadata.has(name)) edit.append(replacementSource, replacement,
        button(message('biBuilder.selectPassage'), () => passage(segment ?? 0, quote, quoteStart ?? -1, attach)));
      edit.append(button(message('biBuilder.saveCandidateField'), () => revise('edit', name, value.value, quote, segment, quoteStart)));
      if (!required.includes(name)) edit.append(button(message('biBuilder.dropCandidateField'), () => revise('drop', name)));
      group.append(edit);
      fieldActions.set(name, {
        passage: () => passage(segment ?? 0, quote, quoteStart ?? -1, attach),
        assessment: () => {
          if (!value.value.trim()) {
            value.focus();
            setText(status, biDocumentIssues['invalid-value']);
          } else return revise('assessment', name, value.value);
        },
      });
    }
    details.append(group);
  }
  const form = element('div');
  form.append(element('p', message('biBuilder.evidencePolicy')), details, source);
  const citations = Object.fromEntries([...fieldNames].flatMap(name => {
    const quote = Object.hasOwn(item.evidence, name) ? item.evidence[name] : item.proposals?.[name]?.[0];
    return quote ? [[name, quote]] : [];
  }));
  const initial = { type: run.sourceFields?.type ?? 'record', title: item.name, domain: item.domainAssignment?.id ?? 'unclassified',
    fields: { ...Object.fromEntries(Object.entries(citations).map(([key, value]) => [key, value.value])), ...item.fields },
    body: item.markdownBody ?? '', quotes: Object.entries(citations).filter(([, value]) => value.segment !== undefined).map(([field, value]) =>
      ({ field, quote: value.quote, source: String(value.segment), locator: value.locator, segment: value.segment + 1, start: value.start })) };
  const notice = confirmation || (item.state === 'needs-attention' ? message('biBuilder.stageAttention') : message('biBuilder.candidateReady'));
  const editor = cardEditor({
    initial, fields: fields.filter(field => !metadata.has(field)), domains, title: panel.heading, editable, panel: editorPanel, form, status, notice,
    replaceEvidence: true, showInitialEvidence: false, actionPending: () => saving || !active(),
    openReference: ({ source, ...citation }, opener) => openCandidateReference(api, openPanel, run,
      { ...citation, segment: Number(source) }, opener),
    discard: editable && { label: message('biBuilder.discardCandidate'), run: () => revise('discard') },
    getPassage: async (key = '0') => {
      const index = Number(key);
      const entry = await getPassage(api, run, index);
      return { ...entry, id: key, ref: entry.source, segment: index + 1, previous: index ? String(index - 1) : undefined,
        next: index + 1 < entry.total ? String(index + 1) : undefined };
    },
    saveCard: async markdown => {
      const result = await api.call('bi.savecandidatemarkdown', { id: run.id, candidate: item.id,
        version: item.decisions?.length ?? 0, conversion, markdown });
      if (panel.signal.aborted || result.errors) return result;
      draw(result, false);
      candidatePanel({ ...options, run: result, item: result.candidates.find(candidate => candidate.id === item.id) });
      setText(panel.body.querySelector('.bi-markdown-card > [role="status"]'), message('biMarkdown.saved'));
    },
  });
  const information = element('section');
  information.className = 'bi-candidate-information';
  information.append(candidateDetails(run, item));
  const runIssueAction = (issue, action) => {
    if (action === 'delete') return remove(run, item, panel.close);
    if (!editable) return;
    showForm();
    if (action === 'ai') return fixWithAi(issue);
    if (action === 'ignore-unknown') return revise(action);
    const handlers = fieldActions.get(issue.field);
    if (handlers?.[action]) return handlers[action]();
    return passage(0, '', -1);
  };
  panel.body.candidateAction = runIssueAction;
  if (canDeleteCandidate(run, item)) information.append(button(message('biBuilder.deleteCard'), () => remove(run, item, panel.close)));
  if (item.issues.length) {
    const list = element('ul');
    for (const issue of item.issues) {
      const row = element('li');
      const title = joinText([issue.field, biDocumentIssues[issue.code]]);
      row.append(link(title, event => {
        const anchor = issue.field && Object.hasOwn(citations, issue.field) && citations[issue.field];
        if (anchor?.segment !== undefined) {
          openCandidateReference(api, openPanel, run, anchor, event.currentTarget);
        } else {
          const tab = openPanel('bi-candidate-issue:' + JSON.stringify([run.id, item.id, issue.field, issue.code]), title, event.currentTarget);
          tab.body.replaceChildren(element('p', biDocumentIssues[issue.code]), button(message('biBuilder.backToCandidate'), tab.close));
        }
      }));
      row.append(issueActions(run, item, issue, action => runIssueAction(issue, action), options.repairAvailable));
      list.append(row);
    }
    information.append(element('h4', message('biBuilder.candidateIssues')), list);
  }
  const groups = new Map();
  for (const [field, citation] of Object.entries(citations)) {
    if (!citation.quote) continue;
    const key = JSON.stringify([citation.segment, citation.locator, citation.start, citation.quote]);
    if (!groups.has(key)) groups.set(key, { citation, fields: [] });
    groups.get(key).fields.push(field);
  }
  if (groups.size) {
    const list = element('ul');
    list.className = 'bi-card-preview-quotes';
    for (const { citation, fields } of groups.values()) {
      const row = element('li');
      row.append(element('strong', joinText(fields.map(field => message('biBuilder.fieldEvidence', { field })))),
        element('p', describe(citation)), element('blockquote', citation.quote));
      if (citation.segment !== undefined) row.append(link(paragraphTitle(citation.segment), event =>
        openCandidateReference(api, openPanel, run, citation, event.currentTarget)));
      list.append(row);
    }
    information.append(element('h4', message('biMarkdown.evidence')), element('p', message('biBuilder.fieldEvidenceHint')), list);
  }
  panel.body.replaceChildren(editor.root, information);
  if (fromForm) editor.root.querySelector('[data-bi-markdown="toggle-form"]').click();
}
