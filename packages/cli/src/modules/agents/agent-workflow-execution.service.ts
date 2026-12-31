import type {
	Agent as RuntimeAgent,
	BuiltAgent,
	BuiltTool,
	CredentialProvider,
	StreamChunk,
} from '@n8n/agents';
import { runWithModelCallContext, type ModelCallContext } from '@n8n/ai-utilities/model-usage';
import type {
	AgentJsonConfig,
	AgentSkill,
	AgentToolGuardrailConfig,
	AgentModelGuardrailConfig,
	BudgetGuardrailConfig,
} from '@n8n/api-types';
import {
	AGENT_WORKFLOW_TRIGGER_TYPE,
	formatAgentConfigZodError,
	RunnableInlineAgentConfigSchema,
	sanitizeAgentJsonConfig,
	sanitizeAgentSkillBodies,
	unwrapToolCatalogCall,
} from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { AiConfig, AgentsConfig, isHumanReviewEnabled } from '@n8n/config';
import { AGENT_APPROVAL_MODULE } from '@n8n/constants';
import { Service } from '@n8n/di';
import { context } from '@opentelemetry/api';

import type { LanguageModel } from 'ai';
import type { JSONSchema7 } from 'json-schema';
import {
	jsonParse,
	effectiveRedactionChannels,
	type ExecuteAgentData,
	type ExecuteAgentWorkflowContext,
	type InlineAgentPayload,
} from 'n8n-workflow';
import { OperationalError, UserError } from '@n8n/errors';
import { ensureError } from '@n8n/utils/errors/ensure-error';

import { CredentialsService } from '@/credentials/credentials.service';
import { ExecutionLevelTracer } from '@/modules/otel/execution-level-tracer';

import { AgentCollectionTelemetryService } from './agent-collection-telemetry.service';
import type { StartExecutionParams } from './agent-execution.service';
import { turnTimeoutOf } from './agent-turn-timeout.error';
import { AgentClusterService } from './agent-cluster.service';
import { AgentRunTracingService } from './agent-run-tracing.service';
import { AgentTurnGate } from './queue/agent-turn-gate.service';
import { MAX_TURN_DEPTH, runsInParentPlace, turnDepth } from './queue/agent-turn-nesting';
import type { AgentRunTelemetryType } from './agent-telemetry.types';
import { AgentUsageTelemetryService } from './agent-usage-telemetry.service';
import type {
	AgentRuntimeInstrumentation,
	PrepareWorkflowAgentForEval,
} from './evaluation/agent-evaluation.contracts';
import {
	AgentRuntimeReconstructionService,
	type ReconstructedAgentRuntime,
} from './agent-runtime-reconstruction.service';
import { AgentsSettingsService } from './agents-settings.service';
import { AgentSkillRefsService } from './agent-skill-refs.service';
import {
	encodeAgentSandboxHostMetadata,
	type AgentSandboxPrincipalHash,
} from './agent-sandbox-principal';
import {
	buildAgentConfigurationTelemetry,
	buildAgentConfigurationTelemetryFromConfig,
	buildAgentTurnMetrics,
} from './agent-telemetry';
import { AgentTurnExecutionService } from './agent-turn-execution.service';
import { budgetChargeOptions, withBudgetGuardrail } from './budget-guardrail';
import type { ExecutionRecorder, MessageRecord } from './execution-recorder';
import { withToolGuardrails } from './tool-guardrails';
import type { ToolGuardrailApprovalContext } from './guardrail-approval';
import type { ToolRegistry } from './tool-registry';
import { encodeIntegrationMessageContext } from './integrations/integration-message-context';
import { IntegrationMessageContextService } from './integrations/integration-message-context.service';
import { fromAgentDocument, toAgentDocument } from './json-config/agent-document';
import { NodeToolAiGatewayService } from './json-config/node-tool-ai-gateway.service';
import { modelStreamStallOptions } from '@/utils/model-stream-stall-options';
import { AgentRepository } from './repositories/agent.repository';
import { AgentBackgroundJobRepository } from './repositories/agent-background-job.repository';
import { N8NCheckpointStorage } from './integrations/n8n-checkpoint-storage';
import { DECISION_CONTINUATION_SCHEMA } from './approval/decision-continuation';
import { getAgentRuntimeAssets, type AgentRuntimeAssets } from './utils/agent-runtime-assets';
import { createInputDataTool } from './tools/input-data-tool';
import { createWorkflowContextTool } from './tools/workflow-context-tool';
import { createAgentCredentialProvider } from './utils/agent-credential-provider';
import { createAgentExecutionCounter } from './utils/agent-execution-counter';
import { resolveAgentRunSource, type AgentRunSource } from './utils/agent-published-snapshot';
import { snapshotErrorHandling } from './utils/extract-agent-workflow-refs';
import { streamAgentChunks } from './utils/agent-stream';
import { validateNodeToolConfigs, validateNodeToolExpressions } from './utils/node-tool-validation';
import { describeStructuredOutputError } from './utils/structured-output-error';
import { EXECUTION_METADATA_KEY, type AgentExecutionAdmission } from './types/agent-queued-message';
import { bindExecutionInput } from './utils/execution-input';
import {
	WorkflowAgentStreamAdapter,
	type WorkflowAgentStreamObserver,
	type PendingTool,
} from './workflow-agent-stream';

interface WorkflowSandboxScope {
	principalHash: AgentSandboxPrincipalHash;
}

interface WorkflowAgentStreamParams {
	resume?: { runId: string; toolCallId: string };
	workflowCaller?: { executionId: string; workflowId: string };
	approvalArgumentsRedacted?: boolean;
	admission?: AgentExecutionAdmission;
	agentInstance: BuiltAgent;
	message: string;
	threadId: string;
	telemetryAgentId: string;
	/**
	 * Saved agent this run spends against. Set when a workflow node targets a
	 * saved agent. Inline runs leave it unset.
	 */
	savedAgentId?: string;
	/** See `ReconstructedAgentRuntime.modelCredentialGatewayManaged`. */
	modelCredentialGatewayManaged?: boolean;
	telemetryUserId?: string;
	runType: AgentRunTelemetryType;
	outputSchema?: JSONSchema7;
	tracing: {
		projectId: string;
		executionId?: string;
		workflowId?: string;
		nodeId?: string;
		nodeName?: string;
	};
	recordingParams?: StartExecutionParams;
	budget?: BudgetGuardrailConfig;
	/** Saved tool guardrail config. Absent when the agent has none. */
	toolGuardrails?: AgentToolGuardrailConfig[];
	/** Saved model guardrail config. Absent when the agent has none. */
	modelGuardrails?: AgentModelGuardrailConfig[];
	/** Model instance for the jailbreak/nsfw/topicalAlignment guardrail kinds. */
	guardrailModel?: LanguageModel;
	guardrailWorkflowContext?: ReconstructedAgentRuntime['guardrailWorkflowContext'];
	guardrailModelId?: string;
	/** Registry resolving guardrail tool refs to runtime tool names. */
	toolRegistry?: ToolRegistry;
	/** Approval identity for `approval`-response guardrails. Absent when none is configured. */
	guardrailApproval?: ToolGuardrailApprovalContext;
	streamObserver?: WorkflowAgentStreamObserver;
	sandboxScope?: { projectId: string; principalHash: AgentSandboxPrincipalHash };
	/**
	 * Runs after the stream ends and before the execution record is finalized,
	 * while the execution still owns its checkpoint. A failure marks the
	 * execution as failed and is thrown after finalization.
	 */
	beforeFinalize?: (run: { recorder: ExecutionRecorder; runId?: string }) => Promise<void>;
}

