import { errorText } from './api.js';
import { appendRatingHistory } from './bi-benchmark-review.js';
import { highlightQuote, loadEditedPassage, sourceLocation, sourceSegment, sourceViews } from './bi-source-passage.js';
import { appendMarkdown } from './markdown.js';
import { attachmentSection } from './knowledge-attachment.js';
import { formatDate, joinText, message, optionText, resolveText, setText } from './i18n.js';

// Dashboard and Cards view structure adapted from AEP aep_bi/host/bi_page.py at 861d0c0ca0813073f3944d4aff88818980beff2a.
function element(tag, content) {
  const node = document.createElement(tag);
  if (content !== undefined) setText(node, content);
  return node;
}

function field(label, input) {
  const wrapper = element('label', label);
  wrapper.append(input);
  return wrapper;
}

function button(label, click) {
  const node = element('button', label);
  node.type = 'button';
  node.addEventListener('click', click);
  return node;
}

const defaultLabels = {
  aidc: ['AIDC', message('biBuilder.domainAidc')],
  aerospace: ['Aerospace', message('biBuilder.domainAerospace')],
  robotics: ['Robotics', message('biBuilder.domainRobotics')],
  wireless: ['Wireless', message('biBuilder.domainWireless')],
};
export function domainName({ id, label }) {
  if (id === 'unclassified') return message('biBuilder.unclassified');
  const standard = Object.hasOwn(defaultLabels, id) ? defaultLabels[id] : undefined;
  return standard?.[0] === label ? standard[1] : label;
}
export const domainOptions = (domains = []) => domains.map(domain => {
  const name = domainName(domain);
  const option = optionText(name, domain.id);
  option.toggleAttribute('data-ui-content', typeof name === 'string');
  return option;
});
export const dashboardLabels = {
  overview: message('biBuilder.dashboardOverview'), evidence: message('biBuilder.dashboardEvidence'),
  types: message('biBuilder.byType'), domains: message('biBuilder.byDomain'),
};
const marketAnalysisTitles = new Map([
  ['recent-signals', message('biBuilder.analysis-recent-signals')],
  ['funnel', message('biBuilder.analysis-funnel')],
  ['trend-priority', message('biBuilder.analysis-trend-priority')],
  ['evidence-coverage', message('biBuilder.analysis-evidence-coverage')],
]);
export const analysisTitle = ({ title, builtin }) => marketAnalysisTitles.get(builtin) ?? title;
export function assignmentReason(assignment) {
  const reasons = {
    hint: message('biBuilder.domainByHint', { domain: assignment?.label ?? '' }), evidence: message('biBuilder.domainByEvidence'),
    ambiguous: message('biBuilder.domainAmbiguous', { matches: assignment?.matches?.join(', ') ?? '' }),
    unclassified: message('biBuilder.domainNoEvidence'), owner: message('biBuilder.domainByOwner'),
  };
  return reasons[assignment?.basis] ?? message('biBuilder.domainLegacy');
}

