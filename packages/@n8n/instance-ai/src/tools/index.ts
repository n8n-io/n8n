/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/consistent-type-imports */
import type { BuiltTool } from '@n8n/agents';
import {
	APP_TOOL_ACTIONS,
	APP_TOOL_NAME_BY_ACTION,
	DATA_TABLE_READ_TOOL_ACTIONS,
	DATA_TABLE_TOOL_NAME_BY_ACTION,
	EXECUTION_TOOL_ACTIONS,
	EXECUTION_TOOL_NAME_BY_ACTION,
	WORKFLOW_TOOL_NAME_BY_ACTION,
	INSTANCE_TOOL_NAME_BY_ACTION,
} from '@n8n/api-types';

import { createToolRegistry } from '../tool-registry';
import type { InstanceAiContext, InstanceAiToolRegistry, OrchestrationContext } from '../types';
import { resolveAgentBuilderTarget } from './orchestration/agent-target-binding';
import { DOMAIN_TOOL_IDS, ORCHESTRATION_TOOL_IDS } from './tool-ids';
import { getSupportedWorkflowActions } from './workflows/workflow-tool-actions';
import { getSupportedWorkspaceActions } from './workspace-tool-actions';

const lazyMod = <T>(loader: () => T): (() => T) => {
	let cached: T | undefined;
	return () => (cached ??= loader());
};