interface WorkflowAgentStreamConsumption {
	structuredOutput: unknown;
	toolCalls: ExecuteAgentData['toolCalls'];
	streamError: Error | undefined;
	executionError: unknown;
	executionStarted: boolean;
	/** Run id of the agent runtime. Absent when the runtime never started. */
	runId?: string;
}

interface WorkflowAgentStreamState extends WorkflowAgentStreamConsumption {
	toolInputs: Map<string, PendingTool>;
}

interface WorkflowExecutionContext {
	message: string;
	executionId: string;
	threadId: string;
	projectId: string;
	telemetryUserId?: string;
	outputSchema?: JSONSchema7;
	workflowContext?: ExecuteAgentWorkflowContext;
	streamObserver?: WorkflowAgentStreamObserver;
}

/** Optional hooks for one workflow agent run. */
export interface WorkflowAgentRunOptions {
	streamObserver?: WorkflowAgentStreamObserver;
	prepareForEval?: PrepareWorkflowAgentForEval;
}

interface StoredWorkflowExecutionContext extends WorkflowExecutionContext {
	agentId: string;
	useDraftVersion?: boolean;
	sandboxScope?: WorkflowSandboxScope;
	prepareForEval?: PrepareWorkflowAgentForEval;
}

interface WorkflowRunSnapshot {
	config: AgentJsonConfig;
	assets: AgentRuntimeAssets;
	recordingParams: StartExecutionParams;
	runType: AgentRunTelemetryType;
	sandboxScope?: WorkflowSandboxScope;
	approvalExecutionIds?: string[];
}

function getFinalWorkflowResponse(messageRecord: MessageRecord): string {
	let lastToolCallIndex = -1;
	for (let index = messageRecord.timeline.length - 1; index >= 0; index--) {
		if (messageRecord.timeline[index]?.type === 'tool-call') {
			lastToolCallIndex = index;
			break;
		}
	}
	if (lastToolCallIndex === -1) return messageRecord.assistantResponse;

	return messageRecord.timeline
		.slice(lastToolCallIndex + 1)
		.filter((event) => event.type === 'text')
		.map((event) => event.content)
		.join('');
}

function createWorkflowAgentExecutionError(message: string, cause?: Error): OperationalError {
	return new OperationalError(message, {
		description: message,
		...(cause ? { cause } : {}),
	});
}

const WORKFLOW_AGENT_CLOSE_TIMEOUT_MS = 10_000;

/**
 * Executes agents invoked from inside a workflow execution (the AI Agent node
 * or a "Message an Agent" tool call): non-streaming runs against isolated
 * compiles. The interactive chat / scheduled-task paths live in
 * `AgentExecutionOrchestratorService`.
 */
@Service()
export class AgentWorkflowExecutionService {
	constructor(
		private readonly logger: Logger,
		private readonly agentRepository: AgentRepository,
		private readonly turnExecutionService: AgentTurnExecutionService,
		private readonly agentUsageTelemetry: AgentUsageTelemetryService,
		private readonly credentialsService: CredentialsService,
		private readonly agentRuntimeReconstructionService: AgentRuntimeReconstructionService,
		private readonly agentRunTracingService: AgentRunTracingService,
		private readonly executionLevelTracer: ExecutionLevelTracer,
		private readonly nodeToolAiGatewayService: NodeToolAiGatewayService,
		private readonly aiConfig: AiConfig,
		private readonly integrationMessageContextService: IntegrationMessageContextService,
		private readonly settingsService: AgentsSettingsService,
		private readonly agentSkillRefs: AgentSkillRefsService,
		private readonly checkpointStorage: N8NCheckpointStorage,
		private readonly backgroundJobs: AgentBackgroundJobRepository,
		private readonly agentsConfig: AgentsConfig,
		private readonly collectionTelemetry: AgentCollectionTelemetryService,
		private readonly cluster: AgentClusterService,
		private readonly gate: AgentTurnGate,
	) {}

	/**
	 * Run an agent turn that a workflow starts, once the gate has room for it.
	 * The turn holds its place until its execution starts or `turn` ends. A
	 * turn inside another agent turn, such as a Message an Agent node in a
	 * workflow tool, never waits: its parent already holds a place. A turn in
	 * work that its parent does not wait for, such as a guardrail approval
	 * workflow, waits for room of its own, but still counts toward the depth
	 * limit, so a loop through it stops too. A worker runs workflows within its
	 * own job limit, so the gate applies only on mains.
	 */
	private async runWorkflowTurn<T>(turn: () => Promise<T>, abortSignal?: AbortSignal): Promise<T> {
		abortSignal?.throwIfAborted();
		const depth = turnDepth();
		if (depth >= MAX_TURN_DEPTH) {
			throw new UserError(
				`Agents call each other more than ${MAX_TURN_DEPTH} levels deep. Remove the loop between the agent and its workflow tools or approval workflows.`,
			);
		}
		if (this.cluster.isWorker) return await turn();
		const turnClass = runsInParentPlace() ? 'nested' : 'background';
		const admission = await this.gate.waitForRoom(
			turnClass,
			...(abortSignal ? [{ abortSignal }] : []),
		);
		if (!admission.admitted) {
			abortSignal?.throwIfAborted();
			if (admission.reason === 'left') {
				throw new DOMException('Workflow execution stopped', 'AbortError');
			}
			throw new OperationalError('n8n is busy running other agents. Try again in a moment.', {
				extra: { reason: admission.reason, retryAfterSeconds: admission.retryAfterSeconds },
			});
		}
		if (abortSignal?.aborted) {
			admission.claim.release();
			abortSignal.throwIfAborted();
		}
		return await admission.claim.run(turn);
	}

	private normalizeWorkflowStreamError(error: unknown, outputSchema?: JSONSchema7): Error {
		const normalizedError = error instanceof Error ? error : new Error(String(error));
		if (!outputSchema || normalizedError instanceof OperationalError) {
			if ('description' in normalizedError && typeof normalizedError.description === 'string') {
				return normalizedError;
			}
			return createWorkflowAgentExecutionError(normalizedError.message, normalizedError);
		}

		const structuredOutputError = describeStructuredOutputError(normalizedError.message);
		if (!structuredOutputError) {
			return createWorkflowAgentExecutionError(normalizedError.message, normalizedError);
		}

		return createWorkflowAgentExecutionError(structuredOutputError, normalizedError);
	}

	/**
	 * Apply per-call add-ons to a reconstructed runtime: a structured-output
	 * schema and extra tools (e.g. the workflow-data tools for MessageAnAgent
	 * invocations). An extra-tool name already declared on the agent would
	 * otherwise be silently dropped (losing workflow data access) or trigger a
	 * "Static tool name collision" error from the SDK at stream time — surface
	 * it instead so the agent author can rename their tool.
	 */
	private applyPerCallAgentExtras(
		reconstructed: RuntimeAgent,
		outputSchema?: JSONSchema7,
		extraTools?: BuiltTool[],
	): { ok: boolean; agent?: BuiltAgent; error?: string } {
		if (outputSchema) {
			reconstructed.structuredOutput(outputSchema);
		}
		if (extraTools?.length) {
			const declared = new Set(reconstructed.declaredTools.map((t) => t.name));
			const collisions = extraTools.filter((t) => declared.has(t.name)).map((t) => t.name);
			if (collisions.length) {
				const names = collisions.map((n) => `"${n}"`).join(', ');
				const plural = collisions.length > 1;
				return {
					ok: false,
					error:
						`Agent declares ${plural ? 'tools' : 'a tool'} named ${names}, ` +
						`which ${plural ? 'are' : 'is'} reserved by n8n for workflow data access. ` +
						`Rename the agent ${plural ? 'tools' : 'tool'} to avoid the collision.`,
				};
			}
			reconstructed.tool(extraTools);
		}
		return { ok: true, agent: reconstructed };
	}

