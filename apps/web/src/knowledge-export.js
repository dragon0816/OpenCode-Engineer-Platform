import { errorText, request } from './api.js';
import { message, setText } from './i18n.js';

const endpoint = '/api/capabilities/knowledge/export';

function element(tag, text) {
  const node = document.createElement(tag);
  if (text) setText(node, text);
  return node;
}

function checkbox(label, id) {
  const control = element('input');
  control.type = 'checkbox';
  control.id = id;
  const field = element('label');
  field.className = 'capability-consent';
  field.append(control, element('span', label));
  return { control, field };
}

export async function openKnowledgeExport(openPanel, edition, opener) {
  const { body, signal } = openPanel('knowledge-export', message('knowledge.export'), opener);
  const status = element('p', message('ui.loading-2'));
  status.setAttribute('role', 'status');
  body.replaceChildren(status);
  try {
    const preview = await request(endpoint + '-preview', { data: edition, signal });
    if (signal.aborted) return;
    const include = checkbox(message('knowledge.export-originals'), 'knowledge-export-originals');
    const confidential = checkbox(message('knowledge.export-confirm-confidential'), 'knowledge-export-confirm-confidential');
    const download = element('button', message('knowledge.export-download'));
    download.type = 'button';
    download.id = 'knowledge-export-download';
    download.className = 'button-primary';
    download.disabled = preview.confidential;
    confidential.control.addEventListener('change', () => { download.disabled = !confidential.control.checked; });
    download.addEventListener('click', async () => {
      download.disabled = true;
      setText(status, message('capabilities.working'));
      try {
        const result = await request(endpoint, { data: { ...edition, includeOriginals: include.control.checked,
          confirmConfidential: confidential.control.checked }, signal, download: true });
        if (signal.aborted) return;
        const link = element('a');
        link.href = URL.createObjectURL(result.blob);
        link.download = result.name;
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
        setText(status, message('knowledge.export-ready'));
      } catch (error) { if (!signal.aborted) setText(status, errorText(error)); }
      finally { download.disabled = preview.confidential && !confidential.control.checked; }
    });
    const title = element('h3', preview.title);
    title.dataset.uiContent = '';
    body.replaceChildren(title, element('p', message('knowledge.release-version', { version: edition.revision })));
    if (preview.originalCount) body.append(include.field);
    if (preview.confidential) body.append(confidential.field);
    body.append(download, status);
    status.replaceChildren();
  } catch (error) { if (!signal.aborted) setText(status, errorText(error)); }
}
