/* eslint-disable @typescript-eslint/no-unsafe-member-access */

import type { PushMessage, PushType } from '@n8n/api-types';
import { Logger, ModuleRegistry } from '@n8n/backend-common';
import { SsrfProtectionService } from '@n8n/backend-network';
import {
	CodeExecutionBackend,
	EventService,
	UrlService,
	RuntimeCredentialProxyService,
	WorkflowPublishedDataService,
	toCodeTaskRequest,
	WorkflowVersionedSettingsService,
} from '@n8n/backend-services';
import { ExecutionsConfig, GlobalConfig, SsrfProtectionConfig, WorkflowsConfig } from '@n8n/config';
import { Time } from '@n8n/constants';
import { ExecutionRepository, WorkflowRepository } from '@n8n/db';
import type { PolicyCleared } from '@n8n/decorators';
import { Container } from '@n8n/di';
import type { JSONSchema7 } from 'json-schema';
import {
	type ExecutionLifecycleHooks,
	ExternalSecretsProxy,
	StorageConfig,
	WorkflowExecute,
} from 'n8n-core';
import type {
	AiEvent,
	ExecuteAgentData,
	ExecuteAgentInvocationContext,
	ExecuteAgentSource,
	ExecuteAgentWorkflowContext,
	ExecuteWorkflowData,
	ExecuteWorkflowOptions,
	ExecutionBlockedReason,
	ExecutionError,
	ExecutionStatus,
	IDataObject,
	IExecuteData,
	IWorkflowExecutionTelemetryMetadata,
	IExecuteWorkflowInfo,
	INode,
	INodeExecutionData,
	INodeParameters,
	IRun,
	IRunExecutionData,
	IWorkflowBase,
	IWorkflowExecuteAdditionalData,
	IWorkflowExecutionDataProcess,
	IWorkflowSettings,
	RelatedExecution,
	WorkflowExecuteMode,
} from 'n8n-workflow';
import {
	ManualExecutionCancelledError,
	SystemShutdownExecutionCancelledError,
	Workflow,
	createRunExecutionData,
	isTriggerNodeType,
	mergeRunsPerBranch,
	collectSubWorkflowOutput,
	getSubWorkflowOutputPolicy,
	attachDynamicCredentialsUsage,
	summarizeDynamicCredentialsUsage,
	attachSubWorkflowRedaction,
	summarizeSubWorkflowRedaction,
} from 'n8n-workflow';
import { OperationalError, UnexpectedError, UserError } from '@n8n/errors';

import type { PrepareWorkflowAgentForEval } from './modules/agents/evaluation/agent-evaluation.contracts';
import type { WorkflowAgentRunOptions } from './modules/agents/agent-workflow-execution.service';
import { createWorkflowAgentStreamObserver } from './modules/agents/workflow-agent-stream';

import { ActiveExecutions } from '@/active-executions';
import { BinaryDataAccessService } from '@/binary-data/binary-data-access.service';
import { CredentialsHelper } from '@/credentials-helper';
import { PreExecuteBlockedError } from '@/errors/pre-execute-blocked.error';
import type { AiEventPayload } from '@/events/maps/ai.event-map';
import { getLifecycleHooksForSubExecutions } from '@/execution-lifecycle/execution-lifecycle-hooks';
import { ledgerEndedFactsForRun } from '@/execution-lifecycle/shared/shared-hook-functions';
import { ExecutionPersistence } from '@/executions/execution-persistence';
import { isManualOrChatExecution } from '@/executions/execution.utils';
import { FailedRunFactory } from '@/executions/failed-run-factory';
import {
	CredentialsPermissionChecker,
	SubworkflowPolicyChecker,
	WorkflowPreExecute,
} from '@/executions/pre-execution-checks';
import type { UpdateExecutionPayload } from '@/interfaces';
import { NodeTypes } from '@/node-types';
import { Push } from '@/push';
import { SubExecutionTracker } from '@/scaling/sub-execution-tracker';
import { getExecutionOrigin } from '@/telemetry/execution-origin';
import { findSubworkflowStart } from '@/utils';
import { buildSubWorkflowError } from '@/utils/sub-workflow-error';
import * as WorkflowHelpers from '@/workflow-helpers';
import { DeprecatedNodesValidationService } from '@/workflows/deprecated-nodes-validation.service';
import { getWorkflowProjectDetailsSafe } from '@/workflows/utils';

export function getRunData(
	workflowData: IWorkflowBase,
	inputData?: INodeExecutionData[],
	parentExecution?: RelatedExecution,
	binaryDataAccess?: string[],
): IWorkflowExecutionDataProcess {
	const mode = 'integrated';

	const startingNode = findSubworkflowStart(workflowData.nodes);

	// Always start with empty data if no inputData got supplied
	inputData = inputData || [
		{
			json: {},
		},
	];

	// Initialize the incoming data
	const nodeExecutionStack: IExecuteData[] = [];
	nodeExecutionStack.push({
		node: startingNode,
		data: {
			main: [inputData],
		},
		metadata: { parentExecution },
		source: null,
	});

	const runExecutionData = createRunExecutionData({
		binaryDataAccess,
		startData: {
			triggerNodeType: isTriggerNodeType(startingNode.type) ? startingNode.type : null,
		},
		executionData: {
			nodeExecutionStack,
		},
		parentExecution,
	});

	return {
		binaryDataAccess,
		executionMode: mode,
		executionData: runExecutionData,
		workflowData,
	};
}

/**
 * Validates a workflow ID and converts finite numbers to strings before the database query.
 * Node expressions can evaluate to empty strings, null, legacy integer IDs, or non-string values.
 */
