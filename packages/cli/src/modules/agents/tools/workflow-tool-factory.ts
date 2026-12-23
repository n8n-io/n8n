import { AgentPlanValidationError } from '../plans/agent-plan.schema';
import { readPlanTaskContext } from '../plans/agent-plan-task-context';
import type { BuiltTool, InterruptibleToolContext } from '@n8n/agents';
import { Tool } from '@n8n/agents/tool';
import {
	WORKFLOW_WAIT_ACTION_CANCEL,
	WORKFLOW_WAIT_ACTION_CHECK,
	WORKFLOW_WAIT_SUSPEND_TYPE,
	type AgentJsonToolConfig,
	type AgentToolOutputFile,
	type AgentToolSkippedFile,
} from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { GlobalConfig } from '@n8n/config';
import { Container } from '@n8n/di';
import { isRecord } from '@n8n/utils/is-record';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { sleep } from '@n8n/utils/sleep';
import { withTimeout } from '@n8n/utils/promise/with-timeout';
import { collectBinaryDataIds } from 'n8n-core';
import { DateTime } from 'luxon';
import type {
	IBinaryKeyData,
	IDataObject,
	IExecuteResponsePromiseData,
	INode,
	INodeExecutionData,
	IPinData,
	IRun,
	IWorkflowBase,
	IWorkflowExecutionDataProcess,
	RelatedAgentRun,
	WorkflowExecuteMode,
} from 'n8n-workflow';
import {
	createRunExecutionData,
	isTerminalExecutionStatus,
	WORKFLOW_TOOL_LANGCHAIN_NODE_TYPE,
	TimeoutExecutionCancelledError,
	isIndefiniteWait,
	getExecutableNodeNames,
	mapConnectionsByDestination,
	FORM_NODE_TYPE,
	SEND_AND_WAIT_OPERATION,
	WAIT_NODE_TYPE,
} from 'n8n-workflow';
import { OperationalError, UnexpectedError, UserError } from '@n8n/errors';
import { v4 as uuid } from 'uuid';
import { z } from 'zod/v3';

import { hostMetadataExecutionId } from '../types/agent-queued-message';
import type { ActiveExecutions } from '@/active-executions';
import { type ExecutionIdV2, isExecutionIdV2 } from '@/executions/execution-id';
import { ExecutionPersistence } from '@/executions/execution-persistence';
import type { SubworkflowPolicyChecker } from '@/executions/pre-execution-checks';
import type { EphemeralNodeExecutor } from '@/node-execution/ephemeral-node-executor';
import { WebhookResponseRelay } from '@/scaling/webhook-response-relay';
import type { WorkflowRunner } from '@/workflow-runner';

import { runDetached, runNested } from '../queue/agent-turn-nesting';
import {
	detectTriggerNode,
	inferInputSchema,
	validateCompatibility,
} from '@/workflows/callable/callable-workflow-input';
import type {
	CallableWorkflowLoader,
	CallableWorkflowReference,
} from '@/workflows/callable/callable-workflow-loader.service';
import {
	collectResultData,
	collectResultItems,
	normaliseExecutionStatus,
	toResultData,
} from '@/workflows/callable/callable-workflow-result';
import { CallableWorkflowUnavailableError } from '@/workflows/callable/callable-workflow-unavailable.error';

import type { InstrumentToolAdditionalData } from '../evaluation/agent-evaluation.contracts';
import {
	assertInstrumentedRunStaysOnMain,
	InstrumentedRunUnsupportedError,
	PAUSED_INSTRUMENTED_RUN_MESSAGE,
	SIMULATED_RUN_METADATA,
	UNINSTRUMENTED_RUN_MESSAGE,
} from './instrumented-run-guard';
import { AgentFileBridge, FILES_INPUT_SCHEMA } from '../agent-file-bridge.service';
import { decodeAgentSandboxHostMetadata } from '../agent-sandbox-principal';
import { isTaskRunMemoryResourceId } from '../utils/agent-memory-scope';
import {
	AgentBackgroundJobService,
	EXECUTION_OUTCOME_UNKNOWN_ERROR,
	serializeWorkflowJobResult,
	settlementStatusForExecution,
} from '../background/agent-background-job.service';
import { sanitizeToolName } from '../json-config/agent-config-composition';
import { readWorkflowCaller } from '../approval/workflow-caller';
import { getRunOperationContext } from '../utils/run-operation-context';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const DEFAULT_TIMEOUT_MS = 120_000;

/** Same bound as the engine v2 run awaiter puts on a cancel. */
const ENGINE_V2_CANCEL_TIMEOUT_MS = 5_000;

const ENGINE_V2_WAIT_NOT_STARTED_MESSAGE =
	"Waiting workflows on engine v2 aren't supported as agent tools yet. The workflow was not started.";

const ENGINE_V2_WAIT_UNSUPPORTED_MESSAGE =
	"This workflow paused at a Wait node. Workflows that wait aren't supported as agent tools on engine v2 yet. The run was stopped.";

/** Only a bounded wait due within this window is blocked on; longer ones go to HITL. */
const WAIT_POLL_ELIGIBLE_MS = 60_000;

/** How often `WaitTracker` sweeps for due executions, which is what resumes them. */
const WAIT_TRACKER_SWEEP_MS = 60_000;

const WAIT_POLL_INTERVAL_MS = 2_000;

/** `buildSuspendCardPayload` passes this through verbatim, so it doubles as the HITL card spec. */
const WAIT_SUSPEND_SCHEMA = z.object({
	type: z.literal(WORKFLOW_WAIT_SUSPEND_TYPE),
	title: z.string(),
	components: z.array(z.object({ type: z.string() }).catchall(z.unknown())),
});

/**
 * `Tool` only yields an interruptible context when both schemas are Zod, so this
 * mirrors `INTERACTIVE_CARD_RESUME_JSON_SCHEMA` — the shape card clicks arrive in.
 */
const WAIT_RESUME_SCHEMA = z.object({
	type: z.string().optional(),
	id: z.string().optional(),
	value: z.string().optional(),
});

/** Private state carried across the suspension; never shown to the model. */
const WAIT_CONTINUATION_SCHEMA = z.object({
	executionId: z.string(),
	/** Input files by binaryDataId, so an unchanged input file keeps its file ID on resume. */
	inputFiles: z
		.record(
			z.string(),
			z.object({
				fileId: z.string(),
				fileName: z.string(),
				mimeType: z.string(),
				sizeBytes: z.number(),
			}),
		)
		.optional(),
});

type WaitSuspendPayload = z.infer<typeof WAIT_SUSPEND_SCHEMA>;
type WaitToolContext = InterruptibleToolContext<
	WaitSuspendPayload,
	z.infer<typeof WAIT_RESUME_SCHEMA>
>;

interface WorkflowWaitState {
	/** When the wait expires. Absent for an indefinite wait. */
	waitTill?: Date;
}

