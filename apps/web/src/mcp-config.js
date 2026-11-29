import { managedMcpHeader, mcpHeaderName, secretMcpHeader } from '../../../packages/mcp/header-policy.js';

export const credentialPlaceholder = '<Stored in Windows credentials>';
export const missingCredential = '<Enter credential>';
export const executableFolder = (path) => /^([a-z]:[\\/](?:.*[\\/])?)[^\\/]+\.exe$/i.exec(path)?.[1]
  ?.replace(/(?<=.{3})[\\/]$/, '') ?? '';
const placeholderHint = (value) => [credentialPlaceholder, missingCredential].includes(value) ? value :
  /\$\{(?:env:)?[A-Za-z_][\w]*\}|\{env:[A-Za-z_][\w]*\}/.exec(value)?.[0] ?? '';
const placeholder = (value) => Boolean(placeholderHint(value));

const record = (value) => value && typeof value === 'object' && !Array.isArray(value);
const pathKey = (path) => JSON.stringify(path);
const lineAt = (text, offset) => text.slice(0, offset).split('\n').length;

// Track property locations and syntax errors without relying on engine error wording.
function propertyLines(text) {
  const tokens = text.matchAll(/"(?:\\.|[^"\\])*"|[{}:[\],]|[^\s{}:[\],"]+/g);
  const lines = new Map();
  const next = () => tokens.next().value ?? { 0: '', index: text.length };
  const invalid = (token) => { throw { code: 'invalid', line: lineAt(text, token.index) }; };
  const string = (token) => {
    if (!token[0].startsWith('"')) invalid(token);
    try { return JSON.parse(token[0]); }
    catch { invalid(token); }
  };
  const read = (path, token, depth) => {
    if (depth > 80) invalid(token);
    if (token[0] === '{') {
      let key = next();
      if (key[0] === '}') return;
      for (;;) {
        const child = [...path, string(key)];
        if (lines.has(pathKey(child))) throw { code: 'duplicate', line: lineAt(text, key.index) };
        lines.set(pathKey(child), key.index);
        const colon = next();
        if (colon[0] !== ':') invalid(colon);
        read(child, next(), depth + 1);
        const separator = next();
        if (separator[0] === '}') return;
        if (separator[0] !== ',') invalid(separator);
        key = next();
      }
    }
    if (token[0] === '[') {
      let index = 0;
      let item = next();
      if (item[0] === ']') return;
      for (;;) {
        read([...path, index++], item, depth + 1);
        const separator = next();
        if (separator[0] === ']') return;
        if (separator[0] !== ',') invalid(separator);
        item = next();
      }
    }
    if (token[0].startsWith('"')) string(token);
    else if (!/^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)$/.test(token[0])) invalid(token);
  };
  read([], next(), 0);
  const remaining = next();
  if (remaining[0]) invalid(remaining);
  return lines;
}

