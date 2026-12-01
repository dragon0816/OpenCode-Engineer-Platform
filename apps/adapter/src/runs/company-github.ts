import { badCompanyInput, companyConnectorError, companyEndpoint, readConnectorResponse, record, requireCompanySetting, rows, string,
  type RecordValue } from './company-connectors.ts';

const repositoryPattern = /^[a-z\d][a-z\d-]{0,99}\/[a-z\d_][a-z\d_.-]{0,99}$/i;
const mappedFields = ['status', 'company', 'sales', 'account', 'instruments'] as const;
type Field = typeof mappedFields[number];

export function githubSettings(value: unknown, board: boolean) {
  const settings = record(value);
  const endpoint = companyEndpoint(settings.endpoint ?? 'https://api.github.com').replace(/\/$/, '');
  const graphql = companyEndpoint(settings.graphqlEndpoint ?? endpoint.replace(/\/api\/v3$/, '/api') + '/graphql');
  const offsetMinutes = settings.offsetMinutes ?? 0;
  if (typeof offsetMinutes !== 'number' || !Number.isInteger(offsetMinutes) || Math.abs(offsetMinutes) > 840) throw badCompanyInput();
  const repositories = rows(board ? settings.repositories ?? [] :
    requireCompanySetting(settings, 'repositories', 'weekly.github.repositories'), 100, value => {
    const repo = string(value, 201);
    if (!repositoryPattern.test(repo) || repo.endsWith('.')) throw badCompanyInput();
    return repo.toLowerCase();
  });
  const projectId = board ? string(requireCompanySetting(settings, 'projectId', 'weekly.github.projectId'), 256) : '';
  if (board && !/^[\w+=/-]+$/.test(projectId)) throw badCompanyInput();
  const fieldMap = record(settings.fields ?? {});
  const fields = Object.fromEntries(mappedFields.map(key => [key, string(fieldMap[key] ?? key[0].toUpperCase() + key.slice(1), 120)])) as Record<Field, string>;
  return { endpoint, graphql, offsetMinutes, repositories, projectId, fields,
    credential: string(requireCompanySetting(settings, 'credential', 'weekly.github.credential')) };
}

const projectQuery = 'query WeeklyProject($project: ID!, $cursor: String, $status: String!, $company: String!, $sales: String!, ' +
  '$account: String!, $instruments: String!) { node(id: $project) { ... on ProjectV2 { items(first: 50, after: $cursor) { ' +
  'pageInfo { hasNextPage endCursor } nodes { isArchived updatedAt ' +
  mappedFields.map(key => key + ': fieldValueByName(name: $' + key + ') { ... on ProjectV2ItemFieldTextValue { text } ' +
    '... on ProjectV2ItemFieldSingleSelectValue { name } ... on ProjectV2ItemFieldUserValue { users(first: 10) { nodes { login } } } }').join(' ') +
  ' content { __typename ... on Issue { ' + issueSelection() + ' } ... on PullRequest { ' + issueSelection() + ' } } } } } } }';

function issueSelection() {
  return 'number title state url updatedAt repository { nameWithOwner } assignees(first: 10) { nodes { login } }';
}

function safeDate(value: unknown) {
  const text = string(value, 40);
  const timestamp = Date.parse(text);
  if (!Number.isFinite(timestamp)) throw companyConnectorError();
  return timestamp;
}

function fieldText(value: unknown) {
  const item = record(value ?? {});
  if (item.users) return rows(record(item.users).nodes, 10, item => string(record(item).login ?? '', 100)).join(', ').slice(0, 120);
  return string(item.text ?? item.name ?? '', 2000).slice(0, 120);
}

type Issue = {
  repo: string; number: number; summary: string; url: string; status: string; assignee: string;
  company: string; sales: string; account: string; instruments: string[];
  updated: string; comments?: { created: string; body: string }[];
};

function issue(value: RecordValue, repo: string, fields?: RecordValue): Issue {
  if (!repositoryPattern.test(repo) || !Number.isSafeInteger(value.number) || Number(value.number) < 1) throw companyConnectorError();
  const assignees = value.assignees == null ? [] : fields ? record(value.assignees).nodes : value.assignees;
  const assignee = rows(assignees, 100, user => string(record(user).login ?? '', 120)).join(', ').slice(0, 120);
  return { repo, number: Number(value.number), summary: string(value.title, 512), url: string(value.urlForReport, 1024),
    status: fieldText(fields?.status) || string(value.state ?? '', 120), assignee,
    company: fieldText(fields?.company), sales: fieldText(fields?.sales), account: fieldText(fields?.account),
    instruments: fieldText(fields?.instruments).split(/[,;\n]/u).map(item => item.trim()).filter(Boolean).slice(0, 15),
    updated: string(value.updatedAt ?? value.updated_at, 40) };
}

