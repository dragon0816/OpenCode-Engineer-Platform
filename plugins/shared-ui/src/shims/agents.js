// The one helper the builder needs from apps/web/src/agents.js, kept equal to it (tests/contract/application-builder-ui.test.ts).
import { message } from '../../../../apps/web/src/i18n.js';

function builtinText(agent, field, label, original = '') {
  return agent?.builtin && (!agent[field] || agent[field] === original) ? label : agent?.[field] || '';
}

export function agentName(agent) {
  if (!agent) return message('agents.main');
  return agent.builtin === 'bi' ? builtinText(agent, 'name', message('agents.bi'), 'BI 資料處理') :
    builtinText(agent, 'name', message('agents.main'));
}