const loadParseFileTool = lazyMod(
	() => require('./attachments/parse-file.tool') as typeof import('./attachments/parse-file.tool'),
);
const loadImportFilesTool = lazyMod(
	() =>
		require('./attachments/import-files.tool') as typeof import('./attachments/import-files.tool'),
);
const loadListFilesTool = lazyMod(
	() => require('./attachments/list-files.tool') as typeof import('./attachments/list-files.tool'),
);
const loadShareFilesTool = lazyMod(
	() =>
		require('./attachments/share-files.tool') as typeof import('./attachments/share-files.tool'),
);
const loadViewFileTool = lazyMod(
	() => require('./attachments/view-file.tool') as typeof import('./attachments/view-file.tool'),
);
const loadCredentialsTool = lazyMod(
	() => require('./credentials.tool') as typeof import('./credentials.tool'),
);
const loadConversationHistoryTool = lazyMod(
	() => require('./conversation-history.tool') as typeof import('./conversation-history.tool'),
);
const loadAppsTool = lazyMod(
	() => require('./apps/apps.tool') as typeof import('./apps/apps.tool'),
);
const loadCustomMcpServersTool = lazyMod(
	() => require('./custom-mcp-servers.tool') as typeof import('./custom-mcp-servers.tool'),
);
const loadDataTablesTool = lazyMod(
	() => require('./data-tables.tool') as typeof import('./data-tables.tool'),
);
const loadChangeDataTablesTool = lazyMod(
	() =>
		require('./data-tables/change-data-tables.tool') as typeof import('./data-tables/change-data-tables.tool'),
);
const loadEvalConfigTool = lazyMod(
	() => require('./evals/eval-config.tool') as typeof import('./evals/eval-config.tool'),
);
const loadExecutionsTool = lazyMod(
	() => require('./executions.tool') as typeof import('./executions.tool'),
);
const loadNodesTool = lazyMod(() => require('./nodes.tool') as typeof import('./nodes.tool'));
const loadSearchModelsTool = lazyMod(
	() => require('./search-models.tool') as typeof import('./search-models.tool'),
);
const loadMcpServersTool = lazyMod(
	() => require('./mcp-servers.tool') as typeof import('./mcp-servers.tool'),
);
const loadActivityTool = lazyMod(
	() => require('./activity.tool') as typeof import('./activity.tool'),
);
const loadSaveUserPreferenceTool = lazyMod(
	() => require('./save-user-preference.tool') as typeof import('./save-user-preference.tool'),
);
const loadSendFeedbackTool = lazyMod(
	() => require('./send-feedback.tool') as typeof import('./send-feedback.tool'),
);
const loadSkillsTool = lazyMod(() => require('./skills.tool') as typeof import('./skills.tool'));
const loadN8nDocsTool = lazyMod(
	() => require('./n8n-docs.tool') as typeof import('./n8n-docs.tool'),
);
const loadArchiveAgentTool = lazyMod(
	() => require('./archive-agent.tool') as typeof import('./archive-agent.tool'),
);
const loadAgentContextTool = lazyMod(
	() => require('./agent-context.tool') as typeof import('./agent-context.tool'),
);
const loadSuggestAgentHandoffTool = lazyMod(
	() => require('./suggest-agent-handoff.tool') as typeof import('./suggest-agent-handoff.tool'),
);
const loadSelectAgentTool = lazyMod(
	() =>
		require('./orchestration/select-agent.tool') as typeof import('./orchestration/select-agent.tool'),
);
const loadAgentBuilderTools = lazyMod(
	() => require('./orchestration/builder-tools') as typeof import('./orchestration/builder-tools'),
);
const loadGetSessionTool = lazyMod(
	() =>
		require('./orchestration/get-session.tool') as typeof import('./orchestration/get-session.tool'),
);
const loadStartCloudBrowserTaskTool = lazyMod(
	() =>
		require('./orchestration/start-cloud-browser-task.tool') as typeof import('./orchestration/start-cloud-browser-task.tool'),
);
const loadReportVerificationVerdictTool = lazyMod(
	() =>
		require('./orchestration/report-verification-verdict.tool') as typeof import('./orchestration/report-verification-verdict.tool'),
);
const loadVerifyBuiltWorkflowTool = lazyMod(
	() =>
		require('./orchestration/verify-built-workflow.tool') as typeof import('./orchestration/verify-built-workflow.tool'),
);
const loadResearchTool = lazyMod(
	() => require('./research.tool') as typeof import('./research.tool'),
);
const loadAskUserTool = lazyMod(
	() => require('./shared/ask-user.tool') as typeof import('./shared/ask-user.tool'),
);
const loadLeaveOnboardingTool = lazyMod(
	() =>
		require('./shared/leave-onboarding.tool') as typeof import('./shared/leave-onboarding.tool'),
);
const loadTaskControlTool = lazyMod(
	() => require('./task-control.tool') as typeof import('./task-control.tool'),
);
const loadApplyWorkflowCredentialsTool = lazyMod(
	() =>
		require('./workflows/apply-workflow-credentials.tool') as typeof import('./workflows/apply-workflow-credentials.tool'),
);
const loadBuildWorkflowTool = lazyMod(
	() =>
		require('./workflows/build-workflow.tool') as typeof import('./workflows/build-workflow.tool'),
);
const loadWorkflowsTool = lazyMod(
	() => require('./workflows.tool') as typeof import('./workflows.tool'),
);
const loadWorkspaceTool = lazyMod(
	() => require('./workspace.tool') as typeof import('./workspace.tool'),
);

type DomainToolFactory = () => BuiltTool;

