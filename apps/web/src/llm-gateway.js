// Settings > LLM Provider > Built-in LLM gateway: status, sign-in expiry, LAN access and the actions the adapter exposes
// at /api/settings/llm-gateway. The key is copied on the server to this computer's clipboard and never reaches the page.
import { errorText, request } from './api.js';
import { joinText, message, setText } from './i18n.js';

const route = '/api/settings/llm-gateway';
const refreshMessages = {
  renewed: message('llmGateway.refresh-ok'), unchanged: message('llmGateway.refresh-ok'), not_due: message('llmGateway.refresh-ok'),
  no_kerberos_ticket: message('llmGateway.refresh-no-ticket'), kerberos_rejected: message('llmGateway.refresh-rejected'),
  'blocked-by-security-software': message('llmGateway.refresh-security-blocked'),
  sign_in_tls_failed: message('llmGateway.refresh-tls-failed'),
  sign_in_https_required: message('llmGateway.refresh-https-required'),
  sign_in_proxy_failed: message('llmGateway.refresh-proxy-failed'),
  redirect_blocked: message('llmGateway.refresh-redirect-blocked'),
  negotiate_not_offered: message('llmGateway.refresh-negotiate-not-offered'),
  no_upstream: message('llmGateway.refresh-no-upstream'),
};
const stateMessages = (port) => ({
  serving: message('llmGateway.state-serving', { port }), starting: message('llmGateway.state-starting', { port }),
  stopped: message('llmGateway.state-stopped', { port }), 'not-ours': message('llmGateway.state-not-ours', { port }),
  absent: message('llmGateway.state-absent'),
});
const issueMessages = {
  'config-invalid': message('llmGateway.issue-config-invalid'), 'models-invalid': message('llmGateway.issue-models-invalid'),
  'upstream-missing': message('llmGateway.issue-upstream-missing'), 'token-missing': message('llmGateway.issue-token-missing'),
  'token-expired': message('llmGateway.issue-token-expired'), 'not-running': message('llmGateway.issue-not-running'),
};
const crashMessages = {
  'address-in-use': message('llmGateway.crash-address-in-use'), 'runtime-patch': message('llmGateway.crash-runtime-patch'),
  'runtime-import': message('llmGateway.crash-runtime-import'), 'invalid-yaml': message('llmGateway.crash-invalid-yaml'),
  'output-encoding': message('llmGateway.crash-output-encoding'), 'runtime-launch': message('llmGateway.crash-runtime-launch'),
  'startup-error': message('llmGateway.crash-startup-error'), 'unexpected-exit': message('llmGateway.crash-unexpected-exit'),
};
const recoveryLabels = { 'configure-upstream': message('llmGateway.configure-upstream'),
  'sign-in': message('llmGateway.sign-in'), restart: message('llmGateway.restart') };
const recoveryMessages = { 'sign-in': message('llmGateway.auto-sign-in-failed'), configuration: message('llmGateway.auto-config-failed'),
  start: message('llmGateway.auto-start-failed') };
const recoveryText = view => view?.recovery?.state === 'restarting' ? message('llmGateway.auto-restarting')
  : view?.recovery?.state === 'backoff' ? recoveryMessages[view.recovery.reason] : undefined;

export const gatewayNeedsSignIn = view => Boolean(view?.managed && ['token-missing', 'token-expired'].includes(view.issue?.code));

export function gatewayIssueText(view) {
  const { issue, port } = view;
  if (!issue) return stateMessages(port)[view.state];
  if (gatewayNeedsSignIn(view) && view.refreshError && refreshMessages[view.refreshError]) {
    return refreshMessages[view.refreshError];
  }
  if (issue.code === 'config-invalid' && issue.line && issue.column) return message('llmGateway.issue-config-location', issue);
  if (issue.code === 'crashed') return joinText([message('llmGateway.issue-crashed'),
    crashMessages[issue.summary] ?? crashMessages['unexpected-exit']], ' ');
  if (issue.code === 'port-in-use') return message('llmGateway.issue-port-in-use', { port });
  return issueMessages[issue.code];
}

