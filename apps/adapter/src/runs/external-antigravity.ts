import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { ensureCopyDirectory } from './external-copy.ts';
import { helperOutputLimit } from './external-cli.ts';
import type { CliReceipt } from './external-executor.ts';
import { antigravityModelOptions, type HelperModel, type ModelSelection } from './helper-models.ts';
import { classifyHelperFailure, type HelperFailureCode } from './external-failure.ts';
import { checkDirectory, scopedPath } from './workspace.ts';

const appDataName = 'antigravity-cli';
const profileName = 'antigravity-profile';
const generationFile = 'antigravity-profile-id';
const osEnvironment = /^(?:SystemRoot|WINDIR|ComSpec|PATH|PATHEXT|ProgramFiles(?:\(x86\))?|ProgramW6432|SystemDrive|HTTPS?_PROXY|NO_PROXY|SSL_CERT_(?:FILE|DIR)|NODE_EXTRA_CA_CERTS|USERNAME|USERDOMAIN|COMPUTERNAME|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS)$/i;
const lineLimit = 8 * 1024 * 1024;
const profileId = '[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}';
const profileIdPattern = new RegExp('^' + profileId + '$');
const profileNamePattern = new RegExp('^' + profileName + '(?:-' + profileId + ')?$');

function plainFile(path: string) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (info && (!info.isFile() || info.isSymbolicLink())) throw new Error('Invalid Antigravity profile file');
  return info;
}

function replaceText(path: string, contents: string, keepOnPermissionError = false) {
  const existing = plainFile(path);
  if (existing && existing.size === Buffer.byteLength(contents) && readFileSync(path, 'utf8') === contents) return;
  const pending = path + '-' + randomUUID() + '.tmp';
  writeFileSync(pending, contents, { flag: 'wx' });
  try { renameSync(pending, path); }
  catch (error) {
    if (!keepOnPermissionError || (error as NodeJS.ErrnoException).code !== 'EPERM' || !plainFile(path)) throw error;
  } finally { rmSync(pending, { force: true }); }
}

function profileGeneration(root: string) {
  const path = scopedPath(root, generationFile);
  const info = plainFile(path);
  if (!info) return '';
  if (info.size !== 37) throw new Error('Invalid Antigravity profile ID');
  const id = readFileSync(path, 'utf8').trim();
  if (!profileIdPattern.test(id)) throw new Error('Invalid Antigravity profile ID');
  return '-' + id;
}

