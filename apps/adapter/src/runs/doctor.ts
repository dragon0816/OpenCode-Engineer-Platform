import { randomUUID } from 'node:crypto';
import { strToU8, zipSync } from 'fflate';
import { startupStages } from '../../../../packages/contracts/src/startup.ts';
import { gatewayBuiltinStages, gatewayHandoffStages } from '../../../../packages/contracts/src/gateway-handoff.ts';
import { builtinGatewayStates } from '../llm-gateway/control.ts';
import { folderKinds, folderStages } from './project-folder-acl.ts';
import { uploadIssues, uploadScopes, uploadStages } from '../http/files.ts';
import { firewallRuleStates } from '../llm-gateway/lan.ts';

export const doctorAreas = ['gateway', 'search', 'web-reading', 'settings', 'helpers', 'marketplace',
  'plugins', 'mcp', 'maintenance', 'backups', 'versions'] as const;
export type DoctorArea = typeof doctorAreas[number];
export const doctorArea = (value: unknown): value is DoctorArea => doctorAreas.some(area => area === value);
export type DoctorStatus = 'ok' | 'degraded' | 'unavailable' | 'unknown';
type Value = boolean | number | string;
type Fields = Record<string, Value>;
type Rule = 'bool' | 'count' | 'version' | readonly string[];
type Raw = { status?: unknown; reason?: unknown; values?: Record<string, unknown>; at?: number | null };
type Reader = () => Raw | undefined;
const space = ['under-1GiB', '1-10GiB', '10-50GiB', 'over-50GiB'];
const searchSource = ['bing', 'duckduckgo', 'brave', 'google', 'yahoo', 'wikipedia', 'gateway', 'searxng', 'auto'];
const mcpPhase = ['profile', 'skills', 'permissions', 'workspace', 'broker', 'prompt', 'model', 'tools', 'finished'];
const rules: Record<DoctorArea, Record<string, Rule>> = {
  gateway: { configured: 'bool', approved: 'count', available: 'count', defaultAvailable: 'bool',
    latency: ['under-1s', '1-5s', 'over-5s'], handoffStage: gatewayHandoffStages,
    builtinSetup: gatewayBuiltinStages, builtinState: builtinGatewayStates, builtinOurs: 'bool', builtinTokenDays: 'count',
    lanExposed: 'bool', firewallRule: firewallRuleStates,
    builtinRefresh: ['blocked-by-security-software', 'no_kerberos_ticket', 'kerberos_rejected', 'no_token_issued', 'script_failed', 'unreadable_token', 'sign_in_tls_failed', 'sign_in_https_required', 'sign_in_proxy_failed', 'expired_token',
      'redirect_blocked', 'negotiate_not_offered',
      'not_windows', 'no_upstream', 'not_managed'] },
  search: { source: searchSource, fallback: ['none', 'bing', 'duckduckgo'],
    searxngAvailable: 'bool', searxngEnabled: 'bool', searxngState: ['running', 'stopped', 'starting', 'failed', 'unavailable', 'ready', 'idle'],
    gatewayTools: 'count', gatewayDefaultAvailable: 'bool', resultCount: 'count' },
  'web-reading': { edgeDetected: 'bool', running: 'bool', controlConnected: 'bool', handingOff: 'bool', profileBusy: 'bool' },
  settings: { externalHelpers: 'bool', workflows: 'bool', selfGrowth: 'bool', searxng: 'bool', knowledgeTools: 'bool',
    webRead: 'bool', webSearch: 'bool', schema: 'count', restartRequired: 'bool', folderStage: folderStages, folderIssue: folderKinds,
    folderPreparing: 'count', folderLegacyGrants: 'count', folderReleaseUnverified: 'bool',
    uploadCode: ['upload-storage-unavailable', 'upload-storage-full', 'upload-busy', 'upload-incomplete', 'upload-unexpected'],
    uploadIssue: uploadIssues, uploadStage: [...uploadStages, 'request'], uploadScope: uploadScopes, uploadMinutesAgo: 'count' },
  helpers: { total: 'count', enabled: 'count', ready: 'count', provider: ['codex_cli', 'claude_code', 'cursor_agent', 'gemini_cli', 'antigravity_cli', 'copilot_cli'],
    preview: 'bool', active: 'bool', version: 'version', installation: ['detected', 'missing', 'unknown', 'unsupported'],
    login: ['signedIn', 'signedOut', 'unknown', 'probeFailed', 'reauthRequired'] },
  marketplace: { portal: ['online', 'offline', 'unchecked', 'trust-required', 'certificate-changed', 'certificate-expired'],
    bridge: ['online', 'offline', 'unchecked', 'trust-required', 'certificate-changed', 'certificate-expired'],
    signedIn: 'bool', enrolled: 'bool', skills: 'bool', plugins: 'bool', workflows: 'bool', knowledge: 'bool', mcp: 'bool' },
  plugins: { total: 'count', enabled: 'count', incompatible: 'count', integrityFailed: 'count',
    pending: 'count', running: 'count', failed: 'count', skipped: 'count', overCapacity: 'count',
    active: 'bool', compatible: 'bool', integrity: ['integrity-failed', 'enabled', 'disabled'] },
  mcp: { total: 'count', enabled: 'count', trusted: 'count', granted: 'count', connected: 'count', appliedVersion: 'version',
    runtimeReady: 'bool', brokerListening: 'bool', brokerReady: 'bool', gatewayAttempted: 'bool', recovered: 'bool',
    firstTurnPhase: mcpPhase, firstTurn: ['pending', 'verified', 'failed', 'indeterminate', 'cancelled'], restartRequired: 'bool',
    firstTurnFailure: ['peer-ownership-timeout', 'deadline', 'broker-unavailable', 'invalid-profile', 'other'],
    transport: ['stdio', 'remote'], active: 'bool', trustedItem: 'bool', grantedItem: 'bool',
    connectedItem: 'bool', testPassed: 'bool', tools: 'count' },
  maintenance: { from: 'version', to: 'version', phase: ['prepared', 'committed', 'restoring', 'rolledBack'],
    rolledBack: 'bool', backupFound: 'bool', startupStage: startupStages },
  backups: { dataSpace: space, installSpace: space, backupSpace: space, manifestFound: 'bool', verified: 'bool', locked: 'bool' },
  versions: { oep: 'version', openCode: 'version', electron: 'version', node: 'version', docs: 'version',
    schema: 'count', skills: 'count', install: ['source', 'standard', 'bundled', 'desktop'], channel: ['colleague-preview', 'stable'] },
};
const reasons: Record<DoctorArea, readonly string[]> = {
  gateway: ['unconfigured', 'auth', 'connection', 'timeout', 'model-unavailable', 'check-failed'],
  search: ['rate-limit', 'searxng-unavailable', 'no-results', 'edge-missing', 'unavailable', 'timeout', 'captcha'],
  'web-reading': ['edge-missing', 'profile-busy', 'handoff', 'timeout', 'unavailable'],
  settings: ['restart-required', 'project-folder-failed'],
  helpers: ['not-found', 'signed-out', 'timeout', 'failed', 'arguments-rejected', 'options-probe-failed', 'options-probe-timeout',
    'gemini-key-read-failed', 'antigravity-settings-rejected', 'antigravity-preparing', 'antigravity-cleanup-pending'],
  marketplace: ['offline', 'sign-in-required', 'certificate-changed', 'certificate-expired', 'trust-required'],
  plugins: ['integrity', 'compatibility', 'mailbox-capacity', 'events-failed'],
  mcp: ['restart-required', 'test-failed', 'startup-not-ready', 'first-turn-unclassified'],
  maintenance: ['service-lock', 'release-verification', 'path-permission', 'disk', 'backup', 'migration', 'reconciliation',
    'activation', 'rollback', 'unknown', 'install-ok', 'upgrade-ok', 'rollback-ok', 'backup-ok', 'restore-ok', 'uninstall-ok'],
  backups: ['disk', 'manifest-missing', 'locked'],
  versions: ['version-mismatch'],
};
const states = ['ok', 'degraded', 'unavailable', 'unknown'] as const;
const versionPattern = /^v?\d{1,5}\.\d{1,5}\.\d{1,5}(?:(?:-preview)|(?:-\d{2}-\d{2}-\d{2})?-[a-f0-9]{7,40})?$/;
const minute = 60_000;
const day = 24 * 60 * minute;
const boundedTime = (at: number | undefined | null, now: number) => typeof at === 'number' &&
  Number.isSafeInteger(at) && at > 0 && at <= now ? at : undefined;

