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

export function bindLlmGateway() {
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
  const buttons = {
    install: find('llm-gateway-install'), start: find('llm-gateway-start'), stop: find('llm-gateway-stop'), test: find('llm-gateway-test'),
    refresh: find('llm-gateway-refresh'), 'copy-key': find('llm-gateway-copy-key'),
  };
  let view;
  let busy = false;
  let poll;

  function update() {
    const installed = Boolean(view?.installed);
    const managed = installed && view.managed;
    buttons.install.hidden = installed || !view?.installAvailable;
    buttons.start.hidden = !managed || view.state !== 'stopped';
    buttons.stop.hidden = !view?.ours;
    buttons.test.hidden = !view || view.state === 'absent';
    useForOep.hidden = !managed || !view.configured || view.state !== 'serving';
    buttons.refresh.hidden = !managed || !view.configured;
    buttons['copy-key'].hidden = !installed;
    toggle.closest('label').hidden = !managed;
    upstream.hidden = !managed || view.configured;
    for (const button of [...Object.values(buttons), toggle, ...upstream.elements]) button.disabled = busy;
  }

  function render(next) {
    view = next;
    card.hidden = !next?.available;
    if (!next?.available) return;
    const states = stateMessages(next.port);
    setText(state, states[next.state] ?? states.absent);
    token.hidden = !next.installed;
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
    // While starting, check again every 2 seconds; the card is only polled while it is visible.
    if (next.state === 'starting' && card.isConnected && !card.closest('[hidden]')) poll = setTimeout(() => void load(), 2000);
    update();
  }

  async function load() {
    try { render(await request(route)); }
    catch { render(undefined); }
  }

  async function act(action, data = {}, done) {
    if (busy) return;
    busy = true;
    setText(note, '');
    update();
    try {
      const result = await request(route + '/' + action, { data });
      if (done) done(result);
      render({ available: true, ...(result.status ?? result) });
    } catch (error) {
      setText(note, errorText(error));
    } finally {
      busy = false;
      update();
    }
  }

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
    void act('upstream', { url: find('llm-gateway-upstream-url').value.trim(), models: find('llm-gateway-upstream-models').value });
  });
  return load;
}