function normalizeWorkflowId(workflowId: unknown, parentWorkflowId: string): string {
	if (
		workflowId === null ||
		workflowId === undefined ||
		(typeof workflowId === 'string' && workflowId.trim() === '')
	) {
		throw new UserError(
			'Workflow ID is empty. Select a sub-workflow or check the workflow ID expression.',
			{
				extra: { workflowId, parentWorkflowId },
			},
		);
	}

	if (typeof workflowId === 'number' && Number.isFinite(workflowId)) {
		return String(workflowId);
	}

	if (typeof workflowId !== 'string') {
		throw new UserError(
			'Workflow ID is invalid. Select a sub-workflow or check the workflow ID expression.',
			{
				extra: {
					workflowId:
						typeof workflowId === 'bigint' || typeof workflowId === 'symbol'
							? String(workflowId)
							: workflowId,
					parentWorkflowId,
				},
			},
		);
	}

	return workflowId;
}

/**
 * Fetches workflow from database or returns provided code.
 * Shared helper for getDraftWorkflowData and getPublishedWorkflowData.
 */
async function fetchWorkflowData(
	workflowInfo: IExecuteWorkflowInfo,
	parentWorkflowId: string,
	parentWorkflowSettings?: IWorkflowSettings,
) {
	if (workflowInfo.id === undefined && workflowInfo.code === undefined) {
		throw new UserError(
			'No information about the workflow to execute found. Please provide either the "id" or "code"!',
			{
				extra: { parentWorkflowId },
			},
		);
	}

	if (workflowInfo.id !== undefined) {
		const workflowId = normalizeWorkflowId(workflowInfo.id, parentWorkflowId);

		const workflowFromDb = await Container.get(WorkflowRepository).get(
			{ id: workflowId },
			{ relations: ['activeVersion', 'tags'] },
		);

		if (workflowFromDb === undefined || workflowFromDb === null) {
			throw new UserError(`Workflow "${workflowId}" does not exist.`, {
				extra: { workflowId, parentWorkflowId },
			});
		}

		return workflowFromDb;
	} else {
		const workflowData = workflowInfo.code;
		if (workflowData) {
			// The save-time check does not see inline JSON, so it runs here.
			Container.get(DeprecatedNodesValidationService).validateOnCreate(
				workflowData.nodes ?? [],
				parentWorkflowId,
			);
			WorkflowHelpers.validateWorkflowStructure(workflowData);
			// An inline sub-workflow is part of the parent that embeds it, not a
			// workflow of its own, so it runs under the parent workflow's id.
			workflowData.id = parentWorkflowId;
			workflowData.settings ??= parentWorkflowSettings;
		}
		return workflowData;
	}
}

/**
 * Loads draft workflow data for sub-workflow execution.
 * Used for manual/chat executions to allow iterating on sub-workflows without publishing.
 * Always uses the draft version (nodes/connections from WorkflowEntity).
 */
export async function getDraftWorkflowData(
	workflowInfo: IExecuteWorkflowInfo,
	parentWorkflowId: string,
	parentWorkflowSettings?: IWorkflowSettings,
): Promise<IWorkflowBase> {
	const workflowData = await fetchWorkflowData(
		workflowInfo,
		parentWorkflowId,
		parentWorkflowSettings,
	);
	return workflowData!;
}

/**
 * Loads published workflow data for sub-workflow execution.
 * Used for production executions - requires the workflow to have an active (published) version.
 * Uses nodes/connections from the activeVersion in WorkflowHistory.
 */
export async function getPublishedWorkflowData(
	workflowInfo: IExecuteWorkflowInfo,
	parentWorkflowId: string,
	parentWorkflowSettings?: IWorkflowSettings,
): Promise<IWorkflowBase> {
	// For a workflow loaded from the database, read the published version from the
	// workflow_published_version table when the publication service is enabled.
	// (Inline code is returned as-is below.)
	//
	// TODO(CAT-3202): clean up the workflow data fetching
	if (
		workflowInfo.id !== undefined &&
		Container.get(WorkflowsConfig).useWorkflowPublicationService
	) {
		const workflowId = normalizeWorkflowId(workflowInfo.id, parentWorkflowId);

		const publishedData = await Container.get(
			WorkflowPublishedDataService,
		).getPublishedWorkflowData(workflowId);
		if (publishedData === null) {
			const exists = await Container.get(WorkflowRepository).existsBy({ id: workflowId });
			if (!exists) {
				throw new UserError(`Workflow "${workflowId}" does not exist.`, {
					extra: { workflowId, parentWorkflowId },
				});
			}

			throw new OperationalError('Workflow is not active and cannot be executed.', {
				extra: { workflowId, parentWorkflowId },
			});
		}
		return {
			...publishedData.workflow,
			versionId: publishedData.publishedVersion.versionId,
			nodes: publishedData.publishedVersion.nodes,
			connections: publishedData.publishedVersion.connections,
			settings: Container.get(WorkflowVersionedSettingsService).forPublishedRun(
				publishedData.workflow.settings,
				publishedData.publishedVersion,
			),
		};
	}

	const workflowData = await fetchWorkflowData(
		workflowInfo,
		parentWorkflowId,
		parentWorkflowSettings,
	);

	// If workflow was provided as code, return as-is
	if (workflowInfo.code !== undefined) {
		return workflowData!;
	}

	// For workflows from database, ensure active version exists and use it
	if (workflowData && 'activeVersion' in workflowData && workflowData.activeVersion) {
		return {
			...workflowData,
			versionId: workflowData.activeVersion.versionId,
			nodes: workflowData.activeVersion.nodes,
			connections: workflowData.activeVersion.connections,
			settings: Container.get(WorkflowVersionedSettingsService).forPublishedRun(
				workflowData.settings,
				workflowData.activeVersion,
			),
		};
	}

	throw new OperationalError('Workflow is not active and cannot be executed.', {
		extra: { workflowId: workflowData?.id ?? String(workflowInfo.id), parentWorkflowId },
	});
}