function project(area: DoctorArea, source: Record<string, unknown> = {}): Fields {
  const fields: Fields = {};
  for (const [name, rule] of Object.entries(rules[area])) {
    const value = source[name];
    if (rule === 'bool' && typeof value === 'boolean' ||
      rule === 'count' && typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ||
      typeof value === 'string' && (rule === 'version' ? versionPattern.test(value) : Array.isArray(rule) && rule.includes(value))) {
      fields[name] = typeof value === 'number' ? Math.min(100_000, value) : value as Value;
    }
  }
  return fields;
}

function safeReason(area: DoctorArea, reason: unknown) {
  return typeof reason === 'string' && reasons[area].includes(reason) ? reason : undefined;
}

const eventCodes = [...mcpPhase, 'runtime-ready', 'broker-listening', 'broker-ready', 'verified', 'recovered'];

/**
 * Doctor's own allow-lists for code that re-reads an exported report (「回報問題」, DECISIONS 2026-12-10): the field values
 * Doctor would keep for an area, its reason codes and its event codes. Anything else is dropped.
 */
export const doctorAllowList = {
  values: (area: DoctorArea, values: unknown) => values && typeof values === 'object' && !Array.isArray(values)
    ? project(area, values as Record<string, unknown>) : {},
  reason: safeReason,
  event: (area: DoctorArea, code: unknown) => typeof code === 'string' && (eventCodes.includes(code) || Boolean(safeReason(area, code))),
  status: safeStatus,
};