export function biInspection(api, signal, target, showCards, editCard, scope, openPanel, deleteCards) {
  const dashboard = element('div');
  const cards = element('div');
  dashboard.className = cards.className = 'bi-inspection';
  const edition = element('select');
  edition.id = 'bi-builder-edition';
  const editionField = field(message('biBuilder.edition'), edition);
  const domain = element('output');
  domain.id = 'bi-builder-domain-filter';
  const search = element('input');
  search.id = 'bi-builder-card-search';
  search.type = 'search';
  search.maxLength = 200;
  const type = element('select');
  const filter = element('form');
  const searchButton = element('button', message('biBuilder.searchCards'));
  searchButton.type = 'submit';
  filter.append(field(message('biBuilder.cardType'), type), field(message('biBuilder.searchCardsBy'), search), searchButton);
  const list = element('ul');
  list.id = 'bi-builder-inspection-cards';
  const cardTotal = element('p');
  const selectedCards = new Set();
  const deleteSelected = button(message('biBuilder.deleteSelectedCards'), async () => {
    if (await deleteCards([...selectedCards])) {
      selectedCards.clear();
      await load({ offset: 0 });
    }
  });
  deleteSelected.hidden = true;
  const detail = element('article');
  detail.id = 'bi-builder-inspection-card';
  const cardList = element('div');
  const pager = element('div');
  pager.className = 'bi-actions';
  const previous = button(message('biBuilder.previousCards'), () => load({ offset: offset - 50 }));
  const next = button(message('biBuilder.nextCards'), () => load({ offset: offset + 50 }));
  pager.append(previous, next);
  cardList.append(cardTotal, deleteSelected, list, pager);
  const columns = element('div');
  columns.className = 'bi-split';
  columns.append(cardList, detail);
  const dashboardBody = element('div');
  dashboardBody.id = 'bi-builder-dashboard-summary';
  const cardsStatus = element('p');
  const dashStatus = element('p');
  cardsStatus.setAttribute('role', 'status');
  dashStatus.setAttribute('role', 'status');
  dashboard.append(element('h3', message('biBuilder.dashboard')), dashStatus, dashboardBody);
  cards.append(element('h3', message('biBuilder.cardsView')), cardsStatus, filter, columns);
  let active;
  let selection;
  let offset = 0;
  let sequence = 0;
  let packScope;

  edition.addEventListener('change', () => {
    selectedCards.clear();
    type.value = '';
    return load({ offset: 0 });
  });
  type.addEventListener('change', () => load({ offset: 0 }));
  filter.addEventListener('submit', event => { event.preventDefault(); void load({ offset: 0 }); });

  function open(view) {
    active = view;
    const current = target();
    if (current?.id !== selection) {
      selection = current?.id;
      edition.value = type.value = search.value = '';
      selectedCards.clear();
      deleteSelected.hidden = true;
      list.replaceChildren();
      detail.replaceChildren();
      dashboardBody.replaceChildren();
      setText(cardTotal, '');
    }
    if (!active) {
      ++sequence;
      return;
    }
    const selectedScope = scope();
    if (selectedScope !== packScope) type.value = '';
    packScope = selectedScope;
    domain.value = selectedScope;
    domain.hidden = true;
    (active === 'dashboard' ? dashboard : cards).firstElementChild.after(editionField, domain);
    void load({ offset: 0 });
  }

  async function load({ offset: page, card } = { offset }) {
    const read = ++sequence;
    const current = target();
    if (!current) return;
    const status = active === 'dashboard' ? dashStatus : cardsStatus;
    setText(status, message('biBuilder.working'));
    try {
      const chosenDomain = scope();
      const result = await api.call('bi.inspect', { schema: current.id, offset: page, edition: edition.value || undefined,
        domain: chosenDomain || undefined, dashboard: active === 'dashboard',
        ...(active === 'cards' && { card, query: search.value.trim() || undefined, type: type.value || undefined }) });
      if (signal.aborted || read !== sequence) return;
      offset = page;
      const editions = [result.editions.working && optionText(message('biBuilder.workingEdition'), 'working'),
        result.editions.published && optionText(message('biBuilder.publishedEdition'), 'published')].filter(Boolean);
      edition.replaceChildren(...editions);
      edition.value = result.edition;
      editionField.hidden = editions.length === 0;
      setText(status, result.summary ? '' : message('biBuilder.inspectionEmpty'));
      if (active === 'dashboard') drawDashboard(result);
      else drawCards(result, card);
    } catch (error) {
      if (!signal.aborted && read === sequence) setText(status, errorText(error));
    }
  }

  function drawDashboard(result, body = dashboardBody) {
    const { summary, publication, types, domains } = result;
    body.replaceChildren();
    appendRatingHistory(body, result.benchmarkHistory, domains);
    if (!summary) {
      drawAnalyses(result.analysisViews, body);
      return;
    }
    const attached = body === dashboardBody && attachmentFor(result, 'dashboard:' + (scope() || ''), result.attachments?.dashboard,
      'dashboard', () => load({ offset: 0 }));
    const statistics = element('dl');
    statistics.className = 'bi-statistics';
    for (const [label, value] of [
      [message('biBuilder.cardsView'), summary.cards], [message('biBuilder.sources'), summary.sources],
      [message('biBuilder.passages'), summary.passages], [message('biBuilder.relationships'), summary.relationships],
    ]) {
      const item = element('div');
      item.append(element('dt', label), element('dd', String(value)));
      statistics.append(item);
    }
    const published = publication && message('biBuilder.revisionAt', { version: publication.revision, at: formatDate(publication.publishedAt) });
    const typeList = element('ul');
    typeList.append(...types.map(([name, count]) => element('li', joinText([name, String(count)]))));
    if (published) body.append(element('p', published));
    const groups = element('ul');
    if (body === dashboardBody) groups.id = 'bi-builder-domain-counts';
    groups.append(...(domains ?? []).filter(({ id, count }) => count && (!scope() || id === scope())).map(item =>
      element('li', joinText([domainName(item), String(item.count)]))));
    const views = {
      overview: [statistics],
      evidence: [element('p', message('biBuilder.missingEvidence', { count: summary.withoutEvidence }))],
      types: types.length ? [element('h4', dashboardLabels.types), typeList] : [],
      domains: groups.children.length ? [element('h4', dashboardLabels.domains), groups] : [],
    };
    for (const id of result.dashboard ?? Object.keys(dashboardLabels)) {
      if (!views[id]?.length) continue;
      const entry = element('div');
      markDashboardView(entry, body, id);
      entry.append(...views[id]);
      body.append(entry);
    }
    drawAnalyses(result.analysisViews, body);
    if (attached) body.append(attached);
    if (body === dashboardBody) body.append(button(message('biBuilder.cardsView'), showCards));
  }

  // Only the Knowledge-Base Application builder reports attachments; other builders leave the field out.
  function attachmentFor(result, name, info, kind, changed) {
    const { attachments } = result;
    if (!attachments || !(info || attachments.canEdit)) return;
    const schema = target()?.id;
    return attachmentSection({ api, signal, schema, target: name, info, canEdit: attachments.canEdit, kind, changed,
      removedAll: attachments.removedAll === true,
      load: () => api.call('bi.attachment', { schema, edition: result.edition, target: name }, signal) });
  }

  function drawAnalyses(analyses = [], body = dashboardBody) {
    for (const view of analyses) {
      const { id, question, columns, rows } = view;
      const entry = element('section');
      markDashboardView(entry, body, id);
      entry.append(element('h4', analysisTitle(view)));
      if (question && !view.builtin) entry.append(element('p', question));
      if (!rows?.length || !columns?.length) {
        entry.append(element('p', rows ? message('biBuilder.analysisEmpty') : message('biBuilder.analysisUnavailable')));
      } else {
        const table = element('table');
        const headings = table.createTHead().insertRow();
        for (const column of columns) {
          const heading = element('th', column);
          heading.scope = 'col';
          headings.append(heading);
        }
        const data = table.createTBody();
        for (const row of rows) {
          const cells = data.insertRow();
          for (const value of row) cells.insertCell().textContent = String(value ?? '—');
        }
        entry.append(table);
      }
      body.append(entry);
    }
  }

  function markDashboardView(entry, body, id) {
    if (body === dashboardBody) entry.dataset.dashboardView = id;
    else entry.dataset.verifyDashboardView = id;
  }

  function drawCards(result, selected) {
    const previousType = type.value;
    type.replaceChildren(optionText(message('biBuilder.allTypes'), ''), ...result.types.map(([name]) => optionText(name, name)));
    if (result.types.some(([name]) => name === previousType)) type.value = previousType;
    setText(cardTotal, message('biBuilder.cardMatches', { count: result.total }));
    previous.disabled = offset === 0;
    next.disabled = offset + result.cards.length >= result.total;
    pager.hidden = result.total <= 50;
    const visible = new Set(result.cards.map(card => card.id));
    for (const id of selectedCards) if (!visible.has(id) || !result.canDelete) selectedCards.delete(id);
    deleteSelected.hidden = !result.canDelete || result.cards.length === 0;
    deleteSelected.disabled = !selectedCards.size;
    const restore = list.contains(document.activeElement);
    let focused;
    list.replaceChildren(...result.cards.map(card => {
      const item = element('li');
      const show = button(joinText([card.title, card.type, ...(card.domains ?? []).map(domainName)]), () => load({ offset, card: card.id }));
      show.setAttribute('aria-pressed', String(card.id === selected));
      if (card.id === selected) focused = show;
      if (result.canDelete) {
        const pick = element('input');
        pick.type = 'checkbox';
        pick.checked = selectedCards.has(card.id);
        pick.setAttribute('aria-label', resolveText(message('biBuilder.selectCandidate', { name: card.title })));
        pick.onchange = () => {
          if (pick.checked) selectedCards.add(card.id);
          else selectedCards.delete(card.id);
          deleteSelected.disabled = selectedCards.size === 0;
        };
        item.append(field(message('ui.select-choice'), pick));
      }
      item.append(show);
      return item;
    }));
    if (restore) (focused ?? search).focus();
    detail.replaceChildren();
    if (!result.card) {
      detail.append(element('p', result.total ? message('biBuilder.inspectCardHint') : message('biBuilder.noMatchingCards')));
      return;
    }
    const values = element('dl');
    values.className = 'bi-fields';
    for (const [name, value] of Object.entries(result.card.fields)) {
      values.append(element('dt', name), element('dd', typeof value === 'string' ? value : JSON.stringify(value)));
    }
    const citations = element('ul');
    for (const { source, sourceId, locator, quote, originalRun, sourceUrl } of result.citations) {
      const item = element('li');
      const reference = button(joinText([source, sourceLocation(locator, { sourceId })]), async event => {
        const panel = openPanel('bi-passage-' + JSON.stringify([sourceId, locator, quote]), message('cards.source-passage'), event.currentTarget);
        if (panel.body.childElementCount) return;
        const passage = element('pre', quote);
        passage.className = 'bi-candidate-passage';
        passage.tabIndex = 0;
        const place = element('p', joinText([source, sourceLocation(locator, { sourceId })]));
        panel.body.append(place);
        highlightQuote(passage, quote, quote);
        sourceViews(api, panel, { id: originalRun, source: { originalHTML: Boolean(originalRun), url: sourceUrl } },
          source || message('cards.source-passage'), passage, { quote, locator });
        const full = originalRun && !locator.startsWith('owner-markdown:') ?
          await api.call('bi.candidatepassage', { id: originalRun, segment: sourceSegment(sourceId) - 1 }, panel.signal)
            .catch(() => undefined) : undefined;
        const { text, segment } = full && full.source === source && full.locator === locator.replace(/ \[OCR: .+\]$/, '') &&
          full.text.includes(quote) ? full :
          await loadEditedPassage(locator, quote, panel.signal);
        if (!passage.isConnected || panel.signal.aborted) return;
        if (segment) setText(place, joinText([source, sourceLocation(locator, { segment })]));
        highlightQuote(passage, text, quote);
      });
      item.append(reference, element('p', quote));
      citations.append(item);
    }
    const relations = element('ul');
    relations.append(...result.relationships.map(({ from, to, kind }) => element('li', joinText([from, kind, to]))));
    detail.append(element('h4', result.card.title), element('p', joinText((result.cardDomains ?? []).map(domainName))));
    if (result.edition === 'working') {
      if (result.canEdit) {
        const edit = button(message('biBuilder.editDraftCard'), event => editCard(result.card, event.currentTarget));
        edit.id = 'bi-builder-edit-draft-card';
        detail.append(edit);
      }
      if (result.canDelete) detail.append(button(message('biBuilder.deleteCard'), async () => {
        if (await deleteCards([result.card.id])) await load({ offset: 0 });
      }));
    }
    if (result.card.markdownBody) appendMarkdown(detail, result.card.markdownBody);
    const attached = attachmentFor(result, 'card:' + result.card.id, result.cardAttachment, 'card', () => load({ offset, card: result.card.id }));
    if (attached) detail.append(attached);
    detail.append(values,
      element('h5', message('biBuilder.citationsCount', { count: result.citationCount })), citations,
      element('h5', message('biBuilder.relationsCount', { count: result.relationCount })), relations);
  }

  return { dashboard, cards, open, drawDashboard };
}