/**
 * Determines a workflow's deadline given its start time, its settings
 * and global execution config.
 */
function determineWorkflowDeadline(
	startTime: number,
	workflowSettings: IWorkflowSettings | undefined,
	executionsConfig: ExecutionsConfig,
): number | undefined {
	const effectiveMaxTimeout =
		executionsConfig.maxTimeout > 0 ? executionsConfig.maxTimeout : Infinity;

	if (workflowSettings?.executionTimeout !== undefined) {
		// A defined timeout of <= 0 means the workflow's own timeout is explicitly
		// disabled, so it runs unbounded rather than falling back to the global
		// default. Otherwise it is clamped to the configurable maximum. This mirrors
		// the main-workflow path in workflow-runner.ts and job-processor.ts.
		if (workflowSettings.executionTimeout <= 0) {
			return undefined;
		}
		return (
			startTime +
			Math.min(workflowSettings.executionTimeout, effectiveMaxTimeout) * Time.seconds.toMilliseconds
		);
	}
	if (executionsConfig.timeout > 0) {
		return (
			startTime +
			Math.min(executionsConfig.timeout, effectiveMaxTimeout) * Time.seconds.toMilliseconds
		);
	}
	return undefined;
}

/**
 * Resolves a sub-workflow deadline depending on its parent.
 */
function resolveSubworkflowDeadline(
	subWorkflowDeadline: number | undefined,
	parentDeadline: number | undefined,
	doNotWaitToFinish: boolean | undefined,
): number | undefined {
	if (doNotWaitToFinish) {
		return subWorkflowDeadline;
	}
	if (parentDeadline !== undefined && subWorkflowDeadline !== undefined) {
		return Math.min(parentDeadline, subWorkflowDeadline);
	}
	return parentDeadline ?? subWorkflowDeadline;
}

/**
 * Executes the workflow with the given ID
 */
export async function executeWorkflow(
	workflowInfo: IExecuteWorkflowInfo,
	additionalData: IWorkflowExecuteAdditionalData,
	options: ExecuteWorkflowOptions,
): Promise<ExecuteWorkflowData> {
	const activeExecutions = Container.get(ActiveExecutions);

	// Use draft sub-workflows for manual/chat executions to enable
	// iterating on sub-workflows without requiring them to be published.
	// A nested sub-workflow's own parent runs as 'integrated', so read the mode
	// of the root execution: every level below a manual run uses drafts.
	const useDraftVersion = isManualOrChatExecution(
		additionalData.rootExecutionMode ?? options.executionMode,
	);

	const workflowData =
		options.loadedWorkflowData ??
		(useDraftVersion
			? await getDraftWorkflowData(
					workflowInfo,
					options.parentWorkflowId,
					options.parentWorkflowSettings,
				)
			: await getPublishedWorkflowData(
					workflowInfo,
					options.parentWorkflowId,
					options.parentWorkflowSettings,
				));

	const runData =
		options.loadedRunData ??
		getRunData(workflowData, options.inputData, options.parentExecution, options.binaryDataAccess);

	if (runData.executionData) {
		runData.executionData.subWorkflowOutput ??= getSubWorkflowOutputPolicy(
			workflowData.nodes,
			options.returnLastRunOnly ?? false,
		);
		runData.executionData.rootExecutionMode ??=
			additionalData.rootExecutionMode ?? options.executionMode;
	}

	const { OwnershipService } = await import('@/services/ownership.service.js');
	const { projectId, projectName, projectType } = await getWorkflowProjectDetailsSafe(
		Container.get(OwnershipService),
		workflowData.id,
	);

	let admission: PolicyCleared<'executionAdmission'>;
	try {
		({ admission } = await Container.get(WorkflowPreExecute).run(
			workflowData,
			runData.executionMode,
			runData.source,
			undefined,
			projectId,
			projectType,
		));
	} catch (error) {
		throw PreExecuteBlockedError.unwrap(error);
	}

	const executionId = await activeExecutions.addNewRun({ ...runData, projectId }, admission);

	Container.get(EventService).emit('workflow-executed', {
		user: additionalData.userId ? { id: additionalData.userId } : undefined,
		workflowId: workflowData.id,
		workflowName: workflowData.name,
		executionId,
		projectId,
		projectName,
		source: 'integrated',
	});

	// A sub-workflow loaded from inline JSON / file / URL (source other than a
	// stored database workflow) carries no project of its own. Its credentials
	// must be evaluated against the triggering user, not the parent's project.
	const isInlineSubworkflow = workflowInfo.code !== undefined && workflowInfo.id === undefined;

	const subExecutionTracker = Container.get(SubExecutionTracker);
	subExecutionTracker.addSubExecution(executionId, options.parentExecution?.executionId);

	const executionPromise = startExecution(
		additionalData,
		options,
		executionId,
		runData,
		workflowData,
		isInlineSubworkflow,
	).finally(() => subExecutionTracker.removeSubExecution(executionId));

	if (options.doNotWaitToFinish) {
		// Nothing awaits a detached sub-workflow. `startExecution` stores its failure, or logs
		// an error when it cannot.
		executionPromise.catch((error: Error) => {
			Container.get(Logger).debug('Detached sub-workflow execution failed', {
				executionId,
				workflowId: workflowData.id,
				error,
			});
		});
		return { executionId, data: [null] };
	}

	return await executionPromise;
}

/** Workflows that already use agent nodes still load, so fail clearly when the module is off. */
function assertAgentsModuleActive() {
	if (!Container.get(ModuleRegistry).isActive('agents')) {
		throw new UserError(
			'Agents are disabled on this instance. Ask an instance admin to enable the agents module.',
		);
	}
}

