import { randomBytes } from 'node:crypto';
import { validateCustomRemoteMcp } from './custom-mcp.ts';
import type { CustomMcp, CustomRemoteMcp } from './custom-mcp.ts';
import type { ProjectID } from './web-store.ts';
import type { ConnectorSettings } from './connector-settings.ts';

/**
 * 能力 → 連接器 (DECISIONS 2026-12-13 "Connectors"): one-click presets on top of the remote MCP OAuth configuration.
 * A connector is stored as an ordinary remote MCP server with `connector` set, so tool switches, per-assistant grants,
 * the broker path and token storage are exactly those of a custom remote MCP server.
 */

export const connectorIds = ['gmail', 'google-calendar', 'github', 'atlassian', 'notion'] as const;
export type ConnectorId = typeof connectorIds[number];
/** How a connector gets its OAuth client: the company Google client, OEP's GitHub OAuth App (device flow), or registration. */
export type ConnectorClient = 'google' | 'github-device' | 'dynamic';
export type DeviceEndpoints = { code: string; token: string; user?: string };
export type ConnectorPreset = {
  id: ConnectorId; name: string; client: ConnectorClient; url: string; scopes: string[]; device?: DeviceEndpoints;
};
/** Tests only: the same presets against synthetic HTTPS services on this computer. */
export type ConnectorEndpoint = { url: string; localService?: boolean; device?: DeviceEndpoints };

const google = (scope: string) => 'https://www.googleapis.com/auth/' + scope;

// Endpoints and scopes were checked against the vendors' documentation and their published OAuth metadata on
// 2026-12-13; the sources are listed in DECISIONS. The Google `v1self` endpoints are the documented variant for hosts
// without MCP form elicitation, which OEP does not implement; the Gmail one has no send, reply or forward tool.
export const connectorPresets: Record<ConnectorId, ConnectorPreset> = {
  gmail: { id: 'gmail', name: 'Gmail', client: 'google', url: 'https://gmailmcp.googleapis.com/mcp/v1self',
    scopes: ['openid', 'email', google('gmail.readonly'), google('gmail.compose')] },
  'google-calendar': { id: 'google-calendar', name: 'Google Calendar', client: 'google',
    url: 'https://calendarmcp.googleapis.com/mcp/v1self',
    scopes: ['openid', 'email', google('calendar.calendarlist.readonly'), google('calendar.events'), google('calendar.events.freebusy')] },
  github: { id: 'github', name: 'GitHub', client: 'github-device', url: 'https://api.githubcopilot.com/mcp/',
    scopes: ['repo', 'read:org'],
    device: { code: 'https://github.com/login/device/code', token: 'https://github.com/login/oauth/access_token',
      user: 'https://api.github.com/user' } },
  atlassian: { id: 'atlassian', name: 'Atlassian (Jira, Confluence)', client: 'dynamic', url: 'https://mcp.atlassian.com/v2/mcp',
    scopes: ['read:me', 'read:account', 'offline_access', 'read:jira:agent-interface', 'write:jira:agent-interface',
      'search:jira:agent-interface', 'read:confluence:agent-interface', 'write:confluence:agent-interface',
      'search:confluence:agent-interface', 'search:rovo:agent-interface'] },
  notion: { id: 'notion', name: 'Notion', client: 'dynamic', url: 'https://mcp.notion.com/mcp', scopes: [] },
};

export const isConnectorId = (value: unknown): value is ConnectorId => connectorIds.includes(value as ConnectorId);


export function connectorConfigured(preset: ConnectorPreset, settings: ConnectorSettings) {
  return preset.client === 'google' ? Boolean(settings.google) : preset.client === 'github-device' ? Boolean(settings.github) : true;
}

export const connectorOf = (server: CustomMcp) => server.transport === 'remote' && isConnectorId(server.connector)
  ? server.connector : undefined;

/** A new or refreshed server definition for a connector; keeps the owner's tool switches, projects and enabled state. */
export function connectorDefinition(preset: ConnectorPreset, projects: readonly ProjectID[], endpoint?: ConnectorEndpoint,
  existing?: CustomRemoteMcp): CustomRemoteMcp {
  const id = existing?.id ?? randomBytes(16).toString('hex');
  const definition = validateCustomRemoteMcp(id, {
    name: preset.name, transport: 'remote', enabled: existing?.enabled ?? true, headers: [],
    url: endpoint?.url ?? preset.url, localService: endpoint?.localService ?? false,
    oauth: { client: preset.client === 'google' ? 'static' : 'dynamic', scopes: preset.scopes },
    timeouts: existing?.timeouts ?? { startup: 15_000, catalog: 15_000, execution: 60_000 },
    appliesToProjects: existing?.appliesToProjects.length ? existing.appliesToProjects : [...projects],
    dataScope: existing?.dataScope ?? '', deniedTools: existing?.deniedTools ?? [],
  }, projects);
  return { ...definition, connector: preset.id };
}

export type ConnectorState = 'not-configured' | 'not-connected' | 'pending' | 'connected' | 'expired';
type OAuthView = { state: string; error?: string; account?: string; userCode?: string; verificationUri?: string; needsRestart?: boolean };

/** The card of one connector. Carries no credential: the device code is the short code GitHub asks the person to type. */
export function connectorView(preset: ConnectorPreset, settings: ConnectorSettings, server?: CustomRemoteMcp, oauth?: OAuthView) {
  const configured = connectorConfigured(preset, settings);
  const state: ConnectorState = !configured && oauth?.state !== 'signed-in' ? 'not-configured' : !server || !oauth ? 'not-connected'
    : oauth.state === 'pending' ? 'pending' : oauth.state === 'signed-in' ? 'connected'
      : oauth.state === 'reauth' ? 'expired' : 'not-connected';
  return {
    id: preset.id, name: preset.name, client: preset.client, configured, state, scopes: preset.scopes,
    ...(server && { serverId: server.id, enabled: server.enabled, appliesToProjects: server.appliesToProjects }),
    ...(oauth?.account && state === 'connected' && { account: oauth.account }),
    ...(state === 'pending' && oauth?.userCode && { userCode: oauth.userCode, verificationUri: oauth.verificationUri }),
    ...(oauth?.error && { error: oauth.error }),
    needsRestart: Boolean(oauth?.needsRestart),
  };
}
