import { bindFilePicker, joinText, LocalizedError, message, optionText, setText } from './i18n.js';
import { errorText, request, sampleKnowledgeID } from './api.js';
import { drawCardReview } from './card-review.js';
import { sourceLocation } from './bi-source-passage.js';
import { assistantsNote, knowledgeLink, localVersion, publishedVersion, reviewEndpoint } from './bi-publication.js';
import { openKnowledgeExport } from './knowledge-export.js';
import { reviewPublicationPush } from './knowledge-sources.js';

const element = (tag, text) => {
  const node = document.createElement(tag);
  if (text) setText(node, text);
  return node;
};

function inputLabel(parent, text, tag = 'input') {
  const label = element('label', text);
  const input = element(tag);
  label.append(input);
  parent.append(label);
  return input;
}

const statuses = { pending: message('jobs.pending-review'), approved: message('jobs.approved'), rejected: message('jobs.rejected'), discarded: message('jobs.discarded') };

function advanced(parent) {
  const fold = element('details');
  fold.append(element('summary', message('ui.advanced')));
  parent.append(fold);
  return fold;
}

function showArticleComparison(parent, { previous, candidate }) {
  parent.replaceChildren();
  const evidence = element('div');
  evidence.append(element('h3', message('review.evidence-count', { count: candidate.passages.length })));
  const oldPassages = new Map(previous?.passages.map((item) => [item.id, item]));
  const sources = new Map(candidate.sources.map((item) => [item.id, item.ref]));
  for (const item of candidate.passages) {
    if (JSON.stringify(item) === JSON.stringify(oldPassages.get(item.id))) continue;
    const document = item.sourceId.startsWith('source-extract-');
    const label = document ? joinText([sources.get(item.sourceId), sourceLocation(item.locator, item)]) : sources.get(item.sourceId);
    evidence.append(element('p', label), element('blockquote', item.text));
    if (item.locator && !document) advanced(evidence).append(element('p', item.locator));
  }
  parent.append(evidence);
}