/**
 * Executes an agent — a saved one by ID, or an inline definition embedded in
 * the calling node's parameters.
 */
export async function executeAgent(
	source: ExecuteAgentSource,
	message: string,
	executionId: string,
	threadId: string,
	additionalData: IWorkflowExecuteAdditionalData,
	executionMode: WorkflowExecuteMode,
	outputSchema?: JSONSchema7,
	workflowContext?: ExecuteAgentWorkflowContext,
	invocationContext?: ExecuteAgentInvocationContext,
	prepareForEval?: PrepareWorkflowAgentForEval,
): Promise<ExecuteAgentData> {
	assertAgentsModuleActive();

	const telemetryUserId = additionalData.userId;
	let projectId = additionalData.projectId;

	// Trigger-fired and webhook executions build `additionalData` without a
	// `projectId` (see `getBase` callers in `active-workflow-manager`,
	// `webhooks/*`, `scaling/job-processor`). Resolve it from the workflow's
	// owning project so the agent runs under the correct project scope.
	if (!projectId && additionalData.workflowId) {
		const { OwnershipService } = await import('@/services/ownership.service.js');
		const ownershipService = Container.get(OwnershipService);
		const project = await ownershipService.getWorkflowProjectCached(additionalData.workflowId);
		projectId = project.id;
	}

	if (!projectId) {
		throw new UnexpectedError(
			'Cannot execute agent without a projectId or workflowId in additional data',
		);
	}

	const { AgentWorkflowExecutionService } = await import(
		'@/modules/agents/agent-workflow-execution.service.js'
	);
	const agentWorkflowExecutionService = Container.get(AgentWorkflowExecutionService);
	const streamObserver = invocationContext
		? createWorkflowAgentStreamObserver({
				additionalData,
				executionId,
				invocation: invocationContext,
			})
		: undefined;
	const runOptions: [] | [WorkflowAgentRunOptions] =
		streamObserver || prepareForEval ? [{ streamObserver, prepareForEval }] : [];
	if (!additionalData.workflowId) {
		throw new UnexpectedError('Cannot execute agent without a workflowId in additional data');
	}

	const scopedThreadId = `workflow:project-${projectId}:${threadId}`;
	// Eval runs grade what was built, so they run the draft, as a manual run does.
	const useDraftVersion = prepareForEval !== undefined || isManualOrChatExecution(executionMode);

	if (source.inlineAgent) {
		return await agentWorkflowExecutionService.executeInlineForWorkflow(
			source.inlineAgent,
			message,
			executionId,
			scopedThreadId,
			projectId,
			telemetryUserId,
			useDraftVersion ? 'test' : 'production',
			outputSchema,
			workflowContext,
			...runOptions,
		);
	}

	const { hashAgentSandboxPrincipal } = await import('@/modules/agents/agent-sandbox-principal.js');
	const sandboxScope =
		workflowContext?.hasCallerSessionId === true
			? {
					principalHash: hashAgentSandboxPrincipal({
						type: 'project-session',
						projectId,
						sessionId: threadId,
					}),
				}
			: {
					principalHash: hashAgentSandboxPrincipal({
						type: 'workflow-execution',
						workflowId: additionalData.workflowId,
						executionId,
					}),
				};

	// A guardrail check execution must not re-enter the agent it guards: the
	// nested turn would run the same check workflow again before its tool
	// calls, without bound. Best-effort — an unreadable execution record
	// allows the call.
	if (additionalData.getRunExecutionData) {
		const { GUARDRAIL_CHECK_FOR_KEY } = await import(
			'@/modules/agents/tools/workflow-guardrail-check.js'
		);
		const runData = await Promise.resolve(additionalData.getRunExecutionData(executionId)).catch(
			() => undefined,
		);
		if (runData?.resultData?.metadata?.[GUARDRAIL_CHECK_FOR_KEY] === source.agentId) {
			throw new UserError(
				'This agent is already running this workflow as a guardrail check. Remove the "Message an Agent" call to this agent from the guardrail check workflow.',
			);
		}
	}

	const result = await agentWorkflowExecutionService.executeForWorkflow(
		source.agentId,
		message,
		executionId,
		scopedThreadId,
		projectId,
		telemetryUserId,
		useDraftVersion,
		outputSchema,
		workflowContext,
		sandboxScope,
		...runOptions,
	);

	// Callers see the session id they supplied (or the derived per-call id), so
	// feeding the output back into the node's Session ID continues the same
	// conversation instead of re-prefixing. The scoped thread key stays
	// internal, surfaced only as `session.threadId` for session deep links.
	return result.session
		? { ...result, session: { ...result.session, sessionId: threadId } }
		: result;
}

async function listAgents(userId: string): Promise<Array<{ id: string; name: string }>> {
	assertAgentsModuleActive();

	// Executions check the Settings > Agents switch in the agents services. The listing must too.
	const { AgentsSettingsService } = await import('@/modules/agents/agents-settings.service.js');
	await Container.get(AgentsSettingsService).assertEnabled();

	const { AgentsService } = await import('@/modules/agents/agents.service.js');
	const agentsService = Container.get(AgentsService);
	// Only published agents are runnable from a published workflow.
	// But unpublished agents may be called from manual workflow executions (e.g. during development), so they are included in the list as well.
	const agents = await agentsService.findByUser(userId);
	return agents.map((agent) => ({
		id: agent.id,
		name: agent.name,
	}));
}

/**
 * Whether the sub-workflow's `Execute Workflow Trigger` wants the legacy single-run output.
 * v1.2+ triggers always opt into the new merged-runs default;
 * pre-1.2 triggers can opt in via the `returnOutput` parameter
 * and otherwise stay on `lastRunOnly` for backward compatibility.
 * Sub-workflows without an `Execute Workflow Trigger` keep the legacy output too.
 * See n8n-io/n8n#9989
 */
