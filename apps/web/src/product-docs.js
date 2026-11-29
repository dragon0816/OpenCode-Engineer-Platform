import { request, errorText } from './api.js';
import { message, setText } from './i18n.js';
import { appendMarkdown } from './markdown.js';

export function bindProductDocs() {
  const find = id => document.getElementById(id);
  const dialog = find('product-docs');
  document.body.append(dialog);
  const pick = find('product-docs-section');
  const content = find('product-docs-content');
  const status = find('product-docs-status');
  let corpus;
  let cited;
  const key = section => section.docId + '/' + section.sectionId;
  function render() {
    content.replaceChildren();
    const section = corpus?.sections.find(entry => key(entry) === pick.value);
    if (!section) return;
    const heading = document.createElement('h3');
    heading.textContent = section.heading;
    content.append(heading);
    appendMarkdown(content, section.content);
  }
  pick.addEventListener('change', render);
  async function open(citation) {
    cited = citation;
    if (!dialog.open) dialog.showModal();
    try {
      corpus ??= await request('/api/product-docs');
      pick.replaceChildren(...corpus.sections.map(section =>
        new Option(section.title + ' · ' + section.heading, key(section))));
      if (cited && corpus.sections.some(section => key(section) === cited.key)) pick.value = cited.key;
      setText(status, cited && cited.release !== corpus.release ?
        message('productDocs.older', { cited: cited.release, current: corpus.release }) :
        message('productDocs.version', { version: corpus.release }));
      render();
    } catch (error) { setText(status, errorText(error)); }
  }
  find('open-product-docs').addEventListener('click', () => void open());
  return hash => {
    const match = /^#oep-doc=(\d+\.\d+\.\d+)\/([a-z0-9-]+\/[a-z0-9-]+)$/.exec(hash);
    if (match) void open({ release: match[1], key: match[2] });
  };
}