export function serverSnippet(text, { secretNames = [], discardSecrets = false, defaults = {} } = {}) {
  let parsed;
  let lines;
  try { lines = propertyLines(text); parsed = JSON.parse(text); }
  catch (error) {
    if (error.line) return { error };
    const offset = /position (\d+)/.exec(error.message)?.[1];
    const line = /line (\d+)/.exec(error.message)?.[1];
    return { error: { code: 'invalid', line: line ? Number(line) : lineAt(text, offset === undefined ? text.length : Number(offset)) } };
  }
  const lineFor = (path) => {
    for (let size = path.length; size > 0; size--) {
      const offset = lines.get(pathKey(path.slice(0, size)));
      if (offset !== undefined) return lineAt(text, offset);
    }
    return 1;
  };
  const warnings = [];
  const fail = (path, code = 'invalid') => { throw { code, line: lineFor(path) }; };
  const warnUnknown = (object, path, supported) => {
    for (const key of Object.keys(object)) {
      if (!supported.includes(key)) warnings.push({ code: 'unknown', line: lineFor([...path, key]) });
    }
  };
  try {
    if (!record(parsed)) fail([]);
    const wrapper = ['mcpServers', 'servers', 'mcp'].find((key) => Object.hasOwn(parsed, key));
    const root = wrapper ? [wrapper] : [];
    if (wrapper) warnUnknown(parsed, [], [wrapper]);
    const direct = !wrapper && ['url', 'command', 'type'].some((key) => Object.hasOwn(parsed, key));
    const entries = wrapper ? parsed[wrapper] : parsed;
    if (!record(entries) || !direct && Object.keys(entries).length !== 1) fail(root);
    const [name, entry] = direct ? [parsed.name ?? defaults.name ?? '', parsed] : Object.entries(entries)[0];
    const path = direct ? [] : [...root, name];
    const problem = (key, code) => fail([...path, key], code);
    if (!record(entry)) fail(path);
    if (typeof name !== 'string' || name.length > 80 || /[\u0000-\u001f]/.test(name)) problem('name', 'name');
    if (entry.type === 'sse') problem('type', 'sse');
    const local = ['local', 'stdio', undefined].includes(entry.type) && entry.command !== undefined && !entry.url;
    if (!local && !['remote', 'http', 'streamable-http', 'streamableHttp', undefined].includes(entry.type)) problem('type', 'url');
    if (!local && (typeof entry.url !== 'string' || placeholder(entry.url))) problem('url', 'url');
    if (entry.enabled !== undefined && typeof entry.enabled !== 'boolean') problem('enabled');
    const common = ['type', 'enabled', 'timeout', 'requestOptions', 'oep', ...(direct ? ['name'] : [])];
    warnUnknown(entry, path, [...common, ...(local ? ['command', 'args', 'cwd', 'env', 'environment'] : ['url', 'headers', 'oauth', 'scopes'])]);
    const timeout = (value, max, location) => {
      if (!Number.isInteger(value) || value < 100 || value > max) fail(location, 'timeout');
      return value;
    };
    if (entry.requestOptions !== undefined && !record(entry.requestOptions)) problem('requestOptions');
    if (entry.requestOptions) warnUnknown(entry.requestOptions, [...path, 'requestOptions'], ['timeout']);
    if (entry.oep !== undefined && !record(entry.oep)) problem('oep');
    const options = entry.oep ?? {};
    const optionsPath = [...path, 'oep'];
    warnUnknown(options, optionsPath, ['localService', 'appliesToProjects', 'dataScope', 'startup', 'catalog']);
    for (const [key, valid] of Object.entries({ localService: typeof options.localService === 'boolean',
      appliesToProjects: Array.isArray(options.appliesToProjects) && options.appliesToProjects.every((id) => typeof id === 'string'),
      dataScope: typeof options.dataScope === 'string' })) {
      if (Object.hasOwn(options, key) && !valid) fail([...optionsPath, key]);
    }
    const max = local ? 120000 : 600000;
    const nestedTimeout = entry.requestOptions?.timeout;
    if (entry.timeout !== undefined) timeout(entry.timeout, max, [...path, 'timeout']);
    if (nestedTimeout !== undefined) timeout(nestedTimeout, max, [...path, 'requestOptions', 'timeout']);
    const timeouts = { ...defaults.timeouts };
    if (nestedTimeout !== undefined || entry.timeout !== undefined) timeouts.execution = nestedTimeout ?? entry.timeout;
    for (const phase of ['startup', 'catalog']) {
      if (Object.hasOwn(options, phase)) timeouts[phase] = timeout(options[phase], 120000, [...optionsPath, phase]);
    }
    const definition = { name, transport: local ? 'stdio' : 'remote', enabled: entry.enabled ?? defaults.enabled ?? true,
      localService: options.localService ?? defaults.localService ?? false, timeouts,
      appliesToProjects: options.appliesToProjects ?? defaults.appliesToProjects ?? [], dataScope: options.dataScope ?? defaults.dataScope ?? '' };
    const credential = (name, value) => {
      const hint = placeholderHint(value);
      return { name, value: discardSecrets || hint ? '' : value, placeholder: hint };
    };
    if (local) {
      if (entry.args !== undefined && !Array.isArray(entry.args)) problem('args');
      const command = Array.isArray(entry.command) ? entry.command : [entry.command, ...(entry.args ?? [])];
      if (!command.length || !command.every((argument) => typeof argument === 'string' && !placeholder(argument))) problem('command');
      if (entry.cwd !== undefined && typeof entry.cwd !== 'string') problem('cwd');
      const key = Object.hasOwn(entry, 'environment') ? 'environment' : 'env';
      const variables = entry[key] ?? {};
      if (!record(variables)) problem(key);
      const credentials = Object.entries(variables).map(([name, value]) => {
        if (typeof value !== 'string') fail([...path, key, name]);
        return credential(name, value);
      });
      Object.assign(definition, { command, cwd: entry.cwd ?? executableFolder(command[0]), credentials });
    } else {
      const headers = entry.headers ?? {};
      if (!record(headers)) problem('headers', 'headers');
      const plainHeaders = [];
      const credentials = [];
      const known = new Set(secretNames.map((name) => name.toUpperCase().replaceAll('-', '_')));
      const seen = new Set();
      if (Object.keys(headers).length > 30) problem('headers', 'headers');
      for (const [name, value] of Object.entries(headers)) {
        const headerPath = [...path, 'headers', name];
        const key = name.toUpperCase().replaceAll('-', '_');
        if (typeof value !== 'string' || !mcpHeaderName.test(name) || managedMcpHeader.test(name) || seen.has(key)) fail(headerPath, 'headers');
        seen.add(key);
        if (known.has(key) || placeholder(value) || secretMcpHeader(name, value)) credentials.push(credential(name, value));
        else plainHeaders.push({ name, value });
      }
      let oauth;
      if (entry.oauth !== undefined && entry.oauth !== false) {
        const settings = entry.oauth;
        if (!record(settings)) problem('oauth', 'oauth');
        warnUnknown(settings, [...path, 'oauth'], ['client', 'client_id', 'clientId', 'client_secret', 'clientSecret', 'scopes', 'scope']);
        if (credentials.length) problem('headers', 'oauth-headers');
        const id = settings.client_id ?? settings.clientId ?? '';
        const secret = settings.client_secret ?? settings.clientSecret ?? '';
        const scopes = settings.scopes ?? settings.scope ?? entry.scopes ?? [];
        if ([id, secret].some((value) => typeof value !== 'string') ||
            typeof scopes !== 'string' && (!Array.isArray(scopes) || !scopes.every((scope) => typeof scope === 'string')) || placeholder(String(scopes))) {
          problem('oauth', 'oauth');
        }
        const client = settings.client ?? (id || secret ? 'static' : 'dynamic');
        if (!['static', 'dynamic'].includes(client)) problem('oauth', 'oauth');
        const idPlaceholder = placeholderHint(id);
        const secretPlaceholder = placeholderHint(secret);
        oauth = { client, id: idPlaceholder ? '' : id, idPlaceholder,
          secret: discardSecrets || secretPlaceholder ? '' : secret,
          secretPlaceholder: secretPlaceholder || (discardSecrets && secret ? missingCredential : ''),
          scopes: Array.isArray(scopes) ? scopes.join('\n') : scopes };
      }
      Object.assign(definition, { url: entry.url, plainHeaders, credentials, oauth });
    }
    return { definition, warnings, lineFor: (...keys) => lineFor([...path, ...keys]) };
  } catch (error) {
    return { error: error.line ? error : { code: 'invalid', line: 1 }, warnings };
  }
}