function safeStatus(status: unknown): DoctorStatus | undefined {
  return states.find(value => value === status);
}

export class Doctor {
  private readonly readers = new Map<DoctorArea, Reader>();
  private readonly observations = new Map<DoctorArea | string, Raw>();
  private readonly items = new Map<string, { area: DoctorArea; key: string; read: Reader }>();
  private readonly offeredRefs = new Map<string, Set<string>>();
  private readonly events: { area: DoctorArea; at: number; code: string }[] = [];
  private readMaintenanceEvents?: () => { at: number; code: string }[];

  private readonly time: () => number;
  constructor(time = Date.now) { this.time = time; }

  readFrom(area: DoctorArea, reader: Reader) { this.readers.set(area, reader); }
  maintenanceEvents(read: () => { at: number; code: string }[]) { this.readMaintenanceEvents = read; }

  setItem(area: 'helpers' | 'plugins' | 'mcp', key: string, read: Reader) {
    const found = [...this.items].find(([, entry]) => entry.area === area && entry.key === key);
    const ref = found?.[0] ?? randomUUID();
    if (this.items.size < 256 || found) this.items.set(ref, { area, key, read });
    return ref;
  }

  observe(area: DoctorArea, value: Raw, itemRef?: string) {
    if (itemRef && this.items.get(itemRef)?.area !== area) return;
    const key = itemRef ?? area;
    const previous = this.observations.get(key);
    const status = safeStatus(value.status);
    this.observations.set(key, { status: status ?? previous?.status,
      reason: status ? safeReason(area, value.reason) : previous?.reason,
      values: { ...previous?.values, ...project(area, value.values) }, at: this.time() });
  }

  event(area: 'mcp' | 'maintenance', code: string) {
    if (!eventCodes.includes(code) && !safeReason(area, code)) return;
    this.events.push({ area, at: this.time(), code });
    if (this.events.length > 200) this.events.shift();
  }