/** Tool-facing result — exactly the tool's declared output schema. */
interface WorkflowToolResult {
	executionId: string;
	status: string;
	data?: Record<string, unknown>;
	error?: string;
	/** Explains a non-obvious outcome to the model, e.g. that the user stopped waiting. */
	note?: string;
	jobId?: string;
	/** Binary output, stored as agent files. The model gets this metadata, not the bytes. */
	files?: AgentToolOutputFile[];
	/** Binary output that was not stored, with the reason. */
	skippedFiles?: AgentToolSkippedFile[];
}

/** Internal result, carrying details that are stripped before the model sees them. */
export interface WorkflowToolExecutionResult extends WorkflowToolResult {
	wait?: WorkflowWaitState;
	/** Set only when the output has binary data, for {@link finishResult} to store. */
	items?: Record<string, INodeExecutionData[]>;
	/** Binary IDs that the execution received or created. */
	binaryDataAccess?: string[];
}

function isWorkflowToolResponse(value: unknown): value is IExecuteResponsePromiseData {
	return isRecord(value) && ('body' in value || 'headers' in value || 'statusCode' in value);
}

// ---------------------------------------------------------------------------
// Context passed from the compile step
// ---------------------------------------------------------------------------

export type WorkflowToolExecutionMode = Extract<WorkflowExecuteMode, 'manual' | 'integrated'>;

export interface WorkflowToolContext {
	workflowLoader: CallableWorkflowLoader;
	executor: EphemeralNodeExecutor;
	workflowRunner: WorkflowRunner;
	subworkflowPolicyChecker: SubworkflowPolicyChecker;
	activeExecutions: ActiveExecutions;
	projectId: string;
	executionMode: WorkflowToolExecutionMode;
	/**
	 * Run the published workflow version instead of the draft. Set for
	 * production agent runs, matching how sub-workflows resolve referenced
	 * workflows (draft for test runs, published version for production).
	 */
	usePublishedWorkflowVersion?: boolean;
	agentId?: string;
	/** Chat platform the run came from, if any. */
	integrationType?: string;
	/** The in-app preview chat started this run — see `RelatedAgentRun.previewChat`. */
	previewChat?: boolean;
	publishedN8nChat?: boolean;
	userId?: string;
	/**
	 * User the workflow credential check uses. The marker `userId` stays the
	 * interactive or attribution user. This one may be the publisher.
	 */
	actingUserId?: string;
	/**
	 * Set only for an interactive user. A guardrail check calls it before the
	 * workflow runs. Published and integration runs leave it unset and keep the
	 * project-scoped trust boundary.
	 */
	canExecuteWorkflow?: (workflowId: string) => Promise<boolean>;
	/** See `RelatedAgentRun.agentServiceAccountId`. */
	agentServiceAccountId?: string;
	/** See `RelatedAgentRun.delegatingAgentId`. */
	delegatingAgentId?: string;
	/** Whether a suspension can be resumed at all. Defaults to true. */
	supportsHitl?: boolean;
	/** When true, an execution parked at a Wait node becomes a background job instead of polling or suspending. */
	backgroundTasksEnabled?: boolean;
	/** Eval-only additionalData decoration for the sub-execution — absent on every production path. */
	instrumentToolAdditionalData?: InstrumentToolAdditionalData;
}

/** {@link WorkflowToolContext} plus fields that only exist once a run does. */
export interface WorkflowToolRunContext extends WorkflowToolContext {
	abortSignal?: AbortSignal;
	/** Stamped onto sub-executions so a Wait node finishing can wake this run. */
	agentRun?: RelatedAgentRun;
	/** Per-call execution budget. Defaults to {@link DEFAULT_TIMEOUT_MS}. */
	timeoutMs?: number;
	/** Stamped onto the execution's `resultData.metadata` at creation. */
	executionMetadata?: Record<string, string>;
}

type WorkflowToolInputsConfig = NonNullable<
	Extract<AgentJsonToolConfig, { type: 'workflow' }>['inputs']
>;

/** Collect fixed values configured on the workflow tool (omitted from the LLM schema). */
export function getFixedWorkflowToolInputs(
	inputs: WorkflowToolInputsConfig | undefined,
): Record<string, unknown> {
	if (!inputs) return {};
	const fixed: [string, unknown][] = [];
	for (const [name, binding] of Object.entries(inputs)) {
		if (binding.mode === 'fixed') {
			fixed.push([name, binding.value]);
		}
	}
	return Object.fromEntries(fixed);
}

/** Advertise AI inputs and their guidance. Configured values stay out of the model schema. */
export function buildWorkflowToolInputSchema(
	schema: z.ZodObject<z.ZodRawShape>,
	inputs: WorkflowToolInputsConfig | undefined,
): z.ZodObject<z.ZodRawShape> {
	if (!inputs) return schema;

	const shape = { ...schema.shape };
	for (const [name, binding] of Object.entries(inputs)) {
		if (binding.mode !== 'ai') {
			delete shape[name];
		} else if (Object.hasOwn(shape, name) && binding.description?.trim()) {
			shape[name] = shape[name].describe(binding.description.trim());
		}
	}

	const catchall = schema._def.catchall as z.ZodTypeAny | undefined;
	if (catchall && !(catchall instanceof z.ZodNever)) {
		return z.object(shape).catchall(catchall);
	}
	return z.object(shape);
}

/** Merge configured values over model arguments. Validate and coerce them to the trigger types. */
export function mergeWorkflowToolInput(
	llmInput: Record<string, unknown>,
	inputs: WorkflowToolInputsConfig | undefined,
	fullSchema: z.ZodObject<z.ZodRawShape>,
	expressionValues: Record<string, unknown> = {},
): Record<string, unknown> {
	const merged: Record<string, unknown> = {
		...llmInput,
		...getFixedWorkflowToolInputs(inputs),
		...expressionValues,
	};
	return fullSchema.parse(merged);
}

async function resolveWorkflowToolInput(
	input: Record<string, unknown>,
	inputs: WorkflowToolInputsConfig | undefined,
	fullSchema: z.ZodObject<z.ZodRawShape>,
	context: WorkflowToolContext,
	toolName: string,
): Promise<Record<string, unknown>> {
	const modelInput: IDataObject = buildWorkflowToolInputSchema(fullSchema, inputs).parse(input);
	const expressions: Record<string, string> = {};
	const acceptsExtraInputs = !(fullSchema._def.catchall instanceof z.ZodNever);
	for (const [name, binding] of Object.entries(inputs ?? {})) {
		if (
			binding.mode === 'expression' &&
			(Object.hasOwn(fullSchema.shape, name) || acceptsExtraInputs)
		) {
			expressions[name] = binding.value;
		}
	}
	if (Object.keys(expressions).length === 0) {
		return mergeWorkflowToolInput(modelInput, inputs, fullSchema);
	}

	const resolved = await context.executor.evaluateExpressions(
		{
			projectId: context.projectId,
			nodeType: WORKFLOW_TOOL_LANGCHAIN_NODE_TYPE,
			nodeTypeVersion: 2.2,
			nodeParameters: {},
			nodeName: toolName,
		},
		expressions,
		[{ json: modelInput }],
	);
	return mergeWorkflowToolInput(modelInput, inputs, fullSchema, resolved);
}

