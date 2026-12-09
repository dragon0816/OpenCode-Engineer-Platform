import { errorText, request } from './api.js';
import { LocalizedError, message, optionText, setText } from './i18n.js';
import { commandIssue, supportsCommandPaste } from './shell-command.js';
import { bindTabs } from './tabs.js';

const find = id => document.getElementById(id);
const shellLabels = { powershell: message('terminal.powershell'), cmd: message('terminal.cmd'), 'git-bash': message('terminal.git-bash') };
const projectKey = assistant => assistant?.state === 'active' && assistant.role === 'specialist' &&
  assistant.projectFolder?.hostId === 'local' ? assistant.id + ':' + assistant.projectFolder.revision : undefined;
const route = workspace => '/api/agents/' + workspace.id + '/terminal/';
const call = (workspace, action, data = {}) => request(route(workspace) + action, { data });

export function projectWriterStatus(blocker, fallback) {
  switch (blocker?.kind) {
    // A terminal names the programs that keep the folder, by file name.
    case 'terminal': return blocker.programs?.length
      ? message('chat.queued-project-terminal-programs', { names: blocker.programs.join(', ') })
      : blocker.shell ? message('chat.queued-project-terminal-command') : message('chat.queued-project-terminal');
    case 'helper': return message('chat.queued-project-helper');
    case 'command': return message('chat.queued-project-command');
    case 'job': return message('chat.queued-project-job');
    default: return fallback;
  }
}

/**
 * With named programs the stop action ends only those and keeps the terminal. When the terminal's shell itself keeps the
 * folder (a loop that prints), it interrupts the shell's command the way Ctrl+C does. Otherwise it stops the whole writer.
 */
export function stopProjectWriter({ project, jobId, programs, shell }) {
  return request(`/api/agents/${project}/writer/${jobId}/stop`, {
    data: programs?.length ? { programs: true } : shell ? { interrupt: true } : {},
  });
}

export function stopWriterLabel(blocker) {
  return blocker?.programs?.length ? message('chat.stop-project-programs')
    : blocker?.shell ? message('chat.stop-project-terminal-command') : message('chat.stop-project-writer');
}

function theme(display) {
  const { backgroundColor, color, colorScheme } = getComputedStyle(display);
  const dark = colorScheme === 'dark';
  return { background: backgroundColor, foreground: color, cursor: color,
    selectionBackground: dark ? '#45778e' : '#b4d8e8',
    black: dark ? '#7e929e' : '#263943', red: dark ? '#ff9a96' : '#a62b2b', green: dark ? '#87dcb1' : '#207447',
    yellow: dark ? '#f0d297' : '#795708', blue: dark ? '#9aceff' : '#225b9b', magenta: dark ? '#e3b9ff' : '#7e3c92',
    cyan: dark ? '#8adfe6' : '#086c74', white: dark ? '#dcebf0' : '#4e606a',
    // PowerShell colors commands bright yellow and table headers bright green; xterm's default bright colors were
    // unreadable on the light background, so the bright set gets the same contrast treatment.
    brightBlack: dark ? '#9fb2bd' : '#4e606a', brightRed: dark ? '#ffb4b0' : '#8f1f1f', brightGreen: dark ? '#a6efc8' : '#17613a',
    brightYellow: dark ? '#ffe2a8' : '#6b4a00', brightBlue: dark ? '#b6dcff' : '#1b4c85', brightMagenta: dark ? '#efcfff' : '#6a2f7d',
    brightCyan: dark ? '#a9eef3' : '#065a61', brightWhite: dark ? '#f4fbfd' : '#1d2b33' };
}

/** Plain terminal text for the clipboard: one line per row, without the padding a terminal keeps after the text. */
export function plainTerminalText(text) {
  return text.replace(/\r\n?/g, '\n').split('\n').map(line => line.trimEnd()).join('\n');
}

/**
 * The whole buffer, scrollback included, as plain text. A row the terminal wrapped joins the row before it, so a long
 * line copies as one line, and the empty rows below the last output are left out.
 */