	/**
	 * Compile an agent in isolation for `executeForWorkflow` so that concurrent
	 * Slack / chat executions are not affected.
	 */
	async compileIsolated(
		runSource: AgentRunSource,
		credentialProvider: CredentialProvider,
		runType: AgentRunTelemetryType,
		outputSchema?: JSONSchema7,
		extraTools?: BuiltTool[],
		sandboxPrincipalHash?: AgentSandboxPrincipalHash,
		instrumentation?: AgentRuntimeInstrumentation,
		supportsHitl = false,
	): Promise<{
		ok: boolean;
		agent?: BuiltAgent;
		budget?: BudgetGuardrailConfig;
		modelCredentialGatewayManaged?: boolean;
		toolGuardrails?: AgentToolGuardrailConfig[];
		modelGuardrails?: AgentModelGuardrailConfig[];
		guardrailModel?: LanguageModel;
		guardrailWorkflowContext?: ReconstructedAgentRuntime['guardrailWorkflowContext'];
		guardrailModelId?: string;
		toolRegistry?: ToolRegistry;
		guardrailApproval?: ToolGuardrailApprovalContext;
		error?: string;
	}> {
		if (!runSource.agent.schema) {
			return { ok: false, error: 'Agent has no JSON config. Create a config first.' };
		}

		try {
			// No `user`: this path runs an agent invoked from inside a workflow
			// execution (AI Agent node, or a "Message an Agent" tool call from
			// another workflow) — there is no interactive n8n user, only a bare
			// telemetry id (see `executeForWorkflow`'s `telemetryUserId`), and for
			// webhook/trigger-fired executions even that can be absent. No per-user
			// tool filtering runs here.
			const reconstructed = await this.agentRuntimeReconstructionService.reconstructFromAgentEntity(
				runSource,
				credentialProvider,
				runType,
				undefined,
				undefined,
				instrumentation,
				// Same rule as chat and task turns: a production run executes its
				// workflow tools as production runs, so queue mode sends them to
				// workers and production save settings apply.
				runType === 'production' ? 'integrated' : 'manual',
				sandboxPrincipalHash,
				{ supportsHitl, allowPlanTools: false, allowBackgroundTasks: false },
			);
			const applied = this.applyPerCallAgentExtras(reconstructed.agent, outputSchema, extraTools);
			if (!applied.ok) return applied;
			return {
				...applied,
				budget: reconstructed.budget,
				modelCredentialGatewayManaged: reconstructed.modelCredentialGatewayManaged,
				toolGuardrails: reconstructed.toolGuardrails,
				modelGuardrails: reconstructed.modelGuardrails,
				guardrailModel: reconstructed.guardrailModel,
				guardrailWorkflowContext: reconstructed.guardrailWorkflowContext,
				guardrailModelId: reconstructed.guardrailModelId,
				toolRegistry: reconstructed.toolRegistry,
				guardrailApproval: reconstructed.guardrailApproval,
			};
		} catch (e) {
			return {
				ok: false,
				error: e instanceof Error ? e.message : 'Unknown compilation error',
			};
		}
	}

	/**
	 * Compile an inline (node-embedded) agent definition in isolation. Mirrors
	 * `compileIsolated`, but reconstructs from a raw config instead of an
	 * entity: skill bodies come from the node parameter rather than an entity,
	 * inline agents have no custom-tool bodies, and they run under the 'inline'
	 * runtime profile (no checkpoints, knowledge, integrations, or sub-agent
	 * delegation).
	 */
	private async compileIsolatedFromSource(
		config: AgentJsonConfig,
		skills: Record<string, AgentSkill>,
		syntheticAgentId: string,
		projectId: string,
		credentialProvider: CredentialProvider,
		runType: AgentRunTelemetryType,
		outputSchema?: JSONSchema7,
		extraTools?: BuiltTool[],
		instrumentation?: AgentRuntimeInstrumentation,
	): Promise<{
		ok: boolean;
		agent?: BuiltAgent;
		budget?: BudgetGuardrailConfig;
		modelCredentialGatewayManaged?: boolean;
		toolGuardrails?: AgentToolGuardrailConfig[];
		modelGuardrails?: AgentModelGuardrailConfig[];
		guardrailModel?: LanguageModel;
		guardrailWorkflowContext?: ReconstructedAgentRuntime['guardrailWorkflowContext'];
		guardrailModelId?: string;
		toolRegistry?: ToolRegistry;
		guardrailApproval?: ToolGuardrailApprovalContext;
		error?: string;
	}> {
		try {
			const reconstructed =
				await this.agentRuntimeReconstructionService.reconstructFromResolvedSource({
					config,
					memoryOwnerAgentId: syntheticAgentId,
					projectId,
					credentialProvider,
					toolDescriptors: {},
					toolCodeByName: {},
					skills,
					runtimeProfile: 'inline',
					runType,
					...(instrumentation ? { instrumentation } : {}),
				});
			const applied = this.applyPerCallAgentExtras(reconstructed.agent, outputSchema, extraTools);
			if (!applied.ok) return applied;
			return {
				...applied,
				budget: reconstructed.budget,
				modelCredentialGatewayManaged: reconstructed.modelCredentialGatewayManaged,
				toolGuardrails: reconstructed.toolGuardrails,
				modelGuardrails: reconstructed.modelGuardrails,
				guardrailModel: reconstructed.guardrailModel,
				guardrailWorkflowContext: reconstructed.guardrailWorkflowContext,
				guardrailModelId: reconstructed.guardrailModelId,
				toolRegistry: reconstructed.toolRegistry,
				guardrailApproval: reconstructed.guardrailApproval,
			};
		} catch (e) {
			return {
				ok: false,
				error: e instanceof Error ? e.message : 'Unknown compilation error',
			};
		}
	}

	/** Per-call workflow-data tools exposed to a workflow-invoked agent. */
	private buildWorkflowExtraTools(
		workflowContext?: ExecuteAgentWorkflowContext,
	): BuiltTool[] | undefined {
		if (!workflowContext) return undefined;

		const extraTools: BuiltTool[] = [createInputDataTool(workflowContext)];
		if (workflowContext.exposeWorkflowData) {
			extraTools.push(createWorkflowContextTool(workflowContext));
		}
		return extraTools;
	}

