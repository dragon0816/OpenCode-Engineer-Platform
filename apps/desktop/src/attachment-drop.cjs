const { webUtils } = require('electron');

// Only forward OS-backed drops on the OEP workbench. Synthetic and browser files use normal uploads.
window.addEventListener('drop', (event) => {
  if (!event.isTrusted || location.protocol !== 'http:' || location.hostname !== '127.0.0.1' || location.pathname !== '/' ||
      !event.target.closest?.('#chat-view') || event.target.closest('dialog')) return;
  const paths = Array.from(event.dataTransfer?.files ?? [], (file) => webUtils.getPathForFile(file));
  if (!paths.length || paths.some((path) => !path)) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  event.target.dispatchEvent(new CustomEvent('oep-desktop-drop', { bubbles: true, detail: JSON.stringify(paths) }));
}, true);
