// Stands in for apps/web/src/api.js inside the Application frame. The builder's few direct workbench requests map to the
// host methods that serve them (app-frame.js); everything else goes through the runtime methods the manifest grants.
import { getLocale, hasMessage, joinText, LocalizedError, message, resolveText } from '../../../../apps/web/src/i18n.js';
import { call } from '../host.js';

export class RequestError extends LocalizedError {
  constructor(status, text, detail) {
    super(text);
    this.status = status;
    this.detail = detail;
  }
}

// serverText and errorText are the workbench's (apps/web/src/api.js), so errors read the same in both builders.
export function serverText(detail, fallback) {
  const key = 'server.' + detail?.code;
  const params = detail?.params;
  const localized = params?.mainProject === 1 ? { ...params, project: message('agents.main') } : params;
  return hasMessage(key) ? message(key, localized) : errorText(detail?.text, fallback);
}

export function errorText(error, fallback = message('api.could-not-complete-the-operation-try-again')) {
  if (typeof error === 'function') return error;
  if (error instanceof LocalizedError) return error.localizedText;
  const text = typeof error === 'string' ? error : error?.message;
  return typeof text === 'string' && /\p{Script=Han}/u.test(text) ? () => getLocale() === 'zh-TW' ? text : resolveText(fallback) : fallback;
}

const routes = {
  '/api/knowledge/reviews': data => ['reviews.action', data],
  '/api/knowledge/card-markdown/preview': data => ['knowledge.cardpreview', data],
  '/api/knowledge/conversion-passage': data => ['knowledge.passage', data],
  '/api/preview/open': data => ['nav.external', data],
  '/api/knowledge/sources': ({ kind, ...data }) => kind === 'service' ? ['sources.service', data] : undefined,
};

export async function request(path, { data, signal } = {}) {
  const route = routes[path]?.(data ?? {});
  if (!route) throw new RequestError(0, joinText([message('api.could-not-complete-the-operation-try-again')]));
  return call(route[0], route[1], { signal });
}
