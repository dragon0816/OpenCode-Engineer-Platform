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
/** The external service a helper sends its input to (Codex, Claude Code, Cursor). */
export function helperProviderName(provider) {
  return helperLabels[provider] ?? provider;
}

export function helperAgentLabel({ id, label, provider }) {
  const providerName = helperLabels[provider] ?? provider;
  // An assistant without a name (the main assistant's is empty until the owner names it) shows as its provider, or its
  // id (TP401555 field test of KB 1.2.17: 「外部幫手：（Claude Code）」).
  if (!label?.trim()) return providerName || id || '';
  return message('biConvert.helperAgent', { name: label, provider: providerName });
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
  await drawOriginal(api, sourceView, run, data, signal);
}

/** Characters of a source's text shown in the raw-data view; the adapter already caps a text original. */
const originalTextLimit = 200_000;

// The original as the comparison view shows it: PDF pages, the sandboxed saved copy of an HTML page, a text file's own
// text, or for other formats the text OEP read from it. The bytes of a binary file are never put into the page.
// `explain` is the Knowledge-Base raw-data panel: it adds notes, caps the text and keeps its file list on errors. The
// BI Knowledge comparison view (`explain` false) shows the text as the adapter returns it and replaces it on errors.
async function drawOriginal(api, target, run, data, signal, explain = false) {
  try {
    if (run.source.originalPDF) {
      const [{ renderPDF }, response] = await Promise.all([import('./pdf-preview.js'), api.pdf(run.id, signal)]);
      await renderPDF(target, await response.arrayBuffer(), signal);
      return;
    }
    if (run.source.originalHTML) {
      await showSavedCopy(api, target, run.source.title || run.source.ref, run.id, signal);
      return;
    }
    let text = data.sourceText ?? '';
    if (explain) {
      if (data.projected) target.append(element('p', message('kbSources.raw-projected')));
      // Cut by the adapter (`sourceTruncated`, a text original over its byte limit) or here.
      if (data.sourceTruncated || text.length > originalTextLimit) {
        text = text.slice(0, originalTextLimit);
        const note = element('p', message('kbSources.raw-truncated', { count: text.length }));
        note.className = 'kb-raw-truncated';
        target.append(note);
      }
    }
    if (!data.projected) {
      const originalText = element('pre');
      originalText.textContent = text;
      target.append(originalText);
    } else appendConversionMarkdown(target, text, api, run.id, signal);
  } catch (error) {
    if (signal.aborted) return;
    const text = errorText(error, message('chat.could-not-load-the-preview'));
    if (explain) target.append(element('p', text));
    else setText(target, text);
  }
}

/** A read-only view of an imported source's original (Knowledge-Base 「檢視原始資料」). */
export async function showOriginalSource(api, target, run, signal) {
  const status = element('p', message('chat.loading-preview'));
  status.setAttribute('role', 'status');
  target.append(status);
  let data;
  try {
    data = await api.call('bi.compareconversion', { id: run.id }, signal);
  } catch (error) {
    if (!signal.aborted) setText(status, errorText(error, message('chat.could-not-load-the-preview')));
    return;
  }
  if (signal.aborted) return;
  status.remove();
  await drawOriginal(api, target, run, data, signal, true);
}
