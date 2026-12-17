import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, rmdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Runtime } from '../../../launcher/src/runtime.ts';
import { canonical, sha256 } from '../../../../packages/knowledge/src/snapshot.ts';
import { telegramCredentialRef } from '../channels/accounts.ts';
import { assistantMcpPaused } from '../runs/custom-mcp.ts';
import { helpers, isProvider, type Provider } from '../runs/external-ledger.ts';
import { claudePluginStatusMode, helperReady } from '../runs/external-cli.ts';
import { codexAgentMode } from '../agent-plugins/codex-helper.ts';
import { modelSelectionInput, supportsHelperModel } from '../runs/helper-models.ts';
import type { ExternalDelegations } from '../runs/external-delegations.ts';
import type { AgentSettings, WebStore } from '../runs/web-store.ts';
import { checkDirectory } from '../runs/workspace.ts';
import { parseProjectFolder, projectRootDirectory, type ProjectSelection } from '../runs/assistant-project-folders.ts';
import { automaticProjectPath, defaultProjectAssistant, defaultProjectsRoot, type ProjectLocale } from '../runs/project-creation.ts';
import { projectHost, projectHostChoices } from '../runs/project-host.ts';
import { ProjectGit, ProjectRepositories, projectRepoUrl, type Secrets } from '../runs/project-repository.ts';
import { dpapiStorage } from '../opencode/mcp-oauth-storage.ts';
import type { startTelegram } from '../telegram/service.ts';
import { parseAvatar } from './avatar.ts';
import { HttpError } from './errors.ts';
import { atRepo } from '../../../launcher/src/paths.ts';
import { readSkillFolder } from '../runs/capability-library.ts';
import { agentTemplates, agentTemplateSettings, isAgentTemplate } from '../runs/agent-templates.ts';

const invalid = () => new HttpError(400, 'agent-settings-invalid');
const stale = () => new HttpError(409, 'agent-revision-conflict');
const fields = ['name', 'introduction', 'instructions', 'defaultModel', 'modelSource', 'helperModel', 'replyLocale', 'avatar', 'knowledgeReads', 'appReads', 'mcpGrants', 'skills', 'workflows', 'workflowsShown', 'plugins', 'messageTrigger', 'delegationEnabled', 'orchestrationEnabled', 'webRead', 'webSearch'];
type Input = Record<string, unknown>;

function parseSettings(input: Input, redact: Runtime['redact'], requireName: boolean): AgentSettings {
  const result: AgentSettings = {};
  for (const [field, limit] of [['name', 80], ['introduction', 500], ['instructions', 4000]] as const) {
    const value = input[field];
    if (value === undefined && !(field === 'name' && requireName)) continue;
    if (typeof value !== 'string' || value.length > limit || !value.isWellFormed() || (field === 'name' && requireName && !value.trim())) {
      throw new HttpError(400, 'assistant-length');
    }
    if (redact(value) !== value) throw new HttpError(400, 'assistant-credentials');
    result[field] = value.trim();
  }
  const { defaultModel, modelSource, replyLocale } = input;
  if (modelSource !== undefined) {
    if (modelSource !== 'gateway' && !isProvider(modelSource)) throw invalid();
    result.modelSource = modelSource;
  }
  if (defaultModel !== undefined) {
    if (defaultModel !== null && typeof defaultModel !== 'string') throw invalid();
    result.defaultModel = defaultModel;
  }
  if (input.helperModel !== undefined) {
    const selection = modelSelectionInput(input.helperModel);
    if (!selection || selection.provider === 'gateway') throw invalid();
    result.helperModel = selection;
  }
  if (replyLocale !== undefined) {
    if (replyLocale !== 'en' && replyLocale !== 'zh-TW') throw invalid();
    result.replyLocale = replyLocale;
  }
  if ('avatar' in input) result.avatar = parseAvatar(input.avatar);
  for (const field of ['messageTrigger', 'delegationEnabled', 'orchestrationEnabled', 'webRead', 'webSearch'] as const) {
    if (input[field] === undefined) continue;
    if (typeof input[field] !== 'boolean') throw invalid();
    result[field] = input[field];
  }
  for (const field of ['knowledgeReads', 'appReads', 'mcpGrants', 'skills', 'workflows', 'workflowsShown', 'plugins'] as const) {
    const list = input[field];
    if (list === undefined) continue;
    if (!Array.isArray(list) || list.length > 1000 || new Set(list).size !== list.length ||
        !list.every((id): id is string => typeof id === 'string' && Boolean(id) && id.length <= 128)) throw invalid();
    result[field] = list;
  }
  // The Workflows the form listed only qualify the Workflows chosen from them.
  if (result.workflowsShown && !result.workflows) throw invalid();
  return result;
}

