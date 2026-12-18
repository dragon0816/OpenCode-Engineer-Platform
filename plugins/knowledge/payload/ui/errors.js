// What a failure means for the person, in plain words (design §6.2 error codes, §3.5 knowledge-service refusals,
// §2.4 helper failures). Every text comes from the page's own catalogues.
import { bytes } from './dom.js';
import { locale, t } from './i18n.js';

const translate = t;

/** A helper's readiness reason (helpers.list) as a short phrase. */
export function helperReason(reason) {
  switch (reason) {
    case 'disabled': return t('helper.reason.disabled');
    case 'missing': return t('helper.reason.missing');
    case 'signed-out': return t('helper.reason.signedOut');
    case 'checking': return t('helper.reason.checking');
    case 'probe-failed': return t('helper.reason.probeFailed');
    case 'probe-timeout': return t('helper.reason.probeTimeout');
    default: return t('helper.reason.unavailable');
  }
}

export const processorName = id => ({
  gateway: t('processor.gateway'), 'claude-code': t('processor.claudeCode'), codex: t('processor.codex'),
})[id] ?? id;

// service-refused reasons as core sends them (design §6.2, core B): too-large (with limit in bytes), non-fast-forward,
// secret (the service's secret scan), service-outdated (a server from before kind "repo") and refused.
function serviceRefused(params) {
  switch (params.reason) {
    case 'too-large': return params.limit ? t('error.service.size', { limit: bytes(Number(params.limit)) }) : t('error.service.sizeUnknown');
    case 'non-fast-forward': return t('error.service.behind');
    case 'secret': return t('error.service.secret');
    case 'service-outdated': return t('error.service.outdated');
    default: return t('error.service.otherPlain');
  }
}

// service-unavailable issues (core's knowledge-service client) the person can do something about. Everything else is
// "cannot be used right now"; none of them blocks the knowledge bases on this computer, and every text says so.
// service-protocol is what an older knowledge service answers to the 1.0.66 calls (it lists no kind "repo").
const outdatedIssues = new Set(['service-protocol', 'service-bi-only', 'service-repository', 'service-outdated']);
const certificateIssues = new Set(['service-certificate', 'service-pin-changed']);

function serviceUnavailable(issue) {
  if (outdatedIssues.has(issue)) return t('error.service.outdated');
  if (certificateIssues.has(issue)) return t('error.service.certificate');
  if (issue === 'identity-changed') return t('error.service.changed');
  if (issue === 'service-marketplace-account') return t('error.service.account');
  return t('error.service.unavailable');
}

/** A code safe to show as a reference: a short lowercase token, never a message or JSON. */
const shortCode = value => {
  const text = String(value ?? '');
  return /^[a-z][a-z0-9-]{0,40}$/.test(text) ? text : 'failed';
};

// 5 測試 never changes the knowledge base, so its messages do not say 「知識庫沒有改變」 (1.0.4): these keys have a
// test twin with only the plain reason. An error is a test-stage error when describe gets { test: true } or the error
// carries scope 'test' (testError).
const testTwins = {
  'error.model': 'test.error.model', 'error.cancelled': 'test.error.cancelled', 'error.timedOut': 'test.error.timedOut',
  'error.other': 'test.error.other', 'error.helper.unavailable': 'test.error.helper.unavailable',
  'error.helper.secret': 'test.error.helper.secret', 'error.helper.inputLimit': 'test.error.helper.inputLimit',
  'error.helper.timeout': 'test.error.helper.timeout', 'error.helper.output': 'test.error.helper.output',
  'error.helper.outputInvalid': 'test.error.helper.outputInvalid', 'error.helper.failed': 'test.error.helper.failed',
};

/** A copy of `error` that describe() words as a 5 測試 error. */
export const testError = error => ({ code: error?.code, params: error?.params ?? {}, scope: 'test' });

/**
 * { text, action? } for a CoreError. action is 'discard' (repo-dirty), 'reload' (repo-changed), 'connect' (signed out of
 * the knowledge service), 'pull' (the service is ahead), 'git' (Git missing) or 'helper' (re-check helpers).
 * `test`: the error comes from 5 測試 (see testTwins).
 */
