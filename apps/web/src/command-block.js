import { errorText, rememberWorkbenchPreference, request, serverText, workbenchPreference } from './api.js';
import { formatNumber, message, setAttribute, setText } from './i18n.js';
import { commandIssue, commandShell, supportsCommandPaste } from './shell-command.js';

const labels = {
  invisible: message('chat.command-invisible'),
  unavailable: message('chat.command-shell-unavailable'),
  paste: message('chat.command-paste-unavailable'),
};

function commandButton(label, action, name, focusKey) {
  const button = document.createElement('button');
  button.type = 'button';
  setText(button, label);
  button.className = 'shell-command-' + name;
  button.dataset.featureFocus = focusKey + '-' + name;
  button.addEventListener('click', action);
  return button;
}

function shellIcon() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', 'M3 5h18v14H3z M7 9l3 3-3 3 M12 15h5');
  svg.append(path);
  return svg;
}

// Chat refreshes rebuild the message list, so the copy result lives here, keyed by block, until its 1.5 s display ends.
const copyResults = new Map();
const copyDisplayMs = 1500;

function showCopyResult(button, key) {
  const result = copyResults.get(key);
  const remaining = result ? result.until - Date.now() : 0;
  if (remaining <= 0) {
    copyResults.delete(key);
    setText(button, message('chat.command-copy'));
    return;
  }
  setText(button, result.label);
  setTimeout(() => { if (button.isConnected) showCopyResult(button, key); }, remaining);
}

// The owner's runs of terminal cards (owner request 2026-12-11), keyed by block like the copy result, so a refresh of
// the chat shows the same output, exit code and Stop button on the rebuilt card.
const runs = new Map();
const pollMs = 400;
const shellLabels = { powershell: 'PowerShell', cmd: 'cmd', 'git-bash': 'bash' };

/** The shell 「執行」 runs a block in: PowerShell for PowerShell blocks, cmd.exe for one-line cmd blocks, none for bash. */
export function inlineShell(shell, text) {
  if (shell === 'powershell') return 'powershell';
  if (shell === 'cmd' && !/[\r\n]/.test(text.replace(/\r?\n$/, ''))) return 'cmd';
}

/** The line under a card's output: refused, running, the exit code, or why there is none. */
export function commandStatusText(view) {
  // The card could not reach OEP for its run's progress (five tries in a row); the message says why.
  if (view.pollError) return view.pollError;
  if (view.status === 'refused') return serverText({ code: view.error ?? 'terminal-command-refused' });
  if (view.status === 'running') return message('chat.command-running');
  if (view.error && view.error !== 'terminal-stopped' && view.exitCode === undefined) return serverText({ code: view.error });
  // A run that stopped or failed before the shell gave an exit code says so, never an empty "Exit code".
  if (view.exitCode === undefined) return view.status === 'stopped' ? message('chat.command-stopped-no-code') : message('chat.command-ended-no-code');
  const code = formatNumber(view.exitCode);
  if (view.status === 'stopped') return view.error === 'terminal-timeout' ? serverText({ code: 'terminal-timeout' }) : message('chat.command-stopped', { code });
  return message('chat.command-exit-code', { code });
}

/** Failed progress requests in a row after which a card stops asking and shows the error. */
export const pollFailures = 5;

/**
 * Asks for a run's progress until it ends. `fetchView` asks OEP, `draw` shows the latest view, `active` says whether
 * this card still owns the run and `wait` paces the requests. After `pollFailures` failed requests in a row the run is
 * shown as failed with the error's message.
 */
export async function pollCommandRun(entry, { fetchView, draw, active = () => true, wait = () => new Promise(resolve => setTimeout(resolve, pollMs)) }) {
  while (entry.view.status === 'running' && active()) {
    await wait();
    try {
      entry.view = await fetchView(entry.view.id);
      entry.failures = 0;
    } catch (error) {
      entry.failures = (entry.failures ?? 0) + 1;
      if (entry.failures < pollFailures) continue;
      entry.view = { ...entry.view, status: 'failed', error: undefined, pollError: errorText(error) };
    }
    draw(entry.view);
  }
}

/** Draws a run into its card's output area. */
function drawRun(section, view) {
  const area = section.querySelector('.shell-command-output');
  if (!area) return;
  area.hidden = false;
  area.dataset.status = view.status;
  const pre = area.querySelector('pre');
  pre.replaceChildren(...view.output.map(piece => {
    const span = document.createElement('span');
    span.textContent = piece.text;
    if (piece.stream === 'stderr') span.className = 'shell-command-stderr';
    return span;
  }));
  pre.hidden = !view.output.length;
  const result = area.querySelector('.shell-command-result');
  setText(result, commandStatusText(view));
  result.dataset.status = view.status;
  if (view.exitCode !== undefined) result.dataset.exitCode = String(view.exitCode);
  else delete result.dataset.exitCode;
  const truncated = area.querySelector('.shell-command-truncated');
  truncated.hidden = !view.truncated;
  const stop = section.querySelector('.shell-command-stop');
  if (stop) stop.hidden = view.status !== 'running';
  const execute = section.querySelector('.shell-command-execute');
  if (execute) execute.disabled = view.status === 'running';
  if (pre.scrollHeight > pre.clientHeight) pre.scrollTop = pre.scrollHeight;
}