export function triggerReturnsLastRunOnly(nodes: INode[]): boolean {
	const trigger = nodes.find((node) => node.type === 'n8n-nodes-base.executeWorkflowTrigger');
	const triggerVersion = trigger?.typeVersion ?? 1;
	return triggerVersion < 1.2 && trigger?.parameters?.returnOutput !== 'allRuns';
}

/**
 * Returns the items the parent workflow gets back from the sub-workflow's last node.
 * By default, items from every run of the terminal node are concatenated per output branch.
 * The trigger declares its preference.
 * The caller can additionally force the legacy single-run output via `returnLastRunOnly`
 * (used by LangChain tool/retriever callers that need a single-answer output).
 * Pinned data on the last node always wins in manual mode.
 * See n8n-io/n8n#9989.
 */
export function buildSubWorkflowOutput(
	data: IRun,
	workflowNodes: INode[],
	callerReturnsLastRunOnly: boolean,
): Array<INodeExecutionData[] | null> {
	const lastRunOnly = callerReturnsLastRunOnly || triggerReturnsLastRunOnly(workflowNodes);
	const runs = WorkflowHelpers.getLastExecutedNodeRuns(data);
	const { lastNodeExecuted, pinData = {} } = data.data.resultData;
	const manualPinDataOverride =
		data.mode === 'manual' &&
		lastNodeExecuted !== undefined &&
		pinData[lastNodeExecuted] !== undefined;

	if (!lastRunOnly && runs.length > 0 && !manualPinDataOverride) {
		return mergeRunsPerBranch(runs);
	}
	return WorkflowHelpers.getLastExecutedNodeData(data)?.data?.main ?? [null];
}

/**
 * Stop an awaited sub-workflow when its parent is cancelled.
 *
 * Returns a function that removes the listener.
 */
function cancelWithParent(parentSignal: AbortSignal | undefined, executionId: string) {
	if (!parentSignal) return () => {};

	const stop = () =>
		Container.get(ActiveExecutions).stopExecution(
			executionId,
			new ManualExecutionCancelledError(executionId),
		);

	if (parentSignal.aborted) {
		stop();
		return () => {};
	}

	parentSignal.addEventListener('abort', stop, { once: true });
	return () => parentSignal.removeEventListener('abort', stop);
}

