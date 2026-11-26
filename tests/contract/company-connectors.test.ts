import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { HttpError } from '../../apps/adapter/src/http/errors.ts';
import { LiveCompanyConnectors } from '../../apps/adapter/src/runs/company-connectors.ts';
import { requireTestDataDir } from '../test-data-guard.ts';

test('company Jira reader pages and maps a synthetic issue and its comments', async () => {
  const root = mkdtempSync(join(requireTestDataDir(), 'co-jira-'));
  writeFileSync(join(root, 'company-workflows.json'), JSON.stringify({ synthetic: { 'weekly.jira': {
    endpoint: 'https://tracking.example.invalid', mode: 'cloud', jql: 'project = SYN',
    credential: 'OEP_COMPANY_SYNTHETIC', offsetMinutes: 480, fields: { instruments: 'instrument_option' },
  } } }));
  const requests: string[] = [];
  const adapter = new LiveCompanyConnectors(root, () => ({ OEP_COMPANY_SYNTHETIC: 'synthetic-value' }), async (resource, init) => {
    const { pathname, search } = new URL(String(resource));
    assert.equal(init?.redirect, 'error');
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer synthetic-value');
    requests.push(pathname);
    if (pathname.endsWith('/search/jql')) {
      const body = JSON.parse(String(init?.body));
      assert.match(body.jql, /updated >= "2026-01-05" AND updated < "2026-01-12"/u);
      assert.ok(body.fields.includes('instrument_option'));
      if (body.nextPageToken) return Response.json({ isLast: true, issues: [{ key: 'SYN-2', fields: {} }] });
      return Response.json({ isLast: false, nextPageToken: 'synthetic-page', issues: [{ key: 'SYN-1',
        fields: { summary: 'Synthetic sample', status: { name: 'Done' }, instrument_option: [{ value: 'Bench rig' }] } }] });
    }
    assert.match(search, /startAt=0/u);
    return Response.json({ total: 1, comments: [{ created: '2026-01-07T10:15:00Z', body: 'Completed: synthetic item' }] });
  });
  assert.deepEqual(await adapter.read('weekly.issues', 'synthetic', { since: '2026-01-05', until: '2026-01-11', limit: 1 },
    AbortSignal.timeout(5000)), {
    capped: true, offsetMinutes: 480, items: [{ key: 'SYN-1', summary: 'Synthetic sample', company: '', sales: '', account: '',
      status: 'Done', assignee: '', instruments: ['Bench rig'], url: 'https://tracking.example.invalid/browse/SYN-1',
      comments: [{ created: '2026-01-07T10:15:00Z', body: 'Completed: synthetic item' }] }],
  });
  assert.deepEqual(requests, ['/rest/api/3/search/jql', '/rest/api/3/search/jql', '/rest/api/3/issue/SYN-1/comment']);
});

test('company HTTPS apply pins the destination, sends a stable operation key and preserves revision conflicts', async () => {
  const root = mkdtempSync(join(requireTestDataDir(), 'co-apply-'));
  const path = join(root, 'company-workflows.json');
  const setup = (endpoint: string) => writeFileSync(path, JSON.stringify({ synthetic: { 'weekly.apply': { endpoint } } }));
  setup('https://writer.example.invalid/apply');
  let calls = 0;
  const writer = new LiveCompanyConnectors(root, undefined, async (resource, init) => {
    calls++;
    assert.equal(String(resource), 'https://writer.example.invalid/apply');
    assert.equal(init?.redirect, 'error');
    assert.equal(new Headers(init?.headers).get('Idempotency-Key'), 'synthetic-run');
    assert.deepEqual(JSON.parse(String(init?.body)), { version: 1, operation: 'weekly.apply', connector, revision: 'synthetic-v1' });
    return new Response(null, { status: 409 });
  });
  const connector: string = writer.identity('synthetic', 'weekly.apply');
  const apply = () => writer.apply('weekly.apply', 'synthetic', { connector, revision: 'synthetic-v1' }, 'synthetic-run',
    AbortSignal.timeout(5000));
  const conflict = (error: unknown) => error instanceof HttpError && error.detail.code === 'company-workflow-stale';
  await assert.rejects(apply, conflict);
  setup('https://replacement.example.invalid/apply');
  await assert.rejects(apply, conflict);
  assert.equal(calls, 1);
});