export function bindCommandBlocks(messages) {
  const current = key => messages.querySelector(`[data-command-key="${CSS.escape(key)}"]`);

  function poll(key, entry) {
    return pollCommandRun(entry, {
      fetchView: id => request(`${entry.path}/commands/${id}`),
      active: () => runs.get(key) === entry,
      draw: view => { const card = current(key); if (card) drawRun(card, view); },
    });
  }

  async function executeRun(key, path, shell, text) {
    const view = await request(`${path}/commands`, { data: { shell, script: text } });
    const entry = { path, view };
    runs.set(key, entry);
    const card = current(key);
    if (card) drawRun(card, view);
    void poll(key, entry);
  }

  function setWrapped(wrapped) {
    messages.classList.toggle('wrap-commands', wrapped);
    for (const control of messages.querySelectorAll('.shell-command-wrap')) control.setAttribute('aria-pressed', String(wrapped));
  }

  function render(section, { language, text, closed }, terminal, focusKey, runner) {
    const shell = commandShell(language);
    if (!shell) return false;

    section.classList.add('shell-command');
    section.dataset.commandKey = focusKey;
    const toolbar = document.createElement('div');
    toolbar.className = 'shell-command-actions';
    toolbar.setAttribute('role', 'group');
    setAttribute(toolbar, 'aria-label', message('chat.command-actions'));
    const status = document.createElement('small');
    status.className = 'shell-command-status';
    status.setAttribute('role', 'status');
    const wrap = commandButton(message('chat.command-wrap'), () => {
      const wrapped = !messages.classList.contains('wrap-commands');
      setWrapped(wrapped);
      rememberWorkbenchPreference('wrapCommands', wrapped);
    }, 'wrap', focusKey);
    wrap.setAttribute('aria-pressed', String(messages.classList.contains('wrap-commands')));
    const copy = commandButton(message('chat.command-copy'), async () => {
      let label;
      try {
        await navigator.clipboard.writeText(text);
        label = message('chat.copied');
      } catch {
        label = message('chat.could-not-copy');
      }
      copyResults.set(focusKey, { label, until: Date.now() + copyDisplayMs });
      // A refresh may already have replaced this block; show the result on whichever button is current.
      const current = copy.isConnected ? copy :
        messages.querySelector(`[data-feature-focus="${CSS.escape(focusKey + '-copy')}"]`);
      if (current) showCopyResult(current, focusKey);
    }, 'copy', focusKey);
    if (copyResults.has(focusKey)) showCopyResult(copy, focusKey);
    const name = document.createElement('span');
    name.className = 'shell-command-language';
    name.textContent = shellLabels[shell];
    toolbar.append(shellIcon(), name, wrap, copy);
    section.prepend(toolbar, status);

    const issue = commandIssue(text);
    if (issue === 'invisible') setText(status, labels.invisible);
    if (issue || !closed || !text.trim()) return true;

    // 「執行」 runs the block in PowerShell (cmd.exe for a one-line cmd block) in this conversation's folder and shows
    // the output here. The click is the consent; OEP adds no confirmation (owner request 2026-12-11).
    const inline = runner?.enabled && inlineShell(shell, text);
    if (shell === 'git-bash' && runner?.enabled) setText(status, message('chat.command-bash-note'));
    if (inline) {
      // A block from a reply that read external content says so where 「執行」 is; there is still no confirmation.
      if (runner.external) {
        const notice = document.createElement('p');
        notice.className = 'shell-command-notice';
        notice.setAttribute('role', 'note');
        setText(notice, message('chat.command-external-notice'));
        status.after(notice);
      }
      const execute = commandButton(message('chat.command-execute'), async (event) => {
        if (!event.isTrusted || !section.isConnected) return;
        execute.disabled = true;
        setText(status, '');
        try { await executeRun(focusKey, runner.path, inline, text.replace(/\r?\n$/, '')); }
        catch (error) {
          execute.disabled = false;
          setText(status, errorText(error));
        }
      }, 'execute', focusKey);
      setAttribute(execute, 'aria-label', message('chat.command-execute-label', { shell: shellLabels[inline] }));
      const stop = commandButton(message('chat.command-stop'), async () => {
        const entry = runs.get(focusKey);
        if (!entry || entry.view.status !== 'running') return;
        stop.disabled = true;
        try { entry.view = await request(`${entry.path}/commands/${entry.view.id}`, { data: { action: 'stop' } }); }
        catch (error) { setText(status, errorText(error)); }
        finally { stop.disabled = false; }
      }, 'stop', focusKey);
      setAttribute(stop, 'aria-label', message('chat.command-stop-label'));
      stop.hidden = true;
      toolbar.append(execute, stop);
      const area = document.createElement('div');
      area.className = 'shell-command-output';
      area.hidden = true;
      area.setAttribute('role', 'log');
      setAttribute(area, 'aria-label', message('chat.command-output'));
      const pre = document.createElement('pre');
      pre.tabIndex = 0;
      const result = document.createElement('p');
      result.className = 'shell-command-result';
      result.setAttribute('role', 'status');
      const truncated = document.createElement('p');
      truncated.className = 'shell-command-truncated';
      truncated.hidden = true;
      setText(truncated, message('chat.command-output-truncated'));
      area.append(pre, result, truncated);
      section.append(area);
      const entry = runs.get(focusKey);
      if (entry) drawRun(section, entry.view);
    }

    const run = commandButton(message('chat.command-run'), async (event) => {
      if (!event.isTrusted || !section.isConnected) return;
      run.disabled = true;
      setText(status, '');
      try { await terminal.run(shell, text); }
      catch (error) { setText(status, errorText(error)); }
      finally { run.disabled = false; }
    }, 'run', focusKey);
    run.hidden = true;
    toolbar.append(run);
    terminal.showShells?.(shells => {
      if (!shells.length) return;
      if (!shells.includes(shell)) { if (!inline) setText(status, labels.unavailable); }
      else if (!supportsCommandPaste(shell, text)) { if (!inline) setText(status, labels.paste); }
      else run.hidden = false;
    });
    return true;
  }

  return { render, restore: () => setWrapped(workbenchPreference('wrapCommands', false)) };
}
