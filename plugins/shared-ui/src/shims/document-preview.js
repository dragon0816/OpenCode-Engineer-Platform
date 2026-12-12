// Stands in for apps/web/src/document-preview.js inside the Application frame: the reader opens in the workbench
// (nav.open reader), because the frame may not load other pages. Rendering helpers are the workbench's own.
import { externalURL } from '../../../../apps/web/src/document-preview.js';
import { call } from '../host.js';

export { bindReaderLinks, externalURL, htmlFile, openBrowserLink, renderHTML } from '../../../../apps/web/src/document-preview.js';

export function openReader(_openPanel, value) {
  const url = externalURL(value);
  if (url) void call('nav.open', { target: 'reader', url }).catch(() => {});
}
