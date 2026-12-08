import { request, errorText } from './api.js';
import { message, setText } from './i18n.js';

const pending = new Set(['review_required', 'review_opened']);
const titles = {
  project: message('chatProposal.project'), skill: message('chatProposal.skill'), application: message('chatProposal.application'),
  workflow: message('chatProposal.workflow'), knowledge: message('chatProposal.knowledge'), mcp: message('chatProposal.mcp'),
  'builder-workflow': message('chatProposal.builder-workflow'), 'builder-skill': message('chatProposal.builder-skill'),
  'builder-skill-revision': message('chatProposal.builder-skill-revision'),
  'builder-application': message('chatProposal.builder-application'),
  secret: message('secretEntry.card'), 'office-operation': message('hostGrants.office-review'),
};
// A secret card ends as saved, cancelled or ended; the Gateway key and tool server credentials apply after a restart.
const secretStates = {
  applied: message('secretEntry.saved'), owner_cancelled: message('secretEntry.cancelled'), failed: message('secretEntry.failed'),
  outcome_unknown: message('secretEntry.failed'),
};
const restartAfterSave = new Set(['gateway-key', 'mcp-credential']);
/** The destination of a secret card in plain words. */
export function secretDestination(destination) {
  if (destination?.kind === 'mcp') return message('secretEntry.destination-mcp', { server: destination.server, field: destination.field });
  if (destination?.kind === 'project-env') {
    return message('secretEntry.destination-project', { project: destination.project, name: destination.name });
  }
  return message('secretEntry.destination-gateway');
}
const secretRows = offer => [[message('secretEntry.label'), offer.secret.label], [message('secretEntry.reason'), offer.secret.reason],
  [message('secretEntry.destination'), secretDestination(offer.secret.destination)]];
const states = {
  review_required: message('chatProposal.review_required'), review_opened: message('chatProposal.review_opened'),
  applying: message('chatProposal.applying'), applied: message('chatProposal.applied'),
  failed: message('chatProposal.failed'), owner_cancelled: message('chatProposal.owner_cancelled'),
  outcome_unknown: message('chatProposal.outcome_unknown'),
  workflow_imported_pending_approval: message('chatProposal.workflow_imported_pending_approval'),
  mcp_saved_disabled: message('chatProposal.mcp_saved_disabled'),
};
const imports = {
  skill: ['/api/capabilities/skills/', 'skills'],
  workflow: ['/api/capabilities/workflows/import', 'workflows'],
  knowledge: ['/api/capabilities/knowledge/portable', 'knowledge'],
};