async function startExecution(
	additionalData: IWorkflowExecuteAdditionalData,
	options: ExecuteWorkflowOptions,
	executionId: string,
	runData: IWorkflowExecutionDataProcess,
	workflowData: IWorkflowBase,
	isInlineSubworkflow = false,
): Promise<ExecuteWorkflowData> {
	const nodeTypes = Container.get(NodeTypes);
	const activeExecutions = Container.get(ActiveExecutions);
	const executionRepository = Container.get(ExecutionRepository);

	const workflowName = workflowData ? workflowData.name : undefined;
	const workflow = new Workflow({
		id: workflowData.id,
		name: workflowName,
		nodes: workflowData.nodes,
		connections: workflowData.connections,
		active: workflowData.activeVersionId !== null,
		nodeTypes,
		staticData: workflowData.staticData,
		settings: workflowData.settings,
	});

	const startTime = Date.now();
	// A "library" sub-workflow can opt out of passing its own redaction to its caller. What it
	// received from its own sub-workflows always passes up.
	const includeOwn = workflowData.settings?.redactCallerExecutions !== false;

	// Reported to the caller so its redaction covers this run's output: the parent's own
	// nodes do not reference these credentials.
	const workflowCredentialIds = Container.get(
		CredentialsPermissionChecker,
	).getCredentialIdsForNodes(workflowData.nodes);

	// A failed sub-workflow returns an error, not a result. Attach to the error the private
	// credentials that the sub-workflow used and the channels that it redacts. The parent reads
	// them in `BaseExecuteContext.executeWorkflow`, also when its node continues on fail.
	const buildErrorForParent = (
		error: unknown,
		executionData: IRunExecutionData | undefined,
	): Error =>
		attachSubWorkflowRedaction(
			attachDynamicCredentialsUsage(
				buildSubWorkflowError(error, workflow, {
					executionId,
					workflowId: workflowData.id,
				}),
				summarizeDynamicCredentialsUsage(executionData, workflowCredentialIds),
			),
			summarizeSubWorkflowRedaction(executionData, { includeOwn }),
		);

	let hooks: ExecutionLifecycleHooks | undefined;
	// Why the run stopped, while no node of the sub-workflow can have run.
	let blockedReason: ExecutionBlockedReason | undefined = 'startFailed';
	// A draining worker refused the run, so it ends as canceled, not failed.
	let isRefusedForShutdown = false;

	let data;
	try {
		/**
		 * A subworkflow execution in queue mode is not enqueued, but rather runs in the
		 * same worker process as the parent execution. Hence ensure the subworkflow
		 * execution is marked as started as well.
		 */
		await executionRepository.setRunning(executionId);

		// The hooks read this object when the run ends, so the credential check
		// below can still fill it in.
		const origin = getExecutionOrigin(runData);
		const telemetryMetadata: IWorkflowExecutionTelemetryMetadata = origin ? { origin } : {};
		hooks = getLifecycleHooksForSubExecutions(
			runData.executionMode,
			executionId,
			workflowData,
			additionalData.userId,
			options.parentExecution,
			undefined,
			undefined,
			telemetryMetadata,
			runData.source,
		);

		// The original mode of the whole run tree: a sub-workflow's own
		// `WorkflowExecute` always runs as 'integrated'. Same pattern as
		// `credentials-helper`.
		const rootExecutionMode = additionalData.rootExecutionMode ?? options.executionMode;

		// A refused caller must not start executions in this workflow's project.
		blockedReason = 'policy';
		await Container.get(SubworkflowPolicyChecker).check(
			workflow,
			options.parentWorkflowId,
			options.node,
			additionalData.userId,
		);
		blockedReason = 'credentialAccess';

		if (isInlineSubworkflow && additionalData.userId && isUserInitiated(rootExecutionMode)) {
			// Inline sub-workflow triggered by a specific user: its credentials were
			// never vetted against that user (they live only in the parameter JSON),
			// so validate them against the user rather than the parent's project.
			//
			// Gated on the run being user-initiated, not merely on a user being
			// present. Triggered runs now carry the publishing user for attribution,
			// and that must not silently swap this project check for a user check —
			// an ordinary project credential has to keep working on a schedule even
			// if the publisher's own access to it has since changed.
			await Container.get(CredentialsPermissionChecker).checkForUser(
				additionalData.userId,
				workflowData.nodes,
			);
		} else {
			// A stored sub-workflow is checked against its own project, as before. The
			// acting user rides along only for what that project does not carry: a
			// credential reachable personally has to stay runnable by the person it
			// belongs to, one level down as much as at the top.
			const { personalCredentialsCount } = await Container.get(CredentialsPermissionChecker).check(
				workflowData.id,
				workflowData.nodes,
				additionalData.userId,
			);
			telemetryMetadata.personalCredentialsCount = personalCredentialsCount;
		}
		blockedReason = 'startFailed';

		// Create new additionalData to have different workflow loaded and to call
		// different webhooks
		const workflowSettings = workflowData.settings;
		const additionalDataIntegrated = await getBase({
			// The acting user crosses the boundary in both cases. Dropping it on a
			// stored sub-workflow skipped the user check for any inline sub-workflow
			// nested inside one: the inline branch below tests `additionalData.userId`,
			// so an empty user sent it to the project check instead — and an inline
			// sub-workflow has no project of its own to check against.
			userId: additionalData.userId,
			workflowId: workflowData.id,
			workflowSettings,
		});
		additionalDataIntegrated.hooks = hooks;
		additionalDataIntegrated.executionId = executionId;
		additionalDataIntegrated.parentCallbackManager = options.parentCallbackManager;

		// Make sure we pass on the original executeWorkflow function we received
		// This one already contains changes to talk to parent process
		// and get executionID from `activeExecutions` running on main process
		additionalDataIntegrated.executeWorkflow = additionalData.executeWorkflow;
		additionalDataIntegrated.executeAgent = additionalData.executeAgent;
		additionalDataIntegrated.listAgents = additionalData.listAgents;
		// Propagate the root execution mode so nested subworkflows retain the original
		// mode (e.g. 'manual') even though their own WorkflowExecute runs as 'integrated'
		additionalDataIntegrated.rootExecutionMode =
			additionalData.rootExecutionMode ?? options.executionMode;
		// Propagate the eval run id so sub-workflows of an eval run expose `$evaluation.runId`
		additionalDataIntegrated.evaluationRunId = additionalData.evaluationRunId;
		// A sub-workflow of a guarded run stays guarded. An eval run that sets a guard also
		// sets the LLM mock that answers the hosts the guard refuses, so the two go together.
		if (additionalData.nodeRequestGuard) {
			additionalDataIntegrated.nodeRequestGuard = additionalData.nodeRequestGuard;
			additionalDataIntegrated.evalLlmMockHandler = additionalData.evalLlmMockHandler;
		}
		if (additionalData.httpResponse) {
			additionalDataIntegrated.httpResponse = additionalData.httpResponse;
		}
		// Propagate streaming state to subworkflows
		additionalDataIntegrated.streamingEnabled = additionalData.streamingEnabled;

		const executionsConfig = Container.get(ExecutionsConfig);

		const subworkflowDeadline = resolveSubworkflowDeadline(
			determineWorkflowDeadline(startTime, workflowSettings, executionsConfig),
			additionalData.executionTimeoutTimestamp,
			options.doNotWaitToFinish,
		);

		additionalDataIntegrated.executionTimeoutTimestamp = subworkflowDeadline;

		const runExecutionData = runData.executionData as IRunExecutionData;

		// The engine runs the first node at once, so a cancel after the start can come too late
		// to stop it. Nothing awaits between this check and the attach below.
		if (activeExecutions.isRefusingNewInProcessExecutions()) {
			isRefusedForShutdown = true;
			Container.get(Logger).warn(
				'Refused to start a sub-workflow because the worker is shutting down',
				{ executionId, workflowId: workflowData.id },
			);
			throw new SystemShutdownExecutionCancelledError(executionId);
		}

		// Execute the workflow
		const workflowExecute = new WorkflowExecute(
			additionalDataIntegrated,
			runData.executionMode,
			runExecutionData,
			Container.get(StorageConfig).modeTag,
		);
		const execution = workflowExecute.processRunExecutionData(workflow);
		// The engine marks its own early failures once it has started.
		blockedReason = undefined;
		activeExecutions.attachWorkflowExecution(executionId, execution);
		const stopWithParent = options.doNotWaitToFinish
			? () => {}
			: cancelWithParent(options.abortSignal, executionId);
		try {
			data = await execution;
		} finally {
			stopWithParent();
		}
	} catch (error) {
		const executionError = error as ExecutionError;
		const fullRunData = Container.get(FailedRunFactory).generateFailedExecutionFromError(
			runData.executionMode,
			executionError,
			'node' in executionError ? executionError.node : undefined,
			startTime,
		);
		if (blockedReason) fullRunData.data.resultData.failedBeforeStart = blockedReason;
		if (isRefusedForShutdown) fullRunData.status = 'canceled';
		// The failed run is a new object without the recorded start data.
		(fullRunData.data.startData ??= {}).triggerNodeType =
			runData.executionData?.startData?.triggerNodeType;

		// When failing, we might not have finished the execution
		// Therefore, database might not contain finished errors.
		// Force an update to db as there should be no harm doing this

		const fullExecutionData: UpdateExecutionPayload = {
			data: fullRunData.data,
			mode: fullRunData.mode,
			// oxlint-disable-next-line typescript/no-deprecated
			finished: fullRunData.finished ? fullRunData.finished : false,
			startedAt: fullRunData.startedAt,
			stoppedAt: fullRunData.stoppedAt,
			status: fullRunData.status,
			workflowData,
			workflowId: workflowData.id,
		};
		if (workflowData.id) {
			fullExecutionData.workflowId = workflowData.id;
		}

		// Other failures unregister before the save. A draining worker can then exit before
		// a detached run's failure is saved.
		if (!isRefusedForShutdown) activeExecutions.finalizeExecution(executionId, fullRunData);

		// The engine's own save may have finished the run already. Only the write that did records `ended`.
		const saveFailure = async () => {
			const ledgerEnded = await ledgerEndedFactsForRun({
				executionId,
				workflow: workflowData,
				run: fullRunData,
				source: runData.source,
			});
			if (ledgerEnded) {
				await Container.get(ExecutionPersistence).saveExecutionOutcome(
					executionId,
					fullExecutionData,
					undefined,
					{ ledgerEnded },
				);
			} else {
				await Container.get(ExecutionPersistence).saveExecutionOutcome(
					executionId,
					fullExecutionData,
				);
			}
		};

		// Nothing else records this failure, and a detached caller never sees the error.
		const logUnrecordedFailure = (recordError: unknown) =>
			Container.get(Logger).error('Failed to record a failed sub-workflow execution', {
				executionId,
				workflowId: workflowData.id,
				error: recordError,
			});

		try {
			if (hooks && blockedReason === 'credentialAccess') {
				// `WorkflowExecute` never started, so run its hooks here, as `WorkflowRunner.failExecution`
				// does for a top-level run. The save hook stores the failure and starts the error workflow.
				// No workflow instance: nothing runs, so the before hooks skip their pre-run gates.
				await hooks
					.runHook('workflowExecuteBefore', [undefined, runData.executionData])
					.catch((hookError: unknown) =>
						Container.get(Logger).warn('A before hook failed for a failed sub-workflow execution', {
							executionId,
							workflowId: workflowData.id,
							error: hookError,
						}),
					);
				await hooks
					.runHook('workflowExecuteAfter', [fullRunData])
					.catch(async (hookError: unknown) => {
						// A handler that throws stops the save hook, so store the failure here.
						Container.get(Logger).warn('An after hook failed for a failed sub-workflow execution', {
							executionId,
							workflowId: workflowData.id,
							error: hookError,
						});
						await saveFailure();
					});
			} else {
				await saveFailure();
			}
		} catch (recordError) {
			logUnrecordedFailure(recordError);
		}

		// A draining worker can exit as soon as nothing is registered, and a detached caller
		// does not wait for this run, so unregister a refused run only after its save.
		if (isRefusedForShutdown) activeExecutions.finalizeExecution(executionId, fullRunData);

		// The engine mutates `runData.executionData` in place, so a mid-run crash may leave
		// credential flags on already-executed tasks.
		throw buildErrorForParent(executionError, runData.executionData);
	}

	activeExecutions.finalizeExecution(executionId, data);

	// subworkflow either finished, or is in status waiting due to a wait node, both cases are considered successes here
	// oxlint-disable-next-line typescript/no-deprecated
	if (data.finished === true || data.status === 'waiting') {
		return {
			executionId,
			data: data.data.subWorkflowOutput
				? await collectSubWorkflowOutput(data, workflow, data.data.subWorkflowOutput)
				: buildSubWorkflowOutput(data, workflowData.nodes, options.returnLastRunOnly ?? false),
			waitTill: data.waitTill,
			// Report private-credential usage to the caller (detached runs return earlier, skipping this).
			...summarizeDynamicCredentialsUsage(data.data, workflowCredentialIds),
			// The caller keeps a copy of the output above, so it must redact what this run redacts.
			subWorkflowRedaction: summarizeSubWorkflowRedaction(data.data, { includeOwn }),
		};
	} else {
		throw buildErrorForParent(data.data.resultData.error, data.data);
	}
}

