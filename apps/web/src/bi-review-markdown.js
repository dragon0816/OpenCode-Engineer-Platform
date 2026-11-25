import { errorText } from './api.js';
import { domainOptions } from './bi-inspection.js';
import { button, cardEditor, element } from './bi-markdown-editor.js';
import { sourceLocation, sourceSegment } from './bi-source-passage.js';
import { joinText, message, optionText, setText } from './i18n.js';

function field(parent, title, input) {
  const label = element('label', title);
  label.append(input);
  parent.append(label);
  return input;
}

export async function reviewMarkdownEditor(container, form, item, row, tab, controls, state, title, notice) {
  try {
    const { document: initial, editable, sources, domains } = await controls.cardMarkdown(item.id, row.edit);
    if (!container.isConnected || tab.signal.aborted) return;
    const fields = Object.keys(initial.fields);
    const named = item.assigned[0];
    const sourceList = new Map(sources.map((source, index) => [source.id, { ...source, segment: sourceSegment(source.id),
      previous: sources[index - 1]?.id, next: sources[index + 1]?.id }]));
    const editor = cardEditor({
      initial, fields, domains, title, notice, editable, panel: tab, form, actionPending: controls.busy,
      modeChanged: mode => { state.formCard = mode ? item.id : undefined; },
      getPassage: (id = sources[0]?.id) => sourceList.get(id),
      saveCard: markdown => controls.saveMarkdown(item.id, row.edit, markdown),
    });
    if (editable) {
      const settings = element('section');
      settings.className = 'bi-settings';
      const title = field(settings, message('review.title'), element('input'));
      title.value = initial.title;
      const domain = field(settings, message('biBuilder.domain'), element('select'));
      domain.append(...domainOptions(domains));
      domain.value = initial.domain ?? named;
      const note = field(settings, message('biMarkdown.body'), element('textarea'));
      note.value = initial.body;
      const inputs = fields.map(name => {
        const value = field(settings, name, element('textarea'));
        value.value = typeof initial.fields[name] === 'string' ? initial.fields[name] : JSON.stringify(initial.fields[name]);
        const quotes = initial.quotes.filter(item => item.field === name).map(item => {
          const group = element('div');
          const quote = field(group, message('biMarkdown.evidenceField'), element('textarea'));
          quote.value = item.quote;
          const source = field(group, message('cards.source-passage'), element('select'));
          for (const entry of sources) source.append(optionText(joinText([entry.ref, sourceLocation(entry.locator, { sourceId: entry.id })]), entry.id));
          source.value = item.source;
          settings.append(group);
          return () => ({ ...item, source: source.value, locator: sourceList.get(source.value).locator, quote: quote.value,
            start: item.quote === quote.value && item.source === source.value ? item.start : undefined });
        });
        return { name, value, quotes };
      });
      const save = button(message('biMarkdown.verify'), () => {
        const values = inputs.map(({ name, value }) => [name, typeof initial.fields[name] !== 'string' &&
          value.value === JSON.stringify(initial.fields[name]) ? initial.fields[name] : value.value]);
        void editor.commit({ ...initial, title: title.value, domain: domain.value, body: note.value,
          fields: Object.fromEntries(values), quotes: inputs.flatMap(item => item.quotes.map(read => read())) }, true);
      }, 'save-form');
      settings.append(save);
      form.prepend(settings);
    }
    container.replaceChildren(editor.root);
    if (state.formCard === item.id) editor.root.querySelector('[data-bi-markdown="toggle-form"]').click();
  } catch (error) {
    if (!container.isConnected || tab.signal.aborted) return;
    setText(container, errorText(error));
    form.hidden = false;
    container.append(form);
  }
}