export function bindChatProposals(forms) {
  const find = id => document.getElementById(id);
  const dialog = find('chat-proposal-review');
  const confirm = find('chat-proposal-confirm');
  const cancel = find('chat-proposal-cancel');
  const status = find('chat-proposal-status');
  const summary = find('chat-proposal-summary');
  const send = (id, action, continuation) => request('/api/chat-proposals/' + id + '/' + action,
    { data: continuation ? { continuation } : {} });
  let review;
  let opener;
  let advance;
  let handedOff;

  dialog.addEventListener('cancel', event => { if (confirm.disabled) event.preventDefault(); });
  cancel.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    if (!handedOff && review) void send(review.requestId, 'decline', review.continuation).catch(() => {});
    review = undefined;
    if (opener?.isConnected) opener.focus();
  });
  confirm.addEventListener('click', async event => {
    if (!event.isTrusted || confirm.disabled || !review) return;
    confirm.disabled = cancel.disabled = true;
    setText(status, message('ui.loading'));
    try { await advance(); }
    catch (error) { setText(status, errorText(error)); }
    finally { confirm.disabled = cancel.disabled = false; }
  });

  function prompt(offer, label, action, trigger) {
    review = offer;
    opener = trigger;
    advance = action;
    handedOff = false;
    setText(find('chat-proposal-title'), titles[offer.action]);
    setText(find('chat-proposal-source'), offer.label);
    const extract = offer.prefill.summary;
    const localSummary = offer.action === 'mcp' ? undefined : extract;
    summary.hidden = !localSummary && !offer.prefill.digest;
    summary.textContent = [offer.prefill.digest, localSummary && JSON.stringify(localSummary, null, 2)].filter(Boolean).join('\n');
    setText(confirm, label);
    setText(status, '');
    if (!dialog.open) dialog.showModal();
  }

  // `fetched` is set after the owner's one click downloaded the item; the import then follows without a second click.
  async function open(offer, trigger, fetched = false) {
    const { prefill, action, continuation, requestId, hasArtifact } = offer;
    const decline = (token = continuation) => send(requestId, 'decline', token).catch(() => {});
    if (prefill.download && !hasArtifact) {
      prompt(offer, message('chatProposal.fetch'), async () => {
        const staged = await send(requestId, 'fetch', continuation);
        if (staged.action === 'application' || staged.action === 'mcp') {
          handedOff = true;
          review = undefined;
          dialog.close();
        }
        await open(staged, trigger, true);
      }, trigger);
      return;
    }
    if (prefill.market) { forms.market(prefill.market, continuation, trigger, decline); return; }
    if (action === 'project') { await forms.project(trigger, { ...offer, decline }); return; }
    // An Application the built-in agent built opens the same install consent dialog with its packed build.
    if (action === 'application' || action === 'builder-application') {
      forms.application(await send(requestId, 'application', continuation), continuation, decline);
      return;
    }
    // Other builder drafts open their existing review screen: Workflow panel, Skill revision panel or Skill review.
    if (action.startsWith('builder-')) { await forms.builder({ ...offer, decline }, trigger); return; }
    // A secret card opens the masked dialog. The value goes straight to the adapter; the card never holds it.
    if (action === 'secret') {
      forms.secret({ title: titles.secret, rows: secretRows(offer), opener: trigger, cancel: () => decline(),
        save: value => request('/api/chat-proposals/' + requestId + '/secret', { data: { continuation, value } }) });
      return;
    }
    if (action === 'office-operation') {
      prompt(offer, message('hostGrants.office-confirm'), async () => {
        const receipt = await request('/api/office/apply', { data: {}, proposal: continuation });
        handedOff = true;
        setText(status, message('hostGrants.saved'));
        summary.textContent = JSON.stringify(receipt, null, 2);
        advance = () => dialog.close();
        setText(confirm, message('ui.close-details'));
      }, trigger);
      return;
    }
    if (action === 'mcp') { forms.mcp({ ...offer, decline }, trigger); return; }
    if (action === 'knowledge' && prefill.url) { await forms.git({ ...offer, decline }); return; }
    const [route, section] = imports[action];
    const install = async () => {
      const target = action === 'skill' ? route + (prefill.folder ? 'folder' : 'zip') : route;
      await request(target, { data: prefill.folder ? { folder: prefill.folder } : {}, proposal: continuation });
      handedOff = true;
      dialog.close();
      forms.open(section);
    };
    if (fetched) {
      review = offer;
      await install();
      return;
    }
    prompt(offer, message('chatProposal.import'), install, trigger);
  }

  return function cards(offers, previous) {
    return (offers ?? []).map(offer => {
      const card = previous.get(offer.requestId) ?? document.createElement('article');
      if (card.dataset.state === offer.state) return card;
      card.dataset.proposal = offer.requestId;
      card.dataset.state = offer.state;
      card.className = 'event-card';
      const title = document.createElement('strong');
      const detail = document.createElement('p');
      setText(title, titles[offer.action]);
      const secret = offer.action === 'secret';
      setText(detail, secret && secretStates[offer.state] ? secretStates[offer.state] : states[offer.state]);
      card.replaceChildren(title, detail);
      if (secret && offer.secret) {
        const facts = document.createElement('dl');
        facts.className = 'secret-card';
        for (const [label, value] of secretRows(offer)) {
          const term = document.createElement('dt');
          const description = document.createElement('dd');
          // The label, reason and names come from the agent and the owner's data, not from the catalogs.
          description.setAttribute('data-ui-content', '');
          setText(term, label);
          setText(description, value);
          facts.append(term, description);
        }
        card.insertBefore(facts, detail);
      }
      if (secret && offer.state === 'applied' && restartAfterSave.has(offer.sourceType)) {
        const restart = document.createElement('p');
        setText(restart, message('secretEntry.restart'));
        card.append(restart);
      }
      if (pending.has(offer.state)) {
        const view = document.createElement('button');
        view.type = 'button';
        view.dataset.proposalOpen = offer.requestId;
        setText(view, secret ? message('secretEntry.enter') : message('chatProposal.review'));
        view.addEventListener('click', async event => {
          if (!event.isTrusted || view.disabled) return;
          view.disabled = true;
          try { await open(await send(offer.requestId, 'review'), view); }
          catch (error) { setText(detail, errorText(error)); }
          finally { view.disabled = false; }
        });
        card.append(view);
      }
      return card;
    });
  };
}
