import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { appendFileSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, rmSync } from 'node:fs';
import { createServer, validateHeaderValue } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { buffer } from 'node:stream/consumers';
import type { AddressInfo } from 'node:net';
import { basename, dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { jsonInput, send } from '../../../scripts/phase0/probe-http.ts';
import { testCustomMcp } from '../../launcher/src/custom-mcp-probe.ts';
import { atRepo } from '../../launcher/src/paths.ts';
import { ProjectTerminals } from './http/project-terminal.ts';
import { localHostId, localProjectHost, projectHost } from './runs/project-host.ts';
import { projectPanelGit } from './runs/project-panel-git.ts';
import { openBrowser } from '../../launcher/src/browser.ts';
import type { Runtime } from '../../launcher/src/runtime.ts';
import { goldFixture } from '../../../tests/fixtures/knowledge/gold.ts';
import { benchmarkQuestions } from '../../../packages/knowledge/src/benchmark.ts';
import { knowledgeIntroduction } from '../../../packages/knowledge/src/introduction.ts';
import { canonical, identifier, sha256 } from '../../../packages/knowledge/src/snapshot.ts';
import { parseAsk } from '../../../packages/knowledge/src/ask.ts';
import { call } from './opencode/client.ts';
import { knowledgeMcpName, knowledgeToolName } from './opencode/knowledge-mcp.ts';
import { brokerMcpName } from './opencode/permissions.ts';
import { searchToolName } from './opencode/web-tools.ts';
import { activeWebSearch, failedSearchFallback, publicSearchProvider, runWebSearch, searxngSearch, webSearchFailure } from './opencode/web-search.ts';
import { McpOAuth } from './opencode/mcp-oauth.ts';
import { probeOAuthMcp, remoteMcpProbeError } from './opencode/remote-mcp-broker.ts';
import { historyLimitFields, parseHistoryLimits } from './opencode/turn-limits.ts';
import { budgetFields, DelegationError, delegationPresets, isDelegationPreset, parseDelegationBudgets } from './runs/delegation-ledger.ts';
import { DelegationService } from './runs/delegation.ts';
import { ExternalDelegations, type ExternalWorkerOptions } from './runs/external-delegations.ts';
import { canInstallHelper } from './runs/external-install.ts';
import { helperDoctorReason, helperDoctorState, helperReady } from './runs/external-cli.ts';
import { LoginExchange } from './runs/external-login.ts';
import { ExternalSources } from './runs/external-sources.ts';
import { externalProvider, helpers, isProvider, type Provider } from './runs/external-ledger.ts';
import { helperModelId, modelSelectionInput, supportsHelperModel } from './runs/helper-models.ts';
import { loadHelp } from './help/index.ts';
import { cleanHelperHelpDirectories } from './help/helper-directories.ts';
import { cleanGeminiRunPolicies } from './runs/external-gemini-policy.ts';
import type { HelpBundle } from './help/format.ts';
import { helpGatewayProbe, helpStatus } from './help/status.ts';
import { OepHelp } from './help/tools.ts';
import { externalError, externalWorkspaceInput, folderChoices, hashInput, helperAuth, helperAuthPrompt, helperSettings, identifiers, invalidExternal,
  labelInput, snapshotInput, sourceInput } from './http/external-helpers.ts';
import { gatewayCredentialNames, maxSelectedModels, savedRemoteGatewayNames } from './opencode/gateway.ts';
import { parseAvatar } from './http/avatar.ts';
import { LocalAuth, header } from './http/auth.ts';
import { ChatService, knowledgeEditionLabel, publicSession } from './http/chat.ts';
import type { SecretDestinations, Turn } from './http/chat.ts';
import { reviewAction, uploadReviewSource } from './http/review.ts';
import { HttpError, WebMessageError } from './http/errors.ts';
import { codeForFallback, webMessage } from './http/messages.ts';
import { WebEvents } from './http/events.ts';
import { attachLocalFiles, download, reportClientUpload, sendDownload, upload, uploadFailure, type UploadDiagnosis } from './http/files.ts';
import { contactsCsv, contactsVCard } from './runs/business-card-export.ts';
import { browserURL, readExternalPreview, sendDocumentPreview } from './http/document-preview.ts';
import { projectPreviewTarget, projectPreviewURL, streamProjectPreview } from './http/project-preview.ts';
import { invalidMemory, projectMemoryLimits } from './runs/project-memory-format.ts';
import { projectDocumentNames, validDocumentRoot, type ProjectDocumentName } from './runs/project-document-paths.ts';
import { googlePreview, officePreviewRoute, officeView, probeGoogleSharing, sendOfficePreviewFile, type GoogleProbe } from './http/office-preview.ts';
import { OfficePreviews, officePreviewKind, type OfficePreviewOptions } from './runs/office-preview.ts';
import { previewLimits } from './runs/project-preview.ts';
import { pdfAssetType, pdfPackage } from './http/pdf-assets.ts';
import { convertWorkbook, isAttachmentImage, maxUpload, uploadExtensions, uploadType, uuid } from './runs/attachments.ts';
import { workbookMime } from './runs/web-workbook.ts';
import { previewFeatures, projects, WebStore } from './runs/web-store.ts';
import { AgentTaskRunner } from './runs/agent-task.ts';
import { ScheduledTasks } from './runs/scheduled-tasks.ts';
import { gatewaySetup, prepareLocalGateway } from './http/gateway-setup.ts';
import { gatewayBuiltinSetupFile, gatewayBuiltinStage, gatewayBuiltinStatusFile, gatewayHandoffStage, gatewayHandoffStatusFile,
  gatewayRemoteSetupFile } from '../../../packages/contracts/src/gateway-handoff.ts';
import { BuiltinGateway, useBuiltinGateway } from './llm-gateway/control.ts';
import { gatewayWatchSchedule } from './llm-gateway/watch.ts';
import { installBuiltinGateway } from './llm-gateway/install.ts';
import { runtimeAvailable } from './llm-gateway/runtime.ts';
import { findBuiltinGateway, findGateway, gatewayHomes, isBuiltinHandoff,
  writeDetectedHandoff } from './llm-gateway/detect.ts';
import type { GatewayHomes } from './llm-gateway/detect.ts';
import { transcribeVoice, voiceSettingsInput, voiceStatus } from './http/voice.ts';
import { assistantMcpPaused, customMcpTool, oauthMcpTool, oauthSettings, pinCustomRemoteMcp, validateCustomRemoteMcp, validateCustomStdioMcp } from './runs/custom-mcp.ts';
import type { CustomMcp } from './runs/custom-mcp.ts';
import { configuredCustomMcpCredentials, deleteCustomMcpCredentials, readCustomMcpCredentials, saveCustomMcpCredential } from './runs/custom-mcp-credentials.ts';
import { reservedSkillNames } from './runs/capability-library.ts';
import { LiveCompanyConnectors, loadChipsetMap, type CompanyConnectors } from './runs/company-connectors.ts';
import { CompanyReleaseFiles } from './runs/company-release-files.ts';
import { CompanyOffice } from './runs/company-office.ts';
import { CompanyWorkflowService } from './runs/company-workflow-service.ts';
import { SalesOrdersService } from './runs/company-sales-orders.ts';
import type { CredentialEnvironment } from './runs/custom-mcp-credentials.ts';
import { foldersOverlap, validateProjectFolder } from './runs/project-folders.ts';
import { GitReferences, gitReferenceKey, parseGitReference } from './runs/git-references.ts';
import { isHttpsRepo, ProjectGit, projectCredential } from './runs/project-repository.ts';
import { checkJobHelper, jobHelperStatus, removeLegacyJobHelper } from './runs/windows-job-helper.ts';
import { publicReference } from './runs/local-references.ts';
import { pickLocalReference, type ReferencePicker } from './runs/reference-picker.ts';
import { canonicalWorkspaceDirectory, checkDirectory, openWorkspaceFile } from './runs/workspace.ts';
import { startTelegram } from './telegram/service.ts';
import { intakeReason } from './bi/service.ts';
import type { TelegramEnvironment } from './telegram/accounts.ts';
import { Dispatcher } from './runs/dispatcher.ts';
import type { Candidate } from '../../../packages/knowledge/src/ingest.ts';
import { legacyWorkspace, prepareBiWorkspace } from './runs/agent-ledger.ts';
import { agentManagement, projectGitFolder } from './http/agents.ts';
import { dpapiStorage } from './opencode/mcp-oauth-storage.ts';
import { capabilityManagement } from './http/capabilities.ts';
import { capabilityFiles, capabilityFilesRoute } from './http/capability-files.ts';
import { pythonEnvironmentRoutes } from './http/python-envs.ts';
import { Builder } from './runs/builder/builder.ts';
import { installedSalesScript } from './runs/builder/sales-template.ts';
import { buildPhrases } from './runs/builder/build-phrases.ts';
import { BuildStore } from './runs/builder/build-store.ts';
import { PythonEnvironments } from './runs/python-env.ts';
import { PythonSandbox } from './runs/python-sandbox.ts';
import { OfficeCapabilities } from './runs/office-capabilities.ts';
import { OutlookMail, type OutlookDriver } from './runs/outlook-mail.ts';
import { ComOutlookDriver, outlookAttachmentText } from './runs/outlook-com.ts';
import { TeamsWeb, type TeamsDriver } from './runs/teams-web.ts';
import { knowledgeExport, type PortableContext } from './http/knowledge-portable.ts';
import { grantKnowledgeUse, publishReviewEdition, reviewBuilder, reviewExport, withLocalEdition } from './http/knowledge-local.ts';
import { LocalKnowledgeEditions } from './knowledge-local.ts';
import { AttachmentStore, attachmentStoreFile } from './knowledge-attachments/store.ts';
import type { ImageTransport } from './knowledge-attachments/images.ts';
import { editionAttachmentTargets } from './knowledge-attachments/targets.ts';
import { WorkflowService } from './runs/workflow-service.ts';
import { WorkflowAuthoring } from './runs/workflow-authoring.ts';
import { sharePlatformManagement } from './http/share-platform.ts';
import type { ShareTiming } from './share-platform/uploads.ts';
import { knowledgeGitManagement } from './http/knowledge-git.ts';
import { credentialManager, kbSourcesPlugin, KnowledgeSources, reportSourceFailure, sourceFailure, sourceVaultPrefix } from './knowledge-sources/service.ts';
import { ServiceConnection, stateFile } from './knowledge-service/connection.ts';
import { ServiceRepositories } from './knowledge-service/repos.ts';
import { DocumentExtraction } from './bi/document-extraction.ts';
import { parseCardMarkdown } from './bi/card-markdown.ts';
import { receiveBiDocument } from './http/bi-documents.ts';
import { applicationRoute, applicationsRoute, serveApplicationUi, servePlugins, upload as pluginUpload } from './plugins/http.ts';
import { serveAgentPlugins } from './agent-plugins/http.ts';
import { armBodyDeadline } from './http/body-deadline.ts';
import { biPlugin, knowledgeInboxStatus, PluginRuntime } from './plugins/runtime.ts';
import { AppRepositories } from './plugins/repositories.ts';
import { JobOutputs } from './plugins/job-staging.ts';
import { IntakeDispatcher } from './plugins/intake.ts';
import { PluginEvents } from './plugins/events.ts';
import { PluginKnowledge } from './plugins/knowledge.ts';
import { bindAgentTaskDispatch } from './plugins/dispatch-agent-task.ts';
import { recoverPythonJobs } from './plugins/python.ts';
import { Attention, attentionScope } from './runs/attention.ts';
import { monitorMcpTrust, sameStdioCommand } from './runs/mcp-trust.ts';
import type { CustomStdioMcp } from './runs/custom-mcp.ts';
import { connectorDefinition, connectorIds, connectorOf, connectorPresets, connectorView, isConnectorId,
  type ConnectorEndpoint, type ConnectorId } from './runs/connectors.ts';
import { connectorConfigFile, readConnectorSettings } from './runs/connector-settings.ts';
import { loadProductDocs } from './runs/product-docs.ts';
import { Doctor, doctorArea, doctorAreas } from './runs/doctor.ts';
import { IssueReports, issueReportConfigFile, localIdentity, localNames, readIssueReportConfig, windowsIssueCredentials,
  type IssueReportCredentials } from './runs/issue-report.ts';
import type { GitHubEndpoints } from './runs/issue-report-github.ts';
import { diagnosticsSummary } from './runs/issue-report-redaction.ts';
import { editionDomains } from '../../../packages/knowledge/src/portable.ts';
import { maintenanceReaders, plainPath } from './runs/doctor-maintenance.ts';
import { webLedgerVersion } from './runs/ledger.ts';
import { isBusyInputMode } from './runs/turn-routing.ts';
import { defaultTurnConcurrency } from './opencode/model-seat.ts';
import { ChatProposals, ProposalFault, SecretRetry, type ProposalPlan } from './runs/chat-proposals.ts';
import { ProjectSecrets, secretValue, useProjectSecrets, windowsSecretStore, type SecretDestination, type SecretStore } from './runs/secret-entry.ts';
import { fetchProposalFile, proposalPlan, withProposalArtifact } from './http/chat-proposal-plans.ts';
import { assetKey } from './share-platform/catalog.ts';
import { objectRecord } from './opencode/tool-transport.ts';
import { setUsablePathRoots } from './runs/local-path-redaction.ts';
import { appSdkLocation } from './app-sdk.ts';
import { CardCommands, cardCommandArgs } from './runs/card-commands.ts';
import { refusedPowerShellScript, refusedTerminalCommand, type TerminalCommand } from './opencode/terminal-tools.ts';

const assets = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/voice.js', ['src/voice.js', 'text/javascript; charset=utf-8']],
  ['/commands.js', ['src/commands.js', 'text/javascript; charset=utf-8']],
  ['/message-operations.js', ['src/message-operations.js', 'text/javascript; charset=utf-8']],
  ['/transcript-navigation.js', ['src/transcript-navigation.js', 'text/javascript; charset=utf-8']],
  ['/running-bar.js', ['src/running-bar.js', 'text/javascript; charset=utf-8']],
  ['/app.js', ['src/app.js', 'text/javascript; charset=utf-8']],
  ['/product-docs.js', ['src/product-docs.js', 'text/javascript; charset=utf-8']],
  ['/doctor.js', ['src/doctor.js', 'text/javascript; charset=utf-8']],
  ['/issue-report.js', ['src/issue-report.js', 'text/javascript; charset=utf-8']],
  ['/chat-proposals.js', ['src/chat-proposals.js', 'text/javascript; charset=utf-8']],
  ['/secret-entry.js', ['src/secret-entry.js', 'text/javascript; charset=utf-8']],
  ['/document-preview.html', ['document-preview.html', 'text/html; charset=utf-8']],
  ['/document-preview.js', ['src/document-preview.js', 'text/javascript; charset=utf-8']],
  ['/browser-handoff.js', ['src/browser-handoff.js', 'text/javascript; charset=utf-8']],
  ['/scheduled-tasks.js', ['src/scheduled-tasks.js', 'text/javascript; charset=utf-8']],
  ['/document-preview-page.js', ['src/document-preview-page.js', 'text/javascript; charset=utf-8']],
  ['/pdf-preview.js', ['src/pdf-preview.js', 'text/javascript; charset=utf-8']],
  ['/office-preview.js', ['src/office-preview.js', 'text/javascript; charset=utf-8']],
  ['/google-embed.js', ['src/google-embed.js', 'text/javascript; charset=utf-8']],
  ['/local-paths.js', ['src/local-paths.js', 'text/javascript; charset=utf-8']],
  ['/plugins.js', ['src/plugins.js', 'text/javascript; charset=utf-8']],
  ['/app-frame.js', ['src/app-frame.js', 'text/javascript; charset=utf-8']],
  ['/app-bridge-host.js', ['src/app-bridge-host.js', 'text/javascript; charset=utf-8']],
  ['/app-confirm.js', ['src/app-confirm.js', 'text/javascript; charset=utf-8']],
  ['/attention.js', ['src/attention.js', 'text/javascript; charset=utf-8']],
  ['/capabilities.js', ['src/capabilities.js', 'text/javascript; charset=utf-8']],
  ['/host-grants.js', ['src/host-grants.js', 'text/javascript; charset=utf-8']],
  ['/builder-review.js', ['src/builder-review.js', 'text/javascript; charset=utf-8']],
  ['/build-plan.js', ['src/build-plan.js', 'text/javascript; charset=utf-8']],
  ['/chat-workflow.js', ['src/chat-workflow.js', 'text/javascript; charset=utf-8']],
  ['/tabs.js', ['src/tabs.js', 'text/javascript; charset=utf-8']],
  ['/capability-cards.js', ['src/capability-cards.js', 'text/javascript; charset=utf-8']],
  ['/skill-details.js', ['src/skill-details.js', 'text/javascript; charset=utf-8']],
  ['/workflow-form.js', ['src/workflow-form.js', 'text/javascript; charset=utf-8']],
  ['/workflow-grants.js', ['src/workflow-grants.js', 'text/javascript; charset=utf-8']],
  ['/share-platform.js', ['src/share-platform.js', 'text/javascript; charset=utf-8']],
  ['/mcp-consent.js', ['src/mcp-consent.js', 'text/javascript; charset=utf-8']],
  ['/capability-files.js', ['src/capability-files.js', 'text/javascript; charset=utf-8']],
  ['/agents.js', ['src/agents.js', 'text/javascript; charset=utf-8']],
  ['/project-explorer.js', ['src/project-explorer.js', 'text/javascript; charset=utf-8']],
  ['/project-panel.js', ['src/project-panel.js', 'text/javascript; charset=utf-8']],
  ['/project-diff.js', ['src/project-diff.js', 'text/javascript; charset=utf-8']],
  ['/project-highlight.js', ['vendor/project-highlight.js', 'text/javascript; charset=utf-8']],
  ['/project-terminal.js', ['src/project-terminal.js', 'text/javascript; charset=utf-8']],
  ['/composer-splitter.js', ['src/composer-splitter.js', 'text/javascript; charset=utf-8']],
  ['/command-block.js', ['src/command-block.js', 'text/javascript; charset=utf-8']],
  ['/code-card.js', ['src/code-card.js', 'text/javascript; charset=utf-8']],
  ['/chat-media.js', ['src/chat-media.js', 'text/javascript; charset=utf-8']],
  ['/tool-names.js', ['src/tool-names.js', 'text/javascript; charset=utf-8']],
  ['/external-turns.js', ['src/external-turns.js', 'text/javascript; charset=utf-8']],
  ['/routed-messages.js', ['src/routed-messages.js', 'text/javascript; charset=utf-8']],
  ['/turn-submit.js', ['src/turn-submit.js', 'text/javascript; charset=utf-8']],
  ['/shell-command.js', ['src/shell-command.js', 'text/javascript; charset=utf-8']],
  ['/terminal-emulator.js', ['vendor/terminal-emulator.js', 'text/javascript; charset=utf-8']],
  ['/terminal-emulator.css', ['vendor/terminal-emulator.css', 'text/css; charset=utf-8']],
  ['/provider-logos.js', ['src/provider-logos.js', 'text/javascript; charset=utf-8']],
  ['/project-dialog.js', ['src/project-dialog.js', 'text/javascript; charset=utf-8']],
  ['/channels.js', ['src/channels.js', 'text/javascript; charset=utf-8']],
  ['/telegram-setup.js', ['src/telegram-setup.js', 'text/javascript; charset=utf-8']],
  ['/delegations.js', ['src/delegations.js', 'text/javascript; charset=utf-8']],
  ['/external-helpers.js', ['src/external-helpers.js', 'text/javascript; charset=utf-8']],
  ['/mcp-settings.js', ['src/mcp-settings.js', 'text/javascript; charset=utf-8']],
  ['/mcp-grants.js', ['src/mcp-grants.js', 'text/javascript; charset=utf-8']],
  ['/connectors.js', ['src/connectors.js', 'text/javascript; charset=utf-8']],
  ['/mcp-config.js', ['src/mcp-config.js', 'text/javascript; charset=utf-8']],
  ['/packages/mcp/header-policy.js', ['../../packages/mcp/header-policy.js', 'text/javascript; charset=utf-8']],
  ['/api.js', ['src/api.js', 'text/javascript; charset=utf-8']],
  ['/agent-plugins.js', ['src/agent-plugins.js', 'text/javascript; charset=utf-8']],
  ['/gateway-setup.js', ['src/gateway-setup.js', 'text/javascript; charset=utf-8']],
  ['/model-picker.js', ['src/model-picker.js', 'text/javascript; charset=utf-8']],
  ['/llm-gateway.js', ['src/llm-gateway.js', 'text/javascript; charset=utf-8']],
  ['/review.js', ['src/review.js', 'text/javascript; charset=utf-8']],
  ['/card-review.js', ['src/card-review.js', 'text/javascript; charset=utf-8']],
  ['/bi-review-markdown.js', ['src/bi-review-markdown.js', 'text/javascript; charset=utf-8']],
  ['/bi-markdown-editor.js', ['src/bi-markdown-editor.js', 'text/javascript; charset=utf-8']],
  ['/conversion-markers.js', ['src/conversion-markers.js', 'text/javascript; charset=utf-8']],
  ['/bi-source-passage.js', ['src/bi-source-passage.js', 'text/javascript; charset=utf-8']],
  ['/markdown.js', ['src/markdown.js', 'text/javascript; charset=utf-8']],
  ['/knowledge-quality.js', ['src/knowledge-quality.js', 'text/javascript; charset=utf-8']],
  ['/knowledge-browser.js', ['src/knowledge-browser.js', 'text/javascript; charset=utf-8']],
  ['/knowledge-attachment.js', ['src/knowledge-attachment.js', 'text/javascript; charset=utf-8']],
  ['/knowledge.js', ['src/knowledge.js', 'text/javascript; charset=utf-8']],
  ['/knowledge-sources.js', ['src/knowledge-sources.js', 'text/javascript; charset=utf-8']],
  ['/knowledge-export.js', ['src/knowledge-export.js', 'text/javascript; charset=utf-8']],
  ['/knowledge-git.js', ['src/knowledge-git.js', 'text/javascript; charset=utf-8']],
  ['/bi-documents.js', ['src/bi-documents.js', 'text/javascript; charset=utf-8']],
  ['/bi-convert.js', ['src/bi-convert.js', 'text/javascript; charset=utf-8']],
  ['/bi-builder.js', ['src/bi-builder.js', 'text/javascript; charset=utf-8']],
  ['/bi-publication.js', ['src/bi-publication.js', 'text/javascript; charset=utf-8']],
  ['/bi-candidate.js', ['src/bi-candidate.js', 'text/javascript; charset=utf-8']],
  ['/bi-candidate-discard.js', ['src/bi-candidate-discard.js', 'text/javascript; charset=utf-8']],
  ['/bi-candidate-counts.js', ['src/bi-candidate-counts.js', 'text/javascript; charset=utf-8']],
  ['/bi-benchmark-review.js', ['src/bi-benchmark-review.js', 'text/javascript; charset=utf-8']],
  ['/bi-inspection.js', ['src/bi-inspection.js', 'text/javascript; charset=utf-8']],
  ['/jobs.js', ['src/jobs.js', 'text/javascript; charset=utf-8']],
  ['/i18n.js', ['src/i18n.js', 'text/javascript; charset=utf-8']],
  ['/i18n/en.js', ['src/i18n/en.js', 'text/javascript; charset=utf-8']],
  ['/i18n/zh-TW.js', ['src/i18n/zh-TW.js', 'text/javascript; charset=utf-8']],
  ['/style.css', ['src/style.css', 'text/css; charset=utf-8']],
]);
const proposalMessages = new Map([
  ['request_expired', 'proposal.request_expired'],
  ['consent_required', 'proposal.consent_required'],
  ['unsupported_source', 'proposal.unsupported_source'],
  ['source_gone', 'proposal.source_gone'],
  ['item_too_large', 'proposal.item_too_large'],
  ['target_changed', 'proposal.target_changed'],
  ['source_trust_failed', 'proposal.source_trust_failed'],
  ['source_offline', 'proposal.source_offline'],
  ['outcome_unknown', 'proposal.outcome_unknown'],
] as const);

const agents = ['inspector', 'workbook'] as const;