export function cleanRetiredAntigravityProfiles(root: string) {
  let retired: string[];
  try {
    const directory = lstatSync(root, { throwIfNoEntry: false });
    if (!directory) return false;
    if (!directory.isDirectory() || directory.isSymbolicLink()) return true;
    const active = profileName + profileGeneration(root);
    retired = readdirSync(root).filter(name => name !== active && profileNamePattern.test(name));
    if (!retired.length) return false;
    checkDirectory(root);
  } catch { return true; }
  let pending = false;
  for (const name of retired) {
    const path = scopedPath(root, name);
    try {
      checkDirectory(path);
      rmSync(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    } catch {
      pending = true;
    }
  }
  return pending;
}

export function resetAntigravityProfile(root: string) {
  checkDirectory(root);
  const previous = scopedPath(root, profileName + profileGeneration(root));
  if (lstatSync(previous, { throwIfNoEntry: false })) checkDirectory(previous);
  // Use a new native profile name as well as a new home, so stale native state is never selected again.
  replaceText(scopedPath(root, generationFile), randomUUID() + '\n');
  return cleanRetiredAntigravityProfiles(root);
}

export function antigravityProfile(root: string, owner: NodeJS.ProcessEnv, minimal = false) {
  const generation = profileGeneration(root);
  const profile = ensureCopyDirectory(root, profileName + generation);
  const home = ensureCopyDirectory(profile, 'home');
  const geminiRoot = join(home.root, '.gemini');
  mkdirSync(geminiRoot, { recursive: true });
  const gemini = { root: geminiRoot, inode: String(checkDirectory(geminiRoot).ino) };
  const appData = appDataName + generation;
  const data = ensureCopyDirectory(gemini, appData);
  const cwd = ensureCopyDirectory(profile, 'empty-workspace').root;
  const temp = ensureCopyDirectory(profile, 'temp').root;
  const environment: Record<string, string> = {};
  for (const [name, value] of Object.entries(owner)) {
    if (value !== undefined && osEnvironment.test(name)) environment[name] = value;
  }
  Object.assign(environment, { HOME: home.root, USERPROFILE: home.root, GEMINI_HOME: gemini.root,
    APPDATA: ensureCopyDirectory(profile, 'roaming').root, LOCALAPPDATA: ensureCopyDirectory(profile, 'local').root,
    TEMP: temp, TMP: temp, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' });
  // Replace only the managed policy. Sign-in state belongs to agy and is never read by OEP.
  const scope = profile.root.replaceAll('\\', '/');
  const policy = { allowNonWorkspaceAccess: false, permissions: { deny: ['command(*)', 'mcp(*)', 'read_url(*)', 'execute_url(*)', 'download_url(*)',
    ...['read_file', 'write_file'].flatMap(verb => [verb + '(' + scope + ')', verb + '(' + scope + '/**)'])] } };
  const preferences = { auth: { type: 'oauth-personal' }, agentMode: 'accept-edits',
    disableSlashCommands: true, historySize: 0 };
  replaceText(join(data.root, 'settings.json'), JSON.stringify({ ...(!minimal && preferences), ...policy }) + '\n', true);
  const selectors = ['--gemini-dir', gemini.root, '--app-data-dir', appData, '--include-default-customizations=false', '--disable-telemetry'];
  return { cwd, environment, selectors };
}

type ObjectRecord = Record<string, unknown>;
const record = (value: unknown): ObjectRecord | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as ObjectRecord : undefined;

// ACP metadata and error text may contain account or authentication information. Only the assistant's text ever
// becomes a transcript. Filter provider OAuth forms after assembling the chunks so split credentials stay private.
function replyText(text: string) {
  const mask = (value: string) => {
    let end = value.length;
    while (value[end - 1] === '.' || value[end - 1] === ')') end--;
    return '[redacted]' + value.slice(end);
  };
  return text.replace(/https?:\/\/(?:accounts\.google\.com(?=[:/?#\s]|$)|oauth2\.googleapis\.com(?=[:/?#\s]|$)|(?:www\.)?googleapis\.com\/oauth2(?=[/?#\s]|$)|antigravity\.google\/oauth-callback(?=[/?#\s]|$))[^\s<>"']*/gi, mask)
    .replace(/\bya29\.[\w.-]+/g, mask);
}

const replyFrame = /(?<!\\)"sessionUpdate"\s*:\s*"agent_message_chunk"/;

const settingsError = /\b(?:settings(?:\.json)?(?:\s+\w+){0,3}\s+(?:invalid|rejected|malformed)|(?:unknown|unrecognized|unsupported|invalid)\s+(?:setting|settings key)\b|(?:load|parse|read)(?:ing)?\s+(?:the\s+)?settings\b.*(?:error|fail)|(?:error|fail)[^\r\n]{0,100}(?:loading|parsing|reading)\s+settings)\b/i;

function deniedPermission(params: unknown) {
  const options = record(params)?.options;
  const choices = Array.isArray(options) ? options.map(record) : [];
  for (const kind of ['reject_once', 'reject_always']) {
    const choice = choices.find(option => option?.kind === kind && typeof option.optionId === 'string' && option.optionId);
    if (choice) return { outcome: 'selected', optionId: choice.optionId };
  }
  return { outcome: 'cancelled' };
}

/** One ACP connection, with a fresh session and at most one session/prompt request. */
export function antigravityExchange(cwd: string, prompt?: string, selection?: ModelSelection, inspectCatalog = false) {
  const decoder = new StringDecoder('utf8');
  let buffered = '';
  let discardedTail: string | undefined;
  let send: (message: ObjectRecord) => void;
  let end: () => void;
  let state: 'unknown' | 'ready' = 'unknown';
  let expected = 1;
  let sessionId: string | undefined;
  let reply = '';
  let replyBytes = 0;
  let separate = false;
  let completed = false;
  let overflow = false;
  let failureCode: HelperFailureCode | undefined;
  let rejectedSettings = false;
  const errorDecoder = new StringDecoder('utf8');
  let stderrTail = '';
  let stderrCode: HelperFailureCode | undefined;
  let stderrAuth = false;
  let models: HelperModel[] = [];
  let effortOption: string | undefined;
  let modelOption: string | undefined;
  let currentModel: unknown;
  let candidates: HelperModel[] = [];
  let inspecting: HelperModel | undefined;
  let catalogRequest = 6;
  const inspectError = (evidence: string) => {
    rejectedSettings ||= settingsError.test(evidence);
    return classifyHelperFailure(evidence);
  };
  const finish = () => { expected = 0; end(); };
  const request = (id: number, method: string, params: ObjectRecord) => {
    expected = id;
    send({ jsonrpc: '2.0', id, method, params });
  };
  const nextModel = () => {
    inspecting = candidates.shift();
    if (inspecting && modelOption) request(catalogRequest++, 'session/set_config_option', { sessionId, configId: modelOption, value: inspecting.id });
    else finish();
  };
  const frame = (line: string) => {
    if (!expected || !line.trim()) return;
    let message: ObjectRecord | undefined;
    try { message = record(JSON.parse(line)); }
    catch { finish(); return; }
    if (message?.jsonrpc !== '2.0') { finish(); return; }
    const { id, method } = message;
    if (typeof method === 'string') {
      if (typeof id === 'number' || typeof id === 'string') {
        // The client grants neither permission nor terminal/filesystem capabilities.
        send({ jsonrpc: '2.0', id, ...(method === 'session/request_permission'
          ? { result: { outcome: deniedPermission(message.params) } } : { error: { code: -32601, message: 'Method not supported' } }) });
      } else if (expected === 3 && method === 'session/update') {
        const params = record(message.params);
        const update = record(params?.update);
        const content = record(update?.content);
        if (params?.sessionId !== sessionId) return;
        if (update?.sessionUpdate === 'tool_call') separate = Boolean(reply);
        if (update?.sessionUpdate === 'agent_message_chunk' && content?.type === 'text' && typeof content.text === 'string' && content.text) {
          const chunk = (separate ? '\n\n' : '') + content.text;
          separate = false;
          replyBytes += Buffer.byteLength(chunk);
          if (replyBytes > helperOutputLimit) { overflow = true; finish(); }
          else reply += chunk;
        }
      }
      return;
    }
    if (id !== expected) return;
    const error = record(message.error);
    if (inspecting && expected >= 6) {
      if (!error) {
        const options = antigravityModelOptions(message.result);
        if (options.effortLevels.length) {
          inspecting.efforts = options.effortLevels;
          inspecting.defaultEffort = options.defaultEffort;
        }
      }
      nextModel();
      return;
    }
    if (message.error !== undefined) {
      const evidence = [error?.message, error?.code, record(error?.data)?.message, record(error?.data)?.status]
        .filter(value => typeof value === 'string' || typeof value === 'number').join(' ');
      failureCode = error?.code === -32000 ? 'external-cli-sign-in' : inspectError(evidence);
      finish();
      return;
    }
    const result = record(message.result);
    if (expected === 1 && result?.protocolVersion === 1) {
      request(2, 'session/new', { cwd, mcpServers: [] });
      return;
    }
    if (expected === 2 && typeof result?.sessionId === 'string' && result.sessionId) {
      state = 'ready';
      sessionId = result.sessionId;
      const options = antigravityModelOptions(result);
      models = options.models;
      modelOption = options.modelOption;
      currentModel = options.currentModel;
      effortOption = options.effortOption;
      if (inspectCatalog && modelOption) {
        candidates = models.filter(model => model.id !== currentModel && !model.efforts?.length);
        nextModel();
        return;
      }
      if (prompt !== undefined) {
        if (selection?.model) {
          if (options.modelOption) request(4, 'session/set_config_option', { sessionId, configId: options.modelOption, value: selection.model });
          else request(4, 'session/set_model', { sessionId, modelId: selection.model });
          return;
        }
        request(3, 'session/prompt', { sessionId, prompt: [{ type: 'text', text: prompt }] });
        return;
      }
    }
    if (expected === 4 && selection?.effort) {
      effortOption = antigravityModelOptions(result).effortOption ?? effortOption;
      if (!effortOption) { failureCode = 'external-cli-arguments'; finish(); return; }
      request(5, 'session/set_config_option', { sessionId, configId: effortOption, value: selection.effort });
      return;
    }
    if (expected === 4 || expected === 5) {
      request(3, 'session/prompt', { sessionId, prompt: [{ type: 'text', text: prompt }] });
      return;
    }
    completed = expected === 3 && (result?.stopReason === 'end_turn' || result?.stopReason === 'refusal');
    finish();
  };
  return {
    models: () => models,
    canInspectModels: () => Boolean(modelOption && models.some(model => model.id !== currentModel && !model.efforts?.length)),
    start(write: (line: string) => void, closeInput: () => void) {
      send = message => write(JSON.stringify(message) + '\n');
      end = closeInput;
      request(1, 'initialize', { protocolVersion: 1, clientCapabilities: {} });
    },
    receive(chunk: Buffer, stream: 0 | 1 = 0) {
      if (stream === 1) {
        stderrTail = (stderrTail + errorDecoder.write(chunk)).slice(-8192);
        stderrCode = inspectError(stderrTail) ?? stderrCode;
        stderrAuth ||= stderrCode === 'external-cli-sign-in';
        return true;
      }
      if (!expected) return true;
      const lines = decoder.write(chunk).split('\n');
      for (let index = 0; index < lines.length; index++) {
        const complete = index < lines.length - 1;
        const line = lines[index];
        if (discardedTail !== undefined || buffered.length + line.length > lineLimit) {
          // Keep only enough to recognize a split reply marker. Oversized tool frames never accumulate in memory.
          const fragment = (discardedTail ?? buffered) + line;
          if (replyFrame.test(fragment)) return false;
          buffered = '';
          discardedTail = complete ? undefined : fragment.slice(-128);
          continue;
        }
        buffered += line;
        if (!complete) break;
        frame(buffered);
        buffered = '';
        if (overflow) return false;
      }
      return true;
    },
    result(receipt: CliReceipt): CliReceipt {
      if (receipt.reason || receipt.orphans) return receipt;
      const code = failureCode ?? stderrCode;
      if (prompt === undefined && state !== 'ready' && (code === 'external-cli-sign-in' || stderrAuth) && receipt.exit !== null) {
        return { ...receipt, exit: 0, stdout: 'signed-out' };
      }
      if (prompt === undefined && state !== 'ready' && rejectedSettings) {
        return { ...receipt, exit: 1, probeIssue: 'antigravity-settings-rejected' };
      }
      if (receipt.exit === null) return receipt;
      if (prompt !== undefined && rejectedSettings && !completed) {
        return { ...receipt, exit: receipt.exit || 1, failureCode: 'external-cli-arguments' };
      }
      if (prompt !== undefined && code && (!completed || receipt.exit !== 0)) return { ...receipt, exit: receipt.exit || 1, failureCode: code };
      if (receipt.exit !== 0) return receipt;
      if (prompt === undefined) return { ...receipt, stdout: state };
      return { ...receipt, stdout: completed ? JSON.stringify({ response: replyText(reply) }) : '' };
    },
  };
}