export function splitMcpImport(text) {
  propertyLines(text); // Reject duplicate keys before normalizing descriptors.
  const parsed = JSON.parse(text);
  if (!record(parsed)) return [];
  const wrapper = ['mcpServers', 'servers', 'mcp'].find(key => Object.hasOwn(parsed, key));
  if (!wrapper && ['url', 'command', 'type'].some(key => Object.hasOwn(parsed, key))) return [text];
  if (wrapper && Object.keys(parsed).length !== 1) return [];
  const entries = wrapper ? parsed[wrapper] : parsed;
  if (!record(entries) || Object.keys(entries).length > 20) return [];
  return Object.entries(entries).map(([name, value]) => JSON.stringify({ mcpServers: { [name]: value } }));
}

export function formatMcpConfig(definition) {
  const { name, enabled, transport, command, cwd, url, plainHeaders, credentials, oauth, timeouts, localService,
    appliesToProjects, dataScope } = definition;
  const redacted = credentials.filter(({ name }) => name).map(({ name, configured }) =>
    [name, configured ? credentialPlaceholder : missingCredential]);
  const options = { ...(localService && { localService }), ...(appliesToProjects?.length && { appliesToProjects }),
    ...(dataScope && { dataScope }), ...(timeouts.startup !== 15000 && { startup: timeouts.startup }),
    ...(timeouts.catalog !== 15000 && { catalog: timeouts.catalog }) };
  const entry = transport === 'stdio' ? { type: 'stdio', command: command[0], ...(command.length > 1 && { args: command.slice(1) }), cwd,
    ...(redacted.length && { env: Object.fromEntries(redacted) }) }
    : { type: 'http', url, ...((plainHeaders.length || redacted.length) && { headers: Object.fromEntries([
      ...plainHeaders.filter(({ name, value }) => name && !secretMcpHeader(name, value)).map(({ name, value }) => [name, value]), ...redacted,
    ]) }), ...(oauth && { oauth: { client: oauth.client, ...(oauth.client === 'static' && {
      client_id: oauth.id || oauth.idPlaceholder || (oauth.configured ? credentialPlaceholder : missingCredential),
      client_secret: oauth.configured ? credentialPlaceholder : missingCredential,
    }), scopes: oauth.scopes.trim().split(/\s+/).filter(Boolean) } }) };
  return JSON.stringify({ mcpServers: { [name]: { ...entry, ...(enabled === false && { enabled }),
    requestOptions: { timeout: timeouts.execution }, ...(Object.keys(options).length && { oep: options }) } } }, null, 2);
}
