/**
 * The GitHub calls of 「回報問題」: the OAuth device flow (RFC 8628, as GitHub implements it) and issue creation through
 * the REST API as the signed-in person. Node's fetch only; no third-party package.
 *
 * The token never leaves this module except into the credential store: it is not returned, logged or put in an error.
 */

export type GitHubEndpoints = { web: string; api: string };
export const githubEndpoints: GitHubEndpoints = { web: 'https://github.com', api: 'https://api.github.com' };
export const issueScope = 'public_repo';

export type IssueReportCode = 'issue-report-not-configured' | 'issue-report-device-flow-disabled' | 'issue-report-not-signed-in' |
  'issue-report-token-expired' | 'issue-report-issues-disabled' | 'issue-report-rate-limited' | 'issue-report-offline' |
  'issue-report-repository-unavailable' | 'issue-report-github-failed' | 'issue-report-sign-in-expired' |
  'issue-report-sign-in-denied' | 'issue-report-invalid' | 'issue-report-diagnostics-blocked';

/** A GitHub failure as a stable code and the HTTP status OEP answers with. Carries no response text. */
export class IssueReportError extends Error {
  readonly code: IssueReportCode;
  readonly status: number;
  constructor(code: IssueReportCode, status: number) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

const userAgent = 'OEP-issue-report';
const timeout = 20_000;

async function call(fetcher: typeof fetch, url: string, init: RequestInit) {
  try {
    return await fetcher(url, { ...init, redirect: 'error', signal: init.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(timeout)])
      : AbortSignal.timeout(timeout) });
  } catch {
    // DNS, refused connection, TLS, timeout: OEP cannot reach GitHub.
    throw new IssueReportError('issue-report-offline', 503);
  }
}

async function json(response: Response): Promise<Record<string, unknown>> {
  try {
    const value = await response.json();
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  } catch { return {}; }
}

/** Maps a REST API failure to a code (https://docs.github.com/rest/issues/issues#create-an-issue). */
export async function apiFailure(response: Response): Promise<IssueReportError> {
  const body = await json(response);
  const text = typeof body.message === 'string' ? body.message.toLowerCase() : '';
  if (response.status === 401) return new IssueReportError('issue-report-token-expired', 401);
  if (response.status === 429 || response.status === 403 &&
      (response.headers.get('x-ratelimit-remaining') === '0' || response.headers.has('retry-after') || text.includes('rate limit'))) {
    return new IssueReportError('issue-report-rate-limited', 429);
  }
  if (response.status === 410 || text.includes('issues are disabled') || text.includes('issues has been disabled')) {
    return new IssueReportError('issue-report-issues-disabled', 410);
  }
  // 404: the repository is private to this account, renamed, or the token lacks the scope. 403: the account is blocked.
  if (response.status === 404 || response.status === 403) return new IssueReportError('issue-report-repository-unavailable', 403);
  return new IssueReportError('issue-report-github-failed', 502);
}

export type DeviceCode = { deviceCode: string; userCode: string; verificationUri: string; interval: number; expiresIn: number };

export async function startDeviceFlow(fetcher: typeof fetch, endpoints: GitHubEndpoints, clientId: string): Promise<DeviceCode> {
  const response = await call(fetcher, endpoints.web + '/login/device/code', { method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded', 'user-agent': userAgent },
    body: new URLSearchParams({ client_id: clientId, scope: issueScope }).toString() });
  const body = await json(response);
  if (body.error === 'device_flow_disabled') throw new IssueReportError('issue-report-device-flow-disabled', 409);
  if (response.status === 404 || body.error === 'incorrect_client_credentials' || body.error === 'unauthorized_client') {
    throw new IssueReportError('issue-report-not-configured', 409);
  }
  if (response.status === 429) throw new IssueReportError('issue-report-rate-limited', 429);
  const { device_code: deviceCode, user_code: userCode, verification_uri: verificationUri, interval, expires_in: expiresIn } = body;
  if (!response.ok || typeof deviceCode !== 'string' || typeof userCode !== 'string' || !/^[A-Z0-9-]{4,16}$/.test(userCode) ||
      typeof verificationUri !== 'string') throw new IssueReportError('issue-report-github-failed', 502);
  // Only GitHub's own device page is offered to the person.
  const page = URL.parse(verificationUri);
  const expected = URL.parse(endpoints.web);
  if (!page || !expected || page.origin !== expected.origin) throw new IssueReportError('issue-report-github-failed', 502);
  const seconds = (value: unknown, fallback: number, max: number) =>
    typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.min(Math.ceil(value), max) : fallback;
  return { deviceCode, userCode, verificationUri: page.href, interval: seconds(interval, 5, 60), expiresIn: seconds(expiresIn, 900, 3600) };
}

export type PollResult = { state: 'pending'; slowDown?: true; interval?: number } | { state: 'token'; token: string } |
  { state: 'expired' } | { state: 'denied' };

export async function pollDeviceFlow(fetcher: typeof fetch, endpoints: GitHubEndpoints, clientId: string, deviceCode: string): Promise<PollResult> {
  const response = await call(fetcher, endpoints.web + '/login/oauth/access_token', { method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded', 'user-agent': userAgent },
    body: new URLSearchParams({ client_id: clientId, device_code: deviceCode,
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }).toString() });
  const body = await json(response);
  if (typeof body.access_token === 'string' && /^[\w.-]{8,512}$/.test(body.access_token)) return { state: 'token', token: body.access_token };
  switch (body.error) {
    case 'authorization_pending': return { state: 'pending' };
    case 'slow_down': return { state: 'pending', slowDown: true, interval: typeof body.interval === 'number' ? Math.min(Math.ceil(body.interval), 120) : undefined };
    case 'expired_token': case 'incorrect_device_code': return { state: 'expired' };
    case 'access_denied': return { state: 'denied' };
    case 'device_flow_disabled': throw new IssueReportError('issue-report-device-flow-disabled', 409);
    case 'incorrect_client_credentials': case 'unsupported_grant_type': throw new IssueReportError('issue-report-not-configured', 409);
  }
  if (response.status === 429) throw new IssueReportError('issue-report-rate-limited', 429);
  throw new IssueReportError('issue-report-github-failed', 502);
}

const apiHeaders = (token: string) => ({ accept: 'application/vnd.github+json', authorization: 'Bearer ' + token,
  'x-github-api-version': '2022-11-28', 'user-agent': userAgent });

export async function signedInUser(fetcher: typeof fetch, endpoints: GitHubEndpoints, token: string) {
  const response = await call(fetcher, endpoints.api + '/user', { headers: apiHeaders(token) });
  if (!response.ok) throw await apiFailure(response);
  const { login } = await json(response);
  if (typeof login !== 'string' || !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(login)) throw new IssueReportError('issue-report-github-failed', 502);
  return login;
}

export async function createIssue(fetcher: typeof fetch, endpoints: GitHubEndpoints, token: string, repository: string,
  issue: { title: string; body: string; labels: string[] }) {
  const response = await call(fetcher, `${endpoints.api}/repos/${repository}/issues`, { method: 'POST',
    headers: { ...apiHeaders(token), 'content-type': 'application/json' }, body: JSON.stringify(issue) });
  if (!response.ok) throw await apiFailure(response);
  const { html_url: url, number } = await json(response);
  const expected = `${endpoints.web}/${repository}/issues/`;
  if (typeof url !== 'string' || !url.startsWith(expected) || typeof number !== 'number' || !Number.isSafeInteger(number)) {
    throw new IssueReportError('issue-report-github-failed', 502);
  }
  return { url, number };
}