export function setExecutionStatus(this: { executionId?: string }, status: ExecutionStatus) {
	const logger = Container.get(Logger);
	if (this.executionId === undefined) {
		logger.debug(`Setting execution status "${status}" failed because executionId is undefined`);
		return;
	}
	logger.debug(`Setting execution status for ${this.executionId} to "${status}"`);
	Container.get(ActiveExecutions).setStatus(this.executionId, status);
}

export function sendDataToUI(
	this: { pushRef?: string; userId?: string },
	type: PushType,
	data: IDataObject | IDataObject[],
) {
	const { pushRef, userId } = this;
	if (pushRef === undefined) {
		return;
	}

	// Push data to session which started workflow
	try {
		const pushInstance = Container.get(Push);
		pushInstance.send({ type, data } as PushMessage, pushRef, userId);
	} catch (error) {
		const logger = Container.get(Logger);
		logger.warn(`There was a problem sending message to UI: ${error.message}`);
	}
}

/**
 * Returns the base additional data without webhooks
 * @returns {IWorkflowExecuteAdditionalData}
 * param userId - The ID of the user executing the workflow, if available
 * param workflowId - The ID of the workflow being executed, if available
 * param projectId - The ID of the project the workflow is owned by, if available
 * param currentNodeParameters - The parameters of the currently executing node
 * param executionTimeoutTimestamp - The timestamp (in ms) when the execution should time out
 */