export function terminalBufferText(terminal) {
  const buffer = terminal.buffer.active;
  const lines = [];
  for (let y = 0; y < buffer.length; y++) {
    const line = buffer.getLine(y);
    if (!line) continue;
    // A row that continues on the next one keeps its trailing cells: they are spaces inside the line, not padding.
    const text = line.translateToString(!buffer.getLine(y + 1)?.isWrapped);
    if (line.isWrapped && lines.length) lines[lines.length - 1] += text;
    else lines.push(text);
  }
  return plainTerminalText(lines.join('\n')).replace(/\n+$/u, '');
}

// The page may be served over plain HTTP to another computer, where the asynchronous clipboard is missing.
async function writeClipboard(text) {
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch (error) {
    const focused = document.activeElement;
    const field = document.createElement('textarea');
    field.value = text;
    field.setAttribute('readonly', '');
    field.style.position = 'fixed';
    field.style.opacity = '0';
    document.body.append(field);
    field.select();
    let copied = false;
    try { copied = document.execCommand('copy'); } catch { copied = false; }
    field.remove();
    focused?.focus?.();
    if (!copied) throw error;
  }
}

const isCopyKey = event => event.code === 'KeyC' || event.key?.toLowerCase() === 'c';

export function bindProjectTerminal(prompt, transferSelection) {
  const tabs = find('composer-tabs');
  const chat = find('composer-chat-tab');
  const tab = find('composer-terminal-tab');
  const pane = find('project-terminal');
  const strip = find('terminal-tabs');
  const displays = find('terminal-displays');
  const shell = find('terminal-shell');
  const add = find('terminal-new');
  const close = find('terminal-close');
  const copy = find('terminal-send-to-chat');
  const status = find('terminal-status');
  const stopWriter = find('terminal-stop-writer');
  const reconnect = find('terminal-reconnect');
  const copyAll = find('terminal-copy-all');
  const menu = find('terminal-menu');
  const menuCopy = find('terminal-menu-copy');
  const menuItems = [...menu.querySelectorAll('button')];
  let copiedTimer;
  const projects = new Map();
  let workspace;
  let active;
  let emulator;
  let selectingForCommand = false;

  function disconnect() {
    active?.connection?.abort();
    if (active) active.connection = undefined;
  }

  function showStatus(text) {
    setText(status, text ?? '');
  }

  function controls() {
    const visible = !pane.hidden;
    add.disabled = !visible || !workspace?.shells.length || workspace.busy || workspace.sessions.length >= 4;
    shell.disabled = !visible || !workspace?.shells.length || workspace.busy;
    close.disabled = !active || active.closing;
    copy.disabled = !active?.terminal.hasSelection();
    copyAll.disabled = !active;
    reconnect.hidden = !active?.disconnected;
    stopWriter.hidden = !active?.waiting || active.ended || !active.blocker?.jobId;
    if (!stopWriter.hidden) setText(stopWriter, stopWriterLabel(active.blocker));
  }

  stopWriter.addEventListener('click', async () => {
    const session = active;
    if (!session?.waiting || !session.blocker?.jobId) return;
    stopWriter.disabled = true;
    try { await stopProjectWriter(session.blocker); }
    catch (error) { if (active === session) showStatus(errorText(error)); }
    finally { stopWriter.disabled = false; }
  });

  function fitActive() {
    if (!active || !active.display.checkVisibility()) return;
    active.terminal.options.theme = theme(active.display);
    active.fit.fit();
  }

  new ResizeObserver(fitActive).observe(displays);
  new MutationObserver(fitActive).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

  async function connect(session) {
    if (session.connection || session.ended) return;
    const connection = session.connection = new AbortController();
    session.disconnected = false;
    session.terminal.options.disableStdin = session.waiting;
    controls();
    try {
      const response = await request(session.path + '/stream', {
        data: { after: session.cursor }, raw: true, signal: connection.signal,
      });
      let pending = '';
      for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
        if (connection.signal.aborted) return;
        pending += chunk;
        let end;
        while ((end = pending.indexOf('\n\n')) !== -1) {
          if (connection.signal.aborted) return;
          const frame = pending.slice(0, end);
          pending = pending.slice(end + 2);
          if (!frame.startsWith('data: ')) continue;
          const event = JSON.parse(frame.slice(6));
          if (typeof event.waiting === 'boolean') {
            session.waiting = event.waiting;
            session.blocker = event.blocker;
            session.terminal.options.disableStdin = event.waiting;
            // Input waits while another writer holds the folder. A program that started by itself meanwhile is named.
            session.notice = event.waiting ? projectWriterStatus(event.blocker, message('server.terminal-waiting-writer'))
              : event.conflict ? message('terminal.writer-conflict') : undefined;
            if (!event.waiting) session.ready.resolve(true);
            if (active === session) { showStatus(session.notice); controls(); }
          }
          if (event.reset) session.terminal.reset();
          if (event.data) {
            session.cursor = event.id;
            await new Promise(resolve => session.terminal.write(event.data, resolve));
          }
          if (event.ended) {
            session.ended = true;
            session.ready.resolve(false);
            session.terminal.options.disableStdin = true;
            session.notice = event.failed ? message('terminal.start-failed') : message('server.terminal-ended');
            if (active === session) showStatus(session.notice);
            return;
          }
        }
      }
    } catch (error) {
      if (!connection.signal.aborted) session.notice = errorText(error, message('terminal.disconnected'));
    } finally {
      if (session.connection === connection) {
        session.connection = undefined;
        session.disconnected = !session.ended;
        if (session.disconnected) session.terminal.options.disableStdin = true;
        if (active === session) {
          showStatus(session.notice ?? message('terminal.disconnected'));
          controls();
        }
      }
    }
  }

  function queueInput(session, text, paste = false) {
    if (session.queued + text.length > 64 * 1024) throw new LocalizedError(message('server.terminal-input-busy'));
    session.queued += text.length;
    const input = session.input.then(async () => {
      const frames = paste ? [text] : text.match(/[\s\S]{1,2048}/gu) ?? [];
      for (const frame of frames) {
        if (session.closing || session.ended) throw new LocalizedError(message('server.terminal-ended'));
        await request(session.path + '/input', { data: { text: frame, ...(paste && { paste }) } });
      }
    }).finally(() => { session.queued -= text.length; });
    session.input = input.catch(() => {});
    return input;
  }

  async function sendInput(session, text) {
    if (!session.connection || session.waiting || session.ended || session.closing) return;
    try { await queueInput(session, text); }
    catch (error) { if (active === session && !session.closing) showStatus(errorText(error)); }
  }

  function makeSession(target, record, Terminal, FitAddon) {
    const display = document.createElement('div');
    display.className = 'terminal-display';
    display.id = 'terminal-display-' + record.id;
    display.hidden = true;
    display.setAttribute('role', 'tabpanel');
    display.setAttribute('aria-labelledby', 'terminal-tab-' + record.id);
    const terminal = new Terminal({ scrollback: 1500, fontFamily: 'Consolas, monospace', fontSize: 14,
      disableStdin: true, linkHandler: { activate() {} } });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    const session = { id: record.id, shell: record.shell, path: route(target) + record.id, number: ++target.ordinal,
      display, terminal, fit, cursor: 0, queued: 0, input: Promise.resolve(), alreadyEnded: record.ended };
    session.waiting = record.waiting;
    session.blocker = record.blocker;
    session.ready = Promise.withResolvers();
    if (session.waiting) session.notice = projectWriterStatus(record.blocker, message('server.terminal-waiting-writer'));
    terminal.onData(text => sendInput(session, text));
    // Windows Terminal's keys: Ctrl+Shift+C always copies; Ctrl+C copies a selection and otherwise reaches the shell as an
    // interrupt. A copy sends nothing to the shell.
    terminal.attachCustomKeyEventHandler(event => {
      if (!event.ctrlKey || event.altKey || event.metaKey || !isCopyKey(event)) return true;
      if (!event.shiftKey && !terminal.hasSelection()) return true;
      event.preventDefault();
      if (event.type === 'keydown' && !event.repeat) void copySelection(session, !event.shiftKey);
      return false;
    });
    display.addEventListener('contextmenu', event => {
      event.preventDefault();
      openMenu(session, event);
    });
    terminal.onSelectionChange(controls);
    terminal.onResize(({ cols, rows }) => {
      if (!session.waiting && !session.ended && !session.closing) void request(session.path + '/resize', {
        data: { cols: Math.min(cols, 400), rows: Math.min(rows, 200) },
      }).catch(error => { if (active === session && !session.closing) showStatus(errorText(error)); });
    });
    target.sessions.push(session);
    return session;
  }

  function selectSession(session, focus = true) {
    closeMenu(false);
    if (active !== session) disconnect();
    active = session;
    workspace.selected = session;
    for (const display of displays.children) display.hidden = display !== session?.display;
    for (const button of strip.children) {
      const selected = button.dataset.terminal === session?.id;
      button.setAttribute('aria-selected', String(selected));
      button.tabIndex = selected ? 0 : -1;
    }
    if (session) {
      if (!session.terminal.element) session.terminal.open(session.display);
      fitActive();
      if (focus) session.terminal.focus();
      void connect(session);
    } else if (focus) (add.disabled ? tab : add).focus();
    showStatus(session?.notice);
    controls();
  }

  function render(target, selected, focus = true) {
    if (target !== workspace || pane.hidden) return;
    if (shell.options[0]?.value !== target.shells[0] || shell.options.length !== target.shells.length) {
      shell.replaceChildren(...target.shells.map(value => optionText(shellLabels[value], value)));
    }
    const buttons = target.sessions.map(session => {
      const button = document.createElement('button');
      button.type = 'button';
      button.id = 'terminal-tab-' + session.id;
      button.dataset.terminal = session.id;
      button.setAttribute('role', 'tab');
      button.setAttribute('aria-controls', session.display.id);
      setText(button, message('terminal.session-name', { name: shellLabels[session.shell], number: session.number }));
      button.addEventListener('click', () => selectSession(session));
      return button;
    });
    strip.replaceChildren(...buttons);
    strip.hidden = buttons.length === 0;
    if ([...displays.children].some(display => !target.sessions.some(session => session.display === display))) {
      displays.replaceChildren();
    }
    for (const session of target.sessions) if (!displays.contains(session.display)) displays.append(session.display);
    controls();
    selectSession(selected, focus);
  }

  async function start(target, type) {
    if (target.busy) throw new LocalizedError(message('server.terminal-input-busy'));
    target.busy = true;
    controls();
    try {
      const { Terminal, FitAddon } = await emulator;
      const { cols = 80, rows = 16 } = active?.terminal ?? {};
      const record = await call(target, 'open', { shell: type, cols: Math.min(cols, 400), rows: Math.min(rows, 200) });
      if (projects.get(target.key) !== target) return;
      const session = makeSession(target, record, Terminal, FitAddon);
      render(target, session);
      return session;
    } finally {
      target.busy = false;
      controls();
    }
  }

  async function load(target) {
    if (target.loaded || target.busy) return;
    target.busy = true;
    tab.focus();
    controls();
    showStatus();
    emulator ??= import('./terminal-emulator.js');
    try {
      const [{ shells, sessions }, { Terminal, FitAddon }] = await Promise.all([call(target, 'list'), emulator]);
      if (projects.get(target.key) !== target) return;
      target.shells = shells;
      target.loaded = true;
      for (const record of sessions) makeSession(target, record, Terminal, FitAddon);
    } finally {
      target.busy = false;
      controls();
    }
  }

  function terminalError(target, error) {
    if (workspace === target && !pane.hidden) showStatus(errorText(error));
  }

  async function open(target) {
    if (target.busy) return;
    const firstOpen = !target.loaded;
    await load(target);
    if (workspace !== target || pane.hidden) return;
    if (firstOpen && !target.sessions.length && target.shells.length) await start(target, target.shells[0]);
    else render(target, target.selected ?? target.sessions[0]);
    if (!target.shells.length) showStatus(message('server.terminal-unavailable'));
  }

  function availableShells(target, show) {
    const known = target.loaded ? target.shells : target.availableShells;
    if (known) return show(known);
    target.availability ??= call(target, 'list').then(({ shells }) => target.availableShells = shells)
      .catch(() => []).finally(() => { target.availability = undefined; });
    void target.availability.then(show);
  }

  async function waitForBashPaste(session) {
    if (session.terminal.modes.bracketedPasteMode) return;
    const unavailable = new LocalizedError(message('chat.command-paste-unavailable'));
    if (!session.connection) throw unavailable;
    // A new terminal can emit output before Bash starts accepting bracketed paste. An owner's configuration can also disable it.
    const signal = AbortSignal.any([session.connection.signal, AbortSignal.timeout(10_000)]);
    await new Promise((resolve, reject) => {
      const subscription = session.terminal.onWriteParsed(() => {
        if (!session.terminal.modes.bracketedPasteMode) return;
        subscription.dispose();
        signal.removeEventListener('abort', aborted);
        resolve();
      });
      const aborted = () => { subscription.dispose(); reject(unavailable); };
      signal.addEventListener('abort', aborted, { once: true });
    });
  }

  const selectPanel = bindTabs(tabs, { onSelect(selected) {
    if (selected === tab) {
      const target = workspace;
      if (target && !selectingForCommand) void open(target).catch(error => terminalError(target, error));
    } else {
      closeMenu(false);
      disconnect();
      active = undefined;
      if (!tabs.hidden) prompt.focus();
    }
  } });

  strip.addEventListener('keydown', event => {
    const buttons = [...strip.children];
    const index = buttons.indexOf(event.target);
    const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: buttons.length - 1 }[event.key];
    if (index < 0 || next === undefined) return;
    event.preventDefault();
    buttons[(next + buttons.length) % buttons.length].click();
  });
  add.addEventListener('click', () => {
    const target = workspace;
    if (target) void start(target, shell.value).catch(error => terminalError(target, error));
  });
  close.addEventListener('click', async () => {
    const target = workspace;
    const session = active;
    if (!target || !session) return;
    session.closing = true;
    controls();
    try {
      await request(session.path + '/close', { data: {} });
      if (active === session) disconnect();
      session.ready.resolve(false);
      session.terminal.dispose();
      session.display.remove();
      const index = target.sessions.indexOf(session);
      target.sessions = target.sessions.filter(item => item !== session);
      if (target.selected === session) target.selected = undefined;
      render(target, active === session ? target.sessions[index] ?? target.sessions.at(-1) : active, active === session);
    } catch (error) {
      if (active === session) showStatus(errorText(error));
    } finally {
      session.closing = false;
      controls();
    }
  });
  reconnect.addEventListener('click', () => {
    if (!active) return;
    active.notice = undefined;
    showStatus();
    active.terminal.focus();
    void connect(active);
  });
  function copyFailed(session) {
    if (active === session) showStatus(message('terminal.copy-failed'));
  }

  async function copySelection(session, clear) {
    const text = session.terminal.getSelection();
    if (!text) return;
    try { await writeClipboard(plainTerminalText(text)); }
    catch { copyFailed(session); return; }
    if (clear) session.terminal.clearSelection();
  }

  async function copyBuffer(session, confirm) {
    try { await writeClipboard(terminalBufferText(session.terminal)); }
    catch { copyFailed(session); return; }
    if (!confirm) return;
    clearTimeout(copiedTimer);
    setText(copyAll, message('terminal.copied'));
    showStatus(message('terminal.copied'));
    copiedTimer = setTimeout(() => {
      setText(copyAll, message('terminal.copy-all'));
      if (active === session) showStatus(session.notice);
    }, 2000);
  }

  function closeMenu(refocus) {
    if (menu.hidden) return;
    menu.hidden = true;
    if (refocus) active?.terminal.focus();
  }

  function openMenu(session, event) {
    if (session !== active) return;
    menuCopy.disabled = !session.terminal.hasSelection();
    menu.hidden = false;
    // A context menu key or Shift+F10 has no pointer position; the menu then opens at the terminal's corner.
    const box = session.display.getBoundingClientRect();
    const pointer = event.button === 2 || event.clientX || event.clientY;
    const x = pointer ? event.clientX : box.left + 8;
    const y = pointer ? event.clientY : box.top + 8;
    const { width, height } = menu.getBoundingClientRect();
    menu.style.left = Math.max(0, Math.min(x, innerWidth - width - 4)) + 'px';
    menu.style.top = Math.max(0, Math.min(y, innerHeight - height - 4)) + 'px';
    menuItems.find(item => !item.disabled)?.focus();
  }

  menuCopy.addEventListener('click', () => {
    const session = active;
    closeMenu(true);
    if (session) void copySelection(session, false);
  });
  find('terminal-menu-select-all').addEventListener('click', () => {
    closeMenu(true);
    // xterm's selectAll() does not report the selection ending at the next click, which left Send to chat enabled.
    const terminal = active?.terminal;
    terminal?.select(0, 0, terminal.cols * terminal.buffer.active.length);
  });
  find('terminal-menu-copy-all').addEventListener('click', () => {
    const session = active;
    closeMenu(true);
    if (session) void copyBuffer(session, true);
  });
  menu.addEventListener('keydown', event => {
    if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault();
      closeMenu(true);
      return;
    }
    const enabled = menuItems.filter(item => !item.disabled);
    const index = enabled.indexOf(document.activeElement);
    const next = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: enabled.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    enabled[(next + enabled.length) % enabled.length]?.focus();
  });
  menu.addEventListener('focusout', event => { if (!menu.contains(event.relatedTarget)) closeMenu(false); });
  document.addEventListener('pointerdown', event => { if (!menu.contains(event.target)) closeMenu(false); }, { capture: true });
  addEventListener('blur', () => closeMenu(false));
  copyAll.addEventListener('click', () => { if (active) void copyBuffer(active, true); });

  copy.addEventListener('click', () => {
    const text = active?.terminal.getSelection();
    if (text && transferSelection(text)) selectPanel(chat);
  });
  document.addEventListener('keydown', event => {
    if (tabs.hidden || !tabs.checkVisibility() || event.target.closest?.('dialog[open]') ||
        !event.ctrlKey || event.shiftKey || event.altKey || event.metaKey || event.code !== 'Backquote') return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) selectPanel(pane.hidden ? tab : chat);
  }, { capture: true });

  function commands(assistant, isCurrent) {
    const key = projectKey(assistant);
    const target = workspace?.key === key && workspace;
    const currentProject = () => target && target === workspace && isCurrent();
    const unavailable = () => new LocalizedError(message('chat.command-shell-unavailable'));
    return {
      showShells: show => { if (currentProject()) availableShells(target, show); },
      async run(type, text) {
        if (!currentProject() || commandIssue(text) || !supportsCommandPaste(type, text)) return;
        if (target.busy) throw new LocalizedError(message('server.terminal-input-busy'));
        selectingForCommand = true;
        selectPanel(tab);
        selectingForCommand = false;
        await load(target);
        if (!currentProject() || pane.hidden) return;
        if (!target.shells.includes(type)) throw unavailable();
        let session = target.selected ?? target.sessions[0];
        if (session?.shell === type && !session.ended && !session.alreadyEnded && !session.closing) render(target, session);
        else session = await start(target, type);
        if (!session || !currentProject() || pane.hidden || active !== session) return;
        if (!await session.ready.promise || !currentProject() || pane.hidden || active !== session) return;
        if (type === 'git-bash') await waitForBashPaste(session);
        if (!currentProject() || pane.hidden || active !== session) return;
        await queueInput(session, text, true);
      },
    };
  }

  function update(assistant, assistants) {
    const key = projectKey(assistant);
    if (key !== workspace?.key) {
      if (!pane.hidden) selectPanel(chat);
      workspace = undefined;
      tabs.hidden = !key;
      if (key) {
        find('composer').setAttribute('aria-labelledby', chat.id);
        find('composer').setAttribute('role', 'tabpanel');
        workspace = projects.get(key) ?? { key, id: assistant.id, sessions: [], shells: [], ordinal: 0 };
        projects.set(key, workspace);
      } else {
        find('composer').removeAttribute('aria-labelledby');
        find('composer').removeAttribute('role');
      }
      find('terminal-shortcut').hidden = !key;
    }
    const available = new Set(assistants.map(projectKey));
    for (const [id, target] of projects) {
      if (available.has(id)) continue;
      for (const session of target.sessions) {
        session.ready.resolve(false);
        session.terminal.dispose();
        session.display.remove();
      }
      projects.delete(id);
    }
  }

  async function reveal(id) {
    const target = workspace;
    if (!target) return;
    selectingForCommand = true;
    selectPanel(tab);
    selectingForCommand = false;
    await load(target);
    if (workspace !== target || pane.hidden) return;
    let session = target.sessions.find(session => session.id === id);
    if (!session) {
      const { sessions } = await call(target, 'list');
      const record = sessions.find(session => session.id === id);
      if (record && workspace === target && !pane.hidden) {
        const { Terminal, FitAddon } = await emulator;
        session = makeSession(target, record, Terminal, FitAddon);
      }
    }
    if (workspace === target && !pane.hidden) render(target, session ?? target.selected ?? target.sessions[0]);
  }

  return { update, commands, reveal };
}
