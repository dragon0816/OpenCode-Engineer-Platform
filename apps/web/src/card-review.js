import { errorText, request, RequestError } from './api.js';
import { conversionCheckList } from './bi-convert.js';
import { assignmentReason, domainName, domainOptions } from './bi-inspection.js';
import { formatDate, joinText, message, optionText, setText } from './i18n.js';
import { reviewMarkdownEditor } from './bi-review-markdown.js';
import { sourceLocation } from './bi-source-passage.js';

const pageSize = 50;
const changeLabels = new Map([
  ['added', message('review.add')], ['changed', message('review.change')], ['removed', message('chat.remove')],
]);
const decisions = new Map([
  ['pending', message('review.card-pending')], ['accepted', message('review.card-accepted')], ['rejected', message('review.card-rejected')],
]);

function element(tag, text, content = false) {
  const item = document.createElement(tag);
  if (text !== undefined) setText(item, text);
  if (content) item.dataset.uiContent = '';
  return item;
}

function button(text, work, id) {
  const control = element('button', text);
  control.type = 'button';
  if (id) control.id = 'review-cards-' + id;
  control.addEventListener('click', work);
  return control;
}

function field(text, input) {
  const label = element('label', text);
  label.append(input);
  return label;
}

function filter(id, options) {
  const select = element('select');
  select.id = 'review-cards-' + id;
  select.append(optionText(message('ui.all'), ''), ...options);
  return select;
}

function fieldChanges(before, after) {
  const previous = before?.fields ?? {};
  const next = after?.fields ?? {};
  return [...new Set([...Object.keys(previous), ...Object.keys(next)])]
    .filter(key => JSON.stringify(previous[key]) !== JSON.stringify(next[key]));
}

function values(value) {
  if (value === undefined || value === null) return element('span', message('review.none'));
  if (typeof value === 'boolean') return element('span', value ? message('review.value-yes') : message('review.value-no'));
  if (Array.isArray(value)) {
    const list = element('ul');
    if (!value.length) return element('span', message('review.none'));
    for (const item of value) {
      const row = element('li');
      row.append(values(item));
      list.append(row);
    }
    return list;
  }
  if (typeof value === 'object') {
    const list = element('dl');
    for (const [key, item] of Object.entries(value)) {
      const detail = element('dd');
      detail.append(values(item));
      list.append(element('dt', key.replaceAll('_', ' '), true), detail);
    }
    return list.childElementCount ? list : element('span', message('review.none'));
  }
  return element('span', String(value), true);
}

function passagesByCard(snapshot) {
  const result = new Map();
  for (const item of snapshot?.passages ?? []) {
    if (!item.cardId) continue;
    if (!result.has(item.cardId)) result.set(item.cardId, []);
    result.get(item.cardId).push(item);
  }
  return result;
}

const searchText = text => text.normalize('NFKC').toLowerCase();

