import type { InputRequiredResult, McpServer } from '@modelcontextprotocol/server';
import {
	GATEWAY_CREDITS_ADOPTION_NUDGES_FLAG, // Experiment cleanup (171_gateway_credits_adoption_nudges)
	getMcpClientBrand,
	getMcpClientType,
	MIGRATION_REPORT_TARGET_VERSION,
} from '@n8n/api-types';
import { getN8nVersion, LicenseState, Logger, ModuleRegistry } from '@n8n/backend-common';
import {
	EventService,
	UrlService,
	RoleService,
	FolderFinderService,
	InstanceWriteAccessService,
	ExecutionRedactionServiceProxy,
	WorkflowPublishedDataService,
	AiPreferenceService,
	CredentialsFinderService,
	NodeTypesProxy,
	PostHogClient,
	TelemetryProxy,
	holdTelemetryEvents,
	loginOf,
} from '@n8n/backend-services';
import { MCP_UNKNOWN_CLIENT_NAME, type McpToolCallEnd } from '@n8n/backend-services/observability';
import { ExecutionsConfig, GlobalConfig, WorkflowsConfig } from '@n8n/config';
import { type OperationContext, ProjectRepository, SharedWorkflowRepository, User } from '@n8n/db';
import { Container, Service } from '@n8n/di';
import {
	mcpAppToolMeta,
	registerWorkflowFormApp,
	registerWorkflowPreviewApp,
	WORKFLOW_PREVIEW_APP_URI,
	type McpAppTelemetryConfig,
} from '@n8n/mcp-apps/server';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { isRecord } from '@n8n/utils/is-record';
import { lazyImport } from '@n8n/utils/lazy-import';
import { createDeferredPromise, type IDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { InstanceSettings } from 'n8n-core';
import {
	ManualExecutionCancelledError,
	type FeatureFlags,
	type INode,
	type IRun,
	type ITelemetryTrackProperties,
} from 'n8n-workflow';

import { ActiveExecutions } from '@/active-executions';
import { CollaborationService } from '@/collaboration/collaboration.service';
import { CredentialsService } from '@/credentials/credentials.service';
import { ExecutionListService } from '@/executions/execution-list.service';

import { ExecutionService } from '@/executions/execution.service';
import { DataTableProxyService } from '@n8n/backend-module-data-table';
import { SkillsGate } from '@/modules/skills';
import { NodeCatalogService } from '@/node-catalog';
import { registerMcpServiceResponseHandler } from '@/scaling/mcp-service-response-handler';
import { AiGatewayService } from '@/services/ai-gateway.service';
import { FolderService } from '@/services/folder.service';
import { NodeResourceExplorerService } from '@/services/node-resource-explorer.service';
import { ProjectService } from '@/services/project.service.ee';

import { TagService } from '@/services/tag.service';
import { WorkflowRunner } from '@/workflow-runner';
import { ErrorWorkflowValidationService } from '@/workflows/error-workflow-validation.service';
import { WorkflowCreationService } from '@/workflows/workflow-creation.service';
import { WorkflowFinderService } from '@/workflows/workflow-finder.service';
import { WorkflowHistoryService } from '@/workflows/workflow-history/workflow-history.service';
import { WorkflowPublicationStatusService } from '@/workflows/publication/workflow-publication-status.service';

import { WorkflowService } from '@/workflows/workflow.service';

import { McpPostSaveMetricsService } from './mcp-post-save-metrics.service';
import type { ToolCallTracing } from './mcp-request-trace';
import { reasonOfError, reasonOfErrorResult, type ToolErrorReason } from './mcp-tool-error-reason';
import { McpConfig } from './mcp.config';
import {
	INSTALL_COMMUNITY_NODE_TOOL,
	MCP_INSTANCE_READ_ONLY_ERROR_MESSAGE,
	MCP_CREATE_AGENT_TOOL_NAME,
	MCP_CREATE_CUSTOM_MCP_SERVER_TOOL_NAME,
	MCP_EMPTY_PREFERENCES_NOTE_FLAG,
	MCP_GET_MIGRATION_REPORT_TOOL_NAME,
	MCP_GET_USER_PREFERENCES_TOOL_NAME,
	MCP_MINIFIED_INSTRUCTIONS_FLAG,
	MCP_PREVIEW_RENDER_REQUESTED_EVENT,
	MCP_SKILLS_EXTENSION_FLAG,
	MCP_TEST_CREDENTIAL_TOOL_NAME,
	MCP_WORKFLOW_PREVIEW_FLAG,
	USER_CALLED_MCP_TOOL_EVENT,
} from './mcp.constants';
import { FOLDER_FEATURE_TOOLS, getAllowedToolNames, TOOLS_BY_SCOPE } from './mcp-scopes';
import {
	areAgentToolsAvailable,
	areCustomMcpServerToolsAvailable,
	areMcpPreferencesAvailable,
	canReadMigrationReport,
	isCommunityNodeInstallAvailable,
} from './mcp-tool-availability';
import type {
	McpAuthContext,
	McpClientInfo,
	RegisterResourceFn,
	RegisterToolFn,
	ToolDefinition,
	ToolHandlerResult,
	ToolShape,
} from './mcp.types';
import { shapeToStandardSchema } from './tool-schema.util';
import { createCreateFolderTool } from './tools/create-folder.tool';
import {
	createAddDataTableColumnTool,
	createAddDataTableRowsTool,
	createCreateDataTableTool,
	createDeleteDataTableColumnTool,
	createGetDataTableRowsTool,
	createRenameDataTableColumnTool,
	createRenameDataTableTool,
	createSearchDataTablesTool,
} from './tools/data-table';
import { createExecuteWorkflowTool, executeWorkflow } from './tools/execute-workflow.tool';
import { McpExecutionTimeoutError } from './mcp.errors';
import { getRunErrorForViewer, waitForExecutionResult } from './tools/execution-utils';
import {
	createOpenWorkflowFormTool,
	createSubmitWorkflowFormTool,
	OPEN_WORKFLOW_FORM_TOOL_NAME,
	SUBMIT_WORKFLOW_FORM_TOOL_NAME,
	WORKFLOW_FORM_REPLY_TIMEOUT_MS,
	workflowFormFor,
	type TrackFormToolCall,
	type WorkflowForm,
} from './tools/workflow-form.tool';
import { createHttpPolicyReader } from './tools/credential-utils';
import { getMcpWorkflow } from './tools/workflow-validation.utils';
import { createGetExecutionTool } from './tools/get-execution.tool';
import {
	createGetInstanceContextTool,
	GET_INSTANCE_CONTEXT_TOOL_NAME,
	instanceContextText,
	INSTANCE_CONTEXT_RESOURCE_DESCRIPTION,
	INSTANCE_CONTEXT_RESOURCE_URI,
	readInstanceContext,
} from './tools/get-instance-context.tool';
import { createGetDependenciesTool } from './tools/get-dependencies.tool';
import { createGetNodeUsageTool } from './tools/get-node-usage.tool';
import { McpPreferencesNoteService } from './mcp-preferences-note.service';
import { createGetUserPreferencesTool } from './tools/get-user-preferences.tool';
import { createWorkflowDetailsTool } from './tools/get-workflow-details.tool';
import { createGetWorkflowHistoryTool } from './tools/get-workflow-history.tool';
import { createGetWorkflowVersionTool } from './tools/get-workflow-version.tool';
import { createGetWorkflowVersionsDiffTool } from './tools/get-workflow-versions-diff.tool';
import type { ReadWorkflowMigrationFindings } from './tools/migration-report/migration-report.utils';
import {
	createExpandInstanceActivityTool,
	createGetInstanceActivityTool,
} from './tools/instance-activity.tool';
import { createListCredentialsTool } from './tools/list-credentials.tool';
import { createTestCredentialTool } from './tools/test-credential.tool';
import { createUpdateCredentialDescriptionTool } from './tools/update-credential-description.tool';
import { createListN8nGatewayServicesTool } from './tools/list-n8n-gateway-services.tool';
import { createListTagsTool } from './tools/list-tags.tool';
import { createMoveWorkflowsToFolderTool } from './tools/move-workflows-to-folder.tool';
import { createPrepareTestPinDataTool } from './tools/prepare-workflow-pin-data.tool';
import { createPublishWorkflowTool } from './tools/publish-workflow.tool';
import { createSaveUserPreferenceTool } from './tools/save-user-preference.tool';
import { createSearchExecutionsTool } from './tools/search-executions.tool';
import { createSearchFoldersTool } from './tools/search-folders.tool';
import { createSearchProjectsTool } from './tools/search-projects.tool';
import { createSearchWorkflowsTool } from './tools/search-workflows.tool';
import { createTestWorkflowTool } from './tools/test-workflow.tool';
import { createUndoUserPreferenceTool } from './tools/undo-user-preference.tool';
import { createUnpublishWorkflowTool } from './tools/unpublish-workflow.tool';
import { createUpdateFolderTool } from './tools/update-folder.tool';
import { createUpdateUserPreferenceTool } from './tools/update-user-preference.tool';
import {
	MAX_WORKFLOW_CODE_LENGTH,
	MCP_CREATE_WORKFLOW_FROM_CODE_TOOL,
} from './tools/workflow-builder/constants';
import { createCreateWorkflowFromCodeTool } from './tools/workflow-builder/create-workflow-from-code.tool';
import { createArchiveWorkflowTool } from './tools/workflow-builder/delete-workflow.tool';
import { createExploreNodeResourcesTool } from './tools/workflow-builder/explore-node-resources.tool';
import { createGetWorkflowBestPracticesTool } from './tools/workflow-builder/get-workflow-best-practices.tool';
import { createGetWorkflowNodeTypesTool } from './tools/workflow-builder/get-workflow-node-types.tool';
import { createGetWorkflowSdkReferenceTool } from './tools/workflow-builder/get-workflow-sdk-reference.tool';
import { getMcpInstructions } from './tools/workflow-builder/mcp-instructions';
import { createRestoreWorkflowVersionTool } from './tools/workflow-builder/restore-workflow-version.tool';
import { getSdkReferenceContent } from './tools/workflow-builder/sdk-reference-content';
import { createSearchWorkflowNodesTool } from './tools/workflow-builder/search-workflow-nodes.tool';
import { createUpdateWorkflowTool } from './tools/workflow-builder/update-workflow.tool';
import { createValidateNodeTool } from './tools/workflow-builder/validate-node.tool';
import { createValidateWorkflowCodeTool } from './tools/workflow-builder/validate-workflow-code.tool';

/**
 * Pending MCP execution response, used for queue mode support.
 */
interface PendingMcpResponse {
	executionId: string;
	promise: IDeferredPromise<IRun | undefined>;
	createdAt: Date;
}

/** User experience gates and the instance context gate. */
export type McpFeatureFlags = {
	/** Enables context tools, the context resource, and the context instructions. */
	instanceContextEnabled: boolean;
	skillsExtensionEnabled?: boolean;
	preferencesNoteVariant?: string;
	minifiedInstructionsVariant?: string;
	modelSelectionGuideEnabled?: boolean; // Experiment cleanup (171_gateway_credits_adoption_nudges)
};

type McpAppTelemetryResolution = {
	telemetry: McpAppTelemetryConfig;
	instanceOrigin?: string;
};

// The SDK echoes the caller's tool name. Only send names from the n8n catalog.
const KNOWN_TOOL_NAMES = new Set(Object.values(TOOLS_BY_SCOPE).flat());

/** Mirrors the SDK's `isInputRequiredResult` without a value import of the SDK at boot. */
function isInputRequired(result: ToolHandlerResult | undefined): result is InputRequiredResult {
	return result !== undefined && 'resultType' in result && result.resultType === 'input_required';
}

/**
 * There is no standard failure contract across MCP tools: most set MCP's
 * `isError` flag, but several catch their own errors and return a normal
 * result marked only in the structured output, via `status: 'error'`
 * (`execute_workflow`, `test_workflow`) or just an `error` message string
 * (`publish_workflow`, `unpublish_workflow`, `get_execution`). A string
 * `structuredContent.error` is set by every handled-failure shape and never
 * on success, so it doubles as failure marker and message source, with the
 * first text content item as fallback.
 */
function getToolCallOutcome(result: ToolHandlerResult | undefined): {
	status: 'success' | 'error';
	errorMessage?: string;
} {
	if (!result) return { status: 'success' };
	// A multi-round-trip handler asked the client for input; the write it reports on, if any,
	// has already been recorded by the handler itself.
	if (isInputRequired(result)) return { status: 'success' };

	// v2 types structuredContent as an arbitrary JSON value; narrow to an
	// object before reading the failure markers off it.
	const structured =
		typeof result.structuredContent === 'object' && result.structuredContent !== null
			? (result.structuredContent as Record<string, unknown>)
			: undefined;
	const errorMessage = typeof structured?.error === 'string' ? structured.error : undefined;
	if (result.isError !== true && structured?.status !== 'error' && errorMessage === undefined) {
		return { status: 'success' };
	}

	if (errorMessage !== undefined) return { status: 'error', errorMessage };

	for (const item of result.content ?? []) {
		if (item.type === 'text') return { status: 'error', errorMessage: item.text };
	}

	return { status: 'error' };
}

/** The kind of every tool of this server. The tools of a custom server have the kind of their target. */
const BUILT_IN_TOOL_KIND = 'built_in';

/** The `error_reason` that a tool put into the results of its own telemetry event. */
function reportedReasonOf(events: ITelemetryTrackProperties[]): unknown {
	const results = events.at(-1)?.results;
	return isRecord(results) ? results.error_reason : undefined;
}

/** The SDK refuses these arguments before the tool runs, so the tool wrapper never sees the call. */
function recordInvalidInput(
	toolName: string,
	toolArguments: unknown,
	message: string,
	tracing: ToolCallTracing | undefined,
) {
	tracing?.requestTrace
		.startToolCall({
			toolName,
			toolKind: BUILT_IN_TOOL_KIND,
			toolArguments,
			startedAt: new Date(),
		})
		.end({
			status: 'error',
			errorReason: 'invalid_input',
			clientName: tracing.clientName,
			durationMs: 0,
			result: { isError: true, content: [{ type: 'text', text: message }] },
		});
}

/**
 * Reads a `workflowId` off a tool's arguments or its structured output. Most
 * tools take the workflow they act on as an argument, but the ones that create
 * a workflow only report it back (`create_workflow_from_code`), so both sides
 * are checked.
 */
function getWorkflowId(source: unknown): string | undefined {
	if (!source || typeof source !== 'object' || !('workflowId' in source)) return undefined;
	const workflowId = source.workflowId;
	return typeof workflowId === 'string' ? workflowId : undefined;
}

@Service()
export class McpService {
	/**
	 * Map of execution ID to pending response promise.
	 * Used in queue mode to wait for worker responses.
	 */
	private readonly pendingResponses = new Map<string, PendingMcpResponse>();

	constructor(
		private readonly logger: Logger,
		private readonly executionsConfig: ExecutionsConfig,
		private readonly instanceSettings: InstanceSettings,
		private readonly workflowFinderService: WorkflowFinderService,
		private readonly workflowService: WorkflowService,
		private readonly urlService: UrlService,
		private readonly credentialsService: CredentialsService,
		private readonly credentialsFinderService: CredentialsFinderService,
		private readonly activeExecutions: ActiveExecutions,
		private readonly globalConfig: GlobalConfig,
		private readonly telemetry: TelemetryProxy,
		private readonly workflowRunner: WorkflowRunner,
		private readonly roleService: RoleService,
		private readonly projectService: ProjectService,
		private readonly nodeCatalogService: NodeCatalogService,
		private readonly workflowCreationService: WorkflowCreationService,
		private readonly nodeTypes: NodeTypesProxy,
		private readonly projectRepository: ProjectRepository,
		private readonly folderFinderService: FolderFinderService,
		private readonly sharedWorkflowRepository: SharedWorkflowRepository,
		private readonly executionService: ExecutionService,
		private readonly executionListService: ExecutionListService,
		private readonly dataTableProxyService: DataTableProxyService,
		private readonly collaborationService: CollaborationService,
		private readonly nodeResourceExplorerService: NodeResourceExplorerService,
		private readonly tagService: TagService,
		private readonly licenseState: LicenseState,
		private readonly postHogClient: PostHogClient,
		private readonly workflowHistoryService: WorkflowHistoryService,
		private readonly workflowsConfig: WorkflowsConfig,
		private readonly workflowPublishedDataService: WorkflowPublishedDataService,
		private readonly errorWorkflowValidationService: ErrorWorkflowValidationService,
		private readonly aiGatewayService: AiGatewayService,
		private readonly postSaveMetrics: McpPostSaveMetricsService,
		private readonly moduleRegistry: ModuleRegistry,
		private readonly eventService: EventService,
		private readonly folderService: FolderService,
		private readonly aiPreferenceService: AiPreferenceService,
		private readonly mcpConfig: McpConfig,
		private readonly executionRedactionServiceProxy: ExecutionRedactionServiceProxy,
		private readonly instanceWriteAccess: InstanceWriteAccessService,
		private readonly preferencesNoteService: McpPreferencesNoteService,
		private readonly workflowPublicationStatusService: WorkflowPublicationStatusService,
	) {}

	// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
	recordDiscoveryConnection(
		userId: string,
		clientName?: string,
		caller?: McpAuthContext['caller'],
	) {
		this.eventService.emit('experiment-mcp-client-connected', { userId, clientName, caller });
	}
	// EOF Experiment cleanup

	/** Resolves user experience flags. */
	async resolveFeatureFlags(user: User): Promise<McpFeatureFlags> {
		const flags = await this.postHogClient.getFeatureFlags(user).catch((): FeatureFlags => ({}));
		const preferencesNoteFlag = flags[MCP_EMPTY_PREFERENCES_NOTE_FLAG];
		const minifiedInstructionsFlag = flags[MCP_MINIFIED_INSTRUCTIONS_FLAG];

		return {
			instanceContextEnabled: true,
			skillsExtensionEnabled: flags[MCP_SKILLS_EXTENSION_FLAG] === true,
			preferencesNoteVariant:
				typeof preferencesNoteFlag === 'string' ? preferencesNoteFlag : 'unassigned',
			minifiedInstructionsVariant:
				typeof minifiedInstructionsFlag === 'string' ? minifiedInstructionsFlag : 'unassigned',
			// Experiment cleanup (171_gateway_credits_adoption_nudges)
			...(flags[GATEWAY_CREDITS_ADOPTION_NUDGES_FLAG] === 'variant'
				? { modelSelectionGuideEnabled: true }
				: {}),
			// EOF Experiment cleanup
		};
	}

	/**
	 * Builds the instance-level telemetry config injected into MCP app UIs.
	 * Mirrors the front-end telemetry settings: RudderStack data plane and source
	 * config requests go through the instance telemetry proxy.
	 */
	private buildMcpAppTelemetryConfig(): McpAppTelemetryResolution {
		const { enabled, frontendConfig } = this.globalConfig.diagnostics;
		const disabledTelemetry: McpAppTelemetryConfig = {
			enabled: false,
			writeKey: '',
			dataPlaneUrl: '',
			configUrl: '',
			instanceId: this.instanceSettings.instanceId,
			versionCli: getN8nVersion(),
		};

		if (!enabled) return { telemetry: disabledTelemetry };

		const instanceBaseUrl = this.urlService.getInstanceBaseUrl();
		const restEndpoint = this.globalConfig.endpoints.rest;
		const [writeKey] = frontendConfig.split(';');

		const telemetry: McpAppTelemetryConfig = {
			enabled,
			writeKey: writeKey ?? '',
			dataPlaneUrl: `${instanceBaseUrl}/${restEndpoint}/telemetry/proxy`,
			configUrl: `${instanceBaseUrl}/${restEndpoint}/telemetry/rudderstack`,
			instanceId: this.instanceSettings.instanceId,
			versionCli: getN8nVersion(),
		};

		try {
			return { telemetry, instanceOrigin: new URL(telemetry.dataPlaneUrl).origin };
		} catch {
			this.logger.warn('Disabling MCP app telemetry because telemetry proxy URL is invalid', {
				dataPlaneUrl: telemetry.dataPlaneUrl,
			});

			return {
				telemetry: disabledTelemetry,
			};
		}
	}

	/**
	 * Builds the single registration chokepoint for MCP tools. It bridges the
	 * classic-zod raw shapes in each ToolDefinition to the Standard Schema
	 * interface the v2 SDK expects (see tool-schema.util.ts), and wraps every
	 * handler so each invocation emits an `mcp-tool-called` event (forwarded to
	 * log streaming). All registration paths, including builder, data-table and
	 * agent tools, go through the function this returns. Returns the SDK's
	 * RegisteredTool so callers (and tests) can reach the stored handler.
	 */
	createToolRegistrar(
		server: McpServer,
		user: User,
		clientInfo?: McpClientInfo,
		auth?: McpAuthContext,
		ctx: OperationContext = {},
		tracing?: ToolCallTracing,
	) {
		// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
		const caller = auth?.caller;
		const telemetryCaller = caller?.authType === 'api_key' ? { authType: caller.authType } : caller;
		// EOF Experiment cleanup
		return (tool: ToolDefinition<ToolShape, ToolHandlerResult>) => {
			// `ToolHandler` is a union of 1- and 2-arity signatures, so we invoke it
			// through a generic callable and narrow the result back to a tool result.
			const invoke = tool.handler as (...handlerArgs: unknown[]) => Promise<ToolHandlerResult>;

			const instrumentedHandler = async (...handlerArgs: unknown[]) => {
				const workflowId = getWorkflowId(handlerArgs[0]);

				try {
					// A form submit runs the published workflow, the same as a production execute_workflow.
					const isProductionExecution =
						tool.name === SUBMIT_WORKFLOW_FORM_TOOL_NAME ||
						(tool.name === 'execute_workflow' &&
							isRecord(handlerArgs[0]) &&
							handlerArgs[0].executionMode === 'production');
					const isBlocked =
						this.instanceWriteAccess.isReadOnly() &&
						tool.config.annotations?.readOnlyHint !== true &&
						!isProductionExecution;
					const result: ToolHandlerResult = isBlocked
						? {
								isError: true,
								content: [{ type: 'text', text: MCP_INSTANCE_READ_ONLY_ERROR_MESSAGE }],
							}
						: await invoke(...handlerArgs);
					const { status, errorMessage } = getToolCallOutcome(result);
					// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
					if (
						(tool.name === 'create_workflow_from_code' || tool.name === 'update_workflow') &&
						result &&
						!isInputRequired(result)
					) {
						this.eventService.emit('experiment-mcp-workflow-write-completed', {
							userId: user.id,
							toolName: tool.name,
							status,
							workflowId: getWorkflowId(result.structuredContent),
							structuredContent: result.structuredContent,
						});
					}
					// EOF Experiment cleanup
					this.eventService.emit('mcp-tool-called', {
						user,
						toolName: tool.name,
						workflowId:
							workflowId ??
							(isInputRequired(result) ? undefined : getWorkflowId(result?.structuredContent)),
						status,
						errorMessage,
						// Experiment cleanup (123_surface_mcp_to_claude_trial_users): restore ...auth?.caller after removing apiKeyId from McpCallerAuth.
						...telemetryCaller,
						clientName: clientInfo?.name,
						...loginOf(ctx),
					});
					return result;
				} catch (error) {
					this.eventService.emit('mcp-tool-called', {
						user,
						toolName: tool.name,
						workflowId,
						status: 'error',
						errorMessage: error instanceof Error ? error.message : String(error),
						// Experiment cleanup (123_surface_mcp_to_claude_trial_users): restore ...auth?.caller after removing apiKeyId from McpCallerAuth.
						...telemetryCaller,
						clientName: clientInfo?.name,
						...loginOf(ctx),
					});
					throw error;
				}
			};

			const { inputSchema, outputSchema, ...config } = tool.config;
			return server.registerTool(
				tool.name,
				{
					...config,
					...(inputSchema
						? {
								inputSchema: shapeToStandardSchema(inputSchema, (args, message) =>
									recordInvalidInput(tool.name, args, message, tracing),
								),
							}
						: {}),
					...(outputSchema ? { outputSchema: shapeToStandardSchema(outputSchema) } : {}),
				},
				async (...handlerArgs: unknown[]) =>
					await this.recordToolCall(
						tool.name,
						handlerArgs[0],
						tracing,
						async () => await instrumentedHandler(...handlerArgs),
					),
			);
		};
	}

	/**
	 * Records the duration and the error reason of one call on its trace, on the tool metric, and on
	 * the telemetry event that the tool sends.
	 */
	private async recordToolCall(
		toolName: string,
		toolArguments: unknown,
		tracing: ToolCallTracing | undefined,
		run: () => Promise<ToolHandlerResult>,
	): Promise<ToolHandlerResult> {
		const startedAt = new Date();
		const heldEvents: ITelemetryTrackProperties[] = [];
		const toolTrace = tracing?.requestTrace.startToolCall({
			toolName,
			toolKind: BUILT_IN_TOOL_KIND,
			toolArguments,
			startedAt,
		});
		const finish = (
			outcome: Pick<McpToolCallEnd, 'status' | 'result'> & Partial<ToolErrorReason>,
		) => {
			const durationMs = Math.max(0, Date.now() - startedAt.getTime());
			toolTrace?.end({
				...outcome,
				clientName: tracing?.clientName ?? MCP_UNKNOWN_CLIENT_NAME,
				durationMs,
			});
			for (const properties of heldEvents) {
				this.telemetry.track(USER_CALLED_MCP_TOOL_EVENT, {
					...properties,
					duration_ms: durationMs,
					error_reason: outcome.errorReason,
					refusal_reason: outcome.refusalReason,
				});
			}
		};

		const call = async () => {
			try {
				const result = await holdTelemetryEvents(
					USER_CALLED_MCP_TOOL_EVENT,
					heldEvents,
					async () => await (toolTrace?.run(run) ?? run()),
				);
				const { status } = getToolCallOutcome(result);
				finish({
					status,
					...(status === 'error' && reasonOfErrorResult(result, reportedReasonOf(heldEvents))),
					result,
				});
				return result;
			} catch (error) {
				// The SDK sends a thrown error to the client as this result.
				const text = error instanceof Error ? error.message : String(error);
				finish({
					status: 'error',
					...reasonOfError(error),
					result: { isError: true, content: [{ type: 'text', text }] },
				});
				throw error;
			}
		};
		// The client can disconnect before the tool ends.
		return await (tracing?.requestTrace.holdOpen(call) ?? call());
	}

	/**
	 * Resource counterpart to createToolRegistrar: the single chokepoint every
	 * static resource registers through, so callers (builder and agent tools)
	 * never reach for the raw McpServer. Resources carry no input schema to
	 * bridge and aren't instrumented like tool calls, so this only forwards to
	 * the SDK today; keeping the seam means resource-wide concerns have one home.
	 */
	createResourceRegistrar(server: McpServer): RegisterResourceFn {
		return (resource) =>
			server.registerResource(resource.name, resource.uri, resource.config, resource.read);
	}

	/**
	 * Builds a per-request MCP server exposing only the tools covered by the
	 * token's granted scopes. `auth.grantedScopes: undefined` (API keys, legacy
	 * tokens) exposes all tools. Filtering registration is sufficient
	 * enforcement: the server is rebuilt per request, so an unregistered tool
	 * is neither listed nor callable.
	 *
	 * `featureFlags` is the caller's per-request resolution (see
	 * `resolveFeatureFlags`). This method trusts it for per-user flags and
	 * resolves the custom MCP server and workflow preview flags by instance.
	 *
	 * The rest of `auth` labels tool-call events: how the request authenticated
	 * and, for OAuth, which registered client it authenticated as, so usage can
	 * be attributed per client.
	 *
	 * `ctx` is the caller's operation context. Tools that write pass it to the
	 * services they call, so the audit events name the login the caller used.
	 */
	async getServer(
		user: User,
		featureFlags: McpFeatureFlags,
		clientInfo?: McpClientInfo,
		auth?: McpAuthContext,
		ctx: OperationContext = {},
		tracing?: ToolCallTracing,
	) {
		const { McpServer, INVALID_PARAMS } = await lazyImport<
			typeof import('@modelcontextprotocol/server')
		>(async () => await import('@modelcontextprotocol/server'));

		const builderEnabled = this.globalConfig.endpoints.mcpBuilderEnabled;
		const n8nConnectAvailable = builderEnabled
			? (await this.aiGatewayService.isAvailable()).available
			: false;
		const allowedToolNames = getAllowedToolNames(auth?.grantedScopes);
		// The builder walkthrough is only useful when the grant can actually
		// create workflows; a read-only grant gets the plain intro instead of
		// steps referencing tools it cannot call.
		const builderInstructionsEnabled =
			builderEnabled &&
			(allowedToolNames?.has(MCP_CREATE_WORKFLOW_FROM_CODE_TOOL.toolName) ?? true);
		const agentsEnabled = areAgentToolsAvailable(this.globalConfig, this.moduleRegistry);
		// Same rationale as builderInstructionsEnabled: a grant that cannot call
		// the agent tools gets no agent build walkthrough.
		const agentInstructionsEnabled =
			agentsEnabled && (allowedToolNames?.has(MCP_CREATE_AGENT_TOOL_NAME) ?? true);
		// Same rationale again: a grant that cannot reach the instance-context tools is not told
		// to start by calling them, and does not get the resource that carries the same data.
		const contextToolsAllowed = allowedToolNames?.has(GET_INSTANCE_CONTEXT_TOOL_NAME) ?? true;
		// Gates the sentence and the preference tools below, which also go through
		// `registerIfAllowed`. No RBAC check: a user's own preferences need no scope.
		const preferencesEnabled = areMcpPreferencesAvailable(this.moduleRegistry);
		const userPreferencesInstructionsEnabled =
			preferencesEnabled && (allowedToolNames?.has(MCP_GET_USER_PREFERENCES_TOOL_NAME) ?? true);
		// The same rationale again: only a caller whose role and grant reach the report is
		// pointed at it.
		const migrationReportReadable = canReadMigrationReport(this.moduleRegistry, user);
		const migrationReportInstructionsEnabled =
			migrationReportReadable &&
			(allowedToolNames?.has(MCP_GET_MIGRATION_REPORT_TOOL_NAME) ?? true);
		const customMcpServersEnabled = await areCustomMcpServerToolsAvailable(this.moduleRegistry);
		const customMcpServersInstructionsEnabled =
			customMcpServersEnabled &&
			(allowedToolNames?.has(MCP_CREATE_CUSTOM_MCP_SERVER_TOOL_NAME) ?? true);
		const server = new McpServer(
			{
				name: 'n8n MCP Server',
				version: agentsEnabled ? '1.2.0' : builderEnabled ? '1.1.0' : '1.0.0',
			},
			{
				instructions: getMcpInstructions({
					isInstanceContextEnabled:
						featureFlags.instanceContextEnabled &&
						this.moduleRegistry.isActive('instance-ai') &&
						this.globalConfig.activityLog.enabled &&
						contextToolsAllowed,
					isBuilderEnabled: builderInstructionsEnabled,
					isN8nConnectAvailable: n8nConnectAvailable,
					isAgentsEnabled: agentInstructionsEnabled,
					isUserPreferencesEnabled: userPreferencesInstructionsEnabled,
					migrationReportTargetVersion: migrationReportInstructionsEnabled
						? (MIGRATION_REPORT_TARGET_VERSION ?? undefined)
						: undefined,
					isCustomMcpServersEnabled: customMcpServersInstructionsEnabled,
					isCredentialTestEnabled: allowedToolNames?.has(MCP_TEST_CREDENTIAL_TOOL_NAME) ?? true,
					useMinifiedInstructions: featureFlags.minifiedInstructionsVariant === 'variant',
				}),
			},
		);

		const registerTool = this.createToolRegistrar(server, user, clientInfo, auth, ctx, tracing);
		const registerResource = this.createResourceRegistrar(server);

		const registerIfAllowed: RegisterToolFn = (tool) => {
			if (allowedToolNames && !allowedToolNames.has(tool.name)) return;

			if (FOLDER_FEATURE_TOOLS.has(tool.name) && !this.licenseState.isFoldersLicensed()) {
				return;
			}

			registerTool(tool);
		};

		// Existing tools
		const workflowSearchTool = createSearchWorkflowsTool(
			user,
			this.workflowService,
			this.folderFinderService,
			this.telemetry,
		);
		registerIfAllowed(workflowSearchTool);

		const executeWorkflowTool = createExecuteWorkflowTool(
			user,
			this.workflowFinderService,
			this.workflowRunner,
			this.telemetry,
			this,
			this.workflowsConfig,
			this.workflowPublishedDataService,
		);
		registerIfAllowed(executeWorkflowTool);

		// Like the preview app: the form page is only served to grants that can open a form.
		const formsAllowed = !allowedToolNames || allowedToolNames.has(OPEN_WORKFLOW_FORM_TOOL_NAME);
		if (
			this.mcpConfig.workflowFormsEnabled &&
			this.globalConfig.endpoints.mcpAppsEnabled &&
			formsAllowed
		) {
			this.registerWorkflowForms(server, user, registerIfAllowed);
		}

		const getExecutionTool = createGetExecutionTool(
			user,
			this.executionService,
			this.workflowFinderService,
			this.telemetry,
			this.executionRedactionServiceProxy,
			this.executionsConfig.maxDisplaySize,
		);
		registerIfAllowed(getExecutionTool);

		const searchExecutionsTool = createSearchExecutionsTool(
			user,
			this.executionListService,
			this.workflowFinderService,
			this.telemetry,
		);
		registerIfAllowed(searchExecutionsTool);

		const publicationStatusService = this.workflowsConfig.useWorkflowPublicationService
			? this.workflowPublicationStatusService
			: undefined;
		const workflowDetailsTool = createWorkflowDetailsTool(
			user,
			this.urlService.getWebhookBaseUrl(),
			this.workflowFinderService,
			this.credentialsService,
			this.credentialsFinderService,
			this.nodeTypes,
			{
				webhook: this.globalConfig.endpoints.webhook,
				webhookTest: this.globalConfig.endpoints.webhookTest,
			},
			this.telemetry,
			this.roleService,
			this.projectService,
			this.urlService.getTestWebhookBaseUrl(),
			publicationStatusService,
		);
		registerIfAllowed(workflowDetailsTool);

		const workflowHistoryTool = createGetWorkflowHistoryTool(
			user,
			this.workflowFinderService,
			this.workflowHistoryService,
			this.telemetry,
		);
		registerIfAllowed(workflowHistoryTool);

		const workflowVersionTool = createGetWorkflowVersionTool(
			user,
			this.workflowFinderService,
			this.workflowHistoryService,
			this.telemetry,
		);
		registerIfAllowed(workflowVersionTool);

		const workflowVersionsDiffTool = createGetWorkflowVersionsDiffTool(
			user,
			this.workflowFinderService,
			this.workflowHistoryService,
			this.telemetry,
		);
		registerIfAllowed(workflowVersionsDiffTool);

		const publishWorkflowTool = createPublishWorkflowTool(
			user,
			this.workflowFinderService,
			this.workflowService,
			this.telemetry,
			this.collaborationService,
			publicationStatusService,
			ctx,
		);
		registerIfAllowed(publishWorkflowTool);

		const unpublishWorkflowTool = createUnpublishWorkflowTool(
			user,
			this.workflowFinderService,
			this.workflowService,
			this.telemetry,
			this.collaborationService,
			ctx,
		);
		registerIfAllowed(unpublishWorkflowTool);

		const prepareTestPinDataTool = createPrepareTestPinDataTool(
			user,
			this.workflowFinderService,
			this.executionService,
			this.nodeTypes,
			this.telemetry,
			this.logger,
		);
		registerIfAllowed(prepareTestPinDataTool);

		const testWorkflowTool = createTestWorkflowTool(
			user,
			this.workflowFinderService,
			this.activeExecutions,
			this.workflowRunner,
			this.nodeTypes,
			this.telemetry,
			this,
			this.logger,
			allowedToolNames?.has('get_workflow_execution') ?? true,
		);
		registerIfAllowed(testWorkflowTool);

		const listCredentialsTool = createListCredentialsTool(
			user,
			this.credentialsService,
			this.telemetry,
			this.aiGatewayService,
		);

		const listN8nGatewayServicesTool = createListN8nGatewayServicesTool(
			user,
			this.aiGatewayService,
			this.telemetry,
		);
		registerIfAllowed(listCredentialsTool);
		registerIfAllowed(createTestCredentialTool(user, this.credentialsService, this.telemetry));
		registerIfAllowed(
			createUpdateCredentialDescriptionTool(user, this.credentialsService, this.telemetry, ctx),
		);

		registerIfAllowed(listN8nGatewayServicesTool);

		const listTagsTool = createListTagsTool(user, this.tagService, this.telemetry);
		registerIfAllowed(listTagsTool);

		if (featureFlags.instanceContextEnabled) {
			// Whether the *token* carries `credential:read`. It narrows a token rather than proving a
			// permission, so the reader treats it as one half of the credential gate and resolves the
			// caller's real access for the other half.
			const credentialGranted = allowedToolNames?.has('list_credentials') ?? true;
			// Same shape, for the run leg: it ships run counts and the id of the last failure, and
			// every other execution read here sits behind `execution:read`.
			const executionGranted = allowedToolNames?.has('get_workflow_execution') ?? true;

			// The activity reader belongs to the `instance-ai` module, so it is resolved lazily and
			// only when that module is active — an instance with the surface off never builds it.
			// With the activity log off there is nothing to read.
			if (this.moduleRegistry.isActive('instance-ai') && this.globalConfig.activityLog.enabled) {
				const { InstanceContextService } = await import(
					'@/modules/instance-ai/instance-context.service.js'
				);
				const instanceContext = Container.get(InstanceContextService);

				registerIfAllowed(
					createGetInstanceActivityTool(user, instanceContext, this.telemetry, {
						credentialGranted,
						executionGranted,
					}),
				);
				registerIfAllowed(
					createExpandInstanceActivityTool(user, instanceContext, this.telemetry, {
						credentialGranted,
						executionGranted,
					}),
				);

				// The opening context, offered three ways because an MCP client has no turn to have
				// it injected into: a resource for clients that read resources, a tool for the rest,
				// and a line in the server instructions naming both.
				//
				// The resource carries the same instance data as the tool, so it follows the same
				// scope gate — `registerResource` does no filtering of its own, and the resources
				// that predate this one are static documents that needed none. Mirrors
				// `McpAgentToolsService`, which gates its reference resource on its reference tool.
				if (contextToolsAllowed) {
					registerResource({
						name: 'instance-context',
						uri: INSTANCE_CONTEXT_RESOURCE_URI,
						config: {
							description: INSTANCE_CONTEXT_RESOURCE_DESCRIPTION,
							mimeType: 'text/plain',
							// Per-user data: never cache it across callers. The SDK defaults to this
							// today, so this states the requirement rather than changing behaviour.
							cacheHint: { ttlMs: 0, cacheScope: 'private' },
						},
						read: async () => {
							// The tool beside this emits `USER_CALLED_MCP_TOOL_EVENT`; without the same
							// event here the resource is invisible, and it is the path the instructions
							// send resource-reading clients to first. Same event with the surface on it
							// beats a second event name.
							const read = await readInstanceContext(user, instanceContext, {
								executionGranted,
							});
							this.telemetry.track(USER_CALLED_MCP_TOOL_EVENT, {
								user_id: user.id,
								tool_name: GET_INSTANCE_CONTEXT_TOOL_NAME,
								parameters: { surface: 'resource' },
								results: { success: true, data: { outcome: read.kind } },
							});

							return {
								contents: [
									{
										uri: INSTANCE_CONTEXT_RESOURCE_URI,
										mimeType: 'text/plain',
										text: instanceContextText(read),
									},
								],
							};
						},
					});
				}
				registerIfAllowed(
					createGetInstanceContextTool(user, instanceContext, this.telemetry, {
						executionGranted,
					}),
				);
			}

			// Node usage and dependencies read the dependency index, which is not part of any module
			// and is always available, so they are not gated on `instance-ai` like the activity tools.
			const { WorkflowDependencyQueryService } = await import(
				'@/modules/workflow-index/workflow-dependency-query.service.js'
			);
			const workflowDependencyQueryService = Container.get(WorkflowDependencyQueryService);
			registerIfAllowed(
				createGetNodeUsageTool(user, workflowDependencyQueryService, this.telemetry),
			);
			registerIfAllowed(
				createGetDependenciesTool(
					user,
					workflowDependencyQueryService,
					this.workflowFinderService,
					this.telemetry,
					{
						credentialGranted,
						dataTableGranted: allowedToolNames?.has('search_data_tables') ?? true,
						agentGranted: allowedToolNames?.has('search_agents') ?? true,
					},
				),
			);
		}

		// Data table tools
		const dataTableOps = this.dataTableProxyService.makeDataTableOperationsForUser(user);

		const searchDataTablesTool = createSearchDataTablesTool(user, dataTableOps, this.telemetry);
		registerIfAllowed(searchDataTablesTool);

		const createDataTableTool = createCreateDataTableTool(user, dataTableOps, this.telemetry);
		registerIfAllowed(createDataTableTool);

		const renameDataTableTool = createRenameDataTableTool(user, dataTableOps, this.telemetry);
		registerIfAllowed(renameDataTableTool);

		const addDataTableColumnTool = createAddDataTableColumnTool(user, dataTableOps, this.telemetry);
		registerIfAllowed(addDataTableColumnTool);

		const deleteDataTableColumnTool = createDeleteDataTableColumnTool(
			user,
			dataTableOps,
			this.telemetry,
		);
		registerIfAllowed(deleteDataTableColumnTool);

		const renameDataTableColumnTool = createRenameDataTableColumnTool(
			user,
			dataTableOps,
			this.telemetry,
		);
		registerIfAllowed(renameDataTableColumnTool);

		const addDataTableRowsTool = createAddDataTableRowsTool(user, dataTableOps, this.telemetry);
		registerIfAllowed(addDataTableRowsTool);

		const getDataTableRowsTool = createGetDataTableRowsTool(user, dataTableOps, this.telemetry);
		registerIfAllowed(getDataTableRowsTool);

		// Not builder-gated: preferences apply to Agents, data tables and folders as well as
		// workflows, so a caller without the builder still has changes to apply them to.
		if (preferencesEnabled) {
			registerIfAllowed(
				createGetUserPreferencesTool(
					user,
					this.aiPreferenceService,
					this.telemetry,
					this.preferencesNoteService,
					featureFlags.preferencesNoteVariant,
				),
			);
			// The write path. Gated by `aiPreference:write` at registration; the service applies the
			// same rules as the settings area, and `source` is fixed to `mcp` inside the tools.
			registerIfAllowed(
				createSaveUserPreferenceTool(
					user,
					this.aiPreferenceService,
					this.telemetry,
					this.urlService,
					this.logger,
				),
			);
			registerIfAllowed(
				createUpdateUserPreferenceTool(
					user,
					this.aiPreferenceService,
					this.telemetry,
					this.urlService,
					this.logger,
				),
			);
			registerIfAllowed(
				createUndoUserPreferenceTool(user, this.aiPreferenceService, this.telemetry, this.logger),
			);
		}

		// Not builder-gated: reading the report and running its built-in fixes need no builder.
		// The tools belong to the `breaking-changes` module, so they load only when it serves a report.
		// update_workflow reports the findings of a saved workflow only to a caller the report
		// instructions are for: one whose role and grant reach the report.
		let readMigrationFindings: ReadWorkflowMigrationFindings | undefined;
		if (migrationReportReadable && MIGRATION_REPORT_TARGET_VERSION) {
			const { registerMigrationReportTools } = await import('./tools/migration-report/index.js');
			const reader = registerMigrationReportTools(
				registerIfAllowed,
				user,
				MIGRATION_REPORT_TARGET_VERSION,
				ctx,
			);
			if (migrationReportInstructionsEnabled) readMigrationFindings = reader;
		}

		// Workflow builder tools (enabled via N8N_MCP_BUILDER_ENABLED)
		if (builderEnabled) {
			await this.registerBuilderTools(
				server,
				user,
				dataTableOps,
				registerIfAllowed,
				registerResource,
				allowedToolNames,
				readMigrationFindings,
				clientInfo,
				ctx,
				n8nConnectAvailable && featureFlags.modelSelectionGuideEnabled,
			);
		}

		if (agentsEnabled) {
			const { McpAgentToolsService } = await import('./tools/agents/agent-tools.service.js');
			Container.get(McpAgentToolsService).registerTools(
				registerIfAllowed,
				registerResource,
				user,
				allowedToolNames,
				ctx,
			);
		}

		if (Container.get(SkillsGate).isEnabled) {
			const { McpSkillToolsService } = await import('./tools/skills/skill-tools.service.js');
			await Container.get(McpSkillToolsService).registerTools(
				registerIfAllowed,
				user,
				featureFlags.skillsExtensionEnabled === true,
			);
			if (
				featureFlags.skillsExtensionEnabled &&
				this.moduleRegistry.settings.get('mcp')?.skillsEnabled === true &&
				(allowedToolNames?.has('get_skill') ?? true)
			) {
				const { McpSkillExtensionService } = await import(
					'./tools/skills/skill-extension.service.js'
				);
				Container.get(McpSkillExtensionService).register(server, user);
			}
		}

		if (customMcpServersEnabled) {
			const { McpCustomServerToolsService } = await import(
				'./tools/mcp-servers/custom-mcp-server-tools.service.js'
			);
			Container.get(McpCustomServerToolsService).registerTools(registerIfAllowed, user);
		}

		this.attachToolResponseTelemetry(server, user.id, clientInfo, INVALID_PARAMS);
		return server;
	}

	// The SDK handles tools/list and rejects missing tools before any tool handler runs.
	private attachToolResponseTelemetry(
		server: McpServer,
		userId: string,
		clientInfo: McpClientInfo | undefined,
		invalidParamsCode: number,
	) {
		const clientName = typeof clientInfo?.name === 'string' ? clientInfo.name : '';
		const caller = {
			user_id: userId,
			client_brand: getMcpClientBrand(clientName),
			client_type: getMcpClientType(clientName),
		};
		const connect = server.connect.bind(server);
		server.connect = async (transport) => {
			const send = transport.send.bind(transport);
			transport.send = async (message, options) => {
				await send(message, options);
				try {
					if ('result' in message && Array.isArray(message.result.tools)) {
						this.telemetry.track(TELEMETRY_EVENT.MCP.TOOLS_LISTED, {
							...caller,
							tool_count: message.result.tools.length,
						});
					} else if ('error' in message && message.error.code === invalidParamsCode) {
						const name = /^Tool (.+) not found$/.exec(message.error.message)?.[1];
						if (!name) return;
						this.telemetry.track(TELEMETRY_EVENT.MCP.UNAVAILABLE_TOOL_REQUESTED, {
							...caller,
							tool_name: KNOWN_TOOL_NAMES.has(name) ? name : 'unknown',
						});
					}
				} catch {
					this.logger.debug('Could not track MCP tool response');
				}
			};
			await connect(transport);
		};
	}

	/**
	 * Whether `install_community_node` will really register for this session:
	 * instance availability plus a grant that carries the install scope. Also
	 * steers the uninstalled-node warnings, so the agent is only pointed at the
	 * tool when this session can call it.
	 */
	private async isInstallToolAvailable(
		user: User,
		allowedToolNames: Set<string> | undefined,
	): Promise<boolean> {
		// This tool alone requires a scope-bearing credential. `undefined` means
		// the caller authenticated with an API key or a legacy token, which grants
		// every other tool by default; honouring that default here would let a key
		// minted before this feature existed gain the ability to install code on
		// the instance, with no consent screen and no action by its holder.
		if (!allowedToolNames?.has(INSTALL_COMMUNITY_NODE_TOOL.toolName)) return false;

		const { CommunityPackagesConfig } = await import(
			'@/modules/community-packages/community-packages.config.js'
		);
		return isCommunityNodeInstallAvailable(
			this.moduleRegistry,
			Container.get(CommunityPackagesConfig),
			this.globalConfig,
			this.mcpConfig,
			user,
		);
	}

	/**
	 * Register the community-package install tool, when it is available at all.
	 * See {@link isCommunityNodeInstallAvailable} for why the gate sits here
	 * rather than in the handler.
	 */
	private async registerInstallCommunityNodeTool(
		user: User,
		registerIfAllowed: RegisterToolFn,
		installToolAvailable: boolean,
		ctx: OperationContext = {},
	): Promise<void> {
		if (!installToolAvailable) return;

		const [{ CommunityNodeTypesService }, { CommunityPackagesLifecycleService }] =
			await Promise.all([
				import('@/modules/community-packages/community-node-types.service.js'),
				import('@/modules/community-packages/community-packages.lifecycle.service.js'),
			]);

		const { createInstallCommunityNodeTool } = await import(
			'./tools/workflow-builder/install-community-node.tool.js'
		);

		registerIfAllowed(
			createInstallCommunityNodeTool(
				user,
				Container.get(CommunityNodeTypesService),
				Container.get(CommunityPackagesLifecycleService),
				this.nodeTypes,
				this.telemetry,
				ctx,
			),
		);
	}

	private async resolveWorkflowPreviewVariant() {
		try {
			const flag = await this.postHogClient.getFeatureFlagForInstance(MCP_WORKFLOW_PREVIEW_FLAG);
			return flag === 'control' || flag === 'variant' ? flag : undefined;
		} catch {
			return undefined;
		}
	}

	private async registerBuilderTools(
		server: McpServer,
		user: User,
		dataTableOps: ReturnType<DataTableProxyService['makeDataTableOperationsForUser']>,
		registerIfAllowed: RegisterToolFn,
		registerResource: RegisterResourceFn,
		allowedToolNames: Set<string> | undefined,
		readMigrationFindings: ReadWorkflowMigrationFindings | undefined,
		clientInfo?: McpClientInfo,
		ctx: OperationContext = {},
		modelSelectionGuideEnabled = false,
	) {
		await this.nodeCatalogService.initialize();

		// Only surfaces that can follow up with an install step opt into the
		// verified-but-uninstalled tier.
		const communityNodeDiscovery = this.mcpConfig.communityNodeDiscoveryEnabled;
		const installToolAvailable = await this.isInstallToolAvailable(user, allowedToolNames);
		const uninstalledNodeOptions = communityNodeDiscovery
			? {
					findUninstalledNodeTypes: async (nodeTypes: string[]) =>
						await this.nodeCatalogService.findUninstalledNodeTypes(nodeTypes),
					installToolAvailable,
				}
			: {};

		const searchNodesTool = createSearchWorkflowNodesTool(
			user,
			this.nodeCatalogService,
			this.telemetry,
			this.aiGatewayService,
			communityNodeDiscovery,
		);
		registerIfAllowed(searchNodesTool);

		const getNodeTypesTool = createGetWorkflowNodeTypesTool(
			user,
			this.nodeCatalogService,
			this.telemetry,
			this.aiGatewayService,
			communityNodeDiscovery,
		);
		registerIfAllowed(getNodeTypesTool);

		const bestPracticesTool = createGetWorkflowBestPracticesTool(
			user,
			this.telemetry,
			modelSelectionGuideEnabled,
		);
		registerIfAllowed(bestPracticesTool);

		const exploreNodeResourcesTool = createExploreNodeResourcesTool(
			user,
			this.nodeResourceExplorerService,
			this.telemetry,
		);
		registerIfAllowed(exploreNodeResourcesTool);

		const maxWorkflowCodeLength =
			typeof this.mcpConfig.maxWorkflowCodeLength === 'number'
				? this.mcpConfig.maxWorkflowCodeLength
				: MAX_WORKFLOW_CODE_LENGTH;

		const readCredential = createHttpPolicyReader(
			user,
			allowedToolNames,
			this.credentialsService,
			this.credentialsFinderService,
		);

		const validateTool = createValidateWorkflowCodeTool(
			user,
			this.telemetry,
			this.nodeTypes,
			maxWorkflowCodeLength,
			readCredential,
		);
		registerIfAllowed(validateTool);

		const validateNodeTool = createValidateNodeTool(user, this.telemetry);
		registerIfAllowed(validateNodeTool);

		// The preview reads the new workflow with get_workflow_details.
		const previewEligible =
			this.globalConfig.endpoints.mcpAppsEnabled &&
			(!allowedToolNames ||
				(allowedToolNames.has(MCP_CREATE_WORKFLOW_FROM_CODE_TOOL.toolName) &&
					allowedToolNames.has('get_workflow_details')));
		const previewVariant =
			previewEligible && this.globalConfig.diagnostics.enabled
				? await this.resolveWorkflowPreviewVariant()
				: undefined;

		const createTool = createCreateWorkflowFromCodeTool(
			user,
			this.workflowCreationService,
			this.workflowFinderService,
			this.urlService,
			this.telemetry,
			this.nodeTypes,
			this.credentialsService,
			this.projectRepository,
			dataTableOps,
			this.aiGatewayService,
			{
				...uninstalledNodeOptions,
				readCredential,
				maxWorkflowCodeLength,
				previewVariant,
			},
			this.logger,
			this.postSaveMetrics,
			ctx,
		);

		if (previewEligible && previewVariant !== 'control') {
			const appTelemetry = this.buildMcpAppTelemetryConfig();
			registerWorkflowPreviewApp(server, {
				instanceOrigin: appTelemetry.instanceOrigin,
				telemetry: appTelemetry.telemetry,
				onResourceRead: () => {
					this.telemetry.track(MCP_PREVIEW_RENDER_REQUESTED_EVENT, {
						user_id: user.id,
						client_name: clientInfo?.name,
						client_version: clientInfo?.version,
					});
				},
			});
			registerIfAllowed({
				...createTool,
				config: {
					...createTool.config,
					_meta: mcpAppToolMeta(WORKFLOW_PREVIEW_APP_URI),
				},
			});
		} else {
			registerIfAllowed(createTool);
		}

		const searchProjectsTool = createSearchProjectsTool(
			user,
			this.projectService,
			this.licenseState,
			this.telemetry,
		);
		registerIfAllowed(searchProjectsTool);

		// Folder tools require the folders feature; unlicensed instances never
		// see them (the consent screen filters them the same way), matching the
		// license gate on the REST and public API folder endpoints.
		if (this.licenseState.isFoldersLicensed()) {
			const searchFoldersTool = createSearchFoldersTool(
				user,
				this.folderService,
				this.projectService,
				this.telemetry,
			);
			registerIfAllowed(searchFoldersTool);

			const createFolderTool = createCreateFolderTool(
				user,
				this.folderService,
				this.projectService,
				this.telemetry,
			);
			registerIfAllowed(createFolderTool);

			const updateFolderTool = createUpdateFolderTool(
				user,
				this.folderService,
				this.projectService,
				this.telemetry,
			);
			registerIfAllowed(updateFolderTool);

			const moveWorkflowsToFolderTool = createMoveWorkflowsToFolderTool(
				user,
				this.workflowFinderService,
				this.workflowService,
				this.folderFinderService,
				this.telemetry,
				ctx,
			);
			registerIfAllowed(moveWorkflowsToFolderTool);
		}

		const archiveTool = createArchiveWorkflowTool(
			user,
			this.workflowFinderService,
			this.workflowService,
			this.telemetry,
			this.collaborationService,
			ctx,
		);
		registerIfAllowed(archiveTool);

		const updateTool = createUpdateWorkflowTool(
			user,
			this.workflowFinderService,
			this.workflowService,
			this.urlService,
			this.telemetry,
			this.nodeTypes,
			this.credentialsService,
			this.sharedWorkflowRepository,
			this.collaborationService,
			dataTableOps,
			this.tagService,
			this.globalConfig,
			this.errorWorkflowValidationService,
			this.aiGatewayService,
			{
				...uninstalledNodeOptions,
				readCredential,
				readMigrationFindings,
			},
			this.logger,
			this.postSaveMetrics,
			ctx,
		);
		registerIfAllowed(updateTool);

		const restoreVersionTool = createRestoreWorkflowVersionTool(
			user,
			this.workflowFinderService,
			this.workflowHistoryService,
			this.workflowService,
			this.telemetry,
			this.collaborationService,
			ctx,
		);
		registerIfAllowed(restoreVersionTool);

		await this.registerInstallCommunityNodeTool(user, registerIfAllowed, installToolAvailable, ctx);

		// SDK reference as MCP resource — for clients that support resources.
		registerResource({
			name: 'workflow-sdk-reference',
			uri: 'n8n://workflow-sdk/reference',
			config: {
				description:
					'Required n8n Workflow SDK reference for building workflows from code. Read this before writing workflow code.',
			},
			read: () => ({
				contents: [
					{
						uri: 'n8n://workflow-sdk/reference',
						mimeType: 'text/plain',
						text: getSdkReferenceContent(),
					},
				],
			}),
		});

		// SDK reference tool — always registered alongside the MCP resource above,
		// so all clients can access the SDK reference regardless of resource support.
		const sdkRefTool = createGetWorkflowSdkReferenceTool(user, this.telemetry);
		registerIfAllowed(sdkRefTool);
	}

	/**
	 * Registers `open_workflow_form`, the form app it opens, and the app-only tool
	 * the form submits through. Nothing is looked up until a form is opened.
	 */
	private registerWorkflowForms(server: McpServer, user: User, registerTool: RegisterToolFn) {
		const findForm = async (workflowId: string) => {
			const workflow = await getMcpWorkflow(
				workflowId,
				user,
				['workflow:execute'],
				this.workflowFinderService,
				{ includeActiveVersion: true, publishHistory: 'none' },
			);
			return workflowFormFor(workflow, await this.publishedNodes(workflow));
		};

		const track: TrackFormToolCall = (payload) =>
			this.telemetry.track(USER_CALLED_MCP_TOOL_EVENT, { user_id: user.id, ...payload });

		registerWorkflowFormApp(server);
		registerTool(createOpenWorkflowFormTool(findForm, track));
		registerTool(
			createSubmitWorkflowFormTool(
				findForm,
				async (form, formData) => await this.runWorkflowForm(user, form, formData),
				this.logger,
				track,
			),
		);
	}

	/** Nodes of the version that production runs execute, as `executeWorkflow` picks it. */
	private async publishedNodes(workflow: {
		id: string;
		activeVersion?: { nodes: INode[] } | null;
	}): Promise<INode[] | undefined> {
		if (this.workflowsConfig.useWorkflowPublicationService) {
			const published = await this.workflowPublishedDataService.getPublishedWorkflowData(
				workflow.id,
			);
			return published?.publishedVersion.nodes;
		}
		return workflow.activeVersion?.nodes;
	}

	/** Runs a form's published workflow with what the user sent and waits for it to finish. */
	private async runWorkflowForm(user: User, form: WorkflowForm, formData: Record<string, unknown>) {
		const { executionId } = await executeWorkflow(
			user,
			this.workflowFinderService,
			this.workflowRunner,
			this,
			this.workflowsConfig,
			this.workflowPublishedDataService,
			form.workflowId,
			{ formData },
			'production',
			form.triggerName,
		);
		if (!executionId) return { status: 'error', error: 'The workflow did not start.' };
		if (!this.activeExecutions.has(executionId)) {
			return { status: 'error', error: await getRunErrorForViewer(executionId, user, this.logger) };
		}

		// `waiting` means a Wait node paused the run; it goes on by itself later.
		const run = await waitForExecutionResult(
			executionId,
			this.activeExecutions,
			this,
			WORKFLOW_FORM_REPLY_TIMEOUT_MS,
			{ stopOnTimeout: false },
		).catch((error: unknown) => {
			if (!(error instanceof McpExecutionTimeoutError)) {
				this.logger.warn('Could not get the result of a workflow form run', { executionId, error });
			}
			return undefined;
		});
		if (!run) return { status: 'running' };
		const finished = run.status === 'success' || run.status === 'waiting';
		if (!finished || run.data.resultData?.error) {
			const error = run.data.resultData?.error
				? await getRunErrorForViewer(executionId, user, this.logger)
				: `The workflow did not finish (${run.status}).`;
			return { status: run.status, error };
		}
		return { status: run.status };
	}

	// #region Queue Mode Support

	/**
	 * Whether n8n is running in queue mode.
	 */
	get isQueueMode(): boolean {
		return this.executionsConfig.mode === 'queue';
	}

	/**
	 * Create a pending response for an MCP execution in queue mode.
	 * Returns a promise that will be resolved when the worker sends the response.
	 */
	createPendingResponse(executionId: string): IDeferredPromise<IRun | undefined> {
		registerMcpServiceResponseHandler((id, runData) => {
			this.handleWorkerResponse(id, runData);
		});

		const deferred = createDeferredPromise<IRun | undefined>();
		this.pendingResponses.set(executionId, {
			executionId,
			promise: deferred,
			createdAt: new Date(),
		});

		return deferred;
	}

	/**
	 * Handle a response from a worker for an MCP execution.
	 * Called by ScalingService when it receives an mcp-response message.
	 */
	handleWorkerResponse(executionId: string, runData: IRun | undefined): void {
		const pending = this.pendingResponses.get(executionId);
		if (!pending) {
			this.logger.warn('Received MCP response for unknown execution', { executionId });
			return;
		}

		pending.promise.resolve(runData);
		this.pendingResponses.delete(executionId);
	}

	/**
	 * Clean up a pending response (e.g., on timeout or cancellation).
	 */
	removePendingResponse(executionId: string): void {
		if (this.pendingResponses.has(executionId)) {
			this.pendingResponses.delete(executionId);
			this.logger.debug('Removed pending MCP response', { executionId });
		}
	}

	/**
	 * Cancel a pending MCP execution.
	 * Rejects the pending promise and attempts to stop the execution.
	 */
	cancelPendingExecution(executionId: string, reason = 'MCP execution cancelled'): void {
		const pending = this.pendingResponses.get(executionId);
		if (!pending) {
			this.logger.debug('No pending MCP execution to cancel', { executionId });
			return;
		}

		this.logger.debug('Cancelling pending MCP execution', { executionId, reason });

		const cancellationError = new ManualExecutionCancelledError(executionId);
		pending.promise.reject(cancellationError);

		this.pendingResponses.delete(executionId);

		if (this.activeExecutions.has(executionId)) {
			this.activeExecutions.stopExecution(executionId, cancellationError);
		}
	}

	/**
	 * Cancel all pending MCP executions.
	 * Used during shutdown or cleanup.
	 */
	cancelAllPendingExecutions(reason = 'MCP service shutdown'): void {
		const executionIds = Array.from(this.pendingResponses.keys());
		this.logger.debug('Cancelling all pending MCP executions', {
			count: executionIds.length,
			reason,
		});

		for (const executionId of executionIds) {
			this.cancelPendingExecution(executionId, reason);
		}
	}

	/**
	 * Get the count of pending executions.
	 */
	get pendingExecutionCount(): number {
		return this.pendingResponses.size;
	}

	// #endregion
}
