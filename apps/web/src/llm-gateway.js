// Settings > LLM Provider > Built-in LLM gateway: status, sign-in expiry, LAN access and the actions the adapter exposes
// at /api/settings/llm-gateway. The key is copied on the server to this computer's clipboard and never reaches the page.
import { errorText, request } from './api.js';
import { message, setText } from './i18n.js';

const route = '/api/settings/llm-gateway';
const refreshMessages = {
  renewed: message('llmGateway.refresh-ok'), unchanged: message('llmGateway.refresh-ok'), not_due: message('llmGateway.refresh-ok'),
  no_kerberos_ticket: message('llmGateway.refresh-no-ticket'), kerberos_rejected: message('llmGateway.refresh-rejected'),
  no_upstream: message('llmGateway.refresh-no-upstream'),
};
const stateMessages = (port) => ({
  serving: message('llmGateway.state-serving', { port }), starting: message('llmGateway.state-starting', { port }),
  stopped: message('llmGateway.state-stopped', { port }), 'not-ours': message('llmGateway.state-not-ours', { port }),
  absent: message('llmGateway.state-absent'),
});

export function bindLlmGateway(openUpstream, recheckModels) {
  const find = (id) => document.getElementById(id);
  const card = find('llm-gateway-card');
  const state = find('llm-gateway-state');
  const token = find('llm-gateway-token');
  const lan = find('llm-gateway-lan');
  const firewall = find('llm-gateway-firewall');
  const note = find('llm-gateway-message');
  const upstream = find('llm-gateway-upstream');
  const toggle = find('llm-gateway-lan-toggle');
  const useForOep = find('llm-gateway-use');
  const signInNotices = ['chat', 'settings'].map(location => {
    const notice = find(location + '-gateway-sign-in');
    return { notice, text: notice.querySelector('p'), button: notice.querySelector('button') };
  });
  const buttons = {
    install: find('llm-gateway-install'), start: find('llm-gateway-start'), stop: find('llm-gateway-stop'), test: find('llm-gateway-test'),
    refresh: find('llm-gateway-refresh'), 'copy-key': find('llm-gateway-copy-key'),
  };
  let view;
  let busy = false;
  let poll;
  let signInNote;
  let startingAfterSignIn = false;

  const needsSignIn = () => view?.active && view.managed && view.state === 'stopped' && (!view.tokenPresent || view.tokenExpired);

  function update() {
    const installed = Boolean(view?.installed);
    const managed = installed && view.managed;
    buttons.install.hidden = installed || !view?.installAvailable;
    const needed = needsSignIn();
    buttons.start.hidden = !managed || view.state !== 'stopped' || needed;
    buttons.stop.hidden = !view?.ours;
    buttons.test.hidden = !view || view.state === 'absent';
    useForOep.hidden = !managed || view.active || !view.configured || view.state !== 'serving';
    buttons.refresh.hidden = !managed || !view.configured || needed;
    buttons['copy-key'].hidden = !installed;
    toggle.closest('label').hidden = !managed;
    upstream.hidden = !managed || view.configured;
    for (const button of [...Object.values(buttons), toggle, ...upstream.elements]) button.disabled = busy;
    token.hidden = !installed || needed;
    for (const { notice, text, button } of signInNotices) {
      notice.hidden = !needed && !signInNote;
      setText(text, signInNote ?? (needed ? message('llmGateway.needs-sign-in') : ''));
      button.hidden = !needed;
      button.disabled = busy;
    }
  }

  function render(next) {
    const wasStarting = view?.state === 'starting';
    view = next;
    card.hidden = !next?.available;
    if (!next?.available) return;
    const states = stateMessages(next.port);
    setText(state, states[next.state] ?? states.absent);
    lan.hidden = !next.installed;
    firewall.hidden = !next.installed || next.firewallRule === 'unknown';
    if (next.installed) {
      setText(token, next.tokenExpired ? message('llmGateway.token-expired') : next.tokenDays !== null
        ? message('llmGateway.token-days', { days: next.tokenDays }) : message('llmGateway.token-missing'));
      setText(lan, (next.allowLan ? message('llmGateway.lan-on') : message('llmGateway.lan-off')));
      setText(firewall, (next.firewallRule === 'present' ? message('llmGateway.firewall-present') : message('llmGateway.firewall-absent')));
      toggle.checked = next.allowLan;
    }
    clearTimeout(poll);
    const signInFinished = startingAfterSignIn && next.state !== 'starting';
    if (signInFinished) {
      startingAfterSignIn = false;
      signInNote = next.state === 'serving' ? message('llmGateway.signed-in') : message('llmGateway.sign-in-start-failed');
    }
    if (next.state === 'serving' && (signInFinished || next.active && wasStarting)) void recheckModels();
    if (next.state === 'starting' && (next.active || !card.closest('[hidden]'))) poll = setTimeout(() => void load(), 2000);
    update();
  }

  async function load() {
    try {
      const next = await request(route);
      if (!busy) render(next);
    } catch { if (!view) render(undefined); }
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
    signInNote = message('llmGateway.signing-in');
    update();
    try {
      const result = await request(route + '/refresh', { data: {} });
      if (result.renewed) startingAfterSignIn = true;
      else if (result.status.tokenPresent && !result.status.tokenExpired) signInNote = message('llmGateway.sign-in-start-failed');
      else signInNote = refreshMessages[result.code] ?? message('llmGateway.refresh-failed');
      render({ ...view, available: true, ...result.status });
      if (result.code === 'no_upstream') openUpstream();
    } catch (error) { signInNote = errorText(error); }
    finally {
      busy = false;
      update();
    }
  }

  for (const { button } of signInNotices) button.addEventListener('click', () => void signIn());

  buttons.start.addEventListener('click', () => void act('start'));
  buttons.install.addEventListener('click', () => void act('install'));
  buttons.stop.addEventListener('click', () => void act('stop'));
  buttons.test.addEventListener('click', () => void act('test', {}, (result) =>
    setText(note, (result.passed ? message('llmGateway.test-passed') : message('llmGateway.test-failed')))));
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
    void act('lan', { on }, (result) => {
      if (result.outcome === 'declined') setText(note, message('llmGateway.lan-declined'));
      else if (result.outcome === 'failed') setText(note, (on ? message('llmGateway.lan-failed') : message('llmGateway.lan-off-failed')));
    });
  });
  upstream.addEventListener('submit', (event) => {
    event.preventDefault();
    signInNote = undefined;
    void act('upstream', { url: find('llm-gateway-upstream-url').value.trim(), models: find('llm-gateway-upstream-models').value });
  });
  return load;
}