/**
 * Whether a person asked for this run. Anything outside this set either carries
 * no user at all, or carries the publishing user that `WorkflowPublisherService`
 * attaches for attribution — and a stand-in for "who owns this workflow" must
 * not be read as "who asked for this".
 *
 * Deliberately broader than {@link isManualOrChatExecution}: a retry and an
 * evaluation are started by a real user too, and both carried a `userId` long
 * before any of this existed.
 */
function isUserInitiated(executionMode: WorkflowExecuteMode | undefined): boolean {
	if (!executionMode) return false;
	return (['manual', 'chat', 'retry', 'evaluation'] as WorkflowExecuteMode[]).includes(
		executionMode,
	);
}

export async function getBase({
	userId,
	workflowId,
	projectId,
	currentNodeParameters,
	executionTimeoutTimestamp,
	workflowSettings,
}: {
	userId?: string;
	workflowId?: string;
	projectId?: string;
	currentNodeParameters?: INodeParameters;
	executionTimeoutTimestamp?: number;
	workflowSettings?: IWorkflowSettings;
} = {}): Promise<IWorkflowExecuteAdditionalData> {
	const urlService = Container.get(UrlService);
	const urlBaseWebhook = urlService.getWebhookBaseUrl();
	const urlBaseTestWebhook = urlService.getTestWebhookBaseUrl();
	const instanceBaseUrl = urlService.getInstanceBaseUrl();

	const globalConfig = Container.get(GlobalConfig);

	// Trigger-fired, webhook, and worker-queued executions build additionalData without
	// a `projectId`. Resolve it from the workflow's owning project so every downstream
	// consumer (e.g. policy enforcement) sees the executing project, same as
	// `executeAgent` already does locally for its own use. Left unguarded on purpose,
	// matching `getVariables`'s own pre-existing lookup below: an unresolvable owner
	// project fails execution setup, it isn't silently tolerated.
	if (!projectId && workflowId) {
		const { OwnershipService } = await import('@/services/ownership.service.js');
		const project = await Container.get(OwnershipService).getWorkflowProjectCached(workflowId);
		projectId = project?.id;
	}

	const variables = await WorkflowHelpers.getVariables(workflowId, projectId);

	const eventService = Container.get(EventService);
	const grantedBinaryDataIds = new Set<string>();

	const additionalData: IWorkflowExecuteAdditionalData = {
		binaryDataAccess: {
			grant: (binaryDataId) => grantedBinaryDataIds.add(binaryDataId),
			isGranted: (binaryDataId) => grantedBinaryDataIds.has(binaryDataId),
			async isAllowed(binaryDataId, executingWorkflowId, grantedIds) {
				if (grantedBinaryDataIds.has(binaryDataId) || grantedIds?.includes(binaryDataId)) {
					return true;
				}

				return await Container.get(BinaryDataAccessService).isOwnedByWorkflow(
					executingWorkflowId,
					binaryDataId,
				);
			},
		},
		currentNodeExecutionIndex: 0,
		credentialsHelper: Container.get(CredentialsHelper),
		executeWorkflow,
		executeAgent,
		listAgents,
		restApiUrl: urlBaseWebhook + globalConfig.endpoints.rest,
		instanceBaseUrl: `${instanceBaseUrl}/`,
		formWaitingBaseUrl: urlBaseWebhook + globalConfig.endpoints.formWaiting,
		formBaseUrl: urlBaseWebhook + globalConfig.endpoints.form,
		formTestBaseUrl: urlBaseTestWebhook + globalConfig.endpoints.formTest,
		webhookBaseUrl: urlBaseWebhook + globalConfig.endpoints.webhook,
		webhookWaitingBaseUrl: urlBaseWebhook + globalConfig.endpoints.webhookWaiting,
		webhookTestBaseUrl: urlBaseTestWebhook + globalConfig.endpoints.webhookTest,
		mcpBaseUrl: urlBaseWebhook + globalConfig.endpoints.mcp,
		mcpTestBaseUrl: urlBaseTestWebhook + globalConfig.endpoints.mcpTest,
		currentNodeParameters,
		executionTimeoutTimestamp,
		userId,
		workflowId,
		projectId,
		setExecutionStatus,
		variables,
		workflowSettings,
		async getRuntimeCredential(runExecutionData, alias) {
			return await Container.get(RuntimeCredentialProxyService).getRuntimeCredential(
				runExecutionData,
				alias,
			);
		},
		async getRunExecutionData(executionId) {
			const executionPersistence = Container.get(ExecutionPersistence);
			const executionData = await executionPersistence.findSingleExecution(executionId, {
				unflattenData: true,
				includeData: true,
			});

			return executionData?.data;
		},
		externalSecretsProxy: Container.get(ExternalSecretsProxy),
		startRunnerTask: async (...args) =>
			await Container.get(CodeExecutionBackend).runTask(toCodeTaskRequest(...args)),
		logAiEvent: (eventName: AiEvent, payload: AiEventPayload) => {
			eventService.emit(eventName, payload);
		},
		logHitlResponse: (payload) => {
			eventService.emit('hitl-response-actioned', payload);
		},
		getRunnerStatus: (taskType: string) => Container.get(CodeExecutionBackend).getStatus(taskType),
	};

	const ssrfConfig = Container.get(SsrfProtectionConfig);
	if (ssrfConfig.enabled) {
		additionalData.ssrfBridge = Container.get(SsrfProtectionService);
	}

	for (const [moduleName, moduleContext] of Container.get(ModuleRegistry).context.entries()) {
		// @ts-expect-error Adding an index signature `[key: string]: unknown`
		// to `IWorkflowExecuteAdditionalData` triggers complex type errors for derived types.
		additionalData[moduleName] = moduleContext;
	}

	return additionalData;
}
