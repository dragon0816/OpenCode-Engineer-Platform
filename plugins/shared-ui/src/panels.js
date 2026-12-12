// The builder's side panels (conversion, comparison, sources, settings…) inside the Application frame. In the workbench
// they open as tabs of the right-hand preview area (app.js openFeaturePreview); here the frame keeps its own tabs with
// the same contract: openPanel(key, title, opener, onClose) → { body, heading, signal, close, isActive, setTitle }.
import { message, setAttribute, setText } from '../../../apps/web/src/i18n.js';

export function framePanels(root = document) {
  const section = root.getElementById('frame-panels');
  const tabs = root.getElementById('frame-panel-tabs');
  const area = root.getElementById('file-preview');
  setAttribute(tabs, 'aria-label', message('chat.preview'));
  const open = new Map();
  let active;

  function show(key, opener) {
    for (const [name, entry] of open) {
      const selected = name === key;
      entry.panel.hidden = !selected;
      entry.tab.setAttribute('aria-selected', String(selected));
      entry.tab.tabIndex = selected ? 0 : -1;
    }
    active = key;
    section.hidden = false;
    const entry = open.get(key);
    entry.opener = opener ?? entry.opener;
    entry.heading.focus({ preventScroll: true });
    entry.panel.scrollIntoView({ block: 'nearest' });
  }

  function close(key) {
    const entry = open.get(key);
    if (!entry) return;
    open.delete(key);
    entry.abort.abort();
    entry.onClose?.();
    entry.panel.remove();
    entry.item.remove();
    if (active === key) {
      const next = [...open.keys()].at(-1);
      if (next) show(next);
      else {
        active = undefined;
        section.hidden = true;
      }
    }
    if (entry.opener?.isConnected) entry.opener.focus();
  }

  function openPanel(key, title, opener, onClose) {
    if (open.has(key)) {
      show(key, opener);
      return open.get(key).preview;
    }
    const abort = new AbortController();
    const panel = document.createElement('div');
    panel.className = 'knowledge feature-preview';
    panel.setAttribute('role', 'tabpanel');
    const heading = document.createElement('h2');
    heading.tabIndex = -1;
    setText(heading, title);
    const body = document.createElement('div');
    body.className = 'preview-body';
    panel.append(heading, body);
    const item = document.createElement('span');
    const tab = document.createElement('button');
    tab.type = 'button';
    tab.setAttribute('role', 'tab');
    const label = document.createElement('span');
    setText(label, title);
    tab.append(label);
    tab.addEventListener('click', () => show(key));
    const dismiss = document.createElement('button');
    dismiss.type = 'button';
    dismiss.className = 'close-tab';
    dismiss.textContent = '×';
    setAttribute(dismiss, 'aria-label', message('chat.close-title-tab', { title }));
    dismiss.addEventListener('click', () => close(key));
    item.append(tab, dismiss);
    tabs.append(item);
    area.append(panel);
    const preview = {
      body, heading, signal: abort.signal,
      close: () => close(key),
      isActive: () => active === key,
      setTitle(value) {
        setText(heading, value);
        setText(label, value);
        setAttribute(dismiss, 'aria-label', message('chat.close-title-tab', { title: value }));
      },
    };
    open.set(key, { panel, heading, tab, item, abort, onClose, opener, preview });
    show(key, opener);
    return preview;
  }

  root.addEventListener('keydown', event => {
    if (event.key === 'Escape' && active && area.contains(root.activeElement)) close(active);
  });
  return openPanel;
}