export function describe(error, { test = error?.scope === 'test' } = {}) {
  const params = error?.params ?? {};
  const t = (key, values) => translate(test && Object.hasOwn(testTwins, key) ? testTwins[key] : key, values);
  switch (error?.code) {
    case 'git-missing': return { text: t('git.missing'), action: 'git' };
    case 'repo-dirty': return { text: t('error.repoDirty'), action: 'discard' };
    case 'repo-changed': return { text: t('error.repoChanged'), action: 'reload' };
    case 'repo-diverged': return { text: t('error.repoDiverged') };
    case 'service-refused': {
      const text = serviceRefused(params);
      return params.reason === 'non-fast-forward' ? { text, action: 'pull' } : { text };
    }
    case 'service-signed-out': return { text: t('error.service.signedOut'), action: 'connect' };
    case 'service-unreachable': return { text: t('error.service.unreachable') };
    case 'service-unavailable': return { text: serviceUnavailable(String(params.issue ?? '')) };
    case 'repo-invalid': return { text: t('error.repoInvalid') };
    case 'repo-exists': return { text: t('error.repoExists') };
    case 'repo-undo-unavailable': return { text: t('undo.nothing') };
    case 'repo-failed': return { text: t('error.repoFailed') };
    case 'helper-missing': return { text: t('error.helper.missing', { helper: processorName(params.helper) }), action: 'helper' };
    case 'helper-signed-out': return { text: t('error.helper.signedOut', { helper: processorName(params.helper) }), action: 'helper' };
    case 'helper-failed': return { text: helperFailure(params, t), action: params.failure === 'unavailable' ? 'helper' : undefined };
    case 'index-unavailable': return { text: t('error.indexUnavailable') };
    case 'cancelled': return { text: t('error.cancelled') };
    // 建立 made the knowledge base, but putting it on the knowledge service failed (list.js); the cause keeps its action.
    case 'create-service-failed': {
      const cause = describe(params.error);
      return { text: t('create.serviceFailed', { reason: cause.text }), action: cause.action };
    }
    case 'timed-out': return { text: t('error.timedOut') };
    case 'runtime-busy': case 'bridge-busy': return { text: t('error.busy') };
    case 'bridge-closed': return { text: t('error.closed') };
    case 'context-too-long': case 'model-unavailable': return { text: t('error.model') };
    case 'identity-changed': return { text: t('error.service.changed') };
    case 'text-unavailable': return { text: t('card.rawMissing') };
    case 'cards-rejected': return { text: t('error.cardsRejected') };
    case 'cards-none': return { text: t('error.cardsNone') };
    // 1.0.6: every raw file came back empty; 'builtin' offers 改用內建通用 Skill 重新擷取 (not when it is in use).
    case 'cards-empty': return params.builtin ? { text: t('error.cardsEmptyBuiltin') } : { text: t('error.cardsEmpty'), action: 'builtin' };
    // 1.0.6: a 5 測試 answer that was empty or only a placeholder (「Your answer.」).
    case 'answer-empty': return { text: t('test.error.answerEmpty') };
    case 'answer-placeholder': return { text: t('test.error.answerPlaceholder') };
    default: return { text: t('error.other', { code: shortCode(error?.code) }) };
  }
}

function helperFailure(params, t) {
  const helper = processorName(params.helper);
  switch (params.failure) {
    case 'unavailable': return t('error.helper.unavailable', { helper, reason: helperReason(params.reason) });
    case 'secret': return t('error.helper.secret', { helper });
    case 'input-limit': return t('error.helper.inputLimit', { helper });
    case 'timeout': return t('error.helper.timeout', { helper });
    case 'output-missing': return t('error.helper.output', { helper });
    case 'output-invalid': return t('error.helper.outputInvalid', { helper });
    default: return t('error.helper.failed', { helper });
  }
}

/** A rejected file or card (worker reason code + params, design §2.2–§2.4) in the page's language; else its text. */
export function rejection(item) {
  const params = item?.params ?? {};
  switch (item?.code) {
    case 'image-format': return t('reason.imageFormat');
    case 'no-text': return params.warning ? t('reason.noTextWarning', { warning: ocrWarning(params.warning) }) : t('reason.noText');
    case 'format-unsupported': return t('reason.formatUnsupported');
    case 'raw-missing': return t('reason.rawMissing', { sha: String(params.sha256 ?? '').slice(0, 4) });
    case 'tag-required': return t('reason.tagRequired', { tag: String(params.tag ?? '') });
    case 'tag-value': return t('reason.tagValue', { tag: String(params.tag ?? ''), value: String(params.value ?? '') });
    case 'section-missing': return t('reason.sectionMissing', { section: String(params.section ?? '') });
    case 'header-invalid': return params.line ? t('reason.headerLine', { line: String(params.line) }) : t('reason.header');
    case 'paragraph-too-long': return t('reason.paragraphTooLong');
    case 'skill-mismatch': return t('reason.skillMismatch');
    default: return reasonText(item?.reason) || t('reason.other');
  }
}

// The worker's reason is a dict { code, params, en, 'zh-TW' } (kbapp/reasons.py); older answers may carry a string.
function reasonText(reason) {
  if (!reason) return '';
  if (typeof reason !== 'object') return String(reason);
  const text = reason[locale()] ?? reason.en;
  return typeof text === 'string' ? text : '';
}

/** The OCR call's warning (design §2.4, owner C2) as a short phrase. */
export function ocrWarning(warning) {
  switch (warning) {
    case 'local-unavailable': return t('ocr.localUnavailable');
    case 'vision-budget': return t('ocr.visionBudget');
    default: return String(warning);
  }
}
