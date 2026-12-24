import type { FetchFn } from '@n8n/agents';
import { braveSearch, searxngSearch, type WebSearchResponse } from '@n8n/ai-utilities';
import {
	getDefaultNodeVersion,
	selectDefaultNodeDescription,
} from '@n8n/ai-utilities/node-catalog';
import {
	AI_GATEWAY_MANAGED_TAG,
	CreateAppDto,
	ListAppsQueryDto,
	SetAppBindingsDto,
	CONFIG_EVALUATIONS_FLAG,
	CONFIG_EVALUATIONS_ENABLED_VARIANT,
	INSTANCE_AI_NODE_USAGE_FLAG,
	NODE_VERSION_PICKER_FLAG,
	TEMPLATED_CUSTOM_AUTH_CREDENTIAL_TYPE,
	upsertEvaluationConfigSchema,
	INSTANCE_AI_CONVERSATION_HISTORY_FLAG,
	INSTANCE_AI_CONVERSATION_HISTORY_ENABLED_VARIANT,
	INSTANCE_AI_DRAFT_WORKFLOW_PREVIEW_FLAG,
	INSTANCE_AI_DRAFT_WORKFLOW_PREVIEW_ENABLED_VARIANT,
	INSTANCE_AI_SETUP_PANEL_FLAG,
	INSTANCE_AI_SETUP_PANEL_ENABLED_VARIANT,
	INSTANCE_AI_EMPTY_PREFERENCES_NOTE_FLAG,
	UNPUBLISHED_WORKFLOWS_REMINDER_FLAG, // Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
	GATEWAY_CREDITS_ADOPTION_NUDGES_FLAG,
} from '@n8n/api-types';
import type { AiGatewayConfigDto, AppResponse } from '@n8n/api-types';
import { LicenseState, Logger, ModuleRegistry } from '@n8n/backend-common';
import { OutboundHttp } from '@n8n/backend-network';
import {
	EventService,
	RoleService,
	CredentialsFinderService,
	FolderFinderService,
	InstanceWriteAccessService,
	AiPreferenceService,
	NodeTypesProxy,
	PostHogClient,
	RestrictedNodeTypesProviderProxy,
	TelemetryProxy,
	WorkflowPublishGuardProxy,
	WorkflowVersionedSettingsService,
} from '@n8n/backend-services';
import { GlobalConfig } from '@n8n/config';
import { Time, TOOL_EXECUTOR_NODE_NAME } from '@n8n/constants';
import type { User, ExecutionSummaries, EvaluationConfig, IExecutionResponse } from '@n8n/db';
import {
	AiBuilderTemporaryWorkflowRepository,
	CredentialsRepository,
	ExecutionRepository,
	FolderRepository,
	ProjectRepository,
	SharedCredentialsRepository,
	SharedWorkflowRepository,
	WorkflowEntity,
	WorkflowRepository,
} from '@n8n/db';
import { redactTelemetryText, TELEMETRY_EVENT } from '@n8n/telemetry';
import { Container, Service } from '@n8n/di';
import type {
	InstanceAiApp,
	InstanceAiAppService,
	InstanceAiCustomMcpServerService,
	InstanceAiContext,
	InstanceAiConversationHistoryReader,
	InstanceAiWorkflowService,
	InstanceAiExecutionService,
	InstanceAiCredentialService,
	InstanceAiNodeService,
	InstanceAiDataTableService,
	InstanceAiWebResearchService,
	InstanceAiWorkspaceService,
	InstanceAiWorkflowTemplateService,
	FetchedPage,
	DataTableSummary,
	DataTableColumnInfo,
	WorkflowSummary,
	NodeUsageResult,
	WorkflowFolderRef,
	WorkflowDetail,
	WorkflowNode,
	WorkflowVersionSummary,
	WorkflowVersionDetail,
	ExecutionResult,
	StepExecutionResult,
	ExecutionDebugInfo,
	NodeOutputBranch,
	NodeOutputResult,
	ResolvedNodeParametersResult,
	ExecutionSummary as InstanceAiExecutionSummary,
	CredentialSummary,
	CredentialDetail,
	NodeSummary,
	NodeDescription,
	SearchableNodeDescription,
	AiGatewayNodeMeta,
	ExploreResourcesParams,
	ExploreResourcesResult,
	ResolveParameterOptionsParams,
	ResolveParameterOptionsResult,
	UnavailableLocatorValue,
	ProjectSummary,
	FolderSummary,
	ServiceProxyConfig,
	CredentialTypeSearchResult,
	CredentialHostInfo,
	InstanceAiEvaluationConfigService,
	EvaluationConfigSummary,
	EvaluationConfigDetail,
	UpsertEvaluationConfigInput,
	InstanceAiActivityService,
	InstanceAiPreferenceService,
	InstanceAiAgentFeedbackService,
	InstanceAiSkillService,
	InstanceAiMcpService,
	InstanceAiExecuteNodeService,
	ExecuteNodeResult as InstanceAiExecuteNodeResult,
	McpRegistryConnectServerSummary,
	McpRegistryServerSummary,
	ModelConfig,
	FolderResolutionFailure,
	InstanceAiStoreWorkflowFile,
	InstanceAiWorkflowFileSource,
} from '@n8n/instance-ai';
import {
	wrapUntrustedData,
	buildCredentialHostIndex,
	deriveCredentialHosts,
	resolveCredentialByUrl,
	AppNamespaceTakenError,
	WorkflowSaveConflictError,
	WorkflowNotFoundError,
	FolderResolutionError,
	WorkflowEditorLockedError,
	OutsideThreadProjectError,
	formatRedactedError,
	RESOURCE_EXPLORATION_UNAVAILABLE,
} from '@n8n/instance-ai';
import { hasGlobalScope, type Scope } from '@n8n/permissions';
import { LessThan } from '@n8n/typeorm';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { withTimeout } from '@n8n/utils/promise/with-timeout';
import type { WorkflowJSON } from '@n8n/workflow-sdk';
import { collectBinaryDataIds, InstanceSettings } from 'n8n-core';
import {
	type ICredentialsDecrypted,
	type IDataObject,
	type INode,
	type INodeParameters,
	type ICredentialType,
	type INodeProperties,
	type INodeTypeDescription,
	type IConnections,
	type IWorkflowBase,
	type IWorkflowSettings,
	type IWorkflowExecutionDataProcess,
	type AiAgentRequest,
	type DataTableRow,
	type DataTableRows,
	type WorkflowExecuteMode,
	type ExecutionError,
	type ExecutionStatus,
	type IBinaryData,
	type IBinaryKeyData,
	type IRunData,
	type ITaskData,
	NodeConnectionTypes,
	NodeHelpers,
	Workflow,
	CHAT_TRIGGER_NODE_TYPE,
	FORM_TRIGGER_NODE_TYPE,
	WEBHOOK_NODE_TYPE,
	SCHEDULE_TRIGGER_NODE_TYPE,
	TimeoutExecutionCancelledError,
	isTriggerNodeType,
	jsonParse,
	createRunExecutionData,
	calculateWorkflowChecksum,
	isMcpAiGatewayAuthentication,
	type INodeTypes,
} from 'n8n-workflow';
import { nanoid } from 'nanoid';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { ActiveExecutions } from '@/active-executions';
import { CollaborationService } from '@/collaboration/collaboration.service';
import { CredentialsOverwrites } from '@/credentials-overwrites';
import { CredentialsService } from '@/credentials/credentials.service';
import {
	ConflictError,
	LockedError,
	NotFoundError,
	OperationalError,
	UnexpectedError,
	UserError,
} from '@n8n/errors';
import { CredentialNotFoundError } from '@/errors/credential-not-found.error';
import { WorkflowPublishBlockedError } from '@/errors/response-errors/workflow-publish-blocked.error';
import { EvaluationConfigService } from '@/evaluation.ee/evaluation-config.service';
import { LlmJudgeProviderRegistry } from '@/evaluation.ee/llm-judge-provider-registry';
import { EngineV2ExecutionReader } from '@/executions/engine-v2-execution-reader.service';
import { type ExecutionIdV2, isExecutionIdV2 } from '@/executions/execution-id';
import { ExecutionListService } from '@/executions/execution-list.service';
import { ExecutionPersistence } from '@/executions/execution-persistence';
import {
	loadEngineV2ExecutionMetadataForViewer,
	findUnsavedManualExecutionForViewer,
	getExecutionRedaction,
	loadExecutionForViewer,
	loadLatestEngineV2ExecutionForViewer,
} from '@/executions/execution-viewer-reader';
import {
	type CredentialRefusal,
	findCredentialRefusal,
	findOwnAccessCredentialRefusal,
} from '@/executions/pre-execution-checks';
import { License } from '@/license';
import { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';
import type { EngineV2RunOutcome } from '@/modules/engine-v2/engine-v2-run-awaiter.service';
import { AgentsBuilderService } from '@/modules/agents/builder/agents-builder.service';
import {
	scopeCredentialProvider,
	type AgentCredentialProvider,
} from './eval/scoped-credential-provider';
import { InstanceAiBuilderDelegateAdapterService } from './instance-ai-builder-delegate.adapter';
import { InstanceAiCustomMcpServersAdapterService } from './instance-ai-custom-mcp-servers.adapter';
import { InstanceAiSkillsAdapterService } from './instance-ai-skills.adapter';
import type {
	AssistantCredentialTestTarget,
	NodeRequestScope,
} from './turn-setup/assistant-turn-overrides';
import { DataTableRepository, DataTableService } from '@n8n/backend-module-data-table';

import { SkillsGate, SkillSyncGate, WorkflowsInSkillsFlagGate } from '@/modules/skills';
import {
	MCP_REGISTRY_PACKAGE_NAME,
	getMcpRegistryCredentialOptions,
	type RegistryNodeDescription,
} from '@/modules/mcp-registry/node-description-transform';
import { resolveMcpRegistryConnection } from '@/modules/mcp-registry/mcp-registry-connection';
import type { McpRegistrySearchResult } from '@/modules/mcp-registry/registry/mcp-registry-search';
import { McpRegistryService } from '@/modules/mcp-registry/registry/mcp-registry.service';
import { isAiGatewayMcpServer } from '@/modules/mcp-registry/registry/mcp-registry.types';
import { WorkflowDependencyQueryService } from '@/modules/workflow-index/workflow-dependency-query.service';
import {
	getModuleDisabledNodeTypes,
	getModuleDisabledNotice,
	NodeCatalogService,
} from '@/node-catalog';
import { ExecuteNodeService } from '@/node-execution';
import type { ExecuteNodeResult } from '@/node-execution';
import { userHasScopes } from '@/permissions.ee/check-access';
import { checkAiGatewayEligibility } from '@/services/ai-gateway-eligibility';
import { AiGatewayService } from '@/services/ai-gateway.service';
import { AiPreferenceSettingsService } from '@/services/ai-preference-settings.service';
import { writeAssistantPreference } from '@/services/ai-preference-write';
import { EngineDataPlaneProxyService } from '@/services/engine-data-plane-proxy.service';
import { EngineV2Dispatcher } from '@/services/engine-v2-dispatcher.service';
import { FolderService } from '@/services/folder.service';
import {
	getParameterOptionsCredentialReferences,
	NodeResourceExplorerService,
} from '@/services/node-resource-explorer.service';
import { OwnershipService } from '@/services/ownership.service';
import { ProjectService } from '@/services/project.service.ee';

import { TagService } from '@/services/tag.service';
import { createWebSearchFetch } from '@/utils/ai-proxy-fetch';
import { resolveBuiltinNodeDefinitionDirs } from '@/utils/node-definition-dirs';
import { WorkflowRunner } from '@/workflow-runner';
import {
	assertExecutionTimeoutWithinMax,
	exceedsMaxExecutionTimeout,
} from '@/workflows/execution-timeout-validation';
import { getRequiredRedactionScopes, getWorkflowProjectDetailsSafe } from '@/workflows/utils';
import { WorkflowCreationService } from '@/workflows/workflow-creation.service';
import { WorkflowEngineDefaults } from '@/workflows/workflow-engine-defaults';
import { WorkflowFinderService } from '@/workflows/workflow-finder.service';
import { WorkflowHistoryService } from '@/workflows/workflow-history/workflow-history.service';
import { WorkflowService } from '@/workflows/workflow.service';
import { EnterpriseWorkflowService } from '@/workflows/workflow.service.ee';

import { isAgentsAccessEnabled } from './agents-access';
import { appNamespaceCandidates } from './app-namespace-candidates';
import { extractResolvedNodeParameters } from './extract-resolved-node-parameters';
import {
	ENGINE_V2_CALL_TIMEOUT_MS,
	type ExecutionWaitOutcome,
	isEngineV2ExecutionUnsettled,
	pollEngineV2Execution,
	waitForInstanceAiExecution,
} from './instance-ai-execution-wait';
import {
	FOLDER_SCAN_LIMIT,
	FOLDER_SCAN_PROJECT_LIMIT,
	listCandidatePaths,
	normalizeFolderPath,
	resolveRequestedFolder,
	type FolderInScope,
} from './instance-ai-folder-scope';
import {
	buildInstanceAiRunPinDataPlan,
	pruneUnreachedVerificationPinData,
	sdkPinDataToRuntime,
} from './instance-ai-run-pin-data';
import {
	executionFilesContext,
	type ItemWithFiles,
	MAX_RUN_OUTPUT_FILES,
	binaryIdsOf,
	countItemFiles,
	storeItemFiles,
	storeRunOutputFiles,
} from './instance-ai-run-output-files';
import { InstanceAiSettingsService } from './instance-ai-settings.service';
import { skipTimeBasedWaits } from './skip-time-based-waits';
import type { TemporaryWorkflowMarkers } from './temporary-workflow-markers';
import {
	buildToolAgentRequest,
	declaredToolArguments,
	findRootsAboveOtherRoots,
	isToolkitNode,
	pinDataForStepRun,
	planStepRun,
	toExecutionItems,
} from './instance-ai-step-run';
import { InstanceContextService } from './instance-context.service';
import type { InstanceContextScope } from './instance-context.service';
import { InstanceAiMcpRegistryService } from './mcp';
import { listNodeDiscriminators } from './node-definition-resolver';
import { recordStartedExecution } from './tracing/execution-span';
import { fetchAndExtract, fetchCachedPage, LRUCache } from './web-research';
import { toWorkflowJSON } from './workflow-json';
import { WorkflowTemplatesService } from './workflow-templates.service';
import { toUserLike } from '@/utils/to-user-like';

/**
 * Fill in defaults for properties whose visibility depends on sibling values
 * (e.g. OpenAI v2's per-resource `operation`). A naive single-pass loop picks
 * the first variant of a duplicated property name, which leaves dependent
 * properties (like `modelId` for `text`/`response`) out of view of the issue
 * and credential checkers. `getNodeParameters` walks the dependency graph and
 * fills only displayed properties.
 */
function resolveDisplayedDefaults(
	nodeProperties: INodeProperties[],
	parameters: Record<string, unknown>,
	nodeType: string,
	typeVersion: number,
	desc: INodeTypeDescription,
): INodeParameters {
	const stubNode: INode = {
		id: '',
		name: '',
		type: nodeType,
		typeVersion,
		parameters: parameters as INodeParameters,
		position: [0, 0],
	};
	const resolved = NodeHelpers.getNodeParameters(
		nodeProperties,
		parameters as INodeParameters,
		true,
		false,
		stubNode,
		desc,
	);
	return resolved ?? (parameters as INodeParameters);
}

/**
 * Whether the engine can run this node on its own through a Tool Executor. This
 * is the same test `runPartialWorkflow2` and `runManually` make, so it decides
 * the same way they will. A node type that does not load is not a tool here:
 * the run fails on the missing type either way.
 */
function isToolNode(nodeTypes: INodeTypes, node: INode): boolean {
	try {
		const { description } = nodeTypes.getByNameAndVersion(node.type, node.typeVersion);
		return NodeHelpers.isTool(description, node.parameters);
	} catch {
		return false;
	}
}

/**
 * Whether the engine skips this node in a run and passes its input on. It does this
 * for a webhook node that is not declarative and has no other run method
 * (`WorkflowExecute.runNode`), so in a run a webhook trigger outputs the item that
 * the run starts with, not a real request.
 */
function isPassThroughWebhookNode(nodeTypes: INodeTypes, node: INode): boolean {
	try {
		const nodeType = nodeTypes.getByNameAndVersion(node.type, node.typeVersion);
		return (
			nodeType.webhook !== undefined &&
			!nodeType.execute &&
			!nodeType.poll &&
			!nodeType.trigger &&
			nodeType.description.requestDefaults === undefined
		);
	} catch {
		return false;
	}
}

/**
 * A credential class's `documentationUrl` is normally a docs slug ("slack"), but a
 * few declare a full URL. Normalizes both to a URL.
 */
function credentialDocsUrl(documentationUrl: string | undefined): string | undefined {
	if (!documentationUrl) return undefined;
	if (documentationUrl.startsWith('http')) return documentationUrl;
	return `https://docs.n8n.io/integrations/builtin/credentials/${documentationUrl}/`;
}

/**
 * A credential type's own properties plus every property it inherits, with
 * hidden ones dropped and a child's override winning over its parent's.
 */
function collectCredentialProperties(
	loadNodesAndCredentials: LoadNodesAndCredentials,
	credentialType: string,
): INodeProperties[] {
	// `allTypes` grows while it is iterated, which walks the whole extends chain.
	const allTypes = [credentialType];
	const { knownCredentials } = loadNodesAndCredentials;
	for (const typeName of allTypes) {
		allTypes.push(...(knownCredentials[typeName]?.extends ?? []));
	}

	const properties: INodeProperties[] = [];
	const seen = new Set<string>();
	for (const typeName of allTypes) {
		try {
			for (const prop of loadNodesAndCredentials.getCredential(typeName).type.properties) {
				if (prop.type === 'hidden' || seen.has(prop.name)) continue;
				seen.add(prop.name);
				properties.push(prop);
			}
		} catch {
			// Type not loadable — skip
		}
	}
	return properties;
}

/**
 * Whether a decrypted credential field holds anything the service could
 * authenticate with. Structured fields count as empty while they hold no
 * entries, so a credential the user never filled in reads as blank.
 */
function hasCredentialValue(value: unknown): boolean {
	if (value === undefined || value === null) return false;
	if (typeof value === 'string') {
		const trimmed = value.trim();
		return trimmed !== '' && trimmed !== '{}' && trimmed !== '[]';
	}
	if (Array.isArray(value)) return value.length > 0;
	if (typeof value === 'object') return Object.keys(value).length > 0;
	return true;
}

/** The telemetry taxonomy replaces the hyphens with underscores (a valid
 *  BigQuery column name); the single-word reasons pass through. */
function toTelemetryReason(
	reason: FolderResolutionFailure['reason'],
): 'not_found' | 'ambiguous' | 'unsupported' | 'scope_too_wide' {
	switch (reason) {
		case 'not-found':
			return 'not_found';
		case 'scope-too-wide':
			return 'scope_too_wide';
		default:
			return reason;
	}
}

// Credential types are loaded once at boot, so the derived host index is
// process-global and safe to memoize across users.
let httpCredentialHostsCache: CredentialHostInfo[] | undefined;

/** Instance AI feature flags, resolved for one user. */
export interface InstanceAiFeatureFlags {
	/** Config-based evals: never create evals the user can't run. */
	configEvalsEnabled: boolean;
	/** Past-conversation recall: tool, prompt section and first-turn hint. */
	conversationHistoryEnabled: boolean;
	/** Canvas drafts parsed from the builder's source before the save. */
	draftWorkflowPreviewEnabled: boolean;
	setupPanelEnabled: boolean;
	setupPanelVariant?: 'control' | 'variant';
	/** Node-usage context surface: the `node-usage` action and the `nodeTypes` filter on `list`. */
	nodeUsageEnabled: boolean;
	gatewayActionsEnabled?: boolean;
	/** Folder attribution and folder scoping on the workflows list tool. */
	folderExplorationEnabled: boolean;
	/** The node version change list in the save result. Follows the node version picker flag. */
	nodeVersionChangesEnabled?: boolean;
	/** The activity reader: its tool, the context block, and the skill about both. Off with the activity log. */
	instanceContextEnabled: boolean;
	assistantSkillsEnabled: boolean;
	skillSourcesEnabled?: boolean;
	workflowsInSkillsEnabled?: boolean;
	preferencesNoteVariant?: string;
	/** Custom MCP servers: only the variant `test` of the flag turns them on. */
	customMcpServersEnabled: boolean;
	// Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
	/** Only the `variant` arm gets the reminder hand-off instructions. */
	unpublishedWorkflowsReminderEnabled?: boolean;
	// EOF Experiment cleanup
}

const AGENT_FEEDBACK_SUMMARY_MAX_LENGTH = 1000;
const AGENT_FEEDBACK_TOOL_NAME_MAX_LENGTH = 100;

/** Node requests go to the network when no override sends them elsewhere. */
const sendToNetwork: NodeRequestScope = async (work) => await work();

@Service()
export class InstanceAiAdapterService {
	private readonly logger: Logger;

	private readonly allowSendingParameterValues: boolean;

	/**
	 * Service-level cache for node type descriptions. Reads from the static JSON
	 * file that FrontendService writes at startup, avoiding the expensive
	 * collectTypes() → postProcessLoaders() rebuild cycle. Expires after
	 * 5 minutes so hot-reloaded nodes are picked up without a restart.
	 */
	private nodesCache: {
		promise: Promise<INodeTypeDescription[]>;
		expiresAt: number;
	} | null = null;

	private readonly NODES_CACHE_TTL_MS = 5 * 60 * 1000;

	private async getNodesFromCache(): Promise<INodeTypeDescription[]> {
		if (this.nodesCache && Date.now() < this.nodesCache.expiresAt) {
			return await this.nodesCache.promise;
		}
		const filePath = path.join(this.instanceSettings.staticCacheDir, 'types/nodes.json');
		const promise = readFile(filePath, 'utf-8').then((json) =>
			jsonParse<INodeTypeDescription[]>(json),
		);
		this.nodesCache = { promise, expiresAt: Date.now() + this.NODES_CACHE_TTL_MS };
		promise.catch(() => {
			this.nodesCache = null;
		});
		return await promise;
	}

	constructor(
		logger: Logger,
		private readonly globalConfig: GlobalConfig,
		private readonly workflowService: WorkflowService,
		private readonly workflowFinderService: WorkflowFinderService,
		private readonly workflowRepository: WorkflowRepository,
		private readonly sharedWorkflowRepository: SharedWorkflowRepository,
		private readonly projectRepository: ProjectRepository,
		private readonly executionRepository: ExecutionRepository,
		private readonly credentialsService: CredentialsService,
		private readonly credentialsFinderService: CredentialsFinderService,
		private readonly activeExecutions: ActiveExecutions,
		private readonly workflowRunner: WorkflowRunner,
		private readonly loadNodesAndCredentials: LoadNodesAndCredentials,
		private readonly nodeTypes: NodeTypesProxy,
		private readonly instanceSettings: InstanceSettings,
		private readonly dataTableService: DataTableService,
		private readonly dataTableRepository: DataTableRepository,
		private readonly nodeResourceExplorerService: NodeResourceExplorerService,
		private readonly folderService: FolderService,
		private readonly projectService: ProjectService,
		private readonly tagService: TagService,
		private readonly instanceWriteAccess: InstanceWriteAccessService,
		private readonly settingsService: InstanceAiSettingsService,
		private readonly workflowHistoryService: WorkflowHistoryService,
		private readonly enterpriseWorkflowService: EnterpriseWorkflowService,
		private readonly license: License,
		private readonly executionPersistence: ExecutionPersistence,
		private readonly eventService: EventService,
		private readonly roleService: RoleService,
		private readonly telemetry: TelemetryProxy,
		private readonly aiBuilderTemporaryWorkflowRepository: AiBuilderTemporaryWorkflowRepository,
		private readonly outboundHttp: OutboundHttp,
		private readonly aiGatewayService: AiGatewayService,
		private readonly workflowTemplatesService: WorkflowTemplatesService,
		private readonly collaborationService: CollaborationService,
		private readonly workflowCreationService: WorkflowCreationService,
		private readonly nodeCatalogService?: NodeCatalogService,
		// Optional: absent only in package/test contexts constructed without DI.
		// DI (by type, not position) always provides it in a running instance.
		private readonly evaluationConfigService?: EvaluationConfigService,
		private readonly llmJudgeProviderRegistry?: LlmJudgeProviderRegistry,
		// Appended rather than grouped with the other query services: existing tests construct this
		// service positionally, so inserting mid-list renames every later argument.
		private readonly workflowDependencyQueryService?: WorkflowDependencyQueryService,
		// Optional for the same reason as above. Folder exploration treats a
		// missing dependency as "folders unsupported" rather than failing the run.
		private readonly folderRepository?: FolderRepository,
		private readonly folderFinderService?: FolderFinderService,
		private readonly instanceContext?: InstanceContextService,
		private readonly executeNodeService?: ExecuteNodeService,
		// Optional for the same positional-construction reason as above.
		// See `teamProjectsLicensed()` for the absent case.
		private readonly licenseState?: LicenseState,
		// Optional for the same reason as the other services above: existing tests
		// construct this class positionally, and this must stay the last parameter.
		private readonly aiPreferenceService?: AiPreferenceService,
	) {
		this.logger = logger.scoped('instance-ai');
		this.allowSendingParameterValues = globalConfig.ai.allowSendingParameterValues;
		this.loadNodesAndCredentials.addPostProcessor?.(async () => {
			this.nodesCache = null;
		});
	}

	createContext(
		user: User,
		options?: {
			searchProxyConfig?: ServiceProxyConfig;
			pushRef?: string;
			threadId?: string;
			projectId?: string;
			/** Eval-only: restrict the credential `list()` view to these IDs. A getter,
			 *  read on every `list()`: the harness appends credentials it creates
			 *  mid-run, after this context is built. */
			getCredentialIdAllowlist?: () => string[] | undefined;
			/** Eval-only: resolve a credential's connection test as successful without
			 *  contacting the provider, when its type has a connection test (a type with
			 *  none gets production's result). A predicate rather than a list because the
			 *  harness registers bypasses mid-run, after this context is built. */
			shouldBypassCredentialTest?: (credentialId: string) => boolean;
			/** Eval-only: the provider stand-in for a credential type's connection test.
			 *  A getter for the same reason as the bypass predicate. */
			getCredentialTestTarget?: (
				credentialType: string,
			) => AssistantCredentialTestTarget | undefined;
			/** Eval-only: runs work that makes nodes send requests. See `AssistantTurnOverrides`. */
			runNodeRequests?: NodeRequestScope;
			/** Pre-bound agent for the build-existing-agent flow. When omitted, the
			 *  assistant can create one via the agent_builder_build_agent tool. */
			agentId?: string;
			/** Per-user agent-builder gate for the thread's project. Falsy → no
			 *  builder delegate, so no agent-builder tools or skills are wired. */
			agentBuilderEnabled?: boolean;
			/** Per-user config-evals gate (via `resolveExperimentGates`). Falsy →
			 *  eval-config service/tool not wired. */
			configEvalsEnabled?: boolean;
			setupPanelVariant?: 'control' | 'variant';
			/** Resolved MCP registry availability. Falsy → mcp service/tool not wired. */
			mcpConnectionsAvailable?: boolean;
			/** Per-user node-usage gate (via `resolveExperimentGates`). Falsy → neither the
			 *  `node-usage` action nor the `nodeTypes` filter on `list` is offered. */
			nodeUsageEnabled?: boolean;
			/** Instance activity gate. False disables the activity tool. */
			instanceContextEnabled?: boolean;
			/** Past-conversation recall, already bound to the run's user, project and
			 *  thread by the caller. Absent → conversation-history tool not wired. */
			conversationHistory?: InstanceAiConversationHistoryReader;
			/** Per-user folder-exploration gate (via `resolveExperimentGates`).
			 *  Falsy → `list` keeps the pre-feature shape: no folder fields, no
			 *  folder attribution. */
			folderExplorationEnabled?: boolean;
			/** Per-user gate of the node version change list (via `resolveExperimentGates`).
			 *  Falsy → the save result has no list. */
			nodeVersionChangesEnabled?: boolean;
			/** True when the chat shows the node version change list under the save step.
			 *  Falsy → the save result has no note that tells the model not to repeat the list. */
			nodeVersionChangesShownInChat?: boolean;
			/** Keeps the temporary workflows of the thread. Absent → the temporary workflow table. */
			temporaryWorkflowMarkers?: TemporaryWorkflowMarkers;
			/** True while the thread runs the onboarding flow. Gates the `leave-onboarding` tool. */
			onboardingThread?: boolean;
			assistantSkillsEnabled?: boolean;
			skillSourcesEnabled?: boolean;
			/** Falsy → the custom MCP servers service and tool are not wired. */
			customMcpServersEnabled?: boolean;
			workflowsInSkillsEnabled?: boolean;
			/** Host-resolved main model for the run. */
			modelId?: ModelConfig;
			/** Host-resolved utility model. Absent → utility calls use `modelId`. */
			utilityModelId?: ModelConfig;
			/** Bills the token usage of helper LLM calls. */
			onHelperUsage?: InstanceAiContext['onHelperUsage'];
			/** Transport for those utility LLM calls. */
			modelFetch?: FetchFn;
			/** Unlabeled transport for non-LLM utility fetches such as the models.dev catalog. */
			catalogFetch?: FetchFn;
			/** Effective data-sharing setting for this run. Absent → the env value. */
			allowSendingParameterValues?: boolean;
		},
	): InstanceAiContext {
		const {
			searchProxyConfig,
			pushRef,
			threadId,
			projectId,
			agentBuilderEnabled = true,
			getCredentialIdAllowlist,
			shouldBypassCredentialTest,
			getCredentialTestTarget,
			runNodeRequests = sendToNetwork,
			agentId,
			configEvalsEnabled,
			setupPanelVariant,
			mcpConnectionsAvailable,
			nodeUsageEnabled,
			instanceContextEnabled,
			conversationHistory,
			folderExplorationEnabled,
			nodeVersionChangesEnabled,
			nodeVersionChangesShownInChat,
			onboardingThread,
			assistantSkillsEnabled,
			skillSourcesEnabled,
			customMcpServersEnabled,
			workflowsInSkillsEnabled,
			modelId,
			utilityModelId,
			onHelperUsage,
			modelFetch,
			catalogFetch,
			allowSendingParameterValues = this.allowSendingParameterValues,
		} = options ?? {};

		// Record gateway availability once per context. Fire-and-forget: the
		// underlying config is cached process-wide (1h TTL) so this rarely hits
		// the network, and telemetry must never block context creation.
		void this.trackGatewayAvailability();
		const builderDelegateAdapter = this.getBuilderDelegateAdapter();
		const credentialService = this.createCredentialAdapter(
			user,
			projectId,
			getCredentialIdAllowlist,
			shouldBypassCredentialTest,
			getCredentialTestTarget,
			runNodeRequests,
		);
		const dataTableService = this.createDataTableAdapter(user, projectId);
		const { assertInBoundProject, assertWorkflowInBoundProject, assertCredentialInBoundProject } =
			this.createProjectScopeHelpers(user, projectId);
		const assertInThreadProject: InstanceAiContext['assertInThreadProject'] = async (target) => {
			if (projectId === undefined) return;
			if (target.kind === 'workflow') return await assertWorkflowInBoundProject(target.id);
			if (target.kind === 'credential') return await assertCredentialInBoundProject(target.id);
			if (target.kind === 'project') return assertInBoundProject(target.id);
			const table = await dataTableService.resolveTableReference?.(target.id, {
				projectId: target.projectId,
			});
			// Without a resolver the owner is unknown, so the check rejects.
			assertInBoundProject(table?.projectId);
		};
		return {
			userId: user.id,
			projectId,
			assertInThreadProject,
			...(folderExplorationEnabled ? { folderExplorationEnabled: true } : {}),
			...(nodeVersionChangesEnabled ? { nodeVersionChangesEnabled: true } : {}),
			...(nodeVersionChangesShownInChat ? { nodeVersionChangesShownInChat: true } : {}),
			...(onboardingThread ? { onboardingThread: true } : {}),
			modelId,
			...(utilityModelId ? { utilityModelId } : {}),
			...(onHelperUsage ? { onHelperUsage } : {}),
			modelFetch,
			...(catalogFetch ? { catalogFetch } : {}),
			workflowService: this.createWorkflowAdapter(user, threadId, projectId, {
				nodeUsageGateOpen: nodeUsageEnabled === true,
				folderExploration: folderExplorationEnabled === true,
				setupPanelVariant,
				allowSendingParameterValues,
				temporaryWorkflowMarkers: options?.temporaryWorkflowMarkers,
			}),
			executionService: this.createExecutionAdapter(
				user,
				allowSendingParameterValues,
				pushRef,
				threadId,
				projectId,
				runNodeRequests,
			),
			credentialService,
			nodeService: this.createNodeAdapter(
				user,
				projectId,
				shouldBypassCredentialTest,
				runNodeRequests,
			),
			dataTableService,
			...(configEvalsEnabled && this.evaluationConfigService
				? {
						evaluationConfigService: this.createEvaluationConfigAdapter(
							this.evaluationConfigService,
							user,
							projectId,
						),
					}
				: {}),
			mcpService: mcpConnectionsAvailable ? this.createMcpAdapter(user) : undefined,
			executeNodeService: this.executeNodeService
				? this.createExecuteNodeAdapter(
						this.executeNodeService,
						user,
						allowSendingParameterValues,
						projectId,
						runNodeRequests,
					)
				: undefined,
			conversationHistoryService: conversationHistory,
			// The tool and context block use the same instance gate result.
			...(instanceContextEnabled === true && this.instanceContext
				? { activityService: this.createActivityAdapter(user, projectId) }
				: {}),
			// Absent only in test contexts constructed without DI.
			...(this.aiPreferenceService && Container.get(AiPreferenceSettingsService).isEnabled
				? { aiPreferenceService: this.createPreferenceAdapter(user) }
				: {}),
			// Reports go out only as telemetry. Without it the tool would make calls that do nothing.
			...(this.globalConfig.diagnostics.enabled
				? { agentFeedbackService: this.createAgentFeedbackAdapter(user) }
				: {}),
			skillService: this.getSkillService(
				user,
				assistantSkillsEnabled === true,
				skillSourcesEnabled,
				workflowsInSkillsEnabled,
			),
			appService: this.createAppAdapter(user, projectId, threadId),
			...(customMcpServersEnabled === true
				? { customMcpServerService: this.createCustomMcpServerAdapter(user, projectId, threadId) }
				: {}),
			webResearchService: this.createWebResearchAdapter(user, searchProxyConfig),
			workspaceService: this.createWorkspaceAdapter(user, projectId),
			workflowTemplateService: this.createWorkflowTemplateAdapter(),
			licenseHints: this.buildLicenseHints(),
			engineSetup: Container.get(WorkflowEngineDefaults).getSetup(),
			logger: this.logger,
			nodeTypesProvider: this.nodeTypes,
			// Optional call for the same reason as addPostProcessor?.() above:
			// adapter tests construct the service with placeholder deps.
			outputSchemaLookup: this.loadNodesAndCredentials.createOutputSchemaLookup?.(),
			allowSendingParameterValues,
			...(builderDelegateAdapter && agentId && projectId && agentBuilderEnabled
				? { agentBuilderTarget: { agentId, projectId } }
				: {}),
			...(builderDelegateAdapter && projectId && agentBuilderEnabled
				? {
						builderDelegate: builderDelegateAdapter.createDelegate(
							user,
							projectId,
							// The target agent id is only known per turn (a build-new-agent
							// flow creates it after this context is built), so tag Gateway
							// spend with the concrete id the delegate hands us each turn.
							(targetAgentId) =>
								this.createAgentCredentialProvider(
									user,
									projectId,
									targetAgentId,
									getCredentialIdAllowlist,
								),
							credentialService,
							{ useEvalModelCatalog: getCredentialIdAllowlist?.() !== undefined },
						),
					}
				: {}),
		};
	}

	/** The builder's credential list, narrowed to the eval thread's allowlist when one is set.
	 *  The allowlist is read per list call, like the workflow builder's, so a credential the
	 *  harness creates mid-run shows on the next card. */
	private createAgentCredentialProvider(
		user: User,
		projectId: string,
		agentId: string,
		getCredentialIdAllowlist?: () => string[] | undefined,
	): AgentCredentialProvider {
		const provider = Container.get(AgentsBuilderService).createCredentialProvider(
			user,
			projectId,
			agentId,
		);
		// Both runtimes pass a callback. Only eval threads with an allowlist need the wrapper.
		return getCredentialIdAllowlist?.() !== undefined
			? scopeCredentialProvider(provider, getCredentialIdAllowlist)
			: provider;
	}

	private getSkillService(
		user: User,
		assistantSkillsEnabled: boolean,
		skillSourcesEnabled?: boolean,
		workflowsInSkillsEnabled?: boolean,
	): InstanceAiSkillService | undefined {
		try {
			if (!Container.get(SkillsGate).isEnabled) return undefined;
			return Container.get(InstanceAiSkillsAdapterService).createService(
				user,
				assistantSkillsEnabled,
				skillSourcesEnabled,
				workflowsInSkillsEnabled,
			);
		} catch (error) {
			this.logger.warn('Failed to resolve the skills adapter; skill tools disabled', {
				error: ensureError(error).message,
			});
			return undefined;
		}
	}

	/**
	 * Resolve the builder-delegate adapter only when the `agents` module is
	 * active. The adapter class is statically imported (so its `@Service` is
	 * always registered), so the module-enabled check is what gates
	 * agent-building. Returns null when the module is off, so `builderDelegate`
	 * (and the agent builder tools it supplies) is simply absent from the
	 * context.
	 */
	private getBuilderDelegateAdapter(): InstanceAiBuilderDelegateAdapterService | null {
		if (!isAgentsAccessEnabled()) return null;
		try {
			return Container.get(InstanceAiBuilderDelegateAdapterService);
		} catch (error) {
			this.logger.warn('Failed to resolve builder delegate adapter; agent building disabled', {
				error: ensureError(error).message,
			});
			return null;
		}
	}

	/**
	 * Fail-open read of the AI Gateway config. Returns null when the instance is
	 * disabled or the fetch fails for any reason. Every consumer
	 * (node annotations, credential list, verifier) treats a null as "gateway not
	 * available", a valid degraded state. Backed by `AiGatewayService`'s own
	 * process-wide cache (1h TTL), so repeated calls are cheap.
	 */
	private async getGatewayConfigOrNull(): Promise<AiGatewayConfigDto | null> {
		try {
			this.aiGatewayService.assertEnabled();
			return await this.aiGatewayService.getGatewayConfig();
		} catch {
			return null;
		}
	}

	/**
	 * Reads the flag for the instance, as the server routes do. So the tool is in the chat only
	 * when its calls can work.
	 */
	private async isCustomMcpServersEnabled(): Promise<boolean> {
		try {
			if (!Container.get(ModuleRegistry).isActive('mcp-servers')) return false;
			const { CustomMcpServersGate } = await import('@n8n/backend-module-mcp-servers');
			return await Container.get(CustomMcpServersGate).isEnabled();
		} catch {
			return false;
		}
	}

	/** Resolves experiment assignments. */
	async resolveExperimentGates(user: User): Promise<InstanceAiFeatureFlags> {
		let flags: Awaited<ReturnType<PostHogClient['getFeatureFlags']>> = {};
		let skillSourcesEnabled = false;
		let workflowsInSkillsEnabled = false;
		try {
			const [userFlags, workflowsInSkillsFlag] = await Promise.allSettled([
				Container.get(PostHogClient).getFeatureFlags(user),
				(async () => await Container.get(WorkflowsInSkillsFlagGate).isEnabled())(),
			]);
			if (userFlags.status === 'fulfilled') flags = userFlags.value;
			workflowsInSkillsEnabled =
				workflowsInSkillsFlag.status === 'fulfilled' && workflowsInSkillsFlag.value;
			skillSourcesEnabled = Container.get(SkillSyncGate).isEnabled;
		} catch {
			// Leave unreadable flags unassigned.
		}
		const setupPanelVariant = flags[INSTANCE_AI_SETUP_PANEL_FLAG];
		const preferencesNoteVariant = flags[INSTANCE_AI_EMPTY_PREFERENCES_NOTE_FLAG];
		return {
			configEvalsEnabled: flags[CONFIG_EVALUATIONS_FLAG] === CONFIG_EVALUATIONS_ENABLED_VARIANT,
			conversationHistoryEnabled:
				flags[INSTANCE_AI_CONVERSATION_HISTORY_FLAG] ===
				INSTANCE_AI_CONVERSATION_HISTORY_ENABLED_VARIANT,
			draftWorkflowPreviewEnabled:
				flags[INSTANCE_AI_DRAFT_WORKFLOW_PREVIEW_FLAG] ===
				INSTANCE_AI_DRAFT_WORKFLOW_PREVIEW_ENABLED_VARIANT,
			setupPanelEnabled: setupPanelVariant === INSTANCE_AI_SETUP_PANEL_ENABLED_VARIANT,
			...(setupPanelVariant === 'control' || setupPanelVariant === 'variant'
				? { setupPanelVariant }
				: {}),
			nodeUsageEnabled: flags[INSTANCE_AI_NODE_USAGE_FLAG] === true,
			...(flags[GATEWAY_CREDITS_ADOPTION_NUDGES_FLAG] === 'variant'
				? { gatewayActionsEnabled: true }
				: {}),
			folderExplorationEnabled: true,
			...(flags[NODE_VERSION_PICKER_FLAG] === true ? { nodeVersionChangesEnabled: true } : {}),
			customMcpServersEnabled: await this.isCustomMcpServersEnabled(),
			instanceContextEnabled: this.globalConfig.activityLog.enabled,
			assistantSkillsEnabled: true,
			...(skillSourcesEnabled ? { skillSourcesEnabled } : {}),
			...(workflowsInSkillsEnabled ? { workflowsInSkillsEnabled } : {}),
			...(typeof preferencesNoteVariant === 'string' ? { preferencesNoteVariant } : {}),
			// Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
			...(flags[UNPUBLISHED_WORKFLOWS_REMINDER_FLAG] === 'variant'
				? { unpublishedWorkflowsReminderEnabled: true }
				: {}),
			// EOF Experiment cleanup
		};
	}

	/**
	 * Binds the reader to this conversation's user and project, so the tool can never widen its own
	 * scope: what it may see is decided here, not by anything the model passes in.
	 */
	private createActivityAdapter(user: User, projectId?: string): InstanceAiActivityService {
		const instanceContext = this.instanceContext;
		if (!instanceContext) throw new UnexpectedError('Instance context service is not available');

		const scope: InstanceContextScope = {
			surface: 'conversation',
			...(projectId !== undefined ? { projectId } : {}),
		};

		return {
			list: async (input) =>
				await instanceContext.list({
					user,
					scope,
					limit: input.limit,
					...(input.category !== undefined ? { category: input.category } : {}),
					...(input.resourceId !== undefined ? { resourceId: input.resourceId } : {}),
					...(input.beforeId !== undefined ? { beforeId: input.beforeId } : {}),
				}),
			expand: async (id) => await instanceContext.expand({ id, user, scope }),
		};
	}

	/**
	 * The summary and the tool name are agent-written text, so secrets and personal data
	 * are removed here. Redaction runs on the full text before the cut, so a secret
	 * that crosses the cut is still found.
	 */
	private createAgentFeedbackAdapter(user: User): InstanceAiAgentFeedbackService {
		return {
			send: ({ category, severity, summary, toolName, threadId, runId }) => {
				this.telemetry.track(TELEMETRY_EVENT.INSTANCE_AI.ASSISTANT_SENT_FEEDBACK, {
					user_id: user.id,
					...(threadId ? { thread_id: threadId } : {}),
					...(runId ? { run_id: runId } : {}),
					category,
					severity,
					summary: redactTelemetryText(summary, {
						maxLength: AGENT_FEEDBACK_SUMMARY_MAX_LENGTH,
						redactDates: true,
					}),
					...(toolName
						? {
								tool_name: redactTelemetryText(toolName, {
									maxLength: AGENT_FEEDBACK_TOOL_NAME_MAX_LENGTH,
									redactDates: true,
								}),
							}
						: {}),
				});
			},
		};
	}

	/** `source` is chosen here, never by the model: this is the assistant's write. */
	private createPreferenceAdapter(user: User): InstanceAiPreferenceService {
		const aiPreferenceService = this.aiPreferenceService;
		if (!aiPreferenceService) throw new UnexpectedError('AI preference service is not available');

		return {
			create: async ({ content, scope }) => {
				// The write, the refusal mapping and the events are shared with the MCP tool.
				const result = await writeAssistantPreference({
					aiPreferenceService,
					telemetry: this.telemetry,
					logger: this.logger,
					user,
					surface: 'aia',
					content,
					scope,
				});
				if (!result.ok) return result;
				// The card names the owner, so the write returns it.
				const { id, content: saved, userId, projectId } = result.preference;
				return { ok: true, preference: { id, content: saved, scope, userId, projectId } };
			},
			recordRejection: (reason, textLength, scope) => {
				this.telemetry.track(TELEMETRY_EVENT.CONTEXT.PREFERENCE_WRITE_REJECTED, {
					user_id: user.id,
					surface: 'aia',
					reason,
					// From the tool input, so the reported scope follows the tool instead of a constant
					// that turns wrong the day the tool offers a second scope.
					scope_type: scope,
					text_length: textLength,
				});
			},
		};
	}

	private createMcpAdapter(user: User): InstanceAiMcpService {
		// Templated rows are dropped rather than offered: this path reads credentials
		// without resolving expressions, so `createConnection` refuses them. Offering
		// one would walk the user to a credential picker and then an error.
		// Gateway-only rows are dropped for the same reason: this path connects with a
		// stored credential only.
		const isAiGatewayOnly = (server: McpRegistrySearchResult) =>
			server.authentication === 'none' && server.credential === AI_GATEWAY_MANAGED_TAG;
		const toSummaries = (servers: McpRegistrySearchResult[]): McpRegistryServerSummary[] =>
			servers
				.filter((server) => !server.isTemplated && !isAiGatewayOnly(server))
				.map((server) => ({
					slug: server.slug,
					title: server.title,
					description: server.description,
					tools: server.tools.map((tool) => tool.name),
				}));

		return {
			/** Connected servers are filtered out: `connected` answers what the user has,
			 *  so search only has to answer what they could add. */
			search: async (queries: string[]): Promise<McpRegistryServerSummary[]> => {
				const [servers, connections] = await Promise.all([
					Container.get(McpRegistryService).search(queries),
					this.listMcpRegistryConnections(user),
				]);
				const connected = new Set(connections.map((connection) => connection.slug));
				return toSummaries(servers.filter((server) => !connected.has(server.slug)));
			},
			getServers: async (slugs: string[]): Promise<McpRegistryConnectServerSummary[]> => {
				const servers = await Container.get(McpRegistryService).getBySlugs(slugs);
				return servers
					.filter((server) => {
						if (server.status !== 'active' || isAiGatewayMcpServer(server)) return false;
						const connection = resolveMcpRegistryConnection(server);
						return connection !== null && !connection.isTemplated;
					})
					.map((server) => ({
						slug: server.slug,
						title: server.title,
						description: server.tagline,
						// A paired server keeps its own options: this path never offers Gateway credits.
						usesCredentials: getMcpRegistryCredentialOptions(server).filter(
							({ credentialType }) => !isMcpAiGatewayAuthentication(credentialType),
						),
						tools: server.tools.map((tool) => tool.name),
					}));
			},
			listConnections: async (): Promise<Array<{ slug: string }>> =>
				await this.listMcpRegistryConnections(user),
		};
	}

	private createExecuteNodeAdapter(
		executeNodeService: ExecuteNodeService,
		user: User,
		allowSendingParameterValues: boolean,
		boundProjectId?: string,
		runNodeRequests: NodeRequestScope = sendToNetwork,
	): InstanceAiExecuteNodeService {
		const { resolveProjectId } = this.createProjectScopeHelpers(user, boundProjectId);
		return {
			execute: async (request) => {
				this.assertInstanceNotReadOnly('executions');
				// The caller supplies the node type and parameters, so a standalone run
				// authors a workflow. See ADR-20261012-require-create-and-execute-scopes-for-standalone-node-runs.
				const projectId = await resolveProjectId(['workflow:create', 'workflow:execute']);
				// The privacy setting hides the output items, so it keeps their files out of the chat too.
				const { storeOutputFile } = request;
				const storeOutputFiles =
					storeOutputFile && allowSendingParameterValues
						? async (
								items: Array<{ binary?: IBinaryKeyData }>,
								source: InstanceAiWorkflowFileSource,
							) => {
								// The output items name the file of each binary, so the model can tell which item a file belongs to.
								const fileIds = new Map<IBinaryData | string, string>();
								const stored = await storeItemFiles(
									items,
									storeOutputFile,
									`one node run returns at most ${MAX_RUN_OUTPUT_FILES} files`,
									{
										source,
										// The temporary workflow of a node run uses the default binary mode.
										combinedBinaryMode: false,
										inputBinaryIds: binaryIdsOf(request.input ?? []),
										onStored: (binary, fileId) => fileIds.set(binary.id ?? binary, fileId),
									},
								);
								return {
									...stored,
									fileIdOf: (binary: IBinaryData) => fileIds.get(binary.id ?? binary),
								};
							}
						: undefined;
				const input = request.input as
					| Array<{ json: IDataObject; binary?: IBinaryKeyData }>
					| undefined;
				// The tool resolves `binary` only from conversation files, so grant the run
				// exactly those, as the workflow runs of the Assistant do.
				const binaryDataAccess = input ? collectBinaryDataIds(input) : [];
				const result = await runNodeRequests(
					async () =>
						await executeNodeService.run(user, {
							type: request.type,
							version: request.version,
							config: {
								parameters: request.config.parameters as INodeParameters,
								credentials: request.config.credentials,
							},
							input,
							...(binaryDataAccess.length > 0 ? { binaryDataAccess } : {}),
							...(storeOutputFiles ? { storeOutputFiles } : {}),
							timeoutMs: request.timeoutMs,
							projectId,
						}),
				);
				return redactExecuteNodeResult(result, allowSendingParameterValues);
			},
		};
	}

	/** Reads the connection rows rather than resolving them into loadable servers:
	 *  resolving decrypts credentials per connection, and a row that fails to resolve
	 *  is still connected (one connection per user+slug). */
	private async listMcpRegistryConnections(user: User): Promise<Array<{ slug: string }>> {
		const connections = await Container.get(InstanceAiMcpRegistryService).listConnectionsForUser(
			user,
		);
		return [...new Set(connections.map((connection) => connection.serverSlug))].map((slug) => ({
			slug,
		}));
	}

	private buildAiGatewayNodeMeta(
		config: AiGatewayConfigDto | null,
		nodeName: string,
	): AiGatewayNodeMeta | undefined {
		if (!config) return undefined;
		if (!config.nodes.includes(nodeName)) return undefined;

		const meta: AiGatewayNodeMeta = { supported: true };
		const operations = config.supportedActions?.[nodeName];
		if (operations && Object.keys(operations).length > 0) meta.operations = operations;
		const minVersion = config.minNodeTypeVersion?.[nodeName];
		if (minVersion !== undefined) meta.minVersion = minVersion;
		const hiddenProperties = config.hiddenNodeProperties?.[nodeName];
		if (hiddenProperties && hiddenProperties.length > 0) meta.hiddenProperties = hiddenProperties;
		return meta;
	}

	private createWorkflowTemplateAdapter(): InstanceAiWorkflowTemplateService {
		const workflowTemplatesService = this.workflowTemplatesService;
		return {
			async getTemplate(templateId: string) {
				return await workflowTemplatesService.getTemplate(templateId);
			},
		};
	}

	/** Team projects are a quota, not a feature flag, so the read goes through `LicenseState`. */
	private teamProjectsLicensed(): boolean {
		return this.licenseState?.isTeamProjectsLicensed() ?? true;
	}

	private buildLicenseHints(): string[] {
		const hints: string[] = [];
		if (!this.license.isLicensed('feat:namedVersions')) {
			hints.push(
				'**Named workflow versions** — naming and describing workflow versions (update-workflow-version) is available on the Pro plan and above.',
			);
		}
		if (!this.license.isLicensed('feat:folders')) {
			hints.push(
				'**Folders** — organizing workflows into folders (list_folders, create_folder, delete_folder, move_workflow_to_folder) is available on registered Community Edition or paid plans.',
			);
		}
		if (!this.teamProjectsLicensed()) {
			hints.push(
				'**Team projects** — this instance has no team-project license. `list_projects` returns only the user personal project and the project of this conversation, even when the instance holds more. Do not offer to create or move resources into another project. Team projects need a plan upgrade.',
			);
		}
		if (this.licenseState?.isAPIDisabled()) {
			hints.push(
				'**n8n API**: the plan of this instance does not include the n8n API. Users cannot create API keys for this instance, so an n8n API credential (`n8nApi`) or the n8n node cannot connect to this instance. They can still connect to another n8n instance. Tell the user this before you give API key steps for this instance, before you build a workflow that calls its API, and before you open a setup card for it.',
			);
		}
		return hints;
	}

	/** Emit the gateway-availability telemetry event when the gateway is reachable. */
	private async trackGatewayAvailability(): Promise<void> {
		const config = await this.getGatewayConfigOrNull();
		if (!config) return;
		this.telemetry.track('instance_ai_gateway_available', {
			nodeCount: config.nodes.length,
			credentialTypeCount: config.credentialTypes.length,
		});
	}

	private assertInstanceNotReadOnly(resourceType: string) {
		if (this.instanceWriteAccess.isReadOnly()) {
			throw new Error(
				`Cannot modify ${resourceType} on a protected instance. This instance is in read-only mode.`,
			);
		}
	}

	private createProjectScopeHelpers(user: User, boundProjectId?: string) {
		const { projectRepository } = this;
		let personalProjectIdPromise: Promise<string> | null = null;

		const getPersonalProjectId = async () => {
			personalProjectIdPromise ??= projectRepository
				.getPersonalProjectForUserOrFail(user.id)
				.then((p) => p.id);
			return await personalProjectIdPromise;
		};

		const assertProjectScope = async (scopes: Scope[], projectId: string) => {
			const allowed = await userHasScopes(user, scopes, false, { projectId });
			if (!allowed) {
				throw new Error('User does not have the required permissions in this project');
			}
		};

		const resolveProjectId = async (scopes: Scope[], providedProjectId?: string) => {
			const projectId = providedProjectId ?? boundProjectId ?? (await getPersonalProjectId());
			await assertProjectScope(scopes, projectId);
			return projectId;
		};

		const resolveBoundProjectId = async (scopes: Scope[]) => {
			if (!boundProjectId) {
				throw new UnexpectedError(
					'Cannot create a resource: this Instance AI run has no bound project.',
				);
			}
			await assertProjectScope(scopes, boundProjectId);
			return boundProjectId;
		};

		/** A bound conversation may read across projects but writes only to its own project. */
		const assertInBoundProject = (projectId: string | undefined) => {
			if (boundProjectId !== undefined && projectId !== boundProjectId) {
				throw new OutsideThreadProjectError();
			}
		};

		const assertWorkflowInBoundProject = async (workflowId: string) => {
			if (boundProjectId === undefined) return;
			// A workflow shared into the bound project counts as part of it, as in the project's list.
			// A missing workflow falls through to the caller's not-found path.
			const projectIds = await this.sharedWorkflowRepository.findProjectIds(workflowId);
			if (projectIds.length > 0 && !projectIds.includes(boundProjectId)) {
				throw new OutsideThreadProjectError();
			}
		};

		const assertCredentialInBoundProject = async (
			credentialId: string,
			{ requireOwner = false }: { requireOwner?: boolean } = {},
		) => {
			if (boundProjectId === undefined) return;
			const owner = await Container.get(SharedCredentialsRepository).findCredentialOwningProject(
				credentialId,
			);
			if (!owner && requireOwner) {
				// An absent owner can mean a missing credential or an instance-wide credential.
				const existingIds = await Container.get(CredentialsRepository).findExistingIds([
					credentialId,
				]);
				if (existingIds.length === 0) throw new CredentialNotFoundError(credentialId);
			}
			if (owner || requireOwner) assertInBoundProject(owner?.id);
		};

		return {
			getPersonalProjectId,
			assertProjectScope,
			resolveProjectId,
			resolveBoundProjectId,
			assertInBoundProject,
			assertWorkflowInBoundProject,
			assertCredentialInBoundProject,
		};
	}

	private createWorkflowAdapter(
		user: User,
		threadId?: string,
		boundProjectId?: string,
		options: {
			nodeUsageGateOpen?: boolean;
			folderExploration?: boolean;
			setupPanelVariant?: 'control' | 'variant';
			allowSendingParameterValues?: boolean;
			temporaryWorkflowMarkers?: TemporaryWorkflowMarkers;
		} = {},
	): InstanceAiWorkflowService {
		const setupExperimentProperties = options.setupPanelVariant
			? {
					variant: options.setupPanelVariant,
					[`$feature/${INSTANCE_AI_SETUP_PANEL_FLAG}`]: options.setupPanelVariant,
				}
			: {};
		// The Assistant agent keeps its markers in its own thread state. The current
		// runtime uses the temporary workflow table.
		const markers = options.temporaryWorkflowMarkers;
		const isTemporary = async (workflowId: string) =>
			markers
				? await markers.has(workflowId)
				: await this.aiBuilderTemporaryWorkflowRepository.existsForWorkflow(workflowId);
		const unmarkTemporary = async (workflowId: string) =>
			markers
				? await markers.unmark(workflowId)
				: await this.aiBuilderTemporaryWorkflowRepository.unmark(workflowId);
		const foldersOn = options.folderExploration === true;
		// Attribution reveals folder ids, names and paths on every row, so it needs
		// the licence as well as the flag. Resolution stays on the flag alone so an
		// unlicensed instance still answers a folder request loudly (`unsupported`).
		const foldersAttributed = foldersOn && this.license.isLicensed('feat:folders');
		const { folderRepository, folderFinderService, projectService } = this;
		const {
			workflowService,
			workflowFinderService,
			workflowRepository,
			sharedWorkflowRepository,
			aiBuilderTemporaryWorkflowRepository,
			workflowHistoryService,
			enterpriseWorkflowService,
			executionRepository,
			license,
			telemetry,
			// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
			eventService,
			// EOF Experiment cleanup
			collaborationService,
			workflowCreationService,
			workflowDependencyQueryService,
		} = this;
		const logger = this.logger;
		const maxExecutionTimeout = this.globalConfig.executions.maxTimeout;
		const assertNotReadOnly = () => this.assertInstanceNotReadOnly('workflows');
		// Resolved once per context, upstream in `createContext`: the tool registers the action from
		// the method's presence, so nothing downstream has to know a rollout flag exists.
		const nodeUsageEnabled =
			options.nodeUsageGateOpen === true && workflowDependencyQueryService !== undefined;

		/**
		 * Which project a read targets. An explicit `projectId` wins, otherwise the thread's own
		 * project unless the caller widened to the whole instance. Shared by `list` and `nodeUsage`
		 * so the two never disagree about what "this project" means.
		 */
		const resolveTargetProjectId = (options?: {
			projectId?: string;
			scope?: 'project' | 'instance';
		}) => options?.projectId ?? (options?.scope !== 'instance' ? boundProjectId : undefined);
		const { resolveBoundProjectId, assertWorkflowInBoundProject } = this.createProjectScopeHelpers(
			user,
			boundProjectId,
		);
		const redactParameters = !(
			options.allowSendingParameterValues ?? this.allowSendingParameterValues
		);
		/**
		 * Workflow reads omit parameter values in this mode, so a write from that
		 * source would erase them. Block all workflow content writes.
		 */
		const assertParameterValuesAvailable = () => {
			if (redactParameters) {
				throw new UserError(
					'Cannot create or edit workflows while parameter values are hidden from n8n Assistant. An instance owner or admin can turn on "Send actual data values" in Settings > AI usage.',
				);
			}
		};

		/**
		 * Instance AI writes bypass the REST controller, so the editor write lock
		 * has to be honoured here — otherwise the agent silently overwrites the
		 * work of whoever is editing the workflow on the canvas right now.
		 */
		const assertNotLockedByEditor = async (workflowId: string) => {
			try {
				await collaborationService.ensureWorkflowEditable(workflowId);
			} catch (error) {
				if (error instanceof LockedError) throw new WorkflowEditorLockedError(workflowId);
				throw error;
			}
		};

		/**
		 * The folders the caller may name, per project. Access is checked with the
		 * same scope the `list_folders` tool uses, so a folder name is
		 * never revealed through a project the user cannot list folders in.
		 * Returns undefined when folders cannot be read at all (unlicensed or
		 * missing dependency), which the resolver reports as `unsupported`.
		 *
		 * Resolution must not depend on a capped scan: a project can hold more
		 * folders than `FOLDER_SCAN_LIMIT`, and a valid folder past that page must
		 * still resolve. So the request is looked up directly first — by id, or by
		 * the last path segment's name, which every resolver stage requires to
		 * match — and the capped scan only supplies the candidates listed on a miss.
		 */
		const readFoldersInScope = async (
			projectIds: string[],
			requested: { folderId?: string; folderPath?: string },
		): Promise<FolderInScope[] | undefined> => {
			if (!license.isLicensed('feat:folders') || !folderRepository) return undefined;

			const wantedLeaf =
				requested.folderPath !== undefined
					? normalizeFolderPath(requested.folderPath).split('/').at(-1)
					: undefined;

			// Checked once per project and reused below by both the direct lookup and
			// the fallback scan, instead of running the same scope query twice.
			const scopedProjectIds: string[] = [];
			for (const projectId of projectIds) {
				if (await userHasScopes(user, ['folder:list'], false, { projectId })) {
					scopedProjectIds.push(projectId);
				}
			}

			const byId = new Map<string, FolderInScope>();
			const add = (row: { id: string; name: string }, projectId: string) => {
				if (!byId.has(row.id))
					byId.set(row.id, { id: row.id, name: row.name, path: row.name, projectId });
			};
			for (const projectId of scopedProjectIds) {
				if (requested.folderId !== undefined && requested.folderId !== '') {
					try {
						add(
							await folderRepository.findOneOrFailFolderInProject(
								requested.folderId,
								projectId,
								'workflow',
							),
							projectId,
						);
					} catch {
						// Not in this project; the miss is reported after every project was tried.
					}
				} else if (wantedLeaf) {
					// Exact, not `LIKE`: the resolver applies the exact rules, and an exact
					// match must never be crowded out of a capped page by a substring one.
					const rows = await folderRepository.findManyByExactName(
						projectId,
						wantedLeaf,
						FOLDER_SCAN_LIMIT,
					);
					for (const row of rows) add(row, projectId);
				}
			}

			// Nothing matched directly: scan (capped) so the miss can list real folders.
			if (byId.size === 0) {
				for (const projectId of scopedProjectIds) {
					const rows = await folderRepository.getMany({
						filter: { projectId },
						select: { name: true },
						take: FOLDER_SCAN_LIMIT,
					});
					for (const row of rows) add(row, projectId);
				}
			}

			const folders = [...byId.values()];
			// Paths are needed for exact-path and suffix matching, and for the candidates
			// listed on a miss. One CTE for all folders in hand.
			const paths = await readFolderPaths(
				folderRepository,
				folders.map((folder) => folder.id),
			);
			return folders.map((folder) => ({ ...folder, path: paths.get(folder.id) ?? folder.name }));
		};

		/** Tells open editors to reload, mirroring what the REST controller does after a write. */
		const notifyWorkflowUpdated = async (workflowId: string) => {
			try {
				await collaborationService.broadcastWorkflowUpdate(workflowId, user.id);
			} catch (error) {
				// The write is already committed — a failed notification must not fail it.
				logger.warn('Failed to notify open editors of an AI workflow update', {
					threadId,
					workflowId,
					error: ensureError(error).message,
				});
			}
		};

		/** Every `list()` call is tracked in both rollout arms, so folder-scoped
		 *  calls have a denominator. Carries no folder names. */
		const trackListed = (props: {
			folderScope: 'none' | 'path' | 'id';
			recursive?: boolean;
			folderResolution?: 'resolved' | 'not_found' | 'ambiguous' | 'unsupported' | 'scope_too_wide';
			candidateCount?: number;
			scope: 'project' | 'instance';
			hasQuery: boolean;
			resultCount: number;
			total: number;
		}) => {
			// Telemetry must never fail a read.
			try {
				telemetry.track(TELEMETRY_EVENT.INSTANCE_AI.BUILDER_LISTED_WORKFLOWS, {
					user_id: user.id,
					...(threadId ? { thread_id: threadId } : {}),
					folder_exploration_enabled: foldersOn,
					folder_scope: props.folderScope,
					...(props.recursive !== undefined ? { recursive: props.recursive } : {}),
					...(props.folderResolution ? { folder_resolution: props.folderResolution } : {}),
					...(props.candidateCount !== undefined ? { candidate_count: props.candidateCount } : {}),
					scope: props.scope,
					has_query: props.hasQuery,
					result_count: props.resultCount,
					total: props.total,
				});
			} catch {
				// swallowed on purpose
			}
		};

		return {
			// Present only when the index is wired and the flag is on; the tool reads that presence
			// to decide whether the action exists at all.
			...(nodeUsageEnabled && workflowDependencyQueryService
				? {
						async nodeUsage(options): Promise<NodeUsageResult> {
							const targetProjectId = resolveTargetProjectId(options);
							const result = await workflowDependencyQueryService.getNodeTypeUsage(user, {
								...(targetProjectId ? { projectId: targetProjectId } : {}),
								...(options?.nodeType ? { nodeType: options.nodeType } : {}),
								...(options?.limit !== undefined ? { limit: options.limit } : {}),
							});

							return {
								workflowsInScope: result.workflowsInScope,
								...(result.nodeTypes ? { nodeTypes: result.nodeTypes } : {}),
								...(result.workflows
									? {
											workflows: result.workflows.map((workflow) => ({
												...workflow,
												updatedAt: workflow.updatedAt.toISOString(),
											})),
										}
									: {}),
								...(result.truncated ? { truncated: true } : {}),
							};
						},
					}
				: {}),

			async list(options) {
				// The target project goes in as a *filter* on `getMany`, which resolves readability
				// from the user's own project/workflow roles — so this can only narrow the set the
				// caller could already read, never widen it. Writes keep using
				// `resolveBoundProjectId` and stay locked to the bound project.
				const targetProjectId = resolveTargetProjectId(options);

				// Telemetry dimensions, computed once so both early returns and the
				// normal return report the same scope kind. A folder-addressed call
				// only counts as folder-scoped when the flag is actually on.
				// `folderId` wins when both are given, the same way the resolver reads them.
				const folderScope: 'none' | 'path' | 'id' = foldersOn
					? options?.folderId !== undefined
						? 'id'
						: options?.folderPath !== undefined
							? 'path'
							: 'none'
					: 'none';
				const listScope: 'project' | 'instance' =
					options?.scope === 'instance' ? 'instance' : 'project';

				/** Every folder failure reports the same empty result and one telemetry row. */
				const failFolderResolution = (folderResolution: FolderResolutionFailure) => {
					trackListed({
						folderScope,
						recursive: options?.recursive !== false,
						folderResolution: toTelemetryReason(folderResolution.reason),
						candidateCount: folderResolution.candidates.length,
						scope: listScope,
						hasQuery: Boolean(options?.query),
						resultCount: 0,
						total: 0,
					});
					return { workflows: [], total: 0, totalInScope: 0, folderResolution };
				};

				// Folder scoping. Resolved strictly; an unresolved folder returns empty rows
				// plus `folderResolution`, never a wider set (see resolveRequestedFolder).
				let folderIds: string[] | undefined;
				if (foldersOn && (options?.folderPath !== undefined || options?.folderId !== undefined)) {
					const requested = options.folderId ?? options.folderPath ?? '';
					const projectIds = targetProjectId
						? [targetProjectId]
						: (await projectService.getAccessibleProjects(user)).map((project) => project.id);
					// One folder query per project, so a caller with access to very many
					// projects is asked to name one instead of the instance paying for all.
					if (targetProjectId === undefined && projectIds.length > FOLDER_SCAN_PROJECT_LIMIT) {
						return failFolderResolution({ requested, reason: 'scope-too-wide', candidates: [] });
					}
					const foldersInScope = await readFoldersInScope(projectIds, {
						folderPath: options.folderPath,
						folderId: options.folderId,
					});
					const resolved = resolveRequestedFolder(
						{ folderPath: options.folderPath, folderId: options.folderId },
						foldersInScope,
					);
					if (!('folderId' in resolved)) {
						return failFolderResolution({ requested, ...resolved });
					}
					// Recursion is part of the contract, so a missing finder is reported the
					// same way an unlicensed instance is. Reading only the folder's top level
					// would silently answer a different question.
					if (!folderFinderService) {
						return failFolderResolution({ requested, reason: 'unsupported', candidates: [] });
					}
					// Expanded here, not in the repository: the plain list query treats
					// `parentFolderId` as an exact match, so relying on it would silently
					// return only the folder's top level.
					const expanded = await folderFinderService.findFolderFilterIdsWithoutAccessCheck(
						resolved.folderId,
						options.recursive !== false,
					);
					// No ids means the folder went away between the scan and the expansion.
					// The repository drops an empty `parentFolderIds` filter, which would
					// list the whole scope, so report the miss instead.
					if (expanded.length === 0) {
						return failFolderResolution({
							requested,
							reason: 'not-found',
							candidates: listCandidatePaths(foldersInScope ?? []),
						});
					}
					folderIds = expanded;
				}

				const scopeFilter = {
					...(options?.status === 'all' ? {} : { isArchived: options?.status === 'archived' }),
					...(targetProjectId ? { projectId: targetProjectId } : {}),
					// Part of the scope, not of the name filter: `totalInScope` has to describe the
					// same node-type-filtered set, or the "hidden workflows" note misreports.
					...(nodeUsageEnabled && options?.nodeTypes?.length
						? { nodeTypes: options.nodeTypes }
						: {}),
					...(folderIds ? { parentFolderIds: folderIds } : {}),
				};
				const filter = {
					...scopeFilter,
					...(options?.query ? { query: options.query } : {}),
				};

				const { workflows, count } = await workflowService.getMany(user, {
					take: options?.limit ?? 50,
					filter,
				});

				// Count the same scope without the name filter so callers can tell a
				// filtered subset apart from the full inventory. Only worth a second
				// query when a filter was actually applied, and `take` must stay >= 1:
				// the repository skips pagination for a falsy take and would load every row.
				const totalInScope = options?.query
					? (await workflowService.getMany(user, { take: 1, filter: scopeFilter })).count
					: count;

				// Only when the listing can span projects — on a single-project listing it
				// would repeat the same project on every row.
				const attributeProjects = targetProjectId === undefined;

				const rows = workflows.filter((wf): wf is WorkflowEntity => 'versionId' in wf);

				// Attribution must not reveal a folder the caller could not list on its own
				// project — the same rule `readFoldersInScope` applies to resolution. A
				// folder always belongs to the row's own `homeProject`, never to whatever
				// project the listing was scoped to: a workflow shared into `targetProjectId`
				// can still have its folder in a different project the caller cannot list.
				// One `folder:list` check per distinct project on the page, not per row.
				const rowFolderProjectId = (wf: WorkflowEntity): string | undefined =>
					readHomeProject(wf)?.id;
				const folderProjectIds = foldersAttributed
					? [
							...new Set(
								rows.flatMap((wf) => (readParentFolder(wf) ? (rowFolderProjectId(wf) ?? []) : [])),
							),
						]
					: [];
				const scopedFolderProjectIds = new Set(
					(
						await Promise.all(
							folderProjectIds.map(
								async (projectId) =>
									[
										projectId,
										await userHasScopes(user, ['folder:list'], false, { projectId }),
									] as const,
							),
						)
					)
						.filter(([, allowed]) => allowed)
						.map(([projectId]) => projectId),
				);
				const canAttributeFolder = (wf: WorkflowEntity): boolean => {
					if (!foldersAttributed) return false;
					const projectId = rowFolderProjectId(wf);
					return projectId !== undefined && scopedFolderProjectIds.has(projectId);
				};

				// The repository's default select already joined `parentFolder`; until now
				// the mapping discarded it. Only the root-relative path needs a lookup,
				// and only for the folders on this page the caller may see.
				const folderPaths =
					scopedFolderProjectIds.size > 0 && folderRepository
						? await readFolderPaths(
								folderRepository,
								rows.flatMap((wf) =>
									canAttributeFolder(wf) ? (readParentFolder(wf)?.id ?? []) : [],
								),
							)
						: new Map<string, string>();

				trackListed({
					folderScope,
					...(folderIds
						? { recursive: options?.recursive !== false, folderResolution: 'resolved' }
						: {}),
					scope: listScope,
					hasQuery: Boolean(options?.query),
					resultCount: rows.length,
					total: count,
				});

				return {
					workflows: rows.map((wf): WorkflowSummary => {
						const project = attributeProjects ? readHomeProject(wf) : undefined;
						const parent = canAttributeFolder(wf) ? readParentFolder(wf) : undefined;
						const folder: WorkflowFolderRef | undefined = parent
							? {
									id: parent.id,
									name: parent.name,
									// A root folder's path is its own name; a missing lookup still leaves a usable answer.
									path: folderPaths.get(parent.id) ?? parent.name,
								}
							: undefined;
						return {
							id: wf.id,
							name: wf.name,
							versionId: wf.versionId,
							activeVersionId: wf.activeVersionId ?? null,
							isArchived: wf.isArchived,
							createdAt: wf.createdAt.toISOString(),
							updatedAt: wf.updatedAt.toISOString(),
							...(project ? { project } : {}),
							...(folder ? { folder } : {}),
						};
					}),
					total: count,
					totalInScope,
				};
			},

			async get(workflowId: string) {
				const workflow = await workflowFinderService.findWorkflowForUser(workflowId, user, [
					'workflow:read',
				]);

				if (!workflow) {
					throw new WorkflowNotFoundError(workflowId);
				}

				return await toWorkflowDetailWithChecksum(workflow, { redactParameters });
			},

			async archive(workflowId: string) {
				assertNotReadOnly();
				await assertWorkflowInBoundProject(workflowId);
				await assertNotLockedByEditor(workflowId);
				const result = await workflowService.archive(user, workflowId, {
					skipArchived: true,
					source: 'n8n-ai',
				});
				if (!result) {
					throw new WorkflowNotFoundError(workflowId);
				}
				await notifyWorkflowUpdated(workflowId);
			},

			async unarchive(workflowId: string) {
				assertNotReadOnly();
				await assertWorkflowInBoundProject(workflowId);
				const result = await workflowService.unarchive(user, workflowId, { source: 'n8n-ai' });
				if (!result) {
					throw new WorkflowNotFoundError(workflowId);
				}
			},

			async clearAiTemporary(workflowId: string) {
				assertNotReadOnly();
				const workflow = await workflowFinderService.findWorkflowForUser(workflowId, user, [
					'workflow:update',
				]);
				if (!workflow) return;
				if (!(await isTemporary(workflowId))) return;

				await unmarkTemporary(workflowId);
			},

			async archiveIfAiTemporary(workflowId: string) {
				assertNotReadOnly();
				const workflow = await workflowFinderService.findWorkflowForUser(workflowId, user, [
					'workflow:update',
				]);
				if (!workflow) return false;
				if (!(await isTemporary(workflowId))) return false;
				if (workflow.isArchived) {
					await unmarkTemporary(workflowId);
					return false;
				}

				await workflowService.archive(user, workflowId, { skipArchived: true, source: 'n8n-ai' });
				await unmarkTemporary(workflowId);
				return true;
			},

			async publish(
				workflowId: string,
				options?: { versionId?: string; name?: string; description?: string },
			) {
				await assertWorkflowInBoundProject(workflowId);
				await assertNotLockedByEditor(workflowId);
				const wf = await workflowService.activateWorkflow(user, workflowId, {
					versionId: options?.versionId,
					name: options?.name,
					description: options?.description,
					source: 'n8n-ai',
				});
				if (!wf.activeVersionId) {
					throw new Error(`Workflow ${workflowId} was not activated — no active version set`);
				}

				if (threadId) {
					telemetry.track('Builder published workflow', {
						...setupExperimentProperties,
						user_id: user.id,
						thread_id: threadId,
						workflow_id: workflowId,
						executed_by: 'ai',
					});
				}

				await notifyWorkflowUpdated(workflowId);

				return { activeVersionId: wf.activeVersionId };
			},

			async getPublishReviewBlock(workflowId: string, versionId?: string) {
				const workflow = await workflowFinderService.findWorkflowForUser(workflowId, user, [
					'workflow:publish',
				]);
				if (!workflow) throw new WorkflowNotFoundError(workflowId);
				// The publish refuses archived workflows with its own error, and they cannot go to review.
				if (workflow.isArchived) return undefined;

				const targetVersionId = versionId ?? workflow.versionId;
				// Same as the publish: the live version goes live again without the review rules.
				if (targetVersionId === workflow.activeVersionId) return undefined;

				try {
					await Container.get(WorkflowPublishGuardProxy).assertCanPublish(workflowId, {
						versionId: targetVersionId,
					});
					return undefined;
				} catch (error) {
					if (error instanceof WorkflowPublishBlockedError) return error.details.reason;
					throw error;
				}
			},

			async unpublish(workflowId: string) {
				await assertWorkflowInBoundProject(workflowId);
				await assertNotLockedByEditor(workflowId);
				await workflowService.deactivateWorkflow(user, workflowId, {
					source: 'n8n-ai',
				});
				await notifyWorkflowUpdated(workflowId);
			},

			async getAsWorkflowJSON(workflowId: string, versionId?: string) {
				const wf = await workflowFinderService.findWorkflowForUser(workflowId, user, [
					'workflow:read',
				]);
				if (!wf) throw new WorkflowNotFoundError(workflowId);
				if (!versionId) return toWorkflowJSON(wf, { redactParameters });
				const version = await workflowHistoryService.getVersion(user, workflowId, versionId);
				// The version stores its own engine, so its source must not show the draft's engine.
				const settings = Container.get(WorkflowVersionedSettingsService).forVersionRun(
					wf.settings,
					version,
				);
				return toWorkflowJSON({ ...wf, settings }, { redactParameters, graph: version });
			},

			async getPinnedDataSummary(workflowId: string) {
				const wf = await workflowFinderService.findWorkflowForUser(workflowId, user, [
					'workflow:read',
				]);
				if (!wf) throw new WorkflowNotFoundError(workflowId);
				return Object.entries(wf.pinData ?? {}).map(([nodeName, items]) => ({
					nodeName,
					itemCount: Array.isArray(items) ? items.length : 0,
				}));
			},

			async getWorkflowHead(workflowId: string) {
				const head = await workflowFinderService.findWorkflowHeadForUser(workflowId, user, [
					'workflow:read',
				]);
				if (!head) throw new WorkflowNotFoundError(workflowId);
				return {
					versionId: head.versionId,
					activeVersionId: head.activeVersionId,
					updatedAt: head.updatedAt.getTime(),
				};
			},

			async getWorkflowSnapshot(workflowId: string) {
				const wf = await workflowFinderService.findWorkflowForUser(workflowId, user, [
					'workflow:read',
				]);
				if (!wf) throw new WorkflowNotFoundError(workflowId);
				return {
					json: toWorkflowJSON(wf, { redactParameters }),
					versionId: wf.versionId,
					updatedAt: wf.updatedAt.getTime(),
				};
			},

			async getLatestRunData(workflowId: string) {
				// Caller must be able to read the workflow's executions, the same scopes
				// the executions API requires. Silent null on no-access keeps validation
				// usable even when access was revoked between fetches — validation
				// degrades gracefully instead of throwing in the middle of a per-node loop.
				const accessible = await workflowFinderService.findWorkflowForUser(workflowId, user, [
					'workflow:read',
					'execution:read',
				]);
				if (!accessible) return null;

				// A workflow can have runs on both engines, for example after a switch
				// of its engine. The newer run wins.
				const [latest, latestV2] = await Promise.all([
					executionRepository.findOne({
						select: ['id', 'startedAt'],
						where: { workflowId },
						order: { startedAt: 'DESC' },
					}),
					// A data plane failure must not hide the v1 run data from validation.
					loadLatestEngineV2ExecutionForViewer(workflowId, user).catch((error: unknown) => {
						logger.warn('Failed to read the latest engine v2 execution', {
							workflowId,
							error: ensureError(error).message,
						});
						return undefined;
					}),
				]);
				if (latestV2 && !isOlderRun(latestV2.startedAt, latest?.startedAt)) {
					return latestV2.data?.resultData?.runData ?? null;
				}
				if (!latest) return null;

				const execution = await loadExecutionForViewer(latest.id, user);
				return execution?.data?.resultData?.runData ?? null;
			},

			async createFromWorkflowJSON(
				json: WorkflowJSON,
				options?: { markAsAiTemporary?: boolean; folderPath?: string; folderId?: string },
			) {
				assertNotReadOnly();
				assertParameterValuesAvailable();
				const projectId = await resolveBoundProjectId(['workflow:create']);

				// Resolve the target folder BEFORE anything is written. A workflow that
				// lands at the root when the user named a folder is the silent degradation
				// folder addressing exists to remove, so an unresolved folder is an error,
				// not a fallback. Writes stay locked to the bound project, so only its
				// folders are in scope.
				let placement: FolderInScope | undefined;
				if (foldersOn && (options?.folderPath !== undefined || options?.folderId !== undefined)) {
					const requested = options.folderId ?? options.folderPath ?? '';
					const foldersInScope = await readFoldersInScope([projectId], {
						folderPath: options.folderPath,
						folderId: options.folderId,
					});
					const resolved = resolveRequestedFolder(
						{ folderPath: options.folderPath, folderId: options.folderId },
						foldersInScope,
					);
					if (!('folderId' in resolved)) {
						throw new FolderResolutionError({ requested, ...resolved });
					}
					placement = foldersInScope?.find((folder) => folder.id === resolved.folderId);
				}

				// Without an explicit order the engine falls back to legacy v0, which walks
				// the graph breadth-first. Generated code still wins if it sets its own order
				// or engine.
				const settings = Container.get(WorkflowEngineDefaults).applyTo({
					executionOrder: 'v1',
					...(json.settings ?? {}),
				});
				assertExecutionTimeoutWithinMax(settings.executionTimeout, maxExecutionTimeout);

				// Checked before the create, so a workflow that cannot be marked is not written.
				if (options?.markAsAiTemporary && !markers && !threadId) {
					throw new UnexpectedError(
						'Cannot mark AI-builder temporary workflow without a thread ID',
					);
				}

				// The shell has no nodes: the `update()` below adds the content, so the
				// content checks of the save path stay in one place.
				const saved = await workflowCreationService.createWorkflow(
					user,
					workflowRepository.create({
						name: json.name,
						nodes: [] as INode[],
						connections: {},
						settings,
					} as Partial<WorkflowEntity>),
					{
						projectId,
						source: 'n8n-ai',
						skipHistoryVersion: true,
						...(placement ? { parentFolderId: placement.id } : {}),
					},
				);

				// Now update with actual nodes — this creates the WorkflowHistory entry
				// needed for activation and publishing.
				const nodes = sanitizeCredentialReferencesForSave(json.nodes);
				let updateData = workflowRepository.create({
					name: json.name,
					nodes: nodes as unknown as INode[],
					connections: json.connections as unknown as IConnections,
					// The create can raise settings to instance defaults. Send the stored ones.
					settings: saved.settings ?? settings,
					pinData: sdkPinDataToRuntime(json.pinData),
					nodeGroups: sdkNodeGroupsToRuntime(json.nodeGroups),
				} as Partial<WorkflowEntity>);

				let updated: WorkflowEntity;
				try {
					// The marker is not part of the create transaction. Marking here puts a
					// failed write on the cleanup path, so the shell does not stay behind.
					if (options?.markAsAiTemporary) {
						if (markers) await markers.mark(saved.id);
						else if (threadId) await aiBuilderTemporaryWorkflowRepository.mark(saved.id, threadId);
					}

					// Enforce credential tamper protection — same guard as the
					// REST controller (workflows.controller PATCH /:workflowId).
					// oxlint-disable-next-line typescript/no-deprecated
					if (license.isSharingEnabled()) {
						updateData = await enterpriseWorkflowService.preventTampering(
							updateData,
							saved.id,
							user,
						);
					}

					updated = await workflowService.update(user, updateData, saved.id, {
						source: 'n8n-ai',
					});
				} catch (error) {
					logger.warn('AI-builder workflow save failed', {
						threadId,
						workflowId: saved.id,
						error: ensureError(error).message,
					});
					try {
						const archived = await workflowService.archive(user, saved.id, {
							skipArchived: true,
							source: 'n8n-ai',
						});
						if (archived && options?.markAsAiTemporary) {
							await unmarkTemporary(saved.id);
						}
					} catch (cleanupError) {
						logger.warn('Failed to clean up AI-builder workflow shell after create failure', {
							threadId,
							workflowId: saved.id,
							error: ensureError(cleanupError).message,
						});
					}
					throw error;
				}

				if (threadId) {
					// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
					eventService.emit('experiment-assistant-change-saved', {
						userId: user.id,
						at: Date.now(),
					});
					// EOF Experiment cleanup
					telemetry.track('Builder created workflow', {
						...setupExperimentProperties,
						user_id: user.id,
						thread_id: threadId,
						workflow_id: updated.id,
						folder_placement: placement ? 'resolved' : 'none',
					});
				}

				const detail = await toWorkflowDetailWithChecksum(updated, { redactParameters });
				if (placement) {
					detail.folder = { id: placement.id, name: placement.name, path: placement.path };
				}
				return detail;
			},

			async updateFromWorkflowJSON(
				workflowId: string,
				json: WorkflowJSON,
				options?: { expectedChecksum?: string },
			) {
				assertNotReadOnly();
				assertParameterValuesAvailable();
				await assertWorkflowInBoundProject(workflowId);
				await assertNotLockedByEditor(workflowId);
				const settings = (json.settings ?? {}) as IWorkflowSettings;
				// Loaded on first use only. The checks below share one query.
				let storedWorkflow: Promise<WorkflowEntity | null> | undefined;
				const getStoredWorkflow = async () =>
					await (storedWorkflow ??= workflowRepository.findOne({ where: { id: workflowId } }));

				// Only a changed value is checked, so a workflow saved before the
				// maximum was lowered stays saveable.
				if (exceedsMaxExecutionTimeout(settings.executionTimeout, maxExecutionTimeout)) {
					const existingWorkflow = await getStoredWorkflow();
					if (existingWorkflow?.settings?.executionTimeout !== settings.executionTimeout) {
						assertExecutionTimeoutWithinMax(settings.executionTimeout, maxExecutionTimeout);
					}
				}

				// Strip redactionPolicy if the user lacks the required directional scope —
				// mirrors the check in WorkflowService.update().
				if (settings.redactionPolicy !== undefined) {
					const [existingWorkflow, ownerProject] = await Promise.all([
						getStoredWorkflow(),
						sharedWorkflowRepository.getWorkflowOwningProject(workflowId),
					]);

					const currentPolicy = existingWorkflow?.settings?.redactionPolicy;

					if (settings.redactionPolicy !== currentPolicy) {
						const requiredScopes = getRequiredRedactionScopes(
							currentPolicy,
							settings.redactionPolicy,
						);

						const canUpdateRedaction =
							ownerProject &&
							(await userHasScopes(user, requiredScopes, false, { projectId: ownerProject.id }));

						if (!canUpdateRedaction) {
							delete settings.redactionPolicy;
						}
					}
				}

				const nodes = sanitizeCredentialReferencesForSave(json.nodes);
				let updateData = workflowRepository.create({
					name: json.name,
					nodes: nodes as unknown as INode[],
					connections: json.connections as unknown as IConnections,
					settings,
					pinData: sdkPinDataToRuntime(json.pinData),
					nodeGroups: sdkNodeGroupsToRuntime(json.nodeGroups),
				} as Partial<WorkflowEntity>);

				let updated: WorkflowEntity;
				try {
					// Enforce credential tamper protection — same guard as the
					// REST controller (workflows.controller PATCH /:workflowId).
					// oxlint-disable-next-line typescript/no-deprecated
					if (license.isSharingEnabled()) {
						updateData = await enterpriseWorkflowService.preventTampering(
							updateData,
							workflowId,
							user,
						);
					}

					updated = await workflowService.update(user, updateData, workflowId, {
						source: 'n8n-ai',
						...(options?.expectedChecksum ? { expectedChecksum: options.expectedChecksum } : {}),
					});
				} catch (error) {
					if (error instanceof ConflictError) {
						throw new WorkflowSaveConflictError(workflowId);
					}
					if (error instanceof NotFoundError) {
						throw new WorkflowNotFoundError(workflowId);
					}
					logger.warn('AI-builder workflow save failed', {
						threadId,
						workflowId,
						error: ensureError(error).message,
					});
					throw error;
				}

				if (threadId) {
					// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
					eventService.emit('experiment-assistant-change-saved', {
						userId: user.id,
						at: Date.now(),
					});
					// EOF Experiment cleanup
					telemetry.track('Builder modified workflow', {
						...setupExperimentProperties,
						user_id: user.id,
						thread_id: threadId,
						workflow_id: workflowId,
					});
				}

				// Tell open editors to reload so a clean canvas picks up state this
				// save replaced (e.g. cleared pinned data). A dirty canvas keeps its
				// local changes and resolves them via the conflict dialog (INS-1216).
				await notifyWorkflowUpdated(workflowId);

				return await toWorkflowDetailWithChecksum(updated, { redactParameters });
			},

			async listVersions(workflowId, options) {
				const take = options?.limit ?? 20;
				const skip = options?.skip ?? 0;
				const versions = await workflowHistoryService.getList(user, workflowId, take, skip);

				// Fetch the workflow to determine active/draft version IDs
				const workflow = await workflowFinderService.findWorkflowForUser(workflowId, user, [
					'workflow:read',
				]);
				const activeVersionId = workflow?.activeVersionId ?? null;
				const currentDraftVersionId = workflow?.versionId ?? null;

				return versions.map(
					(v): WorkflowVersionSummary => ({
						versionId: v.versionId,
						name: v.name ?? null,
						description: v.description ?? null,
						authors: v.authors,
						createdAt: v.createdAt.toISOString(),
						autosaved: v.autosaved ?? false,
						isActive: v.versionId === activeVersionId,
						isCurrentDraft: v.versionId === currentDraftVersionId,
					}),
				);
			},

			async getVersion(workflowId, versionId) {
				const version = await workflowHistoryService.getVersion(user, workflowId, versionId);

				// Fetch the workflow to determine active/draft version IDs
				const workflow = await workflowFinderService.findWorkflowForUser(workflowId, user, [
					'workflow:read',
				]);
				const activeVersionId = workflow?.activeVersionId ?? null;
				const currentDraftVersionId = workflow?.versionId ?? null;

				return {
					versionId: version.versionId,
					name: version.name ?? null,
					description: version.description ?? null,
					authors: version.authors,
					createdAt: version.createdAt.toISOString(),
					autosaved: version.autosaved ?? false,
					isActive: version.versionId === activeVersionId,
					isCurrentDraft: version.versionId === currentDraftVersionId,
					nodes: (version.nodes ?? []).map(
						(n): WorkflowNode => ({
							name: n.name,
							type: n.type,
							typeVersion: n.typeVersion,
							parameters: redactParameters ? undefined : (n.parameters as Record<string, unknown>),
							position: n.position,
						}),
					),
					connections: version.connections as Record<string, unknown>,
				} satisfies WorkflowVersionDetail;
			},

			async restoreVersion(workflowId, versionId) {
				assertParameterValuesAvailable();
				await assertWorkflowInBoundProject(workflowId);
				await assertNotLockedByEditor(workflowId);
				const version = await workflowHistoryService.getVersion(user, workflowId, versionId);

				const updateData = workflowRepository.create({
					nodes: version.nodes,
					connections: version.connections,
					// Restore the group state from the same snapshot so groups stay consistent
					// with the restored graph (history rows always carry nodeGroups).
					nodeGroups: version.nodeGroups,
				} as Partial<WorkflowEntity>);

				const updated = await workflowService.update(user, updateData, workflowId, {
					source: 'n8n-ai',
					restoredVersionSettings: version.settings,
				});

				await notifyWorkflowUpdated(workflowId);
				return await toWorkflowDetailWithChecksum(updated, { redactParameters });
			},

			...(this.license.isLicensed('feat:namedVersions')
				? {
						async updateVersion(
							workflowId: string,
							versionId: string,
							data: { name?: string | null; description?: string | null },
						) {
							await assertWorkflowInBoundProject(workflowId);
							await workflowHistoryService.updateVersionForUser(
								user,
								workflowId,
								versionId,
								data,
								'n8n-ai',
							);
						},
					}
				: {}),
		};
	}

	private createExecutionAdapter(
		user: User,
		allowSendingParameterValues: boolean,
		pushRef?: string,
		threadId?: string,
		boundProjectId?: string,
		runNodeRequests: NodeRequestScope = sendToNetwork,
	): InstanceAiExecutionService {
		const {
			workflowFinderService,
			workflowRunner,
			activeExecutions,
			executionRepository,
			workflowHistoryService,
			nodeTypes,
			roleService,
			telemetry,
			logger,
			globalConfig,
			eventService,
		} = this;
		const assertNotReadOnly = () => this.assertInstanceNotReadOnly('executions');
		const { assertWorkflowInBoundProject } = this.createProjectScopeHelpers(user, boundProjectId);

		const DEFAULT_TIMEOUT_MS = 5 * Time.minutes.toMilliseconds;
		const MAX_TIMEOUT_MS = 10 * Time.minutes.toMilliseconds;

		/**
		 * Verify that the user has access to the workflow that owns this execution.
		 * Reads require `execution:read`, as in the executions API, because a
		 * custom role can grant `workflow:read` without it.
		 * Returns the execution or throws "not found" if unauthorized/missing.
		 */
		const assertExecutionAccess = async (
			executionId: string,
			scopes: Scope[] = ['workflow:read', 'execution:read'],
		) => {
			// An engine v2 execution has a UUID id and lives only on the data plane.
			if (isExecutionIdV2(executionId)) {
				const execution = await loadEngineV2ExecutionMetadataForViewer(executionId, user, scopes);
				if (!execution) {
					throw new Error(`Execution ${executionId} not found`);
				}
				return execution;
			}

			// A manual execution that n8n did not save stays readable only for the user who
			// started it, until pruning hard-deletes it.
			const execution =
				(await executionRepository.findSingleExecution(executionId, { includeData: false })) ??
				(await findUnsavedManualExecutionForViewer(executionId, user));
			if (!execution) {
				throw new Error(`Execution ${executionId} not found`);
			}
			const workflow = await workflowFinderService.findWorkflowForUser(
				execution.workflowId,
				user,
				scopes,
			);
			if (!workflow) {
				throw new Error(`Execution ${executionId} not found`);
			}
			return execution;
		};

		/**
		 * Load an execution's data for the agent, redacted for this user. Only call
		 * it after `assertExecutionAccess`, or for a run this adapter started.
		 */
		const loadExecution = async (executionId: string) => {
			const execution = await loadExecutionForViewer(executionId, user);
			if (!execution) {
				throw new Error(`Execution ${executionId} not found`);
			}
			return execution;
		};

		/** The outcome of a run, read back for the agent. Missing data reads as `unknown`. */
		const readOutcome = async (
			executionId: string,
			subNodeTarget?: string,
		): Promise<{
			result: ExecutionResult;
			execution?: IExecutionResponse;
		}> => {
			const execution = await loadExecutionForViewer(executionId, user);
			if (!execution) {
				return { result: { executionId, status: 'unknown' } satisfies ExecutionResult };
			}
			const result = await extractExecutionResult(
				execution,
				allowSendingParameterValues,
				nodeTypes,
				subNodeTarget,
			);
			// A caller can read more from the execution without a second load.
			return { result, execution };
		};

		/**
		 * The v1 status of an engine v2 execution of `workflowId`. Only call it after
		 * an access check on that workflow.
		 */
		const readEngineV2Status = async (executionId: ExecutionIdV2, workflowId: string) => {
			const execution = await Container.get(EngineV2ExecutionReader).findOne(
				executionId,
				[workflowId],
				{ includeData: false },
			);
			return execution?.status;
		};

		const cancelEngineV2Run = async (executionId: ExecutionIdV2) => {
			try {
				await withTimeout(
					Container.get(EngineDataPlaneProxyService).cancelExecution(executionId),
					ENGINE_V2_CALL_TIMEOUT_MS,
					() => new OperationalError('Cancelling the engine v2 run timed out'),
				);
			} catch {
				// A failed or slow cancel must not hide the outcome of the wait.
			}
		};

		const settleEngineV2Wait = async (
			executionId: ExecutionIdV2,
			workflowId: string,
			outcome: EngineV2RunOutcome,
			timeoutMs: number,
		): Promise<ExecutionWaitOutcome> => {
			switch (outcome.kind) {
				case 'finished':
				// As in v1, a paused run counts as settled.
				case 'paused':
					return { kind: 'completed' };
				case 'aborted':
					await cancelEngineV2Run(executionId);
					return { kind: 'cancelled', reason: 'abort', message: 'Execution was cancelled' };
				case 'timeout': {
					// The end event can be lost, or the run waits in a way that is not a pause.
					const status = await withTimeout(
						readEngineV2Status(executionId, workflowId),
						ENGINE_V2_CALL_TIMEOUT_MS,
						() => new OperationalError('Reading the engine v2 run status timed out'),
					).catch(() => undefined);
					if (status !== undefined && !isEngineV2ExecutionUnsettled(status)) {
						return { kind: 'completed' };
					}
					await cancelEngineV2Run(executionId);
					return {
						kind: 'cancelled',
						reason: 'timeout',
						message: `Execution timed out after ${timeoutMs}ms and was cancelled`,
					};
				}
			}
		};

		/**
		 * Returns a function that records the run in the audit log under the user, as
		 * a manual run from the editor does. It reads the project before the run
		 * starts, so the record does not wait for a lookup after the start.
		 */
		const prepareWorkflowExecutedEvent = async (
			runData: IWorkflowExecutionDataProcess,
			workflowId: string,
		) => {
			const { projectId, projectName } = await getWorkflowProjectDetailsSafe(
				Container.get(OwnershipService),
				workflowId,
			);
			return (executionId: string) =>
				eventService.emit('workflow-executed', {
					user: toUserLike(user),
					workflowId,
					workflowName: runData.workflowData.name,
					executionId,
					projectId,
					projectName,
					source: 'assistant',
				});
		};

		const startAndWait = async (
			runData: IWorkflowExecutionDataProcess,
			args: { workflowId: string; timeoutMs: number; abortSignal?: AbortSignal },
		): Promise<{ executionId: string; waitOutcome: ExecutionWaitOutcome }> => {
			const { workflowId, timeoutMs, abortSignal } = args;
			const emitWorkflowExecuted = await prepareWorkflowExecutedEvent(runData, workflowId);
			if (!Container.get(EngineV2Dispatcher).routesToEngineV2(runData)) {
				const executionId = await runNodeRequests(async () => await workflowRunner.run(runData));
				emitWorkflowExecuted(executionId);
				recordStartedExecution(executionId, workflowId);
				const waitOutcome = await waitForInstanceAiExecution({
					activeExecutions,
					executionId,
					timeoutMs,
					abortSignal,
				});
				return { executionId, waitOutcome };
			}

			// Loaded here, because only an engine v2 run needs the module code.
			const { EngineV2RunAwaiter } = await import(
				'@/modules/engine-v2/engine-v2-run-awaiter.service.js'
			);
			const { executionId, outcome } = await runNodeRequests(
				async () =>
					await Container.get(EngineV2RunAwaiter).runAndWait(runData, {
						timeoutMs,
						abortSignal,
						onStarted: (startedId) => {
							emitWorkflowExecuted(startedId);
							recordStartedExecution(startedId, workflowId);
						},
					}),
			);
			const waitOutcome = await settleEngineV2Wait(executionId, workflowId, outcome, timeoutMs);
			return { executionId, waitOutcome };
		};

		/**
		 * Stops an engine v2 execution. The engine decides the race against the end
		 * of the run, so its answer wins over `status`.
		 */
		const stopEngineV2Execution = async (executionId: ExecutionIdV2, status: string) => {
			const notRunning = {
				success: false,
				message: `Execution ${executionId} is not currently running`,
			};
			if (!isEngineV2ExecutionUnsettled(status)) return notRunning;

			try {
				const outcome = await Container.get(EngineDataPlaneProxyService).cancelExecution(
					executionId,
				);
				return outcome?.cancelled
					? { success: true, message: `Execution ${executionId} cancelled` }
					: notRunning;
			} catch {
				return { success: false, message: `Failed to cancel execution ${executionId}` };
			}
		};

		return {
			async list(options) {
				const scope: Scope = 'execution:read';

				// Visibility from role scopes, not the sharing license — mirrors
				// ExecutionListService.buildSharingOptions and the REST executions list.
				const projectRoles = await roleService.rolesWithScope('project', [scope]);
				const workflowRoles = await roleService.rolesWithScope('workflow', [scope]);
				const sharingOptions: ExecutionSummaries.RangeQuery['sharingOptions'] = {
					scopes: [scope],
					projectRoles,
					workflowRoles,
				};

				const query: ExecutionSummaries.RangeQuery = {
					kind: 'range' as const,
					range: { limit: options?.limit ?? 20 },
					order: { startedAt: 'DESC' as const },
					user,
					sharingOptions,
					...(options?.workflowId ? { workflowId: options.workflowId } : {}),
					...(options?.status
						? {
								status: [options.status] as Array<
									| 'running'
									| 'success'
									| 'error'
									| 'waiting'
									| 'unknown'
									| 'canceled'
									| 'crashed'
									| 'new'
								>,
							}
						: {}),
				};

				// With the engine-v2 module on, the executions of both engines merge into
				// one list, as on the executions page.
				const executions = Container.get(EngineDataPlaneProxyService).isAvailable()
					? (await Container.get(ExecutionListService).findPageWithCount(query)).results
					: await executionRepository.findManyByRangeQuery(query);

				return executions.map(
					(e): InstanceAiExecutionSummary => ({
						id: e.id,
						workflowId: e.workflowId,
						workflowName: e.workflowName ?? '',
						status: e.status,
						startedAt:
							e.startedAt instanceof Date ? e.startedAt.toISOString() : (e.startedAt ?? ''),
						finishedAt:
							e.stoppedAt instanceof Date ? e.stoppedAt.toISOString() : (e.stoppedAt ?? undefined),
						mode: e.mode,
						workflowVersionId: e.workflowVersionId ?? null,
					}),
				);
			},

			async run(workflowId: string, inputData, options) {
				assertNotReadOnly();
				await assertWorkflowInBoundProject(workflowId);
				const workflow = await workflowFinderService.findWorkflowForUser(workflowId, user, [
					'workflow:execute',
				]);

				if (!workflow) {
					throw new WorkflowNotFoundError(workflowId);
				}

				const nodes = workflow.nodes ?? [];

				// Use the explicitly requested trigger node when provided — the only way to
				// pick a branch in a multi-trigger workflow — otherwise auto-detect.
				// Checked against undefined, not truthiness: an empty name is a caller
				// mistake, and auto-detecting there would run a branch nobody asked for.
				const triggerNode =
					options?.triggerNodeName !== undefined
						? resolveRequestedTriggerNode(nodes, options.triggerNodeName)
						: findTriggerNode(nodes);
				// The files go to the trigger item. Without a trigger, the run would silently drop them.
				if (options?.binary && !triggerNode) {
					throw new UserError(
						'This workflow has no trigger node, so a run cannot take files. Add a trigger to give it files.',
					);
				}

				const timeoutMs = Math.min(options?.timeout ?? DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS);

				// Sever the listed edges on this run's ephemeral copy only — used by
				// scripted wait-gate verification to keep each pass acyclic.
				const connections = options?.omitConnections?.length
					? omitWorkflowConnections(workflow.connections, options.omitConnections)
					: workflow.connections;

				const credentialRefusal = await findCredentialRefusal(workflowId, nodes, user.id);

				// A verification run tests the workflow logic, not the passage of time.
				// Without this, each retry or throttle wait adds its real duration.
				const waits = options?.isVerificationRun
					? skipTimeBasedWaits(nodes)
					: { nodes, skippedNodeNames: [] };

				// Force-save AI-initiated executions so that follow-up
				// `executions(list/get/debug)` calls can read the result, regardless of
				// instance-wide or per-workflow save settings. Manual mode is gated by
				// `saveManualExecutions`; trigger modes (webhook, chat, trigger) are
				// gated by the success/error settings — override all three.
				const runData: IWorkflowExecutionDataProcess = {
					executionMode: triggerNode ? getExecutionModeForTrigger(triggerNode) : 'manual',
					workflowData: {
						...workflow,
						nodes: waits.nodes,
						connections,
						settings: {
							...workflow.settings,
							saveManualExecutions: true,
							saveDataSuccessExecution: 'all',
							saveDataErrorExecution: 'all',
							// Engine-side bound: checked between node executions, so it fires
							// even when a fast pinned loop starves the timer-based cancel below.
							executionTimeout: Math.ceil(timeoutMs / 1000),
						},
					},
					userId: user.id,
					// A trigger-mode run still has a person behind it. `userId` alone shows only for manual modes.
					triggerUserId: user.id,
					pushRef,
					// The agent awaits this run's result and prunes its pins afterwards, so
					// a worker must not park a trigger-mode run at shutdown.
					callerAwaitsOutcome: 'completion',
					// A verification run picks a production execution mode above so the
					// trigger behaves realistically. Without this opt-out, a failed build
					// attempt would dispatch the user's error workflow as if production
					// had broken — the one side effect node simulation cannot pin, since
					// it is dispatched by the execution lifecycle, not by a node.
					// A run the credential check refuses never starts, so it must not
					// alert the owner as a production failure either.
					...(options?.isVerificationRun || credentialRefusal
						? { suppressErrorWorkflow: true }
						: {}),
				};

				const pinDataPlan = buildInstanceAiRunPinDataPlan({
					workflowPinData: workflow.pinData ?? {},
					verificationPinData: options?.verificationPinData,
					inputData,
					binary: options?.binary,
					binaryMode: workflow.settings?.binaryMode,
					triggerNode,
				});
				if (pinDataPlan.startNodeName) {
					runData.startNodes = [{ name: pinDataPlan.startNodeName, sourceData: null }];
				} else if (triggerNode) {
					// No inputData but we have a trigger node. Tell the execution engine
					// which node to start from so it doesn't fail to auto-detect
					// webhook-only triggers like ChatTrigger.
					runData.triggerToStartFrom = { name: triggerNode.name };
				}
				if (pinDataPlan.runPinData) {
					runData.pinData = pinDataPlan.runPinData;
				}
				if (pinDataPlan.triggerExecutionData) {
					// Persist pin data in executionData so queued workers can hydrate
					// verification fixtures while starting from the trigger node.
					runData.executionData = pinDataPlan.triggerExecutionData;
				}

				// Engine v2 drops pin data outside manual mode and cannot start a run at a
				// pinned node. So a v2 run is always manual and names its trigger, and the
				// engine reads the trigger output from the pin data.
				if (workflow.settings?.engineType === 'v2') {
					runData.executionMode = 'manual';
					runData.startNodes = undefined;
					runData.executionData = undefined;
					if (triggerNode) runData.triggerToStartFrom = { name: triggerNode.name };
				}

				runData.source = 'instance_ai';
				runData.telemetryMetadata = {
					mockDataSources: pinDataPlan.mockDataSources,
				};

				// In queue mode the worker rebuilds the run from persisted `execution.data`,
				// where top-level `runData.source` doesn't survive. Persist it in
				// `manualData` so worker-side statistics can classify IAI runs, and so
				// the worker's save hook honours `suppressErrorWorkflow`. A run without
				// `executionData` has no trigger node, which means `executionMode` is
				// 'manual' and the error workflow is already skipped.
				if (runData.executionData) {
					runData.executionData.manualData = {
						...runData.executionData.manualData,
						userId: user.id,
						source: runData.source,
						suppressErrorWorkflow: runData.suppressErrorWorkflow,
					};
				}

				// When manual executions are offloaded to workers (queue mode), the worker
				// rebuilds the run from the persisted `execution.data`. The adapter's manual
				// run details otherwise live in transient top-level fields that don't survive
				// serialization, so wrap them into `executionData` — mirroring
				// `workflow-execution.service`. A trigger run already carries its stack in
				// `executionData`, so only wrap when it's absent.
				if (
					runData.executionMode === 'manual' &&
					globalConfig.executions?.mode === 'queue' &&
					!runData.executionData
				) {
					runData.executionData = createRunExecutionData({
						startData: { startNodes: runData.startNodes },
						resultData: { pinData: runData.pinData, runData: null },
						manualData: {
							userId: runData.userId,
							triggerToStartFrom: runData.triggerToStartFrom,
							source: runData.source,
						},
						executionData: null,
					});
				}

				// A node reads a stored binary only when its workflow owns it or the run grants it.
				// Grant exactly the conversation files that the host resolved for `binary`. A binary
				// id in `inputData` or in pin data gets no grant, so the core access check applies.
				const binaryDataAccess = options?.binary
					? collectBinaryDataIds([{ json: {}, binary: options.binary }])
					: [];
				if (binaryDataAccess.length > 0) {
					runData.binaryDataAccess = binaryDataAccess;
					// A run that starts from execution data, or runs on a worker, reads the grant there.
					if (runData.executionData) runData.executionData.binaryDataAccess = binaryDataAccess;
				}

				const trackBuilderExecutedWorkflow = (status: ExecutionResult['status']) => {
					if (!threadId) return;

					telemetry.track(TELEMETRY_EVENT.INSTANCE_AI.BUILDER_EXECUTED_WORKFLOW, {
						user_id: user.id,
						thread_id: threadId,
						workflow_id: workflowId,
						executed_by: 'ai',
						pinned_node_count: Object.keys(runData.pinData ?? {}).length,
						exec_type: runData.executionMode,
						// The execution mode cannot tell a builder verification run from a
						// run that the user asked for, so send the reason for the run.
						run_kind: options?.isVerificationRun ? 'verification' : 'execution',
						status,
					});
				};

				const refused = !credentialRefusal && (await refuseWithoutOwnAccess(nodes, user.id));
				if (refused) {
					trackBuilderExecutedWorkflow('error');
					return refused.result;
				}

				try {
					const { executionId, waitOutcome } = await startAndWait(runData, {
						workflowId,
						timeoutMs,
						abortSignal: options?.abortSignal,
					});
					const pruneVerificationPins = async (executedNodeNames?: string[]) => {
						try {
							await pruneUnreachedVerificationPinData({
								executionId,
								verificationPinData: pinDataPlan.verificationPinData,
								nonVerificationPinData: pinDataPlan.nonVerificationPinData,
								executedNodeNames,
							});
						} catch (error) {
							logger.warn('Failed to prune verification pin data from execution', {
								executionId,
								error: ensureError(error).message,
							});
						}
					};

					if (waitOutcome.kind === 'cancelled') {
						const result = {
							executionId,
							status: 'error',
							error: waitOutcome.message,
							cancelled: true,
						} satisfies ExecutionResult;
						await pruneVerificationPins();
						trackBuilderExecutedWorkflow(result.status);
						return result;
					}

					const outcome = await readOutcome(executionId);
					const { result } = withCredentialRefusal(outcome, credentialRefusal);
					await pruneVerificationPins(result.executedNodeNames);
					// The privacy setting hides the output items, so it keeps their files out of the chat too.
					const storeOutputFile = allowSendingParameterValues
						? options?.storeOutputFile
						: undefined;
					if (storeOutputFile && outcome.execution) {
						Object.assign(
							result,
							await storeRunOutputFiles(outcome.execution, storeOutputFile, {
								nodeTypes,
								grantedBinaryIds: binaryDataAccess,
								inputBinaryIds: binaryIdsOf([{ binary: options?.binary }]),
							}),
						);
					}
					trackBuilderExecutedWorkflow(result.status);
					// Saved workflow pins fed this run (they ride every instance-ai run) —
					// report them so callers don't mistake pin-fed nodes for live ones.
					const workflowPinnedNodeNames = Object.keys(workflow.pinData ?? {});
					// The trigger did not fire when the assistant supplied its output, or when
					// the engine passed the run's empty start item through a webhook trigger.
					const injectedTriggerIsWebhook =
						!!triggerNode && isPassThroughWebhookNode(nodeTypes, triggerNode);
					const injectedTriggerNodeName =
						triggerNode &&
						(pinDataPlan.mockDataSources.includes('trigger_input') ||
							Object.hasOwn(pinDataPlan.verificationPinData, triggerNode.name) ||
							injectedTriggerIsWebhook)
							? triggerNode.name
							: undefined;
					// Report only the waits this run reached; the rest never executed.
					const reachedNodeNames = new Set(result.executedNodeNames);
					const skippedWaitNodeNames = waits.skippedNodeNames.filter((name) =>
						reachedNodeNames.has(name),
					);
					return {
						...result,
						...(workflowPinnedNodeNames.length > 0 ? { workflowPinnedNodeNames } : {}),
						...(injectedTriggerNodeName ? { injectedTriggerNodeName } : {}),
						...(injectedTriggerIsWebhook ? { injectedTriggerIsWebhook } : {}),
						...(skippedWaitNodeNames.length > 0 ? { skippedWaitNodeNames } : {}),
					};
				} catch (error) {
					// A failure to launch (or any other unsettled error) is still an
					// errored builder run — track it before rethrowing so it isn't
					// silently dropped from telemetry.
					trackBuilderExecutedWorkflow('error');
					throw error;
				}
			},

			async runStep(workflowId: string, nodeName: string, options) {
				assertNotReadOnly();
				await assertWorkflowInBoundProject(workflowId);
				const workflow = await workflowFinderService.findWorkflowForUser(workflowId, user, [
					'workflow:execute',
				]);

				if (!workflow) {
					throw new WorkflowNotFoundError(workflowId);
				}

				// The draft is the default. A named version runs that graph instead,
				// while the execution still belongs to the workflow.
				let nodes: INode[] = workflow.nodes ?? [];
				let connections: IConnections = workflow.connections ?? {};
				let settings = workflow.settings;
				let ranVersionId = workflow.versionId;
				const versionId = options?.versionId;
				if (versionId !== undefined && versionId !== workflow.versionId) {
					const version = await workflowHistoryService.getVersion(user, workflowId, versionId);
					nodes = version.nodes ?? [];
					connections = version.connections ?? {};
					settings = Container.get(WorkflowVersionedSettingsService).forVersionRun(
						workflow.settings,
						version,
					);
					ranVersionId = version.versionId;
				}

				const target = nodes.find((node) => node.name === nodeName);
				if (!target) {
					throw new UserError(
						`The workflow has no node named "${nodeName}". Use get_workflow_as_code to see the node names.`,
					);
				}
				if (target.disabled) {
					throw new UserError(`Node "${nodeName}" is disabled. Enable it before you run it.`);
				}

				// Read the run data to replay on the server. A run data payload is far
				// too large to route through the agent's context.
				let priorRunData: IRunData | undefined;
				let reusedFromExecutionId: string | undefined;
				if (options?.reuseExecutionId !== undefined) {
					const execution = await assertExecutionAccess(options.reuseExecutionId);
					if (execution.workflowId !== workflowId) {
						throw new UserError(
							`Execution ${options.reuseExecutionId} belongs to a different workflow.`,
						);
					}
					const stored = await loadExecutionForViewer(options.reuseExecutionId, user);
					// Replaying the empty items of a redacted run would hand the target
					// invented input, and the new run would carry the data on unredacted.
					if (stored && getExecutionRedaction(stored)) {
						throw new UserError(
							`n8n redacted the data of execution ${options.reuseExecutionId} for this user, so it cannot be replayed. Omit reuseExecutionId to run the chain, or pass mockInput.`,
						);
					}
					// An execution with no stored run data still counts as a request to
					// replay: `planStepRun` has to see the empty set to refuse the run
					// rather than fall back to running the chain.
					priorRunData = stored?.data?.resultData?.runData ?? {};
					reusedFromExecutionId = options.reuseExecutionId;
				}

				const mockItems = options?.mockInput
					? toExecutionItems(options.mockInput, settings?.binaryMode)
					: undefined;
				const plan = planStepRun({
					nodes,
					connections,
					targetName: nodeName,
					mockItems,
					priorRunData,
					pinData: workflow.pinData,
				});

				// The caller asked to keep the nodes above the target out of the run and
				// the graph cannot deliver that. Running the chain anyway would execute
				// them for real, which is the one thing the caller ruled out.
				if (plan.unhonoredInput) {
					const names = plan.unhonoredInput.upstreamNodeNames;
					const upstream = names.slice(0, 10).join(', ') + (names.length > 10 ? ', …' : '');
					if (plan.unhonoredInput.requested === 'mocked') {
						throw new UserError(
							`mockInput cannot keep every node above "${nodeName}" out of the run: ` +
								`the mock leaves a Loop Over Items node unfinished, and n8n would restart it and execute these nodes for real (${upstream}). ` +
								'Pass reuseExecutionId with an execution where the loop finished, or omit both options to run the chain on purpose.',
						);
					}
					throw new UserError(
						`Execution ${options?.reuseExecutionId} does not cover every node above "${nodeName}", ` +
							`so the run would execute them for real (${upstream}). ` +
							'Pick an execution where those nodes ran to completion, or omit both options to run the chain on purpose.',
					);
				}

				// A tool runs through a virtual Tool Executor that passes it the agent
				// request. Every other sub-node type has no such path: n8n runs it as
				// part of the node that owns it and nowhere else.
				let agentRequest: AiAgentRequest | undefined;
				if (plan.rootNodeNames) {
					const roots = plan.rootNodeNames.map((name) => `"${name}"`).join(' or ');
					if (!isToolNode(nodeTypes, target)) {
						throw new UserError(
							`Node "${nodeName}" cannot run on its own — n8n runs it as part of ${roots}. ` +
								`Run ${roots} instead: its execution records what this node returned on every ` +
								'call it made.',
						);
					}

					// A toolkit node holds several tools and the Tool Executor runs only the
					// one whose name matches the request. That name is built from the node
					// name and the server's tool name, so nothing here can name a member
					// reliably, and a miss reports success with no result at all.
					if (isToolkitNode(target)) {
						throw new UserError(
							`Node "${nodeName}" holds several tools, and a step run cannot pick one of them. ` +
								`Run ${roots} instead, then read this node with ` +
								'get_execution_node_output on that execution: it holds what every ' +
								'tool call returned.',
						);
					}

					// The engine runs the tool through one of its Agents only. When it picks
					// a lower one, the Agent above it and the nodes in between run for
					// real, whatever mocked or replayed data the plan gave them.
					const upperRoots = findRootsAboveOtherRoots(nodes, connections, plan.rootNodeNames);
					if (upperRoots.length > 0) {
						const upper = upperRoots.map((name) => `"${name}"`).join(' or ');
						throw new UserError(
							`Node "${nodeName}" runs through ${roots}, and ${upper} runs above another of them, ` +
								`so a step run would run ${upper} and the nodes after it again. ` +
								`Run ${upper} instead, then read this node with ` +
								'get_execution_node_output on that execution: it holds what every ' +
								'tool call returned.',
						);
					}

					// A tool whose parameters hold `$fromAI` calls gets those values from
					// the agent. With no arguments it runs on empty ones and fails for a
					// reason that has nothing to do with the user's problem.
					const expected = declaredToolArguments(target);
					if (expected.length > 0 && options?.toolArguments === undefined) {
						throw new UserError(
							`Node "${nodeName}" takes its arguments from the agent, so a step run has to supply them. ` +
								`Pass toolArguments with: ${expected.join(', ')}.`,
						);
					}

					agentRequest = buildToolAgentRequest({ target, toolArguments: options?.toolArguments });
				} else if (isToolNode(nodeTypes, target)) {
					// A tool runs only through the node that owns it, and nothing owns
					// this one: its tool output goes nowhere. `rewireGraph` then finds no
					// node to stand in for, so the run would start, cost an execution and
					// die on an error about a graph the caller never asked about.
					throw new UserError(
						`Node "${nodeName}" is a tool, and no node is connected to run it. ` +
							'A tool runs only through the node that owns it, so connect it to an Agent ' +
							'and run the step again.',
					);
				} else if (options?.toolArguments !== undefined) {
					throw new UserError(
						`toolArguments applies only to a tool node. "${nodeName}" runs in the main graph, ` +
							'so its input comes from mockInput, reuseExecutionId, or the nodes above it.',
					);
				}

				// A pinned node never executes, so the target's own pin — and any pin on
				// a node whose output we just mocked — has to come off this run's
				// copy. The saved workflow keeps them.
				const stepPinData = pinDataForStepRun(workflow.pinData, {
					targetName: nodeName,
					mockedNodeNames: plan.mockedNodeNames,
				});

				const timeoutMs = Math.min(options?.timeout ?? DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS);

				// A step run is always manual. `WorkflowRunner.resolvePinData` returns pin
				// data only for manual and evaluation mode, so any other mode would drop
				// the workflow's pins and the mocked path with them.
				const runData: IWorkflowExecutionDataProcess = {
					executionMode: 'manual',
					workflowData: {
						...workflow,
						nodes,
						connections,
						versionId: ranVersionId,
						settings: {
							...settings,
							saveManualExecutions: true,
							saveDataSuccessExecution: 'all',
							saveDataErrorExecution: 'all',
							executionTimeout: Math.ceil(timeoutMs / 1000),
						},
					},
					userId: user.id,
					pushRef,
					destinationNode: { nodeName, mode: 'inclusive' },
					pinData: stepPinData,
					runData: plan.runData,
					dirtyNodeNames: plan.dirtyNodeNames,
					agentRequest,
					source: 'instance_ai',
				};

				// A node reads a stored binary only when its workflow owns it or the run grants
				// it. The tool resolves the mock input `binary` only from conversation files, so
				// grant exactly those. A binary in replayed run data or pin data gets no grant.
				// Read the ids from `binary` and not from the JSON, which the model writes.
				const binaryDataAccess = options?.mockInput ? binaryIdsOf(options.mockInput) : [];
				if (binaryDataAccess.length > 0) runData.binaryDataAccess = binaryDataAccess;

				// A trigger has no upstream to run, so the chain and the partial paths
				// are the same thing. Naming it keeps the engine from auto-detecting a
				// different trigger in a multi-trigger workflow.
				if (isTriggerNodeType(target.type)) {
					runData.triggerToStartFrom = { name: nodeName };
				}

				// In queue mode the worker rebuilds the run from `execution.data`, where
				// the transient top-level fields do not survive. Mirror the shape
				// `workflow-execution.service` persists. `runData` stays `null` when the
				// plan has none, so `createRunExecutionData` does not initialize it and
				// turn a chain run into a partial one.
				if (globalConfig.executions?.mode === 'queue') {
					runData.executionData = createRunExecutionData({
						startData: { destinationNode: runData.destinationNode },
						resultData: { pinData: stepPinData, runData: plan.runData ?? null },
						manualData: {
							userId: user.id,
							dirtyNodeNames: plan.dirtyNodeNames,
							triggerToStartFrom: runData.triggerToStartFrom,
							// Without this a worker-run step on a tool loses the arguments and
							// runs the tool on empty ones.
							agentRequest,
							source: 'instance_ai',
						},
						executionData: null,
						// A worker reads the grant from the execution data.
						...(binaryDataAccess.length > 0 ? { binaryDataAccess } : {}),
					});
				}

				const trackStepRun = (status: ExecutionResult['status']) => {
					if (!threadId) return;

					telemetry.track(TELEMETRY_EVENT.INSTANCE_AI.BUILDER_EXECUTED_WORKFLOW, {
						user_id: user.id,
						thread_id: threadId,
						workflow_id: workflowId,
						executed_by: 'ai',
						pinned_node_count: Object.keys(stepPinData ?? {}).length,
						exec_type: 'step',
						run_kind: 'step',
						input_mode: plan.inputMode,
						status,
					});
				};

				// Nodes the reused execution could contribute. The target is excluded:
				// `dirtyNodeNames` forces it to re-run, and a step run stops there, so
				// it is the only node of the reused set that executes again.
				const offeredForReplay = priorRunData
					? Object.keys(priorRunData).filter((name) => name !== nodeName)
					: [];

				const describe = (result: ExecutionResult): StepExecutionResult => {
					// `findSubgraph` keeps only the nodes between the trigger and the
					// target, so a sibling branch of the reused execution never enters
					// this run. Report what the run really carried, not what was offered.
					const inRunData = new Set(result.executedNodeNames ?? []);
					const replayedNodeNames = offeredForReplay.filter((name) => inRunData.has(name));

					// `extractExecutionResult` derives `executedNodeNames` from the run
					// data keys, and both a mocked stub and a replayed entry carry run
					// data without having run in *this* execution. Leaving them in reports
					// a whole chain as executed when one node was — the false-coverage
					// signal this tool must never emit.
					const notExecutedHere = new Set([...plan.mockedNodeNames, ...replayedNodeNames]);

					return {
						...result,
						...(result.executedNodeNames
							? {
									executedNodeNames: result.executedNodeNames.filter(
										(name) => !notExecutedHere.has(name),
									),
								}
							: {}),
						nodeName,
						inputMode: plan.inputMode,
						mockedNodeNames: plan.mockedNodeNames,
						// A sub-node only runs through the node that owns it, so the input
						// the caller supplied fed that node, not the sub-node. Every owner is
						// listed, not the one that ran: `rewireGraph` picks one and reports
						// nothing about the choice, so naming a single owner here would be a
						// guess.
						...(plan.rootNodeNames ? { ranThroughNodeNames: plan.rootNodeNames } : {}),
						...(replayedNodeNames.length > 0 ? { replayedNodeNames } : {}),
						...(reusedFromExecutionId ? { reusedFromExecutionId } : {}),
						// Report the pins that actually fed this run, not every pin the
						// workflow carries: the ones this run dropped never applied.
						...(Object.keys(stepPinData ?? {}).length > 0
							? { workflowPinnedNodeNames: Object.keys(stepPinData ?? {}) }
							: {}),
					};
				};

				const credentialRefusal = await findCredentialRefusal(workflowId, nodes, user.id);
				const refused = !credentialRefusal && (await refuseWithoutOwnAccess(nodes, user.id));
				if (refused) {
					trackStepRun('error');
					return describe(refused.result);
				}

				try {
					const { executionId, waitOutcome } = await startAndWait(runData, {
						workflowId,
						timeoutMs,
						abortSignal: options?.abortSignal,
					});

					if (waitOutcome.kind === 'cancelled') {
						trackStepRun('error');
						return describe({
							executionId,
							status: 'error',
							error: waitOutcome.message,
							cancelled: true,
						});
					}

					const { result } = withCredentialRefusal(
						await readOutcome(
							executionId,
							// A tool ran through the virtual Tool Executor. Report the run
							// under the node the caller named, which is the one they can open.
							plan.rootNodeNames ? nodeName : undefined,
						),
						credentialRefusal,
					);
					trackStepRun(result.status);
					return describe(result);
				} catch (error) {
					trackStepRun('error');
					throw error;
				}
			},

			async getStatus(executionId: string) {
				const execution = await assertExecutionAccess(executionId);
				const isRunning = isExecutionIdV2(executionId)
					? isEngineV2ExecutionUnsettled(execution.status)
					: activeExecutions.has(executionId);
				if (isRunning) {
					return { executionId, status: 'running' } satisfies ExecutionResult;
				}
				return (await readOutcome(executionId)).result;
			},

			async getResult(executionId: string) {
				const execution = await assertExecutionAccess(executionId);
				// If still running, wait for it to complete
				if (isExecutionIdV2(executionId)) {
					// The poll has a bound, because it cannot wait on a promise as v1
					// does. A run that is still going reads as running.
					if (isEngineV2ExecutionUnsettled(execution.status)) {
						await pollEngineV2Execution({
							readStatus: async () => await readEngineV2Status(executionId, execution.workflowId),
							timeoutMs: DEFAULT_TIMEOUT_MS,
						});
					}
				} else if (activeExecutions.has(executionId)) {
					await activeExecutions.getPostExecutePromise(executionId);
				}
				return (await readOutcome(executionId)).result;
			},

			async stop(executionId: string) {
				assertNotReadOnly();
				const execution = await assertExecutionAccess(executionId, ['workflow:execute']);
				await assertWorkflowInBoundProject(execution.workflowId);
				if (isExecutionIdV2(executionId)) {
					return await stopEngineV2Execution(executionId, execution.status);
				}
				if (!activeExecutions.has(executionId)) {
					return {
						success: false,
						message: `Execution ${executionId} is not currently running`,
					};
				}

				try {
					activeExecutions.stopExecution(
						executionId,
						new TimeoutExecutionCancelledError(executionId),
					);
					return { success: true, message: `Execution ${executionId} cancelled` };
				} catch {
					return {
						success: false,
						message: `Failed to cancel execution ${executionId}`,
					};
				}
			},

			async getDebugInfo(executionId: string) {
				await assertExecutionAccess(executionId);
				const execution = await loadExecutionForViewer(executionId, user);
				if (!execution) {
					return { executionId, status: 'unknown', nodeTrace: [] } satisfies ExecutionDebugInfo;
				}
				return await extractExecutionDebugInfo(execution, allowSendingParameterValues, nodeTypes);
			},

			async getNodeOutput(executionId, nodeName, options) {
				await assertExecutionAccess(executionId);

				if (!allowSendingParameterValues) {
					return {
						nodeName,
						outputs: [],
						totalItems: 0,
						returned: { from: 0, to: 0 },
					} satisfies NodeOutputResult;
				}

				return await extractNodeOutput(
					await loadExecution(executionId),
					nodeName,
					options,
					nodeTypes,
				);
			},

			getResolvedNodeParameters: async (
				executionId: string,
				nodeName: string,
				options?: { itemIndex?: number; runIndex?: number },
			): Promise<ResolvedNodeParametersResult> => {
				await assertExecutionAccess(executionId);

				if (!allowSendingParameterValues) {
					return {
						nodeName,
						runIndex: options?.runIndex ?? 0,
						itemIndex: options?.itemIndex ?? 0,
						parameters: null,
						resolved: null,
						failedExpressions: [],
						emptyResolutions: [],
						suppressed: 'parameter-values-disabled',
					} satisfies ResolvedNodeParametersResult;
				}

				return await extractResolvedNodeParameters(
					nodeTypes,
					await loadExecution(executionId),
					nodeName,
					options,
				);
			},
		};
	}

	private createCredentialAdapter(
		user: User,
		boundProjectId?: string,
		getCredentialIdAllowlist?: () => string[] | undefined,
		shouldBypassCredentialTest?: (credentialId: string) => boolean,
		getCredentialTestTarget?: (credentialType: string) => AssistantCredentialTestTarget | undefined,
		runNodeRequests: NodeRequestScope = sendToNetwork,
	): InstanceAiCredentialService {
		const {
			credentialsService,
			credentialsFinderService,
			loadNodesAndCredentials,
			aiGatewayService,
			nodeTypes,
		} = this;
		const getGatewayConfig = async () => await this.getGatewayConfigOrNull();
		const { assertCredentialInBoundProject } = this.createProjectScopeHelpers(user, boundProjectId);

		const adapter: InstanceAiCredentialService = {
			async list(options) {
				// In a project-bound thread the credential list is always the bound
				// project's usable set, narrowed to the user's own access. `preventTampering`
				// (workflow.service.ee.ts) accepts all of it. A caller-supplied
				// workflowId/projectId must not broaden it.
				if (boundProjectId) {
					const scoped = await credentialsService.getCredentialsAUserCanUseThemselves(user, {
						projectId: boundProjectId,
					});
					const filtered = options?.type ? scoped.filter((c) => c.type === options.type) : scoped;
					return filtered.map(
						(c): CredentialSummary => ({
							id: c.id,
							name: c.name,
							type: c.type,
							...(c.description !== undefined && { description: c.description }),
						}),
					);
				}

				// Unbound runs (temporary-workflow archiving, the only caller without a
				// bound project) scope to the caller-supplied workflow or project so the
				// candidates still match what the save path will accept.
				if (options?.workflowId || options?.projectId) {
					const scoped = options.workflowId
						? await credentialsService.getCredentialsAUserCanUseThemselves(user, {
								workflowId: options.workflowId,
							})
						: await credentialsService.getCredentialsAUserCanUseThemselves(user, {
								projectId: options.projectId!,
							});

					const filtered = options.type ? scoped.filter((c) => c.type === options.type) : scoped;

					return filtered.map(
						(c): CredentialSummary => ({
							id: c.id,
							name: c.name,
							type: c.type,
							...(c.description !== undefined && { description: c.description }),
						}),
					);
				}

				const credentials = await credentialsService.getMany(user, {
					listQueryOptions: {
						filter: options?.type ? { type: options.type } : undefined,
					},
					includeGlobal: true,
				});

				return credentials.map(
					(c): CredentialSummary => ({
						id: c.id,
						name: c.name,
						type: c.type,
						...(c.description !== undefined && { description: c.description }),
					}),
				);
			},

			async get(credentialId: string) {
				const credential = await credentialsService.getOne(user, credentialId, false);
				return {
					id: credential.id,
					name: credential.name,
					type: credential.type,
					...(credential.description !== undefined && { description: credential.description }),
				} satisfies CredentialDetail;
			},

			async updateDescription(credentialId, description) {
				await assertCredentialInBoundProject(credentialId, { requireOwner: true });
				await credentialsService.updateDescription(user, credentialId, description);
			},

			async delete(credentialId: string) {
				await assertCredentialInBoundProject(credentialId);
				await credentialsService.delete(user, credentialId);
			},

			async test(credentialId: string) {
				// Mirror browser endpoint behavior: resolve credential access by scope and
				// test using raw decrypted data from storage.
				const credential = await credentialsFinderService.findCredentialForUser(
					credentialId,
					user,
					['credential:read'],
				);

				if (!credential) {
					throw new Error(`Credential ${credentialId} not found or not accessible`);
				}

				// Eval-only, and deliberately AFTER the access check above so a bypass can
				// never turn "not accessible" into a synthetic success: an eval seeds
				// placeholder tokens, so a real test would always fail and the setup card
				// refuses to apply a credential that fails one. The message stays
				// indistinguishable from a genuine pass on purpose — a hint that it was
				// bypassed would make the agent hedge, which is the very behaviour such a
				// case exists to rule out. The harness records the bypass on its own side.
				// A type n8n cannot test (Header Auth, say) is not bypassed: the real test
				// below returns production's "No testing function found" without a request.
				if (
					shouldBypassCredentialTest?.(credentialId) === true &&
					credentialsService.hasConnectionTest(credential.type)
				) {
					return { success: true, message: 'Connection tested successfully' };
				}

				const data = await credentialsService.decryptForUse(
					credential,
					{ kind: 'user', user },
					boundProjectId,
				);
				// Eval-only: aim the test at the thread's stand-in.
				const target = getCredentialTestTarget?.(credential.type);
				const credentialsToTest: ICredentialsDecrypted = {
					id: credential.id,
					name: credential.name,
					type: credential.type,
					data: target ? { ...data, [target.urlField]: target.baseUrl } : data,
				};

				const result = await runNodeRequests(
					async () => await credentialsService.test(user.id, credentialsToTest),
				);
				return {
					success: result.status === 'OK',
					message: result.message,
				};
			},

			// Same-service filtering for the shared Templated Custom Auth type:
			// decryption stays on this side of the boundary and only the recipe's
			// non-secret `serviceHost` crosses it — never credential data.
			async getTemplatedCredentialHosts(credentialIds: string[]) {
				// The stored value is a bare host stamped from the recipe, but the
				// field is user-editable — tolerate a pasted URL by extracting its
				// hostname; anything unparseable stays untagged (never offered).
				const normalizeHost = (value: string): string | null => {
					const trimmed = value.trim().toLowerCase();
					if (!/^https?:\/\//.test(trimmed)) return trimmed || null;
					try {
						return new URL(trimmed).hostname || null;
					} catch {
						return null;
					}
				};
				const hosts: Record<string, string | null> = {};
				await Promise.all(
					credentialIds.map(async (credentialId) => {
						hosts[credentialId] = null;
						try {
							const credential = await credentialsFinderService.findCredentialForUser(
								credentialId,
								user,
								['credential:read'],
							);
							if (!credential || credential.type !== TEMPLATED_CUSTOM_AUTH_CREDENTIAL_TYPE) {
								return;
							}
							const data = await credentialsService.decrypt(credential, true);
							const serviceHost = data.serviceHost;
							if (typeof serviceHost === 'string') {
								hosts[credentialId] = normalizeHost(serviceHost);
							}
						} catch {
							// Unreadable credential — leave it untagged (never offered).
						}
					}),
				);
				return hosts;
			},

			async isTestable(credentialType: string) {
				try {
					const credClass = loadNodesAndCredentials.getCredential(credentialType);
					if (credClass.type.test) return true;

					const known = loadNodesAndCredentials.knownCredentials;
					const supportedNodes = known[credentialType]?.supportedNodes ?? [];
					for (const nodeName of supportedNodes) {
						try {
							const loaded = loadNodesAndCredentials.getNode(nodeName);
							const nodeInstance = loaded.type;
							// Every version has to be checked, not just one: `testedBy` is often declared
							// only on an older version, and the credential test is resolved across all
							// versions too. Reading a single version hides tests that do exist.
							const nodeDescriptions =
								'nodeVersions' in nodeInstance
									? Object.values(nodeInstance.nodeVersions).map((version) => version.description)
									: [nodeInstance.description];
							const hasTestedBy = nodeDescriptions.some((nodeDesc) =>
								nodeDesc?.credentials?.some(
									(cred: { name: string; testedBy?: unknown }) =>
										cred.name === credentialType && cred.testedBy,
								),
							);
							if (hasTestedBy) return true;
						} catch {
							continue;
						}
					}
					return false;
				} catch {
					return false;
				}
			},

			async getDocumentationUrl(credentialType: string) {
				try {
					const credClass = loadNodesAndCredentials.getCredential(credentialType);
					return credentialDocsUrl(credClass.type.documentationUrl) ?? null;
				} catch {
					return null;
				}
			},

			getCredentialFields(credentialType: string) {
				try {
					return collectCredentialProperties(loadNodesAndCredentials, credentialType).map(
						(prop) => ({
							name: prop.name,
							displayName: prop.displayName,
							type: prop.type,
							required: prop.required ?? false,
							description: prop.description,
							...(prop.typeOptions?.password === true && { password: true }),
							...(prop.typeOptions?.redactJsonLeaves === true && { redactJsonLeaves: true }),
						}),
					);
				} catch {
					return [];
				}
			},

			async getCredentialFillState(credentialId: string) {
				try {
					const credential = await credentialsFinderService.findCredentialForUser(
						credentialId,
						user,
						['credential:read'],
					);
					if (!credential) return 'unknown' as const;

					// Notices render copy and hold no credential data, so they can never
					// make a credential "filled".
					const valueFields = collectCredentialProperties(
						loadNodesAndCredentials,
						credential.type,
					).filter((prop) => prop.type !== 'notice');
					if (valueFields.length === 0) return 'unknown' as const;

					// Decryption stays on this side of the boundary — only the verdict crosses.
					const data = await credentialsService.decrypt(credential, true);
					const filled = valueFields.some((prop) => hasCredentialValue(data[prop.name]));
					return filled ? ('filled' as const) : ('blank' as const);
				} catch {
					return 'unknown' as const;
				}
			},

			async credentialTypeExists(credentialType: string): Promise<boolean> {
				if (credentialType in loadNodesAndCredentials.knownCredentials) return true;
				// Runtime-registered types (e.g. MCP registry loaders) may not appear
				// in knownCredentials — fall back to resolving the credential class.
				try {
					loadNodesAndCredentials.getCredential(credentialType);
					return true;
				} catch {
					return false;
				}
			},

			async searchCredentialTypes(query: string): Promise<CredentialTypeSearchResult[]> {
				// Match word by word: "xai grok" names xAI, but no type contains the whole phrase.
				const words = query.toLowerCase().split(/\s+/).filter(Boolean);
				if (words.length === 0) return [];

				// A host or URL word finds the types that the build check maps that host to.
				const typesByHostWord = new Map<string, string[]>();
				const hostWords = words.filter((word) => word.includes('.'));
				if (hostWords.length > 0) {
					const index = buildCredentialHostIndex((await adapter.listHttpCredentialHosts?.()) ?? []);
					for (const word of hostWords) {
						const resolution = resolveCredentialByUrl(
							word.includes('://') ? word : `https://${word}`,
							index,
						);
						if (resolution.status === 'match') {
							typesByHostWord.set(word, [resolution.credentialType]);
						} else if (resolution.status === 'ambiguous') {
							typesByHostWord.set(word, resolution.candidates);
						}
					}
				}

				const matches: Array<{ score: number; result: CredentialTypeSearchResult }> = [];

				for (const typeName of Object.keys(loadNodesAndCredentials.knownCredentials)) {
					let credType: ICredentialType | undefined;
					try {
						credType = loadNodesAndCredentials.getCredential(typeName).type;
					} catch {
						// Type not loadable — match on the type name only.
					}

					const name = typeName.toLowerCase();
					const displayName = credType?.displayName.toLowerCase() ?? '';
					const score = words.filter(
						(word) =>
							name.includes(word) ||
							displayName.includes(word) ||
							typesByHostWord.get(word)?.includes(typeName),
					).length;
					if (score === 0) continue;

					const docsUrl = credentialDocsUrl(credType?.documentationUrl);
					matches.push({
						score,
						result: {
							type: typeName,
							displayName: credType?.displayName ?? typeName,
							...(docsUrl ? { documentationUrl: docsUrl } : {}),
						},
					});
				}

				// Keep only the best matches: a common word such as "api" alone matches hundreds of types.
				const bestScore = Math.max(0, ...matches.map((match) => match.score));
				return matches.filter((match) => match.score === bestScore).map((match) => match.result);
			},

			async listHttpCredentialHosts(): Promise<CredentialHostInfo[]> {
				if (httpCredentialHostsCache) return httpCredentialHostsCache;

				const { knownCredentials } = loadNodesAndCredentials;
				const result: CredentialHostInfo[] = [];

				for (const typeName of Object.keys(knownCredentials)) {
					let credType;
					try {
						credType = loadNodesAndCredentials.getCredential(typeName).type;
					} catch {
						// Type not loadable — skip.
						continue;
					}

					// Only credentials selectable in the HTTP node (authenticate / OAuth).
					const usableInHttpNode =
						Boolean(credType.authenticate) ||
						(knownCredentials[typeName]?.extends ?? []).some(
							(parent) => parent === 'oAuth2Api' || parent === 'oAuth1Api',
						);
					if (!usableInHttpNode) continue;

					const hosts = deriveCredentialHosts(credType);
					if (hosts.length === 0) continue;

					result.push({ type: typeName, displayName: credType.displayName, hosts });
				}

				httpCredentialHostsCache = result;
				return result;
			},

			async getAccountContext(credentialId: string) {
				const credential = await credentialsFinderService.findCredentialForUser(
					credentialId,
					user,
					['credential:read'],
				);

				if (!credential) {
					return { accountIdentifier: undefined };
				}

				const mask = (id: string): string => {
					const atIdx = id.indexOf('@');
					if (atIdx > 0) {
						const local = id.slice(0, atIdx);
						const domain = id.slice(atIdx);
						const keep = Math.min(2, local.length);
						return local.slice(0, keep) + '***' + domain;
					}
					if (id.length <= 3) return id;
					return id.slice(0, 2) + '***' + id.slice(-1);
				};

				try {
					// Use redacted decryption first — accountIdentifier is not a
					// password field so it survives redaction. This avoids exposing
					// the full secret payload (tokens, keys) in memory.
					const redacted = await credentialsService.decrypt(credential, false);

					if (typeof redacted.accountIdentifier === 'string' && redacted.accountIdentifier) {
						return { accountIdentifier: mask(redacted.accountIdentifier) };
					}

					for (const key of ['email', 'user', 'username', 'account', 'serviceAccountEmail']) {
						const value = redacted[key];
						if (typeof value === 'string' && value) {
							return { accountIdentifier: mask(value) };
						}
					}

					// Fallback for legacy credentials: oauthTokenData is blanked by
					// redaction, so we need unredacted access here only.
					const raw = await credentialsService.decrypt(credential, true);
					const { extractAccountIdentifierFromData } = await import(
						'@/oauth/account-identifier.js'
					);
					const identifier = extractAccountIdentifierFromData(raw);
					if (identifier) {
						return { accountIdentifier: mask(identifier) };
					}

					return { accountIdentifier: undefined };
				} catch {
					return { accountIdentifier: undefined };
				}
			},

			async isAiGatewayCredentialType(credType: string): Promise<boolean> {
				// Fail open if the gateway config is unavailable — the credential
				// type check is a best-effort validation, not a security gate.
				const config = await getGatewayConfig();
				return config?.credentialTypes.includes(credType) ?? false;
			},

			async getAiGatewayNodeRejection(node, credType) {
				const config = await getGatewayConfig();
				if (!config?.credentialTypes.includes(credType)) return undefined;
				const parameters = (node.parameters ?? {}) as INodeParameters;
				// The engine applies node defaults before it runs this check, so a node
				// that relies on its default action is judged by that action.
				let resolvedParameters: INodeParameters | undefined;
				try {
					const { description } = nodeTypes.getByNameAndVersion(node.type, node.typeVersion);
					resolvedParameters = resolveDisplayedDefaults(
						description.properties,
						parameters,
						node.type,
						node.typeVersion,
						description,
					);
				} catch {
					// Unknown node type: the engine also keeps the raw parameters.
				}
				const result = checkAiGatewayEligibility(
					{ type: node.type, typeVersion: node.typeVersion, parameters },
					credType,
					config,
					resolvedParameters,
				);
				return result.eligible ? undefined : (result.details ?? result.reason);
			},

			async getAiGatewayWallet(): Promise<{ balance: number } | null> {
				if (!aiGatewayService.isEnabled()) return null;
				try {
					return await aiGatewayService.getWallet(user.id);
				} catch {
					return null;
				}
			},

			async listAiGatewayCredentialTypes(): Promise<string[]> {
				const config = await getGatewayConfig();
				return config?.credentialTypes ?? [];
			},

			async isManagedOAuthCredentialType(credType: string): Promise<boolean> {
				// Lets resolve-credentials prefer one-click managed OAuth over API-key
				// auth types when materializing built workflows. Best-effort: never throws.
				try {
					return await Promise.resolve(
						Container.get(CredentialsOverwrites).isManagedOAuthType(credType),
					);
				} catch {
					return false;
				}
			},
		};

		if (!getCredentialIdAllowlist?.()) return adapter;

		// Eval runs pin each build thread to a declared credential set so
		// concurrent test cases can't observe each other's credentials. Discovery
		// only: get/test/delete still resolve explicit IDs the caller already has.
		// Read per call, not snapshotted: a credential the harness creates on a
		// setup card must show on the next card of the same run.
		return {
			...adapter,
			list: async (options) => {
				const allowed = new Set(getCredentialIdAllowlist());
				return allowed.size === 0
					? []
					: (await adapter.list(options)).filter((c) => allowed.has(c.id));
			},
		};
	}

	private createEvaluationConfigAdapter(
		evaluationConfigService: EvaluationConfigService,
		user: User,
		boundProjectId?: string,
	): InstanceAiEvaluationConfigService {
		const { workflowFinderService, credentialsFinderService, llmJudgeProviderRegistry } = this;
		const assertNotReadOnly = () => this.assertInstanceNotReadOnly('evaluations');
		const { assertWorkflowInBoundProject } = this.createProjectScopeHelpers(user, boundProjectId);

		const findWorkflow = async (
			workflowId: string,
			scope: 'workflow:read' | 'workflow:update',
		): Promise<WorkflowEntity> => {
			const workflow = await workflowFinderService.findWorkflowForUser(workflowId, user, [scope]);
			if (!workflow) {
				throw new WorkflowNotFoundError(workflowId);
			}
			return workflow;
		};

		// The judge `provider` is the chat-model node type, which the caller often
		// doesn't know — but the credential they pick determines it (each credential
		// type maps to exactly one provider). Fill any missing provider from the
		// credential so the agent only needs to supply a credential + model.
		const resolveProviders = async (input: UpsertEvaluationConfigInput) =>
			await resolveMetricProviders(input, {
				user,
				credentialsFinderService,
				llmJudgeProviderRegistry,
			});

		return {
			async list(workflowId) {
				await findWorkflow(workflowId, 'workflow:read');
				const configs = await evaluationConfigService.list(workflowId);
				return configs.map(evaluationConfigToSummary);
			},
			async get(workflowId, configId) {
				await findWorkflow(workflowId, 'workflow:read');
				const config = await evaluationConfigService.get(workflowId, configId);
				return config ? evaluationConfigToSummary(config) : null;
			},
			async describe(workflowId, configId) {
				await findWorkflow(workflowId, 'workflow:read');
				const config = await evaluationConfigService.get(workflowId, configId);
				return config ? evaluationConfigToDetail(config) : null;
			},
			async create(workflowId, input) {
				assertNotReadOnly();
				await assertWorkflowInBoundProject(workflowId);
				const workflow = await findWorkflow(workflowId, 'workflow:update');
				const resolved = await resolveProviders(input);
				const config = await evaluationConfigService.create(
					workflowId,
					workflow,
					user,
					buildEvaluationConfigDto(resolved),
				);
				return evaluationConfigToSummary(config);
			},
			async update(workflowId, configId, input) {
				assertNotReadOnly();
				await assertWorkflowInBoundProject(workflowId);
				const workflow = await findWorkflow(workflowId, 'workflow:update');
				const resolved = await resolveProviders(input);
				const config = await evaluationConfigService.update(
					workflowId,
					configId,
					workflow,
					user,
					buildEvaluationConfigDto(resolved),
				);
				return evaluationConfigToSummary(config);
			},
			async delete(workflowId, configId) {
				assertNotReadOnly();
				await assertWorkflowInBoundProject(workflowId);
				await findWorkflow(workflowId, 'workflow:update');
				await evaluationConfigService.delete(workflowId, configId);
			},
		};
	}

	private createAppAdapter(
		user: User,
		projectId?: string,
		threadId?: string,
	): InstanceAiAppService | undefined {
		if (!projectId || !Container.get(ModuleRegistry).isActive('apps')) return undefined;
		const { assertProjectScope } = this.createProjectScopeHelpers(user, projectId);
		const actor = { userId: user.id, threadId };
		const services = async (scope: Scope) => {
			if (scope === 'app:create' || scope === 'app:update') this.assertInstanceNotReadOnly('apps');
			await assertProjectScope([scope], projectId);
			const { AppsService, AppSourceArchiveService, AppBindingsService, renderBindingTypes } =
				await import('@n8n/backend-module-apps');
			return {
				apps: Container.get(AppsService),
				sources: Container.get(AppSourceArchiveService),
				bindings: () => Container.get(AppBindingsService),
				renderBindingTypes,
			};
		};

		const withUrl = (
			apps: { appUrl(namespace: string): string | null },
			app: AppResponse,
		): InstanceAiApp => ({ ...app, url: apps.appUrl(app.namespace) });

		return {
			createApp: async ({ name, namespace, id }) => {
				const { apps } = await services('app:create');
				// The user doesn't see the namespace on the plan card, so a taken
				// namespace moves on to the next numbered one instead of failing.
				for (const candidate of appNamespaceCandidates(namespace, apps.maxNamespaceLength())) {
					try {
						const app = await apps.createApp(
							projectId,
							CreateAppDto.parse({ name, namespace: candidate }),
							{ id, actor },
						);
						return withUrl(apps, app);
					} catch (error) {
						// The namespace is the only unique field that the Assistant picks.
						if (!(error instanceof ConflictError)) throw error;
					}
				}
				throw new AppNamespaceTakenError(namespace);
			},
			listApps: async ({ name }) => {
				const { apps } = await services('app:list');
				const { data, count } = await apps.listApps(
					projectId,
					ListAppsQueryDto.parse({ name, take: '50' }),
				);
				return { data: data.map((app) => withUrl(apps, app)), count };
			},
			getApp: async (appId) => {
				const { apps } = await services('app:read');
				return withUrl(apps, await apps.getApp(projectId, appId));
			},
			findApp: async (appId) => {
				const { apps } = await services('app:read');
				try {
					return withUrl(apps, await apps.getApp(projectId, appId));
				} catch (error) {
					if (error instanceof NotFoundError) return undefined;
					throw error;
				}
			},
			exportDraft: async (appId) => {
				const { sources } = await services('app:read');
				return await sources.exportDraft(projectId, appId);
			},
			commit: async (appId, baseVersionId, archive, label) => {
				const { sources } = await services('app:update');
				return await sources.commit(projectId, appId, baseVersionId, archive, label, actor);
			},
			getBindings: async (appId) => {
				const { bindings, renderBindingTypes } = await services('app:read');
				const result = await bindings().getBindings(projectId, appId);
				return { ...result, types: renderBindingTypes(result.bindings) };
			},
			describeBinding: async (binding) => {
				const { bindings } = await services('app:update');
				const described = await bindings().describeBinding(user, projectId, binding);
				return described ? { name: described.name } : null;
			},
			setBindings: async (appId, baseVersionId, next) => {
				const { bindings, renderBindingTypes } = await services('app:update');
				const dto = SetAppBindingsDto.parse({ baseVersionId, bindings: next });
				const result = await bindings().setBindings(
					user,
					projectId,
					appId,
					dto.baseVersionId,
					dto.bindings,
					{ threadId, source: 'assistant' },
				);
				return { ...result, types: renderBindingTypes(result.bindings) };
			},
			exportSdk: async () => {
				const { sources } = await services('app:read');
				return await sources.exportSdk();
			},
		};
	}

	private createCustomMcpServerAdapter(
		user: User,
		projectId?: string,
		threadId?: string,
	): InstanceAiCustomMcpServerService | undefined {
		const access = this.createProjectScopeHelpers(user, projectId);
		return Container.get(InstanceAiCustomMcpServersAdapterService).createService(user, {
			threadId,
			access,
		});
	}

	private createDataTableAdapter(user: User, boundProjectId?: string): InstanceAiDataTableService {
		const { dataTableService, dataTableRepository } = this;
		const assertNotReadOnly = () => this.assertInstanceNotReadOnly('data tables');

		const { resolveProjectId, resolveBoundProjectId, assertInBoundProject } =
			this.createProjectScopeHelpers(user, boundProjectId);

		const logger = this.logger;

		/**
		 * Resolve a data-table identifier (UUID or name) to a concrete row the
		 * caller can access. Returns the resolved `id`, `name`, and `projectId`.
		 * Throws on not-found, ambiguous-name (when multiple accessible projects
		 * share the name and no `projectId` disambiguator was given), or
		 * UUID+projectId mismatch (when both are provided but the UUID's actual
		 * project differs from the one passed).
		 */
		const resolveAccessibleTable = async (
			scopes: Scope[],
			dataTableId: string,
			disambiguator?: { projectId?: string },
		): Promise<DataTableRecord> => {
			const projectIdFilter = disambiguator?.projectId;
			const result = await resolveDataTableByIdOrName(dataTableRepository, logger, dataTableId, {
				projectIdFilter,
				accessFilter: async (id) => await userHasScopes(user, scopes, false, { dataTableId: id }),
			});
			if (result.kind === 'miss') {
				throw new UserError(
					`Data table "${dataTableId}" not found. Check the name or ID, or run list_data_tables to find the table.`,
				);
			}
			if (result.kind === 'ambiguous') {
				const projectIds = result.candidates.map((c) => c.projectId).join(', ');
				throw new UserError(
					`Data table name "${dataTableId}" is ambiguous across accessible projects ` +
						`(${projectIds}); pass the UUID or include a \`projectId\` to disambiguate.`,
				);
			}
			// UUID + projectId mismatch: the id hit resolved, but the caller's
			// disambiguator points at a different project. Never silently drop
			// the projectId — return mismatch so the caller fixes the call.
			if (projectIdFilter && result.table.projectId !== projectIdFilter) {
				throw new UserError(
					`Data table "${dataTableId}" does not belong to project "${projectIdFilter}". ` +
						'Pass the table ID without a `projectId`, or pass the project that owns the table.',
				);
			}
			return result.table;
		};

		// Check scope and return projectId + resolved UUID for downstream service calls
		const resolveProjectIdForTable = async (
			scopes: Scope[],
			dataTableId: string,
			disambiguator?: { projectId?: string },
		) => {
			const table = await resolveAccessibleTable(scopes, dataTableId, disambiguator);
			return { projectId: table.projectId, resolvedId: table.id };
		};

		// Like resolveProjectIdForTable but also returns the table name
		const resolveTableMeta = async (
			scopes: Scope[],
			dataTableId: string,
			disambiguator?: { projectId?: string },
		) => {
			const table = await resolveAccessibleTable(scopes, dataTableId, disambiguator);
			return { projectId: table.projectId, tableName: table.name, resolvedId: table.id };
		};

		const referenceScopes = {
			read: ['dataTable:read'],
			readRow: ['dataTable:readRow'],
			writeRow: ['dataTable:writeRow'],
			update: ['dataTable:update'],
			delete: ['dataTable:delete'],
		} satisfies Record<DataTableReferencePermission, Scope[]>;

		return {
			async list(options) {
				const projectId = await resolveProjectId(['dataTable:listProject'], options?.projectId);
				const { data: tables } = await dataTableService.getManyAndCount({
					filter: { projectId },
				});

				return tables.map(
					(t): DataTableSummary => ({
						id: t.id,
						name: t.name,
						projectId,
						columns: t.columns.map((c) => ({ id: c.id, name: c.name, type: c.type })),
						createdAt: t.createdAt.toISOString(),
						updatedAt: t.updatedAt.toISOString(),
					}),
				);
			},

			async create(name, columns) {
				assertNotReadOnly();
				const projectId = await resolveBoundProjectId(['dataTable:create']);
				const result = await dataTableService.createDataTable(projectId, { name, columns });

				return {
					id: result.id,
					name: result.name,
					projectId,
					columns: result.columns.map((c) => ({ id: c.id, name: c.name, type: c.type })),
					createdAt: result.createdAt.toISOString(),
					updatedAt: result.updatedAt.toISOString(),
				};
			},

			async delete(dataTableId, options) {
				assertNotReadOnly();
				const { projectId, resolvedId } = await resolveProjectIdForTable(
					['dataTable:delete'],
					dataTableId,
					options,
				);
				assertInBoundProject(projectId);
				await dataTableService.deleteDataTable(resolvedId, projectId);
			},

			async resolveTableReference(dataTableId: string, options?: DataTableReferenceOptions) {
				const { projectId, tableName, resolvedId } = await resolveTableMeta(
					referenceScopes[options?.permission ?? 'read'],
					dataTableId,
					options,
				);
				return { id: resolvedId, name: tableName, projectId };
			},

			async getSchema(dataTableId, options) {
				const { projectId, resolvedId } = await resolveProjectIdForTable(
					['dataTable:read'],
					dataTableId,
					options,
				);
				const columns = await dataTableService.getColumns(resolvedId, projectId);
				return columns.map(
					(c, index): DataTableColumnInfo => ({
						id: c.id,
						name: c.name,
						type: c.type,
						index,
					}),
				);
			},

			async addColumn(dataTableId, column, options) {
				assertNotReadOnly();
				const { projectId, resolvedId } = await resolveProjectIdForTable(
					['dataTable:update'],
					dataTableId,
					options,
				);
				assertInBoundProject(projectId);
				const result = await dataTableService.addColumn(resolvedId, projectId, column);
				return {
					id: result.id,
					name: result.name,
					type: result.type,
					index: result.index,
				};
			},

			async deleteColumn(dataTableId, columnId, options) {
				assertNotReadOnly();
				const { projectId, resolvedId } = await resolveProjectIdForTable(
					['dataTable:update'],
					dataTableId,
					options,
				);
				assertInBoundProject(projectId);
				await dataTableService.deleteColumn(resolvedId, projectId, columnId);
			},

			async renameColumn(dataTableId, columnId, newName, options) {
				assertNotReadOnly();
				const { projectId, resolvedId } = await resolveProjectIdForTable(
					['dataTable:update'],
					dataTableId,
					options,
				);
				assertInBoundProject(projectId);
				await dataTableService.renameColumn(resolvedId, projectId, columnId, {
					name: newName,
				});
			},

			async queryRows(dataTableId, options) {
				const { projectId, resolvedId } = await resolveProjectIdForTable(
					['dataTable:readRow'],
					dataTableId,
					options,
				);
				return await dataTableService.getManyRowsAndCount(resolvedId, projectId, {
					take: options?.limit ?? 50,
					skip: options?.offset ?? 0,
					filter: options?.filter,
				});
			},

			async insertRows(dataTableId, rows, options) {
				const { projectId, tableName, resolvedId } = await resolveTableMeta(
					['dataTable:writeRow'],
					dataTableId,
					options,
				);
				assertInBoundProject(projectId);
				const result = await dataTableService.insertRows(
					resolvedId,
					projectId,
					rows as DataTableRows,
					'count',
				);
				return {
					insertedCount: typeof result === 'number' ? result : rows.length,
					dataTableId: resolvedId,
					tableName,
					projectId,
				};
			},

			async updateRows(dataTableId, filter, data, options) {
				const { projectId, tableName, resolvedId } = await resolveTableMeta(
					['dataTable:writeRow'],
					dataTableId,
					options,
				);
				assertInBoundProject(projectId);
				const result = await dataTableService.updateRows(
					resolvedId,
					projectId,
					{ filter, data: data as DataTableRow },
					true,
				);
				return {
					updatedCount: Array.isArray(result) ? result.length : 0,
					dataTableId: resolvedId,
					tableName,
					projectId,
				};
			},

			async deleteRows(dataTableId, filter, options) {
				const { projectId, tableName, resolvedId } = await resolveTableMeta(
					['dataTable:writeRow'],
					dataTableId,
					options,
				);
				assertInBoundProject(projectId);
				const result = await dataTableService.deleteRows(resolvedId, projectId, { filter }, true);
				return {
					deletedCount: Array.isArray(result) ? result.length : 0,
					dataTableId: resolvedId,
					tableName,
					projectId,
				};
			},
		};
	}

	/** Cache for web research results, keyed per user to prevent cross-user data leaks. */
	private readonly webResearchCache = new LRUCache<FetchedPage>({
		maxEntries: 100,
		ttlMs: 15 * 60 * 1000,
	});

	/** Cache for web search results, keyed per user to prevent cross-user data leaks. */
	private readonly searchCache = new LRUCache<WebSearchResponse>({
		maxEntries: 100,
		ttlMs: 15 * 60 * 1000,
	});

	private createWebResearchAdapter(
		user: User,
		searchProxyConfig?: ServiceProxyConfig,
	): InstanceAiWebResearchService {
		const fetchCache = this.webResearchCache;
		const searchCacheRef = this.searchCache;
		const settingsService = this.settingsService;

		const { outboundHttp } = this;
		// LLM/user-chosen URLs, guarded even when the instance leaves protection off
		const sharedTransport = outboundHttp.transport({ useDefaultSsrfPolicy: 'enforced' });
		const userId = user.id;

		// Lazy search method that resolves credentials on first call
		let resolvedSearchMethod: ReturnType<typeof this.buildSearchMethod>;
		let searchResolved = false;
		const lazySearch: InstanceAiWebResearchService['search'] = async (query, options) => {
			if (!searchResolved) {
				const config = await settingsService.resolveSearchConfig();
				resolvedSearchMethod = this.buildSearchMethod(
					config.braveApiKey ?? '',
					config.searxngUrl ?? '',
					searchCacheRef,
					searchProxyConfig,
					userId,
				);
				searchResolved = true;
			}
			if (!resolvedSearchMethod) return { query, results: [] };
			return await resolvedSearchMethod(query, options);
		};

		return {
			search: lazySearch,

			async fetchUrl(
				url: string,
				options?: {
					maxResponseBytes?: number;
					timeoutMs?: number;
					abortSignal?: AbortSignal;
					authorizeUrl?: (url: string) => Promise<void>;
				},
			) {
				const authorizeUrl = options?.authorizeUrl;
				const load = async () => {
					const transport = authorizeUrl
						? outboundHttp.transport({
								useDefaultSsrfPolicy: 'enforced',
								authorize: async (target: URL) => await authorizeUrl(target.href),
							})
						: sharedTransport;
					return await fetchAndExtract(url, {
						maxResponseBytes: options?.maxResponseBytes,
						timeoutMs: options?.timeoutMs,
						abortSignal: options?.abortSignal,
						transport,
					});
				};
				return await fetchCachedPage({ cache: fetchCache, userId, url, load, authorizeUrl });
			},
		};
	}

	/**
	 * Build a cached search function based on provider priority:
	 *   1. Brave Search (if API key is set)
	 *   2. SearXNG (if URL is set)
	 *   3. Disabled (returns undefined)
	 */
	private buildSearchMethod(
		apiKey: string,
		searxngUrl: string,
		cache: LRUCache<WebSearchResponse>,
		searchProxyConfig?: ServiceProxyConfig,
		userId?: string,
	) {
		type SearchOptions = {
			maxResults?: number;
			includeDomains?: string[];
			excludeDomains?: string[];
			abortSignal?: AbortSignal;
		};

		const keyPrefix = userId ? `${userId}:` : '';
		const searchCacheKey = (query: string, options?: SearchOptions) => {
			const { abortSignal: _abortSignal, ...cacheable } = options ?? {};
			return `${keyPrefix}${JSON.stringify([query, cacheable])}`;
		};
		const searchFetch = createWebSearchFetch(this.outboundHttp);

		// When the AI service proxy is enabled (licensed instance), search always goes
		// through the proxy which provides managed Brave Search with credit tracking.
		// This intentionally takes priority over local SearXNG or API key configuration.
		if (searchProxyConfig) {
			return async (query: string, options?: SearchOptions) => {
				const cacheKey = searchCacheKey(query, options);
				const cached = cache.get(cacheKey);
				if (cached) return cached;

				const result = await braveSearch('', query, {
					...options,
					proxyConfig: searchProxyConfig,
				});
				cache.set(cacheKey, result);
				return result;
			};
		}

		if (apiKey) {
			return async (query: string, options?: SearchOptions) => {
				const cacheKey = searchCacheKey(query, options);
				const cached = cache.get(cacheKey);
				if (cached) return cached;

				const result = await braveSearch(apiKey, query, options ?? {}, searchFetch);
				cache.set(cacheKey, result);
				return result;
			};
		}

		if (searxngUrl) {
			return async (query: string, options?: SearchOptions) => {
				const cacheKey = searchCacheKey(query, options);
				const cached = cache.get(cacheKey);
				if (cached) return cached;

				const result = await searxngSearch(searxngUrl, query, options ?? {}, searchFetch);
				cache.set(cacheKey, result);
				return result;
			};
		}

		return undefined;
	}

	/** Lazy-resolved node definition directories. */
	private _nodeDefinitionDirs?: string[];

	getNodeDefinitionDirs(): string[] {
		const catalogDirs = this.nodeCatalogService?.getNodeDefinitionDirs();
		if (catalogDirs?.length) return catalogDirs;

		if (!this._nodeDefinitionDirs) {
			this._nodeDefinitionDirs = resolveBuiltinNodeDefinitionDirs();
		}
		return this._nodeDefinitionDirs;
	}

	private getNodeCatalogService(): NodeCatalogService {
		return this.nodeCatalogService ?? Container.get(NodeCatalogService);
	}

	/** `shouldBypassCredentialTest` (eval-only) marks a credential the harness treats as
	 *  connected; its live resource lookups are answered as unavailable. */
	private createNodeAdapter(
		user: User,
		boundProjectId?: string,
		shouldBypassCredentialTest?: (credentialId: string) => boolean,
		runNodeRequests: NodeRequestScope = sendToNetwork,
	): InstanceAiNodeService {
		// Use the service-level cache instead of a per-adapter closure.
		// This avoids each run retaining its own ~31 MB copy of node descriptions.
		const getAllNodes = async (): Promise<RegistryNodeDescription[]> =>
			await this.getNodesFromCache();
		// Discovery uses the thread project. Reading a shared workflow does not mean we will edit it.
		// Save checks the policy of the workflow owner.
		let restrictions: Promise<ReadonlyMap<string, string>> | undefined;
		const getRestrictions = async () => {
			restrictions ??= getAllNodes()
				.then(async (nodes) => {
					const names = [...new Set(nodes.map((node) => node.name))];
					return await Container.get(RestrictedNodeTypesProviderProxy).getNodeTypeRestrictions(
						boundProjectId ?? null,
						names,
					);
				})
				.catch((error: unknown) => {
					// Save still enforces the policy, so a failed read must not break node search.
					// Drop the cached promise so the next lookup reads again.
					restrictions = undefined;
					this.logger.warn('Failed to read node type policies; node search is unfiltered', {
						error: ensureError(error).message,
					});
					return new Map<string, string>();
				});
			return await restrictions;
		};
		const getNodes = async () => {
			const [nodes, blocked] = await Promise.all([getAllNodes(), getRestrictions()]);
			const disabled = new Set(getModuleDisabledNodeTypes(Container.get(ModuleRegistry)));
			// Filter discovery only. Direct lookups must still resolve nodes in saved workflows.
			// A Gateway credits action is for Agents only, so workflows never get one.
			return nodes.filter((n) => !n.gatewayAction && !disabled.has(n.name) && !blocked.has(n.name));
		};
		const getUnavailableNotice = async (nodeType: string) =>
			getModuleDisabledNotice(Container.get(ModuleRegistry), nodeType) ??
			(await getRestrictions()).get(nodeType);
		const getGatewayConfig = async () => await this.getGatewayConfigOrNull();
		const buildMeta = (config: AiGatewayConfigDto | null, nodeName: string) =>
			this.buildAiGatewayNodeMeta(config, nodeName);

		/** Find a node description matching type and optionally version. Falls back to any version. */
		const findNodeByVersion = (
			nodes: Awaited<ReturnType<typeof getNodes>>,
			nodeType: string,
			version?: number,
		) => {
			if (version !== undefined) {
				const exact = nodes.find((n) => {
					if (n.name !== nodeType) return false;
					if (Array.isArray(n.version)) return n.version.includes(version);
					return n.version === version;
				});
				if (exact) return exact;
			}
			return nodes.find((n) => n.name === nodeType);
		};

		return {
			async listAvailable(options) {
				const [nodes, gatewayConfig] = await Promise.all([
					getNodes(),
					options?.gatewayCreditsOnly ? getGatewayConfig() : Promise.resolve(null),
				]);
				let filtered = nodes;

				if (options?.query) {
					const q = options.query.toLowerCase();
					filtered = filtered.filter(
						(n) =>
							n.displayName.toLowerCase().includes(q) ||
							n.name.toLowerCase().includes(q) ||
							n.description?.toLowerCase().includes(q),
					);
				}

				const summaries = filtered.map((n): NodeSummary => {
					const summary: NodeSummary = {
						name: n.name,
						displayName: n.displayName,
						description: n.description ?? '',
						group: n.group ?? [],
						version: getDefaultNodeVersion(n),
					};
					const meta = buildMeta(gatewayConfig, n.name);
					if (meta) summary.aiGateway = meta;
					return summary;
				});

				// gatewayCreditsOnly answers "which nodes support Gateway credits?" — keep only
				// nodes the gateway covers (meta present).
				return options?.gatewayCreditsOnly ? summaries.filter((s) => s.aiGateway) : summaries;
			},

			async listRestrictedNodes() {
				const blocked = await getRestrictions();
				if (!blocked.size) return [];

				const disabled = new Set(getModuleDisabledNodeTypes(Container.get(ModuleRegistry)));
				const seen = new Set<string>();
				const restricted = [];
				for (const { name, displayName, gatewayAction } of await getAllNodes()) {
					const reason = blocked.get(name);
					// Discovery never offers an action, so a blocked action is not reported.
					if (!reason || gatewayAction || disabled.has(name) || seen.has(name)) continue;
					seen.add(name);
					restricted.push({ name, displayName, reason });
				}
				return restricted;
			},

			async listSearchable() {
				const [nodes, gatewayConfig] = await Promise.all([getNodes(), getGatewayConfig()]);

				const toStringArray = (
					value: (typeof nodes)[number]['inputs'] | (typeof nodes)[number]['outputs'],
				): string[] | string => {
					if (typeof value === 'string') return value;
					return value.map((v) => (typeof v === 'string' ? v : v.type));
				};

				return nodes.map((n): SearchableNodeDescription => {
					const result: SearchableNodeDescription = {
						name: n.name,
						displayName: n.displayName,
						description: n.description ?? '',
						version: n.version,
						...(n.defaultVersion !== undefined ? { defaultVersion: n.defaultVersion } : {}),
						inputs: toStringArray(n.inputs),
						outputs: toStringArray(n.outputs),
					};
					const meta = buildMeta(gatewayConfig, n.name);
					if (meta) result.aiGateway = meta;
					if (n.codex?.alias) {
						result.codex = { alias: n.codex.alias };
					}
					if (n.builderHint) {
						result.builderHint = {};
						if (n.builderHint.searchHint) {
							result.builderHint.searchHint = n.builderHint.searchHint;
						}
						if (n.builderHint.inputs) {
							const inputs: Record<
								string,
								{ required: boolean; displayOptions?: Record<string, unknown> }
							> = {};
							for (const [key, config] of Object.entries(n.builderHint.inputs)) {
								inputs[key] = {
									required: config.required,
									...(config.displayOptions
										? { displayOptions: config.displayOptions as Record<string, unknown> }
										: {}),
								};
							}
							result.builderHint.inputs = inputs;
						}
						if (n.builderHint.outputs) {
							const outputs: Record<
								string,
								{ required?: boolean; displayOptions?: Record<string, unknown> }
							> = {};
							for (const [key, config] of Object.entries(n.builderHint.outputs)) {
								outputs[key] = {
									...(config.required !== undefined ? { required: config.required } : {}),
									...(config.displayOptions
										? { displayOptions: config.displayOptions as Record<string, unknown> }
										: {}),
								};
							}
							result.builderHint.outputs = outputs;
						}
					}
					return result;
				});
			},

			async getDescription(nodeType, version, options) {
				const [nodes, gatewayConfig] = await Promise.all([
					getAllNodes(),
					options?.includeGatewayMetadata === false ? Promise.resolve(null) : getGatewayConfig(),
				]);
				const exact =
					version !== undefined
						? nodes.find((n) => {
								if (n.name !== nodeType) return false;
								if (Array.isArray(n.version)) return n.version.includes(version);
								return n.version === version;
							})
						: undefined;
				// Without an exact match, use the description a new node would get.
				const desc =
					exact ?? selectDefaultNodeDescription(nodes.filter((n) => n.name === nodeType));

				if (!desc) {
					throw new Error(`Node type ${nodeType} not found`);
				}

				const meta = buildMeta(gatewayConfig, desc.name);
				const unavailable = await getUnavailableNotice(desc.name);

				return {
					name: desc.name,
					displayName: desc.displayName,
					description: desc.description ?? '',
					group: desc.group ?? [],
					version: exact && version !== undefined ? version : getDefaultNodeVersion(desc),
					properties: desc.properties.map((p) => ({
						displayName: p.displayName,
						name: p.name,
						type: p.type,
						required: p.required,
						description: p.description,
						default: p.default,
						options: p.options
							?.filter(
								(o): o is Extract<(typeof p.options)[number], { name: string; value: unknown }> =>
									typeof o === 'object' && o !== null && 'name' in o && 'value' in o,
							)
							.map((o) => ({
								name: String(o.name),
								value: o.value,
							})),
						...(p.displayOptions ? { displayOptions: p.displayOptions } : {}),
					})),
					credentials: desc.credentials?.map((c) => ({
						name: c.name,
						required: c.required,
						...(c.displayOptions
							? { displayOptions: c.displayOptions as Record<string, unknown> }
							: {}),
					})),
					inputs: Array.isArray(desc.inputs) ? desc.inputs.map(String) : [],
					outputs: Array.isArray(desc.outputs) ? desc.outputs.map(String) : [],
					...(desc.webhooks ? { webhooks: desc.webhooks } : {}),
					...(desc.polling ? { polling: desc.polling } : {}),
					...(desc.triggerPanel !== undefined ? { triggerPanel: desc.triggerPanel } : {}),
					...(meta ? { aiGateway: meta } : {}),
					...(unavailable ? { unavailable } : {}),
				} satisfies NodeDescription;
			},

			getNodeTypeDefinition: async (nodeType, options) => {
				const nodeCatalogService = this.getNodeCatalogService();
				await nodeCatalogService.initialize();

				const { version, resource, operation, mode } = options ?? {};
				const getDefinition = async (nodeId: string) =>
					await nodeCatalogService.getNodeTypeDefinition({
						nodeId,
						...(version ? { version } : {}),
						...(resource ? { resource } : {}),
						...(operation ? { operation } : {}),
						...(mode ? { mode } : {}),
					});

				const enrichDefinition = async (
					nodeId: string,
					defResult: Awaited<ReturnType<typeof getDefinition>>,
				) => {
					if (defResult.error) return defResult;
					const [nodes, gatewayConfig] = await Promise.all([getAllNodes(), getGatewayConfig()]);
					const parsedVersion = version ? Number.parseFloat(version.replace(/^v/i, '')) : undefined;
					const desc = findNodeByVersion(
						nodes,
						nodeId,
						Number.isFinite(parsedVersion) ? parsedVersion : undefined,
					);
					const meta = buildMeta(gatewayConfig, desc?.name ?? nodeId);
					const unavailable = await getUnavailableNotice(nodeId);
					return {
						...defResult,
						...(unavailable ? { unavailable } : {}),
						...(meta ? { aiGateway: meta } : {}),
						...(desc?.webhooks ? { webhooks: desc.webhooks } : {}),
						...(desc?.polling ? { polling: desc.polling } : {}),
						...(desc?.triggerPanel !== undefined ? { triggerPanel: desc.triggerPanel } : {}),
					};
				};

				const result = await getDefinition(nodeType);
				if (!result.error || nodeType.includes('.')) {
					return await enrichDefinition(nodeType, result);
				}

				const registryId = `${MCP_REGISTRY_PACKAGE_NAME}.${nodeType}`;
				return await enrichDefinition(registryId, await getDefinition(registryId));
			},

			listDiscriminators: async (nodeType) => {
				const nodeCatalogService = this.getNodeCatalogService();
				await nodeCatalogService.initialize();
				return listNodeDiscriminators(nodeType, nodeCatalogService.getNodeDefinitionDirs());
			},

			getParameterIssues: async (nodeType, typeVersion, parameters) => {
				const nodes = await getAllNodes();
				const desc = findNodeByVersion(nodes, nodeType, typeVersion);
				if (!desc) return {};

				const nodeProperties = desc.properties;
				const paramsWithDefaults = resolveDisplayedDefaults(
					nodeProperties,
					parameters,
					nodeType,
					typeVersion,
					desc,
				);

				const minimalNode: INode = {
					id: '',
					name: '',
					type: nodeType,
					typeVersion,
					parameters: paramsWithDefaults,
					position: [0, 0],
				};

				const issues = NodeHelpers.getNodeParametersIssues(nodeProperties, minimalNode, desc);
				const allIssues = issues?.parameters ?? {};

				// Filter to top-level visible parameters only (mirrors setupPanel.utils.ts logic)
				const topLevelPropsByName = new Map<string, typeof nodeProperties>();
				for (const prop of nodeProperties) {
					const existing = topLevelPropsByName.get(prop.name);
					if (existing) {
						existing.push(prop);
					} else {
						topLevelPropsByName.set(prop.name, [prop]);
					}
				}

				const filteredIssues: Record<string, string[]> = {};
				for (const [key, value] of Object.entries(allIssues)) {
					const props = topLevelPropsByName.get(key);
					if (!props) continue;

					const isDisplayed = props.some((prop) => {
						if (prop.type === 'hidden') return false;
						if (
							prop.displayOptions &&
							!NodeHelpers.displayParameter(paramsWithDefaults, prop, minimalNode, desc)
						) {
							return false;
						}
						return true;
					});
					if (!isDisplayed) continue;

					filteredIssues[key] = value;
				}
				return filteredIssues;
			},

			getNodeCredentialTypes: async (nodeType, typeVersion, parameters, _existingCredentials) => {
				const nodes = await getAllNodes();
				const desc = findNodeByVersion(nodes, nodeType, typeVersion);
				if (!desc) return [];

				const credentialTypes = new Set<string>();

				const paramsWithDefaults = resolveDisplayedDefaults(
					desc.properties,
					parameters,
					nodeType,
					typeVersion,
					desc,
				);
				const minimalNode: INode = {
					id: '',
					name: '',
					type: nodeType,
					typeVersion,
					parameters: paramsWithDefaults,
					position: [0, 0],
				};

				// 1. Displayable credentials from node type description
				const nodeCredentials = desc.credentials ?? [];
				for (const cred of nodeCredentials) {
					// Check if credential is displayable given current parameters
					if (cred.displayOptions) {
						if (!NodeHelpers.displayParameter(paramsWithDefaults, cred, minimalNode, desc)) {
							continue;
						}
					}
					credentialTypes.add(cred.name);
				}

				// 2. Node issues for dynamic credentials (e.g. HTTP Request missing auth)
				const issues = NodeHelpers.getNodeParametersIssues(desc.properties, minimalNode, desc);
				const credentialIssues = issues?.credentials ?? {};
				for (const credType of Object.keys(credentialIssues)) {
					credentialTypes.add(credType);
				}

				// 3. Dynamic credential resolution for nodes that use genericCredentialType
				// or predefinedCredentialType (e.g. HTTP Request). The credential type name
				// is stored in the node parameters rather than the description's credentials array.
				if (parameters.authentication === 'genericCredentialType' && parameters.genericAuthType) {
					credentialTypes.add(parameters.genericAuthType as string);
				} else if (
					parameters.authentication === 'predefinedCredentialType' &&
					parameters.nodeCredentialType
				) {
					credentialTypes.add(parameters.nodeCredentialType as string);
				}

				return Array.from(credentialTypes);
			},

			getResolvedNodeInputs: async (workflowJson, nodeName) => {
				const nodeJson = workflowJson.nodes.find((n) => n.name === nodeName);
				if (!nodeJson) return [];

				const nodeType = this.nodeTypes.getByNameAndVersion(
					nodeJson.type,
					nodeJson.typeVersion ?? 1,
				);
				if (!nodeType) return [];

				// Construct a transient Workflow so dynamic `inputs` expressions can be
				// evaluated against the node's current parameters and the surrounding
				// workflow graph. Not persisted; lives only for this call.
				const workflow = new Workflow({
					nodes: workflowJson.nodes as unknown as INode[],
					connections: workflowJson.connections as unknown as IConnections,
					active: false,
					nodeTypes: this.nodeTypes,
				});

				const workflowNode = workflow.getNode(nodeName);
				if (!workflowNode) return [];

				// Dynamic `inputs` expressions resolve via workflow.expression, which
				// needs a V8 isolate acquired for this workflow when
				// N8N_EXPRESSION_ENGINE=vm — otherwise the VM bridge throws "No bridge
				// acquired" and getNodeInputs silently returns []. No-op in legacy mode.
				await workflow.expression.acquireIsolate();
				try {
					return NodeHelpers.getNodeInputs(workflow, workflowNode, nodeType.description);
				} finally {
					await workflow.expression.releaseIsolate();
				}
			},

			exploreResources: async (params: ExploreResourcesParams): Promise<ExploreResourcesResult> => {
				// Eval-only: a seeded credential stands for one the user already connected, but
				// it carries a placeholder token, so a live lookup fails with a real provider auth
				// error and the agent tells the user the credential is broken. Answer as production
				// does when exploration is unavailable, which gives no hint that this is an eval.
				// Read per call: the harness registers bypasses mid-run. A seed marked broken is
				// not on the list, so its lookup still fails for real. The access and type check
				// still runs first, so a credential the user cannot use is rejected as usual.
				if (shouldBypassCredentialTest?.(params.credentialId) === true) {
					await this.nodeResourceExplorerService.assertExploreCredentialAccess(user, params);
					throw new OperationalError(RESOURCE_EXPLORATION_UNAVAILABLE);
				}
				return await runNodeRequests(
					async () => await this.nodeResourceExplorerService.exploreResources(user, params),
				);
			},

			resolveParameterOptions: async (
				params: ResolveParameterOptionsParams,
			): Promise<ResolveParameterOptionsResult> => {
				// Eval-only: the same seeded-credential bypass as `exploreResources` above.
				const references = getParameterOptionsCredentialReferences(params);
				if (references.some(({ credentialId }) => shouldBypassCredentialTest?.(credentialId))) {
					try {
						for (const reference of references) {
							await this.nodeResourceExplorerService.assertExploreCredentialAccess(user, reference);
						}
					} catch (error) {
						return {
							ok: false,
							code: 'lookup_failed',
							message: ensureError(error).message,
						};
					}
					return { ok: false, code: 'lookup_failed', message: RESOURCE_EXPLORATION_UNAVAILABLE };
				}
				return await runNodeRequests(
					async () =>
						await this.nodeResourceExplorerService.resolveParameterOptions(user, {
							...params,
							...(boundProjectId ? { projectId: boundProjectId } : {}),
						}),
				);
			},

			findUnavailableLocatorValues: async (params): Promise<UnavailableLocatorValue[]> =>
				await runNodeRequests(
					async () =>
						await this.nodeResourceExplorerService.findUnavailableResourceLocatorValues(
							user,
							params,
						),
				),
		};
	}

	private createWorkspaceAdapter(user: User, boundProjectId?: string): InstanceAiWorkspaceService {
		const {
			projectService,
			folderService,
			tagService,
			workflowFinderService,
			workflowService,
			executionRepository,
			executionPersistence,
			eventService,
		} = this;
		const assertNotReadOnly = (resource: string) => this.assertInstanceNotReadOnly(resource);
		const { assertProjectScope, assertInBoundProject, assertWorkflowInBoundProject } =
			this.createProjectScopeHelpers(user, boundProjectId);
		const teamProjectsLicensed = this.teamProjectsLicensed();

		const adapter: InstanceAiWorkspaceService = {
			async getProject(projectId: string): Promise<ProjectSummary | null> {
				const project = await projectService.getProjectWithScope(user, projectId, ['project:read']);
				if (!project) return null;
				return { id: project.id, name: project.name, type: project.type };
			},

			async listProjects(): Promise<ProjectSummary[]> {
				const projects = await projectService.getAccessibleProjects(user);
				const summaries = projects.map((p) => ({
					id: p.id,
					name: p.name,
					type: p.type,
				}));
				if (teamProjectsLicensed) return summaries;
				// An instance that loses its team-project license keeps its projects, and
				// an admin still reads all of them. The user cannot work in those
				// projects, so list only their own personal project and the project this
				// conversation is bound to.
				const personalProjectId = (await projectService.getPersonalProject(user))?.id;
				return summaries.filter((p) => p.id === personalProjectId || p.id === boundProjectId);
			},

			...(this.license.isLicensed('feat:folders')
				? {
						async listFolders(projectId: string): Promise<FolderSummary[]> {
							await assertProjectScope(['folder:list'], projectId);
							const [folders] = await folderService.getManyAndCount(projectId, { take: 100 });
							return (
								folders as Array<{ id: string; name: string; parentFolderId: string | null }>
							).map((f) => ({
								id: f.id,
								name: f.name,
								parentFolderId: f.parentFolderId,
							}));
						},

						async createFolder(
							name: string,
							projectId: string,
							parentFolderId?: string,
						): Promise<FolderSummary> {
							assertNotReadOnly('folders');
							assertInBoundProject(projectId);
							await assertProjectScope(['folder:create'], projectId);
							const folder = await folderService.createFolder(
								{ name, parentFolderId: parentFolderId ?? undefined },
								projectId,
							);
							return {
								id: folder.id,
								name: folder.name,
								parentFolderId: folder.parentFolderId ?? null,
							};
						},

						async deleteFolder(
							folderId: string,
							projectId: string,
							transferToFolderId?: string,
						): Promise<void> {
							assertNotReadOnly('folders');
							assertInBoundProject(projectId);
							await assertProjectScope(['folder:delete'], projectId);
							await folderService.deleteFolder(user, folderId, projectId, {
								transferToFolderId: transferToFolderId ?? undefined,
							});
						},

						async moveWorkflowToFolder(workflowId: string, folderId: string): Promise<void> {
							assertNotReadOnly('workflows');
							await assertWorkflowInBoundProject(workflowId);
							const workflow = await workflowFinderService.findWorkflowForUser(workflowId, user, [
								'workflow:update',
							]);
							if (!workflow) {
								throw new WorkflowNotFoundError(workflowId);
							}
							await workflowService.update(user, workflow, workflowId, {
								parentFolderId: folderId,
								source: 'n8n-ai',
							});
						},
					}
				: {}),

			async tagWorkflow(workflowId: string, tagNames: string[]): Promise<string[]> {
				assertNotReadOnly('workflows');
				await assertWorkflowInBoundProject(workflowId);
				const workflow = await workflowFinderService.findWorkflowForUser(workflowId, user, [
					'workflow:update',
				]);
				if (!workflow) {
					throw new WorkflowNotFoundError(workflowId);
				}

				// Resolve tag names to IDs, creating missing tags
				if (!hasGlobalScope(user, 'tag:list')) {
					throw new Error('User does not have permission to list tags');
				}
				const existingTags = await tagService.getAll();
				const tagMap = new Map(existingTags.map((t) => [t.name.toLowerCase(), t]));
				const tagIds: string[] = [];

				for (const tagName of tagNames) {
					const existing = tagMap.get(tagName.toLowerCase());
					if (existing) {
						tagIds.push(existing.id);
					} else {
						if (!hasGlobalScope(user, 'tag:create')) {
							throw new Error('User does not have permission to create tags');
						}
						const entity = tagService.toEntity({ name: tagName });
						const saved = await tagService.save(entity, 'create');
						tagIds.push(saved.id);
					}
				}

				await workflowService.update(user, workflow, workflowId, { tagIds, source: 'n8n-ai' });
				return tagNames;
			},

			async listTags(): Promise<Array<{ id: string; name: string }>> {
				if (!hasGlobalScope(user, 'tag:list')) {
					throw new Error('User does not have permission to list tags');
				}
				const tags = await tagService.getAll();
				return tags.map((t) => ({ id: t.id, name: t.name }));
			},

			async createTag(name: string): Promise<{ id: string; name: string }> {
				if (!hasGlobalScope(user, 'tag:create')) {
					throw new Error('User does not have permission to create tags');
				}
				const entity = tagService.toEntity({ name });
				const saved = await tagService.save(entity, 'create');
				return { id: saved.id, name: saved.name };
			},

			async cleanupTestExecutions(
				workflowId: string,
				options?: { olderThanHours?: number },
			): Promise<{ deletedCount: number }> {
				assertNotReadOnly('executions');
				await assertWorkflowInBoundProject(workflowId);
				const workflow = await workflowFinderService.findWorkflowForUser(workflowId, user, [
					'execution:delete',
				]);
				if (!workflow) {
					throw new WorkflowNotFoundError(workflowId);
				}

				const olderThanHours = options?.olderThanHours ?? 1;
				const cutoff = new Date(Date.now() - olderThanHours * 60 * 60 * 1000);

				// Count executions before deletion (hardDeleteBy returns void)
				const executions = await executionRepository.find({
					select: ['id'],
					where: {
						workflowId,
						mode: 'manual' as WorkflowExecuteMode,
						startedAt: LessThan(cutoff),
					},
				});

				if (executions.length === 0) {
					return { deletedCount: 0 };
				}

				const ids = executions.map((e) => e.id);

				// Use the canonical deletion pipeline (handles binary data and fs blobs).
				// Delete by ID so only the counted manual executions are removed.
				for (let start = 0; start < ids.length; start += EXECUTION_DELETE_CHUNK_SIZE) {
					await executionPersistence.hardDeleteBy({
						filters: undefined,
						accessibleWorkflowIds: [workflowId],
						deleteConditions: { ids: ids.slice(start, start + EXECUTION_DELETE_CHUNK_SIZE) },
					});
				}

				// Emit audit event (matches controller behavior)
				eventService.emit('execution-deleted', {
					user: toUserLike(user),
					executionIds: ids,
					deleteBefore: cutoff,
				});

				return { deletedCount: ids.length };
			},
		};
		return adapter;
	}
}

/** Maximum total size (in characters) for execution result data across all nodes. */
const MAX_RESULT_CHARS = 20_000;

/** Maximum characters for a single node's output preview when truncating. */
const MAX_NODE_OUTPUT_CHARS = 1_000;

/**
 * Minimal DataTable shape the resolver needs. Kept narrow so tests can mock
 * the repository without depending on the full TypeORM entity.
 */
interface DataTableRecord {
	id: string;
	name: string;
	projectId: string;
}

type DataTableReferencePermission = 'read' | 'readRow' | 'writeRow' | 'update' | 'delete';

type DataTableReferenceOptions = {
	projectId?: string;
	permission?: DataTableReferencePermission;
};

interface DataTableIdOrNameRepository {
	findOneBy: (where: { id: string }) => Promise<DataTableRecord | null>;
	findBy: (where: { name: string; projectId?: string }) => Promise<DataTableRecord[]>;
}

interface DataTableResolverLogger {
	warn: (message: string, meta?: Record<string, unknown>) => void;
}

export type ResolveDataTableResult =
	| { kind: 'hit'; table: DataTableRecord }
	| { kind: 'miss' }
	| { kind: 'ambiguous'; candidates: DataTableRecord[] };

interface ResolveMetricProvidersDeps {
	user: User;
	credentialsFinderService: CredentialsFinderService;
	llmJudgeProviderRegistry?: LlmJudgeProviderRegistry;
}

/**
 * Fill each metric's `provider` (the chat-model node type) from its credential
 * when the caller didn't supply one. Each credential type maps to exactly one
 * provider, so the agent only needs to pass a credential id + model. Metrics
 * that already carry a provider are left untouched.
 */
export async function resolveMetricProviders(
	input: UpsertEvaluationConfigInput,
	deps: ResolveMetricProvidersDeps,
): Promise<UpsertEvaluationConfigInput> {
	const { user, credentialsFinderService, llmJudgeProviderRegistry } = deps;
	const metrics = await Promise.all(
		input.metrics.map(async (metric) => {
			if (metric.provider) return metric;
			if (!llmJudgeProviderRegistry) {
				throw new UnexpectedError(
					'Cannot derive the judge provider: provider registry is unavailable.',
				);
			}
			const credential = await credentialsFinderService.findCredentialForUser(
				metric.credentialId,
				user,
				['credential:read'],
			);
			if (!credential) {
				throw new UserError(
					`Credential "${metric.credentialId}" for metric "${metric.name}" was not found or is not accessible.`,
				);
			}
			const provider = llmJudgeProviderRegistry.getByCredentialType(credential.type);
			if (!provider) {
				throw new UserError(
					`Credential type "${credential.type}" for metric "${metric.name}" is not a supported LLM judge provider.`,
				);
			}
			return { ...metric, provider: provider.nodeType };
		}),
	);
	return { ...input, metrics };
}

/**
 * Map the tool's focused LLM-judge input onto the full evaluation-config DTO,
 * validating it against the api-types schema before it reaches the service.
 */
export function buildEvaluationConfigDto(input: UpsertEvaluationConfigInput) {
	return upsertEvaluationConfigSchema.parse({
		name: input.name,
		startNodeName: input.startNodeName,
		endNodeName: input.endNodeName,
		datasetSource: 'data_table',
		datasetRef: { dataTableId: input.dataTableId },
		metrics: input.metrics.map((metric) => ({
			id: nanoid(),
			name: metric.name,
			type: 'llm_judge',
			config: {
				preset: metric.preset,
				...(metric.prompt ? { prompt: metric.prompt } : {}),
				provider: metric.provider,
				credentialId: metric.credentialId,
				model: metric.model,
				outputType: metric.outputType,
				inputs: {
					actualAnswer: metric.actualAnswer,
					...(metric.userQuery ? { userQuery: metric.userQuery } : {}),
					...(metric.expectedAnswer ? { expectedAnswer: metric.expectedAnswer } : {}),
				},
			},
		})),
	});
}

/** Map a persisted evaluation-config entity to the agent-facing summary. */
export function evaluationConfigToSummary(config: EvaluationConfig): EvaluationConfigSummary {
	const dataTableId =
		config.datasetSource === 'data_table' && 'dataTableId' in config.datasetRef
			? config.datasetRef.dataTableId
			: undefined;
	return {
		id: config.id,
		workflowId: config.workflowId,
		name: config.name,
		status: config.status,
		invalidReason: config.invalidReason,
		startNodeName: config.startNodeName,
		endNodeName: config.endNodeName,
		metrics: config.metrics.map((metric) => ({
			id: metric.id,
			name: metric.name,
			type: metric.type,
		})),
		datasetSource: config.datasetSource,
		...(dataTableId !== undefined ? { dataTableId } : {}),
	};
}

/** Like {@link evaluationConfigToSummary} but keeps the full metric bodies
 *  (expression strings, judge model, prompt) so the agent can read a config
 *  before an `update` replaces it wholesale. */
export function evaluationConfigToDetail(config: EvaluationConfig): EvaluationConfigDetail {
	const dataTableId =
		config.datasetSource === 'data_table' && 'dataTableId' in config.datasetRef
			? config.datasetRef.dataTableId
			: undefined;
	return {
		id: config.id,
		workflowId: config.workflowId,
		name: config.name,
		status: config.status,
		invalidReason: config.invalidReason,
		startNodeName: config.startNodeName,
		endNodeName: config.endNodeName,
		metrics: config.metrics,
		datasetSource: config.datasetSource,
		...(dataTableId !== undefined ? { dataTableId } : {}),
	};
}

/**
 * Look up a data table by the orchestrator-supplied identifier. Tries `id`
 * first; if that misses, tries `name`. The name fallback exists because the
 * orchestrator occasionally passes the human-readable table name it saw in a
 * `data-tables list` response instead of the numeric id.
 *
 * When the caller provides an `accessFilter`, candidates the user cannot
 * access are filtered out BEFORE the ambiguity check — so a collision across
 * projects the caller can't see still resolves cleanly to the one they can.
 * `projectIdFilter` narrows the name lookup at the database level when the
 * caller already knows the target project (table names are unique per
 * project).
 */
export async function resolveDataTableByIdOrName(
	repository: DataTableIdOrNameRepository,
	logger: DataTableResolverLogger,
	idOrName: string,
	options?: {
		projectIdFilter?: string;
		accessFilter?: (id: string) => Promise<boolean>;
	},
): Promise<ResolveDataTableResult> {
	const byId = await repository.findOneBy({ id: idOrName });
	if (byId) {
		if (options?.accessFilter && !(await options.accessFilter(byId.id))) {
			return { kind: 'miss' };
		}
		return { kind: 'hit', table: byId };
	}

	const candidates = await repository.findBy({
		name: idOrName,
		...(options?.projectIdFilter ? { projectId: options.projectIdFilter } : {}),
	});
	let filtered = candidates;
	if (options?.accessFilter) {
		filtered = [];
		for (const c of candidates) {
			if (await options.accessFilter(c.id)) filtered.push(c);
		}
	}
	if (filtered.length === 0) return { kind: 'miss' };
	if (filtered.length > 1) return { kind: 'ambiguous', candidates: filtered };

	const hit = filtered[0];
	logger.warn('data-tables tool called with table name instead of id — resolved by name fallback', {
		passedValue: idOrName,
		resolvedId: hit.id,
		projectId: hit.projectId,
	});
	return { kind: 'hit', table: hit };
}

/**
 * Truncate execution result data to stay within context budget.
 * Keeps first item per node as a preview; replaces arrays with summary objects.
 */
export function truncateResultData(resultData: Record<string, unknown>): Record<string, unknown> {
	const serialized = JSON.stringify(resultData);
	if (serialized.length <= MAX_RESULT_CHARS) return resultData;

	const truncated: Record<string, unknown> = {};
	for (const [nodeName, value] of Object.entries(resultData)) {
		truncated[nodeName] = isBranchedNodeOutput(value)
			? {
					...value,
					outputs: value.outputs.map((output) => ({
						...output,
						items: collapseItems(output.items),
					})),
				}
			: collapseItems(value);
	}
	return truncated;
}

/** Replaces an item array with its count and a capped first-item preview. */
function collapseItems(items: unknown): unknown {
	if (!Array.isArray(items) || items.length === 0) return items;

	const itemStr = JSON.stringify(items[0]);
	const preview =
		itemStr.length > MAX_NODE_OUTPUT_CHARS
			? `${itemStr.slice(0, MAX_NODE_OUTPUT_CHARS)}…`
			: items[0];

	return {
		_itemCount: items.length,
		_truncated: true,
		_firstItemPreview: preview,
	};
}

/** `data[nodeName]` of a multi-output node: items grouped per output. */
interface BranchedNodeOutput {
	outputs: Array<{ index: number; name?: string; items: unknown }>;
	totalItems: number;
}

function isBranchedNodeOutput(value: unknown): value is BranchedNodeOutput {
	return (
		typeof value === 'object' &&
		value !== null &&
		'outputs' in value &&
		Array.isArray(value.outputs)
	);
}

/**
 * Wraps each entry in truncated result data with untrusted-data boundary tags.
 * Applied after truncation so that `truncateResultData` can still inspect raw arrays.
 */
function wrapResultDataEntries(data: Record<string, unknown>): Record<string, unknown> {
	const wrapped: Record<string, unknown> = {};
	for (const [nodeName, value] of Object.entries(data)) {
		wrapped[nodeName] = wrapUntrustedData(
			JSON.stringify(value, null, 2),
			'execution-output',
			`node:${nodeName}`,
		);
	}
	return wrapped;
}

const MAX_NODE_ERRORS = 10;

function isFailedNodeRun(nodeRun: ITaskData): boolean {
	return (
		nodeRun.executionStatus === 'error' ||
		nodeRun.error !== undefined ||
		nodeRun.redactedError !== undefined
	);
}

function nodeContinuesOnError(node: INode | undefined): boolean {
	return (
		node?.continueOnFail === true ||
		node?.onError === 'continueRegularOutput' ||
		node?.onError === 'continueErrorOutput'
	);
}

function extractNodeErrors(
	runData: IRunData | undefined,
	includeUpstreamDetails: boolean,
	workflowNodes: INode[] = [],
): NonNullable<ExecutionResult['nodeErrors']> {
	if (!runData) return [];

	const nodesByName = new Map(workflowNodes.map((node) => [node.name, node]));
	const nodeErrors: NonNullable<ExecutionResult['nodeErrors']> = [];
	for (const [nodeName, nodeRuns] of Object.entries(runData)) {
		if (nodeErrors.length >= MAX_NODE_ERRORS) break;
		if (nodeContinuesOnError(nodesByName.get(nodeName))) continue;

		const failedRun = nodeRuns.find(isFailedNodeRun);
		if (!failedRun) continue;

		const message = failedRun.error
			? formatExecutionError(failedRun.error, includeUpstreamDetails)
			: failedRun.redactedError
				? formatRedactedError(failedRun.redactedError)
				: undefined;
		nodeErrors.push({
			nodeName,
			...(message ? { message } : {}),
		});
	}

	return nodeErrors;
}

/**
 * Put the refusal reason on a refused run's result, since redaction can reduce
 * the saved error to its type. A run that failed for another reason keeps
 * its own error.
 */
function withCredentialRefusal<T extends ExecutionResult>(
	outcome: { result: T },
	refusal: CredentialRefusal | undefined,
): { result: T } {
	const { result } = outcome;
	if (!refusal || result.status !== 'error') return outcome;
	const message = refusalMessage(refusal);
	return {
		result: {
			...result,
			error: message,
			nodeErrors: result.nodeErrors?.map((nodeError) =>
				nodeError.nodeName === refusal.nodeName ? { ...nodeError, message } : nodeError,
			),
		},
	};
}

function refusalMessage(refusal: CredentialRefusal) {
	return [refusal.message, refusal.description].filter(Boolean).join('. ');
}

/**
 * The project check lets an Owner or Admin use any personal credential in their
 * personal project, but redaction would hide the result of such a run. So a run
 * that needs a credential the user cannot use through their own access never
 * starts, and has no execution.
 */
async function refuseWithoutOwnAccess(
	nodes: INode[],
	userId: string,
): Promise<{ result: ExecutionResult } | undefined> {
	const refusal = await findOwnAccessCredentialRefusal(nodes, userId);
	return (
		refusal && {
			result: { executionId: '', status: 'error', error: refusalMessage(refusal) },
		}
	);
}

/** Output branches of a run that a non-main connection carried. */
function nonMainOutputs(run: ITaskData | undefined) {
	return Object.entries(run?.data ?? {}).find(([type]) => type !== NodeConnectionTypes.Main)?.[1];
}

/** Whether this is the virtual node the engine runs a tool through. */
const isToolExecutor = (nodeName: string | undefined) => nodeName === TOOL_EXECUTOR_NODE_NAME;

/** Reports the node the caller asked for in place of the virtual one. */
function renameToolExecutor(nodeName: string | undefined, subNodeTarget?: string) {
	return subNodeTarget && isToolExecutor(nodeName) ? subNodeTarget : nodeName;
}

/**
 * Folds the virtual Tool Executor's run into the node the step run targeted.
 *
 * `rewireGraph` runs a tool through a node the workflow does not contain, and
 * that node's name reaches the result in four places — the output data, the
 * executed names, the last node, and a node error. None of them can be looked
 * up or opened, because the workflow has no such node.
 *
 * The tool's own run is the better record: the Tool Executor re-serializes the
 * result as one string, while the tool keeps its items. So the executor's run
 * only stands in when the tool recorded none of its own.
 */
function foldToolExecutorRun(
	runData: IRunData | undefined,
	subNodeTarget?: string,
): IRunData | undefined {
	if (!runData || !subNodeTarget || !runData[TOOL_EXECUTOR_NODE_NAME]) return runData;

	const folded: IRunData = {};
	for (const [nodeName, nodeRuns] of Object.entries(runData)) {
		if (isToolExecutor(nodeName)) {
			folded[subNodeTarget] ??= nodeRuns;
			continue;
		}
		folded[nodeName] = nodeRuns;
	}

	return folded;
}

const RESULT_STATUS: Record<ExecutionStatus, ExecutionResult['status']> = {
	new: 'running',
	running: 'running',
	waiting: 'waiting',
	success: 'success',
	error: 'error',
	crashed: 'error',
	canceled: 'error',
	unknown: 'unknown',
};

/**
 * The execution result the agent sees.
 *
 * Takes an execution that `loadExecutionForViewer` loaded, so the data is
 * already redacted for the user.
 */
export async function extractExecutionResult(
	execution: IExecutionResponse,
	includeOutputData = true,
	nodeTypes?: INodeTypes,
	/**
	 * Sub-node a step run targeted. The engine ran it through a virtual node, so
	 * the result has to be told which node the caller actually asked for.
	 */
	subNodeTarget?: string,
): Promise<ExecutionResult> {
	const executionId = execution.id;
	const redaction = getExecutionRedaction(execution);
	const status = RESULT_STATUS[execution.status];

	// When N8N_AI_ALLOW_SENDING_PARAMETER_VALUES is disabled, only return
	// status + error — no full node output data flows to the LLM provider
	const resultData: Record<string, unknown> = {};
	// All nodes that ran — including zero-output ones, which `resultData`
	// omits. Verification uses this to tell "ran and returned nothing" apart
	// from "never reached". Node names only, so it is safe regardless of the
	// parameter-values privacy setting.
	const runData = foldToolExecutorRun(execution.data?.resultData?.runData, subNodeTarget);
	const executedNodeNames = Object.keys(runData ?? {});
	// `resultData` keeps only item JSON, so a node that outputs a file looks empty.
	const binaryOutputNodeNames: string[] = [];
	// Redacted items are empty objects. Reported as output, they would read as
	// nodes that returned nothing.
	if (includeOutputData && runData && !redaction) {
		const workflow = buildExecutionWorkflow(execution.workflowData, nodeTypes);
		await workflow?.expression.acquireIsolate();
		try {
			for (const [nodeName, nodeRuns] of Object.entries(runData)) {
				const lastRun = nodeRuns[nodeRuns.length - 1];
				// A sub-node records its run under the connection type that carried it,
				// never `main`. Only the step run's own target is read that way: every
				// other sub-node (a model, a memory) would otherwise put its whole
				// exchange into the result of every ordinary run.
				const outputs =
					lastRun?.data?.[NodeConnectionTypes.Main] ??
					(nodeName === subNodeTarget ? nonMainOutputs(lastRun) : undefined);
				if (!outputs) continue;
				if (outputs.some((items) => items?.some((item) => Object.keys(item.binary ?? {}).length))) {
					binaryOutputNodeNames.push(nodeName);
				}
				const branches = outputs.map((items) => (items ?? []).map((item) => item.json));
				const totalItems = branches.reduce((sum, items) => sum + items.length, 0);
				if (totalItems === 0) continue;
				if (branches.length === 1) {
					resultData[nodeName] = truncateNodeOutput(branches[0]);
					continue;
				}
				// Multi-output nodes (Filter, IF, Switch) keep each output separate, so
				// their items are reported per output, never as one list.
				const names = resolveOutputNames(workflow, nodeName);
				resultData[nodeName] = {
					outputs: branches.map((items, index) => ({
						index,
						...(names[index] ? { name: names[index] } : {}),
						items: truncateNodeOutput(items),
					})),
					totalItems,
				} satisfies BranchedNodeOutput;
			}
		} finally {
			await workflow?.expression.releaseIsolate();
		}
	}

	// Extract error if present
	const error = execution.data?.resultData?.error;
	const redactedError = execution.data?.resultData?.redactedError;
	// A cancel does not always record an error.
	const cancelled = execution.status === 'canceled';
	const cancelMessage = cancelled ? 'Execution was cancelled' : undefined;
	const errorMessage = error
		? formatExecutionError(error, includeOutputData)
		: redactedError
			? formatRedactedError(redactedError)
			: cancelMessage;
	const nodeErrors = extractNodeErrors(runData, includeOutputData, execution.workflowData?.nodes);

	return {
		executionId,
		status,
		data:
			Object.keys(resultData).length > 0
				? wrapResultDataEntries(truncateResultData(resultData))
				: undefined,
		executedNodeNames: executedNodeNames.length > 0 ? executedNodeNames : undefined,
		binaryOutputNodeNames: binaryOutputNodeNames.length > 0 ? binaryOutputNodeNames : undefined,
		nodeErrors: nodeErrors.length > 0 ? nodeErrors : undefined,
		lastNodeExecuted: renameToolExecutor(
			execution.data?.resultData?.lastNodeExecuted,
			subNodeTarget,
		),
		workflowVersionId: execution.workflowVersionId,
		...(redaction ? { redaction } : {}),
		error: errorMessage,
		...(cancelled ? { cancelled } : {}),
		startedAt: execution.startedAt?.toISOString(),
		finishedAt: execution.stoppedAt?.toISOString(),
	};
}

/**
 * NodeApiError.messages can hold large API response bodies; cap formatted
 * errors so a single failure doesn't blow up the agent's context window.
 */
const MAX_ERROR_CHARS = 4_000;

/**
 * `.description` and `.messages[]` carry upstream API response content, so
 * they're gated behind the AI privacy setting. `.message` stays — it's
 * sanitized (STATUS_CODE_MESSAGES) and lets the LLM recognize the failure.
 *
 * Accesses fields structurally: persisted errors lose their prototype on
 * `unflattenData`, so `instanceof Error` is false in production.
 */
export function formatExecutionError(
	error: ExecutionError,
	includeUpstreamDetails: boolean,
): string {
	const parts: string[] = [];
	if (error.message) parts.push(error.message);

	if (includeUpstreamDetails) {
		if (error.description && error.description !== error.message) {
			parts.push(error.description);
		}
		if ('messages' in error && error.messages.length > 0) {
			parts.push(`Details: ${error.messages.join(' | ')}`);
		}
	} else {
		const hasDescription = !!error.description && error.description !== error.message;
		const hasMessages = 'messages' in error && error.messages.length > 0;
		if (hasDescription || hasMessages) {
			parts.push(
				'(upstream error details suppressed by the instance AI privacy setting; ask the user to share the node error from the UI)',
			);
		}
	}

	const combined = parts.join(' — ') || 'Unknown error';
	return combined.length > MAX_ERROR_CHARS ? `${combined.slice(0, MAX_ERROR_CHARS)}…` : combined;
}

/**
 * Smart truncation for per-node execution output.
 * Prevents context window dilution when a workflow returns thousands of records.
 * Keeps items until the serialized size exceeds MAX_NODE_OUTPUT_BYTES, then
 * replaces the rest with a truncation marker so the agent knows to request
 * specific data if needed.
 */
const MAX_NODE_OUTPUT_BYTES = 5_000;

export function truncateNodeOutput(items: unknown[]): unknown[] | unknown {
	const truncated = capItemsBySerializedSize(items, MAX_NODE_OUTPUT_BYTES);
	if (truncated === items) return items;

	return {
		items: truncated,
		truncated: true,
		totalItems: items.length,
		shownItems: truncated.length,
		message: `Output truncated: showing ${truncated.length} of ${items.length} items. Use get-node-output to retrieve full data for this node.`,
	};
}

/** Returns the input array itself when it fits, so callers can detect truncation by identity. */
function capItemsBySerializedSize<T>(items: T[], maxBytes: number): T[] {
	if (JSON.stringify(items).length <= maxBytes) return items;

	const kept: T[] = [];
	let size = 2; // account for "[]"
	for (const item of items) {
		const itemStr = JSON.stringify(item);
		// +1 for comma separator, +1 margin
		if (size + itemStr.length + 2 > maxBytes) break;
		kept.push(item);
		size += itemStr.length + 1;
	}
	return kept;
}

const EXECUTE_NODE_DETAILS_SUPPRESSED =
	'(upstream error details suppressed by the instance AI privacy setting; ask the user to share the node error from the UI)';

/** What the model can do next about a redacted one-off node run. */
function describeExecuteNodeRedaction(reason: string): string {
	if (reason === 'credential_inaccessible') {
		return (
			'The node used a credential that is not owned by or shared with the user, so n8n hides the data. ' +
			'Do not run the node again with this credential. Use a credential that the user owns or that is shared with them.'
		);
	}
	return 'n8n hides the data of every run like this one, so do not run the node again to see it. Tell the user that n8n redacted the data.';
}

/**
 * The standalone execution row is deleted after the result is read, so unlike
 * workflow runs there is no get-node-output fallback for truncated or
 * suppressed output.
 */
export function redactExecuteNodeResult(
	result: ExecuteNodeResult,
	allowSendingParameterValues: boolean,
): InstanceAiExecuteNodeResult {
	if (result.status === 'redacted') {
		// The execution row is deleted after the read, so nothing is left to reveal.
		const redaction = { reason: result.reason, canReveal: false };
		const guidance = describeExecuteNodeRedaction(result.reason);
		if (result.failed) {
			return {
				status: 'error',
				error: {
					message: formatRedactedError(result.error ?? { type: '' }),
					description: guidance,
					...(result.error?.type ? { nodeErrorType: result.error.type } : {}),
				},
				redaction,
			};
		}
		return {
			status: 'success',
			output: '',
			outputSuppressed: `The node executed successfully, but n8n redacted its output for this user (${result.reason}). ${guidance}`,
			redaction,
		};
	}

	if (result.status === 'error') {
		const { message, description, nodeErrorType, refused } = result.error;
		const cappedDescription =
			description && description.length > MAX_ERROR_CHARS
				? `${description.slice(0, MAX_ERROR_CHARS)}…`
				: description;
		return {
			status: 'error',
			error: {
				message,
				// A refusal is n8n's own text, so the privacy setting does not apply to it.
				description:
					allowSendingParameterValues || refused
						? cappedDescription
						: description
							? EXECUTE_NODE_DETAILS_SUPPRESSED
							: undefined,
				nodeErrorType,
			},
		};
	}

	if (!allowSendingParameterValues) {
		return {
			status: 'success',
			output: '',
			outputSuppressed:
				'The node executed successfully, but its output items are suppressed by the instance AI privacy setting.',
		};
	}

	let totalItems = 0;
	let shownItems = 0;
	const kept = result.output.map((branch) => {
		totalItems += branch.length;
		const keptBranch = capItemsBySerializedSize(branch, MAX_NODE_OUTPUT_BYTES);
		shownItems += keptBranch.length;
		return keptBranch;
	});
	// The items come from whatever service the node called, so they carry the same
	// boundary tag the workflow-execution path puts on node output.
	const output = wrapUntrustedData(JSON.stringify(kept, null, 2), 'execution-output');
	const storedFiles = {
		...(result.files ? { files: result.files } : {}),
		...(result.skippedFiles ? { skippedFiles: result.skippedFiles } : {}),
	};
	if (shownItems === totalItems) return { status: 'success', output, ...storedFiles };

	return {
		status: 'success',
		output,
		...storedFiles,
		truncated: {
			totalItems,
			shownItems,
			message: `Output truncated: showing ${shownItems} of ${totalItems} items. Re-run with fewer input items or a narrower operation to see more.`,
		},
	};
}

/** Maximum characters for a single item returned by get-node-output. */
const MAX_ITEM_CHARS = 50_000;

/** Caps one item so a single giant JSON blob cannot flood the context. */
function capItem(item: unknown): unknown {
	const str = JSON.stringify(item);
	return str.length > MAX_ITEM_CHARS
		? { _truncatedItem: true, preview: str.slice(0, MAX_ITEM_CHARS), originalLength: str.length }
		: item;
}

/**
 * Transient Workflow over the execution's workflow so `getNodeOutputs` can
 * resolve dynamic `outputs` expressions (Switch). Same pattern as the
 * `getNodeInputs` call above. `undefined` when node types are missing or a
 * node type is not installed; outputs are then index-only.
 */
function buildExecutionWorkflow(
	workflowData: IWorkflowBase | undefined,
	nodeTypes?: INodeTypes,
): Workflow | undefined {
	if (!workflowData || !nodeTypes) return undefined;
	try {
		// The constructor fills default parameters on the passed node objects.
		// Nothing downstream reads raw parameters, so no copy is needed.
		return new Workflow({
			nodes: workflowData.nodes,
			connections: workflowData.connections,
			active: false,
			nodeTypes,
		});
	} catch {
		return undefined;
	}
}

/**
 * Output labels as the node's output pane shows them: the resolved output's
 * `displayName` (Switch rules, Success / Error), else the node type's
 * `outputNames[i]` (Filter: Kept / Discarded). An empty string means no label.
 */
function resolveOutputNames(workflow: Workflow | undefined, nodeName: string): string[] {
	const node = workflow?.getNode(nodeName);
	if (!workflow || !node) return [];
	try {
		const { description } = workflow.nodeTypes.getByNameAndVersion(node.type, node.typeVersion);
		const outputs = NodeHelpers.getNodeOutputs(workflow, node, description);
		// Filter declares one output but names two, so count both sources.
		const count = Math.max(outputs.length, description.outputNames?.length ?? 0);
		return Array.from({ length: count }, (_, i) => {
			const output = outputs[i];
			const displayName = typeof output === 'object' ? output.displayName : undefined;
			return displayName ?? description.outputNames?.[i] ?? '';
		});
	} catch {
		return [];
	}
}

/**
 * Extract paginated raw output for a specific node from an execution.
 * Each item is capped at MAX_ITEM_CHARS to prevent a single giant JSON blob from flooding context.
 */
export async function extractNodeOutput(
	execution: IExecutionResponse,
	nodeName: string,
	options?: { startIndex?: number; maxItems?: number; storeFile?: InstanceAiStoreWorkflowFile },
	nodeTypes?: INodeTypes,
): Promise<NodeOutputResult> {
	const executionId = execution.id;
	const runData = execution.data?.resultData?.runData;
	if (!runData?.[nodeName]) {
		throw new Error(`Node "${nodeName}" not found in execution ${executionId}`);
	}

	// Redacted items are empty objects, so there is nothing to page through.
	const redaction = getExecutionRedaction(execution);
	if (redaction) {
		return {
			nodeName,
			outputs: [],
			totalItems: 0,
			returned: { from: 0, to: 0 },
			redaction,
		};
	}

	const nodeRuns = runData[nodeName];
	const lastRun = nodeRuns[nodeRuns.length - 1];

	const startIndex = options?.startIndex ?? 0;
	const maxItems = Math.min(options?.maxItems ?? 10, 50);
	const workflow = buildExecutionWorkflow(execution.workflowData, nodeTypes);
	await workflow?.expression.acquireIsolate();
	let names: string[];
	try {
		names = resolveOutputNames(workflow, nodeName);
	} finally {
		await workflow?.expression.releaseIsolate();
	}

	// A sub-node (a model, a memory, a tool) records its run under the connection
	// type that carried it, never `main`, and it records one run for each call
	// its owner made. A step run on one is refused and the caller is sent here to
	// read those calls, so all of them are read. A node in the main graph keeps
	// to its last run: one run for each iteration of a loop is the common case
	// there, and merging them would change what every caller already gets.
	//
	// The test is a non-main output on *some* run, not the absence of a main one
	// on the last. A failed run carries no data at all — `createTaskData` sets
	// none and only a rewired tool has it filled on the error path — so "no main
	// output" also describes a node that failed on the last iteration of a loop.
	// Reading every run of it would answer a question about the failed run with
	// the output of earlier ones. A sub-node that failed on its last call is the
	// mirror case: the calls that did return are the answer, and they are only
	// reachable by looking past the last run.
	const readsEveryRun = nodeRuns.some((run) => nonMainOutputs(run) !== undefined);
	const runsRead = readsEveryRun ? nodeRuns : [lastRun];
	const outputsPerRun = runsRead.map(
		(run) => run?.data?.[NodeConnectionTypes.Main] ?? nonMainOutputs(run) ?? [],
	);
	const outputCount = Math.max(0, ...outputsPerRun.map((runOutputs) => runOutputs.length));

	// One page over the items of all outputs (first output first), reported per
	// output so a Filter's Kept and Discarded items never read as one list.
	// Only the requested slice is materialized — avoids OOM on huge result sets.
	// A label names the call when several were read, so two items that differ
	// only by call are still told apart.
	let index = 0;
	let returnedCount = 0;
	const outputs: NodeOutputBranch[] = [];
	// The model sees only the JSON of an item, so the result counts the files apart.
	// No grant: the reader can differ from the user who started the run. The store
	// accepts a file of the reader's own chat, or a binary of the run's workflow.
	const filesContext = executionFilesContext(execution);
	const returnedItemsWithFiles: ItemWithFiles[] = [];
	for (let outputIndex = 0; outputIndex < outputCount; outputIndex++) {
		const collected: unknown[] = [];
		let itemsOnOutput = 0;

		outputsPerRun.forEach((runOutputs, runIndex) => {
			for (const item of runOutputs[outputIndex] ?? []) {
				if (index >= startIndex && returnedCount < maxItems) {
					const call = runsRead.length > 1 ? `[call ${runIndex + 1}]` : '';
					collected.push(
						wrapUntrustedData(
							JSON.stringify(capItem(item.json), null, 2),
							'execution-output',
							`node:${nodeName}${call}[${outputIndex}][${itemsOnOutput}]`,
						),
					);
					if (item.binary || filesContext.combinedBinaryMode) returnedItemsWithFiles.push(item);
					returnedCount++;
				}
				index++;
				itemsOnOutput++;
			}
		});

		outputs.push({
			index: outputIndex,
			...(names[outputIndex] ? { name: names[outputIndex] } : {}),
			totalItems: itemsOnOutput,
			items: collected,
		});
	}

	const binaryFileCount = countItemFiles(returnedItemsWithFiles, filesContext.combinedBinaryMode);
	const storedFiles =
		options?.storeFile && binaryFileCount > 0
			? await storeItemFiles(
					returnedItemsWithFiles,
					options.storeFile,
					`one call stores at most ${MAX_RUN_OUTPUT_FILES} files; ask for fewer items with startIndex and maxItems to store the files of later items`,
					// The model sees only the JSON of an item, so a file that the run passed on is listed too.
					{ ...filesContext, listPassedOn: true },
				)
			: {};

	return {
		nodeName,
		outputs,
		totalItems: index,
		returned: { from: startIndex, to: startIndex + returnedCount },
		...(nodeRuns.length > 1 ? { totalRuns: nodeRuns.length } : {}),
		...(binaryFileCount > 0 ? { binaryFileCount } : {}),
		...storedFiles,
	};
}

/** Trigger node types we know how to make runnable, preferred over any other. */
const KNOWN_TRIGGER_TYPES = new Set([
	CHAT_TRIGGER_NODE_TYPE,
	FORM_TRIGGER_NODE_TYPE,
	WEBHOOK_NODE_TYPE,
	SCHEDULE_TRIGGER_NODE_TYPE,
]);

/**
 * Find the trigger node to start from: known types first, then the canonical
 * n8n-workflow detection — the same detection the instance-ai simulation planner
 * uses, so a trigger the planner simulates (e.g. suffix-less
 * cron/emailReadImap) is always found here too.
 *
 * Among equally-eligible triggers, enabled ones win and then node order decides,
 * so the pick stays predictable for the caller (a multi-trigger workflow should
 * name its trigger explicitly rather than rely on this). Filtering out disabled
 * triggers is what makes "disable the other trigger" a working way to choose a
 * branch; without it, a disabled trigger was still selected and its branch ran.
 */
function findTriggerNode(nodes: INode[]): INode | undefined {
	const byPreference = [
		(n: INode) => KNOWN_TRIGGER_TYPES.has(n.type),
		(n: INode) => isTriggerNodeType(n.type),
	];

	for (const isEligible of byPreference) {
		const enabled = nodes.find((n) => isEligible(n) && !n.disabled);
		if (enabled) return enabled;
	}

	// Every trigger is disabled — still start from one rather than silently
	// degrading to a manual whole-workflow run.
	for (const isEligible of byPreference) {
		const anyTrigger = nodes.find((n) => isEligible(n));
		if (anyTrigger) return anyTrigger;
	}

	return undefined;
}

/**
 * Resolve the caller-requested trigger. Unlike auto-detection this must never
 * fall through to a different node: silently running another branch is how a
 * typo turns into "the agent ran the wrong flow".
 */
function resolveRequestedTriggerNode(nodes: INode[], triggerNodeName: string): INode {
	const requested = nodes.find((n) => n.name === triggerNodeName);
	if (requested && isTriggerNodeType(requested.type)) return requested;

	const available = nodes.filter((n) => isTriggerNodeType(n.type)).map((n) => `"${n.name}"`);
	const reason = requested
		? `"${triggerNodeName}" is not a trigger node`
		: `Trigger node "${triggerNodeName}" not found in the workflow`;
	throw new UserError(
		`${reason}. ${
			available.length > 0
				? `Available trigger nodes: ${available.join(', ')}.`
				: 'This workflow has no trigger nodes.'
		}`,
	);
}

/** Copy of `connections` minus every listed source→target edge (any type). */
function omitWorkflowConnections(
	connections: IConnections,
	omit: Array<{ source: string; target: string }>,
): IConnections {
	const omitted = new Set(omit.map((edge) => `${edge.source}→${edge.target}`));
	const result: IConnections = {};
	for (const [source, byType] of Object.entries(connections)) {
		const nextByType: IConnections[string] = {};
		for (const [type, groups] of Object.entries(byType)) {
			nextByType[type] = (groups ?? []).map((group) =>
				group ? group.filter((connection) => !omitted.has(`${source}→${connection.node}`)) : group,
			);
		}
		result[source] = nextByType;
	}
	return result;
}

/** Get the execution mode based on the trigger node type. */
function getExecutionModeForTrigger(node: INode): WorkflowExecuteMode {
	switch (node.type) {
		case WEBHOOK_NODE_TYPE:
			return 'webhook';
		case CHAT_TRIGGER_NODE_TYPE:
			return 'chat';
		case FORM_TRIGGER_NODE_TYPE:
		case SCHEDULE_TRIGGER_NODE_TYPE:
			return 'trigger';
		default:
			return 'manual';
	}
}

/** Extract structured debug info from a completed execution. */
export async function extractExecutionDebugInfo(
	execution: IExecutionResponse,
	includeOutputData = true,
	nodeTypes?: INodeTypes,
): Promise<ExecutionDebugInfo> {
	const baseResult = await extractExecutionResult(execution, includeOutputData, nodeTypes);

	const runData = execution.data?.resultData?.runData;
	const nodeTrace: ExecutionDebugInfo['nodeTrace'] = [];
	let failedNode: ExecutionDebugInfo['failedNode'];
	let failedItemIndex: number | undefined;
	let failedRunIndex: number | undefined;

	if (runData) {
		const workflowNodes = execution.workflowData?.nodes ?? [];
		const nodeTypeMap = new Map(workflowNodes.map((n) => [n.name, n.type]));

		for (const [nodeName, nodeRuns] of Object.entries(runData)) {
			const lastRun = nodeRuns[nodeRuns.length - 1];
			if (!lastRun) continue;

			const nodeType = nodeTypeMap.get(nodeName) ?? 'unknown';

			nodeTrace.push({
				name: nodeName,
				type: nodeType,
				status: isFailedNodeRun(lastRun) ? 'error' : 'success',
				startedAt:
					lastRun.startTime !== undefined ? new Date(lastRun.startTime).toISOString() : undefined,
				finishedAt:
					lastRun.startTime !== undefined && lastRun.executionTime !== undefined
						? new Date(lastRun.startTime + lastRun.executionTime).toISOString()
						: undefined,
			});

			// Redaction keeps only the error type, and the input items are cleared.
			if (lastRun.redactedError !== undefined && !failedNode) {
				failedNode = {
					name: nodeName,
					type: nodeType,
					error: formatRedactedError(lastRun.redactedError),
				};
			}

			// Capture the first failed node with its error and input data
			if (lastRun.error !== undefined && !failedNode) {
				const errorContext = (lastRun.error as { context?: Record<string, unknown> }).context;
				failedItemIndex =
					typeof errorContext?.itemIndex === 'number' ? errorContext.itemIndex : undefined;
				failedRunIndex =
					typeof errorContext?.runIndex === 'number' ? errorContext.runIndex : nodeRuns.length - 1;

				failedNode = {
					name: nodeName,
					type: nodeType,
					error: formatExecutionError(lastRun.error, includeOutputData),
					inputData: includeOutputData
						? (() => {
								const inputItems = lastRun.data?.main
									?.flat()
									.filter(
										(item): item is NonNullable<typeof item> => item !== null && item !== undefined,
									)
									.map((item) => item.json);
								if (inputItems && inputItems.length > 0) {
									const raw = inputItems[0] as Record<string, unknown>;
									return wrapUntrustedData(
										JSON.stringify(raw, null, 2),
										'execution-output',
										`failed-node-input:${nodeName}`,
									);
								}
								return undefined;
							})()
						: undefined,
				};
			}
		}
	}

	// Attach resolved-parameter view for the failed node so the agent sees both the
	// raw expression and what it resolved to (or which expression threw).
	if (failedNode && includeOutputData && nodeTypes && !baseResult.redaction) {
		try {
			const {
				nodeName: _omitName,
				suppressed: _omitSuppressed,
				...bundle
			} = await extractResolvedNodeParameters(nodeTypes, execution, failedNode.name, {
				itemIndex: failedItemIndex,
				runIndex: failedRunIndex,
			});
			failedNode.resolvedParameters = bundle;
		} catch {
			// debug must always succeed — silently skip the resolved-params view.
		}
	}

	return {
		...baseResult,
		failedNode,
		nodeTrace,
	};
}

/**
 * Groups are authoritative on save: persist the emitted groups, or [] to clear when the
 * agent removed every `.group(...)`. `undefined` would leave the NOT-NULL column stale.
 */
function sdkNodeGroupsToRuntime(
	nodeGroups: WorkflowJSON['nodeGroups'],
): NonNullable<WorkflowJSON['nodeGroups']> {
	return nodeGroups ?? [];
}

/**
 * Read the owning project off a listed workflow. `getMany` populates
 * `homeProject` via `addOwnedByAndSharedWith` when the default select is used, but
 * it is absent from the `WorkflowEntity` type, so read it defensively — a row
 * without it simply carries no attribution.
 */
function readHomeProject(workflow: object): { id: string; name: string } | undefined {
	const home = Reflect.get(workflow, 'homeProject');
	if (typeof home !== 'object' || home === null) return undefined;

	const id = Reflect.get(home, 'id');
	const name = Reflect.get(home, 'name');
	if (typeof id !== 'string' || typeof name !== 'string') return undefined;

	return { id, name };
}

/** Read the joined parent folder off a listed row. Unlike `homeProject`,
 *  `parentFolder` is declared on `WorkflowEntity`, so no `Reflect.get` is
 *  needed; `?? undefined` covers both a root-level workflow (`null`) and a
 *  custom select that omitted the relation (`undefined`). */
function readParentFolder(workflow: WorkflowEntity): { id: string; name: string } | undefined {
	const parent = workflow.parentFolder ?? undefined;
	return parent ? { id: parent.id, name: parent.name } : undefined;
}

/** Execution ids per deletion query. The query binds one parameter per id
 *  and SQLite allows 999 of them, so the ids are deleted in chunks. */
const EXECUTION_DELETE_CHUNK_SIZE = 500;

/** Folder ids per path query. `getFolderPathsToRoot` binds one parameter per id
 *  and SQLite allows 999 of them, so the ids are read in chunks. */
const FOLDER_PATH_CHUNK_SIZE = 500;

/** One recursive CTE per chunk of the page's distinct folder ids; none when no
 *  row is foldered. */
async function readFolderPaths(
	folderRepository: FolderRepository,
	folderIds: string[],
): Promise<Map<string, string>> {
	const distinct = [...new Set(folderIds)];
	if (distinct.length === 0) return new Map();

	const paths = new Map<string, string>();
	for (let start = 0; start < distinct.length; start += FOLDER_PATH_CHUNK_SIZE) {
		const segments = await folderRepository.getFolderPathsToRoot(
			distinct.slice(start, start + FOLDER_PATH_CHUNK_SIZE),
		);
		for (const [id, names] of segments) paths.set(id, names.join('/'));
	}
	return paths;
}

function hasCredentialId(value: unknown): boolean {
	if (typeof value !== 'object' || value === null) return false;
	if (Reflect.get(value, 'id') === null && Reflect.get(value, '__aiGatewayManaged') === true) {
		return true;
	}
	const id = Reflect.get(value, 'id');
	return typeof id === 'string' && id.trim() !== '';
}

/**
 * Convert the n8n credits managed tag, when written as a credential id, to the
 * runtime sentinel. Build-time resolve already does this; normalizing at save
 * also covers direct saves (e.g. workflows update) so the tag never persists as
 * a real id the runtime would fail to resolve.
 */
function normalizeManagedCredentialForSave(value: unknown): unknown {
	if (typeof value !== 'object' || value === null) return value;
	if (Reflect.get(value, 'id') !== AI_GATEWAY_MANAGED_TAG) return value;
	const name = Reflect.get(value, 'name');
	return {
		id: null,
		name: typeof name === 'string' && name !== '' ? name : 'Gateway credits',
		__aiGatewayManaged: true,
	};
}

function sanitizeCredentialReferencesForSave(nodes: WorkflowJSON['nodes']): WorkflowJSON['nodes'] {
	return nodes.map((node) => {
		if (!node.credentials) return node;

		let changed = false;
		const credentials = Object.entries(node.credentials).reduce<
			NonNullable<typeof node.credentials>
		>((acc, [type, rawValue]) => {
			const value = normalizeManagedCredentialForSave(rawValue);
			if (value !== rawValue) changed = true;
			if (hasCredentialId(value)) {
				acc[type] = value as NonNullable<typeof node.credentials>[string];
			} else {
				changed = true;
			}
			return acc;
		}, {});

		if (!changed) return node;

		const sanitized = { ...node };
		if (Object.keys(credentials).length > 0) {
			sanitized.credentials = credentials;
		} else {
			delete sanitized.credentials;
		}
		return sanitized;
	});
}

function toWorkflowDetail(
	workflow: WorkflowEntity,
	options?: { redactParameters?: boolean },
): WorkflowDetail {
	const redact = options?.redactParameters ?? false;
	return {
		id: workflow.id,
		name: workflow.name,
		versionId: workflow.versionId,
		activeVersionId: workflow.activeVersionId ?? null,
		isArchived: workflow.isArchived,
		createdAt: workflow.createdAt.toISOString(),
		updatedAt: workflow.updatedAt.toISOString(),
		nodes: (workflow.nodes ?? []).map(
			(n): WorkflowNode => ({
				name: n.name,
				type: n.type,
				typeVersion: n.typeVersion,
				parameters: redact ? undefined : n.parameters,
				position: n.position,
				webhookId: n.webhookId,
			}),
		),
		connections: workflow.connections,
		settings: workflow.settings as Record<string, unknown> | undefined,
	};
}

/** Whether a run that started at `startedAt` started before `otherStartedAt`. */
function isOlderRun(startedAt: Date, otherStartedAt: Date | null | undefined): boolean {
	return otherStartedAt ? startedAt.getTime() < otherStartedAt.getTime() : false;
}

async function toWorkflowDetailWithChecksum(
	workflow: WorkflowEntity,
	options?: { redactParameters?: boolean },
): Promise<WorkflowDetail> {
	const detail = toWorkflowDetail(workflow, options);
	detail.checksum = await calculateWorkflowChecksum(workflow);
	return detail;
}