test('company GitHub Projects takes precedence over optional Jira and reads board items and comments across pages', async () => {
  const root = mkdtempSync(join(requireTestDataDir(), 'co-project-'));
  writeFileSync(join(root, 'company-workflows.json'), JSON.stringify({ synthetic: {
    'weekly.github': { endpoint: 'https://api.example.invalid', graphqlEndpoint: 'https://api.example.invalid/graphql',
      credential: 'OEP_COMPANY_SYNTHETIC', projectId: 'synthetic-project', offsetMinutes: 480, fields: { status: 'Lane' } },
    'weekly.jira': { endpoint: 'https://tracking.example.invalid' },
  } }));
  const calls: string[] = [];
  const adapter = new LiveCompanyConnectors(root, () => ({ OEP_COMPANY_SYNTHETIC: 'synthetic-value' }), async (url, init) => {
    const endpoint = new URL(String(url));
    calls.push(endpoint.pathname);
    assert.equal(init?.redirect, 'error');
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer synthetic-value');
    if (endpoint.pathname === '/graphql') {
      const { query, variables } = JSON.parse(String(init?.body));
      assert.match(query, /ProjectV2.*items/);
      assert.equal(variables.project, 'synthetic-project');
      assert.equal(variables.status, 'Lane');
      return Response.json({ data: { node: { items: variables.cursor ?
        { pageInfo: { hasNextPage: false }, nodes: [{ isArchived: true, content: { __typename: 'Issue' } }] } :
        { pageInfo: { hasNextPage: true, endCursor: 'synthetic-next' }, nodes: [{
          isArchived: false, updatedAt: '2026-01-07T05:00:00Z', status: { name: 'In Progress' },
          company: { text: 'Example account' }, instruments: { text: 'Synthetic rig, Synthetic probe' },
          content: { __typename: 'Issue', number: 17, title: 'Board item', state: 'OPEN',
            url: 'https://git.example.invalid/sample/board/issues/17', updatedAt: '2026-01-07T05:00:00Z',
            repository: { nameWithOwner: 'sample/board' }, assignees: { nodes: [{ login: 'sample-operator' }] } },
        }] } } } });
    }
    assert.equal(endpoint.origin, 'https://api.example.invalid');
    assert.equal(endpoint.searchParams.get('since'), '2026-01-04T15:59:59.000Z');
    if (endpoint.searchParams.get('page') === '1') return Response.json(
      [{ created_at: '2026-01-04T15:30:00Z', body: 'Outside reporting time' }],
      { headers: { link: '<https://untrusted.example.invalid/page>; rel="next"' } });
    return Response.json([{ created_at: '2026-01-04T16:30:00Z', body: 'Completed: sample item' }]);
  });
  const result = await adapter.read('weekly.issues', 'synthetic', { since: '2026-01-05', until: '2026-01-11', limit: 10 },
    AbortSignal.timeout(5000)) as { items: Record<string, unknown>[]; capped: boolean };
  assert.equal(result.capped, false);
  assert.deepEqual(result.items.map(({ key, status, assignee, company, instruments, comments }) =>
    ({ key, status, assignee, company, instruments, comments })), [{
    key: 'sample/board#17', status: 'In Progress', assignee: 'sample-operator', company: 'Example account',
    instruments: ['Synthetic rig', 'Synthetic probe'], comments: [{ created: '2026-01-04T16:30:00Z', body: 'Completed: sample item' }],
  }]);
  assert.deepEqual(calls, ['/graphql', '/graphql', '/repos/sample/board/issues/17/comments', '/repos/sample/board/issues/17/comments']);
});

test('company GitHub repository Issues enforce the allowlist and exclude pull requests', async () => {
  const root = mkdtempSync(join(requireTestDataDir(), 'co-repo-'));
  writeFileSync(join(root, 'company-workflows.json'), JSON.stringify({ synthetic: { 'weekly.github': {
    endpoint: 'https://api.example.invalid', repositories: ['sample/repository'], credential: 'OEP_COMPANY_SYNTHETIC',
  } } }));
  const requests: string[] = [];
  const adapter = new LiveCompanyConnectors(root, () => ({ OEP_COMPANY_SYNTHETIC: 'synthetic-value' }), async (resource, init) => {
    const url = new URL(String(resource));
    assert.equal(init?.method, 'GET');
    requests.push(url.pathname);
    if (url.pathname.endsWith('/issues')) {
      assert.equal(url.searchParams.get('state'), 'all');
      assert.equal(url.searchParams.get('since'), '2026-01-04T23:59:59.000Z');
      return Response.json([{ number: 18, pull_request: {} }, { number: 17, title: 'Issue item', state: 'closed',
        html_url: 'https://git.example.invalid/sample/repository/issues/17', updated_at: '2026-01-07T05:00:00Z', assignees: [] }]);
    }
    return Response.json([{ created_at: '2026-01-06T05:00:00Z', body: 'Completed: sample issue' }]);
  });
  const options = { since: '2026-01-05', until: '2026-01-11', limit: 1 };
  const signal = AbortSignal.timeout(5000);
  await assert.rejects(adapter.read('weekly.repository-issues', 'synthetic', { ...options, github_repo: 'sample/other' }, signal),
    (error: unknown) => error instanceof HttpError && error.detail.code === 'company-workflow-input');
  assert.deepEqual(requests, []);
  const result = await adapter.read('weekly.repository-issues', 'synthetic', { ...options, github_repo: 'Sample/Repository' }, signal) as
    { items: Record<string, unknown>[]; capped: boolean };
  assert.equal(result.capped, false);
  assert.deepEqual(result.items.map(({ key, summary, status, comments }) => ({ key, summary, status, comments })), [{
    key: 'sample/repository#17', summary: 'Issue item', status: 'closed',
    comments: [{ created: '2026-01-06T05:00:00Z', body: 'Completed: sample issue' }],
  }]);
  assert.deepEqual(requests, ['/repos/sample/repository/issues', '/repos/sample/repository/issues/17/comments']);
});