	private async consumeWorkflowAgentStream(
		params: WorkflowAgentStreamParams,
		recorder: ExecutionRecorder,
		streamAdapter: WorkflowAgentStreamAdapter,
	): Promise<WorkflowAgentStreamConsumption> {
		const state: WorkflowAgentStreamState = {
			structuredOutput: null,
			toolCalls: [],
			toolInputs: new Map(),
			streamError: undefined,
			executionError: undefined,
			executionStarted: false,
		};
		try {
			const { tracing } = params;
			const parentCtx = tracing.executionId
				? this.executionLevelTracer.getActiveContext(tracing.executionId, tracing.nodeName)
				: undefined;
			// An inline agent has no saved agent ID, so its model calls belong to the workflow node.
			const modelCallContext: ModelCallContext = {
				callerType: 'agent',
				agentId: params.savedAgentId,
				threadId: params.threadId,
				projectId: tracing.projectId,
				workflowId: tracing.workflowId,
				executionId: tracing.executionId,
				nodeName: tracing.nodeName,
			};
			const run = async () =>
				await this.runWorkflowAgentStream(
					params,
					recorder,
					streamAdapter,
					state,
					parentCtx !== undefined,
				);
			const scopedRun = async () => await runWithModelCallContext(modelCallContext, run);
			if (parentCtx) {
				await context.with(parentCtx, scopedRun);
			} else {
				await scopedRun();
			}
		} catch (error) {
			state.executionError = error;
			const normalizedError = this.normalizeWorkflowStreamError(error, params.outputSchema);
			recorder.record({ type: 'error', error: normalizedError });
			recorder.record({ type: 'finish', finishReason: 'error' });
			state.streamError = normalizedError;
			streamAdapter.fail();
		}
		return state;
	}

	private async runWorkflowAgentStream(
		params: WorkflowAgentStreamParams,
		recorder: ExecutionRecorder,
		streamAdapter: WorkflowAgentStreamAdapter,
		state: WorkflowAgentStreamState,
		hasParentContext: boolean,
	): Promise<void> {
		const options = await this.getWorkflowStreamOptions(params, hasParentContext);
		state.executionStarted = true;
		const resume = params.resume;
		const resultStream = resume
			? await params.agentInstance.resume(
					'stream',
					{ type: 'workflow_finished' },
					{
						...options,
						...resume,
						onResumeClaimed: async () => {
							recorder.recordHitlResponse(resume.toolCallId, { type: 'workflow_finished' });
						},
					},
				)
			: await params.agentInstance.stream(
					bindExecutionInput(params.message, params.admission?.inputMessageIds ?? []),
					options,
				);
		state.runId = resultStream.runId;
		for await (const value of streamAgentChunks(resultStream.stream)) {
			this.recordWorkflowChunk(value, params.outputSchema, recorder, state);
			await streamAdapter.observe(value);
			this.collectWorkflowChunk(value, state);
		}
	}

	private async getWorkflowStreamOptions(
		params: WorkflowAgentStreamParams,
		hasParentContext: boolean,
	) {
		const {
			telemetryAgentId,
			savedAgentId,
			telemetryUserId,
			runType,
			tracing,
			threadId,
			recordingParams,
			sandboxScope,
			budget,
			toolGuardrails,
			modelGuardrails,
			guardrailModel,
			guardrailWorkflowContext,
			guardrailModelId,
			toolRegistry,
			guardrailApproval,
		} = params;
		const telemetry = await this.agentRunTracingService.build({
			agentId: telemetryAgentId,
			projectId: tracing.projectId,
			threadId,
			userId: telemetryUserId,
			source: 'workflow',
			executionId: tracing.executionId,
			workflowId: tracing.workflowId,
			nodeId: tracing.nodeId,
			hasParentContext,
		});

		// Only stored agents have integration tools.
		const messageContext = recordingParams
			? await this.integrationMessageContextService.getLatest(threadId)
			: null;
		const budgetInput = {
			budget,
			sessionId: threadId,
			// Spend stays on the telemetry id so an inline run still has a
			// month bucket. The email uses the saved agent the node targets.
			agentId: telemetryAgentId,
			...(savedAgentId ? { alertAgentId: savedAgentId } : {}),
			...(params.modelCredentialGatewayManaged ? { modelCredentialGatewayManaged: true } : {}),
			...(budget?.alertConfigurationId
				? { alertConfigurationId: budget.alertConfigurationId }
				: {}),
			...(guardrailApproval ? { approvalContext: guardrailApproval } : {}),
		};
		const options = withBudgetGuardrail(
			{
				// The memory store scopes message reads by `resourceId` (the
				// "per-user scope"; chat integrations pass the chat user id there).
				// Workflow runs have no user, so key the scope by the thread
				// itself: it is stable across executions, which is what lets a
				// caller-supplied session id actually continue the conversation.
				// The previous key — the execution id — changed every run and hid
				// all prior messages of the thread from the model.
				persistence: {
					resourceId: threadId,
					threadId,
					hostMetadata: {
						...(params.workflowCaller && { workflowCaller: JSON.stringify(params.workflowCaller) }),
						...(params.approvalArgumentsRedacted && { approvalArgumentsRedacted: true }),
						...(params.admission && { [EXECUTION_METADATA_KEY]: params.admission.executionId }),
						...(sandboxScope ? encodeAgentSandboxHostMetadata(sandboxScope) : {}),
						...encodeIntegrationMessageContext(messageContext),
					},
				},
				executionCounter: createAgentExecutionCounter(this.agentUsageTelemetry, {
					agentId: telemetryAgentId,
					userId: telemetryUserId,
					runType,
					source: AGENT_WORKFLOW_TRIGGER_TYPE,
				}),
				...modelStreamStallOptions(this.aiConfig),
				...(telemetry ? { telemetry } : {}),
				// A stop request or the turn time limit ends the recorded execution.
				...(params.admission
					? { abortSignal: this.turnExecutionService.getAbortSignal(params.admission.executionId) }
					: {}),
				// Only stored agents have a recorded thread that shows a title.
				...(recordingParams
					? { onThreadTitle: this.turnExecutionService.threadTitleHandler(recordingParams) }
					: {}),
			},
			budgetInput,
		);
		// A workflow-invoked agent runs the same guardrail config a chat run
		// does. Model guardrails attach even when the agent has no tool
		// guardrails. The registry resolves tool-guardrail refs.
		if ((!toolGuardrails?.length && !modelGuardrails?.length) || !toolRegistry) return options;
		return withToolGuardrails(options, {
			toolGuardrails,
			modelGuardrails,
			toolRegistry,
			guardrailModel,
			guardrailWorkflowContext,
			guardrailModelId,
			budget: budgetChargeOptions(budgetInput),
			// The guardrail approval routing must honour the same execution-data
			// redaction setting as the tool-review path above.
			guardrailApproval:
				guardrailApproval && params.approvalArgumentsRedacted
					? { ...guardrailApproval, argumentsRedacted: true }
					: guardrailApproval,
		});
	}

	private recordWorkflowChunk(
		value: StreamChunk,
		outputSchema: JSONSchema7 | undefined,
		recorder: ExecutionRecorder,
		state: WorkflowAgentStreamState,
	): void {
		if (value.type === 'error') {
			state.executionError = value.error;
			if (outputSchema)
				state.streamError = this.normalizeWorkflowStreamError(value.error, outputSchema);
		}
		recorder.record(
			value.type === 'error' && state.streamError ? { ...value, error: state.streamError } : value,
		);
	}

	private collectWorkflowChunk(value: StreamChunk, state: WorkflowAgentStreamState): void {
		switch (value.type) {
			case 'tool-call': {
				const { toolName, args } = unwrapToolCatalogCall(value.toolName, value.input);
				state.toolInputs.set(value.toolCallId, { toolName, input: args });
				break;
			}
			case 'tool-result': {
				const recorded = state.toolInputs.get(value.toolCallId);
				state.toolCalls.push({
					toolName: recorded?.toolName ?? value.toolName,
					input: recorded?.input ?? null,
					result: value.output,
				});
				state.toolInputs.delete(value.toolCallId);
				break;
			}
			case 'finish':
				if (value.structuredOutput !== undefined) state.structuredOutput = value.structuredOutput;
		}
	}