export function drawCardReview(workspace, right, comparison, row, state, tab, draftTitle, controls, publication) {
  const { previous, candidate, changedCardIds, domains = [], cardDomainIds = {}, previousCardDomainIds = {},
    cardDecisions = {}, cardDecisionHistory = [] } = comparison;
  const previousCards = new Map(previous?.cards.map(card => [card.id, card]));
  const candidateCards = new Map(candidate.cards.map(card => [card.id, card]));
  const previousPassages = passagesByCard(previous);
  const candidatePassages = passagesByCard(candidate);
  const sourcesBefore = new Map(previous?.sources.map(source => [source.id, source.ref]));
  const sourcesAfter = new Map(candidate.sources.map(source => [source.id, source.ref]));
  const domainNames = new Map(domains.map(domain => [domain.id, domain]));
  const saved = new Map(Object.entries(cardDecisions));
  const items = changedCardIds.map(id => {
    const before = previousCards.get(id);
    const after = candidateCards.get(id);
    const card = after ?? before;
    const change = !before ? 'added' : !after ? 'removed' : 'changed';
    const memberships = (after ? cardDomainIds[id] : previousCardDomainIds[id]) ?? [];
    const assigned = memberships.length ? memberships : ['unclassified'];
    const evidence = (after ? candidatePassages : previousPassages).get(id) ?? [];
    const attention = change === 'removed' || assigned.includes('unclassified') ||
      ['ambiguous', 'unclassified'].includes(card.domainAssignment?.basis) || !evidence.length;
    const terms = searchText([card.title, card.key, card.type, ...assigned, card.domainAssignment?.label].join(' '));
    const editedSource = evidence.some(({ locator }) => locator.startsWith('owner-markdown:'));
    return { id, before, after, card, change, assigned, evidence, attention, terms, editedSource };
  });
  const scopedItems = state.scope ? items.filter(item => item.assigned.includes(state.scope)) : items;
  const counts = { added: 0, changed: 0, removed: 0, fields: 0 };
  for (const item of scopedItems) {
    counts[item.change]++;
    counts.fields += fieldChanges(item.before, item.after).length;
  }
  const pending = row.status === 'pending' && !row.staleSource;
  const defaultDecision = row.status === 'approved' && !saved.size ? 'accepted' : 'pending';
  const statusOf = id => saved.get(id) ?? defaultDecision;
  const itemById = new Map(scopedItems.map(item => [item.id, item]));
  for (const id of state.selected) if (!itemById.has(id)) state.selected.delete(id);

  const header = element('header');
  header.className = 'page-header review-cards-header';
  const title = element('h1', draftTitle, true);
  title.id = 'review-card-workspace-title';
  const back = button(message('review.card-back'), tab.close, 'back');
  header.append(title, back);
  const body = element('div');
  body.className = 'knowledge-body review-cards-body';
  const changes = element('p', message('review.change-counts', counts));
  const status = element('p');
  status.id = 'review-cards-status';
  status.setAttribute('role', 'status');
  const feedback = element('p');
  feedback.setAttribute('role', 'status');
  const filters = element('div');
  filters.className = 'review-card-filters';
  const search = element('input');
  search.id = 'review-cards-search';
  search.type = 'search';
  search.maxLength = 200;
  const change = filter('change', [...changeLabels].map(([key, name]) => optionText(name, key)));
  const includedDomains = new Set(items.flatMap(item => item.assigned));
  const domain = filter('domain', domainOptions([...domains, ...(!domainNames.has('unclassified') ?
    [{ id: 'unclassified', label: '' }] : [])].filter(item => includedDomains.has(item.id))));
  const type = filter('type', [...new Set(scopedItems.map(item => item.card.type))].sort().map(value => {
    const option = optionText(value, value);
    option.dataset.uiContent = '';
    return option;
  }));
  const decision = filter('decision', [...decisions].map(([key, name]) => optionText(name, key)));
  const attention = element('input');
  attention.id = 'review-cards-attention';
  attention.type = 'checkbox';
  filters.append(field(message('review.card-search'), search), field(message('review.card-change'), change));
  if (state.scope === undefined) filters.append(field(message('biBuilder.domain'), domain));
  filters.append(field(message('biBuilder.cardType'), type),
    field(message('review.card-decision'), decision), field(message('review.card-attention'), attention));
  let shown = [];
  let detailHeading;
  let busy = false;
  controls.saving = () => busy;
  const toolbar = element('div');
  toolbar.className = 'review-cards-toolbar';
  const selectGroup = (list) => {
    state.selected = new Set(list.map(item => item.id));
    drawList();
  };
  const all = button(message('review.card-select-all'), () => selectGroup(scopedItems), 'select-all');
  const filtered = button(message('review.card-select-filtered'), () => selectGroup(shown), 'select-filtered');
  const clear = button(message('review.card-clear-selection'), () => selectGroup([]), 'clear-selection');
  const apply = button(message('review.card-apply-selected'), () => void save([...state.selected], 'accepted'), 'apply-selected');
  const exclude = button(message('review.card-delete-selected'), () => void save([...state.selected], 'rejected'), 'delete-selected');
  toolbar.append(all, filtered, clear, apply, exclude);
  toolbar.hidden = !pending;
  const list = element('ul');
  list.id = 'review-cards-list';
  const pager = element('div');
  pager.className = 'knowledge-pager';
  const previousPage = button(message('ui.previous'), () => { state.page--; drawList(); }, 'previous');
  const next = button(message('ui.next'), () => { state.page++; drawList(); }, 'next');
  const pageStatus = element('span');
  pageStatus.setAttribute('role', 'status');
  pager.append(previousPage, next, pageStatus);
  body.append(changes, status, filters, toolbar, feedback, list, pager);
  if (state.notice?.until > Date.now()) setText(feedback, state.notice.text);
  delete state.notice;
  if (publication) body.prepend(publication);
  if (comparison.conversionWarnings?.length) {
    const warnings = conversionCheckList({ conversionIssues: comparison.conversionWarnings }, true);
    warnings.dataset.reviewConversionWarnings = '';
    body.prepend(warnings);
  }
  workspace.replaceChildren(header, body);
  workspace.hidden = false;
  workspace.dataset.reviewId = row.id;

  const controlsByName = { search, change, domain, type, decision };
  for (const [key, input] of Object.entries(controlsByName)) {
    input.value = state.filters[key] ?? '';
    input.addEventListener('input', () => {
      state.filters[key] = input.value;
      state.page = 0;
      drawList();
    });
  }
  attention.checked = Boolean(state.filters.attention);
  attention.addEventListener('change', () => {
    state.filters.attention = attention.checked;
    state.page = 0;
    drawList();
  });

  function drawList() {
    const term = searchText(search.value.trim());
    shown = scopedItems.filter(item => (!term || item.terms.includes(term)) &&
      (!change.value || item.change === change.value) &&
      (state.scope !== undefined || !domain.value || item.assigned.includes(domain.value)) &&
      (!type.value || item.card.type === type.value) && (!decision.value || statusOf(item.id) === decision.value) &&
      (!attention.checked || item.attention));
    const accepted = scopedItems.filter(item => statusOf(item.id) === 'accepted').length;
    const rejected = scopedItems.filter(item => statusOf(item.id) === 'rejected').length;
    setText(status, message('review.card-counts', { shown: shown.length, total: scopedItems.length, accepted, rejected,
      pending: scopedItems.length - accepted - rejected, selected: state.selected.size }));
    controls.approve && (controls.approve.disabled = busy || items.length > 0 && !items.some(item => statusOf(item.id) === 'accepted'));
    for (const control of [apply, exclude, clear]) control.disabled = busy || !state.selected.size;
    all.disabled = busy || !scopedItems.length;
    filtered.disabled = busy || !shown.length;
    state.page = Math.min(state.page, Math.max(0, Math.ceil(shown.length / pageSize) - 1));
    const offset = state.page * pageSize;
    const slice = shown.slice(offset, offset + pageSize);
    const focused = document.activeElement?.closest('[data-review-card]');
    const wasCheckbox = document.activeElement?.type === 'checkbox';
    list.replaceChildren(...slice.map(item => {
      const entry = element('li');
      entry.dataset.reviewCard = item.id;
      entry.className = 'review-card-row';
      const info = element('div');
      const title = button(item.card.title, () => {
        state.active = item.id;
        drawList();
        drawDetail();
        detailHeading?.focus();
      });
      title.dataset.uiContent = '';
      title.setAttribute('aria-pressed', String(item.id === state.active));
      const descriptions = element('div');
      descriptions.className = 'review-card-meta';
      descriptions.append(element('span', changeLabels.get(item.change)), element('span', item.card.type, true),
        element('span', joinText(item.assigned.map(id => domainName(domainNames.get(id) ?? { id, label: id }))), true),
        element('span', decisions.get(statusOf(item.id))));
      if (item.attention) descriptions.append(element('span', message('review.card-attention')));
      if (item.editedSource) {
        const badge = element('span', message('biMarkdown.editedSource'));
        badge.className = 'bi-source-edited';
        descriptions.append(badge);
      }
      info.append(title, descriptions);
      if (pending) {
        const checkbox = element('input');
        checkbox.type = 'checkbox';
        checkbox.checked = state.selected.has(item.id);
        checkbox.disabled = busy;
        checkbox.setAttribute('aria-label', item.card.title);
        checkbox.dataset.uiContent = '';
        checkbox.addEventListener('change', () => {
          if (checkbox.checked) state.selected.add(item.id);
          else state.selected.delete(item.id);
          drawList();
        });
        entry.append(field(message('ui.select-choice'), checkbox));
      }
      entry.append(info);
      return entry;
    }));
    if (!slice.length) list.append(element('li', message('review.card-no-matches')));
    if (focused) {
      const replacement = [...list.children].find(item => item.dataset.reviewCard === focused.dataset.reviewCard);
      replacement?.querySelector(wasCheckbox ? 'input' : 'button')?.focus({ preventScroll: true });
    }
    setText(pageStatus, message('review.card-page', { from: slice.length ? offset + 1 : 0, to: offset + slice.length, total: shown.length }));
    previousPage.disabled = state.page === 0;
    next.disabled = offset + pageSize >= shown.length;
    pager.hidden = shown.length <= pageSize;
  }

  async function save(cards, decision) {
    if (!pending || busy || !cards.length) return;
    busy = true;
    feedback.replaceChildren();
    drawList();
    // A domain or Markdown save on this review may still be running. Wait for it instead of dropping the click.
    if (controls.busy()) {
      setText(feedback, message('review.card-waiting'));
      state.pendingDecision = { cards, decision };
      await controls.idle();
      if (tab.signal.aborted) return;
      // That save produced a newer review version, so the workspace is redrawn and applies the decision itself.
      if (controls.currentEdit() !== row.edit) return;
      delete state.pendingDecision;
      feedback.replaceChildren();
    }
    const enabled = controls.buttons.filter(control => !control.disabled);
    for (const control of enabled) control.disabled = true;
    for (const control of right.querySelectorAll('button, select')) control.disabled = true;
    try {
      const result = await request('/api/knowledge/reviews/card-decisions', {
        data: { id: row.id, edit: row.edit, cards, decision }, signal: tab.signal,
      });
      if (tab.signal.aborted) return;
      row.edit = result.edit;
      for (const id of cards) {
        saved.set(id, decision);
        state.selected.delete(id);
      }
      cardDecisionHistory.unshift({ edit: result.edit, at: Date.now(), decision, count: cards.length });
      // A redraw that started before this save shows the earlier decisions; load the current ones.
      if (!toolbar.isConnected) void controls.refresh();
    } catch (error) {
      if (tab.signal.aborted) return;
      setText(feedback, errorText(error));
      // The review changed elsewhere (a newer version, or its source or published base changed). Reload it so the
      // workspace shows the current state and the kept selection applies on the next click.
      if (error instanceof RequestError && error.status === 422) {
        state.notice = { text: message('review.card-reloaded'), until: Date.now() + 10_000 };
        void controls.refresh();
      }
    } finally {
      if (!tab.signal.aborted) {
        for (const control of enabled) control.disabled = false;
        busy = false;
        drawList();
        drawDetail();
      }
    }
  }

  function drawDetail() {
    const item = itemById.get(state.active);
    right.replaceChildren();
    if (!item) {
      right.append(element('p', message('review.card-choose')));
      return;
    }
    const { id, before, after, card, evidence } = item;
    detailHeading = element('h3', card.title, true);
    detailHeading.className = 'bi-review-card-title';
    detailHeading.tabIndex = -1;
    right.append(detailHeading);
    const notice = joinText([changeLabels.get(item.change), decisions.get(statusOf(id)),
      item.editedSource ? message('biMarkdown.editedSource') : undefined,
      row.staleSource ? message('biMarkdown.stale') : undefined]);
    const backToList = button(message('review.card-back-to-list'), () => search.focus());
    backToList.className = 'review-card-back-to-list';
    right.append(backToList);
    const fields = element('dl');
    fields.className = 'review-card-fields';
    function appendField(name, previous, next, changed, content) {
      const detail = element('dd');
      if (changed && before && after) {
        for (const [label, value] of [[message('review.card-before'), previous], [message('review.card-after'), next]]) {
          const block = element('div');
          block.append(element('small', label), values(value));
          detail.append(block);
        }
      } else detail.append(values(after ? next : previous));
      fields.append(element('dt', name, content), detail);
    }
    if (before && after && before.title !== after.title) appendField(message('review.title'), before.title, after.title, true);
    if (before && after && before.type !== after.type) appendField(message('ui.type'), before.type, after.type, true);
    const changed = new Set(fieldChanges(before, after));
    for (const key of new Set([...Object.keys(card.fields), ...changed])) {
      appendField(key.replaceAll('_', ' '), before?.fields[key], after?.fields[key], changed.has(key), true);
    }
    const form = element('section');
    form.append(fields, element('h4', message('review.evidence-count', { count: evidence.length })));
    const source = after ? sourcesAfter : sourcesBefore;
    const evidenceList = element('ol');
    evidenceList.className = 'review-card-evidence';
    function moreEvidence() {
      const next = evidenceList.childElementCount;
      for (const entry of evidence.slice(next, next + 40)) {
        const citation = element('li');
        citation.append(element('cite', joinText([source.get(entry.sourceId), sourceLocation(entry.locator,
          { sourceId: entry.sourceId })]), true), element('blockquote', entry.text, true));
        evidenceList.append(citation);
      }
      more.hidden = evidenceList.childElementCount >= evidence.length;
    }
    const more = button(message('review.card-more-evidence'), moreEvidence);
    moreEvidence();
    form.append(evidenceList, more);
    if (after) {
      const editor = element('div');
      editor.append(element('p', message('cards.loading-card')));
      right.append(editor);
      void reviewMarkdownEditor(editor, form, item, row, tab, controls, state, detailHeading, notice);
    } else right.append(element('p', notice), form);
    if (pending) {
      const actions = element('div');
      actions.className = 'review-cards-toolbar';
      for (const [decision, label] of [['accepted', message('review.card-apply')], ['rejected', message('review.card-delete')],
        ['pending', message('review.card-reset')]]) {
        const action = button(label, () => void save([id], decision), decision);
        action.dataset.cardDecision = decision;
        if (decision === 'rejected') action.dataset.biMarkdown = 'discard-review';
        action.disabled = busy || statusOf(id) === decision;
        actions.append(action);
      }
      right.append(actions);
    }
    if (after && domains.length) {
      const box = element('div');
      box.className = 'review-domains';
      const picker = element('select');
      picker.id = 'bi-review-domain';
      picker.append(...domainOptions(domains));
      picker.value = item.assigned[0];
      picker.disabled = busy || !pending;
      box.append(field(message('biBuilder.domain'), picker), element('p', assignmentReason(card.domainAssignment)));
      if (item.assigned.length > 1) box.append(element('p', joinText(item.assigned.map(key => domainName(domainNames.get(key)))), true));
      if (pending) {
        const saveDomain = button(message('biBuilder.saveDomain'), () => controls.saveDomain(id, picker.value));
        saveDomain.id = 'bi-review-domain-save';
        saveDomain.disabled = busy || !picker.value;
        box.append(saveDomain);
      }
      right.append(box);
    }
    const advanced = element('details');
    const raw = element('pre');
    raw.dataset.uiContent = '';
    advanced.append(element('summary', message('ui.advanced')), raw);
    advanced.addEventListener('toggle', () => {
      if (advanced.open && !raw.textContent) raw.textContent = JSON.stringify({ before, after }, null, 2);
    });
    right.append(advanced);
    if (cardDecisionHistory.length) {
      const history = element('details');
      history.id = 'review-cards-history';
      const events = element('ul');
      const moreHistory = button(message('review.card-more-history'), appendHistory);
      function appendHistory() {
        const offset = events.childElementCount;
        for (const event of cardDecisionHistory.slice(offset, offset + 20)) {
          events.append(element('li', message('review.card-history-batch', {
            date: formatDate(event.at), decision: decisions.get(event.decision), count: event.count,
          })));
        }
        moreHistory.hidden = events.childElementCount >= cardDecisionHistory.length;
      }
      appendHistory();
      history.append(element('summary', message('ui.review-history')), events, moreHistory);
      right.append(history);
    }
  }

  if (!itemById.has(state.active)) state.active = items[0]?.id;
  drawList();
  drawDetail();
  // A decision clicked while the previous version was being saved.
  const handover = state.pendingDecision;
  delete state.pendingDecision;
  if (handover && pending) void save(handover.cards.filter(id => itemById.has(id)), handover.decision);
}
