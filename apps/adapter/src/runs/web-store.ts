import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { atRepo } from '../../../launcher/src/paths.ts';
import { CapabilityLibrary } from './capability-library.ts';
import { WorkflowStore } from './workflow-store.ts';
import { HostGrants } from './host-grants.ts';
import { BusinessCards } from './business-card-store.ts';
import { ProjectFolders } from './assistant-project-folders.ts';
import type { FileIdentity, RunRecord } from '../../../../packages/contracts/src/run.ts';
import type { Agent } from '../opencode/sessions.ts';
import { maxSelectedModels } from '../opencode/gateway.ts';
import type { GatewayModelCatalog } from '../opencode/gateway.ts';
import { historyLimitDefaults, savedHistoryLimits } from '../opencode/turn-limits.ts';
import type { HistoryLimits } from '../opencode/turn-limits.ts';
import type { SessionOrigin } from '../opencode/permissions.ts';
import { agentOrchestrationVersion, antigravityCliVersion, copilotCliVersion, assistantSettingsVersion, attentionVersion, businessCardsVersion, capabilitiesVersion, capabilityRevisionsVersion, chatWorkflowPreviewsVersion, cursorAgentVersion,
  externalHelperLimitsVersion, geminiCliVersion, kbGitVersion, Ledger, modelNotesVersion, projectFoldersVersion, projectsRootVersion, projectSettingsVersion, shareInstallationsVersion, telegramChatLedgerVersion,
  hostGrantsVersion, pluginEventsVersion, pluginIntakeVersion, projectLocationsVersion, scheduledTasksVersion,
  terminalProjectChangesVersion, routedMessagesVersion, sessionModelUpdatesVersion, modelPickerVersion, orchestrationChoicesVersion, agentPluginsVersion, agentPluginBindingsVersion, agentPluginInstallKeysVersion, subagentRunsVersion, agentKindsVersion, projectComputersVersion, agentAppReadsVersion, webLedgerVersion, webToolsVersion, workbookCapabilityVersion,
  workflowFormsVersion, workflowRunsVersion } from './ledger.ts';
import { migrateScheduledTasks, ScheduledTaskStore } from './scheduled-task-store.ts';
import { AgentPluginRegistry, migrateAgentPluginBindings, migrateAgentPluginInstallKeys, migrateAgentPlugins, verifyAgentPlugins } from '../agent-plugins/registry.ts';
import { AgentPluginBindings } from '../agent-plugins/bindings.ts';
import { migrateWorkItems, verifyWorkItems, WorkItems } from './work-items.ts';
import { defaultBusyInputMode, isBusyInputMode, type BusyInputMode } from './turn-routing.ts';
import { RoutedMessages } from './routed-messages.ts';
import { defaultTurnConcurrency } from '../opencode/model-seat.ts';
import { migrateDelegations, verifyDelegations } from './delegation-schema.ts';
import { DelegationLedger, migrateBudgetChoice, verifyBudgetChoice } from './delegation-ledger.ts';
import { migrateSubagentRuns, SubagentLedger, verifySubagentRuns } from './subagent-ledger.ts';
import { agentKindSql, migrateAgentKinds, verifyAgentKinds, type AgentKind } from './agent-kinds.ts';
import { migrateProjectComputers, verifyProjectComputers } from './project-computers.ts';
import { AppReads, migrateAgentAppReads, parseAppRead, verifyAgentAppReads } from './app-reads.ts';
import { migrateAgentModelSources, migrateAntigravityCli, migrateCopilotCli, migrateCursorAgent, migrateExternalHelperLimits, migrateExternalHelpers, migrateGeminiCli, verifyAgentModelSources, verifyExternalHelperLimits, verifyExternalHelpers } from './external-schema.ts';
import { ExternalLedger, externalProvider, type Provider } from './external-ledger.ts';
import type { ModelSelection } from './helper-models.ts';
import { migrateReferences, ReferenceLedger, verifyReferences } from './reference-ledger.ts';
import type { WorkRequest } from './work-items.ts';
import { legacyAllowlistRef, migrateChannelAccounts, migrateTelegramSettings, verifyTelegramSettings } from '../channels/accounts.ts';
import type { ChannelAccount, LegacyChannel } from '../channels/accounts.ts';
import type { Destination } from '../channels/transport.ts';
import { assistantMcpPaused, validateCustomStdioMcp } from './custom-mcp.ts';
import type { CustomMcp } from './custom-mcp.ts';
import { HttpError } from '../http/errors.ts';
import { objectRecord } from '../opencode/tool-transport.ts';
import { outlookModeDefaults, type OutlookModes } from './outlook-mail.ts';
import { teamsModeDefaults, type TeamsModes } from './teams-web.ts';
import { migratePlugins, pluginRegistryVersion, verifyPluginRegistry } from '../plugins/schema.ts';
import { PluginRegistry } from '../plugins/registry.ts';
import { IntakeStore } from '../plugins/intake-store.ts';
import { PluginEventStore } from '../plugins/event-store.ts';
import { AttentionStore } from './attention-store.ts';
import { KnowledgeGitState, verifyKnowledgeGit } from '../knowledge-git/state.ts';
import { insertLegacySessionOwner, legacyProjects, legacyWorkspace, migrateAgentLedger, replaceLegacyMcpGrants,
  verifyAgentLedger } from './agent-ledger.ts';

export const projects = legacyProjects;
export type ProjectID = typeof projects[number]['id'];

export type WebSession = { project: ProjectID; id: string; upstreamID: string; agent: Agent; alias: string; createdAt: number; title?: string | null;
  knowledgeDisabled?: number; modelSelection?: ModelSelection };
export type Attachment = { id: string; name: string; mime: string; original: FileIdentity; projection?: FileIdentity };
export type ModelSource = 'gateway' | Provider;
export type VoiceSettings = { source?: 'gateway' | 'browser'; model?: string; language?: 'locale' | 'auto'; enabled?: boolean };

export type AgentSettings = {
  name?: string; introduction?: string; instructions?: string; defaultModel?: string | null; replyLocale?: 'zh-TW' | 'en';
  modelSource?: ModelSource;
  helperModel?: ModelSelection;
  avatar?: { bytes: Buffer; mime: string } | null; knowledgeReads?: string[]; mcpGrants?: string[];
  /** Application repository grants as `<application id>/<repository id>` (migration 052). */
  appReads?: string[];
  skills?: string[]; workflows?: string[]; messageTrigger?: boolean; delegationEnabled?: boolean;
  /**
   * The Workflows the form listed when the owner chose `workflows`. A Gateway assistant has every installed Workflow by
   * default, so only a listed one left unchecked is saved as off; one installed after the form opened stays on. Without it
   * every installed Workflow counts as listed.
   */
  workflowsShown?: string[];
  /** Plugins (外掛) enabled on the agent as a whole (agent_capabilities kind 'plugin', PROPOSAL_APPLICATIONS_AND_PLUGINS C.2). */
  plugins?: string[];
  /**
   * Whether a project assistant orchestrates others. Folder-bound assistants do unless the owner turned it off (owner
   * decision 2026-12-07); Main orchestrates by its delegation setting.
   */
  orchestrationEnabled?: boolean;
  webRead?: boolean; webSearch?: boolean;
};
type WebOwner = { agentId: string; workspaceID: string; origin?: 'delegation' };
export const previewFeatures = ['externalAgents', 'workflows', 'selfGrowth'] as const;
const defaultPreviewFeatures = ['externalAgents', 'workflows'] as const;
const workbenchDefaults = { sidebarExpanded: true, sidebarOverlayOpen: false, markdownPreview: true, htmlPreview: false, wrapCommands: false };
const workbenchSettingsPrefix = 'workbench-settings:';
const outlookSettingsPrefix = 'outlook-settings:';
const teamsSettingsPrefix = 'teams-settings:';
// Tool groups each conversation engaged (tool-groups.ts), kept offered after their calls leave the history window and
// after OEP restarts: one `tool-group:<session>:<group>` row in web_settings_audit, which the web and the Telegram ledger
// both have, so no schema version step is needed.
const toolGroupPrefix = 'tool-group:';

const webSchema = `CREATE TABLE IF NOT EXISTS web_session_display (
      id TEXT PRIMARY KEY REFERENCES web_sessions(id),
      title TEXT,
      removed INTEGER NOT NULL DEFAULT 0
    ) STRICT;
    CREATE TABLE IF NOT EXISTS web_session_project (
      id TEXT PRIMARY KEY REFERENCES web_sessions(id),
      project TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS web_preferences (
      id INTEGER PRIMARY KEY CHECK(id = 1),
      name TEXT NOT NULL,
      introduction TEXT NOT NULL,
      instructions TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS web_settings_audit (
      id INTEGER PRIMARY KEY,
      section TEXT NOT NULL,
      changed_at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS web_turn_limits (
      id INTEGER PRIMARY KEY CHECK(id = 1),
      settings TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS web_model_settings (
      id INTEGER PRIMARY KEY CHECK(id = 1),
      alias TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS web_model_catalog (
      id INTEGER PRIMARY KEY CHECK(id = 1),
      ids TEXT NOT NULL,
      discovered_at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS web_model_selection (
      id INTEGER PRIMARY KEY CHECK(id = 1),
      ids TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS web_project_folders (
      project TEXT NOT NULL,
      folder TEXT NOT NULL,
      PRIMARY KEY(project, folder)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS web_action_decisions (
      id INTEGER PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES web_sessions(id),
      action TEXT NOT NULL,
      decision TEXT NOT NULL,
      created_at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS web_message_annotations (
      session_id TEXT NOT NULL REFERENCES web_sessions(id),
      message_id TEXT NOT NULL,
      note TEXT,
      rating TEXT,
      reason TEXT,
      PRIMARY KEY(session_id, message_id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS web_turn_replies (
      run_id TEXT PRIMARY KEY REFERENCES runs(id),
      message_id TEXT NOT NULL,
      text TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS web_session_knowledge_disabled (
      id TEXT PRIMARY KEY REFERENCES web_sessions(id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS web_knowledge_settings (
      id INTEGER PRIMARY KEY CHECK(id = 1),
      atlas_url TEXT NOT NULL,
      toolbox INTEGER NOT NULL CHECK(toolbox IN (0, 1))
    ) STRICT;
    CREATE TABLE IF NOT EXISTS mcp_servers (
      id TEXT PRIMARY KEY NOT NULL,
      definition TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS web_appearance (
      id INTEGER PRIMARY KEY CHECK(id = 1),
      theme TEXT NOT NULL,
      density TEXT NOT NULL,
      avatar BLOB,
      mime TEXT
    ) STRICT`;

export function verifyModelNotes(db: DatabaseSync) {
  db.prepare('SELECT alias, mapped_model, note FROM web_model_notes LIMIT 0');
}

export function verifyCapabilities(db: DatabaseSync) {
  db.prepare('SELECT name, description, source, bundled, instructions, files FROM installed_skills LIMIT 0');
  db.prepare('SELECT name FROM capability_defaults LIMIT 0');
  db.prepare('SELECT id, definition FROM imported_workflows LIMIT 0');
  db.prepare('SELECT workspace_id, server_id, enabled FROM workspace_mcp_overrides LIMIT 0');
}

export function verifyShareInstallations(db: DatabaseSync) {
  db.prepare('SELECT binding,family,identity,kind,source_sha,local_id,local_sha,active FROM share_installations LIMIT 0');
}

export function verifyCapabilityRevisions(db: DatabaseSync) {
  db.prepare('SELECT name, revision, state, base_digest, description, source_md FROM skill_revisions LIMIT 0');
  db.prepare('SELECT workflow_id, base_id, discarded FROM workflow_revisions LIMIT 0');
}

export function legacyWorkbookGrants(agents: DatabaseSync, web: DatabaseSync | undefined, channelPath: string) {
  using channel = existsSync(channelPath) ? new DatabaseSync(channelPath, { readOnly: true }) : undefined;
  const hasTable = (db: DatabaseSync, name: string) => db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name);
  const owners = (db?: DatabaseSync) => !db || !hasTable(db, 'web_sessions') ? [] :
    db.prepare(hasTable(db, 'session_ownership') ? `SELECT DISTINCT o.agent_id AS id FROM web_sessions s
      JOIN session_ownership o ON o.session_id=s.id WHERE s.agent='workbook'` :
      "SELECT DISTINCT 'main' AS id FROM web_sessions WHERE agent='workbook'").all().map(({ id }) => String(id));
  const known = agents.prepare('SELECT 1 FROM agents WHERE id=?');
  return [...new Set([...owners(web), ...owners(channel)])].filter(id => known.get(id)).sort();
}

