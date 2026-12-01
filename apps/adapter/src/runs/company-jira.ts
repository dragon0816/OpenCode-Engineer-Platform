// Adapted from AEP integrations/jira.py and weekly_report/rules.py.
import { companyConnectorError, companyEndpoint, record, requireCompanySetting, rows, string, readConnectorResponse,
  type RecordValue } from './company-connectors.ts';

const optionalField = (value: unknown) => {
  const field = string(value, 100);
  if (!/^[a-z][a-z\d_]*$/i.test(field)) throw companyConnectorError();
  return field;
};

export function jiraSettings(value: unknown) {
  const config = record(value);
  const endpoint = companyEndpoint(requireCompanySetting(config, 'endpoint', 'weekly.jira.endpoint')).replace(/\/+$/, '');
  const mode = requireCompanySetting(config, 'mode', 'weekly.jira.mode');
  const auth = config.auth ?? 'bearer';
  const jql = string(requireCompanySetting(config, 'jql', 'weekly.jira.jql'), 3000).trim();
  const offsetMinutes = config.offsetMinutes ?? 0;
  if (!jql || /\border\s+by\b/i.test(jql) || mode !== 'cloud' && mode !== 'data-center' ||
      auth !== 'bearer' && auth !== 'basic' || typeof offsetMinutes !== 'number' || !Number.isInteger(offsetMinutes) ||
      Math.abs(offsetMinutes) > 840) throw companyConnectorError();
  const map = record(config.fields ?? {});
  const fields = Object.fromEntries(['company', 'sales', 'account', 'instruments'].flatMap(name =>
    Object.hasOwn(map, name) ? [[name, optionalField(map[name])]] : []));
  return { endpoint, mode, auth, jql, offsetMinutes, fields,
    credential: string(requireCompanySetting(config, 'credential', 'weekly.jira.credential')) };
}

function display(value: unknown): string {
  if (Array.isArray(value)) return value.map(display).filter(Boolean).join(', ');
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return String(value);
  if (!value || typeof value !== 'object') return '';
  const object = record(value);
  const text = object.displayName ?? object.name ?? object.value ?? object.key;
  return typeof text === 'string' ? text : '';
}

export async function readJira(config: ReturnType<typeof jiraSettings>, transport: typeof fetch, authorization: string,
  input: RecordValue, signal: AbortSignal) {
  const base = config.endpoint + '/rest/api/' + (config.mode === 'cloud' ? '3/' : '2/');
  const request = async (path: string, body?: unknown) => readConnectorResponse(await transport(base + path, {
    method: body ? 'POST' : 'GET', redirect: 'error', headers: { Accept: 'application/json',
      Authorization: authorization, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}), signal,
  }));
  const { since, until, limit } = input;
  if (typeof since !== 'string' || typeof until !== 'string' || ![since, until].every(day => /^20\d{2}-\d{2}-\d{2}$/.test(day)) ||
      typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw companyConnectorError();
  const nextDay = new Date(Date.parse(until) + 86_400_000).toISOString().slice(0, 10);
  const jql = `(${config.jql}) AND updated >= "${since}" AND updated < "${nextDay}" ORDER BY updated DESC, key ASC`;
  const fields = [...new Set(['summary', 'status', 'assignee', ...Object.values(config.fields)])];
  const found: RecordValue[] = [];
  let token: string | undefined;
  const tokens = new Set<string>();
  for (let page = 0; page <= limit && found.length <= limit; page++) {
    const cloud = config.mode === 'cloud';
    const reply = record(await request(cloud ? 'search/jql' : 'search', { jql, fields,
      maxResults: Math.min(50, limit + 1 - found.length),
      ...(cloud ? token ? { nextPageToken: token } : {} : { startAt: found.length }) }));
    const batch = rows(reply.issues, 100, record);
    found.push(...batch);
    if (found.length > limit) break;
    if (cloud) {
      if (reply.isLast === true || !reply.nextPageToken) break;
      token = string(reply.nextPageToken, 2048);
      if (!batch.length || tokens.has(token)) throw companyConnectorError();
      tokens.add(token);
    } else {
      if (typeof reply.total !== 'number' || !Number.isSafeInteger(reply.total) || reply.total < 0) throw companyConnectorError();
      if (found.length >= reply.total) break;
      if (!batch.length) throw companyConnectorError();
    }
  }
  let capped = found.length > limit;
  const items = [];
  for (const issue of found.slice(0, limit)) {
    const key = string(issue.key, 200);
    if (!/^[a-z][a-z\d_]*-\d+$/i.test(key)) throw companyConnectorError();
    const values = record(issue.fields);
    const comments: { created: unknown; body: unknown }[] = [];
    let startAt = 0;
    while (startAt < 150) {
      const reply = record(await request('issue/' + encodeURIComponent(key) + '/comment?' +
        new URLSearchParams({ startAt: String(startAt), maxResults: String(Math.min(50, 150 - startAt)), orderBy: '-created' })));
      if (typeof reply.total !== 'number' || !Number.isSafeInteger(reply.total) || reply.total < 0) throw companyConnectorError();
      const batch = rows(reply.comments, 50, record);
      comments.push(...batch.map(comment => ({ created: comment.created, body: comment.body })));
      startAt += batch.length;
      if (startAt >= reply.total) break;
      if (!batch.length) throw companyConnectorError();
      if (startAt >= 150) capped = true;
    }
    const instruments = values[config.fields.instruments];
    items.push({ key, summary: display(values.summary), status: display(values.status), assignee: display(values.assignee),
      company: display(values[config.fields.company]), sales: display(values[config.fields.sales]),
      account: display(values[config.fields.account]),
      instruments: (Array.isArray(instruments) ? instruments.map(display) : [display(instruments)]).filter(Boolean),
      url: config.endpoint + '/browse/' + encodeURIComponent(key), comments });
  }
  return { items, capped, offsetMinutes: config.offsetMinutes };
}