function bindInput(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const { credentialRef, accountId, bindingRevision, setupId, ownerConfirmed, ...extra } = value as Input;
  if (setupId !== undefined) {
    if (typeof setupId !== 'string' || typeof ownerConfirmed !== 'boolean' || credentialRef !== undefined || accountId !== undefined ||
        bindingRevision !== undefined || Object.keys(extra).length) throw invalid();
    return { action: 'setup-save', setupId, ownerConfirmed };
  }
  if (ownerConfirmed !== undefined) throw invalid();
  if (Object.keys(extra).length || (accountId === undefined ?
    bindingRevision !== undefined || typeof credentialRef !== 'string' || !telegramCredentialRef.test(credentialRef) :
    typeof accountId !== 'string' || !Number.isSafeInteger(bindingRevision) || credentialRef !== undefined)) throw invalid();
  return { action: 'bind', credentialRef, accountId, bindingRevision, handler: 'chat' };
}

export const projectGitFolder = 'project-git';
export type AgentManagementOptions = { secrets?: Secrets; git?: ProjectGit; dataRoot?: string; gitRemoteNames?: () => Map<string, string>;
  localEdition?: (vault: string, revision: string) => boolean; importedEdition?: (vault: string, revision: string) => boolean;
  /** Stops unfinished turns and prevents new chat work until the archive or delete finishes. */
  withStoppedAgentWork?: (id: string, finish: () => Promise<void>) => Promise<void>;
  /** Closes the project terminals of the assistant before it is archived or deleted. */
  closeProjectTerminals?: (id: string) => Promise<unknown>;
  /**
   * Plugins (外掛) for the agent-settings checklist (PROPOSAL_APPLICATIONS_AND_PLUGINS D.3), and the refresh after an agent's
   * plugins changed: it re-derives their MCP servers and answers true when only a runtime restart can apply them.
   */
  /** Repositories of enabled Applications with agent tools, for the per-assistant read grants (Knowledge pipeline §6.3). */
  appRepositories?: () => { plugin: string; app: string; id: string; title: string }[];
  plugins?: { choices(): { id: string; name: string; state: string; summary: { skills: number; mcp: number; commands: number; agents: number } }[];
    changed(names: readonly string[]): Promise<boolean> } };