async function body(request: IncomingMessage, limit = 128 * 1024) {
  if (header(request, 'content-type').split(';')[0].trim() !== 'application/json' ||
      header(request, 'content-encoding')) throw new HttpError(415, 'json-required');
  if (!/^\d{1,6}$/.test(header(request, 'content-length')) || Number(header(request, 'content-length')) > limit) {
    throw new HttpError(413, 'json-too-large');
  }
  try {
    const value = await jsonInput<unknown>(request, limit);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch { /* Respond with a fixed error and omit untrusted details. */ }
  throw new HttpError(400, 'invalid-json');
}

function parseTurn(input: Record<string, unknown>): Turn {
  const { id, text, attachments, workbook, replyTo, externalConfirmation, projectFiles, route, grantPath, denyPath, pathAccess, pathRunId,
    grantCommand, denyCommand } = input;
  if (Object.keys(input).some((key) => !['id', 'text', 'attachments', 'workbook', 'replyTo', 'externalConfirmation', 'projectFiles', 'route',
    'grantPath', 'denyPath', 'pathAccess', 'pathRunId', 'grantCommand', 'denyCommand'].includes(key)) ||
      // The owner's answer to a command card names the turn that asked (owner decision 2026-12-16).
      (grantCommand !== undefined && (typeof grantCommand !== 'string' || !uuid.test(grantCommand))) ||
      (denyCommand !== undefined && (typeof denyCommand !== 'string' || !uuid.test(denyCommand) || grantCommand !== undefined)) ||
      // Which outside-path card the answer is for; only with grantPath or denyPath.
      (pathAccess !== undefined && ((pathAccess !== 'read' && pathAccess !== 'write') || (grantPath === undefined && denyPath === undefined))) ||
      (pathRunId !== undefined && (typeof pathRunId !== 'string' || !uuid.test(pathRunId) || (grantPath === undefined && denyPath === undefined))) ||
      (grantPath !== undefined && (typeof grantPath !== 'string' || !grantPath || grantPath.length > 1024)) ||
      (denyPath !== undefined && (typeof denyPath !== 'string' || !denyPath || denyPath.length > 1024 || grantPath !== undefined)) ||
      // Older clients may still send auto, which uses the saved busy-input mode.
      (route !== undefined && route !== 'auto' && !isBusyInputMode(route)) ||
      (projectFiles !== undefined && (!Array.isArray(projectFiles) || projectFiles.length > 30 ||
        !projectFiles.every((file) => typeof file === 'string' && file.length > 0 && file.length <= 240) ||
        new Set(projectFiles.map((file: string) => file.toLowerCase())).size !== projectFiles.length)) ||
      (externalConfirmation !== undefined && !hashInput(externalConfirmation)) ||
      (replyTo !== undefined && (typeof replyTo !== 'string' || !replyTo || replyTo.length > 128)) || typeof id !== 'string' || !uuid.test(id) ||
      typeof text !== 'string' || !text.trim() || text.length > 16_000 ||
      !Array.isArray(attachments) || attachments.length > 10 || new Set(attachments).size !== attachments.length ||
      !attachments.every((item) => typeof item === 'string' && uuid.test(item)) || (workbook !== undefined && typeof workbook !== 'boolean')) {
    throw new HttpError(400, 'invalid-message');
  }
  return { id, text, attachments, workbook: workbook ?? false, ...(replyTo === undefined ? {} : { replyTo }),
    ...(typeof externalConfirmation === 'string' && { externalConfirmation }), ...(Array.isArray(projectFiles) && projectFiles.length && { projectFiles }),
    ...(isBusyInputMode(route) && { route }), ...(typeof grantPath === 'string' && { grantPath }),
    ...(typeof denyPath === 'string' && { denyPath }), ...((pathAccess === 'read' || pathAccess === 'write') && { pathAccess }),
    ...(typeof pathRunId === 'string' && { pathRunId }), ...(typeof grantCommand === 'string' && { grantCommand }),
    ...(typeof denyCommand === 'string' && { denyCommand }) };
}

function secureHeaders(response: ServerResponse, styleNonce?: string) {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('X-Frame-Options', 'DENY');
  response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  response.setHeader('Content-Security-Policy', [
    "default-src 'none'", "script-src 'self'", "style-src 'self'" + (styleNonce ? ` 'nonce-${styleNonce}'` : ''), "connect-src 'self'",
    // Google's own embed pages for Slides, Docs, Sheets and Drive links (apps/web/src/google-embed.js).
    "img-src 'self' blob:" + (styleNonce ? ' data:' : ''), "worker-src 'self'", "frame-src 'self' about: https://docs.google.com https://drive.google.com",
    "object-src 'none'", "frame-ancestors 'none'", "base-uri 'none'", "form-action 'none'",
  ].join('; '));
}

/** How long the workbench listener keeps an idle connection open (see workbenchListener). */
export const workbenchKeepAliveMs = 10 * 60_000;

/** How long a request body may take to arrive, except on a route that lifts it (see http/body-deadline.ts). */
export const workbenchBodyTimeoutMs = 30_000;
/**
 * The listener-wide limit on receiving a whole request, which a lifted route is still held to: one hour, so a 512 MiB
 * agent plugin upload may arrive at about 150 KB/s.
 */
export const workbenchRequestCeilingMs = 60 * 60_000;

export function workbenchListener(options: { bodyTimeoutMs?: number } = {}) {
  const bodyTimeoutMs = options.bodyTimeoutMs ?? workbenchBodyTimeoutMs;
  const listener: { handle?: (request: IncomingMessage, response: ServerResponse) => void;
    server: ReturnType<typeof createServer>; auth?: LocalAuth } = {
    // Node closes an idle keep-alive connection after 5 s by default (6 s with its own margin). A client that sends its
    // next request at that moment gets a connection reset instead of an answer: measured here, 5 of 12 requests spaced
    // 6 s apart. Chromium sends such a request again by itself; a script, an agent or another HTTP client does not, and
    // its message is lost. Ten minutes is longer than any client keeps an idle connection (Chromium: five), so the
    // client closes first and the two never cross. The listener is on loopback and has few connections.
    server: createServer({ requestTimeout: workbenchRequestCeilingMs, headersTimeout: 10_000, keepAliveTimeout: workbenchKeepAliveMs }, (request, response) => {
      armBodyDeadline(request, response, bodyTimeoutMs);
      if (listener.handle) listener.handle(request, response);
      else response.writeHead(503, { 'Cache-Control': 'no-store' }).end();
    }),
  };
  return listener;
}

export async function startAdapter(dataRoot: string, runtime: Runtime, requestStop: () => void, telegramEnabled = false,
  requestRestart?: (keepPairing: boolean) => void, channelEnvironment?: TelegramEnvironment, externalOptions?: ExternalWorkerOptions,
  mcpCredentials?: CredentialEnvironment, referencePicker?: ReferencePicker,
  pluginOptions?: { dataRoot?: string; version?: string; fetchBiPage?: ConstructorParameters<typeof DocumentExtraction>[3];
    biScheduleClock?: () => number; agentScheduleClock?: () => number; gatewayCredentials?: CredentialEnvironment; gatewayCurrent?: { url?: string; key?: string };
    fetchGateway?: typeof fetch; gatewayDetect?: { handoffPath: string; homes: GatewayHomes }; openPreviewBrowser?: typeof openBrowser; companyConnectors?: CompanyConnectors;
    projectGit?: ProjectGit; attachmentGit?: Pick<ProjectGit, 'output'>; projectSecretStore?: SecretStore;
    pluginCredentials?: CredentialEnvironment['readCredentials']; pluginNetwork?: NonNullable<ConstructorParameters<typeof PluginRuntime>[7]>['request'];
    knowledgeSourceCredentials?: ConstructorParameters<typeof KnowledgeSources>[3];
    attachmentImages?: ImageTransport;
    builtinGateway?: BuiltinGateway | null; listener?: ReturnType<typeof workbenchListener>;
    /** Tests only: an Outlook driver with a synthetic mailbox, the clock and time zone of the Outlook tools. */
    outlook?: { driver: OutlookDriver; now?: () => number; timeZone?: string };
    /** Tests only: a Teams driver (the Edge driver on the fake Teams page, or a fake), the clock and time zone of the Teams tools. */
    teams?: { driver: TeamsDriver; now?: () => number; timeZone?: string };
    startupTiming?: (phase: string, started: number) => void;
    /** Tests only: how often OEP tries to read the gateway's model list while it uses the built-in stand-in. */
    catalogRefreshMs?: number;
    /** Tests only: Office rendering stand-ins and the Google sharing check without network. */
    officePreview?: OfficePreviewOptions; googleProbe?: GoogleProbe; help?: HelpBundle;
    /** Tests only: the Git program for plugin (外掛) Git sources, and whether the daily update check starts. */
    agentPluginGit?: string; agentPluginDailyChecks?: boolean;
    /** Tests only: the Git program of Application repositories (null: Git missing), and the Explorer opener. */
    appRepositoryGit?: string | null; openAppFolder?: (path: string) => Promise<void>;
    /** Tests only: a shorter worker start timer, to show that staging does not count against it. */
    pluginStartTimeoutMs?: number;
    /** Tests only: shorter Marketplace upload and download retry and polling intervals (contract v2 §4.8). */
    shareTiming?: ShareTiming;
    /** Tests only: 「回報問題」 against a local GitHub stub with an in-memory sign-in and a synthetic client ID. */
    issueReport?: { endpoints: GitHubEndpoints; credentials: IssueReportCredentials; clientId: string };
    /** Tests only: 能力 → 連接器 against synthetic HTTPS services, and a synthetic GitHub OAuth App client ID. */
    connectors?: { endpoints?: Partial<Record<ConnectorId, ConnectorEndpoint>>; githubClientId?: string } }) {
  const root = canonicalWorkspaceDirectory(dataRoot);
  cleanHelperHelpDirectories(root);
  cleanGeminiRunPolicies(root);
  const officePreviews = new OfficePreviews(root, pluginOptions?.officePreview);
  const cardCommands = new CardCommands();
  const pluginRoot = pluginOptions?.dataRoot ? canonicalWorkspaceDirectory(pluginOptions.dataRoot) : root;
  for (const project of projects) {
    const projectRoot = project.id === 'default' ? root : join(root, project.id);
    mkdirSync(projectRoot, { recursive: true });
    checkDirectory(projectRoot);
    for (const name of ['sessions', 'model-work', 'artifacts']) {
      const folder = join(projectRoot, name);
      mkdirSync(folder, { recursive: true });
      checkDirectory(folder);
    }
  }
  prepareBiWorkspace(root);
  const store = new WebStore(join(root, 'web.sqlite'));
  // Paths inside the conversation's own project folders and the bundled Application SDK stay usable in text that
  // conversation's assistant receives (1.0.56 field report). Another project's folders are not usable there.
  const appSdk = appSdkLocation().root;
  setUsablePathRoots(session => [...store.conversationFolders(session), appSdk]);
  let testingSearch = false;
  try {
    store.assistantProjects!.recover();
    // Folder permissions left by a project removed before a restart or a failed release are released again.
    store.assistantProjects!.releaseLater();
    store.capabilityLibrary().seed();
  }
  catch (error) { store.close(); throw error; }
  const gateway = pluginOptions?.gatewayCredentials
    ? gatewaySetup(store, pluginOptions.gatewayCredentials, pluginOptions.fetchGateway, pluginOptions.gatewayCurrent) : undefined;
  const handoffNeedsModel = !store.gatewayUsesBuiltin() && store.gatewayHandoffNeedsModel();
  const handoffStage = (() => {
    if (!pluginOptions?.dataRoot) return;
    try { return gatewayHandoffStage(readFileSync(join(pluginOptions.dataRoot, gatewayHandoffStatusFile), 'utf8').trim()); }
    catch { /* There may be no desktop setup record. */ }
  })();
  const remoteSetupFile = pluginOptions?.dataRoot && join(pluginOptions.dataRoot, gatewayRemoteSetupFile);
  const builtinSetupFile = pluginOptions?.dataRoot && join(pluginOptions.dataRoot, gatewayBuiltinSetupFile);
  const builtinSetupPending = () => Boolean(builtinSetupFile && existsSync(builtinSetupFile));
  const finishBuiltinSetup = () => { if (builtinSetupFile) rmSync(builtinSetupFile, { force: true }); };
  let remoteSetup = Boolean(remoteSetupFile && existsSync(remoteSetupFile));
  const setup = !runtime.credentialsConfigured || handoffNeedsModel || remoteSetup ? gateway : undefined;
  const returningBuiltin = () => !remoteSetup && !builtinSetupPending() &&
    store.gatewayUsesBuiltin() && builtinGateway?.installed();
  function finishRemoteSetup() {
    if (!remoteSetup || !remoteSetupFile) return;
    remoteSetup = false;
    rmSync(remoteSetupFile, { force: true });
  }
  let setupSaved = false;
  const enabledPreviews = () => store.previewSettings();
  const agentModels = <T extends { externalModels: unknown[] }>(detail: T) =>
    enabledPreviews().includes('externalAgents') ? detail : { ...detail, externalModels: [] };
  const mcpOAuth = runtime.mcpOAuth ?? new McpOAuth(root, openBrowser, mcpCredentials);
  const plugins = (() => {
    try {
      const release = atRepo('config/release.manifest.json');
      const version = pluginOptions?.version ?? JSON.parse(readFileSync(existsSync(release) ? release : atRepo('package.json'), 'utf8')).version;
      const registry = store.pluginRegistry(pluginRoot, version);
      registry.recover();
      return registry;
    } catch (error) { store.close(); throw error; }
  })();
  const agentPlugins = (() => {
    try {
      const registry = store.agentPluginRegistry(pluginRoot, { git: pluginOptions?.agentPluginGit });
      registry.recover();
      if (pluginOptions?.agentPluginDailyChecks !== false) registry.startDailyChecks();
      return registry;
    } catch (error) { store.close(); throw error; }
  })();
  // What enabled plugins give each agent (phase 3). Sensitive plugin settings use the MCP credential path (C.6).
  const pluginBindings = store.agentPluginBindings(agentPlugins, { projects: projects.map(({ id }) => id),
    reservedSkillNames, fingerprint: (path) => runtime.mcpFingerprint(path),
    credentials: { readCredentials: mcpCredentials?.readCredentials ?? readCustomMcpCredentials,
      writeCredential: (name, value) => value === null ? deleteCustomMcpCredentials([name], mcpCredentials?.writeCredential) :
        saveCustomMcpCredential(name, value, mcpCredentials?.writeCredential) } });
  try { await recoverPythonJobs(pluginRoot); }
  catch (error) { agentPlugins.close(); store.close(); throw error; }
  const dispatcher = new Dispatcher(store.workItems);
  const sessions = new Map(store.sessions().map((session) => [session.id, session]));
  const upstreamIDs = new Map([...sessions.values()].filter((session) => store.sessionOwner(session)?.origin === 'web')
    .map((session) => [session.upstreamID, session.id]));
  const events = new WebEvents(runtime.endpoint, (id) => upstreamIDs.get(id));
  const listener = pluginOptions?.listener ?? workbenchListener();
  const { server } = listener;
  const instance = randomUUID();
  let auth: LocalAuth;
  const delegations = (() => {
    try { return new DelegationService(store, root, dispatcher, (id) => events.notify(id, 'delegation')); }
    catch (error) { void events.close(); store.close(); throw error; }
  })();
  let pluginRuntime: PluginRuntime;
  let telegram: ReturnType<typeof startTelegram>;
  const intake = new IntakeDispatcher(store.pluginIntakes(), plugins, (...args) => pluginRuntime.runIntake(...args), {
    binding: destination => store.telegramAccounts().some(account => account.state === 'enabled' && account.accountId === destination.accountId &&
      account.agentId === destination.agentId && account.bindingRevision === destination.bindingRevision),
    origins: () => telegram.approvedBiOrigins(),
    notify: (destination, receipt) => telegram.notifyIntake(destination, receipt),
  });
  const companyConnectors = pluginOptions?.companyConnectors ?? new CompanyReleaseFiles(pluginRoot,
    new CompanyOffice(pluginRoot, new LiveCompanyConnectors(pluginRoot, mcpCredentials?.readCredentials)));
  const companyWorkflows = new CompanyWorkflowService(companyConnectors, profile => loadChipsetMap(pluginRoot, profile));
  const hostGrants = store.hostGrants([root, pluginRoot]);
  const office = new OfficeCapabilities(hostGrants, pluginRoot);
  const workflows = new WorkflowService(store, root, pluginRoot, runtime, referencePicker, companyWorkflows,
    new SalesOrdersService(pluginRoot), office);
  telegram = (() => {
    try { return startTelegram(root, runtime, telegramEnabled, store, dispatcher, channelEnvironment, delegations, {
      // BI Knowledge or Knowledge-Base runs the knowledge inbox, by the owner of the target (DECISIONS 2026-12-16).
      status: target => pluginRuntime?.inboxStatus(target) ?? knowledgeInboxStatus(plugins.list()),
      owner: target => pluginRuntime?.inboxOwner(target) ?? biPlugin,
      named: target => pluginRuntime?.inboxNamedOwner(target),
      available: target => Boolean(pluginRuntime?.scheduledAvailable(target)),
      run: (input, target, review, provenance, signal, options) => pluginRuntime.runScheduled(input, target, review, provenance, signal, options),
      conversionWarnings: review => pluginRuntime.scheduledConversionWarnings(review),
    }, pluginOptions?.biScheduleClock, workflows, () => auth?.workbenchURL(), events, intake); }
    catch (error) { void events.close(); store.close(); throw error; }
  })();
  const workflowAuthoring = new WorkflowAuthoring(store.capabilityLibrary(), pluginOptions?.dataRoot ?? root, runtime);
  const productDocs = loadProductDocs(atRepo());
  const doctor = new Doctor();
  const proposalsAudit = join(root, 'chat-proposals.jsonl');
  const proposals: ChatProposals = new ChatProposals((action, source, context, signal) => {
    const session = sessions.get(context.conversation);
    if (!session || store.sessionOwner(session)?.agentID !== 'main') throw new ProposalFault('owner_ui_required');
    const references = chat.references;
    return proposalPlan(action, source, {
      async folder(id) {
        const selected = references?.get(session.id, id);
        if (!references || !selected?.directory || Date.now() - selected.createdAt > 15 * 60_000) throw new ProposalFault('local_reference_required');
        if (!await references.isCurrentFolder(session.id, selected, signal)) throw new ProposalFault('source_gone');
        return { path: selected.path, current: () => references.isCurrentFolder(session.id, selected, AbortSignal.timeout(5000)) };
      },
      async file(id) {
        const original = store.attachment(session.id, id);
        if (original) {
          const read = () => chat.attachments.read(session.id, chat.workspace(session), id, false);
          const { name, data, sha256 } = read();
          return { name, bytes: data, current: async () => read().sha256 === sha256 };
        }
        const selected = references?.get(session.id, id);
        if (!selected || selected.directory || !references || Date.now() - selected.createdAt > 15 * 60_000) {
          throw new ProposalFault('local_reference_required');
        }
        const { bytes, hash } = await references.readSelectedFile(selected, signal);
        return { name: selected.name, bytes, current: async () => references.get(session.id, id)?.revision === selected.revision &&
          (await references.readSelectedFile(selected, AbortSignal.timeout(5000))).hash === hash };
      },
      projectPath: (name, repositoryUrl) => management.previewProjectFolder({ locale: 'zh-TW', name,
        ...(repositoryUrl && { repositoryUrl }) }).path,
      market: selection => {
        const binding = sharePlatform.cachedBinding();
        const item = sharePlatform.cachedCatalog().items.find(entry => assetKey(entry.asset) === assetKey(selection.asset!) &&
          (entry.kind === action || action === 'knowledge' && entry.kind === 'bi_dataset'));
        if (binding && item) return { binding, item };
      },
    });
  }, id => events.notify(id), entry => appendFileSync(proposalsAudit, JSON.stringify(entry) + '\n'));
  if (existsSync(proposalsAudit)) {
    try {
      plainPath(proposalsAudit);
      const descriptor = openSync(proposalsAudit, 'r');
      try {
        const size = fstatSync(descriptor).size;
        const tail = Buffer.alloc(Math.min(size, 256 * 1024));
        const read = readSync(descriptor, tail, 0, tail.length, size - tail.length);
        proposals.recover(tail.subarray(0, read).toString('utf8').split('\n'));
      } finally { closeSync(descriptor); }
    } catch { /* Independent domain receipts remain available when the proposal audit cannot be read. */ }
  }
  const chat: ChatService = new ChatService(store, runtime, root, join(runtime.root, 'web-turns.jsonl'), (id) => events.notify(id), store, dispatcher,
    delegations, referencePicker, workflows, productDocs, doctor, proposals);
  runtime.modelSeat?.setCapacity(store.turnConcurrency());
  // A message forked into a new conversation of the same assistant appears in the session list at once.
  chat.onSessionCreated((session) => {
    sessions.set(session.id, session);
    upstreamIDs.set(session.upstreamID, session.id);
  });
  // Capability builder (B0): per-project sandbox Python and builder tools. Submissions are ChatProposals cards.
  const pythonEnvironments = new PythonEnvironments(pluginRoot);
  const pythonSandbox = new PythonSandbox(pluginRoot, pythonEnvironments);
  const builder = new Builder({ store: new BuildStore(pluginRoot), library: () => store.capabilityLibrary(),
    workflowStore: () => store.workflowStore(), workflows, sandbox: pythonSandbox, proposals, plugins,
    environment: owner => pythonEnvironments.ensure(owner.agent, owner.project).id,
    workflowsEnabled: () => enabledPreviews().includes('workflows'), redact: runtime.redact,
    salesScript: () => installedSalesScript(pluginRoot), phrases: () => buildPhrases(pluginRoot) });
  chat.useBuilder({ builder, sandbox: pythonSandbox, environments: pythonEnvironments });
  chat.useOffice(office);
  // The owner's Outlook mail and calendar through classic desktop Outlook (DECISIONS 2026-12-10).
  // One instance serves desktop chat and the owner's Telegram chats (DECISIONS 2026-12-11): the Telegram chat service is a
  // separate ChatService, and its saved drafts, search lists and continuations stay apart by conversation, origin and caller.
  const outlookMail = new OutlookMail(pluginOptions?.outlook?.driver ?? new ComOutlookDriver(pluginRoot), pluginRoot, {
    now: pluginOptions?.outlook?.now, timeZone: pluginOptions?.outlook?.timeZone, modes: () => store.outlookSettings(),
    extract: outlookAttachmentText(runtime.knowledge, () => runtime.alias) });
  chat.useOutlook(outlookMail);
  telegram.useOutlook(outlookMail);
  // The owner's Teams through Teams on the web, read-only (DECISIONS 2026-12-11). Same callers as the Outlook read tools,
  // one instance for desktop chat and Telegram. Meeting times come from the Outlook calendar under Outlook's own switch.
  const teamsDriver = pluginOptions?.teams?.driver ?? runtime.teamsDriver;
  const teamsWeb = teamsDriver && new TeamsWeb(teamsDriver, { now: pluginOptions?.teams?.now, timeZone: pluginOptions?.teams?.timeZone,
    modes: () => store.teamsSettings(),
    meetings: async (range, turn, signal) => {
      const answer = await outlookMail.invoke('calendar', { from: range.from, to: range.to, limit: 100 },
        { origin: turn.origin, ownerText: () => '', conversation: turn.conversation, caller: turn.caller }, signal);
      if (answer.isError || !Array.isArray(answer.events)) return undefined;
      return (answer.events as Record<string, unknown>[]).map(event => ({ subject: String(event.subject ?? ''), start: String(event.start ?? ''),
        end: String(event.end ?? ''), ...(typeof event.organizer === 'string' && { organizer: event.organizer }),
        ...(typeof event.location === 'string' && { location: event.location }) }));
    } });
  if (teamsWeb) {
    chat.useTeams(teamsWeb);
    telegram.useTeams(teamsWeb);
  }
  // The 業務訪談 bot saves confirmed records to Sales 筆記 through the photo notes' knowledge-card path (owner request 2026-12-11).
  const saveSalesInterview = (input: Parameters<typeof workflows.saveKnowledgeCard>[0]) => workflows.saveKnowledgeCard(input);
  chat.useSalesNotes(saveSalesInterview);
  telegram.useSalesNotes(saveSalesInterview);
  // Secure secret entry: project secrets live in Windows Credential Manager (tests inject a fake store). Every value that
  // passes through OEP joins the runtime redaction markers at once.
  const markSecret = (value: string) => runtime.addRedactionMarker?.(value);
  const projectEnvSecrets = new ProjectSecrets(pluginOptions?.projectSecretStore ?? windowsSecretStore, markSecret);
  useProjectSecrets(projectEnvSecrets);
  const secretProject = (projectId: string) => {
    const agent = store.agents().find(({ id, state }) => id === projectId && state === 'active');
    return agent && store.assistantProjects?.get(projectId) ? agent : undefined;
  };
  chat.useSecrets((destination, agentID): ReturnType<SecretDestinations> => {
    if (destination.kind === 'mcp') {
      const server = store.customMcpServers().find(({ id }) => id === destination.serverId);
      const field = server?.environment.find(({ name }) => name === destination.field);
      return server && field ? { sourceType: 'mcp-credential', destination: { kind: 'mcp', server: server.name, field: field.name } }
        : { code: 'unknown_destination' };
    }
    if (destination.kind === 'gateway-key') {
      return gateway && !store.gatewayUsesBuiltin() ? { sourceType: 'gateway-key', destination: { kind: 'gateway-key' } }
        : { code: 'unknown_destination' };
    }
    // A project assistant may only ask for its own project's secrets; Main may ask for any project.
    const project = (agentID === 'main' || agentID === destination.projectId) && secretProject(destination.projectId);
    return project ? { sourceType: 'project-env', destination: { kind: 'project-env', project: project.name, name: destination.name } }
      : { code: 'unknown_destination' };
  });
  const pythonApi = pythonEnvironmentRoutes(pythonEnvironments, pythonSandbox);
  const agentTasks = new AgentTaskRunner(store, runtime, chat, workflows, session => {
    sessions.set(session.id, session);
    upstreamIDs.set(session.upstreamID, session.id);
  });
  const mailbox = new PluginEvents(store.pluginEvents(), plugins,
    bindAgentTaskDispatch(agentTasks, workflows), runtime.redact);
  const scheduled = new ScheduledTasks(store, dispatcher, agentTasks, chat, workflows, () => runtime.alias, runtime.redact,
    pluginOptions?.agentScheduleClock);
  const uploadAudit = join(runtime.root, 'web-uploads.jsonl');
  // The latest failed upload's fixed classes, for Doctor's settings area (no path, file name or error text).
  let lastUpload: (UploadDiagnosis & { at: number }) | undefined;
  const uploadDiagnostics = (agentID: string) => ({ scope: agentID === 'main' ? 'main' as const : 'assistant' as const,
    report: (diagnosis: UploadDiagnosis) => { lastUpload = { ...diagnosis, at: Date.now() }; } });
  const knowledgeStore = runtime.knowledge?.reviewStore;
  const localEditions = new LocalKnowledgeEditions(root);
  const localEdition = (vault: string, revision: string) => localEditions.isLocal(vault, revision);
  // Editions only this OEP has: 「在這台 OEP 使用」 and imported offline files. Answers and citations label them 「本機・未發布」.
  const editionKind = (vault: string, revision: string) => localEdition(vault, revision) ? 'local' as const :
    knowledgeStore?.isOfflineEdition(vault, revision) ? 'imported' as const : undefined;
  const knowledgeReaders = (vault: string) => store.knowledgeReaders(vault);
  chat.useKnowledgeEditions(editionKind);
  telegram.useKnowledgeEditions?.(editionKind);
  const pluginKnowledge = knowledgeStore && new PluginKnowledge(knowledgeStore, localEdition, runtime.redact);
  const announceEdition = (vault: string, revision: string) => {
    try { mailbox.activateEdition(() => pluginKnowledge?.activation(vault, revision)); }
    catch { console.error('OEP could not notify plugins of a knowledge edition activation'); }
  };
  const attention = new Attention(store.attention(), {
    knowledgeReviews: knowledgeStore && (() => (knowledgeStore.reviews() as { id: string; vault: string; status: string;
      publication: unknown; staleSource: unknown; draft: string }[])
      // The same rows the 審核 page lists under 待審核.
      .filter(row => !row.staleSource && (row.status === 'pending' || row.status === 'approved' && !row.publication))
      .map(row => ({ id: row.id, title: (JSON.parse(row.draft) as { vault?: { title?: string } }).vault?.title || row.vault }))),
    businessCards: () => enabledPreviews().includes('workflows') ? store.businessCards().proposals()
      .filter(card => card.status === 'pending').map(card => ({ id: card.id, createdAt: card.created_at })) : [],
    scheduled: () => {
      const tasks = store.scheduledTasks();
      return tasks.history(undefined, true).map(run => ({ id: run.id, name: tasks.get(run.taskId)?.name, state: run.state,
        at: run.startedAt ?? run.dueAt, workflowRunId: run.workflowRunId }));
    },
    workflows: () => workflows.attention(),
    chatProposals: () => proposals.pending().flatMap(proposal => {
      const session = sessions.get(proposal.session);
      const owner = session && store.sessionOwner(session);
      return owner?.origin === 'web' ? [{ ...proposal, assistant: owner.agentID, workspace: owner.workspaceID }] : [];
    }),
    // A helper's path request on a delegation card waits for the owner like an approval (2026-12-09).
    helperRequests: () => store.delegations.pathRequests().flatMap(request => {
      const session = sessions.get(request.sessionId);
      const owner = session && store.sessionOwner(session);
      return owner?.origin === 'web' ? [{ ...request, assistant: owner.agentID, workspace: owner.workspaceID }] : [];
    }),
    // A Gateway assistant's request to read or write outside the project waits for the owner like an approval (2026-12-10).
    agentPathRequests: () => store.outsidePathRequests().flatMap(request => {
      const session = sessions.get(request.sessionId);
      const owner = session && store.sessionOwner(session);
      return owner?.origin === 'web' ? [{ ...request, assistant: owner.agentID, workspace: owner.workspaceID }] : [];
    }),
    // A Gateway assistant's request to run a command past the terminal's scope waits for the owner the same way (2026-12-16).
    agentCommandRequests: () => store.commandRequests().flatMap(request => {
      const session = sessions.get(request.sessionId);
      const owner = session && store.sessionOwner(session);
      return owner?.origin === 'web' ? [{ ...request, assistant: owner.agentID, workspace: owner.workspaceID }] : [];
    }),
    pluginEvents: () => store.pluginEvents().attention(),
    plugins: () => plugins.list().map(({ id, name }) => ({ id, name })),
  });
  const extraction = runtime.knowledge && new DocumentExtraction(join(root, 'bi-documents.sqlite'), runtime.knowledge,
    () => new Set(telegram.approvedBiOrigins()), pluginOptions?.fetchBiPage,
    () => store.executionProfile('bi', 'bi')?.defaultModel ?? undefined, pluginRoot);
  const sourceExtraction = runtime.knowledge && new DocumentExtraction(join(root, 'kb-sources-documents.sqlite'), runtime.knowledge,
    () => new Set(telegram.approvedBiOrigins()), pluginOptions?.fetchBiPage,
    () => store.executionProfile('bi', 'bi')?.defaultModel ?? undefined, pluginRoot, kbSourcesPlugin);
  const attachmentStore = runtime.knowledge && new AttachmentStore(join(root, attachmentStoreFile));
  if (sourceExtraction) {
    sourceExtraction.attachments = attachmentStore;
    sourceExtraction.attachmentImages = pluginOptions?.attachmentImages;
    sourceExtraction.attachmentSecret = (value) => runtime.redact(value) !== value;
  }
  const libraryEdition = (vault: string) => {
    const revision = runtime.knowledge?.reviewStore.snapshot(vault)?.publication.revision;
    return attachmentStore && revision ? attachmentStore.resolve(vault, revision,
      review => runtime.knowledge!.reviewStore.reviewStatus(review)?.publication) : undefined;
  };
  // Only attachments whose card or category the active edition still has: a Dashboard of a deleted category is not offered.
  const libraryAttachments = (vault: string) => {
    const edition = libraryEdition(vault);
    const snapshot = edition && runtime.knowledge!.reviewStore.snapshot(vault);
    if (!snapshot) return [];
    const live = editionAttachmentTargets(snapshot);
    return attachmentStore!.list(vault, edition).filter(({ target }) => live(target));
  };
  const sourceOwns = (vault: string) => vault.startsWith(sourceVaultPrefix) || Boolean(sourceExtraction?.ownsPreviousBuild(vault));
  if (extraction) extraction.otherBuilderOwns = sourceOwns;
  const builderFor = (vault: string) => sourceOwns(vault) ? sourceExtraction : extraction;
  const portableContext: PortableContext = { domains: (vault) => builderFor(vault)?.exportDomains(vault) ?? [],
    benchmarkScore: (vault, revision) => builderFor(vault)?.publishedBenchmarkScore(vault, revision),
    secret: (value) => runtime.redact(value) !== value, localEdition, vaultIdentity: (vault) => knowledgeSources?.binding(vault)?.kbId };
  // Core's knowledge-service connection (design KNOWLEDGE_PIPELINE_APP §3.5), shared by the frozen Knowledge-Base app and the
  // Knowledge app. It adopts the legacy app's saved connection once, on the first start after an upgrade.
  const serviceConnection = new ServiceConnection(join(pluginRoot, 'knowledge-service'),
    pluginOptions?.knowledgeSourceCredentials ?? credentialManager, sourceFailure,
    join(pluginRoot, 'plugin-data', kbSourcesPlugin, 'sources', stateFile));
  const knowledgeSources = knowledgeStore && new KnowledgeSources(pluginRoot, knowledgeStore, portableContext, pluginOptions?.knowledgeSourceCredentials,
    serviceConnection);
  if (knowledgeSources) knowledgeSources.attachments = attachmentStore;
  if (sourceExtraction && knowledgeSources) sourceExtraction.sourceKind = (vault) => knowledgeSources.binding(vault)?.kind;
  let receivingBiDocument = false;
  const externalSources = new ExternalSources(store, chat, root, knowledgeStore);
  const external = new ExternalDelegations(store, dispatcher, externalSources, (id) => events.notify(id, 'delegation'), externalOptions,
    (id, directory, digest) => delegations.exportExternalChanges(id, directory, digest), runtime.redact);
  if (extraction) extraction.conversionAssistant = external.biConversion();
  if (sourceExtraction) sourceExtraction.conversionAssistant = external.biConversion();
  // Generic Application repositories and job outputs (Knowledge pipeline design §6.2).
  const appRepositories = new AppRepositories(pluginRoot, pluginOptions?.appRepositoryGit === undefined ? {} :
    { executable: pluginOptions.appRepositoryGit });
  const jobOutputs = new JobOutputs(pluginRoot);
  jobOutputs.prune();
  // repo.service / repo.serviceList / repo.clone / repo.remote over core's knowledge-service connection (§3.5).
  const serviceRepositories = new ServiceRepositories(serviceConnection, appRepositories, join(pluginRoot, 'knowledge-service'),
    reportSourceFailure, pluginOptions?.appRepositoryGit === undefined ? {} : { executable: pluginOptions.appRepositoryGit ?? '' });
  pluginRuntime = new PluginRuntime(plugins, pluginRoot, runtime.knowledge, (sessionId, source, hash) => {
    const session = sessions.get(sessionId);
    if (!session || store.sessionOwner(session)?.origin !== 'web') throw new HttpError(404, 'plugin-not-installed');
    return externalSources.pluginFile(session, source, hash);
  }, extraction && { extraction, picker: referencePicker ?? pickLocalReference, inbox: telegram.inboxSchedule,
    modelNotes: (aliases) => store.modelNotes(aliases) }, intake, mailbox,
    { knowledge: pluginKnowledge, readCredentials: pluginOptions?.pluginCredentials, request: pluginOptions?.pluginNetwork,
      markSecret, redact: runtime.redact, generate: runtime.appModels?.generate, helpers: external, repositories: appRepositories,
      outputs: jobOutputs, service: serviceRepositories, appGrants: (agent, plugin) => store.appReads().granted(agent, plugin),
      picker: referencePicker ?? pickLocalReference, openFolder: pluginOptions?.openAppFolder ?? localProjectHost.openFolder },
    sourceExtraction && knowledgeSources && { extraction: sourceExtraction, sources: knowledgeSources,
      picker: referencePicker ?? pickLocalReference, inbox: telegram.inboxSchedule, modelNotes: (aliases) => store.modelNotes(aliases) });
  if (pluginOptions?.pluginStartTimeoutMs) pluginRuntime.startTimeoutMs = pluginOptions.pluginStartTimeoutMs;
  mailbox.runWorker = pluginRuntime.runEvent.bind(pluginRuntime);
  const deactivatePlugin = plugins.onDeactivate;
  plugins.onDeactivate = (id) => {
    deactivatePlugin?.(id);
    if (id === kbSourcesPlugin) knowledgeSources?.openLab.pause();
  };
  plugins.onActivate = (id) => {
    intake.activated(id);
    mailbox.kick();
    if (id === kbSourcesPlugin) knowledgeSources?.openLab.start();
    offerApplicationTools();
  };
  // Application agent tools (Knowledge pipeline design §5, §6.3): read-only tool jobs for the repositories an assistant
  // was granted. Gateway turns reach them through the broker; the list follows enabled Applications.
  const appRuntime = pluginRuntime;
  const offerApplicationTools = () => {
    if (!('setApplicationTools' in runtime) || !runtime.setApplicationTools) return;
    runtime.setApplicationTools(appRuntime.agentTools().map(({ tool }) => ({ name: tool.name, description: tool.description,
      inputSchema: tool.inputSchema, validate: () => true })));
  };
  offerApplicationTools();
  const deactivateApplication = plugins.onDeactivate;
  plugins.onDeactivate = (id) => {
    deactivateApplication?.(id);
    offerApplicationTools();
  };
  plugins.onUninstall = (id) => {
    store.appReads().revoke(id);
    jobOutputs.clear(id);
  };
  appRepositories.onDeleted = (plugin, id) => store.appReads().revoke(plugin, id);
  chat.applicationTools = {
    has: name => appRuntime.agentTools().some(tool => tool.name === name),
    names: agent => appRuntime.agentToolsFor(agent).map(({ name }) => name),
    run: (name, args, agent, signal) => appRuntime.runTool(name, args, agent, signal),
  };
  delegations.registerWorker(store, chat, telegram.delegationBi, intake);
  delegations.registerExternal(external);
  const projectGitState = join(root, projectGitFolder);
  const projectGit = pluginOptions?.projectGit ?? new ProjectGit(projectGitState);
  const projectSecrets = dpapiStorage(projectGitState, 'credentials');
  const gitRemoteNames = () => new Map((knowledgeGit?.subscriber.list() ?? []).flatMap(({ vault, url, active }) => {
    if (!vault || !active) return [];
    const path = URL.parse(url)?.protocol === 'https:' ? new URL(url).pathname : url;
    const name = basename(path.replace(/[\\/]+$/, '')).replace(/\.git$/i, '');
    return [[vault, runtime.redact(name)] as const];
  }));
  const management = agentManagement(root, store, runtime, telegram, external, { dataRoot: pluginRoot, git: projectGit, secrets: projectSecrets,
    gitRemoteNames, localEdition, importedEdition: (vault, revision) => editionKind(vault, revision) === 'imported',
    appRepositories: () => pluginRuntime?.grantableRepositories() ?? [],
    withStoppedAgentWork: (id, finish) => chat.withStoppedAgentWork(id, async () => {
      await telegram.stopAgentWork(id);
      await finish();
    }),
    plugins: {
      choices: () => agentPlugins.list().map(plugin => ({ id: plugin.name, name: plugin.displayName ?? plugin.name, state: plugin.state,
        summary: pluginBindings.summary(plugin.name) })),
      changed: async (names) => {
        for (const name of names) pluginBindings.sync(name);
        return !await applyPlugins();
      },
    },
    closeProjectTerminals: async (id) => {
      if (!await store.assistantProjects!.writerJobs.stopProject(id).catch(() => false)) {
        throw new HttpError(409, 'project-writer-stop-unverified');
      }
      await terminals.closeProject(id);
    } });
  if (extraction) extraction.authoringProject = {
    create: async (name, classification, owner, locale) => {
      const { path } = management.previewProjectFolder({ name, assistantName: name, locale });
      const { agent } = await management.create({ name, revision: management.list().revision, replyLocale: locale,
        projectFolder: { mode: 'review', classification }, projectCreation: { name, locale, expectedPath: path } }, owner);
      return { id: agent.id, path: agent.projectFolder!.path };
    },
    path: id => store.agents().some(agent => agent.id === id && agent.state === 'active') ? store.assistantProjects?.get(id)?.path : undefined,
    withWriter: (id, owner, signal, action) => store.assistantProjects!.withWriter(id, owner, signal, action),
  };
  if (sourceExtraction) sourceExtraction.authoringProject = extraction?.authoringProject;
  const terminals = new ProjectTerminals(root);
  // The Job helper is started once now, in the background, so a Python that cannot start here (blocked by antivirus,
  // removed or broken) is in the log before the first command or terminal needs it.
  const helperStarted = performance.now();
  void checkJobHelper().finally(() => pluginOptions?.startupTiming?.('job-helper', helperStarted));
  removeLegacyJobHelper();
  const projectBinding = (id: string) => {
    if (!store.agents().some(agent => agent.id === id && agent.role === 'specialist' && agent.state === 'active')) return;
    return store.assistantProjects?.view(id);
  };
  const terminalBinding = (id: string) => {
    const binding = projectBinding(id);
    if (binding?.hostId === localHostId) return binding;
  };
  const reconcileTerminals = () => terminals.reconcile(terminalBinding, owner => auth.stillPaired(owner));
  const gitReferences = new GitReferences(root, pluginOptions?.attachmentGit ?? projectGit);
  const loginExchanges = new Map<string, { owner: string; relay: LoginExchange }>();
  const capabilities = capabilityManagement(store, runtime.knowledge, referencePicker ?? pickLocalReference, workflows, workflowAuthoring, () => runtime.alias,
    { workflow: id => builder.proofForWorkflow(id), skillRevision: (name, revision) => builder.proofForSkillRevision(name, revision),
      // The run form of a chat-built draft starts with the attachment its trial used (owner decision 2026-12-02).
      trialFiles: id => builder.trialFiles(id)?.files.map(({ parameter, name }) => ({ parameter, name: runtime.redact(name) })) ?? [],
      trialFile: (id, parameter) => {
        const trial = builder.trialFiles(id);
        const file = trial?.files.find(item => item.parameter === parameter);
        const session = trial && sessions.get(trial.session);
        if (!file || !session) return;
        try {
          const read = chat.attachments.read(session.id, chat.workspace(session), file.attachment, false);
          return { name: read.name, data: read.data };
        } catch { return undefined; }
      } });
  const sharePlatform = sharePlatformManagement(root, store, knowledgeStore, portableContext, plugins, agentPlugins, pluginOptions?.shareTiming);
  const offlineFiles = capabilityFiles(store, plugins, () => enabledPreviews().includes('workflows'));
  serviceConnection.useMarketplace(audience => sharePlatform.marketplaceTicket(audience));
  const knowledgeGit = knowledgeStore && knowledgeGitManagement(root, store, knowledgeStore, portableContext, { freezeSubscriptions: true });
  const sessionOwner = (session: Parameters<typeof publicSession>[0], agentID: string, workspaceID: string) => {
    const owner = store.sessionOwner(session);
    return owner?.origin === 'web' && owner.agentID === agentID && owner.workspaceID === workspaceID;
  };
  const active = new Set<Promise<void>>();
  const projectPanelLifetime = new AbortController();
  const projectGitOperations = new Map<string, { assistant: string; csrf: string; id: string; controller: AbortController; entered: boolean }>();
  const approvedAlias = (alias: unknown) => {
    if (typeof alias !== 'string' || !runtime.aliases.includes(alias)) throw new HttpError(400, 'unapproved-model');
    return alias;
  };
  const approvedSelection = (input: unknown, allowUnavailable = false) => {
    const selection = modelSelectionInput(input);
    if (!selection) throw new HttpError(400, 'select-model');
    if (selection.provider === 'gateway') return { provider: 'gateway' as const, model: approvedAlias(selection.model) };
    if (!store.external.settings(selection.provider).enabled) throw new HttpError(409, 'external-disabled');
    if (!allowUnavailable && !supportsHelperModel(selection, external.models(selection.provider))) throw new HttpError(400, 'unapproved-model');
    return selection;
  };
  const modelSelection = () => store.modelSelection(runtime.builtInAliases, runtime.alias);
  const sameModels = (ids: readonly string[]) => ids.length === runtime.aliases.length && ids.every((id) => runtime.aliases.includes(id));
  const gatewayAvailability = (aliases = runtime.aliasHealth()) => {
    const builtin = store.gatewayUsesBuiltin() && !remoteSetup ? builtinGateway?.snapshot() : undefined;
    if (!runtime.credentialsConfigured || builtin && (builtin.state !== 'serving' || builtin.issue || builtin.configStale)) return false;
    return runtime.gatewayReachable ?? (runtime.gatewayObservation?.()?.at === undefined ? undefined : aliases.some(model => model.healthy));
  };
  const modelSettings = () => {
    const selection = modelSelection();
    const choices = store.modelChoices(runtime.builtInAliases);
    const modelNotes = store.modelNotes([...new Set([...choices, ...runtime.aliases])]);
    const aliases = runtime.aliasHealth();
    const reachable = gatewayAvailability(aliases);
    return { defaultAlias: runtime.alias, aliases, credentialsConfigured: runtime.credentialsConfigured,
      ...(reachable !== undefined && { gatewayAvailable: reachable }),
      ...(!runtime.credentialsConfigured && returningBuiltin() && { gatewayConnecting: true }),
      selected: selection.ids, configuredDefaultAlias: selection.defaultAlias, choices,
      ...(Object.keys(modelNotes).length ? { modelNotes } : {}),
      discoveredAt: store.modelCatalog()?.discoveredAt ?? null, maxSelected: maxSelectedModels,
      restartRequired: !sameModels(selection.ids), canRestart: Boolean(requestRestart),
      ...(store.gatewayDefaultNeedsReview() && { gatewayDefaultNeedsReview: true }) };
  };
  const releaseManifest = (() => {
    try { return JSON.parse(readFileSync(atRepo('config/release.manifest.json'), 'utf8')); }
    catch { return undefined; }
  })();
  maintenanceReaders(doctor, pluginRoot, releaseManifest ? dirname(atRepo()) : undefined,
    releaseManifest ? join(homedir(), 'Documents', 'OEP-Backups') : undefined);
  doctor.event('mcp', 'runtime-ready');
  if (runtime.toolTickets) doctor.event('mcp', 'broker-listening');
  // OEP's built-in LLM gateway: managed only in an installed release on Windows, or when a test injects one.
  const builtinGateway = pluginOptions?.builtinGateway !== undefined ? pluginOptions.builtinGateway
    : releaseManifest && process.platform === 'win32' ? new BuiltinGateway() : null;
  const builtinInstallAvailable = Boolean(builtinGateway?.home && releaseManifest && runtimeAvailable(atRepo()));
  let builtinInstalling = false;
  useBuiltinGateway(builtinGateway ?? undefined);
  const builtinSetup = (() => {
    if (!pluginOptions?.dataRoot) return;
    try { return gatewayBuiltinStage(readFileSync(join(pluginOptions.dataRoot, gatewayBuiltinStatusFile), 'utf8').trim()); }
    catch { /* No built-in gateway install record. */ }
  })();
  let builtinRefreshed = 0;
  const builtinValues = () => {
    if (!builtinGateway) return {};
    if (Date.now() - builtinRefreshed > 60_000) {
      builtinRefreshed = Date.now();
      void builtinGateway.status().catch(() => undefined);
    }
    const view = builtinGateway.snapshot();
    return { builtinSetup, ...(view && { builtinState: view.state, builtinOurs: view.ours,
      ...(view.tokenDays !== null && { builtinTokenDays: view.tokenDays }), lanExposed: view.allowLan, firewallRule: view.firewallRule,
      ...(view.refreshError && { builtinRefresh: view.refreshError }) }) };
  };
  doctor.readFrom('gateway', () => {
    const { at, duration } = runtime.gatewayObservation();
    const aliases = runtime.aliasHealth();
    const reachable = gatewayAvailability(aliases);
    const available = reachable === false ? 0 : at === undefined ? undefined : aliases.filter(entry => entry.healthy).length;
    const defaultAvailable = reachable === false ? false : at === undefined ? undefined : aliases.find(entry => entry.alias === runtime.alias)?.healthy;
    return { at: at ?? null, status: !runtime.credentialsConfigured ? 'unavailable' : defaultAvailable === undefined ? 'unknown' : defaultAvailable ? 'ok' : 'degraded',
      reason: !runtime.credentialsConfigured ? 'unconfigured' : defaultAvailable === false ? 'check-failed' : undefined,
      values: { ...builtinValues(), configured: runtime.credentialsConfigured, approved: modelSelection().ids.length, available, defaultAvailable, handoffStage,
        latency: duration === undefined ? undefined : duration < 1000 ? 'under-1s' : duration < 5000 ? '1-5s' : 'over-5s' } };
  });
  doctor.readFrom('search', () => {
    const searxng = runtime.searxng?.status();
    const { order = [] } = publicSearchProvider(activeWebSearch(runtime, store)) ?? {};
    return { values: { source: order[0], fallback: order[1], searxngAvailable: searxng?.available ?? false,
      searxngState: searxng?.state ?? 'unavailable', searxngEnabled: store.searxngFallback() } };
  });
  doctor.readFrom('web-reading', () => {
    const edge = runtime.webEdge;
    const edgeDetected = edge?.available() ?? false;
    const handingOff = Boolean(edge?.handoff());
    const profileBusy = edge?.profileBusy;
    return { status: handingOff || profileBusy ? 'degraded' : edgeDetected ? 'unknown' : 'unavailable',
      reason: handingOff ? 'handoff' : profileBusy ? 'profile-busy' : edgeDetected ? undefined : 'edge-missing',
      values: { edgeDetected, handingOff, profileBusy, running: edge?.running, controlConnected: edge?.controlConnected } };
  });
  doctor.readFrom('settings', () => {
    const previews = enabledPreviews();
    const restartRequired = !sameModels(modelSelection().ids);
    const folders = store.assistantProjects!.folderDiagnostics();
    return { status: restartRequired || folders.failed ? 'degraded' : 'ok', at: folders.at,
      reason: restartRequired ? 'restart-required' : folders.failed ? 'project-folder-failed' : undefined,
      values: { ...folders.values, externalHelpers: previews.includes('externalAgents'), workflows: previews.includes('workflows'),
        selfGrowth: previews.includes('selfGrowth'), knowledgeTools: store.knowledgeSettings().toolbox,
        searxng: store.searxngFallback(), ...store.agentWebSettings('main'),
        schema: webLedgerVersion, restartRequired,
        ...(lastUpload && { uploadCode: lastUpload.code, uploadIssue: lastUpload.issue, uploadStage: lastUpload.stage ?? 'request',
          uploadScope: lastUpload.scope, uploadMinutesAgo: Math.floor((Date.now() - lastUpload.at) / 60_000) }) } };
  });
  const helperProviders = Object.keys(helpers) as Provider[];
  const helperRefs = new Map(helperProviders.map(provider => [provider, doctor.setItem('helpers', provider, () => {
    const status = external.status(provider);
    const active = store.external.settings(provider).enabled;
    return { reason: helperDoctorReason(status, provider), status: helperDoctorState(status, provider),
      values: { provider, preview: enabledPreviews().includes('externalAgents'), active, ...status } };
  })]));
  doctor.readFrom('helpers', () => {
    const enabled = helperProviders.filter(provider => store.external.settings(provider).enabled);
    const ready = enabled.filter(provider => helperReady(external.status(provider))).length;
    return { status: enabled.length ? ready === enabled.length ? 'ok' : 'degraded' : 'unknown',
      values: { total: helperProviders.length, enabled: enabled.length, ready } };
  });
  doctor.readFrom('marketplace', () => {
    const state = sharePlatform.cachedStatus();
    const catalog = sharePlatform.cachedCatalog();
    const health = (value?: string) => ({ 'share-certificate-untrusted': 'trust-required',
      'share-certificate-changed': 'certificate-changed', 'share-offline': 'offline' }[value ?? ''] ?? value);
    const portal = health(state.portal?.health);
    const bridge = health(state.bridge?.health);
    const known = [portal, bridge].find(value => value && ['offline', 'trust-required', 'certificate-changed'].includes(value));
    const reason = known ?? (state.member?.needsSignIn ? 'sign-in-required' : undefined);
    return { status: reason ? 'degraded' : portal === 'online' && bridge === 'online' ? 'ok' : 'unknown', reason,
      at: catalog.refreshed ? Date.parse(catalog.refreshed) : undefined,
      values: { portal, bridge, signedIn: Boolean(state.member && !state.member.needsSignIn),
        enrolled: Boolean(state.device && !state.device.needsEnrollment), mcp: catalog.features.mcp.install,
        plugins: catalog.features.plugin.install, skills: catalog.ready ? catalog.items.some(item => item.kind === 'skill') : undefined,
        workflows: catalog.ready ? catalog.items.some(item => item.kind === 'workflow') : undefined,
        knowledge: catalog.ready ? catalog.items.some(item => item.kind === 'knowledge' || item.kind === 'bi_dataset') : undefined } };
  });
  doctor.readFrom('plugins', () => {
    const list = plugins.list();
    const eventStore = store.pluginEvents();
    const entries = list.map(plugin => ({ box: mailbox.summary(plugin.id), ...eventStore.doctorCounts(plugin.id) }));
    for (const plugin of list) {
      doctor.setItem('plugins', plugin.id, () => {
        const current = plugins.list().find(entry => entry.id === plugin.id);
        if (!current) return;
        const counts = eventStore.doctorCounts(current.id);
        const box = mailbox.summary(current.id);
        const reason = current.status === 'integrity-failed' ? 'integrity' : !current.compatible ? 'compatibility' :
          box?.overCapacity ? 'mailbox-capacity' : counts.failed ? 'events-failed' : undefined;
        return { status: reason ? 'degraded' : 'ok', reason,
          values: { active: current.status === 'enabled', compatible: current.compatible, integrity: current.status,
            pending: box?.toReview, skipped: box?.skipped, ...counts } };
      });
    }
    const incompatible = list.filter(entry => !entry.compatible).length;
    const integrityFailed = list.filter(entry => entry.status === 'integrity-failed').length;
    const overCapacity = entries.filter(({ box }) => box?.overCapacity).length;
    const failed = entries.reduce((total, entry) => total + entry.failed, 0);
    const reason = integrityFailed ? 'integrity' : incompatible ? 'compatibility' : overCapacity ? 'mailbox-capacity' :
      failed ? 'events-failed' : undefined;
    return { status: reason ? 'degraded' : 'ok', reason, values: { total: list.length,
      enabled: list.filter(entry => entry.status === 'enabled').length, incompatible, integrityFailed, overCapacity, failed,
      running: entries.reduce((total, entry) => total + entry.running, 0),
      pending: entries.reduce((total, { box }) => total + (box?.toReview ?? 0), 0),
      skipped: entries.reduce((total, { box }) => total + (box?.skipped ?? 0), 0) } };
  });
  const mcpGranted = () => new Set(store.customMcpWorkspaceGrants().flatMap(workspace => workspace.servers));
  const mcpItem = (id: string) => doctor.setItem('mcp', id, () => {
    const server = store.customMcpServers().find(entry => entry.id === id);
    if (!server) return;
    const connectedItem = runtime.remoteMcp?.status.get(id) === 'connected';
    return { status: connectedItem ? 'ok' : server.enabled ? 'unknown' : 'unavailable',
      values: { transport: server.transport, active: server.enabled, trustedItem: !assistantMcpPaused(server),
        grantedItem: mcpGranted().has(id), connectedItem,
        tools: runtime.remoteMcp?.tools.filter(entry => entry.name.startsWith('oep_custom_' + id + '_')).length } };
  });
  doctor.readFrom('mcp', () => {
    const servers = store.customMcpServers();
    servers.forEach(server => mcpItem(server.id));
    const startup = runtime.startupReadiness.status();
    const connected = servers.filter(server => runtime.remoteMcp?.status.get(server.id) === 'connected').length;
    const enabled = servers.filter(server => server.enabled).length;
    const pending = restartNeededMcp(servers);
    const reason = startup.reason ?? (pending ? 'restart-required' : undefined);
    return { status: reason ? 'degraded' : connected === enabled ? 'ok' : 'unknown', reason,
      values: { ...startup.values, total: servers.length, enabled, connected, appliedVersion: runtime.version,
        trusted: servers.filter(server => !assistantMcpPaused(server)).length,
        granted: mcpGranted().size, restartRequired: pending } };
  });
  doctor.readFrom('versions', () => {
    const oep = releaseManifest?.version ?? productDocs?.release;
    const mismatch = Boolean(oep && productDocs?.release !== oep);
    return { status: mismatch ? 'degraded' : 'ok', reason: mismatch ? 'version-mismatch' : undefined,
      values: { oep, openCode: runtime.version, node: process.versions.node, electron: process.versions.electron,
        docs: productDocs?.release, schema: webLedgerVersion, skills: store.capabilityLibrary().defaultGeneration(),
        channel: releaseManifest?.channel, install: releaseManifest?.variant ?? (releaseManifest ? 'standard' : 'source') } };
  });
  const helpVersion = releaseManifest?.version ?? pluginOptions?.version ?? '0.0.0';
  const helpBundle = releaseManifest ? loadHelp(atRepo(), helpVersion) :
    pluginOptions?.help ?? loadHelp(atRepo('.phase0'), helpVersion, 'public');
  const helpProbe = helpGatewayProbe(builtinGateway);
  const help = new OepHelp(helpBundle, recent => helpStatus({
    doctor, probe: helpProbe, selected: Boolean(builtinGateway && store.gatewayUsesBuiltin() && !remoteSetup),
    configured: runtime.credentialsConfigured, version: helpVersion, jobHelper: jobHelperStatus(),
    modelHealthy: gatewayAvailability() === false ? false : runtime.gatewayObservation().at === undefined
      ? undefined : runtime.aliasHealth().find(row => row.alias === runtime.alias)?.healthy,
    projects: new Set(store.agents().filter(agent => agent.state === 'active')
      .flatMap(({ id }) => store.assistantProjects?.get(id)?.path ?? [])).size,
    recent: [...recent, ...store.recentRunErrors(Date.now() - 24 * 60 * 60_000)],
  }));
  chat.useHelp(help);
  externalOptions?.executor?.useHelp(help);
  // Claude Code and Codex helper turns get the assistant's Application tools through the help bridge (Knowledge pipeline S7).
  externalOptions?.executor?.useApplicationTools(agent => {
    const tools = pluginRuntime.agentToolsFor(agent);
    return { tools: tools.map(({ tool }) => ({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema })),
      run: (name, args, signal) => pluginRuntime.runTool(name, args, agent, signal) };
  });
  // A Claude Code helper turn loads its agent's enabled plugins (PROPOSAL_APPLICATIONS_AND_PLUGINS C.4, phase 4).
  externalOptions?.executor?.usePlugins({ helperPlugins: agent => pluginBindings.helperPlugins(agent),
    readSecrets: names => pluginBindings.readSecrets(names), expand: (agent, text) => pluginBindings.expand(agent, text) });
  const doctorReports = new Map<string, { owner: string; expires: number; report: ReturnType<Doctor['report']> }>();
  // 「回報問題」 (DECISIONS 2026-12-10): GitHub issues on the public OEP repository, as the person's own GitHub account.
  const issueConfig = readIssueReportConfig(atRepo(issueReportConfigFile));
  const issueReports = new IssueReports({ root,
    config: pluginOptions?.issueReport ? { ...issueConfig, clientId: pluginOptions.issueReport.clientId, configured: true } : issueConfig,
    credentials: pluginOptions?.issueReport?.credentials ?? (process.platform === 'win32' ? windowsIssueCredentials(root) : undefined),
    endpoints: pluginOptions?.issueReport?.endpoints,
    facts: () => ({ version: releaseManifest?.version ?? helpVersion, edition: helpBundle?.edition === 'company' ? 'company' : 'public' }),
    diagnostics: () => {
      const { files } = doctor.report(doctorAreas);
      return diagnosticsSummary(files['diagnostics.json'], files['events.json'], store.recentRunErrors(Date.now() - 24 * 60 * 60_000));
    },
    // Names OEP knows locally that may identify the company, a customer, a product or a project (never a secret).
    context: () => ({ ...localIdentity(), ...localNames({
      gatewayUrls: () => {
        const credentials = pluginOptions?.gatewayCredentials;
        const saved = credentials?.readCredentials([gatewayCredentialNames[0], savedRemoteGatewayNames[0]]) ?? {};
        return [pluginOptions?.gatewayCurrent?.url, saved[gatewayCredentialNames[0]], saved[savedRemoteGatewayNames[0]]];
      },
      companyGatewayHome: builtinGateway?.home,
      knowledgeNames: () => (runtime.knowledge?.overview() ?? []).slice(0, 64).flatMap(vault => {
        let domains: string[] = [];
        try {
          const snapshot = knowledgeStore?.snapshot(vault.id);
          if (snapshot) domains = editionDomains(snapshot).map(domain => domain.label);
        } catch { /* The title still counts. */ }
        return [vault.title, ...domains];
      }),
      projectNames: () => store.agents().flatMap(({ id }) => store.assistantProjects?.get(id)?.path.split(/[\\/]/).filter(Boolean).at(-1) ?? []),
      agentNames: () => store.agents().filter(agent => !agent.builtin).map(agent => agent.name),
    }), redact: runtime.redact }),
    // The main assistant's default Gateway model through the same internal completion path as Workflow authoring.
    rewrite: (prompt, input, signal) => runtime.credentialsConfigured && runtime.knowledge
      ? runtime.knowledge.propose(prompt, input, signal, runtime.alias, undefined, 2048) : undefined,
  });

  let restarting = false;
  function restartRuntime(response: ServerResponse, save?: () => void, result: Record<string, unknown> = {}, keepPairing = false) {
    if (!requestRestart) throw new HttpError(503, 'restart-unavailable');
    if (restarting || active.size > 1 || chat.busy() || dispatcher.busy() || extraction?.busy() || sourceExtraction?.busy() ||
        !telegram.pauseForRestart()) {
      throw new HttpError(409, 'restart-busy');
    }
    try { save?.(); }
    catch (error) { telegram.resumeAfterRestartFailure(); throw error; }
    restarting = true;
    const restart = () => {
      response.off('finish', restart);
      response.off('close', restart);
      requestRestart(keepPairing);
    };
    response.once('finish', restart);
    response.once('close', restart);
    send(response, 202, { ...result, state: 'restarting', ...(keepPairing && { instance }) });
  }
  let testingMcp = false;
  let refreshingModels = false;
  let retryBuiltinCatalog = false;
  const gatewaySchedule = gatewayWatchSchedule();
  let gatewayWakeVersion = 0;
  const wakeGatewayWatch = () => { gatewayWakeVersion++; gatewaySchedule.wake(); };
  async function connectReadyBuiltin(found: NonNullable<Awaited<ReturnType<typeof findBuiltinGateway>>>,
    observed?: Awaited<ReturnType<BuiltinGateway['status']>>, requestedAlias?: string) {
    if (!gateway || !builtinGateway) return;
    if (refreshingModels || chat.busy() || dispatcher.busy() || extraction?.busy() || sourceExtraction?.busy()) {
      throw new HttpError(409, 'model-check-busy');
    }
    refreshingModels = true;
    try {
      const status = observed ?? await builtinGateway.status();
      if (status.state !== 'serving' || !status.ours || !status.managed || status.issue ||
          Number(new URL(found.baseUrl).port) !== status.port) return;
      const result = await prepareLocalGateway(gateway, found, pluginOptions?.fetchGateway ?? fetch, true);
      if (!result.save) return;
      const { connection, catalog, save } = result;
      const current = gateway.state();
      await runtime.connectBuiltin(store, { ...connection, fetch: pluginOptions?.fetchGateway }, catalog, (alias) => {
        if (current.builtin && current.url === connection.url) store.refreshBuiltinModelCatalog(catalog, runtime.builtInAliases, alias);
        else save(alias);
      }, found.defaultModel, requestedAlias);
      if (pluginOptions?.gatewayCurrent) Object.assign(pluginOptions.gatewayCurrent, connection);
      finishBuiltinSetup();
      retryBuiltinCatalog = false;
      return { result: 'configured', state: 'connected', model: modelSettings() };
    } finally { refreshingModels = false; }
  }
  const connectingMcp = new Map<string, AbortController>();
  const mcpTests = new Map<string, { passed: boolean }>();
  function invalidateMcp(id: string) {
    mcpTests.delete(id);
    connectingMcp.get(id)?.abort();
    connectingMcp.delete(id);
  }
  const trustworthy = monitorMcpTrust(runtime.mcpFingerprint);
  function refreshLocalMcpTrust() {
    for (const server of store.customMcpServers()) {
      if (server.transport !== 'stdio' || !server.trust || server.trust.changed || trustworthy(server)) continue;
      const { createdAt: _createdAt, updatedAt: _updatedAt, ...definition } = server;
      store.saveCustomMcp({ ...definition, enabled: false, trust: { ...server.trust, changed: true } });
      invalidateMcp(server.id);
      runtime.remoteMcp?.revokeLocal(server.id);
    }
  }
  const changedCredentials = new Set<string>();
  let oauthApplied = 0;
  /** Applies the saved custom MCP servers to the running broker. False when only a restart can apply them. */
  async function applyCustomMcp(initial?: { id: string; signal: AbortSignal }) {
    if (!runtime.reloadCustomMcp) return false;
    try {
      await runtime.reloadCustomMcp(store.customMcpServers(), initial);
      changedCredentials.clear();
      return true;
    } catch { return false; }
  }
  // Plugin-owned MCP servers follow their plugin (C.3): every install, update, rollback, uninstall, integrity change or
  // agent checkbox re-derives them, and the broker is reloaded only when they changed. False means a restart applies them.
  // Only servers that are on matter to the runtime: a plugin installed for no agent adds its servers turned off.
  const pluginServers = () => JSON.stringify(store.customMcpServers().filter(server => server.plugin && server.enabled)
    .map(({ createdAt: _created, updatedAt: _updated, ...server }) => server));
  let appliedPluginServers = pluginServers();
  let pluginApply: Promise<boolean> | undefined;
  function applyPlugins() {
    pluginApply ??= Promise.resolve().then(async () => {
      pluginApply = undefined;
      const current = pluginServers();
      if (current === appliedPluginServers) return true;
      const applied = await applyCustomMcp();
      if (applied) appliedPluginServers = current;
      return applied;
    });
    return pluginApply;
  }
  agentPlugins.onUninstall = (name) => pluginBindings.forgetSecrets(name);
  agentPlugins.onChange = (name, consent) => {
    try { pluginBindings.sync(name, consent); }
    catch (error) { console.error(`Plugin ${name} could not be applied: ${(error as Error).message}`); }
    void applyPlugins();
  };
  pluginBindings.syncAll();
  void applyPlugins();
  async function connectCustomMcp(id: string) {
    const server = store.customMcpServers().find((entry) => entry.id === id);
    if (!runtime.reloadCustomMcp || server?.transport !== 'stdio' || !server.enabled ||
        !server.appliesToProjects.length || assistantMcpPaused(server)) return applyCustomMcp();
    const attempt = new AbortController();
    connectingMcp.set(id, attempt);
    const connected = applyCustomMcp({ id, signal: attempt.signal }).finally(() => {
      if (connectingMcp.get(id) === attempt) connectingMcp.delete(id);
    });
    // Fast servers finish with the save. A cold start continues while the card shows Connecting.
    return Promise.race([connected, delay(1500, true, { ref: false })]);
  }
  /** Adding or editing a local server is the owner's own action: it records the executable it runs as trusted. */
  function trustedLocal(definition: CustomStdioMcp, existing?: CustomMcp): CustomStdioMcp {
    if (existing?.transport === 'stdio' && existing.trust && !existing.trust.changed && sameStdioCommand(existing, definition)) {
      return { ...definition, trust: existing.trust };
    }
    try { return { ...definition, trust: runtime.mcpFingerprint(definition.command[0]) }; }
    catch { return definition; } // An unreadable executable stays paused; Settings shows it and can check it again.
  }
  /** The one storage path for a custom MCP server credential: Settings → MCP and secure secret entry from chat. */
  function saveMcpCredential(existing: CustomMcp, name: unknown, value: unknown) {
    const entry = existing.environment.find((candidate) => candidate.name === name);
    if (!entry) throw new HttpError(404, 'credential-not-found');
    if (existing.transport === 'remote') {
      if (typeof value !== 'string') throw new HttpError(400, 'invalid-header-credential');
      try { validateHeaderValue(entry.name, value); }
      catch { throw new HttpError(400, 'invalid-header-credential'); }
    }
    try { saveCustomMcpCredential(entry.reference, value, mcpCredentials?.writeCredential); }
    catch (error) {
      if (error instanceof WebMessageError) throw new HttpError(400, error.detail.code, error.detail.params);
      throw new HttpError(400, 'credential-save-failed');
    }
    invalidateMcp(existing.id);
    changedCredentials.add(existing.id);
  }
  /** Stores a secret the owner entered in the chat dialog at its destination, through that destination's existing path. */
  async function saveSecret(destination: SecretDestination, value: string, owner: string) {
    try {
      if (destination.kind === 'mcp') {
        const server = store.customMcpServers().find(({ id }) => id === destination.serverId);
        if (!server) throw new HttpError(404, 'server-not-found');
        saveMcpCredential(server, destination.field, value);
        return { restartRequired: !await connectCustomMcp(server.id) };
      }
      if (destination.kind === 'gateway-key') {
        // The same test and save as Settings → Model → Gateway. The key applies after the usual restart, as there.
        if (!gateway) throw new HttpError(503, 'credential-access');
        if (setupSaved) throw new HttpError(409, 'gateway-setup-closed');
        const { defaultAlias } = modelSelection();
        const session = 'secret:' + owner;
        if ((await gateway.testEdit(session, { key: value }, defaultAlias)).needsDefault) {
          throw new HttpError(400, 'gateway-settings-default');
        }
        gateway.saveEdit(session, { key: value }, runtime.builtInAliases, defaultAlias, (save) => save());
        return { restartRequired: true };
      }
      if (!secretProject(destination.projectId)) throw new HttpError(404, 'project-not-found');
      projectEnvSecrets.save(destination.projectId, destination.name, value);
      return { restartRequired: false };
    } catch (error) {
      // A value the destination refuses keeps the card open so the owner can correct it.
      if (error instanceof HttpError && error.status === 400) throw new SecretRetry(error);
      throw error;
    }
  }
  const oauthStatus = (server: CustomMcp) => {
    const status = mcpOAuth.status(server);
    if (!status) return;
    return { ...status, needsRestart: status.state === 'signed-in' && server.enabled && !assistantMcpPaused(server) &&
      server.appliesToProjects.length > 0 && runtime.remoteMcp?.status.get(server.id) !== 'connected' };
  };
  const appliedMcp = (server: CustomMcp) => (runtime.customMcp ?? []).some(entry =>
    Object.entries(server).every(([key, value]) => key === 'createdAt' || key === 'updatedAt' ||
      JSON.stringify(value) === JSON.stringify(entry[key as keyof typeof entry])));
  const definitionChanged = (server: CustomMcp) => !connectingMcp.has(server.id) && (!appliedMcp(server) || changedCredentials.has(server.id) ||
    server.transport === 'stdio' && Boolean(server.trust && !server.trust.changed && server.enabled &&
      server.appliesToProjects.length && !runtime.remoteMcp?.status.has(server.id)));
  const restartNeededMcp = (servers: readonly CustomMcp[]) => servers.some(definitionChanged) ||
    (runtime.customMcp ?? []).some(({ id }) => !servers.some(server => server.id === id)) ||
    [...changedCredentials].some((id) => !connectingMcp.has(id));
  function customMcpStatus(server: CustomMcp) {
    if (assistantMcpPaused(server)) return 'paused';
    if (!server.enabled) return 'disabled';
    if (!server.appliesToProjects.length) return 'unassigned';
    if (connectingMcp.has(server.id)) return 'connecting';
    const live = appliedMcp(server) ? runtime.remoteMcp?.status.get(server.id) : undefined;
    if (live === 'connected') return live;
    return mcpTests.get(server.id)?.passed ? 'tested' : live ?? 'pending';
  }
  /** A finished sign-in starts that server's tools without a restart (tried at most every 30 s while polled). */
  async function applySignedIn() {
    if (Date.now() - oauthApplied > 30_000 && store.customMcpServers().some(server => oauthStatus(server)?.needsRestart)) {
      oauthApplied = Date.now();
      await applyCustomMcp();
    }
  }
  // 能力 → 連接器 (runs/connectors.ts): presets stored as remote MCP servers with `connector` set.
  const connectorSettings = () => {
    const settings = readConnectorSettings(atRepo(connectorConfigFile), root);
    const testClient = pluginOptions?.connectors?.githubClientId;
    return testClient ? { ...settings, github: { clientId: testClient } } : settings;
  };
  const connectorServer = (id: ConnectorId) => store.customMcpServers()
    .find((server): server is Extract<typeof server, { transport: 'remote' }> => connectorOf(server) === id);
  function connectorsSnapshot() {
    const settings = connectorSettings();
    return {
      connectors: connectorIds.map((id) => {
        const server = connectorServer(id);
        return connectorView(connectorPresets[id], settings, server, server && oauthStatus(server));
      }),
      workspaces: store.customMcpWorkspaceGrants(),
      // The administrator's setup steps, in the public repository's help (docs/help/usage/connectors-admin.md).
      helpUrl: `https://github.com/${issueConfig.repository}/blob/main/docs/help/usage/connectors-admin.md`,
    };
  }
  /** Signs a connector in: the company Google client, OEP's GitHub OAuth App (device flow) or dynamic registration. */
  async function connectorSignIn(server: Extract<CustomMcp, { transport: 'remote' }>) {
    const id = connectorOf(server)!;
    const preset = connectorPresets[id];
    const settings = connectorSettings();
    const state = mcpOAuth.status(server)?.state;
    if (state === 'pending') throw new WebMessageError('mcp-oauth-pending');
    if (state === 'signed-in') throw new WebMessageError('mcp-oauth-sign-out-first');
    if (preset.client === 'google') {
      if (!settings.google) throw new WebMessageError('connector-not-configured');
      // The company client may have changed since the last sign-in; it is saved again with the server's credentials.
      mcpOAuth.configure(server, server, settings.google.clientId, settings.google.clientSecret);
      await mcpOAuth.start(server);
    } else if (preset.client === 'github-device') {
      const device = pluginOptions?.connectors?.endpoints?.[id]?.device ?? preset.device!;
      if (!settings.github) throw new WebMessageError('connector-not-configured');
      await mcpOAuth.startDevice(server, { clientId: settings.github.clientId, ...device });
    } else await mcpOAuth.start(server);
  }
  // One action per connector at a time: two quick 連線 clicks must not create two servers for one connector.
  const connectorQueue = new Map<ConnectorId, Promise<void>>();
  function connectorAction(action: unknown, id: ConnectorId) {
    const next = (connectorQueue.get(id) ?? Promise.resolve()).catch(() => undefined).then(() => runConnectorAction(action, id));
    connectorQueue.set(id, next);
    void next.catch(() => undefined).finally(() => { if (connectorQueue.get(id) === next) connectorQueue.delete(id); });
    return next;
  }
  async function runConnectorAction(action: unknown, id: ConnectorId) {
    const preset = connectorPresets[id];
    const existing = connectorServer(id);
    if (action === 'cancel' && existing) {
      if (oauthStatus(existing)?.state === 'pending') await mcpOAuth.signOut(existing);
      return;
    }
    if (action === 'disconnect') {
      if (!existing) return;
      await mcpOAuth.signOut(existing);
      invalidateMcp(existing.id);
      runtime.remoteMcp?.revokeLocal(existing.id);
      mcpOAuth.remove(existing);
      store.removeCustomMcp(existing.id);
      await applyCustomMcp();
      return;
    }
    if (action !== 'connect' && action !== 'reconnect') throw new HttpError(400, 'invalid-server-action');
    if (existing && oauthStatus(existing)?.state === 'pending') throw new HttpError(409, 'mcp-oauth-pending');
    const endpoint = pluginOptions?.connectors?.endpoints?.[id];
    const settings = connectorSettings();
    if (preset.client === 'google' && !settings.google || preset.client === 'github-device' && !settings.github) {
      throw new HttpError(409, 'connector-not-configured');
    }
    // A preset changed by an OEP update (address or scopes) is applied here; the saved sign-in then no longer fits it.
    const definition = connectorDefinition(preset, projects.map((project) => project.id), endpoint, existing);
    let server = existing;
    try {
      if (!existing || JSON.stringify([existing.url, existing.localService, existing.oauth, existing.name]) !==
          JSON.stringify([definition.url, definition.localService, definition.oauth, definition.name])) {
        await pinCustomRemoteMcp(definition, AbortSignal.timeout(5000));
        mcpOAuth.configure(existing, definition, preset.client === 'google' ? settings.google!.clientId : undefined,
          preset.client === 'google' ? settings.google!.clientSecret : undefined);
        try { server = store.saveCustomMcp(definition); }
        catch (error) {
          // The client saved above belongs to a server that was never created.
          if (!existing) mcpOAuth.remove(definition);
          if (error instanceof HttpError) throw error;
          throw new HttpError(400, 'connector-limit');
        }
        if (existing) invalidateMcp(existing.id);
        await applyCustomMcp();
      }
      if (action === 'reconnect' && oauthStatus(server!)?.state === 'signed-in') await mcpOAuth.signOut(server!);
      await connectorSignIn(server!);
    } catch (error) {
      if (error instanceof HttpError) throw error;
      if (error instanceof WebMessageError) throw new HttpError(400, error.detail.code, error.detail.params);
      throw new HttpError(503, 'mcp-oauth-login');
    }
  }
  let benchmarksInFlight = 0;
  let pickingProjectFolder = false;
  async function handle(request: IncomingMessage, response: ServerResponse) {
    secureHeaders(response);
    // A page's own code (docs/design/APPLICATION_SELF_CONTAINED_UI.md §2.2) is fetched by a sandboxed frame without
    // cookies; its page grant in the path is checked instead of the pairing.
    if (pluginRuntime && serveApplicationUi(pluginRuntime, request.url ?? '', request, response, auth.workbenchURL().slice(0, -1))) return;
    auth.check(request);
    if (restarting) throw new HttpError(503, 'runtime-restarting');
    let path = request.url ?? '';
    if (!path.startsWith('/') || path.startsWith('//') || /[?#\\%]/.test(path)) throw new HttpError(400, 'invalid-request-path');
    const method = request.method;
    if (method !== 'GET' && method !== 'POST') throw new HttpError(405, 'method-not-allowed');
    const pdfAsset = path.startsWith('/pdfjs/') && path.slice('/pdfjs/'.length);
    const pdfAssetMime = pdfAsset && pdfAssetType(pdfAsset);
    if (method === 'GET' && pdfAsset && pdfAssetMime) {
      if (pdfAsset === 'build/pdf.worker.mjs') response.setHeader('Content-Security-Policy',
        "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; frame-ancestors 'none'");
      response.writeHead(200, { 'Content-Type': pdfAssetMime }).end(readFileSync(atRepo(pdfPackage, pdfAsset)));
      return;
    }
    const asset = assets.get(path);
    if (asset && method === 'GET') {
      let content: Buffer | string = readFileSync(atRepo('apps/web', asset[0]));
      if (asset[1].startsWith('text/html')) {
        const styleNonce = randomBytes(18).toString('base64');
        secureHeaders(response, styleNonce);
        content = content.toString('utf8').replace('<head>', `<head><meta name="oep-preview-style" content="${styleNonce}">`);
      }
      response.writeHead(200, { 'Content-Type': asset[1] }).end(content);
      return;
    }
    if (path === '/api/pair' && method === 'POST') {
      const { ticket } = await body(request);
      const pairing = auth.pair(request, response, ticket);
      await reconcileTerminals();
      send(response, 200, pairing);
      return;
    }
    const agentPath = /^\/api\/agents(?:\/|$)/.test(path);
    const avatarRoute = /^\/api\/agents\/([a-z\d_-]{1,80})\/avatar$/.exec(path);
    const agentControl = /^\/api\/agents(?:\/[a-z\d_-]{1,80}(?:\/workspaces\/[a-z\d_-]{1,80}\/sessions)?)?$/.test(path);
    const projectChanges = /^\/api\/agents\/([a-z\d_-]{1,80})\/project-changes(?:\/([a-f\d-]+))?$/.exec(path);
    const projectMemory = /^\/api\/agents\/([a-z\d_-]{1,80})\/project-documents(?:\/([a-zA-Z\d-]+))?$/.exec(path);
    const projectFiles = /^\/api\/agents\/([a-z\d_-]{1,80})\/project-files$/.exec(path);
    const projectPanel = /^\/api\/agents\/([a-z\d_-]{1,80})\/project-(host(?:\/open)?|git|lineage(?:\/events)?)$/.exec(path);
    const projectContent = /^\/api\/agents\/([a-z\d_-]{1,80})\/project-files\/content\/([\w-]{1,4500})\.([a-f\d]{64})$/.exec(path);
    const terminal = /^\/api\/agents\/([a-z\d_-]{1,80})\/terminal\/(list|open|([a-f\d-]{36})\/(stream|input|resize|close))$/.exec(path);
    const projectWriter = /^\/api\/agents\/([a-z\d_-]{1,80})\/writer\/([a-f\d-]{36})\/stop$/.exec(path);
    const telegramHistory = /^\/api\/agents\/([a-z\d_-]{1,80})\/telegram-history(?:\/([\da-f-]+))?$/.exec(path);
    const { csrf } = auth.authorize(request,
      path === '/api/settings/model/gateway' || path === '/api/settings/model/gateway/search' ||
      path === '/api/settings/model/search' || path === '/api/settings/web-audit' || path === '/api/web/browser-handoff' ||
      path === '/api/settings/channels' || path === '/api/settings/delegation-budgets' ||
      agentControl || Boolean(telegramHistory || projectChanges || projectMemory || projectFiles || terminal || projectWriter ||
        projectPanel && projectPanel[2] !== 'lineage/events') || path.endsWith('/voice-policy') ||
      path === '/api/settings/host-grants' || path === '/api/python-envs');
    if (projectPanel) {
      const [, assistant, resource] = projectPanel;
      const binding = projectBinding(assistant);
      const host = binding && projectHost(binding.hostId);
      if (!binding || !host) throw new HttpError(404, 'terminal-unbound');
      const valid = () => auth.stillPaired(csrf) && projectBinding(assistant)?.revision === binding.revision;
      const check = () => {
        if (!auth.stillPaired(csrf)) throw new HttpError(403, 'pairing-expired');
        if (!valid()) throw new HttpError(409, 'project-folder-conflict');
      };
      if (method === 'GET' && resource === 'lineage/events') {
        events.addLineage(response, valid);
        return;
      }
      response.setHeader('Cache-Control', 'no-store');
      if (method === 'GET' && resource === 'lineage') {
        return send(response, 200, { runs: store.delegations.projectLineage(assistant, binding.revision, value => runtime.redact(value)) });
      }
      if (method === 'GET' && resource === 'host') {
        const { id, kind, label } = host;
        // The name recorded when the project was opened (migration 050); the host's own name before a row exists.
        const computerName = binding.computerName ?? host.computerName;
        return send(response, 200, { id, kind, computerName, label, canOpenFolder: Boolean(host.openFolder) });
      }
      if (method !== 'POST' || resource !== 'host/open' && resource !== 'git') throw new HttpError(405, 'method-not-allowed');
      const { revision, ...input } = await body(request, 24 * 1024);
      if (!Number.isSafeInteger(revision) || revision !== binding.revision) throw new HttpError(409, 'project-folder-conflict');
      check();
      const folders = store.assistantProjects!;
      if (resource === 'host/open') {
        if (Object.keys(input).length) throw new HttpError(400, 'invalid-json');
        await folders.withPanelDirectory(assistant, binding.revision, projectPanelLifetime.signal, false, async directory => {
          check();
          if (!host.openFolder) throw new HttpError(503, 'project-git-panel-explorer');
          await host.openFolder(directory);
        });
        return send(response, 200, {});
      }
      const { operationId, ...gitInput } = input;
      if (operationId !== undefined && (typeof operationId !== 'string' || !/^[a-f\d-]{36}$/.test(operationId))) {
        throw new HttpError(400, 'invalid-json');
      }
      const currentWrite = () => [...projectGitOperations.values()].find(operation => operation.assistant === assistant &&
        operation.csrf === csrf && operation.entered);
      const id = operationId ?? randomUUID();
      const operationKey = JSON.stringify([csrf, assistant, id]);
      if (gitInput.action === 'cancel') {
        if (Object.keys(gitInput).length !== 1) throw new HttpError(400, 'invalid-json');
        (operationId ? projectGitOperations.get(operationKey) : currentWrite())?.controller.abort();
        return send(response, 200, {});
      }
      if (gitInput.action === 'status' && Object.keys(gitInput).length === 1) {
        const operation = currentWrite();
        if (operation) return send(response, 200, { operationId: operation.id });
      }
      const write = !['status', 'changes', 'diff'].includes(String(gitInput.action));
      const client = new AbortController();
      const operation = { assistant, csrf, id, controller: client, entered: false };
      if (write) {
        if (projectGitOperations.has(operationKey)) throw new HttpError(409, 'project-folder-conflict');
        projectGitOperations.set(operationKey, operation);
      }
      response.once('close', () => { if (!operation.entered || !write) client.abort(); });
      const signal = AbortSignal.any([client.signal, projectPanelLifetime.signal]);
      try {
        const result = await folders.withPanelDirectory(assistant, binding.revision, signal, write, directory => {
          check();
          operation.entered = true;
          return projectPanelGit(directory, root, binding.defaultBranch, gitInput, signal);
        });
        if (!response.destroyed) send(response, 200, result);
      } catch (error) {
        if (!response.destroyed) throw signal.aborted ? new HttpError(409, 'project-git-panel-cancelled') : error;
      } finally { if (write) projectGitOperations.delete(operationKey); }
      return;
    }
    if (projectWriter) {
      if (method !== 'POST') throw new HttpError(405, 'method-not-allowed');
      const [, project, id] = projectWriter;
      const input = await body(request, 1024);
      const { programs, interrupt, ...rest } = input;
      if (Object.keys(rest).length || programs !== undefined && programs !== true ||
          interrupt !== undefined && interrupt !== true || programs && interrupt) throw new HttpError(400, 'invalid-json');
      if (!auth.stillPaired(csrf)) throw new HttpError(403, 'pairing-expired');
      const jobs = store.assistantProjects!.writerJobs;
      // `programs` ends only the programs a terminal reports and keeps the terminal. `interrupt` sends Ctrl+C to a
      // terminal whose shell itself keeps the folder. When neither frees the folder, the whole writer is stopped as
      // before, so the stop action stays a way out.
      const kept = programs ? await jobs.stopPrograms(id, project) : interrupt ? await jobs.interruptWriter(id, project) : false;
      if (!kept && !await jobs.stop(id, project).catch(() => false)) {
        throw new HttpError(409, 'project-writer-stop-unverified');
      }
      return send(response, 200, {});
    }
    if (terminal) {
      if (method !== 'POST') throw new HttpError(405, 'method-not-allowed');
      const [, project, action, id, operation] = terminal;
      const input = await body(request, operation === 'input' ? 50 * 1024 : 1024);
      if (!auth.stillPaired(csrf)) throw new HttpError(403, 'pairing-expired');
      const binding = terminalBinding(project);
      if (!binding) throw new HttpError(404, 'terminal-unbound');
      if (action === 'list') return send(response, 200, terminals.list(project, csrf));
      if (action === 'open') {
        const folders = store.assistantProjects!;
        const identity = folders.get(project)!.identity;
        folders.terminalDirectory(project, binding.revision);
        // An open terminal is not the folder's writer. It takes the folder while it runs something (see ProjectTerminals).
        return send(response, 201, terminals.open(project, binding.revision, csrf, input, async (id, signal, launch) => {
          if (!auth.stillPaired(csrf)) throw new HttpError(403, 'pairing-expired');
          if (terminalBinding(project)?.revision !== binding.revision) throw new HttpError(404, 'terminal-unbound');
          const path = folders.terminalDirectory(project, binding.revision);
          let secrets: Record<string, string>;
          try { secrets = projectEnvSecrets.environment(project); } catch { secrets = {}; }
          await folders.writerJobs.standby(identity, `terminal:${project}:${id}`, { kind: 'terminal', project }, signal,
            (job, hold) => launch(path, secrets, job, hold));
        }));
      }
      if (operation === 'stream') return terminals.stream(project, csrf, id, input, response);
      if (operation === 'input') terminals.input(project, csrf, id, input);
      if (operation === 'resize') terminals.resize(project, csrf, id, input);
      if (operation === 'close') await terminals.closeSession(project, csrf, id);
      return send(response, 200, {});
    }
    const proposalHeader = header(request, 'x-oep-chat-proposal');
    function claimProposal(input?: Record<string, unknown>) {
      if (proposalHeader) return proposals.claim(proposalHeader, csrf, path, input);
    }
    // Outlook modes: switches the owner can turn off, all on by default; not a grant or approval step (DECISIONS 2026-12-10).
    if (path === '/api/settings/outlook') {
      if (method === 'GET') return send(response, 200, { outlook: store.outlookSettings() });
      if (method !== 'POST') throw new HttpError(405, 'method-not-allowed');
      const input = await body(request, 1024);
      if (!auth.stillPaired(csrf)) throw new HttpError(403, 'pairing-expired');
      return send(response, 200, { outlook: store.saveOutlookSetting(input) });
    }
    // The Teams switch (on by default, like Outlook read) and the one-time sign-in window (DECISIONS 2026-12-11). No grant or
    // approval step: the sign-in only opens OEP's Teams Edge window for the owner to sign in themselves.
    if (path === '/api/settings/teams') {
      const view = () => ({ teams: store.teamsSettings(), signIn: teamsWeb?.status() ?? { available: false, signInOpen: false, state: 'unknown' } });
      if (method === 'GET') return send(response, 200, view());
      if (method !== 'POST') throw new HttpError(405, 'method-not-allowed');
      const input = await body(request, 1024);
      if (!auth.stillPaired(csrf)) throw new HttpError(403, 'pairing-expired');
      if (input.action === 'sign-in' && Object.keys(input).length === 1) {
        if (!teamsWeb || !teamsWeb.status().available) throw new HttpError(409, 'teams-browser-unavailable');
        try { await teamsWeb.signIn(AbortSignal.timeout(20_000)); }
        catch { throw new HttpError(409, 'teams-browser-unavailable'); }
        return send(response, 200, view());
      }
      store.saveTeamsSetting(input);
      return send(response, 200, view());
    }
    // Office and folder access needs no permission since 2026-11-30; 1.0.21 permissions can only be listed and removed.
    if (path === '/api/settings/host-grants') {
      if (method === 'GET') return send(response, 200, { grants: hostGrants.list() });
      if (method !== 'POST') throw new HttpError(405, 'method-not-allowed');
      const { action, ...input } = await body(request, 8192);
      if (!auth.stillPaired(csrf)) throw new HttpError(403, 'pairing-expired');
      if (action === 'revoke' && Object.keys(input).length === 1) {
        hostGrants.revoke(input.id);
        return send(response, 200, { grants: hostGrants.list() });
      }
      throw new HttpError(422, 'host-grant-invalid');
    }
    if (path === '/api/office/apply' && method === 'POST') {
      const input = await body(request, 1024);
      if (Object.keys(input).length) throw new HttpError(422, 'office-input-invalid');
      const claimed = await claimProposal(input);
      if (!claimed?.apply) throw new HttpError(403, 'office-confirmation-required');
      const caller = new AbortController();
      response.once('close', () => caller.abort());
      try {
        const result = await claimed.apply(caller.signal);
        claimed.finish(true);
        return send(response, 200, result);
      } finally { claimed.finish(false); }
    }
    const officeFile = /^\/api\/office\/files\/([a-f\d-]{36})\/([a-f\d]{64})\/([a-z\d._-]+)$/.exec(path);
    if (officeFile && method === 'GET') {
      response.setHeader('Cache-Control', 'no-store');
      sendDownload(response, office.download(officeFile[1], officeFile[3], officeFile[2]),
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
      return;
    }
    // Secure secret entry. The masked dialog posts the value here with the card's continuation. The route sits behind the
    // pairing, CSRF, Host and Origin checks above; request paths never carry a query. The value is never logged, audited
    // or returned, and it joins the redaction markers before it is stored.
    const secretRoute = /^\/api\/chat-proposals\/([a-f0-9-]{36})\/secret$/.exec(path);
    if (secretRoute && method === 'POST') {
      const input = await body(request, 16 * 1024);
      if (Object.keys(input).some(key => key !== 'continuation' && key !== 'value')) throw new HttpError(400, 'invalid-json');
      let result: { restartRequired: boolean } | undefined;
      await proposals.submitSecret(secretRoute[1], csrf, input.continuation, async target => {
        let value: string;
        try { value = secretValue(input.value); }
        catch (error) { throw new SecretRetry(error); }
        markSecret(value);
        result = await saveSecret(target as SecretDestination, value, csrf);
      });
      return send(response, 200, { state: 'saved', restartRequired: result?.restartRequired ?? false });
    }
    // Project secrets in the project's settings: names only. Replacing a value uses the same masked dialog.
    if (path === '/api/project-secrets' && method === 'POST') {
      const { project, action, name, value, ...extra } = await body(request, 16 * 1024);
      if (Object.keys(extra).length || typeof project !== 'string' || !['list', 'remove', 'replace'].includes(action as string)) {
        throw new HttpError(400, 'invalid-json');
      }
      if (!secretProject(project)) throw new HttpError(404, 'project-not-found');
      if (action !== 'list') {
        if (typeof name !== 'string' || !projectEnvSecrets.names(project).includes(name)) throw new HttpError(404, 'project-secret-not-found');
        if (action === 'remove') projectEnvSecrets.remove(project, name);
        else projectEnvSecrets.save(project, name, value);
      } else if (name !== undefined || value !== undefined) throw new HttpError(400, 'invalid-json');
      return send(response, 200, { names: projectEnvSecrets.names(project) });
    }
    // `plugin` is the Application install route of pages from before the Applications rename.
    const proposalRoute = /^\/api\/chat-proposals\/([a-f0-9-]{36})\/(review|fetch|application|plugin|decline)$/.exec(path);
    if (proposalRoute && method === 'POST') {
      const [, id, action] = proposalRoute;
      const input = await body(request, 1024);
      if (action === 'review') return send(response, 200, proposals.review(id, csrf));
      if (action === 'decline') { await proposals.decline(id, csrf, input.continuation); return send(response, 200, {}); }
      if (action === 'fetch') {
        const caller = new AbortController();
        response.once('close', () => caller.abort());
        const review = await proposals.fetch(id, csrf, input.continuation, async (kind, url, plan) => {
          if (kind === 'project') throw new ProposalFault('unsupported_source');
          try { return withProposalArtifact(kind, plan, await fetchProposalFile(kind, url, caller.signal)); }
          catch (error) { throw error instanceof ProposalFault ? error : new ProposalFault('source_offline'); }
        });
        return send(response, 200, review);
      }
      const artifact = proposals.artifact(id, csrf, input.continuation);
      if (!/\.oep(?:app|plugin)$/i.test(artifact.name)) throw new ProposalFault('unsupported_source');
      const preview = plugins.preview(artifact.bytes, csrf);
      proposals.bindInstall(id, csrf, input.continuation, { route: applicationsRoute + '/install', label: artifact.name, prefill: {},
        check: candidate => candidate.token === preview.token });
      return send(response, 200, preview);
    }
    if (path === '/api/product-docs' && method === 'GET') {
      if (!productDocs) throw new HttpError(404, 'route-not-found');
      send(response, 200, { release: productDocs.release, sections: productDocs.sections.map(({ terms: _terms, sha256: _hash, ...section }) => section) });
      return;
    }
    // Request paths never carry a query (see the path check above), so the area arrives in the body.
    if (path === '/api/doctor/v1/status' && method === 'POST') {
      const input = await body(request, 1024);
      const area = input.area;
      const itemRef = typeof input.itemRef === 'string' ? input.itemRef : undefined;
      if (input.itemRef !== undefined && itemRef === undefined) return send(response, 400, { state: 'error', code: 'unknown_area' });
      if (!doctorArea(area)) return send(response, 400, { state: 'error', code: 'unknown_area' });
      const result = doctor.status(area, itemRef, csrf);
      return send(response, 'state' in result ? 404 : 200, result);
    }
    if (path === '/api/doctor/v1/report' && method === 'POST') {
      const { areas, reportId } = await body(request, 4096);
      const now = Date.now();
      for (const [id, entry] of doctorReports) if (entry.expires <= now || !auth.stillPaired(entry.owner)) doctorReports.delete(id);
      if (typeof reportId === 'string') {
        const entry = doctorReports.get(reportId);
        if (entry?.owner !== csrf) throw new HttpError(404, 'route-not-found');
        doctorReports.delete(reportId);
        const data = Buffer.from(entry.report.zip);
        return sendDownload(response, { data, name: 'oep-doctor-report.zip', sha256: createHash('sha256').update(data).digest('hex') }, 'application/zip');
      }
      if (!Array.isArray(areas) || areas.length > doctorAreas.length || !areas.every(doctorArea)) throw new HttpError(400, 'invalid-json');
      for (const [id, entry] of doctorReports) if (entry.owner === csrf) doctorReports.delete(id);
      let report: ReturnType<Doctor['report']>;
      try { report = doctor.report(areas); }
      catch (error) {
        if (error instanceof Error && error.message === 'doctor-export-blocked') throw new HttpError(422, 'doctor-export-blocked');
        throw error;
      }
      const id = randomUUID();
      doctorReports.set(id, { owner: csrf, expires: now + 5 * 60_000, report });
      return send(response, 200, { reportId: id, files: report.files });
    }
    const issueRoute = /^\/api\/issue-report\/(status|sign-in|sign-in\/poll|sign-in\/cancel|sign-out|preview|send)$/.exec(path);
    if (issueRoute && method === 'POST') {
      const input = await body(request, 96 * 1024);
      const client = new AbortController();
      response.once('close', () => client.abort());
      return send(response, 200, await issueReports.handle(issueRoute[1], input, csrf, client.signal));
    }
    if (path === '/api/voice/settings') {
      const { model, ...settings } = method === 'POST' ?
        store.saveVoiceSettings(voiceSettingsInput(await body(request, 1024), runtime.redact)) : store.voiceSettings();
      send(response, 200, { ...settings, ...(model && runtime.redact(model) === model && { model }) });
      return;
    }
    if (method === 'POST' && (path === '/api/voice/status' || path === '/api/voice/transcribe')) {
      const client = new AbortController();
      response.once('close', () => client.abort());
      const result = path === '/api/voice/status' ? await voiceStatus(runtime.voice, await body(request, 1024), client.signal) :
        await transcribeVoice(runtime.voice, request, client.signal, join(runtime.root, 'voice.jsonl'));
      if (!response.destroyed) send(response, 200, result);
      return;
    }
    const officeRendered = officePreviewRoute.exec(path);
    if (officeRendered) {
      if (method !== 'GET') throw new HttpError(405, 'method-not-allowed');
      const stop = new AbortController();
      response.once('close', () => { if (!response.writableFinished) stop.abort(); });
      await sendOfficePreviewFile(response, officePreviews, csrf, officeRendered, stop.signal);
      return;
    }
    if (method === 'POST' && path === '/api/preview/google') {
      const input = await body(request, 8192);
      if (Object.keys(input).length !== 1) throw new HttpError(400, 'invalid-json');
      const stop = new AbortController();
      response.once('close', () => stop.abort());
      const result = await googlePreview(input.url, pluginOptions?.googleProbe ?? probeGoogleSharing, stop.signal);
      if (!response.destroyed) send(response, 200, result);
      return;
    }
    if (method === 'POST' && (path === '/api/preview/reader' || path === '/api/preview/open')) {
      const input = await body(request, 8192);
      if (typeof input.url !== 'string' || Object.keys(input).length !== 1) throw new HttpError(400, 'invalid-json');
      if (path === '/api/preview/open') {
        const url = browserURL(input.url);
        if (!url) throw new HttpError(400, 'invalid-json');
        await (pluginOptions?.openPreviewBrowser ?? openBrowser)(url.href);
        send(response, 200, {});
      } else {
        const stop = new AbortController();
        response.once('close', () => stop.abort());
        const extract = await readExternalPreview(input.url, stop.signal, runtime.readPreviewPage);
        if (!response.destroyed) send(response, 200, extract);
      }
      return;
    }
    const application = applicationRoute(path);
    if (application) {
      const limit = [applicationsRoute + '/oep.bi-knowledge/runtime', applicationsRoute + '/' + kbSourcesPlugin + '/runtime']
        .includes(application) ? 1024 * 1024 : 256 * 1024;
      const input = proposalHeader && method === 'POST' ? await body(request, limit) : undefined;
      // Proposals bind the canonical route, so a page that still posts to /api/plugins claims the same proposal.
      const approved = proposalHeader ? await proposals.claim(proposalHeader, csrf, application, input) : undefined;
      try {
        await servePlugins(plugins, pluginRuntime, application, request, response, csrf,
          () => input ? Promise.resolve(input) : body(request, limit), mailbox);
        approved?.finish(response.statusCode < 300);
      } finally { approved?.finish(false); }
      return;
    }
    if (path === '/api/agent-plugins' || path.startsWith('/api/agent-plugins/')) {
      const stop = new AbortController();
      response.once('close', () => stop.abort());
      await serveAgentPlugins(agentPlugins, path, request, response, csrf, () => body(request, 16 * 1024),
        referencePicker ?? pickLocalReference, stop.signal, { bindings: pluginBindings, apply: applyPlugins,
          agents: () => store.agents().filter(agent => agent.state === 'active').map(({ id, name }) => ({ id, name })) });
      return;
    }
    const sharePath = '/api/capabilities/share';
    if (path === sharePath + '/plugin-package' && method === 'POST') {
      send(response, 200, await sharePlatform.stagePlugin(await pluginUpload(request), csrf));
      return;
    }
    if (path === sharePath + '/package-file' && method === 'POST') {
      const stop = new AbortController();
      response.once('close', () => stop.abort());
      send(response, 200, await sharePlatform.stageFile(request, csrf, stop.signal));
      return;
    }
    if (path === sharePath || path.startsWith(sharePath + '/')) {
      const input = proposalHeader && method === 'POST' ? await body(request, 8192) : undefined;
      const approved = await claimProposal(input);
      try {
        let cancel: (() => Promise<void>) | undefined;
        const result = await sharePlatform(path.slice(sharePath.length), method, () => input ? Promise.resolve(input) : body(request, 8192),
          csrf, approved ? undo => { cancel = undo; } : undefined);
        let next: ProposalPlan | undefined;
        const consent = objectRecord(objectRecord(result)?.consent);
        if (consent && (consent.kind === 'plugin' || consent.kind === 'mcp' || consent.kind === 'agent_plugin')) {
          next = { route: sharePath + '/install-' + String(consent.kind).replace('_', '-'), label: '', prefill: {}, cancel,
            check: candidate => candidate.token === consent.token };
        }
        const proposalContinuation = approved?.finish(true, next);
        send(response, 200, proposalContinuation ? { ...objectRecord(result), proposalContinuation } : result);
      } catch (error) {
        let uncertain = error instanceof ProposalFault && error.message === 'outcome_unknown';
        try { await approved?.cancel?.(); } catch { uncertain = true; }
        approved?.finish(false, undefined, uncertain);
        throw uncertain ? new ProposalFault('outcome_unknown') : error;
      }
      return;
    }
    const knowledgeGitPath = '/api/capabilities/knowledge/git';
    if (knowledgeGit && (path === knowledgeGitPath || path.startsWith(knowledgeGitPath + '/'))) {
      const input = proposalHeader && method === 'POST' ? await body(request, 16 * 1024) : undefined;
      const approved = await claimProposal(input);
      try {
        const client = new AbortController();
        response.once('close', () => client.abort());
        if (response.destroyed) return;
        const result = await knowledgeGit.handle(path.slice(knowledgeGitPath.length), method,
          () => input ? Promise.resolve(input) : body(request, 16 * 1024), client.signal);
        approved?.finish(true);
        if (!response.destroyed) send(response, 200, result);
      } finally { approved?.finish(false); }
      return;
    }
    if (knowledgeSources && path === '/api/knowledge/sources/live' && method === 'GET') {
      send(response, 200, { subscriptions: knowledgeSources.openLab.subscriptions() });
      return;
    }
    if (knowledgeSources && path === '/api/knowledge/sources' && method === 'POST') {
      const input = await body(request, 16 * 1024);
      const client = new AbortController();
      response.once('close', () => client.abort());
      if (response.destroyed) return;
      if (input.action === 'pick') {
        if (input.kind !== 'folder' && input.kind !== 'file') throw new HttpError(400, 'knowledge-package-invalid');
        const [path] = await (referencePicker ?? pickLocalReference)(input.kind, input.locale === 'en' ? 'en' : 'zh-TW', client.signal, 'bi-sources');
        if (!response.destroyed) send(response, 200, { path });
      } else if (input.kind === undefined && (input.action === 'status' || input.action === 'push-edition')) {
        // 發布 on the workbench 審核 page pushes a knowledge base kept on an OEP knowledge service like the builder's 發布
        // stage (1.0.64): the same `KnowledgeSources.author` call as the Application's `bi.source`, limited to reading the
        // source status and the automatic publish. Bindings belong to Knowledge-Base, so nothing happens while it is off.
        if (typeof input.vault !== 'string' || !input.vault || input.vault.length > 192) throw new HttpError(400, 'invalid-json');
        const enabled = plugins.list().some(({ id, status }) => id === kbSourcesPlugin && status === 'enabled');
        const result = enabled ? await knowledgeSources.author(input.vault, input.action, input, client.signal).catch(reportSourceFailure) : null;
        if (!response.destroyed) send(response, 200, result);
      } else {
        const result = await (input.kind === 'service' ? knowledgeSources.openLab.handle(input, client.signal) :
          knowledgeSources.import(input, client.signal)).catch(reportSourceFailure);
        if (!response.destroyed) send(response, 200, result);
      }
      return;
    }
    if (knowledgeStore && method === 'POST' &&
        (path === '/api/knowledge/reviews/export' || path === '/api/knowledge/reviews/export-preview')) {
      const result = reviewExport(knowledgeStore, localEditions, portableContext, await body(request, 4096), path.endsWith('/export-preview'));
      if (result.download) {
        response.setHeader('Cache-Control', 'no-store');
        sendDownload(response, result.download);
      } else send(response, 200, result.preview);
      return;
    }
    if (knowledgeStore && method === 'POST' &&
        (path === '/api/capabilities/knowledge/export' || path === '/api/capabilities/knowledge/export-preview')) {
      const result = knowledgeExport(knowledgeStore, portableContext, await body(request, 4096), path.endsWith('/export-preview'));
      if (result.download) {
        response.setHeader('Cache-Control', 'no-store');
        sendDownload(response, result.download);
      } else send(response, 200, result.preview);
      return;
    }
    if (path.startsWith('/api/python-envs')) {
      const limit = /\/wheels$/.test(path) ? undefined : 16 * 1024;
      const caller = new AbortController();
      response.once('close', () => caller.abort());
      const result = await pythonApi(path, method, request, () => body(request, limit), caller.signal);
      if (result && typeof result === 'object' && 'download' in result) {
        response.setHeader('Cache-Control', 'no-store');
        sendDownload(response, (result as { download: Parameters<typeof sendDownload>[1] }).download);
      } else send(response, 200, result ?? null);
      return;
    }
    if (path.startsWith(capabilityFilesRoute + '/')) {
      // 匯出成檔案 and MCP 從檔案匯入 (capability-files.ts). Exports are downloads; nothing is cached.
      const result = await offlineFiles(path, request, () => body(request, 16 * 1024), csrf);
      response.setHeader('Cache-Control', 'no-store');
      if ('download' in result) sendDownload(response, result.download as Parameters<typeof sendDownload>[1]);
      else send(response, 200, result);
      return;
    }
    if (path.startsWith('/api/capabilities/')) {
      if ((path === '/api/capabilities/workflows' || path.startsWith('/api/capabilities/workflows/')) &&
          !enabledPreviews().includes('workflows')) throw new HttpError(404, 'route-not-found');
      const workflowFile = /^\/api\/capabilities\/workflows\/files\/([a-f\d-]+)\/([a-z\d._-]+)$/.exec(path);
      if (method === 'GET' && workflowFile) {
        const bytes = workflows.download(workflowFile[1], workflowFile[2]);
        response.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': bytes.length,
          'Content-Disposition': `attachment; filename="${workflowFile[2]}"` }).end(bytes);
        return;
      }
      const caller = new AbortController();
      response.once('close', () => caller.abort());
      const limit = path === '/api/capabilities/skills/save' ? 2 * 1024 * 1024 : undefined;
      const input = proposalHeader && method === 'POST' ? await body(request, 4096) : undefined;
      const approved = await claimProposal(input);
      try {
        const result = await capabilities(path, request, () => input ? Promise.resolve(input) : body(request, limit), caller.signal, approved?.artifact);
        approved?.finish(true);
        send(response, 200, result);
      } finally { approved?.finish(false); }
      return;
    }
    if (path === '/api/agents/project-folder-picker' && method === 'POST') {
      const { locale, ...extra } = await body(request, 1024);
      if (locale !== 'en' && locale !== 'zh-TW' || Object.keys(extra).length) throw new HttpError(400, 'invalid-json');
      if (pickingProjectFolder) throw new HttpError(409, 'reference-picker-busy');
      const client = new AbortController();
      response.once('close', () => client.abort());
      pickingProjectFolder = true;
      try {
        const [folder] = await (referencePicker ?? pickLocalReference)('folder', locale, client.signal);
        send(response, 200, { folder: folder ?? null });
      } finally { pickingProjectFolder = false; }
      return;
    }
    if (path === '/api/agents/project-folder-preview' && method === 'POST') {
      send(response, 200, management.previewProjectFolder(await body(request, 8192)));
      return;
    }
    if (projectFiles || projectContent) {
      const assistant = (projectFiles ?? projectContent)![1];
      const activeProject = () => store.agents().some(({ id, role, state }) =>
        id === assistant && role === 'specialist' && state === 'active');
      if (!activeProject()) {
        throw new HttpError(404, 'agent-not-found');
      }
      const currentPairing = () => {
        if (!auth.stillPaired(csrf)) throw new HttpError(403, 'pairing-expired');
      };
      const folders = store.assistantProjects!;
      const client = new AbortController();
      response.once('close', () => { if (!response.writableFinished) client.abort(); });
      const signal = AbortSignal.any([client.signal, AbortSignal.timeout(30_000)]);
      if (projectContent) {
        if (method !== 'GET') throw new HttpError(405, 'method-not-allowed');
        const [revision, relativePath, identity] = projectPreviewTarget(csrf, assistant, projectContent[2], projectContent[3]);
        const range = header(request, 'if-range') ? '' : header(request, 'range');
        await folders.preview(assistant, revision, relativePath, signal, file => {
          currentPairing();
          return streamProjectPreview(response, file, relativePath, identity, range, signal);
        });
        return;
      }
      if (method !== 'POST') throw new HttpError(405, 'method-not-allowed');
      const { action, path: relativePath, revision, ...rest } = await body(request, 8192);
      if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || typeof relativePath !== 'string' ||
          relativePath.length > 1024) throw new HttpError(400, 'project-view-path');
      if (action === 'watch') {
        const { hideNoise = true, ...extra } = rest;
        if (relativePath || typeof hideNoise !== 'boolean' || Object.keys(extra).length) throw new HttpError(400, 'project-view-path');
        currentPairing();
        const stop = await folders.watchFiles(assistant, revision, signal, {
          hideNoise, changed: () => events.projectChanged(response), failed: () => response.end(),
        });
        events.addProject(response, () => auth.stillPaired(csrf) && activeProject() &&
          folders.get(assistant)?.revision === revision, stop);
        return;
      }
      if (action !== 'list' && action !== 'read' && action !== 'open' && action !== 'render' && action !== 'diff' ||
          (action === 'list' ? typeof rest.hideNoise !== 'boolean' || Object.keys(rest).length !== 1 :
            !relativePath || Object.keys(rest).length)) {
        throw new HttpError(400, 'project-view-path');
      }
      currentPairing();
      if (action === 'diff') {
        const result = await folders.fileDiff(assistant, revision, relativePath, signal);
        currentPairing();
        if (!response.destroyed) send(response, 200, result);
        return;
      }
      if (action === 'render') {
        if (!officePreviewKind(relativePath)) throw new HttpError(415, 'office-preview-format');
        const data = await folders.preview(assistant, revision, relativePath, signal, async file => {
          currentPairing();
          if (file.bytes > previewLimits().maxBytes) throw new HttpError(413, 'project-preview-limit');
          const bytes = await buffer(file.read(0, file.bytes));
          await file.complete();
          if (bytes.length !== file.bytes) throw new HttpError(409, 'project-folder-conflict');
          return bytes;
        });
        // Exporting with Office can take longer than a file read; only the client closing the panel stops the wait.
        const result = await officePreviews.render(relativePath, data, client.signal);
        currentPairing();
        if (!response.destroyed) send(response, 200, officeView(csrf, result));
        return;
      }
      if (action === 'open') {
        await folders.preview(assistant, revision, relativePath, signal, file => {
          currentPairing();
          return file.open();
        }, 'open');
        if (!response.destroyed) send(response, 200, {});
        return;
      }
      const result = action === 'list' ? await folders.explore(assistant, revision, { path: relativePath, hideNoise: rest.hideNoise as boolean }, signal)
        : await folders.readPreview(assistant, revision, relativePath, signal);
      currentPairing();
      if (response.destroyed) return;
      if (result.kind === 'pdf' || result.kind === 'image') {
        const { identity, ...metadata } = result;
        return send(response, 200, { ...metadata, url: projectPreviewURL(csrf, assistant, revision, relativePath, identity) });
      }
      send(response, 200, result);
      return;
    }
    if (projectMemory) {
      const [, assistant, key] = projectMemory;
      const memory = chat.projectMemory;
      if (!memory || !store.agents().some(agent => agent.id === assistant && agent.state === 'active')) throw new HttpError(404, 'agent-not-found');
      const comparison = key?.startsWith('compare-');
      const name = (comparison ? key!.slice(8) : key ?? 'HANDOFF') as ProjectDocumentName;
      if (method === 'GET' && key && /^[a-f\d]{64}$/.test(key)) return send(response, 200, await memory.diff(assistant, key));
      if (!projectDocumentNames.includes(name) && key !== 'root') throw invalidMemory();
      if (method === 'GET' && key !== 'root') return send(response, 200, await memory.read(assistant, name));
      if (method !== 'POST') throw new HttpError(405, 'method-not-allowed');
      const { revision, markdown, root, ...extra } = await body(request, projectMemoryLimits.file * 6 + 1024);
      if (comparison && typeof markdown === 'string' && revision === undefined && root === undefined && !Object.keys(extra).length) {
        return send(response, 200, await memory.compare(assistant, name, markdown));
      }
      if (typeof revision !== 'string' || !/^[a-f\d]{64}$/.test(revision) || Object.keys(extra).length) throw invalidMemory();
      if (!auth.stillPaired(csrf)) throw new HttpError(403, 'pairing-expired');
      const client = new AbortController();
      response.once('close', () => client.abort());
      if (key === 'root' && markdown === undefined && validDocumentRoot(root)) return send(response, 200, await memory.configure(assistant, revision, root, client.signal));
      if (key === 'root' || typeof markdown !== 'string' || root !== undefined) throw invalidMemory();
      return send(response, 200, await memory.save(assistant, name, revision, markdown, client.signal));
    }
    if (projectChanges) {
      const [, assistant, id] = projectChanges;
      if (!store.agents().some((agent) => agent.id === assistant) || id && !uuid.test(id)) throw new HttpError(404, 'agent-not-found');
      const folders = store.assistantProjects!;
      if (method === 'GET') return send(response, 200, id ? folders.detail(assistant, id) : folders.list(assistant));
      if (method !== 'POST' || !id) throw new HttpError(400, 'project-change-invalid');
      const { action, expectedRunId, ...extra } = await body(request, 1024);
      if (action !== 'apply' && action !== 'revert' || Object.keys(extra).length ||
          expectedRunId !== undefined && (typeof expectedRunId !== 'string' || !uuid.test(expectedRunId))) {
        throw new HttpError(400, 'project-change-invalid');
      }
      const client = new AbortController();
      response.once('close', () => client.abort());
      const change = await folders.apply(assistant, id, action, AbortSignal.any([client.signal, AbortSignal.timeout(60_000)]), expectedRunId);
      if (change.regeneration && 'sessionId' in change.regeneration) events.notify(change.regeneration.sessionId);
      return send(response, 200, change);
    }
    if (telegramHistory) {
      const [, agentId, sessionId] = telegramHistory;
      if (method !== 'GET' || sessionId && !uuid.test(sessionId) || !store.agents().some(({ id, state }) => id === agentId && state === 'archived')) {
        throw new HttpError(404, 'session-not-found');
      }
      send(response, 200, await telegram.archivedHistory(agentId, sessionId));
      return;
    }
    if (path === '/api/bootstrap' && method === 'GET') {
      send(response, 200, { csrf, instance, agents, alias: runtime.alias, version: runtime.version,
        attachments: { maxBytes: maxUpload, extensions: uploadExtensions, nativePicker: Boolean(referencePicker) ||
          process.platform === 'win32' && Boolean(process.env.SystemRoot) },
        busyInputMode: store.busyInputMode(), previewFeatures: enabledPreviews(), setupLocale: store.gatewaySetupLocale(), workbenchSettings: store.workbenchSettings(),
        gatewaySetup: setup && !returningBuiltin() && (remoteSetup || !store.gatewayUsesBuiltin() || !runtime.credentialsConfigured)
          ? setupSaved ? 'saved' : !remoteSetup && store.gatewaySetupSkipped() ? 'skipped' : 'required' : null,
        ...(setup && remoteSetup && { gatewayRemoteSetup: true, gatewaySetupAddress: setup.savedRemoteAddress() }),
        ...(builtinGateway && store.gatewayUsesBuiltin() && !remoteSetup && { gatewayBuiltinActive: true }),
        ...(builtinGateway && builtinSetupPending() && { gatewayBuiltinSetup: true }),
        ...(setup && !remoteSetup && handoffStage && { gatewayHandoffStage: handoffStage }),
        ...(setup && (setupSaved || handoffNeedsModel || handoffStage === 'select-model') && { gatewaySetupSuggested: true }),
        ...(setup && !remoteSetup && handoffNeedsModel && runtime.credentialsConfigured && { gatewaySetupAddress: setup.state().url }),
        knowledge: Boolean(runtime.knowledge),
        projects, sessions: [...sessions.values()].filter((session) => sessionOwner(session, 'main', legacyWorkspace('default')))
          .map(publicSession), job: { name: 'BI review demo', state: 'awaiting_review', demo: true } });
      return;
    }
    if (path.startsWith('/api/settings/gateway/') && method === 'POST') {
      if (!setup || setupSaved || returningBuiltin()) throw new HttpError(409, 'gateway-setup-closed');
      const input = await body(request, 16 * 1024);
      if (path === '/api/settings/gateway/test') {
        const found = await findBuiltinGateway(builtinGateway?.home);
        const target = builtinGateway && found ? { address: new URL('/v1', found.baseUrl).href, status: () => builtinGateway.status() } : undefined;
        return send(response, 200, await setup.test(csrf, input, remoteSetup, target));
      }
      if (path === '/api/settings/gateway/save') {
        setup.save(csrf, input, remoteSetup);
        setupSaved = true;
        finishRemoteSetup();
        finishBuiltinSetup();
      } else if (path === '/api/settings/gateway/skip') {
        store.skipGatewaySetup();
        finishRemoteSetup();
      }
      else throw new HttpError(404, 'route-not-found');
      return send(response, 200, {});
    }
    if ((path === '/api/settings/llm-gateway' || path === '/api/settings/llm-gateway/observed') && method === 'GET') {
      if (!builtinGateway) return send(response, 200, { available: false });
      const status = (path.endsWith('/observed') ? builtinGateway.snapshot() : undefined) ?? await builtinGateway.status();
      const active = store.gatewayUsesBuiltin() && !remoteSetup;
      const address = active ? gateway?.state().url : undefined;
      const needsReconnect = active && status.state === 'serving' && status.managed &&
        Number((address && URL.parse(address)?.port) || 0) !== status.port;
      return send(response, 200, { available: true, installAvailable: builtinInstallAvailable, active,
        pending: builtinSetupPending() && !remoteSetup, needsReconnect, ...(active && { model: modelSettings() }), ...status });
    }
    if (path === '/api/settings/llm-gateway/install' && method === 'POST') {
      if (Object.keys(await body(request, 1024)).length) throw new HttpError(400, 'invalid-json');
      if (!builtinInstallAvailable || !builtinGateway?.home || !releaseManifest) throw new HttpError(409, 'llm-gateway-not-installed');
      if (builtinInstalling) throw new HttpError(409, 'llm-gateway-busy');
      builtinInstalling = true;
      try {
        if (!builtinGateway.installed()) {
          const stage = await installBuiltinGateway({ source: atRepo(), home: builtinGateway.home, version: releaseManifest.version, allowLan: false });
          if (stage === 'builtin-port-busy') throw new HttpError(409, 'llm-gateway-port-busy');
          if (stage === 'builtin-failed' || stage === 'builtin-unavailable') throw new HttpError(409, 'llm-gateway-action-failed');
        }
        return send(response, 200, { installAvailable: true, ...await builtinGateway.status() });
      } finally { builtinInstalling = false; }
    }
    const llmGatewayAction = /^\/api\/settings\/llm-gateway\/(start|restart|stop|test|refresh|lan|upstream|copy-key)$/.exec(path);
    if (llmGatewayAction && method === 'POST') {
      if (!builtinGateway) throw new HttpError(409, 'llm-gateway-not-installed');
      const input = await body(request, 8 * 1024);
      const action = llmGatewayAction[1];
      if (action !== 'lan' && action !== 'upstream' && Object.keys(input).length) throw new HttpError(400, 'invalid-json');
      if (action === 'lan' && (Object.keys(input).join() !== 'on' || typeof input.on !== 'boolean')) throw new HttpError(400, 'invalid-json');
      const outcome = action === 'start' ? await builtinGateway.start() : action === 'restart' ? await builtinGateway.restart()
        : action === 'stop' ? await builtinGateway.stop()
        : action === 'test' ? await builtinGateway.test(!remoteSetup && (store.gatewayUsesBuiltin() || builtinSetupPending()))
          : action === 'refresh' ? await builtinGateway.refresh()
          : action === 'lan' ? await builtinGateway.setLan(input.on as boolean) : action === 'upstream' ? await builtinGateway.setUpstream(input)
            : await builtinGateway.copyKey();
      if (['refresh', 'start', 'restart', 'upstream'].includes(action)) wakeGatewayWatch();
      return send(response, 200, outcome);
    }
    if (path === '/api/settings/workbench' && method === 'POST') {
      send(response, 200, store.saveWorkbenchSetting(await body(request, 512)));
      return;
    }
    if (path === '/api/settings/preview') {
      if (method === 'POST') store.savePreviewSettings((await body(request)).enabled);
      return send(response, 200, { enabled: enabledPreviews(), available: previewFeatures });
    }
    if (path === '/api/agents') {
      if (method === 'GET') return send(response, 200, agentModels(management.list()));
      const input = await body(request, 160 * 1024);
      const approved = await claimProposal(input);
      try {
        const result = input.template !== undefined ? await management.createFromTemplate(input, csrf) : await management.create(input, csrf);
        approved?.finish(true);
        send(response, 201, agentModels(result));
      } finally { approved?.finish(false); }
      return;
    }
    const detailRoute = /^\/api\/agents\/([a-z\d_-]{1,80})$/.exec(path);
    if (detailRoute) {
      const id = detailRoute[1];
      const result = method === 'GET' ? management.detail(id) : await management.update(id, await body(request, 160 * 1024));
      if (method === 'POST') await reconcileTerminals();
      send(response, 200, agentModels(result));
      return;
    }
    if (avatarRoute && method === 'GET') {
      const image = store.agentAvatar(avatarRoute[1]);
      if (!image) throw new HttpError(404, 'default-avatar');
      response.writeHead(200, { 'Content-Type': image.mime }).end(image.avatar);
      return;
    }
    if (path === '/api/settings/channels') {
      send(response, 200, method === 'GET' ? { accounts: telegram.channels() } : await telegram.configureChannel(await body(request), csrf));
      return;
    }
    if (path === '/api/settings/delegation-budgets') {
      if (method === 'POST') {
        const input = await body(request);
        const preset = Object.keys(input).length === 1 && isDelegationPreset(input.preset) ? input.preset : undefined;
        const budgets = preset ? delegationPresets[preset] : parseDelegationBudgets(input);
        if (!budgets) throw new HttpError(400, 'invalid-delegation-budgets');
        store.delegations.saveBudgets(budgets, preset);
      }
      const fields = Object.fromEntries(Object.entries(budgetFields).map(([key, { min, max }]) => [key, { min, max }]));
      const values = store.delegations.budgets();
      send(response, 200, { values, fields, preset: store.delegations.budgetChoice(values), presets: delegationPresets });
      return;
    }
    if (path === '/api/settings/external-helpers') {
      if (method === 'POST') {
        const settings = helperSettings(await body(request));
        store.delegations.atomic(() => {
          if (settings.enabled && !store.external.settings(settings.provider).enabled) external.requiresInstalled(settings.provider);
          store.external.saveSettings(settings);
          if (settings.enabled) store.external.ensureTarget(settings.provider);
        });
      }
      send(response, 200, (Object.keys(helpers) as Provider[]).map((provider) => {
        external.checkUnknown(provider);
        const status = external.status(provider);
        // Saved run deadlines and turn counts of older versions stay in the store and are no longer used.
        const { timeoutSeconds: _timeoutSeconds, maxTurns: _maxTurns, ...settings } = store.external.settings(provider);
        return { ...settings, available: settings.enabled && helperReady(status), status, checking: external.checking(provider),
          name: helpers[provider].name, targetId: helpers[provider].id };
      }));
      return;
    }
    if (path === '/api/model-favorites') {
      if (method === 'GET') return send(response, 200, store.modelFavorites());
      if (method === 'POST') {
        const { provider, model, favorite } = await body(request, 1024);
        if ((provider !== 'gateway' && !isProvider(provider)) || !helperModelId(model) || typeof favorite !== 'boolean') {
          throw new HttpError(400, 'select-model');
        }
        if (favorite) approvedSelection({ provider, model });
        return send(response, 200, store.setModelFavorite(provider, model, favorite));
      }
    }
    if (path === '/api/settings/external-helpers/recheck' && method === 'POST') {
      const { provider, ...extra } = await body(request);
      if (!isProvider(provider) || Object.keys(extra).length) throw invalidExternal();
      const result = await external.refresh(provider);
      const state = helperDoctorState(result, provider);
      const status = provider === 'antigravity_cli' || state === 'ok' ? state : 'degraded';
      doctor.observe('helpers', { status, reason: helperDoctorReason(result, provider) }, helperRefs.get(provider));
      send(response, 200, result);
      return;
    }
    if (path === '/api/settings/external-helpers/install' && method === 'POST') {
      const { provider, ...extra } = await body(request, 1024);
      if (!canInstallHelper(provider) || Object.keys(extra).length) throw invalidExternal();
      const client = new AbortController();
      response.once('close', () => client.abort());
      if (response.destroyed) return;
      response.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8' });
      response.flushHeaders();
      const result = await external.install(provider, client.signal, runtime.redact, (stage) => {
        if (!response.destroyed) response.write(JSON.stringify({ stage }) + '\n');
      });
      if (response.destroyed) return;
      if ('status' in result) {
        doctor.observe('helpers', { status: helperDoctorState(result.status, provider), reason: helperDoctorReason(result.status, provider) }, helperRefs.get(provider));
      }
      response.end(JSON.stringify(result) + '\n');
      return;
    }
    if (path === '/api/settings/external-helpers/auth' && method === 'POST') {
      const { provider, request: action, exchange } = helperAuth(await body(request, 4096));
      if (exchange && loginExchanges.has(exchange)) throw new DelegationError('external-auth-busy');
      const relay = exchange ? new LoginExchange() : undefined;
      const client = relay?.client ?? new AbortController();
      const timeout = provider === 'antigravity_cli' ? undefined : AbortSignal.timeout(180_000);
      response.once('close', () => client.abort());
      if (response.destroyed) return;
      if (exchange && relay) loginExchanges.set(exchange, { owner: csrf, relay });
      try {
        const status = await external.authenticate(provider, action, timeout ? AbortSignal.any([client.signal, timeout]) : client.signal, relay);
        if (!response.destroyed) send(response, 200, status);
      } catch (error) {
        if (response.destroyed) return;
        if (timeout?.aborted) throw new DelegationError('external-auth-timeout');
        if (client.signal.aborted) throw new DelegationError('external-auth-cancelled');
        throw error;
      } finally {
        if (exchange) loginExchanges.delete(exchange);
      }
      return;
    }
    if (path === '/api/settings/external-helpers/auth/prompt' && method === 'POST') {
      const prompt = helperAuthPrompt(await body(request, 1024));
      const { exchange, action } = prompt;
      const entry = loginExchanges.get(exchange);
      const relay = entry?.owner === csrf ? entry.relay : undefined;
      if (action === 'poll') send(response, 200, relay?.prompt ?? {});
      else {
        if (!relay) throw new DelegationError('external-auth-code-unavailable');
        if (action === 'cancel') {
          relay.client.abort();
          relay.prompt = {};
        } else relay.submit(prompt.code);
        send(response, 200, {});
      }
      return;
    }
    if (path === '/api/classification/workspace' && method === 'POST') {
      const { workspaceId, classification } = externalWorkspaceInput(await body(request));
      store.delegations.atomic(() => store.external.classifyWorkspace(workspaceId, classification));
      send(response, 200, { classification });
      return;
    }
    if (path === '/api/classification/vault' && method === 'POST' && knowledgeStore) {
      const { vault, revision, classification, ...extra } = await body(request);
      if (!identifiers(vault) || !identifiers(revision) || !labelInput(classification) || Object.keys(extra).length) throw invalidExternal();
      const outcome = knowledgeStore.classifyVault(vault, revision, classification);
      if (outcome !== 'saved') throw new DelegationError('external-' + outcome);
      send(response, 200, { classification });
      return;
    }
    const externalConfirm = /^\/api\/delegations\/([a-f\d-]{36})\/confirm$/.exec(path);
    if (externalConfirm && uuid.test(externalConfirm[1]) && method === 'POST') {
      send(response, 200, external.confirm(externalConfirm[1], await body(request)));
      return;
    }
    const delegation = /^\/api\/delegations\/([a-f\d-]{36})(?:\/(cancel|files\/([a-f\d-]{36})(\/preview)?))?$/.exec(path);
    if (delegation) {
      const [, id, action, fileId, preview] = delegation;
      // A run-scoped sub-agent shares the delegation card, its run view and its Stop; it has no files.
      const subagent = store.subagents.get(id);
      if (subagent) {
        if (method === 'POST' && action === 'cancel') {
          const detail = await chat.cancelSubagent(id);
          if (!detail) throw new HttpError(404, 'delegation-not-found');
          send(response, 200, detail);
        } else if (method === 'GET' && !action) {
          const detail = store.subagents.inspect(id, runtime.redact)!;
          const [child] = subagent.childSessionId ? store.sessions(false, subagent.childSessionId) : [];
          const owner = child && store.sessionOwner(child);
          const run = child && subagent.childRunId && owner?.origin === 'delegation' && owner.agentID === subagent.agentId
            ? store.turn(child.id, subagent.childRunId)?.run : undefined;
          const state = run ? await chat.state(child, true) : undefined;
          send(response, 200, { ...detail, run: run && { timeline: store.timeline(run.id), model: run.alias,
            messages: state?.messages?.filter((item) => item.runId === run.id), messagesUnavailable: Boolean(state?.stateErrorDetail),
            task: runtime.redact(subagent.task) } });
        } else if (fileId) throw new HttpError(404, 'delegation-not-found');
        else throw new HttpError(405, 'method-not-allowed');
        return;
      }
      if (method === 'GET' && fileId) {
        let file;
        try { file = delegations.exportFile(id, fileId); }
        catch { throw new HttpError(409, 'delegation-export-changed'); }
        if (!file) throw new HttpError(404, 'delegation-not-found');
        if (preview) {
          response.setHeader('X-OEP-SHA256', file.sha256);
          const data = file.mime === workbookMime ? await convertWorkbook(file.data) : file.data;
          sendDocumentPreview(response, data, file.mime === 'application/pdf');
        } else sendDownload(response, file, file.mime === 'application/pdf' ? 'application/octet-stream' : file.mime);
      } else if (method === 'POST' && action === 'cancel') {
        const detail = await delegations.cancel(id);
        if (!detail) throw new HttpError(404, 'delegation-not-found');
        send(response, 200, detail);
      } else if (method === 'GET' && !action) {
        const detail = store.delegations.inspect(id);
        if (!detail) throw new HttpError(404, 'delegation-not-found');
        const row = store.delegations.get(id)!;
        const externalApproval = external.ownerDetails(id);
        if (externalApproval) {
          send(response, 200, { ...detail, externalApproval });
          return;
        }
        const [child] = row.childSessionId ? store.sessions(false, row.childSessionId) : [];
        const owner = child && store.sessionOwner(child);
        const work = store.workItems.get(row.workId);
        const run = child && row.childRunId && owner?.origin === 'delegation' && owner.agentID === work?.agentId
          ? store.turn(child.id, row.childRunId)?.run : undefined;
        const state = run && row.targetAgentId !== 'bi' ? await chat.state(child, true) : undefined;
        const intake = run && row.targetAgentId === 'bi' ? telegram.delegationBi.delegationSource(id, run.id) : undefined;
        const task = work?.payload.project || run && row.targetAgentId === 'bi' ? work?.payload.task : undefined;
        send(response, 200, { ...detail, run: run && {
          timeline: store.timeline(run.id), model: run.external ? helpers[run.external.provider].name : run.alias,
          messages: state?.messages?.filter((item) => item.runId === run.id),
          messagesUnavailable: Boolean(state?.stateErrorDetail), intake,
          task: typeof task === 'string' ? runtime.redact(task) : undefined,
        } });
      } else throw new HttpError(405, 'method-not-allowed');
      return;
    }
    if (path === '/api/work-items') {
      if (method === 'POST') {
        const { id, leaseId, outcome } = await body(request);
        if (typeof id !== 'string' || typeof leaseId !== 'string' ||
            (outcome !== 'succeeded' && outcome !== 'failed' && outcome !== 'cancelled')) {
          throw new HttpError(400, 'work-resolution-invalid');
        }
        if (!await dispatcher.resolve(id, leaseId, outcome)) throw new HttpError(409, 'work-resolution-unavailable');
      }
      send(response, 200, { indeterminate: store.workItems.withLease().filter(({ state }) => state === 'indeterminate')
        .map(({ id, agentId, source, enqueuedAt, leaseId, runStore, runId, scheduleRef, reasonCode }) =>
          ({ id, agentId, source, enqueuedAt, leaseId, runStore, runId, scheduleRef, reasonCode })) });
      return;
    }
    if (path === '/api/attention' && method === 'GET') return send(response, 200, attention.summary());
    if (path === '/api/attention/seen' && method === 'POST') {
      const input = await body(request, 1024);
      const scope = attentionScope(input.scope);
      if (!scope || Object.keys(input).length !== 1) throw new HttpError(400, 'invalid-attention');
      return send(response, 200, attention.markSeen(scope));
    }
    if (path === '/api/attention/settings' && method === 'POST') {
      const input = await body(request, 1024);
      const { badges, desktop } = input;
      if (typeof badges !== 'boolean' || typeof desktop !== 'boolean' || Object.keys(input).length !== 2) {
        throw new HttpError(400, 'invalid-attention');
      }
      return send(response, 200, attention.savePreferences({ badges, desktop }));
    }
    if (path === '/api/settings') {
      if (method === 'POST') {
        const input = await body(request);
        const { name, introduction, instructions } = input;
        if (Object.keys(input).length !== 3 || typeof name !== 'string' || name.length > 80 ||
            typeof introduction !== 'string' || introduction.length > 500 ||
            typeof instructions !== 'string' || instructions.length > 4000) {
          throw new HttpError(400, 'assistant-length');
        }
        if ([name, introduction, instructions].some((field) => runtime.redact(field) !== field)) {
          throw new HttpError(400, 'assistant-credentials');
        }
        store.savePreferences(name.trim(), introduction.trim(), instructions.trim());
      }
      const { name, introduction, instructions } = store.preferences() ?? { name: '', introduction: '', instructions: '' };
      send(response, 200, { name: runtime.redact(name), introduction: runtime.redact(introduction),
        instructions: runtime.redact(instructions) });
      return;
    }
    if (path === '/api/settings/appearance') {
      if (method === 'POST') {
        const input = await body(request);
        const { theme, density, avatar } = input;
        if ((theme !== 'system' && theme !== 'light' && theme !== 'dark') ||
            (density !== 'comfortable' && density !== 'compact') ||
            Object.keys(input).some((key) => !['theme', 'density', 'avatar'].includes(key))) {
          throw new HttpError(400, 'invalid-appearance');
        }
        store.saveAppearance(theme, density, parseAvatar(avatar));
      }
      const appearance = store.appearance();
      send(response, 200, { theme: appearance?.theme ?? null, density: appearance?.density ?? 'comfortable',
        hasAvatar: Boolean(appearance?.avatar) });
      return;
    }
    if (path === '/api/settings/avatar' && method === 'GET') {
      const appearance = store.appearance();
      if (!appearance?.avatar || !appearance.mime) throw new HttpError(404, 'default-avatar');
      response.writeHead(200, { 'Content-Type': appearance.mime }).end(appearance.avatar);
      return;
    }
    if (path === '/api/settings/model/gateway' && method === 'GET') {
      if (!gateway) throw new HttpError(503, 'credential-access');
      const state = gateway.state();
      const savedRemoteUrl = gateway.savedRemoteAddress();
      return send(response, 200, { ...state, ...(savedRemoteUrl && savedRemoteUrl !== state.url && { savedRemoteUrl }) });
    }
    if (path === '/api/settings/model/gateway/search') {
      const input = method === 'POST' ? await body(request, 4096) : undefined;
      const tools = runtime.webSearch ? await runtime.webSearch.discover() : [];
      doctor.observe('search', { values: { gatewayTools: tools?.length,
        gatewayDefaultAvailable: Boolean(tools?.includes(store.gatewaySearchDefault() ?? '')) } });
      if (input) {
        const { tool, ...extra } = input;
        if (Object.keys(extra).length || tool !== null && (!searchToolName(tool) || !tools?.includes(tool))) {
          throw new HttpError(409, 'gateway-search-selection');
        }
        if (setupSaved) throw new HttpError(409, 'gateway-setup-closed');
        store.saveGatewaySearchDefault(tool);
      }
      const selected = store.gatewaySearchDefault();
      return send(response, 200, { tools: tools ?? [], selected: selected ?? null, available: tools !== undefined });
    }
    if (path === '/api/settings/model/search') {
      if (method === 'POST') {
        const { exaKey, searxng, ...extra } = await body(request, 4096);
        if (Object.keys(extra).length || searxng !== undefined && typeof searxng !== 'boolean' ||
            exaKey !== undefined && exaKey !== null && (typeof exaKey !== 'string' || !/^[\x21-\x7e]{8,256}$/.test(exaKey))) {
          throw new HttpError(400, 'search-settings-invalid');
        }
        if (exaKey !== undefined) {
          if (!runtime.exaSearch) throw new HttpError(503, 'exa-key-save-failed');
          try { runtime.exaSearch.saveKey(exaKey); }
          catch { throw new HttpError(503, 'exa-key-save-failed'); }
        }
        if (searxng !== undefined) store.saveSearxngFallback(searxng);
      }
      return send(response, 200, searchSettings());
    }
    function searchSettings() {
      const provider = activeWebSearch(runtime, store);
      const searxng = searxngSettings();
      const exa = runtime.exaSearch?.status();
      const browser = (engine: 'duckduckgo' | 'bing') => provider?.browser ? runtime.browserSearch!.status(engine) : 'unavailable';
      return { provider: publicSearchProvider(provider), searxng, exaKeyConfigured: exa?.keyConfigured ?? false,
        sources: [
          { source: 'exa', state: exa?.state ?? 'unavailable', until: exa?.until },
          { source: 'duckduckgo', state: browser('duckduckgo') },
          { source: 'bing', state: browser('bing') },
          { source: 'searxng', state: !searxng.enabled ? 'disabled' : !searxng.available ? 'unavailable' :
            searxng.state === 'failed' || ('searchFailed' in searxng && searxng.searchFailed) ? 'failing' : 'available' },
          { source: 'gateway', state: provider?.selected ? runtime.webSearch!.status(provider.selected) : 'disabled' },
        ] };
    }
    if (path === '/api/settings/model/search/searxng-test' && method === 'POST') {
      // Starts the bundled SearXNG if needed and runs the built-in test query, so the owner sees its health.
      if (Object.keys(await body(request, 4096)).length) throw new HttpError(400, 'web-search-test-invalid');
      if (testingSearch) return send(response, 200, { issue: 'rate-limit', searxng: searxngSettings() });
      if (!runtime.searxng?.available()) return send(response, 200, { issue: 'searxng-unavailable', searxng: searxngSettings() });
      const caller = new AbortController();
      response.once('close', () => caller.abort());
      testingSearch = true;
      try {
        const query = 'Open source software definition';
        const rows = await searxngSearch(runtime, { query }, AbortSignal.any([caller.signal, AbortSignal.timeout(10_000)]),
          () => store.recordWebLookup('settings:search-test', 'search', query));
        doctor.observe('search', { status: rows.length ? 'ok' : 'degraded', reason: rows.length ? undefined : 'no-results',
          values: { resultCount: rows.length } });
        return send(response, 200, { count: rows.length, ...(rows.length === 0 && { issue: 'no-results' }), searxng: searxngSettings() });
      } catch {
        doctor.observe('search', { status: 'degraded', reason: 'searxng-unavailable' });
        return send(response, 200, { issue: 'searxng-unavailable', searxng: searxngSettings() });
      } finally { testingSearch = false; }
    }
    function searxngSettings() {
      return { enabled: store.searxngFallback(), ...runtime.searxng?.status() ?? { available: false, state: 'unavailable' } };
    }
    if (path === '/api/web/browser-handoff') {
      // The owner finishes a CAPTCHA, human check or sign-in in OEP's Edge window, then may press Continue here.
      if (method === 'POST') {
        const { action, ...extra } = await body(request, 1024);
        if (Object.keys(extra).length || action !== 'continue') throw new HttpError(400, 'browser-handoff-invalid');
        await runtime.webEdge?.continueHandoff();
      }
      return send(response, 200, { handoff: runtime.webEdge?.handoff() ?? null });
    }
    if (path === '/api/settings/model/search/test' && method === 'POST') {
      if (Object.keys(await body(request, 4096)).length) throw new HttpError(400, 'web-search-test-invalid');
      if (testingSearch) return send(response, 200, { issue: 'rate-limit' });
      const caller = new AbortController();
      response.once('close', () => caller.abort());
      const signal = caller.signal;
      const query = 'Open source software definition';
      testingSearch = true;
      try {
        const provider = activeWebSearch(runtime, store);
        if (!provider) {
          doctor.observe('search', { status: 'unavailable', reason: 'edge-missing' });
          return send(response, 200, { provider: null, issue: 'edge-missing' });
        }
        try {
          const { results, ...report } = await runWebSearch(runtime, provider, { query }, signal, () => {
            signal.throwIfAborted();
            if ((runtime.webSearch && store.gatewaySearchDefault()) !== provider.selected ||
                provider.searxng !== (store.searxngFallback() && Boolean(runtime.searxng?.available()))) {
              throw new Error('Search settings changed before the request');
            }
            store.recordWebLookup('settings:search-test', 'search', query);
          });
          doctor.observe('search', { status: results.length ? 'ok' : 'degraded', reason: results.length ? undefined : 'no-results',
            values: { resultCount: results.length } });
          return send(response, 200, { provider: publicSearchProvider(provider), ...report, count: results.length,
            ...(results.length === 0 && { issue: 'no-results' }) });
        } catch (error) {
          const issue = webSearchFailure(provider, error);
          doctor.observe('search', { status: 'degraded', reason: issue });
          return send(response, 200, { provider: publicSearchProvider(provider), ...failedSearchFallback(error), issue });
        }
      } finally { testingSearch = false; }
    }
    if (path === '/api/settings/web-audit' && method === 'POST') {
      const { before = null, ...extra } = await body(request, 4096);
      if (Object.keys(extra).length || before !== null && (typeof before !== 'number' || !Number.isSafeInteger(before) || before <= 0)) {
        throw new HttpError(400, 'web-audit-invalid');
      }
      const entries = store.webLookupAudit(before).map(({ target, name, ...row }) =>
        ({ ...row, target: runtime.redact(String(target)), name: name && runtime.redact(String(name)) }));
      return send(response, 200, { entries, next: entries.length === 50 ? entries.at(-1)?.id : null });
    }
    if (path === '/api/settings/model/gateway/detect' && method === 'POST') {
      if (!gateway) throw new HttpError(503, 'credential-access');
      if (setupSaved) throw new HttpError(409, 'gateway-setup-closed');
      const input = await body(request, 1024);
      const explicitBuiltin = input.builtin === true && Object.keys(input).length === 1;
      const automatic = input.automatic === true && Object.keys(input).length === 1;
      if (!explicitBuiltin && !automatic && Object.keys(input).length) throw new HttpError(400, 'invalid-json');
      const pendingBuiltin = builtinSetupPending();
      if (automatic && (remoteSetup || !pendingBuiltin && (store.gatewaySetupSkipped() || gateway.state().url))) {
        return send(response, 200, { result: 'existing-kept' });
      }
      const builtin = explicitBuiltin || store.gatewayUsesBuiltin() || builtinSetupPending();
      if (!builtin && await gateway.hasWorkingConnection()) return send(response, 200, { result: 'existing-kept' });
      // Generic local signals only; the key is read from its one env line and goes straight to Credential Manager.
      const homes = pluginOptions?.gatewayDetect?.homes ?? (process.env.NODE_TEST_CONTEXT ? {} : gatewayHomes());
      const handoffPath = pluginOptions?.gatewayDetect?.handoffPath ?? (homes.oep ? join(homes.oep, 'handoff.json') : '');
      const builtinHome = builtinGateway?.home ?? homes.oep;
      const foundBuiltin = builtin || automatic ? await findBuiltinGateway(builtinHome) : undefined;
      const { found } = builtin || foundBuiltin ? { found: foundBuiltin }
        : handoffPath ? await findGateway(handoffPath, homes,
          pluginOptions?.fetchGateway ?? fetch) : {};
      if (!found) return send(response, 200, { result: 'not-found' });
      if (found === foundBuiltin && builtinGateway) {
        const connected = await connectReadyBuiltin(found);
        if (connected) await writeDetectedHandoff(handoffPath, found);
        return send(response, 200, connected ?? { result: 'not-running' });
      }
      const result = await prepareLocalGateway(gateway, found, pluginOptions?.fetchGateway ?? fetch,
        builtin || await isBuiltinHandoff(found, builtinHome));
      const { save } = result;
      if (!save) return send(response, 200, { result: result.stage, source: found.source });
      if (automatic && pendingBuiltin && !builtinSetupPending()) return send(response, 200, { result: 'existing-kept' });
      restartRuntime(response, () => { save(); finishBuiltinSetup(); }, { result: result.stage, source: found.source }, true);
      await writeDetectedHandoff(handoffPath, found);
      return;
    }
    if (['/api/settings/model/gateway/test', '/api/settings/model/gateway/save'].includes(path) && method === 'POST') {
      if (!gateway) throw new HttpError(503, 'credential-access');
      if (setupSaved) throw new HttpError(409, 'gateway-setup-closed');
      const input = await body(request, 16 * 1024);
      const { defaultAlias } = modelSelection();
      const builtin = await findBuiltinGateway(builtinGateway?.home);
      const builtinUrl = builtin ? new URL('/v1', builtin.baseUrl).href : undefined;
      if (path.endsWith('/test')) {
        const result = await gateway.testEdit(csrf, input, defaultAlias, builtinGateway
          ? { ...(!remoteSetup && { prepare: () => builtinGateway.prepareConnection() }), status: () => builtinGateway.status(),
            pending: !remoteSetup && builtinSetupPending(), address: builtinUrl } : undefined);
        if (result.builtin && builtin && (store.gatewayUsesBuiltin() || builtinSetupPending())) {
          retryBuiltinCatalog = true;
          await connectReadyBuiltin(builtin).catch(() => undefined);
        }
        return send(response, 200, result);
      }
      await gateway.saveEdit(csrf, input, runtime.builtInAliases, defaultAlias,
        async (save, connection, requestedAlias) => {
          if (!remoteSetup && builtin && !connection.key && connection.url === builtinUrl) {
            const connected = await connectReadyBuiltin(builtin, undefined, requestedAlias);
            if (!connected) throw new HttpError(409, 'gateway-setup-sign-in');
            return send(response, 200, connected);
          }
          restartRuntime(response, () => { save(); finishRemoteSetup(); finishBuiltinSetup(); }, {}, true);
        });
      return;
    }
    if (path === '/api/settings/model') {
      if (method === 'POST') {
        const input = await body(request, 256 * 1024);
        const fields = Object.keys(input);
        const selection = modelSelection();
        if (fields.length === 1 && 'alias' in input) {
          const alias = approvedAlias(input.alias);
          if (!selection.ids.includes(alias)) throw new HttpError(400, 'unapproved-model');
          store.saveDefaultAlias(alias);
        } else {
          const notes = Object.hasOwn(input, 'notes') ? input.notes : {};
          if (!notes || typeof notes !== 'object' || Array.isArray(notes) ||
              Object.values(notes).some((note) => typeof note !== 'string' || note.length > 160 ||
                /[\r\n\t\u2028\u2029]/.test(note) || runtime.redact(note) !== note)) {
            throw new HttpError(400, 'invalid-model-note');
          }
          const edits = Object.fromEntries(Object.entries(notes).map(([id, note]) => [id, (note as string).trim()]));
          if (fields.length === 1 && 'notes' in input) {
            store.saveModelNotes(edits, runtime.builtInAliases);
            return send(response, 200, modelSettings());
          }
          if (fields.some((key) => !['selected', 'alias', 'notes'].includes(key)) ||
              !store.saveModelSelection(input.selected, input.alias, runtime.builtInAliases, edits)) {
            throw new HttpError(400, 'invalid-model-selection', { max: maxSelectedModels });
          }
        }
        const saved = modelSelection();
        if (sameModels(saved.ids)) runtime.setDefaultAlias(saved.defaultAlias);
      }
      send(response, 200, modelSettings());
      return;
    }
    if (path === '/api/settings/model/recheck' && method === 'POST') {
      if (Object.keys(await body(request)).length) throw new HttpError(400, 'recheck-has-input');
      if (!await runtime.checkAliases()) throw new HttpError(429, 'recheck-too-soon', { seconds: 30 });
      send(response, 200, modelSettings());
      return;
    }
    if (path === '/api/settings/model/refresh' && method === 'POST') {
      if (Object.keys(await body(request)).length) throw new HttpError(400, 'recheck-has-input');
      if (refreshingModels) throw new HttpError(409, 'model-check-busy');
      refreshingModels = true;
      try {
        const refreshed = await runtime.refreshModels(store);
        send(response, 200, { ...modelSettings(), refreshed });
      } finally { refreshingModels = false; }
      return;
    }
    if (path === '/api/settings/model/test' && method === 'POST') {
      const { alias } = await body(request);
      if (typeof alias !== 'string' || !store.modelChoices(runtime.builtInAliases).includes(alias)) throw new HttpError(400, 'unapproved-model');
      const result = await runtime.checkModel(alias);
      if (!result) throw new HttpError(409, 'model-check-busy');
      send(response, 200, result);
      return;
    }
    if (path === '/api/settings/limits') {
      if (method === 'POST') {
        const { turnConcurrency, busyInputMode, ...input } = await body(request);
        const limits = parseHistoryLimits(input);
        if (!limits || busyInputMode !== undefined && !isBusyInputMode(busyInputMode)) throw new HttpError(400, 'invalid-turn-limits');
        // Turns that run at the same time across conversations (protects the gateway's quota; not a turn limit).
        if (turnConcurrency !== undefined) runtime.modelSeat?.setCapacity(store.saveTurnConcurrency(turnConcurrency));
        if (isBusyInputMode(busyInputMode)) store.saveBusyInputMode(busyInputMode);
        store.saveHistoryLimits(limits);
      }
      send(response, 200, { values: store.historyLimits(), fields: historyLimitFields,
        concurrency: { value: store.turnConcurrency(), min: 0, initial: defaultTurnConcurrency }, busyInputMode: store.busyInputMode() });
      return;
    }
    if (path === '/api/settings/projects/root') {
      if (method !== 'GET' && method !== 'POST') throw new HttpError(405, 'method-not-allowed');
      send(response, 200, method === 'GET' ? management.projectsRoot() : management.saveProjectsRoot(await body(request, 8192)));
      return;
    }
    if (path === '/api/settings/projects') {
      if (method === 'POST') {
        const input = await body(request);
        const project = projects.find(({ id }) => id === input.project);
        if (!project) throw new HttpError(404, 'project-not-found');
        if (input.action === 'remove' && typeof input.folder === 'string') {
          if (!store.removeProjectFolder(project.id, input.folder)) throw new HttpError(404, 'folder-not-found');
        } else if (input.action === 'add') {
          const folder = validateProjectFolder(input.folder, root);
          if (store.projectFolders().some((entry) => foldersOverlap(folder, entry.folder))) {
            throw new HttpError(409, 'folder-overlap');
          }
          store.addProjectFolder(project.id, folder);
        } else throw new HttpError(400, 'invalid-folder-action');
      }
      const saved = store.projectFolders();
      send(response, 200, projects.map((project) => ({
        ...project, workingRoot: join(chat.projectRoot(project.id), 'model-work'),
        classification: store.external.workspace(legacyWorkspace(project.id)),
        folders: saved.filter((entry) => entry.project === project.id).map((entry) => entry.folder),
      })));
      return;
    }
    if (path === '/api/settings/attachment-references') {
      const remove = method === 'POST' ? await body(request) : undefined;
      const ledger = store.references!;
      const groups = Map.groupBy(ledger.folders().filter(({ file }) => !file.git || gitReferences.cached(file.git)),
        ({ file }) => file.git ? gitReferenceKey(file.git) : file.path.toLowerCase());
      let removed: string[] = [];
      if (remove) {
        const { id, ...extra } = remove;
        const group = !Object.keys(extra).length && typeof id === 'string' &&
          [...groups.entries()].find(([, entries]) => entries.some(({ file }) => file.id === id));
        if (!group) throw new HttpError(404, 'reference-not-found');
        const [key, entries] = group;
        const git = entries[0].file.git;
        if (git) gitReferences.remove(git, () => ledger.revokeFolders(entries));
        else ledger.revokeFolders(entries);
        removed = entries.map(({ file }) => file.id);
        groups.delete(key);
        for (const session of new Set(entries.map(entry => entry.session))) events.notify(session);
      }
      send(response, 200, { removed, references: [...groups.values()].map(([{ file }]) =>
        ({ id: file.id, name: file.name, location: file.path, git: file.git })) });
      return;
    }
    if (path === '/api/settings/about' && method === 'GET') {
      const { version, license } = JSON.parse(readFileSync(atRepo('package.json'), 'utf8'));
      const releasePath = atRepo('config/release.manifest.json');
      const release = existsSync(releasePath) ? JSON.parse(readFileSync(releasePath, 'utf8')) : undefined;
      const { tag } = JSON.parse(readFileSync(atRepo('config/opencode.pin.json'), 'utf8'));
      send(response, 200, { version: release ? release.version + (release.channel === 'colleague-preview' ? '-preview' : '') : version, license, pin: tag, root });
      return;
    }
    if (path === '/api/settings/mcp' && method === 'GET') {
      const enabled = Boolean(runtime.knowledge) && store.knowledgeSettings().toolbox;
      let status: 'connected' | 'disabled' | 'failed' | 'needs_auth' | 'pending' | 'unconfigured' =
        runtime.knowledge ? 'disabled' : 'unconfigured';
      if (enabled) {
        try {
          const { data } = await runtime.client.mcp.list({ location: { directory: root } }, call());
          status = data.find(({ name }) => name === brokerMcpName)?.status.status ?? 'pending';
        } catch {
          status = 'failed';
        }
      }
      send(response, 200, [{ id: knowledgeMcpName, managed: true, status, enabled,
        tools: runtime.knowledge ? [knowledgeToolName] : [] }]);
      return;
    }
    if (['/api/settings/mcp/restart', '/api/settings/model/restart'].includes(path) && method === 'POST') {
      const input = await body(request);
      const keepPairing = path === '/api/settings/model/restart' && input.keepPairing === true && Object.keys(input).length === 1;
      if (Object.keys(input).length && !keepPairing) throw new HttpError(400, 'restart-has-input');
      // An MCP restart keeps the paired browser session, like a Gateway restart.
      restartRuntime(response, undefined, {}, path === '/api/settings/mcp/restart' || setupSaved || keepPairing);
      return;
    }
    if (path === '/api/connectors') {
      if (method === 'POST') {
        const input = await body(request);
        if (!isConnectorId(input.id)) throw new HttpError(404, 'connector-unknown');
        await connectorAction(input.action, input.id);
      } else await applySignedIn();
      send(response, 200, connectorsSnapshot());
      return;
    }
    if (path === '/api/settings/mcp/oauth' && method === 'GET') {
      await applySignedIn();
      send(response, 200, Object.fromEntries(store.customMcpServers().flatMap((server) => {
        const status = oauthStatus(server);
        return status ? [[server.id, status]] : [];
      })));
      return;
    }
    if (path === '/api/settings/mcp/test' && method === 'POST') {
      refreshLocalMcpTrust();
      const { id } = await body(request);
      const server = store.customMcpServers().find((entry) => entry.id === id);
      if (!server) throw new HttpError(404, 'server-not-found');
      if (server.transport === 'stdio' && server.trust?.changed) throw new HttpError(409, 'mcp-trust-changed');
      if (testingMcp) throw new HttpError(409, 'probe-busy');
      testingMcp = true;
      const observation = { passed: false };
      mcpTests.set(server.id, observation);
      try {
        if (server.transport === 'remote' && server.oauth) {
          const tools = await probeOAuthMcp(server, mcpOAuth, runtime.redact);
          observation.passed = true;
          doctor.observe('mcp', { status: 'ok', values: { testPassed: true, tools: tools.length } }, mcpItem(server.id));
          send(response, 200, { ok: true, tools });
          return;
        }
        const results = await testCustomMcp(server, mcpCredentials?.readCredentials, runtime.redact);
        observation.passed = results.ok;
        doctor.observe('mcp', { status: results.ok ? 'ok' : 'degraded', reason: results.ok ? undefined : 'test-failed',
          values: { testPassed: results.ok, tools: results.ok ? results.tools.length : undefined } }, mcpItem(server.id));
        send(response, 200, results.ok ? results :
          { ...results, reasonDetail: webMessage(codeForFallback(results.reason) ?? 'mcp-probe-failed') });
      } catch (error) {
        doctor.observe('mcp', { status: 'degraded', reason: 'test-failed', values: { testPassed: false } }, mcpItem(server.id));
        if (server.transport === 'remote' && server.oauth) {
          const reasonDetail = webMessage(remoteMcpProbeError(error));
          send(response, 200, { ok: false, reason: reasonDetail.text, reasonDetail });
          return;
        }
        throw new HttpError(503, 'probe-unavailable');
      } finally { testingMcp = false; }
      return;
    }
    if (path === '/api/settings/mcp/trust-status' && method === 'GET') {
      refreshLocalMcpTrust();
      send(response, 200, store.customMcpServers().filter((server) => server.transport === 'stdio' && server.trust?.changed)
        .map(({ id }) => id));
      return;
    }
    if (path === '/api/settings/mcp/status' && method === 'GET') {
      refreshLocalMcpTrust();
      send(response, 200, Object.fromEntries(store.customMcpServers().map((server) => [server.id, customMcpStatus(server)])));
      return;
    }
    if (path === '/api/settings/mcp/custom') {
      refreshLocalMcpTrust();
      let changedId: string | undefined;
      if (method === 'POST') {
        const input = await body(request);
        const approved = await claimProposal(input);
        if (approved) {
          response.once('finish', () => approved.finish(response.statusCode < 300));
          response.once('close', () => {
            if (!response.writableFinished) approved.finish(false, undefined, true);
          });
        }
        const existing = store.customMcpServers().find(({ id }) => id === input.id);
        if (input.action !== 'create' && !existing) throw new HttpError(404, 'server-not-found');
        // A plugin's server comes and goes with the plugin and its agent checkboxes (C.3). Its credentials, tool switches,
        // trust check, sign-in and allowed projects stay here in 能力 → MCP, as for any custom server.
        if (existing?.plugin && !['credential', 'tool', 'trust', 'oauth-login', 'oauth-logout', 'projects'].includes(String(input.action))) {
          throw new HttpError(409, 'agent-plugin-managed', { plugin: existing.plugin.name });
        }
        // A connector's address and OAuth settings follow its preset (能力 → 連接器); everything else stays here.
        if (existing && connectorOf(existing) && input.action === 'update') throw new HttpError(409, 'connector-managed');
        if (input.action === 'remove' && existing) {
          runtime.remoteMcp?.revokeLocal(existing.id);
          mcpOAuth.remove(existing);
          store.removeCustomMcp(existing.id);
        } else if ((input.action === 'oauth-login' || input.action === 'oauth-logout') && existing) {
          if (existing.transport !== 'remote' || !existing.oauth) throw new HttpError(400, 'mcp-oauth-settings');
          try {
            if (input.action === 'oauth-login' && connectorOf(existing)) await connectorSignIn(existing);
            else if (input.action === 'oauth-login') await mcpOAuth.start(existing);
            else await mcpOAuth.signOut(existing);
          } catch (error) {
            if (error instanceof WebMessageError) throw new HttpError(400, error.detail.code, error.detail.params);
            throw new HttpError(503, 'mcp-oauth-login');
          }
        } else if (input.action === 'credential' && existing) {
          saveMcpCredential(existing, input.name, input.value);
          send(response, 200, { configured: true, restartRequired: !await connectCustomMcp(existing.id) });
          return;
        } else if (input.action === 'trust' && existing) {
          if (existing.transport !== 'stdio' || input.confirmed !== true) throw new HttpError(400, 'mcp-trust-confirm');
          const { createdAt: _createdAt, updatedAt: _updatedAt, ...definition } = existing;
          let trust;
          try { trust = runtime.mcpFingerprint(existing.command[0]); }
          catch { throw new HttpError(422, 'mcp-trust-unavailable'); }
          if (!existing.trust && !existing.plugin) store.clearCustomMcpGrants(existing.id);
          store.saveCustomMcp({ ...definition, trust, enabled: true });
          // A plugin's server is on only while its plugin is enabled on an agent and its settings are complete.
          if (existing.plugin) pluginBindings.sync(existing.plugin.name);
          changedId = existing.id;
        } else if (input.action === 'projects' && existing?.plugin) {
          // The allowed projects of a plugin's server; the rest of its definition follows the plugin. Other servers change
          // them through 'update' with their whole definition.
          const ids = projects.map((project) => project.id);
          const chosen = input.appliesToProjects;
          if (!Array.isArray(chosen) || chosen.some((id) => typeof id !== 'string' || !ids.includes(id as never)) || new Set(chosen).size !== chosen.length) {
            throw new HttpError(400, 'save-server-failed');
          }
          const { createdAt: _createdAt, updatedAt: _updatedAt, ...definition } = existing;
          store.saveCustomMcp({ ...definition, appliesToProjects: ids.filter((id) => chosen.includes(id)) } as CustomMcp);
          changedId = existing.id;
        } else if (input.action === 'grant' && existing) {
          if (typeof input.workspace !== 'string' || input.workspace.length > 80 || typeof input.enabled !== 'boolean') {
            throw new HttpError(400, 'agent-mcp-invalid');
          }
          store.setCustomMcpWorkspaceGrant(existing, input.workspace, input.enabled);
        } else if (input.action === 'tool' && existing) {
          const { tool, enabled } = input;
          if (typeof tool !== 'string' || !(existing.transport === 'stdio' || oauthSettings(existing) ? oauthMcpTool : customMcpTool).test(tool) || typeof enabled !== 'boolean') {
            throw new HttpError(400, 'invalid-tool-settings');
          }
          const { createdAt: _createdAt, updatedAt: _updatedAt, ...definition } = existing;
          const denied = new Set(existing.deniedTools);
          if (enabled) denied.delete(tool);
          else denied.add(tool);
          if (denied.size > 50) throw new HttpError(400, 'denied-tool-limit', { count: 50 });
          store.saveCustomMcp({ ...definition, deniedTools: [...denied] });
        } else if (input.action === 'enable' && existing) {
          if (typeof input.enabled !== 'boolean') throw new HttpError(400, 'invalid-server-enabled');
          if (input.enabled && existing.transport === 'stdio' && existing.trust?.changed) throw new HttpError(409, 'mcp-trust-changed');
          if (input.enabled && existing.transport === 'remote') {
            try { await pinCustomRemoteMcp(existing, AbortSignal.timeout(5000)); }
            catch { throw new HttpError(400, 'mcp-network-address'); }
          }
          if (!store.customMcpServers().some(({ id, updatedAt }) => id === existing.id && updatedAt === existing.updatedAt)) {
            throw new HttpError(409, 'server-changed');
          }
          const { createdAt: _createdAt, updatedAt: _updatedAt, ...definition } = existing;
          store.saveCustomMcp({ ...definition, enabled: input.enabled });
          if (!input.enabled && existing.transport === 'stdio') runtime.remoteMcp?.revokeLocal(existing.id);
        } else if (input.action === 'create' || input.action === 'update') {
          const id = input.action === 'create' ? randomBytes(16).toString('hex') : existing!.id;
          try {
            const deniedTools = input.action === 'update' ? existing?.deniedTools ?? [] : [];
            const definitionInput = { ...input, deniedTools: input.oauth || input.transport === 'stdio'
              ? deniedTools : deniedTools.filter((tool) => customMcpTool.test(tool)) };
            const projectIDs = projects.map((project) => project.id);
            let definition: CustomMcp = input.transport === 'remote'
              ? validateCustomRemoteMcp(id, definitionInput, projectIDs)
              : validateCustomStdioMcp(id, definitionInput, projectIDs);
            if (definition.transport === 'remote') await pinCustomRemoteMcp(definition, AbortSignal.timeout(5000));
            if (existing && !store.customMcpServers().some((server) => server.id === existing.id && server.updatedAt === existing.updatedAt)) {
              throw new HttpError(400, 'server-changed');
            }
            mcpOAuth.configure(existing, definition, input.oauthClientId, input.oauthClientSecret);
            if (definition.transport === 'stdio') definition = trustedLocal(definition as CustomStdioMcp, existing);
            if (existing?.transport === 'stdio') runtime.remoteMcp?.revokeLocal(existing.id);
            store.saveCustomMcp(definition);
            changedId = id;
          } catch (error) {
            if (error instanceof WebMessageError) throw new HttpError(400, error.detail.code, error.detail.params);
            throw new HttpError(400, 'save-server-failed');
          }
        } else throw new HttpError(400, 'invalid-server-action');
        // Grants are read at each turn; every other change is applied to the running broker now.
        if (input.action !== 'grant') {
          if (input.action !== 'tool' && existing) invalidateMcp(existing.id);
          const connectId = changedId ?? (input.action === 'enable' && input.enabled === true ? existing?.id : undefined);
          if (connectId) await connectCustomMcp(connectId);
          else await applyCustomMcp();
        }
      }
      const servers = store.customMcpServers();
      const credentialNames = servers.flatMap(({ environment }) => environment.map(({ reference }) => reference));
      const configured = configuredCustomMcpCredentials(credentialNames, mcpCredentials?.readCredentials);
      const oauthStatuses = new Map(servers.map((server) => [server.id, oauthStatus(server)]));
      const baseRestartRequired = restartNeededMcp(servers);
      send(response, 200, {
        changedId,
        workspaces: store.customMcpWorkspaceGrants(),
        baseRestartRequired,
        restartRequired: baseRestartRequired || [...oauthStatuses.values()].some((status) => status?.needsRestart),
        servers: servers.map((server) => ({
          ...server, restartRequired: definitionChanged(server) || Boolean(oauthStatuses.get(server.id)?.needsRestart),
          baseRestartRequired: definitionChanged(server),
          oauthStatus: oauthStatuses.get(server.id),
          status: customMcpStatus(server),
          environment: server.environment.map(({ name, reference }) => ({ name, configured: configured.has(reference) })),
        })),
      });
      return;
    }
    if (path === '/api/settings/knowledge') {
      if (method === 'POST') {
        const { atlasUrl, toolbox } = await body(request);
        if (typeof atlasUrl !== 'string' || atlasUrl.length > 2048 || typeof toolbox !== 'boolean') {
          throw new HttpError(400, 'invalid-knowledge-settings');
        }
        const value = atlasUrl.trim();
        const url = value ? URL.parse(value) : null;
        if (value && (!url || !/^https:\/\//i.test(value) || url.username || url.password || /[\\\s]/.test(value))) {
          throw new HttpError(400, 'atlas-url');
        }
        store.saveKnowledgeSettings(url?.href ?? '', toolbox);
      }
      send(response, 200, store.knowledgeSettings());
      return;
    }
    if (path === '/api/settings/runtime' && method === 'GET') {
      const pin = JSON.parse(readFileSync(atRepo('config/opencode.pin.json'), 'utf8'));
      send(response, 200, { pin: pin.tag, version: runtime.version, compatible: runtime.version === pin.tag.slice(1),
        commit: pin.commit.slice(0, 12), openapi: pin.openapi.sha256.slice(0, 12),
        binary: pin.windowsX64.binarySha256.slice(0, 12),
        client: pin.client.integrity.slice(7, 19), health: 'ready',
        knowledgeConfigured: Boolean(runtime.knowledge), telegramConfigured: telegram.configured() });
      return;
    }
    if (path === '/api/jobs') {
      if (method === 'POST') {
        const input = await body(request);
        try { await telegram.action(input); }
        catch { throw new HttpError(422, 'job-update-failed'); }
      }
      const status = telegram.status();
      const legacy = status.schedules ? status : scheduled.legacy();
      send(response, 200, { ...status, schedules: (legacy.schedules ?? []).map(row => ({ ...row, type: 'bi' })),
        occurrences: legacy.occurrences, agentTasks: scheduled.status(), sources: status.sources.map(source => ({
        ...source,
        reasonDetail: typeof source.reason === 'string' && source.reason ? intakeReason(source.reason) : undefined,
      })) });
      return;
    }
    const agentTaskHistory = /^\/api\/jobs\/agent-tasks\/history(?:\/([a-f0-9-]+))?$/.exec(path);
    if (agentTaskHistory && method === 'GET') return send(response, 200, { history: scheduled.history(agentTaskHistory[1]) });
    if (path === '/api/jobs/agent-tasks/reviews' && method === 'GET') return send(response, 200, { history: scheduled.history(undefined, true) });
    if (path === '/api/jobs/agent-tasks' && method === 'POST') {
      const input = await body(request);
      if (input.action === 'options') return send(response, 200, scheduled.options());
      if (input.action === 'save') return send(response, 200, scheduled.save(input));
      if (input.action === 'state') scheduled.state(input);
      else throw new HttpError(422, 'scheduled-task-invalid');
      return send(response, 200, { updated: true });
    }
    const source = path.match(/^\/api\/jobs\/source\/(-?\d+)$/);
    if (source && method === 'GET') {
      const bytes = telegram.source(Number(source[1]));
      if (!bytes) throw new HttpError(404, 'source-not-found');
      response.writeHead(200, { 'Content-Type': 'application/octet-stream',
        'Content-Disposition': 'attachment; filename="telegram-source.bin"' }).end(bytes);
      return;
    }
    const documents = '/api/knowledge/bi-documents';
    if (extraction && path.startsWith(documents + '/')) {
      const route = path.slice(documents.length);
      const file = /^\/file\/([a-f0-9]{64})\/([01])$/.exec(route);
      const run = /^\/runs\/([a-f0-9-]{36})$/.exec(route);
      if (method === 'GET' && route === '/schemas') {
        send(response, 200, { choices: extraction.choices() });
      } else if (method === 'GET' && route === '/runs') {
        send(response, 200, { runs: extraction.recent() });
      } else if (method === 'GET' && run && uuid.test(run[1])) {
        const status = extraction.status(run[1]);
        if (!status) throw new HttpError(404, 'bi-document-not-found');
        send(response, 200, status);
      } else if (method === 'POST' && route === '/schemas') {
        const { folder } = await body(request);
        try { send(response, 200, await extraction.importSchemas(folder)); }
        catch { throw new HttpError(422, 'bi-document-import'); }
      } else if (method === 'POST' && (route === '/link' || file)) {
        if (receivingBiDocument || extraction.busy()) throw new HttpError(409, 'bi-document-busy');
        receivingBiDocument = true;
        try {
          let status;
          if (file) {
            status = extraction.start(await receiveBiDocument(request), file[1], file[2] === '1');
          } else {
            const { url, schema, allowModel } = await body(request);
            if (typeof url !== 'string' || typeof allowModel !== 'boolean') throw new HttpError(422, 'bi-document-input');
            status = extraction.start({ url }, schema, allowModel);
          }
          send(response, 202, status);
        } catch (error) {
          if (error instanceof HttpError) throw error;
          throw new HttpError(422, 'bi-document-input');
        } finally { receivingBiDocument = false; }
      } else throw new HttpError(404, 'route-not-found');
      return;
    }
    const contactExport = /^\/api\/business-cards\/contacts\.(vcf|csv)$/.exec(path);
    if (contactExport && method === 'GET') {
      if (!enabledPreviews().includes('workflows')) throw new HttpError(404, 'route-not-found');
      const people = store.businessCards().contacts();
      const vcard = contactExport[1] === 'vcf';
      const data = Buffer.from(vcard ? contactsVCard(people) : contactsCsv(people), 'utf8');
      sendDownload(response, { name: `contacts-${new Date().toISOString().slice(0, 10)}.${contactExport[1]}`, data,
        sha256: createHash('sha256').update(data).digest('hex') }, vcard ? 'text/vcard; charset=utf-8' : 'text/csv; charset=utf-8');
      return;
    }
    if (path === '/api/business-cards/reviews') {
      if (!enabledPreviews().includes('workflows')) throw new HttpError(404, 'route-not-found');
      const cards = store.businessCards();
      if (method === 'GET') send(response, 200, { reviews: cards.proposals() });
      else {
        const { id, action } = await body(request);
        send(response, 200, cards.decide(id, action));
      }
      return;
    }
    if (runtime.knowledge && path === '/api/knowledge/review-sources' && method === 'POST') {
      send(response, 200, await uploadReviewSource(runtime.knowledge.reviewStore, request));
      return;
    }
    const workflowSource = /^\/api\/knowledge\/workflow-source\/([a-z][a-z0-9-]{0,63})\/([a-f0-9]{64})$/.exec(path);
    if (workflowSource && method === 'GET') {
      const data = runtime.knowledge?.reviewStore.workflowCardSource(workflowSource[1], workflowSource[2]);
      if (!data) throw new HttpError(404, 'source-not-found');
      response.setHeader('Cache-Control', 'no-store');
      sendDownload(response, { name: `note-${workflowSource[2].slice(0, 12)}.zip`, data, sha256: sha256(data) }, 'application/zip');
      return;
    }
    if (extraction && path === '/api/knowledge/conversion-passage' && method === 'POST') {
      try { send(response, 200, extraction.editedPassage((await body(request, 4096)).locator)); }
      catch { throw new HttpError(422, 'review-failed'); }
      return;
    }
    if (extraction && path === '/api/knowledge/card-markdown/preview' && method === 'POST') {
      const { markdown } = await body(request, 1024 * 1024);
      const parsed = parseCardMarkdown(markdown);
      if ('errors' in parsed) send(response, 200, parsed);
      else {
        const { type, title, domain, fields, body, quotes } = parsed.card;
        send(response, 200, { card: { type, title, domain, fields, body, quotes } });
      }
      return;
    }
    if (extraction && path === '/api/knowledge/reviews/card-markdown' && method === 'POST') {
      const input = await body(request, 256 * 1024);
      const client = new AbortController();
      response.once('close', () => client.abort());
      try {
        const review = knowledgeStore?.reviewStatus(String(input.id));
        const result = await (builderFor(String(review?.vault)) ?? extraction).reviewMarkdown(input, client.signal);
        if (!response.destroyed) send(response, 200, result);
      } catch { throw new HttpError(422, 'review-failed'); }
      return;
    }
    if (runtime.knowledge && path === '/api/knowledge/reviews/card-decisions' && method === 'POST') {
      const input = await body(request, 4 * 1024 * 1024);
      try {
        if (typeof input.edit !== 'number' || !Number.isSafeInteger(input.edit) || input.edit < 0) throw new Error('Invalid draft version');
        send(response, 200, runtime.knowledge.reviewStore.decideReviewCards(String(input.id), input.edit, input.cards, input.decision));
      } catch { throw new HttpError(422, 'review-failed'); }
      return;
    }
    if (runtime.knowledge && path === '/api/knowledge/reviews') {
      const reviewStore = runtime.knowledge.reviewStore;
      if (method === 'GET') {
        send(response, 200, { reviews: (reviewStore.reviews() as { vault?: unknown; publication?: unknown }[])
          .map(row => withLocalEdition(localEditions, row, row.vault, knowledgeReaders)), ...reviewStore.reconciliation() });
      } else {
        const input = await body(request);
        try {
          if (input.action === 'propose' || input.action === 'stage-change' && (input.draft as Candidate)?.vault?.kind === 'bi') {
            const client = new AbortController();
            response.once('close', () => client.abort());
            const result = await telegram.reviewBi(input, client.signal);
            if (!response.destroyed) send(response, 200, result);
          } else if (input.action === 'run' || input.action === 'stage' && (input.draft as Candidate)?.vault?.kind === 'bi') {
            const id = typeof input.id === 'string' ? input.id : '';
            await telegram.runBi(id, input.action === 'stage' ? input.draft as Candidate : undefined);
            send(response, 200, { id });
          } else if (input.action === 'card-domain' || (input.action === 'compare' && input.domains === true)) {
            const id = String(input.id);
            const review = reviewStore.reviewStatus(id);
            if (!review) throw new Error('Review is unavailable');
            const comparison = reviewStore.compareReview(id, true);
            const builder = builderFor(String(review.vault));
            const domains = comparison.domains && (builder?.domains(String(review.vault), undefined, comparison.domains) ?? comparison.domains);
            if (input.action === 'card-domain') {
              const selected = domains?.find(({ id }) => id === input.domain);
              if (!selected || typeof input.edit !== 'number') throw new Error('Unknown review domain');
              reviewStore.setReviewDomain(id, input.edit, String(input.card), { ...selected, basis: 'owner' });
              send(response, 200, { id });
            } else send(response, 200, { ...comparison, domains, conversionWarnings: builder?.reviewConversionWarnings(id) });
          } else if (input.action === 'progress') {
            const id = String(input.id);
            send(response, 200, withLocalEdition(localEditions, reviewAction(reviewStore, input) as { publication?: unknown },
              reviewStore.reviewStatus(id)?.vault, knowledgeReaders));
          } else if (input.action === 'use-locally') {
            // 「在這台 OEP 使用」: the same reviewed edition as Publish, kept out of Git publishing and the marketplace.
            // Main and the assistant that asked for the build can choose it at once (field report on 1.0.35).
            const id = String(input.id);
            const result = publishReviewEdition(reviewStore, localEditions, id, true);
            send(response, 200, { ...result, assistants: grantKnowledgeUse(store, result.vault, reviewBuilder(store, id)) });
          } else {
            const result = input.action === 'publish' ? publishReviewEdition(reviewStore, localEditions, String(input.id), false, announceEdition) :
              reviewAction(reviewStore, input);
            if (input.action === 'publish') void knowledgeGit?.afterLocalPublish();
            if (input.action === 'publish' && typeof input.id === 'string') {
              const parent = store.delegations.publicationParent(input.id);
              if (parent?.parentStore === 'web') events.notify(parent.parentSessionId, 'delegation');
            }
            send(response, 200, result);
          }
        }
        catch { throw new HttpError(422, 'review-failed'); }
      }
      return;
    }
    if (runtime.knowledge && path === '/api/knowledge/benchmarks' && method === 'POST') {
      const { vault, name, questions } = await body(request);
      if (typeof vault !== 'string') throw new HttpError(400, 'select-knowledge-base');
      const knowledge = runtime.knowledge.reviewStore;
      if (name !== undefined) {
        const parsed = questions === null ? null : benchmarkQuestions(questions);
        if (typeof name !== 'string' || !name.trim() || name.length > 80 || name === '合成標準題集' || parsed === undefined) {
          throw new HttpError(400, 'invalid-question-set');
        }
        if (knowledge.snapshot(vault)?.portableImport) throw new HttpError(409, 'knowledge-import-changed');
        knowledge.saveBenchmark(vault, name, parsed);
      }
      const sets = knowledge.benchmarkSets(vault);
      if (!sets) throw new HttpError(404, 'knowledge-base-not-found');
      send(response, 200, { aliases: [...runtime.knowledge.benchmarks.keys()], sets: [
        { name: '合成標準題集', questions: goldFixture().questions, builtIn: true }, ...sets,
      ] });
      return;
    }
    if (runtime.knowledge && path === '/api/knowledge/benchmark-question' && method === 'POST') {
      const { vault, alias, name, id, revision } = await body(request);
      const benchmark = typeof alias === 'string' && runtime.knowledge.benchmarks.get(alias);
      const knowledge = runtime.knowledge.reviewStore;
      if (typeof vault !== 'string' || !benchmark) throw new HttpError(400, 'select-knowledge-base-and-model');
      const sets = knowledge.benchmarkSets(vault);
      const questions = name === '合成標準題集' && vault === 'oep-synthetic-demo' ? goldFixture().questions :
        sets?.find((set) => set.name === name)?.questions;
      const item = questions?.find((question) => question.id === id);
      const input = item && parseAsk({ vault, question: item.query });
      const active = knowledge.overview().find((entry) => entry.id === vault);
      if (!input || !active?.ready || active.revision !== revision) {
        throw new HttpError(409, 'quality-run-unavailable');
      }
      const client = new AbortController();
      response.once('close', () => client.abort());
      if (benchmarksInFlight >= 2) throw new HttpError(429, 'quality-busy');
      const start = performance.now();
      const available = item.class === 'answerable' ? knowledge.retrieve(vault, item.query)?.passages ?? [] : [];
      const recall = item.class === 'answerable' && item.evidence.length
        ? item.evidence.filter((id) => available.some((passage) => passage.id === id)).length / item.evidence.length : null;
      benchmarksInFlight++;
      const result = await benchmark.ask(input, AbortSignal.any([client.signal, AbortSignal.timeout(76_000)]))
        .finally(() => { benchmarksInFlight--; });
      if (response.destroyed) return;
      const hits = result.state === 'verified' ? result.citations.map(({ passageID }) => passageID) : [];
      const answerable = item.class === 'answerable';
      const unsupported = result.state === 'verified' && (!answerable || hits.some((id) => !item.evidence.includes(id)));
      const usable = result.state === 'verified' && answerable && !unsupported && Boolean(item.answer) &&
        result.answer.toLowerCase().includes(item.answer!.toLowerCase()) && item.evidence.every((id) => hits.includes(id));
      const snapshot = result.state === 'verified' && knowledge.snapshot(vault, result.revision);
      const reproducible = result.state === 'verified' && snapshot ? result.citations.filter((citation) => {
        const passage = snapshot.passages.find((row) => row.id === citation.passageID);
        const source = snapshot.sources.find((row) => row.id === citation.sourceId);
        return passage?.sourceId === source?.id && source?.ref === citation.source && source.version === citation.sourceVersion &&
          passage?.sha256 === citation.sha256 && passage.locator === citation.locator && passage.text === citation.context &&
          passage.text.includes(citation.quote);
      }).length : 0;
      const abstained = !answerable && result.state === 'abstain' && ['no-evidence', 'unsupported', 'invalid-citation'].includes(result.reason);
      send(response, 200, { result, usable, abstained, unsupported, reproducible, recall, citations: hits.length, elapsedMs: Math.round(performance.now() - start) });
      return;
    }
    if (runtime.knowledge && path === '/api/knowledge/demo' && method === 'POST') {
      const { load } = await body(request);
      if (typeof load !== 'boolean') throw new HttpError(400, 'invalid-sample-action');
      const { snapshot } = goldFixture();
      snapshot.vault = { ...snapshot.vault, id: 'oep-synthetic-demo', title: '知識庫示範（合成資料）' };
      snapshot.schema.document.synthetic = true;
      snapshot.schema.sha256 = sha256(canonical(snapshot.schema.document));
      try { runtime.knowledge.reviewStore.setDemo(snapshot, load); }
      catch { throw new HttpError(409, 'sample-conflict'); }
      send(response, 200, { loaded: load, vault: snapshot.vault.id });
      return;
    }
    if (runtime.knowledge && path === '/api/knowledge/browse' && method === 'POST') {
      const input = await body(request);
      const { vault } = input;
      if (typeof vault !== 'string' || vault.length > 192 ||
          Object.values(input).some((value) => typeof value === 'string' && value.length > 500)) {
        throw new HttpError(400, 'invalid-card-query');
      }
      const result = runtime.knowledge.reviewStore.browse(vault, input);
      if (!result) throw new HttpError(404, 'no-browsable-data');
      // Display-only HTML attachments of the active edition: received with a subscription or published here.
      const attached = libraryAttachments(vault);
      const card = typeof input.card === 'string' ? attached.find(({ target }) => target === 'card:' + input.card) : undefined;
      const dashboards = typeof input.card === 'string' ? [] : attached.filter(({ target }) => target.startsWith('dashboard:'));
      send(response, 200, card || dashboards.length ? { ...result, attachments: { card: card ?? null, dashboards } } : result);
      return;
    }
    if (runtime.knowledge && path === '/api/knowledge/attachment' && method === 'POST') {
      const { vault, target } = await body(request);
      if (typeof vault !== 'string' || vault.length > 192 || typeof target !== 'string' ||
          !libraryAttachments(vault).some(item => item.target === target)) throw new HttpError(404, 'file-not-found');
      const stored = attachmentStore!.read(vault, libraryEdition(vault)!, target);
      if (!stored) throw new HttpError(404, 'file-not-found');
      send(response, 200, { name: stored.name, base64: stored.bytes.toString('base64') });
      return;
    }
    if (runtime.knowledge && path === '/api/knowledge/rebuild' && method === 'POST') {
      const { confirmed } = await body(request);
      if (confirmed !== true) throw new HttpError(400, 'confirm-index-rebuild');
      send(response, 200, { rebuilt: runtime.knowledge.reviewStore.rebuild() });
      return;
    }
    if (runtime.knowledge && path === '/api/knowledge/vaults' && method === 'GET') {
      const names = gitRemoteNames();
      const sourceImports = new Map(knowledgeSources?.imports().map(({ vault, ...provenance }) => [vault, provenance]));
      send(response, 200, { vaults: runtime.knowledge.overview().map((vault) => {
        const classification = knowledgeStore?.vaultClassification(vault.id)?.label;
        const benchmarkScore = vault.benchmarkScore ?? (vault.kind === 'bi' ? builderFor(vault.id)?.publishedBenchmarkScore(vault.id, vault.revision) : undefined);
        const kind = editionKind(vault.id, vault.revision);
        return { ...vault, classification, benchmarkScore, gitRemote: names.get(vault.id), sourceProvenance: sourceImports.get(vault.id),
          ...(kind === 'local' && { localEdition: true }), ...(kind === 'imported' && { importedEdition: true }) };
      }) });
      return;
    }
    if (runtime.knowledge && path === '/api/knowledge/use-here' && method === 'POST') {
      // 「在這台 OEP 使用」 for an installed (published, imported or local) knowledge base: the edition is already on this
      // OEP, so no second edition is made; Main can choose it, and the answer lists who can.
      const { vault, ...extra } = await body(request, 1024);
      if (typeof vault !== 'string' || !identifier.test(vault) || Object.keys(extra).length) throw new HttpError(400, 'select-knowledge-base');
      if (!runtime.knowledge.overview().some(({ id }) => id === vault)) throw new HttpError(404, 'knowledge-base-not-found');
      send(response, 200, { vault, assistants: grantKnowledgeUse(store, vault) });
      return;
    }
    if (knowledgeStore && path === '/api/knowledge/introduction' && method === 'POST') {
      const { vault, revision, introduction, ...extra } = await body(request, 32768);
      if (typeof vault !== 'string' || !identifier.test(vault) || typeof revision !== 'string' || !identifier.test(revision) ||
          Object.keys(extra).length) throw new HttpError(400, 'knowledge-introduction-invalid');
      let value;
      try { value = knowledgeIntroduction(introduction); }
      catch { throw new HttpError(400, 'knowledge-introduction-invalid'); }
      if (!knowledgeStore.setIntroduction(vault, revision, value)) throw new HttpError(409, 'knowledge-import-changed');
      return send(response, 200, { introduction: value });
    }
    if (runtime.knowledge && path === '/api/knowledge/ask' && method === 'POST') {
      const input = parseAsk(await body(request));
      if (!input) throw new HttpError(400, 'invalid-knowledge-question');
      const client = new AbortController();
      response.once('close', () => client.abort());
      const result = await runtime.knowledge.ask.ask(input, AbortSignal.any([client.signal, AbortSignal.timeout(76_000)]));
      const kind = 'revision' in result && result.revision ? editionKind(input.vault, result.revision) : undefined;
      if (!response.destroyed) send(response, 200, kind ? { ...result, edition: knowledgeEditionLabel(kind) } : result);
      return;
    }
    if (path === '/api/stop' && method === 'POST') {
      response.once('finish', requestStop);
      send(response, 202, { state: 'stopping' });
      return;
    }
    let project = projects[0].id as typeof projects[number]['id'];
    let agentID = 'main';
    let workspaceID: string;
    let agentScoped = false;
    if (agentPath) {
      const scope = /^\/api\/agents\/([a-z\d_-]{1,80})\/workspaces\/([a-z\d_-]{1,80})\/(sessions(?:\/.*)?)$/.exec(path);
      if (!scope) throw new HttpError(404, 'agent-not-found');
      [, agentID, workspaceID] = scope;
      if (externalProvider(agentID)) throw new HttpError(404, 'agent-not-found');
      const workspace = store.agentWorkspaces(agentID).find(({ id }) => id === workspaceID);
      if (!workspace) throw new HttpError(404, 'agent-workspace-not-found');
      if (workspace.layout === 'legacy_secondary') project = 'secondary';
      path = '/api/' + scope[3];
      agentScoped = true;
    } else if (path.startsWith('/api/projects/')) {
      const [, , , projectID, ...rest] = path.split('/');
      const match = projects.find(({ id }) => id === projectID);
      if (!match || rest[0] !== 'sessions') throw new HttpError(404, 'project-not-found');
      project = match.id;
      path = '/api/' + rest.join('/');
    }
    workspaceID ??= legacyWorkspace(project);
    if (path === '/api/sessions' && method === 'GET') {
      send(response, 200, [...sessions.values()].filter((session) => sessionOwner(session, agentID, workspaceID)).map(publicSession));
      return;
    }
    if (path === '/api/sessions' && method === 'POST') {
      const input = await body(request);
      if (input.agent !== undefined && input.agent !== 'inspector' && input.agent !== 'workbook') throw new HttpError(400, 'invalid-assistant');
      const profile = store.executionProfile(agentID, workspaceID);
      if (!profile) throw new HttpError(409, 'agent-inactive');
      const client = new AbortController();
      response.once('close', () => client.abort());
      const provider = store.agentModelSource(agentID);
      const suggested = profile.defaultModel && runtime.aliases.includes(profile.defaultModel) ? profile.defaultModel : runtime.alias;
      const fallback = provider === 'gateway' ? { provider, model: suggested } : store.assistantHelperModel(agentID, provider) ?? { provider, model: null };
      const selection = input.modelSelection !== undefined ? approvedSelection(input.modelSelection, true) : input.freezeModel === true ? fallback : undefined;
      const alias = selection?.provider === 'gateway' ? approvedAlias(selection.model) : input.alias === undefined ? undefined : approvedAlias(input.alias);
      const session = await chat.create('inspector', project, alias, undefined, agentScoped ? { agentId: agentID, workspaceID } : undefined,
        AbortSignal.any([client.signal, AbortSignal.timeout(30_000)]), undefined, undefined, selection);
      sessions.set(session.id, session);
      upstreamIDs.set(session.upstreamID, session.id);
      send(response, 201, publicSession(session));
      return;
    }
    const [, key, group, id, resource, item, extra, trailing] = path.split('/');
    const session = key === 'api' && group === 'sessions' && uuid.test(id ?? '') ? sessions.get(id) : undefined;
    if (!session || !sessionOwner(session, agentID, workspaceID) || trailing !== undefined ||
        (extra !== undefined && extra !== 'preview' && !(resource === 'references' && extra === 'document') &&
          !(extra === 'render' && (resource === 'references' || resource === 'attachments' || resource === 'artifacts')) &&
          (resource !== 'external-files' || !/^\d{1,3}$/.test(extra)) &&
          !(resource === 'workflow-preview' && /^[a-z\d._-]+$/.test(extra)))) {
      throw new HttpError(404, 'session-route-not-found');
    }
    const execution = store.executionProfile(agentID, workspaceID);
    if (method === 'POST' && !execution) {
      throw new HttpError(409, 'agent-inactive');
    }
    if (resource === 'workflow-preview') {
      if (!enabledPreviews().includes('workflows')) throw new HttpError(404, 'route-not-found');
      const linked = (run: unknown): run is string => typeof run === 'string' && uuid.test(run) &&
        store.workflowStore().hasChatPreview(id, run);
      if (method === 'GET' && linked(item) && extra) {
        const bytes = workflows.download(item, extra, 'preview');
        response.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': bytes.length,
          'Content-Disposition': `attachment; filename="${extra}"` }).end(bytes);
        return;
      }
      if (method !== 'POST' || item !== undefined) throw new HttpError(404, 'session-route-not-found');
      const { action, id: workflow, digest, parameters, run, prompt } = await body(request);
      const notify = () => events.notify(id);
      const preview = { session: id, notify };
      const invoke = (operation: string, input: Record<string, unknown>) => capabilities(
        `/api/capabilities/workflows/${operation}`, request, () => Promise.resolve(input), new AbortController().signal, undefined, preview);
      if (action === 'start') {
        send(response, 202, await invoke('preview', { id: workflow, digest, parameters, assistant: agentID }));
      } else if (action === 'resume' && linked(run)) {
        send(response, 202, await invoke('resume', { run, prompt, parameters }));
      } else if (action === 'approve' && linked(run)) {
        const result = await invoke('approve', { id: workflows.run(run).workflow_id, preview: run });
        notify();
        send(response, 200, result);
      } else throw new HttpError(404, 'workflow-unavailable');
      return;
    }
    const references = chat.references!;
    const referenceView = (file: ReturnType<typeof references.list>[number]) =>
      publicReference(file, store.external.workspace(workspaceID), references.confidential(file.path, file.git ? file : undefined));
    if (resource === 'attach-git' && method === 'POST' && item === undefined && extra === undefined) {
      const source = parseGitReference(await body(request));
      if ([source.url, source.branch].some(value => value && runtime.redact(value) !== value)) {
        throw new HttpError(400, 'assistant-credentials');
      }
      if (process.platform !== 'win32') throw new HttpError(503, 'reference-unavailable');
      const client = new AbortController();
      response.once('close', () => client.abort());
      const location = store.assistantProjects?.location(agentID);
      const ownRepository = location?.repo_url === source.url;
      const credential = ownRepository && location.credential_ref && isHttpsRepo(source.url)
        ? projectSecrets.read(location.credential_ref) as { username?: unknown; token?: unknown } | undefined : undefined;
      const classification = ownRepository && store.assistantProjects?.get(agentID)?.classification === 'confidential' ? 'confidential' : 'unclassified';
      const live = () => sessions.has(id) && Boolean(store.executionProfile(agentID, workspaceID));
      const file = await gitReferences.attach(source, projectCredential(credential?.username, credential?.token), client.signal,
        (folder, signal) => references.attachGit(id, folder, source, classification, live, signal));
      events.notify(id);
      if (!response.destroyed) send(response, 201, { references: [referenceView(file)] });
      return;
    }
    if (resource === 'attach-local' && method === 'POST' && item === undefined && extra === undefined) {
      const input = await body(request);
      const { picker, locale, paths } = input;
      const fields = Object.keys(input).length;
      const client = new AbortController();
      response.once('close', () => client.abort());
      const access = {
        signal: client.signal, live: () => sessions.has(id) && Boolean(store.executionProfile(agentID, workspaceID)),
        // Labels no longer keep a file from becoming an attachment (owner directive 2026-11-30).
        confidential: (_file: ReturnType<typeof references.list>[number]) => false,
        audit: uploadAudit, diagnostics: uploadDiagnostics(agentID),
      };
      const selected = fields === 2 && (picker === 'file' || picker === 'folder') && (locale === 'en' || locale === 'zh-TW')
        ? await references.choose(picker, locale, client.signal,
          (paths) => attachLocalFiles(chat, session, paths, access, picker === 'folder'))
        : fields === 1 && Array.isArray(paths) && paths.length && paths.every((path) => typeof path === 'string')
          ? await attachLocalFiles(chat, session, paths, access)
          : undefined;
      if (!selected) throw new HttpError(400, 'reference-unavailable');
      const { uploads, local, failures } = selected;
      const added = Boolean(uploads.length || local.length);
      if (added) events.notify(id);
      if (!response.destroyed) send(response, added ? 201 : 200, { uploads, references: local.map(referenceView), failures });
      return;
    }
    if (resource === 'references') {
      if (item && uuid.test(item)) {
        const file = references.get(id, item);
        if (!file) throw new HttpError(404, 'reference-not-found');
        if (method === 'GET' && extra === 'document') {
          const stop = new AbortController();
          response.once('close', () => stop.abort());
          const data = await references.readDocument(id, file, stop.signal);
          if (!response.destroyed) sendDocumentPreview(response, data, file.mime === 'application/pdf');
          return;
        }
        if (method === 'POST' && extra === 'render') {
          await body(request, 256);
          const stop = new AbortController();
          response.once('close', () => { if (!response.writableFinished) stop.abort(); });
          const data = await references.readOffice(id, file, stop.signal);
          const result = await officePreviews.render(file.name, data, stop.signal);
          if (!response.destroyed) send(response, 200, officeView(csrf, result));
          return;
        }
        if (method === 'GET' && extra === 'preview') {
          const signal = new AbortController();
          response.once('close', () => signal.abort());
          const preview = await references.read(id, file, { reference: item, ...(file.directory && { list: true }) }, signal.signal);
          if (!response.destroyed) send(response, 200, preview);
          return;
        }
        if (method !== 'POST' || extra !== undefined) throw new HttpError(404, 'route-not-found');
        const { action, classification, revision } = await body(request);
        if (!sessions.has(id)) throw new HttpError(404, 'session-not-found');
        if (action === 'open') {
          await references.openExplorer(id, file);
          send(response, 200, {});
          return;
        }
        if (revision !== file.revision) throw new HttpError(409, 'reference-changed');
        if (action === 'remove') {
          references.remove(id, file);
          send(response, 200, {});
        } else if (action === 'classify' && labelInput(classification)) {
          send(response, 200, referenceView(references.classify(id, file, classification)));
        } else if (action === 'reconfirm') {
          send(response, 200, referenceView(await references.reconfirm(id, file, () => sessions.has(id))));
        } else throw new HttpError(400, 'reference-unavailable');
        events.notify(id);
        return;
      }
      if (method !== 'POST' || item !== undefined || extra !== undefined) throw new HttpError(404, 'route-not-found');
      const input = await body(request);
      const signal = new AbortController();
      response.once('close', () => signal.abort());
      const live = () => sessions.has(id) && Boolean(store.executionProfile(agentID, workspaceID));
      const fields = Object.keys(input);
      const { picker, locale, paths, folder } = input;
      const files = fields.length === 2 && (picker === 'file' || picker === 'folder') && (locale === 'en' || locale === 'zh-TW')
        ? await references.pick(id, picker, locale, signal.signal, live)
        : fields.length === 1 && Array.isArray(paths) && paths.every((path) => typeof path === 'string')
          ? await references.attach(id, paths, live, signal.signal)
          : fields.length === 1 && typeof folder === 'string' &&
              store.agentWorkspaces(agentID).find(({ id }) => id === workspaceID)?.folders.includes(folder)
            ? await references.attach(id, [folder], live, signal.signal, true)
            : undefined;
      if (!files) throw new HttpError(400, 'reference-unavailable');
      if (files.length) events.notify(id);
      if (!response.destroyed) send(response, files.length ? 201 : 200, { references: files.map(referenceView) });
      return;
    }
    if (resource === 'external-sources' && extra === undefined) {
      if (item === undefined && method === 'GET') {
        const workspace = store.agentWorkspaces(agentID).find(({ id }) => id === workspaceID)!;
        send(response, 200, { workspace: { id: workspaceID, classification: store.external.workspace(workspaceID),
          folders: folderChoices(workspace.folders) }, sources: externalSources.list(session) });
      } else if (item === undefined) {
        const sourceId = externalSources.register(session, sourceInput(await body(request)));
        send(response, 201, externalSources.inspect(session, sourceId));
      } else if (uuid.test(item) && method === 'POST') {
        const { sha256, classification, ...extra } = await body(request);
        if (!hashInput(sha256) || !labelInput(classification) || Object.keys(extra).length) throw invalidExternal();
        send(response, 200, externalSources.classify(session, item, sha256, classification));
      } else throw invalidExternal();
      return;
    }
    if (method === 'POST' && resource === 'external-snapshot' && item === undefined && extra === undefined) {
      const { runId, provider, taskId, inputs, specialistId } = snapshotInput(await body(request));
      external.requiresReady(provider);
      const { id: publicInputId, digest } = store.delegations.atomic(() => externalSources.create(session, runId, provider, taskId, inputs));
      send(response, 201, { publicInputId, digest, specialistId });
      return;
    }
    if (method === 'POST' && resource === 'artifacts' && item && uuid.test(item) && extra === 'render') {
      await body(request, 256);
      const output = chat.download(session, item);
      const stop = new AbortController();
      response.once('close', () => { if (!response.writableFinished) stop.abort(); });
      const result = await officePreviews.render(output.name, output.data, stop.signal);
      if (!response.destroyed) send(response, 200, officeView(csrf, result));
      return;
    }
    if (method === 'GET' && resource === 'artifacts' && item && uuid.test(item)) {
      if (extra === 'preview') {
        const output = chat.download(session, item);
        const projection = await convertWorkbook(output.data);
        response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }).end(projection);
      } else download(response, chat, session, item);
      return;
    }
    if (method === 'GET' && resource === 'external-files' && item && uuid.test(item) && /^\d{1,3}$/.test(extra ?? '')) {
      let output;
      try { output = chat.externalFile(session, item, Number(extra)); }
      catch { throw new HttpError(409, 'external-changed'); }
      if (!output) throw new HttpError(404, 'file-not-found');
      sendDownload(response, output, /\.pdf$/i.test(output.name) ? 'application/octet-stream' : 'text/plain; charset=utf-8');
      return;
    }
    if (resource === 'attachments' && item && uuid.test(item)) {
      if (method === 'POST' && extra === 'render') {
        await body(request, 256);
        const output = chat.attachments.read(id, chat.workspace(session), item, false);
        const stop = new AbortController();
        response.once('close', () => { if (!response.writableFinished) stop.abort(); });
        const result = await officePreviews.render(output.name, output.data, stop.signal);
        if (!response.destroyed) send(response, 200, officeView(csrf, result));
        return;
      }
      if (method === 'GET') {
        const output = chat.attachments.read(id, chat.workspace(session), item, extra === 'preview');
        if (extra === 'preview') {
          if (isAttachmentImage(output.mime)) response.writeHead(200, { 'Content-Type': output.mime }).end(output.data);
          else sendDocumentPreview(response, output.data, output.mime === 'application/pdf');
        } else sendDownload(response, output);
        return;
      }
      if (extra === undefined) {
        await body(request);
        if (!sessions.has(id) || !store.attachment(id, item)) throw new HttpError(404, 'attachment-not-found');
        const latest = store.turns(id).at(-1);
        if (latest && !['verified', 'failed', 'cancelled'].includes(latest.state)) {
          throw new HttpError(409, 'attachment-remove-busy');
        }
        chat.attachments.remove(id, chat.workspace(session), item);
        events.notify(id);
        send(response, 200, { removed: true });
        return;
      }
    }
    if (method === 'POST' && resource === 'path-requests' && item && uuid.test(item) && extra === undefined) {
      // The owner's Deny on an external helper's request to read outside the project. Allow is a turn with grantPath.
      const { decision, ...fields } = await body(request, 256);
      if (decision !== 'deny' || Object.keys(fields).length) throw new HttpError(400, 'invalid-message');
      send(response, 200, chat.denyPathRequest(session, item));
      return;
    }
    if (method === 'POST' && resource === 'delegation-path-requests' && item && uuid.test(item) && extra === undefined) {
      // The owner's answer, on the delegation card, to a helper's request to read outside the project (2026-12-09).
      const { decision, ...fields } = await body(request, 256);
      if (decision !== 'allow' && decision !== 'deny' || Object.keys(fields).length || !execution) throw new HttpError(400, 'invalid-message');
      send(response, 200, chat.answerDelegationPath(session, item, decision === 'allow') ?? {});
      return;
    }
    // A terminal card's run (owner request 2026-12-11): its output so far, or the owner's Stop.
    if (resource === 'commands' && item && uuid.test(item) && extra === undefined) {
      if (method === 'GET') send(response, 200, cardCommands.view(id, item));
      else {
        const input = await body(request, 256);
        if (input.action !== 'stop' || Object.keys(input).length !== 1) throw new HttpError(400, 'invalid-json');
        send(response, 200, cardCommands.stop(id, item));
      }
      return;
    }
    if (item !== undefined || extra !== undefined) throw new HttpError(404, 'route-not-found');
    if (method === 'POST' && resource === 'knowledge-ask' && runtime.knowledge) {
      const input = parseAsk(await body(request));
      if (!input) throw new HttpError(400, 'invalid-knowledge-question');
      const client = new AbortController();
      response.once('close', () => client.abort());
      const result = await chat.askKnowledge(input, AbortSignal.any([client.signal, AbortSignal.timeout(76_000)]), session);
      if (!response.destroyed) send(response, 200, result);
      return;
    }
    if (method === 'POST' && (resource === 'rename' || resource === 'remove')) {
      const input = await body(request);
      if (!sessions.has(id)) throw new HttpError(404, 'session-not-found');
      if (resource === 'rename') {
        const title = typeof input.title === 'string' ? input.title.trim() : '';
        if (!title || title.length > 80) throw new HttpError(400, 'invalid-session-name');
        store.renameSession(id, title);
        session.title = title;
      } else {
        if (input.decision === 'reject') {
          store.decideSessionRemoval(id, 'reject');
          send(response, 200, publicSession(session));
          return;
        }
        if (input.decision !== undefined && input.decision !== 'accept') throw new HttpError(400, 'invalid-delete-choice');
        const latest = store.turns(id).at(-1);
        if (latest && latest.state !== 'verified' && latest.state !== 'failed' && latest.state !== 'cancelled') {
          throw new HttpError(409, 'session-delete-busy');
        }
        if (chat.modelSwitchPending(id)) throw new HttpError(409, 'model-changing');
        store.decideSessionRemoval(id, 'accept');
        // Card runs end first, so none still writes in the folder; then Main's terminal work folder goes with the
        // conversation, and startup removes it if this fails (DECISIONS 2026-12-10).
        cardCommands.discard(id);
        chat.discardTerminalWorkFolder(session);
        chat.forgetConversation(id);
        sessions.delete(id);
        events.forget(id);
        upstreamIDs.delete(session.upstreamID);
      }
      send(response, 200, publicSession(session));
      return;
    }
    if (method === 'POST' && resource === 'model') {
      const input = await body(request);
      if (Object.keys(input).length !== 1) throw new HttpError(400, 'select-model');
      const selection = input.selection === undefined ? undefined : approvedSelection(input.selection);
      const alias = selection ? selection.provider === 'gateway' ? approvedAlias(selection.model) : session.alias : approvedAlias(input.alias);
      if (!sessions.has(id)) throw new HttpError(404, 'session-not-found');
      send(response, 200, await chat.switchModel(session, alias, selection));
      return;
    }
    if (method === 'POST' && resource === 'read-project-file') {
      const input = await body(request);
      const folder = store.agentWorkspaces(agentID).find(({ id }) => id === workspaceID)?.folders.find((path) => path === input.folder);
      if (!folder || typeof input.file !== 'string' || !sessions.has(id)) throw new HttpError(404, 'file-not-found');
      const safeRoot = validateProjectFolder(folder, root);
      const name = basename(input.file);
      const mime = uploadType(name, 'application/octet-stream');
      let data: Buffer;
      try { data = openWorkspaceFile(safeRoot, input.file, 20 * 1024 * 1024).data; }
      catch { throw new HttpError(404, 'file-unreadable'); }
      const attachment = await chat.attachments.upload(id, chat.workspace(session), name, mime, data.length, async () => data, false);
      events.notify(id);
      send(response, 201, attachment);
      return;
    }
    if (method === 'POST' && resource === 'annotation') {
      const { messageID, field, value, reason = null } = await body(request);
      if (typeof messageID !== 'string' || (field !== 'note' && field !== 'rating') ||
          (value !== null && (typeof value !== 'string' || !value.trim() || value.length > 500)) ||
          (field === 'rating' && value !== null && value !== 'up' && value !== 'down') ||
          (reason !== null && (typeof reason !== 'string' || reason.length > 200))) {
        throw new HttpError(400, 'invalid-annotation');
      }
      // A stored annotation can be removed even when the runtime cannot load its message.
      const stored = value === null && store.hasAnnotation(id, messageID);
      const found = stored || (await chat.state(session, false, { fullTranscript: true })).messages?.some((message) => message.id === messageID);
      if (!found || !sessions.has(id)) {
        throw new HttpError(404, 'message-not-found');
      }
      store.annotate(id, messageID, field, value, value === null ? null : reason);
      events.notify(id);
      send(response, 200, { annotations: store.annotations(id) });
      return;
    }
    if (method === 'GET' && resource === 'voice-policy' && item === undefined) {
      send(response, 200, { browserSpeech: Boolean(execution) && chat.allowsBrowserSpeech(session, workspaceID, agentID) });
    }
    else if (method === 'GET' && resource === 'action-decisions') send(response, 200, store.actionDecisions(id));
    else if (method === 'GET' && resource === 'state') {
      const state = await chat.state(session, !execution, { fullTranscript: true });
      const cards = store.delegations.cards(id);
      const delegations: Record<string, unknown>[] = cards.map((card) => {
        const review = 'reviewRef' in card && card.reviewRef?.reviewId;
        const approval = store.external.confirmation(card.delegationId);
        const pending = card.status === 'queued' && approval?.decision === null;
        return { ...card, ...(pending && { status: 'awaiting_confirmation' }), specialistName: runtime.redact(card.specialistName),
          ...(approval?.decision && { externalConfirmation: { decision: approval.decision, at: approval.decidedAt } }),
          published: Boolean(review && runtime.knowledge?.reviewStore.publicationNotice(review)) };
      });
      // Plugin agents this conversation ran as sub-agents show as cards under the turn that ran them (C.5).
      for (const card of store.subagents.cards(id)) delegations.push({ ...card, specialistName: runtime.redact(card.specialistName),
        ...(card.summary && { summary: runtime.redact(card.summary) }) });
      const uploads = state.attachments.map((file) => {
        const sourceId = store.external.attachmentSource(id, file.id);
        const source = sourceId && store.external.source(id, sourceId);
        const ownClassification = source ? store.external.label(source, file.sha256) : undefined;
        return { ...file, sourceId, ownClassification: ownClassification ?? 'unclassified',
          classification: store.delegations.attachmentClassification(workspaceID, file.id, file.sha256) };
      });
      send(response, 200, { ...state, attachments: [...uploads, ...references.list(id).map(referenceView)],
        workspaceClassification: store.external.workspace(workspaceID), activity: events.cards(id), delegations,
        proposals: execution ? proposals.cards(csrf, id) : [] });
    }
    else if (method === 'GET' && resource === 'events') events.add(response, session.id);
    else if (method === 'POST' && resource === 'delegation-seen') {
      const { id: delegationId } = await body(request);
      if (typeof delegationId !== 'string' || !uuid.test(delegationId)) throw new HttpError(404, 'delegation-not-found');
      if (store.delegations.markSeen(id, delegationId)) events.notify(id, 'delegation');
      send(response, 200, {});
    }
    else if (method === 'POST' && resource === 'attachments') {
      try {
        const attachment = await upload(request, chat, session);
        events.notify(session.id);
        send(response, 201, attachment);
      } catch (error) { throw uploadFailure(error, uploadAudit, uploadDiagnostics(agentID)); }
    } else if (method === 'POST' && resource === 'attachment-diagnostics' && item === undefined) {
      reportClientUpload(uploadAudit, await body(request, 256));
      send(response, 200, {});
    } else if (method === 'POST' && resource === 'turns') {
      const input = parseTurn(await body(request));
      const priorRoute = input.replyTo ? store.routedMessages().get(input.id) : undefined;
      const priorReply = priorRoute?.sessionId === id ? priorRoute.reply : store.turn(id, input.id) && store.reply(input.id);
      const reference = input.replyTo && (priorReply?.id === input.replyTo ? priorReply :
        (await chat.state(session, false, { fullTranscript: true })).messages?.find((message) => message.id === input.replyTo));
      if (input.replyTo && !reference) throw new HttpError(404, 'reply-not-found');
      if (!sessions.has(id)) throw new HttpError(404, 'session-not-found');
      const client = new AbortController();
      response.once('close', () => client.abort());
      const timeout = AbortSignal.timeout(30_000);
      const result = await chat.submit(session, input, reference ? { id: reference.id, text: reference.text.slice(0, 8000) } : undefined,
        undefined, undefined, AbortSignal.any([client.signal, timeout]), { owner: csrf, current: () => auth.stillPaired(csrf) });
      session.title = store.sessions(true, id)[0]?.title;
      send(response, 202, result);
    }
    else if (method === 'POST' && resource === 'routed-messages' && item === undefined) {
      const input = await body(request);
      if (typeof input.id !== 'string' || !uuid.test(input.id)) throw new HttpError(400, 'invalid-json');
      if (input.action === 'edit' || input.action === 'remove') {
        // A waiting message (not yet delivered to the running work) can be edited or removed.
        if (input.action === 'edit' && (typeof input.text !== 'string' || !input.text.trim() || input.text.length > 16_000)) {
          throw new HttpError(400, 'invalid-message');
        }
        if (typeof input.revision !== 'number' || !Number.isSafeInteger(input.revision)) {
          throw new HttpError(400, 'invalid-json');
        }
        send(response, 200, chat.reviseRouted(session, input.id, input.action === 'edit' ? input.text as string : null, input.revision));
      } else if (input.action === 'recall') {
        if (typeof input.token !== 'string' || !uuid.test(input.token) || typeof input.revision !== 'number' ||
            !Number.isSafeInteger(input.revision)) throw new HttpError(400, 'invalid-json');
        send(response, 200, chat.recallRouted(session, input.id, input.revision, input.token));
      } else if (input.action === 'copy') {
        send(response, 200, chat.copyRouted(session, input.id));
      } else if (input.action === 'move' && (input.offset === -1 || input.offset === 1)) {
        if (typeof input.revision !== 'number' || !Number.isSafeInteger(input.revision)) throw new HttpError(400, 'invalid-json');
        chat.moveRouted(session, input.id, input.offset, input.revision);
        send(response, 200, {});
      } else if (input.to === 'merge' || input.to === 'queue' || input.to === 'fork') {
        send(response, 200, await chat.reroute(session, input.id, input.to, { owner: csrf, current: () => auth.stillPaired(csrf) }));
      } else throw new HttpError(400, 'invalid-json');
    }
    else if (method === 'POST' && resource === 'cancel-turn') {
      const input = await body(request);
      if (typeof input.id !== 'string' || !uuid.test(input.id)) throw new HttpError(400, 'invalid-turn-id');
      send(response, 200, await chat.cancel(session, input.id));
    }
    else if (method === 'POST' && resource === 'unsent-turn') {
      const input = await body(request, 1024);
      if (typeof input.id !== 'string' || !uuid.test(input.id)) throw new HttpError(400, 'invalid-turn-id');
      if (typeof input.token !== 'string' || !uuid.test(input.token)) throw new HttpError(400, 'invalid-json');
      send(response, 200, await chat.unsentDraft(session, input.id, input.token));
    }
    // A terminal card's 「執行」 (owner request 2026-12-11): the click is the consent, and the agent terminal's folder
    // path runs the block with its existing refusals. The card asks for the output while it runs.
    else if (method === 'POST' && resource === 'commands' && item === undefined) {
      const input = await body(request, 16 * 1024);
      const { shell, script } = input;
      if (Object.keys(input).length !== 2 || shell !== 'powershell' && shell !== 'cmd' || typeof script !== 'string' ||
          !script.trim() || !script.isWellFormed() || script.includes('\0') || Buffer.byteLength(script) > 8192 ||
          shell === 'cmd' && /[\r\n]/.test(script)) throw new HttpError(400, 'invalid-json');
      // Unattended conversations (any agent task, plugin event or scheduled run) have no terminal card runs.
      if (store.unattendedConversation(id)) throw new HttpError(409, 'terminal-command-unavailable');
      if (shell === 'powershell' ? refusedPowerShellScript(script) : refusedTerminalCommand('cmd', ['/d', '/c', script])) {
        send(response, 200, cardCommands.refuse(id));
        return;
      }
      const command: TerminalCommand = { program: shell, args: cardCommandArgs(shell, script), files: [], highRisk: true, folder: true };
      send(response, 202, cardCommands.start(id, (signal, onOutput) => chat.runCardCommand(session, agentID, command, signal, onOutput)));
    }
    else throw new HttpError(404, 'route-not-found');
  }

  const handleRequest = (request: IncomingMessage, response: ServerResponse) => {
    const operation = handle(request, response).catch((error: unknown) => {
      if (response.headersSent) { response.destroy(); return; }
      if (!request.complete) {
        response.setHeader('Connection', 'close');
        request.resume();
      }
      if (error instanceof ProposalFault) {
        const code = [...proposalMessages].find(([key]) => key === error.message)?.[1] ?? 'proposal.consent_required';
        const detail = webMessage(code);
        send(response, 409, { error: detail.text, errorDetail: detail });
        return;
      }
      const detail = error instanceof HttpError ? error : error instanceof DelegationError ? externalError(error) : new HttpError(503, 'unavailable');
      help.observe(detail.detail.code);
      send(response, detail.status, { error: detail.message, errorDetail: detail.detail });
    }).finally(() => {
      if (request.method === 'POST' && response.headersSent && response.statusCode < 300 &&
          request.url !== '/api/settings/external-helpers/auth/prompt' &&
          !/\/project-(?:git|host\/open)$/.test(request.url ?? '') &&
          /^\/api\/(?:classification\/|agents(?:\/|$)|settings\/(?:external-helpers|knowledge)|knowledge\/|capabilities\/knowledge\/)/.test(request.url ?? '')) {
        external.recheckActive();
      }
    });
    active.add(operation);
    void operation.finally(() => active.delete(operation));
  };
  const stopEditionEvents = knowledgeStore?.onEditionActivation(announceEdition);
  try {
    await dispatcher.start();
    for (const plugin of plugins.list()) if (plugin.status === 'enabled') intake.activated(plugin.id);
    scheduled.start();
    if (!server.listening) await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.removeListener('error', reject);
        listener.auth = new LocalAuth((server.address() as AddressInfo).port);
        resolve();
      });
    });
    auth = listener.auth!;
    listener.handle = handleRequest;
    mailbox.start();
    // A delegation result that settled just before OEP stopped resumes its orchestrator now (2026-12-09).
    chat.sweepContinuations();
  } catch (error) {
    stopEditionEvents?.();
    scheduled.close();
    agentPlugins.close();
    await Promise.all([intake.close(), mailbox.close(), pluginRuntime.close(), workflows.close(), workflowAuthoring.close(), knowledgeGit?.stop()]);
    await dispatcher.close();
    await telegram.close();
    await events.close();
    store.close();
    throw error;
  }
  knowledgeGit?.start();
  if (plugins.list().some(({ id, status }) => id === kbSourcesPlugin && status === 'enabled')) knowledgeSources?.openLab.start();
  external.checkAll();
  const trustTimer = setInterval(() => {
    try { refreshLocalMcpTrust(); } catch { /* Request-driven refresh will retry. */ }
  }, 2000);
  trustTimer.unref();
  // The built-in model list only stands in until the gateway answers /v1/models (colleague report: a built-in alias the
  // gateway does not serve failed with 400). Read the list as soon as the gateway is reachable, and again when the gateway
  // says it does not serve a model, instead of failing on that model again and again.
  // It has its own guard, so the owner's 「重新整理」 is never answered "busy" because of it.
  let catalogRefreshing = false;
  const catalogTimer = setInterval(() => {
    if (!runtime.credentialsConfigured || runtime.modelsCurrent !== false || refreshingModels || catalogRefreshing || store.gatewayUsesBuiltin()) return;
    catalogRefreshing = true;
    void runtime.refreshModels(store).catch(() => false).finally(() => { catalogRefreshing = false; });
  }, pluginOptions?.catalogRefreshMs ?? 15_000);
  catalogTimer.unref();
  const gatewayWatch = new AbortController();
  const gatewaySelected = () => !gatewayWatch.signal.aborted && !remoteSetup && !builtinInstalling &&
    (store.gatewayUsesBuiltin() || builtinSetupPending());
  let readyObserved = store.gatewayUsesBuiltin() && !builtinSetupPending() && runtime.credentialsConfigured && runtime.modelsCurrent === true;
  let recoveredReply = false;
  let watchingGateway: Promise<void> | undefined;
  const hasHealthyModel = () => runtime.aliasHealth().some(model => model.healthy);
  const watchGateway = () => {
    if (!builtinGateway || !gatewaySelected() || watchingGateway || !gatewaySchedule.due()) return;
    const startedAt = performance.now();
    const version = gatewayWakeVersion;
    const connecting = !readyObserved;
    const settle = (state: Parameters<typeof gatewaySchedule.settled>[0]) => {
      if (version === gatewayWakeVersion) gatewaySchedule.settled(state);
    };
    watchingGateway = (async () => {
      const observation = await builtinGateway.quickStatus(5_000);
      const checkedAt = performance.now();
      const { view: status } = observation;
      // Restart and sign-in are allowed to take much longer than one observation. Keep looking for readiness meanwhile.
      void builtinGateway.checkRecovery(gatewaySelected, Date.now, observation).catch(() => {});
      if (!gatewaySelected() || version !== gatewayWakeVersion) return;
      if (status.state !== 'serving' || !status.ours || !status.managed || status.issue || status.configStale) {
        readyObserved = false;
        recoveredReply = false;
        settle(status.state === 'starting' || status.configStale ? 'starting' :
          ['token-missing', 'token-expired'].includes(status.issue?.code ?? '') ? 'sign-in' :
            status.installed && (builtinSetupPending() || status.configured && status.tokenPresent && !status.tokenExpired)
              ? 'connecting' : 'stopped');
        return;
      }
      const address = gateway?.state().url;
      const reconnect = Number((address && URL.parse(address)?.port) || 0) !== status.port;
      if (!readyObserved || reconnect || builtinSetupPending() || !runtime.credentialsConfigured || runtime.modelsCurrent === false || retryBuiltinCatalog) {
        const found = await findBuiltinGateway(builtinGateway.home);
        readyObserved = Boolean(found && gatewaySelected() && await connectReadyBuiltin(found, status));
      } else await runtime.checkAliases(true);
      const healthy = readyObserved && hasHealthyModel();
      if (connecting || healthy && recoveredReply) console.log(JSON.stringify({ event: 'builtin-gateway-connection',
        statusMs: Math.round(checkedAt - startedAt), connectMs: Math.round(performance.now() - checkedAt), healthy }));
      if (healthy) recoveredReply = false;
      settle(healthy ? 'ready' : 'checking-models');
    })().catch(() => settle('checking-models')).finally(() => { watchingGateway = undefined; });
  };
  const removeGatewayReply = runtime.onGatewayReply?.(() => {
    if (gatewaySelected() && !hasHealthyModel() && !recoveredReply) {
      recoveredReply = true;
      wakeGatewayWatch();
    }
  });
  const gatewayWatchTimer = builtinGateway && setInterval(watchGateway, 2_000);
  gatewayWatchTimer?.unref();
  watchGateway();
  return {
    pairURL: () => auth.pairURL(),
    workbenchURL: () => auth.workbenchURL(),
    listener,
    checkGatewayNow() { wakeGatewayWatch(); watchGateway(); },
    desktopAttention: () => attention.desktop(),
    /** The Application agent tools chat turns use (Knowledge pipeline §5); the same object, for in-process callers. */
    applicationTools: chat.applicationTools,
    /** Core's knowledge-service connection (design KNOWLEDGE_PIPELINE_APP §3.5), for in-process callers and tests. */
    knowledgeService: serviceConnection,
    /** Name → value of one project's secrets, for that project's owner terminal sessions. Never sent to a browser. */
    projectSecretEnvironment: (projectId: string) => projectEnvSecrets.environment(projectId),
    async close(keepPairing = false) {
      projectPanelLifetime.abort();
      stopEditionEvents?.();
      clearInterval(trustTimer);
      clearInterval(catalogTimer);
      gatewayWatch.abort();
      if (gatewayWatchTimer) clearInterval(gatewayWatchTimer);
      removeGatewayReply?.();
      scheduled.close();
      mcpOAuth.close();
      listener.handle = undefined;
      const closed = keepPairing ? undefined : new Promise<void>((resolve) => server.close(() => resolve()));
      const terminalsStopped = terminals.close();
      const stopped = chat.close();
      const pluginStopped = pluginRuntime.close();
      agentPlugins.close();
      sharePlatform.close();
      const mailboxStopped = mailbox.close();
      const intakeStopped = intake.close();
      const workflowStopped = Promise.all([workflows.close(), workflowAuthoring.close()]);
      await events.close();
      if (!keepPairing) server.closeAllConnections();
      await closed;
      await dispatcher.close();
      await intakeStopped;
      await Promise.all([stopped, pluginStopped, mailboxStopped, workflowStopped, telegram.close(), extraction?.close(), sourceExtraction?.close(), knowledgeGit?.stop(), knowledgeSources?.openLab.stop(),
        external.close(), terminalsStopped, watchingGateway, ...active]);
      serviceConnection.close();
      attachmentStore?.close();
      store.close();
    },
  };
}