	/** Stream one workflow-invoked agent run and collect its outcome. */
	private async streamWorkflowAgent(
		params: WorkflowAgentStreamParams,
	): Promise<WorkflowAgentRunOutcome> {
		await this.settingsService.assertEnabled();
		const { recordingParams } = params;
		const streamAdapter = new WorkflowAgentStreamAdapter(params.streamObserver);
		let agentExecutionId: string | undefined;
		let admission: AgentExecutionAdmission | undefined;
		const recorder = this.turnExecutionService.createRecorder(
			undefined,
			() => agentExecutionId,
			recordingParams,
		);
		if (recordingParams) {
			admission = await this.turnExecutionService.startExecution(
				recordingParams,
				recorder.startedAt,
			);
			agentExecutionId = admission.executionId;
		}

		const consumption = await this.consumeWorkflowAgentStream(
			{ ...params, admission },
			recorder,
			streamAdapter,
		);
		const { structuredOutput, toolCalls, executionStarted, runId } = consumption;
		let { executionError, streamError } = consumption;
		const limit = agentExecutionId
			? turnTimeoutOf(this.turnExecutionService.getAbortSignal(agentExecutionId))
			: undefined;
		// A run that finished or parked before the limit fired keeps its outcome.
		// A stream that the abort closed has no finish chunk: its reason stays 'unknown'.
		const ended = recorder.getMessageRecord();
		const timeout =
			limit &&
			!recorder.suspended &&
			(['cancelled', 'error', 'unknown'].includes(ended.finishReason) || ended.error !== null)
				? limit
				: undefined;
		if (timeout) {
			// The time limit stopped the run: fail the node with the limit, not the abort error.
			streamError = createWorkflowAgentExecutionError(this.workflowFailureMessage(timeout.message));
			executionError ??= timeout;
		}
		let beforeFinalizeError: Error | undefined;
		if (params.beforeFinalize) {
			try {
				await params.beforeFinalize({ recorder, runId });
			} catch (error) {
				beforeFinalizeError = ensureError(error);
				executionError ??= error;
				recorder.record({ type: 'error', error });
			}
		}

		const messageRecord = recorder.getMessageRecord();
		if (recordingParams && agentExecutionId) {
			await this.turnExecutionService.finalizeExecution({
				executionId: agentExecutionId,
				executionStarted,
				executionError,
				// A cancelled record lets the execution record the time limit as its error.
				params: {
					...recordingParams,
					record: timeout
						? { ...messageRecord, finishReason: 'cancelled', error: null }
						: messageRecord,
				},
				runId,
			});
		}
		if (beforeFinalizeError) throw beforeFinalizeError;

		return {
			recorder,
			runId,
			messageRecord: {
				...messageRecord,
				assistantResponse: getFinalWorkflowResponse(messageRecord),
			},
			structuredOutput,
			toolCalls,
			streamError,
		};
	}

	/**
	 * Turn a collected workflow-invoked run into the caller-facing result,
	 * translating failure states into thrown errors.
	 */
	private buildWorkflowResult(params: {
		run: WorkflowAgentRunOutcome;
		session: ExecuteAgentData['session'];
		outputSchema?: JSONSchema7;
	}): ExecuteAgentData {
		const { run, session, outputSchema } = params;
		this.assertWorkflowRunSucceeded(run, outputSchema);
		const { messageRecord, structuredOutput, toolCalls } = run;
		return {
			response: messageRecord.assistantResponse,
			structuredOutput: structuredOutput ?? null,
			usage: messageRecord.usage
				? {
						promptTokens: messageRecord.usage.promptTokens,
						completionTokens: messageRecord.usage.completionTokens,
						totalTokens: messageRecord.usage.totalTokens,
					}
				: null,
			toolCalls,
			finishReason: messageRecord.finishReason,
			session,
		};
	}

	private assertWorkflowRunSucceeded(
		run: WorkflowAgentRunOutcome,
		outputSchema?: JSONSchema7,
	): void {
		const { recorder, messageRecord, streamError } = run;
		if (streamError !== undefined) {
			throw streamError;
		}

		if (recorder.suspended) {
			throw createWorkflowAgentExecutionError(
				'Agent execution suspended waiting for tool approval. ' +
					'Suspend/resume is not supported in workflow execution context.',
			);
		}

		if (messageRecord.error) {
			throw createWorkflowAgentExecutionError(
				this.workflowFailureMessage(messageRecord.error, outputSchema),
			);
		}

		if (messageRecord.finishReason === 'error') {
			throw createWorkflowAgentExecutionError(
				outputSchema
					? 'Agent execution finished with an error while producing structured output. ' +
							"The agent's model or provider may not support JSON Schema structured output."
					: 'Agent execution finished with an error.',
			);
		}
	}

	private workflowFailureMessage(message: string, outputSchema?: JSONSchema7): string {
		if (outputSchema) {
			const structuredOutputError = describeStructuredOutputError(message);
			if (structuredOutputError) return structuredOutputError;
		}
		return `Agent execution failed: ${message}`;
	}

	async executeForWorkflow(
		agentId: string,
		message: string,
		executionId: string,
		threadId: string,
		projectId: string,
		telemetryUserId?: string,
		useDraftVersion?: boolean,
		outputSchema?: JSONSchema7,
		workflowContext?: ExecuteAgentWorkflowContext,
		sandboxScope?: WorkflowSandboxScope,
		{ streamObserver, prepareForEval }: WorkflowAgentRunOptions = {},
	): Promise<ExecuteAgentData> {
		if (
			workflowContext?.supportsSuspension &&
			!workflowContext.continuation &&
			!(await isHumanReviewEnabled(this.agentsConfig))
		)
			throw new UserError(
				'Message an Agent version 4 requires human review to be enabled. ' +
					`Set N8N_AGENTS_MODULES=${AGENT_APPROVAL_MODULE} on this instance, or use version 3.1 of the node.`,
			);
		return await this.runWorkflowTurn(
			async () =>
				await this.executeForWorkflowInternal({
					agentId,
					message,
					executionId,
					threadId,
					projectId,
					telemetryUserId,
					useDraftVersion,
					outputSchema,
					workflowContext,
					sandboxScope,
					streamObserver,
					prepareForEval,
				}),
			workflowContext?.abortSignal,
		);
	}

	/**
	 * Release the isolated agent after the run. `close()` disconnects its MCP
	 * clients. Stop waiting after 10 seconds so a hung close cannot hold the
	 * run result or the original error. A close failure is logged and does not
	 * replace that result.
	 */
	private async closeAgentQuietly(agent: BuiltAgent): Promise<void> {
		const close = agent.close();
		void close.catch(() => {});

		let timeoutId: ReturnType<typeof setTimeout> | undefined;
		const timeout = new Promise<never>((_, reject) => {
			timeoutId = setTimeout(() => {
				reject(new Error(`Agent close timed out after ${WORKFLOW_AGENT_CLOSE_TIMEOUT_MS}ms`));
			}, WORKFLOW_AGENT_CLOSE_TIMEOUT_MS);
		});

		try {
			await Promise.race([close, timeout]);
		} catch (error) {
			this.logger.warn('Failed to close workflow agent after execution', {
				error: error instanceof Error ? error.message : String(error),
			});
		} finally {
			clearTimeout(timeoutId);
		}
	}

