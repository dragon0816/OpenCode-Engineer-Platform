import { errorText, serverText } from './api.js';
import { appendConversionMarkdown } from './bi-markdown-editor.js';
import { showSavedCopy } from './bi-source-passage.js';
import { message, optionText, setText } from './i18n.js';

const builtin = 'bi-document-convert';
const helperLabels = { codex_cli: 'Codex', claude_code: 'Claude Code', cursor_agent: 'Cursor' };
const checkLabels = {
  coverage: detail => message('biConvert.issue.coverage', { detail }),
  table: detail => message('biConvert.issue.table', { detail }),
  link: detail => message('biConvert.issue.link', { detail }),
  asset: detail => message('biConvert.issue.asset', { detail }),
  limit: detail => message('biConvert.issue.limit', { detail }),
  video: detail => message('biConvert.issue.video', { detail }),
  'visual-reference': detail => message('biConvert.issue.visualReference', { detail }),
  'images-skipped': detail => message('biConvert.issue.imagesSkipped', { detail }),
  'projection-unavailable': () => message('biConvert.issue.projectionUnavailable'),
  'agent-skipped': () => message('biConvert.issue.agentSkipped'),
  'unsupported': detail => message('biConvert.issue.unsupported', { detail }),
  'office-projection': () => message('biConvert.issue.officeProjection'),
  markup: detail => message('biConvert.issue.markup', { detail }),
  'unsafe-markup': detail => message('biConvert.issue.unsafeMarkup', { detail }),
  'script-failed': detail => message('biConvert.issue.scriptFailed', { detail }),
  'script-output': detail => message('biConvert.issue.scriptOutput', { detail }),
};

/** The label a helper has under 轉換助理 and 助理擷取: its agent name and the provider that receives the text. */
export function helperAgentLabel({ label, provider }) {
  return message('biConvert.helperAgent', { name: label, provider: helperLabels[provider] ?? provider });
}

export function canAcknowledgeConversion(run) {
  const issues = run.conversionIssues ?? [];
  return run.state === 'needs-attention' && run.stage === 'convert' && issues.some(({ severity }) => severity === 'warning') &&
    issues.every(({ code, severity }) => severity || code === 'agent-skipped');
}

function element(tag, text) {
  const node = document.createElement(tag);
  if (text !== undefined) setText(node, text);
  return node;
}

export function conversionControls(scope) {
  const group = element('div');
  group.className = 'bi-settings';
  const skill = element('select');
  const agent = element('select');
  for (const [name, select, text] of [['skill', skill, message('biConvert.skill')], ['agent', agent, message('biConvert.agent')]]) {
    select.id = 'bi-builder-convert-' + scope + '-' + name;
    const label = element('label', text);
    label.htmlFor = select.id;
    group.append(label, select);
  }
  return {
    group,
    read: () => ({ skill: skill.value, agent: agent.value }),
    selectSkill: id => { skill.value = id; },
    update(options, choice, inherit) {
      const skills = options.skills.map(({ id, name }) => [id, id === builtin ? message('biConvert.builtin') : name]);
      const agents = [['local', message('biConvert.scriptOnly')], ...options.agents.map(({ id, label, provider }) => [
        id, provider === 'gateway' ? label : helperAgentLabel({ label, provider }),
      ])];
      for (const [select, items, key, fallback] of [
        [skill, skills, 'skill', message('biConvert.builtin')], [agent, agents, 'agent', message('biConvert.scriptOnly')],
      ]) {
        const resolved = items.find(([id]) => id === options.effective[key])?.[1] ?? fallback;
        const blank = inherit ? message('biConvert.inherit', { name: resolved }) : fallback;
        select.replaceChildren(optionText(blank, ''), ...items.map(([id, label]) => optionText(label, id)));
        select.value = choice[key] ?? '';
      }
    },
  };
}

export function conversionCheckList(run, summary = false) {
  const group = element('div');
  if (run.helperIssue) {
    const reason = element('p', serverText({ code: run.helperIssue }));
    reason.dataset.reason = run.helperIssue;
    group.append(reason);
  }
  const all = run.conversionIssues ?? [];
  const warnings = all.filter(({ severity }) => severity === 'warning');
  const issues = summary ? warnings.slice(0, 3) : all.slice(0, 100);
  if (issues.length) {
    const list = element('ul');
    group.append(element('h4', summary ? message('biConvert.warningCount', { count: warnings.length }) : message('biConvert.checks')), list);
    for (const { code, detail } of issues) {
      const row = element('li', checkLabels[code]?.(detail) ?? detail);
      row.dataset.conversionCheck = code;
      list.append(row);
    }
  }
  return group;
}

export async function showConversionComparison(api, panel, run) {
  const { body, signal } = panel;
  const data = await api.call('bi.compareconversion', { id: run.id }, signal);
  signal.throwIfAborted();
  const grid = element('div');
  grid.className = 'bi-convert-compare';
  grid.dataset.biConvertCompare = '';
  const source = element('section');
  const converted = element('section');
  const sourceView = element('div');
  const markdownView = element('div');
  const original = run.source.originalPDF || run.source.originalHTML || !data.projected;
  source.append(element('h4', original ? message('biConvert.original') : message('biConvert.sourceProjection')), sourceView);
  converted.append(element('h4', message('biConvert.markdown')), markdownView);
  grid.append(source, converted);
  appendConversionMarkdown(markdownView, data.markdown, api, run.id, signal);
  const locations = data.manifest?.sections ?? [];
  if (locations.length) {
    const location = element('select');
    const label = element('label', message('biConvert.location'));
    location.id = 'bi-convert-location-' + run.id;
    label.htmlFor = location.id;
    location.append(optionText(message('biConvert.allSections'), ''),
      ...locations.map(({ locator }) => optionText(locator, locator)));
    body.append(label, location);
    location.addEventListener('change', () => {
      const unit = locations.find(({ locator }) => locator === location.value);
      markdownView.replaceChildren();
      appendConversionMarkdown(markdownView, unit && !data.edited ? data.markdown.slice(unit.start, unit.end) : data.markdown, api, run.id, signal);
      const pdfPage = /^page:(\d+)$/.exec(location.value)?.[1];
      const page = sourceView.querySelector('.pdf-page-index');
      if (page && pdfPage) {
        page.value = pdfPage;
        page.dispatchEvent(new Event('change'));
      }
    });
  }
  body.append(grid);
  try {
    if (run.source.originalPDF) {
      const [{ renderPDF }, response] = await Promise.all([import('./pdf-preview.js'), api.pdf(run.id, signal)]);
      await renderPDF(sourceView, await response.arrayBuffer(), signal);
    } else if (run.source.originalHTML) {
      await showSavedCopy(api, sourceView, run.source.title || run.source.ref, run.id, signal);
    } else if (!data.projected) {
      const originalText = element('pre');
      originalText.textContent = data.sourceText;
      sourceView.append(originalText);
    } else appendConversionMarkdown(sourceView, data.sourceText, api, run.id, signal);
  } catch (error) {
    if (!signal.aborted) setText(sourceView, errorText(error, message('chat.could-not-load-the-preview')));
  }
}
