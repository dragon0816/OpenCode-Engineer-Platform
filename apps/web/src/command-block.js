import { errorText, rememberWorkbenchPreference, workbenchPreference } from './api.js';
import { message, setAttribute, setText } from './i18n.js';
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

export function bindCommandBlocks(messages) {
  function setWrapped(wrapped) {
    messages.classList.toggle('wrap-commands', wrapped);
    for (const control of messages.querySelectorAll('.shell-command-wrap')) control.setAttribute('aria-pressed', String(wrapped));
  }

  function render(section, { language, text, closed }, terminal, focusKey) {
    const shell = commandShell(language);
    if (!shell) return false;

    section.classList.add('shell-command');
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
    let resetCopy;
    const copy = commandButton(message('chat.command-copy'), async () => {
      clearTimeout(resetCopy);
      try {
        await navigator.clipboard.writeText(text);
        setText(copy, message('chat.copied'));
      } catch {
        setText(copy, message('chat.could-not-copy'));
      }
      resetCopy = setTimeout(() => setText(copy, message('chat.command-copy')), 1500);
    }, 'copy', focusKey);
    toolbar.append(shellIcon(), wrap, copy);
    section.prepend(toolbar, status);

    const issue = commandIssue(text);
    if (issue === 'invisible') setText(status, labels.invisible);
    if (issue || !closed || !text.trim()) return true;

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
    terminal.showShells(shells => {
      if (!shells.length) return;
      if (!shells.includes(shell)) setText(status, labels.unavailable);
      else if (!supportsCommandPaste(shell, text)) setText(status, labels.paste);
      else run.hidden = false;
    });
    return true;
  }

  return { render, restore: () => setWrapped(workbenchPreference('wrapCommands', false)) };
}