	private async executeForWorkflowInternal(
		params: StoredWorkflowExecutionContext,
	): Promise<ExecuteAgentData> {
		const { agentId, projectId, threadId, outputSchema, sandboxScope } = params;
		const prepared = params.workflowContext?.continuation
			? await this.prepareWorkflowContinuation(params)
			: await this.prepareStoredWorkflowRun(params);
		const {
			agentInstance,
			recordingParams,
			runType,
			budget,
			snapshot,
			modelCredentialGatewayManaged,
			toolGuardrails,
			modelGuardrails,
			guardrailModel,
			guardrailWorkflowContext,
			guardrailModelId,
			toolRegistry,
			guardrailApproval,
		} = prepared;
		// Filled by `beforeFinalize` when the run waits for a human review.
		const suspension: { waiting?: { runId: string; executionIds: string[] } } = {};
		try {
			const run = await this.streamCompiledWorkflowAgent(agentInstance, params, {
				resume: prepared.resume,
				telemetryAgentId: agentId,
				savedAgentId: agentId,
				runType,
				budget,
				modelCredentialGatewayManaged,
				toolGuardrails,
				modelGuardrails,
				guardrailModel,
				guardrailWorkflowContext,
				guardrailModelId,
				toolRegistry,
				guardrailApproval,
				recordingParams: { ...recordingParams, agentName: agentInstance.name },
				...(sandboxScope
					? { sandboxScope: { projectId, principalHash: sandboxScope.principalHash } }
					: {}),
				// The checkpoint write needs a running execution, so store the
				// snapshot before the execution record is finalized.
				beforeFinalize: async ({ recorder, runId }) => {
					if (!recorder.suspended || !snapshot || !runId) return;
					suspension.waiting = await this.storeWorkflowSuspension(runId, agentId, snapshot);
				},
			});
			if (suspension.waiting) {
				return {
					response: '',
					structuredOutput: null,
					usage: null,
					toolCalls: [],
					finishReason: 'suspended',
					session: null,
					waiting: suspension.waiting,
				};
			}
			for (const executionId of snapshot?.approvalExecutionIds ?? []) {
				await this.backgroundJobs.consumeApprovalJob(executionId, {});
			}
			return this.buildWorkflowResult({
				run,
				// The caller remaps the scoped thread key to its session id.
				session: { agentId, projectId, sessionId: threadId, threadId },
				outputSchema,
			});
		} finally {
			await this.closeAgentQuietly(agentInstance);
		}
	}

	/**
	 * Store the run snapshot and the review execution ids on the suspended
	 * checkpoint. Return the wait that the calling node reports.
	 */
	private async storeWorkflowSuspension(
		runId: string,
		agentId: string,
		snapshot: WorkflowRunSnapshot,
	): Promise<{ runId: string; executionIds: string[] }> {
		const checkpoint = await this.checkpointStorage.load(runId, agentId);
		const executionIds = checkpoint
			? Object.values(checkpoint.pendingToolCalls).flatMap((call) => {
					if (!call.suspended) return [];
					const decision = DECISION_CONTINUATION_SCHEMA.safeParse(call.continuation);
					if (decision.success) return [decision.data.executionId];
					const pending = call.continuation;
					return pending &&
						typeof pending === 'object' &&
						!Array.isArray(pending) &&
						typeof pending.executionId === 'string'
						? [pending.executionId]
						: [];
				})
			: [];
		if (executionIds.length === 0) {
			await this.checkpointStorage.delete(runId, agentId);
			throw new UserError('This Agent needs a human review to approve its tool');
		}
		if (!checkpoint?.persistence)
			throw new OperationalError('The suspended Agent checkpoint is unavailable');
		snapshot.approvalExecutionIds = [
			...new Set([...(snapshot.approvalExecutionIds ?? []), ...executionIds]),
		];
		checkpoint.persistence.hostMetadata = {
			...checkpoint.persistence.hostMetadata,
			workflowAgentSnapshot: JSON.stringify(snapshot),
		};
		await this.checkpointStorage.save(runId, checkpoint, agentId);
		return { runId, executionIds: [...new Set(executionIds)] };
	}

	private async prepareWorkflowContinuation(params: StoredWorkflowExecutionContext) {
		const continuation = params.workflowContext?.continuation;
		if (!continuation) throw new OperationalError('The Agent continuation is unavailable');
		const checkpoint = await this.checkpointStorage.load(continuation.runId, params.agentId);
		if (!checkpoint || checkpoint.persistence?.threadId !== params.threadId) {
			throw new UserError('The suspended Agent does not belong to this workflow invocation');
		}
		const serializedSnapshot = checkpoint.persistence.hostMetadata?.workflowAgentSnapshot;
		if (typeof serializedSnapshot !== 'string')
			throw new OperationalError('The Agent runtime snapshot is unavailable');
		const snapshot = jsonParse<WorkflowRunSnapshot>(serializedSnapshot);
		const call = Object.values(checkpoint.pendingToolCalls).find((entry) => entry.suspended);
		if (!call) throw new OperationalError('The Agent has no pending tool call');
		const agent = await this.agentRepository.findByIdAndProjectId(params.agentId, params.projectId);
		if (!agent) {
			throw new UserError('Agent not found or not accessible');
		}
		const publishedById =
			snapshot.runType === 'production'
				? (agent.activeVersion?.publishedById ?? undefined)
				: undefined;
		const reconstructed =
			await this.agentRuntimeReconstructionService.reconstructFromResolvedSource({
				config: snapshot.config,
				credentialIntegrations: snapshot.config.integrations ?? [],
				...snapshot.assets,
				memoryOwnerAgentId: params.agentId,
				projectId: params.projectId,
				credentialProvider: createAgentCredentialProvider(
					this.credentialsService,
					params.projectId,
					undefined,
					params.agentId,
					undefined,
					publishedById,
				),
				...(publishedById !== undefined ? { publishedById } : {}),
				runtimeProfile: 'top-level',
				runType: snapshot.runType,
				workflowToolExecutionMode: snapshot.runType === 'production' ? 'integrated' : 'manual',
				sandboxPrincipalHash: snapshot.sandboxScope?.principalHash,
				supportsHitl: true,
				allowBackgroundTasks: false,
				allowPlanTools: false,
			});
		const applied = this.applyPerCallAgentExtras(
			reconstructed.agent,
			params.outputSchema,
			this.buildWorkflowExtraTools(params.workflowContext),
		);
		if (!applied.ok || !applied.agent)
			throw new UserError(applied.error ?? 'Could not restore the Agent');
		return {
			agentInstance: applied.agent,
			recordingParams: {
				...snapshot.recordingParams,
				userMessage: null,
				resumeRunId: continuation.runId,
			},
			runType: snapshot.runType,
			budget: reconstructed.budget,
			modelCredentialGatewayManaged: reconstructed.modelCredentialGatewayManaged,
			toolGuardrails: reconstructed.toolGuardrails,
			modelGuardrails: reconstructed.modelGuardrails,
			guardrailModel: reconstructed.guardrailModel,
			guardrailWorkflowContext: reconstructed.guardrailWorkflowContext,
			guardrailModelId: reconstructed.guardrailModelId,
			toolRegistry: reconstructed.toolRegistry,
			guardrailApproval: reconstructed.guardrailApproval,
			snapshot,
			resume: { runId: continuation.runId, toolCallId: call.toolCallId },
		};
	}