function getOrchestratorDomainToolFactories(
	context: InstanceAiContext,
): Array<[string, DomainToolFactory]> {
	const tools: Array<[string, DomainToolFactory]> = [
		...getSupportedWorkflowActions(context).map((action): [string, DomainToolFactory] => [
			WORKFLOW_TOOL_NAME_BY_ACTION[action],
			() => loadWorkflowsTool().createWorkflowTool(context, action),
		]),
		...EXECUTION_TOOL_ACTIONS.map((action): [string, DomainToolFactory] => [
			EXECUTION_TOOL_NAME_BY_ACTION[action],
			() => loadExecutionsTool().createExecutionTool(context, action),
		]),
		[
			DOMAIN_TOOL_IDS.LIST_CREDENTIALS,
			() => loadCredentialsTool().createListCredentialsTool(context),
		],
		[
			DOMAIN_TOOL_IDS.SEARCH_CREDENTIAL_TYPES,
			() => loadCredentialsTool().createSearchCredentialTypesTool(context),
		],
		[
			DOMAIN_TOOL_IDS.SETUP_CREDENTIALS,
			() => loadCredentialsTool().createSetupCredentialsTool(context),
		],
		[
			DOMAIN_TOOL_IDS.TEST_CREDENTIAL,
			() => loadCredentialsTool().createTestCredentialTool(context),
		],
		[
			DOMAIN_TOOL_IDS.DELETE_CREDENTIAL,
			() => loadCredentialsTool().createDeleteCredentialTool(context),
		],
		...DATA_TABLE_READ_TOOL_ACTIONS.map((action): [string, DomainToolFactory] => [
			DATA_TABLE_TOOL_NAME_BY_ACTION[action],
			() => loadDataTablesTool().createDataTableTool(context, action),
		]),
		[
			DOMAIN_TOOL_IDS.CHANGE_DATA_TABLES,
			() => loadChangeDataTablesTool().createChangeDataTablesTool(context),
		],
		...getSupportedWorkspaceActions(context).map((action): [string, DomainToolFactory] => [
			INSTANCE_TOOL_NAME_BY_ACTION[action],
			() => loadWorkspaceTool().createWorkspaceActionTool(context, action),
		]),
		[DOMAIN_TOOL_IDS.RESEARCH, () => loadResearchTool().createResearchTool(context)],
		[DOMAIN_TOOL_IDS.N8N_DOCS, () => loadN8nDocsTool().createN8nDocsTool(context)],
		[DOMAIN_TOOL_IDS.SEARCH_NODES, () => loadNodesTool().createSearchNodesTool(context)],
		[DOMAIN_TOOL_IDS.GET_NODE_TYPES, () => loadNodesTool().createGetNodeTypesTool(context)],
		[
			DOMAIN_TOOL_IDS.GET_NODE_PARAMETER_OPTIONS,
			() => loadNodesTool().createGetNodeParameterOptionsTool(context),
		],
		[DOMAIN_TOOL_IDS.EXECUTE_NODE, () => loadNodesTool().createExecuteNodeTool(context)],
		[
			DOMAIN_TOOL_IDS.SEARCH_MODELS,
			() =>
				loadSearchModelsTool().createSearchModelsTool(
					context.catalogFetch ?? context.modelFetch ?? fetch,
				),
		],
		[DOMAIN_TOOL_IDS.ASK_USER, () => loadAskUserTool().createAskUserTool()],
		[
			DOMAIN_TOOL_IDS.BUILD_WORKFLOW,
			() => loadBuildWorkflowTool().createBuildWorkflowTool(context),
		],
	];

	if (context.credentialDescriptionsEnabled === true) {
		tools.push([
			DOMAIN_TOOL_IDS.UPDATE_CREDENTIAL_DESCRIPTION,
			() => loadCredentialsTool().createUpdateCredentialDescriptionTool(context),
		]);
	}

	// Onboarding threads only: the tool ends the flow the host seeded, and the frontend restores
	// the chat chrome when it sees the call.
	if (context.onboardingThread) {
		tools.push([
			DOMAIN_TOOL_IDS.LEAVE_ONBOARDING,
			() => loadLeaveOnboardingTool().createLeaveOnboardingTool(),
		]);
	}

	// eval-config is flag-gated: the adapter only wires evaluationConfigService
	// when `088_config_evaluations` is on, so presence = expose the tool.
	if (context.evaluationConfigService) {
		tools.push([
			DOMAIN_TOOL_IDS.EVAL_CONFIG,
			() => loadEvalConfigTool().createEvalConfigTool(context),
		]);
	}

	// Same pattern: the adapter only wires mcpService when MCP access is enabled
	// instance-wide and the user is in the MCP-connections experiment. Orchestrator
	// only — sub-agents can't offer the user a connection.
	if (context.mcpService) {
		tools.push([
			DOMAIN_TOOL_IDS.MCP_SERVERS,
			() => loadMcpServersTool().createMcpServersTool(context),
		]);
	}

	// Orchestrator-only: sub-agents receive context via briefings, and cross-thread
	// reads stay with the agent the user talks to. The adapter only wires
	// conversationHistoryService when the run has a bound project.
	if (context.conversationHistoryService) {
		tools.push([
			DOMAIN_TOOL_IDS.CONVERSATION_HISTORY,
			() => loadConversationHistoryTool().createConversationHistoryTool(context),
		]);
	}

	// Same pattern: the adapter wires `activityService` only when the reader is enabled, so
	// presence is the flag as far as the tool layer is concerned. Orchestrator only, because the
	// block that hands the agent ids to expand rides the orchestrator's turn.
	if (context.activityService) {
		tools.push([DOMAIN_TOOL_IDS.ACTIVITY, () => loadActivityTool().createActivityTool(context)]);
	}

	if (context.agentContextService) {
		tools.push([
			DOMAIN_TOOL_IDS.AGENT_CONTEXT,
			() =>
				loadAgentContextTool().createAgentContextTool({
					reader: context.agentContextService!,
					resolveDefaultAgentId: async () => (await resolveAgentBuilderTarget(context))?.agentId,
					logger: context.logger,
				}),
		]);
	}

	// Orchestrator only. It reads the Agents through the same reader as `agent-context`, so it
	// is there on the same condition, and not for a read-only branch, which does no work for the user.
	if (context.agentContextService && !context.branchReadOnly) {
		tools.push([
			DOMAIN_TOOL_IDS.SUGGEST_AGENT_HANDOFF,
			() =>
				loadSuggestAgentHandoffTool().createSuggestAgentHandoffTool({
					reader: context.agentContextService!,
				}),
		]);
	}

	const { agentArchiveService } = context;
	if (agentArchiveService && !context.branchReadOnly) {
		tools.push([
			DOMAIN_TOOL_IDS.ARCHIVE_AGENT,
			() => loadArchiveAgentTool().createArchiveAgentTool(agentArchiveService),
		]);
	}

	// Presence is the gate, as with activity: the adapter wires `aiPreferenceService`
	// only when saved preferences are enabled for this user.
	if (context.aiPreferenceService) {
		tools.push([
			DOMAIN_TOOL_IDS.SAVE_USER_PREFERENCE,
			() => loadSaveUserPreferenceTool().createSaveUserPreferenceTool(context),
		]);
	}

	// The report is agent-written text, so it is not sent when the instance does not share data.
	if (context.agentFeedbackService && context.allowSendingParameterValues !== false) {
		tools.push([
			DOMAIN_TOOL_IDS.SEND_FEEDBACK,
			() => loadSendFeedbackTool().createSendFeedbackTool(context),
		]);
	}

	if (context.skillService) {
		tools.push([DOMAIN_TOOL_IDS.SKILLS, () => loadSkillsTool().createSkillsTool(context)]);
	}

	if (context.appService) {
		for (const action of APP_TOOL_ACTIONS) {
			tools.push([
				APP_TOOL_NAME_BY_ACTION[action],
				() => loadAppsTool().createAppTool(context, action),
			]);
		}
	}

	// The adapter wires the service only when the module is on and the flag gives the user the
	// variant `test`, so presence is the gate.
	if (context.customMcpServerService) {
		tools.push([
			DOMAIN_TOOL_IDS.CUSTOM_MCP_SERVERS,
			() => loadCustomMcpServersTool().createCustomMcpServersTool(context),
		]);
	}

	// Registered on every turn, with or without files, so the tool list, which
	// leads the cached prompt prefix, stays the same for the whole thread.
	const { storedFiles } = context;
	tools.push([
		DOMAIN_TOOL_IDS.PARSE_FILE,
		storedFiles
			? () => loadParseFileTool().createParseStoredFileTool(storedFiles)
			: () => loadParseFileTool().createParseFileTool(context),
	]);

	// The host sets `list` only when the sandbox files feature is on, so it stays the same for the thread.
	const listFiles = storedFiles?.list?.bind(storedFiles);
	if (storedFiles && listFiles) {
		tools.push([
			DOMAIN_TOOL_IDS.LIST_FILES,
			() => loadListFilesTool().createListFilesTool(listFiles),
		]);
	}
	// The tool cannot tell the model whether it sees a file without the model's file types.
	const canView = storedFiles?.canView?.bind(storedFiles);
	if (storedFiles && listFiles && canView) {
		const read = storedFiles.read.bind(storedFiles);
		tools.push([
			DOMAIN_TOOL_IDS.VIEW_FILE,
			() => loadViewFileTool().createViewFileTool({ read, canView }),
		]);
	}

	// The host sets `sandboxFiles` only when the sandbox files feature is on. With
	// stored files and the sandbox, it stays the same for the thread, so the tool list does too.
	const { workspace, sandboxFiles } = context;
	if (storedFiles && workspace && sandboxFiles) {
		tools.push([
			DOMAIN_TOOL_IDS.IMPORT_FILES,
			() => loadImportFilesTool().createImportFilesTool(context, storedFiles, sandboxFiles),
		]);
	}
	if (workspace && sandboxFiles) {
		tools.push([
			DOMAIN_TOOL_IDS.SHARE_FILES,
			() => loadShareFilesTool().createShareFilesTool(context, sandboxFiles),
		]);
	}

	return tools;
}

