import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:https';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { syntheticMcpCertificate } from './tls.ts';

/**
 * Synthetic stand-ins for the three connector sign-in kinds (DECISIONS 2026-12-13 "Connectors"), on one HTTPS server:
 * - `/google/...`: a Google-like MCP server. It answers unauthenticated catalog requests (as Google's do), advertises its
 *   root issuer with a trailing slash while the issuer metadata has none, needs the company's static client, and returns
 *   an OpenID ID token with an e-mail claim.
 * - `/notion/...`: a Notion-like server with a 401 challenge, dynamic client registration and a workspace name.
 * - `/github/...` and `/login/...`: GitHub-like device flow with HTTP 200 error replies, `GET /user` and an MCP server.
 * All values are random markers or reserved example names.
 */
export async function syntheticConnectorServices(root: string) {
  const certificate = syntheticMcpCertificate(root);
  const marker = () => 'oep-connector-' + randomUUID();
  const google = { id: 'synthetic-' + randomUUID() + '.apps.googleusercontent.com', secret: marker() };
  const github = { id: 'Ov23' + randomUUID().replaceAll('-', '').slice(0, 16) };
  const secrets = new Set([google.secret]);
  const registrations = new Map<string, string>();
  const codes = new Map<string, URLSearchParams>();
  const tokens = new Map<string, { resource: string; kind: string }>();
  const refreshTokens = new Map<string, { resource: string; kind: string }>();
  const devices = new Map<string, { approved: boolean; denied: boolean; scope: string }>();
  const calls: string[] = [];
  const scopes: Record<string, string[]> = { google: [], notion: [], github: [] };
  const stats = { exchanges: 0, refreshes: 0, revocations: 0, devicePolls: 0, userAgents: 0 };
  let origin: string;
  let expiringDevice = false;
  let refreshNeedsSecret = false;
  const issuer = { google: () => origin, notion: () => origin + '/notion' };
  const resource = { google: () => origin + '/google/mcp/v1self', notion: () => origin + '/notion/mcp', github: () => origin + '/github/mcp/' };
  const issue = (kind: string, resourceUrl: string, refresh = true) => {
    const access = marker();
    secrets.add(access);
    tokens.set(access, { resource: resourceUrl, kind });
    if (!refresh) return { access };
    const replacement = marker();
    secrets.add(replacement);
    refreshTokens.set(replacement, { resource: resourceUrl, kind });
    return { access, refresh: replacement };
  };
  async function body(request: IncomingMessage) {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    return Buffer.concat(chunks).toString();
  }
  function mcp(kind: string, request: IncomingMessage, response: ServerResponse, input: Record<string, unknown>) {
    const json = (value: object) => response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    const params = input.params as { name?: string } | undefined;
    if (input.method === 'initialize') return json({ jsonrpc: '2.0', id: input.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} } } });
    if (typeof input.method === 'string' && input.method.startsWith('notifications/')) return response.writeHead(202).end();
    const schema = { type: 'object', properties: { query: { type: 'string' } }, additionalProperties: false };
    const names = { google: ['search_threads', 'create_draft'], notion: ['notion-search'], github: ['get_me', 'create_issue'] }[kind]!;
    if (input.method === 'tools/list') {
      return json({ jsonrpc: '2.0', id: input.id, result: { tools: names.map(name => ({ name, description: `Synthetic ${kind} ${name}`, inputSchema: schema })) } });
    }
    assert.equal(input.method, 'tools/call');
    calls.push(`${kind}:${params?.name}`);
    return json({ jsonrpc: '2.0', id: input.id, result: { content: [{ type: 'text', text: `Synthetic ${kind} result` }] } });
  }

  const service = createServer(certificate, (request, response) => {
    void (async () => {
      const url = new URL(request.url!, origin);
      const json = (value: object, status = 200) => response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
      const bearer = request.headers.authorization?.startsWith('Bearer ') ? request.headers.authorization.slice(7) : undefined;
      switch (url.pathname) {
        // Google-like: the resource metadata names the root issuer with a slash; the issuer metadata names it without.
        case '/.well-known/oauth-protected-resource/google/mcp/v1self':
          return json({ resource: resource.google(), authorization_servers: [issuer.google() + '/'], scopes_supported: ['email', 'mail.read'] });
        case '/.well-known/oauth-authorization-server':
          return json({ issuer: issuer.google(), authorization_endpoint: origin + '/authorize', token_endpoint: origin + '/token',
            revocation_endpoint: origin + '/revoke', code_challenge_methods_supported: ['plain', 'S256'],
            token_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic'],
            authorization_response_iss_parameter_supported: true });
        case '/.well-known/oauth-protected-resource/notion/mcp':
          return json({ resource: resource.notion(), authorization_servers: [issuer.notion()], scopes_supported: ['default'] });
        case '/.well-known/oauth-authorization-server/notion':
          return json({ issuer: issuer.notion(), authorization_endpoint: origin + '/authorize', token_endpoint: origin + '/token',
            registration_endpoint: origin + '/notion/register', revocation_endpoint: origin + '/revoke',
            code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'] });
        case '/notion/register': {
          const input = JSON.parse(await body(request));
          assert.equal(input.token_endpoint_auth_method, 'none');
          assert.match(input.redirect_uris[0], /^http:\/\/127\.0\.0\.1:\d+\/oauth\/callback$/);
          const id = marker();
          secrets.add(id);
          registrations.set(id, input.redirect_uris[0]);
          return json({ client_id: id, token_endpoint_auth_method: 'none' }, 201);
        }
        case '/authorize': {
          const args = url.searchParams;
          const id = args.get('client_id')!;
          const kind = id === google.id ? 'google' : registrations.has(id) ? 'notion' : undefined;
          assert.ok(kind, 'Consent used a known client');
          assert.equal(args.get('code_challenge_method'), 'S256');
          assert.equal(args.get('resource'), kind === 'google' ? resource.google() : resource.notion());
          if (kind === 'notion') assert.equal(registrations.get(id), args.get('redirect_uri'));
          scopes[kind].push(args.get('scope') ?? '');
          const code = marker();
          secrets.add(code);
          codes.set(code, args);
          const callback = new URL(args.get('redirect_uri')!);
          callback.search = new URLSearchParams({ code, state: args.get('state')!, iss: kind === 'google' ? issuer.google() : issuer.notion() }).toString();
          return response.writeHead(302, { Location: callback.href }).end();
        }
        case '/token': {
          const args = new URLSearchParams(await body(request));
          const basic = request.headers.authorization?.startsWith('Basic ')
            ? Buffer.from(request.headers.authorization.slice(6), 'base64').toString().split(':').map(decodeURIComponent) : undefined;
          const clientId = basic?.[0] ?? args.get('client_id');
          const clientSecret = basic?.[1] ?? args.get('client_secret');
          if (clientId === google.id) assert.equal(clientSecret, google.secret, 'The company client authenticated with its secret');
          if (args.get('grant_type') === 'authorization_code') {
            stats.exchanges++;
            const consent = codes.get(args.get('code')!);
            assert.ok(consent, 'The authorization code must be fresh');
            codes.delete(args.get('code')!);
            assert.equal(clientId, consent.get('client_id'));
            assert.equal(createHash('sha256').update(args.get('code_verifier') ?? '').digest('base64url'), consent.get('code_challenge'));
            const kind = clientId === google.id ? 'google' : 'notion';
            const { access, refresh } = issue(kind, consent.get('resource')!);
            const claims = Buffer.from(JSON.stringify({ iss: issuer.google(), email: 'person@example.invalid' })).toString('base64url');
            return json({ token_type: 'Bearer', access_token: access, refresh_token: refresh, expires_in: 3600,
              ...(kind === 'google' ? { id_token: `e30.${claims}.c2ln` } : { workspace_name: 'Synthetic Workspace' }) });
          }
          assert.equal(args.get('grant_type'), 'refresh_token');
          stats.refreshes++;
          const previous = refreshTokens.get(args.get('refresh_token')!);
          // GitHub answers refused grants with HTTP 200 and an error field.
          if (previous?.kind === 'github' && refreshNeedsSecret) return json({ error: 'incorrect_client_credentials' });
          if (!previous) return json({ error: 'invalid_grant' }, 400);
          refreshTokens.delete(args.get('refresh_token')!);
          const { access, refresh } = issue(previous.kind, previous.resource);
          return json({ token_type: 'bearer', access_token: access, refresh_token: refresh, expires_in: 3600 });
        }
        case '/revoke': {
          const args = new URLSearchParams(await body(request));
          stats.revocations++;
          refreshTokens.delete(args.get('token')!);
          return response.writeHead(200).end();
        }
        case '/login/device/code': {
          const args = new URLSearchParams(await body(request));
          if (args.get('client_id') !== github.id) return json({ error: 'incorrect_client_credentials' });
          const code = marker();
          secrets.add(code);
          devices.set(code, { approved: false, denied: false, scope: args.get('scope') ?? '' });
          scopes.github.push(args.get('scope') ?? '');
          return json({ device_code: code, user_code: 'WDJB-MJHT', verification_uri: origin + '/login/device', interval: 1, expires_in: 900 });
        }
        case '/login/oauth/access_token': {
          const args = new URLSearchParams(await body(request));
          if (args.get('grant_type') === 'refresh_token') {
            stats.refreshes++;
            assert.equal(args.get('client_id'), github.id);
            assert.equal(args.get('client_secret'), null, 'OEP has no GitHub client secret');
            const previous = refreshTokens.get(args.get('refresh_token')!);
            if (refreshNeedsSecret || !previous) return json({ error: 'incorrect_client_credentials' });
            refreshTokens.delete(args.get('refresh_token')!);
            const { access, refresh } = issue('github', previous.resource);
            return json({ token_type: 'bearer', access_token: access, refresh_token: refresh, expires_in: 28_800 });
          }
          stats.devicePolls++;
          assert.equal(args.get('grant_type'), 'urn:ietf:params:oauth:grant-type:device_code');
          assert.equal(args.get('client_id'), github.id);
          const device = devices.get(args.get('device_code')!);
          if (!device) return json({ error: 'incorrect_device_code' });
          if (device.denied) return json({ error: 'access_denied' });
          if (!device.approved) return json({ error: 'authorization_pending' });
          devices.delete(args.get('device_code')!);
          const { access, refresh } = issue('github', resource.github(), expiringDevice);
          return json({ token_type: 'bearer', access_token: access, scope: device.scope,
            ...(expiringDevice && { refresh_token: refresh, expires_in: 0 }) });
        }
        case '/user': {
          if (request.headers['user-agent']) stats.userAgents++;
          if (!bearer || tokens.get(bearer)?.kind !== 'github') return response.writeHead(401).end();
          return json({ login: 'synthetic-person' });
        }
        case '/google/mcp/v1self':
        case '/notion/mcp':
        case '/github/mcp/': {
          const kind = url.pathname.split('/')[1];
          const input = JSON.parse(await body(request) || '{}');
          // Like Google's servers, the Google-like one lists its tools without a token; calls need one.
          const listing = kind === 'google' && !bearer && input.method !== 'tools/call';
          if (!listing && (!bearer || tokens.get(bearer)?.resource !== url.href)) {
            return response.writeHead(401, kind === 'notion'
              ? { 'WWW-Authenticate': `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/notion/mcp"` } : {}).end();
          }
          return mcp(kind, request, response, input);
        }
        default: return response.writeHead(404).end();
      }
    })().catch(() => { response.destroy(); process.exitCode = 1; });
  });
  await new Promise<void>((resolve) => service.listen(0, '127.0.0.1', resolve));
  origin = `https://127.0.0.1:${(service.address() as AddressInfo).port}`;
  return {
    origin, certificate, google, github, secrets, calls, scopes, stats, registrations,
    endpoints: {
      gmail: { url: resource.google(), localService: true },
      notion: { url: resource.notion(), localService: true },
      github: { url: resource.github(), localService: true,
        device: { code: origin + '/login/device/code', token: origin + '/login/oauth/access_token', user: origin + '/user' } },
    },
    /** The person approves (or denies) every waiting device code on the GitHub-like page. */
    approveDevices: (approve = true) => { for (const device of devices.values()) { device.approved = approve; device.denied = !approve; } },
    expiringDeviceTokens: (enabled: boolean) => { expiringDevice = enabled; },
    refusePublicRefresh: (enabled: boolean) => { refreshNeedsSecret = enabled; },
    close: () => new Promise<void>((resolve) => service.close(() => resolve())),
  };
}