	private async prepareStoredWorkflowRun(params: StoredWorkflowExecutionContext) {
		await this.settingsService.assertEnabled();
		const {
			agentId,
			projectId,
			threadId,
			message,
			telemetryUserId,
			useDraftVersion,
			outputSchema,
			workflowContext,
			sandboxScope,
			prepareForEval,
		} = params;
		// Runs next to the preparation, so the count adds no wait to the run.
		const collectionCountPromise = this.collectionTelemetry.countCollections(agentId, projectId);
		// Keep the original intent if deletion happens during preparation.
		const sessionMode = await this.turnExecutionService.getSessionMode(threadId);
		const loaded = await this.loadWorkflowAgent(params);
		const { credentialProvider } = loaded;
		const { runSource, instrumentation } = await this.applyEvalSetup(
			loaded.runSource,
			prepareForEval,
		);
		const agentData = runSource.agent;
		const collectionCount = await collectionCountPromise;
		const telemetryConfiguration = buildAgentConfigurationTelemetry(runSource, collectionCount);
		const runType: AgentRunTelemetryType = useDraftVersion ? 'test' : 'production';

		const recordingParams: StartExecutionParams = {
			access: { accessScope: 'project', ownerId: null },
			threadId,
			agentId,
			agentName: agentData.schema?.name ?? agentData.name,
			projectId,
			userMessage: message,
			resourceId: threadId,
			sessionMode,
			source: AGENT_WORKFLOW_TRIGGER_TYPE,
			telemetry: { userId: telemetryUserId, runType, configuration: telemetryConfiguration },
			errorHandling: snapshotErrorHandling(agentData.schema),
		};

		const extraTools = this.buildWorkflowExtraTools(workflowContext);
		const compiled = await this.compileIsolated(
			runSource,
			credentialProvider,
			runType,
			outputSchema,
			extraTools?.length ? extraTools : undefined,
			sandboxScope?.principalHash,
			instrumentation,
			workflowContext?.supportsSuspension === true,
		);
		if (!compiled.ok || !compiled.agent) {
			const error = new OperationalError(
				`Failed to compile agent: ${compiled.error ?? 'unknown error'}`,
			);
			await this.turnExecutionService.recordFailedStart(recordingParams, error);
			throw error;
		}
		const snapshot: WorkflowRunSnapshot | undefined =
			agentData.schema && workflowContext?.supportsSuspension
				? {
						config: {
							...toAgentDocument(agentData.schema, runSource.skillRefs),
							integrations: agentData.integrations ?? [],
						},
						assets: getAgentRuntimeAssets(agentData, runSource.skills),
						recordingParams,
						runType,
						sandboxScope,
					}
				: undefined;
		return {
			agentInstance: compiled.agent,
			recordingParams,
			runType,
			budget: compiled.budget,
			snapshot,
			resume: undefined,
			modelCredentialGatewayManaged: compiled.modelCredentialGatewayManaged,
			toolGuardrails: compiled.toolGuardrails,
			modelGuardrails: compiled.modelGuardrails,
			guardrailModel: compiled.guardrailModel,
			guardrailWorkflowContext: compiled.guardrailWorkflowContext,
			guardrailModelId: compiled.guardrailModelId,
			toolRegistry: compiled.toolRegistry,
			guardrailApproval: compiled.guardrailApproval,
		};
	}

	private async loadWorkflowAgent(params: StoredWorkflowExecutionContext) {
		const { agentId, projectId, useDraftVersion } = params;
		const agentEntity = await this.agentRepository.findByIdAndProjectId(agentId, projectId);
		if (!agentEntity) {
			throw new OperationalError('Agent not found or not accessible.');
		}

		const publishedById = useDraftVersion
			? undefined
			: (agentEntity.activeVersion?.publishedById ?? undefined);
		const credentialProvider = createAgentCredentialProvider(
			this.credentialsService,
			projectId,
			undefined,
			agentId,
			undefined,
			publishedById,
		);

		const runSource = await resolveAgentRunSource(
			agentEntity,
			!useDraftVersion,
			this.agentSkillRefs,
			{},
		);
		return { runSource, credentialProvider };
	}

	/** Chat integrations post through chat SDKs, which an eval cannot fake, so eval runs drop them. */
	private async applyEvalSetup(
		runSource: AgentRunSource,
		prepareForEval?: PrepareWorkflowAgentForEval,
	): Promise<{ runSource: AgentRunSource; instrumentation?: AgentRuntimeInstrumentation }> {
		const { agent } = runSource;
		if (!prepareForEval || !agent.schema) return { runSource };
		const { config, instrumentation } = await prepareForEval(
			toAgentDocument(agent.schema, runSource.skillRefs),
			{ hasChatIntegrations: (agent.integrations ?? []).length > 0 },
		);
		const prepared = fromAgentDocument(config);
		agent.schema = prepared.config;
		agent.integrations = [];
		return { runSource: { ...runSource, agent, skillRefs: prepared.skillRefs }, instrumentation };
	}

	private async streamCompiledWorkflowAgent(
		agentInstance: BuiltAgent,
		params: WorkflowExecutionContext,
		run: Pick<
			WorkflowAgentStreamParams,
			| 'telemetryAgentId'
			| 'savedAgentId'
			| 'runType'
			| 'recordingParams'
			| 'sandboxScope'
			| 'budget'
			| 'resume'
			| 'modelCredentialGatewayManaged'
			| 'toolGuardrails'
			| 'modelGuardrails'
			| 'guardrailModel'
			| 'guardrailWorkflowContext'
			| 'guardrailModelId'
			| 'toolRegistry'
			| 'guardrailApproval'
			| 'beforeFinalize'
		>,
	): Promise<WorkflowAgentRunOutcome> {
		const {
			message,
			threadId,
			telemetryUserId,
			outputSchema,
			projectId,
			executionId,
			workflowContext,
			streamObserver,
		} = params;
		return await this.streamWorkflowAgent({
			...(workflowContext?.supportsSuspension &&
				workflowContext.workflowId && {
					workflowCaller: { executionId, workflowId: workflowContext.workflowId },
					approvalArgumentsRedacted: Object.values(
						effectiveRedactionChannels(workflowContext.runExecutionData.executionData?.runtimeData),
					).some(Boolean),
				}),
			agentInstance,
			message,
			threadId,
			telemetryUserId,
			outputSchema,
			...run,
			tracing: {
				projectId,
				executionId,
				workflowId: workflowContext?.workflowId,
				nodeId: workflowContext?.callingNodeId,
				nodeName: workflowContext?.callingNodeName,
			},
			streamObserver,
		});
	}

	/**
	 * Execute an inline agent embedded in a workflow node's parameters. There is
	 * no entity, so published/draft gating does not apply — the embedded config
	 * is always what runs. When the caller supplies a session id, conversation-
	 * thread memory persists (the thread tables carry no agent FK) so that id
	 * continues the conversation across executions; but no session is *recorded*
	 * for the sessions UI (`agent_execution_threads.agentId` is an FK to
	 * `agents`), so the result carries `session: null`.
	 */
	async executeInlineForWorkflow(
		inlineAgent: InlineAgentPayload,
		message: string,
		executionId: string,
		threadId: string,
		projectId: string,
		telemetryUserId?: string,
		runType: AgentRunTelemetryType = 'production',
		outputSchema?: JSONSchema7,
		workflowContext?: ExecuteAgentWorkflowContext,
		options: WorkflowAgentRunOptions = {},
	): Promise<ExecuteAgentData> {
		await this.settingsService.assertEnabled();
		// An inline agent records no execution, so its place counts until the run ends.
		return await this.runWorkflowTurn(
			async () =>
				await this.runInlineForWorkflow(
					inlineAgent,
					message,
					executionId,
					threadId,
					projectId,
					telemetryUserId,
					runType,
					outputSchema,
					workflowContext,
					options,
				),
			workflowContext?.abortSignal,
		);
	}

