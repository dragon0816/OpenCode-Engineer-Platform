// Must stay the first import: later modules resolve release files when they load.
import './release-root.mjs';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, readFileSync, writeFileSync, readdirSync, mkdirSync, copyFileSync, lstatSync, utimesSync } from 'node:fs';
import { basename, dirname, join, relative, sep } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { legacyAgentRows, verifyAgentLedger } from '../../apps/adapter/src/runs/agent-ledger.ts';
import { RoutedMessages } from '../../apps/adapter/src/runs/routed-messages.ts';
import { verifyWorkItems } from '../../apps/adapter/src/runs/work-items.ts';
import { verifyDelegations } from '../../apps/adapter/src/runs/delegation-schema.ts';
import { verifyBudgetChoice } from '../../apps/adapter/src/runs/delegation-ledger.ts';
import { verifySubagentRuns } from '../../apps/adapter/src/runs/subagent-ledger.ts';
import { verifyAgentKinds } from '../../apps/adapter/src/runs/agent-kinds.ts';
import { legacyProjectComputers, verifyProjectComputers } from '../../apps/adapter/src/runs/project-computers.ts';
import { verifyAgentModelSources, verifyExternalHelperLimits, verifyExternalHelpers } from '../../apps/adapter/src/runs/external-schema.ts';
import { verifyReferences } from '../../apps/adapter/src/runs/reference-ledger.ts';
import { legacyAllowlistRef, legacyChannelAccounts, legacyChannels, telegramCredentialRef, verifyTelegramSettings } from '../../apps/adapter/src/channels/accounts.ts';
import { legacyChannelRows, legacyTelegramTables, migratedChannelTables, telegramInboxVersion, verifyChannelConversations }
  from '../../apps/adapter/src/telegram/channel-migration.ts';
import { openBiReviewStore, verifyBiSourceOwners, verifyBiSourceReceipts } from '../../apps/adapter/src/bi/source-ownership.ts';
import { biOwnershipTables, legacyBiOwnership, openBiChannelStore, verifyBiOwnership } from '../../packages/knowledge/src/bi/ownership.ts';
import { dataMigrations } from './data-migrations.ts';
import { assistantSettingsVersion, attentionVersion, businessCardsVersion, capabilitiesVersion, capabilityRevisionsVersion, externalHelperLimitsVersion, hostGrantsVersion,
  kbGitVersion, modelNotesVersion, pluginEventsVersion, pluginIntakeVersion, projectFoldersVersion, projectLocationsVersion, projectsRootVersion, projectSettingsVersion,
  agentOrchestrationVersion, agentPluginBindingsVersion, agentPluginInstallKeysVersion, agentPluginsVersion, chatWorkflowPreviewsVersion, subagentRunsVersion, agentKindsVersion, projectComputersVersion, agentAppReadsVersion, modelPickerVersion, orchestrationChoicesVersion, projectAclPendingVersion, routedMessagesVersion, scheduledTasksVersion, sessionModelUpdatesVersion,
  shareInstallationsVersion, webToolsVersion, workbookCapabilityVersion,
  workflowFormsVersion, workflowRunsVersion } from '../../apps/adapter/src/runs/ledger.ts';
import { BusinessCards } from '../../apps/adapter/src/runs/business-card-store.ts';
import { legacyWorkbookGrants, verifyCapabilities, verifyCapabilityRevisions, verifyModelNotes, verifyShareInstallations } from '../../apps/adapter/src/runs/web-store.ts';
import { WorkflowStore } from '../../apps/adapter/src/runs/workflow-store.ts';
import { HostGrants } from '../../apps/adapter/src/runs/host-grants.ts';
import { legacyScheduledRows, ScheduledTaskStore } from '../../apps/adapter/src/runs/scheduled-task-store.ts';
import { biWorkingDeletionVersion, cardReviewVersion, conversionArtifactsVersion, conversionReviewVersion, gitEditionsVersion,
  importedKnowledgeVersion, knowledgeIntroductionVersion, liveBlobIndexVersion, liveSourceIndexVersion, verifyCardDecisions, verifyConversionArtifacts,
  verifyConversionReviews, verifyGitEditions, verifyLiveBlobIndex, verifyLiveSourceIndex, verifyPublishedImports,
  workflowSourceBlobHashes } from '../../packages/knowledge/src/store.ts';
import { verifyKnowledgeGit } from '../../apps/adapter/src/knowledge-git/state.ts';
import { knowledgeGitFolder } from '../../apps/adapter/src/http/knowledge-git.ts';
import { pluginRegistryVersion, verifyPluginRegistry } from '../../apps/adapter/src/plugins/schema.ts';
import { diagnosticPath, isOepDatabase } from './snapshot-paths.mjs';
import { mcpOAuthFolder } from '../../apps/adapter/src/opencode/mcp-oauth-storage.ts';
import { sharePlatformFolder } from '../../apps/adapter/src/share-platform/storage.ts';
import { mcpOAuthCredentialName } from '../../apps/adapter/src/runs/custom-mcp-credentials.ts';
import { gatewayCredentialEnvironment, gatewayCredentialNames } from '../../apps/adapter/src/opencode/gateway.ts';

const [mode, root, destination] = process.argv.slice(2);
const quote = (name) => '"' + name.replaceAll('"', '""') + '"';
const localName = (path) => relative(root, path).split(sep).join('/') || '.';
class SnapshotError extends Error {
  constructor(path, check) {
    super(`【${diagnosticPath(path)}】${check}`);
  }
}