/** Returns only the native domain tool names active for this request. */
export function getActiveOrchestratorDomainToolNames(context: InstanceAiContext): Set<string> {
	return new Set(getOrchestratorDomainToolFactories(context).map(([name]) => name));
}

/** Creates the native n8n domain tools available to the orchestrator. */
export function createOrchestratorDomainTools(context: InstanceAiContext): InstanceAiToolRegistry {
	const tools: Array<[string, BuiltTool]> = getOrchestratorDomainToolFactories(context).map(
		([name, createTool]) => [name, createTool()],
	);

	return createToolRegistry(tools);
}

/**
 * Creates orchestration-only tools (task control, verification).
 * These tools are given to the orchestrator agent but never to sub-agents.
 */
export function createOrchestrationTools(context: OrchestrationContext): InstanceAiToolRegistry {
	const tools: Array<[string, BuiltTool]> = [];
	tools.push([
		ORCHESTRATION_TOOL_IDS.TASK_CONTROL,
		loadTaskControlTool().createTaskControlTool(context),
	]);

	if (context.workflowTaskService) {
		tools.push([
			ORCHESTRATION_TOOL_IDS.REPORT_VERIFICATION_VERDICT,
			loadReportVerificationVerdictTool().createReportVerificationVerdictTool(context),
		]);
	}

	if (context.workflowTaskService && context.domainContext) {
		tools.push([
			ORCHESTRATION_TOOL_IDS.VERIFY_BUILT_WORKFLOW,
			loadVerifyBuiltWorkflowTool().createVerifyBuiltWorkflowTool(context),
		]);
		tools.push([
			ORCHESTRATION_TOOL_IDS.APPLY_WORKFLOW_CREDENTIALS,
			loadApplyWorkflowCredentialsTool().createApplyWorkflowCredentialsTool(context),
		]);
	}

	const builderDelegate = context.domainContext?.builderDelegate;
	if (builderDelegate) {
		tools.push([
			ORCHESTRATION_TOOL_IDS.SELECT_AGENT,
			loadSelectAgentTool().createSelectAgentTool(context),
		]);
		for (const tool of loadAgentBuilderTools().createAgentBuilderTools(context, builderDelegate)) {
			tools.push([tool.name, tool]);
		}
	}

	// Presence is the gate: the host sets it only when this run can use the cloud browser.
	if (context.startCloudBrowserTask) {
		tools.push([
			ORCHESTRATION_TOOL_IDS.START_CLOUD_BROWSER_TASK,
			loadStartCloudBrowserTaskTool().createStartCloudBrowserTaskTool(
				context.startCloudBrowserTask,
			),
		]);
	}

	if (context.domainContext?.agentPreviewSession && context.domainContext?.resolvePreviewSession) {
		tools.push([
			ORCHESTRATION_TOOL_IDS.GET_SESSION,
			loadGetSessionTool().createGetSessionTool(context),
		]);
	}

	return createToolRegistry(tools);
}