// ---------------------------------------------------------------------------
// 4. executeWorkflow
// ---------------------------------------------------------------------------

export async function executeWorkflow(
	workflow: IWorkflowBase,
	triggerNode: INode,
	inputData: Record<string, unknown>,
	context: Pick<
		WorkflowToolRunContext,
		| 'workflowRunner'
		| 'subworkflowPolicyChecker'
		| 'activeExecutions'
		| 'projectId'
		| 'executionMode'
		| 'agentRun'
		| 'abortSignal'
		| 'instrumentToolAdditionalData'
		| 'executionMetadata'
		| 'timeoutMs'
		| 'actingUserId'
	> & {
		executionProjectId?: string;
		/**
		 * True when the calling agent turn does not wait for the run. An agent
		 * turn that the run starts then waits for room of its own, as it can
		 * outlive the caller.
		 */
		detached?: boolean;
	},
	allOutputs = false,
	/** Sanitized tool name for eval instrumentation; set only on instrumented runs. */
	instrumentedToolName?: string,
	/** Files the model passed to the tool, as binary of the trigger item. */
	binary?: IBinaryKeyData,
): Promise<WorkflowToolExecutionResult> {
	const { workflowRunner, subworkflowPolicyChecker, activeExecutions } = context;

	context.abortSignal?.throwIfAborted();
	await subworkflowPolicyChecker.checkForProject(workflow, context.projectId);
	context.abortSignal?.throwIfAborted();

	// Build pin data for the trigger
	const triggerPinData: IPinData = {
		[triggerNode.name]: [{ json: inputData as IDataObject, ...(binary && { binary }) }],
	};
	const binaryDataAccess = collectBinaryDataIds(triggerPinData[triggerNode.name]);
	const workflowData =
		workflow.pinData === undefined ? workflow : { ...workflow, pinData: undefined };

	const instrument = context.instrumentToolAdditionalData;
	const instrumented = Boolean(instrument && instrumentedToolName);

	// Build execution data following Instance AI adapter's pattern
	const runData: IWorkflowExecutionDataProcess = {
		binaryDataAccess,
		...(context.executionProjectId ? { projectId: context.executionProjectId } : {}),
		executionMode: context.executionMode,
		workflowData,
		startNodes: [{ name: triggerNode.name, sourceData: null }],
		pinData: triggerPinData,
		userId: context.actingUserId,
		executionData: createRunExecutionData({
			binaryDataAccess,
			...(context.agentRun ? { parentAgentRun: context.agentRun } : {}),
			startData: {},
			resultData: {
				pinData: triggerPinData,
				runData: {},
				// Custom data on the execution. A guardrail check records which agent it
				// covers. An instrumented run records that its requests went to a simulation.
				...((context.executionMetadata !== undefined || instrumented) && {
					metadata: {
						...(instrumented ? { ...SIMULATED_RUN_METADATA } : {}),
						...context.executionMetadata,
					},
				}),
			},
			executionData: {
				contextData: {},
				metadata: {},
				nodeExecutionStack: [
					{
						node: triggerNode,
						data: { main: [triggerPinData[triggerNode.name]] },
						source: null,
					},
				],
				waitingExecution: {},
				waitingExecutionSource: {},
			},
		}),
	};

	// Test runs and evals decorate the sub-execution's additionalData (HTTP mock
	// handler, node guard, credentials helper). The closure only applies in this
	// main process. The runner keeps a run with this hook on this main, also in
	// queue mode. Engine v2 does not apply the hook, so that run is refused here.
	let instrumentationApplied = false;
	if (instrument && instrumentedToolName) {
		assertInstrumentedRunStaysOnMain(workflow);
		runData.configureAdditionalData = (additionalData) => {
			instrument(additionalData, { toolName: instrumentedToolName, toolKind: 'workflow' });
			instrumentationApplied = true;
		};
	}

	// Engine v2 cannot start a run at a pinned node and does not report to
	// `activeExecutions`, so such a run starts from the trigger and is awaited and read
	// through the v2 services. Only a manual run goes to v2 (`routesToEngineV2`); an
	// integrated (published) run is not routed there and stays on v1.
	if (workflow.settings?.engineType === 'v2') {
		const { EngineV2Dispatcher } = await import('@/services/engine-v2-dispatcher.service.js');
		const v2RunData: IWorkflowExecutionDataProcess = {
			...runData,
			startNodes: undefined,
			pinData: undefined,
			executionData: undefined,
			// The trigger's output travels as its task data, which v2 reads as the payload.
			triggerToStartFrom: {
				name: triggerNode.name,
				data: {
					startTime: Date.now(),
					executionIndex: 0,
					executionTime: 0,
					source: [],
					data: { main: [triggerPinData[triggerNode.name]] },
				},
			},
		};
		if (Container.get(EngineV2Dispatcher).routesToEngineV2(v2RunData)) {
			// Refuse before the run starts: a run that sends its request (a review, an
			// approval) and then pauses would leave the recipient with a dead request.
			if (findEngineV2UnsupportedWait(workflow, triggerNode)) {
				throw new UserError(ENGINE_V2_WAIT_NOT_STARTED_MESSAGE);
			}
			return await executeEngineV2Workflow(v2RunData, workflow.id, context, allOutputs);
		}
	}

	const responsePromise = createDeferredPromise<IExecuteResponsePromiseData>();
	let webhookResponse: IExecuteResponsePromiseData | undefined;
	void responsePromise.promise
		.then((response) => {
			webhookResponse = response;
		})
		.catch(() => {});

	// A Message an Agent node in the sub-workflow starts a nested turn. See `AgentTurnGate`.
	const startRun = async () =>
		await workflowRunner.run(runData, undefined, undefined, undefined, responsePromise);
	const executionId = context.detached ? await runDetached(startRun) : await runNested(startRun);

	// Backstop if the guard and `WorkflowRunner.run` ever disagree: `runMainProcess` awaits
	// the closure before `run` returns, so a run that is still going without it left this
	// process (a queue job or Engine v2). A run that failed before it started is already
	// finalized and reports its own error below.
	if (
		instrumented &&
		!instrumentationApplied &&
		(activeExecutions.has(executionId) || isExecutionIdV2(executionId))
	) {
		await stopInstrumentedRun(executionId, workflow.id, 'started without its mocks');
		throw new UnexpectedError(UNINSTRUMENTED_RUN_MESSAGE, {
			extra: { executionId, workflowId: workflow.id },
		});
	}

	return await withWorkflowCancellation(executionId, workflow.id, context.abortSignal, async () => {
		// Wait for completion with timeout protection
		const timeoutMs = context.timeoutMs ?? DEFAULT_TIMEOUT_MS;

		let completedRun: IRun | undefined;
		if (activeExecutions.has(executionId)) {
			let timeoutId: NodeJS.Timeout | undefined;
			const timeoutPromise = new Promise<never>((_, reject) => {
				timeoutId = setTimeout(() => {
					reject(new Error(`Execution timed out after ${timeoutMs}ms`));
				}, timeoutMs);
			});

			try {
				completedRun = await Promise.race([
					activeExecutions.getPostExecutePromise(executionId),
					timeoutPromise,
				]);
				clearTimeout(timeoutId);
			} catch (error) {
				clearTimeout(timeoutId);
				if (error instanceof Error && error.message.includes('timed out')) {
					try {
						activeExecutions.stopExecution(
							executionId,
							new TimeoutExecutionCancelledError(executionId),
						);
					} catch {
						// Execution may have completed between timeout and cancel
					}
					return {
						executionId,
						status: 'error',
						error: `Execution timed out after ${timeoutMs}ms and was cancelled`,
					};
				}
				throw error;
			}
		}

		const result =
			completedRun && context.executionMode === 'integrated'
				? formatResult(executionId, completedRun.status, completedRun.data, allOutputs)
				: await extractResult(executionId, allOutputs);
		if (instrumented && result.status === 'waiting') {
			await stopInstrumentedRun(executionId, workflow.id, 'paused');
			throw new InstrumentedRunUnsupportedError(PAUSED_INSTRUMENTED_RUN_MESSAGE);
		}
		if (isWorkflowToolResponse(webhookResponse)) {
			const response = await Container.get(WebhookResponseRelay).restoreOffloadedBody(
				webhookResponse,
				{ reclaim: true, context: { workflowId: workflow.id, executionId } },
			);
			result.data = {
				...(result.data ?? {}),
				response: truncateWebhookResponse(response),
			};
		}
		return result;
	});
}