export async function readGitHub(settings: ReturnType<typeof githubSettings>, transport: typeof fetch, token: string,
  input: RecordValue, signal: AbortSignal) {
  const since = safeDate(input.since) - settings.offsetMinutes * 60_000;
  const until = safeDate(input.until) + 86_400_000 - settings.offsetMinutes * 60_000;
  const limit = Number(input.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100 || since >= until) throw badCompanyInput();
  const first = new Date(since - 1000).toISOString();
  const get = async (url: string, body?: RecordValue) => {
    const response = await transport(url, { method: body ? 'POST' : 'GET', redirect: 'error', signal,
      headers: { Accept: 'application/json', Authorization: 'Bearer ' + token, ...(body && { 'Content-Type': 'application/json' }) },
      ...(body && { body: JSON.stringify(body) }) });
    const link = response.headers.get('link') ?? '';
    return { body: await readConnectorResponse(response), next: /rel="next"/.test(link) };
  };
  const issues: Issue[] = [];
  let capped = false;
  if (settings.projectId) {
    let cursor: string | null = null;
    for (let page = 0; page < 10; page++) {
      const response = record((await get(settings.graphql, { query: projectQuery,
        variables: { ...settings.fields, project: settings.projectId, cursor } })).body);
      if (response.errors !== undefined) throw companyConnectorError();
      const board = record(record(record(response.data).node).items);
      for (const node of rows(board.nodes, 50, record)) {
        const content = record(node.content ?? {});
        if (node.isArchived === true || !['Issue', 'PullRequest'].includes(String(content.__typename))) continue;
        if (Math.max(safeDate(node.updatedAt), safeDate(content.updatedAt)) < since) continue;
        const repo = string(record(content.repository).nameWithOwner, 201);
        issues.push(issue({ ...content, urlForReport: content.url }, repo, node));
      }
      const info = record(board.pageInfo);
      if (info.hasNextPage === false) break;
      if (info.hasNextPage !== true) throw companyConnectorError();
      if (issues.length > limit || page === 9) { capped = true; break; }
      const next = string(info.endCursor, 512);
      if (!next || next === cursor) throw companyConnectorError();
      cursor = next;
    }
  } else {
    const repo = string(input.github_repo, 201).toLowerCase();
    if (!repositoryPattern.test(repo) || !settings.repositories.includes(repo)) throw badCompanyInput();
    for (let page = 1; page <= 10; page++) {
      const query = new URLSearchParams({ state: 'all', sort: 'updated', direction: 'desc', since: first, per_page: '50', page: String(page) });
      const response = await get(settings.endpoint + '/repos/' + repo + '/issues?' + query);
      for (const item of rows(response.body, 50, record)) {
        if (item.pull_request !== undefined) continue;
        issues.push(issue({ ...item, urlForReport: item.html_url }, repo));
      }
      if (!response.next) break;
      if (issues.length > limit || page === 10) { capped = true; break; }
    }
  }
  let commentBytes = 0;
  async function addComments(item: Issue) {
    const comments: NonNullable<Issue['comments']> = [];
    for (let page = 1; page <= 3; page++) {
      const query = new URLSearchParams({ since: first, per_page: '50', page: String(page) });
      const response = await get(settings.endpoint + '/repos/' + item.repo + '/issues/' + item.number + '/comments?' + query);
      for (const comment of rows(response.body, 50, record)) {
        const when = safeDate(comment.created_at);
        if (when >= since && when < until) {
          const body = string(comment.body ?? '', 65_536);
          const clipped = body.slice(0, 16_000).toWellFormed();
          const bytes = Buffer.byteLength(clipped) + 64;
          if (body.length !== clipped.length || commentBytes + bytes > 48 * 1024) capped = true;
          if (commentBytes + bytes <= 48 * 1024) {
            commentBytes += bytes;
            comments.push({ created: string(comment.created_at, 40), body: clipped });
          }
        }
      }
      if (!response.next) return { ...item, key: item.repo + '#' + item.number, comments };
      if (page === 3) capped = true;
    }
    return { ...item, key: item.repo + '#' + item.number, comments };
  }
  const selected = issues.slice(0, limit);
  const items = [];
  for (let index = 0; index < selected.length; index += 5) {
    items.push(...await Promise.all(selected.slice(index, index + 5).map(addComments)));
  }
  return { capped: capped || issues.length > limit, offsetMinutes: settings.offsetMinutes, items };
}
