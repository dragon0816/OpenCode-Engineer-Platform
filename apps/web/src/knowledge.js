import { formatDate, joinText, LocalizedError, message, optionText, setText } from './i18n.js';
import { bindKnowledgeQuality } from './knowledge-quality.js';
import { openKnowledgeExport } from './knowledge-export.js';
import { bindSourceImport, importProvenance } from './knowledge-sources.js';
import { bindKnowledgeGit } from './knowledge-git.js';
import { bindKnowledgeBrowser } from './knowledge-browser.js';
import { bindReview } from './review.js';
import { bindBiDocuments } from './bi-documents.js';
import { sourceLocation } from './bi-source-passage.js';
import { errorText, request, sampleKnowledgeID } from './api.js';
import { agentName } from './agents.js';
import { assistantsNote } from './bi-publication.js';
import { classificationControl } from './external-helpers.js';

const tabPreference = 'oep.knowledge.tab';
const vaultPreference = 'oep.knowledge.vault';
const vaultTitle = (item) => item.id === sampleKnowledgeID ? message('knowledge.sample-knowledge-base') :
  item.localEdition ? message('knowledge.local-edition-title', { title: item.title }) :
  item.importedEdition ? message('knowledge.imported-edition-title', { title: item.title }) :
  item.gitRemote === undefined ? item.title : message('knowledge.git-edition-title', { title: item.title, remote: item.gitRemote });
const find = (id) => document.getElementById(id);
const label = (tag, value) => {
  const element = document.createElement(tag);
  setText(element, value);
  return element;
};
const messages = {
  'vault-unavailable': message('knowledge.no-searchable-release-found-select-a-published'),
  'no-evidence': message('knowledge.no-relevant-information-found-try-rephrasing-the'),
  unsupported: message('knowledge.the-knowledge-base-has-too-little-information'),
  'invalid-citation': message('knowledge.could-not-verify-the-sources-for-this'),
  unavailable: message('knowledge.could-not-reach-the-model-try-again'),
  'gateway-rejected': message('knowledge.the-model-service-declined-this-question-the'),
  empty: message('knowledge.the-model-didnt-reply-send-the-question'),
  busy: message('knowledge.a-knowledge-base-query-is-in-progress'),
  'evidence-changed-or-cancelled': message('knowledge.the-knowledge-base-release-changed-during-the'),
};