function ensureProjectGrantTargets(db: DatabaseSync) {
  const missing = () => !db.prepare("SELECT 1 FROM pragma_table_info('assistant_project_grants') WHERE name='path'").get();
  if (!missing()) return;
  const add = () => db.exec(readFileSync(atRepo('apps/adapter/migrations/041_project_acl_pending.sql'), 'utf8'));
  if (db.isTransaction) { add(); return; }
  // A development database may have reached 042 with the original pending-ACL schema.
  db.exec('BEGIN IMMEDIATE');
  try {
    if (missing()) add();
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export class WebStore extends Ledger {
  private readonly telegram: boolean;
  private readonly executionChanges = new Set<() => void>();
  private readonly centralWorkItems?: WorkItems;
  private readonly centralDelegations?: DelegationLedger;
  private readonly centralSubagents?: SubagentLedger;
  private readonly centralExternal?: ExternalLedger;
  readonly references?: ReferenceLedger;
  readonly assistantProjects?: ProjectFolders;

  constructor(file: string) {
    const telegram = basename(file).toLowerCase() === 'telegram-chat.sqlite';
    super(file, {
      version: telegram ? telegramChatLedgerVersion : webLedgerVersion,
      migrate(db, version) {
        if (version < telegramChatLedgerVersion) {
          db.exec(webSchema);
          migrateAgentLedger(db, file, telegram);
        }
        if (!telegram && version < 4) migrateChannelAccounts(db);
        if (!telegram && version < 5) migrateWorkItems(db);
        if (!telegram && version < 6) migrateDelegations(db);
        if (!telegram && version < 7) migrateExternalHelpers(db);
        if (!telegram && version < 8) {
          migrateTelegramSettings(db);
          migrateBudgetChoice(db);
        }
        // The standalone v10 references branch skipped the v9 model source table.
        if (!telegram && (version < 9 || version === 10)) migrateAgentModelSources(db);
        if (!telegram && version < 10) migrateReferences(db);
        if (!telegram && version < pluginRegistryVersion) migratePlugins(db);
        if (!telegram && version < modelNotesVersion) db.exec(readFileSync(atRepo('apps/adapter/migrations/013_model_notes.sql'), 'utf8'));
        if (!telegram && version < capabilitiesVersion) db.exec(readFileSync(atRepo('apps/adapter/migrations/014_capabilities.sql'), 'utf8'));
        if (telegram) return;
        // The standalone Share Platform branch also used version 15, with a different table.
        const sharePreview = version === workflowRunsVersion && Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='share_installations'").get());
        if (version < workflowRunsVersion || sharePreview) db.exec(readFileSync(atRepo('apps/adapter/migrations/015_workflow_runs.sql'), 'utf8'));
        if (version < workflowFormsVersion) db.exec(readFileSync(atRepo('apps/adapter/migrations/016_workflow_forms.sql'), 'utf8'));
        if (version < shareInstallationsVersion && !sharePreview) db.exec(readFileSync(atRepo('apps/adapter/migrations/017_share_installations.sql'), 'utf8'));
        if (version < businessCardsVersion) db.exec(readFileSync(atRepo('apps/adapter/migrations/018_business_cards.sql'), 'utf8'));
        if (version < capabilityRevisionsVersion) db.exec(readFileSync(atRepo('apps/adapter/migrations/019_capability_revisions.sql'), 'utf8'));
        if (version < cursorAgentVersion) migrateCursorAgent(db);
        if (version < assistantSettingsVersion) db.exec(readFileSync(atRepo('apps/adapter/migrations/021_assistant_settings.sql'), 'utf8'));
        if (version < projectFoldersVersion) db.exec(readFileSync(atRepo('apps/adapter/migrations/022_assistant_project_folders.sql'), 'utf8'));
        if (version < webToolsVersion) db.exec(readFileSync(atRepo('apps/adapter/migrations/023_web_tools.sql'), 'utf8'));
        if (version < externalHelperLimitsVersion) migrateExternalHelperLimits(db);
        if (version < workbookCapabilityVersion) {
          db.exec(readFileSync(atRepo('apps/adapter/migrations/025_workbook_capability.sql'), 'utf8'));
          const grant = db.prepare('INSERT INTO agent_workbook_settings VALUES (?,1)');
          for (const id of legacyWorkbookGrants(db, db, join(dirname(file), 'telegram-chat.sqlite'))) grant.run(id);
        }
        if (version < projectSettingsVersion) db.exec(readFileSync(atRepo('apps/adapter/migrations/026_project_settings.sql'), 'utf8'));
        if (version < pluginIntakeVersion) db.exec(readFileSync(atRepo('apps/adapter/migrations/027_plugin_intake.sql'), 'utf8'));
        if (version < pluginEventsVersion) db.exec(readFileSync(atRepo('apps/adapter/migrations/028_plugin_events.sql'), 'utf8'));
        if (version < scheduledTasksVersion) migrateScheduledTasks(db, file);
        if (version < kbGitVersion) db.exec(readFileSync(atRepo('apps/adapter/migrations/030_kb_git.sql'), 'utf8'));
        if (version < projectLocationsVersion) db.exec(readFileSync(atRepo('apps/adapter/migrations/031_project_repo_host.sql'), 'utf8'));
        if (version < geminiCliVersion) migrateGeminiCli(db);
        if (version < attentionVersion) db.exec(readFileSync(atRepo('apps/adapter/migrations/033_attention_seen.sql'), 'utf8'));
        if (version < projectsRootVersion) db.exec(readFileSync(atRepo('apps/adapter/migrations/034_projects_root.sql'), 'utf8'));
        if (version < hostGrantsVersion) db.exec(readFileSync(atRepo('apps/adapter/migrations/035_host_grants.sql'), 'utf8'));
        if (version < terminalProjectChangesVersion) db.exec(readFileSync(atRepo('apps/adapter/migrations/036_terminal_project_changes.sql'), 'utf8'));
        if (!telegram && version < routedMessagesVersion) db.exec(readFileSync(atRepo('apps/adapter/migrations/037_routed_messages.sql'), 'utf8'));
        if (version < sessionModelUpdatesVersion) db.exec(readFileSync(atRepo('apps/adapter/migrations/038_session_model_updates.sql'), 'utf8'));
        if (version < agentOrchestrationVersion) db.exec(readFileSync(atRepo('apps/adapter/migrations/039_agent_orchestration.sql'), 'utf8'));
        if (!telegram && version < chatWorkflowPreviewsVersion) db.exec(readFileSync(atRepo('apps/adapter/migrations/040_chat_workflow_previews.sql'), 'utf8'));
        ensureProjectGrantTargets(db);
        if (version < antigravityCliVersion) migrateAntigravityCli(db);
        if (!telegram && version < modelPickerVersion) db.exec(readFileSync(atRepo('apps/adapter/migrations/043_model_picker.sql'), 'utf8'));
        if (!telegram && version < orchestrationChoicesVersion) db.exec(readFileSync(atRepo('apps/adapter/migrations/044_orchestration_choices.sql'), 'utf8'));
        if (!telegram && version < agentPluginsVersion) migrateAgentPlugins(db);
        if (!telegram && version < agentPluginBindingsVersion) migrateAgentPluginBindings(db);
        if (!telegram && version < agentPluginInstallKeysVersion) migrateAgentPluginInstallKeys(db);
        if (!telegram && version < subagentRunsVersion) migrateSubagentRuns(db);
        if (!telegram && version < agentKindsVersion) migrateAgentKinds(db);
        if (!telegram && version < projectComputersVersion) migrateProjectComputers(db);
        if (version < copilotCliVersion) migrateCopilotCli(db);
        if (!telegram && version < agentAppReadsVersion) migrateAgentAppReads(db);
      },
      verify(db) {
        verifyAgentLedger(db, file, telegram);
        if (!telegram) {
          verifyWorkItems(db);
          verifyDelegations(db);
          verifyExternalHelpers(db);
          verifyExternalHelperLimits(db);
          verifyTelegramSettings(db);
          verifyBudgetChoice(db);
          verifyReferences(db);
          verifyAgentModelSources(db);
          verifyPluginRegistry(db);
          IntakeStore.verify(db);
          PluginEventStore.verify(db);
          db.prepare('SELECT agent_id, enabled FROM agent_workbook_settings');
          verifyModelNotes(db);
          verifyCapabilities(db);
          WorkflowStore.verify(db);
          verifyShareInstallations(db);
          BusinessCards.verify(db);
          verifyCapabilityRevisions(db);
          db.prepare('SELECT agent_id, enabled FROM agent_delegation_settings LIMIT 0');
          db.prepare('SELECT path_key, identity, access, revision, test_command, default_branch FROM assistant_project_folders LIMIT 0');
          db.prepare('SELECT binding_revision, binding_identity, state, files, regeneration FROM assistant_project_changes LIMIT 0');
          db.prepare('SELECT source_agent_id, target_agent_id, binding_identity FROM assistant_project_handovers LIMIT 0');
          db.prepare('SELECT agent_id, host_id, repo_url, repo_origin, credential_ref FROM assistant_project_locations LIMIT 0');
          db.prepare('SELECT projects_root FROM web_project_settings LIMIT 0');
          ScheduledTaskStore.verify(db);
          verifyKnowledgeGit(db);
          AttentionStore.verify(db);
          HostGrants.verify(db);
          RoutedMessages.verify(db);
          db.prepare('SELECT session_id, revision, alias FROM web_session_model_updates LIMIT 0');
          db.prepare('SELECT agent_id, enabled FROM agent_orchestration_settings LIMIT 0');
          db.prepare('SELECT run_id, session_id FROM chat_workflow_previews LIMIT 0');
          ensureProjectGrantTargets(db);
          db.prepare('SELECT profile, runtime_sid, helper_sid, helper_access, path, identity FROM assistant_project_grants LIMIT 0');
          db.prepare('SELECT path_key, path, identity, old_grant, new_grant FROM assistant_project_acl_pending LIMIT 0');
          db.prepare('SELECT session_id, selection FROM web_conversation_models LIMIT 0');
          db.prepare('SELECT agent_id, selection FROM web_assistant_helper_models LIMIT 0');
          db.prepare('SELECT provider, model FROM web_model_favorites LIMIT 0');
          db.prepare('SELECT agent_id, enabled FROM agent_orchestration_choices LIMIT 0');
          verifyAgentPlugins(db);
          verifySubagentRuns(db);
          verifyAgentKinds(db);
          verifyProjectComputers(db);
          verifyAgentAppReads(db);
        }
      },
    });
    this.telegram = telegram;
    if (!telegram) {
      this.centralWorkItems = new WorkItems(this.db);
      this.centralDelegations = new DelegationLedger(this.db, this.centralWorkItems);
      this.centralSubagents = new SubagentLedger(this.db);
      this.centralExternal = new ExternalLedger(this.db);
      this.references = new ReferenceLedger(this.db, (work) => this.transaction(work));
      this.assistantProjects = new ProjectFolders(this.db, dirname(file), (work) => this.transaction(work), (event) => this.auditSettings(event));
    }
  }

  override close() {
    this.assistantProjects?.close();
    super.close();
  }

  pluginRegistry(dataRoot: string, oepVersion: string) {
    return new PluginRegistry(this.db, dataRoot, oepVersion);
  }

  /** Claude Code-style plugins (外掛), not the Applications of pluginRegistry. */
  agentPluginRegistry(dataRoot: string, options?: { git?: string }) {
    return new AgentPluginRegistry(this.db, dataRoot, options);
  }

  /** What enabled plugins give each agent (phase 3); kept here so turns can expand plugin commands and terminal variables. */
  pluginBindings?: AgentPluginBindings;
  agentPluginBindings(registry: AgentPluginRegistry, options: ConstructorParameters<typeof AgentPluginBindings>[3]) {
    this.pluginBindings = new AgentPluginBindings(this.db, registry, this, options);
    return this.pluginBindings;
  }

  pluginIntakes() { return new IntakeStore(this.db); }

  pluginEvents() { return new PluginEventStore(this.db, (work) => this.transaction(work)); }
  attention() { return new AttentionStore(this.db, (work) => this.transaction(work)); }
  /** Messages sent while a turn of the same conversation was running (web conversations only). */
  routedMessages() { return new RoutedMessages(this.db); }

  moveRouted(sessionId: string, id: string, offset: -1 | 1, revision: number) {
    return this.transaction(() => this.routedMessages().move(sessionId, id, offset, revision));
  }
  knowledgeGit() {
    return new KnowledgeGitState(this.db, (work) => this.transaction(work));
  }

  capabilityLibrary() {
    return new CapabilityLibrary(this.db, (operation) => this.transaction(operation));
  }

  scheduledTasks() {
    return new ScheduledTaskStore(this.db, operation => this.transaction(operation));
  }

  /**
   * Marks a conversation an unattended run opened (a scheduled run, a plugin event or any other agent task). It is set
   * when the conversation is created, before it is shown, and terminal cards there offer no 「執行」 (review 2026-12-11).
   * An instruction run keeps an empty Workflow ID; a Workflow task fills it in with `beginAgentTaskConversation`.
   */
  markUnattendedConversation(session: string, origin: string) {
    this.db.prepare(`INSERT INTO agent_task_conversations VALUES (?,?,'','{}',NULL) ON CONFLICT(session_id) DO NOTHING`).run(session, origin);
  }

  unattendedConversation(session: string) {
    return this.runStore === 'web' && !!this.db.prepare('SELECT 1 FROM agent_task_conversations WHERE session_id=?').get(session);
  }

  beginAgentTaskConversation(session: string, origin: string, workflow: string, input: Record<string, unknown>) {
    this.db.prepare(`INSERT INTO agent_task_conversations VALUES (?,?,?,?,NULL) ON CONFLICT(session_id) DO UPDATE SET
      task_origin=excluded.task_origin, workflow_id=excluded.workflow_id, input=excluded.input`).run(session, origin, workflow, JSON.stringify(input));
  }

  linkAgentTaskWorkflow(session: string, run: string) {
    this.db.prepare('UPDATE agent_task_conversations SET run_id=? WHERE session_id=?').run(run, session);
  }

  agentTaskConversation(session: string) {
    if (this.runStore !== 'web') return;
    const row = this.db.prepare(`SELECT workflow_id AS workflow,input,run_id AS run FROM agent_task_conversations WHERE session_id=? AND workflow_id<>''`)
      .get(session) as { workflow: string; input: string; run: string | null } | undefined;
    return row && { ...row, input: JSON.parse(row.input) as Record<string, unknown> };
  }

  taskSessionScope(session: string) {
    return this.db.prepare('SELECT agent_id AS agentId,workspace_id AS workspaceId FROM session_ownership WHERE session_id=?')
      .get(session) as { agentId: string; workspaceId: string } | undefined;
  }

  workflowStore() {
    return new WorkflowStore(this.db, (operation) => this.transaction(operation), this.capabilityLibrary());
  }

  hostGrants(roots: readonly string[]) {
    return new HostGrants(this.db, roots, work => this.transaction(work));
  }

  businessCards() {
    return new BusinessCards(this.db, (operation) => this.transaction(operation));
  }

  capabilitiesChanged() { this.executionChanges.forEach((check) => check()); }

  updateAgentCapability(id: string, write: () => void) {
    this.transaction(() => {
      write();
      this.db.prepare('UPDATE agents SET config_revision=config_revision+1,updated_at=? WHERE id=?').run(Date.now(), id);
      this.auditSettings('assistant-capability:' + id);
    });
    this.capabilitiesChanged();
  }

  /** Adds one knowledge base to an active assistant's choices; existing choices stay. Returns whether it was added. */
  grantKnowledgeRead(agentID: string, vault: string) {
    if (!this.db.prepare("SELECT 1 FROM agents WHERE id=? AND state='active'").get(agentID)) return false;
    if (this.db.prepare('SELECT 1 FROM agent_knowledge_reads WHERE agent_id=? AND vault_id=?').get(agentID, vault)) return false;
    this.updateAgentCapability(agentID, () => this.db.prepare('INSERT INTO agent_knowledge_reads VALUES (?,?)').run(agentID, vault));
    return true;
  }

  /** The active assistants that can choose a knowledge base, in the assistant list order. */
  knowledgeReaders(vault: string) {
    const readers = new Set(this.db.prepare('SELECT agent_id AS id FROM agent_knowledge_reads WHERE vault_id=?').all(vault)
      .map(({ id }) => String(id)));
    return this.agents().filter(({ id, state }) => state === 'active' && readers.has(id))
      .map(({ id, name, builtin }) => ({ id, name, builtin }));
  }

  /** The assistant that owns a web conversation, e.g. the one that asked BI to build a knowledge base. */
  sessionAgent(sessionID: string) {
    const row = this.db.prepare('SELECT agent_id AS id FROM session_ownership WHERE session_id=?').get(sessionID);
    return typeof row?.id === 'string' ? row.id : undefined;
  }

  removeKnowledgeRead(vault: string) {
    this.db.prepare('DELETE FROM agent_knowledge_reads WHERE vault_id=?').run(vault);
    this.capabilitiesChanged();
  }

  get workItems() {
    if (!this.centralWorkItems) throw new Error('Work items are stored in the central Web ledger');
    return this.centralWorkItems;
  }

  get runStore(): 'channel' | 'web' { return this.telegram ? 'channel' : 'web'; }

  get delegations() {
    if (!this.centralDelegations) throw new Error('Delegations are stored in the central Web ledger');
    return this.centralDelegations;
  }

  /** Run-scoped sub-agents: plugin agents on Gateway turns (PROPOSAL_APPLICATIONS_AND_PLUGINS C.5). */
  get subagents() {
    if (!this.centralSubagents) throw new Error('Sub-agents are stored in the central Web ledger');
    return this.centralSubagents;
  }

  get external() {
    if (!this.centralExternal) throw new Error('External helpers are stored in the central Web ledger');
    return this.centralExternal;
  }

  verifyLegacyChannel(config: LegacyChannel, fingerprint: string, sealLegacyOwner: () => boolean) {
    return this.transaction(() => {
      const existing = this.db.prepare(`SELECT id FROM channel_accounts WHERE provider='telegram' AND account_fingerprint=?`)
        .get(fingerprint);
      if (existing && existing.id !== config.accountId) throw new Error('CHANNEL_ACCOUNT_IN_USE');
      const valid = this.db.prepare(`SELECT 1 FROM channel_accounts c JOIN agents a ON a.id=c.agent_id
        WHERE c.id=? AND c.agent_id=? AND c.handler=? AND c.provider='telegram' AND c.credential_ref=? AND c.allowlist_ref=?
        AND c.binding_revision=1 AND (c.account_fingerprint IS NULL OR c.account_fingerprint=?)
        AND c.state <> 'disabled' AND a.state='active'`).get(config.accountId, config.bot, config.handler,
        config.credentialRef, legacyAllowlistRef, fingerprint);
      if (!valid || !sealLegacyOwner()) return false;
      this.db.prepare(`UPDATE channel_accounts SET account_fingerprint=?,state='enabled',updated_at=?
        WHERE id=? AND state='unverified'`).run(fingerprint, Date.now(), config.accountId);
      return true;
    });
  }

  telegramAccounts() {
    return this.db.prepare(`SELECT id AS accountId, account_fingerprint AS fingerprint, credential_ref AS credentialRef,
      allowlist_ref AS allowlistRef, agent_id AS agentId, handler, state, binding_revision AS bindingRevision
      FROM channel_accounts WHERE provider='telegram' ORDER BY created_at,id`).all() as ChannelAccount[];
  }

  telegramAccountSettings() {
    return new Map(this.db.prepare('SELECT account_id AS id, bot_name AS botName, removed FROM telegram_account_settings')
      .all().map(({ id, botName, removed }) => [String(id), { botName: typeof botName === 'string' ? botName : undefined, removed: Boolean(removed) }]));
  }

  saveTelegramBotName(id: string, name: string) {
    this.db.prepare(`INSERT INTO telegram_account_settings (account_id,bot_name) VALUES (?,?)
      ON CONFLICT(account_id) DO UPDATE SET bot_name=excluded.bot_name WHERE bot_name IS NOT excluded.bot_name`).run(id, name);
  }

  removeTelegramAccount(account: ChannelAccount) {
    this.transaction(() => {
      this.db.prepare("UPDATE channel_accounts SET state='disabled',binding_revision=binding_revision+1,updated_at=? WHERE id=?")
        .run(Date.now(), account.accountId);
      this.db.prepare(`INSERT INTO telegram_account_settings (account_id,removed) VALUES (?,1)
        ON CONFLICT(account_id) DO UPDATE SET removed=1`).run(account.accountId);
      this.auditSettings('assistant-channel-removed:' + account.agentId);
    });
  }

  telegramAccountConflict(fingerprint: string, credentialRef: string, accountId?: string) {
    return this.db.prepare(`SELECT id AS accountId,agent_id AS agentId FROM channel_accounts
      WHERE id IS NOT ? AND (credential_ref=? OR (provider='telegram' AND account_fingerprint=?)) LIMIT 1`)
      .get(accountId ?? null, credentialRef, fingerprint) as { accountId: string; agentId: string } | undefined;
  }

  saveTelegramAccount(account: ChannelAccount, previous: ChannelAccount | undefined, sealOwner: () => void,
    createAgent?: () => void, botName?: string) {
    return this.transaction(() => {
      const conflict = this.telegramAccountConflict(account.fingerprint!, account.credentialRef, account.accountId);
      if (conflict) return conflict;
      createAgent?.();
      if (account.state === 'enabled' && !this.defaultWorkspace(account.agentId)) throw new Error('Invalid Telegram agent workspace');
      const now = Date.now();
      if (!previous) {
        this.db.prepare(`INSERT INTO channel_accounts VALUES (?,'telegram',?,?,?,?,?,'enabled',?,?,?)`).run(account.accountId,
          account.fingerprint, account.credentialRef, account.allowlistRef, account.agentId, account.handler, account.bindingRevision, now, now);
      } else {
        const { changes } = this.db.prepare(`UPDATE channel_accounts SET account_fingerprint=?,credential_ref=?,allowlist_ref=?,agent_id=?,
          handler=?,state=?,binding_revision=?,updated_at=? WHERE id=? AND binding_revision=?`)
          .run(account.fingerprint, account.credentialRef, account.allowlistRef, account.agentId, account.handler, account.state,
            account.bindingRevision, now, account.accountId, previous.bindingRevision);
        if (!changes) throw new Error('Stale Telegram binding');
      }
      if (botName) this.saveTelegramBotName(account.accountId, botName);
      this.db.prepare('UPDATE telegram_account_settings SET removed=0 WHERE account_id=? AND removed=1').run(account.accountId);
      sealOwner();
      this.auditSettings('assistant-channel-bound:' + account.agentId + ':' + account.state);
    });
  }

  channelLocale(agentID: string): 'zh-TW' | 'en' {
    return this.db.prepare('SELECT reply_locale FROM agents WHERE id=?').get(agentID)?.reply_locale === 'en' ? 'en' : 'zh-TW';
  }

  agents() {
    const rows = this.db.prepare(`SELECT id, role, builtin_key AS builtin, state, name, introduction, instructions,
      avatar IS NOT NULL AS hasAvatar, default_model_id AS defaultModel, reply_locale AS replyLocale,
      COALESCE((SELECT source FROM agent_model_sources WHERE agent_id=agents.id), 'gateway') AS modelSource,
      config_revision AS revision${this.telegram ? '' : `, ${agentKindSql('agents')} AS kind`} FROM agents WHERE id NOT IN ('external-codex-cli','external-claude-code','external-cursor-agent','external-gemini-cli','external-antigravity-cli','external-copilot-cli')
      ORDER BY builtin_key IS NULL, id<>'main', created_at, id`).all() as {
        id: string; role: 'orchestrator' | 'specialist'; builtin: 'main' | 'bi' | null; state: 'active' | 'archived';
        name: string; introduction: string; instructions: string; hasAvatar: number; defaultModel: string | null;
        modelSource: ModelSource; replyLocale: 'zh-TW' | 'en'; revision: number; kind?: AgentKind;
      }[];
    return rows.map(agent => {
      const helperModel = this.assistantHelperModel(agent.id, agent.modelSource);
      return { ...agent, ...(helperModel && { helperModel }) };
    });
  }

  /** The effective kind of an agent (migration 049): `main`, `bot` or `project`; undefined for an unknown id. */
  agentKind(id: string) {
    if (this.telegram) throw new Error('Agent kinds are stored in the central Web ledger');
    return this.db.prepare(`SELECT ${agentKindSql('agents')} AS kind FROM agents WHERE id=?`).get(id)?.kind as AgentKind | undefined;
  }

  /**
   * Project folders that have no project orchestrator: no binding holder is a project orchestrator and Main holds none
   * (rule 3 makes every holder of several read-only bindings a bot). The project rail tells the owner once.
   */
  projectsWithoutOrchestrator() {
    if (this.telegram) return [];
    const rows = this.db.prepare(`SELECT f.path_key AS key, f.path, a.name FROM assistant_project_folders f JOIN agents a ON a.id=f.agent_id
      WHERE NOT EXISTS(SELECT 1 FROM assistant_project_folders o JOIN agents b ON b.id=o.agent_id
        WHERE o.path_key=f.path_key AND (b.builtin_key IS NOT NULL OR ${agentKindSql('b')}='project'))
      ORDER BY f.path_key, a.created_at, a.id`).all() as { key: string; path: string; name: string }[];
    const folders = new Map<string, { path: string; assistants: string[] }>();
    for (const { key, path, name } of rows) {
      const folder = folders.get(key) ?? { path, assistants: [] };
      folder.assistants.push(name);
      folders.set(key, folder);
    }
    return [...folders.values()];
  }

  agentWorkspaces(agentID: string) {
    return this.db.prepare(`SELECT id, layout, relative_root AS relativeRoot, is_default AS isDefault, classification FROM agent_workspaces
      WHERE agent_id=? ORDER BY is_default DESC,id`).all(agentID).map((row) => ({
      ...row as { id: string; layout: string; relativeRoot: string; isDefault: number },
      folders: this.db.prepare('SELECT folder FROM workspace_read_folders WHERE workspace_id=? ORDER BY folder')
        .all(row.id).map(({ folder }) => String(folder)),
    }));
  }

  recentRunErrors(since: number) {
    return this.db.prepare(`SELECT code.value AS code FROM (
      SELECT record FROM runs WHERE state IN ('failed', 'cancelled') ORDER BY rowid DESC LIMIT 100
    ) AS recent, json_each(recent.record, '$.errors') AS code
    WHERE json_extract(recent.record, '$.finishedAt') >= ? AND code.type = 'text' LIMIT 100`)
      .all(since).map(({ code }) => code);
  }

  agentStatus(agentID: string) {
    const rows = this.db.prepare(`SELECT DISTINCT r.state FROM session_ownership o JOIN web_turns t ON t.session_id=o.session_id
      JOIN runs r ON r.id=t.run_id WHERE o.agent_id=? AND r.state NOT IN ('verified','failed','cancelled')`).all(agentID);
    return rows.some(({ state }) => state !== 'accepted') ? 'busy' : rows.length ? 'queued' : 'available';
  }

  agentOpenTurns(agentID: string) {
    return this.db.prepare(`SELECT o.session_id AS session, r.id AS run FROM session_ownership o JOIN web_turns t ON t.session_id=o.session_id
      JOIN runs r ON r.id=t.run_id WHERE o.agent_id=? AND r.state NOT IN ('verified','failed','cancelled') ORDER BY r.rowid`)
      .all(agentID) as { session: string; run: string }[];
  }

  agentAvatar(id: string) {
    return this.db.prepare('SELECT avatar, avatar_mime AS mime FROM agents WHERE id=? AND avatar IS NOT NULL').get(id) as
      { avatar: Uint8Array; mime: string } | undefined;
  }

  messageTrigger(id: string) {
    return this.db.prepare('SELECT message_enabled FROM agent_trigger_settings WHERE agent_id=?').get(id)?.message_enabled !== 0;
  }

  agentWebSettings(id: string) {
    const row = this.db.prepare('SELECT read_enabled, search_enabled FROM agent_web_settings WHERE agent_id=?').get(id);
    return { webRead: row ? row.read_enabled === 1 : id === 'main', webSearch: row ? row.search_enabled === 1 : id === 'main' };
  }

  /**
   * Every assistant may produce Excel files (DECISIONS 2026-11-27 Project dialog cleanup). The workbook goes to the
   * conversation's managed files; folder writes stay behind write targets, project bindings and owner approval.
   * The agent_workbook_settings rows are kept for rollback but are no longer read.
   */
  workbookEnabled(_id: string) {
    return true;
  }

  gatewaySearchDefault() {
    return this.db.prepare('SELECT tool FROM gateway_search_settings WHERE id=1').get()?.tool as string | undefined;
  }

  /** The bundled SearXNG may serve as the fallback search source. On unless the owner turned it off. */
  searxngFallback() {
    const row = this.db.prepare("SELECT section FROM web_settings_audit WHERE section LIKE 'searxng-fallback:%' ORDER BY id DESC LIMIT 1").get();
    return row?.section !== 'searxng-fallback:off';
  }

  saveSearxngFallback(enabled: boolean) {
    this.transaction(() => {
      if (enabled !== this.searxngFallback()) this.auditSettings('searxng-fallback:' + (enabled ? 'on' : 'off'));
    });
  }

  webSessionConfidential(id: string) {
    return Boolean(this.db.prepare('SELECT 1 FROM web_confidential_sessions WHERE session_id=?').get(id));
  }

  markWebSessionConfidential(id: string) {
    this.db.prepare('INSERT OR IGNORE INTO web_confidential_sessions VALUES (?)').run(id);
  }

  saveGatewaySearchDefault(tool: string | null) {
    this.transaction(() => {
      if (tool === null) this.db.exec('DELETE FROM gateway_search_settings');
      else this.db.prepare('INSERT OR REPLACE INTO gateway_search_settings VALUES (1,?)').run(tool);
      this.auditSettings('gateway-search');
    });
  }

  recordWebLookup(agent: string, kind: 'read' | 'search', target: string) {
    this.db.prepare('INSERT INTO web_tool_audit (agent_id,kind,target,attempted_at) VALUES (?,?,?,?)')
      .run(agent, kind, target, Date.now());
  }

  webLookupAudit(before: number | null) {
    return this.db.prepare(`SELECT w.id, w.agent_id AS assistant, a.name, w.kind, w.target, w.attempted_at AS time
      FROM web_tool_audit w LEFT JOIN agents a ON a.id=w.agent_id
      WHERE (? IS NULL OR w.id < ?) ORDER BY w.id DESC LIMIT 50`).all(before, before) as
      { id: number; assistant: string; name: string | null; kind: 'read' | 'search'; target: string; time: number }[];
  }

  /** Application repository grants (migration 052); absent from the Telegram ledger. */
  appReads() {
    if (this.telegram) throw new Error('Application grants are not kept in this ledger');
    return new AppReads(this.db);
  }

  agentBindings(id: string) {
    return {
      messageTrigger: this.messageTrigger(id),
      ...this.agentWebSettings(id),
      delegationEnabled: this.db.prepare('SELECT enabled FROM agent_delegation_settings WHERE agent_id=?').get(id)?.enabled !== 0,
      // On unless the owner saved "off" (owner decision 2026-12-07). The 039 table is not read: see migration 044.
      orchestrationEnabled: this.db.prepare('SELECT enabled FROM agent_orchestration_choices WHERE agent_id=?').get(id)?.enabled !== 0,
      skills: this.capabilityLibrary().explicitGrants(id).map(({ name }) => name),
      plugins: this.db.prepare("SELECT capability_id AS id FROM agent_capabilities WHERE agent_id=? AND kind='plugin' AND enabled=1 ORDER BY id")
        .all(id).map(({ id }) => String(id)),
      workflows: this.workflowStore().grants(id),
      knowledgeReads: this.db.prepare('SELECT vault_id AS id FROM agent_knowledge_reads WHERE agent_id=? ORDER BY id')
        .all(id).map(({ id }) => String(id)),
      appReads: this.telegram ? [] : this.appReads().keys(id),
      mcpGrants: this.db.prepare("SELECT capability_id AS id FROM agent_capabilities WHERE agent_id=? AND kind='mcp' AND enabled=1 ORDER BY id")
        .all(id).map(({ id }) => String(id)),
      writeTargets: this.db.prepare('SELECT target_id AS id, target_kind AS kind FROM agent_write_targets WHERE agent_id=? ORDER BY id')
        .all(id),
    };
  }

  private saveAgentBindings(id: string, settings: AgentSettings) {
    if (settings.webRead !== undefined || settings.webSearch !== undefined) {
      const current = this.agentWebSettings(id);
      this.db.prepare(`INSERT INTO agent_web_settings VALUES (?,?,?)
        ON CONFLICT(agent_id) DO UPDATE SET read_enabled=excluded.read_enabled,search_enabled=excluded.search_enabled`)
        .run(id, Number(settings.webRead ?? current.webRead), Number(settings.webSearch ?? current.webSearch));
    }
    if (settings.messageTrigger !== undefined) this.db.prepare(`INSERT INTO agent_trigger_settings VALUES (?,?)
      ON CONFLICT(agent_id) DO UPDATE SET message_enabled=excluded.message_enabled`).run(id, Number(settings.messageTrigger));
    if (settings.delegationEnabled !== undefined) this.db.prepare(`INSERT INTO agent_delegation_settings VALUES (?,?)
      ON CONFLICT(agent_id) DO UPDATE SET enabled=excluded.enabled`).run(id, Number(settings.delegationEnabled));
    if (settings.orchestrationEnabled !== undefined) this.db.prepare(`INSERT INTO agent_orchestration_choices VALUES (?,?)
      ON CONFLICT(agent_id) DO UPDATE SET enabled=excluded.enabled`).run(id, Number(settings.orchestrationEnabled));
    for (const [kind, grants] of [['skill', settings.skills], ['workflow', settings.workflows], ['plugin', settings.plugins]] as const) {
      if (!grants) continue;
      const shown = kind === 'workflow' ? settings.workflowsShown : undefined;
      if (shown) {
        // An "off" saved earlier for a Workflow this form did not list is kept.
        this.db.prepare(`DELETE FROM agent_capabilities WHERE agent_id=? AND kind='workflow'
          AND (enabled=1 OR capability_id IN (SELECT value FROM json_each(?)))`).run(id, JSON.stringify(shown));
      } else this.db.prepare('DELETE FROM agent_capabilities WHERE agent_id=? AND kind=?').run(id, kind);
      const insert = this.db.prepare('INSERT OR REPLACE INTO agent_capabilities VALUES (?,?,?,1)');
      for (const capability of grants) insert.run(id, kind, capability);
      // A Gateway assistant has every installed Workflow by default, so one the owner unchecked is saved as off.
      const source = settings.modelSource ?? this.agentModelSource(id);
      if (kind === 'workflow' && source === 'gateway' && !id.startsWith('external-')) {
        const off = this.db.prepare("INSERT OR IGNORE INTO agent_capabilities VALUES (?,'workflow',?,0)");
        for (const { workflow } of this.db.prepare('SELECT workflow_id AS workflow FROM workflow_approvals').all()) {
          if (!grants.includes(String(workflow)) && (!shown || shown.includes(String(workflow)))) off.run(id, String(workflow));
        }
      }
    }
    if (settings.modelSource === 'gateway') this.db.prepare('DELETE FROM agent_model_sources WHERE agent_id=?').run(id);
    else if (settings.modelSource) this.db.prepare(`INSERT INTO agent_model_sources (agent_id,source) VALUES (?,?)
      ON CONFLICT(agent_id) DO UPDATE SET source=excluded.source`).run(id, settings.modelSource);
    if (!this.telegram && settings.helperModel) {
      this.db.prepare(`INSERT INTO web_assistant_helper_models VALUES (?,?) ON CONFLICT(agent_id) DO UPDATE SET selection=excluded.selection`)
        .run(id, JSON.stringify(settings.helperModel));
    }
    if (settings.knowledgeReads) {
      this.db.prepare('DELETE FROM agent_knowledge_reads WHERE agent_id=?').run(id);
      const add = this.db.prepare('INSERT INTO agent_knowledge_reads VALUES (?,?)');
      for (const vault of settings.knowledgeReads) add.run(id, vault);
    }
    if (settings.appReads && !this.telegram) {
      this.appReads().replace(id, settings.appReads.map(parseAppRead).filter(read => read !== undefined));
    }
    if (settings.mcpGrants) {
      if (id === 'main' && !this.hasExplicitMainMcpGrants()) this.auditSettings('agent-mcp-main');
      this.db.prepare("DELETE FROM agent_capabilities WHERE agent_id=? AND kind='mcp'").run(id);
      this.db.prepare('DELETE FROM workspace_mcp_grants WHERE workspace_id IN (SELECT id FROM agent_workspaces WHERE agent_id=?)').run(id);
      this.db.prepare('DELETE FROM workspace_mcp_overrides WHERE workspace_id IN (SELECT id FROM agent_workspaces WHERE agent_id=?)').run(id);
      const grant = this.db.prepare("INSERT INTO agent_capabilities VALUES (?,'mcp',?,1)");
      const workspace = this.db.prepare('INSERT INTO workspace_mcp_grants VALUES (?,?)');
      const definitions = this.customMcpServers();
      for (const server of settings.mcpGrants) {
        grant.run(id, server);
        const applies = definitions.find(({ id }) => id === server)?.appliesToProjects ?? [];
        for (const folder of this.agentWorkspaces(id)) {
          if (applies.includes(folder.layout === 'legacy_secondary' ? 'secondary' : 'default')) workspace.run(folder.id, server);
        }
      }
    }
  }

  // The channel registry supplies its transaction when the wizard binds a bot.
  agentCreation(id: string, settings: AgentSettings, validate: () => void, prepareProject?: () => void) {
    return () => {
      validate();
      const now = Date.now();
      this.db.prepare(`INSERT INTO agents VALUES (?,'specialist',NULL,'active',?,?,?,?,?,?,?,1,?,?)`).run(id,
        settings.name!, settings.introduction ?? '', settings.instructions ?? '', settings.avatar?.bytes ?? null,
        settings.avatar?.mime ?? null, settings.defaultModel ?? null, settings.replyLocale ?? 'zh-TW', now, now);
      this.db.prepare("INSERT INTO agent_workspaces VALUES (?,?,'managed',?,NULL,1,'unclassified',?)")
        .run(id, id, 'web/agents/' + id, now);
      this.db.prepare('INSERT INTO agent_trigger_settings VALUES (?,1)').run(id);
      this.saveAgentBindings(id, settings);
      prepareProject?.();
      this.auditSettings('assistant-created:' + id);
    };
  }

  createAgent(create: () => void) { this.transaction(create); }

  updateAgent(id: string, revision: number, settings: AgentSettings | null, channelStatus: string, unbindChannels = false,
    prepareProject?: () => void) {
    this.transaction(() => {
      const agent = this.agents().find((agent) => agent.id === id);
      if (!agent) throw new HttpError(404, 'agent-not-found');
      if (agent.revision !== revision) throw new HttpError(409, 'agent-revision-conflict');
      if (agent.state !== 'active') throw new HttpError(409, 'agent-inactive');
      if (settings?.modelSource && settings.modelSource !== agent.modelSource &&
          (this.agentStatus(id) !== 'available' || channelStatus !== 'available' ||
            this.db.prepare("SELECT 1 FROM agent_work_items WHERE agent_id=? AND (state='queued' OR lease_id IS NOT NULL) LIMIT 1").get(id))) {
        throw new HttpError(409, 'model-change-busy');
      }
      if (!settings) {
        if (agent.builtin) throw new HttpError(409, 'agent-builtin');
        if (!unbindChannels && this.telegramAccounts().some((row) => row.agentId === id && row.state === 'enabled')) {
          throw new HttpError(409, 'agent-channel-bound');
        }
        const work = this.db.prepare("SELECT 1 FROM agent_work_items WHERE agent_id=? AND (state='queued' OR lease_id IS NOT NULL) LIMIT 1").get(id);
        if (work || this.agentStatus(id) !== 'available' || channelStatus !== 'available') throw new HttpError(409, 'agent-busy');
        if (unbindChannels) this.db.prepare(`UPDATE channel_accounts SET state='disabled',binding_revision=binding_revision+1,updated_at=?
          WHERE agent_id=? AND state<>'disabled'`).run(Date.now(), id);
        this.db.prepare("UPDATE agents SET state='archived',config_revision=config_revision+1,updated_at=? WHERE id=?")
          .run(Date.now(), id);
        this.routedMessages().stopPending(id);
        prepareProject?.();
        this.auditSettings('assistant-archived:' + id);
        return;
      }
      const name = settings.name ?? agent.name;
      const intro = settings.introduction ?? agent.introduction;
      const instructions = settings.instructions ?? agent.instructions;
      this.db.prepare(`UPDATE agents SET name=?, introduction=?, instructions=?, default_model_id=?, reply_locale=?,
        config_revision=config_revision+1, updated_at=? WHERE id=?`).run(name, intro, instructions,
        settings.defaultModel === undefined ? agent.defaultModel : settings.defaultModel, settings.replyLocale ?? agent.replyLocale, Date.now(), id);
      if (settings.avatar !== undefined) this.db.prepare('UPDATE agents SET avatar=?,avatar_mime=? WHERE id=?')
        .run(settings.avatar?.bytes ?? null, settings.avatar?.mime ?? null, id);
      this.saveAgentBindings(id, settings);
      if (settings.modelSource === 'gateway' && agent.modelSource !== 'gateway') {
        this.db.prepare(`INSERT INTO web_session_model_updates (session_id, revision, alias)
          SELECT session_id, ?, ? FROM session_ownership WHERE agent_id=?
          ON CONFLICT(session_id) DO UPDATE SET revision=excluded.revision, alias=excluded.alias`)
          .run(revision + 1, settings.defaultModel === undefined ? agent.defaultModel : settings.defaultModel, id);
      }
      if (id === 'main') {
        this.writePreferences(name, intro, instructions);
        if (settings.avatar !== undefined) this.writeAppearanceAvatar(settings.avatar);
      }
      prepareProject?.();
      this.auditSettings('assistant');
      this.auditSettings('assistant-edited:' + id + ':' + Object.keys(settings).sort().join(','));
    });
    this.executionChanges.forEach((check) => check());
  }

  restoreAgent(id: string, revision: number) {
    this.transaction(() => {
      const agent = this.agents().find((agent) => agent.id === id);
      if (!agent) throw new HttpError(404, 'agent-not-found');
      if (agent.revision !== revision) throw new HttpError(409, 'agent-revision-conflict');
      if (agent.builtin || agent.state !== 'archived') throw new HttpError(409, 'agent-inactive');
      this.db.prepare("UPDATE agents SET state='active',config_revision=config_revision+1,updated_at=? WHERE id=?")
        .run(Date.now(), id);
      this.auditSettings('assistant-restored:' + id);
    });
    this.executionChanges.forEach((check) => check());
  }

  defaultWorkspace(agentID: string) {
    if (externalProvider(agentID) || !/^[a-z\d][a-z\d_-]{0,79}$/.test(agentID)) return;
    return this.db.prepare(`SELECT w.id FROM agent_workspaces w JOIN agents a ON a.id=w.agent_id
      WHERE a.id=? AND w.is_default=1 AND a.state='active' AND
        ((a.id='main' AND w.id='legacy-default' AND w.relative_root='web') OR
         (a.id<>'main' AND w.layout='managed' AND w.relative_root='web/agents/'||a.id))`).get(agentID)?.id as string | undefined;
  }

  openChannelRuns(accountId: string) {
    return Boolean(this.db.prepare(`SELECT 1 FROM session_ownership o JOIN web_turns t ON o.session_id=t.session_id
      JOIN runs r ON r.id=t.run_id WHERE o.channel_account_id=? AND r.state NOT IN ('verified','failed','cancelled') LIMIT 1`).get(accountId));
  }

  customMcpServers() {
    return this.db.prepare('SELECT definition, created_at, updated_at FROM mcp_servers ORDER BY created_at, id').all()
      .map((row) => {
        const definition = JSON.parse(String(row.definition)) as CustomMcp;
        return { ...definition, deniedTools: definition.deniedTools ?? [],
          createdAt: Number(row.created_at), updatedAt: Number(row.updated_at) };
      });
  }

  saveCustomStdioMcp(id: string, input: Record<string, unknown>) {
    const definition = validateCustomStdioMcp(id, input, projects.map((project) => project.id));
    return this.saveCustomMcp(definition);
  }

  saveCustomMcp<T extends CustomMcp>(definition: T) {
    const { id } = definition;
    const saved = this.transaction(() => {
      const existing = this.db.prepare('SELECT created_at, updated_at FROM mcp_servers WHERE id = ?').get(id);
      const now = Math.max(Date.now(), Number(existing?.updated_at ?? 0) + 1);
      const createdAt = Number(existing?.created_at ?? now);
      const { changes } = this.db.prepare(`
        INSERT INTO mcp_servers (id, definition, created_at, updated_at)
        SELECT ?, ?, ?, ?
        WHERE EXISTS (SELECT 1 FROM mcp_servers WHERE id = ?) OR json_extract(?, '$.plugin') IS NOT NULL OR
          (SELECT count(*) FROM mcp_servers WHERE json_extract(definition, '$.plugin') IS NULL) < 20
        ON CONFLICT(id) DO UPDATE SET definition = excluded.definition, updated_at = excluded.updated_at
      `).run(id, JSON.stringify(definition), createdAt, now, id, JSON.stringify(definition));
      if (!changes) throw new Error('最多可設定 20 個自訂 MCP 伺服器。');
      // A plugin server reaches agents only through their enabled plugin, never as a legacy or own grant.
      if (!this.telegram && !definition.plugin) {
        const explicit = this.hasExplicitMainMcpGrants();
        if (definition.transport === 'stdio' && !explicit) {
          this.db.prepare("DELETE FROM agent_capabilities WHERE agent_id='main' AND kind='mcp' AND capability_id=?").run(id);
        }
        replaceLegacyMcpGrants(this.db, definition, explicit || definition.transport === 'stdio');
        const overrides = this.db.prepare(`SELECT o.workspace_id, o.enabled, w.layout FROM workspace_mcp_overrides o
          JOIN agent_workspaces w ON w.id=o.workspace_id WHERE o.server_id=?`).all(id);
        for (const override of overrides) {
          const allowed = definition.appliesToProjects.includes(override.layout === 'legacy_secondary' ? 'secondary' : 'default');
          if (allowed && override.enabled) this.db.prepare('INSERT OR IGNORE INTO workspace_mcp_grants VALUES (?,?)').run(override.workspace_id!, id);
          else this.db.prepare('DELETE FROM workspace_mcp_grants WHERE workspace_id=? AND server_id=?').run(override.workspace_id!, id);
        }
      }
      return { ...definition, createdAt, updatedAt: now };
    });
    this.executionChanges.forEach((check) => check());
    return saved;
  }

  removeCustomMcp(id: string) {
    const removed = this.transaction(() => {
      if (!this.telegram) {
        this.db.prepare('DELETE FROM workspace_mcp_grants WHERE server_id = ?').run(id);
        this.db.prepare("DELETE FROM agent_capabilities WHERE kind='mcp' AND capability_id = ?").run(id);
      }
      return Boolean(this.db.prepare('DELETE FROM mcp_servers WHERE id = ?').run(id).changes);
    });
    if (removed) this.executionChanges.forEach((check) => check());
    return removed;
  }

  customMcpWorkspaceGrants() {
    return this.db.prepare(`SELECT w.id, w.display_name AS name, w.layout, a.id AS assistantId, a.name AS assistantName
      FROM agent_workspaces w JOIN agents a ON a.id=w.agent_id WHERE a.state='active' ORDER BY a.created_at,w.id`).all()
      .map((workspace) => ({ ...workspace, servers: this.db.prepare(`SELECT g.server_id AS id FROM workspace_mcp_grants g
        JOIN agent_capabilities c ON c.capability_id=g.server_id AND c.agent_id=? AND c.kind='mcp' AND c.enabled=1
        WHERE g.workspace_id=?`).all(workspace.assistantId!, workspace.id!).map(({ id }) => id) }));
  }

  setCustomMcpWorkspaceGrant(server: CustomMcp, workspace: string, enabled: boolean) {
    this.transaction(() => {
      const row = this.db.prepare(`SELECT w.agent_id, w.layout FROM agent_workspaces w JOIN agents a ON w.agent_id=a.id
        WHERE w.id=? AND a.state='active'`).get(workspace);
      if (!row || enabled && (!server.enabled || assistantMcpPaused(server) ||
          !server.appliesToProjects.includes(row.layout === 'legacy_secondary' ? 'secondary' : 'default'))) {
        throw new HttpError(400, 'agent-mcp-invalid');
      }
      const assistant = String(row.agent_id);
      const granted = Boolean(this.db.prepare('SELECT 1 FROM workspace_mcp_grants WHERE workspace_id=? AND server_id=?')
        .get(workspace, server.id));
      if (assistant === 'main' && !this.hasExplicitMainMcpGrants()) this.auditSettings('agent-mcp-main');
      this.db.prepare(`INSERT OR IGNORE INTO workspace_mcp_overrides
        SELECT w.id, ?, EXISTS (SELECT 1 FROM workspace_mcp_grants g WHERE g.workspace_id=w.id AND g.server_id=?)
        FROM agent_workspaces w WHERE w.agent_id=?`).run(server.id, server.id, assistant);
      this.db.prepare('INSERT OR REPLACE INTO workspace_mcp_overrides VALUES (?,?,?)').run(workspace, server.id, Number(enabled));
      if (enabled) {
        this.db.prepare("INSERT OR REPLACE INTO agent_capabilities VALUES (?,'mcp',?,1)").run(assistant, server.id);
        this.db.prepare('INSERT OR IGNORE INTO workspace_mcp_grants VALUES (?,?)').run(workspace, server.id);
      } else {
        this.db.prepare('DELETE FROM workspace_mcp_grants WHERE workspace_id=? AND server_id=?').run(workspace, server.id);
        if (!this.db.prepare(`SELECT 1 FROM workspace_mcp_grants g JOIN agent_workspaces w ON w.id=g.workspace_id
          WHERE w.agent_id=? AND g.server_id=?`).get(assistant, server.id)) {
          this.db.prepare("DELETE FROM agent_capabilities WHERE agent_id=? AND kind='mcp' AND capability_id=?").run(assistant, server.id);
        }
      }
      if (granted !== enabled) this.db.prepare('UPDATE agents SET config_revision=config_revision+1,updated_at=? WHERE id=?')
        .run(Date.now(), assistant);
    });
    this.capabilitiesChanged();
  }

  clearCustomMcpGrants(id: string) {
    this.transaction(() => {
      this.db.prepare('DELETE FROM workspace_mcp_overrides WHERE server_id=?').run(id);
      this.db.prepare('DELETE FROM workspace_mcp_grants WHERE server_id=?').run(id);
      this.db.prepare("DELETE FROM agent_capabilities WHERE kind='mcp' AND capability_id=?").run(id);
    });
    this.capabilitiesChanged();
  }

  onExecutionChange(check: () => void) {
    this.executionChanges.add(check);
    return () => { this.executionChanges.delete(check); };
  }

  private hasExplicitMainMcpGrants() {
    return Boolean(this.db.prepare("SELECT 1 FROM web_settings_audit WHERE section='agent-mcp-main' LIMIT 1").get());
  }

  knowledgeSettings() {
    const row = this.db.prepare('SELECT atlas_url AS atlasUrl, toolbox FROM web_knowledge_settings WHERE id=1').get();
    return { atlasUrl: String(row?.atlasUrl ?? ''), toolbox: row?.toolbox !== 0 };
  }

  sessionOwner(session: WebSession) {
    return this.db.prepare(`SELECT o.agent_id AS agentID, o.workspace_id AS workspaceID, o.origin,
      o.channel_account_id AS channelAccount, o.conversation_key AS conversationKey, o.binding_revision AS bindingRevision
      FROM session_ownership o JOIN web_sessions s ON s.id=o.session_id
      LEFT JOIN web_session_project p ON p.id=s.id
      LEFT JOIN web_session_display d ON d.id=s.id
      WHERE s.id=? AND s.upstream_id=? AND s.agent=? AND s.alias=? AND COALESCE(p.project,'default')=?
        AND COALESCE(d.removed,0)=0`)
      .get(session.id, session.upstreamID, session.agent, session.alias, session.project) as {
        agentID: string; workspaceID: string; origin: SessionOrigin;
        channelAccount: string | null; conversationKey: string | null; bindingRevision: number | null;
      } | undefined;
  }

  executionProfile(agentID: string, workspaceID: string, includeArchived = false) {
    return this.db.prepare(`SELECT a.config_revision AS revision, a.name, a.introduction, a.instructions, a.reply_locale AS replyLocale,
      a.default_model_id AS defaultModel, w.relative_root AS relativeRoot,
      COALESCE(w.display_name,w.id) AS workspaceName
      FROM agents a JOIN agent_workspaces w ON w.agent_id=a.id
      WHERE a.id=? AND w.id=? AND (a.state='active' OR ?)`).get(agentID, workspaceID, Number(includeArchived)) as {
        revision: number; name: string; introduction: string; instructions: string; replyLocale: 'zh-TW' | 'en';
        defaultModel: string | null; relativeRoot: string; workspaceName: string;
      } | undefined;
  }

  agentModelSource(agentID: string): ModelSource {
    return this.db.prepare('SELECT source FROM agent_model_sources WHERE agent_id=?').get(agentID)?.source as Provider ?? 'gateway';
  }

  assistantHelperModel(agentID: string, provider = this.agentModelSource(agentID)) {
    if (this.telegram || provider === 'gateway') return;
    const row = this.db.prepare('SELECT selection FROM web_assistant_helper_models WHERE agent_id=?').get(agentID);
    const model = row && JSON.parse(String(row.selection)) as ModelSelection;
    if (model?.provider === provider) return model;
  }

  conversationModel(session: WebSession, agentID: string): ModelSelection {
    if (session.modelSelection) return session.modelSelection;
    const provider = this.agentModelSource(agentID);
    return this.assistantHelperModel(agentID, provider) ?? { provider, model: provider === 'gateway' ? session.alias : null };
  }

  conversationSource(agentID: string, session?: WebSession) {
    return session?.modelSelection?.provider ?? this.agentModelSource(agentID);
  }

  saveConversationModel(id: string, selection: ModelSelection) {
    this.db.prepare(`INSERT INTO web_conversation_models VALUES (?,?) ON CONFLICT(session_id) DO UPDATE SET selection=excluded.selection`)
      .run(id, JSON.stringify(selection));
  }

  modelFavorites() {
    return this.db.prepare('SELECT provider, model FROM web_model_favorites ORDER BY rowid').all();
  }

  setModelFavorite(provider: ModelSelection['provider'], model: string, favorite: boolean) {
    this.db.prepare(favorite ? 'INSERT OR IGNORE INTO web_model_favorites VALUES (?,?)' :
      'DELETE FROM web_model_favorites WHERE provider=? AND model=?').run(provider, model);
    return this.modelFavorites();
  }

  executionMcpGrants(agentID: string, workspaceID: string) {
    const grants = this.db.prepare(`SELECT g.server_id AS id FROM workspace_mcp_grants g
      JOIN agent_capabilities a ON a.capability_id=g.server_id
      WHERE g.workspace_id=? AND a.agent_id=? AND a.kind='mcp' AND a.enabled=1`).all(workspaceID, agentID);
    const ids = new Set(grants.map(({ id }) => id));
    // A plugin's servers come with the plugin (PROPOSAL_APPLICATIONS_AND_PLUGINS C.2): effective MCP = own grants ∪ the
    // servers of the agent's enabled, ready plugins. A plugin server is never reached through an own grant.
    const plugins = new Set(this.telegram ? [] : (this.db.prepare(`SELECT p.name FROM agent_capabilities c
      JOIN agent_plugins p ON p.name=c.capability_id COLLATE NOCASE
      WHERE c.kind='plugin' AND c.agent_id=? AND c.enabled=1 AND p.state='ready'`).all(agentID) as { name: string }[])
      .map(({ name }) => name.toLowerCase()));
    return this.customMcpServers().filter(({ enabled, id, plugin }) => enabled &&
      (plugin ? plugins.has(plugin.name.toLowerCase()) : ids.has(id)));
  }

  executionKnowledgeReads(agentID: string, workspaceID: string) {
    return this.db.prepare(`SELECT r.vault_id AS vault FROM agent_knowledge_reads r
      JOIN agents a ON a.id=r.agent_id JOIN agent_workspaces w ON w.agent_id=a.id
      WHERE a.id=? AND w.id=? AND a.state='active' ORDER BY r.vault_id`).all(agentID, workspaceID)
      .map(({ vault }) => String(vault));
  }

  saveKnowledgeSettings(atlasUrl: string, toolbox: boolean) {
    this.db.prepare('INSERT OR REPLACE INTO web_knowledge_settings VALUES (1, ?, ?)').run(atlasUrl, Number(toolbox));
    this.executionChanges.forEach((check) => check());
  }

  projectFolders() {
    return this.db.prepare('SELECT project, folder FROM web_project_folders ORDER BY folder')
      .all() as { project: ProjectID; folder: string }[];
  }

  /**
   * The folders of a web conversation's own project, whose paths stay usable in text its assistant receives
   * (local-path-redaction.ts): the folders added to its project and the folder bound to its assistant. A delegated or
   * sub-agent conversation answers to the conversation that started it, so that conversation's folders are used: a
   * specialist bound to another project never hands that project's paths to this one unmasked. A conversation started
   * from a channel has none.
   */
  conversationFolders(sessionID: string): string[] {
    if (this.telegram) return [];
    try { return this.ownFolders(sessionID); } catch { return []; }
  }

  private ownFolders(sessionID: string) {
    let id = sessionID;
    const seen = new Set([id]);
    for (;;) {
      const parent = this.db.prepare(`SELECT parent_store AS store, parent_session_id AS id FROM delegations WHERE child_session_id=?
        UNION ALL SELECT 'web', parent_session_id FROM subagent_runs WHERE child_session_id=? LIMIT 1`).get(id, id) as
        { store: string; id: string } | undefined;
      if (!parent) break;
      if (parent.store !== 'web' || seen.has(parent.id)) return [];
      seen.add(id = parent.id);
    }
    const project = this.db.prepare('SELECT project FROM web_session_project WHERE id=?').get(id)?.project as string | undefined;
    if (!project) return [];
    const folders = (this.db.prepare('SELECT folder FROM web_project_folders WHERE project=?').all(project) as { folder: string }[])
      .map(({ folder }) => folder);
    const agent = this.sessionAgent(id);
    const bound = agent && this.db.prepare('SELECT path FROM assistant_project_folders WHERE agent_id=?').get(agent)?.path;
    return typeof bound === 'string' ? [...folders, bound] : folders;
  }

  projectsRoot() {
    return (this.db.prepare('SELECT projects_root FROM web_project_settings WHERE id=1').get()?.projects_root as string | undefined) ?? null;
  }

  saveProjectsRoot(path: string) {
    this.db.prepare(`INSERT INTO web_project_settings VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET projects_root=excluded.projects_root`).run(path);
  }

  addProjectFolder(project: ProjectID, folder: string) {
    this.transaction(() => {
      this.db.prepare('INSERT INTO web_project_folders VALUES (?, ?)').run(project, folder);
      if (!this.telegram) this.db.prepare('INSERT INTO workspace_read_folders VALUES (?, ?)').run(legacyWorkspace(project), folder);
    });
  }

  removeProjectFolder(project: ProjectID, folder: string) {
    return this.transaction(() => {
      if (!this.telegram) {
        this.db.prepare('DELETE FROM workspace_read_folders WHERE workspace_id = ? AND folder = ?')
          .run(legacyWorkspace(project), folder);
      }
      return this.db.prepare('DELETE FROM web_project_folders WHERE project = ? AND folder = ?').run(project, folder).changes > 0;
    });
  }

  actionDecisions(sessionID: string) {
    return this.db.prepare('SELECT action, decision, created_at AS createdAt FROM web_action_decisions WHERE session_id = ? ORDER BY id')
      .all(sessionID);
  }

  decideSessionRemoval(sessionID: string, decision: 'accept' | 'reject') {
    this.transaction(() => {
      this.db.prepare("INSERT INTO web_action_decisions (session_id, action, decision, created_at) VALUES (?, 'remove-session', ?, ?)")
        .run(sessionID, decision, Date.now());
      if (decision === 'accept') this.hideSession(sessionID);
    });
  }

  annotations(sessionID: string) {
    return this.db.prepare('SELECT message_id AS messageID, note, rating, reason FROM web_message_annotations WHERE session_id = ?')
      .all(sessionID);
  }

  hasAnnotation(sessionID: string, messageID: string) {
    return Boolean(this.db.prepare('SELECT 1 FROM web_message_annotations WHERE session_id = ? AND message_id = ?')
      .get(sessionID, messageID));
  }

  annotate(sessionID: string, messageID: string, field: 'note' | 'rating', value: string | null, reason: string | null) {
    this.transaction(() => {
      this.db.prepare('INSERT OR IGNORE INTO web_message_annotations (session_id, message_id) VALUES (?, ?)').run(sessionID, messageID);
      if (field === 'note') this.db.prepare('UPDATE web_message_annotations SET note = ? WHERE session_id = ? AND message_id = ?')
        .run(value, sessionID, messageID);
      else this.db.prepare('UPDATE web_message_annotations SET rating = ?, reason = ? WHERE session_id = ? AND message_id = ?')
        .run(value, reason, sessionID, messageID);
      this.db.prepare('DELETE FROM web_message_annotations WHERE session_id = ? AND message_id = ? AND note IS NULL AND rating IS NULL')
        .run(sessionID, messageID);
    });
  }

  reply(runID: string) {
    return this.db.prepare('SELECT message_id AS id, text FROM web_turn_replies WHERE run_id = ?').get(runID) as
      { id: string; text: string } | undefined;
  }

  preferences() {
    return this.db.prepare('SELECT name, introduction, instructions FROM web_preferences WHERE id = 1')
      .get() as { name: string; introduction: string; instructions: string } | undefined;
  }

  savePreferences(name: string, introduction: string, instructions: string) {
    this.transaction(() => {
      this.writePreferences(name, introduction, instructions);
      if (!this.telegram) this.db.prepare(`UPDATE agents SET name = ?, introduction = ?, instructions = ?,
        config_revision = config_revision + 1, updated_at = ? WHERE id = 'main'`)
        .run(name, introduction, instructions, Date.now());
      this.auditSettings('assistant');
    });
  }

  private writePreferences(name: string, introduction: string, instructions: string) {
    this.db.prepare(`INSERT INTO web_preferences VALUES (1, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET
      name = excluded.name, introduction = excluded.introduction, instructions = excluded.instructions`)
      .run(name, introduction, instructions);
  }

  private auditSettings(section: string) {
    this.db.prepare('INSERT INTO web_settings_audit (section, changed_at) VALUES (?, ?)').run(section, Date.now());
  }

  previewSettings(): readonly string[] {
    const row = this.db.prepare("SELECT section FROM web_settings_audit WHERE section LIKE 'preview-features:%' ORDER BY id DESC LIMIT 1").get();
    const saved = row ? String(row.section).slice('preview-features:'.length).split(',').filter(name => previewFeatures.some(feature => name === feature))
      : defaultPreviewFeatures;
    // External helpers are a normal feature, not a preview: always on, whatever an older build saved (owner, 2026-11-30).
    return ['externalAgents', ...saved.filter(name => name !== 'externalAgents')];
  }

  savePreviewSettings(input: unknown) {
    if (!Array.isArray(input) || new Set(input).size !== input.length ||
        !input.every((name) => previewFeatures.some((feature) => feature === name))) throw new HttpError(400, 'invalid-preview');
    this.auditSettings('preview-features:' + previewFeatures.filter((name) => input.includes(name)).join(','));
  }

  /** The tool groups a conversation engaged in earlier turns. */
  engagedToolGroups(sessionID: string) {
    const prefix = toolGroupPrefix + sessionID + ':';
    const rows = this.db.prepare('SELECT DISTINCT section FROM web_settings_audit WHERE substr(section, 1, ?) = ?')
      .all(prefix.length, prefix);
    return rows.map(({ section }) => String(section).slice(prefix.length)).sort();
  }

  addEngagedToolGroups(sessionID: string, groups: readonly string[]) {
    const known = new Set(this.engagedToolGroups(sessionID));
    const insert = this.db.prepare('INSERT INTO web_settings_audit (section, changed_at) VALUES (?, ?)');
    this.transaction(() => {
      for (const group of new Set(groups)) if (!known.has(group)) insert.run(toolGroupPrefix + sessionID + ':' + group, Date.now());
    });
  }

  /** The owner's Outlook modes (Settings → Local workbench); all on unless the owner turned one off (DECISIONS 2026-12-10). */
  outlookSettings(): OutlookModes {
    const row = this.db.prepare("SELECT section FROM web_settings_audit WHERE section LIKE 'outlook-settings:%' ORDER BY id DESC LIMIT 1").get();
    const saved = row ? objectRecord(JSON.parse(String(row.section).slice(outlookSettingsPrefix.length))) : undefined;
    return Object.fromEntries(Object.entries(outlookModeDefaults).map(([mode, value]) =>
      [mode, typeof saved?.[mode] === 'boolean' ? saved[mode] : value])) as OutlookModes;
  }

  saveOutlookSetting(input: Record<string, unknown>) {
    const { mode, enabled, ...extra } = input;
    if (typeof mode !== 'string' || !Object.hasOwn(outlookModeDefaults, mode) || typeof enabled !== 'boolean' ||
        Object.keys(extra).length) throw new HttpError(400, 'invalid-json');
    return this.transaction(() => {
      const settings = { ...this.outlookSettings(), [mode]: enabled };
      this.auditSettings(outlookSettingsPrefix + JSON.stringify(settings));
      return settings;
    });
  }

  /** The owner's Teams switch (Settings → Local workbench); on unless the owner turned it off (DECISIONS 2026-12-11). */
  teamsSettings(): TeamsModes {
    const row = this.db.prepare("SELECT section FROM web_settings_audit WHERE section LIKE 'teams-settings:%' ORDER BY id DESC LIMIT 1").get();
    const saved = row ? objectRecord(JSON.parse(String(row.section).slice(teamsSettingsPrefix.length))) : undefined;
    return Object.fromEntries(Object.entries(teamsModeDefaults).map(([mode, value]) =>
      [mode, typeof saved?.[mode] === 'boolean' ? saved[mode] : value])) as TeamsModes;
  }

  saveTeamsSetting(input: Record<string, unknown>) {
    const { mode, enabled, ...extra } = input;
    if (typeof mode !== 'string' || !Object.hasOwn(teamsModeDefaults, mode) || typeof enabled !== 'boolean' ||
        Object.keys(extra).length) throw new HttpError(400, 'invalid-json');
    return this.transaction(() => {
      const settings = { ...this.teamsSettings(), [mode]: enabled };
      this.auditSettings(teamsSettingsPrefix + JSON.stringify(settings));
      return settings;
    });
  }

  workbenchSettings(): typeof workbenchDefaults {
    const row = this.db.prepare("SELECT section FROM web_settings_audit WHERE section LIKE 'workbench-settings:%' ORDER BY id DESC LIMIT 1").get();
    return { ...workbenchDefaults, ...(row && JSON.parse(String(row.section).slice(workbenchSettingsPrefix.length))) };
  }

  saveWorkbenchSetting(input: Record<string, unknown>) {
    const { name, value, ...extra } = input;
    if (typeof name !== 'string' || !Object.hasOwn(workbenchDefaults, name) ||
        typeof value !== 'boolean' || Object.keys(extra).length) throw new HttpError(400, 'invalid-json');
    return this.transaction(() => {
      const settings = this.workbenchSettings();
      const key = name as keyof typeof workbenchDefaults;
      if (settings[key] !== value) {
        settings[key] = value;
        this.auditSettings(workbenchSettingsPrefix + JSON.stringify(settings));
      }
      return settings;
    });
  }

  /** Turns that may run at the same time across conversations (protects the gateway's quota; not a turn limit). */
  turnConcurrency() {
    const row = this.db.prepare("SELECT section FROM web_settings_audit WHERE section LIKE 'turn-concurrency:%' ORDER BY id DESC LIMIT 1").get();
    const value = row ? Number(String(row.section).slice('turn-concurrency:'.length)) : defaultTurnConcurrency;
    return Number.isSafeInteger(value) && value >= 0 ? value : defaultTurnConcurrency;
  }

  saveTurnConcurrency(value: unknown) {
    if (value === '' || value === null) value = 0;
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
      throw new HttpError(400, 'invalid-turn-concurrency');
    }
    if (value !== this.turnConcurrency()) this.auditSettings('turn-concurrency:' + value);
    return value;
  }

  busyInputMode(): BusyInputMode {
    const row = this.db.prepare("SELECT section FROM web_settings_audit WHERE section LIKE 'busy-input-mode:%' ORDER BY id DESC LIMIT 1").get();
    const value = String(row?.section ?? '').slice('busy-input-mode:'.length);
    return isBusyInputMode(value) ? value : defaultBusyInputMode;
  }

  saveBusyInputMode(value: BusyInputMode) {
    if (value !== this.busyInputMode()) this.auditSettings('busy-input-mode:' + value);
  }

  gatewaySetupSkipped() {
    return Boolean(this.db.prepare("SELECT 1 FROM web_settings_audit WHERE section='gateway-setup-skipped' LIMIT 1").get());
  }

  skipGatewaySetup() {
    if (!this.gatewaySetupSkipped()) this.auditSettings('gateway-setup-skipped');
  }

  gatewaySetupLocale() {
    const row = this.db.prepare("SELECT section FROM web_settings_audit WHERE section LIKE 'gateway-setup-locale:%' ORDER BY id DESC LIMIT 1").get();
    return row ? String(row.section).slice('gateway-setup-locale:'.length) : null;
  }

  voiceSettings(): VoiceSettings {
    const prefix = 'voice-settings:';
    const row = this.db.prepare("SELECT section FROM web_settings_audit WHERE section LIKE 'voice-settings:%' ORDER BY id DESC LIMIT 1").get();
    return row ? JSON.parse(String(row.section).slice(prefix.length)) as VoiceSettings : {};
  }

  saveVoiceSettings(settings: VoiceSettings) {
    return this.transaction(() => {
      const previous = this.voiceSettings();
      const next = { ...previous, ...settings };
      if (JSON.stringify(previous) !== JSON.stringify(next)) this.auditSettings('voice-settings:' + JSON.stringify(next));
      return next;
    });
  }

  appearance() {
    return this.db.prepare('SELECT theme, density, avatar, mime FROM web_appearance WHERE id = 1').get() as
      { theme: string; density: string; avatar: Uint8Array | null; mime: string | null } | undefined;
  }

  saveAppearance(theme: string, density: string, image?: { bytes: Buffer; mime: string } | null) {
    this.transaction(() => {
      this.db.prepare(`INSERT INTO web_appearance (id, theme, density) VALUES (1, ?, ?)
        ON CONFLICT(id) DO UPDATE SET theme = excluded.theme, density = excluded.density`).run(theme, density);
      if (image !== undefined) {
        this.writeAppearanceAvatar(image);
        if (!this.telegram) this.db.prepare(`UPDATE agents SET avatar = ?, avatar_mime = ?,
          config_revision = config_revision + 1, updated_at = ? WHERE id = 'main'`)
          .run(image?.bytes ?? null, image?.mime ?? null, Date.now());
      }
      this.auditSettings('appearance');
    });
  }

  private writeAppearanceAvatar(image: NonNullable<AgentSettings['avatar']> | null) {
    this.db.prepare(`INSERT INTO web_appearance (id,theme,density,avatar,mime) VALUES (1,'system','comfortable',?,?)
      ON CONFLICT(id) DO UPDATE SET avatar=excluded.avatar,mime=excluded.mime`).run(image?.bytes ?? null, image?.mime ?? null);
  }

  // The table keeps its original name; since 1.0.26 it holds only the history limits (owner decision 2026-12-01).
  historyLimits() {
    const row = this.db.prepare('SELECT settings FROM web_turn_limits WHERE id = 1').get();
    return row ? savedHistoryLimits(JSON.parse(String(row.settings))) : historyLimitDefaults;
  }

  saveHistoryLimits(limits: HistoryLimits) {
    this.transaction(() => {
      this.db.prepare('INSERT INTO web_turn_limits VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET settings = excluded.settings')
        .run(JSON.stringify(limits));
      this.auditSettings('turn-limits');
    });
  }

  defaultAlias() {
    return this.db.prepare('SELECT alias FROM web_model_settings WHERE id = 1').get()?.alias as string | undefined;
  }

  saveDefaultAlias(alias: string) {
    this.transaction(() => {
      this.db.prepare('INSERT INTO web_model_settings VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET alias = excluded.alias').run(alias);
      this.auditSettings('model');
      this.confirmGatewayDefault();
    });
  }

  modelCatalog() {
    const row = this.db.prepare('SELECT ids, discovered_at FROM web_model_catalog WHERE id = 1').get();
    if (row) return { ids: JSON.parse(String(row.ids)) as string[], discoveredAt: Number(row.discovered_at) };
  }

  /**
   * The models the owner can choose: the ones the gateway serves (its /v1/models list). The built-in list stands in only
   * while OEP has never read that list (colleague report: a built-in alias the gateway does not serve failed with 400).
   */
  modelChoices(builtIns: readonly string[]) {
    return [...new Set(this.modelCatalog()?.ids ?? builtIns)];
  }

  modelNotes(aliases: readonly string[]) {
    const find = this.db.prepare('SELECT mapped_model, note FROM web_model_notes WHERE alias = ?');
    return Object.fromEntries(aliases.flatMap((alias) => {
      const row = find.get(alias) as { mapped_model: string | null; note: string | null } | undefined;
      return row ? [[alias, { mappedModel: row.mapped_model, note: row.note }] as const] : [];
    }));
  }

  modelSelection(builtIns: readonly string[], fallback = builtIns[0]) {
    const row = this.db.prepare('SELECT ids FROM web_model_selection WHERE id = 1').get();
    const ids = row ? JSON.parse(String(row.ids)) as string[] : this.discoveredDefaults(builtIns, fallback);
    const saved = this.defaultAlias();
    return { ids, defaultAlias: saved && ids.includes(saved) ? saved : ids.includes(fallback) ? fallback : ids[0] };
  }

  /** Without a saved selection: the built-in models the gateway serves, or its first model; the built-ins before discovery. */
  private discoveredDefaults(builtIns: readonly string[], fallback?: string) {
    const catalog = this.modelCatalog()?.ids;
    if (!catalog) return [...builtIns];
    const served = builtIns.filter(id => catalog.includes(id));
    return served.length ? served : [fallback && catalog.includes(fallback) ? fallback : catalog[0]];
  }

  saveModelSelection(ids: unknown, alias: unknown, builtIns: readonly string[], notes: Record<string, string> = {}) {
    const choices = this.modelChoices(builtIns);
    if (!Array.isArray(ids) || !ids.length || ids.length > maxSelectedModels || new Set(ids).size !== ids.length ||
        !ids.every((id) => typeof id === 'string' && choices.includes(id)) || typeof alias !== 'string' || !ids.includes(alias)) return false;
    this.transaction(() => {
      this.writeModelNotes(choices, notes);
      this.writeModelSelection(ids, alias);
      this.confirmGatewayDefault();
    });
    return true;
  }

  saveModelNotes(notes: Record<string, string>, builtIns: readonly string[]) {
    this.transaction(() => {
      this.writeModelNotes(this.modelChoices(builtIns), notes);
      this.auditSettings('model');
    });
  }

  saveSetupModels(catalog: GatewayModelCatalog, builtIns: readonly string[], ids: string[], alias: string, locale: 'zh-TW' | 'en', builtin = false) {
    this.transaction(() => {
      this.writeModelCatalog(catalog, builtIns);
      this.writeModelSelection(ids, alias);
      this.auditSettings('gateway-setup-locale:' + locale);
      this.recordGatewaySource(builtin);
    });
  }

  gatewayConnectionChanged() {
    return Boolean(this.db.prepare("SELECT 1 FROM web_settings_audit WHERE section IN " +
      "('gateway-connection', 'gateway-handoff-configured', 'gateway-handoff-pending') LIMIT 1").get());
  }

  gatewayUsesBuiltin() {
    return this.db.prepare("SELECT section FROM web_settings_audit WHERE section IN ('gateway-source-builtin', 'gateway-source-custom') " +
      'ORDER BY id DESC LIMIT 1').get()?.section === 'gateway-source-builtin';
  }

  private recordGatewaySource(builtin: boolean) {
    this.auditSettings(builtin ? 'gateway-source-builtin' : 'gateway-source-custom');
  }

  gatewayHandoffNeedsModel() {
    return this.db.prepare("SELECT section FROM web_settings_audit WHERE section IN " +
      "('gateway-connection', 'gateway-handoff-configured', 'gateway-handoff-pending') OR section LIKE 'gateway-setup-locale:%' " +
      'ORDER BY id DESC LIMIT 1').get()?.section === 'gateway-handoff-pending';
  }

  saveGatewayHandoff(catalog: GatewayModelCatalog | undefined, builtIns: readonly string[], alias?: string, builtin = false) {
    this.transaction(() => {
      if (catalog && alias) {
        this.replaceGatewayCatalog(catalog, builtIns, alias);
        if (this.defaultAlias() !== alias) this.writeModelSelection(this.modelSelection(builtIns).ids, alias);
        this.confirmGatewayDefault();
      } else {
        this.db.exec('DELETE FROM web_model_catalog');
        this.clearGatewayModelMappings();
        if (catalog) this.writeModelCatalog(catalog, builtIns);
      }
      this.db.exec('DELETE FROM gateway_search_settings');
      this.auditSettings(alias ? 'gateway-handoff-configured' : 'gateway-handoff-pending');
      this.recordGatewaySource(builtin);
    });
  }

  gatewayDefaultNeedsReview() {
    return this.db.prepare("SELECT section FROM web_settings_audit WHERE section IN ('gateway-default-review', 'gateway-default-confirmed') " +
      'ORDER BY id DESC LIMIT 1').get()?.section === 'gateway-default-review';
  }

  private confirmGatewayDefault() {
    if (this.gatewayDefaultNeedsReview()) this.auditSettings('gateway-default-confirmed');
  }

  saveGatewayConnection(catalog: GatewayModelCatalog | undefined, builtIns: readonly string[], alias?: string, builtin = false) {
    this.transaction(() => {
      if (catalog && alias) {
        this.replaceGatewayCatalog(catalog, builtIns, alias);
        this.confirmGatewayDefault();
      } else {
        this.db.exec('DELETE FROM web_model_catalog');
        this.clearGatewayModelMappings();
      }
      this.auditSettings('gateway-connection');
      this.recordGatewaySource(builtin);
      this.db.exec('DELETE FROM gateway_search_settings');
    });
  }

  saveModelCatalog(catalog: GatewayModelCatalog, builtIns: readonly string[], fallback?: string) {
    this.transaction(() => {
      const pending = this.db.prepare("SELECT section FROM web_settings_audit WHERE section IN ('gateway-connection', 'gateway-catalog-refreshed') " +
        'ORDER BY id DESC LIMIT 1').get()?.section === 'gateway-connection';
      if (!pending) return this.writeModelCatalog(catalog, builtIns);
      // The previous default is the owner's saved one. The selection derived without a saved list (built-ins while the
      // old catalog is unknown) can miss it, which replaced a default the Gateway still served (company test PC, 1.0.60).
      const previous = this.defaultAlias() ?? this.modelSelection(builtIns, fallback).defaultAlias;
      const available = catalog.ids.includes(previous);
      this.replaceGatewayCatalog(catalog, builtIns, available ? previous : catalog.ids[0]);
      if (!available) this.auditSettings('gateway-default-review');
      this.auditSettings('gateway-catalog-refreshed');
    });
  }

  refreshBuiltinModelCatalog(catalog: GatewayModelCatalog, builtIns: readonly string[], alias: string) {
    this.transaction(() => this.replaceGatewayCatalog(catalog, builtIns, alias));
  }

  private replaceGatewayCatalog(catalog: GatewayModelCatalog, builtIns: readonly string[], alias: string) {
    const { ids, defaultAlias } = this.modelSelection(builtIns);
    const selected = ids.filter((id) => catalog.ids.includes(id));
    if (!selected.includes(alias)) {
      if (selected.length === maxSelectedModels) selected.pop();
      selected.push(alias);
    }
    this.writeCatalog(catalog);
    if (alias !== defaultAlias || selected.length !== ids.length || selected.some((id, index) => id !== ids[index])) {
      this.writeModelSelection(selected, alias);
    }
  }

  private clearGatewayModelMappings() {
    this.db.exec('DELETE FROM web_model_notes WHERE note IS NULL; UPDATE web_model_notes SET mapped_model = NULL WHERE mapped_model IS NOT NULL');
  }

  private writeCatalog(catalog: GatewayModelCatalog) {
    this.db.prepare('INSERT OR REPLACE INTO web_model_catalog VALUES (1, ?, ?)').run(JSON.stringify(catalog.ids), catalog.discoveredAt);
    this.clearGatewayModelMappings();
    const map = this.db.prepare(`INSERT INTO web_model_notes (alias, mapped_model) VALUES (?, ?)
      ON CONFLICT(alias) DO UPDATE SET mapped_model = excluded.mapped_model`);
    for (const [alias, model] of Object.entries(catalog.mappedModels ?? {})) map.run(alias, model);
  }

  private writeModelCatalog(catalog: GatewayModelCatalog, builtIns: readonly string[]) {
    const selection = this.modelSelection(builtIns);
    this.writeCatalog(catalog);
    // Without a saved selection the served defaults are derived when read (discoveredDefaults), and a pending model choice
    // after a gateway handoff stays pending (no default is written here).
    if (!this.db.prepare('SELECT 1 FROM web_model_selection WHERE id = 1').get()) return;
    // Once the gateway's list is known only its models stay selected; built-ins it does not serve are dropped.
    const choices = new Set(catalog.ids);
    const remaining = selection.ids.filter((id) => choices.has(id));
    if (remaining.length === selection.ids.length) return;
    if (!remaining.length) remaining.push(...this.discoveredDefaults(builtIns, selection.defaultAlias));
    const alias = remaining.includes(selection.defaultAlias) ? selection.defaultAlias : remaining[0];
    this.writeModelSelection(remaining, alias);
  }

  private writeModelSelection(ids: string[], alias: string) {
    this.db.prepare('INSERT OR REPLACE INTO web_model_selection VALUES (1, ?)').run(JSON.stringify(ids));
    this.db.prepare('INSERT OR REPLACE INTO web_model_settings VALUES (1, ?)').run(alias);
    this.auditSettings('model');
  }

  private writeModelNotes(choices: readonly string[], notes: Record<string, string>) {
    const edits = Object.entries(notes);
    if (!edits.length) return;
    if (edits.some(([id]) => !choices.includes(id))) throw new HttpError(400, 'invalid-model-note');
    const write = this.db.prepare(`INSERT INTO web_model_notes (alias, note) VALUES (?, ?)
      ON CONFLICT(alias) DO UPDATE SET note = excluded.note`);
    for (const [id, note] of edits) write.run(id, note);
  }

  pendingSessionModel(id: string) {
    if (this.telegram) return;
    return this.db.prepare('SELECT revision, alias FROM web_session_model_updates WHERE session_id=?').get(id) as
      { revision: number; alias: string | null } | undefined;
  }

  saveSessionAlias(id: string, alias: string, clearUpdate: boolean | number = false, selection?: ModelSelection) {
    this.transaction(() => {
      this.db.prepare('UPDATE web_sessions SET alias = ? WHERE id = ?').run(alias, id);
      if (selection) this.saveConversationModel(id, selection);
      if (!this.telegram && clearUpdate !== false) {
        this.db.prepare('DELETE FROM web_session_model_updates WHERE session_id=? AND (? IS NULL OR revision=?)')
          .run(id, clearUpdate === true ? null : clearUpdate, clearUpdate === true ? null : clearUpdate);
      }
      this.auditSettings('session-model');
    });
  }

  renameSession(id: string, title: string) {
    this.db.prepare(`INSERT INTO web_session_display (id, title) VALUES (?, ?)
      ON CONFLICT(id) DO UPDATE SET title = excluded.title`).run(id, title);
  }

  hideSession(id: string) {
    this.db.prepare(`INSERT INTO web_session_display (id, removed) VALUES (?, 1)
      ON CONFLICT(id) DO UPDATE SET removed = 1`).run(id);
  }

  createSession(session: Omit<WebSession, 'project'> & Partial<Pick<WebSession, 'project'>>,
    channel?: number | (Destination & { workspaceID: string }), owner?: WebOwner) {
    this.transaction(() => {
      const project = session.project ?? 'default';
      this.db.prepare('INSERT INTO web_sessions VALUES (?, ?, ?, ?, ?)')
        .run(session.id, session.upstreamID, session.agent, session.alias, session.createdAt);
      if (session.modelSelection) this.saveConversationModel(session.id, session.modelSelection);
      if (session.knowledgeDisabled) this.db.prepare('INSERT INTO web_session_knowledge_disabled VALUES (?)').run(session.id);
      this.db.prepare('INSERT INTO web_session_project VALUES (?, ?)').run(session.id, project);
      if (typeof channel === 'object') {
        this.db.prepare("INSERT INTO session_ownership VALUES (?,?,?,'channel',?,?,?)").run(session.id,
          channel.agentId, channel.workspaceID, channel.accountId, channel.conversationKey, channel.bindingRevision);
      } else if (owner) {
        if (!this.executionProfile(owner.agentId, owner.workspaceID)) throw new HttpError(409, 'agent-inactive');
        this.db.prepare('INSERT INTO session_ownership VALUES (?,?,?,?,NULL,NULL,NULL)')
          .run(session.id, owner.agentId, owner.workspaceID, owner.origin ?? 'web');
      } else insertLegacySessionOwner(this.db, session.id, project, this.telegram || channel !== undefined, channel);
    });
  }

  sessions(includeHidden = false, id?: string) {
    const rows = this.db.prepare(`SELECT s.id, upstream_id AS upstreamID, agent, alias, created_at AS createdAt, d.title,
      COALESCE(p.project, 'default') AS project, k.id IS NOT NULL AS knowledgeDisabled
      ${this.telegram ? '' : ', model.selection AS selection'}
      FROM web_sessions s LEFT JOIN web_session_display d ON d.id = s.id
      LEFT JOIN web_session_project p ON p.id = s.id
      LEFT JOIN web_session_knowledge_disabled k ON k.id = s.id
      ${this.telegram ? '' : 'LEFT JOIN web_conversation_models model ON model.session_id = s.id'}
      WHERE (? OR COALESCE(d.removed, 0) = 0) AND (? IS NULL OR s.id=?) ORDER BY created_at, s.id`)
      .all(Number(includeHidden), id ?? null, id ?? null) as unknown as (WebSession & { selection?: string | null })[];
    return rows.map(({ selection, ...row }) => {
      return selection ? { ...row, modelSelection: JSON.parse(selection) as ModelSelection } : row;
    });
  }

  attachment(sessionID: string, id: string) {
    const row = this.db.prepare('SELECT record FROM attachments WHERE session_id = ? AND id = ?').get(sessionID, id);
    return row ? JSON.parse(String(row.record)) as Attachment : undefined;
  }

  attachments(sessionID: string) {
    return this.db.prepare('SELECT record FROM attachments WHERE session_id = ? ORDER BY rowid').all(sessionID)
      .map((row) => JSON.parse(String(row.record)) as Attachment);
  }

  attachmentBytes(sessionID: string) {
    const row = this.db.prepare('SELECT COALESCE(SUM(bytes), 0) AS bytes FROM attachments WHERE session_id = ?').get(sessionID);
    return Number(row?.bytes);
  }

  saveAttachment(sessionID: string, record: Attachment, ownerUpload = false) {
    const bytes = record.original.bytes + (record.projection?.bytes ?? 0);
    const save = () => this.db.prepare('INSERT INTO attachments VALUES (?, ?, ?, ?)').run(record.id, sessionID, bytes, JSON.stringify(record));
    if (ownerUpload && this.centralExternal) {
      this.transaction(() => {
        save();
        const owner = this.db.prepare("SELECT workspace_id FROM session_ownership WHERE session_id=? AND origin='web'").get(sessionID);
        if (typeof owner?.workspace_id === 'string') this.external.addSource(sessionID, owner.workspace_id, { kind: 'attachment', attachmentId: record.id });
      });
    } else save();
  }

  deleteAttachment(sessionID: string, id: string) {
    return this.db.prepare('DELETE FROM attachments WHERE session_id = ? AND id = ?').run(sessionID, id).changes;
  }

  turn(sessionID: string, id: string) {
    const row = this.db.prepare('SELECT request_hash AS hash FROM web_turns WHERE session_id = ? AND run_id = ?')
      .get(sessionID, id);
    return row ? { hash: String(row.hash), run: this.get(id) } : undefined;
  }

  hasTurn(id: string) {
    return Boolean(this.db.prepare('SELECT 1 FROM web_turns WHERE run_id = ?').get(id));
  }

  saveTurn(sessionID: string, run: RunRecord, hash: string, reply?: { id: string; text: string }, work?: WorkRequest,
    delegationId?: string, firstMessage?: string, onAccept?: (run: RunRecord) => void) {
    this.transaction(() => {
      onAccept?.(run);
      this.insert(run);
      if (firstMessage && !this.telegram && !delegationId) {
        const text = firstMessage.trim().replace(/\s+/gu, ' ');
        const chars = [...text];
        const title = chars.length > 60 ? chars.slice(0, 59).join('') + '\u2026' : text;
        if (title) this.db.prepare(`INSERT INTO web_session_display (id,title)
          SELECT ?,? WHERE NOT EXISTS (SELECT 1 FROM web_turns WHERE session_id=?)
          ON CONFLICT(id) DO UPDATE SET title=excluded.title WHERE web_session_display.title IS NULL`)
          .run(sessionID, title, sessionID);
      }
      this.db.prepare('INSERT INTO web_turns VALUES (?, ?, ?)').run(sessionID, run.id, hash);
      if (reply) this.db.prepare('INSERT INTO web_turn_replies VALUES (?, ?, ?)').run(run.id, reply.id, reply.text);
      if (work) this.workItems.enqueue(work, run.createdAt);
      if (delegationId) this.delegations.bindChild(delegationId, sessionID, run.id);
    });
  }

  /** Gateway turns whose request to use a path outside the project waits for the owner (attention, 2026-12-10). */
  outsidePathRequests() {
    return (this.db.prepare(`SELECT t.session_id AS sessionId, r.id, r.record FROM web_turns t JOIN runs r ON r.id = t.run_id
      WHERE json_extract(r.record,'$.pathRequest.path') IS NOT NULL AND json_extract(r.record,'$.pathRequest.decision') IS NULL
      ORDER BY t.rowid`).all() as { sessionId: string; id: string; record: string }[]).map(({ sessionId, id, record }) => {
      const run = JSON.parse(record) as RunRecord;
      return { id, sessionId, at: run.finishedAt ?? run.createdAt };
    });
  }

  /** Gateway turns whose request to run a command past the terminal's scope waits for the owner (attention, 2026-12-16). */
  commandRequests() {
    return (this.db.prepare(`SELECT t.session_id AS sessionId, r.id, r.record FROM web_turns t JOIN runs r ON r.id = t.run_id
      WHERE json_extract(r.record,'$.commandRequest.key') IS NOT NULL AND json_extract(r.record,'$.commandRequest.decision') IS NULL
      ORDER BY t.rowid`).all() as { sessionId: string; id: string; record: string }[]).map(({ sessionId, id, record }) => {
      const run = JSON.parse(record) as RunRecord;
      return { id, sessionId, at: run.finishedAt ?? run.createdAt };
    });
  }

  turns(sessionID: string) {
    return this.db.prepare(
      'SELECT r.record FROM web_turns t JOIN runs r ON r.id = t.run_id WHERE t.session_id = ? ORDER BY t.rowid',
    ).all(sessionID).map((row) => JSON.parse(String(row.record)) as RunRecord);
  }
}
