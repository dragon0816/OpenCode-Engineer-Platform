import { initializeLocale, message, setText, t } from './i18n.js';
import { loadBootstrap, request } from './api.js';
import { renderHTML } from './document-preview.js';

initializeLocale();
const title = t('preview.htmlDocument');
document.title = `${title} · OEP`;
const body = document.getElementById('document-preview');
const path = location.hash.slice(1);
const signal = new AbortController().signal;
// Standalone views may read only the same paired attachment, output and reference routes as the panel.
const sessionDocument = /^\/api\/(?:projects\/[a-z\d_-]+\/|agents\/[a-z\d_-]+(?:\/workspaces\/[a-z\d_-]+)?\/)?sessions\/[a-f\d-]+\/(?:attachments\/[a-f\d-]+\/preview|references\/[a-f\d-]+\/document|external-files\/[a-f\d-]+\/\d{1,3})$/;
const delegationDocument = /^\/api\/delegations\/[a-f\d-]+\/files\/[a-f\d-]+\/preview$/;
try {
  if (!(sessionDocument.test(path) || delegationDocument.test(path))) throw new Error('Invalid preview path');
  await loadBootstrap();
  await renderHTML(body, await request(path, { raw: true, signal }), title, signal);
} catch { setText(body, message('chat.could-not-preview-this-file-download-it')); }