/**
 * The enabled node that pauses the run until something outside resumes it: a
 * send-and-wait or dispatch-and-wait operation (any node), a Form node, or a Wait node
 * that resumes on a webhook or form. A Wait node on a time interval or date is not
 * listed, as a short one finishes inside the run. A paused run is still stopped
 * after the start (see `executeEngineV2Workflow`) for what this check cannot see.
 */
function findEngineV2UnsupportedWait(
	workflow: Pick<IWorkflowBase, 'nodes' | 'connections'>,
	triggerNode: INode,
): INode | undefined {
	// Only what the run can reach from its trigger: another path (a Form Trigger
	// into a Form node, say) never runs here. This includes the sub-nodes (tools, models)
	// attached to a reachable node, which are wired in over `ai_*` connections.
	// A disabled node does not run, so the sub-nodes wired into it do not either: only its
	// `main` inputs stay, as the run passes its data through.
	const byDestination = mapConnectionsByDestination(workflow.connections);
	for (const node of workflow.nodes ?? []) {
		if (node.disabled && byDestination[node.name]) {
			byDestination[node.name] = { main: byDestination[node.name].main ?? [] };
		}
	}
	const reachable = getExecutableNodeNames(workflow.connections, byDestination, triggerNode.name);
	return workflow.nodes?.find((node) => {
		if (node.disabled || !reachable.has(node.name)) return false;
		const { operation, resume } = node.parameters ?? {};
		if (operation === SEND_AND_WAIT_OPERATION || operation === 'dispatchAndWait') return true;
		if (node.type === FORM_NODE_TYPE) return true;
		return node.type === WAIT_NODE_TYPE && (resume === 'webhook' || resume === 'form');
	});
}

async function cancelEngineV2Run(executionId: string): Promise<void> {
	try {
		const { EngineDataPlaneProxyService } = await import(
			'@/services/engine-data-plane-proxy.service.js'
		);
		// The data plane client sets no request timeout, so bound the wait on it.
		await withTimeout(
			Container.get(EngineDataPlaneProxyService).cancelExecution(executionId as ExecutionIdV2),
			ENGINE_V2_CANCEL_TIMEOUT_MS,
			() => new OperationalError('Cancelling the engine v2 run timed out'),
		);
	} catch (error) {
		// A failed or slow cancel must not hide the outcome of the wait.
		Container.get(Logger).warn('Failed to cancel an engine v2 workflow tool run', {
			executionId,
			error: error instanceof Error ? error.message : String(error),
		});
	}
}

/** Runs the workflow on engine v2 and reads its result through the v2 execution reader. */
async function executeEngineV2Workflow(
	runData: IWorkflowExecutionDataProcess,
	workflowId: string,
	context: Pick<WorkflowToolRunContext, 'abortSignal' | 'timeoutMs'>,
	allOutputs: boolean,
): Promise<WorkflowToolExecutionResult> {
	const timeoutMs = context.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	const { EngineV2RunAwaiter } = await import(
		'@/modules/engine-v2/engine-v2-run-awaiter.service.js'
	);
	const { executionId, outcome } = await Container.get(EngineV2RunAwaiter).runAndWait(runData, {
		timeoutMs,
		abortSignal: context.abortSignal,
	});

	if (outcome.kind === 'aborted') {
		await cancelEngineV2Run(executionId);
		throw context.abortSignal?.reason ?? new OperationalError('The workflow run was cancelled');
	}

	// The Wait-node handoff and polling read v1 executions only, so a paused v2 run
	// cannot be parked or resumed. Stop it and say so, instead of a silent 'waiting'.
	if (outcome.kind === 'paused') {
		await cancelEngineV2Run(executionId);
		throw new UserError(ENGINE_V2_WAIT_UNSUPPORTED_MESSAGE);
	}

	const { EngineV2ExecutionReader } = await import(
		'@/executions/engine-v2-execution-reader.service.js'
	);
	const execution = await Container.get(EngineV2ExecutionReader).findOne(executionId, [workflowId]);

	if (outcome.kind === 'timeout') {
		// The end event can be lost, so a run that has ended is not a timeout.
		if (!execution || !isTerminalExecutionStatus(execution.status)) {
			await cancelEngineV2Run(executionId);
			return {
				executionId,
				status: 'error',
				error: `Execution timed out after ${timeoutMs}ms and was cancelled`,
			};
		}
	}

	if (!execution) return { executionId, status: 'unknown' };
	return formatResult(executionId, execution.status, execution.data, allOutputs);
}

/**
 * Stops an instrumented run that would go on without its instrumentation: a paused run
 * resumes later (Wait Tracker, resume webhook) with a fresh additionalData, and a run that
 * left this process never had it.
 */
async function stopInstrumentedRun(
	executionId: string,
	workflowId: string,
	reason: 'paused' | 'started without its mocks',
): Promise<void> {
	try {
		const { ExecutionService } = await import('@/executions/execution.service.js');
		await Container.get(ExecutionService).stop(executionId, [workflowId]);
	} catch (error) {
		// Not reported as a safe refusal: the run may still go on for real.
		Container.get(Logger).error('Failed to stop an instrumented workflow run', {
			executionId,
			workflowId,
			reason,
			error: error instanceof Error ? error.message : String(error),
		});
		throw new UnexpectedError(
			`The workflow ${reason}, and its execution ${executionId} could not be stopped. Stop it in the executions list.`,
			{ cause: error },
		);
	}
}