  status(area: DoctorArea, itemRef?: string, viewer?: string) {
    const now = this.time();
    const item = itemRef && this.items.get(itemRef);
    if (itemRef && (!item || item.area !== area || viewer && !this.offeredRefs.get(viewer)?.has(itemRef))) {
      return { state: 'error', code: 'unknown_item' } as const;
    }
    let live: Raw | undefined;
    try { live = (item ? item.read : this.readers.get(area))?.(); }
    catch { /* An inaccessible passive source is unknown. */ }
    const cached = this.observations.get(itemRef ?? area);
    const values = { ...project(area, live?.values), ...project(area, cached?.values) };
    const at = boundedTime(cached?.at ?? (live?.at === null ? undefined : live?.at ?? (live && Object.keys(values).length ? now : undefined)), now);
    const reasonCodes = [...new Set([safeReason(area, cached?.reason), safeReason(area, live?.reason)].filter(Boolean))] as string[];
    const refs = itemRef ? [] : [...this.items].filter(([, entry]) => entry.area === area).map(([ref]) => ref);
    if (viewer && refs.length) {
      if (!this.offeredRefs.has(viewer) && this.offeredRefs.size >= 128) this.offeredRefs.delete(this.offeredRefs.keys().next().value!);
      const offered = this.offeredRefs.get(viewer) ?? new Set<string>();
      for (const ref of refs) offered.add(ref);
      this.offeredRefs.set(viewer, offered);
    }
    return { schemaVersion: 1 as const, area, status: safeStatus(cached?.status ?? live?.status) ?? 'unknown',
      observedAt: at ? new Date(at).toISOString() : null, freshness: !at ? 'absent' : now - at >= day ? 'stale' : 'current',
      reasonCodes, values, settingsTarget: area, ...(refs.length && { itemRefs: refs }) };
  }

  report(areas: readonly DoctorArea[]) {
    const now = this.time();
    const diagnostics = [...new Set(areas)].map(area => {
      const status = this.status(area);
      if (!('values' in status)) throw new Error('Unknown Doctor area');
      const { itemRefs, observedAt, ...safe } = status;
      const items = itemRefs?.slice(0, 25).flatMap((ref, index) => {
        const observation = this.status(area, ref);
        if (!('values' in observation)) return [];
        return [{ item: index + 1, status: observation.status, reasonCodes: observation.reasonCodes, values: observation.values,
          observedAt: observation.observedAt && observation.observedAt.slice(0, 16) + 'Z', freshness: observation.freshness }];
      });
      return { ...safe, observedAt: observedAt && observedAt.slice(0, 16) + 'Z', ...(items?.length && { items }) };
    });
    const maintenance = areas.includes('maintenance') ? (this.readMaintenanceEvents?.() ?? [])
      .filter(event => safeReason('maintenance', event.code)).map(event => ({ ...event, area: 'maintenance' as const })) : [];
    const events = [...this.events, ...maintenance].filter(event => areas.includes(event.area) && now >= event.at && now - event.at <= day)
      .sort((a, b) => b.at - a.at).slice(0, 200)
      .map(({ area, at, code }) => ({ area, minutesAgo: Math.floor((now - at) / minute), code }));
    const files = {
      'README.txt': 'OEP Doctor problem report\nRedacted observations selected by the owner. Events are relative to the time of export.\n',
      'diagnostics.json': JSON.stringify({ schemaVersion: 1, diagnostics }, null, 2) + '\n',
      'events.json': JSON.stringify({ schemaVersion: 1, events }, null, 2) + '\n',
    };
    const bytes = Object.values(files).join('');
    if (Buffer.byteLength(bytes) > 1024 * 1024 ||
        /(?:https?:\/\/|[a-z]:\\\\|(?:authorization|password|api[_-]?key|cookie)\s*["':=]|-----BEGIN )/i.test(bytes)) {
      throw new Error('doctor-export-blocked');
    }
    return { files, zip: zipSync(Object.fromEntries(Object.entries(files).map(([name, text]) => [name, strToU8(text)]))) };
  }
}
