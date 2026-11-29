import { errorText, request } from './api.js';
import { message, optionText, setAttribute, setText } from './i18n.js';
import { bindTabs } from './tabs.js';

const find = id => document.getElementById(id);
const shellLabels = { powershell: message('terminal.powershell'), cmd: message('terminal.cmd'), 'git-bash': message('terminal.git-bash') };
const projectKey = assistant => assistant?.state === 'active' && assistant.role === 'specialist' &&
  assistant.projectFolder?.hostId === 'local' ? assistant.id + ':' + assistant.projectFolder.revision : undefined;
const route = workspace => '/api/agents/' + workspace.id + '/terminal/';
const call = (workspace, action, data = {}) => request(route(workspace) + action, { data });

function theme(display) {
  const { backgroundColor, color, colorScheme } = getComputedStyle(display);
  const dark = colorScheme === 'dark';
  return { background: backgroundColor, foreground: color, cursor: color,
    selectionBackground: dark ? '#45778e' : '#b4d8e8',
    black: dark ? '#7e929e' : '#263943', red: dark ? '#ff9a96' : '#a62b2b', green: dark ? '#87dcb1' : '#207447',
    yellow: dark ? '#f0d297' : '#795708', blue: dark ? '#9aceff' : '#225b9b', magenta: dark ? '#e3b9ff' : '#7e3c92',
    cyan: dark ? '#8adfe6' : '#086c74', white: dark ? '#dcebf0' : '#4e606a' };
}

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
  const reconnect = find('terminal-reconnect');
  const projects = new Map();
  let workspace;
  let active;
  let emulator;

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
    reconnect.hidden = !active?.disconnected;
  }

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
    session.terminal.options.disableStdin = false;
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
          if (event.reset) session.terminal.reset();
          if (event.data) {
            session.cursor = event.id;
            await new Promise(resolve => session.terminal.write(event.data, resolve));
          }
          if (event.ended) {
            session.ended = true;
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

  function sendInput(session, text) {
    if (!session.connection || session.ended || session.closing) return;
    if (session.queued + text.length > 64 * 1024) {
      if (active === session) showStatus(message('server.terminal-input-busy'));
      return;
    }
    session.queued += text.length;
    session.input = session.input.then(async () => {
      for (const frame of text.match(/[\s\S]{1,2048}/gu) ?? []) {
        if (session.closing || session.ended) return;
        await request(session.path + '/input', { data: { text: frame } });
      }
    }).catch(error => { if (active === session && !session.closing) showStatus(errorText(error)); })
      .finally(() => { session.queued -= text.length; });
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
      display, terminal, fit, cursor: 0, queued: 0, input: Promise.resolve() };
    terminal.onData(text => sendInput(session, text));
    terminal.onSelectionChange(controls);
    terminal.onResize(({ cols, rows }) => {
      if (!session.ended && !session.closing) void request(session.path + '/resize', {
        data: { cols: Math.min(cols, 400), rows: Math.min(rows, 200) },
      }).catch(error => { if (active === session && !session.closing) showStatus(errorText(error)); });
    });
    target.sessions.push(session);
    return session;
  }

  function selectSession(session, focus = true) {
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
    if (target.busy) return;
    target.busy = true;
    controls();
    try {
      const { Terminal, FitAddon } = await emulator;
      const { cols = 80, rows = 16 } = active?.terminal ?? {};
      const record = await call(target, 'open', { shell: type, cols: Math.min(cols, 400), rows: Math.min(rows, 200) });
      if (projects.get(target.key) !== target) return;
      const session = makeSession(target, record, Terminal, FitAddon);
      render(target, session);
    } catch (error) {
      if (target === workspace && !pane.hidden) showStatus(errorText(error));
    } finally {
      target.busy = false;
      controls();
    }
  }

  async function open(target) {
    if (target.loaded) return render(target, target.selected ?? target.sessions[0]);
    if (target.busy) return;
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
      render(target, target.sessions[0]);
      if (!shells.length && workspace === target && !pane.hidden) showStatus(message('server.terminal-unavailable'));
    } catch (error) {
      if (workspace === target && !pane.hidden) showStatus(errorText(error));
    } finally {
      target.busy = false;
      controls();
    }
    if (workspace === target && !pane.hidden && target.loaded && !target.sessions.length && target.shells.length) {
      await start(target, target.shells[0]);
    }
  }

  const selectPanel = bindTabs(tabs, { onSelect(selected) {
    if (selected === tab && workspace) void open(workspace);
    else {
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
  add.addEventListener('click', () => { if (workspace) void start(workspace, shell.value); });
  close.addEventListener('click', async () => {
    const target = workspace;
    const session = active;
    if (!target || !session) return;
    session.closing = true;
    controls();
    try {
      await request(session.path + '/close', { data: {} });
      if (active === session) disconnect();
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

  return (assistant, assistants) => {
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
        session.terminal.dispose();
        session.display.remove();
      }
      projects.delete(id);
    }
  };
}
