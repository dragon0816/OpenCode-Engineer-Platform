// The one helper the builder needs from apps/web/src/external-helpers.js, kept equal to it
// (tests/contract/application-builder-ui.test.ts).
import { message, optionText, setText } from '../../../../apps/web/src/i18n.js';

const node = (tag, text) => {
  const element = document.createElement(tag);
  if (text !== undefined) setText(element, text);
  return element;
};

export function gatewayModelOption(alias, notes, label = alias) {
  const option = optionText(label, alias);
  const { note, mappedModel } = notes?.[alias] ?? {};
  const annotation = note ?? mappedModel;
  if (annotation && annotation !== alias) {
    const hint = node('span', note == null ? message('model.mapped-to', { model: mappedModel }) : ' · ' + note);
    hint.className = 'model-annotation';
    hint.dataset.uiContent = '';
    option.append(hint);
  }
  return option;
}