/** The foreground tool owns cancellation until it hands the workflow to a background job. */
async function withWorkflowCancellation<T>(
	executionId: string,
	workflowId: string | undefined,
	signal: AbortSignal | undefined,
	execute: () => Promise<T>,
): Promise<T> {
	if (!signal) return await execute();
	const aborted = createDeferredPromise<never>();
	const onAbort = () => {
		void (async () => {
			try {
				const { ExecutionService } = await import('@/executions/execution.service.js');
				const id =
					workflowId ??
					(await Container.get(ExecutionPersistence).findSingleExecution(executionId))?.workflowId;
				if (!id) throw new OperationalError('The workflow execution is no longer available');
				await Container.get(ExecutionService).stop(executionId, [id]);
				aborted.reject(signal.reason);
			} catch (error) {
				aborted.reject(error);
			}
		})();
	};
	signal.addEventListener('abort', onAbort, { once: true });
	try {
		if (signal.aborted) {
			onAbort();
			return await aborted.promise;
		}
		const result = await Promise.race([execute(), aborted.promise]);
		if (signal.aborted) return await aborted.promise;
		return result;
	} catch (error) {
		// The callback can observe the abort before workflow stopping completes.
		if (signal.aborted) return await aborted.promise;
		throw error;
	} finally {
		signal.removeEventListener('abort', onAbort);
	}
}

// ---------------------------------------------------------------------------
// 5. extractResult
// ---------------------------------------------------------------------------

function formatResult(
	executionId: string,
	status: string | undefined,
	data: IRun['data'] | undefined,
	allOutputs: boolean,
): WorkflowToolExecutionResult {
	const runData = data?.resultData?.runData;
	const items = runData ? collectResultItems(runData, allOutputs) : {};
	const resultData = toResultData(items);
	const hasBinary = Object.values(items).some((nodeItems) => nodeItems.some((item) => item.binary));
	const normalisedStatus = normaliseExecutionStatus(status);
	const wait = normalisedStatus === 'waiting' ? extractWaitState(data) : undefined;

	return {
		executionId,
		status: normalisedStatus,
		data: Object.keys(resultData).length > 0 ? resultData : undefined,
		error: data?.resultData?.error?.message,
		...(wait ? { wait } : {}),
		...(hasBinary ? { items } : {}),
		...(data?.binaryDataAccess?.length ? { binaryDataAccess: data.binaryDataAccess } : {}),
	};
}

export async function extractResult(
	executionId: string,
	allOutputs: boolean,
): Promise<WorkflowToolExecutionResult> {
	const execution = await Container.get(ExecutionPersistence).findSingleExecution(executionId, {
		includeData: true,
		unflattenData: true,
	});

	if (!execution) {
		return { executionId, status: 'unknown' };
	}

	return formatResult(executionId, execution.status, execution.data, allOutputs);
}

// ---------------------------------------------------------------------------
// Webhook response safeguards
// ---------------------------------------------------------------------------

/**
 * Describes webhook bodies that cannot safely enter the textual result path.
 * Headers and status code pass through.
 *
 * @remarks A Buffer body is described without being serialized at all:
 * `JSON.stringify` turns it into one array element per byte, which costs about
 * twelve times the body and throws above V8's max string length. A body
 * `JSON.stringify` rejects (a cycle, a BigInt) is described bare, with neither
 * length nor preview.
 */
function truncateWebhookResponse(response: IExecuteResponsePromiseData): unknown {
	const { body, ...rest } = response;

	if (Buffer.isBuffer(body)) {
		return { ...rest, body: { _truncated: true, _byteLength: body.length } };
	}

	try {
		JSON.stringify(body);
	} catch {
		return { ...rest, body: { _truncated: true } };
	}
	return response;
}

// ---------------------------------------------------------------------------
// Wait-node handoff
// ---------------------------------------------------------------------------

/** All-or-nothing: a partial marker would leave the resume path guessing. */
function agentRunOf(
	context: WorkflowToolContext,
	ctx: WaitToolContext,
): RelatedAgentRun | undefined {
	const threadId = ctx.persistence?.threadId;
	if (!context.agentId || !threadId || !ctx.runId || !ctx.toolCallId) return undefined;
	const requesterId = getRunOperationContext(ctx.hostContext).requester?.id;

	return {
		agentId: context.agentId,
		workflowCaller: readWorkflowCaller(ctx.persistence?.hostMetadata?.workflowCaller),
		projectId: context.projectId,
		threadId,
		runId: ctx.runId,
		toolCallId: ctx.toolCallId,
		...(context.integrationType ? { integrationType: context.integrationType } : {}),
		...(context.integrationType === 'task'
			? { published: context.usePublishedWorkflowVersion === true }
			: {}),
		...(context.userId ? { userId: context.userId } : {}),
		...(requesterId ? { requesterId } : {}),
		...(context.previewChat ? { previewChat: true } : {}),
		...(context.publishedN8nChat ? { publishedN8nChat: true } : {}),
		...(context.agentServiceAccountId
			? { agentServiceAccountId: context.agentServiceAccountId }
			: {}),
		...(context.delegatingAgentId ? { delegatingAgentId: context.delegatingAgentId } : {}),
	};
}

/**
 * Deliberately excludes the Wait node's signed resume URL: delivering that to the
 * right recipient is the waiting workflow's job, not the calling agent's.
 */
function extractWaitState(data: IRun['data'] | undefined): WorkflowWaitState | undefined {
	if (!data) return undefined;

	// An indefinite wait is a sentinel far-future date, not an absent one — drop it
	// rather than report it as a deadline.
	const waitTill = data.waitTill ? new Date(data.waitTill) : undefined;
	const bounded = waitTill !== undefined && !isIndefiniteWait(waitTill);

	return bounded ? { waitTill } : {};
}

/**
 * Strip the internal details and store binary output as agent files. In the
 * data, each binary entry becomes its file ID, and `files` lists the metadata.
 * `skippedFiles` lists the files that are too large to store.
 * Without a thread there is no scope for the files, so the binary is dropped.
 */
async function finishResult(
	result: WorkflowToolExecutionResult,
	context: Pick<WorkflowToolContext, 'agentId' | 'projectId'>,
	ctx: WaitToolContext,
	workflowId: string | undefined,
	/** Input files of the tool call, so an unchanged input file keeps its file ID. */
	inputFiles = new Map<string, AgentToolOutputFile>(),
): Promise<WorkflowToolResult> {
	const { wait: _wait, items, binaryDataAccess, ...rest } = result;
	const persistence = ctx.persistence;
	if (!persistence?.threadId || !persistence.resourceId || !items) return rest;
	const { threadId, resourceId } = persistence;

	const bridge = Container.get(AgentFileBridge);
	const scope = {
		agentId: context.agentId ?? null,
		projectId: context.projectId,
		threadId,
		resourceId,
		...(workflowId ? { workflowId } : {}),
		...(binaryDataAccess?.length ? { binaryDataAccess } : {}),
	};
	const data = { ...rest.data };
	const files: AgentToolOutputFile[] = [];
	const skippedFiles: AgentToolSkippedFile[] = [];
	const stored = new Map(inputFiles);
	const skipped = new Set<string>();
	for (const [nodeName, nodeItems] of Object.entries(items)) {
		const adopted = await bridge.adoptFromItems(nodeItems, scope, stored, skipped);
		data[nodeName] = adopted.items.map(({ json, binary }) => (binary ? { ...json, binary } : json));
		files.push(...adopted.files);
		skippedFiles.push(...adopted.skippedFiles);
	}
	return { ...rest, data, files, ...(skippedFiles.length > 0 && { skippedFiles }) };
}