// A short reason for an unexpected failure. It carries no data values, file contents, paths or URLs:
// only the error class and code, SQLite's result code and text, an allowlisted message of our own
// checks, and the names of the functions that failed.
function failureDetail(error) {
  if (!(error instanceof Error)) return '原因：非 Error 例外 ' + typeof error + '。';
  const safe = (text, limit = 120) => typeof text === 'string' && text.length <= limit &&
    /^[A-Za-z][A-Za-z0-9 _.,:()'-]*$/.test(text) ? text : undefined;
  const parts = [safe(error.name, 40) ?? 'Error'];
  if (typeof error.code === 'string' && /^[A-Z][A-Z0-9_]{1,40}$/.test(error.code)) parts.push(error.code);
  if (typeof error.syscall === 'string' && /^[a-z_]{1,20}$/.test(error.syscall)) parts.push(error.syscall);
  if (Number.isInteger(error.errcode)) parts.push('errcode ' + error.errcode);
  const sqlite = error.code === 'ERR_SQLITE_ERROR';
  // System errors name paths and JSON errors quote data, so only SQLite and plain errors keep their message.
  const message = sqlite || error.constructor === Error && !error.code ? safe(error.message) : undefined;
  if (message) parts.push(message);
  else if (sqlite && safe(error.errstr)) parts.push(error.errstr);
  const frames = String(error.stack ?? '').split('\n').slice(1)
    .map((line) => /^\s*at (?:async )?(?:new )?([A-Za-z_$][\w$.<>]{0,60}) \(/.exec(line)?.[1])
    .filter((name) => name && !/^(?:Object|Module|ModuleJob|process|node:)/.test(name)).slice(0, 4);
  return '原因：' + parts.join(' ') + (frames.length ? '，位置 ' + frames.join(' < ') : '') + '。';
}

async function check(path, description, operation) {
  try { return await operation(); }
  catch (error) {
    if (error instanceof SnapshotError) throw error;
    throw new SnapshotError(path, description + failureDetail(error));
  }
}

async function credentials(dataRoot = root) {
  const folder = join(dataRoot, 'web');
  const path = join(folder, 'web.sqlite');
  const directory = lstatSync(folder, { throwIfNoEntry: false });
  if (!directory) return [];
  if (!directory.isDirectory()) throw new Error('Invalid web directory');
  const file = lstatSync(path, { throwIfNoEntry: false });
  if (!file) return [];
  if (!file.isFile()) throw new Error('Invalid web database');
  return useDatabase(path, (db) => {
    const names = new Set();
    const hasTable = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?");
    const legacyRefs = new Set(legacyChannels.map(({ credentialRef }) => credentialRef));
    if (hasTable.get('channel_accounts')) {
      for (const { credential_ref, allowlist_ref } of db.prepare("SELECT credential_ref, allowlist_ref FROM channel_accounts WHERE provider='telegram'").iterate()) {
        if (!telegramCredentialRef.test(credential_ref) || allowlist_ref !== legacyAllowlistRef) {
          throw new Error('Invalid Telegram credential reference');
        }
        if (!legacyRefs.has(credential_ref)) names.add(credential_ref);
      }
    }
    const mcp = hasTable.get('mcp_servers') ? db.prepare('SELECT id, definition FROM mcp_servers').iterate() : [];
    for (const { id, definition } of mcp) {
      if (!/^[a-f0-9]{32}$/.test(id)) throw new Error('Invalid MCP identifier');
      const { transport, environment, oauth } = JSON.parse(definition);
      const remote = transport === 'remote';
      if (remote && oauth?.client === 'static') names.add(mcpOAuthCredentialName(id));
      for (const { name, reference } of environment) {
        const valid = remote ? /^[A-Za-z][A-Za-z0-9_-]{0,63}$/ : /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
        const suffix = remote ? name.toUpperCase().replaceAll('-', '_') : name.toUpperCase();
        if (!valid.test(name) ||
            reference !== 'OEP_MCP_' + id.toUpperCase() + '_' + suffix) {
          throw new Error('Invalid MCP credential reference');
        }
        names.add(reference);
      }
    }
    return [...names].sort();
  });
}

function* files(directory, { live = false, noLinks = false, keptPaths } = {}) {
  let entries;
  try { entries = readdirSync(directory, { withFileTypes: true }); }
  catch { throw new SnapshotError(localName(directory), '無法列出資料目錄。'); }
  for (const entry of entries) {
    const path = join(directory, entry.name);
    const name = localName(path);
    if (live && excluded(name) && !keptPaths?.has(name)) continue;
    if (entry.isSymbolicLink()) throw new SnapshotError(localName(path), '資料路徑含有連結。');
    if (entry.isDirectory()) yield* files(path, { live, noLinks, keptPaths });
    else if (entry.isFile()) {
      if (noLinks && lstatSync(path).nlink !== 1) throw new SnapshotError(localName(path), '資料路徑含有連結。');
      yield path;
    }
    else throw new SnapshotError(localName(path), '資料項目非一般檔案或目錄。');
  }
}

function useDatabase(path, operation) {
  const db = new DatabaseSync(path, { readOnly: true });
  return Promise.resolve().then(() => operation(db)).finally(() => db.close());
}

function excluded(name) {
  const parts = name.toLowerCase().split('/');
  return parts[0] === 'maintenance.log' || parts[0] === 'backup.manifest.json' ||
    // OEP 1.0.43 to 1.0.45 kept a compiled Job helper program in this cache folder, and set a folder that failed its
    // privacy check aside under the second name. Neither is data: they are left out of backups, so a restore never
    // brings an unsigned program back. Since 1.0.46 OEP builds no program (windows-job-helper.ts) and removes the cache.
    /^job-helper(?:\.rejected-[a-f\d]+)?$/.test(parts[0]) ||
    parts[0] === 'office-previews' ||
    parts[0] === 'searxng' && parts[1] === 'pycache' ||
    (parts[0] === 'web' && (parts[1] === mcpOAuthFolder || parts[1] === sharePlatformFolder ||
      // Protected Git credentials and the publishing key are bound to this Windows user and are not backed up.
      parts[1] === knowledgeGitFolder && parts[2] === 'credentials' ||
      parts[1] === 'profile' && parts[2] === 'cache' ||
      /^launch-/.test(parts[1]) || /^open-.*\.request$/.test(parts[1]))) ||
    parts.at(-1) === 'auth.json';
}

async function fileDigest(path, output) {
  let size = 0;
  const hash = createHash('sha256');
  const timestamps = output ? lstatSync(path) : undefined;
  const input = createReadStream(path, { highWaterMark: 1024 * 1024 });
  if (output) {
    const hashAndCopy = new Transform({
      transform(bytes, _encoding, callback) {
        size += bytes.length;
        hash.update(bytes);
        callback(null, bytes);
      },
    });
    await pipeline(input, hashAndCopy, createWriteStream(output, { flags: 'wx' }));
    utimesSync(output, timestamps.atime, timestamps.mtime);
  } else {
    for await (const bytes of input) {
      size += bytes.length;
      hash.update(bytes);
    }
  }
  return { size, sha256: hash.digest('hex') };
}

async function snapshot(withInventory = false) {
  const names = [...files(root, { live: true, noLinks: true })].map(localName).sort();
  const candidates = new Set(names.map(name => name.toLowerCase()));
  const inventory = [];
  const databases = {};
  for (const name of names) {
    const base = name.replace(/-(?:wal|shm|journal)$/, '');
    if (base !== name && isOepDatabase(base) && candidates.has(base.toLowerCase())) continue;
    const path = join(root, name);
    const output = join(destination, name);
    const sqlite = isOepDatabase(name);
    await check(name, sqlite ? 'SQLite 線上備份失敗。' : '複製檔案失敗。', async () => {
      mkdirSync(join(output, '..'), { recursive: true });
      if (sqlite) {
        await useDatabase(path, (db) => backup(db, output, { rate: 128 }));
        const db = new DatabaseSync(output);
        try { db.exec('PRAGMA journal_mode = DELETE'); } finally { db.close(); }
      } else if (!withInventory) copyFileSync(path, output);
    });
    if (!withInventory) continue;
    const digest = sqlite
      ? await check(name, '讀取檔案以計算 SHA-256 失敗。', () => fileDigest(output))
      : await check(name, '複製檔案失敗。', () => fileDigest(path, output));
    inventory.push({ path: name, ...digest });
    if (sqlite) databases[name] = await check(name, 'SQLite 結構、筆數或發布修訂讀取失敗。', () => describeDatabase(name, output));
  }
  return { inventory, databases };
}

async function describe({ live = false, includeDigest = () => true, keptPaths } = {}) {
  const databases = {};
  const inventory = [];
  for (const path of [...files(root, { live, keptPaths })].sort()) {
    const name = localName(path);
    if (name === 'backup.manifest.json') continue;
    if (includeDigest(name)) {
      const digest = await check(name, '讀取檔案以計算 SHA-256 失敗。', () => fileDigest(path));
      inventory.push({ path: name, ...digest });
    } else inventory.push({ path: name });
    if (isOepDatabase(name)) {
      databases[name] = await check(name, 'SQLite 結構、筆數或發布修訂讀取失敗。', () => describeDatabase(name, path));
    }
  }
  return { inventory, databases };
}

function describeDatabase(name, path) {
  return useDatabase(path, (db) => {
      if (db.prepare('PRAGMA quick_check').get().quick_check !== 'ok') {
        throw new SnapshotError(name, 'SQLite quick_check 完整性檢查失敗。');
      }
      const counts = {};
      for (const { name: table } of db.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all()) {
        counts[table] = db.prepare('SELECT count(*) AS total FROM ' + quote(table)).get().total;
      }
      const publicationFields = counts.publications === undefined ? [] : db.prepare('PRAGMA table_info(publications)').all().map((column) => column.name);
      const revisions = publicationFields.includes('manifest_hash') ? db.prepare(
        'SELECT vault, revision, manifest_hash, input_hash, index_hash FROM publications ORDER BY vault, revision'
      ).all() : [];
      const publicationCounts = {};
      if (revisions.length) {
        const blob = db.prepare('SELECT bytes FROM blobs WHERE hash = ?');
        for (const revision of revisions) {
          const document = JSON.parse(Buffer.from(blob.get(revision.manifest_hash).bytes).toString('utf8'));
          publicationCounts[revision.manifest_hash] = {
            cards: document.cards.length,
            passages: document.passages.length,
            evidence: document.repository?.evidence?.length ?? 0,
            relations: document.relationships.length,
          };
        }
      }
      return { userVersion: db.prepare('PRAGMA user_version').get().user_version, counts, revisions, publicationCounts };
  });
}

function digestRow(values) {
  return createHash('sha256').update(JSON.stringify(values.map((value) =>
    typeof value === 'bigint' ? ['integer', String(value)] :
      value instanceof Uint8Array ? ['blob', Buffer.from(value).toString('base64')] : value))).digest('hex');
}

function rowDigests(db, table, columns, ordered = false) {
  const statement = db.prepare('SELECT ' + columns.map(quote).join(',') + ' FROM ' + quote(table) + (ordered ? ' ORDER BY rowid' : ''));
  statement.setReadBigInts(true);
  const hashes = [...statement.iterate()].map((row) => digestRow(Object.values(row)));
  return ordered ? hashes : hashes.sort();
}

const columnsOf = (db, table) => db.prepare('SELECT name FROM pragma_table_info(?) ORDER BY cid')
  .all(table).map(({ name }) => name);

// These stores create empty tables on first open when upgrading an older schema.
const webAdditions = new Set([
  'web_session_display', 'web_session_project', 'web_preferences', 'web_settings_audit',
  'web_turn_limits', 'web_model_settings', 'web_project_folders', 'web_action_decisions',
  'web_message_annotations', 'web_turn_replies', 'web_session_knowledge_disabled',
  'web_knowledge_settings', 'web_appearance', 'web_sessions', 'attachments', 'web_turns', 'mcp_servers',
  'web_model_catalog', 'web_model_selection',
]);
const knowledgeAdditions = new Set([
  'benchmark_sets', 'inactive_vaults', 'review_uploads', 'review_schemas', 'review_schema_heads',
  'reviews', 'review_edits', 'notification_intents', 'ingest_jobs', 'ingest_effects',
]);
const webV3Empty = new Set(['file_classifications']);
const webV5Empty = new Set(['agent_work_items']);
const webV6Empty = new Set(['delegations', 'delegation_events', 'delegation_request_keys', 'delegation_files', 'delegation_notices']);
const webV7Empty = new Set(['external_helper_settings', 'external_sources', 'external_snapshots', 'external_confirmations']);
const webV8Empty = new Set(['telegram_account_settings', 'delegation_budget_choice']);
const webV9Empty = new Set(['agent_model_sources']);
const webV10Empty = new Set(['local_references', 'local_reference_members', 'local_reference_audit']);
const webV12Empty = new Set(['plugin_packages', 'plugin_installations', 'plugin_operations']);
const webV13Empty = new Set(['web_model_notes']);
const webV14Empty = new Set(['installed_skills', 'capability_defaults', 'imported_workflows', 'workspace_mcp_overrides']);
const webV15Empty = new Set(['workflow_runs', 'workflow_approvals']);
const webV16Empty = new Set(['workflow_settings', 'workflow_inputs', 'workflow_channel_forms']);
const webV17Empty = new Set(['share_installations']);
const webV18Empty = new Set(['business_card_people', 'business_card_proposals', 'business_card_history']);
const webV19Empty = new Set(['skill_revisions', 'workflow_revisions']);
const webV21Empty = new Set(['agent_delegation_settings']);
const webV22Empty = new Set(['assistant_project_folders', 'assistant_project_grants', 'assistant_project_changes']);
const webV23Empty = new Set(['agent_web_settings', 'gateway_search_settings', 'web_tool_audit', 'web_confidential_sessions']);
const webV24Empty = new Set(['external_helper_limits']);
const webV26Empty = new Set(['assistant_project_handovers']);
const webV27Empty = new Set(['plugin_intakes']);
const webV28Empty = new Set(['plugin_mailbox_settings', 'plugin_events', 'plugin_event_admissions']);
const webV29Empty = new Set(['scheduled_agent_tasks', 'scheduled_agent_occurrences', 'agent_task_conversations']);
const webV30Empty = new Set(['kb_git_signer', 'kb_git_publishers', 'kb_git_editions', 'kb_git_subscriptions']);
const webV31Empty = new Set(['assistant_project_locations']);
const webV33Empty = new Set(['attention_seen', 'attention_observed', 'attention_preferences']);
const webV34Empty = new Set(['web_project_settings']);
const webV35Empty = new Set(['host_grants', 'host_grant_uses']);
const webV37Empty = new Set(['web_routed_messages']);
const webV38Empty = new Set(['web_session_model_updates']);
const webV39Empty = new Set(['agent_orchestration_settings']);
const webV40Empty = new Set(['chat_workflow_previews']);
const webV41Empty = new Set(['assistant_project_acl_pending']);
const webV43Empty = new Set(['web_conversation_models', 'web_assistant_helper_models', 'web_model_favorites']);
const webV44Empty = new Set(['agent_orchestration_choices']);
const webV45Empty = new Set(['agent_plugins', 'agent_plugin_components']);
const webV46Empty = new Set(['agent_plugin_skills', 'agent_plugin_settings']);
const webV48Empty = new Set(['subagent_runs']);
const webV49Empty = new Set(['agent_kind_choices']);
// Web v50 seeds one row per existing project binding with this computer's name (verifySeedRows below).
const webV50Seeded = 'assistant_project_computers';
const webV52Empty = new Set(['agent_app_reads']);
const knowledgeV2Empty = new Set(['vault_classifications']);
const knowledgeV4Empty = new Set(['published_imports']);
const knowledgeV5Empty = new Set(['review_card_decisions']);
const knowledgeV6Empty = new Set(['bi_conversion_revisions', 'stale_bi_reviews']);
const knowledgeV7Empty = new Set(['knowledge_introductions']);
const knowledgeV8Empty = new Set(['bi_working_deletions', 'stale_bi_working_reviews']);
const knowledgeV9Empty = new Set(['git_editions']);
const knowledgeV11Empty = new Set(['live_passage_terms']);
const emptyTables = new Set();
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function backupManifest(path) {
  return check('backup.manifest.json', '備份清單讀取或 JSON 結構檢查失敗。', () => {
    const manifest = JSON.parse(readFileSync(path, 'utf8'));
    if (!Array.isArray(manifest?.inventory) || !manifest.databases ||
        typeof manifest.databases !== 'object' || Array.isArray(manifest.databases)) {
      throw new Error('Invalid backup manifest');
    }
    return manifest;
  });
}

async function reconcileRestore() {
  const before = await backupManifest(destination);
  const after = await describe({ includeDigest: () => false });
  const names = new Set([...Object.keys(before.databases).filter(isOepDatabase), ...Object.keys(after.databases)]);
  for (const name of names) {
    if (!same(before.databases[name], after.databases[name])) {
      throw new SnapshotError(name, '回復比對失敗。資料筆數、SQLite 版本或發布修訂雜湊不符。');
    }
  }
}

function verifyAgentSeeds(name, oldDb, newDb, counts, channel) {
  const expected = legacyAgentRows(oldDb, dirname(join(destination, name)), channel);
  for (const [table, rows] of Object.entries(expected)) verifySeedRows(name, newDb, counts, table, rows);
  return expected;
}

function verifyEmptyAdditions(name, counts, tables) {
  for (const table of tables) {
    if (counts[table] !== 0) throw new SnapshotError(name, `升級比對失敗。${table} 必須存在且初始為空。`);
  }
}

function verifyChannelSeeds(name, oldDb, newDb, counts) {
  using knowledge = openBiReviewStore(dirname(join(destination, name)));
  for (const table of migratedChannelTables) {
    const ordered = table === 'channel_inbound' || table === 'channel_outbound';
    verifySeedRows(name, newDb, counts, table, legacyChannelRows(oldDb, table, knowledge), ordered);
  }
}

const migratedRowDigest = (row) => digestRow(row.map((value) => typeof value === 'number' ? BigInt(value) : value));

function verifySeedRows(name, db, counts, table, rows, ordered = false) {
  const expected = Array.from(rows, migratedRowDigest);
  if (!ordered) expected.sort();
  if (counts[table] !== expected.length || !same(rowDigests(db, table, columnsOf(db, table), ordered), expected)) {
    throw new SnapshotError(name, `升級比對失敗。${table} 初始資料、歸屬或來源不符。`);
  }
}

function verifyChannelOwners(name, db) {
  const sessionsPath = join(root, dirname(name), 'telegram-chat.sqlite');
  using sessions = lstatSync(sessionsPath, { throwIfNoEntry: false })
    ? new DatabaseSync(sessionsPath, { readOnly: true }) : undefined;
  try { verifyChannelConversations(db, sessions); }
  catch { throw new SnapshotError(name, '升級比對失敗。channel_conversations 歸屬不符。'); }
}

async function verifyNewCentralStore(name, next, before) {
  const chat = name.replace(/web\.sqlite$/, 'telegram-chat.sqlite');
  if (name === chat || !name.endsWith('web.sqlite') || !Object.hasOwn(before, chat) ||
      next.userVersion !== dataMigrations['web.sqlite'].version) {
    throw new SnapshotError(name, '升級比對失敗。出現未預期的受管資料庫。');
  }
  await check(name, '升級比對失敗。無法驗證新建的中央工作台資料庫。', () => useDatabase(join(root, name), (db) => {
    const seeds = verifyAgentSeeds(name, undefined, db, next.counts, false);
    verifySeedRows(name, db, next.counts, 'channel_accounts', legacyChannelAccounts());
    verifySeedRows(name, db, next.counts, 'agent_workbook_settings',
      legacyWorkbookGrants(db, undefined, join(destination, chat)).map(id => [id, 1]));
    const schedules = legacyScheduledRows(dirname(join(destination, name)));
    for (const [table, rows] of Object.entries(schedules)) verifySeedRows(name, db, next.counts, table, rows);
    const empty = new Set(['runs', 'run_events', ...webAdditions, ...webV3Empty, ...webV5Empty, ...webV6Empty,
      ...webV7Empty, ...webV8Empty, ...webV9Empty, ...webV10Empty, ...webV12Empty, ...webV13Empty, ...webV14Empty, ...webV15Empty,
      ...webV16Empty, ...webV17Empty, ...webV18Empty, ...webV19Empty, ...webV21Empty, ...webV22Empty, ...webV23Empty, ...webV24Empty,
      ...webV26Empty, ...webV27Empty, ...webV28Empty, ...webV29Empty, ...webV30Empty, ...webV31Empty, ...webV33Empty, ...webV34Empty, ...webV35Empty, ...webV37Empty, ...webV38Empty, ...webV39Empty, ...webV40Empty, ...webV41Empty, ...webV43Empty, ...webV44Empty, ...webV45Empty, ...webV46Empty, ...webV48Empty, ...webV49Empty, webV50Seeded, ...webV52Empty]);
    verifyEmptyAdditions(name, next.counts, empty);
    if (Object.keys(next.counts).some((table) => table !== 'channel_accounts' && table !== 'agent_workbook_settings' &&
        !empty.has(table) && !Object.hasOwn(seeds, table) && !Object.hasOwn(schedules, table))) {
      throw new SnapshotError(name, '升級比對失敗。新建的中央工作台資料庫包含未知資料表。');
    }
    verifyAgentLedger(db, join(root, name), false);
    verifyWorkItems(db);
    verifyDelegations(db);
    verifyExternalHelpers(db);
    verifyExternalHelperLimits(db);
    verifyTelegramSettings(db);
    verifyBudgetChoice(db);
    verifyAgentModelSources(db);
    verifyPluginRegistry(db);
    verifyModelNotes(db);
    verifyCapabilities(db);
    WorkflowStore.verify(db);
    ScheduledTaskStore.verify(db);
    verifyShareInstallations(db);
    BusinessCards.verify(db);
    verifyCapabilityRevisions(db);
    verifyKnowledgeGit(db);
    HostGrants.verify(db);
  }));
}

async function reconcileUpgrade() {
  const before = await backupManifest(join(destination, 'backup.manifest.json'));
  const compareFiles = new Set(before.inventory.filter(({ path }) =>
    !isOepDatabase(path) || !Object.hasOwn(before.databases, path)).map(({ path }) => path));
  // Older backups can contain caches that this release no longer copies. Continue verifying those files.
  const keptPaths = new Set();
  for (const path of compareFiles) {
    if (!excluded(path)) continue;
    const parts = path.split('/');
    for (let length = 1; length <= parts.length; length++) keptPaths.add(parts.slice(0, length).join('/'));
  }
  const after = await describe({ live: true, includeDigest: name => compareFiles.has(name), keptPaths });
  const inventory = new Map(after.inventory.map((file) => [file.path, file]));
  const pluginPaths = new Set(before.inventory.filter(({ path }) => /^(?:plugins|plugin-data)\//i.test(path)).map(({ path }) => path));
  for (const path of inventory.keys()) {
    if (/^(?:plugins|plugin-data)\//i.test(path) && !pluginPaths.has(path)) {
      throw new SnapshotError(path, '升級比對失敗。出現未預期的外掛檔案。');
    }
  }
  for (const file of before.inventory) {
    if ((!isOepDatabase(file.path) || !Object.hasOwn(before.databases, file.path)) && !same(inventory.get(file.path), file)) {
      throw new SnapshotError(file.path, '升級比對失敗。檔案大小或 SHA-256 不符。');
    }
  }
  for (const [name, next] of Object.entries(after.databases)) {
    if (!Object.hasOwn(before.databases, name)) await verifyNewCentralStore(name, next, before.databases);
  }
  for (const [name, prior] of Object.entries(before.databases)) {
    if (!isOepDatabase(name)) continue;
    const next = after.databases[name];
    if (!next || next.userVersion < prior.userVersion) {
      throw new SnapshotError(name, '升級比對失敗。缺少原資料庫或 SQLite user_version 倒退。');
    }
    if (!same(prior.revisions, next.revisions) || !same(prior.publicationCounts, next.publicationCounts)) {
      throw new SnapshotError(name, '升級比對失敗。發布修訂雜湊或修訂筆數不符。');
    }
    const file = basename(name).toLowerCase();
    const channel = file === 'telegram-chat.sqlite';
    const web = channel || file === 'web.sqlite';
    const knowledge = file === 'knowledge.sqlite';
    const telegram = file === 'telegram.sqlite';
    const migration = dataMigrations[file];
    if (migration && next.userVersion !== migration.version) {
      throw new SnapshotError(name, '升級比對失敗。SQLite user_version 與新版不符。');
    }
    const seedWeb = web && [0, 1, 2].includes(prior.userVersion) && next.userVersion >= 3;
    const seedAccounts = file === 'web.sqlite' && [0, 1, 2, 3].includes(prior.userVersion) && next.userVersion >= 4;
    const addWorkItems = file === 'web.sqlite' && [0, 1, 2, 3, 4].includes(prior.userVersion) && next.userVersion >= 5;
    const addDelegations = file === 'web.sqlite' && [0, 1, 2, 3, 4, 5].includes(prior.userVersion) && next.userVersion >= 6;
    const addExternalHelpers = file === 'web.sqlite' && [0, 1, 2, 3, 4, 5, 6].includes(prior.userVersion) && next.userVersion >= 7;
    const addAgentManagement = file === 'web.sqlite' && prior.userVersion < 8 && next.userVersion >= 8;
    const addModelSources = file === 'web.sqlite' && (prior.userVersion < 9 ||
      prior.userVersion === 10 && !Object.hasOwn(prior.counts, 'agent_model_sources')) && next.userVersion >= 9;
    const addReferences = file === 'web.sqlite' && prior.userVersion < 10 && next.userVersion >= 10;
    const addPlugins = file === 'web.sqlite' && prior.userVersion < pluginRegistryVersion && next.userVersion >= pluginRegistryVersion;
    const addModelNotes = file === 'web.sqlite' && prior.userVersion < modelNotesVersion && next.userVersion >= modelNotesVersion;
    const addCapabilities = file === 'web.sqlite' && prior.userVersion < capabilitiesVersion && next.userVersion >= capabilitiesVersion;
    const sharePreview = prior.userVersion === workflowRunsVersion && Object.hasOwn(prior.counts, 'share_installations');
    const addWorkflows = file === 'web.sqlite' && (prior.userVersion < workflowRunsVersion || sharePreview);
    const addForms = file === 'web.sqlite' && prior.userVersion < workflowFormsVersion && next.userVersion >= workflowFormsVersion;
    const addShareInstallations = file === 'web.sqlite' && prior.userVersion < shareInstallationsVersion && !sharePreview;
    const addCards = file === 'web.sqlite' && prior.userVersion < businessCardsVersion && next.userVersion >= businessCardsVersion;
    const addCapabilityRevisions = file === 'web.sqlite' && prior.userVersion < capabilityRevisionsVersion && next.userVersion >= capabilityRevisionsVersion;
    const addAssistantSettings = file === 'web.sqlite' && prior.userVersion < assistantSettingsVersion && next.userVersion >= assistantSettingsVersion;
    const addProjectFolders = file === 'web.sqlite' && prior.userVersion < projectFoldersVersion && next.userVersion >= projectFoldersVersion;
    const addWebTools = file === 'web.sqlite' && prior.userVersion < webToolsVersion && next.userVersion >= webToolsVersion;
    const addExternalHelperLimits = file === 'web.sqlite' && prior.userVersion < externalHelperLimitsVersion &&
      next.userVersion >= externalHelperLimitsVersion;
    const addWorkbook = file === 'web.sqlite' && prior.userVersion < workbookCapabilityVersion && next.userVersion >= workbookCapabilityVersion;
    const addProjectSettings = file === 'web.sqlite' && prior.userVersion < projectSettingsVersion && next.userVersion >= projectSettingsVersion;
    const addPluginIntake = file === 'web.sqlite' && prior.userVersion < pluginIntakeVersion && next.userVersion >= pluginIntakeVersion;
    const addPluginEvents = file === 'web.sqlite' && prior.userVersion < pluginEventsVersion && next.userVersion >= pluginEventsVersion;
    const addScheduledTasks = file === 'web.sqlite' && prior.userVersion < scheduledTasksVersion && next.userVersion >= scheduledTasksVersion;
    const addKbGit = file === 'web.sqlite' && prior.userVersion < kbGitVersion && next.userVersion >= kbGitVersion;
    const addProjectLocations = file === 'web.sqlite' && prior.userVersion < projectLocationsVersion && next.userVersion >= projectLocationsVersion;
    const addAttention = file === 'web.sqlite' && prior.userVersion < attentionVersion && next.userVersion >= attentionVersion;
    const addProjectsRoot = file === 'web.sqlite' && prior.userVersion < projectsRootVersion && next.userVersion >= projectsRootVersion;
    const addHostGrants = file === 'web.sqlite' && prior.userVersion < hostGrantsVersion && next.userVersion >= hostGrantsVersion;
    const addRoutedMessages = file === 'web.sqlite' && prior.userVersion < routedMessagesVersion && next.userVersion >= routedMessagesVersion;
    const addSessionModelUpdates = file === 'web.sqlite' && prior.userVersion < sessionModelUpdatesVersion && next.userVersion >= sessionModelUpdatesVersion;
    const addAgentOrchestration = file === 'web.sqlite' && prior.userVersion < agentOrchestrationVersion && next.userVersion >= agentOrchestrationVersion;
    const addChatWorkflowPreviews = file === 'web.sqlite' && prior.userVersion < chatWorkflowPreviewsVersion && next.userVersion >= chatWorkflowPreviewsVersion;
    const addProjectAclPending = file === 'web.sqlite' && next.userVersion >= projectAclPendingVersion &&
      !Object.hasOwn(prior.counts, 'assistant_project_acl_pending');
    const addModelPicker = file === 'web.sqlite' && prior.userVersion < modelPickerVersion && next.userVersion >= modelPickerVersion;
    const addOrchestrationChoices = file === 'web.sqlite' && prior.userVersion < orchestrationChoicesVersion &&
      next.userVersion >= orchestrationChoicesVersion;
    const addAgentPlugins = file === 'web.sqlite' && prior.userVersion < agentPluginsVersion && next.userVersion >= agentPluginsVersion;
    const addAgentPluginBindings = file === 'web.sqlite' && prior.userVersion < agentPluginBindingsVersion &&
      next.userVersion >= agentPluginBindingsVersion;
    const addSubagentRuns = file === 'web.sqlite' && prior.userVersion < subagentRunsVersion && next.userVersion >= subagentRunsVersion;
    const addAgentKinds = file === 'web.sqlite' && prior.userVersion < agentKindsVersion && next.userVersion >= agentKindsVersion;
    const addProjectComputers = file === 'web.sqlite' && prior.userVersion < projectComputersVersion &&
      next.userVersion >= projectComputersVersion && !Object.hasOwn(prior.counts, webV50Seeded);
    const addAgentAppReads = file === 'web.sqlite' && prior.userVersion < agentAppReadsVersion && next.userVersion >= agentAppReadsVersion;
    const seedKnowledge = knowledge && [0, 1].includes(prior.userVersion) && next.userVersion >= 2;
    const seedBi = knowledge && [0, 1, 2].includes(prior.userVersion) && next.userVersion >= 3;
    const addPublishedImports = knowledge && prior.userVersion < importedKnowledgeVersion && next.userVersion >= importedKnowledgeVersion;
    const addCardDecisions = knowledge && prior.userVersion < cardReviewVersion && next.userVersion >= cardReviewVersion;
    const addConversionReviews = knowledge && prior.userVersion < conversionReviewVersion && next.userVersion >= conversionReviewVersion;
    const addIntroductions = knowledge && prior.userVersion < knowledgeIntroductionVersion && next.userVersion >= knowledgeIntroductionVersion;
    const addWorkingDeletions = knowledge && prior.userVersion < biWorkingDeletionVersion && next.userVersion >= biWorkingDeletionVersion;
    const addGitEditions = knowledge && prior.userVersion < gitEditionsVersion && next.userVersion >= gitEditionsVersion;
    const addLiveSourceIndex = knowledge && prior.userVersion < liveSourceIndexVersion && next.userVersion >= liveSourceIndexVersion;
    const addLiveBlobIndex = knowledge && prior.userVersion < liveBlobIndexVersion && next.userVersion >= liveBlobIndexVersion;
    const seedTelegram = telegram && prior.userVersion < 2 && next.userVersion >= 2;
    const addTelegramProgress = telegram && prior.userVersion < 3 && next.userVersion >= 3;
    const expectedEmpty = seedWeb && !channel ? webV3Empty : seedKnowledge ? knowledgeV2Empty :
      seedTelegram ? new Set(legacyTelegramTables.filter((table) => !Object.hasOwn(prior.counts, table))) : emptyTables;
    const allowed = web ? webAdditions : knowledge ? knowledgeAdditions : emptyTables;
    await check(name, '升級比對失敗。無法讀取 SQLite 欄位或工作狀態。', () => useDatabase(join(destination, name), (oldDb) =>
      useDatabase(join(root, name), (newDb) => {
        const seeded = seedWeb ? verifyAgentSeeds(name, oldDb, newDb, next.counts, channel) : {};
        if (seedAccounts) verifySeedRows(name, newDb, next.counts, 'channel_accounts', legacyChannelAccounts());
        if (seedTelegram) verifyChannelSeeds(name, oldDb, newDb, next.counts);
        if (seedBi) {
          using spool = openBiChannelStore(dirname(join(destination, name)));
          for (const table of biOwnershipTables) verifySeedRows(name, newDb, next.counts, table, legacyBiOwnership(oldDb, spool, table));
        }
        verifyEmptyAdditions(name, next.counts, expectedEmpty);
        if (addTelegramProgress) verifyEmptyAdditions(name, next.counts, new Set(['telegram_progress']));
        if (addWorkItems) verifyEmptyAdditions(name, next.counts, webV5Empty);
        if (addDelegations) verifyEmptyAdditions(name, next.counts, webV6Empty);
        if (addExternalHelpers) verifyEmptyAdditions(name, next.counts, webV7Empty);
        if (addAgentManagement) verifyEmptyAdditions(name, next.counts, webV8Empty);
        if (addReferences) verifyEmptyAdditions(name, next.counts, webV10Empty);
        if (addModelSources) verifyEmptyAdditions(name, next.counts, webV9Empty);
        if (addPlugins) verifyEmptyAdditions(name, next.counts, webV12Empty);
        if (addModelNotes) verifyEmptyAdditions(name, next.counts, webV13Empty);
        if (addCapabilities) verifyEmptyAdditions(name, next.counts, webV14Empty);
        if (addWorkflows) verifyEmptyAdditions(name, next.counts, webV15Empty);
        if (addForms) verifyEmptyAdditions(name, next.counts, webV16Empty);
        if (addShareInstallations) verifyEmptyAdditions(name, next.counts, webV17Empty);
        if (addCards) verifyEmptyAdditions(name, next.counts, webV18Empty);
        if (addCapabilityRevisions) verifyEmptyAdditions(name, next.counts, webV19Empty);
        if (addAssistantSettings) verifyEmptyAdditions(name, next.counts, webV21Empty);
        if (addProjectFolders) verifyEmptyAdditions(name, next.counts, webV22Empty);
        if (addWebTools) verifyEmptyAdditions(name, next.counts, webV23Empty);
        if (addExternalHelperLimits) verifyEmptyAdditions(name, next.counts, webV24Empty);
        if (addWorkbook) verifySeedRows(name, newDb, next.counts, 'agent_workbook_settings',
          legacyWorkbookGrants(newDb, oldDb, join(dirname(join(destination, name)), 'telegram-chat.sqlite')).map(id => [id, 1]));
        if (addProjectSettings) verifyEmptyAdditions(name, next.counts, webV26Empty);
        if (addPluginIntake) verifyEmptyAdditions(name, next.counts, webV27Empty);
        if (addPluginEvents) verifyEmptyAdditions(name, next.counts, webV28Empty);
        const schedules = addScheduledTasks ? legacyScheduledRows(dirname(join(destination, name))) : {};
        if (addScheduledTasks) {
          verifyEmptyAdditions(name, next.counts, webV29Empty);
          for (const [table, rows] of Object.entries(schedules)) verifySeedRows(name, newDb, next.counts, table, rows);
        }
        if (addPublishedImports) verifyEmptyAdditions(name, next.counts, knowledgeV4Empty);
        if (addCardDecisions) verifyEmptyAdditions(name, next.counts, knowledgeV5Empty);
        if (addConversionReviews) verifyEmptyAdditions(name, next.counts, knowledgeV6Empty);
        if (addKbGit) verifyEmptyAdditions(name, next.counts, webV30Empty);
        if (addProjectLocations) verifyEmptyAdditions(name, next.counts, webV31Empty);
        if (addAttention) verifyEmptyAdditions(name, next.counts, webV33Empty);
        if (addProjectsRoot) verifyEmptyAdditions(name, next.counts, webV34Empty);
        if (addHostGrants) verifyEmptyAdditions(name, next.counts, webV35Empty);
        if (addRoutedMessages) verifyEmptyAdditions(name, next.counts, webV37Empty);
        if (addSessionModelUpdates) verifyEmptyAdditions(name, next.counts, webV38Empty);
        if (addAgentOrchestration) verifyEmptyAdditions(name, next.counts, webV39Empty);
        if (addChatWorkflowPreviews) verifyEmptyAdditions(name, next.counts, webV40Empty);
        if (addProjectAclPending) verifyEmptyAdditions(name, next.counts, webV41Empty);
        if (addModelPicker) verifyEmptyAdditions(name, next.counts,
          new Set([...webV43Empty].filter(table => !Object.hasOwn(prior.counts, table))));
        if (addOrchestrationChoices) verifyEmptyAdditions(name, next.counts, webV44Empty);
        if (addAgentPlugins) verifyEmptyAdditions(name, next.counts, webV45Empty);
        if (addAgentPluginBindings) verifyEmptyAdditions(name, next.counts, webV46Empty);
        if (addSubagentRuns) verifyEmptyAdditions(name, next.counts, webV48Empty);
        if (addAgentKinds) verifyEmptyAdditions(name, next.counts, webV49Empty);
        if (addAgentAppReads) verifyEmptyAdditions(name, next.counts, webV52Empty);
        if (addProjectComputers) verifySeedRows(name, newDb, next.counts, webV50Seeded, legacyProjectComputers(oldDb));
        if (file === 'web.sqlite' && next.userVersion >= projectAclPendingVersion &&
            !columnsOf(oldDb, 'assistant_project_grants').includes('path')) {
          if (newDb.prepare(`SELECT 1 FROM assistant_project_grants AS grant_record
            WHERE (path, identity) IS NOT (SELECT path, identity FROM assistant_project_folders
              WHERE path_key=grant_record.path_key ORDER BY (access='write') DESC, agent_id LIMIT 1) LIMIT 1`).get()) {
            throw new SnapshotError(name, '升級比對失敗。專案資料夾的權限記錄與既有的綁定不符。');
          }
        }
        if (addGitEditions) verifyEmptyAdditions(name, next.counts, knowledgeV9Empty);
        if (addLiveSourceIndex) verifyEmptyAdditions(name, next.counts, knowledgeV11Empty);
        if (addLiveBlobIndex) verifySeedRows(name, newDb, next.counts, 'workflow_source_blobs',
          Array.from(workflowSourceBlobHashes(oldDb), hash => [hash]));
        if (addIntroductions) verifyEmptyAdditions(name, next.counts, knowledgeV7Empty);
        if (addWorkingDeletions) verifyEmptyAdditions(name, next.counts, knowledgeV8Empty);
        for (const [table, count] of Object.entries(next.counts)) {
          if (Object.hasOwn(prior.counts, table) || Object.hasOwn(seeded, table) || Object.hasOwn(schedules, table) ||
              seedAccounts && table === 'channel_accounts' ||
              addWorkbook && table === 'agent_workbook_settings' || addProjectComputers && table === webV50Seeded ||
              seedBi && biOwnershipTables.includes(table) || addLiveBlobIndex && table === 'workflow_source_blobs' ||
              seedTelegram && migratedChannelTables.includes(table)) continue;
          if (count !== 0 || !allowed.has(table) && !expectedEmpty.has(table) &&
              !(addWorkItems && webV5Empty.has(table)) && !(addDelegations && webV6Empty.has(table)) &&
              !(addExternalHelpers && webV7Empty.has(table)) && !(addAgentManagement && webV8Empty.has(table)) &&
              !(addModelSources && webV9Empty.has(table)) && !(addReferences && webV10Empty.has(table)) &&
              !(addPlugins && webV12Empty.has(table)) && !(addModelNotes && webV13Empty.has(table)) &&
              !(addCapabilities && webV14Empty.has(table)) && !(addWorkflows && webV15Empty.has(table)) &&
              !(addForms && webV16Empty.has(table)) && !(addShareInstallations && webV17Empty.has(table)) &&
              !(addCards && webV18Empty.has(table)) &&
              !(addCapabilityRevisions && webV19Empty.has(table)) &&
              !(addAssistantSettings && webV21Empty.has(table)) && !(addProjectFolders && webV22Empty.has(table)) &&
              !(addWebTools && webV23Empty.has(table)) &&
              !(addExternalHelperLimits && webV24Empty.has(table)) &&
              !(addProjectSettings && webV26Empty.has(table)) && !(addPluginIntake && webV27Empty.has(table)) &&
              !(addPluginEvents && webV28Empty.has(table)) &&
              !(addScheduledTasks && webV29Empty.has(table)) && !(addKbGit && webV30Empty.has(table)) &&
              !(addProjectLocations && webV31Empty.has(table)) && !(addAttention && webV33Empty.has(table)) &&
              !(addProjectsRoot && webV34Empty.has(table)) && !(addHostGrants && webV35Empty.has(table)) &&
              !(addRoutedMessages && webV37Empty.has(table)) && !(addSessionModelUpdates && webV38Empty.has(table)) &&
              !(addAgentOrchestration && webV39Empty.has(table)) &&
              !(addChatWorkflowPreviews && webV40Empty.has(table)) &&
              !(addProjectAclPending && webV41Empty.has(table)) &&
              !(addModelPicker && webV43Empty.has(table)) &&
              !(addOrchestrationChoices && webV44Empty.has(table)) &&
              !(addAgentPlugins && webV45Empty.has(table)) &&
              !(addAgentPluginBindings && webV46Empty.has(table)) &&
              !(addSubagentRuns && webV48Empty.has(table)) &&
              !(addAgentKinds && webV49Empty.has(table)) &&
              !(addAgentAppReads && webV52Empty.has(table)) &&
              !(addPublishedImports && knowledgeV4Empty.has(table)) && !(addCardDecisions && knowledgeV5Empty.has(table)) &&
              !(addConversionReviews && knowledgeV6Empty.has(table)) && !(addIntroductions && knowledgeV7Empty.has(table)) &&
              !(addWorkingDeletions && knowledgeV8Empty.has(table)) && !(addGitEditions && knowledgeV9Empty.has(table)) &&
              !(addLiveSourceIndex && knowledgeV11Empty.has(table)) && !(addTelegramProgress && table === 'telegram_progress')) {
            throw new SnapshotError(name, '升級比對失敗。新增的資料表含有資料或未列入允許清單。');
          }
        }
        // Web v20 rebuilds existing helper tables. Compare their saved rows like every other existing table.
        for (const [table, count] of Object.entries(prior.counts)) {
          if (next.counts[table] !== count) throw new SnapshotError(name, `升級比對失敗。${table} 既有資料表筆數不符。`);
          const columns = columnsOf(oldDb, table);
          const newColumns = columnsOf(newDb, table);
          if (columns.some((column) => !newColumns.includes(column)) ||
              !same(rowDigests(oldDb, table, columns), rowDigests(newDb, table, columns))) {
            throw new SnapshotError(name, `升級比對失敗。${table} 既有欄位、資料列或工作狀態不符。`);
          }
        }
        if ((web || knowledge || telegram) && newDb.prepare('PRAGMA foreign_key_check').get()) {
          throw new SnapshotError(name, '升級比對失敗。SQLite foreign_key_check 外鍵檢查失敗。');
        }
        if (web) verifyAgentLedger(newDb, join(root, name), channel);
        if (file === 'web.sqlite') {
          verifyWorkItems(newDb);
          verifyDelegations(newDb);
          verifyExternalHelpers(newDb);
          verifyExternalHelperLimits(newDb);
          verifyTelegramSettings(newDb);
          verifyBudgetChoice(newDb);
          verifyReferences(newDb);
          verifyAgentModelSources(newDb);
          verifyPluginRegistry(newDb);
          verifyModelNotes(newDb);
          verifyCapabilities(newDb);
          WorkflowStore.verify(newDb);
          verifyShareInstallations(newDb);
          BusinessCards.verify(newDb);
          verifyCapabilityRevisions(newDb);
          if (next.userVersion >= kbGitVersion) verifyKnowledgeGit(newDb);
          if (next.userVersion >= hostGrantsVersion) HostGrants.verify(newDb);
          if (next.userVersion >= routedMessagesVersion) RoutedMessages.verify(newDb);
          if (next.userVersion >= sessionModelUpdatesVersion) newDb.prepare('SELECT session_id, revision, alias FROM web_session_model_updates LIMIT 0');
          if (next.userVersion >= agentOrchestrationVersion) newDb.prepare('SELECT agent_id, enabled FROM agent_orchestration_settings LIMIT 0');
          if (next.userVersion >= chatWorkflowPreviewsVersion) newDb.prepare('SELECT run_id, session_id FROM chat_workflow_previews LIMIT 0');
          if (next.userVersion >= projectAclPendingVersion) {
            newDb.prepare('SELECT path_key, path, identity, old_grant, new_grant FROM assistant_project_acl_pending LIMIT 0');
            newDb.prepare('SELECT path, identity FROM assistant_project_grants LIMIT 0');
          }
          if (next.userVersion >= modelPickerVersion) {
            newDb.prepare('SELECT session_id, selection FROM web_conversation_models LIMIT 0');
            newDb.prepare('SELECT agent_id, selection FROM web_assistant_helper_models LIMIT 0');
            newDb.prepare('SELECT provider, model FROM web_model_favorites LIMIT 0');
          }
          if (next.userVersion >= orchestrationChoicesVersion) newDb.prepare('SELECT agent_id, enabled FROM agent_orchestration_choices LIMIT 0');
          if (next.userVersion >= agentPluginsVersion) {
            newDb.prepare('SELECT name, version, folder, digest, files, source, details, state, previous, latest FROM agent_plugins LIMIT 0');
            newDb.prepare('SELECT plugin, kind, name, status, derived_id, details FROM agent_plugin_components LIMIT 0');
          }
          if (next.userVersion >= agentPluginBindingsVersion) {
            newDb.prepare('SELECT name, plugin, skill, description, instructions, files, user_invocable FROM agent_plugin_skills LIMIT 0');
            newDb.prepare('SELECT plugin, key, value FROM agent_plugin_settings LIMIT 0');
          }
          if (next.userVersion >= agentPluginInstallKeysVersion) newDb.prepare('SELECT install_key FROM agent_plugins LIMIT 0');
          if (next.userVersion >= subagentRunsVersion) verifySubagentRuns(newDb);
          if (next.userVersion >= agentKindsVersion) verifyAgentKinds(newDb);
          if (next.userVersion >= projectComputersVersion) verifyProjectComputers(newDb);
        }
        if (knowledge && next.userVersion >= 3) verifyBiOwnership(newDb);
        if (knowledge && next.userVersion >= importedKnowledgeVersion) verifyPublishedImports(newDb);
        if (knowledge && next.userVersion >= cardReviewVersion) verifyCardDecisions(newDb);
        if (knowledge && next.userVersion >= conversionReviewVersion) verifyConversionReviews(newDb);
        if (knowledge && next.userVersion >= gitEditionsVersion) verifyGitEditions(newDb);
        if (knowledge && next.userVersion >= liveSourceIndexVersion) verifyLiveSourceIndex(newDb);
        if (knowledge && next.userVersion >= liveBlobIndexVersion) verifyLiveBlobIndex(newDb);
        if (knowledge && next.userVersion >= conversionArtifactsVersion) {
          verifyConversionArtifacts(newDb);
          if (prior.userVersion < conversionArtifactsVersion &&
              newDb.prepare('SELECT 1 FROM bi_conversion_revisions WHERE artifact IS NOT NULL LIMIT 1').get()) {
            throw new SnapshotError(name, '升級比對失敗。既有轉換版本的交付檔案索引必須為空白。');
          }
        }
        if (telegram && next.userVersion === telegramInboxVersion) {
          verifyChannelOwners(name, newDb);
          verifyBiSourceOwners(newDb);
          using reviews = openBiReviewStore(dirname(join(root, name)));
          verifyBiSourceReceipts(newDb, reviews);
        }
      })));
  }
}

async function intentDiff(report) {
  const before = await backupManifest(join(destination, 'backup.manifest.json'));
  const live = await describe({ live: true, includeDigest: () => false });
  const changes = [];
  for (const [database, metadata] of Object.entries(live.databases)) {
    await check(database, '回退時讀取待處理工作或計算雜湊失敗。', () => useDatabase(join(root, database), async (db) => {
      for (const table of ['notification_intents', 'outbox', 'inbox', 'channel_outbound', 'channel_inbound', 'telegram_progress', 'agent_work_items',
        ...webV6Empty, ...webV7Empty, 'bi_jobs', 'ingest_jobs']) {
        if (!(table in metadata.counts)) continue;
        const metadataBefore = before.databases[database];
        const columns = columnsOf(db, table);
        const previous = metadataBefore?.counts[table] !== undefined
          ? await useDatabase(join(destination, database), (old) => {
            const columns = columnsOf(old, table);
            return { columns, digests: new Set(rowDigests(old, table, columns)) };
          }) : { columns, digests: new Set() };
        if (metadataBefore && metadataBefore.userVersion < 2 && migratedChannelTables.includes(table)) {
          await useDatabase(join(destination, database), (old) => {
            for (const row of legacyChannelRows(old, table)) {
              previous.digests.add(migratedRowDigest(row));
            }
          });
        }
        const addedOrChanged = rowDigests(db, table, previous.columns).filter((hash) => !previous.digests.has(hash));
        if (addedOrChanged.length) changes.push({ database, table, columns: previous.columns, addedOrChanged });
      }
    }));
  }
  await check('rollback-*.json', '寫入待處理工作比對報告失敗。', () => writeFileSync(report, JSON.stringify({ changes })));
}

try {
  if (mode === 'copy') await snapshot();
  else if (mode === 'backup') {
    const report = await snapshot(true);
    const names = await check('web/web.sqlite', '讀取 MCP 憑證名稱失敗。', () => credentials(destination));
    console.log(JSON.stringify({ ...report, credentialRefs: names }));
  }
  else if (mode === 'describe') {
    const report = await describe();
    await check('.', '寫入快照清單失敗。', () => writeFileSync(destination, JSON.stringify(report), { flag: 'wx' }));
  } else if (mode === 'credentials') {
    const names = await check('web/web.sqlite', '讀取 MCP 憑證名稱失敗。', credentials);
    await check('web/web.sqlite', '寫入憑證名稱清單失敗。', () => writeFileSync(destination, JSON.stringify(names), { flag: 'wx' }));
  } else if (mode === 'gateway-credential-status') {
    const stored = gatewayCredentialEnvironment.readCredentials([...gatewayCredentialNames]);
    console.log(JSON.stringify(Object.fromEntries(gatewayCredentialNames.map(name => [name, Boolean(stored[name])]))));
  } else if (mode === 'reconcile-restore') await reconcileRestore();
  else if (mode === 'reconcile-upgrade') await reconcileUpgrade();
  else if (mode === 'intent-diff') await intentDiff(process.argv[5]);
  else throw new SnapshotError('scripts/windows/data-snapshot.mjs', '快照作業參數無效。');
} catch (error) {
  console.error(error instanceof SnapshotError ? error.message : '【.】SQLite 快照或資料比對失敗。' + failureDetail(error));
  process.exitCode = 1;
}