	private async runInlineForWorkflow(
		inlineAgent: InlineAgentPayload,
		message: string,
		executionId: string,
		threadId: string,
		projectId: string,
		telemetryUserId: string | undefined,
		runType: AgentRunTelemetryType,
		outputSchema: JSONSchema7 | undefined,
		workflowContext: ExecuteAgentWorkflowContext | undefined,
		{ streamObserver, prepareForEval }: WorkflowAgentRunOptions,
	): Promise<ExecuteAgentData> {
		const { runtimeConfig, skills, credentialProvider } = await this.prepareInlineRuntime(
			inlineAgent,
			projectId,
			workflowContext,
		);
		const prepared = prepareForEval ? await prepareForEval(runtimeConfig) : undefined;
		// For telemetry/logging and memory-owner keying — never persisted, and
		// stable enough to aggregate runs of the same node across executions.
		const syntheticAgentId = `inline:${workflowContext?.workflowId ?? 'unknown'}:${
			workflowContext?.callingNodeName ?? 'unknown'
		}`;

		const extraTools = this.buildWorkflowExtraTools(workflowContext);
		const compiled = await this.compileIsolatedFromSource(
			prepared?.config ?? runtimeConfig,
			skills,
			syntheticAgentId,
			projectId,
			credentialProvider,
			runType,
			outputSchema,
			extraTools?.length ? extraTools : undefined,
			prepared?.instrumentation,
		);
		if (!compiled.ok || !compiled.agent) {
			throw new OperationalError(`Failed to compile agent: ${compiled.error ?? 'unknown error'}`);
		}
		const params: WorkflowExecutionContext = {
			message,
			executionId,
			threadId,
			projectId,
			telemetryUserId,
			outputSchema,
			workflowContext,
			streamObserver,
		};
		const agentInstance = compiled.agent;
		try {
			const run = await this.streamCompiledWorkflowAgent(agentInstance, params, {
				telemetryAgentId: syntheticAgentId,
				runType,
				budget: compiled.budget,
				modelCredentialGatewayManaged: compiled.modelCredentialGatewayManaged,
				toolGuardrails: compiled.toolGuardrails,
				modelGuardrails: compiled.modelGuardrails,
				guardrailModel: compiled.guardrailModel,
				guardrailWorkflowContext: compiled.guardrailWorkflowContext,
				guardrailModelId: compiled.guardrailModelId,
				toolRegistry: compiled.toolRegistry,
				guardrailApproval: compiled.guardrailApproval,
			});
			this.trackInlineRun(params, syntheticAgentId, runType, runtimeConfig, run);
			return this.buildWorkflowResult({ run, session: null, outputSchema });
		} finally {
			await this.closeAgentQuietly(agentInstance);
		}
	}

	private async prepareInlineRuntime(
		inlineAgent: InlineAgentPayload,
		projectId: string,
		workflowContext: ExecuteAgentWorkflowContext | undefined,
	) {
		const { config, skills } = await this.validateInlineAgentConfig(inlineAgent);

		// Session memory: when the caller supplied a session id, inline agents run
		// with plain conversation-thread memory so that id continues the same
		// conversation across executions. Injected server-side, never part of the node's
		// config: long-term memory (observational/episodic) stays off because it
		// accumulates under the agent id, and inline agents only have a synthetic,
		// node-rename-sensitive one. Without a session id the thread is per-call
		// and can never be continued, so nothing is persisted — inline runs record
		// no session, which would otherwise grow unreachable thread/message rows.
		const persistMemory = workflowContext?.hasCallerSessionId === true;
		const runtimeConfig: AgentJsonConfig = persistMemory
			? {
					...config,
					memory: {
						enabled: true,
						storage: 'n8n',
						observationalMemory: { enabled: false },
						episodicMemory: { enabled: false },
					},
				}
			: config;

		const credentialProvider = createAgentCredentialProvider(this.credentialsService, projectId);

		// Re-validate any `__aiGatewayManaged` marker on node-tool credentials
		// against live gateway eligibility. The marker is server-assigned, but the
		// inline config comes straight from a workflow node parameter and never
		// passes the agent-config write path that reconciles persisted agents — so
		// re-earn it here, or a workflow author could forge one for a node/action
		// n8n Connect doesn't cover and mint a managed credential regardless.
		const accessibleCredentials = await credentialProvider.list();
		await this.nodeToolAiGatewayService.assignManagedCredentials(
			runtimeConfig.tools,
			new Set(accessibleCredentials.map((credential) => credential.type)),
		);
		return { runtimeConfig, skills, credentialProvider };
	}

	private trackInlineRun(
		params: WorkflowExecutionContext,
		syntheticAgentId: string,
		runType: AgentRunTelemetryType,
		runtimeConfig: AgentJsonConfig,
		run: WorkflowAgentRunOutcome,
	): void {
		const { telemetryUserId, threadId } = params;
		// Inline runs have no stored session, so report completion here.
		try {
			this.agentUsageTelemetry.trackAgentTurnFinished({
				agent_id: syntheticAgentId,
				user_id: telemetryUserId,
				thread_id: threadId,
				run_type: runType,
				source: AGENT_WORKFLOW_TRIGGER_TYPE,
				agent_type: 'inline',
				turn_status:
					run.messageRecord.error !== null || run.messageRecord.finishReason === 'error'
						? 'failed'
						: 'succeeded',
				configuration: buildAgentConfigurationTelemetryFromConfig(runtimeConfig),
				...buildAgentTurnMetrics(run.messageRecord),
			});
		} catch (error) {
			this.logger.warn('Failed to track inline agent execution telemetry', {
				threadId,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}

	/**
	 * Validate the node-supplied inline definition into a runnable config plus
	 * its skill bodies. The strict schema rejects capabilities inline agents
	 * don't support (memory, sub-agents, custom tools, the options block), so
	 * saved-agent-only features can't sneak in through raw JSON. Skills mirror
	 * the entity shape: refs in `config.skills`, bodies in the sibling `skills`
	 * record — a ref without a body fails here with a pathed error. See
	 * `InlineAgentJsonConfigSchema` for the authoritative allowlist.
	 */
	private async validateInlineAgentConfig(
		payload: InlineAgentPayload,
	): Promise<{ config: AgentJsonConfig; skills: Record<string, AgentSkill> }> {
		const parsed = RunnableInlineAgentConfigSchema.safeParse({
			config: sanitizeAgentJsonConfig(payload.config),
			// Sanitized like the config, so persisted bodies degrade gracefully
			// as the skill schema evolves instead of hard-failing at execution.
			...(payload.skills !== undefined ? { skills: sanitizeAgentSkillBodies(payload.skills) } : {}),
		});
		if (!parsed.success) {
			throw new UserError(
				`Invalid inline agent configuration: ${formatAgentConfigZodError(parsed.error)}`,
			);
		}
		const config = parsed.data.config;

		try {
			validateNodeToolExpressions(config.tools);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			throw new UserError(`Invalid $fromAI expression in node tool config: ${message}`);
		}

		const nodeError = await validateNodeToolConfigs(config.tools);
		if (nodeError) {
			throw new UserError(`Invalid inline agent configuration: ${nodeError}`);
		}

		return { config, skills: parsed.data.skills ?? {} };
	}
}

interface WorkflowAgentRunOutcome {
	runId?: string;
	recorder: ExecutionRecorder;
	messageRecord: MessageRecord;
	structuredOutput: unknown;
	toolCalls: ExecuteAgentData['toolCalls'];
	streamError?: Error;
}