export function agentManagement(root: string, store: WebStore, runtime: Runtime, telegram: ReturnType<typeof startTelegram>,
  external: ExternalDelegations, options: AgentManagementOptions = {}) {
  const projects = store.assistantProjects!;
  const projectsDataRoot = options.dataRoot ?? root;
  const gitFolder = join(root, projectGitFolder);
  const repositories = new ProjectRepositories(options.git ?? new ProjectGit(gitFolder),
    options.secrets ?? dpapiStorage(gitFolder, 'credentials'));
  projects.git = repositories.git;

  function projectSelection(value: unknown, pathForMissing?: Parameters<typeof parseProjectFolder>[1]) {
    const project = parseProjectFolder(value, pathForMissing);
    if (project && [project.defaultBranch, project.clone?.url].some(value => value && runtime.redact(value) !== value)) {
      throw new HttpError(400, 'assistant-credentials');
    }
    return project;
  }

  function projectsRoot() { return { path: store.projectsRoot() ?? defaultProjectsRoot() }; }

  function saveProjectsRoot(input: Input) {
    if (Object.keys(input).length !== 1 || typeof input.path !== 'string' || runtime.redact(input.path) !== input.path) {
      throw new HttpError(400, 'projects-root-invalid');
    }
    store.saveProjectsRoot(projectRootDirectory(input.path, projectsDataRoot, false).path);
    return projectsRoot();
  }

  function projectLocale(value: unknown): ProjectLocale {
    if (value !== 'en' && value !== 'zh-TW') throw invalid();
    return value;
  }

  function projectName(value: unknown) {
    if (value === undefined) return '';
    if (typeof value !== 'string' || value.length > 80 || !value.isWellFormed()) throw invalid();
    if (runtime.redact(value) !== value) throw new HttpError(400, 'assistant-credentials');
    return value.trim();
  }

  function previewProjectFolder(input: Input) {
    const { locale, name, assistantName, repositoryUrl, ...extra } = input;
    if (Object.keys(extra).length) throw invalid();
    const url = repositoryUrl === undefined ? undefined : projectRepoUrl(repositoryUrl);
    if (repositoryUrl !== undefined && !url) throw new HttpError(400, 'project-git-url-invalid');
    if (url && runtime.redact(url) !== url) throw new HttpError(400, 'assistant-credentials');
    const { path } = automaticProjectPath(projectsDataRoot, store.projectsRoot(), projectLocale(locale),
      projectName(name), projectName(assistantName), url);
    return { path };
  }

  function prepareProject(value: unknown, creation: unknown, assistantName = '') {
    if (creation === undefined) return { project: projectSelection(value) };
    if (!creation || typeof creation !== 'object' || Array.isArray(creation)) throw invalid();
    const { locale: requestedLocale, name: requestedName, expectedPath, ...extra } = creation as Input;
    if (Object.keys(extra).length || expectedPath !== undefined && (typeof expectedPath !== 'string' || expectedPath.length > 1024)) throw invalid();
    const locale = projectLocale(requestedLocale);
    const name = projectName(requestedName);
    const configuredRoot = store.projectsRoot();
    let automatic: ReturnType<typeof automaticProjectPath> | undefined;
    const project = projectSelection(value, clone => {
      automatic = automaticProjectPath(projectsDataRoot, configuredRoot, locale, name, assistantName, clone?.url);
      if (automatic.path !== expectedPath) throw new HttpError(409, 'project-path-changed');
      return automatic.path;
    });
    if (!project) throw invalid();
    return { project, automatic, name, locale };
  }

  function reserveProjectFolder(automatic: ReturnType<typeof automaticProjectPath> | undefined, undo: (() => void)[]) {
    if (!automatic) return;
    const { path, root: directory } = automatic;
    if (!directory.exists) projectRootDirectory(directory.path, projectsDataRoot, true, true);
    try { mkdirSync(path); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new HttpError(409, 'project-path-changed');
      throw new HttpError(400, 'projects-root-invalid');
    }
    const created = lstatSync(path, { bigint: true });
    undo.push(() => {
      const current = lstatSync(path, { bigint: true, throwIfNoEntry: false });
      if (current?.ino === created.ino && current.dev === created.dev && current.birthtimeNs === created.birthtimeNs) rmdirSync(path);
    });
  }

  /** Clones before the settings transaction. The caller rolls back the clone if saving fails. */
  async function cloneProject(agent: string, project: ProjectSelection | null | undefined, undo: (() => void)[]) {
    if (!project?.clone) return;
    if (!await projectHost(project.hostId ?? 'local')?.reachable()) throw new HttpError(409, 'project-host-unavailable');
    const folder = projects.validateDirectory(project.path).path;
    const { record, rollback } = await repositories.clone(agent, folder, project.clone, project.defaultBranch ?? null);
    undo.push(rollback);
    return record;
  }

  function releaseCredential(agent: string) {
    try { repositories.release(agent, Boolean(projects.location(agent)?.credential_ref)); }
    catch { /* A leftover protected credential is unreadable without this Windows account and is replaced on the next clone. */ }
  }

  function compensate(undo: (() => void)[]) {
    let failed = false;
    for (const operation of undo.reverse()) {
      try { operation(); } catch { failed = true; }
    }
    if (failed) throw new HttpError(500, 'project-folder-permissions');
  }

  function choices() {
    const selection = store.modelSelection(runtime.builtInAliases, runtime.alias);
    const models = selection.ids;
    const names = options.gitRemoteNames?.();
    const vaults = (runtime.knowledge?.overview() ?? []).map(({ id, title, revision }) =>
      ({ id, title: runtime.redact(title), revision, gitRemote: names?.get(id), ...(options.localEdition?.(id, revision) && { localEdition: true }),
        ...(options.importedEdition?.(id, revision) && { importedEdition: true }) }));
    // A plugin's servers come with the plugin's checkbox, not as their own grant (C.2).
    const definitions = store.customMcpServers().filter(server => !server.plugin);
    const tools = definitions.map(({ createdAt: _createdAt, updatedAt: _updatedAt, ...server }) => ({
      id: server.id, name: runtime.redact(server.name),
      paused: assistantMcpPaused(server), enabled: server.enabled,
      projects: server.appliesToProjects, pending: !runtime.customMcp?.some((applied) => canonical(applied) === canonical(server)),
    }));
    const externalModels = (Object.keys(helpers) as Provider[]).map((provider) => {
      const { enabled, revision } = store.external.settings(provider);
      const status = external.status(provider);
      return { provider, name: helpers[provider].name, enabled, revision, status, models: external.models(provider),
        available: enabled && helperReady(status),
        // How this Claude Code gets an agent's plugins (phase 4): natively with --plugin-dir, or as text when it is older or
        // its help does not list --plugin-dir; the same decision a turn makes (claudePluginStatusMode).
        ...(provider === 'claude_code' && { pluginMode: claudePluginStatusMode(status) }),
        // How this Codex gets an agent's plugin agent templates (phase 5): as Codex agent roles, or as Skills when it is older
        // than codexAgentRoleMinimum; the same decision a turn makes (codexAgentMode).
        ...(provider === 'codex_cli' && { pluginMode: codexAgentMode(status.version) }) };
    });
    const library = store.capabilityLibrary();
    const workflowStore = store.workflowStore();
    const skills = library.list([]).skills.map(({ name, revision }) => ({ id: name, name, revision }));
    const workflows = library.workflows().flatMap(({ id, title }) => {
      const workflow = library.workflow(id);
      return workflow && workflowStore.approved(workflow) ? [{ id, name: title ?? id }] : [];
    });
    const plugins = options.plugins?.choices() ?? [];
    const appRepos = (options.appRepositories?.() ?? []).map(({ plugin, app, id, title }) =>
      ({ key: `${plugin}/${id}`, plugin, app: runtime.redact(app), id, title: runtime.redact(title) }));
    const revision = sha256(JSON.stringify([selection, skills, workflows, appRepos.map(({ key }) => key), plugins.map(({ id, state }) => [id, state]), externalModels.map(({ provider, revision }) => [provider, revision]),
      vaults.map(({ id, revision }) => [id, revision]),
      definitions.map(({ id, updatedAt }) => [id, updatedAt]), store.agents().map(({ id, revision }) => [id, revision])]));
    const modelNotes = store.modelNotes(models);
    return { revision, models, ...(Object.keys(modelNotes).length ? { modelNotes } : {}),
      externalModels, appliedModels: runtime.aliases, vaults, appRepos, tools, skills, workflows, plugins, hosts: projectHostChoices() };
  }

  function validate(settings: AgentSettings, available: ReturnType<typeof choices>, id?: string) {
    if (isProvider(settings.modelSource) && settings.modelSource !== (id && store.agentModelSource(id)) &&
        !available.externalModels.some(({ provider, enabled }) => provider === settings.modelSource && enabled)) {
      throw new HttpError(409, 'external-disabled');
    }
    if (settings.defaultModel != null && !available.models.includes(settings.defaultModel)) {
      throw new HttpError(400, 'unapproved-model');
    }
    if (settings.helperModel) {
      const provider = settings.modelSource ?? (id && store.agentModelSource(id));
      const configured = id && isProvider(provider) && store.assistantHelperModel(id, provider);
      if (!isProvider(provider) || provider !== settings.helperModel.provider ||
          JSON.stringify(settings.helperModel) !== JSON.stringify(configured) && !supportsHelperModel(settings.helperModel, external.models(provider))) {
        throw new HttpError(400, 'unapproved-model');
      }
    }
    if (settings.knowledgeReads?.some((read) => !available.vaults.some(({ id }) => id === read))) {
      throw new HttpError(400, 'agent-knowledge-invalid');
    }
    // A grant the assistant already holds may be kept while its Application is disabled; new grants need a listed repository.
    if (settings.appReads) {
      const prior = id ? store.agentBindings(id).appReads : [];
      if (settings.appReads.some(key => !available.appRepos.some(repo => repo.key === key) && !prior.includes(key))) throw invalid();
    }
    for (const field of ['skills', 'workflows', 'plugins'] as const) {
      if (settings[field]?.some((id) => !available[field].some((item) => item.id === id))) throw invalid();
    }
    if (settings.workflows && (settings.workflows.length > 200 || new Set(settings.workflows).size !== settings.workflows.length)) throw invalid();
    if (settings.mcpGrants) {
      const prior = id ? store.agentBindings(id).mcpGrants : [];
      const eligible = (tool: typeof available.tools[number]) => tool.enabled && !tool.paused &&
        (id === 'main' ? tool.projects.length > 0 : tool.projects.includes('default'));
      if (settings.mcpGrants.some((grant) => !available.tools.some((tool) => tool.id === grant && (eligible(tool) || prior.includes(grant))))) {
        throw new HttpError(400, 'agent-mcp-invalid');
      }
    }
  }

  function projectAgents() {
    const accounts = telegram.channels().filter(({ state }) => state === 'enabled');
    return store.agents().map(({ instructions, ...agent }) => {
      const webStatus = store.agentStatus(agent.id);
      const channelStatus = telegram.agentStatus(agent.id);
      return { ...agent, name: runtime.redact(agent.name), introduction: runtime.redact(agent.introduction),
        instructions: runtime.redact(instructions),
        status: agent.state === 'archived' ? 'disabled' : [webStatus, channelStatus].includes('busy') ? 'busy' :
          [webStatus, channelStatus].includes('queued') ? 'queued' : 'available',
        workspaces: store.agentWorkspaces(agent.id), ...store.agentBindings(agent.id), projectFolder: projects.view(agent.id),
        channels: accounts.filter(({ agentId }) => agentId === agent.id).map(({ accountId, botName }) => ({ accountId, botName })),
      };
    });
  }

  /** Folders whose bindings left no project orchestrator (several read-only assistants, no writer): told once on the rail. */
  function projectsWithoutOrchestrator() {
    return store.projectsWithoutOrchestrator().map(({ path, assistants }) => ({ path, assistants: assistants.map((name) => runtime.redact(name)) }));
  }

  function list() { return { agents: projectAgents(), projectsWithoutOrchestrator: projectsWithoutOrchestrator(), ...choices() }; }

  function detail(id: string) {
    const entries = projectAgents();
    const agent = entries.find((entry) => entry.id === id);
    if (!agent) throw new HttpError(404, 'agent-not-found');
    const current = id === 'main' && projects.get(id);
    const projectHandoverTargets = current ? entries.filter(({ builtin, role, state, projectFolder }) =>
      !builtin && role === 'specialist' && state === 'active' &&
      (!projectFolder || projectFolder.path === current.path && projectFolder.classification === current.classification))
      .map(({ id, name, revision }) => ({ id, name, revision })) : [];
    return { agent, projectHandoverTargets, ...choices() };
  }

  function activeAgent(id: string, revision: number) {
    const agent = store.agents().find(entry => entry.id === id);
    if (!agent) throw new HttpError(404, 'agent-not-found');
    if (agent.revision !== revision) throw stale();
    if (agent.state !== 'active') throw new HttpError(409, 'agent-inactive');
    return agent;
  }

  async function create(input: Input, browser: string) {
    if (typeof input.revision !== 'string' || Object.keys(input).some((field) => ![...fields, 'revision', 'channel', 'projectFolder', 'projectCreation'].includes(field))) {
      throw invalid();
    }
    const settings = parseSettings(input, runtime.redact, input.projectCreation === undefined);
    const undo: (() => void)[] = [];
    const id = 'agent-' + randomUUID();
    const channel = input.channel === undefined ? undefined : bindInput(input.channel);
    const parent = join(root, 'agents');
    const folder = join(parent, id);
    const created: string[] = [];
    if (input.revision !== choices().revision) throw stale();
    const { project, automatic, name, locale } = prepareProject(input.projectFolder ?? null, input.projectCreation, settings.name);
    if (project && locale && !settings.name) {
      const generated = defaultProjectAssistant(locale, name, project.path, store.agents().map(entry => entry.name), project.clone?.url);
      settings.name = parseSettings({ name: generated }, runtime.redact, true).name;
    }
    try {
      reserveProjectFolder(automatic, undo);
      const cloned = await cloneProject(id, project, undo);
      const checkSettings = () => {
        const available = choices();
        if (input.revision !== available.revision) throw stale();
        validate(settings, available);
      };
      const commit = async (seal?: () => void) => {
        const prepare = store.agentCreation(id, settings, () => {
          checkSettings();
          checkDirectory(parent);
          for (const path of [folder, ...['sessions', 'model-work', 'artifacts'].map((name) => join(folder, name))]) {
            mkdirSync(path);
            created.push(path);
            checkDirectory(path);
          }
        }, seal);
        if (channel) {
          if (channel.accountId && !telegram.channels().some(({ accountId, verified, state }) =>
            accountId === channel.accountId && verified && state === 'disabled')) throw new HttpError(409, 'channel-binding-stale');
          await telegram.configureChannel({ ...channel, agentId: id, confirmed: true }, browser, prepare);
        } else store.createAgent(prepare);
      };
      if (project) {
        checkSettings();
        await projects.configure(id, project, commit, cloned, runtime.redact);
      } else await commit();
    } catch (error) {
      if (!store.defaultWorkspace(id)) for (const path of created.reverse()) {
        try { rmdirSync(path); } catch { /* Only remove empty directories created by this request. */ }
      }
      compensate(undo);
      throw error;
    }
    const restartRequired = settings.plugins?.length ? await pluginsChanged(settings.plugins) : false;
    return { ...detail(id), ...(restartRequired && { restartRequired }) };
  }

  /** Re-derives the plugin servers after an agent's plugins changed; true when only a runtime restart applies them. */
  async function pluginsChanged(names: readonly string[]) {
    if (!names.length || !options.plugins) return false;
    try { return await options.plugins.changed(names); }
    catch { return true; }
  }

  async function update(id: string, input: Input) {
    const { revision, action, ...changes } = input;
    if (typeof revision !== 'number' || !Number.isSafeInteger(revision)) throw invalid();
    const keys = Object.keys(changes);
    const undo: (() => void)[] = [];
    let changedPlugins: string[] = [];
    try {
      if (action === 'project-handover') {
        const { target, targetRevision } = changes;
        if (id !== 'main' || keys.length !== 2 || typeof target !== 'string' || typeof targetRevision !== 'number' ||
            !Number.isSafeInteger(targetRevision)) throw invalid();
        activeAgent(id, revision);
        const recipient = store.agents().find(agent => agent.id === target);
        if (!recipient || recipient.builtin || recipient.role !== 'specialist' || recipient.state !== 'active') throw invalid();
        if (recipient.revision !== targetRevision) throw stale();
        const checkIdle = () => {
          for (const agent of [id, target]) {
            if (store.agentStatus(agent) !== 'available' || telegram.agentStatus(agent) !== 'available') {
              throw new HttpError(409, 'agent-busy');
            }
          }
        };
        checkIdle();
        await projects.handover(target, targetRevision, seal => {
          checkIdle();
          store.updateAgent(id, revision, {}, 'available', false, seal);
        });
      } else if (action === 'edit') {
        if (!keys.length || keys.some((field) => !['projectFolder', 'projectCreation', ...fields].includes(field))) throw invalid();
        const settings = parseSettings(changes, runtime.redact, id !== 'main' && 'name' in changes);
        const current = activeAgent(id, revision);
        validate(settings, choices(), id);
        if (changes.projectCreation !== undefined && (changes.projectFolder === undefined || id === 'main' || projects.get(id))) throw invalid();
        const prepared = changes.projectFolder === undefined ? undefined : prepareProject(changes.projectFolder, changes.projectCreation, current.name);
        const project = prepared?.project;
        reserveProjectFolder(prepared?.automatic, undo);
        const cloned = await cloneProject(id, project, undo);
        activeAgent(id, revision);
        const before = settings.plugins ? store.agentBindings(id).plugins : [];
        const commit = (seal?: () => void) => store.updateAgent(id, revision, settings, telegram.agentStatus(id), false, seal);
        if (project === undefined) commit();
        else await projects.configure(id, project, commit, cloned, runtime.redact);
        if (settings.plugins) {
          const after = new Set(settings.plugins);
          changedPlugins = [...before.filter(name => !after.has(name)), ...settings.plugins.filter(name => !before.includes(name))];
        }
      } else if (action === 'delete' || action === 'archive') {
        if (keys.length) throw invalid();
        const current = activeAgent(id, revision);
        if (current.builtin) throw new HttpError(409, 'agent-builtin');
        // Archiving keeps a bound bot, so refuse before stopping anything; deleting unbinds it.
        if (action === 'archive' && telegram.channels().some(({ agentId, state }) => agentId === id && state === 'enabled')) {
          throw new HttpError(409, 'agent-channel-bound');
        }
        // Its plugins' servers may have no active agent left (C.2): they are derived again below.
        changedPlugins = store.agentBindings(id).plugins;
        await projects.withAgentRemoval(id, async detach => {
          // Stop the assistant's own turns and terminals after reserving the binding.
          const finish = async () => {
            await options.closeProjectTerminals?.(id);
            // Archiving keeps the project binding and its access. Deleting an assistant detaches its folder.
            if (action === 'archive') store.updateAgent(id, revision, null, telegram.agentStatus(id), false);
            else telegram.archiveAgent(id, revision, telegram.agentStatus(id), detach);
          };
          if (options.withStoppedAgentWork) await options.withStoppedAgentWork(id, finish);
          else await finish();
        });
      } else {
        if (keys.length) throw invalid();
        if (action !== 'restore') throw invalid();
        store.restoreAgent(id, revision);
        // A restored agent gets its plugins back, and with them their servers, as when its plugins are edited.
        changedPlugins = store.agentBindings(id).plugins;
      }
    } catch (error) {
      compensate(undo);
      throw error;
    }
    releaseCredential(id);
    const restartRequired = await pluginsChanged(changedPlugins);
    return { ...detail(id), ...(restartRequired && { restartRequired }) };
  }

  /**
   * One-click built-in assistant (owner request 2026-12-11): installs the template's bundled Skill when the owner removed
   * it, then creates the assistant through the normal create path.
   */
  async function createFromTemplate(input: Input, browser: string) {
    const { template, locale, ...extra } = input;
    if (Object.keys(extra).length || !isAgentTemplate(template) || locale !== 'en' && locale !== 'zh-TW') throw invalid();
    const { skill, source } = agentTemplates[template];
    const library = store.capabilityLibrary();
    if (!library.list([]).skills.some(({ name }) => name === skill)) {
      try { library.install(readSkillFolder(atRepo('apps/adapter/default-skills/' + skill)), source); }
      catch (error) {
        if (!(error instanceof HttpError) || error.detail.code !== 'skill-already-installed') throw error;
      }
      store.capabilitiesChanged();
    }
    return create({ ...agentTemplateSettings(template, locale), revision: choices().revision }, browser);
  }

  return { list, detail, create, createFromTemplate, update, projectsRoot, saveProjectsRoot, previewProjectFolder };
}