export function bindReview(anchor, onPublish, openPreview, openKnowledge) {
  const endpoint = reviewEndpoint;
  const refreshers = [];
  refreshers.push(refreshBusinessCards);
  let openBiReview;
  // 發布 here pushes a knowledge base kept on an OEP knowledge service, as the builder's 發布 stage does (1.0.64).
  const sourcePush = reviewPublicationPush();
  const queueStatus = document.getElementById('review-status');
  for (const kind of ['bi', 'wiki']) {
    const panel = element('details');
    panel.id = kind === 'bi' ? 'ingest-review' : 'wiki-review';
    panel.append(element('summary', kind === 'bi' ? message('review.create-cards-from-a-source') : message('review.create-an-article-from-a-source')));
    anchor.after(panel);
    const vault = inputLabel(panel, message('review.knowledge-base-id'));
    const vaultChoices = element('datalist');
    vaultChoices.id = panel.id + '-vaults';
    vault.setAttribute('list', vaultChoices.id);
    panel.append(vaultChoices);
    const schemaOptions = advanced(panel);
    const version = inputLabel(schemaOptions, message('review.schema-version'));
    const fields = kind === 'bi' ? inputLabel(schemaOptions, message('review.required-fields-comma-separated')) : null;
    const source = element('input');
    panel.append(source);
    source.type = 'file';
    source.accept = '.txt,.md,.markdown';
    bindFilePicker(source, message('review.choose-a-text-file'));
    const pasted = inputLabel(panel, message('review.or-paste-source-text'), 'textarea');
    const sourceContent = element('div');
    const sourceText = inputLabel(sourceContent, message('review.source-preview-select-text-to-quote'), 'textarea');
    sourceText.readOnly = true;
    const cardList = element('div');
    panel.append(cardList);
    const candidate = inputLabel(advanced(panel), message('review.candidate-json'), 'textarea');
    candidate.rows = 12;
    const status = element('p');
    status.setAttribute('role', 'status');
    const pending = document.getElementById(`review-${kind}-pending`);
    const history = document.getElementById(`review-${kind}-history`);

    function button(parent, label, work, feedback = status) {
      const control = element('button', label);
      control.type = 'button';
      control.addEventListener('click', async () => {
        control.disabled = true;
        feedback.textContent = '';
        try { await work(); }
        catch (error) { setText(feedback, errorText(error, message('review.could-not-complete-the-operation-check-your'))); }
        finally { control.disabled = false; }
      });
      parent.append(control);
      return control;
    }

    const submit = (data) => request(endpoint, { data });
    let base;
    let baseVaultId;
    let cardForms = [];
    let sourceRef;
    let sourceOriginal;
    function addCard(existing) {
      const group = element('fieldset');
      group.append(element('legend', existing ? existing.title : message('review.add-card')));
      const operation = inputLabel(group, message('review.action'), 'select');
      for (const [value, text] of existing ? [['keep', message('review.keep')], ['update', message('review.change')], ['remove', message('chat.remove')]] : [['add', message('review.add')], ['keep', message('review.skip')]]) {
        const option = element('option', text);
        option.value = value;
        operation.append(option);
      }
      const details = element('div');
      group.append(details);
      const title = inputLabel(details, message('review.card-title'));
      title.value = existing?.title ?? '';
      const entries = base.schema.document.fields.map((field) => {
        const value = inputLabel(details, field);
        value.value = existing?.fields[field] ?? '';
        const quote = inputLabel(details, message('review.quote', { field }), 'textarea');
        button(details, message('review.use-selected-text', { field }), () => {
          quote.value = sourceText.value.slice(sourceText.selectionStart, sourceText.selectionEnd);
        });
        return { field, value, quote };
      });
      const toggle = () => { details.hidden = !['update', 'add'].includes(operation.value); };
      toggle();
      operation.addEventListener('change', toggle);
      cardList.append(group);
      cardForms.push({ existing, operation, title, entries });
    }

    function setBase(next) {
      base = next;
      baseVaultId = vault.value;
      cardForms = [];
      cardList.replaceChildren();
      if (kind === 'bi') {
        button(cardList, message('review.add-card'), () => addCard());
        for (const card of base.cards) addCard(card);
      }
    }

    const previews = new Map();
    let reviewRows = new Map();

    function agentSource(row) {
      if (!row.agentSource) return;
      const name = row.agentSource === 'BI 資料處理' ? message('agents.bi') : row.agentSource;
      const label = element('small', message('reviews.agentSource', { name }));
      label.className = 'review-agent-source';
      return label;
    }

    function openReview(id, opener, title, scope) {
      const row = reviewRows.get(id);
      if (!row) return;
      const tab = openPreview((kind === 'bi' ? 'review-bi-' : 'review-') + id, title ?? row.vault, opener);
      if (kind === 'bi') tab.heading.hidden = true;
      const existing = previews.get(id);
      if (existing) {
        if (existing.state.scope !== scope) {
          existing.state.scope = scope;
          existing.state.page = 0;
          existing.draw();
        }
      } else {
        const state = { selected: new Set(), filters: {}, page: 0, scope };
        const workspace = document.getElementById('review-card-workspace');
        const draw = () => drawReview(tab, reviewRows.get(id), id, state, workspace);
        if (kind === 'bi') tab.onActivate = () => {
          if (workspace.dataset.reviewId !== id || !state.comparisonMounted) draw();
        };
        if (kind === 'bi') tab.signal.addEventListener('abort', () => {
          if (workspace.dataset.reviewId !== id) return;
          workspace.hidden = true;
          workspace.replaceChildren();
          delete workspace.dataset.reviewId;
        }, { once: true });
        previews.set(id, { draw, state });
        tab.signal.addEventListener('abort', () => previews.delete(id), { once: true });
        draw();
      }
      return tab;
    }

    function drawReview(tab, row, id, state, workspace) {
      const { body, signal } = tab;
      state.comparisonMounted = false;
      body.replaceChildren();
      if (!row) { body.append(element('p', message('review.could-not-open-this-review-item-refresh'))); return; }
      const draft = JSON.parse(row.draft);
      const heading = element('p', displayedState(row));
      heading.tabIndex = -1;
      const metadata = advanced(body);
      metadata.append(element('p', message('review.review-id-id', { id })), element('p', message('review.previous-release-version', { version: row.parent ?? message('jobs.none') })));
      if (row.publication) metadata.append(element('p', message('review.published-release-version', { version: row.publication })));
      const editor = inputLabel(metadata, message('review.review-draft-json'), 'textarea');
      editor.rows = 12;
      metadata.addEventListener('toggle', () => {
        if (metadata.open && !editor.dataset.initialized) {
          editor.value = JSON.stringify(draft, null, 2);
          editor.dataset.initialized = '';
        }
      });
      editor.readOnly = row.status !== 'pending' || Boolean(draft.repositorySnapshot) || Boolean(row.staleSource);
      const feedback = element('p');
      feedback.setAttribute('role', 'status');
      const controls = element('div');
      controls.className = 'review-actions';
      const comparison = element('div');
      body.prepend(heading, feedback, controls);
      const source = agentSource(row);
      if (source) heading.after(source);
      if (kind === 'bi') body.prepend(comparison);
      else body.append(comparison);

      const mutationButtons = [];
      let mutating = false;
      // Resolves when the running review action finishes; card decisions wait on it instead of being dropped.
      let settled = Promise.resolve();
      const track = () => {
        mutating = true;
        const { promise, resolve } = Promise.withResolvers();
        settled = promise;
        return () => { mutating = false; resolve(); };
      };
      async function mutate(name, extra) {
        if (mutating) return;
        const release = track();
        const enabled = mutationButtons.filter(control => !control.disabled);
        const detailActions = [...comparison.querySelectorAll('button')].filter(control => !control.disabled);
        const mainActions = kind === 'bi' ? [...workspace.querySelectorAll('button, input, select')].filter(control => !control.disabled) : [];
        const locked = [...enabled, ...detailActions, ...mainActions];
        for (const item of locked) item.disabled = true;
        try {
          await submit({ action: name, id, edit: row.edit, ...extra() });
          await refresh();
          const published = name === 'publish' && kind === 'bi' && reviewRows.get(id);
          // Not awaited: the review is published whatever happens to the push, and the line under 發布 shows its progress.
          if (published?.publication && !published.localEdition) {
            void sourcePush.published(id, published.vault, published.publication, published.publicationVersion);
          }
          if (['publish', 'use-locally', 'rollback', 'reactivate'].includes(name)) await onPublish();
          if (!signal.aborted && !feedback.isConnected && !document.activeElement.closest('#chat-files')) {
            body.querySelector('[tabindex="-1"]')?.focus({ preventScroll: true });
          }
        } finally {
          release();
          for (const item of locked) item.disabled = false;
        }
      }
      const action = (name, label, extra = () => ({}), parent = controls) => {
        const control = button(parent, label, () => mutate(name, extra), feedback);
        mutationButtons.push(control);
        return control;
      };
      const cardControls = {
        buttons: mutationButtons,
        busy: () => mutating,
        idle: async () => { while (mutating) await settled; },
        refresh: () => refresh().catch(() => {}),
        currentEdit: () => reviewRows.get(id)?.edit,
        cardMarkdown: (card, edit) => request(endpoint + '/card-markdown', { data: { action: 'card-markdown', id, edit, card }, signal }),
        saveMarkdown: async (card, edit, markdown) => {
          if (mutating) return;
          const release = track();
          try {
            const result = await request(endpoint + '/card-markdown', { data: { action: 'card-markdown-save', id, edit, card, markdown }, signal });
            if (!result.errors && !result.benchmarkFailed) await refresh();
            return result;
          } finally { release(); }
        },
        saveDomain: async (card, domain) => {
          feedback.replaceChildren();
          try { await mutate('card-domain', () => ({ card, domain })); }
          catch (error) { setText(feedback, errorText(error)); }
        },
      };
      let comparisonRequest = 0;
      async function compare() {
        const sequence = ++comparisonRequest;
        const edit = row.edit;
        const result = await request(endpoint, { data: { action: 'compare', id, ...(kind === 'bi' && { domains: true }) }, signal });
        if (signal.aborted || !comparison.isConnected || sequence !== comparisonRequest || edit !== row.edit) return;
        if (kind === 'bi' && (!tab.isActive() || cardControls.saving?.())) return;
        if (kind === 'bi') {
          drawCardReview(workspace, comparison, result, row, state, tab, draft.vault.title, cardControls, workspacePublication);
          state.comparisonMounted = true;
        }
        else showArticleComparison(comparison, result);
      }
      if (kind === 'bi' || row.status === 'pending' || row.status === 'approved') {
        const compareButton = button(controls, message('review.compare-versions-and-evidence'), compare, feedback);
        if (kind === 'bi') mutationButtons.push(compareButton);
        setText(comparison, message('review.loading-versions-and-evidence'));
        compare().catch(() => { setText(comparison, message('review.could-not-load-versions-and-evidence-select')); });
        if (kind === 'wiki') {
          const trial = inputLabel(controls, message('review.search-draft-evidence'));
          button(controls, message('review.search-draft'), async () => {
            const query = trial.value.trim().toLowerCase();
            if (!query) throw new LocalizedError(message('review.enter-a-search-term'));
            const sequence = ++comparisonRequest;
            const { candidate } = await submit({ action: 'compare', id });
            if (signal.aborted || sequence !== comparisonRequest) return;
            const hits = candidate.passages.filter(({ text }) => text.toLowerCase().includes(query));
            comparison.replaceChildren(...hits.map(({ locator, text }) => {
              const passage = element('div');
              passage.append(element('p', sourceLocation(locator)), element('blockquote', text));
              return passage;
            }));
            if (!hits.length) setText(comparison, message('review.no-matching-evidence-in-the-draft'));
          }, feedback);
        }
      }
      if (row.status === 'pending') {
        if (!editor.readOnly) action('edit', message('review.save-edits'), () => ({ draft: JSON.parse(editor.value) }), metadata);
        const approve = !row.staleSource && action(kind === 'bi' ? 'approve-cards' : 'approve', message('jobs.approve'), () => {
          if (editor.dataset.initialized && JSON.stringify(JSON.parse(editor.value)) !== JSON.stringify(draft)) {
            throw new LocalizedError(message('review.save-the-draft-first'));
          }
          return {};
        });
        if (kind === 'bi' && approve) {
          approve.disabled = true;
          approve.dataset.reviewApprove = '';
          cardControls.approve = approve;
          controls.after(element('p', message('review.card-publish-scope')));
        }
        action('reject', message('jobs.reject'));
        if (kind === 'wiki') action('discard', message('review.discard-draft'));
      } else if (row.publication && (row.active || row.inactive)) {
        if (kind === 'wiki' && row.localEdition && row.active) {
          action('publish', message('review.publish'));
          // 「在這台 OEP 使用」 gave the edition to Main (and the assistant that asked for it); 「變更」 opens 管理存取.
          controls.append(assistantsNote(row.assistants, () => openKnowledge(row.vault, { access: true }), row.vault));
        }
        const more = element('details');
        more.className = 'feature-more';
        more.append(element('summary', message('ui.more')));
        controls.append(more);
        if (row.active) action('rollback', message('review.restore-previous-release'), undefined, more);
        if (row.inactive) action('reactivate', message('review.re-enable'), undefined, more);
      } else if (kind === 'wiki' && row.status === 'approved' && !row.publication && !row.staleSource) waysOut(controls);

      // 「在這台 OEP 使用」, 「匯出離線檔」 and 「發布」 for an approved review (DECISIONS 2026-12-01).
      function waysOut(parent, notice = feedback) {
        parent.append(element('p', message('review.waysOutHint')));
        const local = button(parent, message('review.useLocally'), async () => {
          if (!signal.aborted) await mutate('use-locally', () => ({}));
        }, notice);
        local.dataset.reviewUseLocally = '';
        const offline = button(parent, message('review.exportOffline'),
          () => openKnowledgeExport(openPreview, { id }, offline), notice);
        offline.dataset.reviewExportOffline = '';
        const publish = button(parent, message('review.publish'), async () => {
          if (!signal.aborted) await mutate('publish', () => ({}));
        }, notice);
        publish.className = 'bi-primary';
        publish.dataset.biReviewPublish = '';
        mutationButtons.push(local, offline, publish);
        return publish;
      }

      function publicationSection() {
        if (kind !== 'bi') return;
        const section = element('section');
        section.className = 'bi-publication';
        if (row.publication) {
          section.append(element('strong', row.localEdition ? localVersion(row.publicationVersion) : publishedVersion(row.publicationVersion)),
            knowledgeLink(row.vault, openKnowledge), sourcePush.view(id));
          if (row.localEdition && row.active) {
            const notice = element('p');
            notice.setAttribute('role', 'status');
            const publish = button(section, message('review.publish'), async () => {
              if (!signal.aborted) await mutate('publish', () => ({}));
            }, notice);
            publish.className = 'bi-primary';
            publish.dataset.biReviewPublish = '';
            mutationButtons.push(publish);
            section.append(assistantsNote(row.assistants, () => openKnowledge(row.vault, { access: true }), row.vault), notice);
          }
        } else if (row.status === 'approved' && (row.staleSource || row.staleBase)) {
          section.append(element('p', message(row.staleSource ? 'review.biStaleSource' : 'review.biStaleBase')));
        } else if (row.status === 'approved') {
          section.append(element('strong', message('jobs.approved')), element('p', message('review.biPublishExplanation')));
          const notice = element('p');
          notice.setAttribute('role', 'status');
          waysOut(section, notice);
          section.append(notice);
        } else return;
        return section;
      }
      const publication = publicationSection();
      if (publication) body.prepend(publication);
      const workspacePublication = publicationSection();
      // The review row owns publication state. An existing workspace can show it
      // as soon as the row changes, while the evidence comparison loads separately.
      if (kind === 'bi' && workspace.dataset.reviewId === id) {
        const existing = workspace.querySelector('.bi-publication');
        if (existing) existing.replaceWith(...(workspacePublication ? [workspacePublication] : []));
        else if (workspacePublication) workspace.querySelector('.review-cards-body').prepend(workspacePublication);
      }
    }

    function displayedState(row) {
      return row.inactive ? message('chat.disabled') : row.publication ? (row.localEdition ? message('review.localState') : message('jobs.published')) :
        row.staleSource ? message('biMarkdown.stale') : statuses[row.status];
    }

    let refreshSequence = 0;
    async function refresh() {
      const sequence = ++refreshSequence;
      const [{ reviews, jobs }, { vaults }] = await Promise.all([request(endpoint), request('/api/knowledge/vaults')]);
      if (sequence !== refreshSequence) return;
      vaultChoices.replaceChildren(...vaults.filter((item) => item.kind === kind && item.id !== sampleKnowledgeID).map((item) => {
        const option = element('option', item.title);
        option.value = item.id;
        return option;
      }));
      const before = reviewRows;
      reviewRows = new Map();
      pending.replaceChildren();
      history.replaceChildren();
      for (const row of reviews) {
        const draft = JSON.parse(row.draft);
        if (draft.vault.kind !== kind) continue;
        reviewRows.set(row.id, row);
        const item = element('li');
        const name = draft.vault.title || row.vault;
        const entry = button(item, name, () => openReview(row.id, entry, name), queueStatus);
        entry.dataset.featureFocus = 'review-' + row.id;
        const subject = (draft.cards ?? draft.addCards)?.[0]?.title || draft.updateCards?.[0]?.title || draft.sources?.[0]?.ref;
        item.append(element('small', joinText([displayedState(row), subject])));
        const source = agentSource(row);
        if (source) item.append(source);
        (!row.staleSource && (row.status === 'pending' || row.status === 'approved' && !row.publication) ? pending : history).append(item);
      }
      if (!pending.childElementCount) pending.append(element('li', message('review.no-drafts-awaiting-review')));
      if (!history.childElementCount) history.append(element('li', message('review.no-review-history-yet')));
      if (kind === 'bi') {
        const work = document.getElementById('review-import-jobs');
        work.replaceChildren();
        for (const job of jobs) {
          const jobState = job.completed ? message('jobs.submitted-for-review') : job.expires > Date.now() ? message('chat.running') : message('quality.queued-to-run');
          const item = element('li');
          const details = advanced(item);
          details.append(element('p', job.id));
          item.prepend(element('p', jobState));
          if (!job.completed) button(item, message('jobs.run-now'), async () => {
            await submit({ action: 'run', id: job.id });
            await refresh();
          }, queueStatus);
          work.append(item);
        }
        work.parentElement.hidden = !jobs.length;
      }
      for (const [id, { draw }] of previews) {
        if (JSON.stringify(before.get(id)) !== JSON.stringify(reviewRows.get(id))) draw();
      }
    }
    refreshers.push(refresh);
    if (kind === 'bi') openBiReview = async (id, opener, signal, scope, focus) => {
      await refresh();
      if (signal.aborted) return;
      if (!reviewRows.has(id)) throw new LocalizedError(message('review.could-not-open-this-review-item-refresh'));
      const tab = openReview(id, opener, message('review.submitted-draft'), scope);
      if (tab && focus === 'approve') focusApprove(tab);
      return tab;
    };

    // 「開啟審核並核准」 opens the review at its 核准 button, once the card decisions have loaded and it can be used
    // (field test of Knowledge-Base 1.2.17: the button stayed out of sight at the bottom).
    function focusApprove(tab) {
      const deadline = Date.now() + 15_000;
      const step = () => {
        if (tab.signal.aborted || Date.now() > deadline) return;
        // Only this review's own button: another review tab may have one too (Gemini review of KB 1.2.19).
        const approve = [...tab.body.querySelectorAll('[data-review-approve]')].find(button => !button.disabled && button.checkVisibility());
        if (approve) {
          approve.scrollIntoView({ block: 'center' });
          approve.focus();
          return;
        }
        setTimeout(step, 200);
      };
      step();
    }

    button(schemaOptions, message('review.install-schema-and-create-a-draft-template'), async () => {
      const names = fields ? fields.value.split(',').map((value) => value.trim()).filter(Boolean) : [];
      const schema = await submit({ action: 'schema', vault: vault.value, schema: 'local-' + kind, version: version.value, fields: names });
      setBase(await submit({ action: 'base', vault: vault.value }));
      const text = sourceOriginal ?? '';
      candidate.value = JSON.stringify({
        vault: { id: vault.value, title: vault.value, kind },
        schema: schema.sha256,
        sources: [{ id: 'source', ref: sourceRef ?? '來源.txt', original: text, markdown: text }],
        cards: kind === 'bi' ? [{ id: 'card', type: 'record', key: 'card', title: '', version: '1',
          fields: Object.fromEntries(names.map((name) => [name, text])) }] : [],
        relationships: [],
        evidence: kind === 'bi' ? names.map((field) => ({ sourceId: 'source', cardId: 'card', field, start: 0, end: text.length }))
          : [{ sourceId: 'source', start: 0, end: text.length }],
      }, null, 2);
    });
    button(panel, message('review.load-existing-knowledge-base'), async () => {
      setBase(await submit({ action: 'base', vault: vault.value }));
      version.value = base.schema.version;
      if (fields) fields.value = base.schema.document.fields.join(', ');
      setText(status, message('review.knowledge-base-loaded'));
    });
    function showSourcePreview(opener) {
      const { body } = openPreview(`build-source-${kind}`, message('review.source-text'), opener);
      if (!body.contains(sourceContent)) body.append(sourceContent);
    }
    const showSource = button(panel, message('review.view-source-text'), () => showSourcePreview(showSource));
    showSource.hidden = true;
    const loadSource = button(panel, message('review.load-source-into-draft'), async () => {
      const file = source.files[0];
      if (file?.size > 1024 * 1024) throw new LocalizedError(message('review.choose-a-text-file-up-to-1'));
      sourceOriginal = file ? new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer()) : pasted.value;
      sourceText.value = sourceOriginal;
      sourceRef = file?.name ?? 'pasted.md';
      if (!sourceText.value.trim()) throw new LocalizedError(message('review.choose-a-file-or-paste-source-text'));
      showSource.hidden = false;
      if (loadSource.getClientRects().length) showSourcePreview(loadSource);
    });
    button(panel, message('review.submit-for-review'), async () => {
      if (!base || baseVaultId !== vault.value) throw new LocalizedError(message('review.load-a-knowledge-base-first-or-create'));
      const metadata = base.vault ?? { id: vault.value, title: vault.value, kind };
      const id = crypto.randomUUID();
      if (kind === 'wiki') {
        if (metadata.kind !== 'wiki') throw new LocalizedError(message('review.select-an-article-knowledge-base'));
        const text = sourceOriginal ?? '';
        if (!text.trim() || text.length > 4000) throw new LocalizedError(message('review.load-an-article-draft-up-to-4'));
        await submit({ action: 'stage', id, draft: { vault: metadata, schema: base.schema.sha256,
          sources: [{ id: 'source', ref: sourceRef, original: text, markdown: text }], cards: [], relationships: [],
          evidence: [{ sourceId: 'source', start: 0, end: text.length }] } });
      } else {
        if (metadata.kind !== 'bi') throw new LocalizedError(message('review.select-a-card-knowledge-base'));
        const draft = { vault: metadata, parent: base.parent, schema: base.schema.sha256, allowModel: base.allowModel,
          addCards: [], updateCards: [], removeCards: [], sources: [], evidence: [], relationships: [] };
        const sourceId = crypto.randomUUID();
        for (const { existing, operation, title, entries } of cardForms) {
          if (operation.value === 'keep') continue;
          if (operation.value === 'remove') { draft.removeCards.push(existing.id); continue; }
          if (!title.value.trim()) throw new LocalizedError(message('review.enter-a-card-title'));
          const cardId = existing?.id ?? crypto.randomUUID();
          const card = { id: cardId, type: existing?.type ?? 'record', key: existing?.key ?? cardId,
            title: title.value.trim(), version: existing?.version ?? '1', fields: {} };
          for (const { field, value, quote } of entries) {
            const position = sourceText.value.indexOf(quote.value);
            const start = position < 0 ? -1 : originalOffset(position);
            const end = position < 0 ? -1 : originalOffset(position + quote.value.length);
            if (!value.value.trim() || !quote.value.trim() || end - start > 4000 || start < 0) {
              throw new LocalizedError(message('review.field-requires-a-value-and-a-quote', { field }));
            }
            Object.defineProperty(card.fields, field, { value: value.value, enumerable: true });
            draft.evidence.push({ sourceId, cardId, field, start, end });
          }
          (existing ? draft.updateCards : draft.addCards).push(card);
        }
        if (!draft.evidence.length && !draft.removeCards.length) throw new LocalizedError(message('review.change-at-least-one-card'));
        if (draft.evidence.length) {
          draft.sources.push({ id: sourceId, ref: sourceRef, sha256: await uploadSource() });
        }
        await submit({ action: 'stage-change', id, draft });
      }
      await submitted(id);
    });
    function originalOffset(previewOffset) {
      let offset = previewOffset;
      for (let index = 0; index < offset; index++) {
        if (sourceOriginal[index] === '\r' && sourceOriginal[index + 1] === '\n') offset++;
      }
      return offset;
    }

    async function uploadSource() {
      const bytes = new TextEncoder().encode(sourceOriginal);
      const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
        (byte) => byte.toString(16).padStart(2, '0')).join('');
      await request('/api/knowledge/review-sources', { bytes, sha256 });
      return sha256;
    }
    if (kind === 'bi') {
      const note = element('p', message('review.generating-a-proposal-sends-the-source-text'));
      note.id = 'bi-proposal-note';
      panel.append(note);
      const control = button(panel, message('review.generate-model-proposal'), async () => {
        if (!base?.vault || base.vault.id !== vault.value) throw new LocalizedError(message('review.load-a-published-card-knowledge-base-first'));
        if (!sourceText.value.trim() || new TextEncoder().encode(sourceOriginal).length > 24_000) {
          throw new LocalizedError(message('review.load-a-source-up-to-24-000'));
        }
        const result = await submit({ action: 'propose', id: crypto.randomUUID(), vault: vault.value,
          parent: base.parent, schema: base.schema.sha256, ref: sourceRef, sha256: await uploadSource() });
        if (result.rejected) throw new LocalizedError(message('review.could-not-verify-the-proposals-quotes-check', { fields: result.rejected.join(', ') }));
        await submitted(result.id);
        setText(status, message('review.proposal-submitted-for-human-review'));
        if (control.getClientRects().length) openReview(result.id, control, message('review.model-proposal'));
      });
      control.setAttribute('aria-describedby', note.id);
    }
    button(candidate.parentElement.parentElement, message('review.submit-json-for-review'), async () => {
      const draft = JSON.parse(candidate.value);
      if (draft.vault.kind !== kind) throw new LocalizedError(message('review.the-draft-type-doesnt-match-submit-it'));
      const id = crypto.randomUUID();
      await submit({ action: 'parent' in draft ? 'stage-change' : 'stage', id, draft });
      await submitted(id);
    });
    let submittedId;
    const openSubmitted = button(panel, message('review.view-submitted-draft'), () => openReview(submittedId, openSubmitted, message('review.submitted-draft')));
    openSubmitted.hidden = true;
    panel.append(status);
    async function submitted(id) {
      setText(status, message('review.submitted-for-review'));
      await refresh();
      submittedId = id;
      openSubmitted.hidden = !reviewRows.has(id);
    }
    panel.addEventListener('toggle', () => {
      if (panel.open) refresh().catch(() => { setText(status, message('review.could-not-load-the-list-close-and')); });
    });
  }
  async function refreshQueue() {
    setText(queueStatus, message('review.loading-review-list'));
    try {
      await Promise.all(refreshers.map((refresh) => refresh()));
      queueStatus.textContent = '';
    } catch { setText(queueStatus, message('review.could-not-load-the-review-list-refresh')); }
  }
  async function refreshBusinessCards() {
    if (document.getElementById('review-business-pending').parentElement.hidden) return;
    const { reviews } = await request('/api/business-cards/reviews');
    const lists = { pending: [], history: [] };
    for (const review of reviews) {
      const row = element('li');
      row.dataset.businessCardProposal = review.id;
      const comparison = element('details');
      const names = review.changes.map(change => {
        const person = change.after ?? change.before;
        return person?.name || person?.romanised_name || person?.email || change.id;
      });
      const summary = element('summary');
      const identity = element('span', names.join(', '));
      identity.dataset.uiContent = '';
      summary.append(identity, ' · ', element('span', statuses[review.status]));
      comparison.append(summary);
      for (const { before, after } of review.changes) {
        const differences = element('ul');
        for (const field of new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])) {
          if (before?.[field] === after?.[field]) continue;
          const entry = element('li', [field, before?.[field] || '—', '→', after?.[field] || '—'].join(' '));
          entry.dataset.uiContent = '';
          differences.append(entry);
        }
        comparison.append(differences);
      }
      if (review.status === 'pending') {
        for (const [action, title] of [['approve', message('review.business-approve')], ['reject', message('review.business-reject')]]) {
          const decide = element('button', title);
          decide.type = 'button';
          decide.dataset.businessCardAction = action;
          decide.addEventListener('click', async () => {
            for (const button of comparison.querySelectorAll('button')) button.disabled = true;
            try {
              await request('/api/business-cards/reviews', { data: { action, id: review.id } });
              await refreshBusinessCards();
            } catch (error) {
              setText(queueStatus, errorText(error));
              for (const button of comparison.querySelectorAll('button')) button.disabled = false;
            }
          });
          comparison.append(decide);
        }
      }
      row.append(comparison);
      lists[review.status === 'pending' ? 'pending' : 'history'].push(row);
    }
    for (const [key, rows] of Object.entries(lists)) {
      document.getElementById('review-business-' + key).replaceChildren(
        ...rows.length ? rows : [element('li', message('review.business-empty'))]);
    }
  }
  document.getElementById('review-refresh').addEventListener('click', () => void refreshQueue());
  return { refreshReviews: refreshQueue, openBiReview };
}
