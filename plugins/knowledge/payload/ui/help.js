// The app's own help (design §1 「? 說明」): shown inside the page in the page's language. Paragraphs are separated by
// a line break in the catalogue.
import { h } from './dom.js';
import { t } from './i18n.js';
import { dialog } from './dialogs.js';

const sections = [
  ['start', 'help.start.title', 'help.start.body'],
  ['raw', 'help.raw.title', 'help.raw.body'],
  ['scans', 'help.scans.title', 'help.scans.body'],
  ['cards', 'help.cards.title', 'help.cards.body'],
  ['results', 'help.results.title', 'help.results.body'],
  ['test', 'help.test.title', 'help.test.body'],
  ['undo', 'help.undo.title', 'help.undo.body'],
  ['skill', 'help.skill.title', 'help.skill.body'],
  ['service', 'help.service.title', 'help.service.body'],
  ['git', 'help.git.title', 'help.git.body'],
];

export function openHelp(section = 'start') {
  document.getElementById('help-dialog')?.close();
  const contents = h('nav', { 'aria-label': t('help.contents') }, h('ul', { class: 'plain help-toc' },
    sections.map(([id, title]) => h('li', {}, h('button', { type: 'button', class: 'link', dataset: { section: id }, onclick: () => {
      const target = document.getElementById('help-' + id);
      target?.scrollIntoView({ block: 'start' });
      target?.focus();
    } }, t(title))))));
  const body = sections.map(([id, title, text]) => h('section', { id: 'help-' + id, tabindex: '-1', class: 'help-section' },
    h('h3', {}, t(title)), t(text).split('\n').map(paragraph => h('p', {}, paragraph))));
  const box = dialog('help-dialog', t('help.title'), [contents, h('div', { class: 'help-body' }, body)],
    [h('button', { type: 'button', value: 'cancel', id: 'help-close' }, t('action.close'))]);
  box.element.classList.add('help');
  box.open(box.element.querySelector('#help-close'));
  const target = document.getElementById('help-' + section);
  if (target && section !== 'start') { target.scrollIntoView({ block: 'start' }); target.focus(); }
}