/**
 * Register a waiting execution as a background job and hand the model a
 * receipt, so the agent stays interactive instead of polling or suspending.
 * Returns undefined when the run has no parent identity — such a job would be
 * unreachable by the check tool, so the legacy wait handling takes over.
 *
 * Registration races the workflow finishing: a webhook can resume the Wait
 * node in the gap between observing `waiting` and inserting the row. The
 * insert-then-recheck order closes it — a finish landing before the insert is
 * caught by the recheck and settled inline; one landing after it is seen by
 * the `workflowExecuteAfter` settle hook, which finds the row. Both writers
 * go through the guarded settle, so the first one wins. A finish whose
 * execution the recheck cannot even find was hard-deleted per the workflow's
 * save settings — the job settles as outcome-unknown right here, since the
 * settle hook may have fired before the row existed.
 *
 * Never throws: the execution is already running either way, so a failure in
 * here must not surface as a tool error the model would answer by retrying —
 * that would start a duplicate execution. The legacy poll/suspend handling
 * takes over instead.
 */
async function backgroundWaitingExecution(
	result: WorkflowToolExecutionResult,
	context: WorkflowToolRunContext,
	ctx: WaitToolContext,
	reference: CallableWorkflowReference,
	allOutputs: boolean,
	/** Input files of the tool call, so an unchanged input file keeps its file ID. */
	inputFiles?: Map<string, AgentToolOutputFile>,
): Promise<(WorkflowToolResult & { jobId: string }) | undefined> {
	const agentRun = context.agentRun ?? agentRunOf(context, ctx);
	const parentResourceId = ctx.persistence?.resourceId;
	const sandboxScope = decodeAgentSandboxHostMetadata(ctx.persistence?.hostMetadata);
	// Task sessions have no chat identity for a wake.
	// Keep the existing wait behavior so the parent can receive the result.
	if (
		!agentRun ||
		!reference.workflowId ||
		!parentResourceId ||
		isTaskRunMemoryResourceId(parentResourceId) ||
		!sandboxScope ||
		sandboxScope.projectId !== context.projectId
	) {
		return undefined;
	}

	try {
		const jobService = Container.get(AgentBackgroundJobService);
		const receipt = await jobService.registerWorkflowJob({
			planTask: readPlanTaskContext(ctx.persistence?.hostMetadata),
			id: uuid(),
			parentAgentId: agentRun.agentId,
			parentThreadId: agentRun.threadId,
			sourceExecutionId: hostMetadataExecutionId(ctx.persistence?.hostMetadata),
			parentResourceId,
			parentPrincipalHash: sandboxScope.principalHash,
			title: reference.workflowName,
			workflowId: reference.workflowId,
			executionId: result.executionId,
		});

		// A workflow job never hits the running cap, so the receipt can only be started.
		if (receipt.status !== 'started') return undefined;
		const jobId = receipt.jobId;

		const executionPersistence = Container.get(ExecutionPersistence);
		const recheck = await executionPersistence.findSingleExecution(result.executionId);
		if (!recheck) {
			return await settleOutcomeUnknown(jobService, agentRun.threadId, jobId, result.executionId);
		}

		const rawStatus = recheck.status;
		if (isTerminalExecutionStatus(rawStatus)) {
			const full = await executionPersistence.findSingleExecution(result.executionId, {
				includeData: true,
				unflattenData: true,
			});
			// Pruned between the status read and the data read.
			if (!full) {
				return await settleOutcomeUnknown(jobService, agentRun.threadId, jobId, result.executionId);
			}

			const fresh = formatResult(result.executionId, full.status, full.data, allOutputs);
			// The job row keeps the last node's output for completed runs only,
			// matching the settle hook's projection.
			const settlementStatus = settlementStatusForExecution(rawStatus);
			const runData = full.data?.resultData?.runData;
			// Store the files one time. The tool result and the job list the same file IDs.
			const finished = await finishResult(fresh, context, ctx, reference.workflowId, inputFiles);
			await jobService.settle(jobId, {
				status: settlementStatus,
				result:
					settlementStatus === 'completed' && runData
						? serializeWorkflowJobResult(collectResultData(runData, false))
						: null,
				error: fresh.error ?? null,
				files: settlementStatus === 'completed' && finished.files?.length ? finished.files : null,
				skippedFiles:
					settlementStatus === 'completed' && finished.skippedFiles ? finished.skippedFiles : null,
			});
			// The tool returns the result directly. Mark it as delivered
			// even if another writer settled the job.
			await consumeInlineMail(jobService, agentRun.threadId, jobId);

			return { ...finished, jobId };
		}

		const continuesAt = result.wait?.waitTill
			? ` It continues at ${result.wait.waitTill.toISOString()}.`
			: '';

		return {
			executionId: result.executionId,
			status: 'running_in_background',
			jobId,
			note:
				`The "${reference.workflowName}" workflow is paused at a Wait node and now runs as background job ${jobId}.${continuesAt}` +
				' Use background_jobs with action "check" for the result and action "cancel" to stop it. Do not start it again.',
		};
	} catch (error) {
		// A closed plan or a finished task rejects the job. The inline wait handles that case.
		const level = error instanceof AgentPlanValidationError ? 'debug' : 'error';
		Container.get(Logger)[level]('Failed to background a waiting workflow execution', {
			executionId: result.executionId,
			workflowId: reference.workflowId,
			error: error instanceof Error ? error.message : String(error),
		});
		return undefined;
	}
}

/**
 * Catch errors here so the caller can still return the tool result.
 * If this DB write fails, a later wake can repeat the result.
 */
async function consumeInlineMail(
	jobService: AgentBackgroundJobService,
	parentThreadId: string,
	jobId: string,
): Promise<void> {
	try {
		await jobService.markMailConsumed(parentThreadId, [jobId]);
	} catch (error) {
		Container.get(Logger).warn('Failed to mark the inline workflow result as delivered', {
			jobId,
			error: error instanceof Error ? error.message : String(error),
		});
	}
}

/** The execution is gone, so its outcome cannot be known; a lost claim means the settle hook recorded it first. */
async function settleOutcomeUnknown(
	jobService: AgentBackgroundJobService,
	parentThreadId: string,
	jobId: string,
	executionId: string,
): Promise<WorkflowToolResult & { jobId: string }> {
	const claimed = await jobService.settle(jobId, {
		status: 'failed',
		error: EXECUTION_OUTCOME_UNKNOWN_ERROR,
	});
	// If another writer settled the job, leave its result pending for delivery.
	if (claimed) await consumeInlineMail(jobService, parentThreadId, jobId);
	return {
		executionId,
		status: 'unknown',
		jobId,
		note: claimed
			? EXECUTION_OUTCOME_UNKNOWN_ERROR
			: `This run already settled as background job ${jobId} — use background_jobs with action "check" for its outcome.`,
	};
}