export function bindKnowledge(openPreview, closePreviews, sessionPath, navigate, onBindingsChanged) {
  const browser = bindKnowledgeBrowser(() => refreshVaults(), openPreview, (passage, vaultId) => {
    const path = sessionPath();
    const revision = models.get(vaultId)?.revision;
    if (!path || !revision || !passage.sha256) return;
    return async (classification) => {
      const route = path + '/external-sources';
      const source = await request(route, { data: { kind: 'citation', vault: vaultId, revision, passage: passage.id, sha256: passage.sha256 } });
      await request(route + '/' + source.id, { data: { sha256: source.sha256, classification } });
    };
  });
  const quality = bindKnowledgeQuality(browser.openPassage, messages);
  const publishing = bindKnowledgeGit(find('knowledge-publishing'), (id) => refreshVaults(id));
  const review = bindReview(find('bi-document-panel'), () => refreshVaults(), openPreview, openVault);
  bindBiDocuments(review.openBiReview);
  const tabs = [...find('knowledge-view').querySelectorAll('[role="tab"]')];
  function selectTab(tab, focus = false) {
    for (const item of tabs) {
      const selected = item === tab;
      item.setAttribute('aria-selected', String(selected));
      item.tabIndex = selected ? 0 : -1;
      find(item.getAttribute('aria-controls')).hidden = !selected;
    }
    localStorage.setItem(tabPreference, tab.id);
    if (focus) tab.focus();
  }
  tabs.forEach((tab, index) => {
    tab.addEventListener('click', () => selectTab(tab));
    tab.addEventListener('keydown', (event) => {
      const target = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: tabs.length - 1 }[event.key];
      if (target === undefined) return;
      event.preventDefault();
      selectTab(tabs[(target + tabs.length) % tabs.length], true);
    });
  });
  selectTab(tabs.find((tab) => tab.id === localStorage.getItem(tabPreference)) ?? tabs[0]);
  const vault = find('vault');
  const question = find('knowledge-question');
  const ask = find('knowledge-ask');
  const details = find('vault-details');
  const introductionForm = find('knowledge-introduction-form');
  const introductionStatus = find('knowledge-introduction-status');
  const overviewActions = find('knowledge-overview-actions');
  find('knowledge-source-import').append(...bindSourceImport(refreshVaults, () => visible(), async id => {
    if (loading || pending) return false;
    await refreshVaults(id);
    return true;
  }));
  const sourceReceipt = find('knowledge-source-receipt');
  const technical = find('vault-technical');
  const vaultStatus = find('vault-status');
  const status = find('knowledge-status');
  const answer = find('knowledge-answer');
  let models = new Map();
  let loading;
  let pending;
  const demoLoad = find('knowledge-demo-load');
  const demoRemove = find('knowledge-demo-remove');
  async function demo(load) {
    demoLoad.disabled = demoRemove.disabled = true;
    const feedback = find('knowledge-demo-status');
    try {
      const { vault: id } = await request('/api/knowledge/demo', { data: { load } });
      await refreshVaults(load ? id : vault.value);
      setText(feedback, load ? message('knowledge.sample-knowledge-base-loaded') : message('knowledge.sample-knowledge-base-removed'));
    } catch (error) {
      setText(feedback, errorText(error));
    } finally { demoLoad.disabled = demoRemove.disabled = false; }
  }
  demoLoad.addEventListener('click', () => void demo(true));
  demoRemove.addEventListener('click', () => void demo(false));

  function controls() {
    const selected = models.get(vault.value);
    vault.disabled = Boolean(loading || pending) || !models.size;
    question.disabled = !selected?.ready || Boolean(loading || pending);
    ask.disabled = question.disabled;
  }

  function describe() {
    answer.replaceChildren();
    const selected = models.get(vault.value);
    const access = find('knowledge-access');
    access.replaceChildren();
    overviewActions.replaceChildren();
    sourceReceipt.replaceChildren(...(selected?.sourceProvenance ? [importProvenance(selected, refreshVaults)] : []));
    introductionForm.hidden = true;
    setText(introductionStatus, '');
    find('vault-advanced').hidden = !selected;
    if (selected) {
      const manage = label('button', message('knowledge.access-manage'));
      manage.type = 'button';
      manage.id = 'knowledge-access-manage';
      manage.addEventListener('click', () => void showAccess(selected, manage));
      access.append(manage);
      const edit = label('button', message('knowledge.intro-edit'));
      edit.type = 'button';
      edit.id = 'knowledge-introduction-edit';
      edit.addEventListener('click', () => {
        const intro = selected.introduction;
        introductionForm.elements.description.value = intro?.description ?? '';
        introductionForm.elements.rating.value = intro?.rating ?? '';
        introductionForm.elements.useCases.value = intro?.useCases.join('\n') ?? '';
        introductionForm.elements.developer.value = intro?.developer ?? '';
        introductionForm.hidden = false;
        setText(introductionStatus, '');
        introductionForm.elements.description.focus();
      });
      if (selected.id !== sampleKnowledgeID) overviewActions.append(edit);
      if (selected.id !== sampleKnowledgeID) {
        const exportFile = label('button', message('knowledge.export'));
        exportFile.id = 'knowledge-export';
        exportFile.type = 'button';
        exportFile.addEventListener('click', () => void openKnowledgeExport(openPreview, { vault: selected.id, revision: selected.revision }, exportFile));
        // An installed edition is already on this OEP: 「在這台 OEP 使用」 lets Main choose it instead of making a second edition.
        const useHere = label('button', message('knowledge.use-here'));
        useHere.id = 'knowledge-use-here';
        useHere.type = 'button';
        const useStatus = label('p', message('knowledge.use-here-hint'));
        useStatus.id = 'knowledge-use-here-status';
        useStatus.setAttribute('role', 'status');
        useHere.addEventListener('click', async () => {
          useHere.disabled = true;
          try {
            const { assistants } = await request('/api/knowledge/use-here', { data: { vault: selected.id } });
            void onBindingsChanged().catch(() => {});
            if (vault.value === selected.id) useStatus.replaceChildren(assistantsNote(assistants, () => void showAccess(selected, useHere), selected.id));
          } catch (error) {
            if (vault.value === selected.id) setText(useStatus, errorText(error));
          } finally { useHere.disabled = false; }
        });
        overviewActions.append(useHere, exportFile, useStatus);
      }
    }
    const classification = find('vault-classification');
    classification.replaceChildren();
    if (selected) classificationControl(classification, selected.classification, async (label) => {
      await request('/api/classification/vault', { data: { vault: selected.id, revision: selected.revision, classification: label } });
      selected.classification = label;
    }, () => describe());
    details.replaceChildren();
    technical.replaceChildren();
    find('knowledge-overview-empty').hidden = Boolean(selected);
    find('knowledge-rebuild').hidden = !selected;
    if (selected) localStorage.setItem(vaultPreference, selected.id);
    browser.select(selected?.id);
    quality.select(selected);
    publishing.select(selected);
    if (!selected) {
      [status, vaultStatus].forEach(element => setText(element, message('knowledge.no-knowledge-bases-have-been-published-yet')));
      controls();
      return;
    }
    const intro = selected.introduction;
    const score = intro?.rating ?? selected.benchmarkScore;
    const empty = message('knowledge.intro-empty');
    const rating = score === undefined ? label('span', message('knowledge.intro-unrated')) : label('strong',
      message('knowledge.intro-score', { score }));
    const useCases = label('ul', '');
    for (const item of intro?.useCases ?? []) useCases.append(label('li', item));
    const description = label('dd', intro?.description || empty);
    const ranking = label('dd', '');
    ranking.append(rating);
    if (score !== undefined) ranking.append(label('p', intro?.rating != null ? message('knowledge.intro-owner-rating') :
      message('knowledge.intro-benchmark-rating')));
    const cases = label('dd', useCases.childElementCount ? '' : empty);
    if (useCases.childElementCount) cases.append(useCases);
    const developer = label('dd', intro?.developer || empty);
    description.classList.add('knowledge-intro-text');
    developer.classList.add('knowledge-intro-text');
    for (const [term, node] of [
      ['description', description], ['ranking', ranking], ['use-cases', cases], ['developer', developer],
    ]) details.append(label('dt', message('knowledge.intro-' + term)), node);
    for (const [term, value] of [
      ...(selected.localEdition ? [[message('knowledge.edition-status'), message('knowledge.local-edition')]] : []),
      ...(selected.importedEdition ? [[message('knowledge.edition-status'), message('knowledge.imported-edition')]] : []),
      ...(selected.tag && selected.id !== sampleKnowledgeID ? [[message('knowledge.release-tag'), selected.tag]] : []),
      [message('knowledge.published-at'), formatDate(selected.publishedAt)],
      [message('knowledge.contents'), message('knowledge.cards-cards-sources-sources-evidence-passages-passages', { cards: selected.cards, sources: selected.sources, passages: selected.passages, relationships: selected.relationships })],
      ...(selected.id === sampleKnowledgeID ? [] : [
        [message('knowledge.id'), selected.id], [message('knowledge.release'), selected.revision], [message('knowledge.schema-version'), `${selected.schema} · ${selected.schemaVersion}`],
      ]),
      [message('knowledge.search-index'), selected.ready ? message('chat.available') : message('knowledge.needs-attention')],
    ]) technical.append(label('dt', term), label('dd', value));
    setText(vaultStatus, '');
    setText(status, selected.ready ? '' : message('knowledge.search-is-unavailable-rebuild-the-search-index'));
    controls();
  }

  find('knowledge-introduction-cancel').addEventListener('click', () => {
    introductionForm.hidden = true;
    find('knowledge-introduction-edit')?.focus();
  });
  introductionForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const selected = models.get(vault.value);
    const { description, rating, useCases, developer } = introductionForm.elements;
    if (!selected || introductionForm.inert) return;
    introductionForm.inert = true;
    try {
      await request('/api/knowledge/introduction', { data: { vault: selected.id, revision: selected.revision,
        introduction: { description: description.value, rating: rating.value === '' ? null : rating.valueAsNumber,
          useCases: useCases.value.split(/\r?\n/u).map(line => line.trim()).filter(Boolean), developer: developer.value } } });
      await refreshVaults();
      if (vault.value === selected.id) {
        setText(introductionStatus, message('chat.saved'));
        find('knowledge-introduction-edit')?.focus();
      }
    } catch (error) {
      if (vault.value === selected.id) setText(introductionStatus, errorText(error));
    } finally { introductionForm.inert = false; }
  });

  async function showAccess(selected, opener) {
    const { body, signal } = openPreview('vault-access-' + selected.id, message('knowledge.access-manage'), opener);
    const status = label('p', message('ui.loading-2'));
    status.setAttribute('role', 'status');
    body.replaceChildren(label('h3', vaultTitle(selected)), status);
    body.firstElementChild.dataset.uiContent = '';

    try {
      const { agents, vaults } = await request('/api/agents', { signal });
      if (signal.aborted) return;
      const eligible = new Set(vaults.map(vault => vault.id));
      const active = agents.filter(agent => agent.state === 'active');
      const list = label('ul', '');
      body.append(label('h3', message('knowledge.access-assistants')), list);
      for (const agent of active) {
        const row = label('li', '');
        const control = label('input', '');
        control.type = 'checkbox';
        control.checked = agent.knowledgeReads.includes(selected.id);
        control.disabled = !eligible.has(selected.id) && !control.checked;
        const name = agentName(agent);
        const text = label('span', name);
        if (typeof name === 'string') text.dataset.uiContent = '';
        const option = label('label', '');
        option.append(control, text);
        row.append(option);
        list.append(row);
        control.addEventListener('change', async () => {
          const checked = control.checked;
          control.disabled = true;
          try {
            const reads = new Set(agent.knowledgeReads);
            if (checked) reads.add(selected.id);
            else reads.delete(selected.id);
            const result = await request('/api/agents/' + agent.id, { data: {
              action: 'edit', revision: agent.revision, knowledgeReads: [...reads],
            } });
            Object.assign(agent, result.agent);
            void onBindingsChanged().catch(() => {});
            if (!signal.aborted) setText(status, message('chat.saved'));
          } catch (error) {
            control.checked = agent.knowledgeReads.includes(selected.id);
            if (!signal.aborted) setText(status, errorText(error));
          } finally { control.disabled = !eligible.has(selected.id) && !control.checked; }
        });
      }
      status.replaceChildren();
    } catch (error) {
      if (!signal.aborted) setText(status, errorText(error));
    }
  }

  function leave() {
    loading?.abort();
    pending?.abort();
    loading = pending = undefined;
  }

  const visible = () => find('capability-knowledge-panel').checkVisibility();
  for (const target of ['open-chat', 'open-jobs', 'open-review', 'open-settings']) find(target).addEventListener('click', leave);

  async function refreshVaults(previous = vault.value || localStorage.getItem(vaultPreference)) {
    loading?.abort();
    pending?.abort();
    pending = undefined;
    const active = loading = new AbortController();
    models.clear();
    browser.select(undefined);
    quality.select(undefined);
    vault.replaceChildren(optionText(message('ui.loading-2'), ''));
    [status, vaultStatus].forEach(element => setText(element, message('knowledge.loading-published-releases')));
    find('knowledge-rebuild').hidden = true;
    details.replaceChildren();
    technical.replaceChildren();
    overviewActions.replaceChildren();
    introductionForm.hidden = true;
    answer.replaceChildren();
    controls();
    try {
      const { vaults } = await request('/api/knowledge/vaults', { signal: active.signal });
      if (active.signal.aborted) return;
      models = new Map(vaults.map((item) => [item.id, item]));
      const hasDemo = models.has(sampleKnowledgeID);
      demoLoad.hidden = hasDemo;
      demoRemove.hidden = !hasDemo;
      vault.replaceChildren(...vaults.map((item) =>
        optionText(item.id === sampleKnowledgeID ? vaultTitle(item) :
          joinText([vaultTitle(item), item.introduction?.description.replace(/\s+/gu, ' ').slice(0, 100).toWellFormed(),
            item.tag, formatDate(item.publishedAt)]), item.id)));
      if (models.has(previous)) vault.value = previous;
      if (!vaults.length) vault.append(optionText(message('knowledge.no-published-releases'), ''));
      describe();
    } catch {
      if (!active.signal.aborted) [status, vaultStatus].forEach(element => setText(element, message('knowledge.could-not-load-published-knowledge-bases-refresh')));
    } finally {
      if (loading === active) { loading = undefined; controls(); }
    }
  }
  vault.addEventListener('change', () => { closePreviews(); describe(); });
  let slashAskPath;
  find('knowledge-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const path = slashAskPath ?? '/api/knowledge/ask';
    slashAskPath = undefined;
    if (ask.disabled || !question.value.trim()) return;
    const active = pending = new AbortController();
    const selected = models.get(vault.value);
    controls();
    answer.replaceChildren();
    setText(status, message('knowledge.finding-evidence-and-verifying-citations'));
    try {
      const result = await request(path, {
        data: { vault: vault.value, question: question.value }, signal: active.signal,
      });
      if (active.signal.aborted) return;
      if (result.state !== 'verified') {
        setText(status, messages[result.reason] || message('knowledge.could-not-complete-this-query-try-again'));
        return;
      }
      setText(status, message('knowledge.citations-verified'));
      const box = label('article', '');
      box.className = 'message';
      box.append(label('h2', message('knowledge.answer')), label('p', result.answer));
      const release = label('details', '');
      release.append(label('summary', message('ui.advanced')), label('p', message('knowledge.release-version', { version: result.revision })));
      // An edition only this OEP has carries 「本機・未發布」 on the answer and on every citation.
      const edition = result.edition ? message('knowledge.edition-label') : '';
      answer.append(box, label('small', joinText([vaultTitle(selected), selected?.tag])));
      for (const citation of result.citations) {
        const trigger = label('button', joinText([citation.source, sourceLocation(citation.locator, citation), edition]));
        if (result.edition) trigger.dataset.knowledgeEdition = result.edition.kind;
        trigger.type = 'button';
        trigger.className = 'knowledge-reference';
        trigger.addEventListener('click', () =>
          browser.openPassage({ ...citation, text: citation.context }, citation.quote, trigger));
        answer.append(trigger);
      }
      answer.append(release);
    } catch {
      if (!active.signal.aborted) setText(status, message('knowledge.could-not-complete-this-query-try-again'));
    } finally {
      if (pending === active) { pending = undefined; controls(); }
    }
  });
  // `access` opens 管理存取 for the knowledge base (the 「變更」 link of the assistants note).
  function openVault(id, { access = false } = {}) {
    if (!visible()) navigate();
    else if (!closePreviews()) return;
    selectTab(find('knowledge-tab-overview'));
    find('knowledge-title').focus();
    void refreshVaults(id).then(() => {
      if (access && vault.value === id) find('knowledge-access-manage')?.click();
    });
  }
  return {
    ...review,
    open: refreshVaults,
    proposeSubscription(offer) {
      if (!visible()) navigate();
      selectTab(find('knowledge-tab-overview'));
      return publishing.propose(offer);
    },
    openVault,
    disable: leave,
    async ask(id, text, path) {
      if (pending) throw new LocalizedError(message('knowledge.a-knowledge-base-query-is-in-progress'));
      if (!visible()) navigate();
      await refreshVaults(id);
      if (!models.has(id)) {
        setText(status, messages['vault-unavailable']);
        return;
      }
      vault.value = id;
      describe();
      selectTab(find('knowledge-tab-ask'));
      question.value = text;
      if (!ask.disabled) {
        slashAskPath = path;
        try { find('knowledge-form').requestSubmit(ask); }
        finally { slashAskPath = undefined; }
      }
    },
  };
}