export function bindLlmGateway(openUpstream, updateModels, showCompanySignIn) {
  const find = (id) => document.getElementById(id);
  const card = find('llm-gateway-card');
  const state = find('llm-gateway-state');
  const token = find('llm-gateway-token');
  const lan = find('llm-gateway-lan');
  const firewall = find('llm-gateway-firewall');
  const removeFirewall = find('llm-gateway-firewall-remove');
  const note = find('llm-gateway-message');
  const upstream = find('llm-gateway-upstream');
  const credentials = find('model-credentials');
  const toggle = find('llm-gateway-lan-toggle');
  const useForOep = find('llm-gateway-use');
  const signInNotices = ['chat', 'settings'].map(location => {
    const notice = find(location + '-gateway-sign-in');
    return { location, notice, text: notice.querySelector('p'), button: notice.querySelector('button') };
  });
  const buttons = {
    install: find('llm-gateway-install'), start: find('llm-gateway-start'), stop: find('llm-gateway-stop'), test: find('llm-gateway-test'),
    refresh: find('llm-gateway-refresh'), 'copy-key': find('llm-gateway-copy-key'),
  };
  let view;
  let busy = false;
  let poll;
  let pollState;
  let pollAttempts = 0;
  let pollFastUntil = Date.now() + 90_000;
  let signInNote;
  let startingAfterSignIn = false;
  let applying = false;
  let editingUpstream = false;

  const recovery = () => {
    if (!view?.managed) return;
    const code = view.issue?.code ?? ((view.active || view.pending) && view.state === 'stopped' ? !view.configured ? 'upstream-missing'
      : view.tokenExpired ? 'token-expired' : !view.tokenPresent ? 'token-missing' : 'not-running' : undefined);
    if (!code) return;
    const action = ['config-invalid', 'models-invalid', 'upstream-missing'].includes(code) ? 'configure-upstream'
      : ['token-missing', 'token-expired'].includes(code) ? 'sign-in' : 'restart';
    return { action, text: gatewayIssueText({ ...view, issue: view.issue ?? { code } }) };
  };

  function update() {
    const installed = Boolean(view?.installed);
    const managed = installed && view.managed;
    buttons.install.hidden = installed || !view?.installAvailable;
    const needed = recovery();
    showCompanySignIn(Boolean(managed && (view.active || view.pending) && needed?.action === 'sign-in'));
    buttons.start.hidden = !managed || !view.configured || view.state !== 'stopped' || needed;
    buttons.stop.hidden = !view?.ours;
    buttons.test.hidden = !view || view.state === 'absent';
    useForOep.hidden = !managed || view.active || !view.configured || view.state !== 'serving';
    buttons.refresh.hidden = !managed || !view.upstreamConfigured || needed;
    buttons['copy-key'].hidden = !view?.allowLan;
    toggle.closest('label').hidden = !managed;
    upstream.hidden = !managed || (needed ? needed.action !== 'configure-upstream' || !editingUpstream : view.configured);
    removeFirewall.hidden = !managed || view.allowLan || !['present', 'disabled'].includes(view.firewallRule);
    for (const button of [...Object.values(buttons), toggle, removeFirewall, ...upstream.elements]) button.disabled = busy;
    token.hidden = !installed || needed;
    credentials.hidden = Boolean(view?.active || view?.pending);
    const securityBlock = view?.refreshError === 'blocked-by-security-software' ? refreshMessages[view.refreshError] : undefined;
    for (const { location, notice, text, button } of signInNotices) {
      if (location === 'chat' && !view?.active && !view?.pending) { notice.hidden = true; continue; }
      const automatic = view?.recovery?.state === 'backoff' && needed?.text === refreshMessages.no_kerberos_ticket ? undefined : recoveryText(view);
      notice.hidden = !needed && !automatic && !signInNote && !securityBlock && !(view?.state === 'starting' && (view.active || view.pending));
      setText(text, signInNote && needed && !busy && needed.text !== signInNote ? joinText([needed.text, signInNote], ' ')
        : signInNote ?? securityBlock ?? automatic ?? needed?.text ?? (view?.state === 'starting' ? gatewayIssueText(view) : ''));
      if (needed) setText(button, recoveryLabels[needed.action]);
      button.hidden = !needed;
      button.disabled = busy;
    }
  }

  function render(next) {
    if (next?.issue && view?.state === 'serving') signInNote = undefined;
    view = next;
    card.hidden = !next?.available;
    if (!next?.available) return;
    const states = stateMessages(next.port);
    setText(state, recoveryText(next) ?? states[next.state] ?? states.absent);
    lan.hidden = !next.installed;
    firewall.hidden = !next.installed || next.firewallRule === 'unknown';
    if (next.installed) {
      setText(token, next.tokenExpired ? message('llmGateway.token-expired') : next.tokenDays !== null
        ? message('llmGateway.token-days', { days: next.tokenDays }) : next.tokenPresent ? message('llmGateway.token-present')
          : message('llmGateway.token-missing'));
      setText(lan, (next.allowLan ? message('llmGateway.lan-on') : message('llmGateway.lan-off')));
      setText(firewall, next.firewallRule === 'present' ? next.allowLan ? message('llmGateway.firewall-present')
        : message('llmGateway.firewall-still-open') : message('llmGateway.firewall-absent'));
      toggle.checked = next.allowLan;
    }
    clearTimeout(poll);
    const signInFinished = startingAfterSignIn && next.state !== 'starting';
    if (signInFinished) {
      startingAfterSignIn = false;
      signInNote = next.state === 'serving' ? message('llmGateway.signed-in') : next.configured
        ? message('llmGateway.sign-in-start-failed') : message('llmGateway.refresh-no-upstream');
    }
    schedulePoll();
    update();
  }

  function schedulePoll() {
    clearTimeout(poll);
    if (!view || !(view.active || view.pending || view.state === 'starting' && !card.closest('[hidden]'))) return;
    const healthy = view.state === 'serving' && !view.issue && !view.pending && view.model?.aliases.some(model => model.healthy);
    const status = healthy ? 'ready' : view.issue?.code ?? view.state;
    if (status !== pollState) pollAttempts = 0;
    pollState = status;
    const connecting = view.state === 'starting' || view.state === 'serving' ||
      view.pending && !['token-missing', 'token-expired'].includes(view.issue?.code);
    const limit = connecting && Date.now() < pollFastUntil ? 8_000 : 120_000;
    const delay = healthy ? 16_000 : Math.min(limit, 2_000 * 2 ** Math.min(pollAttempts++, 6));
    poll = setTimeout(() => void load(Boolean(view.active || view.pending)), delay);
  }

  async function refreshReady() {
    if (applying) return;
    applying = true;
    try {
      const result = await request('/api/settings/model/gateway/detect', { data: { builtin: true } });
      if (result.state === 'connected') {
        updateModels(result.model);
        render({ ...view, active: true, pending: false, needsReconnect: false, model: result.model });
      }
    } catch { /* Active work or a failed probe leaves the selection pending for the next check. */ }
    finally { applying = false; }
  }

  async function load(observed = false) {
    try {
      const next = await request(observed ? route + '/observed' : route);
      if (!busy) {
        if (next.model && !applying) updateModels(next.model);
        render(next);
      } else if (observed) schedulePoll();
    } catch { if (!view) render(undefined); else if (observed) schedulePoll(); }
  }

  async function act(action, data = {}, done) {
    if (busy) return;
    busy = true;
    if (action === 'stop') signInNote = undefined;
    setText(note, '');
    update();
    try {
      const result = await request(route + '/' + action, { data });
      if (done) done(result);
      render({ ...view, available: true, ...(result.status ?? result) });
      if (['restart', 'test'].includes(action) && view.active && view.state === 'serving') queueMicrotask(() => void load());
    } catch (error) {
      setText(note, errorText(error));
    } finally {
      busy = false;
      update();
    }
  }

  async function signIn() {
    if (busy) return;
    busy = true;
    pollAttempts = 0;
    pollFastUntil = Date.now() + 90_000;
    signInNote = message('llmGateway.signing-in');
    update();
    try {
      const result = await request(route + '/refresh', { data: {} });
      if (result.renewed) startingAfterSignIn = true;
      else if (result.status.tokenPresent && !result.status.tokenExpired) signInNote = message('llmGateway.sign-in-start-failed');
      else signInNote = refreshMessages[result.code] ?? message('llmGateway.refresh-failed');
      render({ ...view, available: true, ...result.status });
    } catch (error) { signInNote = errorText(error); }
    finally {
      busy = false;
      update();
      if ((view?.active || view?.pending) && view.state === 'serving' && !view.issue) void refreshReady();
    }
    return { status: view, text: signInNote };
  }

  for (const { button } of signInNotices) button.addEventListener('click', () => {
    const action = recovery()?.action;
    signInNote = undefined;
    if (action === 'configure-upstream') {
      editingUpstream = true;
      update();
      openUpstream();
    } else if (action === 'sign-in') void signIn();
    else if (action === 'restart') void act('restart');
  });

  buttons.start.addEventListener('click', () => void act('start'));
  buttons.install.addEventListener('click', () => void act('install'));
  buttons.stop.addEventListener('click', () => void act('stop'));
  buttons.test.addEventListener('click', () => void act('test', {}, (result) =>
    setText(note, result.passed ? message('llmGateway.test-passed') : result.status?.issue ? '' : message('llmGateway.test-failed'))));
  buttons.refresh.addEventListener('click', () => void act('refresh', {}, (result) =>
    setText(note, refreshMessages[result.code] ?? message('llmGateway.refresh-failed'))));
  buttons['copy-key'].addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    update();
    try {
      await request(route + '/copy-key', { data: {} });
      setText(note, message('llmGateway.copied'));
    } catch (error) { setText(note, errorText(error)); }
    finally {
      busy = false;
      update();
    }
  });
  toggle.addEventListener('change', () => {
    const on = toggle.checked;
    toggle.checked = !on;
    void changeLan(on);
  });
  removeFirewall.addEventListener('click', () => void changeLan(false));
  function changeLan(on) {
    return act('lan', { on }, ({ outcome }) => {
      if (outcome === 'ok') return;
      setText(note, !on ? message('llmGateway.lan-off-failed') : outcome === 'declined'
        ? message('llmGateway.lan-declined') : message('llmGateway.lan-failed'));
    });
  }
  upstream.addEventListener('submit', (event) => {
    event.preventDefault();
    signInNote = undefined;
    void act('upstream', { url: find('llm-gateway-upstream-url').value.trim(), models: find('llm-gateway-upstream-models').value });
  });
  return { load, signIn };
}