function isPollableWait(wait: WorkflowWaitState | undefined): wait is { waitTill: Date } {
	return (
		wait?.waitTill !== undefined && wait.waitTill.getTime() - Date.now() <= WAIT_POLL_ELIGIBLE_MS
	);
}

/**
 * Polls the database because the resume runs on the leader, which in multi-main is
 * another process. Status only — the data bundle is needed just once the wait ends.
 */
async function pollWaitingExecution(
	executionId: string,
	waitTill: Date,
	allOutputs: boolean,
	abortSignal: AbortSignal | undefined,
): Promise<WorkflowToolExecutionResult | undefined> {
	// The wait's own deadline plus one sweep, never a flat budget: that would sit on
	// a wait due in a second for two more minutes. Clamped so an overdue wait still
	// gets at least one probe.
	const deadline = Math.min(
		Date.now() + DEFAULT_TIMEOUT_MS,
		Math.max(waitTill.getTime(), Date.now()) + WAIT_TRACKER_SWEEP_MS,
	);
	const persistence = Container.get(ExecutionPersistence);

	while (Date.now() < deadline) {
		try {
			await sleep(WAIT_POLL_INTERVAL_MS, abortSignal);
		} catch {
			return undefined; // Aborted mid-sleep; `sleep` rejects rather than resolving.
		}
		// Stop only once the execution is truly finished: a resumed one passes through
		// `running` first, so stopping at "no longer waiting" would hand the model a
		// `running` status and no output.
		const status = (await persistence.findSingleExecution(executionId))?.status;
		if (isTerminalExecutionStatus(status)) return await extractResult(executionId, allOutputs);
	}

	return undefined;
}

function buildWaitCard(
	workflowName: string,
	wait: WorkflowWaitState | undefined,
): WaitSuspendPayload {
	const components: WaitSuspendPayload['components'] = [
		{ type: 'section', text: `The "${workflowName}" workflow is paused, waiting to continue.` },
	];

	if (wait?.waitTill) {
		components.push({
			type: 'fields',
			fields: [{ label: 'Continues at', value: formatWaitDeadline(wait.waitTill) }],
		});
	}

	components.push(
		{
			type: 'button',
			label: 'Check for the result',
			value: WORKFLOW_WAIT_ACTION_CHECK,
			style: 'primary',
		},
		{
			type: 'button',
			label: 'Stop waiting',
			value: WORKFLOW_WAIT_ACTION_CANCEL,
			style: 'danger',
		},
	);

	return {
		type: WORKFLOW_WAIT_SUSPEND_TYPE,
		title: `Waiting on "${workflowName}"`,
		components,
	};
}

/**
 * The deadline as the user reads it, in the instance timezone — the same clock
 * the wait was scheduled against — and always naming the zone, since the
 * reader's may differ. Deliberately absolute rather than relative: the card
 * stays in the conversation, where "in 2 hours" is wrong an hour later.
 */
function formatWaitDeadline(waitTill: Date): string {
	const { timezone } = Container.get(GlobalConfig).generic;
	const deadline = DateTime.fromJSDate(waitTill);
	const local = deadline.setZone(timezone);
	// A misconfigured timezone yields an invalid DateTime, which would render as
	// "Invalid DateTime"; UTC is always readable and never wrong, only less local.
	return (local.isValid ? local : deadline.toUTC()).toFormat('d LLL yyyy, HH:mm ZZZZ');
}

/** True when the user clicked the card's "stop waiting" button. */
function isWaitCancelled(resumeData: WaitToolContext['resumeData']): boolean {
	return resumeData?.value === WORKFLOW_WAIT_ACTION_CANCEL;
}

/** So the model gets the workflow's real output rather than an interim "waiting". */
async function pollIfDueSoon(
	parked: WorkflowToolExecutionResult,
	allOutputs: boolean,
	abortSignal: AbortSignal | undefined,
): Promise<WorkflowToolExecutionResult> {
	if (!isPollableWait(parked.wait)) return parked;

	const settled = await pollWaitingExecution(
		parked.executionId,
		parked.wait.waitTill,
		allOutputs,
		abortSignal,
	);
	return settled ?? parked;
}

// ---------------------------------------------------------------------------
// 6. resolveWorkflowTool — resolve a single workflow tool descriptor
// ---------------------------------------------------------------------------

export async function resolveWorkflowTool(
	descriptor: Extract<AgentJsonToolConfig, { type: 'workflow' }>,
	context: WorkflowToolContext,
): Promise<BuiltTool> {
	return await buildWorkflowTool(descriptor, context);
}

/**
 * Stands in for a workflow tool that cannot be built right now (workflow gone,
 * unpublished, or incompatible). It keeps the configured name in the tool list and
 * shares the real tool's handler, which reloads and re-validates the workflow on
 * every call: the model gets the current reason instead of a bare "tool not found",
 * and a workflow the user has fixed since works on the next call.
 */
export function buildUnavailableWorkflowTool(
	descriptor: Extract<AgentJsonToolConfig, { type: 'workflow' }>,
	context: WorkflowToolContext,
): BuiltTool {
	return assembleWorkflowTool(descriptor, context, {
		reference: toReference(descriptor),
		inputSchema: z.object({}).passthrough(),
	});
}

function toReference(
	descriptor: Extract<AgentJsonToolConfig, { type: 'workflow' }>,
): CallableWorkflowReference {
	return {
		workflowName: descriptor.workflow,
		...(descriptor.workflowId !== undefined ? { workflowId: descriptor.workflowId } : {}),
	};
}

async function buildWorkflowTool(
	descriptor: Extract<AgentJsonToolConfig, { type: 'workflow' }>,
	context: WorkflowToolContext,
): Promise<BuiltTool> {
	const workflow = await context.workflowLoader.loadWorkflow(
		context.projectId,
		toReference(descriptor),
		{
			usePublishedVersion: context.usePublishedWorkflowVersion === true,
		},
	);
	if (!workflow) {
		throw new CallableWorkflowUnavailableError(
			'not_found',
			`Workflow "${descriptor.workflow}" not found`,
		);
	}

	validateCompatibility(workflow);
	const { node: triggerNode, triggerType } = detectTriggerNode(workflow);
	const fullInputSchema = inferInputSchema(triggerNode, triggerType);

	return assembleWorkflowTool(descriptor, context, {
		reference: { workflowId: workflow.id, workflowName: workflow.name },
		inputSchema: buildWorkflowToolInputSchema(fullInputSchema, descriptor.inputs),
		triggerType,
	});
}

