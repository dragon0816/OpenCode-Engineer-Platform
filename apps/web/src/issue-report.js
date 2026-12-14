import { errorText, request, RequestError, serverText } from './api.js';
import { getLocale, message, setText } from './i18n.js';

// 「回報問題」: describe → editable preview → 送出 as the person's own GitHub account (DECISIONS 2026-12-10).
const route = '/api/issue-report/';

export function bindIssueReport() {
  const find = id => document.getElementById(id);
  const dialog = find('issue-report');
  document.body.append(dialog);
  const status = find('issue-report-status');
  const account = find('issue-report-account-status');
  const signIn = find('issue-report-sign-in');
  const signOut = find('issue-report-sign-out');
  const device = find('issue-report-device');
  // 「等待你在 GitHub 授權…」 is written only while a device sign-in runs. It was fixed page text before, so it stayed in
  // the page (and in what assistive tools and UI automation read) on every screen, also with GitHub not configured
  // (1.0.63 field check on the connectors page).
  const deviceStatus = find('issue-report-device-status');
  const form = find('issue-report-form');
  const preview = find('issue-report-preview');
  const done = find('issue-report-done');
  const description = find('issue-report-description');
  const title = find('issue-report-issue-title');
  const body = find('issue-report-issue-body');
  const sendButton = find('issue-report-send');
  const previewButton = find('issue-report-make-preview');
  let kind = 'bug';
  let polling;
  let generation = 0;

  const failure = error => {
    const code = error instanceof RequestError ? error.detail?.code : undefined;
    const text = error instanceof RequestError && error.detail ? serverText(error.detail) : errorText(error);
    return code ? message('issueReport.error', { text, code }) : text;
  };
  const show = step => {
    for (const node of [form, preview, done]) node.hidden = node !== step;
  };
  const selectedKind = () => form.querySelector('input[name="issue-type"]:checked')?.value === 'feature' ? 'feature' : 'bug';
  const updateNote = () => { find('issue-report-diagnostics-note').hidden = selectedKind() !== 'bug'; };
  form.addEventListener('change', updateNote);

  function stopPolling(notify = true) {
    // The server drops the pending device code too, so a later approval on GitHub signs nobody in. A new sign-in replaces
    // the pending code on the server, so it does not notify (a late cancel could drop the new code).
    if (notify && (polling !== undefined || !device.hidden)) void request(route + 'sign-in/cancel', { data: {} }).catch(() => {});
    generation++;
    clearTimeout(polling);
    polling = undefined;
    if (!device.hidden) signIn.hidden = !signOut.hidden;
    device.hidden = true;
    setText(deviceStatus, '');
  }

  function render(state) {
    signIn.hidden = state.signedIn || !state.configured;
    signOut.hidden = !state.signedIn;
    setText(account, state.signedIn ? state.login ? message('issueReport.signed-in', { login: state.login }) : message('issueReport.signed-in-pending')
      : state.configured ? message('issueReport.signed-out') : message('server.issue-report-not-configured'));
    const list = find('issue-report-list');
    list.replaceChildren();
    if (!state.reports?.length) {
      const empty = document.createElement('li');
      setText(empty, message('issueReport.no-reports'));
      list.append(empty);
    }
    for (const report of state.reports ?? []) {
      const item = document.createElement('li');
      // Only a GitHub address becomes a link; anything else in the local file shows as text.
      const github = typeof report.url === 'string' && report.url.startsWith('https://github.com/');
      const link = document.createElement(github ? 'a' : 'span');
      if (github) {
        link.href = report.url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
      }
      link.textContent = '#' + report.number;
      item.append(link, ' ' + new Date(report.createdAt).toLocaleString(getLocale()));
      list.append(item);
    }
  }

  async function refresh() {
    try { render(await request(route + 'status', { data: {} })); }
    catch (error) { setText(status, failure(error)); }
  }

  async function open() {
    setText(status, '');
    if (!dialog.open) dialog.showModal();
    if (done.hidden && preview.hidden) show(form);
    updateNote();
    await refresh();
  }

  async function poll(active, interval) {
    polling = setTimeout(async () => {
      if (active !== generation) return;
      try {
        const result = await request(route + 'sign-in/poll', { data: {} });
        if (active !== generation) return;
        if (result.state === 'pending') return void poll(active, result.interval ?? interval);
        stopPolling(false);
        if (result.state === 'signed-in') await refresh();
      } catch (error) {
        if (active !== generation) return;
        stopPolling();
        setText(status, failure(error));
      }
    }, Math.max(1, interval) * 1000);
  }

  signIn.addEventListener('click', async () => {
    stopPolling(false);
    setText(status, '');
    signIn.disabled = true;
    try {
      const flow = await request(route + 'sign-in', { data: {} });
      find('issue-report-user-code').textContent = flow.userCode;
      find('issue-report-device-link').href = flow.verificationUri;
      setText(deviceStatus, message('issueReport.waiting'));
      device.hidden = false;
      signIn.hidden = true;
      void poll(generation, flow.interval);
    } catch (error) { setText(status, failure(error)); }
    finally { signIn.disabled = false; }
  });
  find('issue-report-cancel-sign-in').addEventListener('click', () => stopPolling());
  find('issue-report-copy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(find('issue-report-user-code').textContent);
      setText(deviceStatus, message('issueReport.copied'));
    } catch { /* The code stays visible to type by hand. */ }
  });
  signOut.addEventListener('click', async () => {
    stopPolling();
    try {
      await request(route + 'sign-out', { data: {} });
      setText(status, message('issueReport.signed-out-done'));
    } catch (error) { setText(status, failure(error)); }
    await refresh();
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    kind = selectedKind();
    previewButton.disabled = true;
    setText(status, message('issueReport.preparing'));
    try {
      const result = await request(route + 'preview', { data: { type: kind, description: description.value, locale: getLocale() } });
      title.value = result.title;
      body.value = result.body;
      setText(find('issue-report-rewrite'), result.rewrite === 'model' ? message('issueReport.rewrite-model') : message('issueReport.rewrite-template'));
      setText(find('issue-report-diagnostics'), result.diagnostics ? message('issueReport.diagnostics-included') : message('issueReport.no-diagnostics'));
      setText(status, '');
      show(preview);
      title.focus();
    } catch (error) { setText(status, failure(error)); }
    finally { previewButton.disabled = false; }
  });
  find('issue-report-back').addEventListener('click', () => { setText(status, ''); show(form); });
  preview.addEventListener('submit', async event => {
    event.preventDefault();
    sendButton.disabled = true;
    setText(status, message('issueReport.sending'));
    try {
      const result = await request(route + 'send', { data: { type: kind, title: title.value, body: body.value } });
      setText(find('issue-report-sent'), message('issueReport.sent', { number: result.number }));
      find('issue-report-url').href = result.url;
      setText(status, '');
      show(done);
      description.value = '';
    } catch (error) {
      setText(status, failure(error));
      // A missing or expired sign-in shows the sign-in button again.
      if (error instanceof RequestError && /^issue-report-(?:not-signed-in|token-expired)$/.test(error.detail?.code ?? '')) await refresh();
    } finally {
      sendButton.disabled = false;
      if (done.hidden === false) await refresh();
    }
  });
  find('issue-report-again').addEventListener('click', () => { setText(status, ''); show(form); description.focus(); });
  dialog.addEventListener('close', () => stopPolling());

  for (const opener of document.querySelectorAll('.issue-report-opener')) {
    opener.addEventListener('click', () => {
      find('top-menu').open = false;
      if (opener.id === 'doctor-issue-report') find('doctor-panel').close();
      void open();
    });
  }
  return open;
}