/** The handler reloads `reference` on every call, so it never relies on build-time state. */
function assembleWorkflowTool(
	descriptor: Extract<AgentJsonToolConfig, { type: 'workflow' }>,
	context: WorkflowToolContext,
	tool: {
		reference: CallableWorkflowReference;
		inputSchema: z.AnyZodObject;
		triggerType?: string;
	},
): BuiltTool {
	const { reference, inputSchema, triggerType } = tool;
	// Always run through `toToolName` even when the user supplied `descriptor.name`.
	// Anthropic and OpenAI both require tool names to match `^[a-zA-Z0-9_-]{1,128}$`,
	// so a workflow display name like "D&D Invite" must be sanitized before reaching
	// the model. Schema validation rejects invalid names on save (see
	// `agent-json-config.ts`); this is the runtime safety net for legacy configs.
	const toolName = toToolName(descriptor.name ?? descriptor.workflow);
	const toolDescription = descriptor.description ?? `Execute the "${descriptor.workflow}" workflow`;
	const toolInputs = descriptor.inputs;
	const allOutputs = descriptor.allOutputs ?? false;

	// A body Wait node parks the sub-execution and hands off to the user — but only
	// where a suspension can be resumed; elsewhere it reports the waiting status
	// instead of parking forever.
	const supportsHitl = context.supportsHitl ?? true;
	// A workflow input named `files` keeps its meaning, so the tool then takes no files.
	const acceptsFiles = !Object.hasOwn(inputSchema.shape, 'files');
	const builder = new Tool(toolName)
		.description(toolDescription)
		.input(acceptsFiles ? inputSchema.extend({ files: FILES_INPUT_SCHEMA }) : inputSchema)
		.output(
			z.object({
				executionId: z.string(),
				status: z.string(),
				data: z.record(z.unknown()).optional(),
				error: z.string().optional(),
				note: z.string().optional(),
				jobId: z.string().optional(),
				files: z.array(z.custom<AgentToolOutputFile>()).optional(),
				skippedFiles: z.array(z.custom<AgentToolSkippedFile>()).optional(),
			}),
		)
		.suspend(WAIT_SUSPEND_SCHEMA)
		.resume(WAIT_RESUME_SCHEMA)
		.handler(async (input: Record<string, unknown>, ctx) => {
			// A continuation means this workflow already ran on without us, so re-running
			// it would be wrong. Skip the reload too: a settled run's output should still
			// come back even if the workflow was archived since. The input is not parsed
			// again either — configured inputs were resolved on the original call.
			const pending = WAIT_CONTINUATION_SCHEMA.safeParse(ctx.continuation);
			let current: Awaited<ReturnType<typeof loadCurrentWorkflow>> | undefined;
			let result: WorkflowToolExecutionResult;
			let inputFiles: Map<string, AgentToolOutputFile> | undefined;

			if (pending.success) {
				result = await extractResult(pending.data.executionId, allOutputs);
				inputFiles = new Map(Object.entries(pending.data.inputFiles ?? {}));
			} else {
				current = await loadCurrentWorkflow(context, reference);
				if (
					isRecord(ctx.continuation) &&
					typeof ctx.continuation.__agentApprovalWorkflowVersion === 'string' &&
					ctx.continuation.__agentApprovalWorkflowVersion !== current.workflow.versionId
				)
					throw new UserError(
						'The tool workflow changed while approval was pending. Request approval again.',
					);
				const currentFullSchema = inferInputSchema(current.triggerNode, current.triggerType);
				const { files, ...rest } = input;
				const modelInput = acceptsFiles ? rest : input;
				const resolved =
					acceptsFiles && files
						? await Container.get(AgentFileBridge).toBinary(files, {
								projectId: context.projectId,
								threadId: ctx.persistence?.threadId,
							})
						: undefined;
				inputFiles = resolved?.stored;
				const parsedInput = await resolveWorkflowToolInput(
					modelInput,
					toolInputs,
					currentFullSchema,
					context,
					toolName,
				);
				result = await executeWorkflow(
					current.workflow,
					current.triggerNode,
					parsedInput,
					{
						...context,
						agentRun: agentRunOf(context, ctx),
						abortSignal: ctx.abortSignal,
					},
					allOutputs,
					toolName,
					resolved?.binary,
				);
			}

			// The user gave up on the wait: report where the workflow got to rather
			// than polling or parking again. Re-invoking the tool would start a
			// second execution, so say so.
			if (result.status === 'waiting' && isWaitCancelled(ctx.resumeData)) {
				return {
					...(await finishResult(result, context, ctx, reference.workflowId, inputFiles)),
					note: 'The user stopped waiting for this workflow. It is still paused — do not start it again.',
				};
			}

			// A wait due within the poll window resolves inline. Only a wait the poll
			// did not settle is handed to the background.
			if (result.status !== 'waiting') {
				return await finishResult(result, context, ctx, reference.workflowId, inputFiles);
			}

			const waiting = result;
			return await withWorkflowCancellation(
				waiting.executionId,
				reference.workflowId,
				ctx.abortSignal,
				async () => {
					result = await pollIfDueSoon(waiting, allOutputs, ctx.abortSignal);
					ctx.abortSignal?.throwIfAborted();
					if (result.status === 'waiting' && context.backgroundTasksEnabled) {
						const backgrounded = await backgroundWaitingExecution(
							result,
							context,
							ctx,
							reference,
							allOutputs,
							inputFiles,
						);
						ctx.abortSignal?.throwIfAborted();
						if (backgrounded) return backgrounded;
					}

					if (result.status !== 'waiting' || !supportsHitl) {
						return await finishResult(result, context, ctx, reference.workflowId, inputFiles);
					}

					current ??= await loadCurrentWorkflow(context, reference);
					ctx.abortSignal?.throwIfAborted();
					return await ctx.suspend(buildWaitCard(current.workflow.name, result.wait), {
						continuation: {
							executionId: result.executionId,
							// Spread copies are plain objects, which the JSON continuation accepts.
							...(inputFiles &&
								inputFiles.size > 0 && {
									inputFiles: Object.fromEntries(
										Array.from(inputFiles, ([id, file]) => [id, { ...file }]),
									),
								}),
						},
					});
				},
			);
		});

	const built = builder.build();
	return {
		...built,
		metadata: {
			kind: 'workflow',
			workflowId: reference.workflowId,
			workflowName: reference.workflowName,
			...(triggerType !== undefined && { triggerType }),
		},
	};
}

async function loadCurrentWorkflow(
	context: WorkflowToolContext,
	reference: CallableWorkflowReference,
) {
	const workflow = await context.workflowLoader.loadWorkflow(context.projectId, reference, {
		usePublishedVersion: context.usePublishedWorkflowVersion === true,
	});
	if (!workflow) {
		throw new CallableWorkflowUnavailableError(
			'not_found',
			`Workflow "${reference.workflowName}" is no longer accessible`,
		);
	}

	validateCompatibility(workflow);
	const { node: triggerNode, triggerType } = detectTriggerNode(workflow);

	return { workflow, triggerNode, triggerType };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Re-export the shared sanitiser under the local name used in this file.
 * Lives in `agent-config-composition` so save-time healing and runtime
 * fallback share a single source of truth.
 */
const toToolName = sanitizeToolName;
